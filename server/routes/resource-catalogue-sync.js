const crypto = require('crypto');
const rateLimit = require('express-rate-limit');

const RESOURCE_ROOT = 'RESOURCES_STUDYPEDIA';
const QUEUE_COLLECTION = 'medidocs_catalogue_sync_queue';
const resourceMirrorLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: 'Too many catalogue synchronization requests. Please retry shortly.' }
});

function resourceDocumentPath(value) {
  if (typeof value !== 'string' || value.length > 1500) throw new Error('Invalid resource document path');
  const parts = value.split('/');
  const valid = parts[0] === RESOURCE_ROOT &&
    [2, 4, 6, 8].includes(parts.length) &&
    parts.every((part) => part.length > 0 && part.length <= 180 && part !== '.' && part !== '..' && !part.includes('\\') && !Array.from(part).some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)) &&
    (parts.length < 4 || parts[2] === 'semesters') &&
    (parts.length < 6 || parts[4] === 'courseunits') &&
    (parts.length < 8 || parts[6] === 'documents');
  if (!valid) throw new Error('A valid MediDocs resource document path is required');
  return parts.join('/');
}

function serializeFirestoreValue(value) {
  if (value == null || typeof value !== 'object') return value;
  if (typeof value.toDate === 'function') return value.toDate().toISOString();
  if (Array.isArray(value)) return value.map(serializeFirestoreValue);
  if (value instanceof Date) return value.toISOString();
  if (typeof value.path === 'string' && value.constructor?.name === 'DocumentReference') return value.path;
  const output = {};
  for (const [key, nested] of Object.entries(value)) output[key] = serializeFirestoreValue(nested);
  return output;
}

