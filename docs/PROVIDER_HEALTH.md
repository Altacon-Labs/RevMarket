# Provider health check

`npm run providers:health` probes each configured price and event provider separately, so one failing provider no longer hides the state of the others. Run it before settling.

```bash
npm run providers:health                      # coinbase, kraken and bitstamp for BTC, ETH and XLM
npm run providers:health -- --asset XLM       # one asset
npm run providers:health -- --market 42       # also probe EVENT_SOURCE_URLS for market 42
```

Event providers come from `EVENT_SOURCE_URLS` (a JSON array of 2 to 5 HTTPS URLs on distinct hosts, the same setting the worker uses). Without the variable, or with `[]`, there are no event rows. Without `--market`, event rows are `skipped` and nothing is requested.

The command prints one JSON object: `{checkedAt, notEvidence: true, results}`. Each result is `{adapter, kind, host, status, checkedAt, latencyMs, httpStatus?, recovered?}`. `adapter` is `source:ASSET` for prices and the hostname for events.

## Statuses

| Status | Meaning |
|---|---|
| `ok` | The provider answered and the response has the expected shape |
| `timeout` | The request timed out or was aborted (8 second limit) |
| `outage` | HTTP error status, DNS, connection or redirect failure |
| `malformed_response` | Invalid JSON, a response over 100,000 characters, or the wrong shape |
| `skipped` | Event provider without `--market` |

`recovered: true` marks a provider that was `timeout`, `outage` or `malformed_response` on its previous run and is `ok` now. `skipped` rows do not change the stored state.

## Exit codes

| Code | When |
|---|---|
| 0 | Every provider is `ok` or `skipped` |
| 1 | At least one provider failed |
| 2 | Invalid argument or configuration, rate limited, or the health database cannot be opened or locked |

## Rate limit

One run every 60 seconds, shared by every process through a SQLite file: `service/provider-health.sqlite` by default, or `PROVIDER_HEALTH_DB_PATH`. The turn is reserved before any provider is contacted. A rate-limited run makes no requests and reports `retry after N seconds`. If the system clock goes back, the wait is at most 60 seconds.

## What it does not mean

- It is not market evidence and cannot settle a market: it does not import settlement, evidence or signing code and does not read `RESOLVER_SECRET`.
- `ok` only checks reachability and shape. It does not judge whether data is stale or whether sources agree; that is settlement policy.
- The output never contains prices, outcomes, URL paths, query parameters or response bodies. Only the host is shown, because a configured URL may carry a token.
