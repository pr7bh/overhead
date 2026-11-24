import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { clock } from './helpers.js';
import { decodeGrib2 } from '../server/grib2.js';
import { Ledger } from '../server/ledger.js';
import { ParseError } from '../server/normalize.js';
import { UpstreamError } from '../server/upstream.js';
import { byteRanges, createForecast, FORECAST_DAILY_BUDGET, gfsPath, packField, partsOf } from '../server/forecast.js';
import { describeRain, describeWind, Grid, parseGrid, pixelsPerSecond, rainRate } from '../public/js/lib/grid.js';
import { colorTable, LEGENDS, SCALES, shadeAt, shadeBytes, shadeColor, shadeTile } from '../public/js/lib/shading.js';
import { forecastField, WIND_LEVELS } from '../public/js/lib/fields.js';

const file = fs.readFileSync(new URL('./fixtures/gfs-wind.grb2', import.meta.url));
const weatherFile = fs.readFileSync(new URL('./fixtures/gfs-weather.grb2', import.meta.url));
const near = (a, b, tol) => assert.ok(Math.abs(a - b) <= tol, `${a} is not within ${tol} of ${b}`);
const bufferOf = (b) => b.buffer.slice(b.byteOffset, b.byteOffset + b.length);

test('grib: decodes a real NOAA cut-out', () => {
  const m = decodeGrib2(file);
  assert.equal(m.length, 4);
  const u = m.find((x) => x.parameter === 2 && x.levelType === 103);
  assert.deepEqual({ ...u.grid }, { nx: 17, ny: 13, northward: true, lat0: 52, lon0: 357, dLon: 0.25, dLat: 0.25 });
  assert.equal(u.runTime, Date.UTC(2026, 10, 24, 12));
  assert.equal(u.forecastHour, 10);
  // Checked against Open-Meteo for the same model hour at 51.5 N, 0 E: 3.4 m/s from 102 degrees.
  const v = m.find((x) => x.parameter === 3 && x.levelType === 103);
  const at = 2 * 17 + 12;
  const w = describeWind({ u: u.values[at], v: v.values[at] });
  near((w.speedKt * 1852) / 3600, 3.4, 0.1);
  near(w.fromDeg, 102, 1.5);
});

test('grib: damaged files are refused, never misread or fatal', () => {
  for (const n of [1, 15, 19, 60, 200, file.length - 5]) assert.throws(() => decodeGrib2(file.subarray(0, n)), ParseError);
  assert.throws(() => decodeGrib2(Buffer.from('<html>not a grib file, sorry</html>')), ParseError);
  let seed = 1;
  const rand = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  for (let i = 0; i < 3000; i += 1) {
    const bad = Buffer.from(file);
    for (let k = 0; k < 3; k += 1) bad[rand(bad.length)] = rand(256);
    try {
      decodeGrib2(bad);
    } catch (err) {
      assert.ok(err instanceof ParseError, `${err.name}: ${err.message}`);
    }
  }
});

test('pack and parse wind: the browser sees what NOAA sent', () => {
  const body = packField(file, 'wind-surface', { validTime: 5, global: false });
  const grid = parseGrid(bufferOf(body));
  assert.equal(grid.head.id, 'wind-surface');
  assert.equal(grid.head.validTime, 5);
  const u = decodeGrib2(file).find((x) => x.parameter === 2 && x.levelType === 103);
  near(grid.sample(51.5, 0).u, u.values[2 * 17 + 12], 0.006);
  assert.throws(() => packField(file, 'wind-surface', { validTime: 5 }), ParseError, 'must be worldwide');
  assert.throws(() => packField(file, 'wind-500', { validTime: 5, global: false }), ParseError, 'level is not in the file');
  assert.throws(() => packField(file, 'rain', { validTime: 5, global: false }), ParseError);
  assert.throws(() => parseGrid(bufferOf(body.subarray(0, body.length - 2))));
  assert.throws(() => parseGrid(new ArrayBuffer(8)));
});

