const { Readable } = require('stream');
const { pipeline } = require('stream/promises');

const validDocumentPath = (value) => {
  const parts = String(value || '').trim().replace(/^\/+|\/+$/g, '').split('/');
  return parts.length === 8 && parts[0] === 'RESOURCES_STUDYPEDIA' && parts[2] === 'semesters' &&
    parts[4] === 'courseunits' && parts[6] === 'documents' &&
    parts.every((part) => part && part !== '.' && part !== '..' && !part.includes('\\') && !Array.from(part).some((character) => character.charCodeAt(0) < 32));
};
const safeFilename = (value) => String(value || 'document').trim().replace(/[\\/:*?"<>|]+/g, '_').replace(/[\r\n]+/g, ' ').slice(0, 180) || 'document';
const disposition = (mode, filename) => {
  const safe = safeFilename(filename);
  const ascii = safe.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '_');
  return mode + '; filename="' + ascii + '"; filename*=UTF-8\'\'' + encodeURIComponent(safe);
};

module.exports = function registerD1DocumentContentRoutes(app, { adminAuth, d1Client }) {
  app.get('/api/document/content', async (req, res) => {
    if (!adminAuth) return res.status(503).json({ success: false, error: 'Document authentication is unavailable.' });
    const authorization = String(req.headers.authorization || '');
    const token = authorization.startsWith('Bearer ') ? authorization.slice(7).trim() : '';
    if (!token) return res.status(401).json({ success: false, error: 'Sign in to open this document.' });
    let actor;
    try { actor = await adminAuth.verifyIdToken(token); }
    catch { return res.status(401).json({ success: false, error: 'Your session has expired. Sign in again.' }); }
    if (!actor?.uid || actor.firebase?.sign_in_provider === 'anonymous') {
      return res.status(403).json({ success: false, error: 'A registered account is required to open documents.' });
    }
    const documentPath = String(req.query.documentPath || '').trim();
    if (!validDocumentPath(documentPath)) return res.status(400).json({ success: false, error: 'A valid MediDocs document reference is required.' });
    try {
      const stored = await d1Client.getDocument(documentPath);
      const document = stored.document?.data;
      if (!document || String(document.status || '').toLowerCase() === 'deleted') {
        return res.status(404).json({ success: false, error: 'This document is no longer available.' });
      }
      const storageKey = String(document.storageKey || '').trim();
      if (!storageKey || !storageKey.startsWith('documents/') || storageKey.includes('..') || storageKey.includes('\\')) {
        return res.status(409).json({ success: false, error: 'This document has not yet been migrated to Cloudflare storage.' });
      }
      const gatewayUrl = String(process.env.MEDIDOCS_STORAGE_GATEWAY_URL || '').replace(/\/$/, '');
      const gatewaySecret = process.env.MEDIDOCS_STORAGE_GATEWAY_SECRET || '';
      if (!gatewayUrl || !gatewaySecret) return res.status(503).json({ success: false, error: 'Cloudflare document delivery is not configured.' });
      const accessResponse = await fetch(gatewayUrl + '/v2/document-access', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + gatewaySecret, 'Content-Type': 'application/json' },
        body: JSON.stringify({ uid: actor.uid, documentPath }),
        signal: AbortSignal.timeout(15000)
      });
      const access = await accessResponse.json().catch(() => ({}));
      if (!accessResponse.ok || !access.allowed) {
        return res.status(accessResponse.status || 502).json({ success: false, error: access.error || 'Document access could not be verified.', limitReached: accessResponse.status === 429 });
      }
      const target = new URL(gatewayUrl + '/v2/object');
      target.searchParams.set('key', storageKey);
      const range = String(req.headers.range || '');
      const upstream = await fetch(target, {
        method: 'GET',
        headers: { Authorization: 'Bearer ' + gatewaySecret, Accept: '*/*', ...(range ? { Range: range } : {}) },
        signal: AbortSignal.timeout(60000)
      });
      if (!upstream.ok && upstream.status !== 206) {
        const detail = await upstream.text().catch(() => '');
        return res.status(upstream.status).json({ success: false, error: detail.slice(0, 300) || 'Cloudflare storage could not retrieve this document.' });
      }
      const filename = safeFilename(document.storageFileName || document.fileName || document.filename || document.title || 'document');
      res.status(upstream.status);
      for (const header of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified']) {
        const value = upstream.headers.get(header);
        if (value) res.setHeader(header, value);
      }
      res.setHeader('Content-Disposition', disposition(String(req.query.download || '') === '1' ? 'attachment' : 'inline', filename));
      res.setHeader('Cache-Control', 'private, no-store');
      if (!upstream.body) return res.end();
      await pipeline(Readable.fromWeb(upstream.body), res);
    } catch (error) {
      console.error('[D1_DOCUMENT] Cloudflare document delivery failed:', error?.message || error);
      if (!res.headersSent) return res.status(502).json({ success: false, error: 'Unable to retrieve this document from Cloudflare storage.' });
      res.destroy(error);
    }
  });
};
