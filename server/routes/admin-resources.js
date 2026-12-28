'use strict';

const crypto = require('crypto');

const validateResourcePath = (value, expectDocument) => {
  const path = String(value || '').trim();
  const parts = path.split('/');
  if (parts.length < (expectDocument ? 2 : 1) || parts.length > (expectDocument ? 8 : 7) ||
      parts.length % 2 !== (expectDocument ? 0 : 1)) return null;
  const collectionNames = ['RESOURCES_STUDYPEDIA', 'semesters', 'courseunits', 'documents'];
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index];
    if (!part || part.length > 180 || part === '.' || part === '..' || /[\u0000-\u001f]/.test(part)) return null;
    if (index % 2 === 0) {
      if (part !== collectionNames[index / 2]) return null;
    }
  }
  return parts.join('/');
};

module.exports = function registerAdminResourceRoutes(app, d1Client, authenticateAdminRequest) {
  app.post('/api/admin/resources/document', async (req, res) => {
    try {
      const actor = await authenticateAdminRequest(req, res);
      if (!actor) return;
      const collectionPath = validateResourcePath(req.body?.collectionPath, false);
      const data = req.body?.data;
      if (!collectionPath || !data || typeof data !== 'object' || Array.isArray(data) ||
          JSON.stringify(data).length > 100000) {
        return res.status(400).json({ success: false, error: 'Invalid resource document payload' });
      }
      const id = crypto.randomUUID();
      const path = collectionPath + '/' + id;
      await d1Client.writeDocument(path, data, false);
      return res.status(201).json({ success: true, id, path });
    } catch (error) {
      console.error('[ADMIN_RESOURCES] D1 create failed:', error?.message || error);
      return res.status(503).json({ success: false, error: 'Unable to create resource document' });
    }
  });

  app.patch('/api/admin/resources/document', async (req, res) => {
    try {
      const actor = await authenticateAdminRequest(req, res);
      if (!actor) return;
      const documentPath = validateResourcePath(req.body?.documentPath, true);
      const data = req.body?.data;
      if (!documentPath || !data || typeof data !== 'object' || Array.isArray(data) ||
          JSON.stringify(data).length > 100000) {
        return res.status(400).json({ success: false, error: 'Invalid resource update payload' });
      }
      await d1Client.writeDocument(documentPath, data, true);
      return res.json({ success: true });
    } catch (error) {
      console.error('[ADMIN_RESOURCES] D1 update failed:', error?.message || error);
      return res.status(503).json({ success: false, error: 'Unable to update resource document' });
    }
  });

  app.delete('/api/admin/resources/document', async (req, res) => {
    try {
      const actor = await authenticateAdminRequest(req, res);
      if (!actor) return;
      const documentPath = validateResourcePath(req.body?.documentPath, true);
      if (!documentPath) return res.status(400).json({ success: false, error: 'Invalid resource document path' });
      const parts = documentPath.split('/');
      const result = parts.length === 8
        ? await d1Client.deleteDocument(documentPath)
        : await d1Client.deletePrefix(documentPath);
      return res.json({ success: true, deleted: result.deleted || 0 });
    } catch (error) {
      console.error('[ADMIN_RESOURCES] D1 delete failed:', error?.message || error);
      return res.status(503).json({ success: false, error: 'Unable to delete resource document' });
    }
  });
};
