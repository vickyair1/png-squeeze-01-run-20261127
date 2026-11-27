// png-squeeze-01 entry — head: imports, PNG codec, forms/filters/screen.
// Assembled into a single self-contained main.ts (no imports beyond node builtins).
import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { constants, deflateSync, inflateSync } from 'node:zlib';

/* ---------- PNG codec (adapted from the kit's program/generator/subject/png.mjs, MIT) ---------- */
const SIGNATURE = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const CHUNKS = ['IHDR', 'PLTE', 'tRNS', 'IDAT', 'IEND'];
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
function crc32(bytes, start = 0, end = bytes.length) {
  let c = -1;
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
function adler32(bytes) {
  let a = 1, b = 0;
  for (let i = 0; i < bytes.length;) {
    const end = Math.min(bytes.length, i + 5552);
    for (; i < end; i++) { a += bytes[i]; b += a; }
    a %= 65521; b %= 65521;
  }
  return ((b << 16) | a) >>> 0;
}
const ascii = (s) => Uint8Array.from(s, (ch) => ch.charCodeAt(0));
function pngOf(chunks) {
  let size = SIGNATURE.length;
  for (const [, data] of chunks) size += 12 + data.length;
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  out.set(SIGNATURE, 0);
  let at = SIGNATURE.length;
  for (const [type, data] of chunks) {
    view.setUint32(at, data.length);
    out.set(ascii(type), at + 4);
    out.set(data, at + 8);
    view.setUint32(at + 8 + data.length, crc32(out, at + 4, at + 8 + data.length));
    at += 12 + data.length;
  }
  return out;
}
function ihdrOf(width, height, colourType) {
  const d = new Uint8Array(13);
  const v = new DataView(d.buffer);
  v.setUint32(0, width);
  v.setUint32(4, height);
  d[8] = 8;
  d[9] = colourType;
  return d;
}
function paeth(a, b, c) {
  const p = a + b - c;
  const pa = p > a ? p - a : a - p;
  const pb = p > b ? p - b : b - p;
  const pc = p > c ? p - c : c - p;
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}
function filterRow(type, cur, prev, bpp, out) {
  const n = cur.length;
  if (type === 0) out.set(cur);
  else if (type === 1) {
    for (let i = 0; i < n; i++) out[i] = cur[i] - (i >= bpp ? cur[i - bpp] : 0);
  } else if (type === 2) {
    for (let i = 0; i < n; i++) out[i] = cur[i] - (prev === null ? 0 : prev[i]);
  } else if (type === 3) {
    for (let i = 0; i < n; i++) out[i] = cur[i] - (((i >= bpp ? cur[i - bpp] : 0) + (prev === null ? 0 : prev[i])) >> 1);
  } else {
    for (let i = 0; i < n; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0;
      const b = prev === null ? 0 : prev[i];
      const c = prev !== null && i >= bpp ? prev[i - bpp] : 0;
      out[i] = cur[i] - paeth(a, b, c);
    }
  }
}
function signedSum(row) {
  let s = 0;
  for (let i = 0; i < row.length; i++) { const v = row[i]; s += v < 128 ? v : 256 - v; }
  return s;
}
const fail = (why) => ({ ok: false, why });
function decodePng(bytes, expect = null) {
  if (!(bytes instanceof Uint8Array)) return fail('it is not bytes');
  if (bytes.length < SIGNATURE.length || SIGNATURE.some((b, i) => bytes[i] !== b)) return fail('no PNG signature');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = SIGNATURE.length;
  let header = null, palette = null, trns = null;
  const idat = [];
  let idatDone = false, ended = false;
  while (at < bytes.length) {
    if (ended) return fail('bytes after IEND');
    if (at + 12 > bytes.length) return fail('chunk cut short');
    const len = view.getUint32(at);
    if (len > 0x7fffffff || at + 12 + len > bytes.length) return fail('chunk overruns file');
    const type = String.fromCharCode(bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]);
    if (!/^[A-Za-z]{4}$/.test(type)) return fail('bad chunk type');
    if (crc32(bytes, at + 4, at + 8 + len) !== view.getUint32(at + 8 + len)) return fail(type + ' CRC fail');
    const data = bytes.subarray(at + 8, at + 8 + len);
    at += 12 + len;
    if (!CHUNKS.includes(type)) return fail('chunk ' + type + ' not read');
    if (header === null && type !== 'IHDR') return fail('first chunk not IHDR');
    if (type !== 'IDAT' && idat.length > 0) idatDone = true;
    if (type === 'IHDR') {
      if (header !== null) return fail('IHDR twice');
      if (len !== 13) return fail('IHDR not 13 bytes');
      const dv = new DataView(data.buffer, data.byteOffset, 13);
      header = { width: dv.getUint32(0), height: dv.getUint32(4), depth: data[8], colourType: data[9], compression: data[10], filter: data[11], interlace: data[12] };
      if (header.width === 0 || header.height === 0) return fail('zero size');
      if (expect !== null && (header.width !== expect.width || header.height !== expect.height)) return fail('wrong size');
      if (header.depth !== 8) return fail('bit depth not 8');
      if (!Object.hasOwn(CHANNELS, header.colourType)) return fail('bad colour type');
      if (header.compression !== 0 || header.filter !== 0) return fail('bad compression/filter method');
      if (header.interlace !== 0) return fail('interlaced');
    } else if (type === 'PLTE') {
      if (palette !== null) return fail('PLTE twice');
      if (header.colourType !== 3) return fail('PLTE with wrong colour type');
      if (idat.length > 0) return fail('PLTE after IDAT');
      if (len === 0 || len % 3 !== 0 || len > 768) return fail('bad PLTE');
      palette = data;
    } else if (type === 'tRNS') {
      if (trns !== null) return fail('tRNS twice');
      if (idat.length > 0) return fail('tRNS after IDAT');
      const ct = header.colourType;
      if (ct === 3) {
        if (palette === null) return fail('tRNS before PLTE');
        if (len > palette.length / 3) return fail('tRNS longer than palette');
      } else if (ct === 0 || ct === 2) {
        if (len !== (ct === 0 ? 2 : 6)) return fail('bad tRNS length');
        for (let i = 0; i < len; i += 2) if (data[i] !== 0) return fail('tRNS sample over 255');
      } else return fail('tRNS with colour type ' + ct);
      trns = data;
    } else if (type === 'IDAT') {
      if (idatDone) return fail('IDAT not in a row');
      if (header.colourType === 3 && palette === null) return fail('IDAT before PLTE');
      idat.push(data);
    } else {
      if (len !== 0) return fail('IEND not empty');
      ended = true;
    }
  }
  if (!ended) return fail('no IEND');
  if (idat.length === 0) return fail('no IDAT');
  const { width, height, colourType } = header;
  const bpp = CHANNELS[colourType];
  const stride = width * bpp;
  const expected = height * (stride + 1);
  if (!Number.isSafeInteger(expected) || expected > 1 << 30) return fail('image too large');
  let raw;
  try {
    raw = inflateSync(idat.length === 1 ? idat[0] : Buffer.concat(idat), { maxOutputLength: expected + 1 });
  } catch (err) {
    return fail('IDAT not one zlib stream');
  }
  if (raw.length !== expected) return fail('IDAT inflates to wrong size');
  const samples = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const ft = raw[y * (stride + 1)];
    if (ft > 4) return fail('row filter ' + ft);
    const src = y * (stride + 1) + 1;
    const o = y * stride;
    const p = o - stride;
    if (ft === 0) samples.set(raw.subarray(src, src + stride), o);
    else if (ft === 1) {
      for (let i = 0; i < stride; i++) samples[o + i] = raw[src + i] + (i >= bpp ? samples[o + i - bpp] : 0);
    } else if (ft === 2) {
      for (let i = 0; i < stride; i++) samples[o + i] = raw[src + i] + (y > 0 ? samples[p + i] : 0);
    } else if (ft === 3) {
      for (let i = 0; i < stride; i++) samples[o + i] = raw[src + i] + (((i >= bpp ? samples[o + i - bpp] : 0) + (y > 0 ? samples[p + i] : 0)) >> 1);
    } else {
      for (let i = 0; i < stride; i++) {
        const a = i >= bpp ? samples[o + i - bpp] : 0;
        const b = y > 0 ? samples[p + i] : 0;
        const c = y > 0 && i >= bpp ? samples[p + i - bpp] : 0;
        samples[o + i] = raw[src + i] + paeth(a, b, c);
      }
    }
  }
  const n = width * height;
  const rgba = new Uint8Array(n * 4);
  if (colourType === 6) rgba.set(samples);
  else if (colourType === 2) {
    const key = trns === null ? -1 : (trns[1] << 16) | (trns[3] << 8) | trns[5];
    for (let i = 0, s = 0, d = 0; i < n; i++, s += 3, d += 4) {
      rgba[d] = samples[s]; rgba[d + 1] = samples[s + 1]; rgba[d + 2] = samples[s + 2];
      rgba[d + 3] = ((samples[s] << 16) | (samples[s + 1] << 8) | samples[s + 2]) === key ? 0 : 255;
    }
  } else if (colourType === 0) {
    const key = trns === null ? -1 : trns[1];
    for (let i = 0, d = 0; i < n; i++, d += 4) {
      const g = samples[i];
      rgba[d] = rgba[d + 1] = rgba[d + 2] = g;
      rgba[d + 3] = g === key ? 0 : 255;
    }
  } else if (colourType === 4) {
    for (let i = 0, s = 0, d = 0; i < n; i++, s += 2, d += 4) {
      rgba[d] = rgba[d + 1] = rgba[d + 2] = samples[s];
      rgba[d + 3] = samples[s + 1];
    }
  } else {
    const entries = palette.length / 3;
    const lut = new Uint8Array(entries * 4);
    for (let e = 0; e < entries; e++) {
      lut[e * 4] = palette[e * 3];
      lut[e * 4 + 1] = palette[e * 3 + 1];
      lut[e * 4 + 2] = palette[e * 3 + 2];
      lut[e * 4 + 3] = trns !== null && e < trns.length ? trns[e] : 255;
    }
    for (let i = 0, d = 0; i < n; i++, d += 4) {
      const e = samples[i];
      if (e >= entries) return fail('palette index out of range');
      rgba[d] = lut[e * 4]; rgba[d + 1] = lut[e * 4 + 1]; rgba[d + 2] = lut[e * 4 + 2]; rgba[d + 3] = lut[e * 4 + 3];
    }
  }
  return { ok: true, width, height, colourType, rgba };
}

