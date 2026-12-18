import { useState, useEffect, useCallback } from 'react';

const STORAGE_KEY = 'medidocs_viewed_docs';
const FREE_VIEW_LIMIT = 3;

// Firestore Timestamp values must be converted with toDate(); passing a
// Timestamp directly to Date() can produce an invalid date and incorrectly
// classify an approved subscriber as a free user.
const toDate = (value) => {
  if (!value) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value?.toDate === 'function') {
    const date = value.toDate();
    return date instanceof Date && !Number.isNaN(date.getTime()) ? date : null;
  }
  if (typeof value === 'object' && typeof value.seconds === 'number') {
    const date = new Date(value.seconds * 1000);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  if (typeof value === 'number') {
    const date = new Date(value < 1e12 ? value * 1000 : value);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

const readViewed = () => {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

const writeViewed = (ids) => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(ids.slice(-50)));
  } catch {}
};

// Tracks how many distinct free documents a user has opened.
// Subscribers (active, non-expired) bypass the limit.
export const useViewLimit = (userProfile) => {
  const [viewedIds, setViewedIds] = useState([]);
  const expiryDate = toDate(userProfile?.subscriptionExpiry);

  const isSubscriber = !!(
    userProfile &&
    !userProfile.banned &&
    userProfile.subscriptionApproved === true &&
    userProfile.subscriptionStatus === 'active' &&
    (!userProfile.subscriptionExpiry || (expiryDate && expiryDate.getTime() > Date.now()))
  );

  useEffect(() => {
    if (isSubscriber) {
      setViewedIds([]);
    } else {
      setViewedIds(readViewed());
    }
  }, [isSubscriber]);

  const viewedCount = viewedIds.length;
  const limitReached = !isSubscriber && viewedCount >= FREE_VIEW_LIMIT;

  const hasViewed = useCallback((docId) => viewedIds.includes(docId), [viewedIds]);

  const recordView = useCallback((docId) => {
    if (!docId || isSubscriber) return false;
    let added = false;
    setViewedIds((prev) => {
      if (prev.includes(docId)) return prev;
      added = true;
      const next = [...prev, docId];
      writeViewed(next);
      return next;
    });
    return added;
  }, [isSubscriber]);

  return { viewedCount, limitReached, hasViewed, recordView, isSubscriber, FREE_VIEW_LIMIT };
};

export { FREE_VIEW_LIMIT };
