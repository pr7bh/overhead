// HTTP layer: static files plus two JSON endpoints. No request is ever logged.
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { forecastField } from '../public/js/lib/fields.js';
import { parseCallsign, parseLat, parseLon, parseRadius } from '../public/js/lib/validate.js';

const gzip = promisify(zlib.gzip);
const zipped = new WeakMap(); // forecast body -> compressed copy
const PUBLIC = fileURLToPath(new URL('../public/', import.meta.url));
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.txt': 'text/plain; charset=utf-8', '.woff2': 'font/woff2',
};
const SECURITY_HEADERS = {
  'Content-Security-Policy': [
    "default-src 'none'", "script-src 'self'", "style-src 'self'", "font-src 'self'",
    "img-src 'self' data: blob: https://tiles.openfreemap.org https://tiles.maps.eox.at https://elevation-tiles-prod.s3.amazonaws.com",
    "connect-src 'self' https://tiles.openfreemap.org https://tiles.maps.eox.at https://elevation-tiles-prod.s3.amazonaws.com",
    "worker-src 'self' blob:", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
  ].join('; '),
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'geolocation=(self), camera=(), microphone=()',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cross-Origin-Opener-Policy': 'same-origin',
};

function send(res, status, headers, body) {
  res.writeHead(status, { ...SECURITY_HEADERS, ...headers });
  res.end(res.req.method === 'HEAD' ? undefined : body);
}
const sendJson = (res, status, value) =>
  send(res, status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, JSON.stringify(value));

/** Reads a parameter that must appear exactly once. */
function one(params, name) {
  const all = params.getAll(name);
  return all.length === 1 ? all[0] : null;
}

/**
 * The area to search. Sent as a header, because addresses end up in hosting logs and
 * headers do not. Query parameters also work, for use by hand on this computer.
 */
function readArea(req, q) {
  const header = req.headers['x-overhead-area'];
  const parts = typeof header === 'string' ? header.split(',') : [one(q, 'lat'), one(q, 'lon'), one(q, 'radius')];
  if (parts.length !== 3) return null;
  const [lat, lon, radius] = [parseLat(parts[0]), parseLon(parts[1]), parseRadius(parts[2])];
  return lat === null || lon === null || radius === null ? null : { lat, lon, radius: Math.ceil(radius) };
}

async function sendBinary(req, res, body, cache) {
  const headers = { 'Content-Type': 'application/octet-stream', 'Cache-Control': cache, Vary: 'Accept-Encoding' };
  if (/\bgzip\b/.test(req.headers['accept-encoding'] ?? '')) {
    if (!zipped.has(body)) zipped.set(body, await gzip(body, { level: 5 }));
    body = zipped.get(body);
    headers['Content-Encoding'] = 'gzip';
  }
  return send(res, 200, { ...headers, 'Content-Length': body.length }, body);
}

/** Blocks DNS rebinding: the Host header must name this machine. */
function hostAllowed(req) {
  const port = req.socket.localPort;
  return [`127.0.0.1:${port}`, `localhost:${port}`].includes(req.headers.host);
}

async function serveStatic(res, pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return sendJson(res, 400, { error: 'bad path' });
  }
  if (decoded.includes('\0')) return sendJson(res, 400, { error: 'bad path' });
  const file = path.join(PUBLIC, decoded === '/' ? 'index.html' : decoded);
  const type = TYPES[path.extname(file)];
  if (!file.startsWith(PUBLIC) || !type || path.basename(file).startsWith('.')) return sendJson(res, 404, { error: 'not found' });
  try {
    const body = await fs.readFile(file);
    const pinned = decoded.startsWith('/vendor/');
    return send(res, 200, { 'Content-Type': type, 'Content-Length': body.length, 'Cache-Control': pinned ? 'max-age=31536000, immutable' : 'no-cache' }, body);
  } catch {
    return sendJson(res, 404, { error: 'not found' });
  }
}

/**
 * `hosted` is for running as a cloud function: there is no local Host to check, files are
 * served elsewhere, and work must finish before the answer because it stops afterwards.
 */
export function createHandler({ hub, routes = null, forecast, hosted = false, log = () => {} }) {
  return async (req, res) => {
    try {
      if (!hosted && !hostAllowed(req)) return sendJson(res, 403, { error: 'forbidden host' });
      if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'method not allowed' });
      const url = URL.parse(req.url, 'http://localhost');
      if (!url) return sendJson(res, 400, { error: 'bad request' });
      if (!url.pathname.startsWith('/api/')) return hosted ? sendJson(res, 404, { error: 'not found' }) : await serveStatic(res, url.pathname);

      // Other websites must not be able to spend our request budget.
      const site = req.headers['sec-fetch-site'];
      if (site && site !== 'same-origin' && site !== 'none') return sendJson(res, 403, { error: 'forbidden' });
      if (req.method !== 'GET') return sendJson(res, 405, { error: 'method not allowed' });

      const q = url.searchParams;
      if (url.pathname === '/api/aircraft') {
        const area = readArea(req, q);
        if (!area) return sendJson(res, 400, { error: 'lat, lon or radius is missing or out of range' });
        const known = Number(q.get('v') ?? 0);
        const version = Number.isSafeInteger(known) ? known : 0;
        let answer = hub.query(area, version);
        if (hosted && answer.refreshing) {
          await hub.settled();
          answer = hub.query(area, version);
        }
        return sendJson(res, 200, answer);
      }
      if (url.pathname === '/api/route' && routes) {
        const callsign = parseCallsign(one(q, 'callsign'));
        if (!callsign) return sendJson(res, 400, { error: 'callsign is missing or invalid' });
        return sendJson(res, 200, await routes.get(callsign));
      }
      if (url.pathname === '/api/forecast') {
        const field = forecastField(one(q, 'field'));
        if (!field) return sendJson(res, 400, { error: 'field is missing or unknown' });
        const data = await forecast.get(field);
        if (!data) return sendJson(res, 503, { error: 'forecast is unavailable' });
        // Everyone gets the same worldwide file, so the host's cache can answer most visitors.
        const cache = hosted ? 'public, max-age=0, s-maxage=600' : 'no-store';
        if (q.get('have') === String(data.validTime)) return send(res, 204, { 'Cache-Control': cache });
        return await sendBinary(req, res, data.body, cache);
      }
      return sendJson(res, 404, { error: 'not found' });
    } catch (err) {
      log(`internal error: ${err.name}`);
      if (!res.headersSent) sendJson(res, 500, { error: 'internal error' });
      else res.destroy();
    }
  };
}

export const createApp = (parts) => http.createServer(createHandler(parts));
