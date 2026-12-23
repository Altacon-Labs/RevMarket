import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Keypair, Networks, scValToNative } from '@stellar/stellar-sdk';
import { runWorkerRecoveryDrill } from '../scripts/worker-recovery-drill.mjs';
import { createAttemptStore } from '../service/attempts.mjs';
import { MAX_EVIDENCE_BYTES } from '../service/evidence-export.mjs';
import {
  EvidenceExportError,
  EvidenceRecoveryError,
  createWorkerEvidenceStore,
  persistEvidencePackage,
  recoverEvidencePackage,
} from '../service/evidence-store.mjs';
import { digest as evidenceDigest } from '../service/policy.mjs';
import { processMarket } from '../service/runner.mjs';
import { createWorkerRuntime, runWorkerPass } from '../service/worker.mjs';
import { writeStructuredLog } from '../shared/observability.mjs';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const CONTRACT_ID = 'CCRZ7JKPNKRLPJO5XWF5WBBDOIU3UXCNP3PDEQ3YHYV4CVDC6WTHZ323';
const RESOLVER_ADDRESS = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

async function makeTempDir(t, label) {
  const dir = await mkdtemp(join(tmpdir(), `revmarket-recovery-${label}-`));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
}

function makePriceEvidence(overrides = {}) {
  return {
    version: 1,
    contractId: CONTRACT_ID,
    marketId: 0,
    question: 'Will ETH stay above $3,000?',
    closesAt: 200,
    observations: [
      { source: 'coinbase', price: '10000000000', observedAt: 201 },
      { source: 'kraken', price: '10100000000', observedAt: 201 },
      { source: 'bitstamp', price: '10200000000', observedAt: 201 },
    ],
    decision: '10100000000',
    ...overrides,
  };
}

function createHarness({ markets, inspectResults = [] }) {
  const writes = [];
  const prepares = [];
  const submits = [];
  let seq = 10;

  const client = {
    async read(_source, method, args = []) {
      if (method === 'count') return markets.length;
      if (method === 'get_market') {
        const id = scValToNative(args[0]);
        return { ...markets[id] };
      }
      throw new Error(`Unsupported read: ${method}`);
    },
    async write(_source, _sign, method, args = []) {
      const id = scValToNative(args[0]);
      writes.push({ method, id, args: args.map(scValToNative) });
      if (method === 'request') markets[id].status = 1;
      else markets[id].status = 2;
      return { hash: `write-${method}-${id}` };
    },
    async prepare(_source, _sign, method, args = []) {
      const decoded = args.map(scValToNative);
      const id = decoded[0];
      const digestHex = Buffer.from(decoded[decoded.length - 1]).toString('hex');
      const sequence = String(++seq);
      const hash = sha256(Buffer.from(`${id}:${method}:${digestHex}:${sequence}`));
      prepares.push({ id, method, digestHex, hash, sequence });
      return { hash, xdr: `signed-xdr:${id}:${digestHex}:${sequence}`, sequence };
    },
    async submit(signedXdr) {
      submits.push(signedXdr);
      return signedXdr;
    },
    async inspect(hash) {
      if (inspectResults.length > 0) return inspectResults.shift();
      return { status: 'confirmed', hash };
    },
  };

  return { client, writes, prepares, submits };
}

