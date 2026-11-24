// Colours for wind speed (copper), rain (green), snow (rose) and cloud (grey). Each is one
// hue, so they can be told apart from each other and from the planes.
const KT_PER_MS = 3600 / 1852;

// Each stop: [value, red, green, blue, opacity]. `top` is the value that byte 255 stands
// for; `curve` below 1 gives small values more of the 256 steps.
export const SCALES = {
  wind: {
    top: 200, curve: 1,
    dark: [
      [0, 40, 34, 29, 0], [5, 44, 37, 31, 0.55], [10, 64, 48, 37, 0.85], [20, 94, 61, 39, 0.92], [30, 122, 73, 39, 0.95],
      [45, 152, 85, 38, 0.95], [60, 178, 97, 40, 0.95], [80, 198, 108, 43, 0.95], [100, 214, 121, 49, 0.95], [130, 232, 142, 64, 0.95],
    ],
    light: [
      [0, 246, 238, 224, 0], [5, 243, 231, 212, 0.5], [10, 239, 219, 191, 0.85], [20, 231, 199, 160, 0.92], [30, 222, 178, 130, 0.95],
      [45, 211, 154, 102, 0.95], [60, 198, 132, 80, 0.95], [80, 182, 110, 63, 0.95], [100, 166, 90, 51, 0.95], [130, 148, 73, 40, 0.95],
    ],
  },
  rain: {
    top: 50, curve: 0.5,
    dark: [
      [0, 40, 70, 46, 0], [0.08, 42, 74, 48, 0], [0.25, 46, 90, 56, 0.6], [1, 54, 122, 70, 0.82], [2.5, 76, 152, 82, 0.9],
      [5, 112, 182, 92, 0.94], [10, 158, 210, 104, 0.95], [20, 202, 230, 128, 0.96], [40, 238, 244, 176, 0.97],
    ],
    light: [
      [0, 206, 226, 204, 0], [0.08, 204, 225, 202, 0], [0.25, 186, 216, 186, 0.65], [1, 146, 196, 150, 0.85], [2.5, 104, 172, 114, 0.9],
      [5, 68, 146, 86, 0.94], [10, 42, 118, 66, 0.95], [20, 26, 92, 52, 0.96], [40, 14, 66, 38, 0.97],
    ],
  },
  snow: {
    top: 50, curve: 0.5,
    dark: [
      [0, 110, 62, 70, 0], [0.08, 112, 63, 71, 0], [0.25, 132, 74, 82, 0.6], [1, 172, 98, 106, 0.82], [2.5, 204, 124, 130, 0.9],
      [5, 226, 156, 158, 0.94], [10, 240, 188, 186, 0.95], [20, 248, 214, 208, 0.96], [40, 254, 236, 230, 0.97],
    ],
    light: [
      [0, 246, 218, 216, 0], [0.08, 245, 217, 215, 0], [0.25, 240, 200, 198, 0.65], [1, 226, 160, 160, 0.85], [2.5, 208, 122, 126, 0.9],
      [5, 186, 88, 96, 0.94], [10, 158, 60, 70, 0.95], [20, 128, 40, 50, 0.96], [40, 98, 26, 36, 0.97],
    ],
  },
  cloud: {
    top: 100, curve: 1,
    dark: [[0, 214, 214, 208, 0], [10, 214, 214, 208, 0.02], [40, 216, 216, 210, 0.2], [70, 220, 220, 214, 0.38], [100, 226, 226, 220, 0.58]],
    light: [[0, 150, 152, 147, 0], [10, 150, 152, 147, 0.02], [40, 146, 148, 143, 0.2], [70, 140, 142, 137, 0.38], [100, 130, 132, 127, 0.58]],
  },
};

// Values named on each legend.
export const LEGENDS = {
  wind: [2.5, 5, 10, 20, 30, 45, 60, 80, 100, 130],
  rain: [0.25, 1, 2.5, 5, 10, 20, 40],
  snow: [0.25, 1, 2.5, 5, 10, 20, 40],
  cloud: [5, 20, 40, 60, 80, 100],
};

