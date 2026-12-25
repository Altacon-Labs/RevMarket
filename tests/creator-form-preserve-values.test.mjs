import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';

import {
  buildDraftPayload,
  classifyDraftSaveError,
  draftFieldErrors,
  formFromDraftRevision,
  inferDraftFieldErrors,
} from '../frontend/src/lib/draft-workflow.mjs';

const modal = readFileSync(
  new URL('../frontend/src/components/CreateMarketModal.jsx', import.meta.url),
  'utf8',
);

function sourceBetween(startMarker, endMarker) {
  const start = modal.indexOf(startMarker);
  assert.ok(start >= 0, `missing ${startMarker}`);
  const end = modal.indexOf(endMarker, start);
  assert.ok(end > start, `missing ${endMarker}`);
  return modal.slice(start, end);
}

test('validation failures from 400/422 are classified with explicit field/rule errors', () => {
  const structured = classifyDraftSaveError({
    status: 400,
    message: 'Draft is incomplete for review (yesRule, sources)',
    body: {
      error: 'Draft is incomplete for review (yesRule, sources)',
      fields: {
        yesRule: 'YES rule is required',
        noRule: ['NO rule must differ'],
        sources: {message: 'At least one source is required'},
      },
    },
  });
  assert.equal(structured.kind, 'validation');
  assert.equal(structured.conflict, null);
  assert.deepEqual(structured.fields, {
    yesRule: 'YES rule is required',
    noRule: 'NO rule must differ',
    sources: 'At least one source is required',
  });
  assert.deepEqual(structured.fieldNames.sort(), ['noRule', 'sources', 'yesRule']);
  assert.equal(structured.message, 'Draft is incomplete for review (yesRule, sources)');

  const arrayErrors = classifyDraftSaveError({
    status: 422,
    body: {
      error: 'Invalid proposal rules',
      errors: [
        {field: 'equality_rule', message: 'Equality wording is ambiguous'},
        {path: 'tradingClose', message: 'Trading close must be in the future'},
      ],
    },
  });
  assert.equal(arrayErrors.kind, 'validation');
  assert.deepEqual(arrayErrors.fields, {
    equalityRule: 'Equality wording is ambiguous',
    tradingClose: 'Trading close must be in the future',
  });
});

test('backend 400 messages without fields still identify the failing field/rule', () => {
  const close = classifyDraftSaveError({
    status: 400,
    message: 'Valid trading close timestamp required',
  });
  assert.equal(close.kind, 'validation');
  assert.deepEqual(Object.keys(close.fields), ['tradingClose']);
  assert.match(close.fields.tradingClose, /Valid trading close/);

  const deadline = classifyDraftSaveError({
    status: 400,
    message: 'Resolution deadline must be a positive integer timestamp or null',
  });
  assert.deepEqual(Object.keys(deadline.fields), ['resolutionDeadline']);

  const sources = classifyDraftSaveError({
    status: 400,
    message: 'Sources must be an array',
  });
  assert.deepEqual(Object.keys(sources.fields), ['sources']);

  assert.deepEqual(inferDraftFieldErrors('metadata must be an object'), {});
  assert.deepEqual(inferDraftFieldErrors(''), {});
});

test('409 revision conflicts are distinguished from invalid input and carry current revision', () => {
  const conflict = classifyDraftSaveError({
    status: 409,
    message: 'Draft has a newer revision; reload before editing',
    body: {
      error: 'Draft has a newer revision; reload before editing',
      code: 'revision_conflict',
      currentRevisionId: 77,
      currentRevisionNumber: 4,
    },
  });
  assert.equal(conflict.kind, 'conflict');
  assert.deepEqual(conflict.conflict, {currentRevisionId: 77, currentRevisionNumber: 4});
  assert.deepEqual(conflict.fields, {});
  assert.deepEqual(conflict.fieldNames, []);

  const other409 = classifyDraftSaveError({
    status: 409,
    message: 'Cannot edit a draft in status: submitted',
    body: {error: 'Cannot edit a draft in status: submitted'},
  });
  assert.equal(other409.kind, 'error');
  assert.equal(other409.conflict, null);
  assert.equal(other409.message, 'Cannot edit a draft in status: submitted');
});

test('unknown save errors keep an explicit fallback message and never throw', () => {
  assert.equal(classifyDraftSaveError(undefined).kind, 'error');
  assert.equal(classifyDraftSaveError(undefined).message, 'The proposal could not be saved.');
  assert.equal(classifyDraftSaveError({status: 500}).message, 'The proposal could not be saved.');
  assert.deepEqual(draftFieldErrors({body: {fields: ['nope']}}), {});
  assert.deepEqual(draftFieldErrors({body: {fields: {yes_rule: 'Required'}}}), {yesRule: 'Required'});
  assert.deepEqual(draftFieldErrors({body: {errors: ['not-an-entry']}}), {});
});

