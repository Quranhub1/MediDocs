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

// Public contact details are read at runtime so they can change in Render
// without rebuilding the React bundle.
app.get('/api/site-config', (req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=600');
  res.json({
    email: (process.env.SITE_CONTACT_EMAIL || '').trim(),
    phone: (process.env.SITE_CONTACT_PHONE || '').trim()
  });
});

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
      fallbackMime: mimeTypeFromFilename(filenameHint)
    });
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

  const courses = coursesSnapshot.docs.map((item) => ({
    id: item.id,
    name: item.data()?.name || item.id
  }));

  const semesters = semestersSnapshot.docs.map((item) => {
    const parts = item.ref.path.split('/');
    const courseId = parts[1] || item.data()?.courseId || '';
    return {
      id: item.id,
      name: item.data()?.name || item.id,
      courseId
    };
  });

  const units = unitsSnapshot.docs.map((item) => {
    const parts = item.ref.path.split('/');
    return {
      id: item.id,
      name: item.data()?.name || item.id,
      courseId: parts[1] || item.data()?.courseId || '',
      semesterId: parts[3] || item.data()?.semesterId || ''
    };
  });

  const courseNames = new Map(courses.map((item) => [item.id, item.name]));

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
    const unitId = parts[5] === 'courseunits' ? parts[6] : (data.unitId || null);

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
    semesters,
    units,
    courseCounts,
    totalCourses: courses.length,
    totalSemesters: semesters.length,
    totalUnits: units.length,
    totalDocuments: data.length,
    generatedAt: new Date().toISOString()
  };
}
app.get('/api/resources/count', async (req, res) => {
  try {
    if (!adminDb) return res.status(503).json({ success: false, error: 'Reporting database is not available', totalDocuments: 0 });
    const snapshot = await adminDb.collectionGroup('documents').count().get();
    const totalDocuments = Number(snapshot.data().count) || 0;
    console.info('[RESOURCES] Aggregate resource count:', totalDocuments);
    return res.json({ success: true, totalDocuments });
  } catch (error) {
    const quotaExceeded = error?.code === 8 || String(error?.message || '').includes('RESOURCE_EXHAUSTED') || String(error?.message || '').includes('Quota exceeded');
    console.error('[RESOURCES] Aggregate resource count failed:', { code: error?.code, message: error?.message });
    return res.status(quotaExceeded ? 503 : 500).json({ success: false, quotaExceeded, totalDocuments: 0, error: quotaExceeded ? 'Firestore quota temporarily exceeded' : 'Resource count unavailable' });
  }
});

