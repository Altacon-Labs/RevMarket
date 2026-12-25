// Browser-compatible verification of a locally selected settlement evidence file.
//
// The worker writes v1 evidence as JSON.stringify(evidence) and records sha256 of those
// exact bytes on chain (Market.evidence). This module hashes the original file bytes with
// WebCrypto and then checks that the v1 fields bind to the selected market. It never
// uploads or fetches anything: the bytes stay in the browser.
export const MAX_EVIDENCE_BYTES = 1024 * 1024; // Same limit as service/evidence-export.mjs.

const HEX64 = /^[0-9a-f]{64}$/;
const ZERO = /^0{64}$/;
const CONTRACT_ID = /^C[A-Z2-7]{55}$/;
const PRICE_DECISION = /^-?\d+$/;
const V1_KEYS = ['closesAt', 'contractId', 'decision', 'marketId', 'observations', 'question', 'version'];
const V2_KEYS = ['closesAt', 'contractId', 'decision', 'marketId', 'network', 'observations', 'question', 'rulesDigest', 'version'];
const EVENT_DECISION_KEYS = ['confidence', 'outcome'];

const isPlainObject = value =>
  value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;
const sameKeys = (value, keys) => {
  const actual = Object.keys(value).sort();
  return actual.length === keys.length && actual.every((key, i) => key === keys[i]);
};

/** Normalize contract bytes (Uint8Array / number[] / hex string) to lowercase hex. */
export function bytesToHex(value) {
  if (value == null) return null;
  if (typeof value === 'string') {
    const hex = value.trim().toLowerCase();
    return HEX64.test(hex) ? hex : null;
  }
  let bytes;
  if (value instanceof Uint8Array) bytes = value;
  else if (Array.isArray(value) && value.every(byte => Number.isInteger(byte) && byte >= 0 && byte <= 255)) bytes = Uint8Array.from(value);
  else return null;
  if (bytes.byteLength !== 32) return null;
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

/** Classify the market's recorded evidence commitment before any file is selected. */
export function digestOfMarket(market) {
  const hex = bytesToHex(market?.evidence);
  if (!hex) return {state: 'missing', hex: null};
  if (ZERO.test(hex)) return {state: 'zero', hex};
  return {state: 'available', hex};
}

async function sha256Hex(bytes) {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error('WebCrypto SHA-256 is unavailable');
  const input = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const digest = await subtle.digest('SHA-256', input);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

function toBytes(value) {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  return null;
}

/** Parse and validate the v1 or v2 shape without rewriting or re-serializing the bytes. */
function validateEvidence(bytes) {
  let evidence;
  try {
    evidence = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes));
  } catch {
    return {status: 'malformed'};
  }
  if (!isPlainObject(evidence)) return {status: 'not-v1', reason: 'top-level must be a JSON object'};

  if (evidence.version === 2) {
    const reject = reason => ({status: 'not-v2', reason});
    if (!sameKeys(evidence, V2_KEYS)) return reject(`top-level keys must be exactly ${V2_KEYS.join(', ')}`);
    const {network, contractId, marketId, rulesDigest, question, closesAt, observations, decision} = evidence;
    if (typeof network !== 'string' || network.trim() === '' || network.length > 128) return reject('network must be a non-empty string');
    if (typeof contractId !== 'string' || !CONTRACT_ID.test(contractId)) return reject('contractId must be a Stellar contract address');
    if (marketId !== null && (!Number.isInteger(marketId) || marketId < 0 || marketId > 2 ** 32 - 1)) return reject('marketId must be null or an unsigned 32-bit integer');
    if (typeof rulesDigest !== 'string' || !HEX64.test(rulesDigest) || ZERO.test(rulesDigest)) return reject('rulesDigest must be a non-zero 64-character lowercase hex digest');
    if (typeof question !== 'string' || question === '') return reject('question must be a non-empty string');
    if (!Number.isSafeInteger(closesAt) || closesAt <= 0) return reject('closesAt must be a positive integer');
    if (!Array.isArray(observations) || observations.length === 0 || !observations.every(isPlainObject)) return reject('observations must be a non-empty array of objects');
    const priceDecision = typeof decision === 'string' && PRICE_DECISION.test(decision);
    const eventDecision = isPlainObject(decision) && sameKeys(decision, EVENT_DECISION_KEYS)
      && Number.isInteger(decision.outcome) && Number.isInteger(decision.confidence);
    if (!priceDecision && !eventDecision) return reject('decision must be a decimal string or an object with integer outcome and confidence');
    return {status: 'valid', evidence};
  }

  const reject = reason => ({status: 'not-v1', reason});
  if (!sameKeys(evidence, V1_KEYS)) return reject(`top-level keys must be exactly ${V1_KEYS.join(', ')}`);
  const {version, contractId, marketId, question, closesAt, observations, decision} = evidence;
  if (version !== 1) return reject('version must be 1 or 2');
  if (typeof contractId !== 'string' || !CONTRACT_ID.test(contractId)) return reject('contractId must be a Stellar contract address');
  if (!Number.isInteger(marketId) || marketId < 0 || marketId > 2 ** 32 - 1) return reject('marketId must be an unsigned 32-bit integer');
  if (typeof question !== 'string' || question === '') return reject('question must be a non-empty string');
  if (!Number.isSafeInteger(closesAt) || closesAt <= 0) return reject('closesAt must be a positive integer');
  if (!Array.isArray(observations) || observations.length === 0 || !observations.every(isPlainObject)) return reject('observations must be a non-empty array of objects');
  const priceDecision = typeof decision === 'string' && PRICE_DECISION.test(decision);
  const eventDecision = isPlainObject(decision) && sameKeys(decision, EVENT_DECISION_KEYS)
    && Number.isInteger(decision.outcome) && Number.isInteger(decision.confidence);
  if (!priceDecision && !eventDecision) return reject('decision must be a decimal string or an object with integer outcome and confidence');
  return {status: 'valid', evidence};
}

