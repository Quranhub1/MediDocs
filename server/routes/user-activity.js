'use strict';

const parseTime = (value) => {
  if (!value) return 0;
  if (typeof value === 'number') return value < 1e12 ? value * 1000 : value;
  if (typeof value === 'object' && Number.isFinite(value.seconds ?? value._seconds)) {
    return Number(value.seconds ?? value._seconds) * 1000;
  }
  const time = new Date(value).getTime();
  return Number.isFinite(time) ? time : 0;
};

const toItems = (result) => (result.documents || []).map((item) => ({
  id: item.id,
  ...(item.data || {}),
  fullPath: item.path
}));

module.exports = function registerUserActivityRoutes(app, d1Client, authenticateUserRequest) {
  const getActor = async (req, res) => {
    const actor = await authenticateUserRequest(req, res);
    if (!actor) return null;
    return actor;
  };

  app.get('/api/user/bookmarks', async (req, res) => {
    try {
      const actor = await getActor(req, res);
      if (!actor) return;
      const result = await d1Client.listDocuments('bookmarks', 'users/' + actor.uid, 1000);
      return res.json({ success: true, data: toItems(result) });
    } catch (error) {
      console.error('[USER_ACTIVITY] Bookmark read failed:', error?.message || error);
      return res.status(503).json({ success: false, error: 'Unable to load bookmarks', data: [] });
    }
  });

  app.post('/api/user/bookmarks', async (req, res) => {
    try {
      const actor = await getActor(req, res);
      if (!actor) return;
      const input = req.body || {};
      const documentId = String(input.documentId || '').trim();
      if (!documentId || documentId.length > 180) {
        return res.status(400).json({ success: false, error: 'A valid document ID is required' });
      }
      const existing = await d1Client.queryDocuments('bookmarks', 'users/' + actor.uid, [
        { field: 'documentId', op: '==', value: documentId }
      ], 5);
      if ((existing.documents || []).length) {
        const item = existing.documents[0];
        return res.json({ success: true, id: item.id, bookmark: { id: item.id, ...(item.data || {}) }, existing: true });
      }
      const id = require('crypto').randomUUID();
      const bookmark = {
        documentId,
        title: String(input.title || '').slice(0, 300),
        courseId: input.courseId || null,
        semesterId: input.semesterId || null,
        unitId: input.unitId || null,
        filePath: input.filePath || null,
        fileUrl: input.fileUrl || null,
        fileType: input.fileType || null,
        fullPath: input.fullPath || null,
        courseName: input.courseName || null,
        unitName: input.unitName || null,
        status: input.status || 'free',
        thumbnailUrl: input.thumbnailUrl || null,
        description: input.description || null,
        createdAt: new Date().toISOString()
      };
      await d1Client.writeDocument('users/' + actor.uid + '/bookmarks/' + id, bookmark);
      return res.status(201).json({ success: true, id, bookmark: { id, ...bookmark } });
    } catch (error) {
      console.error('[USER_ACTIVITY] Bookmark write failed:', error?.message || error);
      return res.status(503).json({ success: false, error: 'Unable to save bookmark' });
    }
  });

  app.delete('/api/user/bookmarks/:bookmarkId', async (req, res) => {
    try {
      const actor = await getActor(req, res);
      if (!actor) return;
      const bookmarkId = String(req.params.bookmarkId || '');
      if (!/^[A-Za-z0-9_-]{1,180}$/.test(bookmarkId)) {
        return res.status(400).json({ success: false, error: 'Invalid bookmark ID' });
      }
      const result = await d1Client.deleteDocument('users/' + actor.uid + '/bookmarks/' + bookmarkId);
      return res.json({ success: true, deleted: result.deleted || 0 });
    } catch (error) {
      console.error('[USER_ACTIVITY] Bookmark delete failed:', error?.message || error);
      return res.status(503).json({ success: false, error: 'Unable to remove bookmark' });
    }
  });

  app.get('/api/user/recent-searches', async (req, res) => {
    try {
      const actor = await getActor(req, res);
      if (!actor) return;
      const result = await d1Client.listDocuments('recentSearches', 'users/' + actor.uid, 1000);
      const data = toItems(result).sort((a, b) => parseTime(b.createdAt) - parseTime(a.createdAt)).slice(0, 10);
      return res.json({ success: true, data });
    } catch (error) {
      console.error('[USER_ACTIVITY] Search history read failed:', error?.message || error);
      return res.status(503).json({ success: false, error: 'Unable to load recent searches', data: [] });
    }
  });

  app.post('/api/user/recent-searches', async (req, res) => {
    try {
      const actor = await getActor(req, res);
      if (!actor) return;
      const term = String(req.body?.term || '').trim().slice(0, 200);
      if (!term) return res.status(400).json({ success: false, error: 'Search term is required' });
      const id = require('crypto').randomUUID();
      const item = { term, createdAt: new Date().toISOString() };
      await d1Client.writeDocument('users/' + actor.uid + '/recentSearches/' + id, item);
      const history = await d1Client.listDocuments('recentSearches', 'users/' + actor.uid, 1000);
      const oldItems = toItems(history)
        .sort((a, b) => parseTime(b.createdAt) - parseTime(a.createdAt))
        .slice(10);
      for (let index = 0; index < oldItems.length; index += 100) {
        await d1Client.batch(oldItems.slice(index, index + 100).map((old) => ({
          type: 'delete',
          path: 'users/' + actor.uid + '/recentSearches/' + old.id
        })));
      }
      return res.status(201).json({ success: true, item: { id, ...item } });
    } catch (error) {
      console.error('[USER_ACTIVITY] Search history write failed:', error?.message || error);
      return res.status(503).json({ success: false, error: 'Unable to save recent search' });
    }
  });

  app.delete('/api/user/recent-searches', async (req, res) => {
    try {
      const actor = await getActor(req, res);
      if (!actor) return;
      const history = await d1Client.listDocuments('recentSearches', 'users/' + actor.uid, 1000);
      const items = toItems(history);
      for (let index = 0; index < items.length; index += 100) {
        await d1Client.batch(items.slice(index, index + 100).map((item) => ({
          type: 'delete',
          path: 'users/' + actor.uid + '/recentSearches/' + item.id
        })));
      }
      return res.json({ success: true, deleted: items.length });
    } catch (error) {
      console.error('[USER_ACTIVITY] Search history delete failed:', error?.message || error);
      return res.status(503).json({ success: false, error: 'Unable to clear recent searches' });
    }
  });

  app.get('/api/trending', async (req, res) => {
    try {
      const result = await d1Client.listDocuments('trending', '', 1000);
      const data = toItems(result)
        .sort((a, b) => Number(b.viewCount || 0) - Number(a.viewCount || 0))
        .slice(0, 10);
      return res.json({ success: true, data });
    } catch (error) {
      console.error('[USER_ACTIVITY] Trending read failed:', error?.message || error);
      return res.status(503).json({ success: false, error: 'Unable to load trending resources', data: [] });
    }
  });
};
