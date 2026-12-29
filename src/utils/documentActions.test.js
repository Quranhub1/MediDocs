jest.mock('../firebase', () => ({ auth: { currentUser: null }, storage: null }));

import { isIcedriveShareUrl, readOnline } from './documentActions';

describe('Icedrive Read Online fallback', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    window.history.replaceState({}, '', '/');
  });

  test('recognizes only HTTPS Icedrive share hosts', () => {
    expect(isIcedriveShareUrl('https://icedrive.net/s/example')).toBe(true);
    expect(isIcedriveShareUrl('https://icedrive.io/s/example')).toBe(true);
    expect(isIcedriveShareUrl('http://icedrive.net/s/example')).toBe(false);
    expect(isIcedriveShareUrl('https://icedrive.net.attacker.example/s/example')).toBe(false);
    expect(isIcedriveShareUrl('https://example.com/file.pdf')).toBe(false);
  });

  test('opens an Icedrive public share directly and does not dispatch the in-app reader', () => {
    const opened = { opener: window };
    const openSpy = jest.spyOn(window, 'open').mockReturnValue(opened);
    const dispatchSpy = jest.spyOn(window, 'dispatchEvent');

    readOnline({
      id: 'doc-1',
      title: 'Study notes',
      fileUrl: 'https://icedrive.net/s/yA96FBabjVfjgy8WTjv7ThRu4Q9g'
    });

    expect(openSpy).toHaveBeenCalledWith(
      'https://icedrive.net/s/yA96FBabjVfjgy8WTjv7ThRu4Q9g',
      '_blank'
    );
    expect(opened.opener).toBeNull();
    expect(dispatchSpy).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'medidocs:read-document' })
    );
  });

  test('reports when the browser blocks the Icedrive share popup', () => {
    jest.spyOn(window, 'open').mockReturnValue(null);
    const errors = [];
    const listener = (event) => errors.push(event.detail);
    window.addEventListener('medidocs:document-action-error', listener);

    readOnline({ fileUrl: 'https://icedrive.net/s/example' });

    window.removeEventListener('medidocs:document-action-error', listener);
    expect(errors).toEqual([
      { action: 'read', message: 'Allow pop-ups to open this Icedrive document.' }
    ]);
  });

  test('keeps non-Icedrive cloud documents in the MediDocs reader flow', () => {
    const dispatchSpy = jest.spyOn(window, 'dispatchEvent');
    readOnline({
      id: 'doc-2',
      fileUrl: 'https://drive.google.com/file/d/example/view',
      fullPath: 'RESOURCES_STUDYPEDIA/course/semesters/sem/courseunits/unit/documents/doc-2'
    });
    expect(dispatchSpy).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'medidocs:read-document' })
    );
  });
});
