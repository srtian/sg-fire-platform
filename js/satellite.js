// ==================== 进攻卫星 · V4.0 稳健收帆（纳指动态杠杆）====================
// 纯前端：数据来自 data/satellite_history.json（首次打开该 tab 时才懒加载），
// 引擎与研究仓 Strict-L2 参考实现逐日一致（T+1 收盘执行：新加坡早晨看信号 → 当晚美股 MOC）。
// 本模块独立于 FIRE 主引擎；IPS 预算只读取 decide.js 中已有的 latestLiquid()/fireGate()。
(function () {
  'use strict';

  const SAT_KEY = 'sg_fire_satellite_v1';
  const HIST_URL = 'data/satellite_history.json';

  // ---------- 预设 / 区间 ----------
  const PRESETS = {
    v4:   { label: 'V4.0 稳健收帆（推荐）', kind: 'trend', ma: [180, 220], band: 0.02, tv: 0.30, lmax: 1.75, beta: 10, dbDown: 0.25, dbUp: 0.35,
            desc: '双均线(180/220)滞后 ±2% × 目标波动率 30% × 利率感知杠杆上限 1.75x（利率每升 1% 上限降 0.1x，最低 1x）' },
    v4c:  { label: 'V4.0 保守零新参', kind: 'trend', ma: [180, 220], band: 0.02, tv: 0.30, lmax: 1.50, beta: 0, dbDown: 0.25, dbUp: 0.35,
            desc: '不含利率项，杠杆上限固定 1.5x，参数最少、最稳' },
    v3:   { label: 'V3.0 PRD 原版', kind: 'trend', ma: [180, 220], band: 0.02, tv: 0.30, lmax: 2.00, beta: 0, dbDown: 0.25, dbUp: 0.35,
            desc: '原 PRD：上限 2x，无利率项（高利率期融资成本拖累更大）' },
    v0:   { label: 'V0 原版 3x（参考）', kind: 'v0', lmax: 3.0, beta: 0, dbDown: 0, dbUp: 0,
            desc: 'MA50/150 全破位清仓，vol60/vol20 缩放至 3x；每日调仓，仅作对照（近似）' },
    qqq:  { label: 'QQQ 买入持有', kind: 'bh', lmax: 1, beta: 0, dbDown: 0, dbUp: 0, desc: '基准：不择时不加杠杆' }
  };
  const RANGES = {
    all:  ['2000-01-03', '2026-12-31', '2000–2026 全周期'],
    dot:  ['2000-01-03', '2002-12-31', '2000–02 互联网泡沫'],
    gfc:  ['2007-01-01', '2009-12-31', '2007–09 金融危机'],
    mid:  ['2015-01-01', '2024-12-31', '2015–24 十年牛市'],
    oos:  ['2022-01-01', '2026-12-31', '2022–26 样本外']
  };
  const CRISES = [
    ['2000–02 互联网泡沫', '2000-03-10', '2002-10-09'],
    ['2008 金融危机', '2007-10-31', '2009-03-09'],
    ['2018 Q4 缩表', '2018-09-20', '2018-12-24'],
    ['2020-03 新冠闪崩', '2020-02-19', '2020-03-23'],
    ['2022 加息熊市', '2021-11-19', '2022-12-28'],
    ['2025–26 近期', '2025-01-01', '2026-12-11']
  ];

  // ---------- 状态 ----------
  let H = null;            // history
  let P = null;            // prepared arrays
  let histLoading = false;
  let ui = { preset: 'v4', range: 'all', lag: 'L2', log: true, cfg: null };
  let charts = { eq: null, dd: null };
  let saved = loadSaved();

  function loadSaved() {
    const d = { stack: 'A', budget: 38000, other: 20000, free: 0,
      px: { QQQM: 260, QLD: 72, 'IB01.L': 119, 'XNAS.L': 60.3, 'LQQ.PA': 8.1, EURUSD: 1.08 },
      sh: { x1: 0, x2: 0, cash: 0 } };
    try {
      const r = JSON.parse(localStorage.getItem(SAT_KEY) || 'null');
      if (r) { Object.assign(d, r); d.px = Object.assign({}, d.px, r.px || {}); d.sh = Object.assign({}, d.sh, r.sh || {}); }
    } catch (e) {}
    return d;
  }
  function save() { try { localStorage.setItem(SAT_KEY, JSON.stringify(saved)); } catch (e) {} }
  window.getSatelliteState = () => JSON.parse(JSON.stringify(saved));
  window.setSatelliteState = s => { if (s && typeof s === 'object') { saved = Object.assign(saved, s); save(); } };

  // ---------- 引擎 ----------
  function levToW(L) {              // -> [cash, 1x, 2x, 3x]
    L = Math.max(0, Math.min(3, L));
    if (L <= 1e-12) return [1, 0, 0, 0];
    if (L <= 1) return [1 - L, L, 0, 0];
    if (L <= 2) return [0, 2 - L, L - 1, 0];
    return [0, 0, 3 - L, L - 2];
  }
  const wToLev = w => w[1] + 2 * w[2] + 3 * w[3];
  function deadband(lc, lt, dn, up) {
    if (lt <= 1e-9 && lc > 1e-9) return true;
    if (lt > 1e-9 && lc <= 1e-9) return true;
    if (lc - lt >= dn - 1e-12) return true;
    if (lt - lc >= up - 1e-12) return true;
    return false;
  }
  function prep(h) {
    const n = h.d.length, nz = x => (x == null ? NaN : x);
    const p = Float64Array.from(h.p), r1 = Float64Array.from(h.r1, nz), r2 = Float64Array.from(h.r2, nz),
          r3 = Float64Array.from(h.r3, nz), rf = Float64Array.from(h.irx);
    const rc = new Float64Array(n);
    for (let i = 0; i < n; i++) rc[i] = Math.max((i ? rf[i - 1] : rf[0]) - 0.0015, 0) / 252;
    const cum = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) cum[i + 1] = cum[i] + p[i];
    return { n, d: h.d, p, r1, r2, r3, rf, rc, cum };
  }
  function ma(P, w, i, minP) {      // 简单均线；minP=1 为扩展窗口（与研究仓一致）
    const cnt = Math.min(w, i + 1);
    if (cnt < minP) return NaN;
    return (P.cum[i + 1] - P.cum[i + 1 - cnt]) / cnt;
  }
  function vol(P, w, i, minValid) {
    let s = 0, s2 = 0, c = 0;
    for (let k = Math.max(0, i - w + 1); k <= i; k++) { const x = P.r1[k]; if (x === x) { s += x; s2 += x * x; c++; } }
    if (c < minValid || c < 2) return NaN;
    const m = s / c;
    return Math.sqrt(Math.max(0, (s2 - c * m * m) / (c - 1))) * Math.sqrt(252);
  }
  function signals(P, cfg) {        // 因果目标杠杆序列
    const n = P.n, L = new Float64Array(n), S1 = new Float64Array(n), S2 = new Float64Array(n), LM = new Float64Array(n), V = new Float64Array(n);
    if (cfg.kind === 'bh') { L.fill(1); return { L, S1, S2, LM, V }; }
    if (cfg.kind === 'v0') {
      for (let i = 0; i < n; i++) {
        const m50 = ma(P, 50, i, 50), m150 = ma(P, 150, i, 150), v20 = vol(P, 20, i, 20), v60 = vol(P, 60, i, 60);
        V[i] = v20; LM[i] = 3;
        if (!(m50 === m50) || !(m150 === m150) || !(v20 > 1e-8) || !(v60 === v60)) { L[i] = 0; continue; }
        L[i] = (P.p[i] < m50 && P.p[i] < m150) ? 0 : Math.min(3, Math.max(0, 3 * Math.min(1, v60 / v20)));
      }
      return { L, S1, S2, LM, V };
    }
    const [w1, w2] = cfg.ma, b = cfg.band;
    let sf = P.p[0] >= ma(P, w1, 0, 1) ? 1 : 0, ss = P.p[0] >= ma(P, w2, 0, 1) ? 1 : 0;
    for (let i = 0; i < n; i++) {
      const p = P.p[i], m1 = ma(P, w1, i, 1), m2 = ma(P, w2, i, 1);
      if (sf === 1 && p < (1 - b) * m1) sf = 0; else if (sf === 0 && p > (1 + b) * m1) sf = 1;
      if (ss === 1 && p < (1 - b) * m2) ss = 0; else if (ss === 0 && p > (1 + b) * m2) ss = 1;
      S1[i] = sf; S2[i] = ss;
      const v = vol(P, 20, i, 5); V[i] = v;
      const lm = cfg.beta > 0 ? Math.min(cfg.lmax, Math.max(1.0, cfg.lmax - cfg.beta * Math.max(0, P.rf[i]))) : cfg.lmax;
      LM[i] = lm;
      const raw = (!(v === v) || v <= 1e-6) ? lm : Math.min(cfg.tv / v, lm);
      L[i] = raw * 0.5 * (sf + ss);
    }
    return { L, S1, S2, LM, V };
  }
  function simulate(P, cfg, lag) {
    const n = P.n, sg = signals(P, cfg), L = sg.L, v0 = cfg.kind === 'v0', tc = 0.0015;
    const rets = new Float64Array(n), lev = new Float64Array(n), reb = new Uint8Array(n), exitF = new Uint8Array(n);
    let w = levToW(L[0]), queued = null;
    const act = (lc, lt) => v0 || deadband(lc, lt, cfg.dbDown, cfg.dbUp);
    const trade = (wn, t, lc, lt) => {
      let g = 0; for (let j = 0; j < 4; j++) g += Math.abs(wn[j] - w[j]);
      reb[t] = 1; if (lc > 1e-9 && lt <= 1e-9) exitF[t] = 1;
      return tc * g;
    };
    if (cfg.kind === 'bh') {
      for (let t = 1; t < n; t++) { rets[t] = P.r1[t]; lev[t] = 1; }
      return { rets, lev, reb, exitF, L, sg, w: [0, 1, 0, 0], queued: null };
    }
    for (let t = 1; t < n; t++) {
      let cost = 0;
      if (lag === 'L1') {
        const lt = L[t - 1], lc = wToLev(w);
        if (act(lc, lt)) { const wn = levToW(lt); cost = trade(wn, t, lc, lt); w = wn; }
      } else {
        if (queued !== null) { const lt = queued, lc = wToLev(w), wn = levToW(lt); cost = trade(wn, t, lc, lt); w = wn; queued = null; }
        const lt = L[t - 1], lc = wToLev(w);
        if (act(lc, lt)) queued = lt;
      }
      lev[t] = wToLev(w);
      const rv = [P.rc[t], P.r1[t], P.r2[t], P.r3[t]].map(x => (x === x ? x : 0));
      let gr = 0; for (let j = 0; j < 4; j++) gr += w[j] * rv[j];
      rets[t] = (1 - cost) * (1 + gr) - 1;
      const den = 1 + gr;
      w = den > 1e-9 ? w.map((x, j) => x * (1 + rv[j]) / den) : [1, 0, 0, 0];
    }
    return { rets, lev, reb, exitF, L, sg, w, queued };
  }
  function idxRange(P, a, b) {
    let i0 = 0, i1 = P.n - 1;
    while (i0 < P.n && P.d[i0] < a) i0++;
    while (i1 > 0 && P.d[i1] > b) i1--;
    return [i0, i1];
  }
  function metrics(P, rets, lev, reb, exitF, i0, i1) {
    const n = i1 - i0 + 1;
    if (n < 5) return null;
    let nav = 1, peak = 1, mdd = 0, s = 0, s2 = 0, se = 0, se2 = 0, rb = 0, cash = 0, ex = 0;
    const eq = new Float64Array(n), dd = new Float64Array(n);
    for (let k = 0; k < n; k++) {
      const i = i0 + k, r = rets[i], e = r - P.rf[i] / 252;
      nav *= 1 + r; if (nav > peak) peak = nav; const d = nav / peak - 1; if (d < mdd) mdd = d;
      eq[k] = nav; dd[k] = d;
      s += r; s2 += r * r; se += e; se2 += e * e;
      if (reb) rb += reb[i]; if (exitF) ex += exitF[i]; if (lev && lev[i] <= 1e-9) cash++;
    }
    const days = (Date.parse(P.d[i1]) - Date.parse(P.d[i0])) / 864e5;
    const years = Math.max(days / 365.25, n / 252);
    const mean = s / n, sd = Math.sqrt(Math.max(0, (s2 - n * mean * mean) / (n - 1)));
    const me = se / n, sde = Math.sqrt(Math.max(0, (se2 - n * me * me) / (n - 1)));
    const cagr = Math.pow(nav, 1 / years) - 1;
    return { mult: nav, cagr, mdd, vol: sd * Math.sqrt(252), sharpe: sde > 1e-12 ? me / sde * Math.sqrt(252) : 0,
      calmar: mdd < -1e-9 ? cagr / Math.abs(mdd) : 0, tradesYr: rb / years, exits: ex, cashPct: cash / n, years, eq, dd, n };
  }
  window.SatEngine = { prep, simulate, metrics, signals, levToW, deadband, PRESETS, idxRange };  // 供测试

  // ---------- 工具 ----------
  const $ = id => document.getElementById(id);
  const pct = (x, d = 1) => (x * 100).toFixed(d) + '%';
  const fx = (x, d = 2) => Number(x).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  const usd = x => '$' + Math.round(x).toLocaleString('en-US');
  function curCfg() { return Object.assign({}, PRESETS[ui.preset], ui.cfg || {}); }

  // ---------- 渲染骨架 ----------
  function skeleton() {
    const root = $('satelliteRoot'); if (!root || root.dataset.ready) return;
    root.dataset.ready = '1';
    root.innerHTML = `
    <div class="card-surface p-4 sm:p-6">
      <div class="flex items-start justify-between gap-3 flex-wrap">
        <div class="min-w-0">
          <h2 class="text-lg sm:text-xl font-extrabold text-slate-900">进攻卫星 · V4.0 稳健收帆</h2>
          <p class="text-xs sm:text-sm text-slate-500 mt-1">纳指趋势 × 目标波动率 × 利率感知杠杆。只占总资产的小仓位卫星；不替代 VWRA 核心。每天约 3 分钟，一年约 5 次交易。</p>
        </div>
        <span id="satAsOf" class="text-[11px] px-2 py-1 rounded-full bg-slate-100 text-slate-600 font-semibold shrink-0">加载中…</span>
      </div>
      <div id="satLive" class="mt-4"></div>
    </div>

    <div class="card-surface p-4 sm:p-6">
      <h3 class="font-bold text-slate-900 text-base">下单计算器</h3>
      <p class="text-xs text-slate-500 mt-1">填入你的实际持仓与券商报价（本机保存，数据不上传），自动算出今晚该买卖多少股。</p>
      <div id="satCalc" class="mt-4"></div>
    </div>

    <div class="card-surface p-4 sm:p-6">
      <div class="flex items-center justify-between gap-2 flex-wrap">
        <h3 class="font-bold text-slate-900 text-base">交互式回测</h3>
        <span class="text-[11px] text-slate-500">含 15bp 双边成本、真实 T+1 收盘执行，避免未来函数</span>
      </div>
      <div id="satControls" class="mt-3 space-y-3"></div>
      <div id="satKpis" class="grid grid-cols-2 lg:grid-cols-6 gap-2.5 mt-4"></div>
      <div class="mt-4">
        <div class="flex items-center justify-between mb-1"><span class="text-xs font-semibold text-slate-600">净值曲线（起点 = 1）</span>
          <button type="button" id="satLogBtn" class="text-[11px] px-2 py-1 rounded-md border border-slate-200 text-slate-600">对数坐标</button></div>
        <div class="relative h-60 sm:h-72"><canvas id="satEqChart"></canvas></div>
      </div>
      <div class="mt-4">
        <span class="text-xs font-semibold text-slate-600">回撤</span>
        <div class="relative h-40 sm:h-48"><canvas id="satDdChart"></canvas></div>
      </div>
    </div>

    <div class="card-surface p-4 sm:p-6">
      <h3 class="font-bold text-slate-900 text-base">六大危机表现</h3>
      <p class="text-xs text-slate-500 mt-1">区间内最大回撤：策略 vs QQQ 买入持有（随上方预设变化）。</p>
      <div id="satCrises" class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 mt-3"></div>
      <h3 class="font-bold text-slate-900 text-base mt-6">逐年收益热力图</h3>
      <div id="satHeat" class="mt-2 overflow-x-auto -mx-1 px-1"></div>
    </div>

    <div class="card-surface p-4 sm:p-6" id="satPlaybook"></div>`;
    $('satLogBtn').addEventListener('click', () => { ui.log = !ui.log; renderBacktest(); });
  }

  // ---------- 实盘信号 ----------
  function liveState() {
    const cfg = PRESETS.v4, r = simulate(P, cfg, 'L2'), i = P.n - 1, sg = r.sg;
    // 虚拟补一步：昨晚排队的 MOC 已在最新收盘成交，再用最新收盘信号对照持仓
    let w = r.w;
    if (r.queued !== null) w = levToW(r.queued);
    const held = wToLev(w), lt = sg.L[i];
    const queue = deadband(held, lt, cfg.dbDown, cfg.dbUp) ? lt : null;
    const price = P.p[i], m1 = ma(P, 180, i, 1), m2 = ma(P, 220, i, 1), b = cfg.band;
    return { date: P.d[i], price, m1, m2, s1: sg.S1[i], s2: sg.S2[i], vol: sg.V[i], rf: P.rf[i], lm: sg.LM[i], lt, held, queue, b,
      trig1: sg.S1[i] ? (1 - b) * m1 : (1 + b) * m1, trig2: sg.S2[i] ? (1 - b) * m2 : (1 + b) * m2 };
  }
  function renderLive() {
    const s = liveState(); window.__satLive = s;
    $('satAsOf').textContent = `数据至 ${s.date}`;
    const wt = levToW(s.lt), tone = s.lt < 1e-9 ? ['bg-rose-50 border-rose-200 text-rose-800', '空仓信号：100% 放回现金类 ETF（IB01.L）']
      : s.lt < 1 ? ['bg-amber-50 border-amber-200 text-amber-900', '轻仓：部分 QQQ，其余现金类']
      : s.lt < 1.9 ? ['bg-emerald-50 border-emerald-200 text-emerald-900', '进攻：QQQ 为主，叠少量 2x']
      : ['bg-emerald-50 border-emerald-200 text-emerald-900', '满进攻：以 2x 为主'];
    const act = s.queue === null ? `<b>今晚不用动</b>（持仓杠杆 ${s.held.toFixed(2)}x 与目标 ${s.lt.toFixed(2)}x 在容忍带内）`
      : `<b>今晚需调仓</b>：由 ${s.held.toFixed(2)}x → ${s.queue.toFixed(2)}x，美股收盘前挂 MOC`;
    const row = (k, v, sub) => `<div class="rounded-lg bg-slate-50 px-3 py-2"><div class="text-[11px] text-slate-500">${k}</div><div class="font-bold num text-slate-900 text-sm">${v}</div>${sub ? `<div class="text-[10px] text-slate-400">${sub}</div>` : ''}</div>`;
    const pos = (px, m, st) => `${px > m ? '+' : ''}${((px / m - 1) * 100).toFixed(1)}%（${st ? '多头' : '空头'}）`;
    $('satLive').innerHTML = `
      <div class="rounded-xl border ${tone[0]} p-4">
        <div class="flex items-center justify-between gap-3 flex-wrap">
          <div><div class="text-[11px] opacity-70">目标杠杆 L</div><div class="text-3xl font-extrabold num">${s.lt.toFixed(2)}x</div></div>
          <div class="text-sm font-semibold flex-1 min-w-[12rem]">${tone[1]}<div class="text-xs font-normal mt-1">目标仓位：现金类 ${pct(wt[0], 0)} · 1x ${pct(wt[1], 0)} · 2x ${pct(wt[2], 0)}</div></div>
        </div>
        <div class="text-sm mt-3 pt-3 border-t border-black/10">${act}</div>
      </div>
      <div class="grid grid-cols-2 lg:grid-cols-4 gap-2 mt-3">
        ${row('QQQ 收盘', '$' + fx(s.price), s.date)}
        ${row('MA180', '$' + fx(s.m1), pos(s.price, s.m1, s.s1))}
        ${row('MA220', '$' + fx(s.m2), pos(s.price, s.m2, s.s2))}
        ${row('20 日波动率', pct(s.vol), '目标 30%')}
        ${row('3M 国债利率', pct(s.rf, 2), '融资成本参考')}
        ${row('杠杆上限', s.lm.toFixed(2) + 'x', '1.75 − 10×利率')}
        ${row(s.s1 ? 'MA180 失守线' : 'MA180 重新入场线', '$' + fx(s.trig1), s.s1 ? '收盘跌破即减仓' : '收盘站上才加')}
        ${row(s.s2 ? 'MA220 失守线' : 'MA220 重新入场线', '$' + fx(s.trig2), s.s2 ? '收盘跌破即减仓' : '收盘站上才加')}
      </div>
      <p class="text-[11px] text-slate-500 mt-2">信号以美股收盘价计算；新加坡早晨（约 06:30）查看，当晚美股收盘前执行。均线按 ±2% 滞后带切换，避免来回打脸。</p>`;
  }

  // ---------- 下单计算器 ----------
  const STACKS = {
    A: { name: '栈 A：美国上市（< US$55k）', x1: 'QQQM', x2: 'QLD', cash: 'IB01.L', ccy: { QQQM: 'USD', QLD: 'USD', 'IB01.L': 'USD' }, us: ['QQQM', 'QLD'] },
    B: { name: '栈 B：欧洲上市（≥ US$55k，免美国遗产税）', x1: 'XNAS.L', x2: 'LQQ.PA', cash: 'IB01.L', ccy: { 'XNAS.L': 'USD', 'LQQ.PA': 'EUR', 'IB01.L': 'USD' }, us: [] }
  };
  function calcInputs() {
    const k = STACKS[saved.stack], pxKey = [k.x1, k.x2, k.cash];
    const inp = (id, v, step, label, sens) => `<label class="block"><span class="text-[11px] text-slate-500">${label}</span>
      <input id="${id}" type="number" inputmode="decimal" step="${step}" value="${v}" ${sens ? 'data-sensitive="true"' : ''} class="mt-0.5 w-full rounded-lg border border-slate-200 px-2.5 py-2 text-sm num focus:outline-none focus:ring-2 focus:ring-emerald-500"></label>`;
    const cur = t => k.ccy[t] === 'EUR' ? '€' : '$';
    return `
      <div class="flex gap-2 mb-3">${['A', 'B'].map(x => `<button type="button" data-stack="${x}" class="satStack flex-1 text-xs font-semibold rounded-lg border px-2 py-2 ${saved.stack === x ? 'bg-slate-900 text-white border-slate-900' : 'border-slate-200 text-slate-700'}">${STACKS[x].name}</button>`).join('')}</div>
      <div class="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
        ${inp('satFree', saved.free, 100, '待投入现金（USD）', true)}
        ${inp('satOther', saved.other, 1000, '其他美国资产合计（USD，估税用）', true)}
        ${pxKey.map(t => inp('satPx_' + t.replace('.', '_'), saved.px[t], 0.01, `${t} 报价（${cur(t)}）`)).join('')}
        ${k.ccy['LQQ.PA'] ? inp('satPx_EURUSD', saved.px.EURUSD, 0.0001, 'EUR/USD') : ''}
        ${inp('satShx1', saved.sh.x1, 1, `${k.x1} 现有股数`, true)}
        ${inp('satShx2', saved.sh.x2, 1, `${k.x2} 现有股数`, true)}
        ${inp('satShc', saved.sh.cash, 1, `${k.cash} 现有股数`, true)}
      </div>
      <div id="satCalcOut" class="mt-4"></div>`;
  }
  function renderCalc() {
    const box = $('satCalc'); if (!box) return;
    box.innerHTML = calcInputs();
    box.querySelectorAll('.satStack').forEach(b => b.addEventListener('click', () => { saved.stack = b.dataset.stack; save(); renderCalc(); }));
    box.querySelectorAll('input').forEach(e => e.addEventListener('input', () => { readCalc(); calcOut(); }));
    calcOut();
  }
  function readCalc() {
    const k = STACKS[saved.stack], g = id => { const e = $(id); return e ? Math.max(0, parseFloat(e.value) || 0) : 0; };
    saved.free = g('satFree'); saved.other = g('satOther');
    [k.x1, k.x2, k.cash].forEach(t => { const v = g('satPx_' + t.replace('.', '_')); if (v > 0) saved.px[t] = v; });
    if ($('satPx_EURUSD')) { const v = g('satPx_EURUSD'); if (v > 0) saved.px.EURUSD = v; }
    saved.sh.x1 = Math.floor(g('satShx1')); saved.sh.x2 = Math.floor(g('satShx2')); saved.sh.cash = Math.floor(g('satShc'));
    save();
  }
  function calcOut() {
    const out = $('satCalcOut'); if (!out || !window.__satLive) return;
    const s = window.__satLive, k = STACKS[saved.stack], fxr = saved.px.EURUSD || 1.08;
    const toUsd = (t, px) => k.ccy[t] === 'EUR' ? px * fxr : px;
    const px = { x1: toUsd(k.x1, saved.px[k.x1]), x2: toUsd(k.x2, saved.px[k.x2]), c: toUsd(k.cash, saved.px[k.cash]) };
    const hv = { x1: saved.sh.x1 * px.x1, x2: saved.sh.x2 * px.x2, c: saved.sh.cash * px.c };
    const V = hv.x1 + hv.x2 + hv.c + saved.free;
    const lev = V > 0 ? (hv.x1 + 2 * hv.x2) / V : 0;
    const lt = s.lt, db = PRESETS.v4;
    const needTrade = V > 0 && (deadband(lev, lt, db.dbDown, db.dbUp) || saved.free > 0.03 * V);
    const w = levToW(lt), tgt = { c: w[0] * V, x1: w[1] * V, x2: w[2] * V };
    const sh = { x1: Math.floor(tgt.x1 / px.x1), x2: Math.floor(tgt.x2 / px.x2) };
    sh.c = Math.floor((V - sh.x1 * px.x1 - sh.x2 * px.x2) / px.c);
    const resid = V - sh.x1 * px.x1 - sh.x2 * px.x2 - sh.c * px.c;
    const rows = [['x1', k.x1], ['x2', k.x2], ['c', k.cash]].map(([key, t]) => {
      const cur = key === 'c' ? saved.sh.cash : saved.sh[key], d = sh[key] - cur;
      const route = t === 'IB01.L' ? 'LSE（建议 LSEETF 路由 / 限价）' : t.endsWith('.PA') ? 'Euronext Paris（限价）' : t.endsWith('.L') ? 'LSE（限价）' : '市价 MOC';
      const act = d === 0 ? '<span class="text-slate-400">不动</span>' : d > 0 ? `<b class="text-emerald-700">买入 ${d} 股</b>` : `<b class="text-rose-700">卖出 ${-d} 股</b>`;
      return `<tr class="border-t border-slate-100"><td class="py-2 pr-2 font-semibold">${t}</td><td class="num py-2 pr-2">${cur}→${sh[key]}</td><td class="py-2 pr-2">${act}</td><td class="py-2 text-[11px] text-slate-500 hidden sm:table-cell">${route}</td></tr>`;
    }).join('');
    // 美国遗产税表（仅栈 A 中美国上市标的）
    const usSitus = k.us.reduce((a, t) => a + (t === k.x1 ? hv.x1 : t === k.x2 ? hv.x2 : 0), 0) + saved.other;
    const mp = Math.min(100, usSitus / 60000 * 100), mc = usSitus >= 60000 ? 'bg-rose-500' : usSitus >= 55000 ? 'bg-amber-500' : 'bg-emerald-500';
    const warn = usSitus >= 60000 ? '已超 US$60k：非美国人遗产税敞口，请改用栈 B（欧洲上市）。' : usSitus >= 55000 ? '接近 US$60k 红线，新增资金请走栈 B。' : '低于红线。';
    // IPS 预算
    let ips = '';
    try {
      const liq = typeof latestLiquid === 'function' ? latestLiquid() : null, g = typeof fireGate === 'function' ? fireGate() : null;
      if (liq && g) { const cp = g.high ? 0.05 : 0.10; ips = `<div class="text-[11px] text-slate-600 mt-2">IPS 参考：流动资产 S$${Math.round(liq.liquid).toLocaleString()} × ${g.high ? '5%（估值偏贵已降档）' : '10%'} ≈ <b>S$${Math.round(liq.liquid * cp).toLocaleString()}</b> 为卫星仓上限（当前卫星 ≈ S$${Math.round(V * (window.__usdsgd || 1.3)).toLocaleString()}）</div>`; }
    } catch (e) {}
    out.innerHTML = `
      <div class="rounded-xl bg-slate-50 p-3 text-sm">
        <div class="flex flex-wrap gap-x-4 gap-y-1"><span>卫星总值 <b class="num">${usd(V)}</b></span><span>当前杠杆 <b class="num">${lev.toFixed(2)}x</b></span><span>目标 <b class="num">${lt.toFixed(2)}x</b></span></div>
        <div class="mt-1 text-xs ${needTrade ? 'text-amber-800' : 'text-emerald-800'} font-semibold">${V <= 0 ? '先填入持仓/现金与报价' : needTrade ? '按纪律需要调仓 → 下列为目标股数' : '在容忍带内，今晚不用动（以下仅供参考）'}</div>
      </div>
      <div class="overflow-x-auto mt-2"><table class="w-full text-sm"><thead><tr class="text-[11px] text-slate-500 text-left"><th class="pr-2">标的</th><th class="pr-2">目标股数</th><th class="pr-2">操作</th><th class="hidden sm:table-cell">路由</th></tr></thead><tbody>${rows}</tbody></table></div>
      <div class="text-[11px] text-slate-500 mt-1">整股取整，零头约 ${usd(resid)} 留作现金。限价单参考：买入 = 现价 +0.1%，卖出 = 现价 −0.1%。</div>
      ${ips}
      ${k.us.length || saved.other ? `<div class="mt-3"><div class="flex justify-between text-[11px] text-slate-600"><span>美国遗产税敞口（美国上市资产）</span><span class="num">${usd(usSitus)} / $60,000</span></div>
        <div class="h-2 rounded-full bg-slate-100 overflow-hidden mt-1"><div class="${mc} h-full" style="width:${mp}%"></div></div><div class="text-[11px] mt-1 ${usSitus >= 55000 ? 'text-rose-700 font-semibold' : 'text-slate-500'}">${warn}</div></div>` : ''}`;
  }

  // ---------- 回测 ----------
  function renderControls() {
    const cfg = curCfg(), box = $('satControls');
    const num = (id, label, v, step) => `<label class="block"><span class="text-[11px] text-slate-500">${label}</span><input id="${id}" type="number" step="${step}" value="${v}" class="mt-0.5 w-full rounded-lg border border-slate-200 px-2 py-1.5 text-sm num"></label>`;
    box.innerHTML = `
      <div class="flex gap-1.5 overflow-x-auto pb-1 -mx-1 px-1">${Object.keys(PRESETS).map(k => `<button type="button" data-p="${k}" class="satP shrink-0 text-xs font-semibold rounded-lg border px-3 py-1.5 ${ui.preset === k ? 'bg-emerald-600 text-white border-emerald-600' : 'border-slate-200 text-slate-700'}">${PRESETS[k].label}</button>`).join('')}</div>
      <p class="text-[11px] text-slate-500">${PRESETS[ui.preset].desc}</p>
      <div class="flex gap-1.5 overflow-x-auto pb-1 -mx-1 px-1">${Object.keys(RANGES).map(k => `<button type="button" data-r="${k}" class="satR shrink-0 text-xs rounded-lg border px-2.5 py-1 ${ui.range === k ? 'bg-slate-900 text-white border-slate-900' : 'border-slate-200 text-slate-600'}">${RANGES[k][2]}</button>`).join('')}
        <span class="shrink-0 w-px bg-slate-200 mx-1"></span>
        ${[['L2', '真实 T+1（默认）'], ['L1', '美东当日 MOC']].map(([k, t]) => `<button type="button" data-l="${k}" class="satL shrink-0 text-xs rounded-lg border px-2.5 py-1 ${ui.lag === k ? 'bg-slate-900 text-white border-slate-900' : 'border-slate-200 text-slate-600'}">${t}</button>`).join('')}</div>
      ${cfg.kind === 'trend' ? `<details class="rounded-lg border border-slate-200 px-3 py-2"><summary class="text-xs font-semibold text-slate-600 cursor-pointer">高级参数（改动后即时重算）</summary>
        <div class="grid grid-cols-2 sm:grid-cols-4 gap-2 mt-2">${num('satTv', '目标波动率', cfg.tv, 0.01)}${num('satLmax', '杠杆上限(x)', cfg.lmax, 0.05)}${num('satBeta', '利率敏感度β', cfg.beta, 1)}${num('satBand', '滞后带', cfg.band, 0.005)}</div></details>` : ''}`;
    box.querySelectorAll('.satP').forEach(b => b.addEventListener('click', () => { ui.preset = b.dataset.p; ui.cfg = null; renderControls(); renderBacktest(); }));
    box.querySelectorAll('.satR').forEach(b => b.addEventListener('click', () => { ui.range = b.dataset.r; renderControls(); renderBacktest(); }));
    box.querySelectorAll('.satL').forEach(b => b.addEventListener('click', () => { ui.lag = b.dataset.l; renderControls(); renderBacktest(); }));
    [['satTv', 'tv'], ['satLmax', 'lmax'], ['satBeta', 'beta'], ['satBand', 'band']].forEach(([id, key]) => {
      const e = $(id); if (e) e.addEventListener('change', () => { const v = parseFloat(e.value); if (v >= 0) { ui.cfg = Object.assign(ui.cfg || {}, { [key]: v }); renderBacktest(); } });
    });
  }
  function sample(arr, max) { const k = Math.ceil(arr.length / max); const o = []; for (let i = 0; i < arr.length; i += k) o.push(i); if (o[o.length - 1] !== arr.length - 1) o.push(arr.length - 1); return o; }
  function renderBacktest() {
    const cfg = curCfg(), [a, b] = RANGES[ui.range], [i0, i1] = idxRange(P, a, b);
    const run = simulate(P, cfg, ui.lag), bh = simulate(P, PRESETS.qqq, ui.lag);
    const m = metrics(P, run.rets, run.lev, run.reb, run.exitF, i0, i1), mb = metrics(P, bh.rets, bh.lev, null, null, i0, i1);
    if (!m) return;
    const kp = (t, v, c, sub) => `<div class="rounded-lg bg-slate-50 px-3 py-2"><div class="text-[11px] text-slate-500">${t}</div><div class="font-extrabold num text-base ${c || 'text-slate-900'}">${v}</div><div class="text-[10px] text-slate-400">${sub}</div></div>`;
    $('satKpis').innerHTML = [
      kp('终值倍数', m.mult.toFixed(2) + 'x', 'text-emerald-700', `QQQ ${mb.mult.toFixed(2)}x`),
      kp('年化 CAGR', pct(m.cagr), '', `QQQ ${pct(mb.cagr)}`),
      kp('最大回撤', pct(m.mdd), 'text-rose-700', `QQQ ${pct(mb.mdd)}`),
      kp('夏普(超额)', m.sharpe.toFixed(3), '', `QQQ ${mb.sharpe.toFixed(3)}`),
      kp('Calmar', m.calmar.toFixed(3), '', `QQQ ${mb.calmar.toFixed(3)}`),
      kp('年均交易', cfg.kind === 'bh' ? '0' : m.tradesYr.toFixed(1) + ' 次', '', cfg.kind === 'bh' ? '—' : `空仓 ${pct(m.cashPct, 0)} 时间`)].join('');
    const idx = sample(m.eq, 1200), labels = idx.map(i => P.d[i0 + i]);
    const eqData = idx.map(i => m.eq[i]), bhData = idx.map(i => mb.eq[i]);
    const ddData = idx.map(i => m.dd[i] * 100), ddB = idx.map(i => mb.dd[i] * 100);
    const base = { responsive: true, maintainAspectRatio: false, animation: false, interaction: { mode: 'index', intersect: false },
      elements: { point: { radius: 0 } }, plugins: { legend: { labels: { boxWidth: 10, font: { size: 11 } } } },
      scales: { x: { ticks: { maxTicksLimit: 6, font: { size: 10 } } } } };
    const ds = (l, d, c, w) => ({ label: l, data: d, borderColor: c, borderWidth: w, fill: false, tension: 0 });
    if (charts.eq) charts.eq.destroy(); if (charts.dd) charts.dd.destroy();
    charts.eq = new Chart($('satEqChart'), { type: 'line', data: { labels, datasets: [ds(PRESETS[ui.preset].label, eqData, '#059669', 2), ds('QQQ 买入持有', bhData, '#94a3b8', 1.5)] },
      options: Object.assign({}, base, { scales: { x: base.scales.x, y: { type: ui.log ? 'logarithmic' : 'linear', ticks: { font: { size: 10 }, callback: v => v + 'x' } } } }) });
    charts.dd = new Chart($('satDdChart'), { type: 'line', data: { labels, datasets: [ds('策略回撤', ddData, '#e11d48', 1.5), ds('QQQ 回撤', ddB, '#94a3b8', 1)] },
      options: Object.assign({}, base, { scales: { x: base.scales.x, y: { ticks: { font: { size: 10 }, callback: v => v + '%' } } } }) });
    $('satLogBtn').textContent = ui.log ? '对数坐标' : '线性坐标';
    renderCrises(run, bh); renderHeat(run, bh);
  }
  function renderCrises(run, bh) {
    $('satCrises').innerHTML = CRISES.map(([name, a, b]) => {
      const [i0, i1] = idxRange(P, a, b), s = metrics(P, run.rets, null, null, null, i0, i1), q = metrics(P, bh.rets, null, null, null, i0, i1);
      if (!s || !q) return '';
      const better = s.mdd > q.mdd;
      return `<div class="rounded-xl border border-slate-200 p-3"><div class="text-xs font-bold text-slate-800">${name}</div><div class="text-[10px] text-slate-400">${a} → ${b}</div>
        <div class="flex justify-between items-end mt-2"><div><div class="text-[10px] text-slate-500">策略最大回撤</div><div class="num font-extrabold ${better ? 'text-emerald-700' : 'text-rose-700'}">${pct(s.mdd)}</div></div>
        <div class="text-right"><div class="text-[10px] text-slate-500">QQQ</div><div class="num font-bold text-slate-500">${pct(q.mdd)}</div></div></div>
        <div class="text-[10px] text-slate-500 mt-1">区间收益 策略 ${pct(s.mult - 1, 0)} / QQQ ${pct(q.mult - 1, 0)}</div></div>`;
    }).join('');
  }
  function renderHeat(run, bh) {
    const yrs = {}, qy = {};
    for (let i = 1; i < P.n; i++) {
      if (P.d[i] < '2000-01-03') continue;
      const y = P.d[i].slice(0, 4); yrs[y] = (yrs[y] || 1) * (1 + run.rets[i]); qy[y] = (qy[y] || 1) * (1 + bh.rets[i]);
    }
    const col = v => { const x = Math.max(-0.5, Math.min(0.8, v)); return x >= 0 ? `rgba(16,185,129,${0.12 + x / 0.8 * 0.6})` : `rgba(244,63,94,${0.12 + -x / 0.5 * 0.6})`; };
    const ys = Object.keys(yrs).sort();
    $('satHeat').innerHTML = `<table class="text-xs num border-separate border-spacing-1 min-w-full"><thead><tr class="text-slate-500"><th class="text-left font-semibold">年份</th>${ys.map(y => `<th class="font-semibold">${y.slice(2)}</th>`).join('')}</tr></thead><tbody>
      ${[['策略', yrs], ['QQQ', qy]].map(([n, o]) => `<tr><td class="font-semibold text-slate-700 pr-2 whitespace-nowrap">${n}</td>${ys.map(y => { const v = o[y] - 1; return `<td class="text-center rounded px-1.5 py-1.5" style="background:${col(v)}">${(v * 100).toFixed(0)}</td>`; }).join('')}</tr>`).join('')}
      </tbody></table><div class="text-[10px] text-slate-400 mt-1">单位 %，自然年收益（含成本）。</div>`;
  }

  // ---------- 操作指南 ----------
  function renderPlaybook() {
    const sec = (t, body, open) => `<details ${open ? 'open' : ''} class="rounded-xl border border-slate-200 px-3 py-2.5"><summary class="cursor-pointer text-sm font-bold text-slate-800">${t}</summary><div class="text-[13px] leading-relaxed text-slate-700 mt-2 space-y-1.5">${body}</div></details>`;
    $('satPlaybook').innerHTML = `
      <h3 class="font-bold text-slate-900 text-base">新加坡 IBKR 落地操作指南</h3>
      <p class="text-xs text-slate-500 mt-1">从开户到每日例行，一步步照做。参考价、费率会变，下单前以券商界面为准。</p>
      <div class="space-y-2.5 mt-3">
      ${sec('① 每日 3 分钟例行（新加坡时间）', `
        <ol class="list-decimal pl-5 space-y-1">
          <li><b>06:30 之后</b>打开本页：看顶部「目标杠杆」和「今晚是否需调仓」。美股已收盘，信号用的是昨夜收盘价。</li>
          <li>如果显示<b>今晚不用动</b>：到此结束（约 98% 的日子是这样）。</li>
          <li>如果需调仓：在上方计算器填好持仓与报价，得到各标的买卖股数。</li>
          <li><b>20:00–22:30 新加坡时间</b>下单（美股盘中、你清醒时）。美股标的选 <b>MOC（收盘市价单）</b>；整股。避开美股夜盘（23/5 交易时段）下 MOC 被拒的风险。</li>
          <li>MOC 截止：NASDAQ（QQQM）美东 15:50；NYSE Arca（QLD）约 15:59，保险起见 15:40 前提交。</li>
          <li>成交后在计算器更新持仓股数。</li>
        </ol>`, true)}
      ${sec('② 选哪套标的（栈 A / 栈 B）', `
        <p><b>栈 A（卫星总额 + 其他美国资产 &lt; US$55k）</b>：QQQM（或 QQQ）作 1x，QLD 作 2x，IB01.L 作现金类。美国上市，费用低、流动性好。</p>
        <p><b>栈 B（≥ US$55k）</b>：美国对非居民遗产税免税额仅 US$60k，超出部分最高 40%。改用爱尔兰/欧洲上市：XNAS.L（纳指 100，LSE，美元）作 1x，LQQ.PA（2x，巴黎，欧元，合成复制，TER 0.60%）作 2x，IB01.L 作现金类。</p>
        <p>计算器的「美国遗产税敞口」条超过 US$55k 变黄、US$60k 变红，提示换栈。IB01.L 为爱尔兰注册，不计入美国遗产。</p>`)}
      ${sec('③ 首次开户 / 权限设置', `
        <ul class="list-disc pl-5 space-y-1">
          <li>用 IBKR 新加坡账户，开通美股、LSE、Euronext Paris 交易权限；资产类别勾选 ETF。</li>
          <li>填 W-8BEN（非美国税务居民），美股股息预提税才能按 15%（新加坡无税收协定则为 30%，请核对）；UCITS 标的 IB01.L / XNAS.L 为累积型，无股息预提。</li>
          <li>需要 UCITS ETF：确认 PRIIPs/KID 提示已同意。杠杆 ETF（QLD）要同意杠杆产品风险声明。</li>
          <li>账户币种用 USD；买 LQQ.PA 需要 EUR，建议在 IBKR 用 IDEALPRO 先换汇（少量），不要靠自动换汇。</li>
          <li>费用参考：美股约 US$0.35 起/笔；LSE 约 0.05%（最低 £/US$1.70）。每年约 5 次调仓，成本可忽略。</li>
          <li>结算：美股 T+1，LSE T+2（至 2027 年 10 月前）。清仓转 IB01.L 当天资金未到账时，可用保证金子账户 0 杠杆过桥（约 1.4bp），或等 1 个交易日。</li>
        </ul>`)}
      ${sec('④ 如何读信号', `
        <ul class="list-disc pl-5 space-y-1">
          <li><b>双均线</b>：QQQ 收盘价相对 MA180、MA220 各给 0/1 票；取平均得到「趋势系数」0、0.5、1。切换需越过均线 ±2%，防止来回震荡。</li>
          <li><b>目标波动率</b>：杠杆 = 30% ÷ 20 日波动率，封顶在「杠杆上限」。市场越动荡，杠杆越低。</li>
          <li><b>利率项</b>：上限 = 1.75x − 10×3M 利率，最低 1x。高利率时融资成本高，自动少加杠杆。</li>
          <li><b>容忍带</b>：只在减杠杆 ≥ 0.25x、加杠杆 ≥ 0.35x、或空仓/开仓切换时才交易，所以大部分日子不用动。</li>
          <li><b>仓位映射</b>：L≤1：L 放 QQQ，其余现金类；1&lt;L≤2：(L−1) 放 2x，(2−L) 放 QQQ。</li>
        </ul>`)}
      ${sec('⑤ 特殊日子 runbook', `
        <ul class="list-disc pl-5 space-y-1">
          <li><b>美股半日市</b>（感恩节次日、平安夜）：收盘提前到美东 13:00，MOC 截止同样提前，提前挂单或改用限价。</li>
          <li><b>美英假期不一致</b>：一边休市时，分腿处理：先做开市那条腿，另一条腿下个交易日补，卫星仓位容忍几天偏差。</li>
          <li><b>ETF 拆/并股</b>：LQQ.PA 2026-07-09 已 1:200 拆股；Yahoo 复权价会失真，以券商现价为准，不要用历史价算信号。</li>
          <li><b>市场熔断/大幅跳空</b>：不要盘中追，仍按收盘信号次日执行；若 MOC 被拒，次日开盘 15 分钟后用限价补。</li>
          <li><b>系统风控</b>：HYG/IEI 信用利差恶化 ≥ 6% 时不新增本金、不加杠杆；VWRA 回撤 ≥ 15% 时暂停卫星加仓；估值偏贵时卫星仓上限降到 5%。</li>
          <li><b>切换日（空仓 ⇄ 持仓）</b>：先卖后买；LSE 与美股结算差一天，资金没到账可等一天，不要借钱加杠杆。</li>
        </ul>`)}
      ${sec('⑥ 风险与免责', `
        <p>回测含成本但不含税与极端流动性冲击；V4.0 全周期最大回撤约 −39%，这是卫星仓而非核心仓，不要超过 IPS 预算。杠杆 ETF 有日复利损耗，不适合长期忽视信号持有。仅供个人规划参考，不构成投资建议。</p>`)}
      </div>`;
  }

  // ---------- 入口 ----------
  function renderAll() {
    skeleton();
    P = prep(H);
    try { window.__usdsgd = (typeof LIVE_USDSGD !== 'undefined' && LIVE_USDSGD) || 1.3; } catch (e) {}
    renderLive(); renderCalc(); renderControls(); renderBacktest(); renderPlaybook();
    if (window.lucide) try { lucide.createIcons(); } catch (e) {}
  }
  window.onSatelliteShown = function () {
    skeleton();
    if (H) { setTimeout(() => { if (charts.eq) charts.eq.resize(); if (charts.dd) charts.dd.resize(); }, 30); return; }
    if (histLoading) return;
    histLoading = true;
    const root = $('satLive'); if (root) root.innerHTML = '<div class="text-sm text-slate-500 py-6 text-center">正在加载 27 年历史数据（约 400KB，仅首次）…</div>';
    fetch(HIST_URL, { cache: 'no-cache' }).then(r => { if (!r.ok) throw new Error(r.status); return r.json(); })
      .then(h => { H = h; renderAll(); })
      .catch(e => { histLoading = false; if (root) root.innerHTML = `<div class="text-sm text-rose-700 py-4">数据加载失败（${e.message}）。请检查网络后刷新。</div>`; });
  };
})();
