// Wind, rain and cloud from NOAA's GFS model. Worldwide files are fetched, so no location
// is ever sent, and only when a visible tab asks for that field.
import { forecastField, windLevel } from '../public/js/lib/fields.js';
import { SCALE } from '../public/js/lib/grid.js';
import { decodeGrib2 } from './grib2.js';
import { ParseError } from './normalize.js';
import { getBytes, UpstreamError } from './upstream.js';

const HOUR = 3_600_000;
const RUN = 6 * HOUR;
const PUBLISH_DELAY = 3.6 * HOUR; // runs appear roughly 3.5 to 5 hours after their time
const MISSING_RETRY = 15 * 60_000;
const FILE_TIMEOUT = 25_000; // about 2 MB, so longer than for the small flight-data answers
const MAX_FILE = 4 * 1024 * 1024;
const MAX_FIELDS = 9;
export const FORECAST_DAILY_BUDGET = 400; // none is published; this is our own limit
const ID = 'noaa';
// The same public files in two places.
const HOSTS = ['https://noaa-gfs-bdp-pds.s3.amazonaws.com', 'https://storage.googleapis.com/global-forecast-system'];

const two = (n) => String(n).padStart(2, '0');
export function gfsPath(run, hour) {
  const d = new Date(run);
  const day = `${d.getUTCFullYear()}${two(d.getUTCMonth() + 1)}${two(d.getUTCDate())}`;
  const hh = two(d.getUTCHours());
  return `gfs.${day}/${hh}/atmos/gfs.t${hh}z.pgrb2.0p25.f${String(hour).padStart(3, '0')}`;
}

const MM_PER_HOUR = 3600; // from kilograms per square metre per second
const MAX_MM = 300;

// Each field lists the messages it needs; neighbours in the file share one download.
const windParts = (l) => ['UGRD', 'VGRD'].map((name, i) => ({
  name, level: l.grib, category: 2, parameter: 2 + i, levelType: l.levelType, levelValue: l.level, scale: SCALE, min: -200, max: 200,
}));
const FIELDS = {
  rain: [
    { name: 'PRATE', level: 'surface', category: 1, parameter: 7, levelType: 1, levelValue: 0, factor: MM_PER_HOUR, scale: SCALE, min: 0, max: MAX_MM, clamp: true },
    { name: 'CSNOW', level: 'surface', category: 1, parameter: 195, levelType: 1, levelValue: 0, scale: 100, min: 0, max: 1 },
  ],
  cloud: [{ name: 'TCDC', level: 'entire atmosphere', category: 6, parameter: 1, levelType: 10, levelValue: 0, scale: SCALE, min: 0, max: 100 }],
};
export const partsOf = (id) => FIELDS[id] ?? (forecastField(id) ? windParts(windLevel(id.slice(5))) : null);

/** Byte ranges for the wanted messages. Only moments in time, never averages. */
export function byteRanges(index, parts) {
  const lines = index.split('\n').map((l) => l.split(':')).filter((p) => p.length > 5);
  const found = parts.map((part) => {
    const i = lines.findIndex((p) => p[3] === part.name && p[4] === part.level && /^(\d+ hour fcst|anl)$/.test(p[5]));
    if (i < 0 || !lines[i + 1]) throw new ParseError('index');
    const start = Number(lines[i][1]);
    const end = Number(lines[i + 1][1]) - 1;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start) throw new ParseError('index range');
    return { start, end };
  }).sort((a, b) => a.start - b.start);
  const ranges = [];
  for (const r of found) {
    const last = ranges.at(-1);
    if (last && r.start === last.end + 1) last.end = r.end;
    else ranges.push({ ...r });
  }
  if (ranges.some((r) => r.end - r.start > MAX_FILE)) throw new ParseError('index range');
  return ranges;
}

