import {
  collection,
  collectionGroup,
  getDocs,
  query,
  limit,
  where,
  getDocsFromCache,
  onSnapshot,
  updateDoc,
  doc as docRef,
  serverTimestamp,
  runTransaction
} from 'firebase/firestore';
import { auth, db } from '../firebase';
import { escapeHtml } from '../utils/documentActions';

export const recordAdminAuditEvent = async (action, targetType, targetId, metadata = {}) => {
  try {
    const currentUser = auth?.currentUser;
    if (!currentUser) return false;
    const token = await currentUser.getIdToken();
    const response = await fetch('/api/admin/audit-log', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({ action, targetType, targetId: String(targetId || ''), metadata })
    });
    if (!response.ok) throw new Error(`Audit API returned HTTP ${response.status}`);
    return true;
  } catch (error) {
    console.warn('[ADMIN_AUDIT] Could not record administrator action:', error?.message || error);
    return false;
  }
};

// Subscription plans configuration
export const SUBSCRIPTION_PLANS = {
  weekly: { amount: 5000, label: 'Weekly · 7 days', duration: 7 },
  monthly: { amount: 10000, label: 'Monthly · 30 days', duration: 30, popular: true },
  quarterly: { amount: 25000, label: 'Quarterly · 13 weeks', duration: 91 },
  semester: { amount: 30000, label: 'Semester · 6 months', duration: 180 },
  yearly: { amount: 100000, label: 'Annual · 12 months', duration: 365 }
};

// Helper to convert Firestore Timestamp to Date
const convertTimestamp = (timestamp) => {
  if (!timestamp) return null;
  if (timestamp instanceof Date) return timestamp;
  if (timestamp && typeof timestamp.toDate === 'function') {
    return timestamp.toDate();
  }
  if (typeof timestamp === 'string') {
    const date = new Date(timestamp);
    return isNaN(date.getTime()) ? null : date;
  }
  return null;
};

// Keep small hierarchy collections in memory across route unmounts and deduplicate
// concurrent requests. This prevents a course click and background statistics query
// from issuing duplicate requests for the same semester/unit collection.
const resourceCollectionCache = new Map();
const resourceCollectionRequests = new Map();
const RESOURCE_COLLECTION_CACHE_MS = 60 * 1000;

const fetchResourceCollection = async (resourcePath, forceRefresh = false) => {
  const cached = resourceCollectionCache.get(resourcePath);
  if (!forceRefresh && cached && Date.now() - cached.cachedAt < RESOURCE_COLLECTION_CACHE_MS) {
    return { ...cached.result, cached: true };
  }
  if (!forceRefresh && resourceCollectionRequests.has(resourcePath)) {
    return resourceCollectionRequests.get(resourcePath);
  }

  const request = (async () => {
    const params = new URLSearchParams({ path: resourcePath, limit: '1000', schema: '2' });
    const controller = new AbortController();
    // The old 3.5-second deadline aborted valid cold requests while the D1 gateway
    // was responding. Give the authoritative API a bounded but realistic window.
    const timeoutId = window.setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch('/api/resources/collection?' + params.toString(), {
        headers: { Accept: 'application/json' },
        cache: 'no-store',
        signal: controller.signal
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.success || !Array.isArray(result.data)) {
        throw new Error(result.error || `Authoritative catalogue request failed (HTTP ${response.status})`);
      }
      resourceCollectionCache.set(resourcePath, { result, cachedAt: Date.now() });
      return result;
    } catch (error) {
      // A last-known-good collection is preferable to a blank navigation screen
      // during a temporary catalogue outage. Never substitute another database.
      if (cached && Array.isArray(cached.result?.data)) {
        return { ...cached.result, stale: true, cached: true };
      }
      throw error;
    } finally {
      window.clearTimeout(timeoutId);
      resourceCollectionRequests.delete(resourcePath);
    }
  })();

  resourceCollectionRequests.set(resourcePath, request);
  return request;
};
const subscribeToResourceCollection = (resourcePath, onData, onError, normalize = (items) => items) => {
  let disposed = false, timer = null;
  const loadAuthoritative = async () => {
    try {
      const result = await fetchResourceCollection(resourcePath);
      if (disposed) return;
      // An empty authoritative response is a valid result, not a reason to
      // query another database or retain stale data.
      onData(normalize(result.data));
    } catch (error) {
      console.error('[RESOURCES] Authoritative catalogue request failed:', error?.message || error);
      if (!disposed && onError) onError(error);
    }
  };
  void loadAuthoritative();
  timer = window.setInterval(() => {
    if (!disposed && document.visibilityState === 'visible') void loadAuthoritative();
  }, 5 * 60 * 1000);
  return () => {
    disposed = true;
    if (timer) window.clearInterval(timer);
  };
};

// Resource discovery is served through the backend index so browsers do not need
// a collection-group listener over the entire resource hierarchy.
export const subscribeToCourses = (onData, onError) => subscribeToResourceCollection(
  'RESOURCES_STUDYPEDIA', onData, onError,
  (items) => items.map((item) => ({
    ...item,
    description: typeof item.description === 'string' ? item.description.trim() : '',
    name: item.name || item.id,
    createdAtDate: convertTimestamp(item.createdAt)
  }))
);

export const subscribeToAllResources = (onData, onError) => {
  let disposed = false;
  let refreshTimer = null;

  const load = async (forceRefresh = false) => {
    try {
      const result = await fetchResourceIndexFromApi(10000, forceRefresh);
      if (disposed) return;
      if (result?.success) {
        onData(result.data || []);
        return;
      }
      throw new Error(result?.error || 'Resource index unavailable');
    } catch (error) {
      if (disposed) return;
      console.warn('[RESOURCES] Server resource index unavailable:', error?.message || error);
      if (onError) onError(error);
    }
  };

  void load(false);
  // Catalogue changes are infrequent and the server keeps a six-hour
  // index cache. Poll less aggressively; this request does not force Firestore.
  refreshTimer = window.setInterval(() => {
    if (document.visibilityState === 'visible') void load(false);
  }, 30 * 60 * 1000);

  return () => {
    disposed = true;
    if (refreshTimer) window.clearInterval(refreshTimer);
  };
};

const normalizeSemesters = (docs) => docs.map((item) => ({
  ...item,
  name: item.name || item.id,
  createdAtDate: convertTimestamp(item.createdAt) || convertTimestamp(item.createdAtDate)
}));

export const subscribeToSemesters = (courseId, onData, onError) => {
  if (!courseId) {
    const error = new Error('A course ID is required to load semesters');
    if (onError) onError(error);
    return () => {};
  }
  return subscribeToResourceCollection(
    `RESOURCES_STUDYPEDIA/${courseId}/semesters`,
    (items) => onData(normalizeSemesters(items)),
    onError
  );
};

export const subscribeToCourseUnits = (courseId, semesterId, onData, onError) => {
  if (!courseId || !semesterId) return () => {};
  return subscribeToResourceCollection(
    `RESOURCES_STUDYPEDIA/${courseId}/semesters/${semesterId}/courseunits`,
    onData, onError,
    (items) => items.map((item) => ({
      ...item, name: item.name || item.id,
      createdAtDate: convertTimestamp(item.createdAt)
    }))
  );
};

