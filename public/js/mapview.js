// MapLibre map plus one canvas overlay that draws the ring, trails and planes.
import * as maplibregl from '/vendor/maplibre-gl-6.19.0/maplibre-gl.mjs';
import { FT_TO_M, mercX, mercY, mercZ, projectPoint } from './lib/camera.js';
import { destination, distanceNm, nearLon } from './lib/geo.js';
import { altitudeColor } from './lib/color.js';
import { blankStyle, HEIGHT_SCALE, satelliteStyle, themedStyle, withTerrain } from './lib/mapstyle.js';
import { FADE_FROM_MS, TRAIL_GAP_MS } from './lib/fleet.js';
import { planeTitle } from './lib/filters.js';
import { formatDistance, nmToKm } from './lib/units.js';
import { PATHS, shapeFor } from './icons.js';
import { WindLayer } from './windlayer.js';
import { isShade, Shade } from './shade.js';

const STYLE_URL = 'https://tiles.openfreemap.org/styles/liberty';
const SHAPES = Object.fromEntries(Object.entries(PATHS).map(([k, d]) => [k, new Path2D(d)]));
const SWEEP_MS = 7000;
const FLAT_MIN_ZOOM = 1.5;
const TILT = 58; // degrees from straight down
const MAX_TILT = 72;
const CAMERA_ID = 'camera-probe';
const HIDDEN_NM = 180; // a far-side point comes back at least this far from where it started

/** Range rings at round distances in the units on screen, as nautical miles. */
function rangeRings(radiusNm, units) {
  const unit = units === 'metric' ? nmToKm(1) : 1;
  const max = radiusNm * unit;
  const step = [2, 5, 10, 20, 25, 50, 100].find((s) => max / s <= 3.2) ?? max / 3;
  const rings = [];
  for (let v = step; v < max * 0.92; v += step) rings.push(v / unit);
  return rings;
}

const SIZE = { plane: 1.12, light: 0.95, helicopter: 0.95, vehicle: 0.5, dot: 0.6 };

/** One group of on/off buttons, in the map's own style. */
class ToggleGroup {
  constructor(items) {
    this.items = items;
    this.buttons = {};
  }
  onAdd() {
    this.box = document.createElement('div');
    this.box.className = 'maplibregl-ctrl maplibregl-ctrl-group';
    for (const { id, label, path, text, onClick } of this.items) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'map-toggle';
      button.id = `map-${id}`;
      button.title = label;
      button.setAttribute('aria-label', label);
      button.setAttribute('aria-pressed', 'false');
      if (text) button.textContent = text;
      else {
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('viewBox', '0 0 20 20');
        svg.setAttribute('aria-hidden', 'true');
        const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        p.setAttribute('d', path);
        svg.append(p);
        button.append(svg);
      }
      button.addEventListener('click', onClick);
      this.box.append(button);
      this.buttons[id] = button;
    }
    return this.box;
  }
  press(id, on) {
    this.buttons[id].setAttribute('aria-pressed', String(on));
  }
  onRemove() {
    this.box.remove();
  }
}
const SATELLITE_PATH = 'M2.5 4.5h15v11h-15zM2.8 14l4.4-4.6 3 3 2.3-2.2 4.7 4.4M13.9 7.4a.9.9 0 1 0 0 .1z';
const GLOBE_PATH = 'M10 2.5a7.5 7.5 0 1 0 0 15 7.5 7.5 0 1 0 0-15zM2.5 10h15M10 2.5c5 4.7 5 10.3 0 15M10 2.5c-5 4.7-5 10.3 0 15';

