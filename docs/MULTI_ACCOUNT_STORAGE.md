# MediDocs multi-account storage ledger

## Current design

MediDocs stores document binaries outside D1. D1 holds a registry of storage accounts, buckets, object locations, byte counters and audit events. The storage gateway chooses a bucket for each upload, reserves capacity atomically, uploads the object, and then records its exact location. Reads resolve the object key through the ledger and retain the existing MediDocs authentication checks.

The first registered origins are:
- Cloudflare R2 binding `MEDIDOCS_R2`, bucket `medidocs-files`.
- Backblaze B2 bucket `medidocs-archive`, using the existing `B2_KEY_ID` and `B2_APPLICATION_KEY` Worker secrets.

Additional B2 accounts are added from the administrator Storage tab with an owner email recorded for audit and duplicate-account prevention. Each account is initially paused. The administrator verifies its bucket credentials before the allocator can use it.

## Required D1 migration

Apply `migrations/d1/0003_multi_account_storage.sql` to the `medidocs-production` database before enabling the new routes. It creates:
- `medidocs_storage_accounts`
- `medidocs_storage_buckets`
- `medidocs_storage_objects`
- `medidocs_storage_events`

The migration seeds the existing R2 and B2 origins but does not move, overwrite or delete any existing files.

## Required Worker secrets

Keep the existing secrets:
- `B2_KEY_ID`
- `B2_APPLICATION_KEY`
- `MEDIDOCS_STORAGE_SECRET`

Add `MEDIDOCS_STORAGE_VAULT_KEY` as a Cloudflare Worker encrypted secret. Generate a random 32-byte value and Base64-encode it locally; never commit it, put it in D1, or send it to the browser. The Worker uses AES-256-GCM to encrypt each additional B2 key pair before persisting ciphertext and IV in D1.

PowerShell:
```powershell
$bytes = New-Object byte[] 32
$rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
$rng.GetBytes($bytes)
$vaultKey = [Convert]::ToBase64String($bytes)
$rng.Dispose()
$vaultKey
```

Add the printed value as the Worker secret named `MEDIDOCS_STORAGE_VAULT_KEY`. Do not paste the value into chat. Keep a secure offline backup: losing this key makes the encrypted credentials for additional accounts unrecoverable.

## Administrator APIs

The Render backend verifies the Firebase ID token and configured administrator email before proxying requests to the storage Worker:
- `GET /api/admin/storage/registry`
- `POST /api/admin/storage/accounts`
- `POST /api/admin/storage/accounts/:accountId/verify`
- `PUT /api/admin/documents/storage?documentPath=...&fileName=...`

The gateway endpoints are private behind `MEDIDOCS_STORAGE_SECRET`. B2 application keys are never returned by registry responses.

## Allocation and limits

- New uploads use the R2 and verified B2 bucket registry.
- Automatic selection prefers lower priority values and then the lowest relative utilization.
- Capacity is reserved with a conditional D1 update before upload and released on failure.
- The current gateway upload limit is 25 MiB per file.
- The free-mode per-bucket cap is 9.5 GB to leave operational headroom under a nominal 10 GB allowance.
- Register only accounts and buckets that MediDocs is authorized to use. The owner email must identify the actual account owner, and each Backblaze account should be represented once in the ledger. Do not duplicate registrations or use additional accounts to evade a provider's terms or billing limits. Each provider may change free allowances; monitor actual usage and billing independently.
- The 100 GB target is a capacity goal, not a guarantee of perpetual free storage.

## Rollout checklist

1. Apply D1 migration 0003.
2. Add `MEDIDOCS_STORAGE_VAULT_KEY` to the Worker.
3. Ensure `MEDIDOCS_STORAGE_SECRET` exists on the Worker and matching `MEDIDOCS_STORAGE_GATEWAY_SECRET` exists in Render.
4. Deploy the Worker from this branch to a preview/staging route and check `/health`.
5. Verify the existing primary B2 account and R2 binding from the admin Storage tab.
6. Register and verify one additional B2 bucket using a bucket-scoped key.
7. Upload a non-critical test document; verify the object ledger, read, download and Range request.
8. Only after tests pass, merge and schedule the Render production deployment.

Do not bulk-migrate Icedrive or remove legacy document URLs during this rollout. Existing objects and metadata remain the rollback path.

### Document filename normalization

Stored filenames are sanitized before use in download headers and object keys. The sanitizer replaces backslashes, forward slashes and platform-reserved filename characters, then collapses control whitespace and bounds the resulting name.
