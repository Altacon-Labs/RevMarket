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


// Compare editable revision fields only; IDs, timestamps and hashes are not draft content.
const REVISION_DIFF_FIELDS = [
  ['question', 'Question'],
  ['category', 'Category'],
  ['metadataJson', 'Metadata'],
  ['tradingClose', 'Trading close'],
  ['observationTime', 'Observation time'],
  ['resolutionDeadline', 'Resolution deadline'],
  ['yesRule', 'YES rule'],
  ['noRule', 'NO rule'],
  ['equalityRule', 'Equality rule'],
  ['sourcesJson', 'Sources'],
  ['fallbackRule', 'Fallback rule'],
  ['unavailableDataRule', 'Unavailable data rule'],
  ['collateral', 'Collateral'],
  ['feeBps', 'Fee (basis points)'],
  ['resolver', 'Resolver'],
  ['policyVersion', 'Policy version'],
  ['implementationVersion', 'Implementation version'],
];

function revisionValue(revision, field) {
  const value = revision?.[field];
  if ((field === 'sourcesJson' || field === 'metadataJson') && typeof value === 'string') {
    try { return JSON.parse(value); } catch { return value; }
  }
  return value;
}

function stableRevisionValue(value) {
  if (Array.isArray(value)) return value.map(stableRevisionValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, stableRevisionValue(value[key])]));
  }
  return value;
}

function hasRevisionValue(value) {
  if (value === undefined || value === null || value === '') return false;
  if (Array.isArray(value)) return value.length > 0;
  if (value && typeof value === 'object') return Object.keys(value).length > 0;
  return true;
}

function displayRevisionValue(value) {
  if (!hasRevisionValue(value)) return '(empty)';
  return typeof value === 'object' ? JSON.stringify(value, null, 2) : String(value);
}

export function diffRevisions(previousRevision, currentRevision) {
  if (!previousRevision || !currentRevision) return [];
  return REVISION_DIFF_FIELDS.flatMap(([field, label]) => {
    const before = revisionValue(previousRevision, field);
    const after = revisionValue(currentRevision, field);
    const beforeHasValue = hasRevisionValue(before);
    const afterHasValue = hasRevisionValue(after);
    if ((!beforeHasValue && !afterHasValue) ||
      JSON.stringify(stableRevisionValue(before)) === JSON.stringify(stableRevisionValue(after))) return [];
    const kind = !beforeHasValue && afterHasValue ? 'added'
      : beforeHasValue && !afterHasValue ? 'removed' : 'changed';
    return [{field, label, kind, before: displayRevisionValue(before), after: displayRevisionValue(after)}];
  });
}