export class MapView {
  constructor({ container, theme, globe, satellite, tilt, reducedMotion, center, zoom, onPick, onSelect, onEmpty, onPointer, onView, onStyleError }) {
    Object.assign(this, { globe, satellite, tilt, matrix: null });
    Object.assign(this, { theme, reducedMotion, onPick, onSelect, onEmpty, onPointer, onStyleError });
    this.picking = false;
    this.hoverId = null;
    this.scene = { planes: [], home: null, radius: 0, selectedId: null, trail: [], closestId: null, units: 'aviation', pin: null };
    this.map = new maplibregl.Map({
      container, center, zoom, style: { ...blankStyle(theme), projection: { type: globe ? 'globe' : 'mercator' } }, minZoom: globe ? 0 : FLAT_MIN_ZOOM, maxZoom: 17, maxPitch: MAX_TILT, pitch: tilt ? TILT : 0, attributionControl: false,
      dragRotate: false, pitchWithRotate: false, touchPitch: false, fadeDuration: reducedMotion() ? 0 : 200,
    });
    this.map.touchZoomRotate.disableRotation();
    this.map.keyboard.disableRotation();
    // Never collapses: the tile source supplies the credit text and it must stay visible.
    this.map.addControl(new maplibregl.AttributionControl({ compact: false }), 'bottom-right');
    this.map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-right');
    this.toggles = new ToggleGroup([
      { id: 'satellite', label: 'Satellite view', path: SATELLITE_PATH, onClick: () => onView({ satellite: !this.satellite }) },
      { id: 'tilt', label: '3D view', text: '3D', onClick: () => onView({ tilt: !this.tilt, globe: false }) },
      { id: 'globe', label: 'Globe view', path: GLOBE_PATH, onClick: () => onView({ globe: !this.globe, tilt: false }) },
    ]);
    this.map.addControl(this.toggles, 'bottom-right');
    this.compass = new maplibregl.NavigationControl({ showZoom: false, visualizePitch: true });
    this.map.getCanvas().setAttribute('aria-label', 'Map of aircraft. Arrow keys pan, plus and minus zoom. Planes are also in the list.');

    this.canvas = document.createElement('canvas');
    this.canvas.className = 'overlay';
    this.canvas.setAttribute('aria-hidden', 'true');
    this.map.getCanvasContainer().append(this.canvas);
    this.ctx = this.canvas.getContext('2d');
    this.shade = new Shade({
      maplibregl, map: this.map, before: this.canvas, theme: this.ink, reducedMotion, isGlobe: () => this.globe, isHidden: (lat, lon) => this.isHidden(lat, lon),
    });
    this.wind = new WindLayer({ map: this.map, before: this.canvas, theme: this.ink, reducedMotion, isGlobe: () => this.globe, tiltMatrix: () => (this.tilt ? this.matrix : null) });

    this.styleReady = false;
    this.map.on('style.load', () => { this.styleReady = true; this.applyProjection(); this.addCamera(); });
    this.map.on('render', () => this.draw());
    this.map.on('resize', () => this.draw());
    this.map.on('click', (e) => {
      const onMap = this.onSurface(e.point);
      if (this.picking) return onMap && this.onPick(e.lngLat.wrap());
      const id = this.hit(e.point, e.originalEvent?.pointerType === 'touch' ? 26 : 18);
      if (id === null) this.onEmpty(onMap ? e.lngLat.wrap() : null);
      else this.onSelect(id);
    });
    this.map.on('mousemove', (e) => {
      this.hoverId = this.picking ? null : this.hit(e.point, 16);
      container.classList.toggle('over-plane', this.hoverId !== null);
      this.onPointer(this.onSurface(e.point) ? e.lngLat.wrap() : null);
    });
    this.map.on('mouseout', () => { this.hoverId = null; this.onPointer(null); });
    this.map.on('error', (e) => { if (e?.sourceId && !isShade(e.sourceId)) this.onStyleError(true); });
    this.map.on('data', (e) => { if (e.dataType === 'source' && e.tile && !isShade(e.sourceId)) this.onStyleError(false); });
    this.container = container;
    this.markView();
    if (tilt) this.enableTilt();
    this.loadStyle();
  }

  /** Colours for things drawn over the map: satellite pictures always need the dark set. */
  get ink() {
    return this.satellite ? 'dark' : this.theme;
  }

