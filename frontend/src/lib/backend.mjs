import {Asset, Networks, StrKey} from '@stellar/stellar-sdk';

export const TESTNET_PASSPHRASE = Networks.TESTNET;
export const NATIVE_XLM_SAC = Asset.native().contractId(Networks.TESTNET);
export const MAINNET_NATIVE_XLM_SAC = Asset.native().contractId(Networks.PUBLIC);
export const COLLATERAL_DECIMALS = 7;
export const DEFAULT_API_TIMEOUT_MS = 5000;
export const AI_ASSIST_TIMEOUT_MS = 35_000;

function deterministicTestIssuer(fillByte) {
  return StrKey.encodeEd25519PublicKey(new Uint8Array(32).fill(fillByte));
}

export const SYNTHETIC_REVTEST_ISSUERS = Object.freeze([
  deterministicTestIssuer(0x11),
  deterministicTestIssuer(0x55),
]);

export function formatShortAddress(address, prefix = 8, suffix = 6) {
  if (typeof address !== 'string') return '';
  const trimmed = address.trim();
  if (trimmed.length <= prefix + suffix + 1) return trimmed;
  return `${trimmed.slice(0, prefix)}…${trimmed.slice(-suffix)}`;
}

function collateralError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

export function parseSep11Asset(sep11) {
  if (typeof sep11 !== 'string' || !sep11.trim()) {
    throw collateralError('INVALID_SEP11', 'Invalid SEP-11 asset identity; expected "native" or "CODE:ISSUER".');
  }
  const normalized = sep11.trim();
  if (normalized === 'native') {
    const asset = Asset.native();
    return {
      sep11: 'native',
      code: 'XLM',
      issuer: null,
      isNative: true,
      assetType: asset.getAssetType(),
      asset,
    };
  }
  const parts = normalized.split(':');
  if (parts.length !== 2) {
    throw collateralError('INVALID_SEP11', 'Invalid SEP-11 asset identity; expected "native" or "CODE:ISSUER".');
  }
  const [code, issuer] = parts;
  if (!/^[A-Za-z0-9]{1,12}$/.test(code)) {
    throw collateralError('INVALID_SEP11_CODE', 'Invalid SEP-11 asset code; expected 1-12 alphanumeric ASCII characters.');
  }
  if (!StrKey.isValidEd25519PublicKey(issuer)) {
    throw collateralError('INVALID_SEP11_ISSUER', 'Invalid SEP-11 asset issuer; expected a valid Stellar G-address.');
  }
  const asset = new Asset(code, issuer);
  return {
    sep11: `${code}:${issuer}`,
    code,
    issuer,
    isNative: false,
    assetType: asset.getAssetType(),
    asset,
  };
}

export function deriveCollateralContractId(sep11, networkPassphrase = Networks.TESTNET) {
  if (networkPassphrase !== Networks.TESTNET) {
    throw collateralError('WRONG_NETWORK', 'Stellar Testnet network passphrase is required for collateral SAC derivation.');
  }
  const {asset} = parseSep11Asset(sep11);
  const contractId = asset.contractId(Networks.TESTNET);
  if (!StrKey.isValidContract(contractId)) {
    throw collateralError('INVALID_CONTRACT_ID', 'Derived Stellar Asset Contract address is invalid.');
  }
  return contractId;
}

