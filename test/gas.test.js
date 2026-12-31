// 気体力学の単体検証: 理論解との比較
const test = require('node:test'), assert = require('node:assert');
const core = require('../js/physics.js'), cold = core.factory({ constantCv: true });
const wall = (c, p, right) => c.boundary(p, right, null, 0, c.newBC());
const near = (a, b, rel, msg) => assert.ok(Math.abs(a - b) <= rel * Math.abs(b), `${msg}: ${a} vs ${b}`);

test('Sod 衝撃波管: 厳密解 (γ=1.4) と一致', () => {
  const n = 400, R = 287, P = new cold.Pipe(1, n, () => 0.05, 300, 1e5, 300);
  P.friction = P.heat = false;
  // ρ=1/0.125, p=1/0.1 (×1e5)
  for (let i = 0; i < n; i++) { const L = i < n / 2; P.setCell(i, L ? 1e5 : 1e4, L ? 1e5 / R : 1e4 / (0.125 * R), 0, 0, 0); }
  P.primitives();
  const s = Math.sqrt(1e5), tEnd = 0.2 / s; let t = 0;
  while (t < tEnd) { const dt = Math.min(0.8 * P.dx / P.smax, tEnd - t); P.step(dt, wall(cold, P, false), wall(cold, P, true)); t += dt; }
  // 厳密解の既知値: p*=0.30313, u*=0.92745, ρ*L=0.42632, ρ*R=0.26557
  const at = x => Math.floor(x * n);
  near(P.p[at(0.6)] / 1e5, 0.30313, 0.005, 'p*'); near(P.u[at(0.6)] / s, 0.92745, 0.005, 'u*');
  near(P.r[at(0.6)], 0.42632, 0.01, 'rho*L'); near(P.r[at(0.77)], 0.26557, 0.01, 'rho*R');
  let k = n - 1; while (P.p[k] < 2e4) k--;
  near((k + 1) / n, 0.5 + 1.75216 * 0.2, 0.01, '衝撃波の位置');
});

test('断面積変化管の静止状態が保たれる', () => {
  const P = new core.Pipe(0.5, 50, x => 0.03 + 0.03 * x, 300, 1.3e5, 300); P.heat = false;
  for (let i = 0; i < 2000; i++) P.step(0.8 * P.dx / P.smax, wall(core, P, false), wall(core, P, true));
  assert.ok(Math.max(...P.u.map(Math.abs)) < 1e-6);
});

test('閉管の質量・エネルギー保存', () => {
  const P = new core.Pipe(0.5, 50, x => 0.03 + 0.03 * x, 300, 1e5, 300); P.heat = false;
  for (let i = 0; i < 15; i++) P.setCell(i, 6e5, 1500, 0, 1, 0); P.primitives();
  const a = P.totals(); for (let i = 0; i < 3000; i++) P.step(0.8 * P.dx / P.smax, wall(core, P, false), wall(core, P, true));
  const b = P.totals(); near(b.m, a.m, 1e-11, '質量'); near(b.E, a.E, 1e-11, 'エネルギー');
});

test('片側開口管の固有振動 = c/4L', () => {
  const L = 0.5, P = new core.Pipe(L, 100, () => 0.04, 298.15, core.P0, 298.15); P.friction = P.heat = false;
  for (let i = 0; i < 100; i++) P.setCell(i, core.P0 * (1 + 0.005 * Math.cos(Math.PI / 2 * (i + 0.5) / 100)), 298.15, 0, 0, 0); P.primitives();
  const amb = new core.Volume(1, core.P0, 298.15); let t = 0, prev = 1; const zero = [];
  const out = core.newBC();
  while (zero.length < 7 && t < 0.05) {
    const dt = 0.8 * P.dx / P.smax; P.step(dt, wall(core, P, false), core.boundary(P, true, amb, P.Af[100], out)); t += dt;
    const d = P.p[0] - core.P0; if (d * prev < 0) zero.push(t); prev = d || prev;
  }
  const f = 3 / (zero[6] - zero[0]); near(f, P.c[50] / (4 * L), 0.015, '周波数');
});

test('ノズル流: チョーク流量の理論値', () => {
  const g = 1.4, R = 287, p = 5e5, T = 400;
  near(core.orificeFlux(p, T, g, R, 1e5), p * Math.sqrt(g / (R * T)) * Math.pow(2 / (g + 1), 3), 1e-9, 'チョーク');
  near(core.orificeFlux(p, T, g, R, 4e5), p / Math.sqrt(R * T) * Math.sqrt(2 * g / (g - 1) * (0.8 ** (2 / g) - 0.8 ** (2.4 / g))), 1e-9, '亜音速');
});

test('火炎形状: 体積の半径微分 = 表面積、全体積', () => {
  const a = 0.043, h = 0.009;
  for (const r of [0.004, 0.02, 0.0435]) near((core.flameGeometry(r + 1e-7, a, h).V - core.flameGeometry(r - 1e-7, a, h).V) / 2e-7, core.flameGeometry(r, a, h).A, 1e-4, 'dV/dr');
  near(core.flameGeometry(0.05, a, h).V, Math.PI * a * a * h, 1e-12, '全体積');
});
