const test = require('node:test');
const assert = require('node:assert/strict');
const { createTursoDocumentClient } = require('./d1-client');

function fakeClient(results = []) {
  const calls = [];
  return {
    calls,
    async execute(statement) {
      calls.push(statement);
      const result = results.shift() || { columns: [], rows: [], rowsAffected: 0 };
      return {
        ...result,
        rows: (result.rows || []).map((values) => {
          const row = [...values];
          (result.columns || []).forEach((column, index) => { row[column] = values[index]; });
          return row;
        })
      };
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
  assert.deepEqual(client.calls[0].args, ['RESOURCES_STUDYPEDIA', '', 1000, 0]);
});

test('queryCollectionGroup binds JSON path and filter value instead of interpolating user values', async () => {
  const client = fakeClient([{ columns: Object.keys(sampleRow), rows: [Object.values(sampleRow)] }]);
  const db = createTursoDocumentClient({ client });
  await db.queryCollectionGroup('documents', [{ field: 'status', op: '==', value: 'premium' }], 25, 10);
  assert.match(client.calls[0].sql, /json_extract\(data_json, \?\) = \?/);
  assert.deepEqual(client.calls[0].args, ['documents', '$.status', 'premium', 25, 10]);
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
  assert.match(client.calls[1].sql, /json_patch\(firestore_documents\.data_json, excluded\.data_json\)/);
  assert.equal(client.calls[1].args[8], 1);
});

test('deleteDocument reports affected rows', async () => {
  const client = fakeClient([{ columns: [], rows: [], rowsAffected: 2 }]);
  const result = await createTursoDocumentClient({ client }).deleteDocument('RESOURCES_STUDYPEDIA/course-a');
  assert.deepEqual(result, { success: true, deleted: 2 });
});
