// Read-only resolver evidence review model (#142).
// Opening/reviewing evidence never submits a decision: this module has no
// signing, transaction, or callback surface. It only classifies whether a
// normal finalize may proceed and which configured fallback applies.

const text = value => (typeof value === 'string' && value.trim() ? value.trim() : null);
const HEX64 = /^[0-9a-f]{64}$/i;

function observationsOf(evidence) {
  const raw = evidence?.observations ?? evidence?.sources;
  return Array.isArray(raw) ? raw.filter(item => item && typeof item === 'object') : [];
}

function outcomeOf(observation) {
  const value = observation?.value && typeof observation.value === 'object'
    ? observation.value.outcome
    : observation?.outcome;
  if (value === 0 || value === '0' || String(value).toLowerCase() === 'yes') return 'yes';
  if (value === 1 || value === '1' || String(value).toLowerCase() === 'no') return 'no';
  if (String(value).toLowerCase() === 'invalid') return 'invalid';
  return null;
}

function priceOf(observation) {
  const value = observation?.value;
  if (typeof value === 'string' && /^-?\d+$/.test(value)) return BigInt(value);
  if (typeof observation?.price === 'string' && /^-?\d+$/.test(observation.price)) return BigInt(observation.price);
  return null;
}

/** Sources disagree when event outcomes differ, or price spread exceeds policy (default 2%). */
export function sourcesDisagree(observations, maxSpreadBps = 200) {
  const outcomes = new Set(observations.map(outcomeOf).filter(Boolean));
  if (outcomes.size > 1) return true;
  const prices = observations.map(priceOf).filter(value => value !== null && value > 0n);
  if (prices.length < 2) return false;
  const min = prices.reduce((a, b) => (a < b ? a : b));
  const max = prices.reduce((a, b) => (a > b ? a : b));
  return (max - min) * 10000n > min * BigInt(maxSpreadBps);
}

export function evaluateResolverEvidenceReview({
  viewerAddress = null,
  designatedResolver = null,
  evidence = null,
  evidenceText = null,
  evidenceError = null,
  rulesDigest = null,
  policyVersion = null,
  fallbackRule = null,
  unavailableDataRule = null,
  maxSpreadBps = 200,
} = {}) {
  const fallback = text(fallbackRule) || text(unavailableDataRule)
    || 'No fallback is configured; do not finalize until evidence is available and sources agree.';
  const isDesignatedResolver = Boolean(
    text(viewerAddress) && text(designatedResolver)
    && viewerAddress.trim() === designatedResolver.trim(),
  );
  const observations = observationsOf(evidence);
  const exactEvidence = text(evidenceText)
    || (evidence ? JSON.stringify(evidence, null, 2) : null);
  const digest = text(rulesDigest) || text(evidence?.rulesDigest);
  const policy = text(policyVersion) || text(evidence?.policyVersion);
  const blockers = [];

  if (!isDesignatedResolver) blockers.push('not-designated-resolver');
  if (evidenceError || !evidence || !exactEvidence || observations.length === 0) {
    blockers.push('evidence-unavailable');
  } else if (sourcesDisagree(observations, maxSpreadBps)) {
    blockers.push('source-disagreement');
  }
  if (!digest || !HEX64.test(digest)) blockers.push('rules-digest-unavailable');
  if (!policy) blockers.push('policy-unavailable');

  const evidenceBlocked = blockers.includes('evidence-unavailable')
    || blockers.includes('source-disagreement');
  return {
    readOnly: true,
    submitsDecision: false,
    isDesignatedResolver,
    canFinalizeNormally: blockers.length === 0,
    blockers,
    showFallback: evidenceBlocked,
    fallback: evidenceBlocked ? fallback : null,
    exactEvidence,
    observations,
    rulesDigest: digest,
    policyVersion: policy,
    evidenceError: text(evidenceError),
  };
}
