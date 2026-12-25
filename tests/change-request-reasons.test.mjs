import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {Keypair} from '@stellar/stellar-sdk';
import {createApi} from '../backend/app.mjs';
import {openStore} from '../backend/store.mjs';
import {
  CHANGE_REQUEST_REASON_CATEGORIES,
  CHANGE_REQUEST_REASON_MAX_LENGTH,
  CHANGE_REQUEST_REASON_MIN_LENGTH,
  buildReviewPayload,
  decisionErrorFeedback,
  getReasonCategoryLabel,
  revisionsWithDecisions,
} from '../frontend/src/lib/review-workflow.mjs';
import {
  isValidReasonCategory,
  validateChangeRequestReason,
} from '../shared/review-reasons.mjs';

const origin = 'http://127.0.0.1:5173';

async function fixture(t, {superAdminWallets = []} = {}) {
  const db = openStore(':memory:');
  const server = createApi({db, appOrigin: origin, now: () => 1000, rateLimit: 1000, superAdminWallets});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => {server.close(resolve); server.closeAllConnections();});
    db.close();
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  async function call(path, {method = 'GET', body, cookie} = {}) {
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
  return {db, call, login};
}

function draftBody(overrides = {}) {
  return {
    question: 'Will BTC close above $100k on Dec 31, 2026?',
    tradingClose: 2000,
    observationTime: 2060,
    resolutionDeadline: 88400,
    yesRule: 'BTC/USD spot median is strictly above $100,000.',
    noRule: 'BTC/USD spot median is at or below $100,000.',
    sources: ['https://api.coinbase.com/v2/prices/BTC-USD/spot'],
    unavailableDataRule: 'Resolves NO if all listed sources are unavailable.',
    ...overrides,
  };
}

async function setupReviewScenario(t) {
  const admin = Keypair.random();
  const creator = Keypair.random();
  const reviewer = Keypair.random();
  const f = await fixture(t, {superAdminWallets: [admin.publicKey()]});
  const ca = await f.login(admin);
  const cc = await f.login(creator);
  const cr = await f.login(reviewer);
  assert.equal((await f.call('/admin/reviewers', {
    method: 'POST', cookie: ca, body: {wallet: reviewer.publicKey(), action: 'add'},
  })).status, 200);
  const created = await f.call('/drafts', {method: 'POST', cookie: cc, body: draftBody()});
  assert.equal(created.status, 201);
  assert.equal((await f.call(`/drafts/${created.body.id}/submit`, {method: 'POST', cookie: cc, body: {}})).status, 200);
  return {f, ca, cc, cr, draftId: created.body.id, revisionId: created.body.revisionId};
}

test('shared reason category catalog and validator enforce structured change-request rules', () => {
  assert.ok(CHANGE_REQUEST_REASON_CATEGORIES.length >= 5);
  for (const category of CHANGE_REQUEST_REASON_CATEGORIES) {
    assert.equal(isValidReasonCategory(category.id), true);
    assert.equal(getReasonCategoryLabel(category.id), category.label);
  }
  assert.equal(isValidReasonCategory('made_up_category'), false);
  assert.equal(getReasonCategoryLabel('made_up_category'), '');
  assert.equal(getReasonCategoryLabel(null), '');

  const ok = validateChangeRequestReason({
    reasonCategory: 'invalid_source',
    reason: '  Provide an official HTTPS endpoint (Coinbase / Kraken).  ',
    requireCategory: true,
  });
  assert.deepEqual(ok, {
    valid: true,
    reason: 'Provide an official HTTPS endpoint (Coinbase / Kraken).',
    reasonCategory: 'invalid_source',
    error: '',
  });

  // Exact minimum length boundary passes; one character shorter fails.
  assert.equal(validateChangeRequestReason({reason: 'a'.repeat(CHANGE_REQUEST_REASON_MIN_LENGTH)}).valid, true);
  assert.equal(validateChangeRequestReason({reason: 'a'.repeat(CHANGE_REQUEST_REASON_MIN_LENGTH - 1)}).valid, false);
  assert.equal(validateChangeRequestReason({reason: 'a'.repeat(CHANGE_REQUEST_REASON_MAX_LENGTH)}).valid, true);
  assert.equal(validateChangeRequestReason({reason: 'a'.repeat(CHANGE_REQUEST_REASON_MAX_LENGTH + 1)}).valid, false);

  assert.match(
    validateChangeRequestReason({reason: 'Valid explanation text', requireCategory: true}).error,
    /reason category/i,
  );
  assert.match(
    validateChangeRequestReason({reasonCategory: 'bogus', reason: 'Valid explanation text'}).error,
    /Invalid reason category/i,
  );
  assert.match(
    validateChangeRequestReason({reasonCategory: 'other', reason: '   '}).error,
    /at least 10 characters/i,
  );
  assert.match(
    validateChangeRequestReason({reasonCategory: 'other', reason: 42}).error,
    /at least 10 characters/i,
  );
});

