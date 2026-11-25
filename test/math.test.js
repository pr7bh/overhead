import test from 'node:test';
import assert from 'node:assert/strict';
import './helpers.js';
import * as u from '../public/js/lib/units.js';
import * as cam from '../public/js/lib/camera.js';
import * as g from '../public/js/lib/geo.js';
import { angleDelta, extrapolate, isExpired, lerpAngle } from '../public/js/lib/motion.js';

const near = (a, b, tol) => assert.ok(Math.abs(a - b) <= tol, `${a} is not within ${tol} of ${b}`);

test('unit conversion', () => {
  near(u.ftToM(1000), 304.8, 1e-9);
  near(u.mToFt(304.8), 1000, 1e-9);
  near(u.msToKt(100), 194.384, 1e-3);
  near(u.ktToKmh(100), 185.2, 1e-9);
  near(u.nmToKm(10), 18.52, 1e-9);
  near(u.msToFpm(5.08), 1000, 1e-9);
  near(u.fpmToMs(1000), 5.08, 1e-9);
});

test('formatting in both unit systems', () => {
  assert.equal(u.formatAltitude(35000, 'aviation'), '35,000 ft');
  assert.equal(u.formatAltitude(35000, 'metric'), '10,668 m');
  assert.equal(u.formatSpeed(450, 'metric'), '833 km/h');
  assert.equal(u.formatDistance(4.25, 'aviation'), '4.3 nm');
  assert.equal(u.formatDistance(25, 'metric'), '46 km');
  assert.equal(u.formatDistance(9.97, 'aviation'), '10 nm');
  assert.equal(u.formatVerticalRate(-1200, 'aviation'), 'Descending 1,200 ft/min');
  assert.equal(u.formatVerticalRate(1200, 'metric'), 'Climbing 6.1 m/s');
  assert.equal(u.formatVerticalRate(40, 'aviation'), 'Level');
  for (const f of [u.formatAltitude, u.formatSpeed, u.formatDistance, u.formatVerticalRate]) assert.equal(f(null, 'metric'), 'Unknown');
  assert.equal(u.formatAge(90_000), '1 min 30 s');
});

test('distance and bearing', () => {
  near(g.distanceNm(0, 0, 1, 0), 60.04, 0.01);
  near(g.distanceNm(51.4706, -0.4619, 40.6413, -73.7781), 2991, 10); // LHR to JFK
  assert.equal(g.distanceNm(10, 10, 10, 10), 0);
  near(g.distanceNm(0, 179.9, 0, -179.9), 12.01, 0.01);
  near(g.bearingDeg(0, 0, 1, 0), 0, 1e-9);
  near(g.bearingDeg(0, 0, 0, 1), 90, 1e-9);
  near(g.bearingDeg(0, 0, -1, 0), 180, 1e-9);
  near(g.bearingDeg(0, 0, 0, -1), 270, 1e-9);
  near(g.bearingDeg(0, 179.9, 0, -179.9), 90, 1e-9);
  near(g.bearingDeg(51.4706, -0.4619, 40.6413, -73.7781), 288, 1);
});

test('destination reverses distance and bearing, and wraps longitude', () => {
  const d = g.destination(51.5, -0.12, 237, 40);
  near(g.distanceNm(51.5, -0.12, d.lat, d.lon), 40, 1e-6);
  near(g.bearingDeg(51.5, -0.12, d.lat, d.lon), 237, 1e-6);
  const w = g.destination(0, 179.9, 90, 30);
  assert.ok(w.lon < -179 && w.lon >= -180);
});

test('compass names', () => {
  assert.equal(g.compassPoint(0), 'N');
  assert.equal(g.compassPoint(359), 'N');
  assert.equal(g.compassPoint(-45), 'NW');
  assert.equal(g.compassPoint(11.3), 'NNE');
  assert.equal(g.compassName(225), 'southwest');
});

test('elevation angle', () => {
  near(g.elevationDeg(0, 10000), 90, 1e-9);
  near(g.elevationDeg(10, 60761.2), 45, 0.2); // 10 nm out and 10 nm up
  near(g.elevationDeg(10, 6076.12), 5.63, 0.1); // curvature lowers the flat-earth 5.71
  assert.ok(g.elevationDeg(100, 1000) < 0, 'far and low is below the horizon');
  assert.ok(g.elevationDeg(5, 5000, 2000) < g.elevationDeg(5, 5000));
  assert.equal(g.elevationDeg(5, null), null);
  assert.equal(g.elevationDeg(NaN, 100), null);
});