test('success path preserves all creator values and sends the current revision on update', () => {
  const form = {
    question: 'Will the launch happen on time?',
    category: 'Tech & Science',
    kind: 'event',
    tradingClose: '2026-12-31T12:00',
    observationTime: '2026-12-31T12:30',
    resolutionDeadline: '2026-12-31T13:00',
    yesRule: 'YES if shipped by close.',
    noRule: 'NO if not shipped by close.',
    equalityRule: 'Exact tie resolves NO.',
    sources: 'https://example.com/a\nhttps://example.com/b',
    fallbackRule: 'Use official archive.',
    unavailableDataRule: 'Resolve NO if data is unavailable.',
    description: 'Context',
    metadata: {kind: 'event', description: 'Context', custom: 'keep'},
    origin: 'manual',
  };
  const {payload} = buildDraftPayload(form, {collateral: 'native', nowSeconds: 0});
  const restored = formFromDraftRevision({
    ...payload,
    tradingClose: payload.tradingClose,
    observationTime: payload.observationTime,
    resolutionDeadline: payload.resolutionDeadline,
    sourcesJson: JSON.stringify(payload.sources),
    metadataJson: JSON.stringify(payload.metadata),
  });
  assert.equal(restored.question, form.question);
  assert.equal(restored.category, form.category);
  assert.equal(restored.kind, 'event');
  assert.equal(restored.yesRule, form.yesRule);
  assert.equal(restored.noRule, form.noRule);
  assert.equal(restored.equalityRule, form.equalityRule);
  assert.equal(restored.fallbackRule, form.fallbackRule);
  assert.equal(restored.unavailableDataRule, form.unavailableDataRule);
  assert.match(restored.sources, /example\.com\/a/);
  assert.equal(restored.description, 'Context');

  const saveRegion = sourceBetween('async function persistDraft()', 'async function fetchRulesDigestFromBackend');
  assert.match(saveRegion, /expectedRevisionId: savedDraft\.revisionId/);
  assert.match(saveRegion, /const created = await createDraft\(payload, collateralOptions\);/);
  const createIndex = saveRegion.indexOf('const created = await createDraft');
  const rememberCreatedIndex = saveRegion.indexOf('setSavedDraft(next)', createIndex);
  const freshIndex = saveRegion.indexOf('getDraft(next.draftId)', createIndex);
  assert.ok(rememberCreatedIndex > createIndex && rememberCreatedIndex < freshIndex,
    'a created draft must be recorded before any later step so retry updates instead of duplicating');
  assert.match(saveRegion, /setRevisionConflict\(null\)/);
  assert.match(saveRegion, /setDraftSaved\(true\)/);
});

test('validation failure keeps entered values, maps field errors and does not create another draft', () => {
  const saveRegion = sourceBetween('async function persistDraft()', 'async function fetchRulesDigestFromBackend');
  const catchStart = saveRegion.lastIndexOf('} catch (err) {');
  assert.ok(catchStart > 0);
  const catchRegion = saveRegion.slice(catchStart);
  assert.match(catchRegion, /classifyDraftSaveError\(err\)/);
  assert.match(catchRegion, /failure\.kind === 'conflict'/);
  assert.match(catchRegion, /failure\.kind === 'validation'/);
  assert.match(catchRegion, /setFieldErrors\(failure\.fields\)/);
  assert.match(catchRegion, /setError\(failure\.message/);
  for (const reset of ['setQuestion(', 'setCategory(', 'setKind(', 'setCloses(', 'setDraftForm(', 'setSelectedCollateral(', 'setSavedDraft(']) {
    assert.ok(!catchRegion.includes(reset), `failure path must not reset form values via ${reset}`);
  }
  assert.ok(!/createDraft\(/.test(catchRegion), 'failure path must not create a draft');

  const conflictRegion = sourceBetween('if (failure.kind === \'conflict\') {', '} else if (failure.kind === \'validation\')');
  assert.match(conflictRegion, /setRevisionConflict\(failure\.conflict\)/);
  assert.match(conflictRegion, /setError\(''\)/);
  assert.match(conflictRegion, /setFieldErrors\(\{\}\)/);
});

test('conflict retry uses the server revision and offers explicit reload/compare actions', () => {
  const conflictSave = sourceBetween('async function handleSaveOverConflict()', 'async function handleReloadFromServer()');
  assert.match(conflictSave, /expectedRevisionId: revisionConflict\.currentRevisionId/);
  assert.match(conflictSave, /classifyDraftSaveError\(err\)/);
  assert.match(modal, /handleSaveOverConflict/);
  assert.match(modal, /handleReloadFromServer/);
  assert.match(modal, /Reload server revision \{revisionConflict\.currentRevisionNumber\}/);
  assert.match(modal, /Save my version as revision \{nextRevisionNumber\}/);
  const reload = sourceBetween('async function handleReloadFromServer()', 'function handleSelectDraft');
  assert.match(reload, /formFromDraftRevision\(rev\)/);
  assert.match(reload, /setDraftForm\(/);
  assert.match(reload, /setRevisionConflict\(null\)/);
});
