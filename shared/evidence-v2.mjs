import {createHash} from 'node:crypto';

export const EVIDENCE_V2_SCHEMA = 'revmarket.evidence.v2';
export const EVIDENCE_V2_VERSION = 2;
export const MAX_EVIDENCE_V2_BYTES = 1024 * 1024;
export const MAX_EVIDENCE_V2_SOURCES = 32;
export const MAX_RATIONALE_SUMMARY_LENGTH = 2048;

export const EVIDENCE_V2_REQUIRED_FIELDS = Object.freeze([
  'decision',
  'market',
  'network',
  'observationWindow',
  'policyVersion',
  'rulesDigest',
  'schema',
  'sources',
  'timestamps',
  'version',
]);

const MARKET_KEYS = ['closesAt', 'contractId', 'kind', 'marketId', 'question'];
const OBSERVATION_WINDOW_KEYS = ['endAt', 'startAt'];
const SOURCE_KEYS = ['adapterVersion', 'id', 'observedAt', 'responseDigest', 'retrievedAt', 'url', 'value'];
const EVENT_SOURCE_VALUE_KEYS = ['confidence', 'outcome'];
const PRICE_DECISION_KEYS = ['kind', 'outcome', 'sourceIds', 'value'];
const EVENT_DECISION_KEYS = ['confidence', 'kind', 'outcome', 'sourceIds'];
const TIMESTAMPS_KEYS = ['decidedAt', 'observedAt', 'packagedAt'];

const HEX64 = /^[0-9a-f]{64}$/;
const POSITIVE_INT_STRING = /^[1-9]\d*$/;
const SIGNED_INT_STRING = /^-?\d+$/;
const MAX_MARKET_ID = 2 ** 32 - 1;
const MAX_DECIMAL_LENGTH = 78;
const ALLOWED_KINDS = new Set(['price', 'event']);
const ALLOWED_OUTCOMES = new Set(['yes', 'no', 'invalid']);

export class EvidenceSchemaError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'EvidenceSchemaError';
    this.code = code;
  }
}

const fail = (code, message) => {
  throw new EvidenceSchemaError(code, message);
};

const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

const isPlainObject = value =>
  value !== null && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;

const codeUnitCompare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function hasLoneSurrogate(value) {
  if (typeof value.isWellFormed === 'function') {
    return !value.isWellFormed();
  }
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < value.length ? value.charCodeAt(i + 1) : 0;
      if (next < 0xdc00 || next > 0xdfff) return true;
      i++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function assertExactKeys(obj, requiredKeys, label, missingCodeOverrides = {}, optionalKeys = []) {
  if (!isPlainObject(obj)) {
    fail('INVALID_FIELD', `${label} must be a plain JSON object`);
  }
  const allowed = new Set([...requiredKeys, ...optionalKeys]);
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      fail('UNKNOWN_FIELD', `Unexpected field in ${label}: ${key}`);
    }
  }
  for (const key of requiredKeys) {
    if (!hasOwn(obj, key) || obj[key] === undefined) {
      const code = missingCodeOverrides[key] ?? 'MISSING_FIELD';
      fail(code, `Missing required field in ${label}: ${key}`);
    }
  }
}

function assertWellFormedString(value, fieldName, {minLength = 1, maxLength = 512} = {}) {
  if (typeof value !== 'string') {
    fail('INVALID_FIELD', `${fieldName} must be a string`);
  }
  if (hasLoneSurrogate(value)) {
    fail('INVALID_FIELD', `${fieldName} contains malformed Unicode (unpaired surrogate)`);
  }
  if (value.trim().length < minLength) {
    fail('INVALID_FIELD', `${fieldName} must be a non-empty string`);
  }
  if (value.length > maxLength) {
    fail('INVALID_FIELD', `${fieldName} exceeds maximum length of ${maxLength} characters`);
  }
  return value;
}

function assertSafeInteger(value, fieldName, {min = Number.MIN_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER} = {}) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || Object.is(value, -0)) {
    fail('INVALID_FIELD', `${fieldName} must be a safe integer`);
  }
  if (value < min || value > max) {
    fail('INVALID_FIELD', `${fieldName} must be between ${min} and ${max}`);
  }
  return value;
}

function assertPositiveUnixSeconds(value, fieldName) {
  return assertSafeInteger(value, fieldName, {min: 1, max: Number.MAX_SAFE_INTEGER});
}

