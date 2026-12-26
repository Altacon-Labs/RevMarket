// Operator health check for the configured price and event providers.
// It probes each adapter separately and reports only status, host and timing: never prices,
// outcomes, URL paths, query parameters or response bodies. Its output is not market evidence.
import { DatabaseSync } from 'node:sqlite';
import { priceUnits } from '../shared/amount.mjs';
import { getJson, priceSources, eventSourceUrls } from './providers.mjs';

export const ASSETS = ['BTC', 'ETH', 'XLM'];
export const HEALTH_INTERVAL_SECONDS = 60;
const FAILURES = new Set(['timeout', 'outage', 'malformed_response']);

class ShapeError extends Error {}

function shape(condition, message) {
  if (!condition) throw new ShapeError(message);
}

function checkPrice(extract, body) {
  priceUnits(String(extract(body)));
}

function checkEvent(marketId, body) {
  shape(body !== null && typeof body === 'object' && !Array.isArray(body), 'object expected');
  shape(body.marketId === marketId, 'marketId mismatch');
  shape(typeof body.questionHash === 'string' && /^[0-9a-fA-F]{64}$/.test(body.questionHash), 'questionHash');
  shape(body.outcome === 0 || body.outcome === 1, 'outcome');
  shape(Number.isInteger(body.confidence) && body.confidence >= 0 && body.confidence <= 10000, 'confidence');
  shape(Number.isInteger(body.observedAt) && body.observedAt > 0, 'observedAt');
  let evidenceUrl;
  try { evidenceUrl = new URL(body.evidenceUrl); } catch { evidenceUrl = undefined; }
  shape(typeof body.evidenceUrl === 'string' && evidenceUrl?.protocol === 'https:', 'evidenceUrl');
}

function isTimeout(error) {
  return ['TimeoutError', 'AbortError'].includes(error?.name) || ['TimeoutError', 'AbortError'].includes(error?.cause?.name);
}

// Errors raised while fetching or parsing; shape errors are classified by the caller.
function fetchStatus(error) {
  if (isTimeout(error)) return 'timeout';
  if (error?.code === 'RESPONSE_TOO_LARGE' || error instanceof SyntaxError) return 'malformed_response';
  return 'outage';
}

async function probe({ adapter, kind, url, validate, fetcher, clock }) {
  const started = clock();
  let httpStatus;
  const tracked = async (target, options) => {
    const response = await fetcher(target, options);
    if (Number.isInteger(response?.status)) httpStatus = response.status;
    return response;
  };
  let status = 'ok';
  try {
    const body = await getJson(url, tracked);
    try { validate(body); } catch { status = 'malformed_response'; }
  } catch (error) {
    status = fetchStatus(error);
    // Keep the status when a full response arrived (HTTP error or unusable body); drop it when
    // the transfer itself failed, where a 200 seen before the failure would mislead.
    if (error?.code === 'HTTP_ERROR' && Number.isInteger(error.status)) httpStatus = error.status;
    else if (status !== 'malformed_response') httpStatus = undefined;
  }
  const finished = clock();
  const row = { adapter, kind, host: new URL(url).hostname, status, checkedAt: Math.floor(finished / 1000), latencyMs: Math.max(0, Math.round(finished - started)) };
  if (httpStatus !== undefined) row.httpStatus = httpStatus;
  return row;
}

// clock returns milliseconds since the epoch. Rows come back in a stable order:
// assets in ASSETS order, each with coinbase, kraken, bitstamp, then events in configured order.
export async function checkProviderHealth({ assets = ASSETS, eventEndpoints = [], marketId, fetcher = fetch, clock = () => Date.now() } = {}) {
  const selected = ASSETS.filter(asset => assets.includes(asset));
  for (const asset of assets) priceSources(asset);
  const jobs = [];
  for (const asset of selected) {
    for (const { source, url, extract } of priceSources(asset)) {
      const adapter = `${source}:${asset}`;
      jobs.push({ adapter, kind: 'price', host: new URL(url).hostname, run: () => probe({ adapter, kind: 'price', url, validate: body => checkPrice(extract, body), fetcher, clock }) });
    }
  }
  const urls = eventEndpoints.length ? eventSourceUrls(eventEndpoints) : [];
  for (const url of urls) {
    const job = { adapter: url.hostname, kind: 'event', host: url.hostname };
    if (marketId === undefined) {
      jobs.push({ ...job, run: async () => ({ ...job, status: 'skipped', checkedAt: Math.floor(clock() / 1000), latencyMs: 0 }) });
      continue;
    }
    url.searchParams.set('marketId', String(marketId));
    jobs.push({ ...job, run: () => probe({ ...job, url, validate: body => checkEvent(marketId, body), fetcher, clock }) });
  }
  const settled = await Promise.allSettled(jobs.map(job => job.run()));
  // probe does not reject; if it ever did, report an outage without the error message.
  return settled.map((result, i) => {
    if (result.status === 'fulfilled') return result.value;
    const { adapter, kind, host } = jobs[i];
    return { adapter, kind, host, status: 'outage', checkedAt: Math.floor(clock() / 1000), latencyMs: 0 };
  });
}

// Rate limit and last known state per adapter, shared by every process that opens the same file.
export function createHealthStore(path) {
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA busy_timeout=3000;');
    if (path !== ':memory:') db.exec('PRAGMA journal_mode=WAL;');
    db.exec(`CREATE TABLE IF NOT EXISTS health_runs (id INTEGER PRIMARY KEY CHECK (id = 1), last_run INTEGER NOT NULL)`);
    db.exec(`CREATE TABLE IF NOT EXISTS adapter_status (adapter TEXT PRIMARY KEY, status TEXT NOT NULL, checked_at INTEGER NOT NULL)`);
  } catch (error) {
    db.close();
    throw error;
  }
  const transaction = fn => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const value = fn();
      db.exec('COMMIT');
      return value;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  };
  return {
    // Reserves the turn before any provider is contacted. nowSeconds is unix seconds.
    reserve(nowSeconds) {
      return transaction(() => {
        const last = db.prepare('SELECT last_run FROM health_runs WHERE id = 1').get()?.last_run;
        if (last !== undefined && nowSeconds < last) {
          // The clock went back: restart the window from now so the wait never exceeds the interval.
          db.prepare('UPDATE health_runs SET last_run = ? WHERE id = 1').run(nowSeconds);
          return { allowed: false, retryAfterSeconds: HEALTH_INTERVAL_SECONDS };
        }
        if (last !== undefined && nowSeconds - last < HEALTH_INTERVAL_SECONDS) {
          return { allowed: false, retryAfterSeconds: HEALTH_INTERVAL_SECONDS - (nowSeconds - last) };
        }
        db.prepare('INSERT INTO health_runs (id, last_run) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET last_run = excluded.last_run').run(nowSeconds);
        return { allowed: true };
      });
    },
    // Stores the latest status per adapter and marks rows that recovered from a failure.
    record(results) {
      return transaction(() => {
        const get = db.prepare('SELECT status FROM adapter_status WHERE adapter = ?');
        const put = db.prepare('INSERT INTO adapter_status (adapter, status, checked_at) VALUES (?, ?, ?) ON CONFLICT(adapter) DO UPDATE SET status = excluded.status, checked_at = excluded.checked_at');
        return results.map(row => {
          if (row.status === 'skipped') return row;
          const previous = get.get(row.adapter)?.status;
          put.run(row.adapter, row.status, row.checkedAt);
          return row.status === 'ok' && FAILURES.has(previous) ? { ...row, recovered: true } : row;
        });
      });
    },
    close() {
      db.close();
    },
  };
}
