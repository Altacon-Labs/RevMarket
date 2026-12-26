// Tests for GET /api/evidence/:digest — issue #139
// Covers: success path, unconfigured store, path traversal / bad digest, not found,
// digest mismatch (tampered file), oversized file, symlink, schema failure, and
// that private config (evidenceRoot) is never echoed in error responses.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {openStore} from '../backend/store.mjs';
import {createApi} from '../backend/app.mjs';
import {MAX_EVIDENCE_BYTES} from '../service/evidence-export.mjs';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const FIXTURE_DIGEST = '7a52df7e56ccf05cef40ec4f8e2958f779b24824855a82091731e7d7a4360051';
const FIXTURE_FILE = join(repoRoot, 'docs', 'smoke-evidence', `${FIXTURE_DIGEST}.json`);
const origin = 'http://127.0.0.1:5173';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

async function tempDir(t, label) {
  const dir = await mkdtemp(join(tmpdir(), `revmarket-serve-${label}-`));
  t.after(() => rm(dir, {recursive: true, force: true}));
  return dir;
}

async function fixture(t, {evidenceRoot = null} = {}) {
  const db = openStore(':memory:');
  const server = createApi({db, appOrigin: origin, rateLimit: 1000, evidenceRoot});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
    try { db.close(); } catch { /* ignore */ }
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  async function get(path, {requestOrigin = origin} = {}) {
    const h = {};
    if (requestOrigin) h.Origin = requestOrigin;
    const response = await fetch(base + path, {method: 'GET', headers: h});
    // For evidence endpoints, return raw bytes as a Buffer; for others, parse as JSON.
    const isEvidence = path.startsWith('/api/evidence/');
    let body;
    if (isEvidence && response.ok) {
      body = Buffer.from(await response.arrayBuffer());
    } else {
      try { body = await response.json(); } catch { body = null; }
    }
    return {status: response.status, body, headers: response.headers};
  }
  return {db, server, get};
}

async function storeFile(root, bytes, name) {
  const filename = name ?? `${sha256(bytes)}.json`;
  await writeFile(join(root, filename), bytes);
  return filename.slice(0, -'.json'.length);
}

// ── Success path ─────────────────────────────────────────────────────────────

test('success: returns exact fixture bytes with correct digest and JSON content-type', async t => {
  const root = await tempDir(t, 'root');
  const {readFile} = await import('node:fs/promises');
  const source = await readFile(FIXTURE_FILE);
  await writeFile(join(root, `${FIXTURE_DIGEST}.json`), source);
  const {get} = await fixture(t, {evidenceRoot: root});

  const r = await get(`/api/evidence/${FIXTURE_DIGEST}`);
  assert.equal(r.status, 200);
  const returned = Buffer.from(r.body);
  assert.ok(returned.equals(source), 'returned bytes must match stored bytes');
  assert.equal(sha256(returned), FIXTURE_DIGEST, 'returned bytes must hash to the requested digest');
  assert.ok(r.headers.get('content-type')?.startsWith('application/json'), 'content-type must be application/json');
  assert.equal(r.headers.get('cache-control'), 'no-store', 'must not be cached');
});

