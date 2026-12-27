-- Expand MediDocs storage from fixed providers to a multi-account, multi-bucket registry.
-- Secrets are AES-GCM ciphertext encrypted by the storage Worker; never store raw API keys.
CREATE TABLE IF NOT EXISTS medidocs_storage_accounts (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL CHECK (provider IN ('cloudflare-r2','backblaze-b2')),
  label TEXT NOT NULL,
  account_email TEXT,
  credential_ciphertext TEXT,
  credential_iv TEXT,
  credential_fingerprint TEXT,
  credential_key_version INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','invalid')),
  priority INTEGER NOT NULL DEFAULT 100,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_verified_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_storage_accounts_provider_email
  ON medidocs_storage_accounts(provider,lower(account_email)) WHERE account_email IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_storage_accounts_credential_fingerprint
  ON medidocs_storage_accounts(credential_fingerprint) WHERE credential_fingerprint IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_storage_accounts_provider_status
  ON medidocs_storage_accounts(provider,status,priority);

CREATE TABLE IF NOT EXISTS medidocs_storage_buckets (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES medidocs_storage_accounts(id),
  bucket_name TEXT NOT NULL,
  endpoint TEXT,
  region TEXT,
  capacity_bytes INTEGER NOT NULL DEFAULT 0 CHECK (capacity_bytes >= 0),
  used_bytes INTEGER NOT NULL DEFAULT 0 CHECK (used_bytes >= 0),
  reserved_bytes INTEGER NOT NULL DEFAULT 0 CHECK (reserved_bytes >= 0),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  priority INTEGER NOT NULL DEFAULT 100,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(account_id,bucket_name)
);
CREATE INDEX IF NOT EXISTS idx_storage_buckets_allocation
  ON medidocs_storage_buckets(enabled,priority,used_bytes,capacity_bytes);

CREATE TABLE IF NOT EXISTS medidocs_storage_objects (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  account_id TEXT NOT NULL REFERENCES medidocs_storage_accounts(id),
  bucket_id TEXT NOT NULL REFERENCES medidocs_storage_buckets(id),
  object_key TEXT NOT NULL UNIQUE,
  size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0),
  content_type TEXT NOT NULL DEFAULT 'application/octet-stream',
  etag TEXT,
  document_path TEXT,
  visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private','public')),
  state TEXT NOT NULL DEFAULT 'ready' CHECK (state IN ('pending','ready','failed','archived')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_storage_objects_document
  ON medidocs_storage_objects(document_path);
CREATE INDEX IF NOT EXISTS idx_storage_objects_bucket
  ON medidocs_storage_objects(bucket_id,state);

CREATE TABLE IF NOT EXISTS medidocs_storage_events (
  id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  account_id TEXT,
  bucket_id TEXT,
  object_id TEXT,
  bytes_delta INTEGER NOT NULL DEFAULT 0,
  actor_uid TEXT,
  details_json TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_storage_events_created
  ON medidocs_storage_events(created_at);

-- Legacy fixed-provider counters remain intact during the compatibility period.
-- New allocations use medidocs_storage_buckets and object records.

-- Seed the two existing MediDocs origins without copying or moving any files.
-- Capacities are conservative operational caps; they are not provider billing guarantees.
INSERT OR IGNORE INTO medidocs_storage_accounts
(id,provider,label,status,priority,created_at,updated_at,last_verified_at)
VALUES
('r2-primary-account','cloudflare-r2','MediDocs primary Cloudflare R2','active',10,datetime('now'),datetime('now'),NULL),
('b2-primary-account','backblaze-b2','MediDocs primary Backblaze B2','paused',20,datetime('now'),datetime('now'),NULL);

INSERT OR IGNORE INTO medidocs_storage_buckets
(id,account_id,bucket_name,endpoint,region,capacity_bytes,used_bytes,reserved_bytes,enabled,priority,created_at,updated_at)
VALUES
('r2-primary-bucket','r2-primary-account','medidocs-files',NULL,NULL,9500000000,0,0,1,10,datetime('now'),datetime('now')),
('b2-primary-bucket','b2-primary-account','medidocs-archive','https://s3.us-east-005.backblazeb2.com','us-east-005',9500000000,0,0,1,20,datetime('now'),datetime('now'));
