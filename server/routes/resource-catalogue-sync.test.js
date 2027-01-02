const test = require('node:test');
const assert = require('node:assert/strict');
const {
  resourceDocumentPath,
  serializeFirestoreValue,
  createResourceCatalogueSync
} = require('./resource-catalogue-sync');

test('resourceDocumentPath accepts only supported MediDocs hierarchy levels', () => {
  assert.equal(resourceDocumentPath('RESOURCES_STUDYPEDIA/course-a'), 'RESOURCES_STUDYPEDIA/course-a');
  assert.equal(resourceDocumentPath('RESOURCES_STUDYPEDIA/course.v2'), 'RESOURCES_STUDYPEDIA/course.v2');
  assert.equal(resourceDocumentPath('RESOURCES_STUDYPEDIA/course-a/semesters/sem-a/courseunits/unit-a/documents/doc-a'), 'RESOURCES_STUDYPEDIA/course-a/semesters/sem-a/courseunits/unit-a/documents/doc-a');
  for (const path of [
    '../secrets', 'RESOURCES_STUDYPEDIA/course-a/semesters', 'RESOURCES_STUDYPEDIA/course\\\\bad',
    'RESOURCES_STUDYPEDIA/course-a/semesters/sem-a/other/unit-a',
    'RESOURCES_STUDYPEDIA/course-a/semesters/../courseunits/unit-a',
    'RESOURCES_STUDYPEDIA/course-a/semesters/sem-a/courseunits/unit-a/documents/doc-a/extra'
  ]) assert.throws(() => resourceDocumentPath(path));
});

test('serializeFirestoreValue converts Firestore timestamps recursively', () => {
  const timestamp = { toDate: () => new Date('2027-01-02T12:00:00.000Z') };
  assert.deepEqual(serializeFirestoreValue({ createdAt: timestamp, nested: [timestamp] }), {
    createdAt: '2027-01-02T12:00:00.000Z',
    nested: ['2027-01-02T12:00:00.000Z']
  });
});

test('syncDocument reads canonical Firestore data and replaces the complete Turso row', async () => {
  const calls = [];
  const adminDb = {
    doc(path) {
      return { get: async () => ({ exists: true, data: () => ({ name: 'Canonical', stale: false }), ref: { path } }) };
    }
  };
  const tursoClient = {
    async writeDocument(...args) { calls.push(args); return { success: true }; }
  };
  let invalidations = 0;
  const sync = createResourceCatalogueSync({ adminDb, tursoClient, invalidate: () => { invalidations += 1; } });
  assert.deepEqual(await sync.syncDocument('RESOURCES_STUDYPEDIA/course-a'), { success: true, path: 'RESOURCES_STUDYPEDIA/course-a' });
  assert.deepEqual(calls, [['RESOURCES_STUDYPEDIA/course-a', { name: 'Canonical', stale: false }, false]]);
  assert.equal(invalidations, 1);
});

test('syncDocuments batches canonical Firestore snapshots into Turso', async () => {
  const calls = [];
  const adminDb = {
    doc(path) { return { path }; },
    async getAll(...refs) {
      return refs.map((ref) => ({ exists: true, ref, data: () => ({ path: ref.path }) }));
    }
  };
  const tursoClient = { async writeDocuments(entries) { calls.push(entries); } };
  const sync = createResourceCatalogueSync({ adminDb, tursoClient });
  assert.deepEqual(await sync.syncDocuments(['RESOURCES_STUDYPEDIA/course-a', 'RESOURCES_STUDYPEDIA/course-a']), { success: true, synced: 1 });
  assert.deepEqual(calls, [[{ path: 'RESOURCES_STUDYPEDIA/course-a', data: { path: 'RESOURCES_STUDYPEDIA/course-a' } }]]);
});

