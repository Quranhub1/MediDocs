import React, { useEffect, useMemo, useState } from 'react';
import { auth } from '../firebase';
import './SubscriptionApprovalCelebration.css';

const seenKey = (userId, noticeId) => `medidocs_activation_celebration_${userId}_${noticeId}`;

const asDate = (value) => {
  if (!value) return null;
  if (typeof value.toDate === 'function') return value.toDate();
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

const formatDate = (value) => {
  const date = asDate(value);
  return date
    ? new Intl.DateTimeFormat(undefined, { dateStyle: 'long', timeStyle: 'short' }).format(date)
    : 'Your subscription period is now active';
};

export default function SubscriptionApprovalCelebration({
  userId,
  userProfile,
  isAuthenticated,
  isAdmin
}) {
  const [visible, setVisible] = useState(false);
  const notice = userProfile?.activationNotice;
  const noticeId = userProfile?.activationNoticeId;

  useEffect(() => {
    if (!isAuthenticated || isAdmin || !userId || !noticeId || !notice || notice.read === true) {
      setVisible(false);
      return;
    }

    try {
      if (window.localStorage.getItem(seenKey(userId, noticeId)) === 'true') {
        setVisible(false);
        return;
      }
    } catch {
      // D1's read flag remains the durable fallback when storage is unavailable.
    }

    setVisible(true);
  }, [isAuthenticated, isAdmin, userId, noticeId, notice]);

  const expiryLabel = useMemo(() => formatDate(notice?.expiresAt || userProfile?.subscriptionExpiry), [
    notice?.expiresAt,
    userProfile?.subscriptionExpiry
  ]);

  const dismiss = async () => {
    setVisible(false);
    try {
      window.localStorage.setItem(seenKey(userId, noticeId), 'true');
    } catch {
      // Continue; the D1 acknowledgement below is the persistent record.
    }

    if (!auth.currentUser || !userId || !noticeId || !notice || notice.read === true) return;
    try {
      const token = await auth.currentUser.getIdToken();
      const response = await fetch('/api/profile', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ activationNoticeRead: true })
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.success) throw new Error(result.error || 'Unable to acknowledge subscription notice');
    } catch (error) {
      console.warn('[ActivationCelebration] Could not mark notice as read:', error?.message || error);
    }
  };

  if (!visible || !notice) return null;

  const plan = notice.plan || userProfile?.subscriptionPlan || 'Premium access';
  const duration = Number(notice.durationDays);

  return (
    <div className="md-activation-celebration" role="dialog" aria-modal="true" aria-labelledby="md-activation-title">
      <div className="md-activation-backdrop" aria-hidden="true" />
      <div className="md-activation-confetti" aria-hidden="true">
        {['🎈', '🎈', '🎈', '🎈', '🎈', '🎈', '🎈', '🎈'].map((balloon, index) => (
          <span key={index} className={`md-activation-balloon md-activation-balloon-${index + 1}`}>{balloon}</span>
        ))}
        {Array.from({ length: 18 }, (_, index) => (
          <span key={`spark-${index}`} className={`md-activation-spark md-activation-spark-${index + 1}`} />
        ))}
      </div>

      <section className="md-activation-content">
        <div className="md-activation-heading">
          <span className="md-activation-check" aria-hidden="true">✓</span>
          <p className="md-activation-eyebrow">PAYMENT APPROVED</p>
          <h2 id="md-activation-title">Congratulations!</h2>
          <p className="md-activation-subtitle">Your MediDocs subscription is officially active.</p>
        </div>

        <div className="md-activation-cards" aria-label="Subscription activation details">
          <article className="md-activation-card md-activation-card-one">
            <span className="md-activation-card-icon" aria-hidden="true">🎉</span>
            <span className="md-activation-card-kicker">YOU'RE IN</span>
            <strong>Access unlocked</strong>
            <span>Your learning journey continues without the payment prompt.</span>
          </article>
          <article className="md-activation-card md-activation-card-two">
            <span className="md-activation-card-icon" aria-hidden="true">💎</span>
            <span className="md-activation-card-kicker">YOUR PLAN</span>
            <strong>{plan}</strong>
            <span>{Number.isFinite(duration) && duration > 0 ? `${duration} days of access` : 'Your subscription is ready to use'}</span>
          </article>
          <article className="md-activation-card md-activation-card-three">
            <span className="md-activation-card-icon" aria-hidden="true">📅</span>
            <span className="md-activation-card-kicker">VALID UNTIL</span>
            <strong>{expiryLabel}</strong>
            <span>We have updated your account automatically.</span>
          </article>
        </div>

        <button type="button" className="md-activation-continue" onClick={dismiss}>
          Continue to MediDocs <span aria-hidden="true">→</span>
        </button>
        <p className="md-activation-footnote">This confirmation will only appear once for this activation.</p>
      </section>
    </div>
  );
}
