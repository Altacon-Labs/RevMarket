import {Networks} from '../../../shared/stellar.mjs';

export const REQUIRED_NETWORK = Object.freeze({
  id: 'testnet',
  label: 'Stellar Testnet',
  freighterLabel: 'Test Net',
  passphrase: Networks.TESTNET,
});

export const FREIGHTER_SWITCH_STEPS = Object.freeze([
  'Open the Freighter browser extension.',
  'Open Freighter settings (or the network selector) and choose Test Net (Stellar Testnet).',
  'Return here and select "Check Freighter network" — writes stay blocked until Freighter reports Stellar Testnet.',
]);

function networkError(code, message, extra = {}) {
  const error = new Error(message);
  error.code = code;
  Object.assign(error, extra);
  return error;
}

function errorMessageOf(err, fallback) {
  if (!err) return fallback;
  if (typeof err === 'string') return err.trim() || fallback;
  if (typeof err.message === 'string' && err.message.trim()) return err.message.trim();
  return fallback;
}

export function classifyNetworkDetails(details) {
  if (details === null || details === undefined) {
    return Object.freeze({
      status: 'unobserved',
      id: 'unknown',
      label: 'Not yet observed',
      passphrase: '',
      network: '',
      networkName: '',
      supported: false,
      writable: false,
      readOnly: true,
      error: '',
    });
  }

  if (typeof details !== 'object') {
    return Object.freeze({
      status: 'unreadable',
      id: 'unknown',
      label: 'Network unreadable',
      passphrase: '',
      network: '',
      networkName: '',
      supported: false,
      writable: false,
      readOnly: true,
      error: 'Freighter returned an invalid network response.',
    });
  }

  if (details.error) {
    return Object.freeze({
      status: 'unreadable',
      id: 'unknown',
      label: 'Network unreadable',
      passphrase: '',
      network: '',
      networkName: '',
      supported: false,
      writable: false,
      readOnly: true,
      error: errorMessageOf(details.error, 'Unable to read active network from Freighter.'),
    });
  }

  const passphrase = typeof details.networkPassphrase === 'string' ? details.networkPassphrase.trim() : '';
  const network = typeof details.network === 'string' ? details.network.trim() : '';
  const networkName = typeof details.networkName === 'string' ? details.networkName.trim() : '';

  if (passphrase === Networks.TESTNET) {
    return Object.freeze({
      status: 'supported',
      id: 'testnet',
      label: REQUIRED_NETWORK.label,
      passphrase: Networks.TESTNET,
      network: network || 'TESTNET',
      networkName: networkName || REQUIRED_NETWORK.freighterLabel,
      supported: true,
      writable: true,
      readOnly: false,
      error: '',
    });
  }

  if (passphrase === Networks.PUBLIC) {
    return Object.freeze({
      status: 'unsupported',
      id: 'mainnet',
      label: 'Stellar Mainnet (Public)',
      passphrase,
      network: network || 'PUBLIC',
      networkName: networkName || 'Main Net',
      supported: false,
      writable: false,
      readOnly: true,
      error: 'Freighter is on Stellar Mainnet (Public). RevMarket supports Stellar Testnet only; Mainnet writes and real funds are blocked.',
    });
  }

  if (passphrase === Networks.FUTURENET) {
    return Object.freeze({
      status: 'unsupported',
      id: 'futurenet',
      label: 'Stellar Futurenet',
      passphrase,
      network: network || 'FUTURENET',
      networkName: networkName || 'Future Net',
      supported: false,
      writable: false,
      readOnly: true,
      error: 'Freighter is on Stellar Futurenet. RevMarket requires Stellar Testnet for writes.',
    });
  }

  if (passphrase) {
    const rawLabel = networkName || network;
    const looksLikeTestnetName = /test\s*net/i.test(rawLabel);
    const label = rawLabel && !looksLikeTestnetName
      ? `Custom network (${rawLabel})`
      : 'Unsupported custom network (passphrase mismatch)';
    return Object.freeze({
      status: 'unsupported',
      id: 'custom',
      label,
      passphrase,
      network,
      networkName,
      supported: false,
      writable: false,
      readOnly: true,
      error: `Freighter is on ${label}. Switch Freighter to Stellar Testnet (${Networks.TESTNET}) to enable writes.`,
    });
  }

  return Object.freeze({
    status: 'unreadable',
    id: 'unknown',
    label: 'Unknown network',
    passphrase: '',
    network,
    networkName,
    supported: false,
    writable: false,
    readOnly: true,
    error: 'Freighter did not report a network passphrase. Open Freighter and select Test Net (Stellar Testnet).',
  });
}

