import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { clock, fakeNet, fixture, hostOf } from './helpers.js';
import { createHub } from '../server/hub.js';
import { Ledger, nextUtcMidnight } from '../server/ledger.js';
import { createRoutes } from '../server/routes.js';
import { SOURCES } from '../server/sources.js';
import { getJson, parseRetryAfter, UpstreamError } from '../server/upstream.js';

const AREA = { lat: 51.5, lon: -0.12, radius: 25 };
const FI = 'opendata.adsb.fi';
const LOL = 'api.adsb.lol';
const SKY = 'opensky-network.org';
const bodies = { [FI]: 'adsbfi', [LOL]: 'adsblol', [SKY]: 'opensky' };

/** `broken` maps a host to the reply (or thrown error) it should give instead. */
function rig({ ledger, now = clock() } = {}) {
  const broken = new Map();
  const net = fakeNet(now, (url) => {
    const bad = broken.get(hostOf(url));
    if (bad instanceof Error) throw bad;
    return bad ?? { body: fixture(bodies[hostOf(url)]) };
  });
  const logs = [];
  ledger ??= new Ledger({ now });
  const hub = createHub({ ledger, request: net.request, now, log: (m) => logs.push(m) });
  const ask = async (area = AREA) => { hub.query(area); await hub.settled(); return hub.query(area); };
  return { now, broken, net, hub, ask, ledger, logs, hosts: () => net.calls.map(hostOf) };
}

test('first request reports loading, then data from the primary', async () => {
  const r = rig();
  assert.equal(r.hub.query(AREA).state, 'loading');
  await r.hub.settled();
  const v = r.hub.query(AREA);
  assert.equal(v.state, 'ok');
  assert.equal(v.source.id, 'adsbfi');
  assert.equal(v.aircraft.length, 4);
  assert.equal(r.net.calls[0], 'https://opendata.adsb.fi/api/v3/lat/51.5/lon/-0.12/dist/26');
});

test('many tabs cause no more requests than one, at most one per 10 s', async () => {
  const r = rig();
  for (let i = 0; i < 300; i += 1) { // 5 minutes, 10 tabs asking every second
    for (let tab = 0; tab < 10; tab += 1) r.hub.query(AREA);
    await r.hub.settled();
    r.now.advance(1000);
  }
  assert.equal(r.net.calls.length, 30);
});

test('tabs on different areas still share one request allowance', async () => {
  const r = rig();
  for (let i = 0; i < 100; i += 1) {
    r.hub.query(AREA);
    r.hub.query({ lat: 10, lon: 10, radius: 50 });
    await r.hub.settled();
    r.now.advance(1000);
  }
  assert.equal(r.net.calls.length, 10);
  assert.equal(new Set(r.net.calls).size, 2, 'both areas take turns');
});

test('tabs with different radii share one request at the larger radius', async () => {
  const r = rig();
  r.hub.query({ ...AREA, radius: 50 });
  await r.hub.settled();
  r.now.advance(10_000);
  r.hub.query({ ...AREA, radius: 25 });
  await r.hub.settled();
  assert.equal(r.net.calls.length, 2);
  assert.match(r.net.calls[1], /dist\/51$/);
  assert.equal(r.hub.query({ ...AREA, radius: 25 }).state, 'ok');
});

test('nothing is requested when no tab asks', async () => {
  const r = rig();
  await r.ask();
  r.now.advance(3_600_000);
  await r.hub.settled();
  assert.equal(r.net.calls.length, 1);
});

test('an unchanged snapshot is not sent twice', async () => {
  const r = rig();
  const v = await r.ask();
  assert.equal(r.hub.query(AREA, v.version).aircraft, null);
  assert.equal(r.hub.query(AREA, 0).aircraft.length, 4);
});

test('falls back in order, and reports when everything is down', async () => {
  const r = rig();
  r.broken.set(FI, { status: 500 });
  assert.equal((await r.ask()).source.id, 'adsblol');
  const s = rig();
  s.broken.set(FI, new TypeError('fetch failed')).set(LOL, { body: 'not json' });
  assert.equal((await s.ask()).source.id, 'opensky');
  const d = rig();
  for (const h of [FI, LOL, SKY]) d.broken.set(h, { status: 503 });
  const v = await d.ask();
  assert.equal(v.state, 'down');
  assert.equal(v.allDown, true);
  assert.ok(v.nextRefreshAt > d.now());
  assert.deepEqual(d.hosts(), [FI, LOL, SKY]);
});

test('returns to the primary when it recovers, probing with back-off', async () => {
  const r = rig();
  r.broken.set(FI, { status: 500 });
  await r.ask();
  r.now.advance(19_000);
  await r.ask();
  assert.deepEqual(r.hosts(), [FI, LOL], 'primary is left alone during back-off');
  r.now.advance(1000);
  await r.ask();
  assert.deepEqual(r.hosts(), [FI, LOL, FI], 'probe fails; fallback is not due yet');
  r.now.advance(39_000);
  await r.ask();
  assert.equal(r.net.calls.length, 3, 'second back-off is longer');
  r.broken.delete(FI);
  r.now.advance(1000);
  const v = await r.ask();
  assert.equal(v.source.id, 'adsbfi');
  assert.equal(v.sources[0].status, 'waiting');
});

