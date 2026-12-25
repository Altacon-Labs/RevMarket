import { DatabaseSync } from 'node:sqlite';
import { EvidenceRecoveryError } from './evidence-store.mjs';

const terminal = new Set(['confirmed', 'failed', 'expired']);

export function createAttemptStore(path) {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA busy_timeout=3000;');
  if (path !== ':memory:') {
    db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;');
  }
  db.exec(`CREATE TABLE IF NOT EXISTS settlement_attempts (
    network TEXT NOT NULL, contract TEXT NOT NULL, market INTEGER NOT NULL,
    hash TEXT NOT NULL, signed_xdr TEXT NOT NULL, evidence_hash TEXT NOT NULL,
    sequence TEXT NOT NULL, status TEXT NOT NULL, created_at INTEGER NOT NULL,
    PRIMARY KEY(network, contract, market)
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS settlement_jobs (
    network TEXT NOT NULL, contract TEXT NOT NULL, market INTEGER NOT NULL,
    next_attempt_at INTEGER NOT NULL, window_end INTEGER, failures INTEGER NOT NULL DEFAULT 0,
    last_error TEXT, state TEXT NOT NULL DEFAULT 'scheduled',
    PRIMARY KEY(network, contract, market)
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS evidence_commitments (
    network TEXT NOT NULL, contract TEXT NOT NULL, market INTEGER NOT NULL,
    evidence_hash TEXT NOT NULL, method TEXT NOT NULL, created_at INTEGER NOT NULL,
    PRIMARY KEY(network, contract, market)
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS settlement_reviews (
    network TEXT NOT NULL, contract TEXT NOT NULL, market INTEGER NOT NULL,
    review_hash TEXT NOT NULL, reason_code TEXT NOT NULL, record TEXT NOT NULL, created_at INTEGER NOT NULL,
    PRIMARY KEY(network, contract, market, review_hash)
  )`);
  const retryDelay = failures => Math.min(300, 5 * (2 ** Math.max(0, failures - 1)));
  return {
    get(network, contract, market) {
      return db.prepare('SELECT * FROM settlement_attempts WHERE network=? AND contract=? AND market=?').get(network, contract, market);
    },
    getEvidenceCommitment(network, contract, market) {
      return db.prepare('SELECT * FROM evidence_commitments WHERE network=? AND contract=? AND market=?').get(network, contract, market);
    },
    commitEvidence({ network, contract, market, evidenceHash, method, createdAt = Math.floor(Date.now() / 1000) }) {
      if (typeof evidenceHash !== 'string' || evidenceHash.trim() === '') {
        throw new EvidenceRecoveryError('INVALID_ARGUMENT', 'evidenceHash must be a non-empty string');
      }
      if (typeof method !== 'string' || method.trim() === '') {
        throw new EvidenceRecoveryError('INVALID_ARGUMENT', 'method must be a non-empty string');
      }
      db.exec('BEGIN IMMEDIATE');
      try {
        const existingAttempt = this.get(network, contract, market);
        if (existingAttempt && existingAttempt.evidence_hash !== evidenceHash) {
          throw new EvidenceRecoveryError(
            'EVIDENCE_DIGEST_CONFLICT',
            `Market ${market} already has attempt bound to evidence digest ${existingAttempt.evidence_hash}; refusing to bind ${evidenceHash}`,
            { digest: existingAttempt.evidence_hash, conflictingDigest: evidenceHash },
          );
        }
        const before = this.getEvidenceCommitment(network, contract, market);
        if (before) {
          if (before.evidence_hash !== evidenceHash || before.method !== method) {
            throw new EvidenceRecoveryError(
              'EVIDENCE_DIGEST_CONFLICT',
              `Market ${market} already committed evidence digest ${before.evidence_hash} (${before.method}); refusing to bind ${evidenceHash} (${method})`,
              { digest: before.evidence_hash, conflictingDigest: evidenceHash },
            );
          }
          db.exec('COMMIT');
          return { created: false, commitment: before };
        }
        db.prepare('INSERT INTO evidence_commitments(network, contract, market, evidence_hash, method, created_at) VALUES(?,?,?,?,?,?)')
          .run(network, contract, market, evidenceHash, method, createdAt);
        const commitment = this.getEvidenceCommitment(network, contract, market);
        db.exec('COMMIT');
        return { created: true, commitment };
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
    recordReview({ network, contract, market, reviewHash, reasonCode, record, createdAt = Math.floor(Date.now() / 1000) }) {
      const result = db.prepare(`INSERT INTO settlement_reviews(network, contract, market, review_hash, reason_code, record, created_at)
        VALUES(?,?,?,?,?,?,?) ON CONFLICT(network, contract, market, review_hash) DO NOTHING`)
        .run(network, contract, market, reviewHash, reasonCode, JSON.stringify(record), createdAt);
      return { created: result.changes > 0 };
    },
    listReviews(network, contract, market) {
      return db.prepare(`SELECT * FROM settlement_reviews WHERE network=? AND contract=? AND market=?
        ORDER BY created_at, review_hash`).all(network, contract, market)
        .map(row => ({ ...row, record: JSON.parse(row.record) }));
    },
    begin(attempt) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const commitment = this.getEvidenceCommitment(attempt.network, attempt.contract, attempt.market);
        if (commitment && commitment.evidence_hash !== attempt.evidenceHash) {
          throw new EvidenceRecoveryError(
            'EVIDENCE_DIGEST_CONFLICT',
            `Market ${attempt.market} committed evidence digest ${commitment.evidence_hash}; refusing attempt with ${attempt.evidenceHash}`,
            { digest: commitment.evidence_hash, conflictingDigest: attempt.evidenceHash },
          );
        }
        db.prepare(`INSERT INTO settlement_attempts VALUES(?,?,?,?,?,?,?,'prepared',?)
          ON CONFLICT(network,contract,market) DO NOTHING`).run(
          attempt.network, attempt.contract, attempt.market, attempt.hash, attempt.signedXdr,
          attempt.evidenceHash, attempt.sequence, Math.floor(Date.now() / 1000));
        const existing = this.get(attempt.network, attempt.contract, attempt.market);
        db.exec('COMMIT');
        if (existing.hash !== attempt.hash) return { created: false, attempt: existing };
        return { created: true, attempt: existing };
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
    update(network, contract, market, status) {
      db.prepare('UPDATE settlement_attempts SET status=? WHERE network=? AND contract=? AND market=?')
        .run(status, network, contract, market);
    },
    ensureJob(network, contract, market, now = Math.floor(Date.now()/1000)) {
      db.prepare(`INSERT INTO settlement_jobs(network,contract,market,next_attempt_at)
        VALUES(?,?,?,?) ON CONFLICT(network,contract,market) DO NOTHING`).run(network, contract, market, now);
    },
    dueJobs(network, contract, now = Math.floor(Date.now()/1000), limit = 25) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new RangeError('Job batch limit must be 1–100');
      db.prepare(`UPDATE settlement_jobs SET state='expired'
        WHERE network=? AND contract=? AND window_end IS NOT NULL AND window_end < ?`).run(network, contract, now);
      return db.prepare(`SELECT * FROM settlement_jobs WHERE network=? AND contract=?
        AND state='scheduled' AND next_attempt_at <= ? AND (window_end IS NULL OR window_end >= ?)
        ORDER BY next_attempt_at, market LIMIT ?`).all(network, contract, now, now, limit);
    },
    setWindow(network, contract, market, {closesAt, deadline, now = Math.floor(Date.now()/1000)}) {
      const next = now < closesAt ? closesAt : now;
      db.prepare(`UPDATE settlement_jobs SET window_end=?, next_attempt_at=?,
        state=CASE WHEN ? > ? THEN 'expired' ELSE state END
        WHERE network=? AND contract=? AND market=?`).run(deadline, next, now, deadline, network, contract, market);
    },
    defer(network, contract, market, {now = Math.floor(Date.now()/1000), error, maxFailures = 8} = {}) {
      const job = db.prepare('SELECT failures,window_end FROM settlement_jobs WHERE network=? AND contract=? AND market=?').get(network, contract, market);
      if (!job) return null;
      const failures = job.failures + 1;
      if (failures >= maxFailures || (job.window_end !== null && now + retryDelay(failures) > job.window_end)) {
        db.prepare(`UPDATE settlement_jobs SET failures=?,state='expired',last_error=? WHERE network=? AND contract=? AND market=?`)
          .run(failures, String(error || 'retry limit reached').slice(0, 500), network, contract, market);
        return null;
      }
      const next = now + retryDelay(failures);
      db.prepare(`UPDATE settlement_jobs SET failures=?,next_attempt_at=?,last_error=? WHERE network=? AND contract=? AND market=?`)
        .run(failures, next, String(error || '').slice(0, 500), network, contract, market);
      return next;
    },
    completeJob(network, contract, market, state = 'complete') {
      db.prepare('UPDATE settlement_jobs SET state=? WHERE network=? AND contract=? AND market=?').run(state, network, contract, market);
    },
    getJob(network, contract, market) {
      return db.prepare('SELECT * FROM settlement_jobs WHERE network=? AND contract=? AND market=?').get(network, contract, market);
    },
    close() { db.close(); },
  };
}

export { terminal as terminalAttemptStatuses };
