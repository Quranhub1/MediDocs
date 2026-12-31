# MediDocs document-storage migration plan

## Objective

Retire Icedrive and other third-party document-host dependencies. Migrate original document bytes into the existing Backblaze B2 and Cloudflare R2 accounts, then serve documents through the existing MediDocs storage gateway and authenticated application routes.

## Target storage contract

- Backblaze B2 is the durable origin/archive copy.
- Cloudflare R2 is the primary application delivery copy and CDN origin.
- D1 is the authoritative document-storage manifest. It records the existing catalogue document path/ID, deterministic object key, byte size, MIME type, SHA-256, source provider/reference (migration provenance only), and independent B2/R2 verification states and timestamps.
- The frontend receives only MediDocs document identifiers and same-origin application URLs. It must not receive Icedrive, B2, or raw R2 credentials/URLs.
- A document is marked fully migrated only when both provider copies have been read back and their SHA-256 digests and sizes match the downloaded source bytes.
- The original external source reference is retained privately for reconciliation/rollback until the migration is signed off. It is not used as the normal serving URL after cutover.

## Required gateway changes

The deployed storage Worker currently accepts authenticated GET/PUT at /v1/object. GET honours provider=r2 or provider=backblaze-b2. PUT currently attempts R2 and then falls back to B2; it ignores the provider query parameter and does not replicate. That behavior is not sufficient for a dual-copy migration.

Implement explicit provider-specific PUT semantics. A provider-specific PUT must write only to the named provider and return that provider identity. Add a dedicated dual-copy operation (or orchestrated two explicit PUTs) with independent results. Never report success for both when only one succeeds. Make capacity accounting idempotent on overwrite: reserve only the size delta, release the prior object size when appropriate, and reconcile ledger state after failed writes. Add authenticated HEAD/metadata and streaming checksum verification support without exposing service credentials.

## Migration runner requirements

1. Dry-run is the default; --apply is explicit and requires an exact source-host allowlist.
2. Source fetching must validate HTTPS, every redirect, DNS/IP destinations, content length, streaming byte limits, MIME type and file signature. Never allow redirects to private, loopback, link-local, metadata-service or unapproved hosts.
3. Icedrive public shares are not direct file URLs. The provider documents public share links as browser pages with configurable expiry, download caps, passwords and download restrictions; Icedrive community support has stated public shares open a page where the recipient must click Download rather than exposing a direct download URL. Do not treat HTML landing-page scraping as a stable API. Validate supported share-link forms and any permitted public-download flow with a small manual canary before writing an adapter. Password-protected, expired, capped, download-disabled, encrypted/private or unavailable shares must be reported for manual resolution, not bypassed.
4. Classify sample/dummy placeholders, videos, external embeds, unknown extensions, missing sources and inaccessible files separately. Do not migrate generic sample PDFs as real content.
5. Preserve catalogue document IDs and paths. Use a deterministic object key derived from the canonical document path; avoid filename collisions.
6. Upload to B2 and R2 independently, read back each object, compare SHA-256 and size, then update the D1 manifest. Resume from per-provider states; do not re-download/re-upload verified copies unnecessarily.
7. Emit a resumable report with counts for scanned, eligible, sample, unsupported, missing, source-failed, B2-verified, R2-verified, both-verified and failed. Keep bounded concurrency and per-file errors.
8. Keep original metadata/source references until full reconciliation and an approved retention window have passed.

## Application delivery and access control

- Resolve a document using its canonical D1 document path and verified storage manifest.
- Keep Firebase Authentication temporarily for identity verification until the separate auth migration is approved.
- Perform subscription/free-view/entitlement checks server-side before issuing or streaming document bytes.
- Serve byte ranges, correct content type, safe Content-Disposition, ETag and private/no-store or correctly scoped CDN caching. Do not cache personalized authorization decisions as public content.
- Read Online and Download buttons should be enabled only when the document has a verified R2 object and a valid application delivery route. Do not enable buttons solely because a storageKey exists.
- Test PDF preview, office-document download, range requests, unauthorized access, expired sessions, free/subscriber access, and missing-object behavior.

## Rollout gates

1. Version and test the gateway changes locally/CI; deploy only after reviewing the exact Worker diff.
2. Validate B2 and R2 credentials/configuration using non-sensitive health/usage checks.
3. Run dry-run inventory and classify every source provider and placeholder.
4. Validate the Icedrive importer against a manually approved, non-sensitive sample share. No bulk Icedrive extraction based on undocumented page scraping.
5. Run a small approved canary; verify both copies and D1 manifest, then exercise application delivery.
6. Migrate in bounded resumable batches with checksums and reconciliation.
7. Confirm every real document is either dual-copy verified or explicitly dispositioned (manual source recovery, excluded sample, or unavailable).
8. Cut frontend delivery to MediDocs routes, verify production behavior, then remove third-party source dependencies. Do not delete external originals until explicit retention/cutover approval.

