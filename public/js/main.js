import { $, setText } from './dom.js';
import { fetchRoute, Poller } from './api.js';
import { MapView } from './mapview.js';
import { nameFor, PlaceSearch } from './places.js';
import { renderClosest, renderDetail, renderLegend, renderList, renderRoute, renderStatus } from './panels.js';
import { dueAlerts } from './lib/alerts.js';
import { DEMO_HOME, DemoFleet } from './lib/demo.js';
import { WIND_LEVELS } from './lib/fields.js';
import { matchesFilters, planeTitle } from './lib/filters.js';
import { closestAirborne, Fleet } from './lib/fleet.js';
import { bearingDeg, compassName, distanceNm } from './lib/geo.js';
import { canRetry, locateHelp, WAITING_FOR_PROMPT } from './lib/locate.js';
import { loadSettings, ME, remember, samePlace, sanitize, saveSettings, STORAGE_KEY } from './lib/settings.js';
import { deriveStatus } from './lib/status.js';
import { WeatherControl } from './weather.js';
import { formatAltitude, formatDistance } from './lib/units.js';
import { parseCallsign } from './lib/validate.js';

const ALERT_KEY = 'overhead.alerts.v1';
const storage = (() => { try { return window.localStorage; } catch { return null; } })();
const motionQuery = matchMedia('(prefers-reduced-motion: reduce)');
const darkQuery = matchMedia('(prefers-color-scheme: dark)');
const narrowQuery = matchMedia('(max-width: 720px)');
const foldQuery = matchMedia('(max-width: 1000px)');
const smooth = () => !motionQuery.matches;

const HOSTED = 'hosted' in document.documentElement.dataset;
let settings = loadSettings(storage);
let data = null;
let serverOk = true;
let demo = null; // DemoFleet while demo mode is on
let selected = null; // { id, last, routeFor, route }
let listed = [];
let pin = null; // spot on the map whose weather is shown
let pointer = null;
const filters = { search: '', ground: 'all', minFt: null, maxFt: null };
const fleet = new Fleet();

const home = () => (demo ? demo.home : settings.location);
const themeName = () => (settings.theme === 'system' ? (darkQuery.matches ? 'dark' : 'light') : settings.theme);

/* ---------- map ---------- */
const map = new MapView({
  container: $('map'), theme: themeName(), globe: settings.globe, satellite: settings.satellite, tilt: settings.tilt, reducedMotion: () => motionQuery.matches,
  center: settings.location ? [settings.location.lon, settings.location.lat] : [4, 48],
  zoom: settings.location ? 8 : 3.4,
  onPick: ({ lat, lng }) => pickPlace(lat, lng),
  onSelect: (id) => select(id),
  // With weather on, an empty spot on the map can be read; otherwise a click just deselects.
  onEmpty: (at) => {
    if (selected) return select(null);
    pin = at && weatherOn() ? { lat: at.lat, lon: at.lng } : null;
    render();
  },
  onPointer: (at) => {
    pointer = at && { lat: at.lat, lon: at.lng };
    renderWeather();
  },
  onView: (view) => update(view),
  onStyleError: (bad) => { $('map-error').hidden = !bad; },
});

/* ---------- where we are looking ---------- */
/** The name of a place that is not the user's own position, or null. */
const awayName = () => (demo || !settings.location || settings.location.me ? null : settings.location.name);
function here() {
  const name = awayName();
  if (!name) return 'At your location';
  return name.startsWith('Near ') ? name : `In ${name}`;
}