export const subscribeToDocuments = (courseId, semesterId, unitId, onData, onError) => {
  if (!courseId || !semesterId || !unitId) return () => {};
  const resourcePath = `RESOURCES_STUDYPEDIA/${courseId}/semesters/${semesterId}/courseunits/${unitId}/documents`;
  return subscribeToResourceCollection(resourcePath, (items) => {
    const documents = items.map((data) => ({
      ...data,
      fileUrl: data.fileUrl || data.filePath || data.url || '',
      thumbnailUrl: [
        data.thumbnailUrl, data.thumbnail, data.thumbnailURL,
        data.thumbnail_url, data.previewUrl, data.coverImageUrl
      ].find((value) => typeof value === 'string' && value.trim())?.trim() || '',
      fullPath: data.fullPath || `${resourcePath}/${data.id}`,
      status: data.status || 'free',
      courseId, semesterId, unitId,
      courseName: data.courseName || data.course || courseId,
      semesterName: data.semesterName || semesterId,
      unitName: data.unitName || data.unit || unitId,
      createdAtDate: convertTimestamp(data.createdAt)
    })).filter((item) => item.status !== 'deleted');
    onData(documents);
  }, onError, (items) => items.map((item) => ({
    ...item,
    thumbnailUrl: [
      item.thumbnailUrl, item.thumbnail, item.thumbnailURL,
      item.thumbnail_url, item.previewUrl, item.coverImageUrl
    ].find((value) => typeof value === 'string' && value.trim())?.trim() || ''
  })), (items) => items.map((item) => ({
    ...item,
    thumbnailUrl: '', thumbnail: '', thumbnailURL: '', thumbnail_url: '', previewUrl: '', coverImageUrl: ''
  })));
};



const fetchLatestDocumentsFromFirestore = async (maxItems = 10) => {
  if (!db) throw new Error('Firestore is not configured');

  const documentsQuery = collectionGroup(db, 'documents');
  let snapshot = null;

  // During backend/API outages, use local cache only. A network collection-group
  // query here would repeat the expensive read that may have caused Firestore
  // RESOURCE_EXHAUSTED and amplify the outage on every homepage load.
  try {
    const cached = await getDocsFromCache(documentsQuery);
    if (!cached.empty) snapshot = cached;
  } catch {
    // No local cache is available; return an empty result without network reads.
  }

  if (!snapshot) return [];

  const data = snapshot.docs.map((item) => {
    const parts = item.ref.path.split('/');
    const raw = item.data() || {};
    const createdAtDate = convertTimestamp(raw.createdAt);
    return {
      id: item.id,
      ...raw,
      courseId: raw.courseId || parts[1] || '',
      semesterId: raw.semesterId || parts[3] || '',
      unitId: raw.unitId || (parts[5] === 'courseunits' ? parts[6] : ''),
      fullPath: item.ref.path,
      status: raw.status || 'free',
      createdAtDate
    };
  }).filter((item) => item.status !== 'deleted');

  data.sort((a, b) => {
    if (String(a.time || '').toLowerCase() === 'latest' && String(b.time || '').toLowerCase() !== 'latest') return -1;
    if (String(a.time || '').toLowerCase() !== 'latest' && String(b.time || '').toLowerCase() === 'latest') return 1;
    return (b.createdAtDate?.getTime?.() || 0) - (a.createdAtDate?.getTime?.() || 0);
  });

  return data.slice(0, Math.max(1, Math.min(50, Number(maxItems) || 10)));
};

const LATEST_DOCUMENTS_CACHE_KEY = 'medidocs_latest_documents_v1';

const normalizeLatestDocuments = (items, maxItems) => (Array.isArray(items) ? items : [])
  .map((item) => ({
    ...item,
    status: item.status || 'free',
    createdAtDate: convertTimestamp(item.createdAt) || convertTimestamp(item.createdAtDate)
  }))
  .filter((item) => item.status !== 'deleted')
  .slice(0, Math.max(1, Math.min(50, Number(maxItems) || 10)));

const readCachedLatestDocuments = (maxItems) => {
  try {
    // This dedicated last-known-good cache survives API errors, Firestore quota
    // exhaustion, and browser restarts. Do not expire it during an outage.
    const stored = JSON.parse(localStorage.getItem(LATEST_DOCUMENTS_CACHE_KEY) || 'null');
    if (Array.isArray(stored?.data) && stored.data.length > 0) {
      return normalizeLatestDocuments(stored.data, maxItems);
    }

    // Migrate previously cached full resource indexes into the dedicated cache.
    const legacy = JSON.parse(localStorage.getItem('medidocs_resource_index_v1') || 'null');
    if (Array.isArray(legacy?.data?.data) && legacy.data.data.length > 0) {
      const data = normalizeLatestDocuments(legacy.data.data, 50);
      localStorage.setItem(LATEST_DOCUMENTS_CACHE_KEY, JSON.stringify({ cachedAt: legacy.cachedAt || Date.now(), data }));
      return normalizeLatestDocuments(data, maxItems);
    }
  } catch (error) {
    console.info('[CACHE] Latest documents cache unavailable:', error?.message || error);
  }
  return [];
};

export const fetchLatestDocuments = async (maxItems = 10, forceRefresh = false) => {
  try {
    const result = await fetchResourceIndexFromApi(maxItems, forceRefresh);
    if (result?.success && Array.isArray(result.data)) {
      const data = normalizeLatestDocuments(result.data, maxItems);
      if (data.length > 0) {
        try {
          // Save a durable last-known-good snapshot before returning it to the UI.
          const previous = readCachedLatestDocuments(50);
          const cacheData = normalizeLatestDocuments(
            [...data, ...previous.filter((cached) => !data.some((fresh) =>
              (fresh.fullPath && cached.fullPath && fresh.fullPath === cached.fullPath) ||
              (fresh.id && cached.id === fresh.id && fresh.courseId === cached.courseId &&
                fresh.semesterId === cached.semesterId && fresh.unitId === cached.unitId)
            ))],
            50
          );
          localStorage.setItem(LATEST_DOCUMENTS_CACHE_KEY, JSON.stringify({ cachedAt: Date.now(), data: cacheData }));
        } catch (cacheError) {
          console.info('[CACHE] Could not persist latest documents:', cacheError?.message || cacheError);
        }
        return { success: true, data };
      }
    }

    // Prefer the last-known-good index over another Firestore query. During
    // RESOURCE_EXHAUSTED incidents this avoids multiplying reads and keeps the
    // homepage populated with documents already fetched by this browser.
    const cachedData = readCachedLatestDocuments(maxItems);
    if (cachedData.length > 0) return { success: true, data: cachedData, stale: true, fallback: 'local-cache' };

    // Firestore's local SDK cache is the final fallback; never issue an extra
    // network collection-group scan just because the backend index failed.
    const fallbackData = await fetchLatestDocumentsFromFirestore(maxItems);
    if (fallbackData.length > 0) return { success: true, data: fallbackData, fallback: true };

    if (result?.success) return { success: true, data: [] };
    return {
      success: false,
      error: result?.error || 'Resource index unavailable; no previously cached documents are available',
      data: []
    };
  } catch (error) {
    console.error('[REALTIME] Latest-document index failed; using cached documents:', error);
    const cachedData = readCachedLatestDocuments(maxItems);
    if (cachedData.length > 0) return { success: true, data: cachedData, stale: true, fallback: 'local-cache' };
    try {
      const fallbackData = await fetchLatestDocumentsFromFirestore(maxItems);
      if (fallbackData.length > 0) return { success: true, data: fallbackData, fallback: true };
    } catch (fallbackError) {
      console.error('[REALTIME] Latest-document Firestore cache fallback failed:', fallbackError);
    }
    return { success: false, error: error?.message || 'Resource index unavailable', data: [] };
  }
};

// Fetch all documents from the RESOURCES_STUDYPEDIA collection
let resourceIndexCache = null;
let resourceIndexCacheAt = 0;
const RESOURCE_INDEX_CACHE_MS = 5 * 60 * 1000;
const RESOURCE_INDEX_FAILURE_BACKOFF_MS = 15 * 60 * 1000;
let resourceIndexFailureAt = 0;
let resourceIndexFailureError = null;

