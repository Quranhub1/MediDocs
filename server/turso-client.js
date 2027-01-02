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
        sql: "DELETE FROM firestore_documents WHERE path = ? OR substr(path, 1, length(?) + 1) = ? || '/'",
        args: [parts.path, parts.path, parts.path]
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
