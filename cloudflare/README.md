# MediDocs Cloudflare D1 gateway

The Worker in `d1-worker.js` is an authenticated server-to-server data gateway for the MediDocs D1 database. It is not a public client database API.

## Resources

- D1 database: `medidocs-production`
- D1 database ID: `602c38c7-5b97-4891-9a16-d8b928cc538c`
- Worker: `medidocs-d1-gateway`
- Worker URL: `https://medidocs-d1-gateway.kaigwaakram123.workers.dev`
- D1 binding: `MEDIDOCS_DB`
- Secret binding: `MEDIDOCS_D1_SECRET`

The secret is provisioned in Cloudflare and stored in Render's environment as `MEDIDOCS_D1_API_SECRET`. It must never be committed to source control or exposed in React build variables.

## Routes

- `GET /health`: minimal health check; reports whether the D1 binding is present.
- `POST /v1/health`: authenticated D1 query probe.\n- `POST /v1/documents/get`: retrieve one document by full Firestore path.
- `POST /v1/documents/list`: list direct children of a collection path.
- `POST /v1/documents/query`: list direct children with equality/comparison filters.\n- `POST /v1/documents/group`: query all documents in a named collection group.
- `POST /v1/documents/write`: insert or replace one document; supports shallow JSON merge.
- `POST /v1/documents/delete`: delete one document by full path.
- `POST /v1/documents/batch`: atomically batch up to 100 set/update/delete operations.

All POST routes require `Authorization: Bearer <MEDIDOCS_D1_SECRET>`. The gateway uses parameterized SQL and validates document paths and filter fields. The Express-side client is in `server/d1-client.js`; a protected admin probe is available at `/api/admin/d1-status` once the migration branch is deployed.

## Migration runner

`scripts/migrate-firestore-to-d1.js` recursively copies root collections and nested subcollections in bounded batches. It is idempotent and safe to rerun from the beginning. Use `--dry-run` before a full copy. Firestore is not modified.

## Current limitations

This is an infrastructure and migration foundation, not a completed application cutover. The Express backend and browser still contain Firestore operations. Do not remove Firebase Firestore, change production reads/writes, or disable the existing database until the D1 repository adapter, client API migration, data parity checks, and critical workflow tests are complete.

D1 remains on the Workers Free tier. Cloudflare currently documents daily limits of 5 million rows read and 100,000 rows written, with 5 GB total account storage and a 500 MB per-database limit on Free. Exceeding daily limits causes D1 queries to fail until the reset; the app must monitor and stay within the $0/month ceiling.