const collectionCache = new Map();
const COLLECTION_CACHE_MS = 5 * 60 * 1000;
const getCachedCollection = async (path, forceRefresh = false) => {
  if (!db) return { success: false, error: 'Firestore is not configured', data: [] };
  const ref = collection(db, path);
  const memory = collectionCache.get(path);

  // Reuse a fresh in-memory result first, but do not let an old tab-local
  // snapshot mask server changes indefinitely.
  if (!forceRefresh && memory && Date.now() - memory.cachedAt < COLLECTION_CACHE_MS) {
    return { success: true, data: memory.data, fromCache: true };
  }

  try {
    // getDocs prefers the server and falls back according to the Firestore SDK's
    // network/cache behavior, unlike getDocsFromCache which always returns stale
    // local data whenever any cached snapshot exists.
    const snapshot = await getDocs(ref);
    const data = snapshot.docs.map((item) => ({ id: item.id, ...item.data() }));
    collectionCache.set(path, { data, cachedAt: Date.now() });
    return { success: true, data };
  } catch (error) {
    // Preserve offline access: use Firestore's local snapshot, then the last
    // in-memory result if the SDK has no cached documents for this collection.
    try {
      const cached = await getDocsFromCache(ref);
      if (!cached.empty) {
        const data = cached.docs.map((item) => ({ id: item.id, ...item.data() }));
        collectionCache.set(path, { data, cachedAt: Date.now() });
        return { success: true, data, fromCache: true, stale: true };
      }
    } catch (cacheError) {
      console.info('[CACHE] No local cache for', path);
    }
    if (memory?.data?.length) {
      return { success: true, data: memory.data, fromCache: true, stale: true };
    }
    throw error;
  }
};

const fetchResourceIndexFromApi = async (maxItems = 50, forceRefresh = false) => {
  let localStaleCache = null;
  if (!forceRefresh) {
    if (resourceIndexCache && Date.now() - resourceIndexCacheAt < RESOURCE_INDEX_CACHE_MS && (!resourceIndexCache.partial || maxItems <= 50)) {
      return { ...resourceIndexCache, data: resourceIndexCache.data.slice(0, maxItems) };
    }
    try {
      const stored = localStorage.getItem('medidocs_resource_index_v1');
      if (stored) {
        const parsed = JSON.parse(stored);
        if (parsed?.data?.success && Array.isArray(parsed.data.data) && (!parsed.data.partial || maxItems <= 50)) {
          localStaleCache = parsed.data;
          if (parsed.cachedAt && Date.now() - parsed.cachedAt < RESOURCE_INDEX_CACHE_MS) {
            resourceIndexCache = parsed.data;
            resourceIndexCacheAt = parsed.cachedAt;
            return { ...parsed.data, data: parsed.data.data.slice(0, maxItems), cached: true };
          }
        }
      }
    } catch (error) {
      console.info('[CACHE] Resource index local cache unavailable');
    }
  }
  const getStaleCache = () => {
    if (resourceIndexCache?.success && Array.isArray(resourceIndexCache.data) && (!resourceIndexCache.partial || maxItems <= 50)) {
      return { ...resourceIndexCache, stale: true, data: resourceIndexCache.data.slice(0, maxItems) };
    }
    if (localStaleCache?.success && Array.isArray(localStaleCache.data) && (!localStaleCache.partial || maxItems <= 50)) {
      resourceIndexCache = localStaleCache;
      return { ...localStaleCache, stale: true, cached: true, data: localStaleCache.data.slice(0, maxItems) };
    }
    return null;
  };
  if (!forceRefresh && resourceIndexFailureAt && Date.now() - resourceIndexFailureAt < RESOURCE_INDEX_FAILURE_BACKOFF_MS) {
    return getStaleCache() || { success: false, quotaExceeded: true, error: resourceIndexFailureError || 'Resource index temporarily unavailable', data: [], courseCounts: [], totalDocuments: 0 };
  }
  const controller = new AbortController();
  const requestTimeout = window.setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(`/api/resources/index?limit=${Math.max(1, Math.min(10000, Number(maxItems) || 50))}${forceRefresh ? '&refresh=1' : ''}`, {
      cache: forceRefresh ? 'no-store' : 'default',
      signal: controller.signal
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.success) {
      const error = new Error(result.error || `Resource index request failed: ${response.status}`);
      if (response.status === 429 || response.status === 503 || result.quotaExceeded) {
        resourceIndexFailureAt = Date.now();
        resourceIndexFailureError = result.error || 'Firestore quota temporarily exceeded';
        return getStaleCache() || { success: false, quotaExceeded: true, error: resourceIndexFailureError, data: [], courseCounts: [], totalDocuments: 0 };
      }
      throw error;
    }
    resourceIndexFailureAt = 0;
    resourceIndexFailureError = null;
    resourceIndexCache = result;
    resourceIndexCacheAt = Date.now();
    try {
      localStorage.setItem('medidocs_resource_index_v1', JSON.stringify({ cachedAt: resourceIndexCacheAt, data: result }));
    } catch (error) {
      console.info('[CACHE] Resource index too large for local storage');
    }
    return { ...result, data: (result.data || []).slice(0, maxItems) };
  } catch (error) {
    const message = error?.name === 'AbortError'
      ? 'The resource service took too long to respond. Showing saved content where available.'
      : (error?.message || 'Resource service unavailable');
    console.warn('[RESOURCES] Server index unavailable:', message);
    return getStaleCache() || { success: false, error: message, data: [], courseCounts: [], totalDocuments: 0 };
  } finally {
    window.clearTimeout(requestTimeout);
  }
};

const RESOURCE_COUNT_CACHE_KEY = 'medidocs_resource_count_v2';
const RESOURCE_COUNT_CACHE_MS = 5 * 60 * 1000;

export const fetchTotalResourceCount = async (forceRefresh = false) => {
  if (!forceRefresh) {
    try {
      const stored = JSON.parse(localStorage.getItem(RESOURCE_COUNT_CACHE_KEY) || 'null');
      if (stored?.cachedAt && Date.now() - stored.cachedAt < RESOURCE_COUNT_CACHE_MS) {
        return { success: true, totalDocuments: Number(stored.totalDocuments) || 0, cached: true };
      }
    } catch {}
  }
  try {
    const response = await fetch('/api/resources/count', {
      method: 'GET',
      headers: { Accept: 'application/json' },
      cache: forceRefresh ? 'no-store' : 'default'
    });
    const result = await response.json().catch(() => ({}));
    if (response.ok && result.success && Number.isFinite(Number(result.totalDocuments))) {
      const totalDocuments = Number(result.totalDocuments) || 0;
      try {
        localStorage.setItem(RESOURCE_COUNT_CACHE_KEY, JSON.stringify({ cachedAt: Date.now(), totalDocuments }));
      } catch {}
      return { success: true, totalDocuments };
    }

    // The aggregate count query can be rejected when the Firestore quota is
    // exhausted. Fall back to the resource index, which may already be cached
    // by the server or browser, rather than leaving the homepage card blank.
    try {
      const indexResult = await fetchResourceIndexFromApi(1, forceRefresh);
      if (indexResult?.success && !indexResult.partial && Number.isFinite(Number(indexResult.totalDocuments))) {
        const totalDocuments = Number(indexResult.totalDocuments) || 0;
        try {
          localStorage.setItem(RESOURCE_COUNT_CACHE_KEY, JSON.stringify({ cachedAt: Date.now(), totalDocuments }));
        } catch {}
        return { success: true, totalDocuments, fallback: 'resource-index' };
      }
    } catch {}

    try {
      const indexCache = JSON.parse(localStorage.getItem('medidocs_resource_index_v1') || 'null');
      const totalDocuments = Number(indexCache?.data?.totalDocuments);
      if (indexCache?.data?.success && !indexCache.data.partial && Number.isFinite(totalDocuments) && totalDocuments >= 0) {
        return { success: true, totalDocuments, cached: true, fallback: 'local-resource-index' };
      }
    } catch {}

    return { success: false, totalDocuments: 0, quotaExceeded: Boolean(result.quotaExceeded), error: result.error || 'Resource count unavailable' };
  } catch (error) {
    // Network failures use the same index fallback as quota failures.
    try {
      const indexResult = await fetchResourceIndexFromApi(1, forceRefresh);
      if (indexResult?.success && !indexResult.partial && Number.isFinite(Number(indexResult.totalDocuments))) {
        return { success: true, totalDocuments: Number(indexResult.totalDocuments) || 0, fallback: 'resource-index' };
      }
    } catch {}
    try {
      const indexCache = JSON.parse(localStorage.getItem('medidocs_resource_index_v1') || 'null');
      const totalDocuments = Number(indexCache?.data?.totalDocuments);
      if (indexCache?.data?.success && !indexCache.data.partial && Number.isFinite(totalDocuments) && totalDocuments >= 0) {
        return { success: true, totalDocuments, cached: true, fallback: 'local-resource-index' };
      }
    } catch {}
    return { success: false, totalDocuments: 0, error: error?.message || 'Resource count unavailable' };
  }
};

