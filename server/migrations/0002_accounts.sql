-- Account storage (#435). Everything here is ciphertext or wrapped keys made in the browser:
-- the server cannot read a document, its title or any key.

-- The user's master key, wrapped once per unlock method (recovery code, passkey, passphrase).
CREATE TABLE account_keys (
  user_id TEXT NOT NULL,
  method TEXT NOT NULL,
  wrapped TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, method)
);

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
