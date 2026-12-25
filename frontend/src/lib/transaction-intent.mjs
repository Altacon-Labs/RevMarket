import {Networks, sc} from '../../../shared/stellar.mjs';
import {formatAmount, parseAmount} from '../../../shared/amount.mjs';
import {estimateLegacyPayout} from './pool-math.mjs';

export const MAX_POOL_UNITS = 1_000_000_000_000_000_000n;
export const TESTNET_NAME = 'Stellar Testnet';

export const ACTION_LABELS = Object.freeze({
  stake: 'Stake on a market outcome',
  claim: 'Claim payout or refund',
  request_resolution: 'Request market resolution',
});

function shortAddress(value) {
  return typeof value === 'string' && value.length > 14 ? `${value.slice(0, 6)}…${value.slice(-6)}` : String(value || '');
}

function parsePool(value, name) {
  try {
    const pool = BigInt(value ?? 0);
    if (pool < 0n) throw new Error('negative');
    return pool;
  } catch {
    throw new Error(`Market ${name} is invalid and cannot be previewed.`);
  }
}

function normalizeNetwork(network = {}) {
  const passphrase = network?.networkPassphrase ?? Networks.TESTNET;
  if (passphrase !== Networks.TESTNET) {
    throw new Error('Unsupported network: this release supports Stellar Testnet only. Mainnet transactions are blocked.');
  }
  const contractId = typeof network?.contractId === 'string' ? network.contractId.trim() : '';
  if (!contractId) {
    throw new Error('Contract ID is missing. Transaction previews require a deployed Testnet contract.');
  }
  return {
    id: 'testnet',
    label: TESTNET_NAME,
    passphrase,
    contractId,
    rpcUrl: typeof network?.rpcUrl === 'string' ? network.rpcUrl : '',
  };
}

function requireSource(source) {
  if (!source) throw new Error('Connect Freighter first');
  try {
    sc.address(source);
  } catch {
    throw new Error('The connected account is not a valid Stellar address.');
  }
  return source;
}

function requireMarket(market, rawMarketId) {
  const marketId = Number(rawMarketId);
  if (!Number.isSafeInteger(marketId) || marketId < 0) throw new Error('Invalid market identifier.');
  if (!market || typeof market !== 'object') {
    throw new Error(`Market #${marketId} is not loaded; refresh the market and try again.`);
  }
  const loadedId = Number(market.id);
  if (!Number.isSafeInteger(loadedId) || loadedId !== marketId) {
    throw new Error(`Market #${marketId} does not match the loaded market.`);
  }
  return {market, marketId};
}

function marketSnapshot(market) {
  return {
    id: Number(market.id),
    question: String(market.question || ''),
    kind: typeof market.kind === 'string' ? market.kind : String(market.kind ?? ''),
    status: Number(market.status),
    closesAt: Number(market.closes_at ?? 0),
    deadline: Number(market.deadline ?? 0),
    outcome: Number(market.outcome ?? 0),
    yesPool: parsePool(market.yes_pool, 'YES pool').toString(),
    noPool: parsePool(market.no_pool, 'NO pool').toString(),
  };
}

function positionSnapshot(position) {
  if (position === null || position === undefined) return null;
  let amount;
  try {
    amount = BigInt(position.amount ?? 0);
    if (amount < 0n) throw new Error('negative');
  } catch {
    throw new Error('The loaded position amount is invalid.');
  }
  return {
    amount: amount.toString(),
    side: Number(position.side),
    claimed: Boolean(position.claimed),
  };
}

function parseStakeAmount(value) {
  const raw = typeof value === 'string' ? value.trim() : value === null || value === undefined ? '' : String(value).trim();
  if (!raw) throw new Error('Enter a stake amount in XLM before continuing.');
  try {
    return parseAmount(raw);
  } catch (error) {
    throw new Error(`Invalid stake amount: ${error.message}. Use a positive XLM amount with at most 7 decimals.`);
  }
}

function canonicalArgs(args = {}) {
  const result = {};
  for (const key of Object.keys(args).sort()) {
    const value = args[key];
    result[key] = typeof value === 'bigint' ? value.toString() : value;
  }
  return result;
}

function buildFingerprint({method, source, network, args, market, side, position}) {
  return JSON.stringify({
    version: 1,
    method,
    source,
    network: {passphrase: network.passphrase, contractId: network.contractId},
    args: canonicalArgs(args),
    market,
    side: side ?? null,
    position: position ?? null,
  });
}

