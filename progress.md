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

## Next work

1. Replace remaining server-side Firestore reads/writes with D1 operations, preserving authorization and transactional invariants for payments and subscriptions.
2. Replace browser-side Firestore payment/subscription operations with authenticated server endpoints.
3. Migrate document objects and thumbnails to Cloudflare R2, populate validated `storageKey` metadata, and replace Firebase Storage upload/list/delete paths.
4. Verify all user/admin flows, document range/inline/download behavior, and production access controls.
5. Remove Firestore SDK initialization and dependencies only after no runtime Firestore paths remain and production verification passes. Keep Firebase Auth unless separately migrated.