## Current known blockers

- The deployed Worker PUT is R2-first/B2-fallback, not dual-copy and does not honor provider selection.
- The existing migration runner handles only allowlisted direct HTTPS document URLs and blocks Icedrive/Google Drive/MEGA public share pages.
- The migration runner currently records only a single R2 storage key/provider and does not verify both B2 and R2.
- Icedrive's public share flow is a landing page with user-configurable password, expiry, download cap and download restriction; it does not provide a documented direct-download contract in the public help material reviewed.
- No migration was executed as part of this plan. No production Worker, D1 record, R2 object or B2 object was changed.


## D1-to-Turso database migration (separate from object-storage migration)

### Scope and invariants

- Replace both D1 access paths: the Node catalogue gateway used by `server/d1-client.js` and the operational database used by `cloudflare/storage-gateway-worker.js`.
- Keep Firebase Authentication and Firebase-owned user, payment and admin records in Firebase. Keep Cloudflare R2 bucket `medidocs-files` and Backblaze B2 bucket `medidocs-archive` unchanged.
- Preserve the existing schema and all rows, foreign-key-like path relationships, indexes, uniqueness constraints and triggers exactly as discovered from the production export. Do not invent or simplify storage-ledger tables.
- Preserve D1 ordered atomic batch behavior, conditional write/changes semantics, reservation and usage accounting, immutable object versions, reconciliation, catalogue metadata, document availability checks, subscription/ban checks and the three-free-view accounting transaction.
- Keep production D1 and its Worker bindings intact as rollback until a separately approved production cutover and rollback-retention period are complete.

### Migration gates and current state (2027-01-01)

1. Read-only production D1 metadata was retrieved through the Cloudflare database endpoint: database `medidocs-production`, 13 tables, reported database file size 10,280,960 bytes, D1 version `production`, read replication disabled. This metadata endpoint does not expose daily row-read quota usage, so it does not independently prove the quota counter has reset. No broad D1 row query was run.
2. The full production export endpoint accepted the request and reported `status=complete`. Export filename: `602c38c7-5b97-4891-9a16-d8b928cc538c-000000b2-00000000-00005152-c0d43ae7aff97437f2434ac9e16a4284.sql`. Export bookmark: `000000b2-00000000-00005152-c0d43ae7aff97437f2434ac9e16a4284`. The export used Cloudflare's D1-compatible dump format and included the whole database (no table filter, no schema/data omission).
3. The export API returned a one-hour signed download URL, but the available runtime could not retrieve the external R2-signed URL: the browser fetch rejected the host and the container download facility refused the URL because it could not verify it as an opened/downloadable page. Therefore the SQL file is not yet locally available, and its checksum, statement count, table inventory, data integrity and schema have not been validated. Do not import anything into Turso until this is resolved and the dump is inspected.
4. Current source tree has two materially different D1 consumers. The catalogue service calls the D1 Worker HTTP API; the storage gateway directly uses D1 prepared statements and ordered `.batch()` operations. The gateway also reads Firestore-mirrored document/user data for delivery eligibility and free-view accounting. These paths cannot safely be replaced by a generic one-query wrapper without preserving transaction semantics.
5. The repository dependency manifest does not yet include `@libsql/client`; no Turso adapter or schema migration has been implemented. No production D1 writes, Turso imports, Worker deployments, R2/B2 changes or Firebase record changes were made in this run.
6. Latest observed GitHub CI for main commit `b61eadc0c370af08de9718d15aa3173cef08266a` completed with failure: resource projection regression tests passed, lint failed, and the production build was skipped. Resolve the existing lint gate before relying on CI for migration validation.

### Next required steps

- Obtain the completed SQL dump through an approved download path (or rerun the export and download via a local Wrangler environment with the required Cloudflare D1 Edit permission). Keep the dump in a protected backup location; do not commit production data to Git.
- Validate dump integrity and parse every `CREATE TABLE`, index, trigger, view and insert; compare table and row counts with the source snapshot and preserve integer values exactly. Record checksums and export bookmark.
- Only after schema/data validation, import into Turso using a resumable, idempotent process and verify row counts, constraints, indexes and representative relationships.
- Implement and test a shared libSQL adapter for both access paths, including ordered atomic batches, affected-row semantics and all storage lifecycle/access-accounting invariants. Add integration tests against a disposable/staging Turso database.
- Keep production traffic on D1 until explicit cutover approval. Do not remove D1 bindings/databases or change R2/B2/Firebase configuration during preparation.