export function formatInvocationSummary(method, args = {}) {
  if (method === 'predict') {
    return `predict(user=${args.user}, id=${args.marketId}, side=${args.side}, amount=${args.amountUnits})`;
  }
  if (method === 'claim') {
    return `claim(user=${args.user}, id=${args.marketId})`;
  }
  if (method === 'request') {
    return `request(id=${args.marketId})`;
  }
  const entries = Object.entries(args).map(([key, value]) => `${key}=${typeof value === 'bigint' ? value.toString() : value}`);
  return `${method}(${entries.join(', ')})`;
}

export function formatEstimatedFee(fee) {
  if (fee === null || fee === undefined) return null;
  let stroops;
  try {
    stroops = BigInt(fee);
  } catch {
    throw new Error('Estimated fee must be an integer stroop amount.');
  }
  if (stroops < 0n) throw new Error('Estimated fee cannot be negative.');
  const xlm = `${formatAmount(stroops)} XLM`;
  return {
    stroops: stroops.toString(),
    xlm,
    label: `${xlm} (${stroops} stroops)`,
  };
}

export function attachFeeEstimate(intent, prepared) {
  if (!intent || typeof intent !== 'object') {
    throw new Error('A transaction intent is required before adding a fee estimate.');
  }
  if (!prepared || prepared.fee === undefined || prepared.fee === null) {
    throw new Error('The transaction fee estimate is missing. No signature was requested.');
  }
  if (!prepared.xdr || !prepared.hash) {
    throw new Error('The prepared transaction is incomplete. No signature was requested.');
  }
  return {
    ...intent,
    fee: formatEstimatedFee(prepared.fee),
    prepared: {
      xdr: prepared.xdr,
      hash: prepared.hash,
      fee: BigInt(prepared.fee).toString(),
      sequence: prepared.sequence ?? null,
    },
  };
}

