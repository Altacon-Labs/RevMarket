import {useEffect, useRef, useState} from 'react';
import {Navigate, Route, Routes, useLocation, useNavigate} from 'react-router-dom';
import {createClient, Networks, normalizeMarket, sc} from '../../shared/stellar.mjs';
import {formatAmount} from '../../shared/amount.mjs';
import {connect, checkWallet, signer, getExistingWalletState, connectWithNetwork, watchWallet, requestFreighterTestnetSwitch} from './lib/wallet.mjs';
import {classifyNetworkDetails, createIdleSwitchRequest, reconcileSwitchRequestWithObservation, buildNetworkGuidance} from './lib/wallet-network.mjs';
import {assertWriteAccess, classifyMarketDataState, evaluateWriteAccess} from './lib/visitor-browse.mjs';
import PhosphorIcon from './icons/PhosphorIcon.jsx';
import {api, clearActivitySession, getCurrentSession, listModeratedListings, logoutActivity, reportActivity, uploadMarketImage} from './lib/backend.mjs';
import {discoverWalletMarketIds, computeExtraMarketIds, hasOpenAmount, describeCoverage} from './lib/position-discovery.mjs';
import {createdMarketId, describeEscrow, prepareLegacyCreate, withLegacyArtwork} from './lib/legacy-create.mjs';
import {attachFeeEstimate, buildInvocation, buildTransactionIntent, validateTransactionIntent} from './lib/transaction-intent.mjs';
import {MOCK_MARKETS} from './lib/mock-data.mjs';
import NetworkGuidanceBanner from './components/NetworkGuidanceBanner.jsx';
import Header from './components/Header.jsx';
import Sidebar from './components/Sidebar.jsx';
import StatsBar from './components/StatsBar.jsx';
import PositionTable from './components/PositionTable.jsx';
import MarketGrid from './components/MarketGrid.jsx';
import CreateMarketModal from './components/CreateMarketModal.jsx';
import TourModal from './components/TourModal.jsx';
import MarketDetailPage from './components/MarketDetailPage.jsx';
import ProfilePage from './components/ProfilePage.jsx';
import SettingsPage from './components/SettingsPage.jsx';
import ReviewerQueuePage from './components/ReviewerQueuePage.jsx';
import InfoPage from './components/InfoPage.jsx';
import NotFoundPage from './components/NotFoundPage.jsx';
import ActivityPage from './components/ActivityPage.jsx';
import PublicationIntentPage from './components/PublicationIntentPage.jsx';
import GuidanceChecklist from './components/GuidanceChecklist.jsx';
import TransactionPreviewDialog from './components/TransactionPreviewDialog.jsx';

const env = import.meta.env;
const statuses = ['Open', 'Resolution requested', 'Settled', 'Refundable'];
let client;
const e2eAdapter = env.VITE_E2E_TEST_MODE === 'true' && typeof window !== 'undefined'
  ? window.__REVMARKET_E2E__
  : null;
try {
  client = e2eAdapter?.client || createClient({rpcUrl: env.VITE_RPC_URL || 'https://soroban-testnet.stellar.org', contractId: env.VITE_CONTRACT_ID});
} catch {
  client = null;
}
const previewMode = !client;
const networkConfig = {
  networkPassphrase: Networks.TESTNET,
  contractId: env.VITE_CONTRACT_ID || '',
  rpcUrl: env.VITE_RPC_URL || 'https://soroban-testnet.stellar.org',
};

function liveRequestFor(request) {
  if (!request) return request;
  const live = typeof request.getLiveRequest === 'function' ? request.getLiveRequest() || {} : {};
  const next = {...request, ...live};
  delete next.getLiveRequest;
  return next;
}

function isClaimable(market, position, now) {
  if (!position || position.claimed) return false;
  if (market.status === 3 || (market.status < 2 && now > Number(market.deadline))) return true;
  return market.status === 2 && position.side === market.outcome;
}