/* ---------- weather ---------- */
const weather = new WeatherControl(map.wind, map.shade, () => renderWeather());
const weatherOn = () => !demo && (settings.wind || settings.rain || settings.clouds);
function syncWeather() {
  weather.update(
    { wind: settings.wind, rain: settings.rain, clouds: settings.clouds, colors: settings.windColors, level: settings.windLevel, allowed: !demo },
    navigator.onLine && document.visibilityState === 'visible',
  );
}
function renderWeather() {
  const h = home();
  const spot = pointer ? { ...pointer, label: 'At the pointer' }
    : pin ? { ...pin, label: 'At the marked spot' }
      : h ? { ...h, label: here() } : null;
  weather.render({ units: settings.units, spot });
  // On smaller screens the details start folded, so the map stays visible.
  const open = !foldQuery.matches || settings.weatherOpen;
  $('wx-body').hidden = !open;
  $('wx-toggle').setAttribute('aria-expanded', String(open));
  $('weather').classList.toggle('open', open);
}
foldQuery.addEventListener('change', () => renderWeather());
$('wx-toggle').addEventListener('click', () => update({ weatherOpen: !settings.weatherOpen }));
// Panels over the map fold down to their title (wide screens only; phones use the sheet).
const FOLD_PANELS = { weather: 'weather', legend: 'legend', closest: 'closest', list: 'side-body', detail: 'detail' };
function renderFolds() {
  for (const btn of document.querySelectorAll('[data-fold]')) {
    const key = btn.dataset.fold;
    const folded = settings.folded.includes(key);
    $(FOLD_PANELS[key]).classList.toggle('folded', folded);
    btn.setAttribute('aria-expanded', String(!folded));
    btn.setAttribute('aria-controls', FOLD_PANELS[key]);
  }
}
// With the list folded the left column has room: the map cards join it when they fit below the cards there.
const mapCards = document.querySelector('.map-cards');
function placeMapCards() {
  const side = $('sidebar');
  let fits = false;
  if (!narrowQuery.matches && $('side-body').classList.contains('folded')) {
    const shown = [...side.children].filter((el) => el.offsetParent);
    const used = shown.length ? shown.at(-1).getBoundingClientRect().bottom : 0;
    fits = used + 10 <= $('map-wrap').getBoundingClientRect().bottom - 16 - mapCards.offsetHeight;
  }
  $('main').classList.toggle('cards-left', fits);
}
new ResizeObserver(placeMapCards).observe($('sidebar'));
new ResizeObserver(placeMapCards).observe(mapCards);
for (const el of $('sidebar').children) new ResizeObserver(placeMapCards).observe(el);
for (const btn of document.querySelectorAll('[data-fold]')) {
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    const key = btn.dataset.fold;
    update({ folded: settings.folded.includes(key) ? settings.folded.filter((k) => k !== key) : [...settings.folded, key] });
  });
}
for (const id of ['wind', 'rain', 'clouds']) $(`wx-${id}`).addEventListener('click', () => update({ [id]: !settings[id] }));
// The words follow the thumb; the forecast is fetched once it is let go.
$('wx-level').addEventListener('input', (e) => weather.showLevel(Number(e.target.value), settings.units));
$('wx-level').addEventListener('change', (e) => update({ windLevel: WIND_LEVELS[Number(e.target.value)].id }));
$('set-wind-colors').addEventListener('change', (e) => update({ windColors: e.target.checked }));
$('set-globe').addEventListener('change', (e) => update({ globe: e.target.checked, tilt: false }));
$('set-satellite').addEventListener('change', (e) => update({ satellite: e.target.checked }));
$('set-tilt').addEventListener('change', (e) => update({ tilt: e.target.checked, globe: false }));

function mapPadding() {
  if (narrowQuery.matches) {
    // Leave room for the legend when the map is tall enough to show it.
    return { left: 20, right: 20, top: $('map').clientHeight > 420 ? 118 : 22, bottom: 70 };
  }
  const side = $('sidebar').getBoundingClientRect().right;
  return { left: side + 24, right: $('detail').hidden ? 40 : 336, top: 40, bottom: 48 };
}
const frameHome = () => requestAnimationFrame(() => map.frame(home(), settings.radius, mapPadding()));

/* ---------- settings ---------- */
function update(patch) {
  settings = sanitize({ ...settings, ...patch });
  saveSettings(storage, settings);
  applySettings();
}

