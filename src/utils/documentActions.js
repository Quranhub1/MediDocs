// Shared helpers for "Read Online" and "Download" actions on documents.
import { getBlob, getStorage, ref } from 'firebase/storage';
import { auth, storage } from '../firebase';

export const getDocumentUrl = (doc) => {
  if (!doc || typeof doc !== 'object') return null;

  // Resource records have accumulated several URL field names over time.
  // Normalize them here so every card and carousel uses the same source URL.
  const nestedFile = doc.file && typeof doc.file === 'object' ? doc.file : {};
  const candidates = [
    doc.fileUrl, doc.fileURL, doc.file_url,
    doc.downloadUrl, doc.downloadURL, doc.download_url, doc.downloadLink, doc.download_link,
    doc.documentUrl, doc.documentURL, doc.document_url, doc.documentLink, doc.document_link,
    doc.sourceUrl, doc.sourceURL, doc.source_url,
    doc.storageUrl, doc.storageURL, doc.storage_url, doc.icedriveUrl, doc.cloudinaryUrl,
    doc.url, doc.link,
    nestedFile.url, nestedFile.downloadUrl, nestedFile.fileUrl,
    typeof doc.file === 'string' ? doc.file : null,
    doc.filePath, doc.filepath, doc.file_path
  ];

  // Test each candidate independently. Older records can contain a stale or
  // non-web value in one field while a later URL field is still usable.
  for (const candidate of candidates) {
    if (typeof candidate !== 'string' || !candidate.trim()) continue;
    const url = candidate.trim();
    // MediDocs storage references are identifiers, not public URLs. Keep
    // them intact so the authenticated D1-backed content proxy can resolve them.
    if (url.startsWith('medidocs-storage://') && url.length > 'medidocs-storage://'.length) {
      return url;
    }
    try {
      const parsed = new URL(url, window.location.origin);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
      // Relative same-origin paths are valid; reject other schemes.
      return parsed.origin === window.location.origin && url.startsWith('/')
        ? parsed.href
        : url;
    } catch {
      // Try the next legacy field instead of failing the whole document.
    }
  }

  // D1-backed resource projections intentionally omit raw provider share URLs.
  // Their authenticated content route resolves the canonical Firestore/D1 path
  // server-side, so a private-resource marker is sufficient to enable actions.
  const hasPrivateStorageMetadata = Boolean(
    doc.requiresAuthenticatedContent === true ||
    doc.storageKey || doc.storage_key || doc.objectKey || doc.object_key ||
    doc.storageObjectKey || doc.storage_object_key ||
    doc.storageProvider || doc.storage_provider ||
    doc.storageBucket || doc.storage_bucket
  );
  if (hasPrivateStorageMetadata) {
    const fullPath = typeof doc.fullPath === 'string' ? doc.fullPath.trim() : '';
    const path = fullPath || getDocumentFullPath(doc);
    if (path) return 'medidocs-storage://document';
  }

  return null;
};

export const isValidDocumentUrl = (doc) => Boolean(getDocumentUrl(doc));

// Escape HTML special characters for existing document rendering helpers.
export const escapeHtml = (text) => {
  if (typeof text !== 'string') return '';
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
};

export const getDocumentHostName = (value) => {
  const url = typeof value === 'string' ? value : getDocumentUrl(value);
  if (!url) return '';
  try {
    return new URL(url, window.location.origin).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return '';
  }
};

export const isCloudDocumentUrl = (value) => {
  if (typeof value === 'string' && value.trim().startsWith('medidocs-storage://')) return true;
  const host = getDocumentHostName(value);
  return Boolean(
    host === 'icedrive.net' ||
    host === 'icedrive.io' ||
    host === 'mega.nz' ||
    host === 'mega.io' ||
    host === 'mega.co.nz' ||
    host === 'drive.google.com' ||
    host === 'docs.google.com' ||
    host === 'drive.usercontent.google.com' ||
    host === 'docs.googleusercontent.com' ||
    host === '1drv.ms' ||
    host === 'onedrive.live.com' ||
    host.endsWith('.sharepoint.com') ||
    host === 'dropbox.com' ||
    host === 'dl.dropboxusercontent.com' ||
    host === 'app.box.com' ||
    host === 'pcloud.com'
  );
};

