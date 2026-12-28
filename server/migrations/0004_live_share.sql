-- Live Share (#692). Additive schema only; no account document is modified. The API is disabled
-- until explicitly enabled. Owner-wrapped keys and document content are ciphertext.
-- Empty by default: no migration or request can silently authorize restored rows.
CREATE TABLE live_share_incarnation (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  incarnation TEXT NOT NULL CHECK (length(incarnation) = 32 AND incarnation NOT GLOB '*[^a-f0-9]*')
);
CREATE TABLE live_share_docs (
  id TEXT PRIMARY KEY,
  incarnation TEXT NOT NULL CHECK (length(incarnation) = 32 AND incarnation NOT GLOB '*[^a-f0-9]*'),
  owner_id TEXT NOT NULL,
  original_id TEXT NOT NULL,
  -- A cap continuation is a new independent working copy. One successor per
  -- archived source prevents duplicate rollover after an unknown acknowledgement.
  continued_from TEXT UNIQUE,
  generation TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision BETWEEN 1 AND 4096),
  commit_id TEXT NOT NULL,
  epoch INTEGER NOT NULL CHECK (epoch BETWEEN 1 AND 4096),
  token_hash TEXT,
  role TEXT CHECK (role IN ('view', 'edit')),
  expires_at INTEGER,
  wrapped_key TEXT NOT NULL,
  object_key TEXT NOT NULL UNIQUE,
  size INTEGER NOT NULL CHECK (size > 0 AND size <= 4194304),
  updated_at INTEGER NOT NULL,
  saved_at INTEGER NOT NULL,
  CHECK ((token_hash IS NULL AND role IS NULL AND expires_at IS NULL) OR
         (token_hash IS NOT NULL AND role IS NOT NULL AND expires_at IS NOT NULL))
);
CREATE INDEX live_share_owner ON live_share_docs(owner_id);

-- Keep historical commit IDs and token digests, including revoked epochs, so they cannot be
-- resurrected through a stale write/reissue. The per-owner document cap and revision cap bound
-- this ledger; a future cleanup/retention design must preserve the fences.
CREATE TABLE live_share_commits (
  doc_id TEXT NOT NULL,
  commit_id TEXT NOT NULL,
  PRIMARY KEY (doc_id, commit_id)
);
CREATE TABLE live_share_tokens (
  token_hash TEXT PRIMARY KEY,
  doc_id TEXT NOT NULL
);
-- The upload claims are separate from account_orphans. A pending upload may outlive the
-- cleanup that fenced it. Retain that fence even after deleting the R2 key until the writer
-- confirms its put completed; a late put must become a tracked discard, never an untracked
-- orphan. Only a written (settled, unfenced) claim can become a live revision.
CREATE TABLE live_share_orphans (
  object_key TEXT PRIMARY KEY,
  incarnation TEXT NOT NULL CHECK (length(incarnation) = 32 AND incarnation NOT GLOB '*[^a-f0-9]*'),
  owner_id TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending', 'written', 'fenced', 'discard')),
  -- Pending/written/fenced reservation or last attempt; discard next retry time.
  since INTEGER NOT NULL
);
CREATE INDEX live_share_orphans_owner ON live_share_orphans(owner_id);
CREATE INDEX live_share_orphans_due ON live_share_orphans(incarnation, since, state, object_key);

CREATE TRIGGER live_share_created AFTER INSERT ON live_share_docs BEGIN
  INSERT INTO live_share_commits(doc_id, commit_id) VALUES (new.id, new.commit_id);
  INSERT INTO live_share_tokens(token_hash, doc_id) VALUES (new.token_hash, new.id);
  DELETE FROM live_share_orphans WHERE object_key = new.object_key;
END;
CREATE TRIGGER live_share_committed AFTER UPDATE OF commit_id ON live_share_docs
WHEN old.commit_id <> new.commit_id BEGIN
  INSERT INTO live_share_commits(doc_id, commit_id) VALUES (new.id, new.commit_id);
END;
CREATE TRIGGER live_share_reissued AFTER UPDATE OF token_hash ON live_share_docs
WHEN new.token_hash IS NOT NULL AND old.token_hash IS NOT new.token_hash BEGIN
  INSERT INTO live_share_tokens(token_hash, doc_id) VALUES (new.token_hash, new.id);