export function verifyCollateralAsset(entry, {networkPassphrase = Networks.TESTNET} = {}) {
  if (networkPassphrase !== Networks.TESTNET) {
    throw collateralError('WRONG_NETWORK', 'Stellar Testnet network passphrase is required for collateral verification.');
  }
  if (!entry || (typeof entry !== 'string' && typeof entry !== 'object') || Array.isArray(entry)) {
    throw collateralError('INVALID_COLLATERAL_ENTRY', 'Collateral entry must be a SEP-11 asset string or configuration object.');
  }
  const isObject = typeof entry === 'object';
  if (isObject) {
    if (entry.network !== undefined && String(entry.network).toLowerCase() !== 'testnet') {
      throw collateralError('WRONG_NETWORK', 'Collateral asset must target Stellar Testnet; Mainnet assets are excluded.');
    }
    if (entry.networkPassphrase !== undefined && entry.networkPassphrase !== Networks.TESTNET) {
      throw collateralError('WRONG_NETWORK', 'Collateral asset must use the Stellar Testnet network passphrase.');
    }
    const decimals = entry.decimals === undefined ? COLLATERAL_DECIMALS : entry.decimals;
    if (decimals !== COLLATERAL_DECIMALS) {
      throw collateralError('INVALID_DECIMALS', 'Collateral asset must use 7-decimal Stellar precision.');
    }
  }

  let sep11Input;
  if (typeof entry === 'string') {
    sep11Input = entry;
  } else if (typeof entry.sep11 === 'string') {
    sep11Input = entry.sep11;
  } else if (entry.code === 'XLM' && (entry.issuer === null || entry.issuer === undefined)) {
    sep11Input = 'native';
  } else if (typeof entry.code === 'string' && typeof entry.issuer === 'string') {
    sep11Input = `${entry.code}:${entry.issuer}`;
  } else {
    throw collateralError('INVALID_SEP11', 'Collateral entry must specify a valid SEP-11 asset identity.');
  }

  const parsed = parseSep11Asset(sep11Input);
  if (isObject) {
    if (entry.code !== undefined && entry.code !== parsed.code) {
      throw collateralError('INVALID_SEP11', 'Collateral entry code does not match its SEP-11 identity.');
    }
    if (entry.issuer !== undefined && entry.issuer !== null && entry.issuer !== parsed.issuer) {
      throw collateralError('INVALID_SEP11', 'Collateral entry issuer does not match its SEP-11 identity.');
    }
  }

  const derivedContractId = parsed.asset.contractId(Networks.TESTNET);
  const mainnetContractId = parsed.asset.contractId(Networks.PUBLIC);

  if (isObject && entry.contractId !== undefined) {
    if (entry.contractId === mainnetContractId) {
      throw collateralError('WRONG_NETWORK', 'Mainnet Stellar Asset Contract address rejected; Stellar Testnet SAC required.');
    }
    if (!StrKey.isValidContract(entry.contractId) || entry.contractId !== derivedContractId) {
      throw collateralError('CONTRACT_MISMATCH', 'Collateral contract address does not match derived Testnet Stellar Asset Contract.');
    }
  }

  const isFixture = Boolean(
    (isObject && entry.fixture) ||
    (parsed.code === 'REVTEST' && SYNTHETIC_REVTEST_ISSUERS.includes(parsed.issuer))
  );
  const issuerShort = parsed.issuer ? formatShortAddress(parsed.issuer) : null;
  const contractShort = formatShortAddress(derivedContractId);
  const networkLabel = isFixture ? 'Testnet fixture' : 'Testnet';
  const displayLabel = parsed.isNative ? 'XLM' : `${parsed.code} (${issuerShort})`;
  const fullDisplayLabel = parsed.isNative ? 'XLM' : `${parsed.code} · ${parsed.issuer}`;
  const optionLabel = parsed.isNative
    ? 'XLM — Native (Testnet)'
    : `${parsed.code} — Issuer ${issuerShort} (${networkLabel})`;

  return Object.freeze({
    sep11: parsed.sep11,
    code: parsed.code,
    issuer: parsed.issuer,
    issuerShort,
    contractId: derivedContractId,
    contractShort,
    decimals: COLLATERAL_DECIMALS,
    isNative: parsed.isNative,
    fixture: isFixture,
    network: 'testnet',
    networkPassphrase: Networks.TESTNET,
    networkLabel,
    displayLabel,
    fullDisplayLabel,
    optionLabel,
  });
}

export const SEEDED_COLLATERAL_FIXTURES = Object.freeze([
  verifyCollateralAsset({sep11: 'native', decimals: COLLATERAL_DECIMALS, fixture: false}),
  verifyCollateralAsset({sep11: `REVTEST:${SYNTHETIC_REVTEST_ISSUERS[0]}`, decimals: COLLATERAL_DECIMALS, fixture: true}),
  verifyCollateralAsset({sep11: `REVTEST:${SYNTHETIC_REVTEST_ISSUERS[1]}`, decimals: COLLATERAL_DECIMALS, fixture: true}),
]);

export const DUPLICATE_CODE_FIXTURES = SEEDED_COLLATERAL_FIXTURES;

export const WRONG_NETWORK_FIXTURES = Object.freeze({
  mainnetNative: Object.freeze({
    sep11: 'native',
    code: 'XLM',
    issuer: null,
    decimals: COLLATERAL_DECIMALS,
    network: 'mainnet',
    networkPassphrase: Networks.PUBLIC,
    contractId: MAINNET_NATIVE_XLM_SAC,
  }),
  mainnetRevtestA: Object.freeze({
    sep11: `REVTEST:${SYNTHETIC_REVTEST_ISSUERS[0]}`,
    code: 'REVTEST',
    issuer: SYNTHETIC_REVTEST_ISSUERS[0],
    decimals: COLLATERAL_DECIMALS,
    network: 'mainnet',
    networkPassphrase: Networks.PUBLIC,
    contractId: new Asset('REVTEST', SYNTHETIC_REVTEST_ISSUERS[0]).contractId(Networks.PUBLIC),
  }),
  mainnetRevtestB: Object.freeze({
    sep11: `REVTEST:${SYNTHETIC_REVTEST_ISSUERS[1]}`,
    code: 'REVTEST',
    issuer: SYNTHETIC_REVTEST_ISSUERS[1],
    decimals: COLLATERAL_DECIMALS,
    network: 'mainnet',
    networkPassphrase: Networks.PUBLIC,
    contractId: new Asset('REVTEST', SYNTHETIC_REVTEST_ISSUERS[1]).contractId(Networks.PUBLIC),
  }),
});

export const LEGACY_NATIVE_FIXTURE = Object.freeze({
  id: 1,
  revisionId: 1,
  revisionNumber: 1,
  question: 'Will Soroban Testnet average ledger close time stay under 6 seconds this week?',
  category: 'Crypto',
  tradingClose: 1893456000,
  collateral: 'native',
  status: 'submitted',
});

export function parseConfiguredAllowlist(rawAllowlist) {
  if (Array.isArray(rawAllowlist)) return rawAllowlist;
  if (typeof rawAllowlist !== 'string' || !rawAllowlist.trim()) return [];
  const trimmed = rawAllowlist.trim();
  if (trimmed.startsWith('[')) {
    const parsed = JSON.parse(trimmed);
    if (!Array.isArray(parsed)) {
      throw collateralError('INVALID_COLLATERAL_ALLOWLIST', 'Collateral allowlist JSON must be an array.');
    }
    return parsed;
  }
  return trimmed
    .split(',')
    .map(item => item.trim())
    .filter(Boolean);
}

