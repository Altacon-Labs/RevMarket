import { createHash } from 'node:crypto';
import { sc, normalizeMarket, Networks } from '../shared/stellar.mjs';
import { digest, evaluatePrice, evaluateEvent } from './policy.mjs';
import { EvidenceRecoveryError, createWorkerEvidenceStore } from './evidence-store.mjs';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function reasonCodeForError(error) {
  const code = error?.code;
  if (code === 'EVIDENCE_NOT_FOUND') return 'evidence_missing';
  if (code === 'EVIDENCE_LOADER_REQUIRED' || code === 'ROOT_NOT_FOUND' || code === 'ROOT_NOT_DIRECTORY') {
    return 'evidence_recovery_failed';
  }
  return 'evidence_mismatch';
}

function argsFromRecoveredEvidence(marketKind, evidence, expectedMethod) {
  if (marketKind === 'Price') {
    if (expectedMethod && expectedMethod !== 'settle_price') {
      throw new EvidenceRecoveryError(
        'EVIDENCE_BINDING_MISMATCH',
        `Committed method ${expectedMethod} does not match Price market kind`,
      );
    }
    if (typeof evidence?.decision !== 'string' || !/^-?\d+$/.test(evidence.decision)) {
      throw new EvidenceRecoveryError(
        'EVIDENCE_BINDING_MISMATCH',
        'Recovered price evidence has invalid decision value',
      );
    }
    return { method: 'settle_price', args: [sc.i128(evidence.decision)] };
  }
  if (expectedMethod && expectedMethod !== 'settle_event') {
    throw new EvidenceRecoveryError(
      'EVIDENCE_BINDING_MISMATCH',
      `Committed method ${expectedMethod} does not match Event market kind`,
    );
  }
  const decision = evidence?.decision;
  if (
    !decision ||
    !Number.isInteger(decision.outcome) ||
    ![0, 1].includes(decision.outcome) ||
    !Number.isInteger(decision.confidence) ||
    decision.confidence < 8000 ||
    decision.confidence > 10000
  ) {
    throw new EvidenceRecoveryError(
      'EVIDENCE_BINDING_MISMATCH',
      'Recovered event evidence has invalid decision payload',
    );
  }
  return {
    method: 'settle_event',
    args: [sc.u32(decision.outcome), sc.u32(decision.confidence)],
  };
}