test('fallback spacing: 3 minutes for adsb.lol, 5 for OpenSky', async () => {
  for (const [down, host, gap] of [[[FI], LOL, 180_000], [[FI, LOL], SKY, 300_000]]) {
    const r = rig();
    for (const h of down) r.broken.set(h, { status: 403 }); // refused: left alone for 30 min
    const times = [];
    for (let t = 0; t < 1500; t += 1) {
      const before = r.hosts().filter((h) => h === host).length;
      r.hub.query(AREA);
      await r.hub.settled();
      if (r.hosts().filter((h) => h === host).length > before) times.push(r.now());
      r.now.advance(1000);
    }
    assert.ok(times.length >= 5);
    for (let i = 1; i < times.length; i += 1) assert.ok(times[i] - times[i - 1] >= gap, `${host} gap`);
    assert.equal(r.hosts().filter((h) => h === FI).length, 1);
  }
});

test('Retry-After is honoured, in seconds, as a date, and OpenSky style', async () => {
  const now = clock();
  assert.equal(parseRetryAfter(new Headers({ 'retry-after': '120' }), now()), 120_000);
  assert.equal(parseRetryAfter(new Headers({ 'retry-after': new Date(now() + 90_000).toUTCString() }), now()), 90_000);
  assert.equal(parseRetryAfter(new Headers({ 'x-rate-limit-retry-after-seconds': '777' }), now()), 777_000);
  assert.equal(parseRetryAfter(new Headers({ 'retry-after': 'soon' }), now()), null);
  const r = rig();
  r.broken.set(FI, { status: 429, headers: { 'retry-after': '600' } });
  await r.ask();
  r.broken.delete(FI);
  r.now.advance(599_000);
  await r.ask();
  assert.equal(r.hosts().filter((h) => h === FI).length, 1);
  r.now.advance(1000);
  await r.ask();
  assert.equal(r.hosts().filter((h) => h === FI).length, 2);
});

test('daily budgets stop requests and survive a restart', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'overhead-'));
  const file = path.join(dir, 'requests.json');
  const now = clock();
  try {
    const first = new Ledger({ file, now });
    for (let i = 0; i < 480; i += 1) first.spend('adsblol', 1);
    const r = rig({ ledger: new Ledger({ file, now }), now }); // "restart"
    r.broken.set(FI, { status: 403 });
    now.advance(600_000);
    const v = await r.ask();
    assert.equal(v.source.id, 'opensky', 'adsb.lol budget is used up');
    assert.equal(v.sources[1].status, 'budget');
    assert.equal(v.sources[1].retryAt, nextUtcMidnight(now()));
    now.set(nextUtcMidnight(now()) + 1000);
    assert.equal(r.ledger.get('adsblol').used, 0, 'resets at 00:00 UTC');
    assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /51\.5|0\.12/, 'no location on disk');
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});

test('spacing and blocks also survive a restart', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'overhead-'));
  const file = path.join(dir, 'requests.json');
  const now = clock();
  try {
    await rig({ ledger: new Ledger({ file, now }), now }).ask();
    now.advance(4000);
    const again = rig({ ledger: new Ledger({ file, now }), now });
    const v = await again.ask();
    assert.equal(again.net.calls.length, 0);
    assert.equal(v.state, 'waiting');
    assert.equal(v.nextRefreshAt, now() + 6000);
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});

test('a damaged counter file is not fatal', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'overhead-'));
  const file = path.join(dir, 'requests.json');
  fs.writeFileSync(file, '{"sources":{"adsbfi":{"used":"lots","day":5},"x":null');
  try {
    assert.equal(new Ledger({ file, now: clock() }).get('adsbfi').used, 0);
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});

