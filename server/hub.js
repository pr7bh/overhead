// Demand-driven shared cache. Upstream requests only ever happen while answering a
// browser request, so when no tab is visible nothing is polled. Spacing is enforced
// per source for the whole process, so extra tabs never add requests.
import { distanceNm } from '../public/js/lib/geo.js';
import { roundCoord } from '../public/js/lib/validate.js';
import { ParseError } from './normalize.js';
import { backoffMs, SOURCES } from './sources.js';
import { nextUtcMidnight } from './ledger.js';
import { getJson, UpstreamError } from './upstream.js';

const DEMAND_TTL_MS = 15_000;
const SNAPSHOT_TTL_MS = 10 * 60_000;
const MAX_AREAS = 32;

const areaKey = (a) => `${a.lat.toFixed(2)},${a.lon.toFixed(2)}`;

export function createHub({ ledger, sources = SOURCES, request = getJson, now = Date.now, log = () => {} }) {
  const demands = new Map(); // "lat,lon" -> Map(radius -> last seen)
  const snapshots = new Map(); // "lat,lon" -> snapshot
  const lastErrors = new Map();
  let inFlight = null;
  let version = now(); // starts high so a restart never reuses a version a tab has seen
  let lastSourceId = null;

  function noteDemand(area) {
    const t = now();
    const key = areaKey(area);
    if (!demands.has(key)) demands.set(key, new Map());
    demands.get(key).set(area.radius, t);
    for (const [k, radii] of demands) {
      for (const [r, seen] of radii) if (t - seen > DEMAND_TTL_MS) radii.delete(r);
      if (!radii.size) demands.delete(k);
    }
    for (const [k, s] of snapshots) if (t - s.fetchedAt > SNAPSHOT_TTL_MS) snapshots.delete(k);
    while (snapshots.size > MAX_AREAS) snapshots.delete(snapshots.keys().next().value);
  }

  /** The active area whose data is oldest, at the largest radius any tab wants. */
  function nextArea() {
    let best = null;
    for (const [key, radii] of demands) {
      const [lat, lon] = key.split(',').map(Number);
      const area = { lat: lat + 0, lon: lon + 0, radius: Math.max(...radii.keys()) };
      const at = findSnapshot(area)?.fetchedAt ?? 0;
      if (!best || at < best.at) best = { area, at };
    }
    return best?.area ?? null;
  }

  function findSnapshot(area) {
    let best = null;
    for (const s of snapshots.values()) {
      const covers = distanceNm(s.area.lat, s.area.lon, area.lat, area.lon) + area.radius <= s.area.radius + 1e-6;
      if (covers && (!best || s.fetchedAt > best.fetchedAt)) best = s;
    }
    // A smaller circle on the same centre is better than nothing until the next update.
    return best ?? snapshots.get(areaKey(area)) ?? null;
  }

  function availability(source, area) {
    const e = ledger.get(source.id);
    if (e.blockedUntil > now()) return { status: 'backoff', at: e.blockedUntil };
    if (!ledger.canSpend(source.id, source.cost(area), source.dailyBudget)) return { status: 'budget', at: nextUtcMidnight(now()) };
    const due = e.lastRequestAt ? e.lastRequestAt + (source.paceMs ? source.paceMs(e) : source.minIntervalMs) : 0;
    return due > now() ? { status: 'waiting', at: due } : { status: 'ready', at: now() };
  }

  /** First usable source in order of preference, or when to look again. */
  function pick(area) {
    let retryAt = Infinity;
    for (const source of sources) {
      const a = availability(source, area);
      if (a.status === 'ready') return { source };
      if (a.status === 'waiting') return { waitUntil: Math.min(a.at, retryAt) };
      retryAt = Math.min(retryAt, a.at);
    }
    return { down: true, waitUntil: retryAt };
  }

  function noteHeaders(source, headers) {
    if (!headers) return;
    const { remaining, limit } = source.remaining(headers);
    ledger.reportRemaining(source.id, remaining ?? NaN, limit ?? NaN);
  }

  async function fetchFrom(source, area) {
    ledger.spend(source.id, source.cost(area));
    try {
      const res = await request(source.url(area), { now });
      noteHeaders(source, res.headers);
      const serverDate = Date.parse(res.headers?.get('date') ?? '');
      let aircraft;
      try {
        aircraft = source.parse(res.body, { receivedAt: res.receivedAt, serverDate });
      } catch (err) {
        throw err instanceof ParseError ? new UpstreamError('bad-data') : err;
      }
      ledger.succeeded(source.id);
      lastErrors.delete(source.id);
      snapshots.delete(areaKey(area)); // re-insert so Map order stays oldest first
      snapshots.set(areaKey(area), { version: ++version, area, source, fetchedAt: res.receivedAt, aircraft });
      if (lastSourceId !== source.id) log(`aircraft data now from ${source.name}`);
      lastSourceId = source.id;
      return true;
    } catch (raw) {
      const err = raw instanceof UpstreamError ? raw : new UpstreamError('internal');
      noteHeaders(source, err.headers);
      const wait = backoffMs(source, err, ledger.get(source.id).failures + 1);
      ledger.failed(source.id, now() + wait);
      lastErrors.set(source.id, err.message);
      log(`${source.name}: ${err.message}, next try in ${Math.round(wait / 1000)} s`);
      return false;
    }
  }

  async function refresh() {
    for (let i = 0; i < sources.length; i += 1) {
      const area = nextArea();
      if (!area) return;
      const { source } = pick(area);
      if (!source || (await fetchFrom(source, area))) return;
    }
  }

  function maybeRefresh(area) {
    if (inFlight || !pick(nextArea() ?? area).source) return;
    inFlight = refresh().finally(() => { inFlight = null; });
  }

  function view(area, knownVersion) {
    const t = now();
    const snap = findSnapshot(area);
    const next = pick(area);
    const down = Boolean(next.down) && !inFlight;
    const state = snap ? 'ok' : inFlight ? 'loading' : down ? 'down' : 'waiting';
    const unchanged = Boolean(snap) && snap.version === knownVersion;
    return {
      now: t,
      state,
      allDown: down,
      refreshing: Boolean(inFlight),
      nextRefreshAt: inFlight || next.source ? t : next.waitUntil,
      version: snap?.version ?? 0,
      fetchedAt: snap?.fetchedAt ?? null,
      source: snap ? { id: snap.source.id, name: snap.source.name, home: snap.source.home } : null,
      aircraft: snap && !unchanged ? snap.aircraft : null,
      sources: sources.map((s) => {
        const e = ledger.get(s.id);
        const a = availability(s, area);
        return {
          id: s.id, name: s.name, home: s.home, status: a.status, retryAt: a.status === 'ready' ? null : a.at,
          remaining: e.remaining, limit: e.limit, lastError: lastErrors.get(s.id) ?? null,
        };
      }),
    };
  }

  return {
    /** Records that a visible tab wants this area and returns what we have now. */
    query(rawArea, knownVersion = 0) {
      const area = { lat: roundCoord(rawArea.lat), lon: roundCoord(rawArea.lon), radius: rawArea.radius };
      noteDemand(area);
      maybeRefresh(area);
      return view(area, knownVersion);
    },
    /** Resolves when the current upstream request, if any, has finished. */
    settled: () => inFlight ?? Promise.resolve(),
  };
}
