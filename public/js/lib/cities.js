// Offline city search. Nothing typed here leaves the browser.
import { distanceNm } from './geo.js';

/** Lower case, without accents or punctuation, so "Sao Paulo" finds "São Paulo". */
export const fold = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/ı/g, 'i').replace(/ß/g, 'ss').replace(/ø/g, 'o').replace(/ł/g, 'l')
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** Reads the city file. Lines are sorted by population, largest first. */
export function parseCities(text, countryName = (code) => code) {
  const names = new Map();
  const country = (code) => {
    if (!names.has(code)) names.set(code, countryName(code) ?? code);
    return names.get(code);
  };
  const cities = [];
  for (const line of text.split('\n')) {
    const p = line.split('\t');
    if (p.length !== 7) continue;
    const [name, extra, region, code, lat, lon, pop] = p;
    const c = { name, region, country: country(code), lat: Number(lat), lon: Number(lon), pop: Number(pop) * 1000 };
    if (!(Math.abs(c.lat) <= 90 && Math.abs(c.lon) <= 180)) continue;
    c.key = `|${fold(name)}|`;
    c.others = extra ? `|${extra}|` : ''; // other names and spellings
    c.place = ` ${fold(`${region} ${c.country}`)} ${code.toLowerCase()} `;
    cities.push(c);
  }
  return cities;
}

const ALIAS = { uk: 'gb', usa: 'us', america: 'us', england: 'england', uae: 'ae' };

// How good a match is, added to the size of the place (6 for a million people, 7 for ten).
const EXACT = 1.8;
const START = 0.4;
const LATER_WORD = 0;
const OTHER_EXACT = 0.9; // "Bombay"
const OTHER_START = -1.2; // only for longer text, so stray spellings stay out

function nameScore({ key, others }, head) {
  if (key.includes(`|${head}|`)) return EXACT;
  if (others.includes(`|${head}|`)) return OTHER_EXACT;
  if (key.includes(`|${head}`)) return START;
  if (head.length >= 2 && key.includes(` ${head}`)) return LATER_WORD;
  return head.length >= (/[a-z]/.test(head) ? 5 : 2) && others.includes(`|${head}`) ? OTHER_START : null;
}

/** Best matches. Extra words narrow by region or country: "paris texas", "london uk". */
export function searchCities(cities, query, limit = 7) {
  const words = fold(query).split(' ').filter(Boolean);
  if (!words.length || query.length > 80) return [];
  const found = [];
  for (let i = 0; i < cities.length; i += 1) {
    const c = cities[i];
    let score = nameScore(c, words.join(' '));
    for (let cut = words.length - 1; cut > 0 && score === null; cut -= 1) {
      if (words.slice(cut).every((w) => c.place.includes(` ${ALIAS[w] ?? w}`))) score = nameScore(c, words.slice(0, cut).join(' '));
    }
    if (score !== null) found.push({ c, weight: Math.log10(Math.max(1000, c.pop)) + score, i });
  }
  return found.sort((a, b) => b.weight - a.weight || a.i - b.i).slice(0, limit).map((f) => f.c);
}

/** Closest listed place within `maxNm`, for naming a spot picked on the map. */
export function nearestCity(cities, lat, lon, maxNm = 20) {
  let best = null;
  for (const c of cities) {
    if (Math.abs(c.lat - lat) > maxNm / 60) continue;
    const d = distanceNm(lat, lon, c.lat, c.lon);
    if (d <= maxNm && (!best || d < best.d)) best = { c, d };
  }
  return best?.c ?? null;
}

export function describeCity(c) {
  const people = c.pop >= 1e6 ? `${(c.pop / 1e6).toFixed(1)} million` : c.pop >= 1000 ? `${Math.round(c.pop / 1000).toLocaleString('en')} thousand` : '';
  const region = c.region && fold(c.region) !== fold(c.name) ? c.region : '';
  return [[region, c.country].filter(Boolean).join(', '), people].filter(Boolean).join(' · ');
}
