import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { createForecast } from './forecast.js';
import { createHub } from './hub.js';
import { Ledger } from './ledger.js';
import { createRoutes } from './routes.js';
import { SOURCES } from './sources.js';

const HOST = '127.0.0.1';
const port = Number(process.env.PORT ?? 4173);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error('PORT must be a whole number from 1 to 65535.');
  process.exit(1);
}
const log = (msg) => console.log(`${new Date().toLocaleTimeString('en-GB')}  ${msg}`);

const sources = process.env.OVERHEAD_OPENSKY === 'off' ? SOURCES.filter((s) => s.id !== 'opensky') : SOURCES;
const ledger = new Ledger({ file: fileURLToPath(new URL('../data/requests.json', import.meta.url)), log });
const app = createApp({ hub: createHub({ ledger, sources, log }), routes: createRoutes({ ledger, log }), forecast: createForecast({ ledger, log }), log });

app.on('error', (err) => {
  console.error(err.code === 'EADDRINUSE'
    ? `Port ${port} is already in use. Overhead may already be running, or try: PORT=4174 npm start`
    : `Could not start: ${err.code ?? err.message}`);
  process.exit(1);
});
app.listen(port, HOST, () => console.log(`Overhead is running at http://${HOST}:${port}  (Ctrl+C to stop)`));
