import {useEffect} from 'react';
import {
  createFocusRestorer,
  focusFirstInContainer,
  handleDialogKeyDown,
} from './accessible-dialog.mjs';

export function useAccessibleDialog({isOpen = true, busy = false, onClose, containerRef} = {}) {
  useEffect(() => {
    if (!isOpen || typeof document === 'undefined') return undefined;
    const container = containerRef?.current;
    if (!container) return undefined;

    const restorer = createFocusRestorer(document);
    focusFirstInContainer(container);

    function onKeyDown(event) {
      handleDialogKeyDown({container, event, busy, onClose, doc: document});
    }

    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      restorer.restore();
    };
  }, [isOpen, busy, onClose, containerRef]);
}
