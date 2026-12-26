import freighterPkg from '@stellar/freighter-api';
import {
  assertWritableWallet,
  classifyNetworkDetails,
  executeNetworkSwitchRequest,
} from './wallet-network.mjs';

const freighter = freighterPkg?.default || freighterPkg;
const {
  WatchWalletChanges,
  getAddress,
  getNetworkDetails,
  isAllowed,
  isConnected,
  requestAccess,
  signTransaction,
} = freighter;

import {hasWalletOptIn, setWalletOptIn} from './wallet-preferences.mjs';
export {hasWalletOptIn, setWalletOptIn} from './wallet-preferences.mjs';

function e2eWallet() {
  return import.meta.env?.VITE_E2E_TEST_MODE === 'true' && typeof window !== 'undefined'
    ? window.__REVMARKET_E2E__?.wallet || null
    : null;
}

function resolveWalletApi(deps = {}) {
  const fixture = deps.fixture ?? e2eWallet();
  if (fixture) {
    return {
      isFixture: true,
      requestAccess: () => fixture.requestAccess(),
      getAddress: () => fixture.getAddress(),
      getNetworkDetails: () => fixture.getNetworkDetails(),
      signTransaction: (xdr, opts) => fixture.signTransaction(xdr, opts),
      isConnected: () => fixture.isConnected(),
      isAllowed: () => fixture.isAllowed(),
      requestNetworkSwitch: typeof fixture.requestNetworkSwitch === 'function'
        ? passphrase => fixture.requestNetworkSwitch(passphrase)
        : undefined,
    };
  }
  return {
    isFixture: false,
    requestAccess: deps.requestAccess || requestAccess,
    getAddress: deps.getAddress || getAddress,
    getNetworkDetails: deps.getNetworkDetails || getNetworkDetails,
    signTransaction: deps.signTransaction || signTransaction,
    isConnected: deps.isConnected || isConnected,
    isAllowed: deps.isAllowed || isAllowed,
    requestNetworkSwitch: deps.requestNetworkSwitch,
  };
}

export async function observeWalletNetwork(deps = {}) {
  const api = resolveWalletApi(deps);
  try {
    const details = await api.getNetworkDetails();
    return classifyNetworkDetails(details);
  } catch (error) {
    return classifyNetworkDetails({
      error: error?.message || 'Unable to observe active network from Freighter.',
    });
  }
}

function isAccessDenied(error) {
  const detail = String(error?.message || error || '').toLowerCase();
  return detail.includes('declin') || detail.includes('deni') || detail.includes('reject') || detail.includes('cancel');
}

export async function connectWithNetwork(deps = {}) {
  const api = resolveWalletApi(deps);
  const result = await api.requestAccess();
  if (result?.error) {
    const detail = String(result.error?.message || result.error || 'extension unavailable');
    if (isAccessDenied(result.error)) {
      const err = new Error('Freighter connection was declined or the extension is unavailable: wallet access was denied. You can keep browsing in read-only mode. Check Freighter permissions, then select Connect Freighter to retry.');
      err.code = 'WALLET_ACCESS_DENIED';
      throw err;
    }
    throw new Error(`Freighter connection was declined or the extension is unavailable: ${detail}`);
  }
  if (!result?.address) {
    throw new Error('Freighter connection was declined or the extension is unavailable: Freighter did not return an account address. Check the extension and retry Connect Freighter.');
  }
  const observed = await observeWalletNetwork(deps);
  return {address: result.address, observed};
}

export async function connect(deps = {}) {
  const {address} = await connectWithNetwork(deps);
  return address;
}

export async function getExistingWalletState(deps = {}) {
  try {
    const api = resolveWalletApi(deps);
    if (api.isFixture) {
      const installed = await api.isConnected();
      if (!installed) return {address: null, observed: classifyNetworkDetails(null)};
      const allowed = await api.isAllowed();
      if (!allowed) return {address: null, observed: classifyNetworkDetails(null)};
      const account = await api.getAddress();
      const address = account?.address || null;
      const observed = address ? await observeWalletNetwork(deps) : classifyNetworkDetails(null);
      return {address, observed};
    }

    const installed = await api.isConnected();
    if (!installed || installed.error || !installed.isConnected) {
      return {address: null, observed: classifyNetworkDetails(null)};
    }
    const allowed = await api.isAllowed();
    if (!allowed || allowed.error || !allowed.isAllowed) {
      return {address: null, observed: classifyNetworkDetails(null)};
    }
    const account = await api.getAddress();
    if (!account || account.error || !account.address) {
      return {address: null, observed: classifyNetworkDetails(null)};
    }
    const observed = await observeWalletNetwork(deps);
    return {address: account.address, observed};
  } catch {
    return {address: null, observed: classifyNetworkDetails(null)};
  }
}

export async function getExistingAddress(deps = {}) {
  const {address} = await getExistingWalletState(deps);
  return address;
}

export async function requestFreighterTestnetSwitch(deps = {}) {
  const api = resolveWalletApi(deps);
  return await executeNetworkSwitchRequest({
    observeNetwork: () => observeWalletNetwork(deps),
    requestSwitch: api.requestNetworkSwitch,
  });
}

export function watchWallet(onChange, {intervalMs = 3000, fixture} = {}) {
  if (typeof onChange !== 'function') return () => {};
  const activeFixture = fixture ?? e2eWallet();
  if (activeFixture) {
    let stopped = false;
    let lastAddress = null;
    let lastPassphrase = null;
    let lastError = null;
    const poll = async () => {
      if (stopped) return;
      try {
        const connected = await activeFixture.isConnected();
        const allowed = connected ? await activeFixture.isAllowed() : false;
        const account = connected && allowed ? await activeFixture.getAddress() : {address: ''};
        const address = account?.address || '';
        const observed = address ? await observeWalletNetwork({fixture: activeFixture}) : classifyNetworkDetails(null);
        if (!stopped && (address !== lastAddress || observed.passphrase !== lastPassphrase || observed.error !== lastError)) {
          lastAddress = address;
          lastPassphrase = observed.passphrase;
          lastError = observed.error;
          onChange({address, observed});
        }
      } catch {
        // Keep watching across transient fixture errors
      }
    };
    const timer = setInterval(poll, intervalMs);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }

  if (typeof window === 'undefined') return () => {};
  const watcher = new WatchWalletChanges(intervalMs);
  watcher.watch(params => {
    const observed = classifyNetworkDetails(params?.error
      ? {error: params.error}
      : {network: params?.network, networkPassphrase: params?.networkPassphrase});
    onChange({
      address: params?.address || '',
      observed,
    });
  });
  return () => watcher.stop();
}

export function signer(address, deps = {}) {
  const api = resolveWalletApi(deps);
  return async (xdr, networkPassphrase) => {
    await checkWallet(address, deps);
    const result = await api.signTransaction(xdr, {networkPassphrase, address});
    if (result.error || !result.signedTxXdr) throw new Error('Transaction signature declined');
    if (result.signerAddress && result.signerAddress !== address) throw new Error('Wallet signer changed');
    return result.signedTxXdr;
  };
}

export async function checkWallet(address, deps = {}) {
  const api = resolveWalletApi(deps);
  const account = await api.getAddress();
  const network = await api.getNetworkDetails();
  return assertWritableWallet({expectedAddress: address, account, network});
}
