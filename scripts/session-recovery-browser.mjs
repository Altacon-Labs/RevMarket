import assert from 'node:assert/strict';

// Real local API/cookies and rendered forms; only failures and wallet signatures
// are fixture-controlled. No external wallet, RPC, or funds are involved.
export async function sessionRecoveryScenarios({page, context, api}) {
  console.log('Checking rendered draft session recovery.');
  const writes = [];
  const signatures = [];
  const observe = request => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith('/api/drafts') && request.method() !== 'GET') writes.push({path, body: request.postDataJSON()});
    if (path === '/api/auth/challenge') signatures.push(path);
  };
  page.on('request', observe);
  await page.getByRole('button', {name: 'Open dashboard menu'}).click();
  await page.getByRole('button', {name: 'Create market', exact: true}).click();
  const dialog = page.getByRole('dialog', {name: 'Create a market'});
  const question = dialog.locator('input[name="question"]');
  await question.fill('Session recovery fixture: keep this question');
  await dialog.locator('textarea[name="yesRule"]').fill('Keep this unsent rule');
  const image = {name: 'fixture.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64')};
  await dialog.locator('input[name="imageFile"]').setInputFiles(image);
  const save = dialog.getByRole('button', {name: 'Save draft', exact: true});
  await save.click();
  await dialog.getByRole('button', {name: 'Save revision', exact: true}).waitFor();
  const draftId = writes[0].path === '/api/drafts'
    ? await page.evaluate(() => localStorage.getItem('revmarket.creator-draft-id'))
    : null;
  assert.ok(draftId);
  const original = await api(page, `/api/drafts/${draftId}`);
  const revisionId = original.body.revisions[0].id;
  await question.fill('Unsent edit survives expiry');

  // Expire the actual cookie. The failed PUT must preserve the ID and fields.
  await context.clearCookies();
  const before = writes.length;
  await dialog.getByRole('button', {name: 'Save revision', exact: true}).click();
  const recovery = dialog.getByRole('status').filter({has: page.getByRole('button', {name: 'Sign in again', exact: true})});
  await recovery.waitFor();
  assert.equal(await dialog.getByRole('button', {name: 'Improve with AI', exact: true}).isDisabled(), true);
  assert.equal(writes.length, before + 1);
  assert.equal(writes.at(-1).path, `/api/drafts/${draftId}`);
  assert.equal(await question.inputValue(), 'Unsent edit survives expiry');
  assert.equal(await dialog.locator('textarea[name="yesRule"]').inputValue(), 'Keep this unsent rule');
  assert.equal(await dialog.locator('input[name="imageFile"]').evaluate(input => input.files[0].name), 'fixture.png');

  // Rejected recovery is visible and cannot replay a write.
  await page.route('**/api/auth/verify', route => route.fulfill({status: 401, json: {error: 'Fixture signature rejected'}}));
  await recovery.getByRole('button', {name: 'Sign in again', exact: true}).click();
  await dialog.getByText(/Sign-in was not completed/).waitFor();
  assert.equal(writes.length, before + 1);
  assert.equal(await question.inputValue(), 'Unsent edit survives expiry');
  await page.unroute('**/api/auth/verify');

  // Repeated confirmation clicks produce one authentication operation, no save.
  const signCount = signatures.length;
  await dialog.getByRole('button', {name: 'Sign in again', exact: true}).evaluate(button => {button.click(); button.click();});
  await dialog.getByText(/Backend session restored/).waitFor();
  assert.equal(signatures.length, signCount + 1);
  assert.equal(writes.length, before + 1);
  assert.equal(await question.inputValue(), 'Unsent edit survives expiry');

  // An explicit repeated save uses the original optimistic revision once.
  await dialog.getByRole('button', {name: 'Save revision', exact: true}).evaluate(button => {button.click(); button.click();});
  await dialog.getByText(/Editing proposal.*revision #2/).waitFor();
  assert.equal(writes.length, before + 2);
  assert.equal(writes.at(-1).path, `/api/drafts/${draftId}`);
  assert.equal(writes.at(-1).body.expectedRevisionId, revisionId);
  assert.equal(writes.filter(write => write.path === '/api/drafts').length, 1);

  // A stale revision remains an explicit conflict, with no create or retry.
  await page.route(`**/api/drafts/${draftId}`, route => route.request().method() === 'PUT'
    ? route.fulfill({status: 409, json: {error: 'Revision conflict', code: 'revision_conflict', currentRevisionId: revisionId + 1, currentRevisionNumber: 2}})
    : route.fallback());
  await question.fill('Keep this conflict edit');
  const beforeConflict = writes.length;
  await dialog.getByRole('button', {name: 'Save revision', exact: true}).click();
  await dialog.getByRole('button', {name: 'Reload server revision', exact: true}).waitFor();
  assert.equal(await question.inputValue(), 'Keep this conflict edit');
  assert.equal(writes.length, beforeConflict + 1);
  await page.unroute(`**/api/drafts/${draftId}`);

  // Expiry during a follow-up read must not lose a confirmed revision or submit.
  const now = Math.floor(Date.now() / 1000);
  const utc = seconds => new Date(seconds * 1000).toISOString().slice(0, 16);
  await dialog.locator('input[name="closes"]').fill(utc(now + 3600));
  await dialog.locator('input[name="resolutionDeadline"]').fill(utc(now + 7200));
  await page.route('**/api/drafts', route => route.request().method() === 'GET'
    ? route.fulfill({status: 401, json: {error: 'Session expired after save'}})
    : route.fallback());
  const submitCount = writes.filter(write => write.path.endsWith('/submit')).length;
  await dialog.getByRole('button', {name: 'Submit for review', exact: true}).click();
  await dialog.getByRole('button', {name: 'Sign in again', exact: true}).waitFor();
  await dialog.getByText(/Editing proposal.*revision #3/).waitFor();
  assert.equal(writes.filter(write => write.path.endsWith('/submit')).length, submitCount);
  await page.unroute('**/api/drafts');

  // A timer can expire while a successful write response is still in flight.
  // Keep the acknowledged revision, but do not continue into another action.
  await dialog.getByRole('button', {name: 'Sign in again', exact: true}).click();
  await dialog.getByText(/Backend session restored/).waitFor();
  await page.route(`**/api/drafts/${draftId}`, async route => {
    if (route.request().method() !== 'PUT') return route.fallback();
    const response = await route.fetch();
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('revmarket:activity-session-invalidated', {detail: {reason: 'expired'}})));
    await route.fulfill({response});
  });
  const pendingCount = writes.length;
  await dialog.getByRole('button', {name: 'Save revision', exact: true}).click();
  await dialog.getByText(/Editing proposal.*revision #4/).waitFor();
  await dialog.getByRole('button', {name: 'Sign in again', exact: true}).waitFor();
  assert.equal(writes.length, pendingCount + 1);
  assert.equal(writes.filter(write => write.path === '/api/drafts').length, 1);
  await page.unroute(`**/api/drafts/${draftId}`);

  if (process.env.SESSION_RECOVERY_SCREENSHOT) {
    await dialog.evaluate(element => {element.scrollTop = 0;});
    await dialog.screenshot({path: process.env.SESSION_RECOVERY_SCREENSHOT});
  }
  await dialog.getByRole('button', {name: 'Close dialog'}).click();
  await page.getByRole('button', {name: 'Activity', exact: true}).click();
  await page.getByRole('button', {name: 'Sign out of activity', exact: true}).waitFor();
  // Timer invalidation is separate from wallet disconnection.
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('revmarket:activity-session-invalidated', {detail: {reason: 'expired'}})));
  await page.getByText('Backend session expired', {exact: true}).waitFor();
  const afterDrafts = writes.length;
  await page.getByRole('button', {name: 'Sign in again', exact: true}).click();
  await page.getByRole('button', {name: 'Sign out of activity', exact: true}).waitFor();
  assert.equal(writes.length, afterDrafts);
  assert.equal(await page.getByRole('button', {name: 'Connect Freighter', exact: true}).count(), 0);
  page.off('request', observe);
  console.log('Session recovery browser checks passed: preserved inputs/file/revision, rejected sign-in, repeated clicks, explicit retry, expiry after save, profile recovery.');
}
