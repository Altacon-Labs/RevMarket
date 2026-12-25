import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {
  EVIDENCE_V2_REQUIRED_FIELDS,
  EVIDENCE_V2_SCHEMA,
  EVIDENCE_V2_VERSION,
  MAX_EVIDENCE_V2_BYTES,
  EvidenceSchemaError,
  encodeEvidenceV2,
  hashEvidenceV2,
  normalizeEvidenceV2,
  parseEvidenceV2Bytes,
  validateEvidenceV2,
} from '../shared/evidence-v2.mjs';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const FIXTURES_DIR = join(repoRoot, 'tests', 'fixtures', 'evidence-v2');
const V1_FIXTURE_DIGEST = '7a52df7e56ccf05cef40ec4f8e2958f779b24824855a82091731e7d7a4360051';
const V1_FIXTURE_PATH = join(repoRoot, 'docs', 'smoke-evidence', `${V1_FIXTURE_DIGEST}.json`);

const CONTRACT_ID = 'CCRZ7JKPNKRLPJO5XWF5WBBDOIU3UXCNP3PDEQ3YHYV4CVDC6WTHZ323';
const ALT_CONTRACT_ID = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
const RULES_DIGEST = '64e154c9898827651153a989e28a5674e8c92c179221b55264784d491c6306e9';
const ALT_RULES_DIGEST = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

test('rationale is canonical, detached and changes the encoded evidence bytes', () => {
  const input = basePricePackage({rationale: {summary: 'Median follows the configured rule.', sourceIds: ['kraken', 'coinbase']}});
  const encoded = encodeEvidenceV2(input);
  const reordered = structuredClone(input);
  reordered.rationale = {sourceIds: ['coinbase', 'kraken'], summary: input.rationale.summary};
  assert.deepEqual(encodeEvidenceV2(reordered).bytes, encoded.bytes);
  assert.deepEqual(parseEvidenceV2Bytes(encoded.bytes).payload.rationale,
    {sourceIds: ['coinbase', 'kraken'], summary: input.rationale.summary});
  input.rationale.summary = 'Changed explanation';
  assert.notEqual(encodeEvidenceV2(input).digest, encoded.digest);
  assert.equal(encoded.payload.rationale.summary, 'Median follows the configured rule.');
  input.rationale.summary = encoded.payload.rationale.summary;
  input.rationale.sourceIds = ['kraken'];
  assert.notEqual(encodeEvidenceV2(input).digest, encoded.digest);
  assert.deepEqual(encoded.payload.decision, encodeEvidenceV2(basePricePackage()).payload.decision);
});

test('rationale enforces exact shape, bounded well-formed text and existing distinct source references', () => {
  const good = {summary: 'Explanation only', sourceIds: ['kraken']};
  const invalid = [null, undefined, {}, {...good, outcome: 'no'}, {...good, summary: ''},
    {...good, summary: '  '}, {...good, summary: 1}, {...good, summary: '\ud800'},
    {...good, summary: 'x'.repeat(2049)}, {...good, sourceIds: []},
    {...good, sourceIds: ['missing']}, {...good, sourceIds: ['kraken', 'kraken']}];
  for (const rationale of invalid) {
    assert.throws(() => encodeEvidenceV2(basePricePackage({rationale})), EvidenceSchemaError);
  }
  assert.equal(encodeEvidenceV2(basePricePackage({rationale: {...good, summary: 'x'.repeat(2048)}})).payload.rationale.summary.length, 2048);
});

function assertSchemaError(fn, expectedCode, messagePattern) {
  assert.throws(fn, error => {
    assert.ok(error instanceof EvidenceSchemaError, `expected EvidenceSchemaError, got ${error}`);
    assert.equal(error.code, expectedCode, error.message);
    if (messagePattern) assert.match(error.message, messagePattern);
    return true;
  });
}