/* ---------- Forms, filters, screen (adapted from the kit's scale.mjs, MIT) ---------- */
function wordsOf(rgba) {
  const at = rgba.byteOffset % 4 === 0 ? rgba : rgba.slice();
  return new Uint32Array(at.buffer, at.byteOffset, at.length >>> 2);
}
function analyse(rgba) {
  const n = rgba.length >>> 2;
  const u32 = wordsOf(rgba);
  let opaque = true, grey = true;
  const counts = new Map();
  let many = false;
  for (let i = 0, d = 0; i < n; i++, d += 4) {
    if (rgba[d + 3] !== 255) opaque = false;
    if (rgba[d] !== rgba[d + 1] || rgba[d] !== rgba[d + 2]) grey = false;
    if (!many) {
      const c = u32[i];
      const k = counts.get(c);
      if (k === undefined) {
        if (counts.size === 256) many = true;
        else counts.set(c, 1);
      } else counts.set(c, k + 1);
    }
  }
  const colours = many ? null : [...counts.keys()].map((c) => {
    const b = new Uint8Array(Uint32Array.of(c).buffer);
    return { rgba: [b[0], b[1], b[2], b[3]], word: c, count: counts.get(c) };
  });
  return { opaque, grey, colours };
}
function transparentKey(rgba, grey) {
  let key = -1;
  for (let d = 0; d < rgba.length; d += 4) {
    const a = rgba[d + 3];
    if (a === 255) continue;
    if (a !== 0) return null;
    const v = grey ? rgba[d] : (rgba[d] << 16) | (rgba[d + 1] << 8) | rgba[d + 2];
    if (key === -1) key = v;
    else if (key !== v) return null;
  }
  if (key === -1) return null;
  for (let d = 0; d < rgba.length; d += 4) {
    if (rgba[d + 3] !== 255) continue;
    const v = grey ? rgba[d] : (rgba[d] << 16) | (rgba[d + 1] << 8) | rgba[d + 2];
    if (v === key) return null;
  }
  return key;
}
function samplesOf(rgba, ct) {
  const n = rgba.length >>> 2;
  if (ct === 6) return rgba;
  const ch = ct === 0 ? 1 : ct === 4 ? 2 : 3;
  const out = new Uint8Array(n * ch);
  for (let i = 0, d = 0, s = 0; i < n; i++, d += 4, s += ch) {
    if (ct === 0) out[s] = rgba[d];
    else if (ct === 4) { out[s] = rgba[d]; out[s + 1] = rgba[d + 3]; }
    else { out[s] = rgba[d]; out[s + 1] = rgba[d + 1]; out[s + 2] = rgba[d + 2]; }
  }
  return out;
}
function paletteOrder(colours, order) {
  const lum = (c) => 299 * c.rgba[0] + 587 * c.rgba[1] + 114 * c.rgba[2];
  return [...colours].sort((x, y) => {
    const ta = x.rgba[3] === 255 ? 1 : 0;
    const tb = y.rgba[3] === 255 ? 1 : 0;
    if (ta !== tb) return ta - tb;
    if (ta === 0 && x.rgba[3] !== y.rgba[3]) return x.rgba[3] - y.rgba[3];
    if (order === 'luminance') return lum(x) - lum(y) || x.word - y.word;
    return y.count - x.count || x.word - y.word;
  });
}
function paletteForm(rgba, colours, order) {
  const entries = paletteOrder(colours, order);
  const index = new Map(entries.map((c, i) => [c.word, i]));
  const plte = new Uint8Array(entries.length * 3);
  let transparent = 0;
  entries.forEach((c, i) => {
    plte[i * 3] = c.rgba[0];
    plte[i * 3 + 1] = c.rgba[1];
    plte[i * 3 + 2] = c.rgba[2];
    if (c.rgba[3] !== 255) transparent = i + 1;
  });
  const trns = transparent === 0 ? null : Uint8Array.from(entries.slice(0, transparent), (c) => c.rgba[3]);
  const n = rgba.length >>> 2;
  const u32 = wordsOf(rgba);
  const indices = new Uint8Array(n);
  for (let i = 0; i < n; i++) indices[i] = index.get(u32[i]);
  return { plte, trns, indices };
}
const SCREEN = Object.freeze({ level: 6, memLevel: 8, strategy: constants.Z_DEFAULT_STRATEGY });
const BRUTE_CONTEXT = 32768;
const BRUTE_LEVEL = 4;
function pairsOf(row, seen, stamp) {
  let n = 0;
  for (let i = 1; i < row.length; i++) {
    const pair = (row[i - 1] << 8) | row[i];
    if (seen[pair] !== stamp) { seen[pair] = stamp; n++; }
  }
  return n;
}
function filtered(samples, width, height, bpp, choice, raw = new Uint8Array(height * (width * bpp + 1))) {
  const stride = width * bpp;
  const trial = Array.from({ length: 5 }, (_, t) => {
    const row = new Uint8Array(stride + 1);
    row[0] = t;
    return row;
  });
  const seen = new Uint32Array(65536);
  let stamp = 0;
  for (let y = 0; y < height; y++) {
    const cur = samples.subarray(y * stride, (y + 1) * stride);
    const prev = y === 0 ? null : samples.subarray((y - 1) * stride, y * stride);
    const at = y * (stride + 1);
    if (typeof choice === 'number') {
      raw[at] = choice;
      filterRow(choice, cur, prev, bpp, raw.subarray(at + 1, at + 1 + stride));
      continue;
    }
    const before = raw.subarray(Math.max(0, at - BRUTE_CONTEXT), at);
    let type = 0, best = Infinity;
    for (let t = 0; t < 5; t++) {
      filterRow(t, cur, prev, bpp, trial[t].subarray(1));
      let cost;
      if (choice === 'minsum') cost = signedSum(trial[t].subarray(1));
      else if (choice === 'pairs') cost = pairsOf(trial[t].subarray(1), seen, ++stamp);
      else cost = deflateSync(trial[t], before.length === 0 ? { level: BRUTE_LEVEL, memLevel: 9 } : { level: BRUTE_LEVEL, memLevel: 9, dictionary: before }).length;
      if (cost < best) { best = cost; type = t; }
    }
    raw.set(trial[type], at);
  }
  return raw;
}
const FILTERS = Object.freeze({
  palette: Object.freeze([0]),
  paletteByLuminance: Object.freeze([0, 'minsum', 'brute']),
  channels: Object.freeze([0, 1, 2, 4, 'minsum', 'pairs', 'brute']),
  // Brute force costs five tiny zlib runs per row; on 3-4 byte/px forms it never
  // won on the practice set (minsum/pairs/fixed-0 beat it under the optimal
  // deflate) while eating ~half the screen time, so it is dropped there.
  channelsNoBrute: Object.freeze([0, 1, 2, 4, 'minsum', 'pairs']),
});
function formsOf(rgba) {
  const { opaque, grey, colours } = analyse(rgba);
  const forms = [];
  if (colours !== null) {
    for (const [order, filters] of [['count', FILTERS.palette], ['luminance', FILTERS.paletteByLuminance]]) {
      const p = paletteForm(rgba, colours, order);
      forms.push({ colourType: 3, bpp: 1, samples: p.indices, plte: p.plte, trns: p.trns, filters });
    }
    if (!grey) return forms;
  }
  const key = opaque ? null : transparentKey(rgba, grey);
  let ct, trns = null;
  if (grey) {
    ct = opaque || key !== null ? 0 : 4;
    if (key !== null) trns = Uint8Array.of(0, key);
  } else {
    ct = opaque || key !== null ? 2 : 6;
    if (key !== null) trns = Uint8Array.of(0, key >>> 16, 0, (key >>> 8) & 0xff, 0, key & 0xff);
  }
  const bpp = { 0: 1, 2: 3, 4: 2, 6: 4 }[ct];
  forms.push({ colourType: ct, bpp, samples: samplesOf(rgba, ct), plte: null, trns, filters: bpp <= 2 ? FILTERS.channels : FILTERS.channelsNoBrute });
  return forms;
}
const chunkBytes = (form) => (form.plte === null ? 0 : 12 + form.plte.length) + (form.trns === null ? 0 : 12 + form.trns.length);
function screen(rgba, width, height) {
  let best = null, spare = null;
  for (const form of formsOf(rgba)) {
    const size = height * (width * form.bpp + 1);
    const chunks = chunkBytes(form);
    for (const choice of form.filters) {
      const data = filtered(form.samples, width, height, form.bpp, choice, spare !== null && spare.length === size ? spare : new Uint8Array(size));
      spare = null;
      const zlib = deflateSync(data, SCREEN);
      const bytes = zlib.length + chunks;
      if (best === null || bytes < best.bytes) {
        if (best !== null) spare = best.data;
        best = { form, choice, data, zlib: new Uint8Array(zlib.buffer, zlib.byteOffset, zlib.length), bytes };
      } else spare = data;
    }
  }
  return best;
}
function pngOfForm(width, height, form, idat) {
  const chunks = [['IHDR', ihdrOf(width, height, form.colourType)]];
  if (form.plte !== null) chunks.push(['PLTE', form.plte]);
  if (form.trns !== null) chunks.push(['tRNS', form.trns]);
  chunks.push(['IDAT', idat]);
  chunks.push(['IEND', new Uint8Array(0)]);
  return pngOf(chunks);
}

