# Local backend foundation

Node HTTP API with SQLite persistence and no new npm dependencies. Designed for a single local process, to expand later. It does not resolve markets, authorize on-chain actions, index the chain or execute automation.

## Run

From the project root, using Node 22.12+ (tested on 24.12.0):

```sh
npm ci
npm run backend
```

In another terminal:

```sh
npm run dev
```

Use `http://127.0.0.1:5173` exactly. The development server proxies `/api` to `http://127.0.0.1:3001`. Do not switch to `localhost` or a different port without updating APP_ORIGIN. Backend readiness is `http://127.0.0.1:3001/api/ready`; liveness is `/api/live`, and `/api/health` retains its compatibility response. Direct API writes also require the matching Origin header.

The example environment file documents options; set them in the process environment if needed (it is not auto-loaded). `backend/server.mjs` validates configuration through `backend/config.mjs` before creating directories, opening SQLite, or listening; missing or invalid configuration fails with variable names only. Defaults in `BACKEND_ENV=local`: `BACKEND_HOST=127.0.0.1`; `BACKEND_PORT=3001`; `APP_ORIGIN=http://127.0.0.1:5173`; database `backend/data/revmarket.sqlite`. `BACKEND_DB` can override its path. In `BACKEND_ENV=staging`, `APP_ORIGIN`, `BACKEND_DB`, and `BACKEND_PORT` must be set explicitly; see [docs/STAGING.md](../docs/STAGING.md) (`npm run staging:drill`). Set `SUPER_ADMIN_WALLETS` to comma-separated Stellar G-addresses for the super-admin network panel; the backend verifies the wallet against a signed session. Set `PINATA_JWT` on the backend to enable public IPFS image pinning; never place it in a frontend `VITE_*` variable. Optional AI drafting assistance (`POST /api/drafts/:id/ai-assist`) is disabled by default (`AI_ENABLED=false`) so manual drafting and review work without AI credentials; when `AI_ENABLED=true` or any `AI_*` variable is set, `AI_ENDPOINT`, `AI_API_KEY`, and `AI_MODEL` are required and wired to `createApi`. Never set `RESOLVER_SECRET` in the backend API environment (it is rejected at startup to enforce API/worker separation). The Vite development proxy targets port 3001, so change its target when changing BACKEND_PORT.

The backend binds to loopback. Its terminal must keep running; Ctrl+C closes the listener and database. The launch command enables Node's experimental built-in SQLite API for Node 22 compatibility. SQLite may emit an experimental-feature warning. Keep the database directory writable and out of Git, ZIP deliveries and public hosting.

## Modules

- `server.mjs`: startup validation, environment wiring, local listener and graceful shutdown.
- `config.mjs`: pre-listen environment validation (`BACKEND_ENV`, origins, ports, optional AI config and API/worker credential separation) and idempotent graceful shutdown coordinator.
- `app.mjs`: version-1 HTTP routes, signed challenges, sessions, validation and limits.
- `limiter.mjs`: bounded process-local fixed-window rate limiter, trusted reverse proxy `X-Forwarded-For` resolution and retry guidance headers.
- `store.mjs`: SQLite schema version and persistence boundary. Add reviewed migrations when evolving the schema; newer databases are refused by older code.
- `verified-activity.mjs`: authenticated wallet read API over indexed `market_events`, keyset cursor pagination and checkpoint freshness/gap reporting.
- `backup.mjs`: online `VACUUM INTO` backup, restore verification and guarded promotion; see [docs/BACKUP_RESTORE.md](../docs/BACKUP_RESTORE.md) (`npm run db:backup`, `db:restore-verify`, `db:drill`).
- `frontend/src/lib/backend.mjs`: same-origin API and explicit Freighter message sign-in.
- `frontend/src/BackendPanel.jsx`: optional profile/activity UI. Market transactions continue through the Stellar wallet even if this service is offline.

## API

