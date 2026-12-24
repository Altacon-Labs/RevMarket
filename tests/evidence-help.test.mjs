import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EVIDENCE_VERIFICATION_ACCESS_NOTE,
  EVIDENCE_VERIFICATION_CONCEPTS,
  EVIDENCE_VERIFICATION_HEADING,
  EVIDENCE_VERIFICATION_SUMMARY,
} from '../frontend/src/lib/evidence-help.mjs';

test('summary states a matching digest proves byte commitment only', () => {
  assert.match(EVIDENCE_VERIFICATION_HEADING, /proves/i);
  assert.match(EVIDENCE_VERIFICATION_SUMMARY, /matching SHA-256 digest proves byte commitment only/i);
  assert.match(EVIDENCE_VERIFICATION_SUMMARY, /does not prove/i);
});

test('concepts cover digest integrity, market/rules binding, provenance, and factual correctness', () => {
  assert.deepEqual(
    EVIDENCE_VERIFICATION_CONCEPTS.map(item => item.id),
    ['digest-integrity', 'market-rules-binding', 'provenance', 'factual-correctness'],
  );

  for (const item of EVIDENCE_VERIFICATION_CONCEPTS) {
    assert.ok(Object.isFrozen(item), `${item.id} must be frozen`);
    assert.ok(item.title.trim().length > 0, `${item.id} title required`);
    assert.ok(item.body.trim().length > 0, `${item.id} body required`);
  }
  assert.ok(Object.isFrozen(EVIDENCE_VERIFICATION_CONCEPTS));

  const byId = Object.fromEntries(EVIDENCE_VERIFICATION_CONCEPTS.map(item => [item.id, item.body]));
  assert.match(byId['digest-integrity'], /byte commitment only/i);
  assert.match(byId['market-rules-binding'], /rules digest/i);
  assert.match(byId['provenance'], /does not fetch/i);
  assert.match(byId['factual-correctness'], /cannot confirm/i);
});

test('access note confirms help works without wallet or backend login', () => {
  assert.match(EVIDENCE_VERIFICATION_ACCESS_NOTE, /without connecting a wallet/i);
  assert.match(EVIDENCE_VERIFICATION_ACCESS_NOTE, /signing in to the backend/i);
});
