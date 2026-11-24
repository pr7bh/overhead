// Everything the browser knows about current aircraft: last reports, smooth display
// positions and this session's trails. No DOM access, so it can be unit tested.
import { bearingDeg, distanceNm, elevationDeg, nearLon } from './geo.js';
import { extrapolate, isExpired, lerpAngle, REMOVE_MS } from './motion.js';

const BLEND_MS = 700; // time constant for easing away a prediction error
const SNAP_NM = 3; // larger corrections jump instead of sliding
const TRAIL_MAX = 720;
const TRAIL_MIN_NM = 0.02;
const TRAIL_KEEP_MS = 15 * 60_000;
export const TRAIL_GAP_MS = 90_000;

// Identity does not change in flight, so keep it when a thinner source takes over.
const IDENTITY = ['callsign', 'registration', 'type', 'typeName'];

export class Fleet {
  #planes = new Map();
  #trails = new Map();

  clear() {
    this.#planes.clear();
    this.#trails.clear();
  }

  get size() {
    return this.#planes.size;
  }

  ingest(list, now, { smooth = true } = {}) {
    for (const report of list) {
      if (isExpired(report, now)) continue;
      const old = this.#planes.get(report.id);
      if (!old) {
        this.#planes.set(report.id, { report, err: null, headingDeg: report.headingDeg });
        this.#addTrailPoint(report);
        continue;
      }
      const merged = { ...report };
      for (const k of IDENTITY) merged[k] ??= old.report[k];
      if (report.posTime <= old.report.posTime) {
        // Same or older fix: keep the newer position, take any new identity details.
        for (const k of IDENTITY) old.report[k] ??= report[k];
        continue;
      }
      const shown = this.position(old, now, smooth);
      const predicted = extrapolate(merged, now);
      const jump = distanceNm(shown.lat, shown.lon, predicted.lat, predicted.lon);
      old.err = smooth && jump < SNAP_NM
        ? { at: now, dLat: shown.lat - predicted.lat, dLon: nearLon(shown.lon, predicted.lon) - predicted.lon }
        : null;
      old.report = merged;
      if (old.headingDeg === null || !smooth) old.headingDeg = merged.headingDeg;
      this.#addTrailPoint(merged);
    }
    this.prune(now);
  }

  #addTrailPoint({ id, lat, lon, posTime, altitudeFt, onGround }) {
    const trail = this.#trails.get(id) ?? [];
    const last = trail.at(-1);
    if (last && posTime - last.t < TRAIL_GAP_MS && distanceNm(last.lat, last.lon, lat, lon) < TRAIL_MIN_NM) {
      last.t = posTime;
      return;
    }
    trail.push({ lat, lon, t: posTime, altitudeFt, onGround });
    if (trail.length > TRAIL_MAX) trail.shift();
    this.#trails.set(id, trail);
  }

  /** Display position: straight-line extrapolation plus a decaying correction. */
  position(plane, now, smooth = true) {
    if (!smooth) return { lat: plane.report.lat, lon: plane.report.lon };
    const p = extrapolate(plane.report, now);
    if (!plane.err) return p;
    const k = Math.exp(-(now - plane.err.at) / BLEND_MS);
    if (k < 0.01) {
      plane.err = null;
      return p;
    }
    return { lat: p.lat + plane.err.dLat * k, lon: p.lon + plane.err.dLon * k };
  }

  /** Eases every displayed heading towards its reported heading. */
  stepHeadings(dtMs) {
    const t = 1 - Math.exp(-dtMs / 400);
    for (const p of this.#planes.values()) {
      if (p.report.headingDeg === null) p.headingDeg = null;
      else p.headingDeg = p.headingDeg === null ? p.report.headingDeg : lerpAngle(p.headingDeg, p.report.headingDeg, t);
    }
  }

  prune(now) {
    for (const [id, p] of this.#planes) if (isExpired(p.report, now)) this.#planes.delete(id);
    for (const [id, trail] of this.#trails) {
      if (now - trail.at(-1).t > TRAIL_KEEP_MS && !this.#planes.has(id)) this.#trails.delete(id);
    }
  }

  trail(id) {
    return this.#trails.get(id) ?? [];
  }

  has(id) {
    return this.#planes.has(id);
  }

  /** Aircraft inside the circle, nearest first, with everything the UI shows. */
  view(home, radiusNm, now, { smooth = true } = {}) {
    const out = [];
    for (const p of this.#planes.values()) {
      if (isExpired(p.report, now)) continue;
      const pos = this.position(p, now, smooth);
      const distNm = home ? distanceNm(home.lat, home.lon, pos.lat, pos.lon) : 0;
      if (home && distNm > radiusNm) continue;
      const r = p.report;
      out.push({
        ...r,
        lat: pos.lat,
        lon: pos.lon,
        shownHeading: smooth ? p.headingDeg : r.headingDeg,
        fix: { lat: r.lat, lon: r.lon },
        ageMs: Math.max(0, now - r.posTime),
        distNm,
        bearing: home ? bearingDeg(home.lat, home.lon, pos.lat, pos.lon) : 0,
        elevation: r.onGround ? null : elevationDeg(distNm, r.altitudeGeomFt ?? r.altitudeFt ?? NaN),
      });
    }
    return out.sort((a, b) => a.distNm - b.distNm || (a.id < b.id ? -1 : 1));
  }
}

export const FADE_FROM_MS = REMOVE_MS / 2;
export const closestAirborne = (planes) => planes.find((p) => !p.onGround && p.kind !== 'vehicle') ?? null;
