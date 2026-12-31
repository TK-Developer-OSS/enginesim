'use strict';
/* 粒が回すエンジン。
 * クランクは GPU で回る (gas.js の crank)。力は、粒がピストンに当たって跳ね返るときの力積、摩擦、走行負荷、セル、動弁の反力。噴射と点火も GPU の ECU が決める。
 * 動弁とターボも GPU にある (valves, turbo)。ここで計算するのは、アクセルに追いつくスロットル、キャブ、管壁の温度と、GPU へ渡す部品の値。クランクの角度 th と回転 w は GPU の答えの写しで、
 * 答えが届くまでの数コマは、最後に分かった回転のまま進んだと見込む (sync が直す)。th や w に外から値を入れると、次の刻みで GPU のクランクもその値になる。 */
class GrainDrive {
  constructor(geo, core) { this.geo = geo; this.core = core; this._th = 0; this._w = 100; this.force = true; this.held = false; this.redo = false; this.y = { ep: 0, R: 0, Q: 0, t: 0, C: 0 }; this.cyc = NaN; // force: 次の刻みで角度と回転を GPU へ指定する、held: 毎刻み指定する (実速度の間は性能計算の回転に従う)、redo: 平均を取り直す、y: 見込みの積算
     this.thr = 0; this.pedal = 0; this.iscI = 0.3; this.isc = 0; this.cut = false; this.stats = null; this.map = 1e5; this.knock = 0; this.Tex = 900; this.Tw = new Float32Array(64).fill(700); this.time = 0; this.key = true; this.crank = this.stopped = false; this.tCrank = 0; this.p34 = [1.2e5, 1.05e5]; this.tb = null; this.hot = [480, 400, 363, 368, 0]; // 壁・冷却水・油の温度 K とファン (性能計算の熱のつり合いから)
    this.c = Array.from({ length: 16 }, () => ({ left: 0, need: 0, pm: 0, spark: 0, dil: 1, air: 0, fuel: 0, xr: 0, p: 1e5, T: 350, b: 0, xb: 0 })); this.roll = this.rollV = 0; this.wb = NaN;
    this.lastV = null; this.rec = Array.from({ length: 32 }, () => new Float32Array(1440 * (1 + core.VN)).fill(NaN)); }
  get th() { return this._th; } set th(v) { if (Math.abs(v - this._th) > 1e-9) { this._th = v; this.force = true; } }
  get w() { return this._w; } set w(v) { if (v !== this._w) { this._w = v; this.force = true; } }
  /** 動弁の設定が変わったら、記録した動きを捨てる */
  resetValves() { this.rec.forEach(r => r.fill(NaN)); }
  /** GPU が書いた弁の動きを、0.5°ごとの記録に残す (描画用)。L: 1行 = クランク角, 弁ごとに [位置, 節の変位 ×5] */
  record(L, W) {
    const M = 1 + this.core.VN, N = this.geo.N; if ((W - 1) / 12 !== N) return; let q = this.lastV && this.lastV.length === W ? this.lastV : null;
    for (let j = 0; j + W <= L.length; j += W) { const p = L.subarray(j, j + W); if (q) { const dth = ((p[0] - q[0]) % 720 + 1080) % 720 - 360; if (dth > 0 && dth < 20) for (let i = 0; i < N; i++) { const b1 = ((p[0] + this.geo.cyl[i].off) % 720) * 2, b0 = b1 - dth * 2; for (let b = Math.floor(b0) + 1; b <= b1; b++) { const f = (b - b0) / (dth * 2), o = (b + 1440) % 1440 * M; for (let k = 0; k < 2; k++) { const r = this.rec[i * 2 + k], v = 1 + (i * 2 + k) * 6; for (let m = 0; m < M; m++) r[o + m] = q[v + m] + (p[v + m] - q[v + m]) * f; } } } } q = p; }
    if (q) this.lastV = q.slice();
  }
  /** 角度 a (その気筒の角度) での、記録したバルブの位置 [m] とスプリングの節の変位。記録がなければカムの形から */
  valveAt(i, k, a) {
    const M = 1 + this.core.VN, r = this.rec[i * 2 + k], b = Math.floor(a * 2) % 1440, f = a * 2 - Math.floor(a * 2), p = b * M, q = (b + 1) % 1440 * M, o = new Float32Array(M);
    if (Number.isFinite(r[p]) && Number.isFinite(r[q])) for (let j = 0; j < M; j++) o[j] = r[p + j] + (r[q + j] - r[p + j]) * f; else { const x = this.geo.camLifts(a)[k]; for (let j = 0; j < M; j++) o[j] = x * (1 - j / M); }
    return o;
  }
  /** 性能計算の状態を初期値として借りる (その後は粒の力だけで動く) */
  seed(live, stats) { this.tb = this.geo.P.turbo ? new this.core.Turbo(this.geo.P) : null; if (this.tb && live.tb) this.tb.load(live.tb); this.w = Math.max(live.w, 20); this.thr = live.thr; this.map = live.map; if (stats) { const m = stats.fuel / this.geo.N; this.c.forEach(c => { c.trap = m * this.core.AFR * (stats.lam || 1); }); } this.stats = null; this.redo = true; this.sd = true; }
  /** セルモーターで始動する。燃料は冷えた始動と同じく濃いめに噴く */
  start() { this.key = true; if (this.w > 65) return; this.crank = this.runup = true; this.tCrank = 0; this.stopped = false; this.iscI = 0.5; const g = this.geo, m = 1.18 * g.Vd * 0.8; this.startKg = 1.4 * m / (this.core.AFR * 0.9); this.c.forEach(c => { c.trap = m; c.lam = 0.8; }); }
  /** 止まったまま、または止まっていく途中か */
  get slow() { return this.crank || this.w < 45; }
  /** 1刻み進めて、粒に渡す境界条件を返す */
  step(dt, mg) {
    const g = this.geo, P = g.P, N = g.N, w = this._w, rpm = Math.abs(w) * 30 / Math.PI, th0 = this._th, dth = w * 180 / Math.PI * dt, fwd = dth > 0, y = this.y, set = this.force || this.held; this._th = (th0 + dth + 720) % 720; this.time += dt; if (set) y.ep++; y.R += dth; y.Q += y.C * dt; y.t += dt;
    // アクセル、アイドル制御、燃料カット
    const ped = P.mode === 'racing' ? this.pedal : P.throttle; this.thr += (ped - this.thr) * Math.min(1, dt / 0.04);
    const E = this.ecu; this.isc = E ? (ped < 1 || P.mode === 'load' ? E.isc : 0) : this.isc; this.cut = E ? E.cut : false; const carb = P.fuel === 'carb'; // アイドル弁と燃料カットは GPU の ECU の指令
    const Sp = g.S * Math.abs(w) / Math.PI, H = this.hot; if (!set) this.roll += this.rollV * dt; // 本体の傾きも、次の答えが届くまでの見込み
    if (this.runup) { this.tCrank += dt; if (!this.key || (!this.crank && this.w < 20)) this.runup = false; } // 吹け上がりきるまで (終わりは app.js が決める)
    if (this.crank) { if (w > 65 || this.tCrank > 4) this.crank = false; } // エンジンが自分で回り始めたらセルを切る。4秒でかからなければあきらめる
    if (this.gk && this.gk.some(x => x >= 1)) { const o = this.gkv = new Array(16).fill(0), p = 1.7 * 0.7 * this.core.GK_AREA; this.gk.forEach((x, i) => { if (x < 1 || i >= N) return; const j = g.gkTo(i), f = Math.min(0.9, p / (Math.PI * P.bore / 1e3 * Math.min(0.003, Math.max(2e-4, g.volume((this.th + g.cyl[i].off) % 720, i) / g.Ap)))); o[i] = (j < 0 ? 99 : j + 1) + f; if (j >= 0 && !o[j]) o[j] = i + 1 + f; }); } else this.gkv = null; // 抜けたガスケットのすき間 (1.7: 音速で吹き出す流れと、壁に当たる粒の数の比)
    const o = this.flow({ dt, th: this._th }); o.t = this.time; o.gk = this.gkv; o.Tw = H[0]; o.hs = this.hSil; o.la = this.core.roadK(P, g.Vd * g.N).a; o.oxOn = +P.o2s && P.fuel !== 'carb' && this.sens && this.sens.T > this.core.O2_HOT ? P.ecu === 'racing' ? 2 : 1 : 0; o.oxM = Math.PI / 4 * (P.exD / 1e3) ** 2 * (P.exL / 1e3 + 0.05) * 101325 / (287 * Math.max(500, this.Tex)); /* 枝管にたまっているガス kg */ o.Tl = H[1]; o.vk = Math.log(Math.max(2e4, this.map || 101325) / 101325) / 3905; o.lat = P.fuel === 'di' ? 373e3 : 250e3; /* 液のガソリンが蒸気になるまでに空気から奪う熱は、潜熱 350 kJ/kg (吸気管に噴くときは壁に付かない 65 %) と膨らむ仕事 23 kJ/kg。寒いと蒸発しきれないので、GPU が温度に応じて減らす。そのうち 142 kJ/kg は液の粒が冷たいことで奪うので、残りの分だけを引く */ const [PA, TA] = this.core.setAir(P), air = this.core.AIRBOX[P.air], md = this.c.slice(0, N).reduce((x, c) => x + (c.trap || 0), 0) * rpm / 120, src = { p: PA + this.core.ramP(P, this.w) - (g.abK ? g.abK[1] * md * md : 0), T: TA + this.core.bayHeat(air[4], P.wind) }; // エアクリーナーの後ろの圧力と温度
    o.src = [src.p, src.T]; if (this.sd) { this.sd = false; const t = this.tb, b = t && t.bv; o.seed = { cm: [g.vvt, g.vvtE], tb: t && [t.w, t.md, b.m, b.U, b.p, b.T, t.wg, t.wgI, t.ang, 0, 0, 0, 0, 0, 0, 0, this.p34[0], this.p34[1], this.Tex], trap: this.c[0].trap }; }
    // 低回転 (始動や止まりかけ) では、ガソリンは気化しきらずに弁の裏へ付き、弁が開くと空気と一緒に入る。粒のガソリンは気体として広がるので、この間は弁の裏から出す
    const film = o.film = rpm < 700 && P.fuel !== 'di';
    if (carb && !film && P.combustion && !g.itb) for (let k = 0; k < g.nP; k++) o.inj[k] = this.core.carbFuel(P, 0, PA - this.map, g.throttleOnly(k, this.thr, this.isc)); // キャブのスロー: スロットルの後ろの負圧で燃料が出る。メインは GPU で、通る粒の瞬間の流れから決まる (gas.js の ecu)
    for (let i = 0; i < N; i++) {
      const c = this.c[i], a = (this.th + g.cyl[i].off) % 720, b = a - dth, cross = x => fwd && b < x && a >= x;
      if (carb && g.itb && P.combustion) o.inj[i] = film ? 0 : this.core.carbFuel(P, 0, PA - this.map, g.throttleOnly(i, this.thr, this.isc));
      if (cross(540)) { const k = Math.min(1, c.kn || 0); c.kn = 0; this.knock += (k - this.knock) * 0.15; if (k > 0.02) c.ret = Math.min(20, (c.ret || 0) + 1.5); } // ノックを検知したら点火を遅らせる (点火時期が自動のとき)
    }
    o.ecu = this.ecuInputs(o, dt, dth, rpm, ped, Sp, film); if (this.startKg) { o.start = this.startKg; this.startKg = 0; }
    o.ck = this.crankInputs(set); o.y = { ...y, w }; this.force = this.redo = false;
    return o;
  }
  /** GPU のクランクに渡す値。並びは gas.js の k0〜k6。摩擦は Chen-Flynn の式 */
  crankInputs(set) {
    const g = this.geo, P = g.P, C = this.core, Vt = g.Vd * g.N, k = C.frictionK(P, this.hot[3], this.hot[4], Vt), s = g.S / Math.PI;
    return [set ? 1 : 0, this._th, this._w, this.stopped ? 1 : 0, g.rc, g.lr, (g.volume(0, 0) - (g.sv ? g.sv.V : 0)) / g.Ap - g.pistonY(0, 0), g.Ap, P.inertia, this.hot[2], C.roadK(P, Vt).b, this.crank ? g.starterTorque(0) : 0,
      Vt / (4 * Math.PI), k.mu * (0.4e5 + C.CAMDRIVE[P.camDrive].f), k.mu * 0.005, k.mu * C.FSP * s, 0.0009e5 * s * s + k.q2, k.q1, k.c3, k.c0, k.wm, 0, C.finM(P.wind, P.inD / 1e3), g.art ? C.KNUCKLE * 0.027 : -1, this.roll, this.rollV, 1 / (4.5e3 * Vt), this.redo ? 1 : 0];
  }
  /** GPU の動弁とターボに渡す部品の値。並びは gas.js の M.vp の番号どおり */
  parts() {
    const g = this.geo, P = g.P, C = this.core, v = g.vt, D = C.CAMDRIVE[P.camDrive], u = this.vp || (this.vp = new Float32Array(64)), tb = this.tb, ic = C.intercooler(P), h = C.VALVE_HEAD[P.valveHead], cut = P.ecu === 'normal' && P.fuel !== 'carb' && P.facBoost > 0;
    u.set([...v.ks, ...v.mn, ...v.fr, v.lim, v.dmp, v.kc, v.m[0], v.m[1], P.springPre, Math.max(P.ivLift, P.evLift) / 1e3 + 0.003, 360 - P.ivo, 540 + P.ivc, P.ivLift / 1e3, 180 - P.evo, 360 + P.evc, P.evLift / 1e3, P.camAdv, g.twin ? P.camAdvE : P.camAdv, P.vvt ? 1 : 0, P.vvt === 2 ? 0.4 : 0,
      D.k * (P.head === 'OHV' ? 1 : g.arr.banks), D.z, D.b, (g.twin ? 5e-4 : 3e-4) * g.N + 8e-4, g.nv, P.ivD / 1e3, P.evD / 1e3, h[1], h[2], h[3], ...C.SEAT[P.seat], P.portK * g.nv * (g.sv ? 0.85 : 1), P.combustion && this.key && !(this.held && this.crank) ? 17.68e-3 * Math.pow(P.octane / 100, 3.402) : 0,
      tb ? P.turboD / 1e3 : 0, P.turbA * 1e-4, P.boost, ic.V, Math.PI / 4 * (P.fpD / 1e3) ** 2, C.mixR(0, 0), C.mixA(0, 0), C.mixB(0, 0), cut ? P.facBoost : 0, ic.a, ic.b, ic.lt, ic.Ts, ic.k, g.nvI / g.nv, P.idleRpm]); return u;
  }
  /** GPU の動弁とターボの状態を写す (表示と、次に作り直すときの初めの値) */
  mirror(cm, tb) { const g = this.geo, t = this.tb; g.vvt = cm[0]; g.vvtE = cm[1]; g.lag = cm[2] * 360 / Math.PI; this.bcut = tb[10] > 0; if (t) { t.w = tb[0]; t.md = tb[1]; const b = t.bv; b.m = tb[2]; b.U = tb[3]; b.p = tb[4]; b.T = tb[5]; t.wg = tb[6]; t.wgI = tb[7]; t.ang = tb[8]; } }
  /** GPU のクランクの答え ck を受け取る。y: その刻みを送ったときの見込み。以後に送った分は、回転の直しも含めて進め直す */
  sync(y0, ck) {
    const y = this.y; if (!y0 || y0.ep !== y.ep || this.force || this.held) return; const D = 180 / Math.PI, e = ck[1] - (y0.w + y.C - y0.C); y.C += e; this._w += e;
    this._th = (((ck[0] + y.R - y0.R + (y.C * (y.t - y0.t) - (y.Q - y0.Q)) * D) % 720) + 720) % 720; this.rollV = ck[9]; this.roll = ck[8] + ck[9] * (y.t - y0.t); this.stopped = ck[6] > 0 && !this.crank;
    if (ck[15] !== this.cyc) { if (ck[15] > 0 && !Number.isNaN(this.cyc)) this.endCycle(ck[22], ck[18], ck[19]); this.cyc = ck[15]; }
  }
  /** GPU の ECU に渡すセンサーの値と設定。並びは gas.js の e0〜tdc。角度と回転は GPU のクランクから直接読む */
  ecuInputs(o, dt, dth, rpm, ped, Sp, film) {
    const g = this.geo, P = g.P, C = this.core, N = g.N, u = this.eu || (this.eu = new Float32Array(60)), carb = P.fuel === 'carb', di = P.fuel === 'di', mech = P.ign.startsWith('points'), f = (x) => x ? 1 : 0, cm = C.carbMain(P);
    u.set([0, 0, f(P.combustion), f(this.key), P.vortex, f(g.nvI > 1), di ? P.diStart : P.injStart, P.injFlow / 60e6 * 745 * (di ? 0.45 * Math.sqrt(P.diP * 98066.5 / 3e5) : 1),
      (P.ecu !== 'racing' && P.facInj ? P.injFlow / P.facInj : 1) * (P.ecu === 'sub' ? 1 + P.scFuel / 100 : 1), C.ecuIgn(P), P.revLimit, C.revHyst(P) * (P.ecu === 'racing' && P.fuel !== 'carb' ? -1 : 1), g.Vd / 298.15 * C.iatK(P, this.map / C.P0 * rpm / 1000), C.sparkEnergy(P, rpm, N), Sp, P.autoSpark ? -999 : P.spark,
      (this.ve0 || 0) / C.iatK(P, this.map / C.P0 * rpm / 1000), C.IGN[P.ign].sc, cm[0], f(C.IGN[P.ign].dur < 0.5), f(film), f(ped < 1), f(this.thr < 3), f(this.crank), carb ? 2 : di ? 1 : 0, f(g.itb), f(mech), cm[1]]);
    for (let i = 0; i < N; i++) { u[28 + i] = g.cyl[i].off; u[44 + i] = g.tdc[i]; } return u.slice();
  }
  /** 火花が飛んでいる気筒。放電の長さは点火方式で決まる */
  sparking(th) { const d = Math.max(6, Math.abs(this.w) * 180 / Math.PI * 1e-3 * this.core.IGN[this.geo.P.ign].dur); return this.c.map((c, i) => { if (i >= this.geo.N || !c.spark || c.sparkE < 2e-3 || !this.geo.P.combustion) return false; const a = (th + this.geo.cyl[i].off - 720 + c.spark + 1440) % 720; return a < d; }); }
  /** スロットルの開き、星形のコンロッド、曲がった弁など、粒に渡す条件 */
  flow(o) {
    const g = this.geo, P = g.P, open = i => Math.min(1, g.throttleArea(i, this.thr, this.isc) / (Math.PI / 4 * (P.thrD / 1e3) ** 2)); for (const k of ['inj', 'be', 'tp', 'bi', 'bo', 'tc']) o[k] = new Array(g.N).fill(0); if (!g.itb) for (let k = 0; k < g.nP; k++) o.tc[k] = open(k);
    for (let i = 0; i < g.N; i++) { if (g.itb) o.tc[i] = Math.min(1, open(i) * (P.thrD / P.inD) ** 2); if (g.art) { o.be[i] = g.arr.beta[i] * Math.PI / 180; o.tp[i] = this.artTop(i); } const b = this.bent && this.bent[i]; if (b) { o.bi[i] = b[0]; o.bo[i] = b[1]; } } return o;
  }
  /** 角度 th の形 (描画用)。弁は GPU の動きの記録から */
  at(th, dt) {
    const g = this.geo, z = () => new Array(g.N).fill(0), o = { dt, th, w: this.w, thr: 1 }; for (const k of ['h', 'li', 'le', 'inj']) o[k] = z();
    for (let i = 0; i < g.N; i++) { const a = (th + g.cyl[i].off) % 720; o.h[i] = (g.volume(a, i) - (g.sv ? g.sv.V : 0)) / g.Ap; const vi = this.valveAt(i, 0, a), ve = this.valveAt(i, 1, a), bt = this.bent && this.bent[i]; if (bt) { vi[0] = Math.max(vi[0], bt[0]); ve[0] = Math.max(ve[0], bt[1]); } o.li[i] = vi[0]; o.le[i] = ve[0]; (o.sp || (o.sp = []))[i] = [vi, ve]; }
    return o;
  }
  /** 星形: 上死点でのピストンの高さ (クランクの中心から) m */
  artTop(i) { const g = this.geo; if (this.artK !== g.art) { this.artK = g.art; this.tops = g.art.map((t, j) => { const b = g.arr.beta[j], B = b * Math.PI / 180, r = g.rc, L = g.lr, k = b ? this.core.KNUCKLE * 0.027 : 0, d = Math.asin(-r * Math.sin(B) / L), x = r * Math.sin(B) + k * Math.sin(B + d), y = r * Math.cos(B) + k * Math.cos(B + d), c = x * Math.cos(B) - y * Math.sin(B); return t[0] + x * Math.sin(B) + y * Math.cos(B) + Math.sqrt((L - k) ** 2 - c * c); }); } return this.tops[i]; }
  /** GPU の測定値を受け取る。m[i]: {n, p, T, air, fuel, xr, xb…}、m.ecu, m.ck: ECU とクランクの状態、y: その刻みを送ったときの見込み */
  feed(m, map, p34, y) {
    if (m.ck) { this.sync(y, m.ck); if (!this.sd) this.mirror(m.cm, m.tb); } if (p34) for (const k of [0, 1]) this.p34[k] += (p34[k] - this.p34[k]) * 0.02; this.map += (map - this.map) * 0.05;
    this.ecu = m.ecu; if (m.ecu && m.ecu.cut && Math.abs(this._w) * 9.5493 > this.geo.P.revLimit - 200) this.cutN = 3; /* レブリミット中のサイクルは平均に入れない */ m.forEach((x, i) => { const c = this.c[i]; c.kn = (c.kn || 0) + (x.kn || 0); Object.assign(c, { spark: x.spark, ret: x.ret, fire: x.fire, lam: x.lam, trap: x.trap || c.trap, need: x.need, injNow: x.inj, sparkE: this.eu ? this.eu[13] : 0, p: x.p, T: x.T, air: x.air, fuel: x.fuel, xr: x.xr, xb: x.xb }); });
  }
  /** 管壁の温度: 粒から受けた熱 − 送風とふく射で逃げる熱 (性能計算と同じ式。ヘッドの中のポートは冷却水で冷えるので除く)。鋼管 1.5 mm。本来は数分かかる変化を、熱容量を小さくして早める */
  heat(Q, Tgas, dt, regs, iX, fast) {
    const TA = this.core.setAir(this.geo.P)[1];
    { const c = this.core, g = this.geo, cat = c.catGeom(g.P), m = this.c.slice(0, g.N).reduce((x, y) => x + (y.trap || 0), 0) * Math.abs(this.w) / (4 * Math.PI) * 1.07, D = 0.156 * Math.cbrt(g.P.silV / 9); this.hSil = c.silH(m, g.P.tailD / 1e3, D, 700);
      if (cat && dt > 0) { const T = this.Tw[63], H = c.catH(T, cat.dh) * cat.ga * cat.L, C = Math.max(g.P.catV * 600 / (fast ? 3000 : 600), 2 * H * dt); /* 触媒の温度: 粒から受けた熱 + 燃え残りが燃える熱 − 外へ逃げる熱 */ this.Tw[63] = Math.min(1500, Math.max(TA, T + (Q[63] + (c.CAT_Q * m * c.catConv(T) - 8 * Math.PI * cat.D * cat.L * (T - TA)) * dt) / C)); } }
    if (Tgas > 200) this.Tex += (Tgas - this.Tex) * 0.02; if (!(dt > 0)) return; const C = 5850 / (fast ? 3000 : 600);
    for (let r = iX; r < regs.length; r++) { const R = regs[r], D = R.lp ? 2 * (R.lp < 0 ? R.r1 : R.r0) : R.r0 + R.r1, A = Math.PI * D * (R.L - Math.abs(R.lp || 0)), T = this.Tw[r], out = this.core.skinQ(T, this.core.skinH(this.geo.P.wind, D)); this.Tw[r] = Math.min(1400, Math.max(TA, T + Math.max(-40, Math.min(40, (Q[r] / A - out * dt) / C)))); }
  }
  /** 排気の同調: エキマニの長さと管内のガス温度 (音速) で決まる、反射波がちょうど戻る回転数と、今の回転数に合う温度 */
  tuning() { const P = this.geo.P, L = (P.exL + P.epL - 70) / 1e3 + 0.076, k = 0.0254 * 850 * (180 + P.evo), n = k / L * Math.sqrt(this.Tex / 950), rpm = this.w * 30 / Math.PI; return { rpm: n, Topt: 950 * (L * rpm / k) ** 2 }; }
  /** 1サイクル (720°) の平均。W: 負荷がクランクから受け取った仕事 (はずみ車にたまった分を含む) J、t: 時間 s */
  endCycle(W, t, pmax) {
    if (this.cutN > 0) { this.cutN--; this.stats = null; return; } if (!(t > 0)) return; const Tq = W / (4 * Math.PI), s = { torque: Tq, power: Tq * 4 * Math.PI / t, rpm: 120 / t, pmax, ve: this.c.slice(0, this.geo.N).reduce((x, c) => x + (c.trap || 0), 0) / (1.184 * this.geo.Vd * this.geo.N), lam: this.c[0].lam };
    this.stats = this.stats ? Object.fromEntries(Object.entries(s).map(([k, v]) => [k, Number.isFinite(v) && Number.isFinite(this.stats[k]) ? this.stats[k] + (v - this.stats[k]) * 0.4 : v])) : s; this.cycles = (this.cycles || 0) + 1;
  }
}
