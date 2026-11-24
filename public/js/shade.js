// Forecast colours as map layers. Tiles are drawn here in the browser from the forecast
// grids, so they follow the globe and sit under the place names.
import { colorTable, shadeAt, shadeBytes, shadeTile } from './lib/shading.js';

const PROTOCOL = 'overhead-shade';
const PREFIX = 'shade-';
const TINT_ID = 'sea-tint';
const SIZE = 256;
const OPACITY = { wind: [0.85, 0.48], rain: [0.92, 0.72], cloud: [0.95, 0.42] }; // far out, close in
const CAP_RINGS = [85.02, 86.2, 87.5, 88.8, 90];
const CAP_STEP = 12;
// What lies under the caps: sea in the north, ice in the south.
const CAP_BASE = { dark: [[13, 15, 14], [38, 40, 39]], light: [[203, 212, 209], [247, 248, 246]] };
// Strong under wind colours, faint under cloud, where it would read as thinner cloud.
const TINT = { dark: { wind: 0.34, other: 0.1 }, light: { wind: 0.2, other: 0.07 } };
const CAP_TINT = { dark: [0, 0, 0], light: [95, 115, 109] };
const pictures = new Map(); // key -> what a tile is drawn from
let registered = false;

async function tile({ url }, abort) {
  const [key, z, x, y] = url.slice(PROTOCOL.length + 3).split('/');
  const picture = pictures.get(key);
  if (!picture || abort.signal.aborted) throw new Error('shade tile');
  const pixels = shadeTile(picture, Number(z), Number(x), Number(y), SIZE);
  return { data: await createImageBitmap(new ImageData(pixels, SIZE, SIZE)) };
}

export const isShade = (sourceId) => typeof sourceId === 'string' && sourceId.startsWith(PREFIX);

export class Shade {
  #map; #layers = []; #theme; #count = 0; #bytes = new WeakMap(); #reduced; #ready = false; #canvas; #isGlobe; #isHidden; #cap = null;

