// Crash-safe settlement evidence persistence and digest-bound recovery.
// Persists exact JSON bytes via temp-file + fsync + hard-link without overwriting existing files,
// and recovers committed packages strictly by verifying the exact bytes against their SHA-256 digest.
import { createHash, randomUUID } from 'node:crypto';
import { link, lstat, open, realpath, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { EvidenceExportError, MAX_EVIDENCE_BYTES, readEvidenceBytes } from './evidence-export.mjs';

const DIGEST_PATTERN = /^[0-9a-f]{64}$/;
const PRICE_DECISION = /^-?\d+$/;
const V1_KEYS = ['closesAt', 'contractId', 'decision', 'marketId', 'observations', 'question', 'version'];
const EVENT_DECISION_KEYS = ['confidence', 'outcome'];

export class EvidenceRecoveryError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = 'EvidenceRecoveryError';
    this.code = code;
    if (extra.digest !== undefined) this.digest = extra.digest;
    if (extra.conflictingDigest !== undefined) this.conflictingDigest = extra.conflictingDigest;
  }
}

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const isPlainObject = value => value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;
const sameKeys = (value, keys) => {
  const actual = Object.keys(value).sort();
  return actual.length === keys.length && actual.every((key, i) => key === keys[i]);
};
const removeQuietly = async file => { try { await unlink(file); } catch (e) { if (e.code !== 'ENOENT') throw e; } };

function failExport(code, message) {
  throw new EvidenceExportError(code, message);
}

function failRecovery(code, message, extra = {}) {
  throw new EvidenceRecoveryError(code, message, extra);
}

async function resolveEvidenceRoot(root) {
  if (typeof root !== 'string' || root.trim() === '') {
    failExport('INVALID_ARGUMENT', 'Evidence root directory must be a non-empty path');
  }
  let real;
  try {
    real = await realpath(root);
  } catch (e) {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') {
      failExport('ROOT_NOT_FOUND', `Evidence root directory does not exist: ${root}`);
    }
    throw e;
  }
  if (!(await stat(real)).isDirectory()) {
    failExport('ROOT_NOT_DIRECTORY', `Evidence root path is not a directory: ${root}`);
  }
  return real;
}

export function validateCommittedEvidenceShape(bytes, { contractId, marketId } = {}) {
  let evidence;
  try {
    evidence = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    failExport('MALFORMED_JSON', 'Evidence file is not valid UTF-8 JSON');
  }
  const reject = reason => failExport('NOT_V1_EVIDENCE', `Evidence file is not v1 settlement evidence: ${reason}`);
  if (!isPlainObject(evidence)) reject('top level must be a JSON object');
  if (!sameKeys(evidence, V1_KEYS)) reject(`top-level keys must be exactly ${V1_KEYS.join(', ')}`);
  if (evidence.version !== 1) reject('version must be 1');
  if (typeof evidence.contractId !== 'string' || evidence.contractId.trim() === '') reject('contractId must be a non-empty string');
  if (!Number.isInteger(evidence.marketId) || evidence.marketId < 0 || evidence.marketId > 2 ** 32 - 1) reject('marketId must be an unsigned 32-bit integer');
  if (typeof evidence.question !== 'string' || evidence.question === '') reject('question must be a non-empty string');
  if (!Number.isSafeInteger(evidence.closesAt) || evidence.closesAt <= 0) reject('closesAt must be a positive integer');
  if (!Array.isArray(evidence.observations) || evidence.observations.length === 0 || !evidence.observations.every(isPlainObject)) {
    reject('observations must be a non-empty array of objects');
  }
  const priceDecision = typeof evidence.decision === 'string' && PRICE_DECISION.test(evidence.decision);
  const eventDecision = isPlainObject(evidence.decision) && sameKeys(evidence.decision, EVENT_DECISION_KEYS)
    && Number.isInteger(evidence.decision.outcome) && [0, 1].includes(evidence.decision.outcome)
    && Number.isInteger(evidence.decision.confidence) && evidence.decision.confidence >= 8000 && evidence.decision.confidence <= 10000;
  if (!priceDecision && !eventDecision) {
    reject('decision must be a decimal string or an object with integer outcome and confidence');
  }
  if (contractId !== undefined && evidence.contractId !== contractId) {
    failRecovery('EVIDENCE_BINDING_MISMATCH', `Evidence contractId ${evidence.contractId} does not match expected ${contractId}`);
  }
  if (marketId !== undefined && evidence.marketId !== marketId) {
    failRecovery('EVIDENCE_BINDING_MISMATCH', `Evidence marketId ${evidence.marketId} does not match expected ${marketId}`);
  }
  return evidence;
}