/* ---------- Optimal deflate (dev/deflate3.mjs, zopfli-grade, pure JS) ---------- */

const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];

function lenCodeOf(len) {
  let lo = 0, hi = 28;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (LEN_BASE[mid] <= len) lo = mid; else hi = mid - 1; }
  return lo;
}
function distCodeOf(dist) {
  let lo = 0, hi = 29;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (DIST_BASE[mid] <= dist) lo = mid; else hi = mid - 1; }
  return lo;
}

// ---- Huffman code lengths: heap tree build + zlib-style overflow fix (max 15) ----
function huffLengths(freq, maxBits) {
  const n = freq.length;
  const len = new Uint8Array(n);
  const syms = [];
  for (let i = 0; i < n; i++) if (freq[i] > 0) syms.push(i);
  if (syms.length === 0) return len;
  if (syms.length === 1) { len[syms[0]] = 1; return len; }
  // heap of node indices; nodes: 0..n-1 leaves, n.. tree nodes
  const f = new Float64Array(2 * n);
  const depth = new Int32Array(2 * n);
  for (let i = 0; i < n; i++) f[i] = freq[i];
  const heap = new Int32Array(2 * n + 2);
  let heapLen = 0;
  const heapPush = (x) => {
    heap[++heapLen] = x;
    for (let c = heapLen; c > 1 && (f[heap[c]] < f[heap[c >> 1]] || (f[heap[c]] === f[heap[c >> 1]] && depth[heap[c]] < depth[heap[c >> 1]])); c >>= 1) {
      const t = heap[c]; heap[c] = heap[c >> 1]; heap[c >> 1] = t;
    }
  };
  const heapPop = () => {
    const top = heap[1]; heap[1] = heap[heapLen--];
    for (let c = 1; ; ) {
      let m = c, l = c << 1, r = l + 1;
      if (l <= heapLen && (f[heap[l]] < f[heap[m]] || (f[heap[l]] === f[heap[m]] && depth[heap[l]] < depth[heap[m]]))) m = l;
      if (r <= heapLen && (f[heap[r]] < f[heap[m]] || (f[heap[r]] === f[heap[m]] && depth[heap[r]] < depth[heap[m]]))) m = r;
      if (m === c) break;
      const t = heap[c]; heap[c] = heap[m]; heap[m] = t; c = m;
    }
    return top;
  };
  for (const s of syms) heapPush(s);
  let next = n;
  const child = new Int32Array(2 * n * 2); // child[node*2], child[node*2+1]
  while (heapLen >= 2) {
    const a = heapPop(), b = heapPop();
    f[next] = f[a] + f[b];
    depth[next] = Math.max(depth[a], depth[b]) + 1;
    child[next * 2] = a; child[next * 2 + 1] = b;
    heapPush(next);
    next++;
  }
  const root = heap[1];
  // traverse to get depths
  const stack = [root];
  const dep = new Int32Array(2 * n);
  dep[root] = 0;
  const blCount = new Int32Array(64);
  while (stack.length) {
    const x = stack.pop();
    if (x < n) { len[x] = dep[x]; if (dep[x] > 0) blCount[dep[x]]++; }
    else { dep[child[x * 2]] = dep[x] + 1; dep[child[x * 2 + 1]] = dep[x] + 1; stack.push(child[x * 2]); stack.push(child[x * 2 + 1]); }
  }
  // Length-limit repair (merge/split, Kraft-preserving): while any leaf is deeper than maxBits,
  // merge the two deepest leaves into their parent and split a leaf at the deepest level below
  // maxBits. Both steps keep the leaf count and the Kraft sum (= 1), so the result is a complete
  // binary tree's length multiset; lengths are then assigned by frequency order.
  let maxDepth = 0;
  for (let b = 63; b > maxBits; b--) if (blCount[b] > 0) { maxDepth = b; break; }
  while (maxDepth > maxBits) {
    // merge two leaves at maxDepth into one at maxDepth-1 (deepest level count is even in a
    // complete tree, so blCount[maxDepth] >= 2 here)
    blCount[maxDepth] -= 2;
    blCount[maxDepth - 1] += 1;
    // split one leaf at the deepest level below maxBits (least frequent there)
    let s = maxBits - 1;
    while (s > 1 && blCount[s] === 0) s--;
    blCount[s] -= 1;
    blCount[s + 1] += 2;
    maxDepth = 0;
    for (let b = 63; b > maxBits; b--) if (blCount[b] > 0) { maxDepth = b; break; }
  }
  {
    // reassign lengths by frequency order (shortest to most frequent)
    const order = syms.slice().sort((a, b) => freq[b] - freq[a] || a - b);
    let idx = 0;
    for (let b = 1; b <= maxBits; b++) {
      for (let k = 0; k < blCount[b]; k++) len[order[idx++]] = b;
    }
  }
  return len;
}

