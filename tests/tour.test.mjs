/**
 * Tests for the platform tour data model and navigation logic.
 *
 * These tests run in Node.js and exercise:
 *   - Step retrieval and boundary behaviour
 *   - localStorage helpers (isTourSeen, markTourSeen, clearTourSeen)
 *   - That no step contains wallet/transaction action strings
 *   - That the TourModal source has no on-chain call sites
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

// ── Load modules under test ──────────────────────────────────────────────────

const {
  getTourStep,
  isTourSeen,
  markTourSeen,
  clearTourSeen,
  TOUR_STEP_COUNT,
  TOUR_STORAGE_KEY,
} = await import('../frontend/src/lib/tour-data.mjs');

// ── Helpers ──────────────────────────────────────────────────────────────────

/** Minimal localStorage stub used in isolated tests. */
function makeStorage() {
  const store = new Map();
  return {
    getItem: key => store.has(key) ? store.get(key) : null,
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: key => store.delete(key),
  };
}

/** Install a stub and return a restore function. */
function withStorage(stub) {
  const original = globalThis.localStorage;
  Object.defineProperty(globalThis, 'localStorage', {value: stub, configurable: true, writable: true});
  return () => {
    if (original === undefined) {
      delete globalThis.localStorage;
    } else {
      Object.defineProperty(globalThis, 'localStorage', {value: original, configurable: true, writable: true});
    }
  };
}

// ── Step count ───────────────────────────────────────────────────────────────

test('TOUR_STEP_COUNT is a positive integer', () => {
  assert.ok(Number.isInteger(TOUR_STEP_COUNT) && TOUR_STEP_COUNT > 0, `expected positive integer, got ${TOUR_STEP_COUNT}`);
});

// ── getTourStep ──────────────────────────────────────────────────────────────

test('getTourStep returns a valid step for every in-range index', () => {
  for (let i = 0; i < TOUR_STEP_COUNT; i++) {
    const step = getTourStep(i);
    assert.ok(step !== null, `step ${i} should not be null`);
    assert.ok(typeof step.id === 'string' && step.id.length > 0, `step ${i} id must be a non-empty string`);
    assert.ok(typeof step.topic === 'string' && step.topic.length > 0, `step ${i} topic must be a non-empty string`);
    assert.ok(typeof step.title === 'string' && step.title.length > 0, `step ${i} title must be a non-empty string`);
    assert.ok(typeof step.body === 'string' && step.body.length > 0, `step ${i} body must be a non-empty string`);
  }
});

test('getTourStep returns null for indices at and beyond TOUR_STEP_COUNT', () => {
  assert.equal(getTourStep(TOUR_STEP_COUNT), null);
  assert.equal(getTourStep(TOUR_STEP_COUNT + 10), null);
  assert.equal(getTourStep(-1), null);
});

test('all step IDs are unique', () => {
  const ids = Array.from({length: TOUR_STEP_COUNT}, (_, i) => getTourStep(i).id);
  const unique = new Set(ids);
  assert.equal(unique.size, ids.length, `duplicate step IDs found: ${ids}`);
});

// ── Example blocks ───────────────────────────────────────────────────────────

test('every step has an example with a label and at least one row', () => {
  for (let i = 0; i < TOUR_STEP_COUNT; i++) {
    const step = getTourStep(i);
    assert.ok(step.example, `step ${i} must have an example block`);
    assert.ok(typeof step.example.label === 'string' && step.example.label.length > 0, `step ${i} example label must be a non-empty string`);
    assert.ok(Array.isArray(step.example.rows) && step.example.rows.length > 0, `step ${i} must have at least one example row`);
    for (const row of step.example.rows) {
      assert.ok(typeof row.key === 'string' && row.key.length > 0, `step ${i} has a row with an empty key`);
      assert.ok(typeof row.value === 'string', `step ${i} row "${row.key}" value must be a string`);
    }
  }
});

test('every example label and at least one row contains a fixture disclaimer', () => {
  for (let i = 0; i < TOUR_STEP_COUNT; i++) {
    const step = getTourStep(i);
    const allText = [step.example.label, ...step.example.rows.map(r => r.value)].join(' ').toLowerCase();
    assert.ok(
      allText.includes('fixture') || allText.includes('illustrative'),
      `step ${i} example should contain "fixture" or "illustrative" to label it as non-real data`
    );
  }
});

// ── No transaction actions in tour data ──────────────────────────────────────

