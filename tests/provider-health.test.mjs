import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { checkProviderHealth, createHealthStore } from '../service/provider-health.mjs';
import { runProviderHealth } from '../scripts/provider-health.mjs';

const hash = 'a'.repeat(64);
const priceBodies = {
  'api.coinbase.com': { data: { amount: '64123.45' } },
  'api.kraken.com': { result: { pair: { c: ['64123.46'] } } },
  'www.bitstamp.net': { last: '64123.47' },
};
const eventBody = marketId => ({ marketId, questionHash: hash, outcome: 1, confidence: 9000, observedAt: 1700000000, evidenceUrl: 'https://a.example/report/secret-path' });
const json = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, text: async () => typeof body === 'string' ? body : JSON.stringify(body) });

// Fake fetcher: overrides map a hostname to a response factory or an error to throw.
function fakeFetcher(overrides = {}) {
  const calls = [];
  const fetcher = async (target, options) => {
    const url = new URL(String(target));
    calls.push({ url: String(target), options });
    const override = overrides[url.hostname];
    if (override instanceof Error) throw override;
    if (override) return override(url);
    if (priceBodies[url.hostname]) return json(priceBodies[url.hostname]);
    return json(eventBody(Number(url.searchParams.get('marketId'))));
  };
  return { fetcher, calls };
}
function fakeClock(start = 1_700_000_000_000) {
  const clock = () => clock.now;
  clock.now = start;
  return clock;
}
const tempDir = () => mkdtempSync(join(tmpdir(), 'provider-health-'));
const priceOrder = ['BTC', 'ETH', 'XLM'].flatMap(asset => ['coinbase', 'kraken', 'bitstamp'].map(source => `${source}:${asset}`));

test('all providers healthy: nine price rows in a stable order', async () => {
  const { fetcher, calls } = fakeFetcher();
  const rows = await checkProviderHealth({ fetcher, clock: fakeClock() });
  assert.deepEqual(rows.map(r => r.adapter), priceOrder);
  assert.ok(rows.every(r => r.status === 'ok' && r.kind === 'price' && r.httpStatus === 200 && r.checkedAt === 1_700_000_000 && r.latencyMs === 0));
  assert.deepEqual([...new Set(rows.map(r => r.host))], ['api.coinbase.com', 'api.kraken.com', 'www.bitstamp.net']);
  assert.equal(calls.length, 9);
  assert.ok(calls.every(c => c.options.redirect === 'error'));
  const btc = await checkProviderHealth({ assets: ['XLM', 'BTC'], fetcher, clock: fakeClock() });
  assert.deepEqual(btc.map(r => r.adapter), [...priceOrder.slice(0, 3), ...priceOrder.slice(6)]);
  await assert.rejects(checkProviderHealth({ assets: ['DOGE'], fetcher, clock: fakeClock() }), /Unsupported asset/);
});

test('one provider down does not hide the others', async () => {
  const { fetcher } = fakeFetcher({ 'api.kraken.com': () => json('busy', 503) });
  const rows = await checkProviderHealth({ fetcher, clock: fakeClock() });
  assert.deepEqual(rows.map(r => r.adapter), priceOrder);
  assert.deepEqual(rows.filter(r => r.status !== 'ok').map(r => r.adapter), ['kraken:BTC', 'kraken:ETH', 'kraken:XLM']);
});