// canonical codes from lengths; returns Uint16Array codes (bit-reversed for LSB-first output)
function canonicalCodes(len) {
  const n = len.length;
  const blCount = new Int32Array(16);
  for (let i = 0; i < n; i++) if (len[i] > 0) blCount[len[i]]++;
  const nextCode = new Int32Array(16);
  let code = 0;
  for (let b = 1; b < 16; b++) { code = (code + blCount[b - 1]) << 1; nextCode[b] = code; }
  const codes = new Uint16Array(n);
  for (let i = 0; i < n; i++) {
    const l = len[i];
    if (l > 0) {
      let c = nextCode[l]++;
      // reverse l bits
      let r = 0;
      for (let k = 0; k < l; k++) { r = (r << 1) | (c & 1); c >>= 1; }
      codes[i] = r;
    }
  }
  return codes;
}

// fixed Huffman lengths (RFC 1951)
const FIXED_LIT_LEN = new Uint8Array(288);
for (let i = 0; i < 288; i++) FIXED_LIT_LEN[i] = i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8;
const FIXED_DIST_LEN = new Uint8Array(30).fill(5);

class BitWriter {
  constructor() { this.bytes = []; this.bitbuf = 0; this.bitcnt = 0; }
  put(code, len) {
    this.bitbuf |= code << this.bitcnt;
    this.bitcnt += len;
    while (this.bitcnt >= 8) { this.bytes.push(this.bitbuf & 0xff); this.bitbuf >>>= 8; this.bitcnt -= 8; }
  }
  align() {
    if (this.bitcnt > 0) { this.bytes.push(this.bitbuf & 0xff); this.bitbuf = 0; this.bitcnt = 0; }
  }
  raw(u8) { this.align(); for (let i = 0; i < u8.length; i++) this.bytes.push(u8[i]); }
  finish() { this.align(); return Uint8Array.from(this.bytes); }
}

