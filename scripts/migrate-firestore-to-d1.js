#!/usr/bin/env node
/*
 * Resumable, idempotent Firestore -> MediDocs D1 copy.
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
 *   node scripts/migrate-firestore-to-d1.js --reset-checkpoint
 *
 * Firestore is read-only throughout this process. No file binaries are moved.
 */

const fs = require('node:fs');
const path = require('node:path');
const { cert, getApps, initializeApp } = require('firebase-admin/app');
const { FieldPath, getFirestore } = require('firebase-admin/firestore');

const API_URL = String(process.env.MEDIDOCS_D1_API_URL || '').replace(/\/$/, '');
const API_SECRET = process.env.MEDIDOCS_D1_API_SECRET || '';
const SERVICE_ACCOUNT_JSON = process.env.FIREBASE_SERVICE_ACCOUNT || '';
const BATCH_SIZE = 30;
const PAGE_SIZE = 100;
const DRY_RUN = process.argv.includes('--dry-run');
const RESET_CHECKPOINT = process.argv.includes('--reset-checkpoint');
const limitArg = process.argv.find((arg) => arg.startsWith('--limit='));
const MAX_DOCUMENTS = limitArg ? Math.max(1, Number(limitArg.split('=')[1]) || 1) : Infinity;
const MIGRATION_KEY = 'firestore-full-export-v1';
// Local mirror of the D1 checkpoint. Contains paths/cursors only, never credentials.
const LOCAL_PROGRESS_FILE = path.resolve(process.cwd(), '.medidocs-firestore-d1-progress.json');

if (!SERVICE_ACCOUNT_JSON) throw new Error('FIREBASE_SERVICE_ACCOUNT is required');
if (!DRY_RUN && (!API_URL || !API_SECRET)) {
  throw new Error('MEDIDOCS_D1_API_URL and MEDIDOCS_D1_API_SECRET are required unless --dry-run is used');
}

function serialize(value) {
  if (value === null || value === undefined) return value ?? null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(serialize);
  if (typeof value.toDate === 'function') return value.toDate().toISOString();
  if (typeof value.path === 'string' && typeof value.get === 'function') {
    return { __type: 'firestore-reference', path: value.path };
  }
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

async function gateway(route, payload = {}, attempt = 1) {
  const response = await fetch(API_URL + route, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: 'Bearer ' + API_SECRET
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(30000)
  });

  if (!response.ok) {
    const message = await response.text();
    if (attempt < 5 && (response.status === 429 || response.status >= 500)) {
      await new Promise((resolve) => setTimeout(resolve, attempt * 1500));
      return gateway(route, payload, attempt + 1);
    }
    throw new Error('D1 gateway returned HTTP ' + response.status + ': ' + message.slice(0, 500));
  }
  const result = await response.json();
  if (!result.success) throw new Error(result.error || 'D1 gateway request failed');
  return result;
}

async function sendBatch(operations) {
  if (operations.length) await gateway('/v1/documents/batch', { operations });
}

async function loadLocalCheckpoint() {
  try {
    const saved = JSON.parse(fs.readFileSync(LOCAL_PROGRESS_FILE, 'utf8'));
    if (saved.migrationKey !== MIGRATION_KEY || !saved.state) return null;
    return saved.state;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new Error('Could not read local migration progress file: ' + error.message);
  }
}

function saveLocalCheckpoint(state) {
  const temporaryPath = LOCAL_PROGRESS_FILE + '.tmp';
  const payload = {
    migrationKey: MIGRATION_KEY,
    updatedAt: new Date().toISOString(),
    state
  };
  fs.writeFileSync(temporaryPath, JSON.stringify(payload, null, 2), { mode: 0o600 });
  fs.renameSync(temporaryPath, LOCAL_PROGRESS_FILE);
}

async function loadCheckpoint() {
  const result = await gateway('/v1/documents/get', { path: 'medidocs_migration_state/' + MIGRATION_KEY });
  if (result.document?.data) {
    const state = result.document.data.cursor ? JSON.parse(result.document.data.cursor) : null;
    if (state) saveLocalCheckpoint(state);
    return result.document.data;
  }

  // D1 is authoritative. Use the local mirror only when D1 has no checkpoint yet.
  const localState = loadLocalCheckpoint();
  return localState ? {
    sourceName: 'firestore',
    cursor: JSON.stringify(localState),
    rowsCopied: localState.documentsWritten,
    completed: localState.completed === true
  } : null;
}

