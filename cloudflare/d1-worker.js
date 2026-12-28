const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
});

const isPlainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

function documentParts(path) {
  if (typeof path !== "string" || path.length > 1500) throw new Error("Invalid document path");
  const parts = path.split("/").filter(Boolean);
  if (parts.length < 2 || parts.length % 2 !== 0 || parts.some((part) => part === "." || part === "..")) {
    throw new Error("A document path must contain alternating collection and document IDs");
  }
  return {
    path: parts.join("/"),
    collectionName: parts[parts.length - 2],
    documentId: parts[parts.length - 1],
    parentPath: parts.slice(0, -2).join("/")
  };
}

function parseRow(row) {
  if (!row) return null;
  let data = {};
  try { data = JSON.parse(row.data_json); } catch { data = {}; }
  return {
    id: row.document_id,
    path: row.path,
    collectionName: row.collection_name,
    parentPath: row.parent_path,
    data,
    createdAt: row.created_at_ms,
    updatedAt: row.updated_at_ms
  };
}

function authorized(request, env) {
  const expected = env.MEDIDOCS_D1_SECRET;
  const supplied = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!expected || supplied.length !== expected.length) return false;
  let mismatch = 0;
  for (let i = 0; i < expected.length; i += 1) mismatch |= expected.charCodeAt(i) ^ supplied.charCodeAt(i);
  return mismatch === 0;
}

