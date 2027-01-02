## 2026-12-31 — Confirm Turso credentials configured in Render
- Verified that the Render production service now has both `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` configured. Render exposes key names only; the token value was not read or disclosed.
- The Render service has not been redeployed for this check. Existing D1 environment keys remain in place for rollback and because the application has not yet been migrated.
- Confirmed the production Cloudflare storage Worker still has its D1 binding. A separate Turso token secret and a Worker-compatible libSQL adapter are required before that Worker can be moved off D1.
- No Turso connection, schema, or data operation has yet been performed; no production traffic or storage records have been changed.
- Next: inspect/export the complete D1 schema and data when the quota permits, implement transaction-preserving Node and Worker database adapters, provision the Worker secret securely, and validate migration in staging before cutover.

## 2026-12-31 — Turso production endpoint received
- Received the production Turso libSQL endpoint for `medidocs-production`: `libsql://medidocs2-quranhub1.aws-us-west-2.turso.io`.
- Audited the Render production service and confirmed it currently has the legacy D1 gateway environment keys; no Turso client dependency or adapter is present in `package.json` yet.
- The production application still has two D1 responsibilities: catalogue/document metadata and the storage gateway's transactional operational ledger. The Worker also reads mirrored user/document entitlement records, so migration must preserve access-control and free-view semantics.
- No database export/import, schema mutation, Worker deployment, or D1 retirement has been performed. The Turso auth token has not been provided and must be configured securely as a secret, not committed or pasted into chat.
- Next: add the non-secret Turso URL to Render without triggering a deployment; then implement and test the transaction-safe libSQL adapter and migrate the complete D1 schema/data before switching traffic. Cloudflare Worker credentials/configuration and the D1 rollback path must remain intact until staging and production verification pass.

## 2026-12-30 — Investigate uploaded document title metadata
- Identified the production D1 database `medidocs-production` in Cloudflare account `dc29158804c3f145933cb45202ab5655`.
- Attempted a read-only schema inspection to locate the uploaded document record and verify the title/name/filename fields. Cloudflare rejected the query because the account had exhausted its daily D1 free-tier row-read allowance.
- No database rows or document metadata were modified. The exact title entered during the upload remains unverified until D1 reads are available again or the canonical Firestore record can be inspected through an authorized live path.
- Next: retry the production record lookup after the D1 quota resets, then compare the canonical document record with the public catalogue projection and correct any metadata mismatch.


## 2026-12-30 — Add automatic live administrator catalogue refresh
- Added an immediate authenticated live catalogue refresh when the Admin Dashboard opens.
- Added automatic refresh every 30 seconds while the dashboard tab is visible, plus refresh on browser focus and when the tab becomes visible again.
- Prevented overlapping refresh requests and clear the interval/listeners when the dashboard unmounts.
- Refreshes use the authenticated no-store admin endpoint; no cached catalogue response is used.
- Deployment and production behaviour verification pending.


## 2026-12-30 — Remove administrator profile cache
- Removed the five-minute administrator profile response cache so admin-status/profile reads also reflect the current authenticated account record.
- Administrator data endpoints now avoid server-side stale response caches; the public catalogue cache remains isolated from authenticated admin catalogue reads.
- Production deployment and authenticated workflow verification pending.


## 2026-12-30 — Remove stale cached data from administrator catalogue and reports
- Confirmed the public resource-index endpoint ignored the dashboard's `refresh=1` parameter and served a six-hour in-memory snapshot. This was the reason an administrator could delete a record successfully while continuing to see it in the dashboard.
- Added an authenticated `GET /api/admin/resources/index` endpoint that rebuilds the catalogue directly from the current Firestore hierarchy on every request, sends no-store headers, and returns an explicit service error instead of a stale cached snapshot when the live read fails.
- Changed Admin Dashboard initial catalogue loading and manual/post-mutation refreshes to use the authenticated live endpoint with browser caching disabled. Removed the 30-minute polling loop that repeatedly fetched the public cached index.
- Removed ten-minute in-memory caching and stale-data fallback from the administrator daily report and expiring-subscription endpoints. User and payment management remain backed by Firestore realtime listeners.
- Public catalogue/SEO caching remains separate from authenticated administrator reads to avoid unnecessary public Firestore scans. Authorization-profile caching is not used as a source of administrative catalogue, user, payment, or report data.
- Validation and Render deployment are pending; the production admin workflows have not yet been end-to-end tested.


## 2026-12-30 — Repair administrator document deletion and show semester in document list
- Replaced the client-only Firestore delete with an authenticated server-side administrator endpoint that deletes the canonical Firestore document and its Cloudflare D1 catalogue mirror.
- Added D1 deletion support and invalidate the server-side resource index cache after the mirror is removed, so deleted documents do not reappear from stale catalogue results.
- Made the Admin Dashboard refresh function perform a real forced resource-index refresh instead of logging that refresh is listener-driven while doing nothing.
- Added a Semester column to the Admin Dashboard Documents table, resolving the semester name from the loaded course/semester hierarchy with document metadata and ID fallbacks.
- Validation and Render deployment are pending; no production document was deleted as part of this code change.

# MediDocs Progress

## 2026-12-29 — iDrive E2 storage registration audit

- Inspected the connected GitHub repository and the deployed Cloudflare staging storage Worker directly.
- Confirmed the staging Worker uses D1 database `medidocs-staging`, R2 bucket `medidocs-staging-files`, and an encrypted credential vault.
- Confirmed the Worker supports `idrive-e2` registration and applies a maximum per-bucket capacity of 10,000,000,000 bytes (10 GB).
- Audited the D1 storage registry without reading credential ciphertext or secret values. Two iDrive E2 registrations exist for bucket `medidocs2`: an older `us-west-4` entry and the newer `us-midwest-1` entry. Both are currently marked `invalid`; neither has a verified provider inventory.
- The newer entry has a 10 GB capacity and endpoint `https://s3.us-midwest-1.idrivee2.com`. The configured region is derived from that endpoint. Although bucket placement is not a user-facing selection, the S3 SigV4 signer requires a region and the Worker validates that it matches the endpoint hostname.
- Cloudflare confirms the Worker has the credential-vault key and admin/service secret bindings, but Cloudflare does not expose existing secret values. The local iDrive access-key file is not attached to this conversation, so its secret access key cannot be read here.
- No credentials were changed, no account was re-registered, no inventory scan was started, and no storage object was uploaded or deleted. The new account must be verified successfully before it can be allocated for uploads.
- Next action: securely submit the access-key file contents through the existing authenticated admin registration flow, then verify the newer `us-midwest-1` account and run a provider inventory scan. Do not use or re-enable the older `us-west-4` registration.


## 2026-12-29 — Production document-link audit (read-only)
- Queried the production D1 database `medidocs-production` directly using read-only SQL; no records were changed.
- The `documents` collection contains 7,030 records. Of these, 4,745 have a non-empty `fileUrl`, 6,985 have a non-empty `filePath`, and none has a `storageKey`.
- Host breakdown for `fileUrl`: 4,727 records point to the W3C dummy PDF test fixture, 16 point to Icedrive share links, one points to maritime.solent.ac.uk, one to actualfirstaid.com, and 2,285 have no `fileUrl`.
- The 4,727 W3C links are sample records (`isSample=true`) and all point to the same dummy PDF. Opened the W3C PDF successfully; it is reachable but is not a real study document.
- Of the 16 Icedrive links, one is marked non-sample and 15 are marked sample. Direct Icedrive URL inspection through the available web viewer returned inaccessible; this is not proof that the shares are broken. Actual authenticated MediDocs Read Online/Download click-flow has not yet been executed.
- Inspected `main` branch `src/utils/documentActions.js`: it recognizes Icedrive as a cloud source, routes it through `/api/document/content`, and uses authenticated requests for download; Read Online dispatches to the document reader. Need verify the deployed backend route and exercise the UI with a signed-in test account before declaring the buttons functional.
- Next: test the production app UI using a signed-in session, first with one sample and the one non-sample Icedrive record; capture the actual HTTP response and browser outcome for both Read Online and Download. Keep all database records and source files unchanged.


## 2026-12-29 — Production UI and delivery-route verification (read-only)
- Inspected the authenticated production browser tab at `https://medidocs.onrender.com/documents`; the account is signed in and the page displays three live document cards under Certificate Pharmacy → Pharmaceutical Chemistry 1, each with Read online and Download controls.
- Queried the exact three D1 records. Their source links are: NOTES PDF (`filepath` → Icedrive share), QUESTIONS (`filepath` → Icedrive share), STUDY NOTES (`filePath` → Icedrive share). The frontend URL normalizer handles both `filepath` and `filePath`; the canonical eight-segment document paths are present.
- Confirmed the Render production service `srv-d6stefia214c73c8co3g` deploys repository `Quranhub1/MediDocs`, branch `main`, start command `node server.js`.
- Inspected deployed `main` source `server.js`: it registers only `server/routes/d1-resource-reads.js` for D1 resource reads. That route registers `/api/resources/collection` and `/api/resources/index`; there is no registration for `/api/document/content` in the production server entrypoint. The frontend `src/utils/documentActions.js` and `DocumentReader.js` send Icedrive Read Online/Download through `/api/document/content`. This is a concrete frontend/backend route mismatch and likely the primary cause of the broken buttons.
- Tried opening the three Icedrive share URLs and the app content endpoint using the web viewer; those hosts were inaccessible to the viewer. This does not establish that the Icedrive shares themselves are dead.
- Browser integration in this session is read-only (list tabs / extract tab content); it cannot click the production buttons or inspect their authenticated network responses. Therefore actual click-through outcomes and file byte delivery remain unverified. No production data, document links, or binaries were modified.
- Next implementation step: add/restore a secure authenticated `/api/document/content` route on the deployed `main` backend that can resolve the exact D1 document path and safely fetch the Icedrive share content, or route through the intended storage gateway; preserve auth/entitlement checks and test both Read Online and Download in a controllable authenticated browser session before deploying.


## 2026-12-29 — Backblaze B2 textbook delivery investigation
- Confirmed the production D1 catalogue record for CPHA12 Pharmaceutical and Clinical Calculations contains the Backblaze bucket, object key, file ID, SHA-1, private flag, and PDF MIME metadata. The catalogue record itself is intact.
- Confirmed production D1 has the b2-primary-account account and b2-primary-bucket bucket, but the account remains paused, has no encrypted credentials, and the bucket registry reports zero used bytes with inventory pending. No object row exists yet in medidocs_storage_objects.
- Inspected both deployed storage gateway Workers directly. Both contain a key validator that only accepts keys prefixed by documents/; the actual uploaded textbook key begins with CPHA12/, so the current gateway rejects this valid object-key structure.
- The staging Worker also has an account-verification fallback that compares the account row ID to the bucket ID (b2-primary-bucket) instead of the actual account ID (b2-primary-account). The production Worker has a separate deployed script and production D1 binding.
- Confirmed the storage gateway source is not tracked in the MediDocs repository; the only checked-in Cloudflare Worker source is cloudflare/d1-worker.js. The deployed gateway is therefore not safely reproducible from the current repository.
- No Worker deployment, D1 mutation, account activation, or object registration was performed. Replacing the deployed script without its original source/build metadata and a safe secret-binding preservation path risks removing production credentials or bindings. The object must not be marked ready until an authenticated B2 HEAD/GET verifies the exact key.
- Required next implementation: recover the canonical storage-gateway source/deployment manifest, patch safe relative object-key validation and the staging account-ID fallback, deploy to staging while preserving secret bindings, verify the B2 object, then register its measured size/ETag and exercise private Read Online/Download. Only then apply the verified fix to production.


## 2026-12-29 — Backblaze object-key delivery fix prepared
- Recovered the complete staging storage-gateway Worker module from the deployed Cloudflare script and added it to the repository at cloudflare/storage-gateway-worker.js so future changes are reproducible.
- Patched object-key validation to allow safe nested keys such as CPHA12/<filename> while rejecting absolute paths, trailing/empty segments, dot segments, backslashes, control characters, and keys over 1,024 characters.
- Corrected the staging Backblaze credential fallback to match account ID b2-primary-account together with bucket ID b2-primary-bucket. Updated the related validation error text.
- Attempted a staging-only Worker upload while carrying forward all existing binding declarations. Cloudflare rejected the upload because secret_text bindings require their secret text values in the script-upload metadata. Those values are intentionally not readable through the API, so no secrets were replaced and the deployed Worker remains unchanged.
- No D1 rows were mutated and no object was marked ready. Deployment remains blocked until the canonical source is deployed through a workflow that preserves existing secret values (or the secrets are securely re-provisioned).

- Exercised the patched object-key validation logic against 10 cases: valid CPHA12 nested key and documents/ key accepted; absolute paths, traversal/dot segments, backslashes, empty segments, trailing slash, control characters, and overlength keys rejected. All 10 checks passed. This validates the predicate logic, not the deployed Worker runtime.


## 2026-12-29 — Backblaze deployment-path audit
- Re-inspected PR #95 and confirmed it remains open, draft, and mergeable; its head is `53b453d63b6683b3aa50167fe27907d653140179`.
- Audited `.github/workflows`: the branch contains only `.github/workflows/ci.yml`. It runs regression tests, ESLint, and the frontend production build; there is no Cloudflare Worker deployment workflow.
- Audited `package.json` and repository root: there is no Wrangler dependency, deploy script, or Wrangler configuration. The recovered Worker source is therefore not connected to a secret-preserving deployment mechanism in this repository.
- GitHub Actions run `52516916313` passed dependency installation, resource projection regression tests, and lint; the production build was still running at the last status check. No completed CI result is claimed.
- No Cloudflare deployment was attempted in this pass. The earlier direct upload remains rejected due to secret_text requirements. No credentials, Worker bindings, D1 rows, bucket state, or document records were changed.
- Next safe step: establish an authorized Wrangler deployment path with existing Worker secrets preserved (or securely re-provision the required secrets), then deploy to staging and verify the exact B2 object with authenticated HEAD/GET before writing a ready object row. Do not activate the production account or publish the private bucket URL before verification.


## 2026-12-29 — Staging Worker version deployed with secret bindings preserved
- Found and used Cloudflare's Worker Versions upload path with `keep_bindings: ["secret_text"]`, avoiding the previous direct-script upload failure. Uploaded Worker version 12 (`1239ca08-0f29-438c-85f5-5a91f3fc50f1`) from the recovered PR #95 source.
- Cloudflare confirmed the new version retains all four existing secret binding names (`B2_APPLICATION_KEY`, `B2_KEY_ID`, `MEDIDOCS_STORAGE_SECRET`, `MEDIDOCS_STORAGE_VAULT_KEY`) and the existing staging D1 and R2 bindings.
- Deployed version 12 to the staging Worker at 100% traffic. Cloudflare's deployment list confirms deployment `9d9b2c50-7589-42e9-9f39-9d5812c5098b` points 100% to version 12. Production Worker was not changed.
- GitHub Actions CI for PR #95 completed successfully: regression tests, lint, production build, and build-output verification all passed.
- Runtime `/health`, authenticated Backblaze account verification, and an authenticated HEAD/GET for the uploaded CPHA12 PDF are not yet confirmed. The connected browser/web reader could not access the staging Worker URL, and the Cloudflare API does not reveal secret values. No production D1 rows were changed and the CPHA12 object has not been marked ready.
- Next step: obtain an authenticated runtime request path to the staging Worker (without exposing secrets), verify the exact private B2 object and measured size/ETag, then insert the storage-object row and test delivery. Keep production paused until this succeeds.


## 2026-12-29 — Staging Backblaze environment configuration
- Received the staging runtime health response: service ready; D1, service authentication, and credential vault bindings configured; Backblaze reported unconfigured.
- Inspected the live Worker settings and found the two non-secret environment bindings required by the health check and legacy B2 signer were absent: B2_BUCKET_NAME and B2_ENDPOINT. The B2 key ID and application-key secret bindings were present; their values were not read.
- Added B2_BUCKET_NAME=medidocs-archive and B2_ENDPOINT=https://s3.us-east-005.backblazeb2.com to a new staging Worker version using Cloudflare's Worker Versions API with keep_bindings: ["secret_text"]. Preserved all four secret bindings and the existing staging D1/R2 bindings.
- Uploaded Worker version 13 (4ecd2f31-5a47-4da2-ae0c-358e74909098) and deployed it to staging at 100% traffic (deployment bc48fec9-322e-4a13-a04b-77cabcee08aa). Cloudflare deployment and settings APIs confirm the active version and expected bindings.
- Production Worker and production D1 were not changed. The staging health endpoint has not yet been re-queried after version 13; Backblaze account verification and exact-object HEAD/GET remain pending. Do not activate the account or register the object until those runtime checks pass.
- Next: recheck staging /health, then perform authenticated staging-only account verification; add/use an authenticated exact-key HEAD check for the CPHA12 object and register only measured provider metadata.


## 2026-12-29 — Staging Backblaze verification rejected (HTTP 403)
- Re-ran the authenticated staging account verification after Worker version 13 was deployed and the public health check confirmed all required bindings are present.
- The gateway service-secret authentication succeeded, but the Backblaze S3 ListObjectsV2 request returned HTTP 403. The staging account is therefore marked invalid; its last_verified_at remains null and bucket inventory remains pending.
- Inspected the deployed source and confirmed the verification path signs a bucket-level ListObjectsV2 request using the configured B2 key ID/application-key pair. The registry points to bucket medidocs-archive at the matching us-east-005 endpoint. Cloudflare settings confirm both B2 secret bindings exist, but secret values are intentionally not readable.
- Staging D1 schema confirms the storage-object ledger is available. No object row was inserted and no size, ETag, or content type was fabricated. Production account, production D1, and production Worker remain untouched.
- Likely causes are a mismatched key ID/application-key pair, a key scoped to another bucket, or missing Backblaze listFiles capability. For this gateway's planned upload/read/inventory lifecycle, confirm the application key is restricted to medidocs-archive and includes listFiles, readFiles, and writeFiles; include deleteFiles only if MediDocs should manage provider-side deletions. Never share the application-key secret in chat.
- Next: correct the B2 application-key configuration through the secure secret-binding path, rerun staging verification, then perform an authenticated HEAD on the exact CPHA12 object and register only measured metadata. Do not activate production or mark the object ready before those checks pass.


## 2026-12-29 — Backblaze application-key capability review
- User supplied the Backblaze key metadata for key name medidocs, Key ID 005e640807b80210000000002, scoped to medidocs-archive, with no namePrefix restriction.
- The key includes listFiles, readFiles, writeFiles, and deleteFiles, plus the broader bucket-management capabilities. Its permissions and bucket scope are sufficient for the current MediDocs storage operations.
- This makes a mismatched B2_KEY_ID/B2_APPLICATION_KEY pair in the staging Worker the leading hypothesis for the earlier S3 HTTP 403. Cloudflare does not expose existing secret values, so the bound pair cannot be compared directly.
- Next: replace both staging Worker secrets with this Key ID and its matching Application Key through a secure local/dashboard secret-entry flow; do not send the Application Key in chat. Then rerun staging account verification. Production remains untouched.


## 2026-12-29 — Staging Backblaze 403 diagnostics
- Repeated authenticated staging verification continued to return HTTP 403 even though the user confirmed the `medidocs` Backblaze key is scoped to `medidocs-archive` and includes `listFiles`, `readFiles`, `writeFiles`, and `deleteFiles`.
- Inspected the staging Worker source and D1 registry. The account/bucket row and regional endpoint are consistent; the account remains `invalid` after failed verification. Secret values were not read.
- Updated `verifyAccount` to include only Backblaze's sanitized XML error code and message in the failure response, enabling distinction between signature, key, and bucket-authorization errors.
- Uploaded Worker version 18 and deployed it to the staging Worker at 100% (deployment `de447ab1-4264-4999-b66d-97e2b2c95824`). Existing `secret_text` bindings, staging D1, R2, and B2 plain-text configuration were preserved. Production Worker and D1 remain untouched.
- Next: rerun the authenticated staging account verification and inspect the returned provider error. Do not insert the CPHA12 object or activate production until verification and exact-object HEAD succeed.


## 2026-12-29 — Fix SigV4 canonical query ordering
- Inspected both Backblaze S3 signing implementations used by the staging gateway. The account-verification ListObjectsV2 request supplied `list-type=2&max-keys=1`, but the signer copied the raw query order into the SigV4 canonical request instead of sorting encoded parameter names and values as required by AWS Signature Version 4.
- This is a concrete signing defect consistent with Backblaze's `SignatureDoesNotMatch` response; it is independent of bucket capabilities and does not require exposing or changing any secret values.
- Added a canonical-query helper that reads the exact target URL, URI-encodes parameter names and values, sorts them, and uses the resulting canonical query in both S3 signing paths (including the legacy B2 upload/read path).
- Committed the fix to branch `fix/backblaze-object-key-delivery` in commit `439cf2f1caddee8916b64aeebe712341d0346a4b`. No Cloudflare Worker was deployed and no production resource was changed in this step.
- Next: allow PR CI to validate the change, deploy the passing commit to staging while preserving secret bindings, then rerun authenticated B2 verification and exact-object HEAD/GET. Keep production untouched until staging succeeds.


## 2026-12-29 — SigV4 fix deployed to staging
- Uploaded Worker version 19 (`58fc1227-3a1d-441d-a2bb-556ab4db0c6f`) from the corrected repository source. Cloudflare compiled the module successfully and reported the expected fetch handler.
- Deployed version 19 to the staging Worker at 100% traffic (deployment `846676f2-7821-40ee-a837-2861320d1c95`). A follow-up Cloudflare API read confirms version 19 is the active 100% deployment and confirms the existing four secret bindings, staging D1 database, R2 bucket, B2 bucket name, and regional endpoint remain configured.
- Production Worker and production D1 remain untouched. The staging runtime's authenticated Backblaze verification and exact CPHA12 object HEAD/GET have not yet been run after this deployment because the gateway service-auth secret is not readable through the connected Cloudflare API. Do not insert or activate a production storage-object record before those checks pass.
- GitHub Actions CI run `52522845094` has passed resource-projection regression tests and lint; the production build is still running. The PR remains open and draft.
- Next: complete CI, then perform the authenticated staging verification and exact-object check. If verification still returns a signature error, investigate the remaining canonical request fields and the bound credential pair without exposing secret values.


