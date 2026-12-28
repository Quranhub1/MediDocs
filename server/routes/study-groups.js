'use strict';

const crypto = require('crypto');

const toItem = (item) => ({ id: item.id, ...(item.data || {}), fullPath: item.path });

module.exports = function registerStudyGroupRoutes(app, d1Client, authenticateUserRequest) {
  const actorFor = async (req, res) => {
    const actor = await authenticateUserRequest(req, res);
    if (!actor) return null;
    if (actor.firebase?.sign_in_provider === 'anonymous') {
      res.status(403).json({ success: false, error: 'Sign in to use study groups' });
      return null;
    }
    return actor;
  };

  const getMemberGroup = async (groupId, uid) => {
    const result = await d1Client.getDocument('studyGroups/' + groupId);
    const group = result?.document;
    if (!group || !Array.isArray(group.data?.memberIds) || !group.data.memberIds.includes(uid)) return null;
    return toItem(group);
  };

  app.get('/api/study-groups', async (req, res) => {
    try {
      const actor = await actorFor(req, res);
      if (!actor) return;
      const result = await d1Client.listDocuments('studyGroups', '', 1000);
      const groups = (result.documents || []).map(toItem)
        .filter((group) => Array.isArray(group.memberIds) && group.memberIds.includes(actor.uid))
        .sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime())
        .slice(0, 50);
      return res.json({ success: true, data: groups });
    } catch (error) {
      console.error('[STUDY_GROUPS] D1 group list failed:', error?.message || error);
      return res.status(503).json({ success: false, error: 'Unable to load study groups', data: [] });
    }
  });

  app.post('/api/study-groups', async (req, res) => {
    try {
      const actor = await actorFor(req, res);
      if (!actor) return;
      const name = String(req.body?.name || '').trim().slice(0, 80);
      if (!name) return res.status(400).json({ success: false, error: 'Group name is required' });
      const id = crypto.randomUUID();
      const group = {
        name,
        ownerId: actor.uid,
        memberIds: [actor.uid],
        createdAt: new Date().toISOString()
      };
      await d1Client.writeDocument('studyGroups/' + id, group);
      return res.status(201).json({ success: true, data: { id, ...group } });
    } catch (error) {
      console.error('[STUDY_GROUPS] D1 group create failed:', error?.message || error);
      return res.status(503).json({ success: false, error: 'Unable to create study group' });
    }
  });

  app.get('/api/study-groups/:groupId/messages', async (req, res) => {
    try {
      const actor = await actorFor(req, res);
      if (!actor) return;
      const groupId = String(req.params.groupId || '');
      if (!/^[A-Za-z0-9_-]{1,180}$/.test(groupId)) return res.status(400).json({ success: false, error: 'Invalid group ID' });
      const group = await getMemberGroup(groupId, actor.uid);
      if (!group) return res.status(404).json({ success: false, error: 'Study group not found' });
      const result = await d1Client.listDocuments('messages', 'studyGroups/' + groupId, 1000);
      const messages = (result.documents || []).map(toItem)
        .sort((a, b) => new Date(a.createdAt || 0).getTime() - new Date(b.createdAt || 0).getTime())
        .slice(-50);
      return res.json({ success: true, data: messages });
    } catch (error) {
      console.error('[STUDY_GROUPS] D1 message read failed:', error?.message || error);
      return res.status(503).json({ success: false, error: 'Unable to load group messages', data: [] });
    }
  });

  app.post('/api/study-groups/:groupId/messages', async (req, res) => {
    try {
      const actor = await actorFor(req, res);
      if (!actor) return;
      const groupId = String(req.params.groupId || '');
      const text = String(req.body?.text || '').trim().slice(0, 2000);
      if (!/^[A-Za-z0-9_-]{1,180}$/.test(groupId) || !text) {
        return res.status(400).json({ success: false, error: 'A valid group and message are required' });
      }
      const group = await getMemberGroup(groupId, actor.uid);
      if (!group) return res.status(404).json({ success: false, error: 'Study group not found' });
      const id = crypto.randomUUID();
      const message = {
        text,
        userId: actor.uid,
        userName: String(actor.name || actor.email || 'Student').slice(0, 100),
        createdAt: new Date().toISOString()
      };
      await d1Client.writeDocument('studyGroups/' + groupId + '/messages/' + id, message);
      return res.status(201).json({ success: true, data: { id, ...message } });
    } catch (error) {
      console.error('[STUDY_GROUPS] D1 message write failed:', error?.message || error);
      return res.status(503).json({ success: false, error: 'Unable to send group message' });
    }
  });
};
