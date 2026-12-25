// Shared lifecycle constants, moderation validation, and discovery helpers
// separating off-chain draft withdrawal from discovery-only listing moderation.

export const WITHDRAWABLE_DRAFT_STATUSES = Object.freeze(['submitted', 'approved']);
export const DEPLOYED_DRAFT_STATUSES = Object.freeze(['confirmed', 'deployed']);
export const MODERATION_ACTION_STATUSES = Object.freeze(['hidden', 'restored']);
export const MODERATION_REASON_MIN_LENGTH = 10;
export const MODERATION_REASON_MAX_LENGTH = 500;

export const WITHDRAWAL_VS_MODERATION_COPY = Object.freeze({
  withdrawalSummary:
    'Draft withdrawal pulls back an unpublished off-chain submission (submitted or approved) to draft and invalidates any pending publication intent. It cannot undo a confirmed on-chain deployment.',
  moderationSummary:
    'Discovery moderation hides a deployed listing from browse views with a stated reason. It does not cancel the contract, rewrite on-chain history, or block evidence checks and direct claims/refunds.',
  deployedWithdrawalBlocked:
    'Withdrawal is unavailable after confirmed deployment. On-chain market state and claims cannot be withdrawn or cancelled; discovery moderation can only hide the listing from browse views with a stated reason.',
  claimsUnaffected:
    'On-chain history, settlement evidence, and direct claim or refund actions remain available.',
});

export function isDraftWithdrawable(status) {
  return WITHDRAWABLE_DRAFT_STATUSES.includes(status);
}

export function isDraftDeployed(status) {
  return DEPLOYED_DRAFT_STATUSES.includes(status);
}

export function validateModerationPayload({marketId, status, reason} = {}) {
  if (!Number.isSafeInteger(marketId) || marketId < 0 || marketId > 4294967295) {
    return {
      valid: false,
      marketId: null,
      status: null,
      reason: '',
      error: 'marketId must be an unsigned 32-bit integer.',
    };
  }
  if (!MODERATION_ACTION_STATUSES.includes(status)) {
    return {
      valid: false,
      marketId,
      status: null,
      reason: '',
      error: `status must be one of: ${MODERATION_ACTION_STATUSES.join(', ')}.`,
    };
  }
  if (typeof reason !== 'string') {
    return {
      valid: false,
      marketId,
      status,
      reason: '',
      error: `Provide a moderation reason of at least ${MODERATION_REASON_MIN_LENGTH} characters.`,
    };
  }
  const trimmed = reason.trim();
  if (trimmed.length < MODERATION_REASON_MIN_LENGTH) {
    return {
      valid: false,
      marketId,
      status,
      reason: trimmed,
      error: `Provide a moderation reason of at least ${MODERATION_REASON_MIN_LENGTH} characters.`,
    };
  }
  if (trimmed.length > MODERATION_REASON_MAX_LENGTH) {
    return {
      valid: false,
      marketId,
      status,
      reason: trimmed,
      error: `Moderation reason must be at most ${MODERATION_REASON_MAX_LENGTH} characters.`,
    };
  }
  return {
    valid: true,
    marketId,
    status,
    reason: trimmed,
    error: '',
  };
}

export function buildModerationMap(moderations = []) {
  const map = new Map();
  if (!Array.isArray(moderations)) return map;
  for (const entry of moderations) {
    const id = Number(entry?.marketId);
    if (!Number.isSafeInteger(id) || id < 0 || id > 4294967295) continue;
    map.set(id, entry);
  }
  return map;
}

export function getListingModerationFromMap(marketId, moderations) {
  const id = Number(marketId);
  if (!Number.isSafeInteger(id) || id < 0 || id > 4294967295) return null;
  if (moderations instanceof Map) return moderations.get(id) ?? null;
  if (Array.isArray(moderations)) {
    return moderations.find(entry => Number(entry?.marketId) === id) ?? null;
  }
  return null;
}

export function isMarketHiddenFromDiscovery(marketId, moderations) {
  const entry = getListingModerationFromMap(marketId, moderations);
  return entry?.status === 'hidden';
}

export function partitionDiscoveryMarkets(markets = [], moderations = []) {
  const moderationMap = moderations instanceof Map ? moderations : buildModerationMap(moderations);
  const visibleMarkets = [];
  const hiddenMarkets = [];
  for (const market of Array.isArray(markets) ? markets : []) {
    if (isMarketHiddenFromDiscovery(market?.id, moderationMap)) {
      hiddenMarkets.push({market, moderation: moderationMap.get(Number(market.id))});
    } else {
      visibleMarkets.push(market);
    }
  }
  return {visibleMarkets, hiddenMarkets};
}
