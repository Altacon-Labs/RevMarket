import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {
  FACTUAL_CORRECTNESS_NOTE,
  MAX_EVIDENCE_BYTES,
  bytesToHex,
  classifyEvidenceStatus,
  digestOfMarket,
  verifyEvidenceBytes,
} from '../frontend/src/lib/evidence-verify.mjs';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const FIXTURE_DIGEST = '7a52df7e56ccf05cef40ec4f8e2958f779b24824855a82091731e7d7a4360051';
const FIXTURE_FILE = join(repoRoot, 'docs', 'smoke-evidence', `${FIXTURE_DIGEST}.json`);
const FIXTURE_MARKET = {
  id: 0,
  question: 'Integration fixture: deterministic YES (not a real-world event)',
  closes_at: 1793201196,
  outcome: 0,
  confidence: 9000,
  status: 2,
};
const FIXTURE_CONTRACT = 'CCRZ7JKPNKRLPJO5XWF5WBBDOIU3UXCNP3PDEQ3YHYV4CVDC6WTHZ323';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const bytesFromHex = hex => Uint8Array.from(Buffer.from(hex, 'hex'));
const fixtureBytes = () => readFile(FIXTURE_FILE);
const marketWith = (evidence, extra = {}) => ({...FIXTURE_MARKET, evidence, ...extra});
const verify = (bytes, market, contractId = FIXTURE_CONTRACT) => verifyEvidenceBytes({bytes, market, contractId});

test('digestOfMarket classifies missing, all-zero, invalid and available evidence', () => {
  assert.deepEqual(digestOfMarket({evidence: null}), {state: 'missing', hex: null});
  assert.deepEqual(digestOfMarket({}), {state: 'missing', hex: null});
  assert.deepEqual(digestOfMarket({evidence: new Uint8Array(32)}), {state: 'zero', hex: '0'.repeat(64)});
  assert.equal(digestOfMarket({evidence: new Uint8Array(31)}).state, 'missing');
  assert.equal(digestOfMarket({evidence: 'not-hex'}).state, 'missing');
  assert.deepEqual(
    digestOfMarket({evidence: bytesFromHex(FIXTURE_DIGEST)}),
    {state: 'available', hex: FIXTURE_DIGEST},
  );
  assert.equal(bytesToHex(Array(32).fill(0xff)), 'ff'.repeat(32));
  assert.equal(bytesToHex(FIXTURE_DIGEST.toUpperCase()), FIXTURE_DIGEST);
});

test('the saved smoke fixture verifies against its digest and market binding', async () => {
  const result = await verify(await fixtureBytes(), marketWith(bytesFromHex(FIXTURE_DIGEST)));
  assert.equal(result.status, 'ok');
  assert.equal(result.digest, FIXTURE_DIGEST);
  assert.equal(result.bytes, 713);
});

test('a single changed byte fails integrity and shows both hashes', async () => {
  const bytes = await fixtureBytes();
  bytes[100] ^= 0x01;
  const result = await verify(bytes, marketWith(bytesFromHex(FIXTURE_DIGEST)));
  assert.equal(result.status, 'integrity');
  assert.equal(result.expected, FIXTURE_DIGEST);
  assert.equal(result.actual, sha256(bytes));
});

test('whitespace or re-serialization fails integrity even though the JSON is equivalent', async () => {
  const bytes = Buffer.from(JSON.stringify(JSON.parse((await fixtureBytes()).toString('utf8')), null, 2));
  const result = await verify(bytes, marketWith(bytesFromHex(FIXTURE_DIGEST)));
  assert.equal(result.status, 'integrity');
});