const USER_COUNT_CACHE_KEY = 'medidocs_user_count_v2';
const LEGACY_USER_COUNT_CACHE_KEYS = ['medidocs_user_count_v1', 'medidocs_total_users_count'];
const USER_COUNT_CACHE_MS = 5 * 60 * 1000;

const readCachedUserCount = () => {
  for (const key of [USER_COUNT_CACHE_KEY, ...LEGACY_USER_COUNT_CACHE_KEYS]) {
    try {
      const stored = JSON.parse(localStorage.getItem(key) || 'null');
      const rawCount = stored?.totalUsers ?? stored?.count ?? stored?.value;
      const totalUsers = Number(rawCount);
      if (Number.isFinite(totalUsers) && totalUsers >= 0) {
        if (key !== USER_COUNT_CACHE_KEY) {
          localStorage.setItem(USER_COUNT_CACHE_KEY, JSON.stringify({
            cachedAt: Number(stored.cachedAt) || Date.now(),
            totalUsers
          }));
        }
        return { totalUsers, cachedAt: Number(stored.cachedAt) || 0, cached: true };
      }
    } catch {
      // Continue checking older cache keys if one entry is malformed.
    }
  }
  return null;
};

const writeCachedUserCount = (totalUsers) => {
  try {
    localStorage.setItem(USER_COUNT_CACHE_KEY, JSON.stringify({ cachedAt: Date.now(), totalUsers }));
  } catch (error) {
    console.info('[CACHE] Could not persist homepage student count:', error?.message || error);
  }
};

export const fetchTotalUsersCount = async (forceRefresh = false) => {
  const cached = readCachedUserCount();
  if (!forceRefresh && cached?.cachedAt && Date.now() - cached.cachedAt < USER_COUNT_CACHE_MS) {
    return { success: true, totalUsers: cached.totalUsers, cached: true };
  }

  // Always fall back to the last-known count on API errors or quota exhaustion.
  try {
    const response = await fetch('/api/users/count', {
      method: 'GET',
      headers: { Accept: 'application/json' },
      cache: forceRefresh ? 'no-store' : 'default'
    });
    const result = await response.json().catch(() => ({}));
    const parsedCount = Number(result?.totalUsers);
    if (response.ok && result?.success && Number.isFinite(parsedCount) && parsedCount >= 0) {
      writeCachedUserCount(parsedCount);
      return { success: true, totalUsers: parsedCount, cached: false };
    }

    console.warn('[HERO] User count endpoint unavailable; using cached count when available:', result?.error || response.status);
    if (cached) return { success: true, totalUsers: cached.totalUsers, cached: true, warning: result?.error || 'User count unavailable' };
    return { success: false, totalUsers: 0, error: result?.error || 'User count unavailable' };
  } catch (error) {
    if (cached) return { success: true, totalUsers: cached.totalUsers, cached: true, warning: error?.message || 'User count unavailable' };
    return { success: false, totalUsers: 0, error: error?.message || 'User count unavailable' };
  }
};

export const fetchAllDocuments = async (maxItems = 50, forceRefresh = false) => {
  const apiResult = await fetchResourceIndexFromApi(maxItems, forceRefresh);
  if (apiResult) {
    // Never fall back to a full client-side hierarchy scan after the server
    // reports quota exhaustion. That simply moves the same read storm to every
    // browser and makes the incident worse.
    if (apiResult.success === false && apiResult.quotaExceeded) return apiResult;
    return apiResult;
  }
  try {
    const allDocuments = [];
    const coursesRef = collection(db, 'RESOURCES_STUDYPEDIA');
    const coursesSnapshot = await getDocs(coursesRef);

    if (coursesSnapshot.docs.length === 0) {
      return { success: true, data: [] };
    }

    const semesterPromises = coursesSnapshot.docs.map(async (courseDoc) => {
      const courseId = courseDoc.id;
      const courseName = courseDoc.data().name || courseId;
      const semestersRef = collection(db, `RESOURCES_STUDYPEDIA/${courseId}/semesters`);
      const semestersSnapshot = await getDocs(semestersRef);
      return semestersSnapshot.docs.map(semesterDoc => ({
        courseId,
        courseName,
        semesterId: semesterDoc.id,
        semesterName: semesterDoc.data().name || semesterDoc.id
      }));
    });

    const semestersList = await Promise.all(semesterPromises);
    const flatSemesters = semestersList.flat();

    const unitsPromises = flatSemesters.map(async (sem) => {
      const unitsRef = collection(db, `RESOURCES_STUDYPEDIA/${sem.courseId}/semesters/${sem.semesterId}/courseunits`);
      const unitsSnapshot = await getDocs(unitsRef);
      return unitsSnapshot.docs.map(unitDoc => ({
        courseId: sem.courseId,
        courseName: sem.courseName,
        semesterId: sem.semesterId,
        semesterName: sem.semesterName,
        unitId: unitDoc.id,
        unitName: unitDoc.data().name || unitDoc.id
      }));
    });

    const unitsList = await Promise.all(unitsPromises);
    const flatUnits = unitsList.flat();

    const docsPromises = flatUnits.map(async (unit) => {
      const docsRef = collection(db, `RESOURCES_STUDYPEDIA/${unit.courseId}/semesters/${unit.semesterId}/courseunits/${unit.unitId}/documents`);
      const docsSnapshot = await getDocs(docsRef);
      return docsSnapshot.docs.map(doc => {
        const docData = doc.data();
        return {
          id: doc.id,
          ...docData,
          createdAtDate: convertTimestamp(docData.createdAt),
          status: docData.status || 'free',
          courseId: unit.courseId,
          semesterId: unit.semesterId,
          unitId: unit.unitId,
          courseName: unit.courseName,
          semesterName: unit.semesterName,
          unitName: unit.unitName
        };
      });
    });

    const docsResults = await Promise.all(docsPromises);
    const unitDocs = docsResults.flat();

    const semDocsPromises = flatSemesters.map(async (sem) => {
      const semDocsRef = collection(db, `RESOURCES_STUDYPEDIA/${sem.courseId}/semesters/${sem.semesterId}/documents`);
      const semDocsSnapshot = await getDocs(semDocsRef);
      return semDocsSnapshot.docs.map(doc => {
        const docData = doc.data();
        return {
          id: doc.id,
          ...docData,
          createdAtDate: convertTimestamp(docData.createdAt),
          status: docData.status || 'free',
          courseId: sem.courseId,
          semesterId: sem.semesterId,
          unitId: null,
          courseName: sem.courseName,
          semesterName: sem.semesterName,
          unitName: null
        };
      });
    });

    const semDocsResults = await Promise.all(semDocsPromises);
    const semDocs = semDocsResults.flat();

    allDocuments.push(...unitDocs, ...semDocs);

    allDocuments.sort((a, b) => {
      if (a.time === 'latest' && b.time !== 'latest') return -1;
      if (a.time !== 'latest' && b.time === 'latest') return 1;
      const dateA = a.createdAtDate || new Date(0);
      const dateB = b.createdAtDate || new Date(0);
      return dateB - dateA;
    });

    // Count every document discovered in Firestore before applying maxItems.
    // This prevents the dashboard from reporting counts based on only the latest 50 files.
    const courseCounts = allDocuments.reduce((counts, item) => {
      const key = item.courseId || item.courseName || 'Other';
      const label = item.courseName || item.courseId || 'Other';
      if (!counts[key]) counts[key] = { courseId: key, courseName: label, count: 0 };
      counts[key].count += 1;
      return counts;
    }, {});

    const result = {
      success: true,
      data: allDocuments.slice(0, maxItems),
      courseCounts: Object.values(courseCounts).sort((a, b) => b.count - a.count),
      totalDocuments: allDocuments.length
    };
    return result;
  } catch (error) {
    console.error('Error fetching all documents:', error);
    return { success: false, error: error.message, data: [] };
  }
};