export function getCollateralCatalog({
  fixtureMode = false,
  allowlist,
  networkPassphrase = Networks.TESTNET,
} = {}) {
  if (networkPassphrase !== Networks.TESTNET) {
    throw collateralError('WRONG_NETWORK', 'Collateral catalog supports Stellar Testnet only.');
  }
  const base = fixtureMode
    ? [...SEEDED_COLLATERAL_FIXTURES]
    : [SEEDED_COLLATERAL_FIXTURES[0]];
  const rawAllowlist = allowlist !== undefined
    ? allowlist
    : (typeof import.meta !== 'undefined' && import.meta.env?.VITE_COLLATERAL_ALLOWLIST) || [];
  const configuredEntries = parseConfiguredAllowlist(rawAllowlist);

  for (const rawEntry of configuredEntries) {
    const verified = verifyCollateralAsset(rawEntry, {networkPassphrase});
    if (!fixtureMode && verified.fixture) {
      continue;
    }
    if (!base.some(existing => existing.contractId === verified.contractId)) {
      base.push(verified);
    }
  }
  return Object.freeze(base);
}

export function resolveCollateralIdentity(
  collateralValue,
  {
    fixtureMode = false,
    allowlist,
    catalog,
    knownAssets = [],
  } = {},
) {
  const activeCatalog = catalog || getCollateralCatalog({fixtureMode, allowlist});
  const raw = typeof collateralValue === 'string' ? collateralValue.trim() : '';

  if (raw === 'native' || raw === 'XLM') {
    const nativeEntry = SEEDED_COLLATERAL_FIXTURES[0];
    return Object.freeze({
      ...nativeEntry,
      status: 'legacy',
      available: true,
      legacy: true,
      storedCollateral: raw,
      pinnedContractId: NATIVE_XLM_SAC,
      networkLabel: 'Testnet · Legacy "native"',
      displayLabel: 'XLM',
      summaryLabel: `XLM (Legacy "${raw}" draft value)`,
      optionLabel: `XLM — Legacy "${raw}" draft value (Testnet SAC ${nativeEntry.contractShort})`,
      note: `Existing legacy draft value "${raw}" stays readable and maps to Testnet native XLM (${NATIVE_XLM_SAC}).`,
    });
  }

  const activeMatch = activeCatalog.find(entry => entry.contractId === raw || entry.sep11 === raw);
  if (activeMatch) {
    return Object.freeze({
      ...activeMatch,
      status: 'verified',
      available: true,
      legacy: false,
      storedCollateral: raw,
      pinnedContractId: activeMatch.contractId,
      summaryLabel: activeMatch.isNative ? 'XLM' : `${activeMatch.code} · ${activeMatch.issuer}`,
      note: activeMatch.fixture
        ? 'Synthetic 7-decimal Testnet fixture asset.'
        : 'Verified Stellar Testnet collateral asset.',
    });
  }

  const mainnetCandidates = [...Object.values(WRONG_NETWORK_FIXTURES)];
  for (const candidate of knownAssets) {
    try {
      const parsed = parseSep11Asset(typeof candidate === 'string' ? candidate : candidate?.sep11);
      mainnetCandidates.push({
        sep11: parsed.sep11,
        code: parsed.code,
        issuer: parsed.issuer,
        contractId: parsed.asset.contractId(Networks.PUBLIC),
      });
    } catch {}
  }
  const mainnetMatch = mainnetCandidates.find(item => item.contractId === raw);
  if (mainnetMatch) {
    const issuerShort = mainnetMatch.issuer ? formatShortAddress(mainnetMatch.issuer) : null;
    const contractShort = formatShortAddress(raw);
    return Object.freeze({
      status: 'wrong_network',
      available: false,
      legacy: false,
      sep11: mainnetMatch.sep11,
      code: mainnetMatch.code,
      issuer: mainnetMatch.issuer,
      issuerShort,
      contractId: raw,
      contractShort,
      pinnedContractId: null,
      storedCollateral: raw,
      decimals: COLLATERAL_DECIMALS,
      isNative: mainnetMatch.code === 'XLM' && !mainnetMatch.issuer,
      fixture: false,
      network: 'mainnet',
      networkLabel: 'Unavailable · Wrong network (Mainnet)',
      displayLabel: `Unavailable (${mainnetMatch.code}${issuerShort ? ` · ${issuerShort}` : ''} · Wrong network)`,
      summaryLabel: `Unavailable — ${mainnetMatch.code}${issuerShort ? ` (${issuerShort})` : ''} · Wrong network (Mainnet SAC)`,
      optionLabel: `Unavailable — ${mainnetMatch.code}${issuerShort ? ` · Issuer ${issuerShort}` : ''} (Wrong network: Mainnet SAC ${contractShort})`,
      reason: 'Wrong-network collateral: Mainnet Stellar Asset Contract address cannot be used on Stellar Testnet and cannot be silently replaced.',
    });
  }

  const inactiveCandidates = [...SEEDED_COLLATERAL_FIXTURES];
  for (const candidate of knownAssets) {
    try {
      inactiveCandidates.push(verifyCollateralAsset(candidate));
    } catch {}
  }
  let inactiveMatch = inactiveCandidates.find(entry => entry.contractId === raw || entry.sep11 === raw);
  if (!inactiveMatch && raw.includes(':')) {
    try {
      inactiveMatch = verifyCollateralAsset(raw);
    } catch {}
  }
  if (inactiveMatch) {
    return Object.freeze({
      ...inactiveMatch,
      status: 'removed',
      available: false,
      legacy: false,
      pinnedContractId: null,
      storedCollateral: raw,
      networkLabel: inactiveMatch.fixture
        ? 'Unavailable · Testnet fixture inactive'
        : 'Unavailable · Removed from allowlist',
      displayLabel: `Unavailable (${inactiveMatch.code}${inactiveMatch.issuerShort ? ` · ${inactiveMatch.issuerShort}` : ''})`,
      summaryLabel: `Unavailable — ${inactiveMatch.code}${inactiveMatch.issuer ? ` (${inactiveMatch.issuer})` : ''} · Removed or not in active allowlist`,
      optionLabel: `Unavailable — ${inactiveMatch.code}${inactiveMatch.issuerShort ? ` · Issuer ${inactiveMatch.issuerShort}` : ''} (Removed / not in active allowlist)`,
      reason: `Collateral ${inactiveMatch.code}${inactiveMatch.issuerShort ? ` (${inactiveMatch.issuerShort})` : ''} is removed or unavailable in the active Testnet allowlist and cannot be silently replaced.`,
    });
  }

  const isContract = StrKey.isValidContract(raw);
  const shortRaw = isContract ? formatShortAddress(raw) : (raw || 'empty');
  return Object.freeze({
    status: 'unavailable',
    available: false,
    legacy: false,
    sep11: null,
    code: null,
    issuer: null,
    issuerShort: null,
    contractId: isContract ? raw : null,
    contractShort: shortRaw,
    pinnedContractId: null,
    storedCollateral: raw,
    decimals: null,
    isNative: false,
    fixture: false,
    network: 'unknown',
    networkLabel: 'Unavailable · Unverified collateral',
    displayLabel: `Unavailable (${shortRaw})`,
    summaryLabel: `Unavailable — Unverified collateral (${raw || 'none'})`,
    optionLabel: `Unavailable — Unverified collateral (${shortRaw})`,
    reason: `Collateral "${raw || 'empty'}" is unavailable or unverified in the active Testnet allowlist and cannot be silently replaced.`,
  });
}