  async loadStyle() {
    try {
      if (!this.baseStyle) {
        const res = await fetch(STYLE_URL, { signal: AbortSignal.timeout(10_000), referrerPolicy: 'no-referrer' });
        if (!res.ok) throw new Error('style');
        this.baseStyle = await res.json();
      }
      let style = this.satellite ? satelliteStyle(this.baseStyle) : themedStyle(this.baseStyle, this.theme);
      if (this.tilt) style = withTerrain(style, this.baseStyle, { dark: this.ink === 'dark', satellite: this.satellite });
      this.map.setStyle(this.withProjection(style), { diff: false });
      this.onStyleError(false);
    } catch {
      this.baseStyle = null;
      this.map.setStyle(this.withProjection(blankStyle(this.theme)), { diff: false });
      this.onStyleError(true);
    }
  }

  withProjection(style) {
    this.styleReady = false;
    this.shade.styleChanging();
    return { ...style, projection: { type: this.globe ? 'globe' : 'mercator' } };
  }

  /** Waits for the style: another tab can change this setting while ours is loading. */
  applyProjection() {
    if (this.styleReady) this.map.setProjection({ type: this.globe ? 'globe' : 'mercator' });
  }

  markView() {
    for (const k of ['globe', 'satellite', 'tilt']) {
      this.container.classList.toggle(k, this[k]);
      this.toggles.press(k, this[k]);
    }
  }

  /** An invisible layer whose only job is to learn the camera's matrix each frame. */
  addCamera() {
    this.matrix = null;
    if (!this.tilt || this.map.getLayer(CAMERA_ID)) return;
    this.map.addLayer({
      id: CAMERA_ID, type: 'custom', renderingMode: '3d',
      render: (gl, input) => {
        const first = !this.matrix;
        this.matrix = Array.from(input.defaultProjectionData.mainMatrix);
        if (first) queueMicrotask(() => this.wind.rebuild());
      },
    });
  }

  enableTilt() {
    this.map.dragRotate.enable();
    this.map.touchZoomRotate.enableRotation();
    this.map.touchPitch.enable();
    this.map.keyboard.enableRotation();
    this.map.addControl(this.compass, 'bottom-right');
  }

  disableTilt() {
    this.map.dragRotate.disable();
    this.map.touchZoomRotate.disableRotation();
    this.map.touchPitch.disable();
    this.map.keyboard.disableRotation();
    this.map.removeControl(this.compass);
  }

  /** Satellite pictures or drawn map. */
  setSatellite(on) {
    if (on === this.satellite) return;
    this.satellite = on;
    this.markView();
    this.shade.setTheme(this.ink);
    this.wind.setTheme(this.ink);
    this.loadStyle();
  }

  /** Tilted 3D view. Returns whether anything changed. */
  setTilt(on) {
    if (on === this.tilt) return false;
    this.tilt = on;
    if (on) this.enableTilt();
    else this.disableTilt();
    this.matrix = null;
    this.markView();
    this.loadStyle();
    this.map.easeTo({ pitch: on ? TILT : 0, bearing: 0, animate: !this.reducedMotion(), duration: 900 });
    return true;
  }

  /** Switches between flat map and globe. Returns whether anything changed. */
  setGlobe(on) {
    if (on === this.globe) return false;
    this.globe = on;
    this.map.setMinZoom(on ? 0 : FLAT_MIN_ZOOM);
    this.applyProjection();
    this.markView();
    this.wind.rebuild();
    return true;
  }

  /** The globe is centred in the space the panels leave free. */
  keepClear(padding) {
    const none = { left: 0, right: 0, top: 0, bottom: 0 };
    this.map.setPadding(this.globe ? padding : none);
  }

  /** Pulls back until the whole globe fits beside the panels. */
  frameGlobe(center, padding) {
    this.keepClear(padding);
    this.map.resize();
    const { clientWidth: w, clientHeight: h } = this.container;
    const want = Math.max(60, Math.min(w - padding.left - padding.right, h - padding.top - padding.bottom) / 2);
    // Size of a perspective globe on screen, solved for the zoom that gives `want`.
    const eye = (0.5 * h) / Math.tan((36.87 / 2) * (Math.PI / 180));
    const s = Math.sin(Math.atan(want / eye));
    const radius = (eye * s) / (1 - s);
    const lat = Math.max(-60, Math.min(60, center.lat));
    const zoom = Math.max(0, Math.log2((radius * 2 * Math.PI * Math.cos((lat * Math.PI) / 180)) / 512));
    this.map.easeTo({
      center: [center.lon, lat], zoom, padding, pitch: 0, bearing: 0, animate: !this.reducedMotion(), duration: 1100,
    });
  }

