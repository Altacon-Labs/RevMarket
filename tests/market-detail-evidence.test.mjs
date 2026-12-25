import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createServer} from 'vite';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {MemoryRouter} from 'react-router-dom';
import {fileURLToPath} from 'node:url';

const FIXTURE_DIGEST = '7a52df7e56ccf05cef40ec4f8e2958f779b24824855a82091731e7d7a4360051';
const FIXTURE_CONTRACT = 'CCRZ7JKPNKRLPJO5XWF5WBBDOIU3UXCNP3PDEQ3YHYV4CVDC6WTHZ323';
const frontendRoot = fileURLToPath(new URL('../frontend', import.meta.url));

function settledMarket() {
  return {
    id: 996,
    question: 'Integration fixture: deterministic YES (not a real-world event)',
    kind: 'Event',
    asset: null,
    threshold: 0n,
    closes_at: 1793201196n,
    deadline: 1793204796n,
    status: 2,
    yes_pool: 31_000_000_000n,
    no_pool: 49_000_000_000n,
    outcome: 1,
    confidence: 9900,
    evidence: Uint8Array.from(Buffer.from(FIXTURE_DIGEST, 'hex')),
  };
}

test('the reachable market detail route renders the settlement outcome and local evidence verifier', async t => {
  const server = await createServer({
    root: frontendRoot,
    logLevel: 'silent',
    appType: 'custom',
    server: {middlewareMode: true},
  });
  t.after(() => server.close());

  const {default: MarketDetailPage} = await server.ssrLoadModule('/src/components/MarketDetailPage.jsx');
  const html = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      {initialEntries: [{pathname: '/event/deterministic-yes', hash: '#996', search: ''}]},
      React.createElement(MarketDetailPage, {
        markets: [settledMarket()],
        positions: {},
        now: 1793204800,
        contractId: FIXTURE_CONTRACT,
      }),
    ),
  );

  assert.match(html, /SETTLEMENT EVIDENCE/);
  assert.match(html, /data-testid="settlement-evidence"/);
  assert.match(html, /Outcome/);
  assert.match(html, /NO/);
  assert.match(html, /99\.00%/);
  assert.match(html, new RegExp(FIXTURE_DIGEST));
  assert.match(html, /Digest match verifies these bytes against the recorded commitment/);

  // Native file input plus a described-by help text: usable from the keyboard.
  assert.match(html, /type="file"/);
  assert.match(html, /aria-describedby="evidence-file-help"/);
  assert.match(html, /id="evidence-file-help"/);
  assert.match(html, /never uploaded/);
});

test('a settled v2 market offers a digest-bound evidence download instead of the v1 file verifier', async t => {
  const server = await createServer({
    root: frontendRoot,
    logLevel: 'silent',
    appType: 'custom',
    server: {middlewareMode: true},
  });
  t.after(() => server.close());

  const {default: MarketDetailPage} = await server.ssrLoadModule('/src/components/MarketDetailPage.jsx');
  const bytes = Buffer.from(JSON.stringify({version: 2, network: 'testnet', marketAddress: FIXTURE_CONTRACT, decision: {outcome: 'No'}}));
  const digest = createHash('sha256').update(bytes).digest('hex');
  const v2Market = {
    ...settledMarket(),
    id: 997,
    version: 2,
    finalOutcome: 'No',
    outcome: 'No',
    evidence: Uint8Array.from(Buffer.from(digest, 'hex')),
  };
  const html = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      {initialEntries: [{pathname: '/event/v2', hash: '#997', search: ''}]},
      React.createElement(MarketDetailPage, {
        markets: [v2Market],
        positions: {},
        now: 1793204800,
        contractId: FIXTURE_CONTRACT,
      }),
    ),
  );

  assert.match(html, /data-testid="evidence-download"/);
  assert.match(html, /Download v2 evidence package/);
  assert.match(html, new RegExp(digest));
  assert.match(html, /never re-serialized/);
  assert.doesNotMatch(html, /type="file"/);
});

