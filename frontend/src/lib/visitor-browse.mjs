// Pure helpers for unauthenticated visitor browsing, explicit market data
// state classification (live vs empty vs demo vs unavailable), and write gating.

export const MARKET_DATA_STATES = Object.freeze({
  LIVE: 'live',
  EMPTY: 'empty',
  DEMO: 'demo',
  UNAVAILABLE: 'unavailable',
});

function errorMessageOf(err, fallback) {
  if (!err) return fallback;
  if (typeof err === 'string') return err.trim() || fallback;
  if (typeof err.message === 'string' && err.message.trim()) return err.message.trim();
  return fallback;
}

function writeAccessError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

/**
 * Public market browsing and project information never require an account
 * or a backend profile session.
 */
export function canBrowsePublicly({authenticated = false, hasBackendSession = false, address = ''} = {}) {
  return Object.freeze({
    allowed: true,
    requiresAccount: false,
    requiresBackendSession: false,
    authenticated: Boolean(authenticated),
    hasBackendSession: Boolean(hasBackendSession),
    mode: address ? 'wallet-connected' : 'visitor-read-only',
  });
}

/**
 * Explicitly classify the public market feed state so demo or unavailable
 * data is never presented as live on-chain data.
 */
export function classifyMarketDataState({client, source, count = null, error = null} = {}) {
  if (!client || !source) {
    return Object.freeze({
      state: MARKET_DATA_STATES.DEMO,
      isLive: false,
      isDemo: true,
      isUnavailable: false,
      isEmpty: false,
      label: 'Sample preview data',
      banner: 'Showing sample preview markets in read-only mode. Live Stellar Testnet contract data is not configured; on-chain actions are disabled.',
      error: '',
    });
  }

  if (error) {
    const detail = errorMessageOf(error, 'Unable to load live markets from Stellar Testnet.');
    return Object.freeze({
      state: MARKET_DATA_STATES.UNAVAILABLE,
      isLive: false,
      isDemo: false,
      isUnavailable: true,
      isEmpty: false,
      label: 'Live market data unavailable',
      banner: `Live market data is currently unavailable (${detail}). On-chain actions are disabled until live Stellar Testnet data can be loaded.`,
      error: detail,
    });
  }

  if (count === 0) {
    return Object.freeze({
      state: MARKET_DATA_STATES.EMPTY,
      isLive: true,
      isDemo: false,
      isUnavailable: false,
      isEmpty: true,
      label: 'No live markets yet',
      banner: 'Connected to Stellar Testnet. No public markets have been created on this contract yet.',
      error: '',
    });
  }

  return Object.freeze({
    state: MARKET_DATA_STATES.LIVE,
    isLive: true,
    isDemo: false,
    isUnavailable: false,
    isEmpty: false,
    label: 'Live Stellar Testnet data',
    banner: '',
    error: '',
  });
}

/**
 * Evaluate whether on-chain write actions (predict, claim, request resolution,
 * create market) are permitted based on both live-data state and wallet state.
 */
export function evaluateWriteAccess({
  address = '',
  walletWritable = false,
  marketDataState = null,
  networkGuidance = null,
} = {}) {
  const dataState = marketDataState?.state || MARKET_DATA_STATES.DEMO;

  if (dataState === MARKET_DATA_STATES.DEMO) {
    return Object.freeze({
      allowed: false,
      readOnly: true,
      requiresWallet: !address,
      requiresLiveData: true,
      code: 'DEMO_DATA_READ_ONLY',
      reason: 'On-chain writes are disabled while viewing sample preview data.',
    });
  }

  if (dataState === MARKET_DATA_STATES.UNAVAILABLE) {
    return Object.freeze({
      allowed: false,
      readOnly: true,
      requiresWallet: !address,
      requiresLiveData: true,
      code: 'LIVE_DATA_UNAVAILABLE',
      reason: 'On-chain writes are disabled while live market data is unavailable.',
    });
  }

  if (!address) {
    return Object.freeze({
      allowed: false,
      readOnly: true,
      requiresWallet: true,
      requiresLiveData: false,
      code: 'WALLET_NOT_CONNECTED',
      reason: 'Connect a Stellar Testnet Freighter wallet to place predictions, claim payouts, or create markets. Public browsing remains available without an account.',
    });
  }

  if (!walletWritable) {
    return Object.freeze({
      allowed: false,
      readOnly: true,
      requiresWallet: false,
      requiresLiveData: false,
      code: 'WALLET_NETWORK_UNSUPPORTED',
      reason: networkGuidance?.writeBlockedReason || 'Switch Freighter to Stellar Testnet to enable writes. Public browsing remains available.',
    });
  }

  return Object.freeze({
    allowed: true,
    readOnly: false,
    requiresWallet: false,
    requiresLiveData: false,
    code: 'WRITES_ENABLED',
    reason: '',
  });
}

export function assertWriteAccess(params = {}) {
  const access = evaluateWriteAccess(params);
  if (!access.allowed) {
    throw writeAccessError(access.code, access.reason);
  }
  return access;
}
