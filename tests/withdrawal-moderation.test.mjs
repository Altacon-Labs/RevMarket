import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {MemoryRouter} from 'react-router-dom';
import {createServer} from 'vite';
import {Keypair} from '@stellar/stellar-sdk';
import {createApi} from '../backend/app.mjs';
import {openStore} from '../backend/store.mjs';
import {getDraftActionAvailability} from '../frontend/src/lib/draft-workflow.mjs';
import {
  MODERATION_REASON_MAX_LENGTH,
  MODERATION_REASON_MIN_LENGTH,
  isDraftDeployed,
  isDraftWithdrawable,
  partitionDiscoveryMarkets,
  validateModerationPayload,
} from '../shared/lifecycle-moderation.mjs';

const origin = 'http://127.0.0.1:5173';
const frontendRoot = fileURLToPath(new URL('../frontend', import.meta.url));
const FIXTURE_DIGEST = '7a52df7e56ccf05cef40ec4f8e2958f779b24824855a82091731e7d7a4360051';
const FIXTURE_CONTRACT = 'CCRZ7JKPNKRLPJO5XWF5WBBDOIU3UXCNP3PDEQ3YHYV4CVDC6WTHZ323';

async function fixture(t, {superAdminWallets = []} = {}) {
  const db = openStore(':memory:');
  const server = createApi({db, appOrigin: origin, now: () => 1000, rateLimit: 1000, superAdminWallets, contractId: FIXTURE_CONTRACT});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => {server.close(resolve); server.closeAllConnections();});
    db.close();
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  async function call(path, {method = 'GET', body, cookie} = {}) {
    if (path.startsWith('/moderations')) path += (path.includes('?') ? '&' : '?') + 'contractId=' + FIXTURE_CONTRACT;
    if (path === '/admin/moderations' && body) body = {contractId: FIXTURE_CONTRACT, ...body};
    const headers = {Origin: origin};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (cookie) headers.Cookie = cookie;
    const response = await fetch(`${base}/api${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return {
      status: response.status,
      body: await response.json(),
      cookie: response.headers.get('set-cookie')?.split(';')[0] || null,
    };
  }
  async function login(key) {
    const challenge = await call('/auth/challenge', {method: 'POST', body: {wallet: key.publicKey()}});
    const verified = await call('/auth/verify', {
      method: 'POST',
      body: {
        id: challenge.body.id,
        signature: Buffer.from(key.signMessage(challenge.body.message)).toString('base64'),
      },
    });
    return verified.cookie;
  }
  return {db, call, login, serverPort: server.address().port};
}

function draftBody(overrides = {}) {
  return {
    question: 'Will ETH stay above $3,000 at close?',
    tradingClose: 2000,
    observationTime: 2060,
    resolutionDeadline: 88400,
    yesRule: 'ETH/USD spot is strictly above $3,000.',
    noRule: 'ETH/USD spot is at or below $3,000.',
    sources: ['https://api.coinbase.com/v2/prices/ETH-USD/spot'],
    unavailableDataRule: 'Resolves NO if source is unavailable.',
    ...overrides,
  };
}

test('shared lifecycle and moderation helpers enforce withdrawal, reason, and discovery boundaries', () => {
  assert.equal(isDraftWithdrawable('submitted'), true);
  assert.equal(isDraftWithdrawable('approved'), true);
  assert.equal(isDraftWithdrawable('draft'), false);
  assert.equal(isDraftWithdrawable('changes_requested'), false);
  assert.equal(isDraftWithdrawable('rejected'), false);
  assert.equal(isDraftWithdrawable('confirmed'), false);
  assert.equal(isDraftWithdrawable('deployed'), false);

  assert.equal(isDraftDeployed('confirmed'), true);
  assert.equal(isDraftDeployed('deployed'), true);
  assert.equal(isDraftDeployed('approved'), false);

  assert.deepEqual(
    validateModerationPayload({
      marketId: 42,
      status: 'hidden',
      reason: '  Misleading headline conflicts with resolution source.  ',
    }),
    {
      valid: true,
      marketId: 42,
      status: 'hidden',
      reason: 'Misleading headline conflicts with resolution source.',
      error: '',
    },
  );
  assert.equal(validateModerationPayload({marketId: 1, status: 'hidden', reason: 'a'.repeat(MODERATION_REASON_MIN_LENGTH)}).valid, true);
  assert.equal(validateModerationPayload({marketId: 1, status: 'hidden', reason: 'a'.repeat(MODERATION_REASON_MIN_LENGTH - 1)}).valid, false);
  assert.equal(validateModerationPayload({marketId: 1, status: 'hidden', reason: 'a'.repeat(MODERATION_REASON_MAX_LENGTH)}).valid, true);
  assert.equal(validateModerationPayload({marketId: 1, status: 'hidden', reason: 'a'.repeat(MODERATION_REASON_MAX_LENGTH + 1)}).valid, false);
  assert.equal(validateModerationPayload({marketId: -1, status: 'hidden', reason: 'Valid moderation reason'}).valid, false);
  assert.equal(validateModerationPayload({marketId: 1, status: 'deleted', reason: 'Valid moderation reason'}).valid, false);

  const {visibleMarkets, hiddenMarkets} = partitionDiscoveryMarkets(
    [{id: 1, question: 'A'}, {id: 2, question: 'B'}, {id: 3, question: 'C'}],
    [
      {marketId: 2, status: 'hidden', reason: 'Duplicate listing removed from browse views.'},
      {marketId: 3, status: 'restored', reason: 'Issue resolved after review.'},
    ],
  );
  assert.deepEqual(visibleMarkets.map(m => m.id), [1, 3]);
  assert.equal(hiddenMarkets.length, 1);
  assert.equal(hiddenMarkets[0].market.id, 2);

  for (const status of ['confirmed', 'deployed']) {
    const avail = getDraftActionAvailability(status);
    assert.equal(avail.canSave, false);
    assert.equal(avail.canSubmit, false);
    assert.equal(avail.canWithdraw, false);
    assert.match(avail.reason, /moderation/i);
    assert.match(avail.reason, /withdrawal is unavailable/i);
  }
});

test('POST /drafts/:id/withdraw allows unpublished submitted/approved drafts and blocks confirmed/deployed drafts explicitly', async t => {
  const admin = Keypair.random();
  const creator = Keypair.random();
  const other = Keypair.random();
  const f = await fixture(t, {superAdminWallets: [admin.publicKey()]});
  const ca = await f.login(admin);
  const cc = await f.login(creator);
  const co = await f.login(other);
  const reviewer = Keypair.random();
  const cr = await f.login(reviewer);
  assert.equal((await f.call('/admin/reviewers', {
    method: 'POST', cookie: ca, body: {wallet: reviewer.publicKey(), action: 'add'},
  })).status, 200);

  // Eligible unpublished submitted draft withdraws cleanly.
  const created = await f.call('/drafts', {method: 'POST', cookie: cc, body: draftBody()});
  const draftId = created.body.id;
  assert.equal((await f.call(`/drafts/${draftId}/submit`, {method: 'POST', cookie: cc, body: {}})).status, 200);
  // Non-owner and unauthenticated failures stay explicit.
  assert.equal((await f.call(`/drafts/${draftId}/withdraw`, {method: 'POST', cookie: co, body: {}})).status, 403);
  assert.equal((await f.call(`/drafts/${draftId}/withdraw`, {method: 'POST', body: {}})).status, 401);

  const withdrawn = await f.call(`/drafts/${draftId}/withdraw`, {method: 'POST', cookie: cc, body: {}});
  assert.equal(withdrawn.status, 200);
  assert.equal(withdrawn.body.status, 'draft');
  assert.equal(withdrawn.body.previousStatus, 'submitted');
  assert.equal(withdrawn.body.scope, 'off_chain_draft');

  // Withdrawing already-draft status fails explicitly with draft_not_withdrawable.
  const notWithdrawable = await f.call(`/drafts/${draftId}/withdraw`, {method: 'POST', cookie: cc, body: {}});
  assert.equal(notWithdrawable.status, 409);
  assert.equal(notWithdrawable.body.code, 'draft_not_withdrawable');

  // Approved unpublished draft with a pending publication intent can also withdraw,
  // returning the draft to editable status and invalidating the pending intent.
  const revUpdate = await f.call(`/drafts/${draftId}`, {
    method: 'PUT',
    cookie: cc,
    body: draftBody({
      expectedRevisionId: created.body.revisionId,
      category: 'crypto',
      equalityRule: 'Resolves NO if ETH/USD is exactly $3,000.',
      resolver: admin.publicKey(),
      policyVersion: 'v1',
      implementationVersion: 'legacy',
    }),
  });
  assert.equal(revUpdate.status, 200);
  assert.equal((await f.call(`/drafts/${draftId}/submit`, {method: 'POST', cookie: cc, body: {}})).status, 200);
  assert.equal((await f.call(`/drafts/${draftId}/review`, {
    method: 'POST',
    cookie: cr,
    body: {decision: 'approved', reason: 'Complete rules verified.', expectedRevisionId: revUpdate.body.revisionId},
  })).status, 200);
  const intentRes = await f.call(`/drafts/${draftId}/publication-intents`, {method: 'POST', cookie: cc, body: {}});
  assert.equal(intentRes.status, 201);
  assert.equal(intentRes.body.intent.status, 'pending');

  const withdrawnApproved = await f.call(`/drafts/${draftId}/withdraw`, {method: 'POST', cookie: cc, body: {}});
  assert.equal(withdrawnApproved.status, 200);
  assert.equal(withdrawnApproved.body.status, 'draft');
  assert.equal(withdrawnApproved.body.previousStatus, 'approved');
  const intentAfterWithdraw = await f.call(`/publication-intents/${intentRes.body.intent.id}`, {cookie: cc});
  assert.equal(intentAfterWithdraw.status, 200);
  assert.equal(intentAfterWithdraw.body.intent.status, 'invalidated');
  assert.equal(intentAfterWithdraw.body.intent.invalidatedReason, 'draft_withdrawn');

  // Confirmed and deployed drafts cannot be withdrawn; error explains moderation boundary.
  for (const terminalStatus of ['confirmed', 'deployed']) {
    f.db.prepare('UPDATE drafts SET status=? WHERE id=?').run(terminalStatus, draftId);
    const auditsBefore = f.db.prepare('SELECT COUNT(*) AS n FROM audit_events WHERE draft_id=?').get(draftId).n;
    const blocked = await f.call(`/drafts/${draftId}/withdraw`, {method: 'POST', cookie: cc, body: {}});
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.code, 'draft_already_deployed');
    assert.match(blocked.body.error, /confirmed deployment/i);
    assert.match(blocked.body.error, /discovery moderation/i);
    assert.equal(f.db.prepare('SELECT status FROM drafts WHERE id=?').get(draftId).status, terminalStatus);
    assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM audit_events WHERE draft_id=?').get(draftId).n, auditsBefore);
  }
});

test('discovery moderation hides/restores listings with stated reasons and leaves drafts and on-chain state semantics intact', async t => {
  const admin = Keypair.random();
  const creator = Keypair.random();
  const f = await fixture(t, {superAdminWallets: [admin.publicKey()]});
  const ca = await f.login(admin);
  const cc = await f.login(creator);

  // Create a deployed draft to prove moderation never mutates draft state.
  const created = await f.call('/drafts', {method: 'POST', cookie: cc, body: draftBody()});
  const draftId = created.body.id;
  f.db.prepare("UPDATE drafts SET status='deployed' WHERE id=?").run(draftId);

  // Auth guards
  assert.equal((await f.call('/admin/moderations', {
    method: 'POST', body: {marketId: 77, status: 'hidden', reason: 'Duplicate listing hidden from browse views.'},
  })).status, 401);
  assert.equal((await f.call('/admin/moderations', {
    method: 'POST', cookie: cc, body: {marketId: 77, status: 'hidden', reason: 'Duplicate listing hidden from browse views.'},
  })).status, 403);

  // Validation guards (no state written)
  for (const bad of [
    {marketId: -1, status: 'hidden', reason: 'Valid moderation reason'},
    {marketId: 77, status: 'cancelled', reason: 'Valid moderation reason'},
    {marketId: 77, status: 'hidden', reason: 'Too short'},
    {marketId: 77, status: 'hidden', reason: 'x'.repeat(MODERATION_REASON_MAX_LENGTH + 1)},
  ]) {
    assert.equal((await f.call('/admin/moderations', {method: 'POST', cookie: ca, body: bad})).status, 400);
  }
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM listing_moderations').get().n, 0);

  // Hide listing 77 with explicit reason.
  const hideRes = await f.call('/admin/moderations', {
    method: 'POST',
    cookie: ca,
    body: {marketId: 77, status: 'hidden', reason: 'Duplicate market listing; direct evidence link remains live.'},
  });
  assert.equal(hideRes.status, 200);
  assert.equal(hideRes.body.affectsOnChainState, false);
  assert.equal(hideRes.body.affectsClaims, false);
  assert.equal(hideRes.body.moderation.status, 'hidden');

  const publicList = await f.call('/moderations');
  assert.equal(publicList.status, 200);
  assert.equal(publicList.body.moderations.length, 1);
  assert.equal(publicList.body.moderations[0].marketId, 77);
  assert.equal(publicList.body.affectsOnChainState, false);
  assert.equal(publicList.body.affectsClaims, false);

  const direct = await f.call('/moderations/77');
  assert.equal(direct.status, 200);
  assert.equal(direct.body.moderation.reason, 'Duplicate market listing; direct evidence link remains live.');
  assert.equal(direct.body.affectsOnChainState, false);
  assert.equal(direct.body.affectsClaims, false);
  assert.equal((await f.call('/moderations/not-an-id')).status, 400);

  // Deployed draft remains untouched.
  assert.equal(f.db.prepare('SELECT status FROM drafts WHERE id=?').get(draftId).status, 'deployed');

  // Restore listing 77 -> removed from default active hidden list, retained in includeRestored & audit_events.
  const restoreRes = await f.call('/admin/moderations', {
    method: 'POST',
    cookie: ca,
    body: {marketId: 77, status: 'restored', reason: 'Verified distinct question; restored to discovery.'},
  });
  assert.equal(restoreRes.status, 200);
  assert.equal((await f.call('/moderations')).body.moderations.length, 0);
  assert.equal((await f.call('/moderations?includeRestored=true')).body.moderations.length, 1);

  const audits = f.db.prepare("SELECT detail_json FROM audit_events WHERE action='listing_moderated' ORDER BY id ASC").all();
  assert.equal(audits.length, 2);
  assert.equal(JSON.parse(audits[0].detail_json).status, 'hidden');
  assert.equal(JSON.parse(audits[1].detail_json).previousStatus, 'hidden');
  assert.equal(JSON.parse(audits[1].detail_json).affectsClaims, false);
});

test('schema migration v5 to v7 creates scoped listing_moderations cleanly', () => {
  const dir = mkdtempSync(join(tmpdir(), 'revmarket-mod-mig-'));
  try {
    const file = join(dir, 'legacy.sqlite');
    const db = openStore(file);
    db.close();

    const raw = new DatabaseSync(file);
    raw.exec(`
      BEGIN;
      DROP TABLE listing_moderations;
      DROP TABLE listing_moderations_legacy;
      ALTER TABLE review_decisions DROP COLUMN reason_category;
      PRAGMA user_version=5;
      COMMIT;
    `);
    raw.close();

    const migrated = openStore(file);
    try {
      assert.equal(migrated.prepare('PRAGMA user_version').get().user_version, 7);
      assert.ok(
        migrated.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='listing_moderations'").get(),
      );
    } finally {
      migrated.close();
    }
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('moderated market detail stays directly viewable for evidence and claims with exit reason', async t => {
  const server = await createServer({
    root: frontendRoot,
    logLevel: 'silent',
    appType: 'custom',
    server: {middlewareMode: true},
  });
  t.after(() => server.close());

  const {default: MarketDetailPage} = await server.ssrLoadModule('/src/components/MarketDetailPage.jsx');
  const settledMarket = {
    id: 996,
    question: 'Moderated settled market fixture',
    kind: 'Event',
    asset: null,
    threshold: 0n,
    closes_at: 1793201196n,
    deadline: 1793204796n,
    status: 2,
    yes_pool: 31_000_000_000n,
    no_pool: 49_000_000_000n,
    outcome: 1,
    confidence: 9900,
    evidence: Uint8Array.from(Buffer.from(FIXTURE_DIGEST, 'hex')),
  };
  const html = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      {initialEntries: [{pathname: '/event/moderated-fixture', hash: '#996', search: ''}]},
      React.createElement(MarketDetailPage, {
        markets: [settledMarket],
        positions: {996: {side: 1, amount: 10_000_000n, claimed: false}},
        address: 'GCLAIMANT',
        authenticated: true,
        now: 1793204800,
        contractId: FIXTURE_CONTRACT,
        moderations: [{
          marketId: 996,
          status: 'hidden',
          reason: 'Hidden from browse views due to duplicate wording.',
        }],
      }),
    ),
  );

  assert.match(html, /data-testid="listing-moderation-notice"/);
  assert.match(html, /Hidden from discovery \(moderation\)/);
  assert.match(html, /Hidden from browse views due to duplicate wording\./);
  assert.match(html, /Exit to markets/);
  assert.match(html, /does not cancel the contract/i);
  assert.match(html, /SETTLEMENT EVIDENCE/);
  assert.match(html, new RegExp(FIXTURE_DIGEST));
  assert.match(html, /Claim payout/);

  // Restored listings do not display the hidden-from-discovery banner, and admin controls render explicitly.
  const {default: ListingModerationControls} = await server.ssrLoadModule('/src/components/ListingModerationControls.jsx');
  const hideFormHtml = renderToStaticMarkup(React.createElement(ListingModerationControls, {
    marketId: 996,
    contractId: FIXTURE_CONTRACT,
    hidden: false,
    onChanged: () => {},
  }));
  assert.match(hideFormHtml, /Discovery moderation/);
  assert.match(hideFormHtml, /Hide from discovery/);
  assert.match(hideFormHtml, /disabled=""/);

  const restoreFormHtml = renderToStaticMarkup(React.createElement(ListingModerationControls, {
    marketId: 996,
    contractId: FIXTURE_CONTRACT,
    hidden: true,
    onChanged: () => {},
  }));
  assert.match(restoreFormHtml, /Restore to discovery/);

  const unavailableHtml = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      {initialEntries: [{pathname: '/event/moderated-fixture', hash: '#996', search: ''}]},
      React.createElement(MarketDetailPage, {
        markets: [settledMarket],
        positions: {996: {side: 1, amount: 10_000_000n, claimed: false}},
        address: 'GCLAIMANT',
        authenticated: true,
        now: 1793204800,
        contractId: FIXTURE_CONTRACT,
        moderationEnabled: true,
        moderationReady: false,
        moderations: [{marketId: 996, status: 'restored', reason: 'Restored after fix.'}],
      }),
    ),
  );
  assert.doesNotMatch(unavailableHtml, /data-testid="listing-moderation-notice"/);
  assert.match(unavailableHtml, /Listing moderation status is unavailable\. Direct market access remains available\./);
  assert.match(unavailableHtml, /SETTLEMENT EVIDENCE/);
  assert.match(unavailableHtml, /Claim payout/);

  const {default: MyDraftsPanel} = await server.ssrLoadModule('/src/components/MyDraftsPanel.jsx');
  const draftsPanelHtml = renderToStaticMarkup(React.createElement(MyDraftsPanel, {
    onSelectDraft: () => {},
    onClose: () => {},
  }));
  assert.match(draftsPanelHtml, /Draft withdrawal vs\. discovery moderation/);
});

test('App and MyDraftsPanel separate discovery filtering, direct evidence access, and draft withdrawal', () => {
  const app = readFileSync(new URL('../frontend/src/App.jsx', import.meta.url), 'utf8');
  const draftsPanel = readFileSync(new URL('../frontend/src/components/MyDraftsPanel.jsx', import.meta.url), 'utf8');

  assert.match(app, /listModeratedListings/);
  assert.match(app, /partitionDiscoveryMarkets\(moderationEnabled/);
  assert.match(app, /<MarketDetailPage markets=\{markets\}[\s\S]*moderations=\{moderations \|\| \[\]\}/);
  assert.match(draftsPanel, /Draft withdrawal vs\. discovery moderation/);
  assert.match(draftsPanel, /availability\.canWithdraw/);
  assert.match(draftsPanel, /Withdrawal unavailable after confirmed deployment/);
});

test('moderation supports market zero and rejects a mismatched contract without changing records', async t => {
  const admin = Keypair.random();
  const f = await fixture(t, {superAdminWallets: [admin.publicKey()]});
  const cookie = await f.login(admin);
  const body = {contractId: FIXTURE_CONTRACT, marketId: 0, status: 'hidden', reason: 'Duplicate listing with misleading wording.'};
  const mismatch = await f.call('/admin/moderations', {method: 'POST', cookie, body: {...body, contractId: 'wrong'}});
  assert.equal(mismatch.status, 409);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM listing_moderations').get().n, 0);
  assert.equal((await f.call('/admin/moderations', {method: 'POST', cookie, body})).status, 200);
  assert.equal((await f.call('/moderations/0')).body.moderation.marketId, 0);
  assert.deepEqual(partitionDiscoveryMarkets([{id: 0}, {id: 1}], (await f.call('/moderations')).body.moderations).visibleMarkets, [{id: 1}]);
  const wrongScope = await fetch('http://127.0.0.1:' + f.serverPort + '/api/moderations?contractId=wrong');
  assert.equal(wrongScope.status, 409);
});
