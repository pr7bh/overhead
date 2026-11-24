// The city search box: suggestions, recent places, and typed coordinates.
import { $, make, setText } from './dom.js';
import { describeCity, nearestCity, parseCities, searchCities } from './lib/cities.js';
import { parseCoordinatePair } from './lib/validate.js';

let loading = null;
/** The city list is read once, the first time it is needed. */
function cities() {
  loading ??= (async () => {
    const res = await fetch('/vendor/geonames/cities.txt', { signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error('cities');
    const names = new Intl.DisplayNames(['en'], { type: 'region' });
    return parseCities(await res.text(), (code) => { try { return names.of(code); } catch { return code; } });
  })().catch((err) => { loading = null; throw err; });
  return loading;
}

/** Name for a spot picked on the map, or null. */
export async function nameFor(lat, lon) {
  try {
    const c = nearestCity(await cities(), lat, lon);
    return c ? `Near ${c.name}` : null;
  } catch {
    return null;
  }
}

export class PlaceSearch {
  #options = [];
  #active = -1;
  #run = 0;

  constructor({ recent, onPlace, onLocate, onError }) {
    Object.assign(this, { recent, onPlace, onLocate, onError });
    const input = $('loc-text');
    input.addEventListener('focus', () => { cities().catch(() => {}); this.#suggest(); });
    input.addEventListener('input', () => this.#suggest());
    input.addEventListener('keydown', (e) => this.#key(e));
    // Wait a moment, so that a click on a suggestion still counts.
    input.addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== input) this.close(); }, 150));
    $('loc-form').addEventListener('submit', (e) => { e.preventDefault(); this.#submit(); });
    $('loc-clear').addEventListener('click', () => { input.value = ''; input.focus(); this.#suggest(); });
  }

  close() {
    this.#run += 1;
    this.#options = [];
    this.#active = -1;
    $('loc-list').hidden = true;
    $('loc-text').setAttribute('aria-expanded', 'false');
    $('loc-text').removeAttribute('aria-activedescendant');
  }

  #choose(option) {
    const input = $('loc-text');
    input.value = '';
    $('loc-clear').hidden = true;
    input.blur();
    this.close();
    if (option.locate) this.onLocate();
    else this.onPlace(option.place);
  }

  async #find(text) {
    const pair = parseCoordinatePair(text);
    if (pair) return [{ title: `${pair.lat}, ${pair.lon}`, note: 'Go to these coordinates', place: { ...pair, name: null } }];
    return searchCities(await cities(), text).map((c) => ({ title: c.name, note: describeCity(c), place: { lat: c.lat, lon: c.lon, name: c.name } }));
  }

  async #suggest() {
    const run = ++this.#run;
    const text = $('loc-text').value.trim();
    $('loc-clear').hidden = !text;
    this.onError('');
    if (!text) {
      const recent = this.recent().filter((p) => !p.me).map((p) => ({ title: p.name ?? `${p.lat.toFixed(2)}, ${p.lon.toFixed(2)}`, note: 'Recent', place: p }));
      return this.#show([{ title: 'My location', note: 'Use this device', locate: true }, ...recent], '');
    }
    try {
      const found = await this.#find(text);
      if (run === this.#run) this.#show(found, text);
    } catch {
      if (run === this.#run) this.onError('The city list could not be loaded. You can still type latitude and longitude.');
    }
  }

  #show(options, text) {
    this.#options = options;
    this.#active = text && options.length ? 0 : -1;
    const list = $('loc-list');
    list.replaceChildren();
    options.forEach((o, i) => {
      const li = make('li', '', list);
      li.id = `loc-opt-${i}`;
      li.setAttribute('role', 'option');
      setText(make('span', 'opt-title', li), o.title);
      setText(make('span', 'opt-note', li), o.note);
      li.addEventListener('pointerdown', (e) => e.preventDefault()); // keeps focus in the box
      li.addEventListener('click', () => this.#choose(o));
    });
    if (text && !options.length) {
      const li = make('li', 'opt-none', list);
      li.setAttribute('role', 'option');
      li.setAttribute('aria-disabled', 'true');
      li.textContent = 'No city found. Towns under 15,000 people are not listed.';
    }
    list.hidden = false;
    $('loc-text').setAttribute('aria-expanded', 'true');
    setText($('loc-count'), text ? `${options.length} ${options.length === 1 ? 'place' : 'places'} found` : '');
    this.#mark();
  }

  #mark() {
    const items = $('loc-list').querySelectorAll('[role=option]:not([aria-disabled])');
    items.forEach((li, i) => li.setAttribute('aria-selected', String(i === this.#active)));
    const on = items[this.#active];
    if (on) {
      $('loc-text').setAttribute('aria-activedescendant', on.id);
      on.scrollIntoView({ block: 'nearest' });
    } else $('loc-text').removeAttribute('aria-activedescendant');
  }

  #key(e) {
    const n = this.#options.length;
    if (e.key === 'Escape') {
      e.stopPropagation();
      if ($('loc-list').hidden) e.target.value = '';
      this.close();
    } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && n) {
      e.preventDefault();
      const step = e.key === 'ArrowDown' ? 1 : -1;
      this.#active = this.#active < 0 ? (step > 0 ? 0 : n - 1) : (this.#active + step + n) % n;
      this.#mark();
    }
  }

  async #submit() {
    const text = $('loc-text').value.trim();
    if (this.#active >= 0 && this.#options[this.#active]) return this.#choose(this.#options[this.#active]);
    if (!text) return;
    try {
      // Enter can come before the suggestions do.
      const [first] = await this.#find(text);
      if (first) this.#choose(first);
      else this.onError('No city found with that name. Check the spelling, or type latitude and longitude, for example 51.5, -0.12.');
    } catch {
      this.onError('The city list could not be loaded. You can still type latitude and longitude.');
    }
  }
}