function validateHttpsUrl(value, fieldName) {
  const s = assertWellFormedString(value, fieldName, {minLength: 8, maxLength: 512});
  let parsed;
  try {
    parsed = new URL(s);
  } catch {
    fail('INVALID_FIELD', `${fieldName} must be a valid URL`);
  }
  if (parsed.protocol !== 'https:' || !parsed.hostname) {
    fail('INVALID_FIELD', `${fieldName} must use https://`);
  }
  if (parsed.username || parsed.password) {
    fail('INVALID_FIELD', `${fieldName} must not embed credentials`);
  }
  return s;
}

function validateDecimalString(value, fieldName, {allowZeroAndNegative = false} = {}) {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_DECIMAL_LENGTH) {
    fail('INVALID_FIELD', `${fieldName} must be a decimal integer string`);
  }
  const pattern = allowZeroAndNegative ? SIGNED_INT_STRING : POSITIVE_INT_STRING;
  if (!pattern.test(value)) {
    fail('INVALID_FIELD', `${fieldName} must be a ${allowZeroAndNegative ? 'decimal' : 'positive decimal'} integer string`);
  }
  if (value === '-0') {
    fail('INVALID_FIELD', `${fieldName} must not be -0`);
  }
  return value;
}

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const CONTRACT_ID_PATTERN = /^C[A-Z2-7]{55}$/;
const CONTRACT_VERSION_BYTE = 2 << 3;

function crc16Xmodem(bytes) {
  let crc = 0;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i] << 8;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc;
}

function isValidContractId(value) {
  if (!CONTRACT_ID_PATTERN.test(value)) return false;
  const decoded = new Uint8Array(35);
  let bits = 0;
  let buffer = 0;
  let offset = 0;
  for (let i = 0; i < value.length; i++) {
    const idx = BASE32_ALPHABET.indexOf(value[i]);
    if (idx === -1) return false;
    buffer = (buffer << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      decoded[offset++] = (buffer >> bits) & 0xff;
    }
  }
  if (bits !== 0 || offset !== 35) return false;
  if (decoded[0] !== CONTRACT_VERSION_BYTE) return false;
  const expected = crc16Xmodem(decoded.subarray(0, 33));
  const actual = decoded[33] | (decoded[34] << 8);
  return actual === expected;
}

function canonicalizeString(str) {
  if (hasLoneSurrogate(str)) {
    throw new Error('Cannot canonicalize string with unpaired UTF-16 surrogate');
  }
  let out = '"';
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code === 0x08) out += '\\b';
    else if (code === 0x09) out += '\\t';
    else if (code === 0x0a) out += '\\n';
    else if (code === 0x0c) out += '\\f';
    else if (code === 0x0d) out += '\\r';
    else if (code === 0x22) out += '\\"';
    else if (code === 0x5c) out += '\\\\';
    else if (code < 0x20) out += '\\u' + code.toString(16).padStart(4, '0');
    else out += str[i];
  }
  out += '"';
  return out;
}

function canonicalizeJson(value) {
  if (value === null) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || !Number.isSafeInteger(value)) {
      throw new Error('RFC 8785 evidence encoder requires finite safe integers');
    }
    return Object.is(value, -0) ? '0' : String(value);
  }
  if (typeof value === 'string') {
    return canonicalizeString(value);
  }
  if (Array.isArray(value)) {
    return '[' + value.map(item => canonicalizeJson(item)).join(',') + ']';
  }
  if (isPlainObject(value)) {
    const sortedKeys = Object.keys(value).sort(codeUnitCompare);
    const members = [];
    for (const k of sortedKeys) {
      if (value[k] === undefined) {
        throw new Error(`Undefined value not permitted in canonical JSON at key ${k}`);
      }
      members.push(canonicalizeString(k) + ':' + canonicalizeJson(value[k]));
    }
    return '{' + members.join(',') + '}';
  }
  throw new Error('Unsupported value type for canonical JSON');
}

function normalizeMarket(input) {
  assertExactKeys(input, MARKET_KEYS, 'market');
  const contractId = assertWellFormedString(input.contractId, 'market.contractId', {minLength: 56, maxLength: 56});
  if (!isValidContractId(contractId)) {
    fail('INVALID_FIELD', 'market.contractId must be a valid Stellar contract address (C...)');
  }
  const marketId = input.marketId === null
    ? null
    : assertSafeInteger(input.marketId, 'market.marketId', {min: 0, max: MAX_MARKET_ID});
  if (typeof input.kind !== 'string' || !ALLOWED_KINDS.has(input.kind)) {
    fail('INVALID_FIELD', 'market.kind must be "price" or "event"');
  }
  const question = assertWellFormedString(input.question, 'market.question', {minLength: 1, maxLength: 512});
  const closesAt = assertPositiveUnixSeconds(input.closesAt, 'market.closesAt');
  return {closesAt, contractId, kind: input.kind, marketId, question};
}

