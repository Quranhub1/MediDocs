# Storage upload reconciliation runbook

This runbook applies to the multi-account storage Worker after the D1 migrations in `migrations/d1` have been applied and the Worker version containing `/v1/admin/reconciliation` is deployed.

## Purpose

A provider PUT can time out after the provider has accepted the object. MediDocs then keeps the D1 object in `pending` and retains its capacity reservation. This is intentional: do not retry the same key with a different object or manually release the reservation until the provider state has been checked.

## Inspect pending objects

Send an authenticated GET request:

```http
GET /v1/admin/reconciliation
Authorization: Bearer <MEDIDOCS_STORAGE_SECRET>
```

The response lists pending object IDs, keys, provider/bucket, prior size, intended size, intended visibility, reserved bytes, and prior version timestamp. It does not expose provider credentials.

## Finalize an accepted upload

The endpoint performs a provider HEAD request and requires the provider object's content length to match `pending_size_bytes`.

```json
{
  "objectId": "<pending-object-id>",
  "action": "finalize"
}
```

If the old and intended sizes are equal, HEAD metadata cannot distinguish the replacement from the previous object. An operator must inspect/verify the provider object and provide an explicit attestation:

```json
{
  "objectId": "<pending-object-id>",
  "action": "finalize",
  "confirmSameSizeOverwrite": true,
  "reason": "Verified the replacement object in the provider console"
}
```

The reason must contain at least 12 characters. Finalization atomically marks the object ready, updates the bucket's used/reserved counters, clears pending metadata, and writes an audit event.

## Roll back a rejected upload

Rollback is allowed automatically only when provider state supports it:
- For a new object, the provider object must be absent.
- For an overwrite, the provider must still contain the prior object (its prior size must match, and differ from the intended size).

For a same-size overwrite, size metadata is inconclusive. Only after independently verifying that the provider rejected the replacement, an operator may attest:

```json
{
  "objectId": "<pending-object-id>",
  "action": "rollback",
  "confirmProviderRejected": true,
  "reason": "Verified the original object is still intact"
}
```

Rollback releases the reservation and either restores the prior D1 version timestamp or removes the new pending row. If provider state is missing or ambiguous, the endpoint refuses rollback and leaves the object pending.

## Concurrent reconciliation

Reconciliation actions are guarded by the pending object's current state. If another upload-cleanup or reconciliation request changes the row first, the losing request returns HTTP 409 and does not release the reservation again. Refresh the pending-object list before taking further action; do not retry based on a stale listing.

## Safety constraints

- Never clear pending rows or reserved capacity manually as a first response.
- Never finalize based only on the API's 503 response; verify the provider object.
- Never roll back an overwrite if the provider may already contain replacement bytes.
- The endpoint is protected by the storage service Bearer secret. Keep it out of source control, logs, screenshots, and chat.
- The reconciliation endpoint does not delete provider objects.
- Apply `0004_storage_pending_reconciliation.sql` only after `0003_multi_account_storage.sql` is present. The Worker must not be deployed before the schema migration is applied.
- Production migration and Worker deployment require explicit approval. The feature branch has not applied these changes to production.


## Provider inventory and capacity safety

A new bucket is not eligible for uploads until its provider inventory has been independently reconciled. The D1 bucket ledger is not proof of provider occupancy: existing R2/B2 objects may predate the multi-account registry, and legacy provider counters may not include them.

Migration `0005_storage_inventory_guard.sql` adds an inventory state to each registered bucket. New buckets default to `pending`. The upload allocator and its transactional reservation recheck require `inventory_status='verified'`; an unverified bucket is deliberately excluded even if its recorded `used_bytes` is zero.