export function pinCollateralForDraft(collateralValue, options = {}) {
  const resolved = resolveCollateralIdentity(collateralValue, options);
  if (!resolved.available || !resolved.pinnedContractId) {
    throw collateralError(
      resolved.status === 'wrong_network' ? 'WRONG_NETWORK' : 'UNAVAILABLE_COLLATERAL',
      resolved.reason || 'Selected collateral is unavailable and cannot be silently replaced.',
    );
  }
  return resolved.pinnedContractId;
}

export function buildDraftReviewSummary(revisionOrDraft = {}, options = {}) {
  const hasExplicitCollateral = revisionOrDraft && revisionOrDraft.collateral !== undefined && revisionOrDraft.collateral !== null;
  const storedCollateral = hasExplicitCollateral ? String(revisionOrDraft.collateral) : NATIVE_XLM_SAC;
  const resolved = resolveCollateralIdentity(storedCollateral, options);
  return Object.freeze({
    draftId: revisionOrDraft?.draftId ?? revisionOrDraft?.id ?? null,
    revisionId: revisionOrDraft?.revisionId ?? revisionOrDraft?.id ?? null,
    revisionNumber: revisionOrDraft?.revisionNumber ?? 1,
    contentHash: revisionOrDraft?.contentHash ?? null,
    question: revisionOrDraft?.question ?? '',
    category: revisionOrDraft?.category ?? '',
    storedCollateral,
    pinnedContractId: resolved.pinnedContractId,
    contractDisplay: resolved.contractId || storedCollateral,
    status: resolved.status,
    isAvailable: resolved.available,
    isLegacy: resolved.legacy,
    isFixture: resolved.fixture,
    isNative: resolved.isNative,
    code: resolved.code,
    issuer: resolved.issuer,
    issuerShort: resolved.issuerShort,
    sep11: resolved.sep11,
    decimals: resolved.decimals,
    network: resolved.network,
    networkLabel: resolved.networkLabel,
    assetDisplay: resolved.available
      ? (resolved.isNative ? 'XLM' : `${resolved.code} · ${resolved.issuer}`)
      : resolved.summaryLabel,
    shortAssetDisplay: resolved.available
      ? (resolved.isNative ? 'XLM' : `${resolved.code} (${resolved.issuerShort})`)
      : resolved.displayLabel,
    warning: !resolved.available ? resolved.reason : (resolved.legacy ? resolved.note : null),
  });
}

