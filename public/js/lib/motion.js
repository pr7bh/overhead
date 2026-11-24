// Dead reckoning and smoothing. All pure functions.
import { destination, normDeg } from './geo.js';

export const EXTRAPOLATE_MS = 30_000;
export const REMOVE_MS = 60_000;

/** Shortest signed turn from a to b, in (-180, 180]. */
export function angleDelta(a, b) {
  const d = normDeg(b - a);
  return d > 180 ? d - 360 : d;
}
/** Interpolates headings the short way round, so 359 to 1 passes through 0. */
export const lerpAngle = (a, b, t) => normDeg(a + angleDelta(a, b) * t);

/** Where an aircraft should be `now`, given its last report. Frozen after 30 s. */
export function extrapolate(report, now) {
  const { lat, lon, speedKt, trackDeg, posTime } = report;
  if (!Number.isFinite(speedKt) || !Number.isFinite(trackDeg) || speedKt <= 0) return { lat, lon };
  const ageMs = Math.max(0, Math.min(EXTRAPOLATE_MS, now - posTime));
  return destination(lat, lon, trackDeg, (speedKt * ageMs) / 3_600_000);
}

export const isExpired = (report, now) => now - report.posTime > REMOVE_MS;
