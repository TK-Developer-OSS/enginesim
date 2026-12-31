'use strict';
const $ = id => document.getElementById(id), Core = engineCoreFactory(), D = Core.DEFAULTS, KGF = 9.80665, PS = 735.49875;
const FIN = [['cast', '鋳物地肌'], ['prod', 'プロダクション'], ['paper', 'ペーパー仕上げ'], ['mirror', '鏡面']], CONTROLS = [
  ['運転条件', true, [['throttle', 'スロットル開度', 0, 100, 1, '%'], ['load', '走行負荷 (1.6 = 平地)', 0, 4, 0.05, '倍'], ['tamb', '外気温', -20, 45, 1, '℃'], ['alt', '標高 (気圧が決まる)', 0, 3000, 10, 'm'], ['rpm100', '直結ギヤの 100 km/h での回転', 0, 6000, 10, 'rpm'], ['ign', '点火方式', [['direct', 'ダイレクトイグニッション'], ['dist', 'デスビ (トランジスタ式)'], ['cdi', 'CDI'], ['points1', 'ポイント式 シングル'], ['points2', 'ポイント式 ツイン']]], ['octane', '燃料オクタン価', 80, 120, 1, ''], ['combustion', '点火・燃料', [['1', 'あり'], ['0', 'なし (空回し)']]]]],
  ['ECU', true, [['ecu', 'ECU', [['normal', 'ノーマル (純正のまま)'], ['sub', 'サブコン (純正に割り込んで補正)'], ['racing', 'レーシング (全項目を設定)']]], ['fuelMap', '燃料マップ', [['1', '1 純正'], ['2', '2'], ['3', '3'], ['4', '4'], ['5', '5 スポーツカム向け'], ['6', '6'], ['7', '7'], ['8', '8'], ['9', '9'], ['10', '10 レーシングカム向け']]], ['afs', '空気の量の測り方', [['map', '吸気圧センサー (バキュームセンサー)'], ['maf', 'エアフロ (ホットワイヤー式)']]], ['o2s', 'O2 センサー', [['1', 'あり (レーシングは広帯域式)'], ['0', 'なし (補正しない)']]], ['egt', '排気温センサー', [['1', 'あり'], ['0', 'なし']]], ['mafMax', 'エアフロが測れる上限', 60, 600, 5, 'g/s'], ['scFuel', '噴射量の補正', -30, 30, 1, '%'], ['scIgn', '点火時期の補正 (+ で進める)', -15, 15, 1, '°'], ['idleRpm', 'アイドル回転', 600, 3000, 50, 'rpm'], ['revLimit', 'レブリミット', 4000, 12500, 100, 'rpm'], ['autoSpark', '点火時期', [['1', 'マップどおり + ノック制御'], ['0', '手動']]], ['spark', '点火時期 (上死点前)', -10, 60, 1, '°'], ['learn', '走りながらマップを直す', [['1', 'する (λ と燃焼位置を見て学習)'], ['0', 'しない (マップのまま)']]], ['lambda', '高負荷で狙う λ', 0.7, 1.6, 0.01, '']]],
  ['スロットル・インジェクション', true, [['thrType', 'スロットル形式', [['single', 'シングル (1個)'], ['itb', '気筒別']]], ['shutter', 'スロットルの弁', [['butterfly', 'バタフライ'], ['slide', 'ギロチン (スライド)']]], ['sync', '同調の精度', [['0', '完璧'], ['1', '普通'], ['2', 'ずれている']]], ['thrD', 'スロットル径', 30, 130, 1, 'mm'], ['fnL', 'スロットルの手前の筒の長さ', 40, 250, 5, 'mm'], ['tank', 'サージタンクの有無', [['1', 'あり'], ['0', 'なし (各気筒が直接吸う)']]], ['air', 'エアクリーナー', [['normal', 'ノーマル (純正の箱と紙フィルター)'], ['sponge', 'スポンジ'], ['cone', '毒キノコ'], ['sport', 'スポーツ (純正の箱と低抵抗フィルター)'], ['funnel', 'ファンネル (フィルターなし)'], ['ram', 'インダクションボックス (前から導風・ラムエア)']]], ['ramV', 'ラムエアの想定車速 (レブリミットのとき)', 0, 300, 10, 'km/h'], ['fuel', '燃料の供給', [['efi', 'インジェクション (吸気管噴射)'], ['di', '直噴 (筒内に噴射)'], ['carb', 'キャブレター']]], ['diStart', '噴射開始 (燃焼上死点後)', 360, 660, 5, '°'], ['diP', '燃圧', 30, 350, 10, 'kgf/cm²'], ['carbN', 'キャブの数', [['single', 'シングル (1個)'], ['twin', 'ツイン (2個で半分ずつ)'], ['each', '気筒別']]], ['vent', 'ベンチュリー径', 18, 90, 1, 'mm'], ['mj', 'メインジェット', 60, 400, 2, '番'], ['sj', 'スロージェット', 30, 140, 1, '番'], ['injFlow', 'インジェクター流量', 120, 800, 10, 'cc/min'], ['injStart', '噴射開始 (燃焼上死点後)', 0, 700, 10, '°'], ['plenum', 'サージタンクの容量', 0.5, 20, 0.5, 'L'], ['inL', '吸気管長', 180, 800, 10, 'mm'], ['inD', '吸気管径', 28, 55, 1, 'mm']]],
  ['動弁系', false, [['head', '形式', [['SV', 'サイドバルブ (SV)'], ['OHV', 'OHV 2バルブ (プッシュロッド)'], ['SOHC', 'SOHC 2バルブ'], ['DOHC', 'DOHC 4バルブ (ツインカム)'], ['DOHC5', 'DOHC 5バルブ (吸気3・排気2)'], ['HIMECA', 'DOHC 4バルブ (狭角・カム間ギア駆動)']]], ['camDrive', 'カムの駆動', [['belt', 'ベルト'], ['chain', 'チェーン'], ['shaft', 'シャフト (傘歯車)'], ['gear', 'ギア']]], ['vvt', '可変バルブタイミング', [['0', 'なし'], ['1', '吸気カム'], ['2', '吸気・排気カム']]], ['vvtMax', '吸気カムの最大進角', 10, 60, 1, '°'], ['vvtLow', '2000 rpm での進角 (最大に対して)', 0, 100, 5, '%'], ['camAdv', 'カム軸の進角', -20, 20, 1, '°'], ['camAdvE', '排気カムの進角', -20, 20, 1, '°'], ['ivo', '吸気 開き (上死点前)', -30, 60, 1, '°'], ['ivc', '吸気 閉じ (下死点後)', 20, 95, 1, '°'], ['evo', '排気 開き (下死点前)', 20, 95, 1, '°'], ['evc', '排気 閉じ (上死点後)', -30, 60, 1, '°'], ['ivLift', '吸気リフト', 4, 15, 0.1, 'mm'], ['evLift', '排気リフト', 4, 15, 0.1, 'mm'], ['ivD', '吸気弁径', 20, 56, 0.5, 'mm'], ['evD', '排気弁径', 18, 48, 0.5, 'mm'], ['spring', 'バルブスプリング', 8, 60, 1, 'N/mm'], ['springPre', 'スプリング初荷重', 80, 500, 10, 'N'], ['valveMass', '動弁系の質量 (1弁あたり、鋼のとき)', 30, 250, 5, 'g'], ['springType', 'スプリングの形式', [['single', 'シングル'], ['dual', 'ダブル'], ['bee', 'ビーハイブ'], ['prog', '不等ピッチ']]], ['valveI', '吸気バルブの素材', [['steel', '耐熱鋼'], ['na', '中空・ナトリウム封入'], ['ti', 'チタン']]], ['valveE', '排気バルブの素材', [['steel', '耐熱鋼'], ['na', '中空・ナトリウム封入'], ['ti', 'チタン']]], ['valveLen', 'バルブの長さ', 85, 135, 1, 'mm'], ['valveHead', '傘の形', [['flat', 'フラット'], ['tulip', 'チューリップ'], ['back', '背面を絞った形 (バックカット)']]], ['seat', 'シートの仕上げ', [['a1', '1面カット'], ['a3', '3面カット'], ['a5', '5面カット'], ['rad', '曲面']]]]],
  ['ヘッド (圧縮比・ガスケット・ポート)', true, [['cr', '圧縮比', 4.5, 14, 0.1, ''], ['gasket', 'ヘッドガスケット', [['std', 'ノーマル (純正)'], ['metal', '強化メタル'], ['ring', 'ワイヤーリング入り']]], ['portK', '弁まわりの流れやすさ (1 = 標準)', 0.8, 1.2, 0.01, ''], ['vortex', 'ポートの渦の強さ (0 = 標準。吸気弁2本以上はタンブル、1本はスワール)', 0, 2.5, 0.1, ''], ['ipR', '吸気ポートの径 (吸気管の径に対して)', 65, 130, 1, '%'], ['ipL', '吸気ポートの長さ', 50, 160, 1, 'mm'], ['ipB', '吸気ポートの曲げ率 (径 ÷ 曲げ半径)', 0, 1.8, 0.01, ''], ['ipF', '吸気ポートの内壁仕上げ', FIN], ['epR', '排気ポートの径 (枝管の径に対して)', 65, 130, 1, '%'], ['epL', '排気ポートの長さ', 40, 150, 1, 'mm'], ['epB', '排気ポートの曲げ率 (径 ÷ 曲げ半径)', 0, 1.8, 0.01, ''], ['epF', '排気ポートの内壁仕上げ', FIN]]],
  ['エキマニ', true, [['exType', '集合方式', [['4-1', '4-1'], ['4-2-1', '4-2-1 (1・4番 / 2・3番)']]], ['exL', '枝管の長さ', 200, 1000, 10, 'mm'], ['exD', '枝管の径', 28, 55, 1, 'mm'], ['exUneven', '不等長の度合い', 0, 40, 1, '%'], ['secL', '二次集合管の長さ', 100, 800, 10, 'mm'], ['secD', '二次集合管の径', 32, 80, 1, 'mm']]],
  ['触媒・フロントパイプ・リアピース・サイレンサー', true, [['cat', '触媒', [['0', 'なし (直管)'], ['1', 'あり (純正 400 セル)'], ['2', 'スポーツ (低抵抗 200 セル)']]], ['catV', '触媒の容積', 0.4, 4, 0.1, 'L'], ['fpL', 'フロントパイプ長', 400, 2000, 50, 'mm'], ['fpD', 'フロントパイプ径', 35, 110, 1, 'mm'], ['rpL', 'リアピース長', 300, 2000, 50, 'mm'], ['rpD', 'リアピース径', 35, 110, 1, 'mm'], ['silN', 'サイレンサー', [['0', 'なし (直管)'], ['1', '1室'], ['2', '隔壁式 2室'], ['3', '隔壁式 3室']]], ['silV', 'サイレンサー容積', 2, 60, 0.5, 'L'], ['tailD', 'サイレンサー内管・出口径', 25, 110, 1, 'mm']]],
  ['冷却・オイル', false, [['cool', '冷却方式', [['waterE', '水冷 電動ファン'], ['waterC', '水冷 クランクファン'], ['airF', '空冷 ファン冷却'], ['airN', '空冷 自然冷却']]], ['wind', '送風 (走行風の代わり)', 0, 200, 5, 'km/h'], ['oil', 'オイルの循環', [['wet', 'ノーマル (ウェットサンプ)'], ['dry', 'ドライサンプ']]], ['oilC', 'オイルクーラー', [['0', 'なし'], ['1', 'あり']]], ['latG', '横G (旋回)', 0, 2, 0.05, 'G']]],
  ['ターボ', false, [['turbo', 'ターボ', [['0', 'なし'], ['1', 'あり']]], ['boost', '過給圧の設定', 0.2, 2, 0.05, 'kgf/cm²'], ['turboD', 'コンプレッサーの羽根の外径', 40, 80, 1, 'mm'], ['turbA', 'タービンのノズル面積', 2, 14, 0.5, 'cm²'], ['icPos', 'インタークーラー', [['none', 'なし'], ['front', '前置き'], ['top', '上置き']]], ['icCool', 'インタークーラーの冷やし方', [['air', '空冷'], ['water', '水冷']]], ['icVol', 'インタークーラーの容量', [['3', '小 (3 L)'], ['5', '純正相当 (5 L)'], ['8', '大 (8 L)'], ['12', '特大 (12 L)']]]]],
  ['エンジン本体', false, [['arr', '気筒の並べ方', [['L1', '単気筒'], ['L3', '直列3気筒'], ['L4', '直列4気筒'], ['L6', '直列6気筒'], ['V6', 'V型6気筒 (60°)'], ['V8', 'V型8気筒 (90°・クロスプレーン)'], ['V8F', 'V型8気筒 (90°・フラットプレーン)'], ['V10', 'V型10気筒 (72°)'], ['V12', 'V型12気筒 (60°)'], ['F4', '水平対向4気筒'], ['F6', '水平対向6気筒'], ['H16', 'H型16気筒'], ['R7', '星形7気筒'], ['R9', '星形9気筒']]], ['block', 'ブロックの素材', [['iron', '鋳鉄'], ['al', 'アルミ鋳物 (鋳鉄ライナー)'], ['forged', '鍛造アルミ (めっき)']]], ['bore', 'ボア', 60, 105, 0.1, 'mm'], ['stroke', 'ストローク', 50, 110, 0.1, 'mm'], ['rod', '連桿比 (コンロッド長 ÷ クランク半径)', 2.6, 6, 0.01, ''], ['rings', 'ピストンリングと軸受', [['std', '標準'], ['low', '低フリクション (細いリング、樹脂コート)'], ['race', '競技用 (リング2本、細い軸受)']]], ['fw', 'フライホイールとクラッチ', [['std', '標準 (鋳鉄)'], ['light', '軽量 (クロモリ)'], ['ultra', '超軽量'], ['race', '競技用 (小径の多板クラッチ)']]], ['inertia', '回転部の慣性 (合計)', 0.02, 1, 0.005, 'kg·m²'], ['dx', '管のセル長', [['40', '40 mm (速い)'], ['25', '25 mm (標準)'], ['12', '12 mm (細かい)']]]]],
];
/** カムプロフィール。強いカムはバルブを追従させるためにスプリングも強くする */
const CAMKEYS = ['ivo', 'ivc', 'evo', 'evc', 'ivLift', 'evLift', 'spring', 'springPre'], cam = (...v) => Object.fromEntries(CAMKEYS.map((k, i) => [k, v[i]]));
const CAM_SETS = { sv: { eco: ['エコ', cam(4, 40, 42, 6, 7.2, 7, 20, 150)], sport: ['スポーツ', cam(16, 56, 56, 18, 9, 8.8, 30, 220)], race: ['レーシング', cam(26, 66, 66, 28, 10, 9.6, 40, 300)] }, ohv: { eco: ['エコ', cam(8, 46, 46, 10, 8, 7.8, 26, 240)], sport: ['スポーツ', cam(26, 66, 66, 26, 10.5, 10, 42, 400)], race: ['レーシング', cam(34, 76, 74, 34, 12.5, 12, 60, 600)] }, sohc: { eco: ['エコ', cam(10, 50, 48, 12, 9, 8.5, 24, 220)], sport: ['スポーツ', cam(32, 70, 70, 32, 12, 11.5, 38, 320)], race: ['レーシング', cam(34, 78, 74, 34, 14, 13.5, 55, 450)] },
  dohc: { eco: ['エコ', cam(4, 42, 42, 4, 7.6, 7.2, 26, 160)], sport: ['スポーツ', cam(24, 60, 58, 24, 9.8, 9.4, 38, 240)], race: ['レーシング', cam(34, 72, 68, 34, 11, 10.5, 52, 340)] } };
