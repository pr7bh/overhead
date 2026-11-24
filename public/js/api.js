// Asks the local server for data while this tab is visible. Nothing else is contacted.
import { shiftTimes } from './lib/clock.js';
import { roundCoord } from './lib/validate.js';

export class Poller {
  #timer = null;
  #abort = null;
  #version = 0;
  #failures = 0;
  #running = false;
  #area = null;

  constructor({ onData, onFailure }) {
    Object.assign(this, { onData, onFailure });
  }

  /** Area is rounded here, so the exact location never leaves this page. */
  setArea(location, radius) {
    const area = location ? `${roundCoord(location.lat).toFixed(2)},${roundCoord(location.lon).toFixed(2)},${radius}` : null;
    if (area === this.#area) return;
    this.#area = area;
    this.#version = 0;
    if (this.#running) this.#restart();
  }

  /** Forget what this tab has seen, so the next answer includes every aircraft. */
  reset() {
    this.#version = 0;
    if (this.#running) this.#restart();
  }

  setRunning(on) {
    if (on === this.#running) return;
    this.#running = on;
    this.#version = 0;
    if (on) this.#restart();
    else this.#stop();
  }

  #stop() {
    clearTimeout(this.#timer);
    this.#abort?.abort();
    this.#abort = null;
  }

  #restart() {
    this.#stop();
    this.#tick();
  }

  async #tick() {
    if (!this.#running || !this.#area) return;
    const abort = new AbortController();
    this.#abort = abort;
    let delay = 2000;
    try {
      const res = await fetch(`/api/aircraft?v=${this.#version}`, {
        headers: { 'X-Overhead-Area': this.#area }, // not in the address, so it stays out of logs
        signal: AbortSignal.any([abort.signal, AbortSignal.timeout(25_000)]),
      });
      if (!res.ok) throw new Error('bad response');
      const data = shiftTimes(await res.json(), Date.now());
      if (abort.signal.aborted) return;
      this.#failures = 0;
      this.#version = data.version;
      delay = data.refreshing ? 400 : Math.max(250, Math.min(5000, data.nextRefreshAt - data.now + 40));
      this.onData(data);
    } catch {
      if (abort.signal.aborted) return;
      this.#failures += 1;
      this.onFailure(this.#failures);
    }
    if (this.#running && this.#abort === abort) this.#timer = setTimeout(() => this.#tick(), delay);
  }
}

export async function fetchRoute(callsign) {
  try {
    const res = await fetch(`/api/route?callsign=${encodeURIComponent(callsign)}`, { signal: AbortSignal.timeout(20_000) });
    return res.ok ? await res.json() : { status: 'unavailable' };
  } catch {
    return { status: 'unavailable' };
  }
}
