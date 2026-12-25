import { priceUnits } from '../shared/amount.mjs';
export async function getJson(url, fetcher = fetch) {
  const r = await fetcher(url, {signal: AbortSignal.timeout(8000), redirect:'error', headers:{Accept:'application/json'}});
  if (!r.ok) throw Object.assign(new Error(`Evidence provider HTTP ${r.status}`), {code:'HTTP_ERROR', status:r.status});
  const text = await r.text();
  if (text.length > 100_000) throw Object.assign(new Error('Evidence response too large'), {code:'RESPONSE_TOO_LARGE'});
  return JSON.parse(text);
}
export function priceSources(asset) {
  if (!['BTC','ETH','XLM'].includes(asset)) throw new Error('Unsupported asset');
  const kraken = {BTC:'XXBTZUSD',ETH:'XETHZUSD',XLM:'XXLMZUSD'}[asset];
  return [
    ['coinbase', `https://api.coinbase.com/v2/prices/${asset}-USD/spot`, x=>x.data.amount],
    ['kraken', `https://api.kraken.com/0/public/Ticker?pair=${kraken}`, x=>Object.values(x.result)[0].c[0]],
    ['bitstamp', `https://www.bitstamp.net/api/v2/ticker/${asset.toLowerCase()}usd/`, x=>x.last],
  ].map(([source,url,extract]) => ({source, url, extract}));
}
// Sampling policy: USD spot observed immediately after close, not a historical closing price.
// Receipt timestamps are operator observations, not provider attestations.
export async function priceObservations(asset, fetcher = fetch, clock = () => Math.floor(Date.now()/1000)) {
  return Promise.all(priceSources(asset).map(async ({source,url,extract}) => {
    const body = await getJson(url, fetcher);
    return {source, url, price:priceUnits(String(extract(body))).toString(), observedAt:clock()};
  }));
}
export function eventSourceUrls(endpoints) {
  if (endpoints.length < 2 || endpoints.length > 5) throw new Error('Configure 2–5 event evidence providers');
  const urls = endpoints.map(s => new URL(s));
  if (urls.some(u=>u.protocol !== 'https:' || u.username || u.password) || new Set(urls.map(u=>u.hostname)).size !== urls.length) throw new Error('Distinct HTTPS evidence hosts required');
  return urls;
}
export async function eventObservations(endpoints, id, fetcher = fetch) {
  return Promise.all(eventSourceUrls(endpoints).map(async url=> {
    url.searchParams.set('marketId', String(id));
    return {...await getJson(url, fetcher), source:url.hostname};
  }));
}
