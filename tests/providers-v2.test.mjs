import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {collectEvidenceV2, fetchSourceV2, providerSeconds} from '../service/providers-v2.mjs';
import {encodeEvidenceV2, parseEvidenceV2Bytes} from '../shared/evidence-v2.mjs';

const observedAt = 1800000060;
const retrievedAt = observedAt + 5;
const window = {startAt: 1800000000, endAt: 1800000090};
const adapter = {id: 'configured-source', url: 'https://source.example/quote', adapterVersion: 'fixture/1',
  readObservation: body => ({observedAt: body.timestamp, value: body.price})};
const payload = {timestamp: String(observedAt), price: '10000000000', id: 'forged',
  adapterVersion: 'forged', retrievedAt: 1, responseDigest: 'forged'};
const options = {adapter, observationWindow: window, maxAgeSeconds: 60, clock: () => retrievedAt};
const response = bytes => async (url, init) => {
  assert.equal(init.redirect, 'error');
  return {ok: true, arrayBuffer: async () => Buffer.from(bytes)};
};
const fetchBody = body => response(JSON.stringify(body));
const rejects = (promise, code) => assert.rejects(promise, error => error.code === code);
const source = (overrides = {}) => fetchSourceV2({...options, fetcher: fetchBody(payload), ...overrides});

test('v2 records provider time independently and binds configured identity/version plus exact body digest', async () => {
  const bytes = Buffer.from(JSON.stringify(payload, null, 2) + '\n');
  const result = await source({fetcher: response(bytes)});
  assert.equal(result.observedAt, observedAt);
  assert.equal(result.retrievedAt, retrievedAt);
  assert.equal(result.id, adapter.id);
  assert.equal(result.url, adapter.url);
  assert.equal(result.adapterVersion, adapter.adapterVersion);
  assert.equal(result.responseDigest, createHash('sha256').update(bytes).digest('hex'));
  assert.notEqual(result.responseDigest, (await source()).responseDigest);
  assert.equal(result.value, payload.price);
});