test('POST /review persists category and exact reason in review_decisions and audit_events on matching revision only', async t => {
  const s = await setupReviewScenario(t);
  const exactReason = 'Use CoinDesk + Coinbase UTC close price.\nClarify tie-break at exactly $100,000.00!';

  const reviewRes = await s.f.call(`/drafts/${s.draftId}/review`, {
    method: 'POST',
    cookie: s.cr,
    body: {
      decision: 'changes_requested',
      reasonCategory: 'ambiguous_rules',
      reason: `  ${exactReason}  `,
      expectedRevisionId: s.revisionId,
    },
  });
  assert.equal(reviewRes.status, 200);
  assert.equal(reviewRes.body.status, 'changes_requested');
  assert.equal(reviewRes.body.revisionId, s.revisionId);
  assert.equal(reviewRes.body.reasonCategory, 'ambiguous_rules');
  assert.equal(reviewRes.body.reason, exactReason);

  const auditRow = s.f.db
    .prepare("SELECT detail_json FROM audit_events WHERE draft_id=? AND action='reviewed'")
    .get(s.draftId);
  const auditDetail = JSON.parse(auditRow.detail_json);
  assert.equal(auditDetail.decision, 'changes_requested');
  assert.equal(auditDetail.revisionId, s.revisionId);
  assert.equal(auditDetail.reasonCategory, 'ambiguous_rules');
  assert.equal(auditDetail.reason, exactReason);

  // Creator edits the draft, producing revision #2; revision #1 keeps its reason and revision #2 has none.
  const revised = await s.f.call(`/drafts/${s.draftId}`, {
    method: 'PUT',
    cookie: s.cc,
    body: draftBody({
      question: 'Will BTC close above $100,000.00 USD on Dec 31, 2026?',
      expectedRevisionId: s.revisionId,
    }),
  });
  assert.equal(revised.status, 200);
  const secondRevisionId = revised.body.revisionId;
  assert.notEqual(secondRevisionId, s.revisionId);

  const creatorView = await s.f.call(`/drafts/${s.draftId}`, {cookie: s.cc});
  assert.equal(creatorView.status, 200);
  assert.equal(creatorView.body.reviews.length, 1);
  assert.equal(creatorView.body.reviews[0].revisionId, s.revisionId);
  assert.equal(creatorView.body.reviews[0].reasonCategory, 'ambiguous_rules');
  assert.equal(creatorView.body.reviews[0].reason, exactReason);

  const mapped = revisionsWithDecisions(creatorView.body.revisions, creatorView.body.reviews);
  const rev1 = mapped.find(item => item.id === s.revisionId);
  const rev2 = mapped.find(item => item.id === secondRevisionId);
  assert.equal(rev1.latestDecision.reasonCategory, 'ambiguous_rules');
  assert.equal(rev1.latestDecision.reasonCategoryLabel, 'Ambiguous resolution rules');
  assert.equal(rev1.latestDecision.reason, exactReason);
  assert.equal(rev2.latestDecision, null);
  assert.deepEqual(rev2.reviews, []);
});