Before enabling a bucket, an operator must obtain a complete provider-side inventory (including all object versions that count toward the provider's billable storage, where applicable), total its object count and bytes, and reconcile the result with the D1 object registry. Record the inventory snapshot and evidence in the operational change record. Do not mark a bucket verified from the current D1 usage counter alone.

The feature branch implements a paginated, authenticated inventory scanner at `POST /v1/admin/inventory`. Send `{"bucketId":"...","action":"start"}` to begin; if the response has `complete:false`, continue with `{"bucketId":"...","action":"continue","scanId":"..." }` until it completes. Each request processes at most one provider page, so large buckets can be scanned without one long-running Worker request.

For R2, the scanner follows the R2 binding's list cursor and totals all listed objects. For Backblaze B2, it uses S3 `ListObjectVersions` pagination and totals stored object versions, not just the latest visible key. The B2 application key must include the `listAllBucketNames` capability, which Backblaze documents as granting List Object Versions access even when the key is bucket-restricted. The final page compares provider object count and bytes against ready D1 object rows. Any pending D1 object, count mismatch, or byte mismatch leaves the bucket `stale`; only an exact match changes it to `verified`.

Starting a scan sets inventory status to `pending`, which blocks new allocation while the scan runs. Scan start is also atomically blocked by either pending logical-object operations or pending B2 version deletions, so an ambiguous exact-version delete cannot race inventory. A provider listing error leaves the scan pending so the same scan ID can be retried. A stale scan ID or concurrent page update returns HTTP 409. Resolve all pending uploads and reserved capacity before starting a scan. The scan-start D1 update independently checks for pending object rows, closing the race between the initial pending-count check and scan activation. R2 deletion is paused while an inventory scan is active, and the deletion state transition independently requires that no scan ID is active. This prevents MediDocs-initiated deletes from changing provider contents between inventory pages. Provider-side changes made outside MediDocs can still invalidate a scan; restart inventory if external writes or deletes occur.

This scanner verifies provider inventory against the current D1 registry; it does not import unregistered legacy objects. A mismatch therefore requires operator investigation and a controlled metadata import or provider cleanup before a new scan. Do not mark a bucket verified by manually editing its counters.

External provider writes/deletes and console-side object changes can make an inventory snapshot stale. Keep such mutations disabled during normal operation and repeat reconciliation before resuming allocation.


## Object deletion

Authenticated object deletion is available through `DELETE /v2/object?key=<object-key>` using the storage Bearer secret. The gateway first changes the D1 object to `state='pending'` with `pending_operation='delete'`, then calls the provider. It does not release bucket usage before provider deletion is confirmed.

- Confirmed R2 deletion removes the D1 object row, decrements bucket `used_bytes`, and writes the deletion audit event in one D1 batch.
- Backblaze B2 name-only deletion is rejected with HTTP 409. B2 buckets are versioned by default: a name-only S3 DELETE creates a delete marker and leaves older versions stored.
- A historical noncurrent B2 version can be permanently deleted with the exact provider version ID: `DELETE /v2/object?key=<object-key>&versionId=<provider-version-id>`. The gateway marks that version `pending_delete` before calling S3 DeleteObject with `versionId`; it decrements bucket usage only after confirmed deletion. Latest versions are rejected by this historical-cleanup route so the logical current object cannot silently become inconsistent.
- If exact-version deletion is ambiguous, inspect `GET /v1/admin/version-deletion`. Reconcile with `POST /v1/admin/version-deletion` and body `{"versionRecordId":"<version-ledger-row-id>"}`. The gateway issues a version-specific HEAD: absence finalizes the deletion and releases bytes; presence restores the version to ready and keeps bytes charged. An inconclusive HEAD leaves it pending.
- Backblaze B2 overwrites of an existing logical key remain rejected with HTTP 409. New B2 keys require a provider `x-amz-version-id` response and persist that exact version in the durable ledger during atomic upload finalization.
- A provider transport error during R2 deletion leaves the object pending and preserves the previous usage counter. Do not retry under a different key.
- For an ambiguous R2 deletion, inspect `GET /v1/admin/reconciliation`. Provider HEAD determines the safe action: use `finalize` only when the object is absent; use `rollback` only when the object is still present. The endpoint refuses an action that contradicts provider state.
- If D1 finalization fails after provider deletion, keep the pending row and reconcile it. The capacity counter is reduced only when the pending row is atomically removed.
- Migration `0006_storage_delete_reconciliation.sql` adds `pending_operation`; apply it after migrations 0003–0005 and before deploying code that handles delete operations.

Backblaze B2 version-history cleanup is implemented for exact noncurrent provider versions through the version-specific API and reconciliation workflow described below. The scanner counts all stored versions and delete markers and requires exact-set reconciliation against the durable version ledger. Latest-version deletion, name-only deletion, and overwrites of an existing logical B2 key remain blocked. Do not manually reduce B2 usage counters or delete versions outside the guarded workflow.


## Backblaze B2 version ledger (migration 0007)

Backblaze B2 is versioned. The logical row in `medidocs_storage_objects` represents the current MediDocs object, not the complete set of physical provider versions. Migration `0007_storage_object_versions.sql` introduces `medidocs_storage_object_versions` so each retained provider version can be represented by its exact provider version ID, key, size, latest-version flag, delete-marker flag, and lifecycle state.

Accounting rules for the version ledger:

- Every retained non-delete-marker version contributes its full `size_bytes` to bucket usage, including noncurrent versions.
- Delete markers are tracked as zero-byte metadata and do not contribute to stored object bytes.
- A version is identified by the tuple `(bucket_id, object_key, provider_version_id)`; a key alone is never a safe deletion target.
- A version enters `pending_delete` before a version-specific provider deletion. Its bytes remain charged until the provider confirms that exact version ID is permanently absent and D1 finalization succeeds.
- Ambiguous provider outcomes retain the pending row and its bytes for reconciliation.
- A logical current-object row may reference the latest non-delete-marker version. Historical versions remain in the version ledger independently.

Migration 0007 creates the schema only; it does not import provider versions, change existing usage counters, enable B2 overwrites, or enable B2 deletion. Existing B2 buckets remain fail-closed until a complete version inventory is reconciled by exact key/version ID, version count, delete-marker metadata, and byte totals. Aggregate count/byte equality alone is insufficient because different version sets can have identical totals.

Paginated per-version inventory staging, exact-set comparison, version-specific historical deletion/reconciliation, and atomic upload version-ID capture are implemented on the feature branch. This does not enable latest-version deletion, name-only deletion, or existing-key B2 overwrites; those remain HTTP 409. Do not apply migration 0007 to production without separate approval.


### B2 exact version inventory and upload ledger — 2026-12-28

Migration `0008_storage_version_inventory.sql` provides scan-scoped staging for provider version records. The B2 scanner now stages every `Version` and `DeleteMarker` from each paginated `ListObjectVersions` response, including the final page. Entries are keyed by scan ID, bucket, object key, and provider version ID; retries are idempotent. The final page moves the scan cursor to a guarded finalization sentinel before exact reconciliation, preventing a concurrent page request from finalizing the same scan.

B2 verification compares the complete staged set against `medidocs_storage_object_versions`: provider-only/mismatched rows, ledger-only rows, size mismatches, delete-marker mismatches, count differences, and byte differences all leave the bucket stale. Delete markers are zero-byte ledger entries. Aggregate count/byte equality alone cannot verify a bucket.

New B2 uploads now require the provider's `x-amz-version-id` response header. The exact provider version ID is inserted into `medidocs_storage_object_versions` in the same D1 batch as logical object finalization, bucket usage adjustment, and audit event. If B2 accepts the upload but does not return a version ID, the object remains pending and its reservation is retained for reconciliation.

Version-specific historical deletion and pending-version-delete reconciliation have since been implemented and are documented in the sections below. B2 overwrite of existing logical keys, latest-version deletion, and name-only deletion remain HTTP 409. Do not apply migrations 0007/0008 or deploy production until migration sequencing and the complete regression suite are reviewed and explicitly approved.


### Current implementation status — B2 version deletion

The version-specific historical deletion API and authenticated reconciliation endpoint are now implemented. The regression suite covers exact-version HEAD outcomes: 404 finalizes and releases bytes, 200 restores the ledger row to ready while retaining bytes, and inconclusive responses preserve pending state and accounting. B2 overwrite and latest-version deletion remain blocked. Earlier statements in this runbook describing version deletion/reconciliation as not yet implemented are superseded by this section and the implementation details above.
