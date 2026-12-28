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
  const requiresAuthenticatedContent = sourceValues.some((value) => isAbsoluteHttpUrl(value));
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
    ...(requiresAuthenticatedContent ? { requiresAuthenticatedContent: true } : {})
  };
};

module.exports = { sanitizeResourceDocument };
