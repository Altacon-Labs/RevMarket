import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';

import {
  MARKET_DATA_STATES,
  assertWriteAccess,
  canBrowsePublicly,
  classifyMarketDataState,
  evaluateWriteAccess,
} from '../frontend/src/lib/visitor-browse.mjs';

test('unauthenticated visitors can browse public markets without an account or backend session', () => {
  const anonymous = canBrowsePublicly();
  assert.equal(anonymous.allowed, true);
  assert.equal(anonymous.requiresAccount, false);
  assert.equal(anonymous.requiresBackendSession, false);
  assert.equal(anonymous.mode, 'visitor-read-only');

  const connected = canBrowsePublicly({address: 'GABC123', authenticated: false, hasBackendSession: false});
  assert.equal(connected.allowed, true);
  assert.equal(connected.requiresBackendSession, false);
  assert.equal(connected.mode, 'wallet-connected');
});

test('classifyMarketDataState distinguishes live, empty, demo, and unavailable states', () => {
  const demoNoClient = classifyMarketDataState({client: null, source: 'GREAD'});
  assert.equal(demoNoClient.state, MARKET_DATA_STATES.DEMO);
  assert.equal(demoNoClient.isDemo, true);
  assert.equal(demoNoClient.isLive, false);
  assert.match(demoNoClient.banner, /sample preview/i);

  const demoNoSource = classifyMarketDataState({client: {}, source: ''});
  assert.equal(demoNoSource.state, MARKET_DATA_STATES.DEMO);
  assert.equal(demoNoSource.isLive, false);

  const unavailable = classifyMarketDataState({
    client: {},
    source: 'GREAD',
    error: new Error('RPC timeout'),
  });
  assert.equal(unavailable.state, MARKET_DATA_STATES.UNAVAILABLE);
  assert.equal(unavailable.isUnavailable, true);
  assert.equal(unavailable.isLive, false);
  assert.equal(unavailable.error, 'RPC timeout');
  assert.match(unavailable.banner, /unavailable.*RPC timeout/i);

  const empty = classifyMarketDataState({client: {}, source: 'GREAD', count: 0});
  assert.equal(empty.state, MARKET_DATA_STATES.EMPTY);
  assert.equal(empty.isEmpty, true);
  assert.equal(empty.isLive, true);
  assert.match(empty.banner, /No public markets/i);

  const live = classifyMarketDataState({client: {}, source: 'GREAD', count: 12});
  assert.equal(live.state, MARKET_DATA_STATES.LIVE);
  assert.equal(live.isLive, true);
  assert.equal(live.banner, '');
});

test('evaluateWriteAccess and assertWriteAccess gate writes on live-data and wallet state', () => {
  const demoState = classifyMarketDataState({client: null, source: ''});
  const unavailableState = classifyMarketDataState({client: {}, source: 'GREAD', error: 'offline'});
  const liveState = classifyMarketDataState({client: {}, source: 'GREAD', count: 5});
  const emptyState = classifyMarketDataState({client: {}, source: 'GREAD', count: 0});

  const demoBlocked = evaluateWriteAccess({address: 'GUSER', walletWritable: true, marketDataState: demoState});
  assert.equal(demoBlocked.allowed, false);
  assert.equal(demoBlocked.code, 'DEMO_DATA_READ_ONLY');
  assert.throws(
    () => assertWriteAccess({address: 'GUSER', walletWritable: true, marketDataState: demoState}),
    err => err.code === 'DEMO_DATA_READ_ONLY',
  );

  const unavailableBlocked = evaluateWriteAccess({address: 'GUSER', walletWritable: true, marketDataState: unavailableState});
  assert.equal(unavailableBlocked.allowed, false);
  assert.equal(unavailableBlocked.code, 'LIVE_DATA_UNAVAILABLE');
  assert.throws(
    () => assertWriteAccess({address: 'GUSER', walletWritable: true, marketDataState: unavailableState}),
    err => err.code === 'LIVE_DATA_UNAVAILABLE',
  );

  const noWalletBlocked = evaluateWriteAccess({address: '', walletWritable: false, marketDataState: liveState});
  assert.equal(noWalletBlocked.allowed, false);
  assert.equal(noWalletBlocked.code, 'WALLET_NOT_CONNECTED');
  assert.equal(noWalletBlocked.requiresWallet, true);
  assert.throws(
    () => assertWriteAccess({address: '', walletWritable: false, marketDataState: liveState}),
    err => err.code === 'WALLET_NOT_CONNECTED',
  );

  const wrongNetworkBlocked = evaluateWriteAccess({
    address: 'GUSER',
    walletWritable: false,
    marketDataState: liveState,
    networkGuidance: {writeBlockedReason: 'Switch Freighter to Stellar Testnet.'},
  });
  assert.equal(wrongNetworkBlocked.allowed, false);
  assert.equal(wrongNetworkBlocked.code, 'WALLET_NETWORK_UNSUPPORTED');
  assert.equal(wrongNetworkBlocked.reason, 'Switch Freighter to Stellar Testnet.');

  const liveAllowed = assertWriteAccess({address: 'GUSER', walletWritable: true, marketDataState: liveState});
  assert.equal(liveAllowed.allowed, true);
  assert.equal(liveAllowed.code, 'WRITES_ENABLED');

  const emptyAllowed = assertWriteAccess({address: 'GUSER', walletWritable: true, marketDataState: emptyState});
  assert.equal(emptyAllowed.allowed, true);
  assert.equal(emptyAllowed.code, 'WRITES_ENABLED');
});

test('App.jsx and MarketGrid.jsx wire visitor-browse state without presenting demo or unavailable data as live', () => {
  const appSource = readFileSync(new URL('../frontend/src/App.jsx', import.meta.url), 'utf8');
  assert.match(appSource, /from '\.\/lib\/visitor-browse\.mjs'/);
  assert.match(appSource, /classifyMarketDataState/);
  assert.match(appSource, /evaluateWriteAccess/);
  assert.match(appSource, /assertWriteAccess/);
  assert.doesNotMatch(appSource, /Fallback to mock data so platform is interactive/);
  assert.doesNotMatch(appSource, /serve interactive mock data smoothly/);

  const gridSource = readFileSync(new URL('../frontend/src/components/MarketGrid.jsx', import.meta.url), 'utf8');
  assert.match(gridSource, /marketDataState/);
  assert.match(gridSource, /Sample preview markets/);
});