export function isWalletWritable({address, observed}) {
  return Boolean(
    address &&
    observed &&
    observed.status === 'supported' &&
    observed.passphrase === Networks.TESTNET &&
    observed.writable === true
  );
}

export function assertWritableWallet({expectedAddress, account, network}) {
  if (!expectedAddress) {
    throw networkError('WALLET_NOT_CONNECTED', 'Connect Freighter first.');
  }
  if (!account || account.error || !account.address || account.address !== expectedAddress) {
    throw networkError('WALLET_ACCOUNT_CHANGED', 'Wallet account changed. Reconnect before continuing.');
  }

  const observed = classifyNetworkDetails(network);
  if (observed.status === 'supported') {
    return {address: account.address, observed};
  }

  if (observed.status === 'unobserved') {
    throw networkError(
      'WALLET_NETWORK_UNOBSERVED',
      'Writes blocked: Freighter network has not been observed yet. Check Freighter and confirm Stellar Testnet is active; read-only browsing remains available.',
      {observedNetwork: observed, requestedNetwork: REQUIRED_NETWORK},
    );
  }

  if (observed.status === 'unreadable') {
    throw networkError(
      'WALLET_NETWORK_UNREADABLE',
      `Writes blocked: unable to observe Stellar Testnet from Freighter (${observed.error}). Read-only browsing remains available.`,
      {observedNetwork: observed, requestedNetwork: REQUIRED_NETWORK},
    );
  }

  throw networkError(
    'UNSUPPORTED_WALLET_NETWORK',
    `Writes blocked: Freighter is on ${observed.label}, not ${REQUIRED_NETWORK.label}. Switch Freighter to ${REQUIRED_NETWORK.freighterLabel} (${REQUIRED_NETWORK.label}) to sign transactions; read-only browsing remains available.`,
    {observedNetwork: observed, requestedNetwork: REQUIRED_NETWORK},
  );
}

export function createIdleSwitchRequest() {
  return Object.freeze({
    status: 'none',
    requestedNetwork: null,
    requestedPassphrase: null,
    message: '',
    error: '',
  });
}

export function reconcileSwitchRequestWithObservation(switchRequest, observed) {
  const current = switchRequest || createIdleSwitchRequest();
  const normalized = observed || classifyNetworkDetails(null);

  if (normalized.supported) {
    if (current.status === 'pending' || current.status === 'failed') {
      return Object.freeze({
        status: 'confirmed',
        requestedNetwork: REQUIRED_NETWORK.label,
        requestedPassphrase: REQUIRED_NETWORK.passphrase,
        message: `Observed ${REQUIRED_NETWORK.label} from Freighter. Testnet writes are enabled.`,
        error: '',
      });
    }
    return current;
  }

  if (current.status === 'pending') {
    return Object.freeze({
      status: 'pending',
      requestedNetwork: REQUIRED_NETWORK.label,
      requestedPassphrase: REQUIRED_NETWORK.passphrase,
      message: `Requested ${REQUIRED_NETWORK.label}, but Freighter currently reports ${normalized.label}. Writes remain blocked in read-only mode until ${REQUIRED_NETWORK.label} is observed from Freighter.`,
      error: '',
    });
  }

  return current;
}

export async function executeNetworkSwitchRequest({observeNetwork, requestSwitch} = {}) {
  const safeObserve = async () => {
    if (typeof observeNetwork !== 'function') {
      return classifyNetworkDetails(null);
    }
    try {
      const raw = await observeNetwork();
      if (raw && typeof raw === 'object' && 'writable' in raw && 'status' in raw) {
        return raw;
      }
      return classifyNetworkDetails(raw);
    } catch (err) {
      return classifyNetworkDetails({error: errorMessageOf(err, 'Unable to read network from Freighter.')});
    }
  };

  if (typeof requestSwitch === 'function') {
    try {
      await requestSwitch(REQUIRED_NETWORK.passphrase);
    } catch (err) {
      const observedAfterFailure = await safeObserve();
      const errMsg = errorMessageOf(err, 'Network switch request was declined or unavailable.');
      return {
        observed: observedAfterFailure,
        switchRequest: Object.freeze({
          status: 'failed',
          requestedNetwork: REQUIRED_NETWORK.label,
          requestedPassphrase: REQUIRED_NETWORK.passphrase,
          message: `Requested switch to ${REQUIRED_NETWORK.label} failed: ${errMsg} Observed network remains ${observedAfterFailure.label}.`,
          error: errMsg,
        }),
      };
    }
  }

  const observed = await safeObserve();
  if (observed.supported) {
    return {
      observed,
      switchRequest: Object.freeze({
        status: 'confirmed',
        requestedNetwork: REQUIRED_NETWORK.label,
        requestedPassphrase: REQUIRED_NETWORK.passphrase,
        message: `Observed ${REQUIRED_NETWORK.label} from Freighter. Testnet writes are enabled.`,
        error: '',
      }),
    };
  }

  return {
    observed,
    switchRequest: Object.freeze({
      status: 'pending',
      requestedNetwork: REQUIRED_NETWORK.label,
      requestedPassphrase: REQUIRED_NETWORK.passphrase,
      message: `Requested ${REQUIRED_NETWORK.label}, but Freighter still reports ${observed.label}. Switch to ${REQUIRED_NETWORK.freighterLabel} inside Freighter and re-check — writes stay blocked in read-only mode until ${REQUIRED_NETWORK.label} is observed.`,
      error: '',
    }),
  };
}

