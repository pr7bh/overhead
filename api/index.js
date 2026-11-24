// Entry point on Vercel. On your own computer, server/main.js is used instead.
import os from 'node:os';
import path from 'node:path';
import { createHandler } from '../server/app.js';
import { createForecast } from '../server/forecast.js';
import { createHub } from '../server/hub.js';
import { Ledger } from '../server/ledger.js';
import { createRoutes } from '../server/routes.js';
import { SOURCES } from '../server/sources.js';

const log = (msg) => console.log(msg);
// OpenSky says it may block cloud providers, so it is not used here.
const sources = SOURCES.filter((s) => s.id !== 'opensky');
// Counters last as long as this instance does; see "On Vercel" in the README.
const ledger = new Ledger({ file: path.join(os.tmpdir(), 'overhead-requests.json'), log });

export default createHandler({
  hub: createHub({ ledger, sources, log }), routes: createRoutes({ ledger, log }), forecast: createForecast({ ledger, log }), hosted: true, log,
});
