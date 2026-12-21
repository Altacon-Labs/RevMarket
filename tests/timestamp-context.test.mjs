import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import test from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';

import {
  formatLocalTimestamp,
  formatTimestampContext,
  formatUtcTimestampIso,
  parseStoredTimestamp,
  resolveTimeZone,
} from '../frontend/src/lib/timestamp-context.mjs';
import {
  buildDraftPayload,
  formFromDraftRevision,
  parseUtcInput,
} from '../frontend/src/lib/draft-workflow.mjs';
import {verifyEvidenceBytes} from '../frontend/src/lib/evidence-verify.mjs';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const frontendRoot = fileURLToPath(new URL('../frontend', import.meta.url));

test('formatTimestampContext returns local, UTC, and exact stored timestamps for number, string, and bigint', () => {
  const ctx = formatTimestampContext(1796121000, {timeZone: 'UTC'});
  assert.equal(ctx.valid, true);
  assert.equal(ctx.empty, false);
  assert.equal(ctx.seconds, 1796121000);
  assert.equal(ctx.exact, '1796121000');
  assert.equal(ctx.utc, '2026-12-01 10:30:00 UTC');
  assert.match(ctx.local, /^2026-12-01 10:30:00 .* \(UTC\)$/);
  assert.match(ctx.summary, /Local: /);
  assert.match(ctx.summary, /UTC: 2026-12-01 10:30:00 UTC/);
  assert.match(ctx.summary, /Stored: 1796121000/);

  assert.equal(formatTimestampContext('1796121000', {timeZone: 'UTC'}).exact, '1796121000');
  assert.equal(formatTimestampContext(1796121000n, {timeZone: 'UTC'}).exact, '1796121000');
  assert.equal(formatUtcTimestampIso(1796121000), '2026-12-01 10:30:00 UTC');
});

test('daylight-saving spring-forward and fall-back boundaries preserve exact UTC and stored timestamps', () => {
  // US Eastern spring-forward on 2026-03-08: 01:59:59 EST -> 03:00:00 EDT
  const beforeSpring = formatTimestampContext(1772953199, {timeZone: 'America/New_York'});
  const afterSpring = formatTimestampContext(1772953200, {timeZone: 'America/New_York'});
  assert.equal(beforeSpring.utc, '2026-03-08 06:59:59 UTC');
  assert.match(beforeSpring.local, /^2026-03-08 01:59:59 EST \(America\/New_York\)$/);
  assert.equal(afterSpring.utc, '2026-03-08 07:00:00 UTC');
  assert.match(afterSpring.local, /^2026-03-08 03:00:00 EDT \(America\/New_York\)$/);
  assert.equal(afterSpring.exact, '1772953200');

  // US Eastern fall-back on 2026-11-01: 01:30:00 occurs twice (EDT then EST)
  const firstOneThirty = formatTimestampContext(1793511000, {timeZone: 'America/New_York'});
  const secondOneThirty = formatTimestampContext(1793514600, {timeZone: 'America/New_York'});
  assert.equal(firstOneThirty.utc, '2026-11-01 05:30:00 UTC');
  assert.match(firstOneThirty.local, /^2026-11-01 01:30:00 EDT \(America\/New_York\)$/);
  assert.equal(firstOneThirty.exact, '1793511000');

  assert.equal(secondOneThirty.utc, '2026-11-01 06:30:00 UTC');
  assert.match(secondOneThirty.local, /^2026-11-01 01:30:00 EST \(America\/New_York\)$/);
  assert.equal(secondOneThirty.exact, '1793514600');

  // Europe/London fall-back on 2026-10-25: 00:30:00 UTC (BST) -> 01:30:00 UTC (GMT)
  const londonBefore = formatTimestampContext(1792888200, {timeZone: 'Europe/London'});
  const londonAfter = formatTimestampContext(1792891800, {timeZone: 'Europe/London'});
  assert.equal(londonBefore.utc, '2026-10-25 00:30:00 UTC');
  assert.match(londonBefore.local, /^2026-10-25 01:30:00 .* \(Europe\/London\)$/);
  assert.equal(londonAfter.utc, '2026-10-25 01:30:00 UTC');
  assert.match(londonAfter.local, /^2026-10-25 01:30:00 .* \(Europe\/London\)$/);
  assert.notEqual(londonBefore.exact, londonAfter.exact);
});