## 2026-12-29 — Qualification of SigV4 diagnosis
- A closer lexical-order check found that the original verification query `list-type=2&max-keys=1` was already in AWS SigV4 alphabetical order (`list-type` precedes `max-keys`). Therefore the canonical-query helper deployed in Worker version 19 is valid general hardening for arbitrary multi-parameter requests, but it is not proven to fix the specific verification `SignatureDoesNotMatch` failure.
- Staging version 19 remains deployed and the code/CI checks pass. Do not describe the Backblaze account as verified: authenticated post-deployment verification and exact-object HEAD/GET have not been completed.
- The unresolved leading hypothesis is that the Cloudflare `B2_KEY_ID` and `B2_APPLICATION_KEY` secret values do not form the matching pair for the user-provided `medidocs` application key. Cloudflare exposes binding names but not their values; the Application Key was not provided in chat and must not be requested in plaintext.
- Production Worker, production D1, and the CPHA12 catalogue/object records remain untouched. Next action requires securely replacing/confirming the matching key pair in staging, followed by one authenticated verification and exact-object check.


## 2026-12-29 — Staging B2 credentials switched to medidocs2 (verification pending)
- User supplied the matching Backblaze B2 application-key pair for key name `medidocs2`, scoped for the MediDocs integration. The secret was handled only as a Cloudflare secret update and is not reproduced in repository notes.
- Read the staging Worker's secret-binding inventory and confirmed both `B2_KEY_ID` and `B2_APPLICATION_KEY` bindings exist.
- Updated both staging Worker secret bindings together using Cloudflare's bulk secret-binding API. Cloudflare returned success with no errors. This replaces the prior staging pair; secret values remain unreadable.
- No production Worker/D1 bindings or credentials were changed. No catalogue/object rows were written, and the Backblaze account is not yet considered verified.
- Next: rerun authenticated staging account verification using the existing MediDocs service secret. If verification succeeds, issue an authenticated HEAD for the exact CPHA12 object and register only measured metadata. The application key was exposed in conversation and should be revoked/rotated after testing.


## 2026-12-29 — CPHA12 Backblaze staging inventory reconciled
- Completed authenticated staging Backblaze inventory scan `e9b8d3e2-7b74-4fa8-97e9-62c3047d5ba2`; provider reported 5 versions and 3,213,398 bytes.
- Reconciled the staging D1 ledger using the exact provider inventory: registered all five version IDs (one PDF and four zero-byte `.bzEmpty` folder markers), and created one logical private PDF object record for `CPHA12/Pharmaceutical and Clinical Calculations ed 2 (Mansoor A. Khan; 2002).PDF.pdf`.
- Linked the logical object to catalogue path `RESOURCES_STUDYPEDIA/CERTIFICATE PHARMACY/semesters/CPHA1:2/courseunits/unit10/documents/cpha12-pharmaceutical-clinical-calculations-ed2-2002`; recorded 3,213,398 bytes, `application/pdf`, and the measured ETag. Folder markers were not created as document records.
- Re-ran the authenticated inventory. Worker returned `success=true`, `complete=true`, `verified=true`; provider and durable ledger both report 5 versions / 3,213,398 bytes, with zero pending entries and zero mismatches. D1 now reports bucket inventory `verified` and used bytes 3,213,398.
- Confirmed the CPHA12 object is `private` and `ready`, with its latest provider version ID and measured metadata. Earlier authenticated ranged GET returned HTTP 206 with `Content-Type: application/pdf` and confirmed the exact object size.
- Production Worker, production D1, and production catalogue remain untouched. End-to-end application document-access authorization and private delivery through the deployed gateway still require a runtime request using the local service secret and an authorized test UID; do not expose the private bucket URL.
- Security: the Backblaze Application Key was exposed in conversation during diagnostics; revoke/rotate it after staging verification and update only the staging secret binding through a secure channel. Never store the secret in this repository.


## 2026-12-29 — Staging private CPHA12 ranged-delivery verification
- Re-ran the authenticated staging Backblaze inventory; Worker returned complete=true and verified=true for 5 provider versions totaling 3,213,398 bytes, exactly matching the durable D1 version ledger with zero pending versions.
- Executed an authenticated GET through the staging gateway at /v2/object for the exact CPHA12 object key with Range: bytes=0-0. The gateway returned HTTP 206, Content-Type application/pdf, Content-Range bytes 0-0/3213398, Content-Length 1, and ETag 7ac4a974608ace8ec6f7ca29d1a4576c. Only one byte was transferred; the full PDF was not downloaded.
- This confirms service-authenticated gateway-to-Backblaze retrieval and range forwarding for the registered private object. It does not yet prove the end-user MediDocs Read Online/Download authorization and UI flow; that requires an authenticated application session and backend integration test.
- Production Worker, production D1, production catalogue, and production credentials remain untouched.
- Security: the Backblaze Application Key was exposed in the conversation during earlier setup. Revoke/rotate it and replace the staging Worker secret binding through a secure channel. Do not store or repeat the secret in repository files.
- Next: trace and test the application's authenticated document-access and content-delivery path against the staging object, preserving subscription/free-view checks. Keep production changes gated on staging end-to-end verification and explicit approval.


## 2026-12-29 — End-user delivery integration audit
- Traced the existing application route `GET /api/document/content`: it verifies the Firebase ID token, loads the catalogue document and user profile from Firebase Admin/Firestore, and enforces banned-account, premium-subscription, and three-distinct-document free-view rules before calling `sendDocument`.
- The current `sendDocument` provider resolver recognizes Firebase Storage, Icedrive, MEGA, Google Drive, Dropbox, OneDrive, Box, and pCloud, but does not recognize Backblaze B2 or MediDocs storage-gateway object references. It therefore cannot currently serve the newly registered B2 object through the existing Read Online/Download route.
- The staging storage-gateway D1 database contains the private CPHA12 object record, but has no `firestore_documents` table. The Worker's `POST /v2/document-access` endpoint depends on that absent table and duplicates authorization logic already performed by the Node/Firebase application route; it is not the appropriate end-user authorization source in this configuration.
- The correct integration boundary is the existing Node `/api/document/content` route: retain Firebase Admin authorization and free-view/subscription enforcement, then resolve the catalogue document's registered storage object by its document path and proxy bytes from the service-authenticated `/v2/object` gateway, forwarding Range and setting safe Content-Disposition/Content-Type headers. Do not expose the private B2 URL or service secret to clients.
- No application code or production resources were changed in this audit. Before implementation, confirm the deployed Node service can be provisioned with the staging gateway base URL and service secret; then add isolated tests for authorized range reads, downloads, missing objects, and unauthorized users. Keep production rollout gated on staging validation and explicit approval.


## 2026-12-29 — Private Backblaze document delivery integration
- Added authenticated staging gateway endpoint `GET /v2/document?documentPath=...`; it resolves only ready, private objects by their registered document path and streams through the existing ledger-backed object reader.
- Extended the existing Firebase-authenticated Node document proxy to try the private MediDocs gateway first, preserve byte-range requests, and retain the existing cloud-provider fallback when no private ledger object is registered.
- Office temporary-share delivery now carries the signed document path into the same server-side proxy. The gateway secret remains server-only and is never sent to the browser.
- Runtime configuration expected by the Node service: `MEDIDOCS_STORAGE_GATEWAY_URL` and `MEDIDOCS_STORAGE_SECRET`.
- Not deployed or tested against a staging application service yet; the connected Render account currently exposes only the existing MediDocs service, which deploys from `main`. No production service settings were changed.


## 2026-12-29 — Staging gateway code deployed
- Published the feature-branch Worker source to the staging Worker's content endpoint only (deployment ID `516f7081e7634548bab83f8bbf0aaa41`, tag `ceb728cee94d45768e634ca94dae2df9`). The first full-script upload attempt was rejected before deployment because secret values are write-only; switched to the content-only endpoint.
- Re-read staging Worker settings after deployment and verified that all existing secret binding names, D1/R2 bindings, and non-secret B2 configuration remain present.
- The new `/v2/document` route is deployed to staging. Authenticated document-path delivery has not yet been exercised end-to-end because the gateway service secret is not available in this session.
- The Node application changes remain on the feature branch. A separate Render staging service and its server-side gateway environment variables are still required; production Render remains unchanged.


## 2026-12-29 — Private Backblaze delivery integration merged to main
- Merged PR #95 (`Fix Backblaze delivery for nested textbook object keys`) into `main` using a squash merge. Merge commit: `962c5e82cd1b850dfcf01ad418ac388a686d56e4`.
- The PR head CI workflow completed successfully. The merged changes include the authenticated `/v2/document` gateway lookup, server-side Node proxy integration, Range forwarding, and this progress record.
- The application changes are now in the repository's deployment branch. This does not by itself prove the Render deployment has completed or that end-user delivery works; verify the production service deployment and configure the two gateway environment variables before claiming end-to-end availability.
- No Render production environment variables, production Cloudflare Worker, or production D1 records were modified as part of this merge.


## 2026-12-29 — Main application deployment verified
- Render production service `MediDocs` automatically deployed commit `c8d43b56ec7f7a27ce74fc45f55e0db9ff839b3c` from branch `main`; build completed successfully and Render logged `Your service is live` at 2026-12-29T14:43:13Z.
- Startup logs confirm Firebase Admin initialized and the Node server is listening on port 10000. Both `MEDIDOCS_STORAGE_GATEWAY_URL` and `MEDIDOCS_STORAGE_SECRET` are present by variable name; their values are write-only in the Render connector and were not inspected or changed.
- End-user CPHA12 delivery is not yet verified. The document row and successful Backblaze ranged-read verification are in the staging D1/Worker environment; the updated `/v2/document` Worker route was deployed to staging only. Do not claim production delivery until the corresponding production Worker route and production D1 ledger record are deliberately deployed/verified and an authenticated viewer request succeeds.
- A direct HTTP smoke-test attempt from the current execution environment was blocked by DNS/network resolution, not by an observed application response. No production Cloudflare Worker or D1 changes were made.


## 2026-12-29 — Production storage gateway and CPHA12 catalogue updated
- Deployed the `main` branch `cloudflare/storage-gateway-worker.js` source (blob `db32ccda6da7a7e067224a0da2483e6e23ff3c1f`) to production Worker `medidocs-storage-gateway` using the content-only endpoint. Production D1, R2, Backblaze plain-text configuration, and existing secret bindings were preserved; no secret values were read or changed.
- Production Worker version `215a24af-320f-4bd1-98f6-5321abccfc9f` (version 7) is deployed at 100% traffic. The new authenticated `/v2/document` and `/v2/object` routes are present in the deployed main-branch source.
- Registered the CPHA12 private Backblaze object in production D1 using the verified staging inventory metadata: object ID `05cf0038-6c26-4683-8ee2-3a2961247b94`, size 3,213,398 bytes, PDF content type, expected ETag, and the canonical CPHA12 document path. Copied the five matching provider-version ledger rows and reconciled production bucket/provider usage to 3,213,398 bytes; bucket inventory is marked verified with five versions.
- Production Backblaze account status remains `paused` and was deliberately not changed. The `/v2/document` read path does not gate on account status; however, no authenticated production viewer request could be executed from this environment because the service secret is write-only and the external HTTP smoke test was inaccessible. Therefore the production Worker deployment and D1 catalogue are verified, but end-user PDF delivery remains pending an authenticated application-level test.
- No Backblaze credentials were rotated, revoked, or replaced.


## 2026-12-29 — Backblaze B2 account activated in production catalogue
- Changed production D1 account `b2-primary-account` from `paused` to `active` at the user's explicit request. The associated `medidocs-archive` bucket remains enabled; its verified inventory and 3,213,398-byte usage ledger were not changed.
- `last_verified_at` remains NULL: this was a deliberate administrative activation, not a successful live credential verification. Run the Worker's authenticated account-verification endpoint before treating the Backblaze credentials/provider connection as independently verified. Existing Backblaze secrets were not read, rotated, or replaced.

## 2026-12-29 — Admin-only Backblaze verification proxy
- Added `POST /api/admin/storage/backblaze/verify` to the Node application. It authenticates the caller with the existing Firebase administrator allowlist, then forwards the verification request to the production-configured storage gateway using the existing server-side `MEDIDOCS_STORAGE_SECRET`; the secret is never returned to the caller or written to logs.
- The route is restricted to the known primary account ID, applies a 60-second timeout, reports the gateway verification result, and writes a Firestore administrator audit event only after the Worker confirms `success=true` and `verified=true`.
- The Worker remains responsible for validating the configured Backblaze key against S3 ListObjectsV2 and updating `last_verified_at`; no credential values or account status were manually altered by this route implementation.
- Committed directly to `main` as part of the user's instruction that project changes remain on main. Live provider verification is still pending a successful authenticated admin invocation after the Render deployment is live.
- Follow-up review corrected the gateway base-URL trailing-slash normalization before deployment; no runtime secret is embedded in the code.


## 2026-12-29 — Admin Backblaze verification control
- Added a dedicated Backblaze B2 connection panel to the Admin Dashboard Storage tab, separate from Firebase Storage management.
- The Verify Backblaze credentials action obtains the signed-in Firebase administrator's ID token and calls the existing `/api/admin/storage/backblaze/verify` endpoint. Provider credentials remain server-side; no key values are exposed to the browser.
- The panel reports success only when the server confirms both `success=true` and `verified=true`; failures are shown as errors. Live provider verification is pending the production frontend deployment and an authenticated click in the admin session.
- Committed directly to `main` as `d61837bec5c59d816f031e15c328d9c37b52bda4`.


## 2026-12-29 — Storage regulator restricted to MediDocs providers
- Updated `cloudflare/storage-gateway-worker.js` directly on `main` (commit `438a36eea01882a57606bb0c2073a6e70ebad495`).
- The account-registration API now accepts only `cloudflare-r2` and `backblaze-b2`; unrelated IDrive E2 registrations are rejected.
- The allocator's candidate queries and the atomic pending-upload reservation predicates both enforce the same provider allowlist. Only active accounts with enabled buckets, verified inventories, and sufficient unreserved capacity can receive new uploads.
- Allocation ordering remains bucket priority, account priority, then lowest capacity utilization; an explicit bucket selection is still honored only when that bucket passes all eligibility checks. New uploads can fall back to the next eligible provider after a confirmed provider rejection. Ambiguous provider outcomes remain pending for reconciliation rather than risking duplicate writes or incorrect accounting.
- Backblaze B2 remains versioned and retains its provider-version ledger; its existing overwrite restriction is preserved. R2 remains the supported overwrite destination.
- No production D1 rows, provider credentials, bucket contents, Worker deployment, or Render settings were changed. This is a source change on `main`; runtime activation requires the normal Worker deployment and a staging allocation test.
- Verification still required: run Worker syntax/CI checks, then test R2 success, B2 success, R2 rejection followed by B2 fallback, capacity exhaustion, paused/disabled/unverified provider exclusion, and pending-state behavior for ambiguous provider outcomes.


### Regulator scope hardening follow-up
- Tightened the provider allowlist to exact MediDocs bucket identities, not merely provider types: Cloudflare R2 must be `medidocs-files`; Backblaze B2 must be `medidocs-archive`. This prevents another bucket under either provider account from being selected or newly registered.
- Applied the exact provider-plus-bucket predicate to both allocator candidate queries and both atomic pending-upload reservation checks, in addition to the account-active, bucket-enabled, inventory-verified, and capacity checks.
- Registration now rejects any R2 or B2 bucket name other than those two MediDocs-owned buckets.
- Follow-up commit: `ebbd00430fa69fb6ea0e01d06e9b10065d72c5a4` on `main`.


## 2026-12-29 — Regulator test gate and JSX lint repair
- The regulator source commits are already directly on `main`; no merge request is required. GitHub CI for regulator commit `ebbd00430fa69fb6ea0e01d06e9b10065d72c5a4` passed the resource projection regression tests but failed the repository-wide ESLint step on an unclosed JSX `<section>` in `src/components/AdminDashboard.js`; production build was skipped.
- Added the missing closing `</section>` in commit `a41fd5344b604c3ce7da40647e0ff1570a224e07` to restore JSX parsing. This is a syntax-only repair; no admin behavior was changed.
- CI must be rerun against the updated `main` before deployment. No Worker deployment or production D1 mutation has been made.


## 2026-12-29 — D1-routed private document delivery and protected edge cache
- Updated `cloudflare/storage-gateway-worker.js` on `main` in commit `88474464706af0a942ad4819578fe6b14b95fd7e`.
- Private `/v2/document` lookup now retrieves the D1 storage object ID, object key, and update version. It passes the exact object ID into the provider lookup, avoiding ambiguous object-key-only resolution when keys collide across storage buckets.
- Added a protected Worker Cache API path for full private-document GET responses. Every request must pass the existing service-secret check and a fresh D1 lookup confirming the document path still maps to a ready, private object. Cache keys include document path, D1 object ID, and D1 updated_at version.
- Cache hits return the object only after the D1 state check. Object replacement naturally gets a new cache key; deleted or visibility-changed records fail the D1 check before cache access. Range requests and cache-unavailable/error cases bypass cache and stream from the registered provider.
- The application-facing response remains `Cache-Control: private, no-store`; only the Worker-internal Cache API copy receives a five-minute shared-cache TTL. Firebase authentication, subscription eligibility, and free-view accounting remain in the Express `/api/document/content` flow before it calls the service-only Worker endpoint. The signed Office-viewer share endpoint retains its existing short-lived token gate.
- Read Online and Download continue to use the same authenticated document-content route; the existing `download=1` option changes Content-Disposition without changing provider selection.
- Not deployed. Runtime checks still required for R2 and B2 full reads, range reads, cache MISS/HIT, replacement invalidation, deleted/visibility-changed denial, and unauthorized service requests. CI status must be checked on the latest main commit before activation.


## 2026-12-29 — Private retrieval staging deployment
- GitHub CI for Worker commit `88474464706af0a942ad4819578fe6b14b95fd7e` completed successfully: resource projection regression tests, ESLint, production build, and build-output verification all passed (run `52558495916`, job `build-and-inspect`).
- Uploaded Worker version `22` (`9398638d-2f39-4dce-b280-bf6702e36d28`) and deployed it to `medidocs-storage-gateway-staging` at 100% traffic (deployment `c60228bd-feda-47b8-8608-c06c60ea225d`). The version metadata confirms the staging D1, staging R2 binding, B2 configuration, and all four existing secret bindings were retained. No secret values were read or changed.
- Read-only staging D1 inspection confirmed the CPHA12 private document is registered as `ready` on `backblaze-b2` with its exact object key, document path, and D1 object ID.
- Authenticated end-to-end HTTP retrieval/cache tests have not yet been executed: they require the application's Firebase user token and service-to-Worker secret, neither of which is available to this session. Direct external HTTP access to the staging Worker was also unavailable from the execution environment. Do not mark R2/B2 reads, cache HIT/MISS, range behavior, or denial/invalidation scenarios as runtime-verified.
- Production Worker and production D1 remain unchanged. Next verification step is to exercise the existing authenticated `/api/document/content` path in staging for the registered B2 document and an R2 test object, checking full GET, `download=1`, Range GET, cache MISS then HIT, replacement/deletion/visibility invalidation, and unauthorized access.


## 2026-12-29 — Admin document uploads routed through the storage regulator
- Replaced the Admin Dashboard's new-document file-upload path with an authenticated server-side upload flow. The form now sends file bytes to `PUT /api/admin/storage/documents`; it no longer sends new document files to Firebase Storage.
- Added an administrator-only Express proxy that validates the Firestore document path and object key, enforces the 25 MiB limit, forwards bytes to the private Worker using the server-only storage secret, and records the confirmed provider/bucket/object details in the admin audit log. The secret is never exposed to the browser.
- Added the `uploadManagedDocument` client helper and updated the Admin Dashboard form to allocate a unique object key, upload the file, and then save the Firestore document with its D1 object ID, provider, bucket ID, object key, and ready state. The success message names the actual provider destination.
- Updated the Worker upload finalization so the D1 storage object is linked to the exact Firestore document path in the same D1 finalization batch that marks the object ready. This makes the existing authenticated document-read route resolve the uploaded object through D1.
- The Admin Dashboard copy now explains automatic allocation to Cloudflare R2 `medidocs-files` or Backblaze B2 `medidocs-archive`. The legacy Firebase Storage browser remains available for existing files, but is explicitly identified as legacy and is not used for new document uploads.
- GitHub CI for main commit `9781e0d1aa635b814a4759d008d7ac6bb1f9ca4e` passed: resource projection regression tests, ESLint, production build, and build-output verification (run `52561158944`).
- Render production service `MediDocs` is live on commit `9781e0d1aa635b814a4759d008d7ac6bb1f9ca4e` (deploy `dep-dcptofnb9u1s7391ob00`).
- Deployed staging storage Worker version 23 (`e281c1bc-6d7e-4c24-a0fe-b98653ad8931`) to `medidocs-storage-gateway-staging` at 100% traffic (deployment `9be5bfe6-c92e-40ad-8088-312ec80c403d`). Confirmed all existing secret bindings, staging D1, staging R2 binding, and B2 configuration were retained.
- Staging D1 inspection shows Backblaze `medidocs-archive` is active with verified inventory. The staging R2 row is `medidocs-staging-files` with inventory pending, so it is intentionally ineligible under the exact production bucket allowlist; staging uploads currently have Backblaze as the eligible destination. Production R2 remains `medidocs-files` and was not changed.
- Not yet runtime-verified: a real file upload through the deployed admin form, provider confirmation, D1 document-path lookup, and subsequent Read Online/Download. Do not claim a file has been uploaded successfully until an authenticated admin test confirms it. Production Worker and production D1 were not changed by this task.


