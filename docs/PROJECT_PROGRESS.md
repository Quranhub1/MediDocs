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


## 2026-12-28 — D1-only resource catalogue cutover preparation

- Created branch `production/d1-only-resource-catalogue` from the current production `main` line; production Render remains configured to deploy `main` and has not been changed.
- Changed the resource collection and index API handlers to fail closed on D1 configuration/gateway errors and to return empty D1 results directly. They no longer call the legacy Firestore handlers.
- Changed course, semester, unit, document and latest-document catalogue reads to use the D1 API and existing local/in-memory caches only. Removed the Firestore collection listener and Firestore local-cache fallback from the catalogue path.
- Changed the resource-count endpoint to count imported document rows through the existing D1 gateway, with the response explicitly marked partial because the Firestore export checkpoint is not complete.
- Firebase Authentication and the existing Firebase Storage path remain enabled. Firestore-backed profiles, payments, admin operations and other non-catalogue features have not been removed in this scoped change.
- Production Render environment audit confirmed the D1 URL and secret variable names are present (values were not accessed). Live requests are still returning `401 Unauthorized`; this credential mismatch must be resolved before deploying the D1-only catalogue, otherwise course/document reads will fail closed rather than falling back to Firestore.
- Added/updated route regression coverage for empty D1 collections and gateway errors. CI and full browser E2E verification are pending. No production deployment, environment-variable change, secret read/write, D1 mutation, Firestore mutation, payment action, or customer-data change was performed.

### Follow-up validation note
- Removed the now-unused Firestore collection-group/cache helper from the latest-document catalogue path and simplified the all-documents loader to return the D1 index result directly.
- Opened draft PR #90 against `main`: https://github.com/Quranhub1/MediDocs/pull/90. Latest branch commit at this note is `34d4944aa50b6c2d75c525494af2fc6aaa473969`.
- GitHub Actions CI run #910 was observed running against the preceding commit `7f7beb071ab3236f712bf4f83aee3865c9571e0b`; the latest cleanup commit still needs CI validation.
- PR #90 is intentionally not merged or deployed. Production remains on the existing deployment until D1 authorization returns successful live responses.

### 2026-12-28 — D1 gateway credential connection audit
- Confirmed Render production has `MEDIDOCS_D1_API_URL` and `MEDIDOCS_D1_API_SECRET` configured (names only; secret values remain hidden).
- Confirmed the deployed `medidocs-d1-gateway` Worker has a secret binding named `MEDIDOCS_D1_SECRET` and the production D1 binding `MEDIDOCS_DB`.
- Confirmed the app sends `Authorization: Bearer <MEDIDOCS_D1_API_SECRET>`; the Worker validates the Bearer token against `MEDIDOCS_D1_SECRET`. The header protocol and variable names are compatible; the observed 401 means the stored secret values do not match, or the prior logs predate the latest variable update.
- A synchronized secret rotation was not performed: secret values are not readable through either provider, and the attempted cross-provider write was blocked by the credential safety boundary. No secret value was exposed.
- Next: set the same value in Render `MEDIDOCS_D1_API_SECRET` and Cloudflare Worker secret `MEDIDOCS_D1_SECRET`, then redeploy both services and run a signed production D1 read. Do not deploy the D1-only catalogue PR until this check returns 200.


### 2026-12-28 — D1 credential rotation follow-up and PR validation
- User completed a fresh production D1 gateway secret rotation: the existing Cloudflare Worker `medidocs-d1-gateway` accepted an updated `MEDIDOCS_D1_SECRET`, the matching value was placed in Render's `MEDIDOCS_D1_API_SECRET`, and Render completed a redeployment at approximately 20:51 UTC. Secret values were not accessed or recorded.
- Post-redeployment Render log inspection found no new D1 catalogue request or explicit D1 gateway 401/200 response in the inspected window. The observed post-deploy errors were still Firestore quota-exhaustion events from the currently deployed `main` application. Therefore the credential rotation is confirmed as performed, but an authenticated D1 read is not yet verified.
- PR #90 remains open, draft, and unmerged. Latest head `c8b6ab3b9d4a299abf2adaa338d8fff74d177e6d`; GitHub Actions CI for that exact head completed successfully. Changed files remain limited to the D1-only catalogue route, catalogue client service, resource count, tests, and this progress log.
- Production Render is still serving the `main` branch; PR #90 has not been deployed. Do not treat the CI result as production E2E validation. Next validation must exercise the existing deployed D1 gateway using the synchronized credential and verify the catalogue API returns D1-backed data before considering a production cutover.
- No production app deployment from PR #90, D1 mutation, Firestore mutation, R2 mutation, payment/customer-data change, or DNS change was performed in this follow-up.


### 2026-12-28 — Remaining Firestore feature inventory
- Audited the D1-only branch's remaining user-data call sites. `src/context/BookmarkContext.js` still uses Firestore for per-user bookmarks/recent searches and public trending reads; `src/context/StudyContext.js` still uses Firestore for study state, document stats, learning reviews, badges, flashcards, quizzes, notes, and study transactions; `src/components/StudyTimeTracker.js` still persists study-time/streak records in Firestore; `src/components/UserProfile.js` still writes profile fields to Firestore; `src/components/StudyGroups.js` still stores groups and messages in Firestore.
- `src/services/FirestoreService.js` still contains privileged user and payment reads/writes, subscription activation/expiry logic, payment approval/decline transactions, and Firebase Storage upload/list/delete helpers. These are high-risk business workflows and are explicitly excluded from the catalogue-only PR.
- The current D1 Worker uses a single backend bearer secret for generic document operations. That credential must remain server-side. Any user-facing D1 API must first verify the Firebase ID token on the server and derive the owner UID from the verified token; it must never accept a client-selected UID as authorization. Admin and payment workflows need separate role checks and transactional invariants.
- No profile, bookmark, study, group, payment, subscription, or admin data was migrated or mutated in this audit. Next implementation phase should add owner-scoped backend APIs for low-risk user features (profile, bookmarks, recent searches, study state/time) and replace the matching client Firestore calls, with tests for missing/invalid tokens and cross-user access denial. Study groups and payment/subscription workflows require separate authorization and transaction reviews.


### 2026-12-28 — Cloudflare D1 bookmarks and recent-search API
- Started stacked draft PR #91 from the D1-only catalogue branch. Added `server/routes/d1-user-data.js` with Firebase ID-token verification, owner UID derived only from the verified token, strict collection allowlists, and D1-backed bookmark/recent-search read/write/delete operations. Added a public read-only D1 trending endpoint.
- Added backend-only D1 write/delete methods to `server/d1-client.js` and registered the user-data routes after Firebase Admin Auth initialization. The Cloudflare D1 gateway bearer secret remains exclusively on the server.
- Replaced the Firestore calls in `src/context/BookmarkContext.js` for bookmarks, recent searches and trending with the new same-origin APIs. Recent history remains bounded to 10 records; clear-history uses paginated deletes.
- Added `server/routes/d1-user-data.test.js` for missing/invalid token rejection, verified-UID ownership enforcement, collection/payload validation, and owner-scoped deletes. Updated CI to run the new test file. CI has not yet reported a result for this new PR head.
- PR #91 is draft/open and based on `production/d1-only-resource-catalogue`, so it includes PR #90's catalogue changes. No merge or production deployment was performed. No user records, payments, subscriptions, D1 production rows, Firestore records, R2 objects, or DNS were mutated by this implementation work.
- Remaining Firestore use is substantial: profiles, study data/realtime listeners, study-time/streak, study groups/messages, and privileged payments/subscription/admin workflows remain. These are not claimed migrated. Next: validate CI and inspect the existing D1 import coverage for these collections before migrating any further user state; preserve all payment/subscription invariants separately.


### 2026-12-29 — PR #91 CI diagnosis and test correction
- Inspected GitHub Actions run #917 logs for PR #91. The first run failed because the test harness stored handlers in a Map but invoked POST/DELETE handlers as object methods; the failures were test harness lookup errors, not application route failures.
- Corrected the test harness to retrieve POST and DELETE handlers from the registered route map. Also added the missing D1 list mock required by recent-search retention logic.
- Latest PR head is `107c604440088783dc6c243c8c1e8972db477a38`; its CI run is queued/in progress. The earlier failed run and intermediate run are not evidence of success; await the run for this exact head before proceeding to merge or deployment.
- Profile and study migration were reviewed but not changed. Profile fields are also written by privileged subscription/ban/admin flows, while study state includes streak calculation, time aggregation, badges, reviews, notes, quizzes, flashcards and activity. Moving these without preserving admin transaction authority and the existing imported records would risk stale subscription state or lost study progress. They remain explicitly out of scope until the backend data contracts and migration/backfill behavior are reviewed.
- No production deploy, D1 data mutation, Firestore mutation, payment/subscription mutation, or R2 change was performed.


### 2026-12-29 — PR #91 CI passed and profile/study authorization audit
- Verified GitHub Actions run 52384963890 against the exact current PR #91 head `4e2304a4daee1f2c263946ea19b9dc70fd08486b`. All job steps passed: dependency installation, resource projection regression tests, lint, production build, and build-output verification.
- PR #91 remains open and draft, based on `production/d1-only-resource-catalogue`; it is not merged or deployed. CI success is not a production end-to-end test.
- Re-inspected authentication/profile, study, profile UI, and study-groups code. Firestore remains in AuthContext for profile bootstrap/live profile subscription, registration and last-login writes, and administrator ban changes. UserProfile also writes profile fields and photo metadata directly to Firestore. StudyContext still reads and writes user study records and nested collections. StudyGroups still directly reads/writes groups and messages.
- Security boundary confirmed: role, admin, ban, subscription, payment, and approval fields must remain server-controlled. A future profile API must strictly allowlist ordinary user-editable fields and obtain authoritative account status from server-side admin/payment workflows. Do not expose a generic profile write endpoint or migrate privileged fields through client input.
- The current PR #91 D1 user-data API is limited to bookmarks, recent searches, and public trending. Further audit should address duplicate bookmark semantics/idempotency and validate field types/lengths before widening rollout. Study data, profile, groups, activity, payment, subscription, and admin workflows remain unmigrated.
- No production deployment, D1 production data mutation, Firestore mutation, payment/subscription mutation, R2 mutation, or DNS change was performed.


### 2026-12-29 — Bookmark API hardening
- Hardened the D1 bookmark write route: bookmark IDs are now deterministic SHA-256 identifiers scoped to the verified owner UID and document ID, making repeated/concurrent writes for the same owner/document idempotent rather than creating duplicate random-ID records.
- Added strict bookmark field type and per-field length validation; null optional fields remain accepted. Added regression tests for stable IDs, object-valued field rejection, and overlong title rejection.
- Latest code head: `80ee9b62458305508b8a15645ae2a1779fa92e86`. CI run `52387891720` is queued; the preceding progress-document-only commit's CI run `52387848015` was still in progress at the time of this update. Do not treat the earlier passing run as validation of this latest code change; verify the exact head's run before merge/deploy.
- Existing legacy bookmarks with random IDs are not automatically deduplicated by this write-path change. No user data migration or deletion was performed.
- No production deployment or production data mutation was performed.


