import {useEffect, useRef, useState} from 'react';
import {Link, useLocation} from 'react-router-dom';
import {formatAmount} from '../../../shared/amount.mjs';
import {explainLegacyPayout, explainPositionOutcome, poolShares, validateStakeInput} from '../lib/pool-math.mjs';
import {loadMarketDetail, parseMarketId, parseMarketSide} from '../lib/market-path.mjs';
import {fetchPriceCandles} from '../lib/market-data.mjs';
import MarketAvatar from './MarketAvatar.jsx';
import MiniChart from './MiniChart.jsx';
import SettlementEvidence from './SettlementEvidence.jsx';
import ResolverEvidenceReview from './ResolverEvidenceReview.jsx';
import TimestampContext from './TimestampContext.jsx';
import PhosphorIcon from '../icons/PhosphorIcon.jsx';

const chartRanges = {
  day: {label: '24H', seconds: 86_400, granularity: 300},
  week: {label: '7D', seconds: 604_800, granularity: 3_600},
  month: {label: '30D', seconds: 2_592_000, granularity: 21_600},
};

function PoolContextSummary({yesPool, noPool, totalPool, yesShare, noShare, showShares = false, open = false}) {
  return (
    <div className="legacy-pool-summary" aria-label="Current pool context">
      <div className="form-note">
        YES pool: <strong>{formatAmount(yesPool)} XLM</strong> (<code>{yesPool.toString()} base units</code>)
        {showShares && <> · Pool share <strong>{yesShare === null ? '—' : `${yesShare.toFixed(2)}%`}</strong></>}
      </div>
      <div className="form-note">
        NO pool: <strong>{formatAmount(noPool)} XLM</strong> (<code>{noPool.toString()} base units</code>)
        {showShares && <> · Pool share <strong>{noShare === null ? '—' : `${noShare.toFixed(2)}%`}</strong></>}
      </div>
      <div className="form-note">
        Total pool: <strong>{formatAmount(totalPool)} XLM</strong> (<code>{totalPool.toString()} base units</code>)
      </div>
      {showShares && (
        <p className="form-note">
          Legacy payouts use integer division in base units (1 XLM = 10,000,000 base units) rounded down.
          {open ? ' Later stakes before close can change final payouts; empty winning pools settle as refundable.' : ' Empty winning pools settle as refundable.'}
        </p>
      )}
    </div>
  );
}

