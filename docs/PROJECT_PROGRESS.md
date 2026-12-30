# MediDocs Project Progress Log

> Living handover record. Update this file after every substantive implementation, investigation, migration, deployment, or configuration session. Keep it current so work can resume across ChatGPT conversations and developer sessions.

## 2026-12-28 — Storage gateway accounting hardening

### Current workstream
Storage gateway using Cloudflare R2 + Backblaze B2, with Cloudflare D1 as the storage metadata and capacity ledger.

### Confirmed production configuration (read-only inspection)
- Cloudflare Worker: `medidocs-storage-gateway`.
- R2 bucket binding: `MEDIDOCS_R2` → `medidocs-files`.
- Backblaze B2 bucket: `medidocs-archive`.
- Backblaze S3 endpoint: `https://s3.us-east-005.backblazeb2.com`.
- D1 binding: `MEDIDOCS_STORAGE_DB` → production database `medidocs-production`.
- Worker secrets are configured for B2 credentials, service authentication, and the credential vault. Secret values must never be copied into this repository or logs.
- The deployed Worker source has a legacy `/v1/object` path and a newer multi-account `/v2/object` path. Do not assume the multi-account path is deployed merely because it exists in a feature branch.
- Runtime upload/read verification has not yet been completed.

### Repository work and commits
Storage hardening is being developed on `feature/storage-hardening`, in the existing draft PR #87. It is stacked on PR #86 (multi-account storage ledger), which in turn builds on PR #85 (Backblaze B2 integration).

- `512adbd648fc75c744770258f414dba445988af9` — initial overwrite-accounting and pending-state changes.
- `1fc567f8cbd430e00fcf179b5c426b1b07ad66e9` — metadata and capacity finalization moved into a D1 batch.
- `dc6eab1e70d165c4f1785a39c76d82e433ad52cf` — fixed the ESLint warning blocking CI.
- `d0e25c042c63bb0a8eea5eb80dd87603a2120c9d` — made object event logging atomic with object metadata and capacity finalization.

### Fixes made in the feature branch
- Calculate capacity delta against the existing object's recorded size, rather than charging the full replacement size on every overwrite.
- Release capacity when a replacement is smaller.
- Mark an object as pending during an update so concurrent writes to the same key do not silently race.
- Finalize the object metadata and bucket usage/reservation adjustment in one D1 batch.
- If the storage provider accepts the upload but D1 finalization fails, keep the object pending and report that reconciliation is required; do not falsely advertise it as ready.
- Preserve the existing upload size limit of 25 MiB.

### Verification status
- GitHub Actions checks were started for commit `1fc567f8cbd430e00fcf179b5c426b1b07ad66e9`.
- At the last inspection, the storage feature check and general CI were still running; no passing result has been confirmed.
- PR #87 is open and marked draft. It is not merged.
- No production Worker deployment or production D1 mutation was performed as part of this work.