export function resolveModalCollateralConfig({
  fixtureMode,
  collateralAllowlist,
  initialDraft = null,
  search = typeof window !== 'undefined' ? window.location.search : '',
} = {}) {
  const params = new URLSearchParams(search || '');
  const fixtureParam = (params.get('fixture') || '').trim().toLowerCase();
  const envFixture = typeof import.meta !== 'undefined' && import.meta.env?.VITE_COLLATERAL_FIXTURES === 'true';

  const isFixtureMode = typeof fixtureMode === 'boolean'
    ? fixtureMode
    : Boolean(
        envFixture ||
        ['1', 'true', 'collateral', 'duplicate-code', 'wrong-network'].includes(fixtureParam)
      );

  let effectiveInitialDraft = initialDraft;
  if (!effectiveInitialDraft) {
    if (fixtureParam === 'duplicate-code') {
      effectiveInitialDraft = {
        id: 101,
        revisionId: 101,
        revisionNumber: 1,
        question: 'Will Soroban Testnet protocol fees remain unchanged through next quarter?',
        category: 'Crypto',
        collateral: DUPLICATE_CODE_FIXTURES[1].contractId,
      };
    } else if (fixtureParam === 'wrong-network') {
      effectiveInitialDraft = {
        id: 102,
        revisionId: 102,
        revisionNumber: 1,
        question: 'Will Soroban Testnet protocol fees remain unchanged through next quarter?',
        category: 'Crypto',
        collateral: WRONG_NETWORK_FIXTURES.mainnetRevtestA.contractId,
      };
    } else if (fixtureParam === 'legacy-native') {
      effectiveInitialDraft = {...LEGACY_NATIVE_FIXTURE};
    } else if (fixtureParam === 'removed') {
      effectiveInitialDraft = {
        id: 103,
        revisionId: 103,
        revisionNumber: 1,
        question: 'Will Soroban Testnet protocol fees remain unchanged through next quarter?',
        category: 'Crypto',
        collateral: DUPLICATE_CODE_FIXTURES[1].contractId,
      };
    }
  }

  const catalog = getCollateralCatalog({
    fixtureMode: isFixtureMode,
    allowlist: collateralAllowlist,
  });

  const initialCollateral = effectiveInitialDraft?.collateral !== undefined
    ? String(effectiveInitialDraft.collateral)
    : (catalog[0]?.contractId || NATIVE_XLM_SAC);

  return {
    fixtureMode: isFixtureMode,
    fixtureParam,
    catalog,
    initialDraft: effectiveInitialDraft,
    initialCollateral,
  };
}

let activityExpiryTimer;
let activitySessionKnown = false;

function rememberActivityExpiry(profile) {
  if (activityExpiryTimer) clearTimeout(activityExpiryTimer);
  if (!Number.isFinite(profile?.expiresAt)) return;
  const delay = profile.expiresAt * 1000 - Date.now();
  if (delay <= 0) {
    clearActivitySession('expired');
    return;
  }
  activityExpiryTimer = setTimeout(() => clearActivitySession('expired'), delay);
}

export const SESSION_EXPIRED_MESSAGE = 'Your backend session expired. Your form inputs are preserved. Sign in again, then review and submit your changes. Nothing will be retried automatically.';

export class BackendSessionExpiredError extends Error {
  constructor(body) {
    super(SESSION_EXPIRED_MESSAGE);
    this.name = 'BackendSessionExpiredError';
    this.code = 'BACKEND_SESSION_EXPIRED';
    this.status = 401;
    this.body = body;
  }
}

