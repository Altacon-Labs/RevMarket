import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  EVIDENCE_RETENTION_POLICY,
  EvidenceExportError,
  EvidenceRestoreError,
  backupEvidencePackage,
  classifyEvidenceAsset,
  restoreEvidenceByDigest,
  runEvidenceRestoreDrill,
} from '../service/evidence-retention.mjs';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const FIXTURE_DIGEST = '7a52df7e56ccf05cef40ec4f8e2958f779b24824855a82091731e7d7a4360051';
const FIXTURE_FILE = join(repoRoot, 'docs', 'smoke-evidence', `${FIXTURE_DIGEST}.json`);

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

async function tempDir(t, label) {
  const dir = await mkdtemp(join(tmpdir(), `revmarket-retention-${label}-`));
  t.after(() => rm(dir, {recursive: true, force: true}));
  return dir;
}

test('restore drill backs up, retrieves by digest, and verifies unchanged bytes', async t => {
  const root = await tempDir(t, 'root');
  const workDir = await tempDir(t, 'drill');
  const sourceBytes = await readFile(FIXTURE_FILE);
  await writeFile(join(root, `${FIXTURE_DIGEST}.json`), sourceBytes);

  const report = await runEvidenceRestoreDrill({
    root,
    digest: FIXTURE_DIGEST,
    workDir,
    expectedBytes: sourceBytes,
  });

  assert.equal(report.ok, true);
  assert.equal(report.digest, FIXTURE_DIGEST);
  assert.equal(report.bytes, sourceBytes.length);
  assert.equal(report.byteIdentical, true);
  assert.equal(report.sha256Verified, true);

  const restoredBytes = await readFile(report.restoredFile);
  assert.ok(restoredBytes.equals(sourceBytes));
  assert.equal(sha256(restoredBytes), FIXTURE_DIGEST);
});

test('restore by digest rejects missing, corrupted, invalid, and overwriting targets explicitly', async t => {
  const root = await tempDir(t, 'root');
  const backupDir = await tempDir(t, 'backup');
  const restoreDir = await tempDir(t, 'restore');
  const sourceBytes = await readFile(FIXTURE_FILE);
  await writeFile(join(root, `${FIXTURE_DIGEST}.json`), sourceBytes);

  await backupEvidencePackage({root, digest: FIXTURE_DIGEST, backupDir});

  // 1. Missing digest fails with EVIDENCE_NOT_FOUND
  const missingDigest = 'a'.repeat(64);
  await assert.rejects(
    restoreEvidenceByDigest({backupDir, digest: missingDigest, restoreDir}),
    err => err instanceof EvidenceExportError && err.code === 'EVIDENCE_NOT_FOUND',
  );

  // 2. Invalid digest fails with INVALID_DIGEST
  await assert.rejects(
    restoreEvidenceByDigest({backupDir, digest: 'not-a-digest', restoreDir}),
    err => err instanceof EvidenceExportError && err.code === 'INVALID_DIGEST',
  );

  // 3. Corrupted byte in backup fails with DIGEST_MISMATCH
  const corruptedDir = await tempDir(t, 'corrupted');
  const corrupted = Buffer.from(sourceBytes);
  corrupted[10] ^= 0x01;
  await writeFile(join(corruptedDir, `${FIXTURE_DIGEST}.json`), corrupted);
  await assert.rejects(
    restoreEvidenceByDigest({backupDir: corruptedDir, digest: FIXTURE_DIGEST, restoreDir}),
    err => err instanceof EvidenceExportError && err.code === 'DIGEST_MISMATCH',
  );

  // 4. Successful restore followed by duplicate restore refuses overwrite (OUTPUT_EXISTS)
  const restored = await restoreEvidenceByDigest({backupDir, digest: FIXTURE_DIGEST, restoreDir});
  assert.equal(restored.sha256Verified, true);
  await assert.rejects(
    restoreEvidenceByDigest({backupDir, digest: FIXTURE_DIGEST, restoreDir}),
    err => err instanceof EvidenceExportError && err.code === 'OUTPUT_EXISTS',
  );

  // 5. Expected bytes mismatch fails explicitly with RESTORE_VERIFY_FAILED
  const drillWork = await tempDir(t, 'drill-mismatch');
  await assert.rejects(
    runEvidenceRestoreDrill({
      root,
      digest: FIXTURE_DIGEST,
      workDir: drillWork,
      expectedBytes: Buffer.from('wrong-bytes'),
    }),
    err => err instanceof EvidenceRestoreError && err.code === 'RESTORE_VERIFY_FAILED',
  );

  // 6. Symlink in backup directory is rejected explicitly
  const symDir = await tempDir(t, 'sym');
  try {
    await symlink(join(backupDir, `${FIXTURE_DIGEST}.json`), join(symDir, `${FIXTURE_DIGEST}.json`));
    await assert.rejects(
      restoreEvidenceByDigest({backupDir: symDir, digest: FIXTURE_DIGEST, restoreDir: await tempDir(t, 'sym-out')}),
      err => err instanceof EvidenceExportError && err.code === 'SYMLINK_REJECTED',
    );
  } catch (e) {
    if (e.code !== 'EPERM' && e.code !== 'EACCES') throw e;
  }
});

test('policy distinguishes public evidence from secrets and avoids promising deletion of publicly shared data', async () => {
  assert.equal(EVIDENCE_RETENTION_POLICY.publicDataClass, 'public_evidence');
  assert.equal(EVIDENCE_RETENTION_POLICY.secretDataClass, 'secret');
  assert.equal(EVIDENCE_RETENTION_POLICY.publicDeletionGuaranteed, false);
  assert.match(EVIDENCE_RETENTION_POLICY.deletionCaveat, /cannot be guaranteed deleted/i);

  assert.equal(classifyEvidenceAsset('RESOLVER_SECRET').classification, 'secret');
  assert.equal(classifyEvidenceAsset('RESOLVER_SECRET').includeInEvidenceBackup, false);
  assert.equal(classifyEvidenceAsset('PROVIDER_API_KEYS').classification, 'secret');
  assert.equal(classifyEvidenceAsset('v1_settlement_evidence').classification, 'public_evidence');
  assert.equal(classifyEvidenceAsset('v1_settlement_evidence').includeInEvidenceBackup, true);

  assert.throws(
    () => classifyEvidenceAsset(''),
    err => err instanceof EvidenceRestoreError && err.code === 'INVALID_ARGUMENT',
  );

  const doc = await readFile(join(repoRoot, 'docs', 'EVIDENCE_RETENTION_BACKUP.md'), 'utf8');
  for (const heading of [
    'Ownership and Recovery Responsibilities',
    'Public Evidence vs. Secrets Classification',
    'Retention Schedule',
    'Backup Procedure',
    'Restore Procedure & Restore Drill',
    'Deletion Policy & Publicly Shared Data Caveat',
  ]) {
    assert.ok(doc.includes(heading), `missing section in EVIDENCE_RETENTION_BACKUP.md: ${heading}`);
  }
  assert.match(doc, /deletion of publicly shared copies cannot be guaranteed/i);
});
