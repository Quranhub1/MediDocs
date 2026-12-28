-- A zero-initialized D1 ledger must never imply that an existing provider bucket is empty.
-- Inventory remains pending until a complete provider-side inventory is reconciled.
ALTER TABLE medidocs_storage_buckets
  ADD COLUMN inventory_status TEXT NOT NULL DEFAULT 'pending'
  CHECK (inventory_status IN ('pending','verified','stale'));

ALTER TABLE medidocs_storage_buckets
  ADD COLUMN inventory_object_count INTEGER NOT NULL DEFAULT 0
  CHECK (inventory_object_count >= 0);

ALTER TABLE medidocs_storage_buckets
  ADD COLUMN inventory_bytes INTEGER NOT NULL DEFAULT 0
  CHECK (inventory_bytes >= 0);

ALTER TABLE medidocs_storage_buckets
  ADD COLUMN inventory_checked_at TEXT;

ALTER TABLE medidocs_storage_buckets
  ADD COLUMN inventory_reason TEXT;

-- A scan is deliberately paginated so large buckets do not exceed Worker request limits.
ALTER TABLE medidocs_storage_buckets
  ADD COLUMN inventory_scan_id TEXT;

ALTER TABLE medidocs_storage_buckets
  ADD COLUMN inventory_scan_cursor TEXT;

ALTER TABLE medidocs_storage_buckets
  ADD COLUMN inventory_scan_object_count INTEGER NOT NULL DEFAULT 0
  CHECK (inventory_scan_object_count >= 0);

ALTER TABLE medidocs_storage_buckets
  ADD COLUMN inventory_scan_bytes INTEGER NOT NULL DEFAULT 0
  CHECK (inventory_scan_bytes >= 0);

ALTER TABLE medidocs_storage_buckets
  ADD COLUMN inventory_scan_started_at TEXT;