## 2026-12-29 — Production storage gateway enabled for regulated admin uploads
- Deployed production storage Worker version 8 (`a8e4fed9-f357-4f53-abc0-8cbdd24fa0f1`) to `medidocs-storage-gateway` at 100% traffic (deployment `b50d27e0-5954-4bdf-90c7-d0b9a36299ba`), using the `main` source commit `9781e0d1aa635b814a4759d008d7ac6bb1f9ca4e`.
- Verified production Worker bindings after deployment: production D1, R2 bucket `medidocs-files`, Backblaze bucket configuration, and all four existing secret bindings were retained. No secret values were read or changed.
- Read-only production D1 inspection confirmed both approved destinations are active, enabled, and have verified inventories: Cloudflare R2 `medidocs-files` and Backblaze B2 `medidocs-archive`. No production D1 rows or bucket contents were changed by deployment.
- Hardened the Express upload response so a confirmed provider write and D1 finalization still return success if the separate audit-log write fails; audit failure is logged without converting a completed upload into a misleading client-side failure.
- Final resilience-only server commit: `1ce93b076f143fd573c34eced793cbd8102309eb`. GitHub CI run `52562053929` was still running when this progress entry was written; the preceding complete upload implementation commit passed all five resource regression tests, ESLint, production build, and build-output verification (run `52561158944`).
- Render production deployment for the final resilience-only commit was still building at the time of this entry. The previous application commit `9781e0d1aa635b814a4759d008d7ac6bb1f9ca4e` was already live.
- End-to-end upload from the authenticated admin UI has not yet been executed. Next verification: upload a small test PDF from Admin Dashboard, confirm the success message identifies R2 or B2, inspect its D1 object row and document_path, then open it through Read Online and Download. Do not retry an upload after an ambiguous provider result until the same object key is reconciled.


## 2026-12-29 — Re-enable Read Online and Download for regulated storage documents
- Root cause found: new regulated uploads store an internal `medidocs-storage://<object-key>` reference in Firestore. The shared document URL normalizer previously accepted only HTTP(S), so action components treated these valid storage references as missing links and marked Read Online/Download unavailable.
- Updated `src/utils/documentActions.js` to preserve MediDocs storage references as internal identifiers and classify them as authenticated cloud content. Existing `getDocumentContentUrl` now routes them to `/api/document/content?documentPath=...`; it does not expose a public bucket URL or bypass authentication.
- Updated Admin Dashboard document metadata to persist the exact Firestore `documentPath`, original filename, MIME/content type, and authenticated-content flag for newly uploaded objects. Existing resource subscription logic already reconstructs `fullPath` from the Firestore collection path.
- Changes are on `main`: `6e214d954e88f668e8fd8de2a9e20e4a110ee10c` and `71db1942bac73246eb77001e655ddecc6f641262`.
- Render production deployment for the latest commit `71db1942bac73246eb77001e655ddecc6f641262` was building when recorded. GitHub CI run `52562584004` was also in progress; final lint/build result and actual browser click-through remain to be confirmed.
- Verification required after deployment: refresh the website, confirm Read Online and Download are enabled for a regulated storage document, then test both actions while signed in. Verify the server resolves the document through its exact Firestore path and D1 object registration. Existing documents created before this metadata fix should still get their path from the resource subscription's reconstructed `fullPath`.


## 2026-12-29 — Fix resource-index projection for MediDocs-managed documents
- Confirmed why Read Online and Download remained disabled: `server/resource-sanitizer.js` removed `fileUrl`/`filePath` for every document and only set `requiresAuthenticatedContent` for absolute HTTP(S) sources. MediDocs uploads use `medidocs-storage://`, so the public resource-index API returned records without a usable source reference.
- Updated the sanitizer to preserve only the opaque `medidocs-storage://` value in canonical `fileUrl`/`filePath` fields and mark it as requiring authenticated content. External provider URLs and internal storage provider/object identifiers remain stripped; the Firestore `fullPath` remains the authoritative document path.
- Added regression tests for managed storage references and for continued removal of external provider URLs.
- Commits on `main`: sanitizer `d011a5861cd8de96141e62e5477ed84ce375cd79`; tests `19997b47c2b35e5f9276f4c524823de0b36f2229`.
- CI run `52564132258` was queued when this note was written. Production deployment and live button verification are pending; do not claim the buttons are fixed until CI passes, Render deploys the latest main commit, and the website's resource index is refreshed and checked.


## 2026-12-29 — Read Online and Download action availability fix
- Traced the disabled document actions from the featured carousel and Latest Documents components into `src/utils/documentActions.js`. Both surfaces used `getDocumentUrl(doc)` as the availability gate, so sanitized D1 resource projections with private storage metadata but no exposed provider URL were incorrectly disabled.
- Updated the shared URL resolver to recognize authenticated private-storage metadata (`requiresAuthenticatedContent`, storage/object keys, provider, or bucket metadata) when a canonical document path is present. It returns an internal `medidocs-storage://document` marker; no provider URL, bucket credential, or secret is exposed to the browser.
- Added the legacy lowercase `filepath` and `file_path` aliases to the URL candidate list so older catalogue records are recognized consistently.
- The marker activates the existing authenticated `/api/document/content` flow, which retains Firebase ID-token verification, registered-account enforcement, premium/free-view checks, and server-side provider delivery. No entitlement checks were removed.
- Committed the frontend fix directly to `main` in commits `1f7b0891bc6cc1febdfc124477a68680c9dfdf8a` and `1c022315053e3d8babdf8aed518a3096c1dabdf3`.
- Not yet verified: production deployment completion, a real signed-in Read Online open, and a real Download response. The route's existing server-side document lookup and storage-gateway configuration still need runtime verification; button activation alone is not proof of successful file delivery.

- Follow-up backend correction: `/api/document/content` previously looked up the canonical document path only in Firestore even though the catalogue can now be D1-backed. Added a D1 metadata fallback through the existing authenticated D1 client when the Firestore document is absent. Existing Firebase ID-token checks, registered-account checks, transaction-based free-view accounting, and premium subscription enforcement remain in place. The resolved metadata is then passed through the existing private storage gateway delivery path.
- Backend change committed to `main` as `8bea424ad6d105375201287543cf418b521cc08e`.
- Runtime verification remains outstanding; specifically, confirm the D1 gateway returns the expected document shape in production and exercise both buttons against a real document after deployment.

## 2026-12-29 — Signed Cloudflare CDN document delivery
- Corrected the delivery design: authenticated Read Online and Download requests are authorized by the MediDocs server, then redirected to the configured Cloudflare storage gateway Worker using a short-lived HMAC-signed URL (180-second expiry). The Worker validates the signature and expiry, rechecks the exact document path against the ready/private D1 storage ledger, and retrieves bytes from the registered R2 or B2 provider. Provider credentials and the service secret are never exposed to the browser.
- Read Online receives inline Content-Disposition; Download receives attachment Content-Disposition. Office viewer link generation now returns the same short-lived CDN URL instead of the application-server shared-document route.
- Added CORS response headers for browser PDF/office fetches and exposed Content-Disposition, range, length, ETag, and cache diagnostic headers. Protected Worker cache keys now include disposition so inline and attachment responses cannot be mixed.
- Existing Firebase authentication, registered-account enforcement, premium checks, and free-view accounting remain in the Express authorization gate before a signed CDN URL is issued. Worker still revalidates D1 object readiness and visibility on each request; response to the browser is private/no-store while the Worker uses its protected internal edge cache.
- Source commits: Worker signed URL verification 3f1471033e9ed552641846f4b50185f4d2f24552; server redirect and Office viewer URL 4566ead15276096cb9e1f30c814bb2d16ad38644; Worker CORS cee8ccd2960e752b8296ca00dc2c3dc86c85dfbc; Worker authorization-flow documentation 551d5691c662214921e545ab03a5bd9c052bfb78.
- Not yet verified/deployed: GitHub CI, production Render deployment, production Worker deployment, and real authenticated Read Online/Download tests. The configured MEDIDOCS_STORAGE_GATEWAY_URL must point to the production Worker endpoint for browser links to use the production CDN.

- Production Cloudflare Worker version 9 (`7ec561d6-fa5d-428c-8389-81a1a8abdbf1`) was uploaded with the existing production R2 binding, production D1 database, B2 configuration, and all four existing secret bindings retained; deployment `77cd55c0-2461-4f69-9e97-08d038078a03` now serves 100% of production traffic. The Worker workers.dev hostname is enabled; account subdomain is `kaigwaakram123`, giving `https://medidocs-storage-gateway.kaigwaakram123.workers.dev`.
- Render production service `MediDocs` is live on commit `60ec67916ac41a394ec81576caadd0b5e1152b60` (deploy `dep-dcpu4fh42hec73fc3tg0`). The app environment contains `MEDIDOCS_STORAGE_GATEWAY_URL` and `MEDIDOCS_STORAGE_SECRET` keys; values were not exposed or changed.
- Follow-up Office viewer correction: `DocumentReader` now accepts an absolute signed CDN URL and does not incorrectly prepend the app origin. Commit `932259f52dcdc389d7831e2e0c713acb80d031a6`.
- GitHub CI for commit `60ec67916ac41a394ec81576caadd0b5e1152b60` passed resource projection regression tests, ESLint, production build, and build-output verification (run `52565955060`). CI for the follow-up Office viewer correction is pending.
- Still required: verify the configured Render gateway URL points to the production hostname above, then exercise a real signed-in account on an actual R2-backed and B2-backed document for Read Online, Download, Office viewer, byte ranges, expired-token denial, and free/premium entitlements. Do not mark end-to-end file delivery as verified until those checks pass.


## 2026-12-29 — Activate Backblaze document actions and signed delivery
- Confirmed the production D1 catalogue record for `RESOURCES_STUDYPEDIA/CERTIFICATE PHARMACY/semesters/CPHA1:2/courseunits/unit10/documents/cpha12-pharmaceutical-clinical-calculations-ed2-2002` points to a `backblaze-b2` object in `medidocs-archive`, with `visibility=private` and `state=ready`.
- The catalogue stores legacy Backblaze HTTPS URLs plus `storageProvider`, `bucketName`, `storageKey`, and provider file metadata. The public sanitizer strips those raw provider URLs and private storage identifiers while deriving `requiresAuthenticatedContent`; the frontend resolves the canonical document path and keeps the existing Read Online and Download controls enabled. Sanitizer redaction commits: `cd4622e32c19a6b82de7f9dc89fd4d4d4aacd8b9` and `8d6e3d3035cfb6d4c26db9457296e77ce2267d42`; regression coverage commit: `3352b79a2b713b7077ae9874b95b9726f361cc74`.
- CI for the redaction/test changes passed resource projection tests, lint, production build, and build-output verification (run `52565526963`); the signed-delivery main commit `60ec67916ac41a394ec81576caadd0b5e1152b60` also passed CI (run `52565955060`).
- The D1-backed authenticated `/api/document/content` fallback is live on Render; the latest signed-delivery application deployment is live on commit `60ec67916ac41a394ec81576caadd0b5e1152b60` (deploy `dep-dcpu4fh42hec73fc3tg0`). The app issues short-lived HMAC-signed URLs only after its existing Firebase identity, registered-account, subscription, and free-view checks.
- Deployed production storage Worker version `10` (`c24ed69e-53db-485d-9d1c-4a23ec45ffd4`) at 100% traffic (deployment `da41053a-0bd6-4714-8516-a4abf000c48c`). Verified production R2 `medidocs-files`, production D1 `602c38c7-5b97-4891-9a16-d8b928cc538c`, Backblaze bucket configuration, and all four existing Worker secret bindings were retained; no secret values were read or changed.
- The connected production document listing showed the target textbook with Read online and Download controls rendered without a disabled attribute. A real authenticated click-through and successful full-byte response have not yet been observed in this session; those remain the final runtime check. Firestore security rules were not changed, per user instruction.

- Final production configuration applied: set Render `MEDIDOCS_STORAGE_GATEWAY_URL` to `https://medidocs-storage-gateway.kaigwaakram123.workers.dev` (existing secrets left unchanged). Render deployment `dep-dcpu6e3rjlhs738oopq0` completed live at 2026-12-29 16:45:03 UTC; GitHub CI run `52566535399` passed all checks.


### Private document delivery authentication fallback (2026-12-29)
- User confirmed the Render and production Worker `MEDIDOCS_STORAGE_SECRET` values match. The browser was still receiving the Worker’s `401 Unauthorized or expired document delivery link` response from signed-token validation.
- Updated `server.js` so the already-authenticated `/api/document/content` request proxies the document through the Worker `/v2/document` endpoint using the server-only Bearer secret, rather than redirecting the browser to a signed URL for the normal Read Online/Download byte stream. Firebase identity, subscription/free-view checks remain in Express before this call; the secret is never sent to the browser.
- The Worker continues to perform its D1 ready/private lookup, exact object resolution, provider retrieval, and protected edge-cache handling. Range headers are forwarded, and the Express response preserves partial-content status and document disposition.
- Source commit: `5a98d0e64c9273733933c27a0f86b5479ec59c2c` (`Proxy private document reads through authenticated storage gateway`).
- Not yet verified in production: CI status and Render deployment pending; must test the target Backblaze PDF through Read Online and Download, including Range requests. Signed URLs remain used for Office viewer links and are not considered fixed by this change.


## 2026-12-29 — Fix expired Office viewer CDN links
- Root cause: Office viewer signed URLs were minted for 180 seconds, while the Worker rejected any delivery token expiring more than 300 seconds in the future. Microsoft Office Online fetches the source independently and may not retrieve it before the short expiry window closes.
- Increased the Office viewer's signed CDN URL lifetime to 1,800 seconds (30 minutes), while retaining a short-lived signed URL rather than a permanent/public bucket URL.
- Raised the Worker token-validation upper bound to 3,600 seconds so it accepts the bounded 30-minute Office token. Signature verification, expiry enforcement, D1 private-object readiness checks, and Firebase entitlement checks remain in place.
- Commits: Worker validator `68fb821d76b10789f41adfd05088bdbf0a839157`; configurable server token TTL `6dc70ea704a5361dde2dde7a21f8783754a7fa65`; Office route TTL `6bda0f590ca3ee943a173fadc29a6dd10ad5c3fd`.
- Deployment and real Microsoft Office viewer retrieval are still pending verification. The Worker source change must be deployed to the production gateway as well as the app server before the fix is live end-to-end.


## 2026-12-29 — Private document service-auth rejection follow-up
- Production Render logs for the CPHA12 request at 17:09:11 UTC show `/api/document/content` reached the Express handler and the Worker returned HTTP 401 with `Unauthorized or expired document delivery link.` The Firestore client permission errors are separate and were intentionally left untouched.
- The production Worker was confirmed on version 10 at 100% traffic with its production D1, MediDocs R2, Backblaze B2 configuration, and secret bindings present.
- Normalized whitespace around `MEDIDOCS_STORAGE_SECRET` in the Express signer/proxy and Worker secret comparison/token verifier. This is a defensive normalization only; no secret values were read, rotated, or changed.
- App source commit: `087675ed942c659a0e61457174effe40a8f55ac3`. Worker source commit: `967d51732f41f05766f90dd7219963a5a639bf8d`.
- CI run `52572019937` passed resource projection regression tests, ESLint, production build, and build-output verification.
- Render deployment `depcpujra9lscs73f083fg` is live on the app commit. Cloudflare Worker version 11 (`e811fde9-a4cb-4579-86c8-cd63c17079b0`) is deployed at 100% traffic via deployment `6c4d4afe-df39-4291-b09e-24e527431686`; existing secret bindings were preserved.
- End-to-end verification is still pending: re-request the private CPHA12 PDF through `/api/document/content` and verify successful bytes, Range handling, and Download disposition. Do not claim the issue fixed until the request succeeds.


## 2026-12-29 — Production CPHA12 delivery auth rejection confirmed
- Captured the user's post-refresh CPHA12 Read Online failure in production Render logs at 2026-12-29T17:34:12Z. The authenticated request reached `streamMediDocsStorageDocument`; the Worker response body was `Unauthorized or expired document delivery link.`
- Inspected the exact deployed Worker route and current `main` source. `/v2/document` emits that response only when service Bearer authentication evaluates false and no valid signed token is supplied. The Express proxy sends `Authorization: Bearer <MEDIDOCS_STORAGE_SECRET>`; the Worker secret binding name is present in production.
- Therefore the remaining failure is at the effective Render-to-Worker service-secret comparison (the header is absent or its value does not match the bound Worker secret). The request is rejected before the D1 object lookup or Backblaze read. This is not a B2 object, D1 registration, reader-button, or Firestore-rules failure.
- Cloudflare's API confirms the production Worker has the `MEDIDOCS_STORAGE_SECRET` secret binding, but does not reveal its value. No secret values were read, changed, or rotated. User previously confirmed the intended values match; runtime evidence shows the effective authentication check still fails.
- Next: reconcile the existing secret value in the exact Render production service and Cloudflare production Worker without rotating it, then repeat authenticated CPHA12 Read Online and Download tests. Do not mark delivery fixed until PDF bytes are returned.


## 2026-12-29 — Follow-up audit of production delivery authentication
- Rechecked the Render production service environment inventory: `MEDIDOCS_STORAGE_SECRET` and `MEDIDOCS_STORAGE_GATEWAY_URL` are both configured. The Render integration returns environment variable names only and does not expose values.
- Rechecked the production Cloudflare Worker settings and secret inventory: `MEDIDOCS_STORAGE_SECRET` is present as a `secret_text` binding. The production Worker deployment remains version `e811fde9-a4cb-4579-86c8-cd63c17079b0` at 100% traffic. Cloudflare also does not expose secret contents.
- Inspected the exact Worker version source: `/v2/document` checks the `Authorization: Bearer` value against `env.MEDIDOCS_STORAGE_SECRET`; if that check fails and no valid signed token is supplied, it returns the observed 401 before D1 or provider retrieval. The Express proxy source explicitly sends that Bearer header.
- This confirms both expected configuration entries exist, but the available APIs cannot independently compare their secret values or prove the effective runtime value. No secrets, gateway URLs, credentials, D1 rows, or storage objects were changed. No Firestore rules were changed.
- Cloudflare Observability returned no matching request event for the investigated interval, so there is no independent Worker request trace available from that query.
- Delivery remains unresolved. Next required action is a controlled comparison/reconciliation of the existing Render and Worker secret values using their dashboards or a non-disclosing authentication diagnostic, followed by a fresh authenticated CPHA12 Read Online and Download test. Do not claim success until document bytes are returned.


## 2026-12-29 — Add non-disclosing gateway authentication diagnostics
- Added a safe diagnostic object to the Worker `/v2/document` 401 response: whether the Worker secret binding exists, whether an Authorization header arrived, whether it uses the Bearer scheme, and whether a non-empty bearer credential was supplied. No credential values, hashes, or lengths are returned.
- Updated the Express proxy to preserve this diagnostic object from the gateway response and include it in the server-side document failure log. No diagnostic values are sent to the browser.
- Source commits: Worker `f00bde9f451b23aa311a6c2a3c390b64a93f7bdf`; app `18c9e376425e373132a35e89b38aa5aa85b5b749`.
- CI run `52578976332` was queued at the time of this entry. Do not deploy until CI passes. Once deployed, a fresh CPHA12 request will distinguish a missing Authorization header from an effective secret mismatch without exposing secrets.
- No secrets, storage credentials, D1 rows, bucket contents, or Firestore rules were changed. Runtime delivery remains unresolved pending CI, deployment, and a fresh authenticated request.


## 2026-12-30 — Deploy private-delivery authentication diagnostics
- GitHub CI run `52578976332` completed successfully: resource projection regression tests, ESLint, production build, and build-output verification all passed.
- Render production service is live on commit `84f7da5ef041636de0108652c0dd78aa88aa040d` (deploy `dep-dcpv5r8m7kps73bhjv9g`), including the Express-side non-disclosing gateway diagnostic logging.
- Uploaded production Worker version 12 (`20c9ce9c-89a2-467b-a3c5-6b7553ab0f3e`) and deployed it at 100% traffic (deployment `abe945d9-def5-469b-8132-084cd4055b12`). Verified the active deployment and retained production D1, R2 `medidocs-files`, B2 configuration, and all four existing secret bindings. No secret values were read or changed.
- A CPHA12 request at 2026-12-30T05:36:17Z still returned the generic 401 with `authDiagnostic: undefined`; it occurred before Worker version 12 was deployed at 05:37:01Z, so it does not exercise the new diagnostic.
- The user's browser trace at 05:35Z shows Firestore `resource-exhausted` while the non-blocking `recordDocumentView` analytics transaction reads the per-document stats record. `MainContent.handleReadOnline` invokes that function without awaiting it, then independently sets the reader visible; this error is not proof of a blocked viewer or failed PDF byte request.
- No Firestore rules, storage credentials, D1 rows, bucket contents, or document metadata were changed. Actual post-version-12 CPHA12 delivery remains unverified; inspect the next Render request log for `authDiagnostic` and gateway response status before further changes.


## 2026-12-30 — Bypass unnecessary Firestore reads for D1-backed admin document delivery
- Inspected the user's latest browser console capture and production Render logs. The CPHA12 request at 2026-12-30T05:51:39Z reached `/api/document/content` but failed with `8 RESOURCE_EXHAUSTED: Quota exceeded.`; the Express log has `authDiagnostic: undefined`, confirming this failure occurred before the Worker service-auth check and before Cloudflare/Backblaze retrieval.
- Traced the failure to the document access transaction in `server.js`. It read the Firestore document even though the same managed document is already registered and retrievable from D1. For configured administrators, the transaction also served no subscription/free-view purpose.
- Updated `server.js` so D1 metadata is authoritative for registered managed documents and the duplicate Firestore document read is skipped. When the authenticated caller is a configured administrator and the D1 record exists, the route now skips the unnecessary Firestore access transaction entirely; registered-user entitlement/free-view checks remain in place for non-admin callers.
- Source commit: `3d03f3e1aee9b47014ca666f568bcecf3e0c2354` (`Use D1 metadata for admin document delivery`).
- This is a targeted access-path correction, not yet verified in production. CI and Render deployment must pass before retesting CPHA12 Read Online and Download. No Firestore rules, storage secrets, D1 records, or bucket objects were changed.


