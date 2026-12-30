// Spectra: reading files and the calculations behind the "Porównanie widm" tab. No DOM here.
// A spectrum is { x, y }: wavelengths in nm (rising) and values, NaN where nothing was measured.
const Spectra = (() => {
  const num = (s) => (/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(s) ? Number(s) : NaN);

  // --- Reading files ---

  // One line → fields. Handles ; TAB , and spaces, and the decimal comma ("546,07;1200,5")
  function splitLine(line) {
    if (/[;\t]/.test(line)) {
      return line.split(/[;\t]/).map((s) => s.trim().replace(/^([-+]?\d*),(\d+(e[-+]?\d+)?)$/i, '$1.$2'));
    }
    if (/^[-+]?\d+,\d+\s+[-+]?\d+(,\d+)?$/.test(line)) return line.replace(/,/g, '.').split(/\s+/);
    if (line.includes(',')) return line.split(',').map((s) => s.trim());
    return line.split(/\s+/);
  }

  // Text → [{ name, x, y, raw, light, unit }]; one entry per value column.
  // raw and light are false for ratios (transmittance, absorbance, correction factor): no dark to
  // subtract, and their area is not an amount of light
  function parseText(text, fileName = 'widmo') {
    const base = fileName.replace(/\.[a-z0-9]{1,4}$/i, '');
    const rows = [];
    let header = null;
    let cols = 0;
    for (const rawLine of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || /^[-#=]+$/.test(line) || line.startsWith('#')) continue;
      const f = splitLine(line);
      const nm = num(f[0]);
      const vals = f.slice(1).map(num);
      if (Number.isFinite(nm) && nm > 0 && vals.some(Number.isFinite)) {
        rows.push([nm, vals]);
        cols = Math.max(cols, vals.length);
      } else if (!Number.isFinite(nm) && f.length >= 2) header = f;
    }
    if (rows.length < 2) return [];
    rows.sort((a, b) => a[0] - b[0]);
    if (/^# Mosaic/m.test(text)) markGaps(rows);
    const isFactor = /^#.*response correction/im.test(text);
    const out = [];
    for (let c = 0; c < cols; c++) {
      const s = cleanAxis(rows.map((r) => r[0]), rows.map((r) => r[1][c] ?? NaN));
      if (s.y.filter(Number.isFinite).length < 2) continue;
      const label = header && header.length === cols + 1 ? header[c + 1] : '';
      const percent = /%/.test(label);
      const ratio = percent || isFactor || /^A$|^Abs\.:/.test(label);
      out.push({
        ...s,
        name: cols === 1 ? base : label || `${base} [${c + 1}]`,
        raw: !ratio,
        light: !ratio,
        unit: percent ? '%' : '',
      });
    }
    return out;
  }

  // WebSpectrometer writes ranges no frame covered as zeros
  function markGaps(rows) {
    for (let i = 0; i < rows.length; ) {
      let j = i;
      while (j < rows.length && rows[j][1][0] === 0) j++;
      if (j - i >= 10) for (let k = i; k < j; k++) rows[k][1][0] = NaN;
      i = Math.max(j, i + 1);
    }
  }

  // Wavelengths written with two decimals repeat when the real step is finer. An even axis is
  // rebuilt from its ends; otherwise repeated wavelengths are averaged
  function cleanAxis(xs, ys) {
    const n = xs.length;
    let repeats = false;
    for (let i = 1; i < n && !repeats; i++) repeats = xs[i] === xs[i - 1];
    if (!repeats) return { x: Float64Array.from(xs), y: Float64Array.from(ys) };
    const step = (xs[n - 1] - xs[0]) / (n - 1);
    if (step > 0 && xs.every((v, i) => Math.abs(v - (xs[0] + i * step)) <= 0.0151)) {
      return { x: Float64Array.from(xs, (_, i) => xs[0] + i * step), y: Float64Array.from(ys) };
    }
    const x = [];
    const y = [];
    for (let i = 0; i < n; ) {
      let j = i;
      let sum = 0;
      let cnt = 0;
      for (; j < n && xs[j] === xs[i]; j++) if (Number.isFinite(ys[j])) { sum += ys[j]; cnt++; }
      x.push(xs[i]);
      y.push(cnt ? sum / cnt : NaN);
      i = j;
    }
    return { x: Float64Array.from(x), y: Float64Array.from(y) };
  }

  // --- Sampling ---

  // First index with x[i] >= v
  function lowerBound(x, v) {
    let a = 0;
    let b = x.length;
    while (a < b) {
      const m = (a + b) >> 1;
      if (x[m] < v) a = m + 1;
      else b = m;
    }
    return a;
  }

  function medianStep(x) {
    if (x.length < 2) return NaN;
    const k = Math.max(1, Math.floor(x.length / 2000));
    const d = [];
    for (let i = 1; i < x.length; i += k) d.push(x[i] - x[i - 1]);
    d.sort((p, q) => p - q);
    return d[d.length >> 1];
  }

  // Linear interpolation; NaN outside the data and inside gaps
  function valueAt(s, nm, step = medianStep(s.x)) {
    const { x, y } = s;
    const n = x.length;
    if (!(nm >= x[0] - 1e-9 && nm <= x[n - 1] + 1e-9)) return NaN;
    const i = Math.min(n - 1, lowerBound(x, nm));
    if (i === 0 || x[i] === nm) return y[i];
    if (x[i] - x[i - 1] > 5 * step) return NaN;
    const f = Math.min(1, (nm - x[i - 1]) / (x[i] - x[i - 1]));
    return y[i - 1] * (1 - f) + y[i] * f;
  }

  // Values on another axis: averaged where the data are denser than `step`, interpolated otherwise
  function resample(s, grid, step) {
    const own = medianStep(s.x);
    const out = new Float64Array(grid.length);
    if (own > 0.75 * step) {
      for (let i = 0; i < grid.length; i++) out[i] = valueAt(s, grid[i], own);
      return out;
    }
    const { x, y } = s;
    let a = 0;
    for (let i = 0; i < grid.length; i++) {
      while (a < x.length && x[a] < grid[i] - step / 2) a++;
      let sum = 0;
      let cnt = 0;
      for (let k = a; k < x.length && x[k] < grid[i] + step / 2; k++) if (Number.isFinite(y[k])) { sum += y[k]; cnt++; }
      out[i] = cnt ? sum / cnt : NaN;
    }
    return out;
  }

  function makeGrid(lo, hi, step, max = 400000) {
    const st = Math.max(step, (hi - lo) / (max - 1));
    const n = Math.floor((hi - lo) / st + 1e-6) + 1;
    return { step: st, x: Float64Array.from({ length: n }, (_, i) => lo + i * st) };
  }

  // Common axis of two spectra: their overlap, with the coarser of the two steps
  function commonGrid(a, b) {
    const lo = Math.max(a.x[0], b.x[0]);
    const hi = Math.min(a.x[a.x.length - 1], b.x[b.x.length - 1]);
    return hi > lo ? makeGrid(lo, hi, Math.max(medianStep(a.x), medianStep(b.x))) : null;
  }

  // --- Processing ---

  const shifted = (s, nm) => (nm ? { x: s.x.map((v) => v + nm), y: s.y } : s);

  // dark: number or spectrum
  function minusDark(s, dark) {
    if (typeof dark === 'number') return { x: s.x, y: s.y.map((v) => v - dark) };
    const st = medianStep(dark.x);
    return { x: s.x, y: s.y.map((v, i) => v - valueAt(dark, s.x[i], st)) };
  }

  // Running mean over `width` nm; gaps stay gaps
  function smooth(s, width) {
    const { x, y } = s;
    const n = x.length;
    if (!(width > 0)) return s;
    const out = new Float64Array(n);
    let a = 0;
    let b = 0;
    let sum = 0;
    let cnt = 0;
    for (let i = 0; i < n; i++) {
      for (; b < n && x[b] <= x[i] + width / 2; b++) if (Number.isFinite(y[b])) { sum += y[b]; cnt++; }
      for (; x[a] < x[i] - width / 2; a++) if (Number.isFinite(y[a])) { sum -= y[a]; cnt--; }
      out[i] = Number.isFinite(y[i]) ? sum / cnt : NaN;
    }
    return { x, y: out };
  }

  const scaled = (s, k) => ({ x: s.x, y: s.y.map((v) => v * k) });

  // Trapezoids over [lo, hi]; clip: count negative values (noise around the dark) as 0
  function area(s, lo = -Infinity, hi = Infinity, clip = false) {
    const { x, y } = s;
    const gap = 5 * medianStep(x);
    let sum = 0;
    for (let i = Math.max(1, lowerBound(x, lo)); i < x.length && x[i - 1] < hi; i++) {
      let [x0, x1, y0, y1] = [x[i - 1], x[i], y[i - 1], y[i]];
      if (!Number.isFinite(y0) || !Number.isFinite(y1) || x1 - x0 > gap) continue;
      const slope = (y1 - y0) / (x1 - x0);
      if (x0 < lo) { y0 += slope * (lo - x0); x0 = lo; }
      if (x1 > hi) { y1 += slope * (hi - x1); x1 = hi; }
      if (x1 <= x0) continue;
      if (clip) { y0 = Math.max(0, y0); y1 = Math.max(0, y1); }
      sum += ((y0 + y1) / 2) * (x1 - x0);
    }
    return sum;
  }

  function maxOf(s, lo = -Infinity, hi = Infinity) {
    let at = -1;
    for (let i = lowerBound(s.x, lo); i < s.x.length && s.x[i] <= hi; i++) {
      if (Number.isFinite(s.y[i]) && (at < 0 || s.y[i] > s.y[at])) at = i;
    }
    return at < 0 ? null : { x: s.x[at], y: s.y[at] };
  }

  // --- Background level, for showing weak and strong lines together ---

  const median = (list) => Float64Array.from(list).sort()[list.length >> 1];

  // { base, noise }: the level the spectrum stands on (a camera gives counts also without light) and
  // its scatter. Taken from medians of short pieces, so lines do not raise it. A spectrum whose
  // pieces differ a lot has a continuum: there its lowest pieces are the level
  function background(s) {
    const ys = s.y.filter(Number.isFinite);
    const n = ys.length;
    if (n < 2) return { base: 0, noise: 1 };
    let max = -Infinity;
    for (const v of ys) if (v > max) max = v;
    const size = Math.max(1, Math.ceil(n / 200));
    const pieces = [];
    for (let i = 0; i < n; i += size) pieces.push(median(ys.subarray(i, i + size)));
    pieces.sort((p, q) => p - q);
    const low = pieces[Math.floor(0.02 * (pieces.length - 1))];
    const mid = pieces[pieces.length >> 1];
    // Neighbouring samples of a joined scan are not independent, hence the distance
    const lag = Math.min(8, n - 1);
    const steps = [];
    for (let i = lag; i < n; i++) steps.push(Math.abs(ys[i] - ys[i - lag]));
    let noise = median(steps) / 0.954;
    const flat = mid - low <= 0.005 * (max - low);
    if (flat) noise = Math.hypot(noise, 1.48 * median(pieces.map((v) => Math.abs(v - mid))));
    return { base: flat ? mid : low, noise: Math.max(noise, Math.abs(max - low) * 1e-6) || 1 };
  }

  // Lines standing out of the noise, also those thousands of times weaker than the strongest one.
  // Heights are on the arcsinh scale: even near the background, logarithmic above it
  function weakPeaks(s, lo, hi, { base, noise }) {
    const c = { x: s.x, y: s.y.map((v) => Math.asinh((v - base) / (3 * noise))) };
    let min = Infinity;
    let max = -Infinity;
    for (let i = lowerBound(c.x, lo); i < c.x.length && c.x[i] <= hi; i++) {
      if (c.y[i] < min) min = c.y[i];
      if (c.y[i] > max) max = c.y[i];
    }
    const need = Math.asinh(8 / 3); // 8 times the noise
    return max - min > need ? peaks(c, lo, hi, need / (max - min)) : [];
  }

  // --- Two spectra ---

  const OPS = {
    T: { unit: '%', ratio: true, f: (a, b) => (100 * a) / b },
    A: { unit: '', ratio: true, f: (a, b) => (a / b > 0 ? -Math.log10(a / b) : NaN) },
    diff: { unit: '', ratio: false, f: (a, b) => a - b },
    sum: { unit: '', ratio: false, f: (a, b) => a + b },
    mul: { unit: '', ratio: false, f: (a, b) => a * b },
  };

  // weak: for ratios, the share of the maximum of B below which the result is left empty.
  // Returns null when the spectra do not overlap
  function combine(op, a, b, weak = 0.02) {
    const g = commonGrid(a, b);
    if (!g || g.x.length < 2) return null;
    const ya = resample(a, g.x, g.step);
    const yb = resample(b, g.x, g.step);
    const { f, ratio } = OPS[op];
    let bMax = 0;
    if (ratio) for (const v of yb) if (v > bMax) bMax = v;
    const y = ya.map((v, i) => {
      if (ratio && !(yb[i] > 0 && yb[i] >= weak * bMax)) return NaN;
      const r = f(v, yb[i]);
      return Number.isFinite(r) ? r : NaN;
    });
    return { x: g.x, y };
  }

  // Wavelengths where the curve crosses the middle between its low and high level (filter edges).
  // The levels are the 2nd and 98th percentile, and a crossing counts only when the curve goes on
  // by 10 % of their distance, so noise does not make extra ones
  function halfEdges(s, lo, hi) {
    const i0 = lowerBound(s.x, lo);
    const xs = [];
    const ys = [];
    for (let i = i0; i < s.x.length && s.x[i] <= hi; i++) if (Number.isFinite(s.y[i])) { xs.push(s.x[i]); ys.push(s.y[i]); }
    if (ys.length < 10) return null;
    const sorted = Float64Array.from(ys).sort();
    const low = sorted[Math.floor(0.02 * (ys.length - 1))];
    const high = sorted[Math.ceil(0.98 * (ys.length - 1))];
    const mid = (low + high) / 2;
    const h = 0.1 * (high - low);
    if (!(h > 0)) return null;
    const edges = [];
    let side = 0;
    let cross = NaN;
    for (let i = 0; i < ys.length; i++) {
      if (i && (ys[i - 1] - mid) * (ys[i] - mid) <= 0 && ys[i] !== ys[i - 1]) {
        cross = xs[i - 1] + ((mid - ys[i - 1]) / (ys[i] - ys[i - 1])) * (xs[i] - xs[i - 1]);
      }
      const now = ys[i] > mid + h ? 1 : ys[i] < mid - h ? -1 : 0;
      if (now && now !== side) {
        if (side) edges.push({ x: cross, rising: now > 0 });
        side = now;
      }
    }
    return { low, high, mid, edges };
  }

  // --- Peaks ---

  // Peaks that stand out on both sides by at least `minRel` of the value range in [lo, hi].
  // Position: parabola through the top; width: at half height above the higher foot
  function peaks(s, lo, hi, minRel) {
    const xs = [];
    const ys = [];
    let min = Infinity;
    let max = -Infinity;
    for (let i = lowerBound(s.x, lo); i < s.x.length && s.x[i] <= hi; i++) {
      const v = s.y[i];
      if (!Number.isFinite(v)) continue;
      xs.push(s.x[i]);
      ys.push(v);
      if (v < min) min = v;
      if (v > max) max = v;
    }
    const delta = minRel * (max - min);
    if (!(delta > 0)) return [];
    const found = [];
    let foot = 0; // lowest sample since the last peak
    let top = -1; // candidate, once it stands `delta` above the foot
    for (let i = 1; i < ys.length; i++) {
      if (top < 0) {
        if (ys[i] < ys[foot]) foot = i;
        else if (ys[i] - ys[foot] >= delta) top = i;
      } else if (ys[i] > ys[top]) top = i;
      else if (ys[top] - ys[i] >= delta) {
        found.push({ i: top, left: foot });
        foot = i;
        top = -1;
      }
    }
    return found.map((p, k) => {
      let right = p.i;
      const end = k + 1 < found.length ? found[k + 1].left : ys.length - 1;
      for (let i = p.i; i <= end; i++) if (ys[i] < ys[right]) right = i;
      const base = Math.max(ys[p.left], ys[right]);
      const height = ys[p.i] - base;
      const half = base + height / 2;
      const cross = (from, dir, level) => {
        let i = from;
        while (i + dir >= 0 && i + dir < ys.length && ys[i + dir] > level) i += dir;
        const j = i + dir;
        if (j < 0 || j >= ys.length) return xs[i];
        return xs[i] + ((level - ys[i]) / (ys[j] - ys[i])) * (xs[j] - xs[i]);
      };
      return {
        x: topOf(xs, ys, p.i, base + 0.7 * height),
        y: ys[p.i],
        height,
        fwhm: cross(p.i, 1, half) - cross(p.i, -1, half),
      };
    });
  }

  // Vertex of the least-squares parabola through the samples around `top` that lie above `level`
  function topOf(xs, ys, top, level) {
    let a = top;
    let b = top;
    while (a > 0 && ys[a - 1] >= level) a--;
    while (b < ys.length - 1 && ys[b + 1] >= level) b++;
    a = Math.max(0, Math.min(a, top - 1));
    b = Math.min(ys.length - 1, Math.max(b, top + 1));
    if (b - a < 2) return xs[top];
    const mid = xs[top];
    const w = (xs[b] - xs[a]) / 2;
    const S = [0, 0, 0, 0, 0];
    const T = [0, 0, 0];
    for (let i = a; i <= b; i++) {
      const u = (xs[i] - mid) / w;
      const v = ys[i] - ys[top];
      for (let k = 0, p = 1; k < 5; k++, p *= u) {
        S[k] += p;
        if (k < 3) T[k] += p * v;
      }
    }
    // Cramer's rule for v = c0 + c1·u + c2·u²
    const det = (m) =>
      m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6]) + m[2] * (m[3] * m[7] - m[4] * m[6]);
    const c1 = det([S[0], T[0], S[2], S[1], T[1], S[3], S[2], T[2], S[4]]);
    const c2 = det([S[0], S[1], T[0], S[1], S[2], T[1], S[2], S[3], T[2]]);
    const u = -c1 / (2 * c2);
    const v = mid + u * w;
    return c2 * det([S[0], S[1], S[2], S[1], S[2], S[3], S[2], S[3], S[4]]) < 0 && v >= xs[a] && v <= xs[b] ? v : mid;
  }

  // --- Whole spectra ---

  const BANDS = [
    { name: 'UV', lo: -Infinity, hi: 400 },
    { name: 'Nieb.', lo: 400, hi: 500 },
    { name: 'Ziel.', lo: 500, hi: 600 },
    { name: 'Czerw.', lo: 600, hi: 700 },
    { name: 'IR', lo: 700, hi: Infinity },
  ];

  // Share of each band in the area within [lo, hi], in %
  function bandShares(s, lo, hi) {
    const total = area(s, lo, hi, true);
    return BANDS.map((b) => (total > 0 ? (100 * area(s, Math.max(lo, b.lo), Math.min(hi, b.hi), true)) / total : NaN));
  }

  // Centre of gravity of the spectrum within [lo, hi]
  function centroid(s, lo, hi) {
    const m = area({ x: s.x, y: s.y.map((v, i) => Math.max(0, v) * s.x[i]) }, lo, hi);
    return m / area(s, lo, hi, true);
  }

  // Difference of shape regardless of brightness, as in WebSpectrometer: both spectra scaled to equal
  // area, ½·∫|a − b| dλ in % (0 = same shape, 100 = nothing in common)
  function shapeDifference(a, b, lo, hi) {
    const g = commonGrid(a, b);
    if (!g) return NaN;
    const from = Math.max(lo, g.x[0]);
    const to = Math.min(hi, g.x[g.x.length - 1]);
    if (!(to > from)) return NaN;
    const ya = resample(a, g.x, g.step);
    const yb = resample(b, g.x, g.step);
    // Only where both were measured
    for (let i = 0; i < ya.length; i++) if (!Number.isFinite(ya[i] + yb[i])) ya[i] = yb[i] = NaN;
    const A = { x: g.x, y: ya.map((v) => Math.max(0, v)) };
    const B = { x: g.x, y: yb.map((v) => Math.max(0, v)) };
    const sa = area(A, from, to);
    const sb = area(B, from, to);
    if (!(sa > 0 && sb > 0)) return NaN;
    return 50 * area({ x: g.x, y: A.y.map((v, i) => Math.abs(v / sa - B.y[i] / sb)) }, from, to);
  }

  return {
    parseText, lowerBound, medianStep, valueAt, resample, makeGrid, shifted, minusDark, smooth, scaled, area, maxOf,
    OPS, combine, halfEdges, peaks, background, weakPeaks, BANDS, bandShares, centroid, shapeDifference,
  };
})();
if (typeof module !== 'undefined') module.exports = Spectra;
