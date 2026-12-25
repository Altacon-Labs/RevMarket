import {Link} from 'react-router-dom';
import PhosphorIcon from '../icons/PhosphorIcon.jsx';

export default function NetworkGuidanceBanner({
  guidance,
  checkingNetwork = false,
  onCheckNetwork,
  variant = 'full',
  showSteps = true,
  className = '',
}) {
  if (!guidance || !guidance.isMismatch) return null;

  const isCompact = variant === 'compact';

  return (
    <section
      className={`network-guidance-banner${isCompact ? ' is-compact' : ''}${className ? ` ${className}` : ''}`}
      role="region"
      aria-label="Stellar Testnet network requirement"
      data-testid="network-guidance-banner"
    >
      <div className="network-guidance-head">
        <div className="network-guidance-title">
          <span className="network-guidance-icon" aria-hidden="true">
            <PhosphorIcon name="info" size={18} />
          </span>
          <div>
            <p className="eyebrow">READ-ONLY MODE · WRITES BLOCKED</p>
            <strong>{guidance.headline}</strong>
          </div>
        </div>
        <div className="network-guidance-actions">
          {onCheckNetwork && (
            <button
              type="button"
              className="button button-secondary button-small"
              disabled={checkingNetwork}
              onClick={onCheckNetwork}
            >
              <PhosphorIcon name="refresh" size={14} />
              <span>{checkingNetwork ? 'Checking Freighter…' : 'Check Freighter network'}</span>
            </button>
          )}
          <Link className="button button-quiet button-small" to="/how-to-use">
            Testnet guide
          </Link>
        </div>
      </div>

      <dl className="network-guidance-facts">
        <div>
          <dt>Observed network</dt>
          <dd data-testid="observed-network-label">{guidance.observedLabel}</dd>
        </div>
        <div>
          <dt>Requested / required</dt>
          <dd data-testid="requested-network-label">{guidance.requestedLabel}</dd>
        </div>
        <div>
          <dt>Write access</dt>
          <dd>Blocked (safe read-only browsing active)</dd>
        </div>
      </dl>

      <p className="network-guidance-summary" role="status">{guidance.summary}</p>

      {showSteps && !isCompact && guidance.steps?.length > 0 && (
        <ol className="network-guidance-steps">
          {guidance.steps.map(step => <li key={step}>{step}</li>)}
        </ol>
      )}
    </section>
  );
}