const twin = h => h === 'DOHC' || h === 'HIMECA' || h === 'DOHC5', setOf = h => twin(h) ? 'dohc' : h === 'OHV' ? 'ohv' : h === 'SV' ? 'sv' : 'sohc', camSet = () => vvtCams(CAM_SETS[setOf(P.head)]);
/** 可変バルブのエンジン用のカム: 走っている間に進むぶんの半分だけ、初めから吸気カムを遅らせておく。そうしないと弁の重なりが大きくなりすぎる */
const vvtCams = s => { const d = twin(P.head) && P.vvt ? Math.round(P.vvtMax / 2) : 0; return d ? Object.fromEntries(Object.entries(s).map(([k, [n, c]]) => [k, [n, { ...c, ivo: Math.max(-30, c.ivo - d), ivc: Math.min(95, c.ivc + d) }]])) : s; };
/** 形式を変えたときの弁径、カム、動弁の質量。ボアに合わせる */
const headParts = (h, B) => { const r = x => Math.round(B * x * 2) / 2; return twin(h) ? { ivD: r(h === 'DOHC5' ? 0.33 : 0.39), evD: r(0.335), ivLift: 8.7, evLift: 8.2, ivo: 14, ivc: 50, evo: 50, evc: 14, spring: 30, springPre: 180, valveMass: 85 } : h === 'SV' ? { ivD: r(0.42), evD: r(0.38), ivLift: 8, evLift: 7.8, ivo: 8, ivc: 46, evo: 48, evc: 10, spring: 24, springPre: 180, valveMass: 95 } : h === 'OHV' ? { ivD: r(0.47), evD: r(0.40), ivLift: 9.5, evLift: 9.2, ivo: 16, ivc: 54, evo: 54, evc: 16, spring: 32, springPre: 280, valveMass: 175 } : { ivD: r(0.51), evD: r(0.43), ivLift: 11, evLift: 10.5, ivo: 22, ivc: 62, evo: 60, evc: 22, spring: 28, springPre: 260, valveMass: 110 }; };
const PRESETS = {
  // T社 1-N-NA: ボア、ストローク、圧縮比、弁径、バルブタイミング (吸気 開 -7〜33° BTDC、閉 52〜12° ABDC、排気 開 42° BBDC、閉 2° ATDC)、アルミブロック、チェーン駆動、スプリング (32.5 mm で 149〜165 N、23.9 mm で 286〜316 N) は資料の値。吸気リフトはこの2つの長さの差。排気リフト、コンロッド長、管の寸法、噴射量、低回転の進角は見つからず、カタログの性能曲線図 (REF) のトルクの線に合わせた推定
  'T社 1-N-NA (1.5L DOHC 可変バルブ・一部推定)': { cat: 1, rpm100: 3700, block: 'al', camDrive: 'chain', head: 'DOHC', vvt: 1, vvtMax: 40, vvtLow: 0, bore: 75, stroke: 84.7, rod: 140.8, cr: 10.5, ivD: 30.5, evD: 25.5, ivLift: 8.6, evLift: 8.1, ivo: -7, ivc: 52, evo: 42, evc: 2, spring: 17, springPre: 157, valveMass: 65, thrD: 51.4, plenum: 2.8, inD: 47, afs: 'maf', mafMax: 130, inL: 491, exD: 35.6, exL: 245, fpD: 45.1, fpL: 1500, rpD: 50, tailD: 45.4, silV: 12, injFlow: 200, revLimit: 6400, inertia: 0.12 },
  '2.0L SOHC 標準': {},
  // T社 4-A SOHC: ボア、ストローク、圧縮比、出力 (100 PS / 5600 rpm) は公表値。弁径、カム、管の寸法は資料がなく、出力に合わせた推定。コンロッド長も未確認
  'T社 4-A SOHC (1.6L SOHC・一部推定)': { cat: 1, rpm100: 3700, camDrive: 'belt', bore: 81, stroke: 77, rod: 122, cr: 9.3, ivD: 36, evD: 31, ivLift: 9, evLift: 9, ivo: 14, ivc: 56, evo: 54, evc: 14, thrD: 58, inD: 38.4, exD: 33, fpD: 48, rpD: 48, tailD: 44, silV: 10, injFlow: 200, revLimit: 6500, exL: 500, plenum: 4.6, inL: 374, ipR: 94 },
  // T社 4-A-NA から下の車種の管の長さと太さ、タンク、スロットル径、過給機の寸法は、触媒と曲がりの抵抗を入れたうえで、公称 (ネット) の最高出力と最大トルクに合うように探した値。T社 4-A-NA はグロス 130 PS をネット 120 PS / 14.5 kgf·m とみなす
  // 以下も同じ考え方: ボア、ストローク、圧縮比、(分かるものは弁径とカム) は公表値、ほかは出力に合わせた推定
  // T社 4-A-NA のスプリングは純正の値: 取り付け高さ 34.7 mm で 143 N 以上、硬さ約 24 N/mm。弁は 41 g / 36 g で、リフターなどを足した 80 g は推定
  'T社 4-A-NA 標準 (1.6L DOHC・一部推定)': { cat: 1, rpm100: 3950, camDrive: 'belt', head: 'DOHC', bore: 81, stroke: 77, rod: 122, cr: 9.4, ivD: 29.5, evD: 25.5, ivLift: 7.6, evLift: 7.6, ivo: 16, ivc: 56, evo: 54, evc: 16, spring: 24, springPre: 150, valveMass: 80, thrD: 51, inD: 36.8, inL: 290, exD: 36.5, exL: 450, fpD: 51, rpD: 51, tailD: 46, silV: 10, injFlow: 240, revLimit: 7700, inertia: 0.12, plenum: 2.2, ipR: 103 },
  'T社 4-A-NA フルチューン (1.6L DOHC・推定)': { ecu: 'racing', oilC: 1, octane: 100, rpm100: 4400, camDrive: 'belt', head: 'DOHC', bore: 81, stroke: 77, rod: 122, cr: 12.5, gasket: 'metal', ivD: 32, evD: 27.5, ivLift: 10.5, evLift: 10, ivo: 40, ivc: 68, evo: 70, evc: 38, spring: 48, springPre: 300, springType: 'dual', valveMass: 65, valveHead: 'back', seat: 'a5', portK: 1.1, ipF: 'paper', epF: 'paper', thrType: 'itb', tank: 0, air: 'funnel', thrD: 48, fnL: 60, inL: 290, inD: 42, exD: 38, exL: 780, secD: 50, fpD: 64, rpD: 64, tailD: 64, silN: 1, silV: 10, injFlow: 420, lambda: 0.88, idleRpm: 1800, revLimit: 9500, inertia: 0.09, fw: 'light' },
  'T社 4-A-NA レース仕様 (1.6L DOHC・推定)': { ecu: 'racing', oilC: 1, octane: 110, rpm100: 4800, camDrive: 'belt', head: 'DOHC', bore: 81, stroke: 77, rod: 122, cr: 14, gasket: 'ring', ivD: 34, evD: 29, ivLift: 12, evLift: 11.5, ivo: 44, ivc: 72, evo: 76, evc: 54, spring: 60, springPre: 450, springType: 'dual', valveMass: 45, valveI: 'ti', valveE: 'ti', valveHead: 'back', seat: 'rad', portK: 1.15, ipF: 'mirror', epF: 'mirror', ipR: 94, oil: 'dry', thrType: 'itb', shutter: 'slide', tank: 0, air: 'funnel', thrD: 54, fnL: 40, inL: 200, inD: 40, exD: 40, exL: 560, secD: 56, fpD: 76, rpD: 76, tailD: 76, silN: 0, injFlow: 600, lambda: 0.88, idleRpm: 2600, revLimit: 11500, inertia: 0.045, rings: 'race', fw: 'race' },
  'T社 4-A-NA 20V 競技用 (1.6L・推定)': { ecu: 'racing', oilC: 1, octane: 110, rpm100: 4800, camDrive: 'belt', head: 'DOHC5', bore: 81, stroke: 77, rod: 122, cr: 14, gasket: 'ring', ivD: 28.5, evD: 28.5, ivLift: 10.5, evLift: 9.5, ivo: 42, ivc: 61, evo: 72, evc: 62, spring: 60, springPre: 450, springType: 'dual', valveMass: 45, valveI: 'ti', valveE: 'ti', valveHead: 'back', seat: 'rad', portK: 1.2, ipF: 'mirror', epF: 'mirror', ipR: 80, oil: 'dry', thrType: 'itb', shutter: 'slide', tank: 0, air: 'funnel', thrD: 54, fnL: 40, inL: 200, inD: 48, exD: 44, exL: 640, secD: 56, fpD: 80, rpD: 80, tailD: 80, silN: 0, injFlow: 600, lambda: 0.88, idleRpm: 2600, revLimit: 11500, inertia: 0.045, rings: 'race', fw: 'race', epL: 86 },
  'T社 3-S-NA 標準 (2.0L DOHC・一部推定)': { cat: 1, rpm100: 3700, camDrive: 'belt', head: 'DOHC', rod: 138, cr: 10.3, ivD: 33.5, evD: 29, ivLift: 9.8, evLift: 9.4, ivo: 20, ivc: 62, evo: 58, evc: 18, spring: 36, springPre: 220, valveMass: 75, thrD: 73, inD: 48, inL: 420, exD: 40, exL: 500, fpD: 66, rpD: 66, tailD: 63, silV: 14, silN: 1, injFlow: 400, octane: 100, revLimit: 7300, inertia: 0.14, ipR: 100, plenum: 4.6 },
  'T社 3-S-NA 後期 (2.0L DOHC 可変バルブ・一部推定)': { cat: 1, rpm100: 3450, camDrive: 'belt', head: 'DOHC', vvt: 2, vvtMax: 43, rod: 138, cr: 11.5, ivD: 35, evD: 29.5, ivLift: 11.2, evLift: 10.6, ivo: 18, ivc: 74, evo: 65, evc: 20, spring: 45, springPre: 260, valveMass: 75, thrD: 75, inD: 46.5, inL: 405, exD: 36, exL: 472, fpD: 71, rpD: 71, tailD: 65, silV: 18, silN: 1, injFlow: 450, octane: 100, revLimit: 8000, inertia: 0.13, ipR: 92, plenum: 7.8, vvtLow: 0, portK: 1.14 },
  // ツーリングカーの T社 3-S-NA。資料にあるのは 86×86 mm、8,500 rpm (規定の上限)、ドライサンプ、約 300 bhp (当時の広報資料)。インダクションボックスに前から風を入れる。ほかの寸法は現実的な範囲での推定
  'T社 3-S-NA ツーリングカー (2.0L・推定)': { ecu: 'racing', oilC: 1, octane: 110, rpm100: 2900, camDrive: 'belt', head: 'DOHC', rod: 138, cr: 14, gasket: 'ring', ivD: 37.5, evD: 31.5, ivLift: 13, evLift: 12, ivo: 46, ivc: 60, evo: 74, evc: 36, spring: 60, springPre: 450, springType: 'dual', valveMass: 55, valveI: 'ti', valveE: 'ti', valveHead: 'back', seat: 'rad', portK: 1.15, ipF: 'mirror', epF: 'mirror', ipR: 95, oil: 'dry', thrType: 'itb', shutter: 'slide', tank: 0, air: 'ram', wind: 200, thrD: 58, fnL: 140, inL: 330, inD: 47, exD: 44, exL: 775, secD: 56, fpD: 82, rpD: 82, tailD: 82, silN: 0, injFlow: 700, lambda: 0.88, idleRpm: 2600, revLimit: 8500, inertia: 0.05, rings: 'race', fw: 'race' },
  'N社 SR-DI (2.0L DOHC・一部推定)': { cat: 1, rpm100: 3500, afs: 'maf', mafMax: 180, block: 'al', head: 'DOHC', rod: 136, cr: 9.5, ivD: 34, evD: 30, ivLift: 7.4, evLift: 7.2, ivo: 4, ivc: 44, evo: 42, evc: 4, spring: 28, springPre: 170, valveMass: 85, thrD: 45, inD: 39.4, inL: 306, exD: 38, exL: 360, fpD: 49, rpD: 49, tailD: 39, silV: 10, injFlow: 300, revLimit: 7000, ipR: 95, plenum: 2 },
  'N社 SR-NA (2.0L DOHC・一部推定)': { cat: 1, rpm100: 3500, afs: 'maf', mafMax: 180, block: 'al', head: 'DOHC', rod: 136, cr: 9.5, ivD: 34, evD: 30, ivLift: 8.5, evLift: 8.2, ivo: 10, ivc: 48, evo: 48, evc: 10, spring: 32, springPre: 190, valveMass: 80, thrD: 52, inD: 44.4, inL: 340, exD: 35, exL: 350, fpD: 51, rpD: 51, tailD: 44, silV: 12, injFlow: 300, revLimit: 7500, ipR: 95, plenum: 3 },
  // N社 SR-T: 出力 205 PS/6000、トルク 28.0 kgf·m/4000、圧縮比 8.5。T社 3-S-T: 225 PS/6000、31 kgf·m、圧縮比 8.8。過給機の寸法と過給圧は出力に合わせた推定
  'N社 SR-T (2.0L DOHC ターボ・一部推定)': { cat: 1, rpm100: 3500, afs: 'maf', mafMax: 200, block: 'al', head: 'DOHC', turbo: 1, turboD: 47, turbA: 5.1, boost: 0.72, rod: 136, cr: 8.5, ivD: 34, evD: 30, ivLift: 9.2, evLift: 9.2, ivo: 6, ivc: 44, evo: 48, evc: 6, spring: 34, springPre: 220, valveMass: 80, thrD: 60, inD: 44, inL: 200, exD: 34, exL: 270, fpD: 61, rpD: 61, tailD: 54, silV: 14, injFlow: 440, octane: 100, revLimit: 7300, ipR: 105, plenum: 3 },
  'T社 3-S-T (2.0L DOHC ターボ・一部推定)': { cat: 1, rpm100: 3600, afs: 'maf', mafMax: 200, camDrive: 'belt', head: 'DOHC', turbo: 1, turboD: 55, turbA: 5.5, boost: 0.72, rod: 138, cr: 8.8, ivD: 33.5, evD: 29, ivLift: 8.7, evLift: 8.7, ivo: 6, ivc: 46, evo: 50, evc: 6, spring: 36, springPre: 220, valveMass: 75, thrD: 56, inD: 42, inL: 200, exD: 36, exL: 330, fpD: 64, rpD: 64, tailD: 54, silV: 14, injFlow: 480, octane: 100, revLimit: 7300, ipR: 105, plenum: 2 },
  '1.6L SOHC': { bore: 78, stroke: 84, rod: 135, ivD: 38, evD: 32, thrD: 52, inD: 36, exD: 35, fpD: 42, rpD: 42, tailD: 38, silV: 10, injFlow: 260 },
  'チューンド (4-2-1・ハイカム)': { exType: '4-2-1', exL: 450, secL: 450, exD: 42, fpD: 60, rpD: 60, tailD: 60, silN: 1, ivo: 38, ivc: 74, evo: 74, evc: 38, ivLift: 12.5, evLift: 12, spring: 45, springPre: 350, cr: 11, octane: 100, inL: 280, inD: 46, thrD: 68, injFlow: 440, revLimit: 8500, inertia: 0.11 },
  '鋳鉄エキマニ・静音': { exL: 220, exD: 36, exUneven: 25, fpD: 42, rpD: 40, tailD: 34, silN: 3, silV: 16 }, '直管': { silN: 0, fpD: 60, rpD: 60 }, 'バルブジャンプを起こす': { throttle: 100, load: 0.2, revLimit: 9000, spring: 12, springPre: 100, valveMass: 150 }, '単気筒': { arr: 'L1', exL: 700, fpL: 600, rpL: 500, silV: 4, fpD: 42, rpD: 42, thrD: 40, inertia: 0.1 },
};
/** カタログの性能曲線図から読み取った値 [rpm, トルク N·m, 出力 kW]。T社 1-N-NA 2WD 車。図の2本の線は 3000 rpm 以下で食い違う (出力の線から逆算したトルクは 7〜28 % 高い)。読み取りの誤差は 1 N·m、0.3 kW ほど */
const REF = { 'T社 1-N-NA': [[1000, 113, 15.2], [1500, 119.9, 22.2], [2000, 126.5, 29.2], [2500, 127.9, 36.2], [3000, 130.3, 43.8], [3500, 135.8, 52.5], [4000, 140.4, 61], [4500, 138.4, 67.3], [5000, 136.8, 73.4], [5500, 131, 76.9], [6000, 123, 78.9]] };
/** 気筒の並べ方を変えたとき、排気量に合わせて太さと容積を変える (断面積と容積を気筒数に比例させる)。星形は空冷・OHV・ドライサンプにする */
const cylN = a => Core.ARR[a].fire.length, RADIAL = a => a[0] === 'R';
function arrParts(a, P) {
  const r = cylN(a) / cylN(P.arr), tw = P.fuel === 'carb' && P.carbN !== 'single', two = x => x === 'H16' && !tw ? 2 : 1, q = Math.sqrt(r), qt = Math.sqrt(r * two(P.arr) / two(a)), /* H16 はスロットルが上下に1個ずつ */ o = { arr: a }, lim = k => CONTROLS.flatMap(g => g[2]).find(c => c[0] === k), set = (k, v) => { const [, , lo, hi, st] = lim(k); o[k] = Math.min(hi, Math.max(lo, +(Math.round(v / st) * st).toFixed(3))); };
  for (const k of ['fpD', 'rpD', 'tailD']) set(k, P[k] * q); for (const k of [...(P.thrType === 'itb' ? [] : ['thrD']), ...(P.fuel === 'carb' && P.thrType !== 'itb' ? ['vent', 'mj', 'sj'] : [])]) set(k, P[k] * qt); for (const k of ['silV', 'plenum', 'inertia', 'mafMax']) set(k, P[k] * r);
  const per = x => { const A = Core.arrange({ arr: x, exType: P.exType }); return A.ng ? A.N / A.ng : 2; }; set('secD', P.secD * Math.sqrt(per(a) / per(P.arr)));
  if (RADIAL(a) && !RADIAL(P.arr)) Object.assign(o, { cool: 'airN', wind: 150, oil: 'dry' }); else if (!RADIAL(a) && RADIAL(P.arr)) Object.assign(o, { cool: D.cool, wind: D.wind, oil: D.oil, head: 'SOHC', ...headParts('SOHC', P.bore) }); if (a === 'H16') o.oil = 'dry'; else if (P.arr === 'H16' && !RADIAL(a)) o.oil = D.oil; return Object.assign(o, legal({ ...P, ...o }));
}
/** 書き換えられない ECU か。目標の λ と点火時期の手動設定は、レーシングだけが変えられる (レブリミットはサブコンでも変えられる)。キャブには ECU がない */
const stockEcu = P => P.fuel !== 'carb' && P.ecu !== 'racing';
/** λ と A/F (空気と燃料の重さの比) を並べた文字 */
const afText = l => `${fmt(l, 2)} (A/F ${fmt(l * Core.AFR, 1)})`;
/** 純正 ECU とサブコンは、純正インジェクターの流量のつもりで噴く。替えた流量と補正で全開の混合気がどれだけずれるかを見て、力が落ちるほどなら警告を返す */
function injWarn(P) {
  if (!stockEcu(P) || !P.facInj || P.injFlow === P.facInj) return ''; const r = P.injFlow / P.facInj, l = P.lambda / (r * (P.ecu === 'sub' ? 1 + P.scFuel / 100 : 1)); if (l >= 0.8 && l <= 1.02) return '';
  return `⚠ インジェクターが純正の ${fmt(r, 2)} 倍 (${fmt(P.injFlow)} / ${fmt(P.facInj)} cc/min)\n　全開の A/F は約 ${fmt(l * Core.AFR, 1)}: ${l < 0.65 ? '濃すぎて失火のおそれ' : l < 0.8 ? '濃すぎて力が落ちる' : l > 1.25 ? '薄すぎて失火のおそれ' : '薄すぎて力が落ち、ノックしやすい'}\n　${P.ecu === 'sub' && P.lambda / (r * 0.7) >= 0.8 && P.lambda / (r * 1.3) <= 1.02 /* 補正は ±30 % まで */ ? '噴射量の補正か、' : ''}レーシング ECU で合わせられる\n`;
}
/** プリセットを読んだときの値を、純正 ECU が前提にしている値として覚える */
const factory = o => ({ facRev: o.facRev || o.revLimit, facInj: o.facInj || o.injFlow, facLam: o.facLam || o.lambda, facBoost: o.facBoost || o.boost });
/** 純正のマップ: 噴射は、そのエンジンを性能計算で測って焼き込んだ表 (maps.js)。表のない組み合わせは、標準の表で始めて裏で測る (calMaps) */
const stockMaps = (name, p) => ({ ve: [...(ECU_MAPS[name] || ECU_MAPS['2.0L SOHC 標準'])], ign: ECU_MAPS.ign[name] ? [...ECU_MAPS.ign[name]] : Core.ignMap(p), lam: Core.lamMap(p.lambda) }), copyMaps = m => ({ ve: [...m.ve], ign: [...m.ign], lam: [...m.lam], ...(m.fac ? { fac: m.fac } : {}) });
/** 燃料マップ 10 枚。レーシングで直した番号だけを覚え、直していない番号は純正から作る */
let slots = {}; const slotMaps = n => { const m = copyMaps(slots[n] || facMaps); if (!slots[n]) m.ve = Core.fuelStage(facMaps.ve, n); m.fac = facMaps.ve; return m; };
let facMaps = null, needCal = false;
const okMaps = m => m && typeof m === 'object' && ['ve', 'ign', 'lam'].every((k, i) => Array.isArray(m[k]) && m[k].length === Core.MAP_N && m[k].every(v => Number.isFinite(v) && v >= [0.05, -20, 0.5][i] && v <= [2.5, 70, 2][i]));
function setMaps(name, own) { const f = own && own.facMaps, m = own && own.maps; facMaps = okMaps(f) ? copyMaps(f) : stockMaps(name, P); needCal = !okMaps(f) && !ECU_MAPS[name]; slots = {}; if (own && own.slots) for (const k in own.slots) slots[k] = copyMaps(own.slots[k]); if (P.ecu === 'racing' && okMaps(m)) slots[P.fuelMap] = copyMaps(m); P.maps = P.ecu === 'racing' ? slotMaps(P.fuelMap) : P.ecu === 'sub' ? { ...slotMaps(P.fuelMap), ...stageOnly(P.fuelMap) } : { ...copyMaps(facMaps), fac: facMaps.ve }; }
/** サブコンは、番号ごとの出来合いのマップだけを使う (直せるのはレーシング) */
const stageOnly = n => ({ ...copyMaps(facMaps), ve: Core.fuelStage(facMaps.ve, n), fac: facMaps.ve });
/** 組み合わせられない設定を直す: 星形はカムリングとプッシュロッドで動かすので OHV だけ。星形とH型にはターボの置き場所を作っていない */
function legal(P) { const o = {}, R = RADIAL(P.arr); if (P.air === 'funnel' && P.afs === 'maf') o.afs = 'map'; if (stockEcu(P)) Object.assign(o, { ...(P.ecu === 'sub' ? {} : { revLimit: P.facRev || P.revLimit }), lambda: P.facLam || P.lambda, autoSpark: true }); if (R && P.head !== 'OHV') Object.assign(o, { head: 'OHV', vvt: 0 }, headParts('OHV', P.bore)); if ((R || P.arr === 'H16') && P.turbo) o.turbo = 0; if (R && P.fuel === 'carb' && P.carbN === 'twin') o.carbN = 'single';
  // 弁はボアに入る大きさまで。4バルブは2本並ぶので、1本はボアの 47 %、吸気 + 排気は 88 % まで。5バルブの吸気弁は3本並ぶので 35.5 % まで。2バルブは吸気 + 排気が 95.5 % まで
  if (P.head !== 'SV') { const q = { ...P, ...o }, t = twin(q.head), v5 = q.head === 'DOHC5', f = x => Math.floor(P.bore * x * 2) / 2, iv = Math.min(q.ivD, f(v5 ? 0.355 : t ? 0.47 : 0.6)), ev = Math.min(q.evD, f(t ? 0.47 : 0.6), Math.floor((P.bore * (t ? 0.88 : 0.955) - iv) * 2) / 2); if (iv < q.ivD) o.ivD = iv; if (ev < q.evD) o.evD = ev; }
  if (P.thrType === 'itb') { const m = Math.max(40, P.inL - 190); if (P.fnL > m) o.fnL = m; } // 筒とスロットルは吸気管長の中に入る。弁の側に 170 mm は残す
  if (P.head === 'SV' && !R) { const m = Math.floor(Core.svMaxCR(P) * 10) / 10; if (P.cr > m) o.cr = m; if (P.fuel === 'di') o.fuel = 'efi'; } return o; }
