import { sc, normalizeMarket, Networks } from '../shared/stellar.mjs';
import { digest, resolvePrice, resolveEvent } from './policy.mjs';

const HEX64 = /^[0-9a-f]{64}$/;
const ZERO64 = /^0{64}$/;
const CONTRACT_ID = /^C[A-Z2-7]{55}$/;

function normalizeRulesDigest(value) {
  if (value == null) return null;
  if (typeof value === 'string') {
    const hex = value.trim().toLowerCase();
    return HEX64.test(hex) && !ZERO64.test(hex) ? hex : null;
  }
  let bytes;
  if (value instanceof Uint8Array) bytes = value;
  else if (Array.isArray(value) && value.every(b => Number.isInteger(b) && b >= 0 && b <= 255)) bytes = Uint8Array.from(value);
  else return null;
  if (bytes.byteLength !== 32) return null;
  const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
  return ZERO64.test(hex) ? null : hex;
}

export function buildEvidenceCommitment({version = 1, network, contractId, marketId, rulesDigest, question, closesAt, observations, decision}) {
  if (version === 2) {
    if (typeof network !== 'string' || network.trim() === '' || network.length > 128) {
      throw new Error('v2 evidence commitment requires a non-empty network identifier');
    }
    if (typeof contractId !== 'string' || !CONTRACT_ID.test(contractId)) {
      throw new Error('v2 evidence commitment requires a valid Stellar contract address');
    }
    if (marketId !== null && (!Number.isInteger(marketId) || marketId < 0 || marketId > 2 ** 32 - 1)) {
      throw new Error('v2 evidence commitment requires marketId to be null or an unsigned 32-bit integer');
    }
    const normalizedRulesDigest = normalizeRulesDigest(rulesDigest);
    if (!normalizedRulesDigest) {
      throw new Error('v2 evidence commitment requires a non-zero 64-character canonical rulesDigest');
    }
    return {
      version: 2,
      network,
      contractId,
      marketId,
      rulesDigest: normalizedRulesDigest,
      question,
      closesAt,
      observations,
      decision,
    };
  }
  return {version: 1, contractId, marketId, question, closesAt, observations, decision};
}

export async function processMarket({client, source, sign, id, providers, saveEvidence, attemptStore, onMarketRead, network = Networks.TESTNET, rulesDigest, evidenceVersion, now = () => Math.floor(Date.now()/1000)}) {
  let m = normalizeMarket(await client.read(source, 'get_market', [sc.u32(id)]));
  const closesAt = Number(m.closes_at);
  await onMarketRead?.({id, closesAt, deadline:Number(m.deadline), status:m.status, now:now()});
  if (m.status >= 2 || now() < closesAt || now() > Number(m.deadline)) return 'skipped';
  if (m.status === 0) await client.write(source, sign, 'request', [sc.u32(id)]);
  const contract = providers.contractId;
  const savedAttempt = attemptStore?.get(network, contract, id);
  if (savedAttempt && !['confirmed', 'failed', 'expired'].includes(savedAttempt.status)) {
    if (savedAttempt.status === 'prepared') {
      await client.submit(savedAttempt.signed_xdr);
      attemptStore.update(network, contract, id, 'submitted');
    }
    const current = await client.inspect(savedAttempt.hash);
    if (current.status === 'confirmed') { attemptStore.update(network, contract, id, 'confirmed'); return 'settled'; }
    if (current.status === 'failed') { attemptStore.update(network, contract, id, 'failed'); return 'failed'; }
    if (current.status === 'expired') { attemptStore.update(network, contract, id, 'expired'); }
    else return current.status === 'pending' ? 'pending' : 'unknown';
  }
  // Existing terminal attempts must remain available for inspection; do not overwrite their unique key.
  if (savedAttempt) return savedAttempt.status;
  // Rehearsal hook: callers may inject a fault after a prepared attempt is persisted to exercise restart/reconciliation.
  let observations, decision, method, args;
  if (m.kind === 'Price') {
    observations = await providers.price(m.asset);
    decision = resolvePrice(observations, closesAt, now()).toString();
    method = 'settle_price'; args = [sc.i128(decision)];
  } else {
    observations = await providers.event(id);
    decision = resolveEvent(observations, {id, question:m.question, closesAt, now:now()});
    method = 'settle_event'; args = [sc.u32(decision.outcome), sc.u32(decision.confidence)];
  }
  const chainRulesRaw = m.rules_digest ?? m.rulesDigest;
  const chainRulesDigest = chainRulesRaw != null ? normalizeRulesDigest(chainRulesRaw) : null;
  if (chainRulesRaw != null && !chainRulesDigest) {
    throw new Error('On-chain rules_digest is invalid or all-zero');
  }
  const callerRulesDigest = rulesDigest != null ? normalizeRulesDigest(rulesDigest) : null;
  if (rulesDigest != null && !callerRulesDigest) {
    throw new Error('Provided rulesDigest is invalid or all-zero');
  }
  if (chainRulesDigest && callerRulesDigest && chainRulesDigest !== callerRulesDigest) {
    throw new Error(`Canonical rulesDigest mismatch: chain has ${chainRulesDigest}, provided ${callerRulesDigest}`);
  }
  const useV2 = evidenceVersion === 2 || chainRulesDigest !== null || callerRulesDigest !== null;
  const evidence = buildEvidenceCommitment({
    version: useV2 ? 2 : 1,
    network,
    contractId: contract,
    marketId: id,
    rulesDigest: chainRulesDigest ?? callerRulesDigest,
    question: m.question,
    closesAt,
    observations,
    decision,
  });
  const hash = digest(evidence);
  await saveEvidence(hash, evidence);
  m = normalizeMarket(await client.read(source, 'get_market', [sc.u32(id)]));
  if (m.status !== 1) return 'skipped';
  if (!client.prepare || !client.submit || !attemptStore) {
    await client.write(source, sign, method, [sc.u32(id), ...args, sc.hash(Buffer.from(hash,'hex'))]);
    return 'settled';
  }
  const prepared = await client.prepare(source, sign, method, [sc.u32(id), ...args, sc.hash(Buffer.from(hash,'hex'))]);
  const attempt = attemptStore.begin({network, contract, market:id, hash:prepared.hash, signedXdr:prepared.xdr,
    evidenceHash:hash, sequence:prepared.sequence ?? ''});
  if (!attempt.created) return 'unknown';
  // A persisted prepared record is recoverable after a crash before this call.
  await client.submit(attempt.attempt.signed_xdr);
  attemptStore.update(network, contract, id, 'submitted');
  const state = await client.inspect(prepared.hash);
  if (state.status === 'confirmed') { attemptStore.update(network, contract, id, 'confirmed'); return 'settled'; }
  if (state.status === 'failed') { attemptStore.update(network, contract, id, 'failed'); return 'failed'; }
  if (state.status === 'expired') { attemptStore.update(network, contract, id, 'expired'); return 'expired'; }
  return state.status === 'pending' ? 'pending' : 'unknown';
}
