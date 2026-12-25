import test from 'node:test';
import assert from 'node:assert/strict';
import {Account, Keypair, Networks, TransactionBuilder, scValToNative} from '@stellar/stellar-sdk';
import {createServer} from 'vite';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {fileURLToPath} from 'node:url';
import {createClient, sc} from '../shared/stellar.mjs';
import {
  attachFeeEstimate,
  buildInvocation,
  buildTransactionIntent,
  formatEstimatedFee,
  validateTransactionIntent,
} from '../frontend/src/lib/transaction-intent.mjs';

const FIXTURE_CONTRACT = 'CCRZ7JKPNKRLPJO5XWF5WBBDOIU3UXCNP3PDEQ3YHYV4CVDC6WTHZ323';
const clientContract = 'CACP6QFWWZ7BBMDXB5KHC6AAQKE3HBQ4MFFZNNAIJWYK7P6GXJAMLHIN';
const frontendRoot = fileURLToPath(new URL('../frontend', import.meta.url));
const network = {networkPassphrase: Networks.TESTNET, contractId: FIXTURE_CONTRACT, rpcUrl: 'https://soroban-testnet.stellar.org'};
const source = Keypair.random().publicKey();
const otherAccount = Keypair.random().publicKey();

function openMarket(overrides = {}) {
  return {
    id: 1,
    question: 'Will the fixture event resolve YES?',
    kind: 'Event',
    asset: null,
    threshold: 0n,
    closes_at: 2000n,
    deadline: 3000n,
    status: 0,
    yes_pool: 900_000_000n,
    no_pool: 100_000_000n,
    outcome: 0,
    confidence: 0,
    evidence: new Uint8Array(32),
    ...overrides,
  };
}

function settledMarket(overrides = {}) {
  return openMarket({
    status: 2,
    outcome: 0,
    yes_pool: 30_000_000_000n,
    no_pool: 70_000_000_000n,
    ...overrides,
  });
}

function stakeIntent({market = openMarket(), position = null, amount = '10', side = 0, contextOverrides = {}, requestOverrides = {}} = {}) {
  return buildTransactionIntent(
    {type: 'predict', marketId: market.id, side, amount, ...requestOverrides},
    {source, now: 1000, network, market, position, ...contextOverrides},
  );
}

test('stake preview shows exact predict invocation parameters, network, fee and consequences', () => {
  const market = openMarket();
  const intent = stakeIntent({market});
  assert.equal(intent.action, 'stake');
  assert.equal(intent.method, 'predict');
  assert.equal(intent.amountUnits, 100_000_000n);
  assert.equal(intent.amountDisplay, '10.0000000 XLM');
  assert.equal(intent.estimatedPayoutDisplay, '11.0000000 XLM');
  assert.equal(intent.network.label, 'Stellar Testnet');
  assert.equal(intent.network.passphrase, Networks.TESTNET);
  assert.equal(intent.network.contractId, FIXTURE_CONTRACT);
  assert.equal(intent.market.id, 1);
  assert.equal(intent.market.question, market.question);
  assert.equal(intent.payoutDestination, FIXTURE_CONTRACT);
  assert.equal(intent.invocation, `predict(user=${source}, id=1, side=0, amount=100000000)`);
  assert.match(intent.consequences.join(' '), /Transfers 10\.0000000 XLM/);
  assert.match(intent.consequences.join(' '), /cannot be withdrawn early/);
  assert.match(intent.consequences.join(' '), /lose the full stake/);
  assert.match(intent.consequences.join(' '), /one position per market/);

  const invocation = buildInvocation(intent);
  assert.equal(invocation.method, 'predict');
  assert.deepEqual(invocation.args.map(scValToNative), [source, 1, 0, 100_000_000n]);

  const withFee = attachFeeEstimate(intent, {xdr: 'unsigned-xdr', hash: 'a'.repeat(64), fee: 10_000n, sequence: '1'});
  assert.deepEqual(withFee.fee, {stroops: '10000', xlm: '0.0010000 XLM', label: '0.0010000 XLM (10000 stroops)'});
  assert.equal(withFee.prepared.xdr, 'unsigned-xdr');
  assert.equal(withFee.fingerprint, intent.fingerprint);

  const validation = validateTransactionIntent(withFee, {
    request: {type: 'predict', marketId: 1, side: 0, amount: '10'},
    context: {source, now: 1000, network, market, position: null},
  });
  assert.deepEqual(validation, {valid: true, code: null, message: null});
});