test('success: content-length matches the served byte count', async t => {
  const root = await tempDir(t, 'root');
  const {readFile} = await import('node:fs/promises');
  const source = await readFile(FIXTURE_FILE);
  await writeFile(join(root, `${FIXTURE_DIGEST}.json`), source);
  const {get} = await fixture(t, {evidenceRoot: root});

  const r = await get(`/api/evidence/${FIXTURE_DIGEST}`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-length'), String(source.length));
});

// ── Unconfigured store ────────────────────────────────────────────────────────

test('no evidenceRoot: returns 404 (store not configured)', async t => {
  const {get} = await fixture(t);  // evidenceRoot = null
  const r = await get(`/api/evidence/${FIXTURE_DIGEST}`);
  assert.equal(r.status, 404);
  // Must not expose the absence of configuration as a 500
  assert.ok(typeof r.body.error === 'string');
});

// ── Digest validation ─────────────────────────────────────────────────────────

test('malformed digest (uppercase) returns 400', async t => {
  const root = await tempDir(t, 'root');
  const {get} = await fixture(t, {evidenceRoot: root});
  const r = await get(`/api/evidence/${FIXTURE_DIGEST.toUpperCase()}`);
  assert.equal(r.status, 400);
});

test('short digest returns 400', async t => {
  const root = await tempDir(t, 'root');
  const {get} = await fixture(t, {evidenceRoot: root});
  const r = await get(`/api/evidence/${FIXTURE_DIGEST.slice(0, 63)}`);
  assert.equal(r.status, 400);
});

test('path traversal in digest position returns 404 (route does not match)', async t => {
  const root = await tempDir(t, 'root');
  const {get} = await fixture(t, {evidenceRoot: root});
  // The router only matches 64 hex characters; a traversal segment does not match.
  const r = await get('/api/evidence/../config');
  assert.equal(r.status, 404);
});

// ── Not found ─────────────────────────────────────────────────────────────────

test('valid digest with no stored file returns 404', async t => {
  const root = await tempDir(t, 'root');
  const {get} = await fixture(t, {evidenceRoot: root});
  const r = await get(`/api/evidence/${FIXTURE_DIGEST}`);
  assert.equal(r.status, 404);
});

// ── Integrity check ───────────────────────────────────────────────────────────

test('tampered file (flipped byte) returns 422 without echoing evidenceRoot or file content', async t => {
  const root = await tempDir(t, 'root');
  const {readFile} = await import('node:fs/promises');
  const bytes = await readFile(FIXTURE_FILE);
  bytes[50] ^= 0x01;
  await writeFile(join(root, `${FIXTURE_DIGEST}.json`), bytes);
  const {get} = await fixture(t, {evidenceRoot: root});
  const r = await get(`/api/evidence/${FIXTURE_DIGEST}`);
  assert.equal(r.status, 422);
  const body = JSON.stringify(r.body);
  assert.ok(!body.includes(root), 'evidenceRoot must not appear in error response');
});

// ── Oversized file ────────────────────────────────────────────────────────────

test('oversized file returns 422', async t => {
  const root = await tempDir(t, 'root');
  const oversized = Buffer.alloc(MAX_EVIDENCE_BYTES + 1, 0x20);
  const digest = await storeFile(root, oversized);
  const {get} = await fixture(t, {evidenceRoot: root});
  const r = await get(`/api/evidence/${digest}`);
  assert.equal(r.status, 422);
});

// ── Symlink rejection ─────────────────────────────────────────────────────────

test('symlink to evidence file is rejected with 422', async t => {
  const root = await tempDir(t, 'root');
  const outside = await tempDir(t, 'outside');
  const {readFile} = await import('node:fs/promises');
  const source = await readFile(FIXTURE_FILE);
  await writeFile(join(outside, `${FIXTURE_DIGEST}.json`), source);
  try {
    await symlink(join(outside, `${FIXTURE_DIGEST}.json`), join(root, `${FIXTURE_DIGEST}.json`), 'file');
  } catch (e) {
    if (e.code === 'EPERM' || e.code === 'EACCES') { t.skip('symlink creation not permitted'); return; }
    throw e;
  }
  const {get} = await fixture(t, {evidenceRoot: root});
  const r = await get(`/api/evidence/${FIXTURE_DIGEST}`);
  assert.equal(r.status, 422);
});

// ── Schema validation ─────────────────────────────────────────────────────────

test('valid bytes that are not v1 evidence shape return 422', async t => {
  const root = await tempDir(t, 'root');
  const invalid = Buffer.from(JSON.stringify({hello: 'world'}));
  const digest = await storeFile(root, invalid);
  const {get} = await fixture(t, {evidenceRoot: root});
  const r = await get(`/api/evidence/${digest}`);
  assert.equal(r.status, 422);
});

test('malformed JSON file returns 422 without echoing file content', async t => {
  const root = await tempDir(t, 'root');
  const invalid = Buffer.from('not json: private-marker');
  const digest = await storeFile(root, invalid);
  const {get} = await fixture(t, {evidenceRoot: root});
  const r = await get(`/api/evidence/${digest}`);
  assert.equal(r.status, 422);
  assert.ok(!JSON.stringify(r.body).includes('private-marker'), 'file content must not appear in error response');
});

// ── Origin enforcement ────────────────────────────────────────────────────────

test('cross-origin request is rejected with 403 regardless of digest validity', async t => {
  const root = await tempDir(t, 'root');
  const {readFile} = await import('node:fs/promises');
  const source = await readFile(FIXTURE_FILE);
  await writeFile(join(root, `${FIXTURE_DIGEST}.json`), source);
  const {get} = await fixture(t, {evidenceRoot: root});
  const r = await get(`/api/evidence/${FIXTURE_DIGEST}`, {requestOrigin: 'https://evil.example'});
  assert.equal(r.status, 403);
});
