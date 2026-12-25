# Versioned Settlement Evidence Package Schema (`revmarket.evidence.v2`)

This document specifies the deterministic v2 settlement evidence package format implemented in [shared/evidence-v2.mjs](../shared/evidence-v2.mjs).

## Isolation from v1 evidence

- Legacy v1 settlement evidence (`version: 1`, written by `service/runner.mjs` as `JSON.stringify(evidence)` and exported by `service/evidence-export.mjs`) is **unchanged**.
- Existing v1 files (such as `docs/smoke-evidence/7a52df7e56ccf05cef40ec4f8e2958f779b24824855a82091731e7d7a4360051.json`) keep their exact bytes and SHA-256 digests.
- `revmarket.evidence.v2` is a separate, versioned schema for markets that bind `network`, `market`, `rulesDigest`, `observationWindow`, `policyVersion`, `sources`, `decision`, and `timestamps`.

## Canonical encoding

- UTF-8 encoded [RFC 8785 (JSON Canonicalization Scheme)](https://www.rfc-editor.org/rfc/rfc8785) with no insignificant whitespace and no trailing newline.
- Object keys at every level are sorted in ascending UTF-16 code-unit order.
- `sources` entries are sorted in ascending UTF-16 code-unit order by `sources[].id`.
- `decision.sourceIds` entries are sorted in ascending UTF-16 code-unit order.
- Numeric fields accept finite safe integers only (no floats, no `-0`). Fixed-point prices are encoded as decimal integer strings.
- Strings must be well-formed Unicode (unpaired UTF-16 surrogates are rejected); control characters below `U+0020` use lowercase `\u00xx` escapes.
- Maximum encoded package size is `1,048,576` bytes (`1 MiB`).
- Package digest is lowercase 64-character hex `SHA-256(canonical_utf8_bytes)`.

## Required top-level fields

Every `revmarket.evidence.v2` object must contain these 10 required top-level properties and may include `rationale` as described below. Other unknown fields at the top level or inside any nested object are rejected with `UNKNOWN_FIELD`.

| Key | Type | Validation rule |
|---|---|---|
| `decision` | `object` | Decision object matching `market.kind` (see below) |
| `market` | `object` | Bound market identity and metadata (see below) |
| `network` | `string` | Non-empty well-formed string (`1..=128` chars), e.g. `"testnet"` |
| `observationWindow` | `object` | `{endAt, startAt}` UTC Unix seconds window (see below) |
| `policyVersion` | `string` | Non-empty well-formed string (`1..=128` chars), e.g. `"v2.0.0"` |
| `rulesDigest` | `string` | Lowercase 64-character hex SHA-256 digest (`/^[0-9a-f]{64}$/`) |
| `schema` | `string` | Fixed literal `"revmarket.evidence.v2"` |
| `sources` | `array` | Non-empty array (`1..=32`) of unique source records sorted by `id` |
| `timestamps` | `object` | `{decidedAt, observedAt, packagedAt}` UTC Unix seconds |
| `version` | `integer` | Fixed literal integer `2` |

### Optional resolver rationale (proposed extension for #143)

`rationale` has exactly two required fields: `summary`, a non-blank well-formed
Unicode string of at most 2048 UTF-16 code units, and `sourceIds`, a non-empty
array of at most 32 distinct IDs already present in `sources`. References are
sorted using the same ordering as decision source references. Text is retained
exactly, including whitespace; it is not interpreted as rules or an outcome.
Null, malformed, unknown and incomplete rationale fields are rejected.

The optional `explain(sources, decision)` callback on `collectEvidenceV2` builds
the rationale after the decision is selected. Its decision argument is a detached
immutable snapshot. Market binding configuration cannot supply a stale rationale.
The schema validates the result before returning canonical bytes. Packages without
rationale retain their existing bytes and fixture digests; older strict v2 readers
will reject packages with this extension and must be upgraded before it is enabled.

This shape and bound are proposed for maintainer review. Rationale is included in
the package digest, but this does **not** establish on-chain immutability. The legacy
runner still emits v1 evidence. Integrating v2 settlement authorization and atomic
digest commitment (#196/#197), then verified frontend display labeled "Resolver
explanation" (not independent evidence of truth), remains separate work. Do not
enable production settlement from this preparatory schema/collector support.

### `market`

| Key | Type | Validation rule |
|---|---|---|
| `closesAt` | `integer` | Positive safe integer UTC Unix seconds |
| `contractId` | `string` | Valid 56-character Stellar contract StrKey (`C...`, CRC16-XMODEM verified) |
| `kind` | `string` | `"price"` or `"event"` |
| `marketId` | `integer \| null` | Unsigned 32-bit safe integer (`0..=4294967295`) or explicit `null` for per-market child contracts |
| `question` | `string` | Non-empty well-formed string (`1..=512` chars) |

### `observationWindow`

| Key | Type | Validation rule |
|---|---|---|
| `endAt` | `integer` | Positive safe integer UTC Unix seconds (`>= startAt`) |
| `startAt` | `integer` | Positive safe integer UTC Unix seconds (`>= market.closesAt`) |

### `sources[]`

| Key | Type | Validation rule |
|---|---|---|
| `adapterVersion` | `string` | Configured adapter version, non-empty well-formed string (`1..=128` chars) |
| `id` | `string` | Configured source identity, non-empty well-formed string (`1..=128` chars), unique across `sources` |
| `observedAt` | `integer` | Positive safe integer UTC Unix seconds within `[observationWindow.startAt, observationWindow.endAt]` |
| `retrievedAt` | `integer` | Local receipt time in positive safe integer UTC Unix seconds, `observedAt <= retrievedAt <= timestamps.decidedAt` |
| `responseDigest` | `string` | Lowercase 64-character hex SHA-256 of the exact response body bytes returned by Fetch, before decoding/parsing |
| `url` | `string` | Valid `https://` URL (`8..=512` chars) with no embedded credentials |
| `value` | `string \| object` | For `"price"`: positive decimal integer string (`/^[1-9]\d*$/`, max 78 chars). For `"event"`: `{confidence, outcome}` with `outcome` in `0 \| 1` and integer `confidence` in `0..=10000` |

### `decision`

For `market.kind === "price"`:

| Key | Type | Validation rule |
|---|---|---|
| `kind` | `string` | Fixed literal `"price"` (must match `market.kind`) |
| `outcome` | `string` | `"yes"`, `"no"`, or `"invalid"` |
| `sourceIds` | `string[]` | Non-empty unique array of `id` values present in `sources`, sorted in UTF-16 code-unit order |
| `value` | `string \| null` | Decimal integer string (`/^-?\d+$/`, max 78 chars, rejecting `"-0"`), or explicit `null` when `outcome === "invalid"` |

For `market.kind === "event"`:

| Key | Type | Validation rule |
|---|---|---|
| `confidence` | `integer` | Safe integer in `0..=10000` |
| `kind` | `string` | Fixed literal `"event"` (must match `market.kind`) |
| `outcome` | `string` | `"yes"`, `"no"`, or `"invalid"` |
| `sourceIds` | `string[]` | Non-empty unique array of `id` values present in `sources`, sorted in UTF-16 code-unit order |

### `timestamps`

| Key | Type | Validation rule |
|---|---|---|
| `decidedAt` | `integer` | Positive safe integer UTC Unix seconds (`>= observedAt`) |
| `observedAt` | `integer` | Positive safe integer UTC Unix seconds within `[observationWindow.startAt, observationWindow.endAt]` |
| `packagedAt` | `integer` | Positive safe integer UTC Unix seconds (`>= decidedAt`) |

## Error codes (`EvidenceSchemaError.code`)

| Code | Meaning |
|---|---|
| `EMPTY` | Input byte buffer is missing or empty |
| `TOO_LARGE` | Input or encoded bytes exceed `maxBytes` (default `1 MiB`) |
| `MALFORMED_JSON` | Input bytes are not valid UTF-8 JSON (raw input is never echoed) |
| `UNSUPPORTED_VERSION` | `version` is not `2` or `schema` is not `"revmarket.evidence.v2"` |
| `MISSING_FIELD` | A required top-level or nested field is missing or `undefined` |
| `UNKNOWN_FIELD` | An unexpected top-level or nested field is present |
| `MISSING_SOURCE` | `sources` is missing/empty, or `decision.sourceIds` is empty or references an absent source |
| `INVALID_FIELD` | A field has an invalid type, format, length, duplicate ID, URL, or StrKey |
| `INVALID_WINDOW` | Observation window bounds or timestamp ordering/containment invariants fail |
| `NON_CANONICAL` | Input bytes do not exactly match canonical RFC 8785 UTF-8 bytes (`strictCanonical: true`) |

## Fixtures and test vectors

All fixtures live under `tests/fixtures/evidence-v2/`:

| File | Purpose |
|---|---|
| `valid-price.json` | Valid canonical v2 price package (`1432` bytes, SHA-256 `7cc66dcae1e2479b538550a2894867dfc831e60e5861068c91d19473b6357fcf`) |
| `valid-event.json` | Valid canonical v2 event package with `marketId: null` (`1157` bytes, SHA-256 `5d0f6ac5c68d40dc68c1155295641c0c5d79bd8f234a94a9dbf5d3afb6700e00`) |
| `malformed.json` | Invalid JSON syntax (`MALFORMED_JSON`) |
| `missing-source.json` | Empty `sources` array (`MISSING_SOURCE`) |
| `unsupported-version.json` | Unsupported `version: 3` (`UNSUPPORTED_VERSION`) |
| `unknown-field.json` | Unexpected top-level key (`UNKNOWN_FIELD`) |

## Provider provenance collection

All v2 source records require the provenance fields above. Older provisional v2
records without them are rejected; regenerate those packages. The v1 runner,
providers, exports and committed v1 bytes are unchanged. Synthetic fixture
response digests are placeholders, not claims about live vendor responses.

The separate service/providers-v2.mjs API provides fetchSourceV2 and
collectEvidenceV2. Configure each adapter with id, HTTPS url, adapterVersion and
readObservation(body), returning {observedAt, value}. Identity and adapter version
come from local configuration, never from response fields. observedAt must come
from a provider timestamp: positive whole Unix seconds as a number or canonical
decimal string. Missing/unparseable values fail; there is no receipt-time fallback,
unit guessing, or implicit ISO date parsing. A vendor format requiring conversion
must implement that explicit conversion in its versioned adapter. Endpoints that
provide no observation timestamp are unsuitable for v2 collection.

The caller supplies an observationWindow and a non-negative maxAgeSeconds policy.
Observations must be inside the inclusive window and at most maxAgeSeconds old at
receipt. Future timestamps are rejected (zero clock-skew tolerance). Receipt time
is sampled after the response bytes arrive. Fetch uses an eight-second timeout,
rejects redirects, and rejects decoded bodies larger than 100000 bytes after
reading them. The digest covers Fetch body bytes (after HTTP content decoding),
not a JSON reserialization or the compressed wire representation. This identifies
the collected response; it does not independently authenticate a provider claim.

collectEvidenceV2 accepts binding (network, market, rulesDigest,
observationWindow and policyVersion), adapters, maxAgeSeconds and decide(sources).
It collects sources, invokes the decision callback only after successful collection,
then validates and returns {payload, json, bytes, digest} from encodeEvidenceV2.
decide returns the documented price/event decision object. Collection failures
reject the call; they do not invent a market outcome. Adapters and decision policy
are trusted configuration and must be reviewed before use.

This API produces canonical v2 evidence for subsequent persistence/settlement
integration. It does not activate the legacy worker or submit transactions; that
integration belongs to the separate v2 settlement work. Offline regressions cover
both price and event collection through encoding and parsing without live requests.
