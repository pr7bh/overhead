// Which planes should raise a notification now. At most once per plane per hour.
export const ALERT_EVERY_MS = 3_600_000;
const MAX_AGE_MS = 30_000;
const MAX_AT_ONCE = 5; // the rest follow on the next update

/** Returns planes to announce plus the updated log of {id: time}. */
export function dueAlerts(planes, log, { now, limitNm }) {
  const next = {};
  for (const [id, t] of Object.entries(log ?? {})) {
    if (Number.isFinite(t) && t <= now && now - t < ALERT_EVERY_MS) next[id] = t;
  }
  const due = [];
  for (const p of planes) {
    if (due.length >= MAX_AT_ONCE) break;
    if (p.onGround || p.kind === 'vehicle' || p.ageMs > MAX_AGE_MS || p.distNm > limitNm || Object.hasOwn(next, p.id)) continue;
    next[p.id] = now;
    due.push(p);
  }
  return { due, log: next };
}
