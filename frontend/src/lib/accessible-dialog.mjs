const FOCUSABLE_SELECTOR = [
  'button:not([disabled])',
  '[href]',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'summary',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

export function getFocusableElements(container) {
  if (!container || typeof container.querySelectorAll !== 'function') return [];
  return Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR)).filter(element => {
    if (!element || typeof element.focus !== 'function') return false;
    if (element.disabled) return false;
    if (typeof element.getAttribute === 'function' && element.getAttribute('aria-hidden') === 'true') {
      return false;
    }
    return true;
  });
}

export function focusFirstInContainer(container) {
  if (!container) return null;
  const focusables = getFocusableElements(container);
  const target = focusables[0] || container;
  if (typeof target?.focus === 'function') {
    target.focus();
    return target;
  }
  return null;
}

export function createFocusRestorer(doc = typeof document !== 'undefined' ? document : null) {
  const previous = doc?.activeElement || null;
  return {
    previous,
    restore() {
      if (previous && typeof previous.focus === 'function' && previous.isConnected !== false) {
        previous.focus();
        return {restored: true, target: previous};
      }
      return {restored: false, target: null};
    },
  };
}

export function trapFocusInContainer(container, event, doc = typeof document !== 'undefined' ? document : null) {
  if (!container || !event || event.key !== 'Tab') return false;
  const focusables = getFocusableElements(container);
  if (focusables.length === 0) {
    event.preventDefault?.();
    if (typeof container.focus === 'function') container.focus();
    return true;
  }
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  const active = doc?.activeElement || null;

  if (event.shiftKey) {
    if (active === first || !focusables.includes(active)) {
      event.preventDefault?.();
      last.focus();
      return true;
    }
    return false;
  }

  if (active === last || !focusables.includes(active)) {
    event.preventDefault?.();
    first.focus();
    return true;
  }
  return false;
}

export function handleDialogKeyDown({container, event, busy = false, onClose, doc} = {}) {
  if (!event) return {action: 'ignored'};
  if (event.key === 'Escape') {
    event.preventDefault?.();
    if (busy) return {action: 'blocked-busy'};
    if (typeof onClose !== 'function') {
      throw new Error('Dialog close handler is required.');
    }
    onClose();
    return {action: 'closed'};
  }
  if (event.key === 'Tab') {
    const trapped = trapFocusInContainer(container, event, doc);
    return {action: trapped ? 'trapped' : 'passthrough'};
  }
  return {action: 'ignored'};
}
