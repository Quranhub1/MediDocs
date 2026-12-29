-- Durable staging for resumable, exact-set B2 version inventory.
-- Staged rows are scoped to one scan and are never treated as billable ledger
-- rows until exact reconciliation against medidocs_storage_object_versions.
CREATE TABLE IF NOT EXISTS medidocs_storage_version_inventory (
  scan_id TEXT NOT NULL,
  bucket_id TEXT NOT NULL REFERENCES medidocs_storage_buckets(id),
  object_key TEXT NOT NULL,
  provider_version_id TEXT NOT NULL,
  size_bytes INTEGER NOT NULL DEFAULT 0 CHECK (size_bytes >= 0),
  etag TEXT,
  is_latest INTEGER NOT NULL DEFAULT 0 CHECK (is_latest IN (0,1)),
  is_delete_marker INTEGER NOT NULL DEFAULT 0 CHECK (is_delete_marker IN (0,1)),
  last_modified TEXT,
  PRIMARY KEY(scan_id,bucket_id,object_key,provider_version_id),
  CHECK (is_delete_marker=0 OR size_bytes=0)
);
CREATE INDEX IF NOT EXISTS idx_storage_version_inventory_bucket_scan
  ON medidocs_storage_version_inventory(bucket_id,scan_id);