export async function persistEvidencePackage({ root, digest, evidence, bytes, maxBytes = MAX_EVIDENCE_BYTES } = {}) {
  if (typeof digest !== 'string' || !DIGEST_PATTERN.test(digest)) {
    failExport('INVALID_DIGEST', 'Digest must be exactly 64 lowercase hexadecimal characters');
  }
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
    failExport('INVALID_ARGUMENT', 'maxBytes must be a positive integer');
  }
  const rawBytes = bytes !== undefined
    ? (Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes))
    : Buffer.from(JSON.stringify(evidence), 'utf8');

  if (rawBytes.length === 0) failExport('EMPTY', 'Refusing to persist empty evidence bytes');
  if (rawBytes.length > maxBytes) failExport('TOO_LARGE', `Evidence payload is ${rawBytes.length} bytes; the limit is ${maxBytes} bytes`);

  const actualDigest = sha256(rawBytes);
  if (actualDigest !== digest) {
    failExport('DIGEST_MISMATCH', `Refusing to persist evidence: bytes hash to ${actualDigest}, expected ${digest}`);
  }
  validateCommittedEvidenceShape(rawBytes);

  const realRoot = await resolveEvidenceRoot(root);
  const finalPath = join(realRoot, `${digest}.json`);

  const existingStat = await lstat(finalPath).catch(e => {
    if (e.code === 'ENOENT') return null;
    throw e;
  });
  if (existingStat) {
    // Existing file must already match the committed digest and exact bytes; never overwrite or regenerate.
    const existingBytes = await readEvidenceBytes({ root: realRoot, digest, maxBytes });
    if (!existingBytes.equals(rawBytes)) {
      failRecovery('EVIDENCE_BYTES_CONFLICT', `Committed evidence file ${digest}.json already exists with different bytes`, { digest });
    }
    return { created: false, digest, bytes: existingBytes.length, path: finalPath };
  }

  const tmpPath = join(realRoot, `.${digest}.${process.pid}.${randomUUID()}.tmp`);
  let linked = false;
  let verified = false;
  try {
    const handle = await open(tmpPath, 'wx', 0o600);
    try {
      await handle.writeFile(rawBytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await link(tmpPath, finalPath);
      linked = true;
    } catch (e) {
      if (e.code === 'EEXIST') {
        const existingBytes = await readEvidenceBytes({ root: realRoot, digest, maxBytes });
        if (!existingBytes.equals(rawBytes)) {
          failRecovery('EVIDENCE_BYTES_CONFLICT', `Committed evidence file ${digest}.json already exists with different bytes`, { digest });
        }
        return { created: false, digest, bytes: existingBytes.length, path: finalPath };
      }
      failExport('LINK_FAILED', `Could not create ${finalPath} (${e.code ?? 'unknown error'})`);
    }
    const persistedBytes = await readEvidenceBytes({ root: realRoot, digest, maxBytes });
    if (!persistedBytes.equals(rawBytes)) {
      failExport('WRITE_VERIFY_FAILED', `Persisted file for ${digest} did not match source bytes`);
    }
    verified = true;
    return { created: true, digest, bytes: persistedBytes.length, path: finalPath };
  } finally {
    if (linked && !verified) await removeQuietly(finalPath).catch(() => {});
    await removeQuietly(tmpPath).catch(() => {});
  }
}

export async function recoverEvidencePackage({ root, digest, contractId, marketId, maxBytes = MAX_EVIDENCE_BYTES } = {}) {
  let bytes;
  try {
    bytes = await readEvidenceBytes({ root, digest, maxBytes });
  } catch (error) {
    if (error instanceof EvidenceExportError) {
      error.digest = digest;
    }
    throw error;
  }
  const evidence = validateCommittedEvidenceShape(bytes, { contractId, marketId });
  return { digest, bytes, evidence };
}

export function createWorkerEvidenceStore(root, { maxBytes = MAX_EVIDENCE_BYTES } = {}) {
  return {
    root,
    saveEvidence: (digest, body) => persistEvidencePackage({ root, digest, evidence: body, maxBytes }),
    loadEvidence: (digest, expected = {}) => recoverEvidencePackage({ root, digest, ...expected, maxBytes }),
  };
}

export { EvidenceExportError };