function applySettings() {
  const theme = themeName();
  document.documentElement.dataset.theme = theme;
  $('theme-toggle').setAttribute('aria-label', `Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`);
  map.setTheme(theme);
  renderFolds();
  $('set-units').value = settings.units;
  $('set-theme').value = settings.theme;
  $('set-notify').checked = settings.notify;
  $('set-notify-nm').value = settings.notifyNm;
  setText($('set-notify-out'), formatDistance(settings.notifyNm, settings.units));
  $('radius').value = settings.radius;
  showRadius(settings.radius);
  const h = home();
  setText($('loc-summary'), h
    ? `${demo ? 'Demo at ' : ''}${(demo ? null : settings.location.me ? ME : settings.location.name) ?? `${h.lat.toFixed(2)}, ${h.lon.toFixed(2)}`} · within ${formatDistance(settings.radius, settings.units)}`
    : 'Set your location');
  $('loc-intro').hidden = Boolean(h);
  renderLegend(settings.units);
  WeatherControl.drawScales(settings.units, theme);
  $('set-globe').checked = settings.globe;
  $('set-satellite').checked = settings.satellite;
  $('set-tilt').checked = settings.tilt;
  map.setSatellite(settings.satellite);
  const tilted = map.setTilt(settings.tilt);
  $('set-wind-colors').checked = settings.windColors;
  syncWeather();
  $('height-note').hidden = !settings.tilt;
  if (tilted && !settings.globe) frameHome();
  if (map.setGlobe(settings.globe)) {
    if (!settings.globe) frameHome();
    else requestAnimationFrame(() => map.frameGlobe(home() ?? { lat: 30, lon: 0 }, mapPadding()));
  }
  fillAltitudeFilters();
  syncPolling();
  render();
}
const showRadius = (r) => setText($('radius-out'), formatDistance(Number(r), settings.units));

function fillAltitudeFilters() {
  const steps = [1000, 5000, 10000, 20000, 30000];
  const f = (ft) => (settings.units === 'metric' ? formatAltitude(Math.round((ft * 0.3048) / 100) * 100 / 0.3048, 'metric') : formatAltitude(ft, 'aviation'));
  for (const [id, label, word] of [['alt-min', 'Any low', 'From'], ['alt-max', 'Any high', 'To']]) {
    const el = $(id);
    const value = el.value;
    el.replaceChildren(new Option(label, ''), ...steps.map((s) => new Option(`${word} ${f(s)}`, String(s))));
    el.value = value;
  }
}

/* ---------- location ---------- */
function setLocation(location) {
  locateRun += 1;
  retryWhenAllowed = false;
  locateBusy(false);
  locateNote('');
  setPicking(false);
  showLocError('');
  if (demo) stopDemo();
  fleet.clear();
  data = null;
  select(null);
  pin = null;
  const named = location.name || location.me;
  update({ location, recent: named ? remember(settings.recent, location) : settings.recent });
  poller.reset();
  openLocation(false);
  frameHome();
}
function showLocError(text) {
  $('loc-error').hidden = !text;
  setText($('loc-error'), text);
  if (text) $('loc-text').setAttribute('aria-invalid', 'true');
  else $('loc-text').removeAttribute('aria-invalid');
}
function openLocation(open) {
  $('loc-panel').hidden = !open;
  $('loc-toggle').setAttribute('aria-expanded', String(open));
}
function setPicking(on) {
  map.setPicking(on);
  $('pick-banner').hidden = !on;
  render();
}

$('loc-toggle').addEventListener('click', () => openLocation($('loc-panel').hidden));
$('loc-pick').addEventListener('click', () => setPicking(true));
$('pick-cancel').addEventListener('click', () => setPicking(false));

/* Browser location: only ever requested from a click. */
let locateRun = 0; // a newer request, or any other way of setting the location, cancels older ones
let retryWhenAllowed = false;

const geoPermission = async () => {
  try { return await navigator.permissions.query({ name: 'geolocation' }); } catch { return null; }
};
function locateBusy(on) {
  for (const id of ['loc-gps', 'loc-quick']) {
    $(id).disabled = on;
    $(id).setAttribute('aria-busy', String(on));
  }
  setText($('loc-gps'), on ? 'Locating…' : 'Use my location');
}
function locateNote(text) {
  $('loc-note').hidden = !text;
  setText($('loc-note'), text);
}
const askPosition = (options) => new Promise((resolve, reject) => {
  navigator.geolocation.getCurrentPosition(resolve, reject, options);
});

