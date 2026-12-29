-- One free document view per authenticated user/document pair.
-- The unique key plus a conditional INSERT in the storage Worker makes the
-- three-document allowance safe under concurrent requests.
CREATE TABLE IF NOT EXISTS medidocs_document_access (
  user_uid TEXT NOT NULL,
  document_path TEXT NOT NULL,
  viewed_at TEXT NOT NULL,
  PRIMARY KEY (user_uid, document_path)
);
CREATE INDEX IF NOT EXISTS idx_medidocs_document_access_uid
  ON medidocs_document_access(user_uid, viewed_at);

-- Historical free-view backfill is intentionally a separate, conditional
-- operation. Some valid D1 environments (including staging) do not have the
-- optional firestore_documents export table. Run the backfill only after
-- checking sqlite_master for that table and confirming its expected columns.
