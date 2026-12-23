import {useEffect, useState} from 'react';
import PhosphorIcon from '../icons/PhosphorIcon.jsx';
import SessionOnboardingHelp from './SessionOnboardingHelp.jsx';
import TimestampContext from './TimestampContext.jsx';
import {getCurrentSession, getDraft, getReviewQueue, submitReview} from '../lib/backend.mjs';
import {
  CHANGE_REQUEST_REASON_CATEGORIES,
  CHANGE_REQUEST_REASON_MAX_LENGTH,
  CHANGE_REQUEST_REASON_MIN_LENGTH,
  buildReviewPayload,
  decisionAvailability,
  diffRevisions,
  decisionErrorFeedback,
  formatReviewDecision,
  formatUtcSeconds,
  revisionRuleSummary,
} from '../lib/review-workflow.mjs';

function RevisionRules({revision}) {
  const rules = revisionRuleSummary(revision);
  return (
    <section aria-label="Saved revision rules" className="form-note" style={{display: 'grid', gap: '6px', padding: '12px 14px'}}>
      <div style={{display: 'flex', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap'}}>
        <strong style={{color: '#f2f4f6'}}>{rules.question || 'Untitled draft'}</strong>
        <span className="status-pill">Revision #{rules.revisionNumber || '?'} · ID {rules.revisionId ?? '?'}</span>
      </div>
      <dl style={{display: 'grid', gap: '4px', margin: 0, fontSize: '12px', lineHeight: '18px'}}>
        <div><dt style={{display: 'inline', color: '#9aa7b1'}}>YES rule: </dt><dd style={{display: 'inline', margin: 0}}>{rules.yesRule || 'Missing'}</dd></div>
        <div><dt style={{display: 'inline', color: '#9aa7b1'}}>NO rule: </dt><dd style={{display: 'inline', margin: 0}}>{rules.noRule || 'Missing'}</dd></div>
        <div><dt style={{display: 'inline', color: '#9aa7b1'}}>Sources: </dt><dd style={{display: 'inline', margin: 0}}>{rules.sources.length ? rules.sources.join(' · ') : 'Missing'}</dd></div>
        <div><dt style={{display: 'inline', color: '#9aa7b1'}}>Unavailable data: </dt><dd style={{display: 'inline', margin: 0}}>{rules.unavailableDataRule || 'Missing'}</dd></div>
        <div><dt style={{display: 'inline', color: '#9aa7b1'}}>Trading close: </dt><dd style={{display: 'inline', margin: 0}}><TimestampContext value={revision.tradingClose} /></dd></div>
        <div><dt style={{display: 'inline', color: '#9aa7b1'}}>Observation: </dt><dd style={{display: 'inline', margin: 0}}><TimestampContext value={revision.observationTime} /></dd></div>
        <div><dt style={{display: 'inline', color: '#9aa7b1'}}>Resolution deadline: </dt><dd style={{display: 'inline', margin: 0}}><TimestampContext value={revision.resolutionDeadline} /></dd></div>
      </dl>
    </section>
  );
}

export default function ReviewerQueuePage() {
  const [session, setSession] = useState(null);
  const [queue, setQueue] = useState([]);
  const [selected, setSelected] = useState(null);
  const [decision, setDecision] = useState('');
  const [reasonCategory, setReasonCategory] = useState('');
  const [reason, setReason] = useState('');
  const [expiryInput, setExpiryInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [queueNotice, setQueueNotice] = useState('');
  const [queueLoading, setQueueLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState('pending');

  async function loadQueue() {
    setBusy(true);
    setQueueLoading(true);
    setError('');
    let nextSession = null;
    try {
      nextSession = await getCurrentSession();
      setSession(nextSession);
    } catch (err) {
      setSession(null);
      setError(decisionErrorFeedback(err));
    }

    if (nextSession && !(nextSession.canReviewQueue || nextSession.isActiveReviewer || nextSession.isSuperAdmin)) {
      setQueue([]);
      setQueueNotice('Your session can view markets but does not have reviewer queue access.');
      setBusy(false);
      setQueueLoading(false);
      return;
    }

    try {
      const rows = await getReviewQueue();
      setQueue(rows);
      setQueueNotice('');
    } catch (err) {
      setQueue([]);
      setError(decisionErrorFeedback(err));
    } finally {
      setBusy(false);
      setQueueLoading(false);
    }
  }

  useEffect(() => {
    loadQueue();
  }, []);

  async function inspect(draftId) {
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      const result = await getDraft(draftId);
      const revision = result?.revisions?.[0];
      if (!revision || !result?.draft) throw new Error('This queue item has no readable saved revision.');
      const previousRevision = result.revisions[1] || null;
      setSelected({draft: result.draft, revision, previousRevision, reviews: result.reviews || []});
      setDecision('');
      setReasonCategory('');
      setReason('');
      setExpiryInput('');
    } catch (err) {
      setSelected(null);
      setError(decisionErrorFeedback(err));
    } finally {
      setBusy(false);
    }
  }

  async function submitDecision(event) {
    event.preventDefault();
    if (!selected) return;
    let payload;
    try {
      payload = buildReviewPayload({
        decision,
        reason,
        reasonCategory: decision === 'changes_requested' ? reasonCategory : '',
        expiryInput,
        expectedRevisionId: selected.revision.id,
        requireReasonCategory: decision === 'changes_requested',
      });
    } catch (err) {
      setError(err.message);
      return;
    }
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      const result = await submitReview(selected.draft.id, payload);
      setSuccess(`Decision saved: ${result.status || payload.decision} for revision #${selected.revision.revisionNumber}.`);
      await loadQueue();
      const refreshed = await getDraft(selected.draft.id);
      setSelected(previous => previous && ({
        ...previous,
        draft: refreshed.draft || previous.draft,
        reviews: refreshed.reviews || previous.reviews,
      }));
    } catch (err) {
      setError(decisionErrorFeedback(err));
    } finally {
      setBusy(false);
    }
  }

  const availability = decisionAvailability(session, selected?.draft || {});
  const revisionChanges = selected?.previousRevision
    ? diffRevisions(selected.previousRevision, selected.revision)
    : [];
  const filteredQueue = queue.filter(item => (
    statusFilter === 'all' ||
    (statusFilter === 'pending' ? item.status === 'submitted' : item.status === statusFilter)
  ));
  const statusLabel = status => ({
    submitted: 'Pending',
    changes_requested: 'Changes requested',
    rejected: 'Rejected',
    approved: 'Approved',
  }[status] || status);

  return (
    <>
      <div className="page-heading">
        <div><p className="eyebrow">REVIEW WORKSPACE</p><h1>Reviewer queue</h1></div>
        <button className="button button-quiet" disabled={busy} onClick={loadQueue}>Refresh</button>
      </div>

      <SessionOnboardingHelp feature="review" />

      {error && <p className="form-error" role="alert">{error}</p>}
      {success && <p className="status-message" role="status">{success}</p>}

      <div className="activity-layout">
        <section className="workspace-panel" aria-label="Submitted draft queue">
          <div className="panel-heading"><div><h2>Submitted drafts</h2><p>Open a saved revision before deciding.</p></div></div>
          <label style={{display: 'flex', alignItems: 'center', gap: '8px', margin: '12px 0'}}>
            <span>Filter status</span>
            <select aria-label="Filter reviewer queue by status" value={statusFilter} onChange={event => setStatusFilter(event.target.value)}>
              <option value="pending">Pending</option>
              <option value="changes_requested">Changes requested</option>
              <option value="rejected">Rejected</option>
              <option value="approved">Approved</option>
              <option value="all">All statuses</option>
            </select>
          </label>
          {queueLoading && <p className="form-note" role="status">Loading reviewer queue…</p>}
          {!queueLoading && queueNotice && <p className="form-note" role="status">{queueNotice}</p>}
          {!queueLoading && !queueNotice && filteredQueue.length === 0 && (
            <p className="form-note" role="status">
              {queue.length === 0 ? 'No drafts are available in the reviewer queue.' : 'No ' + (statusFilter === 'pending' ? 'pending' : statusLabel(statusFilter).toLowerCase()) + ' drafts in the reviewer queue.'}
            </p>
          )}
          <div style={{display: 'grid', gap: '8px'}}>
            {filteredQueue.map(item => (
              <div key={item.id} className="form-note" style={{display: 'grid', gap: '6px', padding: '10px 12px'}}>
                <strong style={{color: '#f2f4f6'}}>#{item.id} · {item.question || 'Untitled draft'}</strong>
                <p className="form-note" style={{margin: 0}}>
                  <span className="status-pill">{statusLabel(item.status)}</span>
                  {' · '}Revision #{item.revisionNumber || '?'} · {item.ownerWallet} · {formatUtcSeconds(item.updatedAt)}
                </p>
                <button
                  type="button"
                  className="button button-secondary"
                  disabled={busy}
                  onClick={() => inspect(item.id)}
                >
                  Inspect saved revision
                </button>
              </div>
            ))}
          </div>
        </section>

        <section className="workspace-panel" aria-label="Review decision">
          <div className="panel-heading"><div><h2>Decision</h2><p>The exact saved revision ID is sent with every decision.</p></div></div>
          {!selected && <p className="form-note" role="status">Select a queued draft to load its saved rules.</p>}
          {selected && <>
            <section className="form-note" aria-label="Changes from previous revision" style={{display: 'grid', gap: '10px', padding: '12px 14px'}}>
              <div>
                <strong style={{color: '#f2f4f6'}}>Revision comparison</strong>
                <p style={{margin: '4px 0 0'}}>Comparing revision #{selected.previousRevision?.revisionNumber ?? '—'} (ID {selected.previousRevision?.id ?? '—'}) with revision #{selected.revision.revisionNumber || '?'} (ID {selected.revision.id ?? '?'}) currently under review.</p>
              </div>
              {!selected.previousRevision && <p role="status" style={{margin: 0}}>This is the first saved revision; there is no earlier revision to compare.</p>}
              {selected.previousRevision && revisionChanges.length === 0 && <p role="status" style={{margin: 0}}>No editable fields changed from the previous revision.</p>}
              {revisionChanges.map(change => (
                <div key={change.field} style={{display: 'grid', gap: '4px', borderTop: '1px solid #39434c', paddingTop: '8px'}}>
                  <strong>{change.label} · {change.kind}</strong>
                  {change.kind !== 'added' && <div><span style={{color: '#9aa7b1'}}>Before: </span><pre style={{whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', margin: 0, font: 'inherit'}}>{change.before}</pre></div>}
                  {change.kind !== 'removed' && <div><span style={{color: '#9aa7b1'}}>After: </span><pre style={{whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', margin: 0, font: 'inherit'}}>{change.after}</pre></div>}
                </div>
              ))}
            </section>
                        <RevisionRules revision={selected.revision} />
            {availability.reason && <p className="form-note" role="status">{availability.reason}</p>}
            <form className="dialog-form" onSubmit={submitDecision} style={{padding: 0}}>
              <label>Decision
                <select
                  value={decision}
                  onChange={event => {
                    const nextDecision = event.target.value;
                    setDecision(nextDecision);
                    if (nextDecision !== 'changes_requested') setReasonCategory('');
                  }}
                  disabled={!availability.canDecide || busy}
                >
                  <option value="">Choose a decision…</option>
                  <option value="changes_requested">Request changes</option>
                  <option value="rejected">Reject</option>
                  <option value="approved">Approve</option>
                </select>
              </label>
              {decision === 'changes_requested' && (
                <label>Reason category
                  <select
                    aria-label="Reason category"
                    value={reasonCategory}
                    onChange={event => setReasonCategory(event.target.value)}
                    disabled={!availability.canDecide || busy}
                    required
                  >
                    <option value="">Choose a reason category…</option>
                    {CHANGE_REQUEST_REASON_CATEGORIES.map(category => (
                      <option key={category.id} value={category.id}>{category.label}</option>
                    ))}
                  </select>
                  {selectedCategory && (
                    <span className="form-note" style={{margin: 0}}>{selectedCategory.description}</span>
                  )}
                </label>
              )}
              <label>{decision === 'changes_requested' ? 'Specific explanation' : 'Reason'}
                <textarea
                  rows="3"
                  value={reason}
                  onChange={event => setReason(event.target.value)}
                  disabled={!availability.canDecide || busy}
                  maxLength={decision === 'changes_requested' ? CHANGE_REQUEST_REASON_MAX_LENGTH : undefined}
                  required={decision === 'changes_requested'}
                  style={{width: '100%', resize: 'vertical'}}
                  placeholder={decision === 'changes_requested'
                    ? `Explain what must change on revision #${selected.revision.revisionNumber} (minimum ${CHANGE_REQUEST_REASON_MIN_LENGTH} characters).`
                    : 'Explain the decision for the creator.'}
                />
                {decision === 'changes_requested' && (
                  <span className="form-note" style={{margin: 0}}>
                    {trimmedReasonLength}/{CHANGE_REQUEST_REASON_MIN_LENGTH} min characters (max {CHANGE_REQUEST_REASON_MAX_LENGTH}). Exact text is preserved in audit history.
                  </span>
                )}
              </label>
              {decision === 'approved' && <label>Approval expiry (UTC)
                <input type="datetime-local" value={expiryInput} onChange={event => setExpiryInput(event.target.value)} disabled={!availability.canDecide || busy} />
              </label>}
              <button className="button button-primary" disabled={!availability.canDecide || busy || !decision}>
                {busy ? 'Saving…' : 'Submit decision'}
              </button>
            </form>
          </>}
        </section>
      </div>
      <p className="form-note"><PhosphorIcon name="info" size={14} /> Queue access and decision rights are checked separately by the server. A super-admin may read but not decide.</p>
    </>
  );
}
