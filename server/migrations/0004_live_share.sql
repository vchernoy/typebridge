-- Live Share (#692). Additive schema only; no account document is modified. The API is disabled
-- until explicitly enabled. Owner-wrapped keys and document content are ciphertext.
CREATE TABLE live_share_docs (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  original_id TEXT NOT NULL,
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
  owner_id TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending', 'written', 'fenced', 'discard')),
  since INTEGER NOT NULL
);
CREATE INDEX live_share_orphans_owner ON live_share_orphans(owner_id);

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
CREATE TRIGGER live_share_replaced AFTER UPDATE OF object_key ON live_share_docs
WHEN old.object_key <> new.object_key BEGIN
  DELETE FROM live_share_orphans WHERE object_key = new.object_key;
  INSERT INTO live_share_orphans(object_key, owner_id, state, since) VALUES (old.object_key, old.owner_id, 'discard', 0);
END;

-- The owner selects the existing private original at creation. Its identity cannot be
-- replaced by a later grant, revision, or client request.
CREATE TRIGGER live_share_original_immutable BEFORE UPDATE OF original_id ON live_share_docs
WHEN old.original_id <> new.original_id BEGIN
  SELECT RAISE(ABORT, 'immutable original');
END;
