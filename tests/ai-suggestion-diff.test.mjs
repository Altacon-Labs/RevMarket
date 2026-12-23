import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {
  applySelectedAiSuggestions,
  buildAiSuggestionDiff,
  checkAiSuggestionStaleness,
} from '../frontend/src/lib/ai-suggestion-diff.mjs';

const BASE_REVISION = {
  id: 10,
  draftId: 10,
  revisionId: 42,
  revisionNumber: 1,
  contentHash: 'hash-rev-1',
  question: 'Will BTC hit $100k?',
  category: 'Crypto',
  tradingClose: 1893456000,
  observationTime: 1893459600,
  resolutionDeadline: 1893542400,
  yesRule: 'BTC > $100k',
  noRule: 'BTC <= $100k',
  equalityRule: 'Exact $100k resolves NO',
  sourcesJson: JSON.stringify(['https://coingecko.com']),
  fallbackRule: 'Use Kraken spot',
  unavailableDataRule: 'Extend 24h',
  collateral: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
  metadataJson: JSON.stringify({description: 'Original description'}),
};

const BASE_DRAFT = {
  draftId: 10,
  revisionId: 42,
  revisionNumber: 1,
  contentHash: 'hash-rev-1',
  status: 'draft',
};

const BASE_AI_RESULT = {
  sourceRevision: {
    draftId: 10,
    revisionId: 42,
    revisionNumber: 1,
    contentHash: 'hash-rev-1',
  },
  currentRevision: {
    draftId: 10,
    revisionId: 42,
    revisionNumber: 1,
    contentHash: 'hash-rev-1',
  },
  suggestions: {
    suggestedQuestion: 'Will Bitcoin (BTC/USD) exceed $100,000 by Dec 31, 2026 UTC?',
    suggestedYesRule: 'BTC/USD spot price exceeds $100,000 on CoinGecko or Kraken.',
    suggestedNoRule: 'BTC <= $100k', // unchanged from saved revision
    suggestedSources: ['https://coingecko.com', 'https://kraken.com'],
    ambiguityFlags: ['Specify exact UTC cutoff'],
    duplicateCandidates: [],
    unresolved: ['Confirm exchange tie-breaker'],
    confidence: 'high',
  },
};

test('buildAiSuggestionDiff compares AI suggestions against the exact saved revision', () => {
  const diff = buildAiSuggestionDiff(BASE_REVISION, BASE_AI_RESULT);
  assert.deepEqual(diff.sourceRevision, BASE_AI_RESULT.sourceRevision);
  assert.equal(diff.hasChanges, true);
  assert.deepEqual(
    diff.changedFields.map(entry => entry.field),
    ['question', 'yesRule', 'sources'],
  );

  const noRuleEntry = diff.fields.find(entry => entry.field === 'noRule');
  assert.equal(noRuleEntry.hasSuggestion, true);
  assert.equal(noRuleEntry.changed, false);
  assert.equal(diff.confidence, 'high');
  assert.deepEqual(diff.ambiguityFlags, ['Specify exact UTC cutoff']);
});

test('applySelectedAiSuggestions changes only selected fields and preserves unselected fields', () => {
  const applied = applySelectedAiSuggestions({
    savedRevision: BASE_REVISION,
    savedDraft: BASE_DRAFT,
    aiResult: BASE_AI_RESULT,
    selectedFields: ['question', 'sources'],
    currentForm: {
      question: BASE_REVISION.question,
      yesRule: BASE_REVISION.yesRule,
      noRule: BASE_REVISION.noRule,
      sources: 'https://coingecko.com',
    },
  });

  assert.equal(applied.draftId, 10);
  assert.equal(applied.expectedRevisionId, 42);
  assert.deepEqual(applied.appliedFields, ['question', 'sources']);
  assert.equal(applied.payload.question, BASE_AI_RESULT.suggestions.suggestedQuestion);
  assert.deepEqual(applied.payload.sources, ['https://coingecko.com', 'https://kraken.com']);
  // Unselected yesRule must remain unchanged
  assert.equal(applied.payload.yesRule, BASE_REVISION.yesRule);
  assert.equal(applied.payload.noRule, BASE_REVISION.noRule);
  assert.equal(applied.payload.equalityRule, BASE_REVISION.equalityRule);
  assert.equal(applied.payload.fallbackRule, BASE_REVISION.fallbackRule);
  assert.equal(applied.payload.unavailableDataRule, BASE_REVISION.unavailableDataRule);
  assert.equal(applied.payload.origin, 'ai_assisted');
});