### 2026-12-29 — Profile migration contract audit
- Inspected AuthContext and UserProfile call sites. Remaining profile Firestore dependencies include initial profile fetch, live profile subscription, refresh, registration/create-user initialization, last-login timestamps, profile edits, and photo URL metadata. Admin ban and subscription changes are also currently issued from the client through Firestore and must be moved to authenticated server admin operations before Firestore can be removed.
- AuthContext currently obtains admin identity from `/api/admin/status`, but also fetches the user document directly. The profile read must eventually come from a server endpoint that reads the authoritative imported D1 record and returns a sanitized projection. A live profile refresh/poll or server push strategy must replace the Firestore snapshot listener without changing subscription/ban visibility semantics.
- UserProfile currently writes editable `name` and `phone` fields and photo URL metadata. The future D1 profile update route must allow only bounded name/phone/photoURL values and must derive UID from the verified Firebase ID token. Photo bytes are currently uploaded directly to Cloudinary; that storage path is separate from the metadata migration and should be assessed against the R2/CDN target.
- Registration currently creates the Firestore profile with default role/subscription/ban fields. D1 profile creation must be server-side and idempotent, with defaults assigned by the server; the browser must never supply privileged role, subscription, approval, ban, payment, access-level, or expiry fields. Existing records must be preserved and reconciled with D1 import before cutover.
- Administrator ban, subscription approval, payment approval/decline, expiry processing, and admin audit flows are transaction-sensitive. These are explicitly out of scope for a generic profile endpoint; they require dedicated server-side authorization, atomic D1 transactions, audit events, and reconciliation against existing admin/payment workflows.
- No profile implementation was changed in this pass because the production D1 export is still incomplete and there is no verified D1 profile completeness/readiness signal. Enabling D1-only profile reads now could make existing accounts appear empty or reset access state. This is a deliberate data-preservation gate, not a blocker to the already implemented bookmarks/recent-search work.
- CI for the bookmark-hardening code and subsequent progress commits was still running when checked: runs 52387891720 (code head 80ee9b6) and 52387941088 (progress head 8ffc634) had not completed. Recheck the latest branch head and run before merge/deploy.


### 2026-12-29 — Study-data and collaboration migration audit
- Inspected the complete `StudyContext`, `StudyTimeTracker`, and `StudyGroups` implementations. Study data is not a simple collection CRUD migration; it contains counters, deduplication rules, scheduling algorithms, and multi-record consistency requirements.
- Aggregate study record (`userStudyData/{uid}`) includes current/longest streak, last-study timestamps, total minutes/seconds, daily seconds map, document view/download counts, document study seconds, activity-by-course aggregates, and learning performance statistics. `StudyTimeTracker` accumulates visible-tab time and flushes about once per minute; it currently syncs daily streak by read/modify/write and separately increments totals. Migration must preserve foreground-only accounting, pending-time retry behavior, minute carry, local calendar-day keys, and idempotent flush/session behavior. Client-supplied duration alone must not be trusted without server bounds/idempotency controls.
- Document analytics live in `users/{uid}/documentStats/{encodedDocumentId}`. A view transaction reads the per-document record to distinguish first-ever unique views from repeat views, increments total views, and updates the aggregate course activity. Downloads increment document and aggregate counters. Reading progress increments per-document and aggregate seconds, and mirrors a best-effort daily activity report through `/api/activity/document-progress`. D1 migration therefore needs atomic counter updates and a transaction or single-statement operation for first-view deduplication plus aggregate update; ordinary `writeDocument(merge)` is not sufficient.
- Learning reviews live under `users/{uid}/learningReviews/{itemId}`. The transaction calculates spaced-review intervals (again=1 day, hard=prior interval with minimum 1, easy=2.5× prior interval), repetitions, next-review date, and optional correctness; it updates `learningStatsByCourse` in the same transaction. Preserve this atomic relationship and ensure metadata cannot overwrite protected scheduling fields.
- Flashcards live under `users/{uid}/flashcards`; review uses an SM-2-style ease factor (minimum 1.3), repetition count, interval progression (1 day, then 6 days, then ease-scaled interval), and next-review date. Quizzes live under `users/{uid}/quizzes`; creation stores questions and completion updates score, total, percentage, and completion timestamps. Notes live under `users/{uid}/studyNotes` with content, course/unit/document references, shared flag, and timestamps. Badges are persisted under `users/{uid}/badges` based on streak and study-time thresholds. These collections need per-action schemas, ownership checks, bounds, and preservation of existing IDs/data.
- Study groups are a separate shared-data domain: current UI queries the global `studyGroups` collection and filters member IDs in the browser, then reads/posts nested messages. A server API must authenticate every request, verify membership on every group read/message read/write, enforce owner-only group administration, derive sender UID/name from verified identity/profile, and rate-limit message writes. Never trust a browser-supplied memberIds array or userName. The existing UI-side filter is not an authorization boundary.
- The current D1 gateway client exposes document list/get/write/delete operations but no atomic increment, conditional insert, batch transaction, or SQL operation contract. Do not migrate study writes using generic document merges: that would risk lost increments, duplicate unique-view counts, inconsistent review aggregates, and streak races. Required next engineering step is a versioned D1 gateway operation layer with purpose-built atomic SQL transactions and concurrency tests, followed by API routes and frontend migration.
- Recommended rollout order: (1) read-only D1 parity/coverage audit for all study paths, (2) atomic server-side session/study-time + streak operation, (3) document analytics atomic operations, (4) notes/flashcards/quizzes/badges/reviews with per-action validation, (5) study groups with strict membership authorization, (6) migrate existing data and verify counts/checksums before disabling Firestore reads/writes. Keep dual-read or rollback support until parity checks pass; do not write to both stores without explicit idempotency/reconciliation design.
- No study/profile/group implementation was changed in this audit. No production or Firestore data mutation was performed. D1 export remains incomplete, so cutover is not safe yet.
- CI status: run `52387891720` for bookmark hardening commit `80ee9b62458305508b8a15645ae2a1779fa92e86` completed successfully. Latest progress commit run `52388150234` for head `aa13cfe48acea4ce47f346d09918de4418b785d5` was still in progress at the time of this note; recheck it before merge/deploy.


### 2026-12-29 — Production Read Online / Download disabled-state diagnosis
- Inspected production `main` document action helpers and the `LatestDocuments` / `DocumentCarousel` UI. Both actions are disabled when `getDocumentUrl(doc)` returns null. `DocumentCarousel` also exits early on a missing direct URL.
- The D1 resource sanitizer intentionally removes source URL fields from API responses, while retaining `fullPath` and setting `requiresAuthenticatedContent` when a secure source URL was present. That combination can produce valid imported catalogue records with no direct URL, causing both buttons to appear disabled. This is a frontend/backend contract mismatch, not an intentional access denial.
- Confirmed the existing `/api/document/content` handler is not yet a Cloudflare-only delivery path: it reads the document metadata, subscription profile, free-view allowance, and access ledger from Firestore, then streams from legacy providers/Firebase Storage. It cannot deliver a D1-sanitized record from R2 using only `fullPath`. Simply enabling the buttons would therefore send users into a broken request (or an authorization failure) and would not fix delivery.
- Read-only Cloudflare architecture inspection confirms the already-deployed `medidocs-storage-gateway` is bound to the existing production D1 database and `medidocs-files` R2 bucket. No new Worker or bucket is needed. The missing integration is a secure document-path-to-R2-object resolution contract and a production app endpoint that authorizes using the intended authoritative account/access data before streaming or issuing a short-lived URL.
- Correct fix sequence: (1) establish the imported D1 metadata schema and verify object-key mapping for representative existing documents, (2) implement an authenticated R2 delivery/URL flow through the existing storage gateway, (3) preserve subscription/free-view authorization without Firestore dependencies using verified D1 account/access records and atomic allowance updates, (4) update `getDocumentContentUrl`, `readOnline`, `downloadDocument`, `LatestDocuments`, and `DocumentCarousel` to treat a valid Cloudflare `fullPath` as an available action even when the external source URL is intentionally absent, (5) add regression tests for sanitized D1 records, then test real production documents before merging to `main`.
- No UI was changed and no production service, database, storage object, or access record was mutated during this diagnosis. Do not remove the disabled state until the authenticated R2 route and authorization checks are operational.


### 2026-12-29 — Production D1/R2 document-storage readiness audit
- Read-only inspection of production D1 database `medidocs-production` confirmed 6,392 resource document metadata rows. Of these, 4,109 have `isSample=true`, 6,160 point to the generic W3C `dummy.pdf` URL, and 6,355 contain at least one source reference. The source-host distribution is dominated by `www.w3.org` (6,160), followed by Icedrive (112), Google Drive/Docs (52 combined), YouTube (9), MEGA (7), and a small set of other origins. These counts mean the catalogue export is not equivalent to a file-byte migration; many records are sample placeholders and some links are missing or third-party hosted.
- Read-only listing of the production R2 bucket `medidocs-files` returned no objects, including under the required `documents/` prefix. The production storage usage ledger reports 0 bytes for both R2 and Backblaze B2. Therefore no migrated document file bytes are currently registered in either storage provider; enabling R2-only buttons now would result in 404s.
- Retrieved the currently deployed source of `medidocs-storage-gateway`. It supports authenticated `GET/PUT /v1/object?key=documents/...&provider=r2|backblaze-b2` and uses the existing R2 binding, but it does not contain the proposed `/v2/public-assets` CDN route. The gateway is already bound to the existing production R2 bucket and D1 usage ledger; no additional Worker/bucket is required. Render environment variable names confirm `MEDIDOCS_STORAGE_GATEWAY_URL` and `MEDIDOCS_STORAGE_GATEWAY_SECRET` are configured (values not accessed).
- The current D1 resource records do not contain a `storageKey` field, and the production R2 bucket is empty. A safe cutover therefore requires a controlled, resumable file-byte migration from verified source URLs, writing the resulting R2 key/provider metadata back to D1 only after an upload has been verified. Exclude or explicitly classify generic dummy/sample PDFs; do not silently treat them as real course material. Preserve original source references for rollback until each object is verified.
- Next engineering work: add a dry-run-first, resumable migration runner that reads the authoritative D1 records, validates source host/provider, fetches files with bounded size/time and redirect protections, uploads through the existing authenticated storage gateway, verifies the returned object by GET/HEAD, then writes `storageKey`, `storageProvider`, content type/size and migration status into the same D1 document record. Add per-host handling for Icedrive, Google Drive, MEGA and direct URLs; YouTube is not a document file source and must be excluded. Start with a small explicit canary set and do not bulk-run until the canary confirms real document bytes and access.
- Then update the existing authenticated content route to resolve D1 metadata, enforce account/subscription/free-view policy from authoritative D1 account records with atomic allowance writes, and stream bytes from the storage gateway. Only after that route is live should the frontend allow a D1 document with a valid `fullPath`/verified `storageKey` to activate Read Online and Download. Add tests for missing objects, access denial, PDF range requests, downloads, and Office conversion behavior. CDN delivery is a separate, authenticated-versus-public policy decision; the current deployed gateway source does not expose a public-asset route.
- No production data was changed, no files were uploaded/deleted, and no Worker or Render deployment was changed during this audit. The read-only D1 table was shown to the user. Changes remain on `migration/cloudflare-user-data-api`; `main` remains untouched.


### 2026-12-29 — Resumable R2 migration runner added (dry-run only so far)
- Added `scripts/migrate-d1-documents-to-r2.js` on `migration/cloudflare-user-data-api`. It pages the existing D1 `documents` collection group, limits processing to valid MediDocs resource document paths, skips records already marked R2, skips `isSample=true` and generic `dummy.pdf` links, requires an explicit exact-host allowlist for apply mode, blocks known interactive provider pages (Drive/Docs, Icedrive, MEGA, YouTube), follows only bounded HTTPS redirects to allowlisted hosts, enforces a configurable byte/time cap (maximum 25 MiB, matching the existing gateway), rejects HTML/JSON/video payloads, validates PDF/Office signatures, uploads through the existing authenticated storage gateway, verifies the R2 object with a range GET, and only then merges `storageKey`/provider/content-type/size/migration metadata into D1. Original source fields are retained for rollback.
- Dry-run is the default; writes require the explicit `--apply` flag and one or more `--allow-host=<exact-host>` arguments. Dry-run requires only D1 credentials; apply mode additionally requires the already-configured storage gateway URL/secret. The script does not read or print secrets.
- Added a CI syntax-check step for the migration runner. Syntax was locally parser-checked via the GitHub-fetched source. The newest workflow run for the branch is queued at the time of this note; it has not yet passed. No migration run, file download, R2 upload, D1 metadata write, or production deployment has been performed.
- Important limitation: this first runner intentionally handles direct downloadable file URLs only. Google Drive/Docs, Icedrive and MEGA need provider-specific extraction; YouTube and the generic W3C dummy PDFs are excluded. The verified production inventory contains 6,392 metadata rows, but R2 and B2 usage are both zero, so the file-byte migration and authenticated delivery route remain unfinished. The frontend buttons must remain disabled for records without a verified `storageKey` until the delivery endpoint is implemented.