async function saveCheckpoint(state) {
  await gateway('/v1/documents/write', {
    path: 'medidocs_migration_state/' + MIGRATION_KEY,
    data: {
      sourceName: 'firestore',
      cursor: JSON.stringify(state),
      rowsCopied: state.documentsWritten,
      completed: state.completed === true,
      updatedAt: new Date().toISOString()
    },
    merge: false
  });
  // Write the local mirror only after D1 confirms the checkpoint.
  saveLocalCheckpoint(state);
}

function collectionFromPath(db, path) {
  const parts = path.split('/').filter(Boolean);
  if (!parts.length || parts.length % 2 === 0) throw new Error('Invalid collection path in checkpoint: ' + path);
  let collection = db.collection(parts[0]);
  for (let index = 1; index < parts.length; index += 2) {
    const document = collection.doc(parts[index]);
    if (index + 1 < parts.length) collection = document.collection(parts[index + 1]);
  }
  return collection;
}

async function main() {
  const serviceAccount = JSON.parse(SERVICE_ACCOUNT_JSON);
  const app = getApps().length ? getApps()[0] : initializeApp({ credential: cert(serviceAccount) });
  const db = getFirestore(app);

  let state;
  if (DRY_RUN || RESET_CHECKPOINT) {
    const roots = await db.listCollections();
    state = {
      queue: roots.map((collection) => ({ path: collection.path, cursor: null })),
      documentsSeen: 0,
      documentsWritten: 0,
      collectionsVisited: 0,
      completed: false
    };
    if (RESET_CHECKPOINT && !DRY_RUN) await saveCheckpoint(state);
  } else {
    const saved = await loadCheckpoint();
    state = saved?.cursor ? JSON.parse(saved.cursor) : null;
    if (!state) {
      const roots = await db.listCollections();
      state = {
        queue: roots.map((collection) => ({ path: collection.path, cursor: null })),
        documentsSeen: 0,
        documentsWritten: 0,
        collectionsVisited: 0,
        completed: false
      };
      await saveCheckpoint(state);
    }
  }

  if (state.completed) {
    console.log('[D1 migration] Checkpoint is already complete. Use --reset-checkpoint only when intentionally starting a fresh full scan.');
    console.log(JSON.stringify({ success: true, ...state, resumed: true, firestoreChanged: false }, null, 2));
    return;
  }

  let pending = [];
  let documentsThisRun = 0;

  async function flush() {
    if (!pending.length) return;
    const batch = pending;
    pending = [];
    if (!DRY_RUN) await sendBatch(batch);
    state.documentsWritten += DRY_RUN ? 0 : batch.length;
  }

  while (state.queue.length && documentsThisRun < MAX_DOCUMENTS) {
    const current = state.queue[0];
    const collection = collectionFromPath(db, current.path);
    let query = collection.orderBy(FieldPath.documentId()).limit(PAGE_SIZE);
    if (current.cursor) query = query.startAfter(current.cursor);
    const snapshot = await query.get();

    if (snapshot.empty) {
      state.queue.shift();
      state.collectionsVisited += 1;
      if (!DRY_RUN) await saveCheckpoint(state);
      continue;
    }

    for (const document of snapshot.docs) {
      if (documentsThisRun >= MAX_DOCUMENTS) break;
      pending.push({
        type: 'set',
        path: document.ref.path,
        data: serialize(document.data())
      });
      state.documentsSeen += 1;
      documentsThisRun += 1;
      current.cursor = document.id;

      const nestedCollections = await document.ref.listCollections();
      for (const nested of nestedCollections) {
        if (!state.queue.some((item) => item.path === nested.path)) {
          state.queue.push({ path: nested.path, cursor: null });
        }
      }

      if (pending.length >= BATCH_SIZE) await flush();
    }

    await flush();
    // Checkpoint only after all documents in this page have been safely written.
    if (!DRY_RUN) await saveCheckpoint(state);
    console.log('[D1 migration] Scanned ' + state.documentsSeen +
      ', copied this run ' + documentsThisRun +
      ', queued collections ' + state.queue.length);
  }

  if (!state.queue.length) state.completed = true;
  if (!DRY_RUN) await saveCheckpoint(state);

  console.log(JSON.stringify({
    success: true,
    mode: DRY_RUN ? 'dry-run' : 'copy',
    documentsSeen: state.documentsSeen,
    documentsWritten: state.documentsWritten,
    documentsThisRun,
    collectionsVisited: state.collectionsVisited,
    remainingCollections: state.queue.length,
    limited: Number.isFinite(MAX_DOCUMENTS) && documentsThisRun >= MAX_DOCUMENTS && !state.completed,
    completed: state.completed,
    firestoreChanged: false
  }, null, 2));
}

main().catch((error) => {
  console.error('[D1 migration] Failed:', error?.stack || error);
  process.exitCode = 1;
});