test('stale AI output cannot be applied when revision, hash, draft, or form changed', () => {
  const newerDraft = {...BASE_DRAFT, revisionId: 43, revisionNumber: 2, contentHash: 'hash-rev-2'};
  const revStale = checkAiSuggestionStaleness(BASE_AI_RESULT, {savedDraft: newerDraft, savedRevision: BASE_REVISION});
  assert.equal(revStale.stale, true);
  assert.equal(revStale.code, 'revision_changed');
  assert.throws(
    () => applySelectedAiSuggestions({
      savedRevision: BASE_REVISION,
      savedDraft: newerDraft,
      aiResult: BASE_AI_RESULT,
      selectedFields: ['question'],
    }),
    err => err.code === 'revision_changed',
  );

  const unsavedStale = checkAiSuggestionStaleness(BASE_AI_RESULT, {
    savedDraft: BASE_DRAFT,
    savedRevision: BASE_REVISION,
    currentForm: {
      question: 'Manually edited question before applying AI',
      yesRule: BASE_REVISION.yesRule,
      noRule: BASE_REVISION.noRule,
      sources: 'https://coingecko.com',
    },
  });
  assert.equal(unsavedStale.stale, true);
  assert.equal(unsavedStale.code, 'unsaved_edits');

  const serverMoved = {
    ...BASE_AI_RESULT,
    currentRevision: {...BASE_AI_RESULT.sourceRevision, revisionId: 44, revisionNumber: 2},
  };
  assert.equal(
    checkAiSuggestionStaleness(serverMoved, {savedDraft: BASE_DRAFT, savedRevision: BASE_REVISION}).code,
    'server_revision_changed',
  );

  const hashMismatch = {...BASE_DRAFT, contentHash: 'different-hash'};
  assert.equal(
    checkAiSuggestionStaleness(BASE_AI_RESULT, {savedDraft: hashMismatch, savedRevision: BASE_REVISION}).code,
    'content_hash_mismatch',
  );

  const otherDraft = {...BASE_DRAFT, draftId: 99};
  assert.equal(
    checkAiSuggestionStaleness(BASE_AI_RESULT, {savedDraft: otherDraft, savedRevision: BASE_REVISION}).code,
    'draft_changed',
  );
});

test('applySelectedAiSuggestions rejects empty selection and invalid source revision explicitly', () => {
  assert.throws(
    () => applySelectedAiSuggestions({
      savedRevision: BASE_REVISION,
      savedDraft: BASE_DRAFT,
      aiResult: BASE_AI_RESULT,
      selectedFields: [],
    }),
    err => err.code === 'no_fields_selected',
  );

  assert.throws(
    () => buildAiSuggestionDiff(BASE_REVISION, {suggestions: {}}),
    err => err.code === 'invalid_revision',
  );
});