export function buildNetworkGuidance({address, observed, switchRequest} = {}) {
  const normalizedObserved = observed || classifyNetworkDetails(null);
  const currentSwitch = switchRequest || createIdleSwitchRequest();
  const connected = Boolean(address);
  const writesAllowed = isWalletWritable({address, observed: normalizedObserved});
  const readOnlySafe = !writesAllowed;
  const isMismatch = connected && !writesAllowed;

  const observedLabel = connected
    ? normalizedObserved.label
    : (normalizedObserved.status !== 'unobserved' ? normalizedObserved.label : 'Wallet not connected');

  let requestedLabel;
  if (currentSwitch.status === 'pending') {
    requestedLabel = `${REQUIRED_NETWORK.label} (requested — awaiting Freighter observation)`;
  } else if (currentSwitch.status === 'failed') {
    requestedLabel = `${REQUIRED_NETWORK.label} (switch request failed — not active)`;
  } else if (currentSwitch.status === 'confirmed' && writesAllowed) {
    requestedLabel = `${REQUIRED_NETWORK.label} (observed from Freighter)`;
  } else if (writesAllowed) {
    requestedLabel = `${REQUIRED_NETWORK.label} (active & observed)`;
  } else {
    requestedLabel = `${REQUIRED_NETWORK.label} (required for writes)`;
  }

  let headline;
  let summary;
  let writeBlockedReason = '';

  if (!connected) {
    headline = 'Stellar Testnet required for Freighter writes';
    summary = 'Market browsing and contract reads work in safe read-only mode without a wallet. Before signing transactions or backend sessions, switch Freighter to Test Net (Stellar Testnet) — RevMarket never uses Mainnet or real funds.';
    writeBlockedReason = 'Connect Freighter on Stellar Testnet to authorize writes. Read-only browsing remains available.';
  } else if (writesAllowed) {
    headline = 'Observed wallet network: Stellar Testnet';
    summary = 'Freighter confirmed Stellar Testnet. Testnet transactions and signed off-chain sessions are enabled.';
  } else if (currentSwitch.status === 'pending') {
    headline = 'Testnet switch requested — awaiting Freighter observation';
    summary = currentSwitch.message;
    writeBlockedReason = `Writes blocked: requested ${REQUIRED_NETWORK.label}, but Freighter currently reports ${observedLabel}. Read-only browsing remains available.`;
  } else if (currentSwitch.status === 'failed') {
    headline = 'Testnet switch failed — read-only mode active';
    summary = currentSwitch.message;
    writeBlockedReason = `Writes blocked: Freighter reports ${observedLabel} and the Testnet switch request did not complete. Read-only browsing remains available.`;
  } else {
    headline = 'Unsupported wallet network — read-only mode active';
    summary = `${normalizedObserved.error || `Freighter reports ${observedLabel}.`} Market browsing and contract reads remain safely available in read-only mode, while all writes are blocked until Freighter reports ${REQUIRED_NETWORK.label}.`;
    writeBlockedReason = `Writes blocked: Freighter is on ${observedLabel}, not ${REQUIRED_NETWORK.label}. Switch Freighter to ${REQUIRED_NETWORK.freighterLabel} to enable writes; read-only browsing remains available.`;
  }

  return Object.freeze({
    requiredNetwork: REQUIRED_NETWORK.label,
    requiredPassphrase: REQUIRED_NETWORK.passphrase,
    freighterNetworkName: REQUIRED_NETWORK.freighterLabel,
    connected,
    observedStatus: normalizedObserved.status,
    observedLabel,
    observedPassphrase: normalizedObserved.passphrase,
    observedError: normalizedObserved.error,
    requestedLabel,
    switchStatus: currentSwitch.status,
    switchMessage: currentSwitch.message,
    switchError: currentSwitch.error,
    writesAllowed,
    readOnlySafe,
    isMismatch,
    headline,
    summary,
    writeBlockedReason,
    steps: FREIGHTER_SWITCH_STEPS,
  });
}
