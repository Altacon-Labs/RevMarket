import test from 'node:test';
import assert from 'node:assert/strict';
import {api, BackendSessionExpiredError, ensureActivitySession} from '../frontend/src/lib/backend.mjs';
import {loadActivityProfileState} from '../frontend/src/lib/activity-profile.mjs';

const walletA = 'G'.padEnd(56, 'A');
const walletB = 'G'.padEnd(56, 'B');

function captureSessionEvents(t) {
  const previous = globalThis.window;
  const events = [];
  globalThis.window = {dispatchEvent: event => events.push(event)};
  t.after(() => {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  });
  return events;
}

for (const path of ['/drafts/12', '/me', '/activity']) {
  test(`expired ${path} requests are distinct session errors and never replayed`, async t => {
    const events = captureSessionEvents(t);
    let requests = 0;
    await assert.rejects(api(path, {method: path === '/me' ? 'DELETE' : 'PUT', body: {question: 'unsent'}, fetcher: async () => {
      requests++;
      return new Response(JSON.stringify({error: 'Sign in to activity tracking'}), {status: 401});
    }}), error => error instanceof BackendSessionExpiredError && error.status === 401 && error.code === 'BACKEND_SESSION_EXPIRED');
    assert.equal(requests, 1);
    assert.equal(events.length, 1);
    assert.equal(events[0].detail.reason, 'expired');
  });
}

test('authorization and sign-in failures do not invalidate a session or retry', async t => {
  const events = captureSessionEvents(t);
  for (const [path, status] of [['/drafts/12', 403], ['/auth/verify', 401]]) {
    await assert.rejects(api(path, {fetcher: async () => new Response('{"error":"Rejected"}', {status})}), error => error.status === status && !(error instanceof BackendSessionExpiredError));
  }
  assert.equal(events.length, 0);
});

test('an expired response without JSON still offers session recovery', async () => {
  await assert.rejects(api('/drafts', {fetcher: async () => new Response('Unauthorized', {status: 401})}), BackendSessionExpiredError);
});

test('an initial unsigned profile check is quiet; expiry of a known session invalidates it', async t => {
  const events = captureSessionEvents(t);
  const missing = () => api('/me', {fetcher: async () => new Response('{}', {status: 401})});
  await assert.rejects(missing(), BackendSessionExpiredError);
  assert.equal(events.length, 0);
  await api('/me', {fetcher: async () => new Response(JSON.stringify({wallet: walletA}))});
  await assert.rejects(missing(), BackendSessionExpiredError);
  assert.equal(events.length, 1);
});

test('explicit recovery signs in once, verifies the wallet and performs no write', async () => {
  const requests = [];
  let signatures = 0;
  const result = await ensureActivitySession(walletA, {
    checkWallet: async () => {},
    request: async (path, options) => {
      requests.push(path);
      if (requests.length === 1) {
        assert.equal(options.invalidateSession, false);
        throw new BackendSessionExpiredError({});
      }
      return {wallet: walletA};
    },
    signIn: async () => {signatures++;},
  });
  assert.equal(result.established, true);
  assert.equal(signatures, 1);
  assert.deepEqual(requests, ['/me', '/me']);
});

test('a write preflight requests confirmation instead of starting wallet sign-in', async () => {
  await assert.rejects(ensureActivitySession(walletA, {
    checkWallet: async () => {},
    request: async () => {throw new BackendSessionExpiredError({});},
    allowSignIn: false,
    signIn: async () => assert.fail('Only the recovery button may request a signature'),
  }), BackendSessionExpiredError);
});

test('profile expiry between /me and activity clears stale private data without losing wallet identity', async () => {
  const result = await loadActivityProfileState({address: walletA, apiClient: async path => {
    if (path === '/me') return {wallet: walletA};
    if (path === '/activity') throw new BackendSessionExpiredError({});
    return {};
  }});
  assert.equal(result.status, 'online');
  assert.equal(result.sessionExpired, true);
  assert.equal(result.profile, null);
  assert.deepEqual(result.items, []);
});

test('a matching backend session is reused without requesting another signature', async () => {
  let signatures = 0;
  const result = await ensureActivitySession(walletA, {
    checkWallet: async wallet => assert.equal(wallet, walletA),
    request: async path => {
      assert.equal(path, '/me');
      return {wallet: walletA};
    },
    signIn: async () => {signatures++;},
  });
  assert.deepEqual(result, {profile: {wallet: walletA}, established: false});
  assert.equal(signatures, 0);
});

test('a different session wallet is replaced and verified for the connected wallet', async () => {
  let requests = 0;
  let signatures = 0;
  const result = await ensureActivitySession(walletB, {
    checkWallet: async wallet => assert.equal(wallet, walletB),
    request: async path => {
      assert.equal(path, '/me');
      requests++;
      return {wallet: requests === 1 ? walletA : walletB};
    },
    signIn: async (wallet, isCurrent) => {
      assert.equal(wallet, walletB);
      assert.equal(isCurrent(), true);
      signatures++;
    },
  });
  assert.deepEqual(result, {profile: {wallet: walletB}, established: true});
  assert.equal(signatures, 1);
  assert.equal(requests, 2);
});

test('a late session response after wallet change is rejected', async () => {
  let current = true;
  await assert.rejects(ensureActivitySession(walletA, {
    checkWallet: async () => {},
    request: async () => {
      current = false;
      return {wallet: walletA};
    },
    isCurrent: () => current,
    signIn: async () => assert.fail('A late response must not start a sign-in'),
  }), /Wallet selection changed/);
});

test('a newly established session must still match /me before it can be used', async () => {
  let requests = 0;
  await assert.rejects(ensureActivitySession(walletB, {
    checkWallet: async () => {},
    request: async () => ({wallet: requests++ === 0 ? walletA : walletA}),
    signIn: async () => {},
  }), /does not match the connected Freighter wallet/);
});

test('session establishment surfaces API outages and rejected signatures without continuing', async () => {
  const unavailable = Object.assign(new Error('Activity service unavailable'), {code: 'API_UNREACHABLE'});
  await assert.rejects(ensureActivitySession(walletA, {
    checkWallet: async () => {},
    request: async () => {throw unavailable;},
    signIn: async () => assert.fail('API outage must not start a signature request'),
  }), error => error === unavailable);

  const unauthorized = Object.assign(new Error('Sign in to activity tracking'), {status: 401});
  const declined = new Error('Activity sign-in signature declined');
  await assert.rejects(ensureActivitySession(walletA, {
    checkWallet: async () => {},
    request: async () => {throw unauthorized;},
    signIn: async () => {throw declined;},
  }), error => error === declined);
});
