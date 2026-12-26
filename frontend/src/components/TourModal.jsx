import {useEffect, useRef, useState} from 'react';
import PhosphorIcon from '../icons/PhosphorIcon.jsx';
import {getTourStep, markTourSeen, TOUR_STEP_COUNT} from '../lib/tour-data.mjs';

/**
 * TourModal — read-only walkthrough of market lifecycle, pooled payouts,
 * settlement, and evidence verification.
 *
 * Props:
 *   open         {boolean}   — whether the dialog is visible
 *   onClose      {function}  — called when the user skips or finishes the tour
 *
 * No transaction button, wallet call, or on-chain action appears here.
 * All examples are labelled illustrative fixtures.
 */
export default function TourModal({open, onClose}) {
  const [step, setStep] = useState(0);
  const dialogRef = useRef(null);
  const closeButtonRef = useRef(null);

  // Reset to first step each time the modal opens.
  useEffect(() => {
    if (open) setStep(0);
  }, [open]);

  // Keyboard navigation and focus trap.
  useEffect(() => {
    if (!open) return;
    const dialog = dialogRef.current;
    if (!dialog) return;

    // Delay focus to let the DOM settle after open transition.
    const timer = setTimeout(() => closeButtonRef.current?.focus(), 50);

    function handleKeyDown(event) {
      if (event.key === 'Escape') {
        handleClose();
        return;
      }
      if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
        event.preventDefault();
        setStep(prev => Math.min(prev + 1, TOUR_STEP_COUNT - 1));
        return;
      }
      if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
        event.preventDefault();
        setStep(prev => Math.max(prev - 1, 0));
        return;
      }
      // Tab focus trap: keep focus within the modal.
      if (event.key === 'Tab') {
        const focusable = dialog.querySelectorAll(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        );
        if (!focusable.length) {event.preventDefault(); return;}
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    }

    dialog.addEventListener('keydown', handleKeyDown);
    return () => {
      clearTimeout(timer);
      dialog.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  function handleClose() {
    markTourSeen();
    onClose?.();
  }

  if (!open) return null;

  const currentStep = getTourStep(step);
  if (!currentStep) return null;

  const isFirst = step === 0;
  const isLast = step === TOUR_STEP_COUNT - 1;

  return (
    <div className="tour-overlay" role="dialog" aria-modal="true" aria-labelledby="tour-title" ref={dialogRef}>
      <div className="tour-backdrop" onClick={handleClose} aria-hidden="true" />
      <div className="tour-dialog">

        {/* Header */}
        <div className="tour-header">
          <div className="tour-header-left">
            <p className="eyebrow">{currentStep.topic}</p>
            <span className="tour-step-label" aria-label={`Step ${step + 1} of ${TOUR_STEP_COUNT}`}>
              Step {step + 1} / {TOUR_STEP_COUNT}
            </span>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            className="tour-close icon-button"
            aria-label="Close tour"
            onClick={handleClose}
          >
            <PhosphorIcon name="close" size={16} />
          </button>
        </div>

        {/* Progress bar */}
        <div className="tour-progress" role="progressbar" aria-valuenow={step + 1} aria-valuemin={1} aria-valuemax={TOUR_STEP_COUNT} aria-label="Tour progress">
          {Array.from({length: TOUR_STEP_COUNT}, (_, i) => (
            <button
              key={i}
              type="button"
              className={`tour-progress-dot${i === step ? ' is-active' : i < step ? ' is-done' : ''}`}
              aria-label={`Go to step ${i + 1}`}
              aria-current={i === step ? 'step' : undefined}
              onClick={() => setStep(i)}
            />
          ))}
        </div>

        {/* Body */}
        <div className="tour-body">
          <h2 id="tour-title" className="tour-title">{currentStep.title}</h2>
          <p className="tour-text">{currentStep.body}</p>

          {/* Example block — labelled fixture, read-only */}
          <div className="tour-example" aria-label={currentStep.example.label}>
            <p className="tour-example-label">{currentStep.example.label}</p>
            <dl className="tour-example-dl">
              {currentStep.example.rows.map(({key, value}) => (
                <div key={key} className="tour-example-row">
                  <dt>{key}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
          </div>
        </div>

        {/* Footer nav */}
        <div className="tour-footer">
          <button
            type="button"
            className="button button-quiet"
            onClick={handleClose}
            aria-label="Skip tour"
          >
            {isLast ? 'Finish' : 'Skip tour'}
          </button>
          <div className="tour-nav-buttons">
            <button
              type="button"
              className="button button-secondary"
              disabled={isFirst}
              aria-label="Previous step"
              onClick={() => setStep(prev => Math.max(prev - 1, 0))}
            >
              <PhosphorIcon name="arrowLeft" size={14} />
              Back
            </button>
            {isLast ? (
              <button
                type="button"
                className="button button-primary"
                onClick={handleClose}
                aria-label="Finish tour"
              >
                Done
              </button>
            ) : (
              <button
                type="button"
                className="button button-primary"
                aria-label="Next step"
                onClick={() => setStep(prev => Math.min(prev + 1, TOUR_STEP_COUNT - 1))}
              >
                Next
                <PhosphorIcon name="arrowRight" size={14} />
              </button>
            )}
          </div>
        </div>

      </div>
    </div>
  );
}
