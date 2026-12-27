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
    if (url.pathname === "/v1/migration/state") {
      const key = String(body.key || "");
      if (!/^[A-Za-z0-9._:-]{1,120}$/.test(key)) {
        return json({ success: false, error: "Invalid migration key" }, 400);
      }
      if (body.action === "get") {
        const row = await env.MEDIDOCS_DB.prepare(
          "SELECT source_name, cursor, rows_copied, completed, last_error, updated_at_ms FROM medidocs_migration_state WHERE migration_key = ?1 LIMIT 1"
        ).bind(key).first();
        return json({ success: true, state: row || null });
      }
      if (body.action === "put") {
        if (typeof body.cursor !== "string" || body.cursor.length > 900000) {
          return json({ success: false, error: "Invalid or oversized migration checkpoint" }, 400);
        }
        const rowsCopied = Math.max(0, Math.floor(Number(body.rowsCopied) || 0));
        const completed = body.completed === true ? 1 : 0;
        await env.MEDIDOCS_DB.prepare(
          "INSERT INTO medidocs_migration_state (migration_key, source_name, cursor, rows_copied, completed, last_error, updated_at_ms) " +
          "VALUES (?1, ?2, ?3, ?4, ?5, NULL, ?6) " +
          "ON CONFLICT(migration_key) DO UPDATE SET source_name = excluded.source_name, cursor = excluded.cursor, rows_copied = excluded.rows_copied, completed = excluded.completed, last_error = NULL, updated_at_ms = excluded.updated_at_ms"
        ).bind(key, String(body.sourceName || "firestore"), body.cursor, rowsCopied, completed, Date.now()).run();
        return json({ success: true, saved: true, rowsCopied, completed: completed === 1 });
      }
      return json({ success: false, error: "Unsupported migration-state action" }, 400);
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
      params.push(limit);
      const rows = await env.MEDIDOCS_DB.prepare(
        "SELECT path, collection_name, document_id, parent_path, data_json, created_at_ms, updated_at_ms FROM firestore_documents WHERE " +
        clauses.join(" AND ") + " ORDER BY document_id ASC LIMIT ?" + params.length
      ).bind(...params).all();
      return json({ success: true, documents: (rows.results || []).map(parseRow), count: rows.results?.length || 0 });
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

export default {
  async fetch(request, env) {
    try { return await handle(request, env); }
    catch { return json({ success: false, error: "Internal database service error" }, 500); }
  }
};
