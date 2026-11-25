import React, { useState, useEffect, useMemo, useRef } from 'react';
import { readOnline, downloadDocument, getDocumentUrl } from '../utils/documentActions';
import {
  FileText,
  File,
  Image,
  ArrowRight,
  ArrowLeft,
  Download,
} from 'lucide-react';
import './DocumentCarousel.css';

const AUTO_PLAY_MS = 7000;

const PdfIcon = () => <FileText className="w-6 h-6 text-red-500" />;
const DocIcon = () => <File className="w-6 h-6 text-blue-500" />;
const ImageIcon = () => <Image className="w-6 h-6 text-purple-500" />;
const DefaultIcon = () => <File className="w-6 h-6 text-slate-400" />;

const DocumentCarousel = ({ documents, user, userProfile, onReadDocument, onDownloadDocument, onRetry }) => {
  const [currentIndex, setCurrentIndex] = useState(0);
  const [isPaused, setIsPaused] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [actionMessage, setActionMessage] = useState('');
  const touchStartX = useRef(null);
  const pointerStartX = useRef(null);

  const convertToDate = (timestamp) => {
    if (!timestamp) return new Date(0);
    if (timestamp instanceof Date) return timestamp;
    if (timestamp && typeof timestamp.toDate === 'function') return timestamp.toDate();
    const date = new Date(timestamp);
    return Number.isNaN(date.getTime()) ? new Date(0) : date;
  };

  const displayDocs = useMemo(() => {
    if (!Array.isArray(documents)) return [];

    const latestDocs = documents.filter(doc => doc?.time?.toLowerCase() === 'latest' || doc?.status?.toLowerCase() === 'latest');
    if (latestDocs.length > 0) return latestDocs.slice(0, 10);

    return [...documents]
      .filter(Boolean)
      .sort((a, b) => convertToDate(b.createdAtDate || b.createdAt) - convertToDate(a.createdAtDate || a.createdAt))
      .slice(0, 5);
  }, [documents]);

  const getFileTypeIcon = (filePath) => {
    if (!filePath) return <DefaultIcon />;
    const extension = filePath.split('.').pop().toLowerCase();
    if (extension === 'pdf') return <PdfIcon />;
    if (extension === 'doc' || extension === 'docx') return <DocIcon />;
    if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg'].includes(extension)) return <ImageIcon />;
    return <DefaultIcon />;
  };

  const getThumbnailUrl = (doc) => doc?.thumbnail || doc?.thumbnailUrl || null;
  const isShowingLatest = displayDocs.length > 0 && documents?.some(doc => doc?.time?.toLowerCase() === 'latest');

  useEffect(() => {
    setCurrentIndex(0);
  }, [documents]);

  useEffect(() => {
    if (displayDocs.length <= 1 || isPaused) return undefined;
    const interval = window.setInterval(() => {
      setCurrentIndex(prev => (prev + 1) % displayDocs.length);
    }, AUTO_PLAY_MS);
    return () => window.clearInterval(interval);
  }, [displayDocs.length, isPaused]);

  if (displayDocs.length === 0) return (
    <section className="w-full max-w-5xl mx-auto px-3 sm:px-4 py-12 sm:py-16 text-center">
      <div className="inline-flex items-center justify-center w-16 h-16 rounded-2xl bg-slate-100 dark:bg-slate-800 mb-4">
        <File className="w-8 h-8 text-slate-400" />
      </div>
      <h3 className="text-xl font-bold text-slate-800 dark:text-slate-100 mb-2">Featured documents are unavailable</h3>
      <p className="text-slate-500 dark:text-slate-400">We couldn't load the featured study materials right now.</p>
      <button type="button" onClick={onRetry} className="mt-5 inline-flex items-center justify-center rounded-xl bg-emerald-600 px-5 py-3 text-sm font-semibold text-white shadow-md transition hover:bg-emerald-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:ring-offset-2">Try loading again</button>
    </section>
  );

  const goTo = (index) => {
    const nextIndex = (index + displayDocs.length) % displayDocs.length;
    setCurrentIndex(nextIndex);
  };

  const goToPrevious = () => goTo(currentIndex - 1);
  const goToNext = () => goTo(currentIndex + 1);

  const isInteractiveTarget = (target) => Boolean(target?.closest?.('button, a, input, select, textarea'));

  const handleTouchStart = (event) => {
    if (isInteractiveTarget(event.target)) return;
    touchStartX.current = event.touches[0]?.clientX ?? null;
  };

  const handleTouchEnd = (event) => {
    if (isInteractiveTarget(event.target) || touchStartX.current === null) return;
    const endX = event.changedTouches[0]?.clientX ?? touchStartX.current;
    const delta = touchStartX.current - endX;
    touchStartX.current = null;
    if (Math.abs(delta) > 45) delta > 0 ? goToNext() : goToPrevious();
  };

  const handlePointerDown = (event) => {
    if (event.pointerType === 'mouse' || isInteractiveTarget(event.target)) return;
    pointerStartX.current = event.clientX;
    setIsDragging(true);
  };

  const handlePointerUp = (event) => {
    if (isInteractiveTarget(event.target) || pointerStartX.current === null) return;
    const delta = pointerStartX.current - event.clientX;
    pointerStartX.current = null;
    setIsDragging(false);
    if (Math.abs(delta) > 45) delta > 0 ? goToNext() : goToPrevious();
  };

  const handleRead = (doc) => {
    const url = getDocumentUrl(doc);
    if (!url) {
      setActionMessage('This featured document has no usable file link yet. Please try another document or report this item.');
      window.dispatchEvent(new CustomEvent('medidocs:document-action-error', {
        detail: { action: 'read', message: 'This document does not have a valid file link yet.' }
      }));
      return;
    }
    setActionMessage('');
    if (onReadDocument) onReadDocument({ ...doc, fileUrl: url });
    else readOnline({ ...doc, fileUrl: url });
  };

  const handleDownload = (doc) => {
    const url = getDocumentUrl(doc);
    if (!url) {
      setActionMessage('This featured document has no usable download link yet. Please try another document or report this item.');
      window.dispatchEvent(new CustomEvent('medidocs:document-action-error', {
        detail: { action: 'download', message: 'This document does not have a valid file link yet.' }
      }));
      return;
    }
    setActionMessage('');
    if (onDownloadDocument) void onDownloadDocument({ ...doc, fileUrl: url });
    else void downloadDocument({ ...doc, fileUrl: url });
  };

  const renderSlide = (doc, index) => (
    <article key={doc.id || index} className="md-featured-slide w-full shrink-0" aria-hidden={index !== currentIndex}>
      <div className="md-featured-panel">
        <div className="md-featured-copy">
          <div className="md-featured-eyebrow">
            <span className="md-featured-sparkle" aria-hidden="true">✦</span>
            <span>CURATED FOR YOUR STUDIES</span>
          </div>
          <div className="md-featured-tags">
            <span className="md-featured-badge">Featured resource</span>
            {doc?.status && <span className={`md-featured-status ${String(doc.status).toLowerCase() === 'premium' ? 'is-premium' : ''}`}>{String(doc.status).toLowerCase() === 'premium' ? 'Premium' : String(doc.status)}</span>}
          </div>
          <h3 className="md-featured-title">{doc.title || doc.id || 'Study document'}</h3>
          <p className="md-featured-description">{doc.description || 'Explore this study resource and strengthen your understanding with MediDocs.'}</p>
          <div className="md-featured-meta">
            {doc.courseId && <span>{doc.courseName || doc.courseId}</span>}
            {doc.semesterId && <span>{doc.semesterName || doc.semesterId}</span>}
            {doc.fileType && <span>{doc.fileType}</span>}
          </div>
          <div className="md-featured-actions">
            <button
              type="button"
              onPointerDown={(event) => event.stopPropagation()}
              onTouchStart={(event) => event.stopPropagation()}
              onClick={() => handleRead(doc)}
              data-disabled={!getDocumentUrl(doc)}
              aria-disabled={!getDocumentUrl(doc)}
              title={!getDocumentUrl(doc) ? 'No file link is stored for this document' : 'Read this document'}
              className="md-featured-primary"
            >
              <FileText aria-hidden="true" size={19} />
              <span>Read document</span>
              <ArrowRight aria-hidden="true" size={17} />
            </button>
            <button
              type="button"
              onPointerDown={(event) => event.stopPropagation()}
              onTouchStart={(event) => event.stopPropagation()}
              onClick={() => handleDownload(doc)}
              data-disabled={!getDocumentUrl(doc)}
              aria-disabled={!getDocumentUrl(doc)}
              title={!getDocumentUrl(doc) ? 'No file link is stored for this document' : 'Download this document'}
              className="md-featured-secondary"
            >
              <Download aria-hidden="true" size={18} />
              <span>Download</span>
            </button>
          </div>
          {actionMessage && <p className="md-featured-action-message" role="status">{actionMessage}</p>}
          <div className="md-featured-trust"><span aria-hidden="true">✓</span> Medical learning resources, all in one place</div>
        </div>
        <div className="md-featured-art" aria-label={`Preview of ${doc.title || 'featured document'}`}>
          <div className="md-featured-glow" aria-hidden="true" />
          <div className="md-featured-orbit md-featured-orbit-one" aria-hidden="true" />
          <div className="md-featured-orbit md-featured-orbit-two" aria-hidden="true" />
          <div className="md-featured-document">
            <div className="md-featured-document-top">
              <span className="md-featured-file-icon">{getFileTypeIcon(doc.filePath || doc.fileUrl || doc.url)}</span>
              <span className="md-featured-file-type">{doc?.fileType || (String(doc.filePath || doc.fileUrl || '').split('.').pop() || 'DOC').toUpperCase()}</span>
            </div>
            {getThumbnailUrl(doc) ? (
              <img
                src={getThumbnailUrl(doc)}
                alt=""
                className="md-featured-thumbnail"
                loading={index === 0 ? 'eager' : 'lazy'}
                onError={(event) => {
                  event.currentTarget.style.display = 'none';
                }}
              />
            ) : (
              <div className="md-featured-cover-placeholder">
                {getFileTypeIcon(doc.filePath || doc.fileUrl || doc.url)}
                <span>MEDIDOCS STUDY RESOURCE</span>
              </div>
            )}
            <div className="md-featured-document-lines" aria-hidden="true"><span /><span /><span /></div>
            <div className="md-featured-document-caption">
              <span>MEDIDOCS LIBRARY</span>
              <strong>{doc.title || 'Featured study resource'}</strong>
            </div>
          </div>
          <div className="md-featured-floating-chip"><span aria-hidden="true">✦</span> Learn something new</div>
        </div>
      </div>
    </article>
  );

  return (
    <section
      className="md-featured-section w-full"
      aria-label="Featured documents"
      onMouseEnter={() => setIsPaused(true)}
      onMouseLeave={() => setIsPaused(false)}
      onFocus={() => setIsPaused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setIsPaused(false);
      }}
    >
      <div className="md-featured-heading">
        <div>
          <span className="md-featured-kicker"><span aria-hidden="true">✦</span> THE MEDIDOCS COLLECTION</span>
          <h2>Featured Documents</h2>
          <p>Hand-picked resources to support your next study session.</p>
        </div>
        <div className="md-featured-counter" aria-live="polite">
          <span>{String(currentIndex + 1).padStart(2, '0')}</span>
          <i aria-hidden="true">/</i>
          <span>{String(displayDocs.length).padStart(2, '0')}</span>
        </div>
      </div>

      <div className="md-featured-carousel">
        <div
          className={`md-featured-viewport ${isDragging ? 'is-dragging' : ''}`}
          onTouchStart={handleTouchStart}
          onTouchEnd={handleTouchEnd}
          onPointerDown={handlePointerDown}
          onPointerUp={handlePointerUp}
          onPointerCancel={() => { pointerStartX.current = null; setIsDragging(false); }}
          style={{ touchAction: 'pan-y' }}
        >
          <div className="md-featured-track" style={{ transform: `translate3d(-${currentIndex * 100}%, 0, 0)` }}>
            {displayDocs.map(renderSlide)}
          </div>
        </div>

        {displayDocs.length > 1 && (
          <>
            <button type="button" onClick={goToPrevious} aria-label="Previous featured document" className="md-featured-arrow md-featured-arrow-prev">
              <ArrowLeft size={20} aria-hidden="true" />
            </button>
            <button type="button" onClick={goToNext} aria-label="Next featured document" className="md-featured-arrow md-featured-arrow-next">
              <ArrowRight size={20} aria-hidden="true" />
            </button>
          </>
        )}

        <div className="md-featured-footer">
          <div className="md-featured-progress" aria-hidden="true">
            <span style={{ width: `${((currentIndex + 1) / displayDocs.length) * 100}%` }} />
          </div>
          <div className="md-featured-footer-bottom">
            <span>{isShowingLatest ? 'Recently added to the collection' : 'Selected study materials'}</span>
            {displayDocs.length > 1 && (
              <div className="md-featured-dots" role="tablist" aria-label="Choose featured document">
                {displayDocs.map((doc, index) => (
                  <button
                    type="button"
                    key={doc.id || index}
                    onClick={() => goTo(index)}
                    role="tab"
                    aria-selected={index === currentIndex}
                    aria-label={`Show featured document ${index + 1}: ${doc.title || doc.id || 'Untitled'}`}
                    className={index === currentIndex ? 'is-active' : ''}
                  />
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
};

export default DocumentCarousel;
