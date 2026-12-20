import {useState} from 'react';
import {MODERATION_REASON_MIN_LENGTH, MODERATION_REASON_MAX_LENGTH} from '../../../shared/lifecycle-moderation.mjs';
import {setListingModeration} from '../lib/backend.mjs';

export default function ListingModerationControls({marketId, contractId, hidden, onChanged}) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event) {
    event.preventDefault();
    if (busy || reason.trim().length < MODERATION_REASON_MIN_LENGTH) return;
    setBusy(true); setError('');
    try {
      await setListingModeration({contractId, marketId, status: hidden ? 'restored' : 'hidden', reason: reason.trim()});
      setReason(''); onChanged();
    } catch (err) {setError(err.message || 'Could not save the listing decision.');}
    finally {setBusy(false);}
  }
  return <form className="workspace-panel" onSubmit={submit}>
    <h2>Discovery moderation</h2>
    <p>Changes discovery only. Market rules and claims remain available.</p>
    <label>Public reason
      <textarea value={reason} onChange={event => setReason(event.target.value)} minLength={MODERATION_REASON_MIN_LENGTH} maxLength={MODERATION_REASON_MAX_LENGTH} required disabled={busy} />
    </label>
    <button type="submit" className="button button-secondary" disabled={busy || reason.trim().length < MODERATION_REASON_MIN_LENGTH}>
      {busy ? 'Saving…' : hidden ? 'Restore to discovery' : 'Hide from discovery'}
    </button>
    {error && <p role="alert" className="form-error">{error}</p>}
  </form>;
}