test('the allowance the server reports is respected and shown', async () => {
  const r = rig();
  r.broken.set(FI, { status: 403 }).set(LOL, { body: fixture('adsblol'), headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-limit': '500, 500;w=86400' } });
  const v = await r.ask();
  assert.equal(v.sources[1].remaining, 0);
  assert.equal(v.sources[1].limit, 500);
  r.now.advance(300_000);
  assert.equal((await r.ask()).source.id, 'opensky');
});

test('OpenSky cost grows with the area searched', () => {
  const sky = SOURCES.find((s) => s.id === 'opensky');
  assert.equal(sky.cost({ lat: 51.5, lon: 0, radius: 100 }), 1);
  assert.equal(sky.cost({ lat: 70, lon: 0, radius: 100 }), 2);
  assert.equal(sky.cost({ lat: 89, lon: 0, radius: 100 }), 4);
  assert.match(sky.url({ lat: 51.5, lon: -0.12, radius: 25 }), /\?lamin=51\.07&lomin=-0\.82&lamax=51\.93&lomax=0\.58$/);
});

test('location is rounded to 2 decimals before any request, and never logged', async () => {
  const r = rig();
  r.broken.set(FI, { status: 500 });
  await r.ask({ lat: 51.50735, lon: -0.12776, radius: 25 });
  assert.match(r.net.calls[0], /\/lat\/51\.51\/lon\/-0\.13\//);
  assert.match(r.net.calls[1], /\/51\.51\/-0\.13\//);
  for (const line of r.logs) assert.doesNotMatch(line, /51\.|0\.1|https?:/);
});

test('requests time out, limit size, refuse redirects and send a generic User-Agent', async () => {
  let seen;
  const hang = (url, opts) => new Promise((_, no) => { seen = opts; opts.signal.addEventListener('abort', () => no(opts.signal.reason)); });
  await assert.rejects(getJson('https://x.test/', { fetchImpl: hang, timeoutMs: 20 }), (e) => e instanceof UpstreamError && e.code === 'timeout');
  assert.equal(seen.redirect, 'error');
  assert.equal(seen.headers['User-Agent'], 'overhead-local-app/1.0');
  const big = async () => new Response('x'.repeat(9 * 1024 * 1024));
  await assert.rejects(getJson('https://x.test/', { fetchImpl: big }), { code: 'too-large' });
  const down = async () => { throw new TypeError('fetch failed https://x.test/51.5'); };
  await assert.rejects(getJson('https://x.test/', { fetchImpl: down }), { code: 'network', message: 'network' });
});

test('routes: cached 24 h, including misses, shared, and never looked up twice', async () => {
  const now = clock();
  const net = fakeNet(now, (url) => (url.endsWith('NOPE1') ? { status: 404, body: fixture('route-missing') } : { body: fixture('route') }));
  const routes = createRoutes({ ledger: new Ledger({ now }), request: net.request, now, sleep: async (ms) => now.advance(ms) });
  const [a, b] = await Promise.all([routes.get('BAW84PW'), routes.get('BAW84PW')]);
  assert.equal(a.status, 'found');
  assert.equal(a, b);
  assert.equal((await routes.get('NOPE1')).status, 'none');
  await routes.get('NOPE1');
  assert.equal(net.calls.length, 2);
  now.advance(86_399_000 - 2000);
  await routes.get('BAW84PW');
  assert.equal(net.calls.length, 2);
  now.advance(5000);
  await routes.get('BAW84PW');
  assert.equal(net.calls.length, 3);
});

test('routes: errors back off and are not cached as "no route"', async () => {
  const now = clock();
  let status = 500;
  const net = fakeNet(now, () => ({ status, body: fixture('route') }));
  const routes = createRoutes({ ledger: new Ledger({ now }), request: net.request, now, sleep: async () => {} });
  assert.equal((await routes.get('BAW84PW')).status, 'unavailable');
  assert.equal((await routes.get('BAW84PW')).status, 'unavailable');
  assert.equal(net.calls.length, 1);
  status = 200;
  now.advance(60_000);
  assert.equal((await routes.get('BAW84PW')).status, 'found');
});

test('the public site spends adsb.lol\'s day quickly, then eases off, and never past it', async () => {
  const { PUBLIC_SOURCES } = await import('../api/index.js');
  const [lol] = PUBLIC_SOURCES;
  assert.deepEqual([[500, 0], [201, 100], [200, 100], [61, 0], [60, 0], [400, 450]].map(([remaining, used]) => lol.paceMs({ remaining, used }) / 1000), [30, 30, 60, 60, 180, 180]);
  const now = clock();
  let left = 500;
  const net = fakeNet(now, () => ({ body: fixture('adsblol'), headers: { 'x-ratelimit-remaining': String((left -= 1)), 'x-ratelimit-limit': '500' } }));
  const hub = createHub({ ledger: new Ledger({ now }), sources: PUBLIC_SOURCES, request: net.request, now });
  const times = [];
  for (let t = 0; t < 10 * 3600; t += 5) {
    const n = net.calls.length;
    hub.query(AREA);
    await hub.settled();
    if (net.calls.length > n) times.push(t);
    now.advance(5000);
  }
  assert.ok(times.length <= 480, 'stays inside the daily budget');
  assert.ok(times.length > 380, 'lasts through a long day of viewing');
  for (let i = 1; i < times.length; i += 1) assert.ok(times[i] - times[i - 1] >= 30);
});

test('as a fallback on your own computer, adsb.lol still waits 3 minutes', () => {
  const lol = SOURCES.find((s) => s.id === 'adsblol');
  assert.equal(lol.minIntervalMs, 180_000);
  assert.equal(lol.paceMs, undefined);
});