/**
 * Verify a selected file against a market's recorded commitment.
 *
 * @returns {Promise<{status: string, [key: string]: unknown}>} one of
 *   missing-digest | zero-digest | empty | too-large | unsupported |
 *   integrity | malformed | not-v1 | not-v2 | binding | ok
 */
export async function verifyEvidenceBytes({bytes, market, contractId, network, rulesDigest, maxBytes = MAX_EVIDENCE_BYTES} = {}) {
  const digest = digestOfMarket(market);
  if (digest.state === 'missing') return {status: 'missing-digest'};
  if (digest.state === 'zero') return {status: 'zero-digest'};

  const view = toBytes(bytes);
  if (!view) return {status: 'empty'};
  if (view.byteLength === 0) return {status: 'empty'};
  if (view.byteLength > maxBytes) return {status: 'too-large'};

  let actual;
  try {
    actual = await sha256Hex(view);
  } catch {
    return {status: 'unsupported'};
  }
  if (actual !== digest.hex) return {status: 'integrity', expected: digest.hex, actual};

  const parsed = validateEvidence(view);
  if (parsed.status !== 'valid') return parsed;
  const evidence = parsed.evidence;

  const rawExpectedRulesDigest = bytesToHex(rulesDigest ?? market?.rules_digest ?? market?.rulesDigest);
  const expectedRulesDigest = rawExpectedRulesDigest && !ZERO.test(rawExpectedRulesDigest) ? rawExpectedRulesDigest : null;

  if (evidence.version === 2) {
    const rawNetwork = network ?? market?.network;
    const expectedNetwork = typeof rawNetwork === 'string' && rawNetwork.trim() !== '' ? rawNetwork : null;
    if (!expectedNetwork || evidence.network !== expectedNetwork) {
      return {status: 'binding', field: 'network', expected: expectedNetwork, actual: evidence.network};
    }
    const rawContractId = contractId ?? market?.address ?? market?.contractId;
    const expectedContractId = typeof rawContractId === 'string' && rawContractId !== '' ? rawContractId : null;
    if (!expectedContractId || evidence.contractId !== expectedContractId) {
      return {status: 'binding', field: 'contractId', expected: expectedContractId, actual: evidence.contractId};
    }
    const expectedMarketId = market?.id != null && Number.isFinite(Number(market.id)) ? Number(market.id) : null;
    if (evidence.marketId !== expectedMarketId) {
      return {status: 'binding', field: 'marketId', expected: expectedMarketId, actual: evidence.marketId};
    }
    if (!expectedRulesDigest || evidence.rulesDigest !== expectedRulesDigest) {
      return {status: 'binding', field: 'rulesDigest', expected: expectedRulesDigest, actual: evidence.rulesDigest};
    }
    const optionalChecks = [
      ['question', evidence.question, typeof market?.question === 'string' ? market.question : undefined],
      ['closesAt', evidence.closesAt, market?.closes_at == null ? undefined : Number(market.closes_at)],
    ];
    for (const [field, actualValue, expected] of optionalChecks) {
      if (expected === undefined) continue;
      if (actualValue !== expected) return {status: 'binding', field, expected, actual: actualValue};
    }
  } else {
    if (expectedRulesDigest) {
      return {status: 'binding', field: 'rulesDigest', expected: expectedRulesDigest, actual: null};
    }
    const checks = [
      ['contractId', evidence.contractId, typeof contractId === 'string' && contractId !== '' ? contractId : undefined],
      ['marketId', evidence.marketId, Number.isFinite(Number(market?.id)) ? Number(market.id) : undefined],
      ['question', evidence.question, typeof market?.question === 'string' ? market.question : undefined],
      ['closesAt', evidence.closesAt, market?.closes_at == null ? undefined : Number(market.closes_at)],
    ];
    for (const [field, actualValue, expected] of checks) {
      if (expected === undefined) continue;
      if (actualValue !== expected) return {status: 'binding', field, expected, actual: actualValue};
    }
  }

  return {
    status: 'ok',
    version: evidence.version,
    digest: digest.hex,
    bytes: view.byteLength,
    closesAt: evidence.closesAt,
    ...(evidence.version === 2 ? {
      network: evidence.network,
      contractId: evidence.contractId,
      marketId: evidence.marketId,
      rulesDigest: evidence.rulesDigest,
    } : {}),
    observations: evidence.observations.map(obs => ({
      source: typeof obs.source === 'string' ? obs.source : null,
      observedAt: obs.observedAt ?? null,
    })),
  };
}