  /** On the globe, a point can be on the side facing away. */
  isHidden(lat, lon) {
    if (this.tilt && this.matrix) return !this.at(lat, lon, 0);
    if (!this.globe) return false;
    const back = this.map.unproject(this.map.project([lon, lat]));
    return distanceNm(lat, lon, back.lat, back.lng) > HIDDEN_NM;
  }

  /** Whether a pixel is on the map rather than in the space around the globe. */
  onSurface(point) {
    if (!this.globe) return true;
    const q = this.map.project(this.map.unproject(point));
    return Math.hypot(q.x - point.x, q.y - point.y) < 3;
  }

  /** Screen angle for a heading. On the globe, north is not always straight up. */
  screenAngle(lat, lon, heading) {
    if (!this.globe) return heading;
    const a = this.project(lat, lon);
    const to = destination(lat, lon, heading, 20);
    const b = this.project(to.lat, to.lon);
    return (Math.atan2(b.x - a.x, a.y - b.y) * 180) / Math.PI;
  }

  setTheme(theme) {
    if (theme === this.theme) return;
    this.theme = theme;
    this.shade.setTheme(this.ink);
    this.wind.setTheme(this.ink);
    this.loadStyle();
  }

  setPicking(on) {
    this.picking = on;
    this.container.classList.toggle('picking', on);
  }

  /** Frames the search circle, leaving room for whatever panels cover the map. */
  frame(home, radius, padding) {
    if (!home) return;
    this.keepClear(padding);
    this.map.resize(); // panels may have just changed the map's size
    const pts = [0, 90, 180, 270].map((b) => destination(home.lat, home.lon, b, radius));
    const lats = pts.map((p) => p.lat);
    const lons = pts.map((p) => nearLon(p.lon, home.lon));
    // In globe view the panels are already allowed for by the map's own padding.
    const room = this.globe ? { left: 24, right: 24, top: 24, bottom: 24 } : padding;
    this.map.fitBounds([[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]],
      { padding: room, pitch: this.tilt ? TILT : 0, bearing: this.tilt ? this.map.getBearing() : 0, animate: !this.reducedMotion(), duration: 700, maxZoom: 12 });
  }

  /** Pans only if the point is hidden or near an edge. */
  reveal({ lat, lon }, padding) {
    const p = this.project(lat, lon);
    const { clientWidth: w, clientHeight: h } = this.container;
    const inView = p.x > padding.left && p.x < w - padding.right && p.y > padding.top && p.y < h - padding.bottom;
    if (inView && !this.isHidden(lat, lon)) return;
    this.map.easeTo({
      center: [nearLon(lon, this.map.getCenter().lng), lat], animate: !this.reducedMotion(), duration: 500,
      offset: this.globe ? [0, 0] : [(padding.left - padding.right) / 2, (padding.top - padding.bottom) / 2],
    });
  }

  project(lat, lon) {
    return this.map.project([nearLon(lon, this.map.getCenter().lng), lat]);
  }

  /** Screen position of a point `metres` above sea level in the tilted view, or null. */
  at(lat, lon, metres) {
    const { clientWidth: w, clientHeight: h } = this.container;
    const x = mercX(nearLon(lon, this.map.getCenter().lng));
    return projectPoint(this.matrix, x, mercY(lat), mercZ(metres * HEIGHT_SCALE, lat), w, h);
  }

  /** Where a plane is drawn: in the air when tilted, otherwise on the map. */
  planePoint(p) {
    if (this.tilt && this.matrix && !p.onGround) {
      const ft = p.altitudeGeomFt ?? p.altitudeFt;
      if (Number.isFinite(ft)) return this.at(p.lat, p.lon, Math.max(0, ft) * FT_TO_M);
    }
    return this.project(p.lat, p.lon);
  }

