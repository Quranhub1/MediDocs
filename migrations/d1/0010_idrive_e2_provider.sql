-- Expand the provider CHECK constraint without losing existing account, bucket,
-- object, version, or inventory rows. Rebuild the dependent table chain so all
-- foreign keys continue to point at the replacement tables after the swap.
CREATE TABLE medidocs_storage_accounts_next (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL CHECK (provider IN ('cloudflare-r2','backblaze-b2','idrive-e2')),
  label TEXT NOT NULL, account_email TEXT, credential_ciphertext TEXT, credential_iv TEXT,
  credential_fingerprint TEXT, credential_key_version INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','invalid')),
  priority INTEGER NOT NULL DEFAULT 100, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, last_verified_at TEXT
);
INSERT INTO medidocs_storage_accounts_next SELECT * FROM medidocs_storage_accounts;

CREATE TABLE medidocs_storage_buckets_next (
  id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES medidocs_storage_accounts_next(id),
  bucket_name TEXT NOT NULL, endpoint TEXT, region TEXT,
  capacity_bytes INTEGER NOT NULL DEFAULT 0 CHECK (capacity_bytes >= 0),
  used_bytes INTEGER NOT NULL DEFAULT 0 CHECK (used_bytes >= 0),
  reserved_bytes INTEGER NOT NULL DEFAULT 0 CHECK (reserved_bytes >= 0),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  priority INTEGER NOT NULL DEFAULT 100, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  inventory_status TEXT NOT NULL DEFAULT 'pending' CHECK (inventory_status IN ('pending','verified','stale')),
  inventory_object_count INTEGER NOT NULL DEFAULT 0 CHECK (inventory_object_count >= 0),
  inventory_bytes INTEGER NOT NULL DEFAULT 0 CHECK (inventory_bytes >= 0),
  inventory_checked_at TEXT, inventory_reason TEXT, inventory_scan_id TEXT, inventory_scan_cursor TEXT,
  inventory_scan_object_count INTEGER NOT NULL DEFAULT 0 CHECK (inventory_scan_object_count >= 0),
  inventory_scan_bytes INTEGER NOT NULL DEFAULT 0 CHECK (inventory_scan_bytes >= 0),
  inventory_scan_started_at TEXT, UNIQUE(account_id,bucket_name)
);
INSERT INTO medidocs_storage_buckets_next SELECT * FROM medidocs_storage_buckets;

CREATE TABLE medidocs_storage_objects_next (
  id TEXT PRIMARY KEY, provider TEXT NOT NULL,
  account_id TEXT NOT NULL REFERENCES medidocs_storage_accounts_next(id),
  bucket_id TEXT NOT NULL REFERENCES medidocs_storage_buckets_next(id),
  object_key TEXT NOT NULL UNIQUE, size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0),
  content_type TEXT NOT NULL DEFAULT 'application/octet-stream', etag TEXT, document_path TEXT,
  visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private','public')),
  state TEXT NOT NULL DEFAULT 'ready' CHECK (state IN ('pending','ready','failed','archived')),
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, pending_size_bytes INTEGER,
  pending_content_type TEXT, pending_visibility TEXT, pending_reserved_bytes INTEGER NOT NULL DEFAULT 0,
  pending_previous_updated_at TEXT,
  pending_operation TEXT NOT NULL DEFAULT 'upload' CHECK (pending_operation IN ('upload','delete'))
);
INSERT INTO medidocs_storage_objects_next SELECT * FROM medidocs_storage_objects;

