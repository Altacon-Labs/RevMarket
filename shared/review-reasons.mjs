// Shared canonical categories and validation for reviewer change-request reasons.
// Imported by both the backend API and the React frontend so rules never drift.

export const CHANGE_REQUEST_REASON_CATEGORIES = Object.freeze([
  Object.freeze({
    id: 'ambiguous_rules',
    label: 'Ambiguous resolution rules',
    description: 'YES/NO criteria leave room for interpretation or dispute.',
  }),
  Object.freeze({
    id: 'invalid_source',
    label: 'Missing or unreliable source',
    description: 'Resolution sources are missing, broken, or not verifiable.',
  }),
  Object.freeze({
    id: 'timing_mismatch',
    label: 'Timing or deadline mismatch',
    description: 'Trading close, observation time, or resolution deadline is inconsistent.',
  }),
  Object.freeze({
    id: 'equality_or_fallback',
    label: 'Unclear equality or fallback rule',
    description: 'Tie-break or unavailable-data behavior is missing or unclear.',
  }),
  Object.freeze({
    id: 'incomplete_details',
    label: 'Incomplete market details',
    description: 'Required wording, units, assets, or market metadata are incomplete.',
  }),
  Object.freeze({
    id: 'policy_concern',
    label: 'Policy or eligibility concern',
    description: 'Market topic or structure conflicts with review policy.',
  }),
  Object.freeze({
    id: 'other',
    label: 'Other',
    description: 'Another specific issue explained in the note below.',
  }),
]);

export const CHANGE_REQUEST_REASON_MIN_LENGTH = 10;
export const CHANGE_REQUEST_REASON_MAX_LENGTH = 1000;

const CATEGORY_MAP = new Map(CHANGE_REQUEST_REASON_CATEGORIES.map(entry => [entry.id, entry]));

export const CHANGE_REQUEST_REASON_CATEGORY_IDS = Object.freeze(
  CHANGE_REQUEST_REASON_CATEGORIES.map(entry => entry.id),
);

export function isValidReasonCategory(value) {
  return typeof value === 'string' && CATEGORY_MAP.has(value);
}

export function getReasonCategoryLabel(category) {
  if (typeof category !== 'string') return '';
  return CATEGORY_MAP.get(category)?.label || '';
}

export function validateChangeRequestReason({
  reason,
  reasonCategory,
  requireCategory = false,
} = {}) {
  const hasCategoryInput =
    reasonCategory !== undefined && reasonCategory !== null && reasonCategory !== '';

  let normalizedCategory = null;
  if (hasCategoryInput) {
    if (!isValidReasonCategory(reasonCategory)) {
      return {
        valid: false,
        reason: '',
        reasonCategory: null,
        error: `Invalid reason category. Choose one of: ${CHANGE_REQUEST_REASON_CATEGORY_IDS.join(', ')}.`,
      };
    }
    normalizedCategory = reasonCategory;
  } else if (requireCategory) {
    return {
      valid: false,
      reason: '',
      reasonCategory: null,
      error: 'Choose a reason category for a change request.',
    };
  }

  if (typeof reason !== 'string') {
    return {
      valid: false,
      reason: '',
      reasonCategory: normalizedCategory,
      error: `Provide a specific explanation of at least ${CHANGE_REQUEST_REASON_MIN_LENGTH} characters when requesting changes.`,
    };
  }

  const trimmed = reason.trim();
  if (trimmed.length < CHANGE_REQUEST_REASON_MIN_LENGTH) {
    return {
      valid: false,
      reason: trimmed,
      reasonCategory: normalizedCategory,
      error: `Provide a specific explanation of at least ${CHANGE_REQUEST_REASON_MIN_LENGTH} characters when requesting changes.`,
    };
  }

  if (trimmed.length > CHANGE_REQUEST_REASON_MAX_LENGTH) {
    return {
      valid: false,
      reason: trimmed,
      reasonCategory: normalizedCategory,
      error: `Change request explanation must be at most ${CHANGE_REQUEST_REASON_MAX_LENGTH} characters.`,
    };
  }

  return {
    valid: true,
    reason: trimmed,
    reasonCategory: normalizedCategory,
    error: '',
  };
}