| Method/path | Access | Behavior |
|---|---|---|
| GET `/api/live` | Public | Process liveness without database access |
| GET `/api/ready` | Public | SQLite readiness; returns 503 when unavailable |
| GET `/api/health` | Public | Compatibility readiness/version; automationEnabled=false |
| POST `/api/auth/challenge` | Matching Origin | `{wallet}`; short-lived sign-in text and challenge ID |
| POST `/api/auth/verify` | Matching Origin | `{id,signature}`; SEP-53 base64 signature; HttpOnly session cookie |
| GET `/api/me` | Session | Own public-key profile and creation/login timestamps |
| POST `/api/logout` | Matching Origin | Revoke current session and clear cookie |
| GET `/api/activity` | Session | Latest 50 own reported actions (`unverified_client_report`) |
| POST `/api/activity` | Session + Origin | `{wallet,action,txHash}`; create/predict/request/claim only; deduplicated |
| GET `/api/activity/verified` | Session | Paginated confirmed chain events (`confirmed_chain_event`) for the signed-in wallet with cursor and checkpoint freshness |
| DELETE `/api/me` | Session + Origin | Delete own profile, activity, sessions and outstanding challenges; chain data remains |
| GET `/api/admin/network` | Signed session + super-admin allowlist | Returns network availability; Mainnet remains unavailable until deployed and supported |
| POST `/api/market-image` | Signed wallet session + matching `X-Stellar-Wallet` header | Accepts one JPEG, PNG, or WebP up to 5 MB; pins it to public IPFS and returns its CID |
| POST `/api/drafts` | Session + Origin | Create a manual or AI-assisted draft; partial drafts require only `question` and `tradingClose` |
| GET `/api/drafts` | Session | List own drafts (latest 100) |
| GET `/api/drafts/:id` | Session (owner, active reviewer, or super-admin) | Fetch draft metadata, revision history, and review decisions |
| PUT `/api/drafts/:id` | Owner session + Origin | Draft fields plus required `expectedRevisionId` (the current revision id); creates the next revision, resets `approved`/`changes_requested` to `draft` and invalidates pending publication intents. A stale id returns 409 `{error,code:'revision_conflict',currentRevisionId,currentRevisionNumber}` and writes nothing |
| POST `/api/drafts/:id/submit` | Session + Origin (owner) | Validate stored revision completeness (`yesRule`, `noRule`, `sources`, `unavailableDataRule`, and compatible `tradingClose` / `observationTime` / `resolutionDeadline`) before moving draft to `submitted`; failed validation returns HTTP 400 with field errors, preserves draft status, and records no submission audit event |
| POST `/api/drafts/:id/withdraw` | Session + Origin (owner) | Return a `submitted` or `approved` draft back to `draft` |
| POST `/api/drafts/:id/review` | Session + Origin (active non-owner reviewer) | Record `changes_requested`, `rejected`, or `approved` decision on a `submitted` draft |
| POST `/api/drafts/:id/ai-assist` | Session + Origin (owner) | Request bounded AI drafting suggestions for an editable draft (`draft` or `changes_requested`) |
| GET `/api/review-queue` | Session (active reviewer or super-admin) | List `submitted` drafts awaiting review |
| POST `/api/drafts/:id/publication-intents` | Signed creator session + Origin | Creates or reuses one active off-chain publication intent (`status: pending`) pinned to the approved revision, rules digest, reviewer, target network, expiry and exact deployment parameters |
| GET `/api/drafts/:id/publication-intents` | Owner, active reviewer, or super-admin | Lists off-chain publication intents for the draft |
| GET `/api/publication-intents/:id` | Owner, active reviewer, or super-admin | Reads one off-chain publication intent (`pending`, `invalidated`, or `expired`; `confirmedMarket: false`, `deployed: false`) |

No user-list/admin, balance, betting, delegation-grant or automation-execution endpoint exists. The session is an off-chain identity convenience, not authority over escrow or wallet funds.

## Identity, privacy and trust