### 2026-12-29 — D1 account/access data check for the document-delivery cutover
- Read-only D1 inspection found 40 top-level `users` profile rows, including 25 with `subscriptionApproved=true` and one profile with `role='admin'`. No `freeDocumentViews` collection rows are present in the current production D1 export. This does not prove the user export is complete; the global migration checkpoint is still incomplete.
- The current Firestore-backed `/api/document/content` route enforces the three-distinct-document free allowance using both `users/{uid}.freeDocumentViewCount` and `users/{uid}/freeDocumentViews/{hash}`. Moving this check to D1 without migrating/reconciling the per-document ledger would risk resetting or incorrectly consuming users' free allowance. Do not cut over this access check until the profile and per-document allowance records are migrated and reconciled, and the D1 operation enforces the count atomically.
- The storage migration runner and CI syntax-check are committed. The matching CI run for code head `6619104cb7538df1d0a74a090487b734a0b6b0e1` was still in progress at the end of this session; the later progress-only commit is `1dfa917ff7f6862e3c89a21f9ca81a7576a75659`. No R2 objects or D1 storage metadata were written.


### 2026-12-29 — Backblaze B2 + Cloudflare R2 migration target clarified
- User confirmed the storage objective: phase out Icedrive and similar external document hosts, migrating the actual document bytes into the existing Backblaze B2 and Cloudflare R2 infrastructure.
- Target is two verified copies per migrated document: Backblaze B2 as durable origin/archive copy and Cloudflare R2 as primary CDN/reader delivery copy. D1 stores both object keys/providers, content metadata, checksums, and per-provider verification status. Keep original source references only as migration provenance/rollback data until reconciliation is complete; never expose third-party URLs to the frontend.
- Read-only inspection of the deployed medidocs-storage-gateway source found that authenticated PUT /v1/object currently tries R2 first and falls back to Backblaze B2 when R2 is unavailable/full. The provider query parameter selects the provider for GET, but PUT does not honor it and does not replicate to both. Therefore the current gateway cannot yet guarantee dual-copy migration. Do not mark a document as R2-backed merely because a generic PUT succeeded; require provider-specific upload and read-back verification for both copies.
- The current scripts/migrate-d1-documents-to-r2.js is dry-run-first and deliberately blocks Icedrive, Google Drive/Docs, and MEGA because their public share pages need provider-specific extraction; it handles only direct HTTPS file URLs on an explicit allowlist. YouTube and generic W3C dummy.pdf placeholders are excluded. The script currently uploads one copy via the gateway and records only storageKey/storageProvider; it must be extended for dual-provider verification and provider-specific source adapters before bulk use.
- Production inventory previously confirmed 112 Icedrive source records, while the production R2 bucket and both provider usage ledgers were empty at the time of the read-only audit. The 6,392 metadata rows include many sample/dummy placeholders, so migration must classify real files separately from placeholders and missing/unavailable sources.
- Next steps: (1) add explicit provider selection and safe dual-copy semantics to the existing storage Worker, including capacity-ledger correctness and object checksum/read-back verification; (2) implement an Icedrive source adapter only after validating the exact supported share-link formats and download response behavior, with redirect/host/size/content-signature protections; (3) add adapters for other confirmed hosts as required; (4) run a small explicitly approved canary and verify both B2 and R2 copies plus D1 metadata; (5) wire authenticated app delivery to R2/CDN and only then enable Read Online/Download; (6) reconcile the complete inventory before removing external-host dependencies.
- No production Worker code, R2/B2 objects, D1 metadata, or application deployment was changed in this audit. No source file was downloaded. No migration was executed. Work remains on migration/cloudflare-user-data-api; main remains unchanged.


