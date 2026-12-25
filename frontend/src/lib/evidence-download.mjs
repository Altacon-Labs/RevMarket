// Browser-side download of exact v2 settlement evidence bytes.
//
// The bytes come from GET /api/evidence/<digest> and are hashed with WebCrypto
// before saving. Nothing is re-serialized: the saved file is the original byte
// buffer, so its SHA-256 matches the on-chain Market evidence digest.
import {MAX_EVIDENCE_BYTES} from './evidence-verify.mjs';

const HEX64 = /^[0-9a-f]{64}$/;
const ZERO = /^0{64}$/;

/** v2 markets carry their contract/market version; legacy markets do not. */
export function isV2Market(market) {
  if (!market || typeof market !== 'object') return false;
  const raw = market.version ?? market.contractVersion ?? market.marketVersion;
  return Number(raw) === 2;
}

export function evidenceDownloadUrl(digest) {
  return `/api/evidence/${digest}`;
}

function limitLabel(maxBytes) {
  if (maxBytes % (1024 * 1024) === 0) return `${maxBytes / (1024 * 1024)} MiB`;
  return `${maxBytes} bytes`;
}

function failure(code, message) {
  return {status: 'error', code, message};
}

async function sha256Hex(bytes) {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error('WebCrypto SHA-256 is unavailable');
  const input = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const digest = await subtle.digest('SHA-256', input);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function readBoundedBytes(response, maxBytes) {
  const reader = response.body && typeof response.body.getReader === 'function'
    ? response.body.getReader()
    : null;
  if (!reader) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    return bytes.byteLength > maxBytes ? {tooLarge: true} : {bytes};
  }
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        try { await reader.cancel(); } catch {}
        return {tooLarge: true};
      }
      chunks.push(value);
    }
  } finally {
    try { reader.releaseLock(); } catch {}
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return {bytes};
}

/**
 * Fetch and verify a v2 evidence package by its on-chain digest.
 * Never returns success when the bytes are unavailable, oversized, empty or
 * do not hash to the requested digest.
 */
export async function fetchEvidencePackage({
  digest,
  fetcher = globalThis.fetch,
  maxBytes = MAX_EVIDENCE_BYTES,
  signal,
} = {}) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
    return failure('invalid-limit', 'Evidence size limit is invalid.');
  }
  if (typeof digest !== 'string' || !HEX64.test(digest)) {
    return failure('invalid-digest', 'The on-chain evidence digest is missing or invalid.');
  }
  if (ZERO.test(digest)) {
    return failure('zero-digest', 'The on-chain digest is an all-zero placeholder; treat this as no evidence.');
  }
  if (typeof fetcher !== 'function') {
    return failure('unavailable', 'Evidence retrieval is unavailable in this browser.');
  }

  let response;
  try {
    response = await fetcher(evidenceDownloadUrl(digest), {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: {Accept: 'application/json'},
      signal,
    });
  } catch (error) {
    if (error?.name === 'AbortError') return failure('aborted', 'Evidence download was cancelled.');
    return failure('unavailable', 'Evidence could not be retrieved. The evidence store may be unavailable.');
  }

  if (!response?.ok) {
    let detail = '';
    try {
      const body = await response.json();
      if (body && typeof body.error === 'string') detail = body.error.slice(0, 240);
    } catch {}
    const status = response?.status;
    if (status === 404) return failure('unavailable', detail || 'No evidence package is available for this digest.');
    if (status === 413) return failure('too-large', detail || `The evidence package is larger than the ${limitLabel(maxBytes)} limit.`);
    if (status === 400) return failure('invalid-digest', detail || 'The on-chain evidence digest is missing or invalid.');
    if (status === 503) return failure('unavailable', detail || 'The evidence store is not available right now.');
    return failure('retrieval-failed', detail || `Evidence retrieval failed with status ${status ?? 'unknown'}.`);
  }

  const lengthHeader = response.headers?.get?.('content-length');
  if (lengthHeader != null && lengthHeader !== '') {
    const declared = Number(lengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      return failure('too-large', `The evidence package is larger than the ${limitLabel(maxBytes)} limit.`);
    }
  }

  let read;
  try {
    read = await readBoundedBytes(response, maxBytes);
  } catch {
    return failure('read-error', 'The evidence package could not be read.');
  }
  if (read.tooLarge) {
    return failure('too-large', `The evidence package is larger than the ${limitLabel(maxBytes)} limit.`);
  }
  if (read.bytes.byteLength === 0) {
    return failure('empty', 'The evidence package is empty.');
  }

  let actual;
  try {
    actual = await sha256Hex(read.bytes);
  } catch {
    return failure('unsupported', 'This browser cannot compute SHA-256 locally, so downloaded bytes cannot be verified.');
  }
  if (actual !== digest) {
    return failure('integrity', `Integrity check failed. The downloaded bytes hash to ${actual}, but the market records ${digest}. Nothing was saved.`);
  }
  return {status: 'ok', digest, bytes: read.bytes, byteLength: read.bytes.byteLength};
}

/** Save exact bytes as <digest>.json without converting or re-serializing them. */
export function saveEvidenceBytes(bytes, digest, {
  documentRef = globalThis.document,
  urlRef = globalThis.URL,
  blobCtor = globalThis.Blob,
} = {}) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) return false;
  if (!HEX64.test(String(digest))) return false;
  if (!documentRef?.createElement || !urlRef?.createObjectURL || typeof blobCtor !== 'function') return false;
  const blob = new blobCtor([bytes], {type: 'application/json'});
  const url = urlRef.createObjectURL(blob);
  const link = documentRef.createElement('a');
  link.href = url;
  link.download = `${digest}.json`;
  link.rel = 'noopener';
  link.style.display = 'none';
  documentRef.body?.appendChild(link);
  try {
    link.click();
  } finally {
    link.remove?.();
    if (typeof urlRef.revokeObjectURL === 'function') setTimeout(() => urlRef.revokeObjectURL(url), 0);
  }
  return true;
}

/**
 * Fetch, verify, and save a v2 evidence package.
 * Returns an explicit error result and saves nothing on any failure.
 */
export async function downloadEvidencePackage(options = {}) {
  const fetched = await fetchEvidencePackage(options);
  if (fetched.status !== 'ok') return fetched;
  const saved = saveEvidenceBytes(fetched.bytes, fetched.digest, options);
  if (!saved) {
    return failure('save-failed', 'The verified evidence bytes could not be saved by this browser. No file was created.');
  }
  return {status: 'ok', digest: fetched.digest, byteLength: fetched.byteLength};
}