export default function MarketDetailPage({
  markets,
  positions,
  address,
  source,
  client,
  contractId,
  loading = false,
  onConnect,
  busy,
  now,
  previewMode,
  networkGuidance = null,
  marketDataState = null,
  writeAccess = null,
  checkingNetwork = false,
  onCheckNetwork,
  onPredict,
  onClaim,
  onRequest,
  onRefreshMarket,
}) {
  const location = useLocation();
  const parsedId = parseMarketId(location.hash);
  const marketId = parsedId.valid ? parsedId.id : null;
  const loadedMarket = parsedId.valid ? markets.find(item => Number(item.id) === marketId) || null : null;
  const [side, setSide] = useState(() => parseMarketSide(location.search));
  const [amount, setAmount] = useState('10');
  const [submitError, setSubmitError] = useState('');
  const [range, setRange] = useState('week');
  const [priceSeries, setPriceSeries] = useState(null);
  const [chartLoading, setChartLoading] = useState(false);
  const [chartError, setChartError] = useState('');
  const [directState, setDirectState] = useState({
    key: '',
    status: 'idle',
    market: null,
    position: null,
    error: '',
  });
  const [retryCount, setRetryCount] = useState(0);
  const requestSeq = useRef(0);
  const liveStateRef = useRef({amount, side, market: null, position: null});

  useEffect(() => {
    setSide(parseMarketSide(location.search));
  }, [location.search, location.hash]);

  const requestKey = `${location.hash}|${address || ''}|${source || ''}`;
  const market = loadedMarket || (directState.key === requestKey ? directState.market : null);
  const hasLoadedPosition = parsedId.valid && Boolean(address) && Object.prototype.hasOwnProperty.call(positions, marketId);
  const position = parsedId.valid
    ? hasLoadedPosition
      ? positions[marketId]
      : directState.key === requestKey
        ? directState.position
        : null
    : null;
  liveStateRef.current = {amount, side, market, position};
  const getLiveRequest = () => ({marketId: liveStateRef.current.market?.id, market: liveStateRef.current.market, position: liveStateRef.current.position, side: liveStateRef.current.side, amount: liveStateRef.current.amount});

  useEffect(() => {
    if (!parsedId.valid) {
      requestSeq.current += 1;
      setDirectState({
        key: requestKey,
        status: 'missing',
        market: null,
        position: null,
        error: parsedId.reason === 'missing' ? 'Market identifier is missing from the link.' : 'Market identifier is invalid or out of range.',
      });
      return;
    }

    const needsMarket = !loadedMarket;
    const needsPosition = Boolean(address) && !hasLoadedPosition && Boolean(client) && Boolean(source);
    if (!needsMarket && !needsPosition) {
      requestSeq.current += 1;
      setDirectState({
        key: requestKey,
        status: 'ready',
        market: loadedMarket,
        position: hasLoadedPosition ? positions[marketId] : null,
        error: '',
      });
      return;
    }

    if (needsMarket && loading && (!client || !source)) {
      return;
    }

    let active = true;
    const seq = ++requestSeq.current;
    setDirectState(prev => ({
      key: requestKey,
      status: 'loading',
      market: loadedMarket || (prev.key === requestKey ? prev.market : null),
      position: null,
      error: '',
    }));

    loadMarketDetail({
      hash: location.hash,
      markets,
      positions,
      client,
      source,
      address,
      isCurrent: () => active && requestSeq.current === seq,
    }).then(result => {
      if (!active || requestSeq.current !== seq || !result.committed) return;
      setDirectState({
        key: requestKey,
        status: result.status,
        market: result.market,
        position: result.position,
        error: result.error || '',
      });
    });

    return () => {
      active = false;
    };
  }, [location.hash, requestKey, parsedId.valid, parsedId.reason, marketId, loadedMarket, hasLoadedPosition, address, source, client, loading, retryCount]);

  useEffect(() => {
    if (market?.kind !== 'Price') {
      setPriceSeries(null);
      setChartError('');
      return;
    }
    const controller = new AbortController();
    let active = true;
    const load = async () => {
      setChartLoading(true);
      try {
        const series = await fetchPriceCandles(market.asset, {signal: controller.signal, granularity: chartRanges[range].granularity});
        if (active) {setPriceSeries(series); setChartError('');}
      } catch (error) {
        if (active && error.name !== 'AbortError') setChartError(error.message || 'Price chart is unavailable.');
      } finally {
        if (active) setChartLoading(false);
      }
    };
    load();
    const refresh = setInterval(load, 60_000);
    return () => {active = false; controller.abort(); clearInterval(refresh);};
  }, [market?.id, market?.kind, market?.asset, range]);

  if (!parsedId.valid) {
    return (
      <section className="page-state" role="status">
        <p className="eyebrow">MARKET NOT FOUND</p>
        <h1>Invalid or missing market link</h1>
        <p>{parsedId.reason === 'missing' ? 'This link is missing a market identifier (#id).' : 'The market identifier in this link is malformed or out of range.'}</p>
        <Link className="button button-secondary" to="/markets">Back to markets</Link>
      </section>
    );
  }

  const isFetchingDirect = !market && (loading || directState.key !== requestKey || directState.status === 'loading');
  if (isFetchingDirect) {
    return (
      <section className="page-state" role="status">
        <p className="eyebrow">LOADING MARKET</p>
        <h1>Loading market #{marketId}</h1>
        <p>Fetching market details from Stellar Testnet.</p>
      </section>
    );
  }

  if (!market && directState.status === 'error') {
    return (
      <section className="page-state" role="alert">
        <p className="eyebrow">RPC UNAVAILABLE</p>
        <h1>Could not load market #{marketId}</h1>
        <p>{directState.error || 'The Stellar RPC request failed while reading this market.'}</p>
        <div className="detail-meta">
          <button type="button" className="button button-primary" onClick={() => setRetryCount(c => c + 1)}>Retry</button>
          <Link className="button button-secondary" to="/markets">Back to markets</Link>
        </div>
      </section>
    );
  }

  if (!market) {
    return (
      <section className="page-state" role="status">
        <p className="eyebrow">MARKET NOT FOUND</p>
        <h1>This market is unavailable</h1>
        <p>{directState.error || 'It may have been removed or does not exist on the contract.'}</p>
        <Link className="button button-secondary" to="/markets">Back to markets</Link>
      </section>
    );
  }
  const closed = now >= Number(market.closes_at);
  const timedOut = now > Number(market.deadline) && market.status < 2;
  const canClaim = position && !position.claimed && (market.status === 3 || timedOut || (market.status === 2 && position.side === market.outcome));
  const status = timedOut ? 'Refundable' : closed && market.status === 0 ? 'Closed' : ['Open', 'Resolution requested', 'Settled', 'Refundable'][market.status];
  const yesPool = BigInt(market.yes_pool ?? 0);
  const noPool = BigInt(market.no_pool ?? 0);
  const totalPool = yesPool + noPool;
  const shares = poolShares(yesPool, noPool);
  const yesShare = shares ? shares.yes : null;
  const noShare = shares ? shares.no : null;
  const canPredict = !previewMode && (!writeAccess || writeAccess.allowed) && !closed && market.status === 0 && !position;
  const displayedCandles = priceSeries?.candles.filter(candle => candle.time >= Date.now() - chartRanges[range].seconds * 1000) || [];

  // Match the contract's proportional settlement formula, including this stake and integer floor rounding.
  const stakeValidation = validateStakeInput(amount, {yesPool, noPool});
  const payoutEstimate = stakeValidation.valid
    ? explainLegacyPayout({yesPool, noPool, side, stake: stakeValidation.units})
    : null;
  const estimatedPayout = payoutEstimate?.ok ? payoutEstimate.estimatedPayoutUnits : null;
  const positionOutcome = position && BigInt(position.amount) > 0n
    ? explainPositionOutcome({market, position, now})
    : null;

  const isUserConnected = Boolean(address);
  const walletWritable = networkGuidance ? networkGuidance.writesAllowed : isUserConnected;
  const writesBlocked = isUserConnected && !walletWritable;

  return (
    <div className="market-detail-page">
      <Link className="back-link" to="/markets" state={isModeratedHidden ? {listingExit: {marketId: market.id, reason: activeModeration.reason}} : null}>
        <PhosphorIcon name="arrowLeft" size={14} /> All markets
      </Link>
      {isModeratedHidden && (
        <section
          role="region"
          aria-labelledby="moderation-notice-title"
          data-testid="listing-moderation-notice"
          className="form-note"
          style={{
            display: 'grid',
            gap: '6px',
            padding: '12px 14px',
            marginBottom: '16px',
            border: '1px solid #f5a623',
            borderRadius: '10px',
            background: 'rgba(245, 166, 35, 0.08)',
          }}
        >
          <div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap'}}>
            <strong id="moderation-notice-title" style={{color: '#ffd180'}}>
              Hidden from discovery (moderation)
            </strong>
            <Link className="button button-secondary" to="/markets" state={{listingExit: {marketId: market.id, reason: activeModeration.reason}}}>Exit to markets</Link>
          </div>
          <p className="form-note" style={{margin: 0}}>
            <strong>Reason:</strong> {activeModeration.reason}
          </p>
          <p className="form-note" style={{margin: 0}}>
            {WITHDRAWAL_VS_MODERATION_COPY.moderationSummary} {WITHDRAWAL_VS_MODERATION_COPY.claimsUnaffected}
          </p>
        </section>
      )}
      {moderationEnabled && moderationReady && isListingAdmin && <ListingModerationControls key={market.id} marketId={market.id} contractId={contractId} hidden={isModeratedHidden} onChanged={onModerationChanged} />}
      {moderationEnabled && !moderationReady && <p role="status" className="status-message">Listing moderation status is unavailable. Direct market access remains available.</p>}
      <header className="detail-heading">
        <div className="detail-title-group">
          <MarketAvatar market={market} size="large" />
          <div>
            <p className="eyebrow">{market.kind === 'Price' ? `${market.asset} PRICE MARKET` : 'EVENT MARKET'} · #{market.id}</p>
            <h1>{market.question}</h1>
            <p className="detail-meta">
              <span className="status-pill">{status}</span>
              <span>Total Volume: <strong>{formatAmount(totalPool)} XLM</strong></span>
              <span><TimestampContext value={market.closes_at} inline prefix="Closes " /></span>
            </p>
          </div>
        </div>
        <button className="button button-secondary" onClick={() => navigator.clipboard?.writeText(window.location.href)}>
          Copy link
        </button>
      </header>

      <div className="detail-layout">
        <div className="detail-main-column">
          <section className="detail-chart-panel">
            <div className="detail-section-heading">
              <div>
                <p className="eyebrow">{market.kind === 'Price' ? 'LIVE PRICE HISTORY' : 'LIVE CONTRACT DATA'}</p>
                <h2>{market.kind === 'Price' ? `${market.asset}/USD` : 'Pool distribution'}</h2>
              </div>
              {market.kind === 'Price' ? (
                <div className="chart-range-controls" role="group" aria-label="Chart date range">
                  {Object.entries(chartRanges).map(([id, value]) => (
                    <button key={id} type="button" className={range === id ? 'is-active' : ''} aria-pressed={range === id} onClick={() => setRange(id)}>
                      {value.label}
                    </button>
                  ))}
                </div>
              ) : (
                <span className="detail-period">On-chain</span>
              )}
            </div>
            {market.kind === 'Price' ? (
              chartLoading && !displayedCandles.length ? (
                <div className="detail-chart-empty" role="status">Loading live Coinbase candles…</div>
              ) : chartError ? (
                <div className="detail-chart-empty" role="status">{chartError}</div>
              ) : displayedCandles.length > 1 ? (
                <MiniChart candles={displayedCandles} asset={market.asset} source={priceSeries.source} granularity={priceSeries.granularity} periodLabel={chartRanges[range].label} />
              ) : (
                <div className="detail-chart-empty" role="status">Not enough live candle data for this range.</div>
              )
            ) : (
              <>
                <div className="probability-bar" role="img" aria-label={yesShare === null ? 'Pool shares unavailable for empty pools' : `YES pool share ${yesShare} percent, NO pool share ${noShare} percent`}>
                  <span style={{width: `${yesShare ?? 0}%`}} />
                </div>
                <div className="probability-labels">
                  <span>YES pool <strong>{formatAmount(yesPool)} XLM</strong> · Pool share <strong>{yesShare === null ? '—' : `${yesShare.toFixed(2)}%`}</strong></span>
                  <span>NO pool <strong>{formatAmount(noPool)} XLM</strong> · Pool share <strong>{noShare === null ? '—' : `${noShare.toFixed(2)}%`}</strong></span>
                </div>
                <p className="chart-onchain-note">Computed from the current on-chain YES and NO liquidity pools.</p>
              </>
            )}
          </section>

          <SettlementEvidence
            key={market.id}
            market={market}
            contractId={contractId}
            refundable={timedOut || market.status === 3}
          />
          {(market.status === 1 || market.resolverReview) && (
            <ResolverEvidenceReview market={market} viewerAddress={address} />
          )}
        </div>
        <aside className="detail-trade-column">
          <section className="trade-panel" aria-label="Trade this market">
            <p className="eyebrow">LEGACY ON-CHAIN MARKET</p>
            <h2>{position && BigInt(position.amount) > 0n ? 'Your position' : 'Take a position'}</h2>
            {writesBlocked && (
              <NetworkGuidanceBanner
                guidance={networkGuidance}
                checkingNetwork={checkingNetwork}
                onCheckNetwork={onCheckNetwork}
                variant="compact"
              />
            )}
            {position && BigInt(position.amount) > 0n ? (
              <div className="legacy-position-summary">
                <div className="position-note" role="status">
                  You hold <strong>{position.side === 0 ? 'YES' : 'NO'}</strong> with {formatAmount(position.amount)} XLM staked (<code>{BigInt(position.amount).toString()} base units</code>).
                </div>
                {positionOutcome && !positionOutcome.ok ? (
                  <p className="form-error" role="alert">{positionOutcome.error}</p>
                ) : positionOutcome?.kind === 'refund' ? (
                  <div className="legacy-payout-context" aria-label="Legacy payout calculation context">
                    <p className="position-note">
                      Refund estimate (legacy settlement):{' '}
                      <strong>{formatAmount(positionOutcome.estimatedPayoutUnits)} XLM</strong> (<code>{positionOutcome.estimatedPayoutUnits.toString()} base units</code>)
                    </p>
                    <p className="form-note">
                      {positionOutcome.emptyWinningPool
                        ? 'The settled winning pool is empty (0 base units), so contract settlement marked this market refundable for a 1:1 base-unit refund.'
                        : 'The resolution deadline passed before settlement, so your original stake is eligible for a full base-unit refund.'}
                    </p>
                  </div>
                ) : positionOutcome?.kind === 'settled_loss' ? (
                  <div className="legacy-payout-context" aria-label="Legacy payout calculation context">
                    <p className="position-note">
                      Settled payout (legacy settlement): <strong>0.0000000 XLM</strong> (<code>0 base units</code>)
                    </p>
                    <p className="form-note">
                      The opposing outcome won settlement. Winning pool: {formatAmount(positionOutcome.winningPool)} XLM (<code>{positionOutcome.winningPool.toString()} base units</code>) of {formatAmount(positionOutcome.totalPool)} XLM total pool (<code>{positionOutcome.totalPool.toString()} base units</code>).
                    </p>
                  </div>
                ) : positionOutcome?.ok ? (
                  <div className="legacy-payout-context" aria-label="Legacy payout calculation context">
                    <p className="position-note">
                      {positionOutcome.kind === 'settled_win' ? 'Settled payout (legacy settlement)' : 'Estimated payout (legacy settlement)'}:{' '}
                      <strong>{formatAmount(positionOutcome.estimatedPayoutUnits)} XLM</strong> (<code>{positionOutcome.estimatedPayoutUnits.toString()} base units</code>)
                    </p>
                    <p className="form-note">
                      Current {positionOutcome.sideLabel} pool: {formatAmount(positionOutcome.winningPool)} XLM (<code>{positionOutcome.winningPool.toString()} base units</code>) · Total pool: {formatAmount(positionOutcome.totalPool)} XLM (<code>{positionOutcome.totalPool.toString()} base units</code>).
                    </p>
                    <p className="form-note">
                      Integer settlement rounds down to whole base units (1 XLM = 10,000,000 base units){positionOutcome.roundedDown ? `; this estimate truncates a ${positionOutcome.remainderUnits.toString()}-unit remainder, leaving dust in contract escrow.` : '; any fractional remainder is truncated and remains in contract escrow.'}
                    </p>
                    {positionOutcome.opposingSideEmpty && positionOutcome.kind !== 'settled_win' && (
                      <p className="form-note">
                        Opposing pool is currently empty (0 base units), so your current estimate equals your stake; an empty winning pool at settlement triggers a full refund instead of winner payout.
                      </p>
                    )}
                    {positionOutcome.kind === 'open_estimate' && (
                      <p className="form-note">
                        Current estimate only: later stakes before close can change pool totals and raise or lower your final payout.
                      </p>
                    )}
                  </div>
                ) : null}
              </div>
            ) : canPredict && isUserConnected ? (
              <form
                className="detail-trade-form"
                onSubmit={event => {
                  event.preventDefault();
                  if (!stakeValidation.valid || !payoutEstimate?.ok) {
                    setSubmitError(stakeValidation.error || payoutEstimate?.error || 'Enter a valid stake amount.');
                    return;
                  }
                  setSubmitError('');
                  onPredict(market.id, side, amount, {market, position, getLiveRequest});
                }}
              >
                <div className="trade-outcome yes-outcome">
                  <span>YES pool share</span><strong>{yesShare === null ? '—' : `${yesShare.toFixed(2)}%`}</strong>
                </div>
                <div className="trade-outcome no-outcome">
                  <span>NO pool share</span><strong>{noShare === null ? '—' : `${noShare.toFixed(2)}%`}</strong>
                </div>
                <PoolContextSummary
                  yesPool={yesPool}
                  noPool={noPool}
                  totalPool={totalPool}
                  yesShare={yesShare}
                  noShare={noShare}
                />
                <div className="segmented-control" role="group" aria-label="Choose an outcome">
                  <button type="button" className={side === 0 ? 'yes-selected' : ''} aria-pressed={side === 0} onClick={() => setSide(0)}>YES</button>
                  <button type="button" className={side === 1 ? 'no-selected' : ''} aria-pressed={side === 1} onClick={() => setSide(1)}>NO</button>
                </div>
                <label className="amount-input">
                  <span>Stake</span>
                  <input
                    aria-label="Stake amount in XLM"
                    type="text"
                    inputMode="decimal"
                    value={amount}
                    onChange={event => {
                      setAmount(event.target.value);
                      if (submitError) setSubmitError('');
                    }}
                  />
                  <span>XLM</span>
                </label>
                {!stakeValidation.valid ? (
                  <p className="form-error" role="alert">{stakeValidation.error}</p>
                ) : (
                  <p className="form-note">
                    Proposed stake: <code>{stakeValidation.units.toString()} base units</code> (1 XLM = 10,000,000 base units).
                  </p>
                )}
                {submitError && (
                  <p className="form-error" role="alert">{submitError}</p>
                )}
                <p className="position-note">
                  Estimated payout (legacy settlement):{' '}
                  <strong>{estimatedPayout === null ? '—' : `${formatAmount(estimatedPayout)} XLM`}</strong>
                  {estimatedPayout !== null && <> (<code>{estimatedPayout.toString()} base units</code>)</>}
                </p>
                <div className="legacy-payout-context" aria-label="Legacy payout calculation context">
                  {payoutEstimate?.ok ? (
                    <>
                      <p className="form-note">
                        Post-stake pool if {payoutEstimate.sideLabel} wins: {formatAmount(payoutEstimate.winningPoolAfter)} XLM (<code>{payoutEstimate.winningPoolAfter.toString()} base units</code>) out of {formatAmount(payoutEstimate.totalPoolAfter)} XLM total pool (<code>{payoutEstimate.totalPoolAfter.toString()} base units</code>).
                      </p>
                      <p className="form-note">
                        Integer settlement rounds down to whole base units (<code>stake * totalPool / winningPool</code>){payoutEstimate.roundedDown ? `; this estimate truncates a ${payoutEstimate.remainderUnits.toString()}-unit remainder, leaving dust in contract escrow.` : '; any fractional remainder is truncated and remains in contract escrow.'}
                      </p>
                      {payoutEstimate.chosenSideWasEmpty && payoutEstimate.opposingPoolAfter > 0n ? (
                        <p className="form-note">
                          {payoutEstimate.sideLabel} currently has an empty pre-stake pool (0 base units); you would hold 100% of {payoutEstimate.sideLabel} until later stakes join before close.
                        </p>
                      ) : payoutEstimate.opposingSideEmpty ? (
                        <p className="form-note">
                          Opposing pool is currently empty (0 base units), so payout stays 1:1 until opposing stakes arrive; if settlement finishes with an empty winning pool, stakes are refunded.
                        </p>
                      ) : null}
                    </>
                  ) : (
                    <p className="form-note">
                      Legacy payouts use integer division on 7-decimal base units (1 XLM = 10,000,000 base units), rounded down toward zero.
                    </p>
                  )}
                  <p className="form-note">
                    Current estimate only: later stakes added before close can change pool totals and raise or lower your final payout.
                  </p>
                </div>
                <button type="submit" className="button button-primary market-submit" disabled={busy || writesBlocked || !stakeValidation.valid || !payoutEstimate?.ok}>Confirm position</button>
              </form>
            ) : (
              <>
                {canPredict && !isUserConnected && isUserSignedIn ? (
                  <div className="detail-trade-form">
                    <p className="position-note">Connect Freighter on Stellar Testnet (Test Net) to approve a transaction. Browsing remains read-only.</p>
                    <button type="button" className="button button-primary market-submit" disabled={busy} onClick={onConnect}>Connect Freighter</button>
                  </div>
                ) : !canPlaceOrder ? (
                  <p className="preview-note">Read-only mode: sign in and connect Freighter on Stellar Testnet (Test Net) to trade this market.</p>
                ) : timedOut || market.status === 3 ? (
                  <p className="position-note">This market is refundable. Any unclaimed position can be claimed below.</p>
                ) : closed && market.status === 0 ? (
                  <p className="position-note">Trading is closed. The market can now request resolution.</p>
                ) : (
                  <p className="preview-note">This market is not accepting new positions.</p>
                )}
                <PoolContextSummary
                  yesPool={yesPool}
                  noPool={noPool}
                  totalPool={totalPool}
                  yesShare={yesShare}
                  noShare={noShare}
                  showShares
                  open={!closed && market.status === 0}
                />
              </>
            )}
            {isUserConnected && !previewMode && market.status === 0 && closed && !timedOut && (
              <button type="button" className="button button-secondary market-submit" disabled={busy || writesBlocked} onClick={() => onRequest(market.id, {market, position, getLiveRequest})}>Request resolution</button>
            )}
            {canClaim && (
              <button type="button" className="button button-primary market-submit" disabled={busy || writesBlocked} onClick={() => onClaim(market.id, {market, position, getLiveRequest})}>
                Claim {market.status === 2 ? 'payout' : 'refund'}
              </button>
            )}
          </section>
        </aside>
      </div>
    </div>
  );
}