test('claim preview reports payout destination and exact proportional payout formula', () => {
  const market = settledMarket();
  const position = {amount: 10_000_000_000n, side: 0, claimed: false};
  const intent = buildTransactionIntent(
    {type: 'claim', marketId: 1},
    {source, now: 4000, network, market, position},
  );
  assert.equal(intent.action, 'claim');
  assert.equal(intent.claimKind, 'payout');
  assert.equal(intent.method, 'claim');
  assert.equal(intent.payoutUnits, 33_333_333_333n);
  assert.equal(intent.payoutDisplay, '3333.3333333 XLM');
  assert.equal(intent.payoutDestination, source);
  assert.equal(intent.payoutDestinationLabel, 'Payout destination wallet');
  assert.equal(intent.invocation, `claim(user=${source}, id=1)`);
  assert.match(intent.consequences.join(' '), /connected wallet/);
  assert.match(intent.consequences.join(' '), /proportional formula/);
  assert.match(intent.consequences.join(' '), /cannot be repeated or undone/);

  const invocation = buildInvocation(intent);
  assert.equal(invocation.method, 'claim');
  assert.deepEqual(invocation.args.map(scValToNative), [source, 1]);

  const timeoutMarket = openMarket({closes_at: 1000n, deadline: 2000n});
  const refund = buildTransactionIntent(
    {type: 'claim', marketId: 1},
    {source, now: 2001, network, market: timeoutMarket, position: {amount: 5_000_000_000n, side: 1, claimed: false}},
  );
  assert.equal(refund.claimKind, 'refund');
  assert.equal(refund.payoutUnits, 5_000_000_000n);
  assert.equal(refund.payoutDestination, source);
  assert.equal(refund.payoutDestinationLabel, 'Refund destination wallet');
  assert.match(refund.consequences.join(' '), /original stake/);
});

test('claim preview rejects losing, claimed, not-ready and missing positions explicitly', () => {
  const losing = settledMarket({outcome: 1});
  assert.throws(() => buildTransactionIntent(
    {type: 'claim', marketId: 1},
    {source, now: 4000, network, market: losing, position: {amount: 10_000_000_000n, side: 0, claimed: false}},
  ), /lost; it has no payout/);

  assert.throws(() => buildTransactionIntent(
    {type: 'claim', marketId: 1},
    {source, now: 4000, network, market: settledMarket(), position: {amount: 10_000_000_000n, side: 0, claimed: true}},
  ), /already claimed/);

  const pending = openMarket({status: 1});
  assert.throws(() => buildTransactionIntent(
    {type: 'claim', marketId: 1},
    {source, now: 2500, network, market: pending, position: {amount: 10_000_000_000n, side: 0, claimed: false}},
  ), /not finalized/);

  assert.throws(() => buildTransactionIntent(
    {type: 'claim', marketId: 1},
    {source, now: 4000, network, market: settledMarket(), position: null},
  ), /No on-chain position/);
});

test('request resolution preview covers the contract time window', () => {
  const market = openMarket({closes_at: 1000n, deadline: 2000n});
  const intent = buildTransactionIntent(
    {type: 'request', marketId: 1},
    {source, now: 1500, network, market},
  );
  assert.equal(intent.action, 'request_resolution');
  assert.equal(intent.method, 'request');
  assert.equal(intent.invocation, 'request(id=1)');
  assert.match(intent.consequences.join(' '), /Resolution requested/);
  assert.match(intent.consequences.join(' '), /No funds are transferred/);
  assert.deepEqual(buildInvocation(intent).args.map(scValToNative), [1]);

  assert.throws(() => buildTransactionIntent(
    {type: 'request', marketId: 1},
    {source, now: 999, network, market},
  ), /has not closed yet/);
  assert.throws(() => buildTransactionIntent(
    {type: 'request', marketId: 1},
    {source, now: 2001, network, market},
  ), /window has passed/);
  assert.throws(() => buildTransactionIntent(
    {type: 'request', marketId: 1},
    {source, now: 1500, network, market: {...market, status: 1}},
  ), /open market/);
});

