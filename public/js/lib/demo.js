// Simulated aircraft for demo mode. Every callsign starts with DEMO so that nothing
// here can be mistaken for a real flight.
import { destination, distanceNm, bearingDeg, normDeg } from './geo.js';

export const DEMO_HOME = { lat: 51.5, lon: -0.12 };
const TYPES = [
  ['A320', 'Simulated airliner', 'plane', 36000, 450],
  ['B738', 'Simulated airliner', 'plane', 24000, 400],
  ['A388', 'Simulated heavy airliner', 'plane', 39000, 490],
  ['C172', 'Simulated light aircraft', 'light', 2400, 105],
  ['EC35', 'Simulated helicopter', 'helicopter', 1200, 120],
  ['E190', 'Simulated airliner', 'plane', 11000, 300],
];

/** Small seeded generator, so a demo run is repeatable. */
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class DemoFleet {
  constructor(home, radiusNm, now, count = 24, seed = 7) {
    const rand = rng(seed);
    this.home = home;
    this.radius = radiusNm;
    this.at = now;
    this.planes = Array.from({ length: count }, (_, i) => {
      const [type, typeName, kind, alt, speed] = TYPES[i % TYPES.length];
      const onGround = i % 9 === 8;
      const pos = destination(home.lat, home.lon, rand() * 360, radiusNm * (0.08 + 0.85 * rand()));
      return {
        id: `~d${i.toString(16).padStart(5, '0')}`,
        callsign: `DEMO${String(i + 1).padStart(2, '0')}`,
        registration: 'SIMULATED', type, typeName, kind, onGround, ...pos,
        altitudeFt: onGround ? null : Math.round((alt * (0.6 + 0.5 * rand())) / 25) * 25,
        speedKt: onGround ? 8 : Math.round(speed * (0.85 + 0.25 * rand())),
        trackDeg: rand() * 360,
        turn: (rand() - 0.5) * 1.2,
        climb: onGround ? 0 : [0, 0, 900, -900][i % 4],
      };
    });
  }

  /** Moves everything to `now` and returns aircraft in the normal format. */
  report(now) {
    const dt = Math.max(0, Math.min(30_000, now - this.at)) / 1000;
    this.at = now;
    return this.planes.map((p) => {
      Object.assign(p, destination(p.lat, p.lon, p.trackDeg, (p.speedKt * dt) / 3600));
      if (distanceNm(this.home.lat, this.home.lon, p.lat, p.lon) > this.radius * 0.95) {
        p.trackDeg = normDeg(bearingDeg(p.lat, p.lon, this.home.lat, this.home.lon) + p.turn * 40);
      } else {
        p.trackDeg = normDeg(p.trackDeg + p.turn * dt);
      }
      if (p.altitudeFt !== null) {
        p.altitudeFt += (p.climb * dt) / 60;
        if (p.altitudeFt < 800 || p.altitudeFt > 41000) p.climb = -p.climb;
        p.altitudeFt = Math.max(800, Math.min(41000, p.altitudeFt));
      }
      const alt = p.altitudeFt === null ? null : Math.round(p.altitudeFt);
      return {
        id: p.id, callsign: p.callsign, registration: p.registration, type: p.type, typeName: p.typeName, kind: p.kind,
        onGround: p.onGround, altitudeFt: alt, altitudeGeomFt: alt, speedKt: p.speedKt, trackDeg: p.trackDeg, headingDeg: p.trackDeg,
        verticalRateFpm: p.onGround ? null : p.climb, squawk: null, lat: p.lat, lon: p.lon, posTime: now, positionSource: 'simulated',
      };
    });
  }
}
