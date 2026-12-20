import test from 'node:test';
import assert from 'node:assert/strict';
import {buildDraftPayload, formFromDraftRevision} from '../frontend/src/lib/draft-workflow.mjs';

test('manual draft payload preserves category, kind, metadata, close time and rules', () => {
  const close = '2026-12-31T12:00';
  const {payload, timingErrors} = buildDraftPayload({
    question: 'Will X happen?',
    category: 'Crypto',
    kind: 'event',
    tradingClose: close,
    observationTime: '2026-12-31T12:30',
    resolutionDeadline: '2026-12-31T13:00',
    yesRule: 'YES if X happens by close.',
    noRule: 'NO if X does not happen by close.',
    equalityRule: 'If exactly equal, resolve NO.',
    sources: 'https://example.com/a\nhttps://example.com/b',
    fallbackRule: 'Use official archive.',
    unavailableDataRule: 'Resolve NO if data unavailable.',
    description: 'desc',
    metadata: {kind: 'event', description: 'desc', customTag: 'keep-me'},
    origin: 'manual',
  }, {collateral: 'native', nowSeconds: 0});

  assert.deepEqual(timingErrors, {});
  assert.equal(payload.origin, 'manual');
  assert.equal(payload.category, 'Crypto');
  assert.equal(payload.tradingClose, Math.floor(new Date(close).getTime() / 1000));
  assert.equal(payload.yesRule, 'YES if X happens by close.');
  assert.equal(payload.noRule, 'NO if X does not happen by close.');
  assert.equal(payload.equalityRule, 'If exactly equal, resolve NO.');
  assert.equal(payload.fallbackRule, 'Use official archive.');
  assert.equal(payload.unavailableDataRule, 'Resolve NO if data unavailable.');
  assert.deepEqual(payload.sources, ['https://example.com/a', 'https://example.com/b']);
  assert.equal(payload.metadata.kind, 'event');
  assert.equal(payload.metadata.customTag, 'keep-me');
  assert.equal(payload.metadata.description, 'desc');
});

test('manual draft payload keeps explicit kind/metadata and rejects missing close time as boundary', () => {
  const {payload, timingErrors} = buildDraftPayload({
    question: 'Q',
    category: 'General',
    kind: 'price',
    tradingClose: '',
    yesRule: 'y',
    noRule: 'n',
    sources: 'https://example.com',
    unavailableDataRule: 'u',
    metadata: {kind: 'price', note: 'n1'},
  }, {collateral: 'native', nowSeconds: 0});

  assert.equal(payload.origin, 'manual');
  assert.equal(payload.metadata.kind, 'price');
  assert.equal(payload.metadata.note, 'n1');
  assert.equal(payload.tradingClose, null);
  assert.equal(timingErrors.tradingClose, 'Trading close must be a valid UTC time in the future.');
});

test('formFromDraftRevision preserves saved draft values for reopen/edit', () => {
  const form = formFromDraftRevision({
    question: 'Will ETH hit 10k?',
    category: 'Crypto',
    tradingClose: 1800000000,
    observationTime: 1800000300,
    resolutionDeadline: 1800000600,
    yesRule: 'yes',
    noRule: 'no',
    equalityRule: 'eq',
    sourcesJson: JSON.stringify(['https://a.example', 'https://b.example']),
    fallbackRule: 'fallback',
    unavailableDataRule: 'unavailable',
    metadataJson: JSON.stringify({kind: 'price', description: 'd', customTag: 'keep-me'}),
  });

  assert.equal(form.question, 'Will ETH hit 10k?');
  assert.equal(form.category, 'Crypto');
  assert.equal(form.kind, 'price');
  assert.equal(form.metadata.customTag, 'keep-me');
  assert.equal(form.yesRule, 'yes');
  assert.equal(form.noRule, 'no');
  assert.equal(form.equalityRule, 'eq');
  assert.equal(form.fallbackRule, 'fallback');
  assert.equal(form.unavailableDataRule, 'unavailable');
  assert.match(form.sources, /https:\/\/a\.example/);
  assert.match(form.tradingClose, /2027-01-15T08:00/); // UTC epoch 1800000000
});
