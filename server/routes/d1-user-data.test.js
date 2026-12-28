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
  await routes.get('POST /api/user-data/:collection')(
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
  await routes.get('POST /api/user-data/:collection')(
    request({ collection: 'payments' }, { reference: 'x' }), unsupported
  );
  assert.equal(unsupported.statusCode, 404);
  const malformed = response();
  await routes.get('POST /api/user-data/:collection')(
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
  await routes.get('DELETE /api/user-data/:collection/:id')(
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
  await routes.get('POST /api/user-data/:collection')(
    request({ collection: 'recentSearches' }, { term: '  anatomy  ', ignored: 'x' }), res
  );
  assert.equal(res.statusCode, 201);
  assert.equal(saved.data.term, 'anatomy');
  assert.equal(saved.data.ignored, undefined);
});


test('bookmark writes use a stable owner-scoped ID and validate field types and lengths', async () => {
  const paths = [];
  const routes = harness({ async verifyIdToken() { return { uid: 'owner-stable' }; } }, {
    async writeDocument(path) { paths.push(path); },
    async listDocuments() { return { documents: [] }; }
  });
  const handler = routes.get('POST /api/user-data/:collection');
  const first = response();
  const second = response();
  const payload = { documentId: 'document-42', title: 'Anatomy' };
  await handler(request({ collection: 'bookmarks' }, payload), first);
  await handler(request({ collection: 'bookmarks' }, payload), second);
  assert.equal(first.statusCode, 201);
  assert.equal(second.statusCode, 201);
  assert.equal(first.body.data.id, second.body.data.id);
  assert.equal(paths[0], paths[1]);

  const invalidType = response();
  await handler(request({ collection: 'bookmarks' }, { documentId: 'doc-1', title: { html: '<script>' } }), invalidType);
  assert.equal(invalidType.statusCode, 400);
  const tooLong = response();
  await handler(request({ collection: 'bookmarks' }, { documentId: 'doc-1', title: 'x'.repeat(501) }), tooLong);
  assert.equal(tooLong.statusCode, 400);
});


test('profile reads are served from D1 under the verified UID', async () => {
  let requestedPath = '';
  const routes = harness({ async verifyIdToken() { return { uid: 'profile-owner' }; } }, {
    async getDocument(path) {
      requestedPath = path;
      return { document: { data: { name: 'Owner', role: 'user' } } };
    }
  });
  const res = response();
  await routes.get('GET /api/user-data/profile')(request({ uid: 'attacker' }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.source, 'cloudflare-d1');
  assert.equal(res.body.data.name, 'Owner');
  assert.equal(requestedPath, 'users/profile-owner');
  assert.equal(res.headers['Cache-Control'], 'private, no-store');
});

test('profile writes cannot set privileged fields and create safe defaults in D1', async () => {
  let saved = null;
  const routes = harness({ async verifyIdToken() { return { uid: 'new-user', email: 'new@example.test' }; } }, {
    async getDocument() { return { document: null }; },
    async writeDocument(path, data, merge) { saved = { path, data, merge }; }
  });
  const res = response();
  await routes.post('POST /api/user-data/profile')(
    request({}, { name: 'New User', phone: '123', role: 'admin', banned: false, subscriptionApproved: true }),
    res
  );
  assert.equal(res.statusCode, 200);
  assert.equal(saved.path, 'users/new-user');
  assert.equal(saved.data.role, 'user');
  assert.equal(saved.data.subscriptionApproved, false);
  assert.equal(saved.data.banned, false);
  assert.equal(saved.data.email, 'new@example.test');
  assert.equal(saved.data.name, 'New User');
  assert.equal(saved.data.phone, '123');
  assert.equal(saved.data.subscriptionApproved, false);
});

test('profile writes reject invalid profile fields', async () => {
  const routes = harness({ async verifyIdToken() { return { uid: 'owner' }; } }, {
    async getDocument() { assert.fail('invalid profile must not read or write D1'); }
  });
  const res = response();
  await routes.post('POST /api/user-data/profile')(request({}, { name: { admin: true } }), res);
  assert.equal(res.statusCode, 400);
});

test('study summary is read from D1 using the verified Firebase UID', async () => {
  let pathSeen = '';
  const routes = harness({ async verifyIdToken() { return { uid: 'study-owner' }; } }, {
    async getDocument(path) { pathSeen = path; return { document: { data: { currentStreak: 4 } } }; }
  });
  const res = response();
  await routes.get('GET /api/user-data/study-summary')(request({ uid: 'attacker' }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.source, 'cloudflare-d1');
  assert.equal(res.body.data.currentStreak, 4);
  assert.equal(pathSeen, 'userStudyData/study-owner');
  assert.equal(res.headers['Cache-Control'], 'private, no-store');
});

test('study collection reads are allowlisted and scoped to the verified UID', async () => {
  let querySeen = null;
  const routes = harness({ async verifyIdToken() { return { uid: 'study-owner' }; } }, {
    async listDocuments(collection, parentPath, limit, offset) {
      querySeen = { collection, parentPath, limit, offset };
      return { documents: [{ id: 'card-1', data: { front: 'Q', back: 'A' } }] };
    }
  });
  const allowed = response();
  await routes.get('GET /api/user-data/:collection')(request({ collection: 'flashcards' }), allowed);
  assert.equal(allowed.statusCode, 200);
  assert.equal(allowed.body.source, 'cloudflare-d1');
  assert.equal(allowed.body.data[0].id, 'card-1');
  assert.deepEqual(querySeen, { collection: 'flashcards', parentPath: 'users/study-owner', limit: 100, offset: 0 });

  const denied = response();
  await routes.get('GET /api/user-data/:collection')(request({ collection: 'payments' }), denied);
  assert.equal(denied.statusCode, 404);
});
