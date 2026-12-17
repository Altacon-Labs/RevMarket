import test from 'node:test';
import assert from 'node:assert/strict';
import {Keypair, Networks} from '@stellar/stellar-sdk';
import {
  FREIGHTER_SWITCH_STEPS,
  REQUIRED_NETWORK,
  assertWritableWallet,
  buildNetworkGuidance,
  classifyNetworkDetails,
  createIdleSwitchRequest,
  executeNetworkSwitchRequest,
  isWalletWritable,
  reconcileSwitchRequestWithObservation,
} from '../frontend/src/lib/wallet-network.mjs';
import {
  checkWallet,
  connectWithNetwork,
  getExistingWalletState,
  observeWalletNetwork,
  requestFreighterTestnetSwitch,
  signer,
} from '../frontend/src/lib/wallet.mjs';
import {ensureActivitySession} from '../frontend/src/lib/backend.mjs';

const walletA = Keypair.random().publicKey();
const walletB = Keypair.random().publicKey();

test('classifyNetworkDetails recognizes Stellar Testnet including minimal fixture payloads', () => {
  const full = classifyNetworkDetails({
    network: 'TESTNET',
    networkName: 'Test Net',
    networkPassphrase: Networks.TESTNET,
  });
  assert.equal(full.status, 'supported');
  assert.equal(full.label, 'Stellar Testnet');
  assert.equal(full.supported, true);
  assert.equal(full.writable, true);
  assert.equal(full.readOnly, false);
  assert.equal(full.error, '');

  const minimal = classifyNetworkDetails({networkPassphrase: Networks.TESTNET});
  assert.equal(minimal.status, 'supported');
  assert.equal(minimal.writable, true);
  assert.equal(minimal.readOnly, false);
});

test('classifyNetworkDetails blocks Mainnet, Futurenet, and spoofed custom networks in read-only mode', () => {
  const mainnet = classifyNetworkDetails({
    network: 'PUBLIC',
    networkName: 'Main Net',
    networkPassphrase: Networks.PUBLIC,
  });
  assert.equal(mainnet.status, 'unsupported');
  assert.equal(mainnet.id, 'mainnet');
  assert.equal(mainnet.label, 'Stellar Mainnet (Public)');
  assert.equal(mainnet.supported, false);
  assert.equal(mainnet.writable, false);
  assert.equal(mainnet.readOnly, true);
  assert.match(mainnet.error, /Stellar Mainnet \(Public\)/);
  assert.match(mainnet.error, /Stellar Testnet only/);

  const futurenet = classifyNetworkDetails({
    network: 'FUTURENET',
    networkPassphrase: Networks.FUTURENET,
  });
  assert.equal(futurenet.status, 'unsupported');
  assert.equal(futurenet.id, 'futurenet');
  assert.equal(futurenet.label, 'Stellar Futurenet');
  assert.equal(futurenet.writable, false);
  assert.equal(futurenet.readOnly, true);

  // Even if a custom network claims name "Test Net", wrong passphrase must never be treated as Testnet
  const spoofed = classifyNetworkDetails({
    network: 'TESTNET',
    networkName: 'Test Net',
    networkPassphrase: 'Custom Spoofed Network ; 2026',
  });
  assert.equal(spoofed.status, 'unsupported');
  assert.equal(spoofed.id, 'custom');
  assert.equal(spoofed.writable, false);
  assert.equal(spoofed.readOnly, true);
  assert.match(spoofed.label, /passphrase mismatch/i);
});

test('classifyNetworkDetails handles unobserved, empty, and error responses explicitly', () => {
  const unobserved = classifyNetworkDetails(null);
  assert.equal(unobserved.status, 'unobserved');
  assert.equal(unobserved.writable, false);
  assert.equal(unobserved.readOnly, true);

  const errored = classifyNetworkDetails({error: {message: 'Freighter is locked'}});
  assert.equal(errored.status, 'unreadable');
  assert.equal(errored.writable, false);
  assert.equal(errored.readOnly, true);
  assert.equal(errored.error, 'Freighter is locked');

  const empty = classifyNetworkDetails({network: '', networkPassphrase: ''});
  assert.equal(empty.status, 'unreadable');
  assert.equal(empty.writable, false);
  assert.equal(empty.readOnly, true);
  assert.match(empty.error, /did not report a network passphrase/i);
});

