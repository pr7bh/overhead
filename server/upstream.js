// One HTTPS GET with a timeout, a size limit and typed errors. Error messages never
// contain the URL, because URLs contain the (rounded) location.
export const TIMEOUT_MS = 8000;
const MAX_BYTES = 8 * 1024 * 1024;
const USER_AGENT = 'overhead-local-app/1.0';

export class UpstreamError extends Error {
  constructor(code, { status = null, retryAfterMs = null, headers = null } = {}) {
    super(status ? `${code} ${status}` : code);
    Object.assign(this, { code, status, retryAfterMs, headers });
  }
}

/** Retry-After as seconds or an HTTP date, plus OpenSky's own header. */
export function parseRetryAfter(headers, now) {
  for (const name of ['retry-after', 'x-rate-limit-retry-after-seconds']) {
    const raw = headers.get(name)?.trim();
    if (!raw) continue;
    if (/^\d+(\.\d+)?$/.test(raw)) return Number(raw) * 1000;
    const at = Date.parse(raw);
    if (Number.isFinite(at)) return Math.max(0, at - now);
  }
  return null;
}

async function readLimited(res, maxBytes) {
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body ?? []) {
    size += chunk.length;
    if (size > maxBytes) throw new UpstreamError('too-large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function getBytes(url, {
  fetchImpl = globalThis.fetch, now = Date.now, timeoutMs = TIMEOUT_MS, okStatuses = [200], maxBytes = MAX_BYTES, headers = {}, accept = '*/*',
} = {}) {
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const res = await fetchImpl(url, { signal, redirect: 'error', headers: { 'User-Agent': USER_AGENT, Accept: accept, ...headers } });
    if (!okStatuses.includes(res.status)) {
      res.body?.cancel?.().catch?.(() => {});
      throw new UpstreamError('http', { status: res.status, retryAfterMs: parseRetryAfter(res.headers, now()), headers: res.headers });
    }
    const body = await readLimited(res, maxBytes);
    return { status: res.status, headers: res.headers, body, receivedAt: now() };
  } catch (err) {
    if (err instanceof UpstreamError) throw err;
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError' || signal.aborted) throw new UpstreamError('timeout');
    throw new UpstreamError('network');
  }
}

export async function getJson(url, options = {}) {
  const res = await getBytes(url, { accept: 'application/json', ...options });
  try {
    return { ...res, body: JSON.parse(res.body.toString('utf8')) };
  } catch {
    throw new UpstreamError('bad-data', { headers: res.headers });
  }
}