export async function processMarket({
  client,
  source,
  sign,
  id,
  providers,
  saveEvidence,
  loadEvidence,
  evidenceDir,
  attemptStore,
  onMarketRead,
  onEvent,
  onEvidencePersisted,
  onAttemptPrepared,
  network = Networks.TESTNET,
  now = () => Math.floor(Date.now() / 1000),
}) {
  const diskStore = evidenceDir ? createWorkerEvidenceStore(evidenceDir) : null;
  const persistEvidence = saveEvidence ?? diskStore?.saveEvidence;
  const recoverEvidence = loadEvidence ?? diskStore?.loadEvidence;
  const contract = providers.contractId;
  const emit = (event, fields = {}) => {
    onEvent?.({ event, marketId: id, ...fields });
  };

  async function verifyCommittedFile(expectedDigest, { emitSuccess = true } = {}) {
    try {
      const recovered = await recoverEvidence(expectedDigest, { contractId: contract, marketId: id });
      if (recovered?.digest && recovered.digest !== expectedDigest) {
        throw new EvidenceRecoveryError(
          'DIGEST_MISMATCH',
          `Recovered evidence digest ${recovered.digest} does not match committed ${expectedDigest}`,
          { digest: expectedDigest },
        );
      }
      if (recovered?.bytes !== undefined) {
        const raw = Buffer.isBuffer(recovered.bytes) ? recovered.bytes : Buffer.from(recovered.bytes);
        const actual = sha256(raw);
        if (actual !== expectedDigest) {
          throw new EvidenceRecoveryError(
            'DIGEST_MISMATCH',
            `Recovered evidence bytes hash to ${actual}, expected ${expectedDigest}`,
            { digest: expectedDigest },
          );
        }
      }
      const evidence = recovered?.evidence ?? recovered;
      if (!evidence || typeof evidence !== 'object') {
        throw new EvidenceRecoveryError(
          'MALFORMED_JSON',
          `Recovered evidence for ${expectedDigest} is invalid`,
          { digest: expectedDigest },
        );
      }
      if (emitSuccess) {
        emit('worker_evidence_recovered', {
          reasonCode: 'evidence_recovered',
          evidenceDigest: expectedDigest,
        });
      }
      return { digest: expectedDigest, bytes: recovered?.bytes, evidence };
    } catch (error) {
      if (error && typeof error === 'object' && error.digest === undefined) {
        error.digest = expectedDigest;
      }
      emit('worker_evidence_recovery_failed', {
        reasonCode: reasonCodeForError(error),
        evidenceDigest: expectedDigest,
        ...(error?.code ? { errorCode: error.code } : {}),
      });
      throw error;
    }
  }

  let m = normalizeMarket(await client.read(source, 'get_market', [sc.u32(id)]));
  const closesAt = Number(m.closes_at);
  await onMarketRead?.({ id, closesAt, deadline: Number(m.deadline), status: m.status, now: now() });
  if (m.status >= 2 || now() < closesAt || now() > Number(m.deadline)) return 'skipped';
  if (m.status === 0) await client.write(source, sign, 'request', [sc.u32(id)]);

  const savedAttempt = attemptStore?.get(network, contract, id);
  if (savedAttempt && !['confirmed', 'failed', 'expired'].includes(savedAttempt.status)) {
    const committed = attemptStore?.getEvidenceCommitment?.(network, contract, id);
    if (committed && committed.evidence_hash !== savedAttempt.evidence_hash) {
      const err = new EvidenceRecoveryError(
        'EVIDENCE_DIGEST_CONFLICT',
        `Attempt evidence digest ${savedAttempt.evidence_hash} conflicts with committed digest ${committed.evidence_hash}`,
        { digest: committed.evidence_hash, conflictingDigest: savedAttempt.evidence_hash },
      );
      emit('worker_evidence_recovery_failed', {
        reasonCode: 'evidence_mismatch',
        evidenceDigest: committed.evidence_hash,
        errorCode: err.code,
      });
      throw err;
    }
    if (savedAttempt.status === 'prepared') {
      if (recoverEvidence) {
        await verifyCommittedFile(savedAttempt.evidence_hash);
      }
      await client.submit(savedAttempt.signed_xdr);
      attemptStore.update(network, contract, id, 'submitted');
    }
    const current = await client.inspect(savedAttempt.hash);
    if (current.status === 'confirmed') { attemptStore.update(network, contract, id, 'confirmed'); return 'settled'; }
    if (current.status === 'failed') { attemptStore.update(network, contract, id, 'failed'); return 'failed'; }
    if (current.status === 'expired') { attemptStore.update(network, contract, id, 'expired'); return 'expired'; }
    return current.status === 'pending' ? 'pending' : 'unknown';
  }
  // Existing terminal attempts must remain available for inspection; do not overwrite their unique key.
  if (savedAttempt) return savedAttempt.status;

  const committed = attemptStore?.getEvidenceCommitment?.(network, contract, id);
  let hash;
  let method;
  let args;
  let recoveredInCall = false;

  if (committed) {
    if (!recoverEvidence) {
      const err = new EvidenceRecoveryError(
        'EVIDENCE_LOADER_REQUIRED',
        `Cannot recover committed evidence digest ${committed.evidence_hash} without loadEvidence or evidenceDir`,
        { digest: committed.evidence_hash },
      );
      emit('worker_evidence_recovery_failed', {
        reasonCode: 'evidence_recovery_failed',
        evidenceDigest: committed.evidence_hash,
        errorCode: err.code,
      });
      throw err;
    }
    const recovered = await verifyCommittedFile(committed.evidence_hash);
    try {
      ({ method, args } = argsFromRecoveredEvidence(m.kind, recovered.evidence, committed.method));
    } catch (error) {
      error.digest = committed.evidence_hash;
      emit('worker_evidence_recovery_failed', {
        reasonCode: reasonCodeForError(error),
        evidenceDigest: committed.evidence_hash,
        ...(error?.code ? { errorCode: error.code } : {}),
      });
      throw error;
    }
    hash = recovered.digest;
    recoveredInCall = true;
  } else {
    if (typeof persistEvidence !== 'function') {
      throw new EvidenceRecoveryError('INVALID_ARGUMENT', 'saveEvidence or evidenceDir is required');
    }
    let observations;
    let decision;
    let result;
    if (m.kind === 'Price') {
      observations = await providers.price(m.asset);
      result = evaluatePrice(observations, closesAt, now());
    } else {
      observations = await providers.event(id);
      result = evaluateEvent(observations, { id, question: m.question, closesAt, now: now() });
    }
    if (result.status === 'review') {
      // Sources disagree or are missing: record what each one said and abstain before any evidence or settlement.
      const { reasonCode, sources, observations: reviewed, outliers } = result;
      const record = {
        version: 1, contractId: contract, marketId: id, question: m.question, closesAt, reasonCode, sources,
        observations: reviewed, ...(outliers ? { outliers } : {}),
      };
      const reviewHash = digest(record);
      await attemptStore?.recordReview?.({ network, contract, market: id, reviewHash, reasonCode, record, createdAt: now() });
      emit('worker_settlement_review', { reasonCode: 'sources_need_review', evidenceDigest: reviewHash, errorCode: reasonCode });
      return 'review';
    }
    if (m.kind === 'Price') {
      decision = result.decision.toString();
      method = 'settle_price';
      args = [sc.i128(decision)];
    } else {
      decision = result.decision;
      method = 'settle_event';
      args = [sc.u32(decision.outcome), sc.u32(decision.confidence)];
    }
    const evidence = { version: 1, contractId: contract, marketId: id, question: m.question, closesAt, observations, decision };
    hash = digest(evidence);
    await persistEvidence(hash, evidence);
    attemptStore?.commitEvidence?.({ network, contract, market: id, evidenceHash: hash, method });
    emit('worker_evidence_persisted', { reasonCode: 'evidence_persisted', evidenceDigest: hash });
    // Rehearsal hook: callers may inject a crash or fault right after evidence persistence before tx prep/submission.
    await onEvidencePersisted?.({ marketId: id, digest: hash, method, evidence });
  }

  m = normalizeMarket(await client.read(source, 'get_market', [sc.u32(id)]));
  if (m.status !== 1) return 'skipped';

  if (!client.prepare || !client.submit || !attemptStore) {
    if (recoverEvidence && (!recoveredInCall || onEvidencePersisted)) {
      await verifyCommittedFile(hash, { emitSuccess: false });
    }
    await client.write(source, sign, method, [sc.u32(id), ...args, sc.hash(Buffer.from(hash, 'hex'))]);
    return 'settled';
  }

  const prepared = await client.prepare(source, sign, method, [sc.u32(id), ...args, sc.hash(Buffer.from(hash, 'hex'))]);
  const attempt = attemptStore.begin({
    network,
    contract,
    market: id,
    hash: prepared.hash,
    signedXdr: prepared.xdr,
    evidenceHash: hash,
    sequence: prepared.sequence ?? '',
  });
  if (!attempt.created) return 'unknown';

  // Rehearsal hook: callers may inject a crash after a prepared attempt is persisted before submission.
  await onAttemptPrepared?.({ marketId: id, digest: hash, txHash: attempt.attempt.hash, sequence: attempt.attempt.sequence });
  if (recoverEvidence && (!recoveredInCall || onEvidencePersisted || onAttemptPrepared)) {
    await verifyCommittedFile(attempt.attempt.evidence_hash, { emitSuccess: false });
  }

  await client.submit(attempt.attempt.signed_xdr);
  attemptStore.update(network, contract, id, 'submitted');
  const state = await client.inspect(prepared.hash);
  if (state.status === 'confirmed') { attemptStore.update(network, contract, id, 'confirmed'); return 'settled'; }
  if (state.status === 'failed') { attemptStore.update(network, contract, id, 'failed'); return 'failed'; }
  if (state.status === 'expired') { attemptStore.update(network, contract, id, 'expired'); return 'expired'; }
  return state.status === 'pending' ? 'pending' : 'unknown';
}