  hit(point, reach) {
    let best = null;
    for (const p of this.scene.planes) {
      if (this.isHidden(p.lat, p.lon)) continue;
      const q = this.planePoint(p);
      if (!q) continue;
      const d = Math.hypot(q.x - point.x, q.y - point.y);
      if (d <= reach && (!best || d < best.d)) best = { d, id: p.id };
    }
    return best?.id ?? null;
  }

  setScene(scene) {
    this.scene = scene;
    this.draw();
  }

  draw() {
    const { canvas, ctx, container } = this;
    const ratio = Math.min(window.devicePixelRatio || 1, 3);
    const w = container.clientWidth;
    const h = container.clientHeight;
    if (canvas.width !== Math.round(w * ratio) || canvas.height !== Math.round(h * ratio)) {
      canvas.width = Math.round(w * ratio);
      canvas.height = Math.round(h * ratio);
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
    }
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const dark = this.ink === 'dark';
    const { planes, home, radius, selectedId, trail, closestId } = this.scene;
    if (home && !this.isHidden(home.lat, home.lon)) this.drawHome(home, radius, dark);
    const selected = planes.find((p) => p.id === selectedId);
    this.drawTrail(trail, selected, dark);

    if (this.scene.pin && !this.isHidden(this.scene.pin.lat, this.scene.pin.lon)) this.drawPin(this.scene.pin, dark);

    const visible = [];
    for (let i = planes.length - 1; i >= 0; i -= 1) {
      const p = planes[i];
      if (this.isHidden(p.lat, p.lon)) continue;
      const q = this.planePoint(p);
      if (!q || q.x < -40 || q.y < -40 || q.x > w + 40 || q.y > h + 40) continue;
      visible.push({ p, q });
    }
    // Ground traffic first, then far to near, the selected plane last.
    visible.sort((a, b) => (a.p.id === selectedId) - (b.p.id === selectedId) || b.p.onGround - a.p.onGround || (b.q.w ?? 0) - (a.q.w ?? 0));
    if (this.tilt && this.matrix) for (const v of visible) this.drawDrop(v, v.p.id === selectedId, dark);
    for (const { p, q } of visible) this.drawPlane(p, q, p.id === selectedId, dark);
    this.drawLabels(visible, selectedId, closestId, dark);
  }

  /** Screen outline of a circle of `nm` around home. */
  circlePath(home, nm) {
    const { ctx } = this;
    const lon0 = nearLon(home.lon, this.map.getCenter().lng);
    ctx.beginPath();
    let open = false;
    let whole = true;
    for (let i = 0; i <= 96; i += 1) {
      const d = destination(home.lat, home.lon, i * 3.75, nm);
      if (this.isHidden(d.lat, d.lon)) {
        open = false;
        whole = false;
        continue;
      }
      const q = this.map.project([nearLon(d.lon, lon0), d.lat]);
      if (open) ctx.lineTo(q.x, q.y);
      else ctx.moveTo(q.x, q.y);
      open = true;
    }
    if (whole) ctx.closePath();
    return whole;
  }

