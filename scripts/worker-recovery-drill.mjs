// Worker restart and evidence recovery drill in an isolated temporary directory.
// Exercises restart between evidence persistence and transaction submission using the real
// SQLite attempt store, atomic filesystem evidence store, scheduler, and structured logging.
// Uses local fixture markets and a mocked Soroban transport (no real RPC, wallet secrets, or Mainnet).
// Usage: node --experimental-sqlite scripts/worker-recovery-drill.mjs [--keep]
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir, type, release, arch } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { Networks, scValToNative } from '@stellar/stellar-sdk';
import { createAttemptStore } from '../service/attempts.mjs';
import { createWorkerEvidenceStore, EvidenceRecoveryError } from '../service/evidence-store.mjs';
import { processMarket } from '../service/runner.mjs';
import { runWorkerPass } from '../service/worker.mjs';
import { runCli, UsageError } from './db-cli.mjs';

const FIXTURE_CONTRACT = 'CCRZ7JKPNKRLPJO5XWF5WBBDOIU3UXCNP3PDEQ3YHYV4CVDC6WTHZ323';
const RESOLVER_ADDRESS = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function assert(cond, message) {
  if (!cond) throw new Error(`worker-recovery-drill assertion failed: ${message}`);
}

function createMockNetwork({ markets, preparedStates = {} }) {
  const submitCalls = [];
  const prepareCalls = [];
  const writeCalls = [];
  let seqCounter = 100;

  const client = {
    async read(_source, method, args = []) {
      if (method === 'count') return markets.length;
      if (method === 'get_market') {
        const id = scValToNative(args[0]);
        const market = markets[id];
        if (!market) throw new Error(`Unknown fixture market ${id}`);
        return { ...market };
      }
      throw new Error(`Unsupported read method: ${method}`);
    },
    async write(_source, _sign, method, args = []) {
      const id = scValToNative(args[0]);
      writeCalls.push({ method, id, args: args.map(scValToNative) });
      if (method === 'request') {
        markets[id].status = 1;
      } else {
        markets[id].status = 2;
      }
      return { hash: `write-${method}-${id}` };
    },
    async prepare(_source, _sign, method, args = []) {
      const decoded = args.map(scValToNative);
      const id = decoded[0];
      const digestHex = Buffer.from(decoded[decoded.length - 1]).toString('hex');
      const seq = String(++seqCounter);
      const txHash = createHash('sha256').update(`${id}:${method}:${digestHex}:${seq}`).digest('hex');
      prepareCalls.push({ id, method, digestHex, txHash, seq });
      return {
        hash: txHash,
        xdr: `signed-xdr:${id}:${digestHex}:${seq}`,
        sequence: seq,
      };
    },
    async submit(signedXdr) {
      submitCalls.push(signedXdr);
      return signedXdr;
    },
    async inspect(txHash) {
      const custom = preparedStates[txHash];
      if (custom) return custom;
      return { status: 'confirmed', hash: txHash };
    },
  };

  return { client, submitCalls, prepareCalls, writeCalls };
}

