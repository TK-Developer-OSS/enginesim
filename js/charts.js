'use strict';
const css = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const hex = h => { h = h.replace('#', ''); if (h.length === 3) h = [...h].map(c => c + c).join(''); return [0, 2, 4].map(i => parseInt(h.substr(i, 2), 16)); };
const fmt = (v, d = 0) => Number.isFinite(v) ? v.toLocaleString('ja-JP', { minimumFractionDigits: d, maximumFractionDigits: d }) : '—';

/** 色尺度。kind: div (中央0, 両極) / seq (0..1) */
const Colors = {
  lut: {},
  refresh() {
    const mix = (a, b, t) => a.map((x, i) => x + (b[i] - x) * t), N = 256, mk = f => Array.from({ length: N }, (_, i) => f(i / (N - 1)).map(Math.round));
    const c = hex(css('--cold')), m = hex(css('--mid')), h = hex(css('--hot')), a = hex(css('--seq0')), b = hex(css('--seq1')), d = hex(css('--seq2'));
    this.lut = { div: mk(t => t < 0.5 ? mix(c, m, t * 2) : mix(m, h, t * 2 - 1)), seq: mk(t => t < 0.5 ? mix(a, b, t * 2) : mix(b, d, t * 2 - 1)) };
    this.css = {}; for (const k in this.lut) this.css[k] = this.lut[k].map(v => `rgb(${v})`);
  },
  idx: t => t !== t ? 0 : t < 0 ? 0 : t > 1 ? 255 : (t * 255) | 0,
};
function fitCanvas(cv) {
  const r = devicePixelRatio || 1, w = cv.clientWidth, h = cv.clientHeight;
  if (cv.width !== Math.round(w * r) || cv.height !== Math.round(h * r)) { cv.width = Math.round(w * r); cv.height = Math.round(h * r); }
  const g = cv.getContext('2d'); g.setTransform(r, 0, 0, r, 0, 0); g.clearRect(0, 0, w, h); return [g, w, h];
}
function niceTicks(a, b, n) {
  const raw = (b - a) / n, e = 10 ** Math.floor(Math.log10(raw)), s = [1, 2, 2.5, 5, 10].find(k => k * e >= raw) * e, o = [];
  for (let v = Math.ceil(a / s - 1e-9) * s; v <= b + 1e-9 * s; v += s) o.push(Math.abs(v) < s * 1e-9 ? 0 : v); return o;
}
const tip = {
  show(e, title, rows) {
    const t = document.getElementById('tip'); t.replaceChildren(); const h = document.createElement('div'); h.textContent = title; t.append(h);
    for (const [c, n, v] of rows) { const d = document.createElement('div'); if (c) { const i = document.createElement('i'); i.style.background = c; d.append(i); } d.append(`${n}  ${v}`); t.append(d); }
    t.hidden = false; const w = t.offsetWidth; t.style.left = (e.clientX + 14 + w > innerWidth ? e.clientX - w - 14 : e.clientX + 14) + 'px'; t.style.top = Math.min(e.clientY + 12, innerHeight - t.offsetHeight - 4) + 'px';
  },
  hide() { document.getElementById('tip').hidden = true; },
};
const TH_TICKS = [[0, '0 上死点'], [180, '180'], [360, '360'], [540, '540'], [720, '720']];
const STROKES = [['膨張', 90], ['排気', 270], ['吸気', 450], ['圧縮', 630]];

