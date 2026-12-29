const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { PassThrough } = require('node:stream');
const registerRoutes = require('./d1-document-content');

function harness({
  actor = { uid: 'student-1' },
  document = {
    storageKey: 'documents/course/file.pdf',
    storageProvider: 'cloudflare-r2',
    storageR2Verified: true,
    fileName: 'lecture.pdf',
    status: 'free'
  }
} = {}) {
  const routes = new Map();
  let documentReads = 0;
  const app = { get(path, handler) { routes.set(path, handler); } };
  const adminAuth = {
    async verifyIdToken(token) {
      if (token !== 'valid-token') throw new Error('invalid token');
      return actor;
    }
  };
  const d1Client = {
    async getDocument(path) {
      documentReads += 1;
      assert.equal(path, 'RESOURCES_STUDYPEDIA/course/semesters/sem/courseunits/unit/documents/file');
      return { document: document ? { data: document } : null };
    }
  };
  registerRoutes(app, { adminAuth, d1Client });
  return { handler: routes.get('/api/document/content'), get documentReads() { return documentReads; } };
}

function makeResponse() {
  const stream = new PassThrough();
  const result = { statusCode: 200, headers: {}, body: null };
  stream.status = (code) => { result.statusCode = code; return stream; };
  stream.setHeader = (name, value) => { result.headers[name.toLowerCase()] = value; };
  stream.json = (body) => { result.body = body; return stream; };
  stream.redirect = (status, location) => {
    result.statusCode = status;
    result.headers.location = location;
    return stream;
  };
  return { stream, result };
}

const documentPath = 'RESOURCES_STUDYPEDIA/course/semesters/sem/courseunits/unit/documents/file';
const request = (overrides = {}) => ({
  query: { documentPath, ...(overrides.query || {}) },
  headers: { authorization: 'Bearer valid-token', ...(overrides.headers || {}) }
});

test('rejects missing and invalid Firebase tokens before reading D1', async () => {
  const h = harness();
  const missing = makeResponse();
  await h.handler(request({ headers: { authorization: '' } }), missing.stream);
  assert.equal(missing.result.statusCode, 401);
  const invalid = makeResponse();
  await h.handler(request({ headers: { authorization: 'Bearer invalid-token' } }), invalid.stream);
  assert.equal(invalid.result.statusCode, 401);
  assert.equal(h.documentReads, 0);
});

test('rejects anonymous accounts and malformed document paths before D1 access', async () => {
  const anonymous = harness({ actor: { uid: 'anon', firebase: { sign_in_provider: 'anonymous' } } });
  const denied = makeResponse();
  await anonymous.handler(request(), denied.stream);
  assert.equal(denied.result.statusCode, 403);
  assert.equal(anonymous.documentReads, 0);

  const malformed = harness();
  const badPath = makeResponse();
  await malformed.handler(request({ query: { documentPath: 'RESOURCES_STUDYPEDIA/../documents/file' } }), badPath.stream);
  assert.equal(badPath.result.statusCode, 400);
  assert.equal(malformed.documentReads, 0);
});

test('redirects authorized document requests to a signed Cloudflare edge URL', async () => {
  const h = harness();
  const originalFetch = global.fetch;
  const originalUrl = process.env.MEDIDOCS_STORAGE_GATEWAY_URL;
  const originalSecret = process.env.MEDIDOCS_STORAGE_GATEWAY_SECRET;
  const calls = [];
  process.env.MEDIDOCS_STORAGE_GATEWAY_URL = 'https://gateway.example.test';
  process.env.MEDIDOCS_STORAGE_GATEWAY_SECRET = 'gateway-secret';
  global.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify({ success: true, allowed: true }), { status: 200 });
  };
  const res = makeResponse();
  try {
    await h.handler(request({ query: { download: '1' }, headers: { range: 'bytes=0-7' } }), res.stream);
    assert.equal(res.result.statusCode, 302);
    assert.equal(res.result.headers['cache-control'], 'private, no-store');
    assert.equal(res.result.headers['referrer-policy'], 'no-referrer');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://gateway.example.test/v2/document-access');
    assert.equal(calls[0].init.headers.Authorization, 'Bearer gateway-secret');
    assert.deepEqual(JSON.parse(calls[0].init.body), { uid: 'student-1', documentPath });

    const target = new URL(res.result.headers.location);
    assert.equal(target.origin, 'https://gateway.example.test');
    assert.equal(target.pathname, '/v2/document-content');
    const [payload, signature] = target.searchParams.get('token').split('.');
    assert.equal(signature, crypto.createHmac('sha256', 'gateway-secret').update(payload).digest('base64url'));
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    assert.equal(claims.v, 1);
    assert.equal(claims.uid, 'student-1');
    assert.equal(claims.documentPath, documentPath);
    assert.equal(claims.storageKey, 'documents/course/file.pdf');
    assert.equal(claims.download, true);
    assert.equal(claims.filename, 'lecture.pdf');
    assert.ok(claims.expiresAt > Date.now());
    assert.ok(claims.expiresAt <= Date.now() + 30 * 60 * 1000 + 1000);
    assert.equal(h.documentReads, 1);
  } finally {
    global.fetch = originalFetch;
    if (originalUrl === undefined) delete process.env.MEDIDOCS_STORAGE_GATEWAY_URL;
    else process.env.MEDIDOCS_STORAGE_GATEWAY_URL = originalUrl;
    if (originalSecret === undefined) delete process.env.MEDIDOCS_STORAGE_GATEWAY_SECRET;
    else process.env.MEDIDOCS_STORAGE_GATEWAY_SECRET = originalSecret;
  }
});