test('a refundable market explains that settlement evidence is not expected', async t => {
  const server = await createServer({
    root: frontendRoot,
    logLevel: 'silent',
    appType: 'custom',
    server: {middlewareMode: true},
  });
  t.after(() => server.close());

  const {default: MarketDetailPage} = await server.ssrLoadModule('/src/components/MarketDetailPage.jsx');
  const refundable = {...settledMarket(), status: 3, deadline: 1793201190n};
  const html = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      {initialEntries: [{pathname: '/event/refund', hash: '#996', search: ''}]},
      React.createElement(MarketDetailPage, {
        markets: [refundable],
        positions: {},
        now: 1793201200,
        contractId: FIXTURE_CONTRACT,
      }),
    ),
  );

  assert.match(html, /Refund path/);
  assert.match(html, /does not require settlement evidence/);
  assert.doesNotMatch(html, /type="file"/);
});


test('market detail shows seven-decimal pool amounts separately from pool shares and legacy payout', async t => {
  const server = await createServer({root: frontendRoot, logLevel: 'silent', appType: 'custom', server: {middlewareMode: true}});
  t.after(() => server.close());
  const {default: MarketDetailPage} = await server.ssrLoadModule('/src/components/MarketDetailPage.jsx');
  const market = {
    id: 1, question: 'Pool display regression fixture', kind: 'Event', asset: null,
    threshold: 0n, closes_at: 2000n, deadline: 3000n, status: 0,
    yes_pool: 900_000_000n, no_pool: 100_000_000n, outcome: 0,
    confidence: 0, evidence: new Uint8Array(32),
  };
  const html = renderToStaticMarkup(React.createElement(MemoryRouter,
    {initialEntries: [{pathname: '/event/pool', hash: '#1'}]},
    React.createElement(MarketDetailPage, {
      markets: [market], positions: {}, address: 'GUSER', authenticated: true,
      now: 1000, previewMode: false,
    })));
  assert.match(html, /YES pool/);
  assert.match(html, /90\.0000000 XLM/);
  assert.match(html, /90\.00%/);
  assert.match(html, /NO pool/);
  assert.match(html, /10\.0000000 XLM/);
  assert.match(html, /10\.00%/);
  assert.match(html, /Estimated payout \(legacy settlement\)/);
  assert.match(html, /11\.0000000 XLM/);
  assert.match(html, /110000000 base units/);
  assert.match(html, /100000000 base units/);
  assert.match(html, /Integer settlement rounds down to whole base units/);
  assert.match(html, /later stakes added before close can change pool totals/);
});

