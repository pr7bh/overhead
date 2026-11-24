// Spherical-earth geometry. Plenty accurate for distances up to 100 nm.
export const EARTH_RADIUS_NM = 3440.065;
const FT_PER_NM = 6076.12;
const rad = (d) => (d * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;

export const normDeg = (d) => ((d % 360) + 360) % 360;
export const normLon = (lon) => {
  if (lon >= -180 && lon <= 180) return lon;
  return normDeg(lon + 180) - 180;
};
/** Shift `lon` by whole turns so it is the copy nearest to `ref`. */
export const nearLon = (lon, ref) => lon + 360 * Math.round((ref - lon) / 360);

export function distanceNm(lat1, lon1, lat2, lon2) {
  const dLat = rad(lat2 - lat1);
  const dLon = rad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_NM * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Initial true bearing from point 1 to point 2, 0..360. */
export function bearingDeg(lat1, lon1, lat2, lon2) {
  const dLon = rad(lon2 - lon1);
  const y = Math.sin(dLon) * Math.cos(rad(lat2));
  const x = Math.cos(rad(lat1)) * Math.sin(rad(lat2)) - Math.sin(rad(lat1)) * Math.cos(rad(lat2)) * Math.cos(dLon);
  return normDeg(deg(Math.atan2(y, x)));
}

export function destination(lat, lon, bearing, distNm) {
  const d = distNm / EARTH_RADIUS_NM;
  const b = rad(bearing);
  const p1 = rad(lat);
  const sinP2 = Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(b);
  const p2 = Math.asin(Math.max(-1, Math.min(1, sinP2)));
  const dLon = Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
  return { lat: deg(p2), lon: normLon(lon + deg(dLon)) };
}

/**
 * Angle of an object above the horizontal, in degrees, allowing for the earth's
 * curvature. Assumes the observer is at sea level unless told otherwise.
 */
export function elevationDeg(groundDistNm, altitudeFt, observerFt = 0) {
  if (!Number.isFinite(groundDistNm) || !Number.isFinite(altitudeFt)) return null;
  const c = groundDistNm / EARTH_RADIUS_NM;
  const rObs = EARTH_RADIUS_NM + observerFt / FT_PER_NM;
  const rObj = EARTH_RADIUS_NM + altitudeFt / FT_PER_NM;
  return deg(Math.atan2(rObj * Math.cos(c) - rObs, rObj * Math.sin(c)));
}

const POINTS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
const NAMES = {
  N: 'north', NNE: 'north-northeast', NE: 'northeast', ENE: 'east-northeast',
  E: 'east', ESE: 'east-southeast', SE: 'southeast', SSE: 'south-southeast',
  S: 'south', SSW: 'south-southwest', SW: 'southwest', WSW: 'west-southwest',
  W: 'west', WNW: 'west-northwest', NW: 'northwest', NNW: 'north-northwest',
};
export const compassPoint = (d) => POINTS[Math.round(normDeg(d) / 22.5) % 16];
export const compassName = (d) => NAMES[compassPoint(d)];

/**
 * Bounding box around a circle. Boxes that would cross the antimeridian are cut
 * at 180 degrees on the side that contains the centre.
 */
export function boundingBox(lat, lon, radiusNm) {
  const dLat = deg(radiusNm / EARTH_RADIUS_NM);
  const lamin = Math.max(-90, lat - dLat);
  const lamax = Math.min(90, lat + dLat);
  let lomin = -180;
  let lomax = 180;
  if (lamin > -90 && lamax < 90) {
    const ratio = Math.sin(radiusNm / EARTH_RADIUS_NM) / Math.cos(rad(lat));
    if (ratio < 1) {
      const dLon = deg(Math.asin(ratio));
      lomin = Math.max(-180, lon - dLon);
      lomax = Math.min(180, lon + dLon);
    }
  }
  return { lamin, lomin, lamax, lomax };
}
