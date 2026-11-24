// Sidebar list, closest card, detail panel, legend and status bar.
import { $, make, setAttr, setText, svgPlane } from './dom.js';
import { PATHS, shapeFor } from './icons.js';
import { altitudeColor, LEGEND_MAX_FT } from './lib/color.js';
import { planeTitle } from './lib/filters.js';
import { compassName, compassPoint } from './lib/geo.js';
import { formatAge, formatAltitude, formatDistance, formatSpeed, formatVerticalRate, ftToM } from './lib/units.js';

const altOf = (p) => p.altitudeFt ?? p.altitudeGeomFt;
const altText = (p, units) => (p.onGround ? 'On ground' : formatAltitude(altOf(p), units));
const colorOf = (p) => altitudeColor(altOf(p), p.onGround);
const heading = (d) => `${String(Math.round(d) % 360).padStart(3, '0')}° ${compassPoint(d)}`;

/* ---------- list ---------- */
const rows = new Map();

function makeRow(id, onSelect) {
  const li = document.createElement('li');
  const button = make('button', '', li);
  button.type = 'button';
  const row = { li, button, path: svgPlane(button) };
  row.name = make('span', 'name', button);
  row.right = make('span', 'right', button);
  row.sub = make('span', 'sub', button);
  row.right2 = make('span', 'right2', button);
  button.addEventListener('click', () => onSelect(id));
  return row;
}

export function renderList(planes, { units, selectedId, onSelect, total }) {
  const list = $('list');
  const focused = document.activeElement;
  const keep = new Set(planes.map((p) => p.id));
  for (const [id, row] of rows) {
    if (keep.has(id)) continue;
    row.li.remove();
    rows.delete(id);
  }
  let cursor = list.firstElementChild;
  for (const p of planes) {
    let row = rows.get(p.id);
    if (!row) rows.set(p.id, (row = makeRow(p.id, onSelect)));
    if (row.li === cursor) cursor = cursor.nextElementSibling;
    else list.insertBefore(row.li, cursor);
    const climb = p.onGround || Math.abs(p.verticalRateFpm ?? 0) < 250 ? '' : p.verticalRateFpm > 0 ? ' ↑' : ' ↓';
    setAttr(row.path, 'd', PATHS[shapeFor(p)]);
    setAttr(row.path, 'fill', colorOf(p));
    setAttr(row.path, 'transform', `rotate(${Math.round(p.headingDeg ?? 0)} 12 12)`);
    setText(row.name, planeTitle(p));
    setText(row.sub, [p.type, p.callsign ? p.registration : null].filter(Boolean).join(' · ') || 'Type unknown');
    row.button.style.setProperty('--plane', colorOf(p));
    setText(row.right, `${formatDistance(p.distNm, units)} ${compassPoint(p.bearing)}`);
    setText(row.right2, altText(p, units) + climb);
    setAttr(row.button, 'aria-pressed', String(p.id === selectedId));
    row.button.classList.toggle('old', p.ageMs > 30_000);
  }
  // Moving a row in the DOM drops its focus, so put it back.
  if (focused && focused !== document.activeElement && list.contains(focused)) focused.focus({ preventScroll: true });
  setText($('list-count'), planes.length === total ? `${total} ${total === 1 ? 'plane' : 'planes'}` : `${planes.length} of ${total} planes`);
  setText($('list-toggle'), $('sidebar').classList.contains('expanded') ? 'Hide list' : `List (${planes.length})`);
}

/* ---------- closest card ---------- */
const DOME = { c: 60, r: 46 };
const SVG_NS = 'http://www.w3.org/2000/svg';
const otherDots = [];

/** Sky seen from below: the centre is straight up, the edge is the horizon. */
function domePoint(p) {
  const up = p.elevation === null ? 0 : Math.max(0, Math.min(90, p.elevation));
  const r = (DOME.r * (90 - up)) / 90;
  const a = (p.bearing * Math.PI) / 180;
  return [(DOME.c + r * Math.sin(a)).toFixed(1), (DOME.c - r * Math.cos(a)).toFixed(1)];
}
function drawTicks() {
  let d = '';
  for (let i = 0; i < 72; i += 1) {
    const a = (i * 5 * Math.PI) / 180;
    const len = i % 18 === 0 ? 5 : i % 6 === 0 ? 3.5 : 2;
    const at = (r) => `${(DOME.c + r * Math.sin(a)).toFixed(2)} ${(DOME.c - r * Math.cos(a)).toFixed(2)}`;
    d += `M${at(DOME.r)}L${at(DOME.r - len)}`;
  }
  setAttr($('dome-ticks'), 'd', d);
}

