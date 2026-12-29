-- Permit IDrive e2 S3-compatible accounts in the encrypted multi-account registry.
-- Rebuild only the parent account table; preserve every account ID so existing bucket
-- foreign keys continue to resolve after the replacement table takes the same name.
PRAGMA defer_foreign_keys = ON;

CREATE TABLE medidocs_storage_accounts_next (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL CHECK (provider IN ('cloudflare-r2','backblaze-b2','idrive-e2')),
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

INSERT INTO medidocs_storage_accounts_next
(id,provider,label,account_email,credential_ciphertext,credential_iv,credential_fingerprint,credential_key_version,status,priority,created_at,updated_at,last_verified_at)
SELECT id,provider,label,account_email,credential_ciphertext,credential_iv,credential_fingerprint,credential_key_version,status,priority,created_at,updated_at,last_verified_at
FROM medidocs_storage_accounts;

DROP TABLE medidocs_storage_accounts;
ALTER TABLE medidocs_storage_accounts_next RENAME TO medidocs_storage_accounts;

CREATE UNIQUE INDEX idx_storage_accounts_provider_email
  ON medidocs_storage_accounts(provider,lower(account_email)) WHERE account_email IS NOT NULL;
CREATE UNIQUE INDEX idx_storage_accounts_credential_fingerprint
  ON medidocs_storage_accounts(credential_fingerprint) WHERE credential_fingerprint IS NOT NULL;
CREATE INDEX idx_storage_accounts_provider_status
  ON medidocs_storage_accounts(provider,status,priority);
