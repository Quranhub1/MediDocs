'use strict';

const crypto = require('crypto');

const PLANS = {
  weekly: { amount: 5000, label: 'Weekly · 7 days', duration: 7 },
  monthly: { amount: 10000, label: 'Monthly · 30 days', duration: 30 },
  quarterly: { amount: 25000, label: 'Quarterly · 13 weeks', duration: 91 },
  semester: { amount: 30000, label: 'Semester · 6 months', duration: 180 },
  yearly: { amount: 100000, label: 'Annual · 12 months', duration: 365 }
};

const parseDate = (value) => {
  if (!value) return null;
  if (typeof value === 'object') {
    const seconds = Number(value.seconds ?? value._seconds);
    if (Number.isFinite(seconds)) return new Date(seconds * 1000);
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

const isPending = (status) => ['pending_review', 'pending_verification', 'pending'].includes(String(status || '').toLowerCase());

module.exports = function registerPaymentRoutes(app, d1Client, options) {
  const { authenticateUserRequest, authenticateAdminRequest, manualPaymentLimiter, writeAdminAuditLog } = options;

  app.post('/api/payments/submit', manualPaymentLimiter, async (req, res) => {
    try {
      const actor = await authenticateUserRequest(req, res);
      if (!actor) return;
      const reference = String(req.body?.reference || '').trim().replace(/\s+/g, '').toUpperCase();
      if (!reference) return res.status(400).json({ success: false, error: 'A transaction ID is required.' });
      if (reference.length > 128 || !/^[A-Z0-9._~-]+$/.test(reference) ||
          reference === '.' || reference === '..' || /^__.*__$/.test(reference)) {
        return res.status(400).json({ success: false, error: 'Enter a valid transaction ID (up to 128 characters).' });
      }
      const phoneNumber = String(req.body?.phoneNumber || '').trim();
      const email = String(req.body?.email || actor.email || '').trim().toLowerCase();
      const planKey = String(req.body?.plan || 'monthly');
      const plan = PLANS[planKey];
      if (!phoneNumber || !email) {
        return res.status(400).json({ success: false, error: 'A mobile money number and email address are required.' });
      }
      if (!plan) return res.status(400).json({ success: false, error: 'Select a valid subscription plan.' });

      const existingPayment = await d1Client.getDocument('payments/' + reference);
      if (existingPayment?.document) {
        return res.status(409).json({ success: false, error: 'This transaction ID has already been submitted. Check the ID or contact support if you believe this is an error.' });
      }
      const now = new Date().toISOString();
      const payment = {
        userId: actor.uid,
        reference,
        referenceNormalized: reference,
        amount: plan.amount,
        phoneNumber: phoneNumber.slice(0, 40),
        email: email.slice(0, 254),
        plan: planKey,
        planLabel: plan.label,
        status: 'pending_review',
        createdAt: now
      };
      const result = await d1Client.submitPayment({ userId: actor.uid, reference, payment });
      return res.status(201).json({ success: true, id: result.id || reference });
    } catch (error) {
      const message = error?.message || 'Unable to submit payment for review.';
      if (/duplicate|pending|active|already|account/i.test(message)) {
        return res.status(409).json({ success: false, error: message });
      }
      console.error('[PAYMENTS] D1 submission failed:', message);
      return res.status(503).json({ success: false, error: 'Unable to submit payment for review. Please try again.' });
    }
  });

  app.post('/api/admin/payments/:paymentId/approve', async (req, res) => {
    try {
      const actor = await authenticateAdminRequest(req, res);
      if (!actor) return;
      const paymentId = String(req.params.paymentId || '');
      if (!/^[A-Za-z0-9._~-]{1,128}$/.test(paymentId)) {
        return res.status(400).json({ success: false, error: 'Invalid payment ID' });
      }
      const paymentResult = await d1Client.getDocument('payments/' + paymentId);
      const payment = paymentResult?.document?.data;
      if (!payment) return res.status(404).json({ success: false, error: 'Payment record not found.' });
      if (!isPending(payment.status)) {
        return res.status(409).json({ success: false, error: 'This payment has already been reviewed and cannot be approved again.' });
      }
      const userId = String(payment.userId || '');
      if (!userId || (req.body?.userId && req.body.userId !== userId)) {
        return res.status(409).json({ success: false, error: 'The payment account does not match the account selected for activation.' });
      }
      const userResult = await d1Client.getDocument('users/' + userId);
      const user = userResult?.document?.data;
      if (!user) return res.status(404).json({ success: false, error: 'User account not found.' });
      const currentExpiry = parseDate(user.subscriptionExpiry);
      if (user.subscriptionApproved === true && currentExpiry && currentExpiry.getTime() > Date.now()) {
        return res.status(409).json({
          success: false,
          error: `This user already has an active subscription until ${currentExpiry.toLocaleDateString()}. No second activation was applied.`
        });
      }
      const requestedPlan = String(req.body?.planKey || payment.plan || 'monthly');
      const planKey = PLANS[requestedPlan] ? requestedPlan : 'monthly';
      const plan = PLANS[planKey];
      const expiry = new Date();
      expiry.setDate(expiry.getDate() + plan.duration);
      const now = new Date().toISOString();
      const activationId = crypto.randomUUID().replace(/-/g, '');
      const paymentPatch = {
        status: 'approved',
        approvedAt: now,
        approvedUserId: userId,
        reviewedAt: now,
        reviewedBy: actor.email || 'admin',
        updatedAt: now,
        activationId
      };
      const userPatch = {
        subscriptionApproved: true,
        subscriptionStatus: 'active',
        subscriptionPlan: planKey,
        subscriptionExpiry: expiry.toISOString(),
        activationNoticeId: activationId,
        activationNotice: {
          title: 'Your MediDocs subscription is active',
          message: `Your ${plan.label} subscription has been activated for ${plan.duration} days, until ${expiry.toLocaleString()}.`,
          plan: plan.label,
          durationDays: plan.duration,
          expiresAt: expiry.toISOString(),
          createdAt: now,
          read: false
        },
        lastPaymentReference: payment.reference || paymentId,
        lastPaymentAt: now,
        pendingPaymentId: null,
        pendingPaymentReference: null,
        updatedAt: now
      };
      await d1Client.approvePayment({ paymentId, userId, activationId, paymentPatch, userPatch });
      if (writeAdminAuditLog) {
        try {
          await writeAdminAuditLog(actor, 'payment.approved', 'payment', paymentId, req, { userId, plan: planKey });
          await writeAdminAuditLog(actor, 'subscription.activated', 'user', userId, req, { plan: planKey });
        } catch (auditError) {
          console.error('[PAYMENTS] Approval succeeded but audit logging failed:', auditError?.message || auditError);
        }
      }
      return res.json({ success: true });
    } catch (error) {
      const message = error?.message || 'Payment approval failed';
      if (/not pending|does not match|already active|reviewed/i.test(message)) {
        return res.status(409).json({ success: false, error: message });
      }
      console.error('[PAYMENTS] D1 approval failed:', message);
      return res.status(503).json({ success: false, error: 'Unable to approve payment and activate the account.' });
    }
  });

  app.post('/api/admin/payments/:paymentId/decline', async (req, res) => {
    try {
      const actor = await authenticateAdminRequest(req, res);
      if (!actor) return;
      const paymentId = String(req.params.paymentId || '');
      if (!/^[A-Za-z0-9._~-]{1,128}$/.test(paymentId)) {
        return res.status(400).json({ success: false, error: 'Invalid payment ID' });
      }
      const paymentResult = await d1Client.getDocument('payments/' + paymentId);
      const payment = paymentResult?.document?.data;
      if (!payment) return res.status(404).json({ success: false, error: 'Payment record not found.' });
      if (!isPending(payment.status)) return res.status(409).json({ success: false, error: 'This payment has already been reviewed.' });
      const now = new Date().toISOString();
      await d1Client.declinePayment({
        paymentId,
        paymentPatch: {
          status: 'declined',
          reviewedAt: now,
          reviewedBy: actor.email || 'admin',
          updatedAt: now
        }
      });
      if (writeAdminAuditLog) {
        try {
          await writeAdminAuditLog(actor, 'payment.declined', 'payment', paymentId, req);
        } catch (auditError) {
          console.error('[PAYMENTS] Decline succeeded but audit logging failed:', auditError?.message || auditError);
        }
      }
      return res.json({ success: true });
    } catch (error) {
      const message = error?.message || 'Payment rejection failed';
      if (/not awaiting review/i.test(message)) return res.status(409).json({ success: false, error: message });
      console.error('[PAYMENTS] D1 decline failed:', message);
      return res.status(503).json({ success: false, error: 'Unable to decline payment.' });
    }
  });
};
