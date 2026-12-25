export const BASE_UNIT_SCALE = 10_000_000n;
export const MAX_POOL_UNITS = 1_000_000_000_000_000_000n;

const SCALE = BASE_UNIT_SCALE;

function parsePoolUnits(value) {
  if (typeof value === 'bigint') {
    return value >= 0n ? value : null;
  }
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0) return null;
    return BigInt(value);
  }
  const text = String(value ?? '').trim();
  if (!/^\d+$/.test(text)) return null;
  const parsed = BigInt(text);
  return parsed >= 0n ? parsed : null;
}

export function parseStakeUnits(value) {
  const input = String(value ?? '').trim();
  if (!input || !/^(?:0|[1-9]\d*)(?:\.\d{1,7})?$/.test(input)) return 0n;
  const [whole, fraction = ''] = input.split('.');
  return BigInt(whole) * SCALE + BigInt(fraction.padEnd(7, '0'));
}

export function validateStakeInput(value, {yesPool = 0n, noPool = 0n} = {}) {
  const yes = parsePoolUnits(yesPool);
  const no = parsePoolUnits(noPool);
  if (yes === null || no === null) {
    return {valid: false, units: 0n, error: 'Pool balances must be non-negative whole base units.'};
  }
  const input = String(value ?? '').trim();
  if (!input) {
    return {valid: false, units: 0n, error: 'Enter a stake amount in XLM.'};
  }
  if (/^-/.test(input)) {
    return {valid: false, units: 0n, error: 'Stake must be greater than 0 XLM.'};
  }
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,7})?$/.test(input)) {
    if (/^(?:0|[1-9]\d*)\.\d{8,}$/.test(input)) {
      return {valid: false, units: 0n, error: 'Stake supports at most 7 decimal places (1 XLM = 10,000,000 base units).'};
    }
    return {valid: false, units: 0n, error: 'Enter a valid positive XLM amount with up to 7 decimal places.'};
  }
  const units = parseStakeUnits(input);
  if (units <= 0n) {
    return {valid: false, units: 0n, error: 'Stake must be at least 0.0000001 XLM (1 base unit).'};
  }
  const totalPool = yes + no;
  if (totalPool >= MAX_POOL_UNITS) {
    return {valid: false, units, error: 'Legacy market pool has reached maximum capacity.'};
  }
  if (units > MAX_POOL_UNITS - totalPool) {
    return {valid: false, units, error: 'Stake exceeds the remaining legacy market pool capacity.'};
  }
  return {valid: true, units, error: ''};
}

// Mirrors claim_inner in contracts/market/src/lib.rs after predict adds the stake.
export function estimateLegacyPayout({yesPool, noPool, side, stake}) {
  const amount = parsePoolUnits(stake);
  const yes = parsePoolUnits(yesPool);
  const no = parsePoolUnits(noPool);
  if (amount === null || amount <= 0n || yes === null || no === null || (side !== 0 && side !== 1)) return null;
  const winningPoolAfterStake = (side === 0 ? yes : no) + amount;
  const totalPoolAfterStake = yes + no + amount;
  if (winningPoolAfterStake <= 0n) return null;
  return amount * totalPoolAfterStake / winningPoolAfterStake;
}

export function explainLegacyPayout({yesPool, noPool, side, stake, includesStake = true}) {
  const yes = parsePoolUnits(yesPool);
  const no = parsePoolUnits(noPool);
  if (yes === null || no === null) {
    return {ok: false, error: 'Pool balances must be non-negative whole base units.', estimatedPayoutUnits: null};
  }
  if (side !== 0 && side !== 1) {
    return {ok: false, error: 'Outcome side must be 0 (YES) or 1 (NO).', estimatedPayoutUnits: null};
  }
  const amount = parsePoolUnits(stake);
  if (amount === null || amount <= 0n) {
    return {ok: false, error: 'Stake must be at least 1 base unit (0.0000001 XLM).', estimatedPayoutUnits: null};
  }

  let yesPoolBefore = yes;
  let noPoolBefore = no;
  let yesPoolAfter = yes;
  let noPoolAfter = no;

  if (includesStake) {
    if (yes + no + amount > MAX_POOL_UNITS) {
      return {ok: false, error: 'Stake exceeds the remaining legacy market pool capacity.', estimatedPayoutUnits: null};
    }
    if (side === 0) yesPoolAfter += amount;
    else noPoolAfter += amount;
  } else {
    const recordedSidePool = side === 0 ? yes : no;
    if (amount > recordedSidePool) {
      return {ok: false, error: 'Position stake exceeds the recorded pool on that outcome.', estimatedPayoutUnits: null};
    }
    if (side === 0) yesPoolBefore -= amount;
    else noPoolBefore -= amount;
  }

  const winningPoolBefore = side === 0 ? yesPoolBefore : noPoolBefore;
  const opposingPoolBefore = side === 0 ? noPoolBefore : yesPoolBefore;
  const winningPoolAfter = side === 0 ? yesPoolAfter : noPoolAfter;
  const opposingPoolAfter = side === 0 ? noPoolAfter : yesPoolAfter;
  const totalPoolBefore = yesPoolBefore + noPoolBefore;
  const totalPoolAfter = yesPoolAfter + noPoolAfter;

  if (winningPoolAfter <= 0n) {
    return {ok: false, error: 'Winning pool must be greater than zero base units.', estimatedPayoutUnits: null};
  }

  const numerator = amount * totalPoolAfter;
  const estimatedPayoutUnits = numerator / winningPoolAfter;
  const remainderUnits = numerator % winningPoolAfter;

  return {
    ok: true,
    error: '',
    side,
    sideLabel: side === 0 ? 'YES' : 'NO',
    includesStake,
    stakeUnits: amount,
    yesPoolBefore,
    noPoolBefore,
    totalPoolBefore,
    yesPoolAfter,
    noPoolAfter,
    winningPoolBefore,
    winningPoolAfter,
    opposingPoolBefore,
    opposingPoolAfter,
    totalPoolAfter,
    estimatedPayoutUnits,
    remainderUnits,
    roundedDown: remainderUnits > 0n,
    netProfitUnits: estimatedPayoutUnits - amount,
    chosenSideWasEmpty: winningPoolBefore === 0n,
    opposingSideEmpty: opposingPoolAfter === 0n,
    sharesAfter: poolShares(yesPoolAfter, noPoolAfter),
  };
}