async function locate() {
  const run = ++locateRun;
  setPicking(false);
  showLocError('');
  locateNote('');
  if (!navigator.geolocation) {
    openLocation(true);
    return showLocError('This browser has no location service. Pick on the map or type coordinates.');
  }
  locateBusy(true);
  // A prompt can be hidden in the address bar, and then no answer ever comes.
  const nudge = setTimeout(async () => {
    const state = (await geoPermission())?.state;
    if (run !== locateRun || state === 'granted') return;
    openLocation(true);
    locateNote(WAITING_FOR_PROMPT);
    locateBusy(false);
  }, 5000);
  const first = askPosition({ timeout: 12_000, maximumAge: 300_000 });
  try {
    const { coords } = await first.catch((err) => {
      if (!canRetry(err.code) || run !== locateRun) throw err;
      locateNote('Still looking for your location…');
      return askPosition({ timeout: 25_000, enableHighAccuracy: true });
    });
    clearTimeout(nudge);
    if (run !== locateRun) return;
    setLocation({ lat: coords.latitude, lon: coords.longitude, name: ME, me: true });
  } catch (err) {
    clearTimeout(nudge);
    const permission = await geoPermission();
    if (run !== locateRun) return;
    locateBusy(false);
    locateNote('');
    openLocation(true);
    showLocError(locateHelp(err.code, permission?.state ?? 'unknown'));
    if (permission?.state === 'denied') {
      retryWhenAllowed = true;
      permission.onchange = () => {
        if (permission.state !== 'granted' || !retryWhenAllowed) return;
        retryWhenAllowed = false;
        locate();
      };
    }
  }
}
$('loc-gps').addEventListener('click', locate);
$('loc-quick').addEventListener('click', locate);
/** A spot picked on the map gets the name of the nearest city once that is known. */
async function pickPlace(lat, lon) {
  setLocation({ lat, lon, name: null });
  const name = await nameFor(lat, lon);
  if (!name || demo || !samePlace(settings.location, { lat, lon })) return;
  const location = { ...settings.location, name };
  update({ location, recent: remember(settings.recent, location) });
}
new PlaceSearch({
  recent: () => settings.recent.filter((p) => !samePlace(p, settings.location)),
  onPlace: (p) => setLocation({ ...p, me: false }),
  onLocate: locate,
  onError: showLocError,
});
$('radius').addEventListener('input', (e) => showRadius(e.target.value));
$('radius').addEventListener('change', (e) => { update({ radius: Number(e.target.value) }); frameHome(); });

/* ---------- live data ---------- */
const poller = new Poller({
  onData(next) {
    serverOk = true;
    // An unchanged answer leaves out the aircraft we already have.
    const aircraft = next.aircraft;
    const first = !data?.fetchedAt && next.fetchedAt;
    data = next;
    if (aircraft) fleet.ingest(aircraft, Date.now(), { smooth: smooth() });
    checkAlerts();
    render();
    // On a phone the closest-plane card has just appeared and made the map shorter.
    if (first && narrowQuery.matches) frameHome();
  },
  onFailure(count) {
    serverOk = count < 2;
    render();
  },
});

function syncPolling() {
  poller.setArea(settings.location, settings.radius);
  poller.setRunning(!demo && Boolean(settings.location) && navigator.onLine && document.visibilityState === 'visible');
}
document.addEventListener('visibilitychange', () => { syncPolling(); syncWeather(); render(); });
window.addEventListener('online', () => {
  syncPolling();
  syncWeather();
  if (!$('map-error').hidden) map.loadStyle();
  render();
});
window.addEventListener('offline', () => { syncPolling(); syncWeather(); render(); });

/* ---------- demo mode ---------- */
function startDemo() {
  pin = null;
  setPicking(false);
  select(null);
  fleet.clear();
  demo = new DemoFleet(settings.location ?? DEMO_HOME, settings.radius, Date.now());
  stepDemo();
  document.title = 'SIMULATED DATA · Overhead';
  $('demo-banner').hidden = false;
  $('settings').close();
  openLocation(false);
  applySettings();
  frameHome();
}
function stopDemo() {
  demo = null;
  data = null;
  fleet.clear();
  select(null);
  document.title = 'Overhead';
  $('demo-banner').hidden = true;
  if (!settings.location) openLocation(true);
  applySettings();
}
let demoAt = 0;
function stepDemo() {
  demoAt = Date.now();
  if (demo.radius !== settings.radius) demo = new DemoFleet(demo.home, settings.radius, demoAt);
  fleet.ingest(demo.report(demoAt), demoAt, { smooth: smooth() });
}
$('demo-start').addEventListener('click', startDemo);
$('demo-exit').addEventListener('click', () => { stopDemo(); if (settings.location) frameHome(); });

