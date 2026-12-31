const { sanitizeResourceDocument } = require('../resource-sanitizer');
const PAGE_SIZE = 1000;
const SCAN_LIMIT = 20000;
const CACHE_MS = 5 * 60 * 1000;
const asData = (item) => ({ id: item.id, ...(item.data || {}), fullPath: item.path });
const parseDate = (value) => {
  if (!value) return 0;
  if (typeof value === 'number') return value < 1e12 ? value * 1000 : value;
  if (typeof value === 'object') {
    const seconds = Number(value.seconds ?? value._seconds);
    if (Number.isFinite(seconds)) return seconds * 1000;
  }
  const parsed = new Date(value).getTime();
  return Number.isFinite(parsed) ? parsed : 0;
};
const sortResources = (items) => items.sort((a, b) => {
  const aLatest = String(a.time || '').toLowerCase() === 'latest';
  const bLatest = String(b.time || '').toLowerCase() === 'latest';
  if (aLatest !== bLatest) return aLatest ? -1 : 1;
  return parseDate(b.createdAt) - parseDate(a.createdAt);
});
module.exports = function registerD1ResourceReadRoutes(app, d1Client) {
  let indexCache = null, indexCachedAt = 0, indexPromise = null;
  const collectionCache = new Map();
  const collectionPromises = new Map();
  app.locals.invalidateD1ResourceIndex = () => { indexCache = null; indexCachedAt = 0; };
  const readGroup = async (collectionName) => {
    const documents = [];
    for (let offset = 0; offset < SCAN_LIMIT; offset += PAGE_SIZE) {
      const result = await d1Client.queryCollectionGroup(collectionName, [], PAGE_SIZE, offset);
      const page = Array.isArray(result.documents) ? result.documents : [];
      documents.push(...page);
      if (page.length < PAGE_SIZE) return { documents, capped: false };
    }
    return { documents, capped: true };
  };
  const buildIndex = async () => {
    const [coursesResult, semestersResult, unitsResult, docsResult] = await Promise.all([
      d1Client.listDocuments('RESOURCES_STUDYPEDIA', '', PAGE_SIZE),
      readGroup('semesters'), readGroup('courseunits'), readGroup('documents')
    ]);
    const courses = (coursesResult.documents || []).map(asData);
    const semesterRows = semestersResult.documents.map(asData);
    const unitRows = unitsResult.documents.map(asData);
    const courseByPath = new Map(courses.map((item) => [item.fullPath, item]));
    const semesterByPath = new Map(semesterRows.map((item) => [item.fullPath, item]));
    const unitByPath = new Map(unitRows.map((item) => [item.fullPath, item]));
    const documents = docsResult.documents.map((item) => {
      const parts = String(item.path || '').split('/');
      if (parts.length !== 8 || parts[0] !== 'RESOURCES_STUDYPEDIA' ||
          parts[2] !== 'semesters' || parts[4] !== 'courseunits' || parts[6] !== 'documents') return null;
      const courseId = parts[1], semesterId = parts[3], unitId = parts[5];
      const course = courseByPath.get('RESOURCES_STUDYPEDIA/' + courseId);
      const semester = semesterByPath.get('RESOURCES_STUDYPEDIA/' + courseId + '/semesters/' + semesterId);
      const unit = unitByPath.get('RESOURCES_STUDYPEDIA/' + courseId + '/semesters/' + semesterId + '/courseunits/' + unitId);
      const safe = sanitizeResourceDocument(item);
      return {
        ...safe, status: safe.status || 'free', courseId, semesterId, unitId,
        courseName: safe.courseName || safe.course || course?.name || courseId,
        semesterName: safe.semesterName || semester?.name || semesterId,
        unitName: safe.unitName || safe.unit || unit?.name || unitId,
        createdAtDate: parseDate(safe.createdAt) ? new Date(parseDate(safe.createdAt)) : null
      };
    }).filter((item) => item && String(item.status).toLowerCase() !== 'deleted');
    sortResources(documents);
    const courseCounts = documents.reduce((counts, item) => {
      const key = item.courseId || item.courseName || 'Other';
      if (!counts[key]) counts[key] = { courseId: key, courseName: item.courseName || key, count: 0 };
      counts[key].count += 1;
      return counts;
    }, {});
    return {
      success: true, source: 'cloudflare-d1', data: documents,
      courseCounts: Object.values(courseCounts).sort((a, b) => b.count - a.count),
      totalDocuments: documents.length, partial: true,
      scanCapped: semestersResult.capped || unitsResult.capped || docsResult.capped
    };
  };
  const getIndex = async (refresh) => {
    if (!refresh && indexCache && Date.now() - indexCachedAt < CACHE_MS) return indexCache;
    if (indexPromise) return indexPromise;
    indexPromise = buildIndex().then((result) => {
      indexCache = result; indexCachedAt = Date.now(); return result;
    }).finally(() => { indexPromise = null; });
    return indexPromise;
  };
  app.get('/api/resources/collection', async (req, res, next) => {
    if (!process.env.MEDIDOCS_D1_API_URL || !process.env.MEDIDOCS_D1_API_SECRET) return res.status(503).json({ success: false, error: 'Authoritative catalogue database is not configured' });
    try {
      const resourcePath = String(req.query.path || '').replace(/^\/+|\/+$/g, '');
      const parts = resourcePath.split('/');
      if (parts[0] !== 'RESOURCES_STUDYPEDIA' || parts.length % 2 !== 1 ||
          parts.some((part) => !part || part.length > 180 || part === '.' || part === '..')) return res.status(400).json({ success: false, error: 'Invalid catalogue collection path' });
      const collectionName = parts[parts.length - 1], parentPath = parts.slice(0, -1).join('/');
      const limit = Math.max(1, Math.min(1000, Number(req.query.limit) || 1000));
      const offset = Math.max(0, Math.min(10000000, Number(req.query.offset) || 0));
      const cacheKey = resourcePath + ':' + limit + ':' + offset;
      const cached = collectionCache.get(cacheKey);
      if (cached && Date.now() - cached.cachedAt < CACHE_MS) {
        res.setHeader('Cache-Control', 'no-store');
        return res.json({ ...cached.payload, cached: true });
      }

      let pending = collectionPromises.get(cacheKey);
      if (!pending) {
        pending = d1Client.listDocuments(collectionName, parentPath, limit, offset).then((result) => {
          const rows = Array.isArray(result.documents) ? result.documents : [];
          const data = collectionName === 'documents' ? rows.map(sanitizeResourceDocument) : rows.map(asData);
          const payload = { success: true, source: 'cloudflare-d1', partial: true, data, count: data.length, capped: data.length === limit };
          collectionCache.set(cacheKey, { payload, cachedAt: Date.now() });
          // Bound process memory if administrators create many catalogue paths.
          if (collectionCache.size > 300) collectionCache.delete(collectionCache.keys().next().value);
          return payload;
        }).finally(() => collectionPromises.delete(cacheKey));
        collectionPromises.set(cacheKey, pending);
      }

      try {
        const payload = await pending;
        res.setHeader('Cache-Control', 'no-store');
        return res.json(payload);
      } catch (error) {
        // Preserve the last successful authoritative snapshot during a transient
        // D1 outage. Never query Firestore or silently switch catalogue sources.
        if (cached?.payload) {
          res.setHeader('Cache-Control', 'no-store');
          return res.json({ ...cached.payload, cached: true, stale: true });
        }
        throw error;
      }
    } catch (error) {
      console.error('[D1_RESOURCES] Authoritative collection read failed:', error?.message || error);
      return res.status(502).json({ success: false, error: 'Authoritative catalogue collection is unavailable' });
    }
  });
  app.get('/api/resources/index', async (req, res, next) => {
    if (!process.env.MEDIDOCS_D1_API_URL || !process.env.MEDIDOCS_D1_API_SECRET) return res.status(503).json({ success: false, error: 'Authoritative catalogue database is not configured' });
    try {
      const result = await getIndex(req.query.refresh === '1');
      const limit = Math.max(1, Math.min(10000, Number(req.query.limit) || 50));
      res.setHeader('Cache-Control', 'no-store');
      return res.json({ ...result, partial: true, data: result.data.slice(0, limit) });
    } catch (error) {
      console.error('[D1_RESOURCES] Authoritative index read failed:', error?.message || error);
      return res.status(502).json({ success: false, error: 'Authoritative catalogue index is unavailable' });
    }
  });
};
