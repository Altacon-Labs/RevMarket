import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {evaluateResolverEvidenceReview, sourcesDisagree} from '../frontend/src/lib/resolver-evidence-review.mjs';

const digest = 'a'.repeat(64);
const base = {
  viewerAddress: 'GRESOLVER',
  designatedResolver: 'GRESOLVER',
  rulesDigest: digest,
  policyVersion: 'v1.0.0',
  fallbackRule: 'Resolve Invalid after the deadline.',
  evidence: {
    rulesDigest: digest,
    policyVersion: 'v1.0.0',
    observations: [
      {source: 'a', outcome: 0, observedAt: 10},
      {source: 'b', outcome: 0, observedAt: 11},
    ],
  },
};

test('designated resolver can review exact evidence without submitting a decision', () => {
  const state = evaluateResolverEvidenceReview(base);
  assert.equal(state.readOnly, true);
  assert.equal(state.submitsDecision, false);
  assert.equal(state.canFinalizeNormally, true);
  assert.equal(state.showFallback, false);
  assert.match(state.exactEvidence, /"source": "a"/);
  assert.equal(state.observations.length, 2);
});

test('unavailable evidence blocks normal finalize and shows configured fallback', () => {
  const state = evaluateResolverEvidenceReview({...base, evidence: null, evidenceError: 'store offline'});
  assert.equal(state.canFinalizeNormally, false);
  assert.ok(state.blockers.includes('evidence-unavailable'));
  assert.equal(state.showFallback, true);
  assert.match(state.fallback, /Resolve Invalid/);
});

test('source disagreement blocks normal finalize and shows configured fallback', () => {
  const evidence = {...base.evidence, observations: [{source: 'a', outcome: 0}, {source: 'b', outcome: 1}]};
  const state = evaluateResolverEvidenceReview({...base, evidence});
  assert.equal(state.canFinalizeNormally, false);
  assert.ok(state.blockers.includes('source-disagreement'));
  assert.match(state.fallback, /Resolve Invalid/);
  assert.equal(sourcesDisagree([{value: '100'}, {value: '103'}]), true);
  assert.equal(sourcesDisagree([{value: '100'}, {value: '101'}]), false);
});

test('non-designated viewer and missing digest/policy are explicit blockers', () => {
  const state = evaluateResolverEvidenceReview({
    ...base, viewerAddress: 'GOTHER', rulesDigest: null, policyVersion: null,
    evidence: {observations: base.evidence.observations},
  });
  assert.deepEqual(state.blockers, [
    'not-designated-resolver', 'rules-digest-unavailable', 'policy-unavailable',
  ]);
});

test('review component has no submit, button, form, or wallet surface', async () => {
  const source = await readFile(new URL('../frontend/src/components/ResolverEvidenceReview.jsx', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /<button|<form|onSubmit|signer|wallet|finalize\(/i);
  assert.match(source, /Opening this review cannot submit a decision/);
});
