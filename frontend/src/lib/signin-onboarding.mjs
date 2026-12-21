// Pure helpers and point-of-use disclosures explaining the difference between
// wallet connection, transaction signatures, and optional backend profile sessions.
// Reading or expanding these disclosures never requests a wallet signature.

export const AUTH_CONCEPT_DISTINCTIONS = Object.freeze([
  Object.freeze({
    id: 'wallet-connection',
    title: 'Wallet connection (Freighter)',
    summary:
      'Shares your public Stellar address so the app can read your on-chain positions and build transactions. Connecting does not spend funds, sign transactions, or start a backend session.',
  }),
  Object.freeze({
    id: 'transaction-signature',
    title: 'Transaction signature (Freighter)',
    summary:
      'Approves a single Stellar Testnet transaction (staking, claiming, or creating a market) after you review it in Freighter. Submitted to the network; works without any backend profile session.',
  }),
  Object.freeze({
    id: 'backend-session',
    title: 'Backend profile session (optional off-chain sign-in)',
    summary:
      'Uses a signed challenge message (not a transaction) to issue an HttpOnly session cookie for off-chain backend features. Never authorizes spending or on-chain transactions; declining or letting it expire never blocks public browsing or wallet transactions.',
  }),
]);

export const FEATURE_SESSION_DISCLOSURES = Object.freeze({
  activity: Object.freeze({
    feature: 'activity',
    title: 'Off-chain activity profile',
    whyNeeded:
      'Verifies you control the connected wallet address before reading or recording private app-reported activity.',
    whatItStores:
      'An HttpOnly session cookie, your wallet-scoped profile record, and app-reported action entries (action type and transaction hash) in the local backend.',
    withoutSession:
      'Public market browsing, on-chain position reading, and Freighter wallet transactions continue to work.',
    requestsSignatureOnRead: false,
  }),
  drafts: Object.freeze({
    feature: 'drafts',
    title: 'Market drafts, AI assist, and artwork pinning',
    whyNeeded:
      'Associates saved proposal revisions, review submissions, AI assist requests, and pinned artwork with your wallet.',
    whatItStores:
      'An HttpOnly session cookie, draft revisions, rule fields, submission/withdrawal audit events, and pinned image metadata in the local backend.',
    withoutSession:
      'Public market browsing and direct on-chain market creation ("Create on testnet" via Freighter transaction signature) continue to work without a draft session (except backend artwork pinning).',
    requestsSignatureOnRead: false,
  }),
  review: Object.freeze({
    feature: 'review',
    title: 'Reviewer queue and decisions',
    whyNeeded:
      'Proves your wallet holds active reviewer or queue-reader authorization before loading submitted drafts or recording a review decision.',
    whatItStores:
      'An HttpOnly session cookie and your recorded review decision, reason, target revision ID, and approval expiry.',
    withoutSession:
      'Public market browsing and Freighter wallet transactions continue to work; reviewer-only queue endpoints remain locked until signed in.',
    requestsSignatureOnRead: false,
  }),
  session: Object.freeze({
    feature: 'session',
    title: 'Wallet-scoped backend session',
    whyNeeded:
      'Establishes a short-lived off-chain session for the connected Freighter address without touching on-chain funds.',
    whatItStores:
      'An HttpOnly session cookie bound to your Stellar public address and expiry timestamp in the local backend.',
    withoutSession:
      'Public market browsing and Freighter wallet transactions continue to work; only off-chain backend features pause until you sign in.',
    requestsSignatureOnRead: false,
  }),
  admin: Object.freeze({
    feature: 'admin',
    title: 'Super-admin reviewer management',
    whyNeeded:
      'Verifies your wallet is on the server-side super-admin allowlist before listing or updating reviewer permissions.',
    whatItStores:
      'An HttpOnly session cookie and reviewer add/revoke audit entries in the local backend.',
    withoutSession:
      'Public market browsing and Freighter wallet transactions continue to work; admin controls remain disabled.',
    requestsSignatureOnRead: false,
  }),
});

export function getSessionHelpForFeature(feature) {
  if (typeof feature !== 'string' || !Object.hasOwn(FEATURE_SESSION_DISCLOSURES, feature)) {
    throw new Error(`Unknown session onboarding feature: ${String(feature)}`);
  }
  return {
    ...FEATURE_SESSION_DISCLOSURES[feature],
    distinctions: AUTH_CONCEPT_DISTINCTIONS,
  };
}

export function describeSessionDeclineOrExpiry({feature, reason = 'declined'} = {}) {
  const help = getSessionHelpForFeature(feature);
  if (reason !== 'declined' && reason !== 'expired') {
    throw new Error(`Unsupported session status reason: ${String(reason)}`);
  }
  const verb = reason === 'expired' ? 'expired' : 'was declined';
  return `${help.title} session ${verb}. No off-chain changes were saved. ${help.withoutSession}`;
}
