# Firestore removal: Cloudflare D1 migration

## Status

- [x] Create an isolated migration branch.
- [x] Add a D1 schema that preserves Firestore document paths and JSON payloads.
- [ ] Inventory every browser and server Firestore operation.
- [x] Provision a dedicated D1 database on the existing Cloudflare account (no paid add-on created).
- [x] Deploy a protected D1 Worker gateway and bind it to the dedicated database.
- [ ] Add the Express-side repository layer and route all server/client data access through it.
- [x] Add an idempotent, paginated Firestore export/copy runner with bounded batches, dry-run mode, and persistent resume checkpoints.
- [x] Add an authenticated administrator endpoint to inspect migration progress without exposing checkpoint contents.
- [x] Add persistent checkpoints to a dedicated D1 compatibility document.
- [ ] Run and verify the full Firestore-to-D1 data copy.
- [ ] Move client reads/writes/listeners to the MediDocs API.
- [x] Move new administrator audit-log writes and reads to D1 (historical audit records remain in Firestore until the bulk copy).
- [x] Move user profile reads, registration writes, and last-login updates to authenticated D1 API endpoints.
- [x] Move administrator status/profile restoration and ban/subscription profile patches to D1-backed endpoints.
- [x] Move administrator user listing, expiring-subscription queries, expiry updates, and expired-account locking to D1-backed endpoints (bounded to 1,000 users / 500 expiry updates per request).
- [ ] Move server-side transactions, reports, course seeding, and payment writes/reviews.
- [x] Move administrator payment listing to a bounded D1-backed API (maximum 1,000 records); payment submission, approval, decline, and activation remain on Firestore pending an atomic D1 transition design and data parity.
- [ ] Verify record counts, representative records, permissions, and critical user flows.
- [ ] Switch production reads/writes to D1 and monitor.
- [ ] Remove Firestore SDK/Admin SDK and Firebase project database dependencies.

## Architecture decision

Use Cloudflare D1 (SQLite) as the sole application database. Keep Firebase Authentication temporarily because it is an identity provider, not Firestore; MediDocs will verify Firebase ID tokens while storing profiles, subscriptions, courses, resources, payments, study activity, and admin audit data in D1. This avoids forcing a password/account migration into the database migration.

The first D1 schema uses a document-compatible table keyed by the original Firestore document path. It preserves nested collection paths and arbitrary legacy JSON fields, making the initial cutover reversible and reducing data-shape risk. Add indexes for collection/path access and high-frequency lookup fields. Do not put document binaries in D1.

## Running and verifying the bulk copy

The migration runner requires the existing Firebase service-account JSON and the D1 gateway URL/secret as environment variables. These are already configured on the current Render web service, but their values are secret and are not exposed through the connected Render audit API. Do not paste them into chat or commit them.

From a trusted terminal with the migration branch checked out and those three values supplied locally:

```bash
npm install
# After Firestore's daily read quota has reset, make a small real copy first:
npm run migrate:firestore-to-d1 -- --limit=50
# Inspect the D1 records and checkpoint before continuing:
npm run migrate:firestore-to-d1 -- --limit=500
# Repeat bounded batches, then resume without a limit for the remaining data:
npm run migrate:firestore-to-d1
```

Avoid a full `--dry-run` against an exhausted or nearly exhausted Firestore quota: dry-run still scans Firestore and consumes read/API quota. The runner already performs the second proposed script's recursive root/subcollection traversal, but writes each page directly to the dedicated D1 compatibility table instead of building one potentially huge in-memory JSON array. This is the preferred migration path because it is paginated, idempotent, and checkpointed. It does not bypass Firestore quota; start only after read access is restored. The first `--limit=50` run is a controlled copy, not a read-only test.

The first command scans without writing. The limited copy is a small controlled test; the final command resumes from its D1 checkpoint. Keep the terminal output and compare the D1 checkpoint with the source scan before any cutover. Re-run a final reconciliation after application writes have been redirected or briefly paused; a long-running export while Firestore remains writable is not, by itself, a consistent point-in-time snapshot.

## Important implementation constraints

1. Do not disable or delete the current Firestore database during migration.
2. Do not change production traffic until a complete export/import and parity check passes.
3. The copy runner is idempotent and resumable. It pages each Firestore collection by document ID, stores its queue/cursor in `medidocs_migration_state/firestore-full-export-v1` in D1, and checkpoints only after a page has been written. A crash can replay the last page safely. Use `--reset-checkpoint` only to intentionally start a new full scan.
4. Preserve Firestore timestamps, arrays, nested maps, booleans, nulls, and document IDs during serialization.
5. Keep authorization server-side. Never trust a client-supplied UID, email, role, subscription, or document path.
6. Use parameterized SQL for every value. Restrict SQL identifiers to an explicit allowlist.
7. Keep D1 free-tier usage below its hard limits. Current published Workers Free D1 allowances are 5 million rows read/day, 100,000 rows written/day, and 5 GB aggregate storage; a single free database is limited to 500 MB. Queries stop working after the daily read/write allowance is reached, so index and bound every query and monitor usage.
8. No paid plan, paid service, or automatic upgrade is permitted without explicit approval.

## Firestore data domains found in the initial source audit

- Resource catalogue: `RESOURCES_STUDYPEDIA/{course}/semesters/{semester}/courseunits/{unit}/documents/{document}`
- User profiles and account status: `users`
- Payments and payment summaries: `payments`, `user_payments`
- Configuration: `config`
- Admin audit: `adminAuditLogs`
- Activity and reading analytics: `userActivitySessions` and nested `documents`
- Other client rules indicate bookmarks, recent searches, study notes, flashcards, quizzes, badges, document stats, learning reviews, study progress, quiz progress, chat messages, contact submissions, course ratings, downloads, notifications, study groups, announcements, trending, and articles.

This inventory is preliminary. The code audit must confirm every collection, query, listener, transaction, and endpoint before cutover.

## Provisioned Cloudflare resources

- D1 database: `medidocs-production`
- D1 database ID: `602c38c7-5b97-4891-9a16-d8b928cc538c`
- Primary location hint: `WEUR`
- Worker gateway: `medidocs-d1-gateway`
- Gateway URL: `https://medidocs-d1-gateway.kaigwaakram123.workers.dev`
- D1 binding: `MEDIDOCS_DB`
- Gateway secret binding: `MEDIDOCS_D1_SECRET` (secret value is not stored in Git)
- Render environment variables are saved without triggering a deployment:
  - `MEDIDOCS_D1_API_URL`
  - `MEDIDOCS_D1_API_SECRET`
  - `MEDIDOCS_D1_DATABASE_ID`

The existing `prosper-shs-cms` database was left untouched. The new D1 database currently contains only the compatibility schema tables; no Firestore production data has been copied yet.

## Migration runner

Run a dry-run first, then execute the copy from an environment that has the Firebase service-account JSON and the Render D1 gateway environment variables:

```bash
node scripts/migrate-firestore-to-d1.js --dry-run
node scripts/migrate-firestore-to-d1.js
```

The runner reads Firestore recursively, includes nested subcollections, pages each collection in batches of 100, and writes D1 batches of 30 documents through the authenticated Worker. It persists a resumable cursor/collection queue in D1 after each successful page. `--limit=N` is useful for a controlled partial run; rerun without a limit to continue from the saved checkpoint. `--reset-checkpoint` intentionally starts a fresh scan. `--dry-run` performs a read-only scan without writing documents or checkpoints. It never writes to or deletes from Firestore. Document binaries are not copied.
