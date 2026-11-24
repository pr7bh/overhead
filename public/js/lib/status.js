// Works out the single state the app is in, and the words for it.
import { formatAge, formatDistance } from './units.js';

/**
 * @returns {{kind: string, tone: 'ok'|'busy'|'warn'|'bad'|'demo', label: string, message: string|null}}
 * `label` goes in the status bar, `message` (if any) is shown over the map.
 */
export function deriveStatus({ demo, location, online, serverOk, data, shown, inRange, now, radius, units, hosted = false }) {
  if (demo) return { kind: 'demo', tone: 'demo', label: 'Simulated data', message: null };
  if (!location) return { kind: 'no-location', tone: 'warn', label: 'No location set', message: null };
  if (!online) return { kind: 'offline', tone: 'bad', label: 'Offline', message: 'You are offline. Updates resume when the connection returns.' };
  if (!serverOk) return { kind: 'server-down', tone: 'bad', label: 'Server not responding', message: hosted
    ? 'Overhead is not responding. Reload the page; you may need to sign in again.'
    : 'The Overhead server is not responding. Check that npm start is still running.' };
  if (!data || data.state === 'loading') return { kind: 'loading', tone: 'busy', label: 'Loading', message: 'Scanning the sky…' };
  const wait = formatAge(Math.max(1000, (data.nextRefreshAt ?? now) - now));
  if (data.allDown) {
    return { kind: 'all-down', tone: 'bad', label: 'All sources unavailable', message: `No aircraft data source is available right now. Trying again in ${wait}.` };
  }
  if (data.state === 'waiting') {
    return { kind: 'waiting', tone: 'busy', label: 'Waiting', message: `The current source limits how often it can be asked. Next update in ${wait}.` };
  }
  const source = data.source?.name ?? 'source';
  if (!inRange) {
    if (data.fetchedAt !== null && now - data.fetchedAt > 60_000) {
      return { kind: 'expired', tone: 'warn', label: `${source}, waiting`, message: `Positions older than 60 s are hidden. ${source} allows few requests, so the next update is due in ${wait}.` };
    }
    return { kind: 'empty', tone: 'ok', label: 'Live', message: `Clear skies. No planes within ${formatDistance(radius, units)} right now.` };
  }
  if (!shown) return { kind: 'filtered', tone: 'ok', label: 'Live', message: 'No planes match your search and filters.' };
  return { kind: 'ok', tone: 'ok', label: 'Live', message: null };
}