export function renderClosest(p, { units, onSelect, planes, away }) {
  $('closest').hidden = !p;
  if (!p) return;
  if (!$('dome-ticks').hasAttribute('d')) drawTicks();
  const up = p.elevation;
  setText($('closest-dir'), compassPoint(p.bearing));
  setAttr($('closest-arrow'), 'transform', `rotate(${Math.round(p.bearing)} 12 12)`);
  // For another city, "look" only makes sense from there.
  setText($('closest-title'), away ? `Closest to ${away.replace(/^Near /, '')}` : 'Closest plane now');
  setText($('closest-look'), away ? `To the ${compassName(p.bearing)}` : `Look ${compassName(p.bearing)}`);
  setText($('closest-up'), up === null ? 'Height unknown' : up < 0 ? 'Below the horizon' : `${Math.round(up)}° above the horizon`);
  setText($('closest-btn'), `${planeTitle(p)} · ${formatDistance(p.distNm, units)}`);
  $('closest-btn').onclick = () => onSelect(p.id);
  const [x, y] = domePoint(p);
  for (const id of ['dome-dot', 'dome-halo']) {
    setAttr($(id), 'cx', x);
    setAttr($(id), 'cy', y);
    setAttr($(id), 'fill', colorOf(p));
  }
  setAttr($('dome-line'), 'x2', x);
  setAttr($('dome-line'), 'y2', y);
  const others = planes.filter((o) => o !== p && !o.onGround && o.elevation !== null && o.elevation >= 0).slice(0, 80);
  while (otherDots.length < others.length) {
    const dot = document.createElementNS(SVG_NS, 'circle');
    dot.setAttribute('r', '1.8');
    $('dome-others').append(dot);
    otherDots.push(dot);
  }
  otherDots.forEach((dot, i) => {
    setAttr(dot, 'visibility', others[i] ? 'visible' : 'hidden');
    if (!others[i]) return;
    const [ox, oy] = domePoint(others[i]);
    setAttr(dot, 'cx', ox);
    setAttr(dot, 'cy', oy);
    setAttr(dot, 'fill', colorOf(others[i]));
  });
}

/* ---------- detail ---------- */
const stats = new Map();
function stat(label, value) {
  let dd = stats.get(label);
  if (!dd) {
    const box = make('div', '', $('d-stats'));
    make('dt', '', box).textContent = label;
    dd = make('dd', '', box);
    stats.set(label, dd);
  }
  setText(dd, value);
}

const SQUAWKS = { 7500: 'unlawful interference', 7600: 'radio failure', 7700: 'general emergency' };

export function renderDetail(p, { units, lost, left, demo, now }) {
  const ageMs = lost ? now - p.posTime : p.ageMs;
  setText($('d-title'), planeTitle(p));
  setText($('d-sub'), [p.typeName, p.type && `(${p.type})`].filter(Boolean).join(' ') || 'Aircraft type unknown');
  const notes = [];
  if (demo) notes.push('Simulated aircraft, not real.');
  if (left) notes.push('Now outside your radius. Showing the last values inside it.');
  else if (lost) notes.push('Signal lost. Showing the last known values.');
  else if (ageMs > 30_000) notes.push('No recent position. Marker is frozen.');
  if (!demo && SQUAWKS[p.squawk]) notes.push(`Squawk ${p.squawk}: ${SQUAWKS[p.squawk]}.`);
  $('d-warn').hidden = !notes.length;
  setText($('d-warn'), notes.join(' '));
  stat('Callsign', p.callsign ?? 'Unknown');
  stat('Registration', p.registration ?? 'Unknown');
  stat('Altitude', altText(p, units));
  stat('Speed', formatSpeed(p.speedKt, units));
  stat('Heading', p.headingDeg === null ? 'Unknown' : heading(p.headingDeg));
  stat('Vertical', p.onGround ? 'On ground' : formatVerticalRate(p.verticalRateFpm, units));
  stat('Distance', formatDistance(p.distNm, units));
  stat('Direction', heading(p.bearing));
  stat('Position age', formatAge(ageMs));
  const share = p.onGround ? 0 : Math.max(0, Math.min(1, (altOf(p) ?? 0) / LEGEND_MAX_FT));
  $('d-gauge').style.transform = `translateY(${((1 - share) * 100).toFixed(1)}%)`;
  $('detail').style.setProperty('--plane', colorOf(p));
}

