// Minimal GRIB2 reader for what NOAA's GFS uses: regular lat/lon grids with simple
// packing (5.0) or complex packing with spatial differencing (5.2, 5.3), no bitmap.
// The input is untrusted, so every length is checked before it is used.
import { ParseError } from './normalize.js';

const MAX_POINTS = 1440 * 721;
const fail = (why) => { throw new ParseError(`grib: ${why}`); };

/** Sign-and-magnitude integer, as GRIB stores negatives. */
const signed = (v, bits) => (v >= 2 ** (bits - 1) ? -(v - 2 ** (bits - 1)) : v);

class Bits {
  constructor(buf, pos, end) {
    Object.assign(this, { buf, pos, end, hold: 0, have: 0 });
  }
  read(n) {
    if (n === 0) return 0;
    while (this.have < n) {
      if (this.pos >= this.end) fail('data too short');
      this.hold = (this.hold % 2 ** this.have) * 256 + this.buf[this.pos];
      this.pos += 1;
      this.have += 8;
    }
    this.have -= n;
    const v = Math.floor(this.hold / 2 ** this.have);
    this.hold %= 2 ** this.have;
    return v;
  }
  align() {
    this.hold = 0;
    this.have = 0;
  }
}

function readGrid(s) {
  if (s.length < 72 || s.readUInt16BE(12) !== 0) fail('grid type');
  const nx = s.readUInt32BE(30);
  const ny = s.readUInt32BE(34);
  if (nx < 2 || ny < 2 || nx * ny > MAX_POINTS || s.readUInt32BE(6) !== nx * ny) fail('grid size');
  const northward = s[71] === 0x40; // rows run south to north; turned round after unpacking
  if (s[71] !== 0 && !northward) fail('scan order');
  return {
    nx, ny, northward,
    lat0: signed(s.readUInt32BE(northward ? 55 : 46), 32) / 1e6,
    lon0: signed(s.readUInt32BE(50), 32) / 1e6,
    dLon: s.readUInt32BE(63) / 1e6,
    dLat: s.readUInt32BE(67) / 1e6,
  };
}

function readProduct(s) {
  if (s.length < 28 || s.readUInt16BE(7) > 1000) fail('product');
  return {
    template: s.readUInt16BE(7), // 0 is a moment in time; others are averages over a period
    category: s[9], parameter: s[10], forecastHour: s.readUInt32BE(18), hourUnit: s[17], levelType: s[22],
    level: s.readUInt32BE(24) / 10 ** s[23],
  };
}

function unpack(rep, data, grid) {
  const count = grid.nx * grid.ny;
  const template = rep.readUInt16BE(9);
  if (rep.readUInt32BE(5) !== count) fail('missing points');
  const ref = rep.readFloatBE(11);
  const scale = 2 ** signed(rep.readUInt16BE(15), 16);
  const dec = 10 ** signed(rep.readUInt16BE(17), 16);
  const nbits = rep[19];
  if (nbits > 32) fail('bit width');
  const out = new Float64Array(count);
  let bits = new Bits(data, 5, data.length);

  if (template === 0) {
    for (let i = 0; i < count; i += 1) out[i] = bits.read(nbits);
  } else if (template === 2 || template === 3) {
    if (rep.length < (template === 3 ? 49 : 47) || rep[22] !== 0) fail('packing options');
    const groups = rep.readUInt32BE(31);
    if (groups < 1 || groups > count) fail('groups');
    const [widthRef, widthBits, lengthRef, lengthStep, lastLength, lengthBits] = [rep[35], rep[36], rep.readUInt32BE(37), rep[41], rep.readUInt32BE(42), rep[46]];
    if (widthBits > 32 || lengthBits > 32) fail('bit width');
    const order = template === 3 ? rep[47] : 0;
    const extra = template === 3 ? rep[48] : 0;
    if (order > 2 || extra > 4) fail('differencing');
    const first = [];
    let minDiff = 0;
    if (order) {
      const v = [];
      for (let i = 0; i <= order; i += 1) v.push(signed(bits.read(extra * 8), extra * 8));
      minDiff = v.pop();
      first.push(...v);
    }
    const readAll = (n) => {
      const a = new Float64Array(groups);
      for (let i = 0; i < groups; i += 1) a[i] = bits.read(n);
      bits.align();
      return a;
    };
    const refs = readAll(nbits);
    const widths = readAll(widthBits);
    const lengths = readAll(lengthBits);
    let k = 0;
    for (let g = 0; g < groups; g += 1) {
      const n = g === groups - 1 ? lastLength : lengthRef + lengthStep * lengths[g];
      const w = widthRef + widths[g];
      if (k + n > count || w > 32) fail('group overflow');
      for (let i = 0; i < n; i += 1) out[k++] = refs[g] + bits.read(w);
    }
    if (k !== count) fail('group total');
    if (order === 1) {
      out[0] = first[0];
      for (let i = 1; i < count; i += 1) out[i] += minDiff + out[i - 1];
    } else if (order === 2) {
      out[0] = first[0];
      out[1] = first[1];
      for (let i = 2; i < count; i += 1) out[i] += minDiff + 2 * out[i - 1] - out[i - 2];
    }
  } else fail('packing type');

  for (let i = 0; i < count; i += 1) out[i] = (ref + out[i] * scale) / dec;
  if (!grid.northward) return out;
  const turned = new Float64Array(count);
  for (let y = 0; y < grid.ny; y += 1) turned.set(out.subarray(y * grid.nx, (y + 1) * grid.nx), (grid.ny - 1 - y) * grid.nx);
  return turned;
}

/** Decodes every message in the buffer. */
export function decodeGrib2(buf) {
  const messages = [];
  let at = 0;
  while (at < buf.length) {
    if (buf.length - at < 20 || buf.toString('latin1', at, at + 4) !== 'GRIB' || buf[at + 7] !== 2) fail('not GRIB2');
    const total = Number(buf.readBigUInt64BE(at + 8));
    if (total < 20 || at + total > buf.length) fail('truncated');
    const discipline = buf[at + 6];
    const end = at + total - 4;
    let p = at + 16;
    let time = null;
    let grid = null;
    let product = null;
    let rep = null;
    while (p < end) {
      if (end - p < 5) fail('section');
      const size = buf.readUInt32BE(p);
      if (size < 5 || p + size > end) fail('section size');
      const s = buf.subarray(p, p + size);
      switch (s[4]) {
        case 1: {
          if (size < 19) fail('time');
          time = Date.UTC(s.readUInt16BE(12), s[14] - 1, s[15], s[16], s[17], s[18]);
          break;
        }
        case 3: grid = readGrid(s); break;
        case 4: product = readProduct(s); break;
        case 5: if (size < 21) fail('packing'); rep = s; break;
        case 6: if (s[5] !== 255) fail('bitmap'); break;
        case 7: {
          if (!grid || !product || !rep || time === null) fail('section order');
          messages.push({ discipline, ...product, runTime: time, grid, values: unpack(rep, s, grid) });
          break;
        }
        default:
      }
      p += size;
    }
    at += total;
  }
  return messages;
}