test('stake preview rejects invalid amounts, sides, closed markets, duplicates and network mismatches', () => {
  const market = openMarket();
  assert.throws(() => stakeIntent({market, amount: ''}), /Enter a stake amount/);
  assert.throws(() => stakeIntent({market, amount: '0'}), /Invalid stake amount.*positive/i);
  assert.throws(() => stakeIntent({market, amount: '1.12345678'}), /at most 7 decimals/);
  assert.throws(() => stakeIntent({market, amount: '1000000000000000001'}), /Invalid stake amount/);
  assert.throws(() => stakeIntent({market, side: 2}), /Choose YES or NO/);
  assert.throws(() => stakeIntent({market: {...market, status: 1}}), /not open for new positions/);
  assert.throws(() => stakeIntent({market, contextOverrides: {now: 2000}}), /closed and cannot accept a stake/);
  assert.throws(() => stakeIntent({market, position: {amount: 1n, side: 0, claimed: false}}), /already hold a position/);
  assert.throws(() => stakeIntent({market, contextOverrides: {source: ''}}), /Connect Freighter first/);
  assert.throws(() => stakeIntent({market, contextOverrides: {source: 'GUSER'}}), /not a valid Stellar address/);
  assert.throws(() => stakeIntent({market, contextOverrides: {network: {...network, networkPassphrase: Networks.PUBLIC}}}), /Mainnet transactions are blocked/);
  assert.throws(() => stakeIntent({market, contextOverrides: {network: {...network, contractId: ''}}}), /Contract ID is missing/);
  assert.throws(() => stakeIntent({market, contextOverrides: {market: null}}), /not loaded/);
  assert.throws(() => buildTransactionIntent(
    {type: 'predict', marketId: 2, side: 0, amount: '10'},
    {source, now: 1000, network, market},
  ), /does not match the loaded market/);
  assert.throws(() => buildTransactionIntent({type: 'unknown', marketId: 1}, {source, now: 1000, network, market}), /Unsupported transaction action/);

  const remaining = 100_000_000n;
  const nearlyFull = openMarket({yes_pool: 1_000_000_000_000_000_000n - remaining, no_pool: 0n});
  assert.equal(stakeIntent({market: nearlyFull, amount: '10'}).amountUnits, 100_000_000n);
  assert.throws(() => stakeIntent({market: nearlyFull, amount: '10.0000001'}), /maximum pool size/);
});

test('changing account, amount, market or network invalidates a preview', () => {
  const market = openMarket();
  const intent = stakeIntent({market});
  const baseRequest = {type: 'predict', marketId: 1, side: 0, amount: '10'};
  const baseContext = {source, now: 1000, network, market, position: null};

  const account = validateTransactionIntent(intent, {request: baseRequest, context: {...baseContext, source: otherAccount}});
  assert.equal(account.valid, false);
  assert.equal(account.code, 'account_changed');
  assert.match(account.message, /connected account changed/i);

  const amount = validateTransactionIntent(intent, {request: {...baseRequest, amount: '11'}, context: baseContext});
  assert.equal(amount.valid, false);
  assert.equal(amount.code, 'amount_changed');
  assert.match(amount.message, /stake amount changed/i);

  const side = validateTransactionIntent(intent, {request: {...baseRequest, side: 1}, context: baseContext});
  assert.equal(side.valid, false);
  assert.equal(side.code, 'amount_changed');

  const marketId = validateTransactionIntent(intent, {request: {...baseRequest, marketId: 2}, context: {...baseContext, market: openMarket({id: 2})}});
  assert.equal(marketId.valid, false);
  assert.equal(marketId.code, 'market_changed');

  const marketState = validateTransactionIntent(intent, {request: baseRequest, context: {...baseContext, market: openMarket({yes_pool: 910_000_000n})}});
  assert.equal(marketState.valid, false);
  assert.equal(marketState.code, 'market_changed');
  assert.match(marketState.message, /market data changed/i);

  const networkChanged = validateTransactionIntent(intent, {request: baseRequest, context: {...baseContext, network: {...network, networkPassphrase: Networks.PUBLIC}}});
  assert.equal(networkChanged.valid, false);
  assert.equal(networkChanged.code, 'network_changed');

  const contractChanged = validateTransactionIntent(intent, {request: baseRequest, context: {...baseContext, network: {...network, contractId: clientContract}}});
  assert.equal(contractChanged.valid, false);
  assert.equal(contractChanged.code, 'network_changed');

  const closed = validateTransactionIntent(intent, {request: baseRequest, context: {...baseContext, now: 2000}});
  assert.equal(closed.valid, false);
  assert.equal(closed.code, 'invalid_state');
  assert.match(closed.message, /closed/);

  const duplicate = validateTransactionIntent(intent, {request: baseRequest, context: {...baseContext, position: {amount: 1n, side: 0, claimed: false}}});
  assert.equal(duplicate.valid, false);
  assert.equal(duplicate.code, 'invalid_state');
  assert.match(duplicate.message, /already hold a position/);
});

