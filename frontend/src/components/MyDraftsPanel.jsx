import {useEffect, useRef, useState} from 'react';
import {WITHDRAWAL_VS_MODERATION_COPY, isDraftDeployed} from '../../../shared/lifecycle-moderation.mjs';
import PhosphorIcon from '../icons/PhosphorIcon.jsx';
import {getDraft, listDrafts, withdrawDraft} from '../lib/backend.mjs';
import {getDraftActionAvailability} from '../lib/draft-workflow.mjs';
import {useAccessibleDialog} from '../lib/useAccessibleDialog.mjs';

const STATUS_LABELS = {
  draft: 'Draft',
  submitted: 'Submitted',
  changes_requested: 'Changes requested',
  rejected: 'Rejected',
  approved: 'Approved',
  confirmed: 'Confirmed',
  deployed: 'Deployed',
};

const EDITABLE_STATUSES = new Set(['draft', 'changes_requested']);

function formatDate(epochSeconds) {
  if (!epochSeconds) return '';
  return new Date(epochSeconds * 1000).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

export default function MyDraftsPanel({onSelectDraft, onClose}) {
  const dialogRef = useRef(null);
  useAccessibleDialog({isOpen: true, busy: false, onClose, containerRef: dialogRef});
  const [drafts, setDrafts] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [statusMessage, setStatusMessage] = useState('');
  const [loadingId, setLoadingId] = useState(null);
  const [withdrawingId, setWithdrawingId] = useState(null);

  useEffect(() => {
    const controller = new AbortController();
    listDrafts({signal: controller.signal})
      .then(list => setDrafts(list))
      .catch(err => {
        if (err.name !== 'AbortError') {
          setLoadError(err.message || 'Could not load drafts. Make sure you are signed in.');
        }
      });
    return () => controller.abort();
  }, []);

  async function handleOpen(draft) {
    setLoadingId(draft.id);
    try {
      const full = await getDraft(draft.id);
      // The server returns revisions in descending order; first is the current revision.
      const currentRevision = full.revisions?.[0] ?? null;
      onSelectDraft({
        draft: full.draft,
        revision: currentRevision,
        reviews: full.reviews ?? [],
      });
    } catch (err) {
      setLoadError(err.message || 'Could not load that draft.');
    } finally {
      setLoadingId(null);
    }
  }

  async function handleWithdraw(draft) {
    setWithdrawingId(draft.id);
    setLoadError('');
    setStatusMessage('');
    try {
      await withdrawDraft(draft.id);
      setDrafts(prev => (prev || []).map(item => (
        item.id === draft.id ? {...item, status: 'draft'} : item
      )));
      setStatusMessage(`Draft #${draft.id} withdrawn to editable draft. Any pending publication intent was invalidated.`);
    } catch (err) {
      setLoadError(err.message || 'Could not withdraw that draft.');
    } finally {
      setWithdrawingId(null);
    }
  }

  return (
    <div className="dialog-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <section
        ref={dialogRef}
        tabIndex={-1}
        className="dialog-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="my-drafts-title"
        style={{maxWidth: '640px'}}
      >
        <div className="dialog-heading">
          <div>
            <p className="eyebrow">CREATOR WORKSPACE</p>
            <h2 id="my-drafts-title">My drafts</h2>
          </div>
          <button className="icon-button" aria-label="Close dialog" onClick={onClose}>
            <PhosphorIcon name="close" />
          </button>
        </div>

        <p className="form-note" style={{margin: '8px 0 12px'}}>
          <strong>Draft withdrawal vs. discovery moderation:</strong> {WITHDRAWAL_VS_MODERATION_COPY.withdrawalSummary} {WITHDRAWAL_VS_MODERATION_COPY.moderationSummary}
        </p>

        {loadError && (
          <p className="form-error" role="alert" style={{margin: '12px 0'}}>
            {loadError}
          </p>
        )}

        {statusMessage && (
          <p className="status-message" role="status" style={{margin: '12px 0'}}>
            {statusMessage}
          </p>
        )}

        {!drafts && !loadError && (
          <p className="form-note" style={{padding: '24px 0', textAlign: 'center'}}>
            Loading drafts…
          </p>
        )}

        {drafts && drafts.length === 0 && (
          <p className="form-note" style={{padding: '24px 0', textAlign: 'center'}}>
            No drafts yet. Use the market creation form to save a draft without publishing.
          </p>
        )}

        {drafts && drafts.length > 0 && (
          <ul
            style={{
              listStyle: 'none',
              margin: '8px 0 0',
              padding: 0,
              display: 'grid',
              gap: '8px',
            }}
            aria-label="Your drafts"
          >
            {drafts.map(draft => {
              const editable = EDITABLE_STATUSES.has(draft.status);
              const availability = getDraftActionAvailability(draft.status);
              const deployed = isDraftDeployed(draft.status);
              return (
                <li
                  key={draft.id}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '1fr auto',
                    alignItems: 'center',
                    gap: '12px',
                    padding: '12px 14px',
                    background: 'rgba(255,255,255,0.04)',
                    border: '1px solid rgba(255,255,255,0.08)',
                    borderRadius: '8px',
                  }}
                >
                  <div style={{minWidth: 0}}>
                    <p
                      style={{
                        margin: 0,
                        fontWeight: 600,
                        color: '#f2f4f6',
                        fontSize: '14px',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                      title={draft.question || '(no question)'}
                    >
                      {draft.question || <em style={{color: '#6b7280'}}>No question set</em>}
                    </p>
                    <p style={{margin: '2px 0 0', fontSize: '12px', color: '#9ba3af'}}>
                      {STATUS_LABELS[draft.status] ?? draft.status}
                      {' · '}
                      Revision {draft.revisionNumber ?? 1}
                      {' · '}
                      {formatDate(draft.updatedAt ?? draft.createdAt)}
                    </p>
                    {deployed && (
                      <p className="form-note" style={{margin: '4px 0 0', fontSize: '12px'}}>
                        Withdrawal unavailable after confirmed deployment. Discovery moderation is separate and does not alter on-chain state or claims.
                      </p>
                    )}
                  </div>
                  <div style={{display: 'flex', gap: '8px', alignItems: 'center'}}>
                    {availability.canWithdraw && (
                      <button
                        type="button"
                        className="button button-quiet"
                        disabled={withdrawingId === draft.id || loadingId === draft.id}
                        onClick={() => handleWithdraw(draft)}
                        aria-label={`Withdraw draft: ${draft.question || 'untitled'}`}
                        style={{whiteSpace: 'nowrap', fontSize: '13px', padding: '6px 12px'}}
                      >
                        {withdrawingId === draft.id ? 'Withdrawing…' : 'Withdraw'}
                      </button>
                    )}
                    <button
                      className="button button-secondary"
                      disabled={loadingId === draft.id || withdrawingId === draft.id}
                      onClick={() => handleOpen(draft)}
                      aria-label={`${editable ? 'Edit' : 'View'} draft: ${draft.question || 'untitled'}`}
                      style={{whiteSpace: 'nowrap', fontSize: '13px', padding: '6px 12px'}}
                    >
                      {loadingId === draft.id
                        ? 'Loading…'
                        : editable
                          ? <><PhosphorIcon name="pencil" size={14} /> Edit</>
                          : <><PhosphorIcon name="eye" size={14} /> View</>
                      }
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        <div className="dialog-actions" style={{marginTop: '16px'}}>
          <button className="button button-secondary" onClick={onClose}>Close</button>
        </div>
      </section>
    </div>
  );
}
