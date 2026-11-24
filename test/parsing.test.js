import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './helpers.js';
import { ParseError, parseOpenSky, parseReadsb, parseRoute, text } from '../server/normalize.js';

const receivedAt = 1_795_554_501_000;
const at = { receivedAt };

test('adsb.fi: full aircraft', () => {
  const [a] = parseReadsb(fixture('adsbfi'), at);
  assert.deepEqual(a, {
    id: '40697b', callsign: 'BAW84PW', registration: 'G-EUYP', type: 'A320', typeName: 'AIRBUS A-320', kind: 'plane',
    onGround: false, altitudeFt: 5025, altitudeGeomFt: 5100, speedKt: 233.7, trackDeg: 263.12, headingDeg: 263.12,
    verticalRateFpm: -640, squawk: '3573', lat: 51.552704, lon: -0.782999, posTime: receivedAt - 117, positionSource: 'adsb',
  });
});

test('adsb.fi: ground aircraft and missing fields', () => {
  const list = parseReadsb(fixture('adsbfi'), at);
  const ground = list.find((a) => a.id === '76cd77');
  assert.equal(ground.onGround, true);
  assert.equal(ground.altitudeFt, null);
  assert.equal(ground.verticalRateFpm, null);
  assert.equal(ground.trackDeg, null, 'no track while parked');
  assert.equal(ground.headingDeg, 118.12, 'falls back to true heading');
  assert.equal(list.find((a) => a.id === '425954').callsign, null);
});

test('adsb.lol: same format', () => {
  const list = parseReadsb(fixture('adsblol'), at);
  assert.equal(list.length, 4);
  assert.equal(list[1].callsign, 'EIN388');
  assert.equal(list[1].altitudeFt, 3000);
  assert.equal(list[0].typeName, null, 'adsb.lol has no desc field');
  assert.equal(list[2].onGround, true);
});

test('OpenSky: rows convert from metric', () => {
  const [a, , ground, noName] = parseOpenSky(fixture('opensky'), at);
  assert.equal(a.id, '46b82a');
  assert.equal(a.callsign, 'AEE2FL');
  assert.ok(Math.abs(a.altitudeFt - 9725) < 1);
  assert.ok(Math.abs(a.altitudeGeomFt - 9775) < 1);
  assert.ok(Math.abs(a.speedKt - 313.3) < 0.1);
  assert.ok(Math.abs(a.verticalRateFpm + 1663) < 1);
  assert.equal(a.lat, 51.361);
  assert.equal(a.lon, 0.0151);
  assert.equal(a.posTime, receivedAt);
  assert.equal(ground.onGround, true);
  assert.equal(ground.altitudeFt, null);
  assert.equal(ground.posTime, receivedAt - 1000);
  assert.equal(noName.callsign, null, 'empty callsign');
});

test('every source yields exactly the same fields', () => {
  const keys = (a) => Object.keys(a).sort();
  const want = keys(parseReadsb(fixture('adsbfi'), at)[0]);
  for (const a of [...parseReadsb(fixture('adsblol'), at), ...parseOpenSky(fixture('opensky'), at)]) assert.deepEqual(keys(a), want);
});

test('position age uses seen_pos, plus any delay in the payload itself', () => {
  const ac = [{ hex: 'abc123', lat: 1, lon: 2, seen_pos: 5 }];
  assert.equal(parseReadsb({ ac }, at)[0].posTime, receivedAt - 5000);
  // The feed was already 4 s old by its own clock, whatever our clock says.
  const [a] = parseReadsb({ ac, now: 1_000_000 }, { receivedAt, serverDate: 1_004_000 });
  assert.equal(a.posTime, receivedAt - 9000);
});

test('stale, unplaceable and undated positions are dropped', () => {
  const ac = [
    { hex: 'aaaaaa', lat: 1, lon: 2, seen_pos: 61 },
    { hex: 'bbbbbb', lat: 1, lon: 2 },
    { hex: 'cccccc', seen_pos: 1 },
    { hex: 'dddddd', lat: 91, lon: 2, seen_pos: 1 },
    { hex: 'eeeeee', lat: 1, lon: 2, seen_pos: 60 },
  ];
  assert.deepEqual(parseReadsb({ ac }, at).map((a) => a.id), ['eeeeee']);
  const row = (id, t) => [id, '', '', t, 1000, 2, 1, 100, false, 1, 1, 0, null, 100, null, false, 0];
  assert.deepEqual(parseOpenSky({ time: 1000, states: [row('aaaaaa', 930), row('bbbbbb', null), row('cccccc', 990)] }, at).map((a) => a.id), ['cccccc']);
});

test('wrong types and absurd values become null instead of reaching the page', () => {
  const [a] = parseReadsb({ ac: [{ hex: 'ABC123', lat: 1, lon: 2, seen_pos: 0, flight: '<img src=x>', r: { a: 1 }, t: 5, alt_baro: '30000', gs: -4, track: 'x', baro_rate: 1e9, squawk: '9999', category: 3 }] }, at);
  assert.equal(a.id, 'abc123');
  for (const k of ['callsign', 'registration', 'type', 'altitudeFt', 'speedKt', 'trackDeg', 'headingDeg', 'verticalRateFpm', 'squawk']) assert.equal(a[k], null, k);
  for (const bad of [null, 5, 'x', [], { hex: 'zzz' }, { hex: '<b>' }]) assert.deepEqual(parseReadsb({ ac: [bad] }, at), []);
});

test('text is length-limited and stripped of control and invisible characters', () => {
  assert.equal(text('  A\u0000B‮C​ \n', 10), 'ABC');
  assert.equal(text('x'.repeat(500), 12).length, 12);
  assert.equal(text('   ', 5), null);
});

test('duplicates keep the freshest position; 360 track becomes 0', () => {
  const list = parseReadsb({ ac: [
    { hex: 'abc123', lat: 1, lon: 2, seen_pos: 9 }, { hex: 'abc123', lat: 3, lon: 2, seen_pos: 1, track: 360 },
  ] }, at);
  assert.equal(list.length, 1);
  assert.equal(list[0].lat, 3);
  assert.equal(list[0].trackDeg, 0);
});

test('unusable payloads are errors; an empty sky is not', () => {
  for (const bad of [null, [], {}, { ac: null }, 'x']) assert.throws(() => parseReadsb(bad, at), ParseError);
  for (const bad of [null, {}, { time: 1 }, { time: 1, states: 'x' }]) assert.throws(() => parseOpenSky(bad, at), ParseError);
  assert.deepEqual(parseReadsb({ ac: [] }, at), []);
  assert.deepEqual(parseOpenSky({ time: 1000, states: null }, at), []);
});

test('adsbdb routes: found, missing, and malformed', () => {
  const r = parseRoute(fixture('route'));
  assert.equal(r.airline, 'British Airways');
  assert.equal(r.origin.iata, 'WAW');
  assert.equal(r.destination.city, 'London');
  assert.equal(r.via, null);
  assert.equal(parseRoute(fixture('route-missing')), null);
  for (const bad of [null, {}, { response: null }, { response: { flightroute: { origin: 'x', destination: {} } } }]) assert.equal(parseRoute(bad), null);
  const noAirline = fixture('route');
  noAirline.response.flightroute.airline = null;
  assert.equal(parseRoute(noAirline).airline, null);
});