test('assertWritableWallet succeeds on Testnet and throws explicit errors on unsupported or mismatched wallets', () => {
  const ok = assertWritableWallet({
    expectedAddress: walletA,
    account: {address: walletA},
    network: {networkPassphrase: Networks.TESTNET},
  });
  assert.equal(ok.address, walletA);
  assert.equal(ok.observed.supported, true);

  assert.throws(
    () => assertWritableWallet({expectedAddress: '', account: {address: walletA}, network: {networkPassphrase: Networks.TESTNET}}),
    err => err.code === 'WALLET_NOT_CONNECTED' && /Connect Freighter/i.test(err.message),
  );

  assert.throws(
    () => assertWritableWallet({expectedAddress: walletA, account: {address: walletB}, network: {networkPassphrase: Networks.TESTNET}}),
    err => err.code === 'WALLET_ACCOUNT_CHANGED' && /Wallet account changed/i.test(err.message),
  );

  assert.throws(
    () => assertWritableWallet({expectedAddress: walletA, account: {address: walletA}, network: {networkPassphrase: Networks.PUBLIC}}),
    err => err.code === 'UNSUPPORTED_WALLET_NETWORK'
      && /Stellar Mainnet \(Public\)/.test(err.message)
      && /Stellar Testnet/.test(err.message)
      && /read-only browsing remains available/i.test(err.message)
      && err.requestedNetwork.passphrase === REQUIRED_NETWORK.passphrase,
  );

  assert.throws(
    () => assertWritableWallet({expectedAddress: walletA, account: {address: walletA}, network: {error: 'Extension locked'}}),
    err => err.code === 'WALLET_NETWORK_UNREADABLE'
      && /Extension locked/.test(err.message)
      && /read-only browsing remains available/i.test(err.message),
  );

  assert.throws(
    () => assertWritableWallet({expectedAddress: walletA, account: {address: walletA}, network: null}),
    err => err.code === 'WALLET_NETWORK_UNOBSERVED'
      && /not been observed yet/i.test(err.message),
  );
});

test('requested switch never claims success until observed from the wallet', async () => {
  let activePassphrase = Networks.PUBLIC;
  let switchCalled = 0;

  // Even when requestSwitch resolves without throwing, Freighter still reports Mainnet -> stays pending!
  const firstAttempt = await executeNetworkSwitchRequest({
    requestSwitch: async passphrase => {
      assert.equal(passphrase, Networks.TESTNET);
      switchCalled++;
    },
    observeNetwork: async () => ({networkPassphrase: activePassphrase}),
  });

  assert.equal(switchCalled, 1);
  assert.equal(firstAttempt.observed.id, 'mainnet');
  assert.equal(firstAttempt.observed.writable, false);
  assert.equal(firstAttempt.switchRequest.status, 'pending');
  assert.match(firstAttempt.switchRequest.message, /Requested Stellar Testnet, but Freighter still reports Stellar Mainnet \(Public\)/);
  assert.match(firstAttempt.switchRequest.message, /writes stay blocked in read-only mode/i);

  const pendingGuidance = buildNetworkGuidance({
    address: walletA,
    observed: firstAttempt.observed,
    switchRequest: firstAttempt.switchRequest,
  });
  assert.equal(pendingGuidance.writesAllowed, false);
  assert.equal(pendingGuidance.readOnlySafe, true);
  assert.equal(pendingGuidance.isMismatch, true);
  assert.equal(pendingGuidance.observedLabel, 'Stellar Mainnet (Public)');
  assert.match(pendingGuidance.requestedLabel, /awaiting Freighter observation/i);
  assert.equal(pendingGuidance.steps.length, FREIGHTER_SWITCH_STEPS.length);

  // Subsequent observation still reporting Futurenet keeps the switch request pending
  const stillUnsupported = classifyNetworkDetails({networkPassphrase: Networks.FUTURENET});
  const stillPending = reconcileSwitchRequestWithObservation(firstAttempt.switchRequest, stillUnsupported);
  assert.equal(stillPending.status, 'pending');
  assert.match(stillPending.message, /Stellar Futurenet/);

  // Only once Freighter reports Networks.TESTNET does the switch become confirmed and writes enabled
  activePassphrase = Networks.TESTNET;
  const observedTestnet = classifyNetworkDetails({networkPassphrase: activePassphrase});
  const confirmed = reconcileSwitchRequestWithObservation(stillPending, observedTestnet);
  assert.equal(confirmed.status, 'confirmed');
  assert.match(confirmed.message, /Observed Stellar Testnet from Freighter/);

  const activeGuidance = buildNetworkGuidance({
    address: walletA,
    observed: observedTestnet,
    switchRequest: confirmed,
  });
  assert.equal(activeGuidance.writesAllowed, true);
  assert.equal(activeGuidance.readOnlySafe, false);
  assert.equal(activeGuidance.isMismatch, false);
  assert.equal(activeGuidance.observedLabel, 'Stellar Testnet');
  assert.match(activeGuidance.requestedLabel, /observed from Freighter/i);
});