// Study catalogue hierarchy reads are authoritative API-only. No Firestore or
// stale-cache fallback is permitted for courses, semesters, units, or documents.
export const fetchCourses = async (forceRefresh = false) => {
  try {
    const result = await fetchResourceCollection('RESOURCES_STUDYPEDIA');
    return { success: true, data: result.data.map((item) => ({
      ...item,
      createdAtDate: convertTimestamp(item.createdAt),
      resourceCount: Number(item.resourceCount || item.documentCount || 0)
    })) };
  } catch (error) {
    console.error('Error fetching authoritative courses:', error);
    return { success: false, error: error.message, data: [] };
  }
};

export const fetchSemesters = async (courseId, forceRefresh = false) => {
  try {
    if (!courseId) return { success: false, error: 'Course ID required', data: [] };
    const result = await fetchResourceCollection(`RESOURCES_STUDYPEDIA/${courseId}/semesters`, forceRefresh);
    return { success: true, data: result.data.map((item) => ({
      ...item,
      createdAtDate: convertTimestamp(item.createdAt)
    })) };
  } catch (error) {
    console.error('Error fetching authoritative semesters:', error);
    return { success: false, error: error.message, data: [] };
  }
};

export const fetchCourseUnits = async (courseId, semesterId, forceRefresh = false) => {
  try {
    if (!courseId || !semesterId) return { success: false, error: 'Course ID and Semester ID required', data: [] };
    const result = await fetchResourceCollection(`RESOURCES_STUDYPEDIA/${courseId}/semesters/${semesterId}/courseunits`, forceRefresh);
    return { success: true, data: result.data.map((item) => ({
      ...item,
      createdAtDate: convertTimestamp(item.createdAt)
    })) };
  } catch (error) {
    console.error('Error fetching authoritative course units:', error);
    return { success: false, error: error.message, data: [] };
  }
};

export const fetchDocuments = async (courseId, semesterId, unitId) => {
  try {
    if (!courseId || !semesterId || !unitId) {
      return { success: false, error: 'Course ID, Semester ID, and Unit ID required', data: [] };
    }
    const path = `RESOURCES_STUDYPEDIA/${courseId}/semesters/${semesterId}/courseunits/${unitId}/documents`;
    const result = await fetchResourceCollection(path);
    const data = result.data.map((item) => ({
      ...item,
      fileUrl: item.fileUrl || item.filePath || item.url || '',
      status: item.status || 'free',
      courseId,
      semesterId,
      unitId,
      courseName: item.courseName || item.course || courseId,
      semesterName: item.semesterName || semesterId,
      unitName: item.unitName || item.unit || unitId,
      createdAtDate: convertTimestamp(item.createdAt)
    })).filter((item) => item.status !== 'deleted');
    return { success: true, data };
  } catch (error) {
    console.error('Error fetching authoritative documents:', error);
    return { success: false, error: error.message, data: [] };
  }
};

// Get all users
export const getAllUsers = async (forceRefresh = false) => {
  try {
    const usersRef = collection(db, 'users');
    const snapshot = await getDocs(usersRef);
    const users = snapshot.docs.map(doc => ({
      id: doc.id,
      ...doc.data()
    }));
    return { success: true, data: users };
  } catch (error) {
    console.error('Error fetching users:', error);
    return { success: false, error: error.message, data: [] };
  }
};

// Get all payments
export const getAllPayments = async (forceRefresh = false) => {
  try {
    const paymentsRef = collection(db, 'payments');
    const snapshot = await getDocs(paymentsRef);
    const payments = snapshot.docs.map(doc => ({
      id: doc.id,
      ...doc.data(),
      createdAtDate: convertTimestamp(doc.data().createdAt)
    }));
    return { success: true, data: payments };
  } catch (error) {
    console.error('Error fetching payments:', error);
    return { success: false, error: error.message, data: [] };
  }
};

// Subscribe payment to Firestore
export const approveUserSubscription = async (userId, plan, expiryDate) => {
  try {
    const userDocRef = docRef(db, 'users', userId);
    const planDetails = SUBSCRIPTION_PLANS[plan] || { label: 'Custom subscription', duration: Math.max(1, Math.ceil((expiryDate.getTime() - Date.now()) / 86400000)) };
    const durationDays = Math.max(1, Math.ceil((expiryDate.getTime() - Date.now()) / 86400000));
    await runTransaction(db, async (transaction) => {
      const userSnapshot = await transaction.get(userDocRef);
      if (!userSnapshot.exists()) throw new Error('User account not found.');
      const currentUser = userSnapshot.data();
      const currentExpiry = convertTimestamp(currentUser.subscriptionExpiry);
      if (currentUser.subscriptionApproved === true && currentExpiry && currentExpiry.getTime() > Date.now()) {
        throw new Error(`This user already has an active subscription until ${currentExpiry.toLocaleDateString()}. No second activation was applied.`);
      }
      transaction.update(userDocRef, {
        subscriptionApproved: true,
        subscriptionStatus: 'active',
        subscriptionPlan: plan,
        subscriptionExpiry: expiryDate,
        activationNoticeId: `${userId}-${Date.now()}`,
        activationNotice: {
          title: 'Your MediDocs subscription is active',
          message: `Your ${planDetails.label} subscription has been activated for ${durationDays} days, until ${expiryDate.toLocaleString()}.`,
          plan: planDetails.label,
          durationDays,
          expiresAt: expiryDate,
          createdAt: serverTimestamp(),
          read: false
        },
        updatedAt: serverTimestamp()
      });
    });
    await recordAdminAuditEvent('subscription.activated', 'user', userId, { plan });
    return { success: true };
  } catch (error) {
    console.error('Error approving subscription:', error);
    return { success: false, error: error.message };
  }
};

