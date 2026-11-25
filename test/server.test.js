import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import './helpers.js';
import zlib from 'node:zlib';
import { createApp, createHandler } from '../server/app.js';
import * as v from '../public/js/lib/validate.js';

const queries = [];
const hub = { query: (area, version) => { queries.push({ area, version }); return { state: 'ok' }; } };
const routes = { get: async (callsign) => ({ status: 'none', callsign }) };
const forecast = { get: async (id) => (id === 'rain' ? { validTime: 7, body: Buffer.from([1, 2, 3]) } : null) };
let server;
let port;
before(async () => {
  server = createApp({ hub, routes, forecast });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  port = server.address().port;
});
after(() => server.close());

function raw(path, { method = 'GET', headers = {}, port: to = port } = {}) {
  return new Promise((resolve, reject) => {
    http.request({ host: '127.0.0.1', port: to, path, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => { chunks.push(c); }).on('end', () => resolve({ status: res.statusCode, headers: res.headers, raw: Buffer.concat(chunks), body: String(Buffer.concat(chunks)) }));
    }).on('error', reject).end();
  });
}

test('aircraft endpoint accepts good input', async () => {
  const r = await raw('/api/aircraft?lat=51.5&lon=-0.12&radius=25&v=7');
  assert.equal(r.status, 200);
  assert.deepEqual(queries.at(-1), { area: { lat: 51.5, lon: -0.12, radius: 25 }, version: 7 });
});

test('aircraft endpoint rejects bad input', async () => {
  const before = queries.length;
  for (const q of ['', 'lat=51.5&lon=-0.12', 'lat=91&lon=0&radius=25', 'lat=0&lon=181&radius=25', 'lat=0&lon=0&radius=9', 'lat=0&lon=0&radius=101',
    'lat=abc&lon=0&radius=25', 'lat=&lon=0&radius=25', 'lat=1e1&lon=0&radius=25', 'lat=0x10&lon=0&radius=25', 'lat=NaN&lon=0&radius=25',
    'lat=Infinity&lon=0&radius=25', 'lat=1&lat=2&lon=0&radius=25', 'lat=1/../2&lon=0&radius=25']) {
    assert.equal((await raw(`/api/aircraft?${q}`)).status, 400, q);
  }
  assert.equal(queries.length, before);
});

test('route endpoint validates the callsign', async () => {
  assert.equal((await raw('/api/route?callsign=baw84pw')).status, 200);
  for (const c of ['', 'A', 'TOOLONG99', 'A/B', '..%2f..', '%3Cscript%3E', 'AB%00C']) assert.equal((await raw(`/api/route?callsign=${c}`)).status, 400, c);
});