/* ---------- selection ---------- */
function select(id) {
  if (id === null) {
    if (!selected) return;
    const back = selected.returnTo;
    selected = null;
    $('detail').hidden = true;
    $('app').classList.remove('has-detail');
    if (back?.isConnected && !back.closest('[hidden]')) back.focus({ preventScroll: true });
    return render();
  }
  const hadFocusInList = $('sidebar').contains(document.activeElement);
  selected = { id, last: null, routeFor: undefined, returnTo: hadFocusInList ? document.activeElement : selected?.returnTo };
  $('detail').hidden = false;
  $('app').classList.add('has-detail');
  render();
  if (hadFocusInList) $('detail').focus({ preventScroll: true });
  // Wait for the layout to settle: on a phone the map has just changed height.
  requestAnimationFrame(() => { if (selected?.last && home()) map.reveal(selected.last, mapPadding()); });
}
$('d-close').addEventListener('click', () => select(null));
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || $('settings').open) return;
  if (map.picking) setPicking(false);
  else if (e.target === $('search') && e.target.value) return;
  else if (selected) select(null);
  else if (pin) { pin = null; render(); }
});

function updateRoute() {
  const callsign = selected.last.callsign;
  const key = demo ? 'demo' : callsign;
  if (HOSTED || selected.routeFor === key) return; // routes may not be published, so only local copies have them
  selected.routeFor = key;
  if (demo) return renderRoute({ status: 'demo' });
  const valid = parseCallsign(callsign);
  if (!valid) return renderRoute({ status: 'no-callsign' });
  renderRoute({ status: 'loading' });
  const mine = selected;
  fetchRoute(valid).then((result) => {
    if (selected === mine && mine.routeFor === key) renderRoute(result);
  });
}

/* ---------- notifications ---------- */
$('set-notify').addEventListener('change', async (e) => {
  const on = e.target.checked;
  if (!on) return update({ notify: false });
  const hint = $('notify-hint');
  if (!('Notification' in window)) {
    e.target.checked = false;
    return setText(hint, 'This browser does not support notifications.');
  }
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') setText(hint, 'Notifications are blocked for this page. Allow them in the browser settings first.');
  update({ notify: permission === 'granted' });
});
$('set-notify-nm').addEventListener('input', (e) => update({ notifyNm: Number(e.target.value) }));

function checkAlerts() {
  if (!settings.notify || demo || !settings.location || !('Notification' in window) || Notification.permission !== 'granted') return;
  const run = () => {
    const now = Date.now();
    let log = {};
    try { log = JSON.parse(storage.getItem(ALERT_KEY)) ?? {}; } catch { /* none yet */ }
    const planes = fleet.view(settings.location, settings.radius, now, { smooth: smooth() });
    const { due, log: next } = dueAlerts(planes, log, { now, limitNm: settings.notifyNm });
    try { storage.setItem(ALERT_KEY, JSON.stringify(next)); } catch { /* private mode */ }
    for (const p of due) {
      const body = [p.type, `${formatDistance(p.distNm, settings.units)} to the ${compassName(p.bearing)}`,
        Number.isFinite(p.altitudeFt) ? formatAltitude(p.altitudeFt, settings.units) : null].filter(Boolean).join(', ');
      try {
        const n = new Notification(awayName() ? `${planeTitle(p)} is close to ${awayName().replace(/^Near /, '')}` : `${planeTitle(p)} is close`, { body, tag: `overhead-${p.id}` });
        n.onclick = () => { window.focus(); select(p.id); n.close(); };
      } catch { /* some mobile browsers only allow service worker notifications */ }
    }
  };
  // The lock stops two visible windows announcing the same plane.
  if (navigator.locks) navigator.locks.request('overhead-alerts', run);
  else run();
}