test('changing a claim position or its payout invalidates the claim preview', () => {
  const market = settledMarket();
  const position = {amount: 10_000_000_000n, side: 0, claimed: false};
  const request = {type: 'claim', marketId: 1};
  const intent = buildTransactionIntent(request, {source, now: 4000, network, market, position});

  const amountChanged = validateTransactionIntent(intent, {
    request,
    context: {source, now: 4000, network, market, position: {...position, amount: 20_000_000_000n}},
  });
  assert.equal(amountChanged.valid, false);
  assert.equal(amountChanged.code, 'position_changed');

  const claimed = validateTransactionIntent(intent, {
    request,
    context: {source, now: 4000, network, market, position: {...position, claimed: true}},
  });
  assert.equal(claimed.valid, false);
  assert.equal(claimed.code, 'invalid_state');
  assert.match(claimed.message, /already claimed/);

  const missing = validateTransactionIntent(intent, {
    request,
    context: {source: otherAccount, now: 4000, network, market, position: null},
  });
  assert.equal(missing.valid, false);
  assert.equal(missing.code, 'account_changed');
});

test('fee preparation requires a complete prepared transaction and rejects bad fee values', () => {
  const intent = stakeIntent();
  assert.throws(() => attachFeeEstimate(intent, null), /fee estimate is missing/);
  assert.throws(() => attachFeeEstimate(intent, {fee: 10n, xdr: ''}), /prepared transaction is incomplete/);
  assert.throws(() => formatEstimatedFee(-1n), /cannot be negative/);
  assert.throws(() => formatEstimatedFee('not-a-number'), /integer stroop/);
});

test('shared client prepares a transaction preview without signing and signs only the exact previewed transaction', async () => {
  const payer = Keypair.random();
  let signCalls = 0;
  let prepareCalls = 0;
  const transport = {
    getAccount: async () => new Account(payer.publicKey(), '1'),
    prepareTransaction: async tx => {
      prepareCalls++;
      return tx;
    },
    sendTransaction: async tx => ({status: 'PENDING', hash: Buffer.from(tx.hash()).toString('hex')}),
    getTransaction: async () => ({status: 'SUCCESS', returnValue: null}),
  };
  const client = createClient({rpcUrl: 'https://rpc.invalid', contractId: clientContract, transport, pollIntervalMs: 0});
  const args = [sc.address(payer.publicKey()), sc.u32(1), sc.u32(0), sc.i128(10_000_000n)];

  const prepared = await client.previewTransaction(payer.publicKey(), 'predict', args);
  assert.equal(prepareCalls, 1);
  assert.equal(signCalls, 0);
  assert.equal(prepared.fee, 10_000n);
  assert.match(prepared.hash, /^[0-9a-f]{64}$/);
  assert.equal(prepared.networkPassphrase, Networks.TESTNET);
  assert.equal(typeof prepared.xdr, 'string');

  const sign = async (xdr, passphrase) => {
    signCalls++;
    const tx = TransactionBuilder.fromXDR(xdr, passphrase);
    tx.sign(payer);
    return tx.toXDR();
  };
  const signed = await client.signPreview(prepared, sign);
  assert.equal(signCalls, 1);
  const receipt = await client.writePrepared(signed, prepared.hash);
  assert.equal(receipt.status, 'confirmed');
  assert.equal(receipt.hash, prepared.hash);

  const alteredSign = async (xdr, passphrase) => {
    const tx = TransactionBuilder.fromXDR(xdr, passphrase);
    tx.sign(payer);
    return tx.toXDR();
  };
  const another = await client.previewTransaction(payer.publicKey(), 'predict', args);
  await assert.rejects(
    client.signPreview({...prepared, hash: another.hash === prepared.hash ? 'f'.repeat(64) : another.hash}, alteredSign),
    /does not match the confirmed preview/,
  );
  await assert.rejects(client.signPreview(null, sign), /prepared transaction preview is required/);

  const expensive = createClient({
    rpcUrl: 'https://rpc.invalid',
    contractId: clientContract,
    transport: {
      getAccount: async () => new Account(payer.publicKey(), '1'),
      prepareTransaction: async () => ({fee: '10000001', hash: () => new Uint8Array(32), toXDR: () => 'xdr'}),
    },
  });
  await assert.rejects(expensive.previewTransaction(payer.publicKey(), 'predict', args), /Estimated transaction fee exceeds 1 XLM limit/);
});

