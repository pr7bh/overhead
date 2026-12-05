// Weather panel: three on/off layers. Fetches what they need from the local server,
// draws it on the map, and shows a reading for a spot on each button.
import { $, setAttr, setText } from './dom.js';
import { compassName } from './lib/geo.js';
import { describeRain, describeWind, parseGrid, rainRate } from './lib/grid.js';
import { LEGENDS, shadeColor } from './lib/shading.js';
import { formatAltitude, formatSpeed } from './lib/units.js';
import { WIND_LEVELS } from './lib/fields.js';

const REFRESH_MS = 10 * 60_000;
const RETRY_MS = 60_000;
const TOO_OLD_MS = 3 * 3_600_000;

/** One forecast field, refreshed for as long as it is wanted. */
class Feed {
  #wanted = null; #timer = null; #run = 0; #at = 0;
  grid = null;
  state = 'off';

  constructor(onChange) {
    this.onChange = onChange;
  }

  /** `id` is null when the field is not on show. */
  sync(id) {
    if (id === this.#wanted) return;
    this.#wanted = id;
    this.#run += 1;
    clearTimeout(this.#timer);
    if (!id) return;
    if (this.grid && this.grid.head.id !== id) this.grid = null;
    // Coming back soon after is not a reason to ask again.
    const left = this.grid ? REFRESH_MS - (Date.now() - this.#at) : 0;
    if (left > 0) this.#timer = setTimeout(() => this.#load(), left);
    else this.#load();
  }

  async #load() {
    const run = this.#run;
    const id = this.#wanted;
    if (!this.grid) this.#set('loading');
    let wait = REFRESH_MS;
    try {
      const res = await fetch(`/api/forecast?field=${id}&have=${this.grid?.head.validTime ?? ''}`, { signal: AbortSignal.timeout(90_000) });
      if (run !== this.#run) return;
      if (res.status === 200) {
        const grid = parseGrid(await res.arrayBuffer());
        if (run !== this.#run) return;
        this.grid = grid;
      } else if (res.status !== 204) throw new Error('forecast');
      this.#at = Date.now();
      this.#set('ok');
    } catch {
      if (run !== this.#run) return;
      wait = RETRY_MS;
      if (this.grid && Math.abs(Date.now() - this.grid.head.validTime) > TOO_OLD_MS) this.grid = null;
      if (!this.grid) this.#set('unavailable');
    }
    this.#timer = setTimeout(() => this.#load(), wait);
  }

  #set(state) {
    this.state = state;
    this.onChange();
  }
}

export class WeatherControl {
  #lines; #shade; #want = { wind: false, rain: false, clouds: false, colors: true, level: 'surface', allowed: true };

  constructor(lines, shade, onChange) {
    this.#lines = lines;
    this.#shade = shade;
    const changed = () => { this.#draw(); onChange(); };
    this.feeds = { wind: new Feed(changed), rain: new Feed(changed), cloud: new Feed(changed) };
  }

  /** Which layers are on show. Nothing else is fetched. */
  #needs() {
    const { wind, rain, clouds, allowed } = this.#want;
    return { wind: allowed && wind, rain: allowed && rain, cloud: allowed && clouds };
  }

  /** `active` is false while hidden or offline: nothing is fetched, but nothing disappears. */
  update(want, active) {
    this.#want = want;
    const need = this.#needs();
    this.feeds.wind.sync(active && need.wind ? `wind-${want.level}` : null);
    this.feeds.rain.sync(active && need.rain ? 'rain' : null);
    this.feeds.cloud.sync(active && need.cloud ? 'cloud' : null);
    this.#draw();
  }

  #draw() {
    const need = this.#needs();
    const { level, colors } = this.#want;
    const wind = need.wind && this.feeds.wind.grid?.head.id === `wind-${level}` ? this.feeds.wind.grid : null;
    this.#lines.setField(wind);
    const layers = [];
    // Wind has the map's colours to itself; with rain or cloud it is shown as lines only.
    if (wind && colors && !need.rain && !need.cloud) layers.push({ kind: 'wind', grid: wind });
    if (need.cloud && this.feeds.cloud.grid) layers.push({ kind: 'cloud', grid: this.feeds.cloud.grid });
    if (need.rain && this.feeds.rain.grid) layers.push({ kind: 'rain', grid: this.feeds.rain.grid });
    this.#shade.set(layers);
  }

  /** `spot` is { lat, lon, label } or null. */
  render({ units, spot }) {
    const { allowed, level, colors, wind: windOn, rain: rainOn, clouds: cloudsOn } = this.#want;
    const need = this.#needs();
    const reading = (kind) => {
      const feed = this.feeds[kind];
      return need[kind] && spot && feed.grid ? feed.grid.values(spot.lat, spot.lon) : null;
    };
    const wind = reading('wind');
    const rain = reading('rain');
    const cloud = reading('cloud');
    const blow = wind && describeWind({ u: wind[0], v: wind[1] });
    const calm = blow && blow.speedKt < 1;

    const tile = (id, kind, on, value) => {
      setAttr($(`wx-${id}`), 'aria-pressed', String(on));
      $(`wx-${id}`).disabled = !allowed;
      const { grid, state } = this.feeds[kind];
      setText($(`wx-${id}-value`), !allowed || !on ? 'Off' : !grid ? (state === 'unavailable' ? 'Unavailable' : 'Loading…') : value ?? 'On');
    };
    tile('wind', 'wind', windOn && allowed, blow && (calm ? 'Calm' : formatSpeed(blow.speedKt, units)));
    tile('rain', 'rain', rainOn && allowed, rain && describeRain(rain[0], rain[1]));
    tile('clouds', 'cloud', cloudsOn && allowed, cloud && `${Math.round(Math.max(0, Math.min(100, cloud[0])))}%`);

    let where = '';
    if (!allowed) where = 'Off in demo mode, because weather is real data.';
    else if (wind || rain || cloud) {
      const extra = [blow && !calm && `wind from the ${compassName(blow.fromDeg)}`, rain && rainRate(rain[0])].filter(Boolean);
      where = [spot.label, ...extra].join(', ');
    }
    // Keep the line (blank if need be) while a layer is on, so the panel does not jump as the pointer moves.
    $('wx-where').hidden = !where && !(allowed && spot && (need.wind || need.rain || need.cloud));
    setText($('wx-where-text'), where);
    // The arrow points the way the air is moving.
    $('wx-arrow-box').toggleAttribute('hidden', !blow || calm);
    if (blow) setAttr($('wx-arrow'), 'transform', `rotate(${Math.round(blow.fromDeg + 180)} 12 12)`);

    $('wx-level-row').hidden = !need.wind;
    if (document.activeElement !== $('wx-level')) this.showLevel(WIND_LEVELS.findIndex((l) => l.id === level), units);
    $('wx-scale-wind').hidden = !need.wind || !colors || need.rain || need.cloud;
    $('wx-scale-rain').hidden = $('wx-scale-snow').hidden = !need.rain;
    $('wx-scale-cloud').hidden = !need.cloud;

    const times = Object.keys(need).filter((k) => need[k]).map((k) => this.feeds[k].grid?.head.validTime).filter(Boolean);
    $('wx-src').hidden = !times.length;
    if (times.length) setText($('wx-src'), `NOAA forecast for ${new Date(Math.min(...times)).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`);
  }

  /** Slider position and its words. */
  showLevel(index, units) {
    const name = (l) => {
      if (l.ft === 0) return 'Ground';
      return formatAltitude(units === 'metric' ? (Math.round((l.ft * 0.3048) / 100) * 100) / 0.3048 : l.ft, units);
    };
    $('wx-level').value = index;
    setText($('wx-level-out'), name(WIND_LEVELS[index]));
    setAttr($('wx-level'), 'aria-valuetext', name(WIND_LEVELS[index]));
    setText($('wx-level-top'), name(WIND_LEVELS.at(-1)));
  }

  /** Legend blocks, in the units and theme on screen. */
  static drawScales(units, theme) {
    const wind = (kt) => (units === 'metric' ? Math.round((kt * 1.852) / 5) * 5 : kt);
    const speed = units === 'metric' ? 'km/h' : 'kt';
    const ticks = {
      wind: ['Calm', `${wind(20)} ${speed}`, `${wind(60)} ${speed}`, 'Strong'],
      rain: ['Light', '', '', 'Heavy'],
      snow: ['Light', '', '', 'Heavy'],
      cloud: ['Clear', '', '', 'Overcast'],
    };
    for (const [kind, values] of Object.entries(LEGENDS)) {
      const bar = $(`wx-bar-${kind}`);
      const ctx = bar.getContext('2d');
      const w = bar.width / values.length;
      ctx.clearRect(0, 0, bar.width, bar.height);
      values.forEach((v, i) => {
        const [r, g, b, a] = shadeColor(kind, v, theme);
        ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${kind === 'cloud' ? Math.max(a * 1.5, 0.08) : Math.max(a, 0.35)})`;
        ctx.fillRect(i * w, 0, w - 4, bar.height);
      });
      [...$(`wx-ticks-${kind}`).children].forEach((el, i) => setText(el, ticks[kind][i]));
    }
  }
}
