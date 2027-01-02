const rateLimit = require('express-rate-limit');

const RESOURCE_ROOT = 'RESOURCES_STUDYPEDIA';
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

function createResourceCatalogueSync({ adminDb, d1Client, invalidate = () => {} }) {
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

  async function syncDocument(path) {
    if (!adminDb || !d1Client) throw new Error('Firestore and Turso clients are not configured');
    const safePath = resourceDocumentPath(path);
    await retry(async () => {
      const snapshot = await adminDb.doc(safePath).get();
      if (!snapshot.exists) throw new Error('The canonical Firestore resource document does not exist');
      await d1Client.writeDocument(safePath, serializeFirestoreValue(snapshot.data() || {}), false);
    });
    invalidate();
    return { success: true, path: safePath };
  }

  async function syncDocuments(paths) {
    if (!adminDb || !d1Client) throw new Error('Firestore and Turso clients are not configured');
    if (!Array.isArray(paths) || paths.length > 5000) throw new Error('A resource path array of at most 5000 items is required');
    const uniquePaths = [...new Set(paths.map(resourceDocumentPath))];
    let synced = 0;
    for (let offset = 0; offset < uniquePaths.length; offset += 100) {
      const chunk = uniquePaths.slice(offset, offset + 100);
      const refs = chunk.map((path) => adminDb.doc(path));
      const snapshots = await adminDb.getAll(...refs);
      const entries = snapshots.filter((snapshot) => snapshot.exists).map((snapshot) => ({
        path: snapshot.ref.path,
        data: serializeFirestoreValue(snapshot.data() || {})
      }));
      if (entries.length !== chunk.length) throw new Error('One or more canonical Firestore documents disappeared during catalogue synchronization');
      await retry(() => d1Client.writeDocuments(entries));
      synced += entries.length;
    }
    if (synced) invalidate();
    return { success: true, synced };
  }

  async function deleteSubtree(path) {
    if (!d1Client) throw new Error('Turso catalogue client is not configured');
    const safePath = resourceDocumentPath(path);
    const result = await retry(() => d1Client.deleteDocumentsUnderPath(safePath));
    invalidate();
    return { success: true, path: safePath, deleted: result.deleted };
  }

  return { syncDocument, syncDocuments, deleteSubtree };
}

function registerResourceCatalogueSyncRoutes(app, dependencies) {
  const sync = createResourceCatalogueSync(dependencies);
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
      return res.status(502).json({
        success: false,
        mirrorSyncRequired: true,
        error: 'The Firestore catalogue change could not be synchronized to Turso. Retry the synchronization operation.'
      });
    }
  });
  return sync;
}

module.exports = { resourceDocumentPath, serializeFirestoreValue, createResourceCatalogueSync, registerResourceCatalogueSyncRoutes };
