-- Short-link metadata (#425). Ciphertext lives in R2 under s/<id>; no keys are ever stored.
CREATE TABLE blobs (
  id TEXT PRIMARY KEY,
  owner_id TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER,
  size INTEGER NOT NULL,
  delete_token_hash TEXT NOT NULL
);

CREATE INDEX blobs_expires_at ON blobs (expires_at) WHERE expires_at IS NOT NULL;
