#!/usr/bin/env node
'use strict';

// Operator-assisted importer for files synced with the official Icedrive desktop app.
// The manifest is the explicit mapping between a MediDocs D1 document path and a
// locally synced file. No Icedrive credentials, scraping, or unsupported share-link
// download endpoints are used.

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const MAX_BYTES = 25 * 1024 * 1024;
const MIME_TYPES = { pdf: 'application/pdf', doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', rtf: 'application/rtf', txt: 'text/plain', csv: 'text/csv', odt: 'application/vnd.oasis.opendocument.text', ods: 'application/vnd.oasis.opendocument.spreadsheet', odp: 'application/vnd.oasis.opendocument.presentation' };
const PAGE_SIZE = 500;
const ALLOWED_EXTENSIONS = new Set([
  'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'rtf', 'txt',
  'csv', 'odt', 'ods', 'odp'
]);

function parseArgs(argv) {
  const options = { apply: false, exportManifest: false, limit: 500, maxBytes: MAX_BYTES };
  for (const arg of argv) {
    if (arg === '--apply') options.apply = true;
    else if (arg === '--export-manifest') options.exportManifest = true;
    else if (arg.startsWith('--manifest=')) options.manifest = arg.slice(11);
    else if (arg.startsWith('--source-dir=')) options.sourceDir = arg.slice(13);
    else if (arg.startsWith('--output=')) options.output = arg.slice(9);
    else if (arg.startsWith('--limit=')) options.limit = Number(arg.slice(8));
    else if (arg.startsWith('--max-bytes=')) options.maxBytes = Number(arg.slice(12));
    else if (arg.startsWith('--r2-bucket-id=')) options.r2BucketId = arg.slice(15).trim();
    else if (arg === '--help') options.help = true;
    else throw new Error('Unknown argument: ' + arg);
  }
  if (!Number.isInteger(options.limit) || options.limit < 1 || options.limit > 5000) throw new Error('--limit must be 1..5000');
  if (!Number.isInteger(options.maxBytes) || options.maxBytes < 1024 || options.maxBytes > MAX_BYTES) throw new Error('--max-bytes must be 1024..26214400');
  if (options.apply && (!options.manifest || !options.sourceDir || !options.r2BucketId)) {
    throw new Error('--apply requires --manifest, --source-dir, and --r2-bucket-id');
  }
  if (!options.exportManifest && !options.manifest) throw new Error('Provide --export-manifest or --manifest=<path>');
  return options;
}

function getSourceUrl(data) {
  const candidates = [data.fileUrl, data.fileURL, data.file_url, data.downloadUrl, data.downloadURL,
    data.download_url, data.documentUrl, data.documentURL, data.sourceUrl, data.url, data.link];
  return candidates.find(value => typeof value === 'string' && /^https:\/\//i.test(value.trim()))?.trim() || '';
}

function isIcedriveUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && (url.hostname === 'icedrive.net' || url.hostname.endsWith('.icedrive.net') ||
      url.hostname === 'icedrive.io' || url.hostname.endsWith('.icedrive.io'));
  } catch {
    return false;
  }
}

function getExtension(filePath, metadata = {}) {
  const name = String(metadata.fileName || metadata.filename || path.basename(filePath)).toLowerCase();
  const extension = path.extname(name).slice(1);
  return ALLOWED_EXTENSIONS.has(extension) ? extension : '';
}

function validateDocumentPath(value) {
  const docPath = String(value || '');
  if (!/^RESOURCES_STUDYPEDIA\/[^/]+\/semesters\/[^/]+\/courseunits\/[^/]+\/documents\/[^/]+$/.test(docPath)) {
    throw new Error('Manifest contains a document path outside the supported course-document hierarchy');
  }
  return docPath;
}

function resolveInside(root, relativePath) {
  if (typeof relativePath !== 'string' || !relativePath.trim() || path.isAbsolute(relativePath)) {
    throw new Error('Manifest filePath must be a non-empty relative path');
  }
  const absoluteRoot = path.resolve(root);
  const absoluteFile = path.resolve(absoluteRoot, relativePath);
  if (absoluteFile !== absoluteRoot && !absoluteFile.startsWith(absoluteRoot + path.sep)) {
    throw new Error('Manifest filePath escapes the source directory');
  }
  return absoluteFile;
}

async function d1Request(baseUrl, secret, route, payload) {
  const response = await fetch(baseUrl.replace(/\/+$/, '') + route, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + secret },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(20000)
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result.success) throw new Error(result.error || 'D1 gateway request failed: HTTP ' + response.status);
  return result;
}

