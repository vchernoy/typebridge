-- Account storage (#435). Everything here is ciphertext or wrapped keys made in the browser:
-- the server cannot read a document, its title or any key.

-- The user's master key, wrapped once per unlock method (recovery code, passkey, passphrase).
-- key_id is a random id the browser gives the master key: every method of a user must wrap the
-- same key, so two devices setting up an account at once cannot leave wrappers of two keys.
-- version makes replacing a wrapper compare-and-set.
CREATE TABLE account_keys (
  user_id TEXT NOT NULL,
  method TEXT NOT NULL,
  key_id TEXT NOT NULL,
  wrapped TEXT NOT NULL,
  version INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, method)
);

-- The last version of a removed unlock method. Adding the method again continues from there, so
-- a request from before the removal cannot replace or delete the new wrapper.
CREATE TABLE account_key_tombstones (
  user_id TEXT NOT NULL,
  method TEXT NOT NULL,
  version INTEGER NOT NULL,
  PRIMARY KEY (user_id, method)
);
CREATE TRIGGER account_keys_deleted AFTER DELETE ON account_keys BEGIN
  INSERT OR REPLACE INTO account_key_tombstones (user_id, method, version) VALUES (old.user_id, old.method, old.version);
END;
CREATE TRIGGER account_keys_created AFTER INSERT ON account_keys BEGIN
  DELETE FROM account_key_tombstones WHERE user_id = new.user_id AND method = new.method;
END;

-- One row per document. The sealed content lives in R2 under object_key, which changes with
-- every revision, so a losing concurrent write can never overwrite the winner's object.
CREATE TABLE account_docs (
  owner_id TEXT NOT NULL,
  id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  size INTEGER NOT NULL,
  wrapped_key TEXT NOT NULL,
  sealed_title TEXT NOT NULL,
  object_key TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (owner_id, id)
);

-- R2 objects that no row needs any more, kept until R2 confirms their removal, so a failed
-- delete is retried by the scheduled cleanup instead of leaving ciphertext behind. A write first
-- claims its new object here (since = the write time) and the triggers below swap claims
-- atomically with the row: the new object is released when a row takes it, the replaced or
-- deleted object is claimed (since = 0, due at once). A cleanup fences what it is about to
-- delete (since = -1), and a write only takes an object whose claim is not fenced.
CREATE TABLE account_orphans (
  object_key TEXT PRIMARY KEY,
  since INTEGER NOT NULL
);
-- The last revision of a deleted document. Recreating it continues from there, so a device that
-- still holds a revision of the deleted document cannot overwrite or delete the new one.
CREATE TABLE account_tombstones (
  owner_id TEXT NOT NULL,
  id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  PRIMARY KEY (owner_id, id)
);
CREATE INDEX account_docs_object ON account_docs (object_key);

CREATE TRIGGER account_docs_created AFTER INSERT ON account_docs BEGIN
  DELETE FROM account_orphans WHERE object_key = new.object_key;
  DELETE FROM account_tombstones WHERE owner_id = new.owner_id AND id = new.id;
END;
CREATE TRIGGER account_docs_replaced AFTER UPDATE OF object_key ON account_docs WHEN old.object_key <> new.object_key BEGIN
  DELETE FROM account_orphans WHERE object_key = new.object_key;
  INSERT OR REPLACE INTO account_orphans (object_key, since) VALUES (old.object_key, 0);
END;
CREATE TRIGGER account_docs_deleted AFTER DELETE ON account_docs BEGIN
  INSERT OR REPLACE INTO account_orphans (object_key, since) VALUES (old.object_key, 0);
  INSERT OR REPLACE INTO account_tombstones (owner_id, id, revision) VALUES (old.owner_id, old.id, old.revision);
END;
