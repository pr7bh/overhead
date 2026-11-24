// Worldwide forecast grids as sent by the local server. No DOM access.
import { normDeg } from './geo.js';

export const SCALE = 100; // values arrive in hundredths

/** Reads the server's binary answer: header length, JSON header, then whole numbers. */
export function parseGrid(buffer) {
  const size = new DataView(buffer).getUint32(0, true);
  if (size > 4096 || 4 + size > buffer.byteLength) throw new Error('forecast header');
  const head = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, size)));
  const n = head.nx * head.ny;
  if (!(head.parts >= 1 && head.parts <= 2) || size % 4 || buffer.byteLength !== 4 + size + n * 2 * head.parts) throw new Error('forecast size');
  return new Grid(head, Array.from({ length: head.parts }, (_, k) => new Int16Array(buffer, 4 + size + k * n * 2, n)));
}

export class Grid {
  constructor(head, parts) {
    Object.assign(this, { head, parts });
  }

  /** Bilinear value of every part at a point, in real units. */
  values(lat, lon) {
    const { nx, ny, lat0, lon0, dLat, dLon } = this.head;
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    const y = Math.max(0, Math.min(ny - 1, (lat0 - lat) / dLat));
    const x = normDeg(lon - lon0) / dLon;
    const y0 = Math.min(ny - 2, Math.floor(y));
    const x0 = Math.floor(x) % nx;
    const x1 = (x0 + 1) % nx; // the grid wraps round the world
    const fy = y - y0;
    const fx = x - Math.floor(x);
    return this.parts.map((g) => {
      const top = g[y0 * nx + x0] * (1 - fx) + g[y0 * nx + x1] * fx;
      const bottom = g[(y0 + 1) * nx + x0] * (1 - fx) + g[(y0 + 1) * nx + x1] * fx;
      return (top * (1 - fy) + bottom * fy) / SCALE;
    });
  }

  /** For wind: eastward and northward metres per second. */
  sample(lat, lon) {
    const v = this.values(lat, lon);
    return v && { u: v[0], v: v[1] };
  }
}

/** Speed in knots and the direction the wind blows FROM, as aviation reports it. */
export function describeWind({ u, v }) {
  const ms = Math.hypot(u, v);
  return { speedKt: (ms * 3600) / 1852, fromDeg: normDeg((Math.atan2(-u, -v) * 180) / Math.PI) };
}

/** Words for a precipitation rate in millimetres per hour. */
export function describeRain(mm, snowShare) {
  if (!(mm >= 0.1)) return 'Dry';
  const size = mm < 2.5 ? 'Light' : mm < 7.6 ? 'Steady' : 'Heavy';
  return `${size} ${snowShare >= 0.5 ? 'snow' : 'rain'}`;
}
export const rainRate = (mm) => (mm >= 0.1 ? `${mm < 10 ? mm.toFixed(1) : Math.round(mm)} mm/h` : null);

/** Screen speed for a wind speed. Gentle winds still move; jet streams do not blur. */
export const pixelsPerSecond = (ms) => (ms <= 0 ? 0 : 9.5 * ms ** 0.74);
