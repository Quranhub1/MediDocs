const rateLimit = require('express-rate-limit');
const { sanitizeResourceDocument } = require('../resource-sanitizer');
const PAGE_SIZE = 1000;
const SCAN_LIMIT = 20000;
const CACHE_MS = 15 * 60 * 1000;
const publicReadLimiter = rateLimit({ windowMs: 60 * 1000, max: 180, standardHeaders: true, legacyHeaders: false, message: { success: false, error: 'Too many catalogue requests. Please retry shortly.' } });
const adminReadLimiter = rateLimit({ windowMs: 60 * 1000, max: 60, standardHeaders: true, legacyHeaders: false, message: { success: false, error: 'Too many administrator catalogue requests. Please retry shortly.' } });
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
module.exports = function registerTursoResourceReadRoutes(app, tursoClient, options = {}) {
  const authenticateAdminRequest = options.authenticateAdminRequest;
  let indexCache = null, indexCachedAt = 0, indexPromise = null;
  const collectionCache = new Map();
  const collectionPromises = new Map();
  let documentCountCache = null;
  let documentCountCachedAt = 0;
  app.locals.invalidateTursoResourceIndex = () => { indexCache = null; indexCachedAt = 0; documentCountCache = null; documentCountCachedAt = 0; };
  const readGroup = async (collectionName) => {
    const documents = [];
    let afterPath = '';
    while (documents.length < SCAN_LIMIT) {
      const result = await tursoClient.queryCollectionGroup(collectionName, [], PAGE_SIZE, { afterPath });
      const page = Array.isArray(result.documents) ? result.documents : [];
      documents.push(...page);
      if (page.length < PAGE_SIZE) return { documents, capped: false };
      afterPath = page[page.length - 1].path;
    }
    return { documents, capped: true };
  };
  const readCollection = async (collectionName, parentPath) => {
    const documents = [];
    let afterPath = '';
    while (documents.length < SCAN_LIMIT) {
      const result = await tursoClient.listDocuments(collectionName, parentPath, PAGE_SIZE, { afterPath });
      const page = Array.isArray(result.documents) ? result.documents : [];
      documents.push(...page);
      if (page.length < PAGE_SIZE) return { documents, capped: false };
      afterPath = page[page.length - 1].path;
    }
    return { documents, capped: true };
  };
  const buildIndex = async () => {
    const [coursesResult, semestersResult, unitsResult, docsResult] = await Promise.all([
      readCollection('RESOURCES_STUDYPEDIA', ''),
      readGroup('semesters'), readGroup('courseunits'), readGroup('documents')
    ]);
    const courses = coursesResult.documents.map(asData);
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
      success: true, source: 'turso', data: documents,
      courses,
      semesters: semesterRows.map((item) => {
        const parts = item.fullPath.split('/');
        return { ...item, courseId: parts[1] || '', courseName: courseByPath.get('RESOURCES_STUDYPEDIA/' + parts[1])?.name || parts[1] || '' };
      }),
      units: unitRows.map((item) => {
        const parts = item.fullPath.split('/');
        return { ...item, courseId: parts[1] || '', semesterId: parts[3] || '', courseName: courseByPath.get('RESOURCES_STUDYPEDIA/' + parts[1])?.name || parts[1] || '', semesterName: semesterByPath.get(parts.slice(0, 4).join('/'))?.name || parts[3] || '' };
      }),
      courseCounts: Object.values(courseCounts).sort((a, b) => b.count - a.count),
      totalCourses: courses.length,
      totalSemesters: semesterRows.length,
      totalUnits: unitRows.length,
      totalDocuments: documents.length,
      partial: true,
      scanCapped: coursesResult.capped || semestersResult.capped || unitsResult.capped || docsResult.capped
    };
  };
  const refreshIndex = () => {
    if (indexPromise) return indexPromise;
    indexPromise = buildIndex().then((result) => {
      indexCache = result;
      indexCachedAt = Date.now();
      return result;
    }).finally(() => { indexPromise = null; });
    return indexPromise;
  };
  const getIndex = async (refresh = false) => {
    const fresh = indexCache && Date.now() - indexCachedAt < CACHE_MS;
    if (!refresh && fresh) return indexCache;
    if (!refresh && indexCache) {
      // Serve the last known Turso snapshot immediately while refreshing it.
      void refreshIndex().catch((error) => console.warn('[TURSO_RESOURCES] Background index refresh failed:', error?.message || error));
      return { ...indexCache, stale: true };
    }
    try {
      return await refreshIndex();
    } catch (error) {
      if (indexCache) return { ...indexCache, stale: true };
      throw error;
    }
  };
  app.locals.getTursoResourceIndex = () => getIndex(false);
  app.get('/api/resources/count', publicReadLimiter, async (req, res) => {
    if (documentCountCache !== null && Date.now() - documentCountCachedAt < CACHE_MS) {
      res.setHeader('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
      return res.json({ success: true, source: 'turso', totalDocuments: documentCountCache, cached: true });
    }
    try {
      const totalDocuments = await tursoClient.countCollectionGroup('documents');
      documentCountCache = totalDocuments;
      documentCountCachedAt = Date.now();
      res.setHeader('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
      return res.json({ success: true, source: 'turso', totalDocuments });
    } catch (error) {
      console.error('[TURSO_RESOURCES] Document count failed:', error?.message || error);
      if (documentCountCache !== null) return res.json({ success: true, source: 'turso', totalDocuments: documentCountCache, cached: true, stale: true });
      return res.status(503).json({ success: false, source: 'turso', totalDocuments: 0, error: 'Turso resource count is unavailable' });
    }
  });
  app.get('/api/resources/collection', publicReadLimiter, async (req, res, next) => {
    if (!process.env.TURSO_DATABASE_URL || !process.env.TURSO_AUTH_TOKEN) return res.status(503).json({ success: false, error: 'Authoritative catalogue database is not configured' });
    try {
      const resourcePath = String(req.query.path || '').replace(/^\/+|\/+$/g, '');
      const parts = resourcePath.split('/');
      if (parts[0] !== 'RESOURCES_STUDYPEDIA' || parts.length % 2 !== 1 ||
          parts.some((part) => !part || part.length > 180 || part === '.' || part === '..')) return res.status(400).json({ success: false, error: 'Invalid catalogue collection path' });
      const collectionName = parts[parts.length - 1], parentPath = parts.slice(0, -1).join('/');
      const limit = Math.max(1, Math.min(1000, Number(req.query.limit) || 1000));
      const cursor = String(req.query.cursor || '').trim();
      if (cursor.length > 1500 || (cursor && !cursor.startsWith('RESOURCES_STUDYPEDIA/'))) {
        return res.status(400).json({ success: false, error: 'Invalid catalogue pagination cursor' });
      }
      const cacheKey = resourcePath + ':' + limit + ':' + (cursor || 'first');
      const cached = collectionCache.get(cacheKey);
      if (cached && Date.now() - cached.cachedAt < CACHE_MS) {
        res.setHeader('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
        return res.json({ ...cached.payload, cached: true });
      }

      let pending = collectionPromises.get(cacheKey);
      if (!pending) {
        pending = tursoClient.listDocuments(collectionName, parentPath, limit, cursor ? { afterPath: cursor } : 0).then((result) => {
          const rows = Array.isArray(result.documents) ? result.documents : [];
          const data = collectionName === 'documents' ? rows.map(sanitizeResourceDocument) : rows.map(asData);
          const nextCursor = rows.length === limit ? rows[rows.length - 1]?.path || null : null;
          const payload = { success: true, source: 'turso', partial: true, data, count: data.length, capped: Boolean(nextCursor), nextCursor };
          collectionCache.set(cacheKey, { payload, cachedAt: Date.now() });
          // Bound process memory if administrators create many catalogue paths.
          if (collectionCache.size > 300) collectionCache.delete(collectionCache.keys().next().value);
          return payload;
        }).finally(() => collectionPromises.delete(cacheKey));
        collectionPromises.set(cacheKey, pending);
      }

      if (cached?.payload && Date.now() - cached.cachedAt >= CACHE_MS) {
        void pending.catch((error) => console.warn('[TURSO_RESOURCES] Background collection refresh failed:', error?.message || error));
        res.setHeader('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
        return res.json({ ...cached.payload, cached: true, stale: true });
      }
      try {
        const payload = await pending;
        res.setHeader('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
        return res.json(payload);
      } catch (error) {
        // Preserve the last successful authoritative snapshot during a transient
        // Turso outage. Never query Firestore or silently switch catalogue sources.
        if (cached?.payload) {
          res.setHeader('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
          return res.json({ ...cached.payload, cached: true, stale: true });
        }
        throw error;
      }
    } catch (error) {
      console.error('[TURSO_RESOURCES] Authoritative collection read failed:', error?.message || error);
      return res.status(502).json({ success: false, error: 'Authoritative catalogue collection is unavailable' });
    }
  });
  app.get('/api/admin/resources/index', adminReadLimiter, async (req, res) => {
    if (typeof authenticateAdminRequest !== 'function') return res.status(503).json({ success: false, error: 'Administrator authentication is not configured' });
    const actor = await authenticateAdminRequest(req, res);
    if (!actor) return;
    if (!process.env.TURSO_DATABASE_URL || !process.env.TURSO_AUTH_TOKEN) return res.status(503).json({ success: false, error: 'Authoritative Turso catalogue is not configured' });
    try {
      const result = await getIndex(req.query.refresh === '1');
      res.setHeader('Cache-Control', 'private, max-age=60, stale-while-revalidate=300');
      return res.json({ ...result, source: 'turso', partial: Boolean(result.scanCapped) });
    } catch (error) {
      console.error('[TURSO_RESOURCES] Administrator index read failed:', error?.message || error);
      return res.status(502).json({ success: false, error: 'The Turso administrator catalogue is unavailable. No alternate database was queried.' });
    }
  });
  app.get('/api/resources/index', publicReadLimiter, async (req, res, next) => {
    if (!process.env.TURSO_DATABASE_URL || !process.env.TURSO_AUTH_TOKEN) return res.status(503).json({ success: false, error: 'Authoritative catalogue database is not configured' });
    try {
      const result = await getIndex(req.query.refresh === '1');
      const limit = Math.max(1, Math.min(10000, Number(req.query.limit) || 50));
      res.setHeader('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
      return res.json({ ...result, partial: true, data: result.data.slice(0, limit) });
    } catch (error) {
      console.error('[TURSO_RESOURCES] Authoritative index read failed:', error?.message || error);
      return res.status(502).json({ success: false, error: 'Authoritative catalogue index is unavailable' });
    }
  });
};
