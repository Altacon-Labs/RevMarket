import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {EvidenceExportError, exportEvidence} from '../service/evidence-export.mjs';

const CONTRACT_ID = 'CCRZ7JKPNKRLPJO5XWF5WBBDOIU3UXCNP3PDEQ3YHYV4CVDC6WTHZ323';
const RULES_DIGEST = '64e154c9898827651153a989e28a5674e8c92c179221b55264784d491c6306e9';
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function makeV2Evidence(overrides = {}) {
  return {
    version: 2,
    network: 'testnet',
    contractId: CONTRACT_ID,
    marketId: null,
    rulesDigest: RULES_DIGEST,
    question: 'Will BTC/USD exceed 100,000 USD at the observation time?',
    closesAt: 1800000000,
    observations: [{source: 'coinbase', observedAt: 1800000060, price: '1000010000000'}],
    decision: '1000010000000',
    ...overrides,
  };
}

test('exportEvidence exports valid v2 evidence with network and canonical rulesDigest intact', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'revmarket-v2-export-'));
  const root = join(dir, 'root');
  const out = join(dir, 'out');
  await import('node:fs/promises').then(fs => Promise.all([fs.mkdir(root), fs.mkdir(out)]));
  try {
    const payload = Buffer.from(JSON.stringify(makeV2Evidence()));
    const digest = sha256(payload);
    await writeFile(join(root, `${digest}.json`), payload);

    const res = await exportEvidence({root, digest, out});
    assert.equal(res.digest, digest);
    assert.equal(res.version, 2);
    assert.equal(res.network, 'testnet');
    assert.equal(res.contractId, CONTRACT_ID);
    assert.equal(res.marketId, null);
    assert.equal(res.rulesDigest, RULES_DIGEST);
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

test('exportEvidence rejects v2 evidence with all-zero rulesDigest or missing network', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'revmarket-v2-export-bad-'));
  const root = join(dir, 'root');
  const out = join(dir, 'out');
  await import('node:fs/promises').then(fs => Promise.all([fs.mkdir(root), fs.mkdir(out)]));
  try {
    const badRules = Buffer.from(JSON.stringify(makeV2Evidence({rulesDigest: '0'.repeat(64)})));
    const badRulesDigest = sha256(badRules);
    await writeFile(join(root, `${badRulesDigest}.json`), badRules);
    await assert.rejects(
      () => exportEvidence({root, digest: badRulesDigest, out}),
      err => err instanceof EvidenceExportError && err.code === 'NOT_V2_EVIDENCE' && /rulesDigest/.test(err.message),
    );

    const badNetwork = Buffer.from(JSON.stringify(makeV2Evidence({network: '   '})));
    const badNetworkDigest = sha256(badNetwork);
    await writeFile(join(root, `${badNetworkDigest}.json`), badNetwork);
    await assert.rejects(
      () => exportEvidence({root, digest: badNetworkDigest, out}),
      err => err instanceof EvidenceExportError && err.code === 'NOT_V2_EVIDENCE' && /network/.test(err.message),
    );
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});