test('POST /review rejects missing, too-short, overlong, or invalid change-request reasons explicitly without writing state', async t => {
  const s = await setupReviewScenario(t);
  const badPayloads = [
    {decision: 'changes_requested', expectedRevisionId: s.revisionId, match: /at least 10 characters/i},
    {decision: 'changes_requested', reason: '   ', expectedRevisionId: s.revisionId, match: /at least 10 characters/i},
    {decision: 'changes_requested', reason: 'Fix it', expectedRevisionId: s.revisionId, match: /at least 10 characters/i},
    {decision: 'changes_requested', reason: 'x'.repeat(CHANGE_REQUEST_REASON_MAX_LENGTH + 1), expectedRevisionId: s.revisionId, match: /at most 1000 characters/i},
    {decision: 'changes_requested', reason: 12345, expectedRevisionId: s.revisionId, match: /at least 10 characters/i},
    {decision: 'changes_requested', reasonCategory: 'unknown_cat', reason: 'Valid detailed explanation.', expectedRevisionId: s.revisionId, match: /Invalid reason category/i},
    {decision: 'approved', reasonCategory: 'invalid_source', reason: 'Looks good', expectedRevisionId: s.revisionId, match: /only supported for changes_requested/i},
    {decision: 'rejected', reasonCategory: 'other', reason: 'Not allowed', expectedRevisionId: s.revisionId, match: /only supported for changes_requested/i},
  ];

  for (const {match, ...body} of badPayloads) {
    const res = await s.f.call(`/drafts/${s.draftId}/review`, {method: 'POST', cookie: s.cr, body});
    assert.equal(res.status, 400);
    assert.match(res.body.error, match);
  }

  assert.equal(s.f.db.prepare('SELECT COUNT(*) AS n FROM review_decisions').get().n, 0);
  assert.equal(s.f.db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action='reviewed'").get().n, 0);
  const draft = s.f.db.prepare('SELECT status FROM drafts WHERE id=?').get(s.draftId);
  assert.equal(draft.status, 'submitted');
});

test('POST /review preserves legacy uncategorized changes_requested when explanation is useful', async t => {
  const s = await setupReviewScenario(t);
  const res = await s.f.call(`/drafts/${s.draftId}/review`, {
    method: 'POST',
    cookie: s.cr,
    body: {decision: 'changes_requested', reason: 'Add fallback', expectedRevisionId: s.revisionId},
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.reasonCategory, null);
  assert.equal(res.body.reason, 'Add fallback');

  const creatorView = await s.f.call(`/drafts/${s.draftId}`, {cookie: s.cc});
  assert.equal(creatorView.body.reviews[0].reasonCategory, null);
  assert.equal(creatorView.body.reviews[0].reason, 'Add fallback');
});

test('schema migration v5 to v6 adds nullable reason_category without losing legacy rows', () => {
  const dir = mkdtempSync(join(tmpdir(), 'revmarket-reason-mig-'));
  try {
    const file = join(dir, 'legacy.sqlite');
    const db = openStore(file);
    db.prepare('INSERT INTO drafts(owner_wallet,status,created_at,updated_at) VALUES(?,?,?,?)')
      .run('G_OWNER', 'changes_requested', 100, 100);
    db.prepare('INSERT INTO draft_revisions(draft_id,revision_number,question,trading_close,content_hash,created_at) VALUES(1,1,?,?,?,?)')
      .run('Legacy question?', 200, 'hash1', 100);
    db.prepare('INSERT INTO review_decisions(draft_id,revision_id,reviewer_wallet,decision,reason,created_at) VALUES(1,1,?,?,?,?)')
      .run('G_REV', 'changes_requested', 'Legacy uncategorized note', 101);
    db.close();

    // Simulate pre-v6 database by removing reason_category and setting user_version back to 5.
    const raw = new DatabaseSync(file);
    raw.exec(`
      BEGIN;
      ALTER TABLE review_decisions DROP COLUMN reason_category;
      PRAGMA user_version=5;
      COMMIT;
    `);
    raw.close();

    const migrated = openStore(file);
    try {
      assert.equal(migrated.prepare('PRAGMA user_version').get().user_version, 6);
      const row = migrated.prepare('SELECT reason, reason_category FROM review_decisions WHERE id=1').get();
      assert.equal(row.reason, 'Legacy uncategorized note');
      assert.equal(row.reason_category, null);
    } finally {
      migrated.close();
    }
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('frontend workflow helper and components wire structured change-request reasons and revision isolation', () => {
  assert.throws(
    () => buildReviewPayload({
      decision: 'changes_requested',
      reason: 'Provide a clear resolution source URL.',
      expectedRevisionId: 5,
      requireReasonCategory: true,
    }),
    /reason category/i,
  );
  assert.throws(
    () => buildReviewPayload({
      decision: 'changes_requested',
      reasonCategory: 'invalid_source',
      reason: 'Too short',
      expectedRevisionId: 5,
      requireReasonCategory: true,
    }),
    /at least 10 characters/i,
  );
  assert.throws(
    () => buildReviewPayload({
      decision: 'approved',
      reasonCategory: 'other',
      expiryInput: '2026-12-30T10:00',
      expectedRevisionId: 5,
    }, 1000),
    /only used when requesting changes/i,
  );
  assert.deepEqual(
    buildReviewPayload({
      decision: 'changes_requested',
      reasonCategory: 'timing_mismatch',
      reason: '  Observation time must be after trading close.  ',
      expectedRevisionId: 5,
      requireReasonCategory: true,
    }),
    {
      decision: 'changes_requested',
      reason: 'Observation time must be after trading close.',
      reasonCategory: 'timing_mismatch',
      expectedRevisionId: 5,
    },
  );
  assert.equal(
    decisionErrorFeedback({status: 400, message: 'Invalid reason category.', body: {error: 'Invalid reason category.'}}),
    'Invalid reason category.',
  );

  const queuePage = readFileSync(new URL('../frontend/src/components/ReviewerQueuePage.jsx', import.meta.url), 'utf8');
  const creatorStatus = readFileSync(new URL('../frontend/src/components/CreatorReviewStatus.jsx', import.meta.url), 'utf8');
  assert.match(queuePage, /CHANGE_REQUEST_REASON_CATEGORIES/);
  assert.match(queuePage, /Reason category/);
  assert.match(queuePage, /requireReasonCategory: decision === 'changes_requested'/);
  assert.match(queuePage, /item\.revisionId === selected\.revision\.id/);
  assert.match(creatorStatus, /revisionsWithDecisions/);
  assert.match(creatorStatus, /decision\.reasonCategoryLabel/);
  assert.match(creatorStatus, /No review decision recorded/);
});