test('HTTP errors and network errors are outages', async () => {
  const http = await checkProviderHealth({ assets: ['BTC'], fetcher: fakeFetcher({ 'api.coinbase.com': () => json('down', 503) }).fetcher, clock: fakeClock() });
  assert.deepEqual({ status: http[0].status, httpStatus: http[0].httpStatus }, { status: 'outage', httpStatus: 503 });
  const network = await checkProviderHealth({ assets: ['BTC'], fetcher: fakeFetcher({ 'api.coinbase.com': new TypeError('fetch failed', { cause: Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' }) }) }).fetcher, clock: fakeClock() });
  assert.equal(network[0].status, 'outage');
  assert.equal('httpStatus' in network[0], false);
  const bodyFails = await checkProviderHealth({ assets: ['BTC'], fetcher: fakeFetcher({ 'api.coinbase.com': () => ({ ok: true, status: 200, text: async () => { throw new TypeError('terminated'); } }) }).fetcher, clock: fakeClock() });
  assert.equal(bodyFails[0].status, 'outage');
  assert.equal('httpStatus' in bodyFails[0], false);
  assert.equal(network[1].status, 'ok');
});

test('TimeoutError and AbortError are timeouts', async () => {
  const timeout = new DOMException('The operation was aborted due to timeout', 'TimeoutError');
  const abort = new DOMException('This operation was aborted', 'AbortError');
  const rows = await checkProviderHealth({ assets: ['ETH'], fetcher: fakeFetcher({ 'api.coinbase.com': timeout, 'api.kraken.com': abort }).fetcher, clock: fakeClock() });
  assert.deepEqual(rows.map(r => r.status), ['timeout', 'timeout', 'ok']);
});

test('broken JSON, oversized bodies and missing or invalid prices are malformed', async () => {
  for (const response of [() => json('{broken'), () => json(' '.repeat(100_001)), () => json({ data: {} }), () => json({ data: { amount: '-1' } }), () => json({ data: { amount: '1.123456789' } }), () => json(null)]) {
    const rows = await checkProviderHealth({ assets: ['BTC'], fetcher: fakeFetcher({ 'api.coinbase.com': response }).fetcher, clock: fakeClock() });
    assert.deepEqual(rows.map(r => r.status), ['malformed_response', 'ok', 'ok']);
    assert.equal(rows[0].httpStatus, 200);
  }
});

test('event providers: valid shape, wrong market, missing field and skipped without a market', async () => {
  const eventEndpoints = ['https://a.example/evidence', 'https://b.example/evidence'];
  const { fetcher, calls } = fakeFetcher({ 'b.example': url => json({ ...eventBody(Number(url.searchParams.get('marketId'))), confidence: undefined }) });
  const rows = await checkProviderHealth({ assets: [], eventEndpoints, marketId: 7, fetcher, clock: fakeClock() });
  assert.deepEqual(rows.map(r => [r.adapter, r.kind, r.host, r.status]), [['a.example', 'event', 'a.example', 'ok'], ['b.example', 'event', 'b.example', 'malformed_response']]);
  assert.ok(calls.every(c => new URL(c.url).searchParams.get('marketId') === '7'));
  const wrong = await checkProviderHealth({ assets: [], eventEndpoints, marketId: 7, fetcher: fakeFetcher({ 'a.example': () => json(eventBody(8)) }).fetcher, clock: fakeClock() });
  assert.deepEqual(wrong.map(r => r.status), ['malformed_response', 'ok']);
  for (const bad of [{ questionHash: 'abc' }, { outcome: 2 }, { confidence: 10001 }, { observedAt: 0 }, { evidenceUrl: 'http://a.example/x' }]) {
    const rows2 = await checkProviderHealth({ assets: [], eventEndpoints, marketId: 7, fetcher: fakeFetcher({ 'a.example': () => json({ ...eventBody(7), ...bad }) }).fetcher, clock: fakeClock() });
    assert.equal(rows2[0].status, 'malformed_response', JSON.stringify(bad));
  }
  const skippedFetch = fakeFetcher();
  const skipped = await checkProviderHealth({ assets: [], eventEndpoints, fetcher: skippedFetch.fetcher, clock: fakeClock() });
  assert.deepEqual(skipped.map(r => r.status), ['skipped', 'skipped']);
  assert.equal(skippedFetch.calls.length, 0);
});

test('a failed provider that answers again is flagged as recovered once', async () => {
  const dir = tempDir();
  try {
    const store = createHealthStore(join(dir, 'health.sqlite'));
    const clock = fakeClock();
    const run = async overrides => {
      assert.equal(store.reserve(Math.floor(clock() / 1000)).allowed, true);
      return store.record(await checkProviderHealth({ assets: ['BTC'], fetcher: fakeFetcher(overrides).fetcher, clock }));
    };
    const first = await run({ 'api.kraken.com': () => json('down', 503) });
    assert.equal(first[1].status, 'outage');
    assert.ok(first.every(r => !('recovered' in r)));
    clock.now += 60_000;
    const second = await run({});
    assert.deepEqual(second.map(r => r.recovered === true), [false, true, false]);
    clock.now += 60_000;
    const third = await run({});
    assert.ok(third.every(r => !('recovered' in r)));
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('skipped rows do not change the stored state', () => {
  const store = createHealthStore(':memory:');
  const row = (status, checkedAt) => ({ adapter: 'a.example', kind: 'event', host: 'a.example', status, checkedAt, latencyMs: 0 });
  store.record([row('outage', 1)]);
  store.record([row('skipped', 2)]);
  assert.equal(store.record([row('ok', 3)])[0].recovered, true);
  store.close();
});

test('rate limit: nothing is fetched before 60 seconds, and the limit survives reopening the database', async () => {
  const dir = tempDir();
  try {
    const env = { PROVIDER_HEALTH_DB_PATH: join(dir, 'health.sqlite') };
    const clock = fakeClock();
    const { fetcher, calls } = fakeFetcher();
    const out = [];
    const write = (text, stream = 'stdout') => out.push([stream, text]);
    assert.equal(await runProviderHealth({ argv: [], env, fetcher, clock, write }), 0);
    assert.equal(calls.length, 9);
    clock.now += 59_000;
    out.length = 0;
    assert.equal(await runProviderHealth({ argv: [], env, fetcher, clock, write }), 2);
    assert.equal(calls.length, 9);
    assert.deepEqual(out, [['stderr', 'providers:health failed [RATE_LIMITED]: retry after 1 seconds\n']]);
    clock.now += 1_000;
    assert.equal(await runProviderHealth({ argv: [], env, fetcher, clock, write }), 0);
    assert.equal(calls.length, 18);
    const store = createHealthStore(env.PROVIDER_HEALTH_DB_PATH);
    assert.deepEqual(store.reserve(Math.floor(clock() / 1000) + 30), { allowed: false, retryAfterSeconds: 30 });
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a clock that goes back waits at most 60 seconds', () => {
  const store = createHealthStore(':memory:');
  assert.equal(store.reserve(10_000).allowed, true);
  assert.deepEqual(store.reserve(5_000), { allowed: false, retryAfterSeconds: 60 });
  assert.equal(store.reserve(5_059).allowed, false);
  assert.equal(store.reserve(5_060).allowed, true);
  store.close();
});

test('two stores on the same file: only one gets the turn', () => {
  const dir = tempDir();
  try {
    const a = createHealthStore(join(dir, 'health.sqlite'));
    const b = createHealthStore(join(dir, 'health.sqlite'));
    const turns = [a.reserve(1_000), b.reserve(1_000)];
    assert.deepEqual(turns.map(t => t.allowed), [true, false]);
    assert.equal(turns[1].retryAfterSeconds, 60);
    a.close();
    b.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('separate processes share the limit: only one of two concurrent runs gets the turn', async () => {
  const dir = tempDir();
  try {
    const moduleUrl = new URL('../service/provider-health.mjs', import.meta.url).href;
    const code = `const { createHealthStore } = await import(${JSON.stringify(moduleUrl)}); const s = createHealthStore(process.argv[1]); console.log(JSON.stringify(s.reserve(5000))); s.close();`;
    const run = () => promisify(execFile)(process.execPath, ['--experimental-sqlite', '--no-warnings', '--input-type=module', '-e', code, join(dir, 'health.sqlite')]);
    const outputs = await Promise.all([run(), run(), run()]);
    const turns = outputs.map(o => JSON.parse(o.stdout));
    assert.equal(turns.filter(t => t.allowed).length, 1);
    assert.deepEqual(turns.filter(t => !t.allowed), [{ allowed: false, retryAfterSeconds: 60 }, { allowed: false, retryAfterSeconds: 60 }]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('output has no prices, paths, parameters or tokens from the configured URLs', async () => {
  const dir = tempDir();
  try {
    const env = { PROVIDER_HEALTH_DB_PATH: join(dir, 'health.sqlite'), EVENT_SOURCE_URLS: JSON.stringify(['https://a.example/hidden/path?token=s3cr3t-token', 'https://b.example/other?apikey=s3cr3t-key']) };
    const out = [];
    const code = await runProviderHealth({ argv: ['--market', '7'], env, fetcher: fakeFetcher().fetcher, clock: fakeClock(), write: (text, stream = 'stdout') => out.push([stream, text]) });
    assert.equal(code, 0);
    assert.equal(out.length, 1);
    assert.equal(out[0][0], 'stdout');
    const text = out[0][1];
    for (const secret of ['64123', 'hidden', 'path', 'token', 's3cr3t', 'apikey', 'marketId', '?', '/v2/', 'Ticker', 'pair', 'secret-path', hash, 'evidenceUrl', 'outcome', 'confidence']) assert.equal(text.includes(secret), false, secret);
    const parsed = JSON.parse(text);
    assert.equal(parsed.notEvidence, true);
    assert.equal(parsed.checkedAt, 1_700_000_000);
    assert.equal(parsed.results.length, 11);
    for (const row of parsed.results) assert.deepEqual(Object.keys(row).filter(k => !['adapter', 'kind', 'host', 'status', 'checkedAt', 'latencyMs', 'httpStatus', 'recovered'].includes(k)), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('exit codes: 0 healthy, 1 failing provider, 2 invalid arguments or configuration', async () => {
  const dir = tempDir();
  try {
    let n = 0;
    const env = extra => ({ PROVIDER_HEALTH_DB_PATH: join(dir, `health-${n++}.sqlite`), ...extra });
    const run = async (argv, extra = {}, overrides = {}) => {
      const out = [];
      const { fetcher, calls } = fakeFetcher(overrides);
      const code = await runProviderHealth({ argv, env: env(extra), fetcher, clock: fakeClock(), write: (text, stream = 'stdout') => out.push([stream, text]) });
      return { code, out, calls };
    };
    assert.equal((await run([])).code, 0);
    assert.equal((await run(['--asset', 'XLM'])).calls.length, 3);
    const skipped = await run([], { EVENT_SOURCE_URLS: '["https://a.example","https://b.example"]' });
    assert.equal(skipped.code, 0);
    assert.deepEqual(JSON.parse(skipped.out[0][1]).results.slice(9).map(r => r.status), ['skipped', 'skipped']);
    assert.equal(JSON.parse((await run([], { EVENT_SOURCE_URLS: '[]' })).out[0][1]).results.length, 9);
    const failing = await run(['--asset', 'BTC'], {}, { 'www.bitstamp.net': () => json('down', 500) });
    assert.equal(failing.code, 1);
    assert.equal(JSON.parse(failing.out[0][1]).results[2].status, 'outage');
    for (const argv of [['--asset', 'DOGE'], ['--market', '-1'], ['--market', '4294967296'], ['--market', '1.5'], ['--market', 'abc'], ['--unknown'], ['extra']]) {
      const bad = await run(argv);
      assert.equal(bad.code, 2, argv.join(' '));
      assert.equal(bad.calls.length, 0);
      assert.equal(bad.out[0][0], 'stderr');
      assert.match(bad.out[0][1], /^providers:health failed \[USAGE\]/);
    }
    assert.equal((await run(['--market', '4294967295'])).code, 0);
    const noDb = [];
    const { fetcher: noDbFetcher, calls: noDbCalls } = fakeFetcher();
    assert.equal(await runProviderHealth({ argv: [], env: { PROVIDER_HEALTH_DB_PATH: join(dir, 'missing', 'health.sqlite') }, fetcher: noDbFetcher, clock: fakeClock(), write: (text, stream = 'stdout') => noDb.push([stream, text]) }), 2);
    assert.equal(noDbCalls.length, 0);
    assert.deepEqual(noDb, [['stderr', 'providers:health failed [STORE]: cannot open or lock the health database (PROVIDER_HEALTH_DB_PATH)\n']]);
    const garbage = join(dir, 'garbage.sqlite');
    writeFileSync(garbage, 'not a database '.repeat(100));
    assert.throws(() => createHealthStore(garbage));
    rmSync(garbage);
    const secret = 'https://a.example/x?token=leak-me-123';
    for (const value of ['not json', '{"a":1}', JSON.stringify([secret]), JSON.stringify([secret, 'http://b.example']), JSON.stringify([secret, 'https://a.example/y']), JSON.stringify(['https://user:pw@a.example', 'https://b.example']), JSON.stringify([secret, 'not a url'])]) {
      const bad = await run(['--market', '1'], { EVENT_SOURCE_URLS: value });
      assert.equal(bad.code, 2, value);
      assert.equal(bad.calls.length, 0);
      assert.match(bad.out[0][1], /Invalid EVENT_SOURCE_URLS/);
      for (const leak of ['leak-me', 'token', 'user:pw', 'not json', 'not a url']) assert.equal(bad.out[0][1].includes(leak), false, leak);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('isolation: no settlement, evidence or signing imports, and evidence stays untouched', async () => {
  for (const file of ['service/provider-health.mjs', 'scripts/provider-health.mjs']) {
    const source = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    const imports = [...source.matchAll(/(?:import|from)\s*\(?\s*['"]([^'"]+)['"]/g)].map(m => m[1]);
    assert.ok(imports.length > 0, file);
    for (const spec of imports) assert.doesNotMatch(spec, /runner|worker|scheduler|attempts|policy|evidence-|stellar/, `${file}: ${spec}`);
    assert.equal(source.includes('RESOLVER_SECRET'), false, file);
  }
  const worker = readFileSync(new URL('../service/worker.mjs', import.meta.url), 'utf8');
  assert.equal(worker.includes('provider-health'), false);
  const dir = tempDir();
  try {
    const evidence = join(dir, 'evidence');
    const db = join(dir, 'health.sqlite');
    mkdirSync(evidence);
    writeFileSync(join(evidence, 'receipt.json'), '{"keep":true}');
    const env = { PROVIDER_HEALTH_DB_PATH: db, EVIDENCE_DIR: evidence, RESOLVER_SECRET: 'S'.repeat(56), EVENT_SOURCE_URLS: '["https://a.example","https://b.example"]' };
    assert.equal(await runProviderHealth({ argv: ['--market', '3'], env, fetcher: fakeFetcher().fetcher, clock: fakeClock(), write: () => {} }), 0);
    assert.deepEqual(readdirSync(evidence), ['receipt.json']);
    assert.equal(readFileSync(join(evidence, 'receipt.json'), 'utf8'), '{"keep":true}');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
