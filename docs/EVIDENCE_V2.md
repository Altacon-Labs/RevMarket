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

Every `revmarket.evidence.v2` object must contain **exactly** these 10 top-level properties. Unknown fields at the top level or inside any nested object are rejected with `UNKNOWN_FIELD`.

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
| `id` | `string` | Non-empty well-formed string (`1..=128` chars), unique across `sources` |
| `observedAt` | `integer` | Positive safe integer UTC Unix seconds within `[observationWindow.startAt, observationWindow.endAt]` |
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
| `valid-price.json` | Valid canonical v2 price package (`1018` bytes, SHA-256 `d5b8fff255a18b1f1a005b7bf16efb3ea75aa080a3fd4c9d53920290b46231c6`) |
| `valid-event.json` | Valid canonical v2 event package with `marketId: null` (`881` bytes, SHA-256 `c3a917f5d546ce1b2095ca7adea0b47ec4397613976af11ea9bcf8e78add4a55`) |
| `malformed.json` | Invalid JSON syntax (`MALFORMED_JSON`) |
| `missing-source.json` | Empty `sources` array (`MISSING_SOURCE`) |
| `unsupported-version.json` | Unsupported `version: 3` (`UNSUPPORTED_VERSION`) |
| `unknown-field.json` | Unexpected top-level key (`UNKNOWN_FIELD`) |
