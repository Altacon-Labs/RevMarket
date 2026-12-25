import { randomUUID } from 'node:crypto';

const EVIDENCE_MISMATCH_CODES = new Set([
  'DIGEST_MISMATCH',
  'EVIDENCE_BYTES_CONFLICT',
  'EVIDENCE_DIGEST_CONFLICT',
  'EVIDENCE_BINDING_MISMATCH',
  'SYMLINK_REJECTED',
  'EMPTY',
  'MALFORMED_JSON',
  'NOT_V1_EVIDENCE',
  'TOO_LARGE',
  'OUTSIDE_ROOT',
  'NOT_A_FILE',
  'CHANGED_DURING_READ',
]);

function classifyDeferredError(error) {
  const code = typeof error?.code === 'string' ? error.code : '';
  const digest = typeof error?.digest === 'string' ? error.digest : undefined;
  let reasonCode = 'worker_attempt_failed';
  if (code === 'EVIDENCE_NOT_FOUND') {
    reasonCode = 'evidence_missing';
  } else if (EVIDENCE_MISMATCH_CODES.has(code)) {
    reasonCode = 'evidence_mismatch';
  } else if (code === 'EVIDENCE_LOADER_REQUIRED' || code === 'ROOT_NOT_FOUND' || code === 'ROOT_NOT_DIRECTORY') {
    reasonCode = 'evidence_recovery_failed';
  }
  return {
    reasonCode,
    ...(code ? { errorCode: code } : {}),
    ...(digest ? { evidenceDigest: digest } : {}),
  };
}

export async function pollDueMarkets({
  store,
  network,
  contract,
  count,
  process,
  now = () => Math.floor(Date.now() / 1000),
  batchSize = 25,
  onError = () => {},
  onAttempt = () => {},
}) {
  for (let market = 0; market < count; market++) store.ensureJob(network, contract, market, now());
  const due = store.dueJobs(network, contract, now(), batchSize);
  for (const job of due) {
    const attemptId = randomUUID();
    const attemptNumber = job.failures + 1;
    onAttempt({
      event: 'worker_attempt_started',
      correlationId: attemptId,
      marketId: job.market,
      attempt: attemptNumber,
      reasonCode: 'worker_attempt_started',
    });
    let marketInfo;
    try {
      const result = await process(
        job.market,
        info => {
          marketInfo = info;
          store.setWindow(network, contract, job.market, { ...info, now: now() });
          if (info.status >= 2) store.completeJob(network, contract, job.market);
        },
        {
          attemptId,
          attempt: attemptNumber,
          emit: detail => onAttempt({
            correlationId: attemptId,
            marketId: job.market,
            attempt: attemptNumber,
            ...detail,
          }),
        },
      );
      if (marketInfo?.status >= 2 || result === 'settled' || result === 'failed' || result === 'expired') {
        store.completeJob(network, contract, job.market, result === 'expired' ? 'expired' : 'complete');
        onAttempt({
          event: 'worker_attempt_completed',
          correlationId: attemptId,
          marketId: job.market,
          attempt: attemptNumber,
          reasonCode: 'worker_attempt_completed',
        });
      } else if (result === 'skipped' && marketInfo && now() < marketInfo.closesAt) {
        // setWindow has scheduled it exactly at close.
        onAttempt({
          event: 'worker_attempt_completed',
          correlationId: attemptId,
          marketId: job.market,
          attempt: attemptNumber,
          reasonCode: 'worker_attempt_completed',
        });
      } else {
        // Pending/unknown results are polled with backoff; processMarket reconciles W14 first.
        const nextAttemptAt = store.defer(network, contract, job.market, {
          now: now(),
          error: result === 'unknown' ? 'transaction status unknown' : result === 'pending' ? 'transaction pending' : result === 'review' ? 'sources need review' : '',
        });
        onAttempt({
          event: 'worker_attempt_retry',
          correlationId: attemptId,
          marketId: job.market,
          attempt: attemptNumber,
          reasonCode: 'worker_attempt_retry',
          ...(Number.isSafeInteger(nextAttemptAt) ? { nextAttemptAt } : {}),
        });
      }
    } catch (error) {
      let nextAttemptAt = null;
      if (marketInfo?.status >= 2 || (marketInfo && now() > marketInfo.deadline)) {
        store.completeJob(network, contract, job.market, marketInfo.status >= 2 ? 'complete' : 'expired');
      } else {
        const message = error?.code ? `[${error.code}] ${error.message}` : (error?.message || 'market processing failed');
        nextAttemptAt = store.defer(network, contract, job.market, { now: now(), error: message });
      }
      const detail = classifyDeferredError(error);
      onAttempt({
        event: 'worker_attempt_deferred',
        correlationId: attemptId,
        marketId: job.market,
        attempt: attemptNumber,
        ...detail,
        ...(Number.isSafeInteger(nextAttemptAt) ? { nextAttemptAt } : {}),
      });
      onError(job.market, error, attemptId);
    }
  }
  return due.map(job => job.market);
}