/** 折れ線。series: {name, color(css変数), get: () => 配列, dim} 。x は配列、省略時はクランク角 */
class Plot {
  constructor(parent, o) {
    this.o = Object.assign({ digits: 0, unit: '' }, o); this.hover = null;
    const el = this.el = document.createElement('div'); el.className = 'plot' + (o.plain ? '' : ' card');
    el.innerHTML = `<div class="head"><h2></h2><div class="legend"></div></div><canvas role="img"></canvas>`;
    el.querySelector('h2').innerHTML = `${o.title} <small>${o.unit || ''}</small>`; this.cv = el.querySelector('canvas'); this.cv.setAttribute('aria-label', o.title); parent.append(el);
    if (o.series.length > 1) el.querySelector('.legend').innerHTML = o.series.map(s => `<span><i style="background:var(${s.color})"></i>${s.name}</span>`).join('');
    if (o.log) { const l = document.createElement('label'); l.className = 'small'; l.innerHTML = '<input type="checkbox"> 対数'; l.firstChild.onchange = e => { this.useLog = e.target.checked; this.draw(); }; el.querySelector('.head').append(l); }
    this.cv.onpointermove = e => { this.hover = e; this.draw(); }; this.cv.onpointerleave = () => { this.hover = null; tip.hide(); this.draw(); };
  }
  draw(cursor) {
    if (cursor !== undefined) this.cursor = cursor;
    const o = this.o, [g, W, H] = fitCanvas(this.cv), L = 46, R = 10, T = o.xs ? 8 : 20, B = 24, S = o.series.map(s => s.get()), xs = o.xs && o.xs();
    const fx = this.useLog ? Math.log10 : v => v;
    let y0 = Infinity, y1 = -Infinity, x0 = 0, x1 = 720;
    for (const a of S) if (a) for (const v of a) if (Number.isFinite(v)) { if (v < y0) y0 = v; if (v > y1) y1 = v; }
    if (xs) { x0 = Infinity; x1 = -Infinity; for (const v of xs) if (Number.isFinite(v)) { x0 = Math.min(x0, v); x1 = Math.max(x1, v); } if (o.x0 !== undefined) x0 = o.x0; if (o.xr) [x0, x1] = o.xr; }
    if (o.yr) [y0, y1] = o.yr(y0, y1); // 縦軸を固定する (流れるグラフで目盛りが動かないように)
    g.font = '11px system-ui,"Yu Gothic UI",sans-serif';
    if (!(y1 >= y0) || !(x1 > x0)) { g.fillStyle = css('--ink2'); g.textAlign = 'center'; g.fillText(o.empty || '計算中', W / 2, H / 2); return; }
    if (o.zero && !this.useLog) { y0 = Math.min(0, y0); y1 = Math.max(0, y1); }
    if (y1 - y0 < 1e-9) y1 = y0 + 1;
    // 描画のたびに軸が揺れないよう、範囲は目盛り単位に広げる
    let yt; if (this.useLog) { y0 = Math.max(y0 * 0.9, 1e-3); y1 *= 1.1; yt = [0.5, 1, 2, 5, 10, 20, 50, 100, 200].filter(v => v >= y0 && v <= y1); }
    else { const s = niceTicks(y0, y1, 5), d = s.length > 1 ? s[1] - s[0] : y1 - y0; y0 = Math.floor(y0 / d + 1e-6) * d; y1 = Math.ceil(y1 / d - 1e-6) * d; yt = niceTicks(y0, y1, 5); }
    const X = v => L + (fx(v) - fx(x0)) / (fx(x1) - fx(x0)) * (W - L - R), Y = v => H - B - (fx(v) - fx(y0)) / (fx(y1) - fx(y0)) * (H - T - B);
    g.lineWidth = 1; g.strokeStyle = css('--grid'); g.fillStyle = css('--ink2'); g.textAlign = 'right'; g.textBaseline = 'middle';
    const dg = yt.length > 1 ? Math.max(0, Math.min(3, -Math.floor(Math.log10(yt[1] - yt[0]) + 1e-9))) : 0;
    for (const v of yt) { g.beginPath(); g.moveTo(L, Y(v)); g.lineTo(W - R, Y(v)); g.stroke(); g.fillText(fmt(v, this.useLog ? (v < 1 ? 1 : 0) : dg), L - 6, Y(v)); }
    g.textAlign = 'center'; g.textBaseline = 'top';
    const xt = xs ? (this.useLog ? [50, 100, 200, 500, 1000].filter(v => v >= x0 && v <= x1) : niceTicks(x0, x1, 5)).map(v => [v, fmt(v)]) : TH_TICKS;
    xt.forEach(([v, t], i) => { g.textAlign = !xs && i === 0 ? 'left' : i === xt.length - 1 ? 'right' : 'center'; g.fillText(t, i === 0 && !xs ? L : i === xt.length - 1 ? Math.min(X(v) + 8, W) : X(v), H - B + 6); if (!xs) { g.beginPath(); g.moveTo(X(v), T); g.lineTo(X(v), H - B); g.stroke(); } });
    if (!xs) { g.textAlign = 'center'; for (const [t, v] of STROKES) g.fillText(t, X(v), 3); }
    if (o.base !== undefined && o.base > y0 && o.base < y1) { g.strokeStyle = css('--ink2'); g.beginPath(); g.moveTo(L, Y(o.base)); g.lineTo(W - R, Y(o.base)); g.stroke(); }
    g.strokeStyle = css('--axis'); g.beginPath(); g.moveTo(L, H - B); g.lineTo(W - R, H - B); g.stroke();
    const hold = o.hold && o.hold(); if (hold && hold[0] <= y1) { const y = Y(hold[0]); g.setLineDash([5, 4]); g.strokeStyle = css('--ink2'); g.beginPath(); g.moveTo(L, y); g.lineTo(W - R, y); g.stroke(); g.setLineDash([]); g.textAlign = 'left'; g.textBaseline = 'bottom'; g.fillStyle = css('--ink2'); g.fillText(hold[1], L + 4, y - 2); } // 保持している最高値
    g.lineWidth = 2; g.lineJoin = g.lineCap = 'round';
    S.forEach((a, k) => {
      if (!a) return; g.strokeStyle = css(o.series[k].color); g.beginPath(); let pen = false;
      const n = a.length + (o.closed ? 1 : 0);
      for (let j = 0; j < n; j++) { const i = j % a.length, x = xs ? xs[i] : i, y = a[i]; if (!Number.isFinite(y) || !Number.isFinite(x)) { pen = false; continue; } pen ? g.lineTo(X(x), Y(y)) : g.moveTo(X(x), Y(y)); pen = true; }
      g.stroke();
    });
    const dot = (x, y, c) => { g.beginPath(); g.arc(X(x), Y(y), 4, 0, 7); g.fillStyle = css(c); g.fill(); g.lineWidth = 2; g.strokeStyle = css('--surface'); g.stroke(); };
    if (this.cursor !== undefined && !o.noCursor) { const i = Math.floor(this.cursor) % 720; S.forEach((a, k) => { if (a && Number.isFinite(a[i])) dot(xs ? xs[i] : i, a[i], o.series[k].color); }); }
    if (this.hover) {
      const r = this.cv.getBoundingClientRect(), mx = this.hover.clientX - r.left, my = this.hover.clientY - r.top; let i = 0, best = Infinity;
      const n = xs ? xs.length : 720; for (let j = 0; j < n; j++) { const x = X(xs ? xs[j] : j), y = o.closed && S[0] ? Y(S[0][j]) : my, d = (x - mx) ** 2 + (y - my) ** 2; if (d < best) { best = d; i = j; } }
      const xv = xs ? xs[i] : i; g.strokeStyle = css('--ink2'); g.lineWidth = 1; g.beginPath(); g.moveTo(X(xv), T); g.lineTo(X(xv), H - B); g.stroke();
      const rows = S.map((a, k) => { if (a && Number.isFinite(a[i])) dot(xv, a[i], o.series[k].color); return [`var(${o.series[k].color})`, o.series[k].name, a ? fmt(a[i], o.digits) + ' ' + o.unit : '—']; });
      tip.show(this.hover, xs ? `${fmt(xv, o.xd || 0)} ${o.xUnit}` + (o.closed ? ` / クランク角 ${i}°` : '') : `クランク角 ${i}°`, rows);
    }
  }
}

