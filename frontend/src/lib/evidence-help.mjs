// Plain-language explanation of what local settlement evidence verification proves
// and what it cannot prove. Shared by the verifier panel and public help page so the
// guidance stays consistent and remains available without a wallet or backend login.

export const EVIDENCE_VERIFICATION_HEADING = 'What evidence verification proves (and does not prove)';

export const EVIDENCE_VERIFICATION_SUMMARY =
  'A matching SHA-256 digest proves byte commitment only: the file is byte-for-byte identical to the commitment recorded on chain. It does not prove that the recorded outcome is true or that the sources are honest or independent.';

export const EVIDENCE_VERIFICATION_ACCESS_NOTE =
  'This help and local digest verification work without connecting a wallet or signing in to the backend.';

export const EVIDENCE_VERIFICATION_CONCEPTS = Object.freeze([
  Object.freeze({
    id: 'digest-integrity',
    title: 'Digest integrity (byte commitment only)',
    body: 'Checks that the exact file bytes hash to the on-chain SHA-256 digest. Any single-byte edit, whitespace change, or re-serialization breaks the match. A match proves byte commitment only — nothing about whether the content is accurate.',
  }),
  Object.freeze({
    id: 'market-rules-binding',
    title: 'Market and rules binding',
    body: 'Checks that the fields inside the file match this market (contract ID, market ID, question, and close time for v1; plus network, rules digest, observation window, policy version, and timestamps for versioned v2 packages) so valid bytes from a different market cannot be substituted.',
  }),
  Object.freeze({
    id: 'provenance',
    title: 'Provenance (claimed sources)',
    body: 'Displays the source identifiers, URLs, and observation timestamps recorded inside the committed package. Local verification does not fetch those URLs, authenticate remote servers, or prove that multiple sources operated independently.',
  }),
  Object.freeze({
    id: 'factual-correctness',
    title: 'Factual correctness (out of scope)',
    body: 'Local verification cannot confirm that recorded observations are true, complete, unbiased, or free from resolver or provider error. Relying on a settled outcome still depends on the resolver, policy, and source quality.',
  }),
]);
