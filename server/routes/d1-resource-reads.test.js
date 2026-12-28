const test = require('node:test');
const assert = require('node:assert/strict');
const registerRoutes = require('./d1-resource-reads');
process.env.MEDIDOCS_D1_API_URL = 'https://d1.example.test';
process.env.MEDIDOCS_D1_API_SECRET = 'test-secret';
const makeResponse = () => {
  const result = { statusCode: 200, headers: {}, body: null };
  return {
    result,
    setHeader(name, value) { result.headers[name] = value; return this; },
    status(code) { result.statusCode = code; return this; },
    json(body) { result.body = body; return this; }
  };
};
test('D1 index serves imported records, marks the result partial, and removes source URLs', async () => {
  const routes = {}, path = 'RESOURCES_STUDYPEDIA/course-a/semesters/sem-1/courseunits/unit-a/documents/doc-a';
  const app = { get(route, handler) { routes[route] = handler; } };
  const d1 = {
    async listDocuments(name) {
      return { documents: name === 'RESOURCES_STUDYPEDIA'
        ? [{ id: 'course-a', path: 'RESOURCES_STUDYPEDIA/course-a', data: { name: 'Course A' } }] : [] };
    },
    async queryCollectionGroup(name, filters, limit, offset) {
      if (name === 'semesters') return { documents: [{ id: 'sem-1', path: 'RESOURCES_STUDYPEDIA/course-a/semesters/sem-1', data: { name: 'Semester 1' } }] };
      if (name === 'courseunits') return { documents: [{ id: 'unit-a', path: 'RESOURCES_STUDYPEDIA/course-a/semesters/sem-1/courseunits/unit-a', data: { name: 'Unit A' } }] };
      if (name === 'documents' && offset === 0) return { documents: [{ id: 'doc-a', path, data: { title: 'Anatomy', fileUrl: 'https://drive.google.com/private/file' } }] };
      return { documents: [] };
    }
  };
  registerRoutes(app, d1);
  const response = makeResponse();
  await routes['/api/resources/index']({ query: { limit: '50' } }, response, () => assert.fail('Unexpected Firestore fallback'));
  assert.equal(response.result.statusCode, 200);
  assert.equal(response.result.body.source, 'cloudflare-d1');
  assert.equal(response.result.body.partial, true);
  assert.equal(response.result.body.data[0].title, 'Anatomy');
  assert.equal(response.result.body.data[0].fileUrl, undefined);
  assert.equal(response.result.body.data[0].requiresAuthenticatedContent, true);
});
test('empty D1 collection returns an empty D1 response without Firestore fallback', async () => {
  const routes = {}, app = { get(route, handler) { routes[route] = handler; } };
  registerRoutes(app, { async listDocuments() { return { documents: [] }; } });
  const response = makeResponse();
  await routes['/api/resources/collection'](
    { query: { path: 'RESOURCES_STUDYPEDIA/course-a/semesters/sem-1/documents' } },
    response, () => assert.fail('Firestore fallback must not run')
  );
  assert.equal(response.result.body.success, true);
  assert.equal(response.result.body.source, 'cloudflare-d1');
  assert.deepEqual(response.result.body.data, []);
});

test('D1 gateway errors return an error response and never invoke Firestore fallback', async () => {
  const routes = {}, app = { get(route, handler) { routes[route] = handler; } };
  registerRoutes(app, {
    async listDocuments() { throw new Error('401 Unauthorized'); }
  });
  const response = makeResponse();
  await routes['/api/resources/collection'](
    { query: { path: 'RESOURCES_STUDYPEDIA/course-a/semesters' } },
    response,
    () => assert.fail('Firestore fallback must not run')
  );
  assert.equal(response.result.statusCode, 502);
  assert.equal(response.result.body.source, 'cloudflare-d1');
  assert.match(response.result.body.error, /Cloudflare D1/);
});
