#!/usr/bin/env node
'use strict';

// Resumable, dry-run-first migration of verified document bytes into the existing
// MediDocs Cloudflare R2 bucket through medidocs-storage-gateway.
// No source metadata is removed. D1 receives storageKey only after upload verification.

const crypto = require('node:crypto');

const MAX_GATEWAY_BYTES = 25 * 1024 * 1024;
const PAGE_SIZE = 1000;
const ALLOWED_EXTENSIONS = new Set([
  'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'rtf', 'txt', 'csv', 'odt', 'ods', 'odp'
]);
const BLOCKED_HOSTS = new Set([
  'localhost', '127.0.0.1', '::1', 'metadata.google.internal',
  'drive.google.com', 'docs.google.com', 'drive.usercontent.google.com',
  'docs.googleusercontent.com', 'mega.nz', 'mega.io', 'mega.co.nz',
  'icedrive.net', 'icedrive.io', 'youtube.com', 'www.youtube.com'
]);

function parseArgs(argv) {
  const options = { apply: false, limit: 10, offset: 0, maxBytes: MAX_GATEWAY_BYTES, timeoutMs: 20000, allowHosts: [] };
  for (const arg of argv) {
    if (arg === '--apply') options.apply = true;
    else if (arg.startsWith('--limit=')) options.limit = Number(arg.slice(8));
    else if (arg.startsWith('--offset=')) options.offset = Number(arg.slice(9));
    else if (arg.startsWith('--max-bytes=')) options.maxBytes = Number(arg.slice(12));
    else if (arg.startsWith('--timeout-ms=')) options.timeoutMs = Number(arg.slice(13));
    else if (arg.startsWith('--allow-host=')) options.allowHosts.push(arg.slice(13).trim().toLowerCase());
    else if (arg === '--help') options.help = true;
    else throw new Error('Unknown argument: ' + arg);
  }
  if (!Number.isInteger(options.limit) || options.limit < 1 || options.limit > 500) throw new Error('--limit must be 1..500');
  if (!Number.isInteger(options.offset) || options.offset < 0) throw new Error('--offset must be >= 0');
  if (!Number.isInteger(options.maxBytes) || options.maxBytes < 1024 || options.maxBytes > MAX_GATEWAY_BYTES) throw new Error('--max-bytes must be 1024..26214400');
  if (!Number.isInteger(options.timeoutMs) || options.timeoutMs < 1000 || options.timeoutMs > 120000) throw new Error('--timeout-ms must be 1000..120000');
  for (const host of options.allowHosts) {
    if (!host || host.includes('/') || host.includes(':') || host.startsWith('.') || host.endsWith('.')) throw new Error('Invalid --allow-host value');
  }
  if (options.apply && options.allowHosts.length === 0) throw new Error('--apply requires at least one explicit --allow-host=<exact-host> allowlist entry');
  return options;
}