test('preserves inline mode and rejects unverified or non-R2 storage metadata', async () => {
  const originalFetch = global.fetch;
  const originalUrl = process.env.MEDIDOCS_STORAGE_GATEWAY_URL;
  const originalSecret = process.env.MEDIDOCS_STORAGE_GATEWAY_SECRET;
  process.env.MEDIDOCS_STORAGE_GATEWAY_URL = 'https://gateway.example.test';
  process.env.MEDIDOCS_STORAGE_GATEWAY_SECRET = 'gateway-secret';
  global.fetch = async () => new Response(JSON.stringify({ allowed: true }), { status: 200 });
  try {
    const inline = harness();
    const inlineResponse = makeResponse();
    await inline.handler(request(), inlineResponse.stream);
    const inlineClaims = JSON.parse(Buffer.from(new URL(inlineResponse.result.headers.location).searchParams.get('token').split('.')[0], 'base64url').toString('utf8'));
    assert.equal(inlineClaims.download, false);

    for (const document of [
      { storageKey: 'documents/course/file.pdf', storageProvider: 'backblaze-b2', storageR2Verified: true },
      { storageKey: 'documents/course/file.pdf', storageProvider: 'cloudflare-r2', storageR2Verified: false },
      { storageKey: 'legacy/file.pdf', storageProvider: 'cloudflare-r2', storageR2Verified: true }
    ]) {
      const h = harness({ document });
      const res = makeResponse();
      await h.handler(request(), res.stream);
      assert.equal(res.result.statusCode, 409);
      assert.equal(h.documentReads, 1);
    }
  } finally {
    global.fetch = originalFetch;
    if (originalUrl === undefined) delete process.env.MEDIDOCS_STORAGE_GATEWAY_URL;
    else process.env.MEDIDOCS_STORAGE_GATEWAY_URL = originalUrl;
    if (originalSecret === undefined) delete process.env.MEDIDOCS_STORAGE_GATEWAY_SECRET;
    else process.env.MEDIDOCS_STORAGE_GATEWAY_SECRET = originalSecret;
  }
});

test('does not issue a signed URL when the Cloudflare entitlement check denies access', async () => {
  const h = harness();
  const originalFetch = global.fetch;
  const originalUrl = process.env.MEDIDOCS_STORAGE_GATEWAY_URL;
  const originalSecret = process.env.MEDIDOCS_STORAGE_GATEWAY_SECRET;
  process.env.MEDIDOCS_STORAGE_GATEWAY_URL = 'https://gateway.example.test';
  process.env.MEDIDOCS_STORAGE_GATEWAY_SECRET = 'gateway-secret';
  global.fetch = async () => new Response(JSON.stringify({ success: false, allowed: false, error: 'Premium subscription required.' }), { status: 403 });
  const res = makeResponse();
  try {
    await h.handler(request(), res.stream);
    assert.equal(res.result.statusCode, 403);
    assert.match(res.result.body.error, /Premium subscription required/);
    assert.equal(res.result.headers.location, undefined);
  } finally {
    global.fetch = originalFetch;
    if (originalUrl === undefined) delete process.env.MEDIDOCS_STORAGE_GATEWAY_URL;
    else process.env.MEDIDOCS_STORAGE_GATEWAY_URL = originalUrl;
    if (originalSecret === undefined) delete process.env.MEDIDOCS_STORAGE_GATEWAY_SECRET;
    else process.env.MEDIDOCS_STORAGE_GATEWAY_SECRET = originalSecret;
  }
});


test('returns a signed absolute Cloudflare URL for Office web-viewer handoff', async () => {
  const h = harness();
  const originalFetch = global.fetch;
  const originalUrl = process.env.MEDIDOCS_STORAGE_GATEWAY_URL;
  const originalSecret = process.env.MEDIDOCS_STORAGE_GATEWAY_SECRET;
  process.env.MEDIDOCS_STORAGE_GATEWAY_URL = 'https://gateway.example.test';
  process.env.MEDIDOCS_STORAGE_GATEWAY_SECRET = 'gateway-secret';
  global.fetch = async () => new Response(JSON.stringify({ success: true, allowed: true }), { status: 200 });
  const res = makeResponse();
  try {
    await h.handler(request({ query: { link: '1', ext: 'docx' } }), res.stream);
    assert.equal(res.result.statusCode, 200);
    assert.equal(res.result.body.success, true);
    const target = new URL(res.result.body.url);
    assert.equal(target.origin, 'https://gateway.example.test');
    assert.equal(target.pathname, '/v2/document-content');
    const claims = JSON.parse(Buffer.from(target.searchParams.get('token').split('.')[0], 'base64url').toString('utf8'));
    assert.equal(claims.download, false);
    assert.equal(claims.storageKey, 'documents/course/file.pdf');
    assert.equal(res.result.headers.location, undefined);
  } finally {
    global.fetch = originalFetch;
    if (originalUrl === undefined) delete process.env.MEDIDOCS_STORAGE_GATEWAY_URL;
    else process.env.MEDIDOCS_STORAGE_GATEWAY_URL = originalUrl;
    if (originalSecret === undefined) delete process.env.MEDIDOCS_STORAGE_GATEWAY_SECRET;
    else process.env.MEDIDOCS_STORAGE_GATEWAY_SECRET = originalSecret;
  }
});
