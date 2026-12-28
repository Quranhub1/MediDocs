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