test('selective AI accept creates a new revision and rejects stale revision writes via backend API', async t => {
  const {openStore} = await import('../backend/store.mjs');
  const {createApi} = await import('../backend/app.mjs');
  const {Keypair} = await import('@stellar/stellar-sdk');

  const origin = 'http://127.0.0.1:5173';
  const db = openStore(':memory:');
  const clock = 1000;
  const mockSuggestions = {
    suggestedQuestion: 'Will BTC close above $100,000 USD on Dec 31, 2026 UTC?',
    suggestedYesRule: 'BTC/USD > $100,000 at 23:59 UTC',
    suggestedNoRule: 'BTC/USD <= $100,000 at 23:59 UTC',
    suggestedSources: ['https://coingecko.com', 'https://kraken.com'],
    ambiguityFlags: [],
    duplicateCandidates: [],
    unresolved: [],
    confidence: 'high',
    model: 'test-model',
    inputHash: 'abc123',
  };
  const server = createApi({db, appOrigin: origin, now: () => clock, getAiSuggestionsFn: async () => mockSuggestions});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
    db.close();
  });

  const base = `http://127.0.0.1:${server.address().port}`;
  async function call(path, opts = {}) {
    const h = {Origin: origin, ...opts.headers};
    if (opts.body !== undefined) h['Content-Type'] = 'application/json';
    if (opts.cookie) h.Cookie = opts.cookie;
    const r = await fetch(base + '/api' + path, {
      method: opts.method || 'GET',
      headers: h,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });
    return {status: r.status, body: await r.json(), cookie: r.headers.get('set-cookie')?.split(';')[0]};
  }
  async function login(key) {
    const c = await call('/auth/challenge', {method: 'POST', body: {wallet: key.publicKey()}});
    return (await call('/auth/verify', {
      method: 'POST',
      body: {id: c.body.id, signature: Buffer.from(key.signMessage(c.body.message)).toString('base64')},
    })).cookie;
  }

  const creator = Keypair.random();
  const cookie = await login(creator);
  const created = await call('/drafts', {
    method: 'POST',
    cookie,
    body: {
      question: 'Will BTC hit $100k?',
      category: 'Crypto',
      tradingClose: 5000,
      yesRule: 'Original YES rule',
      noRule: 'Original NO rule',
      sources: ['https://coingecko.com'],
    },
  });
  assert.equal(created.status, 201);

  const aiRes = await call(`/drafts/${created.body.id}/ai-assist`, {
    method: 'POST',
    cookie,
    body: {expectedRevisionId: created.body.revisionId},
  });
  assert.equal(aiRes.status, 200);

  const fullBefore = await call(`/drafts/${created.body.id}`, {cookie});
  const savedRev1 = fullBefore.body.revisions[0];
  const savedDraft1 = {
    draftId: created.body.id,
    revisionId: savedRev1.id,
    revisionNumber: savedRev1.revisionNumber,
    contentHash: savedRev1.contentHash,
  };

  // Accept only 'question' and 'sources'; leave yesRule and noRule untouched.
  const applied = applySelectedAiSuggestions({
    savedRevision: savedRev1,
    savedDraft: savedDraft1,
    aiResult: aiRes.body,
    selectedFields: ['question', 'sources'],
  });

  const updated = await call(`/drafts/${applied.draftId}`, {
    method: 'PUT',
    cookie,
    body: {...applied.payload, expectedRevisionId: applied.expectedRevisionId},
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.revisionNumber, 2);

  const fullAfter = await call(`/drafts/${created.body.id}`, {cookie});
  const rev2 = fullAfter.body.revisions[0];
  assert.equal(rev2.question, mockSuggestions.suggestedQuestion);
  assert.deepEqual(JSON.parse(rev2.sourcesJson), mockSuggestions.suggestedSources);
  assert.equal(rev2.yesRule, 'Original YES rule');
  assert.equal(rev2.noRule, 'Original NO rule');

  // Re-submitting the stale revision 1 AI suggestion must fail with 409 revision_conflict
  const staleWrite = await call(`/drafts/${applied.draftId}`, {
    method: 'PUT',
    cookie,
    body: {...applied.payload, expectedRevisionId: applied.expectedRevisionId},
  });
  assert.equal(staleWrite.status, 409);
  assert.equal(staleWrite.body.code, 'revision_conflict');
  assert.equal(staleWrite.body.currentRevisionNumber, 2);
});

test('AiSuggestionDiff component and CreateMarketModal wire field-level diff and accept/reject controls', async () => {
  const diffSource = await readFile(new URL('../frontend/src/components/AiSuggestionDiff.jsx', import.meta.url), 'utf8');
  const modalSource = await readFile(new URL('../frontend/src/components/CreateMarketModal.jsx', import.meta.url), 'utf8');
  assert.match(diffSource, /buildAiSuggestionDiff/);
  assert.match(diffSource, /checkAiSuggestionStaleness/);
  assert.match(diffSource, /Accept selected/);
  assert.match(diffSource, /Reject all/);
  assert.match(modalSource, /AiSuggestionDiff/);
  assert.match(modalSource, /applySelectedAiSuggestions/);
  assert.match(modalSource, /handleAcceptAiSuggestions/);
  assert.match(modalSource, /handleRejectAiSuggestions/);
});