async function exportManifest(options, d1Url, d1Secret) {
  const entries = [];
  for (let offset = 0; entries.length < options.limit; offset += PAGE_SIZE) {
    const limit = Math.min(PAGE_SIZE, options.limit - entries.length);
    const result = await d1Request(d1Url, d1Secret, '/v1/documents/group', {
      collectionName: 'documents', filters: [], limit, offset
    });
    const documents = Array.isArray(result.documents) ? result.documents : [];
    if (!documents.length) break;
    for (const document of documents) {
      const data = document.data && typeof document.data === 'object' ? document.data : {};
      const sourceUrl = getSourceUrl(data);
      if (!isIcedriveUrl(sourceUrl)) continue;
      if (data.isSample === true || String(data.isSample || '').toLowerCase() === 'true') continue;
      entries.push({
        documentPath: document.path,
        title: String(data.title || data.name || data.fileName || path.posix.basename(document.path)),
        sourceUrl,
        filePath: ''
      });
      if (entries.length >= options.limit) break;
    }
    if (documents.length < limit) break;
  }
  const output = options.output || 'icedrive-import-manifest.json';
  await fs.writeFile(output, JSON.stringify({
    version: 1,
    generatedAt: new Date().toISOString(),
    instructions: 'Fill filePath with the relative path to the corresponding file inside the Icedrive-synced source directory. Do not rename files to force a match; review every mapping.',
    entries
  }, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' });
  process.stdout.write(JSON.stringify({ output, eligibleIcedriveRecords: entries.length, mapped: 0 }, null, 2) + '\n');
}

async function gatewayRequest(baseUrl, secret, method, key, body, contentType, bucketId) {
  const url = new URL('/v2/object', baseUrl);
  url.searchParams.set('key', key);
  if (method === 'PUT') {
    if (!bucketId) throw new Error('A verified R2 bucket ID is required for uploads');
    url.searchParams.set('bucketId', bucketId);
  }
  return fetch(url, {
    method,
    headers: { authorization: 'Bearer ' + secret, ...(contentType ? { 'content-type': contentType } : {}) },
    ...(body ? { body } : {}),
    signal: AbortSignal.timeout(30000)
  });
}

async function verifyObject(baseUrl, secret, key, bytes, expectedHash) {
  const response = await gatewayRequest(baseUrl, secret, 'GET', key);
  if (!response.ok) throw new Error('R2 read-back failed: HTTP ' + response.status);
  if (response.headers.get('x-storage-provider') !== 'r2') throw new Error('R2 read-back provider mismatch');
  const actual = Buffer.from(await response.arrayBuffer());
  if (actual.byteLength !== bytes.byteLength ||
      crypto.createHash('sha256').update(actual).digest('hex') !== expectedHash) {
    throw new Error('R2 read-back checksum or size mismatch');
  }
}

async function loadIcedriveDocumentIndex(d1Url, d1Secret) {
  const index = new Map();
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const result = await d1Request(d1Url, d1Secret, '/v1/documents/group', {
      collectionName: 'documents', filters: [], limit: PAGE_SIZE, offset
    });
    const documents = Array.isArray(result.documents) ? result.documents : [];
    for (const document of documents) {
      const data = document.data && typeof document.data === 'object' ? document.data : {};
      const sourceUrl = getSourceUrl(data);
      if (isIcedriveUrl(sourceUrl)) index.set(document.path, { data, sourceUrl });
    }
    if (documents.length < PAGE_SIZE) break;
  }
  return index;
}

async function importManifest(options, d1Url, d1Secret, gatewayUrl, gatewaySecret) {
  const root = path.resolve(options.sourceDir);
  const manifest = JSON.parse(await fs.readFile(options.manifest, 'utf8'));
  if (manifest.version !== 1 || !Array.isArray(manifest.entries)) throw new Error('Unsupported or malformed manifest');
  const seenPaths = new Set();
  const liveDocuments = await loadIcedriveDocumentIndex(d1Url, d1Secret);
  const stats = { listed: manifest.entries.length, mapped: 0, uploadedAndVerified: 0, alreadyStored: 0, skippedUnmapped: 0, failed: 0 };
  const errors = [];
  for (const entry of manifest.entries) {
    try {
      const documentPath = validateDocumentPath(entry.documentPath);
      if (seenPaths.has(documentPath)) throw new Error('Duplicate documentPath in manifest');
      seenPaths.add(documentPath);
      if (!isIcedriveUrl(entry.sourceUrl)) throw new Error('Only Icedrive HTTPS source records are accepted by this importer');
      const liveDocument = liveDocuments.get(documentPath);
      if (!liveDocument || liveDocument.sourceUrl !== entry.sourceUrl) throw new Error('Manifest entry no longer matches the live Icedrive source record in D1');
      if (liveDocument.data.storageKey && liveDocument.data.storageProvider === 'cloudflare-r2' && liveDocument.data.storageR2Verified === true) {
        stats.alreadyStored += 1;
        continue;
      }
      if (!entry.filePath || !String(entry.filePath).trim()) {
        stats.skippedUnmapped += 1;
        continue;
      }
      stats.mapped += 1;
      const filePath = resolveInside(root, entry.filePath);
      const [realRoot, realFile, fileStat] = await Promise.all([fs.realpath(root), fs.realpath(filePath), fs.lstat(filePath)]);
      if (realFile !== realRoot && !realFile.startsWith(realRoot + path.sep)) throw new Error('Mapped file resolves outside the source directory');
      if (!fileStat.isFile() || fileStat.isSymbolicLink()) throw new Error('Mapped source must be a regular file, not a symlink');
      if (fileStat.size < 1 || fileStat.size > options.maxBytes) throw new Error('File is empty or exceeds the configured byte limit');
      const extension = getExtension(filePath, entry);
      if (!extension) throw new Error('Unsupported or missing document extension');
      const bytes = await fs.readFile(filePath);
      if (bytes.byteLength !== fileStat.size) throw new Error('File size changed while being read');
      if (extension === 'pdf' && bytes.subarray(0, 5).toString('ascii') !== '%PDF-') throw new Error('PDF signature validation failed');
      if (['docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp'].includes(extension) && !(bytes[0] === 0x50 && bytes[1] === 0x4b)) {
        throw new Error('Office ZIP signature validation failed');
      }
      const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
      const storageKey = 'documents/' + crypto.createHash('sha256').update(documentPath).digest('hex') + '.r2.' + extension;
      if (!options.apply) continue;

      const contentType = MIME_TYPES[extension] || 'application/octet-stream';
      const upload = await gatewayRequest(gatewayUrl, gatewaySecret, 'PUT', storageKey, bytes,
        contentType, options.r2BucketId);
      const uploadResult = await upload.json().catch(() => ({}));
      if (!upload.ok || !uploadResult.success || uploadResult.provider !== 'cloudflare-r2' || uploadResult.key !== storageKey) {
        throw new Error(uploadResult.error || 'Storage gateway did not confirm Cloudflare R2 upload');
      }
      await verifyObject(gatewayUrl, gatewaySecret, storageKey, bytes, sha256);
      await d1Request(d1Url, d1Secret, '/v1/documents/write', {
        path: documentPath,
        merge: true,
        data: {
          storageKey,
          storageProvider: 'cloudflare-r2',
          storageSha256: sha256,
          storageContentType: contentType,
          storageSizeBytes: bytes.byteLength,
          storageMigratedAt: new Date().toISOString(),
          storageMigrationVersion: 2,
          storageR2Verified: true,
          storageSourceProvider: 'icedrive'
        }
      });
      stats.uploadedAndVerified += 1;
    } catch (error) {
      stats.failed += 1;
      if (errors.length < 30) errors.push({ documentPath: entry.documentPath || null, reason: error.message });
    }
  }
  process.stdout.write(JSON.stringify({ mode: options.apply ? 'apply' : 'dry-run', stats, errors }, null, 2) + '\n');
  if (stats.failed) process.exitCode = 1;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    process.stdout.write('Export: node scripts/import-icedrive-synced-files.js --export-manifest --output=icedrive-import-manifest.json\nDry run: node scripts/import-icedrive-synced-files.js --manifest=icedrive-import-manifest.json --source-dir="C:\\Icedrive" \nApply: add --apply --r2-bucket-id=<verified-registry-bucket-id>\nRequires MEDIDOCS_D1_API_URL, MEDIDOCS_D1_API_SECRET; apply also requires MEDIDOCS_STORAGE_GATEWAY_URL and MEDIDOCS_STORAGE_GATEWAY_SECRET.\n');
    return;
  }
  const d1Url = process.env.MEDIDOCS_D1_API_URL || '';
  const d1Secret = process.env.MEDIDOCS_D1_API_SECRET || '';
  if (!d1Url || !d1Secret) throw new Error('Set MEDIDOCS_D1_API_URL and MEDIDOCS_D1_API_SECRET');
  if (options.exportManifest) return exportManifest(options, d1Url, d1Secret);
  if (!options.sourceDir) throw new Error('--source-dir is required when importing a manifest');
  if (options.apply && (!process.env.MEDIDOCS_STORAGE_GATEWAY_URL || !process.env.MEDIDOCS_STORAGE_GATEWAY_SECRET)) {
    throw new Error('Apply mode requires MEDIDOCS_STORAGE_GATEWAY_URL and MEDIDOCS_STORAGE_GATEWAY_SECRET');
  }
  await importManifest(options, d1Url, d1Secret,
    process.env.MEDIDOCS_STORAGE_GATEWAY_URL || 'https://invalid.local',
    process.env.MEDIDOCS_STORAGE_GATEWAY_SECRET || '');
}

main().catch(error => {
  process.stderr.write('[Icedrive import] ' + error.message + '\n');
  process.exitCode = 1;
});