export const FACTUAL_CORRECTNESS_NOTE =
  'Digest match verifies these bytes against the recorded commitment; it does not verify the outcome or source truthfulness.';

/**
 * Classify settlement evidence availability and verification status separately from outcome state.
 *
 * Returns one of four explicit states:
 *   - `not-published`: no on-chain evidence digest is published (pending, refundable, missing, or all-zero)
 *   - `available`: a non-zero on-chain digest is published and ready for local verification
 *   - `locally-verifiable`: a local file passed SHA-256 byte integrity and market/digest binding checks
 *   - `mismatched`: a local file failed byte integrity, market/digest binding, or v1 schema validation
 *
 * Missing or all-zero evidence is never marked verified.
 */
export function classifyEvidenceStatus({market, contractId = null, refundable = false, verificationResult = null} = {}) {
  const digest = digestOfMarket(market);
  const marketId = Number.isFinite(Number(market?.id)) ? Number(market.id) : null;
  const normalizedContractId = typeof contractId === 'string' && contractId.trim() !== '' ? contractId.trim() : null;
  const settled = market?.status === 2 && !refundable;

  const baseBinding = {
    marketId,
    contractId: normalizedContractId,
    digest: digest.state === 'available' ? digest.hex : null,
    bound: false,
  };

  if (!market) {
    return {
      state: 'not-published',
      label: 'Not published',
      verified: false,
      reason: 'missing-market',
      summary: 'No market record is available, so settlement evidence is not published.',
      binding: baseBinding,
      byteIntegrity: 'unavailable',
      factualCorrectness: 'not-verified',
      factualNote: FACTUAL_CORRECTNESS_NOTE,
    };
  }

  if (refundable && market.status !== 2) {
    return {
      state: 'not-published',
      label: 'Not published',
      verified: false,
      reason: 'refund-path',
      summary: 'This market is on the refund path; settlement evidence is not published or required.',
      binding: baseBinding,
      byteIntegrity: 'unavailable',
      factualCorrectness: 'not-verified',
      factualNote: FACTUAL_CORRECTNESS_NOTE,
    };
  }

  if (!settled) {
    return {
      state: 'not-published',
      label: 'Not published',
      verified: false,
      reason: 'pending-settlement',
      summary: 'Settlement evidence is not published yet because the market has not settled.',
      binding: baseBinding,
      byteIntegrity: 'unavailable',
      factualCorrectness: 'not-verified',
      factualNote: FACTUAL_CORRECTNESS_NOTE,
    };
  }

  if (digest.state === 'missing') {
    return {
      state: 'not-published',
      label: 'Not published',
      verified: false,
      reason: 'missing-digest',
      summary: 'No on-chain evidence digest is published for this settled market; missing evidence cannot be verified.',
      binding: baseBinding,
      byteIntegrity: 'unavailable',
      factualCorrectness: 'not-verified',
      factualNote: FACTUAL_CORRECTNESS_NOTE,
    };
  }

  if (digest.state === 'zero') {
    return {
      state: 'not-published',
      label: 'Not published',
      verified: false,
      reason: 'zero-digest',
      summary: 'The on-chain digest is an all-zero placeholder; treat this as unpublished evidence that cannot be verified.',
      binding: baseBinding,
      byteIntegrity: 'unavailable',
      factualCorrectness: 'not-verified',
      factualNote: FACTUAL_CORRECTNESS_NOTE,
    };
  }

  if (!verificationResult) {
    return {
      state: 'available',
      label: 'Available',
      verified: false,
      reason: 'unverified',
      summary: 'An on-chain evidence digest is published. Select the exported v1 JSON file to verify byte integrity and market binding locally.',
      binding: baseBinding,
      byteIntegrity: 'unchecked',
      factualCorrectness: 'not-verified',
      factualNote: FACTUAL_CORRECTNESS_NOTE,
    };
  }

  if (verificationResult.status === 'ok') {
    if (verificationResult.digest !== digest.hex) {
      return {
        state: 'mismatched',
        label: 'Mismatched',
        verified: false,
        reason: 'digest-binding-mismatch',
        summary: 'The verified file digest does not match this market’s recorded on-chain digest.',
        binding: baseBinding,
        byteIntegrity: 'mismatched',
        factualCorrectness: 'not-verified',
        factualNote: FACTUAL_CORRECTNESS_NOTE,
      };
    }

    return {
      state: 'locally-verifiable',
      label: 'Locally verifiable',
      verified: true,
      reason: 'verified',
      summary: 'Byte integrity and market/digest binding verified locally. This confirms file bytes match the on-chain commitment, not factual correctness of the outcome.',
      binding: {
        ...baseBinding,
        bound: true,
      },
      byteIntegrity: 'verified',
      factualCorrectness: 'not-verified',
      factualNote: FACTUAL_CORRECTNESS_NOTE,
    };
  }

  if (verificationResult.status === 'integrity') {
    return {
      state: 'mismatched',
      label: 'Mismatched',
      verified: false,
      reason: 'integrity-mismatch',
      summary: 'Selected file bytes do not match the on-chain SHA-256 digest.',
      binding: baseBinding,
      byteIntegrity: 'mismatched',
      factualCorrectness: 'not-verified',
      factualNote: FACTUAL_CORRECTNESS_NOTE,
    };
  }

  if (verificationResult.status === 'binding') {
    return {
      state: 'mismatched',
      label: 'Mismatched',
      verified: false,
      reason: 'binding-mismatch',
      mismatchField: verificationResult.field,
      summary: `Selected file matches the digest bytes, but its ${verificationResult.field} does not bind to this market.`,
      binding: baseBinding,
      byteIntegrity: 'verified',
      factualCorrectness: 'not-verified',
      factualNote: FACTUAL_CORRECTNESS_NOTE,
    };
  }

  if (verificationResult.status === 'malformed' || verificationResult.status === 'not-v1') {
    return {
      state: 'mismatched',
      label: 'Mismatched',
      verified: false,
      reason: verificationResult.status === 'malformed' ? 'malformed-json' : 'unsupported-schema',
      summary: verificationResult.status === 'malformed'
        ? 'Selected file is not valid UTF-8 JSON and cannot bind to this market.'
        : 'Selected file is not valid version-1 settlement evidence and cannot bind to this market.',
      binding: baseBinding,
      byteIntegrity: 'verified',
      factualCorrectness: 'not-verified',
      factualNote: FACTUAL_CORRECTNESS_NOTE,
    };
  }

  return {
    state: 'available',
    label: 'Available',
    verified: false,
    reason: verificationResult.status || 'unverified',
    summary: 'An on-chain evidence digest is published, but the selected file could not be checked locally.',
    binding: baseBinding,
    byteIntegrity: 'unchecked',
    factualCorrectness: 'not-verified',
    factualNote: FACTUAL_CORRECTNESS_NOTE,
  };
}
