// Operator restore drill: backs up one committed evidence package and restores it by digest,
// verifying byte-for-byte integrity.
// Usage: node scripts/evidence-drill.mjs [<digest>] [--root <dir>]
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { EvidenceExportError, EvidenceRestoreError, runEvidenceRestoreDrill } from '../service/evidence-retention.mjs';

const DEFAULT_FIXTURE_DIGEST = '7a52df7e56ccf05cef40ec4f8e2958f779b24824855a82091731e7d7a4360051';
const defaultFixtureRoot = fileURLToPath(new URL('../docs/smoke-evidence/', import.meta.url));

function failWith(code, message) {
  console.error(`evidence:drill failed [${code}]: ${message}`);
  process.exitCode = 1;
}

let args;
try {
  args = parseArgs({
    strict: true,
    allowPositionals: true,
    options: {root: {type: 'string'}, help: {type: 'boolean', short: 'h'}},
  });
} catch (error) {
  failWith('USAGE', error.message);
}

if (args?.values.help) {
  console.log('Usage: npm run evidence:drill -- [<digest>] [--root <dir>]');
} else if (args) {
  const digest = args.positionals[0] || DEFAULT_FIXTURE_DIGEST;
  const root = args.values.root ?? (process.env.EVIDENCE_DIR || defaultFixtureRoot);
  const workDir = await mkdtemp(join(tmpdir(), 'revmarket-evidence-drill-'));
  try {
    const sourceBytes = await readFile(join(root, `${digest}.json`)).catch(() => null);
    const result = await runEvidenceRestoreDrill({
      root,
      digest,
      workDir,
      expectedBytes: sourceBytes,
    });
    console.log(JSON.stringify(result));
  } catch (error) {
    if (error instanceof EvidenceExportError || error instanceof EvidenceRestoreError) {
      failWith(error.code, error.message);
    } else {
      failWith(error.code ? `IO_${error.code}` : 'UNEXPECTED', error.message);
    }
  } finally {
    await rm(workDir, {recursive: true, force: true});
  }
}
