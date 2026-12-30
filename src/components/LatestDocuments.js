import React, { useMemo, useState, useEffect, useCallback } from 'react';
import DynamicImage from './DynamicImage';
import { readOnline, downloadDocument, getDocumentUrl } from '../utils/documentActions';
import { BookOpen, Download, ArrowUpRight } from 'lucide-react';
import { useViewLimit } from '../hooks/useViewLimit';
import { useAuth } from '../context/AuthContext';
import LimitReachedModal from './LimitReachedModal';
import PaymentModal from './PaymentModal';

const LatestDocuments = ({ documents, user, userProfile, onViewChange, onReadDocument, onDownloadDocument, onLoginClick, onRetry }) => {
  const [currentIndex, setCurrentIndex] = useState(0);
  const [isPaused, setIsPaused] = useState(false);
  const [showLimitModal, setShowLimitModal] = useState(false);
  const [showPaymentModal, setShowPaymentModal] = useState(false);
  const [selectedPlan, setSelectedPlan] = useState(null);

  const { viewedCount, limitReached, hasViewed, recordView, isSubscriber, FREE_VIEW_LIMIT } = useViewLimit(userProfile);
  const { refreshUserProfile, isAuthenticated } = useAuth();

  const getFileTypeIcon = (filePath) => {
    if (!filePath) return '📄';
    const extension = filePath.split('.').pop().toLowerCase();
    switch (extension) {
      case 'pdf': return '📕';
      case 'doc': case 'docx': return '📘';
      case 'jpg': case 'jpeg': case 'png': case 'gif': case 'webp': case 'svg': return '🖼️';
      default: return '📄';
    }
  };

  // The canonical preview URL is published by the Cloudflare D1 catalogue.
  // Read legacy field aliases for records already migrated into D1.
  const getThumbnailUrl = (doc) => [
    doc?.thumbnailUrl, doc?.thumbnail_url, doc?.thumbnailURL,
    doc?.thumbnail, doc?.previewUrl, doc?.coverImageUrl
  ].find((value) => typeof value === 'string' && value.trim())?.trim() || null;

  const convertToDate = (timestamp) => {
    if (!timestamp) return new Date(0);
    if (timestamp instanceof Date) return timestamp;
    if (timestamp && typeof timestamp.toDate === 'function') return timestamp.toDate();
    const date = new Date(timestamp);
    return isNaN(date.getTime()) ? new Date(0) : date;
  };

  const displayDocuments = useMemo(() => {
    if (!documents || documents.length === 0) return [];
    const latestDocs = documents.filter(doc => String(doc?.time || '').toLowerCase() === 'latest');
    if (latestDocs.length > 0) return latestDocs.slice(0, 10);
    const sortedDocs = [...documents].sort((a, b) => {
      const dateA = a.createdAtDate ? a.createdAtDate : convertToDate(a.createdAt);
      const dateB = b.createdAtDate ? b.createdAtDate : convertToDate(b.createdAt);
      return dateB - dateA;
    });
    return sortedDocs.slice(0, 10);
  }, [documents]);

  const goToPrevious = useCallback(() => {
    setCurrentIndex((prev) => (prev - 1 + displayDocuments.length) % displayDocuments.length);
  }, [displayDocuments.length]);

  const goToNext = useCallback(() => {
    setCurrentIndex((prev) => (prev + 1) % displayDocuments.length);
  }, [displayDocuments.length]);

  useEffect(() => {
    setCurrentIndex(0);
  }, [documents]);

  useEffect(() => {
    if (isPaused || displayDocuments.length <= 1) return;
    const interval = setInterval(goToNext, 5000);
    return () => clearInterval(interval);
  }, [displayDocuments.length, isPaused, goToNext]);

  const handleReadOnline = (doc) => {
    if (!isAuthenticated || !user || user.isAnonymous) {
      onLoginClick?.();
      return;
    }
    if (!isSubscriber) {
      const isPremium = doc.status === 'premium';
      if (isPremium) {
        setShowPaymentModal(true);
        return;
      }
      if (limitReached && !hasViewed(doc.id)) {
        setShowLimitModal(true);
        return;
      }
      if (!hasViewed(doc.id)) recordView(doc.id);
    }
    if (onReadDocument) onReadDocument(doc); else readOnline(doc);
  };

  const handleDownload = (doc) => {
    if (!isAuthenticated || !user || user.isAnonymous) {
      onLoginClick?.();
      return;
    }
    if (!isSubscriber) {
      const isPremium = doc.status === 'premium';
      if (isPremium) {
        setShowPaymentModal(true);
        return;
      }
      if (limitReached && !hasViewed(doc.id)) {
        setShowPaymentModal(true);
        return;
      }
      if (!hasViewed(doc.id)) recordView(doc.id);
    }
    if (onDownloadDocument) onDownloadDocument(doc); else downloadDocument(doc);
  };

  const handleChoosePlan = (planKey) => {
    setSelectedPlan(planKey);
    setShowLimitModal(false);
    setShowPaymentModal(true);
  };

  const handlePaymentSuccess = () => {
    setShowPaymentModal(false);
    refreshUserProfile && refreshUserProfile();
  };

  if (displayDocuments.length === 0) {
    return (
      <section className="py-12 px-4">
        <div className="max-w-7xl mx-auto">
          <div className="text-center mb-10">
            <h2 className="text-3xl font-bold text-gray-800 mb-3">Latest Documents</h2>
            <p className="text-gray-600 max-w-xl mx-auto">Stay updated with the newest study materials added to our platform</p>
          </div>
          <div className="text-center py-8">
            <p className="text-gray-500">We couldn't find latest study materials to display.</p>
            <p className="text-gray-400 text-sm mt-2">Try loading the study materials again.</p>
            <button type="button" onClick={onRetry} className="mt-5 inline-flex items-center justify-center rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 px-5 py-3 text-sm font-semibold text-white shadow-md transition hover:-translate-y-0.5 hover:shadow-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:ring-offset-2">Retry loading documents</button>
          </div>
        </div>
      </section>
    );
  }

  const remainingViews = Math.max(FREE_VIEW_LIMIT - viewedCount, 0);

  return (
    <section className="py-12 px-4">
      <div className="max-w-7xl mx-auto">
        <div className="text-center mb-10">
          <h2 className="text-3xl font-bold text-gray-800 mb-3">Latest Documents</h2>
          <p className="text-gray-600 max-w-xl mx-auto">Stay updated with the newest study materials added to our platform</p>
          {isAuthenticated && !isSubscriber && (
            <p className="text-sm text-emerald-700 mt-2 font-medium">
              Free views remaining: {remainingViews} of {FREE_VIEW_LIMIT}
            </p>
          )}
          {!isAuthenticated && (
            <p className="text-sm text-gray-500 mt-2">Preview study materials now. Log in to read or download.</p>
          )}
        </div>

        <div className="relative" onMouseEnter={() => setIsPaused(true)} onMouseLeave={() => setIsPaused(false)} onFocus={() => setIsPaused(true)} onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setIsPaused(false); }}>
          <div className="overflow-hidden rounded-2xl">
            <div className="flex transition-transform duration-700 ease-in-out" style={{ transform: `translateX(-${currentIndex * 100}%)` }}>
              {displayDocuments.map((doc, index) => {
                const viewed = hasViewed(doc.id);
                return (
                  <div key={doc.id || index} className="w-full shrink-0" aria-hidden={index !== currentIndex}>
                    <div className="bg-white rounded-2xl shadow-lg hover:shadow-2xl transition-all duration-500 border border-gray-100 overflow-hidden mx-auto max-w-3xl">
                      <div className="relative aspect-[3/4] w-full max-h-[460px] bg-white overflow-hidden">
                        {getThumbnailUrl(doc) ? (
                          <DynamicImage src={getThumbnailUrl(doc)} alt={doc.title || 'Study document thumbnail'} className="w-full h-full" imageStyle={{ objectFit: 'contain', objectPosition: 'center', width: '100%', height: '100%' }} />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center bg-gradient-to-br from-emerald-100 to-teal-100">
                            <span className="text-6xl">{getFileTypeIcon(doc.filePath)}</span>
                          </div>
                        )}
                        <div className="absolute top-3 right-3 flex gap-2">
                          <span className={`px-3 py-1 rounded-full text-xs font-medium ${doc.time === 'latest' ? 'bg-emerald-500 text-white' : doc.status === 'premium' ? 'bg-amber-500 text-white' : 'bg-gray-500 text-white'}`}>
                            {doc.time === 'latest' ? 'Latest' : doc.status === 'premium' ? 'Premium' : 'Free'}
                          </span>
                          {viewed && <span className="px-3 py-1 rounded-full text-xs font-medium bg-blue-500 text-white">Viewed</span>}
                        </div>
                      </div>

                      <div className="p-5">
                        <h3 className="font-bold text-gray-800 mb-2 line-clamp-2">{doc.title}</h3>
                        <p className="text-gray-600 text-sm mb-4 line-clamp-2">{doc.description}</p>
                        <div className="flex flex-wrap gap-2 mb-4">
                          <span className="px-2 py-1 bg-emerald-50 text-emerald-700 text-xs rounded-lg">{doc.courseId?.toUpperCase()}</span>
                          <span className="px-2 py-1 bg-teal-50 text-teal-700 text-xs rounded-lg">{doc.semesterId?.toUpperCase()}</span>
                        </div>
                        <div className="flex flex-col gap-3">
                          <button type="button" tabIndex={index === currentIndex ? 0 : -1} disabled={!getDocumentUrl(doc)} onClick={() => handleReadOnline(doc)} onPointerDown={(event) => event.stopPropagation()} onTouchStart={(event) => event.stopPropagation()} data-disabled={!getDocumentUrl(doc)} aria-disabled={!getDocumentUrl(doc)} className="group relative isolate flex w-full items-center justify-center gap-2 overflow-hidden rounded-xl bg-gradient-to-r from-emerald-600 via-teal-600 to-cyan-600 px-4 py-3.5 text-base font-bold text-white shadow-lg shadow-emerald-900/15 transition-all duration-300 hover:-translate-y-0.5 hover:shadow-xl hover:shadow-emerald-900/25 active:translate-y-0 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:ring-offset-2 data-[disabled='true']:pointer-events-none data-[disabled='true']:opacity-45 data-[disabled='true']:shadow-none">
                            <span className="absolute inset-0 -z-10 translate-x-[-120%] skew-x-[-18deg] bg-gradient-to-r from-transparent via-white/25 to-transparent transition-transform duration-700 group-hover:translate-x-[120%]" aria-hidden="true" />
                            <BookOpen className="h-5 w-5 transition-transform duration-300 group-hover:-rotate-6 group-hover:scale-110" aria-hidden="true" />
                            <span>Read Online</span>
                            <ArrowUpRight className="h-4 w-4 opacity-70 transition-all duration-300 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:opacity-100" aria-hidden="true" />
                          </button>
                          <button type="button" tabIndex={index === currentIndex ? 0 : -1} disabled={!getDocumentUrl(doc)} onClick={() => handleDownload(doc)} onPointerDown={(event) => event.stopPropagation()} onTouchStart={(event) => event.stopPropagation()} data-disabled={!getDocumentUrl(doc)} aria-disabled={!getDocumentUrl(doc)} className="group relative flex w-full items-center justify-center gap-2 overflow-hidden rounded-xl border border-emerald-200 bg-white px-4 py-3.5 text-base font-bold text-emerald-800 shadow-sm transition-all duration-300 hover:-translate-y-0.5 hover:border-emerald-400 hover:bg-emerald-50 hover:shadow-lg active:translate-y-0 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:ring-offset-2 data-[disabled='true']:pointer-events-none data-[disabled='true']:opacity-45 data-[disabled='true']:shadow-none dark:border-emerald-800 dark:bg-slate-900 dark:text-emerald-300 dark:hover:bg-emerald-950/50">
                            <Download className="h-5 w-5 transition-transform duration-300 group-hover:translate-y-0.5 group-hover:scale-110" aria-hidden="true" />
                            <span>Download</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {displayDocuments.length > 1 && (
            <>
              <button onClick={goToPrevious} className="absolute left-2 top-1/2 -translate-y-1/2 w-10 h-10 bg-white/90 hover:bg-white rounded-full shadow-lg flex items-center justify-center transition-colors z-10" aria-label="Previous document">
                <svg className="w-6 h-6 text-gray-800" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M15 19l-7-7 7-7" /></svg>
              </button>
              <button onClick={goToNext} className="absolute right-2 top-1/2 -translate-y-1/2 w-10 h-10 bg-white/90 hover:bg-white rounded-full shadow-lg flex items-center justify-center transition-colors z-10" aria-label="Next document">
                <svg className="w-6 h-6 text-gray-800" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 5l7 7-7 7" /></svg>
              </button>
            </>
          )}

          <div className="flex justify-center gap-2 mt-6">
            {displayDocuments.map((_, index) => (
              <button key={index} onClick={() => setCurrentIndex(index)} className={`h-2 rounded-full transition-all duration-300 ${index === currentIndex ? 'w-6 bg-emerald-600' : 'w-2 bg-gray-300 hover:bg-gray-400'}`} aria-label={`Go to document ${index + 1}`} />
            ))}
          </div>
        </div>
      </div>

      <LimitReachedModal show={showLimitModal} onClose={() => setShowLimitModal(false)} onChoosePlan={handleChoosePlan} viewedCount={viewedCount} />
      <PaymentModal show={showPaymentModal} onClose={() => setShowPaymentModal(false)} selectedPlan={selectedPlan} onPaymentSuccess={handlePaymentSuccess} />
    </section>
  );
};

export default LatestDocuments;