const TRANSACTION_PATTERNS = [
  /\bpredict\s*\(/,
  /\bclaim\s*\(/,
  /\brequest\s*\(/,
  /client\.write/,
  /sc\.address/,
  /connectWallet/,
  /onPredict/,
  /onClaim/,
  /onRequest/,
  /Connect\s+Freighter/i,
];

test('tour step bodies and example values contain no transaction-invoking code or wallet prompts', () => {
  for (let i = 0; i < TOUR_STEP_COUNT; i++) {
    const step = getTourStep(i);
    const content = step.body + ' ' + step.example.rows.map(r => r.value).join(' ');
    for (const pattern of TRANSACTION_PATTERNS) {
      assert.ok(
        !pattern.test(content),
        `step ${i} ("${step.id}") contains a transaction or wallet pattern: ${pattern}`
      );
    }
  }
});

// ── TourModal source has no on-chain call sites ───────────────────────────────

test('TourModal component source calls no on-chain or wallet methods', () => {
  const src = readFileSync(
    fileURLToPath(new URL('../frontend/src/components/TourModal.jsx', import.meta.url)),
    'utf8'
  );
  const forbidden = [
    'client.write',
    'client.read',
    'send(',
    'onPredict',
    'onClaim',
    'onRequest',
    'connectWallet',
    'checkWallet',
    'sc.address',
    'parseAmount',
  ];
  for (const token of forbidden) {
    assert.ok(
      !src.includes(token),
      `TourModal.jsx must not contain "${token}" — this component is read-only`
    );
  }
});

// ── localStorage helpers ──────────────────────────────────────────────────────

test('isTourSeen returns false when the flag is not set', () => {
  const storage = makeStorage();
  const restore = withStorage(storage);
  try {
    assert.equal(isTourSeen(), false);
  } finally {
    restore();
  }
});

test('markTourSeen sets the flag and isTourSeen returns true', () => {
  const storage = makeStorage();
  const restore = withStorage(storage);
  try {
    assert.equal(isTourSeen(), false);
    markTourSeen();
    assert.equal(isTourSeen(), true);
    assert.equal(storage.getItem(TOUR_STORAGE_KEY), 'true');
  } finally {
    restore();
  }
});

test('clearTourSeen removes the flag and isTourSeen returns false again', () => {
  const storage = makeStorage();
  const restore = withStorage(storage);
  try {
    markTourSeen();
    assert.equal(isTourSeen(), true);
    clearTourSeen();
    assert.equal(isTourSeen(), false);
    assert.equal(storage.getItem(TOUR_STORAGE_KEY), null);
  } finally {
    restore();
  }
});

test('localStorage helpers do not throw when storage is unavailable', () => {
  const throwing = {
    getItem() { throw new Error('storage unavailable'); },
    setItem() { throw new Error('storage unavailable'); },
    removeItem() { throw new Error('storage unavailable'); },
  };
  const restore = withStorage(throwing);
  try {
    assert.doesNotThrow(() => isTourSeen());
    assert.equal(isTourSeen(), false);
    assert.doesNotThrow(() => markTourSeen());
    assert.doesNotThrow(() => clearTourSeen());
  } finally {
    restore();
  }
});

// ── Keyboard navigation bounds (data-layer) ───────────────────────────────────

test('step index clamping mirrors TourModal nav logic: cannot go below 0 or above TOUR_STEP_COUNT - 1', () => {
  // This tests the data contract that getTourStep relies on.
  const clampMin = idx => Math.max(idx - 1, 0);
  const clampMax = idx => Math.min(idx + 1, TOUR_STEP_COUNT - 1);

  assert.equal(clampMin(0), 0, 'back from step 0 stays at 0');
  assert.equal(clampMax(TOUR_STEP_COUNT - 1), TOUR_STEP_COUNT - 1, 'next from last step stays at last');
  assert.equal(getTourStep(clampMin(0))?.id, getTourStep(0)?.id);
  assert.equal(getTourStep(clampMax(TOUR_STEP_COUNT - 1))?.id, getTourStep(TOUR_STEP_COUNT - 1)?.id);
});

// ── Expected topics ───────────────────────────────────────────────────────────

test('tour covers the four required topics: lifecycle, pooled payouts, settlement, evidence', () => {
  const topics = Array.from({length: TOUR_STEP_COUNT}, (_, i) => getTourStep(i).id);
  assert.ok(topics.includes('lifecycle'), 'missing lifecycle step');
  assert.ok(topics.includes('pooled-payouts'), 'missing pooled-payouts step');
  assert.ok(topics.includes('settlement'), 'missing settlement step');
  assert.ok(topics.includes('evidence-verification'), 'missing evidence-verification step');
});

// ── Auto-open behaviour ───────────────────────────────────────────────────────

test('isTourSeen drives first-visit auto-open: false → show, true → skip', () => {
  // First visit: not seen yet → tour should be shown (open state = true)
  const storageNew = makeStorage();
  const restoreNew = withStorage(storageNew);
  let shouldOpen;
  try {
    shouldOpen = !isTourSeen();
  } finally {
    restoreNew();
  }
  assert.equal(shouldOpen, true, 'fresh storage should trigger auto-open');

  // Returning visit: already seen → tour should not auto-open (open state = false)
  const storageReturning = makeStorage();
  storageReturning.setItem(TOUR_STORAGE_KEY, 'true');
  const restoreReturning = withStorage(storageReturning);
  let shouldOpenReturning;
  try {
    shouldOpenReturning = !isTourSeen();
  } finally {
    restoreReturning();
  }
  assert.equal(shouldOpenReturning, false, 'seen storage should suppress auto-open');
});
