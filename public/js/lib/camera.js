// Where a point in the air lands on screen, from the map's own camera matrix. Pure maths.
const EARTH_M = 2 * Math.PI * 6_371_008.8;
const rad = (d) => (d * Math.PI) / 180;

export const FT_TO_M = 0.3048;
export const mercX = (lon) => (lon + 180) / 360;
export const mercY = (lat) => (1 - Math.log(Math.tan(Math.PI / 4 + rad(Math.max(-85.05, Math.min(85.05, lat))) / 2)) / Math.PI) / 2;
export const lonOf = (x) => x * 360 - 180;
export const latOf = (y) => (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI;
/** Metres to map units, which stretch away from the equator. */
export const mercZ = (metres, lat) => metres / (EARTH_M * Math.cos(rad(lat)));

/** Screen x, y and depth, or null for a point behind the camera. */
export function projectPoint(m, x, y, z, width, height) {
  const w = m[3] * x + m[7] * y + m[11] * z + m[15];
  if (!(w > 1e-6)) return null;
  const px = m[0] * x + m[4] * y + m[8] * z + m[12];
  const py = m[1] * x + m[5] * y + m[9] * z + m[13];
  return { x: ((px / w + 1) / 2) * width, y: ((1 - py / w) / 2) * height, w };
}

/** Function from a screen point to the sea-level point under it, or null above the horizon. */
export function groundFinder(m, width, height) {
  // At height zero the camera is a plane-to-plane mapping, which can be turned round.
  const a = [m[0], m[4], m[12], m[1], m[5], m[13], m[3], m[7], m[15]];
  const c = (i, j, k, l) => a[i] * a[l] - a[j] * a[k];
  const det = a[0] * c(4, 5, 7, 8) - a[1] * c(3, 5, 6, 8) + a[2] * c(3, 4, 6, 7);
  if (!det || !Number.isFinite(det)) return () => null;
  const inv = [
    c(4, 5, 7, 8), -c(1, 2, 7, 8), c(1, 2, 4, 5),
    -c(3, 5, 6, 8), c(0, 2, 6, 8), -c(0, 2, 3, 5),
    c(3, 4, 6, 7), -c(0, 1, 6, 7), c(0, 1, 3, 4),
  ].map((v) => v / det);
  return (sx, sy) => {
    const nx = (sx / width) * 2 - 1;
    const ny = 1 - (sy / height) * 2;
    const t = inv[6] * nx + inv[7] * ny + inv[8];
    if (!(t > 1e-9)) return null;
    const x = (inv[0] * nx + inv[1] * ny + inv[2]) / t;
    const y = (inv[3] * nx + inv[4] * ny + inv[5]) / t;
    return y > 0 && y < 1 ? { x, y } : null;
  };
}
