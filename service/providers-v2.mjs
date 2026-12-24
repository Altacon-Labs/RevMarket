import {createHash} from 'node:crypto';
import {encodeEvidenceV2, MAX_EVIDENCE_V2_SOURCES} from '../shared/evidence-v2.mjs';

export class ProviderEvidenceError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ProviderEvidenceError';
    this.code = code;
  }
}

const fail = (code, message) => { throw new ProviderEvidenceError(code, message); };
const positiveSecond = value => Number.isSafeInteger(value) && value > 0;
const label = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 128;

// The v2 schema uses whole UTC Unix seconds. Never infer units or substitute receipt time.
export function providerSeconds(value) {
  const seconds = typeof value === 'string' && /^[1-9]\d*$/.test(value) ? Number(value) : value;
  if (!positiveSecond(seconds)) fail('INVALID_TIMESTAMP', 'Provider observation time must be positive integer Unix seconds');
  return seconds;
}

function checkPolicy(observationWindow, maxAgeSeconds) {
  if (!positiveSecond(observationWindow?.startAt) || !positiveSecond(observationWindow?.endAt) || observationWindow.endAt < observationWindow.startAt) {
    fail('INVALID_POLICY', 'A valid observation window is required');
  }
  if (!Number.isSafeInteger(maxAgeSeconds) || maxAgeSeconds < 0) {
    fail('INVALID_POLICY', 'maxAgeSeconds must be a non-negative safe integer');
  }
}

function checkAdapter(adapter) {
  if (!label(adapter?.id) || !label(adapter?.adapterVersion) || typeof adapter?.readObservation !== 'function') {
    fail('INVALID_ADAPTER', 'Configured source id, adapter version and observation reader are required');
  }
  let url;
  try { url = new URL(adapter.url); } catch { fail('INVALID_ADAPTER', 'Source URL must be valid HTTPS'); }
  if (url.protocol !== 'https:' || !url.hostname || url.username || url.password || url.hash || String(adapter.url).length > 512) {
    fail('INVALID_ADAPTER', 'Source URL must use HTTPS without credentials or fragment');
  }
  return url.href;
}

/** Capture one configured provider response for v2; legacy providers.mjs is deliberately unchanged. */
export async function fetchSourceV2({adapter, observationWindow, maxAgeSeconds, fetcher = fetch, clock = () => Math.floor(Date.now() / 1000)}) {
  checkPolicy(observationWindow, maxAgeSeconds);
  const url = checkAdapter(adapter);
  const {id, adapterVersion, readObservation} = adapter;
  const response = await fetcher(url, {signal: AbortSignal.timeout(8000), redirect: 'error', headers: {Accept: 'application/json'}});
  if (!response.ok) fail('HTTP_ERROR', `Evidence provider HTTP ${response.status}`);
  // Hash the exact body bytes returned by Fetch, before UTF-8 decoding or JSON parsing.
  const bytes = Buffer.from(await response.arrayBuffer());
  const retrievedAt = clock();
  if (!positiveSecond(retrievedAt)) fail('INVALID_CLOCK', 'Receipt clock must return positive integer Unix seconds');
  if (bytes.length > 100_000) fail('RESPONSE_TOO_LARGE', 'Evidence response exceeds 100000 bytes');
  let body;
  try { body = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes)); }
  catch { fail('INVALID_RESPONSE', 'Evidence provider returned invalid UTF-8 JSON'); }
  let observation;
  try { observation = readObservation(body); }
  catch { fail('INVALID_RESPONSE', 'Evidence adapter could not read the observation'); }
  const observedAt = providerSeconds(observation?.observedAt);
  if (observedAt < observationWindow.startAt || observedAt > observationWindow.endAt) {
    fail('OUTSIDE_WINDOW', 'Provider observation time is outside the observation window');
  }
  if (observedAt > retrievedAt) fail('FUTURE_TIMESTAMP', 'Provider observation time is after local receipt time');
  if (retrievedAt - observedAt > maxAgeSeconds) fail('STALE_TIMESTAMP', 'Provider observation is stale at receipt');
  // Never spread a response into a source record: identity/version/receipt/digest are locally bound.
  const value = observation?.value && typeof observation.value === 'object'
    ? Object.freeze({...observation.value}) : observation?.value;
  return Object.freeze({id, url, observedAt, retrievedAt, value,
    responseDigest: createHash('sha256').update(bytes).digest('hex'), adapterVersion});
}

/** Collect, decide and encode a real canonical v2 package; does not submit settlement transactions. */
export async function collectEvidenceV2({binding, adapters, decide, resolutionDeadline, maxAgeSeconds, fetcher = fetch, clock = () => Math.floor(Date.now() / 1000)}) {
  checkPolicy(binding?.observationWindow, maxAgeSeconds);
  if (resolutionDeadline !== undefined && !positiveSecond(resolutionDeadline)) {
    fail('INVALID_POLICY', 'resolutionDeadline must be positive integer Unix seconds');
  }
  const checkDeadline = now => {
    if (resolutionDeadline === undefined) return;
    const current = now === undefined ? clock() : now;
    if (!positiveSecond(current)) fail('INVALID_CLOCK', 'Deadline clock must return positive integer Unix seconds');
    if (current >= resolutionDeadline) fail('DEADLINE_REACHED', 'Evidence collection reached the resolution deadline; no settlement package may be submitted');
  };
  checkDeadline();
  if (!Array.isArray(adapters) || adapters.length === 0 || adapters.length > MAX_EVIDENCE_V2_SOURCES || typeof decide !== 'function') {
    fail('INVALID_ADAPTER', 'One to 32 adapters and a decision function are required');
  }
  adapters.forEach(checkAdapter);
  if (new Set(adapters.map(adapter => adapter.id)).size !== adapters.length) fail('INVALID_ADAPTER', 'Source ids must be distinct');
  const sources = Object.freeze(await Promise.all(adapters.map(adapter => fetchSourceV2({adapter,
    observationWindow: binding.observationWindow, maxAgeSeconds, fetcher, clock}))));
  checkDeadline();
  const decision = await decide(sources);
  const decidedAt = clock();
  checkDeadline(decidedAt);
  const packagedAt = clock();
  checkDeadline(packagedAt);
  const encoded = encodeEvidenceV2({...binding, schema: 'revmarket.evidence.v2', version: 2, sources, decision,
    timestamps: {observedAt: Math.max(...sources.map(source => source.observedAt)), decidedAt, packagedAt}});
  checkDeadline();
  return encoded;
}
