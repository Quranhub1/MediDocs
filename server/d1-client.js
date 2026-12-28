'use strict';

const API_URL = String(process.env.MEDIDOCS_D1_API_URL || '').replace(/\/$/, '');
const API_SECRET = process.env.MEDIDOCS_D1_API_SECRET || '';

async function request(route, payload = {}) {
  if (!API_URL || !API_SECRET) {
    throw new Error('MediDocs D1 gateway environment is not configured');
  }

  const response = await fetch(API_URL + route, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: 'Bearer ' + API_SECRET
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(12000)
  });

  let result;
  try { result = await response.json(); }
  catch { throw new Error('MediDocs D1 gateway returned an invalid response'); }

  if (!response.ok || !result?.success) {
    const error = new Error(result?.error || 'MediDocs D1 gateway request failed with HTTP ' + response.status);
    error.status = response.status;
    error.payload = result;
    throw error;
  }
  return result;
}

module.exports = {
  health: () => request('/v1/health'),
  getDocument: (path) => request('/v1/documents/get', { path }),
  authorizeDocumentAccess: (payload) => request('/v1/documents/access', payload),
  listDocuments: (collectionName, parentPath = '', limit = 100, offset = 0) =>
    request('/v1/documents/list', { collectionName, parentPath, limit, offset }),
  queryDocuments: (collectionName, parentPath = '', filters = [], limit = 100, offset = 0) =>
    request('/v1/documents/query', { collectionName, parentPath, filters, limit, offset }),
  queryCollectionGroup: (collectionName, filters = [], limit = 100, offset = 0) =>
    request('/v1/documents/group', { collectionName, filters, limit, offset }),
  writeDocument: (path, data, merge = false) =>
    request('/v1/documents/write', { path, data, merge }),
  deleteDocument: (path) => request('/v1/documents/delete', { path }),
  deletePrefix: (prefix) => request('/v1/documents/delete-prefix', { prefix }),
  batch: (operations) => request('/v1/documents/batch', { operations }),
  submitPayment: (payload) => request('/v1/payments/submit', payload),
  approvePayment: (payload) => request('/v1/payments/approve', payload),
  declinePayment: (payload) => request('/v1/payments/decline', payload),
  recordActivitySession: (payload) => request('/v1/activity/session', payload),
  recordDocumentActivity: (payload) => request('/v1/activity/document-progress', payload),
  recordStudyTime: (payload) => request('/v1/study/time', payload),
  recordStudyDocumentEvent: (payload) => request('/v1/study/document-event', payload),
  recordLearningReview: (payload) => request('/v1/study/review', payload)
};
