import {useEffect, useState} from 'react';
import {Link} from 'react-router-dom';
import PhosphorIcon from '../icons/PhosphorIcon.jsx';
import {
  GUIDANCE_STEPS,
  defaultGuidanceState,
  dismissGuidance,
  isGuidanceComplete,
  readGuidanceState,
  reopenGuidance,
  toggleGuidanceStep,
  writeGuidanceState,
} from '../lib/guidance.mjs';

function browserStorage() {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

export default function GuidanceChecklist({address}) {
  const [state, setState] = useState(defaultGuidanceState);
  const [error, setError] = useState('');

  useEffect(() => {
    const result = readGuidanceState(browserStorage(), address);
    setState(result.state);
    setError(result.error || '');
  }, [address]);

  function persist(next) {
    setState(next);
    try {
      writeGuidanceState(browserStorage(), address, next);
      setError('');
    } catch (writeError) {
      setError(writeError.message);
    }
  }

  if (state.dismissed) {
    return <section className="guidance-reopen" data-testid="guidance-reopen" aria-label="Testnet guidance hidden">
      <p>Testnet guidance is hidden for this view.</p>
      <button type="button" className="button button-secondary button-small" onClick={() => persist(reopenGuidance(state))}>
        <PhosphorIcon name="info" size={14} />
        <span>Show guidance</span>
      </button>
    </section>;
  }

  const complete = isGuidanceComplete(state);
  return <section className="guidance-panel" data-testid="testnet-guidance" aria-labelledby="guidance-title">
    <div className="guidance-heading">
      <div>
        <p className="eyebrow">TESTNET GUIDANCE</p>
        <h2 id="guidance-title">Start with these four steps</h2>
        <p>Checklist marks are a local reminder. They do not connect Freighter, grant wallet permission, or submit a transaction.</p>
      </div>
      <button type="button" className="button button-quiet button-small" aria-label="Dismiss guidance" onClick={() => persist(dismissGuidance(state))}>
        <PhosphorIcon name="close" size={14} />
        <span>Dismiss</span>
      </button>
    </div>
    <ul className="guidance-list">
      {GUIDANCE_STEPS.map((step, index) => {
        const checked = state.completed.includes(step.id);
        return <li key={step.id} className={`guidance-step${checked ? ' is-checked' : ''}`}>
          <input
            id={`guidance-${step.id}`}
            type="checkbox"
            checked={checked}
            onChange={() => persist(toggleGuidanceStep(state, step.id))}
          />
          <label htmlFor={`guidance-${step.id}`}>
            <span className="guidance-step-index">{index + 1}</span>
            <span className="guidance-step-copy">
              <strong>{step.title}</strong>
              <span>{step.body}</span>
              {step.id === 'check-evidence' && <Link className="guidance-step-link" to="/how-it-works">How resolution works</Link>}
            </span>
          </label>
        </li>;
      })}
    </ul>
    <p className="guidance-progress" role="status">
      {complete ? 'All four steps are marked. This is still only a local reminder.' : `${state.completed.length} of ${GUIDANCE_STEPS.length} steps marked for this view.`}
    </p>
    {error && <p className="form-error" role="alert">{error}</p>}
  </section>;
}