test('failed switch request keeps explicit error and preserves real observed network', async () => {
  const result = await executeNetworkSwitchRequest({
    requestSwitch: async () => {
      throw new Error('User declined network change');
    },
    observeNetwork: async () => ({networkPassphrase: Networks.PUBLIC}),
  });

  assert.equal(result.switchRequest.status, 'failed');
  assert.match(result.switchRequest.message, /User declined network change/);
  assert.match(result.switchRequest.message, /Observed network remains Stellar Mainnet \(Public\)/);
  assert.equal(result.observed.id, 'mainnet');
  assert.equal(isWalletWritable({address: walletA, observed: result.observed}), false);
});

test('wallet.mjs preserves read-only connection on Mainnet while blocking transaction signing and session writes', async () => {
  let currentPassphrase = Networks.PUBLIC;
  let signedCount = 0;

  const deps = {
    requestAccess: async () => ({address: walletA}),
    getAddress: async () => ({address: walletA}),
    getNetworkDetails: async () => ({networkPassphrase: currentPassphrase}),
    isConnected: async () => ({isConnected: true}),
    isAllowed: async () => ({isAllowed: true}),
    signTransaction: async xdr => {
      signedCount++;
      return {signedTxXdr: xdr, signerAddress: walletA};
    },
  };

  // Connecting on Mainnet preserves a safe read-only session instead of crashing onboarding
  const connected = await connectWithNetwork(deps);
  assert.equal(connected.address, walletA);
  assert.equal(connected.observed.status, 'unsupported');
  assert.equal(connected.observed.label, 'Stellar Mainnet (Public)');
  assert.equal(connected.observed.readOnly, true);

  // Returning session check exposes actual observed network instead of faking Testnet
  const existing = await getExistingWalletState(deps);
  assert.equal(existing.address, walletA);
  assert.equal(existing.observed.label, 'Stellar Mainnet (Public)');

  // Writes and backend session signing are blocked on Mainnet
  await assert.rejects(
    () => checkWallet(walletA, deps),
    err => err.code === 'UNSUPPORTED_WALLET_NETWORK' && /Stellar Mainnet \(Public\)/.test(err.message),
  );
  await assert.rejects(
    () => signer(walletA, deps)('AAAA', Networks.TESTNET),
    err => err.code === 'UNSUPPORTED_WALLET_NETWORK',
  );
  assert.equal(signedCount, 0);

  await assert.rejects(
    () => ensureActivitySession(walletA, {
      checkWallet: wallet => checkWallet(wallet, deps),
      request: async () => assert.fail('Unsupported network must block session requests'),
      signIn: async () => assert.fail('Unsupported network must block signature requests'),
    }),
    err => err.code === 'UNSUPPORTED_WALLET_NETWORK',
  );

  // Requesting a switch while still on Mainnet stays pending
  const switchAttempt = await requestFreighterTestnetSwitch(deps);
  assert.equal(switchAttempt.switchRequest.status, 'pending');
  assert.equal(switchAttempt.observed.writable, false);

  // Once Freighter switches to Testnet and is observed, writes and signing succeed
  currentPassphrase = Networks.TESTNET;
  const observed = await observeWalletNetwork(deps);
  assert.equal(observed.supported, true);
  assert.equal(observed.writable, true);

  const signedXdr = await signer(walletA, deps)('TEST_XDR', Networks.TESTNET);
  assert.equal(signedXdr, 'TEST_XDR');
  assert.equal(signedCount, 1);

  const confirmedSwitch = await requestFreighterTestnetSwitch(deps);
  assert.equal(confirmedSwitch.switchRequest.status, 'confirmed');
  assert.equal(confirmedSwitch.observed.writable, true);
});
