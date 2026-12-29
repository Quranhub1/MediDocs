import React, { createContext, useContext, useState, useEffect } from 'react';
import { useAuth } from './AuthContext';
import { useToast } from './ToastContext';

const BookmarkContext = createContext();
export const useBookmarks = () => {
  const context = useContext(BookmarkContext);
  if (!context) throw new Error('useBookmarks must be used within a BookmarkProvider');
  return context;
};

const userDataRequest = async (currentUser, path, options = {}) => {
  if (!currentUser) throw new Error('Authentication is required');
  const token = await currentUser.getIdToken();
  const response = await fetch('/api/user-data/' + path, {
    ...options,
    headers: {
      Accept: 'application/json',
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      Authorization: 'Bearer ' + token,
      ...(options.headers || {})
    }
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result.success) throw new Error(result.error || 'Cloudflare user data request failed');
  return result;
};

export const BookmarkProvider = ({ children }) => {
  const { currentUser, isAuthenticated } = useAuth();
  const { addToast } = useToast();
  const [bookmarks, setBookmarks] = useState([]);
  const [recentSearches, setRecentSearches] = useState([]);
  const [trending, setTrending] = useState([]);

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
      const result = await userDataRequest(currentUser, 'bookmarks');
      setBookmarks(result.data || []);
    } catch (error) {
      console.error('[D1_USER_DATA] Error loading bookmarks:', error);
    }
  };

  const loadRecentSearches = async () => {
    if (!isAuthenticated || !currentUser) return;
    try {
      const result = await userDataRequest(currentUser, 'recentSearches');
      setRecentSearches(result.data || []);
    } catch (error) {
      console.error('[D1_USER_DATA] Error loading recent searches:', error);
    }
  };

  const loadTrending = async () => {
    try {
      const response = await fetch('/api/public-data/trending', { headers: { Accept: 'application/json' } });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.success) throw new Error(result.error || 'Trending resources unavailable');
      setTrending(result.data || []);
    } catch (error) {
      console.error('[D1_USER_DATA] Error loading trending:', error);
    }
  };

  const toggleBookmark = async (document) => {
    if (!isAuthenticated || !currentUser) {
      addToast('Please login to bookmark documents', 'warning');
      return;
    }
    try {
      const existing = bookmarks.find((item) => item.documentId === document.id);
      if (existing) {
        await userDataRequest(currentUser, 'bookmarks/' + encodeURIComponent(existing.id), { method: 'DELETE' });
        setBookmarks((previous) => previous.filter((item) => item.id !== existing.id));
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
          thumbnailUrl: document.thumbnailUrl || null,
          description: document.description || null
        };
        const result = await userDataRequest(currentUser, 'bookmarks', {
          method: 'POST', body: JSON.stringify(bookmark)
        });
        setBookmarks((previous) => [result.data, ...previous.filter((item) => item.documentId !== document.id)]);
        addToast('Bookmarked!', 'success');
      }
    } catch (error) {
      console.error('[D1_USER_DATA] Error toggling bookmark:', error);
      addToast('Failed to update bookmark', 'error');
    }
  };

  const addRecentSearch = async (searchTerm) => {
    if (!isAuthenticated || !currentUser || !searchTerm?.trim()) return;
    const term = searchTerm.trim();
    try {
      const result = await userDataRequest(currentUser, 'recentSearches', {
        method: 'POST', body: JSON.stringify({ term })
      });
      setRecentSearches((previous) => [result.data, ...previous.filter((item) => item.term !== term)].slice(0, 10));
    } catch (error) {
      console.error('[D1_USER_DATA] Error saving search:', error);
    }
  };

  const clearRecentSearches = async () => {
    if (!isAuthenticated || !currentUser) return;
    try {
      await userDataRequest(currentUser, 'recentSearches', { method: 'DELETE' });
      setRecentSearches([]);
      addToast('Search history cleared', 'success');
    } catch (error) {
      console.error('[D1_USER_DATA] Error clearing searches:', error);
    }
  };

  const isBookmarked = (documentId) => bookmarks.some((item) => item.documentId === documentId);
  const value = {
    bookmarks, recentSearches, trending, toggleBookmark, addRecentSearch,
    clearRecentSearches, isBookmarked, loadBookmarks, loadTrending
  };

  return <BookmarkContext.Provider value={value}>{children}</BookmarkContext.Provider>;
};

export default BookmarkContext;
