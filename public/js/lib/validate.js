// Input validation shared by the server and the browser.
export const RADIUS_MIN = 10;
export const RADIUS_MAX = 100;
export const RADIUS_DEFAULT = 25;

const NUMBER = /^[+-]?(\d+(\.\d*)?|\.\d+)$/;

/** Strict decimal parse: returns null for anything that is not a plain number. */
export function parseNumber(input) {
  if (typeof input === 'number') return Number.isFinite(input) ? input : null;
  if (typeof input !== 'string') return null;
  const text = input.trim();
  if (text.length > 24 || !NUMBER.test(text)) return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
}
function inRange(input, min, max) {
  const n = parseNumber(input);
  return n === null || n < min || n > max ? null : n;
}
export const parseLat = (v) => inRange(v, -90, 90);
export const parseLon = (v) => inRange(v, -180, 180);
export const parseRadius = (v) => inRange(v, RADIUS_MIN, RADIUS_MAX);

/** Reads "51.5, -0.12" style text. Returns {lat, lon} or null. */
export function parseCoordinatePair(text) {
  if (typeof text !== 'string' || text.length > 80) return null;
  const parts = text.trim().split(/\s*[,;]\s*|\s+/);
  if (parts.length !== 2) return null;
  const lat = parseLat(parts[0]);
  const lon = parseLon(parts[1]);
  return lat === null || lon === null ? null : { lat, lon };
}

/** Coordinates are rounded to 2 decimals (about 1 km) before they leave the browser. */
export const roundCoord = (n) => Math.round(n * 100) / 100 + 0;

export function parseCallsign(v) {
  if (typeof v !== 'string') return null;
  const text = v.trim().toUpperCase();
  return /^[A-Z0-9]{2,8}$/.test(text) ? text : null;
}
