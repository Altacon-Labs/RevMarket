import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {MemoryRouter} from 'react-router-dom';
import {
  GUIDANCE_STEPS,
  defaultGuidanceState,
  dismissGuidance,
  guidanceScope,
  guidanceStorageKey,
  isGuidanceComplete,
  normalizeGuidanceState,
  readGuidanceState,
  reopenGuidance,
  toggleGuidanceStep,
  writeGuidanceState,
} from '../frontend/src/lib/guidance.mjs';

const walletA = 'G'.padEnd(56, 'A');
const walletB = 'G'.padEnd(56, 'B');
const frontendRoot = fileURLToPath(new URL('../frontend', import.meta.url));

function memoryStorage() {
  const map = new Map();
  return {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: key => { map.delete(key); },
    dump: () => Object.fromEntries(map),
  };
}

test('success path: mark all steps, persist, dismiss and reopen for the same wallet', () => {
  const storage = memoryStorage();
  let state = defaultGuidanceState();
  assert.equal(state.dismissed, false);
  assert.deepEqual(state.completed, []);
  assert.equal(isGuidanceComplete(state), false);

  for (const step of GUIDANCE_STEPS) {
    state = toggleGuidanceStep(state, step.id);
  }
  assert.equal(isGuidanceComplete(state), true);
  assert.deepEqual(state.completed, GUIDANCE_STEPS.map(step => step.id));

  const saved = writeGuidanceState(storage, walletA, state);
  assert.deepEqual(saved, state);
  assert.equal(readGuidanceState(storage, walletA).error, null);
  assert.deepEqual(readGuidanceState(storage, walletA).state, state);

  state = dismissGuidance(state);
  writeGuidanceState(storage, walletA, state);
  assert.equal(readGuidanceState(storage, walletA).state.dismissed, true);

  state = reopenGuidance(state);
  writeGuidanceState(storage, walletA, state);
  const reloaded = readGuidanceState(storage, walletA).state;
  assert.equal(reloaded.dismissed, false);
  assert.equal(reloaded.completed.length, GUIDANCE_STEPS.length);
  assert.equal(isGuidanceComplete(reloaded), true);
});

test('wallet-specific guidance state does not leak across accounts', () => {
  const storage = memoryStorage();
  const completedA = GUIDANCE_STEPS.reduce((state, step) => toggleGuidanceStep(state, step.id), defaultGuidanceState());
  writeGuidanceState(storage, walletA, dismissGuidance(completedA));

  assert.deepEqual(readGuidanceState(storage, walletB).state, defaultGuidanceState());
  assert.deepEqual(readGuidanceState(storage, null).state, defaultGuidanceState());
  assert.notEqual(guidanceStorageKey(walletA), guidanceStorageKey(walletB));
  assert.notEqual(guidanceStorageKey(walletA), guidanceStorageKey(null));

  writeGuidanceState(storage, walletB, defaultGuidanceState());
  const a = readGuidanceState(storage, walletA).state;
  assert.equal(a.dismissed, true);
  assert.equal(isGuidanceComplete(a), true);
  assert.deepEqual(readGuidanceState(storage, walletB).state, defaultGuidanceState());
  assert.equal(storage.dump()[guidanceStorageKey(walletA)].includes('"dismissed":true'), true);
});

test('case-sensitive wallet addresses and empty addresses map to separate scopes', () => {
  const lower = 'g'.padEnd(56, 'a');
  const upper = 'G'.padEnd(56, 'A');
  assert.notEqual(guidanceScope(lower), guidanceScope(upper));
  assert.equal(guidanceScope(''), 'anonymous');
  assert.equal(guidanceScope('   '), 'anonymous');
  assert.equal(guidanceScope(null), 'anonymous');
  assert.equal(guidanceScope(undefined), 'anonymous');
  const storage = memoryStorage();
  writeGuidanceState(storage, lower, {dismissed: true, completed: []});
  assert.equal(readGuidanceState(storage, upper).state.dismissed, false);
  assert.equal(readGuidanceState(storage, '').state.dismissed, false);
});

test('corrupted or malformed stored guidance resets with an explicit error', () => {
  const storage = memoryStorage();
  storage.setItem(guidanceStorageKey(walletA), '{not json');
  const badJson = readGuidanceState(storage, walletA);
  assert.deepEqual(badJson.state, defaultGuidanceState());
  assert.match(badJson.error, /not valid JSON/i);

  storage.setItem(guidanceStorageKey(walletA), JSON.stringify({dismissed: 'yes', completed: []}));
  const badShape = readGuidanceState(storage, walletA);
  assert.deepEqual(badShape.state, defaultGuidanceState());
  assert.match(badShape.error, /dismissed must be a boolean/i);

  storage.setItem(guidanceStorageKey(walletA), JSON.stringify({dismissed: false, completed: ['unknown-step']}));
  const badStep = readGuidanceState(storage, walletA);
  assert.deepEqual(badStep.state, defaultGuidanceState());
  assert.match(badStep.error, /Unknown guidance step: unknown-step/);

  storage.setItem(guidanceStorageKey(walletA), JSON.stringify({dismissed: false, completed: ['check-evidence', 'check-evidence']}));
  assert.deepEqual(readGuidanceState(storage, walletA).state.completed, ['check-evidence']);
});