const Q = new URLSearchParams(location.search), init = {};
for (const k in D) if (Q.has(k)) init[k] = typeof D[k] === 'number' ? (Number.isFinite(+Q.get(k)) ? +Q.get(k) : D[k]) : typeof D[k] === 'boolean' ? Q.get(k) !== '0' : ((k === 'mode' ? ['load', 'racing'] : CONTROLS.flatMap(g => g[2]).find(c => c[0] === k)[2].map(o => o[0])).includes(Q.get(k)) ? Q.get(k) : D[k]);
if (Q.get('theme')) document.documentElement.dataset.theme = Q.get('theme') === 'dark' ? 'dark' : 'light';
/** 車速 km/h。負荷の式は physics.js の roadK */
const kmh = w => 3.6 * Math.abs(w) * Core.roadK(P, geo.Vd * geo.N).r;
const START = { mode: 'load', throttle: 14, load: 1.6, dx: 40, alt: 0, tamb: -10 }; // 空気は、メーカーが公表値を測るときの最も有利な条件を想定し、真冬の早朝の平地 (-10 ℃) を既定にする。カタログ値との照合と純正のマップは 25 ℃、標高 0 m
if (init.arr) Object.assign(init, { ...arrParts(init.arr, { ...D, ...init, arr: 'L4' }), ...init });
// 起動時は先頭のプリセット。アドレスに寸法などの指定があるときは、標準の値に指定を重ねる
const FIRST = Object.keys(init).some(k => k !== 'mode' && k !== 'throttle') ? '' : Object.keys(PRESETS)[0];
let P = Object.assign({}, D, START, PRESETS[FIRST], init); Object.assign(P, factory(P), legal({ ...P, ...factory(P) })); setMaps(FIRST); let geo = new Core.Engine(P), ver = 1, cyc = null, live = { w: 1200 * Math.PI / 30, thr: P.throttle, map: 101325 }, unit = 'old', playing = !Q.has('pause'), sweep = null, prevSweep = null, sweeping = false;

let limT = -1e9; const atLimit = () => performance.now() - limT < 700; // レブリミットに当たっているか。この間は馬力を測らない (グラフは途切れ、最高馬力にも入れない)
// ───── 計算スレッド ─────
const workerURL = URL.createObjectURL(new Blob([`(${engineWorker})((${engineCoreFactory})());`], { type: 'text/javascript' })), solver = new Worker(workerURL);
solver.onmessage = e => {
  const d = e.data; if (d.ver !== ver) return; if (d.type === 'snap') { if (d.cold) rinse(d.s); else land(d.s); return; }
  if (d.type === 'cycle') { cyc = d; if (d.top && d.ver === ver && !applyT && d.top[0] > best.w) best = { w: d.top[0], rpm: d.top[1] }; if (d.stats.cut) limT = performance.now(); if (d.maps && freshMaps(d)) { P.maps = d.maps; mapDirty = true; } chartsDirty = true; soundTable(); } else { const n0 = nBroken(); live = d; drive.sens = d.sens; if (gpu && P.mode === 'load' && !RT && drive.key && !drive.stopped && !drive.crank && (nBroken() > n0 || d.stalled)) follow(); /* 壊れたときや止まったときは、実速度で追う */ if (d.heat) drive.hot = d.heat; drive.bent = d.bent; drive.gk = d.gk; if (d.rcut) limT = performance.now(); drive.tuneI = d.tuneI; if (d.steady) chartsDirty = true; }
};
solver.onerror = e => { $('gasMsg').textContent = '計算スレッドでエラー: ' + e.message; };
solver.postMessage({ cmd: 'init', params: P, ver, start: true });