function createResourceCatalogueSync({ adminDb, tursoClient, invalidate = () => {} }) {
  let processingQueue = false;
  let catalogueTail = Promise.resolve();
  const withCatalogueLock = async (operation) => {
    const previous = catalogueTail;
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const tail = previous.then(() => gate);
    catalogueTail = tail;
    await previous;
    try { return await operation(); }
    finally {
      release();
      if (catalogueTail === tail) catalogueTail = Promise.resolve();
    }
  };
  const retry = async (operation) => {
    let lastError;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try { return await operation(); }
      catch (error) {
        lastError = error;
        if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 150 * (attempt + 1)));
      }
    }
    throw lastError;
  };
  const queueRef = (path) => adminDb.collection(QUEUE_COLLECTION).doc(crypto.createHash('sha256').update(path).digest('hex'));
  const enqueue = async (operation, path, error) => {
    if (!adminDb || typeof adminDb.collection !== 'function') return;
    await queueRef(path).set({
      path,
      operation,
      status: 'pending',
      attempts: 0,
      lastError: String(error?.message || error || 'Unknown synchronization failure').slice(0, 300),
      updatedAt: Date.now()
    }, { merge: true });
  };
  const enqueueMany = async (operation, paths, error) => {
    if (!adminDb || typeof adminDb.collection !== 'function' || typeof adminDb.batch !== 'function' || !paths.length) return;
    for (let offset = 0; offset < paths.length; offset += 400) {
      const batch = adminDb.batch();
      paths.slice(offset, offset + 400).forEach((path) => batch.set(queueRef(path), {
        path,
        operation,
        status: 'pending',
        attempts: 0,
        lastError: String(error?.message || error || 'Unknown synchronization failure').slice(0, 300),
        updatedAt: Date.now()
      }, { merge: true }));
      await batch.commit();
    }
  };
  const clearQueued = async (path, operation) => {
    if (!adminDb || typeof adminDb.collection !== 'function') return;
    try {
      const ref = queueRef(path);
      const snapshot = await ref.get();
      if (snapshot.exists && snapshot.data()?.operation === operation) await ref.delete();
    } catch (error) {
      console.error('[RESOURCE_CATALOGUE_SYNC] Could not clear completed retry record:', error?.message || error);
    }
  };
  const clearQueuedMany = async (paths, operation) => {
    if (!adminDb || typeof adminDb.collection !== 'function' || typeof adminDb.getAll !== 'function' || typeof adminDb.batch !== 'function' || !paths.length) return;
    for (let offset = 0; offset < paths.length; offset += 100) {
      try {
        const chunk = paths.slice(offset, offset + 100);
        const refs = chunk.map(queueRef);
        const snapshots = await adminDb.getAll(...refs);
        const batch = adminDb.batch();
        let deletes = 0;
        snapshots.forEach((snapshot, index) => {
          if (snapshot.exists && snapshot.data()?.operation === operation) {
            batch.delete(refs[index]);
            deletes += 1;
          }
        });
        if (deletes) await batch.commit();
      } catch (error) {
        console.error('[RESOURCE_CATALOGUE_SYNC] Could not clear completed retry records:', error?.message || error);
      }
    }
  };

  async function syncDocument(path) {
    if (!adminDb || !tursoClient) throw new Error('Firestore and Turso clients are not configured');
    const safePath = resourceDocumentPath(path);
    await withCatalogueLock(async () => {
      try {
        await retry(async () => {
          const snapshot = await adminDb.doc(safePath).get();
          if (!snapshot.exists) throw new Error('The canonical Firestore resource document does not exist');
          await tursoClient.writeDocument(safePath, serializeFirestoreValue(snapshot.data() || {}), false);
        });
        await clearQueued(safePath, 'upsert');
        await clearQueued(safePath, 'deleteTree');
      } catch (error) {
        try { await enqueue('upsert', safePath, error); error.retryQueued = true; }
        catch (queueError) { console.error('[RESOURCE_CATALOGUE_SYNC] Could not persist retry record:', queueError?.message || queueError); }
        throw error;
      }
    });
    invalidate();
    return { success: true, path: safePath };
  }

  async function syncDocuments(paths) {
    if (!adminDb || !tursoClient) throw new Error('Firestore and Turso clients are not configured');
    if (!Array.isArray(paths) || paths.length > 5000) throw new Error('A resource path array of at most 5000 items is required');
    const uniquePaths = [...new Set(paths.map(resourceDocumentPath))];
    let synced = 0;
    await withCatalogueLock(async () => {
      try {
        for (let offset = 0; offset < uniquePaths.length; offset += 100) {
          const chunk = uniquePaths.slice(offset, offset + 100);
          const refs = chunk.map((path) => adminDb.doc(path));
          const snapshots = await adminDb.getAll(...refs);
          const entries = snapshots.filter((snapshot) => snapshot.exists).map((snapshot) => ({
            path: snapshot.ref.path,
            data: serializeFirestoreValue(snapshot.data() || {})
          }));
          if (entries.length !== chunk.length) throw new Error('One or more canonical Firestore documents disappeared during catalogue synchronization');
          await retry(() => tursoClient.writeDocuments(entries));
          synced += entries.length;
        }
        await clearQueuedMany(uniquePaths, 'upsert');
        await clearQueuedMany(uniquePaths, 'deleteTree');
      } catch (error) {
        try { await enqueueMany('upsert', uniquePaths, error); error.retryQueued = true; }
        catch (queueError) { console.error('[RESOURCE_CATALOGUE_SYNC] Could not persist bulk retry records:', queueError?.message || queueError); }
        throw error;
      }
    });
    if (synced) invalidate();
    return { success: true, synced };
  }

  async function deleteSubtree(path) {
    if (!tursoClient) throw new Error('Turso catalogue client is not configured');
    const safePath = resourceDocumentPath(path);
    const result = await withCatalogueLock(async () => {
      try {
        const deleted = await retry(() => tursoClient.deleteDocumentsUnderPath(safePath));
        await clearQueued(safePath, 'deleteTree');
        await clearQueued(safePath, 'upsert');
        return deleted;
      } catch (error) {
        try { await enqueue('deleteTree', safePath, error); error.retryQueued = true; }
        catch (queueError) { console.error('[RESOURCE_CATALOGUE_SYNC] Could not persist deletion retry record:', queueError?.message || queueError); }
        throw error;
      }
    });
    invalidate();
    return { success: true, path: safePath, deleted: result.deleted };
  }

  async function processPending() {
    if (!adminDb || !tursoClient || processingQueue) return { success: true, processed: 0 };
    processingQueue = true;
    let processed = 0;
    try {
      const pending = await adminDb.collection(QUEUE_COLLECTION).orderBy('updatedAt', 'asc').limit(10).get();
      for (const item of pending.docs) {
        const record = item.data() || {};
        try {
          const completed = await withCatalogueLock(async () => {
            const path = resourceDocumentPath(record.path);
            if (record.operation === 'deleteTree') {
              const snapshot = await adminDb.doc(path).get();
              if (snapshot.exists) {
                await retry(() => tursoClient.writeDocument(path, serializeFirestoreValue(snapshot.data() || {}), false));
              } else {
                await retry(() => tursoClient.deleteDocumentsUnderPath(path));
              }
            } else if (record.operation === 'upsert') {
              const snapshot = await adminDb.doc(path).get();
              if (snapshot.exists) {
                await retry(() => tursoClient.writeDocument(path, serializeFirestoreValue(snapshot.data() || {}), false));
              } else {
                await retry(() => tursoClient.deleteDocumentsUnderPath(path));
              }
            } else {
              throw new Error('Unknown queued catalogue synchronization operation');
            }
            const latest = typeof item.ref.get === 'function' ? await item.ref.get() : null;
            if (!latest || !latest.exists ||
                (latest.data()?.operation === record.operation && latest.data()?.updatedAt === record.updatedAt)) {
              await item.ref.delete();
              invalidate();
              return true;
            }
            return false;
          });
          if (completed) processed += 1;
        } catch (error) {
          await item.ref.set({
            status: 'pending',
            attempts: Number(record.attempts || 0) + 1,
            lastError: String(error?.message || error).slice(0, 300),
            updatedAt: Date.now()
          }, { merge: true });
        }
      }
      return { success: true, processed };
    } finally {
      processingQueue = false;
    }
  }

  return { syncDocument, syncDocuments, deleteSubtree, processPending };
}