test('missing, malformed, ambiguous, fractional and unsafe provider times never fall back to the clock', async () => {
  for (const timestamp of [undefined, null, true, '', 'today', '2026-12-22', '1e9', ' 1800000060 ', '01800000060', 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    await rejects(source({fetcher: fetchBody({...payload, timestamp})}), 'INVALID_TIMESTAMP');
  }
  assert.equal(providerSeconds(String(observedAt)), observedAt);
  assert.equal(providerSeconds(observedAt), observedAt);
});

test('freshness and observation-window boundaries are inclusive; future times are rejected', async () => {
  assert.equal((await source({maxAgeSeconds: 5})).observedAt, observedAt);
  await rejects(source({maxAgeSeconds: 4}), 'STALE_TIMESTAMP');
  await rejects(source({clock: () => observedAt - 1}), 'FUTURE_TIMESTAMP');
  await rejects(source({fetcher: fetchBody({...payload, timestamp: window.startAt - 1})}), 'OUTSIDE_WINDOW');
  await rejects(source({fetcher: fetchBody({...payload, timestamp: window.endAt + 1})}), 'OUTSIDE_WINDOW');
  for (const timestamp of [window.startAt, window.endAt]) {
    assert.equal((await source({fetcher: fetchBody({...payload, timestamp}), clock: () => timestamp})).observedAt, timestamp);
  }
  // Milliseconds are not silently guessed as seconds or stamped with receipt time.
  await rejects(source({fetcher: fetchBody({...payload, timestamp: observedAt * 1000})}), 'OUTSIDE_WINDOW');
});

test('receipt time is sampled after response bytes arrive', async () => {
  let now = observedAt;
  const result = await source({clock: () => now, fetcher: async () => ({ok: true, arrayBuffer: async () => {
    now += 10;
    return Buffer.from(JSON.stringify(payload));
  }})});
  assert.equal(result.retrievedAt, observedAt + 10);
});

test('configuration, HTTP, parser and clock failures are explicit and do not expose response contents', async () => {
  for (const url of ['http://source.example', 'https://u:secret@source.example', 'https://source.example/#fragment', 'bad']) {
    await rejects(source({adapter: {...adapter, url}}), 'INVALID_ADAPTER');
  }
  await rejects(source({adapter: {...adapter, adapterVersion: ''}}), 'INVALID_ADAPTER');
  await rejects(source({maxAgeSeconds: -1}), 'INVALID_POLICY');
  await rejects(source({clock: () => NaN}), 'INVALID_CLOCK');
  await rejects(source({fetcher: async () => ({ok: false, status: 429})}), 'HTTP_ERROR');
  await rejects(source({fetcher: response(' '.repeat(100001))}), 'RESPONSE_TOO_LARGE');
  await rejects(source({fetcher: response(Buffer.from([0xff]))}), 'INVALID_RESPONSE');
  await assert.rejects(source({fetcher: response('{private-marker')}), error => error.code === 'INVALID_RESPONSE' && !error.message.includes('private-marker'));
  await rejects(source({adapter: {...adapter, readObservation: () => { throw new Error('private-marker'); }}}), 'INVALID_RESPONSE');
});

async function binding(kind = 'price') {
  const filename = kind === 'price' ? 'valid-price.json' : 'valid-event.json';
  const fixture = JSON.parse(await readFile(new URL(`./fixtures/evidence-v2/${filename}`, import.meta.url), 'utf8'));
  return {...fixture, observationWindow: window};
}

test('optional resolution deadline allows before, rejects at/after, and leaves omitted behavior unchanged', async () => {
  const deadline = retrievedAt + 1;
  const options = {binding: await binding(), adapters: [adapter], maxAgeSeconds: 60,
    fetcher: fetchBody(payload), clock: () => retrievedAt,
    decide: () => ({kind: 'price', outcome: 'yes', value: payload.price, sourceIds: [adapter.id]})};
  const before = await collectEvidenceV2({...options, resolutionDeadline: deadline});
  assert.deepEqual(before.bytes, (await collectEvidenceV2(options)).bytes);
  for (const now of [deadline, deadline + 1]) {
    let fetched = false;
    await rejects(collectEvidenceV2({...options, resolutionDeadline: deadline, clock: () => now,
      fetcher: async () => { fetched = true; }}), 'DEADLINE_REACHED');
    assert.equal(fetched, false);
  }
  for (const resolutionDeadline of [null, 0, -1, 1.5, '1800000066', Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    await rejects(collectEvidenceV2({...options, resolutionDeadline}), 'INVALID_POLICY');
  }
  await rejects(collectEvidenceV2({...options, resolutionDeadline: deadline, clock: () => NaN}), 'INVALID_CLOCK');
});

test('slow providers and decisions cannot return late evidence packages', async () => {
  const deadline = retrievedAt + 1;
  let now = retrievedAt;
  let decided = false;
  const options = {binding: await binding(), adapters: [adapter], maxAgeSeconds: 60,
    resolutionDeadline: deadline, fetcher: fetchBody(payload), clock: () => now,
    decide: () => { decided = true; return {kind: 'price', outcome: 'yes', value: payload.price, sourceIds: [adapter.id]}; }};
  await rejects(collectEvidenceV2({...options, fetcher: async () => ({ok: true, arrayBuffer: async () => {
    await Promise.resolve(); now = deadline; return Buffer.from(JSON.stringify(payload));
  }})}), 'DEADLINE_REACHED');
  assert.equal(decided, false);
  now = retrievedAt;
  await rejects(collectEvidenceV2({...options, decide: async sources => {
    await Promise.resolve(); now = deadline;
    return {kind: 'price', outcome: 'yes', value: payload.price, sourceIds: sources.map(source => source.id)};
  }}), 'DEADLINE_REACHED');
});

test('packaging and final clock checks reject deadline crossings after decision', async () => {
  const deadline = retrievedAt + 1;
  const options = {binding: await binding(), adapters: [adapter], maxAgeSeconds: 60,
    resolutionDeadline: deadline, fetcher: fetchBody(payload),
    decide: () => ({kind: 'price', outcome: 'yes', value: payload.price, sourceIds: [adapter.id]})};
  // Clock order: admission, receipt, post-provider, decision, packaging, final return.
  for (const crossing of [5, 6]) {
    let calls = 0;
    await rejects(collectEvidenceV2({...options, clock: () => ++calls >= crossing ? deadline : retrievedAt}), 'DEADLINE_REACHED');
  }
});

test('collection persists provenance through canonical v2 bytes for price and event decisions', async () => {
  for (const kind of ['price', 'event']) {
    const value = kind === 'price' ? '10000000000' : {outcome: 1, confidence: 9000};
    const encoded = await collectEvidenceV2({binding: await binding(kind), adapters: [adapter], maxAgeSeconds: 60,
      fetcher: fetchBody({...payload, price: value}), clock: () => retrievedAt,
      decide: sources => {
        assert.ok(Object.isFrozen(sources[0]));
        return kind === 'price' ? {kind, outcome: 'yes', value, sourceIds: [adapter.id]}
          : {kind, outcome: 'yes', confidence: 9000, sourceIds: [adapter.id]};
      }});
    const parsed = parseEvidenceV2Bytes(encoded.bytes);
    assert.deepEqual(parsed.payload.sources[0], await source({fetcher: fetchBody({...payload, price: value})}));
    assert.equal(parsed.payload.timestamps.observedAt, observedAt);
    assert.equal(parsed.payload.timestamps.decidedAt, retrievedAt);
  }
});

test('failed provider collection never invokes the decision callback', async () => {
  let decided = false;
  await rejects(collectEvidenceV2({binding: await binding(), adapters: [adapter], maxAgeSeconds: 1,
    fetcher: fetchBody(payload), clock: () => retrievedAt, decide: () => { decided = true; }}), 'STALE_TIMESTAMP');
  assert.equal(decided, false);
});

test('v2 parser requires provenance and binds its fields into the canonical bytes', async () => {
  const fixture = await binding();
  for (const key of ['retrievedAt', 'responseDigest', 'adapterVersion']) {
    const changed = structuredClone(fixture);
    delete changed.sources[0][key];
    assert.throws(() => encodeEvidenceV2(changed), error => error.code === 'MISSING_FIELD');
  }
  for (const [key, value] of [['retrievedAt', 0], ['retrievedAt', observedAt - 100], ['responseDigest', 'not-a-digest'], ['adapterVersion', '']]) {
    const changed = structuredClone(fixture);
    changed.sources[0][key] = value;
    assert.throws(() => encodeEvidenceV2(changed));
  }
  const original = encodeEvidenceV2(fixture);
  for (const [key, value] of [['responseDigest', 'a'.repeat(64)], ['adapterVersion', 'fixture/2']]) {
    const changed = structuredClone(fixture);
    changed.sources[0][key] = value;
    assert.notDeepEqual(encodeEvidenceV2(changed).bytes, original.bytes);
  }
  const late = structuredClone(fixture);
  late.sources[0].retrievedAt = late.timestamps.decidedAt + 1;
  assert.throws(() => encodeEvidenceV2(late), error => error.code === 'INVALID_WINDOW');
});