test('empty market detail keeps the empty pool state instead of inventing a 50 percent share', async t => {
  const server = await createServer({root: frontendRoot, logLevel: 'silent', appType: 'custom', server: {middlewareMode: true}});
  t.after(() => server.close());
  const {default: MarketDetailPage} = await server.ssrLoadModule('/src/components/MarketDetailPage.jsx');
  const market = {
    id: 1, question: 'Empty pool fixture', kind: 'Event', asset: null,
    threshold: 0n, closes_at: 2000n, deadline: 3000n, status: 0,
    yes_pool: 0n, no_pool: 0n, outcome: 0, confidence: 0, evidence: new Uint8Array(32),
  };
  const html = renderToStaticMarkup(React.createElement(MemoryRouter,
    {initialEntries: [{pathname: '/event/empty', hash: '#1'}]},
    React.createElement(MarketDetailPage, {markets: [market], positions: {}, now: 1000})));
  assert.match(html, /0\.0000000 XLM/);
  assert.match(html, />—</);
  assert.doesNotMatch(html, /50\.00%/);
});
test('market detail surfaces truncation remainder, one-sided pool warnings, held position estimates, and empty winning pool refunds', async t => {
  const server = await createServer({root: frontendRoot, logLevel: 'silent', appType: 'custom', server: {middlewareMode: true}});
  t.after(() => server.close());
  const {default: MarketDetailPage} = await server.ssrLoadModule('/src/components/MarketDetailPage.jsx');

  // 20 XLM on YES, 10 XLM on NO; default 10 XLM stake on YES gives (100M * 400M) / 300M = 133_333_333 remainder 100_000_000.
  const roundedMarket = {
    id: 2, question: 'Rounding pool fixture', kind: 'Event', asset: null,
    threshold: 0n, closes_at: 2000n, deadline: 3000n, status: 0,
    yes_pool: 200_000_000n, no_pool: 100_000_000n, outcome: 0, confidence: 0, evidence: new Uint8Array(32),
  };
  const roundedHtml = renderToStaticMarkup(React.createElement(MemoryRouter,
    {initialEntries: [{pathname: '/event/round', hash: '#2'}]},
    React.createElement(MarketDetailPage, {
      markets: [roundedMarket], positions: {}, address: 'GUSER', authenticated: true, now: 1000, previewMode: false,
    })));
  assert.match(roundedHtml, /13\.3333333 XLM/);
  assert.match(roundedHtml, /133333333 base units/);
  assert.match(roundedHtml, /truncates a 100000000-unit remainder/);

  // One-sided pool when chosen NO side is empty (0 before stake).
  const oneSidedMarket = {
    id: 3, question: 'One-sided pool fixture', kind: 'Event', asset: null,
    threshold: 0n, closes_at: 2000n, deadline: 3000n, status: 0,
    yes_pool: 100_000_000n, no_pool: 0n, outcome: 0, confidence: 0, evidence: new Uint8Array(32),
  };
  const emptyChosenHtml = renderToStaticMarkup(React.createElement(MemoryRouter,
    {initialEntries: [{pathname: '/event/one-sided', hash: '#3', search: '?side=1'}]},
    React.createElement(MarketDetailPage, {
      markets: [oneSidedMarket], positions: {}, address: 'GUSER', authenticated: true, now: 1000, previewMode: false,
    })));
  assert.match(emptyChosenHtml, /20\.0000000 XLM/);
  assert.match(emptyChosenHtml, /200000000 base units/);
  assert.match(emptyChosenHtml, /NO currently has an empty pre-stake pool/);

  // Existing open position shows integer payout estimate in base units + later stakes warning.
  const heldHtml = renderToStaticMarkup(React.createElement(MemoryRouter,
    {initialEntries: [{pathname: '/event/held', hash: '#2'}]},
    React.createElement(MarketDetailPage, {
      markets: [{...roundedMarket, yes_pool: 300_000_000n}],
      positions: {2: {side: 0, amount: 100_000_000n, claimed: false}},
      address: 'GUSER', authenticated: true, now: 1000, previewMode: false,
    })));
  assert.match(heldHtml, /You hold/);
  assert.match(heldHtml, /133333333 base units/);
  assert.match(heldHtml, /later stakes before close can change pool totals/);

  // Empty winning pool at settlement transitions market to status 3 and shows 1:1 base-unit refund.
  const refundHtml = renderToStaticMarkup(React.createElement(MemoryRouter,
    {initialEntries: [{pathname: '/event/refunded', hash: '#4'}]},
    React.createElement(MarketDetailPage, {
      markets: [{...oneSidedMarket, id: 4, status: 3, outcome: 1}],
      positions: {4: {side: 0, amount: 100_000_000n, claimed: false}},
      address: 'GUSER', authenticated: true, now: 2500, previewMode: false,
    })));
  assert.match(refundHtml, /Refund estimate \(legacy settlement\)/);
  assert.match(refundHtml, /100000000 base units/);
  assert.match(refundHtml, /settled winning pool is empty \(0 base units\)/);

  // Settled win and settled loss render explicit base-unit settlement outcomes.
  const settledWinHtml = renderToStaticMarkup(React.createElement(MemoryRouter,
    {initialEntries: [{pathname: '/event/settled-win', hash: '#2'}]},
    React.createElement(MarketDetailPage, {
      markets: [{...roundedMarket, yes_pool: 300_000_000n, status: 2, outcome: 0}],
      positions: {2: {side: 0, amount: 100_000_000n, claimed: false}},
      address: 'GUSER', authenticated: true, now: 2500, previewMode: false,
    })));
  assert.match(settledWinHtml, /Settled payout \(legacy settlement\)/);
  assert.match(settledWinHtml, /133333333 base units/);

  const settledLossHtml = renderToStaticMarkup(React.createElement(MemoryRouter,
    {initialEntries: [{pathname: '/event/settled-loss', hash: '#2'}]},
    React.createElement(MarketDetailPage, {
      markets: [{...roundedMarket, yes_pool: 300_000_000n, status: 2, outcome: 1}],
      positions: {2: {side: 0, amount: 100_000_000n, claimed: false}},
      address: 'GUSER', authenticated: true, now: 2500, previewMode: false,
    })));
  assert.match(settledLossHtml, /0\.0000000 XLM/);
  assert.match(settledLossHtml, /opposing outcome won settlement/);

  // Corrupt or mismatched position data surfaces an explicit error instead of guessing.
  const invalidPosHtml = renderToStaticMarkup(React.createElement(MemoryRouter,
    {initialEntries: [{pathname: '/event/invalid-pos', hash: '#2'}]},
    React.createElement(MarketDetailPage, {
      markets: [roundedMarket],
      positions: {2: {side: 0, amount: 500_000_000n, claimed: false}},
      address: 'GUSER', authenticated: true, now: 1000, previewMode: false,
    })));
  assert.match(invalidPosHtml, /role="alert"/);
  assert.match(invalidPosHtml, /Position stake exceeds the recorded pool on that outcome/);
});