## 2026-12-30 — Diagnose remaining private-delivery 401 after quota fix
- Confirmed Render deployment `dep-dcq9ocks728c73a16bt0` is live on commit `64869a86b69d7e7a0728142f1d6a2ebe963ee763`; GitHub CI run `52690103622` passed regression tests, lint, production build, and build-output verification.
- Confirmed production Cloudflare Worker version 12 (`20c9ce9c-89a2-467b-a3c5-6b7553ab0f3e`) is deployed at 100% traffic via deployment `abe945d9-def5-469b-8132-084cd4055b12`.
- The user's latest browser trace at 2026-12-30T05:56Z still shows `DocumentReader` receiving `401 Unauthorized or expired document delivery link.` Firestore `RESOURCE_EXHAUSTED` errors in `StudyContext.recordDocumentView` are client-side study analytics failures and are separate from the PDF byte-delivery request.
- Render logs for the CPHA12 request at 2026-12-30T05:55:59.979Z now include Worker diagnostics: `secretConfigured=true`, `authorizationHeaderPresent=true`, `bearerSchemePresent=true`, and `bearerCredentialPresent=true`. The Worker nevertheless rejected the request with 401. The Express proxy is sending a non-empty Bearer credential; the effective service-secret comparison is failing, so rejection occurs before D1 object lookup and Backblaze retrieval.
- Neither Render nor Cloudflare integrations expose existing secret values for comparison. No secrets were read, changed, or rotated in this diagnostic pass. Do not claim CDN/B2 delivery is fixed. Next action is to securely align `MEDIDOCS_STORAGE_SECRET` on the Render service and production Worker, then verify CPHA12 full GET, Range, cache MISS/HIT, and Download response end-to-end.


## 2026-12-30 — Admin managed document upload progress
- Confirmed the existing admin upload path already sends document bytes to the authenticated Express endpoint, which delegates to the Cloudflare Storage Gateway regulator; the Worker selects an approved R2/B2 bucket, reserves capacity, writes the object, and finalizes its D1 ledger state to `ready` before returning success.
- Replaced the browser `fetch` upload with `XMLHttpRequest` upload progress events. The dashboard now reports real client-to-server transfer progress up to 95%, holds at 95% while the regulator confirms provider storage and D1 finalization, advances to 98% while the document catalogue entry is linked, and shows 100% only after that link is saved.
- Added accessible progress/status UI, disabled file replacement while saving, and explicit failure state. No storage credentials, allocation rules, retrieval behavior, or bucket configuration changed.
- Current existing upload limit remains 25 MiB per file; larger-file/multipart support is a separate required enhancement before uploading files above that limit.


## 2026-12-30 — Restore instant semester navigation
- The semester screen was discarding its restored/session snapshot as soon as its subscription effect ran, then showing the blocking loader while the D1 request completed. This caused repeat visits and browser Back/Forward navigation to flash an empty page/spinner despite already having semester data.
- Preserve the last-known-good semester list while the D1 refresh runs; only show the blocking loader on a cold visit with no cached/restored semester content. Restore navigation snapshots with content as immediately renderable rather than marking them as loading.
- First-time uncached visits still show the loader and existing timeout/error handling remains intact. No storage or access-control behavior changed.


## 2026-12-30 — Admin document replacement
- Added an optional replacement-file picker to the existing document edit form. Replacement uploads use a new unique object key and the existing authenticated upload endpoint, Storage Regulator allocation, provider write, and D1 `ready` finalization.
- The existing Firestore document is updated to the new managed storage reference only after the new object is confirmed ready. The old object is then deleted through an authenticated admin endpoint that delegates deletion to the Storage Gateway, which updates provider state and D1 accounting.
- If old-object deletion fails after the pointer switch, the new document remains active and the old object is retained for reconciliation; the UI logs the cleanup failure rather than falsely reporting the old object was deleted. Existing title/course/unit metadata is preserved.


## 2026-12-30 — Replacement endpoint lint correction
- CI identified a malformed regular-expression literal in the new admin storage-delete route. Corrected the gateway URL trailing-slash normalization; the previous CI run failed at ESLint parsing and the Render deployment did not become live.
- Re-run lint, production build, and deployment before using document replacement.


## 2026-12-30 — Enforce 30 MB document upload ceiling
- Standardized the managed document upload limit at 30 MB (30,000,000 bytes) in the Admin Dashboard, upload service, Render Express endpoint, and Cloudflare Storage Gateway.
- Admin file selection rejects files above the limit immediately; add-document and replace-document handlers also validate before upload. The upload service and both server-side storage layers independently enforce the same byte ceiling.
- Render's raw-body parser allows a small parsing headroom (32 MB), while the explicit endpoint check remains the authoritative 30 MiB maximum.
- No multipart upload support or higher upload allowance was introduced. Existing storage provider selection, D1 finalization, and document replacement behavior remain unchanged.
- Verification: pending GitHub Actions and Render deployment checks for the commit produced by this change.

- Follow-up UI hardening: the replacement-file picker now also rejects files above 30 MiB immediately, clears the selection, and displays the size-limit error before the administrator submits the edit form.

- Precision adjustment: the enforced threshold is exactly 30,000,000 bytes (decimal 30 MB), not 30 MiB; user-facing labels and server error messages use 30 MB.


## 2026-12-30 — Course and document search
- Added a course catalogue search field above the course cards. It filters course name, course codes, description, level and qualification locally as the user types, with a live result count and clear action.
- Added a document search field above the selected unit's document list. It filters title, name, description, filename and file type locally, with a clear action and a distinct no-match state.
- Search operates on the currently loaded data and does not create additional Firestore reads or alter the existing course/document navigation or access controls.
- Verification: pending CI and production deployment checks.


## 2026-12-30 — Admin upload form hierarchy and automatic thumbnails
- Added explicit Course, Semester, and Course Unit selectors to the document upload form. The dependent selectors follow the Firestore hierarchy: choosing a course filters semesters; choosing a semester filters units; changing a parent selection clears its descendants.
- The document title/filename field is populated from the selected local filename when the title field is empty, and remains editable.
- Selecting a document now generates a thumbnail immediately, uploads it to the configured Cloudinary image service, previews the uploaded image, and fills the read-only Generated thumbnail URL field automatically. The document cannot be saved until the thumbnail URL is available; generation/upload failures are surfaced in the upload status.
- Removed the manual thumbnail-file and URL entry workflow from the add-document form. The existing managed document upload path, 30,000,000-byte limit, storage regulator, and D1 registration are unchanged.
- Verification: pending CI and Render deployment checks.


## 2026-12-30 — PDF first-page thumbnail previews
- Changed PDF thumbnail generation to render page 1 of the selected PDF with the project's bundled PDF.js runtime, then encode the rendered page as a compressed JPEG.
- The existing automatic thumbnail upload and URL persistence flow remains in place; the generated URL now points to the actual first-page preview rather than a synthetic title card.
- The source PDF is not modified. The 30,000,000-byte document upload limit and storage-regulator upload path are unchanged.
- Verification: pending CI and Render deployment checks.


## 2026-12-30 — Store PDF first-page thumbnails in MediDocs buckets
- Removed the Admin upload flow's Cloudinary thumbnail upload. Selecting a PDF now renders page 1 locally and retains the generated JPEG until the document upload starts.
- After the PDF is accepted by the Storage Gateway, the thumbnail is uploaded as a separate public image object into the exact same registered R2 or Backblaze bucket using the PDF's returned bucket ID. The image object receives its own D1 storage-ledger row and object key; it does not share the private PDF's document lookup slot.
- The gateway public-asset URL is saved as `thumbnailUrl`, with provider, bucket, object ID, and object key metadata. Render only proxies the bytes and does not persist thumbnail files. The 30,000,000-byte PDF limit remains unchanged.
- Verification: pending CI, Render deployment, and a real upload confirming both objects land in the same provider bucket.


## 2026-12-30 — Correct document upload hierarchy controls
- Reordered the Add Document form to show Semester first, then Course, then Course Unit, followed by filename/title and file selection.
- Semester options are loaded from the admin hierarchy. Selecting a semester filters the Course dropdown to courses that actually contain that semester; selecting a course resolves the course-scoped semester ID used in the Firestore document path and storage object key.
- Changing semester clears the dependent course/unit selections. Changing course clears the unit. Submission validates that the selected semester belongs to the selected course before creating the document path.
- Verification pending CI and production deployment.


## 2026-12-30 — Correct Admin document selector workflow
- Reordered the document upload hierarchy to Course → Semester → Course Unit → Document.
- Course selection filters semesters; semester selection filters course units; unit selection filters existing documents in that exact location.
- The Document dropdown lists existing documents for editing and includes an explicit “Add new document” option. Choosing an existing document opens the metadata/replacement editor; choosing Add new reveals the new-document upload fields and first-page thumbnail workflow.
- Changing any parent hierarchy selection clears the selected document/editor to prevent stale paths.
- Verification pending CI and production deployment.

- Follow-up verification corrected the hierarchy order and removed the former semester-first state reference. Selecting an existing document populates the existing editor; saving or cancelling clears the dropdown selection so another document can be selected.

- CI caught a JSX fragment boundary issue in the conditional Add new fields; corrected the fragment so upload fields and submit controls are rendered only for the explicit Add new selection. Also clarified PDF type-check operator precedence flagged by lint.

- Follow-up lint cleanup parenthesized the PDF file-type guard; no change to the 30 MB upload cap or thumbnail rendering behavior.

- A second CI pass identified the fragment was still closed after its parent grid; corrected JSX nesting so the fragment closes before the grid. Reworked the PDF MIME/name validation into a single boolean to satisfy strict lint.


## 2026-12-30 — Automatic document storage paths in Admin Dashboard
- Removed manual Document URL entry from the Add Document form. Administrators now select the course hierarchy, enter the document title/details, and choose the local file; the app creates the Firestore document path and unique storage object key automatically.
- Removed editable File Path and Thumbnail URL fields from the existing-document editor. Metadata-only updates preserve the existing managed file reference; selecting a replacement file generates a new storage key and switches the catalogue reference after the upload is ready.
- New uploads require a local file and are stored through the MediDocs Storage Gateway. Bucket selection, object key, managed URL, and thumbnail URL are system-generated; no manual storage path or URL entry is required.
- Verification pending GitHub Actions and Render deployment.


## 2026-12-30 — Deploy 30 MB storage gateway limit
- Root cause of the remaining 25 MB limit was the live Cloudflare Worker, not the current React/Express source: production Worker version 13 still contained `MAX_BYTES = 25 * 1024 * 1024`.
- Uploaded the repository's verified `cloudflare/storage-gateway-worker.js` source through the script-content endpoint, preserving existing Worker configuration and bindings. Production Worker version 14 is now deployed at 100% and its deployed source confirms `MAX_BYTES = 30000000`.
- Frontend and Express limits remain 30,000,000 bytes; Express parser retains 32 MB headroom. New upload and replacement checks reject files above 30,000,000 bytes.
- This resolves the stale production Worker enforcement that was still returning the 25 MB limit.


## 2026-12-30 — Prevent navigation stages from remaining on loading
- Removed the dependency between the global full-screen loading gate and the latest-documents query. A delayed or stalled homepage resource-index request no longer blocks the entire app or course navigation; the latest-documents section can load independently.
- Added an 8-second abort timeout to D1 resource-collection reads. If the D1 request stalls, the existing subscription flow now receives the timeout and falls back to the Firebase realtime listener instead of waiting indefinitely before fallback.
- Existing per-stage semester/unit/document loading timeouts and retry messages remain in place.


## 2026-12-30 — Raise managed document upload ceiling to 50 MB
- Standardized the managed document upload and replacement ceiling at exactly 50,000,000 bytes (decimal 50 MB) in the Admin Dashboard, shared upload service, Render Express endpoint, and Cloudflare Storage Gateway source.
- Increased the Express raw-body parser allowance to 52 MB to provide transport/parser headroom while retaining the explicit 50,000,000-byte endpoint check.
- Updated immediate file-picker validation, add-document and replacement validation, and all user-facing upload-limit labels and errors.
- Deployed the updated `medidocs-storage-gateway` Worker through Cloudflare's content-only update endpoint, preserving its existing bindings/configuration. Cloudflare confirms the new deployment is active at 100% on version `20491e99-231b-4df0-b243-fc77e72f80c0`; a fresh content read confirms `MAX_BYTES = 50000000` and no remaining 30,000,000-byte Worker cap.
- GitHub Actions CI run 1296 was triggered by the repository updates and was still in progress at the time of this entry; final build/lint verification is pending.

- Follow-up fix: corrected the document replacement file-picker's stale 30,000,000-byte check to 50,000,000 bytes. This check had been silently clearing selected files above 30 MB, allowing the metadata-only update path to report “Document updated successfully” without uploading a replacement. Updated the submit label to distinguish metadata-only edits from replacement uploads.


## 2026-12-30 — Remove duplicate textbook object and prevent duplicate document storage
- Deleted the older duplicate R2 object for PRINCIPLES OF ANATOMY AND PHYSIOLOGY from `medidocs-files`, removed its D1 storage-ledger row, and reduced the registered bucket usage by exactly 43,858,267 bytes. The newer object remains as the single ready private object for the Firestore document path.
- Changed admin document replacement to reuse the existing managed storage object key, updating the object in place rather than uploading a second timestamped key and then deleting the old one.
- Added a Storage Gateway guard that rejects a new private object key when a ready private object is already registered for the same document path. Public thumbnail objects remain allowed. Added deterministic newest-updated selection to private document delivery as a defensive fallback.
- D1 audit check after cleanup found no remaining duplicate private document paths. Added a partial unique D1 index on `document_path` for all private storage objects, including pending states, so duplicate reservations cannot finalize. The Storage Gateway duplicate guard and deterministic delivery lookup are deployed on Worker version `eb9a3bb1-b743-4205-b647-2a2dd5d70186` at 100% traffic. GitHub CI run `52736290194` passed, and Render deployment `dep-dcqe9aom7kps739adqv0` is live on commit `63093137ed0663e6552667afa68f417775ee3ee6`.


## 2026-12-30 — Textbook thumbnail backfill and round-robin provider allocation
- Added an administrator dashboard action that retrieves the three recent Certificate Pharmacy PDFs through the authenticated document-content route, renders each PDF's actual first page with PDF.js, uploads each JPEG to the same R2 bucket as its source PDF, and writes the public thumbnail URL plus storage metadata to Firestore.
- Added a D1-backed atomic round-robin allocator for new managed document uploads. It initializes from the provider of the most recently uploaded ready private document, then alternates between Cloudflare R2 and Backblaze B2; if the preferred provider cannot accept the upload, the other verified, enabled provider is used as fallback. Since the latest existing document upload is in R2, the next new document is allocated to Backblaze B2.
- Explicit bucket selection remains authoritative for thumbnails and replacements, keeping a document and its thumbnail in the source bucket and keeping replacements in the existing document bucket.
- The three target PDF records were verified in production D1 and are currently all in R2. The thumbnail action is implemented but has not yet been executed in an authenticated admin browser session; do not mark the three thumbnails as generated until the action reports success and D1 confirms the three public thumbnail objects.


## 2026-12-30 — Fix PDF.js thumbnail cleanup failure
- Fixed the PDF first-page thumbnail renderer throwing `a.destroy is not a function`. The renderer now retains the PDF.js loading task and calls its supported `destroy()` method; it falls back to `PDFDocumentProxy.cleanup()` only when loading-task destruction is unavailable.
- This fixes the cleanup-stage failure affecting both new PDF thumbnail generation and the three-textbook backfill. The change is committed to `main`; production thumbnail generation remains pending the frontend deployment and the authenticated admin action.


## 2026-12-30 — Show percentage progress for textbook thumbnail backfill
- Added a visible overall percentage and progress bar to the Admin Dashboard's three-textbook thumbnail generation action. Progress advances through PDF retrieval, first-page rendering, thumbnail upload, and Firestore metadata save, aggregated across all three textbooks.
- The final percentage remains visible after completion or failure so administrators can see the last reached stage. This is stage-based progress (not byte-level network transfer progress).

## 2026-12-30 — Separate thumbnail asset registration from textbook document identity
- Traced the `ANATOMY AND PHYSIOLOGY.LR` thumbnail failure to `uploadManagedThumbnail()`: it reused the source PDF's Firestore `documentPath` when creating a public JPEG storage object.
- The storage gateway's duplicate-document guard correctly rejects a second private managed object for that document path. Passing the path for the public thumbnail caused the asset to be misclassified as another copy of the textbook.
- Updated thumbnail uploads to retain the explicit source bucket and unique `thumbnails/...` object key while omitting `documentPath` from the storage registration. The thumbnail remains a public managed asset and its returned URL/object metadata are still saved on the source Firestore document.
- Kept the document-path requirement for normal managed PDF uploads; only the thumbnail asset helper opts into an unlinked public asset. No duplicate protection was disabled and no existing PDF objects or thumbnail objects were deleted.
- Validation/deployment pending after commit. Re-run the three-thumbnail backfill after the frontend deployment is live; verify each public object and its Firestore thumbnail metadata before declaring completion.

## 2026-12-30 — Allow unlinked public JPEG thumbnail uploads through the server gateway
- The first thumbnail fix correctly omitted the source PDF's `documentPath`, but the Express `PUT /api/admin/storage/documents` route still required every upload to carry a textbook document path and always forwarded it.
- Updated server validation to allow a missing document path only for public JPEG assets under the `thumbnails/` key prefix, with an explicit valid bucket selector and image/jpeg content type. All ordinary managed document uploads still require the full eight-segment MediDocs path.
- The server now forwards `documentPath` to the Cloudflare gateway only when present. The gateway already supports standalone object keys and skips the duplicate-document-path check when no path is supplied; explicit bucket selection keeps the thumbnail in the source PDF's R2 bucket.
- No existing textbook object, duplicate guard, or storage record was deleted or weakened. Deployment and thumbnail backfill verification remain pending.


## 2026-12-30 — Three-textbook first-page thumbnail backfill completed
- User confirmed the Admin Dashboard backfill completed successfully at 100% and generated/saved first-page thumbnails for all three targeted Certificate Pharmacy textbooks: ANATOMY AND PHYSIOLOGY.LR, ESSENTIALS OF ANATOMY AND PHYSIOLOGY, and PRINCIPLES OF ANATOMY AND PHYSIOLOGY.
- The thumbnail upload path uses standalone public JPEG assets under the `thumbnails/` key prefix, explicitly targets each source PDF's R2 bucket, and stores the returned thumbnail URL and storage metadata on the corresponding Firestore document.
- This completion status is based on the administrator's successful 100% UI report. A separate D1 audit of all three thumbnail object rows and Firestore metadata has not yet been performed.


## 2026-12-30 — Publish generated thumbnails to the D1 document catalogue
- Traced why generated thumbnails did not appear on document cards: the backfill saved `thumbnailUrl` and storage metadata to Firestore, but production document cards read the migrated Cloudflare D1 catalogue first. The D1 document rows therefore remained without the thumbnail fields.
- Added a server-side administrator-only metadata sync endpoint that accepts only a validated MediDocs document path and a public `thumbnails/` asset reference, then merges the whitelisted thumbnail fields into the corresponding D1 document record through the authenticated D1 Worker write route.
- Added D1 client write support and invalidation of the cached homepage resource index after a successful sync. The backfill now updates Firestore and D1 before reporting each textbook complete.
- Existing PDF storage objects and thumbnail object keys are not changed by the catalogue sync. Production deployment and a rerun of the three-thumbnail backfill are required before the cards will display the previews.


## 2026-12-30 — Make Cloudflare the sole thumbnail metadata catalogue
- Removed the Firestore `updateDoc()` call from the three-textbook thumbnail backfill. The backfill now uploads each JPEG to its source provider bucket and writes the URL plus provider/bucket/object metadata directly to Cloudflare D1.
- New managed PDF uploads now publish their generated thumbnail metadata directly to D1 after the PDF document record is created. Thumbnail URL and storage metadata are no longer included in the Firestore document payload.
- Existing-document edits no longer overwrite thumbnail metadata in Firestore; the currently loaded catalogue thumbnail is preserved in the admin UI state.
- Updated the backend endpoint documentation to make the Cloudflare-only responsibility explicit. Document-card reads continue to use the D1 resource catalogue; image delivery continues through the public Storage Gateway URL backed by the same source bucket.
- The previous Firestore thumbnail values are not automatically deleted; they are ignored by this workflow and are no longer written or used as the thumbnail source. Production deployment is pending.


## 2026-12-30 — Enforce Cloudflare-only thumbnail reads and retire Firestore thumbnail writes
- Updated the document subscription so D1 results retain their Cloudflare thumbnail metadata, while the Firestore fallback explicitly strips all thumbnail URL aliases and returns an empty thumbnail URL. Cards therefore cannot silently fall back to stale Firestore thumbnail values.
- Retired the legacy Cloudinary/Firestore thumbnail persistence endpoint with HTTP 410. New thumbnail metadata is accepted only through the authenticated Cloudflare D1 catalogue sync endpoint.
- The Admin Dashboard backfill and new managed-upload paths now publish preview metadata to D1 only; thumbnail bytes remain public objects in the same R2/B2 bucket as their source PDFs.

