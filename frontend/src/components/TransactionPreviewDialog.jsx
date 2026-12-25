import {useRef} from 'react';
import PhosphorIcon from '../icons/PhosphorIcon.jsx';
import {useAccessibleDialog} from '../lib/useAccessibleDialog.mjs';

function DetailRow({label, children, testId}) {
  return (
    <div style={{display: 'grid', gap: '4px', padding: '10px 12px', border: '1px solid var(--line-soft)', borderRadius: '10px', background: 'rgba(255, 255, 255, .03)'}}>
      <dt style={{color: 'var(--muted)', fontSize: '11px', fontWeight: 700, letterSpacing: '.04em', textTransform: 'uppercase'}}>{label}</dt>
      <dd data-testid={testId} style={{minWidth: 0, margin: 0, overflowWrap: 'anywhere', fontSize: '13px'}}>{children}</dd>
    </div>
  );
}

export default function TransactionPreviewDialog({preview, busy = false, onClose, onConfirm}) {
  const dialogRef = useRef(null);
  useAccessibleDialog({isOpen: true, busy, onClose, containerRef: dialogRef});
  const {intent, status, prepared, error, invalidReason} = preview;
  const ready = status === 'ready' && Boolean(prepared) && Boolean(intent.fee);
  const invalid = status === 'invalid';
  const canConfirm = ready && !busy;

  return (
    <div
      className="dialog-backdrop"
      data-testid="transaction-preview-backdrop"
      onMouseDown={event => {
        if (!busy && event.target === event.currentTarget) onClose();
      }}
    >
      <section
        ref={dialogRef}
        tabIndex={-1}
        className="dialog-panel"
        style={{width: 'min(100%, 640px)'}}
        role="dialog"
        aria-modal="true"
        aria-labelledby="transaction-preview-title"
        data-testid="transaction-preview"
        data-preview-status={status}
      >
        <div className="dialog-heading">
          <div>
            <p className="eyebrow">TRANSACTION INTENT PREVIEW · NO SIGNATURE YET</p>
            <h2 id="transaction-preview-title">Review before you sign</h2>
          </div>
          <button
            type="button"
            className="icon-button"
            aria-label="Close transaction preview"
            disabled={busy}
            onClick={onClose}
          >
            <PhosphorIcon name="close" />
          </button>
        </div>

        {status === 'preparing' && (
          <p className="form-note" role="status" style={{padding: '16px 0'}}>
            Preparing the transaction preview and estimating the network fee. No signature has been requested.
          </p>
        )}

        {(status === 'error' || error) && (
          <p className="form-error" role="alert" style={{marginBottom: '12px', lineHeight: '20px'}}>
            {error || 'The transaction preview could not be prepared. No signature was requested.'}
          </p>
        )}

        {invalid && (
          <p className="form-error" role="alert" data-testid="transaction-preview-invalid" style={{marginBottom: '12px', lineHeight: '20px'}}>
            {invalidReason?.message || error || 'This preview is no longer valid. Close it and confirm a new transaction.'}
          </p>
        )}

        {intent && status !== 'preparing' && (
          <>
            <dl style={{display: 'grid', gap: '10px', margin: 0}}>
              <DetailRow label="Contract action" testId="preview-contract-action">
                {intent.actionLabel} <code>{intent.method}</code>
              </DetailRow>
              <DetailRow label="Market" testId="preview-market">
                #{intent.market.id} · {intent.market.question || 'Untitled market'}
                {intent.sideLabel ? ` · ${intent.sideLabel}` : ''}
              </DetailRow>
              <DetailRow label="Account" testId="preview-account">
                <code style={{wordBreak: 'break-all'}}>{intent.source}</code>
              </DetailRow>
              <DetailRow label="Network" testId="preview-network">
                {intent.network.label} <span>(<code>{intent.network.passphrase}</code>)</span>
                <div className="form-note">Contract: <code style={{wordBreak: 'break-all'}}>{intent.network.contractId}</code></div>
              </DetailRow>
              {intent.amountDisplay && (
                <DetailRow label="Amount" testId="preview-amount">
                  {intent.amountDisplay}
                  <div className="form-note">Base units: <code>{intent.amountUnits.toString()}</code></div>
                </DetailRow>
              )}
              {intent.payoutDestination && (
                <DetailRow label={intent.payoutDestinationLabel || 'Payout destination'} testId="preview-payout-destination">
                  <code style={{wordBreak: 'break-all'}}>{intent.payoutDestination}</code>
                  {intent.payoutDisplay && (
                    <div className="form-note">
                      {intent.claimKind === 'refund' ? 'Refund amount' : 'Estimated payout'}:{' '}
                      <strong>{intent.payoutDisplay}</strong>
                      {intent.payoutUnits !== null && intent.payoutUnits !== undefined && (
                        <> (<code>{intent.payoutUnits.toString()} base units</code>{intent.claimKind === 'refund' ? '' : ', rounded down'})</>
                      )}
                    </div>
                  )}
                  {intent.action === 'stake' && intent.estimatedPayoutDisplay && (
                    <>
                      <div className="form-note">
                        Estimated payout if {intent.sideLabel} wins:{' '}
                        <strong>{intent.estimatedPayoutDisplay}</strong>
                        {intent.estimatedPayoutUnits !== null && intent.estimatedPayoutUnits !== undefined && (
                          <> (<code>{intent.estimatedPayoutUnits.toString()} base units</code>)</>
                        )}
                      </div>
                      <div className="form-note">
                        Uses integer floor division in contract base units; later stakes before close can change the pool and final payout.
                      </div>
                    </>
                  )}
                </DetailRow>
              )}
              <DetailRow label="Estimated fee" testId="preview-fee">
                {intent.fee ? (
                  <>
                    <strong>{intent.fee.label}</strong>
                    <div className="form-note">Estimated from transaction simulation. Maximum allowed: 1.0000000 XLM. The fee payer is the connected account.</div>
                  </>
                ) : (
                  'Fee estimate is still being prepared.'
                )}
              </DetailRow>
              <DetailRow label="Exact invocation parameters" testId="preview-invocation">
                <code style={{wordBreak: 'break-all'}}>{intent.invocation}</code>
              </DetailRow>
            </dl>

            <section aria-label="Transaction consequences" style={{marginTop: '16px'}}>
              <p className="eyebrow" style={{marginBottom: '6px'}}>CONSEQUENCES</p>
              <ul style={{display: 'grid', gap: '6px', margin: '8px 0 0', paddingLeft: '18px', color: 'var(--muted)', fontSize: '12px', lineHeight: 1.5}}>
                {intent.consequences.map((line, index) => <li key={index}>{line}</li>)}
              </ul>
            </section>

            {ready && (
              <p className="form-note" role="status" style={{marginTop: '12px'}}>
                Confirm to open Freighter and sign this exact transaction. If the account, amount, market, or network changes before confirmation, this preview becomes invalid and you must review a fresh preview.
              </p>
            )}
          </>
        )}

        <div className="dialog-actions" style={{marginTop: '20px'}}>
          <button type="button" className="button button-secondary" disabled={busy} onClick={onClose}>
            {invalid ? 'Close and start again' : 'Cancel'}
          </button>
          <button
            type="button"
            className="button button-primary"
            disabled={!canConfirm}
            onClick={onConfirm}
          >
            {busy && ready ? 'Waiting for confirmation…' : 'Confirm and sign in Freighter'}
          </button>
        </div>
      </section>
    </div>
  );
}