/** [r, g, b, a] for a value. */
export function shadeColor(kind, value, theme) {
  const scale = SCALES[kind][theme === 'dark' ? 'dark' : 'light'];
  if (!(value > 0)) return scale[0].slice(1);
  const i = scale.findIndex((s) => value <= s[0]);
  if (i < 0) return scale.at(-1).slice(1);
  if (i === 0) return scale[0].slice(1);
  const t = (value - scale[i - 1][0]) / (scale[i][0] - scale[i - 1][0]);
  return scale[i].slice(1).map((v, k) => scale[i - 1][k + 1] + (v - scale[i - 1][k + 1]) * t);
}

const toByte = (kind, value) => Math.min(255, 255 * (Math.max(0, value) / SCALES[kind].top) ** SCALES[kind].curve + 0.5);
const fromByte = (kind, b) => SCALES[kind].top * (b / 255) ** (1 / SCALES[kind].curve);

/** 256 colours, one for each byte value. */
export function colorTable(kind, theme) {
  const table = new Uint8ClampedArray(256 * 4);
  for (let i = 0; i < 256; i += 1) {
    const [r, g, b, a] = shadeColor(kind, fromByte(kind, i), theme);
    table.set([r, g, b, a * 255], i * 4);
  }
  return table;
}

/** Turns a grid into bytes ready for drawing. `second` marks where it is snowing. */
export function shadeBytes(kind, grid) {
  const [a, b] = grid.parts;
  const bytes = new Uint8Array(a.length);
  for (let i = 0; i < a.length; i += 1) {
    const value = kind === 'wind' ? (Math.hypot(a[i], b[i]) / 100) * KT_PER_MS : a[i] / 100;
    bytes[i] = toByte(kind, value);
  }
  return { bytes, second: kind === 'rain' ? Uint8Array.from(b) : null };
}

/** Pixels of one web-mercator map tile. */
export function shadeTile({ head, bytes, second, table, secondTable }, z, x, y, size) {
  const { nx, ny, lat0, lon0, dLat, dLon } = head;
  const world = 2 ** z * size;
  const out = new Uint8ClampedArray(size * size * 4);
  const cols = new Float64Array(size);
  for (let i = 0; i < size; i += 1) cols[i] = ((((((x * size + i + 0.5) / world) * 360 - 180 - lon0) % 360) + 360) % 360) / dLon;
  for (let j = 0; j < size; j += 1) {
    const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y * size + j + 0.5)) / world))) * 180) / Math.PI;
    const gy = Math.max(0, Math.min(ny - 1.000001, (lat0 - lat) / dLat));
    const y0 = Math.floor(gy);
    const fy = gy - y0;
    for (let i = 0; i < size; i += 1) {
      const x0 = Math.floor(cols[i]) % nx;
      const x1 = (x0 + 1) % nx;
      const fx = cols[i] - Math.floor(cols[i]);
      const a = y0 * nx;
      const b = a + nx;
      const mix = (g) => (g[a + x0] * (1 - fx) + g[a + x1] * fx) * (1 - fy) + (g[b + x0] * (1 - fx) + g[b + x1] * fx) * fy;
      const k = Math.round(mix(bytes)) * 4;
      const from = second && mix(second) >= 50 ? secondTable : table;
      const p = (j * size + i) * 4;
      out[p] = from[k];
      out[p + 1] = from[k + 1];
      out[p + 2] = from[k + 2];
      out[p + 3] = from[k + 3];
    }
  }
  return out;
}

/** Colour of one layer at a point, for the polar caps. */
export function shadeAt(kind, grid, lat, lon, theme) {
  const v = grid.values(lat, lon);
  if (kind === 'wind') return shadeColor('wind', Math.hypot(v[0], v[1]) * KT_PER_MS, theme);
  if (kind === 'rain') return shadeColor(v[1] >= 0.5 ? 'snow' : 'rain', v[0], theme);
  return shadeColor('cloud', v[0], theme);
}
