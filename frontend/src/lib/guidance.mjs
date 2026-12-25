// Dismissible Testnet guidance checklist state.
//
// This module only stores checklist progress and dismissal in browser storage.
// It never connects a wallet, requests signatures, or submits transactions.

export const GUIDANCE_STORAGE_PREFIX = 'revmarket.guidance.v1';

export const GUIDANCE_STEPS = [
  {
    id: 'view-markets',
    title: 'View Testnet markets',
    body: 'Markets in this app use Stellar Testnet data. Test XLM has no cash value. Read the question, close time, pools, and rules before you connect a wallet.',
  },
  {
    id: 'connect-freighter',
    title: 'Connect Freighter only when needed',
    body: 'You can browse markets without a wallet. Connect Freighter from the top bar only when you take a position, claim, or create a market. Review every request in the extension before you sign. Signing in to RevMarket does not grant Freighter permission.',
  },
  {
    id: 'understand-fees',
    title: 'Understand fees',
    body: 'Each Stellar Testnet transaction needs a small network fee paid in test XLM. Freighter shows the fee before you sign. Viewing markets, ticking these steps, and checking evidence submit no transactions and cost no fees.',
  },
  {
    id: 'check-evidence',
    title: 'Check settlement evidence',
    body: 'After a market settles, open its detail page to read the outcome, on-chain digest, and confidence. Select the exported v1 evidence JSON to verify its SHA-256 and market binding locally in your browser. The file is never uploaded, and a digest match does not prove the outcome is true.',
  },
];

const STEP_IDS = GUIDANCE_STEPS.map(step => step.id);

export function defaultGuidanceState() {
  return {dismissed: false, completed: []};
}

/** Return a storage-safe scope for the connected wallet (case-sensitive address). */
export function guidanceScope(address) {
  if (address == null) return 'anonymous';
  if (typeof address !== 'string') throw new TypeError('Wallet address must be a string or null.');
  const trimmed = address.trim();
  return trimmed ? `wallet:${trimmed}` : 'anonymous';
}

export function guidanceStorageKey(address) {
  return `${GUIDANCE_STORAGE_PREFIX}:${guidanceScope(address)}`;
}

export function normalizeGuidanceState(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('Guidance state must be an object.');
  }
  if (typeof value.dismissed !== 'boolean') {
    throw new TypeError('Guidance dismissed must be a boolean.');
  }
  if (!Array.isArray(value.completed)) {
    throw new TypeError('Guidance completed steps must be an array.');
  }
  for (const stepId of value.completed) {
    if (typeof stepId !== 'string' || !STEP_IDS.includes(stepId)) {
      throw new Error(`Unknown guidance step: ${String(stepId)}`);
    }
  }
  return {
    dismissed: value.dismissed,
    completed: STEP_IDS.filter(stepId => value.completed.includes(stepId)),
  };
}

export function readGuidanceState(storage, address) {
  if (!storage || typeof storage.getItem !== 'function') {
    return {
      state: defaultGuidanceState(),
      error: 'Browser storage is unavailable; guidance changes cannot be saved.',
    };
  }
  const key = guidanceStorageKey(address);
  let raw;
  try {
    raw = storage.getItem(key);
  } catch (error) {
    return {
      state: defaultGuidanceState(),
      error: `Could not read saved guidance: ${error.message || 'storage access failed'}.`,
    };
  }
  if (raw == null) return {state: defaultGuidanceState(), error: null};
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {
      state: defaultGuidanceState(),
      error: 'Saved guidance is not valid JSON and was reset to the default checklist.',
    };
  }
  try {
    return {state: normalizeGuidanceState(parsed), error: null};
  } catch (error) {
    return {
      state: defaultGuidanceState(),
      error: `Saved guidance is invalid (${error.message}) and was reset to the default checklist.`,
    };
  }
}

export function writeGuidanceState(storage, address, state) {
  if (!storage || typeof storage.setItem !== 'function') {
    throw new Error('Browser storage is unavailable; guidance changes cannot be saved.');
  }
  const normalized = normalizeGuidanceState(state);
  try {
    storage.setItem(guidanceStorageKey(address), JSON.stringify(normalized));
  } catch (error) {
    throw new Error(`Could not save guidance: ${error.message || 'storage access failed'}.`);
  }
  return normalized;
}

export function toggleGuidanceStep(state, stepId) {
  if (!STEP_IDS.includes(stepId)) throw new Error(`Unknown guidance step: ${String(stepId)}`);
  const normalized = normalizeGuidanceState(state);
  const completed = normalized.completed.includes(stepId)
    ? normalized.completed.filter(id => id !== stepId)
    : [...normalized.completed, stepId];
  return normalizeGuidanceState({...normalized, completed});
}

export function dismissGuidance(state) {
  return {...normalizeGuidanceState(state), dismissed: true};
}

export function reopenGuidance(state) {
  return {...normalizeGuidanceState(state), dismissed: false};
}

export function isGuidanceComplete(state) {
  const normalized = normalizeGuidanceState(state);
  return GUIDANCE_STEPS.every(step => normalized.completed.includes(step.id));
}
