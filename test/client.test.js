import fs from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import './helpers.js';
import { dueAlerts, ALERT_EVERY_MS } from '../public/js/lib/alerts.js';
import { shiftTimes } from '../public/js/lib/clock.js';
import { altitudeColor, GROUND_COLOR, UNKNOWN_COLOR } from '../public/js/lib/color.js';
import { DemoFleet, DEMO_HOME } from '../public/js/lib/demo.js';
import { canRetry, locateHelp } from '../public/js/lib/locate.js';
import { matchesFilters, planeTitle } from '../public/js/lib/filters.js';
import { closestAirborne, Fleet } from '../public/js/lib/fleet.js';
import { distanceNm } from '../public/js/lib/geo.js';
import { blankStyle, HEIGHT_SCALE, satelliteStyle, themedStyle, withTerrain } from '../public/js/lib/mapstyle.js';
import { DEFAULTS, loadSettings, MAX_RECENT, remember, samePlace, sanitize, saveSettings } from '../public/js/lib/settings.js';
import { describeCity, fold, nearestCity, parseCities, searchCities } from '../public/js/lib/cities.js';
import { deriveStatus } from '../public/js/lib/status.js';

const HOME = { lat: 50, lon: 0 };
const plane = (over = {}) => ({
  id: 'abc123', callsign: 'TST1', registration: 'G-TEST', type: 'A320', typeName: 'AIRBUS', kind: 'plane', onGround: false,
  altitudeFt: 10000, altitudeGeomFt: 10100, speedKt: 360, trackDeg: 90, headingDeg: 90, verticalRateFpm: 0, squawk: null,
  lat: 50, lon: 0.1, posTime: 0, positionSource: 'adsb', ...over,
});

test('fleet: sorts by distance, respects the radius, removes after 60 s', () => {
  const f = new Fleet();
  f.ingest([plane({ id: 'aaaaaa', lon: 0.5 }), plane({ id: 'bbbbbb', lon: 0.1 }), plane({ id: 'cccccc', lon: 3 })], 0);
  assert.deepEqual(f.view(HOME, 25, 0).map((p) => p.id), ['bbbbbb', 'aaaaaa']);
  assert.equal(f.view(HOME, 25, 60_000).length, 2);
  assert.equal(f.view(HOME, 25, 60_001).length, 0);
  f.prune(60_001);
  assert.equal(f.size, 0);
});

test('fleet: a new fix does not make the plane jump', () => {
  const f = new Fleet();
  f.ingest([plane({ speedKt: 360 })], 0);
  const before = f.view(HOME, 100, 10_000)[0];
  f.ingest([plane({ posTime: 10_000, lon: 0.12, trackDeg: 80 })], 10_000);
  const after = f.view(HOME, 100, 10_000)[0];
  assert.ok(distanceNm(before.lat, before.lon, after.lat, after.lon) < 1e-6);
  const later = f.view(HOME, 100, 20_000)[0];
  const ideal = new Fleet();
  ideal.ingest([plane({ posTime: 10_000, lon: 0.12, trackDeg: 80 })], 10_000);
  const want = ideal.view(HOME, 100, 20_000)[0];
  assert.ok(distanceNm(later.lat, later.lon, want.lat, want.lon) < 1e-6, 'and it settles on the true position');
});

test('fleet: reduced motion shows reported positions only', () => {
  const f = new Fleet();
  f.ingest([plane()], 0, { smooth: false });
  assert.equal(f.view(HOME, 100, 20_000, { smooth: false })[0].lon, 0.1);
});

test('fleet: an older fix never replaces a newer one, but identity is kept', () => {
  const f = new Fleet();
  f.ingest([plane({ posTime: 5000, typeName: null })], 5000);
  f.ingest([plane({ posTime: 1000, lon: 0.9, typeName: 'AIRBUS' })], 5000);
  assert.equal(f.view(HOME, 100, 5000)[0].fix.lon, 0.1);
  f.ingest([plane({ posTime: 9000, registration: null, type: null, typeName: null })], 9000);
  const p = f.view(HOME, 100, 9000)[0];
  assert.deepEqual([p.registration, p.type, p.typeName], ['G-TEST', 'A320', 'AIRBUS']);
});

