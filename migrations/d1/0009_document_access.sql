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

-- Preserve distinct-document free-view history already copied from Firestore.
-- This prevents a previously viewed document from consuming a second allowance.
INSERT OR IGNORE INTO medidocs_document_access(user_uid,document_path,viewed_at)
SELECT substr(parent_path,7), json_extract(data_json,'$.documentPath'),
       COALESCE(json_extract(data_json,'$.viewedAt'), datetime('now'))
FROM firestore_documents
WHERE collection_name='freeDocumentViews'
  AND parent_path LIKE 'users/%'
  AND length(substr(parent_path,7)) BETWEEN 1 AND 180
  AND json_extract(data_json,'$.documentPath') IS NOT NULL;
