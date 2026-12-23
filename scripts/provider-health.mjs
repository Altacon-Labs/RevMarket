// Operator command: probe each configured price and event provider separately.
// Usage: npm run providers:health -- [--asset BTC|ETH|XLM] [--market <id>]
// It never settles markets or writes evidence; its output is not market evidence.
import { parseArgs } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ASSETS, checkProviderHealth, createHealthStore } from '../service/provider-health.mjs';
import { eventSourceUrls } from '../service/providers.mjs';

const usage = 'Usage: npm run providers:health -- [--asset BTC|ETH|XLM] [--market <id>]\n'
  + 'Event providers come from EVENT_SOURCE_URLS and are checked only with --market. One run per 60 seconds.';
const defaultDb = fileURLToPath(new URL('../service/provider-health.sqlite', import.meta.url));

class UsageError extends Error {}

function parseOptions(argv) {
  let values;
  try {
    ({ values } = parseArgs({ args: argv, strict: true, allowPositionals: false, options: { asset: { type: 'string' }, market: { type: 'string' }, help: { type: 'boolean', short: 'h' } } }));
  } catch (error) {
    throw new UsageError(error.message);
  }
  if (values.help) return { help: true };
  if (values.asset !== undefined && !ASSETS.includes(values.asset)) throw new UsageError('--asset must be BTC, ETH or XLM');
  let marketId;
  if (values.market !== undefined) {
    if (!/^(0|[1-9]\d*)$/.test(values.market) || Number(values.market) > 0xffffffff) throw new UsageError('--market must be an unsigned 32-bit integer');
    marketId = Number(values.market);
  }
  return { assets: values.asset ? [values.asset] : ASSETS, marketId };
}

function parseEventEndpoints(raw) {
  // The configured value is never echoed: a URL may carry a token.
  const invalid = () => new UsageError('Invalid EVENT_SOURCE_URLS: expected a JSON array of 2-5 HTTPS URLs on distinct hosts, without credentials');
  let endpoints;
  try { endpoints = JSON.parse(raw || '[]'); } catch { throw invalid(); }
  if (!Array.isArray(endpoints) || endpoints.some(x => typeof x !== 'string')) throw invalid();
  if (endpoints.length) {
    try { eventSourceUrls(endpoints); } catch { throw invalid(); }
  }
  return endpoints;
}

const defaultWrite = (text, stream = 'stdout') => process[stream].write(text);

// Returns the exit code: 0 all ok or skipped, 1 a provider failed, 2 invalid input or rate limited.
export async function runProviderHealth({ argv = [], env = {}, fetcher = fetch, clock = () => Date.now(), write = defaultWrite } = {}) {
  let options;
  let eventEndpoints;
  try {
    options = parseOptions(argv);
    if (options.help) {
      write(`${usage}\n`);
      return 0;
    }
    eventEndpoints = parseEventEndpoints(env.EVENT_SOURCE_URLS);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    write(`providers:health failed [USAGE]: ${error.message}\n${usage}\n`, 'stderr');
    return 2;
  }
  let store;
  let turn;
  try {
    store = createHealthStore(env.PROVIDER_HEALTH_DB_PATH || defaultDb);
    turn = store.reserve(Math.floor(clock() / 1000));
  } catch {
    store?.close();
    write('providers:health failed [STORE]: cannot open or lock the health database (PROVIDER_HEALTH_DB_PATH)\n', 'stderr');
    return 2;
  }
  try {
    if (!turn.allowed) {
      write(`providers:health failed [RATE_LIMITED]: retry after ${turn.retryAfterSeconds} seconds\n`, 'stderr');
      return 2;
    }
    const checked = await checkProviderHealth({ assets: options.assets, eventEndpoints, marketId: options.marketId, fetcher, clock });
    const results = store.record(checked);
    write(`${JSON.stringify({ checkedAt: Math.floor(clock() / 1000), notEvidence: true, results }, null, 2)}\n`);
    return results.every(row => row.status === 'ok' || row.status === 'skipped') ? 0 : 1;
  } finally {
    store.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await runProviderHealth({ argv: process.argv.slice(2), env: process.env });
}
