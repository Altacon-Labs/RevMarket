import assert from 'node:assert/strict';
import test from 'node:test';

import {
  BOUNDARY_EXAMPLES,
  EQUALITY_EXAMPLES,
  validateEqualityRule,
} from '../frontend/src/lib/rule-boundaries.mjs';

test('boundary examples map every relation to a deterministic truth table', () => {
  const byRelation = Object.fromEntries(BOUNDARY_EXAMPLES.map(example => [example.relation, example.truthTable]));
  assert.deepEqual(byRelation, {
    '>': {below: 'NO', equal: 'NO', above: 'YES'},
    '>=': {below: 'NO', equal: 'YES', above: 'YES'},
    '<': {below: 'YES', equal: 'NO', above: 'NO'},
    '<=': {below: 'YES', equal: 'YES', above: 'NO'},
  });
  for (const example of BOUNDARY_EXAMPLES) {
    assert.match(example.wording, example.relation.includes('=') ? /inclusive/ : /exclusive/);
    for (const outcome of Object.values(example.truthTable)) {
      assert.ok(['YES', 'NO', 'INVALID'].includes(outcome));
    }
  }
  for (const example of EQUALITY_EXAMPLES) {
    assert.ok(example.wording.includes(example.outcome));
    assert.equal(example.wording.endsWith(`resolve ${example.outcome}.`), true);
  }
});

test('clear equality rules pass validation', () => {
  for (const rule of [
    'If exactly equal to $100, resolve NO.',
    'Exact equality at 100000.00 USD resolves to NO.',
    'NO wins on equality',
    'Ties go to YES',
    'Equal -> INVALID',
    'If exactly equal, resolve NO; otherwise follow the YES/NO rules.',
  ]) {
    assert.equal(validateEqualityRule(rule), '', rule);
  }
});

test('ambiguous or outcome-free equality wording is rejected with an actionable message', () => {
  for (const rule of [
    'TBD',
    'Ties resolved fairly by the resolver',
    'If equal, resolve YES or NO',
    'Tie goes to YES?',
    'Use equal split',
    'Depends on the data provider',
    'Handle equality as appropriate',
  ]) {
    const message = validateEqualityRule(rule);
    assert.match(message, /Equality rule is ambiguous|Equality rule must name a single outcome/, rule);
    assert.match(message, /YES, NO, or INVALID/, rule);
    assert.match(message, /If exactly equal to \$100, resolve NO\./, rule);
  }
});

test('empty and legacy-missing equality rules stay optional', () => {
  for (const value of ['', '   ', null, undefined]) {
    assert.equal(validateEqualityRule(value), '');
  }
});