function sourceUrlOf(data) {
  const candidates = [
    data.fileUrl, data.fileURL, data.file_url, data.filePath, data.filepath,
    data.downloadUrl, data.downloadURL, data.download_url, data.downloadLink,
    data.documentUrl, data.documentURL, data.sourceUrl, data.storageUrl, data.url, data.link
  ];
  return candidates.find(value => typeof value === 'string' && /^https:\/\//i.test(value.trim()))?.trim() || '';
}

function isSample(data, sourceUrl) {
  const flag = data.isSample;
  return flag === true || flag === 1 || String(flag || '').toLowerCase() === 'true' ||
    /(?:^|\/)dummy\.pdf(?:[?#]|$)/i.test(sourceUrl);
}

function safeSourceUrl(value, allowedHosts, requireAllowlist = true) {
  let url;
  try { url = new URL(value); } catch { throw new Error('Invalid source URL'); }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Only credential-free HTTPS source URLs are allowed');
  if (BLOCKED_HOSTS.has(host)) throw new Error('Source requires a provider-specific importer and is not handled by this direct-file runner');
  if (requireAllowlist && !allowedHosts.has(host)) throw new Error('Source host is not explicitly allowlisted: ' + host);
  if (host.startsWith('127.') || host.startsWith('10.') || host.startsWith('192.168.') || host.startsWith('169.254.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host) || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('Private or local source hosts are not allowed');
  }
  return url;
}

async function fetchBounded(source, options) {
  let current = safeSourceUrl(source, options.allowHosts);
  for (let redirects = 0; redirects <= 5; redirects += 1) {
    const response = await fetch(current, {
      method: 'GET',
      redirect: 'manual',
      headers: { 'user-agent': 'MediDocs-R2-Migration/1.0', accept: 'application/pdf,application/msword,application/vnd.openxmlformats-officedocument.*,application/rtf,application/octet-stream;q=0.9,*/*;q=0.2' },
      signal: AbortSignal.timeout(options.timeoutMs)
    });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      if (!location || redirects === 5) throw new Error('Source redirect limit exceeded');
      current = safeSourceUrl(new URL(location, current).toString(), options.allowHosts, true);
      continue;
    }
    if (!response.ok) throw new Error('Source returned HTTP ' + response.status);
    const type = String(response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!type || type.includes('text/html') || type.includes('json') || type.startsWith('video/')) {
      throw new Error('Source did not return document bytes (content-type: ' + (type || 'missing') + ')');
    }
    const declared = Number(response.headers.get('content-length') || 0);
    if (declared > options.maxBytes) throw new Error('Source exceeds the configured byte limit');
    if (!response.body) throw new Error('Source response has no body');
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > options.maxBytes) {
        await reader.cancel();
        throw new Error('Source exceeded the configured byte limit while streaming');
      }
      chunks.push(Buffer.from(value));
    }
    if (!total) throw new Error('Source returned an empty file');
    return { bytes: Buffer.concat(chunks, total), contentType: type || 'application/octet-stream', finalUrl: current.toString() };
  }
  throw new Error('Source redirect limit exceeded');
}

function extensionFor(data, sourceUrl) {
  const raw = String(data.fileType || data.fileName || data.filename || new URL(sourceUrl).pathname.split('/').pop() || '').toLowerCase();
  const candidate = raw.includes('/') ? raw.split('/').pop() : raw;
  const ext = candidate.includes('.') ? candidate.split('.').pop() : candidate.replace(/[^a-z0-9]/g, '');
  return ALLOWED_EXTENSIONS.has(ext) ? ext : '';
}

function validateBytes(bytes, extension, contentType) {
  if (!extension) throw new Error('Document type is unknown; refusing to store unclassified bytes');
  if (extension === 'pdf' && bytes.subarray(0, 5).toString('ascii') !== '%PDF-') throw new Error('PDF signature validation failed');
  if (['docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp'].includes(extension) &&
      !(bytes[0] === 0x50 && bytes[1] === 0x4b)) throw new Error('Office ZIP signature validation failed');
  if (contentType === 'application/pdf' && extension !== 'pdf') throw new Error('Source MIME type and document extension disagree');
}

async function gatewayRequest(baseUrl, secret, method, key, body, contentType) {
  const url = new URL('/v1/object', baseUrl);
  url.searchParams.set('key', key);
  url.searchParams.set('provider', 'r2');
  const response = await fetch(url, {
    method,
    headers: {
      authorization: 'Bearer ' + secret,
      ...(contentType ? { 'content-type': contentType } : {}),
      ...(method === 'GET' ? { range: 'bytes=0-0' } : {})
    },
    ...(body ? { body } : {}),
    signal: AbortSignal.timeout(30000)
  });
  return response;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    process.stdout.write('Dry run: node scripts/migrate-d1-documents-to-r2.js --limit=10 --offset=0\nApply: add --apply and repeat --allow-host=<exact-host> for each approved source host.\n');
    return;
  }
  const d1Url = String(process.env.MEDIDOCS_D1_API_URL || '').replace(/\/+$/, '');
  const d1Secret = process.env.MEDIDOCS_D1_API_SECRET || '';
  const storageUrl = process.env.MEDIDOCS_STORAGE_GATEWAY_URL || '';
  const storageSecret = process.env.MEDIDOCS_STORAGE_GATEWAY_SECRET || '';
  if (!d1Url || !d1Secret) throw new Error('Set MEDIDOCS_D1_API_URL and MEDIDOCS_D1_API_SECRET in the execution environment');
  if (options.apply && (!storageUrl || !storageSecret)) throw new Error('Apply mode also requires MEDIDOCS_STORAGE_GATEWAY_URL and MEDIDOCS_STORAGE_GATEWAY_SECRET');
  const allowedHosts = new Set(options.allowHosts);
  const counters = { scanned: 0, alreadyStored: 0, samplesSkipped: 0, missingSource: 0, blockedOrUnsupported: 0, wouldMigrate: 0, uploadedAndVerified: 0, failed: 0 };
  const errors = [];
  const d1 = async (route, payload) => {
    const response = await fetch(d1Url + route, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + d1Secret },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15000)
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.success) throw new Error(result.error || 'D1 gateway request failed: HTTP ' + response.status);
    return result;
  };

  let processed = 0;
  let offset = options.offset;
  while (processed < options.limit) {
    const pageSize = Math.min(PAGE_SIZE, options.limit - processed);
    const page = await d1('/v1/documents/group', { collectionName: 'documents', filters: [], limit: pageSize, offset });
    const documents = Array.isArray(page.documents) ? page.documents : [];
    if (!documents.length) break;
    for (const document of documents) {
      processed += 1;
      counters.scanned += 1;
      if (!/^RESOURCES_STUDYPEDIA\/[^/]+\/semesters\/[^/]+\/courseunits\/[^/]+\/documents\/[^/]+$/.test(String(document.path || ''))) {
        counters.blockedOrUnsupported += 1;
        continue;
      }
      const data = document.data && typeof document.data === 'object' ? document.data : {};
      if (data.storageKey && data.storageProvider === 'r2') {
        counters.alreadyStored += 1;
        continue;
      }
      const sourceUrl = sourceUrlOf(data);
      if (!sourceUrl) {
        counters.missingSource += 1;
        continue;
      }
      if (isSample(data, sourceUrl)) {
        counters.samplesSkipped += 1;
        continue;
      }
      let source;
      let extension;
      try {
        source = safeSourceUrl(sourceUrl, allowedHosts, options.apply);
        extension = extensionFor(data, sourceUrl);
        if (!extension) throw new Error('Document type is unknown');
      } catch (error) {
        counters.blockedOrUnsupported += 1;
        if (errors.length < 25) errors.push({ path: document.path, reason: error.message });
        continue;
      }
      const key = 'documents/' + crypto.createHash('sha256').update(document.path).digest('hex') + '.' + extension;
      if (!options.apply) {
        counters.wouldMigrate += 1;
        continue;
      }
      try {
        const downloaded = await fetchBounded(source.toString(), { ...options, allowHosts });
        validateBytes(downloaded.bytes, extension, downloaded.contentType);
        const upload = await gatewayRequest(storageUrl, storageSecret, 'PUT', key, downloaded.bytes, downloaded.contentType);
        const uploadResult = await upload.json().catch(() => ({}));
        if (!upload.ok || !uploadResult.success || uploadResult.provider !== 'r2' || uploadResult.key !== key) {
          throw new Error(uploadResult.error || 'Storage gateway did not confirm the R2 upload');
        }
        const verification = await gatewayRequest(storageUrl, storageSecret, 'GET', key);
        if (![200, 206].includes(verification.status)) throw new Error('Uploaded R2 object verification failed: HTTP ' + verification.status);
        const verifiedLength = Number(verification.headers.get('content-length') || 0);
        await verification.body?.cancel();
        if (verification.status === 206 && verifiedLength !== 1) throw new Error('Uploaded R2 object range verification returned an unexpected length');
        await d1('/v1/documents/write', {
          path: document.path,
          merge: true,
          data: {
            storageKey: key,
            storageProvider: 'r2',
            storageContentType: downloaded.contentType,
            storageSizeBytes: downloaded.bytes.byteLength,
            storageMigratedAt: new Date().toISOString(),
            storageMigrationVersion: 1
          }
        });
        counters.uploadedAndVerified += 1;
      } catch (error) {
        counters.failed += 1;
        if (errors.length < 25) errors.push({ path: document.path, reason: error.message });
      }
    }
    offset += documents.length;
    if (documents.length < pageSize) break;
  }
  process.stdout.write(JSON.stringify({
    mode: options.apply ? 'apply' : 'dry-run',
    sourceOffset: options.offset,
    limit: options.limit,
    allowlistedHosts: [...allowedHosts],
    counters,
    errors
  }, null, 2) + '\n');
  if (counters.failed) process.exitCode = 1;
}

main().catch(error => {
  process.stderr.write('[R2 migration] ' + (error?.message || String(error)) + '\n');
  process.exitCode = 1;
});
