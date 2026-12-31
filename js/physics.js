/*
 * 4ストローク火花点火エンジン 物理コア (画面に依存しない。ブラウザ / Worker / Node 共用)
 *
 *  - 吸排気管 : 断面積変化つき1次元圧縮性オイラー方程式。有限体積 MUSCL-Hancock + HLLC。
 *               管摩擦・壁面熱伝達・化学種(既燃/燃料)輸送。
 *  - 管端     : 特性線と等エントロピノズルを連立 (バルブ・開口端・壁を同じ式で扱う)
 *  - 筒内     : 質量・エネルギー保存 + Woschni 熱伝達 + K-k 乱流 + 乱流エントレインメント火炎
 *               + Livengood-Wu ノック積分 + ブローバイ
 *  - 気体     : 空気・既燃ガス・燃料蒸気の混合。cv = a + bT (比熱比は温度と組成で変わる)
 *
 *  単位は SI。クランク角 th は 0..720 deg、0 = 燃焼上死点。
 */
function engineCoreFactory(opt) {
  'use strict';
  const PI = Math.PI, P0 = 101325, T0 = 298.15;
  /** まわりの空気の圧力 PA と温度 TA。P0, T0 は規格の状態 (1 気圧、25 ℃) で、吸い込む割合や ECU のマップの基準に使う。標高 (alt m) の気圧は国際標準大気の式。
   * 1つの計算の間は変わらないので、エンジンごとの計算の初めに setAir で合わせる */
  let PA = P0, TA = T0, airAlt = 0; const airP = P => P0 * Math.pow(1 - 2.25577e-5 * (P.alt || 0), 5.25588), setAir = P => { if ((P.alt || 0) !== airAlt) { airAlt = P.alt || 0; PA = airP(P); } TA = 273.15 + (P.tamb ?? 25); return [PA, TA]; };
  /** ECU の吸気温センサーの補正: 冷えた空気は濃いので、その分だけ見積もりを増やす (マップは 25 ℃ のときの値) */
  /* 吸気温による噴射の補正。flow: 吸気圧の割合 × 回転 / 1000。空気が少ないほど、吸気管と弁の熱で温まってから入るので、外気の寒さが効かなくなる (指数は、-10 ℃ と 25 ℃ の定常の計算を比べて合わせた値) */
  const iatK = (P, flow = 5) => { const d = bayHeat(AIRBOX[P.air][4], P.wind); return ((T0 + d) / (273.15 + (P.tamb ?? 25) + d)) ** (0.95 - 0.4 * Math.exp(-flow / 1.5)); };
  const RA = 287, RB = 289, RF = 78;         // 気体定数 空気/既燃/燃料蒸気
  const cold = opt && opt.constantCv;        // 検証用: 比熱一定の空気だけにして理論解と比べる
  const AA = cold ? 717.5 : 680, AB = 720, AF = 900; // cv = A + B*T
  const BA = cold ? 0 : 0.13, BB = 0.28, BF = 2.2;   // 既燃の BB は高温での解離を実効的に含む
  const LHV = 44e6, AFR = 14.7, ETA_C = 0.97;

  const mixR = (yb, yf) => RA + (RB - RA) * yb + (RF - RA) * yf;
  const mixA = (yb, yf) => AA + (AB - AA) * yb + (AF - AA) * yf;
  const mixB = (yb, yf) => BA + (BB - BA) * yb + (BF - BA) * yf;
  const tempFromE = (e, a, b) => 2 * e / (a + Math.sqrt(a * a + 2 * b * e));
  const viscosity = T => 1.458e-6 * T * Math.sqrt(T) / (T + 110.4);

  const vanLeer = (x, y) => x * y > 0 ? 2 * x * y / (x + y) : 0;

  /** 等エントロピノズルの単位面積質量流量 [kg/s/m2] (チョーク含む) */
  function orificeFlux(pu, Tu, g, R, pd) {
    if (pd >= pu) return 0;
    const k = 1 / g, crit = Math.pow(2 / (g + 1), g / (g - 1));
    const pr = Math.max(pd / pu, crit), a = Math.pow(pr, k);
    return pu / Math.sqrt(R * Tu) * a * Math.sqrt(2 * g / (g - 1) * Math.max(0, 1 - pr / a));
  }

  // ───────────────────────── 0次元の容積 ─────────────────────────
  class Volume {
    constructor(V, p, T, yb, yf) { this.V = V; this.fill(p, T, yb || 0, yf || 0); }
    fill(p, T, yb, yf) {
      this.m = p * this.V / (mixR(yb, yf) * T);
      this.mb = this.m * yb; this.mf = this.m * yf;
      this.U = this.m * (mixA(yb, yf) * T + 0.5 * mixB(yb, yf) * T * T);
      this.update();
    }
    update() {
      const yb = this.yb = this.mb / this.m, yf = this.yf = this.mf / this.m;
      this.R = mixR(yb, yf); this.a = mixA(yb, yf); this.b = mixB(yb, yf);
      this.T = tempFromE(this.U / this.m, this.a, this.b);
      this.p = this.m * this.R * this.T / this.V;
      const cv = this.a + this.b * this.T;
      this.cp = cv + this.R; this.g = this.cp / cv;
      this.h = this.a * this.T + 0.5 * this.b * this.T * this.T + this.R * this.T;
    }
  }
  /** 容積→容積の流れ (差圧 0.05% 未満は線形にして数値振動を防ぐ)。戻り値は a→b の質量流量。両方の収支を更新する */
  function transfer(a, b, cda, dt) {
    const s = a.p >= b.p ? 1 : -1, u = s > 0 ? a : b, d = s > 0 ? b : a;
    const md = cda * orificeFlux(u.p, u.T, u.g, u.R, d.p) * Math.min(1, Math.sqrt((u.p - d.p) / (5e-4 * u.p))), dm = md * dt;
    if (!u.fixed) { u.m -= dm; u.mb -= dm * u.yb; u.mf -= dm * u.yf; u.U -= dm * u.h; }
    if (!d.fixed) { d.m += dm; d.mb += dm * u.yb; d.mf += dm * u.yf; d.U += dm * u.h; }
    return s * md;
  }

  // ───────────────────────── 1次元管路 ─────────────────────────
  /** ポートの部分で 1、その先 20 mm でなめらかに 0 になる割合。a: バルブからの距離 mm */
  const portMix = (a, L) => { const t = Math.min(1, Math.max(0, (L + 20 - a) / 20)); return t * t * (3 - 2 * t); };
  class Pipe {
    constructor(L, n, diaFn, Tw, p, T, yb, yf) {
      this.L = L; this.n = n; this.dx = L / n; this.Tw = Tw;
      const F = k => new Float64Array(k);
      this.Af = F(n + 1); this.A = F(n); this.D = F(n);
      for (let i = 0; i <= n; i++) this.Af[i] = PI / 4 * diaFn(i / n) ** 2;
      for (let i = 0; i < n; i++) { this.A[i] = 0.5 * (this.Af[i] + this.Af[i + 1]); this.D[i] = Math.sqrt(4 * this.A[i] / PI); }
      this.fr = F(n).fill(0.006); this.kx = F(n); this.Twi = F(n).fill(Tw); this.hw = F(n); this.qw = F(n); this.wP = F(n); /* 1サイクルの (熱の伝わりやすさ, 受けた熱) の合計、ヘッドの中のポートの割合 */ // セルごとの粗さによる摩擦係数の下限、曲げなどの損失係数 (1 m あたり)、壁の温度
      // 保存量 (単位長さあたり)
      this.U0 = F(n); this.U1 = F(n); this.U2 = F(n); this.U3 = F(n); this.U4 = F(n);
      // 基本量
      this.r = F(n); this.u = F(n); this.p = F(n); this.T = F(n); this.yb = F(n); this.yf = F(n); this.c = F(n); this.g = F(n);
      // 半ステップ後のセル左右端の値
      this.WL = [F(n), F(n), F(n), F(n), F(n)]; this.WR = [F(n), F(n), F(n), F(n), F(n)]; this.ph = F(n);
      this.F = [F(n + 1), F(n + 1), F(n + 1), F(n + 1), F(n + 1)];
      this.Q = 0; // 壁へ逃げた熱の累積 [J]
      this.friction = true; this.heat = true;
      this.fillUniform(p, T, yb || 0, yf || 0);
    }
    /** 触媒をつける。cw: セルが触媒に入っている割合、cT: 触媒の温度、ch, cq, cm: 1サイクルの (伝わりやすさ, 受けた熱, 通った燃焼ガス) の合計 */
    setCat(c) { const F = () => new Float64Array(this.n); this.cat = c; this.cw = F(); this.cT = F().fill(800); this.ch = F(); this.cq = F(); this.cm = F(); for (let i = 0; i < this.n; i++) this.cw[i] = Math.min(1, Math.max(0, Math.min(c.x1, (i + 1) * this.dx) - Math.max(c.x0, i * this.dx)) / this.dx); }
    /** 触媒の温度: ガスから受ける熱 + 燃え残りが燃える熱 = 断熱マット越しに外へ逃げる熱 (8 W/m²K)。t: 集計した時間 */
    catHeat(t) { const c = this.cat; let dG = 0; for (let i = 0; i < this.n; i++) if (this.cw[i] && this.ch[i] > 0) { const T = this.cT[i], h = this.ch[i] / t, Tg = T + this.cq[i] / this.ch[i], m = Math.max(1e-4, Math.abs(this.cm[i]) / t), w = this.cw[i] * this.dx / c.L; // 通路は細く、ガスは触媒とほぼ同じ温度で出ていく。上流から順に、余った熱でガスが温まる分 dG を足していく
      const R = h * (Tg - T) + CAT_Q * m * catConv(T) * w / this.dx - 8 * PI * c.D * this.cw[i] * (T - TA); dG += R * this.dx / (m * 1150); this.cT[i] = Math.min(1600, Math.max(TA, T + Math.min(80, Math.max(-80, 0.6 * m / (m + 0.003) * (dG + R / h))))); this.ch[i] = this.cq[i] = this.cm[i] = 0; } }
    fillUniform(p, T, yb, yf) { for (let i = 0; i < this.n; i++) this.setCell(i, p, T, 0, yb, yf); this.primitives(); }
    setCell(i, p, T, u, yb, yf) {
      const r = p / (mixR(yb, yf) * T), e = mixA(yb, yf) * T + 0.5 * mixB(yb, yf) * T * T, m = r * this.A[i];
      this.U0[i] = m; this.U1[i] = m * u; this.U2[i] = m * (e + 0.5 * u * u); this.U3[i] = m * yb; this.U4[i] = m * yf;
    }
    primitives() {
      let smax = 0;
      for (let i = 0; i < this.n; i++) {
        const m = this.U0[i], u = this.U1[i] / m, yb = this.U3[i] / m, yf = this.U4[i] / m;
        const R = mixR(yb, yf), a = mixA(yb, yf), b = mixB(yb, yf);
        const e = this.U2[i] / m - 0.5 * u * u, T = tempFromE(e, a, b), r = m / this.A[i];
        const cv = a + b * T, g = 1 + R / cv, c = Math.sqrt(g * R * T);
        this.r[i] = r; this.u[i] = u; this.p[i] = r * R * T; this.T[i] = T; this.yb[i] = yb; this.yf[i] = yf; this.c[i] = c; this.g[i] = g;
        const s = Math.abs(u) + c; if (s > smax) smax = s;
      }
      this.smax = smax;
    }
    totals() {
      let m = 0, E = 0, mf = 0;
      for (let i = 0; i < this.n; i++) { m += this.U0[i]; E += this.U2[i]; mf += this.U4[i]; }
      return { m: m * this.dx, E: E * this.dx, mf: mf * this.dx };
    }
    /** bcL, bcR : 管端の流束 (管から外向きが正) */
    step(dt, bcL, bcR) {
      const n = this.n, dx = this.dx, hdt = 0.5 * dt, { WL, WR, F, Af, A } = this;
      const { r: qr, u: qu, p: qp, yb: qb, yf: qf, c: qc, ph } = this;
      const [l0, l1, l2, l3, l4] = WL, [r0, r1, r2, r3, r4] = WR, k = hdt / dx;
      for (let i = 0; i < n; i++) {
        const r = qr[i], u = qu[i], p = qp[i], yb = qb[i], yf = qf[i], c = qc[i], dA = (Af[i + 1] - Af[i]) / A[i];
        let s0 = 0, s1 = 0, s2 = 0, s3 = 0, s4 = 0;
        if (i > 0 && i < n - 1) {
          s0 = vanLeer(r - qr[i - 1], qr[i + 1] - r); s1 = vanLeer(u - qu[i - 1], qu[i + 1] - u); s2 = vanLeer(p - qp[i - 1], qp[i + 1] - p);
          s3 = vanLeer(yb - qb[i - 1], qb[i + 1] - yb); s4 = vanLeer(yf - qf[i - 1], qf[i + 1] - yf);
        }
        const div = s1 + u * dA;
        const t0 = -k * (u * s0 + r * div), t1 = -k * (u * s1 + s2 / r), t2 = -k * (u * s2 + r * c * c * div), t3 = -k * u * s3, t4 = -k * u * s4;
        const ra = r + t0 - 0.5 * s0, rb = r + t0 + 0.5 * s0, pa = p + t2 - 0.5 * s2, pb = p + t2 + 0.5 * s2;
        if (ra < 0.2 * r || rb < 0.2 * r || pa < 0.2 * p || pb < 0.2 * p) { // 正値性が危うい所だけ1次精度へ
          l0[i] = r0[i] = r; l1[i] = r1[i] = u; l2[i] = r2[i] = ph[i] = p; l3[i] = r3[i] = yb; l4[i] = r4[i] = yf; continue;
        }
        l0[i] = ra; r0[i] = rb; l2[i] = pa; r2[i] = pb; ph[i] = p + t2;
        l1[i] = u + (t1 - 0.5 * s1); r1[i] = u + (t1 + 0.5 * s1);
        l3[i] = yb + (t3 - 0.5 * s3); r3[i] = yb + (t3 + 0.5 * s3);
        l4[i] = yf + (t4 - 0.5 * s4); r4[i] = yf + (t4 + 0.5 * s4);
      }
      for (let f = 1; f < n; f++) this.hllc(f);
      F[0][0] = -bcL.md; F[1][0] = bcL.mom; F[2][0] = -bcL.H; F[3][0] = -bcL.mb; F[4][0] = -bcL.mf;
      F[0][n] = bcR.md; F[1][n] = bcR.mom; F[2][n] = bcR.H; F[3][n] = bcR.mb; F[4][n] = bcR.mf;
      const kx = dt / dx, [f0, f1, f2, f3, f4] = F, { U0, U1, U2, U3, U4 } = this;
      for (let i = 0; i < n; i++) {
        U0[i] -= kx * (f0[i + 1] - f0[i]);
        U1[i] -= kx * (f1[i + 1] - f1[i] - ph[i] * (Af[i + 1] - Af[i]));
        U2[i] -= kx * (f2[i + 1] - f2[i]);
        U3[i] -= kx * (f3[i + 1] - f3[i]);
        U4[i] -= kx * (f4[i + 1] - f4[i]);
      }
      if (this.friction || this.heat) for (let i = 0; i < n; i++) {
        const au = Math.abs(this.u[i]), T = this.T[i], D = this.D[i], r = this.r[i], cw = this.cat ? this.cw[i] : 0;
        const Re = Math.max(r * au * D / viscosity(T), 100);
        const f = Re < 2300 ? 16 / Re : Math.max(0.0791 / Math.sqrt(Math.sqrt(Re)), this.fr[i]); // Fanning、下限は粗さ
        if (this.friction) this.U1[i] /= 1 + (2 * f / D * (1 - cw) + 0.5 * this.kx[i]) * au * dt + (cw && cw * dt * (this.cat.lam * viscosity(T) / r + 0.5 * this.cat.z / this.cat.L * au)); // 失われた運動エネルギーは内部エネルギーに残る
        if (this.heat) {
          const cp = this.g[i] * this.p[i] / (r * T * (this.g[i] - 1));
          const h = 1.5 * (0.5 * f * r * au * cp * 1.27) + 10; // Reynolds相似 (Pr=0.7)、脈動流の増倍 1.5
          let q = h * PI * D * (1 - cw) * (T - this.Twi[i]) * dt;
          if (cw) { const H = catH(T, this.cat.dh) * this.cat.ga * cw * dt, qc = H * (T - this.cT[i]); this.ch[i] += H; this.cq[i] += qc; this.U2[i] -= qc; this.Q += qc * dx; if (this.U0[i] > 0) this.cm[i] += this.U0[i] * this.u[i] * this.yb[i] * dt; }
          this.U2[i] -= q; this.Q += q * dx; if (cw > 0.99) q = 0; else q /= 1 - cw; this.hw[i] += h * dt; this.qw[i] += q;
        }
      }
      this.primitives();
    }
    hllc(f) {
      const { WL, WR, F } = this, i = f - 1, A = this.Af[f];
      const rl = WR[0][i], ul = WR[1][i], pl = WR[2][i], bl = WR[3][i], fl = WR[4][i];
      const rr = WL[0][f], ur = WL[1][f], pr = WL[2][f], br = WL[3][f], fr = WL[4][f];
      const Rl = mixR(bl, fl), al = mixA(bl, fl), cl_ = mixB(bl, fl), Tl = pl / (rl * Rl);
      const Rr = mixR(br, fr), ar = mixA(br, fr), cr_ = mixB(br, fr), Tr = pr / (rr * Rr);
      const cl = Math.sqrt((1 + Rl / (al + cl_ * Tl)) * Rl * Tl), cr = Math.sqrt((1 + Rr / (ar + cr_ * Tr)) * Rr * Tr);
      const El = rl * (al * Tl + 0.5 * cl_ * Tl * Tl + 0.5 * ul * ul), Er = rr * (ar * Tr + 0.5 * cr_ * Tr * Tr + 0.5 * ur * ur);
      const Sl = Math.min(ul - cl, ur - cr), Sr = Math.max(ul + cl, ur + cr);
      const ml = rl * (Sl - ul), mr = rr * (Sr - ur), Sm = (pr - pl + ml * ul - mr * ur) / (ml - mr);
      let f0, f1, f2;
      if (Sm >= 0) {
        f0 = rl * ul; f1 = f0 * ul + pl; f2 = ul * (El + pl);
        if (Sl < 0) {
          const rs = ml / (Sl - Sm), Es = rs * (El / rl + (Sm - ul) * (Sm + pl / ml));
          f0 += Sl * (rs - rl); f1 += Sl * (rs * Sm - rl * ul); f2 += Sl * (Es - El);
        }
      } else {
        f0 = rr * ur; f1 = f0 * ur + pr; f2 = ur * (Er + pr);
        if (Sr > 0) {
          const rs = mr / (Sr - Sm), Es = rs * (Er / rr + (Sm - ur) * (Sm + pr / mr));
          f0 += Sr * (rs - rr); f1 += Sr * (rs * Sm - rr * ur); f2 += Sr * (Es - Er);
        }
      }
      F[0][f] = f0 * A; F[1][f] = f1 * A; F[2][f] = f2 * A;
      const up = f0 >= 0; F[3][f] = f0 * A * (up ? bl : br); F[4][f] = f0 * A * (up ? fl : fr);
    }
  }

  /**
   * 管端境界。管内から管端へ向かう特性線と、管端〜容積間のノズル流を連立して管端圧力 pb を求める。
   * cda = 0 で壁、cda = 管断面積 で開口端になる。戻り値は管から外向きが正。
   */
  function boundary(pipe, right, res, cda, out) {
    const i = right ? pipe.n - 1 : 0, A = pipe.Af[right ? pipe.n : 0];
    const r = pipe.r[i], un = right ? pipe.u[i] : -pipe.u[i], p = pipe.p[i], c = pipe.c[i], g = pipe.g[i], rc = r * c;
    const yb = pipe.yb[i], yf = pipe.yf[i], R = mixR(yb, yf);
    const pw = Math.max(p + rc * un, 0.05 * p);
    if (cda < 1e-9) { out.md = 0; out.H = 0; out.mb = 0; out.mf = 0; out.mom = pw * A; out.pb = pw; out.v = 0; return out; }
    if (cda > A) cda = A;
    const outward = pw > res.p, e2 = 0.5 * (g - 1), ex = g / (g - 1);
    let ub = 0, rb = r, md = 0;
    const eq = pb => {
      if (outward) {
        rb = r * Math.max(1 + (pb / p - 1) / g, 0.2);
        ub = Math.max(un - (pb - p) / rc, 0);
        const Tb = pb / (rb * R), M2 = ub * ub / (g * R * Tb), s = 1 + e2 * M2;
        md = cda * orificeFlux(pb * Math.pow(s, ex), Tb * s, g, R, res.p);
        return md - rb * ub * A;
      }
      ub = Math.max((pb - p) / rc - un, 0);
      const Tb = Math.max(res.T - ub * ub / (2 * res.cp), 0.5 * res.T);
      rb = pb / (res.R * Tb);
      md = cda * orificeFlux(res.p, res.T, res.g, res.R, pb);
      return rb * ub * A - md;
    };
    // f(lo) <= 0 <= f(hi) となる区間を Illinois 法で縮める
    let lo = outward ? res.p : pw, hi = outward ? pw : res.p, flo = eq(lo), fhi = eq(hi), pb = lo, side = 0;
    if (flo < 0 && fhi > 0) {
      const tol = (pipe.tol || 1e-6) * A * r * c;
      for (let it = 0; it < 24; it++) {
        pb = (lo * fhi - hi * flo) / (fhi - flo);
        const f = eq(pb);
        if (Math.abs(f) < tol || hi - lo < 1e-7 * p) break;
        if (f > 0) { hi = pb; fhi = f; if (side === 1) flo *= 0.5; side = 1; }
        else { lo = pb; flo = f; if (side === -1) fhi *= 0.5; side = -1; }
      }
    } else { pb = flo >= 0 ? lo : hi; eq(pb); }
    md = rb * ub * A;
    out.pb = pb; out.mom = pb * A + md * ub; out.v = md / (rb * cda);
    if (outward) {
      const Tb = pb / (rb * R), h = mixA(yb, yf) * Tb + 0.5 * mixB(yb, yf) * Tb * Tb + R * Tb + 0.5 * ub * ub;
      out.md = md; out.H = md * h; out.mb = md * yb; out.mf = md * yf;
    } else { out.md = -md; out.H = -md * res.h; out.mb = -md * res.yb; out.mf = -md * res.yf; }
    return out;
  }
  /** 管 a の右端と管 b の左端を、広さ cda の弁をはさんでつなぐ。両側の特性線と、弁の抵抗 (広がりきったら抵抗なし、閉じれば等エントロピノズルの流量) を連立する */
  function joint(a, b, cda, oa, ob) {
    const i = a.n - 1, A = Math.min(a.Af[a.n], b.Af[0]), za = a.r[i] * a.c[i], zb = b.r[0] * b.c[0], pa = a.p[i] + za * a.u[i], pb = b.p[0] - zb * b.u[0], d = pa - pb, f = d >= 0, U = f ? a : b, j = f ? i : 0, r = U.r[j], hi = Math.max(pa, pb), lo = Math.max(0.05 * hi, Math.min(pa, pb));
    const y = hi - lo > 1e-3 * hi ? Math.sqrt(2 * r * (hi - lo)) / Math.max(orificeFlux(hi, U.T[j], U.g[j], mixR(U.yb[j], U.yf[j]), lo), 1e-9) : 1, s = A / Math.max(cda, 1e-9) * Math.min(3, Math.max(1, y)), k = 0.5 * r * Math.max(0, s * s - 1), Z = za + zb, v = 2 * Math.abs(d) / (Z + Math.sqrt(Z * Z + 4 * k * Math.abs(d))), u = f ? v : -v;
    const yb = U.yb[j], yf = U.yf[j], T = U.T[j], md = r * u * A, H = md * (mixA(yb, yf) * T + 0.5 * mixB(yb, yf) * T * T + mixR(yb, yf) * T + 0.5 * U.u[j] * U.u[j]), Pa = pa - za * u, Pb = pb + zb * u;
    oa.md = md; oa.H = H; oa.mb = md * yb; oa.mf = md * yf; oa.mom = Pa * a.Af[a.n] + md * u; oa.pb = Pa; ob.md = -md; ob.H = -H; ob.mb = -oa.mb; ob.mf = -oa.mf; ob.mom = Pb * b.Af[0] + md * u; ob.pb = Pb; ob.v = oa.v = u;
  }
  const newBC = () => ({ md: 0, H: 0, mb: 0, mf: 0, mom: 0, pb: PA, v: 0 });

  // ───────────────────────── 火炎形状 ─────────────────────────
  /** 天井中央を中心とする半径 r の半球を、半径 a・高さ h の円筒で切り取った体積と表面積 */
  function flameGeometry(r, a, h) {
    const z0 = r > a ? Math.sqrt(r * r - a * a) : 0, z1 = Math.min(h, r);
    if (z0 >= z1) return { V: PI * a * a * h, A: 0 };
    return { V: PI * (a * a * z0 + r * r * (z1 - z0) - (z1 ** 3 - z0 ** 3) / 3), A: 2 * PI * r * (z1 - z0) };
  }
  /** 円板の端から広がる火炎 (サイドバルブ): 半径 a の半円板の中心で点火したのと同じに扱う */
  function flameRadius(V, a, h) {
    let lo = 0, hi = Math.sqrt(a * a + h * h);
    for (let k = 0; k < 26; k++) { const m = 0.5 * (lo + hi); if (flameGeometry(m, a, h).V < V) lo = m; else hi = m; }
    return 0.5 * (lo + hi);
  }
  /** ガソリン層流燃焼速度 (Metghalchi-Keck / Heywood) */
  function laminarSpeed(phi, Tu, p, xr) {
    const s0 = 0.305 - 0.549 * (phi - 1.21) ** 2; if (s0 <= 0) return 0;
    const al = 2.18 - 0.8 * (phi - 1), be = -0.16 + 0.22 * (phi - 1);
    return Math.max(0, s0 * Math.pow(Tu / T0, al) * Math.pow(p / P0, be) * (1 - 2.06 * Math.pow(xr, 0.77)));
  }

/* 動弁の力学 (性能計算と粒のエンジンで共通)。
   * バルブ + ロッカーの換算質量を、カムとの接触 (部品のたわみを含む硬いばね、押すだけで引かない)、
   * スプリング、バルブ傘にかかるガスの圧力で動かす。着座では跳ね返る。
   * スプリングは質量のある節 VN 個に分けて解くので、巻き線の中を波が往復する。
   * カムの動きに含まれる振動と波の固有振動数が重なる回転数でサージングが起き、スプリング力が抜けるとジャンプにつながる。 */
  const TWIN = new Set(['DOHC', 'HIMECA', 'DOHC5']), KOHV = 3e6; // KOHV: OHV はプッシュロッドが縮み、ロッカーがしなるので、カムからバルブまでが柔らかい (一般的な大きさの仮定)
  const VN = 5, KC = 1e7, REST = 0.25; // 節の数、接触の硬さ N/m、着座の反発係数 (いずれも一般的な大きさの仮定)
  /** サイドバルブの燃焼室 (mm)。シリンダーの横にバルブ室が張り出し、弁はその床から上へ開く。ピストンの上のすき間は狭く、残りの容積がバルブ室になる。
     x0: 中心から外の壁まで、yw: クランク軸方向の半分の幅、xp: 弁の中心、yi/ye: 吸気弁・排気弁の軸方向の位置、A: 張り出しの面積、H: 高さ、V: 容積 m³ */
  function svGeom(P) {
    const R = P.bore / 2, xp = R + P.ivD / 2 + 5, x0 = xp + P.ivD / 2 + 4, yw = (P.ivD + P.evD + 10) / 2; let c = 0; for (let i = 0; i < 400; i++) c += Math.min(yw, Math.sqrt(R * R - ((i + 0.5) / 400 * R) ** 2)) * 2 * R / 400;
    const Ap = PI * R * R, A = x0 * 2 * yw - c, Vc = Ap * P.stroke / (P.cr - 1), H = Math.max(Math.max(P.ivLift, P.evLift) + 2, (Vc - Ap * SVGAP) / A); return { x0, yw, xp, yi: -yw + 3 + P.ivD / 2, ye: yw - 3 - P.evD / 2, A, H, V: Math.min(A * H, Vc - Ap) * 1e-9 };
  }
  /** サイドバルブの圧縮比の上限: 弁が天井に当たらない高さを残す */
  const svMaxCR = P => { const Ap = PI / 4 * P.bore * P.bore, g = svGeom({ ...P, cr: 5 }); return 1 + Ap * P.stroke / (Ap * SVGAP + g.A * (Math.max(P.ivLift, P.evLift) + 2)); };
  const SVGAP = 3.5; // 上死点でのピストンと天井のすき間 mm
  /** バルブの素材。中空の軸にナトリウムを入れたものは鋼より約15%軽く (資料で 10〜25%)、チタンは約41%軽い (同 40〜42%) */
  const VALVE_MAT = { steel: 1, na: 0.85, ti: 0.59 };
  /** 傘の形: [質量の倍率, 低リフト, 中リフト, 高リフトでの流れやすさ]。背面を絞った形は中リフトで約6%増え高リフトでは消える (流量試験の公表値)。チューリップは目安 */
  const VALVE_HEAD = { flat: [1, 1, 1, 1], tulip: [1.2, 0.98, 1, 1.02], back: [0.97, 1.04, 1.06, 0.99] };
  /** シートの仕上げ: 低・中・高リフトでの流れやすさ (3面カットが基準)。面を増やす効果は小さいという資料に合わせた目安で、実測値ではない */
  const SEAT = { a1: [0.90, 0.94, 0.97], a3: [1, 1, 1], a5: [1.02, 1.01, 1], rad: [1.04, 1.02, 1.01] };
  /** スプリング: m 質量、z 減衰、r リテーナーの質量 g、k 区間ごとの硬さの重み (バルブ側から)、mn 節ごとの質量の重み、lim 座面側の区間が密着する縮み (最大リフトに対する割合) */
  const SPRING = { single: { m: 1, z: 0.02, r: 0, k: [1, 1, 1, 1, 1, 1], mn: [1, 1, 1, 1, 1] }, dual: { m: 1.25, z: 0.07, r: 4, k: [1, 1, 1, 1, 1, 1], mn: [1, 1, 1, 1, 1] },
    bee: { m: 0.82, z: 0.02, r: -8, k: [1.5, 1.2, 1, 0.9, 0.8, 0.8], mn: [0.7, 0.85, 1.05, 1.15, 1.25] }, prog: { m: 1.03, z: 0.03, r: 0, k: [1.2, 1.2, 1.2, 1.1, 1, 0.6], mn: [0.9, 0.9, 0.95, 1.05, 1.2], lim: 0.16 } };
  /** 鋼のバルブ1本の質量 kg: 軸 + 傘の円板 + 傘の背面 */
  const valveKg = (D, len, stem) => 7.85e-6 * PI / 4 * (stem * stem * (len - 8) + D * D * 3.1);
  /** 動弁の部品から、計算に使う値をまとめる (k: 0 吸気、1 排気) */
  function valveTrain(P) {
    const s = SPRING[P.springType], K = P.spring * 1e3, st = TWIN.has(P.head) ? 6 : 7, ms = springMass(P.spring) * s.m, h = VALVE_HEAD[P.valveHead], sum = s.k.reduce((a, x) => a + 1 / x, 0), ks = s.k.map(x => x * sum * K), mt = s.mn.reduce((a, x) => a + x, 0), mn = s.mn.map(x => x / mt * ms * VN / (VN + 1));
    let a = 0; const fr = s.k.map(x => 1 - (a += 1 / x / sum)).slice(0, VN), kg = [[P.ivD, P.valveI], [P.evD, P.valveE]].map(([D, m]) => Math.max(0.008, valveKg(D, P.valveLen, st) * VALVE_MAT[m] * h[0])), kg0 = [P.ivD, P.evD].map(D => valveKg(D, 108, st));
    return { kc: P.head === 'OHV' ? KOHV : KC, ks, mn, fr, kg, lim: s.lim ? s.lim * Math.max(P.ivLift, P.evLift) / 1e3 : 0, m: kg.map((x, i) => Math.max(0.02, P.valveMass / 1e3 + x - kg0[i] + s.r / 1e3 - springMass(P.spring) / 3) + ms / (VN + 1) / 2), dmp: 2 * s.z * PI * Math.sqrt(K / ms) };
  }
  /** 傘とシートの形による流れやすさ。x: リフト/弁径 */
  const seatFlow = (P, x) => { const h = VALVE_HEAD[P.valveHead], s = SEAT[P.seat], f = (a, b, c) => x < 0.05 ? a : x < 0.15 ? a + (b - a) * (x - 0.05) / 0.1 : x < 0.22 ? b : x < 0.32 ? b + (c - b) * (x - 0.22) / 0.1 : c; return f(h[1], h[2], h[3]) * f(...s); };
  const newValve = () => ({ x: 0, v: 0, cam: 0, u: new Float64Array(VN), w: new Float64Array(VN), gap: 0, bounce: 0, surge: 0, fresh: true }); // fresh: まだカムに乗せていない
  /** スプリング1本の質量 kg。同じ寸法で線を太くして硬くすると、質量は硬さの平方根に比例する */
  const springMass = K => 0.045 * Math.sqrt(K / 28);
  /** 1つのバルブを dt 進める。vt, k: valveTrain の値と吸気/排気。cam: カムが決めるリフト m、Fg: ガスがバルブを開く向きに押す力 N。戻り値はカムがした仕事 J */
  function valveStep(s, cam, dt, P, Fg, vt = valveTrain(P), k = 0) {
    const { ks, mn, fr, lim, dmp, kc } = vt, mv = vt.m[k], k1 = ks[0], kE = ks[VN], u = s.u, w = s.w, dc = cam - s.cam; s.gap = s.bounce = s.surge = 0;
    if (Math.abs(dc) > 1e-3 || s.fresh) { s.fresh = false; s.cam = s.x = cam; s.v = 0; for (let j = 0; j < VN; j++) { u[j] = cam * fr[j]; w[j] = 0; } return 0; } // 設定が変わって不連続になったときは、静止の状態から始める
    if (cam <= 0 && s.cam <= 0 && s.x <= 0 && Fg < P.springPre) { let e = 0; for (let j = 0; j < VN; j++) e = Math.max(e, Math.abs(w[j]) * 1e-3, Math.abs(u[j])); if (e < 2e-6) { s.cam = cam; s.v = 0; return 0; } }
    const N = Math.max(1, Math.ceil(dt / 1.2e-5)), h = dt / N, vc = dc / dt, cc = 0.2 * Math.sqrt(kc * mv); let c = s.cam, x = s.x, v = s.v, W = 0; const top = Math.max(P.ivLift, P.evLift) / 1e3 + 0.003; // スプリングが縮み切る位置 (最大リフト + 3 mm)
    for (let q = 0; q < N; q++) {
      c += vc * h; const Fc = c > x && c > 0 ? Math.max(0, kc * (c - x) + cc * (vc - v)) : 0, a = (Fc + Fg - P.springPre - k1 * (x - u[0])) / mv; W += Fc * vc * h;
      if (x <= 0 && v <= 0 && a <= 0) { x = v = 0; } else { v += a * h; x += v * h; if (x < 0) { x = 0; v = v < -0.05 ? -REST * v : 0; } else if (x > top) { x = top; v = v > 0 ? -REST * v : v; } }
      for (let j = 0; j < VN; j++) w[j] += ((ks[j] * ((j ? u[j - 1] : x) - u[j]) - ks[j + 1] * (u[j] - (j < VN - 1 ? u[j + 1] : 0))) / mn[j] - dmp * w[j]) * h;
      if (lim && u[VN - 1] > lim) w[VN - 1] -= 10 * kE * (u[VN - 1] - lim) / mn[VN - 1] * h; // 不等ピッチ: 座面側の細かい巻きが密着すると、残りの巻きだけが働いて硬くなる
      for (let j = 0; j < VN; j++) { u[j] += w[j] * h; const q = x * fr[j], d = Math.abs(u[j] - (lim && x * fr[VN - 1] > lim ? lim + (q - x * fr[VN - 1]) * (x - lim) / (x - x * fr[VN - 1]) : q)); if (d > s.surge) s.surge = d; }
      if (c > 0) { if (x - c > s.gap) s.gap = x - c; } else if (x > s.bounce) s.bounce = x;
    }
    s.cam = cam; s.x = x; s.v = v; return W;
  }

  /* ターボ過給機。軸の回転は、タービンが排気から取り出した仕事とコンプレッサーが使う仕事の差で決まる。
   * コンプレッサーは「羽根の先の速さの2乗 × 流量で決まる係数」だけ圧力を上げ、その先の空気の列には慣性がある (Greitzer のモデル)。
   * 流量が減りすぎると圧力が保てず逆流し、サージングになる。係数は一般的な遠心式の大きさで、特定の製品の性能図ではない。 */
  /** インタークーラー。icPos: none / front 前置き (走行風が直接当たるが、管が長い) / top 上置き (管は短いが、ボンネットの穴からの弱い風と、エンジンで温まった空気で冷やす)。icCool: air 空冷 / water 水冷 (別の小さなラジエーターへ水で熱を運ぶ)。icVol: コアの容積 L。
   * V: 過給機からスロットルまでの容積 m³、a: 中の空気から金属への伝わりやすさ (× 流量^0.8)、b: 金属から外へ W/K、lt: 水から外気へ W/K (空冷は 0)、Ts: 冷やす側の温度 K、k: 圧力損失 Pa/(kg/s)²。係数は、純正の大きさの 5 L で約 65 % 冷え、0.08 bar ほど下がる目安 */
  function intercooler(P) {
    if (P.icPos === 'none') return { V: 0.0015, a: 0, b: 0, lt: 0, Ts: TA, k: 0.5e5 };
    const v = +P.icVol, top = P.icPos === 'top', water = P.icCool === 'water', w = Math.sqrt(Math.max(P.wind * (top ? 0.4 : 1), 8) / 100);
    return { V: ((top ? 1 : 3) + 0.4 * v) / 1e3 + (water ? -0.0005 : 0), a: 371 * v, b: (water ? 250 : 60 * w) * v, lt: water ? 90 * v * Math.sqrt(Math.max(P.wind, 20) / 100) : 0, Ts: TA + (top && !water ? bayHeat(15, P.wind) : 0), k: (top ? 0.6e5 : 1.5e5) + 7e5 / v };
  }
  /** 冷える割合 0〜1。m: 流量 kg/s */
  const icEta = (c, m) => { if (!(c.a > 0)) return 0; const q = Math.max(Math.abs(m), 1e-3), C = 1005 * q, e = 1 - Math.exp(-1 / (1 / (c.a * Math.pow(q, 0.8)) + 1 / c.b) / C); return c.lt > 0 ? e / (1 + e * C / c.lt) : e; };
  const WG0 = 0.4, WGP = 5; // ウェイストゲート: 設定圧ちょうどでの開き (ばねの初めの合わせ) と、1 kgf/cm² あたりの開き (目安)
  class Turbo {
    constructor(P) { this.P = P; this.w = 3000; this.md = 0.01; this.bv = new Volume(intercooler(P).V, PA, TA, 0, 0); this.wg = 0; this.wgI = WG0; this.ang = 0; this.surge = 0; this.eta = 0.5; }
    /** コンプレッサー: 流量係数 f での [等エントロピの圧力係数, 仕事係数] */
    static head(f) { const is = f < 0 ? 0.43 + 20 * f * f : f < 0.08 ? 0.58 - 0.15 * ((0.08 - f) / 0.08) ** 2 : 0.58 * (1 - Math.pow((f - 0.08) / 0.18, 2.5)); return [is, Math.max(0.35, 0.80 - Math.max(0, f))]; }
    /** dt 進める。Pt: タービンの仕事率 W、lag: 軸の慣性の倍率、pl: スロットルの後ろの圧力。戻り値は大気から入った [質量, エネルギー] */
    step(dt, Pt, lag, pl, s) {
      const P = this.P, D = P.turboD / 1e3, U = this.w * D / 2, A = PI / 4 * D * D, p0 = s ? s.p : PA, t0 = s ? s.T : TA, r0 = p0 / (RA * t0), b = this.bv, f = this.md / Math.max(r0 * U * A, 1e-6), [is, wk] = Turbo.head(f), cp = b.cp, ic = intercooler(P); if (b.V !== ic.V) { const x = ic.V / b.V; for (const k of ['m', 'mb', 'mf', 'U']) b[k] *= x; b.V = ic.V; }
      const pc = p0 * Math.pow(Math.max(0.05, 1 + is * U * U / (cp * t0)), 3.5); this.md += (pc - b.p - ic.k * this.md * Math.abs(this.md)) * 0.0025 * dt; if (this.md < -0.05) this.md = -0.05; if (this.md < -1e-3) this.surge = Math.min(1, this.surge + dt / 0.02); else this.surge *= Math.exp(-dt / 0.3);
      const Pc = Math.abs(this.md) * wk * U * U, Tc = t0 + wk * U * U / cp, Ti = Tc - icEta(ic, this.md) * (Tc - ic.Ts); this.Tc = Tc; this.Ti = Ti; this.eta = is / wk; let m = this.md * dt, E = m * (m > 0 ? b.a * Ti + 0.5 * b.b * Ti * Ti + b.R * Ti : b.h); b.m += m; b.U += E;
      // 吸気圧が低いのに過給圧が高いとき (アクセルを戻したとき) は、逃がし弁が開く
      const bo = Math.min(1, Math.max(0, (b.p - pl - 0.5e5) / 0.3e5)) * Math.min(1, Math.max(0, (b.p - PA) / 0.1e5)); if (bo > 0) { const q = bo * 4e-4 * orificeFlux(b.p, b.T, b.g, b.R, PA) * dt; b.m -= q; b.U -= q * b.h; m -= q; E -= q * b.h; } b.update();
      const J = 1.15e-5 * Math.pow(D / 0.05, 5) * lag, loss = 1.2e-8 * Math.pow(D / 0.05, 3) * this.w * this.w; // 羽根車2個と軸の慣性、軸受の摩擦
      this.w = Math.max(1000, this.w + (Pt - Pc - loss) / (J * this.w) * dt); this.w = Math.min(this.w, 560 / (D / 2)); this.ang = (this.ang + this.w * dt) % (2 * PI);
      // 排気の逃がし弁 (ウェイストゲート): 設定圧の少し手前からばねに負けて開き始め、設定圧との差が残る分はゆっくり直す。過給が立ち上がる途中では直しをためない (ためると、設定を大きく行き過ぎる)
      const e = (b.p - PA) / 98066.5 - P.boost; this.wgI = Math.min(1, Math.max(0, this.wgI + (e > -0.08 ? e : 0) * dt / (0.15 * lag + 0.01))); this.wg += (Math.min(1, Math.max(0, this.wgI + WGP * e)) - this.wg) * Math.min(1, dt / 0.02);
      return [m, E];
    }
    /** タービン: 圧力比と羽根の速さから、ガス 1 kg から取り出す仕事 J */
    work(p3, T3, g, cp, p4) { if (p3 <= p4) return 0; const is = cp * T3 * (1 - Math.pow(p4 / p3, (g - 1) / g)), x = this.w * this.P.turboD * 0.46e-3 / Math.sqrt(2 * Math.max(is, 1)); return is * Math.max(0.08, 0.72 * (1 - ((x - 0.68) / 0.68) ** 2)); }
    state() { return [this.w, this.md, this.bv.p, this.bv.T, this.wg, this.wgI]; }
    load(s) { this.w = s[0]; this.md = s[1]; this.bv.fill(s[2], s[3], 0, 0); this.wg = s[4]; this.wgI = s[5]; }
    get areaT() { return this.P.turbA * 1e-4; }
    get areaW() { return 6e-4 * this.wg * this.P.turbA / 6; }
  }

  /** 送風機 (走行風) が当たる管の、外側の熱の伝わりやすさ W/m²K。円柱に横から風が当たるときの Churchill-Bernstein の式。wind: 風速 km/h (管のまわりでは 8 割)、D: 管の太さ m。無風でも自然対流の 8 は残る */
  function skinH(wind, D) { const Re = 0.8 * wind / 3.6 * D / 1.6e-5; return Math.max(8, (0.3 + 0.483 * Math.sqrt(Re) * Math.pow(1 + Math.pow(Re / 282000, 0.625), 0.8)) * 0.026 / D); }
  /** 管の外側から逃げる熱 W/m²: 風とふく射 (酸化した鋼の 0.8) */
  const skinQ = (T, h) => h * (T - TA) + 0.8 * 5.67e-8 * (T ** 4 - TA ** 4);
  /** 触媒: 細い四角の通路が並ぶ円柱 (床下、フロントパイプの途中)。cat 1 = 400 セル/平方インチ、2 = スポーツ (200 セルの金属)。catV: 容積 L。
   *  x0, x1: フロントパイプの始まりからの位置 m、dh: 通路の太さ m、phi: 開いている割合、lam: 層流の摩擦 (28.4 μ/dh²) を管の流速あたりにした係数、z: 広がりと絞りの損失 (管の動圧に対する割合)、ga: 長さ 1 m あたりの通路の壁の面積 m² */
  const catGeom = P => { if (!+P.cat) return null; const [dh, phi] = +P.cat === 2 ? [1.65e-3, 0.85] : [1.1e-3, 0.75], L0 = P.fpL / 1e3, V = P.catV / 1e3, Lb = Math.min(0.5 * L0, 1.1 * Math.cbrt(4 * V / (PI * 1.1))), D = Math.sqrt(4 * V / (PI * Lb)), Af = PI / 4 * D * D, c = 0.45 * L0; return { x0: c - Lb / 2, x1: c + Lb / 2, L: Lb, D, dh, phi, lam: 28.4 / (dh * dh) * (PI / 4 * (P.fpD / 1e3) ** 2) / (Af * phi), z: 0.6, ga: 4 * phi / dh * Af }; };
  /** 触媒が燃え残りを燃やす割合。約 270 ℃ で半分 (目安) */
  const catConv = T => 0.97 / (1 + Math.exp(-(T - 543) / 18));
  /** 燃え残り (供給した燃料の 3 %) の熱。燃えたガス 1 kg あたり J */
  const CAT_Q = (1 - ETA_C) * LHV / (1 + AFR);
  /** 通路の壁との熱の伝わりやすさ W/m²K: 層流で Nu = 3。熱伝導率は粘度から (Pr 0.7) */
  const catH = (T, dh) => 3 * viscosity(T) * 1150 / 0.7 / dh;
  /** 排気ガスの組成 (燃焼ガスと燃料の割合) から空気過剰率 λ */
  const exLam = (yb, yf) => { const s = yb / (1 + AFR); return Math.min(9, (s * AFR + Math.max(0, 1 - yb - yf)) / (AFR * Math.max(1e-4, s + yf))); };
  /** ジルコニア式 O2 センサーの電圧 V: λ = 1 を境に、濃いと約 0.9、薄いと約 0.1 */
  const o2Volt = l => 0.1 + 0.8 / (1 + Math.exp(Math.max(-40, Math.min(40, (l - 1) / 0.004))));
  const O2_HOT = 620, O2_TAU = 0.05; // センサーが働き始める温度 K、反応の遅れ s (目安)
  /** 触媒より前のセンサーで λ を合わせる。ジルコニア式は濃いか薄いかしか分からないので、少しずつ薄く/濃くし続け、λ = 1 をまたいで行き来する。燃料は吸気管の壁に付いて遅れて入るので、またいだ瞬間に 1.2 % 戻し、あとはゆっくり動かす。far 回続けて同じ側なら大きくずれているので、速く直す。回数は1気筒の1回ごとに数えるので、気筒数 N が多くても直す速さが変わらないように 4/N を掛ける。o: {n: 最後にまたいでからの回数, s: 前の向き}。戻り値は補正の倍率 */
  const o2Step = (o2, l, o, far = 120, N = 4) => { const s = l > 1 ? 1 : -1; if (s !== o.s) { if (o.s) o.c = (o.c || 0) + 1; o.s = s; o.n = 0; } else o.n++; return Math.min(1.2, Math.max(0.8, o2 * (1 + s * (o.n > far * N / 4 ? 0.016 / N : o.n ? 0.002 / N : 0.012)))); };
  /** サイレンサーの部屋の壁との熱の伝わりやすさ W/m²K: 入口の噴流がかき混ぜる (急に広がる管の実験式の形、部屋の平均として 6 割) + 自然対流。m: 流量 kg/s、d: 入口の径 m、D: 部屋の径 m */
  const silH = (m, d, D, T) => { const mu = viscosity(T); return 0.1 * Math.pow(4 * Math.abs(m) / (PI * d * mu), 0.67) * mu * 1150 / 0.7 / D + 5; };
  /** 触媒の後ろの管の曲がり: フロントパイプは下へ 90° が1つ、リアピースは車軸をまたぐ山 (90° が2つ分) */
  const EXBEND = [1, 2];
  /** エンジンルームで温まった空気を吸う分の温度上昇 K。d: 80 km/h のときの値。風が強いほど熱気が流される (無風でも電動ファンなどで 30 km/h 相当は動く) */
  const bayHeat = (d, wind) => d * 110 / (wind + 30);
  /** 吸気管 (アルミ、厚さ 4 mm) の壁が、ヘッドから離れるほど冷える割合 1/m (フィンの式)。表面を風が冷やす */
  const finM = (wind, D) => Math.sqrt(skinH(wind, D) / (160 * 0.004));
  /** ブロックの素材: r 燃焼室から冷却側までの金属の熱抵抗 m²K/W (厚さ ÷ 熱伝導率)、rho 密度、v 体積の倍率 (弱い素材は厚くする)、lim 耐えられる筒内圧の目安 bar */
  const BLOCK = { iron: { r: 1.2e-4, rho: 7200, v: 1, lim: 140 }, al: { r: 0.83e-4, rho: 2700, v: 1.3, lim: 110 }, forged: { r: 0.44e-4, rho: 2700, v: 1.2, lim: 170 } };
  const HEAD_R = 0.53e-4, FILM_R = 1.25e-4; // アルミのヘッド 8 mm、冷却水との境目 (沸騰ぎみの強制対流)
  /** 冷却とオイルの状態。Tc: 冷却水 (空冷ではフィンの根元の金属) の温度、To: 油温、qh, ql: 燃焼室とシリンダーの壁に入る熱 W (ならした値)、fan: 電動ファンの動作 */
  class Heat {
    constructor(P) { this.Tc = P.cool.startsWith('air') ? 430 : 363; this.To = 368; this.qh = this.ql = 0; this.Th = 480; this.Tl = 400; this.fan = 0; this.first = true; this.warm = 0; }
    step(dt, e, Qh, Ql, wf) {
      const P = e.P, air = P.cool.startsWith('air'), k = Math.min(1, dt / 0.04), rpm = e.w * 9.5493; if (this.first) { this.qh = Qh / dt * 0.2; this.ql = Ql / dt * 0.2; this.first = false; } this.qh += (Qh / dt - this.qh) * k; this.ql += (Ql / dt - this.ql) * k;
      const wind = P.wind / 3.6, sz = e.Vd * e.N / 0.002, B = BLOCK[P.block]; let UA;
      if (air) { const v = Math.max(P.cool === 'airF' ? 14 * rpm / 3000 : 0, 0.8 * wind, 0.4); UA = (P.cool === 'airF' ? 26 : 22) * Math.pow(v, 0.6) * Math.pow(sz, 0.67); } // フィン: 風速の0.6乗
      else { if (this.Tc > 370) this.fan = 1; else if (this.Tc < 365) this.fan = 0; const v = Math.max(P.cool === 'waterC' ? 6 * rpm / 3000 : this.fan * 5, 0.3 * wind, 0.15); UA = 230 * Math.max(1, (P.facRev || 0) / 7000) * (P.turbo && P.icPos === 'front' ? 0.93 : 1) * Math.pow(v, 0.6) * Math.pow(sz, 0.67) * Math.min(1, Math.max(0.01, (this.Tc - 355) / 10)); } // ラジエーター。よく回すエンジンほど大きいものを積み、前置きインタークーラーの後ろでは少し冷えにくい (目安)。サーモスタットは 82〜92 ℃ で開く
      if (this.warm > 0 && !(e.starter > 0)) this.warm -= dt; const a = dt * (P.mode === 'fixed' || this.warm > 0 ? 1500 : 60), /* warm: 始動直後の数秒は暖機をさらに早め、すぐにその回転と負荷に合った温度にする */ oc = (P.oil === 'dry' ? 22 : 14) * sz * (1 + 0.01 * wind) + (+P.oilC ? 200 * sz * Math.pow(Math.max(P.wind, 20) / 100, 0.6) * Math.min(1, Math.max(0, (this.To - 363) / 15)) : 0), /* オイルクーラー (目安)。サーモスタットは 90〜105 ℃ で開く */ ow = 110 * sz; // 本来は数分かかる変化を早める
      this.Tc += (this.qh + this.ql + 0.3 * wf - UA * (this.Tc - TA) + ow * (this.To - this.Tc)) / (air ? 14e3 * sz : 40e3 * sz) * a; this.To += (0.2 * wf - oc * (this.To - TA) - ow * (this.To - this.Tc)) / (P.oil === 'dry' ? 14e3 * sz : 8e3 * sz) * a;
      this.Tc = Math.min(900, Math.max(TA, this.Tc)); this.To = Math.min(600, Math.max(TA, this.To));
      const f = air ? 0 : FILM_R, Al = PI * e.P.bore * e.S / 1e3 * e.N, q = 2 * e.Ap * e.N; this.Th += (this.Tc + 1.25 * this.qh / q * (HEAD_R + f) - this.Th) * k; this.Tl += (this.Tc + this.ql / Al * (B.r + f) - this.Tl) * k;
    }
  }
  /** 油圧 kgf/cm²: 回転とともに上がり、逃がし弁で頭打ち。ウェットサンプは横Gで油が片寄ると、吸い込み口が空気を吸う */
  const oilCover = P => P.oil === 'dry' ? 1 : Math.min(1, Math.max(0.1, 1 - (P.latG - 0.8) / 0.7));
  const oilPress = (P, w, To) => Math.min(5, 0.8 + w * 9.5493 / 1100 * Math.min(1.3, Math.pow(363 / Math.max(To, 300), 3))) * oilCover(P) * (w > 5 ? 1 : 0);
  /** 摩擦の倍率と、補機やオイルのかき混ぜによる増減 [倍, Pa]。w: 角速度、Vt: 排気量 m³ */
  /** エンジンの身震い: クランクを加速・減速させた力の反作用で、ゴムマウントに載った本体が反対に傾く。始動や停止では圧縮の周期がマウントの固有振動 (約 16 Hz) を通るので大きく揺れ、初爆では一気に傾く。
   * o: { roll 傾き rad, rollV, wb 前の回転 }。本体の慣性 (排気量 1 L あたり 4.5 kg·m²) とマウントの硬さと減衰は目安 */
  /** 走行負荷: 平地を走る乗用車 (1,100 kg、CdA 0.65 m²、駆動系の効率 0.92) の転がり抵抗 130 N (速度によらない) と空気抵抗 (速度の2乗) を、直結ギヤ (変速比 1.000 前後) でエンジンが受ける。上のギヤでは最高出力の回転まで回れない車種がある。
   *  rpm100: 100 km/h でのエンジンの回転 (ギヤ比とタイヤで決まる)。0 は排気量から決める (1.5 L で約 3,600 rpm)。load 1.6 = 平地。戻り値は T = a·clutch(w) + b·w² の a, b と、1 rad/s あたりの車速 r (m) */
  function roadK(P, Vt) { const w100 = P.rpm100 > 0 ? P.rpm100 * PI / 30 : 1.3 * Math.cbrt(13e3 / (1.6 * 0.22 * Vt)), r = 100 / 3.6 / w100, s = P.mode === 'load' ? P.load / 1.6 / 0.92 : 0; return { a: s * 130 * r, b: s * 0.5 * 1.2 * 0.65 * r * r * r, r }; }
  /** クラッチ: 900〜1,600 rpm の間でつながる (それより低い回転では車が止まっているとみなし、転がり抵抗を受けない) */
  const clutch = w => Math.min(1, Math.max(0, (Math.abs(w) - 94) / 74));
  const roadLoad = (P, Vt, w) => { const k = roadK(P, Vt); return k.a * clutch(w) + k.b * w * w; };
  function shake(o, w, Tl, dt, Ic, Vt) {
    const I = 4.5e3 * Vt, k = 32 * PI, dw = w - o.wb; if (Math.abs(dw) < 20) o.rollV -= Ic * dw / I; o.wb = w;
    o.rollV -= (Tl / I + k * k * o.roll + 0.24 * k * o.rollV) * dt; o.roll += o.rollV * dt;
  }
  function extraFriction(P, w, To, fan, Vt) { const k = frictionK(P, To, fan, Vt); return [k.mu, (k.q2 * w + k.q1) * w + (k.c3 * w * w * w + k.c0) / Math.max(w, 30) + 0.6e5 * Math.exp(-w / k.wm)]; }
  /** ピストンリングと軸受のこすれの倍率。low: 細く張りの弱いリングと樹脂コート、race: リング2本と細い軸受、鏡面のクランク。市販品と競技用で 1〜2 割減るという一般的な幅から選んだ目安 */
  const RINGS = { std: 1, low: 0.9, race: 0.8 };
  /** 上の式を、角速度 w の係数に分けたもの (GPU のクランクも同じ係数を使う) */
  function frictionK(P, To, fan, Vt) {
    const n = 9.5493 / 7000, mu = Math.min(2.5, Math.pow(Math.max(0.2, (To - 235) / 148), -0.55)), c = oilCover(P), dry = P.oil === 'dry' ? 1 : 0, g = Math.pow(Vt / 0.002, 0.67) * 4 * PI / Vt;
    return { mu: RINGS[P.rings || 'std'] * mu * (1 + 1.5 * (1 - c)), q2: -0.25e5 * n * n * dry, q1: 0.04e5 * n * dry, c3: ({ waterC: 500, airF: 700 }[P.cool] || 0) * (n * 7 / 3) ** 3 * g, c0: P.cool === 'waterE' ? 450 * fan * g : 0, wm: PI * 1500 / P.stroke }; // wm: 最後の項: ピストンが遅いと油膜が切れ、金属どうしがこすれて重くなる (止まる直前とセルで回すとき。大きさは目安)
  }
  /** ブロックの重さの目安 kg */
  const blockKg = P => BLOCK[P.block].rho * BLOCK[P.block].v * 0.0032 * ARR[P.arr].fire.length * PI / 4 * P.bore * P.bore * P.stroke * 1e-9 * 1e3;
  /** カムの駆動方式。k: カム軸から見たねじれの硬さ N·m/rad、z 減衰比、b 遊び (カム角 rad)、f 摩擦の増減 Pa (チェーンが基準)。いずれも一般的な大きさの目安 */
  const FSP = 0.075e5; // 摩擦のうちピストンの速さに比例する分 [Pa/(m/s)]。Chen-Flynn の 0.09e5 は動弁の損失を含むので、動弁の計算で別に出る分 (T社 1-N-NA で 0.015e5 ほど) を除く
  const CAMDRIVE = { belt: { k: 1300, z: 0.08, b: 0, f: -800 }, chain: { k: 4500, z: 0.06, b: 0.0006, f: 0 }, shaft: { k: 9000, z: 0.04, b: 0.0015, f: 1500 }, gear: { k: 40000, z: 0.04, b: 0.0008, f: 2200 } };
  /** ポートの内壁の仕上げ: ks 等価砂粒粗さ mm (ムーディー線図の粗さの目安。鋳肌は鋳鉄管の 0.25 mm)、ev 壁に付いた燃料の蒸発の速さの倍率 (粗いほど表面積が大きく速い。目安) */
  const FINISH = { cast: { ks: 0.25, ev: 1.15 }, prod: { ks: 0.08, ev: 1 }, paper: { ks: 0.02, ev: 0.9 }, mirror: { ks: 0.0015, ev: 0.75 } };
  /** 完全に粗い壁の摩擦係数 (Fanning、Nikuradse の式)。D, ks mm */
  const roughF = (D, ks) => 0.25 / (2 * Math.log10(3.71 * D / ks)) ** 2;
  /** 70° 曲がるポートの損失係数 (Weisbach の式)。b: 径 ÷ 曲げ半径 */
  const bendK = b => (0.131 + 1.847 * Math.pow(Math.min(b, 2) / 2, 3.5)) * 70 / 90 * Math.min(1, b / 0.15);
  const DEFAULTS = {
    arr: 'L4', bore: 86, stroke: 86, rod: 143, cr: 9.8,      // mm
    // SV (サイドバルブ): 弁もカムもブロックの中。弁はシリンダーの横で上向きに開く
    // OHV: カムはブロックの中。プッシュロッドとロッカーで、ヘッドの吸気1 + 排気1を動かす
    // SOHC: 1本のカム軸で吸排気を駆動、吸気1 + 排気1。DOHC / HIMECA (カム間を歯車でつなぐ): カム2本、吸気2 + 排気2
    head: 'SOHC', camAdvE: 0, vvt: 0, vvtMax: 40, vvtLow: 90,          // camAdvE: 排気カムの進角 (カム2本のとき)、vvt: 0 固定 / 1 吸気カムを連続可変 / 2 吸排気とも、vvtMax: 最大の進角 [deg]、vvtLow: 2000 rpm での進角 (最大に対する %)
    // 吸気: thrType single = タンクの手前に1個 / itb = 気筒ごと。shutter butterfly / slide (ギロチン)。sync: 気筒ごとの開度のずれ 0〜2。
    // tank 0: サージタンクなし (気筒別のときだけ)。fnL: 気筒別スロットルの手前の筒の長さ。air: エアクリーナー
    thrType: 'single', shutter: 'butterfly', sync: 0, tank: 1, fnL: 80, air: 'normal',
    // 燃料: efi = 各気筒の吸気管に噴射、carb = キャブレター。carbN: single 1個 / twin 2個で半分ずつ / each 気筒ごと。vent: ベンチュリー径 mm、mj, sj: メインとスローのジェット番手
    fuel: 'efi', carbN: 'each', vent: 32, mj: 130, sj: 50,
    ign: 'direct',                                         // 点火: points1 / points2 ポイント式 (接点1組 / 2組)、dist デスビ (トランジスタ式)、cdi、direct ダイレクトイグニッション
    // ECU: normal 純正 / sub サブコン (純正の信号に割り込んで噴射量 scFuel % と点火時期 scIgn ° をずらす) / racing 全部を書き換えられる汎用 ECU。
    // fac〜: 純正 ECU が前提にしている値 (0 = 今の値と同じ)。純正はインジェクターを替えられたことを知らない
    gasket: 'std',
    // 空気の量の測り方: map = 吸気圧センサー (圧力 × 吸い込む割合の表で見積もる)、maf = ホットワイヤー式エアフロ (通った空気を直接測る)。mafMax: エアフロが測れる上限 g/s。レーシングはエアフロを外して map で動かす。fuelMap: 燃料マップの番号 1 (純正)〜10 (フルチューン)
    afs: 'map', mafMax: 200, fuelMap: 1,
    maps: null, learn: true,                               // ECU のマップ {ve, ign, lam} (なければ空気の量を正しく知っている理想の ECU)、learn: レーシングで走りながらマップを直す
    ecu: 'normal', scFuel: 0, scIgn: 0, facRev: 0, facInj: 0, facLam: 0, facBoost: 0,
    diStart: 430, diP: 120,                                // fuel 'di' = 直噴: 噴射開始 [deg]、燃圧 kgf/cm²
    ivD: 44, evD: 37, ivLift: 11, evLift: 10.5,
    ivo: 22, ivc: 62, evo: 60, evc: 22, camAdv: 0,         // 0リフト時期 [deg]。camAdv は軸全体の進角 (吸排気が一緒に動く)
    block: 'iron', cool: 'waterE', wind: 100, oil: 'wet', oilC: 0, latG: 0, // ブロック iron 鋳鉄 / al アルミ鋳物 (鋳鉄ライナー) / forged 鍛造アルミ (めっき)。冷却 airN 空冷自然 / airF 空冷ファン / waterC 水冷クランクファン / waterE 水冷電動ファン。wind 走行風 km/h。oil wet / dry、latG 横G
    camDrive: 'chain',                                     // カムの駆動: belt / chain / shaft (傘歯車と縦軸) / gear (歯車の列)
    spring: 28, springPre: 260, valveMass: 110,            // N/mm, N, g (ロッカー等の換算質量込み。長さ 108 mm・平らな傘・鋼のバルブのとき)
    valveI: 'steel', valveE: 'steel', valveLen: 108, valveHead: 'flat', seat: 'a3', springType: 'single', // バルブの素材 (steel, na, ti)、長さ mm、傘の形、シートの仕上げ、スプリングの形式
    thrD: 60, plenum: 3, inL: 350, inD: 42,                // スロットル径, サージタンク L, 吸気管
    injFlow: 330, injStart: 300, lambda: 0.9,              // cc/min, 噴射開始 [deg], 目標λ
    // ヘッドの中のポート: R 径 (管の径の %)、L 長さ mm、B 曲げ率 (径 ÷ 曲げ半径)、F 内壁の仕上げ。吸気管長と枝管の長さは、標準の長さのポートを含めた値
    ipR: 100, ipL: 80, ipB: 0.5, ipF: 'prod', epR: 100, epL: 70, epB: 0.5, epF: 'prod',
    exType: '4-1', exL: 550, exD: 40, exUneven: 0, secL: 350, secD: 44, // エキマニ (等長からのばらつき %)
    fpL: 1200, fpD: 50, rpL: 1000, rpD: 50,                // フロントパイプ, リアピース
    silV: 9, silN: 2, tailD: 45,                           // サイレンサー容積 L, 室数 (0 = 直管), 出口径
    o2s: 1, egt: 1,                                        // O2 センサー、排気温センサー: 0 なし / 1 あり
    cat: 0, catV: 1.2,                                     // 触媒: 0 なし / 1 純正 400 セル / 2 スポーツ 200 セル、容積 L
    turbo: 0, turboD: 54, turbA: 6, boost: 0.6, icPos: 'front', icCool: 'air', icVol: 5, // ターボ: コンプレッサーの羽根の外径 mm、タービンのノズル面積 cm²、過給圧 kgf/cm²、インタークーラーの効率 %
    throttle: 100, autoSpark: true, spark: 20, octane: 95,
    mode: 'fixed', rpm: 3000, load: 1, rpm100: 0, portK: 1, vortex: 0,                     // fixed: 回転数を保持 (性能曲線用) / load: 走行負荷とつり合う / racing: 無負荷
    inertia: 0.16, fw: 'std', rings: 'std', ramV: 300, alt: 0, tamb: 25, idleRpm: 900, revLimit: 7500, // 回転部の慣性 kg·m² (フライホイールとクラッチを含む)、fw: その種類
    combustion: true, dx: 25,
  };
  const HOT = new Set(['rpm100', 'o2s', 'egt', 'maps', 'afs', 'mafMax', 'fuelMap', 'learn', 'gasket', 'ecu', 'scFuel', 'scIgn', 'facRev', 'facInj', 'facLam', 'facBoost', 'throttle', 'autoSpark', 'spark', 'octane', 'mode', 'rpm', 'load', 'inertia', 'fw', 'rings', 'ramV', 'alt', 'tamb', 'idleRpm', 'revLimit', 'combustion', 'lambda', 'injFlow', 'injStart',
    'ivo', 'ivc', 'evo', 'evc', 'camAdv', 'camAdvE', 'vvt', 'vvtMax', 'vvtLow', 'ivLift', 'evLift', 'ivD', 'evD', 'camDrive', 'block', 'cool', 'wind', 'oil', 'oilC', 'latG', 'spring', 'springPre', 'valveMass', 'valveI', 'valveE', 'valveLen', 'valveHead', 'seat', 'portK', 'vortex', 'springType', 'turboD', 'turbA', 'boost', 'icPos', 'icCool', 'icVol', 'shutter', 'sync', 'vent', 'mj', 'sj', 'diStart', 'diP', 'ign']); // 計算を作り直さずに変えられる項目
  /** ECU が実際に作る混合気の λ。純正とサブコンは、開弁時間を純正インジェクターの流量で計算するので、流量を変えた分だけずれる。
      低回転の軽負荷では O2 センサーの補正が ±20 % まで直す (サブコンでずらした分も打ち消す)。全開では補正が働かない */
  function ecuLambda(P, rpm, map) {
    if (P.ecu === 'racing' || P.fuel === 'carb') return P.lambda;
    const r = (P.facInj ? P.injFlow / P.facInj : 1) * (P.ecu === 'sub' ? 1 + P.scFuel / 100 : 1), k = o2Loop(rpm, map), fb = Math.min(1.2, Math.max(0.8, 1 / r));
    return P.lambda / (r * (1 + (fb - 1) * k));
  }
  /** 点火時期を ECU が決められるか (機械式の進角やキャブ車では決められない) */
  const ecuTunes = P => !P.maps && P.ecu === 'racing' && P.fuel !== 'carb' && P.autoSpark && !mechanical(P);
  /* ECU のマップ: 回転 × 負荷 (吸気圧 ÷ 大気圧) の表。間は4つのマスから内挿し、端の外は端の値を使う。
     ve: 吸い込む割合 (その吸気圧と 25 ℃ の空気で行程容積が満ちたとき 1)、ign: 点火時期 [上死点前 °]、lam: 狙いの λ。並びは 負荷の段 × 回転 */
  const MAP_R = [800, 1500, 2000, 3000, 4000, 5000, 6000, 7000, 8000, 10000], MAP_L = [0.25, 0.4, 0.6, 0.8, 0.9, 1.05, 1.5, 2, 2.6], MAP_N = MAP_R.length * MAP_L.length;
  const axisAt = (ax, x) => { let i = 0; while (i < ax.length - 2 && ax[i + 1] < x) i++; return [i, Math.min(1, Math.max(0, (x - ax[i]) / (ax[i + 1] - ax[i])))]; };
  /** 今の回転と負荷を囲む4つのマスと重み [[番号, 重み] × 4] */
  const mapCells = (rpm, load) => { const [i, f] = axisAt(MAP_R, rpm), [j, g] = axisAt(MAP_L, load), W = MAP_R.length, k = j * W + i; return [[k, (1 - f) * (1 - g)], [k + 1, f * (1 - g)], [k + W, (1 - f) * g], [k + W + 1, f * g]]; };
  const mapAt = (m, rpm, load) => { let s = 0; for (const [k, w] of mapCells(rpm, load)) s += m[k] * w; return s; };
  const mapOf = f => MAP_L.flatMap(l => MAP_R.map(r => f(r, l)));
  /** 点火マップの初期値。ポイント式は遠心と負圧の進角機構を同じ表にしたもの */
  const ignMap = P => mapOf((r, l) => mechanical(P) ? governor(r, l) : mapLerp(SPARK_MAP, r) + 22 * Math.max(0, 0.9 - l) - 13 * Math.max(0, l - 1.05));
  /** 可変バルブタイミングの目標のマップ [進角 °] */
  const vvtMap = P => mapOf((r, l) => TWIN.has(P.head) && P.vvt ? P.vvtMax * mapLerp([[1000, 0], [2000, P.vvtLow / 100], [4500, 1], [6000, 0.6], [7500, 0.15]], r) * Math.min(1, Math.max(0, (l - 0.4) / 0.45)) : 0);
  const governor = (r, l) => 8 + 20 * Math.min(1, Math.max(0, (r - 1000) / 2200)) + 12 * Math.min(1, Math.max(0, (0.8 - l) / 0.4)) * (r > 1300 ? 1 : 0);
  /** λ マップの初期値: 高負荷は出力を狙って濃く、巡航の範囲は理論空燃比 */
  const lamMap = lam => mapOf((r, l) => l >= 0.9 ? lam : lam < 1 && r > 1200 && r < 5500 ? 1 : l >= 0.8 ? lam : Math.max(lam, 0.95));
  /** 燃料マップ 1〜10 の初めの中身。1 は純正。番号が大きいほど強いカム向けで、弁の重なりのために吸い込みにくい低中回転を減らし、高回転をわずかに増やす (T社 4-A-NA と T社 1-N-NA に作用角の大きいカムを入れて測った、純正マップとのずれから決めた形) */
  const FMAP = [[800, 0.55], [1500, 0.58], [2000, 0.65], [3000, 0.74], [4000, 0.76], [5000, 0.84], [6000, 0.96], [7000, 1.04], [8000, 1.03]];
  const fuelStage = (ve, n) => ve.map((v, i) => v * (1 + (mapLerp(FMAP, MAP_R[i % MAP_R.length]) - 1) * (n - 1) / 9));
  /** エアフロで空気を測っているか。レーシングとキャブは使わない。箱も筒もないファンネルには付けられない */
  const usesMaf = P => P.afs === 'maf' && P.ecu !== 'racing' && P.fuel !== 'carb' && P.air !== 'funnel';
  const ecuIgn = P => P.ecu === 'sub' && P.fuel !== 'carb' && !mechanical(P) ? P.scIgn : 0;
  /** O2 センサーの補正が働く割合 (低回転の軽負荷だけ) */
  const o2Loop = (rpm, map) => Math.min(1, Math.max(0, (0.85 - map / P0) / 0.1)) * Math.min(1, Math.max(0, (4200 - rpm) / 400));
  /** 上限で燃料を切ってから戻すまでの回転の幅 */
  /** 減速中にアイドルの空気弁を開けておく量 (ダッシュポット)。全部閉じると吸気圧が下がりすぎ、噴射を戻したときに混合気が乱れる。噴射を戻したら、すぐ普通のアイドル制御に戻す (開けたままだと回転が上がってしまう)。純正とサブコンだけ。開き 0.3 と回転の幅は目安 */
  const dashpot = (P, rpm) => P.ecu === 'racing' || P.fuel === 'carb' ? 0 : 0.3 * Math.min(1, Math.max(0, (rpm - P.idleRpm - 100) / 700));
  /* アイドルの空気の、その場の増減: 目標とのずれ (P) と、落ちていく速さ (D)。サージタンクを満たすまで遅れるので、落ち始めたら先に足す */
  const IDLE = { P: 3e-4, D: 6e-4, retard: 12, floor: 0.5, start: 0.2, min: 0.1, down: 6e-5, up: 2e-4, back: 3, rich: 0.8 }; // アイドル制御の係数 (目安。市販車のプリセットが、始動・空ぶかしの後に止まらず揺れずに落ち着く値)
  const idleP = (P, rpm, D) => { const e = P.idleRpm - rpm; return P.ecu === 'racing' ? e * 8e-4 : e * IDLE.P - D * IDLE.D; };
  const revHyst = P => P.ecu === 'racing' ? 20 : 150, revSpark = P => P.fuel === 'carb' || P.ecu === 'racing'; // revSpark: 競技用 ECU は、回りすぎを点火で切る。次の爆発から効くので、行き過ぎが小さく、切れ方が細かい。噴射を切る純正は、吸い込んだ燃料が燃え切るまで遅れる
  /** 純正 ECU のブーストカット: 過給圧が純正の設定を 0.25 kgf/cm² 超えたら、下がるまで燃料を切る。b: 過給圧 Pa、was: いま切っているか */
  const boostCut = (P, b, was) => P.ecu === 'normal' && P.turbo > 0 && P.fuel !== 'carb' && P.facBoost > 0 && b / 98066.5 > P.facBoost + (was ? 0.1 : 0.25);
  /** ヘッドガスケット。lim: 押さえきれなくなる筒内圧 bar (目安)。std 純正 / metal 強化メタル (多層鋼板) / ring ワイヤーリング入り。冷却水が 110 ℃ を超えるとヘッドが歪み、1 ℃ につき 1 % 弱くなる */
  const GASKET = { std: 85, metal: 120, ring: 160 }, gasketLim = (P, Tc) => GASKET[P.gasket] * Math.max(0.3, 1 - 0.01 * Math.max(0, Tc - 383)), GK_AREA = 15e-6; // 抜けた所のすき間 m² (目安)
  const TOPO = new Set(['head', 'arr', 'exType', 'silN', 'turbo', 'dx', 'thrType', 'tank', 'air', 'fuel', 'carbN']); // 変えると部品の数や組み合わせが変わる項目。ほかの寸法は、計算中の状態を引き継いだまま変えられる
  /* 気筒の並べ方。気筒 i は、クランク角 fire[i] で点火し、シリンダーは真上から回転の向きへ beta[i] ° 傾く。クランクピンの角度は beta - fire で決まる。
     mir: 傾いた向きに対して吸気側を裏返す (-1) か。row: 前から何列目か。grp: 排気を先に束ねる組。deck: クランクの番号 (H型は2本) */
  const FOUR = [0, 540, 180, 360], SIX = [0, 480, 240, 600, 120, 360], FIVE = [0, 144, 576, 288, 432]; // 列の順に、点火する角度: 1-3-4-2、1-5-3-6-2-4、1-2-4-5-3
  const line = f => ({ fire: f, beta: f.map(() => 0), row: f.map((_, i) => i) }), vee = (f, d, b0, b1) => { const n = f.length * 2, at = i => f[i >> 1] + (i & 1 ? d : 0); return { fire: Array.from({ length: n }, (_, i) => at(i) % 720), beta: Array.from({ length: n }, (_, i) => i & 1 ? b1 : b0), row: Array.from({ length: n }, (_, i) => i >> 1), banks: 2 }; };
  const radial = n => { const b = Array.from({ length: n }, (_, i) => 360 / n * i); return { fire: b.map((x, i) => x + (i & 1 ? 360 : 0)), beta: b, row: b.map(() => 0), radial: true }; }; // 1つ飛ばしに点火する
  const ARR = {
    L1: line([0]), L3: line([0, 480, 240]), L4: line(FOUR), L6: line(SIX),
    V6: { ...vee([0, 240, 480], 120, -30, 30) }, V8: { fire: [0, 630, 270, 180, 450, 360, 540, 90], beta: [45, -45, 45, -45, 45, -45, 45, -45], row: [0, 0, 1, 1, 2, 2, 3, 3], banks: 2 }, V8F: vee(FOUR, 90, -45, 45),
    F4: vee([0, 180], 360, -90, 90), F6: { fire: [0, 240, 480, 360, 600, 120], beta: [-90, -90, -90, 90, 90, 90], row: [0, 1, 2, 0, 1, 2], banks: 2 },
    V10: vee(FIVE, 72, -36, 36), V12: vee(SIX, 60, -30, 30),
    H16: { fire: Array.from({ length: 16 }, (_, i) => (FOUR[i >> 2] + [0, 90, 45, 135][i & 3]) % 720), beta: Array.from({ length: 16 }, (_, i) => i & 1 ? 90 : -90), row: Array.from({ length: 16 }, (_, i) => i >> 2), banks: 4 },
    R7: radial(7), R9: radial(9) };
  const UNEVEN = [1, -1, -0.6, 0.6], KNUCKLE = 1.6; // 不等長のときの気筒ごとのずれ。KNUCKLE: 星形の主コンロッドに副コンロッドをつなぐ穴の位置 (クランクピン径に対する倍率、目安)
  /** 並べ方と集合方式から、気筒ごとの値をまとめる。grp: 排気の組、ng: 組の数 (0 なら全部を1か所に集める)、gs: 組の中の [最初の気筒, 間隔, 数] */
  function arrange(P) {
    const A = ARR[P.arr], N = A.fire.length, two = P.exType === '4-2-1', side = P.arr[0] === 'F', deck = A.beta.map((_, i) => P.arr === 'H16' ? i >> 1 & 1 : 0);
    const ng = A.radial || N < 4 ? 0 : A.banks ? (side && !two ? 0 : A.banks) : two ? 2 : 0, gs = !ng ? [[0, 1, N]] : P.arr === 'L4' ? [[0, 3, 2], [1, 1, 2]] : P.arr === 'L6' || P.arr === 'F6' ? [[0, 1, 3], [3, 1, 3]] : Array.from({ length: ng }, (_, k) => [k, ng, N / ng]), grp = new Array(N).fill(0); gs.forEach(([a, s, n], k) => { for (let j = 0; j < n; j++) grp[a + j * s] = k; });
    const rows = Math.max(...A.row) + 1; return { N, off: A.fire.map(f => (720 - f) % 720), beta: A.beta, row: A.row, rows, deck, mir: A.beta.map((b, i) => A.radial || !b ? 1 : (b > 0 ? 1 : -1) * (deck[i] ? -1 : 1)), banks: A.banks || 1, radial: !!A.radial, ng, gs, grp, tank: A.row.map((r, i) => P.arr === 'H16' ? deck[i] : r >= rows / 2 ? 1 : 0) };
  }
  const TRACES = ['p', 'V', 'T', 'Tu', 'Tb', 'xb', 'pi', 'pe', 'mi', 'me', 'li', 'le', 'ci', 'ce', 'rf', 'q', 'inj', 'Q', 'tq'];
  /** 筒内の渦。吸気弁が2本以上ならタンブル (縦の渦)、1本ならスワール (横の渦)。s: 渦の強さの設定。返り値 [慣性モーメント m² (質量 1 kg あたり), 弱まる速さ 1/s を求める関数] に使う値
   *  タンブルは、乱れの粘性 (渦の長さを通路の幅の 7 % とする目安から 0.094 u' L) でかき混ぜられて弱まる。すき間が狭いほど速く崩れ、失った勢いは乱れになる。スワールは、上下の面と筒の壁の摩擦で弱まる */
  const VORTEX = [0.07, 0.62], VORTEX_CD = 0.08; // 噴流の角運動量のうち渦になる割合 [スワール, タンブル] (設定 1 で、吸気弁が閉じたときの渦の速さがクランクの約 1 倍になる値)、設定 1 あたり減る弁の流量 (目安)
  const vortexI = (tum, B, h) => tum ? (B * B + h * h) / 16 : B * B / 8;
  const vortexDecay = (tum, w, B, h, up, Lt, nu) => tum ? 0.094 * up * Lt * PI * PI * (1 / (B * B) + 1 / (h * h)) : 0.1 * Math.pow(Math.max(w * B * B / 4 / nu, 1e3), -0.2) * w * (1 + 0.2 * B / h);
  const RHO_FUEL = 745, HFG = 350e3, FILM_X = 0.35, FILM_TAU = 0.10, WET_TAU = 3e-3; // WET_TAU: 液滴のまま筒内へ入ったガソリンが蒸発する時定数 s (目安)
  /** 空気に混ざったガソリンのうち、気体になれる割合。沸点 30〜180 ℃ の6成分の蒸気圧から求めた釣り合い (空燃比 13) を直線で近似した。寒いほど、圧力が高いほど、重い成分が液体のまま残る。圧力の分は、同じ割合になる1気圧での温度に直して扱う */
  const vapFrac = (T, p) => Math.min(1, Math.max(0.04, 0.31 + 0.0145 * (1 / (1 / T + Math.log(p / P0) / 3905) - 243)));
  const mapLerp = (t, x) => { let i = 1; while (i < t.length - 1 && t[i][0] < x) i++; const [a, b] = [t[i - 1], t[i]], k = Math.min(1, Math.max(0, (x - a[0]) / (b[0] - a[0]))); return a[1] + (b[1] - a[1]) * k; };
  const SPARK_MAP = [[800, 6], [1500, 8], [2000, 12], [3000, 19], [4000, 23], [5000, 27], [6000, 32], [7000, 37], [8000, 41]];

  /* エアクリーナー (排気量 2 L のときの値。排気量に比例して大きくする): 箱の容積 L、吸い込み口の径 mm と長さ mm、空気 0.12 kg/s での圧力の低下 kPa、エンジンルームの熱で上がる吸気温度 K。
   * 箱の空気がばね、吸い込み口の空気がおもりになって共鳴する。数値は一般的な大きさの目安で、実測した製品の値ではない */
  const AIRBOX = { normal: [6, 55, 350, 2.0, 5], sport: [6, 65, 300, 1.1, 5], cone: [1.8, 85, 60, 0.7, 18], sponge: [0.9, 75, 40, 0.9, 18], funnel: [0, 0, 0, 0, 18], ram: [20, 110, 400, 0.25, 2] };
  /** インダクションボックスの前向きの口が受ける、走行風の動圧 Pa。口と広がりで失わずに圧力へ戻る割合 0.8 は目安。300 km/h で約 3.3 kPa。風の速さは、直結ギヤのレブリミットで想定車速 (ramV) に達するとして、回転に比例させる。始動のときは車が止まっているので 0 */
  const ramP = (P, w) => P.air === 'ram' ? 0.8 * 0.5 * PA / (RA * TA) * (P.ramV / 3.6 * Math.min(1, Math.abs(w) / (P.revLimit * PI / 30))) ** 2 : 0;
  /** 箱の壁やフィルターを通して外へ漏れる、エンジン側の脈動の割合。樹脂の箱はおよそ -18 dB、むき出しのフィルターはほぼ素通し (目安) */
  const LEAK = { normal: 0.12, sport: 0.15, cone: 0.5, sponge: 0.6, funnel: 1, ram: 0.12 };
  const SYNC = [0, 0.4, 1.6], SYNC_AT = [0.8, -1, 0.5, -0.3, 1, -0.7, 0.2, -0.9, 0.6, -0.5, 0.9, -0.2, 0.4, -0.8, 0.1, -0.6]; // 同調のずれ: スロットル開度 % の幅と、気筒ごとの向き
  /* 点火装置。コイルに電流をためられる時間が、点火の間隔 (回転数と、コイル1個が受け持つ気筒の数) で決まる。
   * dwell: 間隔のうち電流を流せる割合、R: 抵抗 Ω、L: コイル H、Im: 電流の上限 A、eta: 火花に出る割合、sc: 点火時期のばらつき °(標準偏差)、dur: 放電の長さ ms、bounce: 接点が跳ね始める毎秒の点火回数。数値は一般的な大きさ */
  const IGN = {
    points1: { dwell: 0.56, R: 3.2, L: 8e-3, Im: 4, eta: 0.55, sc: 0.9, dur: 1.4, bounce: 210, name: 'ポイント式 シングル' }, points2: { dwell: 0.8, R: 3.2, L: 8e-3, Im: 4, eta: 0.55, sc: 0.7, dur: 1.4, bounce: 260, name: 'ポイント式 ツイン' },
    dist: { dwell: 0.78, R: 0.9, L: 4.5e-3, Im: 6.5, eta: 0.55, sc: 0.4, dur: 1.4, name: 'デスビ' }, cdi: { cap: 0.045, sc: 0.3, dur: 0.15, name: 'CDI' }, direct: { max: 3.5e-3, R: 0.6, L: 3e-3, Im: 8, eta: 0.7, sc: 0, dur: 1.5, name: 'ダイレクトイグニッション' } };
  /** 火花のエネルギー J。N: 気筒数 */
  function sparkEnergy(P, rpm, N) {
    const G = IGN[P.ign]; if (G.cap) return G.cap; const f = rpm / 120 * (P.ign === 'direct' ? 1 : N); let t = P.ign === 'direct' ? Math.min(G.max, 0.8 / f) : G.dwell / f; // direct: 気筒ごとにコイルがある
    if (G.bounce && f > G.bounce) t *= Math.max(0.15, 1 - 1.6 * (f / G.bounce - 1)); const I = Math.min(G.Im, 13.5 / G.R * (1 - Math.exp(-t * G.R / G.L))); return G.eta * 0.5 * G.L * I * I;
  }
  /** 火がつくか。E: 火花のエネルギー J、lam: 空気過剰率、xr: 残留ガスの割合、p: 点火時の圧力 Pa、r: 0〜1 の乱数。圧力が高いほど火花を飛ばす電圧が要り、薄いほど・残留ガスが多いほどエネルギーが要る */
  function sparkOK(P, E, lam, xr, p, r) {
    if (Math.sqrt(2 * E / 60e-12) < (4 + 0.95 * p / 1e5) * 1e3) return false; const d = Math.abs(lam - 0.9) / (lam > 0.9 ? 0.45 : 0.4) + Math.max(0, xr - 0.08) / 0.2, need = 3e-3 * Math.exp(2.2 * d) * (IGN[P.ign].dur < 0.5 ? 1 + 1.5 * d : 1); return E * (0.7 + 0.6 * r) > need;
  }
  const mechanical = P => P.ign === 'points1' || P.ign === 'points2'; // 進角が遠心と負圧の機構で決まり、ノックを検知できない
  /** キャブレター1個から出る燃料 kg/s。m: 通る空気 kg/s、vac: スロットルの後ろの負圧 Pa、At: スロットルの開口 m²。
   * メイン: ベンチュリーで速くなった空気の負圧 (二重ベンチュリーで約4倍に強まる) が、メインジェットの穴を通して燃料を吸い出す。スロー: スロットルの後ろの負圧が、スロージェットと、弁が開くにつれて現れる小さな穴を直列に通して吸い出す */
  const carbMain = P => [4.2 / (2 * 1.17 * (0.9 * PI / 4 * (P.vent / 1e3) ** 2) ** 2), 0.8 * PI / 4 * (P.mj / 1e5) ** 2 * Math.sqrt(2 * RHO_FUEL)]; // [負圧 / 流量², メインジェットの流量 / √負圧]
  function carbFuel(P, m, vac, At) {
    const [Ks, Kj] = carbMain(P), sig = Ks * m * m, jet = d => 0.8 * PI / 4 * (d / 1e5) ** 2, js = jet(P.sj), slot = 0.0224 * At, As = js * slot / Math.sqrt(js * js + slot * slot); // 番手 = 穴の径 1/100 mm
    return Kj * Math.sqrt(Math.max(0, sig - 60)) + As * Math.sqrt(2 * RHO_FUEL * 0.02 * Math.min(0.25 * P0, Math.max(0, vac)));
  }
  /** 1気筒: ピストン、動弁、筒内ガス、インジェクター */
  class Cylinder {
    constructor(e, i, off) {
      this.e = e; this.i = i; this.off = off; this.th = (540 + off) % 720;
      this.g = new Volume(e.volume(this.th, i), PA, 350, 0, 0);
      this.pin = e.pin[i]; this.pex = e.pex[i];
      this.bcU = newBC(); this.bcI = newBC(); this.bcE = newBC(); this.bcO = newBC(); this.bcF = newBC(); this.bcG = newBC();
      this.vi = newValve(); this.ve = newValve(); this.bent = [0, 0]; this.gk = 0; // gk: ガスケットの傷み (1 で抜ける)。bent: 曲がった弁が閉じきらずに残る隙間 m (吸気、排気)
      this.K = 0; this.k = 1e-4; this.J = this.vr = 0; /* 渦の角運動量 kg·m²/s と、外周の速さ m/s */ this.flame = null; this.knockI = 0; this.Tu = this.Tb = 350; this.xb = 0; this.rf = 0;
      this.ref = { p: PA, V: this.g.V, T: 350 }; this.pmaxPrev = 40e5; this.torque = 0;
      this.film = 0; this.liq = 0; this.wet = this.wetS = 0; /* 筒内に残る、まだ蒸発していない液滴 kg と、吸気に混ざる燃料のうち液滴の割合 */ this.sig = 0; this.injLeft = 0; this.injOn = false; this.airLast = 0; this.pplLast = PA; this.knockRet = 0;
      this.lastDeg = Math.floor(this.th); this.stats = null; this.last = null; this.trace = this.newTrace(); this.reset();
    }
    newTrace() { const o = {}; for (const k of TRACES) o[k] = new Float32Array(720).fill(NaN); return o; }
    reset() { this.acc = { Wg: 0, Wp: 0, pmax: 0, thp: 0, mair: 0, mfuel: 0, Q: 0, mex: 0, mTex: 0, Tbmax: 0, qf: 0, t: 0, ca10: NaN, ca50: NaN, ca90: NaN, knock: 0, xr: NaN, lam: NaN, up: NaN, spark: NaN, tInj: 0, jump: 0, bounce: 0, surge: 0 }; }

    valve(s, cam, dt, Fg, k) { const P = this.e.P, a = this.acc; this.e.camWork += (k ? this.e.nv : this.e.nvI) * valveStep(s, cam, dt, P, Fg, this.e.vt, k); if (s.gap > a.jump) a.jump = s.gap; if (s.bounce > a.bounce) a.bounce = s.bounce; if (s.surge > a.surge) a.surge = s.surge; if (s.x > cam + 3e-4) this.e.hitPiston(this, s, k); return Math.max(s.x, this.bent[k]); }
    /** 弁の有効面積。低いリフトではすき間、リフトが弁径の約 0.2 倍を超えたら喉の面積で頭打ち (開けるほど減ることはない) */
    valveCdA(L, D) { if (L <= 0) return 0; const x = Math.min(L / D, 0.45); return (0.72 - 0.45 * Math.min(x, 0.215)) * seatFlow(this.e.P, x) * Math.min(PI * D * L, 0.86 * PI / 4 * D * D); }

    /** 管端の流束を求める (この時点では何も更新しない) */
    fluxes(dt) {
      const P = this.e.P, [ci, ce] = this.e.camLifts(this.th);
      this.ci = ci; this.ce = ce; const Ai = PI / 4 * (P.ivD / 1e3) ** 2, Ae = PI / 4 * (P.evD / 1e3) ** 2; this.li = this.valve(this.vi, ci, dt, (this.pin.p[this.pin.n - 1] - this.g.p) * Ai, 0); this.le = this.valve(this.ve, ce, dt, (this.pex.p[0] - this.g.p) * Ae, 1);
      const e = this.e; if (e.itb) { const f = e.fun[this.i]; boundary(f, false, e.mouth, 0.97 * f.Af[0], this.bcF); joint(f, this.pin, e.throttleArea(this.i), this.bcG, this.bcU); } else boundary(this.pin, false, e.plOf(this.i), 0.97 * this.pin.Af[0], this.bcU);
      boundary(this.pin, true, this.g, this.e.valveArea(0, this.li), this.bcI);
      boundary(this.pex, false, this.g, this.e.valveArea(1, this.le), this.bcE);
      boundary(this.pex, true, this.e.primaryEnd(this.i), 0.95 * this.pex.Af[this.pex.n], this.bcO);
    }

    /** 燃料噴射: 一部は壁面に付着し、遅れて蒸発する */
    inject(dt, thNew) {
      const e = this.e, P = e.P, di = P.fuel === 'di', st = di ? P.diStart : P.injStart;
      if ((this.th < st && thNew >= st) || (this.th - 720 < st && thNew - 720 >= st)) {
        const air = (this.airLast || 0.75 * e.Vd * PA / (RA * TA)) * e.mp / this.pplLast;
        // マップあり: 吸気圧センサーの値とマップだけで噴射量を決める (実際に入った空気の量は ECU には見えない)。マップなし: 空気の量を正しく知っているとする
        const kg = P.maps && !(P.mode === 'fixed' && e.cycle < 6 && !P.learn) /* 性能曲線は回っているエンジンを測る。初めの数回は実際の空気に合わせて噴き、火がついた状態から始める (強いカムの低回転は、失火したままでも釣り合ってしまう) */ ? e.ecuFuel(di ? null : this) : air / (ecuLambda(P, e.w * 30 / PI, e.mp) * AFR); this.injLeft = e.fuelCut || !P.combustion ? 0 : Math.max(0, kg); if (e.fuelCut && P.combustion) e.skipped();
      }
      else if (e.tip && !di && this.need > 0 && P.maps && P.fuel === 'efi' && !e.fuelCut && P.combustion && e.nSen === 0 && (this.th - st + 1440) % 720 < (500 - st + 720) % 720) { // 非同期噴射: 噴き終えたあとで踏み込んだら、吸気弁が閉じるまでの間に、増えた空気の分を足す
        const was = this.need, m = e.ecuFuel(null) , x = 1 - FILM_X * Math.exp(-120 / (e.w * 30 / PI) / FILM_TAU * FINISH[P.ipF].ev); if (m > 1.03 * was) { this.injLeft += (m - was) / x; this.need = m; }
      }
      if (di) { // 直噴: 細かい液滴として筒内へ。まわりの空気から熱を奪って蒸発する。ピストンが近いと一部が当たって膜になり、遅れて蒸発する
        const g = this.g, d = Math.min(this.injLeft, P.injFlow * 0.45 * Math.sqrt(Math.max(1, P.diP * 98066.5 - g.p) / 3e5) / 60e6 * RHO_FUEL * dt), wet = 0.35 * Math.min(1, Math.max(0, 1 - g.V / e.Ap / 0.05)); this.injLeft -= d; this.injOn = d > 0; if (d > 0) this.acc.tInj += dt;
        const e1 = this.liq * Math.min(0.5, dt / (1.5e-3 * Math.sqrt(120 / P.diP) * Math.pow(350 / Math.max(g.T, 250), 1.5))), e2 = this.film * Math.min(0.5, dt / 0.008), eV = AF * TA + 0.5 * BF * TA * TA, E = e1 * (eV - HFG) + e2 * eV; this.liq += d * (1 - wet) - e1; this.film += d * wet - e2;
        g.m += e1 + e2; g.mf += e1 + e2; g.U += E; this.acc.mfuel += e1 + e2; e.acc.mNet += d; e.acc.eNet += E; return;
      }
      const pipe = this.pin, carb = P.fuel === 'carb', c = carb ? Math.min(1, pipe.n - 1) : Math.max(0, pipe.n - 1 - Math.round(0.06 / pipe.dx)), flow = P.injFlow / 60e6 * RHO_FUEL;
      let dm = 0; if (!carb) { dm = Math.min(this.injLeft, flow * dt); this.injLeft -= dm; } else if (e.itb && P.combustion) { const v = Math.max(0, PA - pipe.p[0]); this.sig += ((this.bcU.md < 0 ? -this.bcU.md : 0.3 * this.bcU.md) - this.sig) * Math.min(1, dt / 0.003); dm = carbFuel(P, this.sig, v, e.throttleOnly(this.i, e.thr, e.isc)) * dt; } this.injOn = dm > 0; if (dm > 0) this.acc.tInj += dt;
      const ev = this.film * dt / FILM_TAU * FINISH[P.ipF].ev, eV = AF * TA + 0.5 * BF * TA * TA; this.film += dm * FILM_X - ev;
      const air = dm * (1 - FILM_X), m = (air + ev) / pipe.dx, xv = dm > 0 ? vapFrac(pipe.T[c], pipe.p[c]) : 1, E = air * (eV - HFG * xv) + ev * eV; // 空中で蒸発した分は吸気を冷やす。寒くて蒸発しきれない分は、液滴のまま筒内へ入る
      if (carb && !e.itb) this.wetS = e.plOf(this.i).wet || 0; else if (air + ev > 0) this.wetS += (air * (1 - xv) / (air + ev) - this.wetS) * Math.min(1, (air + ev) / (0.08 * e.Vd)); // 1サイクルの燃料 (行程容積 1 m³ あたり約 0.08 kg) でならす
      pipe.U0[c] += m; pipe.U4[c] += m; pipe.U2[c] += E / pipe.dx;
      e.acc.mNet += dm; e.acc.eNet += E;
    }

    advance(dt) {
      const e = this.e, P = e.P, g = this.g, acc = this.acc, wd = e.w * 180 / PI, { bcI, bcE, li, le } = this, p1 = g.p;
      for (const b of [bcI, bcE]) { g.m += b.md * dt; g.mb += b.mb * dt; g.mf += b.mf * dt; g.U += b.H * dt; }
      if (P.fuel !== 'di') { // 液滴のまま入ったガソリンは、筒内で温まるにつれて蒸発し、そのぶん熱を奪う
        this.wet = Math.max(0, this.wet + bcI.mf * dt * (bcI.md > 0 ? this.wetS : Math.min(1, this.wet / Math.max(g.mf, 1e-9)))); if (this.th >= 180 && this.th < 360) this.wet = 0; // 燃え残りは排気と一緒に出る
        if (this.wet > 1e-10) { const d = Math.max(0, this.wet - (1 - vapFrac(g.T, g.p)) * g.mf) * Math.min(0.5, dt / WET_TAU); this.wet -= d; g.U -= d * HFG; e.acc.eNet -= d * HFG; } }
      // 乱流: 吸気噴流 → 平均流 K → 乱流 k → 散逸
      const AH = 2 * (e.Ap + (e.sv ? e.sv.A * 1e-6 : 0)), h = g.V / e.Ap, B = e.B, // AH: ピストンと燃焼室の表面積。サイドバルブは張り出しの分だけ広く、熱が逃げやすい
        Lt = Math.min(h, B / 2), min = Math.max(bcI.md, 0) + Math.max(bcE.md, 0), up = Math.sqrt(2 * this.k / 3);
      const prod = 0.18 * this.K * up / Lt + 0.02 * this.K * Math.sqrt(2 * this.K) / Lt;
      this.K = Math.max(0, this.K + dt * (Math.max(bcI.md, 0) / g.m * 0.5 * bcI.v * bcI.v * 0.09 - min / g.m * this.K - prod));
      this.k = Math.max(1e-4, this.k + dt * (prod - min / g.m * this.k - up * up * up / Lt));
      if (P.vortex > 0 || this.J > 0) { // 渦: 吸気の噴流が回し、出ていくガスが持ち去り、弱まった分は乱れになる
        const tum = e.nvI > 1, I = g.m * vortexI(tum, B, h), out = Math.max(-bcI.md, 0) + Math.max(-bcE.md, 0); this.J = Math.max(0, this.J + dt * (Math.max(bcI.md, 0) * bcI.v * B / 2 * VORTEX[+tum] * P.vortex - out / g.m * this.J));
        const w = this.J / I, x = Math.exp(-dt * vortexDecay(tum, w, B, h, up, Lt, viscosity(g.T) * g.V / g.m)); this.J *= x; this.k += 0.5 * w * w * I / g.m * (1 - x * x); this.vr = w * x * B / 2; }
      // 熱伝達 (Woschni)。渦があると、その速さのぶん壁に熱が逃げやすい
      const Sp = e.S * e.w / PI, closed = li <= 0 && le <= 0; let vg = (closed ? 2.28 : 6.18) * Sp + (closed ? 0.308 : 0.417) * this.vr;
      if (this.flame || (closed && this.th < 180)) vg += 3.24e-3 * e.Vd * this.ref.T / (this.ref.p * this.ref.V) * Math.max(g.p - this.ref.p * Math.pow(this.ref.V / g.V, 1.33), 0);
      const hw = 3.26 * Math.pow(B, -0.2) * Math.pow(g.p / 1e3, 0.8) * Math.pow(g.T, -0.55) * Math.pow(Math.max(vg, 0.5), 0.8), Al = PI * B * h;
      const H = e.heat, Qh = P.adiabatic ? 0 : hw * AH * (g.T - H.Th) * dt, Ql = P.adiabatic ? 0 : hw * Al * (g.T - H.Tl) * dt, Qw = Qh + Ql; e.Qh += Qh; e.Ql += Ql; g.U -= Qw; acc.Q += Qw; e.acc.Q += Qw;
      if (!P.adiabatic) { const mb = 0.25e-6 * orificeFlux(g.p, g.T, g.g, g.R, PA) * dt; g.m -= mb; g.mb -= mb * g.yb; g.mf -= mb * g.yf; g.U -= mb * g.h; e.acc.mNet -= mb; e.acc.eNet -= mb * g.h; }
      // 点火と燃焼
      const thNew = this.th + wd * dt; let q = 0;
      this.inject(dt, thNew);
      if (this.th < 660 && thNew >= 660) this.sparkNow = (IGN[P.ign].sc ? IGN[P.ign].sc * Math.sqrt(-2 * Math.log(1 - e.rnd())) * Math.cos(2 * PI * e.rnd()) : 0) + (P.autoSpark ? e.sparkMap() + ecuIgn(P) + (ecuTunes(P) ? e.tuneI : 0) - (mechanical(P) ? 0 : this.knockRet) - (e.P.mode !== 'fixed' && e.pedal < 1 ? Math.max(-8, Math.min(IDLE.retard, (e.w * 9.5493 - P.idleRpm) / 15)) : 0) : P.spark); // 60 deg 前に点火時期を確定
      const thS = 720 - (this.sparkNow ?? P.spark) + e.tdc[this.i], a0 = this.th < 360 ? this.th + 720 : this.th;
      if (P.combustion && a0 < thS && a0 + wd * dt >= thS) { if (e.sparkCut) e.skipped(); else this.ignite(); }
      if (this.flame) q = this.burn(dt, h, up);
      // ピストン仕事
      const thw = thNew >= 720 ? thNew - 720 : thNew, V2 = e.volume(thw, this.i), dV = V2 - g.V, dW = g.p * (1 - 0.5 * g.g * dV / g.V) * dV, r1 = g.m / g.V;
      g.U -= dW; g.V = V2; g.update(); e.acc.W += dW; if (this.th >= 180 && this.th < 540) acc.Wp += dW; else acc.Wg += dW;
      if (closed) this.k *= Math.pow(Math.max(g.m / g.V / r1, 0.5), 2 / 3);
      // 未燃ガス・既燃ガス温度、ノック積分
      const p2 = g.p, f = this.flame;
      if (f) {
        const cu = f.a + f.b * this.Tu, gu = 1 + f.R / cu; this.Tu *= 1 + (gu - 1) / gu * (p2 - p1) / p1;
        this.Tu -= hw * (AH + Al) * (1 - f.vb) * (this.Tu - 0.75 * e.heat.Th - 0.25 * e.heat.Tl) * dt / (g.m * (cu + f.R));
        const x = this.xb, w = Math.min(x / 0.08, 1), tz = x > 0.01 ? (g.T * g.R - this.Tu * f.R * (1 - x)) / (x * RB) : f.Tad;
        this.Tb = Math.max(g.T, Math.min(3300, w * tz + (1 - w) * f.Tad)); if (this.Tb > acc.Tbmax && x > 0.05) acc.Tbmax = this.Tb;
      } else { this.Tu = this.Tb = g.T; if (this.th >= 180) this.xb = this.rf = 0; }
      if ((closed && this.th > 540) || f) this.knockI += dt / (17.68e-3 * Math.pow(P.octane / 100, 3.402) * Math.pow(p2 / P0, -1.7) * Math.exp(3800 / this.Tu));
      if (p2 > acc.pmax) { acc.pmax = p2; acc.thp = this.th > 540 ? this.th - 720 : this.th; }
      acc.mair += (bcI.md - bcI.mb - bcI.mf) * dt; acc.mfuel += bcI.mf * dt; acc.t += dt;
      if (bcE.md < 0) { acc.mex -= bcE.md * dt; acc.mTex -= bcE.md * dt * g.T; }
      // クランクへのトルク
      const a = (this.th + 0.5 * wd * dt) * PI / 180, sb = e.rc / e.lr * Math.sin(a), arm = e.rc * (Math.sin(a) + Math.cos(a) * sb / Math.sqrt(1 - sb * sb));
      this.torque = (dW - PA * dV) / (e.w * dt) - 0.45 * e.rc * e.w * e.w * (Math.cos(a) + e.rc / e.lr * Math.cos(2 * a)) * arm; // ガスがピストンにした仕事を、その間に回った角度で割る。圧力と腕の長さを別々の時刻で掛けると、刻みが粗いほど軸の仕事が減ってしまう
      // 事象
      const ivc = Math.min(700, 540 + P.ivc - e.advI());
      if (this.th < ivc && thNew >= ivc) { this.ref = { p: p2, V: g.V, T: g.T }; acc.xr = g.yb; acc.vor = this.vr / (B / 2) / e.w; acc.lam = g.yf > 1e-5 ? (1 - g.yb - g.yf) / (g.yf * AFR) : NaN; this.knockI = 0; }
      const evo = 180 - P.evo - e.advE(); if (this.th < evo && thNew >= evo) this.flame = null;
      const t = this.trace, d1 = Math.floor(thNew);
      for (let d = this.lastDeg + 1; d <= d1; d++) {
        const i = d % 720;
        t.p[i] = p2; t.V[i] = g.V; t.T[i] = g.T; t.Tu[i] = this.Tu; t.Tb[i] = this.Tb; t.xb[i] = this.xb; t.pi[i] = bcI.pb; t.pe[i] = bcE.pb; t.mi[i] = bcI.md; t.me[i] = -bcE.md;
        t.li[i] = li; t.le[i] = le; t.ci[i] = this.ci; t.ce[i] = this.ce; t.rf[i] = f && !f.dead ? (this.xb > 0.995 || f.auto ? 1 : this.rf) : 0; t.q[i] = f ? f.qm * LHV * ETA_C / Math.max(0.3, 1 - f.xr) : 0; t.inj[i] = this.injOn ? 1 : 0; t.Q[i] = Qw / dt; t.tq[i] = this.torque;
      }
      this.lastDeg = d1 >= 720 ? d1 - 720 : d1;
      if (this.th < 540 && thNew >= 540) this.endCycle();
      this.th = thw;
    }
    ignite() {
      const c = this.g, ya = 1 - c.yb - c.yf; this.acc.spark = this.sparkNow ?? this.e.P.spark; this.acc.up = Math.sqrt(2 * this.k / 3); this.acc.vorS = this.J / (c.m * vortexI(this.e.nvI > 1, this.e.B, c.V / this.e.Ap)) / this.e.w * (this.e.nvI > 1 ? vortexI(true, this.e.B, c.V / this.e.Ap) / vortexI(true, this.e.B, this.ref.V / this.e.Ap) : 1);
      const e = this.e, E = sparkEnergy(e.P, e.w * 30 / PI, e.N); this.acc.sparkE = E;
      if (this.e.P.fuel === 'di') this.acc.lam = c.yf > 1e-5 ? ya / (c.yf * AFR) : NaN;
      if (c.yf < 1e-3 || ya < 0.02 || !sparkOK(e.P, E, ya / (c.yf * AFR), c.yb, c.p, e.rnd())) return;
      const q = Math.min(c.yf, ya / AFR), yb = c.yb + q * (1 + AFR), yf = c.yf - q; this.Tu = c.T; this.xb = 0;
      this.Tb = tempFromE(c.U / c.m + q * LHV * ETA_C, mixA(yb, yf), mixB(yb, yf));
      this.flame = { xr: c.yb, phi: c.yf * AFR / ya, R: c.R, a: c.a, b: c.b, qm: q, Tad: this.Tb, xe: 2 / 3 * PI * 1.5e-3 ** 3 / c.V, vb: 0, dead: false, auto: false };
    }
    burn(dt, h, up) {
      const f = this.flame, c = this.g, acc = this.acc, B2 = this.e.B / 2; if (f.dead) return 0;
      const ru = c.p / (f.R * this.Tu), SL = laminarSpeed(f.phi, this.Tu, c.p, f.xr); if (SL < 0.03 && !f.auto) { f.dead = true; return 0; }
      f.vb = Math.min(1, (this.xb * RB * this.Tb + (f.xe - this.xb) * f.R * this.Tu) / (c.R * c.T));
      const sv = this.e.sv, sk = sv ? 0.5 : 1, a = sv ? Math.sqrt(2 * (this.e.Ap + sv.A * 1e-6) / PI) : B2; if (sv) h = c.V / (this.e.Ap + sv.A * 1e-6); this.rf = flameRadius(f.vb * c.V / sk, a, h);
      const Af = sk * flameGeometry(this.rf, a, h).A, Lt = Math.min(h, B2), uE = up * (1 - Math.exp(-this.rf / (0.35 * Lt))), tau = Math.sqrt(15 * viscosity(this.Tu) / ru * Lt / Math.max(up, 0.1)) / SL;
      f.xe = Math.min(1, f.xe + ru * Af * (SL + uE) * dt / c.m); if (f.xe > 0.98) f.xe = Math.min(1, f.xe + (1 - f.xe) * dt / tau);
      let dx = ru * Af * SL * dt / c.m + (f.xe - this.xb) * dt / tau;
      if (this.knockI >= 1 && !f.auto && this.xb < 0.97) { f.auto = true; acc.knock = 1 - this.xb; }
      if (f.auto) { f.xe = 1; dx += (1 - this.xb) * dt / 6e-5; }
      dx = Math.min(dx, 1 - this.xb);
      const dmf = Math.min(dx * c.m * f.qm, c.mf), Q = dmf * LHV * ETA_C; c.mf -= dmf; c.mb += dmf * (1 + AFR); c.U += Q; acc.qf += Q; this.e.acc.qf += Q;
      const x0 = this.xb, x1 = this.xb += dx, deg = this.th > 540 ? this.th - 720 : this.th;
      if (x0 < 0.1 && x1 >= 0.1) acc.ca10 = deg; if (x0 < 0.5 && x1 >= 0.5) acc.ca50 = deg; if (x0 < 0.9 && x1 >= 0.9) acc.ca90 = deg;
      return Q;
    }
    endCycle() {
      const a = this.acc; this.stats = Object.assign({ W: a.Wg + a.Wp }, a); this.pmaxPrev = a.pmax; this.airLast = Math.max(a.mair, 1e-6); this.pplLast = this.e.mp;
      this.knockRet = a.knock > 0.02 ? Math.min(20, this.knockRet + 1.5) : Math.max(0, this.knockRet - 0.1);
      // レーシング ECU の現車合わせ: 燃料の半分が燃える角度を、最もトルクが出る上死点後 8° に合わせていく。ノックが出ている間は進めない
      this.e.ecuLearn(a, this.knockRet); { const e = this.e; if (!e.P.maps && ecuTunes(e.P) && !e.fuelCut && !(e.P.mode !== 'fixed' && e.pedal < 1) && a.ca50 === a.ca50) { const d = Math.min(8, Math.max(-8, a.ca50 - 8)); if (d < 0 || this.knockRet < 0.2) e.tuneI = Math.min(25, Math.max(-15, e.tuneI + 0.25 * d / e.N)); } }
      this.last = this.trace; this.trace = this.newTrace(); this.reset();
    }
  }

  class Engine {
    constructor(params) { setAir(params); this.P = Object.assign({}, DEFAULTS, params); this.vt = valveTrain(this.P); this.build(); }
    /** 変更を適用。0: 形はそのまま、1: 寸法が変わった (流れと燃焼の状態は引き継ぐ)、2: 部品の構成が変わって作り直した */
    set(params) {
      const ch = Object.keys(params).filter(k => !HOT.has(k) && params[k] !== this.P[k]), re = ch.some(k => TOPO.has(k)) ? 2 : ch.length ? 1 : 0, was = this.P.mode; Object.assign(this.P, params); this.vt = valveTrain(this.P); this.pock = null; if (ch.length || 'gasket' in params) this.repair(); /* 部品を替えたら、曲がった弁や抜けたガスケットも新しくなる */ if (Object.keys(params).some(k => /^(iv|ev|cam|vvt|spring|valve|head)/.test(k))) this.repair(); if (Object.keys(params).some(k => /^(iv|ev|cam|vvt|spring|valve|head)/.test(k))) for (const c of this.cyl || []) c.vi.fresh = c.ve.fresh = true;
      const w = this.w; if (re) { const old = re === 1 ? Object.assign({}, this) : null, { starter, syn, key, iscI } = this; this.build(); if (old) this.adopt(old); else if (key !== undefined) Object.assign(this, { starter, syn, key, iscI }); /* セルで回している最中に変えても、セルは切れない */ this.part = true; } // part: 集計をサイクルの途中から始め直した。その回は時間が足りないので捨てる
      this.wait = Math.max(this.wait || 0, re === 2 ? 8 : re ? 4 : Object.keys(params).some(k => !['throttle', 'load', 'mode', 'maps'].includes(k)) ? 2 : 0); this.fill = re === 2 && this.P.mode !== 'fixed' && was !== 'fixed' && this.key && w > 60; // wait: ガスの流れが新しい形に落ち着くまで、出力を測らないサイクル数。fill: 部品の構成が変わって空になった管に、ガスが行き渡るまで回転を保つ
      if (this.P.mode !== 'fixed') { this.w = was !== 'fixed' ? w : 1200 * PI / 30; if (was !== this.P.mode) this.pedal = 0; } else this.w = this.P.rpm * PI / 30;
      return re;
    }
    build() {
      const P = this.P, A = this.arr = arrange(P), N = this.N = A.N, cells = (L, dx) => Math.max(5, Math.round(L / dx)), m = x => x / 1e3;
      this.twin = TWIN.has(P.head); this.nv = this.twin ? 2 : 1; this.nvI = P.head === 'DOHC5' ? 3 : this.nv; /* 1気筒の弁の数 (nv 排気、nvI 吸気) */ this.vvt = this.vvtE = 0;
      this.B = m(P.bore); this.S = m(P.stroke); this.lr = m(P.rod); this.rc = this.S / 2; this.Ap = PI / 4 * this.B ** 2; this.Vd = this.Ap * this.S; this.Vc = this.Vd / (P.cr - 1);
      this.amb = new Volume(1, PA, TA, 0, 0); this.amb.fixed = true; this.pl = new Volume(P.plenum / 1e3, PA, TA, 0, 0);
      this.nP = P.arr === 'H16' || (P.fuel === 'carb' && P.carbN === 'twin' && N > 1 && !A.radial) ? 2 : 1; this.pls = [this.pl]; if (this.nP === 2) { this.pl = this.pls[0] = new Volume(P.plenum / 2e3, PA, TA, 0, 0); this.pls.push(new Volume(P.plenum / 2e3, PA, TA, 0, 0)); } this.filmP = [0, 0]; this.sig = [0, 0];
      this.itb = P.thrType === 'itb'; this.open = this.itb && !P.tank && !P.turbo; this.fun = []; this.mp = PA; this.mdA = 0; const AB = AIRBOX[P.air], sz = this.Vd * N / 0.002, hot = new Volume(1, PA + ramP(P, P.mode === 'fixed' ? P.rpm * PI / 30 : this.w || 0), TA + bayHeat(AB[4], P.wind), 0, 0); hot.fixed = true; this.hot = hot;
      this.ab = AB[0] ? new Volume(AB[0] * sz / 1e3, hot.p, hot.T, 0, 0) : hot; this.abK = AB[0] ? [PI / 4 * m(AB[1]) ** 2 * sz / m(AB[2]), AB[3] * 1e3 / (0.12 * sz) ** 2] : null; this.mouth = this.open ? this.ab : this.pl;
      this.pin = []; this.pex = []; this.sec = []; this.jun = [];
      for (let i = 0; i < N; i++) {
        const lt = this.itb ? this.thrAt() : 0, Lr = P.inL + P.ipL - 80 - lt, di = m(P.inD); this.pin.push(this.port(new Pipe(m(Lr), cells(Lr, P.dx), x => di * (1 + (P.ipR / 100 - 1) * portMix((1 - x) * Lr, P.ipL)), 320, PA, TA), true));
        if (this.itb) { const L0 = lt; this.fun.push(new Pipe(m(L0), Math.max(2, Math.round(L0 / P.dx)), x => m(P.thrD + (P.inD - P.thrD) * x ** 2) * (1 + 0.35 * (1 - x) ** 3), 310, PA, TA)); }
        const L = P.exL * (1 + (N > 1 ? P.exUneven / 100 * UNEVEN[i % 4] : 0)); const Lx = L + P.epL - 70, dx = m(P.exD); this.pex.push(this.port(new Pipe(m(Lx), cells(Lx, P.dx), x => dx * (1 + (P.epR / 100 - 1) * portMix(x * Lx, P.epL)), 700, PA, 800, 1, 0), false));
      }
      // 集合部: 1か所に集めるか、組ごと (直4は 1・4 と 2・3、V型は左右) に先に束ねる
      this.ng = A.ng; const jv = D => 2.5 * PI / 4 * m(D) ** 2 * m(D) * 1.5;
      for (let k = 0; k < this.ng; k++) { this.jun.push(new Volume(jv(P.secD), PA, 800, 1, 0)); this.sec.push(new Pipe(m(P.secL), cells(P.secL, P.dx), () => m(P.secD), 650, PA, 750, 1, 0)); }
      this.col = new Volume(jv(P.fpD), PA, 800, 1, 0);
      const Lm = P.fpL + P.rpL, xf = P.fpL / Lm; // フロントパイプ + リアピース: 径の段差は 60 mm でつなぐ
      this.main = new Pipe(m(Lm), cells(Lm, P.dx * 1.6), x => m(P.fpD + (P.rpD - P.fpD) * Math.min(1, Math.max(0, (x - xf) * Lm / 60 + 0.5))), 520, PA, 600, 1, 0);
      for (let i = 0; i < this.main.n; i++) { const fr = (i + 0.5) / this.main.n < xf; this.main.kx[i] = EXBEND[fr ? 0 : 1] * bendK(0.8) / m(fr ? P.fpL : P.rpL); } const cg = catGeom(P); if (cg) this.main.setCat(cg);
      this.sil = []; for (let k = 0; k < P.silN; k++) { const v = new Volume(m(P.silV) / P.silN, PA, P.mode === 'fixed' ? 950 : 500, 1, 0), D = 0.156 * Math.cbrt(P.silV / 9); v.D = D; v.As = 4 * v.V / D + (k ? 0 : PI / 4 * D * D) + (k === P.silN - 1 ? PI / 4 * D * D : 0); v.Tw = 450; v.hs = v.qs = 0; this.sil.push(v); } this.mSil = 0; { const hot = P.mode === 'fixed'; this.sens = { lam: 1, lamR: 1, T: hot ? 1000 : 300, eg: hot ? 900 : 300, sto: 0.5, n: 0, s: 0 }; this.nSen = this.tSen = 0; }
      this.pipes = [...this.fun, ...this.pin, ...this.pex, ...this.sec, this.main]; this.tb = P.turbo ? new Turbo(P) : null; this.dp = this.tb ? new Volume(0.0006, PA, 750, 1, 0) : this.col; this.vols = [...this.pls, ...this.jun, this.col, ...this.sil]; if (this.ab !== this.hot) this.vols.push(this.ab); if (this.tb) this.vols.push(this.tb.bv, this.dp);
      this.bcS = this.sec.map(() => [newBC(), newBC()]); this.bcM = [newBC(), newBC()];
      this.sv = P.head === 'SV' ? svGeom(P) : null; this.w = P.rpm * PI / 30; this.art = A.radial ? A.beta.map(b => this.artTable(b)) : null; this.tdc = this.art ? this.art.map(t => { const n = t.indexOf(Math.min(...t)), a = n > 180 ? n - 360 : n, q = k => t[(a + k + 360) % 360], d = q(-1) + q(1) - 2 * q(0); return a + (d > 0 ? 0.5 * (q(-1) - q(1)) / d : 0); }) : A.off.map(() => 0); /* 副コンロッドの気筒の本当の上死点。点火は補正カムでこれに合わせる */ this.cyl = A.off.map((o, i) => new Cylinder(this, i, o));
      this.heat = new Heat(P); this.Qh = this.Ql = 0; this.lag = this.lagV = 0; this.lagMax = this.lagMin = 0; this.time = 0; this.cycle = 0; this.pedal = 0; this.thr = P.throttle; this.isc = 0.25; this.starter = 0; this.syn = 900; this.tuneI = 0; this.o2 = this.o2a = 1; this.mapS = PA; this.maf = this.mafS = 0.9 * PA / (RA * TA) * this.Vd * this.N * this.w / (4 * PI); /* 初めは、吸気圧センサーと同じく大気圧で吸っているとみなす */ this.key = true; this.fuelCut = false; this.mOut = 0; this.tail = new Float32Array(1440); this.tailLast = this.tail; this.inl = new Float32Array(1440); this.inlLast = this.inl; this.mIn = 0; this.hiss = new Float32Array(2880); this.hissLast = this.hiss; this.roll = this.rollV = 0; this.wb = this.w;
      this.xt = this.newXT(); this.xtLast = null; this.stats = null; this.lastBin = 0; this.resetAcc();
    }
    /** 管の壁の温度。排気管は、ガスから受ける熱と、送風とふく射で逃げる熱の釣り合い (ヘッドの中のポートは冷却水で冷える)。吸気管は、ヘッドから伝わる熱を送風で冷やす */
    walls(t) {
      const P = this.P, Tc = this.heat.Tc; if (this.main.cat) this.main.catHeat(t);
      for (const v of this.sil) if (v.hs > 0) { const h = v.hs / t, Tg = v.Tw + v.qs / (v.As * v.hs), ho = skinH(P.wind, v.D); let lo = TA, hi = Math.max(Tg, TA + 1); for (let k = 0; k < 24; k++) { const x = 0.5 * (lo + hi); if (h * (Tg - x) > skinQ(x, ho)) lo = x; else hi = x; } v.Tw += (lo - v.Tw) * 0.5; v.hs = v.qs = 0; }
      for (const p of [...this.pex, ...this.sec, this.main]) for (let i = 0; i < p.n; i++) {
        const h = p.hw[i] / t, D = p.D[i], ho = skinH(P.wind, D); if (h > 0) { let T = p.Tsk ? p.Tsk[i] : p.Twi[i]; const Tg = p.Twi[i] + p.qw[i] / (PI * D * p.hw[i]); let lo = TA, hi = Math.max(Tg, TA + 1); for (let k = 0; k < 24; k++) { const x = 0.5 * (lo + hi); if (h * (Tg - x) > skinQ(x, ho)) lo = x; else hi = x; } (p.Tsk || (p.Tsk = new Float64Array(p.Twi)))[i] = T += (lo - T) * 0.5; p.Twi[i] = T + (520 - T) * p.wP[i]; } p.hw[i] = p.qw[i] = 0; }
      for (const p of [...this.pin, ...this.fun]) { const run = this.pin.includes(p), m = finM(P.wind, P.inD / 1e3), L0 = run ? 0 : this.pin[0].L; for (let i = 0; i < p.n; i++) p.Twi[i] = TA + (Tc - TA) * Math.exp(-m * Math.max(0, L0 + p.L - (i + 0.5) * p.dx - P.ipL / 1e3)); }
      const dT = bayHeat(AIRBOX[P.air][4], P.wind), ram = ramP(P, this.w); if (Math.abs(this.hot.T - TA - dT) > 0.01 || Math.abs(this.hot.p - PA - ram) > 10) { Object.assign(this.hot, new Volume(1, PA + ram, TA + dT, 0, 0)); this.hot.fixed = true; }
    }
    /** 管の端のポートの部分に、仕上げの粗さと曲げの損失を入れる。right: 管の終わり側がバルブ (吸気) */
    port(p, right) {
      const P = this.P, [L, B, F] = right ? [P.ipL, P.ipB, P.ipF] : [P.epL, P.epB, P.epF], dx = p.dx * 1e3;
      for (let i = 0; i < p.n; i++) { const a = (right ? p.n - 1 - i : i) * dx, w = Math.min(1, Math.max(0, (L - a) / dx)); if (!w) continue; p.fr[i] += (roughF(p.D[i] * 1e3, FINISH[F].ks) - 0.006) * w; p.kx[i] = bendK(B) / (L / 1e3) * w; if (!right) { p.wP[i] = w; p.Twi[i] += (520 - p.Tw) * w; } } // 排気ポートは冷却水で冷える
      return p;
    }
    /** 寸法だけを変えたとき、変える前の状態 o を引き継ぐ。管は同じ割合の位置の圧力・温度・速度を写し、容積と筒内は圧力と温度を保つ */
    adopt(o) {
      const pipe = (a, b) => { for (let i = 0; i < a.n; i++) { const x = Math.min(b.n - 1, Math.max(0, (i + 0.5) / a.n * b.n - 0.5)), j = Math.min(b.n - 2, Math.floor(x)), f = x - j, q = k => b[k][j] + (b[k][j + 1] - b[k][j]) * f; a.setCell(i, q('p'), q('T'), q('u'), q('yb'), q('yf')); } a.primitives(); }, vol = (a, b) => { if (a !== b) a.fill(b.p, b.T, b.yb, b.yf); };
      this.pipes.forEach((p, i) => pipe(p, o.pipes[i])); if (this.tb) { this.vols[this.vols.indexOf(this.tb.bv)] = o.tb.bv; this.tb = o.tb; this.p3 = o.p3; } this.vols.forEach((v, i) => vol(v, o.vols[i]));
      this.cyl = o.cyl; this.cyl.forEach((c, i) => { const { p, T, yb, yf } = c.g; c.pin = this.pin[i]; c.pex = this.pex[i]; c.g.V = this.volume(c.th, i); c.g.fill(p, T, yb, yf); });
      for (const k of ['heat', 'lag', 'lagV', 'w', 'time', 'cycle', 'pedal', 'thr', 'isc', 'iscI', 'starter', 'syn', 'tuneI', 'o2', 'o2a', 'sens', 'mapS', 'maf', 'mafS', 'learned', 'key', 'fuelCut', 'cutN', 'offN', 'stalled', 'mOut', 'tail', 'tailLast', 'inl', 'inlLast', 'mIn', 'hiss', 'hissLast', 'roll', 'rollV', 'wb', 'stats', 'vvt', 'vvtE', 'torque', 'mp', 'mdA', 'filmP']) this[k] = o[k]; this.resetAcc();
    }
    primaryEnd(i) { return this.ng ? this.jun[this.arr.grp[i]] : this.col; }
    newXT() { const f = p => ({ n: p.n, L: p.L, a: new Float32Array(720 * p.n).fill(NaN) }); return [f(this.pin[0]), f(this.pex[0]), f(this.main)]; }
    stored() { let m = 0, E = 0; for (const v of this.vols) { m += v.m; E += v.U; } for (const p of this.pipes) { const t = p.totals(); m += t.m; E += t.E; } for (const c of this.cyl) { m += c.g.m + c.film + c.liq; E += c.g.U; } m += this.filmP[0] + this.filmP[1]; return [m, E]; }
    resetAcc() { const [m0, E0] = this.stored(); let q0 = 0; for (const p of this.pipes) q0 += p.Q; this.acc = { m0, E0, q0, mNet: 0, eNet: 0, W: 0, Q: 0, qf: 0, t: 0, map: 0, tq: 0, dyno: 0, valve: 0, fric: 0, ang: 0 }; }
    /** 今の瞬間のガス、炎、弁、ターボ、ECU の状態。粒のエンジンの初めの状態になる (gas.js の fill) */
    snap() {
      const pipe = p => ({ L: p.L, p: Float32Array.from(p.p), T: Float32Array.from(p.T), u: Float32Array.from(p.u), yb: Float32Array.from(p.yb), yf: Float32Array.from(p.yf), Tw: Float32Array.from(p.Twi) }), vol = v => ({ p: v.p, T: v.T, u: 0, yb: v.yb, yf: v.yf }), c0 = this.cyl[0], valve = v => [v.x, v.v, v.cam, 1, ...v.u, ...v.w];
      return { pa: PA, w: this.w, thr: this.thr, th: (c0.th - c0.off + 1440) % 720, map: this.mapS, maf: this.mafS, isc: this.isc, iscI: this.iscI ?? 0.3, o2: this.o2, vvt: this.vvt, vvtE: this.vvtE, tb: this.tb && this.tb.state(), roll: this.roll, rollV: this.rollV, mThr: this.mThr || 0, mOut: this.mOut, pmax: this.cyl.reduce((a, c) => a + c.pmaxPrev, 0) / this.N,
        fun: this.fun.map(pipe), pin: this.pin.map(pipe), pex: this.pex.map(pipe), sec: this.sec.map(pipe), main: pipe(this.main), catT: this.main.cat ? this.main.cT.reduce((a, T, i) => a + T * this.main.cw[i], 0) / this.main.cw.reduce((a, b) => a + b, 0) : 0, pls: this.pls.map(vol), jun: this.jun.map(vol), col: vol(this.col), sil: this.sil.map(vol), src: vol(this.tb ? this.tb.bv : this.ab),
        cyl: this.cyl.map(c => { const f = c.flame, yb = c.g.yb, xb = f ? c.xb : 0; return { ...vol(c.g), V: c.g.V, Tu: c.Tu, Tb: c.Tb, xb, xe: f ? f.xe : 0, xr: f ? f.xr : yb, phi: f ? f.phi : c.g.yf * AFR / Math.max(1 - yb - c.g.yf, 1e-6), on: !!f && !f.dead, rf: c.rf, K: c.K, k: c.k, J: c.J, vr: c.vr, kI: c.knockI, ref: c.ref, lam: c.acc.lam, spark: c.sparkNow ?? 15, ret: c.knockRet, inj: c.injLeft, air: c.airLast, fuel: c.stats ? c.stats.mfuel : 0, m: this.itb ? c.bcF.md : 0, vi: valve(c.vi), ve: valve(c.ve) }; }) };
    }
    pistonX(th) { const a = th * PI / 180, s = this.rc * Math.sin(a); return this.rc * (1 - Math.cos(a)) + this.lr - Math.sqrt(this.lr * this.lr - s * s); }
    /** 星形: 副コンロッドは主コンロッドの大端の穴につながるので、気筒ごとにピストンの動きが少し違う。上死点からの下がり [m] を 1°ごとに (上死点の高さは全気筒でそろえる) */
    artTable(b) {
      const r = this.rc, L = this.lr, k = b ? KNUCKLE * 0.027 : 0, B = b * PI / 180, t = Float64Array.from({ length: 360 }, (_, i) => { const a = i * PI / 180 + B, d = Math.asin(-r * Math.sin(a) / L), x = r * Math.sin(a) + k * Math.sin(B + d), y = r * Math.cos(a) + k * Math.cos(B + d), c = x * Math.cos(B) - y * Math.sin(B); return x * Math.sin(B) + y * Math.cos(B) + Math.sqrt((L - k) ** 2 - c * c); }), top = Math.max(...t);
      return t.map(s => top - s);
    }
    /** ピストンの上死点からの下がり [m]。th: その気筒の角度、i: 気筒 (星形のときだけ効く) */
    pistonY(th, i) { if (!this.art) return this.pistonX(th); const t = this.art[i], x = ((th % 360) + 360) % 360, j = Math.floor(x), f = x - j, q = k => t[(j + k + 360) % 360], [a, b, c, d] = [q(-1), q(0), q(1), q(2)]; return b + 0.5 * f * (c - a + f * (2 * a - 5 * b + 4 * c - d + f * (3 * (b - c) + d - a))); }
    volume(th, i = 0) { return this.Vc + this.Ap * this.pistonY(th, i); }
    /** カム軸を、駆動の伸びと遊びをはさんで動かす。W: この刻みでカムがバルブにした仕事 J。lag: カムの遅れ (クランク角 °、進みは負)。押し開くときに遅れ、閉じるときは押されて進む */
    moveCam(W, dt, w) {
      const D0 = CAMDRIVE[this.P.camDrive], D = { ...D0, k: D0.k * (this.P.head === 'OHV' ? 1 : this.arr.banks) }, wc = Math.abs(w) / 2; if (wc < 4) { this.lag = this.lagV = 0; return; }
      const J = (this.twin ? 5e-4 : 3e-4) * this.N + 8e-4, T = Math.max(-300, Math.min(300, W / (wc * dt))), wn = Math.sqrt(D.k / J), n = Math.ceil(dt * wn / 0.2), h = dt / n; let x = this.lag * PI / 360, v = this.lagV;
      for (let i = 0; i < n; i++) { const g = Math.abs(x) - D.b / 2; v += ((T - (g > 0 ? D.k * g * Math.sign(x) : 0)) / J - 2 * D.z * wn * v) * h; x += v * h; }
      this.lag = Math.max(-8, Math.min(8, x * 360 / PI)); this.lagV = v; if (this.lag > this.lagMax) this.lagMax = this.lag; if (this.lag < this.lagMin) this.lagMin = this.lag;
    }
    /** 吸気カム、排気カムの進角。軸が1本なら両方が一緒に動く。可変バルブタイミングは吸気カムを進め、排気カムは遅らせる */
    advI() { return this.P.camAdv + this.vvt; }
    advE() { return this.twin ? this.P.camAdvE - this.vvtE : this.P.camAdv; }
    /** 可変バルブタイミングの目標: 低回転と軽負荷では遅らせて残留ガスを減らし、中回転の高負荷で最も進める。map: 吸気圧/大気圧 */
    vvtTarget(rpm, map) { const P = this.P; if (P.maps && this.twin && P.vvt) { const k = `${P.vvtMax}/${P.vvtLow}`; if (this.vvtK !== k) { this.vvtK = k; this.vvtM = vvtMap(P); } return mapAt(this.vvtM, rpm, map); } return this.twin && this.P.vvt ? this.P.vvtMax * mapLerp([[1000, 0], [2000, this.P.vvtLow / 100], [4500, 1], [6000, 0.6], [7500, 0.15]], rpm) * Math.min(1, Math.max(0, (map - 0.4) / 0.45)) : 0; }
    /** 油圧で動くので遅れる */
    moveVvt(rpm, map, dt, tau, cmd) { const t = cmd ?? this.vvtTarget(rpm, map), k = 1 - Math.exp(-dt / tau); this.vvt += (t - this.vvt) * k; this.vvtE += ((this.P.vvt === 2 ? 0.4 * t : 0) - this.vvtE) * k; }
    /** バルブ全部の流路の広さ m² (k: 0 吸気、1 排気) */
    valveArea(k, L, grains) { const A = this.P.portK * (k ? 1 : 1 - VORTEX_CD * this.P.vortex) * (k ? this.nv : this.nvI) * this.cyl[0].valveCdA(L, (k ? this.P.evD : this.P.ivD) / 1e3), s = this.sv; if (!s || !A) return A;
      const a = 0.85 * A, b = 0.8 * s.H * Math.min(2 * s.yw, 0.95 * this.P.bore) * 1e-6; return grains ? a : 1 / Math.sqrt(1 / (a * a) + 1 / (b * b)); } // サイドバルブ: 壁が近くて流れにくく、バルブ室からシリンダーへの通り道も狭い (粒の計算では通り道は形そのものが絞る)
    /** カムが決めるリフト [m] (吸気, 排気) */
    /** ピストンの頂面の逃げの深さ m [吸気, 排気]。ふつうに回っているとき、弁とピストンがいちばん近づいても吸気 2.0 mm、排気 2.5 mm 空くように彫ってあるとする (エンジンを組むときの一般的な下限) */
    pockets() {
      if (this.pock) return this.pock; const o = [0, 0], sv = [this.vvt, this.vvtE]; for (const f of [0, 1]) { this.vvt = this.P.vvt ? f * this.P.vvtMax : 0; this.vvtE = this.P.vvt === 2 ? 0.4 * this.vvt : 0; for (let th = 280; th <= 440; th++) this.camLifts(th).forEach((x, k) => { o[k] = Math.max(o[k], x - this.pistonX(th)); }); } [this.vvt, this.vvtE] = sv; return this.pock = [o[0] + 2e-3, o[1] + 2.5e-3];
    }
    /** カムから離れた弁がピストンに届いたか。当たると弁が曲がり、閉じきらなくなって圧縮が抜ける (性能曲線の計算では壊さない) */
    hitPiston(c, s, k) {
      if (this.sv) return; const x = ((c.th - this.tdc[c.i] + 180) % 360 + 360) % 360 - 180; if (Math.abs(x) > 80) return; const room = this.pistonY(c.th, c.i) + this.pockets()[k]; if (s.x <= room) return;
      s.x = room; s.v = Math.min(0, s.v); if (this.P.mode !== 'fixed') c.bent[k] = 1e-3;
    }
    repair() { for (const c of this.cyl || []) { c.bent = [0, 0]; c.gk = 0; } }
    /** ガスケットが抜けたとき、ガスが漏れる先の気筒。同じ列の隣。なければ -1 (外へ漏れる) */
    gkTo(i) { const A = this.arr; for (const d of [1, -1]) { const j = A.beta.findIndex((b, k) => k !== i && b === A.beta[i] && A.deck?.[k] === A.deck?.[i] && A.row[k] === A.row[i] + d); if (j >= 0 && !A.radial) return j; } return -1; }
    /** 筒内圧がヘッドを押し上げ、押さえる力を超えている間に傷みが進む (10 % 超えたまま高回転で約2秒)。抜けた所からは隣の気筒か外へ漏れる。性能曲線の計算では壊さない */
    gaskets(dt) {
      const lim = gasketLim(this.P, this.heat.Tc) * 1e5;
      for (const c of this.cyl) {
        if (c.gk < 1) { if (this.P.mode !== 'fixed' && c.g.p > lim) c.gk = Math.min(1, c.gk + 50 * (c.g.p / lim - 1) * dt); continue; }
        const j = this.gkTo(c.i), g = c.g, d = j < 0 ? this.amb : this.cyl[j].g, h = g.p >= d.p ? g.h : d.h, q = transfer(g, d, 0.7 * GK_AREA, dt); g.update(); if (j < 0) { this.acc.mNet -= q * dt; this.acc.eNet -= q * h * dt; } else d.update();
      }
    }
    camLifts(th) {
      const P = this.P, f = (o, c, L) => { let t = th; if (t < o) t += 720; else if (t >= o + 720) t -= 720; return t < c ? L / 1e3 * Math.pow(Math.sin(PI * (t - o) / (c - o)), 1.6) : 0; }, a = this.advI() - this.lag, b = this.advE() - this.lag;
      return [f(360 - P.ivo - a, 540 + P.ivc - a, P.ivLift), f(180 - P.evo - b, 360 + P.evc - b, P.evLift)];
    }
    /** 気筒 i が吸うサージタンク (キャブ2個のときは前半と後半で別) */
    plOf(i) { return this.pls[this.nP === 2 ? this.arr.tank[i] : 0]; }
    /** 気筒別スロットルの位置: 吸気管の入口から mm。インジェクターより上流に収める */
    thrAt() { const P = this.P; return Math.max(50, Math.min(P.fnL + 20, P.inL - 170)); }
    /** スロットルを空気が通れる広さ m²。バタフライ: 板が傾いた角度で決まり、全開でも板と軸が残る。ギロチン: 板が持ち上がった高さまでの円の部分で、全開なら何も残らない */
    throttleArea(i = 0, thr = this.thr, isc = this.isc) { const a = this.throttleOnly(i, thr, isc); return this.P.fuel === 'carb' ? 1 / Math.sqrt(1 / (a * a) + 0.25 / (PI / 4 * (this.P.vent / 1e3) ** 2) ** 2) : a; } // ベンチュリーは絞った後に広がるので、圧力の約3/4 が戻る
    throttleOnly(i, thr, isc) {
      const P = this.P, D = P.thrD / 1e3, A = PI / 4 * D * D, x = Math.min(1, Math.max(0, (thr + ((this.itb || this.nP > 1) && P.sync ? SYNC[P.sync] * SYNC_AT[i] : 0)) / 100)), idle = P.mode !== 'fixed' ? 0.05 * isc : 0;
      const by = this.itb ? 0.8 * PI / 4 * 0.0036 * idle * this.Vd * this.N / 0.002 / this.N * 1.6 : 0.8 * 1.28 * this.Vd * this.N / this.nP * idle; // アイドル用の空気の通り道 (全開で排気量 1 L あたり 64 mm²、目安)。スロットルの太さではなく、排気量に合わせる。気筒別では各気筒に分ける
      if (P.shutter === 'slide') { const a = Math.acos(1 - 2 * x), seg = (a - Math.sin(a) * Math.cos(a)) / PI; return A * (0.65 + 0.33 * x) * (seg + 0.0012) + by; }
      const t0 = 6 * PI / 180, t = t0 + (PI / 2 - t0) * x; return 0.8 * A * (1 - Math.cos(t) / Math.cos(t0) + 0.001) + by;
    }
    /** 毎回同じ並びになる乱数 (同じ条件なら同じ結果になるように) */
    rnd() { this.seed = (this.seed || 12345) * 48271 % 2147483647; return this.seed / 2147483647; }
    /** セルモーター: 回るほど力が落ち、約 300 rpm で 0 になる。排気量に合わせた大きさ */
    starterTorque(w) { return Math.max(0, 1 - w / 32) * 1e5 * this.Vd * this.N; }
    sparkMap() { if (mechanical(this.P)) { const x = this.w * 30 / PI; return governor(x, this.mp / P0); } if (this.P.mode !== 'fixed' && this.w < 52) return 8; /* セルで回す間は遅い火にする。早いと、燃えた圧力が上死点の前にピストンを押し戻す */ if (this.P.maps) return mapAt(this.P.maps.ign, this.w * 30 / PI, this.mapS / P0); return mapLerp(SPARK_MAP, this.w * 30 / PI) + 22 * Math.max(0, 0.9 - this.mp / P0) - 13 * Math.max(0, this.mp / P0 - 1.05); }
    /** スロットル開度と回転から見込む吸気圧 [Pa]: 隙間を通れる流量 (等エントロピーのノズル) と、気筒が吸う量がつり合う圧力。気筒別スロットルは圧力の脈動が大きく、センサーの値をならすと高回転で2サイクルほど遅れるので、競技用の ECU は開度から燃料を決める (α-N)。1.5: 吸うのはサイクルの一部だけなので、その間の流量は平均より多い (定常の計算と ±6 kPa で合う、目安) */
    thrMap() {
      const rpm = this.w * 30 / PI, A = this.throttleOnly(0, this.thr, 0), q = 1.5 * this.Vd * rpm / 120, k = Math.sqrt(7 * RA * TA); let lo = 0.05, hi = 1;
      for (let i = 0; i < 8; i++) { const x = (lo + hi) / 2, r = Math.max(x, 0.5283); if (A * k * Math.sqrt(r ** (2 / 1.4) - r ** (2.4 / 1.4)) > mapAt(this.P.maps.ve, rpm, x * PA / P0) * x * q) lo = x; else hi = x; } return lo * PA;
    }
    /** 1気筒の1回分の噴射量 [kg]。開弁時間 = マップの空気量 ÷ (狙いの λ × 理論空燃比) ÷ ECU が知っているインジェクターの流量。実際に出る量は本物の流量で決まる */
    ecuFuel(c) {
      const P = this.P, rpm = this.w * 30 / PI, map = this.tip ? Math.max(this.mapS, this.mp, this.itb && !P.turbo ? this.thrMap() : 0) : this.mapS, /* 踏み込んだ直後は、ならした値を待たずに今の吸気圧を使う。気筒別スロットルは、開度から見込んだ吸気圧も使う */ l = map / P0, start = P.mode !== 'fixed' && rpm < 500, maf = usesMaf(P) && rpm > 500, 
        sd = (start ? 0.75 : mapAt(P.maps.ve, rpm, l)) * map * this.Vd / (RA * T0) * iatK(P, l * rpm / 1000), air = maf ? Math.min(this.tip ? 1.1 * sd : Infinity, this.mafS * 120 / (rpm * this.N) * (P.maps.fac ? mapAt(P.maps.ve, rpm, l) / mapAt(P.maps.fac, rpm, l) : 1)) /* 踏み込んだ直後は、タンクを満たす空気まで測ってしまうので上限を付ける */ : sd; /* sd: 吸気圧とマップから見積もった空気。start: セルで回している間は、マップではなく始動用の決まった量 (目安) を噴く */ // エアフロのときの燃料マップは、純正のマップとの比だけ噴射を増減する
      let m = air / (mapAt(P.maps.lam, rpm, l) * AFR);
      if (c) c.need = m; if (c && P.mode !== 'fixed') { const f = 1 - Math.exp(-120 / rpm / FILM_TAU * FINISH[P.ipF].ev); m = Math.min(2 * m, Math.max(0, (m - c.film * f) / (1 - FILM_X * (1 - f)))); } // 加速の増量: 噴いた燃料の一部は吸気管の壁に付き、膜から少しずつ蒸発して届く。筒内に届く量が狙いどおりになるように、その出入りを見込んで噴く (X-τ モデル)。落ち着けば増減は 0
      if (c && this.backN > 0) { this.backN--; m *= 1 + IDLE.rich * Math.max(0, 1 - l); } /* 燃料カットから戻るときの増量: 燃えたガスが残っていない分、同じ吸気圧でも空気が多く入る。負荷が低いほど効く (量は目安) */
      return m * (P.ecu !== 'racing' && P.facInj ? P.injFlow / P.facInj : 1) * (P.ecu === 'sub' ? 1 + P.scFuel / 100 : 1) * (1 + (this.o2 - 1) * o2Loop(rpm, this.mapS));
    }
    /** 排気のセンサー。前の O2 センサーは集合部のすぐ後ろ、後ろの O2 センサーは触媒の後 (なければフロントパイプの終わり)、排気温センサーは集合部。dt: 前に呼んでからの時間 */
    sensors(dt) {
      const x = this.sens, M = this.main, P = this.P, c = M.cat, quick = P.mode === 'fixed' ? 10 : 1, a = 1 - Math.exp(-dt / O2_TAU), lf = exLam(M.yb[0], M.yf[0]), j = c ? Math.min(M.n - 1, Math.ceil(c.x1 / M.dx)) : Math.round(P.fpL / 1e3 / M.dx) - 1;
      x.lam += (lf - x.lam) * a; x.T += (1000 - x.T) * dt / 8 * quick; // ヒーターで約 6 秒で働き始める (目安)
      let lr = exLam(M.yb[j], M.yf[j]); if (c) { const cap = 0.5e-3 * P.catV, i = Math.floor(c.x0 / M.dx), li = exLam(M.yb[i], M.yf[i]), hot = catConv(M.cT[Math.min(M.n - 1, i + 1)]); x.sto = Math.min(1, Math.max(0, x.sto + hot * M.U0[i] * M.u[i] * 0.21 * Math.max(-0.3, Math.min(0.3, li - 1)) * dt / cap)); const full = li > 1 ? x.sto >= 1 : x.sto <= 0; if (!full) lr += (0.998 - lr) * hot; } // 触媒は酸素をためたり出したりして (1 L あたり 0.5 g、目安)、後ろのガスを λ = 1 の近くに保つ
      x.lamR += (lr - x.lamR) * a;
      { const d = 1.6e-3, T = this.col.T, mu = viscosity(T), h = 0.55 * Math.sqrt(M.r[0] * Math.abs(M.u[0]) * d / mu) * mu * 1150 / 0.7 / d + 20, Tw = M.Twi[0], C = 7900 * 500 * d / 4, k = dt * quick / C; x.eg += (h * (T - x.eg) - 0.8 * 5.67e-8 * (x.eg ** 4 - Tw ** 4)) * Math.min(k, 0.5 / (h + 400)); } // 熱電対 (太さ 1.6 mm): ガスから受ける熱と、管の壁へのふく射。実際のガスより低めに、遅れて出る
    }
    /** O2 センサーが補正に使えるか: 付いていて、温まっている */
    get o2On() { return !!+this.P.o2s && this.P.fuel !== 'carb' && this.sens.T > O2_HOT; }
    /** ジルコニア式の補正が、まだ λ = 1 を探している途中か */
    get o2Seek() { const P = this.P, r = this.w * 30 / PI; return !!P.maps && P.ecu !== 'racing' && this.o2On && !this.fuelCut && P.combustion && !(Math.abs(this.sens.lam - 1) < 0.01 || (this.o2 <= 0.8 && this.sens.lam < 1) || (this.o2 >= 1.2 && this.sens.lam > 1)) && o2Loop(r, this.mapS) > 0.5 && mapAt(P.maps.lam, r, this.mapS / P0) > 0.94; }
    /** レーシングの学習が、まだ狙いの λ に着いていないか */
    get learning() { const P = this.P; return P.ecu === 'racing' && !!P.learn && !!P.maps && this.o2On && P.combustion && !this.fuelCut && !this.sparkCut && !(Math.abs(this.sens.lam / mapAt(P.maps.lam, this.w * 30 / PI, this.mapS / P0) - 1) < 0.015); }
    /** O2 センサーの補正と、レーシングのマップの自動学習。1気筒の1サイクルごとに、排気の λ と燃焼位置を見て直す */
    ecuLearn(a, ret) {
      const P = this.P, M = P.maps, rpm = this.w * 30 / PI, l = this.mapS / P0; if (!M || P.fuel === 'carb' || this.fuelCut || this.sparkCut || this.syn < 900 || !this.key || !(a.lam > 0.3 && a.lam < 2.5)) return;
      if (!this.o2On) return; const lt = mapAt(M.lam, rpm, l), wide = P.ecu === 'racing', e = this.sens.lam / lt - 1; // レーシングは広帯域式で、λ の値が分かる
      if (o2Loop(rpm, this.mapS) > 0.5) { const p = k => Math.min(1.2, Math.max(0.8, this.o2 * (1 + k / this.N))); if (wide) this.o2 = p(0.1 * e); else if (lt > 0.94) this.o2 = P.mode === 'fixed' ? (this.time > 0.25 ? p(Math.min(0.4, 480 / rpm) * (this.sens.lam - 1)) : this.o2) : o2Step(this.o2, this.sens.lam, this.sens, 120, this.N); } // 回転を保つ計算 (性能曲線) では、行き来を平均した落ち着き先を直接求める
      this.o2a += (this.o2 - this.o2a) * 0.2 / this.N;
      const calm = Math.abs(rpm / (this.rpmL || rpm) - 1) < 0.004 && Math.abs(l - (this.loadL ?? l)) < 0.01; this.rpmL = rpm; this.loadL = l;
      if (P.ecu !== 'racing' || !P.learn || !(P.mode === 'fixed' ? this.time > 0.25 : calm)) return;
      const n = 1 / this.N, gain = Math.min(0.4, 120 / rpm / 0.25), /* 直す速さ: 排気がセンサーへ届いて値が出るまでの遅れより速く直すと、濃いと薄いを行き過ぎて往復する */ idle = P.mode !== 'fixed' && this.pedal < 1; this.o2 += (1 - this.o2) * 0.02; let dI = 0; if (P.autoSpark && !mechanical(P) && !idle && a.ca50 === a.ca50) { const d = Math.min(8, Math.max(-8, a.ca50 - 8)); if (ret > 0.2) dI = -0.15 * ret; else dI = 0.3 * d; }
      for (const [k, w] of mapCells(rpm, l)) { M.ve[k] = Math.min(2, Math.max(0.1, M.ve[k] * (1 + gain * n * w * Math.min(0.5, Math.max(-0.5, e))))); M.ign[k] = Math.min(60, Math.max(-10, M.ign[k] + n * w * dI)); } this.learned = (this.learned || 0) + 1;
    }
    fmep() { const Sp = this.S * this.w / PI; let p = 0; for (const c of this.cyl) p += c.pmaxPrev; const [m, a] = extraFriction(this.P, this.w, this.heat.To, this.heat.fan, this.Vd * this.N); return m * (0.4e5 + CAMDRIVE[this.P.camDrive].f + 0.005 * p / this.N + FSP * Sp) + 0.0009e5 * Sp * Sp + a; }

    /** 吸う空気がこすれる音: スロットルと吸気弁の隙間の噴流。壁のそばの乱れの音は流速の3乗 × √面積 に比例し (Curle の双極子)、高さは 0.2 × 流速 / 隙間 (ストローハル数)。弁の音は吸気管を戻る間に弱まる (約 -10 dB は目安) */
    airNoise(mT) {
      const P = this.P; let s = 0, f = 0; const add = (m, A, gap, k) => { if (A < 1e-7) return; const u = Math.min(340, Math.abs(m) / (1.2 * A)), q = k * A * u ** 6; s += q; f += q * 0.2 * u / Math.max(gap, 1e-3); }, D = PI * P.thrD / 1e3;
      if (this.itb) for (const c of this.cyl) { const A = this.throttleArea(c.i); add(c.bcU.md, A, A / D, 1); } else { let A = 0; for (let k = 0; k < this.nP; k++) A += this.throttleArea(k); add(mT, A, A / this.nP / D, 1); }
      for (const c of this.cyl) add(c.bcI.md, this.valveArea(0, c.li), 0.7 * c.li, 0.1);
      this.hF = s > 0 ? 0.3 * f / s : 1000; /* 0.3: 高い音は吸気管と箱を通る間に先に弱まり、外では低めに聞こえる (目安) */ this.hA = Math.sqrt(s) / 4.9e4 * Math.sqrt(LEAK[P.air]); // 1 = 直径 55 mm を 100 m/s で通るときの強さ
    }
    /** 噴射か点火を実際に飛ばしたとき。その回と、影響が残る次の3回は出力を測らない。上限の近くでも、燃料が出て燃えている回は測る */
    skipped() { if (this.fuelCut) this.backN = IDLE.back * this.N; this.offN = 4; if (this.revCut || this.sparkCut) this.cutN = 4; }
    step() {
      setAir(this.P);
      const P = this.P, acc = this.acc; let dt = 1; for (const p of this.pipes) dt = Math.min(dt, 0.8 * p.dx / p.smax);
      dt = Math.min(dt, (this.degMax || 0.3) * PI / 180 / this.w);
      const rpm = this.w * 30 / PI;
      if (P.mode !== 'fixed') { if (P.mode === 'load') this.pedal = P.throttle; // アクセル、アイドル制御、燃料カット
        this.thr += (this.pedal - this.thr) * Math.min(1, dt / 0.04); this.thrS = this.thrS === undefined ? this.thr : this.thrS + (this.thr - this.thrS) * Math.min(1, dt / 0.15); this.tip = this.thr > this.thrS + 1; // thrS: 踏み込んだ直後かを見分けるための、遅れて付いてくる開度
        this.offT = this.pedal < 1 ? (this.offT || 0) + dt : 0; if (this.pedal < 1) { this.rS = (this.rS ?? rpm) + (rpm - (this.rS ?? rpm)) * Math.min(1, dt / 0.1); this.rL = (this.rL ?? rpm) + (rpm - (this.rL ?? rpm)) * Math.min(1, dt / 0.4); if (P.ecu !== 'racing' && this.starter <= 0 && this.iscI > IDLE.start) this.iscI += (IDLE.start - this.iscI) * Math.min(1, dt / 0.4); const drop = this.rS < this.rL - 30; /* 回転がもう 1 秒に 100 rpm より速く落ちている */ this.iscI = Math.min(1, Math.max(P.ecu === 'racing' ? 0 : IDLE.min, (this.iscI ?? 0.3) + (P.idleRpm - rpm) * (P.ecu === 'racing' ? (rpm < P.idleRpm + 700 ? 2.5e-4 : 0) : rpm < P.idleRpm ? IDLE.up : this.fuelCut || drop || this.offT < 1.5 ? 0 : IDLE.down) * dt)); this.isc = Math.min(1, Math.max(this.fuelCut && !this.revCut && this.syn >= 900 ? dashpot(P, rpm) : P.ecu === 'racing' ? 0 : IDLE.floor * this.iscI * rpm / P.idleRpm /* 1サイクルに吸う空気の下限。絞りすぎると残留ガスが増えて失火する */, this.iscI + idleP(P, rpm, this.rS - this.rL))); } else if (P.mode === 'load') this.isc = Math.min(1, Math.max(0, (this.iscI ?? 0.3) + (P.idleRpm - rpm) * (P.ecu === 'racing' ? 8e-4 : IDLE.P)));
        this.revCut = rpm > (this.fuelCut || this.sparkCut ? P.revLimit - revHyst(P) : P.revLimit); this.fuelCut = (this.revCut && !revSpark(P)) || (this.bcut = !!this.tb && boostCut(P, this.tb.bv.p - PA, this.bcut)) || (this.pedal < 1 && this.thr < 3 && rpm > P.idleRpm + (this.fuelCut ? 600 : 1300));
        this.sparkCut = this.revCut && revSpark(P); if (P.fuel === 'carb') this.fuelCut = false; if (this.syn < 900) { this.syn += this.w * dt * 180 / PI; if (P.fuel !== 'carb') this.fuelCut = true; } /* 噴射式の始動: クランクが2回転半して気筒を見分けるまで噴かない */ if (!this.key) this.fuelCut = this.sparkCut = true; // キャブは燃料を止められないので、回りすぎは点火を止めて抑える
      } else { this.thr = P.throttle; this.fuelCut = this.sparkCut = this.revCut = false; this.cutN = this.offN = 0; }
      // 全ての管端流束を現在の状態で求める
      if (this.itb) { let p = 0; for (const x of this.pin) p += x.p[0]; this.mp += (p / this.N - this.mp) * Math.min(1, dt / 0.03); } else this.mp = this.nP > 1 ? 0.5 * (this.pls[0].p + this.pls[1].p) : this.pl.p;
      this.mapS += (this.mp - this.mapS) * Math.min(1, dt * this.w / PI); // 吸気圧センサー: 半回転ほどの脈動をならす
      this.moveVvt(rpm, this.mp / P0, dt, P.mode === 'fixed' ? 0.03 : 0.15);
      this.camWork = 0; for (const c of this.cyl) c.fluxes(dt); this.moveCam(this.camWork, dt, this.w); this.heat.step(dt, this, this.Qh, this.Ql, this.fmep() * this.Vd * this.N * this.w / (4 * PI)); this.Qh = this.Ql = 0;
      if ((this.nHeat = (this.nHeat || 0) + 1) % 200 === 0) { const d = this.heat.Tc - 363; for (const [ps, r, T1, f, L] of [[this.pin, true, 320, 0.5, P.ipL], [this.pex, false, 520, 1, P.epL]]) for (const p of ps) { const n = Math.max(1, Math.round(L / 1e3 / p.dx)); for (let i = 0; i < n; i++) p.Twi[r ? p.n - 1 - i : i] = T1 + f * d; } } // ヘッドが熱いとポートの壁も熱くなり、吸う空気が温まる
      const end = this.sil[0] || this.amb, M = this.main;
      this.sec.forEach((s, k) => { boundary(s, false, this.jun[k], 0.95 * s.Af[0], this.bcS[k][0]); boundary(s, true, this.col, 0.95 * s.Af[s.n], this.bcS[k][1]); });
      boundary(M, false, this.dp, 0.95 * M.Af[0], this.bcM[0]); boundary(M, true, end, M.Af[M.n], this.bcM[1]);
      // 容積
      const add = (v, b) => { if (v.fixed) return; v.m += b.md * dt; v.mb += b.mb * dt; v.mf += b.mf * dt; v.U += b.H * dt; };
      const tb = this.tb, ab = this.ab, hot = this.hot, src = tb ? tb.bv : ab;
      if (this.abK) { // 吸い込み口の空気の慣性とフィルターの抵抗 → 箱
        this.mdA += (this.abK[0] * (hot.p - ab.p - this.abK[1] * this.mdA * Math.abs(this.mdA)) - this.mdA * 30) * dt; const m = this.mdA * dt, u = m > 0 ? hot : ab; ab.m += m; ab.mb += m * u.yb; ab.mf += m * u.yf; ab.U += m * u.h; acc.mNet += m; acc.eNet += m * u.h; }
      let mT = 0; if (!this.open) this.pls.forEach((pl, k) => {
        const q = transfer(src, pl, this.itb ? 0.9 * PI / 4 * 0.07 ** 2 : this.throttleArea(k), dt); mT += q; if (!tb && !this.abK) { acc.mNet += q * dt; acc.eNet += q * (q > 0 ? hot.h : pl.h) * dt; }
        if (P.fuel === 'carb' && !this.itb && P.combustion) { // キャブがタンク (集合したマニホールド) へ燃料を出す。一部は壁を濡らし、遅れて蒸発する
          this.sig[k] += ((q > 0 ? q : -0.3 * q) - this.sig[k]) * Math.min(1, dt / 0.003); const dm = carbFuel(P, this.sig[k], PA - pl.p, this.throttleOnly(k, this.thr, this.isc)) * dt, ev = this.filmP[k] * dt / FILM_TAU, eV = AF * TA + 0.5 * BF * TA * TA, a = dm * (1 - FILM_X), xv = vapFrac(pl.T, pl.p), E = a * (eV - HFG * xv) + ev * eV; if (a + ev > 0) pl.wet = (pl.wet || 0) + (a * (1 - xv) / (a + ev) - (pl.wet || 0)) * Math.min(1, dt / 0.02); this.filmP[k] += dm * FILM_X - ev; pl.m += a + ev; pl.mf += a + ev; pl.U += E; acc.mNet += dm; acc.eNet += E; }
      }); let mI = mT;
      if (tb) { // 排気 → タービン (と逃がし弁) → フロントパイプ。取り出した仕事でコンプレッサーを回す
        const c = this.col, d = this.dp, wk = tb.work(c.p, c.T, c.g, c.cp, d.p), q = transfer(c, d, tb.areaT, dt), Wt = q > 0 ? q * wk * dt : 0; d.U -= Wt; acc.eNet -= Wt; transfer(c, d, tb.areaW, dt); this.p3 = (this.p3 || PA) + (c.p - (this.p3 || PA)) * Math.min(1, dt / 0.03);
        const [m, E] = tb.step(dt, Wt / dt, P.mode === 'fixed' ? 0.08 : 1, this.pl.p, ab); mI = m / dt; if (this.abK) { ab.m -= m; ab.mb -= m * ab.yb; ab.mf -= m * ab.yf; ab.U -= m * ab.h; acc.eNet += E - m * ab.h; } else { acc.mNet += m; acc.eNet += E; }
      }
      if (this.open) for (const c of this.cyl) { const b = c.bcF; mI -= b.md; if (!this.abK) { acc.mNet -= b.md * dt; acc.eNet -= b.H * dt; } }
      const mE = mI; if (this.abK) mI = this.mdA; this.mThr = mI; { const w = this.w * dt; this.maf += (mI - this.maf) * Math.min(1, dt / 0.008); this.mafS += (Math.min(P.mafMax / 1e3, Math.abs(this.maf)) - this.mafS) * Math.min(1, w * this.N / (4 * PI)); } /* エアフロ: 熱線は細い迂回路の中にあり、速い脈動は約 8 ms でならされる (目安)。流れの向きは分からないので、逆流も吸った量に数える。mafMax で頭打ち */ mI += LEAK[P.air] * (mE - mI); // mI: ここから先は音の記録用。吸い込み口の流れ + 箱から漏れるエンジン側の脈動
      let mO = this.bcM[1].md, eO = this.bcM[1].H; const S = this.sil;
      if (S.length) { const At = PI / 4 * (P.tailD / 1e3) ** 2; for (let k = 0; k < S.length - 1; k++) transfer(S[k], S[k + 1], 0.75 * At, dt); const L = S[S.length - 1]; mO = transfer(L, this.amb, 0.8 * At, dt); eO = mO * (mO > 0 ? L.h : this.amb.h); }
      { const a = Math.min(1, dt / 0.02); this.mSil += (Math.abs(mO) - this.mSil) * a; // サイレンサーの壁へ逃げる熱
        S.forEach((v, k) => { const h = silH(this.mSil, (k ? P.tailD : P.rpD) / 1e3, v.D, v.T), q = h * v.As * (v.T - v.Tw) * dt; v.U -= q; acc.eNet -= q; v.hs += h * dt; v.qs += q; });
        const c = M.cat, at = x => M.p[Math.min(M.n - 1, Math.max(0, Math.floor(x / M.dx)))]; acc.dp = acc.dp || [0, 0, 0, 0, 0, 0, 0, 0]; const D = acc.dp; D[0] += this.dp.p * dt; if (c) { D[1] += at(c.x0 - M.dx) * dt; D[2] += at(c.x1 + M.dx) * dt; D[4] += M.T[Math.max(0, Math.floor(c.x0 / M.dx) - 1)] * dt; D[5] += M.T[Math.min(M.n - 1, Math.floor(c.x1 / M.dx) + 1)] * dt; } D[3] += (S.length ? S[0].p : PA) * dt; D[6] += (S.length ? S[S.length - 1].T : M.T[M.n - 1]) * dt; D[7] += M.T[M.n - 1] * dt; }
      this.tSen += dt; if (++this.nSen >= 16) { this.sensors(this.tSen); this.nSen = this.tSen = 0; }
      acc.mNet -= mO * dt; acc.eNet -= eO * dt;
      for (const c of this.cyl) { if (this.itb) { add(this.mouth, c.bcF); } else add(this.plOf(c.i), c.bcU); add(this.primaryEnd(c.i), c.bcO); }
      this.sec.forEach((s, k) => { add(this.jun[k], this.bcS[k][0]); add(this.col, this.bcS[k][1]); }); add(this.dp, this.bcM[0]); add(end, this.bcM[1]);
      for (const v of this.vols) v.update();
      // 気筒と管
      const th0 = this.cyl[0].th; let T = 0; for (const c of this.cyl) { c.advance(dt); T += c.torque; } this.gaskets(dt);
      for (const c of this.cyl) { if (this.itb) this.fun[c.i].step(dt, c.bcF, c.bcG); c.pin.step(dt, c.bcU, c.bcI); c.pex.step(dt, c.bcE, c.bcO); }
      this.sec.forEach((s, k) => s.step(dt, ...this.bcS[k])); M.step(dt, ...this.bcM);
      this.torque = T; acc.t += dt; acc.map += this.mp * dt; acc.tq += T * dt; this.time += dt;
      // 記録 (1番気筒の角度基準)
      let th = this.cyl[0].th; if (th < th0) th += 720;
      for (let d = Math.floor(th0) + 1; d <= Math.floor(th); d++) this.xt.forEach((x, k) => x.a.set([this.pin[0], this.pex[0], M][k].p, (d % 720) * x.n));
      for (let b = Math.floor(th0 * 2) + 1; b <= Math.floor(th * 2); b++) this.tail[b % 1440] = this.mOut + (mO - this.mOut) * Math.min(1, (b / 2 - th0) / Math.max(th - th0, 1e-9)); this.mOut = mO; for (let b = Math.floor(th0 * 2) + 1; b <= Math.floor(th * 2); b++) this.inl[b % 1440] = this.mIn + (mI - this.mIn) * Math.min(1, (b / 2 - th0) / Math.max(th - th0, 1e-9)); this.mIn = mI; // 刻みの間は直線でつなぐ
      this.airNoise(mT); for (let b = Math.floor(th0 * 2) + 1; b <= Math.floor(th * 2); b++) { this.hiss[b % 1440] = this.hA; this.hiss[1440 + b % 1440] = this.hF; }
      // クランク軸に出てくるトルク: ガスと往復部品がコンロッドを通して回す力 − カムがスプリングを縮める力 (戻るときは押し返される) − 摩擦と補機
      const Tv = this.camWork / (dt * this.w), Tf = this.fmep() * this.Vd * this.N / (4 * PI), Tb = T - Tv - Tf; acc.valve += Tv * this.w * dt; acc.fric += Tf * this.w * dt;
      if (P.mode !== 'fixed') {
        const w0 = this.w, Tl = roadLoad(P, this.Vd * this.N, w0); T = Tb - Tl; let Ts = 0; if (this.starter > 0) { this.starter -= dt; T += Ts = this.starterTorque(this.w); this.fired = this.w > Math.max(65, 0.7 * P.idleRpm * PI / 30) ? (this.fired || 0) + dt : 0; if (this.fired > 0.3) this.starter = 0; /* 1発かかっただけでは切らない。回り続けてから離す (回っている間は、空回りのクラッチで力は伝わらない) */ }
        if (!(this.fill && this.wait > 0)) this.w += T / P.inertia * dt; shake(this, this.w, Tl, dt, P.inertia, this.Vd * this.N); if (this.w < 6) { this.w = 6; this.stalled = this.starter <= 0; } else if (this.w > 40) this.stalled = false; if (this.w > 1400) this.w = 1400; acc.dyno += Tb * 0.5 * (w0 + this.w) * dt; acc.ang += w0 * dt; // クランク軸の仕事 = 軸のトルク × 回った角度。止まったら stalled。逆回転は扱わない
      } else { acc.dyno += Tb * this.w * dt; acc.ang += this.w * dt; this.w = P.rpm * PI / 30; this.stalled = false; } // 回転を一定に保つダイナモが、止めるのに要るトルク
      if (P.mode !== 'fixed') { this.cW = (this.cW || 0) + Tb * this.w * dt; const g = 720 / this.N; if (Math.floor((th0 + 180) / g) !== Math.floor((th + 180) / g)) this.beat(); }
      if (th0 < 540 && th >= 540) this.endCycle();
      return dt;
    }
    /** 1気筒の爆発ごとに、直前のクランク2回転 (全気筒が1回ずつ燃える間) の軸の仕事から出力を出し、続く全気筒分の平均の一番高いところを this.hi = [W, rpm] に残す。空ぶかしは十数サイクルで吹け切るので、1サイクルに1回の測定では頂点を逃す */
    beat() {
      const b = this.beats || (this.beats = []), N = this.N; b.push([this.cW, this.time]); if (b.length > N + 1) b.shift(); if (b.length <= N) return; const t = this.time - b[0][1]; const q = this.rolls || (this.rolls = []); q.push([(this.cW - b[0][0]) / t, 120 / t]); if (q.length > N) q.shift(); if (q.length < N || this.starter > 0 || !this.key || this.syn < 900) return; const m = k => q.reduce((s, x) => s + x[k], 0) / N, w = m(0); if (!(this.hi && this.hi[0] >= w)) this.hi = [w, m(1)];
    }
    endCycle() {
      const C = this.cyl.map(c => c.stats), a = this.acc; this.cycle++; this.walls(a.t);
      const [m1, E1] = this.stored(); let q = 0; for (const p of this.pipes) q += p.Q;
      const massErr = (m1 - a.m0 - a.mNet) / this.Vd, energyErr = (E1 - a.E0 - (a.eNet + a.qf - a.Q - a.W - (q - a.q0))) / Math.max(a.qf, 1), map = a.map / a.t, t = a.t;
      this.tailLast = this.tail; this.tail = new Float32Array(this.tailLast); this.inlLast = this.inl; this.inl = new Float32Array(this.inlLast); this.hissLast = this.hiss; this.hiss = new Float32Array(this.hissLast); this.xtLast = this.xt; this.xt = this.newXT(); this.resetAcc();
      const settle = this.wait > 0; if (settle) this.wait--; if (this.part) { this.part = false; return; } if (C.some(c => !c)) return;
      const N = this.N, sum = k => C.reduce((s, c) => s + c[k], 0), avg = k => { const v = C.map(c => c[k]).filter(Number.isFinite); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : NaN; }, max = k => Math.max(...C.map(c => c[k]));
      const Vt = this.Vd * N, W = sum('W'), fm = this.fmep(), Tq = a.dyno / a.ang, Pw = a.dyno / t, /* 出力 = クランク軸の仕事 ÷ 時間。トルク = 仕事 ÷ 回った角度 */ fuel = sum('mfuel');
      const lagMax = this.lagMax, lagMin = this.lagMin; this.lagMax = this.lagMin = this.lag;
      const cut = this.cutN > 0, off = this.offN > 0 || settle; if (cut) this.cutN--; if (this.offN > 0) this.offN--;
      this.stats = { cut, off, settle, boost: this.tb ? this.tb.bv.p - PA : 0, tbw: this.tb ? this.tb.w : 0, tbT: this.tb ? this.tb.bv.T : TA, p3: this.p3 || PA, rpm: a.ang / t * 30 / PI, Wshaft: a.dyno, Wgas: a.W, Wvalve: a.valve, Wfric: a.fric, gasTq: (W - fm * Vt) / (4 * PI), torque: Tq, power: Pw, imep: W / Vt, pmep: sum('Wp') / Vt, fmep: fm, bmep: W / Vt - fm, ve: sum('mair') / (P0 / (RA * T0) * Vt), fuel, W, qw: sum('Q'), qf: sum('qf'), map,
        bsfc: Pw > 0 ? fuel / t / Pw * 3.6e9 : NaN, etaB: fuel > 0 ? (W - fm * Vt) / (fuel * LHV) : NaN, pmax: avg('pmax'), egt: sum('mTex') / sum('mex'), Tbmax: max('Tbmax'), ca10: avg('ca10'), ca50: avg('ca50'), ca90: avg('ca90'),
        lagMax, lagMin, Tin: this.tb ? this.tb.Ti : 0, Tcmp: this.tb ? this.tb.Tc : 0, Tc: this.heat.Tc, To: this.heat.To, Th: this.heat.Th, Tl: this.heat.Tl, fan: this.heat.fan, oilP: oilPress(this.P, this.w, this.heat.To), knock: max('knock'), xr: avg('xr'), lam: avg('lam'), up: avg('up'), spark: avg('spark'), maf: this.mafS, sens: { ...this.sens }, o2: this.o2a, ex: a.dp ? a.dp.map(x => x / t) : null, sparkE: avg('sparkE'), miss: C.filter(c => !(c.ca50 === c.ca50)).length / N, tInj: avg('tInj'), duty: avg('tInj') / t, jump: max('jump'), bounce: max('bounce'), surge: max('surge'), massErr, energyErr, misfire: this.P.combustion && C.some(c => !(c.ca50 === c.ca50)), veCyl: C.map(c => c.mair / (P0 / (RA * T0) * this.Vd)) };
    }
    runSteady(maxCycles, tol) {
      let prev = 0, ok = 0, Tp = 0, o2 = 1; // 出力、壁温、O2 センサーの補正が落ち着くまで回す
      for (let n = 0; n < (maxCycles || (this.tb || this.learning || this.o2Seek ? 70 : 30)); n++) {
        const c0 = this.cycle; while (this.cycle === c0) this.step(); const s = this.stats; if (!s) continue;
        const x = s.imep + 1e5 * s.ve + 5 * s.boost, Tw = s.Th + s.Tl + s.To; ok = Math.abs(x - prev) < (tol || 0.004) * Math.abs(x) && Math.abs(Tw - Tp) < 0.8 && Math.abs(this.o2a - o2) < 0.002 && !this.o2Seek && !this.learning ? ok + 1 : 0; prev = x; Tp = Tw; o2 = this.o2a; if (ok >= (this.tb ? 4 : 2) && n > 5) break;
      }
      return this.stats;
    }
    /** 点火時期を CA50 = 8 deg に合わせ、ノックすれば消えるまで遅らせる */
    tuneSpark() {
      this.P.spark = Math.max(4, this.sparkMap()); this.P.autoSpark = false; this.runSteady(12);
      for (let i = 0; i < 6; i++) { const s = this.stats; if (!(s.ca50 === s.ca50)) break; const d = s.ca50 - 8; if (Math.abs(d) < 1) break; this.P.spark = Math.min(60, Math.max(-10, this.P.spark + 0.9 * d)); this.runSteady(2); }
      let lim = false; while (this.stats.knock > 0.02 && this.P.spark > -10) { lim = true; this.P.spark -= 2; this.runSteady(2); }
      this.stats.knockLimited = lim; return this.stats;
    }
  }

  /** マップ作り (現車合わせ): 1つの回転で、スロットル (ターボは過給圧も) を変えながら、狙いの λ を正しく保って回し、吸った割合と、tune なら最適な点火時期を測る */
  function calibrate(P, rpm, tune) {
    const pts = []; for (const [th, b] of [...(rpm <= (P.thrType === 'itb' ? 3000 : 2000) ? [[0, 0], [1, 0], ...(P.thrType === 'itb' ? [[2, 0]] : [])] : []) /* アイドルの低い吸気圧まで実測する */, [3, 0], [7, 0], [14, 0], [30, 0], [100, 0], ...(P.turbo ? [[100, 0.5], [100, 1]] : [])]) {
      const e = new Engine({ ...P, maps: null, ecu: 'racing', autoSpark: true, mode: 'fixed', rpm, throttle: th, dx: Math.max(50, P.dx), ...(P.turbo ? { boost: P.boost * b } : {}) }), s = e.runSteady(P.turbo ? 24 : 16, 0.006), l = e.mapS / P0; let d = 0, r = 0; for (const c of e.cyl) r += c.knockRet / e.N;
      if (s) pts.push({ l: s.map / P0, ve: s.ve * P0 / s.map / iatK(P, s.map / P0 * rpm / 1000), ign: Math.min(60, Math.max(-10, e.sparkMap() + e.tuneI - r)) }); }
    pts.sort((a, b) => a.l - b.l); const at = (l, k) => { let i = 0; while (i < pts.length - 2 && pts[i + 1].l < l) i++; const a = pts[i], b = pts[i + 1]; return a[k] + (b[k] - a[k]) * Math.min(1, Math.max(0, (l - a.l) / Math.max(1e-6, b.l - a.l))); };
    const itbMid = v => { if (rpm <= 3000 && P.thrType === 'itb' && !P.turbo) v[2] = Math.min(v[3], Math.max(v[2], 2 * at(0.5 * (MAP_L[2] + MAP_L[3]), 've') - v[3])); return v; }; // 気筒別スロットルのアイドルは負荷 0.6 と 0.8 の間を使い、吸う割合が曲がって変わる。間の値が合うように下のマスを決める
    // 全開の吸気圧は大気圧より少し低く、マスとマスの間に来る。気筒別スロットルでは、その手前のマスとの間で吸う割合が大きく変わるので、内挿したときに全開の測定値が出るように、上のマスを決める
    const ve = itbMid(MAP_L.map(l => at(l, 've'))), top = pts[pts.length - 1], j = MAP_L.findIndex(l => l > top.l) - 1; if (j >= 0 && !P.turbo) { const f = (top.l - MAP_L[j]) / (MAP_L[j + 1] - MAP_L[j]); if (f > 0.25) ve.fill(Math.min(2, Math.max(0.1, ve[j] + (top.ve - ve[j]) / f)), j + 1); }
    return { ve, ign: tune ? MAP_L.map(l => at(l, 'ign')) : null };
  }
  return { setAir, airP, iatK, Engine, intercooler, icEta, roadK, roadLoad, clutch, exLam, o2Volt, o2Step, O2_HOT, O2_TAU, catGeom, catConv, catH, silH, CAT_Q, viscosity, EXBEND, skinH, skinQ, bayHeat, finM, vvtMap, MAP_R, MAP_L, MAP_N, mapCells, mapAt, ignMap, lamMap, fuelStage, usesMaf, o2Loop, calibrate, GASKET, GK_AREA, gasketLim, ecuLambda, ecuTunes, ecuIgn, dashpot, revHyst, revSpark, boostCut, BLOCK, Heat, oilPress, extraFriction, frictionK, shake, blockKg, FSP, CAMDRIVE, VALVE_HEAD, SEAT, ARR, svGeom, svMaxCR, UNEVEN, KNUCKLE, arrange, roughF, bendK, FINISH, valveTrain, newValve, valveStep, springMass, VN, IGN, sparkEnergy, sparkOK, AIRBOX, vapFrac, ramP, carbFuel, carbMain, Turbo, Pipe, Volume, boundary, joint, newBC, orificeFlux, flameGeometry, laminarSpeed, mixR, mixA, mixB, T0, tempFromE, DEFAULTS, HOT, P0, T0, LHV, AFR };
}
if (typeof module !== 'undefined') { module.exports = engineCoreFactory(); module.exports.factory = engineCoreFactory; }