  drawHome(home, radius, dark) {
    const { ctx } = this;
    const c = this.project(home.lat, home.lon);
    const edge = this.project(destination(home.lat, home.lon, 90, radius).lat, destination(home.lat, home.lon, 90, radius).lon);
    const rPx = Math.hypot(edge.x - c.x, edge.y - c.y);
    const line = dark ? '244, 243, 238' : '22, 22, 20';
    const still = this.reducedMotion();
    const t = still ? 0 : performance.now();

    if (rPx < 14) return this.drawDot(c.x, c.y, 4.5, '#ffd21f', '#161614');
    const whole = this.circlePath(home, radius);
    ctx.fillStyle = `rgba(${line}, ${dark ? 0.035 : 0.03})`;
    if (whole) ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = `rgba(${line}, ${dark ? 0.55 : 0.6})`;
    ctx.stroke();
    if (!still && rPx > 40) {
      // Radar hand: purely decorative, so it is dropped for reduced motion.
      const tip = destination(home.lat, home.lon, ((t % SWEEP_MS) / SWEEP_MS) * 360, radius);
      const q = this.isHidden(tip.lat, tip.lon) ? c : this.project(tip.lat, tip.lon);
      ctx.beginPath();
      ctx.moveTo(c.x, c.y);
      ctx.lineTo(q.x, q.y);
      ctx.strokeStyle = `rgba(${line}, 0.2)`;
      ctx.stroke();
    }
    ctx.lineWidth = 1;
    ctx.setLineDash([1.5, 6]);
    ctx.lineCap = 'round';
    ctx.strokeStyle = `rgba(${line}, ${dark ? 0.34 : 0.4})`;
    const rings = rangeRings(radius, this.scene.units);
    for (const nm of rings) {
      this.circlePath(home, nm);
      ctx.stroke();
    }
    ctx.setLineDash([]);

    ctx.font = '600 10.5px Onest, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    const write = (text, x, y) => {
      ctx.lineWidth = 3.5;
      ctx.strokeStyle = dark ? 'rgba(14,15,14,.9)' : 'rgba(246,247,244,.92)';
      ctx.strokeText(text, x, y);
      ctx.fillStyle = dark ? '#c9c9c1' : '#33342f';
      ctx.fillText(text, x, y);
    };
    for (const nm of [...rings, radius]) {
      const d = destination(home.lat, home.lon, 180, nm);
      const q = this.project(d.lat, d.lon);
      if (rPx > 110 && !this.isHidden(d.lat, d.lon)) write(formatDistance(nm, this.scene.units).replace('.0 ', ' '), q.x, q.y);
    }
    if (rPx > 60) for (const [name, b] of [['N', 0], ['E', 90], ['W', 270]]) {
      const d = destination(home.lat, home.lon, b, radius);
      if (this.isHidden(d.lat, d.lon)) continue;
      const q = this.project(d.lat, d.lon);
      const far = Math.hypot(q.x - c.x, q.y - c.y) || 1;
      write(name, q.x + ((q.x - c.x) / far) * 12, q.y + ((q.y - c.y) / far) * 12);
    }
    ctx.textAlign = 'start';

    if (!still) {
      const k = (t % 2600) / 2600;
      ctx.beginPath();
      ctx.arc(c.x, c.y, 7 + k * 22, 0, Math.PI * 2);
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = `rgba(${line}, ${(0.6 * (1 - k)).toFixed(3)})`;
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.arc(c.x, c.y, 6.5, 0, Math.PI * 2);
    ctx.fillStyle = '#ffd21f';
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#161614';
    ctx.stroke();
  }