END;
-- Immutable previous saved revisions; owner-only reads, including old wrapped epoch keys.
-- The current head is never stored here until it is actually replaced.
CREATE TABLE live_share_versions (
  doc_id TEXT NOT NULL,
  incarnation TEXT NOT NULL CHECK (length(incarnation) = 32 AND incarnation NOT GLOB '*[^a-f0-9]*'),
  owner_id TEXT NOT NULL,
  original_id TEXT NOT NULL,
  generation TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision BETWEEN 1 AND 4096),
  commit_id TEXT NOT NULL,
  epoch INTEGER NOT NULL CHECK (epoch BETWEEN 1 AND 4096),
  wrapped_key TEXT NOT NULL,
  object_key TEXT NOT NULL UNIQUE,
  size INTEGER NOT NULL CHECK (size > 0 AND size <= 4194304),
  saved_at INTEGER NOT NULL,
  kept_at INTEGER NOT NULL,
  PRIMARY KEY (doc_id, revision)
);
CREATE TRIGGER live_share_version_immutable BEFORE UPDATE ON live_share_versions BEGIN
  SELECT RAISE(ABORT, 'immutable live version');
END;
-- Pruned content stays a tracked, settled discard until deletion succeeds.
CREATE TRIGGER live_share_version_pruned AFTER DELETE ON live_share_versions BEGIN
  INSERT INTO live_share_orphans(object_key, incarnation, owner_id, state, since) VALUES (old.object_key, old.incarnation, old.owner_id, 'discard', 0);
END;
CREATE TRIGGER live_share_replaced AFTER UPDATE OF object_key ON live_share_docs
WHEN old.object_key <> new.object_key BEGIN
  DELETE FROM live_share_orphans WHERE object_key = new.object_key;
  INSERT INTO live_share_versions(doc_id, incarnation, owner_id, original_id, generation, revision, commit_id, epoch, wrapped_key, object_key, size, saved_at, kept_at)
  VALUES(old.id, old.incarnation, old.owner_id, old.original_id, old.generation, old.revision, old.commit_id, old.epoch, old.wrapped_key, old.object_key, old.size, old.saved_at, new.saved_at);
  -- Atomic equivalent of version-policy.ts: newest 10, then first of each older day
  -- (UTC on the server), at most 30 and 5 MiB of sealed content. The first is always kept.
  -- Window sums include all eligible candidates, including the first that does not fit.
  DELETE FROM live_share_versions WHERE doc_id = new.id AND revision IN (
    SELECT revision FROM (
      SELECT revision, ROW_NUMBER() OVER (ORDER BY revision DESC) AS kept_rank,
             SUM(size) OVER (ORDER BY revision DESC ROWS UNBOUNDED PRECEDING) AS kept_bytes
      FROM (
        SELECT revision, size, ROW_NUMBER() OVER (ORDER BY revision DESC) AS position,
               date(saved_at / 1000, 'unixepoch') AS day,
               LAG(date(saved_at / 1000, 'unixepoch')) OVER (ORDER BY revision DESC) AS previous_day
        FROM live_share_versions WHERE doc_id = new.id
      ) WHERE position <= 10 OR day IS NOT previous_day
    ) WHERE kept_rank > 1 AND (kept_rank > 30 OR kept_bytes > 5242880)
    UNION ALL
    SELECT revision FROM (
      SELECT revision, ROW_NUMBER() OVER (ORDER BY revision DESC) AS position,
             date(saved_at / 1000, 'unixepoch') AS day,
             LAG(date(saved_at / 1000, 'unixepoch')) OVER (ORDER BY revision DESC) AS previous_day
      FROM live_share_versions WHERE doc_id = new.id
    ) WHERE position > 10 AND day IS previous_day
  );
END;

-- The owner selects the existing private original at creation. Its identity cannot be
-- replaced by a later grant, revision, or client request.
CREATE TRIGGER live_share_original_immutable BEFORE UPDATE OF original_id ON live_share_docs
WHEN old.original_id <> new.original_id BEGIN
  SELECT RAISE(ABORT, 'immutable original');
END;

CREATE TRIGGER live_share_continuation_immutable BEFORE UPDATE OF continued_from ON live_share_docs
WHEN old.continued_from IS NOT new.continued_from BEGIN
  SELECT RAISE(ABORT, 'immutable continuation source');
END;

-- Updating the independent singleton is never enough to bless old copies.
CREATE TRIGGER live_share_incarnation_immutable BEFORE UPDATE OF incarnation ON live_share_docs
WHEN old.incarnation <> new.incarnation BEGIN
  SELECT RAISE(ABORT, 'immutable live incarnation');
END;
CREATE TRIGGER live_share_claim_incarnation_immutable BEFORE UPDATE OF incarnation ON live_share_orphans
WHEN old.incarnation <> new.incarnation BEGIN
  SELECT RAISE(ABORT, 'immutable live claim incarnation');
END;