Users explicitly choose Sign in to activity after connecting Freighter. A [SEP-53](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0053.md) challenge binds the exact origin, public key, testnet context, nonce and expiry. Challenges expire after 120 seconds and are consumed on verification. Successful sessions expire after one hour; only token hashes are stored. Cookies are HttpOnly/SameSite=Strict, and Secure for HTTPS origins. Writes require an exact configured origin; no wildcard CORS is enabled.

This proves control of one Ed25519 public signing key. It is not SEP-10 authentication, does not validate current ledger signer weights, and does not support contract-account/multisig identity policies. It must never authorize financial actions. No private keys, KYC documents, email addresses or passwords are requested or stored.

Activity is explicitly `unverified_client_report`: an authenticated client can report any correctly formatted transaction hash. These records are not a ledger audit, account balance or proof of successful settlement. A separate chain indexer must verify transactions and derive positions before authoritative history is shown. Current positions and payouts remain contract reads. The API retains at most 1,000 reports per profile and exposes the latest 50; no pagination or export exists yet. Users can delete their off-chain profile; public ledger history cannot be deleted by this API.

## Limits, trusted proxy handling and expansion

Rate limiting is bounded and process-local for a single backend replica (`limiter.mjs`):

- **Scopes and keys**:
  - `auth` (`AUTH_RATE_LIMIT`, default `30` per `60s`): anonymous authentication routes (`POST /api/auth/challenge`, `POST /api/auth/verify`), keyed by resolved peer IP.
  - `draft` (`DRAFT_RATE_LIMIT`, default `60` per `60s`): authenticated `/api/drafts*` (excluding `/ai-assist`), `/api/publication-intents/*`, and `GET /api/review-queue`, keyed by validated session Stellar wallet (`sessions.wallet`).
  - `ai` (`AI_RATE_LIMIT`, default `10` per `60s`): authenticated `POST /api/drafts/:id/ai-assist`, keyed by validated session Stellar wallet so AI throttling never blocks manual draft editing (`PUT /api/drafts/:id`) or other accounts behind the same proxy.
  - `anonymous` (`RATE_LIMIT`, default `120` per `60s`): general peer routes and unauthenticated `401` hits on wallet routes, keyed by resolved peer IP (active session `POST /api/logout` revocations isolate by session wallet so shared-NAT peer throttling never traps signed-in users).
- **Bounded buckets and retry guidance**: Each scope reclaims expired fixed windows (`RATE_LIMIT_WINDOW_SECONDS`, default `60`) on demand and caps active keys at `RATE_LIMIT_MAX_BUCKETS` (default `1000`). Responses include `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`, and `X-RateLimit-Scope`; `429` and `503` responses add `Retry-After` alongside `{ error, scope, limit, windowSeconds, retryAfterSeconds, resetAt }`.
- **Trusted reverse proxy configuration (`TRUSTED_PROXIES`)**: By default (`TRUSTED_PROXIES` unset), `X-Forwarded-For` and `X-Real-IP` are ignored completely and `req.socket.remoteAddress` is used. Set `TRUSTED_PROXIES` to comma-separated exact IPs or CIDR ranges (for example `127.0.0.1` or `10.0.0.0/8`) only when every direct listener path passes through a reverse proxy you control that appends the TCP client address to `X-Forwarded-For`. When the direct socket peer matches `TRUSTED_PROXIES`, the backend walks `X-Forwarded-For` right-to-left and selects the rightmost non-trusted valid IP so client-prepended `X-Forwarded-For` prefixes cannot spoof identity.

Reproduce the two-server reverse-proxy and multi-account drill locally with:

```sh
node --experimental-sqlite backend/limiter.mjs --drill
```

JSON bodies remain capped at 8 KiB with parameterized SQL and bounded request timeouts. Raw bodies, cookies and signatures are not logged. This remains a single-replica local/proxied posture rather than a multi-replica internet-facing cluster: add TLS/same-origin routing, operational monitoring, distributed limits if scaling beyond one replica, account-auth review, backups, retention policy and deployment review before external exposure. Do not put a database under a static web root. Multiple instances and online schema migrations are not supported.

