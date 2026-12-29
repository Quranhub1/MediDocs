const INTERNAL_STORAGE_FIELDS = new Set([
  'storageprovider', 'storageobjectid', 'storageobjectkey', 'storagebucket', 'storagekey',
  'storagebucketid', 'bucketid', 'bucketname', 'accountid', 'storageaccountid',
  'fileid', 'sha1', 'isprivate', 'encryption', 'legalhold'
]);

const SOURCE_LINK_FIELDS = new Set([
  'fileurl', 'downloadurl', 'downloadlink', 'documenturl', 'documentlink',
  'sourceurl', 'storageurl', 'icedriveurl', 'cloudinaryurl', 'url', 'link'
]);

const isAbsoluteHttpUrl = (value) => {
  if (typeof value !== 'string' || !value.trim()) return false;
  try {
    const parsed = new URL(value.trim());
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
};

const isMediDocsStorageReference = (value) => (
  typeof value === 'string' &&
  /^medidocs-storage:\/\/[^?#]+$/i.test(value.trim())
);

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
  const requiresAuthenticatedContent = sourceValues.some((value) => (
    isAbsoluteHttpUrl(value) || isMediDocsStorageReference(value)
  ));
  const safeData = Object.create(null);

  for (const [key, value] of Object.entries(data)) {
    const normalizedKey = key.toLowerCase().replace(/[_-]/g, '');
    if (INTERNAL_STORAGE_FIELDS.has(normalizedKey)) continue;
    if (SOURCE_LINK_FIELDS.has(normalizedKey) || normalizedKey === 'file' ||
        ['requiresauthenticatedcontent', 'requiresfirebasestorageauth', 'legacystoragebucket', 'legacystoragepath'].includes(normalizedKey)) {
      // A MediDocs URI is an opaque object identifier, not a public provider URL.
      // Preserve only the canonical file fields needed by the client to enable
      // the authenticated content proxy; never expose external share URLs.
      if ((normalizedKey === 'fileurl' || normalizedKey === 'filepath') &&
          isMediDocsStorageReference(value)) {
        safeData[key] = value.trim();
      }
      continue;
    }
    if (normalizedKey === 'filepath' && isAbsoluteHttpUrl(value)) continue;
    safeData[key] = value;
  }

  return {
    id: item.id,
    ...safeData,
    fullPath: item.path,
    ...(requiresAuthenticatedContent ? { requiresAuthenticatedContent: true } : {})
  };
};

module.exports = { sanitizeResourceDocument };