export async function runWorkerRecoveryDrill({ workDir } = {}) {
  const ownTemp = !workDir;
  const rootWork = workDir || await mkdtemp(join(tmpdir(), 'revmarket-worker-drill-'));
  const openStores = new Set();
  const openStore = dbPath => {
    const store = createAttemptStore(dbPath);
    openStores.add(store);
    return store;
  };
  const closeStore = store => {
    if (!store || !openStores.has(store)) return;
    openStores.delete(store);
    store.close();
  };

  const makeProviders = (counts, priceValue = 100n, eventOutcome = 1) => ({
    contractId: FIXTURE_CONTRACT,
    async price() {
      counts.price += 1;
      return [0, 1, 2].map(i => ({
        source: `fixture-price-${i}`,
        price: ((priceValue + BigInt(i)) * 100_000_000n).toString(),
        observedAt: 201,
      }));
    },
    async event(marketId) {
      counts.event += 1;
      return [0, 1].map(i => ({
        source: `fixture-event-${i}`,
        marketId,
        questionHash: sha256(Buffer.from(JSON.stringify(`Fixture question ${marketId}`))),
        outcome: eventOutcome,
        confidence: 9200,
        observedAt: 201,
        evidenceUrl: 'https://fixture.example/evidence',
      }));
    },
  });

  try {
    // 1. Restart between evidence persistence and transaction preparation/submission
    const dir1 = join(rootWork, 'case-restart-before-prepare');
    const evidenceDir1 = join(dir1, 'evidence');
    const dbPath1 = join(dir1, 'attempts.sqlite');
    await mkdir(evidenceDir1, { recursive: true });

    const markets1 = [{ status: 0, closes_at: 200n, deadline: 900n, kind: ['Price', 'ETH', 100n], question: 'Fixture question 0' }];
    const net1 = createMockNetwork({ markets: markets1 });
    const counts1 = { price: 0, event: 0 };
    const logs1 = [];
    let attemptStore1 = openStore(dbPath1);
    const evidenceStore1 = createWorkerEvidenceStore(evidenceDir1);

    let persistedInfo = null;
    await assertRejects(
      processMarket({
        client: net1.client,
        source: RESOLVER_ADDRESS,
        sign: async xdr => xdr,
        id: 0,
        providers: makeProviders(counts1, 100n),
        saveEvidence: evidenceStore1.saveEvidence,
        loadEvidence: evidenceStore1.loadEvidence,
        attemptStore: attemptStore1,
        now: () => 205,
        onEvent: detail => logs1.push(detail),
        onEvidencePersisted: info => {
          persistedInfo = info;
          throw new Error('SIMULATED_CRASH_BEFORE_PREPARE');
        },
      }),
      /SIMULATED_CRASH_BEFORE_PREPARE/,
    );
    assert(persistedInfo && /^[0-9a-f]{64}$/.test(persistedInfo.digest), 'evidence digest persisted before crash');
    assert(net1.prepareCalls.length === 0 && net1.submitCalls.length === 0, 'no tx prepared or submitted before crash');
    const originalBytes1 = await readFile(join(evidenceDir1, `${persistedInfo.digest}.json`));
    closeStore(attemptStore1);

    // Reopen worker state with providers mutated to throw if called: recovery must NOT call providers.
    const counts1Restart = { price: 0, event: 0 };
    attemptStore1 = openStore(dbPath1);
    const evidenceStore1Restart = createWorkerEvidenceStore(evidenceDir1);
    await runWorkerPass({
      client: net1.client,
      source: RESOLVER_ADDRESS,
      sign: async xdr => xdr,
      providers: {
        contractId: FIXTURE_CONTRACT,
        price: async () => { counts1Restart.price += 1; throw new Error('must not query price provider on recovery'); },
        event: async () => { counts1Restart.event += 1; throw new Error('must not query event provider on recovery'); },
      },
      attemptStore: attemptStore1,
      evidenceStore: evidenceStore1Restart,
      now: () => 206,
      log: (_level, fields) => logs1.push(fields),
    });
    assert(counts1Restart.price === 0 && counts1Restart.event === 0, 'restart recovery did not call providers');
    assert(net1.prepareCalls.length === 1 && net1.prepareCalls[0].digestHex === persistedInfo.digest, 'recovered same digest into prepare');
    assert(net1.submitCalls.length === 1, 'submitted recovered transaction once');
    assert((await readFile(join(evidenceDir1, `${persistedInfo.digest}.json`))).equals(originalBytes1), 'evidence bytes unchanged');
    assert((await readdir(evidenceDir1)).length === 1, 'only one evidence package exists');
    assert(logs1.some(e => e.reasonCode === 'evidence_recovered' && e.evidenceDigest === persistedInfo.digest), 'recovery logged');
    closeStore(attemptStore1);

    // 2. Restart between prepared tx persistence and tx submission
    const dir2 = join(rootWork, 'case-restart-before-submit');
    const evidenceDir2 = join(dir2, 'evidence');
    const dbPath2 = join(dir2, 'attempts.sqlite');
    await mkdir(evidenceDir2, { recursive: true });
    const markets2 = [{ status: 0, closes_at: 200n, deadline: 900n, kind: ['Event'], question: 'Fixture question 0' }];
    const net2 = createMockNetwork({ markets: markets2 });
    const counts2 = { price: 0, event: 0 };
    const logs2 = [];
    let attemptStore2 = openStore(dbPath2);
    const evidenceStore2 = createWorkerEvidenceStore(evidenceDir2);

    let preparedInfo = null;
    await assertRejects(
      processMarket({
        client: net2.client,
        source: RESOLVER_ADDRESS,
        sign: async xdr => xdr,
        id: 0,
        providers: makeProviders(counts2, 100n, 1),
        saveEvidence: evidenceStore2.saveEvidence,
        loadEvidence: evidenceStore2.loadEvidence,
        attemptStore: attemptStore2,
        now: () => 205,
        onEvent: detail => logs2.push(detail),
        onAttemptPrepared: info => {
          preparedInfo = info;
          throw new Error('SIMULATED_CRASH_BEFORE_SUBMIT');
        },
      }),
      /SIMULATED_CRASH_BEFORE_SUBMIT/,
    );
    assert(net2.prepareCalls.length === 1 && net2.submitCalls.length === 0, 'prepared before crash, not submitted');
    const originalBytes2 = await readFile(join(evidenceDir2, `${preparedInfo.digest}.json`));
    closeStore(attemptStore2);

    attemptStore2 = openStore(dbPath2);
    await runWorkerPass({
      client: net2.client,
      source: RESOLVER_ADDRESS,
      sign: async xdr => xdr,
      providers: makeProviders(counts2, 100n, 0),
      attemptStore: attemptStore2,
      evidenceStore: createWorkerEvidenceStore(evidenceDir2),
      now: () => 210,
      log: (_level, fields) => logs2.push(fields),
    });
    assert(net2.prepareCalls.length === 1, 'did not re-prepare or alter committed digest');
    assert(net2.submitCalls.length === 1, 'submitted exact persisted signed_xdr after restart');
    assert((await readFile(join(evidenceDir2, `${preparedInfo.digest}.json`))).equals(originalBytes2), 'persisted bytes identical');
    closeStore(attemptStore2);

    // 3. Missing-file path after restart: observable retry + cannot submit fabricated settlement
    const dir3 = join(rootWork, 'case-missing-file');
    const evidenceDir3 = join(dir3, 'evidence');
    const dbPath3 = join(dir3, 'attempts.sqlite');
    await mkdir(evidenceDir3, { recursive: true });
    const markets3 = [{ status: 0, closes_at: 200n, deadline: 900n, kind: ['Price', 'ETH', 100n], question: 'Fixture question 0' }];
    const net3 = createMockNetwork({ markets: markets3 });
    const counts3 = { price: 0, event: 0 };
    const logs3 = [];
    let attemptStore3 = openStore(dbPath3);
    const evidenceStore3 = createWorkerEvidenceStore(evidenceDir3);

    let missingDigest = '';
    await assertRejects(
      processMarket({
        client: net3.client,
        source: RESOLVER_ADDRESS,
        sign: async xdr => xdr,
        id: 0,
        providers: makeProviders(counts3, 100n),
        saveEvidence: evidenceStore3.saveEvidence,
        loadEvidence: evidenceStore3.loadEvidence,
        attemptStore: attemptStore3,
        now: () => 205,
        onEvent: detail => logs3.push(detail),
        onAttemptPrepared: info => {
          missingDigest = info.digest;
          throw new Error('SIMULATED_CRASH_BEFORE_SUBMIT');
        },
      }),
      /SIMULATED_CRASH_BEFORE_SUBMIT/,
    );
    await unlink(join(evidenceDir3, `${missingDigest}.json`));
    closeStore(attemptStore3);

    attemptStore3 = openStore(dbPath3);
    const observedErrors = [];
    await runWorkerPass({
      client: net3.client,
      source: RESOLVER_ADDRESS,
      sign: async xdr => xdr,
      providers: makeProviders(counts3, 250n),
      attemptStore: attemptStore3,
      evidenceStore: createWorkerEvidenceStore(evidenceDir3),
      now: () => 220,
      log: (_level, fields) => logs3.push(fields),
      onError: (_marketId, err) => observedErrors.push(err),
    });
    assert(observedErrors.length === 1 && observedErrors[0].code === 'EVIDENCE_NOT_FOUND', 'missing file raises EVIDENCE_NOT_FOUND');
    assert(net3.submitCalls.length === 0, 'missing file never submits settlement');
    assert((await readdir(evidenceDir3)).length === 0, 'recovery did not fabricate replacement bytes');
    assert(logs3.some(e => e.reasonCode === 'evidence_missing' && e.errorCode === 'EVIDENCE_NOT_FOUND' && e.evidenceDigest === missingDigest), 'missing file observable in structured logs');
    assert(logs3.some(e => e.event === 'worker_attempt_deferred' && e.reasonCode === 'evidence_missing' && Number.isInteger(e.nextAttemptAt)), 'retry backoff observable in logs');
    const job3 = attemptStore3.getJob('testnet', FIXTURE_CONTRACT, 0);
    assert(job3 && job3.state === 'scheduled' && job3.failures === 1 && job3.last_error.includes('EVIDENCE_NOT_FOUND'), 'job deferred with explicit missing-file error');
    closeStore(attemptStore3);

    // 4. Tampered bytes on disk: observable mismatch + refusal to overwrite or submit
    const dir4 = join(rootWork, 'case-tampered-file');
    const evidenceDir4 = join(dir4, 'evidence');
    const dbPath4 = join(dir4, 'attempts.sqlite');
    await mkdir(evidenceDir4, { recursive: true });
    const markets4 = [{ status: 0, closes_at: 200n, deadline: 900n, kind: ['Event'], question: 'Fixture question 0' }];
    const net4 = createMockNetwork({ markets: markets4 });
    const logs4 = [];
    let attemptStore4 = openStore(dbPath4);
    const store4 = createWorkerEvidenceStore(evidenceDir4);

    let tamperedDigest = '';
    await assertRejects(
      processMarket({
        client: net4.client,
        source: RESOLVER_ADDRESS,
        sign: async xdr => xdr,
        id: 0,
        providers: makeProviders({ price: 0, event: 0 }, 100n, 1),
        saveEvidence: store4.saveEvidence,
        loadEvidence: store4.loadEvidence,
        attemptStore: attemptStore4,
        now: () => 205,
        onEvent: detail => logs4.push(detail),
        onEvidencePersisted: info => {
          tamperedDigest = info.digest;
          throw new Error('SIMULATED_CRASH_BEFORE_PREPARE');
        },
      }),
      /SIMULATED_CRASH_BEFORE_PREPARE/,
    );
    const file4 = join(evidenceDir4, `${tamperedDigest}.json`);
    const tampered = Buffer.from(await readFile(file4));
    tampered[tampered.length - 2] ^= 0x01;
    await writeFile(file4, tampered);
    closeStore(attemptStore4);

    attemptStore4 = openStore(dbPath4);
    const errors4 = [];
    await runWorkerPass({
      client: net4.client,
      source: RESOLVER_ADDRESS,
      sign: async xdr => xdr,
      providers: makeProviders({ price: 0, event: 0 }, 100n, 1),
      attemptStore: attemptStore4,
      evidenceStore: store4,
      now: () => 220,
      log: (_level, fields) => logs4.push(fields),
      onError: (_id, err) => errors4.push(err),
    });
    assert(errors4.length === 1 && errors4[0].code === 'DIGEST_MISMATCH', 'tampered file rejected with DIGEST_MISMATCH');
    assert(net4.prepareCalls.length === 0 && net4.submitCalls.length === 0, 'tampered file never prepared or submitted');
    assert(logs4.some(e => e.reasonCode === 'evidence_mismatch' && e.errorCode === 'DIGEST_MISMATCH'), 'tampered mismatch observable in logs');

    // Also verify conflicting digest commitment is explicitly rejected.
    let conflictCode = '';
    try {
      attemptStore4.commitEvidence({
        network: Networks.TESTNET,
        contract: FIXTURE_CONTRACT,
        market: 0,
        evidenceHash: 'f'.repeat(64),
        method: 'settle_event',
      });
    } catch (e) {
      if (e instanceof EvidenceRecoveryError) conflictCode = e.code;
      else throw e;
    }
    assert(conflictCode === 'EVIDENCE_DIGEST_CONFLICT', 'conflicting digest rejected');
    closeStore(attemptStore4);

    return {
      source: 'fixture',
      outcome: 'passed',
      note: 'Isolated worker restart and evidence recovery drill using local SQLite attempts store, atomic filesystem evidence store, and mocked Soroban transport. No real RPC or Mainnet.',
      environment: { node: process.version, os: `${type()} ${release()} ${arch()}` },
      checks: {
        restartBeforePrepareRecoveredSameDigestAndBytes: true,
        restartBeforeSubmitRecoveredSameDigestAndBytes: true,
        missingFileBlockedSettlementAndLoggedObservableRetry: true,
        tamperedFileRejectedWithoutOverwritingBytes: true,
        conflictingDigestRejected: conflictCode,
      },
    };
  } finally {
    for (const store of [...openStores]) {
      try { store.close(); } catch { /* ignore */ }
      openStores.delete(store);
    }
    if (ownTemp) {
      await rm(rootWork, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }
}

async function assertRejects(promise, pattern) {
  let caught = null;
  try {
    await promise;
  } catch (err) {
    caught = err;
  }
  if (!caught) throw new Error(`Expected promise to reject matching ${pattern}`);
  if (pattern && !pattern.test(caught.message)) {
    throw new Error(`Expected rejection matching ${pattern}, got: ${caught.message}`);
  }
}

const isMain = Boolean(process.argv[1]) && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  await runCli('evidence:worker-drill', async () => {
    let keep = false;
    try {
      ({ values: { keep } } = parseArgs({ strict: true, options: { keep: { type: 'boolean' } } }));
    } catch (error) {
      throw new UsageError(`${error.message}. Usage: evidence:worker-drill [--keep]`);
    }
    const workDir = await mkdtemp(join(tmpdir(), 'revmarket-worker-drill-'));
    try {
      const report = await runWorkerRecoveryDrill({ workDir });
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } finally {
      if (keep) process.stderr.write(`evidence:worker-drill: kept ${workDir}\n`);
      else await rm(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
}
