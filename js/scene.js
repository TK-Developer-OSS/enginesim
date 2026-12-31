'use strict';
/** 4x4 行列 (列優先) */
const M4 = {
  basis: (x, y, z, o) => [...x, 0, ...y, 0, ...z, 0, ...o, 1],
  mul: (a, b) => { const r = new Array(16).fill(0); for (let c = 0; c < 4; c++) for (let i = 0; i < 4; i++) for (let k = 0; k < 4; k++) r[c * 4 + i] += a[k * 4 + i] * b[c * 4 + k]; return r; },
  persp: (f, asp, n, fr) => { const t = 1 / Math.tan(f / 2); return [t / asp, 0, 0, 0, 0, t, 0, 0, 0, 0, fr / (n - fr), -1, 0, 0, n * fr / (n - fr), 0]; },
  look: (e, c) => { const z = V3.norm(V3.sub(e, c)), x = V3.norm(V3.cross([0, 1, 0], z)), y = V3.cross(z, x); return [x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -V3.dot(x, e), -V3.dot(y, e), -V3.dot(z, e), 1]; },
  box: (c, sx, sy, sz) => M4.basis([sx, 0, 0], [0, sy, 0], [0, 0, sz], c),
  /** 点 a から b へ伸びる半径 r の円柱 (Y 0..1) */
  seg: (a, b, r, rz) => { const d = V3.sub(b, a), y = V3.norm(d), x = V3.norm(V3.cross(y, Math.abs(y[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0])), z = V3.cross(x, y); return M4.basis(V3.mul(x, r), d, V3.mul(z, rz || r), a); },
  rotZ: (t, o, s = 1) => M4.basis([Math.cos(t) * s, Math.sin(t) * s, 0], [-Math.sin(t) * s, Math.cos(t) * s, 0], [0, 0, 1], o),
};
/** 三角形の寄せ集め */
class Geo {
  constructor() { this.v = []; this.i = []; this.m = {}; }
  begin(n) { this.cur = { name: n, base: this.v.length / 6, first: this.i.length }; }
  end() { const c = this.cur; this.m[c.name] = { first: c.first, count: this.i.length - c.first, base: 0 }; }
  p(p, n) { this.v.push(...p, ...n); return this.v.length / 6 - 1; }
  quad(a, b, c, d) { this.i.push(a, b, c, a, c, d); }
  /** 回転体: prof = [[r, y], ...]、折れ目ごとに法線を分ける */
  lathe(name, prof, N = 32) { this.begin(name); for (let k = 0; k < prof.length - 1; k++) { const [r0, y0] = prof[k], [r1, y1] = prof[k + 1], l = Math.hypot(r1 - r0, y1 - y0) || 1, nr = (y1 - y0) / l, ny = -(r1 - r0) / l; let q; for (let j = 0; j <= N; j++) { const t = j / N * 2 * Math.PI, c = Math.cos(t), s = Math.sin(t), a = this.p([r0 * c, y0, r0 * s], [nr * c, ny, nr * s]), b = this.p([r1 * c, y1, r1 * s], [nr * c, ny, nr * s]); if (j) this.quad(q[0], a, b, q[1]); q = [a, b]; } } this.end(); }
  /** XY 平面の輪郭 (極座標 r(t)) を Z ±0.5 に押し出す */
  extrude(name, rad, N = 72, off = [0, 0]) { this.begin(name); const P = j => { const t = j / N * 2 * Math.PI, r = rad(t); return [off[0] + r * Math.cos(t), off[1] + r * Math.sin(t)]; }; for (const z of [-0.5, 0.5]) { const c = this.p([...off, z], [0, 0, 2 * z]); let q; for (let j = 0; j <= N; j++) { const a = this.p([...P(j), z], [0, 0, 2 * z]); if (j) this.i.push(c, q, a); q = a; } } let q; for (let j = 0; j <= N; j++) { const a = P(j), b = P(j + 0.5), d = P(j - 0.5), n = V3.norm([b[1] - d[1], d[0] - b[0], 0]), u = this.p([...a, -0.5], n), w = this.p([...a, 0.5], n); if (j) this.quad(q[0], u, w, q[1]); q = [u, w]; } this.end(); }
  box(name) { this.begin(name); for (let a = 0; a < 3; a++) for (const s of [-1, 1]) { const n = [0, 0, 0]; n[a] = s; const u = (a + 1) % 3, w = (a + 2) % 3, q = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => { const p = [0, 0, 0]; p[a] = s / 2; p[u] = x / 2; p[w] = y / 2; return this.p(p, n); }); this.quad(...q); } this.end(); }
  /** 中心線に沿った管 (世界座標) */
  sweep(name, frames, rad, N = 28) { this.begin(name); let prev; frames.forEach((f, k) => { const r = rad(k / (frames.length - 1)), row = []; for (let j = 0; j <= N; j++) { const t = j / N * 2 * Math.PI, d = V3.add(V3.mul(f.n, Math.cos(t)), V3.mul(f.b, Math.sin(t))); row.push(this.p(V3.add(f.p, V3.mul(d, r)), d)); } if (prev) for (let j = 1; j <= N; j++) this.quad(prev[j - 1], row[j - 1], row[j], prev[j]); prev = row; }); this.end(); }
}

