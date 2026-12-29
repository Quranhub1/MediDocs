const crypto = require('crypto');

const validDocumentPath = (value) => {
  const parts = String(value || '').trim().replace(/^\/+|\/+$/g, '').split('/');
  return parts.length === 8 && parts[0] === 'RESOURCES_STUDYPEDIA' && parts[2] === 'semesters' &&
    parts[4] === 'courseunits' && parts[6] === 'documents' &&
    parts.every((part) => part && part !== '.' && part !== '..' && !part.includes('\\') && !Array.from(part).some((character) => character.charCodeAt(0) < 32));
};
const safeFilename = (value) => String(value || 'document').trim().replace(/[\\/:*?"<>|]+/g, '_').replace(/[\r\n]+/g, ' ').slice(0, 180) || 'document';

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
      if (!storageKey || !storageKey.startsWith('documents/') || storageKey.includes('..') || storageKey.includes('\\') ||
          document.storageProvider !== 'cloudflare-r2' || document.storageR2Verified !== true) {
        return res.status(409).json({ success: false, error: 'This document has not yet been migrated and verified in Cloudflare R2.' });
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

      // The signed URL is a short-lived bearer capability. The Worker rechecks
      // the user's D1 profile, document entitlement, object ledger and version
      // before every edge-cache lookup, so cached bytes never bypass access control.
      const claims = {
        v: 1,
        uid: actor.uid,
        documentPath,
        storageKey,
        expiresAt: Date.now() + 30 * 60 * 1000,
        download: String(req.query.download || '') === '1',
        filename: safeFilename(document.storageFileName || document.fileName || document.filename || document.title || 'document')
      };
      const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
      const signature = crypto.createHmac('sha256', gatewaySecret).update(payload).digest('base64url');
      const target = new URL('/v2/document-content', gatewayUrl);
      target.searchParams.set('token', payload + '.' + signature);
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('Referrer-Policy', 'no-referrer');
      if (String(req.query.link || '') === '1') return res.json({ success: true, url: target.toString() });
      return res.redirect(302, target.toString());
    } catch (error) {
      console.error('[D1_DOCUMENT] Cloudflare document delivery failed:', error?.message || error);
      return res.status(502).json({ success: false, error: 'Unable to retrieve the document from Cloudflare storage.' });
    }
  });
};
