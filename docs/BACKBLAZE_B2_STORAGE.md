# MediDocs dual-provider object storage

MediDocs uses two independent private object stores behind one authenticated Worker gateway.

## Providers and allocation

- Cloudflare R2 bucket: \`medidocs-files\` (primary).
- Backblaze B2 bucket: \`medidocs-archive\` (overflow/secondary).
- The storage gateway reserves capacity in the D1 \`medidocs_storage_usage\` ledger before each upload.
- Each provider has a conservative 9.5 GB application allocation, leaving headroom below the nominal 10 GB free storage allowance.
- New uploads go to R2 while its allocation has room; once full, uploads go to B2.
- If an R2 upload fails, its reservation is released and the gateway attempts B2.
- If both allocations are full, the gateway returns HTTP 507. It does not silently enable paid storage.
- The ledger is an application-side allocation counter. It must be reconciled against actual bucket usage before importing objects created outside this gateway.

The combined nominal free-storage target is approximately 20 GB across two separate providers, not one physically pooled bucket. Provider usage is tracked independently. API operations, egress, and other billable usage still need to remain within each provider's free allowances.

## Worker bindings

Plain-text variables:
- \`B2_BUCKET_NAME=medidocs-archive\`
- \`B2_ENDPOINT=https://s3.us-east-005.backblazeb2.com\`

R2 binding:
- \`MEDIDOCS_R2\` → \`medidocs-files\`

D1 binding:
- \`MEDIDOCS_STORAGE_DB\` → \`medidocs-production\`

Encrypted secrets:
- \`B2_KEY_ID\`
- \`B2_APPLICATION_KEY\`
- \`MEDIDOCS_STORAGE_SECRET\` (shared with the MediDocs backend)

The B2 application key should be scoped to this bucket with read/write permissions and no delete permission. R2 and B2 buckets remain private.

## D1 usage ledger

The migration creates \`medidocs_storage_usage\` with rows for \`r2\` and \`backblaze-b2\`. Capacity reservation uses a conditional atomic update to avoid concurrent uploads overshooting the application allocation. Failed uploads release their reservation.

The initial bucket checks found no objects in either MediDocs bucket. If files are later uploaded outside the gateway, reconcile the ledger before relying on its remaining-capacity values.

## MediDocs backend environment

- \`MEDIDOCS_STORAGE_GATEWAY_URL=https://medidocs-storage-gateway.kaigwaakram123.workers.dev\`
- \`MEDIDOCS_STORAGE_GATEWAY_SECRET\` (same value as the Worker secret)

Never expose the shared secret to the browser or commit it to Git.

## Worker API

- \`GET /health\`: public readiness flags only; no credential values.
- \`GET /v1/usage\`: private provider usage ledger; requires Bearer authentication.
- \`PUT /v1/object?key=documents/...\`: backend-only upload; R2 primary, B2 overflow; max 25 MiB.
- \`GET /v1/object?provider=r2&key=documents/...\`: private R2 read with single-byte-range support.
- \`GET /v1/object?provider=backblaze-b2&key=documents/...\`: private B2 read with Range forwarding.
- All object operations require \`Authorization: Bearer <secret>\`.
- Keys are restricted to the \`documents/\` prefix. Delete is not implemented.

## Application route

Admin-only upload route:
\`PUT /api/admin/documents/storage?documentPath=<Firestore-document-path>&fileName=<filename>\`

It accepts a raw \`application/octet-stream\` body and a Firebase ID token. After upload, it records the returned provider, object key, ETag and size in the target document while retaining legacy Icedrive URL fields. Normal document reads still pass through MediDocs' existing Firebase and subscription checks.

## Rollout and safety

1. Confirm Worker health flags and the private usage endpoint.
2. Request a non-existent test key from each provider and expect 404; this validates credentials without writing an object.
3. Upload one non-critical sample; verify returned provider, byte count, ETag, range read and file rendering.
4. Keep Icedrive copies and metadata for rollback. No bulk migration or deletion.
5. Do not deploy the application branch to production until a reviewed pull request and controlled test.

Initial uploads are capped at 25 MiB because this first implementation buffers the object in Worker memory. Larger-file streaming/presigned transfer needs a separate tested implementation.

### Gateway URL normalization

The backend trims one trailing slash from `MEDIDOCS_STORAGE_GATEWAY_URL` before appending API paths. Configure the value as the Worker origin, with or without a trailing slash; both forms resolve to the same `/v1/object` endpoint.
