'use strict';
/* ガスの粒子計算 (WebGPU compute)。
 * 1粒 = 一定質量のガスのかたまり。位置・速度・内部エネルギーを持ち、
 *   移動 → 壁/ピストン/弁での反射・通過 → セルごとの衝突 (運動量とエネルギーを保存)
 * を繰り返す (多粒子衝突動力学 MPCD)。1刻みは4段のパイプライン: クランクとターボ、動弁、粒の段 (前の刻みの衝突 → 移動 → 集計) とセルの段 (平均・消去・圧力)。
 * 粒を読み書きするのは1刻みに1回だけ。1コマ分の全刻みを1つのコマンドにまとめて GPU に送る。
 * クランクも GPU で回す (crank): 粒がピストンに与えた力積 × 腕の長さ − 摩擦 − 負荷で回転が変わり、その角度のピストンと弁を次の粒の段が使う。
 * 圧力・圧縮加熱・噴流・音波は式で与えず、粒の運動から生じる。
 * 管の中は中心線に沿った座標 (s, y, z) で計算し、曲がりは描画時だけ反映する。 */
const META = { ea: 4, ep: 388, hi: 516, en: 660, hx: 1044, cy: 1332, im: 1524, tw: 1540, qw: 1604, kn: 1668, kI: 1684, mp: 1748, es: 2108, ec: 2124, ck: 2380, ch: 2412, cm: 2572, tb: 2588, snap: 2620, vp: 2620, va: 2684, wr: 3212, us: 3276, kt: 5324, kb: 5388, uf: 5612, ox: 6632, vw: 6680, size: 6712 }, LOG_N = 512, STEP_ARR = ['be', 'tp', 'bi', 'bo', 'inj', 'tc']; // Meta の並び (4バイト単位。snap より前を読み戻す)、弁の動きの記録に残す刻みの数 と、1刻みの条件のうち気筒ごとの配列
const GAS_COMMON = /* wgsl */`
struct Part { a: vec4f, b: vec4f }            // a: 位置 m, 区画|種類<<8   b: 速度 m/s, 内部エネルギー J/kg
struct Reg { kind: u32, c0: u32, ns: u32, nl: u32, L: f32, r0: f32, r1: f32, thr: f32, sType: u32, sTgt: u32, sArg: u32, eType: u32, eTgt: u32, eArg: u32, sHole: f32, eHole: f32, lp: f32, ky: f32, kz: f32, fs: f32 } // lp: ポートの長さ (正 = 管の終わり側、負 = 始まり側)、ky, kz: ポートの曲がり 1/m (外側の向き)、fs: ポートの壁の摩擦係数
/** 位置 x での管の半径。ポートの部分は太さが一定で、その先 20 mm で管の太さにつなぐ */
fn radius(R: Reg, x: f32) -> f32 { if (R.sType == 5u && R.lp < 0.0) { return select(R.r1, R.r0, x < -R.lp); } if (R.lp > 0.0) { return mix(R.r0, R.r1, smoothstep(R.L - R.lp - 0.02, R.L - R.lp, x)); } if (R.lp < 0.0) { return mix(R.r0, R.r1, smoothstep(-R.lp, 0.02 - R.lp, x)); } return mix(R.r0, R.r1, clamp(x / R.L, 0.0, 1.0)); }
const DEAD = 255u; const RG = 287.5; const PI = 3.14159265;
/** 比熱 cv = 690 + 0.28 T。性能計算の混合気 (694 + 0.265 T) と既燃ガス (720 + 0.28 T。高温での解離を含む) の両方に合う */
fn eint(T: f32) -> f32 { return (690.0 - 1.5 * RG) * T + 0.14 * T * T; }
fn tempInt(e: f32) -> f32 { let a = 690.0 - 1.5 * RG; return 2.0 * e / (a + sqrt(a * a + 0.56 * max(e, 0.0))); }
`;
const CORE = engineCoreFactory(), ECU_AXES = [CORE.MAP_R, CORE.MAP_L];
const GAS_WGSL = GAS_COMMON + /* wgsl */`
struct Step { dt: f32, seed: u32, n: u32, ncyl: u32, lat: f32, nIn: f32, nOut: f32, xv: f32, rvi: f32, rve: f32, iR: u32, iP: u32, iB: u32, last: u32, iX: u32, Tl: f32, amb: f32, ring: u32, nc: u32, z2: f32, pin: f32, Tin: f32, thx: f32, wx: f32,
  be: array<vec4f, 4>, tp: array<vec4f, 4>, bi: array<vec4f, 4>, bo: array<vec4f, 4>, inj: array<vec4f, 4>, tc: array<vec4f, 4>, nR: f32, s1: f32, s2: f32, s3: f32, sv: vec4f, sw: vec4f, gk: array<vec4f, 4>, e0: vec4f, e1: vec4f, e2: vec4f, e3: vec4f, e4: vec4f, e5: vec4f, e6: vec4f, off: array<vec4f, 4>, tdc: array<vec4f, 4>, k0: vec4f, k1: vec4f, k2: vec4f, k3: vec4f, k4: vec4f, k5: vec4f, k6: vec4f, cat: vec4f, cav: vec4f, sky: vec4f } // sky: まわりの空気 (圧力 粒の単位, 圧力 Pa, 温度 K, 吸気圧による蒸発しにくさ 1/K)、off: 気筒ごとのクランク角のずれ、be, tp: 星形のコンロッドの角度 rad と上死点の高さ、bi, bo: 曲がった吸気弁・排気弁が閉じきらずに残る隙間 m。k0: (1 = 角度と回転を指定する, 角度, 回転, 止まっている)、k1: (クランク半径, コンロッド長, 上死点のすき間の高さ, ピストンの面積)、k2: (慣性, 吸気ポートの壁の温度, 負荷の係数, セルのトルク)、k3: (平均有効圧→トルク, 摩擦の一定分, 最高圧の分, 速さの分)、k4: 摩擦の (w², w, w³/w, 1/w) の係数、k5: (油膜が切れる速さ, 1粒の質量, 吸気管の壁がヘッドから離れるほど冷える割合 1/m, 星形の副コンロッドの穴の半径。-1 は星形でない)、k6: (傾き, 傾く速さ, 1/本体の慣性, 1 = 平均を取り直す)。e0: (弁の動きを書く記録の行 (負なら書かない), マフラーの前の管の番号, 燃焼あり, キー), e1: (ポートの渦の強さ, 1 = タンブル 0 = スワール, 噴射開始, 1刻みで噴ける量), e2: (開弁時間の倍率, 点火の補正, レブリミット, 戻す幅), e3: (行程容積/298, 火花のエネルギー J, 平均ピストン速度, 手動の点火時期か -999), e4: (性能計算の吸い込む割合, 点火のばらつき, 過給しすぎ, CDI), e5: (低回転, アクセル全閉, スロットル全閉, 始動中), e6: (燃料 0 吸気管 1 筒内 2 キャブ, 気筒別スロットル, 機械式の進角, 渦崩壊の係数), tdc: 本当の上死点。配列は気筒ごと (16 まで)。pin, Tin: 吸い込む空気の圧力と温度 (ターボなら過給した空気)、thx: タービンの開口の割合、wx: タービンが取り出すエネルギーの割合、tc: 気筒別スロットルの開口の割合、nR: タンクなしのとき吸気管1本に入る粒の数、s1: 燃料が出る場所 (0 吸気管、1 スロットルの手前、2 気筒別のキャブ、3 筒内)、s2: 1 なら弁の裏の膜から、s3, Tl: 燃焼室とシリンダーの壁の温度 K、lat: 全部蒸発したときに空気から奪う熱 J/kg (液の粒が冷たい分 142 kJ/kg を含む)、sv: サイドバルブのバルブ室 [外の壁まで, 幅の半分, 高さ, 容積]、gk: 抜けたガスケット (整数部: 漏れる先の気筒 + 1、99 は外。小数部: 縁の 3 mm の帯に当たった粒が抜ける割合)、sw: [弁の中心, 吸気弁, 排気弁の位置] (ほかの形式では 0)
struct Acc { n: atomic<i32>, x: atomic<i32>, y: atomic<i32>, z: atomic<i32>, k: atomic<i32>, e: atomic<i32>, f: atomic<i32>, g: atomic<i32> } // f: 新気の粒の燃料割合の合計、g: 炎の粒の数 | 残留ガスの粒の数<<16
struct Cell { u: vec3f, sv: f32, e0: f32, e1: f32, T: f32, n: f32, Y: f32, b: f32, p0: f32, p1: f32 }
struct Meta { prev: u32, p0: u32, p1: u32, p2: u32, ea: array<atomic<u32>, 384>, ep: array<f32, 128>, hi: array<atomic<u32>, 144>, en: array<atomic<u32>, 384>, hx: array<vec2f, 144>, cy: array<atomic<u32>, 192>, im: array<atomic<i32>, 16>, tw: array<f32, 64>, qw: array<atomic<i32>, 64>, kn: array<atomic<u32>, 16>, kI: array<vec4f, 16>, mp: array<f32, 360>, es: array<f32, 16>, ec: array<vec4f, 64>, ck: array<f32, 32>, ch: array<f32, 16>, cd: array<f32, 16>, ca: array<f32, 16>, gi: array<f32, 16>, ge: array<f32, 16>, ci: array<i32, 32>, gl: array<f32, 16>, gm: array<f32, 16>, gq: array<f32, 16>, cm: array<f32, 16>, tb: array<f32, 32>, vp: array<f32, 64>, va: array<f32, 512>, al: array<f32, 16>, wr: array<vec4f, 16>, us: array<vec2f, 256>, uq: array<atomic<i32>, 1536>, kt: array<vec4f, 16>, kb: array<vec4f, 16>, fw: array<atomic<u32>, 64>, wh: array<atomic<u32>, 64>, wq: array<vec2f, 16>, uf: array<vec2f, 256>, od: array<vec2f, 144>, ow: array<atomic<i32>, 144>, lp: array<vec4f, 19>, ox: array<f32, 48>, vw: array<vec2f, 16> } // vw: 筒内の渦 [角運動量, 外周の速さ]、ck: クランクの状態 [角度, 回転 rad/s, この刻みで回った角度, 前の刻み s, ならしたガスのトルク, 止まりかけの時間, 止まった, 前のサイクルの最高圧, 傾き, 傾く速さ, ガスの仕事, 摩擦の仕事, 時間, 最高圧, 途中から数えた, サイクル数, 前のサイクルの (仕事, 摩擦, 時間, 最高圧), ならした圧力, 軸の出力の仕事, 前のサイクルのそれ]、ch: ピストンまでの高さ、cd: その 1 rad あたりの変化、ca: 気筒の角度、gi, ge: 弁の流路の広さ、gl, gm: 吸気弁、排気弁のリフト、gq: 自己着火の計算の係数 (弁が閉じている間だけ)、cm: カム [吸気の進角, 排気の遅角, 駆動の伸びによる遅れ rad, その速さ, 吸気閉じ, 排気開き, 吸気カムのずれ, 排気カムのずれ, カムを回すトルク]、tb: ターボ [回転, 流量, 過給した空気の質量, 内部エネルギー, 圧力, 温度, 逃がし弁, その積分, 羽根の角度, サージング, ブーストカット, 吸い込む圧力, 温度, タービンの開口, 取り出す割合, 流入の倍率, タービンの前, 後ろの圧力, 排気温度]、vp: 動弁とターボの部品の値 (drive.js の parts)、va: 弁1つにつき16個 [位置, 速さ, カム, 動き始めた, 節の変位 ×5, 節の速さ ×5, カムがした仕事]、al: 筒内の壁に当たった粒が熱を渡す確率 (Woschni の式から)、wr: 吸気弁が閉じたときの [圧力, 容積, 温度, 閉じているか]、kt: 筒内の [平均流の運動エネルギー K, 乱れの運動エネルギー k, 炎に巻き込まれた割合, 燃えた割合]、kb: [炎の半径 m, 混合気の粒が燃える確率 (重み1あたり), 乱れの速さ, 層流燃焼速度]、fw: 炎に触れている混合気の粒の重みの合計、wh, wq: 筒内の壁に当たった粒の数と、[当たるはずの数, 当たった数] をならしたもの (狭い燃焼室では1刻みに何度も当たる分を数え落とすので、比で直す)、us, uq: 管を4つに分けた所ごとの流れ (ならした 勢いと粒数、その刻みの合計)、uf: us と同じで、ならす時間を短くしたもの (口の出入り用。遅れると、管の空気が実際より重く振る舞う)、od, ow: 口の帳簿 [入った粒が余分に持ち出したエネルギーの残り, 跳ね返る粒1つが払う分] と、その刻みの出入り、lp: 大気との口 [スロットル 2, 吸気管 16, 排気の出口] ごとの brim の答え (1刻みに1回だけ計算する)、ci: 前の刻みの力積と、角度の固定小数点。 mp: ECU のマップ (吸い込む割合, 点火時期, 狙いの λ, 可変バルブの進角。各 10 × 9)、es: ECU の状態 [燃料カット中, 吸気圧センサー, 粒の側の校正, 進角の目標, アイドル弁の積分, アイドル弁, O2 補正, 加速増量]、ec: 気筒ごとに (噴く残り, 噴射量, -, 始動増量), (点火時期, ノックの遅角, 燃えやすさ, 火がついたか), (火種の半径, 燃え広がる割合, 噴射, ノックの数), (λ, 吸った空気, 弁の裏の燃料, -)。prev: 待機中の粒数、ea/ep/en: 各区画の両端の圧力と粒数 (筒内は 圧力, 粒数)。粒から実測、hi/hx: 開口に当たった数、cy: 筒内の燃料・残留ガス・炎の粒、im: ピストンが受けた力積、tw/qw: 管壁の温度と受けた熱、kn: 自己着火した粒の数、kI: 自己着火の進み, 圧縮前の圧力, 温度
@group(0) @binding(0) var<uniform> S: Step;
@group(0) @binding(1) var<storage, read_write> parts: array<Part>;
@group(0) @binding(2) var<storage, read> regs: array<Reg>;
@group(0) @binding(3) var<storage, read_write> acc: array<Acc>;
@group(0) @binding(6) var<storage, read_write> cells: array<Cell>;
@group(0) @binding(4) var<storage, read_write> cidx: array<u32>;
@group(0) @binding(5) var<storage, read_write> M: Meta;
@group(0) @binding(7) var<storage, read_write> lg: array<f32>; // 弁の動きの記録 (描画用)。1行 = 角度, 弁ごとに (位置, 節の変位 ×5)
var<private> rs: u32; var<private> gS: u32; // gS: 最後に当たった弁のすき間の番号 + 1 (0 は当たっていない)
fn pcg(v: u32) -> u32 { let s = v * 747796405u + 2891336453u; let w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u; return (w >> 22u) ^ w; }
fn rnd() -> f32 { rs = pcg(rs); return (f32(rs >> 8u) + 0.5) / 16777216.0; }
fn gauss2() -> vec2f { let r = sqrt(-2.0 * log(rnd())); let t = 2.0 * PI * rnd(); return r * vec2f(cos(t), sin(t)); }
fn disc(r: f32) -> vec2f { let q = r * sqrt(rnd()); let t = 2.0 * PI * rnd(); return q * vec2f(cos(t), sin(t)); }
/** ガソリン蒸気は分子が重く (気体定数 78 J/kgK)、同じ重さの空気の 1/3.7 しか場所を取らない。y: 燃料の質量の割合。戻り値は空気の気体定数との比 */
fn thin(y: f32) -> f32 { return 1.0 - 0.7287 * clamp(y, 0.0, 1.0); }
const VS = 52.4288;                 // 固定小数点: 速度は 1/52 m/s 刻み
const ES = 0.0078125;                                          // エネルギーは 128 J/kg 刻み
const KG = 0.02;                                               // 圧力測定の平滑化
const AFR = 14.7; const YS = 1048575.0; const HEAT = 44e6 * 0.97;     // 理論空燃比、粒の燃料割合の刻み、燃料 1 kg の熱
const FRESH = 0u; const OLD = 2u; const FLAME = 3u;             // 新気 (燃料割合 Y を持つ)、前のサイクルまでの燃焼ガス、このサイクルで燃えた粒
/** 混合気の燃えやすさ。薄すぎ・濃すぎでは 0 */
fn flam(Y: f32) -> f32 { let x = (AFR * Y / max(1.0 - Y, 1e-3) - 1.1) / 0.65; return max(0.0, 1.0 - x * x); }
/** 開口を通れる割合。熱運動だけで穴に当たる流量 (0.399 p/√RT) を、両側の圧力比で決まる等エントロピノズル流量に換算する */
fn gate(pm: f32, po: f32) -> f32 { if (pm <= po) { return 0.0; } let r = max(po / pm, 0.53); return sqrt(max(7.0 * (pow(r, 1.4286) - pow(r, 1.7143)), 0.0)) / 0.399; }
const BELL = 1.6; const VB = 1.2;                              // 吸気管入口のラッパ形、弁まわりから集める範囲 (半径の倍率。流量はノズルの式のまま)
const INJ = ${(INJ_POS / 1e3).toFixed(4)}; const SPARK = vec3f(/*PLUG*/0.0, 0.0, 0.0); // 噴射と点火の位置 (3D の部品と同じ)
const SIDE = 128u;                                             // タンク側壁 → 吸気管の開口の番号
/** 開口 (区画の端 s) を通す確率。開口に実際に当たった粒を数え、平均圧力から決まる衝突数との比で補正するので、流量はノズルの式どおりになる */
fn port(s: u32, pm: f32, po: f32, open: f32) -> f32 { atomicAdd(&M.hi[s], 1u); let h = M.hx[s]; gS = s + 1u; return gate(pm, po) * open * clamp((h.x + 2.0) / (h.y + 2.0), 0.3, 5.0); }
/** 弁のすき間に当たった粒の、押し出す仕事。流れは 1 kg あたりエンタルピー (2.5RT + 内部) を運ぶのに、穴に飛び込むだけの粒は 0.5RT 足りない。
 *  抜けた粒 (thru) のエネルギーをその場のガスのエンタルピーに合わせ、増えた分は口の帳簿に付けて、同じ弁で跳ね返る粒が払う。Rm: ガスの気体定数 */
fn shove(p: ptr<function, Part>, thru: bool, T: f32, Rm: f32) {
  let w = (*p).b.w; var d = -clamp(M.od[gS - 1u].y, -0.5 * w, 0.5 * w); if (thru) { d = max(eint(T) + 2.5 * Rm * T - 0.5 * dot((*p).b.xyz, (*p).b.xyz), 0.2 * eint(T)) - w; }
  (*p).b.w = w + d; atomicAdd(&M.ow[gS - 1u], i32(round(d / 16.0)));
}
/** 管の壁: 流速、太さ、粗さから、摩擦係数 (Fanning) × 流速 (性能計算と同じ式) */
fn drag(u: f32, D: f32, T: f32, p: f32, fs: f32) -> f32 { let k = p / (RG * T) * D / (1.8e-5 * pow(T / 298.0, 0.7)); let Re = max(u * k, 1.0); return u * select(max(0.0791 / sqrt(sqrt(Re)), fs), 16.0 / Re, Re < 2300.0); }
/** 管の途中の絞り (スロットル、タービンのノズル) の、粒が通る確率と、差し引きの流れの割合。
 *  ぎっしりぶつかり合う粒を確率 t で通す板では、前後の圧力差は (1 − t)/t × ρu√(2πRT) になる。これが流体の絞りの圧力差と同じになる t を選ぶ。
 *  絞りの後ろで勢いは戻らない (損失係数 1/o² − 1)。大きく絞ったときは圧力差から流量を、開いたときは流れの速さから損失を求める (開いた管では、前後の圧力差のほとんどが脈動の慣性によるため) */
fn leak(o0: f32, pa: f32, pb: f32, u: f32, T: f32) -> vec2f {
  let o = clamp(o0, 0.0, 0.999); let p1 = max(max(pa, pb), 1.0); let d = abs(pa - pb) / p1; let J = o / sqrt(1.0 - o * o) * gate(p1, min(pa, pb));
  let tp = (J + 1e-6 * o) / (J + d + 1e-6); let tu = 1.0 / (1.0 + (1.0 / max(o * o, 1e-6) - 1.0) * abs(u) / (5.013 * sqrt(RG * T))); let t = mix(tp, tu, smoothstep(0.3, 0.6, o)); return vec2f(t, clamp(d / max(1.0 - t, 1e-3), 0.0, 1.0));
}
/** 広い開口: 両方向に通し、差し引きの流量をノズルの式に合わせる。押し出す仕事は、開口へ向かう流れが自分で運ぶ (足すと、通るたびに約 10 K 熱くなる) */
fn swap(pm: f32, po: f32) -> f32 { if (pm > po) { return max(1.0, gate(pm, po)); } return min(po / max(pm, 1.0), 4.0) * max(0.0, 1.0 - gate(po, pm)); }
/** 大気と接する口のすぐ外の気体 [口へ向かう速さ, 温度, 口に当たる粒の数 (静止した 298 K, 1 気圧の大気を 1 とする)]。u: 口の内側の流れ (入る向きが正)、p0, T0: 大気、Ti: 口の内側の温度
 *  吸い込むときは、止まっていた大気が等エントロピで u まで速くなるので、圧力と温度はその分下がる。吐き出すときは圧力は大気圧で、口の外にあるのは出てきたガス。
 *  中の圧力との差は、出入りする粒の数の差としてひとりでに流れを変える */
fn brim(u: f32, p0: f32, T0: f32, Ti: f32) -> vec3f { let k = max(1.0 - max(u, 0.0) * max(u, 0.0) / (7.0 * RG * T0), 0.6); let T = select(Ti, T0 * k, u >= 0.0); let s = clamp(u / sqrt(2.0 * RG * T), -2.0, 2.0); let e = exp(-s * s); return vec3f(u, T, p0 * pow(k, 3.5) / S.amb * sqrt(298.0 / T) * (e + 1.7725 * s * (1.0 + sign(s) * sqrt(1.0 - exp(-1.2732 * s * s))))); }
/** 口の外から飛び込む粒の、口に垂直な速さ (速さ u で流れる気体から、口に当たる粒を選ぶ)。置く場所は、その刻みの途中で口を通ってから進んだ所 (口のすぐ内側に置くと、進む前に衝突の計算で外へ返されてしまう) */
fn dive(u: f32, T: f32) -> f32 { let c = sqrt(RG * T); let g = u / c; let top = select(0.0, 3.0 + g, g > 0.0); var v = c; for (var i = 0u; i < 16u; i++) { v = sqrt(-2.0 * log(rnd())); if (rnd() < exp(g * (v - top))) { break; } } return v * c; }
fn endT(r: u32, k: u32, u: f32) -> f32 { let i = ((S.ring + 2u) % 3u) * 128u + r * 2u + k; return clamp(f32(atomicLoad(&M.ea[i])) * 16.0 / max(f32(atomicLoad(&M.en[i])), 1.0) - u * u / (2.0 * RG), 250.0, 1500.0); }
/** 管 r の口。k: 0 始まり、1 終わり */
fn lip(r: u32, k: u32, p0: f32, T0: f32) -> vec3f { let u = rush(r, k * 3u) * select(1.0, -1.0, k == 1u); return brim(u, p0, T0, endT(r, k, u)); }
fn rush(r: u32, k: u32) -> f32 { let q = M.uf[r * 4u + k]; return q.x / max(q.y, 1.0); }
/** 太い区画の壁に開いた管の口 (s) に、垂直な速さ vn で当たった粒。u: 管の中の流れ (入る向きが正)、T: 太い区画の温度、open: 口の面積 ÷ 粒を集める面積。入るなら管の中での速さ、入らなければ -1 を返す
 *  口のすぐ外の気体は管の流れと同じ速さで動いている (brim と同じ。圧力と温度はその分下がる)。管から出る粒は素通しなので、流れは両側の圧力の差でひとりでに変わる。
 *  流れに乗って入る粒は、後ろから押される分だけエネルギーを多く持つ。その分は口ごとの帳簿に付け、同じ口で入れなかった粒が払うので、エネルギーの合計は変わらない */
fn sip(p: ptr<function, Part>, vn: f32, s: u32, u: f32, T: f32, open: f32) -> f32 {
  atomicAdd(&M.hi[s], 1u); let hx = M.hx[s]; let k = max(1.0 - max(u, 0.0) * max(u, 0.0) / (7.0 * RG * T), 0.6); let z = clamp(u / sqrt(2.0 * RG * T * k), -2.0, 2.0); let e = exp(-z * z); let F = e + 1.7725 * z * (1.0 + sign(z) * sqrt(1.0 - exp(-1.2732 * z * z)));
  if (rnd() < open * k * k * k * F * clamp((hx.x + 2.0) / (hx.y + 2.0), 0.3, 5.0)) { let v = dive(u, T * k); let w0 = (*p).b.w; let e0 = 0.5 * dot((*p).b.xyz, (*p).b.xyz); (*p).b = vec4f((*p).b.xyz * sqrt(k), max(w0 * eint(T * k) / eint(T), 1e3)); atomicAdd(&M.ow[s], i32(round((0.5 * (v * v - vn * vn * k) + e0 * (k - 1.0) + (*p).b.w - w0) / 16.0))); return v; }
  let q = clamp(M.od[s].y, -0.5 * (*p).b.w, 0.5 * (*p).b.w); (*p).b.w = max((*p).b.w - q, 1e3); atomicAdd(&M.ow[s], -i32(round(q / 16.0))); return -1.0;
}
/** 太い区画 (半径 R) の端にある管の口 (半径 a) が粒を集める範囲の倍率 */
fn bell(R: f32, a: f32) -> f32 { return clamp(R / a, 1.0, BELL); }
/** 集合部に入る n 本の管のうち、k 本目の中心 (a: 管の半径)。隣り合う管が触れ合うように輪に並べる (layout.js の cone と同じ) */
fn nest(k: u32, n: u32, a: f32) -> vec2f { if (n < 2u) { return vec2f(0.0); } let q = 1.02 * a / sin(PI / f32(n)); if (n == 4u) { return 0.7071 * q * vec2f(select(-1.0, 1.0, (k & 1u) == 1u), select(1.0, -1.0, k > 1u)); } if (n == 2u) { return vec2f(select(-q, q, k == 1u), 0.0); } let t = 2.0 * PI * (f32(k) + 0.5) / f32(n); return q * vec2f(cos(t), sin(t)); }
/** 管 r を4つに分けた所 k の、流れの速さ */
fn flow(r: u32, k: u32) -> f32 { let q = M.us[r * 4u + k]; return q.x / max(q.y, 1.0); }
fn wide(s: u32, pm: f32, po: f32, open: f32) -> f32 { atomicAdd(&M.hi[s], 1u); let h = M.hx[s]; return swap(pm, po) * open * clamp((h.x + 2.0) / (h.y + 2.0), 0.3, 5.0); }
fn VP(r: u32) -> f32 { return M.cd[r] * M.ck[1]; }                 // ピストンの速さ
fn pS(r: u32) -> f32 { return M.ep[r * 2u]; } fn pE(r: u32) -> f32 { return M.ep[r * 2u + 1u]; }

/** 筒内にいるか。サイドバルブでは、シリンダーの横に張り出したバルブ室も含む */
fn inside(q: vec3f, r0: f32, h: f32) -> bool { return q.z >= 0.0 && ((length(q.xy) <= r0 && q.z <= h) || (S.sv.x > 0.0 && q.x < 0.0 && q.x > -S.sv.x && abs(q.y) < S.sv.y && q.z < S.sv.z && length(q.xy) > r0)); }
/** 筒内の位置 → セルの座標 0..1 */
fn cylG(q: vec3f, r0: f32, h: f32) -> vec3f { if (S.sv.x > 0.0) { return vec3f((q.x + S.sv.x) / (r0 + S.sv.x), q.y / max(r0, S.sv.y) * 0.5 + 0.5, q.z / max(h, S.sv.z)); } return vec3f(q.xy / r0 * 0.5 + 0.5, q.z / max(h, 1e-4)); }
/** 弁のすき間から筒内へ */
/** 5バルブ (S.z2 が負) の吸気弁3本の位置。4バルブの位置に対する倍率: 両脇の x と z、真ん中の x */
const V5 = vec3f(0.767, 1.39, 1.465);
fn enterCyl(p: ptr<function, Part>, c: u32, x0: f32, rv: f32, lift: f32) {
  let t = 2.0 * PI * rnd(); let d = vec2f(cos(t), sin(t)); let sp = length((*p).b.xyz); let g = gauss2() * 0.25;
  let w = normalize(vec3f(d * (0.75 + g.x), 0.65 + g.y));
  if (S.sv.x > 0.0) { (*p).a = vec4f(vec2f(-S.sw.x, select(S.sw.y, S.sw.z, x0 > 0.0)) + d * (rv + 0.0005), S.sv.z - min(lift * rnd() + 1e-4, S.sv.z), bitcast<f32>(c)); (*p).b = vec4f(w.xy * sp, -w.z * sp, (*p).b.w); return; }
  var o = vec2f(x0, select(-S.z2, S.z2, rnd() < 0.5)); if (S.z2 < 0.0 && x0 < 0.0) { o = select(vec2f(-S.xv * V5.x, o.y * V5.y), vec2f(-S.xv * V5.z, 0.0), rnd() < 0.3333); }
  (*p).a = vec4f(o + d * (rv + 0.0005), min(lift * rnd() + 1e-4, M.ch[c]), bitcast<f32>(c));
  (*p).b = vec4f(w * sp, (*p).b.w);
}
fn thrOpen(r: u32) -> f32 { if (r >= S.iX) { return M.tb[13]; } if (r >= S.iR) { let k = r - S.iR; return S.tc[k >> 2u][k & 3u]; } let b = r - S.iB; return S.tc[b >> 2u][b & 3u]; }
fn setReg(p: ptr<function, Part>, r: u32) { (*p).a.w = bitcast<f32>(r); }
fn cube(x: f32) -> f32 { let y = max(x, 0.02); return y * y * y; }
/** 集計からセル平均を求め、集計を0に戻す。並進と内部エネルギーを等分配へ近づけ、合計は保存する */
fn cellOf(c: u32) -> Cell {
  let n = f32(atomicExchange(&acc[c].n, 0)); let qx = atomicExchange(&acc[c].x, 0); let qy = atomicExchange(&acc[c].y, 0); let qz = atomicExchange(&acc[c].z, 0); let qk = atomicExchange(&acc[c].k, 0); let qe = atomicExchange(&acc[c].e, 0); let qf = f32(atomicExchange(&acc[c].f, 0)) / 16384.0; let qg = u32(atomicExchange(&acc[c].g, 0)); let fl = f32(qg & 0xffffu); let old = f32(qg >> 16u); var o: Cell; o.Y = qf / max(n - fl - old, 1.0); o.b = fl / max(n, 1.0); o.p0 = old; o.p1 = qf; o.n = n; o.sv = 1.0; if (n < 0.5) { return o; }
  let m = vec3f(f32(qx), f32(qy), f32(qz)) / VS; o.u = m / n; o.e0 = f32(qe) / ES / n; o.e1 = o.e0; o.T = tempInt(o.e0);
  if (n > 1.5) {
    let ke = max(f32(qk) / ES / n - 0.5 * dot(o.u, o.u), 1.0); let tot = ke + o.e0; let rg = RG * thin(qf / n); let a = 690.0 - 1.5 * RG + 1.5 * rg * (n - 1.0) / n; let T = 2.0 * tot / (a + sqrt(a * a + 0.56 * tot)); let k0 = 1.5 * (n - 1.0); let ki = n * (258.75 + 0.14 * T) / rg; rs = pcg(c ^ pcg(S.seed + 131u)); let z = gauss2(); let x0 = k0 * cube(1.0 - 1.0 / (9.0 * k0) + z.x / (3.0 * sqrt(k0))); let x1 = ki * cube(1.0 - 1.0 / (9.0 * ki) + z.y / (3.0 * sqrt(ki))); let kn = tot * x0 / (x0 + x1); // 少ない粒の運動エネルギーは、内部エネルギーとやりとりして、熱平衡でも平均のまわりでばらつく (合計が決まっているときのベータ分布。2つのガンマ分布の比で引く。割合を頭打ちにすると運動エネルギーの平均が下がり、粒が少ないほど圧力と流量が足りなくなる)。毎回ちょうど平均に揃えると、速い粒が足りなくなり、口や弁を抜ける粒が持ち出す熱が減る
    o.sv = clamp(sqrt(kn / ke), 0.3, 3.0); o.e1 = tot - ke * o.sv * o.sv; o.T = T;
  }
  return o;
}
fn collide(c: u32, b: vec4f) -> vec4f {
  let C = cells[c]; if (C.n < 1.5) { return b; }
  rs = pcg(c ^ pcg(S.seed + 77u)); let z = 2.0 * rnd() - 1.0; let t = 2.0 * PI * rnd(); let s = sqrt(1.0 - z * z); let ax = vec3f(s * cos(t), s * sin(t), z);
  let w = b.xyz - C.u; let ca = -0.25; let sa = 0.96824584; /* 見かけの粘さが最も小さくなる角度 */ /* cos²+sin² が1からずれると、刻むたびに熱が失われる */ let v = w * ca + cross(ax, w) * sa + ax * dot(ax, w) * (1.0 - ca);
  return vec4f(C.u + v * C.sv, max((C.e0 + 0.7 * (b.w - C.e0)) * C.e1 / max(C.e0, 1.0), 1e3));
}
/** 粒の燃料のうち、気体になった分 (燃料だけの粒は液) */
fn evq(T: f32) -> f32 { return clamp(0.31 + 0.0145 * (1.0 / (1.0 / max(T, 150.0) + S.sky.w) - 243.0), 0.04, 1.0); } // 気体になれるガソリンの割合 (性能計算の vapFrac と同じ式)
fn vap(Y: f32) -> f32 { return Y * (1.0 - smoothstep(0.1, 0.5, Y)); }
/** 渦が運んでくる炎: 渦の大きさ (約 8 mm、すき間が狭ければその幅) だけ離れたセルの、炎の粒の割合 */
fn eddy(x: vec3f, r: u32) -> f32 {
  let R = regs[r]; let h = max(M.ch[r], 1e-4); let l = min(0.008, h); let g = gauss2(); let q = x + l * vec3f(g, gauss2().x); if (!inside(q, R.r0, h)) { return 0.0; }
  let nl = f32(R.nl); let k = vec3u(clamp(cylG(q, R.r0, h) * vec3f(nl, nl, f32(R.ns)), vec3f(0.0), vec3f(nl, nl, f32(R.ns)) - 0.01)); return cells[R.c0 + (k.z * R.nl + k.y) * R.nl + k.x].b;
}
// ───── ECU ─────
// センサー (クランク角、吸気圧、排気の λ、ノック) だけを見てマップを引き、噴射と点火を指令する。そのあと何が起きるかは、粒の物理が決める
const MR = array<f32, 10>(${ECU_AXES[0].map(v => v.toFixed(1))}); const ML = array<f32, 9>(${ECU_AXES[1].map(v => v.toFixed(2))});
fn mapQ(k: u32, r: f32, l: f32) -> f32 {
  var mr = MR; var ml = ML; var i = 0u; while (i < 8u && mr[i + 1u] < r) { i++; } var j = 0u; while (j < 7u && ml[j + 1u] < l) { j++; }
  let f = clamp((r - mr[i]) / (mr[i + 1u] - mr[i]), 0.0, 1.0); let g = clamp((l - ml[j]) / (ml[j + 1u] - ml[j]), 0.0, 1.0); let o = k * 90u + j * 10u + i;
  return mix(mix(M.mp[o], M.mp[o + 1u], f), mix(M.mp[o + 10u], M.mp[o + 11u], f), g);
}
fn o2loop(r: f32, l: f32) -> f32 { return clamp((0.85 - l) / 0.1, 0.0, 1.0) * clamp((4200.0 - r) / 400.0, 0.0, 1.0); }
/** 層流燃焼速度 m/s (性能計算と同じ式) */
fn flameSpeed(phi: f32, T: f32, p: f32, xr: f32) -> f32 { let s0 = 0.305 - 0.549 * (phi - 1.21) * (phi - 1.21); if (s0 <= 0.0) { return 0.0; } return max(0.0, s0 * pow(T / 298.15, 2.18 - 0.8 * (phi - 1.0)) * pow(p, -0.16 + 0.22 * (phi - 1.0)) * (1.0 - 2.06 * pow(xr, 0.77))); }
/** 半径 a、高さ h の円板の中の、点火プラグを中心とする半球状の炎の (体積, 面積) */
fn ball(r: f32, a: f32, h: f32) -> vec2f { let z0 = select(0.0, sqrt(max(r * r - a * a, 0.0)), r > a); let z1 = min(h, r); if (z0 >= z1) { return vec2f(PI * a * a * h, 0.0); } return vec2f(PI * (a * a * z0 + r * r * (z1 - z0) - (z1 * z1 * z1 - z0 * z0 * z0) / 3.0), 2.0 * PI * r * (z1 - z0)); }
/** 筒内の乱れと炎 (physics.js の K-k 乱流、乱流エントレインメント火炎と同じ式)。吸気の噴流が平均流 K を、K が乱れ k を作り、炎は乱れに乗って混合気を巻き込み、小さな渦の大きさまで分かれてから燃え尽きる。
 *  圧力、温度、残留ガス、燃えた割合は粒から読む。答えは、この刻みに燃える粒の割合。burning: 火がついている */
fn flame(c: u32, burning: bool, n: f32, xr: f32, fl: f32, lam: f32) {
  let pu = S.k5.y * RG; let dt = S.dt; let P = max(M.ep[c * 2u], 1.0) * pu; let Ap = S.k1.w; let V = Ap * M.ch[c] + S.sv.w; let m = max(n, 5.0) * S.k5.y; let T = clamp(P * V / (m * RG), 200.0, 3500.0); let B2 = regs[c].r0; let h = V / Ap; let Lt = min(h, B2); var q = M.kt[c]; var o = M.kb[c];
  let Ri = regs[S.iR + c]; let ri = radius(Ri, 0.875 * Ri.L); let uq = max(M.uf[(S.iR + c) * 4u + 3u], vec2f(0.0, 1.0)); let ro = uq.y * S.k5.y / (0.25 * Ri.L * PI * ri * ri); let ui = uq.x / uq.y; let pi = pE(S.iR + c) * pu; let p0 = pi + 0.5 * ro * ui * ui; let v2 = 7.0 * p0 / ro * (1.0 - pow(clamp(P / p0, 0.528, 1.5), 0.2857)); let mi = select(0.0, max(uq.x, 0.0) * S.k5.y / (0.25 * Ri.L), M.gi[c] > 0.0); /* 弁のすき間を抜ける噴流: 量は吸気管の粒の質量流量、速さは弁の前 (動圧を含む) と筒内の圧力差で決まる等エントロピの速さ。粒の数による圧力のゆらぎが平均に残らないよう、負の差もそのまま足す */ let me = M.ge[c] * nozzle(P, T, 1.35, RG, pS(S.iX + c) * pu); let up = sqrt(2.0 * q.y / 3.0); let loss = (mi + me) / m;
  let prod = 0.18 * q.x * up / Lt + 0.02 * q.x * sqrt(2.0 * q.x) / Lt; q.x = max(0.0, q.x + dt * (mi / m * 0.5 * v2 * 0.09 - loss * q.x - prod)); q.y = max(1e-4, q.y + dt * (prod - loss * q.y - up * up * up / Lt)); if (M.gi[c] <= 0.0 && M.ge[c] <= 0.0) { q.y *= pow(clamp(1.0 - Ap * VP(c) * dt / V, 0.5, 2.0), 0.6667); } /* 縮められると渦も縮んで速くなる */
  if (S.e1.x > 0.0 || M.vw[c].x > 0.0) { // ポートが作る渦 (性能計算と同じ式)。弱まった分は乱れになる
    let tum = S.e1.y > 0.0; let B = 2.0 * B2; let I = m * select(B * B / 8.0, (B * B + h * h) / 16.0, tum); var J = max(0.0, M.vw[c].x + dt * (mi * sqrt(max(v2, 0.0)) * B2 * select(0.07, 0.62, tum) * S.e1.x - me / m * M.vw[c].x)); let w = J / I;
    let vis = 1.458e-6 * T * sqrt(T) / (T + 110.4) * V / m; let x = exp(-dt * select(0.1 * pow(max(w * B2 * B2 / vis, 1e3), -0.2) * w * (1.0 + 0.2 * B / h), 0.094 * up * Lt * PI * PI * (1.0 / (B * B) + 1.0 / (h * h)), tum)); q.y += 0.5 * w * w * I / m * (1.0 - x * x); M.vw[c] = vec2f(J * x, w * x * B2); }
  o.y = 0.0; o.z = up;
  let W = f32(atomicExchange(&M.fw[((S.ring + 2u) % 3u) * 16u + c], 0u)) / 64.0;
  if (!burning) { q.z = 0.0; q.w = 0.0; o.x = 0.0; M.kt[c] = q; M.kb[c] = o; return; }
  let nf = max(n - xr * n, 1.0); let Tu = clamp(select(T, M.kI[c].z, M.gq[c] > 0.0), 250.0, 1500.0); let SL = flameSpeed(1.0 / clamp(lam, 0.3, 3.0), Tu, P / 101325.0, xr); o.w = SL; q.w = clamp(fl / nf, 0.0, 1.0); if (q.z <= 0.0) { q.z = 2.0 / 3.0 * PI * 3.375e-9 / V; M.kI[c].z = clamp(T, 300.0, 1200.0); } q.z = max(q.z, q.w);
  if (SL >= 0.03) {
    let side = S.sv.x > 0.0; let A = Ap + select(0.0, S.sv.w / max(S.sv.z, 1e-3), side); let a = select(B2, sqrt(2.0 * A / PI), side); let sk = select(1.0, 0.5, side); let hc = V / A; let tb = 1.0 + 0.064 * HEAT * min(1.0 / max(lam, 0.3), 1.0) * (1.0 - xr) / 1350.0 / Tu; /* 燃えたガスと未燃ガスの温度の比 (定圧で燃料の熱を受けたとき) */ let vb = clamp((q.w * tb + q.z - q.w) / (q.w * tb + 1.0 - q.w), 0.0, 1.0) * V / sk;
    var lo = 0.0; var hi = sqrt(a * a + hc * hc); for (var i = 0u; i < 16u; i++) { let x = 0.5 * (lo + hi); if (ball(x, a, hc).x < vb) { lo = x; } else { hi = x; } } let rf = 0.5 * (lo + hi); o.x = rf;
    let ru = P / (RG * Tu); let F = ru * sk * ball(rf, a, hc).y / m; let uE = up * (1.0 - exp(-rf / (0.35 * Lt))); let nu = 1.458e-6 * Tu * sqrt(Tu) / (Tu + 110.4) / ru; let tau = sqrt(15.0 * nu * Lt / max(up, 0.1)) / SL;
    q.z = min(1.0, q.z + F * (SL + uE) * dt); if (q.z > 0.98) { q.z += (1.0 - q.z) * min(dt / tau, 1.0); }
    let dx = min(F * SL * dt + max(q.z - q.w, 0.0) * min(dt / tau, 1.0), 1.0 - q.w); o.y = min(dx * nf / max(W, 1.0), 0.5);
  }
  M.kt[c] = q; M.kb[c] = o;
}
fn ecu(c: u32, prev: u32) {
  let d = M.ck[2]; let rpm = abs(M.ck[1]) * 30.0 / PI; let a = M.ca[c]; let b = a - d; let fwd = d > 0.0; let key = S.e0.w > 0.0; let film = S.e5.x > 0.0; let idle = S.e5.y > 0.0; let carb = S.e6.x > 1.5; let di = S.e6.x > 0.5 && !carb; let mech = S.e6.z > 0.0;
  if (c == 0u) {
    var pm = 0.0; if (S.e6.y > 0.0) { for (var i = 0u; i < S.ncyl; i++) { pm += pE(S.iR + i) / f32(S.ncyl); } } else { for (var i = S.iP; i < S.iR; i++) { pm += 0.5 * (pS(i) + pE(i)) / f32(S.iR - S.iP); } }
    M.es[7] = select(1.0, clamp(pm / max(M.es[1], 1.0), 1.0, 1.6), pm > 1.1 * M.es[1]); /* 加速増量: 吸気圧が急に上がったら、ならした値の遅れを見込んで多めに噴く */ M.es[1] += (pm - M.es[1]) * min(1.0, abs(d) / 180.0); let was = M.es[0] > 0.0;
    let over = rpm > select(S.e2.z, S.e2.z - abs(S.e2.w), was); let cut = (over && S.e2.w > 0.0) || M.tb[10] > 0.0 || (idle && S.e5.z > 0.0 && !carb && rpm > M.vp[63] + select(1300.0, 600.0, was)) || !key; M.es[0] = select(select(0.0, 2.0, over), 1.0, cut); /* 1: 噴射を切る、2: 点火を切る (競技用 ECU のレブリミット) */
    // ホットワイヤー式エアフロ: スロットル (気筒別なら吸気管) を通る粒の質量流量。エアクリーナーの箱でならされた流れを、熱線が向きの区別なく測る
    { var mf = 0.0; let itb = S.e6.y > 0.0; let k0 = select(S.iB, S.iR, itb); let k1 = select(S.iP, S.iR + S.ncyl, itb); for (var i = k0; i < k1; i++) { mf += M.uf[i * 4u].x * S.k5.y / (0.25 * regs[i].L); } M.es[9] += (mf - M.es[9]) * min(1.0, S.dt / 0.008); M.es[8] += (min(abs(M.es[9]), M.es[10]) - M.es[8]) * min(1.0, abs(d) / 720.0); } /* 1サイクルでならす: 噴射はいつも同じ角度で決まるので、脈動が残ると偏る */
    M.es[3] = mapQ(3u, rpm, M.es[1] / S.amb); let e = M.vp[63] - rpm;
    let race = S.e2.w < 0.0 || carb; /* 競技用 ECU とキャブ。市販車の ECU は、性能計算の IDLE と同じ係数 */
    if (idle) { if (!race && M.es[4] > 0.2 && S.e5.w <= 0.0) { M.es[4] += (0.2 - M.es[4]) * min(1.0, S.dt / 0.4); } M.es[4] = clamp(M.es[4] + e * select(select(select(6e-5, 2e-4, e > 0.0), 0.0, cut), select(0.0, 3e-4, rpm < M.vp[63] + 700.0), race) * S.dt, 0.0, 1.0); M.es[5] = clamp(M.es[4] + e * select(3e-4, 5e-4, race), max(max(0.04, select(0.5 * M.es[4] * rpm / M.vp[63], 0.0, race)), select(0.0, 0.3 * clamp((-e - 100.0) / 700.0, 0.0, 1.0), S.e2.w > 0.0 && !carb && cut && !over)), 1.0); } else { M.es[5] = clamp(M.es[4] + e * 8e-4, 0.0, 1.0); }
  }
  let ld = M.es[1] / S.amb; let cut = M.es[0] == 1.0; var v0 = M.ec[c * 4u]; var v1 = M.ec[c * 4u + 1u]; var v2 = M.ec[c * 4u + 2u]; var v3 = M.ec[c * 4u + 3u];
  let n = max(M.ep[c * 2u + 1u], 1.0); let y = prev * 64u + c * 4u; let fu = f32(atomicLoad(&M.cy[y])) / 4096.0; let old = f32(atomicLoad(&M.cy[y + 1u])); let fl = f32(atomicLoad(&M.cy[y + 2u])); let air = max(0.0, n - old - fl - fu); let xr = min(old / n, 0.6);
  rs = pcg((c + 1009u) ^ pcg(S.seed)); let at = array<f32, 7>(M.cm[4], S.e1.z, 345.0, 540.0, 640.0, 660.0, 700.0); var x: array<bool, 7>; for (var i = 0u; i < 7u; i++) { var q = at; x[i] = fwd && b < q[i] && a >= q[i]; }
  var est = M.es[7] * mapQ(0u, rpm, ld) * M.es[1] * S.e3.x * M.es[2]; if (M.es[10] > 0.0 && !film && !carb) { est = mapQ(0u, rpm, ld) * M.es[8] * 120.0 / (max(rpm, 300.0) * f32(S.ncyl)) / S.k5.y; } /* エアフロ */ let lt = mapQ(2u, rpm, ld);                        // 吸気圧とマップから見積もった空気の量
  if (x[0]) {
    v3.x = min(air / (AFR * max(fu, 1e-3)), 9.0); v3.y = air; let lam = v3.x;
    if (S.e4.x > 0.0 && !film && air > 5.0) { M.es[2] += 0.15 * (clamp(air / max(S.e4.x * M.es[1] * S.e3.x, 1.0), 0.4, 1.6) - M.es[2]); }
    // O2 センサー (性能計算の sensors, o2Step と同じ考え方): この気筒の排気は、押し出されて管を通り、数回の排気のあとにセンサーへ届く。ox: 0〜31 届く順の λ、32 数、33 センサーの読み、34 またいでからの回数、35 前の向き、36 またいだ数
    if (S.cav.z > 0.0 && !film) {
      let k = u32(M.ox[32]); M.ox[k % 32u] = select(0.0, lam, lam > 0.3 && lam < 9.0 && !cut); M.ox[32] = f32((k + 1u) % 32000u); let nc = f32(S.ncyl); let late = clamp(nc * (0.4 + S.cav.y / max(air * S.k5.y * 1.07, 1e-6)), 1.0, 31.0); let j = u32(late + 0.5); let l0 = M.ox[(k + 32u - j) % 32u];
      if (l0 > 0.3 && k >= j) { if (M.ox[33] <= 0.0) { M.ox[33] = 1.0; } M.ox[33] += (l0 - M.ox[33]) * (1.0 - exp(-120.0 / (max(rpm, 100.0) * nc) / 0.05)); let ls = M.ox[33];
        if (!cut && ls < 2.5 && o2loop(rpm, ld) > 0.5) {
          // 粒は画面で数サイクルしか進まないので、ジルコニア式でも λ = 1 を2回またぐまでは、ずれの大きさに合わせて速く直す
          if (S.cav.z > 1.5 || (lt > 0.94 && M.ox[36] < 2.5)) { let t = select(1.0, lt, S.cav.z > 1.5); M.es[6] = clamp(M.es[6] * (1.0 + 0.15 * clamp(ls / t - 1.0, -0.3, 0.3) / nc), 0.8, 1.2); }
          if (S.cav.z < 1.5 && lt > 0.94) { let s = select(-1.0, 1.0, ls > 1.0); if (s != M.ox[35]) { M.ox[36] += 1.0; M.ox[35] = s; M.ox[34] = 0.0; } else { M.ox[34] += 1.0; } if (M.ox[36] >= 2.5) { M.es[6] = clamp(M.es[6] * (1.0 + s * select(select(0.012, 0.002 / f32(S.ncyl), M.ox[34] > 0.0), 0.016 / f32(S.ncyl), M.ox[34] > 30.0 * f32(S.ncyl))), 0.8, 1.2); } } } } }
    if (film) { if (v3.z > 0.0) { v0.w = clamp(v0.w * (1.0 + 0.6 * clamp(lam / 0.9 - 1.0, -0.4, 0.5)), 1.0, 2.5); } v0.y = v0.w * est / (AFR * 0.9); }
  }
  if (di && x[5]) { v3.x = min(air / (AFR * max(fu, 1e-3)), 9.0); }
  // 噴射: 開弁時間を決めたら、あとはインジェクターが実際の流量で噴く
  if (x[1] && !film) { v0.y = est / (lt * AFR) * S.e2.x * (1.0 + (M.es[6] - 1.0) * o2loop(rpm, ld)); v0.x = select(v0.y, 0.0, cut || S.e0.z <= 0.0); }
  if (carb) { v2.z = 0.0; let itb = S.e6.y > 0.0; let k = select(S.iB, S.iR, itb) + c; // キャブ: ベンチュリーを通る粒の瞬間の流量が負圧を作り、メインジェットから燃料を吸い出す (性能計算の carbFuel と同じ式。脈動で濃くなるのもここで決まる)。スローの分は S.inj
    if (itb || k < S.iP) { let q = M.uf[k * 4u].x * S.k5.y / (0.25 * regs[k].L); v3.w += (select(-0.3 * q, q, q > 0.0) - v3.w) * min(1.0, S.dt / 0.003); if (!film && S.e0.z > 0.0) { v2.z = S.e6.w * sqrt(max(S.e4.z * v3.w * v3.w - 60.0, 0.0)) * S.dt / S.k5.y; } }
  } else if (film) { if (x[2] && key && S.e0.z > 0.0) { v0.x = max(v0.x, v0.y); v3.z = v0.x; } v2.z = select(0.0, min(v0.x, v3.z * d / 90.0), a > 380.0 && a < 490.0 && fwd); v0.x -= v2.z; } else { v2.z = min(v0.x, S.e1.w); v0.x -= v2.z; }
  // 点火
  if (x[4]) {
    v1.y = max(0.0, v1.y - 0.15); var sp = select(mapQ(1u, rpm, ld) + S.e2.y, S.e3.w, S.e3.w > -900.0) + S.e4.y * (rnd() + rnd() + rnd() - 1.5) * 2.0;
    if (!mech && S.e3.w <= -900.0) { sp -= v1.y; if (idle) { sp -= clamp((rpm - M.vp[63]) / 15.0, -8.0, 12.0); } } v1.x = sp - S.tdc[c >> 2u][c & 3u];
  }
  if (x[6]) { let E = S.e3.y; let lam = v3.x; let D = abs(lam - 0.9) / select(0.4, 0.45, lam > 0.9) + max(0.0, min(xr, 0.5) - 0.08) / 0.2; let need = 3e-3 * exp(2.2 * D) * select(1.0, 1.0 + 1.5 * D, S.e4.w > 0.0); // 火がつくか (性能計算と同じ式)
    v1.w = select(0.0, 1.0, sqrt(2.0 * E / 60e-12) >= (4.0 + 0.95 * max(M.ep[c * 2u] / S.amb, 1.0) * 1.3) * 1e3 && E * (0.7 + 0.6 * rnd()) > need); }
  if (x[3]) { let k = f32(atomicLoad(&M.kn[c])); if ((k - v2.w) / n > 0.02) { v1.y = min(20.0, v1.y + 1.5); } v2.w = k; }                    // ノックセンサー
  // ここからは物理: 火がついたら、炎の広がりは flame() が決める
  let da = (a - 720.0 + v1.x + 1440.0) % 720.0; let on = S.e0.z > 0.0 && fwd && key && !(carb && cut) && M.es[0] < 1.5 && v1.w > 0.0 && da < M.cm[5] + v1.x;
  v2.x = select(0.0, 0.006, on && da < 6.0); v2.y = select(0.0, 1.0, on); flame(c, on, n, xr, fl, v3.x);
  M.ec[c * 4u] = v0; M.ec[c * 4u + 1u] = v1; M.ec[c * 4u + 2u] = v2; M.ec[c * 4u + 3u] = v3;
}
// ───── クランク ─────
/** 上死点からのピストンの下がり m。g: その気筒の角度 ° */
fn pisY(c: u32, g: f32) -> f32 {
  let R = S.k1.x; let L = S.k1.y; let b = S.be[c >> 2u][c & 3u]; let a = g * PI / 180.0 + b; if (S.k5.w < 0.0) { let s = R * sin(a); return R * (1.0 - cos(a)) + L - sqrt(L * L - s * s); }
  let k = select(S.k5.w, 0.0, b == 0.0); let d = asin(-R * sin(a) / L); let x = R * sin(a) + k * sin(b + d); let y = R * cos(a) + k * cos(b + d); let q = x * cos(b) - y * sin(b); return S.tp[c >> 2u][c & 3u] - x * sin(b) - y * cos(b) - sqrt((L - k) * (L - k) - q * q);
}
/** カムの駆動と可変バルブタイミング。W: 前の刻みでカムがバルブにした仕事 J、dt: その長さ、w: クランクの回転 (physics.js の moveCam, moveVvt と同じ式) */
fn camshaft(W: f32, dp: f32, dt: f32, w: f32) {
  let q = min(1.0, dt / 0.15); M.cm[0] += (M.es[3] * M.vp[31] - M.cm[0]) * q; M.cm[1] += (M.es[3] * M.vp[32] - M.cm[1]) * q; let wc = 0.5 * w;
  if (wc < 4.0) { M.cm[2] = 0.0; M.cm[3] = 0.0; } else { let T = clamp(W / (wc * max(dp, 1e-7)), -300.0, 300.0); let wn = sqrt(M.vp[33] / M.vp[36]); let n = max(1.0, ceil(dt * wn / 0.2)); let h = dt / n; var x = M.cm[2]; var v = M.cm[3];
    for (var i = 0.0; i < n; i += 1.0) { let g = abs(x) - 0.5 * M.vp[35]; v += ((T - select(0.0, M.vp[33] * g * sign(x), g > 0.0)) / M.vp[36] - 2.0 * M.vp[34] * wn * v) * h; x += v * h; } M.cm[2] = clamp(x, -0.06981317, 0.06981317); M.cm[3] = v; }
  M.cm[4] = M.vp[24] - M.vp[29] - M.cm[0]; M.cm[5] = M.vp[26] - M.vp[30] + M.cm[1]; M.cm[6] = M.vp[29] + M.cm[0] - M.cm[2] * 360.0 / PI; M.cm[7] = M.vp[30] - M.cm[1] - M.cm[2] * 360.0 / PI;
}
/** 圧力 p、温度 T の空気が、圧力 q の側へ穴 1 m² を通って流れる量 kg/s (等エントロピのノズル) */
fn nozzle(p: f32, T: f32, g: f32, R: f32, q: f32) -> f32 { if (q >= p) { return 0.0; } let r = max(q / p, pow(2.0 / (g + 1.0), g / (g - 1.0))); let a = pow(r, 1.0 / g); return p / sqrt(R * T) * a * sqrt(2.0 * g / (g - 1.0) * max(0.0, 1.0 - r / a)); }
/** 筒内のガスから壁への熱 (Woschni の式。physics.js と同じ)。壁に当たる粒が熱を渡す確率に直す。g: 気筒の角度、w: 回転 */
fn woschni(c: u32, g: f32, w: f32, pu: f32) {
  let V = M.ch[c] * S.k1.w + S.sv.w; let p = max(M.ep[c * 2u] * pu, 2e4); let T = clamp(p * V / (max(M.ep[c * 2u + 1u], 5.0) * S.k5.y * RG), 250.0, 3300.0); let shut = g > M.cm[4] || g < M.cm[5]; let Sp = 2.0 * S.k1.x * w / PI; var v = 6.18 * Sp;
  if (shut) { v = 2.28 * Sp; if (M.wr[c].w == 0.0) { M.wr[c] = vec4f(p, V, T, 1.0); } if (g > 690.0 || g < M.cm[5]) { v += 3.24e-3 * 2.0 * S.k1.x * S.k1.w * M.wr[c].z / (M.wr[c].x * M.wr[c].y) * max(p - M.wr[c].x * pow(M.wr[c].y / V, 1.33), 0.0); } } else { M.wr[c].w = 0.0; } v += select(0.417, 0.308, shut) * M.vw[c].y; // 燃えて上がった圧力の分だけ、ガスの動きが速い
  let h = 3.26 * pow(2.0 * regs[c].r0, -0.2) * pow(p / 1e3, 0.8) * pow(T, -0.55) * pow(max(v, 0.5), 0.8); let a = h / (p / (RG * T) * 0.3989 * sqrt(RG * T) * (2.0 * RG + 258.75 + 0.28 * T)); M.al[c] += (clamp(a, 0.0, 0.05) - M.al[c]) * 0.1;
  let n = M.ep[c * 2u + 1u]; let A = 2.0 * S.k1.w + 2.0 * PI * regs[c].r0 * M.ch[c] + select(0.0, 2.0 * S.sv.w / max(S.sv.z, 1e-3), S.sv.x > 0.0); M.wq[c] = mix(M.wq[c], vec2f(n * S.dt * 0.3989 * sqrt(RG * T) * A / V, f32(atomicExchange(&M.wh[((S.ring + 2u) % 3u) * 16u + c], 0u))), 0.05);
}
/** ターボ。軸は、タービンが粒のガスから取り出した仕事と、コンプレッサーが使う仕事の差で回る (physics.js の Turbo と同じ式)。p3, p4: タービンの前後の圧力、Tg: 排気の温度 (0 は粒なし)、pl: 吸気圧、md: エンジンが吸う量 kg/s、p0, t0: 吸い込む空気 */
fn turbo(dt: f32, p3: f32, p4: f32, Tg: f32, pl: f32, md: f32, p0: f32, t0: f32) {
  let D = M.vp[48]; let k0 = min(1.0, dt / 6e-3); M.tb[16] += (p3 - M.tb[16]) * k0; M.tb[17] += (p4 - M.tb[17]) * k0; if (Tg > 200.0) { M.tb[18] += (Tg - M.tb[18]) * k0; }
  let R = M.vp[53]; let A0 = M.vp[54]; let B0 = M.vp[55]; let V = M.vp[51]; let w = M.tb[0]; let T3 = max(400.0, M.tb[18]); let aT = M.vp[49]; let aW = M.tb[6] * aT; let kt = aT / (aT + aW); var wk = 0.0;
  if (M.tb[16] > M.tb[17]) { let e = 1200.0 * T3 * (1.0 - pow(M.tb[17] / M.tb[16], 0.3 / 1.3)); let x = w * D * 0.46 / sqrt(2.0 * max(e, 1.0)); let y = (x - 0.68) / 0.68; wk = e * max(0.08, 0.72 * (1.0 - y * y)); }
  let hb = (A0 + R) * M.tb[5] + 0.5 * B0 * M.tb[5] * M.tb[5]; var m = M.tb[2] - md * dt; var U = M.tb[3] - md * dt * hb; let pb = M.tb[4]; let Tb = M.tb[5]; let cv = A0 + B0 * Tb; let cp = cv + R;
  let U2 = 0.25 * w * w * D * D; let Ac = 0.25 * PI * D * D; let r0 = p0 / (R * t0); let f = M.tb[1] / max(r0 * sqrt(U2) * Ac, 1e-6); let fl = (0.08 - f) / 0.08; var is = 0.43 + 20.0 * f * f; if (f >= 0.0) { is = 0.58 - 0.15 * fl * fl; } if (f >= 0.08) { is = 0.58 * (1.0 - pow((f - 0.08) / 0.18, 2.5)); }
  let wc = max(0.35, 0.8 - max(0.0, f)); let pc = p0 * pow(max(0.05, 1.0 + is * U2 / (cp * t0)), 3.5); let q = max(-0.05, M.tb[1] + (pc - pb - M.vp[61] * M.tb[1] * abs(M.tb[1])) * 0.0025 * dt); M.tb[1] = q; if (q < -1e-3) { M.tb[9] = min(1.0, M.tb[9] + dt / 0.02); } else { M.tb[9] = M.tb[9] * (1.0 - dt / 0.3); }
  let Pc = abs(q) * wc * U2; let Tc = t0 + wc * U2 / cp; var ie = 0.0; if (M.vp[57] > 0.0) { let mi = max(abs(q), 1e-3); let ci = 1005.0 * mi; ie = 1.0 - exp(-1.0 / (1.0 / (M.vp[57] * pow(mi, 0.8)) + 1.0 / M.vp[58]) / ci); if (M.vp[59] > 0.0) { ie = ie / (1.0 + ie * ci / M.vp[59]); } } let Ti = Tc - ie * (Tc - M.vp[60]); m += q * dt; U += q * dt * select(hb, (A0 + R) * Ti + 0.5 * B0 * Ti * Ti, q > 0.0);
  let bo = clamp((pb - pl - 0.5e5) / 0.3e5, 0.0, 1.0) * clamp((pb - S.sky.y) / 0.1e5, 0.0, 1.0); if (bo > 0.0) { let z = bo * 4e-4 * nozzle(pb, Tb, cp / cv, R, S.sky.y) * dt; m -= z; U -= z * hb; } // 逃がし弁
  let e = U / m; let T1 = 2.0 * e / (A0 + sqrt(A0 * A0 + 2.0 * B0 * e)); let p1 = m * R * T1 / V; M.tb[2] = m; M.tb[3] = U; M.tb[4] = p1; M.tb[5] = T1;
  let s = D / 0.05; let J = 1.15e-5 * s * s * s * s * s; let w1 = clamp(w + (md * kt * wk - Pc - 1.2e-8 * s * s * s * w * w) / (J * w) * dt, 1000.0, 1120.0 / D); M.tb[0] = w1; M.tb[8] = (M.tb[8] + w1 * dt) % (2.0 * PI);
  let g = (p1 - S.sky.y) / 98066.5 - M.vp[50]; M.tb[7] = clamp(M.tb[7] + select(0.0, g, g > -0.08) * dt / 0.16, 0.0, 1.0); M.tb[6] += (clamp(M.tb[7] + 5.0 * g, 0.0, 1.0) - M.tb[6]) * min(1.0, dt / 0.02); // ウェイストゲート
  M.tb[10] = select(0.0, 1.0, M.vp[56] > 0.0 && (p1 - S.sky.y) / 98066.5 > M.vp[56] + select(0.25, 0.1, M.tb[10] > 0.0)); // 純正 ECU のブーストカット
  let a1 = aT + M.tb[6] * aT; M.tb[11] = p1; M.tb[12] = T1; M.tb[13] = min(1.0, 0.95 * a1 / M.vp[52]); M.tb[14] = min(0.4, kt * wk / (1200.0 * T3));
}
/** 前の刻みで粒がピストンに与えた力積から、クランクの回転と角度を1刻み進める。test/cards.test.js はこの関数をそのまま JavaScript に直して調べるので、書き方を限っている */
@compute @workgroup_size(1) fn crank() {
  let dt = S.dt; let w = M.ck[1]; let aw = abs(w); let dp = M.ck[3]; let th0 = M.ck[0]; var J = 0.0; var pk = 0.0;
  for (var c = 0u; c < S.ncyl; c++) { let q = atomicLoad(&M.im[c]); J += (f32(q - M.ci[c]) * 0.25 * S.k5.y - S.sky.y * S.k1.w * dp) * M.cd[c]; M.ci[c] = q; pk = max(pk, M.ep[c * 2u] * S.k5.y * RG); } // 力積 2mv × 腕の長さ。ピストンの裏側は大気圧
  var Wv = 0.0; for (var i = 0u; i < 2u * S.ncyl; i++) { Wv += M.va[i * 16u + 14u] * select(1.0, M.vp[62], i % 2u == 0u); } Wv = Wv * M.vp[37]; let gd = M.ck[2] * PI / 180.0; let Tv = select(0.0, clamp(Wv / select(1.0, gd, abs(gd) > 1e-6), -60.0, 60.0), abs(gd) > 1e-6); M.cm[8] = Tv; // カムを回すのに要るトルク
  let pu = S.k5.y * RG; M.tb[11] = S.pin * pu; M.tb[12] = S.Tin; M.tb[13] = 1.0; M.tb[14] = 0.0; M.tb[10] = select(0.0, M.tb[10], M.vp[48] > 0.0);
  if (M.vp[48] > 0.0) { var ma = 0.0; for (var c = 0u; c < S.ncyl; c++) { ma += M.ec[c * 4u + 3u].y; } let x = ((S.ring + 2u) % 3u) * 128u + S.iX * 2u; turbo(dt, M.ep[u32(S.e0.y) * 2u] * pu, M.ep[u32(S.e0.y) * 2u + 1u] * pu, f32(atomicLoad(&M.ea[x])) * 16.0 / max(f32(atomicLoad(&M.en[x])), 1.0), M.es[1] * pu, ma * S.k5.y * aw / (4.0 * PI), S.pin * pu, S.Tin); }
  M.tb[15] = M.tb[11] / 101325.0 * sqrt(298.0 / M.tb[12]); M.tb[11] = M.tb[11] / pu;
  let fm = max(0.2e5, S.k3.y + S.k3.z * M.ck[7] + S.k3.w * aw + (S.k4.x * aw + S.k4.y) * aw + (S.k4.z * aw * aw * aw + S.k4.w) / max(aw, 30.0) + 0.6e5 * exp(-aw / S.k5.x)); let Tf = fm * S.k3.x; let Tl = S.k2.z * w * aw + S.cav.w * sign(w) * clamp((aw - 94.0) / 74.0, 0.0, 1.0); let st = S.k2.w > 0.0;
  M.ck[4] += (J / max(dp, 1e-7) - M.ck[4]) * min(1.0, dt / 3e-4); M.ck[20] += (pk - M.ck[20]) * 0.2; // 粒は1つずつ当たるので、止まっているときの力は 0.3 ms でならして見る
  M.ck[10] += J * w; M.ck[11] += Tf * aw * dt; M.ck[12] += dt; M.ck[13] = max(M.ck[13], M.ck[20]);
  if (S.k6.w > 0.0) { M.ck[10] = 0.0; M.ck[11] = 0.0; M.ck[12] = 0.0; M.ck[13] = 0.0; M.ck[14] = 1.0; M.ck[21] = 0.0; }
  var v = S.k0.z; var ti = i32(round(S.k0.y * 1048576.0)); var d = v * dt * 180.0 / PI;
  if (S.k0.x > 0.0) { if (th0 - S.k0.y > 360.0 && d > 0.0) { ti += 754974720; } M.ck[5] = S.k0.w; M.ck[6] = S.k0.w; M.ck[8] = S.k6.x; M.ck[9] = S.k6.y; }
  else {
    let T = select(0.0, S.k2.w * max(0.0, 1.0 - w / 32.0), st) - Tl; let df = Tf / S.k2.x * dt;
    if (w == 0.0 && !st) { v = select(0.0, (M.ck[4] - sign(M.ck[4]) * Tf) / S.k2.x * dt, abs(M.ck[4]) > 1.5 * Tf); } // 静止摩擦 (動いているときの 1.5 倍) に勝ったら動き出す
    else { v = w + (J + (T - Tv) * dt) / S.k2.x; v = select(0.0, v - sign(v) * df, abs(v) > df); }
    M.ck[5] = select(0.0, M.ck[5] + dt, abs(v) < 0.05 && !st); if (M.ck[5] > 0.05) { v = 0.0; M.ck[6] = 1.0; } else { M.ck[6] = 0.0; }
    v = min(v, 1400.0); d = v * dt * 180.0 / PI; ti = M.ci[16] + i32(round(d * 1048576.0));
    let k = 100.531; M.ck[9] -= (S.k2.x * (v - w) + (Tl + k * k * M.ck[8] / S.k6.z + 0.24 * k * M.ck[9] / S.k6.z) * dt) * S.k6.z; M.ck[8] += M.ck[9] * dt; // 身震い: クランクを回した力の反作用で、ゴムマウントに載った本体が傾く (physics.js の shake と同じ)
  }
  M.ck[21] += select((Tl * aw - select(0.0, S.k2.w * max(0.0, 1.0 - w / 32.0), st) * w) * dt + 0.5 * S.k2.x * (v - w) * (v + w), (J - (Tv + sign(w) * Tf) * dt) * w, S.k0.x > 0.0); // 回転を外から合わせている間は、保つのに要る仕事。ふだんは軸の出力: 負荷がクランクを止める仕事 + はずみ車にたまった分
  if (ti >= 754974720) { ti -= 754974720; if (M.ck[14] == 0.0) { M.ck[22] = M.ck[21]; for (var i = 0u; i < 4u; i++) { M.ck[16u + i] = M.ck[10u + i]; } M.ck[15] += 1.0; } if (M.ck[13] > 0.0) { M.ck[7] = M.ck[13]; } for (var i = 10u; i < 15u; i++) { M.ck[i] = 0.0; } M.ck[21] = 0.0; }
  if (ti < 0) { ti += 754974720; }
  let th = f32(ti) / 1048576.0; M.ci[16] = ti; M.ck[0] = th; M.ck[1] = v; M.ck[2] = d; M.ck[3] = dt; camshaft(Wv, dp, dt, v); if (S.e0.x >= 0.0) { lg[u32(S.e0.x) * (1u + 12u * S.ncyl)] = th; }
  for (var c = 0u; c < S.ncyl; c++) {
    let a = (th + S.off[c >> 2u][c & 3u]) % 720.0; M.ca[c] = a; M.ch[c] = S.k1.z + pisY(c, a); M.cd[c] = (pisY(c, a + 0.5) - pisY(c, a - 0.5)) * 180.0 / PI;
woschni(c, a, aw, pu); M.gq[c] = select(0.0, M.vp[47], a > M.cm[4] || a < M.cm[5]); // 弁が閉じている間だけ、自己着火を計算する
  }
}
// ───── 動弁 ─────
/** カムが決めるリフト m。k: 0 吸気、1 排気、a: 気筒の角度 */
fn camLift(k: u32, a: f32) -> f32 { let o = M.vp[23u + k * 3u] - M.cm[6u + k]; let z = M.vp[24u + k * 3u] - M.cm[6u + k]; var t = a; if (t < o) { t += 720.0; } else if (t >= o + 720.0) { t -= 720.0; } if (t >= z) { return 0.0; } return M.vp[25u + k * 3u] * pow(max(sin(PI * (t - o) / (z - o)), 0.0), 1.6); }
/** 傘とシートの形による流れやすさ。x: リフト/弁径 */
fn seatK(o: u32, x: f32) -> f32 { return mix(mix(M.vp[o], M.vp[o + 1u], clamp((x - 0.05) / 0.1, 0.0, 1.0)), M.vp[o + 2u], clamp((x - 0.22) / 0.1, 0.0, 1.0)); }
fn valveArea(k: u32, L: f32) -> f32 { if (L <= 0.0) { return 0.0; } let D = M.vp[38u + k]; let x = min(L / D, 0.45); return M.vp[46] * select(M.vp[62] * (1.0 - 0.08 * S.e1.x), 1.0, k == 1u) * (0.72 - 0.45 * min(x, 0.215)) * seatK(40u, x) * seatK(43u, x) * min(PI * D * L, 0.86 * PI / 4.0 * D * D); }
/** バルブ1つを1刻み進める。カムとの接触、スプリングの波、ガスの圧力、着座の跳ね返り (physics.js の valveStep と同じ式)。i: 気筒 × 2 + 吸気 0 / 排気 1 */
fn valve(i: u32) {
  let c = i >> 1u; let k = i & 1u; let o = i * 16u; let dt = S.dt; let pu = S.k5.y * RG; let D = M.vp[38u + k]; let cam = camLift(k, M.ca[c]); let mv = M.vp[19u + k]; let kc = M.vp[18]; let lim = M.vp[16]; let dmp = M.vp[17]; let pre = M.vp[21]; let top = M.vp[22]; let k1 = M.vp[0];
  let po = select(M.ep[(S.iR + c) * 2u + 1u], M.ep[(S.iX + c) * 2u], k == 1u); let Fg = (po - M.ep[c * 2u]) * pu * 0.25 * PI * D * D; // 傘の裏 (ポート) と表 (筒内) の圧力の差
  var x = M.va[o]; var v = M.va[o + 1u]; var s = M.va[o + 2u]; var W = 0.0; let dc = cam - s; var rest = cam <= 0.0 && s <= 0.0 && x <= 0.0 && Fg < pre;
  if (abs(dc) > 1e-3 || M.va[o + 3u] == 0.0) { x = cam; v = 0.0; for (var j = 0u; j < 5u; j++) { M.va[o + 4u + j] = cam * M.vp[11u + j]; M.va[o + 9u + j] = 0.0; } rest = true; } // 不連続になったときは、静止の状態から始める
  else if (rest) { var e = 0.0; for (var j = 0u; j < 5u; j++) { e = max(e, max(abs(M.va[o + 9u + j]) * 1e-3, abs(M.va[o + 4u + j]))); } if (e < 2e-6) { v = 0.0; } else { rest = false; } }
  if (!rest) {
    let n = max(1.0, ceil(dt / 1.2e-5)); let h = dt / n; let vc = dc / dt; let cc = 0.2 * sqrt(kc * mv);
    for (var q = 0.0; q < n; q += 1.0) {
      s += vc * h; let Fc = select(0.0, max(0.0, kc * (s - x) + cc * (vc - v)), s > x && s > 0.0); let a = (Fc + Fg - pre - k1 * (x - M.va[o + 4u])) / mv; W += Fc * vc * h;
      if (x <= 0.0 && v <= 0.0 && a <= 0.0) { x = 0.0; v = 0.0; } else { v += a * h; x += v * h; if (x < 0.0) { x = 0.0; v = select(0.0, -0.25 * v, v < -0.05); } else if (x > top) { x = top; v = select(v, -0.25 * v, v > 0.0); } }
      var ul = x; for (var j = 0u; j < 5u; j++) { let u = M.va[o + 4u + j]; var un = 0.0; if (j < 4u) { un = M.va[o + 5u + j]; } let y = M.va[o + 9u + j]; M.va[o + 9u + j] = y + ((M.vp[j] * (ul - u) - M.vp[j + 1u] * (u - un)) / M.vp[6u + j] - dmp * y) * h; ul = u; }
      if (lim > 0.0 && M.va[o + 8u] > lim) { M.va[o + 13u] -= 10.0 * M.vp[5] * (M.va[o + 8u] - lim) / M.vp[10] * h; }
      for (var j = 0u; j < 5u; j++) { M.va[o + 4u + j] += M.va[o + 9u + j] * h; }
    }
  }
  M.va[o] = x; M.va[o + 1u] = v; M.va[o + 2u] = cam; M.va[o + 3u] = 1.0; M.va[o + 14u] = W;
  if (k == 0u) { let L = max(x, S.bi[c >> 2u][c & 3u]); M.gl[c] = L; M.gi[c] = valveArea(0u, L); } else { let L = max(x, S.bo[c >> 2u][c & 3u]); M.gm[c] = L; M.ge[c] = valveArea(1u, L); }
  if (S.e0.x >= 0.0) { let p = u32(S.e0.x) * (1u + 12u * S.ncyl) + 1u + i * 6u; lg[p] = x; for (var j = 0u; j < 5u; j++) { lg[p + 1u + j] = M.va[o + 4u + j]; } }
}
@compute @workgroup_size(32) fn valves(@builtin(global_invocation_id) id: vec3u) { let i = id.x; if (i < 2u && S.nIn > 0.0 && S.iB + i < S.iP) { M.lp[i] = vec4f(lip(S.iB + i, 0u, M.tb[11], M.tb[12]), 0.0); } if (i >= 2u && i < 2u + S.ncyl && S.nR > 0.0) { M.lp[i] = vec4f(lip(S.iR + i - 2u, 0u, M.tb[11], M.tb[12]), 0.0); } if (i == 18u) { M.lp[18] = vec4f(lip(S.last, 1u, S.sky.x, S.sky.z), 0.0); }
  if (id.x < 2u * S.ncyl) { valve(id.x); } }
/** セルの段 */
@compute @workgroup_size(64) fn average(@builtin(global_invocation_id) id: vec3u) {
  let c = id.x;   let prev = (S.ring + 2u) % 3u; let next = (S.ring + 1u) % 3u;
  if (c == 0u) { M.prev = S.n - min(S.n, atomicLoad(&M.ea[prev * 128u + 127u])); atomicStore(&M.ea[next * 128u + 127u], 0u); } // 待機中 = 全数 - 区画内の数
  if (c < S.ncyl) {                                            // 自己着火 (Livengood-Wu 積分 + Douaud-Eyzat の着火遅れ)。未燃ガスの温度は、圧力による断熱圧縮で決まる
    let P = max(M.ep[c * 2u], 1.0); let T = P * (PI * regs[c].r0 * regs[c].r0 * M.ch[c] + S.sv.w) / max(M.ep[c * 2u + 1u], 1.0); var K = M.kI[c];
    if (M.gq[c] <= 0.0) { K = vec4f(0.0, P, T, 0.0); } else { let h = M.ch[c]; let cu = 690.0 + 0.2 * K.z + 0.065 * 1200.0; /* 未燃ガスの比熱 (蒸発した燃料の分を含む) */ var Tu = K.z * pow(P / K.y, RG / (cu + RG)); Tu -= M.al[c] * 0.3989 * sqrt(RG * Tu) * 2.0 * (1.0 / h + 1.0 / regs[c].r0) * cu / (cu + RG) * (Tu - 0.75 * S.s3 - 0.25 * S.Tl) * S.dt; /* 壁へ逃げる熱 (性能計算と同じ扱い) */ K.x += S.dt / (M.gq[c] * pow(P / S.amb, -1.7) * exp(3800.0 / clamp(Tu, 300.0, 1500.0))); K.y = P; K.z = Tu; K.w = Tu; } M.kI[c] = K;
  }
  if (c < S.ncyl) { ecu(c, prev); }
  if (c < 144u) {                                               // 開口に当たる数の見込みと実測 (約100刻みの移動和)。開いている間だけ数える
    { let o = M.od[c].x + f32(atomicExchange(&M.ow[c], 0)) * 16.0; M.od[c] = vec2f(o, o * 0.05 / max(0.006 * M.hx[c].y, 1.0)); }
    let h = f32(atomicExchange(&M.hi[c], 0u)); var g = c / 2u; let k = c & 1u; var src = c; var rad = 0.0; let side = c >= SIDE && c < SIDE + S.ncyl && S.nR == 0.0; if (side) { g = regs[S.iR + c - SIDE].sTgt; src = g * 2u; rad = regs[S.iR + c - SIDE].r0 * BELL; }
    if (g < arrayLength(&regs) && (c < SIDE || side)) { let R = regs[g]; if (R.kind == 1u) { src = g * 2u; rad = select(select(0.0, S.rvi * VB, M.gi[g] > 0.0), select(0.0, S.rve * VB, M.ge[g] > 0.0), k == 1u) * select(1.0, 1.41421, S.z2 > 0.0); }
      else if (!side) { let ty = select(R.sType, R.eType, k == 1u); rad = select(R.r0, R.r1, k == 1u); if (ty == 1u) { let a = select(R.sHole, R.eHole, k == 1u); let Q = regs[select(R.sTgt, R.eTgt, k == 1u)]; rad = select(a * bell(rad, a), a, select(Q.r1, Q.r0, k == 1u) >= 1.02 * a); } else if (ty == 5u) { rad = R.sHole * sqrt(f32(R.sArg)); } else if (ty == 4u && R.sType == 5u && R.lp < 0.0) { src = g * 2u; rad = R.r1 * bell(R.r0, R.r1); } else if (ty == 2u) { if (select(M.ge[R.sTgt], M.gi[R.eTgt], k == 1u) <= 0.0) { rad = 0.0; } } }
      let n = f32(atomicLoad(&M.en[prev * 128u + src])); let q = f32(atomicLoad(&M.ea[prev * 128u + src])) * 16.0;
      if (rad > 0.0 && n > 0.0 && q > 0.0) { M.hx[c] = M.hx[c] * 0.99 + vec2f(select(M.ep[src], 0.5 * (M.ep[src] + M.ep[src + 1u]), side) * sqrt(RG * n / q) * 0.3989 * PI * rad * rad * S.dt, h); } else { M.hx[c] = vec2f(0.0); } }
    }
  if (c < arrayLength(&regs)) {
    let R = regs[c]; var V = PI * vec2f(R.r0 * R.r0, R.r1 * R.r1) * 2.0 * R.L / f32(R.ns); if (R.kind == 1u) { V = vec2f(PI * R.r0 * R.r0 * M.ch[c] + S.sv.w, 16.0); }
    for (var k = 0u; k < 2u; k++) { let i = c * 2u + k; let v = f32(atomicLoad(&M.ea[prev * 128u + i])) * 16.0 / V[k]; let o = M.ep[i]; M.ep[i] = select(o + (v - o) * KG, v, R.kind == 1u || o == 0.0); atomicStore(&M.ea[next * 128u + i], 0u); atomicStore(&M.en[next * 128u + i], 0u); }
  }
  if (c < 64u) { atomicStore(&M.cy[next * 64u + c], 0u); }
  if (c < 256u) { let i = prev * 512u + c * 2u; let uv = vec2f(f32(atomicLoad(&M.uq[i])) / 8.0, f32(atomicLoad(&M.uq[i + 1u]))); M.us[c] += (uv - M.us[c]) * 0.02; M.uf[c] += (uv - M.uf[c]) * 0.1; atomicStore(&M.uq[next * 512u + c * 2u], 0); atomicStore(&M.uq[next * 512u + c * 2u + 1u], 0); }
  if (c >= S.nc) { return; }
  let C = cellOf(c); cells[c] = C; let gx = thin(C.p1 / max(C.n, 1.0)); let q = u32(C.n * C.T * gx * 0.0625 + 0.5); let e = S.ring * 128u; if (C.n > 0.0) { atomicAdd(&M.ea[e + 127u], u32(C.n)); }
  var lo = 0u; var up = arrayLength(&regs); while (up - lo > 1u) { let k = (lo + up) / 2u; if (c >= regs[k].c0) { lo = k; } else { up = k; } } { let r = lo; let R = regs[r]; let m2 = R.nl * R.nl; if (c >= R.c0 && c < R.c0 + R.ns * m2) { let z = (c - R.c0) / m2;
    if (R.kind == 1u) { atomicAdd(&M.ea[e + r * 2u], q); atomicAdd(&M.ea[e + r * 2u + 1u], u32(C.n)); atomicAdd(&M.en[e + r * 2u], u32(C.n)); atomicAdd(&M.en[e + r * 2u + 1u], u32(C.n)); let y = S.ring * 64u + r * 4u; atomicAdd(&M.cy[y], u32(C.p1 * 4096.0)); atomicAdd(&M.cy[y + 1u], u32(C.p0)); atomicAdd(&M.cy[y + 2u], u32(C.b * C.n + 0.5)); } else { let sl = S.ring * 512u + (r * 4u + min(z * 4u / R.ns, 3u)) * 2u; if (r < 64u) { atomicAdd(&M.uq[sl], i32(round(C.u.x * C.n * 8.0))); atomicAdd(&M.uq[sl + 1u], i32(C.n)); } let um = select(0.0, flow(r, min(z * 4u / R.ns, 3u)), r < 64u); let qr = u32(C.n * (C.T * gx + um * um / (2.0 * RG)) * 0.0625 + 0.5); // 端から出ていく流れには動圧を足す (全圧)。1マスの平均の速さは粒が少ないほど熱運動でばらつき、2乗すると動圧に化けるので、ならした流れから求める
      if (z < 2u) { atomicAdd(&M.ea[e + r * 2u], select(q, qr, um < 0.0)); atomicAdd(&M.en[e + r * 2u], u32(C.n)); } if (z + 2u >= R.ns) { atomicAdd(&M.ea[e + r * 2u + 1u], select(q, qr, um > 0.0)); atomicAdd(&M.en[e + r * 2u + 1u], u32(C.n)); } } } }
  
}
/** ポート噴射の燃料は、吸気管の中では液滴と壁の膜。気体の圧力にも衝突にも入れず (熱運動で上流へ広がらない)、弁を抜けて筒内に入ってから空気と混ざる */
fn drop(r: u32, sp: u32, Y: f32) -> bool { return sp == FRESH && Y > 0.5 && S.s1 == 0.0 && r >= S.iR && r < S.iR + S.ncyl; }
/** 粒の段 */
@compute @workgroup_size(64) fn tick(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x; if (i >= S.n) { return; }
  var p = parts[i]; let tag = bitcast<u32>(p.a.w); var r = tag & 255u; var sp = (tag >> 8u) & 3u; var Y = f32((tag >> 10u) & 0xfffffu) / YS; var fire = 0.0; var ut = 298.0; var um = RG; let r0 = r;
  if (drop(r, sp, Y)) { let R = regs[r]; let w = flow(r, min(u32(max(p.a.x, 0.0) / R.L * 4.0), 3u)); var v = p.b.xyz + (vec3f(w, 0.0, 0.0) - p.b.xyz) * min(S.dt / 0.001, 1.0); if (v.x < 0.0) { v.x = max(v.x, min(w, 0.0)); } p.b = vec4f(v, p.b.w); } // 空気の流れに引かれて動き (1 ms は目安)、閉じた弁や壁に当たっても跳ね返らない
  if (r != DEAD && cidx[i] != 0xffffffffu) { let C = cells[cidx[i]]; p.b = collide(cidx[i], p.b); fire = flam(C.Y); ut = C.T; um = RG * thin(C.p1 / max(C.n, 1.0)); if (sp == FRESH) { let Y0 = Y; Y += (C.Y - Y) * min(S.dt / 0.0012, 1.0); if (S.lat > 0.0) { p.b.w = max(p.b.w - (S.lat * evq(C.T) - 142e3) * (vap(Y) - vap(Y0)), 1e3); } } } // 燃料は同じセルの空気の粒へ溶け込む
  rs = pcg(i ^ pcg(S.seed));
  cidx[i] = 0xffffffffu;
  if (r == DEAD) {                                             // 待機中の粒: 大気の流入・噴射として現れる
    let u = rnd() * f32(max(M.prev, 1u)); var c = 0.0;
    if (S.nIn > 0.0) { for (var k = S.iB; k < S.iP && r == DEAD; k++) { let q = M.lp[k - S.iB]; c += S.nIn * q.z; if (u < c) { let R = regs[k]; let s1 = sqrt(RG * q.y); let v = dive(q.x, q.y); p.a = vec4f(v * S.dt * rnd(), disc(R.r0 * 0.98), 0.0); p.b = vec4f(v, s1 * gauss2(), eint(q.y)); r = k; sp = 0u; } } }
    else if (S.nR > 0.0) { for (var k = 0u; k < S.ncyl && r == DEAD; k++) { let q = M.lp[2u + k]; c += S.nR * q.z; if (u < c) { let R = regs[S.iR + k]; let s1 = sqrt(RG * q.y); let v = dive(q.x, q.y); p.a = vec4f(v * S.dt * rnd(), disc(R.r0 * 0.98), 0.0); p.b = vec4f(v, s1 * gauss2(), eint(q.y)); r = S.iR + k; sp = 0u; Y = 0.0; } } }
    if (r == DEAD) {
      let q = M.lp[18]; c += S.nOut * q.z;
      if (u < c) { let R = regs[S.last]; let s1 = sqrt(RG * q.y); let v = dive(q.x, q.y); p.a = vec4f(R.L - v * S.dt * rnd(), disc(R.r1 * 0.98), 0.0); p.b = vec4f(-v, s1 * gauss2(), eint(q.y)); r = S.last; sp = 0u; }
      else { for (var k = 0u; k < S.ncyl; k++) { c += S.inj[k >> 2u][k & 3u] + M.ec[k * 4u + 2u].z; if (u < c && r == DEAD) { let g = gauss2(); if (S.s1 > 2.5) { let R = regs[k]; p.a = vec4f(-0.88 * R.r0, 0.0, min(0.003, 0.5 * M.ch[k]), 0.0); p.b = vec4f(62.0 + 9.0 * g.x, 14.0 * g.y, 34.0 + 9.0 * gauss2().x, 1e3); r = k; sp = FRESH; Y = 1.0; continue; } if (S.s1 > 0.0) { let q = select(S.iB, S.iR, S.s1 > 1.5) + k; let R = regs[q]; p.a = vec4f(R.thr + 0.01, disc(R.r0 * 0.4), 0.0); /* 弁の手前に出すと熱運動で外へ逃げてしまう (実物の液滴は逃げない) ので、弁のすぐ後ろに出す */ p.b = vec4f(30.0 + 8.0 * g.x, 8.0 * g.y, 8.0 * gauss2().x, 1e3); r = q; sp = FRESH; Y = 1.0; continue; } let R = regs[S.iR + k]; if (S.s2 > 0.0) { p.a = vec4f(R.L - 0.004 - 0.01 * rnd(), disc(R.r1 * 0.9), 0.0); p.b = vec4f(25.0 + 8.0 * g.x, 8.0 * g.y, 8.0 * gauss2().x, eint(250.0)); r = S.iR + k; sp = FRESH; Y = 1.0; continue; } p.a = vec4f(max(R.L - INJ, 0.3 * R.L), radius(R, max(R.L - INJ, 0.3 * R.L)) * 0.8, 0.0, 0.0); p.b = vec4f(${(75 * Math.cos(INJ_ANG * Math.PI / 180)).toFixed(1)} + 12.0 * g.x, -${(75 * Math.sin(INJ_ANG * Math.PI / 180)).toFixed(1)} + 12.0 * g.y, 14.0 * gauss2().x, 1e3); r = S.iR + k; sp = FRESH; Y = 1.0; } } }
    }
    if (r == DEAD) { return; }
  } else {
    let R = regs[r]; let old = p.a.x; let pre = p.a.xyz; p.a = vec4f(p.a.xyz + p.b.xyz * S.dt, p.a.w); var hit = false; var Tw = 325.0; var aw = 0.0; gS = 0u;
    if (R.kind == 1u) {                                        // ── 筒内 ──
      let h = M.ch[r]; Tw = S.s3; aw = M.al[r] * clamp((M.wq[r].x + 2.0) / (M.wq[r].y + 2.0), 0.5, 6.0); if (length(p.a.xy) > R.r0) { Tw = S.Tl; }
      // 着火: 点火プラグから広がる炎の中にいるか、渦が炎を運んでくるとき。燃える粒の数は flame() が決める。熱は、その粒が持つ燃料と空気の少ない方で決まる
      if (sp == FRESH && M.ec[r * 4u + 2u].y > 0.0) { let fy = flam(Y); if (fy > 0.0) { let w = fy * (select(0.0, 1.0, distance(p.a.xyz, SPARK) < max(M.kb[r].x, 0.004)) + eddy(p.a.xyz, r)); if (w > 0.0) { atomicAdd(&M.fw[S.ring * 16u + r], u32(w * 64.0 + rnd())); if (rnd() < M.kb[r].y * w) { let m = min(Y, (1.0 - Y) / AFR); p.b.w += m * HEAT; Y -= m; sp = FLAME; } } } }
      if (sp == FRESH && M.gq[r] > 0.0 && M.kI[r].x >= 1.0 && fire > 0.0 && rnd() < S.dt / 6e-5) { let m = min(Y, (1.0 - Y) / AFR); p.b.w += m * HEAT; Y -= m; sp = FLAME; atomicAdd(&M.kn[r], 1u); } // デトネーション
      if (sp == FLAME && M.ec[r * 4u + 2u].y <= 0.0) { sp = OLD; }
      if (S.sv.x > 0.0) {                                      // サイドバルブ: 円筒の横にバルブ室がつながった形
        let o3 = p.a.xyz - p.b.xyz * S.dt; let was = length(o3.xy) <= R.r0; if (p.a.z < 0.0) { p.a.z = -p.a.z; p.b.z = abs(p.b.z); hit = true; }
        let q = length(p.a.xy); let n = p.a.xy / max(q, 1e-6); let vn = dot(p.b.xy, n);
        if (q <= R.r0) {
          if (p.a.z > h) { if (was) { p.a.z = max(2.0 * h - p.a.z, 0.0); if (p.b.z > VP(r)) { let v = p.b.z - VP(r); p.b.z = VP(r) - v; atomicAdd(&M.im[r], i32(floor(v * 8.0 + rnd()))); } }
            else { if (vn < 0.0) { p.b = vec4f(p.b.xy - 2.0 * vn * n, p.b.zw); } p.a = vec4f(n * (R.r0 + 1e-5), p.a.zw); } hit = true; } // バルブ室から来てピストンの側面に当たった粒は、横へ跳ね返る (仕事はしない)
        } else if (!inside(p.a.xyz, R.r0, h)) { hit = true;
          if (was) { if (vn > 0.0) { p.b = vec4f(p.b.xy - 2.0 * vn * n, p.b.zw); } p.a = vec4f(n * max(2.0 * R.r0 - q, 0.0), p.a.zw); if (p.a.z > h) { p.a.z = h; } }
          else {
            if (p.a.z > S.sv.z) { let di = p.a.xy - vec2f(-S.sw.x, S.sw.y); let de = p.a.xy - vec2f(-S.sw.x, S.sw.z); let u = rnd();
              if (M.gi[r] > 0.0 && length(di) < S.rvi * VB && u < port(r * 2u, pS(r), pE(S.iR + r), M.gi[r] / (PI * S.rvi * S.rvi * VB * VB))) { let k = S.iR + r; let Q = regs[k]; p.a = vec4f(Q.L - 2e-4 - abs(p.b.z) * S.dt * rnd(), di * Q.r1 / S.rvi / VB * 0.98, 0.0); p.b = vec4f(-abs(p.b.z), p.b.xy, p.b.w); r = k; hit = false; }
              else if (M.ge[r] > 0.0 && length(de) < S.rve * VB && u < port(r * 2u + 1u, pS(r), pS(S.iX + r), M.ge[r] / (PI * S.rve * S.rve * VB * VB))) { let k = S.iX + r; let Q = regs[k]; p.a = vec4f(2e-4 + abs(p.b.z) * S.dt * rnd(), de * Q.r0 / S.rve / VB * 0.98, 0.0); p.b = vec4f(abs(p.b.z), p.b.xy, p.b.w); r = k; hit = false; }
              else { p.a.z = max(2.0 * S.sv.z - p.a.z, 0.0); p.b.z = -abs(p.b.z); } }
            if (regs[r].kind == 1u) { if (p.a.x < -S.sv.x) { p.a.x = -2.0 * S.sv.x - p.a.x; p.b.x = abs(p.b.x); } if (p.a.x > 0.0) { p.a.x = -p.a.x; p.b.x = -abs(p.b.x); } if (abs(p.a.y) > S.sv.y) { let s = sign(p.a.y); p.a.y = s * (2.0 * S.sv.y - abs(p.a.y)); p.b.y = -s * abs(p.b.y); }
              if (!inside(p.a.xyz, R.r0, h)) { p.a = vec4f(-S.sw.x, 0.0, 0.5 * S.sv.z, p.a.w); } } // 角で行き場を失った粒
          } }
      } else {
      let q = length(p.a.xy);
      if (q > R.r0) { let n = p.a.xy / q; let vn = dot(p.b.xy, n); if (vn > 0.0) { p.b = vec4f(p.b.xy - 2.0 * vn * n, p.b.zw); } let e = min(2.0 * (q - R.r0), q); p.a = vec4f(p.a.xy - e * n, p.a.zw); let q2 = length(p.a.xy); if (q2 > R.r0) { p.a = vec4f(p.a.xy * R.r0 / q2, p.a.zw); } hit = true; }
      // ピストンが受けた力積 2mv × ピストン速度 = 仕事
      if (p.a.z > h) { p.a.z = 2.0 * h - p.a.z; if (p.b.z > VP(r)) { let v = p.b.z - VP(r); p.b.z = VP(r) - v; atomicAdd(&M.im[r], i32(floor(v * 8.0 + rnd()))); } hit = true; }
      if (p.a.z < 0.0) {
        let zv = select(-1.0, 1.0, p.a.y > 0.0) * abs(S.z2); let nv = select(1.0, 2.0, S.z2 != 0.0); var ni = nv; var di = p.a.xy - vec2f(-S.xv, zv); if (S.z2 < 0.0) { ni = 3.0; di = p.a.xy - vec2f(-S.xv * V5.x, zv * V5.y); let dm = p.a.xy - vec2f(-S.xv * V5.z, 0.0); if (dot(dm, dm) < dot(di, di)) { di = dm; } } let de = p.a.xy - vec2f(S.xv, zv); let u = rnd();
        if (M.gi[r] > 0.0 && length(di) < S.rvi * VB && u < port(r * 2u, pS(r), pE(S.iR + r), M.gi[r] / (ni * PI * S.rvi * S.rvi * VB * VB))) {
          let k = S.iR + r; let Q = regs[k]; p.a = vec4f(Q.L - 2e-4 - abs(p.b.z) * S.dt * rnd(), di * Q.r1 / S.rvi / VB * 0.98, 0.0); p.b = vec4f(-abs(p.b.z), p.b.xy, p.b.w); r = k; hit = false;
        } else if (M.ge[r] > 0.0 && length(de) < S.rve * VB && u < port(r * 2u + 1u, pS(r), pS(S.iX + r), M.ge[r] / (nv * PI * S.rve * S.rve * VB * VB))) {
          let k = S.iX + r; let Q = regs[k]; p.a = vec4f(2e-4 + abs(p.b.z) * S.dt * rnd(), de * Q.r0 / S.rve / VB * 0.98, 0.0); p.b = vec4f(abs(p.b.z), p.b.xy, p.b.w); r = k; hit = false;
        } else { p.a.z = -p.a.z; p.b.z = abs(p.b.z); hit = true; }
      }
      if (regs[r].kind == 1u) { p.a.z = clamp(p.a.z, 0.0, h); }
      let gk = S.gk[(tag & 255u) >> 2u][tag & 3u]; // 抜けたガスケット: ブロックとの合わせ目に当たった粒が、隣の気筒か外へ漏れる
      if (gk > 0.0 && q > R.r0 && r == (tag & 255u) && p.a.z < 0.003 && rnd() < fract(gk)) { let t = u32(gk);
        if (t > 90u) { if (rnd() < gate(pS(r), S.sky.x)) { p.a.w = bitcast<f32>(DEAD); parts[i] = p; return; } }
        else if (rnd() < gate(pS(r), pS(t - 1u))) { let o = t - 1u; let m = p.a.xy / max(length(p.a.xy), 1e-6); p.a = vec4f(-m * regs[o].r0 * 0.97, min(p.a.z, M.ch[o]), p.a.w); r = o; hit = false; } }
      }
      if (hit && regs[r].kind == 1u) { atomicAdd(&M.wh[S.ring * 16u + r], 1u); } // 壁に当たった数 (サイドバルブも)
    } else {                                                   // ── 管 ──
      if (r >= S.iX) { Tw = select(M.tw[r], 520.0, r < S.iX + S.ncyl && p.a.x < -R.lp); } else { let far = select(regs[S.iR].L, R.L - p.a.x, r >= S.iR) - regs[S.iR].lp; Tw = S.sky.z + (S.k2.y - S.sky.z) * exp(-S.k5.z * max(far, 0.0)); } // 吸気管の壁: ヘッドから伝わる熱を送風が冷やす。排気のポートは冷却水で冷える
      if (R.sType == 5u && R.lp < 0.0 && (pre.x < -R.lp) && (p.a.x >= -R.lp)) { let c = -R.lp; let g = bell(R.r0, R.r1); let at = mix(pre, p.a.xyz, (c - pre.x) / max(p.a.x - pre.x, 1e-6)); var v = -1.0; if (length(at.yz) < R.r1 * g) { v = sip(&p, p.b.x, r * 2u + 1u, rush(r, 1u), ut, 1.0 / (g * g)); } // step: 筒の端の壁に開いた、次の管の口
        if (v > 0.0) { p.a = vec4f(c + v * S.dt * rnd(), at.yz / g * 0.99, p.a.w); p.b.x = v; } else { p.a.x = max(2.0 * c - p.a.x, 0.0); p.b.x = -abs(p.b.x); } }
      let rad = radius(R, p.a.x); let q = length(p.a.yz); var moved = false;
      let inP = (R.lp > 0.0 && p.a.x > R.L - R.lp) || (R.lp < 0.0 && p.a.x < -R.lp);
      if (inP) { let kr = length(vec2f(R.ky, R.kz)); if (kr > 0.0) { let e = vec2f(R.ky, R.kz) / kr; let t = p.b.x * S.dt * kr; let ve = dot(p.b.yz, e); let ct = cos(t); let st = sin(t); p.b = vec4f(p.b.x * ct - ve * st, p.b.yz + e * (ve * ct + p.b.x * st - ve), p.b.w); } } // 曲がった管: まっすぐ進む粒は、管から見ると外側へ寄る
      if (q > rad) {
        let n = p.a.yz / q;
        if (r >= S.iP && r < S.iR) {                          // サージタンク側壁の吸気管入口
          for (var k = 0u; k < S.ncyl; k++) { let Q = regs[S.iR + k]; let d = vec2f(p.a.x - Q.sHole, p.a.z); if (!moved && Q.sTgt == r && (n.x > 0.0) == (Q.sArg < 256u) && dot(d, d) < Q.r0 * Q.r0 * BELL * BELL) { let v = sip(&p, abs(dot(p.b.yz, n)), SIDE + k, rush(S.iR + k, 0u), ut, 1.0 / (BELL * BELL)); if (v > 0.0) { p.a = vec4f(2e-4 + v * S.dt * rnd(), d / BELL * 0.98, 0.0); p.b = vec4f(v, p.b.x, p.b.y * -n.y + p.b.z * n.x, p.b.w); r = S.iR + k; moved = true; } } }
        }
        if (!moved) { let to = p.a.xyz; var t0 = 0.0; var t1 = 1.0; let bend = R.lp != 0.0 && R.sType != 5u && abs(R.r0 - R.r1) > 1e-4; if (bend) { for (var i = 0u; i < 8u; i++) { let t = 0.5 * (t0 + t1); let x = mix(pre, to, t); if (length(x.yz) > radius(R, x.x)) { t1 = t; } else { t0 = t; } } } // 円すいの壁: 通り道が壁と交わった所で、鏡のように跳ね返す (着いた所の壁で跳ね返すと、円すいを飛び越えた粒が前へ押し出され、圧力がひとりでに変わる)
          let at = select(to, mix(pre, to, t0), bend); let e = at.yz / max(length(at.yz), 1e-6); let sl = select((radius(R, at.x + 0.001) - radius(R, at.x - 0.001)) / 0.002, 0.0, R.sType == 5u); let n3 = vec3f(-sl, e) / sqrt(1.0 + sl * sl); let vn = dot(p.b.xyz, n3); if (vn > 0.0) { p.b = vec4f(p.b.xyz - 2.0 * vn * n3, p.b.w); }
          let us = M.us[r * 4u + min(u32(max(p.a.x, 0.0) / R.L * 4.0), 3u)]; let um = us.x / max(us.y, 1.0); let ua = sqrt(max(um * um - 0.3 * RG * ut / max(us.y, 1.0), 0.0)); let ct = 0.3989 * sqrt(RG * ut); let fu = drag(ua, 2.0 * rad, ut, max(0.5 * (pS(r) + pE(r)) * S.k5.y * RG, 1e3), max(select(0.0, R.fs, inP), 0.006)); // 粒の数が少ないための見かけの流れ (熱運動の偏り) は引く
          if (rnd() < 0.5 * fu / ct) { let k0 = p.b.x * p.b.x; p.b.x -= um; p.b.w = max(p.b.w + 0.5 * (k0 - p.b.x * p.b.x), 1e3); } // 壁の摩擦: 流れの勢いを壁に渡し、失った分は熱になる
          aw = 1.1 * 1.5 * 0.635 * fu / ct + 0.00249 * select(10.0, S.sw.w, r > u32(S.e0.y) + 1u && r < S.last) * sqrt(RG * ut) / max(pS(r) * S.k5.y * RG, 1e3); // 壁との熱: Reynolds の相似 (脈動の増倍 1.5) と自然対流 10 W/m²K (サイレンサーの部屋は、噴流がかき混ぜる分を入れた sw.w)。性能計算と同じ式を、壁に当たる粒1つあたりの確率に直したもの
          var g = vec3f(to.x, n * clamp(2.0 * rad - q, 0.0, rad)); if (bend) { let d = to - at; g = at + d - 2.0 * dot(d, n3) * n3; g.x = clamp(g.x, 0.0, R.L); let q1 = length(g.yz); g = vec3f(g.x, g.yz * min(1.0, 0.9999 * radius(R, g.x) / max(q1, 1e-6))); } p.a = vec4f(g, p.a.w); hit = true; }
      }
      if (!moved && r >= S.iX && R.lp == 0.0 && R.ky > 0.0 && p.a.x > 0.0 && p.a.x < R.L) { // 管の曲がりと触媒: 流れを押し戻す力。失った勢いは熱になる
        let us = M.us[r * 4u + min(u32(p.a.x / R.L * 4.0), 3u)]; let um = us.x / max(us.y, 1.0); let ua = sqrt(max(um * um - 0.3 * RG * ut / max(us.y, 1.0), 0.0)); var k = 0.5 * R.ky * ua;
        if (r == u32(S.e0.y) && p.a.x > S.cat.x && p.a.x < S.cat.y) { let nu = 1.8e-5 * pow(max(ut, 100.0) / 298.0, 0.7) * RG * ut / max(0.5 * (pS(r) + pE(r)) * S.k5.y * RG, 1e3); k += S.cat.z * nu + S.cat.w * ua; aw = 0.0; // 細い通路の層流の抵抗と、広がり・絞りの損失
          if (rnd() < 1.0 - exp(-S.cav.x * nu * S.dt)) { let e0 = 0.5 * dot(p.b.xyz, p.b.xyz) + p.b.w; let v = vec3f(um, 0.0, 0.0); p.b = vec4f(v + (p.b.xyz - v) * sqrt(M.tw[63] / max(ut, 0.5 * M.tw[63])), eint(M.tw[63])); atomicAdd(&M.qw[63], i32((e0 - 0.5 * dot(p.b.xyz, p.b.xyz) - p.b.w) / 256.0)); } } // 通路の壁 (触媒の温度) との熱。区画は 63 個までなので、63 番を触媒に使う
        let k0 = p.b.x * p.b.x; p.b.x -= um * (1.0 - exp(-k * S.dt)); p.b.w = max(p.b.w + 0.5 * (k0 - p.b.x * p.b.x), 1e3); }
      var shut = false; if (!moved && R.thr > 0.0 && (old - R.thr) * (p.a.x - R.thr) < 0.0) { let up = old < R.thr; let uf = flow(r, min(u32(R.thr / R.L * 4.0), 3u)); let h = leak(thrOpen(r), pS(r), pE(r), uf, ut); shut = rnd() > h.x; let q = 0.5 * RG * ut * select(0.0, h.y, up == (pS(r) > pE(r))); p.b.w = max(p.b.w + select(-h.x, 1.0 - h.x, !shut) * q, 1e3); } // 通った粒は後ろから押され、跳ね返った粒が押した (合計は 0)
      if (shut) { p.a.x = 2.0 * R.thr - p.a.x; p.b.x = -p.b.x; } // スロットル弁、タービンのノズル
      else if (r >= S.iX && R.thr > 0.0 && old < R.thr && p.a.x >= R.thr) { p.b = vec4f(p.b.xyz * sqrt(1.0 - M.tb[14]), p.b.w * (1.0 - M.tb[14])); } // タービンが仕事を取り出した分だけ、ガスのエネルギーが減る
      if (!moved && p.a.x > R.L) {
        let over = min(p.a.x - R.L, 0.01); var ok = false;
        if (R.eType == 1u) { let q1 = length(p.a.yz); let g = bell(R.r1, R.eHole); let Q = regs[R.eTgt];
          if (R.r1 < 1.02 * R.eHole) { r = R.eTgt; p.a.x = over; ok = true; } // 細い方からは素通し
          else if (Q.r0 >= 1.02 * R.eHole) { if (q1 < R.eHole && rnd() < wide(r * 2u + 1u, pE(r), pS(R.eTgt), 1.0)) { r = R.eTgt; p.a.x = over; ok = true; } } // 太い区画どうしの間の穴
          else if (q1 < R.eHole * g) { let v = sip(&p, p.b.x, r * 2u + 1u, rush(R.eTgt, 0u), ut, 1.0 / (g * g)); if (v > 0.0) { r = R.eTgt; p.a = vec4f(v * S.dt * rnd(), p.a.yz / g * 0.99, 0.0); p.b.x = v; ok = true; } } }
        else if (R.eType == 2u) { let c = R.eTgt; if (rnd() < port(r * 2u + 1u, pE(r), pS(c), M.gi[c] / (PI * R.r1 * R.r1))) { enterCyl(&p, c, -S.xv, S.rvi, M.gl[c]); r = c; ok = true; } }
        else if (R.eType == 3u) { r = DEAD; ok = true; }
        else if (R.eType == 4u) { { p.a = vec4f(over, nest(R.eArg & 255u, R.eArg >> 8u, R.r1) + p.a.yz, 0.0); r = R.eTgt; ok = true; } } // 集合部へ: 並んだ位置のまま、太さを変えずに入る
        if (!ok) { p.a.x = R.L - over; p.b.x = -abs(p.b.x); }
      } else if (!moved && p.a.x < 0.0) {
        let over = min(-p.a.x, 0.01); var ok = false;
        if (R.sType == 1u) { let q1 = length(p.a.yz); let g = bell(R.r0, R.sHole); let Q = regs[R.sTgt];
          if (R.r0 < 1.02 * R.sHole) { r = R.sTgt; p.a.x = Q.L - over; ok = true; }
          else if (Q.r1 >= 1.02 * R.sHole) { if (q1 < R.sHole && rnd() < wide(r * 2u, pS(r), pE(R.sTgt), 1.0)) { r = R.sTgt; p.a.x = Q.L - over; ok = true; } }
          else if (q1 < R.sHole * g) { let v = sip(&p, -p.b.x, r * 2u, -rush(R.sTgt, 3u), ut, 1.0 / (g * g)); if (v > 0.0) { r = R.sTgt; p.a = vec4f(Q.L - v * S.dt * rnd(), p.a.yz / g * 0.99, 0.0); p.b.x = -v; ok = true; } } }
        else if (R.sType == 2u) { let c = R.sTgt; if (rnd() < port(r * 2u, pS(r), pS(c), M.ge[c] / (PI * R.r0 * R.r0))) { enterCyl(&p, c, S.xv, S.rve, M.gm[c]); r = c; ok = true; } }
        else if (R.sType == 3u) { r = DEAD; ok = true; }
        else if (R.sType == 5u) { { var k = 0u; if (R.sArg == 4u) { k = select(0u, 1u, p.a.y > 0.0) + select(0u, 2u, p.a.z < 0.0); } else if (R.sArg == 2u) { k = select(0u, 1u, p.a.y > 0.0); } else if (R.sArg > 2u) { k = min(u32(fract(atan2(p.a.z, p.a.y) / (2.0 * PI) + 1.0) * f32(R.sArg)), R.sArg - 1u); }
          let t = (R.sTgt & 255u) + k * (R.sTgt >> 8u); let d = p.a.yz - nest(k, R.sArg, R.sHole); if (length(d) < R.sHole) { let v = sip(&p, -p.b.x, r * 2u, -rush(t, 3u), ut, 1.0); if (v > 0.0) { let Q = regs[t]; p.a = vec4f(Q.L - v * S.dt * rnd(), d * min(1.0, 0.99 * Q.r1 / R.sHole), 0.0); p.b.x = -v; r = t; ok = true; } } } }
        else if (R.sType == 6u) { { let Q = regs[R.sTgt]; p.a = vec4f(R.sHole + p.a.y, select(-1.0, 1.0, R.sArg < 256u) * (sqrt(max(Q.r0 * Q.r0 - p.a.z * p.a.z, 0.0)) - over - 2e-4), p.a.z, 0.0); p.b = vec4f(p.b.y, -select(-1.0, 1.0, R.sArg < 256u) * abs(p.b.x), p.b.z, p.b.w); r = R.sTgt; ok = true; } }
        if (!ok) { p.a.x = over; p.b.x = abs(p.b.x); }
      }
    }
    if (r == DEAD) { p.a.w = bitcast<f32>(DEAD); parts[i] = p; return; }
    if (gS > 0u) { shove(&p, r != r0, ut, um); }
    if (hit && rnd() < aw) {                              // 壁との熱のやりとり (速さと内部エネルギーを壁温側へ)
      let T = max(ut, 100.0); let e0 = 0.5 * dot(p.b.xyz, p.b.xyz) + p.b.w; p.b = vec4f(p.b.xyz * sqrt(Tw / max(T, Tw * 0.5)), eint(Tw)); if (r < 64u && !(R.kind == 0u && r >= S.iX && r < S.iX + S.ncyl && p.a.x < -R.lp)) { atomicAdd(&M.qw[r], i32((e0 - 0.5 * dot(p.b.xyz, p.b.xyz) - p.b.w) / 256.0)); }
    }
  }
  let v2 = dot(p.b.xyz, p.b.xyz); if (v2 > 2.5e7) { p.b = vec4f(p.b.xyz * 5000.0 / sqrt(v2), p.b.w); } p.b.w = clamp(p.b.w, 1e3, 8e6);
  if (sp == FLAME && regs[r].kind != 1u) { sp = OLD; } p.a.w = bitcast<f32>(r | (sp << 8u) | (u32(min(clamp(Y, 0.0, 1.0) * YS + rnd(), YS)) << 10u)); parts[i] = p; // 端数は確率で丸める (切り捨てると、刻むたびに燃料が少しずつ消え、筒に入るまでに1割ほど減る)
  // セル番号 (格子は毎回ずらしてガリレイ不変にする)
  if (drop(r, sp, Y)) { cidx[i] = 0xffffffffu; atomicAdd(&M.ea[S.ring * 128u + 127u], 1u); return; }
  let R = regs[r]; rs = pcg(S.seed ^ 0x9e3779b9u); let sh = vec3f(rnd(), rnd(), rnd()) - 0.5; let nl = f32(R.nl); var g: vec3f;
  if (R.kind == 1u) { g = cylG(p.a.xyz, R.r0, M.ch[r]); } else { g = vec3f(p.a.yz / max(R.r0, R.r1) * 0.5 + 0.5, p.a.x / R.L); }
  let k = vec3u(clamp(g * vec3f(nl, nl, f32(R.ns)) + sh, vec3f(0.0), vec3f(nl, nl, f32(R.ns)) - 0.01)); let c = R.c0 + (k.z * R.nl + k.y) * R.nl + k.x; cidx[i] = c;
  atomicAdd(&acc[c].n, 1); let m = vec3i(round(p.b.xyz * VS)); atomicAdd(&acc[c].x, m.x); atomicAdd(&acc[c].y, m.y); atomicAdd(&acc[c].z, m.z);
  atomicAdd(&acc[c].k, i32(round(0.5 * dot(p.b.xyz, p.b.xyz) * ES))); atomicAdd(&acc[c].e, i32(round(p.b.w * ES))); if (sp == FRESH) { if (Y > 0.0) { atomicAdd(&acc[c].f, i32(round(Y * 16384.0))); } } else { atomicAdd(&acc[c].g, select(65536, 1, sp == FLAME)); }
}
`;

