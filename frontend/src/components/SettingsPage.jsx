import {useEffect, useLayoutEffect, useRef, useState} from 'react';
import {Link} from 'react-router-dom';
import {ensureActivitySession, formatShortAddress, getPublicStatus, validateReviewerWallet} from '../lib/backend.mjs';
import {
  REVOCATION_EFFECTS,
  createAdminSettingsController,
  formatAuditTimestamp,
  isAdminAuthorizedForWallet,
  partitionReviewers,
} from '../lib/admin-settings.mjs';
import SessionOnboardingHelp from './SessionOnboardingHelp.jsx';
import PhosphorIcon from '../icons/PhosphorIcon.jsx';
import NetworkGuidanceBanner from './NetworkGuidanceBanner.jsx';

const shortAddress = address => formatShortAddress(address, 8, 6);

function sessionError(error) {
  if (error.status === 401 || /signature|challenge expired/i.test(error.message)) {
    return {status: 'needs-signature', message: error.message || 'The backend session expired. Sign in again.'};
  }
  if (error.code === 'API_UNREACHABLE' || error.code === 'INVALID_API_RESPONSE' || error.name === 'TimeoutError') {
    return {status: 'unavailable', message: 'The activity service could not be reached. Try again when it is available.'};
  }
  return {status: 'error', message: error.message || 'Backend session check failed.'};
}