// ───── 設定 ─────
const inputs = {};
for (const [title, open, list] of CONTROLS) {
  const d = document.createElement('details'); d.className = 'g'; d.open = open; d.innerHTML = `<summary>${title}</summary>`;
  for (const c of list) {
    const l = document.createElement('label'), [key, name] = c; l.className = 'ctl'; let el;
    if (Array.isArray(c[2])) { l.innerHTML = `<span>${name}</span><span></span><select>${c[2].map(o => `<option value="${o[0]}">${o[1]}</option>`).join('')}</select>`; el = l.querySelector('select'); }
    else { l.innerHTML = `<span>${name}</span><output></output><input type="range" min="${c[2]}" max="${c[3]}" step="${c[4]}">`; el = l.querySelector('input'); el.out = l.querySelector('output'); el.fmt = v => fmt(v, String(c[4]).split('.')[1]?.length || 0) + (c[5] ? ' ' + c[5] : ''); }
    el.row = l; inputs[key] = el; d.append(l); el.oninput = () => { if (key !== 'throttle') { $('preset').value = ''; presetSel(); } apply({ [key]: typeof D[key] === 'boolean' ? el.value === '1' : typeof D[key] === 'number' ? +el.value : el.value }); };
  }
  $('controls').append(d);
}
// 連桿比は ストロークの半分に対するコンロッドの長さ。ストロークを変えても比は保つ。ボアを変えたら、弁径も同じ割合で変える
inputs.rod.oninput = () => { $('preset').value = ''; presetSel(); apply({ rod: +inputs.rod.value * P.stroke / 2 }); }; inputs.stroke.oninput = () => { const v = +inputs.stroke.value; $('preset').value = ''; presetSel(); apply({ stroke: v, rod: P.rod * v / P.stroke }); }; inputs.bore.oninput = () => { const v = +inputs.bore.value, k = v / P.bore; $('preset').value = ''; presetSel(); apply({ bore: v, ivD: P.ivD * k, evD: P.evD * k }); };
/** フライホイールとクラッチの慣性 kg·m² (1.6 L 用の大きさ。目安)。種類を替えると、回転部の慣性がその差だけ変わる。排気量に比例させる */
const FLY = { std: 0.085, light: 0.055, ultra: 0.04, race: 0.012 };
inputs.fw.oninput = () => { const v = inputs.fw.value, d = (FLY[v] - FLY[P.fw]) * Math.PI / 4 * P.bore * P.bore * P.stroke * cylN(P.arr) / 1.6e6; $('preset').value = ''; presetSel(); apply({ fw: v, inertia: +Math.max(0.02, P.inertia + d).toFixed(6) }); };
inputs.head.oninput = () => { const h = inputs.head.value, was = setOf(P.head); $('preset').value = ''; presetSel(); apply(Object.assign({ head: h }, setOf(h) !== was ? { ...headParts(h, P.bore), ...(h === 'SV' ? { cr: Math.min(P.cr, 6.5) } : was === 'sv' && P.cr < 8 ? { cr: D.cr } : {}) } : {})); if (setOf(h) !== was) { pickCam(); sync(); } };
// 気筒の並べ方。気筒が増えたら、1気筒あたりの粒が減りすぎないように粒の数も増やす
let grain0 = null;
inputs.arr.oninput = () => { const a = inputs.arr.value, N = cylN(a), need = N > 9 ? 150000 : N > 4 ? 60000 : 0, g = $('grains'); $('preset').value = ''; presetSel(); if (need > +g.value) { grain0 ??= g.value; g.value = need; } else if (!need && grain0) { g.value = grain0; grain0 = null; } apply(arrParts(a, P)); pickCam(); sync(); };
// 気筒別にしたときは、口径を吸気管に合わせ、タンクなしにする。シングルに戻したら排気量に合った口径にする
inputs.thrType.oninput = () => { const v = inputs.thrType.value, itb = v === 'itb', k = Math.sqrt(P.bore * P.bore * P.stroke / (86 ** 3)); $('preset').value = ''; presetSel(); apply({ thrType: v, tank: itb && !P.turbo ? 0 : 1, thrD: Math.min(80, Math.max(30, Math.round(itb ? P.inD + 4 : 60 * k))) }); };
/** キャブの数を選んだときの標準の組み合わせ。口径は排気量に合わせ、番手はベンチュリー径に合わせる */
function setCarb(n) { const k = Math.sqrt(P.bore * P.bore * P.stroke / (86 ** 3)), [v, mj, sj, t] = { single: [38, 4.05, 85, 46], twin: [34, 3.95, 75, 42], each: [32, 3.9, 55, 40] }[n], vent = Math.round(v * k); $('preset').value = ''; presetSel(); apply({ fuel: 'carb', carbN: n, turbo: 0, thrType: n === 'each' ? 'itb' : 'single', tank: n === 'each' ? 0 : 1, plenum: n === 'each' ? P.plenum : 1, vent, mj: Math.round(vent * mj / 2) * 2, sj: Math.round(sj * k), thrD: Math.round(t * k), air: P.air === 'funnel' ? 'funnel' : 'normal' }); }
inputs.carbN.oninput = () => setCarb(inputs.carbN.value); inputs.fuel.oninput = () => { const f = inputs.fuel.value; if (f === 'carb') return setCarb(P.carbN); $('preset').value = ''; presetSel(); if (P.fuel !== 'carb') return apply({ fuel: f }); apply({ fuel: f, thrType: 'single', tank: 1, plenum: 3, thrD: Math.round(60 * Math.sqrt(P.bore * P.bore * P.stroke / (86 ** 3))) }); };
inputs.turbo.oninput = () => { $('preset').value = ''; presetSel(); apply(Object.assign({ turbo: +inputs.turbo.value }, P.fuel === 'carb' ? { fuel: 'efi', thrType: 'single', tank: 1, plenum: 3 } : {})); };
let baseCam = null; const camSel = document.createElement('select'); // カムの一括切り替え。「プリセットのまま」は、最後に選んだプリセットのカム
{
  const l = document.createElement('label'); l.className = 'ctl'; l.innerHTML = '<span>カムプロフィール</span><span></span>'; const o = [['base', 'プリセットのまま'], ...Object.entries(CAM_SETS.sohc).map(([k, c]) => [k, c[0]]), ['own', '個別に調整']].map(([v, t]) => new Option(t, v)); o[o.length - 1].hidden = true; camSel.append(...o); l.append(camSel);
  inputs.ivo.row.parentNode.insertBefore(l, inputs.ivo.row.parentNode.children[1]); camSel.onchange = () => { $('preset').value = ''; presetSel(); apply(camSel.value === 'base' ? baseCam : camSet()[camSel.value][1]); };
}
const pickCam = () => { baseCam = Object.fromEntries(CAMKEYS.map(k => [k, P[k]])); };
const geoArr = () => Core.arrange(P); let applyT = 0; const show = (k, v) => { if (inputs[k]) inputs[k].row.style.display = v ? '' : 'none'; };
function sync() {
  for (const k in inputs) { const el = inputs[k], v = k === 'rod' ? P.rod / P.stroke * 2 : P[k]; el.value = typeof v === 'boolean' ? (v ? '1' : '0') : v; if (el.out) el.out.textContent = el.fmt(v); }
  inputs.rod.out.textContent = `${fmt(P.rod / P.stroke * 2, 2)} (${fmt(P.rod, 1)} mm)`;
  const same = c => CAMKEYS.every(k => P[k] === c[k]); if (!baseCam) pickCam(); camSel.value = same(baseCam) ? 'base' : Object.keys(camSet()).find(k => same(camSet()[k][1])) || 'own';
  const r = P.mode === 'racing'; show('throttle', !r); show('load', !r); { const i = P.thrType === 'itb', cb = P.fuel === 'carb'; for (const k of ['carbN', 'vent', 'mj', 'sj']) show(k, cb); for (const k of ['injFlow', 'thrType']) show(k, !cb); show('ramV', P.air === 'ram'); show('injStart', P.fuel === 'efi'); for (const k of ['diStart', 'diP']) show(k, P.fuel === 'di'); for (const o of inputs.air.options) o.hidden = o.disabled = cb && o.value !== 'normal' && o.value !== 'funnel'; show('sync', i || (cb && P.carbN === 'twin')); show('fnL', i); show('tank', i && !P.turbo && !cb); show('plenum', !i || P.tank || P.turbo); } { const cb = P.fuel === 'carb', st = stockEcu(P), sub = !cb && P.ecu === 'sub'; show('ecu', !cb); show('fuelMap', !cb); if (st && !sub) inputs.fuelMap.value = 1; inputs.fuelMap.disabled = st && !sub; inputs.fuelMap.row.firstChild.textContent = st && !sub ? '燃料マップ (純正 ECU では 1 に固定)' : '燃料マップ'; show('afs', !cb && st); show('mafMax', Core.usesMaf(P)); { const o = [...inputs.afs.options].find(o => o.value === 'maf'); o.disabled = P.air === 'funnel'; } show('scFuel', sub); show('scIgn', sub && !P.ign.startsWith('points')); show('lambda', !st && !cb); show('autoSpark', !st); show('learn', !st && !cb); show('idleRpm', !st && !cb); inputs.revLimit.disabled = st && !sub; inputs.revLimit.row.firstChild.textContent = st && !sub ? 'レブリミット (純正 ECU では固定)' : 'レブリミット'; } show('spark', !P.autoSpark); for (const k of ['secL', 'secD']) show(k, geoArr().ng > 0); { const t = twin(P.head); show('vvt', t); show('vvtMax', t && P.vvt > 0); show('camAdvE', t); inputs.camAdv.row.firstChild.textContent = t ? '吸気カムの進角' : 'カム軸の進角 (吸排気同時)'; } for (const k of ['boost', 'turboD', 'turbA', 'icPos']) show(k, P.turbo > 0); for (const k of ['icCool', 'icVol']) show(k, P.turbo > 0 && P.icPos !== 'none'); { const A = geoArr(), R = A.radial, two = /^(L4|L6|F4|F6)$/.test(P.arr), o = inputs.exType.options; show('exType', two); show('exUneven', A.N > 1); if (two) { o[0].textContent = P.arr[0] === 'F' ? `${A.N}-1 (左右を1か所に)` : `${A.N}-1`; o[1].textContent = { L4: '4-2-1 (1・4番 / 2・3番)', L6: '6-2-1 (1〜3番 / 4〜6番)' }[P.arr] || `${A.N}-2-1 (左右別)`; } for (const k of ['head', 'camDrive', 'camAdvE']) if (R) show(k, false); else if (k !== 'camAdvE') show(k, true); const nt = R || P.arr === 'H16'; show('turbo', !nt); for (const x of inputs.carbN.options) if (x.value === 'twin') x.hidden = x.disabled = R; } show('silV', P.silN > 0); show('tailD', P.silN > 0);
  if (typeof mapView !== 'undefined') { mapView.cal.hidden = stockEcu(P) || P.fuel === 'carb'; mapView.state(); } $('pedal').hidden = !r; document.querySelectorAll('[data-mode]').forEach(b => b.setAttribute('aria-pressed', b.dataset.mode === P.mode));
}
let baseName = FIRST, fresh = false, pend = {};
/** 最高出力を消すのは、性能に関わる値が本当に変わったときだけ。スロットル、負荷、モードでは消さない。レブリミットは、最高の回転より下げたときだけ */
const losesPeak = (old, p, rpm) => Object.keys(p).some(k => !['throttle', 'load', 'mode', 'rpm100'].includes(k) && p[k] !== old[k] && !(k === 'revLimit' && p[k] >= rpm));
function apply(p) { p = { ...p, ...legal({ ...P, ...p }) }; if (losesPeak(P, p, best.rpm)) best = { w: 0, rpm: 0 }; for (const k of ['ecu', 'ign', 'lambda']) if (p[k] === P[k]) delete p[k]; if (P.ecu === 'racing' && !fresh && (('ecu' in p) || ('fuelMap' in p && p.fuelMap !== P.fuelMap))) slots[P.fuelMap] = copyMaps(P.maps); Object.assign(P, p); if (!p.maps) { const m = mapsFor(p); if (m) p.maps = P.maps = m; } if (p.maps) p.maps.fac = facMaps.ve; if (p.maps || 'afs' in p || 'mafMax' in p || 'air' in p || Object.keys(p).some(k => k.startsWith('vvt'))) mapDirty = true; Object.assign(pend, p); sync(); if (!applyT) applyT = setTimeout(() => { applyT = 0; commit(); }, 60); }
function commit() {
  const p = pend, again = fresh; pend = {}; if (Object.keys(p).some(k => !['throttle', 'load', 'mode', 'maps'].includes(k))) { drive.stats = null; drive.cutN = Math.max(drive.cutN || 0, 1); } /* 変える前の値を混ぜない */ if (p.maps) best = { w: 0, rpm: 0 }; fresh = false; ver++; if (Object.keys(p).some(k => /^(iv|ev|cam|spring|valve|head)/.test(k))) drive.resetValves(); solver.postMessage({ cmd: 'set', params: p, ver }); const re = geo.set(p);
  if (re === 2) { cyc = null; if (gpu) rebuild(); } else if (re === 1) { if (gpu) morph(); } else if (gpu && Object.keys(p).some(k => /^(iv|ev|cam|vvt|ic[PCV]|thrD|turboD|vent|ign|valve|springType)/.test(k))) { if ('valveLen' in p || 'thrD' in p || 'ivD' in p || 'evD' in p) morph(); else gpu.scene.build(gpu.G, geo, gpu.gas); }
  if (again && gpu) restart(); else if (gpu && P.mode === 'load' && ['throttle', 'load', 'revLimit', 'ecu'].some(k => k in p) && drive.key && !drive.stopped && !live.stalled) follow(); // 加速や減速は実速度で見せ、落ち着いたら設定の速さへ戻す
}
let mapDirty = true;
/** 設定の変更に合わせてマップも替える: 純正とサブコンは純正のマップに戻し、点火方式と狙いの λ は表を作り直す */
function mapsFor(p) { let m = null; if ('ecu' in p || 'fuelMap' in p) m = P.ecu === 'racing' ? slotMaps(P.fuelMap) : P.ecu === 'sub' ? stageOnly(P.fuelMap) : copyMaps(facMaps); if ('ign' in p) { m = m || copyMaps(P.maps); m.ign = Core.ignMap(P); } if ('lambda' in p) { m = m || copyMaps(P.maps); m.lam = Core.lamMap(P.lambda); } return m; }
function setMode(m) { if (m === P.mode) return; apply({ mode: m }); }
document.querySelectorAll('[data-mode]').forEach(b => b.onclick = () => setMode(b.dataset.mode));
// ───── プリセット: 組み込みと、このブラウザに保存した設定。運転モードは保存しない ─────
const SKEY = 'enginesim.presets', LIMIT = {}; for (const [, , list] of CONTROLS) for (const c of list) LIMIT[c[0]] = Array.isArray(c[2]) ? c[2].map(o => o[0]) : [c[2], c[3]]; LIMIT.rod = [65, 330]; Object.assign(LIMIT, { facRev: LIMIT.revLimit, facInj: LIMIT.injFlow, facLam: LIMIT.lambda, facBoost: LIMIT.boost });
let saved = Object.create(null);
/** 外から来た値を確かめる。知らない項目と型の違う値は捨て、範囲外はスライダーの範囲に収める */
function cleanPreset(o) {
  const r = {}; if (!o || typeof o !== 'object') return r; if (o.ncyl === 1 && !o.arr) o = { ...o, arr: 'L1' }; // 前の版で保存した設定
  for (const k in LIMIT) { const v = o[k], L = LIMIT[k]; if (!Object.hasOwn(o, k) || typeof v !== typeof D[k] || (typeof v === 'number' && !Number.isFinite(v))) continue; if (typeof L[0] === 'string') { if (L.includes(typeof v === 'boolean' ? (v ? '1' : '0') : String(v))) r[k] = v; } else r[k] = Math.min(L[1], Math.max(L[0], v)); }
  if (okMaps(o.maps)) r.maps = copyMaps(o.maps); if (okMaps(o.facMaps)) r.facMaps = copyMaps(o.facMaps); if (o.slots && typeof o.slots === 'object') { r.slots = {}; for (let k = 1; k <= 10; k++) if (Object.hasOwn(o.slots, k) && okMaps(o.slots[k])) r.slots[k] = copyMaps(o.slots[k]); } for (const k of [r.maps, r.facMaps, ...Object.values(r.slots || {})]) if (k) delete k.fac; return r;
}
function addPresets(o) { const names = []; if (o && typeof o === 'object' && !Array.isArray(o)) for (const n of Object.keys(o)) { const c = cleanPreset(o[n]), t = n.trim().slice(0, 60); if (!t || !Object.keys(c).length) continue; let m = t; for (let i = 2; m in saved; i++) m = `${t} (${i})`; saved[m] = c; names.push(m); } return names; }
const presetMsg = t => { $('presetMsg').textContent = t; };
function store() { try { localStorage.setItem(SKEY, JSON.stringify(saved)); return true; } catch (e) { presetMsg('このブラウザには保存できません。ファイルに書き出してください'); return false; } }
function presetList(sel) {
  const opt = (v, t) => { const e = document.createElement('option'); e.value = v; e.textContent = t; return e; }, grp = (t, l) => { const g = document.createElement('optgroup'); g.label = t; g.append(...l); return g; }, box = $('preset'), dirty = opt('', '(変更あり)'); dirty.hidden = true;
  box.replaceChildren(dirty, grp('組み込み', Object.keys(PRESETS).map(k => opt('b:' + k, k)))); const own = Object.keys(saved); if (own.length) box.append(grp('保存した設定', own.map(k => opt('s:' + k, k))));
  box.value = sel; presetSel();
}
/** いじったあとも、元のプリセット名に「変更あり」を付けて出しておく */
let origin = '';
function presetSel() { const s = $('preset'), o = s.selectedOptions[0]; if (s.value) origin = o.textContent; s.options[0].textContent = origin ? `変更あり: ${origin}` : '変更あり'; s.title = s.value ? '' : s.options[0].textContent; $('pDel').disabled = !$('preset').value.startsWith('s:'); $('pOut').disabled = !Object.keys(saved).length; }
function loadPreset(v) { const n = v.slice(2), own = v[0] === 's'; fresh = true; FLOW.top = 0; if ((own ? '' : n) !== baseName) { baseName = own ? '' : n; sweep = prevSweep = null; buildSweep(); } { const o = Object.assign({}, D, START, own ? {} : { throttle: P.throttle }, own ? saved[n] : PRESETS[n], { mode: P.mode }); if (own && !saved[n].ecu && o.autoSpark === false) o.ecu = 'racing'; /* ECU を選べなかった版で、点火時期を手動にして保存した設定 */ Object.assign(o, factory(o)); const q = P; P = { ...o }; setMaps(own ? '' : n, own ? saved[n] : null); o.maps = P.maps; P = q; apply(o); if (needCal) calMaps(false); } pickCam(); sync(); presetMsg(''); presetSel(); }
try { addPresets(JSON.parse(localStorage.getItem(SKEY) || '{}')); } catch (e) { presetMsg('保存した設定を読めませんでした'); }
presetList(FIRST && 'b:' + FIRST);
$('preset').onchange = e => loadPreset(e.target.value);
$('pSave').onclick = () => {
  const cur = $('preset').value, n = (prompt('設定の名前', cur.startsWith('s:') ? cur.slice(2) : '') || '').trim().slice(0, 60); if (!n) return;
  if (n in saved && !confirm(`「${n}」を上書きしますか?`)) return; saved[n] = { ...cleanPreset(P), maps: copyMaps(P.maps), facMaps: copyMaps(facMaps), slots }; saved[n] = cleanPreset(saved[n]); if (store()) presetMsg(`「${n}」を保存しました`); presetList('s:' + n);
};
$('pDel').onclick = () => { const n = $('preset').value.slice(2); if (!(n in saved) || !confirm(`「${n}」を削除しますか?`)) return; delete saved[n]; if (store()) presetMsg(`「${n}」を削除しました`); origin = ''; presetList(''); };
$('pOut').onclick = () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify({ format: 'enginesim-presets', version: 1, presets: saved }, null, 1)], { type: 'application/json' })); a.download = 'engine-presets.json'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); };
$('pIn').onclick = () => $('pFile').click();
async function importPresets(file) {
  let o; try { o = JSON.parse(await file.text()); } catch (e) { return presetMsg('読み込めません。書き出したファイルを選んでください'); }
  const names = o && o.format === 'enginesim-presets' ? addPresets(o.presets) : []; if (!names.length) return presetMsg('このファイルに設定がありません');
  const ok = store(), v = 's:' + names[0]; presetList(names.length === 1 ? v : $('preset').value); if (names.length === 1) loadPreset(v); if (ok) presetMsg(`${names.length} 件を読み込みました`);
}
$('pFile').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) importPresets(f); };
/** ECU の状態: 選んだ種類と、純正の前提からずれて起きていること */
function ecuText() {
  const a = cyc && !live.crank && !live.cut && !live.stalled ? cyc.stats.lam : NaN; if (P.fuel === 'carb') return Number.isFinite(a) ? `\nキャブ、混合気の λ ${afText(a)}` : ''; const rpm = live.w * 30 / Math.PI, l = Core.mapAt(P.maps.lam, rpm, live.map / 101325), d = a / l - 1;
  return `\nECU ${{ normal: 'ノーマル', sub: 'サブコン', racing: P.learn ? 'レーシング (学習中)' : 'レーシング' }[P.ecu]}\n混合気の λ 狙い ${afText(l)}` + (Number.isFinite(a) ? ` → 実際 ${afText(a)}${Math.abs(d) > 0.05 ? d < 0 ? ' (濃い)' : ' (薄い)' : ''}` : '') + (drive.bcut || live.bcut ? '\n⚠ ブーストカット (過給圧が純正の上限を超えた)' : '');
}
/** 排気のセンサーの読み。性能計算の値 */
function sensText() {
  const x = live.sens; if (!x || live.stalled) return ''; const o = [];
  if (+P.o2s && P.fuel !== 'carb') o.push('O2センサー ' + (!x.on ? `暖機中 (${fmt(x.T - 273)} ℃)` : (P.ecu === 'racing' ? `λ ${afText(Math.min(2, x.lam))}` : `前 ${fmt(Core.o2Volt(x.lam), 2)} V (${x.lam > 1 ? '薄い' : '濃い'})、後 ${fmt(Core.o2Volt(x.lamR), 2)} V`) + ` 補正 ${x.trim >= 1 ? '+' : '−'}${fmt(Math.abs(x.trim - 1) * 100, 1)} %`));
  if (+P.egt) o.push(`排気温センサー ${fmt(x.eg - 273)} ℃${x.eg > 1223 ? ' ⚠ 高すぎる' : ''}`); return o.length ? '\n' + o.join('\n') : '';
}
const mapView = new MapView($('ecuMap'), {
  get: () => ({ ...P.maps, vvt: Core.vvtMap(P) }), point: () => live.stalled || live.w < 40 ? null : [live.w * 30 / Math.PI, live.map / 101325], can: k => P.ecu === 'racing' && P.fuel !== 'carb' && k !== 'vvt' && !(k === 'ign' && P.ign.startsWith('points')),
  edit: (k, i, d) => { const m = copyMaps(P.maps), [a, b] = { ign: [-10, 60], ve: [0.1, 2], lam: [0.6, 1.6] }[k]; m[k][i] = Math.min(b, Math.max(a, +(m[k][i] + d).toFixed(3))); apply({ maps: m }); } });
/** マップ作り: 全部の回転と負荷を性能計算で測る。mine: レーシングの現車合わせ (点火時期も合わせる)。そうでなければ、表のないエンジンの純正マップ */
let calRun = 0;
/** 計算スレッドが学習したマップを受け取ってよいか。設定を変える前の計算の返事で、選び直したマップやプリセットを上書きしない */
const freshMaps = d => d.ver === ver && !applyT && P.ecu === 'racing';
function gpuMaps() { const m = P.maps, maf = Core.usesMaf(P); gpu.gas.maps(maf ? m.ve.map((v, i) => v / facMaps.ve[i]) : m.ve, m.ign, m.lam, Core.vvtMap(P), maf ? P.mafMax / 1e3 : 0); }
function calMaps(mine) {
  const id = ++calRun, params = { ...P, maps: null }, n = Math.max(1, Math.min(6, (navigator.hardwareConcurrency || 4) >> 1)), R = Core.MAP_R, m = copyMaps(P.maps), jobs = [4, 2, 6, 3, 5, 1, 7, 0, 8, 9]; let done = 0; const say = t => { mapView.note.textContent = t; }; say(`測定中 0 / ${R.length}`); mapView.cal.disabled = true;
  for (let k = 0; k < n; k++) { const w = new Worker(workerURL), go = () => { if (id !== calRun || !jobs.length) return w.terminate(); w.postMessage({ cmd: 'cal', i: jobs.shift(), params, tune: mine }); }; w.onerror = () => { say('測定に失敗しました'); mapView.cal.disabled = false; w.terminate(); };
    w.onmessage = e => { if (id !== calRun) return w.terminate(); const { i, r } = e.data; r.ve.forEach((v, j) => { m.ve[j * R.length + i] = v; if (r.ign) m.ign[j * R.length + i] = r.ign[j]; }); say(`測定中 ${++done} / ${R.length}`); if (done === R.length) { say(mine ? '現車合わせが終わりました' : '純正マップを作りました'); mapView.cal.disabled = false; if (!mine) facMaps = copyMaps(m); if (!mine || P.ecu === 'racing') apply({ maps: m }); } go(); }; go(); }
}
mapView.cal.onclick = () => calMaps(true);
const pedal = v => { if (P.mode !== 'racing') return; pedalV = v; if (gpu && speedSet > -0.5 && drive.key && !drive.crank && !live.crank && !live.stalled) follow(); /* 実速度の空ぶかし: 粒は実速度では進めないので、クランクは性能計算の回転に付いていき、落ち着いたら粒に引き渡す */ solver.postMessage({ cmd: 'pedal', v }); $('pedal').classList.toggle('on', v > 0); };
$('pedal').onpointerdown = e => { $('pedal').setPointerCapture(e.pointerId); pedal(100); }; $('pedal').onpointerup = $('pedal').onpointercancel = () => pedal(0);
addEventListener('keydown', e => { if (e.code === 'Space' && P.mode === 'racing' && !/INPUT|SELECT/.test(e.target.tagName)) { e.preventDefault(); if (!e.repeat) pedal(100); } }); addEventListener('keyup', e => { if (e.code === 'Space' && P.mode === 'racing') { e.preventDefault(); pedal(0); } }); addEventListener('blur', () => pedal(0));
$('starter').onclick = () => { const off = drive.stopped || drive.crank || (P.mode === 'racing' && live.stalled) || broken(); if (off || !drive.key) { solver.postMessage({ cmd: 'starter' }); ignite(); } else { solver.postMessage({ cmd: 'stop' }); drive.key = false; if (gpu) { RT = { t: 0, ok: 0 }; ease = 0; } } };
$('play').onclick = () => { playing = !playing; $('play').textContent = playing ? '一時停止' : '再生'; }; if (!playing) $('play').textContent = '再生';

