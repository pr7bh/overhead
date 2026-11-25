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
export const PUBLIC_SOURCES = SOURCES.filter((s) => s.id === 'adsblol');
// Counters last as long as this instance does; see "On Vercel" in the README.
const ledger = new Ledger({ file: path.join(os.tmpdir(), 'overhead-requests.json'), log });

export default createHandler({
  hub: createHub({ ledger, sources: PUBLIC_SOURCES, log }), forecast: createForecast({ ledger, log }), hosted: true, log,
});
