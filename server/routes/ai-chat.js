'use strict';

const crypto = require('crypto');

module.exports = function registerAiChatRoutes(app, d1Client, authenticateUserRequest) {
  const actorFor = async (req, res) => {
    const actor = await authenticateUserRequest(req, res);
    if (!actor) return null;
    if (actor.firebase?.sign_in_provider === 'anonymous') {
      res.status(403).json({ success: false, error: 'Sign in to save AI chat history' });
      return null;
    }
    return actor;
  };

  app.get('/api/ai-chat/messages', async (req, res) => {
    try {
      const actor = await actorFor(req, res);
      if (!actor) return;
      const result = await d1Client.listDocuments('messages', 'chats/' + actor.uid, 1000);
      const data = (result.documents || []).map((item) => ({
        id: item.id,
        ...(item.data || {})
      })).sort((a, b) => new Date(a.createdAt || 0).getTime() - new Date(b.createdAt || 0).getTime()).slice(-20);
      return res.json({ success: true, data });
    } catch (error) {
      console.error('[AI_CHAT] D1 history read failed:', error?.message || error);
      return res.status(503).json({ success: false, error: 'Unable to load AI chat history', data: [] });
    }
  });

  app.post('/api/ai-chat/messages', async (req, res) => {
    try {
      const actor = await actorFor(req, res);
      if (!actor) return;
      const messages = Array.isArray(req.body?.messages) ? req.body.messages : [];
      if (messages.length < 1 || messages.length > 10) {
        return res.status(400).json({ success: false, error: 'One to ten chat messages are required' });
      }
      const now = new Date().toISOString();
      const operations = messages.map((message) => {
        if (!message || typeof message !== 'object' ||
            typeof message.isUser !== 'boolean' ||
            typeof message.text !== 'string' ||
            !message.text.trim() || message.text.length > 20000) {
          throw new Error('Invalid chat message');
        }
        const id = crypto.randomUUID();
        return {
          type: 'set',
          path: 'chats/' + actor.uid + '/messages/' + id,
          data: {
            text: message.text,
            isUser: message.isUser,
            createdAt: typeof message.createdAt === 'string' ? message.createdAt : now,
            hasAudio: message.hasAudio === true
          }
        };
      });
      await d1Client.batch(operations);
      return res.status(201).json({ success: true, saved: operations.length });
    } catch (error) {
      if (error?.message === 'Invalid chat message') {
        return res.status(400).json({ success: false, error: error.message });
      }
      console.error('[AI_CHAT] D1 history write failed:', error?.message || error);
      return res.status(503).json({ success: false, error: 'Unable to save AI chat history' });
    }
  });
};
