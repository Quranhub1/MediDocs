-- OPTIONAL ONE-TIME BACKFILL.
-- Execute only when sqlite_master confirms firestore_documents exists and
-- contains collection_name, parent_path, and data_json.
INSERT OR IGNORE INTO medidocs_document_access(user_uid,document_path,viewed_at)
SELECT substr(parent_path,7), json_extract(data_json,'$.documentPath'),
       COALESCE(json_extract(data_json,'$.viewedAt'), datetime('now'))
FROM firestore_documents
WHERE collection_name='freeDocumentViews'
  AND parent_path LIKE 'users/%'
  AND length(substr(parent_path,7)) BETWEEN 1 AND 180
  AND json_extract(data_json,'$.documentPath') IS NOT NULL;