function basePricePackage(overrides = {}) {
  return {
    schema: EVIDENCE_V2_SCHEMA,
    version: EVIDENCE_V2_VERSION,
    network: 'testnet',
    market: {
      contractId: CONTRACT_ID,
      marketId: 0,
      kind: 'price',
      question: 'Will BTC/USD exceed 100,000 USD at the observation time?',
      closesAt: 1800000000,
    },
    rulesDigest: RULES_DIGEST,
    observationWindow: {
      startAt: 1800000000,
      endAt: 1800000090,
    },
    policyVersion: 'v2.0.0',
    sources: [
      {id: 'kraken', url: 'https://api.kraken.com/0/public/Ticker?pair=XBTUSD', observedAt: 1800000062, value: '10050000000000'},
      {id: 'coinbase', url: 'https://api.coinbase.com/v2/prices/BTC-USD/spot', observedAt: 1800000060, value: '10040000000000'},
      {id: 'bitstamp', url: 'https://www.bitstamp.net/api/v2/ticker/btcusd/', observedAt: 1800000061, value: '10045000000000'},
    ].map(source => ({...source, retrievedAt: source.observedAt + 1, responseDigest: 'd'.repeat(64), adapterVersion: 'fixture/1'})),
    decision: {
      kind: 'price',
      outcome: 'yes',
      value: '10045000000000',
      sourceIds: ['kraken', 'coinbase', 'bitstamp'],
    },
    timestamps: {
      observedAt: 1800000062,
      decidedAt: 1800000065,
      packagedAt: 1800000066,
    },
    ...overrides,
  };
}

test('required fields list matches canonical sorted top-level keys', () => {
  const expected = [...EVIDENCE_V2_REQUIRED_FIELDS].sort();
  assert.deepEqual(EVIDENCE_V2_REQUIRED_FIELDS, expected);
  assert.equal(EVIDENCE_V2_REQUIRED_FIELDS.length, 10);
});

test('valid price and event fixtures decode strictly and match committed digests', async () => {
  const priceBytes = await readFile(join(FIXTURES_DIR, 'valid-price.json'));
  const price = parseEvidenceV2Bytes(priceBytes);
  assert.equal(price.bytes.length, 1432);
  assert.equal(price.digest, '7cc66dcae1e2479b538550a2894867dfc831e60e5861068c91d19473b6357fcf');
  assert.equal(sha256(priceBytes), price.digest);
  assert.deepEqual(price.payload.sources.map(s => s.id), ['bitstamp', 'coinbase', 'kraken']);
  assert.deepEqual(price.payload.decision.sourceIds, ['bitstamp', 'coinbase', 'kraken']);

  const eventBytes = await readFile(join(FIXTURES_DIR, 'valid-event.json'));
  const event = parseEvidenceV2Bytes(eventBytes);
  assert.equal(event.bytes.length, 1157);
  assert.equal(event.digest, '5d0f6ac5c68d40dc68c1155295641c0c5d79bd8f234a94a9dbf5d3afb6700e00');
  assert.equal(sha256(eventBytes), event.digest);
  assert.equal(event.payload.market.marketId, null);
  assert.deepEqual(event.payload.sources.map(s => s.id), ['fixture-a', 'fixture-b']);
  assert.deepEqual(validateEvidenceV2(event.payload), event.payload);
});

test('reordered object keys and source arrays encode to identical canonical bytes and digest', () => {
  const a = basePricePackage();
  const b = Object.fromEntries(
    Object.entries(basePricePackage({
      sources: [a.sources[2], a.sources[0], a.sources[1]].map(s => Object.fromEntries(Object.entries(s).reverse())),
      decision: Object.fromEntries(Object.entries({...a.decision, sourceIds: ['bitstamp', 'kraken', 'coinbase']}).reverse()),
      market: Object.fromEntries(Object.entries(a.market).reverse()),
      observationWindow: {endAt: 1800000090, startAt: 1800000000},
      timestamps: {packagedAt: 1800000066, decidedAt: 1800000065, observedAt: 1800000062},
    })).reverse(),
  );

  const encA = encodeEvidenceV2(a);
  const encB = encodeEvidenceV2(b);
  assert.equal(encA.json, encB.json);
  assert.ok(encA.bytes.equals(encB.bytes));
  assert.equal(encA.digest, encB.digest);
  assert.equal(hashEvidenceV2(a), hashEvidenceV2(b));
});

test('mutating any bound field changes the package digest', () => {
  const base = basePricePackage();
  const baseHash = hashEvidenceV2(base);
  const mutations = [
    {network: 'public'},
    {market: {...base.market, contractId: ALT_CONTRACT_ID}},
    {market: {...base.market, marketId: 1}},
    {market: {...base.market, marketId: null}},
    {market: {...base.market, question: 'Different question?'}},
    {market: {...base.market, closesAt: 1799999999}},
    {rulesDigest: ALT_RULES_DIGEST},
    {observationWindow: {...base.observationWindow, endAt: 1800000091}},
    {policyVersion: 'v2.0.1'},
    {sources: base.sources.map((s, i) => (i === 0 ? {...s, value: '10050000000001'} : s))},
    {decision: {...base.decision, outcome: 'no'}},
    {decision: {...base.decision, outcome: 'invalid', value: null}},
    {timestamps: {...base.timestamps, packagedAt: 1800000067}},
  ];

  for (const patch of mutations) {
    assert.notEqual(hashEvidenceV2(basePricePackage(patch)), baseHash, JSON.stringify(patch));
  }
});