export default function SettingsPage({address, busy, authenticated, authEnabled, user, contractId, rpcUrl, networkGuidance = null, checkingNetwork = false, onCheckNetwork, onLogin, onLogout, onConnect, onDisconnect}) {
  const controllerRef = useRef(null);
  if (!controllerRef.current) {
    controllerRef.current = createAdminSettingsController({initialAddress: address});
  }
  const [adminState, setAdminState] = useState(() => controllerRef.current.getState());
  const [walletInput, setWalletInput] = useState('');
  const [inputError, setInputError] = useState('');
  const [sessionState, setSessionState] = useState({status: 'unchecked', message: ''});
  const [sessionBusy, setSessionBusy] = useState(false);

  // Observed network/service status (loaded once on mount, refreshed on demand)
  const [serviceStatus, setServiceStatus] = useState({state: 'unchecked', checkedAt: null, apiReady: null, error: null});
  const [serviceChecking, setServiceChecking] = useState(false);

  const operation = useRef(0);
  const activeAddress = useRef(address);
  activeAddress.current = address;
  const email = user?.email?.address;
  const rpcHost = (() => {try {return new URL(rpcUrl).host;} catch {return 'Configured RPC';}})();

  // Derive contract display state from observed data only
  const contractConfigured = Boolean(contractId);
  // Contract is only shown as "reading" if the API is healthy AND contractId is set
  const contractStatus = !contractConfigured
    ? 'Read-only: no contract configured'
    : serviceStatus.state === 'ok' && serviceStatus.apiReady
      ? 'Contract configured — API healthy'
      : serviceStatus.state === 'error' || serviceStatus.apiReady === false
        ? 'Contract configured — API unavailable'
        : 'Contract configured — not yet checked';

  // Network policy: use admin-verified result when authorized, else fall back to public status
  const networkPolicy = isAdminAuthorizedForWallet(adminState, address)
    ? adminState.access
    : serviceStatus.networkPolicy || null;

  const mainnetReason = networkPolicy?.networks?.mainnet?.reason || 'Mainnet is not deployed or supported by this application.';

  useLayoutEffect(() => {
    operation.current++;
    setSessionState({status: address ? 'unchecked' : 'disconnected', message: ''});
  }, [address]);

  useEffect(() => {
    const clearProtectedState = event => {
      operation.current++;
      const expired = event.detail?.reason !== 'logout';
      setSessionState({
        status: address ? (expired ? 'needs-signature' : 'unchecked') : 'disconnected',
        message: address ? `The signed backend session ${expired ? 'expired' : 'was signed out'}. Check or sign in again.` : '',
      });
      controllerRef.current.abortInFlight();
      controllerRef.current.setAddress('');
      controllerRef.current.setAddress(address);
      setAdminState(controllerRef.current.getState());
    };
    window.addEventListener('revmarket:activity-session-invalidated', clearProtectedState);
    return () => window.removeEventListener('revmarket:activity-session-invalidated', clearProtectedState);
  }, [address]);

  useEffect(() => {
    const controller = controllerRef.current;
    const unsubscribe = controller.subscribe(setAdminState);
    setAdminState(controller.getState());
    return () => {
      unsubscribe();
      controller.abortInFlight();
    };
  }, []);

  useEffect(() => {
    const controller = controllerRef.current;
    controller.setAddress(address);
    setWalletInput('');
    setInputError('');
    if (address) controller.restoreSession();
    return () => controller.abortInFlight();
  }, [address]);

  // Load public service status once on mount — no signing, no paid chart probe
  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    async function loadStatus() {
      try {
        const result = await getPublicStatus({signal: controller.signal});
        if (cancelled) return;
        setServiceStatus({
          state: 'ok',
          checkedAt: result.api?.checkedAt ?? null,
          apiReady: result.api?.ready ?? null,
          networkPolicy: result.networkPolicy ?? null,
          error: null,
        });
      } catch (err) {
        if (cancelled || err.name === 'AbortError') return;
        setServiceStatus({state: 'error', checkedAt: null, apiReady: false, networkPolicy: null, error: err.message || 'Status check failed.'});
      }
    }
    loadStatus();
    return () => {cancelled = true; controller.abort();};
  }, []);

  async function retryServiceStatus() {
    if (serviceChecking) return;
    setServiceChecking(true);
    setServiceStatus({state: 'checking', checkedAt: null, apiReady: null, networkPolicy: null, error: null});
    try {
      const result = await getPublicStatus();
      setServiceStatus({
        state: 'ok',
        checkedAt: result.api?.checkedAt ?? null,
        apiReady: result.api?.ready ?? null,
        networkPolicy: result.networkPolicy ?? null,
        error: null,
      });
    } catch (err) {
      setServiceStatus({state: 'error', checkedAt: null, apiReady: false, networkPolicy: null, error: err.message || 'Status check failed.'});
    } finally {
      setServiceChecking(false);
    }
  }

  function isCurrent(wallet, version) {
    return activeAddress.current === wallet && operation.current === version;
  }

  const isAuthorized = isAdminAuthorizedForWallet(adminState, address);
  const isMutating = Boolean(adminState.mutatingAction);
  const {active: activeReviewers, revoked: revokedReviewers} = partitionReviewers(adminState.reviewers);
  const orderedReviewers = [...activeReviewers, ...revokedReviewers];
  const trimmedInput = walletInput.trim();
  const matchingRevokedInput = Boolean(trimmedInput && revokedReviewers.some(item => item.wallet === trimmedInput));
  const adminStatusLabel = isAuthorized
    ? 'Super admin'
    : adminState.status === 'denied'
      ? 'Not authorized'
      : adminState.status === 'expired'
        ? 'Session expired'
        : 'Not verified';
  const adminMessageIsAlert = adminState.status === 'error' || adminState.status === 'expired';
  const walletWritable = networkGuidance ? networkGuidance.writesAllowed : Boolean(address);
  const writesBlockedByNetwork = Boolean(address && !walletWritable);

  async function checkBackendSession() {
    if (!address || sessionBusy) return;
    const wallet = address;
    const version = ++operation.current;
    setSessionBusy(true);
    setSessionState({status: 'checking', message: ''});
    try {
      const {established} = await ensureActivitySession(wallet, {isCurrent: () => isCurrent(wallet, version)});
      if (!isCurrent(wallet, version)) return;
      setSessionState({
        status: 'signed-in',
        message: established ? 'Signed backend session established for this Freighter wallet.' : 'A valid signed backend session already matches this Freighter wallet.',
      });
    } catch (error) {
      if (isCurrent(wallet, version)) setSessionState(sessionError(error));
    } finally {
      if (isCurrent(wallet, version)) setSessionBusy(false);
    }
  }

  async function handleVerifySuperAdmin() {
    if (!address || adminState.verifying) return;
    const result = await controllerRef.current.verifySuperAdmin();
    if (result?.ok) {
      setSessionState({status: 'signed-in', message: 'A valid signed backend session matches this Freighter wallet.'});
    } else if (result?.error) {
      setSessionState(sessionError(result.error));
    }
  }

  async function handleRefreshReviewers() {
    await controllerRef.current.refreshReviewers();
  }

  async function handleAddReviewer(event) {
    event.preventDefault();
    const validation = validateReviewerWallet(walletInput);
    if (!validation.valid) {
      setInputError(validation.error);
      return;
    }
    setInputError('');
    const result = await controllerRef.current.addReviewer(validation.wallet);
    if (result?.ok) setWalletInput('');
  }

  async function handleReAddReviewer(wallet) {
    setInputError('');
    await controllerRef.current.addReviewer(wallet);
  }

  function handleRequestRevoke(wallet) {
    controllerRef.current.requestRevoke(wallet);
  }

  function handleCancelRevoke() {
    controllerRef.current.cancelRevoke();
  }

  async function handleConfirmRevoke() {
    await controllerRef.current.confirmRevoke();
  }

  const sessionLabels = {
    unchecked: 'Not checked',
    disconnected: 'Wallet not connected',
    checking: 'Checking…',
    'signed-in': 'Signed backend session',
    'needs-signature': 'Sign-in needed',
    unavailable: 'Service unavailable',
    error: 'Check failed',
  };

  // Service status badge label
  const serviceStatusLabel = serviceStatus.state === 'ok' && serviceStatus.apiReady
    ? 'API ready'
    : serviceStatus.state === 'ok' && serviceStatus.apiReady === false
      ? 'API not ready'
      : serviceStatus.state === 'error'
        ? 'Unavailable'
        : serviceStatus.state === 'checking'
          ? 'Checking…'
          : 'Not checked';
  const serviceStatusActive = serviceStatus.state === 'ok' && serviceStatus.apiReady === true;
  const checkedAtLabel = formatCheckedAt(serviceStatus.checkedAt);

  return <div className="settings-page">
    <div className="page-heading"><div><p className="eyebrow">PREFERENCES & SECURITY</p><h1>Settings</h1></div></div>
    <section className="settings-section"><div className="settings-section-heading"><div><p className="eyebrow">ACCOUNT</p><h2>RevMarket sign-in</h2><p>Optional app sign-in uses Privy. Browsing, connecting Freighter, and on-chain actions do not require it.</p></div><span className={`settings-state${authenticated ? ' is-active' : ''}`}>{authenticated ? 'Signed in' : 'Not signed in'}</span></div><div className="settings-detail-row"><span>Email</span><strong>{email || 'No email linked'}</strong></div><div className="settings-detail-row"><span>Authentication</span><strong>{authEnabled ? 'Privy email and web3 wallet' : 'Unavailable'}</strong></div>{authenticated ? <button className="button button-secondary" onClick={() => onLogout?.()}>Sign out</button> : <button className="button button-secondary" disabled={!authEnabled} onClick={() => onLogin?.()}>Sign in</button>}</section>
    <section className="settings-section">
      <div className="settings-section-heading">
        <div>
          <p className="eyebrow">STELLAR WALLET</p>
          <h2>Transaction account</h2>
          <p>Connect Freighter directly to identify your Stellar Testnet wallet. Each transaction requires your confirmation and a separate wallet signature.</p>
        </div>
        <span className={`settings-state${address ? (walletWritable ? ' is-active' : ' is-warning') : ''}`}>
          {address ? (walletWritable ? 'Connected' : 'Read-only') : 'Disconnected'}
        </span>
      </div>
      <div className="settings-detail-row"><span>Address</span><strong>{address ? shortAddress(address) : 'No Freighter account connected'}</strong></div>
      <div className="settings-detail-row"><span>Observed wallet network</span><strong>{networkGuidance ? networkGuidance.observedLabel : (address ? 'Stellar Testnet' : 'Wallet not connected')}</strong></div>
      <div className="settings-detail-row"><span>Requested / required network</span><strong>{networkGuidance ? networkGuidance.requestedLabel : 'Stellar Testnet (required for writes)'}</strong></div>
      <div className="settings-detail-row"><span>Write access</span><strong>{writesBlockedByNetwork ? 'Blocked (safe read-only mode)' : address ? 'Enabled on Stellar Testnet' : 'Connect Freighter on Stellar Testnet'}</strong></div>
      {writesBlockedByNetwork && (
        <NetworkGuidanceBanner
          guidance={networkGuidance}
          checkingNetwork={checkingNetwork}
          onCheckNetwork={onCheckNetwork}
          variant="full"
        />
      )}
      <div style={{display: 'flex', gap: '8px', flexWrap: 'wrap'}}>
        {address ? <button className="button button-secondary" disabled={busy} onClick={onDisconnect}>Disconnect Freighter</button> : <button className="button button-secondary" disabled={busy} onClick={onConnect}>Connect Freighter</button>}
        {!address && onCheckNetwork && (
          <button type="button" className="button button-quiet" disabled={checkingNetwork} onClick={onCheckNetwork}>
            {checkingNetwork ? 'Checking Freighter…' : 'Check Freighter network'}
          </button>
        )}
      </div>
    </section>
    <section className="settings-section">
      <div className="settings-section-heading">
        <div>
          <p className="eyebrow">BACKEND SESSION</p>
          <h2>Wallet-scoped session</h2>
          <p>A signed Freighter message establishes an off-chain session for the connected address. It is not a transaction approval.</p>
        </div>
        <span className={`settings-state${sessionState.status === 'signed-in' ? ' is-active' : ''}`}>{sessionLabels[sessionState.status]}</span>
      </div>
      <div className="settings-detail-row"><span>Session wallet</span><strong>{address ? shortAddress(address) : 'Connect a Freighter wallet first'}</strong></div>
      <button className="button button-secondary" disabled={!address || sessionBusy} onClick={checkBackendSession}>{sessionBusy ? 'Checking session…' : sessionState.status === 'signed-in' ? 'Check backend session' : 'Check or sign in'}</button>
      <SessionOnboardingHelp feature="session" />
      {sessionState.message && <p className={sessionState.status === 'error' || sessionState.status === 'unavailable' ? 'form-error' : 'form-note'} role={sessionState.status === 'error' || sessionState.status === 'unavailable' ? 'alert' : 'status'}>{sessionState.message}</p>}
    </section>
    <section className="settings-section">
      <div className="settings-section-heading">
        <div>
          <p className="eyebrow">NETWORK</p>
          <h2>Stellar Testnet</h2>
          <p>Market creation and positions target the configured Testnet Soroban contract. Freighter must be manually set to Test Net in the extension before writes are enabled; read-only browsing works on any network state.</p>
        </div>
        <span className="settings-state is-active">Testnet</span>
      </div>
      <div className="settings-detail-row"><span>App target network</span><strong>Stellar Testnet (Test SDF Network ; September 2015)</strong></div>
      <div className="settings-detail-row"><span>Observed Freighter network</span><strong>{networkGuidance ? networkGuidance.observedLabel : 'Not yet observed'}</strong></div>
      <div className="settings-detail-row"><span>RPC host</span><strong>{rpcHost}</strong></div>
      <div className="settings-detail-row"><span>Contract</span><strong>{contractId || 'Not configured'}</strong></div>
      <div className="settings-detail-row"><span>Market status</span><strong>{contractId ? (writesBlockedByNetwork ? 'Read-only: Freighter not on Testnet' : 'Reading from contract') : 'Read-only: no contract configured'}</strong></div>
    </section>
    <section className="settings-section">
      <div className="settings-section-heading">
        <div>
          <p className="eyebrow">ADMINISTRATOR</p>
          <h2>Network and reviewer access</h2>
          <p>Super-admin access is verified against the active wallet session and server-side wallet allowlist.</p>
        </div>
        <span className={`settings-state${isAuthorized ? ' is-active' : ''}`}>{adminStatusLabel}</span>
      </div>
      <button
        type="button"
        className="button button-secondary"
        disabled={!address || adminState.verifying || writesBlockedByNetwork}
        onClick={handleVerifySuperAdmin}
      >
        {adminState.verifying ? 'Verifying wallet…' : isAuthorized ? 'Refresh admin access' : 'Verify super-admin access'}
      </button>
      <SessionOnboardingHelp feature="admin" />
      {adminState.message && (
        <p className={adminMessageIsAlert ? 'form-error' : 'form-note'} role={adminMessageIsAlert ? 'alert' : 'status'}>
          {adminState.message}
        </p>
      )}
      {isAuthorized && (
        <>
          <div className="network-switch" role="group" aria-label="Select Stellar network">
            <button type="button" className="is-active" aria-pressed="true">Testnet</button>
            <button
              type="button"
              disabled={!adminState.access.networks.mainnet.available}
              title={adminState.access.networks.mainnet.reason}
              aria-pressed="false"
            >
              Mainnet
            </button>
          </div>
          <p className="form-note">{adminState.access.networks.mainnet.reason}</p>

          <div className="admin-reviewers" aria-label="Reviewer wallet management">
            <div className="admin-reviewers-header">
              <div>
                <p className="eyebrow">REVIEWER ACCESS</p>
                <h3>Reviewer wallets</h3>
                <p className="form-note">Grant, revoke, or restore review permissions for submitted market drafts.</p>
              </div>
              <div className="admin-reviewers-toolbar">
                <span className="settings-state">
                  {activeReviewers.length} active · {revokedReviewers.length} revoked
                </span>
                <button
                  type="button"
                  className="button button-quiet button-small"
                  disabled={isMutating}
                  onClick={handleRefreshReviewers}
                >
                  <PhosphorIcon name="refresh" size={14} />
                  <span>{adminState.mutatingAction === 'refresh' ? 'Refreshing…' : 'Refresh'}</span>
                </button>
              </div>
            </div>

            <form className="reviewer-add-form" onSubmit={handleAddReviewer} noValidate>
              <label htmlFor="reviewer-wallet-input">Reviewer Stellar G-address</label>
              <div className="reviewer-add-controls">
                <input
                  id="reviewer-wallet-input"
                  name="reviewerWallet"
                  type="text"
                  value={walletInput}
                  onChange={event => {
                    setWalletInput(event.target.value);
                    if (inputError) setInputError('');
                  }}
                  placeholder="G..."
                  spellCheck={false}
                  autoComplete="off"
                  disabled={isMutating}
                  aria-invalid={Boolean(inputError)}
                  aria-describedby={inputError ? 'reviewer-wallet-error' : 'reviewer-wallet-hint'}
                />
                <button
                  type="submit"
                  className="button button-primary"
                  disabled={isMutating}
                >
                  {adminState.mutatingAction === 'add' && adminState.mutatingWallet === trimmedInput
                    ? 'Saving…'
                    : matchingRevokedInput
                      ? 'Re-add reviewer'
                      : 'Add reviewer'}
                </button>
              </div>
              {inputError ? (
                <p id="reviewer-wallet-error" className="form-error" role="alert">{inputError}</p>
              ) : (
                <p id="reviewer-wallet-hint" className="form-note">
                  {matchingRevokedInput
                    ? 'This wallet was previously revoked. Submitting will re-enable reviewer access.'
                    : 'Enter a valid 56-character Stellar Ed25519 public key (G-address). Updates are persisted and audited.'}
                </p>
              )}
            </form>

            {adminState.feedback && (
              adminState.feedback.type === 'error' ? (
                <p className="form-error" role="alert">{adminState.feedback.message}</p>
              ) : (
                <p className="reviewer-feedback-success" role="status">
                  <PhosphorIcon name="check" size={14} />
                  <span>{adminState.feedback.message}</span>
                </p>
              )
            )}

            {adminState.pendingRevokeWallet && (
              <div className="reviewer-revoke-confirm" role="region" aria-label="Confirm reviewer revocation">
                <div className="reviewer-revoke-confirm-head">
                  <PhosphorIcon name="info" size={16} />
                  <strong>Confirm reviewer revocation</strong>
                </div>
                <p className="form-note">
                  You are about to revoke reviewer access for{' '}
                  <code className="reviewer-address-code">{adminState.pendingRevokeWallet}</code>:
                </p>
                <ul className="reviewer-revoke-effects">
                  {REVOCATION_EFFECTS.map(effect => <li key={effect}>{effect}</li>)}
                </ul>
                <div className="reviewer-revoke-actions">
                  <button
                    type="button"
                    className="button button-danger button-small"
                    disabled={isMutating}
                    onClick={handleConfirmRevoke}
                  >
                    {adminState.mutatingAction === 'revoke' ? 'Revoking…' : 'Confirm revoke'}
                  </button>
                  <button
                    type="button"
                    className="button button-quiet button-small"
                    disabled={isMutating}
                    onClick={handleCancelRevoke}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}

            {adminState.reviewersStatus === 'loading' && orderedReviewers.length === 0 ? (
              <p className="form-note" role="status">Loading reviewer wallets…</p>
            ) : adminState.reviewersStatus === 'error' && orderedReviewers.length === 0 ? (
              <div className="reviewer-empty-state">
                <p className="form-error" role="alert">{adminState.reviewersError || 'Could not load reviewer wallets.'}</p>
                <button type="button" className="button button-secondary button-small" disabled={isMutating} onClick={handleRefreshReviewers}>
                  Retry
                </button>
              </div>
            ) : orderedReviewers.length === 0 ? (
              <p className="form-note">No reviewer wallets configured yet. Add a Stellar G-address above to grant review access.</p>
            ) : (
              <ul className="reviewer-list">
                {orderedReviewers.map(reviewer => {
                  const isActiveReviewer = reviewer.revokedAt == null;
                  const isPendingRevoke = adminState.pendingRevokeWallet === reviewer.wallet;
                  const isRowReAdding = adminState.mutatingAction === 'add' && adminState.mutatingWallet === reviewer.wallet;
                  return (
                    <li
                      key={reviewer.wallet}
                      className={`reviewer-row${isActiveReviewer ? '' : ' is-revoked'}${isPendingRevoke ? ' is-pending-revoke' : ''}`}
                    >
                      <div className="reviewer-row-main">
                        <div className="reviewer-row-top">
                          <span className={`settings-state${isActiveReviewer ? ' is-active' : ' is-revoked'}`}>
                            {isActiveReviewer ? 'Active' : 'Revoked'}
                          </span>
                          <code className="reviewer-address-code">{reviewer.wallet}</code>
                        </div>
                        <div className="reviewer-row-meta">
                          <span title={reviewer.addedBy}>Added by {shortAddress(reviewer.addedBy)}</span>
                          <span>Added {formatAuditTimestamp(reviewer.addedAt)}</span>
                          {!isActiveReviewer && <span>Revoked {formatAuditTimestamp(reviewer.revokedAt)}</span>}
                        </div>
                      </div>
                      <div className="reviewer-row-actions">
                        {isActiveReviewer ? (
                          <button
                            type="button"
                            className="button button-danger-outline button-small"
                            disabled={isMutating || isPendingRevoke}
                            onClick={() => handleRequestRevoke(reviewer.wallet)}
                          >
                            {isPendingRevoke ? 'Confirm above' : 'Revoke'}
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="button button-secondary button-small"
                            disabled={isMutating}
                            onClick={() => handleReAddReviewer(reviewer.wallet)}
                          >
                            {isRowReAdding ? 'Re-adding…' : 'Re-add'}
                          </button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </>
      )}
    </section>
    <section className="settings-section"><div className="settings-section-heading"><div><p className="eyebrow">MARKET DATA</p><h2>Price charts</h2><p>Price-market detail charts use 5-minute, hourly, or 6-hour USD candles fetched directly from Coinbase. Event markets show live on-chain pool shares instead of simulated history.</p></div><span className="settings-state">Coinbase <em className="settings-label-note">(configured)</em></span></div><div className="settings-detail-row"><span>Chart provider</span><strong>Coinbase Advanced Trade API <em className="settings-label-note">(configured — not observed)</em></strong></div><div className="settings-detail-row"><span>Supported assets</span><strong>BTC · ETH · XLM</strong></div><div className="settings-detail-row"><span>Refresh interval</span><strong>60 seconds</strong></div></section>
    <section className="settings-section settings-links"><div className="settings-section-heading"><div><p className="eyebrow">POLICIES</p><h2>Account and protocol information</h2></div></div><Link to="/privacy">Privacy policy <PhosphorIcon name="arrowRight" size={14} /></Link><Link to="/risk">Risk disclosure <PhosphorIcon name="arrowRight" size={14} /></Link><Link to="/terms">Terms of use <PhosphorIcon name="arrowRight" size={14} /></Link></section>
  </div>;
}
