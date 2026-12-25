import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {Keypair} from '@stellar/stellar-sdk';

// Real App and optional backend session, with fixture wallet and chain transport.
// No public RPC or real wallet is used.
export async function testOnboarding(browser, origin) {
  const scenarios = [
    {name: 'signed-out', enabled: true, ready: true, authenticated: false, entry: 'market'},
    {name: 'privy-disabled', enabled: false, ready: false, authenticated: false, entry: 'settings'},
    {name: 'privy-loading', enabled: true, ready: false, authenticated: false, entry: 'profile'},
    {name: 'privy-only', enabled: true, ready: true, authenticated: true, entry: 'header'},
  ];
  for (const scenario of scenarios) {
    const keypair = Keypair.random();
    const context = await browser.newContext({viewport: {width: 1440, height: 1000}});
    let page;
    try {
      page = await context.newPage();
      page.setDefaultTimeout(15_000);
      page.setDefaultNavigationTimeout(180_000);
      page.on('pageerror', error => console.error(`Onboarding page error: ${error.message}`));
      await page.addInitScript(({address, auth}) => {
        const network = 'Test SDF Network ; September 2015';
        const calls = {login: 0, access: 0, message: 0, transaction: 0, writes: 0};
        let position = null;
        const state = {
          calls,
          auth: {...auth, onLogin: () => {calls.login++;}},
          wallet: {
            connected: false, accessError: '', network,
            rejectSign: false, rejectMessage: true, messageSignature: '',
            async isConnected() {return true;},
            async isAllowed() {return this.connected;},
            async getAddress() {return {address};},
            async getNetworkDetails() {return {networkPassphrase: this.network};},
            async requestAccess() {
              calls.access++;
              if (this.accessError) return {error: this.accessError};
              this.connected = true;
              return {address};
            },
            // signInActivity calls this function without a receiver.
            async signMessage() {
              calls.message++;
              if (state.wallet.rejectMessage) return {error: 'Declined'};
              return {signedMessage: state.wallet.messageSignature, signerAddress: address};
            },
            async signTransaction(xdr) {
              calls.transaction++;
              if (this.rejectSign) return {error: 'Declined'};
              return {signedTxXdr: xdr, signerAddress: address};
            },
          },
          client: {
            async read(source, method) {
              if (method === 'count') return 1;
              if (method === 'get_position') return position;
              if (method === 'get_market') return {
                creator: address, question: 'Can a visitor use Freighter directly?',
                description_cid: '', image_cid: '', kind: ['Event'],
                closes_at: BigInt(Math.floor(Date.now() / 1000) + 3600),
                deadline: BigInt(Math.floor(Date.now() / 1000) + 7200),
                status: 0, yes_pool: 10_000_000n, no_pool: 10_000_000n,
                outcome: 0, confidence: 0, evidence: new Uint8Array(32),
              };
              throw new Error(`Unexpected onboarding read: ${method}`);
            },
            async write(source, sign, method) {
              if (method !== 'predict') throw new Error(`Unexpected onboarding write: ${method}`);
              await sign('onboarding-fixture-xdr', network);
              calls.writes++;
              position = {amount: 10_000_000n, side: 0, claimed: false};
              return {hash: 'onboarding-fixture-confirmed'};
            },
          },
        };
        window.__REVMARKET_E2E__ = state;
      }, {address: keypair.publicKey(), auth: scenario});
      await page.route('**/api/auth/challenge', async route => {
        const response = await route.fetch();
        const challenge = await response.json();
        const signature = Buffer.from(keypair.signMessage(challenge.message)).toString('base64');
        await page.evaluate(signature => {
          window.__REVMARKET_E2E__.wallet.messageSignature = signature;
        }, signature);
        await route.fulfill({response, body: JSON.stringify(challenge)});
      });
      const counters = () => page.evaluate(() => ({...window.__REVMARKET_E2E__.calls}));
      const navigate = async path => {
        await page.evaluate(path => {
          history.pushState({}, '', path);
          window.dispatchEvent(new PopStateEvent('popstate'));
        }, path);
      };
      const screenshot = async name => {
        if (!process.env.E2E_SCREENSHOT_DIR) return;
        await mkdir(process.env.E2E_SCREENSHOT_DIR, {recursive: true});
        await page.screenshot({path: join(process.env.E2E_SCREENSHOT_DIR, `${scenario.name}-${name}.png`), fullPage: true});
      };
      if (scenario.name === 'privy-disabled') await page.route('**/api/**', route => route.abort());
      await page.goto(`${origin}/markets`, {waitUntil: 'domcontentloaded'});
      await page.getByRole('heading', {name: 'Prediction markets', exact: true}).waitFor({timeout: 60_000});
      await page.locator('.market-card').first().waitFor();
      assert.deepEqual(await counters(), {login: 0, access: 0, message: 0, transaction: 0, writes: 0}, scenario.name);
      await screenshot('browse');
      // Every entry point offers the same callback regardless of Privy state.
      await navigate('/settings');
      await page.locator('.settings-page').getByRole('button', {name: 'Connect Freighter', exact: true}).waitFor();
      await screenshot('settings');
      await navigate('/profile');
      await page.locator('.profile-identities').getByRole('button', {name: 'Connect Freighter', exact: true}).waitFor();
      await screenshot('profile');
      let connectButton;
      if (scenario.entry === 'settings') {
        await navigate('/settings');
        connectButton = page.locator('.settings-page').getByRole('button', {name: 'Connect Freighter', exact: true});
      } else if (scenario.entry === 'profile') {
        connectButton = page.locator('.profile-identities').getByRole('button', {name: 'Connect Freighter', exact: true});
      } else {
        await navigate('/event/onboarding#0');
        await page.getByRole('heading', {name: 'Can a visitor use Freighter directly?'}).waitFor();
        connectButton = scenario.entry === 'header'
          ? page.getByRole('button', {name: 'Connect Freighter Stellar wallet', exact: true})
          : page.getByRole('region', {name: 'Trade this market'}).getByRole('button', {name: 'Connect Freighter', exact: true});
      }
      const trade = page.getByRole('region', {name: 'Trade this market'});
      if (scenario.name === 'signed-out') {
        await screenshot('connect');
        for (const error of ['User denied access', 'Extension unavailable']) {
          await page.evaluate(error => {window.__REVMARKET_E2E__.wallet.accessError = error;}, error);
          await connectButton.click();
          await page.locator('.status-message').getByText(/connection was declined or the extension is unavailable/).waitFor();
          assert.equal((await counters()).transaction, 0);
          assert.equal(await page.getByRole('button', {name: 'Confirm position'}).count(), 0);
        }
        await page.evaluate(() => {
          window.__REVMARKET_E2E__.wallet.accessError = '';
          window.__REVMARKET_E2E__.wallet.network = 'Public Global Stellar Network ; September 2015';
        });
        await connectButton.click();
        await page.locator('.status-message').getByText('Switch Freighter to Stellar Testnet').waitFor();
        assert.equal((await counters()).transaction, 0);
        await page.evaluate(() => {window.__REVMARKET_E2E__.wallet.network = 'Test SDF Network ; September 2015';});
      }
      const beforeConnect = await counters();
      await connectButton.click();
      await page.locator('.status-message').getByText('Wallet connected to Stellar Testnet.').waitFor();
      assert.deepEqual(await counters(), {...beforeConnect, access: beforeConnect.access + 1});
      await navigate('/event/onboarding#0');
      await trade.getByRole('button', {name: 'Confirm position'}).waitFor();
      await page.getByLabel('Stake amount in XLM').fill('1');
      await screenshot('confirm');
      assert.equal((await counters()).transaction, 0, 'Editing an order must not request a signature');
      if (scenario.name === 'signed-out') {
        await page.evaluate(() => {window.__REVMARKET_E2E__.wallet.rejectSign = true;});
        await trade.getByRole('button', {name: 'Confirm position'}).click();
        await page.locator('.status-message').getByText('Transaction signature declined').waitFor();
        assert.equal((await counters()).writes, 0, 'Rejected signing must not submit a position');
        await page.evaluate(() => {window.__REVMARKET_E2E__.wallet.rejectSign = false;});
      }
      const beforeConfirm = await counters();
      await trade.getByRole('button', {name: 'Confirm position'}).click();
      await page.locator('.status-message').getByText(/Confirmed: onboarding-fixture-confirmed/).waitFor();
      await trade.getByText(/You hold/).waitFor();
      assert.deepEqual(await counters(), {...beforeConfirm, transaction: beforeConfirm.transaction + 1, writes: 1});
      assert.equal((await counters()).login, 0);
      assert.equal((await counters()).message, 0, 'A chain action must not establish an optional backend session');
      if (scenario.name === 'privy-disabled') {
        await page.locator('.status-message').getByText(/Activity service unavailable; the transaction remains confirmed/).waitFor();
      }
      if (scenario.name === 'signed-out') {
        await navigate('/activity');
        const profile = page.getByRole('region', {name: 'Activity profile'});
        await profile.getByRole('button', {name: 'Enable activity profile'}).waitFor();
        await screenshot('activity');
        await profile.getByRole('button', {name: 'Enable activity profile'}).click();
        await profile.getByRole('alert').getByText(/Activity sign-in signature declined/).waitFor();
        assert.equal((await counters()).message, 1);
        await page.evaluate(() => {window.__REVMARKET_E2E__.wallet.rejectMessage = false;});
        await profile.getByRole('button', {name: 'Enable activity profile'}).click();
        await profile.getByRole('button', {name: 'Sign out of activity'}).waitFor();
        assert.equal((await counters()).message, 2);
        assert.equal((await counters()).transaction, beforeConfirm.transaction + 1);
        assert.equal((await counters()).login, 0, 'Optional activity uses its own wallet session, not Privy');
      }
      console.log(`Onboarding passed: ${scenario.name} via ${scenario.entry}`);
    } catch (error) {
      if (page && process.env.E2E_SCREENSHOT_DIR) {
        await mkdir(process.env.E2E_SCREENSHOT_DIR, {recursive: true});
        await page.screenshot({path: join(process.env.E2E_SCREENSHOT_DIR, `${scenario.name}-failure.png`), timeout: 5000}).catch(() => {});
      }
      throw error;
    } finally {
      await context.close();
    }
  }
}
