import {useEffect, useState} from 'react';
import {getDraft, getOwnedDrafts} from '../lib/backend.mjs';
import {revisionsWithDecisions} from '../lib/review-workflow.mjs';
import SessionOnboardingHelp from './SessionOnboardingHelp.jsx';

const DECISION_LABELS = {
  changes_requested: 'Changes requested',
  rejected: 'Rejected',
  approved: 'Approved',
};

export default function CreatorReviewStatus() {
  const [rows, setRows] = useState([]);
  const [notice, setNotice] = useState('Loading saved proposal decisions…');
  const [busy, setBusy] = useState(false);

  async function load() {
    setBusy(true);
    try {
      const drafts = await getOwnedDrafts();
      if (!drafts.length) {
        setRows([]);
        setNotice('No saved proposals yet.');
        return;
      }
      const detailed = await Promise.all(drafts.slice(0, 10).map(async draft => {
        const result = await getDraft(draft.id);
        const mappedRevisions = revisionsWithDecisions(result.revisions, result.reviews);
        const hasAnyDecision = mappedRevisions.some(item => item.latestDecision);
        return {
          id: draft.id,
          status: draft.status,
          question: draft.question || result.revisions[0]?.question || 'Untitled draft',
          revisions: mappedRevisions,
          hasAnyDecision,
        };
      }));
      setRows(detailed);
      setNotice(detailed.some(row => row.hasAnyDecision) ? '' : 'Saved proposals have no review decisions yet.');
    } catch (err) {
      setRows([]);
      setNotice(err.status === 401
        ? 'Sign in to the activity profile to see decisions on your saved proposals.'
        : (err.message || 'Review decisions could not be loaded.'));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  return (
    <section className="workspace-panel" aria-label="Saved proposal review decisions">
      <div className="panel-heading">
        <div><h2>Review decisions</h2><p>Decision, category, exact reason, matching revision and approval expiry from the server.</p></div>
        <button className="button button-quiet" disabled={busy} onClick={load}>Refresh</button>
      </div>
      <SessionOnboardingHelp feature="drafts" />
      {notice && <p className="form-note" role="status">{notice}</p>}
      <div style={{display: 'grid', gap: '8px'}}>
        {rows.filter(row => row.hasAnyDecision).map(row => (
          <article key={row.id} className="form-note" style={{display: 'grid', gap: '6px', padding: '10px 12px'}}>
            <strong style={{color: '#f2f4f6'}}>#{row.id} · {row.question}</strong>
            <p className="form-note" style={{margin: 0}}>Draft status <strong>{row.status}</strong></p>
            {row.revisions.map(revision => {
              const decision = revision.latestDecision;
              return (
                <div
                  key={revision.id}
                  style={{display: 'grid', gap: '2px', paddingTop: '6px', borderTop: '1px solid rgba(255,255,255,0.08)'}}
                >
                  <p className="form-note" style={{margin: 0}}>
                    Revision #{revision.revisionNumber ?? revision.id ?? '?'}
                    {decision
                      ? <> · Decision <strong>{DECISION_LABELS[decision.decision] || decision.decision}</strong></>
                      : ' · No review decision recorded'}
                  </p>
                  {decision && (
                    <>
                      {decision.reasonCategoryLabel && (
                        <p className="form-note" style={{margin: 0}}>Category: <strong>{decision.reasonCategoryLabel}</strong></p>
                      )}
                      <p className="form-note" style={{margin: 0, whiteSpace: 'pre-wrap'}}>Reason: {decision.reason || 'No reason provided.'}</p>
                      {decision.decision === 'approved' && (
                        <p className="form-note" style={{margin: 0}}>Approval expiry: {decision.expiryLabel}</p>
                      )}
                      <p className="form-note" style={{margin: 0}}>Reviewer: {decision.reviewerWallet || 'Unknown'}</p>
                    </>
                  )}
                </div>
              );
            })}
          </article>
        ))}
      </div>
    </section>
  );
}