test('fleet: headings ease across north; trail grows only with movement', () => {
  const f = new Fleet();
  f.ingest([plane({ headingDeg: 359 })], 0);
  f.ingest([plane({ headingDeg: 1, posTime: 1000, lon: 0.11 })], 1000);
  f.stepHeadings(100);
  const h = f.view(HOME, 100, 1000)[0].shownHeading;
  assert.ok(h > 359 || h < 1, String(h));
  f.ingest([plane({ posTime: 2000, lon: 0.11 })], 2000);
  assert.equal(f.trail('abc123').length, 2);
});

test('closest plane ignores ground traffic', () => {
  const list = [plane({ id: 'a', onGround: true }), plane({ id: 'b', kind: 'vehicle' }), plane({ id: 'c' })];
  assert.equal(closestAirborne(list).id, 'c');
  assert.equal(closestAirborne([]), null);
});

test('filters: search, altitude and ground', () => {
  assert.ok(matchesFilters(plane(), { search: 'tst a320' }));
  assert.ok(matchesFilters(plane(), { search: 'g-test' }));
  assert.ok(!matchesFilters(plane(), { search: 'zzz' }));
  assert.ok(!matchesFilters(plane(), { ground: 'ground' }));
  assert.ok(!matchesFilters(plane({ onGround: true, altitudeFt: null, altitudeGeomFt: null }), { ground: 'air' }));
  assert.ok(matchesFilters(plane(), { minFt: 10000, maxFt: 10000 }));
  assert.ok(!matchesFilters(plane(), { minFt: 20000 }));
  assert.ok(!matchesFilters(plane({ altitudeFt: null, altitudeGeomFt: null }), { minFt: 1000 }));
  assert.ok(matchesFilters(plane({ onGround: true, altitudeFt: null }), { maxFt: 1000 }));
  assert.equal(planeTitle(plane({ callsign: null, registration: null })), 'ABC123');
});

test('notifications: once per plane per hour, fresh airborne planes only', () => {
  const near = { ...plane(), distNm: 2, ageMs: 1000 };
  const first = dueAlerts([near], {}, { now: 1000, limitNm: 5 });
  assert.equal(first.due.length, 1);
  assert.equal(dueAlerts([near], first.log, { now: 2000, limitNm: 5 }).due.length, 0);
  assert.equal(dueAlerts([near], first.log, { now: 1000 + ALERT_EVERY_MS, limitNm: 5 }).due.length, 1);
  const crowd = Array.from({ length: 8 }, (_, i) => ({ ...near, id: `p${i}` }));
  const wave1 = dueAlerts(crowd, {}, { now: 0, limitNm: 5 });
  const wave2 = dueAlerts(crowd, wave1.log, { now: 10_000, limitNm: 5 });
  assert.deepEqual([wave1.due.length, wave2.due.length], [5, 3], 'a crowd is announced in waves, none lost');
  for (const no of [{ onGround: true }, { distNm: 6 }, { ageMs: 40_000 }, { kind: 'vehicle' }]) {
    assert.equal(dueAlerts([{ ...near, ...no }], {}, { now: 0, limitNm: 5 }).due.length, 0);
  }
  assert.equal(dueAlerts([near], { abc123: 'x', other: NaN }, { now: 5, limitNm: 5 }).due.length, 1);
});

