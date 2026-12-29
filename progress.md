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


## Next work

1. Run the CI regression suite for the integration branch, fix any failures, and review the signed-token and cache behavior before deployment.
2. Run the migration script in dry-run mode against production D1, review eligible source hosts and unsupported providers, then migrate bounded batches to R2 with checksum read-back verification.
3. Add provider-specific importers or an operator-assisted path for Icedrive, Google Drive, and MEGA sources that cannot be fetched safely by the direct-HTTPS runner.
4. Deploy the Worker and application-server edge-delivery changes only after tests pass; verify inline viewing, downloads, range requests, entitlement revocation, and cache isolation.
5. Replace remaining server-side Firestore operations with D1, including atomic payment/subscription workflows, activity reporting, admin operations, and shared-document lookups.
6. Replace browser-side Firestore payment/subscription operations and Firebase Storage upload/list/delete helpers with authenticated APIs backed by D1/R2.
7. Remove Firestore SDK initialization and dependencies only after no runtime Firestore paths remain and production verification passes. Keep Firebase Auth unless separately migrated.
