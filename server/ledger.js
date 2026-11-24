// Per-source request counts, spacing and blocks. Saved to disk so that restarting the
// app never resets a daily budget. Holds counters and timestamps only, no locations.
import fs from 'node:fs';
import path from 'node:path';

const DAY_MS = 86_400_000;
export const utcDay = (t) => new Date(t).toISOString().slice(0, 10);
export const nextUtcMidnight = (t) => (Math.floor(t / DAY_MS) + 1) * DAY_MS;

const count = (v) => (Number.isFinite(v) && v >= 0 ? v : 0);

export class Ledger {
  #entries = new Map();
  #warned = false;

  constructor({ file = null, now = Date.now, log = () => {} } = {}) {
    Object.assign(this, { file, now, log });
    if (!file) return;
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      for (const [id, e] of Object.entries(saved.sources ?? {})) {
        if (!e || typeof e !== 'object') continue;
        this.#entries.set(id, {
          day: typeof e.day === 'string' ? e.day : '',
          used: count(e.used),
          remaining: Number.isFinite(e.remaining) ? e.remaining : null,
          limit: Number.isFinite(e.limit) ? e.limit : null,
          lastRequestAt: count(e.lastRequestAt),
          blockedUntil: count(e.blockedUntil),
          failures: Math.min(20, Math.floor(count(e.failures))),
        });
      }
    } catch (err) {
      if (err.code !== 'ENOENT') log('request counters could not be read; starting fresh');
    }
  }

  /** Today's entry for a source, rolled over at 00:00 UTC. */
  get(id) {
    const now = this.now();
    let e = this.#entries.get(id);
    if (!e) {
      e = { day: utcDay(now), used: 0, remaining: null, limit: null, lastRequestAt: 0, blockedUntil: 0, failures: 0 };
      this.#entries.set(id, e);
    }
    if (e.day !== utcDay(now)) Object.assign(e, { day: utcDay(now), used: 0, remaining: null });
    // If the clock moved backwards, do not wait for longer than makes sense.
    if (e.lastRequestAt > now) e.lastRequestAt = now;
    if (e.blockedUntil > now + DAY_MS) e.blockedUntil = now + DAY_MS;
    return e;
  }

  canSpend(id, cost, dailyBudget) {
    const e = this.get(id);
    if (e.used + cost > dailyBudget) return false;
    return e.remaining === null || e.remaining >= cost;
  }

  /** Recorded before the request is sent, so a crash cannot lose it. */
  spend(id, cost) {
    const e = this.get(id);
    e.used += cost;
    if (e.remaining !== null) e.remaining = Math.max(0, e.remaining - cost);
    e.lastRequestAt = this.now();
    this.save();
  }

  reportRemaining(id, remaining, limit = null) {
    const e = this.get(id);
    if (Number.isFinite(remaining)) e.remaining = Math.max(0, remaining);
    if (Number.isFinite(limit)) e.limit = limit;
  }

  succeeded(id) {
    Object.assign(this.get(id), { failures: 0, blockedUntil: 0 });
    this.save();
  }

  failed(id, blockedUntil) {
    const e = this.get(id);
    e.failures += 1;
    e.blockedUntil = blockedUntil;
    this.save();
  }

  save() {
    if (!this.file) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ sources: Object.fromEntries(this.#entries) }, null, 1), { mode: 0o600 });
      fs.renameSync(tmp, this.file);
    } catch {
      if (!this.#warned) this.log('request counters could not be saved; budgets will reset on restart');
      this.#warned = true;
    }
  }
}