test('malformed, missing-source, unsupported-version, and unknown-field fixtures fail explicitly', async () => {
  assertSchemaError(
    () => parseEvidenceV2Bytes(Buffer.from('not json: private-marker')),
    'MALFORMED_JSON',
    /not valid UTF-8 JSON/,
  );

  const malformedBytes = await readFile(join(FIXTURES_DIR, 'malformed.json'));
  assertSchemaError(() => parseEvidenceV2Bytes(malformedBytes), 'MALFORMED_JSON');

  const missingSourceBytes = await readFile(join(FIXTURES_DIR, 'missing-source.json'));
  assertSchemaError(() => parseEvidenceV2Bytes(missingSourceBytes), 'MISSING_SOURCE');

  const unsupportedVersionBytes = await readFile(join(FIXTURES_DIR, 'unsupported-version.json'));
  assertSchemaError(() => parseEvidenceV2Bytes(unsupportedVersionBytes), 'UNSUPPORTED_VERSION');

  const unknownFieldBytes = await readFile(join(FIXTURES_DIR, 'unknown-field.json'));
  assertSchemaError(() => parseEvidenceV2Bytes(unknownFieldBytes), 'UNKNOWN_FIELD', /unexpectedField/);
});

test('non-canonical bytes are rejected in strict mode and accepted when strictCanonical is false', async () => {
  const canonicalBytes = await readFile(join(FIXTURES_DIR, 'valid-price.json'));
  const pretty = Buffer.from(JSON.stringify(JSON.parse(canonicalBytes.toString('utf8')), null, 2));
  const withNewline = Buffer.concat([canonicalBytes, Buffer.from('\n')]);
  const unsorted = Buffer.from(JSON.stringify(basePricePackage()));

  for (const raw of [pretty, withNewline, unsorted]) {
    assertSchemaError(() => parseEvidenceV2Bytes(raw), 'NON_CANONICAL');
    const parsed = parseEvidenceV2Bytes(raw, {strictCanonical: false});
    assert.ok(parsed.bytes.equals(canonicalBytes));
  }

  // Duplicate keys silently collapse in JSON.parse; strict canonical check rejects them.
  const duplicateKey = Buffer.from(
    canonicalBytes.toString('utf8').replace('"network":"testnet"', '"network":"public","network":"testnet"'),
  );
  assertSchemaError(() => parseEvidenceV2Bytes(duplicateKey), 'NON_CANONICAL');
});

test('missing fields, unknown nested fields, missing sources, and version/schema mismatches fail explicitly', () => {
  const base = basePricePackage();

  const {sources: _omitSources, ...withoutSources} = base;
  assertSchemaError(() => normalizeEvidenceV2(withoutSources), 'MISSING_SOURCE');

  assertSchemaError(
    () => normalizeEvidenceV2(basePricePackage({decision: {...base.decision, sourceIds: ['coinbase', 'missing-id']}})),
    'MISSING_SOURCE',
    /missing-id/,
  );

  assertSchemaError(
    () => normalizeEvidenceV2(basePricePackage({decision: {...base.decision, sourceIds: []}})),
    'MISSING_SOURCE',
  );

  const {policyVersion: _omitPolicy, ...withoutPolicy} = base;
  assertSchemaError(() => normalizeEvidenceV2(withoutPolicy), 'MISSING_FIELD', /policyVersion/);

  assertSchemaError(
    () => normalizeEvidenceV2(basePricePackage({market: {...base.market, extra: true}})),
    'UNKNOWN_FIELD',
    /market: extra/,
  );

  assertSchemaError(
    () => normalizeEvidenceV2(basePricePackage({observationWindow: {...base.observationWindow, extra: 1}})),
    'UNKNOWN_FIELD',
    /observationWindow/,
  );

  assertSchemaError(
    () => normalizeEvidenceV2(basePricePackage({sources: [{...base.sources[0], extra: 'x'}]})),
    'UNKNOWN_FIELD',
    /sources\[0\]/,
  );

  assertSchemaError(
    () => normalizeEvidenceV2(basePricePackage({version: 1})),
    'UNSUPPORTED_VERSION',
  );

  assertSchemaError(
    () => normalizeEvidenceV2(basePricePackage({schema: 'revmarket.evidence.v99'})),
    'UNSUPPORTED_VERSION',
  );
});