- Follow-up lint hardening: Firestore fallback thumbnail aliases are explicitly blanked without unused destructured bindings; this keeps the fallback catalogue usable while preventing it from supplying preview URLs.


## 2026-12-30 — Move PDF thumbnail generation into the document upload workflow
- Removed the standalone three-textbook thumbnail backfill button from the Admin Dashboard; thumbnails are now part of normal PDF uploads rather than a separate recurring maintenance action.
- File selection no longer renders a thumbnail. After the administrator clicks Upload, the PDF is uploaded to its assigned provider bucket and the document record is registered first. A separate thumbnail progress bar then tracks first-page rendering, thumbnail upload to the same bucket, and publication of thumbnail metadata to Cloudflare D1.
- Thumbnail metadata is written only through the authenticated Cloudflare D1 catalogue endpoint. The thumbnail object is stored under its own public thumbnails/ key in the source PDF's bucket; no Firestore thumbnail URL or metadata write is performed.
- Thumbnail generation failures are reported independently and do not roll back or hide a successfully uploaded PDF/document record. Automatic first-page previews are generated for PDF files; other accepted file types complete upload without a PDF preview.
- Verification pending CI, Render deployment, and a production upload test confirming the separate progress bars and Cloudflare-only card preview path.

- Follow-up cleanup removed the retired client-side preview state and manual thumbnail-file fields; thumbnail rendering now exists only inside the post-upload pipeline.

## 2026-12-30 — Improve document thumbnail clarity and card fit
- Increased generated thumbnail output to 1200px target width and JPEG quality 0.92; PDF first-page rendering now uses a higher-resolution scale capped at 2.5.
- Updated course document cards and Latest Documents previews to use full-width portrait frames with centered `object-fit: contain`, preventing first-page content from being cropped while keeping the preview flush to the card edges.
- Production verification pending deployment and visual review on desktop and mobile.


## 2026-12-30 — Remove legacy browser-side thumbnail generation
- Removed the administrator-only background and first-open thumbnail generation paths from `MainContent.js`. Those paths used the older Cloudinary upload and `/api/resources/thumbnail` metadata route, which conflicted with the managed Cloudflare storage pipeline.
- Document previews are now generated during managed admin uploads, stored in the same registered storage bucket as the source PDF, and published to the Cloudflare D1 catalogue. Normal document browsing no longer starts hidden thumbnail uploads.
- Updated Latest Documents to recognize canonical Cloudflare `thumbnailUrl` plus legacy field aliases returned by the migrated catalogue.
- Existing documents without a D1 thumbnail record still require a managed backfill; this change does not rewrite or delete existing thumbnail objects.
- Verification: source-level changes committed; CI and production deployment checks pending.


## 2026-12-30 — Make managed document replacement version-safe
- Replaced in-place object-key reuse with a unique immutable storage key for every replacement upload.
- Added an explicit `replaceKey` handoff through the authenticated Express upload route into the Cloudflare storage gateway. The gateway verifies that the previous ready object is linked to the requested document and that its bucket is not under inventory.
- The new object is uploaded into the same registered bucket, with full additional capacity reserved. The D1 finalization batch atomically unlinks the previous object and links the new object only after provider acceptance; Backblaze version IDs are recorded in the existing version ledger.
- Previous provider objects and their version records are retained and remain accounted for. Automatic name-only deletion is deliberately not attempted; exact-version retirement remains a separate controlled cleanup operation.
- Updated the Admin Dashboard to stop deleting the old object after replacement and to report the retained-version behavior.
- Deployment verification: Cloudflare accepted the updated `medidocs-storage-gateway` module and published version `c4ee3a39-63a1-4f59-9b18-6676c7caa577` to 100% traffic; all existing secret, R2, and D1 bindings were confirmed intact. Render service `srv-d6stefia214c73c8co3g` deployed commit `331e7d9fac3cfd4fd66d2dffc371bf4a587ab4da` with status `live`.
- Remaining verification: perform a real admin replacement upload and confirm the new document opens through the private CDN path. No production replacement upload has been attempted from this session.


## 2026-12-30 — Resolve authoritative storage key before document replacement
- Fixed replacement failures caused by the Admin Dashboard's public resource catalogue omitting private managed-storage metadata. The previous code could submit a replacement without `replaceKey`, triggering the gateway's duplicate-document protection.
- Added an administrator-authenticated Express endpoint backed by a Cloudflare Storage Gateway D1 lookup. Before every replacement, the dashboard now resolves the current ready private object key by the exact Firestore document path and passes that key to the immutable replacement flow.
- Kept the gateway duplicate guard, immutable object keys, previous-version retention, and bucket accounting intact. If D1 cannot identify one ready linked object, replacement stops with a clear error rather than creating a duplicate.
- Deployment and real replacement-upload verification pending.


## 2026-12-30 — Correct managed-storage lookup route startup syntax
- Render build succeeded, but runtime startup failed because the newly added gateway URL trailing-slash regular expression was over-escaped in `server.js`. Corrected the expression and the document-path backslash validation.
- Cloudflare Worker endpoint remains deployed with its original D1, R2, and secret bindings preserved.
- Redeployment and live replacement upload verification pending.


## 2026-12-30 — Correct escaped regex in managed-storage lookup route
- Render runtime logs showed the previous startup correction had not actually removed the extra escaping: `server.js` line 250 still contained an invalid regular expression and Node exited with `SyntaxError: Unexpected token ','`.
- Rewrote the gateway URL normalization expression to the valid `/\\/+$/` JavaScript regex and corrected document-path backslash validation. The change is committed to `main`.
- The preceding Render deployment is not live; wait for the new commit's deployment and inspect runtime startup logs before testing document replacement.


## 2026-12-30 — Remove visible SEO shell content and investigate replacement failure
- Confirmed the unexpected "Explore health sciences study materials" section was hard-coded in `public/index.html` immediately after the empty React root. Since it was ordinary visible HTML, browsers displayed it while the React bundle was still loading. Removed that visible footer and its CSS from the initial HTML shell; SEO metadata remains in the document head and dedicated SEO routes remain unchanged.
- Render deployment `dep-dcqgt8tbedkc73fibin0` is live on commit `79bff62f6b471019c5f0ccbc696220848db2ffb1`. The managed-storage lookup endpoint exists in the current Worker source, but production replacement is still not verified. Continue by checking the live Worker version/route and the exact admin request failure before changing replacement logic again.
- Render application logs also show repeated Firestore `RESOURCE_EXHAUSTED: Quota exceeded` errors from SEO catalogue refresh and activity tracking. This is a separate production issue that may affect data-loading reliability and requires its own query/read-rate investigation.
- SEO shell fix committed separately; deployment and browser verification pending. Document replacement remains unresolved; no existing storage objects were deleted.


## 2026-12-30 — Blue document uploader and visible processing progress
- Changed the Add Document Entry panel from a white card to a blue-tinted panel with a blue primary upload action.
- Moved upload and thumbnail progress indicators to a persistent status area at the top of the upload form, outside the conditional Add New Document fields. The indicators remain visible while the form is processing and separately report PDF/document upload and thumbnail generation/storage/publication phases.
- Confirmed the upload handler already invokes `generateThumbnail` for PDFs, images, and other supported document formats, then stores the generated preview in the same managed storage bucket and publishes thumbnail metadata to Cloudflare D1. The previous progress UI was nested inside the Add New Document conditional, making it easy to miss; this change makes the existing automatic pipeline visible.
- Commit: `29e1bd454c8cbe7e55fed42be3558f13e40121c0`. Render build/deployment and a real upload/thumbnail verification are still pending; do not treat thumbnail generation as production-verified until a successful upload is observed.

- Follow-up: thumbnail status is now visible from the moment an upload starts as a queued stage, and explicitly reports when thumbnail generation could not start because document upload/registration failed.

- Follow-up percentage UI: made the document upload percentage a prominent large numeric indicator beside the filename, with a thicker progress bar. Thumbnail generation now has its own equally prominent percentage indicator and progress bar. Both values are rounded and displayed independently.


## 2026-12-30 — Establish a site-wide blue brand palette
- Added MediDocs blue brand tokens and a global compatibility layer that remaps existing emerald/teal Tailwind utility accents (backgrounds, text, borders, rings, decorations, and gradients) to coordinated blue shades without requiring a risky mass edit of every component.
- Restyled custom application elements including the AI assistant button/glow, section eyebrow labels, course-card focus treatment, scrollbar, footer orbs/contact gradient, and global accent animations in blue.
- Kept the palette semantic: red/error and amber/warning styles were not globally recoloured. Review success-state contrast during visual QA because legacy components may use emerald classes for both brand accents and success feedback.
- Source changes committed to `main`; production build, desktop/mobile visual regression, and accessibility contrast checks are pending.


## 2026-12-30 — Correct admin dark-mode upload contrast and sequential thumbnail progress
- Fixed the Add Document Entry panel so its light-blue gradient becomes a dark slate surface in dark mode, with readable helper text, labels, status panel, and form controls. Added explicit dark-mode borders and field surfaces to avoid pale text on a white panel.
- Changed thumbnail progress visibility: its queued state is retained internally during document upload, but the thumbnail-generation panel is revealed only when document upload reaches 100% (or fails), making it the immediate next visible stage rather than a second queued indicator competing with upload progress.
- Recoloured the shared site header/navigation emerald and teal brand treatments to blue/sky blue, including active navigation, logo mark, menu hover, and primary header actions.
- Changes committed to `main`. Production build/deployment and browser verification remain pending.


## 2026-12-30 — Thumbnail generation progress bar refinement
- Thumbnail generation now has its own accessible progressbar with an animated indeterminate sweep while PDF.js renders the first page (rendering duration is not measurable as a reliable percentage).
- After rendering completes, the bar switches to measured percentage progress for thumbnail upload to Cloudflare storage, then advances through Cloudflare D1 metadata publication to 100%.
- Restyled the thumbnail progress indicator in blue/sky blue to match the site theme; errors remain red and completed status remains distinguishable.
- Source and CSS changes committed; deployment and live upload verification pending.


## 2026-12-30 — Restyle stored-document replacement panel
- Replaced the pale/white replacement-file panel with a blue/sky-blue gradient in light mode and slate-blue surfaces in dark mode.
- Added a blue upload icon tile, higher-contrast heading/helper copy, styled file chooser, and a distinct blue progress surface/bar.
- Corrected the replacement uploader's visible and client-side file-size limit from 50 MB to the previously requested 30 MB (30,000,000 bytes).
- Changes committed to `main`; production build and live visual verification pending.


## 2026-12-30 — Run replacement thumbnail generation before success
- Extended the stored-document replacement workflow to generate a first-page thumbnail immediately after the replacement PDF is uploaded, display a separate thumbnail progress panel/bar in the same replacement section, upload the preview to the replacement object's managed storage bucket, and publish its metadata to Cloudflare D1.
- The Firestore document update, local document-list update, audit success event, and user-facing `Document updated successfully` confirmation now occur only after the PDF thumbnail has completed storage and D1 metadata publication. Thumbnail failure stops the success path and is shown in the replacement section.
- Non-PDF replacements explicitly show that PDF first-page generation is not applicable.
- Corrected replacement file validation to 30,000,000 bytes and fixed PDF extension detection.
- Source changes committed; deployment and live replacement test pending. Note: the storage gateway's managed-object mapping is updated during managed document upload; the UI/document-record success path is deliberately delayed until thumbnail completion.

- Deployment verification: Render deployment `dep-dcqhab0m7kps739fa160` reached `live` on commit `90c4719c6d2eb6a95ad332607460a86f21405298`. Re-fetched `src/components/AdminDashboard.js` from `main` and verified the replacement path includes PDF first-page generation, managed thumbnail upload, Cloudflare D1 metadata publication, a dedicated thumbnail progress UI, 30 MB validation, and ordering that places the Firestore document update and success alert after thumbnail storage/metadata completion. A real authenticated replacement upload has not yet been executed, so runtime end-to-end success remains unverified.


## 2026-12-30 — Replace native document popups with centered dialogs
- Replaced browser-native alert/confirm popups for document update, replacement, latest-status and deletion actions with a centered MediDocs modal.
- Added blue-themed, responsive dialog styling with dark-mode surfaces, clear success/error/warning states, and explicit cancel/delete controls for destructive confirmation.
- Document delete confirmation now uses the in-app modal; document operation outcomes no longer depend on browser-native popup styling.
- Changes committed to `main`; build and live browser verification pending.


## 2026-12-30 — Brighten course and semester card backdrops
- Kept the existing rotating medical/study image carousel behind course, semester, and course-unit views, but removed the heavy near-black overlay that made the backdrop appear black.
- Increased image brightness and replaced black overlays with translucent blue/sky-blue overlays; tuned the page surfaces to translucent blue in light mode and slate/blue in dark mode so the image treatment remains visible without reducing card readability.
- Restyled semester and course-unit selection cards with the MediDocs blue palette.
- Source changes committed to `main`; Render build and live visual verification pending.


## 2026-12-30 — Document library carousel background and dialog polish
- Replaced the document-library page's opaque emerald/teal and dark-gray background with a lightly translucent neutral layer, allowing the shared rotating medical/study image carousel to remain visible in both light and dark themes.
- Refined the centred document-management dialog with clearer status hierarchy, distinct success/warning/error treatments, improved spacing and typography, stronger modal depth, and a close control for non-destructive notices. Confirmation dialogs still require an explicit choice.
- No document records, storage objects, or credentials were changed. Runtime visual verification is pending deployment.


## 2026-12-30 — Apply Uiverse starfield to study-library backgrounds
- Replaced the rotating medical-photo carousel behind the course catalogue, semester list, course-unit list, and document library with a CSS-only layered starfield inspired by the supplied Uiverse component (amir_6539/red-duck-82).
- Added a deep navy radial-gradient base, three star-density layers, subtle star drift/twinkle, and restrained blue nebula lighting. No external image requests or JavaScript timers are required.
- Changed the course/semester/course-unit page overlays to translucent dark surfaces and updated key headings/helper labels for readable contrast over the starfield. The document library now uses a matching translucent navy overlay.
- Existing course and semester cards, document cards, navigation, and data-loading behavior are unchanged.
- Source changes committed to main. Render deployment and desktop/mobile visual verification remain pending.


## 2026-12-30 — Correct Uiverse starfield on actual study cards
- Follow-up inspection found the previous live change placed the starfield behind the page containers, while course cards, semester/course-unit cards, and document cards retained opaque backgrounds. This made the requested effect difficult to see.
- Applied a reusable animated starfield surface directly to each course card in `CourseGrid`, to semester and course-unit selection cards, and to document cards. Kept card content and controls above the star layer and adjusted document preview panes to a dark translucent surface.
- Added responsive CSS-only star layers with reduced-motion support; no external image requests or storage changes.
- Render deployment and visual verification are pending. Do not mark the change live until the new commit is confirmed deployed.


## 2026-12-30 — Keep Uiverse starfield in the page background only
- Corrected the interpretation: the starfield belongs behind the study pages, not inside course, semester, course-unit, or document cards.
- Reverted the temporary starfield card classes and their card-specific CSS. Restored the original card surfaces.
- Changed the starfield layer to a fixed viewport background so it remains behind the page content while scrolling. Existing translucent page overlays and z-index layering keep the background behind content.
- Render deployment and visual verification are pending.


## 2026-12-30 — Make the starfield visible across the full app
- Moved the starfield out of individual course/semester/document views and mounted one shared background at the application shell.
- Removed the opaque application-shell background that was hiding the fixed starfield; isolated the app shell and placed the starfield behind all page content.
- Increased star visibility and animation speed while keeping the effect behind cards and controls.
- Verified the previous deployment was live; this correction is committed separately and requires a fresh deployment before visual verification.


## 2026-12-30 — Make the page stars visibly move
- Fixed the starfield stacking so its fixed viewport layer sits above the app shell background but behind all page content; the prior negative z-index could hide it behind the isolated application shell.
- Increased star size/glow and made all three star layers drift at visibly different speeds and directions, with a faster twinkle cycle for the larger stars. The effect remains a page background, not a card treatment.
- Reduced-motion preferences slow the movement rather than removing it. Production visibility still requires the latest Render deployment to reach live and a browser visual check.


## 2026-12-30 — Restore homepage carousel and scope animated starfield to study pages
- Restored the original eight-image rotating medical/study background carousel on the homepage (and retained it on other non-study views).
- Limited the Uiverse-inspired starfield background to Courses, Semesters, Course Units, and Documents only; it remains a page background behind cards and controls.
- Standardized all three star layers to the same 24-second drift duration and direction. The large-star twinkle remains a separate opacity animation and does not change its movement speed.
- Deployment and visual verification are pending; confirm the latest Render deployment before treating the behavior as live.


## 2026-12-30 — Reduce scroll flicker and improve background compositing
- Optimized the fixed study-page starfield for scrolling by isolating and containing the viewport background, promoting its fixed layer, and disabling expensive per-layer CSS drop-shadow filters that forced costly repaint/compositing during scroll.
- Preserved the three star layers, their synchronized 24-second drift, and the large-star twinkle; page content and the homepage carousel are unchanged.
- Source committed to main. Render deployment and real desktop/mobile scroll verification are pending.


## 2026-12-30 — Make admin catalogue refresh event-driven
- Removed the 30-second polling timer and browser focus/visibility refresh triggers from the Admin Dashboard. The live authenticated catalogue is fetched once on dashboard mount, then refreshed only after a successful record create, update, upload, or deletion.
- Added post-mutation refreshes for course, semester, course-unit, document create/update/replacement/delete, and placeholder-seeding operations. User and payment collections continue to update through their existing Firestore realtime listeners rather than polling.
- Refresh requests continue to use the authenticated `/api/admin/resources/index` endpoint with browser caching disabled. Failed mutations do not trigger a success refresh.
- Source committed to `main`; Render deployment and production verification pending.


## 2026-12-30 — Correct uploaded document title display
- Strengthened the upload path to validate and persist the trimmed administrator-entered title as both canonical `title` and compatible `name` metadata. Document edits now keep those fields aligned, and the title input uses a functional state update.
- Public document cards no longer fall back to exposing Firestore document IDs as titles; they use the stored title/name or original uploaded filename, and show a neutral fallback if all title metadata is missing.
- Source changes committed to `main`; Render deployment and production verification pending.

## 2026-12-31 — Database replacement decision: retain R2/B2, evaluate Turso
- Recorded the project decision to retain Cloudflare R2 and Backblaze B2 for document/object storage while replacing Cloudflare D1 as MediDocs' application catalogue database.
- Recorded the historical reason supplied by the project owner for leaving Firestore: its free-tier read allowance was not considered sufficient for the expected MediDocs student-reading workload. This is the project's stated operational history; it does not imply Firestore has no free quota.
- Target capacity: at least 10 students should be able to use MediDocs and read study resources throughout a full day without exhausting the database's free read/write allowance.
- Initial preferred database candidate: Turso/libSQL. Its published Free plan currently lists 5 GB storage, 500 million rows read per month, and 10 million rows written per month. These allowances appear comfortably above the stated 10-student target, subject to validating real query patterns, account eligibility, regional latency, connection reliability, and any plan/overage conditions.
- Architecture principle: PDF/document bytes and thumbnails remain in R2/B2; the database stores catalogue metadata and operational records. Reading PDF pages or byte ranges from object storage must not trigger repeated database queries.
- No database migration, schema change, credential change, or production data movement has been performed in this decision-recording step. D1 remains the current database until a migration plan, compatibility audit, backup/export, staging test, and production cutover/rollback plan are approved and verified.
- Next: inventory all D1 query/write call sites and schemas, map required collections and indexes to Turso, benchmark representative catalogue/admin workloads, then prepare a staging-only migration and compare actual usage against the 10-student full-day target.
- Pricing reference checked 2026-12-31: https://turso.tech/pricing

