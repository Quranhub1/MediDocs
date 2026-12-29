# MediDocs Progress

## 2026-12-29 — Cloudflare cutover audit

- Confirmed the active working branch is `integration/cloudflare-storage-document-delivery` in `Quranhub1/MediDocs`.
- Confirmed the Firestore-to-D1 export previously completed with 8,787 migrated records; this does not mean runtime Firestore dependencies have been removed.
- Confirmed course, semester, unit, and document catalogue reads already use the Cloudflare D1 gateway through `server/routes/d1-resource-reads.js`.
- Confirmed authenticated document delivery has a Cloudflare gateway path in `server/routes/d1-document-content.js`, including UID verification, document-path validation, access checks, range forwarding, and private/no-store response handling.
- Confirmed D1-backed profile and selected user-data endpoints exist in `server/routes/d1-user-data.js`.
- Remaining Firestore dependencies are still present in `server.js`: admin audit logs, placeholder seeding, recursive course deletion, Paystack configuration, payment submission/transaction handling, legacy document/shared-link lookup, resource index generation, featured-document rotation, thumbnail metadata writes, activity/session tracking, daily reporting, and expiring-subscription queries.
- Remaining browser Firestore dependencies are present in `src/services/FirestoreService.js`: subscription activation, payment approval/decline transactions, subscription expiry updates, and expired-subscription locking.
- `src/firebase.js` still initializes Firestore and Firebase Storage. Firebase Authentication is still used for ID-token verification and should remain until a separate authentication migration is approved.
- Document upload/list/delete/folder helpers still use Firebase Storage. Existing D1 document delivery requires a `storageKey` under `documents/`; documents without that metadata cannot yet be served from Cloudflare R2.
- The checked-in D1 worker exposes document CRUD/query endpoints. The local migration exporter and migration checkpoint files seen in the user's working tree are not present on this GitHub branch.
- No Firestore shutdown or production cutover was performed during this audit.

## 2026-12-29 — Production storage schema repair

- Compared production D1 with staging. Production was missing the storage account/bucket registry, object ledger, version inventory, and document-access tables required by the deployed storage Worker; staging already had these tables.
- Applied repository migrations `0003_multi_account_storage.sql` through `0010_idrive_e2_provider.sql` to production D1 in order and recorded all eight in the standard `d1_migrations` ledger.
- Verified production now has the storage account, bucket, object, event, object-version, version-inventory, and document-access tables.
- Verified the production registry has the seeded Cloudflare R2 and Backblaze accounts and buckets. Both bucket inventories remain pending; Backblaze is paused until its provider credentials and inventory are verified.
- Verified the storage object ledger is empty and all 7,027 resource-document records still lack an R2 `storageKey`. No document bytes have been migrated yet.
- Fixed a migration-runner read-back defect: after upload, the verification request now checks the expected provider instead of defaulting to Backblaze. The hardened `/v2/object` endpoint returns the registry label (`cloudflare-r2` for R2), which the runner validates.
- The production schema is now prepared for storage inventory and migration. No Firestore reads/writes have been shut down and no application traffic has been switched off Firebase.


## 2026-12-29 — R2 inventory and migration runner

- Queried Cloudflare's production R2 API directly: `medidocs-files` is empty (no objects), so its inventory was verified as a complete zero-object inventory in the production D1 ledger. This was not inferred from a zero-initialized counter.
- Confirmed the production R2 account is active and its bucket is inventory-verified; the Backblaze archive account remains paused with inventory pending. No backup-provider data was changed.
- Confirmed the R2 bucket has no custom domain attached and its managed `r2.dev` hostname is disabled. The existing storage Worker remains the intended delivery entry point; a branded hostname is not configured in this Cloudflare account.
- Audited the 7,027 resource-document source records: 7,021 have an HTTPS source, 6 have no HTTPS source, and 6,797 point to the W3C dummy PDF sample. Remaining source hosts include Icedrive, Google Drive, MEGA, YouTube, and a small number of direct external hosts; provider-specific importers will be needed for the blocked providers.
- Updated the migration runner so a verified R2-only migration is allowed; a verified Backblaze backup bucket is optional. Upload response verification matches the `/v2/object` registry provider label, and post-upload read-back checks the expected provider.
- The production R2 bucket is ready for eligible direct-HTTPS documents, but no source files have been copied yet. The migration runner still needs a dry run and explicit exact-host allowlisting before apply.



## 2026-12-29 — Authenticated Cloudflare edge delivery

- Added a signed, short-lived document URL flow: the application server verifies Firebase identity and requests the existing D1 entitlement check, then redirects the browser to the Cloudflare Worker instead of proxying document bytes through the application server.
- Added Worker-side HMAC token verification, document/profile/subscription checks, free-view grant checks, R2 object-ledger validation, and stale-object/version checks before every edge-cache lookup.
- Added private document edge caching with a versioned cache key. Authorization is rechecked before cache reads; browser responses remain `private, no-store`; range requests bypass the shared cache.
- Added CORS range-header support and safe inline/attachment filename handling for the signed Worker route.
- Updated the Worker entitlement check to correctly parse Firestore Timestamp-shaped subscription expiry values as well as ISO date strings.
- Updated server-route and Worker regression tests for signed redirects, invalid/expired signatures, subscription and free-view checks, banned accounts, cache authorization ordering, range bypass, and timestamp-shaped expiry values.
- These source changes are committed to the integration branch only. The production Worker and application server have not been deployed with the new edge route; no live traffic has been switched.



## 2026-12-29 — CI validation and viewer compatibility

