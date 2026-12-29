const test = require('node:test');
const assert = require('node:assert/strict');
const { PassThrough } = require('node:stream');
const registerRoutes = require('./d1-document-content');

function harness({ actor = { uid: 'student-1' }, document = { storageKey: 'documents/course/file.pdf', fileName: 'lecture.pdf', status: 'active' } } = {}) {
  const routes = new Map();
  let documentReads = 0;
  const app = { get(path, handler) { routes.set(path, handler); } };
  const adminAuth = { async verifyIdToken(token) {
    if (token !== 'valid-token') throw new Error('invalid token');
    return actor;
  } };
  const d1Client = { async getDocument(path) {
    documentReads += 1;
    assert.equal(path, 'RESOURCES_STUDYPEDIA/course/semesters/sem/courseunits/unit/documents/file');
    return { document: document ? { data: document } : null };
  } };
  registerRoutes(app, { adminAuth, d1Client });
  return { handler: routes.get('/api/document/content'), get documentReads() { return documentReads; } };
}

function makeResponse() {
  const stream = new PassThrough();
  const result = { statusCode: 200, headers: {}, body: null, text: '' };
  stream.status = (code) => { result.statusCode = code; return stream; };
  stream.setHeader = (name, value) => { result.headers[name.toLowerCase()] = value; };
  stream.json = (body) => { result.body = body; return stream; };
  stream.on('data', (chunk) => { result.text += chunk.toString(); });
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

test('streams authenticated Cloudflare content with range and safe inline headers', async () => {
  const h = harness();
  const originalFetch = global.fetch;
  const calls = [];
  global.process.env.MEDIDOCS_STORAGE_GATEWAY_URL = 'https://gateway.example.test';
  global.process.env.MEDIDOCS_STORAGE_GATEWAY_SECRET = 'gateway-secret';
  global.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    if (calls.length === 1) return new Response(JSON.stringify({ allowed: true }), { status: 200 });
    return new Response('PDF-PART', {
      status: 206,
      headers: {
        'content-type': 'application/pdf',
        'content-length': '8',
        'content-range': 'bytes 0-7/20',
        'accept-ranges': 'bytes',
        etag: '"doc-etag"'
      }
    });
  };
  const res = makeResponse();
  try {
    await h.handler(request({ headers: { range: 'bytes=0-7' } }), res.stream);
    // The route awaits stream.pipeline(), which resolves only after the response finishes.
    assert.equal(res.result.statusCode, 206);
    assert.equal(res.result.text, 'PDF-PART');
    assert.equal(res.result.headers['content-type'], 'application/pdf');
    assert.equal(res.result.headers['content-range'], 'bytes 0-7/20');
    assert.equal(res.result.headers['accept-ranges'], 'bytes');
    assert.match(res.result.headers['content-disposition'], /^inline;/);
    assert.equal(res.result.headers['cache-control'], 'private, no-store');
    assert.equal(calls.length, 2);
    assert.equal(calls[0].url, 'https://gateway.example.test/v2/document-access');
    assert.equal(calls[1].init.headers.Range, 'bytes=0-7');
    assert.equal(calls[1].init.headers.Authorization, 'Bearer gateway-secret');
    assert.equal(new URL(calls[1].url).searchParams.get('key'), 'documents/course/file.pdf');
  } finally {
    global.fetch = originalFetch;
    delete global.process.env.MEDIDOCS_STORAGE_GATEWAY_URL;
    delete global.process.env.MEDIDOCS_STORAGE_GATEWAY_SECRET;
  }
});

test('refuses document records that are not assigned to an approved storage key', async () => {
  const h = harness({ document: { storageKey: 'legacy/file.pdf', fileName: 'lecture.pdf' } });
  const res = makeResponse();
  await h.handler(request({ query: { download: '1' } }), res.stream);
  assert.equal(res.result.statusCode, 409);
  assert.match(res.result.body.error, /not yet been migrated/);
});