## 2026-12-31 — Audit database dependencies before D1-to-Turso migration
- Confirmed D1 is used by two separate application paths: (1) the MediDocs catalogue mirror/read gateway (server/d1-client.js, server/routes/d1-resource-reads.js, cloudflare/d1-worker.js) and (2) the storage gateway's operational ledger (cloudflare/storage-gateway-worker.js). The latter tracks storage accounts, buckets, capacity reservations/usage, objects, immutable versions, inventory/reconciliation, and document-access/free-view records.
- Confirmed the storage gateway also reads firestore_documents and users/* records from its D1 binding to enforce document availability, subscription eligibility, banned-account checks and free-view limits. This dependency must be redesigned carefully; moving only catalogue reads would leave D1 active and could break authorization/storage delivery.
- Confirmed Firebase/Firestore remains in use for Firebase Authentication and other application records including users, payments and admin audit logs. This migration is scoped to replacing D1-backed catalogue/storage-ledger persistence; it does not silently remove Firebase Authentication or migrate identity/payment records.
- Confirmed R2 and B2 are object stores and remain the document/thumbnail byte stores. Their objects and provider credentials are not part of the database migration.
- Identified an official Cloudflare D1 SQL export endpoint/CLI path. This may allow a controlled database export without relying on the exhausted D1 Studio row-query path; export temporarily makes the D1 database unavailable while the export is in progress, so it must be scheduled and polled carefully. References: https://developers.cloudflare.com/d1/best-practices/import-export-data/ and https://developers.cloudflare.com/api/d1/methods/export/.
- Turso's current published Free plan lists 5 GB storage, 500 million rows read/month, 10 million rows written/month and 3 GB monthly syncs. Extra usage may be billable if overages are enabled; keep overages disabled and configure usage monitoring. Reference: https://turso.tech/pricing.
- No code, database, storage object, credential, or production configuration was changed during this audit. D1 remains authoritative for current catalogue/storage-ledger data until export, migration, verification and cutover are complete.
- Next: provision a Turso database and scoped auth token; implement a compatibility/data-access layer for both Worker and Node application paths; export and preserve the existing D1 dataset; import into Turso; validate row counts, key constraints, storage accounting, access-control transactions and document delivery in staging; then cut over with rollback capability.


## 2026-12-31 — Full D1 retirement audit started
- User approved the full-removal path: move all D1-backed application persistence to Turso and eliminate production D1 queries; retain Cloudflare R2 and Backblaze B2 object storage.
- Audited the current repository. D1 is used by the Node/Express resource catalogue gateway, the Cloudflare storage gateway's object/version/capacity/accounting ledger, and the storage gateway's mirrored Firestore document/user entitlement checks.
- Identified Node server D1 dependencies in `server/d1-client.js`, `server/routes/d1-resource-reads.js`, and `server.js`: catalogue reads, admin deletion synchronization, managed document metadata fallback, and thumbnail catalogue synchronization.
- Identified the legacy `cloudflare/d1-worker.js` API and the large `cloudflare/storage-gateway-worker.js` D1 surface. The latter relies on D1-style prepared statements and atomic `batch()` operations for storage reservations, object version lifecycle, reconciliation, and free-view accounting. A replacement must preserve transaction semantics; a superficial SQL URL substitution is unsafe.
- Confirmed the storage gateway currently reads `firestore_documents` rows for document status, user ban status, subscription state, and free-view counters. These checks must be re-homed or safely delegated before D1 can be detached.
- Confirmed `package.json` does not yet include a Turso/libSQL client. No Turso database URL/token is configured in the repository, and no Turso database has yet been provisioned in this session.
- No D1 query was issued during this audit, to avoid further consumption of the exhausted quota. No production Worker, Render environment, D1 database, R2 object, or B2 object was modified.
- Next: provision/identify the Turso database and configure its auth token securely; implement a transaction-safe Turso persistence layer and schema; export/import the D1 dataset without deleting the source; verify catalogue, storage-ledger, entitlement, upload/replacement, thumbnail, and delivery flows in staging; then remove D1 bindings and deploy only after passing the acceptance checks.


## 2026-12-31 — Verify Cloudflare Turso secret

- Checked the Cloudflare Worker secret inventory for `medidocs-storage-gateway`.
- The secret inventory currently does **not** contain `TURSO_AUTH_TOKEN`; the existing B2 and MediDocs secrets are present.
- No secret values were read, changed, or exposed. No Worker deployment, D1 query, or database migration was performed.
- Next action: add `TURSO_AUTH_TOKEN` as a Worker **Secret** (not a plain-text variable) and verify its name appears in the secret inventory before proceeding.


## 2026-12-31 — Cloudflare Turso secret confirmed

- Re-checked the secret inventory for Worker `medidocs-storage-gateway`.
- Confirmed `TURSO_AUTH_TOKEN` is present as `secret_text`.
- Secret value was not read or exposed. Existing D1 binding remains intact for rollback.
- No production Worker deployment or D1 data operation was performed.
- Next: inspect repository and schema for the transaction-safe Turso adapter and migration/import path before changing production traffic.


## 2026-12-31 — Turso migration implementation reconnaissance

- Reconfirmed the Cloudflare Worker has `TURSO_AUTH_TOKEN` configured as a secret; no secret values were read.
- Reviewed the production storage Worker and identified its critical D1 compatibility requirements: `.prepare().bind().first()/all()/run()`, ordered atomic `.batch()` calls, SQLite `changes()` dependencies between statements, `RETURNING`, JSON1 expressions, and reservation/ledger state transitions.
- Confirmed the Worker also stores and checks `firestore_documents` records for document availability, user bans, subscription eligibility, and free-view accounting. Those records must be migrated to Turso as a consistent snapshot and remain transactionally coupled to the free-view ledger.
- Confirmed the Node catalogue reader currently calls a separate D1 HTTP gateway, while the storage Worker has its own direct D1 binding. A complete cutover must replace both paths, not just the Worker binding.
- Repository search found no checked-in authoritative CREATE TABLE migration/schema for the storage ledger. The current Worker creates only the allocator table dynamically; therefore, a safe Turso schema must be recovered from the actual D1 database export rather than guessed from query call sites.
- Turso's official SQL-over-HTTP protocol supports stateful streams/batons and ordered batches; Cloudflare's current Workers guidance documents `@libsql/client/web`. This provides a supported edge-compatible route, but the adapter must preserve D1's `changes()` semantics and atomicity.
- **No production D1 query, export, write, Worker deployment, or data migration was attempted.** The account's D1 free daily row-read quota had been exhausted earlier today; avoid reads until the reset window. Do not cut traffic over without the real D1 schema and a verified export.
- Next: after quota reset, obtain a D1 SQL export (preferably through the export API, not row-by-row reads), inspect every table/index/trigger, then create and test the Turso schema and transaction adapter. Keep D1 bindings and all storage providers unchanged until staging validation passes.


## 2026-12-31 — Schedule primary and backup Turso migration runs
- Confirmed the primary MediDocs D1-to-Turso migration task is active for 2027-01-01 at 03:00 Africa/Kampala.
- Created a separate backup/resume task for 2027-01-01 at 04:00 Africa/Kampala. It checks the 03:00 run outcome and resumes only from verified checkpoints, avoiding duplicate imports or writes.
- Paused the two unrelated active monitoring tasks (SMIS button-layout review and payment-engine weekly tracking) at the user's direction to free automation capacity. They can be re-enabled later if needed.
- Both migration tasks retain the safety boundary: preserve D1 as rollback, keep R2/B2 and Firebase unchanged, and do not deploy unverified code, switch production traffic, or delete D1 without separate approval.


## 2026-12-31 — Reduce first-load delay when opening course semesters
- Traced the course-to-semesters loading path. The resource collection client could wait up to eight seconds for the D1 collection endpoint before attaching its Firebase fallback listener, while the semester view had a twelve-second loading timeout. On a cold visit this left too little time for the fallback's initial snapshot and made the semester screen appear stuck.
- Reduced the bounded D1 collection request timeout to 3.5 seconds so an unavailable/slow D1 request reaches the existing Firebase fallback sooner. Reduced the semester view's maximum loader window to 10 seconds so the user receives a retryable error state rather than an extended spinner if neither source responds.
- Kept D1 as the preferred catalogue source, preserved Firebase fallback behavior and the per-course semester cache, and made no database, storage, authentication, or migration changes.
- Automated build/runtime verification is pending the repository CI and deployment. A real first-visit browser test is still required to confirm semester population against production data.


## 2026-12-31 — Remove Firebase fallback from the study catalogue hierarchy
- Removed Firestore snapshot fallback from the course, semester, course-unit and document hierarchy subscriptions. These views now read only from the authoritative catalogue API and surface request failures instead of silently switching databases.
- Removed the browser's stale semester-cache preload so a first visit cannot display stale or cross-source semester data while the authoritative request is pending.
- Changed the backend catalogue endpoints to return explicit empty results for empty collections and explicit 503/502 errors for missing configuration or failed reads. They no longer call Express `next()` to fall through to legacy Firestore handlers.
- Firebase Authentication and unrelated user, subscription, payment and admin records are unchanged. This change is limited to study catalogue data access.
- Automated tests/build and production verification are pending.


- Follow-up hardening: converted the one-shot `fetchCourses`, `fetchSemesters`, `fetchCourseUnits`, and `fetchDocuments` helpers to use the same authoritative catalogue API, eliminating their direct Firestore reads and stale Firestore collection-cache fallback as well. Firebase remains in place for authentication and non-catalogue application records only.

- CI initially exposed a missing `app.locals` object in the route-test mocks; corrected both mocks. The latest CI run and Render deployment are being rechecked before marking this change verified.


## 2026-12-31 — Add Google sign-up to the registration modal
- Added Firebase Google popup authentication through the existing Firebase Auth project, without introducing a second identity provider or changing existing email/password registration.
- New Google users receive the same baseline Firestore user profile fields as email signups (free subscription, inactive status, non-admin role, and unbanned default); existing Google-authenticated users have their last-login timestamp refreshed without overwriting their profile or subscription data.
- Added a dedicated “Sign up with Google” button using the official four-colour Google G mark as an inline vector asset, with loading, cancellation, and error handling.
- Firebase Console configuration is still required: enable Google under Authentication → Sign-in method and confirm the deployed website domains are listed under Authorized domains. OAuth popup behavior and the deployed registration flow require runtime verification.


## 2026-12-31 — Add Google sign-in to the login modal
- Added the same Firebase Google popup authentication flow to the login dialog, labelled “Continue with Google” and using the official multicolour Google G mark.
- Exposed the existing Google authentication handler as a shared sign-in action so both registration and login use the same provider flow. Existing accounts retain their profile/subscription fields; first-time Google identities are provisioned with the standard free user profile.
- Added loading, cancellation and error feedback to the login action. Email/password login remains available.
- Production deployment and an end-to-end account popup test are pending.


## 2026-12-31 — Stabilize page navigation and eliminate route flashes
- Kept the starfield and homepage image-carousel background layers mounted together for the lifetime of the application. Route changes now switch their visibility without unmounting/recreating the active background, restarting its timer, or triggering a background cross-fade.
- Changed route scroll-to-top from smooth animated scrolling to immediate scrolling so the viewport does not sweep across the page while route content is changing.
- Made latest-document discovery non-blocking from the first render. It no longer briefly replaces the entire application with a full-screen loading screen; the route remains available while this secondary homepage resource query resolves.
- Preserved the existing route shell, course/semester state, and real-time catalogue subscriptions. No database, authentication, R2/B2, or storage behavior was changed.
- Automated CI/build and production deployment checks are pending. Verify navigation on both desktop and mobile after the latest deployment, especially Home ↔ Courses and Courses → Semesters → Course Units → Documents.


## 2026-12-31 — Fix course-to-semesters catalogue request fan-out
- Traced the repeated course-unit errors to the homepage hierarchy-statistics query: it enumerated every course, fetched every semester, then fetched every semester's course units concurrently merely to populate optional counters. This created a large request fan-out that competed with the selected course's semester request.
- Disabled that eager hierarchy traversal. Existing cached statistics may still be displayed, but optional semester/unit counters no longer trigger catalogue reads during normal navigation.
- Replaced the 3.5-second collection request abort with a 15-second bounded timeout. Added browser-memory caching and in-flight request deduplication per collection so route remounts reuse the same result and concurrent callers do not duplicate requests. A previously successful collection remains available during a temporary API failure.
- Added a bounded five-minute server-side cache and request coalescing for authoritative collection reads. If D1 temporarily fails, the server can return its last successful collection snapshot; it never falls back to Firestore.
- The supplied console output also confirms the current D1-backed catalogue endpoint is unavailable. These changes reduce duplicate reads and preserve warm snapshots, but a cold browser with no cached collection still requires the authoritative database endpoint to respond. Production deployment and a cold-session navigation test remain pending.

## 2026-12-31 — Preliminary codebase audit (read-only; no application changes)
- Reviewed the current `main` tree, server middleware and route patterns, Firebase Authentication context, Firestore security rules, catalogue read service, dependency manifest, CI workflow, and the latest CI/Render status. This is a static repository review; no live penetration test, production data query, secret-value read, or application-code change was performed.
- **High priority — study-group authorization is too permissive:** `firestore.rules` allows any existing group member to update a group as long as the new `memberIds` array retains all previous members. There is no field allowlist or owner-only rule for sensitive fields. A member can add arbitrary UIDs, alter ownership/metadata, and potentially satisfy the separate owner-based delete rule after changing `ownerId`. Restrict member updates to narrowly defined fields (or make ownership/membership changes server-mediated), validate member additions, and test rules in the Firebase Emulator before deployment.
- **Medium priority — public contact-submission writes are unbounded at the rules layer:** `contact_submissions` permits create for every request, authenticated or not, with no field/type/length validation. This may be intentional for a public contact form, but a client can bypass UI checks and submit directly. Add strict schema validation and a server-side abuse control (rate limiting and, where appropriate, CAPTCHA) while preserving legitimate public submissions.
- **High configuration risk — AI provider key uses a browser-exposed environment-variable prefix:** `.env.example` instructs operators to configure the Groq secret as `REACT_APP_OPENAI_API_KEY`, and `server.js` reads that name. Create React App reserves `REACT_APP_*` variables for values embedded into the browser build. The repository evidence proves the unsafe naming/configuration pattern, not that the current production key has actually leaked. Rename it to server-only `GROQ_API_KEY`, remove the old name from build environments, and rotate the key if it was ever included in a deployed client bundle.
- **Build pipeline blocker:** latest CI run `52964505402` for `80b4a0d` passed all 7 resource regression tests but failed the lint step because six warnings are promoted to errors by `--max-warnings 0` (unused imports/variables in `AdminDashboard.js` and `FirestoreService.js`, plus one unnecessary hook dependency). The production build step was skipped, so that commit has not passed the full CI gate. Render reports that commit's deployment as `live`; deployment status does not substitute for a successful CI build.
- **Medium reliability/performance — resource index has weaker outage handling than collection reads:** `server/routes/d1-resource-reads.js` retains a last-successful index in memory, but `getIndex` attempts a rebuild once the five-minute TTL expires and the `/api/resources/index` handler returns 502 on failure rather than serving the prior snapshot as stale. The collection endpoint already has stale-snapshot fallback. Align index behavior and add tests for expired-cache + upstream-failure cases.
- **Medium scalability — index construction performs broad scans:** the same route scans semesters, course units and documents in collection-group pages up to 20,000 rows per collection, alongside the course collection, to construct a flat index. This can create high upstream read volume and latency as the catalogue grows. Replace repeated full scans with indexed/paginated queries or a maintained projection after the database migration; measure actual row counts before changing limits.
- **Testing gap:** CI currently runs two Node test files and ESLint, but no Firestore security-rules emulator tests, storage-gateway integration tests, payment-flow tests, or browser-level route/upload/download tests are present in the workflow. Add focused automated coverage before making security-rule or storage lifecycle changes.
- **No application code, Firestore rules, credentials, database records, R2/B2 objects, or production configuration were changed as part of this audit.** Findings are static-review observations; confirm runtime configuration and reproduce rule behavior in an emulator before treating configuration exposure or exploitability as production-confirmed.
- Recommended order: (1) repair study-group authorization rules with emulator tests, (2) remove the `REACT_APP_*` secret naming hazard and verify/rotate the deployed AI key, (3) resolve the six lint warnings so CI can execute the production build, (4) add abuse controls for public contact submissions, and (5) harden the resource index stale-cache and query strategy.

## Scroll performance refinement — 2026-12-31
- Investigated the global scroll styles and decorative background animations after reports of continued scroll jank.
- Found the global stylesheet enabled smooth scrolling and continuously animated three large starfield box-shadow layers (including transform/twinkle animations) on a fixed viewport background. Footer ambient orbs also used continuous blur and transform animations.
- Updated `src/index.css` to retain native browser scrolling, stop the starfield's continuous compositing animations while preserving its static visual appearance, disable expensive footer-orb blur/animation, and remove unnecessary persistent compositing hints from long-list surfaces.
- Commit: `6e0d87d9b00b007ee95309138623fb36744836af`.
- Verification status: source change committed; production build/deployment and real-device scroll testing are still required. Do not mark the issue fully resolved until tested on mobile and desktop.


## 2027-01-01 — Production D1 export checkpoint for Turso migration
- Retrieved production D1 metadata without running broad row queries: 13 tables; reported file size 10,280,960 bytes; database version `production`; read replication disabled. The metadata response contains no daily row-read quota counter, so the reset itself cannot be confirmed from this endpoint.
- Started a full production export through Cloudflare's supported D1 REST export endpoint. The API completed successfully in D1-compatible SQL format and returned export bookmark `000000b2-00000000-00005152-c0d43ae7aff97437f2434ac9e16a4284` and filename `602c38c7-5b97-4891-9a16-d8b928cc538c-000000b2-00000000-00005152-c0d43ae7aff97437f2434ac9e16a4284.sql`.
- Blocker: the export's one-hour signed download URL could not be retrieved by the available runtime (browser access rejected the external signed-download host; container download could not verify the URL). The SQL file is therefore not locally available for checksum/schema/data validation. No Turso import was attempted. Obtain the dump through local Wrangler or another approved download path before continuing.
- Confirmed the code has two separate D1 paths: Node catalogue gateway HTTP client and direct D1 prepared statements/atomic batches in the storage Worker. The latter also performs storage-ledger transitions and Firestore-mirror-backed access/free-view checks. No generic adapter can be substituted until exact schema and transaction behavior are validated.
- Main commit at inspection: `b61eadc0c370af08de9718d15aa3173cef08266a`. Latest GitHub CI run `52969027585` failed at lint; resource projection tests passed, and production build was skipped. Existing lint errors must be fixed before full CI verification.
- No D1 rows were modified, no Turso data was written, no Worker or Render deployment was triggered by this migration run, and R2/B2/Firebase configuration and records remain unchanged. D1 remains the rollback source. Production cutover remains prohibited without separate approval.


## 2027-01-01 — Backup run: D1 export remains unavailable for import
- Inspected the completed 03:00 Kampala migration run (run ID `976c6e06-6650-832a-8db1-5d21a9a8ca36`). It successfully completed a full production D1 export request, but stopped before download verification, schema inspection or Turso import. The run result's export bookmark is `000000b2-00000000-00005152-c0d43ae7aff97437f2434ac9e16a4284`.
- Rechecked the export bookmark through Cloudflare's export endpoint. Cloudflare responded `Not currently exporting anything`; the prior export session is no longer available for polling, so it did not issue a refreshed signed download URL. The SQL dump is still not present in the repository/runtime and no checksum, SQL parse, table/row reconciliation or data-integrity validation can be claimed.
- Rechecked production D1 metadata: 13 tables, reported file size 10,280,960 bytes, database version `production`, region `WEUR`, read replication disabled. The metadata endpoint does not expose the daily row-read counter. No broad row reads or D1 writes were performed.
- Rechecked deployed Worker architecture: `medidocs-storage-gateway` remains on deployment `ca4572c5-77df-4b95-935b-f04bb9940b05` with 100% traffic on version `96f48de4-da6b-4929-94d5-c15604affacd`; it still has D1 binding `MEDIDOCS_STORAGE_DB` to production D1 and R2 binding `MEDIDOCS_R2`. No Turso traffic or Worker changes were made. Render service remains configured for repository `main`, auto-deploy enabled, and is not suspended; existing Render Turso environment-key presence was recorded in the prior checkpoint, but no connection test or secret value inspection was performed in this backup run.
- Checked the latest CI run for main commit `7979f1fe89ef88e12dcbd949f4415d33f42427b0` (run `53058812444`): all 7 resource projection regression tests passed; lint failed on six warnings (three unused declarations in `AdminDashboard.js`, one unnecessary `db` hook dependency, and two unused declarations in `FirestoreService.js`). Production build was skipped. No migration adapter or staging migration tests exist yet; the package manifest has no `@libsql/client` dependency.
- **Migration remains blocked at obtaining the completed D1 SQL dump.** No Turso import, schema creation, application/Worker adapter implementation, staging validation, production cutover, D1 binding removal, R2/B2 change or Firebase record change was performed. D1 remains the production rollback source.
- Next safe action: retrieve a fresh full SQL export using an authorized local Wrangler/Cloudflare environment that can download the signed export file; validate and checksum the dump before any Turso writes. Then clear the CI lint gate and proceed with schema-preserving, idempotent staging migration and transaction-semantics tests.


## 2027-01-02 — Complete production D1 export import into Turso; begin adapter migration
- Exported the complete production D1 database snapshot to a local SQLite database without issuing further D1 queries. The source SQLite file passed `PRAGMA integrity_check` and `PRAGMA foreign_key_check`.
- Imported all 13 application tables into Turso database `medidocs2`: 8,857 total rows, including 8,790 Firestore documents, 16 storage objects, and 12 object-version records. All 13 source/destination table row counts matched exactly.
- Created 21 indexes. Turso reported `PRAGMA integrity_check = ok` and zero foreign-key errors. The import completed successfully with source SHA-256 `0b336e2ef9192ebcb3d9af6b08ce5605f95964c07cf408145045028b212470a3`.
- D1 remains unchanged and is retained for rollback. No application or Worker traffic has been switched; R2 and Backblaze B2 remain unchanged.
- Created branch `migration/turso-adapters` for the application migration. Initial source audit confirms the storage Worker relies extensively on the D1 `.prepare().bind().first()/all()/run()` and `.batch()` interface, including conditional multi-statement ledger transitions and free-view accounting. The Node catalogue client currently calls a D1 HTTP gateway, and the repository does not yet declare `@libsql/client`.
- Next: design and test a Worker-compatible libSQL adapter that preserves D1 result shapes, batch atomicity, statement ordering, and `changes()` semantics; then migrate the Node catalogue client and add regression tests. No production deployment or D1 retirement is authorized at this stage.


## 2027-01-02 — Implement first Turso adapter layer on migration branch
- Created isolated branch `migration/turso-adapters`; production `main` is unchanged.
- Added `@libsql/client` as an application dependency and implemented `cloudflare/libsql-d1-adapter.mjs`, mapping the D1 prepared-statement subset used by the storage gateway to libSQL `execute()` and atomic `batch(..., "write")` calls. The adapter maps result rows and D1-style `meta.changes` / `meta.last_row_id` fields.
- Updated the storage gateway entrypoint to construct the Worker-compatible `@libsql/client/web` client from `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`, while retaining the existing R2, Backblaze B2, vault, and service-auth bindings in the request environment. The Worker has not been deployed; it reports Turso ledger readiness separately from the legacy D1 flag.
- Replaced the Node catalogue client's D1 HTTP gateway calls with direct Turso document list, collection-group query, get, upsert, and delete operations. Updated server readiness/fallback checks and catalogue source labels to Turso.
- Added adapter and Node client regression tests and included them in the CI test command. Test execution is pending CI; no production deployment or D1 retirement has occurred.
- Next: open a draft PR to run CI, resolve test/lint/build findings, audit all remaining D1 environment references and storage transaction semantics, then prepare a staging-only Worker deployment with Turso secrets while preserving all existing provider bindings.


## 2027-01-02 — Adapter PR regression gate and Worker bundle validation
- Opened draft PR #97 from `migration/turso-adapters` to `main`; it remains unmerged and production `main` is unchanged.
- CI run `53313814171` passed on the adapter branch: all 15 regression tests passed, ESLint passed after removing six pre-existing unused-code/dependency warnings, and the React production build completed successfully.
- Added a reproducible esbuild command to bundle `cloudflare/storage-gateway-worker.js` with the `@libsql/client/web` entrypoint and the local D1-compatibility adapter. CI now runs this bundle step after the React build; the latest bundle-validation run is pending.
- Improved Worker health reporting so `/health` verifies a live Turso `SELECT 1` rather than treating configured secrets alone as proof of connectivity. R2, Backblaze B2, vault, and service-auth bindings are still passed through unchanged in the code; no Worker has been deployed.
- Important cutover gates remain: verify the Firestore mirror freshness/ongoing synchronization used by the legacy `/v2/document-access` path, run real transaction/conditional-write tests against a disposable Turso database, and reconcile production changes made after the imported D1 snapshot before cutover. Keep D1 intact until these checks and an explicit cutover approval.


## 2027-01-02 — Add disposable Turso integration probe and audit Worker environments
- Added `scripts/turso-adapter-integration.js`, a guarded manual probe that refuses the known production `medidocs2` URL and tests the D1-compatible adapter against a disposable Turso database: ordered `changes()` semantics, atomic rollback after a constraint failure, and ten concurrent writes. It has not yet been run because a separate disposable Turso database is required.
- Added a CI syntax check for the integration probe. The previous full CI run `53313976954` passed regression tests, lint, React production build, and the esbuild bundle of the Cloudflare storage Worker. The latest CI run for the integration-probe syntax check is still running.
- Read-only Cloudflare settings audit found an existing `medidocs-storage-gateway-staging` Worker with its own staging R2 bucket and staging D1 binding, plus existing B2 and vault/service secrets. It does not yet have Turso bindings. The production Worker still has its production R2 and D1 bindings and an existing Turso auth-token secret; the Turso URL is not configured there. No secret values were read.
- Next: provision a separate disposable Turso staging database, add its URL and database token to the staging Worker without changing existing staging R2/B2/vault bindings, deploy the bundled branch code to staging only, then run the integration probe and endpoint tests. Do not point the staging Worker at the production `medidocs2` database.


## 2027-01-02 — Complete CI validation for the adapter branch
- CI run `53314127296` passed on commit `801dfb0120daedc9e1a127faecf69f6fb9dec72f`: all 15 regression tests passed, ESLint passed, the React production build passed, the Cloudflare storage Worker bundled successfully with esbuild, and the disposable Turso integration probe passed its syntax check.
- Draft PR #97 remains open and unmerged. No Render deployment, Cloudflare Worker deployment, production traffic cutover, D1 mutation, or R2/B2 change was performed.
- The next operational dependency is a disposable Turso staging database. Once provisioned, its URL and database token can be added directly to the staging Worker as a plain-text variable and secret respectively; do not paste the token into chat. Then deploy only to `medidocs-storage-gateway-staging` and run the integration probe before considering any production change.


## 2027-01-02 — Confirm staging Worker storage isolation constraints
- Read-only inspection of `medidocs-storage-gateway-staging` confirmed its R2 binding points to `medidocs-staging-files`, but its Backblaze settings point to the production bucket `medidocs-archive` at `s3.us-east-005.backblazeb2.com`.
- Therefore staging tests must not exercise B2 upload, overwrite, deletion, inventory, or reconciliation paths. Before any such tests, provision a separate staging B2 bucket/account or disable B2 allocation in the staging ledger and verify that it cannot select the production bucket. The existing staging R2 bucket can be used for isolated R2-only tests.
- No storage operation, Worker deployment, or secret change was performed during this audit.


## 2027-01-02 — Add a guarded shared-production-Turso staging mode
- Per the decision to reuse existing resources, added an explicit `MEDIDOCS_STAGING_READ_ONLY=true` guard to the migration-branch storage Worker. In this mode, only `GET /health` is allowed; every other request is rejected before creating the storage database adapter or reaching storage/document routes.
- The health route performs a live `SELECT 1` against the configured Turso database. This permits staging connectivity verification against the existing `medidocs2` database without allowing staging to write to its production ledger.
- This guard is opt-in and must be set on the staging Worker before deploying this branch there. The production Worker must not receive the staging-only flag. No Worker deployment or Cloudflare binding change has been performed yet.
- Remaining requirement: supply the existing Turso auth token to the staging Worker as a secret through the user's local Wrangler session; Cloudflare does not reveal the value of an existing production secret, so it cannot be copied programmatically. Keep the token out of chat and terminal output.


## 2027-01-02 — Stage Turso connectivity deployment preparation
- Confirmed the staging Worker now has the non-secret `TURSO_DATABASE_URL` variable and the `TURSO_AUTH_TOKEN` secret binding. Cloudflare exposed binding names only; the secret value was not read.
- Added a one-day GitHub Actions artifact for the esbuild-produced Worker bundle so the exact, CI-validated migration-branch output can be uploaded through Cloudflare's version API while preserving existing secret bindings.
- The current staging Worker still has production Backblaze B2 configuration. The migration branch's `MEDIDOCS_STAGING_READ_ONLY=true` guard must be enabled in the same version upload as the code; no storage routes or B2 operations may run in staging.
- CI for commit `edb57323149dc6b047fa2ac5a9f50aeabc0b5675` is running. No Worker deployment, production change, D1 query, Turso write, or R2/B2 operation has been performed in this step.


## 2027-01-02 — Deploy read-only Turso health probe to staging
- CI run `53316050686` passed all regression tests, ESLint, the React production build, and the esbuild Worker bundle. The resulting Worker artifact was downloaded from the CI run.
- Uploaded staging Worker version `be45b8bd-4c70-4405-a5dc-fc3371c3f20b` and deployed it at 100% to `medidocs-storage-gateway-staging` via deployment `84517ce6-de0a-4d39-8845-c4cba4d8f442`.
- The deployed script is intentionally health-only: it accepts only `GET /health`, performs a read-only Turso HTTP pipeline containing `SELECT 1 AS ok`, and rejects every other request. `MEDIDOCS_STAGING_READ_ONLY=true` is set in the same version.
- Cloudflare's post-deployment settings read confirms the Turso URL and secret binding names are present and that the existing staging R2, staging D1, B2, and service/vault secret bindings were preserved. No secret values were read. B2 routes are not present in the deployed health-only script.
- Production Worker, production D1, Turso data, R2 objects, and B2 objects were not changed. The deployment is staging-only. Runtime `/health` response still needs an external request to confirm successful Turso authentication/connectivity; do not describe the connection as healthy until that response is observed.


## 2027-01-02 — Confirm live staging Turso health
- User confirmed the deployed staging `/health` endpoint returned `tursoConnectionHealthy: true`.
- This confirms the staging Worker can authenticate to `medidocs2` and execute the read-only `SELECT 1` health probe.
- Staging remains health-only with `MEDIDOCS_STAGING_READ_ONLY=true`; application storage routes are not enabled. Production remains unchanged. No writes or D1 queries were performed.
- Next migration gate: validate the full application adapter and storage workflows in a genuinely isolated test environment before enabling any non-health staging route or considering production cutover.


## 2027-01-02 — Audit the next Turso cutover validation gate
- Re-read the migration-branch storage Worker, libSQL D1-compatibility adapter, adapter tests, Node document-client tests, CI workflow, and guarded integration probe.
- Confirmed the Worker checks `MEDIDOCS_STAGING_READ_ONLY=true` immediately after its read-only `GET /health` handler and before constructing the storage adapter or dispatching any application route. This is the required safety barrier for any full-Worker staging deployment against the shared production Turso database.
- Confirmed the current adapter tests use a mocked libSQL client and cover D1-shaped row/result mapping, prepared-statement binding, batch ordering, and the request for libSQL write-transaction mode. They do not prove real libSQL transaction rollback, `changes()` compatibility, or concurrent-write behaviour.
- The separate live integration probe does cover those semantics but requires a disposable Turso database and explicitly refuses the production `medidocs2` URL. It has not been run. No additional database will be created without user approval.
- Identified an isolation constraint: the staging Worker has production B2 configuration. Its current health-only script is safe; any future full-Worker deployment must retain the read-only guard, and must not invoke storage routes or B2 operations.
- No code, database, Worker, R2/B2 object, production service, or D1 resource was changed in this audit. Next: strengthen offline adapter contract tests and review the Node/Worker application database call sites before requesting approval for any deployment or cutover.


## 2027-01-02 — Trace Node application database call sites
- Confirmed `server/d1-client.js` now constructs the Node libSQL client exclusively from `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`; it reads/writes the imported `firestore_documents` catalogue mirror in Turso. The legacy filename is an adapter compatibility name, not a D1 network connection.
- Confirmed the resource collection/index endpoints use this Turso client and label their response source as `turso`. Document thumbnail metadata writes and catalogue mirror deletes also use the Turso client.
- Confirmed Firebase/Firestore still performs authentication, user profile/subscription/ban checks, the three-free-document-view transaction, admin audit logging, and canonical document deletion. Those responsibilities are outside the D1-to-Turso replacement and must remain intact unless separately redesigned and approved.
- Found legacy D1 naming in route/module names and comments, including a stale comment describing the catalogue as D1. These labels should be cleaned up only after behavioural validation; they do not themselves indicate a live D1 connection.
- No production endpoint, database, Worker, D1 resource, or object-storage provider was changed. No live database query was issued. Next: inspect all remaining D1 references and the migration PR's CI status, then close any functional gaps before cutover planning.


## 2027-01-02 — Verify Worker database routing and migration CI
- Enumerated the migration-branch storage Worker routes: health, admin document-object/inventory/version-deletion/reconciliation/registry/accounts, document access, public assets, document/object delivery, and usage. The Worker creates its database adapter from the Turso URL/token and has no direct D1 binding access in the source.
- Confirmed the staging read-only guard is positioned before all non-health route dispatch, so the shared-production-Turso staging mode cannot reach upload, versioning, access, accounting, registry, or reconciliation handlers.
- Re-read PR #97 after the progress commits: it remains open, draft, unmerged, and mergeable. CI for head `593b2a268d3c8835e1dd3f2b03f5c7093e5e4597` was still running at the time of inspection; no passing result is claimed for that head yet.
- No deployment, production traffic change, D1 query, Turso write, or R2/B2 operation was performed. The next gate remains offline contract-test strengthening and a passing CI run before any full Worker staging deployment.


## 2027-01-02 — Expand offline libSQL adapter contract tests
- Added offline tests for invalid adapter/SQL/batch inputs, missing and null first-row columns, absent write metadata, and rejected write-batch propagation.
- The batch rejection test verifies the adapter submits the complete ordered statement list exactly once using libSQL `write` mode and propagates transaction failure without returning partial results.
- These are mocked contract tests only. They validate adapter delegation and error handling; they do not prove the remote Turso service actually rolls back a failed transaction or handles concurrent writes. The guarded live integration probe remains unrun because no disposable database has been approved.
- No production database, staging application route, D1 resource, Worker deployment, or R2/B2 object was touched.


## 2027-01-02 — Execute expanded offline adapter test suite
- Recreated the migration branch's adapter implementation and expanded test cases in an isolated local temporary directory and ran them with Node's built-in test runner.
- Result: 8 tests passed, 0 failed. Coverage includes D1-shaped row/result conversion, write metadata, ordered batch delegation in libSQL `write` mode, invalid input rejection, null/missing first-row values, missing metadata defaults, and propagation of failed batch calls.
- This offline run does not contact Turso and cannot establish remote transaction rollback or concurrency guarantees. GitHub Actions for the corresponding branch head was observed running; its final result must be checked separately.
- No live database, production D1, staging storage route, Worker deployment, or R2/B2 object was touched.


## 2027-01-02 — Confirm CI and retrieve validated Worker artifact
- GitHub Actions run `53317347145` completed successfully for code/test commit `6d56294554f1859dfdfdeaf9a6bcc2477acdf8d3`; its `build-and-inspect` job succeeded. The subsequent branch-head commit `b46aca3696b11d3bac69f02cc58efdd6ba2c2a42` only appends this progress record and does not change application code or tests.
- Retrieved the CI artifact `medidocs-storage-worker` (50,986-byte ZIP; contains `medidocs-storage-gateway.js`, 257,351 bytes). The artifact is available locally for inspection.
- Reviewed the full Worker's health handler: it reports binding-presence booleans and executes only `SELECT 1 AS ok`; the staging read-only guard immediately follows it and blocks every other route before Turso adapter construction and storage route dispatch.
- Full Worker deployment was not attempted in this step. The current staging Worker remains the known-good health-only deployment; no code version, binding, production resource, database row, D1 resource, or object-storage object was changed.
- Next: inspect the retrieved bundle and verify its embedded guard and build identity, then determine whether it can be safely uploaded as a staging-only version while preserving existing bindings and keeping `MEDIDOCS_STAGING_READ_ONLY=true`.


## 2027-01-02 — Inspect the CI-built Worker bundle
- Extracted the CI artifact locally and ran `node --check` successfully against `medidocs-storage-gateway.js`.
- Verified the built bundle contains exactly one staging read-only guard, exactly one `SELECT 1 AS ok` health probe, and the expected non-health rejection message. Inspected the emitted code to confirm the guard executes immediately after the health handler and before Turso adapter construction.
- The artifact is syntactically valid and contains the safety guard. This is static validation only; the full Worker has not been deployed and no storage route has been exercised.
- Staging remains on the existing health-only Worker. Production remains unchanged; no D1 query, Turso write, R2 operation, or B2 operation was performed.


## 2027-01-02 — Recheck staging deployment gate and catalogue synchronization
- Re-inspected the active staging Worker through Cloudflare: version `be45b8bd-4c70-4405-a5dc-fc3371c3f20b` remains deployed at 100%. It is still the dedicated health-only script; `MEDIDOCS_STAGING_READ_ONLY=true`, Turso URL/token bindings, staging R2/D1 bindings, and existing B2/service/vault bindings are present. The B2 configuration still points to production bucket `medidocs-archive`.
- Confirmed the repository CI workflow only builds and uploads the Worker bundle; it has no deployment job. The validated artifact cannot be passed directly from the repository artifact store into the connected Cloudflare upload operation in this execution path. Therefore the full Worker was not deployed and the known-good health-only staging version was left unchanged.
- Reconfirmed the migration Worker constructs `MEDIDOCS_STORAGE_DB` as a compatibility adapter over the Turso libSQL client, after the staging read-only guard. Its storage handlers use that adapter; the legacy D1 binding is not used by the migration Worker code. The Node catalogue client also uses only `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`.
- Found a cutover-critical catalogue consistency question: the Turso collection/index endpoints read only `firestore_documents`; the reviewed Node call sites explicitly mirror admin document deletion and thumbnail metadata updates, but no general Firestore-to-Turso synchronization mechanism was found in the reviewed paths. New/edited canonical Firestore document changes may therefore be absent or incomplete in the Turso catalogue mirror. This must be resolved and tested before any application cutover.
- The Worker still contains a `/v2/document-access` route that checks mirrored user/profile/subscription/free-view data in Turso. The Express document-content route separately enforces Firebase authentication, subscription/ban checks, and free-view accounting. Confirm that no active application caller relies on the Worker-side duplicate authorization route before cutover.
- PR #97 remains draft, open, and unmerged. CI run `53317624854` for current head `b99852adf454b57c45506eba5234c55c76cc8132` completed successfully. This confirms CI only; it does not validate remote Turso transaction rollback or end-to-end application behaviour.
- No Worker deployment, production service change, D1 query/mutation, Turso write, R2 operation, or B2 operation was performed. Production remains unchanged.
- Next: trace every canonical Firestore create/update/delete path and its corresponding catalogue mirror synchronization, then add offline tests for those synchronization contracts. Do not cut over or enable storage routes until mirror consistency and access-control ownership are demonstrated.


## 2027-01-02 — Confirm canonical Firestore writes are not fully mirrored
- Traced the Admin Dashboard's canonical Firestore mutations against the migration-branch Turso catalogue client. Course, semester, and unit creation/update use Firestore `addDoc`/`updateDoc`; document creation uses `setDoc`; document edit and latest-version changes use Firestore `updateDoc`. These paths do not call the Turso mirror client.
- The reviewed explicit mirror writes are limited to thumbnail metadata upsert and the server-side document deletion route. Nested course/semester/unit deletion and several document metadata updates also mutate Firestore directly without an equivalent Turso mirror operation in the inspected Admin Dashboard paths.
- The Turso resource collection/index endpoints read only `firestore_documents` and intentionally do not fall back to Firestore. Therefore newly created or edited catalogue records can be missing/stale in Turso even while canonical Firestore writes succeed. This is a confirmed functional consistency gap, not just legacy naming.
- Do not cut over catalogue reads to Turso until all canonical create/update/delete flows have reliable mirror synchronization, including nested deletion and retry/error handling. Preserve Firebase as the canonical auth/profile/subscription/payment system; this finding concerns only resource catalogue mirroring.
- No application code or live data was changed in this audit. Next: design and implement a single authenticated, idempotent Firestore-to-Turso mirror synchronization contract, wire every Admin Dashboard mutation to it, and add tests for create/update/delete, nested deletes, and partial-failure recovery before staging route enablement.


## 2027-01-02 — Implement Firestore-to-Turso catalogue synchronization
- Added `server/routes/resource-catalogue-sync.js` with an authenticated admin endpoint. The browser supplies only a validated MediDocs resource path and operation; the backend reads canonical Firestore data itself before writing the Turso mirror.
- Added strict resource hierarchy path validation for course, semester, unit, and document records. Unsupported paths and operations are rejected before database access.
- Added recursive Firestore value serialization for timestamps and complete-record Turso upserts. Full replacement prevents removed Firestore fields from lingering in `firestore_documents`.
- Added retry handling for transient Turso writes and path-boundary-aware subtree deletion. Deletion matches only the exact path and slash-delimited descendants, not similarly prefixed sibling IDs.
- Added bounded batched Turso upserts using atomic libSQL write batches. Added unit tests for full replacement, batch semantics, subtree deletion, canonical Firestore reads, timestamp serialization, path validation, and retry behaviour.
- Wired Admin Dashboard course/semester/unit/document creation and updates, document replacement, latest-version changes, and semester/unit deletion to the synchronization endpoint. Course and document deletion paths now retry Turso cleanup after Firestore deletion when the initial cleanup fails.
- Wired server-side placeholder seeding, recursive course deletion, thumbnail metadata writes, and scheduled featured-document rotation to the same mirror service. Thumbnail metadata is now written to canonical Firestore first, then the full canonical document is mirrored to Turso.
- Updated CI to run the new synchronization contract tests. CI run `53318998214` passed, including regression tests, ESLint, React production build, and Worker bundle build. This run was triggered by workflow commit `68c3467a78a113dfb31f6ff9e174f47d27650830`; subsequent retry-hardening commit `8f1ef3a37b80f80bca314a3836a099c49c806930` still requires a fresh CI run.
- No production deploy, staging Worker change, D1 query/mutation, Turso write, R2 operation, or B2 operation was performed. PR #97 remains draft and unmerged.
- Next: verify CI against the latest commit, then review any remaining Firestore resource mutation paths and add a recoverable reconciliation mechanism for any failed mirror synchronization before enabling catalogue reads in production.


## 2027-01-02 — Synchronization recovery and validation hardening
- Added a dedicated rate limit to the privileged catalogue mirror endpoint; it does not rely on the later Express global limiter because route registration precedes that middleware.
- Broadened safe Firestore document-ID validation to allow legitimate punctuation/Unicode while rejecting empty segments, dot traversal, backslashes, and control characters.
- Added three bounded retries for transient Turso writes and subtree deletion.
- Corrected the document-delete failure response to explicitly report `mirrorSyncRequired`, allowing the Admin Dashboard to retry the Turso subtree cleanup after Firestore has already committed the deletion.
- Added regression cases for punctuation-bearing IDs and backslash rejection.
- The previous CI run `53319173756` completed successfully for code commit `8f1ef3a37b80f80bca314a3836a099c49c806930`: regression tests, ESLint, React production build, and Worker bundle build all passed. The additional rate-limit, validator, and deletion-recovery changes committed afterward require a fresh CI run.
- No live data or deployment actions were performed. Staging remains health-only and read-only; production remains unchanged.


## 2027-01-02 — Fix CI-discovered resource path validation issues
- CI run `53319422645` showed that the initial path-ID validator incorrectly rejected legitimate IDs. Replaced it with explicit length, dot-segment, backslash, and character-code checks.
- CI run `53319453609` confirmed all 27 regression tests passed but ESLint rejected the control-character regular expression under `no-control-regex`. Replaced the expression with a character-code predicate to retain the validation without suppressing lint.
- The fresh run for this validator correction is pending. No deployment or live database operation was performed.


## 2027-01-02 — Add durable catalogue synchronization recovery
- Added a Firestore-backed retry queue named `medidocs_catalogue_sync_queue`. It stores only the operation and canonical resource path plus bounded retry diagnostics; it does not duplicate catalogue content or change Firebase's role as the canonical source.
- Failed single-document upserts, bulk upserts, and subtree deletions now persist retry records after three immediate attempts. Queue persistence failures are separately logged and are not falsely reported as queued.
- Added a background retry worker that checks up to 50 pending operations per minute. Upserts re-read the current canonical Firestore document; if the document has since been deleted, the retry removes the Turso mirror path instead of resurrecting stale data.
- Successful syncs clear only matching operation types. Background processing checks that the queue record has not been replaced by a newer operation before deleting it.
- Routed document deletion through the same durable retry service. Backend course deletion and placeholder seeding now report whether a retry record was actually persisted.
- Added tests for durable queue creation after exhausted retries and background recovery of queued upserts. All work remains on the draft migration branch; no production/staging deployment or live database mutation was performed.
- Next: CI validation of the durable retry queue and final review of the Firestore mutation inventory before any staging application-route validation.


## 2027-01-02 — Queue-aware admin UX and final CI gate
- Changed authenticated mirror failures with a persisted retry record into an accepted/pending result for the Admin Dashboard, preventing users from repeating a Firestore create or delete that already committed.
- Course/document deletion and placeholder seeding now return an accepted/pending response when durable cleanup/synchronization is queued. The Admin Dashboard reports pending synchronization rather than presenting a committed Firestore operation as a failed create/delete.
- Thumbnail metadata synchronization now reports pending when queued; the dashboard distinguishes stored thumbnails awaiting Turso catalogue synchronization from fully published thumbnails.
- Added user-visible handling for queued sync results from single-record upsert/delete operations. If the retry queue cannot be persisted, the API still reports an actual failure rather than claiming automatic recovery.
- Updated remaining UI/backend labels and comments that still referred to D1 as the catalogue or storage ledger.
- CI run `53320221191` passed on commit `109c6c2862ac21cb3d4d4ae9894b30c5a04f5944`: 29 regression tests, ESLint, React production build, and Worker bundle build all passed. Subsequent queue-aware response and terminology edits require a fresh CI run.
- No production or staging deployment, D1 query/mutation, Turso write, R2 operation, or B2 operation was performed.


## 2027-01-02 — Fix queue-aware thumbnail response lint error
- CI found that the thumbnail endpoint's catch block referenced `documentPath` outside the scope where it was declared. Removed that unnecessary response field; the client already retains the document path.
- Regression tests passed in the affected runs; lint stopped the production build on this single scope error. The correction is committed and a fresh full CI run is required.


## 2027-01-02 — Serialize concurrent catalogue synchronization
- Added a process-wide catalogue synchronization lock around canonical Firestore reads, Turso writes, subtree deletes, and retry-queue processing. This prevents two overlapping updates in the same server process from allowing an older Firestore snapshot to overwrite a newer mirror state.
- Retry records are now persisted while holding the same lock as the failed operation, preventing a delayed failure from enqueueing a stale delete after a newer successful upsert.
- Successful canonical upserts clear stale queued upsert/delete operations for the same path. A queued subtree delete rechecks canonical Firestore state before deleting; if the path has been recreated, it mirrors the current document instead.
- Added a regression test that deliberately delays an older Turso write and verifies a newer update is applied afterward.
- Remaining limitation: the serialization lock is process-local. Cross-instance ordering still needs a distributed concurrency/version strategy before running multiple application instances against the same catalogue.


## 2027-01-02 — Fix lint warning in serialized retry worker
- The process-lock changes passed the regression suite, but ESLint flagged a loop closure mutating the outer retry counter. Moved the completion result outside the serialized callback so the loop counter is updated after the callback returns.
- A fresh full CI run is required for this lint correction.


## 2027-01-02 — Catalogue synchronization implementation validated
- Latest CI run `53321325786` passed on code commit `baf2e182876f3bf8c2edbfec4871eb8766e54942`.
- Regression suite: **30 passed, 0 failed**. ESLint passed with zero warnings. React production build passed. Cloudflare storage Worker bundle build and artifact verification passed.
- The migration branch now has authenticated Firestore-to-Turso synchronization for the reviewed Admin Dashboard and backend resource mutation paths, full-record upserts, batched writes, path-safe subtree deletes, three immediate retries, a durable Firestore retry queue, and a background retry worker.
- Concurrent writes/deletes are serialized within one application process. This does not yet provide distributed locking across multiple server instances; confirm the hosting topology or implement a distributed version/lock mechanism before multi-instance production operation.
- PR #97 remains open, draft, and unmerged. Staging remains on the health-only read-only Worker. No production deploy/cutover, D1 query/mutation, Turso write, R2 operation, or B2 operation was performed.
- Next gate: resolve cross-instance concurrency policy, then deploy the full Worker to staging with the read-only guard still enabled and validate application routes without storage writes. Only after that should production cutover be considered.


## 2027-01-02 — Confirm current Render deployment topology
- Inspected the existing Render MediDocs service configuration read-only. Production service `srv-d6stefia214c73c8co3g` deploys branch `main`, uses `node server.js`, has auto-deploy on commit, and currently has exactly **1 instance**.
- The process-local catalogue synchronization lock therefore matches the currently configured single-instance topology. If the service is scaled above one instance, implement distributed locking or version-conditional writes before doing so.
- Confirmed this migration branch has not been deployed to Render; the live service remains on `main`. No deployment was triggered.
- Latest CI run `53321325786` passed: 30 tests, zero failures, ESLint, production build, and Worker bundle/artifact checks all succeeded.


## 2027-01-02 — Recheck staging Worker deployment handoff
- Rechecked PR #97: it remains open, draft, and unmerged. The latest validated migration code remains separate from production branch `main`.
- Re-audited the PR diff for direct `env.D1`, `env.DB`, or `D1_DATABASE` runtime access. None was found in the changed migration code. The Worker's legacy `MEDIDOCS_STORAGE_DB` interface is constructed from the Turso libSQL client and is retained only as a compatibility adapter for existing storage handlers.
- Confirmed the repository workflow builds and uploads the Worker bundle as a CI artifact but does not deploy it. The connected Cloudflare upload path cannot directly consume the locally retrieved GitHub artifact bytes, and the available GitHub connection does not expose Actions secret values or provide a verified deployment credential path.
- Therefore did not attempt an improvised upload, add an unverified deployment workflow, alter Worker bindings, or change staging traffic. The active staging Worker remains the known-good health-only script with the read-only health probe; the full migration Worker is still not deployed.
- No D1 query or mutation, Turso write, production deployment, R2 operation, or B2 operation was performed. The production Render service remains on `main`; PR #97 remains draft.
- Deployment gate: provide/establish a secret-preserving deployment path for the existing staging Worker (for example, an authorized CI deployment using an already-configured Cloudflare API token and account ID). Keep `MEDIDOCS_STAGING_READ_ONLY=true` and preserve all current bindings. After deployment, verify `GET /health` and confirm non-health routes return 503 before considering any further staging validation.


## 2027-01-02 — Add a guarded manual staging Worker deployment path
- Re-read the active staging Worker settings through Cloudflare. Confirmed `MEDIDOCS_STAGING_READ_ONLY=true`, the existing Turso URL and token binding names, the existing staging D1 and R2 bindings, and the existing B2/service/vault secrets. The B2 bucket remains `medidocs-archive`; no secret values were read.
- Confirmed the currently deployed staging version remains the dedicated health-only script at 100% traffic. No Worker version was uploaded or deployed in this step.
- Added `.github/workflows/deploy-storage-worker-staging.yml` to the migration branch. It is manual-only and requires the exact `DEPLOY_READ_ONLY_STAGING` confirmation input. Before upload it checks the live staging read-only flag, expected Turso endpoint, required binding names/types, B2 bucket identity, and the built bundle's guard/rejection/health-probe markers.
- The workflow uses Cloudflare's Worker Versions API with `keep_bindings` derived from the active staging binding types, retains the active compatibility date/flags and selected Worker settings, then creates a 100% staging deployment. It never targets the production Worker.
- The workflow expects an existing GitHub Actions repository secret named `CLOUDFLARE_API_TOKEN`. The connected GitHub integration does not expose Actions secret metadata or values, so availability of that secret cannot be verified from this session. If absent, the workflow stops before any Cloudflare upload.
- The workflow is manual-only and will become dispatchable after its PR is merged to the default branch. PR #97 remains draft and unmerged; no merge or deployment was performed. No D1 query/mutation, Turso write, R2 operation, or B2 operation was performed.
- Next: verify the existing `CLOUDFLARE_API_TOKEN` repository secret is available in GitHub Actions, merge PR #97 only with explicit approval, then manually dispatch the staging workflow with `DEPLOY_READ_ONLY_STAGING`. Afterward verify `GET /health` and that all non-health paths return HTTP 503 before considering any storage-route test.


## 2027-01-02 — Fix production startup import for Turso catalogue synchronization
- The first Render deployment built successfully but the process exited during startup because `server.js` assigned the entire CommonJS export object from `resource-catalogue-sync.js` to a function variable.
- Corrected the import to destructure `registerResourceCatalogueSyncRoutes` from the module exports, preserving the complete server entrypoint. The corrected file was committed as `197801081aa5804e725f993257404d7a235c2469`.
- The initial corrective write was immediately restored from the preceding full `server.js` revision before any further deployment action; the final committed file is the full 188 KB entrypoint with only the import corrected.
- Production redeployment and runtime verification are pending. D1 remains available for rollback; no D1 query/mutation, Turso write, R2 operation, or B2 operation was performed during this repair.


## 2027-01-02 — Fix staging Worker workflow dependency installation
- Investigated staging deployment run `53324181936`; it failed during `npm ci` before the Worker build or Cloudflare deployment.
- Root cause: `package.json` had newer dependencies (`@libsql/client`, `pdfjs-dist`, `esbuild`) and related dependency-tree changes that were absent from the committed `package-lock.json`; npm rejected the lockfile as out of sync.
- Updated the staging-only workflow to run `npm install --no-audit --no-fund`, allowing npm to reconcile the manifest and lockfile in the ephemeral GitHub Actions runner before building. No application dependency declarations, committed lockfile, Worker bindings, database records, or storage objects were changed by this fix.
- The failed run did not upload or deploy a Worker. Retry staging validation from this branch after review; retain the read-only staging guard and leave D1 and R2/B2 unchanged.


## 2027-01-02 — Switch production storage gateway ledger binding from D1 to Turso
- Added the production Worker's `TURSO_DATABASE_URL` plain-text binding using the existing Turso database URL; retained the existing `TURSO_AUTH_TOKEN` secret without reading or changing its value.
- Removed the production Worker's `MEDIDOCS_STORAGE_DB` D1 resource binding. Re-read the live Worker settings after the update and confirmed there is no D1 binding; Turso URL/token, R2 bucket `medidocs-files`, Backblaze archive settings, storage authentication secret, and vault key bindings remain configured.
- Cloudflare confirmed the settings update and created a new 100%-traffic Worker version. The deployed Worker source already creates the legacy storage-ledger interface from `@libsql/client/web` using `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`; the interface is an adapter backed by Turso, not a D1 binding.
- The Worker architecture readback confirms the production Worker is still served on its workers.dev hostname and has the R2 resource binding; D1 resource discovery reports no D1 names.
- Live `/health` HTTP probe and authenticated storage-route smoke tests remain to be run. No object upload/delete or Turso data mutation was performed in this cutover step. Keep the old D1 database offline as a rollback copy; production Worker no longer has a D1 binding.


## 2027-01-02 — Remove D1 compatibility and make Turso the only SQL database
- Created branch `turso-only-database` for the full cleanup. Replaced the Worker storage-ledger binding name with `TURSO_DB`, instantiated only from `@libsql/client/web` using the required Turso URL and token, and removed the D1 health-status field.
- Replaced `cloudflare/libsql-d1-adapter.mjs` with `cloudflare/turso-storage-adapter.mjs`. The new query facade accepts only a Turso/libSQL client; there is no D1 client, resource binding, or fallback path in the Worker source.
- Renamed the application document client and catalogue read route to Turso-specific filenames, updated the server wiring and synchronization module to use `tursoClient`, and removed the old D1-named modules.
- Removed the staging Worker's D1 resource binding through Cloudflare and re-read settings: D1 binding count is zero. Preserved Turso credentials, R2, Backblaze, staging read-only guard, storage authentication and vault configuration.
- Updated the staging deployment workflow to reject any D1 binding and never retain D1 binding types.
- These code changes are on branch `turso-only-database`; production application and Worker deployments are not yet updated from this branch. Run CI/build, review the diff, merge, then verify production Worker health and authenticated storage operations against Turso. No Turso data mutation or object upload/delete was performed in this cleanup.


## 2027-01-02 — Enforce Turso-only document metadata reads
- Removed the Firestore document-metadata fallback from `GET /api/document/content`. The route now requires configured Turso credentials, reads document metadata from Turso, and returns an unavailable response when Turso cannot be reached or the document is absent. Firestore remains limited to authentication-linked user profiles, entitlements and the free-view transaction.
- Renamed the remaining document-read variables and logs to Turso terminology. Confirmed the changed runtime files contain no D1 adapter, D1 binding, D1 client, or D1-named module references.
- Corrected the staging workflow's D1-binding preflight block after static review. GitHub Actions validation is running for the PR revision; no production deployment has been triggered by this branch yet.


## 2027-01-02 — Align regression tests and CI with Turso-only modules
- The first CI run after removing the D1-named runtime modules failed because the test workflow and test files still imported the deleted D1 filenames and passed the old `d1Client` dependency key.
- Renamed the adapter, document-client and catalogue-read tests to Turso-specific filenames, updated test imports and synchronization fixtures to use `tursoClient`, and updated `.github/workflows/ci.yml` to execute the renamed tests.
- The previous CI failure was a stale-test wiring failure; a fresh run against the updated test suite is still required. No production deployment or database mutation was performed.


## 2027-01-02 — Fix Turso adapter test assertion
- The updated regression suite passed 22 of 23 tests; the only failure was a malformed JavaScript regex in the renamed adapter test because the slash in `Turso/libSQL` was not escaped.
- Escaped the slash in the assertion. Re-run the full CI workflow before merge; production remains on the existing deployment until all checks pass.


## 2027-01-02 — Align Turso input-validation test
- The next CI run passed 22 of 23 tests; the remaining failure was only an outdated assertion expecting the former D1 adapter's longer error wording. The Turso adapter correctly returns `SQL statement must be non-empty.`.
- Updated the assertion to match the Turso adapter's validation contract. A final CI rerun is required before merge.


## 2027-01-02 — Turso read optimization and runtime error repair
- Root cause of the administrator catalogue error: `AdminDashboard` calls `GET /api/admin/resources/index`, but the route in the prior cutover branch still performed a fresh Firestore hierarchy scan. The dashboard therefore was not reading the authoritative Turso catalogue.
- Registered the authenticated admin catalogue endpoint through the Turso read module, removed the old Firestore-backed admin/public resource index and resource-count endpoints, and switched SEO catalogue metadata and featured-rotation candidate reads to the shared Turso index. The admin response now includes documents, courses, semesters and units expected by the dashboard.
- Added indexed read paths on `firestore_documents`: `(collection_name, path)` and `(collection_name, parent_path, path)`. Collection-group and parent-collection reads now support keyset pagination using `path > ?` and avoid large `OFFSET` scans for the index build and cursor-based collection API. Added cursor/nextCursor support to `/api/resources/collection`.
- The Turso catalogue index is cached for 15 minutes, concurrent cold reads are coalesced, stale snapshots are served while refresh runs, and authenticated admin/browser responses receive short private cache headers. Resource count now uses a cached indexed Turso aggregate instead of a Firestore collection-group count. Catalogue mutations invalidate the index and count caches.
- The `StudyTimeTracker` session endpoint previously read the user profile on start and read the session document on every heartbeat. Removed those reads; start uses verified token claims, heartbeat/end use atomic merge writes, and heartbeat duration is supplied by the client. Session analytics failures are best-effort (HTTP 202 with `tracked:false`) and no longer surface as application-breaking console errors.
- Increased study-time persistence and session heartbeat cadence from 60 seconds to five minutes, reducing periodic activity writes by approximately 80% while preserving immediate flushes on blur, hidden-tab transitions and unmount. Daily streak reconciliation remains once per calendar day.
- Added/updated regression tests for keyset pagination, indexed count, admin Turso route, and cached count. CI, production build, authenticated live admin catalogue test and live Turso query-plan inspection are pending. No production deployment or database data mutation was performed in this work.


## 2027-01-02 — Final read-path hardening and CI correction
- CI caught an invalid escaped regular expression in the new Turso parent-path normalization. Replaced it with deterministic slash-segment normalization using `split('/').filter(Boolean).join('/')`; the fix is committed on the active PR branch.
- Added public and administrator read rate limits to the Turso catalogue routes (180 public requests/minute and 60 admin index requests/minute per client IP). Updated route tests to account for Express middleware registration.
- Public catalogue collection pages now return a cursor token and serve the previous cached page while a refresh is in progress; public routes use bounded browser cache headers, while the authenticated admin index remains private.
- Latest CI run is queued/in progress against the corrected branch. Do not merge or deploy until tests, lint, production build and Worker bundle checks pass.


## 2027-01-02 — Optimize Turso subtree deletion
- Replaced the subtree-delete predicate using `substr(path, ...)` with an exact-path match plus an indexed lexicographic range (`path >= prefix/` and `path < prefix0`). This keeps descendant selection on the primary path index instead of applying a function to every row.
- Added regression coverage for the range bounds. CI reruns are in progress for the latest branch head.


## 2027-01-02 — Turso read-path regression status
- Latest completed regression-test step on the read-optimization branch passed, and ESLint passed. The production build and Cloudflare Worker bundle steps were still running at the time of this note.
- Added UID/session ID fields to heartbeat and end writes so a session record remains identifiable even if the initial best-effort start write was skipped.
- No production deploy yet; continue only after the full production build and Worker bundle checks pass, then run authenticated live admin-catalogue and storage health smoke tests.


## 2027-01-02 — Turso read optimization CI passed
- The full GitHub Actions validation completed successfully on the current code: resource projection/Turso regression tests, ESLint, production React build, Cloudflare storage Worker bundle, and build artifact verification all passed.
- CodeQL and workflow analysis checks also passed. PR #106 is mergeable with a clean merge state.
- Remaining verification is post-merge deployment and live smoke testing: confirm Render starts with Turso, authenticate to `/api/admin/resources/index` and confirm `source: turso`, verify the session endpoint behavior, and inspect live Turso query plans/usage. No production deployment has yet been triggered from this PR.


## 2027-01-02 — Back off Firestore catalogue retry polling
- After the Turso read optimization deployed, Render startup was healthy, but production logs showed `RESOURCE_EXHAUSTED: Quota exceeded` from the Firestore-backed catalogue synchronization retry worker.
- Reduced the queue batch from 50 records to 10 and changed the worker from a 60-second fixed interval to a five-minute initial poll with exponential backoff up to one hour when Firebase returns quota-exhaustion errors. Successful processing resets the delay to five minutes.
- Added a regression assertion that the retry worker requests at most 10 queue records per pass. This is a Firestore quota mitigation; Turso remains the only SQL/document-catalogue read source.
- This follow-up is on branch `firestore-sync-backoff`; production has the Turso read optimization deployed, but the retry backoff change awaits CI and deployment.


## 2027-01-02 — Fix administrator dashboard loading state
- Browser inspection after the Turso deployment showed the administrator page still displayed its initial loading screen. The root cause was `const [loading] = useState(true)` with no setter and no completion transition in `loadData`.
- Added the loading-state setter and a `finally` completion transition around the authenticated Turso catalogue fetch. A failed request now also releases the blocking loading screen instead of leaving the dashboard permanently spinning.
- Included this UI repair in the Firestore retry-backoff follow-up PR; CI must pass before its deployment.


## 2027-01-02 — Complete dashboard loading transition
- Verified the admin loader's `finally { setLoading(false); }` block is present after the authenticated catalogue request, including failed requests. The React production build in the current PR will validate this change before deployment.


## 2027-01-02 — Move study activity analytics to Turso
- The production Firestore quota error also affected session analytics. Moved `/api/activity/session` and `/api/activity/document-progress` writes from Firestore to dedicated Turso tables, using upserts and atomic seconds accumulation. The existing five-minute client batching remains in place.
- Added indexed Turso activity tables for session start/last-seen reporting and per-document reading progress. Daily report activity queries now read those Turso tables with bounded date ranges and limits; user profiles, subscriptions and payments remain in Firebase/Firestore.
- Added tests for start/heartbeat/end upserts, document activity aggregation, and bounded report reads. No Firestore fallback is used for activity events.
- Changes are on branch `turso-activity-tracking`; CI and production deployment are pending.


## 2027-01-02 — Validate Turso activity SQL
- Checked the activity-table DDL and all three session upsert statements against SQLite. Corrected the heartbeat upsert's active-status SQL literal before CI; start, heartbeat, end and document activity statements now execute and accumulate 330 session seconds / 60 document seconds in the local SQL validation.


## 2027-01-02 — Align active-session reporting with batched heartbeat
- Adjusted the daily-report active-session window to seven minutes so a user remains marked active between the new five-minute Turso heartbeat writes. Abruptly closed tabs still become inactive after the grace window.


## 2027-01-02 — Cache daily administrator report
- Added a five-minute in-process cache for the authenticated daily report, including stale-cache service if Firebase count queries fail. This avoids repeating six Firestore aggregate queries and the recent-payment read on every report request while activity details come from Turso.


## 2027-01-02 — Production release verified
- PR #106 (Turso-only catalogue reads, indexes, keyset pagination, caching, rate limits and admin loading repair) and PR #107 (Firestore retry backoff) are merged to `main`.
- PR #108 (Turso-native session and document activity tables; daily report activity reads from Turso) is merged as `a4b662d8f784bfbc4a9bbe00014f06c47885dc71`.
- Render production service `medidocs` deployment `dep-dcskb9mk1f9s73cff2a0` is live. Runtime logs confirm Firebase Admin initialization and `Server running on port 10000`.
- Production and staging Cloudflare Worker settings were previously re-read with zero D1 bindings; Turso URL/token and R2/B2 bindings remain configured.
- Remaining live smoke check requires a fresh authenticated browser request after deployment to confirm the admin catalogue returns `source: turso` and the activity endpoints return `tracked: true`. No live query-plan measurement from Turso's own console has been captured yet; indexes and keyset SQL are present and regression tests pass.
