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

## 2026-12-29 — Icedrive Read Online fallback

- Confirmed the production frontend routes Icedrive public shares through the authenticated /api/document/content endpoint, which is absent from the deployed main backend. The existing download handler already falls back to opening the Icedrive share page if proxy delivery fails.
- Checked Icedrive's published help guidance and community response: public share links open an Icedrive share page; Icedrive does not provide a direct-download URL for public shares. No supported public API for resolving public share links into bytes was identified. Do not implement against undocumented internal API endpoints.
- Created feature branch fix/icedrive-read-online-fallback from main. Updated src/utils/documentActions.js so HTTPS Icedrive share links open directly in a new tab from Read Online, with an explicit popup-blocked error. Other cloud-provider documents continue through the MediDocs reader flow.
- Added src/utils/documentActions.test.js covering Icedrive host validation, direct share-page opening, popup blocking, and unchanged non-Icedrive reader behavior.
- This is a compatibility fallback, not a direct embedded-reader or byte-stream solution. Download remains dependent on Icedrive's own share page and its Download control; this does not bypass MediDocs entitlement checks on the provider share itself.
- No production branch, Render deployment, D1 record, source file URL, Icedrive object, or storage configuration was changed. Automated tests have not yet been run in this environment.
- Next: run CI on this feature branch, inspect the results, then merge/deploy only after approval. A true authenticated in-app Icedrive byte-stream requires an officially supported Icedrive API or migration of the document to a supported MediDocs storage provider.