// 排気の線条: 粒1つにつき、節 TRAIL_N 個のひも。先頭は粒の動きをならした位置で、残りの節は前の節に引かれてついていく。形は粒が実際に通った跡で決まる
const TRAIL_N = 7, TRAIL_SEG = 3.2; // 節の間の長さ mm (これより縮むことはあっても伸びない)
const CAM_WGSL = GAS_COMMON + /* wgsl */`
struct Cam { vp: mat4x4f, eye: vec4f, right: vec4f, up: vec4f, opt: vec4f, hs: array<vec4f, 4>, bx: array<vec4f, 4>, bT: array<vec4f, 4>, ct: vec4f }   // ct: 触媒 (区画, 始まり m, 終わり m, 太さの倍率。0 はなし)、opt: 粒の半径, 色, 光の強さ, 排気弁が開いている気筒 (ビットごと)
struct Inst { m: mat4x4f, c: vec4f }
struct Fr { p: vec4f, n: vec4f, b: vec4f }
@group(0) @binding(0) var<uniform> C: Cam;
@group(0) @binding(1) var<storage, read> inst: array<Inst>;
@group(0) @binding(2) var<storage, read> parts: array<Part>;
@group(0) @binding(3) var<storage, read> regs: array<Reg>;
@group(0) @binding(4) var<storage, read> path: array<Fr>;
/** 粒の区画の中の位置 a を、世界座標 mm に直す */
fn inCat(r: u32, x: f32) -> bool { return C.ct.w > 0.0 && f32(r) == C.ct.x && x > C.ct.y - 0.02 && x < C.ct.z + 0.02; }
fn place(r: u32, a: vec3f) -> vec3f {
  let R = regs[r]; var w: vec3f;
  if (R.kind == 1u) { let A = path[r * ${PATH_N + 1}u]; w = A.p.xyz + (A.n.xyz * a.x - A.b.xyz * a.z * select(1.0, C.hs[r >> 2u][r & 3u], length(a.xy) <= R.r0) + vec3f(0.0, 0.0, a.y)) * 1000.0; }
  else { let s = clamp(a.x / R.L, 0.0, 0.9999) * ${PATH_N}.0; let j = u32(s); let f = s - f32(j); let A = path[r * ${PATH_N + 1}u + j]; let B = path[r * ${PATH_N + 1}u + j + 1u]; w = mix(A.p.xyz, B.p.xyz, f) + (mix(A.n.xyz, B.n.xyz, f) * a.y + mix(A.b.xyz, B.b.xyz, f) * a.z) * 960.0 * select(1.0, 1.0 + (C.ct.w - 1.0) * smoothstep(C.ct.y - 0.045, C.ct.y, a.x) * (1.0 - smoothstep(C.ct.z, C.ct.z + 0.045, a.x)), C.ct.w > 0.0 && f32(r) == C.ct.x); } // 触媒の筒の中では、同じ割合で外へ広げて描く
  return w;
}
/** 線条で描く粒か: 燃えたあとのガスのうち、排気管にあるものと、排気弁が開いて掃き出されているもの */
fn swept(r: u32, sp: u32) -> bool { return r != DEAD && sp != 0u && (regs[r].kind != 1u || (C.bx[r >> 2u][r & 3u] < 0.0 && ((u32(C.opt.w) >> r) & 1u) == 1u)); }
`;
const TRAIL_WGSL = CAM_WGSL + /* wgsl */`
struct Trail { h: vec4f, q: array<vec4f, ${TRAIL_N}> }        // h: ならした位置 (区画の中の座標) と区画 (-1 = まだない)、q: ひもの節 mm
@group(0) @binding(5) var<storage, read_write> trail: array<Trail>;
@group(0) @binding(6) var<storage, read> flowS: array<vec2f>;  // 区画を4つに分けた所ごとの [粒の速さの合計, 数]
@group(0) @binding(7) var<uniform> F: vec4f;                  // x: 前の絵から進んだ時間 s
// ならすと、粒の位置の散らばりは中心へ縮む (壁の間を往復する動きが平均されるため)。縮んだ分布を、断面いっぱいの一様な分布に戻す。sg: ならした後の散らばり ÷ 半径 (各部で測った値)
fn sg(r: u32, R: f32) -> f32 { return select(mix(0.22, 0.38, smoothstep(0.022, 0.06, R)), 0.175, regs[r].kind == 1u); }
fn roomH(r: u32) -> f32 { let v = flowS[${META.ch >> 1}u + (r >> 1u)]; return max(select(v.x, v.y, (r & 1u) == 1u), 1e-3); }
fn wideR(r: u32, x: f32) -> f32 { let R = regs[r]; return select(radius(R, x), R.r0, R.kind == 1u); }
/** ならした位置 → 断面いっぱいに広げた位置 */
fn spread(r: u32, h: vec3f) -> vec3f {
  let cyl = regs[r].kind == 1u; let R = wideR(r, h.x); let v = select(h.yz, h.xy, cyl); let g = sg(r, R) * R; let l = max(length(v), 1e-7); let o = v / l * R * 0.97 * sqrt(1.0 - exp(-0.5 * l * l / (g * g)));
  if (!cyl) { return vec3f(h.x, o); } let H = roomH(r); return vec3f(o, H / (1.0 + exp(-1.7 * (h.z / H - 0.5) / 0.13)));
}
/** その逆 */
fn gather(r: u32, p: vec3f) -> vec3f {
  let cyl = regs[r].kind == 1u; let R = wideR(r, p.x); let v = select(p.yz, p.xy, cyl); let g = sg(r, R) * R; let l = max(length(v), 1e-7); let q = min(l / (0.97 * R), 0.99); let o = v / l * g * sqrt(-2.0 * log(1.0 - q * q));
  if (!cyl) { return vec3f(p.x, o); } let H = roomH(r); let z = clamp(p.z / H, 0.02, 0.98); return vec3f(o, H * (0.5 + 0.13 / 1.7 * log(z / (1.0 - z))));
}
@compute @workgroup_size(64) fn drag(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x; if (i >= arrayLength(&trail)) { return; } let p = parts[i]; let tag = bitcast<u32>(p.a.w); let r = tag & 255u; var t = trail[i];
  if (r == DEAD || ((tag >> 8u) & 3u) == 0u) { if (t.h.w >= 0.0) { trail[i].h.w = -1.0; } return; }
  let R = regs[r]; let fresh = t.h.w < 0.0; let x0 = place(r, p.a.xyz);
  if (fresh) { t.h = vec4f(gather(r, p.a.xyz), f32(r)); for (var k = 0u; k < ${TRAIL_N}u; k++) { t.q[k] = vec4f(x0, 1.0); } trail[i] = t; return; }
  // 粒は分子のように細かく飛び回るので、流れの速さで運びながら、粒の位置へゆっくり寄せて、流れの筋だけを取り出す
  if (u32(t.h.w) != r) { t.h = vec4f(gather(r, p.a.xyz), f32(r)); } else { var u = 0.0; if (R.kind != 1u && r < 64u) { let f = flowS[${META.us / 2}u + r * 4u + min(u32(max(t.h.x, 0.0) / R.L * 4.0), 3u)]; u = f.x / max(f.y, 1.0); }
    let k = 1.0 - exp(-F.x / 6e-4); t.h = vec4f(t.h.xyz + vec3f(u * F.x, 0.0, 0.0) + (p.a.xyz - t.h.xyz) * k, t.h.w); if (R.kind != 1u) { t.h.x = clamp(t.h.x, 0.0, R.L); } }
  let a = t.q[0].xyz; let b = place(r, spread(r, t.h.xyz)); let d = b - a; let l = length(d); if (l > 250.0) { for (var k = 0u; k < ${TRAIL_N}u; k++) { t.q[k] = vec4f(b, 1.0); } trail[i] = t; return; }
  // 前の向きから新しい向きへなめらかに曲がる道を通す。節は道をたどるので、急に折れない
  let v0 = t.q[0].xyz - t.q[1].xyz; let m0 = v0 / max(length(v0), 1e-3) * l * select(0.0, 1.0, length(v0) > 0.1); let n = clamp(u32(l / ${TRAIL_SEG}) * 2u + 1u, 1u, 16u);
  for (var s = 1u; s <= n; s++) { let e = f32(s) / f32(n); let e2 = e * e; let e3 = e2 * e;
    t.q[0] = vec4f(a * (2.0 * e3 - 3.0 * e2 + 1.0) + m0 * (e3 - 2.0 * e2 + e) + b * (3.0 * e2 - 2.0 * e3) + d * (e3 - e2), 1.0);
    for (var k = 1u; k < ${TRAIL_N}u; k++) { let g = t.q[k].xyz - t.q[k - 1u].xyz; let gl = length(g); if (gl > ${TRAIL_SEG}) { t.q[k] = vec4f(t.q[k - 1u].xyz + g * (${TRAIL_SEG} / gl), 1.0); } } }
  trail[i] = t;
}
`;
const SCENE_WGSL = CAM_WGSL + /* wgsl */`
struct Trail { h: vec4f, q: array<vec4f, ${TRAIL_N}> }
@group(0) @binding(5) var<storage, read> trail: array<Trail>;
struct O { @builtin(position) pos: vec4f, @location(0) w: vec3f, @location(1) n: vec3f, @location(2) c: vec4f }
@vertex fn vs(@location(0) p: vec3f, @location(1) n: vec3f, @builtin(instance_index) i: u32) -> O {
  let I = inst[i]; var o: O; let w = I.m * vec4f(p, 1.0); o.pos = C.vp * w; o.w = w.xyz; o.c = I.c;
  o.n = I.m[0].xyz * n.x / max(dot(I.m[0].xyz, I.m[0].xyz), 1e-6) + I.m[1].xyz * n.y / max(dot(I.m[1].xyz, I.m[1].xyz), 1e-6) + I.m[2].xyz * n.z / max(dot(I.m[2].xyz, I.m[2].xyz), 1e-6); return o;
}
fn light(n: vec3f, v: vec3f, c: vec3f) -> vec3f {
  let l = normalize(vec3f(0.35, 0.8, 0.5)); let d = max(dot(n, l), 0.0); let h = pow(max(dot(n, normalize(l + v)), 0.0), 40.0);
  return c * (0.30 + 0.18 * n.y + 0.62 * d) + vec3f(0.35) * h;
}
@fragment fn fs(o: O) -> @location(0) vec4f { let v = normalize(C.eye.xyz - o.w); var n = normalize(o.n); if (dot(n, v) < 0.0) { n = -n; } return vec4f(light(n, v, o.c.rgb), 1.0); }
@fragment fn glass(o: O) -> @location(0) vec4f { let v = normalize(C.eye.xyz - o.w); var n = normalize(o.n); if (dot(n, v) < 0.0) { n = -n; } let f = pow(1.0 - abs(dot(n, v)), 2.5); return vec4f(light(n, v, o.c.rgb), min(o.c.a + 0.55 * f, 0.9)); }
// 火花: 自分で光るので陰影なし。縁ほど淡く、手前の部品やガスに重ねて足し込む
@fragment fn glow(o: O) -> @location(0) vec4f { let v = normalize(C.eye.xyz - o.w); let k = abs(dot(normalize(o.n), v)); return vec4f(o.c.rgb * o.c.a * k * k, 0.0); }
struct Q { @builtin(position) pos: vec4f, @location(0) uv: vec2f, @location(1) @interpolate(flat) c: vec3f, @location(2) @interpolate(flat) al: f32 }
fn heat(t: f32) -> vec3f { let x = clamp(t, 0.0, 1.0); return mix(mix(vec3f(0.23, 0.20, 0.20), vec3f(0.93, 0.36, 0.10), smoothstep(0.0, 0.5, x)), vec3f(1.0, 0.93, 0.74), smoothstep(0.45, 1.0, x)); }
// 燃えたガスの色 (温度 K だけで決まる): 白 → 橙 → 紫 → 青。エキマニで 1,000〜1,300 K、排気管の出口側で 400〜850 K
fn burnt(T: f32) -> vec3f { let c = mix(vec3f(0.12, 0.36, 1.0), vec3f(0.56, 0.32, 0.78), smoothstep(420.0, 800.0, T)); return mix(mix(c, vec3f(0.98, 0.40, 0.12), smoothstep(750.0, 1150.0, T)), vec3f(1.0, 0.95, 0.78), smoothstep(1300.0, 2500.0, T)); }
@vertex fn pvs(@builtin(vertex_index) k: u32, @builtin(instance_index) ii: u32) -> Q {
  let i = ii / 3u; let part = ii % 3u; let p = parts[i]; let tag = bitcast<u32>(p.a.w); let r = tag & 255u; var sp = (tag >> 8u) & 3u; var o: Q; if (r == DEAD) { o.pos = vec4f(0.0, 0.0, 2.0, 1.0); return o; }
  let R = regs[r]; if (swept(r, sp)) { o.pos = vec4f(0.0, 0.0, 2.0, 1.0); return o; } var w = place(r, p.a.xyz);
  var T = tempInt(p.b.w); var Y = f32((tag >> 10u) & 0xfffffu) / 1048575.0; o.al = 1.0; if (R.kind == 1u && C.bx[r >> 2u][r & 3u] >= 0.0) { sp = select(0u, 2u, fract(f32(i) * 0.61803) < C.bx[r >> 2u][r & 3u]); T = C.bT[r >> 2u][r & 3u]; Y = 0.0637; } let mode = u32(C.opt.y);
  // 熱い粒は膨張する: 体積は温度に比例。大きくなった分は最大3つに分かれて増えたように描く (質量の合計は同じ)
  let ex = clamp(T / 300.0, 0.8, 9.0); let cnt = select(1u, select(2u, 3u, T > 1500.0), T > 800.0); if (part >= cnt) { o.pos = vec4f(0.0, 0.0, 2.0, 1.0); return o; }
  let grow = pow(ex / f32(cnt), 0.3333); if (cnt > 1u) { let an = 2.39996 * f32(i % 97u) + 2.0944 * f32(part); w += (C.right.xyz * cos(an) + C.up.xyz * sin(an)) * C.opt.x * 0.55; }
  if (mode == 0u) {
    if (sp == 0u) {                                            // 新気: 空気だけなら淡く透け、燃料が混ざるほど濃い青。霧のガソリンは緑
      let phi = 14.7 * Y / max(1.0 - Y, 0.01); let mist = smoothstep(0.12, 0.5, Y); let hot = smoothstep(370.0, 650.0, T) * select(0.0, 1.0, R.kind == 1u);
      var c = mix(vec3f(0.62, 0.78, 0.92), vec3f(0.16, 0.45, 1.0), clamp(phi, 0.0, 1.0)); c = mix(c, vec3f(0.10, 0.75, 0.80), clamp((phi - 1.15) * 0.8, 0.0, 0.7)); c = mix(c, vec3f(0.80, 0.30, 0.95), hot * 0.85);
      o.c = mix(c, vec3f(0.25, 0.95, 0.40), mist); o.al = mix(0.07 + 0.83 * smoothstep(0.05, 0.9, phi), 1.0, mist);
    } else { o.c = burnt(T); o.al = 0.8; } }
  else if (mode == 1u) { o.c = heat((T - 290.0) / 2300.0); }
  else { let v = length(p.b.xyz) / 1600.0; o.c = mix(vec3f(0.06, 0.24, 0.5), vec3f(0.8, 0.9, 1.0), clamp(v, 0.0, 1.0)); }
  var uv = vec2f(f32(k & 1u), f32(k >> 1u)) * 2.0 - 1.0; let rad = C.opt.x * grow; o.uv = uv; o.pos = C.vp * vec4f(w + (C.right.xyz * uv.x + C.up.xyz * uv.y) * rad, 1.0); return o;
}
@fragment fn pfs(o: Q) -> @location(0) vec4f { let d = dot(o.uv, o.uv); if (d > 1.0) { discard; }
  let g = exp(-9.0 * d) * (1.0 - d) + 0.22 * (1.0 - d) * (1.0 - d); let a = C.opt.z * o.al * g; return vec4f(min(o.c, vec3f(1.0)) * a * 1.4, a * 0.6); } // 明るい芯と淡い光の輪。光は足し合わせ、後ろは少しだけ隠す。色は計算した温度と空燃比だけで決まる
struct L { @builtin(position) pos: vec4f, @location(0) x: f32, @location(1) @interpolate(flat) c: vec3f, @location(2) al: f32, @location(3) @interpolate(flat) hide: f32 }
/** 線条: ひもの節を画面に向いた細い帯でつなぐ */
@vertex fn lvs(@builtin(vertex_index) k: u32, @builtin(instance_index) i: u32) -> L {
  var o: L; o.pos = vec4f(0.0, 0.0, 2.0, 1.0); let p = parts[i]; let tag = bitcast<u32>(p.a.w); let r = tag & 255u; let sp = (tag >> 8u) & 3u; if (!swept(r, sp) || trail[i].h.w < 0.0) { return o; }
  let j = k >> 1u; let q = trail[i].q[j].xyz; let a = trail[i].q[max(j, 1u) - 1u].xyz; let b = trail[i].q[min(j + 1u, ${TRAIL_N - 1}u)].xyz; let t = a - b; if (dot(t, t) < 1e-4) { return o; }
  let s = cross(normalize(t), normalize(C.eye.xyz - q)); let f = f32(j) / ${TRAIL_N - 1}.0; o.x = f32(k & 1u) * 2.0 - 1.0; let T = tempInt(p.b.w);
  if (C.opt.y < 0.5) { o.c = burnt(T); } else if (C.opt.y < 1.5) { o.c = heat((T - 290.0) / 2300.0); } else { o.c = mix(vec3f(0.06, 0.24, 0.5), vec3f(0.8, 0.9, 1.0), clamp(length(p.b.xyz) / 1600.0, 0.0, 1.0)); }
  o.hide = mix(1.5, 2.2, smoothstep(0.032, 0.06, select(max(regs[r].r0, regs[r].r1), 0.06, inCat(r, p.a.x)))); // 糸は何重にも重なる。足し合わせると白く飛んで温度の色が消えるので、手前の糸で奥を隠す。太い所 (サイレンサー、触媒) ほど強く
  o.al = (1.0 - f) * (1.0 - f) * 0.9 + 0.1 * (1.0 - f); o.pos = C.vp * vec4f(q + s / max(length(s), 1e-4) * o.x * C.opt.x * 0.344 * (1.0 - 0.6 * f), 1.0); return o;
}
@fragment fn lfs(o: L) -> @location(0) vec4f { let g = 1.0 - o.x * o.x; let a = C.opt.z * o.al * g; return vec4f(min(o.c, vec3f(1.0)) * a * 2.2, a * o.hide); }
`;
/** 円 [x, y, 半径] (反時計回りの順) の外側に掛けた帯。at(d): 一周の長さ L のうち d の位置 */
function beltPath(C) {
  const n = C.length, seg = [], nu = C.map((c, i) => { const q = C[(i + 1) % n], dx = q[0] - c[0], dy = q[1] - c[1]; return Math.atan2(dy, dx) - Math.acos((c[2] - q[2]) / Math.hypot(dx, dy)); }), P = (c, t) => [c[0] + c[2] * Math.cos(t), c[1] + c[2] * Math.sin(t)]; let L = 0;
  for (let i = 0; i < n; i++) { const c = C[i], a = nu[(i + n - 1) % n], w = ((nu[i] - a) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI), p = P(c, nu[i]), q = P(C[(i + 1) % n], nu[i]), l = Math.hypot(q[0] - p[0], q[1] - p[1]); seg.push([L, w * c[2], d => P(c, a + d / c[2])]); L += w * c[2]; seg.push([L, l, d => [p[0] + (q[0] - p[0]) * d / l, p[1] + (q[1] - p[1]) * d / l]]); L += l; }
  return { L, at: d => { d = ((d % L) + L) % L; const s = seg.find(s => d <= s[0] + s[1]) || seg[seg.length - 1]; return s[2](d - s[0]); } };
}
const SPRING_SEG = 6; // スプリングの区間の数 (計算の節 5 個 + 1)
const COL = { steel: [0.62, 0.65, 0.69], dark: [0.30, 0.32, 0.35], alu: [0.74, 0.76, 0.79], cam: [0.86, 0.70, 0.36], rocker: [0.45, 0.66, 0.82], spring: [0.85, 0.85, 0.88], inV: [0.45, 0.70, 0.95], exV: [0.93, 0.55, 0.36], brass: [0.80, 0.64, 0.30], glassIn: [0.55, 0.75, 0.95], glassEx: [0.90, 0.72, 0.60], glass: [0.70, 0.76, 0.82], inj: [0.95, 0.75, 0.12] };