test('pack rain and cloud: units, snow share, and never the averages in the same file', () => {
  const messages = decodeGrib2(weatherFile);
  assert.equal(messages.filter((m) => m.template === 8).length, 3, 'the cut-out also holds averages');
  const now = (category, parameter) => messages.find((m) => m.template === 0 && m.category === category && m.parameter === parameter);
  const rain = parseGrid(bufferOf(packField(weatherFile, 'rain', { validTime: 1, global: false })));
  const cloud = parseGrid(bufferOf(packField(weatherFile, 'cloud', { validTime: 1, global: false })));
  assert.deepEqual([rain.parts.length, cloud.parts.length], [2, 1]);
  const { nx, ny, lat0, lon0 } = rain.head;
  let wet = 0;
  let snowy = 0;
  for (let y = 0; y < ny - 1; y += 1) {
    for (let x = 0; x < nx - 1; x += 1) {
      const [lat, lon] = [lat0 - y * 0.25, lon0 + x * 0.25];
      const [mm, snow] = rain.values(lat, lon);
      near(mm, now(1, 7).values[y * nx + x] * 3600, 0.006);
      near(snow, now(1, 195).values[y * nx + x], 0.001);
      near(cloud.values(lat, lon)[0], now(6, 1).values[y * nx + x], 0.006);
      wet += mm > 0.1;
      snowy += snow > 0.5;
    }
  }
  assert.ok(wet > 20 && snowy > 20, 'the sample really contains both');
});

test('field names: only known ones are accepted', () => {
  for (const id of ['rain', 'cloud', 'wind-surface', 'wind-250']) assert.equal(forecastField(id), id);
  for (const id of ['', null, 5, 'wind-', 'wind-999', 'snow', '__proto__', 'constructor', 'wind-surface ']) {
    assert.equal(forecastField(id), null, String(id));
    assert.ok(!partsOf(id)?.[0]?.name);
  }
});

test('rain in words', () => {
  assert.equal(describeRain(0.05, 0), 'Dry');
  assert.equal(describeRain(NaN, 0), 'Dry');
  assert.equal(describeRain(0.6, 0), 'Light rain');
  assert.equal(describeRain(4, 1), 'Steady snow');
  assert.equal(describeRain(22.4, 0.2), 'Heavy rain');
  assert.deepEqual([0.05, 0.64, 22.4].map(rainRate), [null, '0.6 mm/h', '22 mm/h']);
});

test('sampling: bilinear, and continuous across 180 and 0 degrees and at the poles', () => {
  const head = { nx: 4, ny: 3, lat0: 90, lon0: 0, dLat: 90, dLon: 90 };
  const f = new Grid(head, [Int16Array.from([0, 0, 0, 0, 100, 200, 300, 400, 0, 0, 0, 0]), new Int16Array(12)]);
  assert.equal(f.sample(0, 0).u, 1);
  assert.equal(f.sample(0, 45).u, 1.5);
  assert.equal(f.sample(0, -45).u, 2.5); // between 270 and 360, wrapping to the first column
  assert.equal(f.sample(0, 359.9999).u.toFixed(3), '1.000');
  near(f.sample(0, 179.999).u, f.sample(0, -179.999).u, 0.001);
  assert.equal(f.sample(45, 0).u, 0.5);
  assert.equal(f.sample(95, 0).u, 0);
  assert.equal(f.sample(-95, 0).u, 0);
  assert.equal(f.sample(NaN, 0), null);
});

test('wind direction is where it blows from; speed is in knots', () => {
  const from = (u, v) => Math.round(describeWind({ u, v }).fromDeg) % 360;
  assert.equal(from(0, -10), 0, 'blowing south comes from the north');
  assert.equal(from(-10, 0), 90);
  assert.equal(from(0, 10), 180);
  assert.equal(from(10, 0), 270);
  near(describeWind({ u: 3, v: 4 }).speedKt, 9.72, 0.01);
  assert.equal(pixelsPerSecond(0), 0);
  assert.ok(pixelsPerSecond(60) > pixelsPerSecond(10) && pixelsPerSecond(60) < 250);
});

test('file names and byte ranges', () => {
  assert.equal(gfsPath(Date.UTC(2026, 0, 5, 6), 4), 'gfs.20260105/06/atmos/gfs.t06z.pgrb2.0p25.f004');
  const idx = [
    '1:0:d=1:UGRD:850 mb:4 hour fcst:', '2:100:d=1:VGRD:850 mb:4 hour fcst:', '3:250:d=1:PRATE:surface:0-4 hour ave fcst:',
    '4:300:d=1:PRATE:surface:4 hour fcst:', '5:400:d=1:TMP:surface:4 hour fcst:', '6:500:d=1:CSNOW:surface:4 hour fcst:', '7:600:d=1:TMP:2 m:4 hour fcst:',
  ].join('\n');
  assert.deepEqual(byteRanges(idx, partsOf('wind-850')), [{ start: 0, end: 249 }], 'neighbours share one download');
  assert.deepEqual(byteRanges(idx, partsOf('rain')), [{ start: 300, end: 399 }, { start: 500, end: 599 }], 'skips the average');
  assert.throws(() => byteRanges(idx, partsOf('cloud')), ParseError);
  assert.throws(() => byteRanges(idx.replace(':250:', ':99999999999:'), partsOf('wind-850')), ParseError);
  assert.throws(() => byteRanges('<html>', partsOf('rain')), ParseError);
  assert.equal(new Set(WIND_LEVELS.map((l) => l.id)).size, WIND_LEVELS.length);
});

