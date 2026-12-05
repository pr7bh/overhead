import { windLevel } from './fields.js';
import { parseLat, parseLon, parseRadius, RADIUS_DEFAULT } from './validate.js';

export const STORAGE_KEY = 'overhead.settings.v1';
export const NOTIFY_MIN = 1;
export const NOTIFY_MAX = 25;

export const DEFAULTS = Object.freeze({
  location: null, recent: [], radius: RADIUS_DEFAULT, units: 'aviation', theme: 'system', notify: false, notifyNm: 5, wind: true, rain: false, clouds: false, windLevel: 'surface', windColors: true, weatherOpen: false, globe: false, satellite: false, tilt: false, folded: [],
});

export const MAX_RECENT = 5;
/** Map panels that can be folded down to their title. */
export const FOLDABLE = Object.freeze(['weather', 'legend', 'closest', 'list', 'detail']);
export const ME = 'My location';

/** { lat, lon, name, me }. `name` is null for a plain spot; `me` marks the device's position. */
function place(raw) {
  const lat = parseLat(raw?.lat);
  const lon = parseLon(raw?.lon);
  if (lat === null || lon === null) return null;
  const name = typeof raw.name === 'string' ? raw.name.replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 60) : '';
  return { lat, lon, name: name || null, me: raw.me === true };
}
export const samePlace = (a, b) => Boolean(a && b) && ((a.me && b.me) || (Math.abs(a.lat - b.lat) < 0.01 && Math.abs(a.lon - b.lon) < 0.01));

/** Puts a place first in the list of recent ones, without repeats. */
export const remember = (recent, p) => [p, ...recent.filter((r) => !samePlace(r, p))].slice(0, MAX_RECENT);

/** Anything read from storage is checked again, field by field. */
export function sanitize(raw) {
  const s = raw && typeof raw === 'object' ? raw : {};
  const nm = Number(s.notifyNm);
  return {
    location: place(s.location),
    recent: Array.isArray(s.recent) ? s.recent.slice(0, 20).map(place).filter(Boolean).slice(0, MAX_RECENT) : [],
    radius: Math.round(parseRadius(s.radius) ?? DEFAULTS.radius),
    units: s.units === 'metric' ? 'metric' : 'aviation',
    theme: ['light', 'dark'].includes(s.theme) ? s.theme : 'system',
    notify: s.notify === true,
    notifyNm: Number.isFinite(nm) && nm >= NOTIFY_MIN && nm <= NOTIFY_MAX ? Math.round(nm) : DEFAULTS.notifyNm,
    // Older saves kept one choice of map colour, called "shade".
    wind: s.wind !== false || s.shade === 'wind',
    rain: s.rain === true || s.shade === 'rain' || s.shade === 'both',
    clouds: s.clouds === true || s.shade === 'cloud' || s.shade === 'both',
    windColors: s.windColors !== false && s.shade !== 'off',
    weatherOpen: s.weatherOpen === true,
    globe: s.globe === true && s.tilt !== true,
    satellite: s.satellite === true,
    tilt: s.tilt === true,
    windLevel: windLevel(s.windLevel)?.id ?? DEFAULTS.windLevel,
    folded: Array.isArray(s.folded) ? FOLDABLE.filter((id) => s.folded.includes(id)) : [],
  };
}
export function loadSettings(storage) {
  try {
    return sanitize(JSON.parse(storage.getItem(STORAGE_KEY)));
  } catch {
    return sanitize(null);
  }
}
export function saveSettings(storage, settings) {
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(sanitize(settings)));
    return true;
  } catch {
    return false;
  }
}
