// エンジン全体の検証
const test = require('node:test'), assert = require('node:assert');
const core = require('../js/physics.js'), cold = core.factory({ constantCv: true });
const run = (o, C) => { const e = new (C || core).Engine(Object.assign({ dx: 40 }, o)); return [e, e.runSteady()]; };
const inR = (x, a, b, n) => assert.ok(x > a && x < b, `${n}=${x}`);

test('断熱モータリング圧縮が p V^γ = 一定 に従う', () => {
  const e = new cold.Engine({ arr: 'L1', rpm: 1000, combustion: false, adiabatic: true }), c = e.cyl[0]; e.runSteady(3);
  while (!(c.th > 612 && c.th < 614)) e.step();
  const p = c.g.p, V = c.g.V; while (c.th > 600 && c.th < 719) e.step();
  const ideal = p * Math.pow(V / c.g.V, 1.4); assert.ok(Math.abs(c.g.p / ideal - 1) < 0.002, `${c.g.p} vs ${ideal}`);
});
test('質量・エネルギー収支が閉じる (4-1 / 4-2-1、噴射、サイレンサー)', () => {
  for (const o of [{ rpm: 3000 }, { rpm: 5000, exType: '4-2-1', silN: 3, throttle: 15, exUneven: 20 }]) { const s = run(o)[1]; assert.ok(Math.abs(s.massErr) < 1e-10, `${s.massErr}`); assert.ok(Math.abs(s.energyErr) < 1e-10, `${s.energyErr}`); }
});
test('格子収束: セル長 40mm と 20mm', () => { const a = run({ rpm: 5000 })[1], b = run({ rpm: 5000, dx: 20 })[1]; inR(a.ve / b.ve, 0.97, 1.03, 'VE比'); inR(a.imep / b.imep, 0.97, 1.03, 'IMEP比'); });
test('2.0L SOHC として妥当な範囲、λ が目標に追従', () => { const s = run({ rpm: 5500 })[1]; inR(s.power / 735.5, 110, 160, 'PS'); inR(s.torque / 9.80665, 15, 21, 'kgfm'); inR(s.bsfc, 230, 350, 'BSFC'); inR(s.lam, 0.84, 1.0, 'λ'); });
test('インジェクターが小さすぎると薄くなる', () => { const s = run({ rpm: 6000, injFlow: 150 })[1]; assert.ok(s.duty > 0.95, `${s.duty}`);
  const fuel = 150 / 60e6 * 745 * 120 / 6000, air = s.ve * core.P0 / (287 * core.T0) * Math.PI / 4 * 0.086 ** 3; // 全開噴射での燃料量から求めた λ
  inR(s.lam / (air / fuel / core.AFR), 0.93, 1.07, 'λ/手計算'); assert.ok(s.lam > 1.05); });
test('弱いスプリングは高回転でバルブジャンプを起こす', () => { assert.ok(run({ rpm: 8200, spring: 14, springPre: 120, valveMass: 150 })[1].jump > 2e-4); assert.ok(run({ rpm: 6000 })[1].jump < 1e-4); });
test('サージング: カムの振動の整数倍がスプリングの固有振動数と重なる回転数で揺れが大きくなる', () => {
  const e = new core.Engine({}), f = 0.5 * Math.sqrt(e.P.spring * 1e3 / core.springMass(e.P.spring));
  const surge = rpm => { const s = core.newValve(); let u = 0; for (let k = 0; k < 14; k++) for (let a = 0; a < 720; a += 0.1) { core.valveStep(s, e.camLifts(a)[0], 0.1 / (rpm * 6), e.P, 0); if (k > 9) u = Math.max(u, s.surge); } return u; };
  for (const n of [7, 9]) { const r = 120 * f / n, on = Math.max(...[-60, 0, 60].map(d => surge(r + d))), off = Math.max(surge(120 * f / (n + 0.5)), surge(r - (120 * f / n - 120 * f / (n + 0.5)))); assert.ok(on > 1.3 * off, `${n}次 ${r.toFixed(0)} rpm: ${on} vs ${off}`); }
});
test('バルブ: 遅く回すとカムどおりに動き、必ず着座する', () => {
  const e = new core.Engine({}), s = core.newValve(); let d = 0; for (let a = 0; a < 1440; a += 0.1) { const c = e.camLifts(a % 720)[0]; core.valveStep(s, c, 0.1 / 6000, e.P, 0); d = Math.max(d, Math.abs(s.x - c)); } assert.ok(d < 1e-4, `${d}`); assert.equal(s.x, 0);
});
test('細いエキマニ・サイレンサーは高回転の出力を下げる', () => { const a = run({ rpm: 6000 })[1], b = run({ rpm: 6000, tailD: 28, silN: 3 })[1]; assert.ok(b.power < 0.95 * a.power, `${b.power} ${a.power}`); });
test('レーシング: アイドル、吹け上がり、レブリミット、戻り', () => {
  const e = new core.Engine({ dx: 40 }); e.set({ mode: 'racing' }); e.degMax = 0.8; const go = (t, p) => { e.pedal = p; const t0 = e.time; let m = 0; while (e.time - t0 < t) { e.step(); m = Math.max(m, e.w); } return [e.w, m].map(w => w * 30 / Math.PI); };
  inR(go(2.5, 0)[0], 600, 1300, 'アイドル'); inR(go(1.2, 100)[1], 7300, 7800, 'レブリミット'); assert.ok(go(2, 0)[0] < 5500);
});
test('スロットル開度だけで回転数が決まる', () => {
  const rpm = t => { const e = new core.Engine({ dx: 40 }); e.set({ mode: 'load', throttle: t }); e.degMax = 0.8; while (e.time < 4) e.step(); const a = e.w; while (e.time < 4.5) e.step(); assert.ok(Math.abs(e.w / a - 1) < 0.12, `${t}% 不安定 ${a} ${e.w}`); return e.w * 30 / Math.PI; };
  const r = [0, 8, 25, 100].map(rpm); console.log('0/8/25/100% →', r.map(Math.round).join(' ')); inR(r[0], 600, 1300, 'アイドル'); assert.ok(r[0] < r[1] && r[1] < r[2] && r[2] < r[3]); inR(r[3], 5000, core.DEFAULTS.revLimit + 200, '全開 (直結ギヤでは上限まで回る)');
});
