# RevMarket frontend

This React/Vite client is the Stellar testnet interface. Dependencies are managed as a workspace from the repository root; use the root `package-lock.json` and do not install or lock dependencies from this directory.

From the repository root:

```sh
npm ci
copy frontend/.env.example frontend/.env
npm run dev
```

Set `VITE_CONTRACT_ID` in `frontend/.env` to the deployed Soroban contract ID. `VITE_PRIVY_APP_ID` enables Privy email OTP and supported web3-wallet sign-in; enable both login methods in the Privy dashboard. Privy account authentication is optional: visitors can browse, connect Freighter, and confirm on-chain actions without signing in. Freighter connection identifies the Testnet wallet; a transaction signature is requested only after an action is confirmed. The optional activity profile uses its own explicit message-signature session and does not require Privy. Backend outages do not prevent wallet connection or on-chain actions. `VITE_RPC_URL` defaults to Stellar Testnet. `VITE_IPFS_GATEWAY` is an optional public HTTPS gateway override. Event artwork uploads use the backend `PINATA_JWT`; set it in the backend process environment, never in the frontend `.env`. The backend accepts one JPEG, PNG, or WebP up to 5 MB and stores only the returned CID in the market contract. `VITE_READ_ACCOUNT` is optional and public; it only enables disconnected read simulations. Never place wallet secrets or API tokens in Vite variables.

Use `npm run build` at the repository root to verify the frontend bundle. The local activity backend is optional and is started separately with `npm run backend`.

## Onboarding regression checks

The root `npm run test:browser` suite covers signed-out visitors, unavailable or loading Privy, and Privy-only accounts. It checks direct Freighter entry from the market, Settings, Profile, and Header; denied access, missing extension, wrong network, rejected signatures, and an unavailable activity backend. Wallet and chain transport are fixtures; the optional signed backend session uses the local API. These checks do not replace a live Freighter acceptance pass.

Use the CI-pinned `playwright@1.56.1` runner and its Chromium browser (see `.github/workflows/test.yml`). Set `E2E_SCREENSHOT_DIR` to a local directory outside the repository to capture the rendered onboarding screens.

[Rendered signed-out onboarding example](../docs/images/onboarding-direct-freighter.png) (deterministic browser fixture; no live transaction). This capture used temporary aliases for the unrelated malformed create-market modal and the unused Privy SDK; those aliases are not part of the app configuration.