### Outstanding risks and next steps
1. Wait for both GitHub Actions workflows to finish; inspect and fix any failures.
2. Review the full stacked PR chain (#85 → #86 → #87), including schema migration ordering and compatibility with the deployed Worker.
3. Add/verify tests for first upload, same-size overwrite, larger overwrite, smaller overwrite, concurrent same-key writes, failed provider upload, and provider-success/D1-failure reconciliation.
4. Review deletion behavior. A safe delete endpoint must remove the provider object and decrement the correct bucket's usage and object ledger consistently; do not add a destructive endpoint without tests and authorization review.
5. Reconcile existing object inventory and usage before enabling multi-account routing. Do not assume current usage counters represent all objects already in R2 or B2.
6. Verify authenticated health, upload, read, overwrite, and usage endpoints against a non-production test object before any production rollout.
7. Deploy only after explicit user approval. Do not apply D1 migrations or change production Worker configuration without explicit approval.

## 2026-12-28 — CI repair and storage-ledger audit follow-up

### Changes committed
- `dc6eab1e70d165c4f1785a39c76d82e433ad52cf` — removed an unnecessary regex escape in `server.js` that caused the repository-wide ESLint job to fail with `--max-warnings 0`.
- `d0e25c042c63bb0a8eea5eb80dd87603a2120c9d` — moved the `medidocs_storage_events` insert into the same D1 batch as object metadata finalization and bucket usage adjustment. This prevents a ready object and updated capacity ledger from being committed while silently losing its corresponding audit event.

### Code review clarification
- Re-reviewed the current `dynamicObject` upload loop. The pending object row is created separately for each candidate bucket and is removed/restored before the next candidate is attempted. The earlier suspected stale-first-bucket retry defect is not present in the current branch implementation.
- Existing-object overwrites are pinned to their recorded bucket through `existing.bucket_id`; the allocator does not silently move an existing object between buckets.
- Remaining concern: a transport-level exception during a provider PUT can be ambiguous (the provider may have accepted the object even if the Worker did not receive confirmation). Current fallback cleanup may therefore leave an untracked provider-side object in rare network-failure cases. Treat this as a pre-merge reliability issue; design explicit reconciliation before production rollout.
- Pending objects are not yet exposed through a dedicated reconciliation API, and functional storage tests for upload/overwrite/fallback/concurrency are still missing.

### Verification
- Previous CI run `52322990496` failed only because ESLint reported one unnecessary escape in `server.js`; the source correction is committed.
- New CI run `52324791743` (general CI) — **PASS**: dependency installation, ESLint with zero warnings, production build, and build-output verification.
- New storage workflow run `52324791961` — **PASS**: dependency installation, server.js syntax, Worker syntax, and production build.
- Push-triggered storage workflow run `52324790320` was also started; the pull-request storage run above is the confirmed passing validation.
- PR #87 remains open, draft, unmerged. Latest head at this checkpoint: `d0e25c042c63bb0a8eea5eb80dd87603a2120c9d`.
- No production Worker deployment, D1 migration, production data change, or Render deployment was performed.

### Next actions
1. Confirm final status of CI runs `52324791743` and `52324791961`; fix any build failures.
2. Design a safe reconciliation path for ambiguous provider PUT outcomes and pending rows before merge.
3. Add functional tests for new upload, same/larger/smaller overwrite, provider fallback, concurrent same-key writes, provider rejection, and provider-success/D1-finalization failure.
4. Continue compatibility review across PRs #85, #86 and #87; keep all three drafts until validation is complete.
5. Keep production unchanged pending explicit approval.

## 2026-12-28 — Live Cloudflare CDN configuration audit

### Live configuration inspected (read-only)
- Account: existing Cloudflare account used by MediDocs.
- Worker `medidocs-storage-gateway` exists and has its `workers.dev` subdomain enabled.
- Worker bindings include the existing R2 bucket `medidocs-files`, D1 database, and Backblaze B2 credentials/configuration.
- R2 bucket `medidocs-files` has **no custom domains attached** (`domains/custom` returned an empty list).
- R2 managed `r2.dev` domain is **disabled**.
- Worker script settings show no custom domain or route binding in the returned settings.
- Cloudflare account zone listing returned no zones, so no custom hostname/zone was available to configure or inspect.
- Current Worker source sends `Cache-Control: private, no-store` on R2 object responses. This intentionally prevents shared CDN caching and is suitable for private documents, but it is not a public asset CDN cache policy.
- Therefore, the storage Worker is deployed at the Cloudflare edge, but MediDocs' custom-domain CDN delivery and cache behavior are **not wired up**.

### Safety and next steps
1. Keep private medical/study documents behind authenticated Worker delivery; do not make the entire R2 bucket public just to enable CDN.
2. Decide on a hostname under a domain controlled by MediDocs (e.g. a dedicated files subdomain) and add/verify that domain in Cloudflare DNS before attaching it to R2 or routing a Worker.
3. Separate public assets from private documents. Only public, immutable assets should receive shared edge caching; private document routes must remain authenticated and use private/no-store or an explicitly designed private cache strategy.
4. For a private-document CDN, design authenticated edge caching with user authorization before cache lookup, tenant/user-safe cache keys, short TTLs, and purge/invalidation. Do not cache private objects publicly.
5. After hostname ownership and architecture are confirmed, configure the custom domain/Worker route, cache rules, TLS, and test headers/cache status end-to-end.
6. No DNS records, custom domains, R2 public access, cache rules, Worker routes, production secrets, or production data were changed during this audit.

## Firestore → D1 application migration (separate workstream)

- Target architecture: Cloudflare D1 replaces Firestore; Firebase Authentication is retained.
- Production D1 database: `medidocs-production`.
- Migration script: `scripts/migrate-firestore-to-d1.js`.
- Migration is paused because the Firebase/Firestore free daily read quota was exceeded on 2026-12-28.
- Last verified checkpoint: 8,152 copied documents; `completed=false`; 1,396 collection paths visited; 127 collection paths remain queued. The checkpoint record is stored in `firestore_documents` at `medidocs_migration_state/firestore-full-export-v1`.
- Resume from the existing checkpoint after the quota resets. Do not reset or delete the checkpoint, do not delete Firestore data, and do not claim migration completion until a full verification succeeds.
- Firebase service-account JSON is local-only and excluded from Git. Never commit or disclose it.
- Render production was previously observed serving `main`, not the migration branch. Do not deploy the migration branch without approval.

## Operating rules for future work

- **Always update this progress log in the repository after substantive work.** Include date, changed files/commits, current branch/PR, checks, production impact, and exact next steps.
- Start each session by reading this file and checking the current GitHub branch/PR state before making changes.
- Prefer connected GitHub, Cloudflare, and Render inspection over asking the user to run local diagnostic commands.
- Preserve unrelated local changes, especially `package-lock.json`; never overwrite them casually.
- Never commit secrets, service-account files, API keys, or credential values.
- Do not deploy, apply production migrations, alter production secrets, or delete production data without explicit approval.
- Keep Firestore intact until the D1 migration is fully verified and the user explicitly approves cutover.


## 2026-12-28 — Live CDN wiring re-check

### Cloudflare state re-verified directly
- Worker `medidocs-storage-gateway` is deployed and its `workers.dev` subdomain is enabled.
- Account Worker custom-domain listing is empty: no custom hostname is attached to the storage Worker.
- Cloudflare account zone listing is empty: there is currently no domain zone in this Cloudflare account to use for a MediDocs CDN hostname.
- R2 bucket `medidocs-files` has no custom domains attached.
- R2 managed `r2.dev` domain remains disabled.
- Worker source still returns `Cache-Control: private, no-store` for private document reads. JSON responses are also `no-store`. No shared Cache API logic was found in the deployed Worker source.
- Public Backblaze object responses may emit `public, max-age=3600`, but that response header alone does not establish a working custom-domain CDN path or prove cache hits.
- Worker script settings confirm R2, D1 and B2 bindings remain configured. No secrets or values were read.

### Conclusion
- **CDN status: partially edge-hosted, not fully wired.** The Worker executes on Cloudflare's edge via `workers.dev`, but there is no MediDocs custom CDN hostname, no R2 custom domain, no zone/cache-rule configuration, and no verified cache-hit path.
- Private medical/study documents must remain authenticated and non-shared-cacheable. Public static assets should use a separate public delivery path with immutable URLs and explicit cache policy.

### Blocker and next implementation step
- A domain controlled by MediDocs must be added to this Cloudflare account (or an existing domain zone must be identified and authorized) before a custom CDN hostname can be attached.
- Once the hostname is available: create a dedicated asset hostname, attach it to the appropriate public asset origin/Worker, configure TLS and cache behavior, and test DNS, response headers, cache status, and purge behavior.
- Do not enable the R2 `r2.dev` endpoint as a shortcut for private documents.
- No DNS, zone, custom domain, Worker, R2, cache, production secret, or production data settings were changed during this re-check.


### Follow-up clarification — existing Render production hostname

- Render service `MediDocs` was inspected directly. It is a free Node web service on branch `main`, deployed at `https://medidocs.onrender.com`; Render reports no custom domain configuration and the service cache profile is `no-cache`.
- This hostname remains the MediDocs application origin. It is not a Cloudflare-managed DNS zone, so Cloudflare cannot attach a Worker route or R2 custom domain beneath `medidocs.onrender.com`.
- The already-deployed storage Worker has its own enabled `workers.dev` hostname: `https://medidocs-storage-gateway.kaigwaakram123.workers.dev`. This can serve as the CDN/edge API hostname without purchasing a domain, but the currently deployed Worker does not expose a verified anonymous, cacheable public-asset delivery route. Existing private object reads require Bearer authentication and return `private, no-store`.
- Recommended no-new-domain design: retain `https://medidocs.onrender.com` for the application; use the existing Worker `workers.dev` hostname as the separate edge asset hostname after implementing a public-only delivery route that checks D1 visibility, supports immutable/versioned object URLs, applies explicit public cache headers, and uses Cloudflare Cache API safely. Keep all private documents authenticated and `private, no-store`.
- This follow-up was inspection/documentation only. No Render, Cloudflare, Worker, DNS, production code, or data configuration was changed.


## 2026-12-28 — Public asset CDN route implementation

### Implemented on `feature/storage-hardening` (PR #87; draft, unmerged)
- Added anonymous `GET /v2/public-assets?key=<object-key>&v=<updated_at>` delivery on the existing `medidocs-storage-gateway` Worker hostname.
- Every public asset request checks the D1 object registry for the exact key, current version, `visibility='public'`, and `state='ready'` **before** consulting the Cloudflare Cache API. A visibility downgrade, pending object, deleted registry row, or stale version therefore cannot be served from an old cache entry.
- Cache keys are canonicalized to the asset key and version. Full GET responses are cached for a bounded 300-second shared edge TTL; range requests and HEAD requests bypass shared caching.
- Public responses include CORS headers. OPTIONS preflight is supported.
- R2 and B2 public objects use the same public delivery policy. Private object reads remain authenticated and `private, no-store`; the authenticated multi-account B2 read path was corrected so it no longer emits a public cache directive even for a public object.
- Successful uploads now return the object version and, for public uploads, a ready-to-use versioned `publicUrl`. The app hostname remains Render; no custom domain or new paid service is required for the Worker-hosted asset URL.

### Tests and CI
- Added `workers/medidocs-storage-gateway/worker.test.mjs` using Node's built-in test runner. It covers anonymous public delivery, cache MISS/HIT behavior, D1 visibility gating before cache lookup, stale-version rejection, unsupported methods, and range-request cache bypass.
- Updated `.github/workflows/storage-feature-checks.yml` to run `node --test workers/medidocs-storage-gateway/worker.test.mjs`.
- The storage feature workflow was queued for the source-fix commit `371e7d82745099d6f4896673443095bd2b016476` (run `52327773329`). It has not yet completed; treat tests as **added but not yet CI-confirmed**.

### Commits in this implementation
- `c99292d7280f1c09b6b0ef4f3837d0e006f3eceb` — public-only D1-gated asset route and Cache API integration.
- `0aef13cd00b6a1c46964059da64ba147939b73f3` — return versioned public URL after upload.
- `e8477be462eb830e7941b992f6dbc4e3b49f5678` — public asset security/cache tests.
- `736b1a151ab139f469cca0b2da198478e5469dda` — execute CDN tests in storage feature workflow.
- `45dead52dcdc8dce597a42992792b8823054b96c` — enforce no-store on authenticated B2 reads.
- `7780552358b91d4b100a3966a47b16008445632c` — cover range-request cache bypass.
- `371e7d82745099d6f4896673443095bd2b016476` — correct escaped newline characters in the Worker source; verified the source contains no literal `\\n` sequences from the generated insertion.

### Current state and production impact
- PR #87 remains open and draft on `feature/storage-hardening`; it is not merged.
- No production Worker deployment, D1 mutation, bucket mutation, secret change, Render deployment, DNS change, or custom-domain configuration was performed.
- The deployed Worker does **not** yet serve this new route. The CDN implementation exists only in the feature branch until reviewed, tested, and separately approved for deployment.

### Next steps
1. Inspect the new GitHub Actions runs and fix any test, syntax, lint, or build failures.
2. Review cache behavior and response handling against actual R2 and B2 test objects in a non-production environment, including range/conditional requests and visibility downgrade.
3. Review the complete stacked PR chain (#85 → #86 → #87), then obtain explicit approval before any production deployment.
4. After deployment approval, test the deployed versioned public URL for cache MISS then HIT, and verify private URLs remain authenticated and `private, no-store`.


### Follow-up CI findings and hardening (2026-12-28)
- CI run `52327818349` confirmed `server.js` syntax passed but found an escaped newline in the Worker source; corrected in `07e908f7bf5411790d9f7677e4f037d539c2146b`.
- CI run `52328010261` confirmed both syntax checks passed. Four of five CDN tests passed; the remaining failure was a test expectation error (the cache is correctly checked on both the initial MISS and subsequent HIT). Corrected the expected cache lookup count in `5760e5c11963788fd35d3fadfbaf76231c225068`.
- Additional security hardening: public asset D1 lookup now also requires the storage account to be `active` and the bucket to be enabled. Cache keys now discard unrelated query parameters and use only the normalized asset key and version.
- Added a test that paused accounts and disabled buckets cannot serve public CDN assets.
- Commits: `a7ba0acce7a1437e094d7e17d038f716d17a0e9d` (active-account/enabled-bucket gate and canonical cache key); `4606c1853ff7b19b8e892de74c8aa6c380780367` (account/bucket gate test); `5760e5c11963788fd35d3fadfbaf76231c225068` (fix cache lookup assertion).
- Latest head at this update: `5760e5c11963788fd35d3fadfbaf76231c225068`. A workflow run for this exact head was not yet visible when checked. Do not mark CI green until the latest head has a completed successful run.


### Latest verification checkpoint
- The run for `07e908f7bf5411790d9f7677e4f037d539c2146b` completed with Worker syntax passing and 4/5 tests passing; the sole failure was the cache lookup counter expectation, not a Worker behavior failure.
- The assertion was corrected in `5760e5c11963788fd35d3fadfbaf76231c225068`. Subsequent code adds active-account/enabled-bucket checks and corresponding tests.
- Current repository head after this progress update: `8e7b167d403841632a6fcfc5c7ae52b080b81a77`.
- A GitHub Actions run for the corrected latest head was not yet returned by the workflow-runs API. CI is therefore **not yet green/confirmed**.
- PR #87 remains draft and unmerged. The PR detail endpoint reports mergeable; no merge or deployment was attempted.

## 2026-12-28 — CDN overwrite rollback correctness

- Rechecked PR #87 after the previous checkpoint. Both GitHub Actions workflows passed on head `6a1c35a71dd25b5763af6f2b970aa98b3c49c4a3`: general CI run `52328294767` and storage feature checks run `52328294675`.
- PR #87 remains open and draft, targeting `feature/multi-account-storage-ledger`; GitHub currently reports it mergeable. It is not merged.
- Code review found an edge case in overwrite rollback: the object row's `updated_at` was changed when marking it pending, but a capacity-reservation or provider failure restored only `state='ready'`. That would invalidate the previous versioned public URL even though the overwrite failed.
- Fixed the rollback path in `workers/medidocs-storage-gateway/worker.js`: the existing object's original `updated_at` is now selected and restored together with `state='ready'` after a failed overwrite. Successful overwrites still receive a new version.
- Commit: `23ce1334ac48913d3d7b64aff1ea9e54653aca92`.
- CI for this new commit is pending inspection; do not treat the new change as validated until its Actions runs finish.
- PR #85/#86 status was queried for stack review; no merge or deployment was performed. No production Worker, D1, bucket, secrets, Render service, or DNS settings were changed.
- Next: verify CI for `23ce1334ac48913d3d7b64aff1ea9e54653aca92`; add a regression test for failed overwrite restoring the old public URL; complete schema/stack compatibility review before considering PR readiness.

## 2026-12-28 — Failed-overwrite CDN regression test

- Added a regression test to `workers/medidocs-storage-gateway/worker.test.mjs` that simulates an R2 overwrite failure and asserts that the previous `updated_at` version is restored, preserving the existing public asset URL.
- Test commit: `73a886e2f124d2c212ec316a962132245f0679fc`.
- Worker rollback fix remains in commit `23ce1334ac48913d3d7b64aff1ea9e54653aca92`.
- CI for the worker fix was still running at the last poll (general CI run `52328758636`; storage feature checks run `52328758535`). The regression-test commit will trigger another validation cycle; results must be checked before declaring this branch green.
- PR stack remains draft and unmerged: #85 → #86 → #87. PR #85 and #86 are each currently reported mergeable, but all three require review together. No production deploy, D1 migration, storage mutation, or secret change was performed.
- Next: verify both workflows on the latest head; inspect the new regression test result and resolve any failure; then continue full storage failure/reconciliation review.

## 2026-12-28 — Ambiguous provider upload safety

- Updated the multi-account upload path so an R2 PUT exception is treated as an ambiguous outcome: the object remains `pending`, the capacity reservation remains held, and the API returns HTTP 503 with `reconciliationRequired=true`. It no longer rolls back or retries another provider after a potentially accepted upload.
- For Backblaze S3 uploads, network errors are tagged as ambiguous; HTTP 5xx responses retain the pending row/reservation, while a definite HTTP 4xx rejection can safely use the normal rollback path.
- Added a regression test asserting that an R2 connection reset after dispatch does not restore the old object state or release reserved capacity.
- Retained a separate definite pre-provider failure test to verify an overwrite restores its original version timestamp.
- Worker fix commit: `1c73a02607404a082da0d58a7bab9402b3b9f731`; test commits: `ca5eb03f92b8829706cda7c40c91d1ec874f016b` and `0e77e2ee29584ab013e663d78154ebdbfdc3246e`.
- CI for the new ambiguous-outcome tests is pending; verify both workflows on the latest head before declaring validation complete.
- Limitation: this hardening safely retains ambiguous uploads for reconciliation, but an operator-facing reconciliation action/runbook is still required before production rollout. No production service, D1 schema, storage object, or secret was changed.

## 2026-12-28 — Ambiguous upload reconciliation implementation

### Changes committed on `feature/storage-hardening` (PR #87)
- `1c73a02607404a082da0d58a7bab9402b3b9f731` — treat R2 PUT transport failures and B2 network/5xx outcomes as ambiguous; retain the pending object and capacity reservation, return 503 with `reconciliationRequired=true`, and do not retry another provider.
- `ca5eb03f92b8829706cda7c40c91d1ec874f016b`, `0e77e2ee29584ab013e663d78154ebdbfdc3246e` — regression tests for ambiguous provider outcomes and definite pre-provider rollback.
- `6b66bb96a199406b17fe40a711e9b9f4f1af95ef` — persist intended upload size, content type, visibility, reservation amount, and previous version timestamp while an object is pending.
- `0cccacd441a980e8a5a8820e89d944169087bb65` — add D1 migration `0004_storage_pending_reconciliation.sql` for pending-upload metadata and a pending-object index.
- `df9e346057fe7045405486fedcee5c2ff6b6422b` — add authenticated `GET/POST /v1/admin/reconciliation`. It lists pending objects, verifies provider HEAD state, finalizes accepted uploads, or rolls back only when provider state supports that action. Same-size overwrite decisions require explicit operator attestation and a recorded reason.
- `81bd685626885313e7f8e70e2a5833310da49580`, `c70bda2eb589b6fd661c5703f99bf3eac26df4a9` — test reconciliation finalization and same-size ambiguity guard.
- `33bf7ba87e9cab6215766bdc2651c83b0ae78735` — harden B2 network exception classification and R2 binding precondition.
- `6869856444f70f5659f317719ec1e0f4e6aa1135` — make storage CI run for all D1 migration file changes.
- `fc644964a86abf329ff37a23142bbbbcd93e38ec` — point the Worker Wrangler config at the shared `migrations/d1` directory.
- `5eaed7a7cd1177b91d5053fa6540f19760054659` — guard reconciliation bucket/accounting updates and audit inserts against duplicate concurrent resolution within the D1 batch.
- `434facc94dee5c3182c7fb2a07d998a7e80165e3` — require and audit an operator reason for same-size finalize/rollback attestations.
- `23f30a0d2919d7dde708870c718e17a4e4e75853` — add `docs/STORAGE_RECONCILIATION.md` runbook.
- `542513b553624e7ebe960a898d464f5ddb865b81` — ensure normal reservation release is not incorrectly dependent on SQLite batch `changes()` state.

### Validation
- The D1 migration's ALTER TABLE statements and partial index were exercised against SQLite in an isolated in-memory database; the new columns and index were created successfully. The new-object pending INSERT was also checked for placeholder/bind parity.
- Storage workflow run `52330406239` (commit `23f30a0d...`) reached and passed Worker syntax and all storage tests; build completion was still in progress at the last poll.
- General CI run `52330406301` (same commit) passed dependency installation and lint; production build was still in progress at the last poll.
- Latest code head `542513b553624e7ebe960a898d464f5ddb865b81` has storage workflow run `52330528627` in progress. Do not mark the latest head fully green until that run completes.
- PR #85, #86, and #87 are open, draft, unmerged, and currently reported mergeable; all three have `mergeable_state=unstable` while checks/review remain outstanding. PR #87 still targets `feature/multi-account-storage-ledger`.
- `wrangler.toml` now points at `../../migrations/d1`; migration `0004` has **not** been applied to production. Apply `0003` and `0004` in order only after the parent PR/schema is approved and explicit production approval is received.

### Production impact and remaining work
- No production Worker deployment, D1 migration, D1 data mutation, R2/B2 object mutation, secret change, Render deployment, or DNS change was performed.
- The deployed Worker does not yet include this reconciliation API or the CDN route; all changes remain on the feature branch.
- Before deployment: wait for the latest CI run; review the full PR stack and migration order; verify reconciliation against disposable R2 and B2 test objects (including same-size overwrites and provider 404/5xx); then request explicit approval before applying migrations or deploying.

### Final checkpoint — latest repository state
- Progress-log commit: `95bfdd616afd58ea64452072f55a971487adf05b`.
- PR #87 head at the code checkpoint: `542513b553624e7ebe960a898d464f5ddb865b81`; the subsequent progress-only commit updates the branch head to `95bfdd616afd58ea64452072f55a971487adf05b`.
- Latest code-head storage run `52330528627`: Worker syntax and `node --test` completed successfully; npm build was still running at the last poll.
- Latest code-head general CI run `52330535892`: lint passed; production build and output verification were still running at the last poll.
- GitHub's PR API returned `mergeable=null` / `mergeable_state=unknown` immediately after the progress-only head update, so mergeability is being recalculated. PR remains open, draft, and unmerged.
- No production migration or deployment was performed.


## 2026-12-28 — B2 ambiguous upload correction and stack review

### Review findings
- Latest PR #87 head before this correction (a398392d86b1b8e9180a62379bd3c48ee02480f6) passed both workflows: storage feature checks run 52330707622 and general CI run 52330707649. The storage job passed Worker syntax, the Node storage test suite, and production build; general CI passed lint, production build, and output verification.
- Deeper source review found that the multi-account dynamicB2Fetch() path did not classify a thrown network error from a B2 PUT as ambiguous, even though the legacy signAndFetch() path already did. That could incorrectly release a reservation and roll back D1 state after B2 had accepted the object.
- Fixed dynamicB2Fetch() so PUT transport exceptions carry providerOutcomeAmbiguous=true; non-PUT network errors retain their ordinary error behavior.
- Confirmed the multi-account R2 upload already checks that MEDIDOCS_R2 exists before marking the provider outcome ambiguous and dispatching the PUT. No R2 preflight change was needed.
- Added a regression test that simulates a B2 connection reset after dispatch and asserts HTTP 503, reconciliationRequired=true, retained pending state, and no reservation release.
- Code commit: ee8fb10784b7b93600ab4d9e858eddee09bf7acd.
- Test commit: 5699286b9c56b44951900f9a6f5be62e951fb05a.

### Stacked PR review
- PR #85 remains open/draft/unmerged, based on migration/cloudflare-d1; PR #86 remains open/draft/unmerged, based on PR #85's feature/backblaze-b2-storage; PR #87 remains open/draft/unmerged, based on PR #86's feature/multi-account-storage-ledger.
- Historical pull-request CI runs for #85 (52178438131) and #86 (52181122754) failed in ESLint before build. The #85 merge result had a server.js parsing error; the #86 merge result had a zero-warning lint failure. These are older runs on earlier merge commits, not evidence that the latest #87 head fails. However, the parent PRs need fresh validation after the stack is reconciled; do not merge the stack based solely on #87's green checks.
- Current #87 CI was green on the pre-correction head; the new B2 regression requires fresh CI on the latest head.

### Production impact and next steps
- No production Worker deployment, D1 migration, D1/data mutation, bucket mutation, secret change, Render deployment, or DNS change was performed.
- Migration 0004 remains unapplied in production.
- Next: verify the new B2 regression and both workflows on the updated PR #87 head; inspect the full reconciliation code and test concurrent finalize/rollback paths; rerun validation for the stacked parent PRs and resolve any remaining parent-branch checks before considering merge.
- Keep PRs #85/#86/#87 in draft and do not deploy or apply production migrations without explicit approval.


### Final validation checkpoint — 2026-12-28
- The B2 ambiguous-outcome regression passed in storage workflow run 52331751548 (run #120), including Worker syntax, all storage tests, and production build.
- General CI run 52331751568 (run #774) passed lint, production build, and build-output verification.
- Progress-only head f340da117fe3e890f78c203851068b922a3731b1 also passed the full storage feature workflow in run 52331824926 (run #121).
- Latest implementation commit: 5699286b9c56b44951900f9a6f5be62e951fb05a. Latest progress commit before this checkpoint: f340da117fe3e890f78c203851068b922a3731b1.
- PR #87 description/title were updated to accurately describe the CDN, storage reliability, reconciliation, migration, validation, and deployment boundaries. PR remains draft/open/unmerged.
- No production resources were changed. Parent PRs #85 and #86 remain draft and need a fresh, coordinated validation pass before any merge.


## 2026-12-28 — CDN cache failure isolation

- Hardened the public asset route so Cache API lookup or write failures do not turn a successful origin read into an HTTP 502. Cache failures now fail open: the asset is delivered with x-medidocs-cache=BYPASS.
- Added regression tests for Cache API match() failure and put() failure.
- Worker code commit: 63c5ac5799ce89d6c4e2393233510b68685480c7.
- Test commit: fcef92b018bf3a2331416d3719da704ad5ade260.
- The previous B2 network-outcome fix and regression passed both storage and general CI: storage run 52331751548 and general CI run 52331751568. The progress-only commit f340da117fe3e890f78c203851068b922a3731b1 also passed storage run 52331824926.
- CI for the new cache-failure tests is running on PR #87 head fcef92b018bf3a2331416d3719da704ad5ade260: storage run 52332226926 and general CI run 52332226897. At this log update, both are still in progress; do not mark the latest cache-failure change validated until they complete.
- PR #87 remains draft/open/unmerged and targets feature/multi-account-storage-ledger. Parent PRs #85 and #86 remain draft/open/unmerged. No production deployment, D1 migration, storage mutation, secret change, Render deployment, or DNS change was performed.


## 2026-12-28 — Stacked PR lint repair and registration consistency

### Parent PR findings and fixes
- Reviewed the failed parent CI logs. PR #85's historical merge check failed on a malformed trailing-slash regex in `server.js` (two call sites), plus three unused Firestore imports inherited from the D1 migration base. The regex is now correctly `/\/$/`; the unused imports were removed.
- PR #86's historical merge check failed on an ESLint `no-useless-escape` warning in the filename sanitizer. Replaced the escaped slash with the equivalent `\x2f` character escape. The sanitizer still replaces both slash directions and reserved filename characters.
- Added concise documentation for gateway URL normalization and filename sanitization.
- PR #85 changes: commits `2632f9be385d9d997070051331278467f2527964`, `5efb4251175fe58aeafed2fccdd8b094c8d086e3`, `cf04d319db91da7bff4fba427e672a9586bd16ef`.
- PR #86 changes: commits `d596d8f4cdb2dae1293b3bc79aab5692f7fe35a1`, `349c5ed3c45dd132b8622cf7564612ab114a4e08`, `97796d88769e693e7b22f788056d20ddb599381a`.

### Registration consistency fix
- Multi-account registration previously committed account and bucket rows in one D1 batch, then wrote the registration audit event separately. An audit insert failure could leave registered rows despite the API reporting failure.
- Moved the registration audit event into the same D1 batch as account and bucket creation. New accounts remain `paused` until provider verification succeeds, and the response now reports that actual state.
- Applied the consistency fix to PR #86 and PR #87.
- Added a PR #87 regression test asserting paused response state and a three-statement atomic D1 batch containing account, bucket, and audit event.
- PR #87 implementation commit: `8659efc6e8bcf870ea0b2f94cfc2ef21dd9b2a1d`; test commit: `5f316e889aa18c3613520b043f3e0a5b865e33b6`.

### Validation and branch state
- PR #87 cache-failure tests and the then-current code passed storage checks run `52332360920` and general CI run `52332360593`.
- PR #86 storage feature workflow run `52333031229` passed syntax and build on the updated parent branch.
- General CI run `52333015553` was on an earlier merge ref before the final PR #85 regex/import fixes and failed lint on that stale source. Do not treat it as validation of the corrected branch.
- PR #85's current merge ref after the fixes is `bdbf0273bf9402813f9b7ff0fc0d46453b4a2cf3`; PR #86's current merge ref is `2e5f6c8248bdef7f4a609cc4f29026b3b428bfe0`. Fresh general CI results for those corrected merge refs have not yet been confirmed.
- PR #87 latest head at this checkpoint is `5f316e889aa18c3613520b043f3e0a5b865e33b6`; the latest registration test has not yet been CI-confirmed. PR #87 mergeability is recalculating after its base branch advanced.
- All three PRs remain open, draft, and unmerged. Review/merge order remains #85 → #86 → #87.

### Production impact and next steps
- No production Worker deployment, D1 migration, D1/data mutation, bucket mutation, secret change, Render deployment, DNS change, or provider object operation was performed.
- Migration 0004 remains unapplied in production.
- Next: obtain fresh general CI for corrected PR #85/#86 merge refs; verify the new PR #87 registration test on its latest merge ref; inspect the full D1 reconciliation concurrency and rollback tests; only then consider a review-ready stack.
- Keep all PRs in draft. Do not merge, deploy, or apply production migrations without explicit approval.


### Final checkpoint — 2026-12-28
- Fixed the remaining PR #87 merge conflict with the updated PR #86 base by aligning the filename sanitizer in `server.js` with the parent branch implementation. PR #87 is now reported mergeable.
- PR #87 latest implementation head: `03dbcd904176a64c51cc6f80a83b14aa365e1ce6`.
- Latest PR #87 validation on that head:
  - Storage feature run `52333777714` — **PASS**: Worker syntax, complete Worker test suite (including the new atomic registration test), and production build.
  - General CI run `52333777769` — **PASS**: ESLint with zero warnings, production build, and build-output verification.
  - Push-triggered storage run `52333770419` — **PASS**: Worker syntax, complete Worker test suite, and production build.
- The latest combined PR #87 checks include the corrected parent-branch source. The earlier standalone PR #85/#86 CI failures were on stale merge refs; fresh standalone general CI runs for their newest merge refs have not been confirmed separately.
- PR #85, #86, and #87 remain open, draft, unmerged; each is currently reported mergeable. Correct merge order remains #85 → #86 → #87.
- No production Worker deployment, D1 migration, D1 data mutation, bucket mutation, secret change, Render deployment, DNS change, or provider object operation was performed. Migration 0004 remains unapplied.
- Next: if continuing, perform a final code/security review of the complete PR stack, then request explicit approval before merging or deploying. For deployment, apply migrations 0003 then 0004 in a controlled window, deploy Worker, verify private reads and public CDN MISS/HIT, then update Render only after Worker readiness is confirmed.


## 2026-12-28 — Atomic upload reservation and stacked CI repair

### Storage reliability review
- Final review identified a D1 failure window in multi-account uploads: the Worker first marked an object pending, then reserved bucket capacity in a separate D1 operation. A lost reservation response could leave the pending row and capacity counter out of sync; reconciliation could then release bytes that belonged to another concurrent upload.
- Reworked upload start so pending object metadata and its capacity reservation are written in one D1 batch. The reservation statement is guarded by the preceding statement's `changes()=1`; capacity and active-account state are checked inside the same batch.
- If the D1 batch response is lost, the Worker does not start a provider PUT. It checks the object state and returns a reconciliation-required response only when a pending row is visible. A uniqueness race against an already-ready object returns HTTP 409.
- Added regression coverage for capacity-race rejection and ambiguous D1 batch response, and updated R2/B2 upload tests to assert that pending metadata and reservation are committed together.
- PR #87 commits:
  - `ff7b193467ca9eece4bf409b85f7daffa9dcfc5c` — atomic pending upload and capacity reservation.
  - `190786901cb19b1ecd219849057a77968ddacf71` — initial regression coverage.
  - `20190e434d146e6bd83ba1e558fe3d23f56f1153` — active-account guard and ambiguous D1 response handling.
  - `cf0f740da429caaa167a826b788734b899823d08` — corrected test doubles for atomic D1 batches.

### Parent PR #85 syntax repair
- The latest PR #85 merge-ref CI log exposed a remaining malformed document-path regex in `server.js:1795` (`replace(/^\\/+/, '')`), which caused ESLint to stop with an unterminated regular expression.
- Corrected the expression to strip leading forward slashes using `replace(/^\\/+/, '')`.
- PR #85 commit: `b1425c12871225cb3cdaa9077427fdd14cdaef8a`.
- PR #86 latest general CI run `52333456208` passed. PR #85's corrected merge-ref CI and PR #87's latest storage/general CI are running; do not mark them green until their final conclusions are confirmed.
- Earlier PR #87 runs `52348088111`, `52348121795`, `52348201400`, and `52348208459` failed because the new test mocks did not expose SQL on prepared statements and the lost-response test did not simulate a committed pending row. Those test doubles were corrected in commit `cf0f740da429caaa167a826b788734b899823d08`; the newer runs are the authoritative validation.

### Current branch and production state
- PR #85 head: `b1425c12871225cb3cdaa9077427fdd14cdaef8a`; PR #86 head remains `97796d88769e693e7b22f788056d20ddb599381a`; PR #87 head: `cf0f740da429caaa167a826b788734b899823d08`.
- All three PRs remain open, draft, unmerged and currently reported mergeable. Merge order remains #85 → #86 → #87.
- No production Worker deployment, D1 migration, D1 data mutation, provider object operation, bucket change, secret change, Render deployment, DNS change, or CDN configuration change was performed. Migration 0004 remains unapplied.
- Next: confirm latest CI runs; if green, continue final review of reconciliation rollback and concurrency paths, then keep the stack awaiting explicit merge/deployment approval.


### Final validation update — 2026-12-28
- PR #85 corrected merge-ref general CI run `52348289223` (run #791) — **PASS**: lint, production build and build-output verification.
- PR #86 latest general CI run `52333456208` (run #785) — **PASS**.
- PR #87 latest code merge-ref storage workflow `52348430037` (run #148) — **PASS**: Worker syntax, all 16 Worker tests (including atomic reservation and ambiguous D1 response cases), and production build.
- PR #87 latest code merge-ref general CI `52348430038` (run #792) — **PASS**: lint, production build and build-output verification.
- PR #87 push-triggered storage workflow `52348422773` (run #147) — **PASS**.
- The latest validated PR #87 code head is `cf0f740da429caaa167a826b788734b899823d08`. The later commits `9769307e5be4bcfd10b3f99ce76bd34a9f081dcb` and `9ccccefbc4920f100d5d396b7404eec813af0497` update only this progress log; they do not change source code.
- PR #85, #86 and #87 are all open, draft, unmerged and currently reported mergeable. Correct merge order remains #85 → #86 → #87.
- No production resources or data were changed. Keep the stack unmerged and do not deploy/apply migrations until explicit approval.


## 2026-12-28 — Atomic rollback and reconciliation concurrency hardening

### Defects identified and corrected
- Final review found that definite provider/pre-provider upload failures released bucket reservations separately from restoring/deleting the pending object row. Concurrent operator reconciliation could therefore release the same reservation twice and undercount another upload's reservation.
- Added `rollbackPendingUpload()`: pending-row restoration/deletion, capacity-reservation release and audit event now execute in one D1 batch. The capacity release is guarded by `changes()=1` from the state transition. The old unguarded `finishBucket()` helper was removed.
- Reconciliation finalize and rollback transitions now require the bucket row to exist, guard the reservation update and audit insert with the prior statement's change count, and return HTTP 409 if another operation already changed the pending row.
- Normal upload finalization now uses the same bucket-existence guard and checks D1 change counts before reporting success. If provider bytes were accepted but the pending row was concurrently changed, the API reports reconciliation required rather than claiming success.
- Added/updated tests for atomic failed-upload rollback and concurrent reconciliation conflict handling.
- Updated `docs/STORAGE_RECONCILIATION.md` to instruct operators to refresh the pending list after HTTP 409 and avoid acting on stale rows.

### Commits on PR #87
- `70f98b26108e6ef91448ccacb9cf918803ba02d9` — atomic upload rollback/reservation release.
- `53f2101d5e3d0acd9ddf85ceeb48e68830ac58d6` — reconciliation state and reservation guards.
- `dec4855132d296ac5d3964ac7eb28252f740f1c1` — upload-finalization concurrency guard.
- `660fdd8d037038ed77db717134d633e789a90fe2` — atomic rollback regression coverage.
- `747db4198327987b2cf0291f3c46f1bcf1d61250` — concurrent reconciliation regression test.
- `64313681306fca110453b75d1f358ce7aabcffff` — corrected SQL guard assertions in tests.
- `26802c5c73b2c61468aa2dbfff5ade6daa5d1956` — removed obsolete non-atomic cleanup helper.
- `0994641c283772737d386a505a430456917bdf48` — documented concurrent reconciliation handling.

### Validation checkpoint
- Earlier run `52349219339` failed only because two test assertions escaped the SQL `changes()` expression incorrectly; the assertions were corrected in `64313681306fca110453b75d1f358ce7aabcffff`.
- Latest PR #87 storage feature run `52349341220` on code commit `26802c5c73b2c61468aa2dbfff5ade6daa5d1956` — **PASS**: server syntax, Worker syntax, all 17 Worker tests, and production build.
- Latest PR #87 general CI run `52349341219` on the same code commit — lint passed; production build and output verification were still running at this checkpoint. Do not mark general CI green until completion is confirmed.
- The latest PR #87 head is `0994641c283772737d386a505a430456917bdf48`; the final commit only updates the reconciliation runbook.
- PR #85, #86 and #87 remain open, draft and unmerged. PR #87 is currently reported mergeable. Merge order remains #85 → #86 → #87.
- No production Worker deployment, D1 migration or data mutation, provider object operation, bucket change, secret change, Render deployment or DNS change was performed. Migration 0004 remains unapplied.
- Next: confirm general CI completion, then continue review of deletion/inventory accounting and operational migration readiness. Keep the stack unmerged pending explicit approval.


### CI completion update — 2026-12-28
- PR #87 general CI run `52349341219` on code commit `26802c5c73b2c61468aa2dbfff5ade6daa5d1956` — **PASS**: ESLint, production build and build-output verification.
- PR #87 storage feature run `52349341220` on the same code commit — **PASS**: syntax checks, 17 Worker tests and production build.
- Latest PR #87 branch head after progress-only commit: `0b1b2ee666d318ac560f717b689dbf745f7b9f74`.
- GitHub briefly returned `mergeable=false` during recalculation; a subsequent poll returned `mergeable=true`. PR #87 is currently reported mergeable.


### Repository handoff pointer
- Progress-log latest branch commit at this update: `b755dc6f7d719fcd3d1dfeb0bfdd17f937561252`.
- PR #87's branch head is updated by progress-only commits after the validated code commit `26802c5c73b2c61468aa2dbfff5ade6daa5d1956`; no Worker source changed after that CI run.
- PR #85 and #86 are currently reported mergeable. PR #87 mergeability has fluctuated during GitHub's recalculation after branch updates; recheck it before any merge operation. All remain draft and unmerged.


## 2026-12-28 — Fail-closed provider inventory accounting

### Live production finding
- Read-only Cloudflare D1 inspection confirmed the production database currently contains the legacy `medidocs_storage_usage` table but not the multi-account tables introduced by migration 0003.
- Both legacy provider counters currently report `used_bytes=0`. This is a ledger value only; it does not prove that the R2 bucket or B2 bucket contains no objects.
- Cloudflare account R2 bucket listing confirms `medidocs-files` exists. The Cloudflare management API listing did not provide an object inventory. No provider objects were listed, changed, or deleted.
- PR #87 head before this change: `97d8c8460411d3d3023d1844aad51d5d77575e4f`; PR #87 is open, draft, unmerged, and currently reports mergeable.

### Changes prepared on `feature/storage-hardening`
- Added migration `0005_storage_inventory_guard.sql` after migration 0004. New bucket inventory state defaults to `pending`; it stores verified object count, byte total, timestamp, and operator evidence/reason.
- Updated both bucket selection and the transactional pending-upload capacity recheck to require `inventory_status='verified'`.
- Exposed inventory snapshot fields through the authenticated registry endpoint.
- Added regression coverage asserting that both allocator selection and the atomic reservation statement enforce the inventory gate.
- Expanded `docs/STORAGE_RECONCILIATION.md` with the manual inventory prerequisites, fail-closed behavior, and external-mutation warning.
- This is intentionally a fail-closed gate, not yet an automated inventory scanner or an operator attestation endpoint. New multi-account uploads remain blocked until a complete inventory workflow is implemented and validated.

### Checks and next steps
- Run Worker tests, syntax checks, lint, and production build after these changes.
- Next: implement provider inventory enumeration for R2 and B2 with pagination, then an authenticated reconciliation workflow that records a complete snapshot atomically. Do not trust a manual zero counter as proof of emptiness.
- Review deletion behavior and add a safe delete lifecycle that updates provider state, object registry, bucket usage, and audit events consistently.
- Production remains unchanged; do not apply migrations or deploy without explicit approval.


## 2026-12-28 — Inventory guard CI correction

- Inspected storage feature run 187 (52350472940): Worker syntax checks passed, but the test suite exposed that the atomic D1 reservation SQL for a new object did not include the verified-inventory predicate. The bucket-selection query was guarded, but the final transactional recheck was not.
- Corrected both new-object and overwrite pending-row SQL statements to require inventory_status='verified' inside the same D1 reservation batch.
- Strengthened the capacity-race regression test to assert the inventory predicate on the atomic insert statement.
- Commits: fce2a8fa5d49ebf4bfd382f0eb9853797f1391de (both pending-row SQL guards); 43a8632924a83c28a65dc505d48142cb8b7cd90e (test assertion).
- General CI run 810 (52350472968) passed lint, production build and output verification. Storage run 187 failed only at test 9 due to the missing insert predicate; remaining 16 tests passed. The two SQL reservation paths are now guarded, but a successful rerun has not yet been observed.
- No production migration or deployment was performed. No provider objects or secrets were changed.
- Next: obtain a fresh passing storage test run, then design deletion as an explicit pending operation with provider-outcome reconciliation. Do not mark an object deleted or release capacity until provider deletion is confirmed.


### Follow-up validation checkpoint — 2026-12-28
- Latest PR #87 head: a51b4e83d3e1a6bf248b02cd1035cbe90f53e77b.
- Fresh storage feature run 193 (52351588881) and general CI run 813 (52351588625) are running against this head. At the last check, both were still in dependency installation; no result is claimed.
- PR #87 reports mergeable=true; PRs #85 and #86 also report mergeable=true. All three remain open and draft.
- Next implementation review remains provider inventory enumeration and a deletion state machine that retains capacity accounting until provider deletion is confirmed. No provider-side delete operation is currently exposed by the multi-account object API.


## 2026-12-28 — Paginated provider inventory scanner

- Implemented authenticated POST /v1/admin/inventory with start/continue actions. Each request scans one provider page and persists scan ID, cursor, object count, and bytes, avoiding a single long-running full-bucket request.
- R2 inventory uses the bound bucket list cursor. B2 inventory uses S3 ListObjectVersions pagination so stored noncurrent versions are included in the comparison rather than silently counting only current keys.
- Starting a scan moves the bucket to inventory_status=pending and refuses to start while pending uploads or reserved capacity exist. Allocation remains blocked during the scan.
- Finalization compares provider object count/bytes with ready D1 object count/bytes and pending count. Only an exact match sets inventory_status=verified; mismatches set stale and create an audit event. Stale scan IDs and competing page updates return HTTP 409.
- Added regression tests for exact-match verification, provider/D1 mismatch, auth enforcement, and resumed R2 pagination.
- Commits: 9f01971240245df323161e7111237664853334fb (scanner endpoint); a81b0a042938c5395647f7cee32bbf5c8544ad37 (scan state migration); 955cd07abd7fe54d98ca6ca7bc6c7cb54f3dcda3 (legacy B2 credentials compatibility); aaf1d5154b6c8e2bb8c7ec3d95aff4d394dd8a7b and bfe79b5a17faf59fb8bc83261ab38a8934f8f6fe (inventory tests); 2a5a64bdd371b1e0ec9dbdcf5c29e6527c8be0d4 (pagination test); 9ff939964cef228d16224856980c6db187d73c9d (pagination and totals validation).
- This code is not deployed. Migration 0005 remains unapplied in production. Provider inventory requests have not been run against live buckets.
- Next: verify current PR CI, add B2 ListObjectVersions pagination regression coverage, then design the deletion state machine. B2 inventory requires a key with list-version permission; if the provider denies it, the bucket remains pending and cannot allocate uploads.


### Inventory scanner validation correction — 2026-12-28
- Storage run 208 (52352021883) caught a JavaScript syntax error in the Backblaze XML Version parser: the generated regular expression contained double-escaped backslashes and an invalid closing-tag escape.
- Corrected the regex in commit 0140bca04c7b425334238f2bf343f4dd945acf6d. The scanner implementation now includes R2 pagination, B2 ListObjectVersions pagination, safe count/byte total checks, scan concurrency guards, and fail-closed D1 comparison.
- Added B2 pagination regression coverage in commit b6f3737b15175c463268232bbda84312bb787af9. The storage workflow for commit 0140bca04c7b425334238f2bf343f4dd945acf6d is run 214 (52352171361); it was still installing dependencies at the latest check, so no passing syntax/test result is claimed yet.
- General CI run 820 (52352021834) passed lint, production build, and build-output verification on the inventory scanner changes before the final B2 test and regex correction. A fresh general CI run for the latest head is still required.
- PR #87 currently reports mergeable=true after PR metadata refresh; all PRs remain open and draft. No production migration, deployment, inventory scan, or provider object operation was performed.
- Next: confirm run 214 passes syntax and all Worker tests; inspect any failing B2/R2 inventory test; then implement provider deletion as a pending, reconcilable state transition. Keep production unchanged.


### Inventory test fixture corrections — 2026-12-28
- Storage run 214 (52352171361) passed server syntax and Worker syntax checks. The Worker test suite ran 22 tests: 19 passed and 3 inventory tests failed.
- Two R2 tests supplied raw object arrays to a helper that now expects paginated list-page objects. Corrected both fixtures to return {objects,truncated} pages.
- The B2 ListObjectVersions test returned an error response before asserting scan completion. Added the response body to the failing assertion so the next run will expose the exact cause; this test is not yet validated.
- Commits after run 214: 542ac68d5686d012d28570dd31f8343a62b27902 (R2 fixtures and B2 diagnostic assertion). The latest test source has not yet completed a fresh CI run.
- Do not claim inventory scanner validation complete. No production inventory call or provider mutation was made.


## 2026-12-28 — Safe object deletion lifecycle

- Added DELETE /v2/object?key=... to the authenticated multi-account gateway. It marks the object pending with pending_operation=delete before calling the provider.
- Confirmed provider deletion removes the D1 object row, decrements bucket used_bytes, and writes the audit event in one guarded D1 batch. It does not release capacity on an ambiguous provider outcome.
- R2 transport errors and B2 transport/5xx outcomes remain pending for reconciliation. Definite B2 4xx rejection restores the ready D1 row; B2 404 is treated as already absent.
- Extended admin reconciliation so pending deletes can only be finalized when provider HEAD says absent, or rolled back when provider HEAD says present.
- Added migration 0006_storage_delete_reconciliation.sql with pending_operation, and tests for confirmed deletion, ambiguous R2 deletion, and HEAD-confirmed deletion reconciliation.
- Commits: 5e77ff7a6a4e61c6ae5390a4dc656f4cb759575f (delete lifecycle); 337ed4a2d0acb45f4978fdef2fef8c752e80f1d1 (delete reconciliation); 7b05464ebf0d79f0a50aa494e047e532cfa5431b (migration 0006); 75de0bb0b66c6bb76bca78c64de8381aa4822e44 (deletion regression tests).
- Storage runs 224 (52352540803), 226 (52352576647), and 229 (52352613608) were started for these successive code changes; the latest run was queued at the last inspection. No passing result is claimed until run 229 completes.
- Deletion of historical B2 versions is explicitly out of scope; the current delete route removes the current key and the inventory scanner will continue to detect any remaining stored versions as a D1/provider mismatch.
- No production migration, deployment, inventory scan, or provider object mutation was performed.


## 2026-12-28 — Backblaze version accounting safety correction

- Verified Backblaze's documented S3 semantics: name-only DELETE inserts a delete marker; older versions remain stored. A successful name-only DELETE therefore cannot justify decrementing D1 used_bytes. B2 is versioned by default, and overwrites create additional stored versions.
- Corrected the deletion design: the authenticated delete lifecycle is currently R2-only. B2 name-only deletes now return HTTP 409 before changing D1. B2 overwrites of an existing D1 object also return HTTP 409 until a version-aware retention/accounting workflow is implemented. New B2 keys remain supported once inventory is verified.
- Added regression tests for B2 overwrite/delete rejection. Updated docs/STORAGE_RECONCILIATION.md and PR #87 description to explain this restriction and its capacity-accounting rationale.
- Official Backblaze references consulted: S3 Delete Object semantics (versionId required for permanent version deletion) and S3-compatible app-key capabilities for ListObjectVersions. The inventory scanner requires the B2 key's listAllBucketNames capability for version listing.
- Storage run 229 (52352613608) passed syntax but had 2 test assertion/mock failures in R2 delete audit verification and delete reconciliation. Corrected the assertions/mock in commit 93e0829485e279874eda929cf39e3534f0f274ee. Latest storage run 242 (52352890058) is validating the corrected tests and B2 guards; no pass is claimed yet.
- No production migration, deployment, provider inventory scan, or provider object operation was performed.


### Latest verification checkpoint — 2026-12-28
- Latest source/test commit validated by storage run 242: 52352890058. Worker syntax checks passed and all 27 Worker tests passed, including the B2 versioning guard tests. The production build step was still running at the last inspection; final workflow success is pending.
- General CI run 821 (52352049545) passed lint, production build, and build-output verification on the inventory-scanner changes before the final delete/B2 guard additions. Those later changes are confined to the storage Worker, tests, migrations, and docs; the storage workflow includes the full production build.
- PR #85, #86, and #87 are open, draft, unmerged, and currently report mergeable=true. PR #87 head at this checkpoint: 3a01cf30a954053c5c9b889588d6401d554dfc97.
- The current implementation is R2-only for destructive deletion. B2 overwrite and delete operations are fail-closed pending a version-aware storage ledger/retention workflow; B2 new-key uploads remain possible after inventory verification.
- No production migration, Worker deployment, D1 mutation, provider inventory scan, provider object mutation, Render deployment, DNS change, or secret change was performed.


### Inventory/mutation concurrency audit — 2026-12-28
- Run 242 (52352890058) completed successfully: Worker syntax, 27/27 Worker tests, and `npm run build` all passed.
- Audited paginated inventory against concurrent MediDocs mutations. Found that the initial pending-count check and R2 deletion path needed independent D1 guards to prevent an in-flight delete from changing provider contents between inventory pages.
- Added atomic scan-start condition `NOT EXISTS (... state='pending')` in commit 68030e680a5edbb72ce79bf495c6552b13f289a2. R2 deletion now reads the active scan ID and its pending transition independently requires `inventory_scan_id IS NULL`. Thus scan start and deletion cannot both pass based on stale preflight reads.
- Added a regression test asserting scan-start pending-row guard and a test that R2 deletion returns HTTP 409 without touching the provider during an active scan; commit e086feecac6ef6b26efd28bed8247f3b696744ea.
- Documented the concurrency guarantees and the remaining external-provider-change limitation in docs/STORAGE_RECONCILIATION.md; commit 25d9777275892f2b534783eb930bbf7ff29f12bb.
- The latest commits do not yet have a reported GitHub Actions run or status check. Do not treat the new concurrency tests as validated until the workflow runs. The prior 27-test/build pass was on the preceding code head.
- PR #87 currently reports mergeable=false immediately after the latest updates; refresh metadata after checks settle. No merge, production migration, deployment, D1 mutation, provider inventory scan, or provider object operation was performed.


### Follow-up CI results — 2026-12-28
- Storage run 248 (52354290336) completed successfully on code commit 68030e680a5edbb72ce79bf495c6552b13f289a2: server syntax, Worker syntax, the existing Worker suite, and production build all passed.
- Storage run 250 (52354329148) on test commit e086feecac6ef6b26efd28bed8247f3b696744ea has passed server syntax, Worker syntax, and the expanded Worker test suite including the new inventory/delete concurrency regression. Its production build was still running at the last check.
- Storage run 252 (52354389932) and run 254 (52354442287) were also running due subsequent documentation/progress commits; these commits do not change runtime code. Await final build conclusion for run 250 before declaring the latest source/test state fully green.
- PR #87 refreshed to mergeable=true; all three stacked PRs remain open, draft, and unmerged.


## 2026-12-28 — Backblaze version-ledger foundation

- Rechecked the latest PR #87 head and CI. Storage workflow run 251 and general CI run 840 passed on the concurrency regression test commit; storage workflow run 253 and general CI run 841 passed on the reconciliation documentation commit. PR #87 remains draft, open, unmerged, and mergeable.
- Started the version-aware B2 accounting work. Added migration `0007_storage_object_versions.sql` with a durable per-version ledger keyed by bucket, object key, and provider version ID. It records full stored bytes for every retained non-delete-marker version and tracks delete markers separately as zero-byte metadata.
- Updated `docs/STORAGE_RECONCILIATION.md` with the accounting invariants and rollout boundary. The migration is schema-only: it does not backfill provider versions, change usage counters, enable B2 overwrite/delete, or touch production.
- B2 overwrites and name-only deletes remain HTTP 409. This is intentional until paginated version inventory is staged and compared by exact version IDs, B2 PUT responses persist their provider version IDs, and version-specific delete/reconciliation is implemented and tested.
- PR #87 remains on `feature/storage-hardening`; no merge, production migration, Worker deployment, D1 mutation, provider inventory scan, provider object mutation, Render deployment, DNS change, or secret change was performed.
- Next: implement version-aware B2 inventory staging and exact-set reconciliation; add B2 version-specific upload finalization and delete state machine; test multiple versions, delete markers, pagination, ambiguous deletes, and capacity accounting; then run storage CI and update this log again.


## 2026-12-28 — B2 inventory parser and staging foundation

- Confirmed storage workflow run 258 (52355136944) passed all steps: server syntax, Worker syntax, Worker test suite, and production build. PR #87 refreshed to mergeable=true and remains draft/open/unmerged.
- Added migration 0008_storage_version_inventory.sql, a scan-scoped staging table keyed by scan ID, bucket, object key, and provider version ID. It is preparatory; current Worker code does not yet write staged pages into it.
- Updated the B2 ListObjectVersions XML parser to enumerate both Version and DeleteMarker entries, require each key/version ID, validate sizes, and capture ETag/latest/last-modified metadata. Delete markers count as version records but contribute zero stored bytes.
- Updated the B2 pagination regression fixture to include a delete marker and assert that provider inventory does not incorrectly verify against the legacy one-row-per-key ledger.
- Commits: 0a00e286cd16e94bb8fe1ef6141d3b6341bbb65b (staging schema); abe1be62d6cc73267e5d124467671cb89b66847e (parser); 5bc6caf6be5c1122e61a2a5fa6171fd8f347b577 (regression test).
- Exact-set inventory reconciliation is not complete: provider pages are not yet staged and final inventory still uses legacy aggregate count/bytes. B2 remains fail-closed for overwrite/delete; do not apply migrations 0007/0008 or deploy production until the complete workflow is implemented and explicitly approved.
- Next: persist every B2 page into staging under scan ID; compare exact provider version IDs and metadata against durable version ledger; add provider-version ID capture to B2 PUT finalization; implement version-specific delete and reconciliation; test pagination, delete markers, ambiguous outcomes, and capacity accounting.


### B2 parser syntax correction — 2026-12-28
- Rechecked PR #87 head `1f991133c36d5f3b109ab4c1d2a593661565b341` and storage workflow run 269 (`52355936331`). General CI run 847 (`52355936339`) passed; storage workflow failed at Worker syntax validation because the B2 Version/DeleteMarker parser regex was double-escaped.
- Corrected the parser expression in `workers/medidocs-storage-gateway/worker.js`; commit: `306f5118b19a6f67ab300c5be9a16073e054cd64`.
- PR #87 was open/draft and reported mergeable=true before this correction. A fresh storage workflow result for the correction has not yet been observed.
- B2 upload finalization still does not capture `x-amz-version-id`; inventory page entries are still not staged and exact-set reconciliation remains incomplete. B2 overwrite/delete remain fail-closed.
- No production migration, Worker deployment, D1 mutation, provider inventory scan, provider object mutation, Render deployment, DNS change, or secret change was performed.
- Next: verify the parser correction in storage CI; implement scan-scoped page staging and exact key/version-ID comparison against migration 0007's durable ledger; then capture B2 PUT version IDs and implement version-specific delete/reconciliation with regression tests.


### B2 exact inventory staging and upload version ledger — 2026-12-28
- Implemented scan-scoped staging of every Backblaze `Version` and `DeleteMarker` page into `medidocs_storage_version_inventory`, including the final page. Each staging insert is idempotent on (scan ID, bucket, key, provider version ID); the final page uses a guarded `__finalizing__` cursor before exact reconciliation.
- B2 inventory finalization now compares the complete provider version set against `medidocs_storage_object_versions`, checking provider-only/mismatched rows, ledger-only rows, size, delete-marker state, count and bytes. Aggregate equality alone cannot verify B2.
- New B2 uploads now require `x-amz-version-id` and insert the exact provider version into the durable version ledger in the same D1 batch as object finalization, capacity accounting and audit logging. If the provider accepted an upload but omitted the version ID, the object remains pending and its reservation is retained.
- Updated `docs/STORAGE_RECONCILIATION.md` with the implemented behavior and remaining boundary.
- Commits: `5710926723f62fdb1805dc9121ee59a0da87e5be` (page staging and exact comparison); `c6af78e6b4790dce7656c8311c7d136bacf8d90a` (final-page staging/finalization guard); `d70c1f13698cf64b53b8e1718ac4d94eb7cc0c6a` (staging regression test); `f3e34f97b18b1a6e0c2d37dbd83bc01e80591644` (align staging SQL with migration 0008); `d151b7b5665143edb90d142502bf393923afcf60` (B2 upload version capture and atomic ledger insert); `703bfcca757e7c8e0490a9ac56328cfddf5760ae` (documentation).
- Storage workflow run 281 (`52357007288`) and general CI run 853 (`52357007243`) are in progress. At the last check, both were still installing dependencies; no syntax/test/build result for these changes is yet confirmed.
- PR #87 remains draft/open/unmerged on `feature/storage-hardening`; current head at this update is `703bfcca757e7c8e0490a9ac56328cfddf5760ae`. No production migration, Worker deployment, D1 mutation, provider inventory scan, provider object mutation, Render deployment, DNS change or secret change was performed.
- Remaining: add version-specific B2 deletion with pending-delete state and safe exact-version reconciliation; add successful B2 upload ledger and exact-match inventory regression coverage; verify both CI workflows; then review migration order and parent PRs #85/#86. B2 overwrite/name-only delete remain HTTP 409.


### B2 historical-version deletion and reconciliation — 2026-12-28
- Added exact-version deletion for noncurrent B2 versions only: `DELETE /v2/object?key=<key>&versionId=<provider-version-id>`. The gateway requires a matching ready ledger row, marks it `pending_delete`, sends S3 DeleteObject with the exact `versionId`, and decrements bucket usage only after confirmed provider deletion.
- Latest-version deletion and name-only deletion remain blocked so the logical current object cannot silently become inconsistent or a delete marker can never be mistaken for physical deletion.
- Added authenticated `GET/POST /v1/admin/version-deletion` reconciliation. It checks the exact provider version with a version-specific HEAD; absence finalizes and releases bytes, presence rolls the version back to ready, and ambiguous state leaves bytes charged.
- Added regression tests for exact historical-version deletion and latest-version refusal. Updated the storage runbook with API and reconciliation behavior.
- Commits: `b312af83add36383d30aba3c5c53d1de10f8c076` (version deletion/reconciliation); `2da64dd3ea7ac1d10caa543b403166f9e2954fed` (version deletion tests); `1570b5d35e3a2252452b2f3b8e1bdc8e671a3616` (runbook); `516609388e4213d937965be249e001a5a6d1e8d8` (R2 inventory response compatibility); `12f8ad30dd37e10468bd0afdb03286d113d123a6` (inventory test mock corrections).
- Storage workflow run 286 (`52357138856`) failed 3 tests: two R2 inventory test-mock/response-shape mismatches and one B2 test assertion that looked for a bound sentinel in SQL text. Those were corrected in commits `5166093` and `12f8ad3`. Runs 288/289 and 291/292 were still in progress at last inspection; run 293 was queued. No passing result for the latest code is claimed.
- PR #87 remains draft/open/unmerged. No production migration, Worker deployment, D1 mutation, provider inventory scan, provider object mutation, Render deployment, DNS change or secret change was performed.
- Next: confirm storage CI after the mock corrections; add regression coverage for successful B2 upload version-ledger insertion and ambiguous version-delete reconciliation; review SQL migration ordering and exact version state semantics. Do not enable B2 overwrite or latest-version deletion until separately designed and tested.


### B2 upload/delete follow-up and inventory serialization — 2026-12-28
- Added a successful B2 upload regression test asserting the returned `x-amz-version-id` is persisted in the fourth statement of the atomic finalization batch. The latest run for this new test has not completed yet.
- Tightened inventory scan start: both the preflight and atomic D1 transition now reject scans while any B2 version is `pending_delete`. This prevents an ambiguous provider deletion from racing an inventory scan. Added a regression assertion and documented the guard.
- Corrected earlier CI-discovered test-only issues: R2 inventory response fields retain their documented camelCase shape; paginated R2 test mocks now persist cursor changes from the atomic D1 batch; B2 finalization sentinel assertion checks bound SQL arguments.
- Storage run 295 (`52357322196`) passed Worker syntax and all 30 Worker tests; production build was still running at last inspection. This run covers the code through commit `12f8ad30dd37e10468bd0afdb03286d113d123a6`, before the successful-upload test and pending-version scan guard. Storage run 300 (`52357451294`) is validating the successful-upload test; it was still in dependency installation at last check. Latest commits `e83756b2a26b9962a1b77b46fe6cd8d0b7d8060d`, `b6e078830d67411b35257b7fc93b02d93b9d3b5b`, and `6b134037ff697d0a856e06f65d05e848ad2f45cf` are awaiting fresh workflow confirmation.
- PR #87 remains draft/open/unmerged. No production migration, Worker deployment, D1 mutation, provider inventory scan, provider object mutation, Render deployment, DNS change or secret change was performed.
- Next: verify current storage and general CI; add tests for ambiguous version-delete reconciliation (HEAD absent/present/unknown); inspect all B2 version ledger accounting transitions and migration dependencies before considering production approval.


### CI update — 2026-12-28
- Storage workflow run 300 (`52357451294`) passed server syntax, Worker syntax, and the complete Worker test suite, including successful B2 upload version-ledger persistence and exact historical-version deletion. Its production build step was still running at the latest check.
- General CI run 862 (`52357451419`) was still in progress at the latest check. The newer inventory-scan guard commits and their regression assertion have separate runs 301–305 in progress/queued; do not infer their result from run 300.
- Current branch remains `feature/storage-hardening`, PR #87 draft/open/unmerged. Production remains unchanged.


### Final verification checkpoint — 2026-12-28
- General CI run 862 (`52357451419`) completed successfully: dependency install, lint, production build, and build-output verification all passed.
- Storage run 305 (`52357582239`) passed server syntax, Worker syntax, and the full Worker test suite on the latest inventory-guard/docs head; its production build was still in progress at the last inspection.
- PR #87 refreshed to mergeable=true, but remains draft, open, and unmerged. Latest head before this progress-only commit: `7b6e7d97553a1e68a4080a344b879b0f53a0b84f`.
- No production migration, Worker deployment, D1 mutation, provider inventory scan, provider object mutation, Render deployment, DNS change or secret change was performed.
- Next: confirm storage run 305's build result, add deeper pending-version reconciliation tests for provider HEAD present/absent/ambiguous, and review the stacked PR chain (#85 → #86 → #87) before any deployment discussion.


## 2026-12-28 — B2 version-deletion reconciliation regression coverage

- Rechecked PR #87 head `7bedeca38615adf1af08864df898ee2b12a73aeb`: storage workflow run 312 and general CI run 868 both passed.
- Added regression coverage for exact-version reconciliation: provider HEAD 404 finalizes deletion and releases bytes; HEAD 200 restores the version to ready without releasing bytes; inconclusive HEAD preserves pending state and does not change accounting.
- Hardened exact-version deletion so stored credentials are decrypted before the D1 pending-delete transition. A vault/decryption failure now returns 503 without creating a stuck pending deletion or contacting B2.
- Added a regression test proving malformed/unavailable stored credentials cause no state transition and no provider request.
- Updated the storage runbook to state that version-specific deletion and reconciliation are implemented; older "not implemented" statements are superseded.
- Commits: worker fix `c0cbc35fc870e60b2c17e2d05c9aa5ac2fe6f5b5`; reconciliation tests `d7087d8ffa3709fd47422568aaca27855a14a1f7`; runbook `001844b5b2d0a649a70dcc665013f89a6cd4d9f8`.
- Current branch: `feature/storage-hardening`; PR #87 remains draft/open/unmerged. No production migration, Worker deployment, D1 mutation, provider inventory scan, provider object mutation, Render deployment, DNS change, or secret change was performed.
- Next: verify CI for the new head; review the full stacked PR chain (#85 → #86 → #87), including migrations 0003–0008 and their compatibility; keep production unchanged pending explicit approval.


## 2026-12-28 — Corrected reconciliation test syntax; CI rerun

- The first CI attempt on commit `baa7dbf79b92383198fa23117925e82081ed481e` exposed a syntax error in the newly added test fixture (the Worker syntax check passed; the test module parser failed before executing tests). Corrected the fixture's object/method braces in `workers/medidocs-storage-gateway/worker.test.mjs`.
- Correction commit: `c31512fd98d4983c2faa50559be2590601869e43`.
- Fresh storage workflow run 320 (`52359572075`) is in progress; general CI run 871 (`52359572010`) is queued/in progress. Do not claim test or build success until completed.
- Migration review: 0003 defines account/bucket/object/event tables; 0004 adds pending upload metadata; 0005 adds fail-closed inventory state and resumable cursors; 0006 adds upload/delete operation discriminator; 0007 adds retained B2 version ledger; 0008 adds scan-scoped B2 version staging. 0007/0008 reference tables introduced by 0003 and should be applied strictly after 0003. The storage branch depends on parent PR #86 (which depends on #85); required order remains #85 → #86 → #87.
- PR #85 and #86 remain draft/open/unmerged and currently report mergeable. PR #87 remains draft/open/unmerged and currently reports mergeable. Its description still contains earlier B2 wording that predates the version-ledger implementation and should be reconciled before review/merge.
- No production migration, Worker deployment, D1 mutation, provider inventory scan, provider object mutation, Render deployment, DNS change, or secret change was performed.
- Next: verify storage run 320 and general CI 871; update PR #87 description so it accurately describes current B2 version ledger constraints; continue migration and endpoint review before seeking production approval.


## 2026-12-28 — B2 reconciliation CI and migration-stack review

- Rechecked PR #87 current head `2b84483e12eac5e49c0295c490fddfbe39873270`. Storage feature workflow run 52359671903 completed successfully; general CI run 52359671619 completed successfully. Both jobs report success on this head.
- Rechecked PRs #85, #86, and #87: all remain open, draft, unmerged, and currently report mergeable=true. Required stack order remains #85 → #86 → #87.
- Reviewed migrations 0003–0008 on the feature branch. Migration 0003 creates the account/bucket/object/event base tables; 0004 adds pending-upload metadata; 0005 adds fail-closed inventory and resumable scan state; 0006 adds upload/delete operation discriminator; 0007 adds durable B2 provider-version rows; 0008 adds scan-scoped version-inventory staging. Migrations 0004–0008 depend on the tables introduced by 0003 and must be applied after 0003, in numeric order.
- Found stale statements in `docs/STORAGE_RECONCILIATION.md` that still described B2 version-history cleanup and exact-version reconciliation as unimplemented. Corrected those passages to reflect the implemented exact noncurrent-version deletion, upload version capture, and pending-delete reconciliation. Latest documentation commit: `a754d1e41f504b77956e282f6e79f7aae73af2d2`.
- No production D1 migration, Worker deployment, D1 mutation, provider inventory scan, provider object mutation, Render deployment, DNS change, or secret change was performed.
- Next: run both workflows against the documentation-only head; inspect PR #85/#86 changed code and migration compatibility as a full stack; keep all PRs draft and production unchanged pending explicit approval.


## 2026-12-28 — Latest-head CI and storage-stack review

- Latest PR #87 head: `2b84483e12eac5e49c0295c490fddfbe39873270`. PR #87 remains draft/open/unmerged and reports mergeable=true.
- Storage workflow run 322 (`52359671903`) completed successfully: dependency install, server syntax, Worker syntax, complete Worker test suite, and production build all passed.
- General CI run 872 (`52359671619`) completed successfully: dependency install, lint, production build, and build-output verification all passed.
- Parent PR #85 head `b1425c12871225cb3cdaa9077427fdd14cdaef8a` has successful CI run `52348289223`; parent PR #86 head `97796d88769e693e7b22f788056d20ddb599381a` has successful CI run `52333456208`. Both remain draft/open/unmerged and report mergeable=true. Stack order remains #85 → #86 → #87.
- Reviewed migrations 0003–0008 on the current branch. 0003 creates account/bucket/object/event parents; 0004 adds pending upload metadata; 0005 adds fail-closed inventory and resumable scan state; 0006 distinguishes upload/delete pending operations; 0007 adds retained B2 version ledger; 0008 adds scan-scoped version inventory staging. The FK dependencies are ordered correctly in the intended sequence, with 0003 before 0007/0008. The 0007 ledger intentionally has no automatic historical backfill; unverified provider versions must remain unavailable until exact inventory reconciliation.
- Important operational constraints remain: production currently lacks the multi-account schema; do not apply migrations piecemeal or treat legacy zero usage counters as proof of empty buckets. Full provider inventory and exact B2 version reconciliation must precede allocation.
- No production migration, Worker deployment, D1 mutation, provider inventory scan, provider object mutation, Render deployment, DNS change, or secret change was performed.
- Next: review the complete PR #85/#86/#87 diff for cross-branch integration and deployment prerequisites; retain draft status until the full stack has been reviewed and the operator explicitly approves any production changes.



## 2026-12-28 — Storage PR stack integrated into migration branch

- Flattened the former stacked PR targets onto `migration/cloudflare-d1` without rewriting or force-pushing any feature branch.
- Merged PR #85 (R2 + Backblaze B2 gateway) into `migration/cloudflare-d1`: merge commit `e56fb677bd47c5b49942eaa4da210fd00e758ca8`.
- Merged PR #86 (multi-account storage ledger/admin dashboard) into `migration/cloudflare-d1`: merge commit `0bd62434ea994ee8dfd41b744560736f5b8dfa75`.
- Merged PR #87 (storage hardening, inventory reconciliation, B2 version ledger, CDN route and tests) into `migration/cloudflare-d1`: merge commit `ab1cc85d6039d5580223a45bbad896aa1cb0fa2e`.
- Verified all three pull requests are closed with `merged=true`. The final integration order was #85 → #86 → #87.
- CI evidence on the merged feature heads: PR #85 CI run `52348289223` passed; PR #86 CI run `52333456208` passed; PR #87 storage feature checks `52359989822` and general CI `52359990030` passed. These checks were run before the final base retarget/merge operations; no new post-merge workflow result is claimed here.
- The complete migration sequence 0003–0008 is now present on `migration/cloudflare-d1`; apply only after separate production approval and a reviewed operational rollout. Inventory verification is still a prerequisite before multi-account allocation.
- No production D1 migration or mutation, storage Worker deployment, Render deployment, provider inventory scan, provider object mutation, DNS change or secret change was performed. No live CDN cache verification was performed.
- Next: run/confirm CI on the final `migration/cloudflare-d1` head; perform a staging rollout and controlled R2/B2 upload/read/range/CDN tests; then separately plan production migrations and deployment with explicit approval.



## 2026-12-28 — Integration-branch CI enablement and rollout safety audit

- Re-read this progress record and inspected the merged `migration/cloudflare-d1` branch, Cloudflare account, production D1 schema, deployed Worker, and Render service before continuing.
- Confirmed the live storage Worker `medidocs-storage-gateway` is still the legacy deployment: its source exposes `/health`, `/v1/usage`, and `/v1/object`; it does not contain the merged registry, inventory, version-ledger, reconciliation, or public CDN routes.
- Confirmed production D1 `medidocs-production` has only the legacy `medidocs_storage_usage` table among `medidocs_storage_%` tables. Migrations 0003–0008 are not applied.
- Confirmed Render service `MediDocs` remains configured for branch `main`; latest observed live deploy still runs commit `1460028dcfdad04ab64726f3f6951567bc1b2dd8`. No preview service was found for MediDocs.
- No separate staging D1 database or staging storage Worker was found in the Cloudflare account. Therefore production resources must not be used as a staging test target.
- Found that the general CI workflow only triggered pushes to `main`, and the storage test workflow only triggered pushes to the two feature branches. Updated both workflows to run on pushes to `migration/cloudflare-d1`:
  - `.github/workflows/ci.yml` commit `a0d0ec3fe098d2d5c95d16fdcb935e1cae79a965`.
  - `.github/workflows/storage-feature-checks.yml` commit `d612405add9fec9e34b28dd774da6055e1dfe396`.
- At the time of this log update, GitHub's workflow-run lookup returned no push runs for the latest workflow commit; do not report the final integrated-branch CI as passed until fresh runs are visible and completed successfully.
- No production D1 migration or mutation, Worker deployment, Render deployment, provider inventory scan, provider object mutation, DNS change, or secret change was performed.
- Next: verify both workflows start and pass on the integration branch; provision a genuinely isolated staging D1 database and staging Worker configuration before any migration or provider tests; then run the controlled R2/B2 and CDN test matrix against staging only.



## 2026-12-28 — Integrated-branch CI execution

- The workflow trigger updates are active. GitHub Actions now starts both workflows on pushes to `migration/cloudflare-d1`.
- Latest integrated-branch head at this check: `61d82e134a3e0431855e7ce5bc9bb82bfca79375`.
- General CI run `52361244906` (run 878): dependency installation and ESLint completed successfully; production build was still running at the last check.
- Storage feature checks run `52361244882` (run 330): dependency installation, server syntax, Worker syntax, and the complete Worker test suite completed successfully; production build was still running at the last check.
- Earlier workflow runs on the intermediate workflow commits `a0d0ec3fe098d2d5c95d16fdcb935e1cae79a965` and `d612405add9fec9e34b28dd774da6055e1dfe396` were also observed in progress. Final branch validation is not yet marked complete.
- Production remains untouched. Staging remains blocked on provisioning isolated D1/R2/Worker resources and configuring staging-only credentials; no production resource will be repurposed as staging.



## 2026-12-28 — Isolated EU staging environment provisioned

- Created Cloudflare D1 database `medidocs-staging` in EU jurisdiction, primary region EEUR; database ID `5e9c0806-b812-4416-84c4-52d7d2c9483a`. Read replication is disabled.
- Created EU-jurisdiction R2 bucket `medidocs-staging-files`. Confirmed its object listing is empty.
- Applied storage migrations 0003–0008 to staging D1 only. Verified tables: `medidocs_storage_accounts`, `medidocs_storage_buckets`, `medidocs_storage_events`, `medidocs_storage_objects`, `medidocs_storage_object_versions`, and `medidocs_storage_version_inventory`.
- Updated only the staging seed registry row `r2-primary-bucket` to reference `medidocs-staging-files`. Both seeded storage buckets remain `inventory_status='pending'`; B2 account remains paused. No bucket was manually marked verified.
- Deployed Worker `medidocs-storage-gateway-staging` from the exact integration-branch Worker source. It is bound to the staging R2 bucket (EU jurisdiction) and staging D1 database. Its workers.dev subdomain is enabled with preview URLs disabled.
- Configured independent staging secrets `MEDIDOCS_STORAGE_SECRET` and `MEDIDOCS_STORAGE_VAULT_KEY`; secret values are not stored in Git or this progress file. No production B2 credentials are attached to staging, and no B2 staging bucket/credentials have been provisioned.
- Cloudflare API confirms the staging Worker has both resource bindings and both secret bindings. The direct web fetch client could not load the workers.dev health URL, so runtime health is not yet considered independently verified.
- Added a staging-only health smoke test to `.github/workflows/storage-feature-checks.yml`; it checks D1/R2 bindings and both secrets are present, and asserts Backblaze credentials are absent. The workflow run for commit `cd7cd08e8d454dcddcdee97b7c362ba2754f6eb6` was queued/in progress at the last check; do not mark the smoke test passed until its run completes successfully.
- General CI and storage checks on previous integrated head `69ec74359ced29b976970fcf1be712e77b785ac9` both passed (runs `52361476058` and `52361476049`). New CI and staging smoke test runs on `cd7cd08e8d454dcddcdee97b7c362ba2754f6eb6` are pending/running.
- No production D1 mutation/migration, production Worker deployment, Render deployment, production provider inventory scan, production object mutation, DNS change or production secret change was performed.
- Next: confirm the new staging health smoke test passes; perform a staging R2 inventory scan through the authenticated admin endpoint and verify the empty staging bucket; then test small upload, read, range, public/private visibility, stale URL rejection, and CDN cache behavior. B2 remains untested until a separate staging B2 bucket and staging-only credentials are available.



## 2026-12-28 — Staging health smoke test passed

- Confirmed the staging Worker is deployed at 100% on its workers.dev subdomain and has the expected EU R2 and staging D1 bindings.
- The storage feature workflow's staging smoke test passed on commit `cd7cd08e8d454dcddcdee97b7c362ba2754f6eb6`, run `52362216386`. It successfully fetched `/health`, confirmed R2 and D1 bindings plus both staging secrets, and confirmed Backblaze credentials are absent.
- General CI also passed on that same commit, run `52362216420`, including lint and production build.
- Confirmed staging R2 bucket `medidocs-staging-files` has zero provider objects; staging D1 has zero object and version ledger rows. Both inventory statuses remain pending by design; no manual verification flag was set.
- Progress update commit `8e61c03610a24a72fef8826605fc2eb7814df26b` triggered fresh CI runs `52362316912` and `52362316945`; at this checkpoint their production build steps were still running. Earlier full checks including the staging smoke test are green.
- Next: use the authenticated staging admin inventory endpoint to reconcile the empty R2 bucket, then run isolated staging upload/read/range/public-cache tests. Do not mark the bucket verified by direct SQL; use the Worker's inventory workflow. B2 remains pending until isolated B2 credentials and bucket are provisioned.



## 2026-12-28 — Staging inventory execution boundary

- Rechecked staging D1: R2 account is active; bucket `r2-primary-bucket` maps to `medidocs-staging-files`, is enabled, has zero reserved bytes, no pending objects/versions, and remains `inventory_status='pending'`. D1 object and version ledgers are empty.
- Confirmed Cloudflare R2 bucket object listing is empty from the account-level inventory check performed earlier. This is not substituted for the Worker's required authoritative inventory reconciliation.
- The authenticated inventory endpoint requires `Authorization: Bearer MEDIDOCS_STORAGE_SECRET`. The Cloudflare connector's execution environment is restricted to the Cloudflare API host and explicitly blocks requests to the Worker hostname; therefore it cannot invoke this endpoint directly.
- Tested a temporary staging-only Cron Trigger approach by uploading a temporary `scheduled` handler and a one-minute schedule. The D1 scan state did not change during the verification window, so no successful scheduled invocation is claimed.
- Reverted the staging Worker to the exact repository `worker.js` source, retained the staging-only R2/D1 bindings and two independent secrets, and removed the temporary Cron Trigger. Verified deployed handlers are back to `fetch` only and the schedule list is empty.
- No production resources were changed. No staging objects were uploaded or deleted. No bucket was manually marked verified.
- CI on progress commit `222c2a0b5862f96a543f9445fdf5c1ac23267040` passed: general CI run `52362487951` and storage feature checks run `52362487944`.
- Next: pursue a secretless, internally scheduled staging inventory execution path only if it can be reliably triggered and observed; otherwise leave the inventory gate pending and continue with code review. Do not ask the operator to paste or manually enter secrets, and do not bypass the inventory gate using direct SQL.


## 2026-12-28 — Secretless continuation and D1 migration PR CI repair

- Operator declined further manual secret entry. Agreed workflow: no more requests to paste, reveal, or manually enter service secrets. Do not weaken authentication or mark inventory verified by direct D1 mutation. Continue independent repository review and investigate only a reliable, internally authenticated/scheduled staging inventory path.
- Reconfirmed staging R2 bucket `medidocs-staging-files` remains empty, its D1 object/version ledgers remain empty, and `inventory_status='pending'`. The previous temporary Cron Trigger experiment did not produce a verified scan and was fully reverted; no claim of inventory completion.
- Reviewed open draft PR #88 (`migration/d1-resource-read-api`, head `b0da2b966c340cb3532aae2f723a6518e188a52b`) and its latest CI failure. Failure was isolated to ESLint `no-control-regex` warning at `server/routes/resources.js:142`, causing the zero-warning lint gate to fail before build/tests.
- Replaced the control-character regex with equivalent explicit character-code validation and committed to PR branch: `b8cfb0554617b6563f7f52ec6c0da4232eebb444`. Branch ref confirms this is the current PR head. No CI run has yet appeared for this commit; the previous failure on the old head is not evidence that the fix passes.
- Reviewed D1 gateway auth: protected POST endpoints require the server-side `MEDIDOCS_D1_SECRET`; public GET `/health` only reports service/database binding presence. Server D1 client attaches the bearer secret server-side. No production service or secret was changed.
- Current integration branch remains `migration/cloudflare-d1`; production Render service remains on `main`. No production deployment, D1 mutation, storage Worker deployment, provider object mutation, or CDN/DNS change occurred.
- Next: obtain CI validation for PR #88's corrected head, continue review of payment/document authorization and Firestore-to-D1 data compatibility, and continue the staging inventory path without operator credential entry. Keep PR #88 draft and do not merge/deploy until functional migration checks and reconciliation are complete.

## 2026-12-28 — Secretless staging review and PR #88 validation check

- Re-read this project log and rechecked draft PR #88. It remains open and unmerged, based on `migration/cloudflare-d1`; its current head is `b8cfb0554617b6563f7f52ec6c0da4232eebb444` (the ESLint control-character validation fix).
- Re-inspected the staging storage Worker source. `POST /v1/admin/inventory` remains protected by a constant-time bearer-secret comparison against the staging Worker secret. The Cloudflare connector can call only the Cloudflare API host, not the Worker hostname. The connected Browser session could not be invoked, so no already-authenticated browser route was available for inspection.
- Reviewed the integration-branch storage workflow. It only performs a public staging `/health` smoke test and does not have a configured authenticated inventory invocation. GitHub's check-runs and commit-status endpoints currently return zero checks/statuses for PR #88's corrected head; CI has not yet started or reported a result for that commit. No repository secret values or secret-management endpoints were accessed.
- Conclusion: no verified secretless path currently exists to invoke the protected staging inventory endpoint. Keep `medidocs-staging-files` inventory status pending; do not weaken the endpoint, add a public admin route, directly update D1 verification state, or revive the ineffective Cron experiment. No secret prompts will be sent to the operator.
- No production resources, production D1, production Worker, Render service, DNS, credentials, or provider objects were changed. No staging objects were uploaded or deleted.
- Next: continue independent PR #88 review and wait for/obtain its CI validation; only revisit staging inventory if a safe, already-authorized execution path becomes available. Keep PR #88 draft and do not merge or deploy until functional migration checks and reconciliation are complete.

## 2026-12-28 — PR #88 payment-transition review

- Continued independent review of draft PR #88 after confirming there is no safe existing path for staging inventory invocation.
- Found a payment state-integrity issue in `server/routes/payments.js` and `cloudflare/d1-worker.js`: approval batches a conditional payment update followed by a user activation update, but only returns a conflict if either statement reports zero changes after the batch has executed. A zero-change second statement does not itself roll back the first update, so the payment can become approved without the corresponding user activation. Decline similarly checks only the payment update result and does not require the user pending-payment marker cleanup to succeed.
- This can produce inconsistent payment/subscription state under missing or stale user rows/markers or concurrent updates. Treat payment approval/decline atomicity as a merge blocker until both record transitions are guarded as one consistent state transition and regression-tested for partial/concurrent cases.
- No production payment records or D1 data were touched. No code change was made to PR #88 during this review; the finding is recorded for targeted remediation and test coverage before merge.
- PR #88 remains draft at head `b8cfb0554617b6563f7f52ec6c0da4232eebb444`; GitHub currently reports no check-runs or commit statuses for that head. The progress-log commit from this session also has no CI run yet.
- Next: repair payment approval/decline transition guards and add regression tests on the PR branch; then run the full CI/build and end-to-end migration checks. Keep staging inventory pending until a secure authenticated execution path is available.

## 2026-12-28 — Payment submission duplicate-race fix on PR #88

- Reassessed the earlier payment approval/decline finding against Cloudflare D1's documented `batch()` semantics. The approval batch is transactional; its first payment update is conditional on the target user row existing, and the second update targets that same row after the payment state transition. The decline cleanup is intentionally conditional on the user's pending marker matching the declined payment, consistent with the previous Firestore behavior. The prior claim that these paths necessarily permit partial payment/user transitions was overstated and is withdrawn; no change was made to those paths based on that claim.
- Found and fixed a distinct concurrent-submission race in PR #88: two requests with the same payment reference could race past the Express preflight lookup; the second insert would hit `ON CONFLICT DO NOTHING`, then the user update could match the first request's existing pending payment and incorrectly return success.
- PR #88 head branch `migration/d1-resource-read-api` now adds a fresh server-generated `d1SubmissionMarker` to each payment insert and requires the subsequent user pending-marker update to match that exact marker. If the insert was ignored (duplicate reference or other failed eligibility condition), the user update matches zero rows and the existing 409 conflict response is returned. The marker is generated inside the D1 Worker and is not supplied by the client.
- Fix commit: `19c4be4f1dcaefb8e8711da87d5639b492c80c35`. PR #88 remains open and draft. GitHub has not yet reported a CI run or commit status for this head; no test result is claimed yet.
- No production records, production D1, production Worker, Render service, credentials, DNS, or provider objects were changed. No staging inventory state was bypassed; staging inventory remains pending.
- Next: verify CI for the new PR head and continue reviewing D1 migration routes for authorization, consistency, pagination, and legacy-data compatibility. Keep PR #88 draft and do not merge/deploy until required CI, representative integration tests, and Firestore-to-D1 reconciliation are complete.

## 2026-12-28 — PR #88 document authorization and resource-read review

- Re-read the integration progress record and inspected PR #88 head `19c4be4f1dcaefb8e8711da87d5639b492c80c35`. PR #88 remains open, draft, and unmerged.
- Integration-branch CI has now completed successfully on progress commit `29f94987448a90bb4d7604feeb20331e39eae817`: general CI run `52369609689` and storage feature checks run `52369609272`. These runs do **not** validate PR #88 head `19c4be4...`; GitHub still reports no pull-request workflow runs for that SHA.
- Reviewed the document-content flow: Express verifies the Firebase ID token, rejects anonymous accounts, derives the UID and administrator status from the verified token, and calls the D1 gateway using the server-only gateway secret. The D1 Worker access route validates the resource path, checks document existence/deleted state, enforces banned-account and premium-subscription rules, and applies the three-free-view limit transactionally. Private document bytes are streamed by the authenticated Express route with `Cache-Control: private, no-store`. The temporary Office-viewer token is HMAC-signed, expires after ten minutes, and is only issued after the document access check.
- Identified a **potential resource-link disclosure / authorization bypass** that needs remediation before merge: the new unauthenticated `GET /api/resources/collection` and `GET /api/resources/index` routes serialize full D1 document data via `asData` / object spreading. Resource documents can therefore expose raw provider fields such as `fileUrl`, `filePath`, `downloadUrl`, `sourceUrl`, or equivalent links to anonymous callers, outside the authenticated `/api/document/content` gate and its free-view/premium checks. This is a confirmed metadata exposure; whether every exposed provider link is directly usable depends on the provider's share permissions. Do not treat the content proxy as a complete authorization boundary while raw links remain in public catalogue responses.
- No code change was made during this review because the frontend's complete dependency on resource metadata fields must be mapped before introducing a safe public projection. Next: identify fields required by course/semester/unit/document listing UI, redact provider/source URLs and other non-public fields from public resource responses, and ensure document opening always uses the authenticated content proxy. Add regression tests proving anonymous catalogue responses contain no provider download links while authenticated document opening continues to work.
- Payment submission marker fix remains unvalidated by PR CI. Staging inventory remains pending; no secrets were requested, no auth bypass was attempted.
- No production deployment, production D1 mutation, production Worker change, Render deployment, DNS change, or provider object mutation occurred.

## 2026-12-28 — PR #88 public resource-link redaction

- Continued the document-access review and implemented a server-side public projection for resource documents. New `server/resource-sanitizer.js` removes source/download URL fields and nested `file` links from document records returned by the public resource collection and index endpoints. It retains document display metadata, document path, and an internal-use `requiresAuthenticatedContent` flag when a source URL existed.
- Updated `server/routes/resources.js` so both collection reads and the catalogue index use the sanitized projection for document rows. Resource collection/index/count responses now set `Cache-Control: no-store`.
- Updated the reader and download flow: redacted documents use their validated D1 document path to request `/api/document/content`; the existing Firebase-authenticated Express route still enforces registered-account, premium/free-view, and D1 document-access checks before streaming bytes or issuing a short-lived Office-viewer link. Direct provider URLs are no longer required in the public catalogue response.
- Added regression coverage in `server/resource-sanitizer.test.js` for top-level aliases, nested provider links, retained thumbnails/display metadata, and legacy non-URL storage paths. Added the Node test command to PR CI. A local Node 22 execution of the three sanitizer cases passed. GitHub has not reported workflow runs or commit statuses for the latest PR head yet, so CI is **not** claimed as passed.
- Bumped resource API query/cache schema to version 2, changed browser cache keys to v2, and explicitly discarded the prior latest-document and resource-index localStorage keys. This prevents old browser snapshots containing raw provider links from being reused as stale catalogue data.
- Latest PR #88 head: `2a90832ae31523af8c730f6d9ae29c27e8892845`. PR #88 remains open, draft, and unmerged. The integration-branch CI results recorded above do not validate this PR head.
- Remaining validation: CI lint/build and Node regression test; confirm all document-reader entry points preserve the authenticated proxy flow; test supported provider document opening, Office links, download, premium/free-view enforcement, and verify anonymous collection/index responses contain no source URL aliases against representative D1 data. Do not merge until those checks pass.
- Staging inventory remains pending. No secrets were requested, no authentication bypass was attempted, and no production deployment, D1 mutation, Worker change, Render deployment, DNS change, or provider object mutation occurred.

## 2026-12-28 — PR #88 follow-up security hardening

- Expanded regression coverage to exercise the actual public `/api/resources/collection` and `/api/resources/index` route handlers with a fake D1 client. Tests assert provider URL aliases and nested file URLs are absent and responses carry `Cache-Control: no-store`.
- Retired the unauthenticated `GET /api/icedrive/preview` resolver with HTTP 410. It previously accepted a public Icedrive share URL and returned a direct provider download URL without passing through the D1 document-access/free-view gate. Repository code search found no frontend call sites. The internal Icedrive resolver remains available only to the authenticated `/api/document/content` flow after D1 authorization.
- Latest PR #88 head: `2fdf4512a1f5eb5cb157cde91b646b96b0e28176`. PR remains draft/open/unmerged. Latest head has no GitHub Actions workflow runs or commit statuses reported yet; CI validation remains pending. The resource sanitizer logic's three base cases were executed locally under Node 22 and passed; the added route-handler tests have not yet been run by GitHub Actions.
- Integration-branch progress commit records the redaction, authenticated reader path, browser-cache invalidation, route retirement, regression tests, and remaining validation. No production service, database, Worker, DNS, secrets, or provider objects were changed.

- Additional hardening on PR #88: the `requiresAuthenticatedContent` flag is now always derived by the sanitizer from source-link metadata; any same-named field stored in the document record is discarded. The sanitized projection uses a null-prototype accumulator to avoid special-key prototype mutation. Added regression assertions for both cases. Latest PR head is `92481c65a8e1ed8321ba121ac6103548e1bd5209`; no PR workflow runs or commit statuses are reported yet.

- Compatibility correction during the redaction work: PR #88 retains legacy Firebase Storage document opening without publishing Firebase download tokens. The sanitizer now parses Firebase Storage object URLs into a bucket/object reference, removes the token-bearing URL, and emits server-derived legacy-storage metadata. The reader/download UI uses the Firebase Storage SDK under the signed-in user's Firebase identity; arbitrary source URLs continue through the authenticated D1 content proxy. Regression tests cover token removal and reject forged internal storage flags. A Node 22 check of the Firebase URL parser passed.
- The unauthenticated Icedrive resolver remains retired (HTTP 410); the internal resolver remains used only after document authorization. No production changes were made.

## 2026-12-28 — Live MediDocs / D1 / CDN readiness audit

- Audited the existing Render production service through the connected Render account. Service `MediDocs` (`srv-d6stefia214c73c8co3g`) is live at `https://medidocs.onrender.com`, configured to deploy branch `main`; latest live deploy is commit `1460028dcfdad04ab64726f3f6951567bc1b2dd8` (Dec 28). Pull-request previews are disabled. The Render service has D1-related environment-variable names configured (`MEDIDOCS_D1_API_URL`, `MEDIDOCS_D1_API_SECRET`, `MEDIDOCS_D1_DATABASE_ID`), but names being present does not establish that the running app uses them.
- Inspected production `main` source: `src/firebase.js` still initializes Firebase Firestore; `src/services/FirestoreService.js` imports Firestore client APIs and its resource/course data paths still read through Firebase/Firestore and `/api/resources/index`; `server.js` initializes Firebase Admin Firestore and its `/api/document/content`, `/api/resources/index`, and count routes use Firestore. No reference to the D1 gateway environment variables was found in the inspected production frontend/service/server files. Therefore the currently deployed website is **not wired to the D1 document gateway** despite the D1 environment variables existing in Render.
- Read-only Cloudflare production D1 audit confirms database `medidocs-production` contains 8,152 copied document rows plus its checkpoint record. The checkpoint reports `completed=false` and `updatedAt=2026-12-28T14:30:04.560Z`; migration is incomplete. There are 6,395 rows in the `documents` collection. Sample migrated documents contain both `fileUrl` and `filePath` fields.
- Production D1 schema currently contains only the legacy `medidocs_storage_usage` storage table; the newer storage account/bucket/object/version ledger tables required by the CDN feature are absent. Existing usage rows show R2 and Backblaze B2 at 0 used bytes each. Thus the migrated Firestore document records are in D1, but their file objects have not been migrated into the R2/B2 ledger by the inspected production state.
- Inspected the deployed production D1 Worker `medidocs-d1-gateway`: it is bound to the production D1 database and implements authenticated `/v1/documents/get`, `/v1/documents/list`, `/v1/documents/query`, and `/v1/documents/group` handlers, plus a public health response. This confirms the gateway exists, but the live Render app source does not call it.
- Inspected deployed production storage Worker `medidocs-storage-gateway`: it has R2 binding `MEDIDOCS_R2` to `medidocs-files`, D1 binding `MEDIDOCS_STORAGE_DB` to the production database, and B2 configuration. Its deployed source currently accepts `/v1/object` and `/v1/usage`; it does not contain the new `/v2/public-assets` route or Cache API logic. The CDN implementation remains undeployed.
- Direct outbound HTTP probes to Render and Worker hosts could not be completed from the current execution environment because DNS resolution is unavailable; the connected browser session also returned NOT_FOUND. This is a tooling limitation, not evidence that the public website is down. Infrastructure and source inspection above are the verified results; no live browser document-open or CDN cache-hit claim is made.
- No production deploy, D1 mutation, migration, Worker upload, cache setting, secret change, or DNS change was performed. Next safe path: complete the remaining Firestore export; finish and validate the D1-backed app integration and storage-object migration; apply/review the storage-ledger migrations on an isolated test database; then validate a staging deployment against D1 and the CDN Worker before authorizing any production cutover. Existing Render production remains on `main` and unchanged.

## 2026-12-28 — End-to-end CDN test feasibility check

- Followed up on the requested one-pass staging implementation. Confirmed the staging storage Worker `medidocs-storage-gateway-staging` is deployed with the `/v2/public-assets` CDN route and Cache API logic, and is bound to the existing staging R2 bucket and staging D1 storage ledger. This Worker is the existing staging Worker; no additional Cloudflare account or Worker was created.
- Read-only Cloudflare R2 API listing for production bucket `medidocs-files` returned an empty object list. This confirms there are currently no document binaries in the production R2 bucket to deliver through the CDN. The production storage usage ledger also reports zero used bytes for both R2 and Backblaze B2.
- The staging D1 database `medidocs-staging` contains the storage ledger tables only; it does not contain `firestore_documents` or the Firestore-to-D1 checkpoint. Its existing staging storage Worker therefore cannot serve the production migrated catalogue. The production D1 database contains 8,152 copied Firestore document rows, but its export checkpoint remains `completed=false`.
- The current staging storage Worker has a private authenticated `/v2/object` route and public cache-backed `/v2/public-assets` route. The public route checks D1 object visibility and state before cache lookup. Do not mark student/premium document objects public simply to make the CDN test pass: that would bypass MediDocs document authorization and subscription/free-view controls. A protected document CDN flow needs an authorization-preserving signed delivery design, not public asset URLs.
- The live Render service still deploys `main`, and the existing PR #88 is a draft targeting `migration/cloudflare-d1`; its latest head `69b0cdbab03e67b5e3bc7d74b5862f353df06911` has no reported GitHub Actions runs or commit statuses. No Render preview environment is enabled. Render environment-variable names include the existing D1 and storage gateway settings, but secret values are not readable through the connected audit tools and were not requested from the user.
- End-to-end staging cannot be truthfully completed from current state: there are no R2 document objects to fetch, the staging D1 has no migrated document catalogue, and there is no staging web service configured to use the staging Worker and staging database. No production service, database, Worker, secret, object, or DNS record was changed. Do not claim website-to-D1 document opening or CDN cache HIT verification until those prerequisites are completed.
- Safe next implementation sequence: finish the Firestore export; prepare an isolated staging document database/schema and copy/reconcile catalogue metadata; build a private signed CDN delivery path that preserves D1 document authorization and free-view enforcement; migrate eligible file binaries into R2 through the existing authenticated storage gateway; complete provider inventory verification; then deploy a staging app using the existing Render/Firebase configuration without exposing credentials and run browser-level catalogue, document-open, and CDN MISS/HIT tests. Keep production unchanged until all checks pass.


## 2026-12-28 — Production-target correction and live-state verification

### Target confirmed
- The requested target is the existing **production** MediDocs deployment, not a staging rollout.
- Production application: `https://medidocs.onrender.com`, Render service `srv-d6stefia214c73c8co3g`, deploy branch `main`.
- Render confirms automatic deploys from `main`; pull-request previews are disabled. Latest live deployment remains commit `1460028dcfdad04ab64726f3f6951567bc1b2dd8`.
- No staging service or staging database is being proposed as the target for this work.

### Production state rechecked (read-only)
- Render production environment contains D1 gateway variable names, but the live `main` application source still initializes and reads Firestore. Presence of environment-variable names is not proof of D1 integration.
- PR #88 (`migration/d1-resource-read-api`) remains draft/open, based on `migration/cloudflare-d1`, not `main`; head `69b0cdbab03e67b5e3bc7d74b5862f353df06911`. No workflow runs or commit statuses were returned for that head at this check.
- Production D1 `medidocs-production` currently contains 8,153 rows in `firestore_documents`. Collection counts include 6,395 `documents`, 1,243 `courseunits`, 222 `semesters`, and 40 `users`.
- The production Firestore export checkpoint still reports `rowsCopied=8152` and `completed=false`; its saved cursor still contains queued document subcollections. The D1 catalogue is therefore not a complete replacement for live Firestore.
- Production storage Worker `medidocs-storage-gateway` is bound to the existing `medidocs-files` R2 bucket and production D1. Its configured bindings were inspected without reading secret values. Previous live bucket audit found no document binaries in the production R2 bucket.
- The production app must not be switched to D1 until the Firestore export is completed and reconciled, document binaries have a verified storage path, and protected document access/free-view rules pass end-to-end checks.

### Production-safe next sequence
1. Resume the existing Firestore-to-production-D1 export from its saved checkpoint after the Firestore quota window resets; never reset the checkpoint.
2. Reconcile source and destination counts/content, with special focus on nested document subcollections and access-related user/payment records.
3. Move eligible document binaries into the existing production R2 bucket through the authenticated storage gateway; verify object inventory and metadata before changing read paths.
4. Complete the D1 application cutover and protected CDN delivery design on the production target, preserving Firebase Authentication, subscription authorization, and free-view enforcement.
5. Run production smoke tests and verify CDN cache behavior only after the above prerequisites pass. Keep Firestore intact for rollback until explicit cutover approval.

### Production impact
- This session performed read-only production inspection only. No production app deploy, D1 write, Firestore write, R2 upload/delete, Worker deployment, secret change, or DNS change was made.
- Progress record committed on `migration/cloudflare-d1`; production remains on `main` and unchanged.

## 2026-12-28 — Production D1 progressive resource reads

- User confirmed production is the target and approved wiring the existing imported D1 records into the live application while the Firestore export resumes after quota reset.
- Production D1 read-only audit: 8,153 rows total; 6,395 `documents`, 1,243 `courseunits`, 222 `semesters`, 47 `RESOURCES_STUDYPEDIA` course records, and 40 `users`. Export checkpoint remains incomplete.
- Created production-target branch `production/d1-progressive-resource-reads` from `main`.
- Added a D1-first resource read bridge with Firestore fallback for missing/unavailable D1 records. D1 catalogue responses are explicitly marked `partial: true` while the export is incomplete.
- Added safe public resource projection: provider/download URLs are stripped; document open/download uses the existing authenticated MediDocs content endpoint. Existing Firestore transaction continues to enforce subscription and free-view rules.
- Added offset pagination to the production D1 Worker source. The deployed Worker has not yet been updated; pagination SQL was validated read-only against production D1 with EXPLAIN.
- Added regression tests for D1 resource projection and Firestore fallback; CI result pending.
- No production app deploy, Worker deploy, D1 mutation, file migration, R2 upload, secret change, or DNS change has been performed.


### Production bridge implementation update
- The existing production `medidocs-d1-gateway` Worker was updated in place (deployment ID `e61ca6b105164fae8af197f927765789`) with deterministic `ORDER BY path` plus bounded `LIMIT/OFFSET` pagination. Existing `MEDIDOCS_D1_SECRET` was preserved through Cloudflare's `keep_bindings: ["secret_text"]` upload metadata; the production D1 binding still points to `medidocs-production`. No new Worker was created.
- Production D1 offset pagination was checked read-only with `EXPLAIN` and a query against offset 1000; the latter returned later document paths, not the first page.
- The production Render application branch now reads courses, semesters, units, and documents from D1 first and polls the imported hierarchy; if a collection is absent or D1 fails, it falls back to the existing Firebase listener.
- The document reader and download action now route D1-projected documents through the authenticated MediDocs content endpoint. Firebase Storage URLs are streamed server-side after the existing Firestore transaction enforces registered-user, subscription, and free-view rules; direct client Firebase Storage reads are not used for these projections.
- The legacy Firestore resource-index fallback is also sanitized before returning public data.
- PR #89 CI run 903 is in progress. No Render production deployment has occurred yet. The app branch remains open against `main` pending CI and review.
- CDN delivery from R2 remains blocked by the empty production R2 bucket and the incomplete storage-ledger/inventory setup; no private document is marked public and no cache bypass was introduced.


## 2026-12-29 — iDrive E2 registration audit

- Inspected the connected GitHub repository and the deployed Cloudflare staging storage Worker directly.
- Confirmed the staging Worker uses D1 database `medidocs-staging`, R2 bucket `medidocs-staging-files`, and an encrypted credential vault.
- Confirmed the Worker supports `idrive-e2` registration and enforces a maximum per-bucket capacity of 10,000,000,000 bytes (10 GB).
- Read-only D1 registry audit found two iDrive E2 registrations for `medidocs2`: an older `us-west-4` entry and a newer `us-midwest-1` entry. Both currently have status `invalid`, and neither has a verified inventory.
- The newer entry has the requested 10 GB capacity and endpoint `https://s3.us-midwest-1.idrivee2.com`. The Worker requires the SigV4 signing region to match the endpoint hostname; the region is therefore an implementation requirement, not a bucket-selection constraint.
- Cloudflare confirms that the credential-vault key and admin/service secret bindings exist, but existing secret values are not readable. The local iDrive access-key file is not attached to this conversation and its secret access key is not available to the connected tools.
- No credentials, account rows, storage objects, inventory state, or deployed Worker code were changed. The new account must be verified before allocation; do not re-enable the older `us-west-4` entry.
- Next: submit the iDrive access-key file securely through the authenticated admin registration flow, verify the newer account, then run a provider inventory scan.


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

### Result
- The authenticated staging account-verification request reached the Worker and passed MediDocs service-secret authentication. Backblaze rejected the signed S3 ListObjectsV2 request with HTTP 403.
- The staging account row is now `invalid`; `last_verified_at` is null. The bucket remains enabled but inventory is `pending`.
- Worker source inspection confirms the verification operation lists the bucket root. Live Worker settings contain `B2_BUCKET_NAME=medidocs-archive` and `B2_ENDPOINT=https://s3.us-east-005.backblazeb2.com`, plus both B2 secret binding names. Secret values were not accessed.
- Staging D1 contains the expected `medidocs_storage_objects` ledger schema. No object was inserted or marked ready; no provider metadata was assumed.

### Diagnosis and next action
- Most likely causes: the key ID and application key do not belong to the same Backblaze application key, the key is scoped to a different bucket, or it lacks `listFiles` permission. For MediDocs upload/read/inventory, the key should be scoped to `medidocs-archive` and include `listFiles`, `readFiles`, and `writeFiles`. Add `deleteFiles` only if provider-side deletion is intended.
- Correct the B2 key pair through the secure secret-binding path, rerun staging verification, then HEAD the exact CPHA12 object and register its measured size/ETag/content type. Keep production account paused and production Worker/D1 unchanged until staging delivery tests pass.


## 2026-12-29 — Backblaze key capability review

- User confirmed the Backblaze application key named `medidocs` has Key ID `005e640807b80210000000002`, is scoped to `medidocs-archive`, and has no name-prefix restriction.
- The key has the required `listFiles`, `readFiles`, `writeFiles`, and `deleteFiles` capabilities. Bucket scope and permissions are adequate for MediDocs storage verification, upload, read, and delete flows.
- Because the staging S3 ListObjectsV2 request returned HTTP 403 despite adequate capabilities, a mismatched bound `B2_KEY_ID` / `B2_APPLICATION_KEY` pair is now the leading hypothesis. Existing secret values cannot be read through Cloudflare API.
- Next: securely replace both staging Worker secrets with the supplied Key ID and its matching Application Key, then rerun verification. Do not change production bindings or share the Application Key in chat.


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
- Replaced Cloudinary upload in the Admin PDF-upload flow with a managed Storage Gateway upload. The browser renders the first PDF page to JPEG, uploads the PDF first, then uploads the thumbnail to the exact same R2 or Backblaze bucket using the PDF's selected bucket ID.
- The thumbnail is a distinct public image object with its own D1 ledger entry and object key. Its Cloudflare Worker public-asset URL is stored in the catalogue's `thumbnailUrl`; the Firestore document also records thumbnail provider, bucket, object ID, object key, and visibility metadata.
- Render remains a request proxy only and is not used as thumbnail storage. The existing 30,000,000-byte PDF ceiling remains unchanged.
- Verification pending CI, production deployment, and a live same-bucket upload check.


## 2026-12-30 — Correct document upload hierarchy controls
- Reordered the Admin Add Document form so Semester is selected first, then Course, then Course Unit, then filename/title and file upload.
- The semester list is built from the full hierarchy; course choices are filtered to courses containing the chosen semester. The selected course resolves the actual course-scoped semester ID used by Firestore and storage object paths. Dependent selections reset when a parent selection changes, and submission validates the hierarchy pairing.
- Verification pending CI and production deployment.


## 2026-12-30 — Correct Admin document selector workflow
- Admin document selection now follows Course → Semester → Course Unit → Document. Each dropdown depends on the previous selection and changing a parent clears dependent selections.
- The Document dropdown lists existing documents in the selected course unit for editing and includes “Add new document”. Existing selection opens the current edit/replacement form; Add new reveals upload fields and PDF first-page thumbnail generation/storage.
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
