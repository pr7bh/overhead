// Altitude colours, shared by the map icons, the list and the legend.
const STOPS = [
  [0, [255, 72, 56]],
  [5000, [255, 132, 24]],
  [10000, [250, 190, 36]],
  [18000, [172, 204, 56]],
  [28000, [56, 190, 112]],
  [36000, [28, 168, 148]],
  [45000, [222, 240, 230]],
];
export const GROUND_COLOR = 'rgb(136, 138, 132)';
export const UNKNOWN_COLOR = 'rgb(224, 132, 160)';
export const LEGEND_MAX_FT = 45000;

export function altitudeColor(ft, onGround = false) {
  if (onGround) return GROUND_COLOR;
  if (!Number.isFinite(ft)) return UNKNOWN_COLOR;
  if (ft <= STOPS[0][0]) return `rgb(${STOPS[0][1].join(', ')})`;
  for (let i = 1; i < STOPS.length; i += 1) {
    const [hi, c2] = STOPS[i];
    if (ft <= hi) {
      const [lo, c1] = STOPS[i - 1];
      const t = (ft - lo) / (hi - lo);
      return `rgb(${c1.map((v, k) => Math.round(v + (c2[k] - v) * t)).join(', ')})`;
    }
  }
  return `rgb(${STOPS.at(-1)[1].join(', ')})`;
}
