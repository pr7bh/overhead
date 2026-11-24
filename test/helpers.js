// Imported by every test file. Any attempt to reach the network fails the test,
// except calls to a test server on this machine.
import fs from 'node:fs';
import { getJson } from '../server/upstream.js';

const realFetch = globalThis.fetch;
globalThis.fetch = (url, opts) => {
  if (!String(url).startsWith('http://127.0.0.1:')) throw new Error(`test tried to reach ${url}`);
  return realFetch(url, opts);
};

export const fixture = (name) => JSON.parse(fs.readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));

export function clock(start = Date.UTC(2026, 10, 25, 12, 0, 0)) {
  let t = start;
  const now = () => t;
  now.advance = (ms) => { t += ms; };
  now.set = (v) => { t = v; };
  return now;
}

/** A fake network: `reply(url)` returns {status, headers, body} or throws. */
export function fakeNet(now, reply) {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push(url);
    const r = await reply(url, opts);
    return new Response(typeof r.body === 'string' ? r.body : JSON.stringify(r.body ?? {}), { status: r.status ?? 200, headers: r.headers });
  };
  return { calls, request: (url, opts) => getJson(url, { ...opts, fetchImpl, now }) };
}
export const hostOf = (url) => new URL(url).host;