test('storage read and write failures keep explicit errors', () => {
  const failingRead = {getItem: () => { throw new Error('blocked'); }};
  const read = readGuidanceState(failingRead, walletA);
  assert.deepEqual(read.state, defaultGuidanceState());
  assert.match(read.error, /Could not read saved guidance: blocked/);

  const unavailableRead = readGuidanceState(null, walletA);
  assert.deepEqual(unavailableRead.state, defaultGuidanceState());
  assert.match(unavailableRead.error, /storage is unavailable/i);

  const failingWrite = {setItem: () => { throw new Error('quota'); }};
  assert.throws(
    () => writeGuidanceState(failingWrite, walletA, defaultGuidanceState()),
    /Could not save guidance: quota/,
  );
  assert.throws(
    () => writeGuidanceState(null, walletA, defaultGuidanceState()),
    /storage is unavailable/i,
  );
});

test('invalid inputs and unknown steps fail explicitly', () => {
  assert.throws(() => toggleGuidanceStep(defaultGuidanceState(), 'not-a-step'), /Unknown guidance step: not-a-step/);
  assert.throws(() => normalizeGuidanceState(null), /Guidance state must be an object/);
  assert.throws(() => normalizeGuidanceState([]), /Guidance state must be an object/);
  assert.throws(() => normalizeGuidanceState({dismissed: false, completed: 'all'}), /must be an array/);
  assert.throws(() => guidanceScope(42), /Wallet address must be a string or null/);
});

test('rendered guidance lists all four steps and states that checklist marks grant no permission', async t => {
  const server = await createServer({
    root: frontendRoot,
    logLevel: 'silent',
    appType: 'custom',
    server: {middlewareMode: true},
  });
  t.after(() => server.close());

  const {default: GuidanceChecklist} = await server.ssrLoadModule('/src/components/GuidanceChecklist.jsx');
  const html = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      {initialEntries: ['/markets']},
      React.createElement(GuidanceChecklist, {address: walletA}),
    ),
  );

  assert.match(html, /data-testid="testnet-guidance"/);
  assert.match(html, /TESTNET GUIDANCE/);
  assert.match(html, /View Testnet markets/);
  assert.match(html, /Connect Freighter only when needed/);
  assert.match(html, /Understand fees/);
  assert.match(html, /Check settlement evidence/);
  assert.match(html, /do not connect Freighter, grant wallet permission, or submit a transaction/);
  assert.match(html, /type="checkbox"/);
  assert.equal((html.match(/type="checkbox"/g) || []).length, 4);
  assert.match(html, /Dismiss guidance/);
  assert.match(html, /href="\/how-it-works"/);
});

test('guidance UI is wired per wallet, can reopen, and calls no wallet or API functions', () => {
  const app = readFileSync(new URL('../frontend/src/App.jsx', import.meta.url), 'utf8');
  const component = readFileSync(new URL('../frontend/src/components/GuidanceChecklist.jsx', import.meta.url), 'utf8');
  const lib = readFileSync(new URL('../frontend/src/lib/guidance.mjs', import.meta.url), 'utf8');

  assert.match(app, /import GuidanceChecklist from '\.\/components\/GuidanceChecklist\.jsx'/);
  assert.match(app, /location\.pathname\.startsWith\('\/markets'\) && <GuidanceChecklist key=\{address \|\| 'anonymous'\} address=\{address\} \/>/);
  assert.match(component, /reopenGuidance\(state\)/);
  assert.match(component, /Show guidance/);
  assert.match(component, /data-testid="guidance-reopen"/);
  assert.match(component, /toggleGuidanceStep\(state, step\.id\)/);
  assert.match(component, /writeGuidanceState\(browserStorage\(\), address, next\)/);
  assert.match(component, /useEffect[\s\S]*readGuidanceState\(browserStorage\(\), address\)/);
  assert.match(component, /form-error" role="alert"/);

  for (const source of [component, lib]) {
    assert.doesNotMatch(source, /from '\.\.?\/.*wallet/);
    assert.doesNotMatch(source, /@stellar\/freighter-api/);
    assert.doesNotMatch(source, /\b(requestAccess|signTransaction|fetch|XMLHttpRequest|submitTransaction)\b/);
  }
  assert.doesNotMatch(lib, /from '.*backend/);
});