async function handle(request, env) {
  const url = new URL(request.url);
  if (request.method === "GET" && url.pathname === "/health") {
    return json({ success: true, service: "medidocs-d1", database: Boolean(env.MEDIDOCS_DB) });
  }
  if (!authorized(request, env)) return json({ success: false, error: "Unauthorized" }, 401);
  if (request.method !== "POST") return json({ success: false, error: "Method not allowed" }, 405);
  if (!env.MEDIDOCS_DB) return json({ success: false, error: "D1 binding is missing" }, 503);

  try {
    if (request.method === "POST" && url.pathname === "/v1/health") {
      const probe = await env.MEDIDOCS_DB.prepare("SELECT 1 AS ok").first();
      return json({ success: true, database: probe?.ok === 1 });
    }
  } catch {
    return json({ success: false, error: "D1 health check failed" }, 503);
  }

  let body;
  try { body = await request.json(); } catch { return json({ success: false, error: "Invalid JSON body" }, 400); }

  try {
    if (url.pathname === "/v1/documents/counts") {
      const rows = await env.MEDIDOCS_DB.prepare(
        "SELECT collection_name, COUNT(*) AS document_count FROM firestore_documents GROUP BY collection_name ORDER BY collection_name"
      ).all();
      const total = await env.MEDIDOCS_DB.prepare(
        "SELECT COUNT(*) AS document_count FROM firestore_documents"
      ).first();
      return json({
        success: true,
        total: Number(total?.document_count || 0),
        collections: (rows.results || []).map((row) => ({
          collectionName: row.collection_name,
          count: Number(row.document_count || 0)
        }))
      });
    }

    if (url.pathname === "/v1/documents/get") {
      const { path } = documentParts(body.path);
      const row = await env.MEDIDOCS_DB.prepare(
        "SELECT path, collection_name, document_id, parent_path, data_json, created_at_ms, updated_at_ms FROM firestore_documents WHERE path = ?1 LIMIT 1"
      ).bind(path).first();
      return json({ success: true, document: parseRow(row) });
    }

    if (url.pathname === "/v1/documents/list" || url.pathname === "/v1/documents/query" || url.pathname === "/v1/documents/group") {
      const collectionName = String(body.collectionName || "");
      const isCollectionGroup = url.pathname.endsWith("/group");
      const parentPath = String(body.parentPath || "").replace(/^\/+|\/+$/g, "");
      if (!/^[A-Za-z0-9_-]{1,180}$/.test(collectionName) || parentPath.length > 1300) {
        return json({ success: false, error: "Invalid collection selector" }, 400);
      }
      const filters = url.pathname.endsWith("/query") ? (Array.isArray(body.filters) ? body.filters : []) : [];
      if (filters.length > 10) return json({ success: false, error: "Too many filters" }, 400);
      const clauses = isCollectionGroup ? ["collection_name = ?1"] : ["collection_name = ?1", "parent_path = ?2"];
      const params = isCollectionGroup ? [collectionName] : [collectionName, parentPath];
      for (const filter of filters) {
        if (!filter || typeof filter.field !== "string" || !/^[A-Za-z0-9_.-]{1,120}$/.test(filter.field)) {
          return json({ success: false, error: "Invalid filter" }, 400);
        }
        const operator = filter.op || "==";
        const sqlOperator = ({ "==": "=", "!=": "!=", ">": ">", ">=": ">=", "<": "<", "<=": "<=" })[operator];
        if (!sqlOperator) return json({ success: false, error: "Unsupported filter operator" }, 400);
        params.push("$." + filter.field.split(".").join("."));
        const pathParameter = "?" + params.length;
        params.push(filter.value === undefined ? null : filter.value);
        clauses.push("json_extract(data_json, " + pathParameter + ") " + sqlOperator + " ?" + params.length);
      }
      const limit = Math.max(1, Math.min(1000, Number(body.limit) || 100));
      const offset = Math.max(0, Math.min(10000000, Number(body.offset) || 0));
      params.push(limit);
      const limitParameter = params.length;
      params.push(offset);
      const offsetParameter = params.length;
      const rows = await env.MEDIDOCS_DB.prepare(
        "SELECT path, collection_name, document_id, parent_path, data_json, created_at_ms, updated_at_ms FROM firestore_documents WHERE " +
        clauses.join(" AND ") + " ORDER BY path ASC LIMIT ?" + limitParameter + " OFFSET ?" + offsetParameter
      ).bind(...params).all();
      return json({ success: true, documents: (rows.results || []).map(parseRow), count: rows.results?.length || 0 });
    }

    if (url.pathname === "/v1/payments/submit") {
      const userId = String(body.userId || "");
      const reference = String(body.reference || "");
      if (!/^[A-Za-z0-9:_-]{1,160}$/.test(userId) ||
          !/^[A-Z0-9._~-]{1,128}$/.test(reference) ||
          reference === "." || reference === ".." || /^__.*__$/.test(reference) ||
          !isPlainObject(body.payment) || body.payment.userId !== userId ||
          body.payment.reference !== reference) {
        return json({ success: false, error: "Invalid payment submission" }, 400);
      }
      const now = Date.now();
      const nowIso = new Date(now).toISOString();
      const submissionMarker = crypto.randomUUID();
      const paymentData = { ...body.payment, d1SubmissionMarker: submissionMarker };
      const paymentPath = "payments/" + reference;
      const userPath = "users/" + userId;
      const insert = env.MEDIDOCS_DB.prepare(
        "INSERT INTO firestore_documents (path, collection_name, document_id, parent_path, data_json, created_at_ms, updated_at_ms, migrated_at_ms) " +
        "SELECT ?1, 'payments', ?2, '', ?3, ?4, ?4, ?4 WHERE EXISTS (" +
        "SELECT 1 FROM firestore_documents u WHERE u.path = ?5 " +
        "AND COALESCE(json_extract(u.data_json, '$.pendingPaymentId'), '') IN ('', ?6) " +
        "AND NOT (COALESCE(json_extract(u.data_json, '$.subscriptionApproved'), 0) = 1 AND (" +
        "json_extract(u.data_json, '$.subscriptionExpiry') > ?7 OR " +
        "COALESCE(json_extract(u.data_json, '$.subscriptionExpiry.seconds'), json_extract(u.data_json, '$.subscriptionExpiry._seconds'), 0) * 1000 > ?8))" +
        ") AND NOT EXISTS (SELECT 1 FROM firestore_documents p WHERE p.collection_name = 'payments' " +
        "AND json_extract(p.data_json, '$.userId') = ?9 AND p.path <> ?10 " +
        "AND lower(COALESCE(json_extract(p.data_json, '$.status'), '')) IN ('pending_review', 'pending_verification', 'pending')) " +
        "AND NOT EXISTS (SELECT 1 FROM firestore_documents p WHERE p.collection_name = 'payments' AND p.path <> ?10 " +
        "AND (json_extract(p.data_json, '$.referenceNormalized') = ?11 OR json_extract(p.data_json, '$.reference') = ?11)) " +
        "ON CONFLICT(path) DO NOTHING"
      ).bind(paymentPath, reference, JSON.stringify(paymentData), now, userPath, reference, nowIso, now, userId, paymentPath, reference);
      const userPatch = JSON.stringify({
        pendingPaymentId: reference,
        pendingPaymentReference: reference,
        updatedAt: nowIso
      });
      const updateUser = env.MEDIDOCS_DB.prepare(
        "UPDATE firestore_documents SET data_json = json_patch(data_json, json(?1)), updated_at_ms = ?2 " +
        "WHERE path = ?3 AND EXISTS (SELECT 1 FROM firestore_documents p WHERE p.path = ?4 " +
        "AND json_extract(p.data_json, '$.userId') = ?5 " +
        "AND json_extract(p.data_json, '$.d1SubmissionMarker') = ?6 " +
        "AND lower(COALESCE(json_extract(p.data_json, '$.status'), '')) IN ('pending_review', 'pending_verification', 'pending'))"
      ).bind(userPatch, now, userPath, paymentPath, userId, submissionMarker);
      const results = await env.MEDIDOCS_DB.batch([insert, updateUser]);
      if ((results[1]?.meta?.changes || 0) < 1) {
        return json({ success: false, error: "Payment reference is duplicate, another payment is pending, or the account is already active" }, 409);
      }
      return json({ success: true, id: reference }, 201);
    }

    if (url.pathname === "/v1/payments/approve") {
      const paymentId = String(body.paymentId || "");
      const userId = String(body.userId || "");
      const activationId = String(body.activationId || "");
      if (!/^[A-Za-z0-9._~-]{1,128}$/.test(paymentId) ||
          !/^[A-Za-z0-9:_-]{1,160}$/.test(userId) ||
          !/^[A-Za-z0-9:_-]{1,220}$/.test(activationId) ||
          !isPlainObject(body.paymentPatch) || !isPlainObject(body.userPatch) ||
          body.paymentPatch.activationId !== activationId ||
          body.paymentPatch.approvedUserId !== userId) {
        return json({ success: false, error: "Invalid payment approval" }, 400);
      }
      const now = Date.now();
      const nowIso = new Date(now).toISOString();
      const paymentPath = "payments/" + paymentId;
      const userPath = "users/" + userId;
      const updatePayment = env.MEDIDOCS_DB.prepare(
        "UPDATE firestore_documents SET data_json = json_patch(data_json, json(?1)), updated_at_ms = ?2 " +
        "WHERE path = ?3 AND lower(COALESCE(json_extract(data_json, '$.status'), '')) " +
        "IN ('pending_review', 'pending_verification', 'pending') " +
        "AND json_extract(data_json, '$.userId') = ?4 AND EXISTS (" +
        "SELECT 1 FROM firestore_documents u WHERE u.path = ?5 " +
        "AND NOT (COALESCE(json_extract(u.data_json, '$.subscriptionApproved'), 0) = 1 AND (" +
        "json_extract(u.data_json, '$.subscriptionExpiry') > ?6 OR " +
        "COALESCE(json_extract(u.data_json, '$.subscriptionExpiry.seconds'), json_extract(u.data_json, '$.subscriptionExpiry._seconds'), 0) * 1000 > ?7)))"
      ).bind(JSON.stringify(body.paymentPatch), now, paymentPath, userId, userPath, nowIso, now);
      const updateUser = env.MEDIDOCS_DB.prepare(
        "UPDATE firestore_documents SET data_json = json_patch(data_json, json(?1)), updated_at_ms = ?2 " +
        "WHERE path = ?3 AND EXISTS (SELECT 1 FROM firestore_documents p WHERE p.path = ?4 " +
        "AND json_extract(p.data_json, '$.status') = 'approved' " +
        "AND json_extract(p.data_json, '$.activationId') = ?5 " +
        "AND json_extract(p.data_json, '$.approvedUserId') = ?6)"
      ).bind(JSON.stringify(body.userPatch), now, userPath, paymentPath, activationId, userId);
      const results = await env.MEDIDOCS_DB.batch([updatePayment, updateUser]);
      if ((results[0]?.meta?.changes || 0) < 1 || (results[1]?.meta?.changes || 0) < 1) {
        return json({ success: false, error: "Payment is not pending, the user does not match, or the subscription is already active" }, 409);
      }
      return json({ success: true });
    }

    if (url.pathname === "/v1/payments/decline") {
      const paymentId = String(body.paymentId || "");
      if (!/^[A-Za-z0-9._~-]{1,128}$/.test(paymentId) || !isPlainObject(body.paymentPatch)) {
        return json({ success: false, error: "Invalid payment decline" }, 400);
      }
      const now = Date.now();
      const paymentPath = "payments/" + paymentId;
      const updatePayment = env.MEDIDOCS_DB.prepare(
        "UPDATE firestore_documents SET data_json = json_patch(data_json, json(?1)), updated_at_ms = ?2 " +
        "WHERE path = ?3 AND lower(COALESCE(json_extract(data_json, '$.status'), '')) " +
        "IN ('pending_review', 'pending_verification', 'pending')"
      ).bind(JSON.stringify(body.paymentPatch), now, paymentPath);
      const updateUser = env.MEDIDOCS_DB.prepare(
        "UPDATE firestore_documents SET data_json = json_remove(json_set(data_json, '$.updatedAt', ?1), " +
        "'$.pendingPaymentId', '$.pendingPaymentReference'), updated_at_ms = ?2 " +
        "WHERE path = (SELECT 'users/' || json_extract(p.data_json, '$.userId') FROM firestore_documents p WHERE p.path = ?3) " +
        "AND json_extract(data_json, '$.pendingPaymentId') = ?4"
      ).bind(new Date(now).toISOString(), now, paymentPath, paymentId);
      const results = await env.MEDIDOCS_DB.batch([updatePayment, updateUser]);
      if ((results[0]?.meta?.changes || 0) < 1) {
        return json({ success: false, error: "Payment is not awaiting review" }, 409);
      }
      return json({ success: true });
    }

    if (url.pathname === "/v1/documents/access") {
      const parts = documentParts(body.documentPath);
      const segments = parts.path.split("/");
      if (segments.length !== 8 || segments[0] !== "RESOURCES_STUDYPEDIA" ||
          segments[2] !== "semesters" || segments[4] !== "courseunits" ||
          segments[6] !== "documents") {
        return json({ success: false, error: "Invalid resource document path" }, 400);
      }
      const documentRow = await env.MEDIDOCS_DB.prepare(
        "SELECT path, collection_name, document_id, parent_path, data_json, created_at_ms, updated_at_ms FROM firestore_documents WHERE path = ?1 LIMIT 1"
      ).bind(parts.path).first();
      if (!documentRow) return json({ success: false, error: "This document is no longer available." }, 404);
      const document = parseRow(documentRow);
      const documentData = document.data || {};
      if (String(documentData.status || "").toLowerCase() === "deleted") {
        return json({ success: false, error: "This document is no longer available." }, 404);
      }
      if (body.isAdmin === true) return json({ success: true, document });

      const userId = String(body.userId || "");
      const accessId = String(body.accessId || "");
      const accessToken = String(body.accessToken || "");
      if (!/^[A-Za-z0-9:_-]{1,160}$/.test(userId) ||
          !/^[a-f0-9]{64}$/i.test(accessId) ||
          !/^[a-f0-9]{32}$/i.test(accessToken)) {
        return json({ success: false, error: "Invalid document access identity" }, 400);
      }
      const userPath = "users/" + userId;
      const userRow = await env.MEDIDOCS_DB.prepare(
        "SELECT data_json FROM firestore_documents WHERE path = ?1 LIMIT 1"
      ).bind(userPath).first();
      if (!userRow) {
        return json({ success: false, error: "Your MediDocs account profile could not be verified." }, 403);
      }
      let profile = {};
      try { profile = JSON.parse(userRow.data_json || "{}"); } catch { profile = {}; }
      if (profile.banned === true) {
        return json({ success: false, error: "This account is not permitted to access documents." }, 403);
      }
      const now = Date.now();
      const rawExpiry = profile.subscriptionExpiry;
      let expiryMs = 0;
      if (typeof rawExpiry === "string") expiryMs = Date.parse(rawExpiry) || 0;
      else if (typeof rawExpiry === "number") expiryMs = rawExpiry < 1e12 ? rawExpiry * 1000 : rawExpiry;
      else if (rawExpiry && typeof rawExpiry === "object") {
        const seconds = Number(rawExpiry.seconds ?? rawExpiry._seconds);
        if (Number.isFinite(seconds)) expiryMs = seconds * 1000;
      }
      const hasActiveSubscription = profile.subscriptionApproved === true &&
        profile.subscriptionStatus === "active" &&
        (!rawExpiry || expiryMs > now);
      const isPremium = String(documentData.status || "free").toLowerCase() === "premium";
      if (isPremium && !hasActiveSubscription) {
        return json({ success: false, error: "An active subscription is required for this premium document." }, 403);
      }
      if (hasActiveSubscription) return json({ success: true, document });

      const accessPath = userPath + "/freeDocumentViews/" + accessId;
      const previousAccess = await env.MEDIDOCS_DB.prepare(
        "SELECT path FROM firestore_documents WHERE path = ?1 LIMIT 1"
      ).bind(accessPath).first();
      if (previousAccess) return json({ success: true, document });

      const freeViewCount = Math.max(0, Number(profile.freeDocumentViewCount) || 0);
      if (freeViewCount >= 3) {
        return json({ success: false, error: "Your three free document views have been used. An active subscription is required to continue.", limitReached: true }, 429);
      }
      const nowIso = new Date(now).toISOString();
      const accessData = JSON.stringify({ documentPath: parts.path, viewedAt: nowIso, accessToken });
      const insertAccess = env.MEDIDOCS_DB.prepare(
        "INSERT INTO firestore_documents (path, collection_name, document_id, parent_path, data_json, created_at_ms, updated_at_ms, migrated_at_ms) " +
        "SELECT ?1, 'freeDocumentViews', ?2, ?3, ?4, ?5, ?5, ?5 " +
        "WHERE EXISTS (SELECT 1 FROM firestore_documents u WHERE u.path = ?6 AND COALESCE(json_extract(u.data_json, '$.freeDocumentViewCount'), 0) < 3) " +
        "ON CONFLICT(path) DO NOTHING"
      ).bind(accessPath, accessId, userPath, accessData, now, userPath);
      const incrementUser = env.MEDIDOCS_DB.prepare(
        "UPDATE firestore_documents SET data_json = json_set(data_json, " +
        "'$.freeDocumentViewCount', COALESCE(json_extract(data_json, '$.freeDocumentViewCount'), 0) + 1, " +
        "'$.freeDocumentLastViewedAt', ?1, '$.updatedAt', ?1), updated_at_ms = ?2 " +
        "WHERE path = ?3 AND COALESCE(json_extract(data_json, '$.freeDocumentViewCount'), 0) < 3 " +
        "AND EXISTS (SELECT 1 FROM firestore_documents a WHERE a.path = ?4 AND json_extract(a.data_json, '$.accessToken') = ?5)"
      ).bind(nowIso, now, userPath, accessPath, accessToken);
      await env.MEDIDOCS_DB.batch([insertAccess, incrementUser]);
      const accessAfter = await env.MEDIDOCS_DB.prepare(
        "SELECT path FROM firestore_documents WHERE path = ?1 LIMIT 1"
      ).bind(accessPath).first();
      if (!accessAfter) {
        return json({ success: false, error: "Your three free document views have been used. An active subscription is required to continue.", limitReached: true }, 429);
      }
      return json({ success: true, document });
    }

    if (url.pathname === "/v1/activity/session") {
      const userId = String(body.userId || "");
      const sessionId = String(body.sessionId || "");
      const action = String(body.action || "");
      if (!/^[A-Za-z0-9:_-]{1,160}$/.test(userId) ||
          !/^[A-Za-z0-9_-]{1,100}$/.test(sessionId) ||
          !["start", "heartbeat", "end"].includes(action)) {
        return json({ success: false, error: "Invalid session activity payload" }, 400);
      }
      const now = Date.now();
      const nowIso = new Date(now).toISOString();
      const path = "userActivitySessions/" + userId + "_" + sessionId;
      if (action === "start") {
        if (!isPlainObject(body.identity)) return json({ success: false, error: "Session identity is required" }, 400);
        const data = {
          ...body.identity,
          uid: userId,
          sessionId,
          startedAt: nowIso,
          lastSeenAt: nowIso,
          lastSeenAtMs: now,
          endedAt: null,
          activeSeconds: 0,
          status: "active",
          userAgent: String(body.userAgent || "").slice(0, 240)
        };
        await env.MEDIDOCS_DB.prepare(
          "INSERT INTO firestore_documents (path, collection_name, document_id, parent_path, data_json, created_at_ms, updated_at_ms, migrated_at_ms) " +
          "VALUES (?1, 'userActivitySessions', ?2, '', ?3, ?4, ?4, ?4) " +
          "ON CONFLICT(path) DO UPDATE SET data_json = excluded.data_json, updated_at_ms = excluded.updated_at_ms"
        ).bind(path, userId + "_" + sessionId, JSON.stringify(data), now).run();
        return json({ success: true });
      }
      const result = await env.MEDIDOCS_DB.prepare(
        "UPDATE firestore_documents SET data_json = json_set(data_json, " +
        "'$.lastSeenAt', ?1, '$.lastSeenAtMs', ?2, " +
        "'$.activeSeconds', COALESCE(json_extract(data_json, '$.activeSeconds'), 0) + " +
        "MIN(90, MAX(0, CAST((?2 - COALESCE(CAST(json_extract(data_json, '$.lastSeenAtMs') AS INTEGER), ?2)) / 1000 AS INTEGER))), " +
        "'$.status', ?3, '$.endedAt', CASE WHEN ?4 = 1 THEN ?1 ELSE json_extract(data_json, '$.endedAt') END), " +
        "updated_at_ms = ?2 WHERE path = ?5 AND json_extract(data_json, '$.endedAt') IS NULL"
      ).bind(nowIso, now, action === "end" ? "ended" : "active", action === "end" ? 1 : 0, path).run();
      if ((result.meta?.changes || 0) > 0) return json({ success: true });
      const existing = await env.MEDIDOCS_DB.prepare(
        "SELECT json_extract(data_json, '$.endedAt') AS ended_at FROM firestore_documents WHERE path = ?1"
      ).bind(path).first();
      if (!existing) return json({ success: false, error: "Session not found" }, 404);
      return json({ success: true, closed: Boolean(existing.ended_at) });
    }

    if (url.pathname === "/v1/activity/document-progress") {
      const userId = String(body.userId || "");
      const sessionId = String(body.sessionId || "");
      const documentId = String(body.documentId || "").slice(0, 500);
      const safeDocId = String(body.safeDocId || "");
      const seconds = Math.max(0, Math.min(90, Math.floor(Number(body.seconds) || 0)));
      if (!/^[A-Za-z0-9:_-]{1,160}$/.test(userId) ||
          !/^[A-Za-z0-9_-]{1,100}$/.test(sessionId) ||
          !/^[a-f0-9]{64}$/i.test(safeDocId) || !documentId || !seconds) {
        return json({ success: false, error: "Invalid document activity payload" }, 400);
      }
      const now = Date.now();
      const nowIso = new Date(now).toISOString();
      const sessionPath = "userActivitySessions/" + userId + "_" + sessionId;
      const path = sessionPath + "/documents/" + safeDocId;
      const data = {
        documentId,
        title: String(body.title || "Untitled document").slice(0, 240),
        courseName: String(body.courseName || "").slice(0, 160),
        seconds,
        lastReadAt: nowIso
      };
      await env.MEDIDOCS_DB.prepare(
        "INSERT INTO firestore_documents (path, collection_name, document_id, parent_path, data_json, created_at_ms, updated_at_ms, migrated_at_ms) " +
        "VALUES (?1, 'documents', ?2, ?3, ?4, ?5, ?5, ?5) " +
        "ON CONFLICT(path) DO UPDATE SET data_json = json_set(firestore_documents.data_json, " +
        "'$.seconds', COALESCE(json_extract(firestore_documents.data_json, '$.seconds'), 0) + ?6, " +
        "'$.title', ?7, '$.courseName', ?8, '$.lastReadAt', ?9), updated_at_ms = excluded.updated_at_ms"
      ).bind(path, safeDocId, sessionPath, JSON.stringify(data), now, seconds, data.title, data.courseName, nowIso).run();
      return json({ success: true });
    }

    if (url.pathname === "/v1/study/time") {
      const userId = String(body.userId || "");
      const seconds = Math.max(0, Math.min(3600, Math.floor(Number(body.seconds) || 0)));
      const wholeMinutes = Math.max(0, Math.min(60, Math.floor(Number(body.wholeMinutes) || 0)));
      const dateKey = String(body.dateKey || "");
      const status = body.status === "away" ? "away" : "active";
      if (!/^[A-Za-z0-9:_-]{1,160}$/.test(userId) ||
          seconds < 1 || !/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) {
        return json({ success: false, error: "Invalid study-time payload" }, 400);
      }
      const now = Date.now();
      const nowIso = new Date(now).toISOString();
      const path = "userStudyData/" + userId;
      const dailyPath = '$.dailyStudySeconds."' + dateKey + '"';
      const lastDateExpr = "COALESCE(json_extract(data_json, '$.lastStudyDateKey'), date(json_extract(data_json, '$.lastStudyDate')), " +
        "date(CAST(json_extract(data_json, '$.lastStudyDate.seconds') AS INTEGER), 'unixepoch'), " +
        "date(CAST(json_extract(data_json, '$.lastStudyDate._seconds') AS INTEGER), 'unixepoch'))";
      const streakExpr = "CASE WHEN " + lastDateExpr + " = date(?10) " +
        "THEN MAX(COALESCE(json_extract(data_json, '$.currentStreak'), 0), 1) " +
        "WHEN " + lastDateExpr + " = date(?10, '-1 day') " +
        "THEN COALESCE(json_extract(data_json, '$.currentStreak'), 0) + 1 ELSE 1 END";
      const initial = {
        currentStreak: 1,
        longestStreak: 1,
        lastStudyDate: nowIso,
        lastStudyDateKey: dateKey,
        lastStudyAt: nowIso,
        totalStudyTime: wholeMinutes,
        totalStudySeconds: seconds,
        dailyStudySeconds: { [dateKey]: seconds },
        studyStatus: status,
        updatedAt: nowIso
      };
      const statement = env.MEDIDOCS_DB.prepare(
        "INSERT INTO firestore_documents (path, collection_name, document_id, parent_path, data_json, created_at_ms, updated_at_ms, migrated_at_ms) " +
        "VALUES (?1, 'userStudyData', ?2, '', ?3, ?4, ?4, ?4) " +
        "ON CONFLICT(path) DO UPDATE SET data_json = json_set(" +
        "json_set(data_json, '$.dailyStudySeconds', json(COALESCE(json_extract(data_json, '$.dailyStudySeconds'), '{}'))), " +
        "?5, COALESCE(json_extract(data_json, ?5), 0) + ?6, " +
        "'$.totalStudySeconds', COALESCE(json_extract(data_json, '$.totalStudySeconds'), 0) + ?6, " +
        "'$.totalStudyTime', COALESCE(json_extract(data_json, '$.totalStudyTime'), 0) + ?7, " +
        "'$.currentStreak', " + streakExpr + ", " +
        "'$.longestStreak', MAX(COALESCE(json_extract(data_json, '$.longestStreak'), 0), " + streakExpr + "), " +
        "'$.lastStudyDate', ?9, '$.lastStudyDateKey', ?10, '$.lastStudyAt', ?9, '$.studyStatus', ?8, '$.updatedAt', ?9), " +
        "updated_at_ms = ?4"
      ).bind(path, userId, JSON.stringify(initial), now, dailyPath, seconds, wholeMinutes, status, nowIso, dateKey);
      await statement.run();
      const updatedRow = await env.MEDIDOCS_DB.prepare(
        "SELECT data_json FROM firestore_documents WHERE path = ?1 LIMIT 1"
      ).bind(path).first();
      let updatedData = {};
      try { updatedData = JSON.parse(updatedRow?.data_json || "{}"); } catch { updatedData = {}; }
      return json({
        success: true,
        currentStreak: Number(updatedData.currentStreak) || 0,
        longestStreak: Number(updatedData.longestStreak) || 0,
        totalStudySeconds: Number(updatedData.totalStudySeconds) || 0
      });
    }

    if (url.pathname === "/v1/study/document-event") {
      const userId = String(body.userId || "");
      const documentId = String(body.documentId || "").slice(0, 500);
      const statId = String(body.statId || "");
      const eventType = String(body.eventType || "");
      const metadata = isPlainObject(body.metadata) ? body.metadata : {};
      if (!/^[A-Za-z0-9:_-]{1,160}$/.test(userId) ||
          !documentId || !statId || statId.length > 1200 || statId.includes("/") ||
          statId === "." || statId === ".." ||
          !["view", "download", "progress"].includes(eventType) ||
          JSON.stringify(metadata).length > 5000) {
        return json({ success: false, error: "Invalid study document event" }, 400);
      }
      const seconds = Math.max(0, Math.min(90, Math.floor(Number(body.seconds) || 0)));
      if (eventType === "progress" && seconds < 1 && body.progressPercent == null) {
        return json({ success: false, error: "Progress seconds or a progress percentage is required" }, 400);
      }
      const progressPercent = body.progressPercent == null
        ? null
        : Math.max(0, Math.min(100, Number(body.progressPercent) || 0));
      const now = Date.now();
      const nowIso = new Date(now).toISOString();
      const userPath = "userStudyData/" + userId;
      const statPath = "users/" + userId + "/documentStats/" + statId;
      const userInitial = JSON.stringify({ documentsViewed: 0, documentsDownloaded: 0, totalDocumentViews: 0, totalDocumentStudySeconds: 0 });
      const statInitial = {
        documentId,
        viewed: false,
        views: 0,
        downloads: 0,
        totalSeconds: 0,
        ...metadata
      };
      const insertUser = env.MEDIDOCS_DB.prepare(
        "INSERT INTO firestore_documents (path, collection_name, document_id, parent_path, data_json, created_at_ms, updated_at_ms, migrated_at_ms) " +
        "VALUES (?1, 'userStudyData', ?2, '', ?3, ?4, ?4, ?4) ON CONFLICT(path) DO NOTHING"
      ).bind(userPath, userId, userInitial, now);
      const insertStat = env.MEDIDOCS_DB.prepare(
        "INSERT INTO firestore_documents (path, collection_name, document_id, parent_path, data_json, created_at_ms, updated_at_ms, migrated_at_ms) " +
        "VALUES (?1, 'documentStats', ?2, ?3, ?4, ?5, ?5, ?5) ON CONFLICT(path) DO NOTHING"
      ).bind(statPath, statId, "users/" + userId, JSON.stringify(statInitial), now);

      if (eventType === "view") {
        const viewToken = String(body.viewToken || "");
        if (!/^[a-f0-9]{32}$/i.test(viewToken)) return json({ success: false, error: "Invalid view token" }, 400);
        const setFirstViewToken = env.MEDIDOCS_DB.prepare(
          "UPDATE firestore_documents SET data_json = json_set(data_json, '$.viewToken', ?1) " +
          "WHERE path = ?2 AND COALESCE(json_extract(data_json, '$.viewed'), 0) != 1"
        ).bind(viewToken, statPath);
        const updateUser = env.MEDIDOCS_DB.prepare(
          "UPDATE firestore_documents SET data_json = json_set(data_json, " +
          "'$.documentsViewed', COALESCE(json_extract(data_json, '$.documentsViewed'), 0) + " +
          "CASE WHEN EXISTS (SELECT 1 FROM firestore_documents s WHERE s.path = ?1 AND json_extract(s.data_json, '$.viewToken') = ?2) THEN 1 ELSE 0 END, " +
          "'$.totalDocumentViews', COALESCE(json_extract(data_json, '$.totalDocumentViews'), 0) + 1, " +
          "'$.lastDocumentViewedId', ?3, '$.lastDocumentViewedAt', ?4, '$.updatedAt', ?4), updated_at_ms = ?5 WHERE path = ?6"
        ).bind(statPath, viewToken, documentId, nowIso, now, userPath);
        const updateStat = env.MEDIDOCS_DB.prepare(
          "UPDATE firestore_documents SET data_json = json_remove(json_patch(" +
          "json_set(data_json, '$.views', COALESCE(json_extract(data_json, '$.views'), 0) + 1), json(?1)), '$.viewToken'), " +
          "updated_at_ms = ?2 WHERE path = ?3"
        ).bind(JSON.stringify({ ...metadata, viewed: true, lastViewedAt: nowIso }), now, statPath);
        const results = await env.MEDIDOCS_DB.batch([insertUser, insertStat, setFirstViewToken, updateUser, updateStat]);
        return json({ success: true, newlyViewed: (results[2]?.meta?.changes || 0) > 0 });
      }

      if (eventType === "download") {
        const updateStat = env.MEDIDOCS_DB.prepare(
          "UPDATE firestore_documents SET data_json = json_patch(json_set(data_json, " +
          "'$.downloads', COALESCE(json_extract(data_json, '$.downloads'), 0) + 1), json(?1)), updated_at_ms = ?2 WHERE path = ?3"
        ).bind(JSON.stringify({ ...metadata, lastDownloadedAt: nowIso }), now, statPath);
        const updateUser = env.MEDIDOCS_DB.prepare(
          "UPDATE firestore_documents SET data_json = json_set(data_json, " +
          "'$.documentsDownloaded', COALESCE(json_extract(data_json, '$.documentsDownloaded'), 0) + 1, " +
          "'$.lastDocumentDownloadedId', ?1, '$.lastDocumentDownloadedAt', ?2, '$.updatedAt', ?2), updated_at_ms = ?3 WHERE path = ?4"
        ).bind(documentId, nowIso, now, userPath);
        await env.MEDIDOCS_DB.batch([insertUser, insertStat, updateStat, updateUser]);
        return json({ success: true });
      }

      const progressPatch = {
        ...metadata,
        lastProgressAt: nowIso,
        ...(progressPercent == null ? {} : { progressPercent })
      };
      const updateStat = env.MEDIDOCS_DB.prepare(
        "UPDATE firestore_documents SET data_json = json_patch(json_set(data_json, " +
        "'$.totalSeconds', COALESCE(json_extract(data_json, '$.totalSeconds'), 0) + ?1), json(?2)), " +
        "updated_at_ms = ?3 WHERE path = ?4"
      ).bind(seconds, JSON.stringify(progressPatch), now, statPath);
      const updateUser = env.MEDIDOCS_DB.prepare(
        "UPDATE firestore_documents SET data_json = json_set(data_json, " +
        "'$.totalDocumentStudySeconds', COALESCE(json_extract(data_json, '$.totalDocumentStudySeconds'), 0) + ?1, " +
        "'$.updatedAt', ?2), updated_at_ms = ?3 WHERE path = ?4"
      ).bind(seconds, nowIso, now, userPath);
      await env.MEDIDOCS_DB.batch([insertUser, insertStat, updateStat, updateUser]);
      return json({ success: true });
    }

    if (url.pathname === "/v1/study/review") {
      const userId = String(body.userId || "");
      const itemId = String(body.itemId || "");
      const rating = String(body.rating || "");
      const courseKey = String(body.courseKey || "General");
      const metadata = isPlainObject(body.metadata) ? body.metadata : {};
      if (!/^[A-Za-z0-9:_-]{1,160}$/.test(userId) ||
          !/^[A-Za-z0-9._~%-]{1,180}$/.test(itemId) || itemId === "." || itemId === ".." ||
          !["again", "hard", "easy"].includes(rating) ||
          !/^[A-Za-z0-9_-]{1,120}$/.test(courseKey) ||
          JSON.stringify(metadata).length > 20000) {
        return json({ success: false, error: "Invalid learning review payload" }, 400);
      }
      const now = Date.now();
      const nowIso = new Date(now).toISOString();
      const reviewPath = "users/" + userId + "/learningReviews/" + itemId;
      const studyPath = "userStudyData/" + userId;
      const previousRow = await env.MEDIDOCS_DB.prepare(
        "SELECT data_json FROM firestore_documents WHERE path = ?1 LIMIT 1"
      ).bind(reviewPath).first();
      let previous = {};
      try { previous = JSON.parse(previousRow?.data_json || "{}"); } catch { previous = {}; }
      const previousInterval = Math.max(1, Math.round(Number(previous.interval) || 1));
      const interval = rating === "again" ? 1 : rating === "hard" ? previousInterval : Math.max(2, Math.round(previousInterval * 2.5));
      const repetitions = rating === "again" ? 0 : (Number(previous.repetitions) || 0) + 1;
      const nextReviewDate = new Date(now);
      nextReviewDate.setDate(nextReviewDate.getDate() + interval);
      const hasCorrect = typeof metadata.correct === "boolean";
      const correct = hasCorrect ? metadata.correct : null;
      const review = {
        ...metadata,
        itemId,
        rating,
        interval,
        repetitions,
        nextReview: nextReviewDate.toISOString(),
        correct,
        course: metadata.course || previous.course || null,
        reviewedAt: nowIso,
        updatedAt: nowIso
      };
      const initialStudy = JSON.stringify({ learningStatsByCourse: {} });
      const insertStudy = env.MEDIDOCS_DB.prepare(
        "INSERT INTO firestore_documents (path, collection_name, document_id, parent_path, data_json, created_at_ms, updated_at_ms, migrated_at_ms) " +
        "VALUES (?1, 'userStudyData', ?2, '', ?3, ?4, ?4, ?4) ON CONFLICT(path) DO NOTHING"
      ).bind(studyPath, userId, initialStudy, now);
      const writeReview = env.MEDIDOCS_DB.prepare(
        "INSERT INTO firestore_documents (path, collection_name, document_id, parent_path, data_json, created_at_ms, updated_at_ms, migrated_at_ms) " +
        "VALUES (?1, 'learningReviews', ?2, ?3, ?4, ?5, ?5, ?5) " +
        "ON CONFLICT(path) DO UPDATE SET data_json = excluded.data_json, updated_at_ms = excluded.updated_at_ms"
      ).bind(reviewPath, itemId, "users/" + userId, JSON.stringify(review), now);
      const coursePath = '$.learningStatsByCourse."' + courseKey + '"';
      const attemptsPath = coursePath + ".attempts";
      const correctPath = coursePath + ".correct";
      const updateStats = env.MEDIDOCS_DB.prepare(
        "UPDATE firestore_documents SET data_json = json_set(" +
        "json_insert(json_set(data_json, '$.learningStatsByCourse', json(COALESCE(json_extract(data_json, '$.learningStatsByCourse'), '{}'))), " +
        "?1, json_object('attempts', 0, 'correct', 0)), " +
        "?2, COALESCE(json_extract(data_json, ?2), 0) + ?4, " +
        "?3, COALESCE(json_extract(data_json, ?3), 0) + ?5, '$.updatedAt', ?6), updated_at_ms = ?7 " +
        "WHERE path = ?8"
      ).bind(coursePath, attemptsPath, correctPath, hasCorrect ? 1 : 0, correct === true ? 1 : 0, nowIso, now, studyPath);
      await env.MEDIDOCS_DB.batch([insertStudy, writeReview, updateStats]);
      const updatedStudy = await env.MEDIDOCS_DB.prepare(
        "SELECT data_json FROM firestore_documents WHERE path = ?1 LIMIT 1"
      ).bind(studyPath).first();
      let learningStatsByCourse = {};
      try { learningStatsByCourse = JSON.parse(updatedStudy?.data_json || "{}").learningStatsByCourse || {}; } catch { learningStatsByCourse = {}; }
      return json({ success: true, interval, nextReview: nextReviewDate.toISOString(), correct, learningStatsByCourse });
    }

    if (url.pathname === "/v1/documents/write") {
      const parts = documentParts(body.path);
      if (!isPlainObject(body.data)) return json({ success: false, error: "Document data must be an object" }, 400);
      const now = Date.now();
      const dataJson = JSON.stringify(body.data);
      const statement = env.MEDIDOCS_DB.prepare(
        "INSERT INTO firestore_documents (path, collection_name, document_id, parent_path, data_json, created_at_ms, updated_at_ms, migrated_at_ms) " +
        "VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6, ?6) " +
        "ON CONFLICT(path) DO UPDATE SET data_json = CASE WHEN ?7 = 1 THEN json_patch(firestore_documents.data_json, excluded.data_json) ELSE excluded.data_json END, updated_at_ms = excluded.updated_at_ms"
      ).bind(parts.path, parts.collectionName, parts.documentId, parts.parentPath, dataJson, now, body.merge === true ? 1 : 0);
      await statement.run();
      return json({ success: true, path: parts.path });
    }

    if (url.pathname === "/v1/documents/delete-prefix") {
      const { path } = documentParts(body.prefix);
      const result = await env.MEDIDOCS_DB.prepare(
        "DELETE FROM firestore_documents WHERE path = ?1 OR substr(path, 1, length(?1) + 1) = ?1 || '/'"
      ).bind(path).run();
      return json({ success: true, deleted: result.meta?.changes || 0 });
    }

    if (url.pathname === "/v1/documents/delete") {
      const { path } = documentParts(body.path);
      const result = await env.MEDIDOCS_DB.prepare("DELETE FROM firestore_documents WHERE path = ?1").bind(path).run();
      return json({ success: true, deleted: result.meta?.changes || 0 });
    }

    if (url.pathname === "/v1/documents/batch") {
      if (!Array.isArray(body.operations) || body.operations.length < 1 || body.operations.length > 100) {
        return json({ success: false, error: "Batch must contain 1 to 100 operations" }, 400);
      }
      const now = Date.now();
      const statements = body.operations.map((operation) => {
        if (operation.type === "delete") {
          const parts = documentParts(operation.path);
          return env.MEDIDOCS_DB.prepare("DELETE FROM firestore_documents WHERE path = ?1").bind(parts.path);
        }
        if (operation.type === "set" || operation.type === "update") {
          const parts = documentParts(operation.path);
          if (!isPlainObject(operation.data)) throw new Error("Batch document data must be an object");
          return env.MEDIDOCS_DB.prepare(
            "INSERT INTO firestore_documents (path, collection_name, document_id, parent_path, data_json, created_at_ms, updated_at_ms, migrated_at_ms) " +
            "VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6, ?6) " +
            "ON CONFLICT(path) DO UPDATE SET data_json = CASE WHEN ?7 = 1 THEN json_patch(firestore_documents.data_json, excluded.data_json) ELSE excluded.data_json END, updated_at_ms = excluded.updated_at_ms"
          ).bind(parts.path, parts.collectionName, parts.documentId, parts.parentPath, JSON.stringify(operation.data), now, operation.merge === true || operation.type === "update" ? 1 : 0);
        }
        throw new Error("Unsupported batch operation");
      });
      const results = await env.MEDIDOCS_DB.batch(statements);
      return json({ success: true, operations: results.length });
    }

    return json({ success: false, error: "Route not found" }, 404);
  } catch (error) {
    return json({ success: false, error: error?.message || "Database operation failed" }, 400);
  }
}

const worker = {
  async fetch(request, env) {
    try { return await handle(request, env); }
    catch { return json({ success: false, error: "Internal database service error" }, 500); }
  }
};

export default worker;
