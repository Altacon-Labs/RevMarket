import {useEffect, useLayoutEffect, useRef, useState} from 'react';
import PhosphorIcon from '../icons/PhosphorIcon.jsx';
import {useAccessibleDialog} from '../lib/useAccessibleDialog.mjs';
import SessionOnboardingHelp from './SessionOnboardingHelp.jsx';
import TimestampContext from './TimestampContext.jsx';
import AiSuggestionDiff from './AiSuggestionDiff.jsx';
import NetworkGuidanceBanner from './NetworkGuidanceBanner.jsx';
import {applySelectedAiSuggestions} from '../lib/ai-suggestion-diff.mjs';
import {
  aiAssistSourceForm,
  buildDraftReviewSummary,
  createDraft,
  describeAiAssistError,
  ensureActivitySession,
  getDraft,
  isAiAssistResultStale,
  listDrafts,
  pinCollateralForDraft,
  planAiAssistRevision,
  requestAiAssist,
  resolveCollateralIdentity,
  resolveModalCollateralConfig,
  submitDraft,
  updateDraft,
  withdrawDraft,
} from '../lib/backend.mjs';
import {fetchRulesDigest} from '../lib/draft-workflow.mjs';
import {BOUNDARY_EXAMPLES, EQUALITY_EXAMPLES, validateEqualityRule} from '../lib/rule-boundaries.mjs';
import {
  buildDraftPayload,
  classifyDraftSaveError,
  defaultCloseInput,
  draftFieldErrors,
  formFromDraftRevision,
  getDraftActionAvailability,
  parseUtcInput,
  toUtcInput,
  validateDraftSave,
  validateDraftTiming,
} from '../lib/draft-workflow.mjs';

export {resolveModalCollateralConfig};

const LAST_DRAFT_KEY = 'revmarket.creator-draft-id';

function readLastDraftId() {
  try {return localStorage.getItem(LAST_DRAFT_KEY) || '';} catch {return '';}
}

function rememberDraftId(draftId) {
  try {localStorage.setItem(LAST_DRAFT_KEY, String(draftId));} catch { /* storage is optional */ }
}

