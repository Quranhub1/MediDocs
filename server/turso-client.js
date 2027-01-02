const { createClient } = require('@libsql/client');

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function documentParts(path) {
  if (typeof path !== 'string' || path.length > 1500) throw new Error('Invalid document path');
  const parts = path.split('/').filter(Boolean);
  if (parts.length < 2 || parts.length % 2 !== 0 || parts.some((part) => part === '.' || part === '..')) {
    throw new Error('A document path must contain alternating collection and document IDs');
  }
  return {
    path: parts.join('/'),
    collectionName: parts[parts.length - 2],
    documentId: parts[parts.length - 1],
    parentPath: parts.slice(0, -2).join('/')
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

function createTursoDocumentClient(options = {}) {
  let client = options.client || null;
  let readIndexesReady = false;
  let readIndexesPromise = null;
  const env = options.env || process.env;

  function getClient() {
    if (client) return client;
    const url = String(env.TURSO_DATABASE_URL || '').trim();
    const authToken = String(env.TURSO_AUTH_TOKEN || '').trim();
    if (!url || !authToken) throw new Error('MediDocs Turso database environment is not configured');
    client = createClient({ url, authToken });
    return client;
  }

  async function getReadReadyClient() {
    const database = getClient();
    if (readIndexesReady) return database;
    if (!readIndexesPromise) {
      readIndexesPromise = (async () => {
        await database.execute('CREATE INDEX IF NOT EXISTS idx_firestore_documents_collection_path ON firestore_documents(collection_name, path)');
        await database.execute('CREATE INDEX IF NOT EXISTS idx_firestore_documents_collection_parent_path_path ON firestore_documents(collection_name, parent_path, path)');
        readIndexesReady = true;
      })().catch((error) => {
        readIndexesPromise = null;
        throw error;
      });
    }
    await readIndexesPromise;
    return database;
  }

  let activitySchemaReady = false;
  let activitySchemaPromise = null;
  async function getActivityReadyClient() {
    const database = getClient();
    if (activitySchemaReady) return database;
    if (!activitySchemaPromise) {
      activitySchemaPromise = (async () => {
        await database.execute("CREATE TABLE IF NOT EXISTS medidocs_activity_sessions (uid TEXT NOT NULL, session_id TEXT NOT NULL, email TEXT NOT NULL DEFAULT '', name TEXT NOT NULL DEFAULT '', started_at_ms INTEGER NOT NULL, last_seen_at_ms INTEGER NOT NULL, ended_at_ms INTEGER, active_seconds INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'active', user_agent TEXT NOT NULL DEFAULT '', PRIMARY KEY (uid, session_id))");
        await database.execute("CREATE INDEX IF NOT EXISTS idx_medidocs_activity_sessions_started ON medidocs_activity_sessions(started_at_ms DESC, uid, session_id)");
        await database.execute("CREATE TABLE IF NOT EXISTS medidocs_document_activity (uid TEXT NOT NULL, session_id TEXT NOT NULL, document_id TEXT NOT NULL, title TEXT NOT NULL DEFAULT '', course_name TEXT NOT NULL DEFAULT '', seconds INTEGER NOT NULL DEFAULT 0, last_read_at_ms INTEGER NOT NULL, PRIMARY KEY (uid, session_id, document_id))");
        await database.execute("CREATE INDEX IF NOT EXISTS idx_medidocs_document_activity_last_read ON medidocs_document_activity(last_read_at_ms DESC, uid, session_id)");
        activitySchemaReady = true;
      })().catch((error) => {
        activitySchemaPromise = null;
        throw error;
      });
    }
    await activitySchemaPromise;
    return database;
  }

  async function listDocuments(collectionName, parentPath = '', limit = 100, offset = 0) {
    const name = String(collectionName || '');
    const parent = String(parentPath || '').split('/').filter(Boolean).join('/');
    if (!/^[A-Za-z0-9_-]{1,180}$/.test(name) || parent.length > 1300) throw new Error('Invalid collection selector');
    const pageSize = Math.max(1, Math.min(1000, Number(limit) || 100));
    const cursor = offset && typeof offset === 'object' ? String(offset.afterPath || '') : '';
    const database = await getReadReadyClient();
    const result = cursor
      ? await database.execute({
          sql: 'SELECT path, collection_name, document_id, parent_path, data_json, created_at_ms, updated_at_ms FROM firestore_documents WHERE collection_name = ? AND parent_path = ? AND path > ? ORDER BY path ASC LIMIT ?',
          args: [name, parent, cursor, pageSize]
        })
      : await database.execute({
          sql: 'SELECT path, collection_name, document_id, parent_path, data_json, created_at_ms, updated_at_ms FROM firestore_documents WHERE collection_name = ? AND parent_path = ? ORDER BY path ASC LIMIT ? OFFSET ?',
          args: [name, parent, pageSize, Math.max(0, Math.min(10000000, Number(offset) || 0))]
        });
    const documents = result.rows.map(parseRow);
    return { success: true, documents, count: documents.length };
  }

  async function queryCollectionGroup(collectionName, filters = [], limit = 100, offset = 0) {
    const name = String(collectionName || '');
    if (!/^[A-Za-z0-9_-]{1,180}$/.test(name)) throw new Error('Invalid collection selector');
    if (!Array.isArray(filters) || filters.length > 10) throw new Error('Too many filters');
    const cursor = offset && typeof offset === 'object' ? String(offset.afterPath || '') : '';
    const database = await getReadReadyClient();
    const clauses = ['collection_name = ?'];
    const args = [name];
    const operators = { '==': '=', '!=': '!=', '>': '>', '>=': '>=', '<': '<', '<=': '<=' };
    for (const filter of filters) {
      if (!filter || typeof filter.field !== 'string' || !/^[A-Za-z0-9_.-]{1,120}$/.test(filter.field)) {
        throw new Error('Invalid filter');
      }
      const operator = operators[filter.op || '=='];
      if (!operator) throw new Error('Unsupported filter operator');
      args.push('$.' + filter.field);
      args.push(filter.value === undefined ? null : filter.value);
      clauses.push('json_extract(data_json, ?) ' + operator + ' ?');
    }
    args.push(Math.max(1, Math.min(1000, Number(limit) || 100)));
    if (cursor) {
      clauses.push('path > ?');
      args.splice(args.length - 1, 0, cursor);
    } else {
      args.push(Math.max(0, Math.min(10000000, Number(offset) || 0)));
    }
    const result = await database.execute({
      sql: 'SELECT path, collection_name, document_id, parent_path, data_json, created_at_ms, updated_at_ms FROM firestore_documents WHERE ' + clauses.join(' AND ') + ' ORDER BY path ASC LIMIT ?' + (cursor ? '' : ' OFFSET ?'),
      args
    });
    const documents = result.rows.map(parseRow);
    return { success: true, documents, count: documents.length };
  }

  return {
    listDocuments,
    queryCollectionGroup,
    async countCollectionGroup(collectionName) {
      const name = String(collectionName || '');
      if (!/^[A-Za-z0-9_-]{1,180}$/.test(name)) throw new Error('Invalid collection selector');
      const result = await (await getReadReadyClient()).execute({
        sql: 'SELECT COUNT(*) AS count FROM firestore_documents WHERE collection_name = ?',
        args: [name]
      });
      return Number(result.rows[0]?.count) || 0;
    },
    async recordActivitySession(event) {
      if (!isPlainObject(event)) throw new Error('Activity session event must be an object');
      const uid = String(event.uid || '').trim();
      const sessionId = String(event.sessionId || '').trim();
      const action = String(event.action || '');
      if (!uid || uid.length > 180 || !sessionId || sessionId.length > 100 || !['start', 'heartbeat', 'end'].includes(action)) throw new Error('Invalid activity session event');
      const now = Math.max(0, Number(event.nowMs) || Date.now());
      const elapsed = Math.max(0, Math.min(600, Math.floor(Number(event.elapsedSeconds) || 0)));
      const email = String(event.email || '').slice(0, 254);
      const name = String(event.name || email || 'Unknown user').slice(0, 120);
      const userAgent = String(event.userAgent || '').slice(0, 240);
      const database = await getActivityReadyClient();
      if (action === 'start') {
        await database.execute({
          sql: "INSERT INTO medidocs_activity_sessions (uid, session_id, email, name, started_at_ms, last_seen_at_ms, ended_at_ms, active_seconds, status, user_agent) VALUES (?, ?, ?, ?, ?, ?, NULL, 0, 'active', ?) ON CONFLICT(uid, session_id) DO UPDATE SET email = excluded.email, name = excluded.name, started_at_ms = excluded.started_at_ms, last_seen_at_ms = excluded.last_seen_at_ms, ended_at_ms = NULL, active_seconds = 0, status = 'active', user_agent = excluded.user_agent",
          args: [uid, sessionId, email, name, now, now, userAgent]
        });
      } else if (action === 'heartbeat') {
        await database.execute({
          sql: "INSERT INTO medidocs_activity_sessions (uid, session_id, email, name, started_at_ms, last_seen_at_ms, active_seconds, status, user_agent) VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?) ON CONFLICT(uid, session_id) DO UPDATE SET last_seen_at_ms = excluded.last_seen_at_ms, active_seconds = medidocs_activity_sessions.active_seconds + excluded.active_seconds, status = 'active'",
          args: [uid, sessionId, email, name, now, now, elapsed, userAgent]
        });
      } else {
        await database.execute({
          sql: "INSERT INTO medidocs_activity_sessions (uid, session_id, email, name, started_at_ms, last_seen_at_ms, ended_at_ms, active_seconds, status, user_agent) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ended', ?) ON CONFLICT(uid, session_id) DO UPDATE SET last_seen_at_ms = excluded.last_seen_at_ms, ended_at_ms = excluded.ended_at_ms, active_seconds = medidocs_activity_sessions.active_seconds + excluded.active_seconds, status = 'ended'",
          args: [uid, sessionId, email, name, now, now, now, elapsed, userAgent]
        });
      }
      return { success: true };
    },
    async recordDocumentActivity(event) {
      if (!isPlainObject(event)) throw new Error('Document activity event must be an object');
      const uid = String(event.uid || '').trim();
      const sessionId = String(event.sessionId || '').trim();
      const documentId = String(event.documentId || '').trim();
      if (!uid || uid.length > 180 || !sessionId || sessionId.length > 100 || !documentId || documentId.length > 500) throw new Error('Invalid document activity event');
      const now = Math.max(0, Number(event.nowMs) || Date.now());
      const seconds = Math.max(0, Math.min(90, Math.floor(Number(event.seconds) || 0)));
      const database = await getActivityReadyClient();
      await database.execute({
        sql: 'INSERT INTO medidocs_document_activity (uid, session_id, document_id, title, course_name, seconds, last_read_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(uid, session_id, document_id) DO UPDATE SET title = excluded.title, course_name = excluded.course_name, seconds = medidocs_document_activity.seconds + excluded.seconds, last_read_at_ms = excluded.last_read_at_ms',
        args: [uid, sessionId, documentId, String(event.title || 'Untitled document').slice(0, 240), String(event.courseName || '').slice(0, 160), seconds, now]
      });
      return { success: true };
    },
    async listRecentActivitySessions(startMs, endMs, limit = 100) {
      const start = Math.max(0, Number(startMs) || 0), end = Math.max(start, Number(endMs) || Date.now());
      const result = await (await getActivityReadyClient()).execute({
        sql: 'SELECT uid, session_id, email, name, started_at_ms, last_seen_at_ms, ended_at_ms, active_seconds, status, user_agent FROM medidocs_activity_sessions WHERE started_at_ms >= ? AND started_at_ms <= ? ORDER BY started_at_ms DESC LIMIT ?',
        args: [start, end, Math.max(1, Math.min(500, Number(limit) || 100))]
      });
      return result.rows.map((row) => Object.fromEntries(result.columns.map((column, index) => [column, row[index]])));
    },
    async listRecentDocumentActivity(startMs, endMs, limit = 500) {
      const start = Math.max(0, Number(startMs) || 0), end = Math.max(start, Number(endMs) || Date.now());
      const result = await (await getActivityReadyClient()).execute({
        sql: 'SELECT uid, session_id, document_id, title, course_name, seconds, last_read_at_ms FROM medidocs_document_activity WHERE last_read_at_ms >= ? AND last_read_at_ms <= ? ORDER BY last_read_at_ms DESC LIMIT ?',
        args: [start, end, Math.max(1, Math.min(2000, Number(limit) || 500))]
      });
      return result.rows.map((row) => Object.fromEntries(result.columns.map((column, index) => [column, row[index]])));
    },
    async getDocument(path) {
      const parts = documentParts(path);
      const result = await (await getReadReadyClient()).execute({
        sql: 'SELECT path, collection_name, document_id, parent_path, data_json, created_at_ms, updated_at_ms FROM firestore_documents WHERE path = ? LIMIT 1',
        args: [parts.path]
      });
      return { success: true, document: parseRow(result.rows[0] || null) };
    },
    async writeDocument(path, data, merge = true) {
      const parts = documentParts(path);
      if (!isPlainObject(data)) throw new Error('Document data must be an object');
      const now = Date.now();
      await getClient().execute({
        sql: 'INSERT INTO firestore_documents (path, collection_name, document_id, parent_path, data_json, created_at_ms, updated_at_ms, migrated_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(path) DO UPDATE SET data_json = CASE WHEN ? = 1 THEN json_patch(firestore_documents.data_json, excluded.data_json) ELSE excluded.data_json END, updated_at_ms = excluded.updated_at_ms',
        args: [parts.path, parts.collectionName, parts.documentId, parts.parentPath, JSON.stringify(data), now, now, now, merge === true ? 1 : 0]
      });
      return { success: true, path: parts.path };
    },
    async writeDocuments(entries) {
      if (!Array.isArray(entries) || entries.length > 5000) throw new Error('A document array of at most 5000 items is required');
      const statements = entries.map((entry) => {
        const parts = documentParts(entry?.path);
        if (!isPlainObject(entry?.data)) throw new Error('Every mirrored document must contain an object data value');
        const now = Date.now();
        return {
          sql: 'INSERT INTO firestore_documents (path, collection_name, document_id, parent_path, data_json, created_at_ms, updated_at_ms, migrated_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(path) DO UPDATE SET data_json = excluded.data_json, updated_at_ms = excluded.updated_at_ms',
          args: [parts.path, parts.collectionName, parts.documentId, parts.parentPath, JSON.stringify(entry.data), now, now, now]
        };
      });
      for (let offset = 0; offset < statements.length; offset += 100) {
        await getClient().batch(statements.slice(offset, offset + 100), 'write');
      }
      return { success: true, written: statements.length };
    },
    async deleteDocumentsUnderPath(path) {
      const parts = documentParts(path);
      const result = await getClient().execute({
        sql: 'DELETE FROM firestore_documents WHERE path = ? OR (path >= ? AND path < ?)',
        args: [parts.path, parts.path + '/', parts.path + '0']
      });
      return { success: true, deleted: Number(result.rowsAffected || 0) };
    },
    async deleteDocument(path) {
      const parts = documentParts(path);
      const result = await getClient().execute({
        sql: 'DELETE FROM firestore_documents WHERE path = ?',
        args: [parts.path]
      });
      return { success: true, deleted: Number(result.rowsAffected || 0) };
    }
  };
}

const client = createTursoDocumentClient();
client.createTursoDocumentClient = createTursoDocumentClient;
client.isConfigured = () => Boolean(process.env.TURSO_DATABASE_URL && process.env.TURSO_AUTH_TOKEN);
module.exports = client;
