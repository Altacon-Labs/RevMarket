// Pure helpers for the reviewer queue and exact-revision decision flow.
// The backend remains authoritative for role and state checks; these helpers
// keep the UI honest about what can be submitted and turn failures into guidance.

import {
  CHANGE_REQUEST_REASON_CATEGORIES,
  CHANGE_REQUEST_REASON_MAX_LENGTH,
  CHANGE_REQUEST_REASON_MIN_LENGTH,
  getReasonCategoryLabel,
  validateChangeRequestReason,
} from '../../../shared/review-reasons.mjs';

export {
  CHANGE_REQUEST_REASON_CATEGORIES,
  CHANGE_REQUEST_REASON_MAX_LENGTH,
  CHANGE_REQUEST_REASON_MIN_LENGTH,
  getReasonCategoryLabel,
  validateChangeRequestReason,
};

export function parseUtcSeconds(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
  const normalized = `${value}:00Z`;
  const parsed = Date.parse(normalized);
  if (!Number.isFinite(parsed)) return null;
  const date = new Date(parsed);
  const [, year, month, day, hour, minute] = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):00Z$/.exec(normalized);
  if (
    date.getUTCFullYear() !== Number(year) ||
    date.getUTCMonth() + 1 !== Number(month) ||
    date.getUTCDate() !== Number(day) ||
    date.getUTCHours() !== Number(hour) ||
    date.getUTCMinutes() !== Number(minute) ||
    date.getUTCSeconds() !== 0
  ) {
    return null;
  }
  const seconds = Math.floor(parsed / 1000);
  return Number.isSafeInteger(seconds) && seconds > 0 ? seconds : null;
}

export function formatUtcSeconds(seconds) {
  if (!Number.isSafeInteger(seconds) || seconds <= 0) return 'Not set';
  return `${new Date(seconds * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

export function decisionAvailability(session = {}, draft = {}) {
  const connected = Boolean(session?.wallet);
  const canViewQueue = Boolean(session?.canReviewQueue || session?.isActiveReviewer || session?.isSuperAdmin);
  const isActiveReviewer = Boolean(session?.isActiveReviewer);
  const isOwner = Boolean(session?.wallet && draft?.ownerWallet && session.wallet === draft.ownerWallet);
  const isSubmitted = draft?.status === 'submitted';
  let reason = '';

  if (!connected) reason = 'Sign in to the activity profile to load the review queue.';
  else if (!canViewQueue) reason = 'Your session does not have reviewer queue access.';
  else if (!isActiveReviewer) reason = 'Super-admin access can read the queue, but only active reviewers can submit decisions.';
  else if (isOwner) reason = 'You cannot review your own draft.';
  else if (!isSubmitted) reason = 'Only submitted drafts can be decided. Reload the queue to see current items.';

  return {
    connected,
    canViewQueue,
    canDecide: canViewQueue && isActiveReviewer && !isOwner && isSubmitted,
    reason,
  };
}

export function decisionErrorFeedback(error) {
  const status = error?.status;
  const message = String(error?.message || '');
  if (status === 401) {
    return 'Your session expired. Sign in to the activity profile again, then reload the review queue.';
  }
  if (status === 403) {
    if (/Active reviewer/i.test(message)) {
      return 'Your reviewer role is no longer active. Ask a super-admin to restore it before deciding.';
    }
    if (/own draft/i.test(message)) {
      return 'You cannot review your own draft.';
    }
    return 'Your current role cannot submit this decision.';
  }
  if (status === 409) {
    if (/newer revision/i.test(message)) {
      return 'This draft has a newer revision. Reload the queue and inspect the saved revision before deciding again.';
    }
    if (/Only submitted/i.test(message)) {
      return 'This draft was already decided or withdrawn. Reload the queue; no decision was recorded.';
    }
    return 'The draft changed before your decision. Reload the queue and try again.';
  }
  if (status === 400 && (/expiry/i.test(message) || /reason/i.test(message) || /category/i.test(message))) {
    return error?.body?.error || (/expiry/i.test(message) ? 'Approval expiry must be a future UTC time.' : message);
  }
  return error?.body?.error || message || 'The decision could not be submitted.';
}

export function buildReviewPayload(
  {decision, reason = '', reasonCategory = '', expiryInput = '', expectedRevisionId, requireReasonCategory = false} = {},
  nowSeconds = Math.floor(Date.now() / 1000),
) {
  if (!Number.isSafeInteger(expectedRevisionId) || expectedRevisionId <= 0) {
    throw new Error('Open the saved revision before submitting a decision.');
  }
  if (!['changes_requested', 'rejected', 'approved'].includes(decision)) {
    throw new Error('Choose request changes, reject, or approve.');
  }
  const payload = {decision, reason: String(reason).trim(), expectedRevisionId};
  if (decision === 'changes_requested') {
    const validated = validateChangeRequestReason({
      reason,
      reasonCategory,
      requireCategory: requireReasonCategory,
    });
    if (!validated.valid) {
      throw new Error(validated.error);
    }
    payload.reason = validated.reason;
    if (validated.reasonCategory !== null) {
      payload.reasonCategory = validated.reasonCategory;
    }
  } else if (reasonCategory !== undefined && reasonCategory !== null && reasonCategory !== '') {
    throw new Error('Reason category is only used when requesting changes.');
  }
  if (decision === 'approved') {
    const expiry = parseUtcSeconds(expiryInput);
    if (expiry === null || expiry <= nowSeconds) {
      throw new Error('Approval expiry must be a valid UTC time in the future.');
    }
    payload.expiry = expiry;
  }
  return payload;
}

export function formatReviewDecision(review) {
  if (!review) return null;
  const reasonCategory = review.reasonCategory ?? null;
  return {
    id: review.id ?? null,
    decision: review.decision || '',
    reason: review.reason || '',
    reasonCategory,
    reasonCategoryLabel: getReasonCategoryLabel(reasonCategory),
    revisionId: review.revisionId ?? null,
    reviewerWallet: review.reviewerWallet || '',
    expiry: review.expiry ?? null,
    expiryLabel: formatUtcSeconds(review.expiry),
    createdAt: review.createdAt ?? null,
  };
}

export function latestDecision(reviews = []) {
  const review = Array.isArray(reviews) ? reviews[0] : null;
  return formatReviewDecision(review);
}

export function revisionsWithDecisions(revisions = [], reviews = []) {
  const reviewList = Array.isArray(reviews) ? reviews : [];
  return (Array.isArray(revisions) ? revisions : []).map(revision => {
    const matching = reviewList
      .filter(review => review && review.revisionId === revision.id)
      .map(formatReviewDecision);
    return {
      ...revision,
      reviews: matching,
      latestDecision: matching[0] ?? null,
    };
  });
}

export function sourcesFromRevision(revision = {}) {
  let sources = [];
  try {
    const parsed = JSON.parse(revision.sourcesJson || revision.sources_json || '[]');
    if (Array.isArray(parsed)) sources = parsed.filter(source => typeof source === 'string');
  } catch {
    sources = [];
  }
  return sources;
}

export function revisionRuleSummary(revision = {}) {
  return {
    revisionId: revision.id ?? null,
    revisionNumber: revision.revisionNumber ?? null,
    question: revision.question || '',
    category: revision.category || '',
    yesRule: revision.yesRule || '',
    noRule: revision.noRule || '',
    equalityRule: revision.equalityRule || '',
    fallbackRule: revision.fallbackRule || '',
    unavailableDataRule: revision.unavailableDataRule || '',
    sources: sourcesFromRevision(revision),
    tradingClose: formatUtcSeconds(revision.tradingClose),
    observationTime: formatUtcSeconds(revision.observationTime),
    resolutionDeadline: formatUtcSeconds(revision.resolutionDeadline),
  };
}

const TIMELINE_STATE_ORDER = ['draft', 'submitted', 'review', 'approved', 'confirmation', 'deployment_receipt'];

function timelineRevisionLabel(revision) {
  if (!revision) return 'Unknown revision';
  const num = revision.revisionNumber ?? revision.revision_number ?? revision.id ?? '?';
  return `Revision #${num}`;
}