export async function api(path, {method = 'GET', body, signal, timeoutMs = DEFAULT_API_TIMEOUT_MS, fetcher = fetch, invalidateSession = true} = {}) {
  const controller = new AbortController();
  let timedOut = false;
  const abort = reason => controller.abort(reason);
  const onExternalAbort = () => abort(signal.reason);
  if (signal?.aborted) onExternalAbort();
  else signal?.addEventListener('abort', onExternalAbort, {once: true});
  const timer = timeoutMs > 0
    ? setTimeout(() => {
      timedOut = true;
      const error = new Error(`Request timed out after ${timeoutMs}ms`);
      error.name = 'TimeoutError';
      abort(error);
    }, timeoutMs)
    : null;
  try {
    let response;
    try {
      response = await fetcher('/api' + path, {
        method,
        credentials: 'same-origin',
        signal: controller.signal,
        headers: body ? {'Content-Type': 'application/json'} : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch (cause) {
      if (timedOut || signal?.aborted) {
        const error = new Error(timedOut ? `Request timed out after ${timeoutMs}ms` : 'Request cancelled');
        error.name = timedOut ? 'TimeoutError' : 'AbortError';
        error.code = timedOut ? 'timeout' : 'aborted';
        if (timedOut) error.timeoutMs = timeoutMs;
        error.cause = cause;
        throw error;
      }
      if (cause.name === 'AbortError' || cause.name === 'TimeoutError') throw cause;
      const error = new Error('Activity service unavailable');
      error.code = 'API_UNREACHABLE';
      throw error;
    }
    if (controller.signal.aborted) {
      const error = new Error(timedOut ? `Request timed out after ${timeoutMs}ms` : 'Request cancelled');
      error.name = timedOut ? 'TimeoutError' : 'AbortError';
      error.code = timedOut ? 'timeout' : 'aborted';
      if (timedOut) error.timeoutMs = timeoutMs;
      throw error;
    }
    let value;
    try {
      value = await response.json();
    } catch {
      if (response.status === 401 && !path.startsWith('/auth/')) {
        if (invalidateSession && (path !== '/me' || method !== 'GET' || activitySessionKnown)) clearActivitySession('expired');
        throw new BackendSessionExpiredError(null);
      }
      const error = new Error('Activity service returned an invalid response');
      error.code = 'INVALID_API_RESPONSE';
      throw error;
    }
    if (!response.ok) {
      if (response.status === 401 && !path.startsWith('/auth/')) {
        if (invalidateSession && (path !== '/me' || method !== 'GET' || activitySessionKnown)) clearActivitySession('expired');
        throw new BackendSessionExpiredError(value);
      }
      const error = new Error(value.error || 'Activity service error');
      error.status = response.status;
      error.body = value;
      throw error;
    }
    if (path === '/me' && method === 'GET' && value?.wallet) activitySessionKnown = true;
    return value;
  } finally {
    if (timer !== null) clearTimeout(timer);
    signal?.removeEventListener('abort', onExternalAbort);
  }
}

export function clearActivitySession(reason = 'expired') {
  activitySessionKnown = false;
  if (activityExpiryTimer) clearTimeout(activityExpiryTimer);
  activityExpiryTimer = undefined;
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('revmarket:activity-session-invalidated', {detail: {reason}}));
}

export async function signInActivity(address, isCurrent = () => true) {
  const assertCurrent = () => {
    if (!isCurrent()) throw new Error('Wallet selection changed; sign in again.');
  };
  const [{checkWallet}, freighter] = await Promise.all([
    import('./wallet.mjs'),
    import('@stellar/freighter-api'),
  ]);
  const fixtureWallet = import.meta.env?.VITE_E2E_TEST_MODE === 'true'
    ? window.__REVMARKET_E2E__?.wallet
    : null;
  const signMessage = fixtureWallet?.signMessage
    ? (...args) => fixtureWallet.signMessage(...args)
    : (freighter.signMessage || freighter.default?.signMessage);
  await checkWallet(address);
  assertCurrent();
  const challenge = await api('/auth/challenge', {method: 'POST', body: {wallet: address}});
  assertCurrent();
  const prefix = `RevMarket sign-in\nOrigin: ${window.location.origin}\nNetwork: Stellar Testnet\nWallet: ${address}\n`;
  if (typeof challenge.expiresAt !== 'number' || !Number.isFinite(challenge.expiresAt)) {
    throw new Error('Invalid activity sign-in challenge');
  }
  if (challenge.expiresAt <= Date.now() / 1000) {
    throw new Error('Activity sign-in challenge expired. Try again.');
  }
  if (challenge.origin !== window.location.origin || challenge.wallet !== address || typeof challenge.message !== 'string' || !challenge.message.startsWith(prefix) || challenge.expiresAt > Date.now() / 1000 + 180) {
    throw new Error('Invalid activity sign-in challenge');
  }
  const signed = await signMessage(challenge.message, {address});
  assertCurrent();
  if (signed.error || !signed.signedMessage || signed.signerAddress !== address) {
    throw new Error('Activity sign-in signature declined or signer changed');
  }
  await checkWallet(address);
  if (!isCurrent()) throw new Error('Wallet selection changed; sign in again');
  const signature = typeof signed.signedMessage === 'string'
    ? signed.signedMessage
    : btoa(String.fromCharCode(...signed.signedMessage));
  const result = await api('/auth/verify', {method: 'POST', body: {id: challenge.id, signature}});
  if (!isCurrent()) {
    clearActivitySession('logout');
    await logoutActivity().catch(() => {});
    throw new Error('Wallet selection changed; sign in again');
  }
  return result;
}

export async function ensureActivitySession(address, {
  isCurrent = () => true,
  checkWallet: validateWallet,
  request = api,
  signIn = signInActivity,
  allowSignIn = true,
} = {}) {
  if (!address) throw new Error('Connect a Freighter wallet first.');
  const {checkWallet} = validateWallet ? {checkWallet: validateWallet} : await import('./wallet.mjs');
  const assertCurrent = () => {
    if (!isCurrent()) throw new Error('Wallet selection changed; sign in again.');
  };
  await checkWallet(address);
  assertCurrent();

  let profile = null;
  try {
    // An explicit sign-in check may find an expired cookie. Do not invalidate
    // the caller's recovery operation while it is establishing a new session.
    profile = await request('/me', {invalidateSession: false});
  } catch (error) {
    if (error.status !== 401) throw error;
  }
  assertCurrent();
  let established = false;
  if (profile?.wallet !== address) {
    if (!allowSignIn) {
      clearActivitySession('expired');
      throw new BackendSessionExpiredError({});
    }
    await signIn(address, isCurrent);
    established = true;
    assertCurrent();
    profile = await request('/me');
    assertCurrent();
  }
  if (profile?.wallet !== address) {
    throw new Error('Backend session wallet does not match the connected Freighter wallet.');
  }
  rememberActivityExpiry(profile);
  return {profile, established};
}

export async function uploadMarketImage(file, wallet, isCurrent = () => true) {
  if (!file || file.size <= 0 || file.size > 5 * 1024 * 1024) throw new Error('Choose an image smaller than 5 MB.');
  const {checkWallet} = await import('./wallet.mjs');
  let session;
  try {
    session = await ensureActivitySession(wallet, {isCurrent, checkWallet});
  } catch (error) {
    error.activitySession = true;
    throw error;
  }
  if (session.established) {
    const error = new Error('Backend wallet session established. Submit again to resume market creation.');
    error.code = 'SESSION_ESTABLISHED';
    throw error;
  }

  const form = new FormData();
  form.append('image', file, file.name);
  const response = await fetch('/api/market-image', {
    method: 'POST',
    credentials: 'same-origin',
    headers: {'X-Stellar-Wallet': wallet},
    body: form,
    signal: AbortSignal.timeout(45_000),
  });
  let result;
  try {result = await response.json();} catch {throw new Error('Image upload service returned an invalid response.');}
  if (!response.ok) {
    const error = new Error(result.error || 'Market image upload failed.');
    error.status = response.status;
    throw error;
  }
  if (!isCurrent()) throw new Error('Wallet selection changed; upload again.');
  const profile = await api('/me');
  if (profile.wallet !== wallet) throw new Error('Backend session wallet changed; upload again.');
  if (!isCurrent()) throw new Error('Wallet selection changed; upload again.');
  if (typeof result.cid !== 'string' || !/^bafy[a-z2-7]{20,}$/.test(result.cid)) throw new Error('Image upload returned an invalid CID.');
  return result.cid;
}

export async function logoutActivity() {
  const result = await api('/logout', {method: 'POST'});
  clearActivitySession('logout');
  return result;
}

export async function reportActivity(wallet, action, txHash) {
  try {
    return await api('/activity', {method: 'POST', body: {wallet, action, txHash}});
  } catch (error) {
    if (error.status === 401 || error.status === 403) return null;
    throw error;
  }
}

export async function requestAiAssist(draftId, expectedRevisionId, {signal, timeoutMs = AI_ASSIST_TIMEOUT_MS, fetcher = fetch} = {}) {
  const response = await api(`/drafts/${draftId}/ai-assist`, {
    method: 'POST',
    body: {expectedRevisionId},
    signal,
    timeoutMs,
    fetcher,
  });
  const source = response.sourceRevision;
  if (
    !source ||
    !Number.isSafeInteger(source.draftId) ||
    !Number.isSafeInteger(source.revisionId) ||
    !Number.isSafeInteger(source.revisionNumber) ||
    typeof source.contentHash !== 'string'
  ) {
    throw new Error('AI assistance returned an invalid source revision.');
  }
  const current = response.currentRevision;
  if (
    !current ||
    !Number.isSafeInteger(current.draftId) ||
    !Number.isSafeInteger(current.revisionId) ||
    !Number.isSafeInteger(current.revisionNumber) ||
    typeof current.contentHash !== 'string'
  ) {
    throw new Error('AI assistance returned an invalid current revision.');
  }
  return response;
}

export function aiAssistSourceForm({question, category, collateral}) {
  return {question: String(question ?? '').trim(), category, collateral};
}

export function hasSameAiAssistForm(left, right) {
  return Boolean(left && right) &&
    left.question === right.question &&
    left.category === right.category &&
    left.collateral === right.collateral;
}

export function planAiAssistRevision({savedDraft, sourceForm, overwriteRevisionId}) {
  if (!savedDraft) return {reuse: false};
  if (overwriteRevisionId !== undefined) {
    return {reuse: false, draftId: savedDraft.draftId, expectedRevisionId: overwriteRevisionId};
  }
  if (hasSameAiAssistForm(savedDraft.form, sourceForm)) {
    return {reuse: true, draftId: savedDraft.draftId, revisionId: savedDraft.revisionId};
  }
  return {reuse: false, draftId: savedDraft.draftId, expectedRevisionId: savedDraft.revisionId};
}

export function describeAiAssistError(error) {
  if (!error || error.code === 'aborted') return null;
  if (error.code === 'timeout' || error.name === 'TimeoutError' || /timed out|timeout/i.test(String(error.message || error.body?.error || ''))) {
    return {
      code: 'timeout',
      message: `AI assistance timed out after ${(error.timeoutMs || AI_ASSIST_TIMEOUT_MS) / 1000}s. Your saved draft is intact; retry or submit manually.`,
    };
  }
  if (error.status === 429) {
    const retryAfter = Number(error.body?.retryAfterSeconds);
    const wait = Number.isFinite(retryAfter) && retryAfter > 0 ? ` Try again in about ${retryAfter} seconds.` : '';
    return {code: 'rate_limit', message: `AI assistance is rate limited.${wait} Your saved draft is intact; submit manually if you prefer.`};
  }
  if (error.status === 503 || error.status === 502 || error.body?.code === 'ai_unavailable') {
    return {code: 'unavailable', message: 'AI assistance is disabled or unavailable right now. Your saved draft is intact; you can submit manually.'};
  }
  return {code: 'error', message: error.message || 'AI assistance failed; your saved draft is intact and manual submission is still available.'};
}

export function isAiAssistResultStale(result, currentDraft, currentForm) {
  const {sourceRevision, currentRevision, expectedDraftId, expectedRevisionId, sourceForm} = result;
  return (
    sourceRevision.draftId !== expectedDraftId ||
    sourceRevision.revisionId !== expectedRevisionId ||
    currentRevision.draftId !== sourceRevision.draftId ||
    currentRevision.revisionId !== sourceRevision.revisionId ||
    currentDraft?.draftId !== expectedDraftId ||
    currentDraft?.revisionId !== expectedRevisionId ||
    currentForm.question !== sourceForm.question ||
    currentForm.category !== sourceForm.category ||
    currentForm.collateral !== sourceForm.collateral
  );
}

export async function createDraft(draftData = {}, options = {}) {
  const collateral = draftData.collateral !== undefined
    ? pinCollateralForDraft(draftData.collateral, options)
    : NATIVE_XLM_SAC;
  return await api('/drafts', {method: 'POST', body: {...draftData, collateral}});
}

export async function listDrafts({signal} = {}) {
  const result = await api('/drafts', {signal});
  if (!result || !Array.isArray(result.drafts)) {
    throw new Error('Draft list returned an invalid response.');
  }
  return result.drafts;
}

/** Alias used by the reviewer queue; same payload as listDrafts. */
export async function getOwnedDrafts({signal} = {}) {
  return listDrafts({signal});
}

export async function submitDraft(draftId) {
  return await api(`/drafts/${draftId}/submit`, {method: 'POST', body: {}});
}

export async function withdrawDraft(draftId) {
  return await api(`/drafts/${draftId}/withdraw`, {method: 'POST', body: {}});
}

export async function listModeratedListings({contractId, includeRestored = false, signal} = {}) {
  const query = new URLSearchParams({contractId});
  if (includeRestored) query.set('includeRestored', 'true');
  const result = await api('/moderations?' + query, {signal});
  if (!result || result.contractId !== contractId || result.network !== 'testnet' || !Array.isArray(result.moderations) ||
    result.moderations.some(row => !Number.isSafeInteger(row.marketId) || row.marketId < 0 || row.marketId > 4294967295 ||
      !['hidden', 'restored'].includes(row.status) || typeof row.reason !== 'string' || !row.reason.trim())) {
    throw new Error('Moderation list returned an invalid scope or response.');
  }
  return result.moderations;
}

export async function getListingModeration(marketId, {contractId, signal} = {}) {
  const result = await api('/moderations/' + marketId + '?' + new URLSearchParams({contractId}), {signal});
  if (!result || result.contractId !== contractId) throw new Error('Moderation lookup returned an invalid scope.');
  return result.moderation ?? null;
}

export async function setListingModeration({contractId, marketId, status, reason}, {signal} = {}) {
  return api('/admin/moderations', {method: 'POST', body: {contractId, marketId, status, reason}, signal});
}

export async function getReviewQueue({signal} = {}) {
  const result = await api('/review-queue', {signal});
  if (!result || !Array.isArray(result.queue)) {
    throw new Error('Review queue returned an invalid response.');
  }
  return result.queue;
}

export async function submitReview(draftId, {decision, reason, reasonCategory, expiry, expectedRevisionId}) {
  const body = {decision, reason, expectedRevisionId};
  if (reasonCategory !== undefined) body.reasonCategory = reasonCategory;
  if (expiry !== undefined) body.expiry = expiry;
  return await api(`/drafts/${draftId}/review`, {method: 'POST', body});
}

// expectedRevisionId is the revision this edit is based on; a stale id is rejected with 409 revision_conflict.
export async function updateDraft(draftId, draftData = {}, {expectedRevisionId, ...options} = {}) {
  const collateral = draftData.collateral !== undefined
    ? pinCollateralForDraft(draftData.collateral, options)
    : NATIVE_XLM_SAC;
  return await api(`/drafts/${draftId}`, {method: 'PUT', body: {...draftData, collateral, expectedRevisionId}});
}

export async function getDraft(draftId) {
  return await api(`/drafts/${draftId}`);
}

export async function createPublicationIntent(draftId, options = {}) {
  return await api(`/drafts/${draftId}/publication-intents`, {method: 'POST', body: options});
}

export async function listPublicationIntents(draftId) {
  return await api(`/drafts/${draftId}/publication-intents`);
}

export async function getPublicationIntent(intentId) {
  return await api(`/publication-intents/${intentId}`);
}

export function validateReviewerWallet(input) {
  const wallet = typeof input === 'string' ? input.trim() : '';
  if (!wallet) {
    return {valid: false, wallet: '', error: 'Enter a Stellar G-address to add as a reviewer.'};
  }
  if (StrKey.isValidEd25519SecretSeed(wallet)) {
    return {valid: false, wallet, error: 'Do not enter a secret key (S-address). Enter a public Stellar G-address.'};
  }
  if (!StrKey.isValidEd25519PublicKey(wallet)) {
    return {valid: false, wallet, error: 'Enter a valid Stellar G-address (56-character Ed25519 public key starting with G).'};
  }
  return {valid: true, wallet, error: ''};
}

export async function getCurrentSession({signal} = {}) {
  return await api('/me', {signal});
}

export async function getPublicStatus({signal} = {}) {
  return await api('/status', {signal});
}

export async function getAdminNetwork({signal} = {}) {
  return await api('/admin/network', {signal});
}

export async function listAdminReviewers({signal} = {}) {
  const result = await api('/admin/reviewers', {signal});
  if (!result || !Array.isArray(result.reviewers)) {
    throw new Error('Reviewer directory returned an invalid response.');
  }
  return result.reviewers;
}

async function mutateAdminReviewer(wallet, action, {signal} = {}) {
  const validation = validateReviewerWallet(wallet);
  if (!validation.valid) {
    const error = new Error(validation.error);
    error.code = 'INVALID_REVIEWER_WALLET';
    throw error;
  }
  if (action !== 'add' && action !== 'revoke') {
    throw new Error('Reviewer action must be add or revoke.');
  }
  const result = await api('/admin/reviewers', {
    method: 'POST',
    body: {wallet: validation.wallet, action},
    signal,
  });
  if (!result || result.updated !== true) {
    throw new Error('Reviewer update returned an unexpected response.');
  }
  return result;
}

export async function addAdminReviewer(wallet, options = {}) {
  return await mutateAdminReviewer(wallet, 'add', options);
}

export async function revokeAdminReviewer(wallet, options = {}) {
  return await mutateAdminReviewer(wallet, 'revoke', options);
}
