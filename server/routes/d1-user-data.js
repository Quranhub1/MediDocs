const crypto = require('crypto');

const COLLECTIONS = new Set(['bookmarks', 'recentSearches']);
const BOOKMARK_FIELDS = [
  'documentId', 'title', 'courseId', 'semesterId', 'unitId', 'filePath',
  'fileUrl', 'fileType', 'fullPath', 'courseName', 'unitName', 'status',
  'thumbnailUrl', 'description'
];
const safeId = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,180}$/.test(value);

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

  app.get('/api/user-data/:collection', async (req, res) => {
    const actor = await authenticateUser(req, res);
    if (!actor) return;
    const collection = req.params.collection;
    if (!COLLECTIONS.has(collection)) return res.status(404).json({ success: false, error: 'User data collection not found' });
    try {
      const result = await d1Client.listDocuments(collection, 'users/' + actor.uid, collection === 'bookmarks' ? 100 : 100, 0);
      const data = (result.documents || []).map((item) => ({ id: item.id, ...(item.data || {}) }))
        .sort((a, b) => Date.parse(b.createdAt || 0) - Date.parse(a.createdAt || 0))
        .slice(0, collection === 'bookmarks' ? 100 : 10);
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
    } else {
      const term = typeof body.term === 'string' ? body.term.trim().slice(0, 200) : '';
      if (!term) return res.status(400).json({ success: false, error: 'A search term is required' });
      data = { term };
    }
    const id = crypto.randomUUID();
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
