const express = require('express');
const cors = require('cors');
const crypto = require('crypto');
const path = require('path');
const rateLimit = require('express-rate-limit');
const app = express();
const d1Client = require('./server/d1-client');
const registerTursoResourceReadRoutes = require('./server/routes/d1-resource-reads');
const registerResourceCatalogueSyncRoutes = require('./server/routes/resource-catalogue-sync');
const { sanitizeResourceDocument } = require('./server/resource-sanitizer');

app.set('trust proxy', 1);

// Same-origin production access by default. Add trusted preview/custom origins
// with the comma-separated CORS_ORIGINS environment variable when required.
const allowedOrigins = new Set([
  'https://medidocs.onrender.com',
  ...(process.env.NODE_ENV !== 'production'
    ? ['http://localhost:3000', 'http://127.0.0.1:3000']
    : []),
  ...(process.env.CORS_ORIGINS || '').split(',').map((value) => value.trim()).filter(Boolean)
]);

app.use(cors({
  origin(origin, callback) {
    if (!origin || allowedOrigins.has(origin)) return callback(null, true);
    return callback(new Error('Origin not allowed'));
  },
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'x-paystack-signature'],
  maxAge: 600
}));

// Capture the exact raw body only for Paystack's signed webhook verification.
app.use(express.json({
  limit: '1mb',
  verify(req, res, buffer) {
    if (req.originalUrl === '/api/paystack/webhook') req.rawBody = Buffer.from(buffer);
  }
}));

// Baseline browser security headers. Keep the app embeddable only by itself;
// a stricter CSP should be introduced after auditing all third-party assets.
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (req.secure || req.headers['x-forwarded-proto'] === 'https') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  if (req.path.startsWith('/api/')) res.setHeader('Cache-Control', 'private, no-store');
  next();
});

// Let the dynamic sitemap route below run instead of serving the stale
// build/sitemap.xml file from Express static middleware.
app.use((req, res, next) => {
  if (req.path === '/sitemap.xml') return next();
  return express.static(path.join(__dirname, 'build'))(req, res, next);
});

// Serve already-imported production Turso resources first; fall back to Firestore
// for records that are not in the resumable export yet.
registerTursoResourceReadRoutes(app, d1Client);

const PAYSTACK_SECRET_KEY = process.env.PAYSTACK_SECRET_KEY;
const GROQ_API_KEY = process.env.REACT_APP_OPENAI_API_KEY || process.env.GROQ_API_KEY;
const GROQ_MODEL = process.env.GROQ_MODEL || 'openai/gpt-oss-20b';
const GOOGLE_APPS_SCRIPT_URL = (process.env.GOOGLE_APPS_SCRIPT_URL || '').trim();
const GOOGLE_APPS_SCRIPT_SECRET = process.env.GOOGLE_APPS_SCRIPT_SECRET || '';
const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();

// Public contact details are read at runtime so they can change in Render
// without rebuilding the React bundle.
app.get('/api/site-config', (req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=600');
  res.json({
    email: (process.env.SITE_CONTACT_EMAIL || '').trim(),
    phone: '+256788326305'
  });
});

let paystackConfig = {
  publicKey: process.env.REACT_APP_PAYSTACK_PUBLIC_KEY || '',
  secretKey: PAYSTACK_SECRET_KEY || ''
};

const PAYSTACK_BASE_URL = 'https://api.paystack.co';
const PAYSTACK_VERIFY_PATH = '/transaction/verify';

const aiMemoryCache = new Map();
const AI_CACHE_MAX_ENTRIES = 500;

let adminDb = null;
let adminAuth = null;
let adminStorage = null;

try {
  const { cert, getApps, initializeApp } = require('firebase-admin/app');
  const { getAuth } = require('firebase-admin/auth');
  const { getFirestore, FieldValue } = require('firebase-admin/firestore');
  const { getStorage } = require('firebase-admin/storage');
  global.FirestoreFieldValue = FieldValue;
  if (process.env.FIREBASE_SERVICE_ACCOUNT) {
    const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
    const firebaseApp = getApps().length
      ? getApps()[0]
      : initializeApp({ credential: cert(serviceAccount) });
    adminDb = getFirestore(firebaseApp);
    adminAuth = getAuth(firebaseApp);
    adminStorage = getStorage(firebaseApp);
    console.log('Firebase Admin initialized successfully');
  } else {
    console.warn('Firebase Admin not initialized: FIREBASE_SERVICE_ACCOUNT missing');
  }
} catch (error) {
  console.error('Firebase Admin initialization error:', error);
}

const CONFIGURED_ADMIN_EMAILS = new Set([
  ADMIN_EMAIL,
  'kaigwaakram123@gmail.com',
  'sshipher@gmail.com'
].filter(Boolean));
const isConfiguredAdmin = (email) => Boolean(email && CONFIGURED_ADMIN_EMAILS.has(email.trim().toLowerCase()));

// Authenticate privileged API requests with a Firebase ID token. Never trust
// a client-supplied email or role when granting administrator access.
const authenticateAdminRequest = async (req, res) => {
  if (!adminAuth) {
    res.status(503).json({ success: false, error: 'Administrator authentication is not configured' });
    return null;
  }
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!token) {
    res.status(401).json({ success: false, error: 'Missing authorization token' });
    return null;
  }
  let decodedToken;
  try {
    decodedToken = await adminAuth.verifyIdToken(token);
  } catch {
    res.status(401).json({ success: false, error: 'Invalid authentication token' });
    return null;
  }
  if (!isConfiguredAdmin(decodedToken.email || '')) {
    res.status(403).json({ success: false, error: 'Administrator access required' });
    return null;
  }
  return decodedToken;
};

const resourceCatalogueSync = registerResourceCatalogueSyncRoutes(app, {
  adminDb,
  d1Client,
  authenticateAdminRequest,
  invalidate: () => app.locals.invalidateTursoResourceIndex?.()
});

const writeAdminAuditLog = async (actor, action, targetType, targetId, req, metadata = {}) => {
  if (!adminDb || !global.FirestoreFieldValue) throw new Error('Admin audit logging is not configured');
  const safeMetadata = Object.fromEntries(
    Object.entries(metadata || {}).filter(([key, value]) =>
      /^[a-zA-Z0-9_]{1,40}$/.test(key) &&
      ['string', 'number', 'boolean'].includes(typeof value)
    ).map(([key, value]) => [key, typeof value === 'string' ? value.slice(0, 240) : value])
  );
  await adminDb.collection('adminAuditLogs').add({
    actorUid: actor.uid,
    actorEmail: String(actor.email || '').trim().toLowerCase(),
    action: String(action || '').slice(0, 80),
    targetType: String(targetType || '').slice(0, 40),
    targetId: String(targetId || '').slice(0, 180),
    metadata: safeMetadata,
    ipAddress: String(req?.ip || '').slice(0, 80),
    userAgent: String(req?.headers?.['user-agent'] || '').slice(0, 240),
    createdAt: global.FirestoreFieldValue.serverTimestamp()
  });
};

const getAdminProfile = (uid, email, existing = {}) => ({
  uid,
  email: email || existing.email || ADMIN_EMAIL,
  name: existing.name || 'MediDocs Administrator',
  phone: existing.phone || '',
  createdAt: existing.createdAt || null,
  role: 'admin',
  subscription: 'lifetime',
  subscriptionPlan: 'lifetime',
  subscriptionApproved: true,
  subscriptionStatus: 'active',
  subscriptionExpiry: null,
  banned: false,
  accountType: 'administrator',
  accessLevel: 'permanent',
  updatedAt: new Date().toISOString()
});

app.post('/api/admin/storage/backblaze/verify', async (req, res) => {
  try {
    const actor = await authenticateAdminRequest(req, res);
    if (!actor) return;
    const gateway = String(process.env.MEDIDOCS_STORAGE_GATEWAY_URL || '').trim().replace(/\/+$/, '');
    const secret = String(process.env.MEDIDOCS_STORAGE_SECRET || '').trim();
    if (!gateway || !secret) {
      return res.status(503).json({ success: false, error: 'Private storage gateway authentication is not configured.' });
    }
    const response = await fetch(gateway + '/v1/admin/accounts/b2-primary-account/verify', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + secret, Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(60000)
    });
    let result = {};
    try { result = await response.json(); } catch {}
    if (!response.ok || result.success !== true || result.verified !== true) {
      console.error('[ADMIN_STORAGE_VERIFY] Backblaze verification failed:', response.status, String(result.error || result.reason || 'Provider verification was unsuccessful').slice(0, 300));
      return res.status(response.ok ? 502 : response.status === 401 || response.status === 403 ? 502 : 503).json({
        success: false,
        verified: false,
        error: String(result.error || result.reason || 'Backblaze credential verification failed.').slice(0, 300)
      });
    }
    await writeAdminAuditLog(actor, 'storage.backblaze.verified', 'storage_account', 'b2-primary-account', req, {
      provider: 'backblaze-b2',
      status: String(result.status || 'active'),
      verified: true
    });
    return res.json({
      success: true,
      verified: true,
      accountId: 'b2-primary-account',
      provider: 'backblaze-b2',
      status: result.status || 'active',
      reason: result.reason || 'Backblaze accepted the configured credentials.'
    });
  } catch (error) {
    console.error('[ADMIN_STORAGE_VERIFY] Verification request failed:', error?.message || error);
    return res.status(502).json({ success: false, verified: false, error: 'Unable to complete Backblaze verification through the storage gateway.' });
  }
});

app.get('/api/admin/storage/document-object', async (req, res) => {
  try {
    const actor = await authenticateAdminRequest(req, res);
    if (!actor) return;
    const documentPath = String(req.query.documentPath || '').trim();
    const parts = documentPath.split('/');
    const validPath = parts.length === 8 && parts[0] === 'RESOURCES_STUDYPEDIA' && parts[2] === 'semesters' && parts[4] === 'courseunits' && parts[6] === 'documents' && parts.every((part) => part && part !== '.' && part !== '..' && !part.includes('\\'));
    if (!validPath) return res.status(400).json({ success: false, error: 'A valid MediDocs document path is required.' });
    const gateway = String(process.env.MEDIDOCS_STORAGE_GATEWAY_URL || '').trim().replace(/\/+$/, '');
    const secret = String(process.env.MEDIDOCS_STORAGE_SECRET || '').trim();
    if (!gateway || !secret) return res.status(503).json({ success: false, error: 'Private storage gateway authentication is not configured.' });
    const target = new URL(gateway + '/v1/admin/document-object');
    target.searchParams.set('documentPath', documentPath);
    const upstream = await fetch(target, { headers: { Authorization: 'Bearer ' + secret, Accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(15000) });
    const result = await upstream.json().catch(() => ({}));
    if (!upstream.ok || result.success !== true || !result.key) return res.status(upstream.status === 404 ? 404 : upstream.status >= 400 && upstream.status < 500 ? upstream.status : 502).json({ success: false, error: String(result.error || 'Unable to resolve the current managed storage object.').slice(0, 300) });
    return res.json(result);
  } catch (error) {
    console.error('[ADMIN_STORAGE_RESOLVE] Request failed:', error?.message || error);
    return res.status(502).json({ success: false, error: 'Unable to resolve the current managed storage object.' });
  }
});

app.put('/api/admin/storage/documents', express.raw({ type: () => true, limit: '52mb' }), async (req, res) => {
  try {
    const actor = await authenticateAdminRequest(req, res);
    if (!actor) return;
    let gateway = String(process.env.MEDIDOCS_STORAGE_GATEWAY_URL || '').trim();
    while (gateway.endsWith('/')) gateway = gateway.slice(0, -1);
    const secret = String(process.env.MEDIDOCS_STORAGE_SECRET || '').trim();
    if (!gateway || !secret) return res.status(503).json({ success: false, error: 'Private storage gateway authentication is not configured.' });

    const key = String(req.query.key || '').trim();
    const documentPath = String(req.query.documentPath || '').trim();
    const replaceKey = String(req.query.replaceKey || '').trim();
    const bucketId = String(req.query.bucketId || '').trim();
    const visibility = String(req.query.visibility || 'private').trim().toLowerCase();
    const pathParts = documentPath.split('/');
    const allowedPath = pathParts.length === 8 && pathParts[0] === 'RESOURCES_STUDYPEDIA' && pathParts[2] === 'semesters' && pathParts[4] === 'courseunits' && pathParts[6] === 'documents' && pathParts.every((part) => part && part !== '.' && part !== '..');
    // Only public thumbnail assets may be uploaded without a document_path.
    // They are independent image objects, not additional managed textbook records.
    const allowedPublicThumbnail = visibility === 'public' && Boolean(bucketId) &&
      key.startsWith('thumbnails/') && /\.jpe?g$/i.test(key) &&
      String(req.headers['content-type'] || '').toLowerCase().startsWith('image/jpeg');
    if (!key || key.length > 1024 || key.startsWith('/') || key.split('/').some((part) => !part || part === '.' || part === '..') || (replaceKey && (!allowedPath || replaceKey.length > 1024 || replaceKey.startsWith('/') || replaceKey === key || replaceKey.split('/').some((part) => !part || part === '.' || part === '..'))) || (!allowedPath && !allowedPublicThumbnail) || (bucketId && !/^[A-Za-z0-9_-]{1,128}$/.test(bucketId)) || !['private', 'public'].includes(visibility)) {
      return res.status(400).json({ success: false, error: 'A valid storage key, bucket selector, visibility, and MediDocs document path are required.' });
    }
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) return res.status(400).json({ success: false, error: 'The upload body is empty.' });
    if (req.body.length > 50000000) return res.status(413).json({ success: false, error: 'Maximum upload size is 50 MB.' });

    const target = new URL(gateway + '/v2/object');
    target.searchParams.set('key', key);
    if (documentPath) target.searchParams.set('documentPath', documentPath);
    if (replaceKey) target.searchParams.set('replaceKey', replaceKey);
    target.searchParams.set('visibility', visibility);
    if (bucketId) target.searchParams.set('bucketId', bucketId);
    const upstream = await fetch(target, {
      method: 'PUT',
      headers: {
        Authorization: 'Bearer ' + secret,
        'Content-Type': String(req.headers['content-type'] || 'application/octet-stream').slice(0, 120),
        'Content-Length': String(req.body.length)
      },
      body: req.body,
      redirect: 'error',
      signal: AbortSignal.timeout(120000)
    });
    const result = await upstream.json().catch(() => ({}));
    if (!upstream.ok || result.success !== true || result.objectId == null || result.provider == null || result.bucketId == null) {
      console.error('[ADMIN_STORAGE_UPLOAD] Gateway upload failed:', upstream.status, String(result.error || 'Storage gateway rejected upload').slice(0, 300));
      return res.status(upstream.status >= 400 && upstream.status < 500 ? upstream.status : 502).json({
        success: false,
        error: String(result.error || 'Storage gateway upload failed.').slice(0, 300),
        reconciliationRequired: result.reconciliationRequired === true
      });
    }
    try {
      await writeAdminAuditLog(actor, 'storage.document.uploaded', 'storage_object', result.objectId, req, {
        provider: result.provider,
        bucketId: result.bucketId,
        key,
        sizeBytes: result.size
      });
    } catch (auditError) {
      // The provider write and Turso finalization are already confirmed. An audit
      // sink outage must not turn a completed upload into an ambiguous failure.
      console.error('[ADMIN_STORAGE_UPLOAD] Upload succeeded but audit logging failed:', auditError?.message || auditError);
    }
    return res.status(201).json({
      success: true,
      objectId: result.objectId,
      provider: result.provider,
      bucketId: result.bucketId,
      key: result.key,
      sizeBytes: result.size,
      etag: result.etag || '',
      version: result.version || '',
      publicUrl: result.publicUrl || ''
    });
  } catch (error) {
    console.error('[ADMIN_STORAGE_UPLOAD] Upload request failed:', error?.message || error);
    return res.status(502).json({ success: false, error: 'Unable to complete the storage upload.' });
  }
});



app.delete('/api/admin/storage/documents', async (req, res) => {
  try {
    const actor = await authenticateAdminRequest(req, res);
    if (!actor) return;
    const key = String(req.query.key || '').trim();
    const documentPath = String(req.query.documentPath || '').trim();
    const parts = documentPath.split('/');
    const validPath = parts.length === 8 && parts[0] === 'RESOURCES_STUDYPEDIA' && parts[2] === 'semesters' && parts[4] === 'courseunits' && parts[6] === 'documents' && parts.every((part) => part && part !== '.' && part !== '..');
    if (!key || key.length > 1024 || key.startsWith('/') || key.split('/').some((part) => !part || part === '.' || part === '..') || !validPath) return res.status(400).json({ success: false, error: 'A valid storage key and MediDocs document path are required.' });
    const gateway = String(process.env.MEDIDOCS_STORAGE_GATEWAY_URL || '').trim().replace(/\/+$/, '');
    const secret = String(process.env.MEDIDOCS_STORAGE_SECRET || '').trim();
    if (!gateway || !secret) return res.status(503).json({ success: false, error: 'Private storage gateway authentication is not configured.' });
    const target = new URL(gateway + '/v2/object');
    target.searchParams.set('key', key);
    const upstream = await fetch(target, { method: 'DELETE', headers: { Authorization: 'Bearer ' + secret }, redirect: 'error', signal: AbortSignal.timeout(60000) });
    const result = await upstream.json().catch(() => ({}));
    if (!upstream.ok || result.success !== true) return res.status(upstream.status >= 400 && upstream.status < 500 ? upstream.status : 502).json({ success: false, error: String(result.error || 'Storage gateway deletion failed.').slice(0, 300), reconciliationRequired: result.reconciliationRequired === true });
    try { await writeAdminAuditLog(actor, 'storage.document.deleted', 'storage_object', result.objectId || key, req, { key, documentPath, sizeBytes: result.sizeBytes || 0 }); } catch (auditError) { console.error('[ADMIN_STORAGE_DELETE] Audit log failed after confirmed deletion:', auditError?.message || auditError); }
    return res.json({ success: true, deleted: true, objectId: result.objectId, key });
  } catch (error) {
    console.error('[ADMIN_STORAGE_DELETE] Request failed:', error?.message || error);
    return res.status(502).json({ success: false, error: 'Unable to complete storage object deletion.' });
  }
});

app.get('/api/admin/audit-logs', async (req, res) => {
  try {
    const actor = await authenticateAdminRequest(req, res);
    if (!actor) return;
    if (!adminDb) return res.status(503).json({ success: false, error: 'Audit database is not configured' });
    const limit = Math.max(1, Math.min(100, Number(req.query.limit) || 50));
    const snapshot = await adminDb.collection('adminAuditLogs').orderBy('createdAt', 'desc').limit(limit).get();
    return res.json({
      success: true,
      data: snapshot.docs.map((item) => {
        const data = item.data();
        return {
          id: item.id,
          ...data,
          createdAt: data.createdAt?.toDate ? data.createdAt.toDate().toISOString() : data.createdAt || null
        };
      })
    });
  } catch (error) {
    console.error('[ADMIN_AUDIT] Failed to read audit log:', error?.message || error);
    return res.status(500).json({ success: false, error: 'Unable to load administrator audit history' });
  }
});

app.delete('/api/admin/documents', async (req, res) => {
  try {
    const actor = await authenticateAdminRequest(req, res);
    if (!actor) return;
    const documentPath = String(req.body?.path || '').trim();
    const parts = documentPath.split('/');
    const validPath = parts.length === 8 && parts[0] === 'RESOURCES_STUDYPEDIA' &&
      parts[2] === 'semesters' && parts[4] === 'courseunits' && parts[6] === 'documents' &&
      parts.every((part) => part && part !== '.' && part !== '..' && !part.includes('\\'));
    if (!validPath) return res.status(400).json({ success: false, error: 'A valid MediDocs document path is required.' });
    if (!adminDb) return res.status(503).json({ success: false, error: 'Admin Firestore is not configured.' });
    await adminDb.doc(documentPath).delete();
    try {
      await resourceCatalogueSync.deleteSubtree(documentPath);
    } catch (syncError) {
      console.error('[ADMIN_DOCUMENT_DELETE] Firestore deleted but Turso catalogue sync failed:', syncError?.message || syncError);
      app.locals.invalidateTursoResourceIndex?.();
      if (syncError.retryQueued) return res.status(202).json({ success: true, pending: true, documentDeleted: true, path: documentPath, mirrorSyncRequired: true });
      return res.status(502).json({ success: false, documentDeleted: true, mirrorSyncRequired: true, retryQueued: false, error: 'The document was deleted from Firestore, but Turso synchronization could not be queued. Retry the catalogue cleanup.' });
    }
    app.locals.invalidateTursoResourceIndex?.();
    try {
      await writeAdminAuditLog(actor, 'document.deleted', 'document', documentPath, req, { title: String(req.body?.title || '').slice(0, 180) });
    } catch (auditError) {
      console.error('[ADMIN_DOCUMENT_DELETE] Audit logging failed after deletion:', auditError?.message || auditError);
    }
    return res.json({ success: true, deleted: true, path: documentPath });
  } catch (error) {
    console.error('[ADMIN_DOCUMENT_DELETE] Request failed:', error?.message || error);
    return res.status(500).json({ success: false, error: 'Unable to delete the document from the catalogue.' });
  }
});

app.post('/api/admin/audit-log', async (req, res) => {
  try {
    const actor = await authenticateAdminRequest(req, res);
    if (!actor) return;
    const allowedActions = new Set([
      'payment.approved', 'payment.declined', 'subscription.activated',
      'subscription.expiry_updated', 'user.banned', 'user.unbanned',
      'document.created', 'document.updated', 'document.deleted',
      'course.created', 'course.updated', 'course.deleted',
      'semester.created', 'semester.updated', 'semester.deleted',
      'unit.created', 'unit.updated', 'unit.deleted'
    ]);
    const action = String(req.body?.action || '');
    const targetType = String(req.body?.targetType || '');
    const targetId = String(req.body?.targetId || '');
    if (!allowedActions.has(action) || !targetType || !targetId || targetId.length > 180) {
      return res.status(400).json({ success: false, error: 'Invalid audit event' });
    }
    await writeAdminAuditLog(actor, action, targetType, targetId, req, req.body?.metadata || {});
    return res.status(201).json({ success: true });
  } catch (error) {
    console.error('[ADMIN_AUDIT] Failed to record audit event:', error?.message || error);
    return res.status(500).json({ success: false, error: 'Unable to record administrator activity' });
  }
});

