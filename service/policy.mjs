import { createHash } from 'node:crypto';
export const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
// Order by UTF-16 code units so the result never depends on locale or input order.
const byCodeUnits = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const sortedSources = observations => observations.map(x => x.source).sort(byCodeUnits);
const bySource = observations => [...observations].sort((a, b) => byCodeUnits(a.source, b.source));
const review = (reasonCode, observations, extra = {}) => ({ status: 'review', reasonCode, sources: sortedSources(observations), observations: [], ...extra });
const sourceCheck = (observations, minimum) => {
  if (observations.length < minimum) return review('MISSING_SOURCES', observations);
  if (new Set(observations.map(x => x.source)).size !== observations.length) return review('DUPLICATE_SOURCES', observations);
  return null;
};
export function evaluatePrice(observations, closesAt, now) {
  if (now < closesAt || now > closesAt + 90) throw new Error('Price observation window missed');
  if (observations.length > 3) throw new Error('Three independent sources required');
  const sources = sourceCheck(observations, 3);
  if (sources) return sources;
  for (const x of observations) {
    if (typeof x.price !== 'string' || !/^[1-9]\d*$/.test(x.price) || BigInt(x.price) > 10n**24n || !Number.isInteger(x.observedAt) || x.observedAt < closesAt || x.observedAt > now + 5 || now - x.observedAt > 60) throw new Error('Invalid or stale price');
  }
  const prices = observations.map(x => BigInt(x.price)).sort((a,b) => a < b ? -1 : a > b ? 1 : 0);
  if ((prices[2] - prices[0]) * 10_000n > prices[1] * 200n) {
    const median = prices[1];
    const ordered = bySource(observations);
    // A source is an outlier when it is more than 2% from the median. The total spread can exceed 2%
    // while no single source does (for example 1.5% on each side), so outliers may be empty.
    const outliers = ordered.filter(x => {
      const distance = BigInt(x.price) - median;
      return (distance < 0n ? -distance : distance) * 10_000n > median * 200n;
    }).map(x => x.source);
    return review('PRICE_SPREAD_EXCEEDED', observations, {
      observations: ordered.map(x => ({ source: x.source, price: x.price, observedAt: x.observedAt })),
      outliers,
    });
  }
  return { status: 'resolved', decision: prices[1] };
}
export function evaluateEvent(observations, {id, question, closesAt, now}) {
  if (now < closesAt) throw new Error('Market still open');
  const sources = sourceCheck(observations, 2);
  if (sources) return sources;
  const hash = digest(question);
  for (const x of observations) {
    if (x.marketId !== id || x.questionHash !== hash || ![0,1].includes(x.outcome) || !Number.isInteger(x.confidence) || x.confidence < 8000 || x.confidence > 10000 || !Number.isInteger(x.observedAt) || x.observedAt < closesAt || x.observedAt > now + 5 || now - x.observedAt > 3600 || !/^https:\/\//.test(x.evidenceUrl)) throw new Error('Invalid event evidence');
  }
  if (!observations.every(x => x.outcome === observations[0].outcome)) {
    return review('OUTCOME_CONFLICT', observations, {
      observations: bySource(observations).map(x => ({ source: x.source, outcome: x.outcome, confidence: x.confidence, observedAt: x.observedAt, evidenceUrl: x.evidenceUrl })),
    });
  }
  return { status: 'resolved', decision: {outcome: observations[0].outcome, confidence: Math.min(...observations.map(x => x.confidence))} };
}
const priceMessages = { MISSING_SOURCES: 'Three independent sources required', DUPLICATE_SOURCES: 'Three independent sources required', PRICE_SPREAD_EXCEEDED: 'Price spread exceeds 2%' };
const eventMessages = { MISSING_SOURCES: 'Distinct evidence sources required', DUPLICATE_SOURCES: 'Distinct evidence sources required', OUTCOME_CONFLICT: 'Conflicting evidence; abstaining' };
export function resolvePrice(observations, closesAt, now) {
  const result = evaluatePrice(observations, closesAt, now);
  if (result.status === 'review') throw new Error(priceMessages[result.reasonCode]);
  return result.decision;
}
export function resolveEvent(observations, context) {
  const result = evaluateEvent(observations, context);
  if (result.status === 'review') throw new Error(eventMessages[result.reasonCode]);
  return result.decision;
}
