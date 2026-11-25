// Wind drawn as drifting lines on its own canvas, under the planes. Monochrome, so the
// altitude colours of the planes keep their meaning.
import { groundFinder, latOf, lonOf, mercX, mercY, projectPoint } from './lib/camera.js';
import { pixelsPerSecond } from './lib/grid.js';

const CELL = 12; // pixels between stored wind values
const STEP_MS = 1000 / 30;
const FADE = 0.915; // how much of the trail is left after each step
const LIFE_MS = [1400, 4200];
const PER_PIXEL = 1 / 620;
const MAX_LINES = 4200;
const BANDS = [4, 9, 16, 28]; // metres per second
const INK = {
  dark: ['rgba(244,243,238,.30)', 'rgba(244,243,238,.44)', 'rgba(244,243,238,.58)', 'rgba(244,243,238,.74)', 'rgba(255,255,255,.92)'],
  light: ['rgba(22,22,20,.38)', 'rgba(22,22,20,.5)', 'rgba(22,22,20,.62)', 'rgba(22,22,20,.76)', 'rgba(22,22,20,.92)'],
};
const WIDTH = [0.9, 1, 1.15, 1.35, 1.6];

export class WindLayer {
  #map; #canvas; #ctx; #field = null; #theme; #still; #grid = null; #lines = []; #last = 0; #moving = false; #w = 0; #h = 0; #isGlobe; #tiltMatrix;

