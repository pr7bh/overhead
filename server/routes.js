// Likely routes from adsbdb, looked up only when a plane is selected. Cached in memory
// for 24 h and never written to disk: the route data may not be copied into other
// databases (see README).
import { parseRoute } from './normalize.js';
import { getJson } from './upstream.js';

const DAY_MS = 86_400_000;
const MAX_ENTRIES = 2000;
const MIN_SPACING_MS = 1000;
const MAX_WAITING = 5;
export const ROUTE_DAILY_BUDGET = 1000; // none is published; this is our own limit
const ID = 'adsbdb';

export function createRoutes({ ledger, request = getJson, now = Date.now, log = () => {}, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const cache = new Map();
  const pending = new Map();
  let chain = Promise.resolve();

  async function lookup(callsign) {
    const e = ledger.get(ID);
    if (e.blockedUntil > now() || !ledger.canSpend(ID, 1, ROUTE_DAILY_BUDGET)) return { status: 'unavailable' };
    const wait = e.lastRequestAt + MIN_SPACING_MS - now();
    if (wait > 0) await sleep(wait);
    ledger.spend(ID, 1);
    try {
      const res = await request(`https://api.adsbdb.com/v0/callsign/${encodeURIComponent(callsign)}`, { now, okStatuses: [200, 404] });
      ledger.succeeded(ID);
      const route = res.status === 200 ? parseRoute(res.body) : null;
      const value = route ? { status: 'found', route } : { status: 'none' };
      cache.delete(callsign);
      cache.set(callsign, { at: now(), value });
      if (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value);
      return value;
    } catch (err) {
      const n = ledger.get(ID).failures;
      const wait = Math.min(DAY_MS, Math.max(Math.min(30 * 60_000, 10_000 * 2 ** n), err.retryAfterMs ?? 0));
      ledger.failed(ID, now() + wait);
      log(`adsbdb: ${err.message}`);
      return { status: 'unavailable' };
    }
  }

  return {
    async get(callsign) {
      const hit = cache.get(callsign);
      if (hit && now() - hit.at < DAY_MS) return hit.value;
      if (pending.has(callsign)) return pending.get(callsign);
      if (pending.size >= MAX_WAITING) return { status: 'unavailable' };
      const job = chain.then(() => lookup(callsign)).finally(() => pending.delete(callsign));
      chain = job.catch(() => {});
      pending.set(callsign, job);
      return job;
    },
  };
}
