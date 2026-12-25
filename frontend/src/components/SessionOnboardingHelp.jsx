import {getSessionHelpForFeature} from '../lib/signin-onboarding.mjs';

export default function SessionOnboardingHelp({feature, summaryLabel = 'How sign-in, wallet connection & signatures differ'}) {
  const help = getSessionHelpForFeature(feature);

  return (
    <details className="form-note session-onboarding-help" data-onboarding-feature={help.feature}>
      <summary style={{cursor: 'pointer', color: '#83c8ff'}}>
        {summaryLabel}
      </summary>
      <div style={{display: 'grid', gap: '8px', marginTop: '8px', fontSize: '12px', lineHeight: '18px'}}>
        <div>
          <strong>Why {help.title.toLowerCase()} needs a session:</strong>{' '}
          <span>{help.whyNeeded}</span>
        </div>
        <div>
          <strong>What it stores:</strong>{' '}
          <span>{help.whatItStores}</span>
        </div>
        <div>
          <strong>If declined or expired:</strong>{' '}
          <span>{help.withoutSession}</span>
        </div>
        <dl style={{display: 'grid', gap: '4px', margin: 0}}>
          {help.distinctions.map(item => (
            <div key={item.id}>
              <dt style={{display: 'inline', color: '#f2f4f6', fontWeight: 600}}>{item.title}: </dt>
              <dd style={{display: 'inline', margin: 0}}>{item.summary}</dd>
            </div>
          ))}
        </dl>
      </div>
    </details>
  );
}