- Added CORS headers to private-document error responses so browsers receive useful authorization and expiry errors instead of opaque cross-origin failures.
- Added the Office web-viewer handoff: `link=1` now returns a short-lived signed absolute Worker URL, and the frontend resolves absolute or relative links correctly.
- Fixed the Worker test assertion found by the first CI run. The latest CI run (#1076) passed resource regression tests, all 57 storage Worker tests, migration-runner syntax validation, frontend tests, ESLint, production build, and build-artifact checks.
- Confirmed the production export has no `freeDocumentViews` collection and no `freeDocumentViewCount` field in user profiles; there is no per-document historical free-view collection to backfill from this D1 export.
- Source inventory indicates 127 non-sample Icedrive documents (142 Icedrive records, 15 marked sample), 52 Google Drive, 12 MEGA, and 9 YouTube records. These blocked provider sources need provider-specific importers; the direct HTTPS runner should not try to fetch them as ordinary files.
- Opened draft PR #93 for review and CI. No merge or deployment was performed.



## 2026-12-29 — Icedrive synced-folder importer

- Added `scripts/import-icedrive-synced-files.js` as an operator-assisted bridge for the 127 non-sample Icedrive source records. It uses files synchronized by the official Icedrive desktop client; it does not scrape share pages, request Icedrive credentials, or depend on unsupported public-share download URLs.
- Added a manifest export mode that lists eligible Icedrive document records from D1 and creates an explicit document-path-to-local-file mapping template. Ambiguous filenames are not auto-matched.
- Added dry-run and apply modes. Apply requires a verified R2 bucket ID and the existing D1/storage gateway credentials supplied through environment variables; each file is size-bounded, extension-checked, PDF/Office-signature checked, uploaded to R2, read back and SHA-256 verified, then marked verified in D1.
- Added path traversal and symlink-escape checks for mapped local files, duplicate document-path rejection, Icedrive-host validation, and MIME metadata based on file extension. Before importing, the script reloads live D1 records and requires each manifest path and source URL to match the current Icedrive record; already verified R2 records are skipped.
- Updated CI to run `node --check` against both storage migration scripts.
- No manifest was exported, no local synced files were accessed, and no objects were uploaded. This code is on the integration branch only; it has not been deployed or merged.

### Icedrive importer operator sequence

1. Run `node scripts/import-icedrive-synced-files.js --export-manifest --output=icedrive-import-manifest.json` from the repository with the existing D1 API environment variables configured.
2. Fill each manifest entry's `filePath` with the matching relative path under the Icedrive desktop-sync folder. Keep ambiguous records blank until manually resolved.
3. Run a dry run: `node scripts/import-icedrive-synced-files.js --manifest=icedrive-import-manifest.json --source-dir="C:\\Icedrive"`.
4. Review skipped/unmapped entries and errors. Only then apply with `--apply --r2-bucket-id=<verified-production-R2-bucket-id>` and the existing D1 and storage gateway environment variables.

## Next work

1. Run the R2 migration runner in dry-run mode against production D1, review the seven eligible direct-HTTPS records and exact-host allowlist, then migrate verified batches to R2.
2. Implement a provider-specific importer for the 127 non-sample Icedrive files; assess Google Drive and MEGA import paths separately. YouTube entries require a different content policy and are not document-file downloads.
3. Deploy the Worker and application-server edge-delivery changes after PR review; verify inline viewing, downloads, range requests, entitlement revocation, and cache isolation against real R2 objects.
4. Replace remaining server-side Firestore operations with D1, including atomic payment/subscription workflows, activity reporting, admin operations, and shared-document lookups.
5. Replace browser-side Firestore payment/subscription operations and Firebase Storage upload/list/delete helpers with authenticated APIs backed by D1/R2.
6. Remove Firestore SDK initialization and dependencies only after no runtime Firestore paths remain and production verification passes. Keep Firebase Auth unless separately migrated.


## 2026-12-29 — Existing-document delivery inspection (IDrive E2, no migration)
- User clarified the immediate goal: keep existing document binaries in the external object store and restore MediDocs Read Online and Download through Cloudflare; do not copy/move binaries into R2 in this phase.
- Inspected PR #92, currently open as a draft against migration/cloudflare-user-data-api (not production main). Its latest head has two successful CI runs.
- The PR src/utils/documentActions.js routes both Read Online and Download exclusively through /api/document/content; it no longer uses the legacy direct URL/Firebase Storage fallback. getDocumentFullPath() must resolve the canonical eight-segment MediDocs resource path.
- The PR server/routes/d1-document-content.js rejects any document unless storageProvider is cloudflare-r2 and storageR2Verified is true. It does not accept idrive-e2 assignments.
- The Worker privateDocumentContent() independently enforces the same R2-only restriction, requires the R2 binding, looks up only provider=cloudflare-r2 objects, and reads bytes with getFromR2(). This is the delivery blocker even though the Worker already has an S3-compatible IDrive E2 adapter for /v2/object and public assets.
- The separate scripts/import-icedrive-synced-files.js is explicitly an Icedrive desktop-sync to R2 importer; it uploads local copies into R2 and changes document metadata. It is not the required direct IDrive E2 delivery path and must not be run for this task.
- The staging registry currently contains two medidocs2 IDrive E2 account rows, both invalid, with pending inventory. Therefore live reads cannot be proven until the intended account credentials verify and provider inventory/object ledger is reconciled. No storage objects were moved, uploaded, deleted, or made public.
- Next implementation: add provider-neutral private document reads for verified idrive-e2 objects using the existing S3-compatible adapter, preserve signed-token and entitlement checks, keep Cloudflare edge caching private and authorization-gated, then wire all document cards to the canonical document path. Before live enablement, inventory existing IDrive objects and map existing document records to exact object keys without changing binary locations.