test('restart between evidence persistence and tx preparation recovers identical package bytes and digest without re-querying providers', async t => {
  const dir = await makeTempDir(t, 'before-prepare');
  const evidenceDir = join(dir, 'evidence');
  const dbPath = join(dir, 'attempts.sqlite');
  const { createWorkerEvidenceStore: _unused, ..._ } = { createWorkerEvidenceStore };
  await import('node:fs/promises').then(fs => fs.mkdir(evidenceDir, { recursive: true }));

  const markets = [{ status: 0, closes_at: 200n, deadline: 1000n, kind: ['Price', 'ETH', 100n], question: 'Price market 0' }];
  const harness = createHarness({ markets });

  let store = createAttemptStore(dbPath);
  const events = [];
  let providerCalls = 0;

  await assert.rejects(
    processMarket({
      client: harness.client,
      source: RESOLVER_ADDRESS,
      sign: async xdr => xdr,
      id: 0,
      evidenceDir,
      attemptStore: store,
      now: () => 205,
      providers: {
        contractId: CONTRACT_ID,
        price: async () => {
          providerCalls++;
          return [100n, 101n, 102n].map((p, i) => ({ source: `p${i}`, price: (p * 100_000_000n).toString(), observedAt: 201 }));
        },
        event: async () => [],
      },
      onEvent: e => events.push(e),
      onEvidencePersisted: () => {
        throw new Error('CRASH_AFTER_EVIDENCE_PERSIST');
      },
    }),
    /CRASH_AFTER_EVIDENCE_PERSIST/,
  );

  assert.equal(providerCalls, 1);
  assert.equal(harness.prepares.length, 0);
  assert.equal(harness.submits.length, 0);

  const committed = store.getEvidenceCommitment(Networks.TESTNET, CONTRACT_ID, 0);
  assert.ok(committed);
  const originalFile = join(evidenceDir, `${committed.evidence_hash}.json`);
  const originalBytes = await readFile(originalFile);
  assert.equal(sha256(originalBytes), committed.evidence_hash);
  store.close();

  // Restart with a fresh attemptStore and a clock PAST the 90s price observation window,
  // plus failing/mutated providers to prove recovery uses only the committed package.
  store = createAttemptStore(dbPath);
  let restartProviderCalls = 0;
  const restartEvents = [];
  const status = await processMarket({
    client: harness.client,
    source: RESOLVER_ADDRESS,
    sign: async xdr => xdr,
    id: 0,
    evidenceDir,
    attemptStore: store,
    now: () => 500, // well past closesAt + 90
    providers: {
      contractId: CONTRACT_ID,
      price: async () => {
        restartProviderCalls++;
        throw new Error('providers should not be called during recovery');
      },
      event: async () => {
        restartProviderCalls++;
        throw new Error('providers should not be called during recovery');
      },
    },
    onEvent: e => restartEvents.push(e),
  });
  store.close();

  assert.equal(status, 'settled');
  assert.equal(restartProviderCalls, 0);
  assert.equal(harness.prepares.length, 1);
  assert.equal(harness.prepares[0].digestHex, committed.evidence_hash);
  assert.equal(harness.submits.length, 1);
  assert.equal((await readdir(evidenceDir)).length, 1);
  assert.ok((await readFile(originalFile)).equals(originalBytes));
  assert.equal(restartEvents.some(e => e.reasonCode === 'evidence_recovered' && e.evidenceDigest === committed.evidence_hash), true);
});

test('restart between prepared tx and submit verifies disk evidence and completes retry path observably', async t => {
  const dir = await makeTempDir(t, 'before-submit');
  const evidenceDir = join(dir, 'evidence');
  const dbPath = join(dir, 'attempts.sqlite');
  await import('node:fs/promises').then(fs => fs.mkdir(evidenceDir, { recursive: true }));

  const markets = [{ status: 0, closes_at: 200n, deadline: 1000n, kind: ['Event'], question: 'Event market 0' }];
  // First inspect returns pending (triggering retry backoff), second returns confirmed.
  const harness = createHarness({ markets, inspectResults: [{ status: 'pending' }, { status: 'confirmed' }] });
  const logs = [];
  const log = (level, fields) => writeStructuredLog(level, fields, line => logs.push(JSON.parse(line)));

  let store = createAttemptStore(dbPath);
  const evidenceStore = createWorkerEvidenceStore(evidenceDir);
  const providers = {
    contractId: CONTRACT_ID,
    price: async () => [],
    event: async id => [0, 1].map(i => ({
      source: `ev-${i}`,
      marketId: id,
      questionHash: evidenceDigest('Event market 0'),
      outcome: 1,
      confidence: 9500,
      observedAt: 201,
      evidenceUrl: 'https://example.org/proof',
    })),
  };

  // Crash right after prepared tx is persisted to SQLite, before client.submit.
  await assert.rejects(
    processMarket({
      client: harness.client,
      source: RESOLVER_ADDRESS,
      sign: async xdr => xdr,
      id: 0,
      providers,
      saveEvidence: evidenceStore.saveEvidence,
      loadEvidence: evidenceStore.loadEvidence,
      attemptStore: store,
      now: () => 205,
      onEvent: detail => log('info', { ...detail, service: 'revmarket-worker' }),
      onAttemptPrepared: () => {
        throw new Error('CRASH_BEFORE_SUBMIT');
      },
    }),
    /CRASH_BEFORE_SUBMIT/,
  );

  const attemptBeforeRestart = store.get(Networks.TESTNET, CONTRACT_ID, 0);
  assert.equal(attemptBeforeRestart.status, 'prepared');
  assert.equal(harness.submits.length, 0);
  const originalBytes = await readFile(join(evidenceDir, `${attemptBeforeRestart.evidence_hash}.json`));
  store.close();

  // Restart pass 1: recovers evidence & submits prepared signed XDR; tx is still pending -> observable retry!
  store = createAttemptStore(dbPath);
  await runWorkerPass({
    client: harness.client,
    source: RESOLVER_ADDRESS,
    sign: async xdr => xdr,
    providers,
    attemptStore: store,
    evidenceStore,
    now: () => 210,
    log,
  });
  assert.equal(harness.submits.length, 1);
  assert.equal(harness.prepares.length, 1);
  assert.equal(store.get(Networks.TESTNET, CONTRACT_ID, 0).status, 'submitted');
  const retryLog = logs.find(entry => entry.event === 'worker_attempt_retry');
  assert.ok(retryLog);
  assert.equal(retryLog.reasonCode, 'worker_attempt_retry');
  assert.equal(retryLog.nextAttemptAt, 215);
  assert.equal(logs.some(entry => entry.reasonCode === 'evidence_recovered' && entry.evidenceDigest === attemptBeforeRestart.evidence_hash), true);

  // Restart pass 2 at backoff time: inspects confirmed without re-submitting or altering evidence.
  await runWorkerPass({
    client: harness.client,
    source: RESOLVER_ADDRESS,
    sign: async xdr => xdr,
    providers,
    attemptStore: store,
    evidenceStore,
    now: () => 215,
    log,
  });
  assert.equal(harness.submits.length, 1);
  assert.equal(store.get(Networks.TESTNET, CONTRACT_ID, 0).status, 'confirmed');
  assert.equal(store.getJob('testnet', CONTRACT_ID, 0).state, 'complete');
  assert.ok((await readFile(join(evidenceDir, `${attemptBeforeRestart.evidence_hash}.json`))).equals(originalBytes));
  store.close();
});