export default function App({privyEnabled = false, ready = false, authenticated = false, user = null, onLogin, onLogout}) {
  const [address, setAddress] = useState('');
  const [observedNetwork, setObservedNetwork] = useState(() => classifyNetworkDetails(null));
  const [switchRequest, setSwitchRequest] = useState(createIdleSwitchRequest);
  const [checkingNetwork, setCheckingNetwork] = useState(false);
  const networkGuidance = buildNetworkGuidance({address, observed: observedNetwork, switchRequest});
  const walletWritable = networkGuidance.writesAllowed;
  const writesBlocked = Boolean(address && !walletWritable);
  const [markets, setMarkets] = useState([]);
  const [marketDataState, setMarketDataState] = useState(() => classifyMarketDataState({client, source: env.VITE_READ_ACCOUNT || ''}));
  const writeAccess = evaluateWriteAccess({address, walletWritable, marketDataState, networkGuidance});
  const [positions, setPositions] = useState({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [search, setSearch] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [escrow, setEscrow] = useState(null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    try {return localStorage.getItem('revmarket.sidebar-collapsed') === 'true';} catch {return false;}
  });
  const [activeFilter, setActiveFilter] = useState('all');
  const [loading, setLoading] = useState(true);
  const [lastAction, setLastAction] = useState('');
  const [transactionPreview, setTransactionPreview] = useState(null);
  const [now, setNow] = useState(Math.floor(Date.now() / 1000));
  const location = useLocation();
  const routerNavigate = useNavigate();
  const actionLock = useRef(false);
  const previewSeq = useRef(0);
  const source = address || env.VITE_READ_ACCOUNT;
  const currentSource = useRef(source);
  currentSource.current = source;
  const currentAddress = useRef(address);
  currentAddress.current = address;
  const [promptDismissed, setPromptDismissed] = useState(false);
  const [activitySession, setActivitySession] = useState(null);
  const [moderations, setModerations] = useState(null);
  const [moderationError, setModerationError] = useState('');
  const [moderationRefresh, setModerationRefresh] = useState(0);
  const moderationEnabled = !previewMode && Boolean(networkConfig.contractId);
  function refreshModeration() {
    setModerations(null);
    setModerationError('');
    setModerationRefresh(value => value + 1);
  }
  const [positionCoverage, setPositionCoverage] = useState({complete: true, hasGaps: false, extraCount: 0});
  const [tourOpen, setTourOpen] = useState(() => !isTourSeen());

  useEffect(() => {
    if (!moderationEnabled) return;
    let active = true;
    let sequence = 0;
    const controller = new AbortController();
    async function load() {
      const current = ++sequence;
      try {
        const rows = await listModeratedListings({contractId: networkConfig.contractId, signal: controller.signal});
        if (active && current === sequence) {setModerations(rows); setModerationError('');}
      } catch (error) {
        if (active && current === sequence) {setModerations(null); setModerationError(error.message || 'Listing moderation unavailable.');}
      }
    }
    load();
    const timer = setInterval(load, 30000);
    window.addEventListener('focus', load);
    return () => {active = false; controller.abort(); clearInterval(timer); window.removeEventListener('focus', load);};
  }, [moderationEnabled, moderationRefresh]);

  useEffect(() => {
    let active = true;
    getCurrentSession()
      .then(session => {if (active) setActivitySession(session);})
      .catch(() => {if (active) setActivitySession(null);});
    return () => {active = false;};
  }, [address]);

  // Discover an existing Freighter connection without prompting for access.
  useEffect(() => {
    let cancelled = false;
    async function checkAutoConnect() {
      if (address) return;
      try {
        const existing = await getExistingWalletState();
        if (!cancelled && existing.address) {
          setAddress(existing.address);
          setObservedNetwork(existing.observed);
          setSwitchRequest(previous => reconcileSwitchRequestWithObservation(previous, existing.observed));
        }
      } catch {}
    }
    restoreWallet().catch(() => {});
    return () => { cancelled = true; };
  }, [address]);

  // Observe live Freighter account/network changes while connected
  useEffect(() => {
    if (!address) return;
    return watchWallet(({address: nextAddress, observed}) => {
      if (nextAddress && nextAddress !== currentAddress.current) {
        setAddress(nextAddress);
        setPositions({});
        setObservedNetwork(observed);
        setSwitchRequest(createIdleSwitchRequest());
        setMessage(
          observed.supported
            ? 'Freighter account changed. Observed network: Stellar Testnet.'
            : `Freighter account changed in read-only mode. Observed: ${observed.label}. Switch Freighter to Stellar Testnet to enable writes.`,
        );
        return;
      }
      setObservedNetwork(observed);
      setSwitchRequest(previous => reconcileSwitchRequestWithObservation(previous, observed));
    });
  }, [address]);

  async function refresh(isInitial = false) {
    if (isInitial) {
      setLoading(true);
    }
    try {
      if (!client || !source) {
        setMarketDataState(classifyMarketDataState({client, source}));
        setMarkets(MOCK_MARKETS);
        return;
      }
      const count = await client.read(source, 'count');
      if (count > 1000) throw new Error('Market list exceeds supported limit');
      if (count === 0) {
        setMarketDataState(classifyMarketDataState({client, source, count: 0}));
        setMarkets([]);
        setPositions({});
        return;
      }

      // --- Window: most-recent 50 markets (home page) ---
      const windowStart = Math.max(0, count - 50);
      const nextMarkets = [];
      const nextPositions = {};
      for (let id = windowStart; id < count; id++) {
        nextMarkets.push({id, ...normalizeMarket(await client.read(source, 'get_market', [sc.u32(id)]))});
        if (address) nextPositions[id] = await client.read(source, 'get_position', [sc.u32(id), sc.address(address)]);
      }
      if (currentSource.current !== source) return;

      // --- Extended wallet scan: positions beyond the 50-market window ---
      let extraCount = 0;
      let coverageComplete = true;
      let coverageHasGaps = false;
      if (address && windowStart > 0) {
        const {marketIds, hasGaps, fresh, unavailable} = await discoverWalletMarketIds(api);
        if (currentSource.current !== source) return;

        const extraIds = computeExtraMarketIds(marketIds, windowStart);
        for (const id of extraIds) {
          if (currentSource.current !== source) return;
          try {
            const position = await client.read(source, 'get_position', [sc.u32(id), sc.address(address)]);
            if (!hasOpenAmount(position)) continue;
            const market = {id, ...normalizeMarket(await client.read(source, 'get_market', [sc.u32(id)]))};
            nextMarkets.push(market);
            nextPositions[id] = position;
            extraCount++;
          } catch {
            // Single market fetch failure must not block the rest
          }
        }
        const coverage = describeCoverage({fresh, hasGaps, unavailable, extraCount});
        coverageComplete = coverage.complete;
        coverageHasGaps = coverage.hasGaps;
      }

      if (currentSource.current !== source) return;
      setMarketDataState(classifyMarketDataState({client, source, count}));
      setMarkets(nextMarkets.sort((a, b) => b.id - a.id));
      setPositions(nextPositions);
      setPositionCoverage({complete: coverageComplete, hasGaps: coverageHasGaps, extraCount});
    } catch (err) {
      if (currentSource.current !== source) return;
      setMarketDataState(classifyMarketDataState({client, source, error: err}));
      setMarkets([]);
      setPositions({});
    } finally {
      if (isInitial) {
        setLoading(false);
      }
    }
  }

  async function runAction(action, onError) {
    if (actionLock.current) return;
    actionLock.current = true;
    setBusy(true);
    try {
      await action();
    } catch (error) {
      setMessage(error.message || 'The action could not be completed.');
      onError?.(error);
    } finally {
      actionLock.current = false;
      setBusy(false);
    }
  }

  async function refreshMarket(marketId) {
    if (!client || !source) return;
    try {
      const updatedMarket = {id: marketId, ...normalizeMarket(await client.read(source, 'get_market', [sc.u32(marketId)]))};
      setMarkets(prev => {
        const exists = prev.some(m => Number(m.id) === marketId);
        return exists
          ? prev.map(m => Number(m.id) === marketId ? updatedMarket : m)
          : [updatedMarket, ...prev];
      });
      if (address) {
        const updatedPosition = await client.read(source, 'get_position', [sc.u32(marketId), sc.address(address)]);
        setPositions(prev => ({...prev, [marketId]: updatedPosition}));
      }
    } catch {
      // best-effort; full refresh will catch it
    }
  }

  async function send(method, args, marketId = null) {
    assertWriteAccess({address, walletWritable, marketDataState, networkGuidance});
    if (!client) throw new Error('On-chain actions are unavailable in preview mode.');
    await checkWallet(address);
    setMessage('Review the transaction in Freighter; awaiting confirmation…');
    const result = await client.write(address, signer(address), method, args);
    setMessage(`Confirmed: ${result.hash}`);
    try {
      await reportActivity(address, method, result.hash);
    } catch {
      setMessage(`Confirmed: ${result.hash}. Activity service unavailable; the transaction remains confirmed.`);
    }
    setLastAction(result.hash);
    // Always refresh the specific market immediately so direct-link and out-of-50 markets update
    if (marketId !== null) await refreshMarket(marketId);
    await refresh();
    return result;
  }

  function currentActionContext(request) {
    const live = liveRequestFor(request);
    const marketId = Number(live?.marketId);
    return {
      source: address,
      now,
      network: networkConfig,
      market: live?.market ?? markets.find(item => Number(item.id) === marketId) ?? null,
      position: Object.prototype.hasOwnProperty.call(live || {}, 'position')
        ? live.position
        : Object.prototype.hasOwnProperty.call(positions, marketId)
          ? positions[marketId] ?? null
          : null,
    };
  }

  function invalidateTransactionPreview(code, message) {
    setTransactionPreview(previous => previous ? {...previous, status: 'invalid', invalidReason: {code, message}, error: message} : previous);
  }

  async function openTransactionPreview(request) {
    if (actionLock.current) return;
    const access = evaluateWriteAccess({address, walletWritable, marketDataState, networkGuidance});
    if (!access.allowed) {
      setMessage(access.reason);
      return;
    }
    if (!client) {
      setMessage('On-chain actions are unavailable in preview mode.');
      return;
    }
    const liveRequest = liveRequestFor(request);
    let intent;
    try {
      intent = buildTransactionIntent(liveRequest, currentActionContext(liveRequest));
    } catch (error) {
      setMessage(error.message || 'This transaction cannot be prepared.');
      return;
    }
    const previewId = ++previewSeq.current;
    actionLock.current = true;
    setBusy(true);
    setMessage('');
    setTransactionPreview({id: previewId, status: 'preparing', request, intent, prepared: null, error: '', invalidReason: null});
    try {
      await checkWallet(address);
      if (previewSeq.current !== previewId) return;
      const invocation = buildInvocation(intent);
      const prepared = await client.previewTransaction(address, invocation.method, invocation.args);
      if (previewSeq.current !== previewId) return;
      const withFee = attachFeeEstimate(intent, prepared);
      setTransactionPreview(previous => previous && previous.id === previewId ? {...previous, status: 'ready', intent: withFee, prepared} : previous);
    } catch (error) {
      if (previewSeq.current === previewId) {
        setTransactionPreview(previous => previous && previous.id === previewId ? {...previous, status: 'error', error: error.message || 'Could not prepare the transaction preview.'} : previous);
      }
    } finally {
      actionLock.current = false;
      setBusy(false);
    }
  }

  function closeTransactionPreview() {
    previewSeq.current += 1;
    setTransactionPreview(null);
  }

  function confirmTransactionPreview() {
    const active = transactionPreview;
    if (!active || active.status !== 'ready') {
      setMessage('No prepared transaction is ready to confirm.');
      return;
    }
    runAction(async () => {
      if (previewSeq.current !== active.id) throw new Error('This preview is no longer current. Close it and start again.');
      if (!client) throw new Error('On-chain actions are unavailable in preview mode.');
      if (!address) throw new Error('Connect Freighter first');
      try {
        await checkWallet(address);
      } catch (error) {
        const message = `${error.message || 'The wallet account or network changed.'} Close this preview and confirm a new transaction.`;
        invalidateTransactionPreview('wallet_changed', message);
        throw new Error(message);
      }
      if (previewSeq.current !== active.id) throw new Error('This preview was closed before confirmation.');
      const liveRequest = liveRequestFor(active.request);
      const validation = validateTransactionIntent(active.intent, {request: liveRequest, context: currentActionContext(liveRequest)});
      if (!validation.valid) {
        invalidateTransactionPreview(validation.code, validation.message);
        throw new Error(validation.message);
      }
      setTransactionPreview(previous => previous && previous.id === active.id ? {...previous, error: ''} : previous);
      setMessage('Review the transaction in Freighter; awaiting confirmation…');
      let signedXdr;
      try {
        signedXdr = await client.signPreview(active.prepared, signer(address));
      } catch (error) {
        const message = error.message || 'Transaction signature declined';
        if (/Wallet account changed|Switch Freighter to Stellar Testnet|signer changed|does not match the confirmed preview/i.test(message)) {
          const invalidMessage = `${message} Close this preview and confirm a new transaction.`;
          invalidateTransactionPreview('wallet_changed', invalidMessage);
          throw new Error(invalidMessage);
        }
        setTransactionPreview(previous => previous && previous.id === active.id ? {...previous, error: message} : previous);
        throw error;
      }
      let result;
      try {
        result = await client.writePrepared(signedXdr, active.prepared.hash);
      } catch (error) {
        const message = error.message || 'Transaction submission failed.';
        setTransactionPreview(previous => previous && previous.id === active.id ? {...previous, status: 'error', error: message} : previous);
        throw error;
      }
      setMessage(`Confirmed: ${result.hash}`);
      try {
        await reportActivity(address, active.intent.method, result.hash);
      } catch {
        setMessage(`Confirmed: ${result.hash}. Activity service unavailable; the transaction remains confirmed.`);
      }
      setLastAction(result.hash);
      setTransactionPreview(null);
      previewSeq.current += 1;
      await refresh();
      return result;
    });
  }

  useEffect(() => {
    if (!transactionPreview || transactionPreview.status !== 'ready') return;
    const liveRequest = liveRequestFor(transactionPreview.request);
    const validation = validateTransactionIntent(transactionPreview.intent, {request: liveRequest, context: currentActionContext(liveRequest)});
    if (!validation.valid) {
      setTransactionPreview(previous => previous && previous.id === transactionPreview.id
        ? {...previous, status: 'invalid', invalidReason: {code: validation.code, message: validation.message}, error: validation.message}
        : previous);
    }
  }, [transactionPreview?.id, transactionPreview?.status, address, markets, positions, source, now]);

  useEffect(() => {
    if (!transactionPreview || transactionPreview.status !== 'ready' || !address) return;
    let stopped = false;
    const timer = setInterval(() => {
      checkWallet(address).catch(error => {
        if (stopped) return;
        const message = `${error.message || 'The wallet account or network changed.'} Close this preview and confirm a new transaction.`;
        setTransactionPreview(previous => previous && previous.id === transactionPreview.id
          ? {...previous, status: 'invalid', invalidReason: {code: 'wallet_changed', message}, error: message}
          : previous);
      });
    }, 2000);
    return () => {stopped = true; clearInterval(timer);};
  }, [transactionPreview?.id, transactionPreview?.status, address]);

  async function connectWallet() {
    const {address: wallet, observed} = await connectWithNetwork();
    setAddress(wallet);
    setObservedNetwork(observed);
    setSwitchRequest(previous => reconcileSwitchRequestWithObservation(previous, observed));
    setMessage(
      observed.supported
        ? 'Wallet connected. Observed network: Stellar Testnet.'
        : `Wallet connected in read-only mode. Observed: ${observed.label}. Switch Freighter to Test Net (Stellar Testnet) to enable writes.`,
    );
  }

  async function checkFreighterNetwork() {
    if (checkingNetwork) return;
    setCheckingNetwork(true);
    try {
      const {observed, switchRequest: nextRequest} = await requestFreighterTestnetSwitch();
      setObservedNetwork(observed);
      setSwitchRequest(nextRequest);
      setMessage(nextRequest.message);
    } finally {
      setCheckingNetwork(false);
    }
  }

  async function disconnectWallet() {
    ++walletRequest.current;
    setWalletOptIn(false);
    setAddress('');
    setPositions({});
    setObservedNetwork(classifyNetworkDetails(null));
    setSwitchRequest(createIdleSwitchRequest());
    setPositionCoverage({complete: true, hasGaps: false, extraCount: 0});
    await logoutActivity().catch(() => {});
    setMessage('Wallet disconnected.');
  }

  async function logoutApp() {
    let sessionError = null;
    try {
      await logoutActivity();
    } catch (error) {
      sessionError = error;
      clearActivitySession();
    }
    try {
      await onLogout?.();
    } finally {
      if (sessionError) setMessage(`RevMarket signed out, but the backend session could not be cleared: ${sessionError.message}`);
    }
  }

  async function createMarket({kind, category, question, asset, target, closes, description, imageFile}) {
    const prepared = prepareLegacyCreate({kind, category, question, asset, target, closes, description, hasArtwork: Boolean(imageFile)}, {now: Math.floor(Date.now() / 1000)});
    assertWriteAccess({address, walletWritable, marketDataState, networkGuidance});

    let imageCid = '';
    if (imageFile) {
      try {
        imageCid = await uploadMarketImage(imageFile, address, () => currentAddress.current === address);
      } catch (uploadError) {
        throw Object.assign(new Error(`Artwork upload failed (${uploadError.message}). Nothing was signed and your details are kept.`), {code: 'ARTWORK_UPLOAD'});
      }
    }
    const market = withLegacyArtwork(prepared, imageCid);

    const result = await send('create', [
      sc.address(address),
      sc.text(market.question),
      sc.text(market.descriptionCid),
      sc.text(market.imageCid),
      sc.kind(market.priceAsset, market.threshold),
      sc.u64(market.closesAt)
    ]);
    setShowCreate(false);
    setMessage(`Market #${createdMarketId(result)} created. Transaction ${result.hash}`);
  }

  useEffect(() => {
    if (!showCreate || !client) return;
    let stopped = false;
    setEscrow(null);
    client.deploymentToken().then(
      token => {if (!stopped) setEscrow(describeEscrow(token));},
      () => {if (!stopped) setEscrow({error: 'Could not read the collateral this market contract escrows. Close and reopen to retry.'});},
    );
    return () => {stopped = true;};
  }, [showCreate]);

  useEffect(() => {
    let stopped = false;
    const load = (initial) => refresh(initial).catch(error => {if (!stopped) setMessage(error.message);});
    load(true);
    // Silent background poll every 30 seconds without interrupting UI
    const timer = setInterval(() => load(false), 30000);
    return () => {stopped = true; clearInterval(timer);};
  }, [source]);

  useEffect(() => {
    const timer = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    try {localStorage.setItem('revmarket.sidebar-collapsed', String(sidebarCollapsed));} catch {}
  }, [sidebarCollapsed]);

  const normalizedSearch = search.trim().toLowerCase();
  const {visibleMarkets: discoveryMarkets} = partitionDiscoveryMarkets(moderationEnabled && !moderations ? [] : markets, moderations || []);
  const matchingMarkets = discoveryMarkets
    .filter(market => !normalizedSearch || market.question.toLowerCase().includes(normalizedSearch))
    .filter(market => activeFilter === 'all' || (activeFilter === 'price' && market.kind === 'Price') || (activeFilter === 'event' && market.kind === 'Event'));
  const positionRows = markets.filter(market => positions[market.id] && BigInt(positions[market.id].amount) > 0n).map(market => ({
    market,
    position: positions[market.id],
    claimable: isClaimable(market, positions[market.id], now),
    timedOut: market.status < 2 && now > Number(market.deadline),
    statusLabel: market.status === 0 && now >= Number(market.closes_at) ? 'Closed' : statuses[market.status],
  }));
  const stats = [
    {label: 'Open positions', value: positionRows.filter(row => row.market.status < 2 && !row.timedOut).length, detail: `Across ${positionRows.length} markets`, icon: 'wallet'},
    {label: 'Total staked', value: `${formatAmount(positionRows.reduce((total, row) => total + BigInt(row.position.amount), 0n))} XLM`, detail: 'Current contract positions', icon: 'currency'},
    {label: 'Ready to claim', value: positionRows.filter(row => row.claimable).length, detail: 'Winnings or refunds', icon: 'chart'},
    {label: 'Settled wins', value: positionRows.filter(row => row.market.status === 2 && row.position.side === row.market.outcome).length, detail: 'In loaded positions', icon: 'target'},
  ];
  const counts = {
    markets: discoveryMarkets.length,
    price: discoveryMarkets.filter(market => market.kind === 'Price').length,
    event: discoveryMarkets.filter(market => market.kind === 'Event').length,
    positions: Object.values(positions).filter(position => position && BigInt(position.amount) > 0n).length,
  };
  const visiblePositionRows = positionRows.filter(row => !normalizedSearch || row.market.question.toLowerCase().includes(normalizedSearch));
  const notifications = [
    ...(lastAction ? [{id: 'confirmed-transaction', icon: 'pulse', title: 'Transaction confirmed', description: `${lastAction.slice(0, 12)}…`, action: 'View activity', page: 'activity'}] : []),
    ...positionRows.filter(row => row.claimable).map(row => ({id: `claim-${row.market.id}`, icon: 'wallet', title: row.market.status === 2 ? 'Winnings ready to claim' : 'Refund ready to claim', description: row.market.question, action: 'View positions', page: 'positions'})),
    ...positionRows.filter(row => row.market.status === 0 && now >= Number(row.market.closes_at) && !row.timedOut).map(row => ({id: `request-${row.market.id}`, icon: 'info', title: 'Settlement can be requested', description: row.market.question, action: 'View positions', page: 'positions'})),
    ...positionRows.filter(row => row.market.status === 1).map(row => ({id: `pending-${row.market.id}`, icon: 'refresh', title: 'Settlement in progress', description: row.market.question, action: 'View positions', page: 'positions'})),
  ].slice(0, 8);
  const activePage = location.pathname === '/markets/price' ? 'price' : location.pathname === '/markets/event' ? 'event' : location.pathname === '/positions' ? 'positions' : location.pathname === '/activity' ? 'activity' : location.pathname === '/review-queue' ? 'reviewQueue' : location.pathname === '/settings' ? 'settings' : location.pathname === '/profile' ? 'profile' : 'markets';
  const pagePaths = {markets: '/markets', price: '/markets/price', event: '/markets/event', positions: '/positions', activity: '/activity', reviewQueue: '/review-queue', settings: '/settings', profile: '/profile'};
  const navigate = page => routerNavigate(pagePaths[page] || '/markets');
  const requestResolution = (marketId, context = {}) => openTransactionPreview({type: 'request', marketId, ...context});
  const claimPosition = (marketId, context = {}) => openTransactionPreview({type: 'claim', marketId, ...context});
  const predict = (marketId, side, amount, context = {}) => openTransactionPreview({type: 'predict', marketId, side, amount, ...context});
  const marketProps = {
    markets: matchingMarkets,
    positions,
    busy,
    now,
    previewMode: previewMode || marketDataState.isDemo || marketDataState.isUnavailable,
    marketDataState,
    loading,
    search,
    onSearch: setSearch,
    activeFilter,
    onFilterChange: setActiveFilter,
    onPredict: predict,
    onClaim: claimPosition,
    onRequest: requestResolution
  };

  return <div className="app-shell">
    <Header address={address} busy={busy} previewMode={previewMode} networkGuidance={networkGuidance} checkingNetwork={checkingNetwork} onCheckNetwork={checkFreighterNetwork} search={search} onSearch={setSearch} sidebarCollapsed={sidebarCollapsed} onToggleSidebar={() => setSidebarCollapsed(value => !value)} onConnect={() => runAction(connectWallet)} onDisconnect={() => runAction(disconnectWallet)} onLogin={onLogin} onLogout={logoutApp} authenticated={authenticated} authEnabled={privyEnabled && ready} onActivity={() => navigate('activity')} onCreate={() => setShowCreate(true)} notifications={notifications} onNavigate={navigate} />
    <div className={`workspace${sidebarCollapsed ? ' is-sidebar-collapsed' : ''}`}>
      <Sidebar activePage={activePage} counts={counts} collapsed={sidebarCollapsed} address={address} onNavigate={navigate} canReviewQueue={Boolean(activitySession?.canReviewQueue)} onTour={() => setTourOpen(true)} />
      <main className="main-content">
        {authenticated && !address && !promptDismissed && (
          <div
            className="wallet-prompt-banner"
            role="region"
            aria-labelledby="wallet-prompt-title"
            onKeyDown={event => {
              if (event.key === 'Escape') {
                event.preventDefault();
                setPromptDismissed(true);
                setMessage('Connect Freighter notice dismissed.');
              }
            }}
          >
            <div className="wallet-prompt-content">
              <div className="wallet-prompt-icon"><PhosphorIcon name="wallet" size={20} /></div>
              <div className="wallet-prompt-text">
                <h2 id="wallet-prompt-title">Connect Freighter to trade on Stellar</h2>
                <p>You are signed in. Connect your Freighter extension wallet to place predictions and manage positions.</p>
              </div>
            </div>
            <div className="wallet-prompt-actions">
              <button className="button button-primary" disabled={busy} onClick={() => runAction(connectWallet)}>Connect Freighter</button>
              <button className="button button-quiet" aria-label="Dismiss banner" onClick={() => {setPromptDismissed(true); setMessage('Connect Freighter notice dismissed.');}}>Dismiss</button>
            </div>
          </div>
        )}
        {message && <p className="status-message" role="status" aria-live="polite" aria-atomic="true">{message}</p>}
        {location.pathname.startsWith('/markets') && location.state?.listingExit && <section className="workspace-panel" role="status"><p>Market #{location.state.listingExit.marketId} was hidden from discovery. Reason: {location.state.listingExit.reason}</p><button className="button button-secondary" onClick={() => routerNavigate(location.pathname, {replace: true, state: null})}>Dismiss</button></section>}
        {location.pathname.startsWith('/markets') && moderationEnabled && moderationError && <section className="workspace-panel" role="alert"><p>Discovery is unavailable until moderation can be checked. Direct links and positions remain available. {moderationError}</p><button className="button button-secondary" onClick={refreshModeration}>Retry</button></section>}
        {location.pathname.startsWith('/markets') && marketDataState.banner && (
          <section className="workspace-panel" role={marketDataState.isUnavailable ? 'alert' : 'status'}>
            <p><strong>{marketDataState.label}:</strong> {marketDataState.banner}</p>
            {marketDataState.isUnavailable && (
              <button type="button" className="button button-secondary" disabled={busy} onClick={() => runAction(() => refresh(true))}>Retry</button>
            )}
          </section>
        )}
        {location.pathname.startsWith('/markets') && <GuidanceChecklist key={address || 'anonymous'} address={address} />}
        <Routes>
          <Route path="/" element={<Navigate to="/markets" replace />} />
          <Route path="/markets" element={<><div className="page-heading"><div><p className="eyebrow">PREDICTION MARKETS</p><h1>Prediction markets</h1></div></div><MarketGrid {...marketProps} showLiveRow /></>} />
          <Route path="/markets/price" element={<><div className="page-heading"><div><p className="eyebrow">PRICE MARKETS</p><h1>Price markets</h1></div></div><MarketGrid {...marketProps} markets={matchingMarkets.filter(market => market.kind === 'Price')} /></>} />
          <Route path="/markets/event" element={<><div className="page-heading"><div><p className="eyebrow">EVENT MARKETS</p><h1>Event markets</h1></div></div><MarketGrid {...marketProps} markets={matchingMarkets.filter(market => market.kind === 'Event')} /></>} />
          <Route path="/event/:slug" element={<MarketDetailPage markets={markets} positions={positions} address={address} source={source} client={client} contractId={env.VITE_CONTRACT_ID} loading={loading} networkGuidance={networkGuidance} marketDataState={marketDataState} writeAccess={writeAccess} checkingNetwork={checkingNetwork} onCheckNetwork={checkFreighterNetwork} onConnect={() => runAction(connectWallet)} busy={busy} now={now} previewMode={previewMode || marketDataState.isDemo || marketDataState.isUnavailable} onPredict={predict} onClaim={claimPosition} onRequest={requestResolution} />} />
          <Route path="/positions" element={<><div className="page-heading"><div><p className="eyebrow">YOUR ACCOUNT</p><h1>Open positions</h1></div><button className="button button-quiet" disabled={busy || !client} onClick={() => runAction(refresh)}>Refresh</button></div><StatsBar stats={stats} /><section className="workspace-panel"><div className="panel-heading"><div><h2>Positions</h2><p>{positionRows.length} position{positionRows.length !== 1 ? 's' : ''} loaded from the contract{positionCoverage.extraCount > 0 ? ` (${positionCoverage.extraCount} from earlier markets)` : ''}</p></div></div>{!positionCoverage.complete && address && <p className="status-message" role="status" aria-live="polite">{positionCoverage.hasGaps ? 'Position history may be incomplete — the activity indexer has gaps. Some older positions could be missing.' : 'Scanning older markets for your positions; coverage may be partial.'}</p>}<PositionTable rows={visiblePositionRows} busy={busy} writesBlocked={writesBlocked} onClaim={claimPosition} onRequest={requestResolution} /></section></>} />
          <Route path="/profile" element={<ProfilePage address={address} busy={busy} authEnabled={privyEnabled && ready} authenticated={authenticated} user={user} networkGuidance={networkGuidance} checkingNetwork={checkingNetwork} onCheckNetwork={checkFreighterNetwork} onLogin={onLogin} onLogout={logoutApp} onConnect={() => runAction(connectWallet)} onDisconnect={() => runAction(disconnectWallet)} onClaim={claimPosition} onRequest={requestResolution} stats={stats} positionRows={visiblePositionRows} positionCoverage={positionCoverage} />} />
          <Route path="/activity" element={<ActivityPage address={address} lastAction={lastAction} authEnabled={privyEnabled && ready} networkGuidance={networkGuidance} checkingNetwork={checkingNetwork} onCheckNetwork={checkFreighterNetwork} onConnect={() => runAction(connectWallet)} />} />
          <Route path="/drafts/:draftId/publish" element={<PublicationIntentPage now={now} />} />
          <Route path="/drafts/:draftId/revisions/:revisionId/publish" element={<PublicationIntentPage now={now} />} />
          <Route path="/publication-intents/:intentId" element={<PublicationIntentPage now={now} />} />
          <Route path="/review-queue" element={<ReviewerQueuePage />} />
          <Route path="/settings" element={<SettingsPage address={address} busy={busy} authenticated={authenticated} authEnabled={privyEnabled && ready} user={user} contractId={env.VITE_CONTRACT_ID} rpcUrl={env.VITE_RPC_URL || 'https://soroban-testnet.stellar.org'} networkGuidance={networkGuidance} checkingNetwork={checkingNetwork} onCheckNetwork={checkFreighterNetwork} onLogin={onLogin} onLogout={logoutApp} onConnect={() => runAction(connectWallet)} onDisconnect={() => runAction(disconnectWallet)} />} />
          <Route path="/how-to-use" element={<InfoPage page="how-to-use" />} />
          <Route path="/how-it-works" element={<InfoPage page="how-it-works" />} />
          <Route path="/terms" element={<InfoPage page="terms" />} />
          <Route path="/privacy" element={<InfoPage page="privacy" />} />
          <Route path="/risk" element={<InfoPage page="risk" />} />
          <Route path="/licenses" element={<InfoPage page="licenses" />} />
          <Route path="*" element={<NotFoundPage />} />
        </Routes>
        <footer className="app-footer"><span>RevMarket</span></footer>
      </main>
    </div>
    {showCreate && <CreateMarketModal address={address} isWalletCurrent={() => currentAddress.current === address} busy={busy} previewMode={previewMode} escrow={escrow} onClose={() => setShowCreate(false)} onCreate={(data, onError) => runAction(() => createMarket(data), onError)} />}
    {transactionPreview && <TransactionPreviewDialog preview={transactionPreview} busy={busy} onClose={closeTransactionPreview} onConfirm={confirmTransactionPreview} />}
  </div>;
}
