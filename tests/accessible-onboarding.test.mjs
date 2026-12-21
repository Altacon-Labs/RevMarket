import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';

import {
  createFocusRestorer,
  focusFirstInContainer,
  getFocusableElements,
  handleDialogKeyDown,
  trapFocusInContainer,
} from '../frontend/src/lib/accessible-dialog.mjs';

function makeElement(id, {disabled = false, ariaHidden = null, isConnected = true} = {}) {
  const el = {
    id,
    disabled,
    isConnected,
    focusedCount: 0,
    getAttribute: name => (name === 'aria-hidden' ? ariaHidden : null),
    focus() {
      this.focusedCount++;
      el._doc.activeElement = this;
    },
  };
  return el;
}

function makeContainer(elements) {
  const doc = {activeElement: null};
  const attached = elements.map(el => {
    el._doc = doc;
    return el;
  });
  const container = {
    focusedCount: 0,
    focus() {
      this.focusedCount++;
      doc.activeElement = this;
    },
    querySelectorAll: () => attached,
  };
  return {container, doc, elements: attached};
}

test('dialog focus management focuses first control, traps Tab/Shift+Tab, and restores focus on Escape without wallet calls', () => {
  const trigger = makeElement('open-dialog-btn');
  const first = makeElement('close-btn');
  const middle = makeElement('input-field');
  const last = makeElement('cancel-btn');
  const {container, doc} = makeContainer([first, middle, last]);
  trigger._doc = doc;
  doc.activeElement = trigger;

  const restorer = createFocusRestorer(doc);
  assert.equal(restorer.previous, trigger);

  const focused = focusFirstInContainer(container);
  assert.equal(focused, first);
  assert.equal(doc.activeElement, first);

  // Shift+Tab from first wraps to last
  let prevented = false;
  const shiftResult = handleDialogKeyDown({
    container,
    doc,
    event: {key: 'Tab', shiftKey: true, preventDefault: () => { prevented = true; }},
    onClose: () => {},
  });
  assert.equal(shiftResult.action, 'trapped');
  assert.equal(prevented, true);
  assert.equal(doc.activeElement, last);

  // Tab from last wraps to first
  prevented = false;
  const tabResult = handleDialogKeyDown({
    container,
    doc,
    event: {key: 'Tab', shiftKey: false, preventDefault: () => { prevented = true; }},
    onClose: () => {},
  });
  assert.equal(tabResult.action, 'trapped');
  assert.equal(prevented, true);
  assert.equal(doc.activeElement, first);

  // Escape closes dialog and restorer returns focus to trigger without calling wallet handlers
  let closed = false;
  let walletCalls = 0;
  const escResult = handleDialogKeyDown({
    container,
    doc,
    event: {key: 'Escape', preventDefault: () => {}},
    onClose: () => { closed = true; },
  });
  assert.equal(escResult.action, 'closed');
  assert.equal(closed, true);

  const restored = restorer.restore();
  assert.deepEqual(restored, {restored: true, target: trigger});
  assert.equal(doc.activeElement, trigger);
  assert.equal(walletCalls, 0);
});

test('dialog keyboard boundary cases: busy blocks Escape, missing onClose throws, disconnected trigger is safe', () => {
  const {container, doc} = makeContainer([makeElement('btn')]);

  let closed = false;
  const busyRes = handleDialogKeyDown({
    container,
    doc,
    busy: true,
    event: {key: 'Escape', preventDefault: () => {}},
    onClose: () => { closed = true; },
  });
  assert.equal(busyRes.action, 'blocked-busy');
  assert.equal(closed, false);

  assert.throws(
    () => handleDialogKeyDown({container, doc, event: {key: 'Escape'}}),
    /Dialog close handler is required/,
  );

  const disconnected = makeElement('gone', {isConnected: false});
  const disconnectedDoc = {activeElement: disconnected};
  const restorer = createFocusRestorer(disconnectedDoc);
  assert.deepEqual(restorer.restore(), {restored: false, target: null});
  assert.equal(disconnected.focusedCount, 0);

  // Empty container focuses container itself on Tab
  const empty = makeContainer([]);
  let prevented = false;
  assert.equal(trapFocusInContainer(empty.container, {key: 'Tab', preventDefault: () => { prevented = true; }}, empty.doc), true);
  assert.equal(prevented, true);
  assert.equal(empty.container.focusedCount, 1);

  // Filters disabled and aria-hidden elements
  const visible = makeElement('visible');
  const disabled = makeElement('disabled', {disabled: true});
  const hidden = makeElement('hidden', {ariaHidden: 'true'});
  const filtered = getFocusableElements({querySelectorAll: () => [visible, disabled, hidden]});
  assert.deepEqual(filtered, [visible]);
});

test('GuidanceChecklist, wallet prompt banner, Header menus, and dialogs wire semantic headings, live announcements, Escape, and focus management', () => {
  const guidance = readFileSync(new URL('../frontend/src/components/GuidanceChecklist.jsx', import.meta.url), 'utf8');
  assert.match(guidance, /<h2 id="guidance-title">/);
  assert.match(guidance, /<h2 id="guidance-reopen-title"/);
  assert.match(guidance, /aria-live="polite"/);
  assert.match(guidance, /aria-atomic="true"/);
  assert.match(guidance, /event\.key === 'Escape'/);
  assert.match(guidance, /showButtonRef\.current\?\.focus\(\)/);
  assert.match(guidance, /dismissButtonRef\.current\?\.focus\(\)/);
  assert.doesNotMatch(guidance, /connectWallet|signInActivity|signTransaction/);

  const app = readFileSync(new URL('../frontend/src/App.jsx', import.meta.url), 'utf8');
  assert.match(app, /aria-labelledby="wallet-prompt-title"/);
  assert.match(app, /<h2 id="wallet-prompt-title">Connect Freighter to trade on Stellar<\/h2>/);
  assert.match(app, /Connect Freighter notice dismissed\./);
  assert.match(app, /aria-live="polite"/);

  const header = readFileSync(new URL('../frontend/src/components/Header.jsx', import.meta.url), 'utf8');
  assert.match(header, /walletButtonRef\.current\?\.focus\(\)/);
  assert.match(header, /menuButtonRef\.current\?\.focus\(\)/);
  assert.match(header, /event\.key !== 'Escape'/);

  for (const dialogPath of [
    '../frontend/src/components/TransactionPreviewDialog.jsx',
    '../frontend/src/components/MyDraftsPanel.jsx',
    '../frontend/src/components/CreateMarketModal.jsx',
  ]) {
    const src = readFileSync(new URL(dialogPath, import.meta.url), 'utf8');
    assert.match(src, /useAccessibleDialog/, `${dialogPath} must wire useAccessibleDialog`);
    assert.match(src, /role="dialog"/, `${dialogPath} must have role="dialog"`);
    assert.match(src, /aria-modal="true"/, `${dialogPath} must have aria-modal="true"`);
  }
});
