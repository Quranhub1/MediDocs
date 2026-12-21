import React, { useState, useEffect, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import Loader from './Loader';
import VirtualizedDocumentGrid from './VirtualizedDocumentGrid';
import { BookOpen, Download, FileText } from 'lucide-react';
import LatestDocuments from './LatestDocuments';
import CourseGrid from './CourseGrid';
import AboutSection from './AboutSection';
import ContactSection from './ContactSection';
import PrivacySection from './PrivacySection';
import HeroSection from './HeroSection';
import StatsSection from './StatsSection';
import BackgroundImages from './BackgroundImages';
import DocumentCarousel from './DocumentCarousel';
import DocumentReader from './DocumentReader';
import FlashcardStudy from './FlashcardStudy';
import AdaptiveQuiz from './AdaptiveQuiz';
import CollaborativeNotes from './CollaborativeNotes';
import AnalyticsDashboard from './AnalyticsDashboard';
import AdvancedSearch from './AdvancedSearch';
import Articles from './Articles';
import LearningHub from './LearningHub';
import StudyGroups from './StudyGroups';
import StudentDashboard from './StudentDashboard';
import { useStudy } from '../context/StudyContext';
import { useBookmarks } from '../context/BookmarkContext';
import { useToast } from '../context/ToastContext';
import { useAuth } from '../context/AuthContext';
import { useViewLimit } from '../hooks/useViewLimit';
import PaymentModal from './PaymentModal';
import { fetchLatestDocuments, fetchTotalResourceCount, subscribeToCourses, subscribeToSemesters, subscribeToCourseUnits, subscribeToDocuments, generateAndSaveDocumentThumbnail, fetchSemesters, fetchCourseUnits, fetchDocuments } from '../services/FirestoreService';
import { getDocumentUrl, downloadDocument } from '../utils/documentActions';

const getAnalyticsDocumentId = (doc) => {
  if (!doc) return 'unknown';
  // Prefer the Firestore document path. filePath can point to the same storage
  // object for multiple records, which would incorrectly collapse their stats
  // into one "viewed" document.
  if (doc.fullPath) return String(doc.fullPath);
  const parts = [doc.courseId, doc.semesterId, doc.unitId, doc.id].filter(Boolean);
  if (parts.length) return parts.join('/');
  if (doc.filePath) return String(doc.filePath);
  return String(doc.title || doc.fileUrl || 'unknown');
};

const getDocumentThumbnail = (doc) => {
  // Prefer the canonical Firestore field, but keep legacy aliases readable.
  const thumbnailUrl = [
    doc?.thumbnailUrl,
    doc?.thumbnail,
    doc?.thumbnailURL,
    doc?.thumbnail_url,
    doc?.previewUrl,
    doc?.coverImageUrl
  ].find((value) => typeof value === 'string' && value.trim());
  if (thumbnailUrl) return thumbnailUrl.trim();

  // Preserve direct image documents when no generated thumbnail is stored.
  const fileUrl = doc?.fileUrl || doc?.filePath || doc?.url || '';
  const fileType = String(doc?.fileType || fileUrl).split('?')[0].split('.').pop().toLowerCase();
  return ['jpg', 'jpeg', 'png', 'gif', 'webp', 'avif'].includes(fileType) ? fileUrl : null;
};

const MainContent = ({ view, user, userProfile, onLoginClick, onRegisterClick, onContactClick, onAIChatClick, setView }) => {
  const { recordDocumentView, recordDocumentDownload, recordDocumentProgress, recentDocuments, streak, studyNotes, flashcards, quizzes } = useStudy();
  const { bookmarks } = useBookmarks();
  const { addToast } = useToast();
  const { isAuthenticated, isAdmin, isBanned, currentUser, refreshUserProfile, updateUserSubscription } = useAuth();
  const { limitReached, hasViewed, recordView, isSubscriber, FREE_VIEW_LIMIT } = useViewLimit(userProfile);
  const [showPaymentModal, setShowPaymentModal] = useState(false);
  const [activationNoticeVisible, setActivationNoticeVisible] = useState(false);
  const [selectedPaymentPlan, setSelectedPaymentPlan] = useState('monthly');
  const [courses, setCourses] = useState([]);
  const [latestDocuments, setLatestDocuments] = useState([]);
  const [resourceRefreshKey, setResourceRefreshKey] = useState(0);
  const [loading, setLoading] = useState(true);
  const [subLoading, setSubLoading] = useState(false);
  const [subLoadError, setSubLoadError] = useState('');
  const [semestersRetryKey, setSemestersRetryKey] = useState(0);
  const [contentRetryKey, setContentRetryKey] = useState(0);
  const [navigationRestored, setNavigationRestored] = useState(false);
  const [selectedCourse, setSelectedCourse] = useState(null);
  const [selectedSemester, setSelectedSemester] = useState(null);
  const [selectedUnit, setSelectedUnit] = useState(null);
  const [semesters, setSemesters] = useState([]);
  const [courseUnits, setCourseUnits] = useState([]);
const [totalCourses, setTotalCourses] = useState(0);
const [totalSemesters, setTotalSemesters] = useState(0);
const [totalCourseUnits, setTotalCourseUnits] = useState(0);
const [totalDocuments, setTotalDocuments] = useState(null);
const [statsLoading, setStatsLoading] = useState(true);
  const [documents, setDocuments] = useState([]);
  const [selectedDocument, setSelectedDocument] = useState(null);
  const [showReader, setShowReader] = useState(false);
  const [showFlashcards, setShowFlashcards] = useState(false);
  const [showQuiz, setShowQuiz] = useState(false);
  const [showNotes, setShowNotes] = useState(false);
  const [showAnalytics, setShowAnalytics] = useState(false);
  const [showAdvancedSearch, setShowAdvancedSearch] = useState(false);

  useEffect(() => {
    const handleGlobalShortcut = (event) => {
      if ((event.ctrlKey || event.metaKey) && String(event.key).toLowerCase() === 'k') {
        event.preventDefault();
        setShowAdvancedSearch(true);
      }
    };
    window.addEventListener('keydown', handleGlobalShortcut);
    return () => window.removeEventListener('keydown', handleGlobalShortcut);
  }, []);
  const [showLearningHub, setShowLearningHub] = useState(false);
  const [showStudyGroups, setShowStudyGroups] = useState(false);
  const [loadError, setLoadError] = useState(null);
  const thumbnailJobsRef = useRef(new Set());
  const thumbnailGenerationRunningRef = useRef(false);
  const thumbnailQueuePendingRef = useRef(false);
  const [thumbnailQueueVersion, setThumbnailQueueVersion] = useState(0);

  // Cache one-shot homepage reads and aggregate counts. Real-time course,
  // semester, unit and document subscriptions remain Firestore onSnapshot feeds.
  const latestDocumentsQuery = useQuery({
    queryKey: ['latest-documents', resourceRefreshKey],
    queryFn: async () => {
      const result = await fetchLatestDocuments(10, resourceRefreshKey > 0);
      if (!result?.success) throw new Error(result?.error || 'Latest documents are temporarily unavailable');
      return (result.data || []).filter((item) => item?.status !== 'deleted').slice(0, 10);
    },
    staleTime: 30 * 1000
  });

  const hierarchyStatsQuery = useQuery({
    queryKey: ['course-hierarchy-stats', courses.map((course) => course.id).sort()],
    enabled: courses.length > 0,
    queryFn: async () => {
      const courseResults = await Promise.all(courses.map(async (course) => {
        const semesterResult = await fetchSemesters(course.id);
        if (!semesterResult?.success) return { semesters: 0, units: 0 };
        const unitResults = await Promise.all(
          semesterResult.data.map((semester) => fetchCourseUnits(course.id, semester.id))
        );
        return {
          semesters: semesterResult.data.length,
          units: unitResults.reduce((total, result) => total + (result?.success ? result.data.length : 0), 0)
        };
      }));
      return courseResults.reduce((totals, result) => ({
        totalSemesters: totals.totalSemesters + result.semesters,
        totalCourseUnits: totals.totalCourseUnits + result.units
      }), { totalSemesters: 0, totalCourseUnits: 0 });
    },
    staleTime: 5 * 60 * 1000
  });

  useEffect(() => {
    // An unread activation notice is shown when the user next logs in, or
    // immediately if approval arrives while their session is already open.
    setActivationNoticeVisible(
      !!(isAuthenticated && userProfile?.activationNoticeId &&
        userProfile?.activationNotice && userProfile.activationNotice.read !== true)
    );
  }, [isAuthenticated, userProfile?.activationNoticeId, userProfile?.activationNotice, userProfile?.activationNotice?.read]);

  // A newly activated subscriber must never keep seeing the payment dialog.
  useEffect(() => {
    if (isSubscriber) setShowPaymentModal(false);
  }, [isSubscriber]);

  const dismissActivationCelebration = async () => {
    setActivationNoticeVisible(false);
    if (!currentUser?.uid || !userProfile?.activationNoticeId) return;
    try {
      await updateUserSubscription(currentUser.uid, {
        'activationNotice.read': true,
        activationNoticeReadAt: new Date()
      });
    } catch (error) {
      console.error('Could not mark activation notification as read:', error);
    }
  };

  useEffect(() => {
    if (latestDocumentsQuery.isPending) {
      setLoading(true);
      setLoadError(null);
      return;
    }
    if (latestDocumentsQuery.isSuccess) {
      setLatestDocuments(latestDocumentsQuery.data || []);
      setLoading(false);
      setLoadError(null);
      return;
    }
    if (latestDocumentsQuery.isError) {
      console.error('[RESOURCES] Latest documents query failed:', latestDocumentsQuery.error);
      setLoadError(latestDocumentsQuery.error?.message || 'Latest documents are temporarily unavailable');
      setLoading(false);
    }
  }, [latestDocumentsQuery.isPending, latestDocumentsQuery.isSuccess, latestDocumentsQuery.isError, latestDocumentsQuery.data, latestDocumentsQuery.error]);

  useEffect(() => {
    // Keep the course listener stable; retrying latest documents should not
    // create extra Firestore listeners or reads.
    return subscribeToCourses((nextCourses) => {
      setCourses(nextCourses || []);
    }, (error) => console.error('[REALTIME] MainContent courses:', error));
  }, []);

  useEffect(() => {
    setTotalCourses(courses.length);
  }, [courses]);

  useEffect(() => {
    let active = true;
    fetchTotalResourceCount(false)
      .then((result) => {
        if (active && result?.success && Number.isFinite(Number(result.totalDocuments))) {
          setTotalDocuments(Number(result.totalDocuments));
        }
      })
      .catch((error) => console.warn('[STATS] Could not load total document count:', error?.message || error));
    return () => { active = false; };
  }, [resourceRefreshKey]);

  // The aggregate count query runs independent Firestore reads in parallel
  // and is cached for five minutes instead of serially traversing the hierarchy.
  useEffect(() => {
    if (courses.length === 0) {
      setTotalSemesters(0);
      setTotalCourseUnits(0);
      setStatsLoading(false);
    } else if (hierarchyStatsQuery.isPending) {
      setStatsLoading(true);
    } else if (hierarchyStatsQuery.isSuccess) {
      setTotalSemesters(hierarchyStatsQuery.data.totalSemesters);
      setTotalCourseUnits(hierarchyStatsQuery.data.totalCourseUnits);
      setStatsLoading(false);
    } else if (hierarchyStatsQuery.isError) {
      console.error('[STATS] Failed to load course hierarchy counts:', hierarchyStatsQuery.error);
      setStatsLoading(false);
    }
  }, [courses.length, hierarchyStatsQuery.isPending, hierarchyStatsQuery.isSuccess, hierarchyStatsQuery.isError, hierarchyStatsQuery.data, hierarchyStatsQuery.error]);

  const restoreNavigationSnapshot = (saved) => {
    const snapshot = saved && typeof saved === 'object' ? saved : {};
    setSelectedCourse(snapshot.course || null);
    setSelectedSemester(snapshot.semester || null);
    setSelectedUnit(snapshot.unit || null);
    setSemesters(Array.isArray(snapshot.semesters) ? snapshot.semesters : []);
    setCourseUnits(Array.isArray(snapshot.courseUnits) ? snapshot.courseUnits : []);
    setDocuments(Array.isArray(snapshot.documents) ? snapshot.documents : []);
    setSelectedDocument(null);
    setShowReader(false);
    setSubLoadError('');
    setSubLoading(Boolean(snapshot.course || snapshot.semester || snapshot.unit));
  };

  useEffect(() => {
    // Prefer the snapshot attached to this exact browser-history entry. The
    // sessionStorage value remains a fallback for older entries and reloads.
    try {
      const historySnapshot = window.history.state?.medidocsNavigation;
      const storedSnapshot = JSON.parse(sessionStorage.getItem('medidocs_navigation_state_v1') || 'null');
      restoreNavigationSnapshot(historySnapshot || storedSnapshot);
    } catch (error) {
      console.info('[NAVIGATION] Saved navigation state unavailable:', error?.message);
    } finally {
      setNavigationRestored(true);
    }

    const restoreFromHistory = (event) => {
      // Each Back/Forward entry owns its own course → semester → unit state.
      // Never reuse a snapshot belonging to a different history entry.
      restoreNavigationSnapshot(event.state?.medidocsNavigation || null);
    };

    window.addEventListener('popstate', restoreFromHistory);
    return () => window.removeEventListener('popstate', restoreFromHistory);
  }, []);

  useEffect(() => {
    if (!navigationRestored) return;
    const snapshot = {
      course: selectedCourse,
      semester: selectedSemester,
      unit: selectedUnit,
      semesters,
      courseUnits,
      documents
    };
    try {
      sessionStorage.setItem('medidocs_navigation_state_v1', JSON.stringify(snapshot));
    } catch (error) {
      console.info('[NAVIGATION] Could not persist navigation state:', error?.message);
    }

    // Preserve the route metadata written by App.js while attaching the
    // hierarchy selection to the current history entry.
    try {
      const currentState = window.history.state || {};
      window.history.replaceState(
        { ...currentState, medidocsNavigation: snapshot },
        '',
        window.location.href
      );
    } catch (error) {
      console.info('[NAVIGATION] Could not attach state to browser history:', error?.message);
    }
  }, [navigationRestored, selectedCourse, selectedSemester, selectedUnit, semesters, courseUnits, documents]);

  const handleCourseClick = (course) => {
    // Selecting a course must always enter its semester list, never leave a
    // previously opened document reader on top of the navigation view.
    const sameCourse = Boolean(course?.id && selectedCourse?.id && course.id === selectedCourse.id);
    setShowReader(false);
    setSelectedDocument(null);
    setSelectedCourse(course);
    setSelectedSemester(null);
    setSelectedUnit(null);
    if (!sameCourse || semesters.length === 0) {
      setSemesters([]);
      setSubLoading(true);
    }
    setCourseUnits([]);
    setDocuments([]);
    setSubLoadError('');
    // Always bump the retry key so re-selecting the same course re-triggers the subscription effect.
    setSemestersRetryKey((key) => key + 1);
    setView('semesters');
  };

  useEffect(() => {
    if (!selectedCourse?.id) return undefined;
    let active = true;
    setSemesters([]);
    setSubLoadError('');
    setSubLoading(true);

    // Never leave the semester screen spinning forever if Firestore does not
    // deliver an initial snapshot (for example, due to configuration/network issues).
    const timeoutId = window.setTimeout(() => {
      if (!active) return;
      setSubLoading(false);
      setSubLoadError('Semesters are taking too long to load. Check your connection and try again.');
    }, 12000);

    const unsubscribe = subscribeToSemesters(
      selectedCourse.id,
      (items) => {
        if (!active) return;
        window.clearTimeout(timeoutId);
        setSemesters(items);
        setSubLoading(false);
        setSubLoadError('');
      },
      (error) => {
        if (!active) return;
        window.clearTimeout(timeoutId);
        console.error('[REALTIME] Semesters:', error);
        setSubLoading(false);
        setSubLoadError('Could not load semesters. Please retry. If the problem continues, the course data service may be unavailable.');
      }
    );

    return () => {
      active = false;
      window.clearTimeout(timeoutId);
      if (typeof unsubscribe === 'function') unsubscribe();
    };
  }, [selectedCourse?.id, semestersRetryKey]);

  const handleSemesterClick = (semester) => {
    const sameSemester = Boolean(semester?.id && selectedSemester?.id && semester.id === selectedSemester.id);
    setSelectedSemester(semester);
    setSelectedUnit(null);
    if (!sameSemester || courseUnits.length === 0) {
      setCourseUnits([]);
      setSubLoading(true);
    }
    setDocuments([]);
    setSubLoadError('');
    setContentRetryKey((key) => key + 1);
    setView('courseunits');
  };

  useEffect(() => {
    if (!selectedCourse?.id || !selectedSemester?.id) return undefined;
    let active = true;
    setCourseUnits([]);
    setSubLoadError('');
    setSubLoading(true);
    const timeoutId = window.setTimeout(() => {
      if (!active) return;
      setSubLoading(false);
      setSubLoadError('Course units are taking too long to load. Check your connection and try again.');
    }, 12000);
    const unsubscribe = subscribeToCourseUnits(
      selectedCourse.id,
      selectedSemester.id,
      (items) => {
        if (!active) return;
        window.clearTimeout(timeoutId);
        setCourseUnits(items);
        setSubLoading(false);
        setSubLoadError('');
      },
      (error) => {
        if (!active) return;
        window.clearTimeout(timeoutId);
        console.error('[REALTIME] Course units:', error);
        setSubLoading(false);
        setSubLoadError('Could not load course units. Please retry.');
      }
    );
    return () => {
      active = false;
      window.clearTimeout(timeoutId);
      if (typeof unsubscribe === 'function') unsubscribe();
    };
  }, [selectedCourse?.id, selectedSemester?.id, contentRetryKey]);

  const handleUnitClick = (unit) => {
    const sameUnit = Boolean(unit?.id && selectedUnit?.id && unit.id === selectedUnit.id);
    setSelectedUnit(unit);
    if (!sameUnit || documents.length === 0) {
      setDocuments([]);
      setSubLoading(true);
    }
    setSubLoadError('');
    setContentRetryKey((key) => key + 1);
    setView('documents');
  };

  useEffect(() => {
    if (!selectedCourse?.id || !selectedSemester?.id || !selectedUnit?.id) return undefined;
    let active = true;
    setDocuments([]);
    setSubLoadError('');
    setSubLoading(true);
    const timeoutId = window.setTimeout(() => {
      if (!active) return;
      setSubLoading(false);
      setSubLoadError('Documents are taking too long to load. Check your connection and try again.');
    }, 12000);
    const unsubscribe = subscribeToDocuments(
      selectedCourse.id,
      selectedSemester.id,
      selectedUnit.id,
      (items) => {
        if (!active) return;
        window.clearTimeout(timeoutId);
        setDocuments(items.filter((item) => item.status !== 'deleted'));
        setSubLoading(false);
        setSubLoadError('');
      },
      (error) => {
        if (!active) return;
        window.clearTimeout(timeoutId);
        console.error('[REALTIME] Documents:', error);
        setSubLoading(false);
        setSubLoadError('Could not load documents. Please retry.');
      }
    );
    return () => {
      active = false;
      window.clearTimeout(timeoutId);
      if (typeof unsubscribe === 'function') unsubscribe();
    };
  }, [selectedCourse?.id, selectedSemester?.id, selectedUnit?.id, contentRetryKey]);


  // Generate missing thumbnails for visible course-unit cards and homepage carousel items.
  // Jobs run sequentially to avoid bursts of Cloudinary uploads and backend writes.
  // Metadata persistence is restricted to administrators on both client and server.
  useEffect(() => {
    if (!isAdmin) return;
    const sourceDocuments = view === 'documents' && selectedUnit?.id
      ? documents
      : view === 'home' ? latestDocuments : [];
    if (sourceDocuments.length === 0) return;

    const documentsNeedingThumbnails = sourceDocuments.filter((item) => {
      const hasThumbnail = item?.thumbnailUrl || item?.thumbnail || item?.thumbnailURL ||
        item?.thumbnail_url || item?.previewUrl || item?.coverImageUrl;
      const jobKey = item?.fullPath || [item?.courseId, item?.semesterId, item?.unitId, item?.id].join('/');
      return !hasThumbnail && getDocumentUrl(item) && !thumbnailJobsRef.current.has(jobKey);
    });

    const generateMissingThumbnails = async () => {
      if (thumbnailGenerationRunningRef.current) {
        thumbnailQueuePendingRef.current = true;
        return;
      }
      thumbnailGenerationRunningRef.current = true;
      try {
        for (const item of documentsNeedingThumbnails) {
        const jobKey = item?.fullPath || [item?.courseId, item?.semesterId, item?.unitId, item?.id].join('/');
        thumbnailJobsRef.current.add(jobKey);
        let thumbnailSaved = false;
        try {
          const result = await generateAndSaveDocumentThumbnail(item);
          if (!result?.success || !result.thumbnailUrl) continue;
          thumbnailSaved = true;

          const matchesDocument = (candidate) => item.fullPath && candidate?.fullPath
            ? item.fullPath === candidate.fullPath
            : candidate?.id === item.id && candidate?.courseId === item.courseId &&
              candidate?.semesterId === item.semesterId && candidate?.unitId === item.unitId;
          const withThumbnail = (candidate) => matchesDocument(candidate)
            ? { ...candidate, thumbnailUrl: result.thumbnailUrl }
            : candidate;

          setDocuments((current) => current.map(withThumbnail));
          setLatestDocuments((current) => current.map(withThumbnail));
          setSelectedDocument((current) => current && matchesDocument(current)
            ? { ...current, thumbnailUrl: result.thumbnailUrl }
            : current);
        } catch (error) {
          console.warn('[THUMBNAIL] Background document-card generation failed:', error?.message || error);
        } finally {
          if (!thumbnailSaved) thumbnailJobsRef.current.delete(jobKey);
        }
        }
      } finally {
        thumbnailGenerationRunningRef.current = false;
        if (thumbnailQueuePendingRef.current) {
          thumbnailQueuePendingRef.current = false;
          setThumbnailQueueVersion((version) => version + 1);
        }
      }
    };

    void generateMissingThumbnails();
  }, [view, selectedUnit?.id, documents, latestDocuments, isAdmin, thumbnailQueueVersion]);

  const hasFullDocumentAccess = isAdmin || isSubscriber;

  const canAccessDocument = (doc) => {
    if (!isAuthenticated || !user || user.isAnonymous) {
      addToast('Please log in or create an account before opening or downloading documents.', 'info');
      onLoginClick?.();
      return false;
    }
    if (isBanned || userProfile?.banned) {
      addToast('This account cannot access documents. Please contact support.', 'error');
      return false;
    }

    const isPremium = String(doc?.status || '').toLowerCase() === 'premium';
    if (!hasFullDocumentAccess && isPremium) {
      setSelectedPaymentPlan('monthly');
      setShowPaymentModal(true);
      addToast('An active subscription is required for premium documents.', 'info');
      return false;
    }

    if (!hasFullDocumentAccess && limitReached && !hasViewed(doc?.id)) {
      setSelectedPaymentPlan('monthly');
      setShowPaymentModal(true);
      addToast(`Your ${FREE_VIEW_LIMIT} free document views have been used. Choose a plan to continue.`, 'info');
      return false;
    }

    if (!hasFullDocumentAccess && doc?.id && !hasViewed(doc.id)) {
      recordView(doc.id);
    }
    return true;
  };

  const handleOpenBookmark = async (bookmark) => {
    if (!bookmark?.courseId || !bookmark?.semesterId || !bookmark?.unitId) {
      setView('courses');
      addToast('Choose the saved material from its course to reopen it.', 'info');
      return;
    }
    const course = courses.find((item) => item.id === bookmark.courseId);
    if (!course) {
      setView('courses');
      addToast('Browse courses to locate this saved material.', 'info');
      return;
    }
    try {
      const [semesterResult, unitResult, documentResult] = await Promise.all([
        fetchSemesters(bookmark.courseId),
        fetchCourseUnits(bookmark.courseId, bookmark.semesterId),
        fetchDocuments(bookmark.courseId, bookmark.semesterId, bookmark.unitId)
      ]);
      const semester = semesterResult.data?.find((item) => item.id === bookmark.semesterId);
      const unit = unitResult.data?.find((item) => item.id === bookmark.unitId);
      if (!semester || !unit) throw new Error('The saved course location is no longer available.');
      const unitDocuments = documentResult.success ? documentResult.data || [] : [];
      setSelectedCourse(course);
      setSelectedSemester(semester);
      setSelectedUnit(unit);
      setDocuments(unitDocuments);
      setSelectedDocument(null);
      setShowReader(false);
      setView('documents');

      const savedDocument = unitDocuments.find((item) =>
        (bookmark.documentId && item.id === bookmark.documentId) ||
        (bookmark.fullPath && item.fullPath === bookmark.fullPath)
      );
      if (savedDocument) {
        handleReadOnline(savedDocument);
      } else {
        addToast('Opened the saved course unit. The original document may have been moved or deleted.', 'info');
      }
    } catch (error) {
      console.error('[BOOKMARKS] Could not open saved material location:', error);
      setView('courses');
      addToast('Could not locate that saved material. Browse the course instead.', 'warning');
    }
  };

  const handleOpenRecentDocument = (item) => {
    if (getDocumentUrl(item)) {
      handleReadOnline(item);
      return;
    }
    void handleOpenBookmark(item);
  };

  const handleReadOnline = (doc) => {
    if (!canAccessDocument(doc)) return;
    const documentId = getAnalyticsDocumentId(doc);
    setSelectedDocument(doc);
    void recordDocumentView(documentId, {
      documentId,
      id: doc?.id || null,
      fullPath: doc?.fullPath || null,
      title: doc?.title || 'Untitled document',
      courseId: doc?.courseId || selectedCourse?.id || null,
      semesterId: doc?.semesterId || selectedSemester?.id || null,
      unitId: doc?.unitId || selectedUnit?.id || null,
      courseName: doc?.courseName || selectedCourse?.name || null,
      unitName: doc?.unitName || selectedUnit?.name || null,
      fileUrl: doc?.fileUrl || doc?.url || null,
      filePath: doc?.filePath || null,
      fileType: doc?.fileType || null,
      thumbnailUrl: getDocumentThumbnail(doc),
      status: doc?.status || 'free',
      description: doc?.description || null
    });
    setShowReader(true);
    // Only administrators may generate and persist missing thumbnails.
    // Readers can open documents normally without triggering media uploads.
    if (isAdmin) void generateAndSaveDocumentThumbnail(doc).then((result) => {
      if (!result?.success || !result.thumbnailUrl) return;

      const matchesDocument = (item) => {
        if (!item) return false;
        if (doc.fullPath && item.fullPath) return doc.fullPath === item.fullPath;
        return item.id === doc.id &&
          item.courseId === doc.courseId &&
          item.semesterId === doc.semesterId &&
          item.unitId === doc.unitId;
      };
      const withThumbnail = (item) => matchesDocument(item)
        ? { ...item, thumbnailUrl: result.thumbnailUrl }
        : item;

      setLatestDocuments((current) => current.map(withThumbnail));
      setDocuments((current) => current.map(withThumbnail));
      setSelectedDocument((current) => current && matchesDocument(current)
        ? { ...current, thumbnailUrl: result.thumbnailUrl }
        : current);
    }).catch((error) => {
      console.warn('[THUMBNAIL] First-open generation failed:', error?.message || error);
    });
  };

  const handleSearchResultSelect = (item, groupId) => {
    setShowAdvancedSearch(false);
    if (groupId === 'courses') {
      handleCourseClick(item);
      return;
    }
    if (item && (item.fileUrl || item.filePath || item.url || item.icedriveUrl || item.driveUrl)) {
      handleReadOnline(item);
      return;
    }
    addToast('This search result does not have a readable document link yet.', 'warning');
  };

  const handleReadOnlineRef = useRef(handleReadOnline);
  handleReadOnlineRef.current = handleReadOnline;

  // Keep legacy document-action fallbacks inside the same MediDocs reader.
  useEffect(() => {
    const handleInAppReadRequest = (event) => {
      if (event?.detail && typeof event.detail === 'object') {
        handleReadOnlineRef.current(event.detail);
      }
    };
    window.addEventListener('medidocs:read-document', handleInAppReadRequest);
    return () => window.removeEventListener('medidocs:read-document', handleInAppReadRequest);
  }, []);

  useEffect(() => {
    const handleDocumentActionError = (event) => {
      if (event?.detail && typeof event.detail === 'object') {
        const { action, message } = event.detail || {};
        addToast(message || `Unable to ${action} this document.`, 'error');
      }
    };
    window.addEventListener('medidocs:document-action-error', handleDocumentActionError);
    return () => window.removeEventListener('medidocs:document-action-error', handleDocumentActionError);
  }, [addToast]);

  const handleDownload = async (doc) => {
    if (!canAccessDocument(doc)) return;
    const url = getDocumentUrl(doc);
    if (!url) {
      addToast('No download link available for this document', 'error');
      return;
    }

    const documentId = getAnalyticsDocumentId(doc);
    // A download is its own activity. Do not also count it as a read.
    void recordDocumentDownload(documentId, {
      title: doc?.title || null,
      courseId: doc?.courseId || selectedCourse?.id || null,
      semesterId: doc?.semesterId || selectedSemester?.id || null,
      unitId: doc?.unitId || selectedUnit?.id || null,
      courseName: doc?.courseName || selectedCourse?.name || null
    });
    console.info('[MainContent] download', { id: doc?.id || null, title: doc?.title || null });
    await downloadDocument(doc);
  };

  const goBack = () => {
    if (view === 'documents' && selectedSemester) {
      setSelectedUnit(null);
      setDocuments([]);
      setView('courseunits');
    } else if (view === 'courseunits' && selectedCourse) {
      setSelectedSemester(null);
      setCourseUnits([]);
      setView('semesters');
    } else if (view === 'semesters') {
      setSelectedCourse(null);
      setSemesters([]);
      setView('courses');
    }
  };

  if (loading) {
    return <div className="min-h-screen flex items-center justify-center bg-gray-50 dark:bg-dark-bg"><div className="flex flex-col items-center gap-3"><Loader className="text-emerald-500" label="Loading MediDocs" /><p className="text-gray-500">Loading...</p></div></div>;
  }

  // Resource-index failures must not take the entire homepage offline. The
  // document carousel renders from the last-known-good browser cache when quota
  // is exhausted, while the rest of the site remains usable.
  if (view === 'home') {
    return (
      <div>
        <HeroSection user={user} onLoginClick={onLoginClick} onRegisterClick={onRegisterClick} onViewChange={setView} />
        <DocumentCarousel documents={latestDocuments} user={user} userProfile={userProfile} onReadDocument={handleReadOnline} onDownloadDocument={handleDownload} onRetry={() => setResourceRefreshKey((key) => key + 1)} />
        {isAuthenticated && (
          <StudentDashboard
            recentDocuments={recentDocuments}
            bookmarks={bookmarks}
            streak={streak}
            studyNotes={studyNotes}
            flashcards={flashcards}
            quizzes={quizzes}
            onOpenDocument={handleOpenRecentDocument}
            onOpenBookmark={handleOpenBookmark}
            onBrowseCourses={() => setView('courses')}
            onOpenLearning={() => setView('courses')}
          />
        )}
        {loadError && <div role="status" className="mx-auto my-4 max-w-5xl rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-700/60 dark:bg-amber-950/40 dark:text-amber-200"><p>{loadError}</p><button type="button" className="mt-2 font-semibold underline" onClick={() => setResourceRefreshKey((key) => key + 1)}>Retry loading documents</button></div>}
        <StatsSection totalCourses={totalCourses} totalSemesters={totalSemesters} totalCourseUnits={totalCourseUnits} totalDocuments={totalDocuments} statsLoading={statsLoading} />
        {!isAuthenticated && (
          <div className="max-w-2xl mx-auto px-4 py-8 text-center">
            <p className="text-gray-600 mb-4">Browse study materials freely. Log in or create a free account to open or download documents. Premium materials require an active subscription.</p>
            <div className="flex flex-col sm:flex-row gap-3 justify-center">
              <button onClick={onLoginClick} className="px-6 py-3 bg-emerald-600 text-white rounded-xl font-semibold hover:bg-emerald-700 transition-colors">Login to access documents</button>
              <button onClick={onRegisterClick} className="px-6 py-3 bg-white text-emerald-700 border border-emerald-600 rounded-xl font-semibold hover:bg-emerald-50 transition-colors">Create free account</button>
            </div>
          </div>
        )}
        <PaymentModal show={showPaymentModal} selectedPlan={selectedPaymentPlan} onClose={() => setShowPaymentModal(false)} onPaymentSuccess={async () => { await refreshUserProfile?.(); }} />
      </div>
    );
  }

  // Keep informational and course-discovery pages available to visitors and
  // crawlers. Authentication remains required for personal study workflows.
  const publicViews = new Set(['courses', 'about', 'contact', 'privacy']);
  if (!user && !publicViews.has(view)) {
    return <div className="min-h-[60vh] flex items-center justify-center bg-gray-50 dark:bg-dark-bg"><div className="text-center max-w-md mx-auto p-8"><div className="w-20 h-20 mx-auto bg-emerald-100 dark:bg-emerald-900/30 rounded-full flex items-center justify-center mb-6"><svg className="w-10 h-10 text-emerald-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 15v2m-6 4h12a2 2 0 002-2v-6H6v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z"></path></svg></div><h2 className="text-2xl font-bold text-gray-800 dark:text-dark-text mb-4">Login Required</h2><p className="text-gray-600 dark:text-dark-muted mb-6">Please log in or create an account to access this study feature. You can browse MediDocs, read about the platform, and review our privacy policy without an account.</p><div className="flex gap-4 justify-center"><button onClick={onLoginClick} className="px-6 py-3 bg-emerald-500 text-white rounded-xl font-medium hover:bg-emerald-600 transition-colors">Login</button><button onClick={onRegisterClick} className="px-6 py-3 bg-white text-emerald-600 border-2 border-emerald-500 rounded-xl font-medium hover:bg-emerald-50 transition-colors">Register</button></div></div></div>;
  }

  let content;
  switch (view) {
    case 'courses':
      content = (
        <div className="relative min-h-screen">
          <BackgroundImages />
          <div className="relative z-10 bg-gradient-to-br from-emerald-50 to-teal-50 dark:from-gray-900 dark:to-gray-800 min-h-screen py-8">
            <div className="mx-auto max-w-6xl px-4 md:px-6 lg:px-8">
              <div className="mb-8 text-center">
                <h1 className="text-3xl md:text-4xl font-bold text-gray-800 dark:text-dark-text">Courses & Study Tools</h1>
                <p className="mt-2 text-gray-600 dark:text-gray-300">Choose a course, or jump straight into your study tools.</p>
              </div>

              <div className="mb-10 rounded-3xl bg-white/90 dark:bg-gray-800/90 p-5 md:p-7 shadow-xl border border-emerald-100 dark:border-gray-700">
                <div className="mb-5 flex items-center gap-3">
                  <div className="w-11 h-11 rounded-2xl bg-emerald-100 dark:bg-emerald-900/40 flex items-center justify-center text-xl">📚</div>
                  <div>
                    <h2 className="text-xl md:text-2xl font-bold text-gray-800 dark:text-white">Study Tools</h2>
                    <p className="text-sm text-gray-500 dark:text-gray-300">Quizzes, flashcards, notes, analytics and search are all here now.</p>
                  </div>
                </div>
                <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3 md:gap-4">
                  <button onClick={() => setShowQuiz(true)} className="group rounded-2xl p-4 md:p-5 text-left bg-purple-600 text-white shadow-md hover:shadow-xl hover:-translate-y-1 transition-all">
                    <div className="text-2xl mb-2">📝</div><div className="font-bold">Quizzes</div><div className="text-xs text-purple-100 mt-1">Test your knowledge</div>
                  </button>
                  <button onClick={() => setShowFlashcards(true)} className="group rounded-2xl p-4 md:p-5 text-left bg-blue-600 text-white shadow-md hover:shadow-xl hover:-translate-y-1 transition-all">
                    <div className="text-2xl mb-2">🗂️</div><div className="font-bold">Flashcards</div><div className="text-xs text-blue-100 mt-1">Review key facts</div>
                  </button>
                  <button onClick={() => setShowNotes(true)} className="group rounded-2xl p-4 md:p-5 text-left bg-teal-600 text-white shadow-md hover:shadow-xl hover:-translate-y-1 transition-all">
                    <div className="text-2xl mb-2">🗒️</div><div className="font-bold">Notes</div><div className="text-xs text-teal-100 mt-1">Keep study notes</div>
                  </button>
                  <button onClick={() => setShowAnalytics(true)} className="group rounded-2xl p-4 md:p-5 text-left bg-amber-600 text-white shadow-md hover:shadow-xl hover:-translate-y-1 transition-all">
                    <div className="text-2xl mb-2">📊</div><div className="font-bold">Analytics</div><div className="text-xs text-amber-100 mt-1">Track your progress</div>
                  </button>
                  <button onClick={() => setShowAdvancedSearch(true)} className="group rounded-2xl p-4 md:p-5 text-left bg-indigo-600 text-white shadow-md hover:shadow-xl hover:-translate-y-1 transition-all">
                    <div className="text-2xl mb-2">🔎</div><div className="font-bold">Search</div><div className="text-xs text-indigo-100 mt-1">Find resources fast</div>
                  </button>
                  <button onClick={() => setShowLearningHub(true)} className="group rounded-2xl p-4 md:p-5 text-left bg-emerald-700 text-white shadow-md hover:shadow-xl hover:-translate-y-1 transition-all">
                    <div className="text-2xl mb-2">🧠</div><div className="font-bold">Learning Hub</div><div className="text-xs text-emerald-100 mt-1">Daily 20, cases, labs & calculators</div>
                  </button>
<button onClick={() => setShowStudyGroups(true)} className="group rounded-2xl p-4 md:p-5 text-left bg-emerald-700 text-white shadow-md hover:shadow-xl hover:-translate-y-1 transition-all">
                    <div className="text-2xl mb-2">🧠</div><div className="font-bold">Study Groups</div><div className="text-xs text-emerald-100 mt-1">Collaborate, share resources & discuss</div>
                  </button>
                </div>
              </div>

              <CourseGrid courses={courses} onBrowseClick={handleCourseClick} />
            </div>
          </div>
        </div>
      );
      break;
    case 'semesters':
      content = <div className="relative min-h-screen"><BackgroundImages /><div className="relative z-10 bg-gradient-to-br from-emerald-50 to-teal-50 dark:from-gray-900 dark:to-gray-800 min-h-screen py-8"><div className="mx-auto max-w-6xl px-4 md:px-6 lg:px-8"><button onClick={() => { setSelectedCourse(null); setView && setView('courses'); }} className="mb-6 flex items-center text-emerald-600 hover:text-emerald-700"><svg className="w-5 h-5 mr-2" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M15 19l-7-7 7-7"></path></svg>Back to Courses</button><h2 className="text-3xl font-bold text-gray-800 dark:text-dark-text mb-6">{selectedCourse?.name || 'Select a Course'}</h2>{subLoading ? <div className="flex justify-center py-8"><Loader className="text-emerald-500" label="Loading course content" /></div> : subLoadError ? <div className="rounded-xl border border-amber-200 bg-amber-50 p-5 text-center dark:border-amber-900 dark:bg-amber-950/30"><p className="text-amber-800 dark:text-amber-200">{subLoadError}</p><button type="button" onClick={() => setSemestersRetryKey((key) => key + 1)} className="mt-3 rounded-lg bg-emerald-600 px-4 py-2 font-semibold text-white hover:bg-emerald-700">Retry loading semesters</button></div> : <div className="grid grid-cols-1 gap-6">{semesters.map((semester) => <button type="button" key={semester.id} onClick={() => handleSemesterClick(semester)} className="w-full text-left bg-gradient-to-br from-emerald-400 to-teal-500 p-8 md:p-10 rounded-2xl shadow-lg hover:shadow-2xl hover:scale-[1.02] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-emerald-300 focus-visible:ring-offset-2 transition-all duration-300 border border-emerald-300"><h3 className="text-2xl font-bold text-white">{semester.name || semester.id}</h3><p className="text-emerald-100 text-base mt-2">Click to view course units</p></button>)}{semesters.length === 0 && <p className="text-gray-500">No semesters found for this course.</p>}</div>}</div></div></div>;
      break;
    case 'courseunits':
      content = <div className="relative min-h-screen"><BackgroundImages /><div className="relative z-10 bg-gradient-to-br from-emerald-50 to-teal-50 dark:from-gray-900 dark:to-gray-800 min-h-screen py-8"><div className="mx-auto max-w-6xl px-4 md:px-6 lg:px-8"><button onClick={goBack} className="mb-6 flex items-center text-emerald-600 hover:text-emerald-700"><svg className="w-5 h-5 mr-2" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M15 19l-7-7 7-7"></path></svg>Back to Semesters</button><h2 className="text-3xl font-bold text-gray-800 dark:text-dark-text mb-6">{selectedSemester?.name || 'Select a Semester'}</h2>{subLoading ? <div className="flex justify-center py-8"><div className="animate-spin rounded-full h-8 w-8 border-b-2 border-emerald-500"></div></div> : subLoadError ? <div className="rounded-xl border border-amber-200 bg-amber-50 p-5 text-center dark:border-amber-900 dark:bg-amber-950/30"><p className="text-amber-800 dark:text-amber-200">{subLoadError}</p><button type="button" onClick={() => setContentRetryKey((key) => key + 1)} className="mt-3 rounded-lg bg-emerald-600 px-4 py-2 font-semibold text-white hover:bg-emerald-700">Retry loading course units</button></div> : <div className="grid grid-cols-1 gap-6">{courseUnits.map((unit) => <button type="button" key={unit.id} onClick={() => handleUnitClick(unit)} className="w-full text-left bg-gradient-to-br from-emerald-400 to-teal-500 p-8 md:p-10 rounded-2xl shadow-lg hover:shadow-2xl hover:scale-[1.02] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-emerald-300 focus-visible:ring-offset-2 transition-all duration-300 border border-emerald-300"><h3 className="text-2xl font-bold text-white">{unit.name || unit.id}</h3><p className="text-emerald-100 text-base mt-2">Click to view documents</p></button>)}{courseUnits.length === 0 && <p className="text-gray-500">No course units found for this semester.</p>}</div>}</div></div></div>;
      break;
    case 'documents':
      content = (
        <div className="relative min-h-screen">
          <BackgroundImages />
          <div className="relative z-10 min-h-screen bg-gradient-to-br from-emerald-50 to-teal-50 py-8 dark:from-gray-900 dark:to-gray-800">
            <div className="mx-auto max-w-7xl px-4 md:px-6 lg:px-8">
              <button type="button" onClick={goBack} className="mb-6 inline-flex items-center text-emerald-700 transition hover:text-emerald-800 dark:text-emerald-400">
                <svg className="mr-2 h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M15 19l-7-7 7-7" />
                </svg>
                Back to Course Units
              </button>

              <div className="mb-7">
                <p className="text-xs font-bold uppercase tracking-[0.18em] text-emerald-700 dark:text-emerald-400">
                  {selectedCourse?.name || 'Course materials'}
                </p>
                <h2 className="mt-2 text-3xl font-extrabold text-gray-900 dark:text-dark-text">
                  {selectedUnit?.name || 'Documents'}
                </h2>
                <p className="mt-2 text-sm text-gray-600 dark:text-gray-400">
                  {documents.length} {documents.length === 1 ? 'study resource' : 'study resources'}
                </p>
              </div>

              {subLoading ? (
                <div className="flex justify-center py-12">
                  <Loader className="text-emerald-500" label="Loading documents" />
                </div>
              ) : subLoadError ? (
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-6 text-center dark:border-amber-900 dark:bg-amber-950/30">
                  <p className="text-amber-800 dark:text-amber-200">{subLoadError}</p>
                  <button type="button" onClick={() => setContentRetryKey((key) => key + 1)} className="mt-3 rounded-lg bg-emerald-600 px-4 py-2 font-semibold text-white hover:bg-emerald-700">Retry loading documents</button>
                </div>
              ) : documents.length > 0 ? (
                <VirtualizedDocumentGrid items={documents} renderItem={(doc) => {
                    const thumbnail = getDocumentThumbnail(doc);
                    const documentUrl = getDocumentUrl(doc);
                    return (
                      <article key={doc.id} className="group flex h-full flex-col overflow-hidden rounded-2xl border border-gray-200 bg-white shadow-sm transition duration-300 hover:-translate-y-1 hover:shadow-xl dark:border-gray-700 dark:bg-gray-800">
                        <div className="relative aspect-[16/10] overflow-hidden bg-gradient-to-br from-emerald-100 via-teal-100 to-cyan-100 dark:from-gray-700 dark:via-gray-800 dark:to-gray-700">
                          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-emerald-700 dark:text-emerald-300" aria-hidden="true">
                            <FileText className="h-12 w-12 opacity-80" />
                          </div>
                          {thumbnail && (
                            <img
                              src={thumbnail}
                              alt={`${doc.title || 'Study document'} thumbnail`}
                              loading="lazy"
                              className="absolute inset-0 h-full w-full object-cover transition duration-500 group-hover:scale-105"
                              onError={(event) => { event.currentTarget.style.display = 'none'; }}
                            />
                          )}
                        </div>

                        <div className="flex flex-1 flex-col p-5">
                          <div className="mb-2 flex items-center gap-2">
                            <span className={`rounded-md px-2 py-1 text-[10px] font-bold uppercase tracking-wider ${String(doc.status || '').toLowerCase() === 'premium' ? 'bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300' : 'bg-gray-100 text-gray-600 dark:bg-gray-700 dark:text-gray-300'}`}>
                              {String(doc.status || '').toLowerCase() === 'premium' ? 'Premium' : 'Free'}
                            </span>
                          </div>
                          <h3 className="line-clamp-2 text-lg font-bold leading-snug text-gray-900 dark:text-dark-text">
                            {doc.title || doc.name || doc.id || 'Untitled document'}
                          </h3>
                          <p className="mt-2 line-clamp-3 flex-1 text-sm leading-relaxed text-gray-600 dark:text-gray-400">
                            {doc.description || 'Open this study resource to review its learning material.'}
                          </p>

                          <div className="mt-5 grid grid-cols-2 gap-2">
                            <button
                              type="button"
                              disabled={!documentUrl}
                              onClick={() => handleReadOnline(doc)}
                              className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-emerald-600 px-3 py-2 text-sm font-bold text-white transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              <BookOpen className="h-4 w-4" aria-hidden="true" />
                              Read online
                            </button>
                            <button
                              type="button"
                              disabled={!documentUrl}
                              onClick={() => handleDownload(doc)}
                              className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-gray-200 bg-white px-3 py-2 text-sm font-bold text-gray-700 transition hover:border-emerald-300 hover:bg-emerald-50 disabled:cursor-not-allowed disabled:opacity-40 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-200 dark:hover:bg-gray-700"
                            >
                              <Download className="h-4 w-4" aria-hidden="true" />
                              Download
                            </button>
                          </div>
                        </div>
                      </article>
                    );
                }} />
              ) : (
                <div className="rounded-2xl border border-dashed border-gray-300 bg-white/70 px-6 py-12 text-center dark:border-gray-700 dark:bg-gray-800/60">
                  <FileText className="mx-auto h-10 w-10 text-gray-400" aria-hidden="true" />
                  <p className="mt-3 font-semibold text-gray-800 dark:text-gray-200">No documents found for this course unit.</p>
                </div>
              )}
            </div>
          </div>
        </div>
      );
      break;
    case 'about':
      content = <AboutSection />;
      break;
    case 'articles':
      content = <Articles />;
      break;
    case 'contact':
      content = <ContactSection onContactClick={onContactClick} />;
      break;
    case 'privacy':
      content = <PrivacySection />;
      break;
    default:
      content = <div className="space-y-0"><HeroSection user={user} onLoginClick={onLoginClick} onRegisterClick={onRegisterClick} onViewChange={setView} /><StatsSection totalCourses={totalCourses} totalSemesters={totalSemesters} totalCourseUnits={totalCourseUnits} totalDocuments={totalDocuments} statsLoading={statsLoading} />{loadError && <div role="status" className="mx-auto my-4 max-w-5xl rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-700/60 dark:bg-amber-950/40 dark:text-amber-200"><p>{loadError}</p><button type="button" className="mt-2 font-semibold underline" onClick={() => setResourceRefreshKey((key) => key + 1)}>Retry loading documents</button></div>}<DocumentCarousel documents={latestDocuments} user={user} userProfile={userProfile} onReadDocument={handleReadOnline} onDownloadDocument={handleDownload} onRetry={() => setResourceRefreshKey((key) => key + 1)} /><LatestDocuments documents={latestDocuments} user={user} userProfile={userProfile} onViewChange={setView} onReadDocument={handleReadOnline} onDownloadDocument={handleDownload} onRetry={() => setResourceRefreshKey((key) => key + 1)} /></div>;
      break;
  }

  return (
    <>
      {content}
      {activationNoticeVisible && userProfile?.activationNotice && (
        <div role="dialog" aria-modal="true" aria-labelledby="activation-celebration-title" className="fixed inset-0 z-[130] flex items-center justify-center overflow-hidden bg-slate-950/70 p-4 backdrop-blur-sm">
          <style>{`
            @keyframes medidocs-balloon-float { 0% { transform: translateY(35px) rotate(-8deg); opacity: .35; } 50% { transform: translateY(-18px) rotate(7deg); opacity: 1; } 100% { transform: translateY(35px) rotate(-8deg); opacity: .35; } }
            @keyframes medidocs-confetti-fall { 0% { transform: translateY(-15vh) rotate(0deg); opacity: 1; } 100% { transform: translateY(110vh) rotate(720deg); opacity: 0; } }
          `}</style>
          <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
            {['🎈','🎈','🎈','🎈','🎈','🎈','🎈','🎈'].map((balloon, index) => (
              <span key={index} className="absolute text-4xl sm:text-6xl" style={{ left: `${6 + index * 12}%`, top: `${12 + (index % 3) * 22}%`, animation: `medidocs-balloon-float ${3 + (index % 3) * 0.7}s ease-in-out ${index * 0.18}s infinite` }}>{balloon}</span>
            ))}
            {Array.from({ length: 28 }, (_, index) => (
              <span key={`confetti-${index}`} className="absolute h-2 w-2 rounded-sm bg-amber-300" style={{ left: `${(index * 37) % 100}%`, top: '-12px', animation: `medidocs-confetti-fall ${3 + (index % 5) * 0.55}s linear ${(index % 7) * 0.3}s infinite`, backgroundColor: ['#fbbf24','#34d399','#60a5fa','#f472b6','#c084fc'][index % 5] }} />
            ))}
          </div>
          <div className="relative w-full max-w-lg rounded-3xl border border-emerald-200 bg-white px-7 py-9 text-center shadow-2xl dark:border-emerald-700 dark:bg-gray-900">
            <div className="mb-3 text-5xl" aria-hidden="true">🎉 🎈 🥳</div>
            <p className="text-xs font-black uppercase tracking-[0.22em] text-emerald-600 dark:text-emerald-400">MediDocs Premium</p>
            <h2 id="activation-celebration-title" className="mt-2 text-3xl font-black text-gray-900 dark:text-white">Congratulations!</h2>
            <p className="mt-3 text-lg font-semibold text-gray-700 dark:text-gray-200">Your account has been activated.</p>
            <p className="mt-2 text-sm leading-relaxed text-gray-600 dark:text-gray-300">{userProfile.activationNotice.message}</p>
            <div className="mt-5 rounded-2xl bg-emerald-50 px-4 py-3 text-sm font-bold text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-200">
              {userProfile.activationNotice.plan || 'Premium access'} · {userProfile.activationNotice.durationDays} days
            </div>
            <button type="button" onClick={dismissActivationCelebration} className="mt-6 w-full rounded-xl bg-emerald-600 px-5 py-3 font-bold text-white shadow-lg transition hover:bg-emerald-700 focus:outline-none focus:ring-4 focus:ring-emerald-300">
              Continue to MediDocs
            </button>
          </div>
        </div>
      )}
      <PaymentModal show={showPaymentModal} selectedPlan={selectedPaymentPlan} onClose={() => setShowPaymentModal(false)} onPaymentSuccess={async () => { await refreshUserProfile?.(); }} />
      {showReader && selectedDocument && <DocumentReader
        document={selectedDocument}
        onProgress={(seconds, progressPercent) => {
          // DocumentReader can emit progress during unmount/fast navigation.
          // Keep the reader resilient even if the study context is unavailable.
          if (typeof recordDocumentProgress !== 'function') return;
          void recordDocumentProgress(
            getAnalyticsDocumentId(selectedDocument),
            seconds,
            progressPercent,
            { title: selectedDocument?.title || null }
          );
        }}
        onClose={() => setShowReader(false)}
        onDownload={handleDownload}
      />}
      {showFlashcards && <FlashcardStudy courseId={selectedCourse?.id} unitId={selectedUnit?.id} onClose={() => setShowFlashcards(false)} />}
      {showQuiz && <AdaptiveQuiz courseId={selectedCourse?.id} unitId={selectedUnit?.id} onClose={() => setShowQuiz(false)} />}
      {showNotes && <CollaborativeNotes courseId={selectedCourse?.id} unitId={selectedUnit?.id} onClose={() => setShowNotes(false)} />}
      {showAnalytics && <AnalyticsDashboard onClose={() => setShowAnalytics(false)} />}
      {showAdvancedSearch && <AdvancedSearch onClose={() => setShowAdvancedSearch(false)} onViewChange={setView} onSelectResult={handleSearchResultSelect} />}
      {showStudyGroups && <StudyGroups onClose={() => setShowStudyGroups(false)} user={user} />}
      {showLearningHub && <LearningHub onClose={() => setShowLearningHub(false)} onOpenQuiz={() => { setShowLearningHub(false); setShowQuiz(true); }} onOpenAIChat={(prompt) => { setShowLearningHub(false); onAIChatClick?.(prompt); }} />}
    </>
  );
};

export default MainContent;