test('bounding boxes near the poles and the antimeridian stay valid', () => {
  const b = g.boundingBox(51.5, -0.12, 26);
  near(b.lamax - b.lamin, 0.866, 0.01);
  assert.ok(b.lomin < -0.8 && b.lomax > 0.5);
  const pole = g.boundingBox(89.9, 0, 50);
  assert.deepEqual([pole.lomin, pole.lomax, pole.lamax], [-180, 180, 90]);
  const pacific = g.boundingBox(0, 179.9, 50);
  assert.equal(pacific.lomax, 180);
  assert.ok(pacific.lomin < 180 && pacific.lomin > 178);
});

test('headings turn the short way across north', () => {
  assert.equal(angleDelta(359, 1), 2);
  assert.equal(angleDelta(1, 359), -2);
  near(lerpAngle(359, 1, 0.5), 0, 1e-9);
  near(lerpAngle(359, 0, 0.5), 359.5, 1e-9);
  near(lerpAngle(0, 359, 0.25), 359.75, 1e-9);
  near(lerpAngle(10, 350, 0.5), 0, 1e-9);
  assert.equal(Math.abs(angleDelta(0, 180)), 180);
  for (let t = 0; t <= 1; t += 0.1) { const h = lerpAngle(359, 1, t); assert.ok(h >= 359 || h <= 1.0001, `${h}`); }
});

test('extrapolation moves along the track, then stops after 30 s', () => {
  const r = { lat: 50, lon: 0, speedKt: 360, trackDeg: 0, posTime: 0 };
  near(g.distanceNm(50, 0, ...Object.values(extrapolate(r, 10_000))), 1, 1e-6);
  near(g.distanceNm(50, 0, ...Object.values(extrapolate(r, 30_000))), 3, 1e-6);
  assert.deepEqual(extrapolate(r, 45_000), extrapolate(r, 30_000));
  assert.deepEqual(extrapolate(r, -5000), { lat: 50, lon: 0 });
  assert.deepEqual(extrapolate({ ...r, trackDeg: null }, 10_000), { lat: 50, lon: 0 });
  assert.equal(isExpired(r, 60_000), false);
  assert.equal(isExpired(r, 60_001), true);
});

test('3D camera: points land where they should, and heights go up the screen', () => {
  // A real camera matrix shape: look at (0.5, 0.5) from above and to the south.
  const tilt = 1;
  const [cy, sy] = [Math.cos(tilt), Math.sin(tilt)];
  const d = 0.01;
  // clip x = f*X, clip y = f*(Y cos + Z sin), w = d + (Y sin - Z cos), with Y pointing north.
  const f = 3;
  const row = { x: [f, 0, 0, -0.5 * f], y: [0, -f * cy, f * sy, 0.5 * f * cy], w: [0, -sy, -cy, 0.5 * sy + d] };
  const m = [row.x[0], row.y[0], 0, row.w[0], row.x[1], row.y[1], 0, row.w[1], row.x[2], row.y[2], 0, row.w[2], row.x[3], row.y[3], 0, row.w[3]];
  const mid = cam.projectPoint(m, 0.5, 0.5, 0, 800, 600);
  near(mid.x, 400, 1e-9);
  near(mid.y, 300, 1e-9);
  assert.ok(cam.projectPoint(m, 0.5, 0.5, 0.001, 800, 600).y < 300, 'higher is further up');
  assert.ok(cam.projectPoint(m, 0.5, 0.499, 0, 800, 600).w > mid.w, 'north is further away');
  assert.equal(cam.projectPoint(m, 0.5, 0.9, 0, 800, 600), null, 'behind the camera');
  const find = cam.groundFinder(m, 800, 600);
  for (const [x, y] of [[0.5, 0.5], [0.5005, 0.4995], [0.499, 0.501]]) {
    const q = cam.projectPoint(m, x, y, 0, 800, 600);
    const back = find(q.x, q.y);
    near(back.x, x, 1e-9);
    near(back.y, y, 1e-9);
  }
  assert.equal(find(400, -100_000), null, 'sky');
  assert.equal(cam.groundFinder(new Array(16).fill(0), 800, 600)(1, 1), null);
});

test('map units convert both ways', () => {
  for (const [lat, lon] of [[51.5, -0.12], [-33.9, 151.2], [0, 180], [80, -179]]) {
    near(cam.latOf(cam.mercY(lat)), lat, 1e-9);
    near(cam.lonOf(cam.mercX(lon)), lon, 1e-9);
  }
  near(cam.mercZ(40_030_228, 0), 1, 1e-3);
  assert.ok(cam.mercZ(1000, 60) > cam.mercZ(1000, 0));
});