// ───── 音 ─────
let audio = null, snd = null;
function soundTable() { // 出口流量をクランク角で微分した波形。音量は流量変動の大きさに比例させる
  if (!snd || !cyc) return; const t = new Float32Array(1440), src = cyc.tail; let j = 1080, big = -1;
  for (let i = 1077; i < 1086; i++) { const d = Math.abs(src[i] - src[i - 1]); if (d > big) { big = d; j = i; } } // 記録の継ぎ目 (540° 付近) の段差を1周にならす
  const seam = src[j - 1] - src[j], a0 = src.map((v, i) => v - seam * ((i - j + 1440) % 1440) / 1440), w0 = P.mode === 'racing' ? live.w : cyc.w || live.w;
  // 高い音を落とす境目を回転数に比例させる (点火の周波数の約12倍: 1000 rpm で 400 Hz、6000 rpm で 2.4 kHz)。角度で一定幅のぼかしがこれに当たる。低回転のえぐみを消し、高回転の音は残す
  const nk = Math.min(1, 4 / geo.N), sg = 4 * nk, R = Math.ceil(3 * sg), ker = Array.from({ length: 2 * R + 1 }, (_, k) => Math.exp(-0.5 * ((k - R) / sg) ** 2)), ks = ker.reduce((x, y) => x + y, 0), a = a0.map((_, i) => { let s = 0; for (let k = -R; k <= R; k++) s += a0[(i + k + 1440) % 1440] * ker[k + R]; return s / ks; });
  for (let i = 0; i < 1440; i++) t[i] = (a[(i + 1) % 1440] - a[(i + 1439) % 1440]) * 720 / (4 * Math.PI) * SOUND_GAIN;
  // 音色は計算した波形のまま、音量は排気の平均流量 (回転と負荷で増える) に脈動の強さを足して決める。流量からの換算は実測ではなく目安。
  // サイレンサーは高回転の脈動をほぼならすので、脈動だけで決めると高回転で音が消える
  let e = 0; for (const v of t) e += v * v; const raw = Math.sqrt(e / 1440) * w0, flow = Math.max(0, src.reduce((x, y) => x + y, 0) / 1440), lv = Math.hypot(0.25 * (flow / 0.15) ** 0.25, 0.15 * raw), live1 = drive.key && !live.crank || !snd.hold, H = live1 ? snd.hold = {} : snd.hold, k = live1 ? H.k = lv / (1 + lv) / (raw || 1) : H.k; for (let i = 0; i < 1440; i++) t[i] *= k; // 停止中は、燃えていたときの倍率のまま変えない。音量をそろえる処理が、燃えていない弱い脈動まで持ち上げないように
  // 低域の音源: 流量の変化の速さではなく、流量そのもの (排気の塊が押し出される動き) を使う。点火の周波数の約4倍までに絞り、
  // 2倍音を少し足して小さいスピーカーでも聞こえるようにする。鳴るのは低回転だけ (1500 rpm から弱まり 2800 rpm で消える。worker.js)
  const l = new Float32Array(1440), mean = a.reduce((x, y) => x + y, 0) / 1440, kl = Array.from({ length: 73 }, (_, i) => Math.exp(-0.5 * ((i - 36) / (12 * nk)) ** 2)), kn = kl.reduce((x, y) => x + y, 0);
  for (let i = 0; i < 1440; i++) { let s = 0; for (let q = 0; q < 73; q++) s += a[(i + q - 36 + 1440) % 1440] * kl[q]; l[i] = s / kn - mean; }
  const rms = v => Math.sqrt(v.reduce((x, y) => x + y * y, 0) / 1440), r0 = live1 ? H.r0 = Math.max(0.003, rms(l)) : H.r0; for (let i = 0; i < 1440; i++) { const u = l[i] / r0; l[i] = Math.tanh(u) + 0.35 * Math.min(u * u, 4); }
  const m1 = l.reduce((x, y) => x + y, 0) / 1440, gl = live1 ? H.gl = LOW_GAIN * lv / (1 + lv) : H.gl; for (let i = 0; i < 1440; i++) l[i] = (l[i] - m1) * gl;
  // 吸気音: 空気の入口の流量の波形を、排気音と同じ換算で鳴らす。箱やフィルターでなまるので、エアクリーナーの種類で音が変わる
  const n = new Float32Array(1440), I = cyc.inl, b = I.map((_, i) => { let s = 0; for (let k = -R; k <= R; k++) s += I[(i + k + 1440) % 1440] * ker[k + R]; return s / ks; }); for (let i = 0; i < 1440; i++) n[i] = (b[(i + 1) % 1440] - b[(i + 1439) % 1440]) * 720 / (4 * Math.PI) * SOUND_GAIN * 3; for (let i = -8; i <= 8; i++) { const j = 1080 + i, f = Math.abs(i) / 9; n[j] *= f * f; } // 3: 入口はサイレンサーの出口より耳に近く、こもらない (目安)
  // 大きさ: 純正の箱とファンネルでは脈動が20倍以上違う。波形をつぶさずに差を縮める (耳の感じ方に合わせた目安)
  const rn = rms(n) * w0, q = Math.sqrt(rn), kq = !live1 ? H.kq : H.kq = rn > 1e-6 ? 0.55 * q / (1 + 0.4 * q) / rn : 0; for (let i = 0; i < 1440; i++) n[i] *= kq;
  const h = Float32Array.from(cyc.hiss), rh = rms(h.subarray(0, 1440)), qh = Math.sqrt(rh), kh = !live1 ? H.kh : H.kh = rh > 1e-6 ? HISS_GAIN * qh / (1 + 0.4 * qh) / rh : 0; for (let i = 0; i < 1440; i++) h[i] *= kh;
  snd.port.postMessage({ t, l, n, h, vi: VOL.intake, seg: geo.N === 1 ? 360 : 1440 / geo.N });
}
/** 排気音とは別に重ねる音の大きさ 0〜1 */
const VOL = { intake: 0.7, mech: 0.3, fan: 0.3, starter: 0.3 }, VOL_NAME = { intake: '吸気音', mech: '機械音 (カムの駆動など)', fan: '冷却ファン', starter: 'セルモーター' };
/** 機械音の一覧 [クランク1回転あたりの回数, 決まった高さ Hz, 大きさ, 雑音の割合]。大きさは聞こえ方の目安 */
const DRIVE_TONE = { belt: [20, 0, 0.05, 0.8], chain: [19, 0, 0.12, 0.6], shaft: [24, 0, 0.16, 0.2], gear: [38, 0, 0.3, 0.1] }, mechTones = () => { // 空冷は水の層がないので、機械の音が外へ漏れやすい。クランクで回すファンの高さは羽根の枚数 × 回転、電動ファンは回転と関係なく水温で入り切りする
  const [k, h, a, n] = DRIVE_TONE[P.camDrive], air = P.cool.startsWith('air'), L = [[k, h, a * VOL.mech * (air ? 2.2 : 1), n]]; if (air) L.push([4, 0, 0.12 * VOL.mech, 0.9]);
  if (P.cool === 'waterC') L.push([5.5, 0, 0.35 * VOL.fan, 0.75]); if (P.cool === 'airF') L.push([24, 0, 0.45 * VOL.fan, 0.55]); if (P.cool === 'waterE' && live.heat && live.heat[4]) L.push([0, 280, 0.2 * VOL.fan, 0.75]); return L; };
{ const d = document.createElement('details'); d.className = 'g'; d.innerHTML = '<summary>排気音に重ねる音</summary>'; for (const k in VOL) { const l = document.createElement('label'); l.className = 'ctl'; l.innerHTML = `<span>${VOL_NAME[k]}</span><output>${VOL[k] * 100} %</output><input type="range" min="0" max="100" step="5" value="${VOL[k] * 100}">`; const e = l.querySelector('input'); e.id = 'vol-' + k; e.oninput = () => { VOL[k] = +e.value / 100; l.querySelector('output').textContent = e.value + ' %'; soundTable(); }; d.append(l); } $('controls').append(d); }
const HISS_GAIN = 0.45; // 空気がこすれる音の強さ (耳で合わせる値)
const SOUND_GAIN = 0.02, LOW_GAIN = 1.6; // LOW_GAIN: 低域の音源の強さ (耳で合わせる値)
/** 全体の音量。音作りの後ろ、出口の直前で掛けるので、音色は変わらない。100 % が元の大きさ、既定は 80 %。耳の感じ方に合わせて、つまみの2乗で効かせ、次に開いたときも同じ値にする */
const VKEY = 'enginesim.volume', volGain = v => (v / 100) ** 2; let mast = null;
const master = () => { if (!mast) { mast = audio.createGain(); mast.gain.value = volGain(+$('volume').value); mast.connect(audio.destination); } return mast; };
{ const e = $('volume'), show = () => { $('volOut').textContent = e.value + ' %'; }; try { const v = localStorage.getItem(VKEY); if (v !== null && +v >= 0 && +v <= 100) e.value = v; } catch (x) { /* 保存できない環境では既定から */ } show();
  e.oninput = () => { show(); if (mast) mast.gain.setTargetAtTime(volGain(+e.value), audio.currentTime, 0.02); try { localStorage.setItem(VKEY, e.value); } catch (x) { /* 同上 */ } }; }
/** 聞く位置: 排気出口の 5 m 後ろ、耳の高さ 1.5 m、出口の高さ 0.3 m。直接音 + 地面の反射 + まわりの建物からの残響 */
let room = null;
function listener() {
  if (room) return room; const c = audio, rate = c.sampleRate, g = v => { const n = c.createGain(); n.gain.value = v; return n; }, lp = (f, q = 0.5) => { const n = c.createBiquadFilter(); n.type = 'lowpass'; n.frequency.value = f; n.Q.value = q; return n; }, chain = (...n) => { n.reduce((a, b) => (a.connect(b), b)); return n[n.length - 1]; };
  const inp = c.createGain(), hp = c.createBiquadFilter(), out = c.createDynamicsCompressor(), end = g(0.85); hp.type = 'highpass'; hp.frequency.value = 16; const low = c.createBiquadFilter(); low.type = 'lowshelf'; low.frequency.value = 130; low.gain.value = 4; // 地面と壁に囲まれた場所では低い音ほど逃げずに重なる。点火の周波数が低い低回転ほど強く効く
  // 出口の乱れた噴流と空気の中を通る間に、高い音ほど弱まる
  out.threshold.value = -14; out.ratio.value = 4; out.attack.value = 0.004; out.release.value = 0.15; chain(inp, hp, low, lp(1500), lp(3200), out, end, master()); const air = low;
  const d1 = Math.hypot(5, 1.2), d2 = Math.hypot(5, 1.8), dl = c.createDelay(0.1); dl.delayTime.value = (d2 - d1) / 343; chain(air, dl, lp(1100), g(0.6 * d1 / d2), out); // 地面の反射 (アスファルト)
  const N = Math.round(rate * 1.3), ir = c.createBuffer(2, N, rate), echo = [[0.021, 0.5], [0.034, 0.42], [0.047, 0.36], [0.068, 0.28], [0.095, 0.2]]; // 初期反射と、時間とともに高音から先に消える残響
  for (let ch = 0; ch < 2; ch++) { const x = ir.getChannelData(ch); let y = 0, z = 0, sd = 12345 + ch * 777; const rnd = () => (sd = sd * 48271 % 2147483647) / 2147483647; /* 毎回同じ響きにする */ for (let i = 0; i < N; i++) { const t = i / rate, k = Math.exp(-t * 2.2) * 0.45 + 0.03, q = rnd() * 2 - 1; y += (q - y) * k; z += (q - z) * 0.02; x[i] = t < 0.02 ? 0 : y * Math.exp(-t * 5.8) * 0.35 + z * Math.exp(-t * 3.2) * 0.12; /* z: 約150 Hz 以下。低い音は長く残る */ } for (const [t, a] of echo) { const i0 = Math.round((t + ch * 0.0017) * rate); for (let i = 0; i < 40; i++) x[i0 + i] += a * Math.exp(-i / 9) * 0.35; } }
  const rv = c.createConvolver(); rv.buffer = ir; chain(air, lp(1300), rv, g(0.55), out); return room = inp;
}
/** 吸気音を聞く位置: エンジンの前 1 m。サイレンサーも長い距離もないので、排気音ほど高い音が落ちない。排気音の経路とは混ぜない */
let bay = null;
function front() {
  if (bay) return bay; const c = audio, f = (type, hz) => { const n = c.createBiquadFilter(); n.type = type; n.frequency.value = hz; n.Q.value = 0.6; return n; }, lim = c.createDynamicsCompressor(), g = c.createGain();
  lim.threshold.value = -10; lim.ratio.value = 6; lim.attack.value = 0.003; lim.release.value = 0.12; g.gain.value = 0.6; bay = f('highpass', 50); [bay, f('lowpass', 5000), lim, g, master()].reduce((a, b) => (a.connect(b), b)); return bay;
}
/** 音は既定で鳴らす。ブラウザは最初に操作されるまで音を止めるので、そのときは最初のクリックかキー操作で鳴り始める */
const soundText = () => { $('sound').textContent = !snd ? '音を出す' : audio.state === 'running' ? '音を止める' : '音: クリックで開始'; };
async function soundOn() {
  try { if (!audio) { audio = new AudioContext(); audio.onstatechange = soundText; await audio.audioWorklet.addModule('data:text/javascript;charset=utf-8,' + encodeURIComponent(SOUND_WORKLET)); } audio.resume(); if (snd) return; snd = new AudioWorkletNode(audio, 'exhaust', { numberOfInputs: 0, numberOfOutputs: 2, outputChannelCount: [1, 1] }); snd.connect(listener(), 0); snd.connect(front(), 1); soundTable(); soundText(); } catch (e) { $('sound').textContent = '音を出せません'; console.error(e); }
}
$('sound').onclick = () => { if (snd && audio.state === 'running') { snd.disconnect(); snd = null; audio.suspend(); soundText(); } else soundOn(); };
for (const t of ['pointerup', 'keydown']) addEventListener(t, e => { if (snd && !(e.target.closest && e.target.closest('#sound')) && audio.state !== 'running') audio.resume(); });

