import React, { useState, useEffect, useMemo, useRef } from 'react';
import { readOnline, downloadDocument, getDocumentUrl } from '../utils/documentActions';
import './DocumentCarousel.css';

const AUTO_PLAY_MS = 7000;

const PdfIcon = () => (
  <svg className="w-6 h-6 text-red-500" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
    <polyline points="6 9 12 15 18 9" />
  </svg>
);

const DocIcon = () => (
  <svg className="w-6 h-6 text-blue-500" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
    <polyline points="6 9 12 15 18 9" />
  </svg>
);

const ImageIcon = () => (
  <svg className="w-6 h-6 text-purple-500" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
    <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
    <circle cx="8.5" cy="8.5" r="1.5" />
    <polyline points="21 15 16 10 5 21" />
  </svg>
);

const DefaultIcon = () => (
  <svg className="w-6 h-6 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
    <polyline points="6 9 12 15 18 9" />
  </svg>
);

const DocumentCarousel = ({ documents, user, userProfile, onReadDocument, onDownloadDocument }) => {
  const [currentIndex, setCurrentIndex] = useState(0);
  const [isPaused, setIsPaused] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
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

    const latestDocs = documents.filter(doc => doc?.time?.toLowerCase() === 'latest');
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

  const getThumbnailUrl = (doc) => doc.thumbnailUrl || doc.thumbnail || null;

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
        <svg className="w-8 h-8 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="12" cy="5" r="1" />
          <path d="M12 1a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2s7-1.6 7-7.3V4a2 2 0 0 0-2-2z" />
        </svg>
      </div>
      <h3 className="text-xl font-bold text-slate-800 dark:text-slate-100 mb-2">No documents yet</h3>
      <p className="text-slate-500 dark:text-slate-400">Upload your first study material to see it featured here.</p>
    </section>
  );

  const goTo = (index) => {
    const nextIndex = (index + displayDocs.length) % displayDocs.length;
    setCurrentIndex(nextIndex);
  };

  const goToPrevious = () => goTo(currentIndex - 1);
  const goToNext = () => goTo(currentIndex + 1);

  const handleTouchStart = (event) => {
    touchStartX.current = event.touches[0]?.clientX ?? null;
  };

  const handleTouchEnd = (event) => {
    if (touchStartX.current === null) return;
    const endX = event.changedTouches[0]?.clientX ?? touchStartX.current;
    const delta = touchStartX.current - endX;
    touchStartX.current = null;
    if (Math.abs(delta) > 45) delta > 0 ? goToNext() : goToPrevious();
  };

  const handlePointerDown = (event) => {
    if (event.pointerType === 'mouse') return;
    pointerStartX.current = event.clientX;
    setIsDragging(true);
  };

  const handlePointerUp = (event) => {
    if (pointerStartX.current === null) return;
    const delta = pointerStartX.current - event.clientX;
    pointerStartX.current = null;
    setIsDragging(false);
    if (Math.abs(delta) > 45) delta > 0 ? goToNext() : goToPrevious();
  };

  const renderSlide = (doc, index) => (
    <article key={doc.id || index} className="w-full shrink-0 p-6 sm:p-8 flex flex-col items-center" aria-hidden={index !== currentIndex}>
      <div className="relative w-full max-w-sm sm:max-w-md mb-6 rounded-3xl overflow-hidden shadow-2xl border border-white/20 bg-white/5 backdrop-blur-sm">
        {getThumbnailUrl(doc) ? (
          <img
            src={getThumbnailUrl(doc)}
            alt={`${doc.title || 'Document'} thumbnail`}
            className="w-full h-64 object-cover transition-transform duration-700 group-hover:scale-105"
            loading={index === 0 ? 'eager' : 'lazy'}
          />
        ) : (
          <div className="w-full h-64 bg-gradient-to-br from-slate-900 via-slate-800 to-slate-950 flex items-center justify-center">
            {getFileTypeIcon(doc.filePath)}
          </div>
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-black/30 via-transparent pointer-events-none" />
        <div className="absolute bottom-4 left-4 right-4 p-3 rounded-xl bg-white/10 backdrop-blur-md border border-white/5 flex items-center justify-between">
          <span className="text-xs font-bold text-white uppercase tracking-wider">Featured</span>
          {doc.courseId && <span className="text-xs font-bold text-emerald-300">{doc.courseId.toUpperCase()}</span>}
        </div>
      </div>

      <h3 className="text-xl sm:text-2xl font-bold text-slate-800 dark:text-slate-100 mb-2 line-clamp-1 min-h-[1.25rem] text-center leading-tight">
        {doc.title || doc.id}
      </h3>
      <p className="text-sm text-slate-500 dark:text-slate-400 mb-6 line-clamp-2 min-h-[3rem] text-center leading-relaxed">
        {doc.description || 'No description available'}
      </p>

      <div className="flex flex-wrap justify-center gap-2 mb-6">
        {doc.courseId && <span className="px-3 py-1.5 bg-emerald-50 border border-emerald-200 rounded-full text-emerald-700 text-xs sm:text-sm font-semibold">{doc.courseId.toUpperCase()}</span>}
        {doc.semesterId && <span className="px-3 py-1.5 bg-emerald-50 border border-emerald-200 rounded-full text-emerald-700 text-xs sm:text-sm font-semibold">{doc.semesterId.toUpperCase()}</span>}
      </div>

      <div className="flex flex-col sm:flex-row justify-center gap-3 sm:gap-4 w-full">
        <button
          onClick={() => (onReadDocument ? onReadDocument(doc) : readOnline(doc))}
          disabled={!getDocumentUrl(doc)}
          className="flex-1 px-6 py-3.5 bg-white text-emerald-700 rounded-2xl font-bold hover:bg-emerald-50 hover:shadow-lg active:scale-[0.98] transition-all shadow-lg disabled:opacity-40 disabled:cursor-not-allowed"
        >
          <svg className="w-4 h-4 mr-2" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M2 12h18M18 18l-6-6 6-6" /></svg>
          Read Online
        </button>
        <button
          onClick={() => (onDownloadDocument ? onDownloadDocument(doc) : downloadDocument(doc))}
          disabled={!getDocumentUrl(doc)}
          className="flex-1 px-6 py-3.5 bg-emerald-600 text-white border border-emerald-700 rounded-2xl font-bold hover:bg-emerald-700 hover:shadow-lg hover:shadow-emerald-500/30 active:scale-[0.98] transition-all shadow-lg disabled:opacity-40 disabled:cursor-not-allowed"
        >
          <svg className="w-4 h-4 mr-2" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><polyline points="7 10 12 15 17 10" /></svg>
          Download
        </button>
      </div>
    </article>
  );

  return (
    <section
      className="w-full max-w-5xl mx-auto px-3 sm:px-4 py-10 sm:py-14"
      aria-label="Featured documents"
      onMouseEnter={() => setIsPaused(true)}
      onMouseLeave={() => setIsPaused(false)}
      onFocus={() => setIsPaused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setIsPaused(false);
      }}
    >
      <div className="flex items-end justify-between gap-4 mb-8 px-1">
        <div>
          <span className="text-xs font-bold uppercase tracking-[0.2em] text-emerald-400 mb-2 block">Featured</span>
          <h2 className="text-2xl sm:text-3xl font-extrabold text-slate-800 dark:text-slate-100 tracking-tight">Featured Documents</h2>
        </div>
        <span className="hidden sm:inline-flex items-center gap-1 rounded-full bg-slate-100 dark:bg-slate-800 px-3 py-1.5 text-xs font-bold text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700">
          {currentIndex + 1} / {displayDocs.length}
        </span>
      </div>

      <div className="relative rounded-3xl shadow-2xl overflow-hidden border border-white/30">
        <div
          className={`overflow-hidden select-none ${isDragging ? 'cursor-grabbing' : 'cursor-grab'}`}
          onTouchStart={handleTouchStart}
          onTouchEnd={handleTouchEnd}
          onPointerDown={handlePointerDown}
          onPointerUp={handlePointerUp}
          onPointerCancel={() => { pointerStartX.current = null; setIsDragging(false); }}
          style={{ touchAction: 'pan-y' }}
        >
          <div
            className="flex transition-transform duration-700 ease-[cubic-bezier(.22,1,.36,1)] will-change-transform"
            style={{ transform: `translate3d(-${currentIndex * 100}%, 0, 0)` }}
          >
            {displayDocs.map(renderSlide)}
          </div>
        </div>

        {displayDocs.length > 1 && (
          <>
            <button onClick={goToPrevious} aria-label="Previous document" className="absolute left-4 sm:left-6 top-1/2 -translate-y-1/2 w-12 h-12 sm:w-14 sm:h-14 bg-white dark:bg-slate-900 hover:bg-emerald-50 dark:hover:bg-slate-800 text-emerald-600 dark:text-emerald-400 backdrop-blur-sm rounded-full flex items-center justify-center transition-all hover:scale-105 shadow-lg z-10 border border-white/30">
              <svg className="w-6 h-6 sm:w-7 sm:h-7" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M15 19l-7-7 7-7" /></svg>
            </button>
            <button onClick={goToNext} aria-label="Next document" className="absolute right-4 sm:right-6 top-1/2 -translate-y-1/2 w-12 h-12 sm:w-14 sm:h-14 bg-white dark:bg-slate-900 hover:bg-emerald-50 dark:hover:bg-slate-800 text-emerald-600 dark:text-emerald-400 backdrop-blur-sm rounded-full flex items-center justify-center transition-all hover:scale-105 shadow-lg z-10 border border-white/30">
              <svg className="w-6 h-6 sm:w-7 sm:h-7" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M9 5l7 7-7 7" /></svg>
            </button>
          </>
        )}

        <div className="px-6 sm:px-8 pb-6 sm:pb-8 pt-4">
          <div className="h-1.5 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden mb-6" aria-hidden="true">
            <div className="h-full rounded-full bg-emerald-500 transition-all duration-500" style={{ width: `${((currentIndex + 1) / displayDocs.length) * 100}%` }} />
          </div>
          <div className="flex items-center justify-center gap-2 mt-2" role="tablist" aria-label="Featured document slides">
            {displayDocs.map((doc, index) => (
              <button
                key={doc.id || index}
                onClick={() => goTo(index)}
                role="tab"
                aria-selected={index === currentIndex}
                aria-label={`Go to document ${index + 1}`}
                className={`h-2 w-2 rounded-full transition-all duration-300 ${index === currentIndex ? 'w-8 bg-emerald-500' : 'w-2 h-2 bg-slate-300 dark:bg-slate-600 hover:bg-slate-400'}`}
              />
            ))}
          </div>
          <div className="text-center mt-3 text-xs text-slate-500 dark:text-slate-400 sm:hidden">
            {currentIndex + 1} / {displayDocs.length} {isShowingLatest ? ' • Latest' : ''}
          </div>
        </div>
      </div>
    </section>
  );
};

export default DocumentCarousel;
