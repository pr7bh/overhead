// Makes public/vendor/geonames/cities.txt from GeoNames downloads (CC BY 4.0).
// Usage: node tools/build-cities.mjs cities15000.txt admin1CodesASCII.txt
// Only needed to refresh the list; the result is already in the project.
import fs from 'node:fs';
import { fold } from '../public/js/lib/cities.js';

const [cityFile, adminFile] = process.argv.slice(2);
const admin = new Map(fs.readFileSync(adminFile, 'utf8').split('\n').map((l) => l.split('\t')).filter((p) => p.length > 1).map((p) => [p[0], p[1]]));
const SKIP = new Set(['PPLX', 'PPLH', 'PPLQ', 'PPLW']); // city districts and places that no longer exist
const clean = (s) => s.replace(/[\t\n|]/g, ' ').trim();
const rows = fs.readFileSync(cityFile, 'utf8').split('\n').map((l) => l.split('\t')).filter((p) => p.length > 14 && !SKIP.has(p[7])).map((p) => {
  const [name, ascii, alternates, lat, lon, country, admin1, pop] = [clean(p[1]), clean(p[2]), p[3], Number(p[4]), Number(p[5]), p[8], p[10], Number(p[14])];
  const seen = new Set([fold(name)]);
  const extra = [];
  // Other names for larger places, so "Bombay", "Peking" or a local spelling work.
  for (const alt of [ascii, ...(pop >= 150_000 ? alternates.split(',') : [])]) {
    const a = clean(alt);
    const key = fold(a);
    if (!key || key.length < (/[a-z]/.test(key) ? 3 : 2) || a.length > 24 || seen.has(key) || /\d|^[A-Z]{3}$/.test(a)) continue;
    seen.add(key);
    extra.push(key);
  }
  return [name, extra.join('|'), clean(admin.get(`${country}.${admin1}`) ?? ''), country, lat.toFixed(2), lon.toFixed(2), Math.round(pop / 1000)];
}).sort((a, b) => b[6] - a[6]);
fs.writeFileSync(new URL('../public/vendor/geonames/cities.txt', import.meta.url), `${rows.map((r) => r.join('\t')).join('\n')}\n`);
console.log(`${rows.length} places`);
