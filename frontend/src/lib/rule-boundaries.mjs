// Creator guidance for rule boundaries. These examples are wording help only:
// they never change contract resolution semantics or stored rule strings.

export const BOUNDARY_EXAMPLES = Object.freeze([
  Object.freeze({
    id: 'strictly-above',
    relation: '>',
    wording: 'Strictly above $100 (exclusive)',
    truthTable: Object.freeze({below: 'NO', equal: 'NO', above: 'YES'}),
  }),
  Object.freeze({
    id: 'at-or-above',
    relation: '>=',
    wording: 'At or above $100 (inclusive)',
    truthTable: Object.freeze({below: 'NO', equal: 'YES', above: 'YES'}),
  }),
  Object.freeze({
    id: 'strictly-below',
    relation: '<',
    wording: 'Strictly below $100 (exclusive)',
    truthTable: Object.freeze({below: 'YES', equal: 'NO', above: 'NO'}),
  }),
  Object.freeze({
    id: 'at-or-below',
    relation: '<=',
    wording: 'At or below $100 (inclusive)',
    truthTable: Object.freeze({below: 'YES', equal: 'YES', above: 'NO'}),
  }),
]);

export const EQUALITY_EXAMPLES = Object.freeze([
  Object.freeze({id: 'equality-no', outcome: 'NO', wording: 'If exactly equal to $100, resolve NO.'}),
  Object.freeze({id: 'equality-yes', outcome: 'YES', wording: 'If exactly equal to $100, resolve YES.'}),
  Object.freeze({id: 'equality-invalid', outcome: 'INVALID', wording: 'If exactly equal to $100, resolve INVALID.'}),
]);

const OUTCOME_PATTERN = /\b(yes|no|invalid|void|cancel(?:led|ed)?|refund(?:ed)?)\b/i;
const AMBIGUOUS_PATTERNS = [
  {pattern: /\?/, reason: 'contains a question mark'},
  {
    pattern: /\b(tbd|to be decided|maybe|perhaps|possibly|might|either|unsure|unclear|ambiguous|unknown|whatever|any outcome)\b/i,
    reason: 'uses uncertain wording',
  },
  {
    pattern: /\b(depends?|depending|discretion(?:ary)?|resolver'?s? (?:choice|discretion)|as appropriate|as needed|case[- ]by[- ]case|reasonable|fair(?:ly)?|arbitrar(?:y|ily))\b/i,
    reason: 'leaves the outcome to interpretation',
  },
  {
    pattern: /\b(?:resolve[sd]?|goes to|wins?|outcome is|pay(?:s)?)\s+(?:yes\s*(?:\/|or)\s*no|no\s*(?:\/|or)\s*yes)\b/i,
    reason: 'names more than one possible outcome',
  },
  {
    pattern: /\b(doesn'?t matter|don'?t care|irrelevant|no preference|split)\b/i,
    reason: 'does not assign a single outcome',
  },
];

const ACTIONABLE_SUFFIX = 'State the exact outcome when the value equals the threshold — YES, NO, or INVALID. Example: "If exactly equal to $100, resolve NO."';

// Equality is optional; only a provided rule is checked so legacy or empty
// equality rules keep working unchanged.
export function validateEqualityRule(value) {
  if (typeof value !== 'string' || value.trim() === '') return '';
  const rule = value.trim();
  for (const {pattern, reason} of AMBIGUOUS_PATTERNS) {
    if (pattern.test(rule)) {
      return `Equality rule is ambiguous (${reason}). ${ACTIONABLE_SUFFIX}`;
    }
  }
  if (!OUTCOME_PATTERN.test(rule)) {
    return `Equality rule must name a single outcome. ${ACTIONABLE_SUFFIX}`;
  }
  return '';
}
