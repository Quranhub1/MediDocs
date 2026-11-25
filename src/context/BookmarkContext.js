import React, { createContext, useContext, useState, useEffect } from 'react';
import { collection, doc, setDoc, deleteDoc, serverTimestamp, query, orderBy, limit, getDocs } from 'firebase/firestore';
import { db } from '../firebase';
import { useAuth } from './AuthContext';
import { useToast } from './ToastContext';

const BookmarkContext = createContext();

export const useBookmarks = () => {
  const context = useContext(BookmarkContext);
  if (!context) {
    throw new Error('useBookmarks must be used within a BookmarkProvider');
  }
  return context;
};

export const BookmarkProvider = ({ children }) => {
  const { currentUser, isAuthenticated } = useAuth();
  const { addToast } = useToast();
  const [bookmarks, setBookmarks] = useState([]);
  const [recentSearches, setRecentSearches] = useState([]);
  const [trending, setTrending] = useState([]);

  useEffect(() => {
    if (isAuthenticated && currentUser && db) {
      void loadBookmarks();
      void loadRecentSearches();
    } else {
      setBookmarks([]);
      setRecentSearches([]);
    }

    if (db) {
      void loadTrending();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentUser?.uid, isAuthenticated]);

  const loadBookmarks = async () => {
    if (!isAuthenticated || !currentUser || !db) return;
    try {
      const q = query(collection(db, 'users', currentUser.uid, 'bookmarks'), orderBy('createdAt', 'desc'), limit(100));
      const snapshot = await getDocs(q);
      setBookmarks(snapshot.docs.map(d => ({ id: d.id, ...d.data() })));
    } catch (error) {
      console.error('Error loading bookmarks:', error);
    }
  };

  const loadRecentSearches = async () => {
    if (!isAuthenticated || !currentUser || !db) return;
    try {
      const q = query(
        collection(db, 'users', currentUser.uid, 'recentSearches'),
        orderBy('createdAt', 'desc'),
        limit(10)
      );
      const snapshot = await getDocs(q);
      setRecentSearches(snapshot.docs.map((item) => ({ id: item.id, ...item.data() })));
    } catch (error) {
      console.error('Error loading recent searches:', error);
    }
  };

  const loadTrending = async () => {
    if (!db) return;
    try {
      const q = query(collection(db, 'trending'), orderBy('viewCount', 'desc'), limit(10));
      const snapshot = await getDocs(q);
      setTrending(snapshot.docs.map(d => ({ id: d.id, ...d.data() })));
    } catch (error) {
      console.error('Error loading trending:', error);
    }
  };

  const toggleBookmark = async (document) => {
    if (!isAuthenticated || !currentUser) {
      addToast('Please login to bookmark documents', 'warning');
      return;
    }
    try {
      const existing = bookmarks.find(b => b.documentId === document.id);
      if (existing) {
        await deleteDoc(doc(db, 'users', currentUser.uid, 'bookmarks', existing.id));
        setBookmarks(prev => prev.filter(b => b.id !== existing.id));
        addToast('Bookmark removed', 'info');
      } else {
        const bookmark = {
          documentId: document.id,
          title: document.title,
          courseId: document.courseId,
          semesterId: document.semesterId,
          unitId: document.unitId,
          filePath: document.filePath,
          fileUrl: document.fileUrl || document.url || null,
          fileType: document.fileType || null,
          fullPath: document.fullPath || null,
          courseName: document.courseName || document.course || null,
          unitName: document.unitName || document.unit || null,
          status: document.status || 'free',
          thumbnailUrl: document.thumbnailUrl,
          description: document.description,
          createdAt: serverTimestamp()
        };
        const bookmarkRef = doc(collection(db, 'users', currentUser.uid, 'bookmarks'));
        await setDoc(bookmarkRef, bookmark);
        setBookmarks(prev => [{ id: bookmarkRef.id, ...bookmark }, ...prev]);
        addToast('Bookmarked!', 'success');
      }
    } catch (error) {
      console.error('Error toggling bookmark:', error);
      addToast('Failed to update bookmark', 'error');
    }
  };

  const addRecentSearch = async (searchTerm) => {
    if (!isAuthenticated || !currentUser || !searchTerm.trim()) return;
    try {
      const recent = {
        term: searchTerm.trim(),
        createdAt: serverTimestamp()
      };
      const recentRef = doc(collection(db, 'users', currentUser.uid, 'recentSearches'));
      await setDoc(recentRef, recent);

      // Keep the persisted history bounded as well as the in-memory list.
      // Fetching only the newest 11 records lets us remove older entries
      // without scanning an ever-growing user subcollection.
      const historyQuery = query(
        collection(db, 'users', currentUser.uid, 'recentSearches'),
        orderBy('createdAt', 'desc'),
        limit(11)
      );
      const historySnapshot = await getDocs(historyQuery);
      await Promise.all(historySnapshot.docs.slice(10).map((item) => deleteDoc(item.ref)));

      setRecentSearches(prev => [{ id: recentRef.id, ...recent }, ...prev.filter(s => s.term !== searchTerm.trim())].slice(0, 10));
    } catch (error) {
      console.error('Error saving search:', error);
    }
  };

  const clearRecentSearches = async () => {
    if (!isAuthenticated || !currentUser) return;
    try {
      const q = query(collection(db, 'users', currentUser.uid, 'recentSearches'));
      const snapshot = await getDocs(q);
      const batch = [];
      snapshot.docs.forEach(doc => batch.push(deleteDoc(doc.ref)));
      await Promise.all(batch);
      setRecentSearches([]);
      addToast('Search history cleared', 'success');
    } catch (error) {
      console.error('Error clearing searches:', error);
    }
  };

  const isBookmarked = (documentId) => {
    return bookmarks.some(b => b.documentId === documentId);
  };

  const value = {
    bookmarks,
    recentSearches,
    trending,
    toggleBookmark,
    addRecentSearch,
    clearRecentSearches,
    isBookmarked,
    loadBookmarks,
    loadTrending
  };

  return (
    <BookmarkContext.Provider value={value}>
      {children}
    </BookmarkContext.Provider>
  );
};

export default BookmarkContext;
