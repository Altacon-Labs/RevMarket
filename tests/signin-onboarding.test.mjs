import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';

import {
  AUTH_CONCEPT_DISTINCTIONS,
  FEATURE_SESSION_DISCLOSURES,
  describeSessionDeclineOrExpiry,
  getSessionHelpForFeature,
} from '../frontend/src/lib/signin-onboarding.mjs';

test('every feature disclosure states why a session is needed, what it stores, and never requests a signature to read help', () => {
  const features = Object.keys(FEATURE_SESSION_DISCLOSURES);
  assert.deepEqual(features.sort(), ['activity', 'admin', 'drafts', 'review', 'session']);

  for (const feature of features) {
    const help = getSessionHelpForFeature(feature);
    assert.equal(help.feature, feature);
    assert.equal(help.requestsSignatureOnRead, false);
    assert.ok(help.whyNeeded.length > 20, `${feature} must explain why a session is needed`);
    assert.ok(help.whatItStores.length > 20, `${feature} must explain what it stores`);
    assert.match(help.withoutSession, /public market browsing/i);
    assert.match(help.withoutSession, /wallet transactions|Freighter/i);
    assert.equal(help.distinctions, AUTH_CONCEPT_DISTINCTIONS);
  }

  assert.deepEqual(
    AUTH_CONCEPT_DISTINCTIONS.map(item => item.id),
    ['wallet-connection', 'transaction-signature', 'backend-session'],
  );
});

test('unknown features and invalid decline/expiry reasons fail with explicit errors', () => {
  for (const badFeature of ['unknown', '', null, undefined, 123]) {
    assert.throws(
      () => getSessionHelpForFeature(badFeature),
      /Unknown session onboarding feature/,
    );
  }

  assert.throws(
    () => describeSessionDeclineOrExpiry({feature: 'activity', reason: 'timeout'}),
    /Unsupported session status reason/,
  );

  assert.match(
    describeSessionDeclineOrExpiry({feature: 'drafts', reason: 'declined'}),
    /was declined.*No off-chain changes were saved/i,
  );
  assert.match(
    describeSessionDeclineOrExpiry({feature: 'review', reason: 'expired'}),
    /expired.*No off-chain changes were saved/i,
  );
});

test('declining or expiring a backend session stays explicit and preserves public browsing and wallet transactions', () => {
  for (const feature of Object.keys(FEATURE_SESSION_DISCLOSURES)) {
    const declined = describeSessionDeclineOrExpiry({feature, reason: 'declined'});
    const expired = describeSessionDeclineOrExpiry({feature, reason: 'expired'});
    assert.match(declined, /No off-chain changes were saved/i);
    assert.match(expired, /No off-chain changes were saved/i);
    assert.match(declined, /Public market browsing/i);
    assert.match(expired, /Public market browsing/i);
  }
});

test('point-of-use surfaces wire SessionOnboardingHelp without requesting signatures on render', () => {
  const expectedWiring = [
    ['frontend/src/BackendPanel.jsx', 'activity'],
    ['frontend/src/components/ProfilePage.jsx', 'activity'],
    ['frontend/src/components/SettingsPage.jsx', 'session'],
    ['frontend/src/components/SettingsPage.jsx', 'admin'],
    ['frontend/src/components/CreateMarketModal.jsx', 'drafts'],
    ['frontend/src/components/CreatorReviewStatus.jsx', 'drafts'],
    ['frontend/src/components/ReviewerQueuePage.jsx', 'review'],
  ];

  for (const [relPath, feature] of expectedWiring) {
    const source = readFileSync(new URL(`../${relPath}`, import.meta.url), 'utf8');
    assert.match(source, /SessionOnboardingHelp/, `${relPath} must import/render SessionOnboardingHelp`);
    assert.match(
      source,
      new RegExp(`<SessionOnboardingHelp[^>]*feature="${feature}"`),
      `${relPath} must render SessionOnboardingHelp for feature="${feature}"`,
    );
  }

  const helpComponent = readFileSync(
    new URL('../frontend/src/components/SessionOnboardingHelp.jsx', import.meta.url),
    'utf8',
  );
  assert.doesNotMatch(helpComponent, /signInActivity|ensureActivitySession|signMessage/);
});