test('missing evidence file blocks both prepared-attempt submission and commitment recovery with observable errors', async t => {
  const dir = await makeTempDir(t, 'missing-file');
  const evidenceDir = join(dir, 'evidence');
  const dbPath = join(dir, 'attempts.sqlite');
  await import('node:fs/promises').then(fs => fs.mkdir(evidenceDir, { recursive: true }));

  const markets = [
    { status: 0, closes_at: 200n, deadline: 1000n, kind: ['Price', 'ETH', 100n], question: 'Missing prepared market' },
    { status: 0, closes_at: 200n, deadline: 1000n, kind: ['Event'], question: 'Missing committed market' },
  ];
  const harness = createHarness({ markets });
  const logs = [];
  const log = (level, fields) => writeStructuredLog(level, fields, line => logs.push(JSON.parse(line)));
  const store = createAttemptStore(dbPath);
  const evidenceStore = createWorkerEvidenceStore(evidenceDir);

  const providers = {
    contractId: CONTRACT_ID,
    price: async () => [100n, 101n, 102n].map((p, i) => ({ source: `p${i}`, price: (p * 100_000_000n).toString(), observedAt: 201 })),
    event: async id => [0, 1].map(i => ({
      source: `e${i}`,
      marketId: id,
      questionHash: evidenceDigest('Missing committed market'),
      outcome: 0,
      confidence: 8800,
      observedAt: 201,
      evidenceUrl: 'https://example.org/ev',
    })),
  };

  // Market 0 crashes right before submit (prepared attempt); Market 1 crashes right after evidence persistence (committed only).
  await assert.rejects(
    processMarket({
      client: harness.client,
      source: RESOLVER_ADDRESS,
      sign: async xdr => xdr,
      id: 0,
      providers,
      saveEvidence: evidenceStore.saveEvidence,
      loadEvidence: evidenceStore.loadEvidence,
      attemptStore: store,
      now: () => 205,
      onAttemptPrepared: () => { throw new Error('STOP_0'); },
    }),
    /STOP_0/,
  );
  await assert.rejects(
    processMarket({
      client: harness.client,
      source: RESOLVER_ADDRESS,
      sign: async xdr => xdr,
      id: 1,
      providers,
      saveEvidence: evidenceStore.saveEvidence,
      loadEvidence: evidenceStore.loadEvidence,
      attemptStore: store,
      now: () => 205,
      onEvidencePersisted: () => { throw new Error('STOP_1'); },
    }),
    /STOP_1/,
  );

  const digest0 = store.get(Networks.TESTNET, CONTRACT_ID, 0).evidence_hash;
  const digest1 = store.getEvidenceCommitment(Networks.TESTNET, CONTRACT_ID, 1).evidence_hash;
  await rm(join(evidenceDir, `${digest0}.json`));
  await rm(join(evidenceDir, `${digest1}.json`));

  const caughtErrors = [];
  await runWorkerPass({
    client: harness.client,
    source: RESOLVER_ADDRESS,
    sign: async xdr => xdr,
    providers: {
      contractId: CONTRACT_ID,
      price: async () => { throw new Error('must not regenerate missing price evidence'); },
      event: async () => { throw new Error('must not regenerate missing event evidence'); },
    },
    attemptStore: store,
    evidenceStore,
    now: () => 210,
    log,
    onError: (marketId, error) => caughtErrors.push({ marketId, code: error.code }),
  });
  store.close();

  assert.deepEqual(caughtErrors, [
    { marketId: 0, code: 'EVIDENCE_NOT_FOUND' },
    { marketId: 1, code: 'EVIDENCE_NOT_FOUND' },
  ]);
  assert.equal(harness.submits.length, 0);
  assert.equal(harness.prepares.length, 1); // Only the pre-crash prepare for market 0; zero new prepares or writes!
  assert.deepEqual(await readdir(evidenceDir), []);

  for (const expectedDigest of [digest0, digest1]) {
    assert.equal(
      logs.some(entry => entry.event === 'worker_attempt_deferred' && entry.reasonCode === 'evidence_missing' && entry.errorCode === 'EVIDENCE_NOT_FOUND' && entry.evidenceDigest === expectedDigest && Number.isInteger(entry.nextAttemptAt)),
      true,
    );
  }
});