function normalizeObservationWindow(input, closesAt) {
  assertExactKeys(input, OBSERVATION_WINDOW_KEYS, 'observationWindow');
  const startAt = assertPositiveUnixSeconds(input.startAt, 'observationWindow.startAt');
  const endAt = assertPositiveUnixSeconds(input.endAt, 'observationWindow.endAt');
  if (startAt < closesAt) {
    fail('INVALID_WINDOW', 'observationWindow.startAt must be greater than or equal to market.closesAt');
  }
  if (endAt < startAt) {
    fail('INVALID_WINDOW', 'observationWindow.endAt must be greater than or equal to observationWindow.startAt');
  }
  return {endAt, startAt};
}

function normalizeSources(input, marketKind, window) {
  if (!Array.isArray(input)) {
    fail('INVALID_FIELD', 'sources must be an array');
  }
  if (input.length === 0) {
    fail('MISSING_SOURCE', 'sources must contain at least one source');
  }
  if (input.length > MAX_EVIDENCE_V2_SOURCES) {
    fail('INVALID_FIELD', `sources must contain at most ${MAX_EVIDENCE_V2_SOURCES} entries`);
  }
  const seenIds = new Set();
  const normalized = [];
  for (let i = 0; i < input.length; i++) {
    const label = `sources[${i}]`;
    const item = input[i];
    assertExactKeys(item, SOURCE_KEYS, label);
    const id = assertWellFormedString(item.id, `${label}.id`, {minLength: 1, maxLength: 128});
    if (seenIds.has(id)) {
      fail('INVALID_FIELD', `Duplicate source id: ${id}`);
    }
    seenIds.add(id);
    const url = validateHttpsUrl(item.url, `${label}.url`);
    const observedAt = assertPositiveUnixSeconds(item.observedAt, `${label}.observedAt`);
    if (observedAt < window.startAt || observedAt > window.endAt) {
      fail('INVALID_WINDOW', `${label}.observedAt must fall within observationWindow [${window.startAt}, ${window.endAt}]`);
    }
    const retrievedAt = assertPositiveUnixSeconds(item.retrievedAt, `${label}.retrievedAt`);
    if (retrievedAt < observedAt) {
      fail('INVALID_WINDOW', `${label}.retrievedAt must be greater than or equal to observedAt`);
    }
    const adapterVersion = assertWellFormedString(item.adapterVersion, `${label}.adapterVersion`, {maxLength: 128});
    const responseDigest = assertWellFormedString(item.responseDigest, `${label}.responseDigest`, {minLength: 64, maxLength: 64});
    if (!HEX64.test(responseDigest)) {
      fail('INVALID_FIELD', `${label}.responseDigest must be exactly 64 lowercase hexadecimal characters`);
    }
    let value;
    if (marketKind === 'price') {
      value = validateDecimalString(item.value, `${label}.value`, {allowZeroAndNegative: false});
    } else {
      assertExactKeys(item.value, EVENT_SOURCE_VALUE_KEYS, `${label}.value`);
      const outcome = assertSafeInteger(item.value.outcome, `${label}.value.outcome`, {min: 0, max: 1});
      const confidence = assertSafeInteger(item.value.confidence, `${label}.value.confidence`, {min: 0, max: 10000});
      value = {confidence, outcome};
    }
    normalized.push({adapterVersion, id, observedAt, responseDigest, retrievedAt, url, value});
  }
  normalized.sort((a, b) => codeUnitCompare(a.id, b.id));
  return {sources: normalized, sourceIds: seenIds};
}

function normalizeSourceIds(input, knownSourceIds, label = 'decision.sourceIds') {
  if (!Array.isArray(input) || input.length === 0) {
    fail('MISSING_SOURCE', `${label} must be a non-empty array of source ids`);
  }
  if (input.length > MAX_EVIDENCE_V2_SOURCES) {
    fail('INVALID_FIELD', `${label} must contain at most ${MAX_EVIDENCE_V2_SOURCES} entries`);
  }
  const seen = new Set();
  const normalized = [];
  for (let i = 0; i < input.length; i++) {
    const id = assertWellFormedString(input[i], `${label}[${i}]`, {minLength: 1, maxLength: 128});
    if (seen.has(id)) {
      fail('INVALID_FIELD', `Duplicate ${label} sourceId: ${id}`);
    }
    if (!knownSourceIds.has(id)) {
      fail('MISSING_SOURCE', `${label} references missing source: ${id}`);
    }
    seen.add(id);
    normalized.push(id);
  }
  normalized.sort(codeUnitCompare);
  return normalized;
}

