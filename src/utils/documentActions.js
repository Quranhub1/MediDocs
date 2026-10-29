// Shared helpers for "Read Online" and "Download" actions on documents.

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
    doc.filePath, doc.filepath
  ];

  // Test each candidate independently. Older records can contain a stale or
  // non-web value in one field while a later URL field is still usable.
  for (const candidate of candidates) {
    if (typeof candidate !== 'string' || !candidate.trim()) continue;
    const url = candidate.trim();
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

export const getDocumentContentUrl = (doc, options = {}) => {
  const url = getDocumentUrl(doc);
  if (!url || !isCloudDocumentUrl(url)) return null;

  const params = new URLSearchParams();
  params.set('url', url);

  const fileName = getDocumentFileName(doc);
  if (fileName && fileName !== 'document') params.set('filename', fileName);
  if (options.download) params.set('download', '1');

  return '/api/document/content?' + params.toString();
};

// Request that the running MediDocs app open the document in its own reader.
// Never navigate the browser to the source URL or create another window.
export const readOnline = (doc) => {
  const url = getDocumentUrl(doc);
  console.info('[DocumentActions] readOnline', {
    id: doc?.id || null,
    title: doc?.title || null,
    url,
    provider: isCloudDocumentUrl(url) ? getDocumentHostName(url) : 'direct'
  });
  if (!url) {
    window.dispatchEvent(new CustomEvent('medidocs:document-action-error', {
      detail: { action: 'read', message: 'No read online link available for this document.' }
    }));
    return;
  }
  window.dispatchEvent(new CustomEvent('medidocs:read-document', { detail: { ...doc, fileUrl: url } }));
};

// Download through the MediDocs server for public cloud-drive shares.
// Direct file URLs use fetch with a same-window iframe fallback for CORS-restricted hosts.
export const downloadDocument = async (doc) => {
  const url = getDocumentUrl(doc);
  console.info('[DocumentActions] download', {
    id: doc?.id || null,
    title: doc?.title || null,
    url,
    provider: isCloudDocumentUrl(url) ? getDocumentHostName(url) : 'direct'
  });

  if (!url) {
    window.dispatchEvent(new CustomEvent('medidocs:document-action-error', {
      detail: { action: 'download', message: 'No download link available for this document.' }
    }));
    return;
  }

  const normalizedDoc = { ...doc, fileUrl: url };
  const fileName = getDocumentFileName(normalizedDoc);
  const cloudDownloadUrl = getDocumentContentUrl(normalizedDoc, { download: true });

  if (cloudDownloadUrl) {
    const link = document.createElement('a');
    link.href = cloudDownloadUrl;
    link.download = fileName;
    link.rel = 'noopener';
    document.body.appendChild(link);
    link.click();
    link.remove();
    return;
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
