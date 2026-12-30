import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  approveUserSubscription,
  uploadManagedDocument,
  uploadManagedThumbnail,
  deleteManagedDocumentObject,
  listStorageFiles,
  deleteStorageFile,
  createStorageFolder,
  declinePayment,
  approvePaymentAndActivateUser,
  lockExpiredSubscriptions,
  getSubscriptionCountdown,
  SUBSCRIPTION_PLANS,
  recordAdminAuditEvent,
} from '../services/FirestoreService';
import { generateThumbnail } from '../utils/thumbnailGenerator';
import {
  collection,
  onSnapshot,
  doc as docRef,
  updateDoc,
  deleteDoc,
  getDocs,
  writeBatch,
  addDoc,
  setDoc,
  serverTimestamp
} from 'firebase/firestore';
import { db } from '../firebase';
import { useAuth } from '../context/AuthContext';

// Delete a Firestore collection in batches below Firestore's 500-write limit.
// This helper is used for the documents subcollections beneath a course unit.
const deleteCollectionInBatches = async (collectionPath) => {
  if (!db || typeof collectionPath !== 'string' || !collectionPath.trim()) {
    throw new Error('A valid Firestore collection path is required.');
  }

  const snapshot = await getDocs(collection(db, collectionPath));
  if (snapshot.empty) return 0;

  let deletedCount = 0;
  const docs = snapshot.docs;
  for (let index = 0; index < docs.length; index += 450) {
    const batch = writeBatch(db);
    docs.slice(index, index + 450).forEach((documentSnapshot) => {
      batch.delete(documentSnapshot.ref);
    });
    await batch.commit();
    deletedCount += Math.min(450, docs.length - index);
  }

  return deletedCount;
};

