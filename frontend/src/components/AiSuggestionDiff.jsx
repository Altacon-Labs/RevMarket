import {useEffect, useState} from 'react';
import {buildAiSuggestionDiff, checkAiSuggestionStaleness} from '../lib/ai-suggestion-diff.mjs';

function formatFieldValue(value, kind) {
  if (kind === 'list') {
    if (!Array.isArray(value) || value.length === 0) return 'Not set';
    return value.join('\n');
  }
  return value ? String(value) : 'Not set';
}

export default function AiSuggestionDiff({
  aiResult,
  savedRevision,
  savedDraft,
  currentForm,
  busy = false,
  applyError = '',
  onAcceptSelected,
  onRejectAll,
}) {
  const [decisions, setDecisions] = useState({});

  const revisionKey = aiResult?.sourceRevision
    ? `${aiResult.sourceRevision.draftId}:${aiResult.sourceRevision.revisionId}:${aiResult.sourceRevision.contentHash}`
    : '';

  useEffect(() => {
    setDecisions({});
  }, [revisionKey]);

  if (!aiResult) return null;

  let diff;
  try {
    diff = buildAiSuggestionDiff(savedRevision, aiResult);
  } catch (err) {
    return (
      <div className="form-note" role="alert" data-ai-diff-state="invalid" style={{padding: '10px 12px', background: 'rgba(240, 91, 101, 0.08)', border: '1px solid rgba(240, 91, 101, 0.35)', borderRadius: '6px', margin: '8px 0'}}>
        <p className="form-error" style={{margin: 0}}>{err.message}</p>
        <button type="button" className="button button-secondary" onClick={onRejectAll} style={{marginTop: '8px'}}>
          Dismiss
        </button>
      </div>
    );
  }

  const staleness = checkAiSuggestionStaleness(aiResult, {
    savedDraft,
    savedRevision,
    currentForm,
  });

  const acceptedFields = diff.changedFields
    .map(entry => entry.field)
    .filter(field => decisions[field] === 'accept');

  const shortHash = diff.sourceRevision.contentHash
    ? diff.sourceRevision.contentHash.slice(0, 12)
    : '';

  function setFieldDecision(field, decision) {
    setDecisions(previous => ({...previous, [field]: decision}));
  }

  return (
    <section
      className="form-note"
      aria-label="AI suggestion diff"
      data-ai-diff-revision={diff.sourceRevision.revisionId}
      data-ai-diff-stale={staleness.stale ? 'true' : 'false'}
      style={{
        padding: '12px',
        background: 'rgba(255,255,255,0.04)',
        border: staleness.stale
          ? '1px solid rgba(240, 91, 101, 0.45)'
          : '1px solid rgba(54, 152, 244, 0.32)',
        borderRadius: '8px',
        margin: '8px 0',
        display: 'grid',
        gap: '10px',
      }}
    >
      <div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap'}}>
        <strong style={{color: '#f2f4f6', fontSize: '13px'}}>
          AI Suggestions · draft revision #{diff.sourceRevision.revisionNumber}
          {shortHash ? ` (${shortHash})` : ''}
        </strong>
        <span className="status-pill" style={{fontSize: '11px'}}>
          Confidence: {diff.confidence}
        </span>
      </div>

      {staleness.stale && (
        <p className="form-error" role="alert" style={{margin: 0}}>
          {staleness.reason}
        </p>
      )}

      {!diff.hasChanges && (
        <p style={{margin: 0, color: '#9aa7b1', fontSize: '12px'}}>
          AI did not propose any field changes compared to saved revision #{diff.sourceRevision.revisionNumber}.
        </p>
      )}

      {diff.changedFields.length > 0 && (
        <div style={{display: 'grid', gap: '8px'}}>
          {diff.changedFields.map(entry => {
            const decision = decisions[entry.field] || 'pending';
            return (
              <div
                key={entry.field}
                data-diff-field={entry.field}
                data-diff-decision={decision}
                style={{
                  padding: '10px',
                  borderRadius: '6px',
                  background: 'rgba(0,0,0,0.2)',
                  border: decision === 'accept'
                    ? '1px solid rgba(40, 200, 129, 0.5)'
                    : decision === 'reject'
                      ? '1px solid rgba(240, 91, 101, 0.35)'
                      : '1px solid rgba(255,255,255,0.1)',
                  display: 'grid',
                  gap: '6px',
                }}
              >
                <div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap'}}>
                  <strong style={{fontSize: '12px', color: '#f2f4f6'}}>{entry.label}</strong>
                  <div style={{display: 'flex', gap: '6px'}}>
                    <button
                      type="button"
                      className={decision === 'accept' ? 'button button-primary' : 'button button-secondary'}
                      disabled={staleness.stale || busy}
                      aria-pressed={decision === 'accept'}
                      onClick={() => setFieldDecision(entry.field, decision === 'accept' ? 'pending' : 'accept')}
                      style={{fontSize: '12px', padding: '4px 8px'}}
                    >
                      Accept
                    </button>
                    <button
                      type="button"
                      className="button button-quiet"
                      disabled={busy}
                      aria-pressed={decision === 'reject'}
                      onClick={() => setFieldDecision(entry.field, decision === 'reject' ? 'pending' : 'reject')}
                      style={{fontSize: '12px', padding: '4px 8px'}}
                    >
                      Reject
                    </button>
                  </div>
                </div>
                <div style={{display: 'grid', gap: '4px', fontSize: '12px', lineHeight: '18px'}}>
                  <div style={{padding: '6px 8px', borderRadius: '4px', background: 'rgba(240, 91, 101, 0.08)'}}>
                    <span style={{color: '#ff9399', fontWeight: 600}}>Saved (#{diff.sourceRevision.revisionNumber}): </span>
                    <span style={{whiteSpace: 'pre-wrap'}}>{formatFieldValue(entry.currentValue, entry.kind)}</span>
                  </div>
                  <div style={{padding: '6px 8px', borderRadius: '4px', background: 'rgba(40, 200, 129, 0.08)'}}>
                    <span style={{color: '#74dfab', fontWeight: 600}}>Suggested: </span>
                    <span style={{whiteSpace: 'pre-wrap'}}>{formatFieldValue(entry.suggestedValue, entry.kind)}</span>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {diff.ambiguityFlags.length > 0 && (
        <p style={{margin: 0, color: '#ffaa00', fontSize: '12px'}}>
          Ambiguity note: {diff.ambiguityFlags.join('; ')}
        </p>
      )}
      {diff.unresolved.length > 0 && (
        <p style={{margin: 0, color: '#9aa7b1', fontSize: '12px'}}>
          Needs human decision: {diff.unresolved.join('; ')}
        </p>
      )}
      {diff.duplicateCandidates.length > 0 && (
        <p style={{margin: 0, color: '#9aa7b1', fontSize: '12px'}}>
          Similar markets: {diff.duplicateCandidates.join('; ')}
        </p>
      )}

      {applyError && (
        <p className="form-error" role="alert" style={{margin: 0}}>
          {applyError}
        </p>
      )}

      <div style={{display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center'}}>
        {diff.hasChanges && (
          <button
            type="button"
            className="button button-primary"
            disabled={staleness.stale || busy || acceptedFields.length === 0}
            onClick={() => onAcceptSelected?.(acceptedFields)}
          >
            {busy ? 'Saving new revision…' : `Accept selected (${acceptedFields.length}) & save revision`}
          </button>
        )}
        <button
          type="button"
          className="button button-secondary"
          disabled={busy}
          onClick={onRejectAll}
        >
          Reject all
        </button>
      </div>
    </section>
  );
}
