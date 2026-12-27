// Work out which viewer a file needs: 'pdf', 'office', 'image' or ''.

const EXTENSION_BY_MIME = {
  'application/pdf': 'pdf',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-powerpoint': 'ppt',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp'
};

export const getExtension = (name) =>
  String(name || '').match(/\.(pdf|docx?|pptx?|xlsx?|jpe?g|png|gif|webp)$/i)?.[1]?.toLowerCase() || '';

export const getMimeExtension = (mime) =>
  EXTENSION_BY_MIME[String(mime || '').split(';')[0].trim().toLowerCase()] || '';

export const getViewerKind = (extension) => {
  if (extension === 'pdf') return 'pdf';
  if (/^(docx?|pptx?|xlsx?)$/.test(extension)) return 'office';
  if (/^(jpe?g|png|gif|webp)$/.test(extension)) return 'image';
  return '';
};

// File names inside a ZIP are stored uncompressed, which tells Word, Excel
// and PowerPoint files apart.
const sniffZip = (bytes) => {
  const text = new TextDecoder('latin1').decode(bytes);
  if (text.includes('word/')) return 'docx';
  if (text.includes('xl/')) return 'xlsx';
  if (text.includes('ppt/')) return 'pptx';
  return '';
};

// Identify a file from its contents, falling back to the name-based hint.
export const sniffExtension = (buffer, hint) => {
  const head = new Uint8Array(buffer.slice(0, 8));
  const start = String.fromCharCode(...head);
  if (start.startsWith('%PDF')) return 'pdf';
  if (start.startsWith('\x89PNG')) return 'png';
  if (start.startsWith('\xFF\xD8\xFF')) return 'jpg';
  if (start.startsWith('GIF8')) return 'gif';
  if (start.startsWith('PK')) return sniffZip(new Uint8Array(buffer)) || hint;
  // Old binary Office files share one signature.
  if (start.startsWith('\xD0\xCF\x11\xE0')) {
    return getViewerKind(hint) === 'office' ? hint : 'doc';
  }
  return hint;
};
