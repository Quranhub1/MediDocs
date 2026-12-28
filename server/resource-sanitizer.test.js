const test = require('node:test');
const assert = require('node:assert/strict');
const { sanitizeResourceDocument } = require('./resource-sanitizer');

const path = 'RESOURCES_STUDYPEDIA/course-a/semesters/sem-1/courseunits/unit-a/documents/doc-a';

test('public resource projection removes provider URLs but preserves display metadata', () => {
  const result = sanitizeResourceDocument({
    id: 'doc-a',
    path,
    data: {
      title: 'Anatomy notes',
      fileName: 'anatomy.pdf',
      fileUrl: 'https://drive.google.com/file/d/private-id/view',
      download_url: 'https://cdn.example.test/private-download',
      thumbnailUrl: 'https://cdn.example.test/thumbnail.jpg',
      status: 'free',
      requiresAuthenticatedContent: false
    }
  });

  assert.equal(result.title, 'Anatomy notes');
  assert.equal(result.fileName, 'anatomy.pdf');
  assert.equal(result.thumbnailUrl, 'https://cdn.example.test/thumbnail.jpg');
  assert.equal(result.fullPath, path);
  assert.equal(result.requiresAuthenticatedContent, true);
  assert.equal('fileUrl' in result, false);
  assert.equal('download_url' in result, false);
});

test('nested and alternate source fields are removed from public responses', () => {
  const result = sanitizeResourceDocument({
    id: 'doc-a',
    path,
    data: {
      title: 'Pharmacology',
      file: { url: 'https://mega.nz/file/private', downloadUrl: 'https://mega.nz/download/private' },
      sourceURL: 'https://1drv.ms/u/s!private',
      document_link: 'https://dropbox.com/s/private'
    }
  });

  assert.equal(result.requiresAuthenticatedContent, true);
  assert.equal('file' in result, false);
  assert.equal('sourceURL' in result, false);
  assert.equal('document_link' in result, false);
});

test('non-URL legacy storage paths remain available without exposing an external URL', () => {
  const result = sanitizeResourceDocument({
    id: 'doc-a',
    path,
    data: {
      title: 'Legacy PDF',
      filePath: 'legacy/documents/anatomy.pdf',
      requiresAuthenticatedContent: true,
      requiresFirebaseStorageAuth: true,
      legacyStorageBucket: 'attacker-bucket',
      legacyStoragePath: 'attacker/file.pdf'
    }
  });

  assert.equal(result.filePath, 'legacy/documents/anatomy.pdf');
  assert.equal(result.requiresAuthenticatedContent, undefined);
  assert.equal(result.requiresFirebaseStorageAuth, undefined);
  assert.equal(result.legacyStorageBucket, undefined);
  assert.equal(result.legacyStoragePath, undefined);
});

const registerResourceRoutes = require('./routes/resources');

const makeResponse = () => {
  const result = { statusCode: 200, headers: {}, body: null };
  return {
    result,
    setHeader(name, value) { result.headers[name] = value; return this; },
    status(code) { result.statusCode = code; return this; },
    json(body) { result.body = body; return this; }
  };
};

test('public resource collection endpoint redacts source links and disables caching', async () => {
  const routes = {};
  const app = { get(pathname, handler) { routes[pathname] = handler; } };
  const d1Client = {
    async listDocuments() {
      return {
        documents: [{
          id: 'doc-a',
          path,
          data: {
            title: 'Anatomy notes',
            fileUrl: 'https://drive.google.com/file/d/private-id/view',
            filePath: 'https://cdn.example.test/private-file'
          }
        }]
      };
    }
  };
  registerResourceRoutes(app, d1Client);
  const response = makeResponse();

  await routes['/api/resources/collection']({
    query: { path: 'RESOURCES_STUDYPEDIA/course-a/semesters/sem-1/courseunits/unit-a/documents' }
  }, response);

  assert.equal(response.result.statusCode, 200);
  assert.equal(response.result.headers['Cache-Control'], 'no-store');
  assert.equal(response.result.body.data[0].fileUrl, undefined);
  assert.equal(response.result.body.data[0].filePath, undefined);
  assert.equal(response.result.body.data[0].requiresAuthenticatedContent, true);
});

test('public resource index endpoint redacts provider links in every indexed document', async () => {
  const routes = {};
  const app = { get(pathname, handler) { routes[pathname] = handler; } };
  const document = {
    id: 'doc-a',
    path,
    data: {
      title: 'Anatomy notes',
      fileUrl: 'https://drive.google.com/file/d/private-id/view',
      downloadUrl: 'https://cdn.example.test/private-download',
      file: { url: 'https://mega.nz/file/private' }
    }
  };
  const d1Client = {
    async listDocuments(collectionName) {
      return {
        documents: collectionName === 'RESOURCES_STUDYPEDIA'
          ? [{ id: 'course-a', path: 'RESOURCES_STUDYPEDIA/course-a', data: { name: 'Course A' } }]
          : []
      };
    },
    async queryCollectionGroup(collectionName) {
      if (collectionName === 'semesters') return {
        documents: [{ id: 'sem-1', path: 'RESOURCES_STUDYPEDIA/course-a/semesters/sem-1', data: { name: 'Semester 1' } }]
      };
      if (collectionName === 'courseunits') return {
        documents: [{ id: 'unit-a', path: 'RESOURCES_STUDYPEDIA/course-a/semesters/sem-1/courseunits/unit-a', data: { name: 'Unit A' } }]
      };
      if (collectionName === 'documents') return { documents: [document] };
      return { documents: [] };
    }
  };
  registerResourceRoutes(app, d1Client);
  const response = makeResponse();

  await routes['/api/resources/index']({ query: { limit: '50' } }, response);

  assert.equal(response.result.statusCode, 200);
  assert.equal(response.result.headers['Cache-Control'], 'no-store');
  assert.equal(response.result.body.data.length, 1);
  assert.equal(response.result.body.data[0].fileUrl, undefined);
  assert.equal(response.result.body.data[0].downloadUrl, undefined);
  assert.equal(response.result.body.data[0].file, undefined);
  assert.equal(response.result.body.data[0].requiresAuthenticatedContent, true);
});

test('Firebase Storage download tokens are redacted and converted to authenticated object references', () => {
  const result = sanitizeResourceDocument({
    id: 'doc-a',
    path,
    data: {
      title: 'Legacy Firebase file',
      fileUrl: 'https://firebasestorage.googleapis.com/v0/b/medidocs.appspot.com/o/RESOURCES%2Ffile.pdf?alt=media&token=private-token'
    }
  });

  assert.equal(result.fileUrl, undefined);
  assert.equal(result.requiresAuthenticatedContent, undefined);
  assert.equal(result.requiresFirebaseStorageAuth, true);
  assert.equal(result.legacyStorageBucket, 'medidocs.appspot.com');
  assert.equal(result.legacyStoragePath, 'RESOURCES/file.pdf');
  assert.equal(JSON.stringify(result).includes('private-token'), false);
});
