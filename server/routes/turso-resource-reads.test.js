const test = require('node:test');
const assert = require('node:assert/strict');
const registerRoutes = require('./turso-resource-reads');
process.env.TURSO_DATABASE_URL = 'libsql://example.turso.io';
process.env.TURSO_AUTH_TOKEN = 'test-token';
const makeResponse = () => {
  const result = { statusCode: 200, headers: {}, body: null };
  return {
    result,
    setHeader(name, value) { result.headers[name] = value; return this; },
    status(code) { result.statusCode = code; return this; },
    json(body) { result.body = body; return this; }
  };
};
test('Turso index serves imported records, marks the result partial, and removes source URLs', async () => {
  const routes = {}, path = 'RESOURCES_STUDYPEDIA/course-a/semesters/sem-1/courseunits/unit-a/documents/doc-a';
  const app = { locals: {}, get(route, ...handlers) { routes[route] = handlers[handlers.length - 1]; } };
  const turso = {
    async listDocuments(name, parentPath, limit, cursor) {
      return { documents: name === 'RESOURCES_STUDYPEDIA' && !cursor?.afterPath
        ? [{ id: 'course-a', path: 'RESOURCES_STUDYPEDIA/course-a', data: { name: 'Course A' } }] : [] };
    },
    async queryCollectionGroup(name, filters, limit, cursor) {
      if (cursor?.afterPath) return { documents: [] };
      if (name === 'semesters') return { documents: [{ id: 'sem-1', path: 'RESOURCES_STUDYPEDIA/course-a/semesters/sem-1', data: { name: 'Semester 1' } }] };
      if (name === 'courseunits') return { documents: [{ id: 'unit-a', path: 'RESOURCES_STUDYPEDIA/course-a/semesters/sem-1/courseunits/unit-a', data: { name: 'Unit A' } }] };
      if (name === 'documents') return { documents: [{ id: 'doc-a', path, data: { title: 'Anatomy', fileUrl: 'https://drive.google.com/private/file' } }] };
      return { documents: [] };
    },
    async countCollectionGroup() { return 1; }
  };
  registerRoutes(app, turso, { authenticateAdminRequest: async () => ({ uid: 'admin' }) });
  const response = makeResponse();
  await routes['/api/resources/index']({ query: { limit: '50' } }, response, () => assert.fail('Unexpected Firestore fallback'));
  assert.equal(response.result.statusCode, 200);
  assert.equal(response.result.body.source, 'turso');
  assert.equal(response.result.body.partial, true);
  assert.equal(response.result.body.data[0].title, 'Anatomy');
  assert.equal(response.result.body.data[0].fileUrl, undefined);
  assert.equal(response.result.body.data[0].requiresAuthenticatedContent, true);
});
test('empty Turso collection returns an authoritative empty result without fallback', async () => {
  const routes = {}, app = { locals: {}, get(route, ...handlers) { routes[route] = handlers[handlers.length - 1]; } };
  registerRoutes(app, { async listDocuments() { return { documents: [] }; }, async countCollectionGroup() { return 0; } });
  const response = makeResponse();
  await routes['/api/resources/collection'](
    { query: { path: 'RESOURCES_STUDYPEDIA/course-a/semesters/sem-1/documents' } },
    response, () => assert.fail('Must not delegate to another data source')
  );
  assert.equal(response.result.statusCode, 200);
  assert.deepEqual(response.result.body.data, []);
  assert.equal(response.result.body.source, 'turso');
});


test('administrator catalogue endpoint authenticates and reads only the Turso index', async () => {
  const routes = {}, path = 'RESOURCES_STUDYPEDIA/course-a/semesters/sem-1/courseunits/unit-a/documents/doc-a';
  let authCalls = 0;
  const app = { locals: {}, get(route, ...handlers) { routes[route] = handlers[handlers.length - 1]; } };
  const turso = {
    async listDocuments(name, parentPath, limit, cursor) {
      return { documents: name === 'RESOURCES_STUDYPEDIA' && !cursor?.afterPath
        ? [{ id: 'course-a', path: 'RESOURCES_STUDYPEDIA/course-a', data: { name: 'Course A' } }] : [] };
    },
    async queryCollectionGroup(name, filters, limit, cursor) {
      if (cursor?.afterPath) return { documents: [] };
      if (name === 'semesters') return { documents: [{ id: 'sem-1', path: 'RESOURCES_STUDYPEDIA/course-a/semesters/sem-1', data: { name: 'Semester 1' } }] };
      if (name === 'courseunits') return { documents: [{ id: 'unit-a', path: 'RESOURCES_STUDYPEDIA/course-a/semesters/sem-1/courseunits/unit-a', data: { name: 'Unit A' } }] };
      if (name === 'documents') return { documents: [{ id: 'doc-a', path, data: { title: 'Anatomy', status: 'free' } }] };
      return { documents: [] };
    },
    async countCollectionGroup() { return 1; }
  };
  registerRoutes(app, turso, { authenticateAdminRequest: async () => { authCalls += 1; return { uid: 'admin' }; } });
  const response = makeResponse();
  await routes['/api/admin/resources/index']({ query: {} }, response);
  assert.equal(authCalls, 1);
  assert.equal(response.result.statusCode, 200);
  assert.equal(response.result.body.source, 'turso');
  assert.equal(response.result.body.data.length, 1);
  assert.equal(response.result.body.courses[0].name, 'Course A');
  assert.equal(response.result.body.totalDocuments, 1);
});

test('resource count is served from Turso and cached', async () => {
  const routes = {}, app = { locals: {}, get(route, ...handlers) { routes[route] = handlers[handlers.length - 1]; } };
  let reads = 0;
  registerRoutes(app, {
    async countCollectionGroup() { reads += 1; return 8857; },
    async listDocuments() { return { documents: [] }; },
    async queryCollectionGroup() { return { documents: [] }; }
  });
  const first = makeResponse();
  await routes['/api/resources/count']({}, first);
  const second = makeResponse();
  await routes['/api/resources/count']({}, second);
  assert.equal(first.result.body.source, 'turso');
  assert.equal(first.result.body.totalDocuments, 8857);
  assert.equal(second.result.body.cached, true);
  assert.equal(reads, 1);
});
