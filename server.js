const express = require('express');
const cors = require('cors');
const bodyParser = require('body-parser');
const path = require('path');
const rateLimit = require('express-rate-limit');
const app = express();

app.use(cors());
app.use(bodyParser.json());
app.use(express.static(path.join(__dirname, 'build')));

app.set('trust proxy', 1);

const PAYSTACK_SECRET_KEY = process.env.PAYSTACK_SECRET_KEY;
const GROQ_API_KEY = process.env.REACT_APP_OPENAI_API_KEY || process.env.GROQ_API_KEY;
const GROQ_MODEL = process.env.GROQ_MODEL || 'openai/gpt-oss-20b';
const GOOGLE_APPS_SCRIPT_URL = (process.env.GOOGLE_APPS_SCRIPT_URL || '').trim();
const GOOGLE_APPS_SCRIPT_SECRET = process.env.GOOGLE_APPS_SCRIPT_SECRET || '';
const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();

let paystackConfig = {
  publicKey: process.env.REACT_APP_PAYSTACK_PUBLIC_KEY || '',
  secretKey: PAYSTACK_SECRET_KEY || ''
};

const PAYSTACK_BASE_URL = 'https://api.paystack.co';
const PAYSTACK_VERIFY_PATH = '/transaction/verify';

const aiMemoryCache = new Map();
const AI_CACHE_MAX_ENTRIES = 10000;

// Short-lived admin profile cache prevents repeated Firestore reads/writes
// when the frontend checks administrator access during startup/navigation.
const adminProfileCache = new Map();
const ADMIN_PROFILE_CACHE_MS = 5 * 60 * 1000;

let adminDb = null;
let adminAuth = null;

try {
  const admin = require('firebase-admin');
  const { FieldValue } = admin.firestore;
  if (process.env.FIREBASE_SERVICE_ACCOUNT) {
    const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
    admin.initializeApp({
      credential: admin.credential.cert(serviceAccount)
    });
    adminDb = admin.firestore();
    adminAuth = admin.auth();
    console.log('Firebase Admin initialized successfully');
  } else {
    console.warn('Firebase Admin not initialized: FIREBASE_SERVICE_ACCOUNT missing');
  }
} catch (error) {
  console.error('Firebase Admin initialization error:', error);
}

const isConfiguredAdmin = (email) => Boolean(ADMIN_EMAIL && email && email.trim().toLowerCase() === ADMIN_EMAIL);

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

// Public aggregate only: never expose the private /users documents to browsers.
// Firestore can exhaust its daily quota; Firebase Auth provides a fallback that
// does not consume Firestore document/index reads.
const PUBLIC_USER_COUNT_CACHE_MS = 30 * 60 * 1000;
let publicUserCountCache = { value: null, cachedAt: 0 };

const countFirebaseAuthUsers = async () => {
  if (!adminAuth) throw new Error('Firebase Admin Auth is not configured');

  let totalUsers = 0;
  let pageToken;
  do {
    const page = await adminAuth.listUsers(1000, pageToken);
    totalUsers += page.users.length;
    pageToken = page.pageToken;
  } while (pageToken);

  return totalUsers;
};

app.get('/api/users/count', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');

  // Use Firebase Authentication first: listing users does not consume
  // Firestore document-read quota, which has been exhausted on this project.
  // This metric represents registered accounts; the homepage labels it
  // "Ugandan Students" because MediDocs is dedicated to Ugandan programmes.
  try {
    const totalUsers = await countFirebaseAuthUsers();
    publicUserCountCache = { value: totalUsers, cachedAt: Date.now() };
    return res.json({ success: true, totalUsers, source: 'firebase-auth' });
  } catch (authError) {
    console.warn('[USER COUNT] Firebase Auth count unavailable; trying Firestore:', authError?.message || authError);
  }

  try {
    if (!adminDb) throw new Error('Firestore Admin is not configured');
    const snapshot = await adminDb.collection('users').count().get();
    const totalUsers = Number(snapshot.data().count) || 0;
    publicUserCountCache = { value: totalUsers, cachedAt: Date.now() };
    return res.json({ success: true, totalUsers, source: 'firestore' });
  } catch (firestoreError) {
    console.error('[USER COUNT] Firebase Auth and Firestore counts failed:', firestoreError?.message || firestoreError);
    if (publicUserCountCache.value !== null) {
      return res.json({ success: true, totalUsers: publicUserCountCache.value, stale: true });
    }
    return res.status(503).json({ success: false, error: 'User count temporarily unavailable' });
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
    const cached = adminProfileCache.get(decodedToken.uid);
    if (cached && Date.now() - cached.cachedAt < ADMIN_PROFILE_CACHE_MS) {
      return res.json({ success: true, isAdmin: true, profile: cached.profile });
    }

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
      adminProfileCache.set(decodedToken.uid, { profile, cachedAt: Date.now() });
      return res.json({ success: true, isAdmin: true, profile });
    }

    const profile = getAdminProfile(decodedToken.uid, email, existing);
    const responseProfile = {
      ...profile,
      createdAt: existing.createdAt || profile.createdAt || null
    };

    // Cache the result. Do not write the profile on every status check.
    adminProfileCache.set(decodedToken.uid, {
      profile: responseProfile,
      cachedAt: Date.now()
    });

    res.json({ success: true, isAdmin: true, profile: responseProfile });
  } catch (error) {
    console.error('Admin status error:', error);
    res.status(500).json({ success: false, isAdmin: false, error: 'Unable to restore administrator access' });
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

const aiLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: 'Too many AI requests, please try again later.' }
});

