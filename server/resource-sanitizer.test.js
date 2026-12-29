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



test('MediDocs-managed object references survive the public index as authenticated identifiers', () => {
  const storageRef = 'medidocs-storage://documents/course-a/sem-1/unit-a/123_anatomy.pdf';
  const result = sanitizeResourceDocument({
    id: 'doc-a',
    path,
    data: {
      title: 'Managed anatomy PDF',
      fileUrl: storageRef,
      filePath: storageRef,
      fileName: 'anatomy.pdf',
      mimeType: 'application/pdf',
      storageProvider: 'backblaze-b2',
      storageObjectId: 'private-object-id',
      storageObjectKey: 'documents/course-a/sem-1/unit-a/123_anatomy.pdf',
      storageKey: 'documents/course-a/sem-1/unit-a/123_anatomy.pdf',
      bucketName: 'medidocs-archive',
      fileId: 'private-provider-file-id',
      sha1: 'private-provider-checksum'
    }
  });

  assert.equal(result.fileUrl, storageRef);
  assert.equal(result.filePath, storageRef);
  assert.equal(result.fileName, 'anatomy.pdf');
  assert.equal(result.mimeType, 'application/pdf');
  assert.equal(result.fullPath, path);
  assert.equal(result.requiresAuthenticatedContent, true);
  assert.equal('storageObjectId' in result, false);
  assert.equal('storageObjectKey' in result, false);
  assert.equal('storageProvider' in result, false);
  assert.equal('storageKey' in result, false);
  assert.equal('bucketName' in result, false);
  assert.equal('fileId' in result, false);
  assert.equal('sha1' in result, false);
});

test('external provider URLs remain stripped even when a MediDocs reference is also present', () => {
  const result = sanitizeResourceDocument({
    id: 'doc-a',
    path,
    data: {
      fileUrl: 'medidocs-storage://documents/private.pdf',
      downloadUrl: 'https://provider.example/private-object'
    }
  });

  assert.equal(result.fileUrl, 'medidocs-storage://documents/private.pdf');
  assert.equal(result.requiresAuthenticatedContent, true);
  assert.equal('downloadUrl' in result, false);
});