test('preview dialog renders the full intent summary and disables confirmation when invalid', async t => {
  const server = await createServer({root: frontendRoot, logLevel: 'silent', appType: 'custom', server: {middlewareMode: true}});
  t.after(() => server.close());
  const {default: TransactionPreviewDialog} = await server.ssrLoadModule('/src/components/TransactionPreviewDialog.jsx');
  const market = openMarket();
  const intent = attachFeeEstimate(stakeIntent({market}), {xdr: 'unsigned-xdr', hash: 'a'.repeat(64), fee: 10_000n, sequence: '1'});
  const html = renderToStaticMarkup(React.createElement(TransactionPreviewDialog, {
    preview: {id: 1, status: 'ready', intent, prepared: intent.prepared, error: '', invalidReason: null},
    busy: false,
    onClose: () => {},
    onConfirm: () => {},
  }));
  assert.match(html, /data-preview-status="ready"/);
  assert.match(html, /role="dialog"/);
  assert.match(html, /aria-modal="true"/);
  assert.match(html, /TRANSACTION INTENT PREVIEW/);
  assert.match(html, /Stake on a market outcome/);
  assert.match(html, new RegExp(market.question.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(html, /10\.0000000 XLM/);
  assert.match(html, /Stellar Testnet/);
  assert.match(html, /Test SDF Network ; September 2015/);
  assert.match(html, new RegExp(FIXTURE_CONTRACT));
  assert.match(html, /0\.0010000 XLM \(10000 stroops\)/);
  assert.match(html, /Transfers 10\.0000000 XLM/);
  assert.match(html, /Estimate from transaction simulation|Estimated from transaction simulation/);
  assert.match(html, /110000000 base units/);
  assert.match(html, /later stakes before close can change/);
  assert.match(html, new RegExp(`predict\\(user=${source}, id=1, side=0, amount=100000000\\)`));
  assert.match(html, /Confirm and sign in Freighter/);

  const invalidHtml = renderToStaticMarkup(React.createElement(TransactionPreviewDialog, {
    preview: {
      id: 1,
      status: 'invalid',
      intent,
      prepared: intent.prepared,
      error: 'The connected account changed. Close this preview and confirm a new transaction from the current account.',
      invalidReason: {code: 'account_changed', message: 'The connected account changed. Close this preview and confirm a new transaction from the current account.'},
    },
    busy: false,
    onClose: () => {},
    onConfirm: () => {},
  }));
  assert.match(invalidHtml, /data-preview-status="invalid"/);
  assert.match(invalidHtml, /role="alert"/);
  assert.match(invalidHtml, /connected account changed/);
  assert.match(invalidHtml, /Close and start again/);
  assert.match(invalidHtml, /disabled[^>]*>Confirm and sign in Freighter/);

  const preparingHtml = renderToStaticMarkup(React.createElement(TransactionPreviewDialog, {
    preview: {id: 1, status: 'preparing', intent, prepared: null, error: '', invalidReason: null},
    busy: true,
    onClose: () => {},
    onConfirm: () => {},
  }));
  assert.match(preparingHtml, /data-preview-status="preparing"/);
  assert.match(preparingHtml, /No signature has been requested/);
  assert.match(preparingHtml, /disabled[^>]*>Confirm and sign in Freighter/);
});
