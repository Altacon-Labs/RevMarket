import test from 'node:test';
import assert from 'node:assert/strict';
import {buildRevisionTimeline} from '../frontend/src/lib/review-workflow.mjs';

test('buildRevisionTimeline shows separate revision-aware states and never claims deployment without receipt', () => {
  const timeline = buildRevisionTimeline({
    draft: {id: 7, status: 'approved', currentRevisionId: 2},
    revisions: [
      {id: 2, revisionNumber: 2, createdAt: 200},
      {id: 1, revisionNumber: 1, createdAt: 100},
    ],
    reviews: [
      {id: 10, revisionId: 2, decision: 'approved', reason: 'Looks good', reasonCategoryLabel: null, reviewerWallet: 'GREV', expiry: 5000, expiryLabel: '1970-01-01 01:23 UTC', createdAt: 300},
      {id: 9, revisionId: 1, decision: 'changes_requested', reason: 'Fix source', reasonCategoryLabel: 'Source quality', reviewerWallet: 'GREV', expiry: null, expiryLabel: 'Not set', createdAt: 150},
    ],
    auditEvents: [
      {action: 'created', detail: {revisionId: 1}, createdAt: 100},
      {action: 'submitted', detail: {revisionId: 1}, createdAt: 110},
      {action: 'reviewed', detail: {revisionId: 1, decision: 'changes_requested'}, createdAt: 150},
      {action: 'revised', detail: {revisionId: 2}, createdAt: 200},
      {action: 'submitted', detail: {revisionId: 2}, createdAt: 210},
      {action: 'reviewed', detail: {revisionId: 2, decision: 'approved'}, createdAt: 300},
    ],
    intents: [
      {id: 55, revisionId: 2, status: 'pending', createdAt: 310},
    ],
  });

  assert.equal(timeline.length, 2);
  const current = timeline[0];
  assert.equal(current.revisionId, 2);
  assert.equal(current.isCurrent, true);
  const labels = current.steps.map(step => step.label);
  assert.deepEqual(labels, ['Draft', 'Submitted', 'Review', 'Approved', 'Publication confirmation', 'Deployment receipt']);
  assert.deepEqual(current.steps.map(step => step.id), ['draft', 'submitted', 'review', 'approved', 'confirmation', 'deployment_receipt']);

  const confirmation = current.steps.find(step => step.id === 'confirmation');
  assert.equal(confirmation.status, 'pending');
  assert.equal(confirmation.intentId, 55);
  assert.equal(confirmation.intentLink, '/publication-intents/55');
  assert.match(confirmation.detail, /Not a confirmed on-chain market/);

  const deployment = current.steps.find(step => step.id === 'deployment_receipt');
  assert.equal(deployment.status, 'not_confirmed');
  assert.equal(deployment.txHash, null);
  assert.match(deployment.detail, /does not claim deployment/);

  const old = timeline[1];
  const oldReview = old.steps.find(step => step.id === 'review');
  assert.equal(oldReview.label, 'Review');
  assert.equal(oldReview.decision, 'changes_requested');
  assert.match(oldReview.detail, /Fix source/);
  assert.match(oldReview.detail, /Source quality/);
});

test('buildRevisionTimeline links confirmed receipt only when receipt evidence exists', () => {
  const timeline = buildRevisionTimeline({
    draft: {id: 1, status: 'approved', currentRevisionId: 3},
    revisions: [{id: 3, revisionNumber: 3, createdAt: 10}],
    reviews: [{revisionId: 3, decision: 'approved', reason: 'ok', createdAt: 20, expiryLabel: 'later'}],
    auditEvents: [{action: 'submitted', detail: {revisionId: 3}, createdAt: 11}],
    intents: [{id: 9, revisionId: 3, status: 'pending', txHash: 'abc123', marketId: 42, confirmedMarket: true, createdAt: 30}],
  });

  const deployment = timeline[0].steps.find(step => step.id === 'deployment_receipt');
  assert.equal(deployment.status, 'confirmed');
  assert.equal(deployment.txHash, 'abc123');
  assert.equal(deployment.marketId, 42);
  assert.match(deployment.detail, /Confirmed on-chain deployment receipt/);
});
