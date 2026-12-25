import {evaluateResolverEvidenceReview} from '../lib/resolver-evidence-review.mjs';

const BLOCKER_TEXT = {
  'not-designated-resolver': 'Only the designated resolver may finalize. This review is read-only for every other viewer.',
  'evidence-unavailable': 'Evidence is unavailable, so normal finalize is blocked.',
  'source-disagreement': 'Sources disagree, so normal finalize is blocked.',
  'rules-digest-unavailable': 'The exact rules digest is unavailable, so normal finalize is blocked.',
  'policy-unavailable': 'The settlement policy version is unavailable, so normal finalize is blocked.',
};

// Read-only by construction: no interactive or submission callbacks.
// Opening this screen cannot request a signature or submit a decision.
export default function ResolverEvidenceReview({market, viewerAddress}) {
  const review = market?.resolverReview || {};
  const state = evaluateResolverEvidenceReview({
    viewerAddress,
    designatedResolver: review.designatedResolver || market?.resolver,
    evidence: review.evidence || market?.evidencePackage || null,
    evidenceText: review.evidenceText || market?.evidenceText || null,
    evidenceError: review.evidenceError || null,
    rulesDigest: review.rulesDigest || market?.rulesDigest,
    policyVersion: review.policyVersion || market?.policyVersion,
    fallbackRule: review.fallbackRule || market?.fallbackRule,
    unavailableDataRule: review.unavailableDataRule || market?.unavailableDataRule,
  });

  return (
    <section className="detail-panel resolver-evidence-review" data-testid="resolver-evidence-review" aria-labelledby="resolver-evidence-review-title">
      <p className="eyebrow">RESOLVER EVIDENCE REVIEW</p>
      <h2 id="resolver-evidence-review-title">Read-only evidence review before signing</h2>
      <p className="settlement-evidence__note" role="status">
        Opening this review cannot submit a decision, request a signature, or finalize settlement.
      </p>

      <div className="settlement-evidence__facts">
        <div><span>Designated resolver</span><strong>{state.isDesignatedResolver ? 'You are the designated resolver' : 'Not the designated resolver'}</strong></div>
        <div><span>Rules digest</span>{state.rulesDigest ? <code className="settlement-evidence__digest">{state.rulesDigest}</code> : <strong>Unavailable</strong>}</div>
        <div><span>Policy</span><strong>{state.policyVersion || 'Unavailable'}</strong></div>
        <div><span>Normal finalize</span><strong>{state.canFinalizeNormally ? 'Evidence checks pass' : 'Blocked'}</strong></div>
      </div>

      {state.blockers.map(blocker => (
        <p key={blocker} className="evidence-result is-bad" role="alert">{BLOCKER_TEXT[blocker]}</p>
      ))}
      {state.evidenceError && <p className="settlement-evidence__note">{state.evidenceError}</p>}
      {state.showFallback && (
        <p className="settlement-evidence__note" role="status" data-testid="resolver-evidence-fallback">
          Configured fallback: {state.fallback}
        </p>
      )}

      <h3>Observations</h3>
      {state.observations.length ? (
        <ul>
          {state.observations.map((observation, index) => (
            <li key={observation.id || observation.source || index}>
              <code>{JSON.stringify(observation)}</code>
            </li>
          ))}
        </ul>
      ) : <p className="settlement-evidence__note">No observations are available.</p>}

      <h3>Exact evidence</h3>
      {state.exactEvidence
        ? <pre data-testid="resolver-exact-evidence" style={{overflowX: 'auto'}}>{state.exactEvidence}</pre>
        : <p className="settlement-evidence__note">Exact evidence is unavailable.</p>}
    </section>
  );
}