const AdminDashboard = ({ user, onViewChange }) => {
  const { createUser, banUser, currentUser, isAdmin } = useAuth();
  const [activeTab, setActiveTab] = useState(() => {
    try {
      return localStorage.getItem('medidocs_admin_tab') || 'overview';
    } catch {
      return 'overview';
    }
  });

  const handleTabChange = (tabId) => {
    setActiveTab(tabId);
    try {
      localStorage.setItem('medidocs_admin_tab', tabId);
    } catch {}
  };

  const seedPlaceholderDocuments = async () => {
    if (!currentUser) {
      setSeedError('You must be signed in to seed documents.');
      return;
    }
    if (!window.confirm('Create five placeholder documents in every existing course unit? Certificate in Pharmacy will be excluded. Existing documents will not be overwritten.')) return;
    try {
      setSeedLoading(true);
      setSeedResult(null);
      setSeedError(null);
      const token = await currentUser.getIdToken();
      const response = await fetch('/api/admin/seed-placeholder-documents', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.success) throw new Error(data.error || ('Request failed with status ' + response.status));
      setSeedCompleted(true);
      try {
        localStorage.setItem('medidocs_placeholder_seeding_completed_v1', 'true');
      } catch {}
      setSeedResult({
        message: 'Placeholder seeding complete: ' + data.created + ' created, ' + data.skipped + ' already present.',
        processedUnits: data.processedUnits,
        created: data.created,
        skipped: data.skipped,
        excludedCourses: data.excludedCourses
      });
    } catch (error) {
      setSeedError(error && error.message ? error.message : 'Placeholder document seeding failed.');
    } finally {
      setSeedLoading(false);
    }
  };

  const [documents, setDocuments] = useState([]);
  const [users, setUsers] = useState([]);
  const [payments, setPayments] = useState([]);
  const [auditLogs, setAuditLogs] = useState([]);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditError, setAuditError] = useState('');
  const [auditRefreshKey, setAuditRefreshKey] = useState(0);
  const [courses, setCourses] = useState([]);
  const [semesters, setSemesters] = useState([]);
  const [units, setUnits] = useState([]);
  const [structureCounts, setStructureCounts] = useState({ totalCourses: null, totalSemesters: null, totalUnits: null });
  const [stats, setStats] = useState({
    totalDocuments: 0,
    totalUsers: 0,
    totalPayments: 0,
    latestDocuments: 0,
    premiumDocuments: 0,
    totalCourses: 0,
    totalSemesters: 0,
    totalUnits: 0
  });
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [paystackPublicKey, setPaystackPublicKey] = useState('');
  const [paystackSecretKey, setPaystackSecretKey] = useState('');
  const [savingConfig, setSavingConfig] = useState(false);
  const [configMessage, setConfigMessage] = useState('');
  const [paymentActionLoading, setPaymentActionLoading] = useState({});
  const [paymentStatusFilter, setPaymentStatusFilter] = useState('all');
  const [subscriptionCountdowns, setSubscriptionCountdowns] = useState({});

  const [newDoc, setNewDoc] = useState({
    title: '',
    filePath: '',
    fileUrl: '',
    documentFile: null,
    thumbnailUrl: '',
    thumbnailFile: null,
    description: '',
    time: 'normal',
    status: 'free',
    courseId: '',
    semesterId: '',
    unitId: ''
  });
  const [selectedDocumentId, setSelectedDocumentId] = useState('');
  const [addingDoc, setAddingDoc] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(null);
  const [thumbnailPreview, setThumbnailPreview] = useState('');
  const [thumbnailGenerating, setThumbnailGenerating] = useState(false);
  const [thumbnailBackfillLoading, setThumbnailBackfillLoading] = useState(false);
  const [thumbnailBackfillMessage, setThumbnailBackfillMessage] = useState('');
  const [thumbnailBackfillPercent, setThumbnailBackfillPercent] = useState(0);
  const fileInputRef = useRef(null);

  const [showCourseForm, setShowCourseForm] = useState(false);
  const [newCourseName, setNewCourseName] = useState('');
  const [addingCourse, setAddingCourse] = useState(false);

  const [showSemesterForm, setShowSemesterForm] = useState(false);
  const [newSemesterName, setNewSemesterName] = useState('');
  const [addingSemester, setAddingSemester] = useState(false);

  const [showUnitForm, setShowUnitForm] = useState(false);
  const [newUnitName, setNewUnitName] = useState('');
  const [addingUnit, setAddingUnit] = useState(false);

  const [editingCourse, setEditingCourse] = useState(null);
  const [editCourseName, setEditCourseName] = useState('');
  const [updatingCourse, setUpdatingCourse] = useState(false);

  const [editingSemester, setEditingSemester] = useState(null);
  const [editSemesterName, setEditSemesterName] = useState('');
  const [updatingSemester, setUpdatingSemester] = useState(false);

  const [editingUnit, setEditingUnit] = useState(null);
  const [editUnitName, setEditUnitName] = useState('');
  const [updatingUnit, setUpdatingUnit] = useState(false);

  const [editingDocument, setEditingDocument] = useState(null);
  const [editDocForm, setEditDocForm] = useState({
    title: '',
    filePath: '',
    fileUrl: '',
    documentFile: null,
    thumbnailUrl: '',
    description: '',
    time: 'normal',
    status: 'free',
    courseId: '',
    semesterId: '',
    unitId: ''
  });
  const [updatingDocument, setUpdatingDocument] = useState(false);
  const [replacementFile, setReplacementFile] = useState(null);
  const [replacementProgress, setReplacementProgress] = useState(null);
  const [storageFiles, setStorageFiles] = useState([]);
  const [backblazeVerifying, setBackblazeVerifying] = useState(false);
  const [backblazeResult, setBackblazeResult] = useState(null);
  const [backblazeError, setBackblazeError] = useState('');
  const [loadingStorage, setLoadingStorage] = useState(false);
  const [storageFolder, setStorageFolder] = useState('');
  const [storageMessage, setStorageMessage] = useState('');
  const [newFolderName, setNewFolderName] = useState('');
  const [creatingFolder, setCreatingFolder] = useState('');
  const [seedCompleted, setSeedCompleted] = useState(() => {
    try {
      return localStorage.getItem('medidocs_placeholder_seeding_completed_v1') === 'true';
    } catch {
      return false;
    }
  });
  const [seedLoading, setSeedLoading] = useState(false);
  const [seedResult, setSeedResult] = useState(null);
  const [seedError, setSeedError] = useState(null);


  // Resource totals are cached locally so a temporary Firestore quota outage
  // never turns known course structure into misleading zero counts.
  const RESOURCE_COUNTS_CACHE_KEY = 'medidocs_admin_resource_counts_v1';

  const loadData = useCallback(async () => {
    console.info('[REALTIME] Admin dashboard refresh is listener-driven; no manual reload required.');
  }, []);

  useEffect(() => {
    if (!isAdmin || !db) return undefined;

    setLoading(true);
    let mounted = true;

    try {
      const cachedCounts = JSON.parse(localStorage.getItem(RESOURCE_COUNTS_CACHE_KEY) || 'null');
      if (cachedCounts && ['totalCourses', 'totalSemesters', 'totalUnits'].every((key) =>
        Number.isFinite(cachedCounts[key]) && cachedCounts[key] >= 0
      )) {
        setStructureCounts(cachedCounts);
      }
    } catch (cacheError) {
      console.info('[CACHE] Admin resource counts unavailable:', cacheError?.message || cacheError);
    }

    // Admin resource data is served through the server-side Firebase Admin SDK.
    // This avoids client-side collection-group permission failures and removes a
    // large set of realtime listeners from the administrator dashboard.
    let resourceRefreshTimer;
    const loadAdminResources = async () => {
      try {
        const response = await fetch('/api/resources/index?limit=10000');
        const result = await response.json().catch(() => ({}));
        if (!response.ok || !result.success) {
          throw new Error(result.error || 'Resource index unavailable');
        }
        if (!mounted) return;

        const allDocs = Array.isArray(result.data) ? result.data.map((item) => ({
          ...item,
          fullPath: item.fullPath || ''
        })) : [];
        setDocuments(allDocs);
        const nextStructureCounts = {
          totalCourses: Number.isFinite(Number(result.totalCourses)) ? Number(result.totalCourses) : null,
          totalSemesters: Number.isFinite(Number(result.totalSemesters)) ? Number(result.totalSemesters) : null,
          totalUnits: Number.isFinite(Number(result.totalUnits)) ? Number(result.totalUnits) : null
        };
        setStructureCounts(nextStructureCounts);
        if (Object.values(nextStructureCounts).every((count) => Number.isFinite(count) && count >= 0)) {
          try {
            localStorage.setItem(RESOURCE_COUNTS_CACHE_KEY, JSON.stringify(nextStructureCounts));
          } catch (cacheError) {
            console.info('[CACHE] Could not persist admin resource counts:', cacheError?.message || cacheError);
          }
        }

        // Prefer the complete hierarchy returned by the server, including
        // empty semesters/units that cannot be inferred from document records.
        const courseMap = new Map((Array.isArray(result.courses) ? result.courses : []).map((item) => [String(item.id), item]));
        const semesterMap = new Map((Array.isArray(result.semesters) ? result.semesters : []).map((item) => [`${item.courseId}/${item.id}`, item]));
        const unitMap = new Map((Array.isArray(result.units) ? result.units : []).map((item) => [`${item.courseId}/${item.semesterId}/${item.id}`, item]));

        allDocs.forEach((item) => {
          const courseId = String(item.courseId || item.course || item.courseName || '');
          const semesterId = String(item.semesterId || item.semester || item.semesterName || '');
          const unitId = String(item.unitId || item.unit || item.unitName || '');
          if (courseId && !courseMap.has(courseId)) {
            courseMap.set(courseId, { id: courseId, name: item.courseName || item.course || courseId });
          }
          if (courseId && semesterId && !semesterMap.has(`${courseId}/${semesterId}`)) {
            semesterMap.set(`${courseId}/${semesterId}`, { id: semesterId, name: item.semesterName || item.semester || semesterId, courseId });
          }
          if (courseId && semesterId && unitId && !unitMap.has(`${courseId}/${semesterId}/${unitId}`)) {
            unitMap.set(`${courseId}/${semesterId}/${unitId}`, { id: unitId, name: item.unitName || item.unit || unitId, courseId, semesterId });
          }
        });

        setCourses(Array.from(courseMap.values()));
        setSemesters(Array.from(semesterMap.values()));
        setUnits(Array.from(unitMap.values()));
      } catch (error) {
        if (mounted) {
          console.warn('[REALTIME] Admin resource index unavailable:', error?.message || error);
          // Keep the last successful snapshot on screen. Empty arrays here
          // incorrectly reported 0 courses/semesters/units during quota outages.
        }
      }
    };

    loadAdminResources();
    // The server caches this catalogue for six hours; avoid frequent polling
    // while the admin dashboard is hidden or the browser tab is backgrounded.
    resourceRefreshTimer = window.setInterval(() => {
      if (document.visibilityState === 'visible') loadAdminResources();
    }, 30 * 60 * 1000);

    setLoading(false);

    return () => {
      mounted = false;
      window.clearInterval(resourceRefreshTimer);
    };
  }, [isAdmin]);

  // User and payment collections are expensive, full-collection realtime
  // listeners. Keep them attached only while their management screens (or
  // overview counters) are actually visible.
  useEffect(() => {
    if (!isAdmin || !db) return undefined;
    const needsUsers = activeTab === 'overview' || activeTab === 'users';
    const needsPayments = activeTab === 'overview' || activeTab === 'payments';
    let unsubscribeUsers = () => {};
    let unsubscribePayments = () => {};

    if (needsUsers) {
      unsubscribeUsers = onSnapshot(
        collection(db, 'users'),
        (snapshot) => {
          setUsers(snapshot.docs.map((item) => ({ id: item.id, ...item.data() })));
        },
        (error) => console.error('[REALTIME] Admin users:', error)
      );
    }

    if (needsPayments) {
      unsubscribePayments = onSnapshot(
        collection(db, 'payments'),
        (snapshot) => {
          setPayments(snapshot.docs.map((item) => ({
            id: item.id,
            ...item.data(),
            createdAtDate: item.data().createdAt?.toDate?.() || null
          })));
        },
        (error) => console.error('[REALTIME] Admin payments:', error)
      );
    }

    return () => {
      unsubscribeUsers();
      unsubscribePayments();
    };
  }, [isAdmin, activeTab]);

  useEffect(() => {
    if (!isAdmin) return;
    const countdowns = {};
    users.forEach((item) => {
      const countdown = getSubscriptionCountdown(item);
      if (countdown) countdowns[item.id] = countdown;
    });
    setSubscriptionCountdowns(countdowns);
  }, [isAdmin, users]);

  const loadStorageFiles = async () => {
    setLoadingStorage(true);
    setStorageMessage('');
    try {
      const result = await listStorageFiles(storageFolder);
      if (result.success) {
        setStorageFiles(result.files || []);
      } else {
        setStorageMessage(result.error || 'Failed to load storage files');
      }
    } catch (error) {
      setStorageMessage('Error loading storage files');
    }
    setLoadingStorage(false);
  };

  const verifyBackblazeAccount = async () => {
    if (!currentUser || !isAdmin) {
      setBackblazeError('An authenticated administrator session is required.');
      return;
    }
    setBackblazeVerifying(true);
    setBackblazeResult(null);
    setBackblazeError('');
    try {
      const token = await currentUser.getIdToken();
      const response = await fetch('/api/admin/storage/backblaze/verify', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || result.success !== true || result.verified !== true) {
        throw new Error(result.reason || result.error || ('Verification failed with HTTP ' + response.status));
      }
      setBackblazeResult(result);
      await recordAdminAuditEvent('storage.backblaze.verified', 'storage_account', result.accountId || 'b2-primary-account', {
        provider: result.provider || 'backblaze-b2',
        status: result.status || 'active'
      });
    } catch (error) {
      setBackblazeError(error?.message || 'Backblaze verification failed.');
    } finally {
      setBackblazeVerifying(false);
    }
  };

  const handleDeleteStorageFile = async (filePath) => {
    if (!window.confirm('Are you sure you want to delete this file?')) return;
    try {
      const result = await deleteStorageFile(filePath);
      if (result.success) {
        setStorageMessage('File deleted successfully');
        loadStorageFiles();
      } else {
        setStorageMessage(result.error || 'Failed to delete file');
      }
    } catch (error) {
      setStorageMessage('Error deleting file');
    }
  };

  const handleCreateFolder = async (e) => {
    e.preventDefault();
    if (!newFolderName.trim()) return;
    setCreatingFolder(true);
    setStorageMessage('');
    try {
      const result = await createStorageFolder(newFolderName.trim());
      if (result.success) {
        setStorageMessage('Folder created successfully');
        setNewFolderName('');
        loadStorageFiles();
      } else {
        setStorageMessage(result.error || 'Failed to create folder');
      }
    } catch (error) {
      setStorageMessage('Error creating folder');
    }
    setCreatingFolder(false);
  };

  const loadConfig = useCallback(async () => {
    try {
      const token = await user.getIdToken();
      const response = await fetch('/api/config/paystack', {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      if (response.ok) {
        const data = await response.json();
        setPaystackPublicKey(data.publicKey || '');
      }
    } catch (error) {
      console.error('Error loading config:', error);
    }
  }, [user]);

  useEffect(() => {
    if (activeTab === 'settings' && isAdmin) void loadConfig();
  }, [activeTab, isAdmin, loadConfig]);

  useEffect(() => {
    if (activeTab !== 'audit' || !isAdmin || !currentUser) return undefined;
    let cancelled = false;
    const loadAuditLogs = async () => {
      setAuditLoading(true);
      setAuditError('');
      try {
        const token = await currentUser.getIdToken();
        const response = await fetch('/api/admin/audit-logs?limit=100', {
          headers: { Authorization: `Bearer ${token}` }
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok || !result.success) throw new Error(result.error || 'Unable to load audit history');
        if (!cancelled) setAuditLogs(Array.isArray(result.data) ? result.data : []);
      } catch (error) {
        if (!cancelled) setAuditError(error?.message || 'Unable to load audit history');
      } finally {
        if (!cancelled) setAuditLoading(false);
      }
    };
    void loadAuditLogs();
    return () => { cancelled = true; };
  }, [activeTab, isAdmin, currentUser, auditRefreshKey]);

  const saveConfig = async (e) => {
    e.preventDefault();
    setSavingConfig(true);
    setConfigMessage('');
    try {
      const token = await user.getIdToken();
      const response = await fetch('/api/config/paystack', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({
          publicKey: paystackPublicKey,
          secretKey: paystackSecretKey
        })
      });
      const data = await response.json();
      if (response.ok) {
        setConfigMessage('Paystack configuration saved successfully');
        setPaystackSecretKey('');
      } else {
        setConfigMessage(data.error || 'Failed to save configuration');
      }
    } catch (error) {
      setConfigMessage('Error saving configuration');
    }
    setSavingConfig(false);
  };

  const handleAddCourse = async (e) => {
    e.preventDefault();
    if (!newCourseName.trim()) return;
    setAddingCourse(true);
    try {
      const createdCourse = await addDoc(collection(db, 'RESOURCES_STUDYPEDIA'), {
        name: newCourseName.trim(),
        createdAt: serverTimestamp()
      });
      await recordAdminAuditEvent('course.created', 'course', createdCourse.id, { name: newCourseName.trim() });
      setNewCourseName('');
      setShowCourseForm(false);
      // Realtime listeners update courses immediately after the write.
    } catch (error) {
      console.error('Error adding course:', error);
      alert('Failed to add course: ' + error.message);
    } finally {
      setAddingCourse(false);
    }
  };

  const handleAddSemester = async (e) => {
    e.preventDefault();
    if (!newSemesterName.trim() || !newDoc.courseId) return;
    setAddingSemester(true);
    try {
      const createdSemester = await addDoc(collection(db, `RESOURCES_STUDYPEDIA/${newDoc.courseId}/semesters`), {
        name: newSemesterName.trim(),
        createdAt: serverTimestamp()
      });
      await recordAdminAuditEvent('semester.created', 'semester', createdSemester.id, { courseId: newDoc.courseId, name: newSemesterName.trim() });
      setNewSemesterName('');
      setShowSemesterForm(false);
      // Realtime listeners update semesters immediately after the write.
    } catch (error) {
      console.error('Error adding semester:', error);
      alert('Failed to add semester: ' + error.message);
    } finally {
      setAddingSemester(false);
    }
  };

  const handleAddUnit = async (e) => {
    e.preventDefault();
    if (!newUnitName.trim() || !newDoc.courseId || !newDoc.semesterId) return;
    setAddingUnit(true);
    try {
      const createdUnit = await addDoc(collection(db, `RESOURCES_STUDYPEDIA/${newDoc.courseId}/semesters/${newDoc.semesterId}/courseunits`), {
        name: newUnitName.trim(),
        createdAt: serverTimestamp()
      });
      await recordAdminAuditEvent('unit.created', 'unit', createdUnit.id, { courseId: newDoc.courseId, semesterId: newDoc.semesterId, name: newUnitName.trim() });
      setNewUnitName('');
      setShowUnitForm(false);
      // Realtime listeners update units immediately after the write.
    } catch (error) {
      console.error('Error adding unit:', error);
      alert('Failed to add unit: ' + error.message);
    } finally {
      setAddingUnit(false);
    }
  };

  const handleUpdateCourse = async (e) => {
    e.preventDefault();
    if (!editingCourse || !editCourseName.trim()) return;
    setUpdatingCourse(true);
    try {
      await updateDoc(docRef(db, `RESOURCES_STUDYPEDIA/${editingCourse.id}`), {
        name: editCourseName.trim()
      });
      await recordAdminAuditEvent('course.updated', 'course', editingCourse.id, { name: editCourseName.trim() });
      setCourses((items) => items.map((item) => item.id === editingCourse.id ? { ...item, name: editCourseName.trim() } : item));
      setEditingCourse(null);
      setEditCourseName('');
      alert('Course updated successfully!');
    } catch (error) {
      console.error('Error updating course:', error);
      alert('Failed to update course: ' + error.message);
    } finally {
      setUpdatingCourse(false);
    }
  };

  // Delete the complete course hierarchy server-side. Firestore's recursiveDelete
  // removes every nested document and subcollection, including unknown descendants.
  const handleDeleteCourse = async (courseId) => {
    const course = courses.find((item) => item.id === courseId);
    const courseName = course?.name || courseId;
    if (!window.confirm('Permanently delete "' + courseName + '" and ALL documents and nested subcollections beneath it from Firestore? This cannot be undone.')) return;
    if (!currentUser) {
      alert('You must be signed in as an administrator to delete a course.');
      return;
    }
    try {
      const token = await currentUser.getIdToken();
      const response = await fetch('/api/admin/delete-course', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ courseId })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.success) {
        throw new Error(data.error || ('Request failed with status ' + response.status));
      }
      setCourses((items) => items.filter((item) => item.id !== courseId));
      setSemesters((items) => items.filter((item) => item.courseId !== courseId));
      setUnits((items) => items.filter((item) => item.courseId !== courseId));
      setDocuments((items) => items.filter((item) => item.courseId !== courseId));
      if (newDoc.courseId === courseId) setNewDoc((item) => ({ ...item, courseId: '', semesterId: '', unitId: '' }));
      alert('Course "' + courseName + '" and all nested Firestore content were deleted successfully.');
    } catch (error) {
      console.error('Error deleting course hierarchy:', error);
      alert('Course deletion failed: ' + error.message);
    }
  };

  const handleUpdateSemester = async (e) => {
    e.preventDefault();
    if (!editingSemester || !editSemesterName.trim() || !newDoc.courseId) return;
    setUpdatingSemester(true);
    try {
      await updateDoc(docRef(db, `RESOURCES_STUDYPEDIA/${newDoc.courseId}/semesters/${editingSemester.id}`), {
        name: editSemesterName.trim()
      });
      setSemesters((items) => items.map((item) => item.id === editingSemester.id && item.courseId === newDoc.courseId ? { ...item, name: editSemesterName.trim() } : item));
      setEditingSemester(null);
      setEditSemesterName('');
      alert('Semester updated successfully!');
    } catch (error) {
      console.error('Error updating semester:', error);
      alert('Failed to update semester: ' + error.message);
    } finally {
      setUpdatingSemester(false);
    }
  };

  const handleDeleteSemester = async (courseId, semesterId) => {
    if (!window.confirm('Are you sure you want to delete this semester? This will also delete all units and documents under it.')) return;
    try {
      const semesterPath = `RESOURCES_STUDYPEDIA/${courseId}/semesters/${semesterId}`;
      const unitDocs = await getDocs(collection(db, `${semesterPath}/courseunits`));
      for (const unit of unitDocs.docs) {
        await deleteCollectionInBatches(`${semesterPath}/courseunits/${unit.id}/documents`);
        await deleteDoc(unit.ref);
      }
      await deleteDoc(docRef(db, semesterPath));
      setSemesters((items) => items.filter((item) => !(item.id === semesterId && item.courseId === courseId)));
      setUnits((items) => items.filter((item) => !(item.semesterId === semesterId && item.courseId === courseId)));
      setDocuments((items) => items.filter((item) => !(item.semesterId === semesterId && item.courseId === courseId)));
      alert('Semester and its nested units/documents deleted successfully!');
    } catch (error) {
      console.error('Error deleting semester:', error);
      alert('Failed to delete semester: ' + error.message);
    }
  };

  const handleUpdateUnit = async (e) => {
    e.preventDefault();
    if (!editingUnit || !editUnitName.trim() || !newDoc.courseId || !newDoc.semesterId) return;
    setUpdatingUnit(true);
    try {
      await updateDoc(docRef(db, `RESOURCES_STUDYPEDIA/${newDoc.courseId}/semesters/${newDoc.semesterId}/courseunits/${editingUnit.id}`), {
        name: editUnitName.trim()
      });
      setUnits((items) => items.map((item) => item.id === editingUnit.id && item.courseId === newDoc.courseId && item.semesterId === newDoc.semesterId ? { ...item, name: editUnitName.trim() } : item));
      setEditingUnit(null);
      setEditUnitName('');
      alert('Unit updated successfully!');
    } catch (error) {
      console.error('Error updating unit:', error);
      alert('Failed to update unit: ' + error.message);
    } finally {
      setUpdatingUnit(false);
    }
  };

  const handleDeleteUnit = async (courseId, semesterId, unitId) => {
    if (!window.confirm('Are you sure you want to delete this unit? This will also delete all documents under it.')) return;
    try {
      const unitPath = `RESOURCES_STUDYPEDIA/${courseId}/semesters/${semesterId}/courseunits/${unitId}`;
      await deleteCollectionInBatches(`${unitPath}/documents`);
      await deleteDoc(docRef(db, unitPath));
      setUnits((items) => items.filter((item) => item.id !== unitId));
      setDocuments((items) => items.filter((item) => item.unitId !== unitId || item.semesterId !== semesterId || item.courseId !== courseId));
      alert('Course unit and its documents deleted successfully!');
    } catch (error) {
      console.error('Error deleting unit:', error);
      alert('Failed to delete unit: ' + error.message);
    }
  };

  const handleUpdateDocument = async (e) => {
    e.preventDefault();
    if (!editingDocument) return;
    setUpdatingDocument(true);
    try {
      const docPath = editingDocument.fullPath || `RESOURCES_STUDYPEDIA/${editDocForm.courseId}/semesters/${editDocForm.semesterId}/courseunits/${editDocForm.unitId}/documents/${editingDocument.id}`;
      const targetRef = docRef(db, docPath);
      let replacement = null;
      const previousStorageKey = editingDocument.storageObjectKey || (String(editingDocument.fileUrl || editingDocument.filePath || '').startsWith('medidocs-storage://') ? String(editingDocument.fileUrl || editingDocument.filePath).slice('medidocs-storage://'.length) : '');
      if (replacementFile) {
        if (replacementFile.size > 50000000) throw new Error('Maximum document upload size is 50 MB.');
        const safeName = replacementFile.name.replace(/[^a-zA-Z0-9._-]+/g, '_').slice(-160) || 'document';
        // Reuse the existing ledger key for replacements. This updates one object in place,
        // avoids a second ready object for the same Firestore document path, and preserves bucket accounting.
        const newKey = previousStorageKey || `documents/${editDocForm.courseId}/${editDocForm.semesterId}/${editDocForm.unitId}/${Date.now()}_${safeName}`;
        setReplacementProgress({ percent: 0, phase: 'Uploading replacement document', fileName: replacementFile.name });
        replacement = await uploadManagedDocument(replacementFile, newKey, docPath, (progress) => setReplacementProgress({ percent: Math.min(95, Math.max(0, Number(progress.percent) || 0)), phase: progress.phase === 'finalizing' ? 'Regulator confirming provider storage and D1 readiness' : 'Uploading replacement', fileName: replacementFile.name }));
        if (!replacement.success) throw new Error(replacement.error || 'Replacement upload failed.');
      }
      const currentFileReference = editingDocument.fileUrl || editingDocument.filePath || editingDocument.url || '';
      const replacementUrl = replacement ? `medidocs-storage://${replacement.key}` : currentFileReference;
      await updateDoc(targetRef, {
        title: editDocForm.title.trim(),
        fileUrl: replacementUrl,
        filePath: replacementUrl,
        ...(replacement ? { documentPath: docPath, fileName: replacementFile.name, mimeType: replacementFile.type || 'application/octet-stream', contentType: replacementFile.type || 'application/octet-stream', requiresAuthenticatedContent: true, storageProvider: replacement.provider, storageBucketId: replacement.bucketId, storageObjectId: replacement.objectId, storageObjectKey: replacement.key, storageUploadState: 'ready' } : {}),
        description: editDocForm.description || '',
        time: editDocForm.time,
        status: editDocForm.status
      });
      if (replacement) {
        setReplacementProgress({ percent: 98, phase: 'New document is active; retiring previous storage object', fileName: replacementFile.name });
        if (previousStorageKey && previousStorageKey !== replacement.key) {
          const deletion = await deleteManagedDocumentObject(previousStorageKey, docPath);
          if (!deletion.success) console.error('[AdminDashboard] Replacement is active, but old object cleanup needs reconciliation:', deletion.error);
        }
        setReplacementProgress({ percent: 100, phase: 'Replacement complete · new object active and old object cleanup attempted', fileName: replacementFile.name, complete: true });
      }
      await recordAdminAuditEvent(replacement ? 'document.replaced' : 'document.updated', 'document', docPath, { title: editDocForm.title.trim(), status: editDocForm.status, ...(replacement ? { previousStorageKey: previousStorageKey || null, storageProvider: replacement.provider, storageBucketId: replacement.bucketId, storageObjectKey: replacement.key } : {}) });
      setDocuments((items) => items.map((item) => item.id === editingDocument.id && item.fullPath === docPath ? {
        ...item,
        title: editDocForm.title.trim(),
        fileUrl: replacement ? `medidocs-storage://${replacement.key}` : currentFileReference,
        filePath: replacement ? `medidocs-storage://${replacement.key}` : currentFileReference,
        ...(replacement ? { fileUrl: `medidocs-storage://${replacement.key}`, storageProvider: replacement.provider, storageBucketId: replacement.bucketId, storageObjectId: replacement.objectId, storageObjectKey: replacement.key, storageUploadState: 'ready', fileName: replacementFile.name, mimeType: replacementFile.type || 'application/octet-stream', contentType: replacementFile.type || 'application/octet-stream', requiresAuthenticatedContent: true } : {}),
        thumbnailUrl: item.thumbnailUrl || '',
        description: editDocForm.description || '',
        time: editDocForm.time,
        status: editDocForm.status
      } : item));
      setEditingDocument(null);
      setSelectedDocumentId('');
      setReplacementFile(null);
      window.setTimeout(() => setReplacementProgress(null), 5000);
      setEditDocForm({
        title: '',
        filePath: '',
        thumbnailUrl: '',
        description: '',
        time: 'normal',
        status: 'free',
        courseId: '',
        semesterId: '',
        unitId: ''
      });
      // The active documents listener updates the dashboard immediately after the write.
      alert('Document updated successfully!');
    } catch (error) {
      console.error('Error updating document:', error);
      alert('Failed to update document: ' + error.message + (replacementProgress ? ' If the new object was already uploaded, check storage reconciliation before retrying.' : ''));
    } finally {
      setUpdatingDocument(false);
    }
  };

  const backfillRecentTextbookThumbnails = async () => {
    if (!currentUser) {
      setThumbnailBackfillMessage('Sign in with an administrator account before generating thumbnails.');
      return;
    }
    const targets = [
      { title: 'ANATOMY AND PHYSIOLOGY.LR', fileName: 'AnatomyAndPhysiology-LR.pdf', documentPath: 'RESOURCES_STUDYPEDIA/CERTIFICATE PHARMACY/semesters/CPHA1:2/courseunits/unit1/documents/Case_Studies', objectId: 'Case_Studies' },
      { title: 'ESSENTIALS OF ANATOMY AND PHYSIOLOGY', fileName: 'Essentials_of_Anatomy_and_Physiology.pdf', documentPath: 'RESOURCES_STUDYPEDIA/CERTIFICATE PHARMACY/semesters/CPHA1:2/courseunits/unit1/documents/Past_Paper_2023', objectId: 'Past_Paper_2023' },
      { title: 'PRINCIPLES OF ANATOMY AND PHYSIOLOGY', fileName: 'Principles_of_anatomy_physiology.pdf', documentPath: 'RESOURCES_STUDYPEDIA/CERTIFICATE PHARMACY/semesters/CPHA1:2/courseunits/unit1/documents/Diagrams_and_Charts', objectId: 'Diagrams_and_Charts' }
    ];
    const sourceBucketId = 'r2-primary-bucket';
    setThumbnailBackfillLoading(true);
    setThumbnailBackfillPercent(0);
    setThumbnailBackfillMessage('Preparing first-page thumbnails for 3 textbooks…');
    try {
      const token = await currentUser.getIdToken();
      for (let index = 0; index < targets.length; index += 1) {
        const target = targets[index];
        const reportProgress = (stagePercent, stage) => {
          const overallPercent = Math.min(100, Math.round(((index + stagePercent / 100) / targets.length) * 100));
          setThumbnailBackfillPercent(overallPercent);
          setThumbnailBackfillMessage(target.title + ' — ' + stage + ' (' + overallPercent + '% overall)');
        };
        reportProgress(5, 'Retrieving PDF');
        const params = new URLSearchParams({ documentPath: target.documentPath });
        const response = await fetch('/api/document/content?' + params.toString(), {
          headers: { Authorization: 'Bearer ' + token, Accept: 'application/pdf' }
        });
        if (!response.ok) {
          const errorPayload = await response.json().catch(() => ({}));
          throw new Error(target.title + ': PDF retrieval failed (HTTP ' + response.status + '): ' + (errorPayload.error || 'unknown error'));
        }
        const pdfBlob = await response.blob();
        reportProgress(20, 'PDF retrieved; rendering first page');
        if (!pdfBlob.size || pdfBlob.size > 50000000) throw new Error(target.title + ': retrieved PDF is empty or exceeds 50 MB.');
        const pdfFile = new File([pdfBlob], target.fileName, { type: 'application/pdf' });
        const generated = await generateThumbnail(pdfFile, { title: target.title, courseId: 'CERTIFICATE PHARMACY' });
        if (!generated.success || !generated.file) throw new Error(target.title + ': ' + (generated.error || 'first-page rendering failed.'));
        reportProgress(65, 'First page rendered; uploading thumbnail');
        const thumbnailKey = 'thumbnails/CERTIFICATE PHARMACY/CPHA1:2/unit1/' + target.objectId + '_page-1.jpg';
        const uploaded = await uploadManagedThumbnail(generated.file, thumbnailKey, target.documentPath, sourceBucketId);
        if (!uploaded.success || !uploaded.publicUrl) throw new Error(target.title + ': thumbnail storage failed: ' + (uploaded.error || 'public CDN URL missing.'));
        reportProgress(90, 'Thumbnail uploaded; saving document metadata');
        const thumbnailMetadata = {
          thumbnailUrl: uploaded.publicUrl,
          thumbnailStorageProvider: uploaded.provider,
          thumbnailStorageBucketId: uploaded.bucketId,
          thumbnailStorageObjectId: uploaded.objectId,
          thumbnailStorageObjectKey: uploaded.key,
          thumbnailStorageVisibility: 'public'
        };
        const catalogueResponse = await fetch('/api/admin/resources/thumbnail-metadata', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
          body: JSON.stringify({ documentPath: target.documentPath, ...thumbnailMetadata })
        });
        const catalogueResult = await catalogueResponse.json().catch(() => ({}));
        if (!catalogueResponse.ok || !catalogueResult.success) {
          throw new Error(target.title + ': thumbnail is in Cloudflare storage, but Cloudflare D1 catalogue sync failed: ' + (catalogueResult.error || 'HTTP ' + catalogueResponse.status));
        }
        reportProgress(100, 'Thumbnail saved and published to document cards (' + (index + 1) + '/3)');
      }
      setThumbnailBackfillPercent(100);
      setThumbnailBackfillMessage('Completed: generated and saved first-page thumbnails for all 3 textbooks (100%).');
    } catch (error) {
      setThumbnailBackfillMessage((error && error.message) || 'Thumbnail backfill failed.');
    } finally {
      setThumbnailBackfillLoading(false);
    }
  };

  const handleDocumentFileChange = async (e) => {
    const file = e.target.files?.[0] || null;
    if (!file) {
      setNewDoc((current) => ({ ...current, documentFile: null, thumbnailUrl: '', thumbnailFile: null, title: '' }));
      setThumbnailPreview('');
      setThumbnailGenerating(false);
      setUploadProgress(null);
      return;
    }
    if (file.size > 50000000) {
      e.target.value = '';
      setNewDoc((current) => ({ ...current, documentFile: null, thumbnailUrl: '', thumbnailFile: null, title: '' }));
      setThumbnailPreview('');
      setThumbnailGenerating(false);
      setUploadProgress({ percent: 0, failed: true, phase: 'File exceeds the 50 MB maximum. Choose a smaller file.' });
      return;
    }

    setNewDoc((current) => ({ ...current, documentFile: file, title: current.title.trim() ? current.title : file.name, thumbnailUrl: '', thumbnailFile: null }));
    setThumbnailPreview('');
    setThumbnailGenerating(true);
    setUploadProgress({ percent: 0, phase: 'Rendering the PDF first page', fileName: file.name });
    try {
      const generated = await generateThumbnail(file, { title: file.name, courseId: newDoc.courseId });
      if (!generated.success || !generated.file) throw new Error(generated.error || 'Thumbnail generation failed.');
      setNewDoc((current) => current.documentFile === file ? { ...current, thumbnailFile: generated.file, thumbnailUrl: '' } : current);
      setThumbnailPreview(generated.url || '');
      setUploadProgress({ percent: 0, phase: 'First-page preview ready · it will be stored beside the PDF during upload', fileName: file.name });
    } catch (error) {
      console.error('[AdminDashboard] PDF first-page thumbnail generation failed:', error);
      setUploadProgress({ percent: 0, failed: true, phase: 'Thumbnail generation failed: ' + error.message, fileName: file.name });
    } finally {
      setThumbnailGenerating(false);
    }
  };

  const addDocument = async (e) => {
    e.preventDefault();

    if (!newDoc.title.trim() || !newDoc.courseId || !newDoc.semesterId || !newDoc.unitId) {
      alert('Please provide a title and select Course, Semester, and Unit');
      return;
    }
    if (!newDoc.documentFile) {
      alert('Choose the document file to upload. Its storage path and URLs are generated automatically.');
      return;
    }
    if (newDoc.documentFile && !newDoc.thumbnailFile) {
      alert('Wait for the PDF first-page thumbnail to finish generating before saving this document.');
      return;
    }

    setAddingDoc(true);
    try {
      const selectedSemester = semesters.find((item) => item.courseId === newDoc.courseId && item.id === newDoc.semesterId);
      if (!selectedSemester) throw new Error('The selected semester does not belong to the selected course. Please select it again.');
      const documentsRef = collection(db, `RESOURCES_STUDYPEDIA/${newDoc.courseId}/semesters/${newDoc.semesterId}/courseunits/${newDoc.unitId}/documents`);
      const createdDocumentRef = docRef(documentsRef);
      const documentPath = createdDocumentRef.path;
      let fileUrl = '';
      let managedUpload = null;
      let managedThumbnail = null;

      if (newDoc.documentFile) {
        if (newDoc.documentFile.size > 50000000) {
          throw new Error('Maximum document upload size is 50 MB.');
        }
        const safeFileName = newDoc.documentFile.name.replace(/[^a-zA-Z0-9._-]+/g, '_').slice(-160) || 'document';
        const objectKey = `documents/${newDoc.courseId}/${newDoc.semesterId}/${newDoc.unitId}/${Date.now()}_${safeFileName}`;
        setUploadProgress({ percent: 0, phase: 'Preparing secure upload', fileName: newDoc.documentFile.name });
        managedUpload = await uploadManagedDocument(newDoc.documentFile, objectKey, documentPath, (progress) => {
          setUploadProgress((current) => ({
            ...(current || {}),
            percent: Math.min(95, Math.max(0, Number(progress.percent) || 0)),
            phase: progress.phase === 'finalizing' ? 'Storage regulator is saving the file and confirming its D1 record' : 'Uploading from this device'
          }));
        });
        if (!managedUpload.success) {
          const message = managedUpload.reconciliationRequired
            ? (managedUpload.error + ' The provider outcome is uncertain; do not retry with a different filename until storage reconciliation is checked.')
            : managedUpload.error;
          throw new Error(message || 'Managed storage upload failed.');
        }
        fileUrl = `medidocs-storage://${managedUpload.key}`;

        if (!newDoc.thumbnailFile) throw new Error('The PDF first-page thumbnail is missing.');
        const thumbnailBase = newDoc.documentFile.name.replace(/\.pdf$/i, '').replace(/[^a-zA-Z0-9._-]+/g, '_').slice(-120) || 'document';
        const thumbnailKey = `thumbnails/${newDoc.courseId}/${newDoc.semesterId}/${newDoc.unitId}/${Date.now()}_${thumbnailBase}_page-1.jpg`;
        setUploadProgress({ percent: 95, phase: 'Saving the first-page thumbnail to the same storage bucket', fileName: newDoc.documentFile.name });
        managedThumbnail = await uploadManagedThumbnail(newDoc.thumbnailFile, thumbnailKey, documentPath, managedUpload.bucketId, (progress) => {
          setUploadProgress((current) => ({ ...(current || {}), percent: Math.min(98, Math.max(95, Number(progress.percent) || 95)), phase: 'Uploading PDF thumbnail to the document storage bucket' }));
        });
        if (!managedThumbnail.success || !managedThumbnail.publicUrl) throw new Error(managedThumbnail.error || 'Thumbnail storage upload failed.');
      }

      const thumbnailUrl = managedThumbnail?.publicUrl || '';

      const documentData = {
        title: newDoc.title.trim(),
        fileUrl,
        filePath: fileUrl,
        ...(managedUpload ? {
          documentPath,
          fileName: newDoc.documentFile.name,
          mimeType: newDoc.documentFile.type || 'application/octet-stream',
          contentType: newDoc.documentFile.type || 'application/octet-stream',
          requiresAuthenticatedContent: true
        } : {}),
        thumbnailUrl: thumbnailUrl || '',
        ...(managedThumbnail ? { thumbnailStorageProvider: managedThumbnail.provider, thumbnailStorageBucketId: managedThumbnail.bucketId, thumbnailStorageObjectId: managedThumbnail.objectId, thumbnailStorageObjectKey: managedThumbnail.key, thumbnailStorageVisibility: 'public' } : {}),
        description: newDoc.description.trim(),
        time: newDoc.time,
        status: newDoc.status,
        ...(managedUpload ? {
          storageProvider: managedUpload.provider,
          storageBucketId: managedUpload.bucketId,
          storageObjectId: managedUpload.objectId,
          storageObjectKey: managedUpload.key,
          storageUploadState: 'ready'
        } : {}),
        createdAt: serverTimestamp()
      };

      if (managedUpload) {
        setUploadProgress({ percent: 98, phase: 'Linking the verified storage object to the document catalogue', fileName: newDoc.documentFile.name });
        await setDoc(createdDocumentRef, documentData);
        if (managedThumbnail) {
          const thumbnailMetadata = {
            thumbnailUrl: managedThumbnail.publicUrl,
            thumbnailStorageProvider: managedThumbnail.provider,
            thumbnailStorageBucketId: managedThumbnail.bucketId,
            thumbnailStorageObjectId: managedThumbnail.objectId,
            thumbnailStorageObjectKey: managedThumbnail.key,
            thumbnailStorageVisibility: 'public'
          };
          const catalogueResponse = await fetch('/api/admin/resources/thumbnail-metadata', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + await currentUser.getIdToken() },
            body: JSON.stringify({ documentPath, ...thumbnailMetadata })
          });
          const catalogueResult = await catalogueResponse.json().catch(() => ({}));
          if (!catalogueResponse.ok || !catalogueResult.success) throw new Error('PDF is saved, but Cloudflare D1 thumbnail metadata sync failed: ' + (catalogueResult.error || 'HTTP ' + catalogueResponse.status));
        }
        setUploadProgress({ percent: 100, phase: 'PDF and first-page thumbnail stored in the same bucket · Cloudflare catalogue linked', fileName: newDoc.documentFile.name, complete: true });
      } else {
        await addDoc(documentsRef, documentData);
      }
      await recordAdminAuditEvent('document.created', 'document', createdDocumentRef.id, {
        courseId: newDoc.courseId,
        semesterId: newDoc.semesterId,
        unitId: newDoc.unitId,
        title: documentData.title,
        status: documentData.status,
        storageProvider: managedUpload?.provider || 'external-url',
        storageBucketId: managedUpload?.bucketId || ''
      });

      const destination = managedUpload
        ? `Uploaded and registered in ${managedUpload.provider === 'cloudflare-r2' ? 'Cloudflare R2 (medidocs-files)' : 'Backblaze B2 (medidocs-archive)'}.`
        : 'External document link saved.';
      alert(`Document added successfully. ${destination}`);
      setNewDoc({
        title: '',
        filePath: '',
        fileUrl: '',
        documentFile: null,
        thumbnailUrl: '',
        thumbnailFile: null,
        description: '',
        time: 'normal',
        status: 'free',
        courseId: '',
        semesterId: '',
        unitId: ''
      });
      setSelectedDocumentId('');
      setThumbnailPreview('');
      if (fileInputRef.current) fileInputRef.current.value = '';
      window.setTimeout(() => setUploadProgress(null), 5000);
      handleTabChange('documents');
      loadData();
    } catch (error) {
      if (newDoc.documentFile) setUploadProgress((current) => current ? { ...current, phase: 'Upload failed · ' + error.message, failed: true } : null);
      console.error('Error adding document:', error);
      alert('Failed to add document: ' + error.message);
    } finally {
      setAddingDoc(false);
    }
  };

  const markAsLatest = async (document) => {
    try {
      const docRefUpdate = docRef(db, document.fullPath);
      await updateDoc(docRefUpdate, { time: 'latest' });
      await recordAdminAuditEvent('document.updated', 'document', document.fullPath, { time: 'latest' });
      setDocuments((items) => items.map((item) => item.fullPath === document.fullPath ? { ...item, time: 'latest' } : item));
      alert('Document marked as latest!');
      loadData();
    } catch (error) {
      console.error('Error updating document:', error);
      alert('Failed to update document');
    }
  };

  const removeLatest = async (document) => {
    try {
      const docRefUpdate = docRef(db, document.fullPath);
      await updateDoc(docRefUpdate, { time: 'normal' });
      await recordAdminAuditEvent('document.updated', 'document', document.fullPath, { time: 'normal' });
      setDocuments((items) => items.map((item) => item.fullPath === document.fullPath ? { ...item, time: 'normal' } : item));
      alert('Latest status removed!');
      loadData();
    } catch (error) {
      console.error('Error updating document:', error);
      alert('Failed to update document');
    }
  };

  const deleteDocument = async (document) => {
    if (!window.confirm('Are you sure you want to delete this document?')) return;

    try {
      const docRefDelete = docRef(db, document.fullPath);
      await deleteDoc(docRefDelete);
      await recordAdminAuditEvent('document.deleted', 'document', document.fullPath, { title: document.title || '' });
      setDocuments((items) => items.filter((item) => item.fullPath !== document.fullPath));
      alert('Document deleted!');
      loadData();
    } catch (error) {
      console.error('Error deleting document:', error);
      alert('Failed to delete document');
    }
  };

  const handleApproveSubscription = async (userId, plan = 'monthly') => {
    if (!userId) return;
    try {
      const expiryDate = new Date();
      expiryDate.setDate(expiryDate.getDate() + (SUBSCRIPTION_PLANS[plan]?.duration || 30));

      const result = await approveUserSubscription(userId, plan, expiryDate);
      if (result.success) {
        alert('Subscription approved successfully!');
        loadData();
      } else {
        alert('Failed to approve subscription: ' + result.error);
      }
    } catch (error) {
      console.error('Error approving subscription:', error);
      alert('Failed to approve subscription: ' + error.message);
    }
  };

  const handleDeclinePayment = async (paymentId) => {
    if (!paymentId) return;
    try {
      const result = await declinePayment(paymentId);
      if (result.success) {
        alert('Payment declined');
        loadData();
      } else {
        alert('Failed to decline payment: ' + result.error);
      }
    } catch (error) {
      console.error('Error declining payment:', error);
      alert('Failed to decline payment: ' + error.message);
    }
  };

  const handleApprovePayment = async (paymentId, userId, plan = 'monthly') => {
    if (!paymentId || !userId) return;
    setPaymentActionLoading(prev => ({ ...prev, [paymentId]: true }));
    try {
      const payment = payments.find((item) => item.id === paymentId);
      if (!payment) throw new Error('Payment record not found. Refresh the dashboard and try again.');
      const activation = await approvePaymentAndActivateUser(
        paymentId,
        userId,
        plan,
        currentUser?.email || user?.email || ''
      );
      if (!activation?.success) throw new Error(activation?.error || 'Could not approve this payment.');
      alert('Payment approved and subscription activated!');
      loadData();
    } catch (error) {
      console.error('Error approving payment:', error);
      alert('Payment approval blocked: ' + error.message);
    } finally {
      setPaymentActionLoading(prev => ({ ...prev, [paymentId]: false }));
    }
  };

  const handleLockExpiredSubscriptions = async () => {
    try {
      const result = await lockExpiredSubscriptions();
      if (result.success) {
        alert(`Locked ${result.lockedCount} expired subscriptions`);
        loadData();
      } else {
        alert('Failed to lock expired subscriptions: ' + result.error);
      }
    } catch (error) {
      console.error('Error locking expired subscriptions:', error);
      alert('Failed to lock expired subscriptions: ' + error.message);
    }
  };

  const handleRegisterUser = async (e) => {
    e.preventDefault();
    const form = e.target;
    const email = form.regEmail.value;
    const password = form.regPassword.value;
    const name = form.regName.value;
    const phone = form.regPhone.value;

    if (!email || !password || !name) {
      alert('Please fill in all required fields');
      return;
    }

    try {
      const result = await createUser(email, password, name, phone);
      if (result.success) {
        alert('User registered successfully!');
        form.reset();
        loadData();
      } else {
        alert('Failed to register user: ' + result.error);
      }
    } catch (error) {
      alert('Failed to register user: ' + error.message);
    }
  };

  const handleBanUser = async (userId, currentBanned) => {
    if (!userId) return;
    try {
      const result = await banUser(userId, currentBanned);
      if (result.success) {
        alert(`User ${currentBanned ? 'unbanned' : 'banned'} successfully!`);
        loadData();
      } else {
        alert('Failed to update user: ' + result.error);
      }
    } catch (error) {
      console.error('Error toggling ban:', error);
      alert('Failed to update user: ' + error.message);
    }
  };

  useEffect(() => {
    const latestDocs = documents.filter((item) => item.time === 'latest').length;
    const premiumDocs = documents.filter((item) => item.status === 'premium').length;
    setStats({
      totalDocuments: documents.length,
      totalUsers: users.length,
      totalPayments: payments.length,
      latestDocuments: latestDocs,
      premiumDocuments: premiumDocs,
      totalCourses: structureCounts.totalCourses ?? courses.length,
      totalSemesters: structureCounts.totalSemesters ?? semesters.length,
      totalUnits: structureCounts.totalUnits ?? units.length
    });
  }, [documents, users, payments, courses, semesters, units, structureCounts]);

  const filteredDocuments = documents.filter(doc =>
    doc.title?.toLowerCase().includes(searchTerm.toLowerCase()) ||
    doc.description?.toLowerCase().includes(searchTerm.toLowerCase()) ||
    doc.courseId?.toLowerCase().includes(searchTerm.toLowerCase())
  );

  const filteredUsers = users.filter(u =>
    u.email?.toLowerCase().includes(searchTerm.toLowerCase()) ||
    u.name?.toLowerCase().includes(searchTerm.toLowerCase()) ||
    u.phone?.includes(searchTerm)
  );

  const filteredPayments = payments.filter(p => {
    const query = searchTerm.trim().toLowerCase();
    const matchesSearch = !query ||
      String(p.reference || '').toLowerCase().includes(query) ||
      String(p.phoneNumber || '').toLowerCase().includes(query) ||
      String(p.email || '').toLowerCase().includes(query) ||
      String(p.userName || '').toLowerCase().includes(query) ||
      String(p.planLabel || p.plan || '').toLowerCase().includes(query);
    const matchesStatus = paymentStatusFilter === 'all' || String(p.status || 'pending').toLowerCase() === paymentStatusFilter;
    return matchesSearch && matchesStatus;
  });
  const paymentSummary = {
    pending: payments.filter(p => ['pending_verification', 'pending_review', 'pending'].includes(String(p.status || 'pending').toLowerCase())).length,
    approved: payments.filter(p => String(p.status || '').toLowerCase() === 'approved').length,
    declined: payments.filter(p => ['declined', 'rejected'].includes(String(p.status || '').toLowerCase())).length,
    approvedAmount: payments.filter(p => String(p.status || '').toLowerCase() === 'approved').reduce((sum, p) => sum + (Number(p.amount) || 0), 0)
  };

  // Cascade the catalogue by Course -> Semester -> Unit -> Document.
  const visibleSemesters = semesters.filter((item) => item.courseId === newDoc.courseId);
  const visibleUnits = units.filter((item) => item.courseId === newDoc.courseId && item.semesterId === newDoc.semesterId);
  const visibleUnitDocuments = documents.filter((item) => String(item.courseId || '') === String(newDoc.courseId) && String(item.semesterId || '') === String(newDoc.semesterId) && String(item.unitId || '') === String(newDoc.unitId)).sort((x, y) => String(x.title || x.id).localeCompare(String(y.title || y.id)));


  if (!isAdmin) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div className="text-center max-w-md mx-auto px-6">
          <div className="w-20 h-20 mx-auto bg-red-100 rounded-full flex items-center justify-center mb-6">
            <svg className="w-10 h-10 text-red-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z"></path>
            </svg>
          </div>
          <h2 className="text-3xl font-bold text-gray-900 mb-3">Access Denied</h2>
          <p className="text-gray-600 mb-8 leading-relaxed">You don't have permission to access this page. Please contact your system administrator if you believe this is an error.</p>
          <button
            onClick={() => onViewChange('home')}
            className="px-8 py-3 bg-emerald-600 text-white rounded-xl font-medium hover:bg-emerald-700 transition-colors shadow-lg hover:shadow-xl"
          >
            Return to Home
          </button>
        </div>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="mobile-admin min-h-screen bg-gray-50 dark:bg-slate-950 text-gray-900 dark:text-slate-100 flex items-center justify-center px-4">
        <div className="text-center w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-gray-100 dark:border-slate-800 shadow-xl px-6 py-8">
          <div
            className="animate-spin rounded-full h-16 w-16 border-4 border-emerald-500 border-t-transparent mx-auto mb-6"
            role="status"
            aria-label="Loading admin data"
          ></div>
          <p className="text-gray-700 dark:text-slate-100 text-lg font-semibold">Loading admin data...</p>
          <p className="text-gray-400 dark:text-slate-400 text-sm mt-2">Please wait while we fetch the latest information</p>
        </div>
      </div>
    );
  }

  const StatCard = ({ icon, label, value, color }) => (
    <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-6 hover:shadow-md transition-shadow">
      <div className="flex items-center justify-between">
        <div>
          <p className="text-sm font-medium text-gray-500 mb-1">{label}</p>
          <p className="text-3xl font-bold text-gray-900">{value}</p>
        </div>
        <div className={`w-12 h-12 rounded-xl flex items-center justify-center ${color}`}>
          {icon}
        </div>
      </div>
    </div>
  );

  return (
    <div className="mobile-admin min-h-screen bg-gray-50 dark:bg-slate-950 text-gray-900 dark:text-slate-100 overflow-x-hidden">
      <div className="bg-white border-b border-gray-200">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div>
              <h1 className="text-3xl font-bold text-gray-900">Admin Dashboard</h1>
              <p className="text-gray-500 mt-1">Manage your MediDocs platform and monitor activity</p>
            </div>
            <button
              onClick={() => loadData(true)}
              disabled={loading}
              className="inline-flex items-center gap-2 px-5 py-2.5 bg-emerald-600 text-white rounded-xl font-medium hover:bg-emerald-700 disabled:opacity-50 transition-colors shadow-sm"
            >
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"></path>
              </svg>
              Refresh Data
            </button>
          </div>
        </div>
      </div>

      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <div className="mb-8">
          <h2 className="text-xl font-semibold text-gray-800 mb-6">Platform Overview</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
            <StatCard
              icon={
                <svg className="w-6 h-6 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"></path>
                </svg>
              }
              label="Total Documents"
              value={stats.totalDocuments}
              color="bg-emerald-500"
            />
            <StatCard
              icon={
                <svg className="w-6 h-6 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 4.354a4 4 0 110 5.292M15 21H3v-1a6 6 0 0112 0v1zm0 0h6v-1a6 6 0 00-9-5.197M13 7a4 4 0 11-8 0 4 4 0 018 0z"></path>
                </svg>
              }
              label="Total Users"
              value={stats.totalUsers}
              color="bg-blue-500"
            />
            <StatCard
              icon={
                <svg className="w-6 h-6 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M3 10h18M7 15h1m4 0h1m-7 4h12a3 3 0 003-3V8a3 3 0 00-3-3H6a3 3 0 00-3 3v8a3 3 0 003 3z"></path>
                </svg>
              }
              label="Total Payments"
              value={stats.totalPayments}
              color="bg-purple-500"
            />
            <StatCard
              icon={
                <svg className="w-6 h-6 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 6.253v13m0-13C10.832 5.477 9.246 5 7.5 5S4.168 5.477 3 6.253v13C4.168 18.477 5.754 18 7.5 18s3.332.477 4.5 1.253m0-13C13.168 5.477 14.754 5 16.5 5c1.747 0 3.332.477 4.5 1.253v13C19.832 18.477 18.247 18 16.5 18c-1.746 0-3.332.477-4.5 1.253"></path>
                </svg>
              }
              label="Premium Documents"
              value={stats.premiumDocuments}
              color="bg-amber-500"
            />
          </div>
        </div>

        <div className="bg-white rounded-2xl shadow-sm border border-gray-200 mb-8">
          <div className="border-b border-gray-200">
            <nav className="flex -mb-px overflow-x-auto" aria-label="Tabs">
              {[
                { id: 'overview', label: 'Overview', icon: '📊' },
                { id: 'documents', label: 'Documents', icon: '📄' },
                 { id: 'add', label: 'Add Content', icon: '➕' },
                 { id: 'users', label: 'Users', icon: '👥' },
                 { id: 'payments', label: 'Payments', icon: '💳' },
                 { id: 'register', label: 'Register', icon: '📝' },
                 { id: 'alerts', label: 'Alerts', icon: '🔔' },
                 { id: 'settings', label: 'Settings', icon: '⚙️' },
                 { id: 'storage', label: 'Storage', icon: '📁' },
                 { id: 'audit', label: 'Audit Log', icon: '🧾' }
              ].map((tab) => (
                <button
                  key={tab.id}
                  onClick={() => handleTabChange(tab.id)}
                  className={`group inline-flex items-center gap-2 px-6 py-4 text-sm font-medium whitespace-nowrap border-b-2 transition-colors ${
                    activeTab === tab.id
                      ? 'border-emerald-500 text-emerald-600'
                      : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300'
                  }`}
                >
                  <span>{tab.icon}</span>
                  {tab.label}
                </button>
              ))}
            </nav>
          </div>

          {activeTab !== 'add' && activeTab !== 'register' && activeTab !== 'audit' && (
            <div className="p-6 border-b border-gray-200 bg-gray-50">
              <div className="max-w-md">
                <label htmlFor="search" className="block text-sm font-medium text-gray-700 mb-2">Search</label>
                <div className="relative">
                  <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                    <svg className="h-5 w-5 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"></path>
                    </svg>
                  </div>
                  <input
                    id="search"
                    type="text"
                    placeholder={`Search ${activeTab}...`}
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    className="block w-full pl-10 pr-4 py-2.5 border border-gray-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:border-transparent"
                  />
                </div>
              </div>
            </div>
          )}

          <div className="p-6">
            {activeTab === 'overview' && (
              <div className="space-y-6">
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                  <div className="bg-gradient-to-br from-emerald-50 to-teal-50 rounded-2xl p-6 border border-emerald-100">
                    <h3 className="text-lg font-semibold text-gray-900 mb-4">Content Structure</h3>
                    <div className="space-y-3">
                      <div className="flex items-center justify-between p-4 bg-white rounded-xl border border-gray-100">
                        <div className="flex items-center gap-3">
                          <div className="w-10 h-10 bg-emerald-100 rounded-lg flex items-center justify-center">
                            <svg className="w-5 h-5 text-emerald-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 6.253v13m0-13C10.832 5.477 9.246 5 7.5 5S4.168 5.477 3 6.253v13C4.168 18.477 5.754 18 7.5 18s3.332.477 4.5 1.253m0-13C13.168 5.477 14.754 5 16.5 5c1.747 0 3.332.477 4.5 1.253v13C19.832 18.477 18.247 18 16.5 18c-1.746 0-3.332.477-4.5 1.253"></path>
                            </svg>
                          </div>
                          <div>
                            <p className="font-medium text-gray-900">Courses</p>
                            <p className="text-sm text-gray-500">Main categories</p>
                          </div>
                        </div>
                        <span className="text-2xl font-bold text-gray-900">{structureCounts.totalCourses ?? (courses.length || "—")}</span>
                      </div>
                      <div className="flex items-center justify-between p-4 bg-white rounded-xl border border-gray-100">
                        <div className="flex items-center gap-3">
                          <div className="w-10 h-10 bg-blue-100 rounded-lg flex items-center justify-center">
                            <svg className="w-5 h-5 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"></path>
                            </svg>
                          </div>
                          <div>
                            <p className="font-medium text-gray-900">Semesters</p>
                            <p className="text-sm text-gray-500">Academic periods</p>
                          </div>
                        </div>
                        <span className="text-2xl font-bold text-gray-900">{structureCounts.totalSemesters ?? (semesters.length || "—")}</span>
                      </div>
                      <div className="flex items-center justify-between p-4 bg-white rounded-xl border border-gray-100">
                        <div className="flex items-center gap-3">
                          <div className="w-10 h-10 bg-purple-100 rounded-lg flex items-center justify-center">
                            <svg className="w-5 h-5 text-purple-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10"></path>
                            </svg>
                          </div>
                          <div>
                            <p className="font-medium text-gray-900">Course Units</p>
                            <p className="text-sm text-gray-500">Subject modules</p>
                          </div>
                        </div>
                        <span className="text-2xl font-bold text-gray-900">{structureCounts.totalUnits ?? (units.length || "—")}</span>
                      </div>
                    </div>
                  </div>

                  <div className="bg-gradient-to-br from-blue-50 to-indigo-50 rounded-2xl p-6 border border-blue-100">
                    <h3 className="text-lg font-semibold text-gray-900 mb-4">Quick Actions</h3>
                    <div className="space-y-3">
                      <button
                        onClick={() => handleTabChange('add')}
                        className="w-full flex items-center gap-3 p-4 bg-white rounded-xl border border-gray-100 hover:border-emerald-300 hover:shadow-sm transition-all text-left"
                      >
                        <div className="w-10 h-10 bg-emerald-100 rounded-lg flex items-center justify-center">
                          <svg className="w-5 h-5 text-emerald-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 4v16m8-8H4"></path>
                          </svg>
                        </div>
                        <div>
                          <p className="font-medium text-gray-900">Add New Content</p>
                          <p className="text-sm text-gray-500">Upload documents or create courses</p>
                        </div>
                      </button>
                      <button
                        onClick={() => handleTabChange('users')}
                        className="w-full flex items-center gap-3 p-4 bg-white rounded-xl border border-gray-100 hover:border-emerald-300 hover:shadow-sm transition-all text-left"
                      >
                        <div className="w-10 h-10 bg-blue-100 rounded-lg flex items-center justify-center">
                          <svg className="w-5 h-5 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M18 9v3m0 0v3m0-3h3m-3 0h-3m-2-5a4 4 0 11-8 0 4 4 0 018 0zM3 20a6 6 0 0112 0v1H3v-1z"></path>
                          </svg>
                        </div>
                        <div>
                          <p className="font-medium text-gray-900">Manage Users</p>
                          <p className="text-sm text-gray-500">View and manage user accounts</p>
                        </div>
                      </button>
                      <button
                        onClick={() => handleTabChange('payments')}
                        className="w-full flex items-center gap-3 p-4 bg-white rounded-xl border border-gray-100 hover:border-emerald-300 hover:shadow-sm transition-all text-left"
                      >
                        <div className="w-10 h-10 bg-purple-100 rounded-lg flex items-center justify-center">
                          <svg className="w-5 h-5 text-purple-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-3 7h3m-3 4h3m-6-4h.01M9 16h.01"></path>
                          </svg>
                        </div>
                        <div>
                          <p className="font-medium text-gray-900">Review Payments</p>
                          <p className="text-sm text-gray-500">Approve subscription payments</p>
                        </div>
                      </button>
                      {!seedCompleted && (
                      <button
                        onClick={seedPlaceholderDocuments}
                        disabled={seedLoading}
                        className={`w-full flex items-center gap-3 p-4 bg-white rounded-xl border border-gray-100 hover:border-emerald-300 hover:shadow-sm transition-all text-left ${seedLoading ? 'opacity-50 cursor-not-allowed' : ''}`}
                      >
                        <div className="w-10 h-10 bg-amber-100 rounded-lg flex items-center justify-center">
                          <svg className="w-5 h-5 text-amber-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"></path>
                          </svg>
                        </div>
                        <div>
                          <p className="font-medium text-gray-900">
                            {seedLoading ? 'Seeding Placeholder Documents...' : 'Seed 5 Documents per Unit'}
                          </p>
                          <p className="text-sm text-gray-500">
                            {seedLoading ? 'Adding placeholders to existing course units...' : 'Add five “TO BE UPDATED SOON” documents to each existing unit'}
                          </p>
                        </div>
                      </button>
                      )}

                    </div>
                  </div>
                </div>

                {(seedResult || seedError) && (
                  <div className="bg-white rounded-xl shadow-md p-6 mb-6 border">
                    {seedResult && seedResult.message && (
                      <div className="bg-emerald-50 border border-emerald-100 rounded-lg p-4">
                        <h4 className="font-semibold text-emerald-900 mb-2">Placeholder Document Seeding Complete</h4>
                        <p className="text-emerald-800 text-sm mb-3">{seedResult.message}</p>
                        <div className="flex gap-4 text-xs text-emerald-700">
                          <span>Units: <span className="font-bold">{seedResult.processedUnits}</span></span>
                          <span>Created: <span className="font-bold">{seedResult.created}</span></span>
                          <span>Already present: <span className="font-bold">{seedResult.skipped}</span></span>
                          <span>Excluded courses: <span className="font-bold">{seedResult.excludedCourses}</span></span>
                        </div>
                      </div>
                    )}
                    {seedError && (
                      <div className="bg-red-50 border border-red-100 rounded-lg p-4">
                        <h4 className="font-semibold text-red-900 mb-2">Placeholder Document Seeding Error</h4>
                        <p className="text-red-800 text-sm">{seedError}</p>
                      </div>
                    )}
                  </div>
                )}
                <div className="bg-gradient-to-r from-emerald-500 to-teal-600 rounded-2xl p-6 text-white">
                  <h3 className="text-lg font-semibold mb-2">Platform Health</h3>
                  <p className="text-emerald-100 mb-4">Your platform is running smoothly with {stats.totalDocuments} documents across {stats.totalCourses} courses.</p>
                  <div className="flex items-center gap-2">
                    <div className="w-2 h-2 bg-green-400 rounded-full animate-pulse"></div>
                    <span className="text-sm text-emerald-100">All systems operational</span>
                  </div>
                </div>
              </div>
            )}

            {activeTab === 'documents' && (
              <div className="bg-white rounded-xl shadow-md overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full">
                    <thead className="bg-gray-50">
                      <tr>
                        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Thumbnail</th>
                        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Title</th>
                        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Course</th>
                        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Status</th>
                        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Time</th>
                        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-200">
                      {filteredDocuments.map((doc) => (
                        <tr key={doc.id} className="hover:bg-gray-50 transition-colors">
                          <td className="px-6 py-4">
                            {doc.thumbnailUrl ? (
                              <img src={doc.thumbnailUrl} alt={doc.title} className="w-16 h-12 object-cover rounded-lg shadow-sm" />
                            ) : (
                              <div className="w-16 h-12 bg-gray-200 rounded-lg flex items-center justify-center text-2xl">
                                {doc.filePath?.endsWith('pdf') ? '📕' : doc.filePath?.match(/\.(jpg|jpeg|png|gif|webp)$/i) ? '🖼️' : '📄'}
                              </div>
                            )}
                          </td>
                          <td className="px-6 py-4">
                            <div className="font-medium text-gray-900">{doc.title || doc.id}</div>
                            <div className="text-sm text-gray-500 line-clamp-1">{doc.description?.substring(0, 50)}...</div>
                          </td>
                          <td className="px-6 py-4 text-sm text-gray-600">
                            {doc.courseId?.toUpperCase()}
                          </td>
                          <td className="px-6 py-4">
                            <span className={`px-2 py-1 text-xs rounded-full font-medium ${doc.status === 'premium' ? 'bg-amber-100 text-amber-800' : 'bg-gray-100 text-gray-800'}`}>
                              {doc.status || 'free'}
                            </span>
                          </td>
                          <td className="px-6 py-4">
                            <span className={`px-2 py-1 text-xs rounded-full font-medium ${doc.time === 'latest' ? 'bg-emerald-100 text-emerald-800' : 'bg-gray-100 text-gray-800'}`}>
                              {doc.time || 'normal'}
                            </span>
                          </td>
                          <td className="px-6 py-4">
                            <div className="flex gap-2">
                              <button
                                onClick={() => {
                                  setEditingDocument(doc);
                                  setEditDocForm({
                                    title: doc.title || '',
                                    filePath: doc.fileUrl || doc.filePath || doc.url || '',
                                    thumbnailUrl: doc.thumbnailUrl || '',
                                    description: doc.description || '',
                                    time: doc.time || 'normal',
                                    status: doc.status || 'free',
                                    courseId: doc.courseId || '',
                                    semesterId: doc.semesterId || '',
                                    unitId: doc.unitId || ''
                                  });
                                  handleTabChange('add');
                                }}
                                className="px-3 py-1 bg-blue-100 text-blue-700 rounded-lg text-sm font-medium hover:bg-blue-200 transition-colors"
                              >
                                Edit
                              </button>
                              {doc.time !== 'latest' ? (
                                <button
                                  onClick={() => markAsLatest(doc)}
                                  className="px-3 py-1 bg-emerald-100 text-emerald-700 rounded-lg text-sm font-medium hover:bg-emerald-200 transition-colors"
                                >
                                  Mark Latest
                                </button>
                              ) : (
                                <button
                                  onClick={() => removeLatest(doc)}
                                  className="px-3 py-1 bg-gray-100 text-gray-700 rounded-lg text-sm font-medium hover:bg-gray-200 transition-colors"
                                >
                                  Remove Latest
                                </button>
                              )}
                              <button
                                onClick={() => deleteDocument(doc)}
                                className="px-3 py-1 bg-red-100 text-red-700 rounded-lg text-sm font-medium hover:bg-red-200 transition-colors"
                              >
                                Delete
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {filteredDocuments.length === 0 && (
                  <div className="text-center py-12 text-gray-500">No documents found</div>
                )}
              </div>
            )}

            {activeTab === 'add' && (
              <div className="space-y-6">
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                  <div className="bg-white rounded-xl shadow-md p-6 border border-gray-100">
                    <h3 className="text-lg font-semibold text-gray-900 mb-4">Courses</h3>
                    <div className="space-y-2 mb-4 max-h-60 overflow-y-auto">
                      {courses.map((course) => (
                        <div key={course.id} className="flex items-center justify-between p-3 bg-gray-50 rounded-lg">
                          {editingCourse?.id === course.id ? (
                            <form onSubmit={handleUpdateCourse} className="flex gap-2 w-full">
                              <input
                                value={editCourseName}
                                onChange={(e) => setEditCourseName(e.target.value)}
                                className="flex-1 px-2 py-1 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
                                required
                              />
                              <button type="submit" disabled={updatingCourse} className="px-2 py-1 bg-emerald-600 text-white rounded-lg text-sm disabled:bg-gray-400">
                                {updatingCourse ? '...' : 'Save'}
                              </button>
                              <button type="button" onClick={() => { setEditingCourse(null); setEditCourseName(''); }} className="px-2 py-1 bg-gray-200 text-gray-700 rounded-lg text-sm">Cancel</button>
                            </form>
                          ) : (
                            <>
                              <span className="text-sm font-medium text-gray-700 flex-1">{course.name}</span>
                              <div className="flex gap-1">
                                <button onClick={() => { setEditingCourse(course); setEditCourseName(course.name); }} className="px-2 py-1 bg-blue-100 text-blue-700 rounded-lg text-xs hover:bg-blue-200">Edit</button>
                                <button onClick={() => handleDeleteCourse(course.id)} className="px-2 py-1 bg-red-100 text-red-700 rounded-lg text-xs hover:bg-red-200">Delete</button>
                              </div>
                            </>
                          )}
                        </div>
                      ))}
                      {courses.length === 0 && <p className="text-sm text-gray-500 text-center py-4">No courses yet</p>}
                    </div>
                    {!showCourseForm ? (
                      <button onClick={() => setShowCourseForm(true)} className="w-full py-2 border-2 border-dashed border-gray-300 rounded-xl text-gray-600 hover:border-emerald-500 hover:text-emerald-600 transition-colors text-sm">
                        + Add Course
                      </button>
                    ) : (
                      <form onSubmit={handleAddCourse} className="space-y-2">
                        <input value={newCourseName} onChange={(e) => setNewCourseName(e.target.value)} placeholder="Course name" className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500" required />
                        <div className="flex gap-2">
                          <button type="submit" disabled={addingCourse} className="flex-1 px-3 py-2 bg-emerald-600 text-white rounded-lg text-sm disabled:bg-gray-400">{addingCourse ? 'Saving...' : 'Save'}</button>
                          <button type="button" onClick={() => { setShowCourseForm(false); setNewCourseName(''); }} className="px-3 py-2 bg-gray-200 text-gray-700 rounded-lg text-sm">Cancel</button>
                        </div>
                      </form>
                    )}
                  </div>

                  <div className="bg-white rounded-xl shadow-md p-6 border border-gray-100">
                    <h3 className="text-lg font-semibold text-gray-900 mb-4">Semesters</h3>
                    <div className="space-y-2 mb-4 max-h-60 overflow-y-auto">
                      {!newDoc.courseId ? (
                        <p className="text-sm text-gray-500 text-center py-4">Select a course first</p>
                      ) : visibleSemesters.length === 0 ? (
                        <p className="text-sm text-gray-500 text-center py-4">No semesters yet</p>
                      ) : (
                        visibleSemesters.map((semester) => (
                          <div key={semester.id} className="flex items-center justify-between p-3 bg-gray-50 rounded-lg">
                            {editingSemester?.id === semester.id ? (
                              <form onSubmit={handleUpdateSemester} className="flex gap-2 w-full">
                                <input
                                  value={editSemesterName}
                                  onChange={(e) => setEditSemesterName(e.target.value)}
                                  className="flex-1 px-2 py-1 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
                                  required
                                />
                                <button type="submit" disabled={updatingSemester} className="px-2 py-1 bg-emerald-600 text-white rounded-lg text-sm disabled:bg-gray-400">
                                  {updatingSemester ? '...' : 'Save'}
                                </button>
                                <button type="button" onClick={() => { setEditingSemester(null); setEditSemesterName(''); }} className="px-2 py-1 bg-gray-200 text-gray-700 rounded-lg text-sm">Cancel</button>
                              </form>
                            ) : (
                              <>
                                <span className="text-sm font-medium text-gray-700 flex-1">{semester.name}</span>
                                <div className="flex gap-1">
                                  <button onClick={() => { setEditingSemester(semester); setEditSemesterName(semester.name); }} className="px-2 py-1 bg-blue-100 text-blue-700 rounded-lg text-xs hover:bg-blue-200">Edit</button>
                                  <button onClick={() => handleDeleteSemester(newDoc.courseId, semester.id)} className="px-2 py-1 bg-red-100 text-red-700 rounded-lg text-xs hover:bg-red-200">Delete</button>
                                </div>
                              </>
                            )}
                          </div>
                        ))
                      )}
                    </div>
                    {!showSemesterForm ? (
                      <button onClick={() => setShowSemesterForm(true)} disabled={!newDoc.courseId} className="w-full py-2 border-2 border-dashed border-gray-300 rounded-xl text-gray-600 hover:border-emerald-500 hover:text-emerald-600 transition-colors text-sm disabled:opacity-50 disabled:cursor-not-allowed">
                        + Add Semester
                      </button>
                    ) : (
                      <form onSubmit={handleAddSemester} className="space-y-2">
                        <input value={newSemesterName} onChange={(e) => setNewSemesterName(e.target.value)} placeholder="Semester name" className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500" required />
                        <div className="flex gap-2">
                          <button type="submit" disabled={addingSemester} className="flex-1 px-3 py-2 bg-emerald-600 text-white rounded-lg text-sm disabled:bg-gray-400">{addingSemester ? 'Saving...' : 'Save'}</button>
                          <button type="button" onClick={() => { setShowSemesterForm(false); setNewSemesterName(''); }} className="px-3 py-2 bg-gray-200 text-gray-700 rounded-lg text-sm">Cancel</button>
                        </div>
                      </form>
                    )}
                  </div>

                  <div className="bg-white rounded-xl shadow-md p-6 border border-gray-100">
                    <h3 className="text-lg font-semibold text-gray-900 mb-4">Course Units</h3>
                    <div className="space-y-2 mb-4 max-h-60 overflow-y-auto">
                      {!newDoc.semesterId ? (
                        <p className="text-sm text-gray-500 text-center py-4">Select course and semester first</p>
                      ) : visibleUnits.length === 0 ? (
                        <p className="text-sm text-gray-500 text-center py-4">No units yet</p>
                      ) : (
                        visibleUnits.map((unit) => (
                          <div key={unit.id} className="flex items-center justify-between p-3 bg-gray-50 rounded-lg">
                            {editingUnit?.id === unit.id ? (
                              <form onSubmit={handleUpdateUnit} className="flex gap-2 w-full">
                                <input
                                  value={editUnitName}
                                  onChange={(e) => setEditUnitName(e.target.value)}
                                  className="flex-1 px-2 py-1 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
                                  required
                                />
                                <button type="submit" disabled={updatingUnit} className="px-2 py-1 bg-emerald-600 text-white rounded-lg text-sm disabled:bg-gray-400">
                                  {updatingUnit ? '...' : 'Save'}
                                </button>
                                <button type="button" onClick={() => { setEditingUnit(null); setEditUnitName(''); }} className="px-2 py-1 bg-gray-200 text-gray-700 rounded-lg text-sm">Cancel</button>
                              </form>
                            ) : (
                              <>
                                <span className="text-sm font-medium text-gray-700 flex-1">{unit.name}</span>
                                <div className="flex gap-1">
                                  <button onClick={() => { setEditingUnit(unit); setEditUnitName(unit.name); }} className="px-2 py-1 bg-blue-100 text-blue-700 rounded-lg text-xs hover:bg-blue-200">Edit</button>
                                  <button onClick={() => handleDeleteUnit(newDoc.courseId, newDoc.semesterId, unit.id)} className="px-2 py-1 bg-red-100 text-red-700 rounded-lg text-xs hover:bg-red-200">Delete</button>
                                </div>
                              </>
                            )}
                          </div>
                        ))
                      )}
                    </div>
                    {!showUnitForm ? (
                      <button onClick={() => setShowUnitForm(true)} disabled={!newDoc.semesterId} className="w-full py-2 border-2 border-dashed border-gray-300 rounded-xl text-gray-600 hover:border-emerald-500 hover:text-emerald-600 transition-colors text-sm disabled:opacity-50 disabled:cursor-not-allowed">
                        + Add Unit
                      </button>
                    ) : (
                      <form onSubmit={handleAddUnit} className="space-y-2">
                        <input value={newUnitName} onChange={(e) => setNewUnitName(e.target.value)} placeholder="Unit name" className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500" required />
                        <div className="flex gap-2">
                          <button type="submit" disabled={addingUnit} className="flex-1 px-3 py-2 bg-emerald-600 text-white rounded-lg text-sm disabled:bg-gray-400">{addingUnit ? 'Saving...' : 'Save'}</button>
                          <button type="button" onClick={() => { setShowUnitForm(false); setNewUnitName(''); }} className="px-3 py-2 bg-gray-200 text-gray-700 rounded-lg text-sm">Cancel</button>
                        </div>
                      </form>
                    )}
                  </div>
                </div>

                <div className="bg-white rounded-xl shadow-md p-5 border border-blue-100 mb-5">
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                    <div>
                      <h3 className="text-base font-semibold text-gray-900">Backfill textbook thumbnails</h3>
                      <p className="text-sm text-gray-500">Render the actual first page of the three recently uploaded Certificate Pharmacy textbooks and store each preview in the same R2 bucket as its source PDF.</p>
                    </div>
                    <button type="button" onClick={backfillRecentTextbookThumbnails} disabled={thumbnailBackfillLoading} className="px-4 py-2 rounded-lg bg-blue-600 text-white text-sm font-medium disabled:opacity-50">
                      {thumbnailBackfillLoading ? 'Generating thumbnails…' : 'Generate 3 thumbnails'}
                    </button>
                  </div>
                  {(thumbnailBackfillLoading || thumbnailBackfillPercent > 0) && (
                    <div className="mt-4" aria-live="polite">
                      <div className="flex items-center justify-between mb-1 text-xs font-medium text-gray-600">
                        <span>Overall progress</span>
                        <span>{thumbnailBackfillPercent}%</span>
                      </div>
                      <div className="w-full h-3 overflow-hidden rounded-full bg-gray-200" role="progressbar" aria-label="Thumbnail generation progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow={thumbnailBackfillPercent}>
                        <div className="h-full rounded-full bg-blue-600 transition-all duration-300" style={{ width: thumbnailBackfillPercent + '%' }} />
                      </div>
                    </div>
                  )}
                  {thumbnailBackfillMessage && <p className="mt-3 text-sm text-gray-700" role="status">{thumbnailBackfillMessage}</p>}
                </div>

                <div className="bg-white rounded-xl shadow-md p-6 border border-emerald-100">
                  <h3 className="text-lg font-semibold text-gray-900 mb-2">Add Document Entry</h3>
                  <p className="text-sm text-gray-500 mb-6">Create a document entry. Uploaded files are sent through the MediDocs storage regulator and registered in D1 before the entry is saved.</p>
                  <form onSubmit={addDocument} className="space-y-5">
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-2">Course *</label>
                        <select value={newDoc.courseId} onChange={(e) => { setNewDoc((current) => ({ ...current, courseId: e.target.value, semesterId: '', unitId: '' })); setSelectedDocumentId(''); setEditingDocument(null); }} className="w-full px-4 py-2 border border-gray-200 rounded-lg" required>
                          <option value="">Select course</option>
                          {courses.map((course) => <option key={course.id} value={course.id}>{course.name}</option>)}
                        </select>
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-2">Semester *</label>
                        <select value={newDoc.semesterId} onChange={(e) => { setNewDoc((current) => ({ ...current, semesterId: e.target.value, unitId: '' })); setSelectedDocumentId(''); setEditingDocument(null); }} className="w-full px-4 py-2 border border-gray-200 rounded-lg" disabled={!newDoc.courseId} required>
                          <option value="">Select semester</option>
                          {visibleSemesters.map((semester) => <option key={semester.id} value={semester.id}>{semester.name}</option>)}
                        </select>
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-2">Course Unit *</label>
                        <select value={newDoc.unitId} onChange={(e) => { setNewDoc((current) => ({ ...current, unitId: e.target.value })); setSelectedDocumentId(''); setEditingDocument(null); }} className="w-full px-4 py-2 border border-gray-200 rounded-lg" disabled={!newDoc.semesterId} required>
                          <option value="">Select course unit</option>
                          {visibleUnits.map((unit) => <option key={unit.id} value={unit.id}>{unit.name}</option>)}
                        </select>
                      </div>
                      <div className="md:col-span-2">
                        <label className="block text-sm font-medium text-gray-700 mb-2">Document *</label>
                        <select value={selectedDocumentId} onChange={(e) => {
                          const value = e.target.value;
                          setSelectedDocumentId(value);
                          if (value === '__add_new__') { setEditingDocument(null); setReplacementFile(null); setEditDocForm({ title: '', filePath: '', thumbnailUrl: '', description: '', time: 'normal', status: 'free', courseId: newDoc.courseId, semesterId: newDoc.semesterId, unitId: newDoc.unitId }); return; }
                          if (!value) { setEditingDocument(null); return; }
                          const selected = visibleUnitDocuments.find((item) => (item.fullPath || item.id) === value);
                          if (!selected) return;
                          setEditingDocument(selected); setReplacementFile(null); setReplacementProgress(null);
                          setEditDocForm({ title: selected.title || '', filePath: selected.fileUrl || selected.filePath || selected.url || '', thumbnailUrl: selected.thumbnailUrl || '', description: selected.description || '', time: selected.time || 'normal', status: selected.status || 'free', courseId: selected.courseId || newDoc.courseId, semesterId: selected.semesterId || newDoc.semesterId, unitId: selected.unitId || newDoc.unitId });
                        }} className="w-full px-4 py-2 border border-gray-200 rounded-lg" disabled={!newDoc.unitId}>
                          <option value="">Select document to edit or add new</option>
                          {visibleUnitDocuments.map((item) => <option key={item.fullPath || item.id} value={item.fullPath || item.id}>{item.title || item.fileName || item.id}</option>)}
                          <option value="__add_new__">＋ Add new document</option>
                        </select>
                        <p className="mt-1 text-xs text-gray-500">Choose an existing document to edit it, or select “Add new document” to upload another file in this course unit.</p>
                      </div>
                      {selectedDocumentId === '__add_new__' && (
                        <>
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-2">Filename / Document title *</label>
                        <input type="text" value={newDoc.title} onChange={(e) => setNewDoc({ ...newDoc, title: e.target.value })} className="w-full px-4 py-2 border border-gray-200 rounded-lg" placeholder="Automatically filled from selected filename" required />
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-2">Upload document to MediDocs storage (max 50 MB)</label>
                        <input ref={fileInputRef} type="file" accept=".pdf,.doc,.docx,.ppt,.pptx,.xls,.xlsx,.jpg,.jpeg,.png,.gif,.webp,.mp4,.webm" disabled={addingDoc} onChange={handleDocumentFileChange} className="w-full text-sm" />
                        {uploadProgress && (
                          <div className="mt-3 rounded-lg border border-gray-200 bg-gray-50 p-3" role="status" aria-live="polite">
                            <div className="mb-2 flex items-center justify-between gap-3 text-xs">
                              <span className="font-medium text-gray-700">{uploadProgress.fileName || "Document upload"}</span>
                              <span className={`font-semibold ${uploadProgress.failed ? "text-red-600" : uploadProgress.complete ? "text-emerald-700" : "text-blue-700"}`}>{uploadProgress.percent}%</span>
                            </div>
                            <div className="h-2 w-full overflow-hidden rounded-full bg-gray-200">
                              <div className={`h-full rounded-full transition-all duration-200 ${uploadProgress.failed ? "bg-red-500" : uploadProgress.complete ? "bg-emerald-500" : "bg-blue-600"}`} style={{ width: `${uploadProgress.percent}%` }} />
                            </div>
                            <p className={`mt-2 text-xs ${uploadProgress.failed ? "text-red-600" : "text-gray-600"}`}>{uploadProgress.phase}</p>
                          </div>
                        )}
                        {thumbnailPreview && <img src={thumbnailPreview} alt="Automatically generated document thumbnail preview" className="mt-3 h-24 w-36 rounded-lg object-cover border" />}
                        <p className="text-xs text-gray-500 mt-1">The preview is rendered from PDF page 1, then stored in the same R2 or Backblaze bucket selected for the PDF.</p>
                      </div>
                      <div>
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-2">Status</label>
                        <select value={newDoc.status} onChange={(e) => setNewDoc({ ...newDoc, status: e.target.value })} className="w-full px-4 py-2 border border-gray-200 rounded-lg">
                          <option value="free">Free</option>
                          <option value="premium">Premium</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-2">Time</label>
                        <select value={newDoc.time} onChange={(e) => setNewDoc({ ...newDoc, time: e.target.value })} className="w-full px-4 py-2 border border-gray-200 rounded-lg">
                          <option value="normal">Normal</option>
                          <option value="latest">Latest</option>
                        </select>
                      </div>
                      <div className="md:col-span-2">
                        <label className="block text-sm font-medium text-gray-700 mb-2">Description</label>
                        <textarea value={newDoc.description} onChange={(e) => setNewDoc({ ...newDoc, description: e.target.value })} rows="3" className="w-full px-4 py-2 border border-gray-200 rounded-lg" placeholder="Optional description" />
                      </div>
                        </>
                      )}
                    </div>
                    {selectedDocumentId === '__add_new__' && <div className="flex items-center gap-3">
                      <button type="submit" disabled={addingDoc || thumbnailGenerating} className="px-6 py-3 bg-emerald-600 text-white rounded-xl font-medium hover:bg-emerald-700 disabled:bg-gray-400">
                        {thumbnailGenerating ? 'Generating thumbnail...' : addingDoc ? (uploadProgress?.phase || 'Saving Document...') : 'Upload & Add Document'}
                      </button>
                      {newDoc.documentFile && <span className="text-sm text-gray-600 truncate">{newDoc.documentFile.name}</span>}
                    </div>}
                  </form>
                </div>

                <div className="bg-white rounded-xl shadow-md p-6 border border-gray-100">
                  <h3 className="text-lg font-semibold text-gray-900 mb-6">Documents</h3>
                  {editingDocument ? (
                    <form onSubmit={handleUpdateDocument} className="space-y-6">
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                        <div>
                          <label className="block text-sm font-medium text-gray-700 mb-2">Title</label>
                          <input type="text" value={editDocForm.title} onChange={(e) => setEditDocForm({ ...editDocForm, title: e.target.value })} className="w-full px-4 py-2 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500" required />
                        </div>
                        <div className="md:col-span-2 rounded-lg border border-dashed border-blue-300 bg-blue-50 p-4">
                          <label className="block text-sm font-medium text-gray-700 mb-2">Replace stored document (optional · max 50 MB)</label>
                          <input type="file" accept=".pdf,.doc,.docx,.ppt,.pptx,.xls,.xlsx,.jpg,.jpeg,.png,.gif,.webp,.mp4,.webm" disabled={updatingDocument} onChange={(event) => { const selectedFile = event.target.files?.[0] || null; if (selectedFile && selectedFile.size > 50000000) { event.target.value = ''; setReplacementFile(null); setReplacementProgress({ percent: 0, failed: true, phase: 'File exceeds the 50 MB maximum. Choose a smaller file.' }); return; } setReplacementFile(selectedFile); setReplacementProgress(null); }} className="w-full text-sm" />
                          <p className="mt-1 text-xs text-gray-600">Choose a new file to upload through the Storage Regulator. The existing document stays active until the replacement is safely registered.</p>
                          {replacementProgress && <div className="mt-3" role="status" aria-live="polite"><div className="flex justify-between text-xs mb-1"><span>{replacementProgress.phase}</span><strong>{replacementProgress.percent}%</strong></div><div className="h-2 rounded-full bg-gray-200 overflow-hidden"><div className="h-full bg-blue-600 transition-all" style={{ width: `${replacementProgress.percent}%` }} /></div></div>}
                        </div>
                        <div>
                          <label className="block text-sm font-medium text-gray-700 mb-2">Status</label>
                          <select value={editDocForm.status} onChange={(e) => setEditDocForm({ ...editDocForm, status: e.target.value })} className="w-full px-4 py-2 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500">
                            <option value="free">Free</option>
                            <option value="premium">Premium</option>
                          </select>
                        </div>
                        <div>
                          <label className="block text-sm font-medium text-gray-700 mb-2">Time</label>
                          <select value={editDocForm.time} onChange={(e) => setEditDocForm({ ...editDocForm, time: e.target.value })} className="w-full px-4 py-2 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500">
                            <option value="normal">Normal</option>
                            <option value="latest">Latest</option>
                          </select>
                        </div>
                        <div className="md:col-span-2">
                          <label className="block text-sm font-medium text-gray-700 mb-2">Description</label>
                          <textarea value={editDocForm.description} onChange={(e) => setEditDocForm({ ...editDocForm, description: e.target.value })} className="w-full px-4 py-2 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500" rows="3" />
                        </div>
                      </div>
                      <div className="flex gap-4">
                        <button type="submit" disabled={updatingDocument} className="px-6 py-3 bg-emerald-600 text-white rounded-xl font-medium hover:bg-emerald-700 disabled:bg-gray-400 transition-colors shadow-sm">
                          {updatingDocument ? (replacementFile ? 'Uploading & Updating...' : 'Updating...') : (replacementFile ? 'Upload Replacement & Update Document' : 'Update Document Details')}
                        </button>
                        <button type="button" onClick={() => { setEditingDocument(null); setSelectedDocumentId(''); setEditDocForm({ title: '', filePath: '', thumbnailUrl: '', description: '', time: 'normal', status: 'free', courseId: '', semesterId: '', unitId: '' }); }} className="px-6 py-3 bg-gray-200 text-gray-700 rounded-xl font-medium hover:bg-gray-300 transition-colors">Cancel</button>
                      </div>
                    </form>
                  ) : (
                    <>
                      <div className="overflow-x-auto">
                        <table className="w-full">
                          <thead className="bg-gray-50">
                            <tr>
                              <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Title</th>
                              <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Course</th>
                              <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Status</th>
                              <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Actions</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-gray-200">
                            {filteredDocuments.map((doc) => (
                              <tr key={doc.id} className="hover:bg-gray-50 transition-colors">
                                <td className="px-6 py-4">
                                  <div className="font-medium text-gray-900">{doc.title || doc.id}</div>
                                  <div className="text-sm text-gray-500">{doc.description?.substring(0, 50)}...</div>
                                </td>
                                <td className="px-6 py-4 text-sm text-gray-600">{doc.courseId?.toUpperCase()}</td>
                                <td className="px-6 py-4">
                                  <span className={`px-2 py-1 text-xs rounded-full font-medium ${doc.status === 'premium' ? 'bg-amber-100 text-amber-800' : 'bg-gray-100 text-gray-800'}`}>
                                    {doc.status || 'free'}
                                  </span>
                                </td>
                                <td className="px-6 py-4">
                                  <div className="flex gap-2">
                                    <button onClick={() => { setEditingDocument(doc); setEditDocForm({ title: doc.title || '', filePath: doc.fileUrl || doc.filePath || doc.url || '', description: doc.description || '', time: doc.time || 'normal', status: doc.status || 'free', courseId: doc.courseId || '', semesterId: doc.semesterId || '', unitId: doc.unitId || '' }); }} className="px-3 py-1 bg-blue-100 text-blue-700 rounded-lg text-sm font-medium hover:bg-blue-200 transition-colors">Edit</button>
                                    <button onClick={() => deleteDocument(doc)} className="px-3 py-1 bg-red-100 text-red-700 rounded-lg text-sm font-medium hover:bg-red-200 transition-colors">Delete</button>
                                  </div>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      {filteredDocuments.length === 0 && (
                        <div className="text-center py-12 text-gray-500">No documents found</div>
                      )}
                    </>
                  )}
                </div>
              </div>
            )}

            {activeTab === 'users' && (
              <div className="bg-white rounded-xl shadow-md overflow-hidden">
                <div className="p-6 border-b border-gray-200 flex justify-between items-center">
                  <h2 className="text-2xl font-bold text-gray-800">Users Management</h2>
                  <button
                    onClick={handleLockExpiredSubscriptions}
                    className="px-4 py-2 bg-red-600 text-white rounded-lg text-sm font-medium hover:bg-red-700 transition-colors"
                  >
                    Lock Expired Subscriptions
                  </button>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full">
                    <thead className="bg-gray-50">
                      <tr>
                        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">User</th>
                        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Phone</th>
                        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Subscription</th>
                        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Plan</th>
                        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Status</th>
                        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-200">
                      {filteredUsers.map((u) => (
                        <tr key={u.id} className="hover:bg-gray-50 transition-colors">
                          <td className="px-6 py-4">
                            <div className="font-medium text-gray-900">{u.name || 'No name'}</div>
                            <div className="text-sm text-gray-500">{u.email}</div>
                          </td>
                          <td className="px-6 py-4 text-sm text-gray-600">
                            {u.phone || 'N/A'}
                          </td>
                          <td className="px-6 py-4">
                            <span className={`px-2 py-1 text-xs rounded-full font-medium ${u.subscriptionApproved ? 'bg-emerald-100 text-emerald-800' : 'bg-gray-100 text-gray-800'}`}>
                              {u.subscriptionApproved ? 'Premium' : 'Free'}
                            </span>
                          </td>
                          <td className="px-6 py-4">
                            <span className="px-2 py-1 text-xs rounded-full font-medium bg-blue-100 text-blue-800">
                              {u.subscriptionPlan ? SUBSCRIPTION_PLANS[u.subscriptionPlan]?.label || u.subscriptionPlan : 'None'}
                            </span>
                          </td>
                           <td className="px-6 py-4">
                             <span className={`px-2 py-1 text-xs rounded-full font-medium ${u.banned ? 'bg-red-100 text-red-800' : 'bg-green-100 text-green-800'}`}>
                               {u.banned ? 'Banned' : 'Active'}
                             </span>
                           </td>
                           <td className="px-6 py-4">
                             {subscriptionCountdowns[u.id] ? (
                               <span className={`px-2 py-1 text-xs rounded-full font-medium ${subscriptionCountdowns[u.id].expired ? 'bg-red-100 text-red-800' : 'bg-amber-100 text-amber-800'}`}>
                                 {subscriptionCountdowns[u.id].text}
                               </span>
                             ) : (
                               <span className="px-2 py-1 text-xs rounded-full font-medium bg-gray-100 text-gray-800">N/A</span>
                             )}
                           </td>
                          <td className="px-6 py-4">
                            <div className="flex gap-2 flex-wrap">
                              {!u.subscriptionApproved && (
                                <select
                                  onChange={(e) => handleApproveSubscription(u.id, e.target.value)}
                                  className="text-xs px-2 py-1 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500"
                                  defaultValue=""
                                >
                                  <option value="" disabled>Approve</option>
                                  <option value="weekly">Weekly</option>
                                  <option value="monthly">Monthly</option>
                                  <option value="quarterly">Quarterly (13 weeks)</option>
                                  <option value="semester">Semester (6 months)</option>
                                  <option value="yearly">Annual (12 months)</option>
                                </select>
                              )}
                              <button
                                onClick={() => handleBanUser(u.id, u.banned)}
                                className={`px-3 py-1 rounded-lg text-sm font-medium transition-colors ${u.banned ? 'bg-green-100 text-green-700 hover:bg-green-200' : 'bg-red-100 text-red-700 hover:bg-red-200'}`}
                              >
                                {u.banned ? 'Unban' : 'Ban'}
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {filteredUsers.length === 0 && (
                  <div className="text-center py-12 text-gray-500">No users found</div>
                )}
              </div>
            )}

            {activeTab === 'payments' && (
              <div className="space-y-4">
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                  <div className="bg-white rounded-xl border border-amber-200 p-4"><p className="text-xs font-semibold uppercase text-amber-700">Awaiting review</p><p className="text-2xl font-bold text-gray-900">{paymentSummary.pending}</p></div>
                  <div className="bg-white rounded-xl border border-emerald-200 p-4"><p className="text-xs font-semibold uppercase text-emerald-700">Approved</p><p className="text-2xl font-bold text-gray-900">{paymentSummary.approved}</p></div>
                  <div className="bg-white rounded-xl border border-red-200 p-4"><p className="text-xs font-semibold uppercase text-red-700">Declined</p><p className="text-2xl font-bold text-gray-900">{paymentSummary.declined}</p></div>
                  <div className="bg-white rounded-xl border border-gray-200 p-4"><p className="text-xs font-semibold uppercase text-gray-500">Approved value</p><p className="text-2xl font-bold text-gray-900">UGX {paymentSummary.approvedAmount.toLocaleString()}</p></div>
                </div>
                <div className="bg-white rounded-xl shadow-md overflow-hidden">
                  <div className="p-4 border-b border-gray-200 flex flex-col sm:flex-row gap-3 sm:items-center sm:justify-between">
                    <div><h2 className="text-lg font-bold text-gray-900">Manual payment review</h2><p className="text-sm text-gray-500">Verify the transaction in your Airtel Money records before approving.</p></div>
                    <select aria-label="Filter payments by status" value={paymentStatusFilter} onChange={(e) => setPaymentStatusFilter(e.target.value)} className="px-3 py-2 border border-gray-300 rounded-lg bg-white text-sm">
                      <option value="all">All statuses</option><option value="pending_verification">Pending verification</option><option value="pending_review">Pending review</option><option value="approved">Approved</option><option value="declined">Declined</option>
                    </select>
                  </div>
                <div className="overflow-x-auto">
                  <table className="w-full">
                    <thead className="bg-gray-50">
                      <tr>
                        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Reference</th>
                        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">User</th>
                        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Amount</th>
                        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Phone</th>
                        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Plan</th>
                        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Status</th>
                        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Subscription</th>
                        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Date</th>
                        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-200">
                      {filteredPayments.map((p) => (
                        <tr key={p.id} className="hover:bg-gray-50 transition-colors">
                          <td className="px-6 py-4 text-sm font-medium text-gray-900">{p.reference || p.id}</td>
                          <td className="px-6 py-4">
                            <div className="text-sm font-medium text-gray-900">{p.userName || 'N/A'}</div>
                            <div className="text-xs text-gray-500">{p.userEmail || 'N/A'}</div>
                          </td>
                          <td className="px-6 py-4 text-sm text-gray-600">UGX {p.amount ? Number(p.amount).toLocaleString() : 'N/A'}</td>
                          <td className="px-6 py-4 text-sm text-gray-600">{p.phoneNumber || 'N/A'}</td>
                          <td className="px-6 py-4">
                            <span className="px-2 py-1 text-xs rounded-full font-medium bg-blue-100 text-blue-800">
                              {p.planLabel || p.plan || 'N/A'}
                            </span>
                          </td>
                          <td className="px-6 py-4">
                            <span className={`px-2 py-1 text-xs rounded-full font-medium ${p.status === 'success' ? 'bg-green-100 text-green-800' : p.status === 'declined' ? 'bg-red-100 text-red-800' : 'bg-amber-100 text-amber-800'}`}>
                              {p.status || 'pending'}
                            </span>
                          </td>
                          <td className="px-6 py-4 text-sm text-gray-600">
                            {p.createdAtDate ? new Date(p.createdAtDate).toLocaleDateString() : 'N/A'}
                          </td>
                          <td className="px-6 py-4">
                            {p.userId && subscriptionCountdowns[p.userId] ? (
                              <span className={`px-2 py-1 text-xs rounded-full font-medium ${subscriptionCountdowns[p.userId].expired ? 'bg-red-100 text-red-800' : 'bg-amber-100 text-amber-800'}`}>
                                {subscriptionCountdowns[p.userId].text}
                              </span>
                            ) : (
                              <span className="px-2 py-1 text-xs rounded-full font-medium bg-gray-100 text-gray-800">N/A</span>
                            )}
                          </td>
                          <td className="px-6 py-4">
                            {['pending_verification', 'pending_review', 'pending'].includes(String(p.status || 'pending').toLowerCase()) && (
                              <div className="flex gap-2">
                                <button
                                  onClick={() => handleApprovePayment(p.id, p.userId, p.plan)}
                                  disabled={paymentActionLoading[p.id]}
                                  className="px-3 py-1 bg-green-100 text-green-700 rounded-lg text-sm font-medium hover:bg-green-200 disabled:bg-gray-200"
                                >
                                  {paymentActionLoading[p.id] ? '...' : 'Approve'}
                                </button>
                                <button
                                  onClick={() => handleDeclinePayment(p.id)}
                                  disabled={paymentActionLoading[p.id]}
                                  className="px-3 py-1 bg-red-100 text-red-700 rounded-lg text-sm font-medium hover:bg-red-200 disabled:bg-gray-200"
                                >
                                  Decline
                                </button>
                              </div>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {filteredPayments.length === 0 && (
                  <div className="text-center py-12 text-gray-500">No payments match these filters.</div>
                )}
              </div>
              </div>
            )}

            {activeTab === 'register' && (
              <div className="bg-white rounded-xl shadow-md p-6 max-w-2xl">
                <h2 className="text-2xl font-bold mb-6 text-gray-800">Register New User</h2>
                <form onSubmit={handleRegisterUser} className="space-y-4">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">Full Name *</label>
                    <input
                      name="regName"
                      type="text"
                      required
                      className="w-full px-4 py-2 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500"
                      placeholder="John Doe"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">Email *</label>
                    <input
                      name="regEmail"
                      type="email"
                      required
                      className="w-full px-4 py-2 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500"
                      placeholder="user@example.com"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">Phone</label>
                    <input
                      name="regPhone"
                      type="tel"
                      className="w-full px-4 py-2 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500"
                      placeholder="256749846848"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">Password *</label>
                    <input
                      name="regPassword"
                      type="password"
                      required
                      minLength="6"
                      className="w-full px-4 py-2 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500"
                      placeholder="Min 6 characters"
                    />
                  </div>
                  <button
                    type="submit"
                    className="px-6 py-3 bg-emerald-600 text-white rounded-xl font-medium hover:bg-emerald-700 transition-colors shadow-sm"
                  >
                    Register User
                  </button>
                </form>
              </div>
            )}

            {activeTab === 'settings' && (
              <div className="bg-white rounded-xl shadow-md p-6 max-w-2xl">
                <h2 className="text-2xl font-bold mb-6 text-gray-800">Paystack Configuration</h2>
                <form onSubmit={saveConfig} className="space-y-4">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">Public Key</label>
                    <input
                      type="text"
                      value={paystackPublicKey}
                      onChange={(e) => setPaystackPublicKey(e.target.value)}
                      className="w-full px-4 py-2 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500"
                      placeholder="pk_test_..."
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">Secret Key</label>
                    <input
                      type="password"
                      value={paystackSecretKey}
                      onChange={(e) => setPaystackSecretKey(e.target.value)}
                      className="w-full px-4 py-2 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500"
                      placeholder="sk_test_..."
                    />
                  </div>
                  {configMessage && (
                    <p className={`text-sm ${configMessage.includes('success') ? 'text-green-600' : 'text-red-600'}`}>
                      {configMessage}
                    </p>
                  )}
                  <button
                    type="submit"
                    disabled={savingConfig}
                    className="px-6 py-3 bg-emerald-600 text-white rounded-xl font-medium hover:bg-emerald-700 transition-colors shadow-sm disabled:opacity-50"
                  >
                    {savingConfig ? 'Saving...' : 'Save Configuration'}
                  </button>
                </form>
              </div>
            )}

            {activeTab === 'audit' && (
              <div className="bg-white rounded-xl shadow-md overflow-hidden">
                <div className="p-6 border-b border-gray-200 flex items-center justify-between gap-4">
                  <div>
                    <h2 className="text-xl font-semibold text-gray-900">Administrator Audit History</h2>
                    <p className="text-sm text-gray-500 mt-1">Recent privileged actions recorded by the MediDocs server.</p>
                  </div>
                  <button
                    onClick={() => setAuditRefreshKey((value) => value + 1)}
                    className="px-4 py-2 rounded-lg border border-gray-300 text-sm hover:bg-gray-50"
                  >
                    Refresh
                  </button>
                </div>
                {auditError && <p className="px-6 py-4 text-sm text-red-700 bg-red-50">{auditError}</p>}
                {auditLoading ? (
                  <div className="p-8 text-center text-gray-500">Loading audit history...</div>
                ) : auditLogs.length === 0 ? (
                  <div className="p-8 text-center text-gray-500">No administrator activity has been recorded yet.</div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left">
                      <thead className="bg-gray-50 text-xs uppercase tracking-wide text-gray-500">
                        <tr>
                          <th className="px-5 py-3">Date</th>
                          <th className="px-5 py-3">Administrator</th>
                          <th className="px-5 py-3">Action</th>
                          <th className="px-5 py-3">Target</th>
                          <th className="px-5 py-3">Details</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {auditLogs.map((entry) => {
                          const createdAt = entry.createdAt?.toDate
                            ? entry.createdAt.toDate()
                            : entry.createdAt ? new Date(entry.createdAt) : null;
                          return (
                            <tr key={entry.id}>
                              <td className="px-5 py-3 text-sm text-gray-600 whitespace-nowrap">
                                {createdAt && !Number.isNaN(createdAt.getTime()) ? createdAt.toLocaleString() : 'Pending timestamp'}
                              </td>
                              <td className="px-5 py-3 text-sm text-gray-700">{entry.actorEmail || entry.actorUid || 'Unknown'}</td>
                              <td className="px-5 py-3 text-sm font-medium text-gray-900">{entry.action}</td>
                              <td className="px-5 py-3 text-sm text-gray-600">
                                <span>{entry.targetType}</span>
                                <span className="block text-xs text-gray-400 break-all">{entry.targetId}</span>
                              </td>
                              <td className="px-5 py-3 text-xs text-gray-500">
                                {Object.entries(entry.metadata || {}).map(([key, value]) => `${key}: ${value}`).join(' · ') || '—'}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}

            {activeTab === 'storage' && (
              <div className="bg-white rounded-xl shadow-md p-6 space-y-6">
                <section className="rounded-lg border border-slate-200 p-5">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h2 className="text-lg font-semibold text-gray-900">Backblaze B2 connection</h2>
                      <p className="mt-1 text-sm text-gray-600">Verify the configured primary account against Backblaze using server-side credentials. No keys are displayed or sent to the browser.</p>
                    </div>
                    <button
                      type="button"
                      onClick={verifyBackblazeAccount}
                      disabled={backblazeVerifying || !currentUser || !isAdmin}
                      className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-gray-400"
                    >
                      {backblazeVerifying ? 'Verifying...' : 'Verify Backblaze credentials'}
                    </button>
                  </div>
                  {backblazeResult && (
                    <div className="mt-4 rounded-md bg-emerald-50 p-3 text-sm text-emerald-800" role="status">
                      <p className="font-semibold">Backblaze credentials verified successfully.</p>
                      <p>Account: {backblazeResult.accountId || 'b2-primary-account'} · Status: {backblazeResult.status || 'active'}</p>
                    </div>
                  )}
                  {backblazeError && <p className="mt-4 rounded-md bg-red-50 p-3 text-sm text-red-700" role="alert">{backblazeError}</p>}
                </section>
                <section className="bg-white">
                  <h2 className="text-2xl font-bold mb-2 text-gray-800">Legacy Firebase Storage</h2>
                  <p className="mb-6 text-sm text-gray-500">This browser is retained for existing Firebase files. New document uploads use the MediDocs storage regulator above and are stored only in our approved R2 or Backblaze buckets.</p>
                <div className="mb-4 flex gap-2">
                  <input
                    type="text"
                    value={storageFolder}
                    onChange={(e) => setStorageFolder(e.target.value)}
                    placeholder="Folder path (e.g., thumbnails, documents)"
                    className="flex-1 px-4 py-2 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                  <button
                    onClick={loadStorageFiles}
                    disabled={loadingStorage}
                    className="px-4 py-2 bg-emerald-600 text-white rounded-lg hover:bg-emerald-700 disabled:bg-gray-400"
                  >
                    {loadingStorage ? 'Loading...' : 'Load Files'}
                  </button>
                </div>
                <form onSubmit={handleCreateFolder} className="mb-4 flex gap-2">
                  <input
                    type="text"
                    value={newFolderName}
                    onChange={(e) => setNewFolderName(e.target.value)}
                    placeholder="New folder name"
                    className="flex-1 px-4 py-2 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                  <button
                    type="submit"
                    disabled={creatingFolder}
                    className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:bg-gray-400"
                  >
                    {creatingFolder ? 'Creating...' : 'Create Folder'}
                  </button>
                </form>
                {storageMessage && (
                  <p className={`text-sm mb-4 ${storageMessage.includes('success') || storageMessage.includes('deleted') || storageMessage.includes('created') ? 'text-green-600' : 'text-red-600'}`}>
                    {storageMessage}
                  </p>
                )}
                <div className="overflow-x-auto">
                  <table className="w-full">
                    <thead className="bg-gray-50">
                      <tr>
                        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Name</th>
                        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Path</th>
                        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Size</th>
                        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Type</th>
                        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Updated</th>
                        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-200">
                      {storageFiles.map((file, index) => (
                        <tr key={index} className="hover:bg-gray-50">
                          <td className="px-6 py-4 text-sm font-medium text-gray-900">{file.name}</td>
                          <td className="px-6 py-4 text-sm text-gray-600 max-w-xs truncate">{file.fullPath}</td>
                          <td className="px-6 py-4 text-sm text-gray-600">{file.size ? (file.size / 1024).toFixed(1) + ' KB' : 'N/A'}</td>
                          <td className="px-6 py-4 text-sm text-gray-600">{file.contentType || 'N/A'}</td>
                          <td className="px-6 py-4 text-sm text-gray-600">{file.updated ? new Date(file.updated).toLocaleString() : 'N/A'}</td>
                          <td className="px-6 py-4">
                            <div className="flex gap-2">
                              <a
                                href={file.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="px-3 py-1 bg-blue-100 text-blue-700 rounded-lg text-sm hover:bg-blue-200"
                              >
                                View
                              </a>
                              <button
                                onClick={() => handleDeleteStorageFile(file.fullPath)}
                                className="px-3 py-1 bg-red-100 text-red-700 rounded-lg text-sm hover:bg-red-200"
                              >
                                Delete
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {storageFiles.length === 0 && !loadingStorage && (
                    <div className="text-center py-12 text-gray-500">No files found in this folder</div>
                  )}
                </div>
                </section>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default AdminDashboard;
