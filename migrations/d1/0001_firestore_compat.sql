-- MediDocs Firestore-to-Cloudflare-D1 compatibility layer.
-- Preserve Firestore document paths and JSON payloads during the first migration.
-- Large binary files must remain outside D1 (future object-storage migration).

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS firestore_documents (
  path TEXT PRIMARY KEY NOT NULL,
  collection_name TEXT NOT NULL,
  document_id TEXT NOT NULL,
  parent_path TEXT NOT NULL DEFAULT '',
  data_json TEXT NOT NULL CHECK (json_valid(data_json)),
  created_at_ms INTEGER,
  updated_at_ms INTEGER,
  migrated_at_ms INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
);

-- Direct collection reads and collection-group queries.
CREATE INDEX IF NOT EXISTS idx_firestore_documents_collection_parent
  ON firestore_documents(collection_name, parent_path, document_id);

CREATE INDEX IF NOT EXISTS idx_firestore_documents_parent
  ON firestore_documents(parent_path, document_id);

CREATE INDEX IF NOT EXISTS idx_firestore_documents_updated
  ON firestore_documents(updated_at_ms);

-- Frequently filtered fields used by MediDocs. These are expression indexes,
-- so JSON payloads remain compatible with legacy Firestore documents.
CREATE INDEX IF NOT EXISTS idx_firestore_documents_user_email
  ON firestore_documents(json_extract(data_json, '$.email'))
  WHERE collection_name = 'users';

CREATE INDEX IF NOT EXISTS idx_firestore_documents_user_id
  ON firestore_documents(json_extract(data_json, '$.userId'))
  WHERE collection_name IN ('payments', 'user_payments');

CREATE INDEX IF NOT EXISTS idx_firestore_documents_payment_reference
  ON firestore_documents(json_extract(data_json, '$.reference'))
  WHERE collection_name = 'payments';

CREATE INDEX IF NOT EXISTS idx_firestore_documents_resource_status
  ON firestore_documents(json_extract(data_json, '$.status'))
  WHERE collection_name = 'documents';

CREATE TABLE IF NOT EXISTS medidocs_migration_state (
  migration_key TEXT PRIMARY KEY NOT NULL,
  source_name TEXT NOT NULL,
  cursor TEXT,
  rows_copied INTEGER NOT NULL DEFAULT 0,
  completed INTEGER NOT NULL DEFAULT 0 CHECK (completed IN (0, 1)),
  last_error TEXT,
  updated_at_ms INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
);

CREATE TABLE IF NOT EXISTS medidocs_database_meta (
  key TEXT PRIMARY KEY NOT NULL,
  value_json TEXT NOT NULL CHECK (json_valid(value_json)),
  updated_at_ms INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
);
