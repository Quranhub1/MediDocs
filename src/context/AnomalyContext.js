import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { useAuth } from './AuthContext';
import { useToast } from './ToastContext';

const AnomalyContext = createContext();

export const useAnomaly = () => {
  const context = useContext(AnomalyContext);
  if (!context) throw new Error('useAnomaly must be used within an AnomalyProvider');
  return context;
};

const asDate = (value) => {
  if (!value) return null;
  if (typeof value?.toDate === 'function') return value.toDate();
  if (typeof value === 'object') {
    const seconds = Number(value.seconds ?? value._seconds);
    if (Number.isFinite(seconds)) return new Date(seconds * 1000);
  }
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

export const AnomalyProvider = ({ children }) => {
  const { currentUser, isAdmin } = useAuth();
  const { addToast } = useToast();
  const [alerts, setAlerts] = useState([]);
  const [auditLogs, setAuditLogs] = useState([]);
  const [userRoles, setUserRoles] = useState([]);

  const requestApi = useCallback(async (path, method = 'GET', body = null) => {
    if (!currentUser?.getIdToken) throw new Error('Sign in is required');
    const token = await currentUser.getIdToken();
    const response = await fetch(path, {
      method,
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${token}`,
        ...(body !== null ? { 'Content-Type': 'application/json' } : {})
      },
      ...(body !== null ? { body: JSON.stringify(body) } : {})
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.success) throw new Error(result.error || `Security API returned HTTP ${response.status}`);
    return result;
  }, [currentUser]);

  const loadUserRoles = useCallback(async () => {
    if (!currentUser || !isAdmin) return;
    try {
      const result = await requestApi('/api/admin/user-roles');
      setUserRoles(result.data || []);
    } catch (error) {
      console.error('[ANOMALY] D1 role list failed:', error);
    }
  }, [currentUser, isAdmin, requestApi]);

  useEffect(() => {
    if (currentUser && isAdmin) void loadUserRoles();
    else setUserRoles([]);
  }, [currentUser, isAdmin, loadUserRoles]);

  const logAnomaly = async (anomalyData) => {
    try {
      const result = await requestApi('/api/user/anomalies', 'POST', anomalyData);
      const item = { id: result.id, ...anomalyData, timestamp: new Date().toISOString() };
      setAlerts((previous) => [item, ...previous]);
      return item;
    } catch (error) {
      console.error('[ANOMALY] D1 anomaly write failed:', error);
      return null;
    }
  };

  const sendAnomalyAlert = async (emailData) => {
    try {
      await fetch('/api/notify/email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(emailData)
      });
    } catch (error) {
      console.error('Error sending anomaly alert:', error);
    }
  };

  const checkLoginAnomaly = async (email, ip, userAgent) => {
    if (!currentUser) return;
    try {
      const profileResult = await requestApi('/api/profile');
      const userData = profileResult.profile || {};
      if (profileResult.profile) {
        const lastLogin = asDate(userData.lastLoginAt || userData.lastLogin);
        const now = new Date();
        const timeDiff = lastLogin ? now.getTime() - lastLogin.getTime() : Number.POSITIVE_INFINITY;
        const isNewDevice = userData.lastUserAgent !== userAgent;
        const isNewLocation = userData.lastIP !== ip;

        if (timeDiff < 60000 && isNewDevice) {
          await logAnomaly({
            type: 'rapid_login_new_device',
            severity: 'high',
            email: currentUser.email || email,
            ip,
            userAgent,
            description: 'Multiple logins from different devices in a short time'
          });
        }

        if (isNewDevice || isNewLocation) {
          await sendAnomalyAlert({
            to: 'kaigwaakram123@gmail.com',
            subject: 'Login Anomaly Detected - MediDocs',
            message: `A login was detected from a new device or location for user: ${currentUser.email || email}`,
            eventType: 'Login Anomaly',
            userEmail: currentUser.email || email,
            userName: userData.name || 'Unknown'
          });
        }
      }

      await requestApi('/api/profile', 'PUT', {
        lastLoginAt: true,
        lastIP: String(ip || '').slice(0, 100),
        lastUserAgent: String(userAgent || '').slice(0, 300),
        incrementLoginCount: true
      });
    } catch (error) {
      console.error('Error checking D1 login anomaly:', error);
    }
  };

  const logAudit = async (action, details) => {
    if (!currentUser) return null;
    try {
      const result = await requestApi('/api/user/audit-logs', 'POST', { action, details });
      const entry = {
        id: result.id,
        userId: currentUser.uid,
        userEmail: currentUser.email,
        action,
        details,
        timestamp: new Date().toISOString()
      };
      setAuditLogs((previous) => [entry, ...previous]);
      return entry;
    } catch (error) {
      console.error('Error writing D1 audit log:', error);
      return null;
    }
  };

  const loadAuditLogs = async (limitCount = 50) => {
    if (!currentUser || !isAdmin) return;
    try {
      const result = await requestApi(`/api/admin/user-audit-logs?limit=${Math.max(1, Math.min(200, Number(limitCount) || 50))}`);
      setAuditLogs(result.data || []);
    } catch (error) {
      console.error('Error loading D1 audit logs:', error);
    }
  };

  const assignRole = async (userId, role) => {
    try {
      const result = await requestApi('/api/admin/user-roles', 'POST', { userId, role });
      setUserRoles((previous) => [result.data, ...previous]);
      addToast(`Role "${role}" assigned successfully`, 'success');
      return result.data;
    } catch (error) {
      console.error('Error assigning D1 role:', error);
      addToast('Failed to assign role', 'error');
      return null;
    }
  };

  const removeRole = async (roleId) => {
    try {
      await requestApi(`/api/admin/user-roles/${encodeURIComponent(roleId)}`, 'DELETE');
      setUserRoles((previous) => previous.filter((item) => item.id !== roleId));
      addToast('Role removed', 'success');
      return true;
    } catch (error) {
      console.error('Error removing D1 role:', error);
      return false;
    }
  };

  const value = {
    alerts,
    auditLogs,
    userRoles,
    checkLoginAnomaly,
    logAnomaly,
    sendAnomalyAlert,
    logAudit,
    loadAuditLogs,
    assignRole,
    removeRole
  };

  return <AnomalyContext.Provider value={value}>{children}</AnomalyContext.Provider>;
};

export default AnomalyContext;
