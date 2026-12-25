import { Keypair, TransactionBuilder } from '@stellar/stellar-sdk';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient, Networks } from '../shared/stellar.mjs';
import { processMarket } from './runner.mjs';
import { createAttemptStore } from './attempts.mjs';
import { createWorkerEvidenceStore } from './evidence-store.mjs';
import { pollDueMarkets } from './scheduler.mjs';
import { priceObservations, eventObservations } from './providers.mjs';
import { writeStructuredLog } from '../shared/observability.mjs';

const defaultAttemptsDbPath = fileURLToPath(new URL('./attempts.sqlite', import.meta.url));
const defaultEvidenceDir = fileURLToPath(new URL('./evidence/', import.meta.url));

export async function runWorkerPass({
  client,
  source,
  sign,
  providers,
  attemptStore,
  evidenceStore,
  network = Networks.TESTNET,
  batchSize = 25,
  now = () => Math.floor(Date.now() / 1000),
  log = writeStructuredLog,
  onEvidencePersisted,
  onAttemptPrepared,
  onError = () => {},
}) {
  const count = await client.read(source, 'count');
  if (count > 1000) throw new Error('Scan limit exceeded; deploy an indexer before scaling');
  return pollDueMarkets({
    store: attemptStore,
    network: 'testnet',
    contract: providers.contractId,
    count,
    batchSize,
    now,
    process: (id, onMarketRead, context) => processMarket({
      client,
      source,
      sign,
      id,
      providers,
      saveEvidence: evidenceStore.saveEvidence,
      loadEvidence: evidenceStore.loadEvidence,
      attemptStore,
      network,
      now,
      onMarketRead,
      onEvent: detail => context?.emit?.(detail),
      onEvidencePersisted,
      onAttemptPrepared,
    }),
    onAttempt: event => log(
      event.event === 'worker_attempt_deferred' || event.event === 'worker_evidence_recovery_failed' ? 'error' : 'info',
      { ...event, service: 'revmarket-worker' },
    ),
    onError,
  });
}

export async function createWorkerRuntime(env = process.env) {
  if (!env.RESOLVER_SECRET || !env.CONTRACT_ID) {
    throw new Error('Set RESOLVER_SECRET and CONTRACT_ID in server environment');
  }
  const key = Keypair.fromSecret(env.RESOLVER_SECRET);
  const source = key.publicKey();
  const client = createClient({
    rpcUrl: env.STELLAR_RPC_URL || 'https://soroban-testnet.stellar.org',
    contractId: env.CONTRACT_ID,
  });
  const attemptsDbPath = env.ATTEMPTS_DB_PATH ? resolve(env.ATTEMPTS_DB_PATH) : defaultAttemptsDbPath;
  const evidenceDir = env.EVIDENCE_DIR ? resolve(env.EVIDENCE_DIR) : defaultEvidenceDir;
  await mkdir(evidenceDir, { recursive: true, mode: 0o700 });

  const attemptStore = createAttemptStore(attemptsDbPath);
  const evidenceStore = createWorkerEvidenceStore(evidenceDir);
  const sign = async (xdr, network) => {
    const tx = TransactionBuilder.fromXDR(xdr, network);
    tx.sign(key);
    return tx.toXDR();
  };
  const providers = {
    contractId: env.CONTRACT_ID,
    price: priceObservations,
    event: id => eventObservations(JSON.parse(env.EVENT_SOURCE_URLS || '[]'), id),
  };

  return {
    source,
    client,
    sign,
    providers,
    attemptStore,
    evidenceStore,
    evidenceDir,
    attemptsDbPath,
    batchSize: Number(env.SETTLEMENT_BATCH_SIZE || 25),
    runOnce: options => runWorkerPass({
      client,
      source,
      sign,
      providers,
      attemptStore,
      evidenceStore,
      batchSize: Number(env.SETTLEMENT_BATCH_SIZE || 25),
      ...options,
    }),
    close: () => attemptStore.close(),
  };
}

const isMain = Boolean(process.argv[1]) && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const runtime = await createWorkerRuntime(process.env);
  try {
    // One worker instance per resolver account. Never log credentials or upstream bodies.
    do {
      try {
        await runtime.runOnce();
      } catch (error) {
        writeStructuredLog('error', {
          service: 'revmarket-worker',
          event: 'worker_scan',
          reasonCode: 'worker_scan_failed',
          ...(typeof error?.code === 'string' ? { errorCode: error.code } : {}),
        });
      }
      if (process.env.RUN_ONCE === '1') break;
      await new Promise(r => setTimeout(r, 10_000));
    } while (true);
  } finally {
    runtime.close();
  }
}
