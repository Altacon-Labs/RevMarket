import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openStore} from '../backend/store.mjs';
import {createApi} from '../backend/app.mjs';
import {EvidenceExportError, MAX_EVIDENCE_BYTES, readEvidenceBytes} from '../service/evidence-export.mjs';
import {
  downloadEvidencePackage,
  evidenceDownloadUrl,
  fetchEvidencePackage,
  isV2Market,
  saveEvidenceBytes,
} from '../frontend/src/lib/evidence-download.mjs';

const MIB = 1024 * 1024;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function v2Package(overrides = {}) {
  return {
    version: 2,
    network: 'testnet',
    marketAddress: 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
    rulesDigest: sha256(Buffer.from('rules')),
    policyVersion: 'v2',
    observationWindow: {start: 1793201196, end: 1793204796},
    sources: [{source: 'https://example.org/feed', observedAt: 1793201200, responseDigest: sha256(Buffer.from('feed'))}],
    decision: {outcome: 'Yes'},
    timestamps: {observedAt: 1793201200, recordedAt: 1793201201},
    ...overrides,
  };
}

async function tempRoot(t) {
  const dir = await mkdtemp(join(tmpdir(), 'revmarket-v2-evidence-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  return dir;
}

async function store(root, bytes, digest = sha256(bytes)) {
  await writeFile(join(root, `${digest}.json`), bytes);
  return digest;
}

async function apiFixture(t, {evidenceDir} = {}) {
  const db = openStore(':memory:');
  const server = createApi({
    db,
    appOrigin: 'http://127.0.0.1:5173',
    rateLimit: 1000,
    evidenceDir,
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => {server.close(resolve);server.closeAllConnections();});
    db.close();
  });
  return `http://127.0.0.1:${server.address().port}`;
}

test('readEvidenceBytes returns the exact stored v2 package bytes and verifies the digest', async t => {
  const root = await tempRoot(t);
  const bytes = Buffer.from(JSON.stringify(v2Package()));
  const digest = await store(root, bytes);
  const read = await readEvidenceBytes({root, digest});
  assert.ok(read.equals(bytes));
  assert.equal(sha256(read), digest);
});

test('readEvidenceBytes rejects missing, oversized and mismatched packages with explicit codes', async t => {
  const root = await tempRoot(t);
  const missing = sha256(Buffer.from('missing'));
  await assert.rejects(readEvidenceBytes({root, digest: missing}), e => e instanceof EvidenceExportError && e.code === 'EVIDENCE_NOT_FOUND');

  const oversized = Buffer.alloc(MIB + 1, 0x20);
  const oversizedDigest = await store(root, oversized);
  await assert.rejects(readEvidenceBytes({root, digest: oversizedDigest}), e => e instanceof EvidenceExportError && e.code === 'TOO_LARGE');

  const original = Buffer.from(JSON.stringify(v2Package()));
  const expected = sha256(original);
  const tampered = Buffer.from(original);
  tampered[tampered.length - 2] ^= 0x01;
  await writeFile(join(root, `${expected}.json`), tampered);
  await assert.rejects(readEvidenceBytes({root, digest: expected}), e => e instanceof EvidenceExportError && e.code === 'DIGEST_MISMATCH');
});

test('API downloads exact v2 package bytes without reserialization', async t => {
  const root = await tempRoot(t);
  const bytes = Buffer.from(JSON.stringify(v2Package(), null, 0));
  const digest = await store(root, bytes);
  const base = await apiFixture(t, {evidenceDir: root});

  const response = await fetch(`${base}${evidenceDownloadUrl(digest)}`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.equal(response.headers.get('content-disposition'), `attachment; filename="${digest}.json"`);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const downloaded = Buffer.from(await response.arrayBuffer());
  assert.ok(downloaded.equals(bytes));
  assert.equal(sha256(downloaded), digest);
  assert.notDeepEqual(downloaded, Buffer.from(JSON.stringify(JSON.parse(bytes.toString('utf8')), null, 2)));
});

test('API returns explicit errors for unavailable, oversized, tampered, invalid and unconfigured evidence', async t => {
  const root = await tempRoot(t);
  const missing = sha256(Buffer.from('missing'));
  const base = await apiFixture(t, {evidenceDir: root});

  const notFound = await fetch(`${base}/api/evidence/${missing}`);
  assert.equal(notFound.status, 404);
  assert.equal((await notFound.json()).code, 'EVIDENCE_NOT_FOUND');

  const oversizedBytes = Buffer.alloc(MIB + 1, 0x20);
  const oversizedDigest = await store(root, oversizedBytes);
  const oversized = await fetch(`${base}/api/evidence/${oversizedDigest}`);
  assert.equal(oversized.status, 413);
  assert.equal((await oversized.json()).code, 'TOO_LARGE');

  const original = Buffer.from(JSON.stringify(v2Package()));
  const expected = sha256(original);
  const tampered = Buffer.from(original);
  tampered[0] ^= 0x01;
  await writeFile(join(root, `${expected}.json`), tampered);
  const mismatch = await fetch(`${base}/api/evidence/${expected}`);
  assert.equal(mismatch.status, 422);
  assert.equal((await mismatch.json()).code, 'DIGEST_MISMATCH');

  for (const bad of ['ABCDEF', '..%2F..%2Fsecret', `${missing}0`, '']) {
    const response = await fetch(`${base}/api/evidence/${bad}`);
    assert.equal(response.status, 400, bad);
    assert.equal((await response.json()).code, 'INVALID_DIGEST', bad);
  }

  const unconfigured = await apiFixture(t, {evidenceDir: undefined});
  const unavailable = await fetch(`${unconfigured}/api/evidence/${missing}`);
  assert.equal(unavailable.status, 503);
  assert.equal((await unavailable.json()).code, 'EVIDENCE_STORE_UNCONFIGURED');
});

test('isV2Market distinguishes v2 markets from legacy markets', () => {
  assert.equal(isV2Market({version: 2}), true);
  assert.equal(isV2Market({contractVersion: 2}), true);
  assert.equal(isV2Market({version: 1}), false);
  assert.equal(isV2Market({id: 1, status: 2}), false);
  assert.equal(isV2Market(null), false);
});

test('fetchEvidencePackage verifies exact bytes and reports explicit failures', async () => {
  const bytes = new Uint8Array(Buffer.from(JSON.stringify(v2Package())));
  const digest = sha256(bytes);
  const okFetcher = async url => {
    assert.equal(url, `/api/evidence/${digest}`);
    return new Response(bytes, {status: 200, headers: {'content-type': 'application/json'}});
  };
  const ok = await fetchEvidencePackage({digest, fetcher: okFetcher});
  assert.equal(ok.status, 'ok');
  assert.equal(ok.digest, digest);
  assert.equal(ok.byteLength, bytes.byteLength);
  assert.deepEqual(Array.from(ok.bytes), Array.from(bytes));

  const reserialized = new Uint8Array(Buffer.from(JSON.stringify(JSON.parse(Buffer.from(bytes).toString('utf8')), null, 2)));
  const mismatch = await fetchEvidencePackage({digest, fetcher: async () => new Response(reserialized, {status: 200})});
  assert.equal(mismatch.status, 'error');
  assert.equal(mismatch.code, 'integrity');
  assert.match(mismatch.message, /Nothing was saved/);

  const missing = await fetchEvidencePackage({
    digest,
    fetcher: async () => new Response(JSON.stringify({error: 'No evidence package'}), {status: 404}),
  });
  assert.equal(missing.code, 'unavailable');
  assert.match(missing.message, /No evidence package/);

  const oversized = await fetchEvidencePackage({
    digest,
    fetcher: async () => new Response(JSON.stringify({error: 'Too large'}), {status: 413}),
  });
  assert.equal(oversized.code, 'too-large');

  const empty = await fetchEvidencePackage({digest, fetcher: async () => new Response(new Uint8Array(0), {status: 200})});
  assert.equal(empty.code, 'empty');

  const network = await fetchEvidencePackage({digest, fetcher: async () => { throw new Error('offline'); }});
  assert.equal(network.code, 'unavailable');

  const invalid = await fetchEvidencePackage({digest: 'not-a-digest', fetcher: okFetcher});
  assert.equal(invalid.code, 'invalid-digest');

  const zero = await fetchEvidencePackage({digest: '0'.repeat(64), fetcher: okFetcher});
  assert.equal(zero.code, 'zero-digest');
});

test('fetchEvidencePackage rejects a streamed body above the size limit without hashing it', async () => {
  const digest = sha256(Buffer.from('small'));
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(4));
      controller.enqueue(new Uint8Array(5));
      controller.close();
    },
  });
  const result = await fetchEvidencePackage({
    digest,
    maxBytes: 8,
    fetcher: async () => new Response(body, {status: 200}),
  });
  assert.equal(result.status, 'error');
  assert.equal(result.code, 'too-large');
});

