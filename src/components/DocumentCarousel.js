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
    <article key={doc.id || index} className="w-full shrink-0 p-4 sm:p-6 flex flex-col items-center" aria-hidden={index !== currentIndex}>
      <div className="relative w-full max-w-sm sm:max-w-md mb-6 rounded-2xl overflow-hidden border border-slate-200 dark:border-slate-700 shadow-lg shadow-slate-900/20 bg-white dark:bg-slate-900">
        <div className="relative w-full h-64">
          {getThumbnailUrl(doc) ? (
            <img
              src={getThumbnailUrl(doc)}
              alt={`${doc.title || 'Document'} thumbnail`}
              className="w-full h-full object-cover transition-transform duration-700 group-hover:scale-105"
              loading={index === 0 ? 'eager' : 'lazy'}
              onError={(e) => {
                e.target.src = '';
              }}
            />
          ) : (
            <div className="w-full h-64 bg-gradient-to-br from-slate-800 via-slate-900 to-slate-950 flex items-center justify-center">
              <div className="flex flex-col items-center justify-center gap-2">
                {getFileTypeIcon(doc.filePath)}
                <span className="text-sm font-medium text-slate-300 dark:text-slate-500">{doc?.fileType || 'Document'}</span>
              </div>
            </div>
          )}
          <div className="absolute inset-0 bg-gradient-to-t from-black/30 via-transparent pointer-events-none" />
          <div className="absolute top-3 right-3 p-1.5 rounded-lg bg-black/50 backdrop-blur-sm border border-white/10">
            <span className="text-[10px] font-bold text-white tracking-tighter uppercase">{doc?.fileType || 'DOC'}</span>
          </div>
        </div>

        <div className="p-5">
          <div className="flex items-center justify-between mb-3">
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-700 text-[10px] font-bold uppercase tracking-tighter">
              Featured
            </span>
            {doc.courseId && (
              <span className="text-xs font-bold text-slate-400 dark:text-slate-500">{doc.courseId.toUpperCase()}</span>
            )}
          </div>

          <h3 className="text-lg sm:text-xl font-bold text-slate-800 dark:text-slate-100 mb-2 line-clamp-1 text-center leading-tight">
            {doc.title || doc.id}
          </h3>
          <p className="text-sm text-slate-500 dark:text-slate-400 mb-5 line-clamp-2 text-center leading-relaxed">
            {doc.description || 'No description available'}
          </p>

          <div className="flex flex-wrap justify-center gap-2 mb-5">
            {doc.courseId && <span className="px-2.5 py-1 bg-emerald-50 border border-emerald-200 rounded-full text-emerald-700 text-[10px] font-semibold">{doc.courseId.toUpperCase()}</span>}
            {doc.semesterId && <span className="px-2.5 py-1 bg-emerald-50 border border-emerald-200 rounded-full text-emerald-700 text-[10px] font-semibold">{doc.semesterId.toUpperCase()}</span>}
          </div>

          <div className="flex flex-col sm:flex-row justify-center gap-3 sm:gap-4 w-full">
            <button
              onClick={() => (onReadDocument ? onReadDocument(doc) : readOnline(doc))}
              disabled={!getDocumentUrl(doc)}
              className="group relative isolate flex min-h-12 flex-1 items-center justify-center gap-2 overflow-hidden rounded-xl bg-gradient-to-r from-emerald-600 via-teal-600 to-cyan-600 px-5 py-3 font-bold text-white shadow-lg shadow-emerald-900/20 transition-all duration-300 hover:-translate-y-0.5 hover:shadow-xl hover:shadow-emerald-900/30 active:translate-y-0 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-45 disabled:shadow-none"
            >
              <span className="absolute inset-0 -z-10 translate-x-[-120%] skew-x-[-18deg] bg-gradient-to-r from-transparent via-white/25 to-transparent transition-transform duration-700 group-hover:translate-x-[120%]" aria-hidden="true" />
              <ArrowRight className="h-5 w-5 transition-transform duration-300 group-hover:translate-x-1" aria-hidden="true" />
              <span>Read Online</span>
            </button>
            <button
              onClick={() => (onDownloadDocument ? onDownloadDocument(doc) : downloadDocument(doc))}
              disabled={!getDocumentUrl(doc)}
              className="group flex min-h-12 flex-1 items-center justify-center gap-2 rounded-xl border border-emerald-200 bg-white px-5 py-3 font-bold text-emerald-800 shadow-sm transition-all duration-300 hover:-translate-y-0.5 hover:border-emerald-400 hover:bg-emerald-50 hover:shadow-lg active:translate-y-0 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-45 disabled:shadow-none dark:border-emerald-800 dark:bg-slate-900 dark:text-emerald-300 dark:hover:bg-emerald-950/50"
            >
              <Download className="h-5 w-5 transition-transform duration-300 group-hover:translate-y-0.5 group-hover:scale-110" aria-hidden="true" />
              <span>Download</span>
            </button>
          </div>
        </div>
      </div>
    </article>
  );

  return (
    <section
      className="w-full max-w-5xl mx-auto px-3 sm:px-4 py-12 sm:py-16"
      aria-label="Featured documents"
      onMouseEnter={() => setIsPaused(true)}
      onMouseLeave={() => setIsPaused(false)}
      onFocus={() => setIsPaused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setIsPaused(false);
      }}
    >
      <div className="flex items-end justify-between gap-4 mb-10 px-1">
        <div>
          <span className="text-xs font-bold uppercase tracking-[0.2em] text-emerald-500 mb-2 block">Featured</span>
          <h2 className="text-2xl sm:text-3xl font-extrabold text-slate-800 dark:text-slate-100 tracking-tight">Featured Documents</h2>
        </div>
        <span className="hidden sm:inline-flex items-center gap-1 rounded-full bg-slate-100 dark:bg-slate-800 px-3 py-1.5 text-xs font-bold text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700">
          {currentIndex + 1} / {displayDocs.length}
        </span>
      </div>

      <div className="relative rounded-2xl shadow-2xl overflow-hidden border border-white/30">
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
              <ArrowLeft className="w-6 h-6 sm:w-7 sm:h-7" />
            </button>
            <button onClick={goToNext} aria-label="Next document" className="absolute right-4 sm:right-6 top-1/2 -translate-y-1/2 w-12 h-12 sm:w-14 sm:h-14 bg-white dark:bg-slate-900 hover:bg-emerald-50 dark:hover:bg-slate-800 text-emerald-600 dark:text-emerald-400 backdrop-blur-sm rounded-full flex items-center justify-center transition-all hover:scale-105 shadow-lg z-10 border border-white/30">
              <ArrowRight className="w-6 h-6 sm:w-7 sm:h-7" />
            </button>
          </>
        )}

        <div className="px-6 sm:px-8 pb-8 sm:pb-10 pt-4">
          <div className="h-1.5 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden mb-8" aria-hidden="true">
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
          <div className="text-center mt-4 text-xs text-slate-500 dark:text-slate-400 sm:hidden">
            {currentIndex + 1} / {displayDocs.length} {isShowingLatest ? ' • Latest' : ''}
          </div>
        </div>
      </div>
    </section>
  );
};

export default DocumentCarousel;