app.use(generalLimiter);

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

  // The public-share page passes its metadata as base64-encoded JSON.
  // The actual thumbnail therefore lives in shareData.thumbnail, not in the
  // raw HTML source.
  const thumbnailMatch = html.match(/["']thumbnail["']\s*:\s*["']([^"']+)["']/i);
  const thumbnail = normalizeRemoteUrl(
    shareData?.thumbnail ||
    shareData?.thumbnail_url ||
    thumbnailMatch?.[1] ||
    ''
  );

  return {
    shareData,
    fileId,
    thumbnail
  };
};

const makeLargeThumbnailUrl = (thumbnailUrl) => {
  if (!thumbnailUrl) return '';
  return thumbnailUrl.replace(/&w=[^&]+&h=[^&]+&m=[^&]+.*$/i, '&w=1024&h=1024');
};

const fetchIcedrivePreview = async (shareUrl) => {
  const cached = icedrivePreviewCache.get(shareUrl);
  if (cached && Date.now() - cached.cachedAt < ICEDRIVE_PREVIEW_CACHE_MS) return cached.value;

  const shareResponse = await fetch(shareUrl, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; MediDocs/1.0; document-preview)',
      'Accept': 'text/html,application/xhtml+xml'
    },
    redirect: 'follow'
  });

  if (!shareResponse.ok) {
    throw new Error(`Icedrive share page returned HTTP ${shareResponse.status}`);
  }

  const canonicalShareUrl = isAllowedIcedriveShareUrl(shareResponse.url)
    ? shareResponse.url
    : shareUrl;

  // Icedrive's public-share API is session-aware. The public share page can
  // establish an anonymous Icedrive session/cookie even though no login is
  // required. Preserve that cookie for the follow-up API request; otherwise
  // Icedrive responds with HTTP 403.
  const shareCookie = getSetCookieHeader(shareResponse);
  const html = await shareResponse.text();
  const metadata = extractIcedriveShareMetadata(html);

  if (!metadata.fileId || !/^\d+$/.test(metadata.fileId)) {
    throw new Error(`Icedrive share did not expose a file ID (HTTP ${shareResponse.status}, final URL: ${canonicalShareUrl})`);
  }

  let directUrl = '';
  let thumbnailUrl = metadata.thumbnail;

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
        thumbnailUrl = found.thumbnail || thumbnailUrl;
      } catch {
        const directMatch = responseText.match(/["']download_url["']\s*:\s*["']([^"']+)["']/i);
        const thumbnailResponseMatch = responseText.match(/["']thumbnail["']\s*:\s*["']([^"']+)["']/i);
        directUrl = takeIcedriveDirectUrl(directMatch?.[1]) || directUrl;
        thumbnailUrl = normalizeRemoteUrl(thumbnailResponseMatch?.[1] || thumbnailUrl);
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

// Receives sanitized browser-side Cloudinary failures so they are visible in Render logs.// Never send secrets, tokens, the upload preset, or full Cloudinary URLs here.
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

  res.setHeader(
    'Content-Disposition',
    (download ? 'attachment' : 'inline') +
      '; filename="' + finalFilename.replace(/"/g, '\\"') + '"'
  );
  res.setHeader('Cache-Control', 'private, max-age=300');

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
  res.setHeader(
    'Content-Disposition',
    (download ? 'attachment' : 'inline') +
      '; filename="' + finalFilename.replace(/"/g, '\\"') + '"'
  );
  res.setHeader('Cache-Control', 'private, max-age=300');

  stream.pipe(res);
};

app.get('/api/document/content', async (req, res) => {
  const sourceUrl = String(req.query.url || '').trim();
  const filenameHint = getSafeFilename(req.query.filename || '', 'document');
  const download = String(req.query.download || '') === '1';
  const provider = getCloudProvider(sourceUrl);

  if (!sourceUrl || !provider) {
    return res.status(400).json({
      success: false,
      error: 'Only supported public cloud-drive document links can be opened here.'
    });
  }

  try {
    const rangeHeader = String(req.headers.range || '');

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

      if (!response.ok) {
        throw new Error('Icedrive file returned HTTP ' + response.status);
      }

      return await streamWebResponseToExpress(response, res, {
        filename: filenameHint !== 'document' ? filenameHint : resolved.fileName,
        download,
        fallbackMime: mimeTypeFromFilename(resolved.fileName || filenameHint)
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

      return await streamWebResponseToExpress(response, res, {
        filename: filenameHint !== 'document' ? filenameHint : upstreamFilename,
        download,
        fallbackMime: mimeTypeFromFilename(filenameHint)
      });
    }

    if (provider === 'dropbox') {
      const targetUrl = buildDropboxSourceUrl(sourceUrl);
      const response = await fetch(targetUrl, {
        headers: {
          'User-Agent': 'MediDocs/1.0 full-document-proxy',
          'Accept': '*/*',
          ...(rangeHeader ? { Range: rangeHeader } : {})
        },
        redirect: 'follow'
      });

      if (!response.ok) throw new Error('Dropbox returned HTTP ' + response.status);

      const contentType = String(response.headers.get('content-type') || '').toLowerCase();
      if (contentType.includes('text/html')) {
        throw new Error('Dropbox returned its share page instead of the file. Use a public share that permits downloading.');
      }

      return await streamWebResponseToExpress(response, res, {
        filename: filenameHint,
        download,
        fallbackMime: mimeTypeFromFilename(filenameHint)
      });
    }

    if (provider === 'onedrive') {
      const targetUrl = buildOneDriveSourceUrl(sourceUrl);
      const response = await fetch(targetUrl, {
        headers: {
          'User-Agent': 'MediDocs/1.0 full-document-proxy',
          'Accept': '*/*',
          ...(rangeHeader ? { Range: rangeHeader } : {})
        },
        redirect: 'follow'
      });

      if (!response.ok) throw new Error('OneDrive returned HTTP ' + response.status);

      const contentType = String(response.headers.get('content-type') || '').toLowerCase();
      if (contentType.includes('text/html')) {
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

    const contentType = String(response.headers.get('content-type') || '').toLowerCase();
    if (contentType.includes('text/html')) {
      throw new Error('This cloud URL returned a web page instead of the document file. Store the provider download/share URL for a public file.');
    }

    return await streamWebResponseToExpress(response, res, {
      filename: filenameHint,
      download,
      fallbackMime: mimeTypeFromFilename(filenameHint)    });
  } catch (error) {
    console.error('[DOCUMENT] Full cloud document request failed:', {
      provider,
      url: sourceUrl,
      error: error?.message || String(error)
    });

    return res.status(502).json({
      success: false,
      provider,
      error: error?.message || 'Unable to retrieve the full document from the cloud provider.'
    });
  }
});

app.post('/api/debug/cloudinary', (req, res) => {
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

const escapeHtml = (value) => {
  if (typeof value !== 'string') return '';
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\"/g, '&quot;').replace(/'/g, '&#39;');
};

const toDate = (value) => {
  if (!value) return null;
  if (typeof value.toDate === 'function') return value.toDate();
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

const resourceIndexCache = { data: null, cachedAt: 0 };
const RESOURCE_INDEX_CACHE_MS = 10 * 60 * 1000;
const RESOURCE_INDEX_FAILURE_BACKOFF_MS = 5 * 60 * 1000;
let resourceIndexFailureAt = 0;
let resourceIndexFailureError = null;
// Prevent several users hitting the first-load cache miss from launching
// identical Firestore hierarchy scans at the same time.
let resourceIndexRefreshPromise = null;
const homepageResourceIndexCache = { data: null, cachedAt: 0 };
let homepageResourceIndexRefreshPromise = null;

async function buildResourceIndex() {
  if (!adminDb) throw new Error('Firebase Admin SDK is not initialized');

  // Build the index with collection-group reads instead of walking every
  // course -> semester -> unit -> documents branch. Firebase Admin bypasses
  // client security rules, while these queries drastically reduce read count.
  const [coursesSnapshot, semestersSnapshot, unitsSnapshot, documentsSnapshot] = await Promise.all([
    adminDb.collection('RESOURCES_STUDYPEDIA').get(),
    adminDb.collectionGroup('semesters').get(),
    adminDb.collectionGroup('courseunits').get(),
    adminDb.collectionGroup('documents').get()
  ]);

  const courseNames = new Map(
    coursesSnapshot.docs.map((item) => [
      item.id,
      item.data()?.name || item.id
    ])
  );

  const semesterNames = new Map();
  for (const item of semestersSnapshot.docs) {
    const parts = item.ref.path.split('/');
    const courseId = parts[1] || item.data()?.courseId || '';
    const semesterId = parts[3] || item.id;
    semesterNames.set(
      `${courseId}/${semesterId}`,
      item.data()?.name || item.id
    );
  }

  const unitNames = new Map();
  for (const item of unitsSnapshot.docs) {
    const parts = item.ref.path.split('/');
    const courseId = parts[1] || item.data()?.courseId || '';
    const semesterId = parts[3] || item.data()?.semesterId || '';
    const unitId = parts[5] || item.id;
    unitNames.set(
      `${courseId}/${semesterId}/${unitId}`,
      item.data()?.name || item.id
    );
  }

  const toMillis = (value) => {
    if (!value) return 0;
    if (typeof value.toMillis === 'function') return value.toMillis();
    if (typeof value.toDate === 'function') return value.toDate().getTime();
    const parsed = new Date(value).getTime();
    return Number.isFinite(parsed) ? parsed : 0;
  };

  const allDocuments = documentsSnapshot.docs.map((document) => {
    const data = document.data() || {};
    const parts = document.ref.path.split('/');

    const courseId = parts[1] || data.courseId || '';
    const semesterId = parts[3] || data.semesterId || '';
    const unitId = parts[4] === 'courseunits' ? parts[5] : (data.unitId || null);

    const courseName =
      data.courseName ||
      data.course ||
      courseNames.get(courseId) ||
      courseId;

    const semesterName =
      data.semesterName ||
      semesterNames.get(`${courseId}/${semesterId}`) ||
      semesterId;

    const unitName = unitId
      ? (
          data.unitName ||
          unitNames.get(`${courseId}/${semesterId}/${unitId}`) ||
          unitId
        )
      : null;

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

  const semesterIds = new Set(allDocuments.map(d => d.semesterId).filter(Boolean));
  const unitIds = new Set(allDocuments.map(d => d.unitId).filter(Boolean));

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
    courseCounts,
    totalDocuments: data.length,
    totalCourses: courseCounts.length,
    totalSemesters: semesterIds.size,
    totalUnits: unitIds.size,
    generatedAt: new Date().toISOString()
  };
}

// Homepage requests need only a small set of cards. Avoid scanning every course,
// semester, unit and document collection on each cold start; this small index
// uses at most a few dozen document reads and has its own cache.
async function buildHomepageResourceIndex(limit = 10) {
  if (!adminDb) throw new Error('Firebase Admin SDK is not initialized');
  const requested = Math.max(1, Math.min(50, Number(limit) || 10));
  // A failure in either bounded query should not hide documents returned by the other.
  const queryResults = await Promise.allSettled([
    adminDb.collectionGroup('documents').where('time', '==', 'latest').limit(Math.max(requested, 20)).get(),
    adminDb.collectionGroup('documents').orderBy('createdAt', 'desc').limit(Math.max(requested, 50)).get()
  ]);
  const successfulSnapshots = queryResults
    .filter((result) => result.status === 'fulfilled')
    .map((result) => result.value);
  if (successfulSnapshots.length === 0) {
    throw queryResults.find((result) => result.status === 'rejected')?.reason || new Error('Homepage document queries failed');
  }
  const unique = new Map();
  successfulSnapshots.flatMap((snapshot) => snapshot.docs).forEach((document) => {
    if (document.data()?.status === 'deleted') return;
    const data = document.data() || {};
    const parts = document.ref.path.split('/');
    const createdAt = data.createdAt;
    const createdAtMillis = createdAt && typeof createdAt.toMillis === 'function'
      ? createdAt.toMillis()
      : createdAt && typeof createdAt.toDate === 'function'
        ? createdAt.toDate().getTime()
        : new Date(createdAt || 0).getTime() || 0;
    unique.set(document.ref.path, {
      id: document.id,
      ...data,
      courseId: data.courseId || parts[1] || '',
      courseName: data.courseName || data.course || parts[1] || '',
      semesterId: data.semesterId || parts[3] || '',
      semesterName: data.semesterName || parts[3] || '',
      unitId: data.unitId || (parts[5] === 'courseunits' ? parts[6] : ''),
      unitName: data.unitName || (parts[5] === 'courseunits' ? parts[6] : ''),
      fullPath: document.ref.path,
      createdAtDate: createdAtMillis ? new Date(createdAtMillis).toISOString() : null
    });
  });
  const data = [...unique.values()].sort((a, b) => {
    if (a.time === 'latest' && b.time !== 'latest') return -1;
    if (a.time !== 'latest' && b.time === 'latest') return 1;
    return new Date(b.createdAtDate || 0).getTime() - new Date(a.createdAtDate || 0).getTime();
  }).slice(0, requested);
  const courseCounts = Object.values(data.reduce((counts, item) => {
    const key = item.courseId || item.courseName || 'Other';
    if (!counts[key]) counts[key] = { courseId: key, courseName: item.courseName || key, count: 0 };
    counts[key].count += 1;
    return counts;
  }, {}));
  return { success: true, data, courseCounts, totalDocuments: null, partial: true, generatedAt: new Date().toISOString() };
}

// Aggregate counts are cached in-process to prevent every dashboard/homepage
// request from issuing another Firestore aggregation query. Keep the last known
// count available during quota incidents rather than returning a misleading zero.
const RESOURCE_COUNT_CACHE_MS = 30 * 60 * 1000;
let resourceCountCache = { value: null, cachedAt: 0 };

app.get('/api/resources/count', async (req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=1800');

  const cachedCountIsFresh = resourceCountCache.value !== null &&
    Date.now() - resourceCountCache.cachedAt < RESOURCE_COUNT_CACHE_MS;
  if (cachedCountIsFresh) {
    return res.json({ success: true, totalDocuments: resourceCountCache.value, cached: true });
  }

  // The full resource index may already have been built for the admin panel.
  // Reuse its authoritative total when available, without an extra Firestore read.
  if (resourceIndexCache.data &&
      Number.isFinite(Number(resourceIndexCache.data.totalDocuments)) &&
      Number(resourceIndexCache.data.totalDocuments) >= 0 &&
      Date.now() - resourceIndexCache.cachedAt < RESOURCE_INDEX_CACHE_MS) {
    const totalDocuments = Number(resourceIndexCache.data.totalDocuments);
    resourceCountCache = { value: totalDocuments, cachedAt: Date.now() };
    return res.json({ success: true, totalDocuments, cached: true, source: 'resource-index' });
  }

  try {
    if (!adminDb) throw new Error('Firebase Admin is not configured');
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

    // Serve stale data on quota/network outages if a previous count exists.
    if (resourceCountCache.value !== null) {
      return res.json({
        success: true,
        totalDocuments: resourceCountCache.value,
        cached: true,
        stale: true,
        quotaExceeded
      });
    }

    // If no count has been cached yet, an already loaded resource index is still
    // preferable to reporting 0 when the database is temporarily unavailable.
    const indexedCount = Number(resourceIndexCache.data?.totalDocuments);
    if (resourceIndexCache.data?.success && Number.isFinite(indexedCount) && indexedCount >= 0) {
      resourceCountCache = { value: indexedCount, cachedAt: Date.now() };
      return res.json({ success: true, totalDocuments: indexedCount, cached: true, stale: true, source: 'resource-index' });
    }

    return res.status(quotaExceeded ? 503 : 503).json({
      success: false,
      quotaExceeded,
      totalDocuments: null,
      error: quotaExceeded ? 'Firestore quota temporarily exceeded; no cached count is available yet' : 'Resource count temporarily unavailable'
    });
  }
});

// Persist generated thumbnails through Firebase Admin. Client Firestore rules intentionally
// restrict resource writes to admins, so first-open thumbnail generation must not use updateDoc.
const thumbnailPersistLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false
});

app.post('/api/resources/thumbnail', thumbnailPersistLimiter, async (req, res) => {
  try {
    if (!adminDb) {
      return res.status(503).json({ success: false, error: 'Firebase Admin is not configured on the server' });
    }

    const documentPath = String(req.body?.documentPath || '').trim();
    const thumbnailUrl = String(req.body?.thumbnailUrl || '').trim();
    const allowedPath = /^RESOURCES_STUDYPEDIA\/[^/]+\/semesters\/[^/]+\/courseunits\/[^/]+\/documents\/[^/]+$/;

    if (!allowedPath.test(documentPath)) {
      return res.status(400).json({ success: false, error: 'Invalid resource document path' });
    }

    let parsedUrl;
    try {
      parsedUrl = new URL(thumbnailUrl);
    } catch {
      return res.status(400).json({ success: false, error: 'Invalid thumbnail URL' });
    }

    const expectedCloudName = String(process.env.REACT_APP_CLOUDINARY_CLOUD_NAME || '').trim();
    const expectedCloudinaryPath = expectedCloudName ? `/${expectedCloudName}/image/upload/` : null;
    if (
      parsedUrl.protocol !== 'https:' ||
      parsedUrl.hostname !== 'res.cloudinary.com' ||
      parsedUrl.username ||
      parsedUrl.password ||
      !expectedCloudinaryPath ||
      !parsedUrl.pathname.startsWith(expectedCloudinaryPath)
    ) {
      return res.status(400).json({ success: false, error: 'Thumbnail URL must belong to the configured Cloudinary account' });
    }

    const resourceRef = adminDb.doc(documentPath);
    const resourceSnapshot = await resourceRef.get();
    if (!resourceSnapshot.exists) {
      return res.status(404).json({ success: false, error: 'Resource document not found' });
    }

    const existingThumbnail = resourceSnapshot.get('thumbnailUrl');
    if (existingThumbnail) {
      return res.json({ success: true, thumbnailUrl: existingThumbnail, skipped: true });
    }

    await resourceRef.update({ thumbnailUrl, thumbnailUpdatedAt: new Date().toISOString() });

    // Force the next resource-index request to include the newly saved thumbnail.
    resourceIndexCache.cachedAt = 0;
    homepageResourceIndexCache.cachedAt = 0;

    return res.json({ success: true, thumbnailUrl });
  } catch (error) {
    console.error('[THUMBNAIL] Failed to persist generated thumbnail:', error?.message || error);
    return res.status(500).json({ success: false, error: 'Unable to save thumbnail metadata' });
  }
});

app.get('/api/resources/index', async (req, res) => {
  const limit = Math.max(1, Math.min(10000, Number(req.query.limit) || 50));
  const forceHomepageRefresh = req.query.refresh === '1' && limit <= 50;
  if (limit <= 50) {
    try {
      if (!forceHomepageRefresh && homepageResourceIndexCache.data && Date.now() - homepageResourceIndexCache.cachedAt < RESOURCE_INDEX_CACHE_MS) {
        return res.json({ ...homepageResourceIndexCache.data, data: homepageResourceIndexCache.data.data.slice(0, limit) });
      }
      if (resourceIndexFailureAt && Date.now() - resourceIndexFailureAt < RESOURCE_INDEX_FAILURE_BACKOFF_MS) {
        if (homepageResourceIndexCache.data) return res.json({ ...homepageResourceIndexCache.data, stale: true, data: homepageResourceIndexCache.data.data.slice(0, limit) });
        if (resourceIndexCache.data) return res.json({ ...resourceIndexCache.data, stale: true, data: resourceIndexCache.data.data.slice(0, limit) });
        return res.status(503).json({ success: false, quotaExceeded: true, error: resourceIndexFailureError || 'Resource index temporarily unavailable', data: [], courseCounts: [], totalDocuments: null, partial: true });
      }
      if (!homepageResourceIndexRefreshPromise) {
        homepageResourceIndexRefreshPromise = buildHomepageResourceIndex(limit)
          .then((result) => {
            homepageResourceIndexCache.data = result;
            homepageResourceIndexCache.cachedAt = Date.now();
            console.info('[RESOURCES] Homepage resource index refreshed:', { documents: result.data.length });
            return result;
          })
          .finally(() => { homepageResourceIndexRefreshPromise = null; });
      }
      const result = await homepageResourceIndexRefreshPromise;
      return res.json({ ...result, data: result.data.slice(0, limit) });
    } catch (error) {
      console.error('[RESOURCES] Homepage resource index failed:', { code: error?.code, message: error?.message });
      if (error?.code === 8 || String(error?.message || '').includes('RESOURCE_EXHAUSTED') || String(error?.message || '').includes('Quota exceeded')) {
        resourceIndexFailureAt = Date.now();
        resourceIndexFailureError = 'Firestore quota temporarily exceeded';
      }
      if (homepageResourceIndexCache.data) return res.json({ ...homepageResourceIndexCache.data, stale: true, data: homepageResourceIndexCache.data.data.slice(0, limit) });
      if (resourceIndexCache.data) return res.json({ ...resourceIndexCache.data, stale: true, data: resourceIndexCache.data.data.slice(0, limit) });
      return res.status(503).json({ success: false, quotaExceeded: true, error: 'Homepage resources temporarily unavailable', data: [], courseCounts: [], totalDocuments: null, partial: true });
    }
  }
  try {
    if (resourceIndexCache.data && Date.now() - resourceIndexCache.cachedAt < RESOURCE_INDEX_CACHE_MS) {
      return res.json({ ...resourceIndexCache.data, data: resourceIndexCache.data.data.slice(0, limit) });
    }

    if (resourceIndexFailureAt && Date.now() - resourceIndexFailureAt < RESOURCE_INDEX_FAILURE_BACKOFF_MS) {
      if (resourceIndexCache.data) {
        return res.json({ ...resourceIndexCache.data, stale: true, data: resourceIndexCache.data.data.slice(0, limit) });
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
    return res.json({ ...result, data: result.data.slice(0, limit) });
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
        ...resourceIndexCache.data,
        stale: true,
        data: resourceIndexCache.data.data.slice(0, limit)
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

app.get('/api/daily-report-data', async (req, res) => {
  try {
    if (!adminDb) return res.status(503).json({ success: false, error: 'Reporting database is not available' });
    const now = new Date();
    const previous24Hours = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const date = new Intl.DateTimeFormat('en-UG', { timeZone: 'Africa/Kampala', year: 'numeric', month: 'long', day: 'numeric' }).format(now);
    const [usersSnapshot, paymentsSnapshot] = await Promise.all([adminDb.collection('users').get(), adminDb.collection('payments').get()]);
    const users = usersSnapshot.docs.map(doc => doc.data());
    const payments = paymentsSnapshot.docs.map(doc => doc.data());
    const newUsers = users.filter(user => { const createdAt = toDate(user.createdAt); return createdAt && createdAt >= previous24Hours && createdAt <= now; }).length;
    const activeSubscriptions = users.filter(user => (user.role === 'admin' && user.accessLevel === 'permanent') || (user.subscriptionStatus === 'active' && user.subscriptionApproved === true)).length;
    const expiredSubscriptions = users.filter(user => { if (user.role === 'admin' && user.accessLevel === 'permanent') return false; const expiry = toDate(user.subscriptionExpiry); return Boolean(expiry && expiry <= now && user.subscriptionApproved === true); }).length;
    const bannedAccounts = users.filter(user => user.banned === true).length;
    const recentPayments = payments.filter(payment => { const createdAt = toDate(payment.createdAt); return createdAt && createdAt >= previous24Hours && createdAt <= now; });
    const approvedPayments = recentPayments.filter(payment => payment.status === 'approved' || payment.status === 'success').length;
    const declinedPayments = recentPayments.filter(payment => payment.status === 'declined').length;
    const memory = process.memoryUsage();
    res.json({ success: true, date, period: 'Last 24 hours', newUsers, totalUsers: users.length, activeSubscriptions, expiredSubscriptions, bannedAccounts, paymentsReceived: recentPayments.length, approvedPayments, declinedPayments, application: { uptimeSeconds: Math.round(process.uptime()), nodeVersion: process.version, memoryRssMb: Number((memory.rss / 1024 / 1024).toFixed(1)), heapUsedMb: Number((memory.heapUsed / 1024 / 1024).toFixed(1)) }, httpRequests: 'Not tracked', p95Latency: 'Not tracked', cpuUsage: 'Not tracked', memoryUsage: `${(memory.rss / 1024 / 1024).toFixed(1)} MB RSS` });
  } catch (error) {
    console.error('Daily report data error:', error);
    res.status(500).json({ success: false, error: 'Unable to generate daily report data' });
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
    const { reference } = req.body;
    const safeReference = sanitizePaystackReference(reference);
    if (!safeReference) return res.status(400).json({ success: false, error: 'Invalid reference format' });
    const verifyUrl = `${PAYSTACK_BASE_URL}${PAYSTACK_VERIFY_PATH}/${encodeURIComponent(safeReference)}`;
    const response = await fetch(verifyUrl, { method: 'GET', headers: { 'Authorization': `Bearer ${paystackConfig.secretKey}` } });
    const data = await response.json();
    if (data.status && data.data && data.data.status === 'success') res.json({ success: true, data: data.data });
    else res.json({ success: false, error: data.message || 'Payment verification failed' });
  } catch (error) {
    console.error('Paystack verify error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

app.post('/api/paystack/webhook', paystackLimiter, (req, res) => {
  const payload = req.body;
  console.log('Paystack webhook received:', payload);
  if (payload.event === 'charge.success') console.log('Payment successful:', payload.data);
  res.status(200).send('OK');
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
    if (!publicKey && !secretKey) return res.status(400).json({ success: false, error: 'At least one key is required' });    const updateData = { updatedAt: new Date().toISOString() };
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
    const { messages } = req.body;
    if (!messages || !Array.isArray(messages)) return res.status(400).json({ success: false, error: 'Messages array is required' });
    const cacheKey = messages.map(m => `${m.role}:${m.content}`).join('|');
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

app.post('/api/notify/email', generalLimiter, async (req, res) => {
  try {
    const { to, subject, message, eventType, userEmail, userName } = req.body;
    if (!to || !subject || !message) return res.status(400).json({ success: false, error: 'Missing required fields: to, subject, message' });
    const allowedRecipients = ['kaigwaakram123@gmail.com', ADMIN_EMAIL].filter(Boolean);
    if (!allowedRecipients.includes(to)) return res.status(400).json({ success: false, error: 'Recipient not allowed' });
    if (!GOOGLE_APPS_SCRIPT_URL || !GOOGLE_APPS_SCRIPT_SECRET) return res.status(503).json({ success: false, error: 'Google email service is not configured on the server.' });
    const response = await fetch(GOOGLE_APPS_SCRIPT_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'sendEmail', secret: GOOGLE_APPS_SCRIPT_SECRET, to, subject, message, eventType: eventType || '', userEmail: userEmail || '', userName: userName || '' }) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.success !== true) { console.error('Google Apps Script email error:', response.status, data); return res.status(502).json({ success: false, error: data.error || 'Failed to send email via Google Apps Script' }); }
    res.json({ success: true, message: 'Email sent successfully', data });
  } catch (error) {
    console.error('Email send error:', error);
    res.status(502).json({ success: false, error: 'Unable to reach Google email service' });
  }
});

/* ============================================================
   AUTO-FLASHCARD GENERATION SYSTEM
   Generates AI-powered flashcards and saves them to Firestore.
   Old flashcards (older than 7 days) are auto-deleted.
   Call POST /api/admin/generate-flashcards with admin auth.
   ============================================================ */
const FLASHCARD_TOPICS = [
  'Medical terminology prefixes and suffixes',
  'Cardiac cycle phases and heart sounds',
  'Cranial nerves and their functions',
  'Acid-base balance and ABG interpretation',
  'Drug classifications and mechanisms',
  'Embryology stages and germ layers',
  'Immune system cells and antibodies',
  'Renal physiology and nephron function',
  'Respiratory volumes and capacities',
  'Skeletal muscle anatomy and contraction'
];

const generateFlashcardsWithAI = async (topic) => {
  const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${GROQ_API_KEY}`
    },
    body: JSON.stringify({
      model: GROQ_MODEL,
      messages: [
        {
          role: 'system',
          content: 'You are a medical education expert creating flashcards for Ugandan medical and nursing students. Write clear Q&A pairs.'
        },
        {
          role: 'user',
          content: `Create 8 flashcards about "${topic}" for Ugandan medical and nursing students. Each flashcard needs a question/front and answer/back. Format as JSON with fields: cards (array of {front, back}).`
        }
      ],
      max_tokens: 1500,
      temperature: 0.7
    })
  });

  const data = await response.json();
  if (!data.choices || !data.choices.length) return null;

  const aiText = data.choices[0].message.content;
  let cardsData;
  try {
    cardsData = JSON.parse(aiText);
  } catch (e) {
    const jsonMatch = aiText.match(/```json\s*([\s\S]*?)\s*```/);
    if (jsonMatch) {
      cardsData = JSON.parse(jsonMatch[1]);
    } else {
      cardsData = { cards: aiText.split('\n').filter(l => l.trim()).map(l => ({ front: l.trim(), back: 'See notes' })) };
    }
  }

  return cardsData.cards || cardsData;
};

const runFlashcardGeneration = async () => {
  if (!adminDb || !GROQ_API_KEY) {
    console.error('[FLASHCARDS] Admin DB or GROQ API key not configured');
    return { success: false, generated: 0, deleted: 0 };
  }

  // Delete flashcards older than 7 days
  const sevenDaysAgo = new Date();
  sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);

  const oldSnapshot = await adminDb.collection('flashcards')
    .where('createdAt', '<', sevenDaysAgo)
    .get();

  const deletePromises = oldSnapshot.docs.map(doc =>
    adminDb.collection('flashcards').doc(doc.id).delete()
  );
  await Promise.all(deletePromises);
  const deletedCount = oldSnapshot.docs.length;

  // Generate new flashcards
  const selectedTopics = FLASHCARD_TOPICS.sort(() => 0.5 - Math.random()).slice(0, 5);
  const generatedCards = [];

  for (const topic of selectedTopics) {
    try {
      const cards = await generateFlashcardsWithAI(topic);
      if (!cards) continue;

      for (const card of cards) {
        const docRef = await adminDb.collection('flashcards').add({
          front: card.front || '',
          back: card.back || '',
          topic: topic,
          category: 'Medical Education',
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
          source: 'ai-generated',
          aiGenerated: true
        });
        generatedCards.push({ id: docRef.id, ...card });
      }
    } catch (err) {
      console.error('[FLASHCARDS] Failed to generate:', topic, err);
    }
  }

  console.log(`[FLASHCARDS] Auto-generation complete: ${generatedCards.length} generated, ${deletedCount} deleted`);
  return { success: true, generated: generatedCards.length, deleted: deletedCount };
};

/* ============================================================
   AUTO-QUIZ GENERATION SYSTEM
   Generates AI-powered quiz questions and saves them to Firestore.
   Old quizzes (older than 7 days) are auto-deleted.
   Call POST /api/admin/generate-quizzes with admin auth.
   ============================================================ */
const QUIZ_TOPICS = [
  'Cardiovascular system anatomy and physiology',
  'Respiratory system diseases and management',
  'Pharmacology: antibiotics and antivirals',
  'Pediatrics: growth and development milestones',
  'Obstetrics and gynecology basics',
  'Surgery: wound healing and suturing',
  'Pathology: inflammation and neoplasia',
  'Pharmacology: cardiovascular drugs',
  'Neurology: stroke and seizure management',
  'Endocrinology: thyroid and adrenal disorders'
];

const generateQuizWithAI = async (topic) => {
  const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${GROQ_API_KEY}`
    },
    body: JSON.stringify({
      model: GROQ_MODEL,
      messages: [
        {
          role: 'system',
          content: 'You are a medical education expert creating quiz questions for Ugandan medical and nursing students.'
        },
        {
          role: 'user',
          content: `Create 10 multiple-choice quiz questions about "${topic}" for Ugandan medical and nursing students. Each question needs: question text, 4 options (A-D), correct answer letter (0-3), and category. Format as JSON with fields: title, questions (array of {question, options: [4 strings], answerIndex: 0-3, category}).`
        }
      ],
      max_tokens: 2000,
      temperature: 0.7
    })
  });

  const data = await response.json();
  if (!data.choices || !data.choices.length) return null;

  const aiText = data.choices[0].message.content;
  let quizData;
  try {
    quizData = JSON.parse(aiText);
  } catch (e) {
    const jsonMatch = aiText.match(/```json\s*([\s\S]*?)\s*```/);
    if (jsonMatch) {
      quizData = JSON.parse(jsonMatch[1]);
    } else {
      quizData = { title: topic, questions: [] };
    }
  }

  return quizData;
};

const runQuizGeneration = async () => {
  if (!adminDb || !GROQ_API_KEY) {
    console.error('[QUIZZES] Admin DB or GROQ API key not configured');
    return { success: false, generated: 0, deleted: 0 };
  }

  // Delete quizzes older than 7 days
  const sevenDaysAgo = new Date();
  sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);

  const oldSnapshot = await adminDb.collection('quizzes')
    .where('createdAt', '<', sevenDaysAgo)
    .get();

  const deletePromises = oldSnapshot.docs.map(doc =>
    adminDb.collection('quizzes').doc(doc.id).delete()
  );
  await Promise.all(deletePromises);
  const deletedCount = oldSnapshot.docs.length;

  // Generate new quizzes
  const selectedTopics = QUIZ_TOPICS.sort(() => 0.5 - Math.random()).slice(0, 5);
  const generatedQuizzes = [];

  for (const topic of selectedTopics) {
    try {
      const quizData = await generateQuizWithAI(topic);
      if (!quizData) continue;

      const quizDoc = {
        title: quizData.title || topic,
        questions: quizData.questions || [],
        category: 'Medical Education',
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        source: 'ai-generated',
        aiGenerated: true
      };

      const docRef = await adminDb.collection('quizzes').add(quizDoc);
      generatedQuizzes.push({ id: docRef.id, ...quizDoc });
    } catch (err) {
      console.error('[QUIZZES] Failed to generate:', topic, err);
    }
  }

  console.log(`[QUIZZES] Auto-generation complete: ${generatedQuizzes.length} generated, ${deletedCount} deleted`);
  return { success: true, generated: generatedQuizzes.length, deleted: deletedCount };
};

// Weekly timers for flashcards and quizzes (run every 7 days)
const WEEKLY_MS = 7 * 24 * 60 * 60 * 1000;
setInterval(runFlashcardGeneration, WEEKLY_MS);
setInterval(runQuizGeneration, WEEKLY_MS);
console.log('[FLASHCARDS/QUIZZES] Weekly generation timers started');

app.post('/api/admin/generate-flashcards', generalLimiter, async (req, res) => {
  try {
    if (!adminAuth || !adminDb) {
      return res.status(503).json({ success: false, error: 'Admin SDK not configured' });
    }

    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token) {
      return res.status(401).json({ success: false, error: 'Missing authorization token' });
    }

    let decodedToken;
    try {
      decodedToken = await adminAuth.verifyIdToken(token);
    } catch (error) {
      return res.status(401).json({ success: false, error: 'Invalid authentication token' });
    }

    const email = (decodedToken.email || '').trim().toLowerCase();
    if (email !== ADMIN_EMAIL.toLowerCase()) {
      return res.status(403).json({ success: false, error: 'Admin access required' });
    }

    if (!GROQ_API_KEY) {
      return res.status(503).json({ success: false, error: 'AI service is not configured' });
    }

    const result = await runFlashcardGeneration();
    res.json(result);
  } catch (error) {
    console.error('[FLASHCARDS-GEN] Error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

app.post('/api/admin/generate-quizzes', generalLimiter, async (req, res) => {
  try {
    if (!adminAuth || !adminDb) {
      return res.status(503).json({ success: false, error: 'Admin SDK not configured' });
    }

    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token) {
      return res.status(401).json({ success: false, error: 'Missing authorization token' });
    }

    let decodedToken;
    try {
      decodedToken = await adminAuth.verifyIdToken(token);
    } catch (error) {
      return res.status(401).json({ success: false, error: 'Invalid authentication token' });
    }

    const email = (decodedToken.email || '').trim().toLowerCase();
    if (email !== ADMIN_EMAIL.toLowerCase()) {
      return res.status(403).json({ success: false, error: 'Admin access required' });
    }

    if (!GROQ_API_KEY) {
      return res.status(503).json({ success: false, error: 'AI service is not configured' });
    }

    const result = await runQuizGeneration();
    res.json(result);
  } catch (error) {
    console.error('[QUIZZES-GEN] Error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

app.get('/api/subscriptions/expiring', generalLimiter, async (req, res) => {
  try {
    if (!adminDb) return res.status(500).json({ success: false, error: 'Admin SDK not initialized' });
    const snapshot = await adminDb.collection('users').get();
    const fiveDaysFromNow = new Date();
    fiveDaysFromNow.setDate(fiveDaysFromNow.getDate() + 5);
    const expiringUsers = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() })).filter(user => {
      if (user.role === 'admin' && user.accessLevel === 'permanent') return false;
      if (!user.subscriptionExpiry || !user.subscriptionApproved) return false;
      const expiry = user.subscriptionExpiry.toDate ? user.subscriptionExpiry.toDate() : new Date(user.subscriptionExpiry);
      return expiry <= fiveDaysFromNow && expiry > new Date();
    });
    res.json({ success: true, data: expiringUsers });
  } catch (error) {
    console.error('Error fetching expiring subscriptions:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

/* ============================================================
   AUTO-ARTICLE GENERATION SYSTEM
   Generates AI-powered medical articles and saves them to Firestore.
   Old articles (older than 7 days) are auto-deleted.
   Call POST /api/admin/generate-articles with admin auth to trigger manually.
   ============================================================ */
const ARTICLE_TOPICS = [
  'Understanding Malaria: Symptoms, Prevention, and Treatment for Ugandan Students',
  'Hypertension in Young Adults: What Medical Students Should Know',
  'Tuberculosis Management in Uganda: A Clinical Overview',
  'Diabetes Mellitus: Types, Diagnosis, and Nursing Care',
  'Hepatitis B Vaccination: Importance for Healthcare Students',
  'Anemia in Pregnancy: Clinical Presentation and Management',
  'Typhoid Fever: Diagnosis, Treatment, and Prevention',
  'Asthma Management: Inhaler Techniques and Emergency Care',
  'HIV/AIDS: Current Guidelines for Healthcare Workers in Uganda',
  'Mental Health Awareness: Supporting Medical Students During Training'
];

const generateArticleWithAI = async (topic) => {
  const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${GROQ_API_KEY}`
    },
    body: JSON.stringify({
      model: GROQ_MODEL,
      messages: [
        {
          role: 'system',
          content: 'You are a medical education expert writing for Ugandan medical and nursing students. Write clear, accurate, educational articles.'
        },
        {
          role: 'user',
          content: `Write a comprehensive medical article about "${topic}" for Ugandan medical and nursing students. Include:
1. A catchy title
2. A brief excerpt (2-3 sentences)
3. Full content with headings
4. Category (Medicine, Nursing, Clinical Laboratory, or Pharmacy)
5. Estimated read time in minutes

Format your response as JSON with fields: title, excerpt, content, category, readTime.`
        }
      ],
      max_tokens: 1500,
      temperature: 0.7
    })
  });

  const data = await response.json();
  if (!data.choices || !data.choices.length) return null;

  const aiText = data.choices[0].message.content;
  let articleData;
  try {
    articleData = JSON.parse(aiText);
  } catch (e) {
    const jsonMatch = aiText.match(/```json\s*([\s\S]*?)\s*```/);
    if (jsonMatch) {
      articleData = JSON.parse(jsonMatch[1]);
    } else {
      articleData = {
        title: topic,
        excerpt: aiText.substring(0, 200) + '...',
        content: aiText,
        category: 'Medical Education',
        readTime: 5
      };
    }
  }

  return {
    title: articleData.title || topic,
    excerpt: articleData.excerpt || '',
    content: articleData.content || articleData.excerpt || '',
    category: articleData.category || 'Medical Education',
    readTime: articleData.readTime || 5
  };
};

const runArticleGeneration = async () => {
  if (!adminDb || !GROQ_API_KEY) {
    console.error('[ARTICLES] Admin DB or GROQ API key not configured');
    return { success: false, generated: 0, deleted: 0 };
  }

  // Delete articles older than 7 days
  const sevenDaysAgo = new Date();
  sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);

  const oldSnapshot = await adminDb.collection('articles')
    .where('createdAt', '<', sevenDaysAgo)
    .get();

  const deletePromises = oldSnapshot.docs.map(doc =>
    adminDb.collection('articles').doc(doc.id).delete()
  );
  await Promise.all(deletePromises);
  const deletedCount = oldSnapshot.docs.length;

  // Generate new articles
  const selectedTopics = ARTICLE_TOPICS
    .sort(() => 0.5 - Math.random())
    .slice(0, 5);

  const generatedArticles = [];
  for (const topic of selectedTopics) {
    try {
      const articleData = await generateArticleWithAI(topic);
      if (!articleData) continue;

      const articleDoc = {
        title: articleData.title,
        excerpt: articleData.excerpt,
        content: articleData.content,
        category: articleData.category,
        readTime: articleData.readTime,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        source: 'ai-generated',
        aiGenerated: true
      };

      const docRef = await adminDb.collection('articles').add(articleDoc);
      generatedArticles.push({ id: docRef.id, ...articleDoc });
    } catch (err) {      console.error('[ARTICLES] Failed to generate article:', topic, err);
    }
  }

  console.log(`[ARTICLES] Auto-generation complete: ${generatedArticles.length} generated, ${deletedCount} deleted`);
  return { success: true, generated: generatedArticles.length, deleted: deletedCount, articles: generatedArticles };
};

// Weekly auto-generation timer (runs every 7 days)
const ARTICLE_GENERATION_WEEKLY_MS = 7 * 24 * 60 * 60 * 1000;
setInterval(runArticleGeneration, ARTICLE_GENERATION_WEEKLY_MS);
console.log('[ARTICLES] Weekly article generation timer started');

app.post('/api/admin/generate-articles', generalLimiter, async (req, res) => {
  try {
    if (!adminAuth || !adminDb) {
      return res.status(503).json({ success: false, error: 'Admin SDK not configured' });
    }

    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token) {
      return res.status(401).json({ success: false, error: 'Missing authorization token' });
    }

    let decodedToken;
    try {
      decodedToken = await adminAuth.verifyIdToken(token);
    } catch (error) {
      return res.status(401).json({ success: false, error: 'Invalid authentication token' });
    }

    const email = (decodedToken.email || '').trim().toLowerCase();
    if (email !== ADMIN_EMAIL.toLowerCase()) {
      return res.status(403).json({ success: false, error: 'Admin access required' });
    }

    if (!GROQ_API_KEY) {
      return res.status(503).json({ success: false, error: 'AI service is not configured' });
    }

    const result = await runArticleGeneration();
    res.json(result);
  } catch (error) {
    console.error('[ARTICLES-GEN] Error:', error);
    res.status(500).json({ success: false, error: error.message });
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

/* ============================================================
   AUTO THUMBNAIL SEEDING
   Generates SVG thumbnails for documents missing one and saves
   them to Firestore as data URIs (no external upload needed).
   Call POST /api/admin/generate-thumbnails with admin auth.
   ============================================================ */
const makeSvgThumbnail = (title, courseId) => {
  const safeTitle = (title || 'Document').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const courseLabel = (courseId || 'Study Material').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const colors = ['#10b981', '#3b82f6', '#8b5cf6', '#f59e0b', '#ec4899', '#6366f1'];
  const color = colors[courseId ? courseId.charCodeAt(0) % colors.length : 0];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300" viewBox="0 0 400 300">
    <rect width="400" height="300" fill="${color}"/>
    <rect x="20" y="20" width="360" height="260" fill="none" stroke="rgba(255,255,255,0.3)" stroke-width="2" rx="12" ry="12"/>
    <text x="200" y="140" font-family="Arial, sans-serif" font-size="24" font-weight="bold" fill="white" text-anchor="middle">${safeTitle}</text>
    <text x="200" y="180" font-family="Arial, sans-serif" font-size="14" fill="rgba(255,255,255,0.8)" text-anchor="middle">${courseLabel}</text>
    <text x="200" y="210" font-family="Arial, sans-serif" font-size="12" fill="rgba(255,255,255,0.6)" text-anchor="middle">MediDocs Uganda</text>
  </svg>`;
};

app.post('/api/admin/generate-thumbnails', generalLimiter, async (req, res) => {
  try {
    if (!adminAuth || !adminDb) {
      return res.status(503).json({ success: false, error: 'Admin SDK not configured' });
    }

    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token) {
      return res.status(401).json({ success: false, error: 'Missing authorization token' });
    }

    let decodedToken;
    try {
      decodedToken = await adminAuth.verifyIdToken(token);
    } catch (error) {
      return res.status(401).json({ success: false, error: 'Invalid authentication token' });
    }

    const email = (decodedToken.email || '').trim().toLowerCase();
    if (email !== ADMIN_EMAIL.toLowerCase()) {
      return res.status(403).json({ success: false, error: 'Admin access required' });
    }

    // Find documents without a thumbnailUrl
    const docsSnapshot = await adminDb.collectionGroup('documents').get();
    const docsWithoutThumbnail = docsSnapshot.docs.filter(doc => {
      const data = doc.data();
      return !data.thumbnailUrl && data.fileUrl;
    });

    let processed = 0;
    let failed = 0;
    const errors = [];

    for (const doc of docsWithoutThumbnail) {
      try {
        const data = doc.data();
        const svg = makeSvgThumbnail(data.title, data.courseId);
        const dataUri = 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64');

        const docRef = adminDb.collection('RESOURCES_STUDYPEDIA')
          .doc(data.courseId)
          .collection('semesters')
          .doc(data.semesterId)
          .collection('courseunits')
          .doc(data.unitId)
          .collection('documents')
          .doc(doc.id);

        await docRef.update({ thumbnailUrl: dataUri });
        processed++;
      } catch (err) {
        failed++;
        errors.push({ docId: doc.id, error: err?.message || String(err) });
      }
    }

    res.json({
      success: true,
      processed,
      failed,
      total: docsWithoutThumbnail.length,
      errors: errors.slice(0, 10)
    });
  } catch (error) {
    console.error('[THUMBNAIL SEED] Error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

const generateSitemapXml = async () => {
  const now = new Date().toISOString();
  const base = 'https://medidocs.onrender.com';
  const staticUrls = [
    { loc: '/', lastmod: now, changefreq: 'daily', priority: '1.0' },
    { loc: '/courses', lastmod: now, changefreq: 'weekly', priority: '0.9' },
    { loc: '/articles', lastmod: now, changefreq: 'weekly', priority: '0.9' },
    { loc: '/search', lastmod: now, changefreq: 'monthly', priority: '0.8' },
    { loc: '/about', lastmod: now, changefreq: 'monthly', priority: '0.7' },
    { loc: '/contact', lastmod: now, changefreq: 'monthly', priority: '0.7' },
    { loc: '/privacy', lastmod: now, changefreq: 'yearly', priority: '0.3' },
    { loc: '/terms', lastmod: now, changefreq: 'yearly', priority: '0.3' },
  ];

  let dynamicUrls = [];
  if (adminDb) {
    try {
      const coursesSnapshot = await adminDb.collection('RESOURCES_STUDYPEDIA').get();
      for (const doc of coursesSnapshot.docs) {
        const courseId = escapeXml(doc.id);
        dynamicUrls.push({
          loc: `/courses/${courseId}`,
          lastmod: now,
          changefreq: 'weekly',
          priority: '0.8',
        });
      }
    } catch (error) {
      console.error('[SITEMAP] Failed to load courses for sitemap:', error?.message || error);
    }
  }

  const allUrls = [...staticUrls, ...dynamicUrls];
  const lines = allUrls.map((u) => (
    `  <url>\n    <loc>${base}${escapeXml(u.loc)}</loc>\n` +
    `    <lastmod>${escapeXml(u.lastmod)}</lastmod>\n` +
    `    <changefreq>${escapeXml(u.changefreq)}</changefreq>\n` +
    `    <priority>${escapeXml(u.priority)}</priority>\n  </url>`
  ));

  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"\n        xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"\n        xsi:schemaLocation="http://www.sitemaps.org/schemas/sitemap/0.9\n        http://www.sitemaps.org/schemas/sitemap/0.9/sitemap.xsd">\n${lines.join('\n')}\n</urlset>\n`;
};

const thumbnailSeedConfigRef = () => adminDb.collection('config').doc('thumbnail_seed');
let thumbnailSeedRunning = false;

const verifyThumbnailSeedAdmin = async (req, res) => {
  if (!adminAuth || !adminDb) {
    res.status(503).json({ success: false, error: 'Firebase Admin not configured' });
    return false;
  }
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!token) {
    res.status(401).json({ success: false, error: 'Missing authorization token' });
    return false;
  }
  let decodedToken;
  try {
    decodedToken = await adminAuth.verifyIdToken(token);
  } catch (error) {
    res.status(401).json({ success: false, error: 'Invalid authentication token' });
    return false;
  }
  const email = (decodedToken.email || '').trim().toLowerCase();
  if (!isConfiguredAdmin(email)) {
    res.status(403).json({ success: false, error: 'Admin access required' });
    return false;
  }
  return true;
};

const getThumbnailSeedStatus = async () => {
  const snapshot = await thumbnailSeedConfigRef().get();
  return snapshot.exists ? snapshot.data() : { status: 'idle', completed: false };
};

const runThumbnailSeedJob = async () => {
  if (thumbnailSeedRunning || !adminDb) return;
  thumbnailSeedRunning = true;
  const seedConfigRef = thumbnailSeedConfigRef();
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME || process.env.REACT_APP_CLOUDINARY_CLOUD_NAME || 'nasvtpxr';
  const uploadPreset = process.env.CLOUDINARY_UPLOAD_PRESET || process.env.REACT_APP_CLOUDINARY_UPLOAD_PRESET || 'medidocs_profile_photos';
  let processed = 0;
  let skipped = 0;
  let failed = 0;
  let total = 0;
  const errors = [];

  const COURSE_COLORS = {
    medicine: ['#10b981', '#0d9488'],
    nursing: ['#3b82f6', '#4f46e5'],
    'clinical-medicine': ['#a855f7', '#ec4899'],
    'medical-lab': ['#8b5cf6', '#a855f7'],
    pharmacy: ['#f59e0b', '#fb923c'],
  };
  const getCourseColors = (courseId) => COURSE_COLORS[(courseId || '').toLowerCase()] || ['#64748b', '#475569'];

  const generateSvgThumbnail = (title, courseId, fileType) => {
    const colors = getCourseColors(courseId);
    const typeLetter = fileType === 'pdf' ? 'PDF' : (fileType === 'doc' || fileType === 'docx' ? 'DOC' : 'IMG');
    const safeTitle = (title || 'Document').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
    const lines = [];
    let line = '';
    for (const word of safeTitle.split(/\s+/)) {
      const testLine = line ? line + ' ' + word : word;
      if (testLine.length > 22 && line) { lines.push(line); line = word; } else { line = testLine; }
    }
    if (line) lines.push(line);
    const startY = 130 - ((lines.length - 1) * 16 / 2);
    return '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400" viewBox="0 0 400 400">' +
      '<defs><linearGradient id="grad" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" style="stop-color:' + colors[0] + ';stop-opacity:1"/><stop offset="100%" style="stop-color:' + colors[1] + ';stop-opacity:1"/></linearGradient></defs>' +
      '<rect width="400" height="400" fill="url(#grad)"/><rect x="8" y="8" width="384" height="384" fill="none" stroke="rgba(255,255,255,0.2)" stroke-width="2" rx="24" ry="24"/>' +
      '<text x="200" y="150" font-family="Arial,sans-serif" font-size="56" font-weight="bold" fill="white" text-anchor="middle" opacity="0.9">' + typeLetter + '</text>' +
      lines.map((lineText, i) => '<text x="200" y="' + (startY + i * 16) + '" font-family="Arial,sans-serif" font-size="16" fill="white" text-anchor="middle" opacity="0.95">' + lineText + '</text>').join('') +
      '<text x="200" y="380" font-family="Arial,sans-serif" font-size="12" fill="rgba(255,255,255,0.6)" text-anchor="middle">MediDocs Uganda</text></svg>';
  };

  const persistProgress = async (status, extra = {}) => {
    await seedConfigRef.set({
      status, completed: status === 'completed', processed, skipped, failed, total,
      errors: errors.slice(-20),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      ...extra,
    }, { merge: true });
  };

  try {
    if (!cloudName || !uploadPreset) throw new Error('Cloudinary not configured');
    await persistProgress('running', { startedAt: admin.firestore.FieldValue.serverTimestamp(), lastError: null });

    // Work happens after the HTTP response; existing thumbnailUrl values make
    // retries resumable by skipping documents already successfully processed.
    const documentsSnapshot = await adminDb.collectionGroup('documents').get();
    total = documentsSnapshot.size;
    await persistProgress('running');

    // Limit batch size to avoid Render request timeouts (502) from long-running sequential uploads
    const BATCH_LIMIT = 30;
    const docsToProcess = documentsSnapshot.docs.slice(0, BATCH_LIMIT);
    const hasMore = docsToProcess.length < documentsSnapshot.docs.length;

    for (const doc of docsToProcess) {
      const data = doc.data();
      if (data.thumbnailUrl) { skipped++; continue; }
      try {
        const fileType = (data.fileType || data.filePath?.split('.').pop() || 'DOC').toLowerCase();
        const dataUri = 'data:image/svg+xml;base64,' + Buffer.from(generateSvgThumbnail(data.title, data.courseId, fileType), 'utf8').toString('base64');
        const formData = new FormData();
        formData.append('file', dataUri);
        formData.append('upload_preset', uploadPreset);
        formData.append('folder', 'thumbnails');
        // 20s timeout so a slow/unreachable Cloudinary doesn't hang the request and cause a 502
        const uploadResponse = await fetch('https://api.cloudinary.com/v1_1/' + cloudName + '/image/upload', {
          method: 'POST', body: formData, signal: AbortSignal.timeout(20000),
        });
        const uploadResult = await uploadResponse.json();
        if (!uploadResponse.ok || !uploadResult.secure_url) {
          throw new Error(uploadResult.error?.message || 'Cloudinary upload failed (HTTP ' + uploadResponse.status + ')');
        }
        await doc.ref.update({ thumbnailUrl: uploadResult.secure_url });
        processed++;
        console.log('[SEED] Thumbnail created for ' + doc.id);
      } catch (err) {
        failed++;
        errors.push({ docId: doc.id, error: err?.message || String(err) });
        console.error('[SEED] Failed for ' + doc.id + ':', err?.message || err);
      }
      if ((processed + skipped + failed) % 5 === 0) await persistProgress('running');
    }
    await persistProgress('completed', { completedAt: admin.firestore.FieldValue.serverTimestamp(), lastError: null });
    console.log('[SEED] Thumbnail seeding complete: ' + processed + ' created, ' + skipped + ' skipped, ' + failed + ' failed');

    return res.json({
      success: true,
      processed,
      skipped,
      failed,
      total: documentsSnapshot.docs.length,
      remaining: hasMore ? documentsSnapshot.docs.length - docsToProcess.length : 0,
      errors: errors.slice(0, 10),
    });
  } catch (error) {
    console.error('[SEED] Fatal error:', error?.message || error);
    try { await persistProgress('failed', { lastError: error?.message || String(error) }); }
    catch (persistError) { console.error('[SEED] Could not persist failure state:', persistError?.message || persistError); }
  } finally {
    thumbnailSeedRunning = false;
  }
};

app.post('/api/admin/seed-thumbnails', async (req, res) => {
  try {
    if (!await verifyThumbnailSeedAdmin(req, res)) return;
    const status = await getThumbnailSeedStatus();
    if (status.completed || status.status === 'completed') {
      return res.json({ success: true, skipped: true, reason: 'Thumbnail seeding already completed', ...status });
    }
    if (thumbnailSeedRunning) {
      return res.status(202).json({ success: true, started: true, alreadyRunning: true, status: 'running', ...status });
    }
    const cloudName = process.env.CLOUDINARY_CLOUD_NAME || process.env.REACT_APP_CLOUDINARY_CLOUD_NAME || 'nasvtpxr';
    const uploadPreset = process.env.CLOUDINARY_UPLOAD_PRESET || process.env.REACT_APP_CLOUDINARY_UPLOAD_PRESET || 'medidocs_profile_photos';
    if (!cloudName || !uploadPreset) return res.status(503).json({ success: false, error: 'Cloudinary not configured' });

    // Reply immediately to avoid keeping a Render request open during uploads.
    res.status(202).json({ success: true, started: true, status: 'running', message: 'Thumbnail seeding started in the background.' });
    setImmediate(() => runThumbnailSeedJob().catch((error) => console.error('[SEED] Background job rejected:', error?.message || error)));
  } catch (error) {
    console.error('[SEED] Could not start thumbnail seeding:', error?.message || error);
    if (!res.headersSent) res.status(500).json({ success: false, error: error?.message || String(error) });
  }
});

app.get('/api/admin/seed-thumbnails/status', async (req, res) => {
  try {
    if (!await verifyThumbnailSeedAdmin(req, res)) return;
    const status = await getThumbnailSeedStatus();
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ success: true, running: thumbnailSeedRunning, ...status });
  } catch (error) {
    console.error('[SEED] Status check failed:', error?.message || error);
    return res.status(500).json({ success: false, error: 'Unable to retrieve thumbnail seeding status' });
  }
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

app.post('/api/admin/seed-uhpab', generalLimiter, async (req, res) => {
  try {
    if (!adminAuth || !adminDb) {
      return res.status(503).json({ success: false, error: 'Admin SDK not configured' });
    }

    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token) {
      return res.status(401).json({ success: false, error: 'Missing authorization token' });
    }

    let decodedToken;
    try {
      decodedToken = await adminAuth.verifyIdToken(token);
    } catch (error) {
      return res.status(401).json({ success: false, error: 'Invalid authentication token' });
    }

    const email = (decodedToken.email || '').trim().toLowerCase();
    if (email !== ADMIN_EMAIL.toLowerCase()) {
      return res.status(403).json({ success: false, error: 'Admin access required' });
    }

    // Programme catalogue and unit outlines supplied for MediDocs seeding.
    // CPH is intentionally excluded: Certificate in Pharmacy is managed separately.
    const UHPAB_COURSES = [
      { code: 'CLT', name: 'Certificate in Medical Laboratory Techniques', semesters: 4, level: 'certificate' },
      { code: 'CTA', name: 'Certificate Medical Theatre Techniques', semesters: 4, level: 'certificate' },
      { code: 'CEC', name: 'Certificate in Emergency Care', semesters: 4, level: 'certificate' },
      { code: 'CEH', name: 'Certificate in Environmental Health Sciences', semesters: 4, level: 'certificate' },
      { code: 'CMR', name: 'Certificate Medical Records and Health Informatics', semesters: 4, level: 'certificate' },
      { code: 'CN', name: 'Certificate in Nursing', semesters: 4, level: 'certificate' },
      { code: 'CM', name: 'Certificate in Midwifery', semesters: 4, level: 'certificate' },
      { code: 'CMHN', name: 'Certificate in Mental Health Nursing', semesters: 4, level: 'certificate' },

      { code: 'DMHN', name: 'Diploma in Mental Health Nursing', semesters: 6, level: 'diploma' },
      { code: 'DN', name: 'Diploma in Nursing', semesters: 6, level: 'diploma' },
      { code: 'DM', name: 'Diploma in Midwifery', semesters: 6, level: 'diploma' },
      { code: 'DCCN', name: 'Diploma in Critical Care Nursing', semesters: 6, level: 'diploma' },
      { code: 'DCM', name: 'Diploma in Clinical Medicine and Community Health', semesters: 6, level: 'diploma' },
      { code: 'DCO', name: 'Diploma in Clinical Ophthalmology', semesters: 6, level: 'diploma' },
      { code: 'DCP', name: 'Diploma in Clinical Psychiatry', semesters: 6, level: 'diploma' },
      { code: 'DDT', name: 'Diploma in Dental Technology', semesters: 6, level: 'diploma' },
      { code: 'ORD', name: 'Diploma in Ear, Nose, Throat, Head & Neck Surgery', semesters: 6, level: 'diploma' },
      { code: 'MLT', name: 'Diploma in Medical Laboratory Technology', semesters: 6, level: 'diploma' },
      { code: 'DMR', name: 'Diploma in Medical Radiography', semesters: 6, level: 'diploma' },
      { code: 'DEC', name: 'Diploma in Emergency Care', semesters: 6, level: 'diploma' },
      { code: 'MER', name: 'Diploma in Medical Records and Health Informatics', semesters: 6, level: 'diploma' },
      { code: 'DOT', name: 'Diploma in Occupational Therapy', semesters: 6, level: 'diploma' },
      { code: 'OPM', name: 'Diploma in Orthopaedic Medicine', semesters: 6, level: 'diploma' },
      { code: 'OTD', name: 'Diploma in Orthopaedic Technology', semesters: 6, level: 'diploma' },
      { code: 'PHA', name: 'Diploma in Pharmacy', semesters: 6, level: 'diploma' },
      { code: 'DPT', name: 'Diploma in Physiotherapy', semesters: 6, level: 'diploma' },
      { code: 'PHD', name: 'Diploma in Public Health Dentistry', semesters: 6, level: 'diploma' },
      { code: 'DHP', name: 'Diploma in Health Promotion and Education', semesters: 4, level: 'diploma' },
      { code: 'DEH', name: 'Diploma in Environmental Health Sciences', semesters: 4, level: 'diploma' },
      { code: 'DMHNE', name: 'Diploma in Mental Health Nursing-Extension', semesters: 3, level: 'diploma' },
      { code: 'DNE', name: 'Diploma in Nursing-Extension', semesters: 3, level: 'diploma' },
      { code: 'DME', name: 'Diploma in Midwifery-Extension', semesters: 3, level: 'diploma' },
      { code: 'DPCHN', name: 'Diploma in Paediatric and Child Health Nursing', semesters: 3, level: 'diploma' },
      { code: 'DPHN', name: 'Diploma in Public Health Nursing', semesters: 2, level: 'diploma' },

      { code: 'DAN', name: 'Higher Diploma in Anaesthesia', semesters: 4, level: 'higher-diploma' },
      { code: 'DEA', name: 'Higher Diploma in Audiology', semesters: 4, level: 'higher-diploma' },
      { code: 'HDP', name: 'Higher Diploma in Clinical Psychiatry (Mental Health)', semesters: 4, level: 'higher-diploma' },
      { code: 'DOR', name: 'Higher Diploma in Ear, Nose, Throat, Head & Neck Surgery', semesters: 4, level: 'higher-diploma' },
      { code: 'HCO', name: 'Higher Diploma in Clinical Ophthalmology', semesters: 2, level: 'higher-diploma' },
      { code: 'DLM', name: 'Higher Diploma in Health Leadership & Management', semesters: 2, level: 'higher-diploma' },
      { code: 'HPE', name: 'Higher Diploma in Health Promotion and Education', semesters: 2, level: 'higher-diploma' },
    ];

    // Semester-by-semester unit outlines supplied by the user. Course codes without
    // a dedicated outline use the explicit generic fallback below; CPH is not present.
    const COURSE_UNITS = {
      DCM: [
        ['Human Anatomy I', 'Human Physiology I', 'Medical Terminology', 'First Aid & Emergency Care', 'Introduction to Clinical Medicine'],
        ['Human Anatomy II', 'Human Physiology II', 'Biochemistry I', 'Medical Sociology', 'Introduction to Public Health'],
        ['Pathology I', 'Pharmacology I', 'Microbiology I', 'Community Health I', 'Clinical Practice I'],
        ['Pathology II', 'Pharmacology II', 'Microbiology II', 'Community Health II', 'Clinical Practice II'],
        ['Internal Medicine', 'Surgery I', 'Obstetrics & Gynaecology', 'Paediatrics', 'Clinical Rotation I'],
        ['Surgery II', 'Psychiatry', 'Dermatology', 'Clinical Rotation II', 'Final Clinical Assessment'],
      ],
      DN: [
        ['Fundamentals of Nursing I', 'Anatomy & Physiology I', 'Microbiology I', 'English for Nurses', 'Professional Ethics I'],
        ['Fundamentals of Nursing II', 'Anatomy & Physiology II', 'Microbiology II', 'Medical Surgical Nursing I', 'Professional Ethics II'],
        ['Medical Surgical Nursing II', 'Maternal Health Nursing', 'Child Health Nursing', 'Mental Health Nursing', 'Clinical Practicum I'],
        ['Community Health Nursing I', 'Emergency Nursing', 'Geriatric Nursing', 'Nursing Leadership', 'Clinical Practicum II'],
        ['Community Health Nursing II', 'Reproductive Health', 'Palliative Care', 'Health Education', 'Clinical Practicum III'],
        ['Nursing Administration', 'Research Methods in Nursing', 'Final Clinical Practicum', 'Comprehensive Nursing Review', 'Final Nursing Assessment'],
      ],
      DM: [
        ['Fundamentals of Midwifery I', 'Reproductive Anatomy & Physiology', 'Embryology & Foetal Development', 'Basic Nursing Skills', 'Professional Ethics'],
        ['Fundamentals of Midwifery II', 'Antenatal Care', 'Intrapartum Care I', 'Postnatal Care I', 'Newborn Care I'],
        ['High-Risk Pregnancy', 'Intrapartum Care II', 'Postnatal Care II', 'Newborn Care II', 'Clinical Practicum I'],
        ['Family Planning', 'Sexual & Reproductive Health', 'Midwifery Emergencies', 'Community Midwifery', 'Clinical Practicum II'],
        ['Advanced Midwifery', 'Gynaecological Nursing', 'Infection Control in Midwifery', 'Health Education in Midwifery', 'Clinical Practicum III'],
        ['Midwifery Administration', 'Research Methods in Midwifery', 'Final Midwifery Practicum', 'Comprehensive Midwifery Review', 'Final Midwifery Assessment'],
      ],
      MLT: [
        ['Basic Laboratory Techniques', 'Clinical Chemistry I', 'Haematology I', 'Medical Microbiology I', 'Laboratory Safety'],
        ['Clinical Chemistry II', 'Haematology II', 'Medical Microbiology II', 'Parasitology I', 'Serology I'],
        ['Clinical Chemistry III', 'Haematology III', 'Medical Microbiology III', 'Parasitology II', 'Serology II'],
        ['Histopathology I', 'Cytology I', 'Immunology I', 'Blood Transfusion I', 'Quality Control I'],
        ['Histopathology II', 'Cytology II', 'Immunology II', 'Blood Transfusion II', 'Quality Control II'],
        ['Molecular Diagnostics', 'Advanced Microbiology', 'Advanced Haematology', 'Laboratory Management', 'Final Lab Practicum'],
      ],
      PHA: [
        ['Pharmaceutical Chemistry I', 'Pharmacognosy I', 'Pharmaceutical Calculations', 'Dispensing Practice I', 'Anatomy & Physiology'],
        ['Pharmaceutical Chemistry II', 'Pharmacognosy II', 'Dispensing Practice II', 'Pharmacy Law & Ethics', 'Community Pharmacy Practice'],
        ['Pharmacology I', 'Pharmaceutics I', 'Clinical Pharmacy I', 'Hospital Pharmacy', 'Pharmacy Practice I'],
        ['Pharmacology II', 'Pharmaceutics II', 'Clinical Pharmacy II', 'Industrial Pharmacy', 'Pharmacy Practice II'],
        ['Pharmacology III', 'Pharmaceutics III', 'Clinical Pharmacy III', 'Drug Information', 'Pharmacy Management'],
        ['Pharmacology IV', 'Industrial Pharmacy II', 'Clinical Pharmacy III', 'Pharmacy Project', 'Final Pharmacy Assessment'],
      ],
      DPT: [
        ['Human Anatomy I', 'Human Physiology I', 'Kinesiology I', 'Introduction to Physiotherapy', 'Therapeutic Exercise I'],
        ['Human Anatomy II', 'Human Physiology II', 'Kinesiology II', 'Therapeutic Exercise II', 'Electrotherapy I'],
        ['Orthopaedic Physiotherapy I', 'Neurological Physiotherapy I', 'Cardiorespiratory Physiotherapy I', 'Electrotherapy II', 'Clinical Practice I'],
        ['Orthopaedic Physiotherapy II', 'Neurological Physiotherapy II', 'Cardiorespiratory Physiotherapy II', 'Manual Therapy', 'Clinical Practice II'],
        ['Paediatric Physiotherapy', 'Geriatric Physiotherapy', 'Sports Physiotherapy', "Women's Health Physiotherapy", 'Clinical Practice III'],
        ['Rehabilitation Management', 'Community Based Rehabilitation', 'Physiotherapy Project', 'Final Clinical Assessment', 'Professional Practice'],
      ],
      DNE: [
        ['Advanced Nursing Practice', 'Advanced Health Assessment', 'Advanced Medical Surgical Nursing', 'Nursing Research Methods', 'Health Policy'],
        ['Advanced Community Health Nursing', 'Advanced Maternal Health', 'Advanced Paediatric Nursing', 'Nursing Education', 'Clinical Practicum'],
        ['Nursing Management', 'Health Systems Management', 'Quality Assurance in Nursing', 'Final Clinical Practicum', 'Final Nursing Assessment'],
      ],
      DME: [
        ['Advanced Midwifery Practice', 'Advanced Antenatal Care', 'Advanced Intrapartum Care', 'Advanced Postnatal Care', 'Advanced Newborn Care'],
        ['High-Risk Obstetrics', 'Neonatal Care', 'Family Planning Advanced', 'Midwifery Education', 'Clinical Practicum'],
        ['Midwifery Management', 'Reproductive Health Policy', 'Quality Assurance in Midwifery', 'Final Midwifery Practicum', 'Final Midwifery Assessment'],
      ],
      CLT: [
        ['Basic Laboratory Techniques', 'Introduction to Laboratory Safety', 'Specimen Collection & Handling', 'Basic Microscopy', 'Medical Terminology'],
        ['Clinical Chemistry I', 'Haematology I', 'Medical Microbiology I', 'Urinalysis', 'Stool Examination'],
        ['Clinical Chemistry II', 'Haematology II', 'Medical Microbiology II', 'Parasitology I', 'Serology I'],
        ['Blood Transfusion Basics', 'Quality Control', 'Laboratory Management', 'Clinical Practicum', 'Final Laboratory Assessment'],
      ],
      CTA: [
        ['Introduction to Theatre Techniques', 'Sterilization & Disinfection', 'Surgical Instruments', 'Patient Positioning', 'Operating Theatre Etiquette'],
        ['Surgical Draping', 'Instrument Processing', 'Anaesthesia Basics', 'Patient Monitoring', 'Emergency Response'],
        ['Surgical Procedures I', 'Wound Care', 'Infection Control', 'Equipment Maintenance', 'Clinical Practicum I'],
        ['Surgical Procedures II', 'Trauma Care', 'Theatre Management', 'Final Practicum', 'Final Assessment'],
      ],
      CEC: [
        ['Introduction to Emergency Care', 'Basic Life Support', 'Trauma Assessment', 'Airway Management', 'CPR & Resuscitation'],
        ['Trauma Management', 'Medical Emergencies', 'Paediatric Emergencies', 'Obstetric Emergencies', 'Ambulance Operations'],
        ['Disaster Management', 'Mass Casualty Incidents', 'Pre-hospital Care', 'Clinical Practicum I', 'Emergency Department Rotation'],
        ['Advanced Life Support', 'Critical Care Transport', 'Disaster Response', 'Final Practicum', 'Final Assessment'],
      ],
      CEH: [
        ['Introduction to Environmental Health', 'Water Sanitation', 'Food Safety', 'Housing & Health', 'Community Health Basics'],
        ['Vector Control', 'Waste Management', 'Air Pollution', 'Water Quality Testing', 'Food Inspection'],
        ['Environmental Health Inspection', 'Communicable Disease Control', 'Non-communicable Diseases', 'Health Promotion', 'Field Practicum I'],
        ['Occupational Health', 'Climate Change & Health', 'Environmental Health Policy', 'Final Practicum', 'Final Assessment'],
      ],
      CMR: [
        ['Introduction to Medical Records', 'Health Information Systems', 'Medical Terminology', 'Patient Registration', 'Record Keeping Basics'],
        ['Medical Coding', 'Health Information Management', 'Records Retrieval', 'Data Quality', 'Electronic Health Records'],
        ['Health Statistics', 'Medical Coding II', 'Data Analysis', 'Health Information Policy', 'Clinical Practicum I'],
        ['Advanced Health Information', 'Records Management', 'Health Information Systems Implementation', 'Final Practicum', 'Final Assessment'],
      ],
      CN: [
        ['Fundamentals of Nursing I', 'Basic Anatomy & Physiology', 'Basic Microbiology', 'English for Nurses', 'Professional Ethics I'],
        ['Fundamentals of Nursing II', 'Anatomy & Physiology II', 'Microbiology II', 'Medical Surgical Nursing I', 'Professional Ethics II'],
        ['Medical Surgical Nursing II', 'Maternal Health Nursing', 'Child Health Nursing', 'Mental Health Nursing', 'Clinical Practicum I'],
        ['Community Health Nursing I', 'Emergency Nursing', 'Geriatric Nursing', 'Nursing Leadership', 'Clinical Practicum II'],
      ],
      CM: [
        ['Introduction to Midwifery', 'Reproductive Anatomy & Physiology', 'Embryology', 'Basic Nursing Skills', 'Professional Ethics'],
        ['Antenatal Care I', 'Intrapartum Care I', 'Postnatal Care I', 'Newborn Care I', 'Family Planning Basics'],
        ['High-Risk Pregnancy', 'Intrapartum Care II', 'Postnatal Care II', 'Newborn Care II', 'Clinical Practicum I'],
        ['Family Planning', 'Sexual & Reproductive Health', 'Midwifery Emergencies', 'Community Midwifery', 'Clinical Practicum II'],
      ],
      CMHN: [
        ['Introduction to Mental Health Nursing', 'Psychiatric Nursing Basics', 'Mental Health Assessment', 'Therapeutic Communication', 'Psychiatric Disorders I'],
        ['Psychiatric Disorders II', 'Substance Abuse Nursing', 'Child & Adolescent Mental Health', 'Geriatric Mental Health', 'Crisis Intervention'],
        ['Community Mental Health Nursing', 'Psychopharmacology', 'Psychotherapy Basics', 'Community Outreach', 'Clinical Practicum I'],
        ['Advanced Psychiatric Nursing', 'Rehabilitation Nursing', 'Forensic Psychiatry', 'Final Practicum', 'Final Assessment'],
      ],
      DEFAULT: [
        ['Introduction to Course', 'Basic Principles', 'Foundations I'],
        ['Foundations II', 'Intermediate Concepts', 'Applied Theory'],
        ['Advanced Concepts', 'Specialized Topics', 'Clinical Application'],
        ['Advanced Practice', 'Clinical Integration', 'Professional Development'],
        ['Specialized Practice I', 'Clinical Rotation I', 'Research Methods'],
        ['Specialized Practice II', 'Clinical Rotation II', 'Final Assessment'],
      ],
    };

    const generateUnits = (semesterNum, courseCode) => {
      const courseSemesters = COURSE_UNITS[courseCode];
      const names = courseSemesters?.[semesterNum - 1] || COURSE_UNITS.DEFAULT[semesterNum - 1] || [
        `Semester ${semesterNum} General Studies`,
      ];
      return names.map((name, index) => {
        const unitId = `${courseCode}-S${semesterNum}-U${index + 1}`;
        return { id: unitId, unitId, name };
      });
    };

    const SAMPLE_DOCUMENT_URL = 'https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf';
    const SAMPLE_DOCUMENTS_PER_UNIT = 5;

    let coursesCreated = 0;
    let coursesFound = 0;
    let semestersUpserted = 0;
    let unitsUpserted = 0;
    let sampleDocumentsUpserted = 0;
    let coursesWithoutPublishedSemesterCount = 0;
    const errors = [];
    let writeBatch = adminDb.batch();
    let pendingWrites = 0;
    const flushWrites = async () => {
      if (!pendingWrites) return;
      await writeBatch.commit();
      writeBatch = adminDb.batch();
      pendingWrites = 0;
    };
    const queueWrite = async (ref, data, options = { merge: true }) => {
      writeBatch.set(ref, data, options);
      pendingWrites++;
      if (pendingWrites >= 400) await flushWrites();
    };

    for (const course of UHPAB_COURSES) {
      try {
        const existingCourses = await adminDb.collection('RESOURCES_STUDYPEDIA')
          .where('courseId', '==', course.code)
          .limit(1)
          .get();

        let courseRef;
        if (!existingCourses.empty) {
          courseRef = existingCourses.docs[0].ref;
          coursesFound++;
          await queueWrite(courseRef, {
            name: course.name,
            courseId: course.code,
            level: course.level,
            updatedAt: new Date(),
          });
        } else {
          courseRef = adminDb.collection('RESOURCES_STUDYPEDIA').doc();
          await queueWrite(courseRef, {
            name: course.name,
            courseId: course.code,
            level: course.level,
            description: `${course.name} - UHPAB programme`,
            createdAt: new Date(),
            updatedAt: new Date(),
          }, { merge: false });
          coursesCreated++;
        }

        if (!Number.isInteger(course.semesters) || course.semesters < 1) {
          coursesWithoutPublishedSemesterCount++;
          continue;
        }

        for (let index = 1; index <= course.semesters; index++) {
          const semesterId = `semester-${index}`;
          const semesterRef = courseRef.collection('semesters').doc(semesterId);
          const semesterData = {
            name: `Semester ${index}`,
            semesterId,
            courseId: course.code,
            createdAt: new Date(),
            updatedAt: new Date(),
          };
          await queueWrite(semesterRef, semesterData);
          semestersUpserted++;

          const units = generateUnits(index, course.code);
          for (const unit of units) {
            const unitRef = semesterRef.collection('courseunits').doc(unit.unitId);
            const unitData = {
              name: unit.name,
              unitId: unit.unitId,
              courseId: course.code,
              semesterId,
              updatedAt: new Date(),
              createdAt: new Date(),
            };
            await queueWrite(unitRef, unitData);
            unitsUpserted++;

            const documentsRef = unitRef.collection('documents');
            for (let sampleIndex = 1; sampleIndex <= SAMPLE_DOCUMENTS_PER_UNIT; sampleIndex++) {
              const sampleId = `sample-${unit.unitId.toLowerCase()}-${sampleIndex}`;
              const sampleRef = documentsRef.doc(sampleId);
              const documentData = {
                title: `Sample Document ${sampleIndex} - ${unit.name}`,
                fileUrl: SAMPLE_DOCUMENT_URL,
                filePath: SAMPLE_DOCUMENT_URL,
                thumbnailUrl: '',
                description: `MediDocs sample record for ${course.name}, Semester ${index}, ${unit.name}. This links to a generic test PDF and is a placeholder only; replace it with a real course document before treating it as study material.`,
                time: 'normal',
                status: 'free',
                createdAt: new Date(),
                isSample: true,
                courseId: course.code,
                semesterId,
                unitId: unit.unitId,
              };

              // Deterministic IDs make reruns safe. Only these sample records are
              // upserted; user-uploaded documents with other IDs are untouched.
              await queueWrite(sampleRef, documentData);
              sampleDocumentsUpserted++;
            }
          }
        }
      } catch (err) {
        errors.push({ course: course.name, error: err?.message || String(err) });
      }
    }

    try {
      await flushWrites();
    } catch (err) {
      errors.push({ course: 'batch-commit', error: err?.message || String(err) });
    }

    return res.json({
      success: errors.length === 0,
      coursesCreated,
      coursesFound,
      semestersUpserted,
      unitsUpserted,
      sampleDocumentsUpserted,
      coursesWithoutPublishedSemesterCount,
      totalCourses: UHPAB_COURSES.length,
      totalUnitsConfigured: UHPAB_COURSES.reduce((total, course) => {
        let count = 0;
        for (let semester = 1; semester <= course.semesters; semester++) {
          count += generateUnits(semester, course.code).length;
        }
        return total + count;
      }, 0),
      sampleDocumentsPerUnit: SAMPLE_DOCUMENTS_PER_UNIT,
      excludedCourses: ['CPH'],
      sampleDocumentUrl: SAMPLE_DOCUMENT_URL,
      errors: errors.slice(0, 10),
    });
  } catch (error) {
    console.error('[SEED-UHPAB] Error:', error);
    return res.status(500).json({ success: false, error: error?.message || String(error) });
  }
});

app.get('*', generalLimiter, (req, res) => {
  res.sendFile(path.join(__dirname, 'build', 'index.html'));
});

const port = process.env.PORT || 4000;
app.listen(port, () => console.log(`Server running on port ${port}`));