CREATE TABLE medidocs_storage_object_versions_next (
  id TEXT PRIMARY KEY, bucket_id TEXT NOT NULL REFERENCES medidocs_storage_buckets_next(id),
  object_id TEXT REFERENCES medidocs_storage_objects_next(id), object_key TEXT NOT NULL,
  provider_version_id TEXT NOT NULL, size_bytes INTEGER NOT NULL DEFAULT 0 CHECK (size_bytes >= 0),
  etag TEXT, is_latest INTEGER NOT NULL DEFAULT 0 CHECK (is_latest IN (0,1)),
  is_delete_marker INTEGER NOT NULL DEFAULT 0 CHECK (is_delete_marker IN (0,1)),
  last_modified TEXT, state TEXT NOT NULL DEFAULT 'ready' CHECK (state IN ('ready','pending_delete','deleted')),
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  UNIQUE(bucket_id,object_key,provider_version_id), CHECK (is_delete_marker=0 OR size_bytes=0)
);
INSERT INTO medidocs_storage_object_versions_next SELECT * FROM medidocs_storage_object_versions;

CREATE TABLE medidocs_storage_version_inventory_next (
  scan_id TEXT NOT NULL, bucket_id TEXT NOT NULL REFERENCES medidocs_storage_buckets_next(id),
  object_key TEXT NOT NULL, provider_version_id TEXT NOT NULL,
  size_bytes INTEGER NOT NULL DEFAULT 0 CHECK (size_bytes >= 0), etag TEXT,
  is_latest INTEGER NOT NULL DEFAULT 0 CHECK (is_latest IN (0,1)),
  is_delete_marker INTEGER NOT NULL DEFAULT 0 CHECK (is_delete_marker IN (0,1)),
  last_modified TEXT, PRIMARY KEY(scan_id,bucket_id,object_key,provider_version_id),
  CHECK (is_delete_marker=0 OR size_bytes=0)
);
INSERT INTO medidocs_storage_version_inventory_next SELECT * FROM medidocs_storage_version_inventory;

-- Remove children before parents, then restore the same table names.
DROP TABLE medidocs_storage_version_inventory;
DROP TABLE medidocs_storage_object_versions;
DROP TABLE medidocs_storage_objects;
DROP TABLE medidocs_storage_buckets;
DROP TABLE medidocs_storage_accounts;

ALTER TABLE medidocs_storage_accounts_next RENAME TO medidocs_storage_accounts;
ALTER TABLE medidocs_storage_buckets_next RENAME TO medidocs_storage_buckets;
ALTER TABLE medidocs_storage_objects_next RENAME TO medidocs_storage_objects;
ALTER TABLE medidocs_storage_object_versions_next RENAME TO medidocs_storage_object_versions;
ALTER TABLE medidocs_storage_version_inventory_next RENAME TO medidocs_storage_version_inventory;

CREATE UNIQUE INDEX idx_storage_accounts_provider_email
  ON medidocs_storage_accounts(provider,lower(account_email)) WHERE account_email IS NOT NULL;
CREATE UNIQUE INDEX idx_storage_accounts_credential_fingerprint
  ON medidocs_storage_accounts(credential_fingerprint) WHERE credential_fingerprint IS NOT NULL;
CREATE INDEX idx_storage_accounts_provider_status
  ON medidocs_storage_accounts(provider,status,priority);
CREATE INDEX idx_storage_buckets_allocation
  ON medidocs_storage_buckets(enabled,priority,used_bytes,capacity_bytes);
CREATE INDEX idx_storage_objects_document
  ON medidocs_storage_objects(document_path);
CREATE INDEX idx_storage_objects_bucket
  ON medidocs_storage_objects(bucket_id,state);
CREATE INDEX idx_storage_objects_pending
  ON medidocs_storage_objects(state,updated_at) WHERE state='pending';
CREATE INDEX idx_storage_object_versions_bucket_state
  ON medidocs_storage_object_versions(bucket_id,state,is_delete_marker);
CREATE INDEX idx_storage_object_versions_key
  ON medidocs_storage_object_versions(bucket_id,object_key,is_latest);
CREATE INDEX idx_storage_object_versions_object
  ON medidocs_storage_object_versions(object_id) WHERE object_id IS NOT NULL;
CREATE INDEX idx_storage_version_inventory_bucket_scan
  ON medidocs_storage_version_inventory(bucket_id,scan_id);