test('settings: defaults, round trip, and hostile storage', () => {
  assert.deepEqual(sanitize(null), { ...DEFAULTS });
  assert.equal(DEFAULTS.notify, false);
  assert.equal(DEFAULTS.globe, false);
  assert.deepEqual([sanitize({ globe: 'yes' }).globe, sanitize({ globe: true }).globe, sanitize({ windLevel: '<b>' }).windLevel], [false, true, 'surface']);
  const layers = (x) => { const { wind, rain, clouds, windColors } = sanitize(x); return [wind, rain, clouds, windColors]; };
  assert.deepEqual(layers({}), [true, false, false, true]);
  assert.deepEqual(layers({ wind: false, rain: true, clouds: 'yes' }), [false, true, false, true]);
  // Settings saved before the layers became buttons.
  assert.deepEqual(layers({ wind: true, shade: 'both' }), [true, true, true, true]);
  assert.deepEqual(layers({ wind: false, shade: 'cloud' }), [false, false, true, true]);
  assert.deepEqual(layers({ wind: true, shade: 'off' }), [true, false, false, false]);
  assert.equal(DEFAULTS.radius, 25);
  const mem = { v: null, getItem() { return this.v; }, setItem(_, x) { this.v = x; } };
  const s = sanitize({ location: { lat: 51.5, lon: -0.12, name: 'London', me: false }, radius: 60, units: 'metric', theme: 'dark', notify: true, notifyNm: 3 });
  saveSettings(mem, s);
  assert.deepEqual(loadSettings(mem), s);
  assert.deepEqual(sanitize({ location: { lat: 900, lon: 0 }, radius: 5000, units: '<b>', theme: 1, notify: 'yes', notifyNm: -1 }), { ...DEFAULTS });
  mem.v = '{broken';
  assert.deepEqual(loadSettings(mem), { ...DEFAULTS });
  assert.deepEqual(loadSettings(null), { ...DEFAULTS });
  assert.equal(saveSettings({ setItem() { throw new Error('full'); } }, s), false);
});

test('status: one clear state for each situation', () => {
  const ok = { state: 'ok', allDown: false, fetchedAt: 1000, nextRefreshAt: 11_000, source: { name: 'adsb.fi' } };
  const base = { demo: false, location: HOME, online: true, serverOk: true, data: ok, shown: 5, inRange: 5, now: 2000, radius: 25, units: 'aviation' };
  const kind = (over) => deriveStatus({ ...base, ...over }).kind;
  assert.equal(kind({}), 'ok');
  assert.equal(kind({ demo: true }), 'demo');
  assert.equal(kind({ location: null }), 'no-location');
  assert.equal(kind({ online: false }), 'offline');
  assert.equal(kind({ serverOk: false }), 'server-down');
  assert.equal(kind({ data: null }), 'loading');
  assert.equal(kind({ data: { ...ok, state: 'loading' } }), 'loading');
  assert.equal(kind({ data: { ...ok, state: 'waiting' } }), 'waiting');
  assert.equal(kind({ data: { ...ok, allDown: true } }), 'all-down');
  assert.equal(kind({ inRange: 0, shown: 0 }), 'empty');
  assert.equal(kind({ inRange: 0, shown: 0, now: 90_000 }), 'expired');
  assert.equal(kind({ shown: 0 }), 'filtered');
  assert.equal(kind({ data: { ...ok, allDown: true }, demo: true }), 'demo');
});

test('demo aircraft are labelled as simulated and stay near home', () => {
  const d = new DemoFleet(DEMO_HOME, 25, 0);
  let list;
  for (let t = 0; t <= 600_000; t += 2000) list = d.report(t);
  assert.equal(list.length, 24);
  for (const p of list) {
    assert.match(p.callsign, /^DEMO/);
    assert.equal(p.positionSource, 'simulated');
    assert.ok(distanceNm(DEMO_HOME.lat, DEMO_HOME.lon, p.lat, p.lon) < 30);
  }
});

test('altitude colours', () => {
  assert.equal(altitudeColor(null, true), GROUND_COLOR);
  assert.equal(altitudeColor(null), UNKNOWN_COLOR);
  assert.equal(altitudeColor(-500), altitudeColor(0));
  assert.equal(altitudeColor(99_000), altitudeColor(45_000));
  assert.notEqual(altitudeColor(2000), altitudeColor(30_000));
});

