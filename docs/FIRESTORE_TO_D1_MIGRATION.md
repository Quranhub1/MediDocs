# Firestore removal: Cloudflare D1 migration

## Status

- [x] Create an isolated migration branch.
- [x] Add a D1 schema that preserves Firestore document paths and JSON payloads.
- [ ] Inventory every browser and server Firestore operation.
- [ ] Provision a D1 database on the existing Cloudflare account (free plan only).
- [ ] Add a protected D1 data API and server-side repository layer.
- [ ] Export Firestore data and import it in resumable, verified batches.
- [ ] Move client reads/writes/listeners to the MediDocs API.
- [ ] Move server-side transactions, reports, course seeding, and payment workflows.
- [ ] Verify record counts, representative records, permissions, and critical user flows.
- [ ] Switch production reads/writes to D1 and monitor.
- [ ] Remove Firestore SDK/Admin SDK and Firebase project database dependencies.

## Architecture decision

Use Cloudflare D1 (SQLite) as the sole application database. Keep Firebase Authentication temporarily because it is an identity provider, not Firestore; MediDocs will verify Firebase ID tokens while storing profiles, subscriptions, courses, resources, payments, study activity, and admin audit data in D1. This avoids forcing a password/account migration into the database migration.

The first D1 schema uses a document-compatible table keyed by the original Firestore document path. It preserves nested collection paths and arbitrary legacy JSON fields, making the initial cutover reversible and reducing data-shape risk. Add indexes for collection/path access and high-frequency lookup fields. Do not put document binaries in D1.

## Important implementation constraints

1. Do not disable or delete the current Firestore database during migration.
2. Do not change production traffic until a complete export/import and parity check passes.
3. Migration must be resumable and idempotent; use the full Firestore path as the stable primary key.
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
