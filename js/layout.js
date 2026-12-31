'use strict';
/** エンジンの3D配置。描画と粒子計算が同じ「区画 (region)」定義を共有する。
 *  世界座標 mm: X 横 (直列では 吸気 - / 排気 +)、Y 上、Z クランク軸 (前 +)。原点はクランク中心 (H型は2本の中間)。
 *  各気筒には、シリンダーの向きを Y、排気側を X とする座標があり、W(i, p) で世界座標に直す */
const V3 = { add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]], sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], mul: (a, k) => [a[0] * k, a[1] * k, a[2] * k], dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], len: a => Math.hypot(...a), norm: a => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; } };
const INJ_POS = 118, INJ_ANG = 35;        // インジェクター: 吸気バルブの何 mm 手前か、管に対する傾き °。ヘッドのすぐ外で、噴霧がバルブを向く
const PATH_N = 40; let PIPE_CELL = 14, CELL_N = 8; // 粒子計算のセル: 管の長さ方向 mm、筒内の1マスに入れる粒の数 (少なすぎると粒どうしが衝突せず、筒内の圧力がピストンへ正しく伝わらない)
/** 制御点を通る曲線を等弧長で標本化し、ねじれの少ない枠 (N, B) を付ける */
function makePath(pts, hint) {
  const d = [], n = pts.length, at = i => pts[Math.max(0, Math.min(n - 1, i))];
  for (let i = 0; i < n - 1; i++) for (let k = 0; k < 24; k++) {
    const t = k / 24, [a, b, c, e] = [at(i - 1), at(i), at(i + 1), at(i + 2)], h = V3.len(V3.sub(c, b)), m1 = V3.mul(V3.norm(V3.sub(c, a)), h), m2 = V3.mul(V3.norm(V3.sub(e, b)), h), t2 = t * t, t3 = t2 * t;
    d.push([0, 1, 2].map(q => (2 * t3 - 3 * t2 + 1) * b[q] + (t3 - 2 * t2 + t) * m1[q] + (3 * t2 - 2 * t3) * c[q] + (t3 - t2) * m2[q]));
  }
  d.push(pts[n - 1]); const s = [0]; for (let i = 1; i < d.length; i++) s.push(s[i - 1] + V3.len(V3.sub(d[i], d[i - 1])));
  const P = [], T = s[s.length - 1]; let j = 1;
  for (let i = 0; i <= PATH_N; i++) { const q = i / PATH_N * T; while (j < s.length - 1 && s[j] < q) j++; const k = (q - s[j - 1]) / (s[j] - s[j - 1] || 1); P.push(V3.add(d[j - 1], V3.mul(V3.sub(d[j], d[j - 1]), k))); }
  let N = hint || [0, 1, 0]; const F = [];
  for (let i = 0; i <= PATH_N; i++) { const t = V3.norm(V3.sub(P[Math.min(PATH_N, i + 1)], P[Math.max(0, i - 1)])); N = V3.sub(N, V3.mul(t, V3.dot(N, t))); if (V3.len(N) < 0.05) N = Math.abs(t[0]) < 0.8 ? V3.cross(t, [1, 0, 0]) : V3.cross(t, [0, 0, 1]); N = V3.norm(N); F.push({ p: P[i], n: N, b: V3.cross(t, N) }); }
  F.length_ = T; return F;
}

