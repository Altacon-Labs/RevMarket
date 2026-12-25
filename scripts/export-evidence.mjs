// Operator command: copy the exact stored evidence bytes for one recorded digest into an existing directory.
// Usage: node scripts/export-evidence.mjs <digest> --out <dir> [--root <dir>] [--v2]
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { exportEvidence, exportEvidenceV2, EvidenceExportError } from '../service/evidence-export.mjs';

const usage = 'Usage: npm run evidence:export -- <digest> --out <dir> [--root <dir>] [--v2]\n'
  + 'The evidence root is --root, then EVIDENCE_DIR, then service/evidence/. The output directory must already exist.\n'
  + '--v2 selects the revmarket.evidence.v2 export path; omit it for v1 (default).';
const defaultRoot = fileURLToPath(new URL('../service/evidence/', import.meta.url));

function failWith(code, message) {
  console.error(`evidence:export failed [${code}]: ${message}`);
  process.exitCode = 1;
}

let args;
try {
  args = parseArgs({
    strict: true,
    allowPositionals: true,
    tokens: true,
    options: {out: {type: 'string'}, root: {type: 'string'}, v2: {type: 'boolean'}, help: {type: 'boolean', short: 'h'}},
  });
  const seen = new Set();
  for (const token of args.tokens) {
    if (token.kind !== 'option') continue;
    if (seen.has(token.name)) throw new Error(`--${token.name} was given more than once`);
    seen.add(token.name);
  }
} catch (e) {
  args = undefined;
  failWith('USAGE', `${e.message}\n${usage}`);
}

if (args?.values.help) {
  console.log(usage);
} else if (args) {
  const {positionals, values} = args;
  if (positionals.length !== 1) failWith('USAGE', `expected exactly one digest argument\n${usage}`);
  else if (!values.out) failWith('USAGE', `--out <dir> is required\n${usage}`);
  else {
    try {
      const root = values.root ?? (process.env.EVIDENCE_DIR || defaultRoot);
      const exportFn = values.v2 ? exportEvidenceV2 : exportEvidence;
      const result = await exportFn({root, digest: positionals[0], out: values.out});
      console.log(JSON.stringify(result));
    } catch (e) {
      if (e instanceof EvidenceExportError) failWith(e.code, e.message);
      else failWith(e.code ? `IO_${e.code}` : 'UNEXPECTED', e.message);
    }
  }
}
