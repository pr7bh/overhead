import test from 'node:test';
import assert from 'node:assert/strict';
import './helpers.js';
import * as u from '../public/js/lib/units.js';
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
