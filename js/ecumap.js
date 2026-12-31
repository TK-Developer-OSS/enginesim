'use strict';
/* ECU のマップの表示と書き換え。横が回転、縦が負荷 (吸気圧 ÷ 大気圧)。白い丸が、ECU が今引いている場所。 */
const MAP_KINDS = [['ign', '点火時期', '° 上死点前', 0, 1], ['ve', '噴射 (吸い込む割合)', '', 2, 0.01], ['lam', '狙いの λ', '', 2, 0.01], ['vvt', '吸気カムの進角', '°', 0, 1]];
class MapView {
  /** o: get() → {ign, ve, lam, vvt}、point() → [rpm, load] か null、edit(kind, k, 差) → 書き換え、can(kind) → 書き換えられるか */
  constructor(box, o) {
    this.o = o; this.kind = 'ign'; this.sel = -1; this.trail = [];
    box.innerHTML = `<div class="bar"><h2>ECU マップ <small></small></h2><span class="tabs">${MAP_KINDS.map(k => `<button type="button" data-k="${k[0]}">${k[1]}</button>`).join('')}</span><span class="edit"><button type="button" data-d="-1" aria-label="下げる">−</button><button type="button" data-d="1" aria-label="上げる">＋</button></span><button type="button" class="cal">現車合わせ (全部のマスを測る)</button><span class="note small" role="status"></span></div><canvas tabindex="0" role="img" aria-label="ECU のマップ"></canvas>`;
    this.box = box; this.cv = box.querySelector('canvas'); this.note = box.querySelector('.note'); this.tabs = [...box.querySelectorAll('[data-k]')]; this.tabs.forEach(b => b.onclick = () => { this.kind = b.dataset.k; this.sel = -1; this.state(); this.draw(); });
    box.querySelectorAll('[data-d]').forEach(b => b.onclick = () => this.bump(+b.dataset.d)); this.cal = box.querySelector('.cal');
    this.cv.onclick = e => { const c = this.hit(e); if (c >= 0) { this.sel = c; this.state(); this.draw(); } };
    this.cv.onkeydown = e => { const R = Core.MAP_R.length, N = Core.MAP_N, d = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: R, ArrowDown: -R }[e.key]; if (d) { const n = this.sel < 0 ? 0 : this.sel + d; if (n >= 0 && n < N) this.sel = n; } else if (e.key === '+' || e.key === ';') this.bump(1); else if (e.key === '-') this.bump(-1); else return; e.preventDefault(); this.state(); this.draw(); };
    this.cv.onpointermove = e => { const c = this.hit(e), k = this.def(); if (c < 0) return tip.hide(); const R = Core.MAP_R.length; tip.show(e, `${fmt(Core.MAP_R[c % R])} rpm / 負荷 ${fmt(Core.MAP_L[c / R | 0], 2)}`, [[null, k[1], k[0] === 'lam' ? afText(this.o.get().lam[c]) : fmt(this.o.get()[k[0]][c], k[3] || 1) + ' ' + k[2]]]); }; this.cv.onpointerleave = () => tip.hide(); this.state();
  }
  def() { return MAP_KINDS.find(k => k[0] === this.kind); }
  bump(d) { if (this.sel < 0 || !this.o.can(this.kind)) return; this.o.edit(this.kind, this.sel, d * this.def()[4]); this.draw(); }
  state() { const can = this.o.can(this.kind); this.tabs.forEach(b => b.setAttribute('aria-pressed', b.dataset.k === this.kind)); this.box.querySelectorAll('[data-d]').forEach(b => { b.disabled = !can || this.sel < 0; }); this.box.querySelector('small').textContent = this.def()[2]; }
  size() { const W = this.cv.clientWidth, H = this.cv.clientHeight, L = 46, B = 24, R = Core.MAP_R.length, J = Core.MAP_L.length; return { W, H, L, B, R, J, cw: (W - L - 6) / R, ch: (H - B - 4) / J }; }
  hit(e) { const r = this.cv.getBoundingClientRect(), z = this.size(), i = Math.floor((e.clientX - r.left - z.L) / z.cw), j = Math.floor((r.bottom - e.clientY - z.B) / z.ch); return i >= 0 && i < z.R && j >= 0 && j < z.J ? j * z.R + i : -1; }
  draw() {
    const m = this.o.get()[this.kind], [g] = fitCanvas(this.cv), z = this.size(), k = this.def(), lo = Math.min(...m), hi = Math.max(...m), x0 = i => z.L + i * z.cw, y0 = j => z.H - z.B - (j + 1) * z.ch, lut = Colors.lut.seq;
    g.font = '12px system-ui,"Yu Gothic UI",sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    for (let j = 0; j < z.J; j++) for (let i = 0; i < z.R; i++) { const c = j * z.R + i, q = lut[Colors.idx(hi - lo > 1e-6 ? 0.05 + 0.75 * (m[c] - lo) / (hi - lo) : 0.05)], lum = 0.3 * q[0] + 0.59 * q[1] + 0.11 * q[2]; g.fillStyle = `rgb(${q})`; g.fillRect(x0(i) + 1, y0(j) + 1, z.cw - 2, z.ch - 2); g.fillStyle = lum > 130 ? '#191919' : '#fff'; g.fillText(fmt(m[c], k[3]), x0(i) + z.cw / 2, y0(j) + z.ch / 2); if (c === this.sel) { g.strokeStyle = css('--ink'); g.lineWidth = 2; g.strokeRect(x0(i) + 1, y0(j) + 1, z.cw - 2, z.ch - 2); } }
    g.fillStyle = css('--ink2'); g.font = '11px system-ui,"Yu Gothic UI",sans-serif'; Core.MAP_R.forEach((r, i) => g.fillText(fmt(r), x0(i) + z.cw / 2, z.H - z.B / 2)); g.textAlign = 'right'; Core.MAP_L.forEach((l, j) => g.fillText(fmt(l, 2), z.L - 6, y0(j) + z.ch / 2));
    const p = this.o.point(); if (p) { const at = (ax, v) => { let i = 0; while (i < ax.length - 2 && ax[i + 1] < v) i++; return i + Math.min(1, Math.max(0, (v - ax[i]) / (ax[i + 1] - ax[i]))); }, q = [z.L + (at(Core.MAP_R, p[0]) + 0.5) * z.cw, z.H - z.B - (at(Core.MAP_L, p[1]) + 0.5) * z.ch]; this.trail.push(q); if (this.trail.length > 40) this.trail.shift();
      g.lineWidth = 2; g.strokeStyle = css('--s1'); g.beginPath(); this.trail.forEach((t, i) => i ? g.lineTo(...t) : g.moveTo(...t)); g.stroke(); g.beginPath(); g.arc(...q, 7, 0, 7); g.fillStyle = '#fff'; g.fill(); g.lineWidth = 3; g.stroke(); } else this.trail = [];
  }
}