function registerResourceCatalogueSyncRoutes(app, dependencies) {
  const sync = createResourceCatalogueSync(dependencies);
  const RETRY_BASE_MS = 5 * 60 * 1000;
  const RETRY_MAX_MS = 60 * 60 * 1000;
  let retryDelayMs = RETRY_BASE_MS;
  let retryTimer = null;
  const scheduleRetry = (delay = RETRY_BASE_MS) => {
    retryTimer = setTimeout(async () => {
      try {
        await sync.processPending();
        retryDelayMs = RETRY_BASE_MS;
      } catch (error) {
        const quotaExhausted = Number(error?.code) === 8 ||
          String(error?.code || '').toUpperCase() === 'RESOURCE_EXHAUSTED' ||
          /RESOURCE_EXHAUSTED|quota exceeded/i.test(String(error?.message || ''));
        retryDelayMs = Math.min(RETRY_MAX_MS, Math.max(RETRY_BASE_MS, retryDelayMs * (quotaExhausted ? 2 : 1.5)));
        console.warn('[RESOURCE_CATALOGUE_SYNC] Retry worker deferred after failure:', error?.code || error?.message || error, 'next retry in ms:', retryDelayMs);
      } finally {
        scheduleRetry(retryDelayMs);
      }
    }, delay);
    retryTimer.unref?.();
  };
  // Poll the Firestore retry queue less frequently. Back off up to one hour
  // when Firebase reports RESOURCE_EXHAUSTED instead of repeatedly consuming
  // reads while the project quota is unavailable.
  scheduleRetry();
  app.post('/api/admin/resources/mirror', resourceMirrorLimiter, async (req, res) => {
    try {
      const actor = await dependencies.authenticateAdminRequest(req, res);
      if (!actor) return;
      const operation = String(req.body?.operation || 'upsert');
      if (!['upsert', 'deleteTree'].includes(operation)) {
        return res.status(400).json({ success: false, error: 'Unsupported catalogue mirror operation' });
      }
      let path;
      try { path = resourceDocumentPath(req.body?.path); }
      catch (validationError) { return res.status(400).json({ success: false, error: validationError.message }); }
      if (operation === 'upsert') return res.json(await sync.syncDocument(path));
      return res.json(await sync.deleteSubtree(path));
    } catch (error) {
      console.error('[RESOURCE_CATALOGUE_SYNC] Synchronization failed:', error?.message || error);
      const retryQueued = error?.retryQueued === true;
      return res.status(502).json({
        success: false,
        mirrorSyncRequired: true,
        retryQueued,
        error: retryQueued
          ? 'The Firestore catalogue change could not be synchronized immediately. It has been queued for automatic retry.'
          : 'The Firestore catalogue change could not be synchronized or queued. Retry the synchronization operation.'
      });
    }
  });
  return sync;
}

module.exports = { resourceDocumentPath, serializeFirestoreValue, createResourceCatalogueSync, registerResourceCatalogueSyncRoutes };