export const getDocumentFileName = (doc) => {
  const preferred = [doc?.fileName, doc?.filename, doc?.name, doc?.title]
    .find((value) => typeof value === 'string' && value.trim());

  const url = getDocumentUrl(doc);
  if (url) {
    try {
      const parsed = new URL(url, window.location.origin);
      const pathPart = parsed.pathname || '';
      const decoded = decodeURIComponent(pathPart.substring(pathPart.lastIndexOf('/') + 1));
      const looksLikeRealFileName = decoded && /\.[A-Za-z0-9]{1,10}$/.test(decoded);
      if (looksLikeRealFileName) return decoded;
    } catch {
      // Fall through to the document metadata.
    }
  }

  return preferred || 'document';
};

export const getDocumentFullPath = (doc) => {
  if (!doc || typeof doc !== 'object') return '';
  const directPath = [doc.fullPath, doc.path, doc.documentPath]
    .find((value) => typeof value === 'string' && value.trim());
  if (directPath) {
    const trimmed = directPath.trim().replace(/^\/+/, '');
    const parts = trimmed.split('/');
    if (
      parts.length === 8 &&
      parts[0] === 'RESOURCES_STUDYPEDIA' &&
      parts[2] === 'semesters' &&
      parts[4] === 'courseunits' &&
      parts[6] === 'documents' &&
      parts.every((part) => part && part !== '.' && part !== '..')
    ) {
      return trimmed;
    }
  }
  const { courseId, semesterId, unitId, id } = doc;
  if ([courseId, semesterId, unitId, id].every((value) => typeof value === 'string' && value.trim() && !value.includes('/'))) {
    return `RESOURCES_STUDYPEDIA/${courseId.trim()}/semesters/${semesterId.trim()}/courseunits/${unitId.trim()}/documents/${id.trim()}`;
  }
  return '';
};

export const getDocumentContentUrl = (doc, options = {}) => {
  const url = getDocumentUrl(doc);
  const documentPath = getDocumentFullPath(doc);
  const requiresProxy = doc?.requiresAuthenticatedContent === true || isCloudDocumentUrl(url);
  if (!requiresProxy || !documentPath) return null;

  const params = new URLSearchParams();
  params.set('documentPath', documentPath);
  if (options.download) params.set('download', '1');

  return '/api/document/content?' + params.toString();
};

// Request that the running MediDocs app open the document in its own reader.
// Never navigate the browser to the source URL or create another window.
export const readOnline = (doc) => {
  const url = getDocumentUrl(doc);
  const requiresProxy = doc?.requiresAuthenticatedContent === true || isCloudDocumentUrl(url);
  const requiresFirebaseStorage = doc?.requiresFirebaseStorageAuth === true;
  console.info('[DocumentActions] readOnline', {
    id: doc?.id || null,
    title: doc?.title || null,
    authenticatedProxy: requiresProxy
  });
  if (!url && !requiresProxy && !requiresFirebaseStorage) {
    window.dispatchEvent(new CustomEvent('medidocs:document-action-error', {
      detail: { action: 'read', message: 'No read online link available for this document.' }
    }));
    return;
  }
  window.dispatchEvent(new CustomEvent('medidocs:read-document', {
    detail: { ...doc, ...(url ? { fileUrl: url } : {}) }
  }));
};

