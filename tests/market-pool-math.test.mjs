import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BASE_UNIT_SCALE,
  MAX_POOL_UNITS,
  estimateLegacyPayout,
  explainLegacyPayout,
  explainPositionOutcome,
  parseStakeUnits,
  poolShares,
  validateStakeInput,
} from '../frontend/src/lib/pool-math.mjs';

test('stake parsing preserves seven-decimal XLM base units', () => {
  assert.equal(BASE_UNIT_SCALE, 10_000_000n);
  assert.equal(parseStakeUnits('90'), 900_000_000n);
  assert.equal(parseStakeUnits('0.0000001'), 1n);
  assert.equal(parseStakeUnits('1.12345678'), 0n);
});

test('legacy payout includes the proposed stake and floors integer division', () => {
  // Existing YES/NO pools are 90/10 XLM; a 10 XLM YES stake produces
  // 10 * (100 + 10) / (90 + 10) = 11 XLM, not 10 / 90%.
  assert.equal(estimateLegacyPayout({yesPool: 900_000_000n, noPool: 100_000_000n, side: 0, stake: 100_000_000n}), 110_000_000n);
  // Existing YES/NO pools are 90/10 XLM; a 10 XLM NO stake produces
  // 10 * (100 + 10) / (10 + 10) = 55 XLM.
  assert.equal(estimateLegacyPayout({yesPool: 900_000_000n, noPool: 100_000_000n, side: 1, stake: 100_000_000n}), 550_000_000n);
  // Joining a YES-only 1-unit pool returns 1 * 2 / 2 = 1 base unit.
  assert.equal(estimateLegacyPayout({yesPool: 1n, noPool: 0n, side: 0, stake: 1n}), 1n);
  // Balanced 1/1 YES/NO with 1 YES stake returns floor(1 * 3 / 2) = 1 base unit.
  assert.equal(estimateLegacyPayout({yesPool: 1n, noPool: 1n, side: 0, stake: 1n}), 1n);
  // Matches contracts/market/src/test.rs::payout_conservation_rounding_and_market_isolation (2 + 1 YES vs 1 NO).
  assert.equal(estimateLegacyPayout({yesPool: 2n, noPool: 1n, side: 0, stake: 1n}), 1n);
});

test('explainLegacyPayout tracks integer rounding remainder, base units, and pool changes', () => {
  const truncated = explainLegacyPayout({yesPool: 2n, noPool: 1n, side: 0, stake: 1n});
  assert.equal(truncated.ok, true);
  assert.equal(truncated.estimatedPayoutUnits, 1n);
  assert.equal(truncated.remainderUnits, 1n);
  assert.equal(truncated.roundedDown, true);
  assert.equal(truncated.winningPoolAfter, 3n);
  assert.equal(truncated.totalPoolAfter, 4n);

  // Pool change before close: another YES stake lowers the payout, whereas a NO stake raises it.
  const before = explainLegacyPayout({yesPool: 100_000_000n, noPool: 100_000_000n, side: 0, stake: 100_000_000n});
  const afterSameSideAddition = explainLegacyPayout({yesPool: 200_000_000n, noPool: 100_000_000n, side: 0, stake: 100_000_000n});
  const afterOpposingAddition = explainLegacyPayout({yesPool: 100_000_000n, noPool: 300_000_000n, side: 0, stake: 100_000_000n});
  assert.equal(before.estimatedPayoutUnits, 150_000_000n);
  assert.equal(afterSameSideAddition.estimatedPayoutUnits, 133_333_333n);
  assert.equal(afterSameSideAddition.roundedDown, true);
  assert.equal(afterSameSideAddition.remainderUnits, 100_000_000n);
  assert.equal(afterOpposingAddition.estimatedPayoutUnits, 250_000_000n);
  assert.ok(afterSameSideAddition.estimatedPayoutUnits < before.estimatedPayoutUnits);
  assert.ok(afterOpposingAddition.estimatedPayoutUnits > before.estimatedPayoutUnits);
});

test('empty and one-sided pools have mathematically honest payout estimates', () => {
  assert.equal(estimateLegacyPayout({yesPool: 0n, noPool: 0n, side: 0, stake: 10_000_000n}), 10_000_000n);
  assert.equal(estimateLegacyPayout({yesPool: 0n, noPool: 100_000_000n, side: 0, stake: 10_000_000n}), 110_000_000n);
  assert.equal(estimateLegacyPayout({yesPool: 100_000_000n, noPool: 0n, side: 1, stake: 10_000_000n}), 110_000_000n);

  const emptyChosen = explainLegacyPayout({yesPool: 0n, noPool: 100_000_000n, side: 0, stake: 10_000_000n});
  assert.equal(emptyChosen.ok, true);
  assert.equal(emptyChosen.chosenSideWasEmpty, true);
  assert.equal(emptyChosen.opposingSideEmpty, false);

  const emptyOpposing = explainLegacyPayout({yesPool: 100_000_000n, noPool: 0n, side: 0, stake: 10_000_000n});
  assert.equal(emptyOpposing.ok, true);
  assert.equal(emptyOpposing.chosenSideWasEmpty, false);
  assert.equal(emptyOpposing.opposingSideEmpty, true);
  assert.equal(emptyOpposing.estimatedPayoutUnits, 10_000_000n);
});