function formatAuditDetail(detail = {}) {
  if (!detail || typeof detail !== 'object') return '';
  if (detail.reason) return String(detail.reason);
  return '';
}

function findIntentForRevision(intents = [], revisionId) {
  return (Array.isArray(intents) ? intents : []).find(intent => intent && intent.revisionId === revisionId) || null;
}

function confirmedReceiptFromIntent(intent) {
  if (!intent || typeof intent !== 'object') return null;
  const txHash = typeof intent.txHash === 'string' && intent.txHash ? intent.txHash : null;
  const marketId = intent.marketId ?? null;
  const confirmedMarket = intent.confirmedMarket === true;
  if (!txHash && !confirmedMarket && marketId === null) return null;
  return {txHash, marketId, confirmedMarket};
}

export function buildRevisionTimeline({draft = {}, revisions = [], reviews = [], auditEvents = [], intents = []} = {}) {
  const revisionList = Array.isArray(revisions) ? revisions : [];
  const reviewList = Array.isArray(reviews) ? reviews : [];
  const eventList = Array.isArray(auditEvents) ? auditEvents : [];
  const intentList = Array.isArray(intents) ? intents : [];

  return revisionList.map(revision => {
    const revisionId = revision?.id ?? null;
    const revisionEvents = eventList.filter(event => event?.detail?.revisionId === revisionId || (event?.action === 'created' && revision?.revisionNumber === 1 && event?.detail?.revisionId === revisionId));
    const createdEvent = revisionEvents.find(event => event.action === 'created' || event.action === 'revised') || null;
    const submittedEvent = [...eventList].reverse().find(event => event.action === 'submitted' && event?.detail?.revisionId === revisionId) || null;
    const reviewForRevision = reviewList.filter(review => review?.revisionId === revisionId);
    const latestReview = reviewForRevision[0] || null;
    const reviewEvent = [...eventList].reverse().find(event => event.action === 'reviewed' && event?.detail?.revisionId === revisionId) || null;
    const intent = findIntentForRevision(intentList, revisionId);
    const receipt = confirmedReceiptFromIntent(intent);
    const isCurrent = draft?.currentRevisionId === revisionId || draft?.current_revision_id === revisionId;

    const reviewDetail = latestReview
      ? [
          `Decision: ${latestReview.decision === 'changes_requested' ? 'Changes requested' : latestReview.decision === 'rejected' ? 'Rejected' : latestReview.decision === 'approved' ? 'Approved' : latestReview.decision}`,
          latestReview.reasonCategoryLabel ? `Category: ${latestReview.reasonCategoryLabel}` : null,
          latestReview.reason ? `Reason: ${latestReview.reason}` : null,
          latestReview.reviewerWallet ? `Reviewer: ${latestReview.reviewerWallet}` : null,
        ].filter(Boolean).join(' · ')
      : 'No review decision recorded for this revision.';

    const confirmationStatus = !intent
      ? 'not_started'
      : intent.status === 'pending'
        ? 'pending'
        : intent.status === 'expired'
          ? 'expired'
          : 'invalidated';

    const confirmationDetail = !intent
      ? 'No publication intent recorded for this revision.'
      : intent.status === 'pending'
        ? `Off-chain publication intent #${intent.id} is pending. Not a confirmed on-chain market.`
        : `Publication intent #${intent.id} is ${intent.status}${intent.invalidatedReason ? ` (${intent.invalidatedReason})` : ''}.`;

    const deploymentStatus = receipt ? 'confirmed' : 'not_confirmed';
    const deploymentDetail = receipt
      ? 'Confirmed on-chain deployment receipt recorded.'
      : 'No confirmed deployment receipt. Backend/review status alone does not claim deployment.';

    const steps = [
      {
        id: 'draft',
        label: 'Draft',
        status: 'complete',
        at: revision?.createdAt ?? createdEvent?.createdAt ?? null,
        revisionId,
        revisionLabel: timelineRevisionLabel(revision),
        detail: createdEvent?.action === 'revised' ? 'Revision saved.' : 'Draft revision created.',
      },
      {
        id: 'submitted',
        label: 'Submitted',
        status: submittedEvent || (isCurrent && ['submitted', 'approved', 'changes_requested', 'rejected'].includes(draft?.status)) ? 'complete' : 'not_started',
        at: submittedEvent?.createdAt ?? null,
        revisionId,
        revisionLabel: timelineRevisionLabel(revision),
        detail: submittedEvent ? 'Submitted for review.' : 'Not submitted.',
      },
      {
        id: 'review',
        label: 'Review',
        status: latestReview ? 'complete' : (submittedEvent ? 'pending' : 'not_started'),
        at: latestReview?.createdAt ?? reviewEvent?.createdAt ?? null,
        revisionId,
        revisionLabel: timelineRevisionLabel(revision),
        detail: reviewDetail,
        decision: latestReview?.decision || null,
      },
      {
        id: 'approved',
        label: 'Approved',
        status: latestReview?.decision === 'approved' ? 'complete' : 'not_started',
        at: latestReview?.decision === 'approved' ? (latestReview.createdAt ?? null) : null,
        revisionId,
        revisionLabel: timelineRevisionLabel(revision),
        detail: latestReview?.decision === 'approved'
          ? `Approval expiry: ${latestReview.expiryLabel || 'Not set'}.`
          : 'No approval recorded for this revision.',
      },
      {
        id: 'confirmation',
        label: 'Publication confirmation',
        status: confirmationStatus,
        at: intent?.createdAt ?? null,
        revisionId,
        revisionLabel: timelineRevisionLabel(revision),
        detail: confirmationDetail,
        intentId: intent?.id ?? null,
        intentStatus: intent?.status ?? null,
        intentLink: intent?.id ? `/publication-intents/${intent.id}` : null,
      },
      {
        id: 'deployment_receipt',
        label: 'Deployment receipt',
        status: deploymentStatus,
        at: receipt?.confirmedAt ?? null,
        revisionId,
        revisionLabel: timelineRevisionLabel(revision),
        detail: deploymentDetail,
        receipt,
        txHash: receipt?.txHash ?? null,
        marketId: receipt?.marketId ?? null,
      },
    ];

    return {
      revisionId,
      revisionNumber: revision?.revisionNumber ?? null,
      isCurrent,
      label: timelineRevisionLabel(revision),
      steps,
    };
  });
}

export function flattenRevisionTimeline(timeline = []) {
  return (Array.isArray(timeline) ? timeline : []).flatMap(group =>
    (group.steps || []).map(step => ({
      ...step,
      groupLabel: group.label,
      isCurrent: group.isCurrent,
    }))
  );
}