export function buildTransactionIntent(request = {}, context = {}) {
  const source = requireSource(context.source ?? request.source);
  const network = normalizeNetwork(context.network ?? request.network);
  const rawMarketId = request.marketId ?? context.market?.id;
  const marketInput = context.market ?? request.market;
  const {market, marketId} = requireMarket(marketInput, rawMarketId);
  const nowSeconds = Math.floor(Number(context.now ?? Math.floor(Date.now() / 1000)));
  if (!Number.isFinite(nowSeconds)) throw new Error('Current ledger time is unavailable.');
  const yesPool = parsePool(market.yes_pool, 'YES pool');
  const noPool = parsePool(market.no_pool, 'NO pool');
  const snapshot = marketSnapshot(market);
  const {status, closesAt, deadline} = snapshot;

  if (request.type === 'predict') {
    const side = Number(request.side);
    if (!Number.isInteger(side) || (side !== 0 && side !== 1)) {
      throw new Error('Choose YES or NO before previewing the stake.');
    }
    const amountUnits = parseStakeAmount(request.amount);
    if (status !== 0) throw new Error('This market is not open for new positions.');
    if (nowSeconds >= closesAt) throw new Error('This market is closed and cannot accept a stake.');
    if (amountUnits > MAX_POOL_UNITS - yesPool - noPool) {
      throw new Error('Stake would exceed the contract maximum pool size.');
    }
    const position = positionSnapshot(context.position ?? null);
    if (position !== null) {
      throw new Error('You already hold a position in this market. The contract allows one position per market.');
    }
    const sideLabel = side === 0 ? 'YES' : 'NO';
    const estimatedPayout = estimateLegacyPayout({yesPool, noPool, side, stake: amountUnits});
    const args = {user: source, marketId, side, amountUnits};
    const consequences = [
      `Transfers ${formatAmount(amountUnits)} XLM from ${shortAddress(source)} to the market contract.`,
      `The stake joins the ${sideLabel} pool and is held by the contract until settlement or a timeout refund. It cannot be withdrawn early.`,
      `If the market resolves against ${sideLabel}, you lose the full stake. If your side wins, the current legacy proportional estimate is ${formatAmount(estimatedPayout)} XLM (${estimatedPayout.toString()} base units, rounded down); later stakes before close can change final payout.`,
      'The contract allows one position per market; a duplicate stake from the same account is rejected.',
    ];
    return {
      version: 1,
      action: 'stake',
      actionLabel: ACTION_LABELS.stake,
      method: 'predict',
      source,
      network,
      market: snapshot,
      side,
      sideLabel,
      amountUnits,
      amountDisplay: `${formatAmount(amountUnits)} XLM`,
      payoutUnits: null,
      payoutDisplay: null,
      payoutDestination: network.contractId,
      payoutDestinationLabel: 'Stake escrow (market contract)',
      estimatedPayoutUnits: estimatedPayout,
      estimatedPayoutDisplay: `${formatAmount(estimatedPayout)} XLM`,
      position,
      args,
      invocation: formatInvocationSummary('predict', args),
      consequences,
      fee: null,
      prepared: null,
      fingerprint: buildFingerprint({method: 'predict', source, network, args, market: snapshot, side, position}),
    };
  }

  if (request.type === 'claim') {
    const position = positionSnapshot(context.position ?? null);
    if (position === null) throw new Error('No on-chain position was found for this account in this market.');
    const effectiveStatus = status < 2 && nowSeconds > deadline ? 3 : status;
    if (effectiveStatus < 2) {
      throw new Error(effectiveStatus === 1
        ? 'Settlement is not finalized yet. Claim becomes available after resolution or the deadline.'
        : 'This market is not settled or refundable yet.');
    }
    if (position.claimed) throw new Error('This position is already claimed.');
    if (position.side !== 0 && position.side !== 1) throw new Error('The loaded position side is invalid.');
    if (effectiveStatus === 2 && position.side !== snapshot.outcome) {
      throw new Error('This position lost; it has no payout.');
    }
    const stakeAmount = BigInt(position.amount);
    if (stakeAmount <= 0n) throw new Error('This position has no stake to claim.');
    let payoutUnits;
    if (effectiveStatus === 3) {
      payoutUnits = stakeAmount;
    } else {
      const winningPool = snapshot.outcome === 0 ? yesPool : noPool;
      if (winningPool <= 0n) throw new Error('Winning pool is zero; payout cannot be computed.');
      payoutUnits = stakeAmount * (yesPool + noPool) / winningPool;
    }
    const claimKind = effectiveStatus === 3 ? 'refund' : 'payout';
    const args = {user: source, marketId};
    const consequences = claimKind === 'refund'
      ? [
          `Returns ${formatAmount(payoutUnits)} XLM (your original stake) from the market contract to ${source}.`,
          'Marks this position as claimed; the transaction cannot be repeated or undone.',
          'Other participants\' claims are not affected.',
        ]
      : [
          `Sends an estimated payout of ${formatAmount(payoutUnits)} XLM to your connected wallet ${source}.`,
          'The payout uses the contract\'s proportional formula: stake × (YES pool + NO pool) ÷ winning pool, rounded down.',
          'Marks this position as claimed; the transaction cannot be repeated or undone.',
        ];
    return {
      version: 1,
      action: 'claim',
      actionLabel: ACTION_LABELS.claim,
      claimKind,
      method: 'claim',
      source,
      network,
      market: snapshot,
      side: position.side,
      sideLabel: position.side === 0 ? 'YES' : 'NO',
      amountUnits: null,
      amountDisplay: null,
      payoutUnits,
      payoutDisplay: `${formatAmount(payoutUnits)} XLM`,
      payoutDestination: source,
      payoutDestinationLabel: claimKind === 'refund' ? 'Refund destination wallet' : 'Payout destination wallet',
      estimatedPayoutUnits: payoutUnits,
      estimatedPayoutDisplay: `${formatAmount(payoutUnits)} XLM`,
      position,
      args,
      invocation: formatInvocationSummary('claim', args),
      consequences,
      fee: null,
      prepared: null,
      fingerprint: buildFingerprint({method: 'claim', source, network, args, market: snapshot, side: position.side, position}),
    };
  }

  if (request.type === 'request') {
    if (status !== 0) throw new Error('Resolution can only be requested for an open market.');
    if (nowSeconds < closesAt) throw new Error('This market has not closed yet; resolution can be requested after the close time.');
    if (nowSeconds > deadline) throw new Error('The resolution request window has passed; any position is refundable.');
    const args = {marketId};
    const consequences = [
      'Changes the market status from Open to Resolution requested.',
      'No funds are transferred from your wallet by this action.',
      'Only the configured resolver can settle the market after this request. The request cannot be undone.',
    ];
    return {
      version: 1,
      action: 'request_resolution',
      actionLabel: ACTION_LABELS.request_resolution,
      method: 'request',
      source,
      network,
      market: snapshot,
      side: null,
      sideLabel: null,
      amountUnits: null,
      amountDisplay: null,
      payoutUnits: null,
      payoutDisplay: null,
      payoutDestination: null,
      payoutDestinationLabel: null,
      estimatedPayoutUnits: null,
      estimatedPayoutDisplay: null,
      position: null,
      args,
      invocation: formatInvocationSummary('request', args),
      consequences,
      fee: null,
      prepared: null,
      fingerprint: buildFingerprint({method: 'request', source, network, args, market: snapshot, side: null, position: null}),
    };
  }

  throw new Error(`Unsupported transaction action: ${request.type || 'missing'}`);
}

