'use strict';

const crypto = require('crypto');

const ALLOWED_COLLECTIONS = new Set([
  'documentStats', 'learningReviews', 'badges', 'flashcards', 'quizzes', 'studyNotes'
]);

module.exports = function registerStudyDataRoutes(app, d1Client, authenticateUserRequest) {
  const actorFor = async (req, res) => {
    const actor = await authenticateUserRequest(req, res);
    if (!actor) return null;
    if (actor.firebase?.sign_in_provider === 'anonymous') {
      res.status(403).json({ success: false, error: 'A registered account is required for study data' });
      return null;
    }
    return actor;
  };

  const validCollection = (value) => ALLOWED_COLLECTIONS.has(String(value || ''));
  const validId = (value) => {
    const id = String(value || '');
    return id.length > 0 && id.length <= 1200 && !id.includes('/') && id !== '.' && id !== '..' && !/[\u0000-\u001f]/.test(id);
  };

  app.get('/api/user/quiz-progress', async (req, res) => {
    try {
      const actor = await actorFor(req, res);
      if (!actor) return;
      const result = await d1Client.getDocument('userQuizProgress/' + actor.uid);
      return res.json({ success: true, data: result?.document?.data || null });
    } catch (error) {
      console.error('[QUIZ_PROGRESS] D1 read failed:', error?.message || error);
      return res.status(503).json({ success: false, error: 'Unable to load quiz progress' });
    }
  });

  app.put('/api/user/quiz-progress', async (req, res) => {
    try {
      const actor = await actorFor(req, res);
      if (!actor) return;
      const data = req.body?.data;
      if (!data || typeof data !== 'object' || Array.isArray(data) || JSON.stringify(data).length > 50000) {
        return res.status(400).json({ success: false, error: 'Invalid quiz progress data' });
      }
      await d1Client.writeDocument('userQuizProgress/' + actor.uid, data, true);
      return res.json({ success: true });
    } catch (error) {
      console.error('[QUIZ_PROGRESS] D1 write failed:', error?.message || error);
      return res.status(503).json({ success: false, error: 'Unable to save quiz progress' });
    }
  });

  app.get('/api/study/data', async (req, res) => {
    try {
      const actor = await actorFor(req, res);
      if (!actor) return;
      const result = await d1Client.getDocument('userStudyData/' + actor.uid);
      return res.json({ success: true, data: result?.document?.data || null });
    } catch (error) {
      console.error('[STUDY_DATA] Aggregate read failed:', error?.message || error);
      return res.status(503).json({ success: false, error: 'Unable to load study statistics' });
    }
  });

  app.post('/api/study/time', async (req, res) => {
    try {
      const actor = await actorFor(req, res);
      if (!actor) return;
      const seconds = Math.max(0, Math.min(3600, Math.floor(Number(req.body?.seconds) || 0)));
      const wholeMinutes = Math.max(0, Math.min(60, Math.floor(Number(req.body?.wholeMinutes) || 0)));
      const dateKey = String(req.body?.dateKey || '');
      const status = req.body?.status === 'away' ? 'away' : 'active';
      if (seconds < 1 || !/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) {
        return res.status(400).json({ success: false, error: 'Invalid study-time payload' });
      }
      await d1Client.recordStudyTime({ userId: actor.uid, seconds, wholeMinutes, dateKey, status });
      return res.json({ success: true });
    } catch (error) {
      console.error('[STUDY_DATA] Study-time write failed:', error?.message || error);
      return res.status(503).json({ success: false, error: 'Unable to save study time' });
    }
  });

  app.post('/api/study/reviews', async (req, res) => {
    try {
      const actor = await actorFor(req, res);
      if (!actor) return;
      const itemId = String(req.body?.itemId || '');
      const rating = String(req.body?.rating || '');
      if (!/^[A-Za-z0-9._~%-]{1,180}$/.test(itemId) || itemId === '.' || itemId === '..' ||
          !['again', 'hard', 'easy'].includes(rating)) {
        return res.status(400).json({ success: false, error: 'Invalid learning review' });
      }
      const input = req.body?.metadata && typeof req.body.metadata === 'object' && !Array.isArray(req.body.metadata)
        ? req.body.metadata
        : {};
      const metadata = {};
      if (typeof input.correct === 'boolean') metadata.correct = input.correct;
      if (typeof input.course === 'string') metadata.course = input.course.slice(0, 120);
      if (typeof input.courseId === 'string') metadata.courseId = input.courseId.slice(0, 120);
      if (typeof input.unitId === 'string') metadata.unitId = input.unitId.slice(0, 120);
      if (typeof input.documentId === 'string') metadata.documentId = input.documentId.slice(0, 500);
      const courseKey = String(metadata.course || metadata.courseId || 'General')
        .replace(/[^a-zA-Z0-9_-]/g, '_')
        .slice(0, 120) || 'General';
      const result = await d1Client.recordLearningReview({
        userId: actor.uid,
        itemId,
        rating,
        courseKey,
        metadata
      });
      return res.json({
        success: true,
        interval: result.interval,
        nextReview: result.nextReview,
        correct: result.correct,
        learningStatsByCourse: result.learningStatsByCourse || {}
      });
    } catch (error) {
      console.error('[STUDY_DATA] Learning review write failed:', error?.message || error);
      return res.status(503).json({ success: false, error: 'Unable to save learning review' });
    }
  });

  app.post('/api/study/document-event', async (req, res) => {
    try {
      const actor = await actorFor(req, res);
      if (!actor) return;
      const documentId = String(req.body?.documentId || '').slice(0, 500);
      const eventType = String(req.body?.eventType || '');
      if (!documentId || !['view', 'download', 'progress'].includes(eventType)) {
        return res.status(400).json({ success: false, error: 'Invalid study document event' });
      }
      const metadataInput = req.body?.metadata && typeof req.body.metadata === 'object' && !Array.isArray(req.body.metadata)
        ? req.body.metadata
        : {};
      const metadata = {};
      const allowedFields = ['courseId', 'courseName', 'course', 'unitName', 'unit', 'title', 'documentTitle', 'fileName', 'fileType', 'status', 'fullPath'];
      for (const field of allowedFields) {
        if (typeof metadataInput[field] === 'string') metadata[field] = metadataInput[field].slice(0, field === 'fullPath' ? 1200 : 240);
      }
      const statId = encodeURIComponent(documentId).slice(0, 1200);
      const payload = {
        userId: actor.uid,
        documentId,
        statId,
        eventType,
        metadata,
        viewToken: crypto.randomUUID().replace(/-/g, '')
      };
      if (eventType === 'progress') {
        payload.seconds = Math.max(0, Math.min(90, Math.floor(Number(req.body?.seconds) || 0)));
        if (req.body?.progressPercent != null) payload.progressPercent = Math.max(0, Math.min(100, Number(req.body.progressPercent) || 0));
      }
      const result = await d1Client.recordStudyDocumentEvent(payload);
      return res.json({ success: true, newlyViewed: result.newlyViewed === true });
    } catch (error) {
      console.error('[STUDY_DATA] Document event failed:', error?.message || error);
      return res.status(503).json({ success: false, error: 'Unable to save document study activity' });
    }
  });

  app.get('/api/study/collections/:collection', async (req, res) => {
    try {
      const actor = await actorFor(req, res);
      if (!actor) return;
      const collection = String(req.params.collection || '');
      if (!validCollection(collection)) return res.status(400).json({ success: false, error: 'Unsupported study collection', data: [] });
      const limit = Math.max(1, Math.min(1000, Number(req.query.limit) || 100));
      const result = await d1Client.listDocuments(collection, 'users/' + actor.uid, limit);
      const data = (result.documents || []).map((item) => ({ id: item.id, ...(item.data || {}) }));
      return res.json({ success: true, data });
    } catch (error) {
      console.error('[STUDY_DATA] Collection read failed:', error?.message || error);
      return res.status(503).json({ success: false, error: 'Unable to load study records', data: [] });
    }
  });

  app.post('/api/study/collections/:collection', async (req, res) => {
    try {
      const actor = await actorFor(req, res);
      if (!actor) return;
      const collection = String(req.params.collection || '');
      const data = req.body?.data;
      if (!validCollection(collection) || !data || typeof data !== 'object' || Array.isArray(data) ||
          JSON.stringify(data).length > 50000) {
        return res.status(400).json({ success: false, error: 'Invalid study record' });
      }
      const id = validId(req.body?.id) ? String(req.body.id) : crypto.randomUUID();
      const path = 'users/' + actor.uid + '/' + collection + '/' + id;
      await d1Client.writeDocument(path, data, false);
      return res.status(201).json({ success: true, data: { id, ...data } });
    } catch (error) {
      console.error('[STUDY_DATA] Record create failed:', error?.message || error);
      return res.status(503).json({ success: false, error: 'Unable to save study record' });
    }
  });

  app.patch('/api/study/collections/:collection/:id', async (req, res) => {
    try {
      const actor = await actorFor(req, res);
      if (!actor) return;
      const collection = String(req.params.collection || '');
      const id = String(req.params.id || '');
      const data = req.body?.data;
      if (!validCollection(collection) || !validId(id) || !data || typeof data !== 'object' ||
          Array.isArray(data) || JSON.stringify(data).length > 50000) {
        return res.status(400).json({ success: false, error: 'Invalid study record update' });
      }
      await d1Client.writeDocument('users/' + actor.uid + '/' + collection + '/' + id, data, true);
      return res.json({ success: true });
    } catch (error) {
      console.error('[STUDY_DATA] Record update failed:', error?.message || error);
      return res.status(503).json({ success: false, error: 'Unable to update study record' });
    }
  });

  app.delete('/api/study/collections/:collection/:id', async (req, res) => {
    try {
      const actor = await actorFor(req, res);
      if (!actor) return;
      const collection = String(req.params.collection || '');
      const id = String(req.params.id || '');
      if (!validCollection(collection) || !validId(id)) {
        return res.status(400).json({ success: false, error: 'Invalid study record reference' });
      }
      const result = await d1Client.deleteDocument('users/' + actor.uid + '/' + collection + '/' + id);
      return res.json({ success: true, deleted: result.deleted || 0 });
    } catch (error) {
      console.error('[STUDY_DATA] Record delete failed:', error?.message || error);
      return res.status(503).json({ success: false, error: 'Unable to delete study record' });
    }
  });
};