const IDX = [...WIND_LEVELS.flatMap((l) => [['UGRD', l.grib], ['VGRD', l.grib], ['TMP', l.grib]]), ['PRATE', 'surface'], ['TMP', 'x'], ['CSNOW', 'surface'], ['TCDC', 'entire atmosphere'], ['TMP', 'y']]
  .map(([name, level], i) => `${i + 1}:${i * 100}:d=1:${name}:${level}:4 hour fcst:`).join('\n');
function rig(reply = () => {}, start = Date.UTC(2026, 10, 25, 12, 10)) {
  const now = clock(start);
  const calls = [];
  const request = async (url, opts) => {
    calls.push(url);
    const special = reply(url);
    if (special instanceof Error) throw special;
    if (url.endsWith('.idx')) return { body: Buffer.from(IDX) };
    const [, from, to] = /bytes=(\d+)-(\d+)/.exec(opts.headers.Range);
    return { body: Buffer.alloc(to - from + 1) };
  };
  const ledger = new Ledger({ now });
  const forecast = createForecast({ ledger, request, now, pack: (b, id, o) => Buffer.from(`${id}@${o.validTime}:${b.length}`) });
  return { now, calls, ledger, forecast };
}

test('forecast: one download per field and hour, shared, and only on request', async () => {
  const r = rig();
  assert.equal(r.calls.length, 0);
  const [a, b] = await Promise.all([r.forecast.get('wind-surface'), r.forecast.get('wind-surface')]);
  assert.equal(a, b);
  assert.equal(a.validTime, Date.UTC(2026, 10, 25, 12));
  assert.equal(r.calls.length, 2, 'index plus data');
  assert.match(r.calls[1], /gfs\.20261125\/06\/atmos\/gfs\.t06z\.pgrb2\.0p25\.f006$/);
  await r.forecast.get('cloud');
  assert.equal(r.calls.length, 3, 'the index is reused');
  assert.match((await r.forecast.get('rain')).body.toString(), /:200$/, 'rain joins two downloads');
  assert.equal(r.calls.length, 5);
  r.now.advance(15 * 60_000);
  await r.forecast.get('wind-surface');
  assert.equal(r.calls.length, 5);
  r.now.advance(10 * 60_000); // 12:35, so 13:00 is now the nearest hour
  assert.equal((await r.forecast.get('wind-surface')).validTime, Date.UTC(2026, 10, 25, 13));
  assert.equal(await r.forecast.get('nonsense'), null);
});

test('forecast: an unpublished run falls back to the one before, without hammering', async () => {
  const r = rig((url) => (url.includes('/06/atmos') ? new UpstreamError('http', { status: 404 }) : null));
  assert.ok(await r.forecast.get('wind-surface'));
  assert.equal(r.calls.filter((u) => u.includes('/06/atmos')).length, 1);
  assert.ok(await r.forecast.get('rain'));
  assert.equal(r.calls.filter((u) => u.includes('/06/atmos')).length, 1, 'not asked again for 15 minutes');
});

test('forecast: uses the second host, then backs off when both fail', async () => {
  const second = rig((url) => (url.includes('amazonaws') ? new UpstreamError('network') : null));
  assert.ok(await second.forecast.get('cloud'));
  const r = rig(() => new UpstreamError('timeout'));
  assert.equal(await r.forecast.get('cloud'), null);
  const n = r.calls.length;
  await r.forecast.get('rain');
  assert.equal(r.calls.length, n, 'waiting');
  r.now.advance(61_000);
  await r.forecast.get('rain');
  assert.ok(r.calls.length > n);
});

test('forecast: keeps an older one for 3 hours at most, and stops at the daily budget', async () => {
  let broken = false;
  const r = rig(() => (broken ? new UpstreamError('network') : null));
  await r.forecast.get('rain');
  broken = true;
  r.now.advance(2 * 3_600_000);
  assert.ok(await r.forecast.get('rain'));
  r.now.advance(1.5 * 3_600_000);
  assert.equal(await r.forecast.get('rain'), null);
  const full = rig();
  for (let i = 0; i < FORECAST_DAILY_BUDGET; i += 1) full.ledger.spend('noaa', 1);
  assert.equal(await full.forecast.get('rain'), null);
  assert.equal(full.calls.length, 0);
});