Future expansion is deliberately left in [TODO.md](TODO.md): verified history/indexing, account-auth review if needed, and on-chain permissions before any separate executor. A backend profile or message signature is never automation consent. Existing outcome resolution remains in `service/worker.mjs` with its separate resolver key. No new backend contribution issue is nominated by this foundation.

Run `npm test` for HTTP/SQLite integration checks. Tests cover signature tampering/replay, expiry, origins, identity isolation, deduplication, deletion/logout, body limits, rate limits and database reopening. Real interactive Freighter signing remains a manual acceptance step; automated tests use ephemeral keypairs only.

## Confirmed market event indexing

`indexer.mjs` and `ingest.mjs` provide a read-only Stellar Testnet ingestor scoped to one configured legacy market contract (`CONTRACT_ID`, defaulting in CLI drills to the documented Testnet deployment). Client-submitted `/api/activity` rows remain separate and `unverified_client_report`.

- Normalized contract topics (`contracts/market/src/lib.rs`): `created` (`create`), `predict` (`prediction`), `settled` (`settlement`), and `claimed` (`claim`). Exact 128-bit integer strings and case-sensitive Stellar addresses are preserved.
- Atomic persistence (`store.mjs` schema v3): each RPC page commits `market_events` (`UNIQUE(network_passphrase, contract_id, event_id)`) and `ingestion_checkpoints` in one `BEGIN IMMEDIATE` transaction so replayed pages, interrupted writes, and restarts neither duplicate rows nor skip events.
- Gap reporting: expired cursors, pruned `startLedger` windows, and RPC unavailability record explicit entries in `ingestion_gaps` and mark the checkpoint `complete: false` instead of claiming full history.

Operational commands from the repository root:

```sh
node --experimental-sqlite backend/ingest.mjs --fixture
node --experimental-sqlite backend/verified-activity.mjs --fixture
CONTRACT_ID=CACP6QFWWZ7BBMDXB5KHC6AAQKE3HBQ4MFFZNNAIJWYK7P6GXJAMLHIN npm run ingest
```

### Verified wallet activity (`GET /api/activity/verified`)

`GET /api/activity/verified` serves confirmed contract events attributable to the signed-in session wallet (`market_events.actor_wallet = sessionWallet`, covering `prediction` and `claim` events emitted with a user `Address`) separately from `GET /api/activity` and `POST /api/activity`:

- Client-reported `/api/activity` rows remain `unverified_client_report` and are never upgraded or cross-linked based on a supplied `txHash`.
- Results are ordered newest-first by `(ledger DESC, event_id DESC)` with an opaque base64url `cursor` (`?limit=1..100&cursor=...&eventType=...`) that stays stable across duplicate `ledger_closed_at` timestamps, concurrent ingestion of newer ledgers, and SQLite/process restarts.
- Responses include `verificationSource` (`soroban_rpc_indexer`, `networkPassphrase`, `contractId`, `clientReportsIncluded: false`) and `freshness` (`status`, `complete`, `fresh`, `stale`, `lagging`, `lagReasons`, `hasGaps`, `gapCount`, `ageSeconds`, `staleAfterSeconds`, `ledgerLag`, and recorded `gaps`). Configure `CONTRACT_ID` and optional `INDEXER_STALE_AFTER_SECONDS` (default `120`) in the backend process environment.

## Draft withdrawal and listing moderation

Owners may withdraw submitted or approved unpublished drafts. Withdrawal returns the proposal to draft and invalidates pending publication intents. Confirmed and deployed drafts cannot be withdrawn.

Super-admins can hide or restore a listing from its direct market page with a public reason. Discovery excludes hidden listings while direct links, settlement evidence, positions and claims remain available. These decisions do not call the contract.

Set backend CONTRACT_ID to the same Testnet contract as frontend VITE_CONTRACT_ID. Moderation is scoped to that contract and network. If the moderation service is unavailable, discovery waits for a successful check while direct links and positions remain available.

Schema version 7 retains any unscoped version 6 records in listing_moderations_legacy. Administrators must review and reapply those records to the intended contract. The migration cannot safely infer their contract.
