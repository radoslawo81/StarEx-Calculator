// "Porównanie widm" tab: loads several spectra, draws them together and shows the calculations
// from spectra-core.js. Spectra stay in this browser (IndexedDB), nothing is sent anywhere.
(() => {
  const $ = (id) => document.getElementById(id);
  // Colour-blind-safe order, checked against the chart background. A spectrum keeps its colour
  const COLORS = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263'];
  const RESULT_COLOR = '#e2e8f0';
  const SETTINGS_KEY = 'starex-calculator.widma';

  const DEFAULTS = {
    dark: 0, darkConst: 0, norm: 'none', normAt: 550, smooth: 0,
    op: '', a: 0, b: 0, weak: 2,
    from: null, to: null, scale: 'lin', gain: 100, marks: true, ref: 0, prom: 5, tol: 1.5,
  };
  const cfg = { ...DEFAULTS };
  // { id, name, color, visible, shift, raw, light, unit, x, y }; raw: camera counts, the dark is
  // subtracted; light: an amount of light, so its area and shape mean something
  let items = [];
  let view = null; // everything computed from items + cfg, see compute()
  let opened = false;

  const byId = (id) => items.find((s) => s.id === id);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

  // --- Numbers on screen ---

  function fmt(v, digits = 4) {
    if (!Number.isFinite(v)) return '—';
    const a = Math.abs(v);
    if (a !== 0 && (a >= 1e6 || a < 1e-3)) return v.toExponential(2);
    return String(Number(v.toPrecision(Math.max(digits, a >= 1 ? Math.floor(Math.log10(a)) + 1 : 1))));
  }
  const fmtNm = (v) => (Number.isFinite(v) ? v.toFixed(2) : '—');

  function message(text) {
    $('spMsg').textContent = text || '';
    $('spMsg').classList.toggle('hidden', !text);
  }

  // --- Storage ---

  const request = (r) => new Promise((ok, bad) => { r.onsuccess = () => ok(r.result); r.onerror = () => bad(r.error); });
  let dbPromise = null;
  function db() {
    dbPromise ??= new Promise((ok, bad) => {
      const r = indexedDB.open('starex-widma', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('widma', { keyPath: 'id' });
      r.onsuccess = () => ok(r.result);
      r.onerror = () => bad(r.error);
    });
    return dbPromise;
  }
  async function store(action) {
    try {
      const tx = (await db()).transaction('widma', 'readwrite');
      action(tx.objectStore('widma'));
      await new Promise((ok, bad) => { tx.oncomplete = ok; tx.onerror = tx.onabort = () => bad(tx.error); });
    } catch {
      message('Przeglądarka nie zapisała widm w swojej pamięci. Po odświeżeniu strony trzeba będzie wczytać je ponownie.');
    }
  }
  const saveItem = (s) => store((os) => os.put(s));
  function saveCfg() {
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(cfg)); } catch { /* storage unavailable */ }
  }
  async function restore() {
    try {
      const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
      for (const k of Object.keys(DEFAULTS)) {
        if (k in saved && (DEFAULTS[k] === null || typeof saved[k] === typeof DEFAULTS[k])) cfg[k] = saved[k];
      }
      if (saved.log === true && !saved.scale) cfg.scale = 'log'; // saved before there were three scales
    } catch { /* damaged settings: start with the defaults */ }
    try {
      items = await request((await db()).transaction('widma').objectStore('widma').getAll());
    } catch {
      items = [];
    }
  }

  // --- Adding spectra ---

  function add(list) {
    let left = 0;
    for (const s of list) {
      const color = COLORS.find((c) => !items.some((i) => i.color === c));
      if (!color) { left++; continue; }
      const item = {
        id: items.reduce((m, i) => Math.max(m, i.id), 0) + 1,
        name: s.name, color, visible: s.visible !== false, shift: 0, raw: s.raw !== false, light: s.light !== false, unit: s.unit || '', x: s.x, y: s.y,
      };
      items.push(item);
      saveItem(item);
    }
    cfg.from = cfg.to = null;
    return left ? `Na liście mieści się ${COLORS.length} widm, pominięte: ${left}. Usuń niepotrzebne i wczytaj ponownie.` : '';
  }

  async function addFiles(files) {
    const bad = [];
    const good = [];
    for (const f of files) {
      let found = [];
      try { found = Spectra.parseText(await f.text(), f.name); } catch { /* reported below */ }
      if (found.length) good.push(...found);
      else bad.push(f.name);
    }
    const notes = [add(good)];
    if (bad.length) notes.push(`Nie znaleziono widma w: ${bad.join(', ')}. Plik powinien mieć w wierszach długość fali w nm i wartość.`);
    message(notes.filter(Boolean).join(' '));
    refresh();
  }

  // --- Spectra left in this browser by WebSpectrometer (served from the same address) ---

  // Saved mosaic (text of its localStorage entry) → spectrum
  function fromMosaic(text) {
    const m = JSON.parse(text);
    const tiles = (m.tiles || [])
      .filter((t) => Array.isArray(t.values) && t.values.length > 10 && t.step > 0)
      .map((t) => ({ ...t, values: Float64Array.from(t.values) }));
    // A copy saved without its options: frames of a motorized scan share one exposure, so matching
    // their brightness one to another would only add up errors
    const missing = tiles.every((t) => t.motor) ? { matchGain: false, edgeCrop: 0.05 } : {};
    return joinTiles(tiles, { ...missing, ...m.options });
  }
  function joinTiles(tiles, options) {
    const r = Mosaic.assemble(tiles, { ...Mosaic.DEFAULT_OPTIONS, ...options });
    if (!r) return null;
    const left = r.placements.filter((p) => !p.included).length;
    return { x: Float64Array.from(r.nms), y: Float64Array.from(r.values), note: left ? `pominięte ujęcia o niepewnym położeniu: ${left} z ${tiles.length}` : '' };
  }
  // Frames saved with the turntable's own reading → spectrum. The axis comes from the grating
  // equation, with the focal length WebSpectrometer uses for its scans
  function fromFrames(frames) {
    let scan = {};
    try { scan = JSON.parse(localStorage.getItem('webspectrometer.scan') || '{}'); } catch { /* defaults */ }
    const geometry = { lines: 2400, deviation: 34, focal: scan.focal > 0 ? scan.focal : 125, sensorWidth: 3096 * 0.0024 };
    const good = frames.filter((f) => f && f.a && f.a.length > 10 && f.nm > 0);
    // Camera frames are saved as read out, so the wavelength may fall along the sensor. In the right
    // direction neighbouring frames agree where they overlap
    const [along, against] = [false, true].map((reverse) => good
      .map((f) => ({ ...Mosaic.scanTile(geometry, reverse ? Array.from(f.a).reverse() : f.a, f.nm), fixed: true }))
      .sort((p, q) => p.nm0 - q.nm0));
    return joinTiles(seamError(against) < seamError(along) ? against : along, { matchGain: false, edgeCrop: 0.05 });
  }
  // Mean difference of neighbouring frames where they overlap
  function seamError(tiles) {
    const curves = tiles.map((t) => ({ x: Float64Array.from(t.values, (_, i) => t.nm0 + i * t.step), y: t.values }));
    let sum = 0;
    let n = 0;
    for (let i = 1; i < curves.length; i++) {
      const [a, b] = [curves[i - 1], curves[i]];
      const [lo, hi] = [b.x[0], a.x.at(-1)];
      for (let k = 1; k < 40 && hi > lo; k++) {
        const nm = lo + ((hi - lo) * k) / 40;
        sum += Math.abs(Spectra.valueAt(a, nm) - Spectra.valueAt(b, nm));
        n++;
      }
    }
    return n ? sum / n : 0;
  }

  // [{ name, info, read: async () => spectrum }]
  async function memorySources() {
    const out = [];
    for (const key of Object.keys(localStorage).filter((k) => /^webspectrometer\.mosaic($|\.)/.test(k)).sort()) {
      const text = localStorage.getItem(key);
      let n = 0;
      try { n = (JSON.parse(text).tiles || []).length; } catch { /* skipped below */ }
      if (n) {
        const suffix = key.split('.')[2];
        out.push({ name: suffix ? `Mozaika ${suffix}` : 'Mozaika', info: `ujęcia: ${n}`, read: async () => fromMosaic(text) });
      }
    }
    const last = localStorage.getItem('webspectrometer.lastSpectrum');
    if (last) out.push({ name: 'Ostatnie widmo z podglądu', info: '', read: async () => Spectra.parseText(last)[0] });
    // Copies of measurements put aside in this browser. Opening a missing database would create it
    const known = indexedDB.databases ? await indexedDB.databases() : [];
    if (known.some((d) => d.name === 'kopie-widm')) {
      const copies = await request(indexedDB.open('kopie-widm'));
      try {
        for (const name of copies.objectStoreNames) {
          const os = copies.transaction(name).objectStore(name);
          const [keys, values] = await Promise.all([request(os.getAllKeys()), request(os.getAll())]);
          keys.forEach((k, i) => {
            const v = values[i];
            const isFrames = Array.isArray(v) && v.some((f) => f && f.a);
            if (!isFrames && typeof v !== 'string') return;
            out.push({ name: String(k), info: 'kopia pomiaru', read: async () => (isFrames ? fromFrames(v) : fromMosaic(v)) });
          });
        }
      } finally {
        copies.close();
      }
    }
    return out;
  }

  async function showMemory() {
    const box = $('spMemoryList');
    const open = box.classList.contains('hidden');
    box.classList.toggle('hidden', !open);
    $('spMemory').setAttribute('aria-expanded', String(open));
    if (!open) return;
    let list = [];
    try { list = await memorySources(); } catch { /* treated as empty */ }
    box.innerHTML = list.length
      ? '<p class="text-[11px] text-slate-400 px-1">Widma zapisane w tej przeglądarce:</p>'
      : '<p class="text-[11px] text-slate-300 px-1">W tej przeglądarce nie ma danych z WebSpectrometera. Otwórz tę stronę na komputerze, na którym był robiony pomiar, albo zapisz tam widmo do CSV.</p>';
    for (const src of list) {
      const b = document.createElement('button');
      b.className = 'w-full text-left text-xs px-2 py-1.5 rounded-lg hover:bg-slate-800 transition flex justify-between gap-2';
      b.innerHTML = `<span class="truncate">${esc(src.name)}</span><span class="text-slate-500 shrink-0">${esc(src.info)}</span>`;
      b.addEventListener('click', async () => {
        let s = null;
        try { s = await src.read(); } catch { /* reported below */ }
        if (s && s.x.length > 1) message([add([{ ...s, name: src.name }]), s.note && `${src.name}: ${s.note}.`].filter(Boolean).join(' '));
        else message(`Nie udało się odczytać: ${src.name}.`);
        refresh();
      });
      box.append(b);
    }
  }

  // --- Calculation ---

  function compute() {
    for (const k of ['dark', 'a', 'b', 'ref']) if (!byId(cfg[k])) cfg[k] = 0;
    const dark = byId(cfg.dark);
    const darkCurve = dark && Spectra.shifted(dark, dark.shift);
    const curves = new Map(); // id → without normalization
    for (const s of items) {
      let c = Spectra.shifted(s, s.shift);
      if (s.raw && s !== dark) {
        if (darkCurve) c = Spectra.minusDark(c, darkCurve);
        else if (cfg.darkConst) c = Spectra.minusDark(c, cfg.darkConst);
      }
      curves.set(s.id, Spectra.smooth(c, cfg.smooth));
    }
    // The dark itself is not drawn while it is being subtracted
    const shown = items.filter((s) => s.visible && s !== dark);
    const lo0 = Math.min(...shown.map((s) => curves.get(s.id).x[0]));
    const hi0 = Math.max(...shown.map((s) => curves.get(s.id).x.at(-1)));
    const commonLo = Math.max(...shown.map((s) => curves.get(s.id).x[0]));
    const commonHi = Math.min(...shown.map((s) => curves.get(s.id).x.at(-1)));
    const drawn = new Map();
    const notNormed = [];
    for (const s of shown) {
      const c = curves.get(s.id);
      let d = 1;
      if (cfg.norm === 'max') d = Spectra.maxOf(c)?.y;
      else if (cfg.norm === 'area') d = commonHi > commonLo ? Spectra.area(c, commonLo, commonHi) / (commonHi - commonLo) : NaN;
      else if (cfg.norm === 'at') d = Spectra.valueAt(c, cfg.normAt);
      if (!(d > 0)) { notNormed.push(s.name); d = NaN; }
      drawn.set(s.id, d === 1 ? c : Spectra.scaled(c, 1 / d));
    }

    let result = null;
    const a = byId(cfg.a);
    const b = byId(cfg.b);
    if (cfg.op && a && b && a !== b) {
      const op = Spectra.OPS[cfg.op];
      const pick = (s) => (op.ratio || cfg.op === 'mul' ? curves : drawn).get(s.id) || curves.get(s.id);
      const c = Spectra.combine(cfg.op, pick(a), pick(b), cfg.weak / 100);
      const sign = { T: '/', A: '/', diff: '−', sum: '+', mul: '×' }[cfg.op];
      const name = `${a.name} ${sign} ${b.name}`;
      result = { op: cfg.op, unit: op.unit, name: { T: `T: ${name}`, A: `Abs.: ${name}` }[cfg.op] || name, curve: c };
    }

    let lo = cfg.from ?? lo0;
    let hi = cfg.to ?? hi0;
    if (!(hi > lo)) [lo, hi] = Number.isFinite(lo0) && hi0 > lo0 ? [lo0, hi0] : [400, 700];
    const ref = shown.find((s) => s.id === cfg.ref) || shown[0];
    const peaks = new Map(shown.map((s) => [s.id, Spectra.peaks(drawn.get(s.id), lo, hi, cfg.prom / 100)]));
    // For the scale showing weak and strong lines together. Ratios have a real zero of their own
    const levels = new Map();
    if (cfg.scale === 'weak') {
      for (const s of shown) {
        const l = Spectra.background(drawn.get(s.id));
        levels.set(s.id, s.light ? l : { ...l, base: 0 });
      }
    }
    const marked = !ref || !cfg.marks ? [] : levels.size ? Spectra.weakPeaks(drawn.get(ref.id), lo, hi, levels.get(ref.id)) : peaks.get(ref.id);
    view = { levels, marked, dark, shown, curves, drawn, notNormed, result, lo, hi, full: [lo0, hi0], ref, peaks };
  }

  // --- Chart ---

  const PAD = { l: 62, r: 14, t: 22, b: 30 };

  function ticks(lo, hi, about) {
    const rough = (hi - lo) / about;
    const p = 10 ** Math.floor(Math.log10(rough));
    const step = [1, 2, 5, 10].map((k) => k * p).find((s) => s >= rough);
    const out = [];
    for (let k = Math.ceil(lo / step - 1e-9); k * step <= hi + step * 1e-9; k++) out.push(k * step);
    return { list: out, digits: Math.max(0, -Math.floor(Math.log10(step) + 1e-9)) };
  }

  // series: [{ curve, color, base }], opt: { lo, hi, log, soft, unit, labels: [{ x, text }], zero }
  // soft (noise, gain): arcsinh scale of the height above each curve's own base. Around the base it is
  // even, higher up logarithmic; gain 100 bends it just above the noise, 0 leaves it almost linear
  function drawChart(canvas, series, opt) {
    const { width: W, height: H } = canvas.getBoundingClientRect();
    if (!(W > 0 && H > 0)) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    const ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);
    // Also behind a saved picture
    ctx.fillStyle = '#070d1c';
    ctx.fillRect(0, 0, W, H);
    const pw = W - PAD.l - PAD.r;
    const ph = H - PAD.t - PAD.b;
    const { lo, hi } = opt;

    let min = Infinity;
    let max = -Infinity;
    let minPos = Infinity;
    for (const { curve: c, base = 0 } of series) {
      for (let i = Spectra.lowerBound(c.x, lo); i < c.x.length && c.x[i] <= hi; i++) {
        const v = opt.soft ? c.y[i] - base : c.y[i];
        if (!Number.isFinite(v)) continue;
        if (v < min) min = v;
        if (v > max) max = v;
        if (v > 0 && v < minPos) minPos = v;
      }
    }
    const log = opt.log && max > 0;
    const soft = !!opt.soft && max > 0;
    let bend = 1;
    const empty = !(max >= min);
    if (empty) { min = 0; max = 1; }
    if (soft) {
      const least = Math.min(3 * opt.soft.noise, max);
      bend = least * (max / least) ** (1 - opt.soft.gain / 100);
      // Room for the noise under the base, but not for a deep dip
      min = Math.max(min, -10 * least);
      if (min > 0) min = 0;
      max = Math.sinh(Math.asinh(max / bend) * 1.04) * bend;
    } else if (log) {
      min = Math.max(minPos, max / 1e5);
      if (!(max > min)) min = max / 10;
    } else {
      if (opt.zero && min > 0) min = 0;
      if (max === min) max = min + (Math.abs(min) || 1);
      const room = (max - min) * 0.05;
      max += room;
      if (min < 0) min -= room;
    }
    const X = (nm) => PAD.l + ((nm - lo) / (hi - lo)) * pw;
    const u = (v) => Math.asinh(v / bend);
    const Y = soft
      ? (v, base = 0) => PAD.t + ph * (1 - (Math.max(u(v - base), u(min)) - u(min)) / (u(max) - u(min)))
      : log ? (v) => PAD.t + ph * (1 - Math.log(Math.max(v, min) / min) / Math.log(max / min))
      : (v) => PAD.t + ph * (1 - (v - min) / (max - min));

    ctx.font = '11px "JetBrains Mono", monospace';
    ctx.lineWidth = 1;
    const grid = (x0, y0, x1, y1, strong) => {
      ctx.strokeStyle = strong ? 'rgba(148, 163, 184, 0.4)' : 'rgba(148, 163, 184, 0.12)';
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
    };
    ctx.fillStyle = '#94a3b8';
    ctx.textAlign = 'right';
    let yt = [];
    if (soft) {
      // From the strongest down to the noise, as long as the labels do not touch
      yt.push([0, '0']);
      let last = -Infinity;
      for (let e = Math.floor(Math.log10(max)); 10 ** e >= bend / 3; e--) {
        for (const k of bend > max / 30 ? [5, 2, 1] : [1]) {
          const v = k * 10 ** e;
          if (v > max || Y(v) - last < 16 || Y(0) - Y(v) < 16) continue;
          yt.push([v, `+${fmt(v)}`]);
          last = Y(v);
        }
      }
    } else if (log) {
      for (let e = Math.floor(Math.log10(min)); e <= Math.log10(max); e++) {
        for (const k of max / min < 50 ? [1, 2, 5] : [1]) if (k * 10 ** e >= min && k * 10 ** e <= max) yt.push([k * 10 ** e, fmt(k * 10 ** e)]);
      }
    } else {
      const t = ticks(min, max, Math.max(3, ph / 55));
      yt = t.list.map((v) => [v, Math.abs(max) >= 1e6 ? v.toExponential(1) : v.toFixed(t.digits)]);
    }
    if (!empty) for (const [v, s] of yt) {
      grid(PAD.l, Y(v), W - PAD.r, Y(v), v === 0);
      ctx.fillText(s, PAD.l - 6, Y(v) + 4);
    }
    ctx.textAlign = 'center';
    const xt = ticks(lo, hi, Math.max(3, pw / 90));
    for (const v of xt.list) {
      grid(X(v), PAD.t, X(v), PAD.t + ph);
      // The unit stands at the right end
      if (X(v) < W - 38) ctx.fillText(v.toFixed(xt.digits), X(v), H - 11);
    }
    ctx.textAlign = 'right';
    ctx.fillText('nm', W - 3, H - 11);
    if (opt.unit) {
      ctx.textAlign = 'left';
      ctx.fillText(opt.unit, 6, 13);
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(PAD.l, PAD.t - 2, pw, ph + 4);
    ctx.clip();
    ctx.lineWidth = 1.6;
    ctx.lineJoin = 'round';
    for (const { curve, color, base } of series) {
      ctx.strokeStyle = color;
      ctx.beginPath();
      trace(ctx, curve, lo, hi, X, (y) => Y(y, base), pw * dpr);
      ctx.stroke();
    }
    ctx.restore();

    // Labels of the strongest lines first; one that would overlap another is left out
    ctx.textAlign = 'center';
    ctx.fillStyle = '#cbd5e1';
    const taken = [];
    for (const l of opt.labels || []) {
      const half = ctx.measureText(l.text).width / 2 + 4;
      const px = Math.min(W - PAD.r - half, Math.max(PAD.l + half, X(l.x)));
      if (taken.some(([p, h]) => Math.abs(p - px) < h + half)) continue;
      taken.push([px, half]);
      ctx.fillText(l.text, px, 13);
      grid(X(l.x), 17, X(l.x), PAD.t + 3, true);
    }
    canvas.chart = { lo, hi, pw, W, H, X, Y };
  }

  // Path of a curve. With more samples than pixels each pixel column gets its lowest and highest
  // value, so a narrow line never disappears between pixels
  function trace(ctx, c, lo, hi, X, Y, columns) {
    const { x, y } = c;
    const a = Math.max(0, Spectra.lowerBound(x, lo) - 1);
    const b = Math.min(x.length - 1, Spectra.lowerBound(x, hi));
    const gap = 5 * Spectra.medianStep(x);
    const dense = b - a > 2 * columns;
    let pen = false;
    let i = a;
    while (i <= b) {
      if (!Number.isFinite(y[i])) { pen = false; i++; continue; }
      if (i > a && x[i] - x[i - 1] > gap) pen = false;
      const go = (nm, v) => { if (pen) ctx.lineTo(X(nm), Y(v)); else ctx.moveTo(X(nm), Y(v)); pen = true; };
      if (!dense) { go(x[i], y[i]); i++; continue; }
      const end = x[i] + (hi - lo) / columns;
      let p = i;
      let q = i;
      let j = i;
      for (; j <= b && x[j] < end && Number.isFinite(y[j]); j++) {
        if (y[j] < y[p]) p = j;
        if (y[j] > y[q]) q = j;
      }
      for (const k of p < q ? [p, q] : [q, p]) go(x[k], y[k]);
      i = Math.max(j, i + 1);
    }
  }

  // --- Drawing the page ---

  function refresh() {
    compute();
    saveCfg();
    renderList();
    renderControls();
    drawCharts();
    renderStats();
    renderPeaks();
  }

  function drawCharts() {
    const v = view;
    const strongest = [...v.marked].sort((p, q) => q.height - p.height).slice(0, 60);
    const soft = v.levels.size ? { noise: Math.min(...[...v.levels.values()].map((l) => l.noise)), gain: cfg.gain } : null;
    drawChart($('spCanvas'), v.shown.map((s) => ({ curve: v.drawn.get(s.id), color: s.color, base: v.levels.get(s.id)?.base })), {
      lo: v.lo, hi: v.hi, log: cfg.scale === 'log', soft, unit: soft && 'nad tłem', zero: true,
      labels: strongest.map((p) => ({ x: p.x, text: p.x.toFixed(p.fwhm < 2 ? 2 : 1) })),
    });
    const r = v.result;
    $('spResultCard').classList.toggle('hidden', !r);
    if (!r) return;
    $('spResultName').textContent = r.name;
    drawChart($('spResultCanvas'), r.curve ? [{ curve: r.curve, color: RESULT_COLOR }] : [], {
      lo: v.lo, hi: v.hi, unit: r.unit, zero: r.op === 'T',
    });
    $('spResultStats').innerHTML = resultStats(r).map(([k, s]) => `<span>${k}: <strong class="font-mono-tech text-white">${esc(s)}</strong></span>`).join('');
  }

  function resultStats(r) {
    if (!r.curve) return [['Uwaga', 'widma A i B nie mają wspólnego zakresu długości fali']];
    const { lo, hi } = view;
    const digits = r.op === 'A' ? 3 : 4;
    const unit = r.unit ? ` ${r.unit}` : '';
    let sum = 0;
    let n = 0;
    let min = null;
    let max = null;
    const { x, y } = r.curve;
    for (let i = Spectra.lowerBound(x, lo); i < x.length && x[i] <= hi; i++) {
      if (!Number.isFinite(y[i])) continue;
      sum += y[i];
      n++;
      if (!min || y[i] < min.y) min = { x: x[i], y: y[i] };
      if (!max || y[i] > max.y) max = { x: x[i], y: y[i] };
    }
    if (!n) return [['Uwaga', 'w tym zakresie nie ma czego policzyć (B jest za słabe albo poza pomiarem)']];
    const out = [
      ['Średnia', fmt(sum / n, digits) + unit],
      ['Najmniej', `${fmt(min.y, digits)}${unit} przy ${fmtNm(min.x)} nm`],
      ['Najwięcej', `${fmt(max.y, digits)}${unit} przy ${fmtNm(max.x)} nm`],
    ];
    if (r.op === 'T' || r.op === 'A') {
      const e = Spectra.halfEdges(r.curve, lo, hi);
      if (e && e.edges.length) {
        const list = e.edges.length > 6 ? 'za dużo przejść (szum), zwiększ wygładzanie' : e.edges.map((p) => `${p.x.toFixed(1)} nm ${p.rising ? '↑' : '↓'}`).join(', ');
        out.push([`Krawędzie w połowie wysokości (${fmt(e.mid, 3)}${unit})`, list]);
      }
    }
    return out;
  }

  function renderList() {
    $('spCount').textContent = items.length ? `(${items.length} z ${COLORS.length})` : '';
    $('spClear').classList.toggle('hidden', !items.length);
    $('spList').innerHTML = items.map((s) => `
      <li data-id="${s.id}" class="rounded-xl border border-slate-800 bg-slate-950/60 px-2.5 py-2 space-y-1.5">
        <div class="flex items-center gap-2">
          <input type="checkbox" data-f="visible" ${s.visible ? 'checked' : ''} class="accent-sky-500 shrink-0" aria-label="Pokaż na wykresie" />
          <span class="w-3 h-3 rounded-full shrink-0" style="background:${s.color}"></span>
          <input data-f="name" value="${esc(s.name)}" class="fld flex-1" aria-label="Nazwa widma" />
          <button data-f="remove" class="text-slate-400 hover:text-white px-1 shrink-0" title="Usuń z listy" aria-label="Usuń z listy">✕</button>
        </div>
        <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-400 pl-5">
          <span class="font-mono-tech">${s.x[0].toFixed(1)}–${s.x.at(-1).toFixed(1)} nm</span>
          <label class="flex items-center gap-1">przesuń o <input type="number" step="0.01" data-f="shift" value="${s.shift}" class="fld w-20 font-mono-tech" /> nm</label>
          ${s.id === cfg.dark ? '<span class="text-amber-300">odejmowane jako tło</span>'
            : `<label class="flex items-center gap-1" title="Wyłącz dla widm, które nie są zliczeniami z kamery, np. przepuszczalności"><input type="checkbox" data-f="raw" ${s.raw ? 'checked' : ''} class="accent-sky-500" /> odejmuj tło</label>`}
        </div>
      </li>`).join('');
  }

  function options(select, value, empty) {
    select.innerHTML = (empty ? `<option value="0">${empty}</option>` : '')
      + items.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join('');
    select.value = String(value);
  }

  function renderControls() {
    const v = view;
    options($('spDark'), cfg.dark, 'Brak (albo stała obok)');
    options($('spA'), cfg.a, 'Wybierz widmo');
    options($('spB'), cfg.b, 'Wybierz widmo');
    options($('spRef'), v.ref ? v.ref.id : 0, items.length ? '' : 'Brak widm');
    for (const o of $('spRef').options) o.hidden = !v.shown.some((s) => String(s.id) === o.value);
    const put = (id, val) => { if (document.activeElement !== $(id)) $(id).value = val; };
    put('spDarkConst', cfg.darkConst);
    put('spNorm', cfg.norm);
    put('spNormAt', cfg.normAt);
    put('spSmooth', cfg.smooth);
    put('spOp', cfg.op);
    put('spWeak', cfg.weak);
    put('spProm', cfg.prom);
    put('spTol', cfg.tol);
    put('spFrom', Number(v.lo.toFixed(2)));
    put('spTo', Number(v.hi.toFixed(2)));
    put('spScale', cfg.scale);
    $('spGain').value = cfg.gain;
    $('spGainWrap').classList.toggle('hidden', cfg.scale !== 'weak');
    $('spScaleNote').classList.toggle('hidden', cfg.scale !== 'weak');
    $('spMarks').checked = cfg.marks;
    $('spDarkConst').disabled = !!v.dark;
    $('spDarkConst').style.opacity = v.dark ? 0.4 : 1;
    $('spNormAt').disabled = cfg.norm !== 'at';
    $('spNormAt').style.opacity = cfg.norm !== 'at' ? 0.4 : 1;

    const ratio = cfg.op === 'T' || cfg.op === 'A';
    $('spALabel').textContent = ratio ? 'A: próbka' : 'A';
    $('spBLabel').textContent = ratio ? 'B: odniesienie (bez próbki)' : 'B';
    $('spWeakWrap').classList.toggle('hidden', !ratio);
    $('spKeep').classList.toggle('hidden', !v.result?.curve);

    const proc = [];
    if (cfg.norm === 'area') proc.push('Pole liczone jest we wspólnym zakresie widocznych widm, średnia wartość wynosi wtedy 1.');
    if (v.notNormed.length) proc.push(`Nie da się znormalizować (brak dodatniej wartości w tym miejscu): ${v.notNormed.join(', ')}.`);
    if (v.dark) {
      const d = v.curves.get(v.dark.id).x;
      const short = v.shown.filter((s) => s.raw && (v.curves.get(s.id).x[0] < d[0] - 0.5 || v.curves.get(s.id).x.at(-1) > d.at(-1) + 0.5));
      if (short.length) proc.push(`Tło jest węższe niż: ${short.map((s) => s.name).join(', ')}. Poza jego zakresem widmo jest puste.`);
    }
    if (!v.dark && !cfg.darkConst && v.shown.some((s) => s.raw)) proc.push('Tło nie jest odejmowane, więc wchodzi do pola, środka ciężkości i udziałów pasm.');
    $('spProcNote').textContent = proc.join(' ');

    let note = '';
    let warn = false;
    if (cfg.op && !v.result) note = 'Wybierz dwa różne widma A i B.';
    else if (ratio) {
      note = 'Liczone z widm po odjęciu tła i wygładzeniu, bez normalizacji. Oba pomiary muszą mieć ten sam czas naświetlania i wzmocnienie.';
      const counts = byId(cfg.a)?.raw || byId(cfg.b)?.raw;
      if (counts && !v.dark && !cfg.darkConst) {
        warn = true;
        note = 'Nie odejmujesz tła, więc wynik jest zafałszowany: kamera daje zliczenia także bez światła. Wybierz widmo tła albo wpisz stałą wartość. ' + note;
      }
    } else if (cfg.op === 'mul') note = 'Liczone bez normalizacji.';
    else if (cfg.op) note = 'Liczone z widm tak, jak są na wykresie, z wybraną normalizacją.';
    $('spOpNote').textContent = note;
    $('spOpNote').className = `text-[11px] ${warn ? 'text-amber-300' : 'text-slate-400'}`;

    $('spLegend').innerHTML = v.shown.length
      ? v.shown.map((s) => `<span class="flex items-center gap-1.5"><span class="w-4 h-0.5 rounded" style="background:${s.color}"></span>${esc(s.name)}</span>`).join('')
      : `<span class="text-slate-400">${items.length ? 'Zaznacz na liście widma do pokazania.' : 'Wczytaj co najmniej jedno widmo, żeby zobaczyć wykres.'}</span>`;
  }

  const TH = 'py-1.5 px-1.5 text-right font-medium';
  const TD = 'py-1.5 px-1.5 text-right';
  const HEAD = 'border-b border-slate-800 text-slate-400 text-[10px] sticky top-0 bg-slate-900';
  const nameCell = (s) => `<td class="py-1.5 pr-2 font-sans whitespace-nowrap"><span class="inline-block w-2 h-2 rounded-full mr-1.5" style="background:${s.color}"></span>${esc(s.name)}</td>`;

  function renderStats() {
    const { shown, drawn, peaks, ref, lo, hi } = view;
    if (!shown.length) { $('spStats').innerHTML = ''; return; }
    const bands = Spectra.BANDS;
    const rows = shown.map((s) => {
      const c = drawn.get(s.id);
      const m = Spectra.maxOf(c, lo, hi);
      const main = [...peaks.get(s.id)].sort((p, q) => q.height - p.height)[0];
      const shares = s.light ? Spectra.bandShares(c, lo, hi) : bands.map(() => NaN);
      const shape = s === ref || !s.light || !ref.light ? NaN : Spectra.shapeDifference(drawn.get(ref.id), c, lo, hi);
      return `<tr>${nameCell(s)}
        <td class="${TD}">${m ? fmt(m.y) + (cfg.norm === 'none' && s.unit ? ` ${s.unit}` : '') : '—'}</td>
        <td class="${TD}">${main ? fmtNm(main.x) : '—'}</td>
        <td class="${TD}">${main ? fmt(main.fwhm, 3) : '—'}</td>
        <td class="${TD}">${fmtNm(Spectra.centroid(c, lo, hi))}</td>
        <td class="${TD}">${fmt(Spectra.area(c, lo, hi))}</td>
        ${shares.map((v) => `<td class="${TD}">${Number.isFinite(v) ? v.toFixed(1) : '—'}</td>`).join('')}
        <td class="${TD}">${s === ref ? 'odniesienie' : Number.isFinite(shape) ? `${shape.toFixed(1)}%` : '—'}</td></tr>`;
    });
    $('spStats').innerHTML = `<thead><tr class="${HEAD}"><th class="py-1.5 pr-2 font-medium">Widmo</th>
      <th class="${TH}">Maksimum</th><th class="${TH}">Główny pik [nm]</th><th class="${TH}">FWHM [nm]</th>
      <th class="${TH}">Środek ciężkości [nm]</th><th class="${TH}">Pole</th>
      ${bands.map((b) => `<th class="${TH}">${b.name} [%]</th>`).join('')}
      <th class="${TH}">Różnica kształtu</th></tr></thead>
      <tbody class="divide-y divide-slate-800/60 font-mono-tech">${rows.join('')}</tbody>`;
  }

  function renderPeaks() {
    const { shown, peaks, ref } = view;
    const table = $('spPeaks');
    if (!ref) { table.innerHTML = ''; return; }
    const list = peaks.get(ref.id);
    if (!list.length) {
      table.innerHTML = '<tbody><tr><td class="py-2 text-slate-400">Brak pików powyżej progu w widocznym zakresie.</td></tr></tbody>';
      return;
    }
    const MAX = 60;
    const kept = [...list].sort((p, q) => q.height - p.height).slice(0, MAX).sort((p, q) => p.x - q.x);
    const others = shown.filter((s) => s !== ref);
    const top = Math.max(...kept.map((p) => p.height));
    const rows = kept.map((p) => {
      const cells = others.map((s) => {
        let near = null;
        for (const q of peaks.get(s.id)) if (Math.abs(q.x - p.x) <= cfg.tol && (!near || Math.abs(q.x - p.x) < Math.abs(near.x - p.x))) near = q;
        const d = near ? near.x - p.x : 0;
        return near ? `<td class="${TD}">${fmtNm(near.x)} <span class="text-slate-400">(${d < 0 ? '−' : '+'}${Math.abs(d).toFixed(2)})</span></td>` : `<td class="${TD} text-slate-500">—</td>`;
      });
      return `<tr><td class="py-1.5 pr-2">${fmtNm(p.x)}</td><td class="${TD}">${fmt(p.fwhm, 3)}</td><td class="${TD}">${((100 * p.height) / top).toFixed(1)}</td>${cells.join('')}</tr>`;
    });
    table.innerHTML = `<thead><tr class="${HEAD}"><th class="py-1.5 pr-2 font-medium">λ piku [nm]</th><th class="${TH}">FWHM [nm]</th><th class="${TH}">Wysokość [%]</th>
      ${others.map((s) => `<th class="${TH}"><span class="inline-block w-2 h-2 rounded-full mr-1" style="background:${s.color}"></span>${esc(s.name)} [nm]</th>`).join('')}</tr></thead>
      <tbody class="divide-y divide-slate-800/60 font-mono-tech">${rows.join('')}</tbody>
      ${list.length > MAX ? `<tfoot><tr><td colspan="9" class="py-1.5 text-slate-400">Pokazane ${MAX} najwyższych z ${list.length}. Zwiększ próg, żeby odsiać szum.</td></tr></tfoot>` : ''}`;
  }

  // --- Saving ---

  function download(name, blob) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  // Visible range of everything on the charts, on one axis with the finest step among them
  function saveCsv() {
    const { shown, drawn, result, lo, hi } = view;
    const cols = shown.map((s) => ({ name: s.name + (s.unit === '%' && cfg.norm === 'none' && !/%/.test(s.name) ? ' [%]' : ''), curve: drawn.get(s.id) }));
    if (result?.curve) cols.push({ name: result.name + (result.unit ? ` [${result.unit}]` : ''), curve: result.curve });
    if (!cols.length) return;
    const from = Math.max(lo, Math.min(...cols.map((c) => c.curve.x[0])));
    const to = Math.min(hi, Math.max(...cols.map((c) => c.curve.x.at(-1))));
    if (!(to > from)) return;
    const g = Spectra.makeGrid(from, to, Math.min(...cols.map((c) => Spectra.medianStep(c.curve.x))), 200000);
    const ys = cols.map((c) => Spectra.resample(c.curve, g.x, g.step));
    const lines = [['nm', ...cols.map((c) => c.name.replace(/[;\t\r\n]/g, ' '))].join(';')];
    for (let i = 0; i < g.x.length; i++) {
      lines.push([g.x[i].toFixed(4), ...ys.map((y) => (Number.isFinite(y[i]) ? Number(y[i].toPrecision(6)) : ''))].join(';'));
    }
    download('porownanie_widm.csv', new Blob([lines.join('\n') + '\n'], { type: 'text/csv;charset=utf-8' }));
  }

  // Charts with the legend, in one picture
  function savePng() {
    const { shown, result } = view;
    const parts = [$('spCanvas'), ...(result?.curve ? [$('spResultCanvas')] : [])];
    const dpr = window.devicePixelRatio || 1;
    const W = parts[0].width / dpr;
    const row = 20;
    const legend = shown.map((s) => [s.color, s.name]);
    const out = document.createElement('canvas');
    const height = legend.length * row + 12 + parts.reduce((h, c) => h + c.height / dpr, 0) + (result?.curve ? row + 8 : 0);
    out.width = Math.round(W * dpr);
    out.height = Math.round(height * dpr);
    const ctx = out.getContext('2d');
    ctx.scale(dpr, dpr);
    ctx.fillStyle = '#070d1c';
    ctx.fillRect(0, 0, W, height);
    ctx.font = '12px Inter, sans-serif';
    let y = 6;
    const entry = ([color, name]) => {
      ctx.fillStyle = color;
      ctx.fillRect(12, y + 8, 18, 3);
      ctx.fillStyle = '#e2e8f0';
      ctx.fillText(name, 38, y + 14);
      y += row;
    };
    legend.forEach(entry);
    ctx.drawImage(parts[0], 0, y, W, parts[0].height / dpr);
    y += parts[0].height / dpr + 6;
    if (parts[1]) {
      entry([RESULT_COLOR, result.name]);
      ctx.drawImage(parts[1], 0, y, W, parts[1].height / dpr);
    }
    out.toBlob((b) => b && download('porownanie_widm.png', b), 'image/png');
  }

  // --- Pointer on the charts: values under it, dragging selects a range ---

  function bindChart(canvas, tip, rows) {
    let start = null;
    const hide = () => { tip.classList.add('hidden'); drawCharts(); };
    const at = (e) => {
      const c = canvas.chart;
      const px = e.clientX - canvas.getBoundingClientRect().left;
      return { px, nm: c.lo + ((Math.min(c.W - PAD.r, Math.max(PAD.l, px)) - PAD.l) / c.pw) * (c.hi - c.lo) };
    };
    canvas.addEventListener('pointerdown', (e) => {
      if (e.button || !canvas.chart) return;
      start = at(e);
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!canvas.chart) return;
      const p = at(e);
      drawCharts();
      const { X, Y, W, H, lo, hi } = canvas.chart;
      const ctx = canvas.getContext('2d');
      if (start) {
        ctx.fillStyle = 'rgba(56, 189, 248, 0.18)';
        ctx.fillRect(Math.min(X(start.nm), X(p.nm)), PAD.t, Math.abs(X(p.nm) - X(start.nm)), H - PAD.t - PAD.b);
      }
      ctx.strokeStyle = 'rgba(226, 232, 240, 0.5)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(X(p.nm), PAD.t);
      ctx.lineTo(X(p.nm), H - PAD.b);
      ctx.stroke();
      const list = rows().map((r) => ({ ...r, v: Spectra.valueAt(r.curve, p.nm) }));
      for (const r of list) {
        if (!Number.isFinite(r.v)) continue;
        ctx.beginPath();
        ctx.arc(X(p.nm), Y(r.v, r.base), 4, 0, 7);
        ctx.fillStyle = r.color;
        ctx.fill();
        ctx.strokeStyle = '#070d1c';
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      const span = start ? ` (Δ ${Math.abs(p.nm - start.nm).toFixed(2)} nm)` : '';
      tip.innerHTML = `<div class="text-slate-400">${p.nm.toFixed(hi - lo < 50 ? 3 : 2)} nm${span}</div>`
        + list.map((r) => `<div class="flex items-center gap-1.5"><span class="w-2 h-2 rounded-full" style="background:${r.color}"></span><strong class="text-white">${fmt(r.v)}${r.unit}</strong>${r.base === undefined || !Number.isFinite(r.v) ? '' : ` <span class="text-sky-300">(${r.v < r.base ? '−' : '+'}${fmt(Math.abs(r.v - r.base), 3)})</span>`} <span class="text-slate-400 truncate max-w-[12rem]">${esc(r.name)}</span></div>`).join('');
      tip.classList.remove('hidden');
      const w = tip.offsetWidth;
      tip.style.left = `${p.px + 14 + w > W ? Math.max(0, p.px - 14 - w) : p.px + 14}px`;
      tip.style.top = `${PAD.t + 6}px`;
    });
    canvas.addEventListener('pointerup', (e) => {
      if (!start) return;
      const p = at(e);
      const from = start;
      start = null;
      if (Math.abs(p.px - from.px) < 6) return;
      cfg.from = Math.min(p.nm, from.nm);
      cfg.to = Math.max(p.nm, from.nm);
      tip.classList.add('hidden');
      refresh();
    });
    canvas.addEventListener('pointercancel', () => { start = null; hide(); });
    canvas.addEventListener('pointerleave', () => { if (!start) hide(); });
    canvas.addEventListener('dblclick', () => { cfg.from = cfg.to = null; refresh(); });
  }

  // --- Controls ---

  function bind() {
    $('spOpen').addEventListener('click', () => $('spFile').click());
    $('spFile').addEventListener('change', (e) => { const f = [...e.target.files]; e.target.value = ''; if (f.length) addFiles(f); });
    $('spMemory').addEventListener('click', showMemory);
    const main = $('viewWidma');
    const mark = (on) => $('spDrop').classList.toggle('border-sky-400', on);
    main.addEventListener('dragover', (e) => { e.preventDefault(); mark(true); });
    main.addEventListener('dragleave', () => mark(false));
    main.addEventListener('drop', (e) => { e.preventDefault(); mark(false); if (e.dataTransfer.files.length) addFiles([...e.dataTransfer.files]); });

    $('spClear').addEventListener('click', () => {
      if (!confirm('Usunąć wszystkie widma z tej listy? Pliki i dane w WebSpectrometerze zostają.')) return;
      items = [];
      store((os) => os.clear());
      cfg.from = cfg.to = null;
      message('');
      refresh();
    });
    $('spList').addEventListener('change', (e) => {
      const s = byId(Number(e.target.closest('li')?.dataset.id));
      const f = e.target.dataset.f;
      if (!s || !f) return;
      if (f === 'visible' || f === 'raw') s[f] = e.target.checked;
      else if (f === 'shift') s.shift = Number(e.target.value) || 0;
      else if (f === 'name') s.name = e.target.value.trim() || s.name;
      saveItem(s);
      refresh();
    });
    $('spList').addEventListener('click', (e) => {
      if (e.target.dataset.f !== 'remove') return;
      const id = Number(e.target.closest('li').dataset.id);
      items = items.filter((s) => s.id !== id);
      store((os) => os.delete(id));
      refresh();
    });

    const number = (id, key, min) => $(id).addEventListener('change', (e) => {
      const v = Number(e.target.value);
      cfg[key] = e.target.value !== '' && Number.isFinite(v) ? Math.max(min, v) : DEFAULTS[key];
      e.target.value = cfg[key];
      refresh();
    });
    number('spDarkConst', 'darkConst', -Infinity);
    number('spNormAt', 'normAt', 1);
    number('spSmooth', 'smooth', 0);
    number('spWeak', 'weak', 0);
    number('spProm', 'prom', 0.1);
    number('spTol', 'tol', 0.01);
    const choice = (id, key) => $(id).addEventListener('change', (e) => { cfg[key] = typeof DEFAULTS[key] === 'number' ? Number(e.target.value) : e.target.value; refresh(); });
    choice('spDark', 'dark');
    choice('spNorm', 'norm');
    choice('spA', 'a');
    choice('spB', 'b');
    choice('spRef', 'ref');
    $('spOp').addEventListener('change', (e) => {
      cfg.op = e.target.value;
      // Nothing chosen yet: take the first two spectra on the chart
      if (cfg.op && !cfg.a && !cfg.b && view.shown.length > 1) [cfg.a, cfg.b] = [view.shown[1].id, view.shown[0].id];
      refresh();
    });
    $('spSwap').addEventListener('click', () => { [cfg.a, cfg.b] = [cfg.b, cfg.a]; refresh(); });
    choice('spScale', 'scale');
    $('spGain').addEventListener('input', (e) => { cfg.gain = Number(e.target.value); drawCharts(); });
    $('spGain').addEventListener('change', saveCfg);
    $('spMarks').addEventListener('change', (e) => { cfg.marks = e.target.checked; refresh(); });
    const range = () => {
      const [a, b] = [Number($('spFrom').value), Number($('spTo').value)];
      if (a > 0 && b > a) [cfg.from, cfg.to] = [a, b];
      refresh();
    };
    $('spFrom').addEventListener('change', range);
    $('spTo').addEventListener('change', range);
    $('spFull').addEventListener('click', () => { cfg.from = cfg.to = null; refresh(); });
    $('spCsv').addEventListener('click', saveCsv);
    $('spPng').addEventListener('click', savePng);
    $('spKeep').addEventListener('click', () => {
      const r = view.result;
      const [from, to] = [cfg.from, cfg.to];
      const light = r.op !== 'T' && r.op !== 'A';
      // The dark is already gone from the result, so it must not be subtracted again. Transmittance and
      // absorbance have another scale than the spectra, so they wait on the list to be switched on
      const note = add([{ name: r.name, unit: r.unit, raw: false, light, visible: light, ...r.curve }]);
      message(note || (light ? '' : `Dodano „${r.name}”. Ma inną skalę niż widma, więc na wykresie pojawi się dopiero po zaznaczeniu na liście.`));
      [cfg.from, cfg.to] = [from, to];
      refresh();
    });
    const pair = () => [view.result].filter((r) => r?.curve).map((r) => ({ curve: r.curve, color: RESULT_COLOR, name: r.name, unit: r.unit && ` ${r.unit}` }));
    bindChart($('spCanvas'), $('spTip'), () => view.shown.map((s) => ({ curve: view.drawn.get(s.id), base: view.levels.get(s.id)?.base, color: s.color, name: s.name, unit: cfg.norm === 'none' && s.unit ? ` ${s.unit}` : '' })));
    bindChart($('spResultCanvas'), $('spResultTip'), pair);
    window.addEventListener('resize', () => { if (!main.classList.contains('hidden') && view) drawCharts(); });
  }

  // --- Tabs ---

  async function showTab(tab) {
    const spectra = tab === 'widma';
    $('viewWidma').classList.toggle('hidden', !spectra);
    $('viewKalkulator').classList.toggle('hidden', spectra);
    $('btnResetDefaults').classList.toggle('hidden', spectra);
    for (const b of $('tabs').children) b.classList.toggle('active', b.dataset.tab === (spectra ? 'widma' : 'kalkulator'));
    if (spectra && !opened) {
      opened = true;
      await restore();
      bind();
      refresh();
    } else window.dispatchEvent(new Event('resize')); // charts drawn while hidden have no size
  }
  $('tabs').addEventListener('click', (e) => {
    const tab = e.target.dataset.tab;
    if (tab) location.hash = tab === 'widma' ? 'widma' : '';
  });
  const fromHash = () => showTab(location.hash.slice(1));
  window.addEventListener('hashchange', fromHash);
  if (location.hash === '#widma') fromHash();
})();