test('forecast: no request ever contains a location', async () => {
  const r = rig();
  for (const id of ['rain', 'cloud', ...WIND_LEVELS.map((l) => `wind-${l.id}`)]) assert.ok(await r.forecast.get(id), id);
  for (const u of r.calls) assert.match(u, /^https:\/\/[a-z0-9.-]+\/(global-forecast-system\/)?gfs\.\d{8}\/\d\d\/atmos\/gfs\.t\d\dz\.pgrb2\.0p25\.f\d{3}(\.idx)?$/);
});

test('map colours: nothing is clear, more is different, and none are blue or purple', () => {
  for (const theme of ['dark', 'light']) {
    for (const kind of Object.keys(SCALES)) {
      assert.equal(shadeColor(kind, 0, theme)[3], 0, kind);
      assert.equal(shadeColor(kind, NaN, theme)[3], 0, kind);
      assert.deepEqual(shadeColor(kind, 1e6, theme), shadeColor(kind, SCALES[kind][theme].at(-1)[0], theme));
      assert.equal(new Set(LEGENDS[kind].map((v) => shadeColor(kind, v, theme).map((x) => x.toFixed(3)).join())).size, LEGENDS[kind].length, kind);
      for (let v = 0; v <= SCALES[kind].top; v += SCALES[kind].top / 200) {
        const [r, g, b] = shadeColor(kind, v, theme);
        assert.ok(b <= Math.max(r, g) + 1e-9, `${kind} ${theme} ${v}: never mostly blue`);
        assert.ok(!(b > g + 12 && r > g + 12 && b > r * 0.85), `${kind} ${theme} ${v}: never purple`);
      }
    }
  }
});

test('tiles: right place, right size, seamless across the world edge', () => {
  const head = { nx: 360, ny: 181, lat0: 90, lon0: 0, dLat: 1, dLon: 1 };
  const u = new Int16Array(360 * 181);
  for (let y = 0; y <= 40; y += 1) u.fill(6000, y * 360, y * 360 + 360); // 60 m/s north of 50 N
  const grid = new Grid(head, [u, new Int16Array(u.length)]);
  const made = shadeBytes('wind', grid);
  assert.equal(made.bytes[0], Math.floor((116.63 * 255) / 200 + 0.5));
  const picture = { head, ...made, table: colorTable('wind', 'dark') };
  const tile = shadeTile(picture, 0, 0, 0, 64);
  assert.equal(tile.length, 64 * 64 * 4);
  const alpha = (x, y) => tile[(y * 64 + x) * 4 + 3];
  assert.ok(alpha(0, 2) > 200 && alpha(63, 2) > 200 && alpha(32, 2) > 200, 'windy north');
  assert.equal(alpha(32, 40), 0, 'calm south');
  const west = shadeTile(picture, 1, 0, 0, 32);
  const east = shadeTile(picture, 1, 1, 0, 32);
  assert.equal(west[3], east[31 * 4 + 3], 'both sides of 180 degrees agree');
});

test('tiles: snow is drawn in its own colours, rain in green', () => {
  const head = { nx: 360, ny: 181, lat0: 90, lon0: 0, dLat: 1, dLon: 1 };
  const rate = new Int16Array(360 * 181).fill(500); // 5 mm/h everywhere
  const snow = new Int16Array(360 * 181);
  snow.fill(100, 0, 360 * 80); // snow in the north
  const grid = new Grid(head, [rate, snow]);
  const picture = { head, ...shadeBytes('rain', grid), table: colorTable('rain', 'dark'), secondTable: colorTable('snow', 'dark') };
  const tile = shadeTile(picture, 0, 0, 0, 64);
  const px = (x, y) => [...tile.slice((y * 64 + x) * 4, (y * 64 + x) * 4 + 3)];
  const [nr, ng] = px(30, 5);
  const [sr, sg] = px(30, 58);
  assert.ok(nr > ng, 'snow is rose');
  assert.ok(sg > sr, 'rain is green');
  assert.deepEqual(shadeAt('rain', grid, 80, 0, 'dark'), shadeColor('snow', 5, 'dark'));
  assert.deepEqual(shadeAt('rain', grid, -40, 0, 'dark'), shadeColor('rain', 5, 'dark'));
});
