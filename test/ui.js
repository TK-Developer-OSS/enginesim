// 画面 (app.js) の設定の扱いを、画面なしで動かす。スライダーの一覧、プリセット、連動 (ボアと弁径など)、組み合わせの制限は app.js の本物を使う
const fs = require('fs'), path = require('path'), core = require('../js/physics.js'), MAPS = require('../js/maps.js');
const src = fs.readFileSync(path.join(__dirname, '../js/app.js'), 'utf8'), head = src.slice(0, src.indexOf('const Q = new URLSearchParams')), a = src.indexOf('inputs.rod.oninput'), hand = src.slice(a, src.indexOf('let baseCam', a)), line = k => { const i = src.indexOf(k); return src.slice(i, src.indexOf('\n', i)); };
/** プリセット name から始めて change(項目, 値) で動かせる画面 */
function open(name) {
  const f = new Function('engineCoreFactory', 'ECU_MAPS', 'document', `const fmt = (v, d = 0) => v.toFixed(d);\n${head}
    let P = Object.assign({}, D, { mode: 'load', throttle: 100, load: 1.6, dx: 40 }, PRESETS[NAME]); Object.assign(P, factory(P), legal({ ...P, ...factory(P) })); setMaps(NAME);
    const presetSel = () => {}, pickCam = () => {}, sync = () => {}, inputs = {}; for (const g of CONTROLS) for (const c of g[2]) inputs[c[0]] = { c, disabled: false, row: { firstChild: {} }, options: Array.isArray(c[2]) ? c[2].map(o => ({ value: o[0], hidden: false, disabled: false })) : [] };
    const geoArr = () => Core.arrange(P), hid = {}, show = (k, v) => { hid[k] = !v; }, shown = () => { ${line("  const r = P.mode === 'racing'; show('throttle'")} };
    let best = { w: 0, rpm: 0 }, fresh = false, pend = {}, applyT = 1, mapDirty = false; ${line('const losesPeak')}
    ${line('function apply(p)')}
    ${line('function mapsFor(p)')}
    ${hand}
    return { /** 今の設定で画面に出ていて、触れる項目か (v: 選べる選択肢か) */ can(k, v) { for (const x in hid) delete hid[x]; shown(); const el = inputs[k], o = el.options.find(o => o.value === String(v)); return !hid[k] && !el.disabled && !(o && o.disabled); }, warn: () => injWarn(P), CONTROLS, PRESETS, CAM_SETS, get P() { return P; }, get pend() { return pend; }, get mapDirty() { return mapDirty; }, get facMaps() { return facMaps; }, settle() { pend = {}; mapDirty = false; return this; }, inputs, apply, change(k, v) { const el = inputs[k]; el.value = String(v); if (el.oninput) el.oninput(); else apply({ [k]: typeof D[k] === 'boolean' ? el.value === '1' : typeof D[k] === 'number' ? +el.value : el.value }); return this; } };`.replace(/NAME/g, JSON.stringify(name)));
  return f(core.factory, MAPS, { getElementById: () => ({ value: '0' }) });
}
const CONTROLS = open('2.0L SOHC 標準').CONTROLS.flatMap(g => g[2]), find = s => Object.keys(open('2.0L SOHC 標準').PRESETS).find(k => k.includes(s));
/** 1条件を、落ち着くまで計算する。j: { pre 元のプリセット, set [[項目, 値]...] 順に動かす, rpm, thr } */
function solve(j) {
  const u = open(find(j.pre)); for (const [k, v] of j.set) u.change(k, v); const P = { ...u.P, dx: j.dx || 50, mode: 'fixed', rpm: j.rpm, throttle: j.thr }, e = new core.Engine(P), s = e.runSteady(), v = s.veCyl, x = s.ex || [];
  return { Tq: s.torque / 9.80665, PS: s.power / 735.5, ve: s.ve, lam: s.lam, spark: s.spark, ca50: s.ca50, knock: s.knock, fmep: s.fmep, pmep: -s.pmep, imep: s.imep / 1e5, map: s.map / 1e3, boost: s.boost / 98066.5, pmax: s.pmax / 1e5, egt: s.egt, Tc: s.Tc, Tl: s.Tl, oilP: s.oilP, jump: s.jump * 1e3, miss: s.miss, etaB: s.etaB, sparkE: s.sparkE, lag: s.lagMax - s.lagMin, spread: Math.max(...v) - Math.min(...v), pCol: x[0] - 101325, pSil: x[3] - 101325, dpCat: x[1] - x[2], tOut: x[6], massErr: s.massErr, energyErr: s.energyErr, vd: e.Vd * e.N * 1e6, bent: e.cyl.some(c => c.bent[0] || c.bent[1]) };
}
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads'), W = +process.env.WORKERS || Math.max(2, Math.min(10, require('os').cpus().length - 2)), memo = new Map(), queue = []; let live = 0;
/** 計算を並列に回す。同じ条件は1回しか計算しない */
function run(j) { const k = JSON.stringify([j.pre, j.set, j.rpm, j.thr, j.dx]); if (!memo.has(k)) memo.set(k, new Promise((ok, ng) => { queue.push([j, ok, ng]); if (live < W) spawn(); })); return memo.get(k); }
function spawn() { live++; const w = new Worker(__filename, { workerData: 'solve' }); let now; const next = () => { now = queue.shift(); if (now) w.postMessage(now[0]); else { live--; w.terminate(); } }; w.on('message', r => { if (r.error) now[2](new Error(JSON.stringify(now[0]) + ' ' + r.error)); else now[1](r); next(); }); w.on('error', e => now && now[2](e)); next(); }
if (!isMainThread && workerData === 'solve') parentPort.on('message', j => { let r; try { r = solve(j); } catch (e) { r = { error: e.stack }; } parentPort.postMessage(r); });
module.exports = { open, CONTROLS, find, core, run };
