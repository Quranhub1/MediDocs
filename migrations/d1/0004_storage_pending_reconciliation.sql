-- Persist the intended write and the prior object version while a provider upload is pending.
-- This lets an operator reconcile a lost provider response without guessing upload size or visibility.
ALTER TABLE medidocs_storage_objects ADD COLUMN pending_size_bytes INTEGER;
ALTER TABLE medidocs_storage_objects ADD COLUMN pending_content_type TEXT;
ALTER TABLE medidocs_storage_objects ADD COLUMN pending_visibility TEXT;
ALTER TABLE medidocs_storage_objects ADD COLUMN pending_reserved_bytes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE medidocs_storage_objects ADD COLUMN pending_previous_updated_at TEXT;

CREATE INDEX IF NOT EXISTS idx_storage_objects_pending
  ON medidocs_storage_objects(state,updated_at)
  WHERE state='pending';
