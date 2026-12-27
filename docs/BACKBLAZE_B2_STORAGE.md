# MediDocs Backblaze B2 storage gateway

Private object storage only; the bucket remains private.

## Worker bindings
Plain-text variables:
- `B2_BUCKET_NAME=medidocs-archive`
- `B2_ENDPOINT=https://s3.us-east-005.backblazeb2.com`

Encrypted secrets:
- `B2_KEY_ID`
- `B2_APPLICATION_KEY`
- `MEDIDOCS_STORAGE_SECRET` (shared with the MediDocs backend)

The B2 application key should be scoped to this bucket with read/write permissions and no delete permission.

## MediDocs backend environment
- `MEDIDOCS_STORAGE_GATEWAY_URL=https://medidocs-storage-gateway.kaigwaakram123.workers.dev`
- `MEDIDOCS_STORAGE_GATEWAY_SECRET` (same value as the Worker secret)

Never expose the shared secret to the browser or commit it to Git.

## Worker API
- `GET /health`: public status flags only; no credential values.
- `PUT /v1/object?key=documents/...`: backend-only binary upload, max 25 MiB.
- `GET /v1/object?key=documents/...`: backend-only download with Range forwarding.
- All object operations require `Authorization: Bearer <secret>`.
- Keys are restricted to the `documents/` prefix. Delete is not implemented.

## Application route
The proposed admin upload route is:
`PUT /api/admin/documents/storage?documentPath=<Firestore-document-path>&fileName=<filename>`

It accepts a raw `application/octet-stream` body and a Firebase ID token. After upload, it adds B2 metadata to that one document while retaining the legacy Icedrive URL fields. Normal document reads still pass through MediDocs' existing Firebase and subscription checks.

## Rollout
1. Confirm Worker health flags are true.
2. Request a non-existent test key and expect 404; this validates B2 credentials without writing an object.
3. Upload one non-critical sample; verify byte count, ETag, range read and file rendering.
4. Keep Icedrive copies and metadata for rollback. No bulk migration or deletion.
5. Do not deploy the application branch to production until a reviewed pull request and controlled test.

Initial uploads are capped at 25 MiB because this first implementation buffers the object in Worker memory. Larger-file streaming/presigned transfer needs a separate tested implementation.