test('verifier help explains byte commitment, binding, provenance, and factual correctness without wallet or login', async t => {
  const server = await createServer({root: frontendRoot, logLevel: 'silent', appType: 'custom', server: {middlewareMode: true}});
  t.after(() => server.close());
  const {default: MarketDetailPage} = await server.ssrLoadModule('/src/components/MarketDetailPage.jsx');
  const {default: InfoPage} = await server.ssrLoadModule('/src/components/InfoPage.jsx');

  // Unauthenticated, no wallet: settled v1 market.
  const settledHtml = renderToStaticMarkup(React.createElement(MemoryRouter,
    {initialEntries: [{pathname: '/event/help-v1', hash: '#996'}]},
    React.createElement(MarketDetailPage, {
      markets: [settledMarket()], positions: {}, address: null, authenticated: false,
      now: 1793204800, contractId: FIXTURE_CONTRACT,
    })));
  assert.match(settledHtml, /data-testid="evidence-verifier-help"/);
  assert.match(settledHtml, /data-testid="evidence-help-digest-integrity"/);
  assert.match(settledHtml, /data-testid="evidence-help-market-rules-binding"/);
  assert.match(settledHtml, /data-testid="evidence-help-provenance"/);
  assert.match(settledHtml, /data-testid="evidence-help-factual-correctness"/);
  assert.match(settledHtml, /proves byte commitment only/i);
  assert.match(settledHtml, /without connecting a wallet or signing in to the backend/i);

  // Also available on pending markets with missing digest and no wallet/login.
  const pendingMarket = {
    ...settledMarket(),
    id: 998,
    status: 0,
    outcome: 0,
    confidence: 0,
    evidence: new Uint8Array(32),
  };
  const pendingHtml = renderToStaticMarkup(React.createElement(MemoryRouter,
    {initialEntries: [{pathname: '/event/help-pending', hash: '#998'}]},
    React.createElement(MarketDetailPage, {
      markets: [pendingMarket], positions: {}, address: null, authenticated: false,
      now: 1793200000, contractId: FIXTURE_CONTRACT,
    })));
  assert.match(pendingHtml, /data-testid="evidence-verifier-help"/);
  assert.match(pendingHtml, /proves byte commitment only/i);

  // Public how-it-works page also exposes the same explanation without auth.
  const infoHtml = renderToStaticMarkup(React.createElement(MemoryRouter,
    {initialEntries: ['/how-it-works']},
    React.createElement(InfoPage, {page: 'how-it-works'})));
  assert.match(infoHtml, /Evidence verification/);
  assert.match(infoHtml, /proves byte commitment only/i);
  assert.match(infoHtml, /without connecting a wallet or signing in to the backend/i);
});