test('blocks other hosts, other sites, other methods and path traversal', async () => {
  assert.equal((await raw('/', { headers: { host: 'evil.example' } })).status, 403);
  assert.equal((await raw('/api/aircraft?lat=1&lon=1&radius=25', { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
  assert.equal((await raw('/api/aircraft?lat=1&lon=1&radius=25', { method: 'POST' })).status, 405);
  for (const p of ['/../package.json', '/%2e%2e/package.json', '/..%2fserver/main.js', '/%2e%2e%2fREADME.md', '/.gitignore', '/%', '/a%00.js', '/nope.js', '/js/', '/api/nope']) {
    const r = await raw(p);
    assert.ok([400, 404].includes(r.status), `${p} gave ${r.status}`);
  }
});

test('serves the page and the pinned map library with security headers', async () => {
  const r = await raw('/');
  assert.equal(r.status, 200);
  assert.match(r.headers['content-security-policy'], /script-src 'self';/);
  assert.equal(r.headers['x-content-type-options'], 'nosniff');
  assert.match((await raw('/vendor/maplibre-gl-6.19.0/maplibre-gl.mjs')).headers['content-type'], /text\/javascript/);
});

test('coordinates, radius and callsign parsing', () => {
  assert.deepEqual(v.parseCoordinatePair(' 51.5, -0.12 '), { lat: 51.5, lon: -0.12 });
  assert.deepEqual(v.parseCoordinatePair('51.5 -0.12'), { lat: 51.5, lon: -0.12 });
  assert.deepEqual(v.parseCoordinatePair('+1;-2'), { lat: 1, lon: -2 });
  for (const bad of ['', '51.5', '51.5,', '1,2,3', '95,0', '0,200', 'a,b', '51°,0', null, 5, '1'.repeat(100)]) assert.equal(v.parseCoordinatePair(bad), null, String(bad));
  assert.equal(v.parseRadius('10'), 10);
  assert.equal(v.parseRadius('100'), 100);
  assert.equal(v.parseRadius('100.1'), null);
  assert.equal(v.roundCoord(-0.12776), -0.13);
  assert.ok(Object.is(v.roundCoord(-0.001), 0));
  assert.equal(v.parseCallsign(' baw1 '), 'BAW1');
});

test('forecast endpoint: data, unchanged, unavailable and bad fields', async () => {
  const r = await raw('/api/forecast?field=rain');
  assert.equal(r.status, 200);
  assert.equal(r.headers['content-type'], 'application/octet-stream');
  assert.equal((await raw('/api/forecast?field=rain&have=7')).status, 204);
  assert.equal((await raw('/api/forecast?field=wind-250')).status, 503);
  for (const q of ['', 'field=', 'field=wind-251', 'field=../x', 'field=rain&field=cloud', 'field=__proto__', 'field=constructor']) assert.equal((await raw(`/api/forecast?${q}`)).status, 400, q);
  assert.equal((await raw('/api/forecast?field=rain', { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
});

test('the area can travel in a header, out of the address, with the same checks', async () => {
  const area = (value) => raw('/api/aircraft?v=1', { headers: { 'x-overhead-area': value } });
  assert.equal((await area('51.50,-0.12,25')).status, 200);
  assert.deepEqual(queries.at(-1), { area: { lat: 51.5, lon: -0.12, radius: 25 }, version: 1 });
  for (const bad of ['', '51.5', '51.5,-0.12', '91,0,25', '1,2,3,4', '0,0,500', 'a,b,c', '1e1,0,25']) assert.equal((await area(bad)).status, 400, bad);
});

test('forecast data is compressed when the browser allows it', async () => {
  const r = await raw('/api/forecast?field=rain', { headers: { 'accept-encoding': 'gzip, br' } });
  assert.equal(r.headers['content-encoding'], 'gzip');
  assert.deepEqual([...zlib.gunzipSync(r.raw)], [1, 2, 3]);
  assert.equal((await raw('/api/forecast?field=rain')).headers['content-encoding'], undefined);
});

test('hosted: finishes the fetch before answering, skips the local host check, serves no files', async () => {
  let done = false;
  const slow = {
    query: () => ({ state: done ? 'ok' : 'loading', refreshing: !done }),
    settled: () => new Promise((r) => { setTimeout(() => { done = true; r(); }, 30); }),
  };
  const cloud = http.createServer(createHandler({ hub: slow, routes, forecast, hosted: true }));
  await new Promise((r) => { cloud.listen(0, '127.0.0.1', r); });
  try {
    const to = { port: cloud.address().port };
    const r = await raw('/api/aircraft', { ...to, headers: { host: 'example.vercel.app', 'x-overhead-area': '1,2,25' } });
    assert.equal(JSON.parse(r.body).state, 'ok');
    assert.equal((await raw('/index.html', to)).status, 404);
    assert.equal((await raw('/api/aircraft', { ...to, headers: { 'sec-fetch-site': 'cross-site', 'x-overhead-area': '1,2,25' } })).status, 403);
  } finally {
    cloud.close();
  }
});

test('the public entry point can only reach sources that allow a public site', async () => {
  const { default: handler, PUBLIC_SOURCES } = await import('../api/index.js');
  assert.deepEqual(PUBLIC_SOURCES.map((s) => s.id), ['adsblol']);
  const site = http.createServer(handler);
  await new Promise((r) => { site.listen(0, '127.0.0.1', r); });
  try {
    const to = { port: site.address().port };
    assert.equal((await raw('/api/route?callsign=BAW117', to)).status, 404, 'no route lookup');
    assert.equal((await raw('/api/aircraft', to)).status, 400);
  } finally {
    site.close();
  }
});

test('only the hosted site lets shared caches keep the forecast', async () => {
  assert.equal((await raw('/api/forecast?field=rain')).headers['cache-control'], 'no-store');
  const site = http.createServer(createHandler({ hub, forecast, hosted: true }));
  await new Promise((r) => { site.listen(0, '127.0.0.1', r); });
  try {
    const r = await raw('/api/forecast?field=rain', { port: site.address().port });
    assert.match(r.headers['cache-control'], /s-maxage=600/);
    assert.equal(r.headers.vary, 'Accept-Encoding');
    assert.equal((await raw('/api/forecast?field=cloud', { port: site.address().port })).headers['cache-control'], 'no-store', 'failures are never cached');
  } finally {
    site.close();
  }
});