function normalizeDecision(input, marketKind, knownSourceIds) {
  if (!isPlainObject(input)) {
    fail('INVALID_FIELD', 'decision must be a plain JSON object');
  }
  if (!hasOwn(input, 'kind') || input.kind === undefined) {
    fail('MISSING_FIELD', 'Missing required field in decision: kind');
  }
  if (typeof input.kind !== 'string' || !ALLOWED_KINDS.has(input.kind)) {
    fail('INVALID_FIELD', 'decision.kind must be "price" or "event"');
  }
  if (input.kind !== marketKind) {
    fail('INVALID_FIELD', `decision.kind (${input.kind}) must match market.kind (${marketKind})`);
  }

  if (marketKind === 'price') {
    assertExactKeys(input, PRICE_DECISION_KEYS, 'decision', {sourceIds: 'MISSING_SOURCE'});
    if (typeof input.outcome !== 'string' || !ALLOWED_OUTCOMES.has(input.outcome)) {
      fail('INVALID_FIELD', 'decision.outcome must be "yes", "no", or "invalid"');
    }
    const sourceIds = normalizeSourceIds(input.sourceIds, knownSourceIds);
    let value;
    if (input.outcome === 'invalid') {
      if (input.value !== null) {
        fail('INVALID_FIELD', 'decision.value must be null when decision.outcome is "invalid"');
      }
      value = null;
    } else {
      value = validateDecimalString(input.value, 'decision.value', {allowZeroAndNegative: true});
    }
    return {kind: 'price', outcome: input.outcome, sourceIds, value};
  }

  assertExactKeys(input, EVENT_DECISION_KEYS, 'decision', {sourceIds: 'MISSING_SOURCE'});
  if (typeof input.outcome !== 'string' || !ALLOWED_OUTCOMES.has(input.outcome)) {
    fail('INVALID_FIELD', 'decision.outcome must be "yes", "no", or "invalid"');
  }
  const confidence = assertSafeInteger(input.confidence, 'decision.confidence', {min: 0, max: 10000});
  const sourceIds = normalizeSourceIds(input.sourceIds, knownSourceIds);
  return {confidence, kind: 'event', outcome: input.outcome, sourceIds};
}

function normalizeTimestamps(input, window) {
  assertExactKeys(input, TIMESTAMPS_KEYS, 'timestamps');
  const observedAt = assertPositiveUnixSeconds(input.observedAt, 'timestamps.observedAt');
  const decidedAt = assertPositiveUnixSeconds(input.decidedAt, 'timestamps.decidedAt');
  const packagedAt = assertPositiveUnixSeconds(input.packagedAt, 'timestamps.packagedAt');
  if (observedAt < window.startAt || observedAt > window.endAt) {
    fail('INVALID_WINDOW', `timestamps.observedAt must fall within observationWindow [${window.startAt}, ${window.endAt}]`);
  }
  if (decidedAt < observedAt) {
    fail('INVALID_WINDOW', 'timestamps.decidedAt must be greater than or equal to timestamps.observedAt');
  }
  if (packagedAt < decidedAt) {
    fail('INVALID_WINDOW', 'timestamps.packagedAt must be greater than or equal to timestamps.decidedAt');
  }
  return {decidedAt, observedAt, packagedAt};
}

/**
 * Validate and normalize a revmarket.evidence.v2 payload.
 * Rejects unsupported versions, missing required fields, unknown fields,
 * missing sources, invalid windows/timestamps, and non-canonical types.
 */