/** 触媒の筒と、前後の広がる部分の太さ (管に対する倍率)。シェーダーの place と同じ */
function catSwell(c, d, x) { const f = (a, b) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); }; return 1 + (1e3 * c.D / d - 1) * f(c.x0 - 0.045, c.x0) * (1 - f(c.x1, c.x1 + 0.045)); }

class Scene {
  constructor(dev, canvas) {
    this.dev = dev; this.cv = canvas; this.ctx = canvas.getContext('webgpu'); this.fmt = navigator.gpu.getPreferredCanvasFormat(); this.ctx.configure({ device: dev, format: this.fmt, alphaMode: 'opaque' });
    const U = GPUBufferUsage, V = GPUShaderStage.VERTEX, VF = V | GPUShaderStage.FRAGMENT;
    this.cam = dev.createBuffer({ size: 336, usage: U.UNIFORM | U.COPY_DST }); this.maxI = 6000; this.inst = dev.createBuffer({ size: this.maxI * 80, usage: U.STORAGE | U.COPY_DST }); this.idata = new Float32Array(this.maxI * 20);
    const mod = dev.createShaderModule({ code: SCENE_WGSL }), ro = 'read-only-storage';
    this.bgl = dev.createBindGroupLayout({ entries: [{ binding: 0, visibility: VF, buffer: {} }, ...[1, 2, 3, 4, 5].map(binding => ({ binding, visibility: V, buffer: { type: ro } }))] });
    const layout = dev.createPipelineLayout({ bindGroupLayouts: [this.bgl] }), ms = { count: 4 }, bl = { color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha' }, alpha: { srcFactor: 'one', dstFactor: 'one' } };
    const mk = (vs, fs, buffers, depthWrite, blend, topology, cmp = 'less') => dev.createRenderPipeline({ layout, vertex: { module: mod, entryPoint: vs, buffers }, fragment: { module: mod, entryPoint: fs, targets: [{ format: this.fmt, blend }] }, primitive: { topology }, multisample: ms, depthStencil: { format: 'depth24plus', depthWriteEnabled: depthWrite, depthCompare: cmp } });
    const vb = [{ arrayStride: 24, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }, { shaderLocation: 1, offset: 12, format: 'float32x3' }] }];
    this.solid = mk('vs', 'fs', vb, true, undefined, 'triangle-list'); this.glass = mk('vs', 'glass', vb, false, bl, 'triangle-list'); this.spark = mk('vs', 'glow', vb, false, { color: { srcFactor: 'one', dstFactor: 'one' }, alpha: { srcFactor: 'one', dstFactor: 'one' } }, 'triangle-list', 'always'); this.dots = mk('pvs', 'pfs', [], false, { color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' }, alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' } }, 'triangle-strip');
    this.lines = mk('lvs', 'lfs', [], false, { color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' }, alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' } }, 'triangle-strip');
    const CS = GPUShaderStage.COMPUTE; this.tl = dev.createBindGroupLayout({ entries: [0, 2, 3, 4, 5, 6, 7].map(binding => ({ binding, visibility: CS, buffer: { type: binding === 5 ? 'storage' : binding % 7 ? ro : 'uniform' } })) });
    this.drag = dev.createComputePipeline({ layout: dev.createPipelineLayout({ bindGroupLayouts: [this.tl] }), compute: { module: dev.createShaderModule({ code: TRAIL_WGSL }), entryPoint: 'drag' } }); this.tu = dev.createBuffer({ size: 16, usage: U.UNIFORM | U.COPY_DST });
    this.yaw = 0.72; this.pitch = 0.5; this.dist = 980; this.target = [20, 130, 20]; this.mode = 0; this.size = 1.5; this.grow = 1.7; this.alpha = 0.5; this.controls();
  }
  controls() {
    const c = this.cv, pt = new Map(); c.style.touchAction = 'none';
    c.onpointerdown = e => { c.setPointerCapture(e.pointerId); pt.set(e.pointerId, [e.clientX, e.clientY]); this.dirty = true; };
    c.onpointerup = c.onpointercancel = e => pt.delete(e.pointerId); c.oncontextmenu = e => e.preventDefault();
    c.onpointermove = e => {
      const q = pt.get(e.pointerId); if (!q) return; const dx = e.clientX - q[0], dy = e.clientY - q[1];
      if (pt.size === 2) { const o = [...pt].find(([k]) => k !== e.pointerId)[1], a = Math.hypot(q[0] - o[0], q[1] - o[1]), b = Math.hypot(e.clientX - o[0], e.clientY - o[1]); this.zoom(a / Math.max(b, 1)); this.pan(dx / 2, dy / 2); }
      else if (e.buttons & 2 || e.shiftKey) this.pan(dx, dy); else { this.yaw -= dx * 0.006; this.pitch = Math.max(-0.4, Math.min(1.5, this.pitch + dy * 0.006)); }
      pt.set(e.pointerId, [e.clientX, e.clientY]); this.dirty = true;
    };
    c.addEventListener('wheel', e => { e.preventDefault(); this.zoom(Math.exp(e.deltaY * 0.001)); this.dirty = true; }, { passive: false });
  }
  zoom(k) { this.dist = Math.max(120, Math.min(9000, this.dist * k)); }
  pan(dx, dy) { const { x, y } = this.axes(), s = this.dist * 0.0012; this.target = V3.add(this.target, V3.add(V3.mul(x, -dx * s), V3.mul(y, dy * s))); }
  axes() { const z = [Math.sin(this.yaw) * Math.cos(this.pitch), Math.sin(this.pitch), Math.cos(this.yaw) * Math.cos(this.pitch)], x = V3.norm(V3.cross([0, 1, 0], z)); return { x, y: V3.cross(z, x), z }; }
  preset(n) {
    const G = this.G, S = { engine: [1.0, 0.5, 1750, [-30, 110, 20]], intake: [-0.85, 0.5, 820, [G.plenum.x * 0.55, G.H0, 0]], valve: [0.75, 0.5, 520, [0, G.H0 + 70, G.zc[0] - 40]], cyl: [0.25, 0.22, 420, [0, G.H0 - 20, G.zc[0]]], ex: [1.35, 0.35, 900, [G.colP[0], (G.H0 + G.colP[1]) / 2, -60]], all: [1.0, 0.55, 3500, [0, 0, G.endZ * 0.42]] }[n];
    [this.yaw, this.pitch, this.dist, this.target] = S; this.shift = n === 'engine' && this.cv.clientWidth >= 600 ? 0.2 : 0; /* 左に文字が出るので、エンジンを右へ寄せる */ if (n === 'valve' || n === 'cyl') this.target = G.W(0, G.sv ? [-40, G.H0 - (n === 'valve' ? 80 : 20), G.zc[0]] : S[3]); if (G.sv && n !== 'engine' && n !== 'all' && n !== 'ex') this.yaw = -0.7; if (n === 'engine') { const ys = G.banks.map(b => b.y + b.Y[1] * (G.H0 + 60)), xs = G.banks.map(b => Math.abs(b.Y[0]) * (G.H0 + 100)), R = Math.hypot(Math.max(...xs), Math.max(...ys, 0) - Math.min(...ys, -100), (G.zf - G.zr) * 0.8); this.dist *= Math.max(1, R / 560); if (G.banks.length > 1) this.target = [0, (Math.max(...ys) + Math.min(...ys, -100)) / 2 + 40, -40]; } if (this.cv.clientWidth < 600) this.dist *= 1.5; this.dirty = true;
  }
  /** 形状から静的メッシュを作る */
  build(G, e, gas) {
    this.G = G; const P = e.P, g = new Geo(), D = this.dev, U = GPUBufferUsage;
    g.box('box'); g.lathe('cyl', [[0, 0], [1, 0], [1, 1], [0, 1]]); g.lathe('ball', Array.from({ length: 11 }, (_, i) => [Math.sin(i / 10 * Math.PI), -Math.cos(i / 10 * Math.PI)])); g.lathe('tube', [[1, 0], [1, 1]], 48); g.lathe('ring', [[1, 0], [1, 1], [0.82, 1], [0.82, 0], [1, 0]], 40);
    const VL = P.valveLen, HD = { flat: [[0.36, 5.5], [0.16, 12]], tulip: [[0.42, 5], [0.27, 13]], back: [[0.40, 3.4], [0.15, 9]] }[P.valveHead], valve = (n, D) => g.lathe(n, [[0, 0], [D / 2, 0], [D / 2, 2.2], ...HD.map(([r, y]) => [D * r, y]), [3.4, 24], [3.4, VL], [0, VL]]); valve('vi', P.ivD); valve('ve', P.evD);
    g.lathe('piston', [[0, 0], [P.bore / 2 - 0.4, 0], [P.bore / 2 - 0.4, -7], [P.bore / 2 - 3, -7], [P.bore / 2 - 3, -9], [P.bore / 2 - 0.4, -9], [P.bore / 2 - 0.4, -14], [P.bore / 2 - 3, -14], [P.bore / 2 - 3, -16], [P.bore / 2 - 0.4, -16], [P.bore / 2 - 0.4, -21], [P.bore / 2 - 2, -21], [P.bore / 2 - 2, -23], [P.bore / 2 - 0.4, -23], [P.bore / 2 - 0.8, -52], [0, -52]], 48);
    // スプリングは計算の節ごとに区切る (spring0 が座面側)。区間ごとに長さを変えて、巻き線の中を伝わる波を見せる
    for (let m = 0; m < SPRING_SEG; m++) { const f = []; for (let k = 0; k <= 22; k++) { const y = k / 22, a = (m + y) / SPRING_SEG * 2 * Math.PI * 5.5, c = Math.cos(a), s = Math.sin(a); const Y = m + y, R = P.springType === 'bee' ? 13 - 3.5 * Math.max(0, (Y - 2.5) / 3.5) ** 1.5 : 13; f.push({ p: [R * c, y, R * s], n: [c, 0, s], b: [0, 0.028 * SPRING_SEG, 0] }); } g.begin('spring' + m); let pr; for (const q of f) { const row = []; for (let j = 0; j <= 8; j++) { const t = j / 8 * 2 * Math.PI, d = V3.add(V3.mul(q.n, 1.9 * Math.cos(t)), V3.mul(q.b, 1.9 * Math.sin(t))); row.push(g.p(V3.add(q.p, d), V3.norm(V3.add(V3.mul(q.n, Math.cos(t)), [0, 0.03 * SPRING_SEG * Math.sin(t), 0])))); } if (pr) for (let j = 1; j <= 8; j++) g.quad(pr[j - 1], row[j - 1], row[j], pr[j]); pr = row; } g.end(); }
    // カム山: ロッカーの当たり面の方向 psi で、リフト曲線がそのまま輪郭になる
    const RB = this.RB = 17, psi = this.psi = Math.PI / 3; this.ratio = e.twin || e.sv ? 1 : P.head === 'OHV' ? 1.5 : 0.95; const v0 = [e.vvt, e.vvtE, e.lag]; e.vvt = e.vvtE = e.lag = 0;
    const lobe = (n, k, dir, rev) => { if (rev !== 'm' && G.banks.some(b => b.m < 0)) lobe1(n + 'm', k, dir, !rev); lobe1(n, k, dir, rev); }, lobe1 = (n, k, dir, rev) => g.extrude(n, t => { let th = 2 * (dir - t) * (rev ? -1 : 1) * 180 / Math.PI; th = ((th % 720) + 720) % 720; return RB + e.camLifts(th)[k] * 1e3 / this.ratio; }, 120);
    if (e.twin) { const t = G.tilt; lobe('lobeI', 0, Math.atan2(-Math.cos(t), Math.sin(t)), P.head === 'HIMECA'); lobe('lobeE', 1, Math.atan2(-Math.cos(t), -Math.sin(t))); } // 直動式。ハイメカは吸気カムが歯車で逆に回る
    else if (e.sv) { lobe('lobeI', 0, Math.PI / 2); lobe('lobeE', 1, Math.PI / 2); } // サイドバルブ: カムの真上に弁
    else if (G.A.radial) { // 星形: クランクと逆向きに 1/(気筒数-1) の速さで回るカムリング。山は (気筒数-1)/2 個で、1つのリングが全気筒を受け持つ
      const n = G.N - 1; [0, 1].forEach(k => g.extrude('ring' + k, t => 62 + e.camLifts((((90 - t * 180 / Math.PI) * n) % 720 + 720) % 720)[k] * 1e3 / 1.5, 360)); }
    else if (P.head === 'OHV') { // プッシュロッド: カムの上から、ヘッドの外側へ少し傾けて伸ばす。ロッカー比 1.5
      G.push = [0, 1].map(k => { const top = [-P.bore / 2 - 47, G.H0 + P.valveLen + (k ? 26 : 4)], v = [top[0] - G.cam[0], top[1] - G.cam[1]], l = Math.hypot(...v); return { top, d: [v[0] / l, v[1] / l, 0], dz: (k ? -1 : 1) * (P.inD / 2 + 11) }; }); G.push.forEach((q, k) => lobe(k ? 'lobeE' : 'lobeI', k, Math.atan2(q.d[1], q.d[0]))); }
    else { lobe('lobeI', 0, Math.PI - psi); lobe('lobeE', 1, psi); } [e.vvt, e.vvtE, e.lag] = v0;
    const teeth = (n, r, z) => g.extrude(n, t => r + 1.6 * Math.max(-0.6, Math.min(0.6, Math.cos(z * t))) , z * 8); teeth('sprS', 24, 19); teeth('sprL', 48, 38);
    { // カムの駆動: 歯車の列 (クランクとカムの間を埋める中間の歯車) と、傘歯車で回す縦軸
      const c = G.cam, H = Math.hypot(c[0], c[1]), mid = H - 72, n = 2 * Math.max(0, Math.round((mid / 90 - 1) / 2)) + 1, r = mid / 2 / n; G.idler = P.camDrive === 'gear' ? Array.from({ length: n }, (_, i) => { const d = 24 + r * (2 * i + 1); return [c[0] * d / H, c[1] * d / H, r]; }) : []; for (const q of G.idler.slice(0, 1)) teeth('idler', q[2], Math.round(q[2] * 0.8)); G.idler2 = 0; if (P.camDrive === 'gear' && e.twin && P.head !== 'HIMECA') { G.idler2 = Math.max(6, G.cams[1][0] - 48); teeth('idler2', G.idler2, Math.round(G.idler2 * 0.8)); } // カム同士の間の歯車 (同じ向きに回すため1枚はさむ)
      g.lathe('bevel', [[0, 0], [16, 0], [10, 9], [0, 9]], 24); } if (P.head === 'HIMECA') teeth('gear', G.cams[1][0], Math.round(G.cams[1][0] * 0.9)); if (G.A.banks === 4) { G.gearH = G.banks[0].y / 2; teeth('gearH', G.gearH, Math.round(G.gearH * 0.8)); }
    this.bm = G.banks.map(b => M4.basis(b.X, b.Y, [0, 0, 1], [0, b.y, 0])); const BM = i => this.bm[G.bk[i]];
    const cw = P.stroke / 2 + 22; g.extrude('web', t => { const c = Math.cos(t - Math.PI / 2); return c > 0.55 ? Math.min(P.stroke / 2 + 26, 22 / Math.sqrt(Math.max(1 - c * c, 0.05))) : c > -0.15 ? 24 + 10 * Math.abs(c) : cw; }, 96);
    const R = G.regions; this.shell = [];
    if (G.turbo) { // 渦巻き形のケース、羽根車、過給した空気の管
      const { c, cc, ic } = G.turbo, rc = P.turboD / 2, sp = (n, o, r0, a0) => g.sweep(n, makePath(Array.from({ length: 13 }, (_, i) => { const t = a0 + i / 12 * 1.92 * Math.PI, r = r0 * (1.75 - 0.35 * i / 12); return [o[0], o[1] + r * Math.cos(t), o[2] + r * Math.sin(t)]; }), [1, 0, 0]), t => r0 * (0.62 - 0.42 * t));
      sp('volT', c, rc * 0.95, 0.4); sp('volC', cc, rc, 0); g.extrude('whT', t => rc * 0.92 * (0.5 + 0.5 * Math.max(0, Math.cos(11 * t)) ** 0.6), 176); g.extrude('whC', t => rc * (0.42 + 0.58 * Math.max(0, Math.cos(8 * t)) ** 0.8), 160);
      const y = cc[1] + rc * 1.75, p = G.plenum, k = Math.cbrt(P.icVol / 5), end = [p.x, p.y, p.z0 + G.thrL], hx = 160 * k; G.icBox = P.icPos === 'none' ? null : P.icPos === 'top' ? [300 * k, 56, 190 * k] : [320 * k, 130 * k, 52]; if (P.icPos !== 'front') { const top = P.icPos === 'top', q = top ? [ic[0] + hx, ic[1], ic[2]] : [(cc[0] + p.x) / 2, G.H0 * 0.5, G.zf + 110]; g.sweep('cool1', makePath([[cc[0], y, cc[2] - 4], [cc[0], y + 60, cc[2] + 10], [q[0] + 60, q[1], q[2]], q]), () => 24); g.sweep('cool2', makePath([top ? [ic[0] - hx, ic[1], ic[2]] : q, ...(top ? [[ic[0] - hx - 50, ic[1], ic[2]]] : []), [p.x, p.y + (top ? 60 : -30), p.z0 + G.thrL + 110], [p.x, p.y, p.z0 + G.thrL + 50], end]), t => 24 + (P.thrD / 2 - 22) * t); } else { g.sweep('cool1', makePath([[cc[0], y, cc[2] - 4], [cc[0], y, cc[2] + 70], [cc[0], (y + ic[1]) / 2, G.zf], [cc[0] - 20, ic[1], ic[2] - 40], [190, ic[1], ic[2]], [160, ic[1], ic[2]]]), () => 24);
      g.sweep('cool2', makePath([[-160, ic[1], ic[2]], [-190, ic[1], ic[2]], [p.x + 10, ic[1] + 30, ic[2] + 60], [p.x, p.y - 40, p.z0 + G.thrL + 130], [p.x, p.y, p.z0 + G.thrL + 50], [p.x, p.y, p.z0 + G.thrL]]), t => 24 + (P.thrD / 2 - 22) * t); } g.sweep('airIn', makePath([[cc[0] + 12, cc[1], cc[2]], [cc[0] + 70, cc[1], cc[2]], [cc[0] + 95, cc[1] + 30, cc[2] + 40]]), t => rc * 0.8 + 8 * t); }
    R.forEach((r, i) => { if (r.kind) return; g.sweep('r' + i, r.path, t => { const x = t * r.L, s = (a, b) => { const q = Math.min(1, Math.max(0, (x - a) / (b - a))); return q * q * (3 - 2 * q); }; return (r.r0 + (r.r1 - r.r0) * (r.lp > 0 ? s(r.L - r.lp - 0.02, r.L - r.lp) : r.lp < 0 ? s(-r.lp, 0.02 - r.lp) : t)) * 1e3 * (G.cat && i === G.iM ? catSwell(G.cat, P.fpD, x) : 1) + 1.5; }); this.shell.push([i, i < G.iX ? COL.glassIn : COL.glassEx]); });
    { const R0 = P.vent / 2, r1 = (G.itb ? P.inD : P.thrD) / 2; g.lathe('ventA', Array.from({ length: 13 }, (_, i) => { const x = i / 12; return [r1 - (r1 - R0) * Math.sin(Math.PI * Math.min(1, x < 0.4 ? x / 0.8 : 0.5 + (x - 0.4) / 1.2)) ** 2, -70 + 56 * x]; }), 32); }
    G.airParts = [];
    { // 点火: ダイレクトは各プラグの上にコイル。ほかはカム軸の後ろのデスビから高圧コードで配る。CDI は放電用の箱が付く
      const up = V3.norm(G.plugUp), pt = G.zc.map(z => V3.add([G.plug[0], G.H0 - 1, z + G.plug[1]], V3.mul(up, 92))), Q = (m, M, c, a) => G.airParts.push([m, M, c, a]);
      if (P.ign === 'direct') pt.forEach((p, i) => { const Q = (m, M, c) => G.airParts.push([m, M4.mul(BM(i), M), c]); Q('cyl', M4.seg(V3.add(p, V3.mul(up, -8)), V3.add(p, V3.mul(up, 16)), 12), [0.16, 0.18, 0.22]); Q('box', M4.basis([24, 0, 0], [0, 12, 0], [0, 0, 30], V3.add(p, V3.mul(up, 20))), [0.16, 0.18, 0.22]); });
      else { const c = G.cam, q = G.dist = G.A.radial ? [80, -80, G.zr + 4] : G.W(0, [c[0], c[1], G.zr - 6]), cap = [0.55, 0.25, 0.12]; Q('cyl', M4.seg(q, V3.add(q, [0, 0, -16]), 28), COL.alu, 0.5); Q('cyl', M4.seg(V3.add(q, [0, 0, -16]), V3.add(q, [0, 0, -40]), 26), cap, 0.45);
        const coil = V3.add(q, [70, -30, -10]), wire = (n, a, b, h, u) => { g.sweep(n, makePath([a, V3.add(a, [0, 6, -16]), V3.add(V3.mul(V3.add(a, b), 0.5), h), V3.add(b, V3.mul(u || [0, 0.4, 0], 22)), b]), () => 3.2, 8); Q(n, M4.box([0, 0, 0], 1, 1, 1), [0.12, 0.12, 0.14]); };
        pt.forEach((p, i) => { const t = i / pt.length * 2 * Math.PI; const a = V3.add(q, [17 * Math.cos(t), 17 * Math.sin(t), -38]); wire('ht' + i, a, G.W(i, p), V3.add(G.Wd(i, [18, 46 + 5 * (i % 6), 0]), [0, 0, -10]), G.Wd(i, up)); }); Q('cyl', M4.seg(coil, V3.add(coil, [0, 66, 0]), 19), P.ign === 'cdi' ? [0.7, 0.15, 0.12] : [0.2, 0.3, 0.6]); wire('htc', V3.add(q, [0, 0, -38]), V3.add(coil, [0, 66, 0]), [20, 14, -16]);
        if (P.ign === 'cdi') Q('box', M4.box(V3.add(coil, [46, 30, 0]), 44, 60, 26), [0.75, 0.75, 0.78]); }
    }
    for (const mouth of [...(G.open ? G.banks.map(b => b.cyl) : []).map(L => L.map(i => { const q = G.regions[G.iR + i]; return [q.path[0].p, V3.norm(V3.sub(q.path[0].p, q.path[1].p)), P.inD / 2]; })), G.open ? 0 : G.turbo ? [[[G.turbo.cc[0] + 95, G.turbo.cc[1] + 30, G.turbo.cc[2] + 40], V3.norm([25, 30, 40]), P.turboD / 2 * 0.8 + 8]] : 1].flatMap(m => !m ? [] : m !== 1 ? [m] : G.bodies.map(b => [[b.p, b.d, P.thrD / 2]]))) { // 空気の入口 (位置、外向き、半径) に、選んだエアクリーナーを付ける
      const A = G.airParts, n = mouth.length, mid = V3.mul(mouth.reduce((s, m) => V3.add(s, m[0]), [0, 0, 0]), 1 / n), d = mouth[0][1], span = n > 1 ? V3.len(V3.sub(mouth[0][0], mouth[n - 1][0])) : 0;
      g.lathe('flare', Array.from({ length: 9 }, (_, i) => { const t = i / 8 * Math.PI / 2; return [1 + 0.55 * (1 - Math.cos(t)), Math.sin(t)]; }), 40); g.lathe('filter', [[1.25, 0], [1.9, 0], [1.9, 0.12], ...Array.from({ length: 24 }, (_, i) => [(1.85 - 0.5 * i / 23) - (i & 1 ? 0.13 : 0), 0.14 + 0.72 * i / 23]), [1.42, 0.88], [1.42, 1], [0, 1]], 36);
      const up = Math.abs(d[1]) > 0.9 ? [0, 0, 1] : [0, 1, 0], sx = V3.norm(V3.cross(up, d)), sy = V3.cross(d, sx), box = (w, h, l, o, c, a) => A.push(['box', M4.basis(V3.mul(sx, w), V3.mul(sy, h), V3.mul(d, l), V3.add(mid, V3.mul(d, o))), c, a]);
      if (P.air === 'funnel') for (const [p, u, r] of mouth) A.push(['flare', M4.seg(p, V3.add(p, V3.mul(u, r * 1.3)), r + 1), COL.alu]);
      else if (P.air === 'cone' && (n === 1 || span / (n - 1) > 60)) for (const [p, u, r] of mouth) A.push(['filter', M4.seg(p, V3.add(p, V3.mul(u, r * (n > 1 ? 3 : 4))), r * 0.9), [0.75, 0.16, 0.14]]);
      else if (P.air === 'sponge') { if (n === 1) A.push(['ball', M4.seg(V3.add(mid, V3.mul(d, mouth[0][2])), V3.add(mid, V3.mul(d, mouth[0][2] * 2.6)), mouth[0][2] * 1.9), [0.22, 0.24, 0.26]]); else box(span + 90, 84, 46, 34, [0.22, 0.24, 0.26]); }
      else if (P.air === 'ram') { // カーボンの大きな箱の中にファンネルが並び、前 (ラジエター側) から太いダクトで風を受ける
        const w = span + 130, c = [0.24, 0.26, 0.3]; for (const [p, u, r] of mouth) A.push(['flare', M4.seg(p, V3.add(p, V3.mul(u, r * 1.3)), r + 1), COL.alu]);
        box(w, 170, 170, 70, c, 0.45); const f = V3.mul(sx, sx[2] < 0 ? -1 : 1), e0 = V3.add(mid, V3.add(V3.mul(d, 90), V3.mul(f, w / 2))), e1 = V3.add(e0, V3.mul(f, 170)); A.push(['tube', M4.seg(e0, e1, 55), c, 0.5]); }
      else { const w = n > 1 ? span + 110 : 210, sp = P.air === 'sport'; box(w, 110, 40, 22, [0.35, 0.37, 0.4], 0.45); box(w - 10, 104, 16, 50, sp ? [0.75, 0.2, 0.18] : [0.93, 0.88, 0.7]); box(w, 110, 46, 82, [0.35, 0.37, 0.4], 0.45); const e0 = V3.add(mid, V3.add(V3.mul(d, 84), V3.mul(sx, w / 2))); A.push(['tube', M4.seg(e0, V3.add(e0, V3.mul(sx, 90)), sp ? 32 : 27), [0.35, 0.37, 0.4], 0.5]); }
    }
    this.geo = g.m; for (const k of ['vb', 'ib', 'pb']) this[k] && this[k].destroy();
    const v = new Float32Array(g.v), ix = new Uint32Array(g.i); this.vb = D.createBuffer({ size: v.byteLength, usage: U.VERTEX | U.COPY_DST }); D.queue.writeBuffer(this.vb, 0, v); this.ib = D.createBuffer({ size: ix.byteLength, usage: U.INDEX | U.COPY_DST }); D.queue.writeBuffer(this.ib, 0, ix);
    const pd = new Float32Array(R.length * (PATH_N + 1) * 12); R.forEach((r, i) => { for (let k = 0; k <= PATH_N; k++) { const q = r.path[Math.min(k, r.path.length - 1)], o = (i * (PATH_N + 1) + k) * 12; pd.set(q.p, o); pd.set(q.n, o + 4); pd.set(q.b, o + 8); } });
    this.pb = D.createBuffer({ size: pd.byteLength, usage: U.STORAGE | U.COPY_DST }); D.queue.writeBuffer(this.pb, 0, pd); this.setGas(gas);
  }
  setGas(gas) {
    this.gas = gas; if (this.trail) this.trail.destroy(); const n = gas.n, sz = (TRAIL_N + 1) * 16; this.trail = this.dev.createBuffer({ size: n * sz, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC }); { const f = new Float32Array(n * sz / 4); for (let i = 0; i < n; i++) f[i * sz / 4 + 3] = -1; this.dev.queue.writeBuffer(this.trail, 0, f); } this.tt = gas.time;
    this.tg = this.dev.createBindGroup({ layout: this.tl, entries: [[0, this.cam], [2, gas.view], [3, gas.regs], [4, this.pb], [5, this.trail], [7, this.tu]].map(([binding, buffer]) => ({ binding, resource: { buffer } })).concat({ binding: 6, resource: { buffer: gas.meta } }) });
    this.bg = this.dev.createBindGroup({ layout: this.bgl, entries: [this.cam, this.inst, gas.view, gas.regs, this.pb, this.trail].map((buffer, binding) => ({ binding, resource: { buffer } })) }); }
  /** 可動部を現在のクランク角で並べる。s = gasConditions の戻り値 */
  pose(e, th0, s, thrOpen) {
    this.exOpen = s.le.reduce((a, l, i) => a + (l > 2e-4 ? 2 ** i : 0), 0);
    let cur = null; const G = this.G, P = e.P, A = G.A, N = G.N, S = [], T = [], E = [], rails = [], g = this.geo, put = (m, M, c, a) => (a === undefined ? S : T).push([g[m], cur ? M4.mul(cur, M) : M, [...c, a ?? 1]]), rad = Math.PI / 180, ca = e.cyl.map(c => (th0 + c.off) % 720), camA = th0 / 2 * rad, cy = G.camY, rc = P.stroke / 2;
    // クランク軸
    const glow = (m, M, c) => E.push([m, cur ? M4.mul(cur, M) : M, c]), cyl = (a, b, r, c, al) => put('cyl', M4.seg(a, b, r), c, al), Z = z => [0, 0, z];
    const ord = [...G.zc.keys()].sort((i, j) => A.deck[i] - A.deck[j] || G.zc[j] - G.zc[i]), OZ = [0, 0, 1], shift = y => y ? M4.basis([1, 0, 0], [0, 1, 0], OZ, [0, y, 0]) : null, a0 = ca[0] * rad, tilt0 = Math.asin(-rc * Math.sin(a0) / P.rod), KN = Core.KNUCKLE * 27;
    for (const d of new Set(A.deck)) { const L = ord.filter(i => A.deck[i] === d), z0 = G.zc[L[0]], z1 = G.zc[L[L.length - 1]]; cur = shift(G.banks[G.bk[L[0]]].y); cyl(Z(G.zf + 26), Z(z0 + 27), 13, COL.steel); cyl(Z(z1 - 27), Z(G.zr - 18), 24, COL.steel); if (A.banks === 4) { put('gearH', M4.mul(M4.rotZ(-th0 * rad, [0, 0, G.zr - 26]), M4.box([0, 0, 0], 1, 1, 14)), COL.steel); if (!d) { cur = null; put('gearH', M4.mul(M4.rotZ(th0 * rad + Math.PI / Math.round(G.gearH * 0.8), [0, 0, G.zr - 26]), M4.box([0, 0, 0], 1, 1, 14)), COL.brass); } } else { cyl(Z(G.zr - 18), Z(G.zr - 32), 118, COL.dark); cyl(Z(G.zr - 32), Z(G.zr - 40), 95, COL.steel); } }
    for (let i = 0; i < N; i++) {
      const bank = G.banks[G.bk[i]], mm = bank.m; cur = this.bm[G.bk[i]];
      const th = ca[i], a = th * rad, z = G.zc[i], sa = mm * Math.sin(a), pin = [rc * sa, rc * Math.cos(a), z], yp = G.H0 - G.comp - e.pistonY(th, i) * 1e3, wp = [0, yp - 32, z], o = ord.indexOf(i), nx = ord[o + 1], pv0 = ord[o - 1], same = j => j !== undefined && A.row[j] === A.row[i] && A.deck[j] === A.deck[i], web = d => put('web', M4.basis([Math.cos(a), -sa, 0], [sa, Math.cos(a), 0], [0, 0, 11], [0, 0, z + d]), COL.dark);
      if (A.radial) { // 主コンロッド (1番) の大端に、残りの副コンロッドがつながる
        if (!i) { web(20); web(-20); cyl(V3.add(pin, [0, 0, -15]), V3.add(pin, [0, 0, 15]), 17, COL.steel); put('ring', M4.seg(V3.add(pin, [0, 0, -9]), V3.add(pin, [0, 0, 9]), KN + 12), COL.alu); }
        else { cur = null; const w = G.W(i, wp), t = A.beta[i] * rad + tilt0, k = [rc * Math.sin(a0) + KN * Math.sin(t), rc * Math.cos(a0) + KN * Math.cos(t), z], d = V3.norm(V3.sub(w, k)), x = [d[1], -d[0], 0], q0 = V3.add(k, V3.mul(d, 9)), q1 = V3.add(w, V3.mul(d, -13)); cyl(V3.add(k, [0, 0, -13]), V3.add(k, [0, 0, 13]), 7, COL.steel); put('box', M4.basis(V3.mul(x, 14), V3.sub(q1, q0), [0, 0, 9], V3.mul(V3.add(q0, q1), 0.5)), COL.alu); cur = this.bm[G.bk[i]]; }
      } else {
        if (!same(pv0)) web(20); if (!same(nx)) { web(-20); if (nx !== undefined && A.deck[nx] === A.deck[i]) cyl(Z(z - 25), Z(G.zc[nx] + 25), 22, COL.steel); } else if (Math.abs(G.pinA(i) - G.pinA(nx)) > 1) cyl(Z(z - 19), Z(G.zc[nx] + 19), rc + 22, COL.dark); // ピンが別の角度なら、間に腕が入る
        cyl(V3.add(pin, [0, 0, -15]), V3.add(pin, [0, 0, 15]), 17, COL.steel); put('ring', M4.seg(V3.add(pin, [0, 0, -11]), V3.add(pin, [0, 0, 11]), 27), COL.alu);
      }
      put('ring', M4.seg(V3.add(wp, [0, 0, -11]), V3.add(wp, [0, 0, 11]), 16), COL.alu); cyl(V3.add(wp, [0, 0, -30]), V3.add(wp, [0, 0, 30]), 9, COL.steel);
      if (!A.radial || !i) { const dir = V3.norm(V3.sub(wp, pin)), px = [dir[1], -dir[0], 0], q0 = V3.add(pin, V3.mul(dir, A.radial ? KN + 9 : 24)), q1 = V3.add(wp, V3.mul(dir, -13)); put('box', M4.basis(V3.mul(px, 20), V3.sub(q1, q0), [0, 0, 10], V3.mul(V3.add(q0, q1), 0.5)), COL.alu); }
      put('piston', M4.basis([1, 0, 0], [0, 1, 0], [0, 0, 1], [0, yp, z]), COL.alu);
      put('tube', M4.basis([P.bore / 2 + 1, 0, 0], [0, -(P.stroke + G.comp + 34), 0], [0, 0, P.bore / 2 + 1], [0, G.H0, z]), COL.glass, 0.05);
      // 動弁: カム → ロッカーアーム → バルブ (SOHC) / カム → バルブリフター → バルブ (DOHC)
      for (const [k, sd, lift, vm, lm, vc, dz, vx] of [[0, -1, s.li[i] * 1e3, 'vi', 'lobeI', COL.inV], [1, 1, s.le[i] * 1e3, 've', 'lobeE', COL.exV]].flatMap(q => G.v5 && !q[0] ? G.v5.map(v => [...q, v[1], v[0]]) : e.twin ? [[...q, -G.zv], [...q, G.zv]] : [[...q, 0]])) {
        const sv = G.sv, ax = sv ? [0, -1, 0] : vx ? V3.norm([G.cams[0][0] - vx, G.cams[0][1] - G.H0, 0]) : [sd * Math.sin(G.tilt), Math.cos(G.tilt), 0], bx = [ax[1], -ax[0], 0], seat = sv ? [-sv.xp, G.H0 - sv.H, z + (k ? sv.ye : sv.yi)] : vx ? [G.cams[0][0] - ax[0] * G.vl, G.cams[0][1] - ax[1] * G.vl, z + dz] : [sd * G.xv, G.H0, z + dz], v0 = V3.add(seat, V3.mul(ax, -lift)), dL = P.valveLen - 108, tipP = V3.add(v0, V3.mul(ax, P.valveLen)), zl = z + (k ? -11 : 11);
        put(vm, M4.basis(bx, ax, [0, 0, 1], v0), vc); const sp = s.sp[i][k], sy = m => m ? 39 * m / SPRING_SEG - sp[SPRING_SEG - m] * 1e3 : 0; { let y0 = 0; for (let m = 0; m < SPRING_SEG; m++) { const y1 = Math.max(y0 + 1, sy(m + 1)); put('spring' + m, M4.basis(bx, V3.mul(ax, y1 - y0), [0, 0, 1], V3.add(seat, V3.mul(ax, 62 + dL + y0))), COL.spring); y0 = y1; } } cyl(V3.add(v0, V3.mul(ax, 100 + dL)), V3.add(v0, V3.mul(ax, 104 + dL)), 15, COL.steel);
        cyl(V3.add(seat, V3.mul(ax, 34)), V3.add(seat, V3.mul(ax, 64 + dL)), 6.5, COL.brass);
        if (sv) { // カム → タペット → バルブ
          const c = [G.cam[0], G.cam[1], seat[2]]; cyl(tipP, [c[0], c[1] + this.RB + lift, c[2]], 11, COL.rocker); cyl([c[0], c[1] + this.RB + lift + 4, c[2]], [c[0], c[1] + this.RB + lift, c[2]], 14, COL.rocker); put(mm < 0 ? lm + 'm' : lm, M4.mul(M4.rotZ(-mm * ((ca[i] - e.lag) / 2) * rad, c), M4.box([0, 0, 0], 1, 1, 13)), COL.cam);
          if (!k) { const w = sv.x0 - P.bore / 2 + 8; put('box', M4.box([-sv.x0 + w / 2, G.H0 - sv.H / 2, z], w, sv.H, 2 * sv.yw), COL.glass, 0.12); } continue; }
        if (e.twin) {
          cyl(V3.add(v0, V3.mul(ax, 99 + dL)), V3.add(v0, V3.mul(ax, 114 + dL)), 15.5, COL.rocker); const rev = (P.head === 'HIMECA' && !k) !== (mm < 0), c = G.cams[k];
          put(mm < 0 ? lm + 'm' : lm, M4.mul(M4.rotZ((rev ? 1 : -1) * ((th - e.lag + (k ? -e.vvtE : e.vvt)) / 2) * rad, [c[0], c[1], z + dz]), M4.box([0, 0, 0], 1, 1, 13)), COL.cam);
          put('tube', M4.seg([sd * (G.xv + 9), G.H0 + 28, z + dz * 0.35], [seat[0], G.H0 + 1, seat[2]], (k ? P.evD : P.ivD) * 0.44), k ? COL.glassEx : COL.glassIn, 0.08); continue;
        }
        if (A.radial) { // カムリング (前) → タペット → プッシュロッド → ロッカー → バルブ
          const h = lift / 1.5, tip = V3.add(tipP, V3.mul(ax, 4)), t0 = V3.add(seat, V3.mul(ax, P.valveLen + 4)), xr = sd * 26, zr = z + P.bore / 2 + 30 + k * 16, yb = Math.sqrt(62 * 62 - xr * xr) + h, top = [t0[0], t0[1] + h, zr], pv = [t0[0], t0[1] + 8, z + (zr - z) * 0.6];
          cyl([xr, yb, zr], [xr, yb + 34, zr], 9, COL.rocker); cyl([xr, yb + 30, zr], top, 4, COL.steel); put('cyl', M4.seg(top, pv, 6, 7), COL.rocker); put('cyl', M4.seg(pv, tip, 6, 7), COL.rocker); cyl(V3.add(pv, [-11, 0, 0]), V3.add(pv, [11, 0, 0]), 10, COL.rocker); cyl(tip, tipP, 5, COL.steel); continue;
        }
        if (G.push) { // カム → タペット → プッシュロッド → ロッカー → バルブ
          const q = G.push[k], zp = z + q.dz, h = lift / 1.5, c = [G.cam[0], G.cam[1], zp], at = l => V3.add(c, V3.mul(q.d, l)), top = V3.add([q.top[0], q.top[1], zp], V3.mul(q.d, h)), tip = V3.add(tipP, V3.mul(ax, 4)), pv = V3.add([q.top[0], q.top[1] + 6, 0], V3.mul(V3.sub(V3.add(seat, V3.mul(ax, P.valveLen + 4)), [q.top[0], q.top[1] + 6, 0]), 0.4)), p1 = [pv[0], pv[1] + 6, zp], p2 = [pv[0], pv[1] + 6, z];
          put(mm < 0 ? lm + 'm' : lm, M4.mul(M4.rotZ(-mm * ((ca[i] - e.lag) / 2) * rad, c), M4.box([0, 0, 0], 1, 1, 13)), COL.cam); cyl(at(this.RB + h), at(this.RB + h + 34), 10, COL.rocker); cyl(at(this.RB + h + 30), top, 4, COL.steel); put('ball', M4.box(top, 6, 6, 6), COL.steel);
          put('cyl', M4.seg(p1, V3.add(top, [0, 4, 0]), 6, 7), COL.rocker); put('ring', M4.seg(V3.add(p1, [0, 0, 9 * Math.sign(q.dz)]), V3.add(p2, [0, 0, -9 * Math.sign(q.dz)]), 12), COL.rocker); put('cyl', M4.seg(p2, tip, 6, 7), COL.rocker); cyl(tip, tipP, 5, COL.steel); if (bank.cyl[0] === i) cyl([p1[0], p1[1], G.zf - 6], [p1[0], p1[1], G.zr + 6], 7, COL.steel); continue;
        }
        // 当たり面と支点: リフト分だけ支点まわりに回す
        const pad0 = [sd * Math.cos(this.psi) * this.RB, cy + Math.sin(this.psi) * this.RB, 0], piv = [sd * 33, cy + 33, 0], arm = V3.sub(pad0, piv), dl = -sd * Math.min(0.6, lift / this.ratio / Math.hypot(arm[0], arm[1])), co = Math.cos(dl), si = Math.sin(dl), pad = [piv[0] + arm[0] * co - arm[1] * si, piv[1] + arm[0] * si + arm[1] * co, zl];
        const pv = [piv[0], piv[1], z], tip = V3.add(tipP, V3.mul(ax, 4)), pa = [pv[0], pv[1], zl]; put('ring', M4.seg(V3.add(pa, [0, 0, -9]), V3.add(pa, [0, 0, 9]), 12), COL.rocker); put('cyl', M4.seg(pa, pad, 6, 7), COL.rocker); cyl(V3.add(pad, [0, 0, -7]), V3.add(pad, [0, 0, 7]), 5, COL.steel);
        const pt = [pv[0], pv[1], z + (k ? -4 : 4)]; put('cyl', M4.seg(pt, tip, 6, 7), COL.rocker); cyl(tip, tipP, 5, COL.steel);
        put(mm < 0 ? lm + 'm' : lm, M4.mul(M4.rotZ(-mm * ((ca[i] - e.lag) / 2) * rad, [0, cy, zl]), M4.box([0, 0, 0], 1, 1, 13)), COL.cam);
      }
      // 点火プラグ: バルブの横 (クランク軸方向にずらした位置) から排気側へ斜めに抜ける。カム・ロッカーの下は通らない
      const pg = [G.plug[0], G.H0 - 1, z + G.plug[1]], up = V3.norm(G.plugUp), pa2 = (a, b, r, c) => cyl(V3.add(pg, V3.mul(up, a)), V3.add(pg, V3.mul(up, b)), r, c);
      pa2(-3, 0, 1.3, COL.steel); pa2(0, 19, 5, COL.steel); pa2(19, 30, 9, COL.steel); pa2(30, 58, 5.5, [0.93, 0.93, 0.9]); pa2(58, 92, 8.5, COL.dark);
      // 接地電極と火花。火花の長さは、計算で着火させる範囲 (半径 6 mm) に合わせる。形は約 0.1 秒ごとに変える
      const gd = V3.add(pg, [-1, -7, 0]), side = V3.add(pg, [5, -7, 0]); cyl(gd, side, 1, COL.steel); cyl(side, V3.add(pg, [5, 1, 0]), 1, COL.steel);
      if (s.spk && s.spk[i]) {
        const sd = Math.floor(performance.now() / 100) + i * 37, rn = k => { const v = Math.sin(sd * 12.9898 + k * 78.233) * 43758.5453; return v - Math.floor(v) - 0.5; }, top = V3.add(pg, [0, -0.5, 0]); let p0 = top;
        const arc = (a, b, w) => { glow(g.cyl, M4.seg(a, b, w * 2.4), [0.2, 0.4, 1.0, 0.45]); glow(g.cyl, M4.seg(a, b, w), [1, 1, 1, 1]); };
        for (let k = 1; k <= 5; k++) { const f = k / 5, e = k < 5 ? 6 : 0, p1 = V3.add(V3.add(V3.mul(top, 1 - f), V3.mul(gd, f)), [rn(k) * e, 0, rn(k + 9) * e]); arc(p0, p1, 0.7); if (k < 5) arc(p1, V3.add(p1, [rn(k + 20) * 30, rn(k + 25) * 9, rn(k + 30) * 30]), 0.4); p0 = p1; }
        const c = V3.add(pg, [0, -4, 0]); for (const [q, a] of [[7, 0.12], [17, 0.16]]) glow(g.ball, M4.box(c, q, q, q), [0.35, 0.55, 1.0, a]);
      }
      // インジェクター: ヘッドのすぐ外で吸気管の上面に差し、噴霧を吸気バルブへ向ける
      if (P.fuel === 'carb') continue;
      if (P.fuel === 'di') { // 直噴: 吸気バルブの下、燃焼室の端から斜めに差し、噴霧をピストンへ向ける
        const on = s.inj[i] > 0, u = V3.norm([-0.93, 0.37, 0]), o = [-0.88 * P.bore / 2, G.H0 - 2, z], ij = (a, b, r, c) => cyl(V3.add(o, V3.mul(u, a)), V3.add(o, V3.mul(u, b)), r, c); ij(-3, 0, 3, on ? [0.3, 1.2, 0.5] : COL.steel); ij(0, 34, 4, COL.steel); ij(34, 44, 9, COL.alu); ij(44, 82, 8, on ? [0.3, 1.2, 0.5] : COL.inj); ij(82, 92, 5, COL.steel); rails[G.bk[i]] = G.W(i, V3.add(o, V3.mul(u, 98))); if (!i) this.injP = G.W(0, V3.add(o, V3.mul(u, 60))); continue; }
      cur = null; // ここからは管の位置 (世界座標) に合わせる
      const rr = G.regions[G.iR + i], k0 = Math.round(PATH_N * Math.max(0.3, 1 - INJ_POS / 1e3 / rr.L)), q = rr.path[k0], tg = V3.norm(V3.sub(rr.path[k0 + 1].p, rr.path[k0 - 1].p)), on = s.inj[i] > 0, ja = INJ_ANG * Math.PI / 180;
      const iu = V3.norm(V3.add(V3.mul(tg, -Math.cos(ja)), V3.mul(q.n, Math.sin(ja)))), ip = V3.add(q.p, V3.mul(q.n, P.inD / 2 - 3)), ij = (a, b, r, c) => cyl(V3.add(ip, V3.mul(iu, a)), V3.add(ip, V3.mul(iu, b)), r, c);
      ij(0, 6, 4.5, on ? [0.3, 1.2, 0.5] : COL.steel); ij(6, 14, 11, COL.alu); ij(14, 24, 6.5, COL.steel); ij(24, 52, 10, on ? [0.3, 1.2, 0.5] : COL.inj); ij(52, 64, 6.5, COL.steel);
      { const c = V3.add(ip, V3.mul(iu, 40)), sd = V3.norm(V3.cross(iu, [0, 0, 1])); put('box', M4.basis(V3.mul(sd, 9), V3.mul(iu, 14), [0, 0, 10], V3.add(c, V3.mul(sd, -13))), COL.dark); }
      rails[G.bk[i]] = V3.add(ip, V3.mul(iu, 70)); if (!i) this.injP = V3.add(ip, V3.mul(iu, 38));
    }
    cur = null; if (P.fuel !== 'carb' && !A.radial) rails.forEach((q, b) => { const L = G.banks[b].cyl.map(i => G.zc[i]); cyl([q[0], q[1], Math.max(...L) + 30], [q[0], q[1], Math.min(...L) - 30], 8, COL.brass); });
    if (A.radial) for (const k of [0, 1]) put('ring' + k, M4.mul(M4.rotZ((th0 - e.lag) / (N - 1) * rad, [0, 0, P.bore / 2 + 30 + k * 16]), M4.box([0, 0, 0], 1, 1, 12)), COL.cam);
    else G.banks.forEach((bank, ib) => { cur = this.bm[ib]; if (!((G.push || G.sv) && ib % 2)) this.camSide(e, G, bank.m * th0, bank.m * camA, G.zf + 8 + ib % 2 * 22, put, cyl); }); cur = null;
    // スロットル弁
    const shut = (c, tan, up, r, x) => { // バタフライ: 軸まわりに傾く円板。ギロチン: 流れに直角な板が上へ抜ける
      const ax = V3.norm(V3.cross(up, tan)), pl = (n, o) => { const y = V3.cross(n, ax); put('cyl', M4.basis(V3.mul(ax, r), V3.mul(n, 2.5), V3.mul(y, r), o), COL.brass); };
      if (P.shutter === 'slide') { pl(tan, V3.add(c, V3.mul(up, 2 * r * x))); put('box', M4.basis(V3.mul(ax, 2 * r + 8), V3.mul(up, 2 * r + 6), V3.mul(tan, 12), V3.add(c, V3.mul(up, 2 * r + 3))), COL.alu, 0.18); cyl(V3.add(c, V3.mul(up, r + 2 * r * x)), V3.add(c, V3.mul(up, 4 * r + 14)), 3, COL.steel); return; }
      const t = (6 + 84 * x) * rad; pl(V3.add(V3.mul(up, Math.sin(t)), V3.mul(tan, Math.cos(t))), c); cyl(V3.add(c, V3.mul(ax, -r - 14)), V3.add(c, V3.mul(ax, r + 14)), 4, COL.steel); };
    // キャブレター: 絞ったベンチュリー、ノズル、下の燃料だまり
    const carb = (c, tan, up, r) => { const v = P.vent / 2, at = (x, y) => V3.add(c, V3.add(V3.mul(tan, x), V3.mul(up, y))); put('ventA', M4.basis(V3.mul(up, 1), V3.mul(tan, 1), V3.cross(up, tan), at(0, 0)), COL.brass, 0.5); cyl(at(-42, 0), at(-42, r + 12), 2.4, COL.brass); cyl(at(-42, 0), at(-36, 0), 4, COL.brass); put('box', M4.basis(V3.mul(tan, 62), V3.mul(up, 36), V3.mul(V3.norm(V3.cross(up, tan)), 2 * r + 6), at(-30, -r - 24)), COL.alu, 0.35); put('box', M4.basis(V3.mul(tan, 56), V3.mul(up, 18), V3.mul(V3.norm(V3.cross(up, tan)), 2 * r), at(-30, -r - 31)), [0.35, 0.8, 0.45], 0.5); this.injP = at(-30, -r - 20); };
    if (!G.itb) for (const b of G.bodies) { const u = Math.abs(b.d[1]) > 0.9 ? [0, 0, -1] : [0, 1, 0]; shut(b.c, b.d, u, P.thrD / 2 - 0.5, thrOpen / 100); if (P.fuel === 'carb') carb(b.c, V3.mul(b.d, -1), u, P.thrD / 2); }
    else for (let i = 0; i < N; i++) { const q = G.regions[G.iR + i], f = q.path[Math.round(PATH_N * q.thr / q.L)], k = Math.round(PATH_N * q.thr / q.L), tan = V3.norm(V3.sub(q.path[k + 1].p, q.path[k - 1].p)); shut(f.p, tan, f.n, P.inD / 2 - 0.5, thrOpen / 100); if (P.fuel === 'carb') carb(f.p, tan, f.n[1] < 0 ? V3.mul(f.n, -1) : f.n, P.inD / 2); if (P.shutter !== 'slide') put('tube', M4.seg(V3.add(f.p, V3.mul(tan, -20)), V3.add(f.p, V3.mul(tan, 20)), P.inD / 2 + 5), COL.alu, 0.2); }
    // エアクリーナー、ファンネル
    for (const [m, M, c, a] of G.airParts) put(m, M, c, a);
    if (P.ign !== 'direct') { const q = G.dist, a = -camA, r = 11; cyl(V3.add(q, [0, 0, -22]), V3.add(q, [Math.cos(a) * r, Math.sin(a) * r, -22]), 3, COL.brass); if (P.ign.startsWith('points')) { const n = N, o = Math.max(0, Math.cos(n * a)) * 2; for (let k = 0; k < (P.ign === 'points2' ? 2 : 1); k++) { const s = k ? -1 : 1; put('box', M4.box(V3.add(q, [s * (17 + o), 4, -8]), 5, 20, 6), COL.brass); put('box', M4.box(V3.add(q, [s * 23, 4, -8]), 4, 12, 8), COL.steel); } } }
    // ターボ: 羽根車は計算した軸の回転で回る
    if (G.turbo && s.tba !== undefined) {
      const { c, cc, ic } = G.turbo, a = s.tba, X = (o, k, w) => M4.basis([0, Math.cos(a), k * Math.sin(a)], [0, -Math.sin(a), k * Math.cos(a)], [w, 0, 0], o), I = M4.box([0, 0, 0], 1, 1, 1);
      put('whT', X(c, 1, 16), COL.exV); put('whC', X(cc, 1, 16), COL.alu); cyl(c, cc, 5, COL.steel); cyl(V3.add(c, [22, 0, 0]), V3.add(cc, [-20, 0, 0]), 20, COL.dark, 0.35); put('volT', I, COL.glassEx, 0.3); put('volC', I, COL.alu, 0.28);
      for (const n of ['cool1', 'cool2', 'airIn']) put(n, I, COL.glassIn, 0.14); if (G.icBox) { const [bx, by, bz] = G.icBox, top = P.icPos === 'top', wet = P.icCool === 'water', fin = wet ? [0.35, 0.6, 0.95] : COL.alu, n = Math.round((top ? bz : by) / 28); put('box', M4.box(ic, bx, by, bz), fin, 0.18);
        for (let k = -n; k <= n; k++) put('box', top ? M4.box(V3.add(ic, [0, 0, k * 13]), bx - 10, by - 2, 3) : M4.box(V3.add(ic, [0, k * 13, 0]), bx - 10, 3, bz - 2), fin); for (const k of [-1, 1]) { put('box', M4.box(V3.add(ic, [k * (bx / 2 + 12), 0, 0]), 26, by + 4, bz + 4), COL.alu, 0.45);
          if (wet) { const a = V3.add(ic, [k * bx * 0.3, by / 2 + 8, -bz * 0.3]), b = top ? [k * 90, 90, G.zf + 200] : [k * 90, ic[1] + by / 2 + 60, ic[2] + 20]; cyl(a, [a[0], a[1], b[2]], 8, fin, 0.8); cyl([a[0], a[1], b[2]], b, 8, fin, 0.8); } } // 水冷: 青い管が水。前の小さなラジエーターへ
        if (wet) put('box', M4.box([0, top ? 60 : ic[1] + by / 2 + 90, top ? G.zf + 200 : ic[2] + 20], 260, 70, 22), fin, 0.4); }
    }
    // 継ぎ手と外殻
    { const [f, r] = G.flange; cyl(V3.add(f, [0, 0, 5]), V3.add(f, [0, 0, 3]), r + 16, COL.steel); cyl(V3.add(f, [0, 0, -3]), V3.add(f, [0, 0, -5]), r + 16, COL.steel); }
    if (G.cat) { const p = G.regions[G.iM].path, at = x => { const s = x / G.regions[G.iM].L * PATH_N, j = Math.min(PATH_N - 1, Math.floor(s)); return V3.add(V3.mul(p[j].p, 1 - s + j), V3.mul(p[j + 1].p, s - j)); }, k = Math.min(1, Math.max(0, ((s.catT || 300) - 700) / 600)), c = [0.62 + 0.38 * k, 0.58 - 0.25 * k, 0.50 - 0.38 * k], r = 500 * G.cat.D, n = 5; // 触媒: 熱いほど赤い。輪は担体の区切り
      for (let i = 0; i <= n; i++) { const x = G.cat.x0 + (G.cat.x1 - G.cat.x0) * i / n; put('ring', M4.seg(at(x - 0.001), at(x + 0.001), r * (i % n ? 0.97 : 1.04)), i % n ? c : COL.steel); } put('tube', M4.seg(at(G.cat.x0), at(G.cat.x1), r), c, 0.30); }
    { const M = G.regions[G.iM], n = M.path.length - 1, plug = (x, c, side) => { const j = Math.min(n, Math.max(0, Math.round(x / M.L * n))), f = M.path[j], d = V3.norm(V3.add(V3.mul(f.n, side), V3.mul(f.b, 0.35))), r = 1e3 * M.r0, at = k => V3.add(f.p, V3.mul(d, k)); cyl(at(r - 14), at(r + 4), 4.5, COL.alu); cyl(at(r + 4), at(r + 13), 11, COL.steel); cyl(at(r + 13), at(r + 38), 7.5, c); cyl(at(r + 38), at(r + 62), 3, COL.dark); return at(r + 45); }; // 排気のセンサー: O2 (前・後)、排気温
      this.sensP = [+P.o2s && P.fuel !== 'carb' ? plug(0.12, COL.steel, 1) : null, +P.o2s && P.fuel !== 'carb' && G.cat ? plug(Math.min(M.L, G.cat.x1 + 0.09), COL.steel, 1) : null, +P.egt ? plug(0.05, COL.brass, -1) : null]; }
    if (G.sil) { const q = G.sil, r = q.r + 3; for (let k = 0; k <= q.n; k++) { const z = q.p[2] - q.L * k / q.n; put('ring', M4.seg([q.p[0], q.p[1], z + 1.5], [q.p[0], q.p[1], z - 1.5], r), COL.steel); } }
    for (const [i, c] of this.shell) put('r' + i, M4.box([0, 0, 0], 1, 1, 1), c, 0.10);
    // ブロック (素材で色を変える)、冷却、オイル
    const zm = (G.zf + G.zr) / 2, dz = G.zf - G.zr, w = P.bore + 34, BC = { iron: [0.55, 0.42, 0.36], al: [0.72, 0.76, 0.8], forged: [0.62, 0.74, 0.92] }[P.block], air = P.cool.startsWith('air'); if (A.radial) put('tube', M4.seg([0, 0, G.zf + 34], [0, 0, G.zr - 14], P.rod - P.stroke / 2), BC, 0.16); else this.bm.forEach(m => { cur = m; put('box', M4.box([0, G.H0 / 2 + 22, zm], w, G.H0 - 46, dz), BC, 0.05); put('box', M4.box([0, G.H0 + 34, zm], w + 16, 66, dz), COL.glass, 0.03); }); cur = null;
    const fan = (c, r, n, a, col, wd) => { for (let k = 0; k < n; k++) { const t = a + k * 2 * Math.PI / n, d = [Math.cos(t), Math.sin(t), 0], x = [-d[1], d[0], 0]; put('box', M4.basis(V3.mul(d, r - 18), V3.add(V3.mul(x, wd), [0, 0, wd * 0.45]), [0, 0, 2.5], V3.add(c, V3.mul(d, (r + 18) / 2))), col); } cyl(V3.add(c, [0, 0, -7]), V3.add(c, [0, 0, 7]), 19, COL.dark); };
    if (air) { const y0 = G.H0 - P.stroke - G.comp - 20; G.zc.forEach((z, i) => { cur = this.bm[G.bk[i]]; for (let y = y0; y < G.H0 - 8; y += 9) put('ring', M4.basis([P.bore / 2 + 24, 0, 0], [0, 2.2, 0], [0, 0, Math.min(P.bore / 2 + 24, G.pitch / 2 - 1)], [0, y, z]), BC, 0.32); }); this.bm.forEach(m => { cur = m; for (let y = G.H0 + 12; y < G.H0 + 64; y += 10) put('box', M4.box([0, y, zm], w + 44, 2, dz + 6), BC, 0.10); }); cur = null; }
    if (P.cool === 'airF') { const c = A.banks > 1 || A.radial ? [0, 0, G.zf + 90] : [-P.bore / 2 - 95, G.H0 * 0.72, G.zf - 20]; put('tube', M4.seg(V3.add(c, [0, 0, -26]), V3.add(c, [0, 0, 26]), 82), COL.alu, 0.2); fan(c, 78, 12, -th0 * rad * 1.8, COL.alu, 16); cyl([0, 0, G.zf + 24], [0, 0, G.zf + 34], 34, COL.dark); }
    if (!air) { const zr = G.zf + (P.turbo ? 235 : 165), y = A.banks > 2 || A.radial ? 0 : G.H0 * (Math.abs(A.beta[0]) > 80 ? 0.2 : 0.62); put('box', M4.box([0, y, zr], 430, 300, 26), COL.alu, 0.03); for (const s of [-1, 1]) put('box', M4.box([0, y + s * 156, zr], 430, 14, 34), COL.dark, 0.25); for (let k = -5; k <= 5; k++) put('box', M4.box([0, y + k * 26, zr], 426, 1.5, 24), COL.alu, 0.07);
      this.fanA = (this.fanA || 0) + (s.fanOn ? 0.35 : 0); if (P.cool === 'waterC') { fan([0, y - 30, zr - 40], 125, 5, -th0 * rad * 1.1, [0.85, 0.85, 0.82], 34); cyl([0, y - 30, G.zf + 30], [0, y - 30, zr - 46], 8, COL.steel); } else fan([-70, y, zr - 34], 105, 7, this.fanA, [0.25, 0.27, 0.3], 26);
      cyl(G.W(0, [-60, G.H0 + 30, G.zf + 4]), [-120, y + 140, zr - 8], 13, COL.dark); cyl([P.bore / 2 - 10, 60, G.zf + 4], [130, y - 140, zr - 8], 13, COL.dark); }
    if (!A.radial || P.oil === 'dry') { const yb = -P.stroke / 2 - 46 + Math.min(...G.banks.map(b => b.y)), dry = P.oil === 'dry', h = dry ? 18 : 74, g = Math.atan(P.latG), OIL = [0.85, 0.55, 0.12]; if (!A.radial) put('box', M4.box([0, yb - h / 2, zm], w + 6, h, dz), COL.dark, 0.16);
      if (dry) { const t = [-P.bore / 2 - 150 - (A.banks > 1 || A.radial ? 260 : 0), -20, G.zf - 60]; put('tube', M4.seg(t, V3.add(t, [0, 190, 0]), 52), COL.alu, 0.25); cyl(V3.add(t, [0, 2, 0]), V3.add(t, [0, 120, 0]), 49, OIL, 0.45); cyl([-w / 2, yb - 8, G.zf - 40], [t[0], yb - 8, t[2]], 9, COL.steel); cyl([t[0], yb - 8, t[2]], t, 9, COL.steel); cyl([-52, -30, G.zf + 20], [-52, -30, G.zf + 62], 24, COL.alu); }
      else { const c = Math.cos(g), q = Math.sin(g), wd = Math.min(w, 34 / Math.max(q, 0.05)); put('box', M4.basis([wd * c, wd * q, 0], [-22 * q, 22 * c, 0], [0, 0, dz - 6], [(w - wd) / 2, yb - h + 16 + wd * q / 2 * 0.8, zm]), OIL, 0.4); cyl([0, yb - h + 8, zm], [0, yb + 6, zm], 7, COL.steel); cyl([0, yb - h + 4, zm], [0, yb - h + 9, zm], 20, COL.steel); } }
    S.sort((a, b) => a[0].first - b[0].first); this.ns = S.length; this.ne = E.length; const all = S.concat(T, E).slice(0, this.maxI); this.draws = all.map(a => a[0]); all.forEach((a, i) => { this.idata.set(a[1], i * 20); this.idata.set(a[2], i * 20 + 16); }); this.dev.queue.writeBuffer(this.inst, 0, this.idata, 0, all.length * 20);
  }
  /** バンク1つ分のカム軸と、クランクからの駆動 */
  camSide(e, G, th0, camA, zt, put, cyl) {
    const P = e.P, rad = Math.PI / 180, cy = G.camY;
    // カム軸・ロッカー軸
    for (const c of G.cams || [G.cam]) cyl([c[0], c[1], G.zf + 14], [c[0], c[1], G.zr], 10, COL.cam); if (!e.twin && !G.push && !G.sv) for (const sd of [-1, 1]) cyl([sd * 33, cy + 33, G.zf - 6], [sd * 33, cy + 33, G.zr + 6], 7, COL.steel);
    // スプロケットとチェーン (クランク:カム = 2:1)。ハイメカは排気カムだけを駆動し、吸気カムは歯車で回す
    const rs = 24, rl = 48, driven = !e.twin ? [[...G.cam, 0]] : P.head === 'HIMECA' ? [[...G.cams[1], -e.vvtE]] : [[...G.cams[1], -e.vvtE], [...G.cams[0], e.vvt]];
    const dv = P.camDrive; if (dv === 'shaft') { // 縦軸と傘歯車
      for (const c of driven) { const d = V3.norm([c[0], c[1], 0]), H = Math.hypot(c[0], c[1]), up = a => V3.add(V3.mul(d, a), [0, 0, zt + 6]), sp = M4.rotZ(0, [0, 0, 0]), bv = (p, ax, a, s, col) => { const x0 = Math.abs(ax[2]) > 0.9 ? [1, 0, 0] : [0, 0, 1], y0 = V3.cross(ax, x0), x = V3.add(V3.mul(x0, Math.cos(a)), V3.mul(y0, Math.sin(a))); put('bevel', M4.basis(V3.mul(x, s), ax, V3.mul(V3.cross(x, ax), s), p), col); };
        cyl(up(14), up(H - 26), 7, COL.steel); bv([0, 0, zt - 8], [0, 0, 1], -th0 * rad, 1, COL.brass); bv(up(4), d, th0 * rad, 1, COL.steel); bv(up(H - 16), V3.mul(d, -1), th0 * rad, 1, COL.steel); bv([c[0], c[1], zt - 14], [0, 0, 1], -camA, 2, COL.brass); }
    } else if (dv === 'gear') {
      let dir = 1, rot = th0 * rad * 24; put('sprS', M4.mul(M4.rotZ(-th0 * rad, [0, 0, zt]), M4.box([0, 0, 0], 1, 1, 9)), COL.steel); for (const [x, y, r] of G.idler) { put('idler', M4.mul(M4.rotZ(dir * rot / r, [x, y, zt]), M4.box([0, 0, 0], 1, 1, 9)), COL.brass, 0.75); cyl([x, y, zt - 8], [x, y, zt + 8], 6, COL.steel); dir = -dir; }
      for (const c of driven) put('sprL', M4.mul(M4.rotZ(-camA - c[2] / 2 * rad, [c[0], c[1], zt]), M4.box([0, 0, 0], 1, 1, 9)), COL.steel, 0.4); if (G.idler2) put('idler2', M4.mul(M4.rotZ(camA * 48 / G.idler2, [0, G.camY, zt]), M4.box([0, 0, 0], 1, 1, 9)), COL.brass, 0.75);
    } else {
    put('sprS', M4.mul(M4.rotZ(-th0 * rad, [0, 0, zt]), M4.box([0, 0, 0], 1, 1, 7)), COL.steel); for (const c of driven) put('sprL', M4.mul(M4.rotZ(-camA - c[2] / 2 * rad, [c[0], c[1], zt]), M4.box([0, 0, 0], 1, 1, 7)), COL.steel, 0.22);
    if (P.head === 'HIMECA') { const c = G.cams, n = Math.round(c[1][0] * 0.9); for (const k of [0, 1]) put('gear', M4.mul(M4.rotZ((k ? -camA : camA) + (k ? Math.PI / n : 0), [c[k][0], c[k][1], G.zf - 4]), M4.box([0, 0, 0], 1, 1, 8)), k ? COL.steel : COL.brass); }
    { const { at, L: tot } = beltPath([[0, 0, rs], ...driven.map(c => [c[0], c[1], rl])]), n = Math.round(tot / 9 / 2) * 2, off = (th0 * rad * rs) % (2 * tot / n);
      for (let i = 0; i < n; i++) { const a = at(i * tot / n - off), b = at((i + 1) * tot / n - off), d = [b[0] - a[0], b[1] - a[1], 0], x = V3.norm([-d[1], d[0], 0]), w = dv === 'belt' ? 16 : i & 1 ? 9 : 5; if (dv === 'belt') { put('box', M4.basis(V3.mul(x, 3), V3.mul(d, 1.12), [0, 0, w], [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, zt]), i & 1 ? COL.dark : [0.2, 0.21, 0.23]); continue; } put('box', M4.basis(V3.mul(x, 6), V3.mul(d, 1.12), [0, 0, w], [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, zt]), i & 1 ? COL.dark : COL.brass); } } }
  }
  /** 世界座標 mm → 表示枠の中の位置 px (画面の外なら null) */
  project(p) { const m = this.vp; if (!m) return null; const f = k => m[k] * p[0] + m[4 + k] * p[1] + m[8 + k] * p[2] + m[12 + k], w = f(3), x = (f(0) / w + 1) / 2 * this.cv.clientWidth, y = (1 - f(1) / w) / 2 * this.cv.clientHeight; return w > 0 && x > 0 && y > 0 && x < this.cv.clientWidth && y < this.cv.clientHeight ? [x, y] : null; }
  render(enc) {
    const r = Math.min(devicePixelRatio || 1, 1.5), W = Math.max(1, Math.round(this.cv.clientWidth * r)), H = Math.max(1, Math.round(this.cv.clientHeight * r));
    if (this.cv.width !== W || this.cv.height !== H || !this.ms) { this.cv.width = W; this.cv.height = H; this.ms && this.ms.destroy(); this.dp && this.dp.destroy(); const U = GPUTextureUsage.RENDER_ATTACHMENT; this.ms = this.dev.createTexture({ size: [W, H], sampleCount: 4, format: this.fmt, usage: U }); this.dp = this.dev.createTexture({ size: [W, H], sampleCount: 4, format: 'depth24plus', usage: U }); }
    const sx = this.shift || 0, { x, y, z } = this.axes(), eye = V3.add(this.target, V3.mul(z, this.dist)), c = Math.cos(this.roll || 0), s = Math.sin(this.roll || 0), vp = M4.mul(M4.mul(M4.mul([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, sx, 0, 0, 1], M4.persp(0.62, W / H, this.dist * 0.03, this.dist * 5 + 3000)), M4.look(eye, this.target)), [c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]); // roll: 身震い (クランク軸まわりの傾き)
    this.vp = vp; this.dev.queue.writeBuffer(this.cam, 0, new Float32Array([...vp, ...eye, 1, ...x, 0, ...y, 0, Math.max(this.size, this.dist * 0.0011) * Math.cbrt(150000 / (this.gas.n / this.G.over)) * this.grow, this.mode, this.alpha, this.exOpen || 0, ...[[this.hs, 1], [this.bx, -1], [this.bT, 0]].flatMap(([a, d]) => Array.from({ length: 16 }, (_, i) => a && a[i] !== undefined ? a[i] : d)), ...(this.G.cat ? [this.G.iM, this.G.cat.x0, this.G.cat.x1, this.G.cat.D / (2 * this.G.regions[this.G.iM].r0)] : [0, 0, 0, 0])]));
    { const dt = this.gas.time - this.tt; this.tt = this.gas.time; if (dt > 0) { this.dev.queue.writeBuffer(this.tu, 0, new Float32Array([dt, 0, 0, 0])); const c = enc.beginComputePass(); c.setBindGroup(0, this.tg); c.setPipeline(this.drag); c.dispatchWorkgroups(Math.ceil(this.gas.n / 64)); c.end(); } }
    const p = enc.beginRenderPass({ colorAttachments: [{ view: this.ms.createView(), resolveTarget: this.ctx.getCurrentTexture().createView(), clearValue: { r: 0.055, g: 0.062, b: 0.075, a: 1 }, loadOp: 'clear', storeOp: 'discard' }], depthStencilAttachment: { view: this.dp.createView(), depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'discard' } });
    p.setBindGroup(0, this.bg); p.setVertexBuffer(0, this.vb); p.setIndexBuffer(this.ib, 'uint32'); p.setPipeline(this.solid); const D = this.draws; for (let i = 0, j; i < this.ns; i = j) { for (j = i + 1; j < this.ns && D[j] === D[i]; j++); p.drawIndexed(D[i].count, j - i, D[i].first, 0, i); }
    p.setPipeline(this.dots); p.draw(4, this.gas.n * 3); p.setPipeline(this.lines); p.draw(TRAIL_N * 2, this.gas.n); p.setPipeline(this.glass); const ge = D.length - this.ne; for (let i = this.ns; i < ge; i++) p.drawIndexed(D[i].count, 1, D[i].first, 0, i); if (this.ne) { p.setPipeline(this.spark); for (let i = ge; i < D.length; i++) p.drawIndexed(D[i].count, 1, D[i].first, 0, i); } p.end();
  }
}
