#!/usr/bin/env node
/*
 * One-way, idempotent Firestore -> MediDocs D1 copy.
 *
 * Required environment:
 *   FIREBASE_SERVICE_ACCOUNT
 *   MEDIDOCS_D1_API_URL
 *   MEDIDOCS_D1_API_SECRET
 *
 * Usage:
 *   node scripts/migrate-firestore-to-d1.js --dry-run
 *   node scripts/migrate-firestore-to-d1.js
 *   node scripts/migrate-firestore-to-d1.js --limit=500
 *
 * Firestore is never modified or deleted by this script.
 */

const { cert, getApps, initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');

const API_URL = String(process.env.MEDIDOCS_D1_API_URL || '').replace(/\/$/, '');
const API_SECRET = process.env.MEDIDOCS_D1_API_SECRET || '';
const SERVICE_ACCOUNT_JSON = process.env.FIREBASE_SERVICE_ACCOUNT || '';
const BATCH_SIZE = 30;
const DRY_RUN = process.argv.includes('--dry-run');
const limitArg = process.argv.find((arg) => arg.startsWith('--limit='));
const MAX_DOCUMENTS = limitArg ? Math.max(1, Number(limitArg.split('=')[1]) || 1) : Infinity;

if (!SERVICE_ACCOUNT_JSON) throw new Error('FIREBASE_SERVICE_ACCOUNT is required');
if (!DRY_RUN && (!API_URL || !API_SECRET)) {
  throw new Error('MEDIDOCS_D1_API_URL and MEDIDOCS_D1_API_SECRET are required unless --dry-run is used');
}

function serialize(value) {
  if (value === null || value === undefined) return value ?? null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(serialize);

  // Firestore Timestamp instances expose toDate(); preserve them as ISO-8601.
  if (typeof value.toDate === 'function') return value.toDate().toISOString();
  // Firestore DocumentReference instances expose a stable document path.
  if (typeof value.path === 'string' && typeof value.get === 'function') return { __type: 'firestore-reference', path: value.path };
  // GeoPoint values are not plain JSON objects.
  if (typeof value.latitude === 'number' && typeof value.longitude === 'number' &&
      Object.keys(value).length <= 2) {
    return { latitude: value.latitude, longitude: value.longitude };
  }
  if (Buffer.isBuffer(value)) return { __type: 'buffer', base64: value.toString('base64') };

  const output = {};
  for (const [key, nested] of Object.entries(value)) {
    if (nested !== undefined) output[key] = serialize(nested);
  }
  return output;
}

async function sendBatch(operations, attempt = 1) {
  const response = await fetch(API_URL + '/v1/documents/batch', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: 'Bearer ' + API_SECRET
    },
    body: JSON.stringify({ operations })
  });

  if (!response.ok) {
    const message = await response.text();
    if (attempt < 4 && (response.status === 429 || response.status >= 500)) {
      await new Promise((resolve) => setTimeout(resolve, attempt * 1000));
      return sendBatch(operations, attempt + 1);
    }
    throw new Error('D1 gateway returned HTTP ' + response.status + ': ' + message.slice(0, 500));
  }

  const result = await response.json();
  if (!result.success) throw new Error(result.error || 'D1 batch failed');
}

async function main() {
  const serviceAccount = JSON.parse(SERVICE_ACCOUNT_JSON);
  const app = getApps().length ? getApps()[0] : initializeApp({ credential: cert(serviceAccount) });
  const db = getFirestore(app);

  const collectionQueue = await db.listCollections();
  let queueIndex = 0;
  let documentsSeen = 0;
  let documentsWritten = 0;
  let pending = [];

  async function flush() {
    if (!pending.length || DRY_RUN) {
      pending = [];
      return;
    }
    const current = pending;
    pending = [];
    await sendBatch(current);
    documentsWritten += current.length;
    console.log('[D1 migration] Copied ' + documentsWritten + ' documents');
  }

  while (queueIndex < collectionQueue.length && documentsSeen < MAX_DOCUMENTS) {
    const collectionRef = collectionQueue[queueIndex++];
    const snapshot = await collectionRef.get();

    for (const document of snapshot.docs) {
      if (documentsSeen >= MAX_DOCUMENTS) break;
      documentsSeen += 1;
      pending.push({
        type: 'set',
        path: document.ref.path,
        data: serialize(document.data())
      });

      // Walk every nested subcollection; Firestore's root collection list does
      // not include nested paths automatically.
      const nestedCollections = await document.ref.listCollections();
      collectionQueue.push(...nestedCollections);

      if (pending.length >= BATCH_SIZE) await flush();
    }

    console.log('[D1 migration] Scanned ' + documentsSeen + ' documents across ' + queueIndex + ' collections');
  }

  await flush();
  console.log(JSON.stringify({
    success: true,
    mode: DRY_RUN ? 'dry-run' : 'copy',
    documentsSeen,
    documentsWritten,
    collectionsVisited: queueIndex,
    limited: Number.isFinite(MAX_DOCUMENTS) && documentsSeen >= MAX_DOCUMENTS,
    firestoreChanged: false
  }, null, 2));
}

main().catch((error) => {
  console.error('[D1 migration] Failed:', error?.stack || error);
  process.exitCode = 1;
});