export function normalizeEvidenceV2(input) {
  if (!isPlainObject(input)) {
    fail('INVALID_FIELD', 'Evidence package must be a plain JSON object');
  }

  // Classify version/schema mismatches explicitly before checking field sets.
  if (hasOwn(input, 'version') && input.version !== EVIDENCE_V2_VERSION) {
    fail('UNSUPPORTED_VERSION', `Unsupported evidence version: expected ${EVIDENCE_V2_VERSION}`);
  }
  if (hasOwn(input, 'schema') && input.schema !== EVIDENCE_V2_SCHEMA) {
    fail('UNSUPPORTED_VERSION', `Unsupported evidence schema: expected ${EVIDENCE_V2_SCHEMA}`);
  }

  assertExactKeys(input, EVIDENCE_V2_REQUIRED_FIELDS, 'evidence', {sources: 'MISSING_SOURCE'}, ['rationale']);

  const network = assertWellFormedString(input.network, 'network', {minLength: 1, maxLength: 128});
  const market = normalizeMarket(input.market);
  const rulesDigest = assertWellFormedString(input.rulesDigest, 'rulesDigest', {minLength: 64, maxLength: 64});
  if (!HEX64.test(rulesDigest)) {
    fail('INVALID_FIELD', 'rulesDigest must be exactly 64 lowercase hexadecimal characters');
  }
  const observationWindow = normalizeObservationWindow(input.observationWindow, market.closesAt);
  const policyVersion = assertWellFormedString(input.policyVersion, 'policyVersion', {minLength: 1, maxLength: 128});
  const {sources, sourceIds} = normalizeSources(input.sources, market.kind, observationWindow);
  const decision = normalizeDecision(input.decision, market.kind, sourceIds);
  let rationale;
  if (hasOwn(input, 'rationale')) {
    assertExactKeys(input.rationale, ['summary', 'sourceIds'], 'rationale');
    const summary = assertWellFormedString(input.rationale.summary, 'rationale.summary',
      {maxLength: MAX_RATIONALE_SUMMARY_LENGTH});
    rationale = {summary, sourceIds: normalizeSourceIds(input.rationale.sourceIds, sourceIds, 'rationale.sourceIds')};
  }
  const timestamps = normalizeTimestamps(input.timestamps, observationWindow);
  if (sources.some(source => source.retrievedAt > timestamps.decidedAt)) {
    fail('INVALID_WINDOW', 'timestamps.decidedAt must be greater than or equal to every source retrievedAt');
  }

  return {
    decision,
    ...(rationale === undefined ? {} : {rationale}),
    market,
    network,
    observationWindow,
    policyVersion,
    rulesDigest,
    schema: EVIDENCE_V2_SCHEMA,
    sources,
    timestamps,
    version: EVIDENCE_V2_VERSION,
  };
}

export function validateEvidenceV2(input) {
  return normalizeEvidenceV2(input);
}

/**
 * Encode a validated revmarket.evidence.v2 payload into canonical RFC 8785 UTF-8 bytes
 * and compute its lowercase hex SHA-256 digest.
 */
export function encodeEvidenceV2(input) {
  const payload = normalizeEvidenceV2(input);
  let json;
  try {
    json = canonicalizeJson(payload);
  } catch (error) {
    fail('INVALID_FIELD', error.message);
  }
  const bytes = Buffer.from(json, 'utf8');
  if (bytes.length > MAX_EVIDENCE_V2_BYTES) {
    fail('TOO_LARGE', `Evidence package is ${bytes.length} bytes; the limit is ${MAX_EVIDENCE_V2_BYTES} bytes`);
  }
  const digest = createHash('sha256').update(bytes).digest('hex');
  return {payload, json, bytes, digest};
}

export function hashEvidenceV2(input) {
  return encodeEvidenceV2(input).digest;
}

function toBufferView(value) {
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  if (value instanceof ArrayBuffer) return Buffer.from(value);
  if (ArrayBuffer.isView(value)) return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  return null;
}

/**
 * Decode, validate, and optionally enforce exact canonical RFC 8785 byte equality
 * for a raw UTF-8 revmarket.evidence.v2 byte buffer.
 */
export function parseEvidenceV2Bytes(bytes, {maxBytes = MAX_EVIDENCE_V2_BYTES, strictCanonical = true} = {}) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
    fail('INVALID_FIELD', 'maxBytes must be a positive safe integer');
  }
  const view = toBufferView(bytes);
  if (!view || view.byteLength === 0) {
    fail('EMPTY', 'Evidence package is empty');
  }
  if (view.byteLength > maxBytes) {
    fail('TOO_LARGE', `Evidence package is ${view.byteLength} bytes; the limit is ${maxBytes} bytes`);
  }
  let parsed;
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(view));
  } catch {
    // Do not echo raw input bytes in parser error messages.
    fail('MALFORMED_JSON', 'Evidence package is not valid UTF-8 JSON');
  }
  const encoded = encodeEvidenceV2(parsed);
  if (strictCanonical && !view.equals(encoded.bytes)) {
    fail('NON_CANONICAL', 'Evidence package bytes are not canonical RFC 8785 JSON');
  }
  return encoded;
}