app.get('/api/admin/status', async (req, res) => {
  try {
    if (!adminAuth || !adminDb) {
      return res.status(503).json({ success: false, isAdmin: false, error: 'Admin authentication is not configured' });
    }
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token) return res.status(401).json({ success: false, isAdmin: false, error: 'Missing authorization token' });
    let decodedToken;
    try { decodedToken = await adminAuth.verifyIdToken(token); }
    catch (error) { return res.status(401).json({ success: false, isAdmin: false, error: 'Invalid authentication token' }); }
    const email = (decodedToken.email || '').trim().toLowerCase();
    if (!isConfiguredAdmin(email)) return res.json({ success: true, isAdmin: false });
    const userRef = adminDb.collection('users').doc(decodedToken.uid);
    let existing = {};
    try {
      const userSnap = await userRef.get();
      existing = userSnap.exists ? userSnap.data() : {};
    } catch (error) {
      console.error('[AdminStatus] Firestore profile read failed:', {
        code: error?.code,
        message: error?.message
      });
      // The configured admin email has already been verified by Firebase Auth.
      // Do not turn a temporary Firestore quota failure into an admin lockout.
      const profile = getAdminProfile(decodedToken.uid, email, {});
      return res.json({ success: true, isAdmin: true, profile });
    }

    const profile = getAdminProfile(decodedToken.uid, email, existing);
    const responseProfile = {
      ...profile,
      createdAt: existing.createdAt || profile.createdAt || null
    };

    res.json({ success: true, isAdmin: true, profile: responseProfile });
  } catch (error) {
    console.error('Admin status error:', error);
    res.status(500).json({ success: false, isAdmin: false, error: 'Unable to restore administrator access' });
  }
});


app.post('/api/admin/seed-placeholder-documents', async (req, res) => {
  try {
    if (!adminAuth || !adminDb || !global.FirestoreFieldValue) {
      return res.status(503).json({ success: false, error: 'Admin Firestore is not configured' });
    }
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token) return res.status(401).json({ success: false, error: 'Missing authorization token' });
    let decodedToken;
    try { decodedToken = await adminAuth.verifyIdToken(token); }
    catch { return res.status(401).json({ success: false, error: 'Invalid authentication token' }); }
    const email = (decodedToken.email || '').trim().toLowerCase();
    if (!isConfiguredAdmin(email)) return res.status(403).json({ success: false, error: 'Administrator access required' });

    await writeAdminAuditLog(decodedToken, 'documents.placeholder_seed.started', 'resource_collection', 'RESOURCES_STUDYPEDIA', req);
    const placeholderPdf = 'https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf';
    const placeholderThumbnail = 'https://img.magnific.com/free-vector/eye-catching-coming-soon-web-page-background-with-megaphone-design_1017-50903.jpg?semt=ais_hybrid&w=740&q=80';
    const normalizeCourseName = (value) => String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const coursesSnapshot = await adminDb.collection('RESOURCES_STUDYPEDIA').get();
    let processedUnits = 0;
    let created = 0;
    let skipped = 0;
    let excludedCourses = 0;
    const pendingRefs = [];

    for (const courseDoc of coursesSnapshot.docs) {
      const courseData = courseDoc.data() || {};
      const courseName = courseData.name || courseData.title || courseData.courseName || courseDoc.id;
      if (normalizeCourseName(courseName) === 'certificate in pharmacy') {
        excludedCourses += 1;
        continue;
      }
      const semestersSnapshot = await courseDoc.ref.collection('semesters').get();
      for (const semesterDoc of semestersSnapshot.docs) {
        const unitsSnapshot = await semesterDoc.ref.collection('courseunits').get();
        for (const unitDoc of unitsSnapshot.docs) {
          processedUnits += 1;
          const documentsRef = unitDoc.ref.collection('documents');
          const refs = Array.from({ length: 5 }, (_, index) => documentsRef.doc('medidocs-placeholder-' + (index + 1)));
          const existing = await adminDb.getAll(...refs);
          for (let index = 0; index < existing.length; index += 1) {
            if (existing[index].exists) skipped += 1;
            else pendingRefs.push({ ref: refs[index] });
          }
        }
      }
    }

    for (let offset = 0; offset < pendingRefs.length; offset += 450) {
      const batch = adminDb.batch();
      const chunk = pendingRefs.slice(offset, offset + 450);
      chunk.forEach((item) => batch.create(item.ref, {
        title: 'TO BE UPDATED SOON',
        thumbnailUrl: placeholderThumbnail,
        filePath: placeholderPdf,
        fileUrl: placeholderPdf,
        description: '',
        time: 'normal',
        status: 'free',
        createdAt: global.FirestoreFieldValue.serverTimestamp()
      }));
      await batch.commit();
      created += chunk.length;
    }

    try {
      await resourceCatalogueSync.syncDocuments(pendingRefs.map((item) => item.ref.path));
    } catch (syncError) {
      console.error('[PLACEHOLDER_SEEDER] Firestore documents were created but Turso synchronization failed:', syncError?.message || syncError);
      if (syncError.retryQueued) return res.status(202).json({ success: true, pending: true, firestoreCreated: created, processedUnits, created, skipped, excludedCourses, totalPlaceholders: created + skipped });
      return res.status(502).json({ success: false, firestoreCreated: created, mirrorSyncRequired: true, retryQueued: false, error: 'Placeholder documents were created in Firestore but Turso synchronization could not be queued. Repair the catalogue mirror before relying on it.' });
    }

    try {
      await writeAdminAuditLog(decodedToken, 'documents.placeholder_seed.completed', 'resource_collection', 'RESOURCES_STUDYPEDIA', req, { processedUnits, created, skipped, excludedCourses });
    } catch (auditError) {
      console.error('[ADMIN_AUDIT] Placeholder seeding completed but completion log failed:', auditError?.message || auditError);
    }
    return res.json({ success: true, processedUnits, created, skipped, excludedCourses, totalPlaceholders: created + skipped });
  } catch (error) {
    console.error('[PLACEHOLDER_SEEDER] Failed:', error);
    return res.status(500).json({ success: false, error: error && error.message ? error.message : 'Unable to seed placeholder documents' });
  }
});


// Delete a course and every nested Firestore document/subcollection.
app.post('/api/admin/delete-course', async (req, res) => {
  try {
    if (!adminAuth || !adminDb) {
      return res.status(503).json({ success: false, error: 'Admin Firestore is not configured' });
    }
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token) return res.status(401).json({ success: false, error: 'Missing authorization token' });

    let decodedToken;
    try { decodedToken = await adminAuth.verifyIdToken(token); }
    catch { return res.status(401).json({ success: false, error: 'Invalid authentication token' }); }

    const email = (decodedToken.email || '').trim().toLowerCase();
    if (!isConfiguredAdmin(email)) {
      return res.status(403).json({ success: false, error: 'Administrator access required' });
    }

    const courseId = typeof req.body?.courseId === 'string' ? req.body.courseId.trim() : '';
    if (!courseId || courseId.includes('/')) {
      return res.status(400).json({ success: false, error: 'A valid course document ID is required' });
    }

    const courseRef = adminDb.collection('RESOURCES_STUDYPEDIA').doc(courseId);
    const courseSnapshot = await courseRef.get();
    if (!courseSnapshot.exists) {
      return res.status(404).json({ success: false, error: 'Course document not found' });
    }

    await writeAdminAuditLog(decodedToken, 'course.delete.started', 'course', courseId, req);
    await adminDb.recursiveDelete(courseRef);
    try {
      await resourceCatalogueSync.deleteSubtree(courseRef.path);
    } catch (syncError) {
      console.error('[ADMIN_DELETE_COURSE] Firestore course was deleted but Turso synchronization failed:', syncError?.message || syncError);
      if (syncError.retryQueued) return res.status(202).json({ success: true, pending: true, firestoreDeleted: true, deletedCourseId: courseId, mirrorSyncRequired: true });
      return res.status(502).json({ success: false, firestoreDeleted: true, mirrorSyncRequired: true, retryQueued: false, deletedCourseId: courseId, error: 'The course was deleted from Firestore but Turso cleanup could not be queued. Retry the catalogue deletion operation.' });
    }
    try {
      await writeAdminAuditLog(decodedToken, 'course.deleted', 'course', courseId, req);
    } catch (auditError) {
      console.error('[ADMIN_AUDIT] Course deleted but completion log failed:', auditError?.message || auditError);
    }
    return res.json({ success: true, deletedCourseId: courseId });
  } catch (error) {
    console.error('[ADMIN_DELETE_COURSE] Failed:', error);
    return res.status(500).json({
      success: false,
      error: error && error.message ? error.message : 'Unable to recursively delete course'
    });
  }
});

async function loadPaystackConfig() {
  try {
    if (!adminDb) return;
    const docRef = adminDb.collection('config').doc('paystack');
    const docSnap = await docRef.get();
    if (docSnap.exists) {
      const data = docSnap.data();
      if (data.publicKey) paystackConfig.publicKey = data.publicKey;
      if (data.secretKey) paystackConfig.secretKey = data.secretKey;
      console.log('Paystack config loaded from Firestore');
    }
  } catch (error) {
    console.error('Error loading Paystack config from Firestore:', error);
  }
}

loadPaystackConfig();

const generalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 1000,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: 'Too many requests, please try again later.' }
});

const paystackLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: 'Too many payment verification requests, please try again later.' }
});

const manualPaymentLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: 'Too many payment submissions. Please wait before trying again.' }
});

const emailNotificationLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: 'Too many notification requests. Please try again later.' }
});

const aiLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 15,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: 'Too many AI requests, please try again later.' }
});

const debugLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 8,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: 'Too many diagnostic requests. Please try again later.' }
});

app.use(generalLimiter);

// Submit manual mobile-money payments through the trusted backend.
app.post('/api/payments/submit', manualPaymentLimiter, async (req, res) => {
  try {
    if (!adminAuth || !adminDb || !global.FirestoreFieldValue) {
      return res.status(503).json({ success: false, error: 'Payment submission service is not configured' });
    }
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token) return res.status(401).json({ success: false, error: 'Authentication is required' });

    let decodedToken;
    try { decodedToken = await adminAuth.verifyIdToken(token); } catch {
      return res.status(401).json({ success: false, error: 'Invalid authentication token' });
    }

    const userId = decodedToken.uid;
    const reference = String(req.body?.reference || '').trim().replace(/\s+/g, '').toUpperCase();
    if (!reference) return res.status(400).json({ success: false, error: 'A transaction ID is required.' });
    if (reference.length > 128 || !/^[A-Z0-9._~-]+$/.test(reference) ||
        reference === '.' || reference === '..' || /^__.*__$/.test(reference)) {
      return res.status(400).json({ success: false, error: 'Enter a valid transaction ID (up to 128 characters).' });
    }

    const phoneNumber = String(req.body?.phoneNumber || '').trim();
    const email = String(req.body?.email || decodedToken.email || '').trim().toLowerCase();
    const planKey = String(req.body?.plan || 'monthly');
    const plans = {
      weekly: { amount: 5000, label: 'Weekly · 7 days' },
      monthly: { amount: 10000, label: 'Monthly · 30 days' },
      quarterly: { amount: 25000, label: 'Quarterly · 13 weeks' },
      semester: { amount: 30000, label: 'Semester · 6 months' },
      yearly: { amount: 100000, label: 'Annual · 12 months' }
    };
    const plan = plans[planKey];
    if (!phoneNumber || !email) return res.status(400).json({ success: false, error: 'A mobile money number and email address are required.' });
    if (!plan) return res.status(400).json({ success: false, error: 'Select a valid subscription plan.' });

    const paymentRef = adminDb.collection('payments').doc(reference);
    const userRef = adminDb.collection('users').doc(userId);
    const payments = adminDb.collection('payments');
    await adminDb.runTransaction(async (transaction) => {
      // Keep duplicate detection indexed and bounded. The canonical document ID
      // blocks every new submission globally; these indexed lookups also cover
      // legacy records that already store either reference field.
      const [existingReference, normalizedMatches, exactMatches, userPayments, userSnapshot] = await Promise.all([
        transaction.get(paymentRef),
        transaction.get(payments.where('referenceNormalized', '==', reference)),
        transaction.get(payments.where('reference', '==', reference)),
        transaction.get(payments.where('userId', '==', userId)),
        transaction.get(userRef)
      ]);
      if (existingReference.exists || !normalizedMatches.empty || !exactMatches.empty) {
        throw new Error('This transaction ID has already been submitted. Check the ID or contact support if you believe this is an error.');
      }
      if (!userSnapshot.exists) throw new Error('Your account profile could not be found. Please sign in again.');
      const profile = userSnapshot.data();
      const pending = userPayments.docs.some((paymentDoc) =>
        ['pending_review', 'pending_verification', 'pending'].includes(String(paymentDoc.data().status || '').toLowerCase())
      );
      if (pending || profile.pendingPaymentId) {
        throw new Error('You already have a payment awaiting verification. Please wait for the review before submitting another payment.');
      }
      const rawExpiry = profile.subscriptionExpiry;
      const expiry = rawExpiry && typeof rawExpiry.toDate === 'function' ? rawExpiry.toDate() : rawExpiry ? new Date(rawExpiry) : null;
      if (profile.subscriptionApproved === true && expiry && expiry.getTime() > Date.now()) {
        throw new Error(`Your subscription is already active until ${expiry.toLocaleDateString()}. A second payment submission is not required.`);
      }
      transaction.create(paymentRef, {
        userId, reference, referenceNormalized: reference, amount: plan.amount,
        phoneNumber, email, plan: planKey, planLabel: plan.label,
        status: 'pending_review', createdAt: global.FirestoreFieldValue.serverTimestamp()
      });
      transaction.update(userRef, {
        pendingPaymentId: reference,
        pendingPaymentReference: reference,
        updatedAt: global.FirestoreFieldValue.serverTimestamp()
      });
    });
    return res.status(201).json({ success: true, id: reference });
  } catch (error) {
    const message = error?.message || 'Unable to submit payment for review.';
    if (/already been submitted|awaiting verification|already active|profile could not be found/i.test(message)) {
      return res.status(409).json({ success: false, error: message });
    }
    console.error('[PAYMENTS] Manual payment submission failed:', error);
    return res.status(500).json({ success: false, error: 'Unable to submit payment for review. Please try again.' });
  }
});

const icedrivePreviewCache = new Map();
const ICEDRIVE_PREVIEW_CACHE_MS = 5 * 60 * 1000;

const isAllowedIcedriveShareUrl = (value) => {
  try {
    const parsed = new URL(String(value || '').trim());
    const hostname = parsed.hostname.replace(/^www\./, '').toLowerCase();
    return parsed.protocol === 'https:' &&
      hostname === 'icedrive.net' &&
      /^\/s\/[A-Za-z0-9_-]+$/.test(parsed.pathname);
  } catch {
    return false;
  }
};