test('a matching file still fails when the contract, market, question or close time does not bind', async () => {
  const bytes = await fixtureBytes();
  const market = marketWith(bytesFromHex(FIXTURE_DIGEST));

  assert.equal((await verify(bytes, market, 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF')).status, 'binding');
  assert.equal((await verify(bytes, market, 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF')).field, 'contractId');
  assert.equal((await verify(bytes, {...market, id: 1})).field, 'marketId');
  assert.equal((await verify(bytes, {...market, question: 'A different question'})).field, 'question');
  assert.equal((await verify(bytes, {...market, closes_at: 1793201197})).field, 'closesAt');
});

test('an unsupported version fails after a matching digest', async () => {
  const body = JSON.parse((await fixtureBytes()).toString('utf8'));
  const bytes = Buffer.from(JSON.stringify({...body, version: 3}));
  const result = await verify(bytes, marketWith(bytesFromHex(sha256(bytes))));
  assert.equal(result.status, 'not-v1');
  assert.match(result.reason, /version/);
});

test('malformed JSON fails after a matching digest', async () => {
  const bytes = Buffer.from('not json: private-marker');
  const result = await verify(bytes, marketWith(bytesFromHex(sha256(bytes))));
  assert.equal(result.status, 'malformed');
  assert.ok(!JSON.stringify(result).includes('private-marker'));
});

test('empty and oversized files have dedicated states before hashing', async () => {
  const market = marketWith(bytesFromHex(FIXTURE_DIGEST));
  assert.equal((await verify(new Uint8Array(0), market)).status, 'empty');
  const oversized = Buffer.alloc(MAX_EVIDENCE_BYTES + 1, 0x20);
  assert.equal((await verify(oversized, market)).status, 'too-large');
});

test('missing and all-zero on-chain digests cannot verify any file', async () => {
  const bytes = await fixtureBytes();
  assert.equal((await verify(bytes, marketWith(null))).status, 'missing-digest');
  assert.equal((await verify(bytes, marketWith(new Uint8Array(32)))).status, 'zero-digest');
});

const RULES_DIGEST_A = '64e154c9898827651153a989e28a5674e8c92c179221b55264784d491c6306e9';
const RULES_DIGEST_B = '1111111111111111111111111111111111111111111111111111111111111111';
const OTHER_CONTRACT = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';

function makeV2Evidence(overrides = {}) {
  return {
    version: 2,
    network: 'testnet',
    contractId: FIXTURE_CONTRACT,
    marketId: null,
    rulesDigest: RULES_DIGEST_A,
    question: FIXTURE_MARKET.question,
    closesAt: FIXTURE_MARKET.closes_at,
    observations: [{source: 'coinbase', observedAt: 1793201200, price: '1000010000000'}],
    decision: '1000010000000',
    ...overrides,
  };
}

test('v2 evidence verifies when digest, network, market identity, and canonical rules digest match chain state', async () => {
  const evidence = makeV2Evidence();
  const bytes = Buffer.from(JSON.stringify(evidence));
  const market = {
    address: FIXTURE_CONTRACT,
    network: 'testnet',
    rules_digest: bytesFromHex(RULES_DIGEST_A),
    question: FIXTURE_MARKET.question,
    closes_at: FIXTURE_MARKET.closes_at,
    status: 2,
    evidence: bytesFromHex(sha256(bytes)),
  };
  const result = await verifyEvidenceBytes({bytes, market});
  assert.equal(result.status, 'ok');
  assert.equal(result.version, 2);
  assert.equal(result.network, 'testnet');
  assert.equal(result.contractId, FIXTURE_CONTRACT);
  assert.equal(result.marketId, null);
  assert.equal(result.rulesDigest, RULES_DIGEST_A);
});

test('v2 evidence for another market, network, or rule revision is rejected explicitly', async () => {
  const evidence = makeV2Evidence({marketId: 7});
  const bytes = Buffer.from(JSON.stringify(evidence));
  const baseMarket = {
    id: 7,
    address: FIXTURE_CONTRACT,
    network: 'testnet',
    rules_digest: bytesFromHex(RULES_DIGEST_A),
    question: FIXTURE_MARKET.question,
    closes_at: FIXTURE_MARKET.closes_at,
    status: 2,
    evidence: bytesFromHex(sha256(bytes)),
  };

  // Wrong contract / market identity
  const wrongContract = await verifyEvidenceBytes({bytes, market: {...baseMarket, address: OTHER_CONTRACT}});
  assert.equal(wrongContract.status, 'binding');
  assert.equal(wrongContract.field, 'contractId');

  // Wrong marketId
  const wrongMarketId = await verifyEvidenceBytes({bytes, market: {...baseMarket, id: 8}});
  assert.equal(wrongMarketId.status, 'binding');
  assert.equal(wrongMarketId.field, 'marketId');

  // Wrong network
  const wrongNetwork = await verifyEvidenceBytes({bytes, market: {...baseMarket, network: 'futurenet'}});
  assert.equal(wrongNetwork.status, 'binding');
  assert.equal(wrongNetwork.field, 'network');

  // Missing chain network fails closed
  const missingNetwork = await verifyEvidenceBytes({bytes, market: {...baseMarket, network: undefined}});
  assert.equal(missingNetwork.status, 'binding');
  assert.equal(missingNetwork.field, 'network');

  // Wrong rule revision (different canonical rules digest)
  const wrongRules = await verifyEvidenceBytes({bytes, market: {...baseMarket, rules_digest: bytesFromHex(RULES_DIGEST_B)}});
  assert.equal(wrongRules.status, 'binding');
  assert.equal(wrongRules.field, 'rulesDigest');

  // Missing or all-zero chain rules digest fails closed
  const missingRules = await verifyEvidenceBytes({bytes, market: {...baseMarket, rules_digest: null}});
  assert.equal(missingRules.status, 'binding');
  assert.equal(missingRules.field, 'rulesDigest');

  const zeroRules = await verifyEvidenceBytes({bytes, market: {...baseMarket, rules_digest: new Uint8Array(32)}});
  assert.equal(zeroRules.status, 'binding');
  assert.equal(zeroRules.field, 'rulesDigest');
});

test('v1 evidence is rejected for a market that records a canonical rules digest on chain', async () => {
  const bytes = await fixtureBytes();
  const market = marketWith(bytesFromHex(FIXTURE_DIGEST), {
    rules_digest: bytesFromHex(RULES_DIGEST_A),
  });
  const result = await verify(bytes, market);
  assert.equal(result.status, 'binding');
  assert.equal(result.field, 'rulesDigest');
  assert.equal(result.expected, RULES_DIGEST_A);
  assert.equal(result.actual, null);
});

test('malformed v2 evidence fails with not-v2 and explicit reason', async () => {
  const zeroRulesEvidence = makeV2Evidence({rulesDigest: '0'.repeat(64)});
  const bytes = Buffer.from(JSON.stringify(zeroRulesEvidence));
  const market = {
    address: FIXTURE_CONTRACT,
    network: 'testnet',
    rules_digest: bytesFromHex(RULES_DIGEST_A),
    evidence: bytesFromHex(sha256(bytes)),
  };
  const result = await verifyEvidenceBytes({bytes, market});
  assert.equal(result.status, 'not-v2');
  assert.match(result.reason, /rulesDigest/);

  const missingField = {...makeV2Evidence()};
  delete missingField.network;
  const missingBytes = Buffer.from(JSON.stringify(missingField));
  const missingResult = await verifyEvidenceBytes({
    bytes: missingBytes,
    market: {...market, evidence: bytesFromHex(sha256(missingBytes))},
  });
  assert.equal(missingResult.status, 'not-v2');
  assert.match(missingResult.reason, /top-level keys/);
});

test('classifyEvidenceStatus reports not-published for pending, refundable, missing, and all-zero evidence and never marks them verified', () => {
  const forgedOk = {status: 'ok', digest: FIXTURE_DIGEST};

  const pending = classifyEvidenceStatus({
    market: marketWith(bytesFromHex(FIXTURE_DIGEST), {status: 0}),
    contractId: FIXTURE_CONTRACT,
    verificationResult: forgedOk,
  });
  assert.equal(pending.state, 'not-published');
  assert.equal(pending.verified, false);
  assert.equal(pending.reason, 'pending-settlement');
  assert.equal(pending.byteIntegrity, 'unavailable');
  assert.equal(pending.factualCorrectness, 'not-verified');

  const refundable = classifyEvidenceStatus({
    market: marketWith(null, {status: 3}),
    contractId: FIXTURE_CONTRACT,
    refundable: true,
    verificationResult: forgedOk,
  });
  assert.equal(refundable.state, 'not-published');
  assert.equal(refundable.verified, false);
  assert.equal(refundable.reason, 'refund-path');

  const missing = classifyEvidenceStatus({
    market: marketWith(null),
    contractId: FIXTURE_CONTRACT,
    verificationResult: forgedOk,
  });
  assert.equal(missing.state, 'not-published');
  assert.equal(missing.verified, false);
  assert.equal(missing.reason, 'missing-digest');
  assert.equal(missing.binding.digest, null);
  assert.equal(missing.binding.bound, false);

  const zero = classifyEvidenceStatus({
    market: marketWith(new Uint8Array(32)),
    contractId: FIXTURE_CONTRACT,
    verificationResult: forgedOk,
  });
  assert.equal(zero.state, 'not-published');
  assert.equal(zero.verified, false);
  assert.equal(zero.reason, 'zero-digest');
  assert.equal(zero.binding.digest, null);
});

test('classifyEvidenceStatus distinguishes available, locally-verifiable, and mismatched states with market/digest binding', async () => {
  const market = marketWith(bytesFromHex(FIXTURE_DIGEST));

  const available = classifyEvidenceStatus({market, contractId: FIXTURE_CONTRACT});
  assert.equal(available.state, 'available');
  assert.equal(available.verified, false);
  assert.equal(available.byteIntegrity, 'unchecked');
  assert.equal(available.factualCorrectness, 'not-verified');
  assert.deepEqual(available.binding, {
    marketId: 0,
    contractId: FIXTURE_CONTRACT,
    digest: FIXTURE_DIGEST,
    bound: false,
  });

  const okResult = await verify(await fixtureBytes(), market);
  const locallyVerifiable = classifyEvidenceStatus({
    market,
    contractId: FIXTURE_CONTRACT,
    verificationResult: okResult,
  });
  assert.equal(locallyVerifiable.state, 'locally-verifiable');
  assert.equal(locallyVerifiable.verified, true);
  assert.equal(locallyVerifiable.byteIntegrity, 'verified');
  assert.equal(locallyVerifiable.factualCorrectness, 'not-verified');
  assert.equal(locallyVerifiable.factualNote, FACTUAL_CORRECTNESS_NOTE);
  assert.equal(locallyVerifiable.binding.bound, true);
  assert.equal(locallyVerifiable.binding.digest, FIXTURE_DIGEST);

  const tampered = await fixtureBytes();
  tampered[0] ^= 0x01;
  const integrityResult = await verify(tampered, market);
  const integrityMismatch = classifyEvidenceStatus({
    market,
    contractId: FIXTURE_CONTRACT,
    verificationResult: integrityResult,
  });
  assert.equal(integrityMismatch.state, 'mismatched');
  assert.equal(integrityMismatch.verified, false);
  assert.equal(integrityMismatch.reason, 'integrity-mismatch');
  assert.equal(integrityMismatch.byteIntegrity, 'mismatched');
  assert.equal(integrityMismatch.binding.bound, false);

  const bindingResult = await verify(await fixtureBytes(), {...market, id: 7});
  const bindingMismatch = classifyEvidenceStatus({
    market: {...market, id: 7},
    contractId: FIXTURE_CONTRACT,
    verificationResult: bindingResult,
  });
  assert.equal(bindingMismatch.state, 'mismatched');
  assert.equal(bindingMismatch.verified, false);
  assert.equal(bindingMismatch.reason, 'binding-mismatch');
  assert.equal(bindingMismatch.mismatchField, 'marketId');
  assert.equal(bindingMismatch.byteIntegrity, 'verified');
  assert.equal(bindingMismatch.binding.bound, false);

  const staleDigestMismatch = classifyEvidenceStatus({
    market,
    contractId: FIXTURE_CONTRACT,
    verificationResult: {status: 'ok', digest: 'f'.repeat(64)},
  });
  assert.equal(staleDigestMismatch.state, 'mismatched');
  assert.equal(staleDigestMismatch.verified, false);
  assert.equal(staleDigestMismatch.reason, 'digest-binding-mismatch');
});
