import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  approveUserSubscription,
  uploadThumbnail,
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
  const [addingDoc, setAddingDoc] = useState(false);
  const [thumbnailPreview, setThumbnailPreview] = useState('');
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
  const [storageRegistry, setStorageRegistry] = useState({ accounts: [], buckets: [] });
  const [storageRegistryLoading, setStorageRegistryLoading] = useState(false);
  const [storageAccountForm, setStorageAccountForm] = useState({
    provider: 'backblaze-b2', label: '', accountEmail: '', bucketName: '', endpoint: 'https://s3.us-east-005.backblazeb2.com',
    region: 'us-east-005', capacityGb: '10', keyId: '', applicationKey: ''
  });
  const [storageAccountSaving, setStorageAccountSaving] = useState(false);
  const [storageUploadFile, setStorageUploadFile] = useState(null);
  const [storageUploadPath, setStorageUploadPath] = useState('');
  const [storageUploadBucket, setStorageUploadBucket] = useState('');
  const [storageUploadBusy, setStorageUploadBusy] = useState(false);
  const [storageFiles, setStorageFiles] = useState([]);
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

  const loadStorageRegistry = useCallback(async () => {
    if (!currentUser) return;
    setStorageRegistryLoading(true);
    try {
      const token = await currentUser.getIdToken();
      const response = await fetch('/api/admin/storage/registry', { headers: { Authorization: 'Bearer ' + token } });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.success) throw new Error(result.error || 'Storage registry unavailable.');
      setStorageRegistry({ accounts: result.accounts || [], buckets: result.buckets || [] });
    } catch (error) {
      setStorageMessage(error?.message || 'Unable to load storage registry.');
    } finally {
      setStorageRegistryLoading(false);
    }
  }, [currentUser]);

  useEffect(() => {
    if (activeTab === 'storage' && isAdmin) void loadStorageRegistry();
  }, [activeTab, isAdmin, loadStorageRegistry]);

  const handleVerifyStorageAccount = async (accountId) => {
    if (!currentUser) return;
    setStorageMessage('Verifying storage credentials…');
    try {
      const token = await currentUser.getIdToken();
      const response = await fetch('/api/admin/storage/accounts/' + encodeURIComponent(accountId) + '/verify', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token }
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.success) throw new Error(result.error || 'Storage verification failed.');
      setStorageMessage('Storage account verified and activated.');
      await loadStorageRegistry();
    } catch (error) {
      setStorageMessage(error?.message || 'Storage verification failed.');
      await loadStorageRegistry();
    }
  };

  const handleRegisterStorageAccount = async (event) => {
    event.preventDefault();
    if (!currentUser) return;
    setStorageAccountSaving(true);
    setStorageMessage('');
    try {
      const token = await currentUser.getIdToken();
      const payload = {
        ...storageAccountForm,
        capacityBytes: Math.floor(Number(storageAccountForm.capacityGb) * 1024 * 1024 * 1024)
      };
      delete payload.capacityGb;
      const response = await fetch('/api/admin/storage/accounts', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.success) throw new Error(result.error || 'Account registration failed.');
      setStorageAccountForm((value) => ({ ...value, label: '', accountEmail: '', bucketName: '', keyId: '', applicationKey: '' }));
      const verifyResponse = await fetch('/api/admin/storage/accounts/' + encodeURIComponent(result.account.id) + '/verify', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token }
      });
      const verifyResult = await verifyResponse.json().catch(() => ({}));
      if (!verifyResponse.ok || !verifyResult.success) {
        setStorageMessage('Account saved but not activated: ' + (verifyResult.error || 'verification failed.'));
      } else {
        setStorageMessage('Account credentials verified. Bucket is active and available to the allocator.');
      }
      await loadStorageRegistry();
    } catch (error) {
      setStorageMessage(error?.message || 'Storage account registration failed.');
    } finally {
      setStorageAccountSaving(false);
    }
  };

  const handleMultiStorageUpload = async (event) => {
    event.preventDefault();
    if (!currentUser || !storageUploadFile || !storageUploadPath.trim()) {
      setStorageMessage('Choose a file and enter the existing MediDocs document path.');
      return;
    }
    setStorageUploadBusy(true);
    setStorageMessage('');
    try {
      const token = await currentUser.getIdToken();
      const params = new URLSearchParams({
        documentPath: storageUploadPath.trim(),
        fileName: storageUploadFile.name
      });
      if (storageUploadBucket) params.set('bucketId', storageUploadBucket);
      const response = await fetch('/api/admin/documents/storage?' + params.toString(), {
        method: 'PUT',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/octet-stream' },
        body: storageUploadFile
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.success) throw new Error(result.error || 'Document upload failed.');
      setStorageMessage('Document uploaded and linked to ' + (result.storageBucketId || 'the selected storage bucket') + '.');
      setStorageUploadFile(null);
      const input = document.getElementById('medidocs-multi-storage-file');
      if (input) input.value = '';
      await loadStorageRegistry();
    } catch (error) {
      setStorageMessage(error?.message || 'Document upload failed.');
    } finally {
      setStorageUploadBusy(false);
    }
  };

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
      await updateDoc(docRef(db, docPath), {
        title: editDocForm.title.trim(),
        fileUrl: editDocForm.filePath.trim(),
        filePath: editDocForm.filePath.trim(),
        thumbnailUrl: editDocForm.thumbnailUrl || '',
        description: editDocForm.description || '',
        time: editDocForm.time,
        status: editDocForm.status
      });
      await recordAdminAuditEvent('document.updated', 'document', docPath, { title: editDocForm.title.trim(), status: editDocForm.status });
      setDocuments((items) => items.map((item) => item.id === editingDocument.id && item.fullPath === docPath ? {
        ...item,
        title: editDocForm.title.trim(),
        fileUrl: editDocForm.filePath.trim(),
        filePath: editDocForm.filePath.trim(),
        thumbnailUrl: editDocForm.thumbnailUrl || '',
        description: editDocForm.description || '',
        time: editDocForm.time,
        status: editDocForm.status
      } : item));
      setEditingDocument(null);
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
      alert('Failed to update document: ' + error.message);
    } finally {
      setUpdatingDocument(false);
    }
  };

  const handleThumbnailChange = (e) => {
    const file = e.target.files[0];
    if (file) {
      setNewDoc({ ...newDoc, thumbnailFile: file });
      const reader = new FileReader();
      reader.onloadend = () => {
        setThumbnailPreview(reader.result);
      };
      reader.readAsDataURL(file);
    }
  };

  const addDocument = async (e) => {
    e.preventDefault();

    if (!newDoc.title.trim() || !newDoc.courseId || !newDoc.semesterId || !newDoc.unitId) {
      alert('Please provide a title and select Course, Semester, and Unit');
      return;
    }

    setAddingDoc(true);
    try {
      let fileUrl = (newDoc.fileUrl || newDoc.filePath || '').trim();

      if (newDoc.documentFile) {
        if (newDoc.documentFile.size > 25 * 1024 * 1024) {
          throw new Error('The current storage gateway upload limit is 25 MiB per file.');
        }
        // The document record is created first, then its binary is sent through
        // the administrator-only multi-bucket storage allocator below.
        fileUrl = '';
      }

      if (!fileUrl && !newDoc.documentFile) {
        throw new Error('Provide a document URL or choose a document file to upload');
      }

      if (fileUrl) {
        try {
          const parsed = new URL(fileUrl);
          if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error();
        } catch {
          throw new Error('Document URL must be a valid http(s) URL');
        }
      }

      let thumbnailUrl = newDoc.thumbnailUrl;

      if (newDoc.thumbnailFile) {
        const uploadResult = await uploadThumbnail(newDoc.thumbnailFile);
        if (uploadResult.success) {
          thumbnailUrl = uploadResult.url;
        }
      } else if (!thumbnailUrl) {
        // Auto-generate a thumbnail for documents without one
        try {
          const thumbResult = await generateThumbnail(newDoc.documentFile, {
            title: newDoc.title.trim(),
            courseId: newDoc.courseId,
          });
          if (thumbResult.success && thumbResult.file) {
            const uploadResult = await uploadThumbnail(thumbResult.file);
            if (uploadResult.success) {
              thumbnailUrl = uploadResult.url;
            }
          }
        } catch (thumbError) {
          console.warn('[AdminDashboard] Auto-thumbnail generation failed:', thumbError);
        }
      }

      const documentsRef = collection(db, `RESOURCES_STUDYPEDIA/${newDoc.courseId}/semesters/${newDoc.semesterId}/courseunits/${newDoc.unitId}/documents`);

      const documentData = {
        title: newDoc.title.trim(),
        fileUrl,
        filePath: fileUrl,
        thumbnailUrl: thumbnailUrl || '',
        description: newDoc.description.trim(),
        time: newDoc.time,
        status: newDoc.status,
        createdAt: serverTimestamp()
      };

      console.info('[AdminDashboard] adding document', {
        courseId: newDoc.courseId,
        semesterId: newDoc.semesterId,
        unitId: newDoc.unitId,
        title: documentData.title,
        fileUrl,
        uploadedFile: Boolean(newDoc.documentFile)
      });

      const createdDocument = await addDoc(documentsRef, documentData);
      if (newDoc.documentFile) {
        try {
          const token = await currentUser.getIdToken();
          const params = new URLSearchParams({
            documentPath: createdDocument.path,
            fileName: newDoc.documentFile.name
          });
          const response = await fetch('/api/admin/documents/storage?' + params.toString(), {
            method: 'PUT',
            headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/octet-stream' },
            body: newDoc.documentFile
          });
          const result = await response.json().catch(() => ({}));
          if (!response.ok || !result.success) throw new Error(result.error || 'Multi-bucket document upload failed.');
        } catch (uploadError) {
          await deleteDoc(createdDocument);
          throw uploadError;
        }
      }
      await recordAdminAuditEvent('document.created', 'document', createdDocument.id, { courseId: newDoc.courseId, semesterId: newDoc.semesterId, unitId: newDoc.unitId, title: documentData.title, status: documentData.status, storage: newDoc.documentFile ? 'multi-account' : 'external-url' });

      alert('Document added successfully!');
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
      setThumbnailPreview('');
      handleTabChange('documents');
      loadData();
    } catch (error) {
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

  const visibleSemesters = semesters.filter((item) => item.courseId === newDoc.courseId);
  const visibleUnits = units.filter((item) =>
    item.courseId === newDoc.courseId && item.semesterId === newDoc.semesterId
  );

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

                <div className="bg-white rounded-xl shadow-md p-6 border border-emerald-100">
                  <h3 className="text-lg font-semibold text-gray-900 mb-2">Add Document Entry</h3>
                  <p className="text-sm text-gray-500 mb-6">Create a Firestore document entry. You can paste a hosted URL or upload the file to Firebase Storage.</p>
                  <form onSubmit={addDocument} className="space-y-5">
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-2">Title *</label>
                        <input type="text" value={newDoc.title} onChange={(e) => setNewDoc({ ...newDoc, title: e.target.value })} className="w-full px-4 py-2 border border-gray-200 rounded-lg" placeholder="e.g. Anatomy Lecture Notes" required />
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-2">Document URL</label>
                        <input type="url" value={newDoc.fileUrl || newDoc.filePath} onChange={(e) => setNewDoc({ ...newDoc, fileUrl: e.target.value, filePath: e.target.value })} className="w-full px-4 py-2 border border-gray-200 rounded-lg" placeholder="https://..." />
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-2">Or upload document</label>
                        <input ref={fileInputRef} type="file" accept=".pdf,.doc,.docx,.ppt,.pptx,.xls,.xlsx,.jpg,.jpeg,.png,.gif,.webp,.mp4,.webm" onChange={(e) => setNewDoc({ ...newDoc, documentFile: e.target.files?.[0] || null })} className="w-full text-sm" />
                        <label className="block mt-3 text-sm font-medium text-gray-700">Optional thumbnail image</label>
                        <input type="file" accept="image/*" onChange={handleThumbnailChange} className="w-full text-sm mt-1" />
                        {thumbnailPreview && <img src={thumbnailPreview} alt="Thumbnail preview" className="mt-2 h-24 w-36 rounded-lg object-cover border" />}
                        <p className="text-xs text-gray-500 mt-1">If a file is selected, it will be uploaded and its Storage URL will be saved automatically.</p>
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-2">Thumbnail URL</label>
                        <input type="url" value={newDoc.thumbnailUrl} onChange={(e) => setNewDoc({ ...newDoc, thumbnailUrl: e.target.value })} className="w-full px-4 py-2 border border-gray-200 rounded-lg" placeholder="Optional https://..." />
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
                    </div>
                    <div className="flex items-center gap-3">
                      <button type="submit" disabled={addingDoc} className="px-6 py-3 bg-emerald-600 text-white rounded-xl font-medium hover:bg-emerald-700 disabled:bg-gray-400">
                        {addingDoc ? 'Saving Document...' : 'Add Document to Firestore'}
                      </button>
                      {newDoc.documentFile && <span className="text-sm text-gray-600 truncate">{newDoc.documentFile.name}</span>}
                    </div>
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
                        <div>
                          <label className="block text-sm font-medium text-gray-700 mb-2">File Path (URL)</label>
                          <input type="text" value={editDocForm.filePath} onChange={(e) => setEditDocForm({ ...editDocForm, filePath: e.target.value })} className="w-full px-4 py-2 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500" required />
                        </div>
                        <div>
                          <label className="block text-sm font-medium text-gray-700 mb-2">Thumbnail URL</label>
                          <input type="text" value={editDocForm.thumbnailUrl} onChange={(e) => setEditDocForm({ ...editDocForm, thumbnailUrl: e.target.value })} className="w-full px-4 py-2 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500" />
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
                          {updatingDocument ? 'Updating...' : 'Update Document'}
                        </button>
                        <button type="button" onClick={() => { setEditingDocument(null); setEditDocForm({ title: '', filePath: '', thumbnailUrl: '', description: '', time: 'normal', status: 'free', courseId: '', semesterId: '', unitId: '' }); }} className="px-6 py-3 bg-gray-200 text-gray-700 rounded-xl font-medium hover:bg-gray-300 transition-colors">Cancel</button>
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
              <div className="space-y-6">
                <section className="bg-white rounded-xl shadow-md p-6">
                  <div className="flex items-center justify-between gap-3 mb-4">
                    <div>
                      <h2 className="text-xl font-bold text-gray-800">MediDocs Storage Accounts</h2>
                      <p className="text-sm text-gray-500">Cloudflare R2 is pre-registered. Add additional authorized Backblaze B2 accounts and buckets here. Credentials are encrypted server-side and never displayed again.</p>
                    </div>
                    <button onClick={loadStorageRegistry} disabled={storageRegistryLoading} className="px-3 py-2 border rounded-lg text-sm">
                      {storageRegistryLoading ? 'Refreshing…' : 'Refresh'}
                    </button>
                  </div>
                  {(() => {
                    const archived = storageRegistry.buckets.reduce((sum, bucket) => sum + Number(bucket.used_bytes || 0), 0);
                    const capacity = storageRegistry.buckets.reduce((sum, bucket) => sum + Number(bucket.capacity_bytes || 0), 0);
                    const goal = 100 * 1024 * 1024 * 1024;
                    const progress = Math.min(100, (archived / goal) * 100);
                    const gb = (value) => (value / (1024 ** 3)).toFixed(2);
                    return (
                      <div className="mb-5 rounded-lg border border-gray-200 p-4">
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-sm">
                          <div><span className="block text-gray-500">Archived</span><strong className="text-lg">{gb(archived)} GB</strong></div>
                          <div><span className="block text-gray-500">Registered capacity</span><strong className="text-lg">{gb(capacity)} GB</strong></div>
                          <div><span className="block text-gray-500">100 GB archive goal</span><strong className="text-lg">{progress.toFixed(2)}%</strong></div>
                        </div>
                        <div className="mt-3 h-2 rounded-full bg-gray-100 overflow-hidden"><div className="h-full bg-emerald-600" style={{ width: progress + '%' }} /></div>
                        <p className="mt-2 text-xs text-gray-500">Capacity remaining in registered buckets: {gb(Math.max(0, capacity - archived))} GB. The 100 GB goal is an archive target, not a promise of free provider capacity.</p>
                      </div>
                    );
                  })()}
                  <form onSubmit={handleRegisterStorageAccount} className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <select value={storageAccountForm.provider} onChange={(e) => setStorageAccountForm((v) => ({ ...v, provider: e.target.value }))} className="px-3 py-2 border rounded-lg">
                      <option value="backblaze-b2">Backblaze B2</option>
                    </select>
                    <input required value={storageAccountForm.label} onChange={(e) => setStorageAccountForm((v) => ({ ...v, label: e.target.value }))} placeholder="Account label (e.g. Archive account 2)" className="px-3 py-2 border rounded-lg" />
                    <input required value={storageAccountForm.bucketName} onChange={(e) => setStorageAccountForm((v) => ({ ...v, bucketName: e.target.value }))} placeholder="Bucket name" className="px-3 py-2 border rounded-lg" />
                    <input required type="number" min="0.1" max="9.5" step="0.1" value={storageAccountForm.capacityGb} onChange={(e) => setStorageAccountForm((v) => ({ ...v, capacityGb: e.target.value }))} placeholder="Capacity in GB" className="px-3 py-2 border rounded-lg" />
                    {storageAccountForm.provider === 'backblaze-b2' && (
                      <>
                        <input required type="email" value={storageAccountForm.accountEmail} onChange={(e) => setStorageAccountForm((v) => ({ ...v, accountEmail: e.target.value }))} placeholder="Backblaze account owner email" className="px-3 py-2 border rounded-lg" />
                        <input required value={storageAccountForm.endpoint} onChange={(e) => setStorageAccountForm((v) => ({ ...v, endpoint: e.target.value }))} placeholder="S3 endpoint" className="px-3 py-2 border rounded-lg" />
                        <input required value={storageAccountForm.region} onChange={(e) => setStorageAccountForm((v) => ({ ...v, region: e.target.value }))} placeholder="Region (e.g. us-east-005)" className="px-3 py-2 border rounded-lg" />
                        <input required value={storageAccountForm.keyId} onChange={(e) => setStorageAccountForm((v) => ({ ...v, keyId: e.target.value }))} placeholder="Backblaze Key ID" className="px-3 py-2 border rounded-lg" autoComplete="off" />
                        <input required type="password" value={storageAccountForm.applicationKey} onChange={(e) => setStorageAccountForm((v) => ({ ...v, applicationKey: e.target.value }))} placeholder="Backblaze Application Key" className="px-3 py-2 border rounded-lg" autoComplete="new-password" />
                      </>
                    )}
                    <button type="submit" disabled={storageAccountSaving} className="md:col-span-2 px-4 py-3 bg-emerald-600 text-white rounded-lg disabled:opacity-50">
                      {storageAccountSaving ? 'Registering securely…' : 'Register account and bucket'}
                    </button>
                  </form>
                  <p className="text-xs text-amber-700 mt-3">Use a bucket-scoped key with only the permissions MediDocs requires. Never reuse a master account key. Registration is unavailable until the storage vault secret and D1 migration are configured.</p>
                </section>

                <section className="bg-white rounded-xl shadow-md p-6">
                  <h3 className="text-lg font-semibold mb-3">Registered storage ledger</h3>
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead><tr className="text-left bg-gray-50"><th className="p-3">Provider / account</th><th className="p-3">Bucket</th><th className="p-3">Capacity</th><th className="p-3">Used</th><th className="p-3">Status</th></tr></thead>
                      <tbody className="divide-y">
                        {storageRegistry.buckets.map((bucket) => {
                          const account = storageRegistry.accounts.find((item) => item.id === bucket.account_id);
                          const gb = (value) => (Number(value || 0) / (1024 ** 3)).toFixed(2) + ' GB';
                          return <tr key={bucket.id}>
                            <td className="p-3">{account?.provider || 'Unknown'}<span className="block text-xs text-gray-500">{account?.label || bucket.account_id}</span>{account?.account_email && <span className="block text-xs text-gray-400">{account.account_email}</span>}</td>
                            <td className="p-3">{bucket.bucket_name}</td>
                            <td className="p-3">{gb(bucket.capacity_bytes)}</td>
                            <td className="p-3">{gb(bucket.used_bytes)} <span className="text-gray-400">+ {gb(bucket.reserved_bytes)} reserved</span></td>
                            <td className="p-3">
                              {Number(bucket.enabled) ? account?.status || 'enabled' : 'disabled'}
                              {account && account.status !== 'active' && <button type="button" onClick={() => handleVerifyStorageAccount(account.id)} className="ml-2 text-blue-700 underline">Verify</button>}
                            </td>
                          </tr>;
                        })}
                      </tbody>
                    </table>
                    {storageRegistry.buckets.length === 0 && <p className="py-6 text-center text-gray-500">No registered buckets yet. The initial R2 and B2 entries will be seeded after the D1 migration is applied.</p>}
                  </div>
                </section>

                <section className="bg-white rounded-xl shadow-md p-6">
                  <h3 className="text-lg font-semibold mb-2">Upload a document directly to storage</h3>
                  <p className="text-sm text-gray-500 mb-4">Attach a file to an existing course document record. Leave the bucket selector on Automatic to let MediDocs choose a bucket with enough registered free capacity.</p>
                  <form onSubmit={handleMultiStorageUpload} className="space-y-3">
                    <input required value={storageUploadPath} onChange={(e) => setStorageUploadPath(e.target.value)} placeholder="RESOURCES_STUDYPEDIA/{course}/semesters/{semester}/courseunits/{unit}/documents/{document}" className="w-full px-3 py-2 border rounded-lg" />
                    <select value={storageUploadBucket} onChange={(e) => setStorageUploadBucket(e.target.value)} className="w-full px-3 py-2 border rounded-lg">
                      <option value="">Automatic bucket allocation</option>
                      {storageRegistry.buckets.filter((bucket) => Number(bucket.enabled) === 1).map((bucket) => <option key={bucket.id} value={bucket.id}>{bucket.bucket_name} · {storageRegistry.accounts.find((account) => account.id === bucket.account_id)?.label || 'Storage account'}</option>)}
                    </select>
                    <input id="medidocs-multi-storage-file" type="file" required onChange={(e) => setStorageUploadFile(e.target.files?.[0] || null)} className="w-full text-sm" />
                    <button type="submit" disabled={storageUploadBusy} className="px-5 py-3 bg-blue-600 text-white rounded-lg disabled:opacity-50">{storageUploadBusy ? 'Uploading and verifying…' : 'Upload and archive document'}</button>
                  </form>
                </section>

                <section className="bg-white rounded-xl shadow-md p-6">
                  <h3 className="text-lg font-semibold mb-4">Legacy Firebase Storage browser</h3>
                  <div className="mb-4 flex gap-2">
                    <input type="text" value={storageFolder} onChange={(e) => setStorageFolder(e.target.value)} placeholder="Folder path (e.g., thumbnails, documents)" className="flex-1 px-4 py-2 border rounded-lg" />
                    <button onClick={loadStorageFiles} disabled={loadingStorage} className="px-4 py-2 bg-emerald-600 text-white rounded-lg">{loadingStorage ? 'Loading...' : 'Load Files'}</button>
                  </div>
                  <form onSubmit={handleCreateFolder} className="mb-4 flex gap-2">
                    <input type="text" value={newFolderName} onChange={(e) => setNewFolderName(e.target.value)} placeholder="New Firebase Storage folder" className="flex-1 px-4 py-2 border rounded-lg" />
                    <button type="submit" disabled={creatingFolder} className="px-4 py-2 bg-blue-600 text-white rounded-lg">{creatingFolder ? 'Creating…' : 'Create Folder'}</button>
                  </form>
                  {storageMessage && <p className="text-sm mb-3 text-blue-700">{storageMessage}</p>}
                  <div className="overflow-x-auto">
                    <table className="w-full"><thead className="bg-gray-50"><tr><th className="px-4 py-3 text-left">Name</th><th className="px-4 py-3 text-left">Path</th><th className="px-4 py-3 text-left">Size</th><th className="px-4 py-3 text-left">Actions</th></tr></thead>
                      <tbody className="divide-y">{storageFiles.map((file, index) => <tr key={index}><td className="px-4 py-3">{file.name}</td><td className="px-4 py-3">{file.fullPath}</td><td className="px-4 py-3">{file.size ? (file.size / 1024).toFixed(1) + ' KB' : 'N/A'}</td><td className="px-4 py-3"><div className="flex gap-3"><a href={file.url} target="_blank" rel="noopener noreferrer" className="text-blue-700">View</a><button type="button" onClick={() => handleDeleteStorageFile(file.fullPath)} className="text-red-700">Delete</button></div></td></tr>)}</tbody>
                    </table>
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
