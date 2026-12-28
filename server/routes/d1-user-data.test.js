const test = require('node:test');
const assert = require('node:assert/strict');
const registerRoutes = require('./d1-user-data');

function harness(adminAuth, d1Client) {
  const routes = new Map();
  const app = {
    get(path, handler) { routes.set('GET ' + path, handler); },
    post(path, handler) { routes.set('POST ' + path, handler); },
    delete(path, handler) { routes.set('DELETE ' + path, handler); }
  };
  registerRoutes(app, { adminAuth, d1Client });
  return routes;
}
function response() {
  return {
    statusCode: 200, headers: {}, body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
    setHeader(name, value) { this.headers[name] = value; }
  };
}
const request = (params = {}, body = {}, token = 'valid') => ({
  params, body, headers: token ? { authorization: 'Bearer ' + token } : {}
});

test('rejects missing and invalid Firebase ID tokens before D1 access', async () => {
  let calls = 0;
  const routes = harness({ async verifyIdToken() { throw new Error('invalid'); } }, {
    async listDocuments() { calls += 1; return { documents: [] }; }
  });
  const missing = response();
  await routes.get('GET /api/user-data/:collection')(request({ collection: 'bookmarks' }, {}, ''), missing);
  assert.equal(missing.statusCode, 401);
  const invalid = response();
  await routes.get('GET /api/user-data/:collection')(request({ collection: 'bookmarks' }), invalid);
  assert.equal(invalid.statusCode, 401);
  assert.equal(calls, 0);
});

test('derives the D1 owner path from the verified token, never a request UID', async () => {
  let pathSeen = '';
  const routes = harness({ async verifyIdToken() { return { uid: 'verified-owner' }; } }, {
    async writeDocument(path) { pathSeen = path; },
    async listDocuments() { return { documents: [] }; }
  });
  const res = response();
  await routes.post('POST /api/user-data/:collection')(
    request({ collection: 'bookmarks', uid: 'attacker' }, { documentId: 'doc-1', title: 'A title', uid: 'attacker' }),
    res
  );
  assert.equal(res.statusCode, 201);
  assert.match(pathSeen, /^users\/verified-owner\/bookmarks\//);
  assert.doesNotMatch(pathSeen, /attacker/);
  assert.equal(res.body.data.uid, undefined);
});

test('rejects unsupported collections and malformed bookmark payloads', async () => {
  const routes = harness({ async verifyIdToken() { return { uid: 'owner' }; } }, {
    async writeDocument() { assert.fail('invalid payload must not write'); }
  });
  const unsupported = response();
  await routes.post('POST /api/user-data/:collection')(
    request({ collection: 'payments' }, { reference: 'x' }), unsupported
  );
  assert.equal(unsupported.statusCode, 404);
  const malformed = response();
  await routes.post('POST /api/user-data/:collection')(
    request({ collection: 'bookmarks' }, { title: 'Missing document ID' }), malformed
  );
  assert.equal(malformed.statusCode, 400);
});

test('deletes only within the authenticated owner path', async () => {
  let deletedPath = '';
  const routes = harness({ async verifyIdToken() { return { uid: 'owner-1' }; } }, {
    async deleteDocument(path) { deletedPath = path; }
  });
  const res = response();
  await routes.delete('DELETE /api/user-data/:collection/:id')(
    request({ collection: 'bookmarks', id: 'bookmark-1', uid: 'other-user' }), res
  );
  assert.equal(res.statusCode, 200);
  assert.equal(deletedPath, 'users/owner-1/bookmarks/bookmark-1');
});

test('recent search records accept only bounded terms', async () => {
  let saved = null;
  const routes = harness({ async verifyIdToken() { return { uid: 'owner' }; } }, {
    async writeDocument(path, data) { saved = { path, data }; },
    async listDocuments() { return { documents: [] }; }
  });
  const res = response();
  await routes.post('POST /api/user-data/:collection')(
    request({ collection: 'recentSearches' }, { term: '  anatomy  ', ignored: 'x' }), res
  );
  assert.equal(res.statusCode, 201);
  assert.equal(saved.data.term, 'anatomy');
  assert.equal(saved.data.ignored, undefined);
});