// ---- LZ77 tokeniser ----
// tokens: isMatch Uint8Array, valA Int32Array (literal byte | match length), valB Int32Array (dist | 0)
function tokenizeLazy(data, opts) {
  const n = data.length;
  const maxChain = opts.maxChain ?? 1024;
  const goodLen = opts.goodLen ?? 258; // only exit early at the max match; lower values cost real bytes
  const lazyThreshold = opts.lazyThreshold ?? 32; // lookahead only when the current match is short
  const HASH_BITS = 17, HASH_SIZE = 1 << HASH_BITS, HASH_MASK = HASH_SIZE - 1;
  const head = new Int32Array(HASH_SIZE).fill(-1);
  const prev = new Int32Array(n).fill(-1);
  const hashAt = (i) => (((data[i] << 10) ^ (data[i + 1] << 5) ^ data[i + 2]) & HASH_MASK);
  const insert = (i) => { if (i + 2 < n) { const h = hashAt(i); prev[i] = head[h]; head[h] = i; } };
  // Cost model for match selection: bit costs from the given (or fixed) Huffman lengths.
  // A match is only worth emitting when it SAVES bits vs literals: saving = len*avgLit - matchBits.
  const litLen = opts.litLen ?? FIXED_LIT_LEN;
  const distLen = opts.distLen ?? FIXED_DIST_LEN;
  const lenBits = new Float64Array(259);
  for (let l = 3; l <= 258; l++) { const c = 257 + lenCodeOf(l); lenBits[l] = (litLen[c] > 0 ? litLen[c] : 15) + LEN_EXTRA[c - 257]; }
  const distBits = new Float64Array(32769);
  for (let d = 1; d <= 32768; d++) { const c = distCodeOf(d); distBits[d] = (distLen[c] > 0 ? distLen[c] : 15) + DIST_EXTRA[c]; }
  let avgLit = 0;
  { let s = 0; for (let i = 0; i < n; i++) s += litLen[data[i]]; avgLit = s / n; }
  const minDistBits = Math.min(...distLen.subarray(0, 30).filter((x) => x > 0));
  // Threshold constant: a candidate of length l can only beat the current best saving when
  // l*avgLit - (lenBits[l] + distBits[d]) > bestSaving; lenBits[l] >= 1, distBits[d] >= minDistBits,
  // so l must exceed (bestSaving + 1 + minDistBits) / avgLit. (Safe bound, never skips a winner.)
  const needBase = 1 + minDistBits;
  // Longest-and-cheapest match at i: the (len, dist) maximising bits saved. Returns [len, dist, saving].
  const findMatch = (i) => {
    if (i + 2 >= n) return [0, 0, 0];
    const h = hashAt(i);
    let bestLen = 0, bestDist = 0, bestSaving = 0;
    const maxLen = Math.min(258, n - i);
    const limit = i - 32768;
    let cand = head[h];
    let chain = 0;
    while (cand >= limit && cand >= 0 && chain < maxChain) {
      chain++;
      const dist = i - cand;
      if (dist > 0) {
        // A candidate can only beat the current best if its length exceeds the threshold
        // implied by the best saving so far (see needBase above).
        const need = bestLen === 0 ? 3 : Math.min(maxLen, Math.floor((bestSaving + needBase) / avgLit) + 1);
        if (need <= maxLen && data[cand + need - 1] === data[i + need - 1]) {
          let l = 0;
          const cap = maxLen;
          while (l + 4 <= cap && data[cand + l] === data[i + l] && data[cand + l + 1] === data[i + l + 1] && data[cand + l + 2] === data[i + l + 2] && data[cand + l + 3] === data[i + l + 3]) l += 4;
          while (l < cap && data[cand + l] === data[i + l]) l++;
          if (l >= 3) {
            const saving = l * avgLit - (lenBits[l] + distBits[dist]);
            if (saving > bestSaving) { bestSaving = saving; bestLen = l; bestDist = dist; if (l >= maxLen) break; }
          }
        }
      }
      cand = prev[cand];
    }
    return [bestLen, bestDist, bestSaving];
  };
  const cap = Math.max(1024, (n / 3) | 0);
  let arrays = { isMatch: new Uint8Array(cap), valA: new Int32Array(cap), valB: new Int32Array(cap) };
  let nt = 0;
  const emit = (m, a, b) => {
    if (nt === arrays.isMatch.length) {
      const nc = arrays.isMatch.length * 2;
      const nm = new Uint8Array(nc), na = new Int32Array(nc), nb = new Int32Array(nc);
      nm.set(arrays.isMatch); na.set(arrays.valA); nb.set(arrays.valB);
      arrays = { isMatch: nm, valA: na, valB: nb };
    }
    arrays.isMatch[nt] = m; arrays.valA[nt] = a; arrays.valB[nt] = b; nt++;
  };
  let i = 0;
  while (i < n) {
    const [len1, dist1, sav1] = findMatch(i);
    if (len1 >= 3 && sav1 > 0) {
      insert(i);
      let useLen = len1, useDist = dist1;
      if (len1 < lazyThreshold && i + 1 < n - 2) {
        const [len2, , sav2] = findMatch(i + 1);
        if (sav2 > sav1) { emit(0, data[i], 0); i++; continue; } // defer: next position saves more
      }
      emit(1, useLen, useDist);
      for (let k = 1; k < useLen; k++) insert(i + k);
      i += useLen;
    } else {
      insert(i);
      emit(0, data[i], 0);
      i++;
    }
  }
  return { isMatch: arrays.isMatch.subarray(0, nt), valA: arrays.valA.subarray(0, nt), valB: arrays.valB.subarray(0, nt), count: nt };
}

// ---- Block encoding ----

const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

