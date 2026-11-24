// Aircraft sources in order of preference. Limits checked 25 Nov 2026, see README.
import { boundingBox } from '../public/js/lib/geo.js';
import { parseOpenSky, parseReadsb } from './normalize.js';

const SECOND = 1000;
const MINUTE = 60 * SECOND;

const intHeader = (headers, name) => {
  const m = /^\s*(\d+)/.exec(headers?.get(name) ?? '');
  return m ? Number(m[1]) : null;
};

/** One extra nautical mile covers the shift caused by rounding the centre. */
const paddedRadius = (area) => Math.ceil(area.radius + 1);

function openSkyBox(area) {
  return boundingBox(area.lat, area.lon, paddedRadius(area));
}

export const SOURCES = [
  {
    id: 'adsbfi',
    name: 'adsb.fi',
    home: 'https://adsb.fi/',
    minIntervalMs: 10 * SECOND,
    maxBackoffMs: 5 * MINUTE,
    dailyBudget: 8640, // no daily limit is published; this is simply one per 10 s
    cost: () => 1,
    url: (a) => `https://opendata.adsb.fi/api/v3/lat/${a.lat}/lon/${a.lon}/dist/${paddedRadius(a)}`,
    parse: parseReadsb,
    remaining: () => ({ remaining: null, limit: null }),
  },
  {
    id: 'adsblol',
    name: 'adsb.lol',
    home: 'https://www.adsb.lol/',
    minIntervalMs: 3 * MINUTE,
    maxBackoffMs: 30 * MINUTE,
    dailyBudget: 480, // published limit: 500 per day per IP, resets 00:00 UTC
    cost: () => 1,
    url: (a) => `https://api.adsb.lol/v2/point/${a.lat}/${a.lon}/${paddedRadius(a)}`,
    parse: parseReadsb,
    remaining: (h) => ({ remaining: intHeader(h, 'x-ratelimit-remaining'), limit: intHeader(h, 'x-ratelimit-limit') }),
  },
  {
    id: 'opensky',
    name: 'OpenSky Network',
    home: 'https://opensky-network.org/',
    minIntervalMs: 5 * MINUTE,
    maxBackoffMs: 60 * MINUTE,
    dailyBudget: 380, // published limit: 400 credits per day for anonymous users
    cost: (a) => {
      const b = openSkyBox(a);
      const area = (b.lamax - b.lamin) * (b.lomax - b.lomin);
      return area <= 25 ? 1 : area <= 100 ? 2 : area <= 400 ? 3 : 4;
    },
    url: (a) => {
      const b = openSkyBox(a);
      const q = Object.entries(b).map(([k, v]) => `${k}=${v.toFixed(2)}`);
      return `https://opensky-network.org/api/states/all?${q.join('&')}`;
    },
    parse: parseOpenSky,
    remaining: (h) => ({ remaining: intHeader(h, 'x-rate-limit-remaining'), limit: 400 }),
  },
];

/** How long to leave a source alone after its nth failure in a row. */
export function backoffMs(source, error, failures) {
  let wait = Math.min(source.maxBackoffMs, source.minIntervalMs * 2 ** Math.min(failures, 10));
  // No connection at all is usually our own network, so recover quickly from it.
  if (error.code === 'network') wait = Math.min(wait, MINUTE);
  // Refusals and bad requests count against adsb.fi's abuse limits: leave them alone.
  if ([400, 401, 403, 404, 410].includes(error.status)) wait = 30 * MINUTE;
  if (error.status === 429) wait = Math.max(wait, error.retryAfterMs === null ? 5 * MINUTE : 0);
  if (error.retryAfterMs !== null) wait = Math.max(error.status === 429 ? 0 : wait, error.retryAfterMs);
  return Math.min(24 * 60 * MINUTE, Math.max(wait, source.minIntervalMs));
}
