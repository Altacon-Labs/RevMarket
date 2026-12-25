import {useEffect, useState} from 'react';
import {Link} from 'react-router-dom';
import {getDraft, getOwnedDrafts, listPublicationIntents} from '../lib/backend.mjs';
import {buildRevisionTimeline, formatReviewDecision, revisionsWithDecisions} from '../lib/review-workflow.mjs';
import SessionOnboardingHelp from './SessionOnboardingHelp.jsx';

const DECISION_LABELS = {
  changes_requested: 'Changes requested',
  rejected: 'Rejected',
  approved: 'Approved',
};

const STATUS_LABELS = {
  complete: 'Complete',
  pending: 'Pending',
  invalidated: 'Invalidated',
  expired: 'Expired',
  not_started: 'Not started',
  not_confirmed: 'Not confirmed',
  confirmed: 'Confirmed',
};

const STATUS_COLORS = {
  complete: '#4caf89',
  pending: '#83c8ff',
  invalidated: '#ff9399',
  expired: '#ffb46a',
  not_started: '#6b7280',
  not_confirmed: '#6b7280',
  confirmed: '#4caf89',
};

function TimelineStep({step}) {
  const color = STATUS_COLORS[step.status] || '#9aa7b1';
  return (
    <li
      data-testid={`timeline-step-${step.revisionId}-${step.id}`}
      style={{display: 'grid', gap: '2px', padding: '8px 0', borderTop: '1px solid rgba(255,255,255,0.08)'}}
    >
      <div style={{display: 'flex', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap'}}>
        <span style={{fontSize: '12px', color: '#f2f4f6'}}>
          <strong>{step.label}</strong> <span style={{color: '#9aa7b1'}}>· {step.revisionLabel}</span>
        </span>
        <span className="status-pill" style={{borderColor: color, color}}>{STATUS_LABELS[step.status] || step.status}</span>
      </div>
      <p className="form-note" style={{margin: 0}}>{step.detail}</p>
      {step.intentLink && (
        <p className="form-note" style={{margin: 0}}>
          <Link to={step.intentLink}>Open publication intent #{step.intentId}</Link>
        </p>
      )}
      {step.txHash && (
        <p className="form-note" style={{margin: 0, wordBreak: 'break-all'}}>
          Confirmed tx: <code>{step.txHash}</code>
        </p>
      )}
      {!step.txHash && step.id === 'deployment_receipt' && (
        <p className="form-note" style={{margin: 0, color: '#9aa7b1'}}>
          No confirmed deployment receipt linked.
        </p>
      )}
    </li>
  );
}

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
        let intents = [];
        try {
          const intentResult = await listPublicationIntents(draft.id);
          intents = Array.isArray(intentResult?.intents) ? intentResult.intents : [];
        } catch {
          intents = [];
        }
        const mappedRevisions = revisionsWithDecisions(result.revisions, result.reviews);
        const timeline = buildRevisionTimeline({
          draft: result.draft || draft,
          revisions: result.revisions || [],
          reviews: (result.reviews || []).map(review => formatReviewDecision(review)),
          auditEvents: result.auditEvents || [],
          intents,
        });
        const hasAnyDecision = mappedRevisions.some(item => item.latestDecision);
        return {
          id: draft.id,
          status: draft.status,
          question: draft.question || result.revisions[0]?.question || 'Untitled draft',
          revisions: mappedRevisions,
          timeline,
          hasAnyDecision,
          hasTimeline: timeline.length > 0,
        };
      }));
      setRows(detailed);
      setNotice(detailed.some(row => row.hasTimeline) ? '' : 'Saved proposals have no timeline events yet.');
    } catch (err) {
      setRows([]);
      setNotice(err.status === 401
        ? 'Sign in to the activity profile to see proposal timeline status.'
        : (err.message || 'Proposal timeline could not be loaded.'));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  return (
    <section className="workspace-panel" aria-label="Saved proposal review and publication timeline">
      <div className="panel-heading">
        <div>
          <h2>Proposal timeline</h2>
          <p>Revision-aware draft, submission, review, approval, confirmation, and deployment receipt states. Backend status alone never claims deployment.</p>
        </div>
        <button className="button button-quiet" disabled={busy} onClick={load}>Refresh</button>
      </div>
      <SessionOnboardingHelp feature="drafts" />
      {notice && <p className="form-note" role="status">{notice}</p>}
      <div style={{display: 'grid', gap: '8px'}}>
        {rows.filter(row => row.hasTimeline).map(row => (
          <article key={row.id} className="form-note" style={{display: 'grid', gap: '6px', padding: '10px 12px'}}>
            <strong style={{color: '#f2f4f6'}}>#{row.id} · {row.question}</strong>
            <p className="form-note" style={{margin: 0}}>Draft status <strong>{row.status}</strong> (backend record; not a deployment confirmation)</p>
            {row.timeline.map(group => (
              <div key={group.revisionId} style={{display: 'grid', gap: '4px', marginTop: '4px'}}>
                <p className="form-note" style={{margin: 0, color: '#d8e2ea'}}>
                  <strong>{group.label}</strong>{group.isCurrent ? ' · current revision' : ''}
                </p>
                <ul style={{listStyle: 'none', margin: 0, padding: 0, display: 'grid'}}>
                  {group.steps.map(step => <TimelineStep key={`${group.revisionId}-${step.id}`} step={step} />)}
                </ul>
                {(() => {
                  const revision = row.revisions.find(item => item.id === group.revisionId);
                  const decision = revision?.latestDecision;
                  if (!decision) return null;
                  return (
                    <p className="form-note" style={{margin: 0}}>
                      Latest decision: <strong>{DECISION_LABELS[decision.decision] || decision.decision}</strong>
                      {decision.reasonCategoryLabel ? ` · ${decision.reasonCategoryLabel}` : ''}
                    </p>
                  );
                })()}
              </div>
            ))}
          </article>
        ))}
      </div>
    </section>
  );
}
