const RESOURCE_CACHE_MS = 5 * 60 * 1000;
const RESOURCE_PAGE_SIZE = 1000;
const RESOURCE_SCAN_LIMIT = 20000;
const { sanitizeResourceDocument } = require('../resource-sanitizer');

const asData = (item) => ({ id: item.id, ...(item.data || {}), fullPath: item.path });

const parseDate = (value) => {
  if (!value) return 0;
  if (typeof value === 'number') return value < 1e12 ? value * 1000 : value;
  if (typeof value === 'object') { const seconds = Number(value.seconds ?? value._seconds); if (Number.isFinite(seconds)) return seconds * 1000; }
  const parsed = new Date(value).getTime();
  return Number.isFinite(parsed) ? parsed : 0;
};

const sortResources = (items) => items.sort((a, b) => {
  const aLatest = String(a.time || '').toLowerCase() === 'latest';
  const bLatest = String(b.time || '').toLowerCase() === 'latest';
  if (aLatest !== bLatest) return aLatest ? -1 : 1;
  return parseDate(b.createdAt) - parseDate(a.createdAt);
});

module.exports = function registerResourceRoutes(app, d1Client) {
  let indexCache = null;
  let indexCachedAt = 0;
  let indexPromise = null;

  const readGroup = async (collectionName) => {
    const documents = [];
    for (let offset = 0; offset < RESOURCE_SCAN_LIMIT; offset += RESOURCE_PAGE_SIZE) {
      const result = await d1Client.queryCollectionGroup(collectionName, [], RESOURCE_PAGE_SIZE, offset);
      const page = Array.isArray(result.documents) ? result.documents : [];
      documents.push(...page);
      if (page.length < RESOURCE_PAGE_SIZE) return { documents, partial: false };
    }
    return { documents, partial: true };
  };

  const buildIndex = async () => {
    const [coursesResult, semestersResult, unitsResult, docsResult] = await Promise.all([
      d1Client.listDocuments('RESOURCES_STUDYPEDIA', '', RESOURCE_PAGE_SIZE),
      readGroup('semesters'),
      readGroup('courseunits'),
      readGroup('documents')
    ]);

    const courses = (coursesResult.documents || []).map(asData);
    const semesterRows = semestersResult.documents.map(asData);
    const unitRows = unitsResult.documents.map(asData);
    const courseByPath = new Map(courses.map((item) => [item.fullPath, item]));
    const semesterByPath = new Map(semesterRows.map((item) => [item.fullPath, item]));
    const unitByPath = new Map(unitRows.map((item) => [item.fullPath, item]));

    const documents = docsResult.documents.map((item) => {
      const parts = String(item.path || '').split('/');
      if (parts.length < 6 || parts[0] !== 'RESOURCES_STUDYPEDIA') return null;
      const courseId = parts[1];
      const semesterId = parts[3];
      const isUnitDocument = parts[4] === 'courseunits' && parts.length >= 8;
      const unitId = isUnitDocument ? parts[5] : null;
      const course = courseByPath.get('RESOURCES_STUDYPEDIA/' + courseId);
      const semester = semesterByPath.get('RESOURCES_STUDYPEDIA/' + courseId + '/semesters/' + semesterId);
      const unit = unitId ? unitByPath.get('RESOURCES_STUDYPEDIA/' + courseId + '/semesters/' + semesterId + '/courseunits/' + unitId) : null;
      const safeDocument = sanitizeResourceDocument(item);
      const data = safeDocument;
      return {
        ...safeDocument,
        status: data.status || 'free',
        courseId,
        semesterId,
        unitId,
        courseName: data.courseName || data.course || course?.name || courseId,
        semesterName: data.semesterName || semester?.name || semesterId,
        unitName: unitId ? (data.unitName || data.unit || unit?.name || unitId) : null,
        createdAtDate: parseDate(data.createdAt) ? new Date(parseDate(data.createdAt)) : null
      };
    }).filter((item) => item && item.status !== 'deleted');

    sortResources(documents);
    const courseCounts = documents.reduce((counts, item) => {
      const key = item.courseId || item.courseName || 'Other';
      const label = item.courseName || item.courseId || 'Other';
      if (!counts[key]) counts[key] = { courseId: key, courseName: label, count: 0 };
      counts[key].count += 1;
      return counts;
    }, {});

    return {
      success: true,
      data: documents,
      courseCounts: Object.values(courseCounts).sort((a, b) => b.count - a.count),
      totalDocuments: documents.length,
      partial: courses.length >= RESOURCE_PAGE_SIZE ||
        semestersResult.partial || unitsResult.partial || docsResult.partial
    };
  };

  const getIndex = async (forceRefresh = false) => {
    if (!forceRefresh && indexCache && Date.now() - indexCachedAt < RESOURCE_CACHE_MS) return indexCache;
    if (indexPromise) return indexPromise;
    indexPromise = buildIndex()
      .then((result) => {
        indexCache = result;
        indexCachedAt = Date.now();
        return result;
      })
      .finally(() => { indexPromise = null; });
    return indexPromise;
  };

  app.get('/api/articles', async (req, res) => {
    try {
      const result = await d1Client.listDocuments('articles', '', 1000);
      const data = (result.documents || []).map((item) => ({ id: item.id, ...(item.data || {}) }));
      const toMillis = (value) => {
        if (!value) return 0;
        if (typeof value === 'number') return value < 1e12 ? value * 1000 : value;
        if (typeof value === 'object') {
          const seconds = Number(value.seconds ?? value._seconds);
          if (Number.isFinite(seconds)) return seconds * 1000;
        }
        const parsed = new Date(value).getTime();
        return Number.isFinite(parsed) ? parsed : 0;
      };
      data.sort((a, b) =>
        toMillis(b.createdAt || b.publishedAt || b.updatedAt) -
        toMillis(a.createdAt || a.publishedAt || a.updatedAt)
      );
      return res.json({ success: true, data });
    } catch (error) {
      console.error('[ARTICLES] D1 read failed:', error?.message || error);
      return res.status(503).json({ success: false, error: 'Unable to load articles', data: [] });
    }
  });

  app.get('/api/resources/collection', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const resourcePath = String(req.query.path || '').replace(/^\/+|\/+$/g, '');
      const parts = resourcePath.split('/');
      if (parts[0] !== 'RESOURCES_STUDYPEDIA' ||
          parts.length % 2 !== 1 ||
          parts.some((part) => !part || part.length > 180 || part === '.' || part === '..' || part.split('').some((character) => { const code = character.charCodeAt(0); return code <= 0x1f || code === 0x7f; }))) {
        return res.status(400).json({ success: false, error: 'Invalid resource collection path', data: [] });
      }
      const collectionName = parts[parts.length - 1];
      const parentPath = parts.slice(0, -1).join('/');
      const limit = Math.max(1, Math.min(1000, Number(req.query.limit) || 1000));
      const offset = Math.max(0, Math.min(10000000, Number(req.query.offset) || 0));
      const result = await d1Client.listDocuments(collectionName, parentPath, limit, offset);
      const data = collectionName === 'documents'
        ? (result.documents || []).map(sanitizeResourceDocument)
        : (result.documents || []).map(asData);
      return res.json({ success: true, data, count: data.length, capped: data.length === limit });
    } catch (error) {
      console.error('[RESOURCES] D1 collection read failed:', error?.message || error);
      return res.status(503).json({ success: false, error: 'Unable to load resources from D1', data: [] });
    }
  });

  app.get('/api/resources/index', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const result = await getIndex(req.query.refresh === '1');
      const limit = Math.max(1, Math.min(10000, Number(req.query.limit) || 50));
      return res.json({ ...result, partial: result.partial === true || result.data.length > limit, data: result.data.slice(0, limit) });
    } catch (error) {
      console.error('[RESOURCES] D1 index read failed:', error?.message || error);
      return res.status(503).json({ success: false, error: 'Unable to load resource catalogue from D1', data: [], courseCounts: [], totalDocuments: 0 });
    }
  });

  app.get('/api/resources/count', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const result = await getIndex(req.query.refresh === '1');
      return res.json({ success: result.partial !== true, totalDocuments: result.totalDocuments, partial: result.partial === true, error: result.partial ? 'Resource count exceeds the current scan safety limit' : undefined });
    } catch (error) {
      console.error('[RESOURCES] D1 count failed:', error?.message || error);
      return res.status(503).json({ success: false, error: 'Unable to count resources in D1', totalDocuments: 0 });
    }
  });
};
