-- Short-link metadata (#425). Ciphertext lives in R2 under s/<id>; no keys are ever stored.
CREATE TABLE blobs (
  id TEXT PRIMARY KEY,
  owner_id TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER,
  size INTEGER NOT NULL,
  delete_token_hash TEXT NOT NULL,
  -- 1 once deletion is claimed: hidden from reads, kept until the R2 object is deleted.
  deleting INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX blobs_expires_at ON blobs (expires_at) WHERE expires_at IS NOT NULL;
CREATE INDEX blobs_deleting ON blobs (deleting) WHERE deleting = 1;
