# Settlement Evidence Retention, Backup, and Recovery Procedures

This document defines retention, backup, restore, deletion, ownership, and recovery responsibilities for committed v1 settlement evidence packages (`<sha256>.json`).

It complements [EVIDENCE_EXPORT.md](EVIDENCE_EXPORT.md) (read-only single-digest export) and [BACKUP_RESTORE.md](BACKUP_RESTORE.md) (local SQLite backend database backup).

## 1. Ownership and Recovery Responsibilities

| Asset / Layer | Owner | Recovery Responsibility |
|---|---|---|
| On-chain commitment (`Market.evidence`) | Soroban contract (public ledger) | Immutable 32-byte SHA-256 digest on Stellar. Cannot be edited or deleted once settled; cannot reconstruct lost off-chain JSON bytes. |
| Primary evidence root (`EVIDENCE_DIR` / `service/evidence/`) | Settlement operator / resolver | Maintain writable worker storage (`0700` dir, `0600` files), back up committed `<digest>.json` packages off-host, and run periodic restore drills. |
| Off-host evidence backups | Settlement operator / resolver | Store byte-identical copies of `<digest>.json` packages in separate backup media and verify SHA-256 integrity before and after restore. |
| Exported / publicly shared copies | Recipients / public mirrors | Independently verify received bytes against `Market.evidence` (via `sha256sum` or the in-browser verifier); operator does not control third-party copies. |

> [!IMPORTANT]
> Only the 32-byte SHA-256 digest is stored on-chain. If both the worker's primary evidence root and all operator backups lose `<digest>.json`, the package **cannot** be recovered from the Stellar ledger.

## 2. Public Evidence vs. Secrets Classification

Operator procedures and backup storage must strictly separate committed settlement evidence from secrets:

- **Public evidence (`public_evidence`)**:
  - Committed v1 settlement evidence JSON files (`version`, `contractId`, `marketId`, `question`, `closesAt`, `observations`, `decision`) whose SHA-256 equals `Market.evidence`.
  - Intended for public auditability and local verification by market participants.
  - Never re-serialize, reformat, or edit in place; any byte change breaks the SHA-256 commitment.
- **Secrets (`secret`) — NEVER stored in evidence packages or evidence backups**:
  - Resolver and operator Stellar secret keys (`RESOLVER_SECRET`, `OPERATOR_SECRET`).
  - External price/event provider API keys and webhook tokens.
  - Backend session secrets, cookie signing keys, and private user/wallet PII.
  - Store secrets in a dedicated secret manager or host environment outside `EVIDENCE_DIR` and outside evidence backup archives.

## 3. Retention Schedule

- **Active & Settlement Window**: Retain every committed `<digest>.json` package in `EVIDENCE_DIR` and off-host backups from market settlement through the entire claim, refund, and post-settlement dispute/audit window.
- **Minimum Retention**: Retain committed evidence packages for at least **180 days** after final settlement or refund deadline (or longer if required by an active dispute or audit).
- **Testnet / Fixture Evidence**: Synthetic fixture evidence (such as `docs/smoke-evidence/`) may be pruned when a testnet deployment is retired, subject to the deletion caveats below.

## 4. Backup Procedure

Because `Market.evidence` commits to the exact bytes (`sha256(JSON.stringify(evidence))`), backups must preserve exact bytes without re-serialization:

1. Back up each committed `<digest>.json` to a separate backup directory or volume using `exportEvidence` / `backupEvidencePackage` (which verifies the digest, v1 schema, and regular-file constraints before writing via temp-file + `fsync` + hard-link).
2. Store backups on separate media or off-host storage with restricted write permissions.
3. Never open and re-save backed-up `.json` files in an editor.

## 5. Restore Procedure & Restore Drill

To verify backups are recoverable, run the automated restore drill (`npm run evidence:drill`) or call `runEvidenceRestoreDrill` from `service/evidence-retention.mjs`:

```sh
npm run evidence:drill
# or against a specific evidence root and digest:
node scripts/evidence-drill.mjs <digest> --root <evidence-dir>
```

The restore drill performs:

1. **Backup step**: Copies `<digest>.json` from the source root into an isolated backup directory, validating the 64-char hex digest, regular-file status (rejecting symlinks/junctions), 1 MiB size limit, SHA-256 match, and v1 shape.
2. **Retrieve by digest**: Calls `restoreEvidenceByDigest({backupDir, digest, restoreDir})` to retrieve `<digest>.json` into a clean target directory without overwriting existing files.
3. **Byte-for-byte verification**: Re-reads the restored file from disk, confirms its SHA-256 equals `<digest>`, and asserts the restored bytes are byte-for-byte identical to the original committed bytes.

On failure, `restoreEvidenceByDigest` and `runEvidenceRestoreDrill` throw `EvidenceExportError` or `EvidenceRestoreError` with an explicit error code (`INVALID_DIGEST`, `EVIDENCE_NOT_FOUND`, `DIGEST_MISMATCH`, `SYMLINK_REJECTED`, `OUTPUT_EXISTS`, `RESTORE_VERIFY_FAILED`) and leave no partial file in the restore target.

## 6. Deletion Policy & Publicly Shared Data Caveat

- **Local pruning**: After the retention period expires and no dispute is open, the operator may delete local copies from `EVIDENCE_DIR` and operator-controlled backups.
- **No deletion guarantee for publicly shared data**: Once an evidence package has been exported, published, or shared with market participants—or its SHA-256 digest has been committed to the public Stellar ledger—**deletion of publicly shared copies cannot be guaranteed or enforced**. Operators must never promise complete erasure of publicly shared evidence or on-chain commitments.