export function buildInvocation(intent) {
  if (!intent || typeof intent !== 'object') throw new Error('Transaction intent is required.');
  if (intent.method === 'predict') {
    return {
      method: 'predict',
      args: [sc.address(intent.source), sc.u32(intent.market.id), sc.u32(intent.side), sc.i128(intent.amountUnits)],
    };
  }
  if (intent.method === 'claim') {
    return {
      method: 'claim',
      args: [sc.address(intent.source), sc.u32(intent.market.id)],
    };
  }
  if (intent.method === 'request') {
    return {
      method: 'request',
      args: [sc.u32(intent.market.id)],
    };
  }
  throw new Error(`Unsupported contract action: ${intent.method || 'missing'}`);
}

function sameSnapshot(first, second) {
  return JSON.stringify(first) === JSON.stringify(second);
}

function invalid(code, message) {
  return {valid: false, code, message};
}

export function validateTransactionIntent(intent, {request = {}, context = {}} = {}) {
  if (!intent || typeof intent !== 'object' || !intent.fingerprint) {
    return invalid('missing_preview', 'No transaction preview is available. Start the action again.');
  }
  const rawSource = context.source ?? request.source;
  if (rawSource !== intent.source) {
    return invalid('account_changed', 'The connected account changed. Close this preview and confirm a new transaction from the current account.');
  }
  const passphrase = context.network?.networkPassphrase ?? request.network?.networkPassphrase ?? Networks.TESTNET;
  const contractId = String(context.network?.contractId ?? request.network?.contractId ?? '').trim();
  if (passphrase !== intent.network.passphrase || contractId !== intent.network.contractId) {
    return invalid('network_changed', 'The network or contract changed. Close this preview and confirm a new transaction on Stellar Testnet.');
  }
  const rawMarketId = Number(request.marketId ?? context.market?.id);
  if (Number.isSafeInteger(rawMarketId) && rawMarketId !== intent.market.id) {
    return invalid('market_changed', 'The market changed. Close this preview and confirm a new transaction for the current market.');
  }

  let current;
  try {
    current = buildTransactionIntent(request, context);
  } catch (error) {
    return invalid('invalid_state', error?.message || 'The transaction is no longer valid. Close this preview and start again.');
  }

  if (current.method !== intent.method) {
    return invalid('action_changed', 'The contract action changed. Close this preview and confirm a new transaction.');
  }
  if (current.market.id !== intent.market.id || !sameSnapshot(current.market, intent.market)) {
    return invalid('market_changed', 'The market data changed. Close this preview and confirm a new transaction with the current market state.');
  }
  if (intent.method === 'predict') {
    if (current.side !== intent.side || current.amountUnits.toString() !== intent.amountUnits.toString()) {
      return invalid('amount_changed', 'The outcome or stake amount changed. Close this preview and confirm a new transaction with the current amount.');
    }
  }
  if (intent.method === 'claim') {
    if (!sameSnapshot(current.position, intent.position)) {
      return invalid('position_changed', 'Your position changed. Close this preview and confirm a new transaction with the current position.');
    }
    if ((current.payoutUnits?.toString() ?? null) !== (intent.payoutUnits?.toString() ?? null) || current.claimKind !== intent.claimKind) {
      return invalid('payout_changed', 'The payout changed. Close this preview and confirm a new transaction with the current payout.');
    }
  }
  if (current.fingerprint !== intent.fingerprint) {
    return invalid('parameters_changed', 'The transaction parameters changed. Close this preview and confirm a new transaction.');
  }
  return {valid: true, code: null, message: null};
}
