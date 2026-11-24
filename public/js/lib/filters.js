export function matchesFilters(plane, { search = '', ground = 'all', minFt = null, maxFt = null }) {
  if (ground === 'air' && plane.onGround) return false;
  if (ground === 'ground' && !plane.onGround) return false;
  if (minFt !== null || maxFt !== null) {
    const alt = plane.onGround ? 0 : plane.altitudeFt ?? plane.altitudeGeomFt;
    if (!Number.isFinite(alt)) return false;
    if (minFt !== null && alt < minFt) return false;
    if (maxFt !== null && alt > maxFt) return false;
  }
  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const haystack = [plane.callsign, plane.registration, plane.type, plane.typeName, plane.id].filter(Boolean).join(' ').toLowerCase();
  return words.every((w) => haystack.includes(w));
}
export const planeTitle = (p) => p.callsign ?? p.registration ?? p.id.replace('~', '').toUpperCase();