  constructor({ maplibregl, map, before, theme, reducedMotion, isGlobe, isHidden }) {
    this.#map = map;
    this.#theme = theme;
    this.#reduced = reducedMotion;
    this.#isGlobe = isGlobe;
    this.#isHidden = isHidden;
    this.#canvas = document.createElement('canvas');
    this.#canvas.className = 'overlay';
    this.#canvas.setAttribute('aria-hidden', 'true');
    before.before(this.#canvas);
    if (!registered) maplibregl.addProtocol(PROTOCOL, tile);
    registered = true;
    map.on('style.load', () => { this.#ready = true; this.#apply(); });
    map.on('render', () => this.#drawCaps());
  }

  /** Called just before a new style is loaded, which drops our layers with the old one. */
  styleChanging() {
    this.#ready = false;
  }

  /** A theme change reloads the style, which redraws the layers when it is ready. */
  setTheme(theme) {
    this.#theme = theme;
    this.#cap = null;
  }

  /** `layers` is [{ kind, grid }], bottom first. */
  set(layers) {
    const same = layers.length === this.#layers.length && layers.every((l, i) => l.kind === this.#layers[i].kind && l.grid === this.#layers[i].grid);
    if (same) return;
    this.#layers = layers;
    this.#cap = null;
    this.#apply();
  }

  #tint() {
    const t = TINT[this.#theme === 'dark' ? 'dark' : 'light'];
    return this.#layers.some((l) => l.kind === 'wind') ? t.wind : t.other;
  }

  #apply() {
    const map = this.#map;
    if (!this.#ready) return;
    for (const kind of Object.keys(OPACITY)) {
      if (map.getLayer(PREFIX + kind)) map.removeLayer(PREFIX + kind);
      if (map.getSource(PREFIX + kind)) map.removeSource(PREFIX + kind);
    }
    pictures.clear();
    if (map.getLayer(TINT_ID)) {
      map.setLayoutProperty(TINT_ID, 'visibility', this.#layers.length ? 'visible' : 'none');
      map.setPaintProperty(TINT_ID, 'fill-opacity', this.#tint());
    }
    for (const { kind, grid } of this.#layers) {
      if (!this.#bytes.has(grid)) this.#bytes.set(grid, shadeBytes(kind, grid));
      this.#count += 1;
      const key = String(this.#count);
      pictures.set(key, {
        head: grid.head, ...this.#bytes.get(grid), table: colorTable(kind, this.#theme), secondTable: kind === 'rain' ? colorTable('snow', this.#theme) : null,
      });
      const id = PREFIX + kind;
      map.addSource(id, { type: 'raster', tiles: [`${PROTOCOL}://${key}/{z}/{x}/{y}`], tileSize: SIZE, maxzoom: 5 });
      // Over land, sea and roads; under the sea tint, borders and names.
      const above = map.getLayer(TINT_ID) ? TINT_ID : map.getStyle().layers.find((l) => l.type === 'symbol')?.id;
      const [far, near] = OPACITY[kind];
      map.addLayer({
        id, type: 'raster', source: id,
        paint: {
          'raster-opacity': ['interpolate', ['linear'], ['zoom'], 4, far, 7.5, near],
          'raster-fade-duration': this.#reduced() ? 0 : 200, 'raster-resampling': 'linear',
        },
      }, above);
    }
  }

  /** Map tiles end at 85 degrees; these patches finish the colours to the poles. */
  #drawCaps() {
    const map = this.#map;
    if (!this.#layers.length || !this.#isGlobe() || map.getZoom() >= 6) {
      if (this.#canvas.width > 1) this.#canvas.width = 1;
      return;
    }
    const ctx = this.#canvas.getContext('2d');
    const box = map.getContainer();
    const w = box.clientWidth;
    const h = box.clientHeight;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    this.#canvas.width = Math.round(w * ratio); // also clears it
    this.#canvas.height = Math.round(h * ratio);
    this.#canvas.style.width = `${w}px`;
    this.#canvas.style.height = `${h}px`;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.lineWidth = 0.8;
    this.#cap ??= this.#capColors();
    for (const { pole, lat, lon, color, corners } of this.#cap) {
      if (this.#isHidden(lat, lon)) continue;
      ctx.beginPath();
      corners.forEach(([la, lo], i) => {
        const q = map.project([lo, la * pole]);
        if (i) ctx.lineTo(q.x, q.y);
        else ctx.moveTo(q.x, q.y);
      });
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.strokeStyle = color; // closes hairline gaps between patches
      ctx.fill();
      ctx.stroke();
    }
  }

  #capColors() {
    const patches = [];
    const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
    const theme = this.#theme === 'dark' ? 'dark' : 'light';
    for (const pole of [1, -1]) {
      for (let r = 0; r < CAP_RINGS.length - 1; r += 1) {
        for (let lon = -180; lon < 180; lon += CAP_STEP) {
          const [lo, hi] = [CAP_RINGS[r], CAP_RINGS[r + 1]];
          const lat = ((lo + hi) / 2) * pole;
          const mid = lon + CAP_STEP / 2;
          let rgb = CAP_BASE[theme][pole > 0 ? 0 : 1];
          for (const { kind, grid } of this.#layers) {
            const [red, green, blue, a] = shadeAt(kind, grid, lat, mid, theme);
            rgb = mix(rgb, [red, green, blue], a * OPACITY[kind][0]);
          }
          if (pole > 0) rgb = mix(rgb, CAP_TINT[theme], this.#tint());
          patches.push({
            pole, lat, lon: mid, color: `rgb(${rgb.map(Math.round).join(', ')})`,
            corners: [[lo, lon], [lo, mid], [lo, lon + CAP_STEP], [hi, lon + CAP_STEP], [hi, lon]],
          });
        }
      }
    }
    return patches;
  }
}