/** 区画 r の位置 x での管の半径 m (シェーダーの radius と同じ) */
function regionR(R, x) { const st = (a, b) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); }, d = R.r1 - R.r0, l = R.lp || 0; if (R.sType === 5 && l < 0) return x < -l ? R.r0 : R.r1; return R.r0 + d * (l > 0 ? st(R.L - l - 0.02, R.L - l) : l < 0 ? st(-l, 0.02 - l) : x / R.L); }
/** 性能計算の状態 s (physics.js の snap) を、粒の区画 r の位置 x [m] で読む: 圧力、温度、流速、既燃ガスと燃料の割合。Core の1次元の管と、layout.js の区画の対応を決める */
function flowAt(G, s, r, x) {
  const R = G.regions[r], N = G.N, area = Math.PI * regionR(R, x) ** 2, still = (v, md) => ({ ...v, u: md ? md * 287.5 * v.T / (v.p * area) : 0 });
  const on = (q, y) => { const n = q.p.length, z = Math.min(n - 1, Math.max(0, y / q.L * n - 0.5)), i = Math.min(n - 2, Math.floor(z)), f = z - i, g = a => a[i] + (a[i + 1] - a[i]) * f; return { p: g(q.p), T: g(q.T), u: g(q.u), yb: g(q.yb), yf: g(q.yf), Tw: g(q.Tw) }; };
  if (r < N) return s.cyl[r];
  if (r >= G.iR && r < G.iR + N) { const i = r - G.iR, f = s.fun[i]; return f && x < f.L ? on(f, x) : on(s.pin[i], x - (f ? f.L : 0)); }
  if (r < G.iR && r >= G.iP) return still(s.pls[r - G.iP]);
  if (r < G.iP && r >= G.iB) { const b = r - G.iB, n = s.pls.length; return x < R.thr ? still(s.src, s.mThr / n) : still(s.pls[b], s.mThr / n); }
  if (r < G.iX + N) return on(s.pex[r - G.iX], x);
  if (G.iJ >= 0 && r < G.iSec) return still(s.jun[r - G.iJ], s.sec[r - G.iJ].u[0] * s.sec[r - G.iJ].p[0] / (287.5 * s.sec[r - G.iJ].T[0]) * area * (G.regions[G.iSec].r0 ** 2 / regionR(R, x) ** 2));
  if (r < G.iC) return on(s.sec[r - G.iSec], x);
  if (r === G.iC) return still(s.col, s.mOut);
  if (r === G.iM) return R.thr && x < R.thr ? still(s.col, s.mOut) : on(s.main, x);
  if (r === G.iM + 1) return on(s.main, G.regions[G.iM].L + x);
  const k = r - G.iM - 2; return k < s.sil.length ? still(s.sil[k]) : still({ ...s.sil[s.sil.length - 1], p: s.pa || 101325 }, s.mOut);
}
class GrainGas {
  constructor(dev, G, target) {
    this.dev = dev; this.G = G; const U = GPUBufferUsage, R = G.regions, N = R.length;
    // 1粒の質量は、初期状態の総質量が目標粒数になるように決める
    const mass = R.map(r => 101325 * r.V / 287.5 / r.T); this.mg = mass.reduce((a, b) => a + b, 0) / target; this.target = target; this.n = Math.ceil(Math.max(target * (G.over || 1.7), 1.15 * R.reduce((a, r) => a + 101325 * r.V / 287.5 / (r.kind ? 330 : 298), 0) / this.mg)); // 始動や燃料カットのあとは排気管まで冷えた濃い空気で満ちるので、その分の粒も用意する
    const data = new ArrayBuffer(this.n * 32), f = new Float32Array(data), u = new Uint32Array(data), gs = () => Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random()); let k = 0;
    R.forEach((r, ri) => { const c = Math.round(mass[ri] / this.mg), h = r.kind ? r.V / (Math.PI * r.r0 ** 2) : 0, s = Math.sqrt(287.5 * r.T), e = (690 - 431.25) * r.T + 0.14 * r.T * r.T; for (let i = 0; i < c && k < this.n; i++, k++) { const x = Math.random(), q = (r.kind ? r.r0 : r.r0 + (r.r1 - r.r0) * x) * Math.sqrt(Math.random()), t = 2 * Math.PI * Math.random(), a = q * Math.cos(t), b = q * Math.sin(t), o = k * 8; if (r.kind) { f[o] = a; f[o + 1] = b; f[o + 2] = x * h; } else { f[o] = x * r.L; f[o + 1] = a; f[o + 2] = b; } u[o + 3] = ri | r.sp << 8 | (r.kind || (ri >= (G.wet ? G.iP : G.iR) && ri < G.iR + G.N) ? 66000 << 10 : 0); f[o + 4] = s * gs(); f[o + 5] = s * gs(); f[o + 6] = s * gs(); f[o + 7] = e; } });
    const dead0 = this.n - k, k0 = k; for (; k < this.n; k++) u[k * 8 + 3] = 255;
    const mk = (size, usage, src) => { const b = dev.createBuffer({ size, usage: usage | U.COPY_DST }); if (src) dev.queue.writeBuffer(b, 0, src); return b; };
    this.parts = mk(this.n * 32, U.STORAGE | U.COPY_SRC, data);
    this.view = mk(this.n * 32, U.STORAGE, data);             // 表示用の写し。粒の位相がクランクと合っているときだけ更新する
    const rb = GrainGas.regs(R);
    this.regs = mk(N * 80, U.STORAGE, rb); this.meta = mk(META.size * 4, U.STORAGE | U.COPY_SRC, (() => { const b = new ArrayBuffer(META.size * 4), u = new Uint32Array(b), f = new Float32Array(b); u[0] = dead0; u[META.ea + 128 * 2 + 127] = k0; /* 最初の刻みが読むのは3番目の控えだけ。ほかに入れると二重に数えて、待機中の粒が一度に出てしまう */ f.fill(101325 / (this.mg * 287.5), META.ep, META.ep + 128); f.fill(700, META.tw, META.tw + 64); f.set([0, 101325 / (this.mg * 287.5), 1, 0, 0.3, 0.3, 1, 1], META.es); f[META.ck + 7] = 20e5; for (let i = 0; i < 16; i++) { f.set([0, 0, 0, 1.4], META.ec + i * 16); f.set([0, 0, 1, 1], META.ec + i * 16 + 4); } return b; })());
    this.acc = mk(G.cells * 32, U.STORAGE); this.cells = mk(G.cells * 48, U.STORAGE); this.count = 0; this.cidx = mk(this.n * 4, U.STORAGE);
    this.logW = 1 + 12 * G.N; this.logN = 0; this.log = mk(LOG_N * this.logW * 4, U.STORAGE | U.COPY_SRC); this.stride = 1024; this.maxSub = 128; this.ubuf = new ArrayBuffer(this.stride * this.maxSub); this.uni = mk(this.stride * this.maxSub, U.UNIFORM);
    this.every = 12; this.logAt = META.snap * 4 * Math.ceil(this.maxSub / this.every); this.read = dev.createBuffer({ size: this.logAt + LOG_N * this.logW * 4, usage: U.MAP_READ | U.COPY_DST }); this.busy = false; this.seed = 1; this.time = 0;
    const mod = dev.createShaderModule({ code: GAS_WGSL.replace('/*PLUG*/0.0, 0.0,', `${(G.plug[0] / 1e3).toFixed(4)}, ${(G.plug[1] / 1e3).toFixed(4)},`) }), C = GPUShaderStage.COMPUTE, st = 'storage';
    const bgl = dev.createBindGroupLayout({ entries: [{ binding: 0, visibility: C, buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: 992 } }, ...[st, 'read-only-storage', st, st, st, st].map((type, i) => ({ binding: i + 1, visibility: C, buffer: { type } })), { binding: 7, visibility: C, buffer: { type: st } }] });
    const layout = dev.createPipelineLayout({ bindGroupLayouts: [bgl] }), pl = e => dev.createComputePipeline({ layout, compute: { module: mod, entryPoint: e } });
    this.pl = [pl('tick'), pl('average'), pl('crank'), pl('valves')];
    this.bg = dev.createBindGroup({ layout: bgl, entries: [{ binding: 0, resource: { buffer: this.uni, size: 992 } }, ...[this.parts, this.regs, this.acc, this.cidx, this.meta, this.cells].map((buffer, i) => ({ binding: i + 1, resource: { buffer } })), { binding: 7, resource: { buffer: this.log } }] });
  }
  /** 性能計算の瞬間の状態 s を、粒の配置と GPU の状態に写す。管は位置ごとの圧力、温度、流れの速さ、成分を、筒内は未燃と既燃のガス、炎の広がり、乱れを合わせるので、写した直後からクランクを自力で回せる。
   *  geo: 部品の寸法 (Engine)、old: いまの ECU の学習値。戻り値は管壁の温度 */
  fill(s, geo, old) {
    const G = this.G, R = G.regions, mg = this.mg, pu = mg * 287.5, data = new ArrayBuffer(this.n * 32), f = new Float32Array(data), u = new Uint32Array(data), M = new ArrayBuffer(META.size * 4), F = new Float32Array(M), U = new Uint32Array(M), YS = 1048575, two = 2 * Math.PI, thin = y => 1 - 0.7287 * Math.min(1, Math.max(0, y)), gs = () => Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(two * Math.random()), e = T => (690 - 431.25) * T + 0.14 * T * T; let k = 0;
    const put = (r, x, y, z, sp, Y, T, ux, uy, uz) => { if (k >= this.n) return; const o = k++ * 8, c = Math.sqrt(287.5 * T); f[o] = x; f[o + 1] = y; f[o + 2] = z; u[o + 3] = (r | sp << 8 | Math.round(Math.min(1, Math.max(0, Y)) * YS) << 10) >>> 0; f[o + 4] = ux + c * gs(); f[o + 5] = uy + c * gs(); f[o + 6] = uz + c * gs(); f[o + 7] = e(T); };
    // 吸気管に噴いた燃料は、性能計算では一部 (35 %) が壁の膜に残り、1サイクルを通して少しずつ蒸発する。粒には膜がなく、噴いた分は全部気体になる。前に吸気弁が閉じてから噴いた分の 35 % を足し、その間に膜から出てきた分を引く (高回転では、噴射が弁の閉じたあとまで続く)。
    const fuelK = s.cyl.map((c, i) => { const P = geo.P, F = c.fuel; if (P.fuel === 'carb' || P.fuel === 'di' || !(F > 0)) return 1; const ivc = Math.min(700, 540 + P.ivc - s.vvt), t = (s.th + geo.cyl[i].off - ivc + 1440) % 720, D = Math.min(720, F / (P.injFlow / 60e6 * 745) * s.w * 180 / Math.PI), t0 = (P.injStart - ivc + 720) % 720, J = (Math.min(t, Math.max(0, t0 + D - 720)) + Math.min(D, Math.max(0, t - t0))) / D, more = 0.35 * F * (J - t / 720), L = R[G.iR + i].L; let m = 0; for (let j = 0; j < 60; j++) { const x = (j + 0.5) / 60 * L, z = flowAt(G, s, G.iR + i, x); m += z.p / (287.5 * thin(z.yf) * z.T) * z.yf * Math.PI * regionR(R[G.iR + i], x) ** 2 * L / 60; } return m > 0.05 * F ? Math.min(3, Math.max(0.3, 1 + more / m)) : 1; });
    const ring = 2 * 128, tw = new Float32Array(64).fill(700); // 最初の刻みが「前の刻み」として読む控え
    R.forEach((q, r) => {
      if (q.kind) { // 筒内
        const c = s.cyl[r], sv = G.sv, Vs = sv ? sv.V : 0, h = (c.V - Vs) / geo.Ap, n = Math.round(c.p * c.V / (pu * thin(c.yf) * c.T)), a = (s.th + geo.cyl[r].off) % 720, arm = (geo.volume((a + 0.5) % 720, r) - geo.volume((a + 719.5) % 720, r)) / geo.Ap * 180 / Math.PI, vp = arm * s.w;
        const Y0 = c.phi / (14.7 + c.phi), Y1 = Math.max(0, Y0 - (1 - Y0) / 14.7), nOld = Math.round(n * Math.min(1, c.xr)), nf = n - nOld, nFl = Math.round(nf * Math.min(1, c.xb)), spk = [G.plug[0] / 1e3, G.plug[1] / 1e3]; let Tu = c.xb > 0 ? c.Tu : c.T, Tb = c.xb > 0 ? c.Tb : c.T; const lift = c.T * n / Math.max(1, (n - nFl) * Tu + nFl * Tb); Tu *= lift; Tb *= lift; // 平均の温度 (圧力) を合わせる
        const spot = () => { if (sv && Math.random() * c.V < Vs) for (let j = 0; j < 200; j++) { const x = -Math.random() * sv.x0 / 1e3, y = (2 * Math.random() - 1) * sv.yw / 1e3; if (Math.hypot(x, y) > q.r0) return [x, y, Math.random() * sv.H / 1e3]; } const d = q.r0 * Math.sqrt(Math.random()), t = two * Math.random(); return [d * Math.cos(t), d * Math.sin(t), Math.random() * h]; }, far = z => Math.hypot(z[0] - spk[0], z[1] - spk[1], z[2]);
        const vb = nFl * Tb / Math.max(1, nFl * Tb + (n - nFl) * Tu), D = nFl ? Array.from({ length: 600 }, () => far(spot())).sort((x, y) => x - y) : null, rb = D ? D[Math.min(599, Math.floor(vb * 600))] : 0; // 燃えたガスは、点火プラグを中心とする球の中に置く
        for (let i = 0; i < n; i++) { const fl = i < nFl; let z = spot(); if (D && vb < 0.995) for (let j = 0; j < 60 && far(z) <= rb !== fl; j++) z = spot(); put(r, ...z, fl ? 3 : i < nFl + nOld ? 2 : 0, fl ? Y1 : i < nFl + nOld ? 0 : Y0, fl ? Tb : Tu, 0, 0, vp * z[2] / Math.max(h, 1e-4)); }
        F[META.ep + r * 2] = c.p / pu; F[META.ep + r * 2 + 1] = n; U[META.ea + ring + r * 2] = c.p / pu * c.V / 16; U[META.ea + ring + r * 2 + 1] = U[META.en + ring + r * 2] = U[META.en + ring + r * 2 + 1] = n; { const y = META.cy + 128 + r * 4; U[y] = ((nf - nFl) * Y0) * 4096; U[y + 1] = nOld; U[y + 2] = nFl; }
        F.set([0, c.fuel / mg, 0, 1.4, c.spark - geo.tdc[r], c.ret, 0, c.on || c.xb <= 0 ? 1 : 0, 0, c.on ? 1 : 0, 0, 0, Number.isFinite(c.lam) ? c.lam : 1, c.air / mg, 0, Math.abs(G.itb ? c.m : s.mThr / Math.max(1, G.nB))], META.ec + r * 16); F[META.ec + r * 16] = c.inj / mg;
        F.set([c.kI, c.p / pu, Tu, Tu], META.kI + r * 4); F.set([c.K, c.k, c.xe, Math.min(1, c.xb)], META.kt + r * 4); F.set([c.J || 0, c.vr || 0], META.vw + r * 2); F.set([c.rf, 0, Math.sqrt(2 * c.k / 3), 0], META.kb + r * 4); F.set([c.ref.p, c.ref.V, c.ref.T, c.vi[0] > 0 || c.ve[0] > 0 ? 0 : 1], META.wr + r * 4); F.set(c.vi, META.va + r * 32); F.set(c.ve, META.va + r * 32 + 16); return;
      }
      const m = Math.max(24, 4 * q.ns), dx = q.L / m; let Tw = 0; for (let j = 0; j < m; j++) { // 管: 細い輪切りごとに、その場所の密度の分だけ粒を置く
        const z = { ...flowAt(G, s, r, (j + 0.5) * dx) }; const port = r >= G.iR && r < G.iR + G.N && geo.P.fuel !== 'carb' && geo.P.fuel !== 'di'; if (r >= G.iR && r < G.iR + G.N) z.yf *= fuelK[r - G.iR]; const rad = regionR(q, (j + 0.5) * dx), n = Math.floor(z.p * Math.PI * rad * rad * dx / (pu * thin(z.yf) * z.T) + Math.random()), Y = Math.min(z.yb > 0.5 ? 0.1 : 0.9, z.yf / Math.max(1 - z.yb, 1e-3)), l = Math.min(3, j * 4 / m | 0) + r * 4; Tw += (z.Tw || z.T) / m;
        for (let i = 0; i < n; i++) { const d = rad * 0.99 * Math.sqrt(Math.random()), t = two * Math.random(); const old = Math.random() < z.yb, wet = port && Math.random() < z.yf; if (wet) put(r, (j + Math.random()) * dx, d * Math.cos(t), d * Math.sin(t), 0, 1, z.T, z.u, 0, 0); else put(r, (j + Math.random()) * dx, d * Math.cos(t), d * Math.sin(t), old ? 2 : 0, old || port ? 0 : Y, z.T, z.u, 0, 0); } // 吸気管の燃料は液滴の粒にする
        if (r < 64) for (const a of [META.us, META.uf]) { F[a + l * 2] += n * z.u; F[a + l * 2 + 1] += n; }
      }
      if (r < 64) tw[r] = Tw; for (const b of [0, 1]) { const x = b ? q.L * (1 - 1 / q.ns) : q.L / q.ns, z = flowAt(G, s, r, x), rad = b ? q.r1 : q.r0, i = r * 2 + b, N = z.p / pu * Math.PI * rad * rad * 2 * q.L / q.ns; F[META.ep + i] = z.p / pu; U[META.ea + ring + i] = N / 16; U[META.en + ring + i] = N / z.T; }
    });
    this.lost = k >= this.n; U[0] = this.n - k; U[META.ea + ring + 127] = k; for (let i = k; i < this.n; i++) u[i * 8 + 3] = 255;
    const o = old || {}, t = s.tb; F.set([0, s.map / pu, o.kM || 1, s.vvt, s.iscI, s.isc, o.o2 || s.o2, 1, s.maf || 0, s.maf || 0], META.es); F[META.ck + 7] = s.pmax; F.set([s.vvt, s.vvtE], META.cm);
    const q = this.dev.queue; q.writeBuffer(this.parts, 0, data); q.writeBuffer(this.meta, 0, M); q.writeBuffer(this.cells, 0, new Uint8Array(G.cells * 48)); this.count = 0; this.kn0 = this.qw0 = null; this.gen = (this.gen || 0) + 1; return tw; // cells: 置き直す前の平均の速さで衝突させない
  }
  static regs(R) {
    const rb = new ArrayBuffer(R.length * 80), rf = new Float32Array(rb), ru = new Uint32Array(rb);
    R.forEach((r, i) => { const o = i * 20; ru.set([r.kind, r.c0, r.ns, r.nl], o); rf.set([r.L, r.r0, r.r1, r.thr || 0], o + 4); ru.set([r.sType || 0, r.sTgt || 0, r.sArg || 0, r.eType || 0, r.eTgt || 0, r.eArg || 0], o + 8); rf.set([r.sHole || 0, r.eHole || 0, r.lp || 0, r.ky || 0, r.kz || 0, r.fs || 0], o + 14); }); return rb;
  }
  /** 寸法だけを変える。粒はそのままで、はみ出した分は壁での反射と隣の区画への移動で納まる */
  morph(G) { this.G = G; this.dev.queue.writeBuffer(this.regs, 0, GrainGas.regs(G.regions)); }
  /** steps: 各サブステップの境界条件 {dt, th 見込みの角度, thr, src 吸い込む空気 [圧力, 温度], inj[], tc[], ecu, ck}、parts: 動弁とターボの部品の値 */
  run(enc, steps, P, parts) {
    const G = this.G, rho = 101325 / (287.5 * 298) * Math.sqrt(287.5 * 298 / (2 * Math.PI)), n = Math.min(steps.length, this.maxSub), u53 = []; if (!n) return; for (const s of steps) { if (s.start) this.ecuStart(s.start); if (s.seed) this.seedState(s.seed); } this.dev.queue.writeBuffer(this.meta, META.vp * 4, parts);
    for (let j = 0; j < n; j++) {
      const s = steps[j], f = new Float32Array(this.ubuf, j * this.stride, 248), u = new Uint32Array(this.ubuf, j * this.stride, 120), fl = s.dt * rho * Math.PI / this.mg, b = s.src;
      f[0] = s.dt; u[1] = this.seed++; u[2] = this.n; u[3] = G.N; f[4] = s.lat; f[5] = G.open ? 0 : fl * G.inHole ** 2; f[6] = fl * G.outR ** 2; f[7] = G.xv / 1e3; f[8] = P.ivD / 2e3; f[9] = P.evD / 2e3; u[10] = G.iR; u[11] = G.iP; u[12] = G.iB; u[13] = G.last; u[14] = G.iX; f[15] = s.Tl;
      f[16] = 101325 / (this.mg * 287.5); u[17] = u53[j] = this.count++ % 3; u[18] = G.cells; f[19] = (P.head === 'DOHC5' ? -1 : 1) * G.zv / 1e3; f[20] = b[0] / (this.mg * 287.5); f[21] = b[1]; STEP_ARR.forEach((k, i) => { const a = s[k]; for (let c = 0; c < G.N; c++) f[24 + i * 16 + c] = k === 'inj' ? a[c] * s.dt / this.mg : a[c]; }); f[120] = G.open ? fl * G.regions[G.iR].r0 ** 2 : 0; f[121] = P.fuel === 'carb' ? (G.itb ? 2 : 1) : P.fuel === 'di' ? 3 : 0; if (s.film) { f[121] = 0; f[122] = 1; } else f[122] = 0; f[123] = s.Tw; { const v = G.sv; f.set(v ? [v.x0 / 1e3, v.yw / 1e3, v.H / 1e3, v.V, v.xp / 1e3, v.yi / 1e3, v.ye / 1e3, 0] : [0, 0, 0, 0, 0, 0, 0, 0], 124); } for (let c = 0; c < 16; c++) f[132 + c] = s.gk ? s.gk[c] || 0 : 0; f.set(s.ecu, 148); f.set(s.ck, 208); f[148] = this.logN < LOG_N ? this.logN++ : -1; f[149] = G.iM; f[131] = s.hs || 10; f.fill(0, 236, 244); if (G.cat) f.set([G.cat.x0, G.cat.x1, G.cat.lam, 0.5 * G.cat.z / G.cat.L, 3 * 1.33 / 0.7 / G.cat.dh * G.cat.ga / (Math.PI * G.regions[G.iM].r0 ** 2)], 236); { const [pa, ta] = CORE.setAir(P); f[244] = pa / (this.mg * 287.5); f[245] = pa; f[246] = ta; f[247] = s.vk || 0; } f[241] = s.oxM || 0; f[242] = s.oxOn || 0; f[243] = s.la || 0; f[229] = this.mg; f[155] *= s.dt / this.mg; this.time += s.dt;
    }
    this.dev.queue.writeBuffer(this.uni, 0, this.ubuf, 0, n * this.stride);
    const want = !this.busy, at = [];
    let p = enc.beginComputePass(), k = 0; const a = Math.ceil(this.n / 64), b = Math.ceil(G.cells / 64);
    for (let j = 0; j < n; j++) { p.setBindGroup(0, this.bg, [j * this.stride]); p.setPipeline(this.pl[2]); p.dispatchWorkgroups(1); p.setPipeline(this.pl[3]); p.dispatchWorkgroups(1); p.setPipeline(this.pl[0]); p.dispatchWorkgroups(a); p.setPipeline(this.pl[1]); p.dispatchWorkgroups(b);
      if (want && ((j + 1) % this.every === 0 || j === n - 1)) { p.end(); enc.copyBufferToBuffer(this.meta, 0, this.read, META.snap * 4 * k++, META.snap * 4); at.push(Object.assign(steps[j], { ring: u53[j], G })); p = j < n - 1 ? enc.beginComputePass() : null; } } // every 刻みごとに圧力を控える
    if (p) p.end();
    if (want) { enc.copyBufferToBuffer(this.log, 0, this.read, this.logAt, this.logN * this.logW * 4); at.logN = this.logN; at.gen = this.gen; this.logN = 0; this.busy = true; this.pending = at; }
  }
  /** ECU のマップを書き込む (点火時期などを書き換えるたびに) */
  /** maf: エアフロの上限 kg/s (0 なら吸気圧で見積もる)。エアフロのとき ve には、純正のマップとの比を渡す */
  maps(ve, ign, lam, vvt, maf = 0) { this.dev.queue.writeBuffer(this.meta, (META.es + 10) * 4, new Float32Array([maf])); this.dev.queue.writeBuffer(this.meta, META.mp * 4, new Float32Array([...ve, ...ign, ...lam, ...vvt])); }
  /** 始動: アイドル弁を開き、始動増量から始める。kg: 最初の噴射量 */
  ecuStart(kg) { const q = this.dev.queue; q.writeBuffer(this.meta, (META.es + 4) * 4, new Float32Array([0.5, 0.5, 1])); for (let i = 0; i < 16; i++) q.writeBuffer(this.meta, (META.ec + i * 16) * 4, new Float32Array([0, kg / this.mg, 0, 1.4, 0, 0, 1, 1])); }
  /** 性能計算から借りた初めの状態。c: カム [進角, 遅角]、tb: ターボの状態、trap: 1気筒が吸った空気 kg */
  seedState(o) { const q = this.dev.queue; q.writeBuffer(this.meta, META.cm * 4, new Float32Array(o.cm)); if (o.tb) q.writeBuffer(this.meta, META.tb * 4, new Float32Array(o.tb)); if (o.trap) for (let i = 0; i < 16; i++) q.writeBuffer(this.meta, (META.ec + i * 16 + 13) * 4, new Float32Array([o.trap / this.mg])); }
  /** 管壁の温度 K を渡す */
  walls(T) { this.dev.queue.writeBuffer(this.meta, META.tw * 4, T); }
  show(enc) { enc.copyBufferToBuffer(this.parts, 0, this.view, 0, this.n * 32); }
  /** 送信後に呼ぶ。筒内圧 [Pa] と質量 [kg] の測定値を cb に渡す */
  collect(cb) {
    if (!this.pending) return; const at = this.pending; this.pending = null;
    this.read.mapAsync(GPUMapMode.READ).then(() => { const b = this.read.getMappedRange().slice(0), u = new Uint32Array(b), f = new Float32Array(b); this.read.unmap(); this.busy = false; if (at.gen !== this.gen) return; /* 粒を置き直す前の答え */ if (this.onValves) this.onValves(new Float32Array(b, this.logAt, at.logN * this.logW), this.logW); at.forEach((s, k) => { const o = k * META.snap, mg = this.mg, G = this.G, ep = (r, e) => f[o + META.ep + r * 2 + e] * mg * 287.5; if (s.G !== G) { this.kn0 = this.qw0 = null; } s.th = f[o + META.ck];
      const M = Array.from({ length: G.N }, (_, i) => { // 筒内: 粒の数、圧力、燃料、残留ガス、炎の粒
        const n = f[o + META.ep + 1 + i * 2], y = o + META.cy + s.ring * 64 + i * 4, fu = u[y] / 4096, old = u[y + 1], fl = u[y + 2], kn = u[o + META.kn + i], V = f[o + META.ch + i] * this.Ap + (G.sv ? G.sv.V : 0), p = ep(i, 0);
        return { n, m: n * mg, p, T: n ? p * V / (n * mg * 287.5) : 300, fuel: fu * mg, air: Math.max(0, n - old - fl - fu) * mg, xr: n ? old / n : 0, xb: n - old > 0 ? fl / (n - old) : 0, kn: ((kn - (this.kn0 ? this.kn0[i] : kn)) >>> 0) / Math.max(1, n), kI: f[o + META.kI + i * 4], Tu: f[o + META.kI + i * 4 + 3] }; });
      const map = G.itb ? M.reduce((x, _, i) => x + ep(G.iR + i, 1), 0) / G.N : Array.from({ length: G.nB }, (_, b) => ep(G.iP + b, 0) + ep(G.iP + b, 1)).reduce((x, y) => x + y, 0) / 2 / G.nB; { const e = o + META.es, c = o + META.ec; M.forEach((x, i) => { const k = c + i * 16; Object.assign(x, { need: f[k + 1] * mg, spark: f[k + 4], ret: f[k + 5], fire: f[k + 7] > 0, inj: f[k + 10] * mg / s.dt, lam: f[k + 12], trap: f[k + 13] * mg }); }); M.ecu = { cut: f[e] > 0, map: f[e + 1] * mg * 287.5, kM: f[e + 2], vvt: f[e + 3], isc: f[e + 5], o2: f[e + 6], maf: f[e + 8] }; M.ck = f.subarray(o + META.ck, o + META.ck + 32); M.cm = f.subarray(o + META.cm, o + META.cm + 16); M.tb = f.subarray(o + META.tb, o + META.tb + 32); } cb(s, M, map, [ep(G.iM, 0), ep(G.iM, 1)]);
      this.kn0 = u.slice(o + META.kn, o + META.kn + 16); const q = u.slice(o + META.qw, o + META.qw + 64);
      if (this.qw0 && this.onHeat) { const x = G.iX * 2 + s.ring * 128, n = u[o + META.en + x], t = u[o + META.ea + x]; this.onHeat(Array.from(q, (v, i) => ((v - this.qw0[i]) | 0) * 256 * mg), n ? t * 16 / n : 0, s); } this.qw0 = q; }); }, () => { this.busy = false; });
  }
  destroy() { for (const b of [this.parts, this.view, this.regs, this.meta, this.acc, this.cells, this.cidx, this.uni, this.read, this.log]) b.destroy(); }
}