test('deleteSubtree delegates to the literal path-boundary deletion and invalidates caches', async () => {
  const calls = [];
  const tursoClient = { async deleteDocumentsUnderPath(path) { calls.push(path); return { deleted: 4 }; } };
  let invalidations = 0;
  const sync = createResourceCatalogueSync({ adminDb: {}, tursoClient, invalidate: () => { invalidations += 1; } });
  assert.deepEqual(await sync.deleteSubtree('RESOURCES_STUDYPEDIA/course-a'), {
    success: true, path: 'RESOURCES_STUDYPEDIA/course-a', deleted: 4
  });
  assert.deepEqual(calls, ['RESOURCES_STUDYPEDIA/course-a']);
  assert.equal(invalidations, 1);
});


test('syncDocument retries transient Turso write failures before returning success', async () => {
  let writes = 0;
  const adminDb = { doc: () => ({ get: async () => ({ exists: true, data: () => ({ name: 'Canonical' }) }) }) };
  const tursoClient = {
    async writeDocument() {
      writes += 1;
      if (writes === 1) throw new Error('temporary Turso outage');
    }
  };
  const sync = createResourceCatalogueSync({ adminDb, tursoClient });
  const result = await sync.syncDocument('RESOURCES_STUDYPEDIA/course-a');
  assert.equal(result.success, true);
  assert.equal(writes, 2);
});


test('syncDocument persists a durable retry record after Turso retries are exhausted', async () => {
  const queued = [];
  const adminDb = {
    doc: () => ({ get: async () => ({ exists: true, data: () => ({ name: 'Canonical' }) }) }),
    collection: () => ({ doc: () => ({ set: async (record) => queued.push(record) }) })
  };
  const tursoClient = { async writeDocument() { throw new Error('Turso unavailable'); } };
  const sync = createResourceCatalogueSync({ adminDb, tursoClient });
  await assert.rejects(() => sync.syncDocument('RESOURCES_STUDYPEDIA/course-a'), /Turso unavailable/);
  assert.equal(queued.length, 1);
  assert.equal(queued[0].operation, 'upsert');
  assert.equal(queued[0].status, 'pending');
  assert.equal(queued[0].path, 'RESOURCES_STUDYPEDIA/course-a');
});

test('processPending retries queued canonical upserts and clears completed records', async () => {
  let writes = 0;
  let deletes = 0;
  const item = {
    data: () => ({ path: 'RESOURCES_STUDYPEDIA/course-a', operation: 'upsert', attempts: 0, updatedAt: 123 }),
    ref: { get: async () => ({ exists: true, data: () => ({ operation: 'upsert', updatedAt: 123 }) }), delete: async () => { deletes += 1; }, set: async () => {} }
  };
  const adminDb = {
    collection: () => ({ orderBy: () => ({ limit: (value) => { assert.equal(value, 10); return { get: async () => ({ docs: [item] }) }; } }) }),
    doc: () => ({ get: async () => ({ exists: true, data: () => ({ name: 'Canonical' }) }) })
  };
  const tursoClient = { async writeDocument() { writes += 1; } };
  const sync = createResourceCatalogueSync({ adminDb, tursoClient });
  assert.deepEqual(await sync.processPending(), { success: true, processed: 1 });
  assert.equal(writes, 1);
  assert.equal(deletes, 1);
});


test('concurrent catalogue upserts are serialized so an older snapshot cannot overwrite a newer one', async () => {
  let canonicalValue = 'version-1';
  const writes = [];
  const adminDb = {
    doc: () => ({
      get: async () => {
        const value = canonicalValue;
        return { exists: true, data: () => ({ value }) };
      }
    })
  };
  const tursoClient = {
    async writeDocument(path, data) {
      writes.push(data.value);
      if (data.value === 'version-1') await new Promise((resolve) => setTimeout(resolve, 40));
    }
  };
  const sync = createResourceCatalogueSync({ adminDb, tursoClient });
  const first = sync.syncDocument('RESOURCES_STUDYPEDIA/course-a');
  await new Promise((resolve) => setTimeout(resolve, 5));
  canonicalValue = 'version-2';
  const second = sync.syncDocument('RESOURCES_STUDYPEDIA/course-a');
  await Promise.all([first, second]);
  assert.deepEqual(writes, ['version-1', 'version-2']);
});
