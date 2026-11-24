// Turns each source's response into one aircraft format. All upstream content is
// untrusted: every field is type-checked, range-checked and length-limited here.
//
// { id, callsign, registration, type, typeName, kind, onGround, altitudeFt,
//   altitudeGeomFt, speedKt, trackDeg, headingDeg, verticalRateFpm, squawk,
//   lat, lon, posTime, positionSource }
import { mToFt, msToFpm, msToKt } from '../public/js/lib/units.js';
import { normDeg, normLon } from '../public/js/lib/geo.js';

const MAX_AIRCRAFT = 5000;
export const MAX_POSITION_AGE_MS = 60_000;

export class ParseError extends Error {}

const num = (v, min, max) => (typeof v === 'number' && v >= min && v <= max ? v : null);

export function text(v, max) {
  if (typeof v !== 'string') return null;
  // Drop control characters and invisible/bidirectional formatting characters.
  const clean = v.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '').trim();
  return clean ? [...clean].slice(0, max).join('') : null;
}
function callsign(v) {
  const s = text(v, 10)?.toUpperCase();
  return s && /^[A-Z0-9-]+$/.test(s) ? s : null;
}
function hexId(v) {
  const s = text(v, 8)?.toLowerCase();
  return s && /^~?[0-9a-f]{6}$/.test(s) ? s : null;
}
const squawk = (v) => (typeof v === 'string' && /^[0-7]{4}$/.test(v) ? v : null);
function angle(v) {
  const n = num(v, -360, 720);
  return n === null ? null : normDeg(n);
}
function position(lat, lon) {
  const la = num(lat, -90, 90);
  const lo = num(lon, -180, 360);
  return la === null || lo === null ? null : { lat: la, lon: normLon(lo) };
}

function kindFromCategory(category) {
  if (typeof category !== 'string') return 'plane';
  if (category === 'A7') return 'helicopter';
  if (category === 'A1' || /^B[1-7]$/.test(category)) return 'light';
  if (category[0] === 'C') return 'vehicle';
  return 'plane';
}

/**
 * How old the payload already was when it was sent. Compares two timestamps from
 * the same remote clock, so a wrong clock on this computer does not matter.
 */
function payloadDelayMs(payloadTimeMs, serverDateMs) {
  if (!Number.isFinite(payloadTimeMs) || !Number.isFinite(serverDateMs)) return 0;
  return Math.max(0, Math.min(MAX_POSITION_AGE_MS, serverDateMs - payloadTimeMs));
}

function collect(rows, toAircraft) {
  const byId = new Map();
  for (const row of rows.slice(0, MAX_AIRCRAFT)) {
    const a = toAircraft(row);
    if (!a) continue;
    const other = byId.get(a.id);
    if (!other || a.posTime > other.posTime) byId.set(a.id, a);
  }
  return [...byId.values()];
}

/** adsb.fi v3 and adsb.lol v2 share the readsb "ac" format. */
export function parseReadsb(body, { receivedAt, serverDate = NaN }) {
  if (!body || typeof body !== 'object' || !Array.isArray(body.ac)) throw new ParseError('no "ac" array');
  const delay = payloadDelayMs(body.now, serverDate);
  return collect(body.ac, (row) => {
    if (!row || typeof row !== 'object') return null;
    const id = hexId(row.hex);
    const pos = position(row.lat, row.lon);
    // Without an age we cannot tell whether a position is current, so it is dropped.
    const age = num(row.seen_pos, 0, 1e6) ?? num(row.seen, 0, 1e6);
    if (!id || !pos || age === null) return null;
    const ageMs = age * 1000 + delay;
    if (ageMs > MAX_POSITION_AGE_MS) return null;
    const onGround = row.alt_baro === 'ground';
    const track = angle(row.track);
    return {
      id,
      callsign: callsign(row.flight),
      registration: text(row.r, 12),
      type: text(row.t, 8),
      typeName: text(row.desc, 60),
      kind: kindFromCategory(row.category),
      onGround,
      altitudeFt: onGround ? null : num(row.alt_baro, -2000, 150_000),
      altitudeGeomFt: onGround ? null : num(row.alt_geom, -2000, 150_000),
      speedKt: num(row.gs, 0, 4000),
      trackDeg: track,
      headingDeg: track ?? angle(row.true_heading) ?? angle(row.mag_heading),
      verticalRateFpm: onGround ? null : num(row.baro_rate, -50_000, 50_000) ?? num(row.geom_rate, -50_000, 50_000),
      squawk: squawk(row.squawk),
      ...pos,
      posTime: Math.round(receivedAt - ageMs),
      positionSource: row.type === 'mlat' ? 'mlat' : typeof row.type === 'string' && row.type.startsWith('tisb') ? 'tisb' : 'adsb',
    };
  });
}

/** OpenSky state vectors: positional arrays in metres and metres per second. */
export function parseOpenSky(body, { receivedAt, serverDate = NaN }) {
  if (!body || typeof body !== 'object' || !Number.isFinite(body.time)) throw new ParseError('no "time"');
  if (body.states === null) return []; // OpenSky's way of saying "no aircraft"
  if (!Array.isArray(body.states)) throw new ParseError('no "states" array');
  const delay = payloadDelayMs(body.time * 1000, serverDate);
  const scaled = (v, fn, min, max) => (typeof v === 'number' && Number.isFinite(v) ? num(fn(v), min, max) : null);
  return collect(body.states, (row) => {
    if (!Array.isArray(row)) return null;
    const id = hexId(row[0]);
    const pos = position(row[6], row[5]);
    if (!id || !pos || !Number.isFinite(row[3])) return null;
    const ageMs = Math.max(0, body.time - row[3]) * 1000 + delay;
    if (ageMs > MAX_POSITION_AGE_MS) return null;
    const onGround = row[8] === true;
    const track = angle(row[10]);
    return {
      id,
      callsign: callsign(row[1]),
      registration: null,
      type: null,
      typeName: null,
      kind: 'plane',
      onGround,
      altitudeFt: onGround ? null : scaled(row[7], mToFt, -2000, 150_000),
      altitudeGeomFt: onGround ? null : scaled(row[13], mToFt, -2000, 150_000),
      speedKt: scaled(row[9], msToKt, 0, 4000),
      trackDeg: track,
      headingDeg: track,
      verticalRateFpm: onGround ? null : scaled(row[11], msToFpm, -50_000, 50_000),
      squawk: squawk(row[14]),
      ...pos,
      posTime: Math.round(receivedAt - ageMs),
      positionSource: row[16] === 2 ? 'mlat' : 'adsb',
    };
  });
}

function airport(a) {
  if (!a || typeof a !== 'object') return null;
  const out = {
    iata: text(a.iata_code, 4),
    icao: text(a.icao_code, 5),
    name: text(a.name, 80),
    city: text(a.municipality, 60),
    country: text(a.country_name, 60),
  };
  return out.iata || out.icao || out.name ? out : null;
}

/** adsbdb callsign lookup. Returns null when there is no usable route. */
export function parseRoute(body) {
  const route = body?.response?.flightroute;
  if (!route || typeof route !== 'object') return null;
  const origin = airport(route.origin);
  const destination = airport(route.destination);
  if (!origin || !destination) return null;
  return { airline: text(route.airline?.name, 60), origin, via: airport(route.midpoint), destination };
}