// RLE-encode a code-length sequence (lit+dist lengths) into CL symbols.
function rleLengths(lens) {
  const syms = [];
  let i = 0;
  const n = lens.length;
  while (i < n) {
    const v = lens[i];
    if (v === 0) {
      let j = i;
      while (j < n && lens[j] === 0) j++;
      let run = j - i;
      i = j;
      while (run >= 11) { const c = Math.min(run, 138); syms.push([18, c - 11]); run -= c; }
      if (run >= 3) { syms.push([17, run - 3]); run = 0; }
      while (run-- > 0) syms.push([0, 0]);
    } else {
      syms.push([v, 0]);
      let j = i + 1;
      while (j < n && lens[j] === v) j++;
      let run = j - (i + 1);
      i = j;
      while (run >= 3) { const c = Math.min(run, 6); syms.push([16, c - 3]); run -= c; }
      while (run-- > 0) syms.push([v, 0]);
    }
  }
  return syms;
}

// Estimate + write one block. tokens in [ts, te). inStart/inEnd: raw input byte range (for stored).
// Returns {bits} estimate; writing done by caller with chosen mode.
function blockFreqs(tokens, ts, te) {
  const litFreq = new Float64Array(288);
  const distFreq = new Float64Array(30);
  for (let t = ts; t < te; t++) {
    if (tokens.isMatch[t]) {
      litFreq[257 + lenCodeOf(tokens.valA[t])]++;
      distFreq[distCodeOf(tokens.valB[t])]++;
    } else litFreq[tokens.valA[t]]++;
  }
  litFreq[256]++;
  return { litFreq, distFreq };
}

function dynamicHeaderBits(litLen, distLen) {
  // trim HLIT/HDIST
  let hlit = 257;
  for (let i = 287; i >= 257; i--) if (litLen[i] > 0) { hlit = i + 1; break; }
  let hdist = 1;
  for (let i = 29; i >= 1; i--) if (distLen[i] > 0) { hdist = i + 1; break; }
  const lens = new Uint8Array(hlit + hdist);
  lens.set(litLen.subarray(0, hlit));
  lens.set(distLen.subarray(0, hdist), hlit);
  const syms = rleLengths(lens);
  const clFreq = new Float64Array(19);
  for (const [s] of syms) clFreq[s]++;
  const clLen = huffLengths(clFreq, 7);
  let hclen = 4;
  for (let i = 18; i >= 4; i--) if (clLen[CL_ORDER[i]] > 0) { hclen = i + 1; break; }
  let bits = 5 + 5 + 4 + hclen * 3;
  for (const [s, e] of syms) bits += clLen[s] + (s === 16 ? 2 : s === 17 ? 3 : s === 18 ? 7 : 0);
  return { bits, hlit, hdist, hclen, clLen, syms };
}

function dataBits(tokens, ts, te, litLen, distLen) {
  let bits = 0;
  for (let t = ts; t < te; t++) {
    if (tokens.isMatch[t]) {
      const lc = 257 + lenCodeOf(tokens.valA[t]);
      bits += litLen[lc] + LEN_EXTRA[lc - 257];
      const dc = distCodeOf(tokens.valB[t]);
      bits += distLen[dc] + DIST_EXTRA[dc];
    } else bits += litLen[tokens.valA[t]];
  }
  bits += litLen[256];
  return bits;
}

function writeDynamicBlock(w, tokens, ts, te, litLen, distLen, isFinal) {
  const { hlit, hdist, hclen, clLen, syms } = dynamicHeaderBits(litLen, distLen);
  w.put(isFinal ? 1 : 0, 1);
  w.put(2, 2); // dynamic
  w.put(hlit - 257, 5);
  w.put(hdist - 1, 5);
  w.put(hclen - 4, 4);
  const clCodes = canonicalCodes(clLen);
  for (let i = 0; i < hclen; i++) w.put(clLen[CL_ORDER[i]], 3); // plain 3-bit length values, NOT Huffman codes
  const clLen2 = clLen; // for sym codes use canonical of clLen
  for (const [s, e] of syms) {
    w.put(clCodes[s], clLen2[s]);
    if (s === 16) w.put(e, 2);
    else if (s === 17) w.put(e, 3);
    else if (s === 18) w.put(e, 7);
  }
  const litCodes = canonicalCodes(litLen);
  const distCodes = canonicalCodes(distLen);
  for (let t = ts; t < te; t++) {
    if (tokens.isMatch[t]) {
      const lc = 257 + lenCodeOf(tokens.valA[t]);
      w.put(litCodes[lc], litLen[lc]);
      const ex = tokens.valA[t] - LEN_BASE[lc - 257];
      if (LEN_EXTRA[lc - 257] > 0) w.put(ex, LEN_EXTRA[lc - 257]);
      const dc = distCodeOf(tokens.valB[t]);
      w.put(distCodes[dc], distLen[dc]);
      const dex = tokens.valB[t] - DIST_BASE[dc];
      if (DIST_EXTRA[dc] > 0) w.put(dex, DIST_EXTRA[dc]);
    } else {
      w.put(litCodes[tokens.valA[t]], litLen[tokens.valA[t]]);
    }
  }
  w.put(litCodes[256], litLen[256]);
}

function writeFixedBlock(w, tokens, ts, te, isFinal) {
  w.put(isFinal ? 1 : 0, 1);
  w.put(1, 2); // fixed
  const litCodes = canonicalCodes(FIXED_LIT_LEN);
  const distCodes = canonicalCodes(FIXED_DIST_LEN);
  for (let t = ts; t < te; t++) {
    if (tokens.isMatch[t]) {
      const lc = 257 + lenCodeOf(tokens.valA[t]);
      w.put(litCodes[lc], FIXED_LIT_LEN[lc]);
      const ex = tokens.valA[t] - LEN_BASE[lc - 257];
      if (LEN_EXTRA[lc - 257] > 0) w.put(ex, LEN_EXTRA[lc - 257]);
      const dc = distCodeOf(tokens.valB[t]);
      w.put(distCodes[dc], 5);
      const dex = tokens.valB[t] - DIST_BASE[dc];
      if (DIST_EXTRA[dc] > 0) w.put(dex, DIST_EXTRA[dc]);
    } else {
      w.put(litCodes[tokens.valA[t]], FIXED_LIT_LEN[tokens.valA[t]]);
    }
  }
  w.put(litCodes[256], 7);
}

