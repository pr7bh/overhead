// Entry point on Vercel, where anyone can visit. On your own computer, server/main.js is
// used instead, with more sources.
import os from 'node:os';
import path from 'node:path';
import { createHandler } from '../server/app.js';
import { createForecast } from '../server/forecast.js';
import { createHub } from '../server/hub.js';
import { Ledger } from '../server/ledger.js';
import { SOURCES } from '../server/sources.js';

const log = (msg) => console.log(msg);
// Only sources whose terms allow a public site. adsb.fi is for personal use, OpenSky for
// research, and adsbdb's routes may not be published, so there is no route lookup either.
// adsb.lol is the only source here, so its 500 a day are spent faster than when it is a
// fallback, easing off as they run down. Every 30 s keeps planes moving without gaps.
export const PUBLIC_SOURCES = SOURCES.filter((s) => s.id === 'adsblol').map((s) => ({
  ...s,
  minIntervalMs: 30_000,
  paceMs: ({ remaining, used }) => {
    const left = Math.min(remaining ?? Infinity, s.dailyBudget - used);
    return left > 200 ? 30_000 : left > 60 ? 60_000 : 180_000;
  },
}));
// Counters last as long as this instance does; see "On Vercel" in the README.
const ledger = new Ledger({ file: path.join(os.tmpdir(), 'overhead-requests.json'), log });

export default createHandler({
  hub: createHub({ ledger, sources: PUBLIC_SOURCES, log }), forecast: createForecast({ ledger, log }), hosted: true, log,
});
