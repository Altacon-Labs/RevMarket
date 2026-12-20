import {useEffect, useRef, useState} from 'react';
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
  const [announcement, setAnnouncement] = useState('');
  const pendingFocusRef = useRef(null);
  const showButtonRef = useRef(null);
  const dismissButtonRef = useRef(null);

  useEffect(() => {
    const result = readGuidanceState(browserStorage(), address);
    setState(result.state);
    setError(result.error || '');
  }, [address]);

  useEffect(() => {
    if (pendingFocusRef.current === 'show' && state.dismissed) {
      showButtonRef.current?.focus();
      pendingFocusRef.current = null;
    } else if (pendingFocusRef.current === 'dismiss' && !state.dismissed) {
      dismissButtonRef.current?.focus();
      pendingFocusRef.current = null;
    }
  }, [state.dismissed]);

  function persist(next, {focusTarget = null, message = ''} = {}) {
    if (focusTarget) pendingFocusRef.current = focusTarget;
    setState(next);
    if (message) setAnnouncement(message);
    try {
      writeGuidanceState(browserStorage(), address, next);
      setError('');
    } catch (writeError) {
      setError(writeError.message);
    }
  }

  function handleDismiss() {
    persist(dismissGuidance(state), {
      focusTarget: 'show',
      message: 'Testnet guidance dismissed. Select Show guidance to reopen.',
    });
  }

  function handleReopen() {
    persist(reopenGuidance(state), {
      focusTarget: 'dismiss',
      message: 'Testnet guidance shown.',
    });
  }

  function handlePanelKeyDown(event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      handleDismiss();
    }
  }

  if (state.dismissed) {
    return <section className="guidance-reopen" data-testid="guidance-reopen" aria-labelledby="guidance-reopen-title">
      <div>
        <h2 id="guidance-reopen-title" style={{margin: 0, fontSize: '14px'}}>Testnet guidance is hidden</h2>
        <p style={{margin: '2px 0 0'}}>Reopen the four-step local checklist without connecting a wallet.</p>
      </div>
      <button ref={showButtonRef} type="button" className="button button-secondary button-small" onClick={handleReopen}>
        <PhosphorIcon name="info" size={14} />
        <span>Show guidance</span>
      </button>
      {announcement && <p className="guidance-progress" role="status" aria-live="polite" aria-atomic="true" style={{margin: 0}}>{announcement}</p>}
    </section>;
  }

  const complete = isGuidanceComplete(state);
  return <section className="guidance-panel" data-testid="testnet-guidance" aria-labelledby="guidance-title" onKeyDown={handlePanelKeyDown}>
    <div className="guidance-heading">
      <div>
        <p className="eyebrow">TESTNET GUIDANCE</p>
        <h2 id="guidance-title">Start with these four steps</h2>
        <p>Checklist marks are a local reminder. They do not connect Freighter, grant wallet permission, or submit a transaction.</p>
      </div>
      <button ref={dismissButtonRef} type="button" className="button button-quiet button-small" aria-label="Dismiss guidance" onClick={handleDismiss}>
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
            onChange={() => {
              const next = toggleGuidanceStep(state, step.id);
              const marked = next.completed.includes(step.id);
              persist(next, {
                message: `${step.title} ${marked ? 'marked' : 'unmarked'}. ${next.completed.length} of ${GUIDANCE_STEPS.length} steps marked.`,
              });
            }}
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
    <p className="guidance-progress" role="status" aria-live="polite" aria-atomic="true">
      {announcement || (complete ? 'All four steps are marked. This is still only a local reminder.' : `${state.completed.length} of ${GUIDANCE_STEPS.length} steps marked for this view.`)}
    </p>
    {error && <p className="form-error" role="alert">{error}</p>}
  </section>;
}