/** Checks that the download holds what was asked for, and packs it for the browser. */
export function packField(buf, id, { validTime, global = true }) {
  const messages = decodeGrib2(buf);
  const parts = partsOf(id);
  const picked = parts.map((p) => messages.find((m) => m.discipline === 0 && m.template === 0 && m.category === p.category
    && m.parameter === p.parameter && m.levelType === p.levelType && m.level === p.levelValue));
  const g = picked[0]?.grid;
  if (!g || picked.some((m) => !m || m.grid.nx !== g.nx || m.grid.ny !== g.ny)) throw new ParseError('forecast fields');
  if (global && (Math.abs(g.nx * g.dLon - 360) > 1e-6 || g.lat0 !== 90)) throw new ParseError('forecast grid');
  const n = g.nx * g.ny;
  const head = { id, validTime, runTime: picked[0].runTime, parts: parts.length, nx: g.nx, ny: g.ny, lat0: g.lat0, lon0: g.lon0, dLat: g.dLat, dLon: g.dLon };
  let json = JSON.stringify(head);
  json += ' '.repeat((4 - (Buffer.byteLength(json) % 4)) % 4); // keeps the numbers aligned
  const out = Buffer.alloc(4 + json.length + n * 2 * parts.length);
  out.writeUInt32LE(json.length, 0);
  out.write(json, 4, 'latin1');
  let at = 4 + json.length;
  parts.forEach((p, k) => {
    for (let i = 0; i < n; i += 1, at += 2) {
      let x = picked[k].values[i] * (p.factor ?? 1);
      if (p.clamp && x > p.max) x = p.max;
      if (!(x >= p.min - 0.01 && x <= p.max + 0.01)) throw new ParseError('forecast value');
      out.writeInt16LE(Math.round(x * p.scale), at);
    }
  });
  return out;
}

export function createForecast({ ledger, request = getBytes, pack = packField, now = Date.now, log = () => {} }) {
  const cache = new Map(); // field id -> { validTime, body }
  const missing = new Map(); // path -> when to look again
  const indexes = new Map(); // path -> index text
  let chain = Promise.resolve();
  const pending = new Map();

  const ready = () => ledger.get(ID).blockedUntil <= now() && ledger.canSpend(ID, 3, FORECAST_DAILY_BUDGET);
  const spend = () => ledger.spend(ID, 1);

  /** Tries both hosts; a missing file is an answer, not a failure. */
  async function fetchEither(path, options) {
    let last;
    for (const host of HOSTS) {
      spend();
      try {
        return await request(`${host}/${path}`, { now, ...options });
      } catch (err) {
        if (err.status === 404) throw err;
        last = err;
      }
    }
    throw last;
  }

  async function load(id, validTime) {
    let run = Math.floor((now() - PUBLISH_DELAY) / RUN) * RUN;
    for (let i = 0; i < 3; i += 1, run -= RUN) {
      const path = gfsPath(run, (validTime - run) / HOUR);
      if ((missing.get(path) ?? 0) > now()) continue;
      try {
        if (!indexes.has(path)) {
          const { body } = await fetchEither(`${path}.idx`, { maxBytes: 512 * 1024 });
          indexes.set(path, body.toString('utf8'));
          while (indexes.size > 6) indexes.delete(indexes.keys().next().value);
        }
        const pieces = [];
        for (const { start, end } of byteRanges(indexes.get(path), partsOf(id))) {
          const { body } = await fetchEither(path, {
            headers: { Range: `bytes=${start}-${end}` }, okStatuses: [206], maxBytes: MAX_FILE, timeoutMs: FILE_TIMEOUT,
          });
          if (body.length !== end - start + 1) throw new ParseError('short file');
          pieces.push(body);
        }
        return pack(Buffer.concat(pieces), id, { validTime });
      } catch (err) {
        if (err.status !== 404 && err.status !== 403) throw err;
        missing.set(path, now() + MISSING_RETRY);
        while (missing.size > 20) missing.delete(missing.keys().next().value);
      }
    }
    throw new UpstreamError('not-published');
  }

  async function refresh(id, validTime) {
    if (!ready()) return;
    try {
      const body = await load(id, validTime);
      cache.delete(id);
      cache.set(id, { validTime, body });
      while (cache.size > MAX_FIELDS) cache.delete(cache.keys().next().value);
      ledger.succeeded(ID);
    } catch (err) {
      const wait = Math.max(Math.min(30 * 60_000, 60_000 * 2 ** ledger.get(ID).failures), err.retryAfterMs ?? 0);
      ledger.failed(ID, now() + Math.min(wait, 24 * HOUR));
      log(`forecast: ${err instanceof ParseError ? 'bad-data' : err.message}, next try in ${Math.round(wait / 1000)} s`);
    }
  }

  return {
    /** The field for the current hour, or null. A forecast up to 3 hours old is better than none. */
    async get(wanted) {
      const id = forecastField(wanted);
      if (!id) return null;
      const validTime = Math.round(now() / HOUR) * HOUR;
      if (cache.get(id)?.validTime !== validTime) {
        if (!pending.has(id)) {
          const job = chain.then(() => refresh(id, validTime)).finally(() => pending.delete(id));
          chain = job.catch(() => {});
          pending.set(id, job);
        }
        await pending.get(id);
      }
      const hit = cache.get(id);
      return hit && Math.abs(now() - hit.validTime) <= 3 * HOUR ? hit : null;
    },
  };
}
