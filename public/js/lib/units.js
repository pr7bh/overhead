// Unit conversion and display formatting. Internally everything is aviation units
// (feet, knots, nautical miles, feet per minute).
export const ftToM = (ft) => ft * 0.3048;
export const mToFt = (m) => m / 0.3048;
export const msToKt = (ms) => (ms * 3600) / 1852;
export const ktToKmh = (kt) => kt * 1.852;
export const nmToKm = (nm) => nm * 1.852;
export const msToFpm = (ms) => (ms / 0.3048) * 60;
export const fpmToMs = (fpm) => (fpm * 0.3048) / 60;

const int = new Intl.NumberFormat('en', { maximumFractionDigits: 0 });
const whole = (n) => int.format(Math.round(n) + 0); // "+ 0" turns -0 into 0
const isNum = (n) => typeof n === 'number' && Number.isFinite(n);

export function formatAltitude(ft, units) {
  if (!isNum(ft)) return 'Unknown';
  return units === 'metric' ? `${whole(ftToM(ft))} m` : `${whole(ft)} ft`;
}
export function formatSpeed(kt, units) {
  if (!isNum(kt)) return 'Unknown';
  return units === 'metric' ? `${whole(ktToKmh(kt))} km/h` : `${whole(kt)} kt`;
}
export function formatDistance(nm, units) {
  if (!isNum(nm)) return 'Unknown';
  const value = units === 'metric' ? nmToKm(nm) : nm;
  const unit = units === 'metric' ? 'km' : 'nm';
  return `${value < 9.95 ? value.toFixed(1) : whole(value)} ${unit}`;
}
export function formatVerticalRate(fpm, units) {
  if (!isNum(fpm)) return 'Unknown';
  if (Math.abs(fpm) < 100) return 'Level';
  const word = fpm > 0 ? 'Climbing' : 'Descending';
  const size = Math.abs(fpm);
  return units === 'metric' ? `${word} ${fpmToMs(size).toFixed(1)} m/s` : `${word} ${whole(size)} ft/min`;
}
export function formatAge(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 ? `${m} min ${s % 60} s` : `${m} min`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
}
