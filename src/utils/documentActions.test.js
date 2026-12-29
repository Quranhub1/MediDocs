import {
  getDocumentContentUrl,
  getDocumentFullPath,
  readOnline
} from './documentActions';

jest.mock('../firebase', () => ({ auth: { currentUser: null } }));

describe('Cloudflare document routing', () => {
  const validDocument = {
    courseId: 'medicine',
    semesterId: 'semester-1',
    unitId: 'anatomy',
    id: 'lecture-1'
  };

  test('builds the canonical MediDocs resource path', () => {
    expect(getDocumentFullPath(validDocument)).toBe(
      'RESOURCES_STUDYPEDIA/medicine/semesters/semester-1/courseunits/anatomy/documents/lecture-1'
    );
  });

  test('accepts a correctly structured fullPath and normalizes leading slashes', () => {
    expect(getDocumentFullPath({
      fullPath: '/RESOURCES_STUDYPEDIA/medicine/semesters/semester-1/courseunits/anatomy/documents/lecture-1/'
    })).toBe(
      'RESOURCES_STUDYPEDIA/medicine/semesters/semester-1/courseunits/anatomy/documents/lecture-1'
    );
  });

  test.each([
    'RESOURCES_STUDYPEDIA/medicine/semesters/../courseunits/anatomy/documents/lecture-1',
    'RESOURCES_STUDYPEDIA/medicine/semesters/semester-1/courseunits/anatomy/documents',
    'RESOURCES_STUDYPEDIA/medicine/semesters/semester-1/courseunits/anatomy/documents/a/b'
  ])('rejects malformed or traversing resource path: %s', (fullPath) => {
    expect(getDocumentFullPath({ fullPath })).toBe('');
  });

  test('creates an authenticated content endpoint URL without using legacy source URLs', () => {
    const url = getDocumentContentUrl({
      ...validDocument,
      fileUrl: 'https://icedrive.net/legacy-file.pdf'
    });
    const parsed = new URL(url, 'https://medidocs.example');
    expect(parsed.pathname).toBe('/api/document/content');
    expect(parsed.searchParams.get('documentPath')).toBe(getDocumentFullPath(validDocument));
    expect(parsed.searchParams.has('download')).toBe(false);
  });

  test('adds download mode to the Cloudflare content endpoint', () => {
    const url = getDocumentContentUrl(validDocument, { download: true });
    expect(new URL(url, 'https://medidocs.example').searchParams.get('download')).toBe('1');
  });

  test('dispatches the Cloudflare reader event for a registered resource', () => {
    const handler = jest.fn();
    window.addEventListener('medidocs:read-document', handler);
    readOnline({ ...validDocument, fileUrl: 'https://icedrive.net/legacy-file.pdf' });
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler.mock.calls[0][0].detail.requiresAuthenticatedContent).toBe(true);
    window.removeEventListener('medidocs:read-document', handler);
  });

  test('reports unregistered resources instead of opening a legacy URL', () => {
    const handler = jest.fn();
    window.addEventListener('medidocs:document-action-error', handler);
    readOnline({ id: 'legacy-only', fileUrl: 'https://icedrive.net/legacy-file.pdf' });
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler.mock.calls[0][0].detail.message).toMatch(/not registered in Cloudflare/i);
    window.removeEventListener('medidocs:document-action-error', handler);
  });
});