  constructor({ map, before, theme, reducedMotion, isGlobe, tiltMatrix }) {
    this.#isGlobe = isGlobe;
    this.#tiltMatrix = tiltMatrix;
    this.#map = map;
    this.#theme = theme;
    this.#still = reducedMotion;
    this.#canvas = document.createElement('canvas');
    this.#canvas.className = 'overlay';
    this.#canvas.setAttribute('aria-hidden', 'true');
    before.before(this.#canvas);
    this.#ctx = this.#canvas.getContext('2d');
    map.on('movestart', () => { this.#moving = true; this.#clear(); });
    map.on('moveend', () => { this.#moving = false; this.rebuild(); });
    map.on('resize', () => this.rebuild());
  }

  setField(field) {
    if (field === this.#field) return;
    this.#field = field;
    this.rebuild();
  }

  setTheme(theme) {
    if (theme === this.#theme) return;
    this.#theme = theme;
    this.rebuild();
  }

  #clear() {
    this.#ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.#ctx.clearRect(0, 0, this.#canvas.width, this.#canvas.height);
  }

  /** Works out the wind at each screen cell for the current view. */
  rebuild() {
    const box = this.#map.getContainer();
    const w = box.clientWidth;
    const h = box.clientHeight;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    if (this.#canvas.width !== Math.round(w * ratio) || this.#canvas.height !== Math.round(h * ratio)) {
      this.#canvas.width = Math.round(w * ratio);
      this.#canvas.height = Math.round(h * ratio);
      this.#canvas.style.width = `${w}px`;
      this.#canvas.style.height = `${h}px`;
    }
    this.#w = w;
    this.#h = h;
    this.#clear();
    this.#grid = null;
    this.#lines = [];
    if (!this.#field || this.#moving || !w || !h) return;
    const tilt = this.#tiltMatrix();
    this.#grid = this.#isGlobe() ? this.#globeGrid(w, h) : tilt ? this.#tiltGrid(tilt, w, h) : this.#flatGrid(w, h);
    const count = Math.min(MAX_LINES, Math.round(w * h * PER_PIXEL));
    this.#lines = Array.from({ length: count }, () => this.#spawn({}, true));
    if (this.#still()) this.#drawStill();
  }

  #flatGrid(w, h) {
    const cols = Math.ceil(w / CELL) + 2;
    const rows = Math.ceil(h / CELL) + 2;
    // North is always up, so a column shares its longitude and a row its latitude.
    const lons = Array.from({ length: cols }, (_, i) => this.#map.unproject([i * CELL, h / 2]).lng);
    const lats = Array.from({ length: rows }, (_, j) => this.#map.unproject([w / 2, j * CELL]).lat);
    const u = new Float32Array(cols * rows);
    const v = new Float32Array(cols * rows);
    for (let j = 0; j < rows; j += 1) {
      for (let i = 0; i < cols; i += 1) {
        const s = this.#field.sample(lats[j], lons[i]);
        if (s) { u[j * cols + i] = s.u; v[j * cols + i] = s.v; }
      }
    }
    return { cols, u, v, on: null, speed: null };
  }

  /**
   * On the globe each cell gets its own idea of east and north, taken from how nearby
   * points land on screen. Lines shorten towards the edge, as they should on a sphere.
   */
  #globeGrid(w, h) {
    const map = this.#map;
    const cols = Math.ceil(w / CELL) + 2;
    const rows = Math.ceil(h / CELL) + 2;
    const n = cols * rows;
    const u = new Float32Array(n);
    const v = new Float32Array(n);
    const speed = new Float32Array(n);
    const on = new Uint8Array(n);
    const step = 0.5;
    const mid = map.getCenter();
    const m0 = map.project(mid);
    const m1 = map.project([mid.lng, mid.lat + (mid.lat > 0 ? -step : step)]);
    const full = Math.hypot(m1.x - m0.x, m1.y - m0.y) || 1;
    for (let j = 0; j < rows; j += 1) {
      for (let i = 0; i < cols; i += 1) {
        const x = i * CELL;
        const y = j * CELL;
        const at = map.unproject([x, y]);
        const q = map.project(at);
        if (Math.hypot(q.x - x, q.y - y) > 2) continue; // space
        const s = this.#field.sample(at.lat, at.lng);
        if (!s) continue;
        const k = j * cols + i;
        const lat = Math.max(-89, Math.min(89, at.lat));
        const down = lat > 0 ? -1 : 1; // look away from the nearer pole
        const north = map.project([at.lng, lat + step * down]);
        const base = lat === at.lat ? q : map.project([at.lng, lat]);
        const east = map.project([at.lng + step / Math.cos((lat * Math.PI) / 180), lat]);
        const nx = ((north.x - base.x) * down) / full;
        const ny = ((north.y - base.y) * down) / full;
        const ex = (east.x - base.x) / full;
        const ey = (east.y - base.y) / full;
        u[k] = s.u * ex + s.v * nx;
        v[k] = -(s.u * ey + s.v * ny); // kept as "up is positive", like the flat map
        speed[k] = Math.hypot(s.u, s.v);
        on[k] = 1;
      }
    }
    return { cols, u, v, on, speed };
  }

  /** In the tilted view: the same idea, worked out from the camera without asking the map. */
  #tiltGrid(m, w, h) {
    const cols = Math.ceil(w / CELL) + 2;
    const rows = Math.ceil(h / CELL) + 2;
    const n = cols * rows;
    const u = new Float32Array(n);
    const v = new Float32Array(n);
    const speed = new Float32Array(n);
    const on = new Uint8Array(n);
    const ground = groundFinder(m, w, h);
    const mid = this.#map.getCenter();
    const [cx, cy] = [mercX(mid.lng), mercY(mid.lat)];
    const d = 1 / (512 * 2 ** this.#map.getZoom()); // about one pixel of map
    const c0 = projectPoint(m, cx, cy, 0, w, h);
    const c1 = projectPoint(m, cx + d * 8, cy, 0, w, h);
    if (!c0 || !c1) return { cols, u, v, on, speed };
    const full = Math.hypot(c1.x - c0.x, c1.y - c0.y) || 1;
    for (let j = 0; j < rows; j += 1) {
      for (let i = 0; i < cols; i += 1) {
        const at = ground(i * CELL, j * CELL);
        if (!at) continue; // sky
        const here = projectPoint(m, at.x, at.y, 0, w, h);
        const east = projectPoint(m, at.x + d * 8, at.y, 0, w, h);
        const north = projectPoint(m, at.x, at.y - d * 8, 0, w, h);
        const s = this.#field.sample(latOf(at.y), lonOf(at.x));
        if (!here || !east || !north || !s) continue;
        const ex = (east.x - here.x) / full;
        const ey = (east.y - here.y) / full;
        const nx = (north.x - here.x) / full;
        const ny = (north.y - here.y) / full;
        if (Math.hypot(ex, ey) < 0.08) continue; // too far off to read
        const k = j * cols + i;
        u[k] = s.u * ex + s.v * nx;
        v[k] = -(s.u * ey + s.v * ny);
        speed[k] = Math.hypot(s.u, s.v);
        on[k] = 1;
      }
    }
    return { cols, u, v, on, speed };
  }

  #spawn(p, scatter = false) {
    for (let tries = 0; tries < 12; tries += 1) {
      p.x = Math.random() * this.#w;
      p.y = Math.random() * this.#h;
      if (!this.#grid.on || this.#inside(p.x, p.y)) break;
    }
    p.life = LIFE_MS[0] + Math.random() * (LIFE_MS[1] - LIFE_MS[0]);
    p.age = scatter ? Math.random() * p.life : 0;
    return p;
  }

  #inside(x, y) {
    const { cols, on } = this.#grid;
    const k = Math.floor(y / CELL) * cols + Math.floor(x / CELL);
    return on[k] && on[k + 1] && on[k + cols] && on[k + cols + 1];
  }

  #wind(x, y) {
    const { cols, u, v, speed } = this.#grid;
    const gx = Math.max(0, x / CELL);
    const gy = Math.max(0, y / CELL);
    const i = Math.floor(gx);
    const j = Math.floor(gy);
    const fx = gx - i;
    const fy = gy - j;
    const k = j * cols + i;
    const mix = (g) => (g[k] * (1 - fx) + g[k + 1] * fx) * (1 - fy) + (g[k + cols] * (1 - fx) + g[k + cols + 1] * fx) * fy;
    const wind = [mix(u), mix(v)];
    // On the globe the drawn vector is foreshortened, so the true speed is kept apart.
    return [...wind, speed ? mix(speed) : Math.hypot(wind[0], wind[1])];
  }

  /** Moves a line one step. Returns its speed band, or -1 if it left the map. */
  #move(p, seconds) {
    if (this.#grid.on && !this.#inside(p.x, p.y)) return -1;
    const [u, v, ms] = this.#wind(p.x, p.y);
    if (ms < 0.05) return -1;
    const px = (pixelsPerSecond(ms) * seconds) / ms;
    p.x += u * px;
    p.y -= v * px;
    if (p.x < 0 || p.y < 0 || p.x > this.#w || p.y > this.#h) return -1;
    const band = BANDS.findIndex((b) => ms < b);
    return band < 0 ? BANDS.length : band;
  }

  #stroke(paths) {
    const ctx = this.#ctx;
    const ink = INK[this.#theme] ?? INK.light;
    ctx.lineCap = 'round';
    paths.forEach((path, i) => {
      ctx.strokeStyle = ink[i];
      ctx.lineWidth = WIDTH[i];
      ctx.stroke(path);
    });
  }

  /** One animation frame. Cheap to call every frame: it steps 30 times a second. */
  frame(t) {
    if (!this.#grid || this.#moving || this.#still()) return;
    const dt = t - this.#last;
    if (dt < STEP_MS - 2) return;
    this.#last = t;
    const seconds = Math.min(dt, 100) / 1000;
    const ctx = this.#ctx;
    const ratio = this.#canvas.width / this.#w;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'destination-in';
    ctx.fillStyle = `rgba(0,0,0,${FADE})`;
    ctx.fillRect(0, 0, this.#canvas.width, this.#canvas.height);
    ctx.globalCompositeOperation = 'source-over';
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    const paths = INK.dark.map(() => new Path2D());
    for (const p of this.#lines) {
      p.age += seconds * 1000;
      const { x, y } = p;
      const band = p.age > p.life ? -1 : this.#move(p, seconds);
      if (band < 0) this.#spawn(p);
      else {
        paths[band].moveTo(x, y);
        paths[band].lineTo(p.x, p.y);
      }
    }
    this.#stroke(paths);
  }

  /** Reduced motion: the same lines, drawn once and left still, with a dot at the front. */
  #drawStill() {
    const ctx = this.#ctx;
    const ratio = this.#canvas.width / this.#w;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    const paths = INK.dark.map(() => new Path2D());
    const dots = new Path2D();
    for (const p of this.#lines.filter((_, i) => i % 5 === 0)) {
      let band = 0;
      for (let i = 0; i < 12; i += 1) {
        const { x, y } = p;
        band = this.#move(p, 0.05);
        if (band < 0) break;
        paths[band].moveTo(x, y);
        paths[band].lineTo(p.x, p.y);
      }
      if (band < 0) continue;
      dots.moveTo(p.x + 1.7, p.y);
      dots.arc(p.x, p.y, 1.7, 0, Math.PI * 2);
    }
    this.#stroke(paths);
    ctx.fillStyle = (INK[this.#theme] ?? INK.light)[3];
    ctx.fill(dots);
  }
}
