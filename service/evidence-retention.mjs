// Retention policy metadata, backup, and restore-by-digest drill helpers for
// committed v1 settlement evidence packages.
import { createHash } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { EvidenceExportError, exportEvidence } from './evidence-export.mjs';

export const EVIDENCE_RETENTION_POLICY = Object.freeze({
  minimumRetentionDays: 180,
  publicDataClass: 'public_evidence',
  secretDataClass: 'secret',
  publicDeletionGuaranteed: false,
  excludedSecrets: Object.freeze([
    'RESOLVER_SECRET',
    'OPERATOR_SECRET',
    'PROVIDER_API_KEYS',
    'SESSION_SIGNING_SECRET',
  ]),
  deletionCaveat:
    'Local operator copies may be pruned after retention expiry, but publicly shared evidence packages and on-chain Market.evidence digests cannot be guaranteed deleted.',
});

export class EvidenceRestoreError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'EvidenceRestoreError';
    this.code = code;
  }
}

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

export function classifyEvidenceAsset(assetName) {
  if (typeof assetName !== 'string' || assetName.trim() === '') {
    throw new EvidenceRestoreError('INVALID_ARGUMENT', 'Asset name must be a non-empty string.');
  }
  const normalized = assetName.trim();
  if (EVIDENCE_RETENTION_POLICY.excludedSecrets.includes(normalized) || /secret|key|token|password/i.test(normalized)) {
    return {
      asset: normalized,
      classification: EVIDENCE_RETENTION_POLICY.secretDataClass,
      includeInEvidenceBackup: false,
    };
  }
  return {
    asset: normalized,
    classification: EVIDENCE_RETENTION_POLICY.publicDataClass,
    includeInEvidenceBackup: true,
    publicDeletionGuaranteed: EVIDENCE_RETENTION_POLICY.publicDeletionGuaranteed,
  };
}

export async function backupEvidencePackage({ root, digest, backupDir }) {
  if (!backupDir || typeof backupDir !== 'string') {
    throw new EvidenceRestoreError('INVALID_ARGUMENT', 'backupDir must be a non-empty directory path.');
  }
  return exportEvidence({ root, digest, out: backupDir });
}

export async function restoreEvidenceByDigest({ backupDir, digest, restoreDir }) {
  if (!backupDir || typeof backupDir !== 'string') {
    throw new EvidenceRestoreError('INVALID_ARGUMENT', 'backupDir must be a non-empty directory path.');
  }
  if (!restoreDir || typeof restoreDir !== 'string') {
    throw new EvidenceRestoreError('INVALID_ARGUMENT', 'restoreDir must be a non-empty directory path.');
  }
  const exported = await exportEvidence({ root: backupDir, digest, out: restoreDir });
  const restoredBytes = await readFile(exported.outFile);
  const actualDigest = sha256(restoredBytes);
  if (actualDigest !== digest) {
    throw new EvidenceRestoreError(
      'RESTORE_VERIFY_FAILED',
      `Restored evidence file hashed to ${actualDigest}, expected ${digest}.`,
    );
  }
  return {
    digest: exported.digest,
    bytes: restoredBytes.length,
    restoredFile: exported.outFile,
    contractId: exported.contractId,
    marketId: exported.marketId,
    sha256Verified: true,
  };
}

export async function runEvidenceRestoreDrill({ root, digest, workDir, expectedBytes = null }) {
  if (!workDir || typeof workDir !== 'string') {
    throw new EvidenceRestoreError('INVALID_ARGUMENT', 'workDir must be a non-empty directory path.');
  }
  const backupDir = join(workDir, 'backup');
  const restoreDir = join(workDir, 'restore');
  await mkdir(backupDir, { recursive: true });
  await mkdir(restoreDir, { recursive: true });

  const backup = await backupEvidencePackage({ root, digest, backupDir });
  const restored = await restoreEvidenceByDigest({ backupDir, digest, restoreDir });

  const backupBytes = await readFile(backup.outFile);
  const restoredBytes = await readFile(restored.restoredFile);
  const byteIdentical = restoredBytes.equals(backupBytes);
  if (!byteIdentical) {
    throw new EvidenceRestoreError(
      'RESTORE_VERIFY_FAILED',
      `Restored bytes for ${digest} do not match backup bytes.`,
    );
  }
  if (expectedBytes !== null) {
    const expectedBuffer = Buffer.isBuffer(expectedBytes) ? expectedBytes : Buffer.from(expectedBytes);
    if (!restoredBytes.equals(expectedBuffer)) {
      throw new EvidenceRestoreError(
        'RESTORE_VERIFY_FAILED',
        `Restored bytes for ${digest} do not match expected source bytes.`,
      );
    }
  }

  return {
    ok: true,
    digest,
    bytes: restored.bytes,
    byteIdentical: true,
    sha256Verified: true,
    backupFile: backup.outFile,
    restoredFile: restored.restoredFile,
    contractId: restored.contractId,
    marketId: restored.marketId,
  };
}

export { EvidenceExportError };