test('invalid dates, malformed timestamps, and invalid timezones fail explicitly', () => {
  for (const empty of [null, undefined, '']) {
    const ctx = formatTimestampContext(empty, {emptyLabel: 'Not specified'});
    assert.equal(ctx.valid, false);
    assert.equal(ctx.empty, true);
    assert.equal(ctx.summary, 'Not specified');
    assert.equal(ctx.error, null);
  }

  for (const invalid of [0, -100, 1.5, NaN, Infinity, -Infinity, 'abc', '2026-12-01', 99_999_999_999_999, 0n, -5n, {}]) {
    const parsed = parseStoredTimestamp(invalid);
    assert.equal(parsed.ok, false);
    assert.ok(parsed.error, `expected explicit error for ${String(invalid)}`);

    const ctx = formatTimestampContext(invalid, {timeZone: 'UTC'});
    assert.equal(ctx.valid, false);
    assert.equal(ctx.empty, false);
    assert.ok(ctx.error);
    assert.match(ctx.summary, /^Invalid timestamp/);
  }

  const badTz = resolveTimeZone('Mars/Olympus_Mons');
  assert.equal(badTz.ok, false);
  assert.match(badTz.error, /Invalid timezone/);

  const ctxBadTz = formatTimestampContext(1796121000, {timeZone: 'Mars/Olympus_Mons'});
  assert.equal(ctxBadTz.valid, false);
  assert.match(ctxBadTz.error, /Invalid timezone/);
  assert.equal(ctxBadTz.utc, '2026-12-01 10:30:00 UTC');
  assert.equal(ctxBadTz.exact, '1796121000');

  assert.equal(formatLocalTimestamp(1796121000, {timeZone: ''}).ok, false);

  // Calendar edge cases in parseUtcInput
  assert.equal(parseUtcInput('2026-02-29T10:30'), null);
  assert.equal(parseUtcInput('2026-02-30T10:30'), null);
  assert.equal(parseUtcInput('2026-04-31T00:00'), null);
  assert.equal(parseUtcInput('2026-13-01T00:00'), null);
  assert.equal(parseUtcInput('2026-12-01T24:00'), null);
  assert.equal(parseUtcInput('2024-02-29T10:30'), 1709202600);
});

test('reopening a saved draft in another timezone never silently shifts close or observation timestamps', () => {
  const savedRevision = {
    question: 'Will BTC exceed $100k at observation?',
    category: 'Crypto',
    tradingClose: 1793511000, // 2026-11-01 05:30:00 UTC (DST fall-back in New York)
    observationTime: 1793514600, // 2026-11-01 06:30:00 UTC
    resolutionDeadline: 1793601000, // 2026-11-02 06:30:00 UTC
    yesRule: 'Spot > 100k',
    noRule: 'Spot <= 100k',
    sourcesJson: JSON.stringify(['https://example.com/feed']),
    unavailableDataRule: 'Resolve NO',
  };

  const script = `
    import {formFromDraftRevision, buildDraftPayload} from './frontend/src/lib/draft-workflow.mjs';
    const revision = JSON.parse(process.argv[1]);
    const form = formFromDraftRevision(revision);
    const {payload, timingErrors} = buildDraftPayload(form, {collateral: 'native', nowSeconds: 1793000000});
    console.log(JSON.stringify({
      tradingCloseInput: form.tradingClose,
      observationTimeInput: form.observationTime,
      resolutionDeadlineInput: form.resolutionDeadline,
      tradingClose: payload.tradingClose,
      observationTime: payload.observationTime,
      resolutionDeadline: payload.resolutionDeadline,
      timingErrors,
    }));
  `;

  const results = ['America/New_York', 'Europe/London', 'Asia/Tokyo', 'UTC'].map(tz => {
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', script, JSON.stringify(savedRevision)], {
      cwd: repoRoot,
      env: {...process.env, TZ: tz},
      encoding: 'utf8',
    });
    return {tz, data: JSON.parse(out)};
  });

  const baseline = results[0].data;
  assert.equal(baseline.tradingClose, savedRevision.tradingClose);
  assert.equal(baseline.observationTime, savedRevision.observationTime);
  assert.equal(baseline.resolutionDeadline, savedRevision.resolutionDeadline);
  assert.deepEqual(baseline.timingErrors, {});

  for (const {tz, data} of results) {
    assert.deepEqual(data, baseline, `timezone ${tz} shifted saved draft timestamps`);
  }
});