function writeStoredBlock(w, data, inStart, inEnd, isFinal) {
  // Each stored chunk (<= 65535 bytes) is its own DEFLATE block with its own 3-bit header.
  let at = inStart;
  let first = true;
  while (at < inEnd || first) {
    const chunk = Math.min(65535, inEnd - at);
    const last = at + chunk >= inEnd;
    w.put(last && isFinal ? 1 : 0, 1);
    w.put(0, 2);
    w.align();
    w.bytes.push(chunk & 0xff, (chunk >> 8) & 0xff, (~chunk) & 0xff, ((~chunk) >> 8) & 0xff);
    for (let i = 0; i < chunk; i++) w.bytes.push(data[at + i]);
    at += chunk;
    first = false;
  }
}

// Split tokens into blocks by input bytes; returns [{ts, te, inStart, inEnd}]
function splitBlocks(tokens, blockBytes) {
  const blocks = [];
  let ts = 0, inStart = 0, inPos = 0;
  for (let t = 0; t < tokens.count; t++) {
    inPos += tokens.isMatch[t] ? tokens.valA[t] : 1;
    if (inPos - inStart >= blockBytes && t + 1 < tokens.count) {
      blocks.push({ ts, te: t + 1, inStart, inEnd: inPos });
      ts = t + 1; inStart = inPos;
    }
  }
  blocks.push({ ts, te: tokens.count, inStart, inEnd: inPos });
  return blocks;
}

/** Raw DEFLATE stream of `data`. opts: tokenizer opts + {blockBytes, tryStored} */
function deflateRaw(data, opts = {}) {
  const tokens = tokenizeLazy(data, opts);
  return encodeTokens(data, tokens, opts);
}

/** Encode an already-tokenized stream (tokens from tokenizeLazy or a DP parse). */
function encodeTokens(data, tokens, opts = {}) {
  const blockBytes = opts.blockBytes ?? 262144;
  const blocks = splitBlocks(tokens, blockBytes);
  const w = new BitWriter();
  for (let bi = 0; bi < blocks.length; bi++) {
    const b = blocks[bi];
    const isFinal = bi === blocks.length - 1;
    const { litFreq, distFreq } = blockFreqs(tokens, b.ts, b.te);
    const hasMatch = distFreq.some((f) => f > 0);
    let best = null;
    if (hasMatch) {
      const litLen = huffLengths(litFreq, 15);
      const distLen = huffLengths(distFreq, 15);
      const hdr = dynamicHeaderBits(litLen, distLen);
      const bits = 3 + hdr.bits + dataBits(tokens, b.ts, b.te, litLen, distLen);
      best = { mode: 'dynamic', bits, litLen, distLen };
    }
    const fixedBits = 3 + dataBits(tokens, b.ts, b.te, FIXED_LIT_LEN, FIXED_DIST_LEN);
    if (!best || fixedBits < best.bits) best = { mode: 'fixed', bits: fixedBits };
    if (opts.tryStored !== false) {
      const nch = Math.max(1, Math.ceil((b.inEnd - b.inStart) / 65535));
      const storedBits = 43 * nch + (b.inEnd - b.inStart) * 8; // 3-bit header + align + LEN/NLEN per chunk
      if (storedBits < best.bits) best = { mode: 'stored', bits: storedBits };
    }
    if (best.mode === 'dynamic') writeDynamicBlock(w, tokens, b.ts, b.te, best.litLen, best.distLen, isFinal);
    else if (best.mode === 'fixed') writeFixedBlock(w, tokens, b.ts, b.te, isFinal);
    else writeStoredBlock(w, data, b.inStart, b.inEnd, isFinal);
  }
  return w.finish();
}

// ---- Optimal parsing (DP) ----
// Lengths at which the length code changes, plus 258: within a code range the bit cost is
// constant, so only the range's last length (and the match's own length) can be optimal.
const BOUNDARY = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const IS_BOUNDARY = new Uint8Array(259);
for (const b of BOUNDARY) IS_BOUNDARY[b] = 1;

/** Longest match (length, dist) at every position. Adaptive chain cap: positions with no good
 *  match yet stop early; long matches keep searching (rejections are one byte check). */
function findMatches(data, opts = {}) {
  const n = data.length;
  const maxChain = opts.maxChain ?? 2048;
  const HASH_MASK = (1 << 17) - 1;
  const head = new Int32Array(1 << 17).fill(-1);
  const prev = new Int32Array(n).fill(-1);
  const headS = new Int32Array(1 << 17).fill(-1); // run-start-only chain
  const prevS = new Int32Array(n).fill(-1);
  const matchLen = new Int32Array(n);
  const matchDist = new Int32Array(n);
  const hashAt = (i) => (((data[i] << 10) ^ (data[i + 1] << 5) ^ data[i + 2]) & HASH_MASK);
  for (let i = 0; i < n; i++) {
    if (i + 2 >= n) break;
    // search at i (chains hold positions < i)
    const h = hashAt(i);
    let best = 0, bd = 0;
    const maxLen = Math.min(258, n - i);
    const limit = i - 32768;
    let cand = head[h];
    let chain = 0; // candidates that pass the pre-check (full length computed)
    let walked = 0; // all candidates examined (pre-check is one byte compare)
    const walkCap = opts.walkCap ?? 1024;
    const fullCap = maxChain; // full length computations allowed
    while (cand >= limit && cand >= 0 && walked < walkCap) {
      walked++;
      if (best === 0 || data[cand + best] === data[i + best]) {
        if (++chain > fullCap) break;
        let l = 0;
        while (l + 4 <= maxLen && data[cand + l] === data[i + l] && data[cand + l + 1] === data[i + l + 1] && data[cand + l + 2] === data[i + l + 2] && data[cand + l + 3] === data[i + l + 3]) l += 4;
        while (l < maxLen && data[cand + l] === data[i + l]) l++;
        if (l > best) { best = l; bd = i - cand; if (l >= maxLen) break; }
      }
      cand = prev[cand];
    }
    // second walk: run-start chain (short; reaches deep row-aligned candidates
    // that the clogged full chain cannot reach within its cap)
    if (best < maxLen) {
      let cand = headS[h];
      let walked = 0;
      let full = 0;
      const fullCap2 = opts.fullCap2 ?? 16;
      while (cand >= limit && cand >= 0 && walked < 256) {
        walked++;
        if (best === 0 || data[cand + best] === data[i + best]) {
          if (++full > fullCap2) break;
          let l = 0;
          while (l + 4 <= maxLen && data[cand + l] === data[i + l] && data[cand + l + 1] === data[i + l + 1] && data[cand + l + 2] === data[i + l + 2] && data[cand + l + 3] === data[i + l + 3]) l += 4;
          while (l < maxLen && data[cand + l] === data[i + l]) l++;
          if (l > best) { best = l; bd = i - cand; if (l >= maxLen) break; }
        }
        cand = prevS[cand];
      }
    }
    matchLen[i] = best; matchDist[i] = bd;
    // insert i for later positions (both chains)
    prev[i] = head[h]; head[h] = i;
    if (i === 0 || data[i] !== data[i - 1]) { prevS[i] = headS[h]; headS[h] = i; }
  }
  return { matchLen, matchDist };
}

