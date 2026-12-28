const crypto = require('crypto');

const COLLECTIONS = new Set(['bookmarks', 'recentSearches']);
const READ_COLLECTIONS = new Set(['bookmarks', 'recentSearches', 'documentStats', 'learningReviews', 'badges', 'studyNotes', 'flashcards', 'quizzes']);
const BOOKMARK_FIELDS = [
  'documentId', 'title', 'courseId', 'semesterId', 'unitId', 'filePath',
  'fileUrl', 'fileType', 'fullPath', 'courseName', 'unitName', 'status',
  'thumbnailUrl', 'description'
];
const safeId = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,180}$/.test(value);
const BOOKMARK_FIELD_LIMITS = {
  documentId: 180, title: 500, courseId: 180, semesterId: 180, unitId: 180,
  filePath: 2048, fileUrl: 4096, fileType: 100, fullPath: 4096,
  courseName: 300, unitName: 300, status: 40, thumbnailUrl: 4096, description: 4000
};

function pickFields(value, fields) {
  const result = {};
  for (const field of fields) {
    if (Object.prototype.hasOwnProperty.call(value, field)) result[field] = value[field];
  }
  return result;
}

module.exports = function registerD1UserDataRoutes(app, { adminAuth, d1Client }) {
  const authenticateUser = async (req, res) => {
    if (!adminAuth) {
      res.status(503).json({ success: false, error: 'Authentication service is unavailable' });
      return null;
    }
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    if (!token) {
      res.status(401).json({ success: false, error: 'Authentication is required' });
      return null;
    }
    try {
      const decoded = await adminAuth.verifyIdToken(token);
      if (!decoded?.uid || typeof decoded.uid !== 'string') throw new Error('Invalid token subject');
      return decoded;
    } catch {
      res.status(401).json({ success: false, error: 'Invalid authentication token' });
      return null;
    }
  };

  // Profile reads/writes are scoped to the verified Firebase UID, but the
  // profile record itself is stored in Cloudflare D1 (not client Firestore).
  app.get('/api/user-data/profile', async (req, res) => {
    const actor = await authenticateUser(req, res);
    if (!actor) return;
    try {
      const result = await d1Client.getDocument('users/' + actor.uid);
      const profile = result.document?.data || null;
      res.setHeader('Cache-Control', 'private, no-store');
      return res.json({ success: true, source: 'cloudflare-d1', data: profile });
    } catch (error) {
      console.error('[D1_USER_DATA] Profile read failed:', error?.message || error);
      return res.status(502).json({ success: false, source: 'cloudflare-d1', error: 'User profile is temporarily unavailable' });
    }
  });

  app.post('/api/user-data/profile', async (req, res) => {
    const actor = await authenticateUser(req, res);
    if (!actor) return;
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    const data = {};
    if (Object.prototype.hasOwnProperty.call(body, 'name')) {
      if (typeof body.name !== 'string' || body.name.trim().length > 160) return res.status(400).json({ success: false, error: 'Invalid profile name' });
      data.name = body.name.trim();
    }
    if (Object.prototype.hasOwnProperty.call(body, 'phone')) {
      if (typeof body.phone !== 'string' || body.phone.trim().length > 40) return res.status(400).json({ success: false, error: 'Invalid profile phone' });
      data.phone = body.phone.trim();
    }
    if (Object.prototype.hasOwnProperty.call(body, 'lastLoginAt')) data.lastLoginAt = new Date().toISOString();
    if (!Object.keys(data).length) return res.status(400).json({ success: false, error: 'No supported profile fields supplied' });
    try {
      const path = 'users/' + actor.uid;
      const existing = await d1Client.getDocument(path);
      if (existing.document?.data) {
        await d1Client.writeDocument(path, data, true);
      } else {
        await d1Client.writeDocument(path, {
          uid: actor.uid,
          email: String(actor.email || '').trim().toLowerCase(),
          ...data,
          createdAt: new Date().toISOString(),
          role: 'user',
          subscription: 'free',
          subscriptionApproved: false,
          subscriptionStatus: 'inactive',
          banned: false
        });
      }
      return res.status(200).json({ success: true, source: 'cloudflare-d1', data: { ...(existing.document?.data || {}), ...data, uid: actor.uid } });
    } catch (error) {
      console.error('[D1_USER_DATA] Profile write failed:', error?.message || error);
      return res.status(502).json({ success: false, source: 'cloudflare-d1', error: 'User profile could not be saved' });
    }
  });

  app.get('/api/user-data/study-summary', async (req, res) => {
    const actor = await authenticateUser(req, res);
    if (!actor) return;
    try {
      const result = await d1Client.getDocument('userStudyData/' + actor.uid);
      res.setHeader('Cache-Control', 'private, no-store');
      return res.json({ success: true, source: 'cloudflare-d1', data: result.document?.data || null });
    } catch (error) {
      console.error('[D1_USER_DATA] Study summary read failed:', error?.message || error);
      return res.status(502).json({ success: false, source: 'cloudflare-d1', error: 'Study summary is temporarily unavailable' });
    }
  });

  app.get('/api/user-data/:collection', async (req, res) => {
    const actor = await authenticateUser(req, res);
    if (!actor) return;
    const collection = req.params.collection;
    if (!READ_COLLECTIONS.has(collection)) return res.status(404).json({ success: false, error: 'User data collection not found' });
    try {
      const result = await d1Client.listDocuments(collection, 'users/' + actor.uid, 100, 0);
      const data = (result.documents || []).map((item) => ({ id: item.id, ...(item.data || {}) }))
        .sort((a, b) => Date.parse(b.createdAt || 0) - Date.parse(a.createdAt || 0))
        .slice(0, collection === 'recentSearches' ? 10 : 100);
      return res.json({ success: true, source: 'cloudflare-d1', data });
    } catch (error) {
      console.error('[D1_USER_DATA] Read failed:', error?.message || error);
      return res.status(502).json({ success: false, error: 'User data is temporarily unavailable' });
    }
  });

  app.post('/api/user-data/:collection', async (req, res) => {
    const actor = await authenticateUser(req, res);
    if (!actor) return;
    const collection = req.params.collection;
    if (!COLLECTIONS.has(collection)) return res.status(404).json({ success: false, error: 'User data collection not found' });
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    let data;
    if (collection === 'bookmarks') {
      data = pickFields(body, BOOKMARK_FIELDS);
      if (!data.documentId || typeof data.documentId !== 'string' || data.documentId.length > 180) {
        return res.status(400).json({ success: false, error: 'A valid document ID is required' });
      }
      for (const [field, value] of Object.entries(data)) {
        if (value !== null && (typeof value !== 'string' || value.length > BOOKMARK_FIELD_LIMITS[field])) {
          return res.status(400).json({ success: false, error: 'Invalid bookmark field: ' + field });
        }
      }
    } else {
      const term = typeof body.term === 'string' ? body.term.trim().slice(0, 200) : '';
      if (!term) return res.status(400).json({ success: false, error: 'A search term is required' });
      data = { term };
    }
    // Stable per-owner/document IDs make repeated or concurrent bookmark requests idempotent.
    const id = collection === 'bookmarks'
      ? crypto.createHash('sha256').update(actor.uid + ':' + data.documentId).digest('hex')
      : crypto.randomUUID();
    const now = new Date().toISOString();
    data.createdAt = now;
    try {
      await d1Client.writeDocument('users/' + actor.uid + '/' + collection + '/' + id, data);
      if (collection === 'recentSearches') {
        const history = await d1Client.listDocuments('recentSearches', 'users/' + actor.uid, 100, 0);
        const ordered = (history.documents || []).sort((a, b) => Date.parse(b.data?.createdAt || 0) - Date.parse(a.data?.createdAt || 0));
        await Promise.all(ordered.slice(10).filter((item) => safeId(item.id)).map((item) =>
          d1Client.deleteDocument('users/' + actor.uid + '/recentSearches/' + item.id)
        ));
      }
      return res.status(201).json({ success: true, source: 'cloudflare-d1', data: { id, ...data } });
    } catch (error) {
      console.error('[D1_USER_DATA] Write failed:', error?.message || error);
      return res.status(502).json({ success: false, error: 'User data could not be saved' });
    }
  });

  app.delete('/api/user-data/:collection/:id', async (req, res) => {
    const actor = await authenticateUser(req, res);
    if (!actor) return;
    const collection = req.params.collection, id = req.params.id;
    if (!COLLECTIONS.has(collection) || !safeId(id)) return res.status(400).json({ success: false, error: 'Invalid user data selector' });
    try {
      await d1Client.deleteDocument('users/' + actor.uid + '/' + collection + '/' + id);
      return res.json({ success: true, source: 'cloudflare-d1' });
    } catch (error) {
      console.error('[D1_USER_DATA] Delete failed:', error?.message || error);
      return res.status(502).json({ success: false, error: 'User data could not be deleted' });
    }
  });

  app.delete('/api/user-data/:collection', async (req, res) => {
    const actor = await authenticateUser(req, res);
    if (!actor) return;
    if (req.params.collection !== 'recentSearches') return res.status(404).json({ success: false, error: 'User data collection not found' });
    try {
      const rows = [];
      for (let offset = 0; offset < 10000; offset += 1000) {
        const page = await d1Client.listDocuments('recentSearches', 'users/' + actor.uid, 1000, offset);
        const batch = page.documents || [];
        rows.push(...batch);
        if (batch.length < 1000) break;
      }
      await Promise.all(rows.filter((item) => safeId(item.id)).map((item) =>
        d1Client.deleteDocument('users/' + actor.uid + '/recentSearches/' + item.id)
      ));
      return res.json({ success: true, source: 'cloudflare-d1', deleted: rows.length });
    } catch (error) {
      console.error('[D1_USER_DATA] Clear history failed:', error?.message || error);
      return res.status(502).json({ success: false, error: 'Search history could not be cleared' });
    }
  });

  app.get('/api/public-data/trending', async (req, res) => {
    try {
      const result = await d1Client.listDocuments('trending', '', 50, 0);
      const data = (result.documents || []).map((item) => ({ id: item.id, ...(item.data || {}) }))
        .sort((a, b) => Number(b.viewCount || 0) - Number(a.viewCount || 0))
        .slice(0, 10);
      res.setHeader('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
      return res.json({ success: true, source: 'cloudflare-d1', data });
    } catch (error) {
      console.error('[D1_USER_DATA] Trending read failed:', error?.message || error);
      return res.status(502).json({ success: false, error: 'Trending resources are temporarily unavailable', data: [] });
    }
  });
};
