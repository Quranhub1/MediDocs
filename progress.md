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