export function explainPositionOutcome({market, position, now = Math.floor(Date.now() / 1000)}) {
  if (!market || !position) {
    return {ok: false, error: 'Market and position details are required.', estimatedPayoutUnits: null};
  }
  const amount = parsePoolUnits(position.amount);
  const yesPool = parsePoolUnits(market.yes_pool ?? 0n);
  const noPool = parsePoolUnits(market.no_pool ?? 0n);
  if (amount === null || amount <= 0n) {
    return {ok: false, error: 'Position stake must be greater than zero base units.', estimatedPayoutUnits: null};
  }
  if (yesPool === null || noPool === null) {
    return {ok: false, error: 'Pool balances must be non-negative whole base units.', estimatedPayoutUnits: null};
  }
  if (position.side !== 0 && position.side !== 1) {
    return {ok: false, error: 'Position side must be 0 (YES) or 1 (NO).', estimatedPayoutUnits: null};
  }

  const status = Number(market.status);
  const closed = Number(now) >= Number(market.closes_at);
  const timedOut = Number(now) > Number(market.deadline) && status < 2;
  const totalPool = yesPool + noPool;

  if (timedOut || status === 3) {
    return {
      ok: true,
      error: '',
      kind: 'refund',
      side: position.side,
      sideLabel: position.side === 0 ? 'YES' : 'NO',
      stakeUnits: amount,
      yesPool,
      noPool,
      totalPool,
      winningPool: position.side === 0 ? yesPool : noPool,
      estimatedPayoutUnits: amount,
      remainderUnits: 0n,
      roundedDown: false,
      netProfitUnits: 0n,
      emptyWinningPool: status === 3,
      timedOut,
      shares: poolShares(yesPool, noPool),
    };
  }

  if (status === 2) {
    const outcome = Number(market.outcome);
    if (outcome !== 0 && outcome !== 1) {
      return {ok: false, error: 'Settled market has an invalid outcome value.', estimatedPayoutUnits: null};
    }
    const winningPool = outcome === 0 ? yesPool : noPool;
    if (winningPool <= 0n) {
      return {
        ok: false,
        error: 'Settled winning pool is empty; empty winning pools settle as refundable (status 3).',
        estimatedPayoutUnits: null,
      };
    }
    if (position.side !== outcome) {
      return {
        ok: true,
        error: '',
        kind: 'settled_loss',
        side: position.side,
        sideLabel: position.side === 0 ? 'YES' : 'NO',
        stakeUnits: amount,
        yesPool,
        noPool,
        totalPool,
        winningPool,
        estimatedPayoutUnits: 0n,
        remainderUnits: 0n,
        roundedDown: false,
        netProfitUnits: -amount,
        emptyWinningPool: false,
        timedOut: false,
        shares: poolShares(yesPool, noPool),
      };
    }
    if (amount > winningPool) {
      return {ok: false, error: 'Position stake exceeds the recorded winning pool.', estimatedPayoutUnits: null};
    }
    const numerator = amount * totalPool;
    const estimatedPayoutUnits = numerator / winningPool;
    const remainderUnits = numerator % winningPool;
    return {
      ok: true,
      error: '',
      kind: 'settled_win',
      side: position.side,
      sideLabel: position.side === 0 ? 'YES' : 'NO',
      stakeUnits: amount,
      yesPool,
      noPool,
      totalPool,
      winningPool,
      estimatedPayoutUnits,
      remainderUnits,
      roundedDown: remainderUnits > 0n,
      netProfitUnits: estimatedPayoutUnits - amount,
      emptyWinningPool: false,
      timedOut: false,
      shares: poolShares(yesPool, noPool),
    };
  }

  const estimate = explainLegacyPayout({yesPool, noPool, side: position.side, stake: amount, includesStake: false});
  if (!estimate.ok) return estimate;

  return {
    ok: true,
    error: '',
    kind: status === 0 && !closed ? 'open_estimate' : 'pending_settlement',
    side: position.side,
    sideLabel: estimate.sideLabel,
    stakeUnits: amount,
    yesPool,
    noPool,
    totalPool,
    winningPool: estimate.winningPoolAfter,
    opposingSideEmpty: estimate.opposingSideEmpty,
    estimatedPayoutUnits: estimate.estimatedPayoutUnits,
    remainderUnits: estimate.remainderUnits,
    roundedDown: estimate.roundedDown,
    netProfitUnits: estimate.netProfitUnits,
    emptyWinningPool: false,
    timedOut: false,
    shares: estimate.sharesAfter,
  };
}

export function poolShares(yesPool, noPool) {
  const yes = parsePoolUnits(yesPool);
  const no = parsePoolUnits(noPool);
  if (yes === null || no === null) return null;
  const total = yes + no;
  if (total === 0n) return null;
  const yesPercent = Number(yes * 10_000n / total) / 100;
  return {yes: yesPercent, no: 100 - yesPercent};
}