export function CollateralReviewSummary({
  revision,
  fixtureMode = false,
  allowlist,
  catalog,
}) {
  const summary = buildDraftReviewSummary(revision, {fixtureMode, allowlist, catalog});
  const badgeText = !summary.isAvailable
    ? 'Unavailable · Cannot auto-replace'
    : summary.isFixture
      ? 'Stellar Testnet · Fixture'
      : summary.isLegacy
        ? 'Stellar Testnet · Legacy "native"'
        : 'Stellar Testnet · Verified SAC';

  return (
    <section
      className="form-note"
      aria-label="Proposal collateral review summary"
      style={{
        padding: '12px 14px',
        background: !summary.isAvailable ? 'rgba(240, 91, 101, 0.08)' : 'rgba(54, 152, 244, 0.07)',
        border: !summary.isAvailable ? '1px solid rgba(240, 91, 101, 0.35)' : '1px solid rgba(54, 152, 244, 0.24)',
        borderRadius: '10px',
        display: 'grid',
        gap: '6px',
      }}
    >
      <div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap'}}>
        <strong style={{color: '#f2f4f6', fontSize: '12px'}}>
          Review summary (Creator &amp; Reviewer revision #{summary.revisionNumber})
        </strong>
        <span
          className="status-pill"
          style={{
            borderColor: !summary.isAvailable ? '#f05b65' : summary.isFixture ? '#3698f4' : '#28c881',
            color: !summary.isAvailable ? '#ff9399' : summary.isFixture ? '#83c8ff' : '#74dfab',
          }}
        >
          {badgeText}
        </span>
      </div>
      <div style={{display: 'grid', gap: '4px', fontSize: '12px', lineHeight: '18px'}}>
        <div>
          <span>Collateral asset: </span>
          <strong style={{color: '#f2f4f6'}}>
            {summary.isAvailable
              ? (summary.isNative ? 'XLM' : `${summary.code} (${summary.issuerShort})`)
              : summary.shortAssetDisplay}
          </strong>
          {summary.isFixture && <span style={{color: '#83c8ff'}}> · Testnet synthetic 7-decimal asset</span>}
        </div>
        <div>
          <span>Issuer identity: </span>
          <code style={{color: '#d7dce0', wordBreak: 'break-all'}}>
            {summary.isNative
              ? 'Native (Stellar Lumens — no issuer)'
              : (summary.issuer || 'Unverified / unavailable')}
          </code>
        </div>
        <div>
          <span>SEP-11 identity: </span>
          <code style={{color: '#d7dce0', wordBreak: 'break-all'}}>
            {summary.sep11 || `Unverified (${summary.storedCollateral || 'none'})`}
          </code>
        </div>
        <div>
          <span>Pinned contract (draft.collateral): </span>
          {summary.isLegacy ? (
            <code style={{color: '#d7dce0', wordBreak: 'break-all'}}>
              {summary.storedCollateral} → {summary.pinnedContractId}
            </code>
          ) : (
            <code style={{color: '#d7dce0', wordBreak: 'break-all'}}>
              {summary.pinnedContractId || summary.storedCollateral}
            </code>
          )}
        </div>
      </div>
      {summary.warning && (
        <p
          className={!summary.isAvailable ? 'form-error' : 'form-note'}
          role={!summary.isAvailable ? 'alert' : 'status'}
          style={{margin: '2px 0 0', lineHeight: '18px'}}
        >
          {summary.warning}
        </p>
      )}
    </section>
  );
}

export function AiAssistStatus({state, message, onRetry, retryDisabled = false}) {
  if (!state || state === 'idle') return null;
  const retryable = ['timeout', 'rate_limit', 'unavailable', 'error'].includes(state);
  return (
    <div className="form-note" role="status" data-ai-state={state} style={{padding: '8px', background: 'rgba(255,255,255,0.05)', borderRadius: '4px', margin: '8px 0'}}>
      <p style={{margin: 0, lineHeight: '18px'}}><PhosphorIcon name="info" size={14} /> {message}</p>
      {retryable && <button type="button" className="button button-secondary" disabled={retryDisabled} onClick={onRetry} style={{marginTop: '8px'}}>Retry AI assistance</button>}
    </div>
  );
}

function FieldError({name, errors}) {
  const message = errors?.[name];
  return message
    ? <p className="form-error" id={`${name}-error`} role="alert" style={{margin: '4px 0 0'}}>{message}</p>
    : null;
}

function UtcInputContext({value}) {
  if (!value) return null;
  const parsed = parseUtcInput(value);
  if (parsed === null) {
    return (
      <span className="form-error" role="status" style={{display: 'block', marginTop: '4px', fontSize: '12px'}}>
        Invalid UTC date/time ({value}).
      </span>
    );
  }
  return (
    <span className="form-note" style={{display: 'block', marginTop: '4px'}}>
      <TimestampContext value={parsed} />
    </span>
  );
}

export function DraftReviewSummary({status, revisionNumber, form, availability}) {
  const sources = Array.isArray(form.sources)
    ? form.sources
    : String(form.sources || '').split('\n').map(source => source.trim()).filter(Boolean);
  return (
    <section className="form-note" aria-label="Draft review summary" style={{padding: '12px 14px', border: '1px solid rgba(54, 152, 244, 0.24)', borderRadius: '10px', display: 'grid', gap: '6px'}}>
      <div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap'}}>
        <strong style={{color: '#f2f4f6', fontSize: '12px'}}>Review summary · saved revision #{revisionNumber || 1}</strong>
        <span className="status-pill" style={{borderColor: '#3698f4', color: '#83c8ff'}}>{status || 'draft'}</span>
      </div>
      <dl style={{display: 'grid', gap: '4px', margin: 0, fontSize: '12px', lineHeight: '18px'}}>
        <div><dt style={{display: 'inline', color: '#9aa7b1'}}>Question: </dt><dd style={{display: 'inline', margin: 0}}>{form.question || 'Not set'}</dd></div>
        <div><dt style={{display: 'inline', color: '#9aa7b1'}}>YES rule: </dt><dd style={{display: 'inline', margin: 0}}>{form.yesRule || 'Not set'}</dd></div>
        <div><dt style={{display: 'inline', color: '#9aa7b1'}}>NO rule: </dt><dd style={{display: 'inline', margin: 0}}>{form.noRule || 'Not set'}</dd></div>
        <div><dt style={{display: 'inline', color: '#9aa7b1'}}>Sources: </dt><dd style={{display: 'inline', margin: 0}}>{sources.length ? sources.join(' · ') : 'Not set'}</dd></div>
        <div><dt style={{display: 'inline', color: '#9aa7b1'}}>Trading close: </dt><dd style={{display: 'inline', margin: 0}}><TimestampContext value={form.tradingClose} /></dd></div>
        <div><dt style={{display: 'inline', color: '#9aa7b1'}}>Observation: </dt><dd style={{display: 'inline', margin: 0}}><TimestampContext value={form.observationTime} /></dd></div>
        <div><dt style={{display: 'inline', color: '#9aa7b1'}}>Resolution deadline: </dt><dd style={{display: 'inline', margin: 0}}><TimestampContext value={form.resolutionDeadline} /></dd></div>
        <div><dt style={{display: 'inline', color: '#9aa7b1'}}>Unavailable data: </dt><dd style={{display: 'inline', margin: 0}}>{form.unavailableDataRule || 'Not set'}</dd></div>
      </dl>
      {availability?.reason && <p className="form-note" role="status" style={{margin: '2px 0 0'}}>{availability.reason}</p>}
    </section>
  );
}

export default function CreateMarketModal({
  busy,
  previewMode,
  address,
  isWalletCurrent = () => true,
  escrow = null,
  networkGuidance = null,
  checkingNetwork = false,
  onCheckNetwork,
  onClose,
  onCreate,
  fixtureMode: fixtureModeProp,
  collateralAllowlist,
  initialDraft = null,
}) {
  const walletWritable = networkGuidance ? networkGuidance.writesAllowed : Boolean(address);
  const writesBlocked = Boolean(address && !walletWritable);
  const config = resolveModalCollateralConfig({
    fixtureMode: fixtureModeProp,
    collateralAllowlist,
    initialDraft,
  });
  const {fixtureMode, catalog} = config;

  const initialForm = formFromDraftRevision(config.initialDraft || {});
  const [kind, setKind] = useState(() => initialForm.kind || initialForm.metadata?.kind || 'event');
  const [error, setError] = useState('');
  const [category, setCategory] = useState(() => config.initialDraft?.category || 'Crypto');
  const [uploadFailed, setUploadFailed] = useState(false);
  const formRef = useRef(null);
  const dialogRef = useRef(null);
  useAccessibleDialog({isOpen: true, busy: Boolean(busy), onClose, containerRef: dialogRef});
  const [question, setQuestion] = useState(() => config.initialDraft?.question || '');
  const [closes, setCloses] = useState(() => initialForm.tradingClose || defaultCloseInput());
  const [draftForm, setDraftForm] = useState(() => ({
    ...initialForm,
    tradingClose: initialForm.tradingClose || defaultCloseInput(),
  }));
  const [fieldErrors, setFieldErrors] = useState({});
  const [drafts, setDrafts] = useState([]);
  const [selectedDraftId, setSelectedDraftId] = useState(readLastDraftId);
  const [draftsNotice, setDraftsNotice] = useState('');
  const [draftBusy, setDraftBusy] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);
  const [draftSaved, setDraftSaved] = useState(false);
  const [selectedCollateral, setSelectedCollateral] = useState(() => config.initialCollateral);
  const [savedRevision, setSavedRevision] = useState(() => config.initialDraft || null);
  const [rulesDigest, setRulesDigest] = useState(null);
  const [rulesDigestLoading, setRulesDigestLoading] = useState(false);
  const [rulesDigestError, setRulesDigestError] = useState('');
  const [aiLoading, setAiLoading] = useState(false);
  const [aiSuggestions, setAiSuggestions] = useState(null);
  const [aiError, setAiError] = useState(null);
  const [aiApplyBusy, setAiApplyBusy] = useState(false);
  const [aiApplyError, setAiApplyError] = useState('');
  const [savedDraft, setSavedDraft] = useState(() => config.initialDraft?.id
    ? {
        draftId: config.initialDraft.id,
        revisionId: config.initialDraft.revisionId,
        revisionNumber: config.initialDraft.revisionNumber || 1,
        contentHash: config.initialDraft.contentHash,
        status: config.initialDraft.status || 'draft',
        form: aiAssistSourceForm({
          question: config.initialDraft.question,
          category: config.initialDraft.category,
          collateral: config.initialDraft.collateral ?? config.initialCollateral,
        }),
      }
    : null);
  const [revisionConflict, setRevisionConflict] = useState(null);
  const aiRequestRef = useRef(null);
  const activeWallet = useRef(address);
  const operation = useRef(0);
  const draftKey = config.initialDraft
    ? `${config.initialDraft.id ?? config.initialDraft.draftId}:${config.initialDraft.revisionId}:${config.initialDraft.contentHash || ''}`
    : 'new';
  const draftKeyRef = useRef(draftKey);

  function cancelAiRequest() {
    if (!aiRequestRef.current) return;
    aiRequestRef.current.controller.abort();
    aiRequestRef.current = null;
  }

  useEffect(() => {
    if (draftKeyRef.current === draftKey) return;
    draftKeyRef.current = draftKey;
    operation.current++;
    cancelAiRequest();
    const initialCollateral = config.initialDraft?.collateral ?? config.initialCollateral;
    const restored = formFromDraftRevision(config.initialDraft || {});
    setQuestion(restored.question);
    setCategory(restored.category || 'Crypto');
    setKind(restored.kind || restored.metadata?.kind || 'event');
    setCloses(restored.tradingClose || defaultCloseInput());
    setDraftForm({...restored, tradingClose: restored.tradingClose || defaultCloseInput()});
    setSelectedCollateral(initialCollateral);
    setSavedRevision(config.initialDraft || null);
    setSavedDraft(config.initialDraft ? {
      ...config.initialDraft,
      draftId: config.initialDraft.id ?? config.initialDraft.draftId,
      status: config.initialDraft.status || 'draft',
      form: aiAssistSourceForm({
        question: restored.question,
        category: restored.category || 'Crypto',
        collateral: initialCollateral,
      }),
    } : null);
    fetchRulesDigestFromBackend(config.initialDraft?.id ?? config.initialDraft?.draftId);
    setAiLoading(false);
    setAiSuggestions(null);
    setAiError(null);
    setFieldErrors({});
    setDraftSaved(false);
    setError('');
    setRevisionConflict(null);
  }, [draftKey]);

  useEffect(() => () => cancelAiRequest(), []);

  useLayoutEffect(() => {
    if (activeWallet.current === address) return;
    activeWallet.current = address;
    operation.current++;
    cancelAiRequest();
    setAiLoading(false);
    setSavedDraft(null);
    setSavedRevision(null);
    setAiSuggestions(null);
    setAiError(null);
    setRevisionConflict(null);
    setError('Wallet changed. Your form inputs are preserved; review them before continuing with the current wallet.');
  }, [address]);

  useEffect(() => {
    const clearDraftSession = event => {
      operation.current++;
      cancelAiRequest();
      setAiLoading(false);
      setSavedDraft(null);
      setSavedRevision(null);
      setAiSuggestions(null);
      setAiError(null);
      setRevisionConflict(null);
      setError(event.detail?.reason === 'logout'
        ? 'Backend session signed out. Your form inputs are preserved.'
        : 'Backend session ended. Your form inputs are preserved; check or sign in again before continuing.');
    };
    window.addEventListener('revmarket:activity-session-invalidated', clearDraftSession);
    return () => window.removeEventListener('revmarket:activity-session-invalidated', clearDraftSession);
  }, []);

  const aiSuggestionsStale = aiSuggestions && isAiAssistResultStale(
    aiSuggestions,
    savedDraft,
    {question: question.trim(), category: kind, collateral: selectedCollateral},
  );
  const aiState = aiError?.code || (aiLoading ? 'busy' : aiSuggestionsStale ? 'stale' : aiSuggestions ? 'ready' : 'idle');

  const resolvedCollateral = resolveCollateralIdentity(selectedCollateral, {
    fixtureMode,
    allowlist: collateralAllowlist,
    catalog,
  });

  const duplicateCodesInCatalog = new Set(
    catalog
      .map(entry => entry.code)
      .filter((code, index, list) => list.indexOf(code) !== index)
  );

  const draftValues = {
    ...draftForm,
    question,
    category,
    kind,
    tradingClose: closes,
    collateral: selectedCollateral,
    metadata: {
      ...((savedRevision?.metadata && typeof savedRevision.metadata === 'object') ? savedRevision.metadata : {}),
      ...((draftForm.metadata && typeof draftForm.metadata === 'object') ? draftForm.metadata : {}),
      kind,
      description: (draftForm.description || '').trim(),
    },
    origin: 'manual',
  };
  const draftAvailability = getDraftActionAvailability(savedDraft?.status);
  const readOnlyStatus = savedDraft && !draftAvailability.canSave ? savedDraft.status : null;
  const draftIsEditable = !readOnlyStatus;
  const {payload: draftPayload} = buildDraftPayload(draftValues, {
    collateral: selectedCollateral,
  });

  const activeRevisionForSummary = {
    ...(savedRevision || {}),
    question: question.trim() || savedRevision?.question || '',
    category: category,
    collateral: selectedCollateral,
    revisionNumber: savedRevision?.revisionNumber || 1,
  };

  // Build the draft body from the current form state.
  function buildDraftData() {
    const parsedClose = parseUtcInput(closes);
    const tradingClose = parsedClose !== null
      ? parsedClose
      : Math.floor(Date.now() / 1000) + 86400 * 7;
    const sourceList = String(draftForm.sources || '')
      .split('\n')
      .map(s => s.trim())
      .filter(Boolean);
    const metadata = {
      ...((savedRevision?.metadata && typeof savedRevision.metadata === 'object') ? savedRevision.metadata : {}),
      ...((draftForm.metadata && typeof draftForm.metadata === 'object') ? draftForm.metadata : {}),
      kind,
      description: (draftForm.description || '').trim(),
    };
    return {
      question: question.trim(),
      category,
      tradingClose,
      observationTime: parseUtcInput(draftForm.observationTime),
      resolutionDeadline: parseUtcInput(draftForm.resolutionDeadline),
      yesRule: String(draftForm.yesRule || '').trim(),
      noRule: String(draftForm.noRule || '').trim(),
      equalityRule: String(draftForm.equalityRule || '').trim(),
      sources: sourceList,
      fallbackRule: String(draftForm.fallbackRule || '').trim(),
      unavailableDataRule: String(draftForm.unavailableDataRule || '').trim(),
      collateral: selectedCollateral,
      metadata,
    };
  }

  function savedRevisionSnapshot(next, pinnedCollateral, draftData) {
    return {
      ...(savedRevision || {}),
      ...draftValues,
      id: next.draftId,
      revisionId: next.revisionId,
      revisionNumber: next.revisionNumber,
      contentHash: next.contentHash,
      status: next.status || 'draft',
      collateral: pinnedCollateral,
      tradingClose: draftData.tradingClose,
      observationTime: draftData.observationTime,
      resolutionDeadline: draftData.resolutionDeadline,
    };
  }

  // ---- Manual save (no AI) ----
  // Kept as a named handler for any caller that saves manually; it uses the
  // same classification/preservation path as the primary Save action.
  async function handleSaveDraft() {
    return persistDraft();
  }

  // After a 409 conflict: save the user's current text as a new revision on top of the server's latest.
  async function handleSaveOverConflict() {
    if (!revisionConflict?.currentRevisionId || !savedDraft) return;
    setError('');
    setFieldErrors({});
    setDraftSaved(false);
    setSavingDraft(true);
    try {
      let pinnedCollateral;
      try {
        pinnedCollateral = pinCollateralForDraft(selectedCollateral, {
          fixtureMode,
          allowlist: collateralAllowlist,
          catalog,
        });
      } catch (collateralErr) {
        setError(collateralErr.message);
        return;
      }
      const draftData = {...buildDraftData(), collateral: pinnedCollateral};
      const collateralOptions = {fixtureMode, allowlist: collateralAllowlist, catalog};
      const saved = await updateDraft(savedDraft.draftId, draftData, {
        ...collateralOptions,
        expectedRevisionId: revisionConflict.currentRevisionId,
      });
      const next = {
        draftId: savedDraft.draftId,
        revisionId: saved.revisionId,
        revisionNumber: saved.revisionNumber,
        contentHash: saved.contentHash,
        status: saved.status || savedDraft.status || 'draft',
      };
      setSavedDraft({...next, form: aiAssistSourceForm({question: question.trim(), category, collateral: pinnedCollateral})});
      setRevisionConflict(null);
      setFieldErrors({});
      setSavedRevision(savedRevisionSnapshot(next, pinnedCollateral, draftData));
      setDraftSaved(true);
      rememberDraftId(next.draftId);
      await loadDrafts();
    } catch (err) {
      const failure = classifyDraftSaveError(err);
      if (failure.kind === 'conflict') {
        setRevisionConflict(failure.conflict);
        setFieldErrors({});
        setError('');
      } else if (failure.kind === 'validation') {
        setFieldErrors(failure.fields);
        setError(failure.message || 'Could not save over conflict.');
      } else {
        setFieldErrors(failure.fields || {});
        setError(failure.message || 'Could not save over conflict.');
      }
    } finally {
      setSavingDraft(false);
    }
  }

  // After a 409 conflict: discard local edits and reload the server's latest revision.
  async function handleReloadFromServer() {
    if (!revisionConflict || !savedDraft) return;
    setError('');
    setFieldErrors({});
    setSavingDraft(true);
    try {
      const full = await getDraft(savedDraft.draftId);
      const rev = full?.revisions?.[0];
      if (!rev) { setError('Could not reload draft.'); return; }
      const restored = formFromDraftRevision(rev);
      const nextCollateral = rev.collateral || selectedCollateral;
      setQuestion(restored.question);
      setCategory(restored.category || 'General');
      setKind(restored.kind || restored.metadata?.kind || 'event');
      setCloses(restored.tradingClose || defaultCloseInput());
      setDraftForm({...restored, tradingClose: restored.tradingClose || defaultCloseInput()});
      setSelectedCollateral(nextCollateral);
      const next = {
        draftId: savedDraft.draftId,
        revisionId: rev.id,
        revisionNumber: rev.revisionNumber,
        contentHash: rev.contentHash,
        status: full.draft?.status || savedDraft.status || 'draft',
        form: aiAssistSourceForm({question: restored.question, category: restored.category || 'General', collateral: nextCollateral}),
      };
      setSavedDraft(next);
      setSavedRevision({...rev, metadata: restored.metadata || rev.metadata, id: savedDraft.draftId, revisionId: rev.id});
      setRevisionConflict(null);
      setDraftSaved(false);
      rememberDraftId(savedDraft.draftId);
    } catch (err) {
      setError(err.message || 'Could not reload draft from server.');
    } finally {
      setSavingDraft(false);
    }
  }

  // Open a draft from the saved proposals selector, rehydrating all fields.
  function handleSelectDraft({draft, revision}) {
    if (!draft || !revision) return;
    const restored = formFromDraftRevision(revision);
    const nextCollateral = revision.collateral || selectedCollateral;
    setQuestion(restored.question);
    setCategory(restored.category || 'General');
    setKind(restored.kind || restored.metadata?.kind || 'event');
    setCloses(restored.tradingClose || defaultCloseInput());
    setDraftForm({...restored, tradingClose: restored.tradingClose || defaultCloseInput()});
    setSelectedCollateral(nextCollateral);
    setSavedDraft({
      draftId: draft.id,
      revisionId: revision.id,
      revisionNumber: revision.revisionNumber,
      contentHash: revision.contentHash,
      status: draft.status || 'draft',
      form: aiAssistSourceForm({question: restored.question, category: restored.category || 'General', collateral: nextCollateral}),
    });
    setSavedRevision({...revision, metadata: restored.metadata || revision.metadata, id: draft.id, revisionId: revision.id});
    setRevisionConflict(null);
    setFieldErrors({});
    setAiSuggestions(null);
    setDraftSaved(false);
    setError('');
  }

  async function handleAiAssist(overwriteRevisionId) {
    if (!address) {
      setError('Connect a Freighter wallet before using AI assistance.');
      return;
    }
    if (!question.trim()) {
      setError('Please provide an initial question to analyze with AI.');
      return;
    }
    setError('');
    setAiError(null);
    setAiSuggestions(null);
    let pinnedCollateral;
    try {
      pinnedCollateral = pinCollateralForDraft(selectedCollateral, {
        fixtureMode,
        allowlist: collateralAllowlist,
        catalog,
      });
    } catch (collateralErr) {
      setError(collateralErr.message);
      return;
    }
    const request = {controller: new AbortController()};
    aiRequestRef.current = request;
    setAiLoading(true);
    const generation = ++operation.current;
    const isCurrentAction = () => generation === operation.current && isWalletCurrent();
    try {
      const session = await ensureActivitySession(address, {isCurrent: isCurrentAction});
      if (session.established) {
        if (isCurrentAction()) setError('Backend wallet session established. Review your draft, then select “Improve with AI” again to continue.');
        return;
      }
      if (!isCurrentAction()) return;
      const sourceForm = aiAssistSourceForm({question, category: kind, collateral: pinnedCollateral});
      const plan = planAiAssistRevision({savedDraft, sourceForm, overwriteRevisionId});
      let next;
      if (plan.reuse) {
        next = {...savedDraft, status: savedDraft.status || 'draft'};
      } else {
        const closesAt = Math.floor(Date.now() / 1000) + 86400 * 7;
        const draftData = {
          question: sourceForm.question,
          category: kind,
          tradingClose: closesAt,
          collateral: pinnedCollateral,
        };
        const collateralOptions = {
          fixtureMode,
          allowlist: collateralAllowlist,
          catalog,
        };
        if (!savedDraft && overwriteRevisionId === undefined) {
          const draft = await createDraft({...draftData, origin: 'manual'}, collateralOptions);
          if (!isCurrentAction()) throw new Error('Wallet selection changed. Your draft was kept; reconnect and try again.');
          next = {draftId: draft.id, revisionId: draft.revisionId, revisionNumber: 1, contentHash: draft.contentHash};
        } else {
          const saved = await updateDraft(plan.draftId ?? savedDraft.draftId, draftData, {
            ...collateralOptions,
            expectedRevisionId: plan.expectedRevisionId,
          });
          if (!isCurrentAction()) throw new Error('Wallet selection changed. Your draft was kept; reconnect and try again.');
          next = {draftId: savedDraft.draftId, revisionId: saved.revisionId, revisionNumber: saved.revisionNumber, contentHash: saved.contentHash};
        }
      }
      if (aiRequestRef.current !== request || request.controller.signal.aborted || !isCurrentAction()) return;
      rememberDraftId(next.draftId);
      setSelectedDraftId(String(next.draftId));
      setSavedDraft({...next, status: next.status || 'draft', form: sourceForm});
      setFieldErrors({});
      setRevisionConflict(null);
      setSelectedCollateral(pinnedCollateral);
      setSavedRevision({
        id: next.draftId,
        revisionId: next.revisionId,
        revisionNumber: next.revisionNumber,
        contentHash: next.contentHash,
        question: sourceForm.question,
        category: kind,
        collateral: pinnedCollateral,
      });
      const res = await requestAiAssist(next.draftId, next.revisionId, {signal: request.controller.signal});
      if (aiRequestRef.current !== request || request.controller.signal.aborted || !isCurrentAction()) return;
      setAiSuggestions({
        ...res,
        expectedDraftId: next.draftId,
        expectedRevisionId: next.revisionId,
        sourceForm,
      });
    } catch (err) {
      if (request.controller.signal.aborted || aiRequestRef.current !== request || !isCurrentAction()) return;
      // A stale edit keeps the typed text untouched and waits for an explicit choice; nothing retries automatically.
      if (err.status === 409 && err.body?.code === 'revision_conflict') {
        setRevisionConflict({currentRevisionId: err.body.currentRevisionId, currentRevisionNumber: err.body.currentRevisionNumber});
      } else {
        const feedback = describeAiAssistError(err);
        if (feedback) setAiError(feedback);
        else setError(err.message || 'AI assistance request failed');
      }
    } finally {
      if (aiRequestRef.current === request) {
        aiRequestRef.current = null;
        setAiLoading(false);
      }
    }
  }

  async function handleAcceptAiSuggestions(selectedFields) {
    if (!aiSuggestions) return;
    setAiApplyError('');
    setAiApplyBusy(true);
    try {
      const applied = applySelectedAiSuggestions({
        savedRevision,
        aiResult: aiSuggestions,
        selectedFields,
        savedDraft,
        currentForm: {
          question,
          category: kind,
          collateral: selectedCollateral,
          yesRule: draftForm.yesRule,
          noRule: draftForm.noRule,
          sources: draftForm.sources,
        },
      });
      const collateralOptions = {fixtureMode, allowlist: collateralAllowlist, catalog};
      const updated = await updateDraft(applied.draftId, applied.payload, {
        ...collateralOptions,
        expectedRevisionId: applied.expectedRevisionId,
      });
      const nextForm = aiAssistSourceForm({
        question: applied.payload.question,
        category: applied.payload.category,
        collateral: applied.payload.collateral ?? selectedCollateral,
      });
      const nextDraft = {
        ...savedDraft,
        draftId: applied.draftId,
        revisionId: updated.revisionId,
        revisionNumber: updated.revisionNumber,
        contentHash: updated.contentHash,
        status: updated.status || savedDraft?.status || 'draft',
        form: nextForm,
      };
      const nextRevision = {
        ...(savedRevision || {}),
        ...applied.payload,
        id: applied.draftId,
        draftId: applied.draftId,
        revisionId: updated.revisionId,
        revisionNumber: updated.revisionNumber,
        contentHash: updated.contentHash,
        sourcesJson: JSON.stringify(applied.payload.sources || []),
      };
      if (applied.appliedFields.includes('question')) {
        setQuestion(applied.payload.question);
      }
      setDraftForm(previous => ({
        ...previous,
        ...(applied.appliedFields.includes('yesRule') ? {yesRule: applied.payload.yesRule} : {}),
        ...(applied.appliedFields.includes('noRule') ? {noRule: applied.payload.noRule} : {}),
        ...(applied.appliedFields.includes('sources') ? {sources: (applied.payload.sources || []).join('\n')} : {}),
      }));
      setSavedDraft(nextDraft);
      setSavedRevision(nextRevision);
      setRevisionConflict(null);
      setAiSuggestions(null);
      setAiApplyError('');
    } catch (err) {
      if (err.status === 409 && err.body?.code === 'revision_conflict') {
        setRevisionConflict({
          currentRevisionId: err.body.currentRevisionId,
          currentRevisionNumber: err.body.currentRevisionNumber,
        });
        setAiApplyError(
          `Draft has a newer revision (#${err.body.currentRevisionNumber}). Stale AI suggestions cannot overwrite newer edits.`
        );
      } else {
        setAiApplyError(err.message || 'Could not apply selected AI suggestions.');
      }
    } finally {
      setAiApplyBusy(false);
    }
  }

  function handleRejectAiSuggestions() {
    setAiSuggestions(null);
    setAiApplyError('');
  }

  function updateDraftField(name, value) {
    setDraftForm(previous => ({...previous, [name]: value}));
    setFieldErrors(previous => ({...previous, [name]: undefined}));
    setDraftSaved(false);
  }

  async function loadDrafts() {
    try {
      const rows = await listDrafts();
      setDrafts(rows);
      setDraftsNotice(rows.length ? '' : 'No saved proposals yet. Save a draft to revisit it here.');
      return rows;
    } catch (err) {
      setDrafts(err.status === 401 ? [] : drafts);
      setDraftsNotice(err.status === 401
        ? 'Sign in to the activity profile from the sidebar to load saved proposals.'
        : (err.message || 'Saved proposals could not be loaded.'));
      return [];
    }
  }

  useEffect(() => {
    let active = true;
    (async () => {
      const rows = await loadDrafts();
      const lastId = readLastDraftId();
      if (active && lastId && rows.some(row => String(row.id) === String(lastId))) {
        await openSavedDraft(lastId);
      }
    })();
    return () => {active = false;};
  }, []);

  async function openSavedDraft(draftId) {
    if (!draftId) return;
    operation.current++;
    cancelAiRequest();
    setAiLoading(false);
    setAiSuggestions(null);
    setAiError(null);
    setDraftBusy(true);
    setError('');
    rememberDraftId(draftId);
    try {
      const result = await getDraft(draftId);
      const revision = result?.revisions?.[0];
      if (!revision || !result?.draft) throw new Error('The saved proposal has no readable revision.');
      const restored = formFromDraftRevision(revision);
      const nextCollateral = revision.collateral || selectedCollateral;
      setQuestion(restored.question);
      setCategory(restored.category || 'Crypto');
      setKind(restored.kind || restored.metadata?.kind || 'event');
      setCloses(restored.tradingClose || defaultCloseInput());
      setDraftForm({...restored, tradingClose: restored.tradingClose || defaultCloseInput()});
      setSelectedCollateral(nextCollateral);
      setSavedRevision({...revision, metadata: restored.metadata || revision.metadata});
      setSavedDraft({
        draftId: result.draft.id,
        revisionId: revision.id,
        revisionNumber: revision.revisionNumber,
        contentHash: revision.contentHash,
        status: result.draft.status,
        form: aiAssistSourceForm({
          question: restored.question,
          category: restored.category || 'Crypto',
          collateral: nextCollateral,
        }),
      });
      setFieldErrors({});
      setRevisionConflict(null);
      setDraftSaved(false);
    } catch (err) {
      setError(err.message || 'The saved proposal could not be opened.');
    } finally {
      setDraftBusy(false);
    }
  }

  async function persistDraft() {
    const localErrors = validateDraftSave(draftValues);
    if (!question.trim()) localErrors.question = 'Question is required before saving.';
    if (Object.keys(localErrors).some(key => localErrors[key])) {
      setFieldErrors(localErrors);
      setError('Fix the highlighted fields before saving this proposal.');
      return null;
    }

    setDraftBusy(true);
    setError('');
    setFieldErrors({});
    try {
      const collateralOptions = {fixtureMode, allowlist: collateralAllowlist, catalog};
      const payload = {...draftPayload, category, question: question.trim()};
      const sourceForm = aiAssistSourceForm({question: question.trim(), category, collateral: selectedCollateral});
      let next;
      if (!savedDraft) {
        const created = await createDraft(payload, collateralOptions);
        next = {
          draftId: created.id,
          revisionId: created.revisionId,
          revisionNumber: created.revisionNumber || 1,
          contentHash: created.contentHash,
          status: 'draft',
          form: sourceForm,
        };
        // Record the created draft immediately so a retry updates this draft
        // instead of creating a duplicate when a later step fails.
        setSavedDraft(next);
        rememberDraftId(next.draftId);
        setSelectedDraftId(String(next.draftId));
      } else {
        const updated = await updateDraft(savedDraft.draftId, payload, {
          ...collateralOptions,
          expectedRevisionId: savedDraft.revisionId,
        });
        next = {
          ...savedDraft,
          revisionId: updated.revisionId,
          revisionNumber: updated.revisionNumber,
          contentHash: updated.contentHash,
          status: updated.status || savedDraft.status || 'draft',
          form: sourceForm,
        };
      }
      const fresh = await getDraft(next.draftId).catch(() => null);
      if (fresh?.draft?.status) next.status = fresh.draft.status;
      rememberDraftId(next.draftId);
      setSelectedDraftId(String(next.draftId));
      setSavedDraft(next);
      setRevisionConflict(null);
      const pinned = draftPayload.collateral ?? selectedCollateral;
      setSavedRevision(savedRevisionSnapshot(next, pinned, payload));
      setDraftSaved(true);
      await loadDrafts();
      return next;
    } catch (err) {
      const failure = classifyDraftSaveError(err);
      // Preserve every entered form value on failure; only attach explicit
      // field/rule feedback or a separate stale-revision conflict notice.
      if (failure.kind === 'conflict') {
        setRevisionConflict(failure.conflict);
        setFieldErrors({});
        setError('');
      } else if (failure.kind === 'validation') {
        setRevisionConflict(null);
        setFieldErrors(failure.fields);
        setError(failure.message || 'The proposal could not be saved.');
      } else {
        setFieldErrors(failure.fields || {});
        setError(failure.message || 'The proposal could not be saved.');
      }
      return null;
    } finally {
      setDraftBusy(false);
    }
  }

  async function fetchRulesDigestFromBackend(draftId = savedDraft?.draftId) {
    if (!draftId) return;
    setRulesDigestLoading(true);
    setRulesDigestError('');
    try {
      const data = await fetchRulesDigest(draftId);
      setRulesDigest(data.rulesDigest);
      setRulesDigestLoading(false);
    } catch (err) {
      setRulesDigestError(err.message || 'Failed to fetch rules digest');
      setRulesDigestLoading(false);
    }
  }

  async function submitForReview() {
    const equalityError = validateEqualityRule(draftForm.equalityRule);
    if (equalityError) {
      setFieldErrors(previous => ({...previous, equalityRule: equalityError}));
      setError('Fix the ambiguous equality rule before submitting for review.');
      return;
    }
    const timingErrors = validateDraftTiming({
      tradingClose: draftPayload.tradingClose,
      observationTime: draftPayload.observationTime,
      resolutionDeadline: draftPayload.resolutionDeadline,
    });
    if (Object.keys(timingErrors).length) {
      setFieldErrors(timingErrors);
      setError('Fix the highlighted UTC timing rules before submitting for review.');
      return;
    }
    const next = await persistDraft();
    if (!next) return;
    setDraftBusy(true);
    try {
      await submitDraft(next.draftId);
      const fresh = await getDraft(next.draftId);
      setSavedDraft(previous => ({...previous, status: fresh.draft.status}));
      if (fresh.revisions?.[0]) setSavedRevision(fresh.revisions[0]);
      setError('');
      setFieldErrors({});
      await loadDrafts();
    } catch (err) {
      const failure = classifyDraftSaveError(err);
      const mappedFields = draftFieldErrors(err);
      if (failure.kind === 'conflict') {
        setRevisionConflict(failure.conflict);
        setFieldErrors(mappedFields);
        setError('');
      } else {
        setFieldErrors(Object.keys(mappedFields).length ? mappedFields : (failure.fields || {}));
        setError(failure.message || 'The proposal could not be submitted for review.');
      }
    } finally {
      setDraftBusy(false);
    }
  }

  async function withdrawProposal() {
    if (!savedDraft) return;
    setDraftBusy(true);
    setError('');
    try {
      await withdrawDraft(savedDraft.draftId);
      const fresh = await getDraft(savedDraft.draftId);
      setSavedDraft(previous => ({...previous, status: fresh.draft.status}));
      setSavedRevision(fresh.revisions?.[0] || savedRevision);
      await loadDrafts();
    } catch (err) {
      setError(err.message || 'The proposal could not be withdrawn.');
    } finally {
      setDraftBusy(false);
    }
  }

  async function submit(event) {
    event.preventDefault();
    setError('');
    setUploadFailed(false);
    if (writesBlocked) {
      setError(networkGuidance?.writeBlockedReason || 'Switch Freighter to Stellar Testnet before creating a market.');
      return;
    }
    const formEl = event.currentTarget;
    const data = new FormData(formEl);
    try {
      const selectedFile = data.get('imageFile');
      const imageFile = selectedFile instanceof File && selectedFile.size > 0 ? selectedFile : null;
      if (imageFile && imageFile.size > 5 * 1024 * 1024) throw new Error('Choose an image smaller than 5 MB.');
      await onCreate({
        kind,
        category: data.get('category') || 'general',
        question: data.get('question'),
        asset: data.get('asset'),
        target: data.get('target'),
        closes: data.get('closes'),
        description: data.get('description') || '',
        imageFile,
      }, (err) => {
        setError(err.message || 'Creation transaction failed');
        setUploadFailed(err.code === 'ARTWORK_UPLOAD');
      });
    } catch (submitError) {
      setError(submitError.message);
    }
  }

  const nextRevisionNumber = revisionConflict?.currentRevisionNumber != null
    ? revisionConflict.currentRevisionNumber + 1
    : 'next';

  return <div className="dialog-backdrop" onMouseDown={event => {if (event.target === event.currentTarget) onClose();}}>
    <section ref={dialogRef} tabIndex={-1} className="dialog-panel" role="dialog" aria-modal="true" aria-labelledby="create-market-title" data-ai-state={aiState}>
      <div className="dialog-heading">
        <div>
          <p className="eyebrow">
            NEW PREDICTION{fixtureMode ? ' · TESTNET FIXTURE MODE' : ''}
          </p>
          <h2 id="create-market-title">Create a market</h2>
        </div>
        <button className="icon-button" aria-label="Close dialog" onClick={onClose}><PhosphorIcon name="close" /></button>
      </div>
      <section className="form-note" aria-label="Saved proposals" style={{padding: '10px 12px', border: '1px solid rgba(255,255,255,0.12)', borderRadius: '8px', marginBottom: '12px'}}>
        <div style={{display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap'}}>
          <strong style={{fontSize: '12px', color: '#f2f4f6'}}>Saved proposals</strong>
          <select
            aria-label="Saved proposals"
            value={selectedDraftId}
            onChange={event => setSelectedDraftId(event.target.value)}
            style={{flex: 1, minWidth: '12rem'}}
          >
            <option value="">Select a saved proposal…</option>
            {drafts.map(draft => (
              <option key={draft.id} value={draft.id}>
                #{draft.id} · {draft.status} · {draft.question || 'Untitled'}
              </option>
            ))}
          </select>
          <button type="button" className="button button-secondary" disabled={draftBusy || !selectedDraftId} onClick={() => openSavedDraft(selectedDraftId)}>Open</button>
          <button type="button" className="button button-quiet" disabled={draftBusy} onClick={loadDrafts}>Refresh</button>
        </div>
        {draftsNotice && <p className="form-note" role="status" style={{margin: '6px 0 0'}}>{draftsNotice}</p>}
        {savedDraft && <p className="form-note" role="status" style={{margin: '6px 0 0'}}>
          Editing proposal #{savedDraft.draftId} · revision #{savedDraft.revisionNumber} · status <strong>{savedDraft.status}</strong>
          {draftSaved && <span style={{color: '#28c881', marginLeft: '8px'}}>Saved</span>}
        </p>}
      </section>
      <form ref={formRef} className="dialog-form" onSubmit={submit}>
        <div className="form-row">
          <label>Market type
            <select value={kind} disabled={!draftIsEditable} onChange={event => {setKind(event.target.value); setDraftSaved(false);}}>
              <option value="event">Event</option>
              <option value="price">Price</option>
            </select>
          </label>
          <label>Category
            <select name="category" value={category} disabled={!draftIsEditable} onChange={event => {setCategory(event.target.value); setDraftSaved(false);}}>
              <option value="Crypto">Crypto</option>
              <option value="Sports">Sports</option>
              <option value="Food &amp; Dining">Food &amp; Dining</option>
              <option value="Politics">Politics</option>
              <option value="Tech &amp; Science">Tech &amp; Science</option>
              <option value="Culture &amp; Entertainment">Culture &amp; Entertainment</option>
              <option value="General">General</option>
            </select>
          </label>
        </div>

        {readOnlyStatus && (
          <div className="form-note" role="status" style={{padding: '8px 12px', background: 'rgba(255,255,255,0.05)', borderRadius: '6px', marginBottom: '8px'}}>
            Proposal status is <strong>{readOnlyStatus}</strong>; fields are read-only until the proposal is editable again.
          </div>
        )}

        {kind === 'event' && <div>
          <label>Question
            <div style={{display: 'flex', gap: '8px', marginTop: '4px'}}>
              <input
                name="question"
                value={question}
                disabled={!draftIsEditable}
                onChange={event => {setQuestion(event.target.value); setFieldErrors(previous => ({...previous, question: undefined})); setDraftSaved(false);}}
                required
                maxLength="512"
                aria-invalid={Boolean(fieldErrors.question)}
                aria-describedby={fieldErrors.question ? 'question-error' : undefined}
                placeholder="Use a precise, verifiable yes/no question"
                style={{flex: 1}}
              />
              <button
                type="button"
                className="button button-secondary"
                aria-busy={aiLoading}
                disabled={aiLoading || busy || writesBlocked || !address || !resolvedCollateral.available || !draftIsEditable}
                onClick={() => handleAiAssist()}
                style={{whiteSpace: 'nowrap'}}
              >
                {aiLoading ? 'Analyzing…' : 'Improve with AI'}
              </button>
            </div>
            <FieldError name="question" errors={fieldErrors} />
          </label>
          {revisionConflict && <div className="form-note" role="alert" style={{padding: '10px 12px', background: 'rgba(255,180,0,0.07)', border: '1px solid rgba(255,180,0,0.3)', borderRadius: '6px', margin: '8px 0'}}>
            <p style={{margin: '0 0 8px'}}>
              <PhosphorIcon name="warning" size={14} /> This draft was edited in another tab or window (now revision {revisionConflict.currentRevisionNumber}). Your text is preserved — nothing was overwritten.
            </p>
            <div style={{display: 'flex', gap: '8px', flexWrap: 'wrap'}}>
              <button
                type="button"
                className="button button-secondary"
                disabled={savingDraft || draftBusy || busy || writesBlocked}
                onClick={handleSaveOverConflict}
              >
                Save my version as revision {nextRevisionNumber}
              </button>
              <button
                type="button"
                className="button button-secondary"
                disabled={savingDraft || draftBusy || busy}
                onClick={handleReloadFromServer}
              >
                Reload server revision {revisionConflict.currentRevisionNumber}
              </button>
            </div>
          </div>}
          <AiAssistStatus
            state={aiError?.code || (aiLoading ? 'busy' : null)}
            message={aiError?.message || 'Analyzing your saved draft. You can keep editing or submit manually.'}
            onRetry={() => handleAiAssist()}
            retryDisabled={aiLoading || busy}
          />
          <AiSuggestionDiff
            aiResult={aiSuggestions}
            savedRevision={savedRevision}
            savedDraft={savedDraft}
            currentForm={{
              question,
              category: kind,
              collateral: selectedCollateral,
              yesRule: draftForm.yesRule,
              noRule: draftForm.noRule,
              sources: draftForm.sources,
            }}
            busy={aiApplyBusy || busy}
            applyError={aiApplyError}
            onAcceptSelected={handleAcceptAiSuggestions}
            onRejectAll={handleRejectAiSuggestions}
          />
        </div>}

        {kind === 'price' && <div className="form-row">
          <label>Asset<select name="asset"><option>BTC</option><option>ETH</option><option>XLM</option></select></label>
          <label>Target USD<input name="target" required inputMode="decimal" placeholder="e.g. 85000" /></label>
        </div>}

        <div>
          <label>
            <span>
              Collateral asset (Stellar Testnet)
              {fixtureMode && <span className="field-optional">Testnet synthetic fixtures enabled</span>}
            </span>
            <select
              name="collateral"
              aria-label="Collateral asset"
              value={selectedCollateral}
              disabled={!draftIsEditable}
              onChange={event => {
                setSelectedCollateral(event.target.value);
                setError('');
                setDraftSaved(false);
              }}
            >
              {(!resolvedCollateral.available || resolvedCollateral.legacy) && (
                <option value={selectedCollateral}>
                  {resolvedCollateral.optionLabel}
                </option>
              )}
              {catalog.map(entry => (
                <option key={entry.contractId} value={entry.contractId}>
                  {entry.optionLabel}
                </option>
              ))}
            </select>
          </label>
          {duplicateCodesInCatalog.size > 0 && (
            <p className="form-note" style={{marginTop: '6px', lineHeight: '18px'}}>
              Multiple Testnet assets share the code <strong>{[...duplicateCodesInCatalog].join(', ')}</strong>. Verify the exact SEP-11 issuer G-address and derived Stellar Asset Contract C-address below.
            </p>
          )}
        </div>

        <label>Trading close (UTC)
          <input
            name="closes"
            type="datetime-local"
            required
            value={closes}
            disabled={!draftIsEditable}
            onChange={event => {setCloses(event.target.value); setFieldErrors(previous => ({...previous, tradingClose: undefined})); setDraftSaved(false);}}
            aria-invalid={Boolean(fieldErrors.tradingClose)}
            aria-describedby={fieldErrors.tradingClose ? 'tradingClose-error' : undefined}
          />
          <UtcInputContext value={closes} />
          <FieldError name="tradingClose" errors={fieldErrors} />
        </label>
        <label>Market artwork <span className="field-optional">{kind === 'event' ? 'Required for event markets' : 'Optional · price markets show the token mark'}</span><input name="imageFile" type="file" accept="image/jpeg,image/png,image/webp" required={kind === 'event'} /></label>
        <p className="form-note">Artwork uploads are pinned by the backend; a signed Freighter session may be requested. Signing in does not submit the form: review it and select Create again to continue. Only the image CID is stored on-chain.</p>
        <SessionOnboardingHelp feature="drafts" />
        <label>Resolution details / Description <span className="field-optional">Optional</span>
          <textarea name="description" rows="3" value={draftForm.description || ''} onChange={event => updateDraftField('description', event.target.value)} placeholder="Explain the resolution source, criteria, and evidence rules..." style={{width: '100%', resize: 'vertical'}} />
        </label>

        <fieldset style={{border: '1px solid rgba(255,255,255,0.12)', borderRadius: '8px', padding: '12px', display: 'grid', gap: '10px'}}>
          <legend style={{fontSize: '12px', color: '#9aa7b1', padding: '0 6px'}}>Review rules (saved with the proposal)</legend>
          <label>YES resolution rule
            <textarea name="yesRule" rows="2" value={draftForm.yesRule || ''} onChange={event => updateDraftField('yesRule', event.target.value)} aria-invalid={Boolean(fieldErrors.yesRule)} aria-describedby={fieldErrors.yesRule ? 'yesRule-error' : undefined} placeholder="State exactly what must happen for YES." style={{width: '100%', resize: 'vertical'}} />
            <FieldError name="yesRule" errors={fieldErrors} />
          </label>
          <label>NO resolution rule
            <textarea name="noRule" rows="2" value={draftForm.noRule || ''} onChange={event => updateDraftField('noRule', event.target.value)} aria-invalid={Boolean(fieldErrors.noRule)} aria-describedby={fieldErrors.noRule ? 'noRule-error' : undefined} placeholder="State exactly what must happen for NO (must differ from YES)." style={{width: '100%', resize: 'vertical'}} />
            <FieldError name="noRule" errors={fieldErrors} />
          </label>
          <div className="form-row">
            <label>Observation time (UTC) <span className="field-optional">Optional</span>
              <input name="observationTime" type="datetime-local" value={draftForm.observationTime || ''} onChange={event => updateDraftField('observationTime', event.target.value)} aria-invalid={Boolean(fieldErrors.observationTime)} aria-describedby={fieldErrors.observationTime ? 'observationTime-error' : undefined} />
              <UtcInputContext value={draftForm.observationTime} />
              <FieldError name="observationTime" errors={fieldErrors} />
            </label>
            <label>Resolution deadline (UTC)
              <input name="resolutionDeadline" type="datetime-local" value={draftForm.resolutionDeadline || ''} onChange={event => updateDraftField('resolutionDeadline', event.target.value)} aria-invalid={Boolean(fieldErrors.resolutionDeadline)} aria-describedby={fieldErrors.resolutionDeadline ? 'resolutionDeadline-error' : undefined} />
              <UtcInputContext value={draftForm.resolutionDeadline} />
              <FieldError name="resolutionDeadline" errors={fieldErrors} />
            </label>
          </div>
          <label>Sources <span className="field-optional">One URL or citation per line · required before submission</span>
            <textarea name="sources" rows="3" value={draftForm.sources || ''} onChange={event => updateDraftField('sources', event.target.value)} aria-invalid={Boolean(fieldErrors.sources)} aria-describedby={fieldErrors.sources ? 'sources-error' : undefined} placeholder={'https://source-one.example\nhttps://source-two.example'} style={{width: '100%', resize: 'vertical'}} />
            <FieldError name="sources" errors={fieldErrors} />
          </label>
          <label>Unavailable-data policy
            <textarea name="unavailableDataRule" rows="2" value={draftForm.unavailableDataRule || ''} onChange={event => updateDraftField('unavailableDataRule', event.target.value)} aria-invalid={Boolean(fieldErrors.unavailableDataRule)} aria-describedby={fieldErrors.unavailableDataRule ? 'unavailableDataRule-error' : undefined} placeholder="Explain how the market resolves if required data is unavailable." style={{width: '100%', resize: 'vertical'}} />
            <FieldError name="unavailableDataRule" errors={fieldErrors} />
          </label>
          <div className="form-row">
            <label>Equality rule <span className="field-optional">Optional</span>
              <input name="equalityRule" value={draftForm.equalityRule || ''} onChange={event => updateDraftField('equalityRule', event.target.value)} placeholder="If exactly equal to $100, resolve NO." aria-invalid={Boolean(fieldErrors.equalityRule)} aria-describedby={fieldErrors.equalityRule ? 'equalityRule-error' : undefined} />
              <FieldError name="equalityRule" errors={fieldErrors} />
            </label>
            <label>Fallback rule <span className="field-optional">Optional</span>
              <input name="fallbackRule" value={draftForm.fallbackRule || ''} onChange={event => updateDraftField('fallbackRule', event.target.value)} aria-invalid={Boolean(fieldErrors.fallbackRule)} aria-describedby={fieldErrors.fallbackRule ? 'fallbackRule-error' : undefined} />
              <FieldError name="fallbackRule" errors={fieldErrors} />
            </label>
          </div>
          <div className="form-note" aria-label="Equality and boundary examples" style={{fontSize: '12px', lineHeight: '18px', display: 'grid', gap: '6px'}}>
            <p style={{margin: 0}}>Boundary examples at a $100 threshold. Choose exclusive or inclusive wording explicitly; an ambiguous equality rule blocks submission.</p>
            <table style={{borderCollapse: 'collapse', textAlign: 'left', width: '100%'}}>
              <thead>
                <tr>
                  <th scope="col" style={{padding: '2px 8px 2px 0'}}>Rule wording</th>
                  <th scope="col" style={{padding: '2px 8px'}}>Below $100</th>
                  <th scope="col" style={{padding: '2px 8px'}}>Exactly $100</th>
                  <th scope="col" style={{padding: '2px 0 2px 8px'}}>Above $100</th>
                </tr>
              </thead>
              <tbody>
                {BOUNDARY_EXAMPLES.map(example => (
                  <tr key={example.id}>
                    <th scope="row" style={{fontWeight: 500, padding: '2px 8px 2px 0'}}>{example.wording}</th>
                    <td style={{padding: '2px 8px'}}>{example.truthTable.below}</td>
                    <td style={{padding: '2px 8px'}}>{example.truthTable.equal}</td>
                    <td style={{padding: '2px 0 2px 8px'}}>{example.truthTable.above}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p style={{margin: 0}}>
              Equality rule examples: {EQUALITY_EXAMPLES.map(example => `“${example.wording}”`).join(' · ')}.
            </p>
            <p style={{margin: 0}}>These examples are wording guidance only and do not change contract resolution semantics.</p>
          </div>
        </fieldset>

        {rulesDigest && (
          <div className="form-note" aria-label="Canonical rules preview" style={{padding: '12px 14px', border: '1px solid rgba(54, 152, 244, 0.24)', borderRadius: '10px', margin: '12px 0', background: 'rgba(54, 152, 244, 0.03)'}}>
            <p className="form-note" style={{margin: '0 0 8px', fontSize: '12px', color: '#83c8ff'}}>Canonical Rules Digest (SHA-256)</p>
            <code style={{wordBreak: 'break-all', fontSize: '11px', color: '#d7dce0'}}>{rulesDigest}</code>
            <p className="form-note" style={{margin: '4px 0 0', fontSize: '11px', color: '#9aa7b1'}}>This digest is computed from the persisted revision using RFC 8785 canonical JSON. Editing the draft after this preview will invalidate the rules and require a new review before submission.</p>
          </div>
        )}
        {rulesDigestLoading && <p className="form-note" role="status">Loading canonical rules digest…</p>}
        {rulesDigestError && <p className="form-error" role="status">{rulesDigestError}</p>}

        <DraftReviewSummary
          status={savedDraft?.status}
          revisionNumber={savedDraft?.revisionNumber}
          form={{...draftValues, tradingClose: parseUtcInput(closes), observationTime: parseUtcInput(draftForm.observationTime), resolutionDeadline: parseUtcInput(draftForm.resolutionDeadline)}}
          availability={draftAvailability}
        />
        <CollateralReviewSummary
          revision={activeRevisionForSummary}
          fixtureMode={fixtureMode}
          allowlist={collateralAllowlist}
          catalog={catalog}
        />
        <p className="form-note">Price markets use the first post-close observation from three sources. Event markets resolve according to stated evidence providers.</p>
        {previewMode && <p className="form-note">Read-only market preview.</p>}
        {!previewMode && <p className={escrow?.error ? 'form-error' : 'form-note'} aria-label="Market escrow">
          {escrow?.error || (escrow
            ? <>Stakes in this market are escrowed in <strong>{escrow.label}</strong> (contract {escrow.contractId}), set by the deployed market contract. The proposal collateral above is saved with drafts only.</>
            : 'Reading the escrow asset from the market contract…')}
        </p>}
        {writesBlocked && (
          <NetworkGuidanceBanner
            guidance={networkGuidance}
            checkingNetwork={checkingNetwork}
            onCheckNetwork={onCheckNetwork}
            variant="compact"
          />
        )}
        {error && <p className="form-error" role="alert">{error}</p>}
        {uploadFailed && <button type="button" className="button button-secondary" disabled={busy || writesBlocked} onClick={() => formRef.current.requestSubmit()}>Retry upload</button>}
        <div className="dialog-actions" style={{display: 'flex', flexWrap: 'wrap', gap: '8px'}}>
          <button type="button" className="button button-secondary" onClick={onClose}>Cancel</button>
          <button type="button" className="button button-secondary" disabled={draftBusy || busy || previewMode || writesBlocked || !draftAvailability.canSave} onClick={persistDraft}>
            {draftBusy ? 'Saving…' : savedDraft ? 'Save revision' : 'Save draft'}
          </button>
          <button type="button" className="button button-primary" disabled={draftBusy || busy || previewMode || writesBlocked || !draftAvailability.canSubmit} onClick={submitForReview}>
            {savedDraft?.status === 'changes_requested' ? 'Save & resubmit' : 'Submit for review'}
          </button>
          {draftAvailability.canWithdraw && (
            <button type="button" className="button button-quiet" disabled={draftBusy || busy || previewMode || writesBlocked} onClick={withdrawProposal}>Withdraw proposal</button>
          )}
        </div>
        {!draftAvailability.canSubmit && draftAvailability.reason && <p className="form-note" role="status">{draftAvailability.reason}</p>}
        <p className="form-note">Reviewed submissions are saved off-chain first. &ldquo;Create on testnet&rdquo; remains the separate direct on-chain action.</p>
        <div className="dialog-actions"><button className="button button-primary" aria-disabled={writesBlocked || undefined} disabled={busy || previewMode || !escrow?.label}>{previewMode ? 'Preview only' : writesBlocked ? 'Switch Freighter to Testnet' : busy ? 'Submitting…' : 'Create on testnet'}</button></div>
      </form>
    </section>
  </div>;
}