/** 圧力の x-t 線図 (横: クランク角, 縦: 管内位置) */
class WaveMap {
  constructor(parent, o) {
    this.o = o; const el = document.createElement('div'); el.className = 'plot card';
    el.innerHTML = `<div class="head"><h2>${o.title}</h2><div class="legend"></div></div><canvas role="img" aria-label="${o.title}"></canvas>`; parent.append(el);
    this.cv = el.querySelector('canvas'); this.lg = el.querySelector('.legend'); this.off = document.createElement('canvas');
    this.cv.onpointermove = e => { this.hover = e; this.draw(); }; this.cv.onpointerleave = () => { this.hover = null; tip.hide(); };
  }
  draw(cursor) {
    if (cursor !== undefined) this.cursor = cursor;
    const d = this.o.get(); if (!d) return; const [g, W, H] = fitCanvas(this.cv), L = 46, R = 10, T = 20, B = 24;
    const n = d.n, w = W - L - R, h = H - T - B; let m = 0; for (const v of d.a) if (v === v) m = Math.max(m, Math.abs(v - 101325));
    const rng = Math.max(5e3, Math.ceil(m * 0.7 / 1e4) * 1e4); this.off.width = 720; this.off.height = n;
    const oc = this.off.getContext('2d'), im = oc.createImageData(720, n), lut = Colors.lut.div;
    for (let t = 0; t < 720; t++) for (let x = 0; x < n; x++) { const v = d.a[t * n + x]; if (v !== v) continue; const c = lut[Colors.idx(0.5 + (v - 101325) / rng / 2)], q = (x * 720 + t) * 4; im.data[q] = c[0]; im.data[q + 1] = c[1]; im.data[q + 2] = c[2]; im.data[q + 3] = 255; }
    oc.putImageData(im, 0, 0); g.drawImage(this.off, L, T, w, h);
    g.font = '11px system-ui,"Yu Gothic UI",sans-serif'; g.fillStyle = css('--ink2'); g.textAlign = 'right'; g.textBaseline = 'middle';
    g.fillText(this.o.top, L - 4, T + 6); g.fillText(this.o.bottom, L - 4, T + h - 6); g.textBaseline = 'top';
    TH_TICKS.forEach(([v, t], i) => { g.textAlign = i === 0 ? 'left' : i === 4 ? 'right' : 'center'; g.fillText(t, L + v / 720 * w, H - B + 6); }); g.textAlign = 'center'; for (const [t, v] of STROKES) g.fillText(t, L + v / 720 * w, 3);
    if (this.cursor !== undefined) { g.fillStyle = css('--ink'); g.fillRect(L + this.cursor / 720 * w, T, 1.5, h); }
    const lt = `${fmt((101325 - rng) / 1e3)}〜${fmt((101325 + rng) / 1e3)} kPa (中央=大気圧)`;
    if (this.lt !== lt + Colors.css.div[0]) { this.lt = lt + Colors.css.div[0]; this.lg.innerHTML = `<span><i style="width:60px;height:8px;background:linear-gradient(90deg,var(--cold),var(--mid),var(--hot))"></i>${lt}</span>`; }
    if (this.hover) { const r = this.cv.getBoundingClientRect(), t = Math.floor((this.hover.clientX - r.left - L) / w * 720), x = Math.floor((this.hover.clientY - r.top - T) / h * n); if (t >= 0 && t < 720 && x >= 0 && x < n) tip.show(this.hover, `クランク角 ${t}° / 上流端から ${fmt((x + .5) / n * d.L * 1e3)} mm`, [[null, '圧力', fmt(d.a[t * n + x] / 1e3, 1) + ' kPa']]); else tip.hide(); }
  }
}