const normalizeRemoteUrl = (value) => {
  if (typeof value !== 'string' || !value.trim()) return '';
  return value.trim().replace(/\\\//g, '/').replace(/&amp;/g, '&');
};

const findPreviewResource = (node, found = { direct: '', thumbnail: '' }) => {
  if (!node || (found.direct && found.thumbnail)) return found;

  if (Array.isArray(node)) {
    for (const item of node) findPreviewResource(item, found);
    return found;
  }

  if (typeof node !== 'object') return found;

  const downloadUrl = normalizeRemoteUrl(node.download_url || node.downloadUrl);
  const thumbnail = normalizeRemoteUrl(node.thumbnail || node.thumbnail_url || node.thumbnailUrl);
  const url = normalizeRemoteUrl(node.url);

  if (!found.direct && downloadUrl) found.direct = downloadUrl;
  if (!found.thumbnail && thumbnail) found.thumbnail = thumbnail;
  if (!found.direct && url && /^https:\/\//i.test(url)) found.direct = url;

  for (const value of Object.values(node)) {
    if (typeof value === 'object' && value !== null) findPreviewResource(value, found);
    if (found.direct && found.thumbnail) break;
  }
  return found;
};

const extractIcedriveShareMetadata = (html) => {
  let shareData = null;

  // Current public-share pages initialise the page with encoded JSON.
  const initMatch = html.match(/initPublicSharePage\(\s*['"]([^'"]+)['"]/);
  if (initMatch?.[1]) {
    try {
      const decoded = Buffer.from(initMatch[1], 'base64').toString('utf8');
      shareData = JSON.parse(decoded);
    } catch (error) {
      console.warn('[ICEDRIVE] Unable to decode share metadata:', error?.message || error);
    }
  }

  const fileIdMatch = html.match(/previewItem\(\s*['"]([^'"]+)['"]/i);
  const fileId = String(
    shareData?.id ||
    shareData?.share_record?.item_id ||
    fileIdMatch?.[1] ||
    ''
  ).trim();

  return {
    shareData,
    fileId
  };
};

const fetchIcedrivePreview = async (shareUrl) => {
  const cached = icedrivePreviewCache.get(shareUrl);
  if (cached && Date.now() - cached.cachedAt < ICEDRIVE_PREVIEW_CACHE_MS) return cached.value;

  // Follow redirects manually so cookies set by intermediate Icedrive
  // responses are not discarded by fetch's automatic redirect handling.
  // Icedrive's public-share APIs require this anonymous session cookie.
  const shareHeaders = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
  };
  let shareCookie = '';
  let shareRequestUrl = shareUrl;
  let shareResponse = null;

  for (let redirectCount = 0; redirectCount <= 5; redirectCount += 1) {
    const requestHeaders = { ...shareHeaders };
    if (shareCookie) requestHeaders.Cookie = shareCookie;
    shareResponse = await fetch(shareRequestUrl, {
      headers: requestHeaders,
      redirect: 'manual'
    });

    const responseCookies = getSetCookieHeader(shareResponse);
    if (responseCookies) {
      const cookieMap = new Map(
        shareCookie.split(';').map((item) => item.trim()).filter(Boolean)
          .map((item) => [item.split('=')[0], item])
      );
      responseCookies.split(';').map((item) => item.trim()).filter(Boolean)
        .forEach((item) => cookieMap.set(item.split('=')[0], item));
      shareCookie = Array.from(cookieMap.values()).join('; ');
    }

    if (![301, 302, 303, 307, 308].includes(shareResponse.status)) break;
    const location = shareResponse.headers.get('location');
    if (!location || redirectCount === 5) {
      throw new Error('Icedrive share page returned an incomplete redirect.');
    }
    const nextUrl = new URL(location, shareRequestUrl);
    if (!isAllowedIcedriveShareUrl(nextUrl.toString())) {
      throw new Error('Icedrive redirected the public share to an unsupported host.');
    }
    shareRequestUrl = nextUrl.toString();
  }

  if (!shareResponse?.ok) {
    throw new Error(`Icedrive share page returned HTTP ${shareResponse?.status || 'unknown'}`);
  }

  const canonicalShareUrl = isAllowedIcedriveShareUrl(shareResponse.url)
    ? shareResponse.url
    : shareRequestUrl;
  const html = await shareResponse.text();
  const metadata = extractIcedriveShareMetadata(html);

  if (!metadata.fileId || !/^\d+$/.test(metadata.fileId)) {
    throw new Error(`Icedrive share did not expose a file ID (HTTP ${shareResponse.status}, final URL: ${canonicalShareUrl})`);
  }

  let directUrl = '';

  const isAllowedIcedriveResourceUrl = (value) => {
    try {
      const parsed = new URL(String(value || '').trim());
      const hostname = parsed.hostname.replace(/^www\./, '').toLowerCase();
      return parsed.protocol === 'https:' &&
        (
          hostname === 'icedrive.net' ||
          hostname === 'icedrive.io' ||
          hostname.endsWith('.icedrive.net') ||
          hostname.endsWith('.icedrive.io')
        );
    } catch {
      return false;
    }
  };

  const takeIcedriveDirectUrl = (value) => {
    const candidate = normalizeRemoteUrl(value);
    return isAllowedIcedriveResourceUrl(candidate) ? candidate : '';
  };

  // Some Icedrive page/API revisions expose the signed full-file URL directly
  // in the share metadata. Prefer it when present.
  const metadataResource = findPreviewResource(metadata.shareData);
  directUrl = takeIcedriveDirectUrl(
    metadata.shareData?.download_url ||
    metadata.shareData?.downloadUrl ||
    metadataResource.direct
  );

  // Icedrive's preview endpoint may return a direct URL or a thumbnail.
  // Keep it as a secondary source for PDFs, Office files, and other types.
  const apiUrl = `https://icedrive.net/API/Internal/V1/?request=file-preview&id=${encodeURIComponent(metadata.fileId)}&sess=1`;
  const previewHeaders = {
    'User-Agent': 'Mozilla/5.0 (compatible; MediDocs/1.0; document-preview)',
    'Accept': 'application/json,text/plain,*/*',
    'Referer': canonicalShareUrl,
    'Origin': 'https://icedrive.net'
  };
  if (shareCookie) previewHeaders.Cookie = shareCookie;

  try {
    const previewResponse = await fetch(apiUrl, {
      headers: previewHeaders,
      redirect: 'follow'
    });

    const responseText = await previewResponse.text();
    if (previewResponse.ok && responseText) {
      try {
        const previewData = JSON.parse(responseText);
        const found = findPreviewResource(previewData);
        directUrl = takeIcedriveDirectUrl(found.direct) || directUrl;
      } catch {
        const directMatch = responseText.match(/["']download_url["']\s*:\s*["']([^"']+)["']/i);
        directUrl = takeIcedriveDirectUrl(directMatch?.[1]) || directUrl;
      }
    } else {
      console.warn('[ICEDRIVE] Preview API returned no usable response:', previewResponse.status);
    }
  } catch (error) {
    console.warn('[ICEDRIVE] Preview API request failed:', error?.message || error);
  }

  // The preview endpoint is not the only Icedrive endpoint that can mint a
  // signed file-server URL. The web app also uses download-multi, which is
  // the appropriate fallback when preview is forbidden (HTTP 403).
  if (!directUrl) {
    const downloadApiUrl =
      `https://icedrive.net/API/Internal/V1/?request=download-multi&items=file-${encodeURIComponent(metadata.fileId)}&sess=1`;

    try {
      const downloadResponse = await fetch(downloadApiUrl, {
        headers: previewHeaders,
        redirect: 'follow'
      });

      const downloadText = await downloadResponse.text();
      if (downloadResponse.ok && downloadText) {
        try {
          const downloadData = JSON.parse(downloadText);
          const candidate =
            downloadData?.urls?.[0]?.url ||
            downloadData?.urls?.[0]?.download_url ||
            findPreviewResource(downloadData).direct;
          directUrl = takeIcedriveDirectUrl(candidate);
        } catch {
          const directMatch = downloadText.match(/["'](?:url|download_url)["']\s*:\s*["']([^"']+)["']/i);
          directUrl = takeIcedriveDirectUrl(directMatch?.[1]);
        }
      } else {
        console.warn('[ICEDRIVE] Download URL API returned no usable response:', downloadResponse.status);
      }
    } catch (error) {
      console.warn('[ICEDRIVE] Download URL API request failed:', error?.message || error);
    }
  }

  // A thumbnail is never a valid substitute for the original document.
  // Read Online and Download must use the signed full-file URL returned by Icedrive.
  const previewUrl = directUrl;
  if (!previewUrl) {
    throw new Error('Icedrive did not expose a full-file download URL for this share');
  }

  const result = {
    success: true,
    fileId: metadata.fileId,
    fileName: metadata.shareData?.filename || metadata.shareData?.title || '',
    extension: metadata.shareData?.extension || '',
    canonicalShareUrl,
    previewUrl,
    direct: true,
    source: 'icedrive-full-file'
  };

  icedrivePreviewCache.set(shareUrl, { value: result, cachedAt: Date.now() });
  return result;
};

app.get('/api/icedrive/preview', async (req, res) => {
  const shareUrl = String(req.query.url || '').trim();

  if (!isAllowedIcedriveShareUrl(shareUrl)) {
    return res.status(400).json({
      success: false,
      error: 'Only valid Icedrive public file-share URLs are supported.'
    });
  }

  try {
    const result = await fetchIcedrivePreview(shareUrl);
    res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=600');
    return res.json(result);
  } catch (error) {
    console.error('[ICEDRIVE] Preview resolution failed:', {
      url: shareUrl,
      message: error?.message || String(error)
    });
    return res.status(502).json({
      success: false,
      error: error?.message || 'Unable to resolve the Icedrive preview resource.'
    });
  }
});

// Receives sanitized browser-side Cloudinary failures so they are visible in Render logs.
// Never send secrets, tokens, the upload preset, or full Cloudinary URLs here.
// ============================================================
// FULL DOCUMENT CLOUD PROXY
// ============================================================

let MegaFile = null;
try {
  ({ File: MegaFile } = require('megajs'));
  console.info('[CLOUD] MEGAJS loaded');
} catch (error) {
  console.warn('[CLOUD] MEGAJS is unavailable. MEGA links will return a clear error:', error?.message || error);
}

const getCloudProvider = (value) => {
  try {
    const host = new URL(String(value || '').trim()).hostname
      .replace(/^www\./, '')
      .toLowerCase();

    if (host === 'firebasestorage.googleapis.com') return 'firebase-storage';
    if (host === 'icedrive.net' || host === 'icedrive.io') return 'icedrive';
    if (host === 'mega.nz' || host === 'mega.io' || host === 'mega.co.nz') return 'mega';
    if (
      host === 'drive.google.com' ||
      host === 'docs.google.com' ||
      host === 'drive.usercontent.google.com' ||
      host === 'docs.googleusercontent.com'
    ) return 'google-drive';
    if (host === 'dropbox.com' || host === 'dl.dropboxusercontent.com') return 'dropbox';
    if (host === '1drv.ms' || host === 'onedrive.live.com' || host.endsWith('.sharepoint.com')) return 'onedrive';
    if (host === 'app.box.com' || host === 'pcloud.com') return 'direct-cloud';
    return '';
  } catch {
    return '';
  }
};

const getSafeFilename = (value, fallback = 'document') => {
  const filename = String(value || '').trim()
    .replace(/[\\/:*?"<>|]+/g, '_')
    .replace(/[\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .slice(0, 180);

  return filename || fallback;
};

const mimeTypeFromFilename = (filename) => {
  const ext = String(filename || '').toLowerCase().split('.').pop();
  const types = {
    pdf: 'application/pdf',
    txt: 'text/plain',
    csv: 'text/csv',
    html: 'text/html',
    htm: 'text/html',
    json: 'application/json',
    xml: 'application/xml',
    doc: 'application/msword',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    ppt: 'application/vnd.ms-powerpoint',
    pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    xls: 'application/vnd.ms-excel',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    odt: 'application/vnd.oasis.opendocument.text',
    ods: 'application/vnd.oasis.opendocument.spreadsheet',
    odp: 'application/vnd.oasis.opendocument.presentation',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    png: 'image/png',
    gif: 'image/gif',
    webp: 'image/webp',
    svg: 'image/svg+xml',
    mp4: 'video/mp4',
    webm: 'video/webm',
    ogg: 'video/ogg',
    mov: 'video/quicktime',
    mp3: 'audio/mpeg',
    wav: 'audio/wav',
    zip: 'application/zip'
  };

  return types[ext] || 'application/octet-stream';
};

// HTTP headers only allow ASCII, so titles with dashes, curly quotes or emoji
// need an ASCII fallback plus an encoded UTF-8 name.
const buildContentDisposition = (type, filename) => {
  const clean = Buffer.from(String(filename)).toString('utf8');
  const ascii = clean.replace(/[^\x20-\x7E]|["\\]/g, '_');
  const encoded = encodeURIComponent(clean)
    .replace(/['()*]/g, (char) => '%' + char.charCodeAt(0).toString(16).toUpperCase());
  return type + '; filename="' + ascii + '"; filename*=UTF-8\'\'' + encoded;
};

const getSetCookieHeader = (response) => {
  try {
    if (typeof response.headers.getSetCookie === 'function') {
      return response.headers.getSetCookie().map((item) => item.split(';')[0]).join('; ');
    }
  } catch {
    // Fall through to the single-header implementation below.
  }

  const value = response.headers.get('set-cookie');
  if (!value) return '';

  return value
    .split(/,(?=[^;,]+=)/)
    .map((item) => item.split(';')[0].trim())
    .filter(Boolean)
    .join('; ');
};

const getFilenameFromDisposition = (value) => {
  if (!value) return '';

  const utf8 = String(value).match(/filename\*=UTF-8''([^;]+)/i);
  if (utf8?.[1]) {
    try {
      return decodeURIComponent(utf8[1]);
    } catch {
      return utf8[1];
    }
  }

  const quoted = String(value).match(/filename="([^"]+)"/i);
  if (quoted?.[1]) return quoted[1];

  const plain = String(value).match(/filename=([^;]+)/i);
  return plain?.[1]?.trim() || '';
};

const parseGoogleDriveSource = (sourceUrl) => {
  const parsed = new URL(sourceUrl);
  const pathname = parsed.pathname;
  let fileId = '';
  let workspaceType = '';

  const patterns = [
    [/\/file\/d\/([^/]+)/, 'blob'],
    [/\/document\/d\/([^/]+)/, 'document'],
    [/\/spreadsheets\/d\/([^/]+)/, 'spreadsheet'],
    [/\/presentation\/d\/([^/]+)/, 'presentation']
  ];

  for (const [pattern, type] of patterns) {
    const match = pathname.match(pattern);
    if (match?.[1]) {
      fileId = decodeURIComponent(match[1]);
      workspaceType = type;
      break;
    }
  }

  if (!fileId && parsed.searchParams.get('id')) {
    fileId = parsed.searchParams.get('id');
    workspaceType = 'blob';
  }

  if (!fileId) {
    throw new Error('Google Drive link does not contain a supported file ID');
  }

  const resourceKey =
    parsed.searchParams.get('resourcekey') ||
    parsed.searchParams.get('resourceKey') ||
    '';

  return { fileId, workspaceType, resourceKey };
};

const buildGoogleDriveDownloadUrl = (sourceUrl) => {
  const parsed = parseGoogleDriveSource(sourceUrl);
  const key = parsed.resourceKey
    ? '&resourcekey=' + encodeURIComponent(parsed.resourceKey)
    : '';

  if (parsed.workspaceType === 'document') {
    return 'https://docs.google.com/document/d/' + encodeURIComponent(parsed.fileId) + '/export?format=pdf';
  }

  if (parsed.workspaceType === 'spreadsheet') {
    return 'https://docs.google.com/spreadsheets/d/' + encodeURIComponent(parsed.fileId) + '/export?format=xlsx';
  }

  if (parsed.workspaceType === 'presentation') {
    return 'https://docs.google.com/presentation/d/' + encodeURIComponent(parsed.fileId) + '/export/pptx';
  }

  return 'https://drive.usercontent.google.com/download?id=' +
    encodeURIComponent(parsed.fileId) +
    '&export=download&confirm=t' +
    key;
};

const extractGoogleDriveConfirmation = (html) => {
  const patterns = [
    /[?&]confirm=([0-9A-Za-z_-]+)/i,
    /name=["']confirm["'][^>]*value=["']([^"']+)["']/i,
    /confirm=([0-9A-Za-z_-]+)[^"'\s<]*/i
  ];

  for (const pattern of patterns) {
    const match = String(html || '').match(pattern);
    if (match?.[1]) return match[1];
  }

  return '';
};

const appendGoogleConfirmation = (url, token) => {
  const parsed = new URL(url);
  parsed.searchParams.set('confirm', token);
  return parsed.toString();
};

const fetchGoogleDriveDocument = async (sourceUrl, rangeHeader = '') => {
  const parsed = parseGoogleDriveSource(sourceUrl);
  const targetUrl = buildGoogleDriveDownloadUrl(sourceUrl);

  const requestHeaders = {
    'User-Agent': 'MediDocs/1.0 full-document-proxy',
    'Accept': '*/*'
  };

  if (rangeHeader) requestHeaders.Range = rangeHeader;

  let response = await fetch(targetUrl, {
    headers: requestHeaders,
    redirect: 'follow'
  });

  const responseContentType = String(response.headers.get('content-type') || '').toLowerCase();
  if (responseContentType.includes('text/html')) {
    const html = await response.text();
    const confirmToken = extractGoogleDriveConfirmation(html);

    if (confirmToken) {
      const cookie = getSetCookieHeader(response);
      const confirmedUrl = appendGoogleConfirmation(targetUrl, confirmToken);
      const confirmedHeaders = { ...requestHeaders };
      if (cookie) confirmedHeaders.Cookie = cookie;

      response = await fetch(confirmedUrl, {
        headers: confirmedHeaders,
        redirect: 'follow'
      });
    } else if (parsed.workspaceType === 'document' || parsed.workspaceType === 'spreadsheet' || parsed.workspaceType === 'presentation') {
      throw new Error('Google Workspace export was returned as HTML instead of document bytes');
    } else {
      throw new Error('Google Drive returned an access page instead of the file. Check that the file is shared publicly and downloadable.');
    }
  }

  if (!response.ok) {
    throw new Error('Google Drive returned HTTP ' + response.status);
  }

  return response;
};

const buildDropboxSourceUrl = (sourceUrl) => {
  const parsed = new URL(sourceUrl);
  const host = parsed.hostname.replace(/^www\./, '').toLowerCase();

  if (host === 'dropbox.com') {
    parsed.searchParams.set('dl', '1');
  }

  return parsed.toString();
};

const buildOneDriveSourceUrl = (sourceUrl) => {
  const parsed = new URL(sourceUrl);
  parsed.searchParams.set('download', '1');
  return parsed.toString();
};

const streamWebResponseToExpress = async (response, res, options = {}) => {
  const { filename, download = false, fallbackMime = '' } = options;
  const { Readable } = require('stream');

  res.status(response.status === 206 ? 206 : 200);

  const contentType = response.headers.get('content-type') || fallbackMime || 'application/octet-stream';
  const contentLength = response.headers.get('content-length');
  const contentRange = response.headers.get('content-range');
  const acceptRanges = response.headers.get('accept-ranges');

  res.setHeader('Content-Type', contentType);
  if (contentLength) res.setHeader('Content-Length', contentLength);
  if (contentRange) res.setHeader('Content-Range', contentRange);
  res.setHeader('Accept-Ranges', acceptRanges || 'bytes');

  const upstreamDisposition = response.headers.get('content-disposition');
  const upstreamFilename = getFilenameFromDisposition(upstreamDisposition);
  const finalFilename = getSafeFilename(filename || upstreamFilename || 'document', 'document');

  res.setHeader('Content-Disposition', buildContentDisposition(download ? 'attachment' : 'inline', finalFilename));
  res.setHeader('Cache-Control', 'private, no-store');

  if (!response.body) return res.end();
  Readable.fromWeb(response.body).pipe(res);
};

const streamMegaDocument = async (sourceUrl, res, options = {}) => {
  if (!MegaFile) {
    throw new Error('MEGA support is not available on the server yet. The MEGAJS dependency is missing.');
  }

  const { filename: filenameHint, download = false, rangeHeader = '' } = options;
  const mainFile = MegaFile.fromURL(sourceUrl);
  mainFile.api.userAgent = 'MediDocs/1.0 full-document-proxy';

  let selectedFile = await mainFile.loadAttributes();
  if (!selectedFile) selectedFile = mainFile;

  if (selectedFile.children) {
    throw new Error('The supplied MEGA link points to a folder. Use a shared link to the individual file.');
  }

  const finalFilename = getSafeFilename(selectedFile.name || filenameHint || 'document', getSafeFilename(filenameHint || 'document'));
  const totalSize = Number(selectedFile.size) || 0;
  const fallbackMime = mimeTypeFromFilename(finalFilename);

  let downloadOptions = { maxConnections: 4 };
  let status = 200;
  let contentLength = totalSize;
  let contentRange = '';

  const rangeMatch = String(rangeHeader || '').match(/^bytes=(\d*)-(\d*)$/i);
  if (rangeMatch && totalSize > 0) {
    const requestedStart = rangeMatch[1]
      ? Number(rangeMatch[1])
      : Math.max(0, totalSize - Number(rangeMatch[2] || 0));
    const requestedEnd = rangeMatch[2]
      ? Number(rangeMatch[2])
      : totalSize - 1;

    const start = Math.max(0, Math.min(requestedStart, totalSize - 1));
    const end = Math.max(start, Math.min(requestedEnd, totalSize - 1));

    downloadOptions = { ...downloadOptions, start, end };
    status = 206;
    contentLength = end - start + 1;
    contentRange = 'bytes ' + start + '-' + end + '/' + totalSize;
  }

  const stream = selectedFile.download(downloadOptions);
  stream.on('error', (error) => {
    console.error('[MEGA] Full-file stream failed:', error?.message || error);
    if (!res.headersSent) {
      res.status(502).json({
        success: false,
        error: 'MEGA could not provide the full document.'
      });
    } else {
      res.destroy(error);
    }
  });

  res.status(status);
  res.setHeader('Content-Type', fallbackMime);
  res.setHeader('Accept-Ranges', 'bytes');
  if (contentLength) res.setHeader('Content-Length', String(contentLength));
  if (contentRange) res.setHeader('Content-Range', contentRange);
  res.setHeader('Content-Disposition', buildContentDisposition(download ? 'attachment' : 'inline', finalFilename));
  res.setHeader('Cache-Control', 'private, no-store');

  stream.pipe(res);
};

const OFFICE_EXTENSIONS = ['doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx'];
const SHARE_LINK_LIFETIME_MS = 10 * 60 * 1000;
// A new key on each restart is fine: links only need to last a few minutes.
const SHARE_LINK_KEY = crypto.randomBytes(32);

const signShareValue = (value) =>
  crypto.createHmac('sha256', SHARE_LINK_KEY).update(value).digest('base64url');

const createShareToken = (documentPath) => {
  const payload = Buffer.from(JSON.stringify({
    path: documentPath,
    expires: Date.now() + SHARE_LINK_LIFETIME_MS
  })).toString('base64url');
  return payload + '.' + signShareValue(payload);
};

const readShareToken = (token) => {
  const [payload, signature] = String(token || '').split('.');
  if (!payload || !signature) return '';
  const expected = Buffer.from(signShareValue(payload));
  const received = Buffer.from(signature);
  if (expected.length !== received.length || !crypto.timingSafeEqual(expected, received)) return '';
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return data.expires > Date.now() ? data.path : '';
  } catch {
    return '';
  }
};

app.get('/api/document/content', async (req, res) => {
  if (!adminAuth || !adminDb) {
    return res.status(503).json({ success: false, error: 'Document access service is not configured' });
  }

  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!token) return res.status(401).json({ success: false, error: 'Sign in to open this document.' });

  let decodedToken;
  try {
    decodedToken = await adminAuth.verifyIdToken(token);
  } catch {
    return res.status(401).json({ success: false, error: 'Your session has expired. Sign in again.' });
  }

  if (decodedToken.firebase?.sign_in_provider === 'anonymous') {
    return res.status(403).json({ success: false, error: 'A registered account is required to open documents.' });
  }

  const documentPath = String(req.query.documentPath || '').trim();
  const pathParts = documentPath.split('/');
  const validDocumentPath =
    pathParts.length === 8 &&
    pathParts[0] === 'RESOURCES_STUDYPEDIA' &&
    pathParts[2] === 'semesters' &&
    pathParts[4] === 'courseunits' &&
    pathParts[6] === 'documents' &&
    pathParts.every((part) => part && part !== '.' && part !== '..');

  if (!validDocumentPath) {
    return res.status(400).json({ success: false, error: 'A valid MediDocs document reference is required.' });
  }

  const isAdmin = isConfiguredAdmin(decodedToken.email || '');
  try {
    const documentRef = adminDb.doc(documentPath);
    const userRef = adminDb.collection('users').doc(decodedToken.uid);
    const accessId = require('crypto').createHash('sha256').update(documentPath).digest('hex');
    const accessRef = userRef.collection('freeDocumentViews').doc(accessId);

    // Turso is the active resource catalogue for migrated documents. Keep the
    // Firestore lookup first, but fall back to the same canonical Turso path when
    // a migrated document no longer has a Firestore document.
    let d1DocumentData = null;
    if (process.env.TURSO_DATABASE_URL && process.env.TURSO_AUTH_TOKEN) {
      try {
        const d1Result = await d1Client.getDocument(documentPath);
        d1DocumentData = d1Result?.document?.data || null;
      } catch (d1Error) {
        console.warn('[DOCUMENT] Turso metadata fallback failed:', d1Error?.message || d1Error);
      }
    }

    // Managed documents already registered in Turso do not need a duplicate
    // Firestore document read. Configured administrators also do not need a
    // Firestore profile/free-view transaction, so Turso-backed admin delivery
    // remains available during Firestore quota exhaustion.
    const accessResult = isAdmin && d1DocumentData
      ? { documentData: d1DocumentData }
      : await adminDb.runTransaction(async (transaction) => {
      const [documentSnapshot, userSnapshot, accessSnapshot] = await Promise.all([
        d1DocumentData ? Promise.resolve(null) : transaction.get(documentRef),
        isAdmin ? Promise.resolve(null) : transaction.get(userRef),
        isAdmin ? Promise.resolve(null) : transaction.get(accessRef)
      ]);

      const documentData = d1DocumentData || (documentSnapshot?.exists ? (documentSnapshot.data() || {}) : null);
      if (!documentData) return { errorStatus: 404, error: 'This document is no longer available.' };
      if (String(documentData.status || '').toLowerCase() === 'deleted') {
        return { errorStatus: 404, error: 'This document is no longer available.' };
      }
      if (isAdmin) return { documentData };

      if (!userSnapshot?.exists) {
        return { errorStatus: 403, error: 'Your MediDocs account profile could not be verified.' };
      }
      const profile = userSnapshot.data() || {};
      if (profile.banned === true) {
        return { errorStatus: 403, error: 'This account is not permitted to access documents.' };
      }

      const expiry = toDate(profile.subscriptionExpiry);
      const hasActiveSubscription =
        profile.subscriptionApproved === true &&
        profile.subscriptionStatus === 'active' &&
        (!profile.subscriptionExpiry || (expiry && expiry.getTime() > Date.now()));
      const isPremiumDocument = String(documentData.status || 'free').toLowerCase() === 'premium';

      if (isPremiumDocument && !hasActiveSubscription) {
        return { errorStatus: 403, error: 'An active subscription is required for this premium document.' };
      }

      // Enforce the same three-distinct-document free allowance on the server.
      // The transaction makes concurrent requests for different documents safe.
      if (!hasActiveSubscription && !accessSnapshot.exists) {
        const freeDocumentViewCount = Math.max(0, Number(profile.freeDocumentViewCount) || 0);
        if (freeDocumentViewCount >= 3) {
          return { errorStatus: 429, error: 'Your three free document views have been used. An active subscription is required to continue.' };
        }
        const timestamp = global.FirestoreFieldValue.serverTimestamp();
        transaction.create(accessRef, {
          documentPath,
          viewedAt: timestamp
        });
        transaction.update(userRef, {
          freeDocumentViewCount: freeDocumentViewCount + 1,
          freeDocumentLastViewedAt: timestamp
        });
      }

      return { documentData };
    });

    if (accessResult.errorStatus) {
      return res.status(accessResult.errorStatus).json({
        success: false,
        error: accessResult.error,
        limitReached: accessResult.errorStatus === 429
      });
    }

    if (req.query.link === '1') {
      const extension = String(req.query.ext || '').toLowerCase();
      if (!OFFICE_EXTENSIONS.includes(extension)) {
        return res.status(400).json({ success: false, error: 'Unsupported document type.' });
      }
      const filename = getSafeFilename(accessResult.documentData.fileName || accessResult.documentData.filename || accessResult.documentData.name || accessResult.documentData.title || ('document.' + extension));
      if (process.env.MEDIDOCS_STORAGE_GATEWAY_URL && process.env.MEDIDOCS_STORAGE_SECRET) {
        return res.json({ success: true, url: createStorageDeliveryUrl(documentPath, { filename, download: false, expiresInSeconds: 1800 }) });
      }
      return res.json({
        success: true,
        url: '/api/document/shared/' + createShareToken(documentPath) + '/document.' + extension
      });
    }

    return await sendDocument(accessResult.documentData, req, res);
  } catch (error) {
    console.error('[DOCUMENT] Authenticated cloud document request failed:', {
      documentPath,
      error: error?.message || String(error),
      authDiagnostic: error?.authDiagnostic || undefined
    });
    return res.status(error?.statusCode || 502).json({
      success: false,
      error: error?.message || 'Unable to retrieve the document from its cloud provider.'
    });
  }
});

const parseFirebaseStorageSource = (value) => {
  try {
    const parsed = new URL(String(value || '').trim());
    if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== 'firebasestorage.googleapis.com') return null;
    const match = parsed.pathname.match(/^\/v0\/b\/([^/]+)\/o\/(.+)$/);
    if (!match) return null;
    const bucket = decodeURIComponent(match[1]);
    const objectPath = decodeURIComponent(match[2]);
    if (!bucket || !objectPath || objectPath.split('/').some((part) => !part || part === '.' || part === '..')) return null;
    return { bucket, objectPath };
  } catch {
    return null;
  }
};

const streamFirebaseStorageDocument = async (sourceUrl, res, options) => {
  if (!adminStorage) throw new Error('Authenticated Firebase Storage delivery is not configured');
  const reference = parseFirebaseStorageSource(sourceUrl);
  if (!reference) throw new Error('Invalid Firebase Storage object reference');
  const file = adminStorage.bucket(reference.bucket).file(reference.objectPath);
  const [metadata] = await file.getMetadata();
  const total = Number(metadata.size);
  if (!Number.isSafeInteger(total) || total < 0) throw new Error('Firebase Storage returned invalid file metadata');

  let start = 0, end = Math.max(0, total - 1), status = 200;
  if (options.rangeHeader) {
    const match = options.rangeHeader.match(/^bytes=(\d*)-(\d*)$/);
    if (!match || (!match[1] && !match[2])) {
      res.setHeader('Content-Range', 'bytes */' + total);
      return res.status(416).end();
    }
    if (!match[1]) {
      const suffix = Number(match[2]);
      start = Math.max(0, total - suffix);
    } else {
      start = Number(match[1]);
      if (match[2]) end = Math.min(end, Number(match[2]));
    }
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= total) {
      res.setHeader('Content-Range', 'bytes */' + total);
      return res.status(416).end();
    }
    status = 206;
  }

  const filename = options.filename;
  res.status(status);
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Type', metadata.contentType || mimeTypeFromFilename(filename));
  res.setHeader('Content-Length', String(total === 0 ? 0 : end - start + 1));
  res.setHeader('Content-Disposition', buildContentDisposition(options.download ? 'attachment' : 'inline', filename));
  res.setHeader('Cache-Control', 'private, no-store');
  if (status === 206) res.setHeader('Content-Range', 'bytes ' + start + '-' + end + '/' + total);
  const stream = total === 0 ? file.createReadStream() : file.createReadStream({ start, end });
  stream.on('error', (error) => {
    console.error('[DOCUMENT] Firebase Storage stream failed:', error?.message || error);
    if (!res.headersSent) res.status(502).end();
    else res.destroy(error);
  });
  return stream.pipe(res);
};

const createStorageDeliveryUrl = (documentPath, options = {}) => {
    const gateway = String(process.env.MEDIDOCS_STORAGE_GATEWAY_URL || '').trim().replace(/\/+$/, '');
  const secret = String(process.env.MEDIDOCS_STORAGE_SECRET || '').trim();
  if (!gateway || !secret) throw new Error('Private MediDocs CDN delivery is not configured on this server.');
  const payload = Buffer.from(JSON.stringify({
    documentPath,
    exp: Math.floor(Date.now() / 1000) + Math.max(60, Math.min(1800, Number(options.expiresInSeconds) || 180)),
    download: options.download === true,
    filename: getSafeFilename(options.filename || 'document')
  })).toString('base64url');
  const signature = require('crypto').createHmac('sha256', secret).update(payload).digest('base64url');
  return gateway + '/v2/document?token=' + encodeURIComponent(payload + '.' + signature);
};

const streamMediDocsStorageDocument = async (documentPath, res, options = {}) => {
    const gateway = String(process.env.MEDIDOCS_STORAGE_GATEWAY_URL || '').trim().replace(/\/+$/, '');
  const secret = String(process.env.MEDIDOCS_STORAGE_SECRET || '').trim();
  if (!gateway || !secret) throw new Error('Private MediDocs storage delivery is not configured on this server.');

  const target = new URL(gateway + '/v2/document');
  target.searchParams.set('documentPath', documentPath);
  const rangeHeader = String(options.rangeHeader || '');
  const response = await fetch(target, {
    method: 'GET',
    headers: {
      Authorization: 'Bearer ' + secret,
      Accept: '*/*',
      ...(rangeHeader ? { Range: rangeHeader } : {})
    },
    redirect: 'error',
    signal: AbortSignal.timeout(120000)
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    const error = new Error(String(payload.error || 'Private storage gateway returned HTTP ' + response.status).slice(0, 300));
    error.statusCode = response.status;
    error.authDiagnostic = payload.authDiagnostic && typeof payload.authDiagnostic === "object" ? payload.authDiagnostic : null;
    throw error;
  }
  return await streamWebResponseToExpress(response, res, {
    filename: options.filename || 'document',
    download: options.download === true,
    fallbackMime: mimeTypeFromFilename(options.filename || 'document')
  });
};

const sendDocument = async (documentData, req, res) => {
    const documentPath = String(req.query.documentPath || '').trim();
    if (documentPath && process.env.MEDIDOCS_STORAGE_GATEWAY_URL && process.env.MEDIDOCS_STORAGE_SECRET) {
      const filename = getSafeFilename(documentData.fileName || documentData.filename || documentData.name || documentData.title || 'document');
      res.setHeader('Cache-Control', 'private, no-store');
      try {
        return await streamMediDocsStorageDocument(documentPath, res, {
          filename,
          download: String(req.query.download || '') === '1',
          rangeHeader: String(req.headers.range || '')
        });
      } catch (error) {
        if (error?.statusCode !== 404) throw error;
      }
    }
    const sourceCandidates = [
      documentData.fileUrl, documentData.fileURL, documentData.file_url,
      documentData.downloadUrl, documentData.downloadURL, documentData.download_url,
      documentData.downloadLink, documentData.download_link,
      documentData.documentUrl, documentData.documentURL, documentData.document_url,
      documentData.documentLink, documentData.document_link,
      documentData.sourceUrl, documentData.sourceURL, documentData.source_url,
      documentData.storageUrl, documentData.storageURL, documentData.storage_url,
      documentData.icedriveUrl, documentData.cloudinaryUrl,
      documentData.url, documentData.link,
      documentData.file && typeof documentData.file === 'object' ? documentData.file.url : null,
      documentData.file && typeof documentData.file === 'object' ? documentData.file.downloadUrl : null,
      typeof documentData.file === 'string' ? documentData.file : null,
      documentData.filePath, documentData.filepath
    ];
    const sourceUrl = sourceCandidates.find((candidate) => {
      if (typeof candidate !== 'string' || !candidate.trim()) return false;
      try {
        const parsed = new URL(candidate.trim());
        return parsed.protocol === 'https:';
      } catch {
        return false;
      }
    })?.trim() || '';
    const provider = getCloudProvider(sourceUrl);

    if (!sourceUrl || !provider) {
      return res.status(400).json({ success: false, error: 'This document does not have a supported secure cloud-file link.' });
    }

    const filenameHint = getSafeFilename(
      documentData.fileName || documentData.filename || documentData.name || documentData.title || '',
      'document'
    );
    const download = String(req.query.download || '') === '1';

    res.setHeader('Cache-Control', 'private, no-store');
    const rangeHeader = String(req.headers.range || '');

    if (provider === 'firebase-storage') {
      return streamFirebaseStorageDocument(sourceUrl, res, {
        filename: filenameHint,
        download,
        rangeHeader
      });
    }

    if (provider === 'icedrive') {
      const resolved = await fetchIcedrivePreview(sourceUrl);
      if (!resolved?.direct || !resolved?.previewUrl) {
        throw new Error('Icedrive did not provide the full document file.');
      }

      const response = await fetch(resolved.previewUrl, {
        headers: {
          'User-Agent': 'MediDocs/1.0 full-document-proxy',
          'Accept': '*/*',
          ...(rangeHeader ? { Range: rangeHeader } : {})
        },
        redirect: 'follow'
      });

      if (!response.ok) throw new Error('Icedrive file returned HTTP ' + response.status);
      const icedriveFilename = getSafeFilename(
        resolved.fileName || filenameHint,
        filenameHint
      );
      const extension = String(resolved.extension || '').replace(/^\./, '').toLowerCase();
      const filenameWithExtension = extension && !/\.[a-z0-9]{2,8}$/i.test(icedriveFilename)
        ? icedriveFilename + '.' + extension
        : icedriveFilename;
      return await streamWebResponseToExpress(response, res, {
        filename: filenameWithExtension,
        download,
        fallbackMime: mimeTypeFromFilename(filenameWithExtension)
      });
    }

    if (provider === 'mega') {
      return await streamMegaDocument(sourceUrl, res, {
        filename: filenameHint,
        download,
        rangeHeader
      });
    }

    if (provider === 'google-drive') {
      const response = await fetchGoogleDriveDocument(sourceUrl, rangeHeader);
      const upstreamFilename = getFilenameFromDisposition(response.headers.get('content-disposition'));
      // Keep the readable title, but carry over the real file type from Drive.
      const upstreamExtension = path.extname(upstreamFilename);
      let driveFilename = filenameHint !== 'document' ? filenameHint : upstreamFilename;
      if (upstreamExtension && !driveFilename.toLowerCase().endsWith(upstreamExtension.toLowerCase())) {
        driveFilename += upstreamExtension;
      }
      return await streamWebResponseToExpress(response, res, {
        filename: driveFilename,
        download,
        fallbackMime: mimeTypeFromFilename(filenameHint)
      });
    }

    if (provider === 'dropbox') {
      const response = await fetch(buildDropboxSourceUrl(sourceUrl), {
        headers: {
          'User-Agent': 'MediDocs/1.0 full-document-proxy',
          'Accept': '*/*',
          ...(rangeHeader ? { Range: rangeHeader } : {})
        },
        redirect: 'follow'
      });
      if (!response.ok) throw new Error('Dropbox returned HTTP ' + response.status);
      if (String(response.headers.get('content-type') || '').toLowerCase().includes('text/html')) {
        throw new Error('Dropbox returned its share page instead of the file. Use a public share that permits downloading.');
      }
      return await streamWebResponseToExpress(response, res, {
        filename: filenameHint,
        download,
        fallbackMime: mimeTypeFromFilename(filenameHint)
      });
    }

    if (provider === 'onedrive') {
      const response = await fetch(buildOneDriveSourceUrl(sourceUrl), {
        headers: {
          'User-Agent': 'MediDocs/1.0 full-document-proxy',
          'Accept': '*/*',
          ...(rangeHeader ? { Range: rangeHeader } : {})
        },
        redirect: 'follow'
      });
      if (!response.ok) throw new Error('OneDrive returned HTTP ' + response.status);
      if (String(response.headers.get('content-type') || '').toLowerCase().includes('text/html')) {
        throw new Error('OneDrive returned its share page instead of the file. Use a public share that permits downloading.');
      }
      return await streamWebResponseToExpress(response, res, {
        filename: filenameHint,
        download,
        fallbackMime: mimeTypeFromFilename(filenameHint)
      });
    }

    const response = await fetch(sourceUrl, {
      headers: {
        'User-Agent': 'MediDocs/1.0 full-document-proxy',
        'Accept': '*/*',
        ...(rangeHeader ? { Range: rangeHeader } : {})
      },
      redirect: 'follow'
    });
    if (!response.ok) throw new Error('Cloud file returned HTTP ' + response.status);
    if (String(response.headers.get('content-type') || '').toLowerCase().includes('text/html')) {
      throw new Error('This cloud URL returned a web page instead of the document file.');
    }
    return await streamWebResponseToExpress(response, res, {
      filename: filenameHint,
      download,
      fallbackMime: mimeTypeFromFilename(filenameHint)
    });
};

// Temporary public link for Microsoft's Office viewer, which cannot send the
// student's sign-in token. It is only issued after the access checks above.
app.get('/api/document/shared/:token/:name', async (req, res) => {
  const documentPath = readShareToken(req.params.token);
  if (!adminDb || !documentPath) {
    return res.status(403).json({ success: false, error: 'This document link has expired.' });
  }
  try {
    const snapshot = await adminDb.doc(documentPath).get();
    const documentData = snapshot.exists ? snapshot.data() || {} : null;
    if (!documentData || String(documentData.status || '').toLowerCase() === 'deleted') {
      return res.status(404).json({ success: false, error: 'This document is no longer available.' });
    }
    req.query.documentPath = documentPath;
    return await sendDocument(documentData, req, res);
  } catch (error) {
    console.error('[DOCUMENT] Shared link request failed:', error?.message || error);
    return res.status(502).json({ success: false, error: 'Unable to retrieve the document.' });
  }
});
app.post('/api/debug/cloudinary', debugLimiter, (req, res) => {
  const {
    stage,
    cloudNameConfigured,
    uploadPresetConfigured,
    fileType,
    fileSize,
    httpStatus,
    errorCode,
    errorMessage,
    browser
  } = req.body || {};

  console.error('[CLOUDINARY DEBUG] Profile photo upload event');
  console.error('[CLOUDINARY DEBUG] Stage:', String(stage || 'unknown').slice(0, 80));
  console.error('[CLOUDINARY DEBUG] Cloud name configured:', Boolean(cloudNameConfigured));
  console.error('[CLOUDINARY DEBUG] Upload preset configured:', Boolean(uploadPresetConfigured));
  console.error('[CLOUDINARY DEBUG] File type:', String(fileType || 'unknown').slice(0, 80));
  console.error('[CLOUDINARY DEBUG] File size:', Number(fileSize) || 0, 'bytes');
  console.error('[CLOUDINARY DEBUG] Cloudinary HTTP status:', Number(httpStatus) || 0);
  console.error('[CLOUDINARY DEBUG] Error code:', String(errorCode || 'none').slice(0, 120));
  console.error('[CLOUDINARY DEBUG] Error message:', String(errorMessage || 'none').slice(0, 500));
  console.error('[CLOUDINARY DEBUG] Browser:', String(browser || 'unknown').slice(0, 200));
  console.error('[CLOUDINARY DEBUG] Timestamp:', new Date().toISOString());

  res.status(204).end();
});

const toDate = (value) => {
  if (!value) return null;
  if (typeof value.toDate === 'function') return value.toDate();
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

const resourceIndexCache = { data: null, cachedAt: 0 };
const RESOURCE_INDEX_CACHE_MS = 6 * 60 * 60 * 1000; // Reuse the catalogue index for six hours to reduce repeated full collection-group scans.
const RESOURCE_INDEX_FAILURE_BACKOFF_MS = 5 * 60 * 1000;

const sanitizePublicResourceIndex = (index) => ({
  ...index,
  data: (Array.isArray(index?.data) ? index.data : []).map((record) =>
    sanitizeResourceDocument({
      id: record?.id,
      path: record?.fullPath || record?.path || '',
      data: record
    })
  )
});
let resourceIndexFailureAt = 0;
let resourceIndexFailureError = null;
// Prevent several users hitting the first-load cache miss from launching
// identical Firestore hierarchy scans at the same time.
let resourceIndexRefreshPromise = null;
let resourceCountCache = { value: null, cachedAt: 0 };
const RESOURCE_COUNT_CACHE_MS = 6 * 60 * 60 * 1000;


// Reuse the existing six-hour resource index for public SEO metadata. This
// deliberately does not perform a second Firestore traversal or read document
// contents into the HTML; only course and unit names are used on public pages.
async function getSeoResourceIndex() {
  if (resourceIndexCache.data && Date.now() - resourceIndexCache.cachedAt < RESOURCE_INDEX_CACHE_MS) {
    return resourceIndexCache.data;
  }
  if (resourceIndexFailureAt && Date.now() - resourceIndexFailureAt < RESOURCE_INDEX_FAILURE_BACKOFF_MS) {
    return resourceIndexCache.data || null;
  }
  if (!resourceIndexRefreshPromise) {
    resourceIndexRefreshPromise = buildResourceIndex()
      .then((result) => {
        resourceIndexCache.data = result;
        resourceIndexCache.cachedAt = Date.now();
        return result;
      })
      .finally(() => { resourceIndexRefreshPromise = null; });
  }
  try {
    return await resourceIndexRefreshPromise;
  } catch (error) {
    console.error('[SEO] Could not refresh cached course catalogue:', error?.message || error);
    return resourceIndexCache.data || null;
  }
}

const seoSlug = (value) => String(value || '')
  .normalize('NFKD')
  .replace(/[\u0300-\u036f]/g, '')
  .toLowerCase()
  .replace(/[^a-z0-9]+/g, '-')
  .replace(/^-+|-+$/g, '')
  .slice(0, 70) || 'item';

async function getPublicSeoCatalogue() {
  const index = await getSeoResourceIndex();
  if (!index || !Array.isArray(index.courses) || !Array.isArray(index.units)) {
    return { courses: [], units: [], documents: [] };
  }

  const courses = index.courses
    .filter((course) => course && course.id && course.name)
    .map((course) => ({
      id: String(course.id),
      name: String(course.name),
      slug: seoSlug(course.name) + '-' + seoSlug(course.id),
      unitCount: 0,
      documentCount: 0
    }));
  const courseById = new Map(courses.map((course) => [course.id, course]));
  const units = [];
  const unitByKey = new Map();
  const seenUnits = new Set();

  for (const unit of index.units) {
    const course = courseById.get(String(unit.courseId || ''));
    const unitId = String(unit.id || '');
    const unitName = String(unit.name || '');
    const semesterId = String(unit.semesterId || '');
    if (!course || !unitId || !unitName || !semesterId) continue;
    const key = [course.id, semesterId, unitId].join('/');
    if (seenUnits.has(key)) continue;
    seenUnits.add(key);
    const entry = {
      id: unitId,
      name: unitName,
      semesterId,
      semesterName: String(unit.semesterName || semesterId),
      courseId: course.id,
      courseName: course.name,
      courseSlug: course.slug,
      slug: seoSlug(unitName) + '-' + seoSlug(unitId),
      documentCount: 0
    };
    units.push(entry);
    unitByKey.set(key, entry);
    course.unitCount += 1;
  }

  // Publish filename/title metadata only. Never copy document paths, storage
  // URLs, signed links, download URLs, or document bodies into SEO output.
  const documents = [];
  const seenDocuments = new Set();
  for (const record of (Array.isArray(index.data) ? index.data : [])) {
    if (!record || !record.id || !record.courseId || !record.semesterId || !record.unitId) continue;
    if (String(record.status || '').toLowerCase() === 'deleted') continue;
    const unit = unitByKey.get([
      String(record.courseId), String(record.semesterId), String(record.unitId)
    ].join('/'));
    if (!unit) continue;

    const rawName = [
      record.title, record.fileName, record.filename, record.originalFileName,
      record.originalName, record.name, record.documentName, record.documentTitle,
      record.displayName, record.file_name
    ].find((value) => typeof value === 'string' && value.trim() &&
      !/^to be updated soon$/i.test(value.trim()) && !/^https?:\/\//i.test(value.trim()));
    // Keep only the basename if legacy title fields accidentally contain a path.
    const fileName = path.basename(String(rawName || '').trim().replace(/\\/g, '/'))
      .replace(/\s+/g, ' ').slice(0, 240);
    if (!fileName) continue;

    const key = [unit.courseId, unit.semesterId, unit.id, String(record.id)].join('/');
    if (seenDocuments.has(key)) continue;
    seenDocuments.add(key);
    documents.push({
      id: String(record.id),
      name: fileName,
      slug: seoSlug(fileName) + '-' + seoSlug(record.id),
      courseId: unit.courseId,
      courseName: unit.courseName,
      courseSlug: unit.courseSlug,
      semesterId: unit.semesterId,
      semesterName: unit.semesterName,
      unitId: unit.id,
      unitName: unit.name,
      unitSlug: unit.slug
    });
    unit.documentCount += 1;
    const course = courseById.get(unit.courseId);
    if (course) course.documentCount += 1;
  }

  return { courses, units, documents };
}

const renderDynamicSeoPage = (page, base) => {
  const esc = (value) => String(value || '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[char]));
  const isUnit = page.type === 'unit';
  const isDocument = page.type === 'document';
  const isEmptyCourse = page.type === 'course' && !(page.relatedUnits || []).length;
  const title = isDocument
    ? page.name + ' | ' + page.unitName + ' | MediDocs Uganda'
    : isUnit
      ? page.name + ' | ' + page.courseName + ' | MediDocs Uganda'
      : page.name + ' Course Study Materials | MediDocs Uganda';
  const description = isDocument
    ? 'Study resource listing for ' + page.name + ' in ' + page.unitName + ', ' + page.courseName + ', on MediDocs Uganda.'
    : isUnit
      ? 'Explore ' + page.name + ' in ' + page.courseName + ', including course-unit revision, related health-sciences learning and study support on MediDocs Uganda.'
      : 'Explore the ' + page.name + ' programme on MediDocs Uganda, with course-organised health-sciences study support and course-unit revision.';
  const canonical = base + page.path;
  const schema = {
    '@context': 'https://schema.org',
    '@type': 'WebPage',
    name: title,
    description,
    url: canonical,
    inLanguage: 'en-UG',
    isPartOf: { '@type': 'WebSite', name: 'MediDocs Uganda', url: base + '/' },
    about: [{ '@type': 'Thing', name: page.name }, { '@type': 'Thing', name: page.courseName || page.name }, ...(page.unitName ? [{ '@type': 'Thing', name: page.unitName }] : [])]
  };
  const related = page.relatedUnits || [];
  const relatedLinks = related.map((unit) =>
    '<li><a href="/course-unit/' + esc(unit.courseSlug) + '/' + esc(unit.slug) + '">' +
    esc(unit.name) + '</a> · ' + esc(unit.semesterName) + ' · ' + unit.documentCount + ' listed documents</li>'
  ).join('');
  const relatedDocuments = page.relatedDocuments || [];
  const documentLinks = relatedDocuments.map((document) =>
    '<li><a href="/study-document/' + esc(document.courseSlug) + '/' + esc(document.unitSlug) + '/' + esc(document.slug) + '">' +
    esc(document.name) + '</a></li>'
  ).join('');
  const body = page.type === 'document'
    ? '<p><strong>Document filename:</strong> ' + esc(page.name) + '</p>' +
      '<p>This filename is listed in the MediDocs learning catalogue under ' + esc(page.unitName) + ', ' + esc(page.courseName) + '. This public page describes catalogue metadata only; access to the underlying study material remains subject to its availability and account permissions.</p>' +
      '<p><strong>Programme:</strong> <a href="/study-program/' + esc(page.courseSlug) + '">' + esc(page.courseName) + '</a></p>' +
      '<p><strong>Course unit:</strong> <a href="/course-unit/' + esc(page.courseSlug) + '/' + esc(page.unitSlug) + '">' + esc(page.unitName) + '</a></p>' +
      '<p><strong>Semester:</strong> ' + esc(page.semesterName) + '</p>'
    : isUnit
      ? '<p>This course unit forms part of the ' + esc(page.courseName) + ' programme in the MediDocs learning catalogue. Use this page to identify the unit and find related learning support. The materials available inside the platform may depend on publication status and account access.</p>' +
        '<h2>Study focus</h2><p>Use your institution’s course outline to organise revision, connect foundational biomedical concepts with applied learning, and check your understanding with practice questions where available.</p>' +
        '<p><strong>Programme:</strong> <a href="/study-program/' + esc(page.courseSlug) + '">' + esc(page.courseName) + '</a></p>' +
        '<p><strong>Semester:</strong> ' + esc(page.semesterName) + '</p>' +
        '<h2>Study documents in this course unit</h2>' + (documentLinks ? '<ul>' + documentLinks + '</ul>' : '<p>No named documents are currently listed for this course unit.</p>')
      : '<p>' + esc(page.name) + ' is listed in the MediDocs course catalogue for health-sciences learners. Browse its course-unit structure and use available study tools to support revision alongside your institution’s curriculum.</p>' +
        '<h2>Course-unit directory</h2>' + (relatedLinks ? '<ul>' + relatedLinks + '</ul>' : '<p>Course-unit details will appear here as they are available in the catalogue.</p>') +
        '<p>Course structure and resource availability may change as the catalogue is updated.</p>';
  return '<!doctype html><html lang="en-UG"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>' + esc(title) + '</title><meta name="description" content="' + esc(description) + '">' +
    (isDocument ? '' : '<meta name="google-adsense-account" content="ca-pub-9651439714273887"><script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-9651439714273887" crossorigin="anonymous"></script>') +
    '<meta name="robots" content="' + (isDocument || isEmptyCourse ? 'noindex,follow' : 'index,follow') + ',max-image-preview:large"><link rel="canonical" href="' + esc(canonical) + '">' +
    '<meta property="og:type" content="website"><meta property="og:site_name" content="MediDocs Uganda"><meta property="og:title" content="' + esc(title) + '">' +
    '<meta property="og:description" content="' + esc(description) + '"><meta property="og:url" content="' + esc(canonical) + '">' +
    '<script type="application/ld+json">' + JSON.stringify(schema).replace(/</g, '\\u003c') + '</script>' +
    '<style>body{font:16px/1.65 system-ui,-apple-system,Segoe UI,sans-serif;margin:0;color:#17212b;background:#f8fafc}header{background:#064e3b;color:white;padding:22px}header a{color:white}main{max-width:900px;margin:auto;padding:36px 22px}h1{line-height:1.2}li{margin:8px 0}a{color:#047857}.cta{display:inline-block;background:#047857;color:white;padding:11px 17px;border-radius:8px;text-decoration:none;margin:12px 0}</style>' +
    '</head><body><header><a href="/">MediDocs Uganda</a> · Health Sciences Learning</header><main><nav aria-label="Breadcrumb"><a href="/">Home</a> / <a href="/courses">Courses</a></nav>' +
    '<h1>' + esc(isDocument ? page.name : isUnit ? page.name : page.name + ' Programme') + '</h1>' + body +
    '<a class="cta" href="/courses">Browse courses and study tools</a><p><a href="/study-materials-uganda">Health sciences study materials in Uganda</a> · <a href="/contact">Contact MediDocs</a></p>' +
    '</main></body></html>';
};

async function buildResourceIndex() {
  if (!adminDb) throw new Error('Firebase Admin SDK is not initialized');

  // Read the document catalogue once. The previous implementation separately
  // scanned courses, semesters, units and documents, multiplying Firestore
  // reads on every cold start. Derive hierarchy metadata from document paths
  // and document fields, while retaining the small top-level course lookup.
  const [coursesSnapshot, documentsSnapshot] = await Promise.all([
    adminDb.collection('RESOURCES_STUDYPEDIA').get(),
    adminDb.collectionGroup('documents').get()
  ]);

  const courses = coursesSnapshot.docs.map((item) => ({
    id: item.id,
    name: item.data()?.name || item.data()?.title || item.id
  }));
  const courseNames = new Map(courses.map((item) => [item.id, item.name]));
  const semestersByKey = new Map();
  const unitsByKey = new Map();

  const toMillis = (value) => {
    if (!value) return 0;
    if (typeof value.toMillis === 'function') return value.toMillis();
    if (typeof value.toDate === 'function') return value.toDate().getTime();
    const parsed = new Date(value).getTime();
    return Number.isFinite(parsed) ? parsed : 0;
  };

  const allDocuments = documentsSnapshot.docs
    .filter((document) => {
      const parts = document.ref.path.split('/');
      return parts.length === 8 &&
        parts[0] === 'RESOURCES_STUDYPEDIA' &&
        parts[2] === 'semesters' &&
        parts[4] === 'courseunits' &&
        parts[6] === 'documents';
    })
    .map((document) => {
    const data = document.data() || {};
    const parts = document.ref.path.split('/');
    const courseId = parts[1] || data.courseId || '';
    const semesterId = parts[3] || data.semesterId || '';
    const unitId = parts[4] === 'courseunits' ? parts[5] : (data.unitId || null);
    const courseName = data.courseName || data.course || courseNames.get(courseId) || courseId;
    const semesterName = data.semesterName || semesterId;
    const unitName = unitId ? (data.unitName || unitId) : null;

    if (courseId && semesterId) {
      const key = courseId + '/' + semesterId;
      if (!semestersByKey.has(key)) {
        semestersByKey.set(key, { id: semesterId, name: semesterName, courseId });
      }
    }
    if (courseId && semesterId && unitId) {
      const key = courseId + '/' + semesterId + '/' + unitId;
      if (!unitsByKey.has(key)) {
        unitsByKey.set(key, { id: unitId, name: unitName, courseId, semesterId });
      }
    }

    return {
      id: document.id,
      ...data,
      courseId,
      courseName,
      semesterId,
      semesterName,
      unitId,
      unitName,
      fullPath: document.ref.path
    };
  });

  allDocuments.sort((a, b) => {
    if (a.time === 'latest' && b.time !== 'latest') return -1;
    if (a.time !== 'latest' && b.time === 'latest') return 1;
    return toMillis(b.createdAt) - toMillis(a.createdAt);
  });

  const courseCounts = Object.values(allDocuments.reduce((counts, item) => {
    const key = item.courseId || item.courseName || 'Other';
    if (!counts[key]) {
      counts[key] = {
        courseId: key,
        courseName: item.courseName || key,
        count: 0
      };
    }
    counts[key].count += 1;
    return counts;
  }, {})).sort((a, b) => b.count - a.count);

  const data = allDocuments.map((item) => {
    const createdAtMillis = toMillis(item.createdAt);
    return {
      ...item,
      createdAtDate: createdAtMillis
        ? new Date(createdAtMillis).toISOString()
        : null
    };
  });

  return {
    success: true,
    data,
    courses,
    semesters: Array.from(semestersByKey.values()),
    units: Array.from(unitsByKey.values()),
    courseCounts,
    totalCourses: courses.length,
    totalSemesters: semestersByKey.size,
    totalUnits: unitsByKey.size,
    totalDocuments: data.length,
    generatedAt: new Date().toISOString()
  };
}

// Rotate homepage featured documents across the complete Firestore hierarchy.
// Each document remains featured for 30 days. Documents never featured before
// are selected first (oldest first); after the full catalogue has appeared,
// previously featured documents cycle by their oldest lastFeaturedAt value.
const FEATURED_DOCUMENT_LIMIT = 10;
const FEATURED_DOCUMENT_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const FEATURED_ROTATION_CHECK_MS = 24 * 60 * 60 * 1000;
let featuredRotationInProgress = false;

const getFeaturedTimestampMillis = (value) => {
  if (!value) return 0;
  if (typeof value.toMillis === 'function') return value.toMillis();
  if (typeof value.toDate === 'function') return value.toDate().getTime();
  const parsed = new Date(value).getTime();
  return Number.isFinite(parsed) ? parsed : 0;
};

async function rotateFeaturedDocuments() {
  if (!adminDb || featuredRotationInProgress) return;
  // Reuse the catalogue snapshot already fetched for the resource index.
  // Never launch a second collection-group scan just to rotate the carousel.
  const cachedDocuments = resourceIndexCache.data?.data;
  if (!Array.isArray(cachedDocuments) || cachedDocuments.length === 0) {
    console.info('[FEATURED] Rotation skipped: resource index is not cached; avoiding a full Firestore scan.');
    return;
  }

  featuredRotationInProgress = true;
  const now = new Date();
  const lockRef = adminDb.collection('config').doc('featuredDocumentRotation');
  let lockAcquired = false;

  try {
    lockAcquired = await adminDb.runTransaction(async (transaction) => {
      const lockSnapshot = await transaction.get(lockRef);
      const lockUntil = getFeaturedTimestampMillis(lockSnapshot.data()?.lockUntil);
      if (lockUntil > now.getTime()) return false;
      transaction.set(lockRef, {
        lockUntil: new Date(now.getTime() + 20 * 60 * 1000),
        lastStartedAt: now
      }, { merge: true });
      return true;
    });

    if (!lockAcquired) {
      console.info('[FEATURED] Another rotation process currently holds the lock.');
      return;
    }

    const available = cachedDocuments
      .filter((item) => item.fullPath && String(item.status || '').toLowerCase() !== 'deleted')
      .map((item) => ({ id: item.id, ref: adminDb.doc(item.fullPath), data: item }));
    const latest = available.filter(({ data }) =>
      String(data.time || '').toLowerCase() === 'latest'
    );
    const updates = new Map();

    // Standardize legacy markers only when those documents are in the cached index.
    available.forEach(({ ref, data }) => {
      if (String(data.time || '').toLowerCase() === 'old') {
        updates.set(ref.path, { ref, patch: { time: 'former' } });
      }
    });

    const latestRecords = latest.map((item) => {
      const data = item.data;
      const featuredSince = getFeaturedTimestampMillis(data.latestSince) ||
        getFeaturedTimestampMillis(data.lastFeaturedAt) || now.getTime();
      const lastFeaturedAt = getFeaturedTimestampMillis(data.lastFeaturedAt) || featuredSince;
      if (!data.latestSince || !data.lastFeaturedAt) {
        updates.set(item.ref.path, {
          ref: item.ref,
          patch: {
            latestSince: data.latestSince || new Date(featuredSince),
            lastFeaturedAt: data.lastFeaturedAt || new Date(lastFeaturedAt)
          }
        });
      }
      return { ...item, featuredSince, lastFeaturedAt };
    });

    const expired = latestRecords.filter(({ featuredSince }) =>
      now.getTime() - featuredSince >= FEATURED_DOCUMENT_AGE_MS
    );
    const retained = latestRecords.filter(({ featuredSince }) =>
      now.getTime() - featuredSince < FEATURED_DOCUMENT_AGE_MS
    );

    expired.forEach(({ ref }) => {
      updates.set(ref.path, { ref, patch: { time: 'former', latestSince: null } });
    });

    retained.sort((a, b) => b.featuredSince - a.featuredSince);
    const overflow = retained.slice(FEATURED_DOCUMENT_LIMIT);
    overflow.forEach(({ ref }) => {
      updates.set(ref.path, { ref, patch: { time: 'old', latestSince: null } });
    });

    const active = retained.slice(0, FEATURED_DOCUMENT_LIMIT);
    const slots = Math.max(0, FEATURED_DOCUMENT_LIMIT - active.length);
    const retainedPaths = new Set(active.map(({ ref }) => ref.path));
    const candidates = available.filter(({ ref }) => !retainedPaths.has(ref.path));

    const neverFeatured = candidates
      .filter(({ data }) => !getFeaturedTimestampMillis(data.lastFeaturedAt))
      .sort((a, b) =>
        getFeaturedTimestampMillis(a.data.createdAt) - getFeaturedTimestampMillis(b.data.createdAt)
      );
    const previouslyFeatured = candidates
      .filter(({ data }) => getFeaturedTimestampMillis(data.lastFeaturedAt) > 0)
      .sort((a, b) =>
        getFeaturedTimestampMillis(a.data.lastFeaturedAt) - getFeaturedTimestampMillis(b.data.lastFeaturedAt)
      );

    const promoted = [...neverFeatured, ...previouslyFeatured].slice(0, slots);
    promoted.forEach(({ ref }) => {
      updates.set(ref.path, {
        ref,
        patch: { time: 'latest', latestSince: now, lastFeaturedAt: now }
      });
    });

    const writes = Array.from(updates.values());
    for (let index = 0; index < writes.length; index += 400) {
      const batch = adminDb.batch();
      writes.slice(index, index + 400).forEach(({ ref, patch }) => batch.update(ref, patch));
      await batch.commit();
    }
    try {
      await resourceCatalogueSync.syncDocuments(writes.map(({ ref }) => ref.path));
    } catch (syncError) {
      console.error('[FEATURED] Firestore rotation completed but Turso catalogue synchronization failed:', syncError?.message || syncError);
    }

    // Keep the in-memory index consistent so rotation does not force another
    // full collection-group read immediately after the writes.
    const patchesByPath = new Map(writes.map(({ ref, patch }) => [ref.path, patch]));
    resourceIndexCache.data.data = resourceIndexCache.data.data.map((item) => {
      const patch = patchesByPath.get(item.fullPath);
      return patch ? { ...item, ...patch } : item;
    });
    resourceIndexCache.cachedAt = Date.now();

    console.info('[FEATURED] Document rotation completed from cached catalogue:', {
      indexedDocuments: available.length,
      expired: expired.length + overflow.length,
      promoted: promoted.length,
      activeFeatured: active.length + promoted.length,
      firestoreDocumentReadsForCatalogue: 0
    });
  } catch (error) {
    console.error('[FEATURED] Document rotation failed:', error?.message || error);
  } finally {
    if (lockAcquired) {
      try {
        await lockRef.set({
          lockUntil: new Date(0),
          lastFinishedAt: new Date()
        }, { merge: true });
      } catch (lockError) {
        console.error('[FEATURED] Could not release rotation lock:', lockError?.message || lockError);
      }
    }
    featuredRotationInProgress = false;
  }
}

function scheduleFeaturedDocumentRotation() {
  if (!adminDb) {
    console.warn('[FEATURED] Automatic rotation is disabled because Firebase Admin is not configured.');
    return;
  }
  // Avoid a full collection-group scan during cold starts/deploys. Rotation
  // runs on the normal 24-hour cadence instead of immediately after startup.
  setInterval(() => { void rotateFeaturedDocuments(); }, FEATURED_ROTATION_CHECK_MS);
}

// The legacy Cloudinary/Firestore thumbnail endpoint is intentionally retired.
// All document previews must be registered in Cloudflare Turso and served from the
// Storage Gateway's public R2/B2 thumbnail objects.
app.post('/api/resources/thumbnail', async (req, res) => {
  return res.status(410).json({
    success: false,
    error: 'Legacy Firestore thumbnail persistence is disabled. Use the Cloudflare thumbnail catalogue endpoint.'
  });
});

app.post('/api/admin/resources/thumbnail-metadata', async (req, res) => {
  try {
    const decodedToken = await authenticateAdminRequest(req, res);
    if (!decodedToken) return;
    const documentPath = typeof req.body?.documentPath === 'string' ? req.body.documentPath.trim() : '';
    const thumbnailUrl = typeof req.body?.thumbnailUrl === 'string' ? req.body.thumbnailUrl.trim() : '';
    const objectKey = typeof req.body?.thumbnailStorageObjectKey === 'string' ? req.body.thumbnailStorageObjectKey.trim() : '';
    const pathParts = documentPath.split('/');
    const validPath = pathParts.length === 8 &&
      pathParts[0] === 'RESOURCES_STUDYPEDIA' &&
      pathParts[2] === 'semesters' &&
      pathParts[4] === 'courseunits' &&
      pathParts[6] === 'documents' &&
      pathParts.every((part) => part && part !== '.' && part !== '..');
    let parsedUrl;
    try { parsedUrl = new URL(thumbnailUrl); } catch { parsedUrl = null; }
    if (!validPath || !parsedUrl || parsedUrl.protocol !== 'https:' || !objectKey.startsWith('thumbnails/') ||
        !/^[A-Za-z0-9_-]{1,128}$/.test(String(req.body?.thumbnailStorageBucketId || '')) ||
        req.body?.thumbnailStorageVisibility !== 'public') {
      return res.status(400).json({ success: false, error: 'Invalid public thumbnail metadata' });
    }
    if (!adminDb) return res.status(503).json({ success: false, error: 'Admin Firestore is not configured.' });
    await adminDb.doc(documentPath).set({
      thumbnailUrl: parsedUrl.toString(),
      thumbnailStorageProvider: String(req.body?.thumbnailStorageProvider || ''),
      thumbnailStorageBucketId: String(req.body.thumbnailStorageBucketId),
      thumbnailStorageObjectId: String(req.body?.thumbnailStorageObjectId || ''),
      thumbnailStorageObjectKey: objectKey,
      thumbnailStorageVisibility: 'public'
    }, { merge: true });
    await resourceCatalogueSync.syncDocument(documentPath);
    app.locals.invalidateTursoResourceIndex?.();
    try {
      await writeAdminAuditLog(decodedToken, 'document.thumbnail_catalogue_synced', 'document', documentPath, req);
    } catch (auditError) {
      console.error('[ADMIN_AUDIT] Thumbnail catalogue sync audit failed:', auditError?.message || auditError);
    }
    return res.json({ success: true, documentPath });
  } catch (error) {
    console.error('[THUMBNAIL] Turso catalogue sync failed:', error?.message || error);
    if (error?.retryQueued) return res.status(202).json({ success: true, pending: true, retryQueued: true, documentPath });
    return res.status(500).json({ success: false, retryQueued: false, error: 'Unable to sync thumbnail metadata to the document catalogue' });
  }
});

app.get('/api/resources/count', async (req, res) => {
  if (resourceCountCache.value !== null && Date.now() - resourceCountCache.cachedAt < RESOURCE_COUNT_CACHE_MS) {
    return res.json({ success: true, totalDocuments: resourceCountCache.value, cached: true });
  }
  try {
    if (!adminDb) return res.status(503).json({ success: false, error: 'Reporting database is not available', totalDocuments: 0 });

    // Firestore aggregation counts index entries without downloading all
    // 8,000+ document payloads. Keep this endpoint independent from the
    // full resource-index build so the homepage count stays inexpensive.
    const snapshot = await adminDb.collectionGroup('documents').count().get();
    const totalDocuments = Number(snapshot.data().count) || 0;
    resourceCountCache = { value: totalDocuments, cachedAt: Date.now() };
    console.info('[RESOURCES] Aggregate resource count refreshed:', totalDocuments);
    return res.json({ success: true, totalDocuments });
  } catch (error) {
    const quotaExceeded = error?.code === 8 ||
      String(error?.message || '').includes('RESOURCE_EXHAUSTED') ||
      String(error?.message || '').includes('Quota exceeded');
    console.error('[RESOURCES] Aggregate resource count failed:', { code: error?.code, message: error?.message });
    if (resourceCountCache.value !== null) {
      return res.json({ success: true, totalDocuments: resourceCountCache.value, cached: true, stale: true });
    }
    if (resourceIndexCache.data && Number.isFinite(Number(resourceIndexCache.data.totalDocuments))) {
      const totalDocuments = Number(resourceIndexCache.data.totalDocuments) || 0;
      resourceCountCache = { value: totalDocuments, cachedAt: resourceIndexCache.cachedAt };
      return res.json({ success: true, totalDocuments, cached: true, stale: true });
    }
    return res.status(quotaExceeded ? 503 : 500).json({
      success: false,
      quotaExceeded,
      totalDocuments: 0,
      error: quotaExceeded ? 'Firestore quota temporarily exceeded' : 'Resource count unavailable'
    });
  }
});

app.get('/api/admin/resources/index', async (req, res) => {
  try {
    const actor = await authenticateAdminRequest(req, res);
    if (!actor) return;
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    res.setHeader('Pragma', 'no-cache');
    if (!adminDb) return res.status(503).json({ success: false, error: 'Admin Firestore is not configured.' });
    // Administrator catalogue reads always query the current Firestore hierarchy.
    // The public catalogue may use its separate performance cache; admin actions
    // must never silently receive an old snapshot or a stale fallback.
    const freshIndex = await buildResourceIndex();
    return res.json(sanitizePublicResourceIndex(freshIndex));
  } catch (error) {
    console.error('[ADMIN_RESOURCES] Fresh catalogue read failed:', error?.message || error);
    return res.status(503).json({
      success: false,
      error: 'The live administrator catalogue is temporarily unavailable. No cached data was returned.'
    });
  }
});

app.get('/api/resources/index', async (req, res) => {
  const limit = Math.max(1, Math.min(10000, Number(req.query.limit) || 50));
  try {
    if (resourceIndexCache.data && Date.now() - resourceIndexCache.cachedAt < RESOURCE_INDEX_CACHE_MS) {
      const safeIndex = sanitizePublicResourceIndex(resourceIndexCache.data);
      return res.json({ ...safeIndex, data: safeIndex.data.slice(0, limit) });
    }

    if (resourceIndexFailureAt && Date.now() - resourceIndexFailureAt < RESOURCE_INDEX_FAILURE_BACKOFF_MS) {
      if (resourceIndexCache.data) {
        const safeIndex = sanitizePublicResourceIndex(resourceIndexCache.data);
        return res.json({ ...safeIndex, stale: true, data: safeIndex.data.slice(0, limit) });
      }
      return res.status(503).json({ success: false, quotaExceeded: true, error: resourceIndexFailureError || 'Resource index temporarily unavailable', data: [], courseCounts: [], totalDocuments: 0 });
    }

    if (!resourceIndexRefreshPromise) {
      resourceIndexRefreshPromise = buildResourceIndex()
        .then((result) => {
          resourceIndexCache.data = result;
          resourceIndexCache.cachedAt = Date.now();
          console.info('[RESOURCES] Resource index refreshed:', {
            totalDocuments: result.totalDocuments,
            courses: result.courseCounts.length
          });
          return result;
        })
        .finally(() => {
          resourceIndexRefreshPromise = null;
        });
    }

    const result = await resourceIndexRefreshPromise;
    const safeIndex = sanitizePublicResourceIndex(result);
    return res.json({ ...safeIndex, data: safeIndex.data.slice(0, limit) });
  } catch (error) {
    console.error('[RESOURCES] Resource index failed:', {
      code: error?.code,
      message: error?.message
    });
    if (error?.code === 8 || String(error?.message || '').includes('RESOURCE_EXHAUSTED') || String(error?.message || '').includes('Quota exceeded')) {
      resourceIndexFailureAt = Date.now();
      resourceIndexFailureError = 'Firestore quota temporarily exceeded';
    }

    // Keep serving the last known index during a temporary Firestore quota
    // incident instead of making every request fail.
    if (resourceIndexCache.data) {
      return res.json({
        ...sanitizePublicResourceIndex(resourceIndexCache.data),
        stale: true,
        data: sanitizePublicResourceIndex(resourceIndexCache.data).data.slice(0, limit)
      });
    }

    return res.status(503).json({
      success: false,
      error: 'Resource index temporarily unavailable',
      data: [],
      courseCounts: [],
      totalDocuments: 0
    });
  }
});


const verifyActivityUser = async (req, res) => {
  if (!adminAuth || !adminDb) {
    res.status(503).json({ success: false, error: 'Activity tracking is not configured' });
    return null;
  }
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token) {
    res.status(401).json({ success: false, error: 'Authentication required' });
    return null;
  }
  try {
    const decoded = await adminAuth.verifyIdToken(token);
    if (!decoded.uid || decoded.firebase?.sign_in_provider === 'anonymous') {
      res.status(401).json({ success: false, error: 'A registered account is required' });
      return null;
    }
    return decoded;
  } catch {
    res.status(401).json({ success: false, error: 'Invalid authentication token' });
    return null;
  }
};

const safeActivityId = (value) => String(value || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 100);
const activitySessionRef = (uid, sessionId) => adminDb.collection('userActivitySessions').doc(`${uid}_${sessionId}`);

app.post('/api/activity/session', async (req, res) => {
  try {
    const user = await verifyActivityUser(req, res);
    if (!user) return;
    const sessionId = safeActivityId(req.body?.sessionId);
    const action = String(req.body?.action || '');
    if (!sessionId || !['start', 'heartbeat', 'end'].includes(action)) {
      return res.status(400).json({ success: false, error: 'Invalid session activity payload' });
    }
    const ref = activitySessionRef(user.uid, sessionId);
    const now = new Date();
    if (action === 'start') {
      // Profile data is needed only once when a session starts. Reading it on
      // every heartbeat multiplied Firestore reads for every active user.
      const profileSnap = await adminDb.collection('users').doc(user.uid).get();
      const profile = profileSnap.exists ? profileSnap.data() || {} : {};
      const identity = {
        uid: user.uid,
        email: String(user.email || profile.email || '').slice(0, 254),
        name: String(profile.name || user.name || user.email || 'Unknown user').slice(0, 120),
        subscription: profile.subscriptionPlan || profile.subscription || 'free',
        subscriptionStatus: profile.subscriptionStatus || (profile.subscriptionApproved ? 'active' : 'inactive'),
        subscriptionApproved: profile.subscriptionApproved === true,
        subscriptionExpiry: profile.subscriptionExpiry || null
      };
      await ref.set({
        ...identity,
        sessionId,
        startedAt: global.FirestoreFieldValue.serverTimestamp(),
        lastSeenAt: global.FirestoreFieldValue.serverTimestamp(),
        endedAt: null,
        activeSeconds: 0,
        status: 'active',
        userAgent: String(req.headers['user-agent'] || '').slice(0, 240)
      }, { merge: true });
    } else {
      const snap = await ref.get();
      if (!snap.exists) return res.status(404).json({ success: false, error: 'Session not found' });
      const previous = snap.data() || {};
      if (previous.endedAt) return res.json({ success: true, closed: true });
      const lastSeen = previous.lastSeenAt?.toDate?.() || now;
      const elapsedSinceHeartbeat = Math.floor((now.getTime() - lastSeen.getTime()) / 1000);
      const elapsed = elapsedSinceHeartbeat >= 0 && elapsedSinceHeartbeat <= 90 ? elapsedSinceHeartbeat : 0;
      const patch = {
        lastSeenAt: global.FirestoreFieldValue.serverTimestamp(),
        activeSeconds: global.FirestoreFieldValue.increment(elapsed)
      };
      if (action === 'end') {
        patch.endedAt = global.FirestoreFieldValue.serverTimestamp();
        patch.status = 'ended';
      }
      await ref.set(patch, { merge: true });
    }
    return res.json({ success: true });
  } catch (error) {
    console.error('[ACTIVITY] Session tracking failed:', error);
    return res.status(500).json({ success: false, error: 'Unable to record session activity' });
  }
});

app.post('/api/activity/document-progress', async (req, res) => {
  try {
    const user = await verifyActivityUser(req, res);
    if (!user) return;
    const sessionId = safeActivityId(req.body?.sessionId);
    const documentId = String(req.body?.documentId || '').slice(0, 500);
    const title = String(req.body?.title || 'Untitled document').slice(0, 240);
    const seconds = Math.max(0, Math.min(90, Math.floor(Number(req.body?.seconds) || 0)));
    if (!sessionId || !documentId || !seconds) return res.status(400).json({ success: false, error: 'Invalid document activity payload' });
    // The session document is already namespaced by the authenticated UID.
    // Avoid a read on every progress heartbeat; a failed analytics write must
    // never interfere with document delivery.
    const sessionRef = activitySessionRef(user.uid, sessionId);
    const safeDocId = crypto.createHash('sha256').update(documentId).digest('hex');
    await sessionRef.collection('documents').doc(safeDocId).set({
      documentId,
      title,
      courseName: String(req.body?.courseName || '').slice(0, 160),
      seconds: global.FirestoreFieldValue.increment(seconds),
      lastReadAt: global.FirestoreFieldValue.serverTimestamp()
    }, { merge: true });
    // The report is intentionally cached; do not invalidate it for every
    // reading heartbeat, which would trigger expensive aggregate queries.
    return res.json({ success: true });
  } catch (error) {
    // Reading analytics are best-effort. Report the tracking failure without
    // turning a successful document open into a client-visible failure.
    console.warn('[ACTIVITY] Document progress write skipped:', error?.code || error?.message || error);
    return res.status(202).json({ success: true, tracked: false });
  }
});

const isValidReportSecret = (provided) => {
  if (!GOOGLE_APPS_SCRIPT_SECRET || typeof provided !== 'string') return false;
  const expected = Buffer.from(GOOGLE_APPS_SCRIPT_SECRET);
  const actual = Buffer.from(provided);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
};

app.get('/api/daily-report-data', async (req, res) => {
  try {
    const reportSecret = req.headers['x-report-secret'];
    if (!isValidReportSecret(reportSecret)) {
      if (!(await authenticateAdminRequest(req, res))) return;
    }
    if (!adminDb) return res.status(503).json({ success: false, error: 'Reporting database is not available' });

    const now = new Date();
    const previous24Hours = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const date = new Intl.DateTimeFormat('en-UG', { timeZone: 'Africa/Kampala', year: 'numeric', month: 'long', day: 'numeric' }).format(now);
    // Aggregate counts and bounded date-range queries avoid downloading the
    // complete users and payments collections for a dashboard snapshot.
    const usersRef = adminDb.collection('users');
    const paymentsRef = adminDb.collection('payments');
    const count = async (query) => {
      const result = await query.count().get();
      return Number(result.data()?.count) || 0;
    };
    const countWithFallback = async (indexedQuery, fallbackQuery, predicate) => {
      try {
        return await count(indexedQuery);
      } catch (indexError) {
        // Keep the report functional when a composite index has not yet been
        // created: scan only the single-field filtered subset, never all users.
        const snapshot = await fallbackQuery.get();
        return snapshot.docs.filter((item) => predicate(item.data() || {})).length;
      }
    };
    const recentPaymentsQuery = paymentsRef
      .where('createdAt', '>=', previous24Hours)
      .where('createdAt', '<=', now);
    const [
      totalUsers,
      newUsers,
      activeSubscriptions,
      permanentAdmins,
      expiredSubscriptions,
      bannedAccounts,
      recentPaymentsSnapshot
    ] = await Promise.all([
      count(usersRef),
      count(usersRef.where('createdAt', '>=', previous24Hours).where('createdAt', '<=', now)),
      countWithFallback(
        usersRef.where('subscriptionStatus', '==', 'active').where('subscriptionApproved', '==', true),
        usersRef.where('subscriptionStatus', '==', 'active'),
        (user) => user.subscriptionApproved === true
      ),
      countWithFallback(
        usersRef.where('role', '==', 'admin').where('accessLevel', '==', 'permanent'),
        usersRef.where('role', '==', 'admin'),
        (user) => user.accessLevel === 'permanent'
      ),
      countWithFallback(
        usersRef.where('subscriptionExpiry', '<=', now).where('subscriptionApproved', '==', true),
        usersRef.where('subscriptionExpiry', '<=', now),
        (user) => user.subscriptionApproved === true
      ),
      count(usersRef.where('banned', '==', true)),
      recentPaymentsQuery.get()
    ]);
    const activityStart = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const [sessionSnapshot, documentActivitySnapshot] = await Promise.all([
      adminDb.collection('userActivitySessions')
        .where('startedAt', '>=', activityStart)
        .where('startedAt', '<=', now)
        .orderBy('startedAt', 'desc')
        .limit(100)
        .get(),
      adminDb.collectionGroup('documents')
        .where('lastReadAt', '>=', activityStart)
        .where('lastReadAt', '<=', now)
        .limit(500)
        .get()
    ]);
    const sessions = sessionSnapshot.docs.map((item) => ({ id: item.id, ...item.data() }));
    // Identity and subscription fields are snapshotted at session start. Reuse
    // them here instead of issuing up to 500 additional user-profile reads.
    const activityProfiles = new Map(sessions.map((session) => [session.uid, {
      name: session.name || 'Unknown user',
      email: session.email || '',
      subscription: session.subscription || 'free',
      subscriptionStatus: session.subscriptionStatus || 'inactive',
      subscriptionApproved: session.subscriptionApproved === true,
      subscriptionExpiry: session.subscriptionExpiry || null
    }]));
    const documentsBySession = new Map();
    documentActivitySnapshot.docs.forEach((item) => {
      const sessionId = item.ref.parent.parent?.id;
      if (!sessionId) return;
      if (!documentsBySession.has(sessionId)) documentsBySession.set(sessionId, []);
      const data = item.data() || {};
      documentsBySession.get(sessionId).push({
        title: data.title || 'Untitled document',
        courseName: data.courseName || '',
        seconds: Number(data.seconds) || 0,
        lastReadAt: data.lastReadAt?.toDate?.()?.toISOString?.() || null
      });
    });
    const userActivity = sessions.map((session) => {
      const sessionDocs = documentsBySession.get(session.id) || [];
      const started = session.startedAt?.toDate?.() || null;
      const ended = session.endedAt?.toDate?.() || null;
      const lastSeen = session.lastSeenAt?.toDate?.() || null;
      const isRecentlyActive = lastSeen && (now.getTime() - lastSeen.getTime()) <= 90 * 1000;
      const profile = activityProfiles.get(session.uid) || {};
      const expiry = profile.subscriptionExpiry?.toDate?.() || (profile.subscriptionExpiry ? new Date(profile.subscriptionExpiry) : null);
      return {
        name: session.name || profile.name || 'Unknown user',
        email: session.email || profile.email || '',
        loginTime: started?.toISOString?.() || null,
        logoutTime: ended?.toISOString?.() || null,
        lastSeenTime: lastSeen?.toISOString?.() || null,
        activeSeconds: Number(session.activeSeconds) || 0,
        status: ended ? 'ended' : (isRecentlyActive ? 'active' : 'inactive / tab closed or idle'),
        subscription: profile.subscriptionPlan || profile.subscription || 'free',
        subscriptionStatus: profile.subscriptionStatus || (profile.subscriptionApproved ? 'active' : 'inactive'),
        subscriptionApproved: profile.subscriptionApproved === true,
        subscriptionExpiry: expiry && !Number.isNaN(expiry.getTime()) ? expiry.toISOString() : null,
        documentsRead: sessionDocs,
        documentsReadCount: sessionDocs.length,
        documentReadingSeconds: sessionDocs.reduce((sum, item) => sum + item.seconds, 0)
      };
    });
    const recentPayments = recentPaymentsSnapshot.docs.map((item) => item.data() || {});
    const paymentsReceived = recentPayments.length;
    const approvedPayments = recentPayments.filter((payment) =>
      payment.status === 'approved' || payment.status === 'success'
    ).length;
    const declinedPayments = recentPayments.filter((payment) => payment.status === 'declined').length;
    const totalActiveSubscriptions = activeSubscriptions + permanentAdmins;
    const memory = process.memoryUsage();
    const payload = {
      success: true, date, period: 'Last 24 hours', newUsers, totalUsers,
      activeSubscriptions: totalActiveSubscriptions, expiredSubscriptions, bannedAccounts,
      userActivity,
      activeUsers: new Set(userActivity.map((item) => item.email || item.name)).size,
      totalTrackedActiveSeconds: userActivity.reduce((sum, item) => sum + item.activeSeconds, 0),
      paymentsReceived, approvedPayments, declinedPayments,
      application: {
        uptimeSeconds: Math.round(process.uptime()), nodeVersion: process.version,
        memoryRssMb: Number((memory.rss / 1024 / 1024).toFixed(1)),
        heapUsedMb: Number((memory.heapUsed / 1024 / 1024).toFixed(1))
      },
      httpRequests: 'Not tracked', p95Latency: 'Not tracked', cpuUsage: 'Not tracked',
      memoryUsage: `${(memory.rss / 1024 / 1024).toFixed(1)} MB RSS`
    };
    return res.json(payload);
  } catch (error) {
    console.error('Daily report data error:', error);
    return res.status(500).json({ success: false, error: 'Unable to generate daily report data' });
  }
});

const sanitizePaystackReference = (reference) => {
  if (typeof reference !== 'string') return null;
  const trimmed = reference.trim();
  if (!trimmed) return null;
  if (!/^[A-Za-z0-9][A-Za-z0-9\-_./]*$/.test(trimmed)) return null;
  if (trimmed.includes('..')) return null;
  return trimmed;
};

app.post('/api/paystack/verify', paystackLimiter, async (req, res) => {
  try {
    if (!adminAuth) return res.status(503).json({ success: false, error: 'Payment verification is not configured' });
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token) return res.status(401).json({ success: false, error: 'Sign in to verify a payment.' });
    try { await adminAuth.verifyIdToken(token); }
    catch { return res.status(401).json({ success: false, error: 'Your session has expired. Sign in again.' }); }

    if (!paystackConfig.secretKey) return res.status(503).json({ success: false, error: 'Payment verification is not configured' });
    const safeReference = sanitizePaystackReference(req.body?.reference);
    if (!safeReference) return res.status(400).json({ success: false, error: 'Invalid reference format' });
    const verifyUrl = `${PAYSTACK_BASE_URL}${PAYSTACK_VERIFY_PATH}/${encodeURIComponent(safeReference)}`;
    const response = await fetch(verifyUrl, {
      method: 'GET',
      headers: { Authorization: `Bearer ${paystackConfig.secretKey}` },
      signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) return res.status(502).json({ success: false, error: 'Payment provider verification is temporarily unavailable.' });
    const result = await response.json();
    if (result.status && result.data) {
      const payment = result.data;
      return res.json({
        success: payment.status === 'success',
        data: {
          status: payment.status,
          reference: payment.reference,
          amount: payment.amount,
          currency: payment.currency,
          paid_at: payment.paid_at,
          channel: payment.channel
        }
      });
    }
    return res.json({ success: false, error: 'Payment verification failed' });
  } catch (error) {
    console.error('[PAYSTACK_VERIFY] Verification request failed:', error?.message || 'unknown error');
    return res.status(502).json({ success: false, error: 'Payment verification is temporarily unavailable.' });
  }
});

app.post('/api/paystack/webhook', paystackLimiter, (req, res) => {
  const signature = req.headers['x-paystack-signature'];
  if (!PAYSTACK_SECRET_KEY || !Buffer.isBuffer(req.rawBody)) {
    return res.status(503).send('Webhook verification is not configured');
  }
  if (typeof signature !== 'string' || !/^[a-f0-9]{128}$/i.test(signature)) {
    return res.status(401).send('Invalid webhook signature');
  }
  const expected = crypto.createHmac('sha512', PAYSTACK_SECRET_KEY).update(req.rawBody).digest();
  const supplied = Buffer.from(signature, 'hex');
  if (supplied.length !== expected.length || !crypto.timingSafeEqual(expected, supplied)) {
    return res.status(401).send('Invalid webhook signature');
  }

  // Acknowledge only authenticated events. Payment state changes must still be
  // reconciled against Paystack's verify API before granting subscriptions.
  const eventName = String(req.body?.event || 'unknown').slice(0, 80);
  console.info('[PAYSTACK_WEBHOOK] Verified event received:', eventName);
  return res.status(200).send('OK');
});

app.get('/api/config/paystack', (req, res) => {
  res.json({ publicKey: paystackConfig.publicKey || process.env.REACT_APP_PAYSTACK_PUBLIC_KEY || '' });
});

app.post('/api/config/paystack', generalLimiter, async (req, res) => {
  try {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
    if (!token) return res.status(401).json({ success: false, error: 'Missing authorization token' });
    if (!adminDb || !adminAuth) return res.status(500).json({ success: false, error: 'Admin SDK not initialized' });
    let decodedToken;
    try { decodedToken = await adminAuth.verifyIdToken(token); }
    catch (error) { return res.status(401).json({ success: false, error: 'Invalid token' }); }
    if (!isConfiguredAdmin(decodedToken.email)) return res.status(403).json({ success: false, error: 'Forbidden' });
    const { publicKey, secretKey } = req.body;
    if (!publicKey && !secretKey) return res.status(400).json({ success: false, error: 'At least one key is required' });
    const updateData = { updatedAt: new Date().toISOString() };
    if (publicKey) updateData.publicKey = publicKey;
    if (secretKey) updateData.secretKey = secretKey;
    await adminDb.collection('config').doc('paystack').set(updateData, { merge: true });
    if (publicKey) paystackConfig.publicKey = publicKey;
    if (secretKey) paystackConfig.secretKey = secretKey;
    res.json({ success: true, message: 'Paystack config updated' });
  } catch (error) {
    console.error('Error updating Paystack config:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

app.post('/api/ai/chat', aiLimiter, async (req, res) => {
  try {
    if (!adminAuth) return res.status(503).json({ success: false, error: 'AI authentication is not configured' });
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token) return res.status(401).json({ success: false, error: 'Sign in to use the study assistant.' });
    try { await adminAuth.verifyIdToken(token); }
    catch { return res.status(401).json({ success: false, error: 'Your session has expired. Sign in again.' }); }

    const { messages } = req.body || {};
    if (!Array.isArray(messages) || messages.length < 1 || messages.length > 20) {
      return res.status(400).json({ success: false, error: 'Provide between 1 and 20 messages.' });
    }
    const validMessages = messages.every((message) =>
      message && ['system', 'user', 'assistant'].includes(message.role) &&
      typeof message.content === 'string' && message.content.length > 0 &&
      message.content.length <= 6000
    );
    const totalCharacters = messages.reduce((total, message) =>
      total + (typeof message?.content === 'string' ? message.content.length : 0), 0);
    if (!validMessages || totalCharacters > 30000) {
      return res.status(400).json({ success: false, error: 'Messages contain invalid roles or exceed the allowed size.' });
    }
    const cacheKey = crypto.createHash('sha256').update(JSON.stringify(messages)).digest('hex');
    if (aiMemoryCache.has(cacheKey)) return res.json({ success: true, response: aiMemoryCache.get(cacheKey), cached: true });
    if (!GROQ_API_KEY) return res.status(500).json({ success: false, error: 'AI service is not configured on the server.' });
    const response = await fetch('https://api.groq.com/openai/v1/chat/completions', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${GROQ_API_KEY}` }, body: JSON.stringify({ model: GROQ_MODEL, messages, max_tokens: 1000, temperature: 0.7 }) });
    const data = await response.json();
    if (data.choices && data.choices.length > 0) {
      const reply = data.choices[0].message.content;
      if (aiMemoryCache.size > AI_CACHE_MAX_ENTRIES) aiMemoryCache.delete(aiMemoryCache.keys().next().value);
      aiMemoryCache.set(cacheKey, reply);
      res.json({ success: true, response: reply });
    } else res.status(500).json({ success: false, error: data.error?.message || 'AI request failed' });
  } catch (error) {
    console.error('AI proxy error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

app.post('/api/notify/email', emailNotificationLimiter, async (req, res) => {
  try {
    if (!adminAuth) return res.status(503).json({ success: false, error: 'Notification authentication is not configured' });
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token) return res.status(401).json({ success: false, error: 'Authentication is required' });

    let decodedToken;
    try {
      decodedToken = await adminAuth.verifyIdToken(token);
    } catch {
      return res.status(401).json({ success: false, error: 'Invalid authentication token' });
    }

    const eventType = String(req.body?.eventType || '');
    if (!['User Signup', 'User Login'].includes(eventType)) {
      return res.status(400).json({ success: false, error: 'Unsupported notification event' });
    }

    const allowedRecipients = ['kaigwaakram123@gmail.com', ADMIN_EMAIL].filter(Boolean);
    const to = String(req.body?.to || '');
    if (!allowedRecipients.includes(to)) {
      return res.status(400).json({ success: false, error: 'Recipient not allowed' });
    }
    if (!decodedToken.email) {
      return res.status(403).json({ success: false, error: 'A verified account email is required' });
    }
    if (!GOOGLE_APPS_SCRIPT_URL || !GOOGLE_APPS_SCRIPT_SECRET) {
      return res.status(503).json({ success: false, error: 'Google email service is not configured on the server.' });
    }

    const userEmail = String(decodedToken.email).trim().toLowerCase();
    const userName = String(req.body?.userName || decodedToken.name || 'User').trim().slice(0, 80) || 'User';
    const subject = eventType === 'User Signup'
      ? 'New User Signup - MediDocs'
      : 'User Login Alert - MediDocs';
    const message = eventType === 'User Signup'
      ? 'A new user has signed up on MediDocs.'
      : 'A user has logged into MediDocs.';

    const response = await fetch(GOOGLE_APPS_SCRIPT_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'sendEmail',
        secret: GOOGLE_APPS_SCRIPT_SECRET,
        to,
        subject,
        message,
        eventType,
        userEmail,
        userName
      })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.success !== true) {
      console.error('Google Apps Script email error:', response.status, data);
      return res.status(502).json({ success: false, error: data.error || 'Failed to send notification email' });
    }
    return res.json({ success: true, message: 'Email sent successfully' });
  } catch (error) {
    console.error('Email send error:', error);
    return res.status(502).json({ success: false, error: 'Unable to reach Google email service' });
  }
});

app.get('/api/subscriptions/expiring', generalLimiter, async (req, res) => {
  try {
    if (!(await authenticateAdminRequest(req, res))) return;
    if (!adminDb) return res.status(503).json({ success: false, error: 'Admin SDK not initialized' });

    const now = new Date();
    const fiveDaysFromNow = new Date(now);
    fiveDaysFromNow.setDate(fiveDaysFromNow.getDate() + 5);
    // Use indexed equality + range filters instead of reading every user account.
    // Firestore may request a composite index for subscriptionApproved + subscriptionExpiry.
    const snapshot = await adminDb.collection('users')
      .where('subscriptionApproved', '==', true)
      .where('subscriptionExpiry', '>', now)
      .where('subscriptionExpiry', '<=', fiveDaysFromNow)
      .orderBy('subscriptionExpiry', 'asc')
      .limit(200)
      .get();
    const expiringUsers = snapshot.docs
      .map(userDoc => ({ id: userDoc.id, ...userDoc.data() }))
      .filter(user => !(user.role === 'admin' && user.accessLevel === 'permanent'));
    return res.json({ success: true, data: expiringUsers });
  } catch (error) {
    console.error('Error fetching expiring subscriptions:', error);
    return res.status(500).json({ success: false, error: 'Unable to fetch expiring subscriptions' });
  }
});

const sitemapCache = { xml: null, generatedAt: 0 };
const SITEMAP_CACHE_MS = 15 * 60 * 1000;

const escapeXml = (value) => String(value || '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&apos;');

const generateSitemapXml = async () => {
  const base = (process.env.REACT_APP_SITE_URL || process.env.SITE_URL || 'https://medidocs.onrender.com').replace(/\/$/, '');
  // Public SEO landing pages are served as crawlable HTML by this Express server.
  // Keep this list aligned with PUBLIC_SEO_PAGES below. Never list private account,
  // admin, premium files, or authenticated API endpoints in the sitemap.
  const staticUrls = [
    { loc: '/', changefreq: 'daily', priority: '1.0' },
    { loc: '/courses', changefreq: 'weekly', priority: '0.9' },
    { loc: '/study-library', changefreq: 'daily', priority: '0.9' },
    { loc: '/study-guides', changefreq: 'weekly', priority: '0.8' },
    { loc: '/study-guides/anatomy-physiology-foundations', changefreq: 'monthly', priority: '0.7' },
    ...PUBLIC_SEO_PAGES.map((page) => ({ loc: page.path, changefreq: 'weekly', priority: '0.8' })),
    { loc: '/about', changefreq: 'monthly', priority: '0.7' },
    { loc: '/contact', changefreq: 'monthly', priority: '0.6' },
    { loc: '/privacy', changefreq: 'yearly', priority: '0.3' },
  ];

  const catalogue = await getPublicSeoCatalogue();
  // Keep the sitemap focused on substantive programme and course-unit pages.
  // Individual filename pages remain linked from their course-unit pages, but
  // are noindex because filename-only metadata is not sufficient standalone content.
  const dynamicUrls = [
    ...catalogue.courses.filter((course) => course.unitCount > 0).map((course) => ({ loc: '/study-program/' + course.slug, changefreq: 'weekly', priority: '0.7' })),
    ...catalogue.units.filter((unit) => unit.documentCount > 0).map((unit) => ({ loc: '/course-unit/' + unit.courseSlug + '/' + unit.slug, changefreq: 'weekly', priority: '0.6' }))
  ];
  const allUrls = staticUrls.concat(dynamicUrls);

  const lines = allUrls.map((u) => (
    `  <url>\n    <loc>${base}${escapeXml(u.loc)}</loc>\n` +
    `    <changefreq>${escapeXml(u.changefreq)}</changefreq>\n` +
    `    <priority>${escapeXml(u.priority)}</priority>\n  </url>`
  ));

  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"\n        xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"\n        xsi:schemaLocation="http://www.sitemaps.org/schemas/sitemap/0.9\n        http://www.sitemaps.org/schemas/sitemap/0.9/sitemap.xsd">\n${lines.join('\n')}\n</urlset>\n`;
};

// Public, subject-focused landing pages provide meaningful HTML to search crawlers
// without exposing private study files or requiring a client-side React render.
const PUBLIC_SEO_PAGES = [
  {
    path: '/study-materials-uganda',
    title: 'Study Materials in Uganda | MediDocs Uganda',
    description: 'Explore medical, nursing, pharmacy, clinical medicine and allied health-sciences study resources for learners in Uganda.',
    heading: 'Health Sciences Study Materials in Uganda',
    intro: 'MediDocs Uganda is a digital learning platform for students in medical, nursing, pharmacy, clinical medicine, medical laboratory and related health-sciences programmes.',
    topics: ['Course-organised learning resources', 'Subject revision and study support', 'Quizzes and digital flashcards', 'Clinical cases and OSCE preparation'],
    subjects: ['Anatomy', 'Physiology', 'Pharmacology', 'Microbiology', 'Pathology', 'Nursing', 'Clinical Medicine', 'Medical Laboratory Science', 'Pharmaceutical Calculations']
  },
  {
    path: '/health-sciences-notes',
    title: 'Health Sciences Notes & Revision | Uganda | MediDocs',
    description: 'Find health-sciences learning resources and revision support for Ugandan medical, nursing, pharmacy and allied-health students.',
    heading: 'Health Sciences Notes and Revision',
    intro: 'Browse health-sciences learning areas relevant to Uganda-based training programmes. Resources are organised around subjects and course units where available.',
    topics: ['Medical and allied-health subject learning', 'Course-unit revision', 'Knowledge checks and quizzes', 'Clinical learning support'],
    subjects: ['Human Anatomy', 'Human Physiology', 'Pharmacology', 'Pathology', 'Medical Microbiology', 'Nursing', 'Clinical Medicine', 'Laboratory Sciences']
  },
  {
    path: '/anatomy-notes',
    title: 'Anatomy Study Materials & Revision | MediDocs Uganda',
    description: 'Study human anatomy with subject-focused learning resources for medical, nursing, clinical medicine and allied health-sciences students in Uganda.',
    heading: 'Human Anatomy Study Materials',
    intro: 'Human anatomy covers the structure and organisation of the human body. It is a foundational subject across medicine, nursing, pharmacy-related biomedical study and allied health programmes.',
    topics: ['Musculoskeletal anatomy', 'Cardiovascular and respiratory anatomy', 'Digestive and urogenital systems', 'Nervous system and special senses'],
    subjects: ['Physiology', 'Pathology', 'Clinical Medicine', 'Nursing']
  },
  {
    path: '/physiology-notes',
    title: 'Physiology Study Materials & Revision | MediDocs Uganda',
    description: 'Explore human physiology learning areas for Ugandan medical, nursing and allied health-sciences students.',
    heading: 'Human Physiology Study Materials',
    intro: 'Physiology explains how body systems function and maintain homeostasis. It supports learning in anatomy, pathology, pharmacology, nursing and clinical medicine.',
    topics: ['Cellular physiology and homeostasis', 'Cardiovascular and respiratory physiology', 'Renal and gastrointestinal physiology', 'Endocrine and nervous system physiology'],
    subjects: ['Anatomy', 'Pharmacology', 'Pathology', 'Clinical Medicine']
  },
  {
    path: '/pharmacology-notes',
    title: 'Pharmacology Study Materials & Revision | MediDocs Uganda',
    description: 'Explore pharmacology learning and revision topics for pharmacy, nursing, clinical medicine and other health-sciences students in Uganda.',
    heading: 'Pharmacology Study Materials',
    intro: 'Pharmacology examines how medicines interact with biological systems, including their mechanisms, uses, adverse effects and safe administration. Learning resources should be checked against current Ugandan clinical guidance and course requirements.',
    topics: ['Pharmacokinetics and pharmacodynamics', 'Drug classes and mechanisms of action', 'Adverse drug reactions and interactions', 'Rational medicine use and medicine safety'],
    subjects: ['Pharmaceutical Calculations', 'Pharmacy', 'Nursing', 'Clinical Medicine']
  },
  {
    path: '/pharmaceutical-calculations',
    title: 'Pharmaceutical Calculations & Pharmacy Revision | MediDocs',
    description: 'Study pharmaceutical calculations, dosage mathematics and medicine-related quantitative skills for pharmacy and health-sciences learners in Uganda.',
    heading: 'Pharmaceutical Calculations',
    intro: 'Pharmaceutical calculations apply mathematics to medicine strengths, quantities, concentrations and dosage problems. Always verify clinical calculations against approved protocols and qualified supervision.',
    topics: ['Units and conversions', 'Strengths and concentrations', 'Dilutions and reconstitution', 'Dose and infusion-rate calculations'],
    subjects: ['Pharmacology', 'Pharmacy Practice', 'Medicine Safety']
  },
  {
    path: '/nursing-notes-uganda',
    title: 'Nursing Study Materials & Revision in Uganda | MediDocs',
    description: 'Explore nursing subject learning and revision support for students in Uganda, including anatomy, physiology, pharmacology and clinical skills.',
    heading: 'Nursing Study Materials in Uganda',
    intro: 'Nursing education integrates biomedical sciences, patient assessment, safe care, communication and clinical decision-making. Use resources alongside your institution’s curriculum and current national guidelines.',
    topics: ['Fundamentals of nursing', 'Anatomy and physiology', 'Pharmacology and medication safety', 'Maternal, child and community health'],
    subjects: ['Anatomy', 'Physiology', 'Pharmacology', 'Clinical Skills']
  },
  {
    path: '/clinical-medicine-notes',
    title: 'Clinical Medicine Study Materials | Uganda | MediDocs',
    description: 'Find clinical medicine learning areas and revision support for health-sciences students in Uganda.',
    heading: 'Clinical Medicine Study Materials',
    intro: 'Clinical medicine learning connects basic sciences with history taking, examination, differential diagnosis, investigations and patient management under appropriate clinical supervision.',
    topics: ['Clinical history and examination', 'Medical conditions and differential diagnosis', 'Investigations and interpretation', 'Treatment principles and patient safety'],
    subjects: ['Anatomy', 'Physiology', 'Pathology', 'Pharmacology']
  },
  {
    path: '/medical-laboratory-notes',
    title: 'Medical Laboratory Science Study Materials | MediDocs Uganda',
    description: 'Explore medical laboratory science learning areas for laboratory technology and allied health students in Uganda.',
    heading: 'Medical Laboratory Science Study Materials',
    intro: 'Medical laboratory science supports diagnosis and patient care through specimen handling, analytical methods, quality assurance and interpretation of laboratory findings.',
    topics: ['Clinical chemistry', 'Haematology', 'Medical microbiology', 'Parasitology and laboratory quality systems'],
    subjects: ['Anatomy', 'Physiology', 'Pathology', 'Microbiology']
  }
];

const renderSeoLandingPage = (page, base) => {
  const esc = (value) => String(value || '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[char]));
  const subjectPathByName = {
    'Anatomy': '/anatomy-notes',
    'Human Anatomy': '/anatomy-notes',
    'Physiology': '/physiology-notes',
    'Human Physiology': '/physiology-notes',
    'Pharmacology': '/pharmacology-notes',
    'Pharmaceutical Calculations': '/pharmaceutical-calculations',
    'Nursing': '/nursing-notes-uganda',
    'Clinical Medicine': '/clinical-medicine-notes',
    'Medical Laboratory Science': '/medical-laboratory-notes',
    'Laboratory Sciences': '/medical-laboratory-notes',
    'Microbiology': '/medical-laboratory-notes'
  };
  const list = (items, linked = false) => items.map((item) => {
    const target = linked ? subjectPathByName[item] : '';
    return '<li>' + (target
      ? '<a href="' + esc(target) + '">' + esc(item) + '</a>'
      : esc(item)) + '</li>';
  }).join('');
  const exploreLinks = PUBLIC_SEO_PAGES
    .filter((item) => item.path !== page.path)
    .map((item) => '<li><a href="' + esc(item.path) + '">' + esc(item.heading) + '</a></li>')
    .join('');
  const canonical = base + page.path;
  const schema = {
    '@context': 'https://schema.org',
    '@type': 'WebPage',
    name: page.title,
    description: page.description,
    url: canonical,
    inLanguage: 'en-UG',
    isPartOf: { '@type': 'WebSite', name: 'MediDocs Uganda', url: base + '/' },
    about: page.subjects.map((name) => ({ '@type': 'Thing', name }))
  };
  return '<!doctype html><html lang="en-UG"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>' + esc(page.title) + '</title><meta name="description" content="' + esc(page.description) + '">' +
    '<meta name="google-adsense-account" content="ca-pub-9651439714273887">' +
    '<script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-9651439714273887" crossorigin="anonymous"></script>' +
    '<meta name="robots" content="index,follow,max-image-preview:large">' +
    '<link rel="canonical" href="' + esc(canonical) + '">' +
    '<meta property="og:type" content="website"><meta property="og:site_name" content="MediDocs Uganda">' +
    '<meta property="og:title" content="' + esc(page.title) + '"><meta property="og:description" content="' + esc(page.description) + '">' +
    '<meta property="og:url" content="' + esc(canonical) + '">' +
    '<script type="application/ld+json">' + JSON.stringify(schema).replace(/</g, '\\u003c') + '</script>' +
    '<style>body{font:16px/1.65 system-ui,-apple-system,Segoe UI,sans-serif;margin:0;color:#17212b;background:#f8fafc}main{max-width:900px;margin:0 auto;padding:36px 22px}header{background:#064e3b;color:white;padding:22px}header a{color:white}h1{line-height:1.2}h2{margin-top:30px}a{color:#047857}li{margin:7px 0}.cta{display:inline-block;background:#047857;color:white;padding:11px 17px;border-radius:8px;text-decoration:none;margin:12px 0}</style>' +
    '</head><body><header><a href="/">MediDocs Uganda</a> · Medical and Health Sciences Learning</header><main>' +
    '<nav aria-label="Breadcrumb"><a href="/">Home</a> / <a href="/courses">Courses</a> / ' + esc(page.heading) + '</nav>' +
    '<h1>' + esc(page.heading) + '</h1><p>' + esc(page.intro) + '</p>' +
    '<h2>Explore learning areas</h2><ul>' + list(page.topics) + '</ul>' +
    '<h2>Related subjects</h2><ul>' + list(page.subjects, true) + '</ul>' +
    '<nav aria-label="More MediDocs study topics"><h2>Explore more study topics</h2><ul>' + exploreLinks + '</ul></nav>' +
    '<p>Availability of individual notes, papers and learning activities may vary by course and account access. Check the course catalogue for currently published resources.</p>' +
    '<a class="cta" href="/courses">Browse MediDocs courses and study tools</a>' +
    '<p><a href="/about">About MediDocs</a> · <a href="/contact">Contact</a> · <a href="/privacy">Privacy</a></p>' +
    '</main></body></html>';
};

app.get(PUBLIC_SEO_PAGES.map((page) => page.path), (req, res, next) => {
  const page = PUBLIC_SEO_PAGES.find((item) => item.path === req.path);
  if (!page) return next();
  const base = (process.env.REACT_APP_SITE_URL || process.env.SITE_URL || 'https://medidocs.onrender.com').replace(/\/$/, '');
  res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=1800');
  res.type('html').send(renderSeoLandingPage(page, base));
});

// Dynamic public programme and course-unit pages. Metadata is built from
// the existing six-hour resource index; document records and file URLs are
// never rendered or included in the sitemap.

// Public searchable catalogue. It reuses the six-hour resource index, so
// catalogue browsing does not trigger a new Firestore scan per request.

// Original public learning guides. These pages are static and deliberately do
// not read Firestore; external references and curriculum status are identified.
const renderPublicGuidePage = (page) => {
  const base = (process.env.REACT_APP_SITE_URL || process.env.SITE_URL || 'https://medidocs.onrender.com').replace(/\/$/, '');
  const esc = (value) => String(value || '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[char]));
  const title = page.title + ' | MediDocs Uganda';
  const description = page.description;
  const canonical = base + page.path;
  const sections = page.sections.map((section) =>
    '<section class="lesson"><h2>' + esc(section.heading) + '</h2>' +
    section.paragraphs.map((paragraph) => '<p>' + esc(paragraph) + '</p>').join('') +
    (section.points?.length ? '<ul>' + section.points.map((point) => '<li>' + esc(point) + '</li>').join('') + '</ul>' : '') +
    '</section>'
  ).join('');
  const objectives = page.objectives.map((item) => '<li>' + esc(item) + '</li>').join('');
  const questions = page.questions.map((question, index) =>
    '<details class="question"><summary>' + (index + 1) + '. ' + esc(question.question) + '</summary>' +
    '<p><strong>Answer:</strong> ' + esc(question.answer) + '</p>' +
    '<p>' + esc(question.explanation) + '</p></details>'
  ).join('');
  const references = page.references.map((reference) =>
    '<li><a href="' + esc(reference.url) + '" target="_blank" rel="noopener noreferrer">' +
    esc(reference.label) + '</a></li>'
  ).join('');
  const body = '<header class="hero"><p class="eyebrow">PUBLIC STUDY GUIDE · HEALTH SCIENCES</p><h1>' + esc(page.title) +
    '</h1><p class="intro">' + esc(description) + '</p><p class="meta">Level: introductory tertiary health sciences · Format: self-study and revision</p></header>' +
    '<section class="lesson"><h2>Learning objectives</h2><p>After studying this guide, you should be able to:</p><ul>' + objectives + '</ul></section>' +
    sections +
    '<section class="lesson"><h2>Knowledge check</h2><p>Attempt each question before opening its answer.</p>' + questions + '</section>' +
    '<section class="lesson"><h2>Further reading and source notes</h2><p>This guide is an original learning aid. Use your institution\'s current course outline and lecturer guidance as the primary basis for assessment preparation.</p><ul>' + references + '</ul>' +
    '<p class="notice">Curriculum context: UHPAB publishes curriculum-development information and official assessment materials. The presence of a subject in an assessment timetable does not mean this guide is endorsed by UHPAB.</p></section>';
  const html = '<!doctype html><html lang="en-UG"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>' + esc(title) + '</title><meta name="description" content="' + esc(description) + '">' +
    '<meta name="robots" content="index,follow,max-image-preview:large"><link rel="canonical" href="' + esc(canonical) + '">' +
    '<meta property="og:type" content="article"><meta property="og:title" content="' + esc(title) + '">' +
    '<meta property="og:description" content="' + esc(description) + '"><meta property="og:url" content="' + esc(canonical) + '">' +
    '<meta name="google-adsense-account" content="ca-pub-9651439714273887">' +
    '<script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-9651439714273887" crossorigin="anonymous"></script>' +
    '<script type="application/ld+json">' + JSON.stringify({
      '@context': 'https://schema.org',
      '@type': 'LearningResource',
      name: title,
      description,
      url: canonical,
      inLanguage: 'en-UG',
      learningResourceType: 'Study guide',
      educationalLevel: 'Tertiary',
      isAccessibleForFree: true,
      publisher: { '@type': 'Organization', name: 'MediDocs Uganda', url: base + '/' },
      teaches: page.objectives
    }).replace(/</g, '\\u003c') + '</script>' +
    '<style>body{margin:0;background:#f8fafc;color:#172033;font:16px/1.7 system-ui,sans-serif}main{max-width:900px;margin:auto;padding:2rem 1.25rem 4rem}.hero{padding:1rem 0 1.5rem}.eyebrow{font-size:.78rem;font-weight:700;letter-spacing:.1em;color:#047857}.hero h1{font-size:clamp(2rem,5vw,3rem);line-height:1.15;max-width:780px}.intro{font-size:1.12rem;max-width:760px;color:#475569}.meta,.notice{font-size:.9rem;color:#64748b}.lesson{background:#fff;border:1px solid #e2e8f0;border-radius:14px;padding:1.2rem 1.4rem;margin:1.2rem 0}.lesson h2{font-size:1.35rem;margin:.1rem 0 .7rem}.lesson li{margin:.35rem 0}.question{border-top:1px solid #e2e8f0;padding:.8rem 0}.question summary{cursor:pointer;font-weight:650}.question p{margin:.55rem 0}.notice{background:#f1f5f9;padding:.8rem;border-radius:8px}a{color:#047857}a:focus-visible,summary:focus-visible{outline:2px solid #0f766e;outline-offset:3px}@media(prefers-color-scheme:dark){body{background:#0f172a;color:#e2e8f0}.intro,.meta,.notice{color:#cbd5e1}.lesson{background:#172033;border-color:#334155}.question{border-color:#334155}.notice{background:#1e293b}a{color:#6ee7b7}}</style>' +
    '</head><body><main>' + body +
    '<p><a href="/study-guides">All study guides</a> · <a href="/study-library">Search study library</a> · <a href="/study-materials-uganda">Uganda health sciences study materials</a></p>' +
    '</main></body></html>';
  return html;
};

app.get('/study-guides', (req, res) => {
  const base = (process.env.REACT_APP_SITE_URL || process.env.SITE_URL || 'https://medidocs.onrender.com').replace(/\/$/, '');
  const html = '<!doctype html><html lang="en-UG"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>Free Health Sciences Study Guides | MediDocs Uganda</title>' +
    '<meta name="description" content="Free introductory health sciences study guides for Ugandan tertiary students, with learning objectives, revision questions and academic references.">' +
    '<meta name="robots" content="index,follow"><link rel="canonical" href="' + base + '/study-guides">' +
    '<meta name="google-adsense-account" content="ca-pub-9651439714273887">' +
    '<script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-9651439714273887" crossorigin="anonymous"></script>' +
    '<style>body{margin:0;background:#f8fafc;color:#172033;font:16px/1.6 system-ui,sans-serif}main{max-width:900px;margin:auto;padding:2rem 1.25rem}h1{font-size:2.2rem}.guide{background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:1.2rem;margin:1rem 0}a{color:#047857}</style></head><body><main>' +
    '<p>MEDIDOCS · FREE LEARNING RESOURCES</p><h1>Health Sciences Study Guides</h1>' +
    '<p>Open-access introductory guides designed to support tertiary health sciences students. Each guide includes learning objectives, concise explanations, revision questions and further reading. Always check your institution’s current curriculum and lecturer instructions.</p>' +
    '<article class="guide"><h2><a href="/study-guides/anatomy-physiology-foundations">Anatomy and Physiology: Foundations</a></h2>' +
    '<p>Explore the organisation of the human body, anatomical position and directional terms, body cavities, homeostasis and feedback mechanisms. Includes a knowledge check and references to OpenStax.</p></article>' +
    '<p><a href="/study-library">Search course units and listed resources</a> · <a href="/courses">Explore MediDocs study tools</a></p>' +
    '</main></body></html>';
  res.setHeader('Cache-Control', 'public, max-age=900, stale-while-revalidate=3600');
  return res.type('html').send(html);
});

app.get('/study-guides/anatomy-physiology-foundations', (req, res) => {
  const page = {
    path: '/study-guides/anatomy-physiology-foundations',
    title: 'Anatomy and Physiology: Foundations',
    description: 'An introductory anatomy and physiology study guide covering body organisation, anatomical terminology, body cavities, homeostasis and feedback mechanisms for tertiary health sciences students.',
    objectives: [
      'Distinguish anatomy from physiology and explain how the two disciplines complement each other.',
      'Describe the major levels of structural organisation in the human body.',
      'Use standard anatomical position and directional terminology accurately.',
      'Identify the major body cavities and their general contents.',
      'Explain homeostasis and compare negative and positive feedback mechanisms.'
    ],
    sections: [
      {
        heading: '1. Anatomy and physiology',
        paragraphs: [
          'Anatomy is the study of body structures and the relationships between them. Physiology is the study of how those structures function. The two subjects are closely connected: the form of a structure often supports the work it performs.',
          'For example, the thin walls of many capillaries allow substances to move between blood and surrounding tissues. This is a structural feature with a functional consequence.'
        ],
        points: ['Gross anatomy examines structures visible to the unaided eye.', 'Microscopic anatomy examines cells and tissues using magnification.', 'Systemic anatomy studies the body system by system; regional anatomy studies all structures within a body region.']
      },
      {
        heading: '2. Levels of structural organisation',
        paragraphs: [
          'The human body can be considered as a hierarchy of organisation. At the chemical level, atoms and molecules form the materials of life. Organelles are specialised structures within cells, and cells are the basic living units of the body.',
          'Groups of similar cells and their surrounding materials form tissues. Two or more tissue types combine to form an organ. Organs work together in organ systems, and all systems contribute to the functioning of the organism.'
        ],
        points: ['Chemical → cellular → tissue → organ → organ-system → organism.', 'The four commonly described primary tissue classes are epithelial, connective, muscle and nervous tissue.']
      },
      {
        heading: '3. Anatomical position and directional terms',
        paragraphs: [
          'Anatomical descriptions use a standard reference position so that terms remain consistent regardless of how a person is actually standing. In anatomical position, the person stands upright, faces forward, keeps the upper limbs at the sides, turns the palms forward and points the feet forward.',
          'Directional terms describe the location of one structure relative to another. Right and left refer to the subject’s right and left, not the observer’s.'
        ],
        points: ['Superior / inferior: toward the head / toward the feet.', 'Anterior / posterior: toward the front / toward the back.', 'Medial / lateral: nearer to / farther from the midline.', 'Proximal / distal: nearer to / farther from the point of attachment or origin.', 'Superficial / deep: nearer to / farther from the body surface.']
      },
      {
        heading: '4. Body planes and cavities',
        paragraphs: [
          'A plane is an imaginary flat surface used to divide the body for description or imaging. The sagittal plane divides the body into right and left portions; the midsagittal plane divides it into equal right and left halves. The frontal (coronal) plane divides anterior and posterior portions, while the transverse plane divides superior and inferior portions.',
          'The dorsal body cavity includes the cranial and vertebral (spinal) cavities. The ventral body cavity includes the thoracic and abdominopelvic cavities. The diaphragm separates the thoracic cavity from the abdominopelvic cavity.'
        ],
        points: ['Thoracic cavity: contains the lungs and mediastinal structures, including the heart.', 'Abdominal cavity: contains many digestive organs.', 'Pelvic cavity: contains the urinary bladder, internal reproductive organs and rectum.']
      },
      {
        heading: '5. Homeostasis and feedback',
        paragraphs: [
          'Homeostasis is the maintenance of a relatively stable internal environment despite changes inside or outside the body. It is dynamic: physiological variables fluctuate within ranges rather than remaining at one unchanging value.',
          'A typical homeostatic control system includes a receptor that detects a change, a control centre that evaluates information, and an effector that produces a response. Negative feedback counteracts the initial change and is the most common feedback pattern in the body.',
          'Positive feedback amplifies an initial change until a particular event is completed. It is less common and operates in specific processes, such as the amplification of uterine contractions during childbirth.'
        ],
        points: ['Negative feedback example: regulation of body temperature through responses that promote heat loss or heat conservation.', 'Positive feedback example: oxytocin-associated amplification of uterine contractions during labour.']
      }
    ],
    questions: [
      { question: 'What is the main difference between anatomy and physiology?', answer: 'Anatomy studies structures; physiology studies how those structures function.', explanation: 'The disciplines are complementary because structure and function are closely related.' },
      { question: 'Arrange these levels from simplest to most complex: organ, cell, tissue, organ system.', answer: 'Cell → tissue → organ → organ system.', explanation: 'Cells form tissues; tissues combine into organs; organs work together in organ systems.' },
      { question: 'In anatomical position, which direction do the palms face?', answer: 'Forward (anteriorly).', explanation: 'The standard position has the person upright, facing forward, with arms at the sides and palms facing forward.' },
      { question: 'Which plane divides the body into anterior and posterior portions?', answer: 'The frontal (coronal) plane.', explanation: 'The sagittal plane divides right and left; the transverse plane divides superior and inferior portions.' },
      { question: 'What is the usual effect of negative feedback?', answer: 'It counteracts the initial change and moves a regulated variable toward its normal range.', explanation: 'Negative feedback stabilises a system; it does not mean that the response is harmful or undesirable.' },
      { question: 'Give one example of a positive feedback process.', answer: 'The amplification of uterine contractions during childbirth.', explanation: 'The response reinforces the initial stimulus until the process reaches its endpoint.' }
    ],
    references: [
      { label: 'OpenStax — Anatomy and Physiology (free textbook)', url: 'https://openstax.org/subjects/anatomy-and-physiology' },
      { label: 'OpenStax — Anatomy and Physiology preface, scope and licensing information', url: 'https://openstax.org/books/anatomy-and-physiology/pages/preface' },
      { label: 'Uganda Health Professions Assessment Board — Curriculum Development and Management', url: 'https://uhpab.go.ug/curricula-development' },
      { label: 'UHPAB — June 2026 assessment timetable (official course titles)', url: 'https://uhpab.go.ug/wp-content/uploads/2026/05/JUNE-2026-UHPAB-ASSESSMENT-TIMETABLE.pdf' }
    ]
  };
  res.setHeader('Cache-Control', 'public, max-age=3600, stale-while-revalidate=86400');
  return res.type('html').send(renderPublicGuidePage(page));
});

app.get('/study-library', async (req, res, next) => {
  try {
    const catalogue = await getPublicSeoCatalogue();
    const esc = (value) => String(value || '').replace(/[&<>"']/g, (char) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[char]));
    const query = String(req.query.q || '').trim().slice(0, 100);
    const normalizedQuery = query.toLowerCase();
    const requestedPage = Math.max(1, Math.min(500, Number.parseInt(req.query.page, 10) || 1));
    const searchableUnits = catalogue.units.filter((unit) => unit.documentCount > 0);
    // Group documents once instead of filtering the entire document catalogue
    // for every unit (avoids O(units × documents) work on large catalogues).
    const documentsByUnit = new Map();
    for (const document of catalogue.documents) {
      const key = [document.courseId, document.semesterId, document.unitId].join('/');
      if (!documentsByUnit.has(key)) documentsByUnit.set(key, []);
      documentsByUnit.get(key).push(document);
    }
    const matchingUnits = searchableUnits.map((unit) => {
      const docs = documentsByUnit.get([unit.courseId, unit.semesterId, unit.id].join('/')) || [];
      const unitMatches = !normalizedQuery ||
        [unit.name, unit.courseName, unit.semesterName].some((value) =>
          String(value || '').toLowerCase().includes(normalizedQuery)
        );
      const matchingDocs = normalizedQuery
        ? docs.filter((document) => document.name.toLowerCase().includes(normalizedQuery))
        : docs;
      return { unit, docs: unitMatches ? docs : matchingDocs, matched: unitMatches || matchingDocs.length > 0 };
    }).filter((entry) => entry.matched);

    const pageSize = 50;
    const totalPages = Math.max(1, Math.ceil(matchingUnits.length / pageSize));
    const pageNumber = Math.min(requestedPage, totalPages);
    const pageUnits = matchingUnits.slice((pageNumber - 1) * pageSize, pageNumber * pageSize);
    const courseSummaries = catalogue.courses
      .filter((course) => course.unitCount > 0)
      .sort((a, b) => a.name.localeCompare(b.name));
    const courseLinks = courseSummaries.map((course) =>
      '<li><a href="/study-program/' + esc(course.slug) + '">' + esc(course.name) +
      '</a> <span>(' + course.unitCount + ' course units, ' + course.documentCount + ' listed resources)</span></li>'
    ).join('');
    const unitCards = pageUnits.map(({ unit, docs }) => {
      const visibleDocs = docs.slice(0, 40);
      const docsHtml = visibleDocs.map((document) =>
        '<li><span>' + esc(document.name) + '</span></li>'
      ).join('');
      const more = docs.length > visibleDocs.length
        ? '<p class="muted">Showing ' + visibleDocs.length + ' of ' + docs.length +
          ' matching resources. Open the course unit for the complete list.</p>'
        : '';
      return '<section class="unit"><h2><a href="/course-unit/' + esc(unit.courseSlug) + '/' +
        esc(unit.slug) + '">' + esc(unit.name) + '</a></h2>' +
        '<p class="muted">' + esc(unit.courseName) + ' · ' + esc(unit.semesterName) +
        ' · ' + docs.length + ' listed resources</p>' +
        (docsHtml ? '<ul>' + docsHtml + '</ul>' : '<p>No named resources are currently listed.</p>') +
        more + '</section>';
    }).join('');
    const pagination = Array.from({ length: totalPages }, (_, index) => {
      const number = index + 1;
      const href = '/study-library?' + (query ? 'q=' + encodeURIComponent(query) + '&' : '') + 'page=' + number;
      return number === pageNumber
        ? '<strong aria-current="page">' + number + '</strong>'
        : '<a href="' + href + '">' + number + '</a>';
    }).join(' ');
    const title = query
      ? 'Search results for ' + query + ' | MediDocs Uganda'
      : 'Uganda Health Sciences Study Library | MediDocs';
    const description = 'Search the MediDocs Uganda public catalogue of health-sciences programmes, course units and named study resources.';
    const base = (process.env.REACT_APP_SITE_URL || process.env.SITE_URL || 'https://medidocs.onrender.com').replace(/\/$/, '');
    const canonical = base + '/study-library';
    const body = '<header><h1>Uganda Health Sciences Study Library</h1>' +
      '<p>Browse programmes, course units and named study resources listed in the MediDocs catalogue. Public listings show resource titles and academic organisation only; access to files remains subject to availability and account permissions.</p>' +
      '<form method="get" action="/study-library"><label for="catalogue-search">Search programmes, course units or resource titles</label>' +
      '<div class="search-row"><input id="catalogue-search" name="q" type="search" maxlength="100" value="' + esc(query) +
      '" placeholder="e.g. anatomy, pharmacology, nursing"><button type="submit">Search catalogue</button>' +
      (query ? '<a href="/study-library">Clear</a>' : '') + '</div></form>' +
      '<p class="muted">' + catalogue.courses.length + ' programmes · ' + searchableUnits.length +
      ' course units with named resources · ' + catalogue.documents.length + ' listed resource titles</p></header>' +
      '<section><h2>Programmes</h2><ul>' + (courseLinks || '<li>Programme listings will appear when catalogue data is available.</li>') + '</ul></section>' +
      '<section><h2>' + (query ? 'Matching course units and resources' : 'Browse course units and resources') + '</h2>' +
      '<p class="muted">Page ' + pageNumber + ' of ' + totalPages + ' · ' + matchingUnits.length + ' matching course units</p>' +
      (unitCards || '<p>No catalogue entries match this search. Try a broader subject or programme name.</p>') +
      (totalPages > 1 ? '<nav class="pagination" aria-label="Catalogue pages">' + pagination + '</nav>' : '') + '</section>';
    const html = '<!doctype html><html lang="en-UG"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<title>' + esc(title) + '</title><meta name="description" content="' + esc(description) + '">' +
      '<meta name="robots" content="' + (query || pageNumber > 1 ? 'noindex,follow' : 'index,follow') + ',max-image-preview:large">' +
      '<link rel="canonical" href="' + esc(canonical) + '">' +
      '<meta name="google-adsense-account" content="ca-pub-9651439714273887">' +
      '<script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-9651439714273887" crossorigin="anonymous"></script>' +
      '<script type="application/ld+json">' + JSON.stringify({
        '@context': 'https://schema.org',
        '@type': 'CollectionPage',
        name: title,
        description,
        url: canonical,
        inLanguage: 'en-UG',
        isPartOf: { '@type': 'WebSite', name: 'MediDocs Uganda', url: base + '/' },
        mainEntity: {
          '@type': 'ItemList',
          numberOfItems: catalogue.documents.length,
          itemListElement: courseSummaries.slice(0, 100).map((course, index) => ({
            '@type': 'ListItem', position: index + 1,
            name: course.name,
            url: base + '/study-program/' + course.slug
          }))
        }
      }).replace(/</g, '\\u003c') + '</script>' +
      '<style>body{margin:0;background:#f8fafc;color:#172033;font:16px/1.6 system-ui,sans-serif}main{max-width:1050px;margin:auto;padding:2rem 1.25rem}h1{font-size:2rem;line-height:1.2}h2{font-size:1.25rem}.unit,main>section{background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:1rem 1.25rem;margin:1rem 0}.unit ul{padding-left:1.25rem}.muted{color:#64748b;font-size:.92rem}.search-row{display:flex;flex-wrap:wrap;gap:.5rem;margin-top:.4rem}.search-row input{flex:1;min-width:220px;padding:.7rem;border:1px solid #94a3b8;border-radius:8px}.search-row button{padding:.7rem 1rem;border:0;border-radius:8px;background:#047857;color:white;font-weight:600}.pagination{display:flex;flex-wrap:wrap;gap:.75rem;padding:1rem 0}a{color:#047857}a:focus-visible,button:focus-visible,input:focus-visible{outline:2px solid #0f766e;outline-offset:3px}@media(prefers-color-scheme:dark){body{background:#0f172a;color:#e2e8f0}.unit,main>section{background:#172033;border-color:#334155}.muted{color:#cbd5e1}.search-row input{background:#0f172a;color:#e2e8f0}}</style>' +
      '</head><body><main>' + body +
      '<p><a href="/study-materials-uganda">Health sciences study materials</a> · <a href="/courses">MediDocs study tools</a> · <a href="/about">About MediDocs</a></p>' +
      '</main></body></html>';
    res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=1800');
    return res.type('html').send(html);
  } catch (error) {
    console.error('[SEO] Public study library failed:', error?.message || error);
    return next(error);
  }
});

app.get('/study-program/:courseSlug', async (req, res, next) => {
  try {
    const catalogue = await getPublicSeoCatalogue();
    const course = catalogue.courses.find((item) => item.slug === req.params.courseSlug);
    if (!course) return next();
    const relatedUnits = catalogue.units.filter((unit) => unit.courseId === course.id).slice(0, 150);
    const page = {
      type: 'course',
      name: course.name,
      path: '/study-program/' + course.slug,
      courseName: course.name,
      courseSlug: course.slug,
      relatedUnits
    };
    res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=1800');
    return res.type('html').send(renderDynamicSeoPage(page, (process.env.REACT_APP_SITE_URL || process.env.SITE_URL || 'https://medidocs.onrender.com').replace(/\/$/, '')));
  } catch (error) {
    console.error('[SEO] Programme page failed:', error?.message || error);
    return next(error);
  }
});

app.get('/course-unit/:courseSlug/:unitSlug', async (req, res, next) => {
  try {
    const catalogue = await getPublicSeoCatalogue();
    const unit = catalogue.units.find((item) =>
      item.courseSlug === req.params.courseSlug && item.slug === req.params.unitSlug
    );
    if (!unit) return next();
    const relatedDocuments = catalogue.documents
      .filter((document) => document.courseId === unit.courseId &&
        document.semesterId === unit.semesterId && document.unitId === unit.id);
    const page = {
      type: 'unit',
      name: unit.name,
      path: '/course-unit/' + unit.courseSlug + '/' + unit.slug,
      courseName: unit.courseName,
      courseSlug: unit.courseSlug,
      semesterName: unit.semesterName,
      relatedDocuments
    };
    res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=1800');
    return res.type('html').send(renderDynamicSeoPage(page, (process.env.REACT_APP_SITE_URL || process.env.SITE_URL || 'https://medidocs.onrender.com').replace(/\/$/, '')));
  } catch (error) {
    console.error('[SEO] Course-unit page failed:', error?.message || error);
    return next(error);
  }
});


app.get('/study-document/:courseSlug/:unitSlug/:documentSlug', async (req, res, next) => {
  try {
    const catalogue = await getPublicSeoCatalogue();
    const document = catalogue.documents.find((item) =>
      item.courseSlug === req.params.courseSlug &&
      item.unitSlug === req.params.unitSlug &&
      item.slug === req.params.documentSlug
    );
    if (!document) return next();
    const page = {
      type: 'document',
      name: document.name,
      path: '/study-document/' + document.courseSlug + '/' + document.unitSlug + '/' + document.slug,
      courseName: document.courseName,
      courseSlug: document.courseSlug,
      unitName: document.unitName,
      unitSlug: document.unitSlug,
      semesterName: document.semesterName
    };
    res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=1800');
    return res.type('html').send(renderDynamicSeoPage(page, (process.env.REACT_APP_SITE_URL || process.env.SITE_URL || 'https://medidocs.onrender.com').replace(/\/$/, '')));
  } catch (error) {
    console.error('[SEO] Document page failed:', error?.message || error);
    return next(error);
  }
});

app.post('/api/admin/seed-uhpab', generalLimiter, (req, res) => {
  return res.status(410).json({
    success: false,
    retired: true,
    error: 'UHPAB seeding has been permanently retired.'
  });
});

app.get('/robots.txt', (req, res) => {
  const base = (process.env.REACT_APP_SITE_URL || process.env.SITE_URL || 'https://medidocs.onrender.com').replace(/\/$/, '');
  res.type('text/plain');
  res.setHeader('Cache-Control', 'public, max-age=3600');
  return res.send('User-agent: *\nAllow: /\nSitemap: ' + base + '/sitemap.xml\n');
});

app.get('/sitemap.xml', async (req, res) => {
  try {
    res.setHeader('Content-Type', 'application/xml');
    res.setHeader('Cache-Control', 'public, max-age=900, stale-while-revalidate=3600');

    const now = Date.now();
    if (sitemapCache.xml && now - sitemapCache.generatedAt < SITEMAP_CACHE_MS) {
      return res.send(sitemapCache.xml);
    }

    const xml = await generateSitemapXml();
    sitemapCache.xml = xml;
    sitemapCache.generatedAt = now;
    return res.send(xml);
  } catch (error) {
    console.error('[SITEMAP] Generation failed:', error?.message || error);
    res.setHeader('Content-Type', 'application/xml');
    return res.sendFile(path.join(__dirname, 'build', 'sitemap.xml'));
  }
});

app.get('*', generalLimiter, (req, res) => {
  res.sendFile(path.join(__dirname, 'build', 'index.html'));
});

const port = process.env.PORT || 4000;
app.listen(port, () => {
  console.log(`Server running on port ${port}`);
  scheduleFeaturedDocumentRotation();
});