// Upload thumbnail to Cloudinary (free tier, no Blaze plan required)
export const uploadThumbnail = async (file, path = 'thumbnails') => {
  try {
    const cloudName = process.env.REACT_APP_CLOUDINARY_CLOUD_NAME;
    const uploadPreset = process.env.REACT_APP_CLOUDINARY_UPLOAD_PRESET;
    if (!cloudName || !uploadPreset) {
      return { success: false, error: 'Cloudinary is not configured (missing CLOUDINARY_CLOUD_NAME or UPLOAD_PRESET)' };
    }

    const formData = new FormData();
    formData.append('file', file);
    formData.append('upload_preset', uploadPreset);
    formData.append('folder', path);

    const response = await fetch(`https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/image/upload`, {
      method: 'POST',
      body: formData,
    });

    const responseText = await response.text();
    let data = {};
    try {
      data = responseText ? JSON.parse(responseText) : {};
    } catch {
      return { success: false, error: 'Cloudinary returned an unexpected response' };
    }

    if (!response.ok || !data.secure_url) {
      return { success: false, error: data.error?.message || `Cloudinary upload failed (HTTP ${response.status})` };
    }

    return { success: true, url: data.secure_url };
  } catch (error) {
    console.error('Error uploading thumbnail to Cloudinary:', error);
    return { success: false, error: error?.message || 'unknown error' };
  }
};

