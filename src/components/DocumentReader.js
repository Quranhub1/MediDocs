import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Bookmark,
  ChevronLeft,
  ChevronRight,
  Download,
  FileText,
  Maximize2,
  Minimize2,
  RotateCcw,
  X,
  ZoomIn,
  ZoomOut
} from 'lucide-react';
import { useTheme } from '../context/ThemeContext';
import { useBookmarks } from '../context/BookmarkContext';
import {
  downloadDocument,
  getDocumentContentUrl,
  getDocumentFileName,
  getDocumentFullPath,
  getDocumentHostName,
  getDocumentUrl,
  isValidDocumentUrl
} from '../utils/documentActions';
import { getBlob, getDownloadURL, getStorage, ref } from 'firebase/storage';
import { auth, storage } from '../firebase';
import AdUnit from './AdUnit';
import PdfViewer from './PdfViewer';
import { getExtension, getMimeExtension, getViewerKind, sniffExtension } from '../utils/documentType';

const READER_PROGRESS_KEY = 'medidocs_reader_page_v1';
// Slow mobile connections need time to fetch the file.
const LOAD_TIMEOUT_MS = 120000;

const getDispositionFileName = (header) => {
  const encoded = String(header || '').match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  if (encoded) {
    try {
      return decodeURIComponent(encoded);
    } catch {
      // Fall back to the plain filename below.
    }
  }
  return String(header || '').match(/filename="([^"]+)"/i)?.[1] || '';
};

const officeViewerUrl = (fileUrl) =>
  'https://view.officeapps.live.com/op/embed.aspx?src=' + encodeURIComponent(fileUrl);

// Load a cloud document through the MediDocs server and choose its viewer.
const openCloudDocument = async (url, hint, signal) => {
  const currentUser = auth?.currentUser;
  if (!currentUser || currentUser.isAnonymous) {
    throw new Error('Sign in with a registered MediDocs account to open this document.');
  }
  const headers = { Authorization: `Bearer ${await currentUser.getIdToken()}` };
  const request = async (target) => {
    const response = await fetch(target, { headers, signal });
    if (!response.ok) {
      const payload = await response.json().catch(() => ({}));
      throw new Error(payload.error || `The document could not be downloaded (error ${response.status}).`);
    }
    return response;
  };
  // Microsoft fetches Office files itself, using a short-lived link.
  const openOffice = async (extension) => {
    const { url: link } = await (await request(`${url}&link=1&ext=${extension}`)).json();
    const viewerSource = /^https?:\/\//i.test(link) ? link : window.location.origin + link;
    return { kind: 'office', src: officeViewerUrl(viewerSource) };
  };

  const response = await request(url);
  const mime = response.headers.get('content-type');
  if (String(mime || '').startsWith('text/html')) {
    throw new Error('The file link returned a web page instead of the document. Check that the file is shared publicly.');
  }
  const named =
    getExtension(getDispositionFileName(response.headers.get('content-disposition'))) ||
    getMimeExtension(mime);
  if (getViewerKind(named) === 'office') {
    // No need to use the student's data downloading it here as well.
    response.body?.cancel().catch(() => {});
    return openOffice(named);
  }

  const blob = await response.blob();
  const data = await new Response(blob).arrayBuffer();
  const extension = sniffExtension(data, named || hint) || 'pdf';
  const kind = getViewerKind(extension);
  if (kind === 'office') return openOffice(extension);
  if (kind === 'image') return { kind, src: URL.createObjectURL(blob) };
  return { kind: 'pdf', source: { data } };
};

const readSavedPage = (docKey) => {
  if (!docKey) return 1;
  try {
    const map = JSON.parse(localStorage.getItem(READER_PROGRESS_KEY) || '{}');
    const saved = Number(map?.[docKey]);
    return Number.isFinite(saved) && saved >= 1 ? Math.floor(saved) : 1;
  } catch {
    return 1;
  }
};