const LINK = { WALL: 0, PIPE: 1, VALVE: 2, AMBIENT: 3, JOIN: 4, SPLIT: 5, PLENUM: 6 };
/** old: 寸法だけを変えるときの前の配置。セルの数をそろえて、動いている粒をそのまま使えるようにする */
function buildLayout(P, e, old, grains = 60000) {
  const N = e.N, pitch = P.bore + 12, A = e.arr, pinA = i => ((A.beta[i] + A.off[i]) % 360 + 360) % 360, zc = A.row.map((r, i) => { // 左右の気筒はコンロッドの幅だけ前後にずれる。ピンを共有しないときは間に腕が入る
    const j = A.row.findIndex((q, k) => q === r && k !== i && A.deck[k] === A.deck[i]), st = A.radial || j < 0 ? 0 : Math.abs(pinA(i) - pinA(j)) < 1 ? 13 : 24; return ((A.rows - 1) / 2 - r) * pitch + (i < j ? st : -st); }), comp = e.Vc / e.Ap * 1e3, H0 = P.stroke / 2 + P.rod + 32 + comp, zf = Math.max(...zc) + P.bore / 2 + 14;
  // バンク: 傾き、裏返し、クランクの高さが同じ気筒の集まり
  const deckY = d => A.banks === 4 ? (d ? -1 : 1) * (P.bore / 2 + 132) : 0, bank = i => { const b = A.beta[i] * Math.PI / 180, c = Math.cos(b), s = Math.sin(b), m = A.mir[i]; return { b, m, y: deckY(A.deck[i]), X: [m * c, -m * s, 0], Y: [s, c, 0], cyl: [], deck: A.deck[i] }; }, banks = [], bk = A.beta.map((b, i) => { let k = banks.findIndex(q => q.b === b * Math.PI / 180 && q.deck === A.deck[i]); if (k < 0) k = banks.push(bank(i)) - 1; banks[k].cyl.push(i); return k; });
  const W = (i, p) => { const q = banks[bk[i]]; return [q.X[0] * p[0] + q.Y[0] * p[1], q.X[1] * p[0] + q.Y[1] * p[1] + q.y, p[2]]; }, Wd = (i, p) => { const q = W(i, p); q[1] -= banks[bk[i]].y; return q; };
  const G = { N, A, banks, bk, W, Wd, pinA, pitch, zc, comp, H0, zf, zr: Math.min(...zc) - P.bore / 2 - 14, xv: P.bore * 0.245, zv: 0, tilt: 0.23, camY: H0 + 92 + (P.valveLen - 108), itb: e.itb, open: e.open, regions: [] }, R = G.regions;
  // 点火プラグ先端の位置 mm (排気側へ, クランク軸方向へ)。SOHC はカムが中央を通るので、バルブの横から斜めに差す。4バルブは中央
  G.plug = [8, -22]; G.plugUp = [0.62, 0.77, -0.15];
  G.cam = [0, G.camY]; if (P.head === 'OHV') { const x = -P.bore / 2 - 24, d = P.stroke / 2 + 54, b = Math.abs(A.beta[0]) * Math.PI / 180; G.cam = b ? [-Math.sin(b) * d, Math.cos(b) * d] : [x, Math.sqrt(d * d - x * x)]; } // OHV: 直列はクランクの横、吸気側のブロックの中。V型と水平対向は左右のバンクの間に1本
  const sv = G.sv = e.sv; if (sv) { // サイドバルブ: 弁はシリンダーの吸気側の横に、傘を上にして並ぶ。カムはその真下
    G.cam = [-sv.xp, H0 - sv.H - P.valveLen - 25 - 17]; G.plug = [-P.bore / 2 - 6, 0]; G.plugUp = [0, 1, 0]; }
  if (e.twin) { // 4バルブ: 挟み角は 通常のツインカム 50°、ハイメカ 22° (代表的な大きさ)。カムはバルブの真上
    G.tilt = (P.head === 'HIMECA' ? 11 : P.head === 'DOHC5' ? 22 : 25) * Math.PI / 180; G.xv = P.bore * 0.215; G.zv = P.bore * 0.205; G.plug = [0, 0]; G.plugUp = [0, 1, 0]; const l = 131 + P.valveLen - 108; G.cams = [-1, 1].map(k => [k * (G.xv + Math.sin(G.tilt) * l), H0 + Math.cos(G.tilt) * l]); G.camY = G.cams[0][1]; G.cam = G.cams[1]; G.vl = l; if (P.head === 'DOHC5') G.v5 = [[-0.165 * P.bore, -0.285 * P.bore], [-0.315 * P.bore, 0], [-0.165 * P.bore, 0.285 * P.bore]]; /* 吸気弁3本の x, z。gas.js の V5 と同じ */ }
  const area = r => Math.PI * r * r;
  const pipe = (name, L, r0, r1, path, o) => { const r = Object.assign({ name, kind: 0, L: L / 1e3, r0: r0 / 1e3, r1: r1 / 1e3, path, T: 298, sp: 0, thr: 0, sType: 0, sTgt: 0, sArg: 0, sHole: 0, eType: 0, eTgt: 0, eArg: 0, eHole: 0 }, o); r.ns0 = Math.max(4, Math.min(160, Math.round(L / PIPE_CELL))); r.ns = old ? old.regions[R.length].ns : r.ns0; r.nl = old ? old.regions[R.length].nl : Math.min(r0, r1) > 55 ? 5 : r0 > 40 ? 3 : 2; /* 管の断面のマス。細かくすると1マスの粒が減り、見かけの粘さが増えて圧力の波が鈍る */ r.V = r.lp ? (area(r.lp > 0 ? r.r1 : r.r0) * Math.abs(r.lp) + area(r.lp > 0 ? r.r0 : r.r1) * (r.L - Math.abs(r.lp))) : area((r.r0 + r.r1) / 2) * r.L; R.push(r); return R.length - 1; };
  for (let i = 0; i < N; i++) R.push({ name: `cyl${i}`, kind: 1, L: 0, r0: P.bore / 2e3, r1: P.bore / 2e3, path: [{ p: W(i, [0, H0, zc[i]]), n: banks[bk[i]].X, b: banks[bk[i]].Y }], T: 500, sp: 0, ns: old ? old.regions[i].ns : 0, nl: old ? old.regions[i].nl : 0, V: e.cyl[i].g.V });
  // ヘッドの中のポート。h: 曲げ率が小さいほど管を立てて、まっすぐ入れる。粒が受ける曲がりの向きは、描く管の曲がりの外側に合わせる
  const lift = (B, L) => 2 ** (1 - B / 0.5) * Math.sqrt(L), port = (path, right, D, B, L, F, d0) => {
    const i = right ? PATH_N - 4 : 4, f = path[i], k = V3.sub(path[i + 3].p, V3.sub(V3.mul(f.p, 2), path[i - 3].p)), y = -V3.dot(k, f.n), z = -V3.dot(k, f.b), l = Math.hypot(y, z) || 1, c = B / D * 1e3; return { lp: (right ? 1 : -1) * L / 1e3, ky: y / l * c, kz: z / l * c, fs: Core.roughF(D, Core.FINISH[F].ks) }; };
  const iB = e.open ? 255 : N, nB = e.open ? 0 : e.nP, iP = e.open ? 255 : N + nB, iR = N + 2 * nB, iX = iR + N; // 気筒別スロットルでタンクなしのときは、吸気管が直接空気を吸う
  // 吸気: スロットルボディ → サージタンク → 吸気管
  const rad = A.radial, V = A.banks > 1, H = A.banks === 4, Lp = rad ? Math.ceil(N / 2) * P.inD * 1.65 + 20 : pitch * A.rows * 0.98 + 20 + (V ? 30 : 0), rp = Math.sqrt(P.plenum * 1e6 / (H ? 2 : 1) / Math.PI / Lp), xh = -P.bore / 2 - 34, run = Math.max(40, P.inL - 105), dx = run * 0.94, dy = Math.sqrt(run * run - dx * dx), z0 = Lp / 2, rt = P.thrD / 2;
  // タンクの中心: 直列は吸気側の上、V型は谷の上、水平対向は中央の上 (H型は上下に1つずつ)、星形はクランク室の後ろ
  const inn = W(0, [xh, H0 + 62, 0]), px = V || rad ? 0 : xh - dx - rp, py = rad ? 0 : V ? Math.max(inn[1] + 0.5 * run, banks[0].y + P.stroke / 2 + 100 + rp) : H0 + 62 + dy, zp = rad ? G.zr - 70 - z0 : 0;
  G.plenum = { x: px, y: py, r: rp, L: Lp, z0 }; G.thrL = 170; G.thrPos = 95; const thrZ = z0 + G.thrL - G.thrPos;
  // スロットル (キャブ) とタンク。キャブ2個のときは、前半と後半の気筒でタンクを分け、それぞれの端に付ける
  G.wet = P.fuel === 'carb' && !e.itb; /* 集合したキャブ: タンクの中も混合気 */ G.nB = nB; G.bodies = Array.from({ length: nB }, (_, b) => { const s = b && !H ? -1 : 1, y = H && b ? -py : py; return rad ? { p: [0, -rp - G.thrL, zp - z0 + rt + 8], c: [0, -rp - G.thrL + G.thrPos, zp - z0 + rt + 8], e: [0, -rp + 6, zp - z0 + rt + 8], d: [0, -1, 0] } : { p: [px, y, s * (z0 + G.thrL)], c: [px, y, s * thrZ], e: [px, y, s * z0], d: [0, 0, s] }; }); const tankOf = i => nB > 1 ? A.tank[i] : 0;
  for (let b = 0; b < nB; b++) { pipe(`スロットル${b + 1}`, G.thrL, rt, rt, makePath([G.bodies[b].p, G.bodies[b].e], [1, 0, 0]), { thr: e.itb ? 0 : G.thrPos / 1e3, sType: LINK.AMBIENT, eType: LINK.PIPE, eTgt: iP + b, eHole: rt / 1e3 }); }
  for (let b = 0; b < nB; b++) { const s = b && !H ? -1 : 1, y = H && b ? -py : py; pipe(`タンク${b + 1}`, nB > 1 && !H ? Lp / 2 : Lp, rp, rp, makePath([[px, y, zp + s * z0], [px, y, nB > 1 && !H ? s * 3 : zp - z0]], [1, 0, 0]), { sType: LINK.PIPE, sTgt: iB + b, sHole: rt / 1e3, eType: LINK.WALL, holes: N }); }
  for (let i = 0; i < N; i++) { const v = -G.xv, z = zc[i], hk = lift(P.ipB, P.ipL / 80), end = (sv ? [[-sv.x0 - 34, H0 - sv.H + 4 - 10 * hk, z + sv.yi], [-sv.xp - 26, H0 - sv.H - 34 - 6 * hk, z + sv.yi], [-sv.xp - 3, H0 - sv.H - 27, z + sv.yi], [-sv.xp, H0 - sv.H, z + sv.yi]] : [[xh, H0 + 28 + 34 * hk, z], [v - 30, H0 + 28 + 20 * hk, z], [v - 9, H0 + 28, z], [v, H0, z]]).map(p => W(i, p)); let ph, sg = 1, zh = z;
    if (V || rad) { // タンクの側面から出て、弧を描いてヘッドへ
      const q = end[0], y0 = H && tankOf(i) ? -py : py; sg = rad ? (i > 0 && i <= (N - 1) / 2 ? 1 : i ? -1 : 1) : Math.sign(q[0]); if (rad) { const k = sg > 0 ? i : N - i; zh = zp + z0 - 10 - P.inD * 0.82 * (2 * (k > (N - 1) / 2 ? 0 : k) + 1); }
      const a = [px + sg * (rp - 2), y0, zh]; ph = makePath(rad ? [a, [a[0] + sg * 25, a[1] + 0.15 * q[1], zh], [q[0] * 0.62, q[1] * 0.62, Math.min(zh, z - P.bore / 2 - 45)], [q[0] * 0.93, q[1] * 0.93, z - P.bore / 2 - 30], ...end] : [a, [a[0] + sg * Math.min(40, Math.abs(q[0] - a[0]) * 0.35), y0 + (y0 - q[1]) * 0.12, z], [a[0] + (q[0] - a[0]) * 0.72, y0 + (q[1] - y0) * 0.35, z], ...end], [0, 0, 1]);
    } else ph = makePath([[px + rp - 2, py, z], [xh - dx * 0.4, py - dy * 0.35, z], ...end]);
     pipe(`吸気管${i + 1}`, P.inL + P.ipL - 80, P.inD / 2, P.inD * P.ipR / 200, ph, { ...port(ph, true, P.inD * P.ipR / 100, P.ipB, P.ipL, P.ipF), thr: e.itb ? e.thrAt() / 1e3 : 0, sType: e.open ? LINK.AMBIENT : LINK.PLENUM, sTgt: iP + tankOf(i), sArg: i + (sg > 0 ? 0 : 256), sHole: (tankOf(i) && !H ? z0 + zh : zp + z0 - zh) / 1e3, eType: LINK.VALVE, eTgt: i }); }
  // 排気: エキマニ
  const two = e.ng > 0, ng = e.ng, xc = sv && !V ? -sv.x0 - 120 : P.bore / 2 + 112,  total = P.exL + (two ? P.secL : 0), dropMax = H0 + 110, drop = Math.min(dropMax, Math.max(70, (total - 190) * 0.86)), back = Math.max(0, (total - 190) * 0.86 - dropMax), yc = H0 + 25 - drop, zcol = N > 1 ? -pitch * 0.5 - back : -back; const col = rad ? [0, 0, zp - z0 - 150] : V ? [0, H ? 0 : Math.min(-150, W(0, [xc, H0 + 22, 0])[1] - 50), G.zr - 170] : [xc, yc, zcol]; // 全部が集まる場所
  const own = N + 2 * nB + 2 * N + 2 * ng + P.silN + 4 <= 64, iJ = iX + N, iSec = iJ + (own ? ng : 0), iC = iSec + ng, iM = iC + 1, ex = P.exD / 2, fp = P.fpD / 2, rp2 = P.rpD / 2, sr = P.secD / 2;
  const jy = H0 + 25 - drop * Math.max(0.3, Math.min(0.75, P.exL / total)), jz = k => zcol * 0.4 + (k ? -1 : 1) * (sr + 9);
  // 集合部: 半径 a の管 n 本が、太さを変えずに隣り合って入る短い筒 (半径)。端に次の管 (半径 t) の口が開く。円すいで絞ると、粒の自由行程と同じくらいの大きさしかなく、滑らかな絞りにならない
  // own: 区画の数の上限 (64) に余裕がある並べ方。H型16気筒の先の集合部だけは、次の管の中に筒と口を作る (gas.js の step)
  const cone = (n, a, t) => ({ r0: Math.max(t, n > 1 ? 1.02 * (a / Math.sin(Math.PI / n) + a) : a) / 1e3, lp: -0.03, sHole: a / 1e3 });
  // 組ごとの集合部 (直4と直6は並べて2本、V型と水平対向は左右のバンクの外側) の位置
  const colOf = k => { if (!V) return [xc, jy, jz(k)]; const i = A.gs[k][0], o = W(i, [xc, H0 + 22, 0]), s = Math.sign(o[0]); return H ? [o[0], (A.deck[i] ? -1 : 1) * (sr + 8), -pitch * 0.6] : [o[0] + s * 6, Math.max(o[1] - Math.max(40, (P.exL - 190) * 0.5), -190), -pitch * 0.5]; };
  for (let i = 0; i < N; i++) {
    const z = zc[i], v = G.xv, k = A.grp[i], [g0, gd, n] = A.gs[k], slot = (i - g0) / gd, tr = two ? sr : fp, c = two ? colOf(k) : col, ring = 2 * Math.PI * slot / n + 0.78, rr = Math.max(ex * 1.05, n > 2 ? ex / Math.sin(Math.PI / n) * 0.8 : ex);
    const end = n === 1 ? c : n === 2 && !V ? V3.add(c, [0, 0, (slot ? -1 : 1) * ex * 0.6]) : V3.add(c, rad ? [Math.sin(A.beta[i] * Math.PI / 180) * rr, Math.cos(A.beta[i] * Math.PI / 180) * rr, 0] : V ? [Math.cos(ring) * rr * 0.5, 0, Math.sin(ring) * rr * 0.5] : N === 4 ? [(i & 1 ? 1 : -1) * ex * 0.75, 0, (i > 1 ? -1 : 1) * ex * 0.75] : [Math.cos(ring) * rr, 0, Math.sin(ring) * rr]);
    const L = P.exL * (1 + (N > 1 ? P.exUneven / 100 * Core.UNEVEN[i % 4] : 0)), hk = lift(P.epB, P.epL / 70), head = (sv ? [[-sv.xp, H0 - sv.H, z + sv.ye], [-sv.xp, H0 - sv.H - 27, z + sv.ye], ...(V ? [[-P.bore / 2 + 4, H0 - sv.H - 52, z + pitch / 2 - 4], [P.bore / 2 + 20, H0 - sv.H - 52, z + pitch / 2 - 6]] : [[-sv.xp - 26, H0 - sv.H - 44 - 6 * hk, z + sv.ye], [-sv.x0 - 34, H0 - sv.H - 56, z + sv.ye]])] : [[v, H0, z], [v + 9, H0 + 28, z], [v + 30, H0 + 28 + 18 * hk, z], [P.bore / 2 + 34, H0 + 28 + 20 * hk, z]]).map(p => W(i, p)); let ph; const y1 = sv ? H0 - sv.H - 62 : H0 + 22; // V型のサイドバルブは、排気を気筒の間から外側へ抜く
    if (rad) { const u = [Math.sin(A.beta[i] * Math.PI / 180), Math.cos(A.beta[i] * Math.PI / 180), 0], q = W(i, [P.bore / 2 + 62, H0 + 10, z - 40]); ph = makePath([...head, q, V3.add(V3.mul(u, H0 * 0.92), [q[0] * 0.1, q[1] * 0.1, col[2] * 0.45]), V3.add(V3.mul(u, H0 * 0.5), [0, 0, col[2] * 0.8]), V3.add(end, V3.add(V3.mul(u, 30), [0, 0, 45])), end]); }
    else if (V) { const q = W(i, [xc - 14, y1, z]); q[2] += (end[2] - z) * 0.15; ph = makePath([...head, q, V3.add(end, [0, (q[1] - end[1]) * 0.45 + (H ? 0 : 12), (z - end[2]) * 0.3]), end]); }
    else ph = makePath([...head, [xc + (sv ? 14 : -14), y1, z + (end[2] - z) * 0.15], V3.add(end, [0, Math.max(35, (y1 - 2 - end[1]) * 0.4), (z - end[2]) * 0.12]), end]);
    pipe(`エキマニ${i + 1}`, L + P.epL - 70, ex * P.epR / 100, ex, ph, { ...port(ph, false, P.exD * P.epR / 100, P.epB, P.epL, P.epF), T: 900, sp: 2, sType: LINK.VALVE, sTgt: i, eType: LINK.JOIN, eTgt: two ? iJ + k : iC, eArg: slot | n << 8 });
  }
  const can = (n, a, t) => ({ r: 1e3 * cone(n, a, t).r0, o: { T: 800, sp: 2, sType: LINK.SPLIT, sHole: a / 1e3, sArg: n, eType: LINK.PIPE, eHole: t / 1e3 } }), low = (c, d) => V3.add(c, V || rad ? [0, H || rad ? 0 : -d * 0.4, -d * 0.92] : [0, -d, 0]);
  if (own) for (let k = 0; k < ng; k++) { const [g0, gd, n] = A.gs[k], c = colOf(k), q = can(n, ex, sr); pipe(`集合部${k + 1}`, 30, q.r, q.r, makePath([c, low(c, 30)], V ? [0, 1, 0] : [0, 0, -1]), { ...q.o, sTgt: (iX + g0) | gd << 8, eTgt: iSec + k }); }
  for (let k = 0; k < ng; k++) { const [g0, gd, n] = A.gs[k], c = own ? low(colOf(k), 30) : colOf(k), s = Math.sign(c[0]), o = ng === 4 ? [s * sr * 0.9, (k > 1 ? -1 : 1) * sr * 0.9, 0] : [s * sr * 0.8, 0, 0], e = V3.add(col, o);
    pipe(`集合${k + 1}`, P.secL, sr, sr, V ? makePath([c, V3.add(c, [0, H ? 0 : -18, -40]), V3.add(V3.mul(V3.add(c, e), 0.5), [c[0] * 0.25, 0, -20]), V3.add(e, [s * 12, 0, 45]), e], [0, 1, 0]) : makePath([c, [xc, c[1] - 25, c[2]], [xc, Math.min(yc + 30, c[1] - 30), zcol + (k ? -1 : 1) * sr * 0.8], [xc, yc, zcol + (k ? -1 : 1) * sr * 0.75]], [0, 0, -1]), { T: 800, sp: 2, ...(own ? { sType: LINK.PIPE, sTgt: iJ + k, sHole: sr / 1e3 } : { sType: LINK.SPLIT, sTgt: (iX + g0) | gd << 8, sArg: n, ...cone(n, ex, sr) }), eType: LINK.JOIN, eTgt: iC, eArg: k | ng << 8 }); }
  // フロントパイプ → リアピース → サイレンサー → 出口
  { const q = can(two ? ng : N, two ? sr : ex, fp); pipe('集合部', 40, q.r, q.r, makePath([col, low(col, 40)], two ? [0, 0, -1] : [1, 0, 0]), { ...q.o, sTgt: (two ? iSec : iX) | 1 << 8, eTgt: iM }); }
  const top = low(col, 40), [cx, cy, cz] = top, yF = Math.min(-135, V || rad ? -230 : yc - 70);
  const f1 = [cx - 30, yF, cz - P.fpL * 0.93], r1 = [xc - 30, yF + 20, f1[2] - P.rpL * 0.97];
  G.flange = [f1, fp]; G.colP = col; G.cat = Core.catGeom(P);
  const bend = (k, L) => Core.EXBEND[k] * Core.bendK(0.8) / (L / 1e3); // 管の曲がりの損失係数 1/m (まっすぐ扱いの管では ky をこれに使う)
  pipe('フロントパイプ', P.fpL, fp, fp, makePath(V || rad ? [top, [cx, cy - 4, cz - 45], [cx - 8, (cy + yF) / 2, cz - 130], [cx - 25, yF, cz - 260], f1] : [top, [cx, cy - 20, cz], [cx - 8, yF + 12, cz - 55], [cx - 25, yF, cz - 150], f1], two ? [0, 0, -1] : [1, 0, 0]), { T: 750, sp: 2, ky: bend(0, P.fpL), sType: LINK.PIPE, sTgt: iC, sHole: fp / 1e3, thr: P.turbo ? 0.07 : 0, eType: LINK.PIPE, eTgt: iM + 1, eHole: Math.min(fp, rp2) / 1e3 });
  const nS = P.silN, rl = P.rpL; G.sil = null;
  pipe('リアピース', rl, rp2, rp2, makePath([f1, [f1[0], yF, f1[2] - rl * 0.25], [f1[0] - 25, yF + 62, f1[2] - rl * 0.5], [f1[0], yF + 25, f1[2] - rl * 0.78], r1]), { T: 620, sp: 2, ky: bend(1, P.rpL), sType: LINK.PIPE, sTgt: iM, sHole: Math.min(fp, rp2) / 1e3, eType: nS ? LINK.PIPE : LINK.AMBIENT, eTgt: iM + 2, eHole: rp2 / 1e3 });
  if (nS) {
    const rs = 78 * Math.cbrt(P.silV / 9), Ls = P.silV * 1e6 / Math.PI / rs / rs, rT = P.tailD / 2; let z = r1[2]; G.sil = { r: rs, L: Ls, p: r1, n: nS };
    for (let k = 0; k < nS; k++) { const l = Ls / nS; pipe(`サイレンサー${k + 1}`, l, rs, rs, makePath([[r1[0], r1[1], z], [r1[0], r1[1], z - l]]), { T: 550, sp: 2, sType: LINK.PIPE, sTgt: iM + 1 + k, sHole: (k ? rT : rp2) / 1e3, eType: LINK.PIPE, eTgt: iM + 3 + k, eHole: rT / 1e3 }); z -= l; }
    pipe('出口', 110, rT, rT, makePath([[r1[0], r1[1], z], [r1[0], r1[1], z - 110]]), { T: 500, sp: 2, sType: LINK.PIPE, sTgt: iM + 1 + nS, sHole: rT / 1e3, eType: LINK.AMBIENT }); G.endZ = z - 110;
  } else G.endZ = r1[2];
  G.over = P.turbo ? 2.7 : 1.7; // 過給で増える分の粒を用意しておく
  if (P.turbo) { const q = R[iM].path[Math.round(PATH_N * 70 / P.fpL)].p; G.turbo = { c: q, cc: [q[0] + 78, q[1], q[2]], ic: P.icPos === 'top' ? [-10, H0 + 265, (zf + G.zr) / 2] : [0, V ? 60 : H0 * 0.38, zf + 175] }; }
  G.iR = iR; G.iP = iP; G.iB = iB; G.iX = iX; G.iJ = own && ng ? iJ : -1; G.iSec = iSec; G.ng = ng; G.iC = iC; G.iM = iM; G.inHole = rt / 1e3; G.outR = R[R.length - 1].r1; G.last = R.length - 1;
  if (!old) { const m = grains * e.Vd / 298 / R.reduce((x, r) => x + r.V / r.T, 0), n = Math.max(4, Math.min(12, Math.round(Math.cbrt(m / CELL_N)))); for (let i = 0; i < N; i++) R[i].ns = R[i].nl = n; }
  let c = 0; for (const r of R) { r.c0 = c; c += r.ns * r.nl * r.nl; } G.cells = c;
  return G;
}
