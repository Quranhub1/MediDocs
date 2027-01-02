const test = require('node:test');
const assert = require('node:assert/strict');
const { createTursoDocumentClient } = require('./turso-client');

function fakeClient(results = []) {
  const calls = [];
  return {
    calls,
    async execute(statement) {
      calls.push({ type: 'execute', ...(typeof statement === 'string' ? { sql: statement } : statement) });
      if (typeof statement === 'string' && statement.startsWith('CREATE INDEX IF NOT EXISTS')) {
        return { columns: [], rows: [], rowsAffected: 0 };
      }
      const result = results.shift() || { columns: [], rows: [], rowsAffected: 0 };
      return {
        ...result,
        rows: (result.rows || []).map((values) => {
          const row = [...values];
          (result.columns || []).forEach((column, index) => { row[column] = values[index]; });
          return row;
        })
      };
    },
    async batch(statements, mode) {
      calls.push({ type: 'batch', statements, mode });
      return statements.map(() => ({ rowsAffected: 1, rows: [], columns: [] }));
    }
  };
}

const sampleRow = {
  path: 'RESOURCES_STUDYPEDIA/course-a',
  collection_name: 'RESOURCES_STUDYPEDIA',
  document_id: 'course-a',
  parent_path: '',
  data_json: '{"name":"Course A"}',
  created_at_ms: 10,
  updated_at_ms: 20
};

test('listDocuments maps Firestore mirror rows and bounds pagination', async () => {
  const client = fakeClient([{ columns: Object.keys(sampleRow), rows: [Object.values(sampleRow)] }]);
  const db = createTursoDocumentClient({ client });
  const result = await db.listDocuments('RESOURCES_STUDYPEDIA', '', 5000, -5);
  assert.deepEqual(result.documents[0], {
    id: 'course-a',
    path: 'RESOURCES_STUDYPEDIA/course-a',
    collectionName: 'RESOURCES_STUDYPEDIA',
    parentPath: '',
    data: { name: 'Course A' },
    createdAt: 10,
    updatedAt: 20
  });
  assert.equal(result.count, 1);
  const select = client.calls.find((call) => call.sql && call.sql.startsWith('SELECT path'));
  assert.deepEqual(select.args, ['RESOURCES_STUDYPEDIA', '', 1000, 0]);
  assert.ok(client.calls.some((call) => String(call.sql || '').includes('idx_firestore_documents_collection_parent_path_path')));
});

test('queryCollectionGroup binds JSON path and filter value instead of interpolating user values', async () => {
  const client = fakeClient([{ columns: Object.keys(sampleRow), rows: [Object.values(sampleRow)] }]);
  const db = createTursoDocumentClient({ client });
  await db.queryCollectionGroup('documents', [{ field: 'status', op: '==', value: 'premium' }], 25, 10);
  const select = client.calls.find((call) => call.sql && call.sql.startsWith('SELECT path'));
  assert.ok(select.sql.includes('json_extract(data_json, ?) = ?'));
  assert.deepEqual(select.args, ['documents', '$.status', 'premium', 25, 10]);
});


test('listDocuments uses indexed keyset pagination when a path cursor is supplied', async () => {
  const client = fakeClient([{ columns: Object.keys(sampleRow), rows: [Object.values(sampleRow)] }]);
  const db = createTursoDocumentClient({ client });
  await db.listDocuments('RESOURCES_STUDYPEDIA', '', 100, { afterPath: 'RESOURCES_STUDYPEDIA/course-0' });
  const select = client.calls.find((call) => call.sql && call.sql.startsWith('SELECT path'));
  assert.ok(select.sql.includes('path > ? ORDER BY path ASC LIMIT ?'));
  assert.deepEqual(select.args, ['RESOURCES_STUDYPEDIA', '', 'RESOURCES_STUDYPEDIA/course-0', 100]);
  assert.equal(select.sql.includes('OFFSET'), false);
});

test('getDocument returns parsed data and writeDocument performs merge-aware upsert', async () => {
  const client = fakeClient([
    { columns: Object.keys(sampleRow), rows: [Object.values(sampleRow)] },
    { columns: [], rows: [], rowsAffected: 1 }
  ]);
  const db = createTursoDocumentClient({ client });
  const fetched = await db.getDocument('RESOURCES_STUDYPEDIA/course-a');
  assert.equal(fetched.document.data.name, 'Course A');
  const written = await db.writeDocument('RESOURCES_STUDYPEDIA/course-a', { thumbnailUrl: 'https://example.test/a.jpg' }, true);
  assert.equal(written.success, true);
  const write = client.calls.find((call) => call.sql && call.sql.startsWith('INSERT INTO firestore_documents'));
  assert.ok(write.sql.includes('json_patch(firestore_documents.data_json, excluded.data_json)'));
  assert.equal(write.args[8], 1);
});


test('countCollectionGroup uses a bounded indexed aggregate query', async () => {
  const client = fakeClient([{ columns: ['count'], rows: [[8857]] }]);
  const db = createTursoDocumentClient({ client });
  assert.equal(await db.countCollectionGroup('documents'), 8857);
  const select = client.calls.find((call) => call.sql && call.sql.startsWith('SELECT COUNT'));
  assert.equal(select.sql, 'SELECT COUNT(*) AS count FROM firestore_documents WHERE collection_name = ?');
  assert.deepEqual(select.args, ['documents']);
});

test('deleteDocument reports affected rows', async () => {
  const client = fakeClient([{ columns: [], rows: [], rowsAffected: 2 }]);
  const result = await createTursoDocumentClient({ client }).deleteDocument('RESOURCES_STUDYPEDIA/course-a');
  assert.deepEqual(result, { success: true, deleted: 2 });
});


test('writeDocuments performs ordered atomic batches and replaces stale document fields', async () => {
  const client = fakeClient();
  const db = createTursoDocumentClient({ client });
  const result = await db.writeDocuments([
    { path: 'RESOURCES_STUDYPEDIA/course-a', data: { name: 'Course A' } },
    { path: 'RESOURCES_STUDYPEDIA/course-a/semesters/sem-a', data: { name: 'Semester A' } }
  ]);
  assert.deepEqual(result, { success: true, written: 2 });
  assert.equal(client.calls[0].type, 'batch');
  assert.equal(client.calls[0].mode, 'write');
  assert.equal(client.calls[0].statements.length, 2);
  assert.match(client.calls[0].statements[0].sql, /data_json = excluded\.data_json/);
});

test('deleteDocumentsUnderPath uses an indexed path range for exact descendants', async () => {
  const client = fakeClient([{ columns: [], rows: [], rowsAffected: 3 }]);
  const result = await createTursoDocumentClient({ client }).deleteDocumentsUnderPath('RESOURCES_STUDYPEDIA/course-a');
  assert.deepEqual(result, { success: true, deleted: 3 });
  assert.ok(client.calls[0].sql.includes('path >= ? AND path < ?'));
  assert.deepEqual(client.calls[0].args, [
    'RESOURCES_STUDYPEDIA/course-a',
    'RESOURCES_STUDYPEDIA/course-a/',
    'RESOURCES_STUDYPEDIA/course-a0'
  ]);
});
