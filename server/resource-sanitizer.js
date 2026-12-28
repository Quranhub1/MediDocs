const SOURCE_LINK_FIELDS = new Set([
  'fileurl', 'downloadurl', 'downloadlink', 'documenturl', 'documentlink',
  'sourceurl', 'storageurl', 'icedriveurl', 'cloudinaryurl', 'url', 'link'
]);

const parseFirebaseStorageUrl = (value) => {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const parsed = new URL(value.trim());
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

const isAbsoluteHttpUrl = (value) => {
  if (typeof value !== 'string' || !value.trim()) return false;
  try {
    const parsed = new URL(value.trim());
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
};

const collectSourceValues = (data) => {
  const values = [];
  for (const [key, value] of Object.entries(data || {})) {
    const normalizedKey = key.toLowerCase().replace(/[_-]/g, '');
    if (SOURCE_LINK_FIELDS.has(normalizedKey) || normalizedKey === 'filepath' || normalizedKey === 'file') {
      if (typeof value === 'string') values.push(value);
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        for (const nested of Object.values(value)) {
          if (typeof nested === 'string') values.push(nested);
        }
      }
    }
  }
  return values;
};

const sanitizeResourceDocument = (item) => {
  const data = item?.data && typeof item.data === 'object' ? item.data : {};
  const sourceValues = collectSourceValues(data);
  const firebaseStorageReference = sourceValues.map(parseFirebaseStorageUrl).find(Boolean) || null;
  const requiresAuthenticatedContent = sourceValues.some((value) => isAbsoluteHttpUrl(value) && !parseFirebaseStorageUrl(value));
  const safeData = Object.create(null);

  for (const [key, value] of Object.entries(data)) {
    const normalizedKey = key.toLowerCase().replace(/[_-]/g, '');
    if (SOURCE_LINK_FIELDS.has(normalizedKey) || normalizedKey === 'file' ||
        ['requiresauthenticatedcontent', 'requiresfirebasestorageauth', 'legacystoragebucket', 'legacystoragepath'].includes(normalizedKey)) continue;
    if (normalizedKey === 'filepath' && isAbsoluteHttpUrl(value)) continue;
    safeData[key] = value;
  }

  return {
    id: item.id,
    ...safeData,
    fullPath: item.path,
    ...(requiresAuthenticatedContent ? { requiresAuthenticatedContent: true } : {}),
    ...(!requiresAuthenticatedContent && firebaseStorageReference ? {
      requiresFirebaseStorageAuth: true,
      legacyStorageBucket: firebaseStorageReference.bucket,
      legacyStoragePath: firebaseStorageReference.objectPath
    } : {})
  };
};

module.exports = { sanitizeResourceDocument };
