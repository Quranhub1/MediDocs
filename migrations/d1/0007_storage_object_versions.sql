-- Durable, version-aware ledger for Backblaze B2 object history.
-- One logical object row in medidocs_storage_objects is not sufficient for a
-- versioned provider: every retained non-delete-marker version consumes bytes.
-- This table is intentionally not backfilled automatically. A bucket remains
-- unavailable until provider versions are explicitly reconciled into this ledger.

CREATE TABLE IF NOT EXISTS medidocs_storage_object_versions (
  id TEXT PRIMARY KEY,
  bucket_id TEXT NOT NULL REFERENCES medidocs_storage_buckets(id),
  object_id TEXT REFERENCES medidocs_storage_objects(id),
  object_key TEXT NOT NULL,
  provider_version_id TEXT NOT NULL,
  size_bytes INTEGER NOT NULL DEFAULT 0 CHECK (size_bytes >= 0),
  etag TEXT,
  is_latest INTEGER NOT NULL DEFAULT 0 CHECK (is_latest IN (0,1)),
  is_delete_marker INTEGER NOT NULL DEFAULT 0 CHECK (is_delete_marker IN (0,1)),
  last_modified TEXT,
  state TEXT NOT NULL DEFAULT 'ready'
    CHECK (state IN ('ready','pending_delete','deleted')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(bucket_id, object_key, provider_version_id),
  CHECK (is_delete_marker=0 OR size_bytes=0)
);

CREATE INDEX IF NOT EXISTS idx_storage_object_versions_bucket_state
  ON medidocs_storage_object_versions(bucket_id,state,is_delete_marker);

CREATE INDEX IF NOT EXISTS idx_storage_object_versions_key
  ON medidocs_storage_object_versions(bucket_id,object_key,is_latest);

CREATE INDEX IF NOT EXISTS idx_storage_object_versions_object
  ON medidocs_storage_object_versions(object_id)
  WHERE object_id IS NOT NULL;