/** Optimal parse (shortest path) given matches and Huffman bit costs. Returns tokens. */
function dpParse(data, matches, litLen, distLen) {
  const n = data.length;
  const { matchLen, matchDist } = matches;
  const lenBits = new Float64Array(259);
  for (let l = 3; l <= 258; l++) { const c = 257 + lenCodeOf(l); lenBits[l] = (litLen[c] > 0 ? litLen[c] : 15) + LEN_EXTRA[c - 257]; }
  const distBits = new Float64Array(32769);
  for (let d = 1; d <= 32768; d++) { const c = distCodeOf(d); distBits[d] = (distLen[c] > 0 ? distLen[c] : 15) + DIST_EXTRA[c]; }
  const cost = new Float64Array(n + 1).fill(Infinity);
  const choice = new Int32Array(n + 1); // 0 = literal, else match length
  cost[0] = 0;
  for (let i = 0; i < n; i++) {
    const c0 = cost[i];
    if (c0 === Infinity) continue;
    const litC = c0 + (litLen[data[i]] > 0 ? litLen[data[i]] : 15);
    if (litC < cost[i + 1]) { cost[i + 1] = litC; choice[i + 1] = 0; }
    const ml = matchLen[i];
    if (ml >= 3) {
      const db = distBits[matchDist[i]];
      // try boundary lengths <= ml, plus ml itself
      for (let bi = 0; bi < BOUNDARY.length && BOUNDARY[bi] <= ml; bi++) {
        const l = BOUNDARY[bi];
        const nc = c0 + lenBits[l] + db;
        if (nc < cost[i + l]) { cost[i + l] = nc; choice[i + l] = l; }
      }
      if (ml !== 258 && !IS_BOUNDARY[ml]) {
        const nc = c0 + lenBits[ml] + db;
        if (nc < cost[i + ml]) { cost[i + ml] = nc; choice[i + ml] = ml; }
      }
    }
  }
  // backtrack: count tokens first
  let cnt = 0;
  for (let i = n; i > 0;) { cnt++; i -= choice[i] === 0 ? 1 : choice[i]; }
  const isMatch = new Uint8Array(cnt);
  const valA = new Int32Array(cnt);
  const valB = new Int32Array(cnt);
  let t = cnt - 1;
  for (let i = n; i > 0;) {
    const l = choice[i];
    if (l === 0) { isMatch[t] = 0; valA[t] = data[i - 1]; valB[t] = 0; i--; }
    else { isMatch[t] = 1; valA[t] = l; valB[t] = matchDist[i - l]; i -= l; }
    t--;
  }
  return { isMatch, valA, valB, count: cnt, cost: cost[n] };
}

function tokenFreqs(tokens) {
  const lf = new Float64Array(288);
  const df = new Float64Array(30);
  for (let t = 0; t < tokens.count; t++) {
    if (tokens.isMatch[t]) { lf[257 + lenCodeOf(tokens.valA[t])]++; df[distCodeOf(tokens.valB[t])]++; }
    else lf[tokens.valA[t]]++;
  }
  lf[256]++;
  return { lf, df };
}

/** Full optimal pipeline: match pass, raw-frequency cost model, DP, one refinement DP, encode. */
function deflateOptimal(data, opts = {}) {
  const matches = findMatches(data, opts);
  // initial lit lengths from raw byte frequencies (literals priced as cheap as they are)
  const rawF = new Float64Array(288);
  for (let i = 0; i < data.length; i++) rawF[data[i]]++;
  rawF[256] = 1;
  let litLen = huffLengths(rawF, 15);
  let distLen = FIXED_DIST_LEN;
  let tokens = dpParse(data, matches, litLen, distLen);
  // one refinement with lengths from the parse's own frequencies
  const { lf, df } = tokenFreqs(tokens);
  litLen = huffLengths(lf, 15);
  distLen = df.some((f) => f > 0) ? huffLengths(df, 15) : FIXED_DIST_LEN;
  tokens = dpParse(data, matches, litLen, distLen);
  return encodeTokens(data, tokens, opts);
}


/* ---------- Driver ---------- */
function zlibWrap(raw, data) {
  const out = new Uint8Array(2 + raw.length + 4);
  out[0] = 0x78;
  out[1] = 0x9c;
  out.set(raw, 2);
  new DataView(out.buffer).setUint32(2 + raw.length, adler32(data));
  return out;
}
function equalBytes(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  const inPath = join(I, id, 'image.png');
  const outDir = join(O, id);
  mkdirSync(outDir, { recursive: true });
  const outPath = join(outDir, 'image.png');
  try {
    const bytes = new Uint8Array(readFileSync(inPath));
    const dec = decodePng(bytes, { width: 1280, height: 720 });
    if (!dec.ok) throw new Error('decode: ' + dec.why);
    const rgba = dec.rgba;
    const best = screen(rgba, 1280, 720);
    const data = best.data;
    // Small filtered data (palette/grey, <= ~1.2 MB) gets the deep search; large
    // photographic data gets the fast search. Both were measured on the practice
    // set: deep ~2-4 s, fast ~3-4.5 s per instance, whole set ~35 s on this VM.
    const opts = data.length <= 1200000
      ? { maxChain: 64, walkCap: 1024, fullCap2: 16, blockBytes: 262144 }
      : { maxChain: 32, walkCap: 128, fullCap2: 8, blockBytes: 262144 };
    const raw = deflateOptimal(data, opts);
    const png = pngOfForm(1280, 720, best.form, zlibWrap(raw, data));
    const chk = decodePng(png, { width: 1280, height: 720 });
    if (!chk.ok || !equalBytes(chk.rgba, rgba)) throw new Error('verify failed');
    writeFileSync(outPath, png);
  } catch (e) {
    // Fallback: a valid copy of the input still answers the instance (0 points).
    copyFileSync(inPath, outPath);
  }
}
