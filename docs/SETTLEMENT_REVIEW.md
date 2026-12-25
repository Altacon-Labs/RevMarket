# Settlement review

When the v1 sources do not agree, or there are not enough of them, the worker abstains. It records what each source reported, does not write evidence, and does not call `settle_price` or `settle_event`.

## Reason codes

`evaluatePrice` and `evaluateEvent` in `service/policy.mjs` return `{status: 'review', reasonCode, sources, observations}` in these cases:

| Code | When |
|---|---|
| `MISSING_SOURCES` | Price: fewer than 3 observations. Event: fewer than 2. |
| `DUPLICATE_SOURCES` | Enough observations, but two or more share a `source`. |
| `PRICE_SPREAD_EXCEEDED` | Price: max minus min is more than 2% of the median. |
| `OUTCOME_CONFLICT` | Event: the sources report different outcomes. |

- `sources` is sorted by code units. With `DUPLICATE_SOURCES` it keeps the repeated names.
- `observations` is `[]` for `MISSING_SOURCES` and `DUPLICATE_SOURCES`, because the data has not been validated yet. For the two conflict codes it lists each source in the same order, with selected fields only: `source, price, observedAt` for prices and `source, outcome, confidence, observedAt, evidenceUrl` for events.
- `PRICE_SPREAD_EXCEEDED` adds `outliers`: the sources more than 2% away from the median. It can be empty: with prices 1.5% below and 1.5% above the median the spread is 3%, but no single source is past 2%.

Invalid data still throws the existing errors (missed window, open market, malformed or stale price, wrong question or market, more than 3 price observations). Thresholds are unchanged.

## Where it is stored

Reviews go to the `settlement_reviews` table in the worker SQLite database (`service/attempts.mjs`), keyed by `(network, contract, market, review_hash)`. `record` is the JSON of `{version: 1, contractId, marketId, question, closesAt, reasonCode, sources, observations, outliers?}` and `review_hash` is its digest. The time is only in `created_at`, so the same conflict seen twice produces one row.

The worker logs `worker_settlement_review` with reason code `sources_need_review`, the review hash in `evidenceDigest` and the policy code in `errorCode`. Logs never include prices, URLs or provider responses.

## How to read it

```js
import { createAttemptStore } from './service/attempts.mjs';
import { Networks } from './shared/stellar.mjs';
const store = createAttemptStore('path/to/attempts.sqlite');
for (const row of store.listReviews(Networks.TESTNET, contractId, marketId)) console.log(row.created_at, row.reason_code, row.record);
```

The network key is the full passphrase the worker uses, not the word `testnet`. Rows are ordered by `created_at`, then `review_hash`.

## What it does not do

- It is not evidence: nothing is written to the evidence folder or committed, so the market stays unbound to any decision.
- It does not add a job state. The job is retried with the existing backoff and `last_error = 'sources need review'`; a later pass that finds agreement settles normally.
- It does not implement per-market v2 policy (RM-085, #194).
