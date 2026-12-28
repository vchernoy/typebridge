-- Deleting the private original revokes every associated capability and permanently
-- archives its copies, even with the Live Share feature gate off. Encrypted
-- snapshots and the commit/token ledgers remain intact for owner recovery.
ALTER TABLE live_share_docs ADD COLUMN original_deleted INTEGER NOT NULL DEFAULT 0 CHECK (original_deleted IN (0, 1));
CREATE INDEX live_share_original ON live_share_docs(owner_id, original_id);
-- Defensive migration of any synthetic/pre-pilot rows whose original is absent.
UPDATE live_share_docs SET original_deleted = 1, token_hash = NULL, role = NULL, expires_at = NULL WHERE NOT EXISTS (SELECT 1 FROM account_docs WHERE owner_id = live_share_docs.owner_id AND id = live_share_docs.original_id);
CREATE TRIGGER live_share_archive_on_original_delete AFTER DELETE ON account_docs BEGIN
  UPDATE live_share_docs SET original_deleted = 1, token_hash = NULL, role = NULL, expires_at = NULL
  WHERE owner_id = old.owner_id AND original_id = old.id AND original_deleted = 0;
END;
-- A later restore of the private account document at the same ID is not a
-- restore of its prior sharing authorization. This fence is one-way.
CREATE TRIGGER live_share_original_archive_final BEFORE UPDATE ON live_share_docs
WHEN old.original_deleted = 1 AND (new.original_deleted <> 1 OR new.token_hash IS NOT NULL OR new.role IS NOT NULL OR new.expires_at IS NOT NULL) BEGIN
  SELECT RAISE(ABORT, 'archived live copy');
END;
