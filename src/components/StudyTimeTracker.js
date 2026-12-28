import { useEffect, useRef } from 'react';
import { useAuth } from '../context/AuthContext';

const FLUSH_INTERVAL_MS = 60000;
const MIN_TRACKED_SECONDS = 5;
const RETRY_BACKOFF_MS = 60 * 1000;

const getDateKey = (date = new Date()) => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

const formatDuration = (seconds) => {
  const safeSeconds = Math.max(0, Math.floor(Number(seconds) || 0));
  return {
    hours: Math.floor(safeSeconds / 3600),
    minutes: Math.floor((safeSeconds % 3600) / 60),
    seconds: safeSeconds % 60
  };
};

const StudyTimeTracker = () => {
  const { currentUser } = useAuth();
  const lastTickRef = useRef(null);
  const pendingSecondsRef = useRef(0);
  const minuteCarryRef = useRef(0);
  const flushingRef = useRef(false);
  const retryAfterRef = useRef(0);

  useEffect(() => {
    if (!currentUser || currentUser.isAnonymous || !currentUser.getIdToken) return undefined;

    let intervalId = null;
    let active = document.visibilityState === 'visible';
    lastTickRef.current = Date.now();
    pendingSecondsRef.current = 0;
    minuteCarryRef.current = 0;
    flushingRef.current = false;
    retryAfterRef.current = 0;

    const sessionStorageKey = `medidocs_activity_session_${currentUser.uid}`;
    const sessionId = window.crypto?.randomUUID?.() || `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
    try {
      window.sessionStorage.setItem(sessionStorageKey, sessionId);
    } catch {}

    const sendSessionActivity = async (action) => {
      try {
        const token = await currentUser.getIdToken();
        const response = await fetch('/api/activity/session', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ action, sessionId }),
          keepalive: action === 'end'
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok || result.success !== true) throw new Error(result.error || `HTTP ${response.status}`);
        return true;
      } catch (error) {
        console.error('[ACTIVITY] D1 session event failed:', action, error?.message || error);
        return false;
      }
    };

    void sendSessionActivity('start');

    const flush = async (force = false) => {
      if (flushingRef.current || !currentUser || currentUser.isAnonymous) return;
      const now = Date.now();
      if (active && lastTickRef.current) {
        pendingSecondsRef.current += Math.max(0, (now - lastTickRef.current) / 1000);
      }
      lastTickRef.current = now;

      if (Date.now() < retryAfterRef.current) return;
      const seconds = Math.min(3600, Math.floor(pendingSecondsRef.current));
      if (seconds < MIN_TRACKED_SECONDS || !force && seconds < MIN_TRACKED_SECONDS) return;

      pendingSecondsRef.current -= seconds;
      const dateKey = getDateKey(new Date(now));
      const status = active ? 'active' : 'away';
      const duration = formatDuration(seconds);
      const minutesAvailable = minuteCarryRef.current + seconds;
      const wholeMinutes = Math.floor(minutesAvailable / 60);
      const nextMinuteCarry = minutesAvailable % 60;
      flushingRef.current = true;

      try {
        const token = await currentUser.getIdToken();
        const response = await fetch('/api/study/time', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ seconds, wholeMinutes, dateKey, status }),
          keepalive: force
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok || result.success !== true) {
          const error = new Error(result.error || `HTTP ${response.status}`);
          error.status = response.status;
          throw error;
        }

        minuteCarryRef.current = nextMinuteCarry;
        retryAfterRef.current = 0;
        console.info('[STUDY TIME] D1 activity saved:', {
          uid: currentUser.uid,
          recordedSeconds: seconds,
          recordedDuration: `${duration.hours}h ${duration.minutes}m ${duration.seconds}s`,
          dateKey,
          status
        });
        window.dispatchEvent(new CustomEvent('medidocs:study-time-updated', {
          detail: { recordedSeconds: seconds, dateKey, status }
        }));
      } catch (error) {
        pendingSecondsRef.current += seconds;
        if (error?.status === 429 || error?.status >= 500) {
          retryAfterRef.current = Date.now() + RETRY_BACKOFF_MS;
        }
        console.warn('[STUDY TIME] D1 write failed; buffered time will be retried:', error?.message || error);
      } finally {
        flushingRef.current = false;
      }
    };

    const handleVisibilityChange = () => {
      const now = Date.now();
      if (active) pendingSecondsRef.current += Math.max(0, (now - (lastTickRef.current || now)) / 1000);
      active = document.visibilityState === 'visible';
      lastTickRef.current = now;
      if (!active) void flush(true);
    };

    const handleFocus = () => {
      active = true;
      lastTickRef.current = Date.now();
    };

    const handleBlur = () => {
      const now = Date.now();
      if (active) pendingSecondsRef.current += Math.max(0, (now - (lastTickRef.current || now)) / 1000);
      active = false;
      lastTickRef.current = now;
      void flush(true);
    };

    intervalId = window.setInterval(() => {
      if (active) {
        void flush(false);
        void sendSessionActivity('heartbeat');
      }
    }, FLUSH_INTERVAL_MS);

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('focus', handleFocus);
    window.addEventListener('blur', handleBlur);

    return () => {
      if (intervalId) window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('focus', handleFocus);
      window.removeEventListener('blur', handleBlur);
      void flush(true);
      void sendSessionActivity('end');
      try {
        window.sessionStorage.removeItem(sessionStorageKey);
      } catch {}
    };
  }, [currentUser]);

  return null;
};

export default StudyTimeTracker;