// Download through the MediDocs server for public cloud-drive shares.
// Direct file URLs use fetch with a same-window iframe fallback for CORS-restricted hosts.
export const downloadDocument = async (doc) => {
  const url = getDocumentUrl(doc);
  const requiresProxy = doc?.requiresAuthenticatedContent === true || isCloudDocumentUrl(url);
  const requiresFirebaseStorage = doc?.requiresFirebaseStorageAuth === true;
  console.info('[DocumentActions] download', {
    id: doc?.id || null,
    title: doc?.title || null,
    authenticatedProxy: requiresProxy
  });

  if (!url && !requiresProxy && !requiresFirebaseStorage) {
    window.dispatchEvent(new CustomEvent('medidocs:document-action-error', {
      detail: { action: 'download', message: 'No download link available for this document.' }
    }));
    return;
  }

  const normalizedDoc = { ...doc, fileUrl: url };
  const fileName = getDocumentFileName(normalizedDoc);
  const cloudDownloadUrl = getDocumentContentUrl(normalizedDoc, { download: true });

  if (requiresFirebaseStorage) {
    if (!storage || !auth?.currentUser || auth.currentUser.isAnonymous || !doc?.legacyStoragePath) {
      window.dispatchEvent(new CustomEvent('medidocs:document-action-error', {
        detail: { action: 'download', message: 'Sign in with a registered MediDocs account to download this document.' }
      }));
      return;
    }
    try {
      const firebaseStorage = doc.legacyStorageBucket
        ? getStorage(storage.app, `gs://${doc.legacyStorageBucket}`)
        : storage;
      const blob = await getBlob(ref(firebaseStorage, doc.legacyStoragePath));
      const blobUrl = window.URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = blobUrl;
      anchor.download = fileName;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => window.URL.revokeObjectURL(blobUrl), 1000);
    } catch (error) {
      window.dispatchEvent(new CustomEvent('medidocs:document-action-error', {
        detail: { action: 'download', message: error?.message || 'Unable to download this document.' }
      }));
    }
    return;
  }

  if (requiresProxy) {
    if (!cloudDownloadUrl || !auth?.currentUser || auth.currentUser.isAnonymous) {
      window.dispatchEvent(new CustomEvent('medidocs:document-action-error', {
        detail: { action: 'download', message: 'Sign in with a registered MediDocs account to download this document.' }
      }));
      return;
    }
    // Pre-open a tab during the click gesture. If Icedrive refuses to mint a
    // direct file URL, reuse this tab for its own share page instead of leaving
    // the user with a broken MediDocs 502 response.
    const icedriveFallbackTab = url && getDocumentHostName(url) === 'icedrive.net'
      ? window.open('about:blank', '_blank')
      : null;
    try {
      const token = await auth.currentUser.getIdToken();
      const response = await fetch(cloudDownloadUrl, {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => ({}));
        throw new Error(payload.error || `Download request failed: ${response.status}`);
      }
      const blob = await response.blob();
      const blobUrl = window.URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = blobUrl;
      anchor.download = fileName;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => window.URL.revokeObjectURL(blobUrl), 1000);
      if (icedriveFallbackTab && !icedriveFallbackTab.closed) icedriveFallbackTab.close();
      return;
    } catch (error) {
      console.error('[DocumentActions] authenticated cloud download failed:', error);
      if (icedriveFallbackTab && !icedriveFallbackTab.closed) {
        icedriveFallbackTab.location.replace(url);
        window.dispatchEvent(new CustomEvent('medidocs:document-action-error', {
          detail: {
            action: 'download',
            message: 'Icedrive did not provide a direct download URL. Its share page has been opened; use the Download button there.'
          }
        }));
      } else {
        window.dispatchEvent(new CustomEvent('medidocs:document-action-error', {
          detail: {
            action: 'download',
            message: getDocumentHostName(url) === 'icedrive.net'
              ? 'Allow pop-ups to open Icedrive and download this file.'
              : (error?.message || 'Unable to download this document.')
          }
        }));
      }
      return;
    }
  }

  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Download request failed: ${response.status}`);

    const blob = await response.blob();
    const blobUrl = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => window.URL.revokeObjectURL(blobUrl), 1000);
  } catch (error) {
    console.error('[DocumentActions] direct download fetch failed; using same-window fallback', {
      id: doc?.id || null,
      url,
      error: error?.message || String(error)
    });

    const downloadFrame = document.createElement('iframe');
    downloadFrame.setAttribute('aria-hidden', 'true');
    downloadFrame.tabIndex = -1;
    Object.assign(downloadFrame.style, {
      position: 'fixed',
      width: '1px',
      height: '1px',
      border: '0',
      opacity: '0',
      pointerEvents: 'none'
    });
    downloadFrame.src = url;
    document.body.appendChild(downloadFrame);
    window.setTimeout(() => downloadFrame.remove(), 60000);
  }
};