const writeSavedPage = (docKey, pageNumber) => {
  if (!docKey || !Number.isFinite(Number(pageNumber)) || Number(pageNumber) < 1) return;
  try {
    const map = JSON.parse(localStorage.getItem(READER_PROGRESS_KEY) || '{}');
    map[docKey] = Math.floor(Number(pageNumber));
    const keys = Object.keys(map);
    if (keys.length > 200) {
      keys.slice(0, keys.length - 200).forEach((k) => delete map[k]);
    }
    localStorage.setItem(READER_PROGRESS_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors
  }
};

const getFileTypeBadge = (fileName) => {
  const ext = String(fileName || '').split('.').pop().toLowerCase();
  if (ext === 'pdf') return { label: 'PDF', cls: 'bg-rose-500/15 text-rose-400 border-rose-500/30' };
  if (['doc', 'docx'].includes(ext)) return { label: 'DOC', cls: 'bg-blue-500/15 text-blue-400 border-blue-500/30' };
  if (['ppt', 'pptx'].includes(ext)) return { label: 'PPT', cls: 'bg-amber-500/15 text-amber-400 border-amber-500/30' };
  if (['xls', 'xlsx'].includes(ext)) return { label: 'XLS', cls: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30' };
  if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg', 'bmp', 'tif', 'tiff'].includes(ext)) {
    return { label: 'IMG', cls: 'bg-purple-500/15 text-purple-400 border-purple-500/30' };
  }
  return { label: 'FILE', cls: 'bg-slate-500/15 text-slate-300 border-slate-500/30' };
};

const DocumentReader = ({ document: doc, onClose, onProgress, onDownload }) => {
  const { theme } = useTheme();
  const { isBookmarked, toggleBookmark } = useBookmarks();
  const containerRef = useRef(null);
  const pdfRef = useRef(null);
  const loadTimeoutRef = useRef(null);
  const docRef = useRef(doc);
  docRef.current = doc;
  const sessionStartedRef = useRef(null);
  const lastProgressFlushRef = useRef(0);

  const [zoomPercent, setZoomPercent] = useState(100);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageCount, setPageCount] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [view, setView] = useState(null);
  const [documentLoaded, setDocumentLoaded] = useState(false);
  const [contentError, setContentError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  const resolvedFullPath = getDocumentFullPath(doc);
  const normalizedDoc = doc ? { ...doc, ...(resolvedFullPath ? { fullPath: resolvedFullPath } : {}) } : null;
  const docKey = resolvedFullPath || doc?.id || '';
  const filePath = getDocumentUrl(normalizedDoc) || '';
  const validUrl = isValidDocumentUrl(normalizedDoc);
  const provider = getDocumentHostName(filePath);
  const fileName = getDocumentFileName(normalizedDoc);
  const contentUrl = getDocumentContentUrl(normalizedDoc);
  const cloudSource = Boolean(contentUrl);
  const badge = getFileTypeBadge(fileName);
  const bookmarked = Boolean(doc?.id && isBookmarked?.(doc.id));
  const medianetAdUnitId = (process.env.REACT_APP_MEDIANET_AD_UNIT_ID || '').trim();
  const hasRealAdUnit = Boolean(medianetAdUnitId && medianetAdUnitId !== 'YOUR_MEDIANET_AD_UNIT_ID');

  const applyZoom = useCallback((nextPercent) => {
    setZoomPercent(Math.max(50, Math.min(250, nextPercent)));
  }, []);

  const goToPage = useCallback((targetPage) => {
    if (pageCount <= 0) return;
    const clamped = Math.max(1, Math.min(pageCount, targetPage));
    pdfRef.current?.goToPage(clamped);
    setCurrentPage(clamped);
    writeSavedPage(docKey, clamped);
  }, [pageCount, docKey]);

  const toggleFullscreen = useCallback(async () => {
    try {
      if (!document.fullscreenElement) {
        await containerRef.current?.requestFullscreen?.();
      } else {
        await document.exitFullscreen?.();
      }
    } catch (error) {
      console.error('[DocumentReader] fullscreen error:', error);
    }
  }, []);

  const flushProgress = useCallback(() => {
    if (!sessionStartedRef.current || !onProgress) return;
    const now = Date.now();
    const seconds = Math.max(0, Math.floor((now - sessionStartedRef.current) / 1000));
    const delta = Math.max(0, seconds - lastProgressFlushRef.current);
    if (delta < 5) return;
    lastProgressFlushRef.current = seconds;
    onProgress(delta, null);
  }, [onProgress]);

  useEffect(() => {
    sessionStartedRef.current = Date.now();
    lastProgressFlushRef.current = 0;

    // Persist reader progress once per minute; visibility/close still flushes promptly.
    const timer = window.setInterval(flushProgress, 60000);
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        sessionStartedRef.current = Date.now() - (lastProgressFlushRef.current * 1000);
      } else {
        flushProgress();
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      window.clearInterval(timer);
      flushProgress();
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [doc, onProgress, flushProgress]);

  useEffect(() => {
    setIsFullscreen(Boolean(document.fullscreenElement));
    const handleFullscreenChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    const handleKeyDown = (event) => {
      const tag = event.target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (event.key === 'Escape' && !document.fullscreenElement) {
        onClose?.();
      } else if (event.key === 'ArrowLeft') {
        goToPage(currentPage - 1);
      } else if (event.key === 'ArrowRight') {
        goToPage(currentPage + 1);
      } else if (event.key === '+' || event.key === '=') {
        applyZoom(zoomPercent + 15);
      } else if (event.key === '-') {
        applyZoom(zoomPercent - 15);
      } else if (event.key.toLowerCase() === 'f' && !event.ctrlKey && !event.metaKey) {
        void toggleFullscreen();
      }
    };
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [onClose, currentPage, goToPage, zoomPercent, applyZoom, toggleFullscreen]);

  const markLoaded = useCallback(() => {
    window.clearTimeout(loadTimeoutRef.current);
    // A slow load can finish after the timeout message was shown.
    setContentError('');
    setDocumentLoaded(true);
  }, []);

  const markFailed = useCallback((error) => {
    window.clearTimeout(loadTimeoutRef.current);
    console.error('[DocumentReader] Document load error:', error);
    setContentError(error?.message || 'The document could not be opened.');
  }, []);

  useEffect(() => {
    let cancelled = false;
    let objectUrl = '';
    const abortController = new AbortController();

    setView(null);
    setDocumentLoaded(false);
    setContentError('');
    setZoomPercent(100);
    setCurrentPage(1);
    setPageCount(0);

    const currentDoc = docRef.current;
    if (!currentDoc) return undefined;

    loadTimeoutRef.current = window.setTimeout(() => {
      setContentError('Loading took too long. Check your connection and try again, or download the file directly.');
    }, LOAD_TIMEOUT_MS);

    const open = async () => {
      const declared = String(
        currentDoc.extension || currentDoc.fileExtension || currentDoc.file_extension || ''
      ).replace(/^\./, '').toLowerCase();
      const hint =
        declared ||
        getExtension(fileName) ||
        getMimeExtension(currentDoc.mimeType || currentDoc.contentType);

      const kind = getViewerKind(hint || 'pdf') || 'pdf';

      if (currentDoc.requiresFirebaseStorageAuth && currentDoc.legacyStoragePath) {
        if (!storage || !auth?.currentUser || auth.currentUser.isAnonymous) {
          throw new Error('Sign in with a registered MediDocs account to open this document.');
        }
        const firebaseStorage = currentDoc.legacyStorageBucket
          ? getStorage(storage.app, `gs://${currentDoc.legacyStorageBucket}`)
          : storage;
        const fileRef = ref(firebaseStorage, currentDoc.legacyStoragePath);
        if (kind === 'office') return { kind, src: officeViewerUrl(await getDownloadURL(fileRef)) };
        const blob = await getBlob(fileRef);
        if (kind === 'image') return { kind, src: URL.createObjectURL(blob) };
        return { kind, source: { data: await new Response(blob).arrayBuffer() } };
      }

      if (cloudSource && contentUrl) {
        return openCloudDocument(contentUrl, hint, abortController.signal);
      }
      if (validUrl && !cloudSource) {
        if (kind === 'office') return { kind, src: officeViewerUrl(new URL(filePath, window.location.origin).href) };
        return kind === 'image' ? { kind, src: filePath } : { kind, source: { url: filePath } };
      }
      if (!validUrl && storage && filePath) {
        const fileRef = ref(storage, filePath);
        if (kind === 'office') return { kind, src: officeViewerUrl(await getDownloadURL(fileRef)) };
        const blob = await getBlob(fileRef);
        if (kind === 'image') return { kind, src: URL.createObjectURL(blob) };
        return { kind, source: { data: await new Response(blob).arrayBuffer() } };
      }
      throw new Error(
        filePath
          ? 'This document does not have a valid file path registered yet.'
          : 'This document has no file URL.'
      );
    };

    open().then((result) => {
      if (result.src?.startsWith('blob:')) objectUrl = result.src;
      if (cancelled) {
        if (objectUrl) URL.revokeObjectURL(objectUrl);
        return;
      }
      setView(result);
    }).catch((error) => {
      if (!cancelled) markFailed(error);
    });

    return () => {
      cancelled = true;
      abortController.abort();
      window.clearTimeout(loadTimeoutRef.current);
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
    // Depend on the file's identity, not the document object: updating metadata
    // such as a thumbnail must not reload the file.
  }, [docKey, filePath, fileName, cloudSource, contentUrl, validUrl, reloadKey, markFailed]);

  const handlePdfLoad = (total) => {
    setPageCount(total);
    const saved = readSavedPage(docKey);
    setCurrentPage(saved <= total ? saved : 1);
    markLoaded();
  };

  const handlePageChange = (page) => {
    setCurrentPage(page);
    writeSavedPage(docKey, page);
  };

  const handleDownload = () => {
    const targetDoc = normalizedDoc || doc;
    void (onDownload ? onDownload(targetDoc) : downloadDocument(targetDoc));
  };

  const handleBookmark = () => {
    if (normalizedDoc && typeof toggleBookmark === 'function') {
      void toggleBookmark(normalizedDoc);
    }
  };

  if (!doc) return null;

  const isLoadingViewer = !documentLoaded && !contentError;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/90 backdrop-blur-sm flex items-center justify-center p-2 sm:p-4"
      data-theme={theme}
      role="dialog"
      aria-modal="true"
      aria-label={`Document reader: ${doc.title || fileName || 'Document'}`}
    >
      <div
        ref={containerRef}
        className={
          'relative w-full max-w-7xl h-[96vh] bg-slate-900 border border-white/10 rounded-2xl shadow-2xl overflow-hidden flex flex-col ' +
          (isFullscreen ? 'max-w-full h-full rounded-none border-0' : '')
        }
      >
        {/* Sleek top toolbar */}
        <header className="flex items-center justify-between gap-2 sm:gap-3 px-3 sm:px-5 py-3 bg-slate-900 border-b border-white/10 text-white shrink-0">
          <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
            <span className={`inline-flex items-center justify-center px-2 py-1 rounded-lg border text-[10px] sm:text-[11px] font-bold tracking-wide shrink-0 ${badge.cls}`}>
              {badge.label}
            </span>
            <div className="min-w-0">
              <h3 className="text-sm sm:text-base font-semibold text-white truncate leading-tight">
                {doc.title || fileName || 'Document'}
              </h3>
              <p className="text-[11px] sm:text-xs text-slate-400 truncate mt-0.5">
                {provider ? `Source: ${provider}` : 'MediDocs Viewer'}
                {doc.courseName ? ` · ${doc.courseName}` : ''}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1 sm:gap-2 shrink-0">
            {/* Page indicator & arrow navigation */}
            {pageCount > 0 && (
              <div className="hidden lg:flex items-center rounded-lg bg-slate-800 border border-white/10 p-0.5">
                <button
                  type="button"
                  onClick={() => goToPage(currentPage - 1)}
                  disabled={currentPage <= 1}
                  className="p-1.5 rounded-md text-slate-300 hover:text-white hover:bg-slate-700 disabled:opacity-40 transition-colors"
                  aria-label="Previous page"
                  title="Previous page (←)"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <span className="px-2 text-xs font-medium text-slate-200 whitespace-nowrap">
                  {currentPage} / {pageCount}
                </span>
                <button
                  type="button"
                  onClick={() => goToPage(currentPage + 1)}
                  disabled={currentPage >= pageCount}
                  className="p-1.5 rounded-md text-slate-300 hover:text-white hover:bg-slate-700 disabled:opacity-40 transition-colors"
                  aria-label="Next page"
                  title="Next page (→)"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            )}

            {/* Functional Zoom & Fit Width Controls */}
            {view?.kind === 'pdf' && (
            <div className="flex items-center rounded-lg bg-slate-800 border border-white/10 p-0.5">
              <button
                type="button"
                onClick={() => applyZoom(zoomPercent - 15)}
                className="p-1.5 rounded-md text-slate-300 hover:text-white hover:bg-slate-700 transition-colors"
                aria-label="Zoom out"
                title="Zoom out (-)"
              >
                <ZoomOut className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => applyZoom(100)}
                className="px-2 py-1 text-xs font-semibold text-slate-200 hover:text-white min-w-[46px] text-center"
                title="Reset zoom to 100%"
              >
                {zoomPercent}%
              </button>
              <button
                type="button"
                onClick={() => applyZoom(zoomPercent + 15)}
                className="p-1.5 rounded-md text-slate-300 hover:text-white hover:bg-slate-700 transition-colors"
                aria-label="Zoom in"
                title="Zoom in (+)"
              >
                <ZoomIn className="w-4 h-4" />
              </button>
            </div>
            )}

            {typeof toggleBookmark === 'function' && (
              <button
                type="button"
                onClick={handleBookmark}
                className={`hidden sm:inline-flex items-center justify-center p-2 rounded-lg border transition-colors ${bookmarked ? 'bg-amber-500/20 border-amber-500/40 text-amber-300' : 'bg-slate-800 hover:bg-slate-700 border-white/10 text-slate-200 hover:text-white'}`}
                aria-label={bookmarked ? 'Remove bookmark' : 'Bookmark document'}
                title={bookmarked ? 'Bookmarked' : 'Bookmark'}
              >
                <Bookmark className="w-4 h-4" fill={bookmarked ? 'currentColor' : 'none'} />
              </button>
            )}

            <button
              type="button"
              onClick={handleDownload}
              className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs sm:text-sm font-semibold shadow-sm transition-colors"
            >
              <Download className="w-4 h-4" />
              <span className="hidden sm:inline">Download</span>
            </button>

            <button
              type="button"
              onClick={toggleFullscreen}
              className="hidden sm:inline-flex items-center justify-center p-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-white/10 text-slate-200 hover:text-white transition-colors"
              aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
              title={isFullscreen ? 'Exit fullscreen (F)' : 'Fullscreen (F)'}
            >
              {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
            </button>

            <button
              type="button"
              onClick={onClose}
              className="inline-flex items-center justify-center p-2 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-rose-300 hover:text-rose-200 transition-colors"
              aria-label="Close document reader"
              title="Close (Esc)"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </header>

        {/* Viewer Surface (dark base prevents white flashes while initializing) */}
        <div className="relative flex-1 min-h-0 bg-slate-950">
          {view?.kind === 'pdf' && (
            <PdfViewer
              ref={pdfRef}
              source={view.source}
              zoom={zoomPercent}
              initialPage={readSavedPage(docKey)}
              onLoad={handlePdfLoad}
              onPageChange={handlePageChange}
              onError={markFailed}
            />
          )}
          {view?.kind === 'office' && (
            <iframe
              src={view.src}
              title={doc.title || fileName || 'Document'}
              className="w-full h-full border-0 bg-white"
              onLoad={markLoaded}
              allowFullScreen
            />
          )}
          {view?.kind === 'image' && (
            <div className="w-full h-full overflow-auto">
              <img
                src={view.src}
                alt={doc.title || fileName || 'Document'}
                className="mx-auto max-w-full"
                onLoad={markLoaded}
                onError={() => markFailed(new Error('The image could not be displayed.'))}
              />
            </div>
          )}

          {isLoadingViewer && (
            <div className="absolute inset-0 flex items-center justify-center bg-slate-950/95 backdrop-blur-sm z-10">
              <div className="text-center px-6 max-w-sm">
                <div className="relative mx-auto mb-5 w-12 h-12">
                  <div className="w-12 h-12 rounded-full border-2 border-emerald-500/25" />
                  <div className="absolute inset-0 w-12 h-12 rounded-full border-2 border-t-emerald-400 border-r-transparent border-b-transparent border-l-transparent animate-spin" />
                </div>
                <p className="text-white font-semibold text-base">Opening document…</p>
                <p className="text-slate-400 text-sm mt-1.5 leading-relaxed">
                  Fetching the study material for reading.
                </p>
              </div>
            </div>
          )}

          {contentError && (
            <div className="absolute inset-0 flex items-center justify-center p-6 overflow-auto bg-slate-950 z-20">
              <div className="text-center max-w-md w-full rounded-2xl bg-slate-900 border border-white/10 p-6 sm:p-8 shadow-xl">
                <div className="w-14 h-14 mx-auto mb-4 rounded-2xl bg-rose-500/15 border border-rose-500/25 flex items-center justify-center text-rose-400">
                  <FileText className="w-7 h-7" />
                </div>
                <h4 className="font-bold text-white text-lg mb-1.5">
                  Unable to open this document
                </h4>
                <p className="text-xs font-medium text-slate-400 mb-3 break-all">
                  {fileName || doc.title || 'Document'}
                </p>
                <p className="text-sm text-slate-300 mb-6 break-words leading-relaxed">
                  {contentError}
                </p>
                <div className="flex flex-col sm:flex-row gap-2.5 justify-center">
                  <button
                    type="button"
                    onClick={() => setReloadKey((k) => k + 1)}
                    className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-white/10 text-white text-sm font-semibold transition-colors"
                  >
                    <RotateCcw className="w-4 h-4" />
                    Retry
                  </button>
                  <button
                    type="button"
                    onClick={handleDownload}
                    className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-semibold transition-colors"
                  >
                    <Download className="w-4 h-4" />
                    Download file
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {hasRealAdUnit && (
        <AdUnit adUnitId={medianetAdUnitId} placement="document-reader" />
      )}
    </div>
  );
};

export default DocumentReader;
