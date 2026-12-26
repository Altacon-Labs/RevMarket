/**
 * Static tour steps covering market lifecycle, pooled payouts, settlement,
 * and evidence verification.
 *
 * All examples are illustrative and cannot initiate transactions.
 * Amounts and addresses are labelled fixtures; they are not real-fund values.
 */

export const TOUR_STORAGE_KEY = 'revmarket.tour-seen';

/** Total number of tour steps. Used for navigation boundary checks. */
export const TOUR_STEP_COUNT = 4;

/**
 * Returns the step definition for a given 0-based index.
 * Returns null for out-of-range indices so callers can guard explicitly.
 *
 * @param {number} index
 * @returns {{ id: string, topic: string, title: string, body: string, example: { label: string, rows: Array<{key: string, value: string}> } } | null}
 */
export function getTourStep(index) {
  return TOUR_STEPS[index] ?? null;
}

/**
 * Returns whether the tour has been marked as seen in localStorage.
 * Returns false if localStorage is unavailable.
 *
 * @returns {boolean}
 */
export function isTourSeen() {
  try {
    return localStorage.getItem(TOUR_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

/**
 * Marks the tour as seen in localStorage.
 * Silently ignores storage errors.
 */
export function markTourSeen() {
  try {
    localStorage.setItem(TOUR_STORAGE_KEY, 'true');
  } catch {
    // Quota exceeded or private browsing — user can still skip inline.
  }
}

/**
 * Clears the tour-seen flag so the user can revisit the tour.
 * Silently ignores storage errors.
 */
export function clearTourSeen() {
  try {
    localStorage.removeItem(TOUR_STORAGE_KEY);
  } catch {}
}

const TOUR_STEPS = [
  {
    id: 'lifecycle',
    topic: 'MARKET LIFECYCLE',
    title: 'How a market moves from open to settled',
    body: `A market starts Open: anyone can predict YES or NO and escrow test XLM into the pool.
When the closing time passes, trading stops and an authorized resolver can request resolution.
After the resolver submits the outcome and evidence, the market moves to Settled and winners can claim.
If the resolution deadline expires without a valid settlement, the market becomes Refundable and all stakers can recover their stake.`,
    example: {
      label: 'Example · Market #42 state transitions (illustrative fixture)',
      rows: [
        {key: 'Status',       value: 'Open → Closed → Resolution requested → Settled'},
        {key: 'Created at',   value: '2025-01-10 09:00 UTC (fixture)'},
        {key: 'Closes at',    value: '2025-01-17 09:00 UTC (fixture)'},
        {key: 'Deadline',     value: '2025-01-19 09:00 UTC (fixture)'},
        {key: 'Outcome',      value: 'YES (fixture)'},
        {key: 'Note',         value: 'Fixture values only — not a real market or real funds.'},
      ],
    },
  },
  {
    id: 'pooled-payouts',
    topic: 'POOLED PAYOUTS',
    title: 'How payout is calculated from the pool',
    body: `RevMarket uses a proportional settlement model. Stakers on the winning side share the entire pool — both YES and NO contributions — in proportion to their stake within the winning pool.
Your estimated payout is: your stake × (total pool after your stake) ÷ (winning pool after your stake).
Integer arithmetic floors the result. The contract replicates this formula exactly, so the estimator on the market page should match your on-chain payout.`,
    example: {
      label: 'Example · Payout walkthrough (illustrative fixture, 7-decimal XLM base units)',
      rows: [
        {key: 'YES pool before stake',  value: '2 845.0 XLM  (28 450 000 000 units)'},
        {key: 'NO pool',                value: '1 420.0 XLM  (14 200 000 000 units)'},
        {key: 'Your stake (YES)',        value: '    10.0 XLM  (100 000 000 units)'},
        {key: 'YES pool after stake',   value: '2 855.0 XLM  (28 550 000 000 units)'},
        {key: 'Total pool after stake', value: '4 275.0 XLM  (42 750 000 000 units)'},
        {key: 'Estimated payout',       value: '10 × 4 275 / 2 855 ≈ 14.98 XLM (integer floor)'},
        {key: 'Note',                   value: 'Fixture values only — not a real market or real funds.'},
      ],
    },
  },
  {
    id: 'settlement',
    topic: 'SETTLEMENT',
    title: 'How outcome and evidence reach the contract',
    body: `Settlement requires the resolver (the wallet address stored when the market was created) to submit an outcome (YES = 0, NO = 1) and a SHA-256 digest of the evidence file.
The contract checks that the caller is the resolver, that the market is in state 1 (resolution requested), and that the submission falls within the resolution window.
Price markets use the first observable post-close candle; event markets require a reviewer-approved off-chain decision. Neither path requires a wallet connection in this tour.`,
    example: {
      label: 'Example · Settlement record (illustrative fixture)',
      rows: [
        {key: 'Market',         value: '#42 "Will XLM be above $0.35 at weekly settlement?" (fixture)'},
        {key: 'Resolver',       value: 'GC…FIXTURE (truncated — not a real address)'},
        {key: 'Outcome',        value: 'YES (outcome = 0)'},
        {key: 'Confidence',     value: '90.00% (9000 / 10000 basis points)'},
        {key: 'On-chain digest','value': '7a52df7e…360051 (SHA-256 of the evidence JSON)'},
        {key: 'Settled at',     value: '2025-01-18 11:42 UTC (fixture)'},
        {key: 'Note',           value: 'Fixture values only — not a real settlement or real funds.'},
      ],
    },
  },
  {
    id: 'evidence-verification',
    topic: 'EVIDENCE VERIFICATION',
    title: 'How to verify the evidence file locally',
    body: `The resolver exports a version-1 JSON evidence file and its SHA-256 is committed on chain as part of settlement.
To verify: open the market's detail page, go to the Settlement Evidence section, and select the exported file. The file is read in your browser using WebCrypto — it is never uploaded, fetched, or opened automatically.
A passing verification confirms: (1) the file hashes to the recorded digest; (2) the file's contract ID, market ID, question, and close time match this market. It does not independently verify the resolution decision itself.`,
    example: {
      label: 'Example · Evidence file structure (illustrative v1 shape)',
      rows: [
        {key: 'version',         value: '1'},
        {key: 'contractId',      value: 'CC…FIXTURE (Stellar contract address)'},
        {key: 'marketId',        value: '42'},
        {key: 'question',        value: '"Will XLM be above $0.35 at weekly settlement?" (fixture)'},
        {key: 'closesAt',        value: '1737104400 (Unix seconds, fixture)'},
        {key: 'observations',    value: '[{ source: "coinbase", price: "0.3612", … }] (array, fixture)'},
        {key: 'decision',        value: '"3612000" (price decision as decimal string, fixture)'},
        {key: 'Note',            value: 'Fixture values only — not real evidence or real data.'},
      ],
    },
  },
];
