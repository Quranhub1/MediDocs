import React, { createContext, useContext, useState, useEffect } from 'react';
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

  const requestApi = async (path, { method = 'GET', body = null, authenticated = true } = {}) => {
    const headers = { Accept: 'application/json' };
    if (body !== null) headers['Content-Type'] = 'application/json';
    if (authenticated) {
      if (!currentUser) throw new Error('Sign in is required');
      headers.Authorization = `Bearer ${await currentUser.getIdToken()}`;
    }
    const response = await fetch(path, {
      method,
      headers,
      ...(body !== null ? { body: JSON.stringify(body) } : {})
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.success) {
      throw new Error(result.error || `MediDocs API returned HTTP ${response.status}`);
    }
    return result;
  };

  useEffect(() => {
    if (isAuthenticated && currentUser) {
      void loadBookmarks();
      void loadRecentSearches();
    } else {
      setBookmarks([]);
      setRecentSearches([]);
    }
    void loadTrending();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentUser?.uid, isAuthenticated]);

  const loadBookmarks = async () => {
    if (!isAuthenticated || !currentUser) return;
    try {
      const result = await requestApi('/api/user/bookmarks');
      setBookmarks(result.data || []);
    } catch (error) {
      console.error('Error loading bookmarks from D1:', error);
    }
  };

  const loadRecentSearches = async () => {
    if (!isAuthenticated || !currentUser) return;
    try {
      const result = await requestApi('/api/user/recent-searches');
      setRecentSearches(result.data || []);
    } catch (error) {
      console.error('Error loading recent searches from D1:', error);
    }
  };

  const loadTrending = async () => {
    try {
      const result = await requestApi('/api/trending', { authenticated: false });
      setTrending(result.data || []);
    } catch (error) {
      console.error('Error loading trending resources from D1:', error);
    }
  };

  const toggleBookmark = async (document) => {
    if (!isAuthenticated || !currentUser) {
      addToast('Please login to bookmark documents', 'warning');
      return;
    }
    try {
      const existing = bookmarks.find((bookmark) => bookmark.documentId === document.id);
      if (existing) {
        await requestApi(`/api/user/bookmarks/${encodeURIComponent(existing.id)}`, { method: 'DELETE' });
        setBookmarks((previous) => previous.filter((bookmark) => bookmark.id !== existing.id));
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
          description: document.description
        };
        const result = await requestApi('/api/user/bookmarks', { method: 'POST', body: bookmark });
        setBookmarks((previous) => [
          result.bookmark || { id: result.id, ...bookmark },
          ...previous.filter((item) => item.documentId !== document.id)
        ]);
        addToast('Bookmarked!', 'success');
      }
    } catch (error) {
      console.error('Error toggling bookmark:', error);
      addToast('Failed to update bookmark', 'error');
    }
  };

  const addRecentSearch = async (searchTerm) => {
    const term = String(searchTerm || '').trim();
    if (!isAuthenticated || !currentUser || !term) return;
    try {
      const result = await requestApi('/api/user/recent-searches', {
        method: 'POST',
        body: { term }
      });
      const recent = result.item || { term, createdAt: new Date().toISOString() };
      setRecentSearches((previous) => [
        recent,
        ...previous.filter((item) => item.term !== term)
      ].slice(0, 10));
    } catch (error) {
      console.error('Error saving search to D1:', error);
    }
  };

  const clearRecentSearches = async () => {
    if (!isAuthenticated || !currentUser) return;
    try {
      await requestApi('/api/user/recent-searches', { method: 'DELETE' });
      setRecentSearches([]);
      addToast('Search history cleared', 'success');
    } catch (error) {
      console.error('Error clearing searches:', error);
    }
  };

  const isBookmarked = (documentId) => bookmarks.some((bookmark) => bookmark.documentId === documentId);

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