// ───── 3D + 粒子 ─────
let gpu = null, viewTh = 0, subN = 24, lastT = 0, chartsDirty = true, grainP = new Float32Array(720).fill(NaN), lastG = null, grainM = 0;
async function startGPU() {
  const fail = t => { $('nogpu').hidden = false; $('nogpu').textContent = t + ' 性能計算とグラフはそのまま使えます。'; };
  if (!navigator.gpu) return fail('このブラウザでは WebGPU が使えないため、3D とガス粒子を表示できません。最新の Chrome か Edge で開いてください。');
  const ad = await navigator.gpu.requestAdapter(); if (!ad) return fail('WebGPU に対応した GPU が見つからないため、3D とガス粒子を表示できません。');
  const dev = await ad.requestDevice(); dev.lost.then(i => { if (i.reason !== 'destroyed') { gpu = null; fail('GPU との接続が切れました。ページを再読み込みしてください。'); } }); dev.onuncapturederror = e => { console.error('GPU', e.error.message); if (!gpu) return; gpu = null; fail('GPU の処理でエラーが起きたため、3D 表示を止めました。'); $('gasMsg').textContent = 'GPU エラー: ' + e.error.message.split('\n')[0]; }; // 最初のエラーで止め、表示を点滅させない
  gpu = { dev, scene: new Scene(dev, $('gl')) }; rebuild(); gpu.scene.preset(Q.get('cam') || 'engine');
}
/** 寸法だけが変わったとき: 粒とクランクを動かしたまま、形を差し替える。セルの大きさが大きく変わったときだけ作り直す */
function morph() { if (!gpu) return; const G = buildLayout(P, geo, gpu.G); if (G.regions.length !== gpu.G.regions.length || G.regions.some(r => r.ns0 > 1.7 * r.ns || r.ns0 < r.ns / 1.7)) return rebuild(); gpu.G = G; gpu.gas.morph(G); gpu.gas.Ap = geo.Ap; gpu.scene.build(G, geo, gpu.gas); }
function rebuild() { if (!gpu) return; const first = !gpu.gas, still = drive.stopped, turning = drive.crank; geo.w = live.w; const old = gpu.gas; geo.cyl.forEach((c, i) => { c.g.V = geo.volume((viewTh + c.off) % 720, i); }); gpu.G = buildLayout(P, geo, null, +$('grains').value); gpu.gas = new GrainGas(gpu.dev, gpu.G, +$('grains').value); mapDirty = true; gpu.scene.build(gpu.G, geo, gpu.gas); if (old) old.destroy(); grainP.fill(NaN); lastG = null; gasTh = showTh = viewTh; drive.th = viewTh; drive.seed(live, cyc && cyc.stats); gpu.gas.Ap = geo.Ap; drive.lastV = null; gpu.gas.onValves = (L, W) => drive.record(L, W); { let t0 = null; gpu.gas.onHeat = (Q, T, s) => { const dt = t0 === null ? 0 : s.t - t0; t0 = s.t; drive.heat(Q, T, dt, gpu.G.regions, gpu.G.iX); }; } lag = seedW = 0; seedT = -99; asked = -1e9; drive.ecu = null; if (first) restart(); else if (RT) { drive.w = live.w; } else if (turning) { drive.w = 0; drive.start(); } else if (still) { drive.w = 0; drive.stopped = true; } }
if (['30000', '60000', '150000', '350000'].includes(Q.get('grains'))) $('grains').value = Q.get('grains'); $('grains').onchange = rebuild; $('grow').onchange = e => gpu && (gpu.scene.grow = +e.target.value); $('color').onchange = e => { gpu && (gpu.scene.mode = +e.target.value); legend(); };
document.querySelectorAll('[data-cam]').forEach(b => b.onclick = () => gpu && gpu.scene.preset(b.dataset.cam));
function legend() { $('key').innerHTML = [`<span><i style="background:#9ec7eb;opacity:.45"></i>空気だけ</span><span><i style="background:#2973ff"></i>理論空燃比の混合気</span><span><i style="background:#40f266"></i>霧のガソリン</span><span><i style="background:#cc4df2"></i>圧縮で熱い混合気</span><span>燃焼ガス 400 K <i class="r" style="width:90px;background:linear-gradient(90deg,#1f5cff,#8f52c7 19%,#fa661f 36%,#fff2c7)"></i> 2,500 K</span>`, `<span>290 K <i class="r" style="background:linear-gradient(90deg,#3b3333,#ed5c1a,#ffedbd)"></i> 2,600 K</span>`, `<span>0 <i class="r" style="background:linear-gradient(90deg,#0f3d80,#cce6ff)"></i> 1,600 m/s</span>`][+$('color').value]; }
const IDLE = { ...Object.fromEntries(['li', 'le', 'rf', 'q', 'xb', 'inj'].map(k => [k, new Float32Array(720)])) };
function traces() { if (cyc && cyc.cyl.length === geo.N) return cyc.cyl; return geo.cyl.map(() => { const o = { ...IDLE, li: new Float32Array(720), le: new Float32Array(720) }; for (let i = 0; i < 720; i++) [o.li[i], o.le[i]] = geo.camLifts(i); return o; }); }
let tr0 = null, trC = null, gpuMs = 8;
function frame(now) {
  requestAnimationFrame(frame); const wall = Math.min((now - lastT) / 1e3, 0.05); if (wall > 0) fps += (1 / wall - fps) * 0.05; lastT = now; if (document.hidden) return;
  if (gpu && gpu.gas && wall > 0) {
    if (trC !== (cyc || geo)) { trC = cyc || geo; tr0 = traces(); }
    const D = drive; { const e = ((D.th - gasTh) % 720 + 1080) % 720 - 360; gasTh = D.th; if (lag > 1e-6) lag = Math.max(0, lag - e); else viewTh = gasTh; } D.held = playing && !!RT; /* 性能計算の回転で回すのは実速度の間だけ。スローに移ったら、GPU のクランクが粒の力と負荷で回る */ D.pedal = pedalV; geo.w = D.w; const deg = D.w * 180 / Math.PI, steps = [];
    if (RT || ease) D.frozen = false; if (ease > 0) ease = Math.max(0, ease - wall / 1.5);
    if (playing && RT) realtime(wall, steps); else if (D.stopped && D.frozen) Core.shake(D, 0, 0, Math.min(wall, 0.02), P.inertia, geo.Vd * geo.N); // 止まったあとの揺れの残り
    else if (playing && D.slow) { // 始動と停止: 粒とクランクを同じ刻みで進める (先回りしない)。逆向きにも回る
      const T = wall * rate(), n = Math.max(1, Math.min(subN, Math.ceil(T / gasDt))), h = Math.min(T, n * gasDt) / n; D.th = gasTh; for (let j = 0; j < n; j++) steps.push(D.step(h, gpu.gas.mg)); viewTh = gasTh = D.th; lag = 0; gasRate += (h * n / wall - gasRate) * 0.05;
    } else if (playing) {
      // クランクは指定の速さで正確に回し、粒はそれを追いかける。1刻みは最大 gasDt に保ち、GPU が追いつかない速さでは粒だけが遅れて進む
      const turn = deg * wall * rate(); viewTh = (viewTh + turn) % 720; lag += turn; prepare();
      while (lag > 720) lag -= 720; // 遅れは1サイクル以内 (同じ角度なら同じ状態とみなす)
      const n = Math.min(subN, Math.ceil(lag / (deg * gasDt))), adv = Math.min(lag, n * deg * gasDt); lag -= adv; gasRate += (adv / (deg * wall) - gasRate) * 0.05;
      D.th = gasTh; for (let j = 0; j < n; j++) steps.push(D.step(adv / n / deg, gpu.gas.mg)); gasTh = D.th;
      if (lag < 1e-6) { lag = 0; viewTh = gasTh; }
    }
    const cond = D.at(viewTh, 1e-6), enc = gpu.dev.createCommandEncoder(), t0 = performance.now();
    cond.tba = drive.tb ? drive.tb.ang : 0; cond.fanOn = playing && P.cool === 'waterE' && live.heat && live.heat[4]; cond.spk = fast() ? [] : D.sparking(viewTh); cond.inj = fast() || lag ? new Array(16).fill(0) : P.fuel === 'carb' ? (steps[steps.length - 1] || lastStep || cond).inj : drive.c.map(c => c.injNow || 0); if (steps.length) lastStep = steps[steps.length - 1]; cond.catT = drive.Tw[63]; gpu.gas.walls(drive.Tw); gpu.gas.run(enc, steps, P, drive.parts()); gpu.gas.show(enc); showTh = gasTh; matchPhase(cond); gpu.scene.roll = $('shake').value === '1' ? D.roll : 0; gpu.scene.pose(geo, viewTh, cond, D.thr); gpu.scene.render(enc); strokeTags(); gpu.dev.queue.submit([enc.finish()]); gpu.gas.collect(measured);
    if (!timing) { timing = true; gpu.dev.queue.onSubmittedWorkDone().then(() => { timing = false; gpuMs += (performance.now() - t0 - gpuMs) * 0.1; // 画面のなめらかさを優先: GPU の1コマの時間が長引いたら計算回数を減らす (粒の進みが遅れるだけで、計算は粗くならない)
      fpsMax = Math.max(fpsMax * 0.9995, Math.min(fps, 165)); if (gpuMs > 800 / fpsMax || fps < 0.9 * fpsMax) subN = Math.max(6, Math.floor(subN * 0.95)); else if (gpuMs < 700 / fpsMax) subN = Math.min(gpu.gas.maxSub, subN + 1); }); }
  }
  const real = RT || !drive.key;
  if (snd) snd.port.postMessage({ w: P.mode === 'racing' || real ? (live.stalled ? 0 : live.w) : Math.abs(drive.w), st: drive.crank && playing ? VOL.starter : 0, r: !playing ? 0 : real ? 1 : playing ? rate() : 0, th: viewTh, ...(fc % 10 ? {} : { tn: playing ? mechTones() : [] }) });
  if (mapDirty && gpu && gpu.gas) { gpuMaps(); } fc++; hud(); if (playing) flow(wall); if ((mapDirty || fc % 6 === 0) && onScreen(mapView.cv)) mapView.draw(); mapDirty = false; if (chartsDirty && fc % 15 === 0) { chartsDirty = false; results(); table(); plots.forEach(p => p.draw(fast() ? NaN : viewTh)); } else if (fc % 4 === 0) plots.forEach(p => onScreen(p.cv) && p.draw(fast() ? NaN : viewTh));
}
const drive = new GrainDrive(geo, Core); let pedalV = 0, lastStep = null, slow = false, showTh = 0, gasTh = 0, lag = 0, gasRate = 0, slowW = 0, seedW = 0, seedT = -99, asked = -1e9; // 角度 °: 粒の現在位置、クランクからの遅れ。seedW, seedT: 前に性能計算の状態を写したときの回転とスロットル、asked: 写す状態を頼んだ時刻
/** 始動と停止は実速度で見せる。粒の計算は GPU の上限 (約 1/13) があるので、その間のクランクは性能計算の回転で動かし、落ち着いたら設定した速さまで 1.5 秒かけて下げて粒に引き渡す */
let RT = null, ease = 0; // RT: { t: 経過 s, ok: 落ち着いてからの時間 s, m: 回転のならし }、ease: 速さを下げている残り 1〜0
/** 冷えて止まった状態から始動し直す (起動時と、プリセットを変えたとき) */
function restart() {
  cyc = null; if (snd) snd.hold = null; solver.postMessage({ cmd: 'init', params: P, ver: ++ver, start: true }); live = { ...live, w: 6, thr: 0, stalled: true, th: undefined };
  drive.stats = null; drive.knock = 0; drive.hot = [480, 400, 363, 368, 0]; for (const c of drive.c) c.kn = 0; ignite();
}
let followT = -1e9; const follow = () => { followT = performance.now(); RT = RT ? { ...RT, t: Math.min(RT.t, 0.3), ok: 0 } : { t: 0, ok: 0, m: live.w }; ease = 0; }, nBroken = () => (live.gk || []).filter(x => x >= 1).length + (live.bent || []).flat().filter(Boolean).length;
const ignite = () => { speedSet = 0; /* 始動したら実速度のまま。スローにするのは、つまみを動かしたときだけ */ drive.w = 0; drive.start(); drive.runup = false; if (!gpu) return; RT = { t: 0, ok: 0, m: 0, start: true }; ease = 0; live = { ...live, w: live.stalled ? 6 : live.w, stalled: false, crank: true, bent: null, gk: null }; solver.postMessage({ cmd: 'snap', ver, cold: true }); };
function realtime(wall, steps) {
  const D = drive, w = live.stalled ? 0 : live.w, deg = w * 180 / Math.PI, hold = () => { D.w = w; D.crank = !!live.crank; D.stopped = D.runup = false; }; RT.t += wall; hold(); geo.w = w;
  viewTh += deg * wall * Math.min(1, live.rt || 1); if (live.th !== undefined) { const e = ((live.th - viewTh) % 720 + 1080) % 720 - 360; viewTh += Math.abs(e) > 90 && deg < 3000 ? e : e * 0.1; } viewTh = (viewTh + 720) % 720;
  lag = (viewTh - gasTh + 720) % 720; if (deg > 30) { const n = Math.min(subN, Math.ceil(lag / (deg * gasDt))), adv = Math.min(lag, n * deg * gasDt); D.th = gasTh; for (let j = 0; j < n; j++) { steps.push(D.step(adv / n / deg, gpu.gas.mg)); hold(); } gasTh = D.th; lag -= adv; gasRate += (adv / (deg * wall) - gasRate) * 0.05; }
  D.roll = live.roll || 0; D.rollV = live.rollV || 0; D.wb = w; if (RT.t < 0.3) return;
  if (live.stalled) { D.w = 0; D.crank = false; D.stopped = true; D.frozen = true; RT = null; solver.postMessage({ cmd: 'snap', ver, cold: true }); return; }
  if (!D.key || live.crank || !cyc) return; RT.m += (w - RT.m) * Math.min(1, wall / 0.25); RT.ok = Math.abs(w - RT.m) < 0.02 * w && Math.abs(live.thr - (P.mode === 'load' ? P.throttle : pedalV)) < 1 ? RT.ok + wall : 0; if (P.mode === 'racing' && pedalV < 1 && w * 9.5493 > P.idleRpm + 1500) { RT.ok = 0; RT.t = Math.min(RT.t, 7); } /* アクセルを戻して落ちてくる途中。計算が混んで知らせが止まっていても、落ち着いたとはみなさない */
  if (RT.ok > 0.5 || RT.t > 8) ask(); // 落ち着いたら、性能計算の状態を粒に写す
}
let speedSet = +$('speed').value, speedDrag = false; // speedSet: 選んだ速さ (10の何乗か)。始動や停止で速さが変わる間は、つまみも実際の速さへ動く
const rate = () => { const r = 10 ** speedSet; return RT ? 1 : ease > 0 ? r ** (1 - ease) : (drive.slow || drive.runup) && !drive.stopped ? Math.max(r, 0.1) : r; },  fast = () => Math.abs(drive.w) / 2 / Math.PI * rate() > 5, rateText = r => r > 0.99 ? '実速度' : '1/' + fmt(+(1 / r).toPrecision(2), 1 / r < 9.95 ? 1 : 0).replace(/[,.]0$|,/g, ''); // fast: 目で追えない速さ
let shownRate = 0; const showSpeed = () => { const r = shownRate = rate(); if (!speedDrag) $('speed').value = Math.log10(r); const t = rateText(r), ms = r * 1e3; $('speedOut').textContent = t; $('timeScale').children[0].textContent = 'タイムスケール\n' + t; $('timeScale').children[1].textContent = `画面の1秒 =\nエンジンの ${ms > 999 ? '1 秒' : fmt(ms, ms < 9.95 ? 1 : 0) + ' ms'}`; }; $('speed').oninput = () => { speedSet = +$('speed').value; ease = 0; showSpeed(); }; $('speed').onpointerdown = () => { speedDrag = true; }; for (const t of ['pointerup', 'pointercancel']) addEventListener(t, () => { speedDrag = false; }); showSpeed();
/** 各気筒の下に、気筒番号と今の行程を出す */
const STROKE = [['膨張', '#ffd9a0'], ['排気', '#f58a55'], ['吸気', '#7db8ff'], ['圧縮', '#dd8bf7']];
function strokeTags() {
  const box = $('strokes'), G = gpu.G, hide = fast(); while (box.children.length < 20) box.append(document.createElement('span'));
  { const el = box.children[16], q = gpu.scene.injP && gpu.scene.project(gpu.scene.injP); el.hidden = !q; if (q) { { const t = P.fuel === 'carb' ? 'キャブレター ▸' : 'インジェクター ▸'; if (el.textContent !== t) { el.textContent = t; el.style.color = '#f2c545'; } } el.style.transform = `translate(${q[0].toFixed(1)}px,${q[1].toFixed(1)}px) translate(calc(-100% - 6px),-50%)`; } }
  ['O2センサー', 'O2センサー (後)', '排気温センサー'].forEach((t, i) => { const el = box.children[17 + i], p = gpu.scene.sensP && gpu.scene.sensP[i], q = p && gpu.scene.project(p); el.hidden = !q; if (!q) return; if (el.textContent !== t) { el.textContent = t; el.style.color = '#c9d2dc'; } el.style.transform = `translate(${q[0].toFixed(1)}px,${q[1].toFixed(1)}px) translate(${i === 2 ? '6px' : 'calc(-100% - 6px)'},-50%)`; });
  for (let i = 0; i < 16; i++) { const el = box.children[i], q = !hide && i < geo.N && gpu.scene.project(G.banks.length > 1 ? G.W(i, [0, G.H0 + 175, G.zc[i]]) : [0, -95, G.zc[i]]); el.hidden = !q; if (!q) continue;
    const k = Math.floor(((viewTh + geo.cyl[i].off) % 720) / 180) % 4, t = `${i + 1} ${STROKE[k][0]}`; el.style.transform = `translate(${q[0].toFixed(1)}px,${q[1].toFixed(1)}px) translate(-50%,0)`; if (el.textContent !== t) { el.textContent = t; el.style.color = STROKE[k][1]; } }
}
/** 表示中の粒とクランクの角度がずれているときも、筒内の行程がピストンと合うように描く: 高さをピストンに合わせ、燃焼割合と温度は性能計算の値を使う */
function matchPhase(cond) {
  const d = ((viewTh - showTh) % 720 + 720) % 720, off = d > 20 && d < 700 && cyc, gh = d ? drive.at(showTh, 1e-6).h : cond.h; gpu.scene.hs = cond.h.map((h, i) => gh[i] > 0 ? h / gh[i] : 1); gpu.scene.bx = []; gpu.scene.bT = [];
  if (off) { const x = cyc.full.xb, burnt = Math.max(x[60], x[120], x[179]); // 失火・燃料カットのサイクルでは 0
    geo.cyl.forEach((c, i) => { const a = Math.floor((viewTh + c.off) % 720); gpu.scene.bT[i] = cyc.full.T[a]; gpu.scene.bx[i] = a > 600 || a < 180 ? x[a] : a < 350 ? burnt : burnt * Math.max(0.05, 1 - (a - 350) / 100); }); }
}
/** 性能計算に、今の瞬間の状態 (管と筒内のガス、炎、弁、ターボ、ECU) を頼む。th: その角度を通る瞬間 */
function ask(th) { if (performance.now() - asked < 1500) return; asked = performance.now(); solver.postMessage({ cmd: 'snap', ver, th }); }
/** 停止したときと始動するとき、性能計算の筒内と管のガスを粒に写す。実速度の間は粒の流れが追いつかず、止まるまでの空転で掃き出されたはずの混合気と燃えたガスが粒には残り、次の始動で圧縮されて燃えてしまうため */
function rinse(s) {
  const D = drive; if (!s || !gpu || !gpu.gas || s.cyl.length !== geo.N || !(RT || D.stopped)) return; D.th = gasTh = viewTh = s.th; lag = 0; lastG = null; D.c.forEach(c => { c.kn = 0; });
  gpu.gas.fill(s, geo, null).forEach((T, r) => { if (r >= gpu.G.iX && r < gpu.G.regions.length) D.Tw[r] = T; }); if (D.crank) { D.start(); D.runup = false; } // 始動の燃料の量は、写した後にもう一度渡す
}
/** 届いた状態を粒とクランクに写す。このあとは、GPU のクランクが粒の力と負荷だけで回る */
function land(s) {
  const at = asked; asked = -1e9; const D = drive; if (!s || !gpu || !cyc || !D.key || s.cyl.length !== geo.N || (!RT && (D.slow || D.stopped))) return;
  if (RT && at < followT) return; // 頼んだ後にアクセルが動いた。古い状態を写すと、粒だけ元の回転に取り残される
  if (RT && RT.t < 8 && Math.abs(s.w / RT.m - 1) > 0.03) { RT.ok = 0; RT.m = s.w; return; } // 計算が混んで回転の知らせが遅れていただけで、まだ落ち着いていない
  if (RT) { RT = null; viewTh = s.th; D.wb = NaN; if (speedSet < -0.02) ease = 1; }
  geo.vvt = s.vvt; geo.vvtE = s.vvtE; D.crank = D.runup = D.stopped = false; D.seed(s, cyc.stats); D.th = gasTh = s.th; D.roll = s.roll; D.rollV = s.rollV; D.isc = s.isc; D.p34 = [s.col.p, s.main.p[0]]; D.Tex = s.col.T; lag = (viewTh - s.th + 720) % 720; if (lag > 360) { lag = 0; viewTh = s.th; } lastG = null;
  gpu.gas.fill(s, geo, D.ecu).forEach((T, r) => { if (r >= gpu.G.iX && r < gpu.G.regions.length) D.Tw[r] = T; }); D.Tw[63] = s.catT || 700; gpuMaps(); seedW = slowW = s.w; seedT = s.thr; D.cutN = 2; // 粒の燃料が吸気管に行き渡るまでの2サイクルは、馬力を測らない
}
/** スロットルなどを変えて性能計算が落ち着いたら、その状態を粒に写す (1/1000 では、回転が変わりきるのに何十分もかかるため) */
function prepare() {
  slowW += (live.w - slowW) * 0.05; if (drive.runup) { if (drive.w > 0.85 * live.w || drive.tCrank > 3) drive.runup = false; seedW = slowW = live.w; seedT = live.thr; return; } // 始動直後の吹け上がりは、粒の力だけで回す
  if (!cyc || live.stalled || drive.slow || drive.frozen || live.w < 60 || rate() > 1 / 30 || cyc.stats.settle || !drive.key || Math.abs(live.w - slowW) > 0.01 * slowW) return;
  if (Math.abs(slowW - seedW) > 0.15 * seedW || Math.abs(live.thr - seedT) > 2) ask(viewTh);
}
let gasDt = 11e-6, fps = 60, fpsMax = 60, timing = false, fc = 0; const onScreen = c => { const r = c.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; };
function measured(s, m, map, p34) { { const q = cyc && cyc.stats; drive.ve0 = q && Math.abs(drive.w / live.w - 1) < 0.12 && Math.abs(map / q.map - 1) < 0.12 ? q.ve * 101325 / q.map : 0; } /* 粒の側の校正は、2つの計算が同じ運転状態のときだけ */ drive.feed(m, map, p34, s.y); const th = Math.floor(s.th) % 720, p = m[0].p; grainM = m.reduce((a, x) => a + x.n, 0); if (lastG !== null) { const d = (th - lastG.th + 720) % 720; if (d < 60) for (let k = 1; k <= d; k++) grainP[(lastG.th + k) % 720] = lastG.p + (p - lastG.p) * k / d; } lastG = { th, p }; }