test('persistEvidencePackage and recoverEvidencePackage refuse conflicting bytes, mismatched digests, symlinks, and binding mismatches', async t => {
  const dir = await makeTempDir(t, 'integrity');
  const root = join(dir, 'evidence');
  await import('node:fs/promises').then(fs => fs.mkdir(root, { recursive: true }));

  const evidence = makePriceEvidence();
  const digest = evidenceDigest(evidence);

  // Refuses persisting with mismatched digest
  await assert.rejects(
    persistEvidencePackage({ root, digest: 'a'.repeat(64), evidence }),
    e => e instanceof EvidenceExportError && e.code === 'DIGEST_MISMATCH',
  );
  assert.deepEqual(await readdir(root), []);

  // Atomic initial persist succeeds
  const first = await persistEvidencePackage({ root, digest, evidence });
  assert.equal(first.created, true);

  // Identical re-persist is idempotent
  const second = await persistEvidencePackage({ root, digest, evidence });
  assert.equal(second.created, false);

  // Pretty-printed JSON has different bytes for same object -> rejected with DIGEST_MISMATCH without touching disk
  const prettyBytes = Buffer.from(JSON.stringify(evidence, null, 2), 'utf8');
  await assert.rejects(
    persistEvidencePackage({ root, digest, bytes: prettyBytes }),
    e => e instanceof EvidenceExportError && e.code === 'DIGEST_MISMATCH',
  );

  // Empty or oversized payloads are rejected before disk writes
  await assert.rejects(
    persistEvidencePackage({ root, digest: sha256(Buffer.alloc(0)), bytes: Buffer.alloc(0) }),
    e => e instanceof EvidenceExportError && e.code === 'EMPTY',
  );
  const oversized = Buffer.alloc(MAX_EVIDENCE_BYTES + 1, 0x20);
  await assert.rejects(
    persistEvidencePackage({ root, digest: sha256(oversized), bytes: oversized }),
    e => e instanceof EvidenceExportError && e.code === 'TOO_LARGE',
  );

  // Wrong contractId or marketId binding fails explicitly
  await assert.rejects(
    recoverEvidencePackage({ root, digest, contractId: 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF', marketId: 0 }),
    e => e instanceof EvidenceRecoveryError && e.code === 'EVIDENCE_BINDING_MISMATCH',
  );
  await assert.rejects(
    recoverEvidencePackage({ root, digest, contractId: CONTRACT_ID, marketId: 99 }),
    e => e instanceof EvidenceRecoveryError && e.code === 'EVIDENCE_BINDING_MISMATCH',
  );

  // Tampering existing file on disk rejects BOTH recover and persist without overwriting
  const filePath = join(root, `${digest}.json`);
  const orig = await readFile(filePath);
  const flipped = Buffer.from(orig);
  flipped[15] ^= 0x01;
  await writeFile(filePath, flipped);

  await assert.rejects(
    recoverEvidencePackage({ root, digest, contractId: CONTRACT_ID, marketId: 0 }),
    e => e instanceof EvidenceExportError && e.code === 'DIGEST_MISMATCH',
  );
  await assert.rejects(
    persistEvidencePackage({ root, digest, evidence }),
    e => e instanceof EvidenceExportError && e.code === 'DIGEST_MISMATCH',
  );

  // Symlinked evidence file is rejected
  const symDir = await makeTempDir(t, 'sym');
  const outsideFile = join(dir, 'outside.json');
  await writeFile(outsideFile, orig);
  try {
    await symlink(outsideFile, join(symDir, `${digest}.json`));
    await assert.rejects(
      recoverEvidencePackage({ root: symDir, digest }),
      e => e instanceof EvidenceExportError && e.code === 'SYMLINK_REJECTED',
    );
  } catch (e) {
    if (e.code !== 'EPERM' && e.code !== 'EACCES') throw e;
  }
});

test('attemptStore and runner refuse conflicting digest bindings and fail closed when loader is missing', async t => {
  const dir = await makeTempDir(t, 'conflicts');
  const store = createAttemptStore(join(dir, 'attempts.sqlite'));
  try {
    const digestA = 'a'.repeat(64);
    const digestB = 'b'.repeat(64);
    assert.equal(store.commitEvidence({ network: Networks.TESTNET, contract: CONTRACT_ID, market: 5, evidenceHash: digestA, method: 'settle_price' }).created, true);
    assert.equal(store.commitEvidence({ network: Networks.TESTNET, contract: CONTRACT_ID, market: 5, evidenceHash: digestA, method: 'settle_price' }).created, false);

    assert.throws(
      () => store.commitEvidence({ network: Networks.TESTNET, contract: CONTRACT_ID, market: 5, evidenceHash: digestB, method: 'settle_price' }),
      e => e instanceof EvidenceRecoveryError && e.code === 'EVIDENCE_DIGEST_CONFLICT',
    );
    assert.throws(
      () => store.begin({ network: Networks.TESTNET, contract: CONTRACT_ID, market: 5, hash: 'tx1', signedXdr: 'xdr1', evidenceHash: digestB, sequence: '1' }),
      e => e instanceof EvidenceRecoveryError && e.code === 'EVIDENCE_DIGEST_CONFLICT',
    );

    // Runner must fail closed rather than calling providers if commitment exists without loadEvidence / evidenceDir.
    const harness = createHarness({ markets: { 5: { status: 1, closes_at: 200n, deadline: 1000n, kind: ['Price', 'ETH', 100n], question: 'Q5' } } });
    await assert.rejects(
      processMarket({
        client: harness.client,
        source: RESOLVER_ADDRESS,
        sign: async xdr => xdr,
        id: 5,
        providers: { contractId: CONTRACT_ID, price: async () => { throw new Error('must not be called'); } },
        saveEvidence: async () => {},
        attemptStore: store,
        now: () => 205,
      }),
      e => e instanceof EvidenceRecoveryError && e.code === 'EVIDENCE_LOADER_REQUIRED',
    );
  } finally {
    store.close();
  }
});

test('worker-recovery-drill executes all restart/failure checks cleanly in library and CLI modes', async t => {
  const workDir = await makeTempDir(t, 'drill-lib');
  const report = await runWorkerRecoveryDrill({ workDir });
  assert.equal(report.source, 'fixture');
  assert.equal(report.outcome, 'passed');
  assert.equal(report.checks.restartBeforePrepareRecoveredSameDigestAndBytes, true);
  assert.equal(report.checks.restartBeforeSubmitRecoveredSameDigestAndBytes, true);
  assert.equal(report.checks.missingFileBlockedSettlementAndLoggedObservableRetry, true);
  assert.equal(report.checks.tamperedFileRejectedWithoutOverwritingBytes, true);
  assert.equal(report.checks.conflictingDigestRejected, 'EVIDENCE_DIGEST_CONFLICT');

  const cliRun = spawnSync(process.execPath, ['--experimental-sqlite', 'scripts/worker-recovery-drill.mjs'], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  assert.equal(cliRun.status, 0, cliRun.stderr);
  const cliReport = JSON.parse(cliRun.stdout);
  assert.equal(cliReport.outcome, 'passed');

  // Importing worker.mjs has no side effects, validates required env explicitly, and resolves paths cleanly.
  await assert.rejects(createWorkerRuntime({}), /Set RESOLVER_SECRET and CONTRACT_ID/);
  const rtDir = await makeTempDir(t, 'runtime');
  const runtime = await createWorkerRuntime({
    RESOLVER_SECRET: Keypair.random().secret(),
    CONTRACT_ID,
    ATTEMPTS_DB_PATH: join(rtDir, 'attempts.sqlite'),
    EVIDENCE_DIR: join(rtDir, 'evidence'),
    SETTLEMENT_BATCH_SIZE: '5',
  });
  try {
    assert.equal(runtime.batchSize, 5);
    assert.equal(runtime.evidenceDir, join(rtDir, 'evidence'));
    assert.equal(runtime.attemptsDbPath, join(rtDir, 'attempts.sqlite'));
  } finally {
    runtime.close();
  }
});
