// Spectrum mosaic: stitches the frames taken at successive grating angles into one spectrum.
// Taken from WebSpectrometer2.0 (src/core/mosaic.ts and scan.ts), so that a scan read from its memory
// looks the same here as there. Fix the algorithm there first, then copy it here.
const Mosaic = (() => {
  const DEFAULT_MOSAIC_OPTIONS = {
    direction: 1,
    overlap: 0.5,
    fitScale: 'auto',
    matchGain: true,
    edgeCrop: 0.02,
    includeUncertain: false,
  };
  const MIN_OVERLAP = 0.08;
  // Dispersion changes very little between neighbouring grating positions: allow ±1 % per frame
  // (a wider range lets noise or a wrong line pair pull the scale away, and the error then carries on)
  const MAX_SCALE_DEV = 0.01;
  const MIN_SCALE_NCC = 0.8;
  const MAX_GRID = 400000;
  // Motorized grating: repeatability of a stop (nm) and error of the travelled distance (flexing frame)
  const MOTOR_STOP_TOL = 1.5; // nm, scatter of the stops around the fitted scale
  const MOTOR_TOL = 2;
  const MOTOR_TRAVEL_ERR = 0.12;
  // Weight of “no travel error” in its fit: (stop error 0.7 nm / typical travel error 6 %)²
  const MOTOR_RATE_PRIOR = 136;
  function tileLength(t) {
    return t.values.length;
  }
  function tileCentre(t) {
    return t.nm0 + (t.step * (t.values.length - 1)) / 2;
  }
  function tileWidth(t) {
    return t.step * (t.values.length - 1);
  }
  function mapNm(t, p, k) {
    const c = tileCentre(t);
    return c + p.scale * (t.nm0 + k * t.step - c) + p.shift;
  }
  // Wavelength range a placed tile covers (after edge crop)
  function placedRange(t, p, edgeCrop) {
    const n = t.values.length;
    const c = Math.floor(n * edgeCrop);
    const a = mapNm(t, p, c);
    const b = mapNm(t, p, n - 1 - c);
    return a < b ? [a, b] : [b, a];
  }
  // Signal minus its running mean over 2h+1 samples: keeps lines and dips, removes the continuum
  function highPass(v, h) {
    const n = v.length;
    const pre = new Float64Array(n + 1);
    for (let i = 0; i < n; i++)
      pre[i + 1] = pre[i] + (Number.isFinite(v[i]) ? v[i] : 0);
    const out = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - h);
      const b = Math.min(n, i + h + 1);
      out[i] = v[i] - (pre[b] - pre[a]) / (b - a);
    }
    return out;
  }
  function hpHalfWindow(n) {
    return Math.max(6, Math.round(n / 50));
  }
  // Blend weight inside a tile: 0 at the (cropped) edges, rising as a raised cosine to 1 over 15 % of the tile
  function edgeWeight(k, c, n) {
    const taper = Math.max(1, 0.15 * n);
    const d = Math.min(k - c, n - 1 - c - k) / taper;
    if (d <= 0)
      return 1e-3;
    if (d >= 1)
      return 1;
    return Math.max(1e-3, 0.5 - 0.5 * Math.cos(Math.PI * d));
  }
  function buildGrid(tiles, pl, opts) {
    let lo = Infinity;
    let hi = -Infinity;
    let gs = Infinity;
    for (let i = 0; i < tiles.length; i++) {
      const p = pl[i];
      if (!p || !p.included)
        continue;
      const [a, b] = placedRange(tiles[i], p, opts.edgeCrop);
      lo = Math.min(lo, a);
      hi = Math.max(hi, b);
      gs = Math.min(gs, Math.abs(tiles[i].step * p.scale));
    }
    if (!Number.isFinite(lo) || !(gs > 0))
      return null;
    let len = Math.floor((hi - lo) / gs) + 1;
    if (len > MAX_GRID) {
      gs = (hi - lo) / (MAX_GRID - 1);
      len = MAX_GRID;
    }
    const sum = new Float64Array(len);
    const w = new Float64Array(len);
    for (let i = 0; i < tiles.length; i++) {
      const p = pl[i];
      if (!p || !p.included)
        continue;
      const t = tiles[i];
      const n = t.values.length;
      const c = Math.floor(n * opts.edgeCrop);
      const cen = tileCentre(t);
      const [a, b] = placedRange(t, p, opts.edgeCrop);
      const j0 = Math.max(0, Math.ceil((a - lo) / gs));
      const j1 = Math.min(len - 1, Math.floor((b - lo) / gs));
      for (let j = j0; j <= j1; j++) {
        const nm = lo + j * gs;
        const kf = ((nm - p.shift - cen) / p.scale + cen - t.nm0) / t.step;
        if (kf < c || kf > n - 1 - c)
          continue;
        const k0 = Math.min(n - 2, Math.floor(kf));
        const f = kf - k0;
        const v = t.values[k0] * (1 - f) + t.values[k0 + 1] * f;
        const wt = edgeWeight(kf, c, n);
        sum[j] += wt * p.gain * v;
        w[j] += wt;
      }
    }
    const raw = new Float64Array(len);
    for (let j = 0; j < len; j++)
      raw[j] = w[j] > 0 ? sum[j] / w[j] : 0;
    // High-pass window in grid samples matches the one used on the tiles
    let h = 6;
    for (let i = 0; i < tiles.length; i++) {
      const p = pl[i];
      if (p && p.included)
        h = Math.max(h, Math.round((hpHalfWindow(tiles[i].values.length) * tiles[i].step) / gs));
    }
    return { g0: lo, gs, raw, w, hp: highPass(raw, h) };
  }
  // Normalized cross-correlation of the tile (high-passed) against the grid where the grid has data
  function scoreAt(t, thp, shift, scale, D, g, crop) {
    const n = t.values.length;
    const c = Math.floor(n * crop);
    const cen = tileCentre(t);
    let sx = 0;
    let sy = 0;
    let sxx = 0;
    let syy = 0;
    let sxy = 0;
    let m = 0;
    let tot = 0;
    const len = g.raw.length;
    for (let k = c; k <= n - 1 - c; k += D) {
      tot++;
      const nm = cen + scale * (t.nm0 + k * t.step - cen) + shift;
      const gi = (nm - g.g0) / g.gs;
      const i0 = Math.floor(gi);
      if (i0 < 0 || i0 + 1 >= len)
        continue;
      if (g.w[i0] <= 0 || g.w[i0 + 1] <= 0)
        continue;
      const f = gi - i0;
      const y = g.hp[i0] * (1 - f) + g.hp[i0 + 1] * f;
      const x = thp[k];
      sx += x;
      sy += y;
      sxx += x * x;
      syy += y * y;
      sxy += x * y;
      m++;
    }
    if (m < 3)
      return { ncc: -1, pairs: m, frac: tot ? m / tot : 0 };
    const vx = sxx - (sx * sx) / m;
    const vy = syy - (sy * sy) / m;
    const cov = sxy - (sx * sy) / m;
    const ncc = vx > 0 && vy > 0 ? cov / Math.sqrt(vx * vy) : -1;
    return { ncc, pairs: m, frac: tot ? m / tot : 0 };
  }
  // Number of lines / dips of the grid in the wavelength range [a, b]
  function countFeatures(g, a, b, hpHalf) {
    const i0 = Math.max(0, Math.ceil((a - g.g0) / g.gs));
    const i1 = Math.min(g.hp.length - 1, Math.floor((b - g.g0) / g.gs));
    if (i1 - i0 < 5)
      return 0;
    const vals = [];
    for (let i = i0; i <= i1; i++)
      if (g.w[i] > 0)
        vals.push(Math.abs(g.hp[i]));
    if (vals.length < 5)
      return 0;
    vals.sort((x, y) => x - y);
    const noise = Math.max(1e-9, vals[Math.floor(vals.length / 2)] * 1.4826);
    // Max |hp| as the scale for the threshold so a strong line does not count its own wings
    const peak = vals[vals.length - 1];
    const thr = Math.max(6 * noise, 0.08 * peak);
    const sep = Math.max(2, Math.round(hpHalf / 2));
    let count = 0;
    let last = -Infinity;
    for (let i = i0 + 1; i < i1; i++) {
      const v = Math.abs(g.hp[i]);
      if (g.w[i] <= 0 || v < thr)
        continue;
      if (v < Math.abs(g.hp[i - 1]) || v < Math.abs(g.hp[i + 1]))
        continue;
      if (i - last < sep)
        continue;
      count++;
      last = i;
    }
    return count;
  }
  function parabolaOffset(a, b, c) {
    const den = a - 2 * b + c;
    if (!(Math.abs(den) > 1e-12))
      return 0;
    const d = (0.5 * (a - c)) / den;
    return Math.max(-1, Math.min(1, d));
  }
  function register(t, g, prior, opts, quick) {
    const n = t.values.length;
    const h = hpHalfWindow(n);
    const thp = highPass(t.values, h);
    const D = Math.max(1, Math.floor(n / (quick ? 400 : 700)));
    const minPairs = Math.max(12, Math.floor((MIN_OVERLAP * n) / D));
    const sstep = t.step * D;
    const steps = Math.max(1, Math.ceil((prior.hi - prior.lo) / sstep));
    const scores = new Float64Array(steps + 1).fill(-2);
    let best = -1;
    for (let s = 0; s <= steps; s++) {
      const sc = scoreAt(t, thp, prior.lo + s * sstep, prior.scale, D, g, opts.edgeCrop);
      if (sc.pairs < minPairs)
        continue;
      scores[s] = sc.ncc;
      if (best < 0 || sc.ncc > scores[best])
        best = s;
    }
    const fail = {
      shift: prior.shift,
      scale: prior.scale,
      score: 0,
      frac: 0,
      ambiguity: 1,
      features: 0,
      scaleFitted: false,
      found: false,
    };
    if (best < 0)
      return fail;
    // Ambiguity: best correlation away from the winning peak (beyond one high-pass window)
    const excl = Math.max(2, Math.ceil(h / D));
    let second = -1;
    for (let s = 0; s <= steps; s++) {
      if (Math.abs(s - best) <= excl)
        continue;
      // only local maxima count as competing positions
      const v = scores[s];
      if (v <= -2)
        continue;
      if ((s > 0 && scores[s - 1] > v) || (s < steps && scores[s + 1] > v))
        continue;
      if (v > second)
        second = v;
    }
    let shift = prior.lo + best * sstep;
    const bestNcc = scores[best];
    const ambiguity = bestNcc > 0 ? Math.max(0, second) / bestNcc : 1;
    // Fine shift at full resolution around the coarse peak
    const fineAt = (sc, centre, range) => {
      const m = Math.max(1, Math.ceil(range / t.step));
      let bs = centre;
      let bv = -2;
      let bf = 0;
      let bi = 0;
      const vals = [];
      for (let i = -m; i <= m; i++) {
        const r = scoreAt(t, thp, centre + i * t.step, sc, 1, g, opts.edgeCrop);
        const v = r.pairs >= minPairs * D ? r.ncc : -2;
        vals.push(v);
        if (v > bv) {
          bv = v;
          bs = centre + i * t.step;
          bf = r.frac;
          bi = i + m;
        }
      }
      if (bi > 0 && bi < vals.length - 1 && vals[bi - 1] > -2 && vals[bi + 1] > -2) {
        bs += parabolaOffset(vals[bi - 1], vals[bi], vals[bi + 1]) * t.step;
      }
      return { shift: bs, ncc: bv, frac: bf };
    };
    let scale = prior.scale;
    let r = quick ? { shift, ncc: bestNcc, frac: 0 } : fineAt(scale, shift, sstep * 1.5);
    if (quick)
      r.frac = scoreAt(t, thp, shift, scale, D, g, opts.edgeCrop).frac;
    shift = r.shift;
    const [a, b] = (() => {
      const x0 = mapNm(t, { shift, scale }, Math.floor(n * opts.edgeCrop));
      const x1 = mapNm(t, { shift, scale }, n - 1 - Math.floor(n * opts.edgeCrop));
      return x0 < x1 ? [x0, x1] : [x1, x0];
    })();
    const features = countFeatures(g, a, b, Math.round((h * t.step) / g.gs));
    // Dispersion: needs at least two features spread over a reasonable overlap
    let scaleFitted = false;
    const wantScale = !quick && (opts.fitScale === 'on' || (opts.fitScale === 'auto' && features >= 2 && r.frac >= 0.15));
    if (wantScale && r.ncc > 0.3) {
      const NS = 24;
      const svals = [];
      const sshift = [];
      let bi = -1;
      for (let i = 0; i <= NS; i++) {
        const sc = prior.scale * (1 - MAX_SCALE_DEV + (2 * MAX_SCALE_DEV * i) / NS);
        // Scaling about the tile centre moves the overlap edge: widen the shift search accordingly
        const range = MAX_SCALE_DEV * Math.abs(tileWidth(t)) * 0.6 + 2 * t.step;
        const f = fineAt(sc, shift, range);
        svals.push(f.ncc);
        sshift.push(f.shift);
        if (bi < 0 || f.ncc > svals[bi])
          bi = i;
      }
      const coarseStep = (2 * MAX_SCALE_DEV * prior.scale) / NS;
      let bestSc = prior.scale * (1 - MAX_SCALE_DEV) + bi * coarseStep;
      let bestV = svals[bi];
      let bestSh = sshift[bi];
      // Finer pass around the coarse optimum: sharp lines make the correlation peak narrow in scale
      const NF = 12;
      const fv = [];
      const fsc = [];
      const fsh = [];
      for (let i = 0; i <= NF; i++) {
        const sc = bestSc + ((i - NF / 2) * 2 * coarseStep) / NF;
        const f = fineAt(sc, bestSh, 3 * t.step + Math.abs(sc - bestSc) * Math.abs(tileWidth(t)) * 0.6);
        fv.push(f.ncc);
        fsc.push(sc);
        fsh.push(f.shift);
      }
      let fi = 0;
      for (let i = 1; i <= NF; i++)
        if (fv[i] > fv[fi])
          fi = i;
      if (fv[fi] >= bestV) {
        bestV = fv[fi];
        bestSc = fsc[fi];
        bestSh = fsh[fi];
        if (fi > 0 && fi < NF)
          bestSc += parabolaOffset(fv[fi - 1], fv[fi], fv[fi + 1]) * ((2 * coarseStep) / NF);
      }
      if (bestV > r.ncc + 1e-4 && bestV >= MIN_SCALE_NCC) {
        const f = fineAt(bestSc, bestSh, 2 * t.step);
        scale = bestSc;
        shift = f.shift;
        r = f;
        scaleFitted = true;
      }
    }
    return { shift, scale, score: r.ncc, frac: r.frac, ambiguity, features, scaleFitted, found: true };
  }
  function sameAxis(a, b) {
    const w = Math.abs(tileWidth(a));
    return Math.abs(tileCentre(a) - tileCentre(b)) < 0.02 * w && Math.abs(a.step - b.step) < 0.01 * Math.abs(a.step);
  }
  // Search range for a tile: approximate centre given, same axis as the previous frame (calibration
  // not changed while turning the grating), or its own (re)calibrated axis
  // learned: signed centre-to-centre step of the last reliably placed pair (the real turn of the
  // grating), frames: how many frames back the previous placed frame is
  function priorFor(t, prev, prevP, opts, learned = null, frames = 1) {
    const w = Math.abs(tileWidth(t));
    const cen = tileCentre(t);
    if (t.hint !== null && Number.isFinite(t.hint)) {
      const s = t.hint - cen;
      return { shift: s, lo: s - 0.3 * w, hi: s + 0.3 * w, scale: 1 };
    }
    if (prev && prevP && sameAxis(t, prev)) {
      const pc = tileCentre(prev) + prevP.shift;
      const base0 = pc - cen;
      if (learned !== null) {
        // The grating is turned by about the same amount each time: search around the measured step
        const e = learned * frames;
        const far0 = w * (1 - MIN_OVERLAP);
        const lo = Math.max(-far0, e - Math.max(0.3 * w, 0.5 * Math.abs(e)));
        const hi = Math.min(far0, e + Math.max(0.3 * w, 0.5 * Math.abs(e)));
        if (hi > lo)
          return { shift: base0 + e, lo: base0 + lo, hi: base0 + hi, scale: prevP.scale };
      }
      // Search only overlaps within ±0.25 of the planned one: with few lines a far-away position can
      // match a different pair of lines just as well
      const ovHi = Math.min(0.97, opts.overlap + 0.25);
      const ovLo = Math.max(MIN_OVERLAP, opts.overlap - 0.25);
      const near = w * (1 - ovHi);
      const far = w * (1 - ovLo);
      const exp = pc + (opts.direction === -1 ? -1 : 1) * w * (1 - opts.overlap) - cen;
      const base = pc - cen;
      if (opts.direction === 1)
        return { shift: exp, lo: base + near, hi: base + far, scale: prevP.scale };
      if (opts.direction === -1)
        return { shift: exp, lo: base - far, hi: base - near, scale: prevP.scale };
      return { shift: exp, lo: base - far, hi: base + far, scale: prevP.scale };
    }
    return { shift: 0, lo: -0.15 * w, hi: 0.15 * w, scale: 1 };
  }
  // Motorized grating: the position is known, only its error is searched. `matched`: frames placed on
  // lines. The error is predicted from the nearest of them and from the travel error (nm per nm)
  // seen so far; the search widens with the distance from it
  function motorPrior(tiles, pl, matched, i) {
    const w = Math.abs(tileWidth(tiles[i]));
    const cen = tileCentre(tiles[i]);
    const near = matched.reduce((a, b) => (Math.abs(tileCentre(tiles[b]) - cen) <= Math.abs(tileCentre(tiles[a]) - cen) ? b : a));
    const at = matched.map((j) => tileCentre(tiles[j]));
    const sh = matched.map((j) => pl[j].shift);
    const mean = (v) => v.reduce((a, b) => a + b, 0) / v.length;
    const ma = mean(at);
    const ms = mean(sh);
    let sxy = 0;
    let sxx = MOTOR_RATE_PRIOR;
    at.forEach((x, k) => {
      sxy += (x - ma) * (sh[k] - ms);
      sxx += (x - ma) ** 2;
    });
    const distance = cen - tileCentre(tiles[near]);
    const p = pl[near];
    const shift = p.shift + (sxy / sxx) * distance;
    // Fitted to lamp lines: the scale is known, only the stops of the motor still scatter
    const fitted = matched.some((j) => tiles[j].fixed);
    const tol = fitted ? MOTOR_STOP_TOL : Math.min(0.3 * w, MOTOR_TOL + MOTOR_TRAVEL_ERR * Math.abs(distance));
    return { shift, lo: shift - tol, hi: shift + tol, scale: p.scale };
  }
  function gainFor(t, p, g, crop) {
    const n = t.values.length;
    const c = Math.floor(n * crop);
    const cen = tileCentre(t);
    let srt = 0;
    let stt = 0;
    let m = 0;
    for (let k = c; k <= n - 1 - c; k++) {
      const nm = cen + p.scale * (t.nm0 + k * t.step - cen) + p.shift;
      const gi = (nm - g.g0) / g.gs;
      const i0 = Math.floor(gi);
      if (i0 < 0 || i0 + 1 >= g.raw.length || g.w[i0] <= 0 || g.w[i0 + 1] <= 0)
        continue;
      const f = gi - i0;
      const r = g.raw[i0] * (1 - f) + g.raw[i0 + 1] * f;
      const v = t.values[k];
      srt += r * v;
      stt += v * v;
      m++;
    }
    if (m < 10 || !(stt > 0))
      return null;
    const gain = srt / stt;
    return gain > 0.05 && gain < 20 ? gain : null;
  }
  function statusOf(r) {
    if (!r.found)
      return 'failed';
    if (r.score >= 0.7 && r.features >= 1 && r.ambiguity < 0.8)
      return 'ok';
    if (r.score >= 0.4)
      return 'weak';
    return 'failed';
  }
  function assembleMosaic(tiles, opts) {
    if (tiles.length === 0)
      return null;
    const pl = tiles.map(() => null);
    const unit = (status) => ({
      shift: 0,
      scale: 1,
      gain: 1,
      score: 1,
      overlap: 0,
      features: 0,
      ambiguity: 0,
      scaleFitted: false,
      status,
      included: true,
    });
    const anyFixed = tiles.some((t) => t.fixed);
    if (anyFixed) {
      // Fixed tiles keep their own axis; intensities matched one after another
      let first = true;
      for (let i = 0; i < tiles.length; i++) {
        if (!tiles[i].fixed)
          continue;
        const p = unit('fixed');
        if (!first && opts.matchGain) {
          const g = buildGrid(tiles, pl, opts);
          const gain = g ? gainFor(tiles[i], p, g, opts.edgeCrop) : null;
          if (gain !== null)
            p.gain = gain;
        }
        pl[i] = p;
        first = false;
      }
    }
    else {
      pl[0] = unit('anchor');
    }
    let learned = null;
    const matched = pl.flatMap((p, i) => (p ? [i] : [])); // motorized scan: frames whose position is certain
    for (let i = 0; i < tiles.length; i++) {
      if (pl[i])
        continue;
      const t = tiles[i];
      const g = buildGrid(tiles, pl, opts);
      // Previous frame that is part of the mosaic (skipped frames do not count as a reference)
      let j = i - 1;
      while (j >= 0 && !(pl[j] && pl[j].included))
        j--;
      const prev = j >= 0 ? tiles[j] : null;
      const prevP = j >= 0 ? pl[j] : null;
      const motor = !!(t.motor && tiles[matched[0]].motor);
      const prior = motor ? motorPrior(tiles, pl, matched, i) : priorFor(t, prev, prevP, opts, learned, i - j);
      if (!g) {
        pl[i] = { ...unit('failed'), shift: prior.shift, scale: prior.scale, score: 0, included: false };
        continue;
      }
      // Motorized frames all have the dispersion of the grating equation: fitted frame by frame on a few
      // lines it would only drift
      const r = register(t, g, prior, motor ? { ...opts, fitScale: 'off' } : opts, false);
      const found = statusOf(r);
      const status = motor && found !== 'ok' ? 'motor' : found;
      if (motor && status === 'ok')
        matched.push(i);
      const p = {
        shift: r.shift,
        scale: r.scale,
        gain: 1,
        score: r.score,
        overlap: r.frac,
        features: r.features,
        ambiguity: r.ambiguity,
        scaleFitted: r.scaleFitted,
        status,
        included: status === 'ok' || status === 'motor' || (status === 'weak' && opts.includeUncertain),
      };
      if (p.status === 'failed' || p.status === 'motor') {
        p.shift = prior.shift;
        p.scale = prior.scale;
      }
      if (opts.matchGain) {
        // Gains chain from frame to frame, so a wrong one would scale everything after it: trust the
        // overlap only when the frame is placed reliably, and keep it within ×0.5–2 of the previous frame
        const pg = prevP ? prevP.gain : 1;
        const gain = p.status === 'ok' || (p.status === 'weak' && p.score >= 0.6) ? gainFor(t, p, g, opts.edgeCrop) : null;
        p.gain = gain !== null ? Math.min(2 * pg, Math.max(0.5 * pg, gain)) : pg;
      }
      if (p.status === 'ok' && prev && prevP && sameAxis(t, prev)) {
        learned = (tileCentre(t) + p.shift - (tileCentre(prev) + prevP.shift)) / (i - j);
      }
      pl[i] = p;
    }
    const placements = pl;
    const g = buildGrid(tiles, placements, opts);
    if (!g)
      return null;
    const nms = new Array(g.raw.length);
    const values = new Array(g.raw.length);
    let gap = 0;
    for (let j = 0; j < g.raw.length; j++) {
      nms[j] = g.g0 + j * g.gs;
      values[j] = g.w[j] > 0 ? g.raw[j] : NaN; // here: a gap stays a gap (WebSpectrometer writes 0)
      if (g.w[j] <= 0)
        gap += g.gs;
    }
    // A single empty sample where two frames just touch is rounding, not a gap
    return { placements, nms, values, gapNm: gap > 1.5 * g.gs ? gap : 0 };
  }
  const RAD = Math.PI / 180;
  // Grating angle θ (radians) for a wavelength at the frame centre; NaN beyond the grating's reach
  function thetaOf(g, centre) {
    return Math.asin(centre / (2 * (1e6 / g.lines) * Math.cos((g.deviation * RAD) / 2)));
  }
  // Wavelength at sensor offset x (mm, positive towards longer wavelengths)
  function nmAt(g, theta, x) {
    const h = (g.deviation * RAD) / 2;
    return (1e6 / g.lines) * (Math.sin(theta + h) + Math.sin(theta - h + Math.atan(x / g.focal)));
  }
  // Columns (as displayed: wavelength rising from left to right) → frame with an equidistant axis
  function scanTile(g, cols, centre) {
    const n = cols.length;
    const th = thetaOf(g, centre);
    const nms = new Float64Array(n);
    for (let i = 0; i < n; i++)
      nms[i] = nmAt(g, th, ((i + 0.5) / n - 0.5) * g.sensorWidth);
    const step = (nms[n - 1] - nms[0]) / (n - 1);
    const values = new Float64Array(n);
    let k = 0;
    for (let i = 0; i < n; i++) {
      const nm = nms[0] + i * step;
      while (k < n - 2 && nms[k + 1] < nm)
        k++;
      const f = Math.min(1, Math.max(0, (nm - nms[k]) / (nms[k + 1] - nms[k])));
      values[i] = cols[k] * (1 - f) + cols[k + 1] * f;
    }
    return { id: 0, name: '', nm0: nms[0], step, values, fixed: false, hint: Math.round(centre * 10) / 10, motor: true };
  }

  return { assemble: assembleMosaic, scanTile, DEFAULT_OPTIONS: DEFAULT_MOSAIC_OPTIONS };
})();
if (typeof module !== 'undefined') module.exports = Mosaic;
