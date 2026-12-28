'use strict';

const crypto = require('crypto');

module.exports = function registerAnomalyRoutes(app, d1Client, authenticateUserRequest, authenticateAdminRequest) {
  const userActor = async (req, res) => {
    const actor = await authenticateUserRequest(req, res);
    if (!actor) return null;
    if (actor.firebase?.sign_in_provider === 'anonymous') {
      res.status(403).json({ success: false, error: 'A registered account is required' });
      return null;
    }
    return actor;
  };

  app.get('/api/admin/user-roles', async (req, res) => {
    try {
      const actor = await authenticateAdminRequest(req, res);
      if (!actor) return;
      const result = await d1Client.listDocuments('userRoles', '', 1000);
      const data = (result.documents || []).map((item) => ({ id: item.id, ...(item.data || {}) }))
        .sort((a, b) => new Date(b.assignedAt || 0).getTime() - new Date(a.assignedAt || 0).getTime());
      return res.json({ success: true, data });
    } catch (error) {
      console.error('[ANOMALY] D1 role list failed:', error?.message || error);
      return res.status(503).json({ success: false, error: 'Unable to load user roles', data: [] });
    }
  });

  app.post('/api/admin/user-roles', async (req, res) => {
    try {
      const actor = await authenticateAdminRequest(req, res);
      if (!actor) return;
      const userId = String(req.body?.userId || '');
      const role = String(req.body?.role || '').trim().slice(0, 80);
      if (!/^[A-Za-z0-9:_-]{1,160}$/.test(userId) || !role) {
        return res.status(400).json({ success: false, error: 'A valid user and role are required' });
      }
      const id = crypto.randomUUID();
      const data = { userId, role, assignedBy: actor.email || 'admin', assignedAt: new Date().toISOString() };
      await d1Client.writeDocument('userRoles/' + id, data, false);
      return res.status(201).json({ success: true, data: { id, ...data } });
    } catch (error) {
      console.error('[ANOMALY] D1 role create failed:', error?.message || error);
      return res.status(503).json({ success: false, error: 'Unable to assign user role' });
    }
  });

  app.delete('/api/admin/user-roles/:roleId', async (req, res) => {
    try {
      const actor = await authenticateAdminRequest(req, res);
      if (!actor) return;
      const roleId = String(req.params.roleId || '');
      if (!/^[A-Za-z0-9_-]{1,180}$/.test(roleId)) return res.status(400).json({ success: false, error: 'Invalid role ID' });
      const result = await d1Client.deleteDocument('userRoles/' + roleId);
      return res.json({ success: true, deleted: result.deleted || 0 });
    } catch (error) {
      console.error('[ANOMALY] D1 role delete failed:', error?.message || error);
      return res.status(503).json({ success: false, error: 'Unable to remove user role' });
    }
  });

  app.post('/api/user/anomalies', async (req, res) => {
    try {
      const actor = await userActor(req, res);
      if (!actor) return;
      const type = String(req.body?.type || '').slice(0, 80);
      const severity = ['low', 'medium', 'high', 'critical'].includes(req.body?.severity) ? req.body.severity : 'low';
      const description = String(req.body?.description || '').slice(0, 1000);
      if (!type || !description) return res.status(400).json({ success: false, error: 'Anomaly type and description are required' });
      const id = crypto.randomUUID();
      const data = {
        type,
        severity,
        description,
        userId: actor.uid,
        email: String(actor.email || '').slice(0, 254),
        ip: String(req.body?.ip || req.ip || '').slice(0, 100),
        userAgent: String(req.body?.userAgent || req.headers['user-agent'] || '').slice(0, 300),
        timestamp: new Date().toISOString()
      };
      await d1Client.writeDocument('anomalies/' + id, data, false);
      return res.status(201).json({ success: true, id });
    } catch (error) {
      console.error('[ANOMALY] D1 anomaly write failed:', error?.message || error);
      return res.status(503).json({ success: false, error: 'Unable to log security anomaly' });
    }
  });

  app.post('/api/user/audit-logs', async (req, res) => {
    try {
      const actor = await userActor(req, res);
      if (!actor) return;
      const action = String(req.body?.action || '').slice(0, 120);
      if (!action) return res.status(400).json({ success: false, error: 'Audit action is required' });
      const id = crypto.randomUUID();
      const data = {
        userId: actor.uid,
        userEmail: String(actor.email || '').slice(0, 254),
        action,
        details: req.body?.details ?? null,
        timestamp: new Date().toISOString()
      };
      if (JSON.stringify(data).length > 20000) return res.status(400).json({ success: false, error: 'Audit details are too large' });
      await d1Client.writeDocument('auditLog/' + id, data, false);
      return res.status(201).json({ success: true, id });
    } catch (error) {
      console.error('[ANOMALY] D1 audit write failed:', error?.message || error);
      return res.status(503).json({ success: false, error: 'Unable to write audit log' });
    }
  });

  app.get('/api/admin/user-audit-logs', async (req, res) => {
    try {
      const actor = await authenticateAdminRequest(req, res);
      if (!actor) return;
      const limit = Math.max(1, Math.min(200, Number(req.query.limit) || 50));
      const result = await d1Client.listDocuments('auditLog', '', limit);
      const data = (result.documents || []).map((item) => ({ id: item.id, ...(item.data || {}) }))
        .sort((a, b) => new Date(b.timestamp || 0).getTime() - new Date(a.timestamp || 0).getTime());
      return res.json({ success: true, data });
    } catch (error) {
      console.error('[ANOMALY] D1 audit list failed:', error?.message || error);
      return res.status(503).json({ success: false, error: 'Unable to load audit history', data: [] });
    }
  });
};