test('downloadEvidencePackage saves exact verified bytes and reports save failures', async () => {
  const bytes = new Uint8Array(Buffer.from(JSON.stringify(v2Package())));
  const digest = sha256(bytes);
  let captured;
  class FakeBlob {
    constructor(parts, options) {
      captured = {parts, type: options.type};
      this.size = parts[0].byteLength;
    }
  }
  const clicks = [];
  const fakeDocument = {
    createElement(tag) {
      return {
        tagName: tag,
        style: {},
        click() { clicks.push({href: this.href, download: this.download}); },
        remove() {},
      };
    },
    body: {appendChild() {}},
  };
  const fakeUrl = {createObjectURL: () => 'blob:evidence', revokeObjectURL() {}};
  const fetcher = async () => new Response(bytes, {status: 200});

  const saved = await downloadEvidencePackage({
    digest,
    fetcher,
    documentRef: fakeDocument,
    urlRef: fakeUrl,
    blobCtor: FakeBlob,
  });
  assert.equal(saved.status, 'ok');
  assert.equal(saved.digest, digest);
  assert.equal(saved.byteLength, bytes.byteLength);
  assert.equal(clicks.length, 1);
  assert.equal(clicks[0].download, `${digest}.json`);
  assert.equal(captured.type, 'application/json');
  assert.deepEqual(Array.from(captured.parts[0]), Array.from(bytes));

  const unsaved = await downloadEvidencePackage({digest, fetcher, documentRef: null});
  assert.equal(unsaved.status, 'error');
  assert.equal(unsaved.code, 'save-failed');
  assert.equal(saveEvidenceBytes(bytes, digest, {documentRef: null}), false);
});