test('TimestampContext component renders local, UTC, stored values and explicit invalid errors', async t => {
  const server = await createServer({
    root: frontendRoot,
    logLevel: 'silent',
    appType: 'custom',
    server: {middlewareMode: true},
  });
  t.after(() => server.close());

  const {default: TimestampContext} = await server.ssrLoadModule('/src/components/TimestampContext.jsx');
  const html = renderToStaticMarkup(
    React.createElement(TimestampContext, {value: 1793511000, timeZone: 'America/New_York'}),
  );
  assert.match(html, /data-stored-timestamp="1793511000"/);
  assert.match(html, /Local:/);
  assert.match(html, /2026-11-01 01:30:00 EDT \(America\/New_York\)/);
  assert.match(html, /UTC:/);
  assert.match(html, /2026-11-01 05:30:00 UTC/);
  assert.match(html, /Stored:/);
  assert.match(html, /<code>1793511000<\/code>/);

  const invalidHtml = renderToStaticMarkup(
    React.createElement(TimestampContext, {value: -42, timeZone: 'UTC'}),
  );
  assert.match(invalidHtml, /role="alert"/);
  assert.match(invalidHtml, /Invalid timestamp \(-42\)/);
});

test('verifyEvidenceBytes exposes close and observation timestamps for SettlementEvidence display', async () => {
  const evidence = {
    closesAt: 1793511000,
    contractId: 'CCRZ7JKPNKRLPJO5XWF5WBBDOIU3UXCNP3PDEQ3YHYV4CVDC6WTHZ323',
    decision: {confidence: 9500, outcome: 0},
    marketId: 7,
    observations: [
      {source: 'feed-a', observedAt: 1793514600},
      {source: 'feed-b', observedAt: 1793514660},
    ],
    question: 'DST evidence fixture',
    version: 1,
  };
  const bytes = Buffer.from(JSON.stringify(evidence));
  const digest = createHash('sha256').update(bytes).digest('hex');
  const result = await verifyEvidenceBytes({
    bytes,
    contractId: evidence.contractId,
    market: {
      id: 7,
      question: evidence.question,
      closes_at: evidence.closesAt,
      evidence: Uint8Array.from(Buffer.from(digest, 'hex')),
    },
  });
  assert.equal(result.status, 'ok');
  assert.equal(result.closesAt, 1793511000);
  assert.deepEqual(result.observations, [
    {source: 'feed-a', observedAt: 1793514600},
    {source: 'feed-b', observedAt: 1793514660},
  ]);
});

test('creator, review, publication intent, evidence, and market UI components wire TimestampContext', () => {
  for (const relPath of [
    'frontend/src/components/CreateMarketModal.jsx',
    'frontend/src/components/PublicationIntentPage.jsx',
    'frontend/src/components/ReviewerQueuePage.jsx',
    'frontend/src/components/SettlementEvidence.jsx',
    'frontend/src/components/MarketDetailPage.jsx',
    'frontend/src/components/MarketCard.jsx',
  ]) {
    const source = readFileSync(new URL(`../${relPath}`, import.meta.url), 'utf8');
    assert.match(source, /TimestampContext/, `${relPath} should render TimestampContext`);
  }
});