// ───── 表示 ─────
const tq = (v, d = 1) => unit === 'old' ? [fmt(v / KGF, d), 'kgf·m', fmt(v, 0) + ' N·m'] : [fmt(v, 0), 'N·m', fmt(v / KGF, 1) + ' kgf·m'], pw = v => unit === 'old' ? [fmt(v / PS, 0), 'PS', fmt(v / 1e3, 0) + ' kW'] : [fmt(v / 1e3, 0), 'kW', fmt(v / PS, 0) + ' PS'];
function hud() {
  if (rate() !== shownRate) showSpeed(); { const off = drive.stopped || !drive.key || (P.mode === 'racing' && live.stalled), t = drive.crank ? '始動中…' : broken() ? '修理して始動' : off ? 'スターター' : 'エンジン停止'; if ($('starter').textContent !== t) $('starter').textContent = t; }
  const race = P.mode === 'racing', fromGrain = !RT && Math.abs(drive.w / live.w - 1) < 0.2 && drive.stats, g = !drive.key || drive.stopped || drive.crank || live.crank ? null : fromGrain, sv = !drive.key || drive.stopped || live.crank || !cyc || cyc.stats.settle ? null : cyc.stats, pwr = (n, x) => `\n${n} ` + (!x ? '—' : x.torque < 0 ? `エンジンブレーキ ${tq(-x.torque)[0]} ${tq(0)[1]}` : `${tq(x.torque)[0]} ${tq(x.torque)[1]} / ${pw(x.power)[0]} ${pw(x.power)[1]}`), // 粒が落ち着くまでは出さない
     shownW = race ? live.w : drive.w; $('rpm').textContent = fmt(race && live.stalled ? 0 : Math.abs(Math.round(shownW * 30 / Math.PI / 10) * 10)); tachDial(race && live.stalled ? 0 : Math.abs(shownW * 30 / Math.PI)); if (fc % 6) return;
  $('hudT').textContent = injWarn(P) + (bentText() ? `⚠ 弁がピストンに当たって曲がった (${bentText()})\n` : '') + (gkText() ? `⚠ ヘッドガスケットが抜けた (${gkText()})\n` : '') + (broken() ? '「修理して始動」で直ります\n' : '') + ((race ? live.stalled : drive.stopped) ? (drive.key ? 'エンストしました' : '停止中') + ' — スターターで始動\n' : drive.crank ? 'セルモーターで始動中 (実速度)\n' : !drive.key ? '停止中 (実速度)\n' : drive.runup ? '吹け上がり中 (時間の速さを一時的に 1/10 以上にしています)\n' : '') + `スロットル ${fmt(race ? live.thr : drive.thr)} %\n吸気圧 ${fmt(live.map / 1e3)} kPa` + ecuText() + (atLimit() && sv ? `\n⚠ レブリミットで${Core.revSpark(P) ? '点火' : '燃料'}カット中${best.w > 0 ? `\n最高出力を保持 ${bestText()}` : ' (馬力は測らない)'}` : pwr('性能計算', sv) + pwr('粒', g)) + (best.w > 0 && !(atLimit() && sv) ? `\nここまでに測った最高 ${bestText()}` : '') + (race ? '' : `\n走行負荷 ${tq(Core.roadLoad(P, geo.Vd * geo.N, drive.w))[0]} ${tq(0)[1]} (車速の目安 ${fmt(kmh(drive.w))} km/h)`) + (drive.tb ? `\n過給圧 ${fmt((drive.tb.bv.p - Core.airP(P)) / 98066.5, 2)} kgf/cm²、タービン ${fmt(Math.round(drive.tb.w * 9.5493e-3))} 千rpm${cyc && cyc.stats.Tcmp ? `\n吸気の温度 ${fmt(cyc.stats.Tcmp - 273)} → ${fmt(cyc.stats.Tin - 273)} ℃` : ''}` : '') + (race ? `\n粒のエンジン ${fmt(Math.round(drive.w * 30 / Math.PI / 10) * 10)} rpm` : '') + `\n排気 ${fmt(drive.Tex - 273)} ℃ (同調の最適 ${(t => t > 373 && t < 1500 ? fmt(t - 273) + ' ℃' : '— 長さが合わない')(drive.tuning().Topt)})\n管壁 ${fmt(drive.Tw[gpu ? gpu.G.iX : 0] - 273)} ℃、同調 ${fmt(Math.round(drive.tuning().rpm / 50) * 50)} rpm${sensText()}\nデトネーション ${drive.knock > 0.02 ? fmt(drive.knock * 100) + ' %' : 'なし'}` + (drive.cut && !(atLimit() && Core.revSpark(P)) ? '\n燃料カット中' : '') + (fast() ? '\n1番気筒 —' : `\n1番気筒 ${fmt(viewTh)}° ${['膨張', '排気', '吸気', '圧縮'][Math.floor(viewTh / 180) % 4]}`);
  slow = live.rt < (slow ? 0.95 : 0.88); $('hudSlow').classList.toggle('on', slow); if (slow) $('hudSlow').textContent = `計算が実時間の ${fmt(live.rt * 100)} %`; // 境目で点滅しないよう、出す値と消す値をずらす
  $('timeScale').children[2].textContent = gpu && playing && !drive.stopped && gasRate < 0.9 * rate() && lag > 0 ? `粒の流れは ${rateText(gasRate)} (計算が追いつく速さ)` : '';
  if (gpu && playing) $('gasMsg').textContent = `ガス ${fmt(gpu.gas.target)} 粒、1粒 = ${fmt(gpu.gas.mg * 1e9, 0)} µg、筒内 ${fmt(grainM / geo.N)} 粒/気筒、クランク 毎分${fmt(rate() * drive.w * 30 / Math.PI)}回転、${fmt(fps)} fps`;
}
// ───── アナログメーター ─────
const GAUGE = [ // 名前、最小、最大、目盛りの間隔、赤い範囲 [から, まで]、小数、単位。油圧とブーストの単位は kgf/cm² (SI では kPa)
  { n: () => P.cool.startsWith('air') ? 'エンジン温度' : '水温', r: () => P.cool.startsWith('air') ? [50, 300, 50, [[250, 300]]] : [40, 130, 10, [[110, 130]]], u: () => '℃', v: () => live.heat ? live.heat[2] - 273.15 : NaN, d: 0 },
  { n: () => '油温', r: () => [40, 160, 20, [[140, 160]]], u: () => '℃', v: () => live.heat ? live.heat[3] - 273.15 : NaN, d: 0 },
  { n: () => '油圧', r: () => unit === 'old' ? [0, 8, 1, [[0, 1]]] : [0, 800, 100, [[0, 100]]], u: () => unit === 'old' ? 'kgf/cm²' : 'kPa', v: () => (live.heat && !live.stalled ? Core.oilPress(P, live.w, live.heat[3]) : 0) * (unit === 'old' ? 1 : 98.0665), d: 1 },
  { n: () => 'ブースト', r: () => { const t = P.turbo ? Math.max(1, Math.ceil((P.boost + 0.3) * 2) / 2) : 1; return unit === 'old' ? [-1, t, t > 1.5 ? 0.5 : 0.25, []] : [-100, t * 100, t > 1.5 ? 50 : 25, []]; }, u: () => unit === 'old' ? 'kgf/cm²' : 'kPa', v: () => live.stalled || !(live.map > 0) ? 0 : (live.map - Core.airP(P)) / (unit === 'old' ? 98066.5 : 1e3), d: 2 },
  { n: () => 'A/F', r: () => [10, 20, 2, [[16, 20]]], u: () => '空燃比', v: () => live.sens && !live.stalled && live.sens.T > Core.O2_HOT ? Math.min(20, Math.max(10, live.sens.lam * Core.AFR)) : NaN, d: 1, quiet: () => live.cut || atLimit() || !drive.key }, // 排気管の広帯域 O2 センサーで測る値。センサーが温まるまでは出さない。燃料カット中は薄くて当たり前なので警告しない
];
const gAng = (r, v) => -130 + 260 * Math.min(1.02, Math.max(-0.02, (v - r[0]) / (r[1] - r[0]))), gPt = (a, R) => [100 + R * Math.sin(a * Math.PI / 180), 100 - R * Math.cos(a * Math.PI / 180)].map(x => x.toFixed(1)).join(' ');
/** 文字盤を描く。r: [最小, 最大, 目盛りの間隔, 赤い範囲]、many: 数字を付ける目盛りの数の上限 */
function dial(el, r, name, unitText, many, low) {
  let s = `<circle cx="100" cy="100" r="96" class="face"/>`; for (const [a, b] of r[3]) s += `<path d="M${gPt(gAng(r, a), 86)}A86 86 0 ${gAng(r, b) - gAng(r, a) > 180 ? 1 : 0} 1 ${gPt(gAng(r, b), 86)}" class="red"/>`;
  const n = Math.round((r[1] - r[0]) / r[2]), step = Math.ceil(n / many); for (let k = 0; k <= n * 2; k++) { const v = r[0] + r[2] * k / 2, a = gAng(r, v), big = k % 2 === 0; s += `<path d="M${gPt(a, big ? 76 : 82)}L${gPt(a, 90)}" class="${big ? 'big' : 'tick'}"/>`; if (big && (k / 2) % step === 0) { const [x, y] = gPt(a, 61).split(' '); s += `<text x="${x}" y="${+y + 5}">${+v.toFixed(2)}</text>`; } }
  el.innerHTML = `<svg viewBox="0 0 200 200" role="img" aria-label="${name}">${s}<text x="100" y="${low ? 158 : 131}" class="name">${low ? unitText : name}</text><g class="needle"><path d="M97 116L99 22H101L103 116Z"/></g><circle cx="100" cy="100" r="8" class="hub"/>${low ? '' : `<text x="100" y="160" class="val"></text><text x="100" y="177" class="unit">${unitText}</text>`}</svg>`;
}
/** タコメーター: 目盛りはレブリミットの少し上まで、赤はレブリミットから */
function tachDial(rpm) {
  const el = $('tachDial'), L = P.revLimit / 1e3, r = [0, Math.max(6, Math.ceil(L + 0.7)), 1, [[L, Math.max(6, Math.ceil(L + 0.7))]]], key = '' + r; if (el.dataset.key !== key) { dial(el, r, 'タコメーター', '×1000 rpm', 13, true); el.dataset.key = key; }
  el.querySelector('.needle').style.transform = `rotate(${gAng(r, rpm / 1e3).toFixed(1)}deg)`;
}
function gauges() {
  const box = $('gauges'); GAUGE.forEach((g, i) => {
    let el = box.children[i]; if (!el) { el = document.createElement('div'); el.className = 'gauge'; box.append(el); } const r = g.r(), key = g.n() + g.u() + r;
    if (el.dataset.key !== key) { // 文字盤。範囲や単位が変わったときだけ描き直す
      dial(el, r, g.n(), g.u(), 6); el.dataset.key = key;
    }
    const v = g.v(), t = Number.isFinite(v) ? fmt(Math.abs(v) < 0.5 * 10 ** -g.d ? 0 : v, unit === 'old' || i < 2 || i > 3 ? g.d : 0) : '—', o = el.querySelector('.val'), bad = r[3].some(([a, b]) => v >= a && v <= b) && !(live.stalled && i === 2) && !(g.quiet && g.quiet()); if (o.textContent !== t) o.textContent = t; el.classList.toggle('bad', bad);
    el.querySelector('.needle').style.transform = `rotate(${gAng(r, Number.isFinite(v) ? v : r[0]).toFixed(1)}deg)`;
  });
}
// ───── 直近10秒の出力とブースト (性能計算の値。画面の時間で流れる) ─────
let best = { w: 0, rpm: 0 }; const bestText = () => `${pw(best.w)[0]} ${pw(0)[1]} / ${fmt(Math.round(best.rpm / 50) * 50)} rpm`;
const FLOW = { t: 0, xs: [], w: [], b: [], top: 0, low: 0, keep: 0, okT: -9 }, flowX = () => FLOW.xs.map(t => t - FLOW.t), flowK = () => unit === 'old' ? [1 / PS, 1 / 98066.5] : [1e-3, 1e-3];
const flowPlots = [
  new Plot($('flow'), { title: '軸出力', unit: '', hold: () => best.w > 0 ? [best.w * flowK()[0], `最高 ${bestText()}`] : null, noCursor: true, xs: flowX, xr: [-10, 0], xUnit: '秒', xd: 1, base: 0, empty: '始動を待っています', yr: () => [FLOW.low * flowK()[0], FLOW.top * flowK()[0]], series: [{ name: '軸出力', color: '--s1', get: () => FLOW.w.map(v => v * flowK()[0]) }] }),
  new Plot($('flow'), { title: 'ブースト計', unit: '', digits: 2, noCursor: true, xs: flowX, xr: [-10, 0], xUnit: '秒', xd: 1, base: 0, empty: '始動を待っています', yr: () => [-101325 * flowK()[1], (P.turbo ? Math.max(P.boost + 0.3, 1) : 0.2) * 98066.5 * flowK()[1]], series: [{ name: '吸気圧 − 大気圧', color: '--s1', get: () => FLOW.b.map(v => v * flowK()[1]) }] }),
];
/** 1コマ進める。点は毎秒20個。縦軸は広がるだけで縮まない (プリセットを替えたら戻す) */
function flow(dt) {
  const F = FLOW, off = P.mode === 'racing' ? live.stalled : drive.stopped, s = cyc && cyc.stats; F.t += dt;
  if (!F.xs.length || F.t - F.xs[F.xs.length - 1] >= 0.05) {
    const ok = s && !live.crank && !atLimit() && (P.mode === 'racing' ? !s.cut && !s.settle && s.miss === 0 : !s.off); if (off || live.crank) F.keep = 0; else if (ok) { F.keep = s.power; F.okT = F.t; } const w = off ? 0 : atLimit() && best.w > 0 ? best.w : atLimit() || !s || s.settle || cyc.ver !== ver || F.t - F.okT < 1 ? F.keep : 0; /* 噴射しているサイクルだけを測る。測れない間は最後の値を保って線をつなぐ。アクセルを戻して1秒を超える燃料カットは、出力なしで 0 */ F.xs.push(F.t); F.w.push(w); F.b.push(off ? 0 : live.map - Core.airP(P)); while (F.xs[1] < F.t - 10) for (const k of ['xs', 'w', 'b']) F[k].shift();
    const q = 20 * PS; if (!F.top) { F.top = 100 * PS; F.low = -q; } { const m = Math.max(w || 0, best.w * 1.08); if (m > F.top) F.top = Math.ceil(m / q) * q; } if (w < F.low) F.low = Math.floor(w / q) * q;
  }
  if (fc % 2) return; const o = unit === 'old'; flowPlots.forEach((p, i) => onScreen(p.cv) && p.draw());
  if (fc % 6 === 0) gauges(); if (fc % 12 === 0) { const w = F.w[F.w.length - 1], b = F.b[F.b.length - 1] * flowK()[1], set = (p, h) => { const l = p.el.querySelector('.legend'); if (l.innerHTML !== h) l.innerHTML = h; }; set(flowPlots[0], atLimit() && best.w > 0 ? `<span>最高を保持</span><b>${pw(best.w)[0]}<small>${pw(0)[1]}</small></b>` : atLimit() && P.mode === 'racing' ? '<b>—</b>' : `<b>${pw(w)[0]}<small>${pw(0)[1]}</small></b>`); set(flowPlots[1], `<span>${b < -0.005 ? '負圧' : b > 0.005 ? '過給' : ''}</span><b>${fmt(Math.abs(b), o ? 2 : 0)}<small>${o ? 'kgf/cm²' : 'kPa'}</small></b>`); }
}
const buf = {}, nan720 = new Float32Array(720).fill(NaN), tr = k => cyc ? cyc.full[k] : nan720, sc = (k, m) => () => { if (!cyc) return null; const a = tr(k), o = buf[k + m] || (buf[k + m] = new Float32Array(720)); for (let i = 0; i < 720; i++) o[i] = a[i] * m; return o; };
const grain = m => { const o = new Float32Array(720); return () => { for (let i = 0; i < 720; i++) o[i] = grainP[i] * m; return o; }; };
const xt = k => () => cyc && cyc.xt && { a: cyc.xt[k].a, n: cyc.xt[k].n, L: cyc.xt[k].L };
const C = $('charts'), plots = [
  new Plot(C, { title: '1番気筒の筒内圧力', unit: 'bar', digits: 2, zero: true, series: [{ name: '管・燃焼モデル', color: '--s1', get: sc('p', 1e-5) }, { name: 'ガス粒子の実測', color: '--s2', get: grain(1e-5) }] }),
  new Plot(C, { title: 'P-V 線図', unit: 'bar', digits: 2, zero: true, log: true, closed: true, xs: sc('V', 1e6), x0: 0, xUnit: 'cc', series: [{ name: '筒内圧', color: '--s1', get: sc('p', 1e-5) }] }),
  new Plot(C, { title: 'バルブリフトとカム', unit: 'mm', digits: 2, zero: true, series: [{ name: 'カムが指示する位置', color: '--axis', get: () => { const a = sc('ci', 1e3)(), b = sc('ce', 1e3)(); return a && a.map((v, i) => Math.max(v, b[i])); } }, { name: '吸気弁', color: '--s1', get: sc('li', 1e3) }, { name: '排気弁', color: '--s2', get: sc('le', 1e3) }] }),
  new Plot(C, { title: '筒内温度', unit: 'K', zero: true, series: [{ name: '平均', color: '--s1', get: sc('T', 1) }, { name: '既燃ガス', color: '--s2', get: () => { const a = tr('Tb'), x = tr('xb'); return a.map((v, i) => (i < 180 - P.evo || i > 600) && x[i] > 0.02 ? v : NaN); } }, { name: '未燃ガス', color: '--s3', get: () => { const a = tr('Tu'), x = tr('xb'); return a.map((v, i) => i > 540 || (i < 180 - P.evo && x[i] < 0.98) ? v : NaN); } }] }),
  new Plot(C, { title: '弁直前の管内圧力', unit: 'kPa', digits: 1, series: [{ name: '吸気側', color: '--s1', get: sc('pi', 1e-3) }, { name: '排気側', color: '--s2', get: sc('pe', 1e-3) }] }),
  new Plot(C, { title: 'バルブ通過流量 (負は逆流)', unit: 'g/s', digits: 1, zero: true, series: [{ name: '吸気', color: '--s1', get: sc('mi', 1e3) }, { name: '排気', color: '--s2', get: sc('me', 1e3) }] }),
  new WaveMap(C, { title: '吸気管の圧力波 (1番)', top: 'タンク', bottom: '吸気弁', get: xt(0) }),
  new WaveMap(C, { title: 'エキマニ枝管の圧力波 (1番)', top: '排気弁', bottom: '集合部', get: xt(1) }),
  new WaveMap(C, { title: 'フロントパイプ〜リアピースの圧力波', top: '集合部', bottom: '後端', get: xt(2) }),
  new Plot(C, { title: '排気出口の流量', unit: 'g/s', digits: 1, series: [{ name: '出口', color: '--s1', get: () => { if (!cyc) return null; const o = new Float32Array(720); for (let i = 0; i < 720; i++) o[i] = cyc.tail[i * 2] * 1e3; return o; } }] }),
];
const gkText = () => (live.gk || []).map((x, i) => x >= 1 ? `${i + 1}番` : '').filter(Boolean).join('、'), broken = () => bentText() || gkText();
const bentText = () => (live.bent || []).map((b, i) => b[0] || b[1] ? `${i + 1}番${b[0] && b[1] ? '吸排気' : b[0] ? '吸気' : '排気'}` : '').filter(Boolean).join('、');
function results() {
  if (!cyc) return; const s = cyc.stats, t = tq(s.torque), w = pw(s.power), racing = P.mode === 'racing', cut = s.tInj < 1e-5, kn = cut ? '燃料カット' : s.misfire ? '失火' : s.knock > 0.02 ? '⚠ 発生' : 'なし';
  const T = [['軸トルク', ...(atLimit() ? ['—', t[1], 'レブリミット中'] : s.settle ? ['—', t[1], '測定中'] : t)], ['軸出力', ...(!atLimit() ? (s.off ? ['—', w[1], s.settle ? '測定中' : '燃料カット中'] : w) : best.w > 0 ? [pw(best.w)[0], w[1], `最高 (${fmt(Math.round(best.rpm / 50) * 50)} rpm)`] : ['—', w[1], 'レブリミット中'])], ['クランク軸の仕事', fmt(s.Wshaft), 'J', `ガス ${fmt(s.Wgas)} − 摩擦 ${fmt(s.Wfric)} − 動弁 ${fmt(s.Wvalve)}`], ['回転数', fmt(s.rpm), 'rpm'], ['体積効率', fmt(s.ve * 100, 1), '%'], ['空燃比 (A/F)', fmt(s.lam * Core.AFR, 1), '', 'λ ' + fmt(s.lam, 2)], ['噴射時間', fmt(s.tInj * 1e3, 1), 'ms', `使用率 ${fmt(s.duty * 100)} %`, s.duty > 0.95],
    ['吸気圧', fmt(s.map / 1e3), 'kPa'], ...(Core.usesMaf(P) ? [['エアフロ', fmt(s.maf * 1e3) + (s.maf * 1e3 > 0.98 * P.mafMax ? ' (上限)' : ''), 'g/s']] : []), ...(P.turbo ? [['過給圧', fmt(s.boost / 98066.5, 2), 'kgf/cm²'], ['タービン回転', fmt(s.tbw * 9.5493e-3), '千rpm'], ['タービン前の排気圧', fmt((s.p3 - Core.airP(P)) / 98066.5, 2), 'kgf/cm²'], ['過給後の吸気温度', fmt(s.tbT - 273.15), '℃']] : []), ['点火時期', fmt(s.spark), '° BTDC'], ['火花のエネルギー', fmt(s.sparkE * 1e3), 'mJ', s.miss ? `失火 ${fmt(s.miss * 100)} % ` : ''], ['最大筒内圧', fmt(s.pmax / 98066.5, 1), 'kgf/cm²', fmt(s.pmax / 1e5, 1) + ' bar'], ['50%燃焼位置', fmt(s.ca50, 1), '° ATDC'], ['燃料消費率', fmt(s.bsfc * PS / 1e3), 'g/PS·h', fmt(s.bsfc) + ' g/kWh'], ['排気ガス温度', fmt(s.egt - 273.15), '℃'],
    ...(s.ex ? (e => [['排気抵抗 (集合部の圧力)', fmt((e[0] - Core.airP(P)) / 1e3, 1), 'kPa', (+P.cat ? `管 前 ${fmt((e[0] - e[1]) / 1e3, 1)} / 触媒 ${fmt((e[1] - e[2]) / 1e3, 1)} / 管 後 ${fmt((e[2] - e[3]) / 1e3, 1)}` : `管 ${fmt((e[0] - e[3]) / 1e3, 1)}`) + (P.silN ? ` / サイレンサー ${fmt((e[3] - Core.airP(P)) / 1e3, 1)}` : '')], ...(+P.cat ? [['触媒の温度 (前 → 後)', fmt(e[4] - 273.15) + ' → ' + fmt(e[5] - 273.15), '℃']] : []), ['排気の出口の温度', fmt(e[6] - 273.15), '℃', `${P.silN ? 'サイレンサー' : '管'}の入口側 ${fmt(e[7] - 273.15)} ℃`]])(s.ex) : []),
    ['曲がった弁', bentText() || 'なし', '', bentText() ? 'ピストンに当たった' : '', !!bentText()], ['ヘッドガスケット', gkText() ? '⚠ 抜けた' : fmt(s.pmax / 1e5 / Core.gasketLim(P, s.Tc) * 100), gkText() ? '' : '%', gkText() || `上限 ${fmt(Core.gasketLim(P, s.Tc))} bar (目安)`, !!gkText() || s.pmax / 1e5 > Core.gasketLim(P, s.Tc)], ['バルブジャンプ', s.jump > 1e-4 ? '⚠ ' + fmt(s.jump * 1e3, 2) : 'なし', s.jump > 1e-4 ? 'mm' : '', '', s.jump > 1e-4], ['カムの遅れ', fmt(s.lagMin, 1) + '〜' + fmt(s.lagMax, 1), '°', '', s.lagMax - s.lagMin > 4], [P.cool.startsWith('air') ? 'フィンの根元の温度' : '冷却水の温度', fmt(s.Tc - 273.15), '℃', s.fan ? '電動ファン作動中' : '', s.Tc > (P.cool.startsWith('air') ? 523 : 383)], ['燃焼室の壁の温度', fmt(s.Th - 273.15), '℃', 'シリンダー ' + fmt(s.Tl - 273.15) + ' ℃', s.Th > 573], ['油温', fmt(s.To - 273.15), '℃', '', s.To > 418], ['油圧', fmt(s.oilP, 1), 'kgf/cm²', '', s.oilP < 1], ['ブロックの重さ (目安)', fmt(Core.blockKg(P)), 'kg', `上限 ${Core.BLOCK[P.block].lim} bar (目安)`, s.pmax / 1e5 > Core.BLOCK[P.block].lim], ['サージング (揺れ幅)', fmt(s.surge * 1e3, 1), 'mm', '', s.surge > 2e-3], [s.misfire || cut ? '燃焼' : 'ノック', kn, '', '', !cut && (s.misfire || s.knock > 0.02)]];
  $('tiles').innerHTML = T.map(([a, b, c, d, x]) => `<div class="tile${x ? ' alert' : ''}"><span>${a}</span><b>${b}</b><em>${c || ''}</em>${d ? `<small>${d}</small>` : ''}</div>`).join('');
  // 常に同じ大きさの帯。燃料カット中など割合が出せないときは直前の割合を薄く残す
  const F = s.fuel * Core.LHV, ok = s.fuel > 2e-6 && s.qf > 0.3 * F;
  if (ok) { const b = Math.max(0, s.W - s.fmep * geo.Vd * geo.N), fr = Math.max(0, s.W - b), wl = Math.max(0, s.qw), v = [b, fr, wl, Math.max(0, F - b - fr - wl)], sum = v.reduce((x, y) => x + y, 0); share = v.map((x, i) => share ? share[i] + (x / sum - share[i]) * (racing ? 0.2 : 0.6) : x / sum); }
  drawBalance(ok, racing);
}
let share = null; const SEG = [['軸の仕事', '--s1'], ['摩擦', '--s2'], ['筒内壁の冷却', '--s3'], ['排気・未燃焼分', '--s4']];
$('balance').innerHTML = `<div class="seg">${SEG.map(([, c]) => `<div tabindex="0" style="flex:1 1 0;background:var(${c});${c === '--s4' ? 'color:#0b0b0b' : ''}"></div>`).join('')}</div><div class="legend">${SEG.map(([n, c]) => `<span><i class="sq" style="background:var(${c})"></i><span>${n}</span></span>`).join('')}</div>`;
function drawBalance(ok, racing) {
  const v = share || [0.25, 0.25, 0.25, 0.25], box = $('balance'), seg = box.querySelectorAll('.seg > div'); box.style.opacity = ok ? 1 : 0.4;
  seg.forEach((d, i) => { const n = i === 0 && racing ? '回転の加速' : SEG[i][0]; d.style.flexGrow = Math.max(v[i], 0.0001); d.textContent = share && v[i] > 0.06 ? fmt(v[i] * 100) + '%' : ''; d.title = `${n} ${fmt(v[i] * 100, 1)}%`; });
  box.querySelector('.legend > span > span').textContent = racing ? '回転の加速' : '軸の仕事';
}
const COLS = [['V', '容積 cc', 1e6, 1], ['p', '筒内圧 bar', 1e-5, 3], ['T', '温度 K', 1, 0], ['xb', '燃焼割合', 1, 3], ['li', '吸気リフト mm', 1e3, 2], ['le', '排気リフト mm', 1e3, 2], ['pi', '吸気圧 kPa', 1e-3, 1], ['pe', '排気圧 kPa', 1e-3, 1], ['mi', '吸気流量 g/s', 1e3, 2], ['me', '排気流量 g/s', 1e3, 2], ['tq', '瞬時トルク N·m', 1, 1]];
function table() { if (!$('tableBox').open || !cyc) return; let h = '<table><tr><th>角度 °</th>' + COLS.map(c => `<th>${c[1]}</th>`).join('') + '</tr>'; for (let i = 0; i < 720; i += 10) h += `<tr><td>${i}</td>` + COLS.map(c => `<td>${fmt(tr(c[0])[i] * c[2], c[3])}</td>`).join('') + '</tr>'; $('table').innerHTML = h + '</table>'; }
$('tableBox').ontoggle = table;
function save(name, rows) { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['\ufeff' + rows.map(r => r.join(',')).join('\r\n')], { type: 'text/csv' })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); }
$('csv').onclick = () => cyc && save('cycle.csv', [['角度 deg', ...COLS.map(c => c[1])], ...Array.from({ length: 720 }, (_, i) => [i, ...COLS.map(c => (tr(c[0])[i] * c[2]).toPrecision(6))])]);