test('validateStakeInput and explainLegacyPayout surface explicit errors for invalid or boundary inputs', () => {
  assert.deepEqual(validateStakeInput('0.0000001'), {valid: true, units: 1n, error: ''});

  const empty = validateStakeInput('');
  assert.equal(empty.valid, false);
  assert.match(empty.error, /Enter a stake amount/);

  const tooManyDecimals = validateStakeInput('1.12345678');
  assert.equal(tooManyDecimals.valid, false);
  assert.match(tooManyDecimals.error, /7 decimal places/);

  const negative = validateStakeInput('-5');
  assert.equal(negative.valid, false);
  assert.match(negative.error, /greater than 0/);

  const zero = validateStakeInput('0');
  assert.equal(zero.valid, false);
  assert.match(zero.error, /at least 0\.0000001/);

  const capOverflow = validateStakeInput('2', {yesPool: MAX_POOL_UNITS - 10_000_000n, noPool: 0n});
  assert.equal(capOverflow.valid, false);
  assert.match(capOverflow.error, /remaining legacy market pool capacity/);

  const badPool = explainLegacyPayout({yesPool: -1n, noPool: 0n, side: 0, stake: 10n});
  assert.equal(badPool.ok, false);
  assert.match(badPool.error, /non-negative whole base units/);

  const badSide = explainLegacyPayout({yesPool: 0n, noPool: 0n, side: 2, stake: 10n});
  assert.equal(badSide.ok, false);
  assert.match(badSide.error, /0 \(YES\) or 1 \(NO\)/);

  const inconsistentPosition = explainLegacyPayout({yesPool: 5n, noPool: 10n, side: 0, stake: 6n, includesStake: false});
  assert.equal(inconsistentPosition.ok, false);
  assert.match(inconsistentPosition.error, /exceeds the recorded pool/);
});

test('explainPositionOutcome handles open estimates, pool updates, settlement rounding, and empty winning pool refunds', () => {
  const openMarket = {closes_at: 2000n, deadline: 3000n, status: 0, yes_pool: 200_000_000n, no_pool: 100_000_000n, outcome: 0};
  const yesPos = {side: 0, amount: 100_000_000n};
  const openResult = explainPositionOutcome({market: openMarket, position: yesPos, now: 1000});
  assert.equal(openResult.ok, true);
  assert.equal(openResult.kind, 'open_estimate');
  assert.equal(openResult.estimatedPayoutUnits, 150_000_000n);
  assert.equal(openResult.roundedDown, false);

  // If opposing pool later grows before close, current estimate rises with truncation.
  const updatedOpenResult = explainPositionOutcome({
    market: {...openMarket, yes_pool: 300_000_000n, no_pool: 100_000_000n},
    position: yesPos,
    now: 1200,
  });
  assert.equal(updatedOpenResult.ok, true);
  assert.equal(updatedOpenResult.estimatedPayoutUnits, 133_333_333n);
  assert.equal(updatedOpenResult.roundedDown, true);
  assert.equal(updatedOpenResult.remainderUnits, 100_000_000n);

  // Settled win matches integer division and floor rounding.
  const settledWin = explainPositionOutcome({
    market: {...openMarket, status: 2, outcome: 0, yes_pool: 3n, no_pool: 1n},
    position: {side: 0, amount: 1n},
    now: 2500,
  });
  assert.equal(settledWin.kind, 'settled_win');
  assert.equal(settledWin.estimatedPayoutUnits, 1n);
  assert.equal(settledWin.roundedDown, true);
  assert.equal(settledWin.remainderUnits, 1n);

  // Settled loss yields 0 base units.
  const settledLoss = explainPositionOutcome({
    market: {...openMarket, status: 2, outcome: 1},
    position: yesPos,
    now: 2500,
  });
  assert.equal(settledLoss.kind, 'settled_loss');
  assert.equal(settledLoss.estimatedPayoutUnits, 0n);

  // Empty winning pool at settlement sets status = 3 (Refundable) and returns original stake.
  const emptyWinRefund = explainPositionOutcome({
    market: {closes_at: 2000n, deadline: 3000n, status: 3, yes_pool: 200_000_000n, no_pool: 0n, outcome: 1},
    position: yesPos,
    now: 2500,
  });
  assert.equal(emptyWinRefund.ok, true);
  assert.equal(emptyWinRefund.kind, 'refund');
  assert.equal(emptyWinRefund.emptyWinningPool, true);
  assert.equal(emptyWinRefund.estimatedPayoutUnits, 100_000_000n);

  // Invalid settled state where status === 2 yet winning pool is empty fails explicitly.
  const brokenSettled = explainPositionOutcome({
    market: {closes_at: 2000n, deadline: 3000n, status: 2, yes_pool: 200_000_000n, no_pool: 0n, outcome: 1},
    position: {side: 1, amount: 100_000_000n},
    now: 2500,
  });
  assert.equal(brokenSettled.ok, false);
  assert.match(brokenSettled.error, /Settled winning pool is empty/);
});

test('pool shares are unavailable for empty pools and exact for one-sided pools', () => {
  assert.equal(poolShares(0n, 0n), null);
  assert.deepEqual(poolShares(900_000_000n, 100_000_000n), {yes: 90, no: 10});
  assert.deepEqual(poolShares(100_000_000n, 0n), {yes: 100, no: 0});
  assert.deepEqual(poolShares(0n, 100_000_000n), {yes: 0, no: 100});
});