test('map theming keeps sources and leaves the original untouched', () => {
  const style = { version: 8, sources: { s: { type: 'vector', url: 'u' } }, layers: [
    { id: 'background', type: 'background', paint: { 'background-color': '#fff' } },
    { id: 'poi_r1', type: 'symbol', 'source-layer': 'poi' },
    { id: 'relief', type: 'raster', source: 's' },
    { id: 'water', type: 'fill', 'source-layer': 'water' },
  ] };
  const copy = structuredClone(style);
  const dark = themedStyle(style, 'dark');
  assert.deepEqual(style, copy);
  assert.deepEqual(dark.sources, style.sources);
  assert.deepEqual(dark.layers.map((l) => l.id), ['background', 'water']); // no labels, so no sea tint
  assert.notEqual(dark.layers[0].paint['background-color'], themedStyle(style, 'light').layers[0].paint['background-color']);
  assert.equal(blankStyle('dark').version, 8);
});

test('location help names the actual cause', () => {
  assert.match(locateHelp(1, 'denied'), /blocking location for this page/);
  assert.match(locateHelp(1, 'prompt'), /prompt was closed/);
  for (const code of [1, 2, 3]) assert.match(locateHelp(code, 'granted'), /Location Services/);
  assert.match(locateHelp(1, 'unknown'), /refused/);
  assert.match(locateHelp(2, 'unknown'), /could not be found/);
  assert.deepEqual([1, 2, 3].map(canRetry), [false, true, true]);
});

const CITIES = parseCities(fs.readFileSync(new URL('../public/vendor/geonames/cities.txt', import.meta.url), 'utf8'), (code) => new Intl.DisplayNames(['en'], { type: 'region' }).of(code));
const first = (q) => searchCities(CITIES, q)[0];

test('cities: the list loads and every place is usable', () => {
  assert.ok(CITIES.length > 30_000);
  for (const c of CITIES) assert.ok(c.name && Number.isFinite(c.lat) && Number.isFinite(c.lon), c.name);
});

test('cities: finds what people mean', () => {
  assert.equal(first('tok').name, 'Tokyo');
  assert.equal(first('Delhi').name, 'Delhi');
  assert.equal(first('bombay').name, 'Mumbai');
  assert.equal(first('peking').name, 'Beijing');
  assert.equal(first('sao paulo').name, 'São Paulo');
  assert.equal(first('münchen').name, 'Munich');
  assert.equal(first('東京').name, 'Tokyo');
  assert.equal(first('new yor').name, 'New York City');
  assert.equal(first('york').country, 'United Kingdom');
  assert.equal(first('paris texas').region, 'Texas');
  assert.equal(first('london, uk').country, 'United Kingdom');
  assert.equal(first('london canada').country, 'Canada');
  assert.ok(!searchCities(CITIES, 'paris').some((c) => c.name === 'Warsaw'), 'nicknames stay out');
  assert.ok(!searchCities(CITIES, 'tok').some((c) => c.name === 'Doha'), 'stray spellings stay out');
});

test('cities: odd input is harmless', () => {
  for (const q of ['', '   ', '|', '\t', '...', 'zzzzzz', '<img src=x>', 'a'.repeat(500), '((((', '.*', '\\']) assert.ok(Array.isArray(searchCities(CITIES, q)), q);
  assert.deepEqual(searchCities(CITIES, ''), []);
  assert.deepEqual(searchCities(CITIES, 'qqqqqq'), []);
  assert.ok(searchCities(CITIES, 'a').length <= 7);
  assert.deepEqual(parseCities('broken\nline\twith\tfew\ncols\t\t\tGB\t999\t0\t1'), []);
  assert.equal(fold('  São-Paulo! '), 'sao paulo');
});

test('cities: naming a picked spot, and describing a place', () => {
  assert.equal(nearestCity(CITIES, 51.507, -0.128).country, 'United Kingdom');
  assert.equal(nearestCity(CITIES, 0, -150), null);
  assert.match(describeCity(first('tokyo')), /Japan · [\d.]+ million/);
});