### 2026-12-29 — Storage migration design and Icedrive source constraints
- Added `docs/STORAGE_MIGRATION_PLAN.md` (commit `ff15e87807b5cf535ac22cfd2663480294c62b23`) defining the target B2 archive + R2 delivery model, D1 per-provider manifest, verified dual-copy completion criteria, secure app delivery, migration runner safeguards, and rollout gates.
- Public Icedrive help material describes share links as browser-facing public shares with optional expiry, download caps, passwords and download restrictions. Icedrive community support has stated public share links open a page where recipients click Download, rather than a direct-download URL. Therefore a robust importer cannot assume a stable direct file endpoint or scrape undocumented page internals as a production contract. A provider adapter must be validated against an approved sample; protected/expired/capped/download-disabled/unavailable links must be routed to manual recovery rather than bypassed. Sources: Icedrive public share help (https://chat.icedrive.net/hc/icedrive/articles/1707999101-public-share-links) and Icedrive community discussion (https://community.icedrive.net/t/create-direct-download-link/2015).
- Reconfirmed from the deployed storage Worker source: GET supports provider selection; PUT ignores provider selection and tries R2 then B2 fallback. This prevents a reliable dual-copy migration. Existing runner only handles explicitly allowlisted direct HTTPS file URLs, skips sample placeholders, blocks Icedrive share pages, uploads only one copy and records one storage provider. Do not run --apply against Icedrive or claim dual-copy completion until the Worker and runner are changed and tested.
- No production Worker, D1 data, R2/B2 objects or website deployment was modified. No migration was executed. `main` remains unchanged; work remains on `migration/cloudflare-user-data-api`.
- Next engineering work: add the storage Worker source to the repository as a reviewed deployable artifact, implement provider-specific PUT and dual-copy orchestration with overwrite-safe capacity ledger accounting, then add per-provider checksums/read-back and resumable manifest updates to the migration runner. After that, implement/validate Icedrive import behavior against an approved sample, then wire authenticated R2 application delivery and test Read Online/Download before any bulk migration.

### 2026-12-29 — Dual-provider migration runner safety upgrade
- Reviewed the currently deployed `medidocs-storage-gateway` Worker source and the already-merged hardened Worker implementation on `feature/storage-hardening` (PR #87). The deployed legacy `/v1/object` PUT still performs R2-first/B2-fallback and its usage ledger increments full upload size on overwrite; it cannot safely be used for a dual-copy migration.
- Confirmed the hardened implementation is a separate `/v2/object` contract backed by the multi-account D1 schema and verified bucket registry. It supports explicit bucket selection through `bucketId`, keeps each logical object pinned to one provider, handles pending upload reconciliation, and maintains provider inventory/version ledgers. The required worker source and migrations are not present on `migration/cloudflare-user-data-api`, and the production Worker has not been upgraded to this contract.
- Updated `scripts/migrate-d1-documents-to-r2.js` in commit `df8da539de7485f1d521b3f1d0ebc44555adff84` so apply mode no longer writes a single R2 copy through legacy `/v1/object`. It now requires two distinct explicit bucket IDs, targets the hardened authenticated `/v2/object` API, writes separate deterministic R2 and B2 object keys (the hardened object registry pins a key to one provider), reads each object back in full, verifies byte length and SHA-256, and writes the document's R2 delivery key plus B2 backup key and checksum to D1 only after both copies pass verification. Existing matching copies are reused on retries; a partial provider success is left uncommitted in the document metadata and can be resumed.
- Apply mode now fails closed unless both provider bucket IDs are supplied. It also requires the hardened Worker and its D1 schema to be deployed/applied first. The current production Worker still exposes only the legacy contract, so this revised runner must not be run against production yet.
- No source documents were downloaded, no provider objects uploaded, no D1 data changed, and no Worker or website deployment was changed. The hardened worker source/migrations still need to be integrated into the active storage migration branch and validated; provider inventory must be verified before bucket IDs can be used. No changes were made to `main`.

### 2026-12-29 — Provider identity verification added to migration read-back
- Tightened the dual-copy runner in commit `2d06d9c08878b2d43cf749834cf9d56746a4d65a`: full-object read-back now requires an explicit provider identity header in addition to matching SHA-256 and byte length. This prevents a same-key object stored in the wrong provider from being accepted as the requested copy.
- Updated the hardened Worker source on `feature/storage-hardening` in commit `28109ed53fa3bcafa0d473615daa90e57fdac923` to return `x-storage-provider: backblaze-b2` on authenticated B2 object reads. The existing R2 read path already returns `x-storage-provider: r2`. This source change is not deployed and is not yet integrated into `migration/cloudflare-user-data-api`.
- Updated the migration runner help text in commit `f0e1b31676a1bbaaff34941cef4f219dd77228c3` to state the required hardened Worker/schema and provider bucket IDs.
- Validation remains pending: the current PR workflow lookup did not return a run for these branch commits, so no passing CI result is claimed. Do not run apply mode until the hardened Worker and matching D1 migrations are integrated, deployed to a controlled environment, and both bucket inventories are verified.

- Follow-up CI lookup: the storage-feature workflow for hardened Worker commit `28109ed53fa3bcafa0d473615daa90e57fdac923` is run `52392185554` and is currently `in_progress`; await its final result before treating the provider-header change as validated.

### 2026-12-29 — Move user profile reads to Cloudflare D1
- Added authenticated `GET /api/user-data/profile` and `POST /api/user-data/profile` endpoints in `server/routes/d1-user-data.js`. Both derive the profile path from the verified Firebase ID-token UID; profile reads use D1 `getDocument`, and writes allow only non-privileged name/phone/login metadata. New profiles receive safe default user entitlements; clients cannot set role, ban, or subscription privilege fields.
- Updated `src/context/AuthContext.js`: initial profile load, periodic profile refresh, explicit refresh, registration profile creation, and non-critical login timestamp writes now use the Cloudflare D1 profile API. Removed client Firestore `getDoc` and `onSnapshot` profile reads. Firebase Authentication remains the identity provider. Ban/subscription admin mutation methods still use Firestore writes and are not yet migrated.
- Updated `/api/admin/status` in `server.js` to load optional admin profile fields through D1 after verifying the configured administrator email with Firebase Authentication. It no longer reads the administrator profile from Firestore; configured admin identity remains available if D1 is temporarily unavailable.
- Added D1 profile API tests covering UID ownership, private/no-store reads, safe default profile creation, privileged-field rejection, and invalid input.
- Important scope: this is a staged read cutover, not a completed application-wide Firestore removal. `StudyContext` still reads/writes streaks, study statistics, reviews, badges, notes, flashcards, and quizzes in Firestore. `FirestoreService` still reads user/payment collections and subscription expiry data. Several server-side admin/report/document routes also still read Firestore. Those paths require dedicated D1 APIs and write semantics before their reads can safely switch; do not claim the entire application has switched.
- The D1 export was previously verified incomplete (8,152 copied documents; 127 collection paths outstanding). Existing users without a migrated `users/{uid}` D1 record will now receive no profile from the D1 profile endpoint; there is deliberately no Firestore fallback. Do not deploy this profile cutover to production until profile coverage is verified or the export completes.
- Changes are on `migration/cloudflare-user-data-api`; `main`, production Render, production D1 data, and the deployed Workers were not changed. CI status for the latest branch head is pending verification.

- Follow-up commit `ed06e1a454ef65be6a0b742bdaadbc339c2d3268` preserves the server-verified administrator profile if the D1 profile endpoint is temporarily unavailable; this avoids accidentally clearing a configured admin session because of a D1 outage. Latest profile-related code was re-read after the edit. Workflow-run lookup for the latest commit returned no associated `push` or `pull_request` runs, so automated validation is not confirmed. PR #91 remains open and stacked on the D1 catalogue branch. No production deployment or main-branch change.


### 2026-12-29 — Move study-data reads behind Cloudflare D1
- Added authenticated D1 read access for the study aggregate at userStudyData/{verifiedUid} and allowlisted user-owned study collections: documentStats, learningReviews, badges, studyNotes, flashcards, and quizzes. The API derives ownership from the verified Firebase ID token and returns private/no-store responses for the study summary.
- Updated src/context/StudyContext.js so the streak summary and the six study collection loaders fetch from the MediDocs D1 API. Replaced the Firestore realtime study-summary listener with a 60-second D1 refresh. Added route tests for UID scoping, D1 source, and read allowlisting.
- This is a read-path migration only. Study mutations still include Firestore writes and transaction-based read/modify/write flows (study-session streak calculation, unique document views, learning-review scheduling, flashcards, quizzes, notes, badges). These require purpose-built atomic D1 operations before their writes or dependent reads can be cut over. One remaining getDoc in recordStudySession is intentionally retained until its atomic D1 operation exists.
- FirestoreService.js still has Firestore-backed admin user/payment reads and subscription expiry queries; these have not been migrated in this milestone. Firebase Authentication remains the identity provider.
- No production deployment, D1 data mutation, or change to main was made. D1 export remains incomplete, so the new D1 read paths must not be promoted until study-record coverage is verified. Automated CI status for the latest code commits is not yet confirmed.


### 2026-12-29 — Move administrator collection reads to Cloudflare D1
- Added admin-authenticated, private/no-store D1 endpoints for paginated user and payment collection reads. Access is gated by the existing server-side Firebase token verification and configured-admin allowlist; client-supplied role/email values do not grant access.
- Updated FirestoreService getAllUsers, getAllPayments, and getExpiringSubscriptions to retrieve records from those D1 endpoints. Pagination is bounded (up to 10,000 records) and fails rather than silently presenting a truncated collection.
- Corrected the D1 study collection read response limit: study collections now return up to 100 records per request (recent search remains capped at 10). The earlier response had unintentionally truncated study collections to 10.
- Removed a temporary first-page-only expiring-subscription endpoint rather than leave an incomplete result path.
- Remaining Firestore dependencies are writes and transaction-based operations: subscription approval/expiry and payment review/activation in FirestoreService; expired-subscription locking; study-session streak calculation, unique document-view transaction, learning-review transaction, flashcard review writes, quiz/note/badge writes; and several server.js payment, free-view entitlement, activity, analytics and config paths. These need purpose-built authenticated D1 operations and transactional semantics before cutover. No client-side read/modify/write substitution has been made.
- The D1 export is still incomplete. Existing D1-backed admin lists can be incomplete until user/payment records have been migrated. No production deployment or main-branch change was made. CI status for the latest commits is pending verification.


### 2026-12-29 — PR merge readiness review
- User requested merging PRs #90 and #91. Reviewed both live PR records and their declared production/data blockers before any merge action.
- PR #90 (`production/d1-only-resource-catalogue` -> main) is open and draft. Its own description records that production D1 gateway authorization/live reads are not yet verified and that deploying the D1-only catalogue before that verification would fail closed and break catalogue reads. The exact current PR head `2c4a0edf1360ad72c62c536cc0644dc5766cad93` has a successful CI run, but CI is not production E2E validation. PR #90 was not merged.
- PR #91 (`migration/cloudflare-user-data-api` -> PR #90 branch) is open and draft. Its prior PR CI run `52393938418` failed two profile-write tests because those tests called `routes.post(...)` while the test harness returns a Map. Corrected both lookups to `routes.get('POST ...')` in commit `dbe12834c81e427c65aaecfc1f30f01bc6869789`. No workflow run for this correction was visible at review time, so it remains unverified. PR #91 was not merged.
- Both PRs remain unmerged; no change to main, production Render, D1 data, or Cloudflare deployment was made. Revisit merges only after PR #91 CI passes and PR #90's signed production D1 catalogue read is verified. Also verify the D1 export coverage required by the read paths before deploying the catalogue cutover.


### 2026-12-29 — Follow-up PR #91 test correction
- Rechecked the PR #91 CI run after the prior test fix. The first correction fixed the privileged-field profile test, but the invalid-profile-fields test still used `routes.post(...)` even though the harness stores handlers in a Map. Corrected that remaining lookup to `routes.get('POST /api/user-data/profile')` in commit `c76ba3f1b8dbe817344496811bdcc5c69d6c7056`.
- The new head is awaiting a fresh CI run; the previous failed run is stale and does not validate this commit. PR #90 remains unmerged because production D1 authorization/read verification is still outstanding. No production deployment or data mutation was performed.


### 2026-12-29 — PR validation follow-up
- PR #91 latest code correction was validated by CI run `52394455636` on head `46e718aa7691a79a1083999d09bd2e1a873b8dd7`: all 17 resource projection tests passed, R2 migration runner syntax check passed, lint passed, production build passed, and build-output verification passed.
- PR #90 CI run `52384162732` on head `2c4a0edf1360ad72c62c536cc0644dc5766cad93` is also successful.
- Both PRs remain draft and unmerged. PR #90's production D1-only catalogue cutover remains blocked by the lack of a verified successful authenticated production D1 read and incomplete export coverage. PR #91's own merge conditions also require data-preservation/backfill verification and signed-in end-to-end checks for user data. CI success alone does not satisfy those conditions.
- Render production service `srv-d6stefia214c73c8co3g` was rechecked: it still deploys from `main`. Logs contain earlier D1 `Unauthorized` fallback messages on 2026-12-28; no later D1 request was present in the inspected post-deploy window, so the credential fix is not verified by logs. No merge, production deployment, or data mutation was performed.


### 2026-12-29 — Fresh merge-gate recheck
- Rechecked the exact current PR heads and CI: PR #90 head `2c4a0edf1360ad72c62c536cc0644dc5766cad93` has completed CI run `52384162732` with success; PR #91 head `fab9866177d700a2277fabb91a1966cbb203a39f` has completed CI run `52394767776` with success. These results validate CI only, not production authentication, migration completeness, or signed-in feature parity.
- Read the existing signed-in MediDocs browser tab `251835407` at `/documents`. It remains open and signed in, and displays the production document catalogue, but the tab's last-opened timestamp remains 2026-12-28; the browser integration is read-only and did not refresh or trigger a new request.
- Queried Render production logs for service `srv-d6stefia214c73c8co3g` from 2026-12-28 21:40 UTC through 2026-12-29 23:59 UTC, filtered for D1/Unauthorized/401. No matching entries were returned. Because no fresh signed-in request was generated, this absence does not prove D1 authentication succeeds.
- PR #90 remains blocked: the production D1-only catalogue must not be merged/deployed until a live authenticated D1 read succeeds and the resource export is complete enough for every catalogue path. PR #91 remains blocked: D1 user/profile/study/admin read paths need data-preservation/backfill verification and signed-in end-to-end checks before legacy Firestore reads are removed.
- Both PRs remain draft and unmerged. Production remains on Render branch `main`. No production deployment, secret access/change, D1/Firestore/R2 mutation, or customer-data mutation was performed.
- Next validation step: refresh the already signed-in MediDocs `/documents` browser tab to generate fresh production traffic, then inspect Render logs and the resulting D1 responses. After that, verify export/backfill parity before merging in dependency order.


### 2026-12-29 — Post-refresh production log check
- User confirmed refreshing the signed-in MediDocs page. Re-read the existing Browser tab and queried Render service logs after that confirmation.
- The Render log API returned no application/request entries in the current-day window. An unbounded latest-log query still ended at 2026-12-28 22:01 UTC. D1-filtered logs show only the previously recorded 2026-12-28 20:23–20:43 UTC `Unauthorized` responses; there is no newer successful D1 response to verify the credential rotation.
- Browser page context still shows the signed-in document catalogue, but the read-only browser integration does not expose a verifiable refresh/network trace. Therefore this does not establish whether the user's refresh generated new requests.
- PR #90 remains blocked on a verified authenticated D1 read and complete resource export. PR #91 remains blocked on user-data backfill/parity and signed-in end-to-end verification. No merge, production deployment, or data mutation was performed.


### 2026-12-29 — Cloudflare wiring priority reset (export paused)

- User redirected the current work away from resuming the Firestore → D1 bulk export. The existing checkpoint remains untouched: 8,152 copied documents, 1,396 collection paths visited, 127 outstanding, and `completed=false`.
- Reviewed the current open PRs and storage implementation. PR #90 (D1-only resource catalogue) remains draft/unmerged; PR #91 (user-data API) remains draft/unmerged and stacked on #90. Neither PR is deployed to Render production.
- Reconfirmed the storage architecture code is on `feature/storage-hardening`, not the active user-data branch. That Worker source contains the hardened `/v2/object` contract and D1-gated `/v2/public-assets` CDN route, while the production storage Worker was previously confirmed to expose the legacy `/v1/object` contract. Do not run the dual-provider migration runner until the hardened Worker and matching schema are integrated and deployed to a controlled environment.
- Audited the current `/api/document/content` handler on `migration/cloudflare-user-data-api`: it still requires `adminDb`, reads document metadata and user entitlements from Firestore, and streams Firebase Storage / Icedrive / other external providers. It does not yet resolve D1 document metadata to the R2/B2 storage registry, and therefore Read Online/Download are not yet wired to Cloudflare storage.
- The next implementation sequence is: (1) integrate and validate the hardened storage Worker plus its ordered D1 schema migrations into the active storage branch; (2) implement authenticated D1-only document metadata and entitlement checks with a concurrency-safe free-view allowance; (3) resolve the verified D1 storage manifest and proxy private R2/B2 reads through the storage Worker with range support and private/no-store headers; (4) wire public immutable assets to the versioned `/v2/public-assets` URL; (5) add server/client regression and signed-in E2E checks; (6) only then enable Read Online/Download and perform a small approved storage canary.
- The existing Worker secret upload reported by the user is acknowledged, but the app-side Render secret synchronization and authenticated production D1 read have not been independently verified in this session. Secret values were not accessed, copied into the repository, or recorded.
- No Firestore export, production D1 data, R2/B2 objects, Render deployment, Worker deployment, DNS, or customer data was changed in this session. No PR was merged.


### 2026-12-29 — Storage stack dependency clarification

- Verified PRs #85, #86 and #87 are closed and merged into the integration branch `migration/cloudflare-d1` (not into `main`). This branch contains the hardened storage Worker, multi-account ledger and D1 migrations 0003–0008.
- Confirmed those Worker and migration files are absent from `migration/cloudflare-user-data-api`, which is the head branch of PR #91. PR #90 remains based on `main`, and PR #91 remains stacked on PR #90. The storage stack is therefore not yet part of the application branch that would be deployed by either open PR.
- Do not change PR bases or merge the storage branch blindly: these are divergent stacks and require a deliberate integration/rebase with conflict resolution and CI. The safe next step is to construct a single integration branch containing the D1 catalogue, user-data API, storage Worker and migrations, then validate the full build and migration ordering before any production action.
- No branch merge, PR retarget, production deployment, D1 migration, Worker deployment, or data mutation was performed during this check.


### 2026-12-29 — Integration feasibility and CI checkpoint

- CI for current PR #91 head `60d558acdb3327b346efdc0e05ca404cbc3cf823` completed successfully (run `52398963733`). PR #90 head `2c4a0edf1360ad72c62c536cc0644dc5766cad93` also has successful CI (run `52384162732`); storage PR #87 head `622e8a446df2b4a9e533d24569f85f1516302629` has successful general CI and storage feature checks (runs `52359990030` and `52359989822`).
- Branch comparisons confirm PR #91 is a direct descendant of PR #90 (63 commits ahead, 0 behind). PR #90 is 14 commits ahead and 1 commit behind `main`. The storage stack branch `migration/cloudflare-d1` has diverged from `main` (299 commits behind, 2 ahead) and from the application branch (299 behind, 78 ahead). Do not merge this old integration branch directly into current application work.
- The storage code is a separate, validated stack: PRs #85 → #86 → #87 are merged into `migration/cloudflare-d1`, not `main`. The app stack remains PR #90 → #91. PR #90 and #91 remain open; no PR was merged or retargeted.
- The storage PR's changed files include Worker source/tests/configuration, migrations 0003–0008, `server.js`, `src/services/FirestoreService.js`, and `src/components/AdminDashboard.js`. The application PRs also modify `server.js` and `src/services/FirestoreService.js`; these are overlapping integration points and must be reconciled semantically, not overwritten by copying whole files.
- Safe integration strategy: start from the current PR #91 application head (not the stale `migration/cloudflare-d1` branch), transplant storage-only migrations/Worker/tests/config/docs, then port the storage-specific server and UI changes into the current application versions with targeted edits. Run the combined CI and storage tests on a dedicated integration branch before any merge or deployment.
- No production configuration, D1 schema/data, R2/B2 objects, Worker deployment, Render deployment, or DNS was changed during this checkpoint. Firestore export remains paused and its checkpoint untouched.


### 2026-12-29 — Storage integration branch established

- Created dedicated branch `integration/cloudflare-storage-document-delivery` from the current PR #91 head `57f74f9db5dd3d41b8552260822323e44ccfc8c5`; PR #90/#91 and production `main` remain unchanged.
- Confirmed the deployed `medidocs-storage-gateway` is running the hardened storage implementation and is bound to the production D1 database and R2 bucket. The Worker exposes authenticated `/v2/object` and versioned `/v2/public-assets` routes.
- Read-only inspection of the production D1 schema shows that the storage registry tables are not present yet. Do not enable document reads or run bulk storage migration until the ordered storage schema is reviewed and applied in a controlled environment.
- Transplanted the storage-only Worker source/config/tests and migrations 0003–0008 from the validated storage branch into this integration branch. This is source integration only; no D1 migration or Worker deployment was run.
- Application delivery remains gated: the current document endpoint still reads metadata and entitlements from Firestore, and the current D1 client has no atomic free-view allowance primitive. The next code step is to implement a D1-gateway atomic entitlement operation and a dedicated authenticated storage delivery route, then add regression coverage before wiring the UI.
- No Firestore export, customer data, R2/B2 objects, production D1 schema/data, Render deployment, Worker deployment, or PR merge was changed.


### 2026-12-29 — D1 document delivery implementation checkpoint

- Added `server/routes/d1-document-content.js` and registered it from `server.js`. The replacement `/api/document/content` route verifies Firebase identity, reads document metadata from the existing D1 gateway, checks access through the storage Worker, and streams private R2/B2 objects through `/v2/object` with Range and attachment/inline handling. It returns an explicit HTTP 409 for documents without a Cloudflare `storageKey`; it does not fall back to Firestore or external providers.
- Added migration `0009_document_access.sql` and Worker endpoint `POST /v2/document-access`. The endpoint checks D1 document/profile records, subscription and ban state, and uses a unique per-user/document access ledger plus a conditional D1 batch to enforce the three-distinct-document free allowance under concurrent requests. Migration 0009 backfills existing `freeDocumentViews` records already present in D1 to avoid charging repeat views twice.
- Added Worker tests for service authentication and atomic free-view SQL behavior. These are source-level tests; no D1 migration was applied and no live entitlement concurrency test has yet run against a staging D1 database.
- Opened draft PR #92 against `migration/cloudflare-user-data-api` (not `main`): https://github.com/Quranhub1/MediDocs/pull/92. The PR head is `b00137f2a21850825fd3a60e4edc7d2cc0cc7b49` at the last PR snapshot. GitHub currently reports no status checks for that SHA, so CI is not yet verified.
- Production D1 is still missing the storage registry schema; the Worker source and app route have not been deployed. Render production and PRs #90/#91 remain unchanged. Firestore export remains paused; no customer data or R2/B2 objects were modified.
- Before any deployment: run the Worker test suite and application build; review the complete migration order 0003–0009 and migration 0009 backfill query; verify D1 gateway and storage Worker use the same production DB and secret contract; test authenticated document access and concurrent free-view requests in staging; then validate Read Online/Download against a migrated canary document.


## 2026-12-29 — PR #92 CI lint remediation
- Inspected failing GitHub Actions run 974 on integration commit `7675f25`.
- All 17 resource and D1 user-data regression tests passed; storage migration runner syntax check passed.
- CI failed only because ESLint treated four warnings as errors: three pre-existing unused declarations in `server.js` and the intentional control-character guard in `d1-document-content.js`.
- Removed unused declarations and documented the targeted ESLint exception for the path-validation control-character regex.
- No production Worker, D1 schema, Render service, or document data was changed. Awaiting CI rerun before any deployment.


## 2026-12-29 — Document delivery integration validation
- The second CI attempt still failed on two remaining lint warnings: an unused share-token lifetime constant and the intentional control-character validation regex. Both have now been corrected without changing route behavior.
- Existing regression tests continued to pass (17/17) in both CI attempts; migration-runner syntax check also passed. The production build was skipped because lint failed first.
- Audited the current storage Worker source: `/v2/document-access` and `/v2/object` are present in the integration branch; the access endpoint verifies profile/subscription state and uses a unique user/document access record for the free-view allowance.
- Read-only inspection of the live production D1 database found none of the new storage registry or document-access tables. No migration was applied.
- Inspected the deployed storage Worker architecture: it is currently bound to the production D1 database and `medidocs-files` R2 bucket. No Worker deployment was performed.
- Next gate: obtain a clean CI run including lint and production build, then add explicit document-delivery and Worker access tests before any controlled schema migration or deployment.
- Firestore export remains paused; production and `main` remain unchanged.

## 2026-12-29 — Three-provider storage direction and PR #92 CI checkpoint

### User-approved storage direction
- Keep **iDrive, Backblaze B2, and Cloudflare R2** available together for the current MediDocs storage architecture. Do not plan an immediate iDrive retirement or force all existing iDrive documents through a bulk migration.
- Cloudflare R2 remains the preferred application/CDN delivery tier; Backblaze B2 remains a durable secondary/archive provider; iDrive remains a supported provider for existing and eligible new documents while the multi-provider design is completed.
- D1 should hold the authoritative document-to-provider/object manifest. The application should resolve a document through one authenticated delivery interface, with provider-specific resolution hidden behind the storage gateway. Provider fallback must be explicit, observable, and constrained by entitlement checks; never expose raw private provider URLs to clients.
- Preserve existing iDrive objects and metadata until a verified copy exists and deletion is explicitly approved.

### Current implementation gap
- PR #92's current `server/routes/d1-document-content.js` requires a `storageKey` beginning with `documents/` and streams through the Cloudflare storage Worker `/v2/object` route. It currently returns HTTP 409 for documents without a Cloudflare storage key; it does not yet resolve an iDrive provider record.
- The integrated storage Worker currently implements R2 and Backblaze B2 provider paths. iDrive is not yet represented as an active provider in the integrated storage account registry or document delivery resolver.
- Therefore, the three-provider direction is recorded, but iDrive support is **not implemented or verified yet**. Do not claim Read Online/Download already work across all three providers.
- Next implementation: inspect existing iDrive metadata/source fields and current iDrive access contract; define a provider-neutral D1 manifest (provider, account/bucket reference, object key or protected source reference, state/version/checksum); add a secure iDrive resolver/adapter without storing credentials or share secrets in document rows; then add provider-specific authorization, range/stream, failure and fallback tests. Keep iDrive fallback disabled for any source that cannot be accessed under its legitimate configured account/API contract.

### CI checkpoint
- PR #92 `integration/cloudflare-storage-document-delivery`, head `1bdfdce620c5220f3e7461c3de9dc52ccd647d8e`, remains open and draft, based on `migration/cloudflare-user-data-api`; it is not based on `main`.
- GitHub Actions run `52455121792` (run #977) completed successfully. The build-and-inspect job passed resource projection regression tests, R2 migration runner syntax, ESLint, production build, and build-output verification.
- This CI result validates the current branch pipeline only. It does not validate live iDrive/B2/R2 reads, staging D1 migrations, signed-in end-to-end document delivery, or production deployment.
- No production Worker/Render deployment, D1 migration, provider migration, or customer-data mutation was performed for this checkpoint. Firestore export remains paused and untouched.

### Next steps
1. Inspect the existing iDrive metadata and supported access mechanism in the current app and storage code.
2. Design and implement the provider-neutral D1 manifest and iDrive adapter alongside the existing R2/B2 adapter.
3. Add provider resolution, authentication, range, error handling, and parity tests for iDrive, B2, and R2.
4. Verify ordered D1 migrations and provider inventory in a controlled environment before production rollout.
5. Keep PR #92 unmerged and production unchanged until the three-provider route and signed-in canary are verified.

## 2026-12-29 — Storage topology clarification: iDrive is secondary; Icedrive retirement

- User clarified the intended provider roles: **Cloudflare R2 is the primary application storage/delivery tier; Backblaze B2 and iDrive are both secondary storage providers**. iDrive is not a primary delivery tier.
- **Icedrive is the legacy provider to phase out.** The goal is to migrate eligible Icedrive-held documents into the supported storage topology (R2 primary, with B2 and iDrive secondary copies/targets), verify each copy and the D1 manifest, and only then retire Icedrive usage.
- The provider-neutral D1 manifest must distinguish the primary R2 object from secondary replicas and record provider/account reference, object key, state, version, size/checksum, verification time, and migration status. Delivery should prefer the verified R2 primary; secondary providers support durable copies and controlled recovery/replication rather than being treated as equal public delivery origins.
- Migration must be resumable and idempotent, preserve source identifiers, verify checksum and byte length after each copy, and retain Icedrive originals until all required target copies and application reads are verified. Do not delete or disable Icedrive source records as part of implementation.
- Current PR #92 code still only supports R2/B2 in its integrated storage gateway and returns 409 for document rows without a Cloudflare storage key. iDrive secondary replication and Icedrive-to-target migration are not implemented yet.
- No production configuration, D1 schema/data, provider objects, or customer records were changed for this clarification. PR #92 remains open/draft and production remains unchanged.



## 2026-12-29 — Distributed document placement across storage providers

- User clarified the intended model: **different documents may be stored on different providers**. A document may have Cloudflare R2 as its assigned storage location, another may be stored in Backblaze B2, and another in iDrive. The providers are not required to hold identical copies of every document.
- Treat this as a multi-provider, provider-neutral document placement architecture. D1 is the authoritative manifest mapping each MediDocs document to its active provider, provider account/bucket reference, object key, state, size/checksum, version, and verification metadata.
- The application should use one authenticated document-delivery interface. The storage gateway resolves the document's assigned provider and streams it securely; clients should not need to know which provider holds the object or receive raw private provider URLs.
- Provider placement should be policy-driven (capacity, cost, reliability, document class, region/compliance requirements, and provider availability), with deterministic routing and an auditable reassignment/migration process. Optional replicas can be supported for selected documents, but replication is not the default assumption and must not be confused with the user's requested distribution model.
- Cloudflare R2 can still provide edge delivery where the object is in R2. B2 and iDrive objects need secure gateway delivery or an explicitly designed edge-proxy/cache path; do not claim that every provider automatically receives Cloudflare CDN treatment.
- Existing Icedrive-held documents remain a separate migration source to be assigned to an approved destination provider. Keep originals until the destination copy, D1 manifest, and application read path are verified. Do not delete source objects as part of this design step.
- Implementation status is unchanged: current PR #92 delivery route is R2-key-centric and the integrated Worker supports R2/B2 paths, not the complete provider-neutral placement resolver or iDrive adapter. No code, production configuration, D1 data, or provider objects were changed for this clarification.
- Next step: audit existing document metadata and provider inventory, determine the actual iDrive product/API contract, then implement the provider-neutral manifest and resolver with tests before changing document placement or production data.


## 2026-12-29 — Critical correction: equal independent primary storage providers

- **This entry supersedes any earlier wording in this log that describes Cloudflare R2 as the primary tier and Backblaze B2 or iDrive as secondary, backup, archive, or replica providers. That earlier interpretation was incorrect.**
- User's intended architecture is three equal, independent primary storage providers: Cloudflare R2, Backblaze B2, and iDrive. Each provider stores its own assigned documents and is an active source of truth for those documents. No provider is designated as backup or secondary.
- Documents are distributed across providers; they do not need to be copied to all providers. Replication, if ever introduced, must be an explicitly optional feature and is not part of the default architecture.
- D1 is the central document-location registry. Each document record must identify its owning provider, provider account/bucket, object key, version, state, size/checksum and verification metadata. The document's provider assignment determines where its content is read from and written to.
- MediDocs must expose one authenticated document API and a provider resolver that dispatches reads, writes, range requests and deletes to the assigned provider. Provider failure must not silently imply that a backup exists or trigger a read from an unrelated provider. Any reassignment between providers must be an explicit, tracked migration that preserves document identity and access controls.
- Cloudflare R2 objects may use Cloudflare edge delivery. B2 and iDrive require their own supported secure gateway/proxy delivery paths; do not claim they are automatically backed by R2 or share R2's CDN behavior.
- Icedrive remains a legacy source to be migrated into one of the three equal providers according to the document-placement policy. Do not assume every Icedrive document must land in R2, and do not delete originals until the chosen destination and application reads are verified and deletion is explicitly approved.
- Current code status remains unchanged: PR #92's app delivery route is R2-key-centric and the integrated Worker has R2/B2 support; the complete provider-neutral resolver and iDrive adapter are not implemented. No production changes or object movements were made for this clarification.


## 2026-12-29 — Additional Backblaze account onboarding request

- User created another Backblaze bucket under a separate Backblaze account and wants its Key ID and Application Key connected to MediDocs.
- Read-only code audit of `workers/medidocs-storage-gateway/worker.js` on `integration/cloudflare-storage-document-delivery` found an account-registration handler at `POST /v1/admin/accounts`. It accepts Backblaze account email, bucket name, regional S3 endpoint, Key ID and Application Key; the implementation encrypts credentials through the Worker credential vault before storing them in D1. New accounts are initially paused and require account verification before allocation.
- The integration branch registration validator currently allows provider `backblaze-b2` and `cloudflare-r2`. It does not require a new Worker secret for each B2 account when the registry-based registration path is used. The legacy `B2_KEY_ID` / `B2_APPLICATION_KEY` environment variables are only a compatibility path for the fixed `b2-primary-bucket` record.
- Safety gate: do not submit the new credentials until the deployed Worker route, compatible D1 schema, credential-vault secret and account verification path are confirmed. No credential was received or exposed; no endpoint was called; no D1 row, Worker secret, bucket, or object was changed.
- Next step: verify deployed Worker route/version and live D1 migration readiness. Then onboard the new bucket through the authenticated registration endpoint using a secure local PowerShell prompt for the Application Key, verify the account and inventory, and enable it only after verification.


## 2026-12-29 — Second Backblaze bucket allocation confirmed

- User confirmed the new Backblaze bucket should receive a **10 GB MediDocs capacity allocation**. Region is not a placement/allocation constraint.
- The bucket's actual S3 endpoint still must match the bucket's Backblaze region for API registration; this is a connection parameter, not a storage-placement policy. Do not guess an endpoint from the existing account's bucket.
- Production Worker architecture was inspected read-only. The deployed `medidocs-storage-gateway` currently exposes its workers.dev hostname and has R2 plus production D1 bindings. The live architecture inspection did not establish that the new-account registration route, credential vault, or multi-account B2 path is deployed.
- A direct read-only D1 schema query using the previously recorded database identifier returned Cloudflare 404 (database not found). The Worker architecture response surfaced a different-looking D1 identifier; resolve the authoritative database identifier and inspect the live schema before attempting account registration.
- No new account credentials were submitted, no endpoint was called successfully, and no production D1 row, Worker secret, bucket, object, deployment, or allocation was changed.
- Next: resolve the exact live D1 database identifier; verify the deployed Worker version and registration/vault support; confirm the bucket-specific S3 endpoint from Backblaze account metadata; then register the account paused with a 10 GB allocation through the encrypted credential-vault flow. Keep the Application Key out of chat and logs.


### Live prerequisite check — corrected database ID and schema finding (2026-12-29)

- Resolved the production D1 database UUID directly from Cloudflare's D1 database list: `602c38c7-5b97-4891-9a16-d8b928cc538c`. The earlier failed query used an incorrectly transcribed UUID; no database mutation occurred.
- Read-only query against the correct production database found only `firestore_documents` and `medidocs_storage_usage` among tables matching storage/document names. The required multi-account storage registry and account-registration schema are not present.
- The deployed storage Worker architecture inspection confirms R2 and D1 bindings, but does not expose a deployed multi-account B2 account registry or credential-vault readiness. Treat new-account registration as blocked until the compatible Worker and ordered D1 schema are deployed through the approved rollout.
- The requested 10 GB allocation is recorded. Region is not a placement constraint, but the exact bucket S3 endpoint remains required for a valid Backblaze connection and must be obtained from the bucket's actual Backblaze region rather than guessed.
- No production changes were made. Keep the new account unregistered/unallocated pending the implementation and deployment gate.


### 2026-12-29 — Backblaze 10 GB registration limit aligned

- User confirmed a 10 GB allocation for the additional Backblaze bucket and stated that region is not an allocation constraint.
- Read-only production inspection confirms the deployed storage Worker is still on its older deployment and production D1 lacks the multi-account registry tables. No production migration or deployment is safe yet.
- Updated the integration Worker registration cap from 9.5 GB to 10,000,000,000 bytes (decimal 10 GB), leaving the existing fixed-provider operational caps unchanged. Updated the validation error text.
- Added a Worker regression test that registers a Backblaze account with exactly 10 GB, verifies the account remains paused, and asserts the Application Key is not stored as plaintext in the registration batch.
- The registry migration currently models Cloudflare R2 and Backblaze B2 only; iDrive is not yet implemented in this branch and must not be represented as supported.
- No credentials were submitted, no live account was registered, and no production D1 schema/data, Worker deployment, Render deployment, bucket, or object was changed.


- Extended the integration branch CI workflow to execute the complete storage Worker regression suite (node --test workers/medidocs-storage-gateway/worker.test.mjs); previously CI omitted these tests, so the new 10 GB registration test would otherwise not run in pull-request validation.


### 2026-12-29 — Staging registry schema inspection

- Located the existing staging D1 database and confirmed that migrations 0003–0008 are already represented there: account, bucket, object, event, object-version, and version-inventory tables exist.
- Staging D1 does not contain the Firestore export table or the medidocs_document_access ledger. Migration 0009 includes a backfill query against firestore_documents, so it cannot be applied unchanged to this staging database; the staging test plan must either seed the expected Firestore fixture table or use a migration variant that safely handles its absence.
- Staging storage Worker is deployed and bound to the staging D1 database and staging R2 bucket. Its live route implementation and vault-secret readiness have not yet been confirmed, so no account-registration request or credential submission was attempted.
- The latest PR #92 CI run (#986) has passed the resource projection regression tests, the newly added full storage Worker regression suite (including exact 10 GB Backblaze registration and encrypted-credential assertions), and the migration-runner syntax check. Lint and production build were still running at this checkpoint.
- No staging or production database mutation, Worker deployment, bucket registration, or object operation was performed.


### 2026-12-29 — Make document-access migration safe across environments

- Split the optional Firestore historical free-view backfill out of migration 0009. The core migration now creates only the unique document-access ledger and index, so it can run on staging or production even when the optional Firestore export table is absent.
- Added a separate one-time backfill SQL file. It must only be executed after checking sqlite_master and verifying the expected export-table columns; no backfill is run automatically against an unknown schema.
- Confirmed CI run #986 completed successfully: resource projection tests, storage Worker regression tests, migration-runner syntax check, ESLint, production build, and build-output verification all passed.
- This is a migration safety correction only. No D1 migration has been applied and no live rows were changed.


### 2026-12-29 — Staging document-access ledger applied

- Applied the corrected core migration 0009 to the non-production medidocs-staging D1 database only. The medidocs_document_access table and its user/view-time index were created successfully.
- Verified the migration request succeeded with D1 reporting changed_db=true. No historical backfill was attempted because staging has no firestore_documents export table.
- Production D1 remains unchanged. No Worker or Render deployment, account registration, credentials, bucket or document operations were performed.

### 2026-12-29 — IDrive e2 connection details received

- User supplied an IDrive e2 S3-compatible endpoint (s3.us-west-4.idrivee2.com), region code (us-west-4), and an access key ID. The secret access key was not supplied and must never be requested in chat; use a secure local prompt only after the supported registration path is deployed and verified.
- This confirms the intended third independent storage provider is IDrive e2, not consumer iDrive backup. Its region is a required S3 signing/endpoint parameter, not a placement or capacity restriction.
- Read-only inspection of the current integration branch Worker confirms account registration currently accepts only backblaze-b2 and cloudflare-r2; credential encryption and verification are currently specialized for those providers. IDrive e2 is not registered, verified, inventoried, or routable yet. Do not treat the generic S3-compatible request-signing code as complete IDrive support.
- Next implementation work: add an explicit IDrive e2 provider adapter and registry validation; encrypt its access key ID/secret pair in the existing vault; verify bucket access and inventory; support object reads, writes, byte ranges, deletes, and error handling through the provider-neutral location resolver; add regression tests. Keep new account paused until verification and explicit activation approval.
- No access key ID or secret was copied into the repository/progress log. No account registration, credential submission, D1 mutation, deployment, bucket operation, or document movement was performed. Production remains unchanged.

### 2026-12-29 — Secure credential onboarding for Backblaze B2 and IDrive e2

- Extended the storage Worker account-registration API to accept IDrive e2 as an explicit provider, validate its regional S3 endpoint and region, and encrypt its access key ID/secret pair with the existing AES-GCM credential vault. Backblaze B2 registration remains supported and retains its 10 GB per-bucket cap.
- Added D1 migration 0010 to expand the account-provider CHECK constraint to include idrive-e2 while preserving existing account IDs and account metadata. This migration has been committed to the integration branch only; it has not been applied to staging or production.
- Added Worker regression coverage for encrypted IDrive e2 registration and rejection of mismatched endpoint/region values before any D1 write.
- Added scripts/register-storage-accounts.ps1. It collects the Backblaze Application Key and IDrive Secret Access Key using PowerShell secure prompts, posts them over HTTPS to the authenticated Worker registration endpoint, and prints only account/bucket IDs and paused status. The Backblaze endpoint/region and IDrive bucket/capacity are prompted rather than guessed. The gateway admin token can be supplied via MEDIDOCS_STORAGE_SECRET or entered securely.
- IDrive e2 verification, when invoked, tests S3-compatible bucket listing but deliberately leaves the account paused and allocation-disabled. The full IDrive object read/write/range/delete and inventory adapter is not yet implemented; this work only makes safe credential registration possible. Backblaze B2 retains its existing verification path.
- No credentials were submitted, no account was registered, no migration was applied, and no Worker/Render deployment or object operation occurred. PR #92 remains open and draft; production is unchanged.
- CI run #996 was queued for commit eebc597f6a858b2c2c59671602ac69222d20fd81 at the time of this progress entry; its result must be checked before treating validation as complete.

### Follow-up validation — IDrive migration dependency preservation and onboarding script behavior

- Corrected migration 0010 after a SQLite foreign-key simulation showed that rebuilding only the parent account table would fail while child tables referenced it. The migration now rebuilds the dependent storage table chain (accounts, buckets, objects, object versions, and version inventory), preserves existing rows/IDs, drops children before parents, restores the same table names, and recreates the existing indexes.
- Updated the PowerShell onboarding script so a failure registering one provider is reported without preventing the second provider registration attempt. The script still suppresses credential output and clears secret-bearing variables after each request.
- CI run #996 completed successfully for the Worker and tests: storage Worker regression suite (including the new IDrive encrypted-registration and endpoint-region validation tests), migration-runner syntax check, lint, production build, and build-output verification all passed. A follow-up CI run #998 was queued after the migration correction; its result remains pending.
- Migration 0010 has not been applied to staging or production. No keys have been submitted, no accounts registered, and no Worker/Render deployment or production change occurred.


### 2026-12-29 — Staging onboarding gate inspection and local PowerShell recovery

- User's local checkout is now on `integration/cloudflare-storage-document-delivery`; the branch fast-forward pull completed and the unrelated local `package-lock.json` modification was stashed (not discarded). The PowerShell onboarding script exists and its parser check returned no syntax errors.
- PR #92 remains open/draft and unmerged at head `e8cb243963314d5be1b976aaf9236b4e3f4542c1`. GitHub Actions CI run #1000 completed successfully for this exact head.
- Live staging Worker inspection confirms `medidocs-storage-gateway-staging` is deployed and bound to staging D1/R2. Cloudflare lists secret bindings named `MEDIDOCS_STORAGE_SECRET` and `MEDIDOCS_STORAGE_VAULT_KEY`; secret values were not accessed. Binding-name presence does not independently prove the vault key is valid at runtime.
- Read-only staging D1 inspection confirms the storage registry tables exist and `PRAGMA foreign_key_check` returns no violations. However, the current `medidocs_storage_accounts` schema still has its earlier provider constraint/schema; migration 0010 is not applied. Therefore the current staging database is not ready for IDrive registration.
- The staging Worker deployment predates the latest PR #92 head; it has not been deployed from the integration branch. No registration endpoint was called, no credentials were submitted, and no staging or production data/configuration was changed.
- Next: safely test migration 0010 against an isolated copy of the staging schema, then apply it to staging only after table/index/row-count/FK validation; deploy the matching Worker to staging; exercise a non-production registration/verification test with disposable credentials before asking the user to run the local script. Keep production untouched.


### 2026-12-29 — Staging migration 0010 applied and integration Worker deployed

- Reconstructed the live staging storage-table schema and index set from read-only D1 metadata, then ran migration 0010 against an isolated in-memory SQLite database with representative linked account/bucket/object/version/inventory rows. Simulation passed; all sample rows survived, foreign-key check was empty, and an `idrive-e2` account passed the expanded provider constraint.
- Applied the exact migration 0010 SQL to non-production D1 database `medidocs-staging` only. D1 reported successful execution. Before/after counts were preserved: 2 accounts, 2 buckets, 0 objects, 0 object versions, 0 version-inventory rows, and 0 events.
- Post-migration checks passed: `PRAGMA foreign_key_check` returned no violations; all six storage tables remain; the accounts provider schema was rebuilt with the `idrive-e2` provider value accepted in the isolated constraint test.
- Deployed the integration branch `workers/medidocs-storage-gateway/worker.js` to the existing staging Worker `medidocs-storage-gateway-staging` using the existing staging R2 and D1 bindings. Existing `MEDIDOCS_STORAGE_SECRET` and `MEDIDOCS_STORAGE_VAULT_KEY` secret bindings were retained; secret values were not read or changed. New staging deployment/version: `efea0e55-cc4a-4097-87e4-8edbb635b045` / `f955795e-1a6f-436f-af4a-5bc16e3c9e0e`.
- Production Worker, production D1, Render, production credentials, and provider objects were not changed. No B2 or IDrive credentials were submitted and no storage accounts were registered.
- Remaining validation: execute HTTP smoke tests against the staging Worker (unauthenticated admin request must return 401; safe read-only health/registry check), confirm vault encryption at runtime without using real credentials, and test disposable provider registration only after endpoint behavior is verified. The PowerShell onboarding script must still not be run against production.


### 2026-12-29 — Staging admin authentication smoke test

- User executed an unauthenticated GET request against the deployed staging `/v1/admin/registry` endpoint from PowerShell. The gateway returned HTTP 401, matching the expected authorization guard response.
- Inspected the deployed integration-branch Worker source: `GET /v1/admin/registry` and `POST /v1/admin/accounts` both require the configured bearer secret; `GET /health` is a non-mutating health/configuration-presence endpoint. The health response exposes only service readiness and binding-presence booleans, not secret values.
- The source confirms IDrive e2 registration encrypts credentials and creates the account paused. Its verification path intentionally keeps IDrive paused; the full IDrive object read/write/range/delete and inventory adapter remains incomplete. Therefore do not register real provider credentials yet, and do not activate or allocate either provider.
- Remaining staging checks: read-only `GET /health` should return HTTP 200 with D1/R2/vault binding-presence flags; unauthenticated `POST /v1/admin/accounts` should return HTTP 401 without creating a row. Then run the existing Worker regression suite/CI against the exact branch head. Production remains unchanged.


### 2026-12-29 — Staging health/auth checks and CI confirmation

- User ran the staging health endpoint: `/health` returned `ready`; `d1LedgerConfigured=True`, `r2BucketConfigured=True`, and `credentialVaultConfigured=True`.
- User repeated unauthenticated `GET /v1/admin/registry` and received HTTP 401; unauthenticated `POST /v1/admin/accounts` also returned HTTP 401. These confirm the expected auth guards without creating registry rows.
- GitHub Actions CI run #1003 completed successfully on PR #92 head `9cdfd2c8153b39f20848e0dd0324a57f73d4725d`.
- Further source review confirms IDrive e2 is not yet a usable storage backend: registration encrypts its S3 credentials, but verification intentionally leaves it paused; upload selection, provider inventory/version accounting, and other lifecycle paths remain B2-specific. Do not register real IDrive credentials, activate it, or allocate documents until those paths are made provider-neutral and covered by tests.
- Production remains unchanged. PR #92 remains draft and unmerged.


### 2026-12-29 — Provider-neutral S3 lifecycle implementation (integration branch)

- Replaced the B2-named dynamic S3 request path with a provider-neutral S3-compatible request adapter used by registered Backblaze B2 and IDrive e2 buckets. It signs requests using each account's encrypted credentials and the bucket's configured region.
- Added strict endpoint validation: HTTPS only, no embedded credentials/ports/path/query/fragment, and exact provider-specific regional host matching. This prevents arbitrary endpoint routing and rejects provider/region mismatches before a network request.
- Unified B2 and IDrive under the versioned-S3 lifecycle contract: upload version IDs are recorded, overwrites remain blocked pending safe historical-version retirement, inventory uses S3 ListObjectVersions, and exact historical-version deletion/reconciliation use provider version IDs.
- IDrive account verification now checks the bucket's versioning configuration. Accounts remain paused unless versioning is enabled; the upload path rechecks versioning before sending each IDrive PUT so a later suspension cannot silently break version accounting.
- Added regression tests for accepted B2/IDrive regional endpoints, wrong-provider hosts, HTTP endpoints, credential-bearing endpoints, host suffix spoofing, and versioned-provider classification.
- Public IDrive e2 S3 API documentation lists ListObjectVersions, Get Bucket Versioning, and Put Bucket Versioning; it also states that versioning can be suspended but not fully disabled. MediDocs does not silently change the user's bucket configuration; enable versioning in the provider console before verification.
- GitHub Actions CI was queued for the endpoint-validation/test commit (run #1007) at the time of this entry; the latest upload guard commit requires its own CI result. No real provider credentials were submitted, no IDrive/B2 account was registered or activated, and no production or staging Worker/D1 resource was changed.
- PR #92 remains draft and unmerged. Production remains unchanged.

- Follow-up lifecycle audit extended the overwrite guard to IDrive as well as Backblaze, corrected provider-identifying response headers and inventory event metadata, and retained the legacy fixed-B2 endpoint as a separate compatibility route.

- CI review exposed a missing provider field in two historical-version SQL projections after the adapter was generalized. Added the joined account provider to both projections, aligned fixtures, and added an IDrive overwrite-protection regression test. Earlier CI failures are treated as failed validation, not as passing checks; the latest branch head must pass a fresh run.

- Added direct adapter tests proving IDrive requests are signed for the configured regional S3 host, carry byte-range headers, and reject spoofed endpoints before fetch. The regression suite now tests both endpoint policy and the actual request construction.

- The next CI pass confirmed the historical-version adapter fix; two pre-existing assertions needed case-insensitive matching after the generalized error message changed capitalization. Updated those assertions. Fresh CI on the resulting head is pending.

- CI run #1015 isolated one remaining case-sensitive assertion in the Backblaze name-only deletion test. Updated the assertion to match the generalized provider-neutral message without case sensitivity; no runtime behavior changed.

- Follow-up verification-path audit found an IDrive-only block-scope defect: decrypted credentials were scoped to the initial bucket-list branch and unavailable to the subsequent versioning check. Hoisted the credential variable to the verification transaction scope and retained the same decrypted value for both signed requests.

- Added an end-to-end unit test for IDrive account verification: it encrypts test credentials with the vault key, verifies the initial bucket-list request and the subsequent versioning request both use the decrypted key, and confirms account activation occurs only after versioning reports Enabled.

- Added an IDrive-specific ListObjectVersions inventory test covering signed regional requests, ordinary object versions, delete markers, byte totals, and pagination completion.


### 2026-12-29 — Provider-neutral S3 adapter validated and deployed to staging

- CI run #1019 passed on the provider-neutral S3 implementation commit: resource projection tests, Storage Worker regression tests (including IDrive verification and version inventory), migration-runner syntax check, lint, production build, and build-output verification.
- Deployed the validated integration Worker to the existing staging script medidocs-storage-gateway-staging. Deployment ID: 58a37ff2-1809-4d85-99d6-9d55689d776a; version ID: f999427a-7ce4-41e5-9fb2-0266fbc07934.
- Confirmed after deployment that the staging Worker retains its R2 bucket binding, staging D1 binding, MEDIDOCS_STORAGE_SECRET, and MEDIDOCS_STORAGE_VAULT_KEY secret bindings. No secret values were read or changed.
- Deployment is staging-only. No Backblaze or IDrive credentials were registered, no provider bucket was activated, no documents were uploaded/deleted, and production Worker/D1 remain unchanged.
- Runtime /health and unauthorized endpoint smoke checks still need to be repeated against the newly deployed version; the public workers.dev URL was not accessible through the available web fetch, so no runtime health result is claimed for this deployment.
- PR #92 remains draft and unmerged.

### 2026-12-29 — Staging smoke verification and Cloudflare-only document actions

- User verified the latest staging Worker: `/health` returned `ready`; D1, R2, and credential-vault bindings all reported configured. Unauthenticated registry and account-registration requests both returned HTTP 401 as expected. No account was created.
- Confirmed GitHub Actions CI run #1021-equivalent latest-head run (commit `3eee961ff1577c9d66a6db401494c8de585c8569`) completed successfully.
- Updated `src/utils/documentActions.js`: every document with a valid MediDocs resource path now resolves through authenticated `/api/document/content`, independent of legacy URL fields. Removed Firebase Storage downloads, direct external URL downloads, and Icedrive pop-up fallback.
- Updated `src/components/DocumentReader.js`: removed direct Firebase Storage and external URL reader fallbacks. Reader now requests the authenticated Cloudflare content route; documents without a valid resource path are reported as not yet registered in Cloudflare rather than silently served from a legacy provider. Firebase Authentication remains in use for identity tokens.
- These app-side changes are committed on `integration/cloudflare-storage-document-delivery`; fresh CI validation is pending. PR #92 remains draft and unmerged.
- No production deployment, production D1 change, provider credential registration, provider activation, document migration, or deletion was performed.
- Next: validate frontend lint/build and add focused tests for Cloudflare document-path resolution; inspect the Office-document viewer path; then perform authenticated staging read/download tests against a known migrated object before any production rollout.

- Follow-up cleanup removed the now-unused legacy viewer branch variables and corrected the reader timeout message so it no longer suggests direct-download fallback. Latest app integration head: `594951d83c2d9105200c5a88cc6216ab2d1beb1b`.
- Office-format delivery remains a separate unresolved item: the current private Cloudflare content endpoint streams authenticated bytes, while the existing Office web-viewer helper expects an unauthenticated/JSON link flow that is not implemented by this endpoint. Do not claim DOC/DOCX/PPT/XLS browser preview is validated; PDF and image delivery remain the immediate staging targets.
- CI for the app-side routing changes must be confirmed on the latest head before treating the changes as validated.

- CI for the first frontend pass exposed two lint issues in `DocumentReader.js`: an obsolete viewer-kind variable and a source-label reference to the removed legacy provider variable. Both were corrected; latest code head is `318419e350296c01aa5976f11d46d031b0a0f2bd`.
- Fresh CI run `52475250328` is queued for that code head. Earlier runs on intermediate commits failed at lint and are not treated as validation. Storage Worker regression tests passed in those runs (47/47), but full CI must pass on the latest head.


### 2026-12-29 — Cloudflare document-routing regression coverage

- User completed the latest staging smoke test: /health returned ready, D1/R2/vault bindings were all present, and unauthenticated registry and account-registration requests both returned HTTP 401. No account was created.
- Added src/utils/documentActions.test.js with focused tests for canonical resource-path construction, normalized full paths, malformed/traversal path rejection, Cloudflare content/download URL generation, reader event dispatch, and rejection of legacy-only Icedrive URLs.
- The prior frontend integration head passed CI run 52475292134. The new test commit is d7951773f789cbf88f5317b3d8fa7b5ff2188c6e; a fresh CI run is required for this new test file before validation is complete.
- Code review found the Office preview helper requests /api/document/content?link=1, but the current Express route only streams authenticated content and does not implement that link response. Office preview therefore remains unsupported; do not send private document bytes to Microsoft's viewer or enable an unauthenticated link without a signed, expiring gateway token design.
- Next validation: run CI on the new head, then add authenticated staging read/range/download tests against a known migrated object. Keep provider accounts unregistered until real-provider capability and inventory tests are approved. Production remains unchanged; PR #92 remains draft and unmerged.


### 2026-12-29 — CI coverage correction

- Confirmed the newly added src/utils/documentActions.test.js was not included in the existing CI workflow: the workflow ran server and Worker node:test suites but did not invoke the React Scripts/Jest frontend test runner.
- Updated .github/workflows/ci.yml to run the frontend regression suite with CI=true npm test -- --watchAll=false --runInBand before lint/build. This ensures the Cloudflare document-routing tests are actually executed in CI rather than merely linted and bundled.
- CI run 52475689719 had passed resource projection tests, Storage Worker tests, migration-runner syntax and lint; its production build was still in progress at last inspection. The workflow change is now on the PR head and requires a fresh CI run.
- Office preview remains intentionally unimplemented until the signed, expiring external-viewer delivery flow is designed and tested. The current Express content endpoint does not implement link=1, so Microsoft Office preview must not be represented as working. No private file is exposed to a third-party viewer.
- Production remains unchanged; PR #92 remains draft/unmerged; no provider accounts, credentials, or document migrations were activated.

### 2026-12-29 — Frontend CI regression correction

- Inspected failed CI run 52475929833 on the integration branch. The resource projection suite, all 47 Storage Worker tests, and migration-runner syntax check passed; the newly enabled Jest suite exposed one real failing assertion.
- Root cause: `getDocumentFullPath` stripped leading slashes from stored full paths but did not strip trailing slashes, despite the normalization contract and regression test.
- Corrected `src/utils/documentActions.js` to trim both leading and trailing path separators before validating the canonical eight-segment resource path.
- Fix commit: `a7afc8f52235b947e1ea82c4c50108cd6c7a7aa7`. Fresh CI must pass on this exact head; lint and production build were skipped in the failing run because Jest failed first.
- PR #92 remains open, draft, and based on `migration/cloudflare-user-data-api`; it is not merged to `main`. Production Worker, D1, Render, credentials, and documents remain unchanged.
- Office preview remains unsupported pending a signed, short-lived external-viewer access design. Do not expose private document URLs to Microsoft or another external viewer without explicit review.

### 2026-12-29 — Authenticated document delivery regression coverage

- CI run #1034 passed on code commit `a7afc8f52235b947e1ea82c4c50108cd6c7a7aa7`: resource projection tests, 47 Storage Worker tests, migration-runner syntax, frontend Jest, ESLint, and production build all succeeded.
- Audited `DocumentReader.js` against `server/routes/d1-document-content.js`. The Office reader path requests `link=1`, but the server does not implement signed-link delivery. This is a real integration gap; no claim of working Office preview is made.
- Kept the Microsoft Office external-viewer route unimplemented rather than exposing private documents to a third-party viewer without an explicit privacy decision.
- Added `server/routes/d1-document-content.test.js` covering Firebase authentication, anonymous-account rejection, malformed path rejection, D1 gating, authenticated Worker access, byte-range forwarding, private/no-store headers, inline disposition, and rejection of non-assigned storage keys.
- Added the new route test file to the CI resource regression test command. Latest commits: `281a154` (test file), `116a706` (test naming), `4d8e621` (CI invocation). Fresh CI is required on the latest PR head before considering this coverage validated.
- PR #92 remains draft/open/unmerged. Production Worker, D1, Render, provider credentials, and customer documents remain unchanged.


### 2026-12-29 — Streaming route test harness correction

- Latest CI run #1038 exposed a test-harness dead wait: the route awaited `stream.pipeline()`, which already resolves only after the response stream finishes, while the test then attached a new `finish` listener after completion. That listener could never fire and caused the test runner to cancel the remaining case.
- Removed the redundant post-handler finish wait; assertions now run after the route's awaited pipeline has completed. This changes test synchronization only, not production delivery behavior.
- Fix commit: `e7a1f0707596913860ac97b04bbe35c2eb66c93d`. A fresh CI run on this commit is required. PR #92 remains draft/open/unmerged; staging and production services/data remain unchanged.


### 2026-12-29 — Firestore export resume preflight after quota reset

- Rechecked the production D1 database read-only before resuming the paused Firestore export. The `firestore_documents` table currently contains **8,153 rows** (one more than the prior progress note's 8,152 copied documents).
- Production D1 currently has the expected document table plus migration metadata tables, but `medidocs_migration_state` and `medidocs_database_meta` contain no rows. The earlier export cursor (1,396 collection paths visited; 127 outstanding) is therefore not recorded in those D1 tables and must be recovered from the original export runner's persisted checkpoint before resuming.
- The current integration branch contains no Firestore-to-D1 exporter; `google-apps-script/Code.gs` is an email gateway, not an export runner. No connected Firebase/Firestore source-export action is available in this session. The production D1 checks were read-only; no export, overwrite, deletion, or production mutation was performed.
- Resume gate: recover the exact original exporter entry point and its persisted cursor/state, then compare source and destination counts and resume idempotently. Do not restart from the beginning or mark the export complete based only on the D1 row count.


### 2026-12-29 — Secure provider credential rotation endpoint

- Added authenticated `PUT /v1/admin/accounts/{id}/credentials` for existing Backblaze B2 and IDrive e2 accounts. The endpoint validates the payload, checks access-key fingerprint uniqueness, encrypts credentials with the existing vault key, and updates the existing account in place.
- Credential rotation pauses the account and clears its last verification timestamp until the normal verification endpoint succeeds. The existing bucket row, capacity, usage, objects, and history are preserved. An audit event records only provider/account/bucket metadata; no credential values or fingerprints are stored in the event.
- Added regression coverage for encryption, paused status, bucket preservation, missing account, duplicate fingerprint, and malformed payload.
- Validation is pending: run the Worker test suite and CI against this commit. No staging deployment or provider credential mutation was performed. IDrive remains unavailable for allocation until the new key is rotated into the existing record and bucket verification/versioning succeeds.


- CI run #1043 for the credential-rotation change stopped at a pre-existing document-content route regression: the handler returned 503 for an unmigrated document before checking its storage key, while the contract/test expects 409 for that document state. Reordered the configuration gate to occur after the D1 document and storage-key checks; no delivery behavior changes for migrated documents. Fresh CI is required.


- CI run #1044 identified a test-module import omission: the credential-rotation helper was exported by the Worker but not included in the test file's named imports. Added the missing import; the route authentication test already passed. Run #1045 will validate the corrected test module.

- Triggered a fresh PR CI run after correcting the Worker test import; the prior run's three failures were all the same missing named import, not endpoint execution failures.


- CI run #1045 exposed a malformed-payload test mock that returned the account row for every SQL query, including the duplicate-fingerprint lookup. The production validation correctly returned 409 for the mock's false duplicate; corrected the mock to return the account only for the account lookup and null for the fingerprint lookup. Fix commit: `2d1673d`. Fresh CI is required.
- Staging IDrive verification currently passes the initial bucket listing but receives HTTP 403 on the separate `?versioning` request. The account remains unverified/paused. This is consistent with missing bucket-versioning read permission or an IDrive S3 API restriction; it does not establish whether versioning is enabled. No credential or bucket changes were made during these repeated verification attempts.


## 2026-12-29 — IDrive credential rotation validation
- Inspected the redacted IDrive e2 access-key file structure; it contains endpoint, region code, access key ID, and secret access key fields. Credential values were not shared or recorded.
- Latest CI run #1048 exposed an over-escaped whitespace regex in the credential-rotation key ID validator, causing malformed key IDs to reach the duplicate-fingerprint path and return HTTP 409 instead of HTTP 400.
- Corrected the validator in `workers/medidocs-storage-gateway/worker.js` so whitespace-containing key IDs are rejected before database access. Commit: `50593671cb99c58b3d4e7fa1b10810e5dc1dbca2`.
- CI must pass before deployment or rotating the existing IDrive account credentials. The new endpoint/region must also be applied safely; do not assume the existing bucket endpoint is correct.


## 2026-12-29 — Existing-document delivery inspection (IDrive E2, no migration)
- User clarified the immediate goal: keep existing document binaries in the external object store and restore MediDocs Read Online and Download through Cloudflare; do not copy/move binaries into R2 in this phase.
- Inspected PR #92, currently open as a draft against migration/cloudflare-user-data-api (not production main). Its latest head has two successful CI runs.
- The PR src/utils/documentActions.js routes both Read Online and Download exclusively through /api/document/content; it no longer uses the legacy direct URL/Firebase Storage fallback. getDocumentFullPath() must resolve the canonical eight-segment MediDocs resource path.
- The PR server/routes/d1-document-content.js rejects any document unless storageProvider is cloudflare-r2 and storageR2Verified is true. It does not accept idrive-e2 assignments.
- The Worker privateDocumentContent() independently enforces the same R2-only restriction, requires the R2 binding, looks up only provider=cloudflare-r2 objects, and reads bytes with getFromR2(). This is the delivery blocker even though the Worker already has an S3-compatible IDrive E2 adapter for /v2/object and public assets.
- The separate scripts/import-icedrive-synced-files.js is explicitly an Icedrive desktop-sync to R2 importer; it uploads local copies into R2 and changes document metadata. It is not the required direct IDrive E2 delivery path and must not be run for this task.
- The staging registry currently contains two medidocs2 IDrive E2 account rows, both invalid, with pending inventory. Therefore live reads cannot be proven until the intended account credentials verify and provider inventory/object ledger is reconciled. No storage objects were moved, uploaded, deleted, or made public.
- Next implementation: add provider-neutral private document reads for verified idrive-e2 objects using the existing S3-compatible adapter, preserve signed-token and entitlement checks, keep Cloudflare edge caching private and authorization-gated, then wire all document cards to the canonical document path. Before live enablement, inventory existing IDrive objects and map existing document records to exact object keys without changing binary locations.