test('boundary checks enforce size, UTF-8, StrKey, window, timestamp, URL, and numeric rules', () => {
  const base = basePricePackage();

  assertSchemaError(() => parseEvidenceV2Bytes(new Uint8Array(0)), 'EMPTY');
  assertSchemaError(() => parseEvidenceV2Bytes(Buffer.alloc(MAX_EVIDENCE_V2_BYTES + 1, 0x20)), 'TOO_LARGE');
  assertSchemaError(() => parseEvidenceV2Bytes(Buffer.from([0xff, 0xfe, 0x7b, 0x7d])), 'MALFORMED_JSON');

  assertSchemaError(
    () => normalizeEvidenceV2(basePricePackage({rulesDigest: RULES_DIGEST.toUpperCase()})),
    'INVALID_FIELD',
    /rulesDigest/,
  );

  // Valid base32 alphabet and length, but corrupted checksum.
  const badChecksum = CONTRACT_ID.slice(0, -1) + (CONTRACT_ID.endsWith('3') ? '4' : '3');
  assertSchemaError(
    () => normalizeEvidenceV2(basePricePackage({market: {...base.market, contractId: badChecksum}})),
    'INVALID_FIELD',
    /contractId/,
  );

  assertSchemaError(
    () => normalizeEvidenceV2(basePricePackage({market: {...base.market, marketId: 2 ** 32}})),
    'INVALID_FIELD',
    /marketId/,
  );

  assertSchemaError(
    () => normalizeEvidenceV2(basePricePackage({observationWindow: {startAt: 1799999999, endAt: 1800000090}})),
    'INVALID_WINDOW',
    /startAt/,
  );

  assertSchemaError(
    () => normalizeEvidenceV2(basePricePackage({observationWindow: {startAt: 1800000050, endAt: 1800000049}})),
    'INVALID_WINDOW',
    /endAt/,
  );

  assertSchemaError(
    () => normalizeEvidenceV2(basePricePackage({sources: [{...base.sources[0], observedAt: 1800000091}]})),
    'INVALID_WINDOW',
    /sources\[0\]\.observedAt/,
  );

  assertSchemaError(
    () => normalizeEvidenceV2(basePricePackage({timestamps: {observedAt: 1800000062, decidedAt: 1800000061, packagedAt: 1800000066}})),
    'INVALID_WINDOW',
    /decidedAt/,
  );

  assertSchemaError(
    () => normalizeEvidenceV2(basePricePackage({timestamps: {observedAt: 1800000062, decidedAt: 1800000065, packagedAt: 1800000064}})),
    'INVALID_WINDOW',
    /packagedAt/,
  );

  assertSchemaError(
    () => normalizeEvidenceV2(basePricePackage({sources: [base.sources[0], {...base.sources[1], id: base.sources[0].id}]})),
    'INVALID_FIELD',
    /Duplicate source id/,
  );

  assertSchemaError(
    () => normalizeEvidenceV2(basePricePackage({sources: [{...base.sources[0], url: 'http://insecure.example/feed'}]})),
    'INVALID_FIELD',
    /https:\/\//,
  );

  assertSchemaError(
    () => normalizeEvidenceV2(basePricePackage({sources: [{...base.sources[0], url: 'https://user:pass@example.com/feed'}]})),
    'INVALID_FIELD',
    /credentials/,
  );

  assertSchemaError(
    () => normalizeEvidenceV2(basePricePackage({sources: [{...base.sources[0], value: '100.5'}]})),
    'INVALID_FIELD',
    /value/,
  );

  assertSchemaError(
    () => normalizeEvidenceV2(basePricePackage({decision: {...base.decision, value: '-0'}})),
    'INVALID_FIELD',
    /-0/,
  );

  assertSchemaError(
    () => normalizeEvidenceV2(basePricePackage({decision: {...base.decision, outcome: 'invalid', value: '1'}})),
    'INVALID_FIELD',
    /null/,
  );

  assertSchemaError(
    () => normalizeEvidenceV2(basePricePackage({network: 'bad \uD800 surrogate'})),
    'INVALID_FIELD',
    /Unicode/,
  );

  assertSchemaError(
    () => normalizeEvidenceV2(basePricePackage({market: {...base.market, closesAt: -0}})),
    'INVALID_FIELD',
    /safe integer/,
  );
});

test('v1 smoke evidence bytes remain unchanged and are rejected by v2 parser', async () => {
  const v1Bytes = await readFile(V1_FIXTURE_PATH);
  assert.equal(sha256(v1Bytes), V1_FIXTURE_DIGEST);
  assert.equal(v1Bytes.length, 713);
  assertSchemaError(() => parseEvidenceV2Bytes(v1Bytes), 'UNSUPPORTED_VERSION');
});