const codeOf = (a) => a.iata ?? a.icao ?? '?';
const cityOf = (a) => a.city ?? a.name ?? '';
export function renderRoute(state) {
  const found = state.status === 'found';
  $('d-legs').hidden = !found;
  let text;
  if (found) {
    const { origin, via, destination, airline } = state.route;
    setText($('d-from'), codeOf(origin));
    setText($('d-from-city'), cityOf(origin));
    setText($('d-to'), codeOf(destination));
    setText($('d-to-city'), cityOf(destination));
    text = [airline, via && `via ${cityOf(via)} (${codeOf(via)})`].filter(Boolean).join(', ');
  } else if (state.status === 'loading') text = 'Looking up…';
  else if (state.status === 'no-callsign') text = 'No callsign to look up.';
  else if (state.status === 'demo') text = 'Not looked up for simulated aircraft.';
  else if (state.status === 'unavailable') text = 'Route lookup is unavailable right now.';
  else text = 'No route known for this callsign.';
  setText($('d-route-text'), text);
  $('d-route-note').hidden = !found;
}

/* ---------- legend ---------- */
export function renderLegend(units) {
  const bar = $('legend-bar');
  const ctx = bar.getContext('2d');
  const blocks = 18;
  const w = bar.width / blocks;
  ctx.clearRect(0, 0, bar.width, bar.height);
  for (let i = 0; i < blocks; i += 1) {
    ctx.fillStyle = altitudeColor(((i + 0.5) / blocks) * LEGEND_MAX_FT);
    ctx.fillRect(i * w, 0, w - 4, bar.height);
  }
  setText($('legend-unit'), units === 'metric' ? 'm' : 'ft');
  const ticks = $('legend-ticks');
  ticks.replaceChildren();
  for (const ft of [0, 15000, 30000, 45000]) {
    const span = make('span', '', ticks);
    const v = Math.round((units === 'metric' ? ftToM(ft) : ft) / 100) / 10;
    span.textContent = v === 0 ? '0' : `${v}k${ft === LEGEND_MAX_FT ? '+' : ''}`;
  }
}

/* ---------- status bar ---------- */
let lastMessage = '';
export function renderStatus(status, { data, demo, now }) {
  const bar = $('status');
  setAttr(bar, 'data-tone', status.tone);
  const source = demo ? null : data?.source;
  setText($('st-label'), source && status.kind !== 'expired' ? `${status.label} · ${source.name}` : status.label);
  setText($('st-age'), source && data.fetchedAt !== null ? `Updated ${formatAge(now - data.fetchedAt)} ago` : '');
  const info = source && data.sources.find((s) => s.id === source.id);
  setText($('st-quota'), info && info.remaining !== null
    ? `${info.remaining.toLocaleString('en')}${info.limit ? ` of ${info.limit.toLocaleString('en')}` : ''} requests left today` : '');

  const credit = $('st-credit');
  const key = demo ? 'demo' : source?.id ?? 'none';
  if (credit.dataset.key !== key) {
    credit.dataset.key = key;
    credit.replaceChildren();
    if (demo) credit.textContent = 'No live data in use.';
    else if (source) {
      credit.append('Flight data: ');
      const a = make('a', '', credit);
      a.href = source.home;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = source.name;
    }
  }

  const box = $('message');
  box.hidden = !status.message;
  setAttr(box, 'data-tone', status.tone);
  // Countdowns change every second; only announce real changes of state.
  if (status.message) {
    setAttr(box, 'aria-live', status.kind === lastMessage ? 'off' : 'polite');
    setText(box, status.message);
  }
  lastMessage = status.message ? status.kind : '';

  if (data && !demo) {
    const words = { ready: 'ready', waiting: 'ready', backoff: 'paused after an error', budget: 'daily budget used' };
    setText($('source-status'), data.sources.map((s) => `${s.name}: ${words[s.status]}${s.lastError ? ` (${s.lastError})` : ''}`).join('. ') + '.');
  }
}