// ───── 性能曲線 ─────
/** 性能曲線を測る回転: 1,000 rpm から 500 rpm ごとに、少なくとも 8,000 rpm、それより回るエンジンはレブリミットまで */
const sweepRpms = P => Array.from({ length: Math.max(15, Math.ceil(P.revLimit / 500) - 1) }, (_, i) => 1000 + i * 500); let RPMS = sweepRpms(P); const sw = (f, w) => () => { const d = w ? prevSweep : sweep; return d && d.map(s => s ? f(s) : NaN); }; let swPlots = [];
const refOf = k => () => { const n = Object.keys(REF).find(n => baseName.startsWith(n)); return n && k ? RPMS.map(r => { const q = REF[n].find(q => q[0] === r); return q ? k(q) : NaN; }) : null; }; // 選んだプリセットのカタログ値
function buildSweep() { $('sweepCharts').replaceChildren(); const o = unit === 'old'; swPlots = [['軸トルク', o ? 'kgf·m' : 'N·m', s => s.torque / (o ? KGF : 1), 1, q => q[1] / (o ? KGF : 1)], ['軸出力', o ? 'PS' : 'kW', s => s.power / (o ? PS : 1e3), 0, q => q[2] * 1e3 / (o ? PS : 1e3)], ['体積効率', '%', s => s.ve * 100, 1]].map(([title, u, f, digits, k]) => new Plot($('sweepCharts'), { title, unit: u, digits, plain: true, noCursor: true, xs: () => RPMS, xUnit: 'rpm', empty: '「計算する」を押してください', series: [{ name: '前回', color: '--axis', get: sw(f, 1) }, { name: '今回', color: '--s1', get: sw(f) }, ...(k && refOf(k)() ? [{ name: 'カタログ', color: '--s2', get: refOf(k) }] : [])] })); swPlots.forEach(p => p.draw()); sweepText(); }
let sweepSec = 0;
function sweepText() { if (sweeping || !sweep) return; const ok = sweep.filter(Boolean); if (!ok.length) return; const b = ok.reduce((a, s) => s.torque > a.torque ? s : a), c = ok.reduce((a, s) => s.power > a.power ? s : a), t = tq(b.torque), w = pw(c.power); $('sweepMsg').textContent = `計算 ${fmt(sweepSec, 1)} 秒`; const o = unit === 'old', m = ok.reduce((a, s) => s.boost > a.boost ? s : a), big = (n, v, u, x, r) => `<div><span>${n}</span><b>${v}<small>${u}</small></b><span>${x ? x + ' / ' : ''}${fmt(r)} rpm</span></div>`; $('sweepBig').innerHTML = big('最高出力', w[0], w[1], w[2], c.rpm) + big('最大トルク', t[0], t[1], t[2], b.rpm) + (P.turbo ? big('最大ブースト', fmt(m.boost / (o ? 98066.5 : 1e3), o ? 2 : 0), o ? 'kgf/cm²' : 'kPa', '', m.rpm) : ''); }
$('sweep').onclick = () => {
  if (sweeping) return; sweeping = true; $('sweep').disabled = true; if (sweep) prevSweep = sweep; RPMS = sweepRpms(P); sweep = RPMS.map(() => null); const params = Object.assign({}, P, { learn: false, mode: 'fixed', throttle: 100, dx: Math.max(40, P.dx) }), n = Math.max(1, Math.min(6, (navigator.hardwareConcurrency || 4) >> 1)), t0 = performance.now(); let next = 0, done = 0; const msg = () => $('sweepMsg').textContent = `計算中 ${done} / ${RPMS.length}`; msg();
  for (let k = 0; k < n; k++) { const w = new Worker(workerURL), go = () => { if (next < RPMS.length) { const id = next++; w.postMessage({ id, cmd: 'point', params: Object.assign({}, params, { rpm: RPMS[id] }) }); } else w.terminate(); }; const end = () => { done++; msg(); swPlots.forEach(p => p.draw()); if (done === RPMS.length) { sweeping = false; $('sweep').disabled = false; sweepSec = (performance.now() - t0) / 1e3; sweepText(); } go(); }; w.onmessage = e => { sweep[e.data.id] = e.data.s; end(); }; w.onerror = end; go(); }
};
$('csvSweep').onclick = () => { if (sweep) save('sweep.csv', [['rpm', 'トルク kgf·m', 'トルク N·m', '出力 PS', '出力 kW', '体積効率 %', '点火時期 BTDC'], ...sweep.map((s, i) => s ? [RPMS[i], (s.torque / KGF).toFixed(2), s.torque.toFixed(1), (s.power / PS).toFixed(1), (s.power / 1e3).toFixed(1), (s.ve * 100).toFixed(1), s.spark.toFixed(1)] : [RPMS[i]])]); else $('sweepMsg').textContent = '先に「計算する」を押してください'; };
$('unit').onchange = e => { unit = e.target.value; buildSweep(); results(); };
function retheme() { Colors.refresh(); chartsDirty = true; swPlots.forEach(p => p.draw()); }
$('theme').onclick = () => { const r = document.documentElement, d = r.dataset.theme ? r.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme:dark)').matches; r.dataset.theme = d ? 'light' : 'dark'; retheme(); }; matchMedia('(prefers-color-scheme:dark)').onchange = retheme; addEventListener('resize', retheme);
Colors.refresh(); sync(); legend(); buildSweep(); if (needCal) calMaps(false); startGPU().catch(e => { console.error(e); $('gasMsg').textContent = String(e); }); if (!Q.has('mute')) soundOn(); requestAnimationFrame(t => { lastT = t; frame(t); });
/** 操作ログ: 操作と、そのときのエンジンの状態を1行ずつ書き出す。start.cmd で開くと、Chrome がこの行を log フォルダのファイルに自動で残す (外へは送らない) */
{
  const ALL = CONTROLS.flatMap(g => g[2]), two = n => String(n).padStart(2, '0'), stamp = () => { const d = new Date(); return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}.${Math.floor(d.getMilliseconds() / 100)}`; };
  const mood = () => !drive.key ? '停止操作' : drive.crank || live.crank ? '始動中' : drive.stopped || live.stalled ? 'エンスト' : broken() ? '破損' : atLimit() ? 'レブリミット' : '運転';
  const state = () => { const s = cyc && cyc.stats, n = x => Number.isFinite(x) ? x : NaN; return `${mood()} 計算 ${Math.round(live.w * 9.5493)} rpm / 粒 ${Math.round(drive.w * 9.5493)} rpm、スロットル ${n(live.thr).toFixed(0)} %、吸気圧 ${(live.map / 1e3).toFixed(0)} kPa、λ ${s ? n(s.lam).toFixed(2) : '—'}、失火 ${s ? s.miss : '—'}、${RT ? '実速度' : '1/' + Math.round(1 / Math.max(rate(), 1e-4))}、計算の速さ ${Math.round((live.rt || 0) * 100)} %`; };
  const log = (kind, text) => console.info(`OPLOG ${stamp()} [${kind}] ${text} | ${state()}`);
  const nameOf = e => { const k = Object.keys(inputs).find(k => inputs[k] === e), c = k && ALL.find(c => c[0] === k); return c ? c[1] : e.getAttribute('aria-label') || (e.labels && e.labels[0] && e.labels[0].firstChild.textContent.trim().slice(0, 30)) || e.id || e.tagName; };
  const set = () => { const o = {}; for (const c of ALL) if (P[c[0]] !== D[c[0]]) o[c[0]] = P[c[0]]; return JSON.stringify(o); };
  addEventListener('change', e => { const t = e.target; if (!t || t.type === 'file' || !('value' in t)) return; const v = t.type === 'checkbox' ? t.checked : t.tagName === 'SELECT' && t.selectedOptions[0] ? t.selectedOptions[0].textContent.trim() : t.value; log('操作', `${nameOf(t)} = ${v}`); if (t.id === 'preset') setTimeout(() => log('設定', set()), 500); }, true); // つまみは、離したときの値だけ残す
  addEventListener('click', e => { const b = e.target.closest && e.target.closest('button, summary'); if (b) log('操作', `「${b.textContent.trim().slice(0, 30)}」を押す`); }, true);
  let was = '', msg = '', wasRpm = 0, tick = 0, ped = 0; setInterval(() => { if (pedalV !== ped) { log('操作', `アクセル ${pedalV} %`); ped = pedalV; } const g = $('gasMsg').textContent; if (g !== msg) { msg = g; if (g && !g.startsWith('ガス ')) log('表示', g.slice(0, 200)); } const m = mood(); if (m !== was) { log('状態', `${was || '開始'} → ${m}`); was = m; } else if (++tick % 40 === 0 && Math.abs(live.w - wasRpm) > 0.03 * wasRpm) { log('経過', ''); wasRpm = live.w; } }, 250);
  addEventListener('error', e => log('エラー', `${e.message} (${(e.filename || '').split('/').pop()}:${e.lineno})`)); addEventListener('unhandledrejection', e => log('エラー', String(e.reason && e.reason.stack || e.reason).slice(0, 400)));
  log('開始', `${new Date().toLocaleDateString('ja-JP')} プリセット ${$('preset').selectedOptions[0] ? $('preset').selectedOptions[0].textContent : ''} ${set()}`);
}