// Generate and save a thumbnail for a document on first view.
// Thumbnail bytes are uploaded to Cloudinary; the server persists the URL with
// Firebase Admin because client Firestore rules correctly reserve resource writes for admins.
export const generateAndSaveDocumentThumbnail = async (doc) => {
  let temporaryObjectUrl = null;
  try {
    if (!doc || doc.thumbnailUrl || doc.thumbnail || doc.thumbnailURL || doc.thumbnail_url || doc.previewUrl || doc.coverImageUrl) return { success: false, skipped: true, reason: 'already has thumbnail' };
    const documentUrl = doc.fileUrl || doc.filePath || doc.url;
    if (!documentUrl) return { success: false, error: 'no file URL' };

    const { generateThumbnail, generateTextThumbnail } = await import('../utils/thumbnailGenerator');

    let thumbResult;
    if (doc.documentFile) {
      thumbResult = await generateThumbnail(doc.documentFile, {
        title: doc.title || 'Document',
        courseId: doc.courseId,
      });
    } else {
      // Existing remote files have no browser File object, so create a branded document card.
      let ext = '';
      try {
        ext = new URL(documentUrl, window.location.origin).pathname.split('.').pop().toLowerCase();
      } catch {
        ext = String(doc.fileType || '').toLowerCase();
      }
      const fileTypeLabel = ext === 'pdf' ? 'pdf' : ext === 'doc' || ext === 'docx' ? 'doc' : ext || 'doc';
      thumbResult = await generateTextThumbnail({
        title: doc.title || 'Document',
        courseId: doc.courseId,
        fileType: fileTypeLabel,
      });
    }

    if (!thumbResult?.success || !thumbResult.file) {
      return { success: false, error: thumbResult?.error || 'thumbnail generation failed' };
    }
    temporaryObjectUrl = thumbResult.url || null;

    const uploadResult = await uploadThumbnail(thumbResult.file);
    if (!uploadResult.success || !uploadResult.url) {
      return { success: false, error: uploadResult.error || 'thumbnail upload failed' };
    }

    const docRefPath = doc.fullPath ||
      `RESOURCES_STUDYPEDIA/${doc.courseId}/semesters/${doc.semesterId}/courseunits/${doc.unitId}/documents/${doc.id}`;
    if (!docRefPath) {
      return { success: false, error: 'Document is missing its Firestore path metadata' };
    }

    const currentUser = auth?.currentUser;
    if (!currentUser) {
      return { success: false, error: 'Sign in is required to save document thumbnail metadata' };
    }
    const idToken = await currentUser.getIdToken();
    const response = await fetch('/api/resources/thumbnail', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`
      },
      body: JSON.stringify({ documentPath: docRefPath, thumbnailUrl: uploadResult.url }),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.success || !result.thumbnailUrl) {
      return { success: false, error: result.error || `Failed to save thumbnail metadata (HTTP ${response.status})` };
    }

    return { success: true, thumbnailUrl: result.thumbnailUrl, skipped: Boolean(result.skipped) };
  } catch (error) {
    console.error('[THUMBNAIL] generateAndSaveDocumentThumbnail failed:', error?.message || error);
    return { success: false, error: error?.message || 'unknown error' };
  } finally {
    if (temporaryObjectUrl && temporaryObjectUrl.startsWith('blob:')) {
      URL.revokeObjectURL(temporaryObjectUrl);
    }
  }
};

// Resolve the authoritative current object key from the Cloudflare D1 storage ledger.
export const getManagedDocumentStorageObject = async (documentPath) => {
  try {
    const currentUser = auth?.currentUser;
    if (!currentUser) return { success: false, error: 'Sign in is required to resolve managed document storage.' };
    if (!documentPath) return { success: false, error: 'A document path is required.' };
    const token = await currentUser.getIdToken();
    const params = new URLSearchParams({ documentPath });
    const response = await fetch('/api/admin/storage/document-object?' + params.toString(), {
      headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' }
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || result.success !== true || !result.key) return { success: false, error: result.error || 'Current managed storage object was not found.' };
    return result;
  } catch (error) {
    console.error('[STORAGE_RESOLVE] Could not resolve managed document object:', error?.message || error);
    return { success: false, error: error?.message || 'Unable to resolve current managed storage object.' };
  }
};

// Upload an administrator-managed document through the server-side storage regulator.
export const uploadManagedDocument = async (file, objectKey, documentPath, onProgress = () => {}, options = {}) => {
  try {
    const currentUser = auth?.currentUser;
    if (!currentUser) return { success: false, error: 'Sign in is required to upload documents.' };
    if (!file || !objectKey || (!documentPath && !options.allowUnlinkedAsset)) return { success: false, error: 'A file, object key, and document path are required.' };
    if (file.size > 50000000) return { success: false, error: 'Maximum upload size is 50 MB.' };
    const token = await currentUser.getIdToken();
    const params = new URLSearchParams({ key: objectKey });
    // Public assets such as thumbnails have their own storage keys and must not
    // be linked as a second managed document object for the source PDF path.
    if (documentPath) params.set('documentPath', documentPath);
    if (options.replaceKey) params.set('replaceKey', options.replaceKey);
    if (options.bucketId) params.set('bucketId', options.bucketId);
    if (options.visibility === 'public') params.set('visibility', 'public');
    onProgress({ percent: 0, phase: 'uploading' });
    const result = await new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('PUT', '/api/admin/storage/documents?' + params.toString());
      xhr.setRequestHeader('Authorization', 'Bearer ' + token);
      xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');
      xhr.upload.addEventListener('progress', (event) => {
        if (!event.lengthComputable || !event.total) return;
        // Reserve the final 5% for provider acceptance and the regulator's D1 commit.
        const percent = Math.min(95, Math.round((event.loaded / event.total) * 95));
        onProgress({ percent, loaded: event.loaded, total: event.total, phase: 'uploading' });
      });
      xhr.upload.addEventListener('load', () => onProgress({ percent: 95, phase: 'finalizing' }));
      xhr.addEventListener('load', () => {
        let payload = {};
        try { payload = JSON.parse(xhr.responseText || '{}'); } catch {}
        if (xhr.status < 200 || xhr.status >= 300 || payload.success !== true) {
          resolve({
            success: false,
            error: payload.error || 'Storage upload failed (HTTP ' + xhr.status + ').',
            reconciliationRequired: payload.reconciliationRequired === true
          });
          return;
        }
        resolve({ success: true, ...payload });
      });
      xhr.addEventListener('error', () => reject(new Error('Network error during document upload. Check the connection before retrying.')));
      xhr.addEventListener('abort', () => reject(new Error('Document upload was cancelled.')));
      xhr.addEventListener('timeout', () => reject(new Error('Document upload timed out.')));
      xhr.timeout = 180000;
      xhr.send(file);
    });
    return result;
  } catch (error) {
    console.error('[STORAGE_UPLOAD] Managed document upload failed:', error?.message || error);
    return { success: false, error: error?.message || 'Managed document upload failed.' };
  }
};

// Store a public preview as a separate asset in the source document's provider bucket.
// It deliberately has no document_path: the PDF already owns that unique relationship.
export const uploadManagedThumbnail = async (file, objectKey, documentPath, bucketId, onProgress = () => {}) => {
  if (!bucketId) return { success: false, error: 'The source document storage bucket is required for its thumbnail.' };
  if (!documentPath) return { success: false, error: 'The source document path is required to locate its storage bucket.' };
  return uploadManagedDocument(file, objectKey, '', onProgress, {
    bucketId,
    visibility: 'public',
    allowUnlinkedAsset: true
  });
};

// Upload document to Firebase Storage
export const uploadDocument = async (file, path = 'documents') => {
  try {
    const { ref, uploadBytes, getDownloadURL } = await import('firebase/storage');
    const { storage } = await import('../firebase');
    
    const fileName = `${path}/${Date.now()}_${file.name}`;
    const storageRef = ref(storage, fileName);
    await uploadBytes(storageRef, file);
    const downloadURL = await getDownloadURL(storageRef);
    return { success: true, url: downloadURL };
  } catch (error) {
    console.error('Error uploading document:', error);
    return { success: false, error: error.message };
  }
};

// List files from Firebase Storage
export const listStorageFiles = async (folder = '') => {
  try {
    const { ref, listAll, getDownloadURL } = await import('firebase/storage');
    const { storage } = await import('../firebase');
    
    const storageRef = ref(storage, folder);
    const result = await listAll(storageRef);
    
    const files = await Promise.all(
      result.items.map(async (item) => {
        const url = await getDownloadURL(item);
        return {
          name: item.name,
          fullPath: item.fullPath,
          url: url,
          size: item.size,
          contentType: item.contentType,
          updated: item.updated
        };
      })
    );
    
    return { success: true, files };
  } catch (error) {
    console.error('Error listing storage files:', error);
    return { success: false, error: error.message, files: [] };
  }
};

export const deleteManagedDocumentObject = async (objectKey, documentPath) => {
  try {
    const currentUser = auth?.currentUser;
    if (!currentUser) return { success: false, error: 'Sign in is required to remove stored documents.' };
    if (!objectKey || !documentPath) return { success: false, error: 'A storage key and document path are required.' };
    const token = await currentUser.getIdToken();
    const params = new URLSearchParams({ key: objectKey, documentPath });
    const response = await fetch('/api/admin/storage/documents?' + params.toString(), { method: 'DELETE', headers: { Authorization: 'Bearer ' + token } });
    const result = await response.json().catch(() => ({}));
    return response.ok && result.success === true ? result : { success: false, error: result.error || 'Storage object deletion failed.' };
  } catch (error) {
    return { success: false, error: error?.message || 'Storage object deletion failed.' };
  }
};

// Delete file from Firebase Storage
export const deleteStorageFile = async (filePath) => {
  try {
    const { ref, deleteObject } = await import('firebase/storage');
    const { storage } = await import('../firebase');
    
    const fileRef = ref(storage, filePath);
    await deleteObject(fileRef);
    return { success: true };
  } catch (error) {
    console.error('Error deleting storage file:', error);
    return { success: false, error: error.message };
  }
};

// Create folder in Firebase Storage
export const createStorageFolder = async (folderName) => {
  try {
    const { ref, uploadBytes } = await import('firebase/storage');
    const { storage } = await import('../firebase');
    
    const folderRef = ref(storage, `${folderName}/.keep`);
    const blob = new Blob([''], { type: 'text/plain' });
    await uploadBytes(folderRef, blob);
    return { success: true, message: 'Folder created successfully' };
  } catch (error) {
    console.error('Error creating folder:', error);
    return { success: false, error: error.message };
  }
};

// Decline payment

// Mark a payment approved only after the administrator has verified the incoming
// mobile-money transaction. Keep the payment record as an auditable receipt.
export const approvePayment = async (paymentId, adminEmail = '') => {
  try {
    const paymentRef = docRef(db, 'payments', paymentId);
    await updateDoc(paymentRef, {
      status: 'approved',
      reviewedAt: serverTimestamp(),
      reviewedBy: adminEmail || 'admin',
      updatedAt: serverTimestamp()
    });
    await recordAdminAuditEvent('payment.approved', 'payment', paymentId, { reviewedBy: adminEmail || 'admin' });
    return { success: true };
  } catch (error) {
    console.error('Error approving payment:', error);
    return { success: false, error: error.message };
  }
};

export const declinePayment = async (paymentId) => {
  try {
    const paymentRef = docRef(db, 'payments', paymentId);
    await runTransaction(db, async (transaction) => {
      const paymentSnapshot = await transaction.get(paymentRef);
      if (!paymentSnapshot.exists()) throw new Error('Payment record not found.');
      const payment = paymentSnapshot.data();
      if (!['pending_review', 'pending_verification', 'pending'].includes(String(payment.status || '').toLowerCase())) {
        throw new Error('This payment has already been reviewed.');
      }
      const userRef = payment.userId ? docRef(db, 'users', payment.userId) : null;
      const userSnapshot = userRef ? await transaction.get(userRef) : null;
      transaction.update(paymentRef, {
        status: 'declined',
        reviewedAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      });
      if (userSnapshot?.exists() && userSnapshot.data()?.pendingPaymentId === paymentId) {
        transaction.update(userRef, {
          pendingPaymentId: null,
          pendingPaymentReference: null,
          updatedAt: serverTimestamp()
        });
      }
    });
    await recordAdminAuditEvent('payment.declined', 'payment', paymentId);
    return { success: true };
  } catch (error) {
    console.error('Error declining payment:', error);
    return { success: false, error: error.message };
  }
};

// Update subscription expiry
export const updateSubscriptionExpiry = async (userId, expiryDate) => {
  try {
    const userDocRef = docRef(db, 'users', userId);
    await updateDoc(userDocRef, {
      subscriptionExpiry: expiryDate,
      subscriptionStatus: 'active',
      updatedAt: serverTimestamp()
    });
    await recordAdminAuditEvent('subscription.expiry_updated', 'user', userId, { expiry: String(expiryDate) });
    return { success: true };
  } catch (error) {
    console.error('Error updating subscription expiry:', error);
    return { success: false, error: error.message };
  }
};

// Get users with expiring subscriptions (within 5 days)
export const getExpiringSubscriptions = async () => {
  try {
    const now = new Date();
    const fiveDaysFromNow = new Date(now.getTime() + (5 * 24 * 60 * 60 * 1000));
    const snapshot = await getDocs(query(
      collection(db, 'users'),
      where('subscriptionApproved', '==', true),
      where('subscriptionExpiry', '>', now),
      where('subscriptionExpiry', '<=', fiveDaysFromNow),
      limit(200)
    ));
    const expiringUsers = snapshot.docs
      .map((item) => ({ id: item.id, ...item.data() }))
      .filter((user) => !(user.role === 'admin' && user.accessLevel === 'permanent'));
    return { success: true, data: expiringUsers };
  } catch (error) {
    console.error('Error fetching expiring subscriptions:', error);
    return { success: false, error: error.message, data: [] };
  }
};

// Lock only approved subscriptions whose expiry is already in the past.
// This reads the expired subset rather than downloading every user account.
export const lockExpiredSubscriptions = async () => {
  try {
    const now = new Date();
    const snapshot = await getDocs(query(
      collection(db, 'users'),
      where('subscriptionApproved', '==', true),
      where('subscriptionExpiry', '<=', now),
      limit(500)
    ));
    const expiredUsers = snapshot.docs
      .map((item) => ({ id: item.id, ...item.data() }))
      .filter((user) =>
        !(user.role === 'admin' && user.accessLevel === 'permanent') &&
        user.subscriptionStatus !== 'expired'
      );

    for (const user of expiredUsers) {
      await updateDoc(docRef(db, 'users', user.id), {
        subscriptionStatus: 'expired',
        banned: true,
        updatedAt: serverTimestamp()
      });
    }

    return { success: true, lockedCount: expiredUsers.length };
  } catch (error) {
    console.error('Error locking expired subscriptions:', error);
    return { success: false, error: error.message, lockedCount: 0 };
  }
};

// Get subscription countdown
export function getSubscriptionCountdown(user) {
  if (!user || !user.subscriptionExpiry) return null;
   
  const expiry = user.subscriptionExpiry.toDate ? user.subscriptionExpiry.toDate() : new Date(user.subscriptionExpiry);
  const now = new Date();
  const diff = expiry - now;
   
  if (diff <= 0) {
    return { text: 'Expired', days: 0, expired: true };
  }
   
  const days = Math.ceil(diff / (1000 * 60 * 60 * 24));
  const hours = Math.ceil((diff % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60));
   
  if (days > 0) {
    return { text: `${days} day${days > 1 ? 's' : ''} remaining`, days, expired: false };
  } else if (hours > 0) {
    return { text: `${hours} hour${hours > 1 ? 's' : ''} remaining`, days: 0, expired: false };
  } else {
    const minutes = Math.ceil((diff % (1000 * 60)) / (1000 * 60));
    return { text: `${minutes} min remaining`, days: 0, expired: false };
  }
}

// Submit contact form via email endpoint
export const submitContactForm = async (formData) => {
  try {
    const { name, email, subject, message } = formData;
    
    // Validate required fields
    if (!name || !email || !subject || !message) {
      return { success: false, error: 'All fields are required' };
    }
    
    // Escape HTML special characters to prevent XSS
    const escapedName = escapeHtml(name.trim());
    const escapedEmail = escapeHtml(email.trim());
    const escapedSubject = escapeHtml(subject.trim());
    const escapedMessage = escapeHtml(message.trim());
    
    // Prepare email data
    const emailData = {
      to: 'kaigwaakram123@gmail.com', // Admin email
      subject: escapedSubject,
      message: `Name: ${escapedName}\\nEmail: ${escapedEmail}\\n\\nMessage:\\n${escapedMessage}`,
      eventType: 'Contact Form Submission',
      userEmail: escapedEmail,
      userName: escapedName
    };
    
    const response = await fetch('/api/notify/email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(emailData)
    });
    
    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
return { success: false, error: errorData.message || 'Failed to send message' };
     }
     
     const data = await response.json();
     return { success: true, data };
   } catch (error) {
     console.error('Error submitting contact form:', error);
     return { success: false, error: error.message };
   }
 };

export const submitPayment = async (paymentData) => {
  try {
    const reference = String(paymentData?.reference || '').trim().replace(/\s+/g, '').toUpperCase();
    if (!paymentData?.userId || !reference) {
      return { success: false, error: 'A valid account and transaction ID are required.' };
    }
    if (reference.length > 128 || !/^[A-Z0-9._~-]+$/.test(reference) ||
        reference === '.' || reference === '..' || /^__.*__$/.test(reference)) {
      return { success: false, error: 'Enter a valid transaction ID (up to 128 characters).' };
    }
    const currentUser = auth?.currentUser;
    if (!currentUser || currentUser.uid !== paymentData.userId) {
      return { success: false, error: 'Sign in to the account submitting this payment.' };
    }
    const idToken = await currentUser.getIdToken();
    const response = await fetch('/api/payments/submit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
      body: JSON.stringify({
        reference,
        phoneNumber: paymentData.phoneNumber,
        email: paymentData.email,
        plan: paymentData.plan
      })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.success) {
      return { success: false, error: result.error || `Payment submission failed (HTTP ${response.status})` };
    }
    return { success: true, id: result.id };
  } catch (error) {
    console.error('Error submitting manual payment:', error);
    return { success: false, error: error?.message || 'Unable to submit payment for review.' };
  }
};

// Approve a payment and activate its account in one transaction. Repeated clicks,
// stale admin tabs, and concurrent reviewers cannot activate the same payment twice.
export const approvePaymentAndActivateUser = async (paymentId, userId, planKey, adminEmail = '') => {
  try {
    const plan = SUBSCRIPTION_PLANS[planKey] || SUBSCRIPTION_PLANS.monthly;
    const paymentRef = docRef(db, 'payments', paymentId);
    const userRef = docRef(db, 'users', userId);

    await runTransaction(db, async (transaction) => {
      const [paymentSnapshot, userSnapshot] = await Promise.all([
        transaction.get(paymentRef),
        transaction.get(userRef)
      ]);

      if (!paymentSnapshot.exists()) throw new Error('Payment record not found.');
      if (!userSnapshot.exists()) throw new Error('User account not found.');

      const payment = paymentSnapshot.data();
      if (!['pending_review', 'pending_verification', 'pending'].includes(String(payment.status || '').toLowerCase())) {
        throw new Error('This payment has already been reviewed and cannot be approved again.');
      }
      if (payment.userId !== userId) {
        throw new Error('The payment account does not match the account selected for activation.');
      }

      const user = userSnapshot.data();
      const currentExpiry = convertTimestamp(user.subscriptionExpiry);
      if (user.subscriptionApproved === true && currentExpiry && currentExpiry.getTime() > Date.now()) {
        throw new Error(`This user already has an active subscription until ${currentExpiry.toLocaleDateString()}. No second activation was applied.`);
      }

      const expiry = new Date();
      expiry.setDate(expiry.getDate() + plan.duration);
      const durationDays = plan.duration;
      const activationId = `${userId}-${paymentId}`;

      transaction.update(userRef, {
        subscriptionApproved: true,
        subscriptionStatus: 'active',
        subscriptionPlan: planKey in SUBSCRIPTION_PLANS ? planKey : 'monthly',
        subscriptionExpiry: expiry,
        activationNoticeId: activationId,
        activationNotice: {
          title: 'Your MediDocs subscription is active',
          message: `Your ${plan.label} subscription has been activated for ${durationDays} days, until ${expiry.toLocaleString()}.`,
          plan: plan.label,
          durationDays,
          expiresAt: expiry,
          createdAt: serverTimestamp(),
          read: false
        },
        lastPaymentReference: payment.reference || paymentId,
        lastPaymentAt: serverTimestamp(),
        pendingPaymentId: null,
        pendingPaymentReference: null,
        updatedAt: serverTimestamp()
      });

      transaction.update(paymentRef, {
        status: 'approved',
        approvedAt: serverTimestamp(),
        approvedUserId: userId,
        reviewedAt: serverTimestamp(),
        reviewedBy: adminEmail || 'admin',
        updatedAt: serverTimestamp()
      });
    });

    await recordAdminAuditEvent('payment.approved', 'payment', paymentId, { userId, plan: planKey });
    await recordAdminAuditEvent('subscription.activated', 'user', userId, { plan: planKey });
    return { success: true };
  } catch (error) {
    console.error('Error approving payment and activating user:', error);
    return { success: false, error: error.message };
  }
};