  /** The spot whose wind is being read. */
  drawPin(pin, dark) {
    const { ctx } = this;
    const { x, y } = this.project(pin.lat, pin.lon);
    for (const [width, color] of [[5, dark ? 'rgba(13,14,13,.85)' : 'rgba(255,255,255,.9)'], [2, dark ? '#f4f3ee' : '#161614']]) {
      ctx.lineWidth = width;
      ctx.strokeStyle = color;
      ctx.beginPath();
      ctx.arc(x, y, 5, 0, Math.PI * 2);
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        ctx.moveTo(x + dx * 5, y + dy * 5);
        ctx.lineTo(x + dx * 11, y + dy * 11);
      }
      ctx.stroke();
    }
  }

  drawTrail(trail, selected, dark) {
    const { ctx } = this;
    if (!trail.length) return;
    const pts = trail.filter((t) => !this.isHidden(t.lat, t.lon)).map((t) => ({ ...t, q: this.planePoint(t) })).filter((t) => t.q);
    ctx.lineCap = 'round';
    if (!pts.length) return;
    const pass = (extra, color) => {
      for (let i = 1; i < pts.length; i += 1) {
        const a = pts[i - 1];
        const b = pts[i];
        ctx.beginPath();
        ctx.moveTo(a.q.x, a.q.y);
        ctx.lineTo(b.q.x, b.q.y);
        // A dashed line means we did not see the plane in between.
        ctx.setLineDash(b.t - a.t > TRAIL_GAP_MS ? [4, 7] : []);
        ctx.lineWidth = 4 + extra;
        ctx.globalAlpha = 0.6 + 0.4 * (i / pts.length); // older parts fade, never vanish
        ctx.strokeStyle = color ?? altitudeColor(b.altitudeFt, b.onGround);
        ctx.stroke();
      }
    };
    pass(2.5, dark ? 'rgba(13,14,13,.8)' : 'rgba(255,255,255,.9)');
    pass(0, null);
    ctx.globalAlpha = 1;
    if (selected) {
      const a = pts.at(-1).q;
      const b = this.planePoint(selected) ?? a;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.setLineDash([2, 5]);
      ctx.lineWidth = 2;
      ctx.strokeStyle = altitudeColor(selected.altitudeFt ?? selected.altitudeGeomFt, selected.onGround);
      ctx.stroke();
    }
    ctx.setLineDash([]);
  }

  /** Four corner arcs around the selected plane, slowly turning. */
  drawReticle(dark) {
    const { ctx } = this;
    const turn = this.reducedMotion() ? 0 : performance.now() / 2600;
    ctx.globalAlpha = 1;
    ctx.lineCap = 'round';
    ctx.lineWidth = 2.2;
    ctx.strokeStyle = dark ? '#ffd21f' : '#161614';
    for (let i = 0; i < 4; i += 1) {
      ctx.beginPath();
      ctx.arc(0, 0, 23, turn + i * (Math.PI / 2) + 0.35, turn + i * (Math.PI / 2) + 1.2);
      ctx.stroke();
    }
  }

  drawDot(x, y, r, fill, edge, width = 2) {
    const { ctx } = this;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.lineWidth = width;
    ctx.strokeStyle = edge;
    ctx.stroke();
  }

  /** Tilted view: a thin line from the plane to the ground right below it. */
  drawDrop({ p, q }, isSelected, dark) {
    if (p.onGround || this.isHidden(p.lat, p.lon)) return;
    const { ctx } = this;
    const g = this.project(p.lat, p.lon);
    if (Math.hypot(g.x - q.x, g.y - q.y) < 10) return;
    const color = altitudeColor(p.altitudeFt ?? p.altitudeGeomFt, false);
    ctx.globalAlpha = (p.ageMs > FADE_FROM_MS ? 0.3 : 0.55) + (isSelected ? 0.4 : 0);
    ctx.lineWidth = isSelected ? 2 : 1.1;
    ctx.strokeStyle = color;
    ctx.beginPath();
    ctx.moveTo(q.x, q.y);
    ctx.lineTo(g.x, g.y);
    ctx.stroke();
    ctx.beginPath();
    ctx.ellipse(g.x, g.y, isSelected ? 5 : 3, isSelected ? 2.6 : 1.6, 0, 0, Math.PI * 2);
    ctx.fillStyle = dark ? 'rgba(0,0,0,.75)' : 'rgba(22,22,20,.55)';
    ctx.fill();
    ctx.globalAlpha = 1;
  }

  /** Lays the silhouette flat in the air, pointing along its heading, instead of facing us. */
  lieFlat(p, q) {
    const heading = p.shownHeading ?? 0;
    const metres = p.onGround ? 0 : Math.max(0, p.altitudeGeomFt ?? p.altitudeFt ?? 0) * FT_TO_M;
    // About 20 pixels of map, whatever the zoom.
    const nm = (20 * 40_075_016 * Math.cos((p.lat * Math.PI) / 180)) / (512 * 2 ** this.map.getZoom()) / 1852;
    const axis = (bearing) => {
      const d = destination(p.lat, p.lon, bearing, nm);
      const e = this.at(d.lat, d.lon, metres);
      return e && { x: (e.x - q.x) / 20, y: (e.y - q.y) / 20 };
    };
    const from = p.onGround ? this.at(p.lat, p.lon, 0) : null;
    const fix = from ? { x: (from.x - q.x) / 20, y: (from.y - q.y) / 20 } : { x: 0, y: 0 };
    const f = axis(heading);
    const r = axis(heading + 90);
    if (!f || !r) return;
    for (const v of [f, r]) { v.x -= fix.x; v.y -= fix.y; }
    const size = Math.max(Math.hypot(f.x, f.y), Math.hypot(r.x, r.y)) || 1;
    const k = (1.3 * Math.max(0.65, Math.min(1.3, size))) / size; // near planes larger, none tiny
    this.ctx.transform(r.x * k, r.y * k, -f.x * k, -f.y * k, 0, 0);
  }

  drawPlane(p, q, isSelected, dark) {
    const { ctx } = this;
    if (this.map.getZoom() < 4.2 && !isSelected) {
      // From this far out a silhouette is only a smudge.
      return this.drawDot(q.x, q.y, 2.6, altitudeColor(p.altitudeFt ?? p.altitudeGeomFt, p.onGround), dark ? '#0d0e0d' : '#161614', 1);
    }
    const shape = shapeFor(p);
    const scale = SIZE[shape] * (p.onGround ? 0.72 : 1) * (isSelected ? 1.25 : 1) * (this.map.getZoom() < 5 ? 0.6 : 1);
    ctx.save();
    ctx.translate(q.x, q.y);
    if (isSelected) this.drawReticle(dark);
    ctx.globalAlpha = p.ageMs > FADE_FROM_MS ? 0.5 : 1;
    if (this.tilt && this.matrix) this.lieFlat(p, q);
    else ctx.rotate((this.screenAngle(p.lat, p.lon, p.shownHeading ?? 0) * Math.PI) / 180);
    ctx.scale(scale, scale);
    ctx.translate(-12, -12);
    ctx.lineJoin = 'round';
    ctx.lineWidth = (dark ? 2.6 : 2.8) / scale;
    ctx.strokeStyle = dark ? '#0d0e0d' : '#ffffff';
    ctx.stroke(SHAPES[shape]);
    ctx.fillStyle = altitudeColor(p.altitudeFt ?? p.altitudeGeomFt, p.onGround);
    ctx.fill(SHAPES[shape]);
    if (!dark) {
      ctx.lineWidth = 0.8 / scale;
      ctx.strokeStyle = 'rgba(22,22,20,.9)';
      ctx.stroke(SHAPES[shape]);
    }
    ctx.restore();
  }

  /** Callsigns, nearest first, skipping any that would overlap. */
  drawLabels(visible, selectedId, closestId, dark) {
    const { ctx } = this;
    const zoomedIn = this.map.getZoom() >= 8;
    const rank = ({ p }) => (p.id === selectedId ? 0 : p.id === this.hoverId ? 1 : p.id === closestId ? 2 : 3);
    const wanted = visible
      .filter((v) => rank(v) < (this.map.getZoom() < 4.2 ? 2 : 3) || (zoomedIn && !v.p.onGround))
      .sort((a, b) => rank(a) - rank(b) || a.p.distNm - b.p.distNm)
      .slice(0, 60);
    ctx.font = '650 11.5px Onest, system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    // Other airborne planes count as obstacles, so a label never hides one.
    const icons = visible.filter(({ p }) => !p.onGround).map(({ p, q }) => ({ id: p.id, x: q.x - 9, y: q.y - 9, w: 18, h: 18 }));
    const boxes = [];
    for (const { p, q } of wanted) {
      const label = planeTitle(p);
      const box = { x: q.x + (p.id === selectedId ? 30 : 15), y: q.y - 8, w: ctx.measureText(label).width + 2, h: 16 };
      const clash = [...boxes, ...icons].some((b) => b.id !== p.id && box.x < b.x + b.w && b.x < box.x + box.w && box.y < b.y + b.h && b.y < box.y + box.h);
      if (clash && p.id !== selectedId) continue;
      boxes.push(box);
      ctx.globalAlpha = p.ageMs > FADE_FROM_MS ? 0.6 : 1;
      ctx.lineWidth = 3.5;
      ctx.strokeStyle = dark ? 'rgba(14,15,14,.92)' : 'rgba(255,255,255,.92)';
      ctx.strokeText(label, box.x, q.y);
      ctx.fillStyle = dark ? '#f4f3ee' : '#161614';
      ctx.fillText(label, box.x, q.y);
    }
    ctx.globalAlpha = 1;
  }
}