/* ---------- other controls ---------- */
$('theme-toggle').addEventListener('click', () => update({ theme: themeName() === 'dark' ? 'light' : 'dark' }));
$('settings-open').addEventListener('click', () => $('settings').showModal());
$('settings-close').addEventListener('click', () => $('settings').close());
$('settings').addEventListener('click', (e) => { if (e.target === $('settings')) $('settings').close(); });
$('set-units').addEventListener('change', (e) => update({ units: e.target.value }));
$('set-theme').addEventListener('change', (e) => update({ theme: e.target.value }));
$('map-retry').addEventListener('click', () => map.loadStyle());
$('list-toggle').addEventListener('click', () => {
  const open = $('sidebar').classList.toggle('expanded');
  $('list-toggle').setAttribute('aria-expanded', String(open));
  if (open) openLocation(false);
  $('app').classList.toggle('list-open', open);
  render();
  frameHome();
});
$('search').addEventListener('input', (e) => { filters.search = e.target.value; render(); });
$('ground').addEventListener('change', (e) => { filters.ground = e.target.value; render(); });
for (const [id, key] of [['alt-min', 'minFt'], ['alt-max', 'maxFt']]) {
  $(id).addEventListener('change', (e) => { filters[key] = e.target.value ? Number(e.target.value) : null; render(); });
}
darkQuery.addEventListener('change', applySettings);
motionQuery.addEventListener('change', () => map.wind.rebuild());
// Every tab shares one location, so several tabs still need only one set of requests.
window.addEventListener('storage', (e) => {
  if (e.key !== STORAGE_KEY && e.key !== null) return;
  const before = JSON.stringify(settings.location);
  settings = loadSettings(storage);
  if (JSON.stringify(settings.location) !== before && !demo) {
    fleet.clear();
    data = null;
    select(null);
    openLocation(!settings.location);
    frameHome();
  }
  applySettings();
});

/* ---------- rendering ---------- */
function currentPlanes(now) {
  return home() ? fleet.view(home(), settings.radius, now, { smooth: smooth() }) : [];
}
function drawScene(planes) {
  const shown = planes.filter((p) => p.id === selected?.id || matchesFilters(p, filters));
  map.setScene({
    planes: shown, home: home(), radius: settings.radius, selectedId: selected?.id ?? null,
    trail: selected ? fleet.trail(selected.id) : [], units: settings.units, pin: weatherOn() ? pin : null, closestId: closestAirborne(planes)?.id ?? null,
  });
}

/** Full update of the panels: on new data, on input, and once a second. */
function render() {
  const now = Date.now();
  fleet.prune(now);
  const planes = currentPlanes(now);
  listed = planes.filter((p) => matchesFilters(p, filters));
  const online = navigator.onLine;
  const status = deriveStatus({
    demo: Boolean(demo), location: settings.location, online, serverOk, data, shown: listed.length, inRange: planes.length,
    now, radius: settings.radius, units: settings.units, hosted: HOSTED,
  });
  renderStatus(status, { data, demo: Boolean(demo), now });
  renderList(listed, { units: settings.units, selectedId: selected?.id, onSelect: select, total: planes.length });
  renderClosest(closestAirborne(planes), { units: settings.units, onSelect: select, planes, away: awayName() });
  if (selected) {
    const live = planes.find((p) => p.id === selected.id);
    if (live) selected.last = live;
    if (selected.last) {
      const h = home();
      const p = live ?? { ...selected.last, distNm: distanceNm(h.lat, h.lon, selected.last.lat, selected.last.lon), bearing: bearingDeg(h.lat, h.lon, selected.last.lat, selected.last.lon) };
      renderDetail(p, { units: settings.units, lost: !live, left: !live && fleet.has(selected.id), demo: Boolean(demo), now });
      updateRoute();
    } else if (!live) select(null);
  }
  renderWeather();
  drawScene(planes);
}

setInterval(() => {
  if (document.visibilityState !== 'visible') return;
  if (demo && Date.now() - demoAt >= 2000) stepDemo();
  render();
}, 1000);

let lastFrame = performance.now();
function frame(t) {
  const dt = Math.min(250, t - lastFrame);
  lastFrame = t;
  map.wind.frame(t);
  if (smooth()) {
    fleet.stepHeadings(dt);
    drawScene(currentPlanes(Date.now()));
  }
  requestAnimationFrame(frame);
}

openLocation(!settings.location);
applySettings();
if (settings.location) frameHome();
requestAnimationFrame(frame);