app.get('/api/resources/index', async (req, res) => {
  const limit = Math.max(1, Math.min(10000, Number(req.query.limit) || 50));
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

const sitemapCache = { xml: null, generatedAt: 0 };
const SITEMAP_CACHE_MS = 15 * 60 * 1000;

const escapeXml = (value) => String(value || '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&apos;');

const generateSitemapXml = async () => {
  const now = new Date().toISOString();
  const base = (process.env.REACT_APP_SITE_URL || process.env.SITE_URL || 'https://medidocs.onrender.com').replace(/\/$/, '');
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

app.post('/api/admin/seed-uhpab', generalLimiter, async (req, res) => {
  // Permanently retired after successful one-time seeding. Keep this guard
  // ahead of all authentication and database logic to prevent any rerun.
  return res.status(410).json({ success: false, retired: true, error: 'UHPAB seeding has been permanently retired.' });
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

    // UHPAB programs from https://uhpab.go.ug/programs
    // Format: { code, name, semesters }
    const UHPAB_COURSES = [
      // Diploma Programs - 6 Semesters (3 Years)
      { code: 'DMHN', name: 'Diploma in Mental Health Nursing', semesters: 6 },
      { code: 'DN', name: 'Diploma in Nursing', semesters: 6 },
      { code: 'DM', name: 'Diploma in Midwifery', semesters: 6 },
      { code: 'DCCN', name: 'Diploma in Critical Care Nursing', semesters: 6 },
      { code: 'DCM', name: 'Diploma in Clinical Medicine and Community Health', semesters: 6 },
      { code: 'DCO', name: 'Diploma in Clinical Ophthalmology', semesters: 6 },
      { code: 'DCP', name: 'Diploma in Clinical Psychiatry', semesters: 6 },
      { code: 'DDT', name: 'Diploma in Dental Technology', semesters: 6 },
      { code: 'ORD', name: 'Diploma in Ear, Nose, Throat, Head & Neck Surgery', semesters: 6 },
      { code: 'MLT', name: 'Diploma in Medical Laboratory Technology', semesters: 6 },
      { code: 'DMR', name: 'Diploma in Medical Radiography', semesters: 6 },
      { code: 'DEC', name: 'Diploma in Emergency Care', semesters: 6 },
      { code: 'MER', name: 'Diploma in Medical Records and Health Informatics', semesters: 6 },
      { code: 'DOT', name: 'Diploma in Occupational Therapy', semesters: 6 },
      { code: 'OPM', name: 'Diploma in Orthopaedic Medicine', semesters: 6 },
      { code: 'OTD', name: 'Diploma in Orthopaedic Technology', semesters: 6 },
      { code: 'PHA', name: 'Diploma in Pharmacy', semesters: 6 },
      { code: 'DPT', name: 'Diploma in Physiotherapy', semesters: 6 },
      { code: 'PHD', name: 'Diploma in Public Health Dentistry', semesters: 6 },
      // Diploma Programs - 4 Semesters (2 Years)
      { code: 'DHP', name: 'Diploma in Health Promotion and Education', semesters: 4 },
      { code: 'DEH', name: 'Diploma in Environmental Health Sciences', semesters: 4 },
      // Diploma Programs - 3 Semesters (1.5 Years - Extension)
      { code: 'DMHNE', name: 'Diploma in Mental Health Nursing-Extension', semesters: 3 },
      { code: 'DNE', name: 'Diploma in Nursing-Extension', semesters: 3 },
      { code: 'DME', name: 'Diploma in Midwifery-Extension', semesters: 3 },
      { code: 'DPCHN', name: 'Diploma in Paediatric and Child Health Nursing', semesters: 3 },
      // Diploma Programs - 2 Semesters (1 Year)
      { code: 'DPHN', name: 'Diploma in Public Health Nursing', semesters: 2 },
      // Higher Diploma Programs - 4 Semesters (2 Years)
      { code: 'DAN', name: 'Higher Diploma in Anaesthesia', semesters: 4 },
      { code: 'DEA', name: 'Higher Diploma in Audiology', semesters: 4 },
      { code: 'HDP', name: 'Higher Diploma in Clinical Psychiatry (Mental Health)', semesters: 4 },
      { code: 'DOR', name: 'Higher Diploma in Ear, Nose, Throat, Head & Neck Surgery', semesters: 4 },
      // Higher Diploma Programs - 2 Semesters (1 Year)
      { code: 'HCO', name: 'Higher Diploma in Clinical Ophthalmology', semesters: 2 },
      { code: 'DLM', name: 'Higher Diploma in Health Leadership & Management', semesters: 2 },
      { code: 'HPE', name: 'Higher Diploma in Health Promotion and Education', semesters: 2 },
      // Certificate Programs - 4 Semesters (2 Years); CPH is managed separately and intentionally excluded.
      { code: 'CLT', name: 'Certificate in Medical Laboratory Techniques', semesters: 4 },
      { code: 'CTA', name: 'Certificate Medical Theatre Techniques', semesters: 4 },
      { code: 'CEC', name: 'Certificate in Emergency Care', semesters: 4 },
      { code: 'CEH', name: 'Certificate in Environmental Health Sciences', semesters: 4 },
      { code: 'CMR', name: 'Certificate Medical Records and Health Informatics', semesters: 4 },
      { code: 'CN', name: 'Certificate in Nursing', semesters: 4 },
      { code: 'CM', name: 'Certificate in Midwifery', semesters: 4 },
      { code: 'CMHN', name: 'Certificate in Mental Health Nursing', semesters: 4 },
    ];

    // Course units per semester per course - based on Ugandan health training curricula
    const COURSE_UNITS = {
      // Generated from course_outlines.txt (commit 15eff10); course-code prefixes normalized to avoid cross-course ID collisions.
      'DMHN': {
        1: [ { unitId: 'DMHN-S1-U1', name: 'Introduction to Mental Health Nursing' }, { unitId: 'DMHN-S1-U2', name: 'Psychiatric Nursing Basics' }, { unitId: 'DMHN-S1-U3', name: 'Mental Health Assessment' }, { unitId: 'DMHN-S1-U4', name: 'Therapeutic Communication' }, { unitId: 'DMHN-S1-U5', name: 'Psychiatric Disorders I' } ],
        2: [ { unitId: 'DMHN-S2-U1', name: 'Psychiatric Disorders II' }, { unitId: 'DMHN-S2-U2', name: 'Substance Abuse Nursing' }, { unitId: 'DMHN-S2-U3', name: 'Child & Adolescent Mental Health' }, { unitId: 'DMHN-S2-U4', name: 'Geriatric Mental Health' }, { unitId: 'DMHN-S2-U5', name: 'Clinical Practicum I' } ],
        3: [ { unitId: 'DMHN-S3-U1', name: 'Community Mental Health Nursing' }, { unitId: 'DMHN-S3-U2', name: 'Psychopharmacology' }, { unitId: 'DMHN-S3-U3', name: 'Psychotherapy Basics' }, { unitId: 'DMHN-S3-U4', name: 'Community Outreach' }, { unitId: 'DMHN-S3-U5', name: 'Clinical Practicum II' } ],
        4: [ { unitId: 'DMHN-S4-U1', name: 'Advanced Psychiatric Nursing' }, { unitId: 'DMHN-S4-U2', name: 'Rehabilitation Nursing' }, { unitId: 'DMHN-S4-U3', name: 'Forensic Psychiatry' }, { unitId: 'DMHN-S4-U4', name: 'Family Therapy' }, { unitId: 'DMHN-S4-U5', name: 'Clinical Practicum III' } ],
        5: [ { unitId: 'DMHN-S5-U1', name: 'Advanced Psychiatric Care' }, { unitId: 'DMHN-S5-U2', name: 'Community Mental Health Outreach' }, { unitId: 'DMHN-S5-U3', name: 'Mental Health Policy' }, { unitId: 'DMHN-S5-U4', name: 'Clinical Practicum IV' }, { unitId: 'DMHN-S5-U5', name: 'Clinical Practicum III' } ],
        6: [ { unitId: 'DMHN-S6-U1', name: 'Mental Health Nursing Leadership' }, { unitId: 'DMHN-S6-U2', name: 'Research in Mental Health Nursing' }, { unitId: 'DMHN-S6-U3', name: 'Final Mental Health Practicum' }, { unitId: 'DMHN-S6-U4', name: 'Comprehensive Psychiatric Review' }, { unitId: 'DMHN-S6-U5', name: 'Final Psychiatric Nursing Assessment' } ],
      },
      'DN': {
        1: [ { unitId: 'DN-S1-U1', name: 'Fundamentals of Nursing I' }, { unitId: 'DN-S1-U2', name: 'Anatomy & Physiology I' }, { unitId: 'DN-S1-U3', name: 'Microbiology I' }, { unitId: 'DN-S1-U4', name: 'English for Nurses' }, { unitId: 'DN-S1-U5', name: 'Professional Ethics I' } ],
        2: [ { unitId: 'DN-S2-U1', name: 'Fundamentals of Nursing II' }, { unitId: 'DN-S2-U2', name: 'Anatomy & Physiology II' }, { unitId: 'DN-S2-U3', name: 'Microbiology II' }, { unitId: 'DN-S2-U4', name: 'Medical Surgical Nursing I' }, { unitId: 'DN-S2-U5', name: 'Professional Ethics II' } ],
        3: [ { unitId: 'DN-S3-U1', name: 'Medical Surgical Nursing II' }, { unitId: 'DN-S3-U2', name: 'Maternal Health Nursing' }, { unitId: 'DN-S3-U3', name: 'Child Health Nursing' }, { unitId: 'DN-S3-U4', name: 'Mental Health Nursing' }, { unitId: 'DN-S3-U5', name: 'Clinical Practicum I' } ],
        4: [ { unitId: 'DN-S4-U1', name: 'Community Health Nursing I' }, { unitId: 'DN-S4-U2', name: 'Emergency Nursing' }, { unitId: 'DN-S4-U3', name: 'Geriatric Nursing' }, { unitId: 'DN-S4-U4', name: 'Nursing Leadership' }, { unitId: 'DN-S4-U5', name: 'Clinical Practicum II' } ],
        5: [ { unitId: 'DN-S5-U1', name: 'Community Health Nursing II' }, { unitId: 'DN-S5-U2', name: 'Reproductive Health' }, { unitId: 'DN-S5-U3', name: 'Palliative Care' }, { unitId: 'DN-S5-U4', name: 'Health Education' }, { unitId: 'DN-S5-U5', name: 'Clinical Practicum III' } ],
        6: [ { unitId: 'DN-S6-U1', name: 'Nursing Administration' }, { unitId: 'DN-S6-U2', name: 'Research Methods in Nursing' }, { unitId: 'DN-S6-U3', name: 'Final Clinical Practicum' }, { unitId: 'DN-S6-U4', name: 'Comprehensive Nursing Review' }, { unitId: 'DN-S6-U5', name: 'Final Nursing Assessment' } ],
      },
      'DM': {
        1: [ { unitId: 'DM-S1-U1', name: 'Fundamentals of Midwifery' }, { unitId: 'DM-S1-U2', name: 'Reproductive Anatomy & Physiology' }, { unitId: 'DM-S1-U3', name: 'Embryology' }, { unitId: 'DM-S1-U4', name: 'Basic Nursing Skills' }, { unitId: 'DM-S1-U5', name: 'Professional Ethics' } ],
        2: [ { unitId: 'DM-S2-U1', name: 'Antenatal Care I' }, { unitId: 'DM-S2-U2', name: 'Intrapartum Care I' }, { unitId: 'DM-S2-U3', name: 'Postnatal Care I' }, { unitId: 'DM-S2-U4', name: 'Newborn Care I' }, { unitId: 'DM-S2-U5', name: 'Family Planning Basics' } ],
        3: [ { unitId: 'DM-S3-U1', name: 'High-Risk Pregnancy' }, { unitId: 'DM-S3-U2', name: 'Intrapartum Care II' }, { unitId: 'DM-S3-U3', name: 'Postnatal Care II' }, { unitId: 'DM-S3-U4', name: 'Newborn Care II' }, { unitId: 'DM-S3-U5', name: 'Clinical Practicum I' } ],
        4: [ { unitId: 'DM-S4-U1', name: 'Family Planning' }, { unitId: 'DM-S4-U2', name: 'Sexual & Reproductive Health' }, { unitId: 'DM-S4-U3', name: 'Midwifery Emergencies' }, { unitId: 'DM-S4-U4', name: 'Community Midwifery' }, { unitId: 'DM-S4-U5', name: 'Clinical Practicum II' } ],
        5: [ { unitId: 'DM-S5-U1', name: 'Advanced Midwifery' }, { unitId: 'DM-S5-U2', name: 'Gynaecological Nursing' }, { unitId: 'DM-S5-U3', name: 'Infection Control in Midwifery' }, { unitId: 'DM-S5-U4', name: 'Health Education in Midwifery' }, { unitId: 'DM-S5-U5', name: 'Clinical Practicum III' } ],
        6: [ { unitId: 'DM-S6-U1', name: 'Midwifery Administration' }, { unitId: 'DM-S6-U2', name: 'Research Methods in Midwifery' }, { unitId: 'DM-S6-U3', name: 'Final Midwifery Practicum' }, { unitId: 'DM-S6-U4', name: 'Comprehensive Midwifery Review' }, { unitId: 'DM-S6-U5', name: 'Final Midwifery Assessment' } ],
      },
      'DCCN': {
        1: [ { unitId: 'DCCN-S1-U1', name: 'Introduction to Critical Care Nursing' }, { unitId: 'DCCN-S1-U2', name: 'Critical Care Anatomy & Physiology' }, { unitId: 'DCCN-S1-U3', name: 'Critical Care Equipment' }, { unitId: 'DCCN-S1-U4', name: 'Patient Assessment' }, { unitId: 'DCCN-S1-U5', name: 'Professional Ethics' } ],
        2: [ { unitId: 'DCCN-S2-U1', name: 'Cardiac Emergencies' }, { unitId: 'DCCN-S2-U2', name: 'Respiratory Emergencies' }, { unitId: 'DCCN-S2-U3', name: 'Neurological Emergencies' }, { unitId: 'DCCN-S2-U4', name: 'Trauma Care' }, { unitId: 'DCCN-S2-U5', name: 'Clinical Practicum I' } ],
        3: [ { unitId: 'DCCN-S3-U1', name: 'Ventilator Management' }, { unitId: 'DCCN-S3-U2', name: 'Hemodynamic Monitoring' }, { unitId: 'DCCN-S3-U3', name: 'Shock Management' }, { unitId: 'DCCN-S3-U4', name: 'Sedation & Analgesia' }, { unitId: 'DCCN-S3-U5', name: 'Clinical Practicum II' } ],
        4: [ { unitId: 'DCCN-S4-U1', name: 'Advanced Cardiac Life Support' }, { unitId: 'DCCN-S4-U2', name: 'Pediatric Critical Care' }, { unitId: 'DCCN-S4-U3', name: 'Neonatal Emergencies' }, { unitId: 'DCCN-S4-U4', name: 'Infection Control in ICU' }, { unitId: 'DCCN-S4-U5', name: 'Clinical Practicum III' } ],
        5: [ { unitId: 'DCCN-S5-U1', name: 'Advanced Cardiac Monitoring' }, { unitId: 'DCCN-S5-U2', name: 'Mechanical Ventilation Advanced' }, { unitId: 'DCCN-S5-U3', name: 'CRRT Principles' }, { unitId: 'DCCN-S5-U4', name: 'ECMO Basics' }, { unitId: 'DCCN-S5-U5', name: 'Clinical Practicum IV' } ],
        6: [ { unitId: 'DCCN-S6-U1', name: 'Critical Care Leadership' }, { unitId: 'DCCN-S6-U2', name: 'Research in Critical Care' }, { unitId: 'DCCN-S6-U3', name: 'Final Critical Care Practicum' }, { unitId: 'DCCN-S6-U4', name: 'Comprehensive Critical Care Review' }, { unitId: 'DCCN-S6-U5', name: 'Final Critical Care Assessment' } ],
      },
      'DCM': {
        1: [ { unitId: 'DCM-S1-U1', name: 'Human Anatomy I' }, { unitId: 'DCM-S1-U2', name: 'Human Physiology I' }, { unitId: 'DCM-S1-U3', name: 'Medical Terminology' }, { unitId: 'DCM-S1-U4', name: 'First Aid & Emergency Care' }, { unitId: 'DCM-S1-U5', name: 'Introduction to Clinical Medicine' } ],
        2: [ { unitId: 'DCM-S2-U1', name: 'Human Anatomy II' }, { unitId: 'DCM-S2-U2', name: 'Human Physiology II' }, { unitId: 'DCM-S2-U3', name: 'Biochemistry I' }, { unitId: 'DCM-S2-U4', name: 'Medical Sociology' }, { unitId: 'DCM-S2-U5', name: 'Introduction to Public Health' } ],
        3: [ { unitId: 'DCM-S3-U1', name: 'Pathology I' }, { unitId: 'DCM-S3-U2', name: 'Pharmacology I' }, { unitId: 'DCM-S3-U3', name: 'Microbiology I' }, { unitId: 'DCM-S3-U4', name: 'Community Health I' }, { unitId: 'DCM-S3-U5', name: 'Clinical Practice I' } ],
        4: [ { unitId: 'DCM-S4-U1', name: 'Pathology II' }, { unitId: 'DCM-S4-U2', name: 'Pharmacology II' }, { unitId: 'DCM-S4-U3', name: 'Microbiology II' }, { unitId: 'DCM-S4-U4', name: 'Community Health II' }, { unitId: 'DCM-S4-U5', name: 'Clinical Practice II' } ],
        5: [ { unitId: 'DCM-S5-U1', name: 'Internal Medicine' }, { unitId: 'DCM-S5-U2', name: 'Surgery I' }, { unitId: 'DCM-S5-U3', name: 'Obstetrics & Gynaecology' }, { unitId: 'DCM-S5-U4', name: 'Paediatrics' }, { unitId: 'DCM-S5-U5', name: 'Clinical Rotation I' } ],
        6: [ { unitId: 'DCM-S6-U1', name: 'Surgery II' }, { unitId: 'DCM-S6-U2', name: 'Psychiatry' }, { unitId: 'DCM-S6-U3', name: 'Dermatology' }, { unitId: 'DCM-S6-U4', name: 'Clinical Rotation II' }, { unitId: 'DCM-S6-U5', name: 'Final Clinical Assessment' } ],
      },
      'DCO': {
        1: [ { unitId: 'DCO-S1-U1', name: 'Introduction to Clinical Ophthalmology' }, { unitId: 'DCO-S1-U2', name: 'Ocular Anatomy & Physiology' }, { unitId: 'DCO-S1-U3', name: 'Visual Acuity Testing' }, { unitId: 'DCO-S1-U4', name: 'Ophthalmic Instruments I' }, { unitId: 'DCO-S1-U5', name: 'Basic Refraction' } ],
        2: [ { unitId: 'DCO-S2-U1', name: 'Refraction II' }, { unitId: 'DCO-S2-U2', name: 'Cataract Management' }, { unitId: 'DCO-S2-U3', name: 'Glaucoma Management' }, { unitId: 'DCO-S2-U4', name: 'Retinal Diseases' }, { unitId: 'DCO-S2-U5', name: 'Clinical Practicum I' } ],
        3: [ { unitId: 'DCO-S3-U1', name: 'Pediatric Ophthalmology' }, { unitId: 'DCO-S3-U2', name: 'Ocular Trauma' }, { unitId: 'DCO-S3-U3', name: 'Corneal Diseases' }, { unitId: 'DCO-S3-U4', name: 'Ophthalmic Pharmacology' }, { unitId: 'DCO-S3-U5', name: 'Clinical Practicum II' } ],
        4: [ { unitId: 'DCO-S4-U1', name: 'Advanced Cataract Surgery Assistance' }, { unitId: 'DCO-S4-U2', name: 'Advanced Glaucoma Management' }, { unitId: 'DCO-S4-U3', name: 'Advanced Retinal Diseases' }, { unitId: 'DCO-S4-U4', name: 'Community Eye Health' }, { unitId: 'DCO-S4-U5', name: 'Clinical Practicum III' } ],
        5: [ { unitId: 'DCO-S5-U1', name: 'Ocular Oncology' }, { unitId: 'DCO-S5-U2', name: 'Uveitis Management' }, { unitId: 'DCO-S5-U3', name: 'Orbital Diseases' }, { unitId: 'DCO-S5-U4', name: 'Clinical Practicum IV' }, { unitId: 'DCO-S5-U5', name: 'Advanced Clinical Skills' } ],
        6: [ { unitId: 'DCO-S6-U1', name: 'Ophthalmology Leadership' }, { unitId: 'DCO-S6-U2', name: 'Research in Ophthalmology' }, { unitId: 'DCO-S6-U3', name: 'Final Ophthalmology Practicum' }, { unitId: 'DCO-S6-U4', name: 'Comprehensive Ophthalmology Review' }, { unitId: 'DCO-S6-U5', name: 'Final Ophthalmology Assessment' } ],
      },
      'DCP': {
        1: [ { unitId: 'DCP-S1-U1', name: 'Introduction to Clinical Psychiatry' }, { unitId: 'DCP-S1-U2', name: 'Psychiatric Anatomy & Physiology' }, { unitId: 'DCP-S1-U3', name: 'Psychiatric Assessment' }, { unitId: 'DCP-S1-U4', name: 'Therapeutic Communication' }, { unitId: 'DCP-S1-U5', name: 'Common Psychiatric Disorders I' } ],
        2: [ { unitId: 'DCP-S2-U1', name: 'Common Psychiatric Disorders II' }, { unitId: 'DCP-S2-U2', name: 'Psychopharmacology I' }, { unitId: 'DCP-S2-U3', name: 'Child & Adolescent Psychiatry' }, { unitId: 'DCP-S2-U4', name: 'Geriatric Psychiatry' }, { unitId: 'DCP-S2-U5', name: 'Crisis Intervention' } ],
        3: [ { unitId: 'DCP-S3-U1', name: 'Community Psychiatry Nursing' }, { unitId: 'DCP-S3-U2', name: 'Advanced Psychopharmacology' }, { unitId: 'DCP-S3-U3', name: 'Psychotherapy Basics' }, { unitId: 'DCP-S3-U4', name: 'Community Outreach' }, { unitId: 'DCP-S3-U5', name: 'Clinical Practicum II' } ],
        4: [ { unitId: 'DCP-S4-U1', name: 'Advanced Psychiatric Nursing' }, { unitId: 'DCP-S4-U2', name: 'Rehabilitation Nursing' }, { unitId: 'DCP-S4-U3', name: 'Forensic Psychiatry' }, { unitId: 'DCP-S4-U4', name: 'Community Mental Health' }, { unitId: 'DCP-S4-U5', name: 'Clinical Practicum III' } ],
        5: [ { unitId: 'DCP-S5-U1', name: 'Addiction Psychiatry' }, { unitId: 'DCP-S5-U2', name: 'Eating Disorders' }, { unitId: 'DCP-S5-U3', name: 'Personality Disorders' }, { unitId: 'DCP-S5-U4', name: 'Trauma-Informed Care' }, { unitId: 'DCP-S5-U5', name: 'Clinical Practicum V' } ],
        6: [ { unitId: 'DCP-S6-U1', name: 'Psychiatric Nursing Leadership' }, { unitId: 'DCP-S6-U2', name: 'Research in Psychiatric Nursing' }, { unitId: 'DCP-S6-U3', name: 'Final Psychiatry Practicum' }, { unitId: 'DCP-S6-U4', name: 'Comprehensive Psychiatric Review' }, { unitId: 'DCP-S6-U5', name: 'Final Psychiatry Assessment' } ],
      },
      'DDT': {
        1: [ { unitId: 'DDT-S1-U1', name: 'Introduction to Dental Technology' }, { unitId: 'DDT-S1-U2', name: 'Dental Anatomy & Physiology' }, { unitId: 'DDT-S1-U3', name: 'Dental Materials I' }, { unitId: 'DDT-S1-U4', name: 'Laboratory Safety' }, { unitId: 'DDT-S1-U5', name: 'Basic Laboratory Techniques' } ],
        2: [ { unitId: 'DDT-S2-U1', name: 'Complete Denture Construction I' }, { unitId: 'DDT-S2-U2', name: 'Partial Denture Construction I' }, { unitId: 'DDT-S2-U3', name: 'Dental Materials II' }, { unitId: 'DDT-S2-U4', name: 'Orthodontic Appliances I' }, { unitId: 'DDT-S2-U5', name: 'Clinical Practicum I' } ],
        3: [ { unitId: 'DDT-S3-U1', name: 'Complete Denture Construction II' }, { unitId: 'DDT-S3-U2', name: 'Partial Denture Construction II' }, { unitId: 'DDT-S3-U3', name: 'Orthodontic Appliances II' }, { unitId: 'DDT-S3-U4', name: 'Crown & Bridge Work I' }, { unitId: 'DDT-S3-U5', name: 'Clinical Practicum II' } ],
        4: [ { unitId: 'DDT-S4-U1', name: 'Complete Denture Construction III' }, { unitId: 'DDT-S4-U2', name: 'Partial Denture Construction III' }, { unitId: 'DDT-S4-U3', name: 'Crown & Bridge Work II' }, { unitId: 'DDT-S4-U4', name: 'Implant Prosthodontics' }, { unitId: 'DDT-S4-U5', name: 'Clinical Practicum III' } ],
        5: [ { unitId: 'DDT-S5-U1', name: 'Advanced Complete Dentures' }, { unitId: 'DDT-S5-U2', name: 'Advanced Partial Dentures' }, { unitId: 'DDT-S5-U3', name: 'Advanced Crown & Bridge' }, { unitId: 'DDT-S5-U4', name: 'Maxillofacial Prosthetics' }, { unitId: 'DDT-S5-U5', name: 'Clinical Practicum IV' } ],
        6: [ { unitId: 'DDT-S6-U1', name: 'Dental Laboratory Management' }, { unitId: 'DDT-S6-U2', name: 'Research in Dental Technology' }, { unitId: 'DDT-S6-U3', name: 'Final Dental Lab Practicum' }, { unitId: 'DDT-S6-U4', name: 'Comprehensive Dental Lab Review' }, { unitId: 'DDT-S6-U5', name: 'Final Dental Lab Assessment' } ],
      },
      'ORD': {
        1: [ { unitId: 'ORD-S1-U1', name: 'Introduction to ENT Nursing' }, { unitId: 'ORD-S1-U2', name: 'ENT Anatomy & Physiology' }, { unitId: 'ORD-S1-U3', name: 'ENT Assessment' }, { unitId: 'ORD-S1-U4', name: 'ENT Instruments' }, { unitId: 'ORD-S1-U5', name: 'Patient Positioning in ENT' } ],
        2: [ { unitId: 'ORD-S2-U1', name: 'Ear Disorders' }, { unitId: 'ORD-S2-U2', name: 'Nasal Disorders' }, { unitId: 'ORD-S2-U3', name: 'Throat Disorders' }, { unitId: 'ORD-S2-U4', name: 'ENT Medications' }, { unitId: 'ORD-S2-U5', name: 'Clinical Practicum I' } ],
        3: [ { unitId: 'ORD-S3-U1', name: 'ENT Surgical Assistance' }, { unitId: 'ORD-S3-U2', name: 'Hearing Tests' }, { unitId: 'ORD-S3-U3', name: 'Balance Disorders' }, { unitId: 'ORD-S3-U4', name: 'Speech & Language Disorders' }, { unitId: 'ORD-S3-U5', name: 'Clinical Practicum II' } ],
        4: [ { unitId: 'ORD-S4-U1', name: 'Advanced ENT Nursing' }, { unitId: 'ORD-S4-U2', name: 'ENT Emergencies' }, { unitId: 'ORD-S4-U3', name: 'ENT Equipment Maintenance' }, { unitId: 'ORD-S4-U4', name: 'Final Practicum' }, { unitId: 'ORD-S4-U5', name: 'Final Assessment' } ],
        5: [ { unitId: 'ORD-S5-U1', name: 'Advanced Ear Surgery Assistance' }, { unitId: 'ORD-S5-U2', name: 'Advanced Nose Surgery Assistance' }, { unitId: 'ORD-S5-U3', name: 'Advanced Throat Surgery Assistance' }, { unitId: 'ORD-S5-U4', name: 'Clinical Practicum III' }, { unitId: 'ORD-S5-U5', name: 'Advanced Clinical Skills' } ],
        6: [ { unitId: 'ORD-S6-U1', name: 'ENT Nursing Leadership' }, { unitId: 'ORD-S6-U2', name: 'Research in ENT Nursing' }, { unitId: 'ORD-S6-U3', name: 'Final ENT Practicum' }, { unitId: 'ORD-S6-U4', name: 'Comprehensive ENT Review' }, { unitId: 'ORD-S6-U5', name: 'Final ENT Assessment' } ],
      },
      'MLT': {
        1: [ { unitId: 'MLT-S1-U1', name: 'Basic Laboratory Techniques' }, { unitId: 'MLT-S1-U2', name: 'Clinical Chemistry I' }, { unitId: 'MLT-S1-U3', name: 'Haematology I' }, { unitId: 'MLT-S1-U4', name: 'Medical Microbiology I' }, { unitId: 'MLT-S1-U5', name: 'Laboratory Safety' } ],
        2: [ { unitId: 'MLT-S2-U1', name: 'Clinical Chemistry II' }, { unitId: 'MLT-S2-U2', name: 'Haematology II' }, { unitId: 'MLT-S2-U3', name: 'Medical Microbiology II' }, { unitId: 'MLT-S2-U4', name: 'Parasitology I' }, { unitId: 'MLT-S2-U5', name: 'Serology I' } ],
        3: [ { unitId: 'MLT-S3-U1', name: 'Clinical Chemistry III' }, { unitId: 'MLT-S3-U2', name: 'Haematology III' }, { unitId: 'MLT-S3-U3', name: 'Medical Microbiology III' }, { unitId: 'MLT-S3-U4', name: 'Parasitology II' }, { unitId: 'MLT-S3-U5', name: 'Serology II' } ],
        4: [ { unitId: 'MLT-S4-U1', name: 'Histopathology I' }, { unitId: 'MLT-S4-U2', name: 'Cytology I' }, { unitId: 'MLT-S4-U3', name: 'Immunology I' }, { unitId: 'MLT-S4-U4', name: 'Blood Transfusion I' }, { unitId: 'MLT-S4-U5', name: 'Quality Control I' } ],
        5: [ { unitId: 'MLT-S5-U1', name: 'Histopathology II' }, { unitId: 'MLT-S5-U2', name: 'Cytology II' }, { unitId: 'MLT-S5-U3', name: 'Immunology II' }, { unitId: 'MLT-S5-U4', name: 'Blood Transfusion II' }, { unitId: 'MLT-S5-U5', name: 'Quality Control II' } ],
        6: [ { unitId: 'MLT-S6-U1', name: 'Molecular Diagnostics' }, { unitId: 'MLT-S6-U2', name: 'Advanced Microbiology' }, { unitId: 'MLT-S6-U3', name: 'Advanced Haematology' }, { unitId: 'MLT-S6-U4', name: 'Laboratory Management' }, { unitId: 'MLT-S6-U5', name: 'Final Lab Practicum' } ],
      },
      'DMR': {
        1: [ { unitId: 'DMR-S1-U1', name: 'Introduction to Medical Radiography' }, { unitId: 'DMR-S1-U2', name: 'Radiation Physics' }, { unitId: 'DMR-S1-U3', name: 'Radiation Protection' }, { unitId: 'DMR-S1-U4', name: 'Radiographic Equipment I' }, { unitId: 'DMR-S1-U5', name: 'Patient Positioning I' } ],
        2: [ { unitId: 'DMR-S2-U1', name: 'Radiographic Positioning II' }, { unitId: 'DMR-S2-U2', name: 'Image Processing' }, { unitId: 'DMR-S2-U3', name: 'Radiation Biology' }, { unitId: 'DMR-S2-U4', name: 'Contrast Media' }, { unitId: 'DMR-S2-U5', name: 'Clinical Practicum I' } ],
        3: [ { unitId: 'DMR-S3-U1', name: 'Special Radiographic Procedures' }, { unitId: 'DMR-S3-U2', name: 'CT Basics' }, { unitId: 'DMR-S3-U3', name: 'MRI Basics' }, { unitId: 'DMR-S3-U4', name: 'Ultrasound Basics' }, { unitId: 'DMR-S3-U5', name: 'Clinical Practicum II' } ],
        4: [ { unitId: 'DMR-S4-U1', name: 'Advanced Radiographic Techniques' }, { unitId: 'DMR-S4-U2', name: 'Quality Assurance in Radiography' }, { unitId: 'DMR-S4-U3', name: 'Radiation Safety Officer Training' }, { unitId: 'DMR-S4-U4', name: 'Final Practicum' }, { unitId: 'DMR-S4-U5', name: 'Final Assessment' } ],
        5: [ { unitId: 'DMR-S5-U1', name: 'Advanced CT' }, { unitId: 'DMR-S5-U2', name: 'Advanced MRI' }, { unitId: 'DMR-S5-U3', name: 'Advanced Ultrasound' }, { unitId: 'DMR-S5-U4', name: 'Clinical Practicum III' }, { unitId: 'DMR-S5-U5', name: 'Advanced Clinical Skills' } ],
        6: [ { unitId: 'DMR-S6-U1', name: 'Radiography Leadership' }, { unitId: 'DMR-S6-U2', name: 'Research in Radiography' }, { unitId: 'DMR-S6-U3', name: 'Final Radiography Practicum' }, { unitId: 'DMR-S6-U4', name: 'Comprehensive Radiography Review' }, { unitId: 'DMR-S6-U5', name: 'Final Radiography Assessment' } ],
      },
      'DEC': {
        1: [ { unitId: 'DEC-S1-U1', name: 'Introduction to Emergency Care' }, { unitId: 'DEC-S1-U2', name: 'Basic Life Support' }, { unitId: 'DEC-S1-U3', name: 'Trauma Assessment' }, { unitId: 'DEC-S1-U4', name: 'Airway Management' }, { unitId: 'DEC-S1-U5', name: 'CPR & Resuscitation' } ],
        2: [ { unitId: 'DEC-S2-U1', name: 'Trauma Management' }, { unitId: 'DEC-S2-U2', name: 'Medical Emergencies' }, { unitId: 'DEC-S2-U3', name: 'Paediatric Emergencies' }, { unitId: 'DEC-S2-U4', name: 'Obstetric Emergencies' }, { unitId: 'DEC-S2-U5', name: 'Ambulance Operations' } ],
        3: [ { unitId: 'DEC-S3-U1', name: 'Disaster Management' }, { unitId: 'DEC-S3-U2', name: 'Mass Casualty Incidents' }, { unitId: 'DEC-S3-U3', name: 'Pre-hospital Care' }, { unitId: 'DEC-S3-U4', name: 'Clinical Practicum I' }, { unitId: 'DEC-S3-U5', name: 'Emergency Department Rotation' } ],
        4: [ { unitId: 'DEC-S4-U1', name: 'Advanced Life Support' }, { unitId: 'DEC-S4-U2', name: 'Critical Care Transport' }, { unitId: 'DEC-S4-U3', name: 'Disaster Response' }, { unitId: 'DEC-S4-U4', name: 'Final Practicum' }, { unitId: 'DEC-S4-U5', name: 'Final Assessment' } ],
        5: [ { unitId: 'DEC-S5-U1', name: 'Advanced Trauma Care' }, { unitId: 'DEC-S5-U2', name: 'Advanced Cardiac Life Support' }, { unitId: 'DEC-S5-U3', name: 'Advanced Pediatric Emergency Care' }, { unitId: 'DEC-S5-U4', name: 'Clinical Practicum III' }, { unitId: 'DEC-S5-U5', name: 'Advanced Clinical Skills' } ],
        6: [ { unitId: 'DEC-S6-U1', name: 'Emergency Care Leadership' }, { unitId: 'DEC-S6-U2', name: 'Research in Emergency Care' }, { unitId: 'DEC-S6-U3', name: 'Final Emergency Care Practicum' }, { unitId: 'DEC-S6-U4', name: 'Comprehensive Emergency Care Review' }, { unitId: 'DEC-S6-U5', name: 'Final Emergency Care Assessment' } ],
      },
      'MER': {
        1: [ { unitId: 'MER-S1-U1', name: 'Introduction to Medical Records' }, { unitId: 'MER-S1-U2', name: 'Health Information Systems' }, { unitId: 'MER-S1-U3', name: 'Medical Terminology' }, { unitId: 'MER-S1-U4', name: 'Patient Registration' }, { unitId: 'MER-S1-U5', name: 'Record Keeping Basics' } ],
        2: [ { unitId: 'MER-S2-U1', name: 'Medical Coding' }, { unitId: 'MER-S2-U2', name: 'Health Information Management' }, { unitId: 'MER-S2-U3', name: 'Records Retrieval' }, { unitId: 'MER-S2-U4', name: 'Data Quality' }, { unitId: 'MER-S2-U5', name: 'Electronic Health Records' } ],
        3: [ { unitId: 'MER-S3-U1', name: 'Health Statistics' }, { unitId: 'MER-S3-U2', name: 'Medical Coding II' }, { unitId: 'MER-S3-U3', name: 'Data Analysis' }, { unitId: 'MER-S3-U4', name: 'Health Information Policy' }, { unitId: 'MER-S3-U5', name: 'Clinical Practicum I' } ],
        4: [ { unitId: 'MER-S4-U1', name: 'Advanced Health Information' }, { unitId: 'MER-S4-U2', name: 'Records Management' }, { unitId: 'MER-S4-U3', name: 'Health Information Systems Implementation' }, { unitId: 'MER-S4-U4', name: 'Final Practicum' }, { unitId: 'MER-S4-U5', name: 'Final Assessment' } ],
        5: [ { unitId: 'MER-S5-U1', name: 'Advanced Medical Coding' }, { unitId: 'MER-S5-U2', name: 'Health Data Analytics' }, { unitId: 'MER-S5-U3', name: 'Electronic Health Records Implementation' }, { unitId: 'MER-S5-U4', name: 'Clinical Practicum III' }, { unitId: 'MER-S5-U5', name: 'Advanced Clinical Skills' } ],
        6: [ { unitId: 'MER-S6-U1', name: 'Health Information Leadership' }, { unitId: 'MER-S6-U2', name: 'Research in Health Information' }, { unitId: 'MER-S6-U3', name: 'Final Health Info Practicum' }, { unitId: 'MER-S6-U4', name: 'Comprehensive Health Info Review' }, { unitId: 'MER-S6-U5', name: 'Final Health Info Assessment' } ],
      },
      'DOT': {
        1: [ { unitId: 'DOT-S1-U1', name: 'Introduction to Occupational Therapy' }, { unitId: 'DOT-S1-U2', name: 'Anatomy & Physiology for OT' }, { unitId: 'DOT-S1-U3', name: 'Occupational Performance' }, { unitId: 'DOT-S1-U4', name: 'Therapeutic Activities' }, { unitId: 'DOT-S1-U5', name: 'Assistive Devices I' } ],
        2: [ { unitId: 'DOT-S2-U1', name: 'Paediatric Occupational Therapy' }, { unitId: 'DOT-S2-U2', name: 'Geriatric Occupational Therapy' }, { unitId: 'DOT-S2-U3', name: 'Hand Therapy' }, { unitId: 'DOT-S2-U4', name: 'Splinting' }, { unitId: 'DOT-S2-U5', name: 'Clinical Practicum I' } ],
        3: [ { unitId: 'DOT-S3-U1', name: 'Mental Health Occupational Therapy' }, { unitId: 'DOT-S3-U2', name: 'Physical Disability OT' }, { unitId: 'DOT-S3-U3', name: 'Sensory Integration' }, { unitId: 'DOT-S3-U4', name: 'Community OT' }, { unitId: 'DOT-S3-U5', name: 'Clinical Practicum II' } ],
        4: [ { unitId: 'DOT-S4-U1', name: 'Advanced OT Techniques' }, { unitId: 'DOT-S4-U2', name: 'Home Modifications' }, { unitId: 'DOT-S4-U3', name: 'Work Rehabilitation' }, { unitId: 'DOT-S4-U4', name: 'Final Practicum' }, { unitId: 'DOT-S4-U5', name: 'Final Assessment' } ],
        5: [ { unitId: 'DOT-S5-U1', name: 'Advanced OT Techniques' }, { unitId: 'DOT-S5-U2', name: 'Advanced Paediatric OT' }, { unitId: 'DOT-S5-U3', name: 'Advanced Geriatric OT' }, { unitId: 'DOT-S5-U4', name: 'Clinical Practicum III' }, { unitId: 'DOT-S5-U5', name: 'Advanced Clinical Skills' } ],
        6: [ { unitId: 'DOT-S6-U1', name: 'OT Leadership' }, { unitId: 'DOT-S6-U2', name: 'Research in OT' }, { unitId: 'DOT-S6-U3', name: 'Final OT Practicum' }, { unitId: 'DOT-S6-U4', name: 'Comprehensive OT Review' }, { unitId: 'DOT-S6-U5', name: 'Final OT Assessment' } ],
      },
      'OPM': {
        1: [ { unitId: 'OPM-S1-U1', name: 'Introduction to Clinical Medicine' }, { unitId: 'OPM-S1-U2', name: 'Anatomy & Physiology for Orthopaedics' }, { unitId: 'OPM-S1-U3', name: 'Orthopaedic Anatomy' }, { unitId: 'OPM-S1-U4', name: 'Fracture Management Basics' }, { unitId: 'OPM-S1-U5', name: 'Orthopaedic Instruments' } ],
        2: [ { unitId: 'OPM-S2-U1', name: 'Fracture Management II' }, { unitId: 'OPM-S2-U2', name: 'Joint Disorders' }, { unitId: 'OPM-S2-U3', name: 'Soft Tissue Injuries' }, { unitId: 'OPM-S2-U4', name: 'Casting & Splinting' }, { unitId: 'OPM-S2-U5', name: 'Clinical Practicum I' } ],
        3: [ { unitId: 'OPM-S3-U1', name: 'Spinal Disorders' }, { unitId: 'OPM-S3-U2', name: 'Joint Replacement Assistance' }, { unitId: 'OPM-S3-U3', name: 'Sports Injuries' }, { unitId: 'OPM-S3-U4', name: 'Rehabilitation Principles' }, { unitId: 'OPM-S3-U5', name: 'Clinical Practicum II' } ],
        4: [ { unitId: 'OPM-S4-U1', name: 'Advanced Orthopaedic Care' }, { unitId: 'OPM-S4-U2', name: 'Amputation Care' }, { unitId: 'OPM-S4-U3', name: 'Orthopaedic Equipment' }, { unitId: 'OPM-S4-U4', name: 'Final Practicum' }, { unitId: 'OPM-S4-U5', name: 'Final Assessment' } ],
        5: [ { unitId: 'OPM-S5-U1', name: 'Advanced Fracture Management' }, { unitId: 'OPM-S5-U2', name: 'Advanced Joint Replacement Assistance' }, { unitId: 'OPM-S5-U3', name: 'Advanced Spinal Care' }, { unitId: 'OPM-S5-U4', name: 'Clinical Practicum III' }, { unitId: 'OPM-S5-U5', name: 'Advanced Clinical Skills' } ],
        6: [ { unitId: 'OPM-S6-U1', name: 'Orthopaedic Nursing Leadership' }, { unitId: 'OPM-S6-U2', name: 'Research in Orthopaedics' }, { unitId: 'OPM-S6-U3', name: 'Final Orthopaedic Practicum' }, { unitId: 'OPM-S6-U4', name: 'Comprehensive Orthopaedic Review' }, { unitId: 'OPM-S6-U5', name: 'Final Orthopaedic Assessment' } ],
      },
      'OTD': {
        1: [ { unitId: 'OTD-S1-U1', name: 'Introduction to Orthopaedic Technology' }, { unitId: 'OTD-S1-U2', name: 'Orthopaedic Materials' }, { unitId: 'OTD-S1-U3', name: 'Casting Techniques I' }, { unitId: 'OTD-S1-U4', name: 'Splinting I' }, { unitId: 'OTD-S1-U5', name: 'Orthopaedic Workshop Safety' } ],
        2: [ { unitId: 'OTD-S2-U1', name: 'Casting Techniques II' }, { unitId: 'OTD-S2-U2', name: 'Splinting II' }, { unitId: 'OTD-S2-U3', name: 'Brace Fabrication' }, { unitId: 'OTD-S2-U4', name: 'Orthotic Design' }, { unitId: 'OTD-S2-U5', name: 'Clinical Practicum I' } ],
        3: [ { unitId: 'OTD-S3-U1', name: 'Advanced Casting' }, { unitId: 'OTD-S3-U2', name: 'Advanced Splinting' }, { unitId: 'OTD-S3-U3', name: 'Custom Orthotics' }, { unitId: 'OTD-S3-U4', name: 'Prosthetic Basics' }, { unitId: 'OTD-S3-U5', name: 'Clinical Practicum II' } ],
        4: [ { unitId: 'OTD-S4-U1', name: 'Advanced Orthopaedic Technology' }, { unitId: 'OTD-S4-U2', name: 'Orthopaedic Equipment Maintenance' }, { unitId: 'OTD-S4-U3', name: 'Quality Control' }, { unitId: 'OTD-S4-U4', name: 'Final Practicum' }, { unitId: 'OTD-S4-U5', name: 'Final Assessment' } ],
        5: [ { unitId: 'OTD-S5-U1', name: 'Complex Casting' }, { unitId: 'OTD-S5-U2', name: 'Complex Splinting' }, { unitId: 'OTD-S5-U3', name: 'Custom Prosthetics' }, { unitId: 'OTD-S5-U4', name: 'Clinical Practicum III' }, { unitId: 'OTD-S5-U5', name: 'Advanced Clinical Skills' } ],
        6: [ { unitId: 'OTD-S6-U1', name: 'Orthopaedic Technology Leadership' }, { unitId: 'OTD-S6-U2', name: 'Research in Orthopaedic Technology' }, { unitId: 'OTD-S6-U3', name: 'Final Orthopaedic Tech Practicum' }, { unitId: 'OTD-S6-U4', name: 'Comprehensive Orthopaedic Tech Review' }, { unitId: 'OTD-S6-U5', name: 'Final Orthopaedic Tech Assessment' } ],
      },
      'PHA': {
        1: [ { unitId: 'PHA-S1-U1', name: 'Pharmaceutical Chemistry I' }, { unitId: 'PHA-S1-U2', name: 'Pharmacognosy I' }, { unitId: 'PHA-S1-U3', name: 'Pharmaceutical Calculations' }, { unitId: 'PHA-S1-U4', name: 'Dispensing Practice I' }, { unitId: 'PHA-S1-U5', name: 'Anatomy & Physiology' } ],
        2: [ { unitId: 'PHA-S2-U1', name: 'Pharmaceutical Chemistry II' }, { unitId: 'PHA-S2-U2', name: 'Pharmacognosy II' }, { unitId: 'PHA-S2-U3', name: 'Dispensing Practice II' }, { unitId: 'PHA-S2-U4', name: 'Pharmacy Law & Ethics' }, { unitId: 'PHA-S2-U5', name: 'Community Pharmacy Practice' } ],
        3: [ { unitId: 'PHA-S3-U1', name: 'Pharmacology I' }, { unitId: 'PHA-S3-U2', name: 'Pharmaceutics I' }, { unitId: 'PHA-S3-U3', name: 'Clinical Pharmacy I' }, { unitId: 'PHA-S3-U4', name: 'Hospital Pharmacy' }, { unitId: 'PHA-S3-U5', name: 'Pharmacy Practice I' } ],
        4: [ { unitId: 'PHA-S4-U1', name: 'Pharmacology II' }, { unitId: 'PHA-S4-U2', name: 'Pharmaceutics II' }, { unitId: 'PHA-S4-U3', name: 'Clinical Pharmacy II' }, { unitId: 'PHA-S4-U4', name: 'Industrial Pharmacy' }, { unitId: 'PHA-S4-U5', name: 'Pharmacy Practice II' } ],
        5: [ { unitId: 'PHA-S5-U1', name: 'Pharmacology III' }, { unitId: 'PHA-S5-U2', name: 'Pharmaceutics III' }, { unitId: 'PHA-S5-U3', name: 'Clinical Pharmacy III' }, { unitId: 'PHA-S5-U4', name: 'Drug Information' }, { unitId: 'PHA-S5-U5', name: 'Pharmacy Management' } ],
        6: [ { unitId: 'PHA-S6-U1', name: 'Pharmacology IV' }, { unitId: 'PHA-S6-U2', name: 'Industrial Pharmacy II' }, { unitId: 'PHA-S6-U3', name: 'Clinical Pharmacy III' }, { unitId: 'PHA-S6-U4', name: 'Pharmacy Project' }, { unitId: 'PHA-S6-U5', name: 'Final Pharmacy Assessment' } ],
      },
      'DPT': {
        1: [ { unitId: 'DPT-S1-U1', name: 'Human Anatomy I' }, { unitId: 'DPT-S1-U2', name: 'Human Physiology I' }, { unitId: 'DPT-S1-U3', name: 'Kinesiology I' }, { unitId: 'DPT-S1-U4', name: 'Introduction to Physiotherapy' }, { unitId: 'DPT-S1-U5', name: 'Therapeutic Exercise I' } ],
        2: [ { unitId: 'DPT-S2-U1', name: 'Human Anatomy II' }, { unitId: 'DPT-S2-U2', name: 'Human Physiology II' }, { unitId: 'DPT-S2-U3', name: 'Kinesiology II' }, { unitId: 'DPT-S2-U4', name: 'Therapeutic Exercise II' }, { unitId: 'DPT-S2-U5', name: 'Electrotherapy I' } ],
        3: [ { unitId: 'DPT-S3-U1', name: 'Orthopaedic Physiotherapy I' }, { unitId: 'DPT-S3-U2', name: 'Neurological Physiotherapy I' }, { unitId: 'DPT-S3-U3', name: 'Cardiorespiratory Physiotherapy I' }, { unitId: 'DPT-S3-U4', name: 'Electrotherapy II' }, { unitId: 'DPT-S3-U5', name: 'Clinical Practice I' } ],
        4: [ { unitId: 'DPT-S4-U1', name: 'Orthopaedic Physiotherapy II' }, { unitId: 'DPT-S4-U2', name: 'Neurological Physiotherapy II' }, { unitId: 'DPT-S4-U3', name: 'Cardiorespiratory Physiotherapy II' }, { unitId: 'DPT-S4-U4', name: 'Manual Therapy' }, { unitId: 'DPT-S4-U5', name: 'Clinical Practice II' } ],
        5: [ { unitId: 'DPT-S5-U1', name: 'Paediatric Physiotherapy' }, { unitId: 'DPT-S5-U2', name: 'Geriatric Physiotherapy' }, { unitId: 'DPT-S5-U3', name: 'Sports Physiotherapy' }, { unitId: 'DPT-S5-U5', name: 'Clinical Practice III' } ],
        6: [ { unitId: 'DPT-S6-U1', name: 'Rehabilitation Management' }, { unitId: 'DPT-S6-U2', name: 'Community Based Rehabilitation' }, { unitId: 'DPT-S6-U3', name: 'Physiotherapy Project' }, { unitId: 'DPT-S6-U4', name: 'Final Clinical Assessment' }, { unitId: 'DPT-S6-U5', name: 'Professional Practice' } ],
      },
      'PHD': {
        1: [ { unitId: 'PHD-S1-U1', name: 'Foundations of Dentistry and Oral Health' }, { unitId: 'PHD-S1-U2', name: 'Human Anatomy and Physiology' }, { unitId: 'PHD-S1-U3', name: 'Oral Biology and Dental Anatomy' }, { unitId: 'PHD-S1-U4', name: 'Basic Microbiology and Infection Prevention' }, { unitId: 'PHD-S1-U5', name: 'Communication and Professional Practice' } ],
        2: [ { unitId: 'PHD-S2-U1', name: 'Oral Pathology and Oral Medicine' }, { unitId: 'PHD-S2-U2', name: 'Dental Materials and Instruments' }, { unitId: 'PHD-S2-U3', name: 'Preventive Dentistry' }, { unitId: 'PHD-S2-U4', name: 'Dental Radiography and Radiation Safety' }, { unitId: 'PHD-S2-U5', name: 'Preclinical Dental Skills' } ],
        3: [ { unitId: 'PHD-S3-U1', name: 'Restorative Dentistry' }, { unitId: 'PHD-S3-U2', name: 'Periodontology' }, { unitId: 'PHD-S3-U3', name: 'Paediatric Oral Health' }, { unitId: 'PHD-S3-U4', name: 'Oral Surgery Principles' }, { unitId: 'PHD-S3-U5', name: 'Clinical Skills Practicum I' } ],
        4: [ { unitId: 'PHD-S4-U1', name: 'Dental Public Health and Epidemiology' }, { unitId: 'PHD-S4-U2', name: 'Community Oral Health Promotion' }, { unitId: 'PHD-S4-U3', name: 'Dental Emergencies' }, { unitId: 'PHD-S4-U4', name: 'Clinical Dental Practice I' }, { unitId: 'PHD-S4-U5', name: 'Clinical Skills Practicum II' } ],
        5: [ { unitId: 'PHD-S5-U1', name: 'Advanced Preventive and Restorative Care' }, { unitId: 'PHD-S5-U2', name: 'Oral Health Programme Planning' }, { unitId: 'PHD-S5-U3', name: 'Clinical Dental Practice II' }, { unitId: 'PHD-S5-U4', name: 'Research Methods and Audit' }, { unitId: 'PHD-S5-U5', name: 'Community Dental Placement' } ],
        6: [ { unitId: 'PHD-S6-U1', name: 'Integrated Dental Care' }, { unitId: 'PHD-S6-U2', name: 'Health Promotion and Programme Evaluation' }, { unitId: 'PHD-S6-U3', name: 'Clinical Dental Practice III' }, { unitId: 'PHD-S6-U4', name: 'Research Project' }, { unitId: 'PHD-S6-U5', name: 'Final Clinical Practicum and Assessment' } ],
      },
      'DHP': {
        1: [ { unitId: 'DHP-S1-U1', name: 'Introduction to Health Promotion' }, { unitId: 'DHP-S1-U2', name: 'Community Health Basics' }, { unitId: 'DHP-S1-U3', name: 'Health Education Methods' }, { unitId: 'DHP-S1-U4', name: 'Communication Skills' }, { unitId: 'DHP-S1-U5', name: 'Community Assessment' } ],
        2: [ { unitId: 'DHP-S2-U1', name: 'Health Promotion Campaigns' }, { unitId: 'DHP-S2-U2', name: 'School Health Programs' }, { unitId: 'DHP-S2-U3', name: 'Workplace Health' }, { unitId: 'DHP-S2-U4', name: 'Nutrition Education' }, { unitId: 'DHP-S2-U5', name: 'Clinical Practicum I' } ],
        3: [ { unitId: 'DHP-S3-U1', name: 'Advanced Health Promotion' }, { unitId: 'DHP-S3-U2', name: 'Disease Prevention Programs' }, { unitId: 'DHP-S3-U3', name: 'Health Policy Advocacy' }, { unitId: 'DHP-S3-U4', name: 'Community Mobilization' }, { unitId: 'DHP-S3-U5', name: 'Clinical Practicum II' } ],
        4: [ { unitId: 'DHP-S4-U1', name: 'Health Promotion Evaluation' }, { unitId: 'DHP-S4-U2', name: 'Program Management' }, { unitId: 'DHP-S4-U3', name: 'Stakeholder Engagement' }, { unitId: 'DHP-S4-U4', name: 'Final Practicum' }, { unitId: 'DHP-S4-U5', name: 'Final Assessment' } ],
      },
      'DEH': {
        1: [ { unitId: 'DEH-S1-U1', name: 'Introduction to Environmental Health' }, { unitId: 'DEH-S1-U2', name: 'Water Sanitation' }, { unitId: 'DEH-S1-U3', name: 'Food Safety' }, { unitId: 'DEH-S1-U4', name: 'Housing & Health' }, { unitId: 'DEH-S1-U5', name: 'Community Health Basics' } ],
        2: [ { unitId: 'DEH-S2-U1', name: 'Vector Control' }, { unitId: 'DEH-S2-U2', name: 'Waste Management' }, { unitId: 'DEH-S2-U3', name: 'Air Pollution' }, { unitId: 'DEH-S2-U4', name: 'Water Quality Testing' }, { unitId: 'DEH-S2-U5', name: 'Food Inspection' } ],
        3: [ { unitId: 'DEH-S3-U1', name: 'Environmental Health Inspection' }, { unitId: 'DEH-S3-U2', name: 'Communicable Disease Control' }, { unitId: 'DEH-S3-U3', name: 'Non-communicable Diseases' }, { unitId: 'DEH-S3-U4', name: 'Health Promotion' }, { unitId: 'DEH-S3-U5', name: 'Field Practicum I' } ],
        4: [ { unitId: 'DEH-S4-U1', name: 'Occupational Health' }, { unitId: 'DEH-S4-U2', name: 'Climate Change & Health' }, { unitId: 'DEH-S4-U3', name: 'Environmental Health Policy' }, { unitId: 'DEH-S4-U4', name: 'Final Practicum' }, { unitId: 'DEH-S4-U5', name: 'Final Assessment' } ],
      },
      'DMHNE': {
        1: [ { unitId: 'DMHNE-S1-U1', name: 'Advanced Mental Health Nursing' }, { unitId: 'DMHNE-S1-U2', name: 'Advanced Psychiatric Assessment' }, { unitId: 'DMHNE-S1-U3', name: 'Advanced Psychopharmacology' }, { unitId: 'DMHNE-S1-U4', name: 'Crisis Intervention' }, { unitId: 'DMHNE-S1-U5', name: 'Community Mental Health' } ],
        2: [ { unitId: 'DMHNE-S2-U1', name: 'Advanced Psychiatric Disorders' }, { unitId: 'DMHNE-S2-U2', name: 'Substance Abuse Advanced' }, { unitId: 'DMHNE-S2-U3', name: 'Child & Adolescent Mental Health Advanced' }, { unitId: 'DMHNE-S2-U4', name: 'Geriatric Mental Health Advanced' }, { unitId: 'DMHNE-S2-U5', name: 'Clinical Practicum I' } ],
        3: [ { unitId: 'DMHNE-S3-U1', name: 'Advanced Psychiatric Care' }, { unitId: 'DMHNE-S3-U2', name: 'Mental Health Policy' }, { unitId: 'DMHNE-S3-U3', name: 'Quality Assurance in Mental Health Nursing' }, { unitId: 'DMHNE-S3-U4', name: 'Final Practicum' }, { unitId: 'DMHNE-S3-U5', name: 'Final Assessment' } ],
      },
      'DNE': {
        1: [ { unitId: 'DNE-S1-U1', name: 'Advanced Nursing Practice' }, { unitId: 'DNE-S1-U2', name: 'Advanced Health Assessment' }, { unitId: 'DNE-S1-U3', name: 'Advanced Medical Surgical Nursing' }, { unitId: 'DNE-S1-U4', name: 'Nursing Research Methods' }, { unitId: 'DNE-S1-U5', name: 'Health Policy' } ],
        2: [ { unitId: 'DNE-S2-U1', name: 'Advanced Community Health Nursing' }, { unitId: 'DNE-S2-U2', name: 'Advanced Maternal Health' }, { unitId: 'DNE-S2-U3', name: 'Advanced Paediatric Nursing' }, { unitId: 'DNE-S2-U4', name: 'Nursing Education' }, { unitId: 'DNE-S2-U5', name: 'Clinical Practicum' } ],
        3: [ { unitId: 'DNE-S3-U1', name: 'Nursing Management' }, { unitId: 'DNE-S3-U2', name: 'Health Systems Management' }, { unitId: 'DNE-S3-U3', name: 'Quality Assurance in Nursing' }, { unitId: 'DNE-S3-U4', name: 'Final Clinical Practicum' }, { unitId: 'DNE-S3-U5', name: 'Final Nursing Assessment' } ],
      },
      'DME': {
        1: [ { unitId: 'DME-S1-U1', name: 'Advanced Midwifery Practice' }, { unitId: 'DME-S1-U2', name: 'Advanced Antenatal Care' }, { unitId: 'DME-S1-U3', name: 'Advanced Intrapartum Care' }, { unitId: 'DME-S1-U4', name: 'Advanced Postnatal Care' }, { unitId: 'DME-S1-U5', name: 'Advanced Newborn Care' } ],
        2: [ { unitId: 'DME-S2-U1', name: 'High-Risk Obstetrics' }, { unitId: 'DME-S2-U2', name: 'Neonatal Care' }, { unitId: 'DME-S2-U3', name: 'Family Planning Advanced' }, { unitId: 'DME-S2-U4', name: 'Midwifery Education' }, { unitId: 'DME-S2-U5', name: 'Clinical Practicum' } ],
        3: [ { unitId: 'DME-S3-U1', name: 'Midwifery Management' }, { unitId: 'DME-S3-U2', name: 'Reproductive Health Policy' }, { unitId: 'DME-S3-U3', name: 'Quality Assurance in Midwifery' }, { unitId: 'DME-S3-U4', name: 'Final Midwifery Practicum' }, { unitId: 'DME-S3-U5', name: 'Final Midwifery Assessment' } ],
      },
      'DPCHN': {
        1: [ { unitId: 'DPCHN-S1-U1', name: 'Advanced Pediatric Nursing' }, { unitId: 'DPCHN-S1-U2', name: 'Child Growth & Development' }, { unitId: 'DPCHN-S1-U3', name: 'Pediatric Assessment' }, { unitId: 'DPCHN-S1-U4', name: 'Immunization' }, { unitId: 'DPCHN-S1-U5', name: 'Child Health Nutrition' } ],
        2: [ { unitId: 'DPCHN-S2-U1', name: 'Pediatric Emergencies' }, { unitId: 'DPCHN-S2-U2', name: 'Common Pediatric Diseases' }, { unitId: 'DPCHN-S2-U3', name: 'Neonatal Care' }, { unitId: 'DPCHN-S2-U4', name: 'Adolescent Health' }, { unitId: 'DPCHN-S2-U5', name: 'Clinical Practicum I' } ],
        3: [ { unitId: 'DPCHN-S3-U1', name: 'Advanced Pediatric Care' }, { unitId: 'DPCHN-S3-U2', name: 'Child Protection' }, { unitId: 'DPCHN-S3-U3', name: 'Community Pediatric Health' }, { unitId: 'DPCHN-S3-U4', name: 'Final Practicum' }, { unitId: 'DPCHN-S3-U5', name: 'Final Assessment' } ],
      },
      'DPHN': {
        1: [ { unitId: 'DPHN-S1-U1', name: 'Introduction to Public Health Nursing' }, { unitId: 'DPHN-S1-U2', name: 'Community Health Assessment' }, { unitId: 'DPHN-S1-U3', name: 'Epidemiology Basics' }, { unitId: 'DPHN-S1-U4', name: 'Health Education' }, { unitId: 'DPHN-S1-U5', name: 'Disease Prevention' } ],
        2: [ { unitId: 'DPHN-S2-U1', name: 'Community Health Programs' }, { unitId: 'DPHN-S2-U2', name: 'Maternal & Child Health' }, { unitId: 'DPHN-S2-U3', name: 'Environmental Health' }, { unitId: 'DPHN-S2-U4', name: 'Final Practicum' }, { unitId: 'DPHN-S2-U5', name: 'Final Assessment' } ],
      },
      'DAN': {
        1: [ { unitId: 'DAN-S1-U1', name: 'Introduction to Anaesthesia' }, { unitId: 'DAN-S1-U2', name: 'Pharmacology of Anesthetics' }, { unitId: 'DAN-S1-U3', name: 'Airway Management' }, { unitId: 'DAN-S1-U4', name: 'Monitoring Techniques' }, { unitId: 'DAN-S1-U5', name: 'Patient Safety' } ],
        2: [ { unitId: 'DAN-S2-U1', name: 'General Anesthesia' }, { unitId: 'DAN-S2-U2', name: 'Regional Anesthesia' }, { unitId: 'DAN-S2-U3', name: 'Local Anesthesia' }, { unitId: 'DAN-S2-U4', name: 'Pain Management' }, { unitId: 'DAN-S2-U5', name: 'Clinical Practicum I' } ],
        3: [ { unitId: 'DAN-S3-U1', name: 'Critical Care Anesthesia' }, { unitId: 'DAN-S3-U2', name: 'Obstetric Anesthesia' }, { unitId: 'DAN-S3-U3', name: 'Pediatric Anesthesia' }, { unitId: 'DAN-S3-U4', name: 'Cardiac Anesthesia' }, { unitId: 'DAN-S3-U5', name: 'Clinical Practicum II' } ],
        4: [ { unitId: 'DAN-S4-U1', name: 'Advanced Anesthesia Techniques' }, { unitId: 'DAN-S4-U2', name: 'Anesthesia Equipment' }, { unitId: 'DAN-S4-U3', name: 'Critical Care Medicine' }, { unitId: 'DAN-S4-U4', name: 'Final Practicum' }, { unitId: 'DAN-S4-U5', name: 'Final Assessment' } ],
      },
      'DEA': {
        1: [ { unitId: 'DEA-S1-U1', name: 'Introduction to Audiology' }, { unitId: 'DEA-S1-U2', name: 'Ear Anatomy & Physiology' }, { unitId: 'DEA-S1-U3', name: 'Hearing Assessment I' }, { unitId: 'DEA-S1-U4', name: 'Hearing Aids I' }, { unitId: 'DEA-S1-U5', name: 'Balance Disorders' } ],
        2: [ { unitId: 'DEA-S2-U1', name: 'Hearing Assessment II' }, { unitId: 'DEA-S2-U2', name: 'Hearing Aids II' }, { unitId: 'DEA-S2-U3', name: 'Cochlear Implants' }, { unitId: 'DEA-S2-U4', name: 'Tinnitus Management' }, { unitId: 'DEA-S2-U5', name: 'Clinical Practicum I' } ],
        3: [ { unitId: 'DEA-S3-U1', name: 'Pediatric Audiology' }, { unitId: 'DEA-S3-U2', name: 'Geriatric Audiology' }, { unitId: 'DEA-S3-U3', name: 'Industrial Audiology' }, { unitId: 'DEA-S3-U4', name: 'Community Hearing Programs' }, { unitId: 'DEA-S3-U5', name: 'Clinical Practicum II' } ],
        4: [ { unitId: 'DEA-S4-U1', name: 'Advanced Audiology' }, { unitId: 'DEA-S4-U2', name: 'Audiology Equipment' }, { unitId: 'DEA-S4-U3', name: 'Research in Audiology' }, { unitId: 'DEA-S4-U4', name: 'Final Practicum' }, { unitId: 'DEA-S4-U5', name: 'Final Assessment' } ],
      },
      'HDP': {
        1: [ { unitId: 'HDP-S1-U1', name: 'Advanced Psychiatric Nursing' }, { unitId: 'HDP-S1-U2', name: 'Advanced Psychiatric Assessment' }, { unitId: 'HDP-S1-U3', name: 'Advanced Psychopharmacology' }, { unitId: 'HDP-S1-U4', name: 'Crisis Intervention' }, { unitId: 'HDP-S1-U5', name: 'Community Mental Health' } ],
        2: [ { unitId: 'HDP-S2-U1', name: 'Advanced Psychiatric Disorders' }, { unitId: 'HDP-S2-U2', name: 'Substance Abuse Advanced' }, { unitId: 'HDP-S2-U3', name: 'Child & Adolescent Mental Health Advanced' }, { unitId: 'HDP-S2-U4', name: 'Geriatric Mental Health Advanced' }, { unitId: 'HDP-S2-U5', name: 'Clinical Practicum I' } ],
        3: [ { unitId: 'HDP-S3-U1', name: 'Advanced Psychiatric Care' }, { unitId: 'HDP-S3-U2', name: 'Mental Health Policy' }, { unitId: 'HDP-S3-U3', name: 'Quality Assurance in Mental Health Nursing' }, { unitId: 'HDP-S3-U4', name: 'Final Practicum' }, { unitId: 'HDP-S3-U5', name: 'Final Assessment' } ],
        4: [ { unitId: 'HDP-S4-U1', name: 'Advanced Psychiatric Care' }, { unitId: 'HDP-S4-U2', name: 'Psychiatric Research' }, { unitId: 'HDP-S4-U3', name: 'Final Psychiatry Practicum' }, { unitId: 'HDP-S4-U4', name: 'Comprehensive Psychiatric Review' }, { unitId: 'HDP-S4-U5', name: 'Final Psychiatry Assessment' } ],
      },
      'DOR': {
        1: [ { unitId: 'DOR-S1-U1', name: 'Introduction to ENT Nursing' }, { unitId: 'DOR-S1-U2', name: 'ENT Anatomy & Physiology' }, { unitId: 'DOR-S1-U3', name: 'ENT Assessment' }, { unitId: 'DOR-S1-U4', name: 'ENT Instruments' }, { unitId: 'DOR-S1-U5', name: 'Patient Positioning in ENT' } ],
        2: [ { unitId: 'DOR-S2-U1', name: 'Ear Disorders' }, { unitId: 'DOR-S2-U2', name: 'Nasal Disorders' }, { unitId: 'DOR-S2-U3', name: 'Throat Disorders' }, { unitId: 'DOR-S2-U4', name: 'ENT Medications' }, { unitId: 'DOR-S2-U5', name: 'Clinical Practicum I' } ],
        3: [ { unitId: 'DOR-S3-U1', name: 'ENT Surgical Assistance' }, { unitId: 'DOR-S3-U2', name: 'Hearing Tests' }, { unitId: 'DOR-S3-U3', name: 'Balance Disorders' }, { unitId: 'DOR-S3-U4', name: 'Speech & Language Disorders' }, { unitId: 'DOR-S3-U5', name: 'Clinical Practicum II' } ],
        4: [ { unitId: 'DOR-S4-U1', name: 'Advanced ENT Nursing' }, { unitId: 'DOR-S4-U2', name: 'ENT Emergencies' }, { unitId: 'DOR-S4-U3', name: 'ENT Equipment Maintenance' }, { unitId: 'DOR-S4-U4', name: 'Final Practicum' }, { unitId: 'DOR-S4-U5', name: 'Final Assessment' } ],
      },
      'HCO': {
        1: [ { unitId: 'HCO-S1-U1', name: 'Advanced Clinical Ophthalmology' }, { unitId: 'HCO-S1-U2', name: 'Advanced Cataract Surgery' }, { unitId: 'HCO-S1-U3', name: 'Advanced Glaucoma' }, { unitId: 'HCO-S1-U4', name: 'Advanced Retinal Diseases' }, { unitId: 'HCO-S1-U5', name: 'Clinical Practicum I' } ],
        2: [ { unitId: 'HCO-S2-U1', name: 'Advanced Ophthalmic Surgery' }, { unitId: 'HCO-S2-U2', name: 'Ophthalmology Research' }, { unitId: 'HCO-S2-U3', name: 'Final Ophthalmology Practicum' }, { unitId: 'HCO-S2-U4', name: 'Comprehensive Ophthalmology Review' }, { unitId: 'HCO-S2-U5', name: 'Final Ophthalmology Assessment' } ],
      },
      'DLM': {
        1: [ { unitId: 'DLM-S1-U1', name: 'Introduction to Health Leadership' }, { unitId: 'DLM-S1-U2', name: 'Health Systems Management' }, { unitId: 'DLM-S1-U3', name: 'Health Policy' }, { unitId: 'DLM-S1-U4', name: 'Health Economics' }, { unitId: 'DLM-S1-U5', name: 'Health Law' } ],
        2: [ { unitId: 'DLM-S2-U1', name: 'Health Program Management' }, { unitId: 'DLM-S2-U2', name: 'Quality Improvement' }, { unitId: 'DLM-S2-U3', name: 'Performance Management' }, { unitId: 'DLM-S2-U4', name: 'Final Practicum' }, { unitId: 'DLM-S2-U5', name: 'Final Assessment' } ],
      },
      'HPE': {
        1: [ { unitId: 'HPE-S1-U1', name: 'Advanced Health Promotion' }, { unitId: 'HPE-S1-U2', name: 'Health Education Methods' }, { unitId: 'HPE-S1-U3', name: 'Community Mobilization' }, { unitId: 'HPE-S1-U4', name: 'Health Policy Advocacy' }, { unitId: 'HPE-S1-U5', name: 'Program Evaluation' } ],
        2: [ { unitId: 'HPE-S2-U1', name: 'Health Communication' }, { unitId: 'HPE-S2-U2', name: 'Social Marketing in Health' }, { unitId: 'HPE-S2-U3', name: 'Program Sustainability' }, { unitId: 'HPE-S2-U4', name: 'Final Practicum' }, { unitId: 'HPE-S2-U5', name: 'Final Assessment' } ],
      },
      'CLT': {
        1: [ { unitId: 'CLT-S1-U1', name: 'Basic Laboratory Techniques' }, { unitId: 'CLT-S1-U2', name: 'Laboratory Safety' }, { unitId: 'CLT-S1-U3', name: 'Specimen Collection & Handling' }, { unitId: 'CLT-S1-U4', name: 'Basic Microscopy' }, { unitId: 'CLT-S1-U5', name: 'Medical Terminology' } ],
        2: [ { unitId: 'CLT-S2-U1', name: 'Clinical Chemistry I' }, { unitId: 'CLT-S2-U2', name: 'Haematology I' }, { unitId: 'CLT-S2-U3', name: 'Medical Microbiology I' }, { unitId: 'CLT-S2-U4', name: 'Urinalysis' }, { unitId: 'CLT-S2-U5', name: 'Stool Examination' } ],
        3: [ { unitId: 'CLT-S3-U1', name: 'Clinical Chemistry II' }, { unitId: 'CLT-S3-U2', name: 'Haematology II' }, { unitId: 'CLT-S3-U3', name: 'Medical Microbiology II' }, { unitId: 'CLT-S3-U4', name: 'Parasitology I' }, { unitId: 'CLT-S3-U5', name: 'Serology I' } ],
        4: [ { unitId: 'CLT-S4-U1', name: 'Blood Transfusion Basics' }, { unitId: 'CLT-S4-U2', name: 'Quality Control' }, { unitId: 'CLT-S4-U3', name: 'Laboratory Management' }, { unitId: 'CLT-S4-U4', name: 'Clinical Practicum' }, { unitId: 'CLT-S4-U5', name: 'Final Laboratory Assessment' } ],
      },
      'CTA': {
        1: [ { unitId: 'CTA-S1-U1', name: 'Introduction to Theatre Techniques' }, { unitId: 'CTA-S1-U2', name: 'Sterilization & Disinfection' }, { unitId: 'CTA-S1-U3', name: 'Surgical Instruments' }, { unitId: 'CTA-S1-U4', name: 'Patient Positioning' }, { unitId: 'CTA-S1-U5', name: 'Operating Theatre Etiquette' } ],
        2: [ { unitId: 'CTA-S2-U1', name: 'Surgical Draping' }, { unitId: 'CTA-S2-U2', name: 'Instrument Processing' }, { unitId: 'CTA-S2-U3', name: 'Anaesthesia Basics' }, { unitId: 'CTA-S2-U4', name: 'Patient Monitoring' }, { unitId: 'CTA-S2-U5', name: 'Emergency Response' } ],
        3: [ { unitId: 'CTA-S3-U1', name: 'Surgical Procedures I' }, { unitId: 'CTA-S3-U2', name: 'Wound Care' }, { unitId: 'CTA-S3-U3', name: 'Infection Control' }, { unitId: 'CTA-S3-U4', name: 'Equipment Maintenance' }, { unitId: 'CTA-S3-U5', name: 'Clinical Practicum I' } ],
        4: [ { unitId: 'CTA-S4-U1', name: 'Surgical Procedures II' }, { unitId: 'CTA-S4-U2', name: 'Trauma Care' }, { unitId: 'CTA-S4-U3', name: 'Theatre Management' }, { unitId: 'CTA-S4-U4', name: 'Final Practicum' }, { unitId: 'CTA-S4-U5', name: 'Final Assessment' } ],
      },
      'CEC': {
        1: [ { unitId: 'CEC-S1-U1', name: 'Introduction to Emergency Care' }, { unitId: 'CEC-S1-U2', name: 'Basic Life Support' }, { unitId: 'CEC-S1-U3', name: 'Trauma Assessment' }, { unitId: 'CEC-S1-U4', name: 'Airway Management' }, { unitId: 'CEC-S1-U5', name: 'CPR & Resuscitation' } ],
        2: [ { unitId: 'CEC-S2-U1', name: 'Trauma Management' }, { unitId: 'CEC-S2-U2', name: 'Medical Emergencies' }, { unitId: 'CEC-S2-U3', name: 'Paediatric Emergencies' }, { unitId: 'CEC-S2-U4', name: 'Obstetric Emergencies' }, { unitId: 'CEC-S2-U5', name: 'Ambulance Operations' } ],
        3: [ { unitId: 'CEC-S3-U1', name: 'Disaster Management' }, { unitId: 'CEC-S3-U2', name: 'Mass Casualty Incidents' }, { unitId: 'CEC-S3-U3', name: 'Pre-hospital Care' }, { unitId: 'CEC-S3-U4', name: 'Clinical Practicum I' }, { unitId: 'CEC-S3-U5', name: 'Emergency Department Rotation' } ],
        4: [ { unitId: 'CEC-S4-U1', name: 'Advanced Life Support' }, { unitId: 'CEC-S4-U2', name: 'Critical Care Transport' }, { unitId: 'CEC-S4-U3', name: 'Disaster Response' }, { unitId: 'CEC-S4-U4', name: 'Final Practicum' }, { unitId: 'CEC-S4-U5', name: 'Final Assessment' } ],
      },
      'CEH': {
        1: [ { unitId: 'CEH-S1-U1', name: 'Introduction to Environmental Health' }, { unitId: 'CEH-S1-U2', name: 'Water Sanitation' }, { unitId: 'CEH-S1-U3', name: 'Food Safety' }, { unitId: 'CEH-S1-U4', name: 'Housing & Health' }, { unitId: 'CEH-S1-U5', name: 'Community Health Basics' } ],
        2: [ { unitId: 'CEH-S2-U1', name: 'Vector Control' }, { unitId: 'CEH-S2-U2', name: 'Waste Management' }, { unitId: 'CEH-S2-U3', name: 'Air Pollution' }, { unitId: 'CEH-S2-U4', name: 'Water Quality Testing' }, { unitId: 'CEH-S2-U5', name: 'Food Inspection' } ],
        3: [ { unitId: 'CEH-S3-U1', name: 'Environmental Health Inspection' }, { unitId: 'CEH-S3-U2', name: 'Communicable Disease Control' }, { unitId: 'CEH-S3-U3', name: 'Non-communicable Diseases' }, { unitId: 'CEH-S3-U4', name: 'Health Promotion' }, { unitId: 'CEH-S3-U5', name: 'Field Practicum I' } ],
        4: [ { unitId: 'CEH-S4-U1', name: 'Occupational Health' }, { unitId: 'CEH-S4-U2', name: 'Climate Change & Health' }, { unitId: 'CEH-S4-U3', name: 'Environmental Health Policy' }, { unitId: 'CEH-S4-U4', name: 'Final Practicum' }, { unitId: 'CEH-S4-U5', name: 'Final Assessment' } ],
      },
      'CMR': {
        1: [ { unitId: 'CMR-S1-U1', name: 'Introduction to Medical Records' }, { unitId: 'CMR-S1-U2', name: 'Health Information Systems' }, { unitId: 'CMR-S1-U3', name: 'Medical Terminology' }, { unitId: 'CMR-S1-U4', name: 'Patient Registration' }, { unitId: 'CMR-S1-U5', name: 'Record Keeping Basics' } ],
        2: [ { unitId: 'CMR-S2-U1', name: 'Medical Coding' }, { unitId: 'CMR-S2-U2', name: 'Health Information Management' }, { unitId: 'CMR-S2-U3', name: 'Records Retrieval' }, { unitId: 'CMR-S2-U4', name: 'Data Quality' }, { unitId: 'CMR-S2-U5', name: 'Electronic Health Records' } ],
        3: [ { unitId: 'CMR-S3-U1', name: 'Health Statistics' }, { unitId: 'CMR-S3-U2', name: 'Medical Coding II' }, { unitId: 'CMR-S3-U3', name: 'Data Analysis' }, { unitId: 'CMR-S3-U4', name: 'Health Information Policy' }, { unitId: 'CMR-S3-U5', name: 'Clinical Practicum I' } ],
        4: [ { unitId: 'CMR-S4-U1', name: 'Advanced Health Information' }, { unitId: 'CMR-S4-U2', name: 'Records Management' }, { unitId: 'CMR-S4-U3', name: 'Health Information Systems Implementation' }, { unitId: 'CMR-S4-U4', name: 'Final Practicum' }, { unitId: 'CMR-S4-U5', name: 'Final Assessment' } ],
      },
      'CN': {
        1: [ { unitId: 'CN-S1-U1', name: 'Fundamentals of Nursing I' }, { unitId: 'CN-S1-U2', name: 'Basic Anatomy & Physiology' }, { unitId: 'CN-S1-U3', name: 'Basic Microbiology' }, { unitId: 'CN-S1-U4', name: 'English for Nurses' }, { unitId: 'CN-S1-U5', name: 'Professional Ethics I' } ],
        2: [ { unitId: 'CN-S2-U1', name: 'Fundamentals of Nursing II' }, { unitId: 'CN-S2-U2', name: 'Anatomy & Physiology II' }, { unitId: 'CN-S2-U3', name: 'Microbiology II' }, { unitId: 'CN-S2-U4', name: 'Medical Surgical Nursing I' }, { unitId: 'CN-S2-U5', name: 'Professional Ethics II' } ],
        3: [ { unitId: 'CN-S3-U1', name: 'Medical Surgical Nursing II' }, { unitId: 'CN-S3-U2', name: 'Maternal Health Nursing' }, { unitId: 'CN-S3-U3', name: 'Child Health Nursing' }, { unitId: 'CN-S3-U4', name: 'Mental Health Nursing' }, { unitId: 'CN-S3-U5', name: 'Clinical Practicum I' } ],
        4: [ { unitId: 'CN-S4-U1', name: 'Community Health Nursing I' }, { unitId: 'CN-S4-U2', name: 'Emergency Nursing' }, { unitId: 'CN-S4-U3', name: 'Geriatric Nursing' }, { unitId: 'CN-S4-U4', name: 'Nursing Leadership' }, { unitId: 'CN-S4-U5', name: 'Clinical Practicum II' } ],
      },
      'CM': {
        1: [ { unitId: 'CM-S1-U1', name: 'Introduction to Midwifery' }, { unitId: 'CM-S1-U2', name: 'Reproductive Anatomy & Physiology' }, { unitId: 'CM-S1-U3', name: 'Embryology' }, { unitId: 'CM-S1-U4', name: 'Basic Nursing Skills' }, { unitId: 'CM-S1-U5', name: 'Professional Ethics' } ],
        2: [ { unitId: 'CM-S2-U1', name: 'Antenatal Care I' }, { unitId: 'CM-S2-U2', name: 'Intrapartum Care I' }, { unitId: 'CM-S2-U3', name: 'Postnatal Care I' }, { unitId: 'CM-S2-U4', name: 'Newborn Care I' }, { unitId: 'CM-S2-U5', name: 'Family Planning Basics' } ],
        3: [ { unitId: 'CM-S3-U1', name: 'High-Risk Pregnancy' }, { unitId: 'CM-S3-U2', name: 'Intrapartum Care II' }, { unitId: 'CM-S3-U3', name: 'Postnatal Care II' }, { unitId: 'CM-S3-U4', name: 'Newborn Care II' }, { unitId: 'CM-S3-U5', name: 'Clinical Practicum I' } ],
        4: [ { unitId: 'CM-S4-U1', name: 'Family Planning' }, { unitId: 'CM-S4-U2', name: 'Sexual & Reproductive Health' }, { unitId: 'CM-S4-U3', name: 'Midwifery Emergencies' }, { unitId: 'CM-S4-U4', name: 'Community Midwifery' }, { unitId: 'CM-S4-U5', name: 'Clinical Practicum II' } ],
      },
      'CMHN': {
        1: [ { unitId: 'CMHN-S1-U1', name: 'Introduction to Mental Health Nursing' }, { unitId: 'CMHN-S1-U2', name: 'Psychiatric Nursing Basics' }, { unitId: 'CMHN-S1-U3', name: 'Mental Health Assessment' }, { unitId: 'CMHN-S1-U4', name: 'Therapeutic Communication' }, { unitId: 'CMHN-S1-U5', name: 'Psychiatric Disorders I' } ],
        2: [ { unitId: 'CMHN-S2-U1', name: 'Psychiatric Disorders II' }, { unitId: 'CMHN-S2-U2', name: 'Substance Abuse Nursing' }, { unitId: 'CMHN-S2-U3', name: 'Child & Adolescent Mental Health' }, { unitId: 'CMHN-S2-U4', name: 'Geriatric Mental Health' }, { unitId: 'CMHN-S2-U5', name: 'Crisis Intervention' } ],
        3: [ { unitId: 'CMHN-S3-U1', name: 'Community Mental Health Nursing' }, { unitId: 'CMHN-S3-U2', name: 'Psychopharmacology' }, { unitId: 'CMHN-S3-U3', name: 'Psychotherapy Basics' }, { unitId: 'CMHN-S3-U4', name: 'Community Outreach' }, { unitId: 'CMHN-S3-U5', name: 'Clinical Practicum I' } ],
        4: [ { unitId: 'CMHN-S4-U1', name: 'Advanced Psychiatric Nursing' }, { unitId: 'CMHN-S4-U2', name: 'Rehabilitation Nursing' }, { unitId: 'CMHN-S4-U3', name: 'Forensic Psychiatry' }, { unitId: 'CMHN-S4-U4', name: 'Final Practicum' }, { unitId: 'CMHN-S4-U5', name: 'Final Assessment' } ],
      },
    };;

    // Read the committed outline file as the source of truth for seeding.
    // Unit IDs are normalized to the course heading's code because the source file
    // contains a few legacy prefixes that would otherwise collide across courses.
    const loadCourseOutlinesFromFile = () => {
      try {
        const fs = require('fs');
        const outlinePath = path.join(__dirname, 'course_outlines.txt');
        const text = fs.readFileSync(outlinePath, 'utf8');
        const outlines = {};
        let currentCourse = null;
        let currentSemester = null;

        for (const line of text.split(/\r?\n/)) {
          const courseMatch = line.match(/^===\s*([A-Z0-9]+)\s+—\s+(.+?)\s+\((\d+)\s+semesters?\)\s*===/);
          if (courseMatch) {
            currentCourse = {
              code: courseMatch[1],
              title: courseMatch[2].trim(),
              semesterCount: Number(courseMatch[3]),
            };
            outlines[currentCourse.code] = {};
            currentSemester = null;
            continue;
          }

          const semesterMatch = line.match(/^\s*Semester\s+(\d+):\s*\d+\s+units?/);
          if (semesterMatch && currentCourse) {
            currentSemester = Number(semesterMatch[1]);
            outlines[currentCourse.code][currentSemester] = [];
            continue;
          }

          const unitMatch = line.match(/^\s*•\s*[A-Z0-9]+-S(\d+)-U(\d+)\s+—\s+(.+?)\s*$/);
          if (unitMatch && currentCourse && currentSemester) {
            const semesterNumber = Number(unitMatch[1]);
            const unitNumber = Number(unitMatch[2]);
            if (semesterNumber !== currentSemester) continue;
            outlines[currentCourse.code][currentSemester].push({
              unitId: `${currentCourse.code}-S${currentSemester}-U${unitNumber}`,
              name: unitMatch[3].trim(),
            });
          }
        }

        if (Object.keys(outlines).length === 0) {
          throw new Error('course_outlines.txt contained no recognized course outlines');
        }
        return outlines;
      } catch (error) {
        console.error('[SEED-UHPAB] Could not load course_outlines.txt; using embedded fallback outlines:', error.message);
        return COURSE_UNITS;
      }
    };

    const SEED_COURSE_UNITS = loadCourseOutlinesFromFile();

    // Generate semester names
    const generateSemesters = (count) => {
      const semesters = [];
      for (let i = 1; i <= count; i++) {
        semesters.push({
          id: `semester-${i}`,
          name: `Semester ${i}`,
        });
      }
      return semesters;
    };

    // Use only explicitly configured course outlines. Never invent generic curriculum units.
    const generateUnits = (semesterNum, courseCode) => {
      const semesterUnits = SEED_COURSE_UNITS[courseCode]?.[semesterNum];
      if (!Array.isArray(semesterUnits) || semesterUnits.length === 0) return [];
      return semesterUnits.map((unit, index) => ({
        id: unit.unitId || `${courseCode}-S${semesterNum}-U${index + 1}`,
        unitId: unit.unitId || `${courseCode}-S${semesterNum}-U${index + 1}`,
        name: unit.name,
      }));
    };

    const SAMPLE_DOCUMENT_URL = 'https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf';
    const SAMPLE_DOCUMENTS_PER_UNIT = 5;

    let coursesCreated = 0;
    let coursesSkipped = 0;
    let semestersCreated = 0;
    let semestersSkipped = 0;
    let unitsCreated = 0;
    let unitsSkipped = 0;
    let documentsCreated = 0;
    let documentsSkipped = 0;
    const errors = [];

    for (const course of UHPAB_COURSES) {
      try {
        // Check if course already exists
        const existingCourses = await adminDb.collection('RESOURCES_STUDYPEDIA')
          .where('courseId', '==', course.code)
          .limit(1)
          .get();

        let courseRef;
        if (!existingCourses.empty) {
          courseRef = existingCourses.docs[0].ref;
          coursesSkipped++;
          await courseRef.set({
            name: course.name,
            courseId: course.code,
            description: `${course.name} - UHPAB programme`,
            semesters: course.semesters,
            updatedAt: new Date(),
          }, { merge: true });
        } else {
          courseRef = await adminDb.collection('RESOURCES_STUDYPEDIA').add({
            name: course.name,
            courseId: course.code,
            description: `${course.name} - UHPAB programme`,
            semesters: course.semesters,
            createdAt: new Date(),
            updatedAt: new Date(),
          });
          coursesCreated++;
        }

        const configuredSemesters = SEED_COURSE_UNITS[course.code] || {};
        const semesters = generateSemesters(course.semesters);

        // Create semesters under course
        for (const sem of semesters) {
          const semRef = courseRef.collection('semesters').doc(sem.id);
          const existingSem = await semRef.get();

          if (!existingSem.exists) {
            await semRef.set({
              name: sem.name,
              semesterId: sem.id,
              courseId: course.code,
              semesterNumber: parseInt(sem.id.split('-')[1]),
              createdAt: new Date(),
              updatedAt: new Date(),
            });
            semestersCreated++;
          } else {
            semestersSkipped++;
          }

          // Create or reconcile course units from the supplied outline. Missing outlines are reported, not fabricated.
          const semesterNumber = parseInt(sem.id.split('-')[1], 10);
          const units = generateUnits(semesterNumber, course.code);
          if (units.length === 0) {
            if (configuredSemesters[semesterNumber] === undefined) {
              errors.push({ course: course.code, semester: semesterNumber, error: 'No supplied course outline for this semester; skipped unit/document creation.' });
            }
            continue;
          }

          for (const unit of units) {
            const unitRef = semRef.collection('courseunits').doc(unit.unitId);
            const existingUnit = await unitRef.get();
            await unitRef.set({
              name: unit.name,
              unitId: unit.unitId,
              courseId: course.code,
              semesterId: sem.id,
              ...(existingUnit.exists ? {} : { createdAt: new Date() }),
              updatedAt: new Date(),
            }, { merge: true });
            if (existingUnit.exists) unitsSkipped++;
            else unitsCreated++;

            // Deterministic sample IDs make reruns idempotent and do not overwrite user-uploaded records.
            for (let sampleIndex = 1; sampleIndex <= SAMPLE_DOCUMENTS_PER_UNIT; sampleIndex++) {
              const docId = `sample-${unit.unitId.toLowerCase()}-${sampleIndex}`;
              const docRef = unitRef.collection('documents').doc(docId);
              const existingDoc = await docRef.get();
              const documentData = {
                title: `Sample Document ${sampleIndex} - ${unit.name}`,
                filePath: SAMPLE_DOCUMENT_URL,
                fileUrl: SAMPLE_DOCUMENT_URL,
                fileType: 'pdf',
                documentFile: null,
                thumbnailUrl: '',
                description: `MediDocs sample record for ${course.name}, ${sem.name}, ${unit.name}. This is a generic test PDF placeholder, not actual course study material.`,
                time: 'normal',
                status: 'free',
                courseId: course.code,
                semesterId: sem.id,
                unitId: unit.unitId,
                isSample: true,
                ...(existingDoc.exists ? {} : { createdAt: new Date() }),
                updatedAt: new Date(),
              };
              await docRef.set(documentData, { merge: true });
              if (existingDoc.exists) documentsSkipped++;
              else documentsCreated++;
            }
          }
        }
      } catch (err) {
        errors.push({ course: course.name, error: err?.message || String(err) });
      }
    }

    res.json({
      success: errors.length === 0,
      coursesCreated,
      coursesSkipped,
      semestersCreated,
      semestersSkipped,
      unitsCreated,
      unitsSkipped,
      documentsCreated,
      documentsSkipped,
      totalCourses: UHPAB_COURSES.length,
      configuredCourseOutlines: Object.keys(SEED_COURSE_UNITS).length,
      sampleDocumentsPerUnit: SAMPLE_DOCUMENTS_PER_UNIT,
      excludedCourses: ['CPH'],
      missingOutlineCount: errors.filter(error => String(error.error || '').includes('No supplied course outline')).length,
      errors: errors.slice(0, 20),
    });
  } catch (error) {
    console.error('[SEED-UHPAB] Error:', error);
    res.status(500).json({ success: false, error: error?.message || String(error) });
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

app.get('*', generalLimiter, (req, res) => {
  res.sendFile(path.join(__dirname, 'build', 'index.html'));
});

const port = process.env.PORT || 4000;
app.listen(port, () => console.log(`Server running on port ${port}`));