test('recent places: newest first, no repeats, capped, and checked when loaded', () => {
  const p = (name, lat) => ({ lat, lon: 0, name, me: false });
  let list = [];
  for (let i = 0; i < 8; i += 1) list = remember(list, p(`P${i}`, i));
  assert.equal(list.length, MAX_RECENT);
  assert.equal(list[0].name, 'P7');
  list = remember(list, p('P5 again', 5));
  assert.deepEqual([list[0].name, list.length], ['P5 again', MAX_RECENT]);
  assert.ok(samePlace({ lat: 1, lon: 1, me: true }, { lat: 50, lon: 9, me: true }), 'there is only one "my location"');
  const s = sanitize({ recent: [{ lat: 1, lon: 2, name: 'A\u202e\u0000B' }, { lat: 999, lon: 0 }, null, 'x', { lat: 3, lon: 4, name: 'x'.repeat(500) }], location: { lat: 1, lon: 2, name: 7 } });
  assert.deepEqual(s.recent[0], { lat: 1, lon: 2, name: 'AB', me: false });
  assert.equal(s.recent.length, 2);
  assert.equal(s.recent[1].name.length, 60);
  assert.equal(s.location.name, null);
  assert.deepEqual(sanitize({ recent: 'x' }).recent, []);
});

test('answers from a server with another clock are moved onto ours', () => {
  const data = { now: 1000, fetchedAt: 900, nextRefreshAt: 5000, aircraft: [{ id: 'a', posTime: 800 }], sources: [{ id: 's', retryAt: null }] };
  const moved = shiftTimes(data, 61_000);
  assert.deepEqual([moved.now, moved.fetchedAt, moved.nextRefreshAt, moved.aircraft[0].posTime, moved.sources[0].retryAt], [61_000, 60_900, 65_000, 60_800, null]);
  assert.equal(shiftTimes(data, 1200), data, 'small differences are left alone');
  assert.equal(shiftTimes({ ...data, aircraft: null, fetchedAt: null }, 61_000).aircraft, null);
});

test('satellite and 3D styles: imagery under the names, credits kept, original untouched', () => {
  const style = { version: 8, sources: { s: { type: 'vector', url: 'u' } }, layers: [
    { id: 'background', type: 'background' }, { id: 'water', type: 'fill', source: 's', 'source-layer': 'water' },
    { id: 'road', type: 'line', source: 's', 'source-layer': 'transportation' }, { id: 'boundary_2', type: 'line', source: 's', 'source-layer': 'boundary' },
    { id: 'building-3d', type: 'fill-extrusion', source: 's', 'source-layer': 'building', paint: { 'fill-extrusion-height': 9 } },
    { id: 'label_city', type: 'symbol', source: 's', 'source-layer': 'place' },
  ] };
  const copy = structuredClone(style);
  const sat = satelliteStyle(style);
  assert.deepEqual(sat.layers.map((l) => l.id), ['background', 'satellite', 'boundary_2', 'label_city']);
  assert.match(sat.sources.satellite.attribution, /EOX IT Services GmbH \(Contains modified Copernicus Sentinel data 2016 &amp; 2017\)/);
  for (const [base, satellite] of [[sat, true], [themedStyle(style, 'dark'), false]]) {
    const hilly = withTerrain(base, style, { dark: true, satellite });
    const ids = hilly.layers.map((l) => l.id);
    assert.deepEqual(hilly.terrain, { source: 'dem', exaggeration: HEIGHT_SCALE });
    assert.match(hilly.sources.dem.attribution, /Tilezen/);
    assert.ok(ids.indexOf('building-3d') < ids.indexOf('label_city'));
    assert.equal(ids.includes('relief'), !satellite);
  }
  assert.deepEqual(style, copy);
});

test('3D and globe are never both on', () => {
  assert.deepEqual([{ tilt: true, globe: true }, { globe: true }, { tilt: 'x', satellite: 1 }].map((x) => { const s = sanitize(x); return [s.tilt, s.globe, s.satellite]; }),
    [[true, false, false], [false, true, false], [false, false, false]]);
});
