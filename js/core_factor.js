// ==================== 核心权益 v8.2 · DualMF_SMA_Lin 月末驾驶舱 ====================
// 策略：VWRA.L / AVGS.L 各自独立正交三因子线性投票 (MF3_SMA_Lin_M)：
//       [Price > SMA200] + [12M 超额收益(减 IB01.L) > 0] + [HYG/IEI > SMA150]  => 0 / 33.3% / 66.7% / 100%
//       防御停泊 DynBond (CBU0 6M > 0 → LSE:CBU0，否则 → LSE:IB01，爱尔兰 Acc 零美国预扣税)
// 比例：核心权益默认占总流动池 40%（70% VWRA : 30% AVGS => 28% VWRA + 12% AVGS）；可选切换 v8.3 Floor30（30% 死扛底仓 + 70% 三因子）
// 频率：月末最后一个交易日收盘后检查一次 + 单腿目标偏离 <5% 死区不动（年均约 4.6 次）
(function () {
  'use strict';

  const CORE_V82_KEY = 'sg_fire_core_v82';
  const LIVE_API_URL = '/api/satellite-live';
  const DEADBAND = 0.05; // ±5% inside core sleeve

  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtPct = (v, d = 1) => (v == null || !isFinite(v)) ? '—' : `${(Number(v) * 100).toFixed(d)}%`;
  const fmtSigned = (v, d = 2) => (v == null || !isFinite(v)) ? '—' : `${v >= 0 ? '+' : '−'}${Math.abs(Number(v) * 100).toFixed(d)}%`;
  const fmtUsd = v => '$' + Math.round(Number(v) || 0).toLocaleString('en-US');
  const fmtSgd = v => 'S$' + Math.round(Number(v) || 0).toLocaleString('en-US');
  const fmtWan = v => `S$${((Number(v) || 0) / 10000).toFixed(1)}万`;
  const toast = msg => { if (typeof showToast === 'function') showToast(msg); };
  const applyMask = () => {
    if (typeof applyPrivacyMask === 'function' && typeof privacyMasked !== 'undefined') {
      applyPrivacyMask(privacyMasked);
    }
  };

  // Verified 2026-12-18 fallback snapshot so UI is never blank offline
  const SEED_CORE = {
    as_of: '2026-12-18',
    credit_on: false,
    hyg_iei_vs_sma150: -0.01157,
    risk_off_ticker: 'IB01.L',
    cbu0_r6m: -0.01512,
    vwra: {
      as_of: '2026-12-18', price: 180.86, sma200: 185.56, vs_sma200: -0.02531, sma200_on: false,
      r12m: 0.07068, ib01_r12m: 0.03673, r12m_ex_rf: 0.03276, m12_on: true,
      credit_on: false, votes: 1, target_mf3: 0.3333
    },
    avgs: {
      as_of: '2026-12-18', price: 26.57, sma200: 27.99, vs_sma200: -0.05075, sma200_on: false,
      r12m: 0.10803, ib01_r12m: 0.03673, r12m_ex_rf: 0.06878, m12_on: true,
      credit_on: false, votes: 1, target_mf3: 0.3333
    }
  };

  const SEED_ALL_FACTORS = {
    qqq: { qld_target_q3f: 0.1881, qld_target_simple: 0.5 },
    gde: { gde_target_g3l: 0.0 },
    risk_off: { ticker: 'IB01.L', cbu0_r6m: -0.01512, bond_on: false },
    core: SEED_CORE
  };

  const SEED_QUOTES = {
    'VWRA.L': 180.86, 'AVGS.L': 26.57, 'CBU0.L': 152.41, 'IB01.L': 123.08
  };

  function defaultState() {
    return {
      corePct: 40,          // % of total liquid pool (default 40% = 28W / 12S)
      vwraSplit: 0.70,      // VWRA share inside core equity sleeve
      floorPct: 0,          // 0 = v8.2 pure DualMF_SMA_Lin; 0.30 = v8.3 Floor30
      totalOverride: 0,     // 0 = auto-pull latest liquid pool from 本月 ledger
      useDeadband: true,    // ±5% deadband inside core sleeve
      sh: { 'VWRA.L': 0, 'AVGS.L': 0, 'CBU0.L': 0, 'IB01.L': 0 },
      lastExec: null
    };
  }

  function sanitize(raw) {
    const d = defaultState();
    if (!raw || typeof raw !== 'object') return d;
    const cp = Number(raw.corePct);
    if (isFinite(cp) && cp >= 0 && cp <= 100) d.corePct = Math.round(cp);
    const vs = Number(raw.vwraSplit);
    if (isFinite(vs) && vs >= 0 && vs <= 1) d.vwraSplit = Number(vs.toFixed(2));
    const fp = Number(raw.floorPct);
    if (isFinite(fp) && fp >= 0 && fp <= 0.7) d.floorPct = Number(fp.toFixed(2));
    if (raw.totalOverride != null) d.totalOverride = Math.max(0, Number(raw.totalOverride) || 0);
    if (typeof raw.useDeadband === 'boolean') d.useDeadband = raw.useDeadband;
    if (raw.sh && typeof raw.sh === 'object') {
      ['VWRA.L', 'AVGS.L', 'CBU0.L', 'IB01.L'].forEach(k => {
        d.sh[k] = Math.max(0, Math.floor(Number(raw.sh[k]) || 0));
      });
    }
    if (raw.lastExec && typeof raw.lastExec === 'object') {
      d.lastExec = {
        date: String(raw.lastExec.date || '').slice(0, 10),
        vwraExp: Math.max(0, Math.min(1, Number(raw.lastExec.vwraExp) || 0)),
        avgsExp: Math.max(0, Math.min(1, Number(raw.lastExec.avgsExp) || 0)),
        roTicker: raw.lastExec.roTicker === 'CBU0.L' ? 'CBU0.L' : 'IB01.L',
        floorPct: Math.max(0, Math.min(0.7, Number(raw.lastExec.floorPct) || 0))
      };
    }
    return d;
  }

  function loadState() {
    try {
      return sanitize(JSON.parse(localStorage.getItem(CORE_V82_KEY) || 'null'));
    } catch (e) { return defaultState(); }
  }

  let st = loadState();
  let liveCore = null;
  let liveAllFactors = null;
  let liveQuotes = Object.assign({}, SEED_QUOTES);
  let liveFx = 1.3024;
  let liveSource = 'snapshot';
  let liveAsOf = SEED_CORE.as_of;
  let refreshing = false;
  let lastOrderSummary = [];

  function saveState(markDirty = true) {
    try { localStorage.setItem(CORE_V82_KEY, JSON.stringify(st)); } catch (e) {}
    if (markDirty && typeof markLocalVaultDirty === 'function') markLocalVaultDirty();
  }

  function applyIncomingQuotes(quotesObj) {
    if (!quotesObj || typeof quotesObj !== 'object') return;
    ['VWRA.L', 'AVGS.L', 'CBU0.L', 'IB01.L'].forEach(k => {
      const p = Number(quotesObj[k]?.price);
      if (p > 0) liveQuotes[k] = p;
    });
  }

  function applyLiveApiData(data, srcLabel = 'Vercel 实时') {
    if (!data || typeof data !== 'object') return;
    if (data.fx_spot > 0) liveFx = Number(data.fx_spot);
    applyIncomingQuotes(data.quotes);
    if (data.factors) {
      liveAllFactors = data.factors;
      if (data.factors.core && data.factors.core.vwra && data.factors.core.avgs) {
        liveCore = data.factors.core;
        liveAsOf = data.factors.core.as_of || data.factors.as_of || data.latest_eod_date || liveAsOf;
        liveSource = srcLabel;
      }
    }
    if ($('coreFactorRoot')) render();
  }

  window.getCoreFactorState = () => JSON.parse(JSON.stringify(st));
  window.setCoreFactorState = (raw, opts = {}) => {
    st = sanitize(raw);
    saveState(opts.markDirty !== false);
    if ($('coreFactorRoot')) render();
  };
  window.onCoreFactorLiveData = data => applyLiveApiData(data, 'Vercel 实时');
  window.refreshCoreFactorUI = () => { if ($('coreFactorRoot')) render(); };

  // Preserve & chain previous snapshot handler (satellite_factor.js)
  const prevOnSatSnap = window.onSatelliteSnapshot;
  window.onSatelliteSnapshot = function (snap) {
    if (typeof prevOnSatSnap === 'function') prevOnSatSnap(snap);
    if (snap && snap.fx && snap.fx.usdsgd > 0) liveFx = Number(snap.fx.usdsgd);
    if (snap && snap.etfs) {
      ['VWRA.L', 'AVGS.L', 'CBU0.L', 'IB01.L'].forEach(k => {
        const p = Number(snap.etfs[k]?.price);
        if (p > 0) liveQuotes[k] = p;
      });
    }
    if (snap && snap.satellite) {
      if (snap.satellite.usdsgd_spot > 0) liveFx = Number(snap.satellite.usdsgd_spot);
      applyIncomingQuotes(snap.satellite.quotes);
      if (snap.satellite.factors) {
        liveAllFactors = snap.satellite.factors;
        if (snap.satellite.factors.core && snap.satellite.factors.core.vwra && snap.satellite.factors.core.avgs) {
          liveCore = snap.satellite.factors.core;
          liveAsOf = snap.satellite.factors.core.as_of || snap.satellite.factors.as_of || snap.as_of || liveAsOf;
          liveSource = 'snapshot.json';
        }
      }
    }
    if ($('coreFactorRoot')) render();
  };

  async function refreshLive() {
    if (refreshing) return;
    refreshing = true;
    render();
    try {
      const res = await fetch(LIVE_API_URL, { cache: 'no-store' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      if (!data || !data.ok) throw new Error(data?.error || 'invalid');
      applyLiveApiData(data, 'Vercel 实时');
      if (typeof window.onSatelliteV3LiveData === 'function') window.onSatelliteV3LiveData(data);
      toast('已同步核心 v8.2 与卫星 v3.0 最新信号');
    } catch (e) {
      try {
        const rs = await fetch('snapshot.json?t=' + Date.now(), { cache: 'no-store' });
        if (rs.ok) {
          const snap = await rs.json();
          window.onSatelliteSnapshot(snap);
          liveSource = 'snapshot.json (降级)';
          toast('已从最新每日快照刷新信号');
        } else {
          toast('离线模式：沿用当前快照信号');
        }
      } catch (e2) {
        toast('无法连接行情接口，沿用本地缓存信号');
      }
    } finally {
      refreshing = false;
      render();
    }
  }

  function getLatestLedgerLiquidSgd() {
    try {
      if (typeof monthlyLogs !== 'undefined' && Array.isArray(monthlyLogs) && monthlyLogs.length > 0) {
        const last = monthlyLogs.slice().sort((a, b) => String(a.month).localeCompare(String(b.month))).pop();
        const tot = (Number(last.nonSrs) || 0) + (Number(last.srs) || 0);
        if (tot > 0) return tot;
      }
    } catch (e) {}
    return 1024000;
  }

  function getTotalLiquidSgd() {
    return st.totalOverride > 0 ? st.totalOverride : getLatestLedgerLiquidSgd();
  }

  function getMonthEndStatus() {
    const now = new Date();
    const sgtStr = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Singapore', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
    const [y, m, d] = sgtStr.split('-').map(Number);
    const lastDay = new Date(Date.UTC(y, m, 0));
    while (lastDay.getUTCDay() === 0 || lastDay.getUTCDay() === 6) lastDay.setUTCDate(lastDay.getUTCDate() - 1);
    const lastBiz = lastDay.getUTCDate();
    const daysLeft = lastBiz - d;
    const isWindow = (daysLeft >= 0 && daysLeft <= 2) || d <= 2;
    const nextDate = daysLeft >= 0
      ? `${y}-${String(m).padStart(2, '0')}-${String(lastBiz).padStart(2, '0')}`
      : (() => {
          const nm = new Date(Date.UTC(y, m + 1, 0));
          while (nm.getUTCDay() === 0 || nm.getUTCDay() === 6) nm.setUTCDate(nm.getUTCDate() - 1);
          return `${nm.getUTCFullYear()}-${String(nm.getUTCMonth() + 1).padStart(2, '0')}-${String(nm.getUTCDate()).padStart(2, '0')}`;
        })();
    return { sgtStr, isWindow, daysLeft: daysLeft >= 0 ? daysLeft : null, nextDate };
  }

  function lightBadge(on, label) {
    return on
      ? `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800">● ${esc(label)}</span>`
      : `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-rose-100 text-rose-700">● ${esc(label)}</span>`;
  }

  function computePlan() {
    const C = liveCore || SEED_CORE;
    const v = C.vwra || SEED_CORE.vwra;
    const a = C.avgs || SEED_CORE.avgs;
    const roTicker = C.risk_off_ticker === 'CBU0.L' ? 'CBU0.L' : 'IB01.L';
    const cbuR6m = C.cbu0_r6m != null ? Number(C.cbu0_r6m) : SEED_CORE.cbu0_r6m;
    const bondOn = cbuR6m > 0;

    const totalSgd = getTotalLiquidSgd();
    const totalUsd = totalSgd / liveFx;
    const coreFrac = st.corePct / 100;
    const coreUsd = totalUsd * coreFrac;
    const coreSgd = totalSgd * coreFrac;

    const vwraVoteExp = (Number(v.votes) || 0) / 3;
    const avgsVoteExp = (Number(a.votes) || 0) / 3;
    const floor = st.floorPct;

    // Raw target weights inside the core sleeve (sum = 1.0)
    const vwraRawInCore = floor * st.vwraSplit + (1 - floor) * st.vwraSplit * vwraVoteExp;
    const avgsRawInCore = floor * (1 - st.vwraSplit) + (1 - floor) * (1 - st.vwraSplit) * avgsVoteExp;

    const px = {
      'VWRA.L': liveQuotes['VWRA.L'] || v.price || SEED_QUOTES['VWRA.L'],
      'AVGS.L': liveQuotes['AVGS.L'] || a.price || SEED_QUOTES['AVGS.L'],
      'CBU0.L': liveQuotes['CBU0.L'] || SEED_QUOTES['CBU0.L'],
      'IB01.L': liveQuotes['IB01.L'] || SEED_QUOTES['IB01.L']
    };

    const curVal = {};
    let curTotalUsd = 0;
    ['VWRA.L', 'AVGS.L', 'CBU0.L', 'IB01.L'].forEach(k => {
      curVal[k] = (st.sh[k] || 0) * px[k];
      curTotalUsd += curVal[k];
    });
    const hasAnyPos = curTotalUsd > 100;
    const curVInCore = coreUsd > 0 ? curVal['VWRA.L'] / coreUsd : 0;
    const curAInCore = coreUsd > 0 ? curVal['AVGS.L'] / coreUsd : 0;

    // ±5% deadband inside core sleeve (never block full exit to 0)
    const vSkipBand = st.useDeadband && hasAnyPos && vwraRawInCore > 0 && Math.abs(vwraRawInCore - curVInCore) < DEADBAND;
    const aSkipBand = st.useDeadband && hasAnyPos && avgsRawInCore > 0 && Math.abs(avgsRawInCore - curAInCore) < DEADBAND;
    const vwraEffInCore = vSkipBand ? curVInCore : vwraRawInCore;
    const avgsEffInCore = aSkipBand ? curAInCore : avgsRawInCore;
    const defEffInCore = Math.max(0, 1 - vwraEffInCore - avgsEffInCore);

    const tgtUsd = {
      'VWRA.L': coreUsd * vwraEffInCore,
      'AVGS.L': coreUsd * avgsEffInCore,
      'CBU0.L': roTicker === 'CBU0.L' ? coreUsd * defEffInCore : 0,
      'IB01.L': roTicker === 'IB01.L' ? coreUsd * defEffInCore : 0
    };

    const rows = ['VWRA.L', 'AVGS.L', 'CBU0.L', 'IB01.L'].map(sym => {
      const targetVal = tgtUsd[sym];
      const targetSh = px[sym] > 0 ? Math.floor(targetVal / px[sym]) : 0;
      const curSh = st.sh[sym] || 0;
      const deltaSh = targetSh - curSh;
      const deltaUsd = deltaSh * px[sym];
      const coreWeight = coreUsd > 0 ? targetVal / coreUsd : 0;
      const totalWeight = totalUsd > 0 ? targetVal / totalUsd : 0;

      let actionText = '持有不动';
      let actionCls = 'bg-slate-100 text-slate-600';
      if ((sym === 'VWRA.L' && vSkipBand) || (sym === 'AVGS.L' && aSkipBand)) {
        actionText = '死区内不动 (<5%)';
        actionCls = 'bg-slate-100 text-slate-600';
      } else if (targetSh === 0 && curSh > 0) {
        actionText = `清仓卖出 ${curSh} 股`;
        actionCls = 'bg-amber-100 text-amber-900 font-bold';
      } else if (deltaSh > 0) {
        actionText = `买入 ${deltaSh} 股`;
        actionCls = 'bg-emerald-100 text-emerald-800 font-bold';
      } else if (deltaSh < 0) {
        actionText = `卖出 ${Math.abs(deltaSh)} 股`;
        actionCls = 'bg-rose-100 text-rose-700 font-bold';
      } else if (targetSh === 0) {
        actionText = '空仓等待';
        actionCls = 'bg-slate-50 text-slate-400';
      }

      return {
        sym, px: px[sym], curSh, targetSh, deltaSh, deltaUsd,
        curValUsd: curVal[sym], targetValUsd: targetVal,
        coreWeight, totalWeight, actionText, actionCls
      };
    });

    return {
      C, v, a, roTicker, cbuR6m, bondOn,
      totalSgd, totalUsd, coreFrac, coreUsd, coreSgd,
      vwraVoteExp, avgsVoteExp, vwraRawInCore, avgsRawInCore,
      vwraEffInCore, avgsEffInCore, defEffInCore,
      vSkipBand, aSkipBand, rows
    };
  }

  function getSatelliteSummaryFallback(totalSgd) {
    const F = liveAllFactors || SEED_ALL_FACTORS;
    const satPct = 30, qldSplit = 0.40;
    const qExp = Number(F.qqq?.qld_target_q3f ?? 0.1881);
    const gExp = Number(F.gde?.gde_target_g3l ?? 0.0);
    const roTicker = (F.risk_off?.ticker === 'CBU0.L') ? 'CBU0.L' : 'IB01.L';
    const satFrac = satPct / 100;
    const qW = satFrac * qldSplit * qExp;
    const gW = satFrac * (1 - qldSplit) * gExp;
    const roW = Math.max(0, satFrac - qW - gW);
    return { satPct, qldTotalWeight: qW, gdeTotalWeight: gW, roTotalWeight: roW, roTicker, totalSgd, liveFx };
  }

  window.getCoreFactorLiveSummary = function () {
    const p = computePlan();
    const roRow = p.roTicker === 'CBU0.L' ? p.rows[2] : p.rows[3];
    return {
      corePct: st.corePct,
      floorPct: st.floorPct,
      vwraTotalWeight: p.rows[0].totalWeight,
      avgsTotalWeight: p.rows[1].totalWeight,
      roTotalWeight: roRow.totalWeight,
      roTicker: p.roTicker,
      totalSgd: p.totalSgd,
      liveFx
    };
  };

  function renderUnifiedPortfolio(p) {
    const sat = (typeof window.getSatelliteV3LiveSummary === 'function')
      ? window.getSatelliteV3LiveSummary()
      : getSatelliteSummaryFallback(p.totalSgd);

    const satPct = Number(sat.satPct) || 0;
    const remDefPct = Math.max(0, 100 - st.corePct - satPct);
    const scale = remDefPct / 30;
    const iglnW = 0.10 * scale;
    const cbuBaseW = 0.15 * scale;
    const sgdCashW = 0.05 * scale;

    const vW = p.rows[0].totalWeight;
    const aW = p.rows[1].totalWeight;
    const coreRoW = (p.roTicker === 'CBU0.L' ? p.rows[2] : p.rows[3]).totalWeight;
    const coreIbW = p.roTicker === 'IB01.L' ? coreRoW : 0;
    const coreCbW = p.roTicker === 'CBU0.L' ? coreRoW : 0;

    const satQldW = Number(sat.qldTotalWeight) || 0;
    const satGdeW = Number(sat.gdeTotalWeight) || 0;
    const satRoW = Number(sat.roTotalWeight) || 0;
    const satIbW = sat.roTicker === 'IB01.L' ? satRoW : 0;
    const satCbW = sat.roTicker === 'CBU0.L' ? satRoW : 0;

    const totIbW = coreIbW + satIbW;
    const totCbW = cbuBaseW + coreCbW + satCbW;
    const overflow = st.corePct + satPct > 100;

    const mergedItems = [
      { label: 'LSE: VWRA', sub: '核心全球大盘', w: vW, cls: 'bg-slate-900', textCls: 'text-slate-900', badge: `核心 ${p.v.votes}/3 灯` },
      { label: 'LSE: AVGS', sub: '核心小盘价值', w: aW, cls: 'bg-emerald-600', textCls: 'text-emerald-800', badge: `核心 ${p.a.votes}/3 灯` },
      { label: 'LSE: IGLN', sub: '底仓实物黄金', w: iglnW, cls: 'bg-amber-500', textCls: 'text-amber-800', badge: '静态底仓' },
      { label: 'LSE: CBU0', sub: `底仓 ${fmtPct(cbuBaseW, 1)} + 避险 ${fmtPct(coreCbW + satCbW, 1)}`, w: totCbW, cls: 'bg-indigo-600', textCls: 'text-indigo-800', badge: (coreCbW + satCbW) > 0.001 ? '含动态停泊' : '静态底仓' },
      { label: 'SGD 安全垫', sub: '现金 / T-bill / SSB', w: sgdCashW, cls: 'bg-sky-500', textCls: 'text-sky-800', badge: '生活储备' },
      { label: 'US: QLD', sub: '卫星 2x 纳指100', w: satQldW, cls: 'bg-teal-600', textCls: 'text-teal-800', badge: `卫星 ${satPct}%` },
      { label: 'US: GDE', sub: '卫星 美股+黄金', w: satGdeW, cls: 'bg-orange-500', textCls: 'text-orange-800', badge: `卫星 ${satPct}%` },
      { label: 'LSE: IB01', sub: `核心停泊 ${fmtPct(coreIbW, 1)} + 卫星停泊 ${fmtPct(satIbW, 1)}`, w: totIbW, cls: 'bg-cyan-600', textCls: 'text-cyan-800', badge: '合并避险总池' }
    ];

    const sumW = mergedItems.reduce((s, it) => s + it.w, 0);
    const barHtml = mergedItems.filter(it => it.w > 0.002).map(it =>
      `<div class="${it.cls} h-full transition-all" style="width:${((it.w / Math.max(sumW, 0.01)) * 100).toFixed(2)}%" title="${esc(it.label)} ${fmtPct(it.w, 1)}"></div>`
    ).join('');

    return `
      <div class="card-surface p-5 sm:p-6 space-y-4 border-indigo-200/80">
        <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <div class="flex items-center gap-2 flex-wrap">
              <h3 class="text-base font-extrabold text-slate-900">100% 全组合实时合并总览（核心 + 防御底仓 + 进攻卫星）</h3>
              <span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-indigo-100 text-indigo-800">合计 ${fmtPct(sumW, 1)}</span>
            </div>
            <p class="text-xs text-slate-500 mt-0.5">自动合并「核心 ${st.corePct}%」与「卫星 ${satPct}%」产生的 <code>IB01.L</code> / <code>CBU0.L</code> 动态停泊仓位，方便你在 IBKR 一笔下单避免重复计算。</p>
          </div>
          <button type="button" id="cfGoSatBtn" class="px-3 py-1.5 rounded-xl text-xs font-bold bg-slate-900 text-white hover:bg-slate-800 transition shrink-0">去进攻卫星页调仓 →</button>
        </div>

        ${overflow ? '<div class="rounded-lg bg-rose-50 border border-rose-200 px-3 py-2 text-xs text-rose-800 font-semibold">提示：当前核心% + 卫星% 超过 100%，请调低其中一项以免重复分配资金。</div>' : ''}

        <div class="w-full h-3.5 rounded-full overflow-hidden flex bg-slate-100">${barHtml}</div>

        <div class="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
          ${mergedItems.map(it => `
            <div class="rounded-xl border ${it.label === 'LSE: IB01' || it.label === 'LSE: CBU0' ? 'border-indigo-200 bg-indigo-50/40' : 'border-slate-200 bg-slate-50/60'} p-3">
              <div class="flex items-center justify-between gap-1">
                <span class="inline-flex items-center gap-1.5 font-extrabold ${it.textCls}">
                  <span class="w-2 h-2 rounded-full ${it.cls}"></span>${esc(it.label)}
                </span>
                <span class="text-[10px] text-slate-500">${esc(it.badge)}</span>
              </div>
              <div class="mt-1.5 flex items-baseline justify-between gap-1">
                <strong class="text-lg font-extrabold text-slate-900 num">${fmtPct(it.w, 1)}</strong>
                <span class="text-[11px] text-slate-500 num" data-sensitive="true">${fmtWan(it.w * p.totalSgd)}</span>
              </div>
              <div class="text-[10px] text-slate-400 mt-0.5 truncate">${esc(it.sub)}</div>
            </div>
          `).join('')}
        </div>
      </div>
    `;
  }

  function render() {
    const root = $('coreFactorRoot');
    if (!root) return;
    const p = computePlan();
    const me = getMonthEndStatus();
    lastOrderSummary = p.rows;

    const vRow = p.rows[0], aRow = p.rows[1], cbuRow = p.rows[2], ibRow = p.rows[3];
    const roRow = p.roTicker === 'CBU0.L' ? cbuRow : ibRow;
    const needsTrade = p.rows.some(r => r.deltaSh !== 0 && !(r.sym === 'VWRA.L' && p.vSkipBand) && !(r.sym === 'AVGS.L' && p.aSkipBand));
    const isFloor30 = st.floorPct >= 0.25;

    const bannerCls = me.isWindow
      ? 'border-amber-300 bg-gradient-to-r from-amber-50 to-white'
      : 'border-emerald-200 bg-gradient-to-r from-emerald-50/70 to-white';
    const windowPill = me.isWindow
      ? '<span class="px-2.5 py-0.5 rounded-full text-xs font-extrabold bg-amber-500 text-white">月末调仓窗口已开启</span>'
      : `<span class="px-2.5 py-0.5 rounded-full text-xs font-bold bg-slate-900 text-white">平时无需操作 · 下次检查 ${esc(me.nextDate)}${me.daysLeft != null ? `（还有 ${me.daysLeft} 天）` : ''}</span>`;

    const presetBtns = [
      [40, 0.70, '标准 40% ⭐', '28W/12S'],
      [45, 0.70, '稳健 45%', '31.5W/13.5S'],
      [50, 0.70, 'FIRE后 50%', '35W/15S']
    ].map(([cp, vs, lbl, sub]) => {
      const act = st.corePct === cp && Math.abs(st.vwraSplit - vs) < 0.01;
      return `<button type="button" data-core-preset="${cp}:${vs}" class="px-3 py-1.5 rounded-xl text-xs font-bold border transition ${act ? 'bg-slate-900 text-white border-slate-900' : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'}">
        ${esc(lbl)} <span class="${act ? 'text-emerald-300' : 'text-slate-400'} font-semibold">${esc(sub)}</span>
      </button>`;
    }).join('');

    root.innerHTML = `
      <!-- Top One-Glance Decision Banner -->
      <div class="card-surface p-5 sm:p-6 border ${bannerCls} space-y-4">
        <div class="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div class="space-y-1.5">
            <div class="flex flex-wrap items-center gap-2">
              <h2 class="text-lg sm:text-xl font-extrabold text-slate-900">${isFloor30 ? '核心权益 v8.3 · Floor30 混动' : '核心权益 v8.2 · DualMF_SMA_Lin'}</h2>
              ${windowPill}
              <span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-white border border-slate-200 text-slate-600">信号基准 ${esc(liveAsOf)} · ${esc(liveSource)}</span>
            </div>
            <p class="text-sm font-bold text-slate-800 num" data-sensitive="true">
              核心 ${st.corePct}% 目标持仓（总流动池 ${fmtWan(p.totalSgd)}）：
              <span class="text-slate-900">VWRA ${fmtPct(vRow.totalWeight, 1)}</span> ·
              <span class="text-emerald-700">AVGS ${fmtPct(aRow.totalWeight, 1)}</span> ·
              <span class="text-indigo-700">${p.roTicker === 'CBU0.L' ? 'CBU0' : 'IB01'} 避险停泊 ${fmtPct(roRow.totalWeight, 1)}</span>
            </p>
            <p class="text-xs text-slate-500">每月最后一个交易日收盘后与进攻卫星同日检查 1 次；单腿偏离 &lt;5% 自动跳过；防御资金自动停泊爱尔兰 UCITS Acc 零美国预扣税。</p>
          </div>
          <div class="flex flex-wrap items-center gap-2 shrink-0">
            <div class="inline-flex rounded-xl border border-slate-200 bg-white p-0.5 text-xs font-semibold">
              <button type="button" data-core-floor="0" class="px-2.5 py-1.5 rounded-lg transition ${!isFloor30 ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-50'}">v8.2 纯三因子 (推荐)</button>
              <button type="button" data-core-floor="0.3" class="px-2.5 py-1.5 rounded-lg transition ${isFloor30 ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-50'}">v8.3 30%底仓</button>
            </div>
            <button type="button" id="cfRefreshBtn" class="px-3 py-2 rounded-xl text-xs font-bold bg-emerald-600 text-white hover:bg-emerald-700 transition">
              ${refreshing ? '刷新中…' : '↻ 刷新实时信号'}
            </button>
          </div>
        </div>

        <!-- 30.6Y Verified Summary Strip -->
        <div class="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-2 border-t border-slate-200/70 text-xs">
          <div class="bg-white/90 rounded-xl border border-slate-200/80 px-3 py-2">
            <div class="text-[10px] text-slate-500">核心 30.6Y 实测 (70W:30S)</div>
            <div class="font-extrabold text-slate-900 num mt-0.5">10.56% / yr（vs 静态 8.83%）</div>
          </div>
          <div class="bg-white/90 rounded-xl border border-slate-200/80 px-3 py-2">
            <div class="text-[10px] text-slate-500">核心最大回撤 (含 00/08/22)</div>
            <div class="font-extrabold text-emerald-700 num mt-0.5">-17.5%（vs 静态 -59.6%）</div>
          </div>
          <div class="bg-white/90 rounded-xl border border-slate-200/80 px-3 py-2">
            <div class="text-[10px] text-slate-500">30.6Y 夏普与自助法显著性</div>
            <div class="font-extrabold text-slate-900 num mt-0.5">SR 0.757 · p=0.995</div>
          </div>
          <div class="bg-white/90 rounded-xl border border-slate-200/80 px-3 py-2">
            <div class="text-[10px] text-slate-500">105w 全组合 (2006–2026)</div>
            <div class="font-extrabold text-slate-900 num mt-0.5">SGD 10.3% · SR 0.82 · DD -12.8%</div>
          </div>
        </div>
      </div>

      <!-- 3 Traffic-Light Factor Cards -->
      <div class="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <!-- VWRA Card -->
        <div class="card-surface p-5 space-y-3 border-t-4 ${p.v.votes >= 2 ? 'border-t-emerald-500' : (p.v.votes === 1 ? 'border-t-amber-500' : 'border-t-rose-400')}">
          <div class="flex items-start justify-between gap-2">
            <div>
              <div class="text-xs font-bold text-slate-500">核心腿 1 · 核心上限 ${Math.round(st.vwraSplit * 100)}%（总池 ${fmtPct(st.corePct * st.vwraSplit / 100, 1)}）</div>
              <h3 class="text-lg font-extrabold text-slate-900 mt-0.5">VWRA.L <span class="text-xs font-semibold text-slate-400">全球大盘 · $${vRow.px.toFixed(2)}</span></h3>
            </div>
            <div class="text-right">
              <div class="text-2xl font-extrabold num ${p.v.votes >= 2 ? 'text-emerald-700' : (p.v.votes === 1 ? 'text-amber-700' : 'text-rose-600')}">${fmtPct(p.vwraRawInCore / st.vwraSplit, 0)}</div>
              <div class="text-[10px] font-semibold text-slate-500">${p.v.votes}/3 灯亮${isFloor30 ? '（含底仓）' : ''}</div>
            </div>
          </div>
          <div class="space-y-2 text-xs">
            <div class="flex items-center justify-between bg-slate-50 rounded-lg px-3 py-2 gap-2">
              <span class="font-medium text-slate-700">趋势：价格 &gt; SMA200 <em class="not-italic text-slate-400 text-[10px] num">($${Number(p.v.price).toFixed(1)} / $${Number(p.v.sma200).toFixed(1)})</em></span>
              ${lightBadge(p.v.sma200_on, fmtSigned(p.v.vs_sma200, 2))}
            </div>
            <div class="flex items-center justify-between bg-slate-50 rounded-lg px-3 py-2 gap-2">
              <span class="font-medium text-slate-700">动量：12M 超额(减 IB01) &gt; 0</span>
              ${lightBadge(p.v.m12_on, fmtSigned(p.v.r12m_ex_rf, 2))}
            </div>
            <div class="flex items-center justify-between bg-slate-50 rounded-lg px-3 py-2 gap-2">
              <span class="font-medium text-slate-700">信用：HYG/IEI &gt; SMA150</span>
              ${lightBadge(p.C.credit_on, fmtSigned(p.C.hyg_iei_vs_sma150, 2))}
            </div>
          </div>
          <div class="pt-2 border-t border-slate-100 text-[11px] text-slate-500 space-y-1">
            <p class="num">12M 总回报 ${fmtSigned(p.v.r12m, 2)} · IB01 ${fmtSigned(p.v.ib01_r12m, 2)}。新增核心资金可选 <strong>WEBN.DE (0.07%)</strong> 降费。</p>
            <p class="num" data-sensitive="true">目标占总池 <strong>${fmtPct(vRow.totalWeight, 1)}</strong>（≈ ${fmtWan(vRow.targetValUsd * liveFx)}）</p>
          </div>
        </div>

        <!-- AVGS Card -->
        <div class="card-surface p-5 space-y-3 border-t-4 ${p.a.votes >= 2 ? 'border-t-emerald-500' : (p.a.votes === 1 ? 'border-t-amber-500' : 'border-t-rose-400')}">
          <div class="flex items-start justify-between gap-2">
            <div>
              <div class="text-xs font-bold text-slate-500">核心腿 2 · 核心上限 ${Math.round((1 - st.vwraSplit) * 100)}%（总池 ${fmtPct(st.corePct * (1 - st.vwraSplit) / 100, 1)}）</div>
              <h3 class="text-lg font-extrabold text-slate-900 mt-0.5">AVGS.L <span class="text-xs font-semibold text-slate-400">小盘价值 · $${aRow.px.toFixed(2)}</span></h3>
            </div>
            <div class="text-right">
              <div class="text-2xl font-extrabold num ${p.a.votes >= 2 ? 'text-emerald-700' : (p.a.votes === 1 ? 'text-amber-700' : 'text-rose-600')}">${fmtPct(p.avgsRawInCore / (1 - st.vwraSplit), 0)}</div>
              <div class="text-[10px] font-semibold text-slate-500">${p.a.votes}/3 灯亮${isFloor30 ? '（含底仓）' : ''}</div>
            </div>
          </div>
          <div class="space-y-2 text-xs">
            <div class="flex items-center justify-between bg-slate-50 rounded-lg px-3 py-2 gap-2">
              <span class="font-medium text-slate-700">趋势：价格 &gt; SMA200 <em class="not-italic text-slate-400 text-[10px] num">($${Number(p.a.price).toFixed(2)} / $${Number(p.a.sma200).toFixed(2)})</em></span>
              ${lightBadge(p.a.sma200_on, fmtSigned(p.a.vs_sma200, 2))}
            </div>
            <div class="flex items-center justify-between bg-slate-50 rounded-lg px-3 py-2 gap-2">
              <span class="font-medium text-slate-700">动量：12M 超额(减 IB01) &gt; 0</span>
              ${lightBadge(p.a.m12_on, fmtSigned(p.a.r12m_ex_rf, 2))}
            </div>
            <div class="flex items-center justify-between bg-slate-50 rounded-lg px-3 py-2 gap-2">
              <span class="font-medium text-slate-700">信用：HYG/IEI &gt; SMA150</span>
              ${lightBadge(p.C.credit_on, fmtSigned(p.C.hyg_iei_vs_sma150, 2))}
            </div>
          </div>
          <div class="pt-2 border-t border-slate-100 text-[11px] text-slate-500 space-y-1">
            <p>二级市场流动性偏薄：IBKR 务必在 <strong>21:30–23:30 SGT</strong> 挂 <strong>Limit 限价单</strong>（严禁市价单）。</p>
            <p class="num" data-sensitive="true">目标占总池 <strong>${fmtPct(aRow.totalWeight, 1)}</strong>（≈ ${fmtWan(aRow.targetValUsd * liveFx)}）</p>
          </div>
        </div>

        <!-- Core Dynamic Risk-Off Card -->
        <div class="card-surface p-5 space-y-3 border-t-4 border-t-indigo-500">
          <div class="flex items-start justify-between gap-2">
            <div>
              <div class="text-xs font-bold text-slate-500">核心动态避险停泊 · 爱尔兰 Acc 0% 预扣税</div>
              <h3 class="text-lg font-extrabold text-slate-900 mt-0.5">${p.roTicker === 'CBU0.L' ? 'LSE: CBU0' : 'LSE: IB01'} <span class="text-xs font-semibold text-slate-400">当前接管</span></h3>
            </div>
            <div class="text-right">
              <div class="text-2xl font-extrabold text-indigo-700 num">${fmtPct(roRow.totalWeight, 1)}</div>
              <div class="text-[10px] font-semibold text-slate-500">占总流动池</div>
            </div>
          </div>
          <div class="space-y-2 text-xs">
            <div class="flex items-center justify-between bg-slate-50 rounded-lg px-3 py-2">
              <span class="font-medium text-slate-700">CBU0 6 个月收益 &gt; 0？</span>
              ${lightBadge(p.bondOn, fmtSigned(p.cbuR6m, 2))}
            </div>
            <div class="rounded-lg px-3 py-2.5 ${p.roTicker === 'CBU0.L' ? 'bg-indigo-50 border border-indigo-200 text-indigo-900' : 'bg-sky-50 border border-sky-200 text-sky-900'}">
              <strong>规则结论：</strong>${p.roTicker === 'CBU0.L'
                ? '美债 6M 动量为正，核心减仓资金停泊 <strong>LSE: CBU0</strong>（7–10Y 美债，捕捉降息资本利得）。'
                : '美债 6M 走弱，核心减仓资金停泊 <strong>LSE: IB01</strong>（0–1Y 超短美债，规避债跌并吃无风险利息）。'}
            </div>
          </div>
          <div class="pt-2 border-t border-slate-100 text-[11px] text-slate-500">
            <p class="num" data-sensitive="true">核心防御金额：<strong>${fmtUsd(roRow.targetValUsd)}</strong>（≈ ${fmtWan(roRow.targetValUsd * liveFx)}），与下方 100% 总览自动合并。</p>
          </div>
        </div>
      </div>

      <!-- Core Order Calculator -->
      <div class="card-surface p-5 sm:p-6 space-y-4">
        <div class="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <h3 class="text-base font-extrabold text-slate-900">核心 40% 实盘持仓与月末调仓计算器</h3>
            <p class="text-xs text-slate-500">填入核心槽位对应的实盘股数（不含静态 15% CBU0 底仓与卫星停泊），自动计算买卖股数与 ±5% 死区</p>
          </div>
          <div class="flex flex-wrap gap-1.5">${presetBtns}</div>
        </div>

        <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 bg-slate-50 p-3.5 rounded-xl border border-slate-200 text-xs">
          <div>
            <label for="cfTotalSgd" class="block font-semibold text-slate-700 mb-1">总流动池 (SGD)</label>
            <input type="number" id="cfTotalSgd" step="1000" min="0" value="${Math.round(p.totalSgd)}" data-sensitive="true" class="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white font-bold num" />
            <div class="text-[10px] text-slate-400 mt-0.5">${st.totalOverride > 0 ? '手动覆盖 · <button type="button" id="cfAutoTotalBtn" class="underline text-emerald-700">恢复联动本月</button>' : '已自动联动「本月」'}</div>
          </div>
          <div>
            <label for="cfCorePct" class="block font-semibold text-slate-700 mb-1">核心上限 (%)</label>
            <input type="number" id="cfCorePct" step="1" min="0" max="100" value="${st.corePct}" class="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white font-bold num" />
            <div class="text-[10px] text-slate-400 mt-0.5">当前 ${fmtWan(p.coreSgd)}</div>
          </div>
          <div>
            <label for="cfShVWRA" class="block font-semibold text-slate-700 mb-1">持有 VWRA (股)</label>
            <input type="number" id="cfShVWRA" step="1" min="0" value="${st.sh['VWRA.L']}" data-sensitive="true" class="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white font-bold num" />
            <div class="text-[10px] text-slate-400 mt-0.5">市价 $${vRow.px.toFixed(2)}</div>
          </div>
          <div>
            <label for="cfShAVGS" class="block font-semibold text-slate-700 mb-1">持有 AVGS (股)</label>
            <input type="number" id="cfShAVGS" step="1" min="0" value="${st.sh['AVGS.L']}" data-sensitive="true" class="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white font-bold num" />
            <div class="text-[10px] text-slate-400 mt-0.5">市价 $${aRow.px.toFixed(2)}</div>
          </div>
          <div>
            <label for="cfShCBU0" class="block font-semibold text-slate-700 mb-1">核心停泊 CBU0 (股)</label>
            <input type="number" id="cfShCBU0" step="1" min="0" value="${st.sh['CBU0.L']}" data-sensitive="true" class="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white font-bold num" />
            <div class="text-[10px] text-slate-400 mt-0.5">市价 $${cbuRow.px.toFixed(2)}</div>
          </div>
          <div>
            <label for="cfShIB01" class="block font-semibold text-slate-700 mb-1">核心停泊 IB01 (股)</label>
            <input type="number" id="cfShIB01" step="1" min="0" value="${st.sh['IB01.L']}" data-sensitive="true" class="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white font-bold num" />
            <div class="text-[10px] text-slate-400 mt-0.5">市价 $${ibRow.px.toFixed(2)}</div>
          </div>
        </div>

        <div class="overflow-x-auto">
          <table class="w-full text-xs text-left border-collapse">
            <thead>
              <tr class="border-b border-slate-200 text-slate-500">
                <th class="py-2.5 px-3 font-semibold">标的</th>
                <th class="py-2.5 px-3 font-semibold text-right">目标占比 (核心 / 总池)</th>
                <th class="py-2.5 px-3 font-semibold text-right">目标金额 (USD / SGD)</th>
                <th class="py-2.5 px-3 font-semibold text-right">当前 → 目标股数</th>
                <th class="py-2.5 px-3 font-semibold text-right">预计调仓额</th>
                <th class="py-2.5 px-3 font-semibold text-right">明确操作提醒</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-100">
              ${p.rows.map(r => `
                <tr class="hover:bg-slate-50">
                  <td class="py-3 px-3 font-bold text-slate-900 whitespace-nowrap">
                    ${esc('LSE: ' + r.sym.replace('.L', ''))}
                    <span class="block text-[10px] font-normal text-slate-400">${r.sym === 'VWRA.L' ? '全球大盘 Acc' : (r.sym === 'AVGS.L' ? '全球小盘价值 Acc' : (r.sym === 'CBU0.L' ? '7–10Y 美债 Acc' : '0–1Y 超短美债 Acc'))}</span>
                  </td>
                  <td class="py-3 px-3 text-right num whitespace-nowrap">
                    <strong class="text-slate-900">${fmtPct(r.coreWeight, 1)}</strong>
                    <span class="text-slate-400"> / ${fmtPct(r.totalWeight, 1)}</span>
                  </td>
                  <td class="py-3 px-3 text-right num whitespace-nowrap" data-sensitive="true">
                    <div class="font-bold text-slate-900">${fmtUsd(r.targetValUsd)}</div>
                    <div class="text-[10px] text-slate-400">${fmtSgd(r.targetValUsd * liveFx)}</div>
                  </td>
                  <td class="py-3 px-3 text-right num whitespace-nowrap" data-sensitive="true">
                    <span class="text-slate-500">${r.curSh}</span> → <strong class="text-slate-900">${r.targetSh}</strong> 股
                  </td>
                  <td class="py-3 px-3 text-right num whitespace-nowrap ${r.deltaUsd > 0 ? 'text-emerald-700 font-semibold' : (r.deltaUsd < 0 ? 'text-rose-600 font-semibold' : 'text-slate-400')}" data-sensitive="true">
                    ${r.deltaUsd === 0 ? '—' : `${r.deltaUsd > 0 ? '+' : '−'}${fmtUsd(Math.abs(r.deltaUsd))}`}
                  </td>
                  <td class="py-3 px-3 text-right whitespace-nowrap">
                    <span class="inline-block px-2.5 py-1 rounded-full text-[11px] ${r.actionCls}">${esc(r.actionText)}</span>
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>

        <div class="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 text-xs">
          <label class="inline-flex items-center gap-2 font-semibold text-slate-700 cursor-pointer">
            <input type="checkbox" id="cfDeadbandChk" ${st.useDeadband ? 'checked' : ''} class="rounded border-slate-300 text-emerald-600" />
            <span>启用 ±5% 单腿死区（过滤小幅波动；清仓至 0% 不受限制）</span>
          </label>
          <div class="flex flex-wrap items-center gap-2">
            <span class="text-[11px] text-slate-400 num">USD/SGD ${liveFx.toFixed(4)}</span>
            <button type="button" id="cfCopyBtn" class="px-3 py-1.5 rounded-lg font-bold bg-slate-900 text-white hover:bg-slate-800 transition">一键复制核心调仓清单</button>
            <button type="button" id="cfApplyBtn" ${needsTrade ? '' : 'disabled'} class="px-3 py-1.5 rounded-lg font-bold bg-emerald-600 text-white hover:bg-emerald-700 disabled:bg-slate-200 disabled:text-slate-400 transition">应用目标至当前持仓</button>
          </div>
        </div>
        ${st.lastExec ? `<p class="text-[11px] text-slate-400 num">上次记录核心调仓：${esc(st.lastExec.date)}（VWRA ${fmtPct(st.lastExec.vwraExp, 0)} · AVGS ${fmtPct(st.lastExec.avgsExp, 0)} · 停泊 ${esc(st.lastExec.roTicker)}${st.lastExec.floorPct > 0 ? ` · 底仓 ${Math.round(st.lastExec.floorPct * 100)}%` : ''}）</p>` : ''}
      </div>

      ${renderUnifiedPortfolio(p)}

      <!-- Simple Month-End 3-Step SOP -->
      <div class="card-surface p-4 sm:p-5 bg-slate-50/70">
        <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-1 mb-2">
          <h4 class="text-xs font-extrabold text-slate-800 uppercase tracking-wide">月末 5 分钟双引擎统一执行 SOP</h4>
          <span class="text-[11px] text-slate-500">核心 v8.2（±5% 死区）+ 卫星 v3.0（±10% 死区）同日一次完成</span>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs text-slate-700">
          <div class="bg-white rounded-xl border border-slate-200 p-3"><strong>① 月末看灯</strong>：每个月最后一个交易日收盘后点一次「刷新实时信号」，核对核心与卫星红绿灯，按上方「100% 合并总览」汇总 IB01/CBU0。</div>
          <div class="bg-white rounded-xl border border-slate-200 p-3"><strong>② IBKR 限价单窗口</strong>：<code>AVGS.L</code> / <code>IB01.L</code> 建议在 <strong>21:30–23:30 SGT</strong>（欧美重叠时段）挂 Limit 单；<code>QLD</code> / <code>GDE</code> 避开美股开盘前 5 分钟。</div>
          <div class="bg-white rounded-xl border border-slate-200 p-3"><strong>③ 新资金降费路由</strong>：新增核心全市场仓位优先买 <code>WEBN.DE</code>（0.07%），并优先补欠配标的减少卖出换手。</div>
        </div>
      </div>
    `;

    bindEvents();
    applyMask();
  }

  function bindEvents() {
    const rb = $('cfRefreshBtn');
    if (rb) rb.onclick = refreshLive;

    const goSat = $('cfGoSatBtn');
    if (goSat) goSat.onclick = () => { if (typeof switchTab === 'function') switchTab('satellite'); };

    document.querySelectorAll('[data-core-floor]').forEach(btn => {
      btn.onclick = () => {
        st.floorPct = Number(btn.dataset.coreFloor) || 0;
        saveState();
        render();
        toast(st.floorPct >= 0.25 ? '已切换至 v8.3（30% 永久底仓 + 70% 三因子）' : '已切换至 v8.2（100% 纯三因子 DualMF_SMA_Lin）');
      };
    });

    document.querySelectorAll('[data-core-preset]').forEach(btn => {
      btn.onclick = () => {
        const [cp, vs] = btn.dataset.corePreset.split(':').map(Number);
        st.corePct = cp;
        st.vwraSplit = vs;
        saveState();
        render();
        toast(`已切换至核心占比 ${cp}%（${(cp * vs).toFixed(1)}% VWRA / ${(cp * (1 - vs)).toFixed(1)}% AVGS）`);
      };
    });

    const autoBtn = $('cfAutoTotalBtn');
    if (autoBtn) autoBtn.onclick = () => { st.totalOverride = 0; saveState(); render(); };

    const bindNum = (id, fn) => {
      const el = $(id);
      if (!el) return;
      el.addEventListener('change', () => { fn(Number(el.value)); saveState(); render(); });
    };
    bindNum('cfTotalSgd', v => { st.totalOverride = Math.max(0, v || 0); });
    bindNum('cfCorePct', v => { st.corePct = Math.max(0, Math.min(100, Math.round(v || 0))); });
    bindNum('cfShVWRA', v => { st.sh['VWRA.L'] = Math.max(0, Math.floor(v || 0)); });
    bindNum('cfShAVGS', v => { st.sh['AVGS.L'] = Math.max(0, Math.floor(v || 0)); });
    bindNum('cfShCBU0', v => { st.sh['CBU0.L'] = Math.max(0, Math.floor(v || 0)); });
    bindNum('cfShIB01', v => { st.sh['IB01.L'] = Math.max(0, Math.floor(v || 0)); });

    const dbChk = $('cfDeadbandChk');
    if (dbChk) dbChk.onchange = () => { st.useDeadband = dbChk.checked; saveState(); render(); };

    const copyBtn = $('cfCopyBtn');
    if (copyBtn) {
      copyBtn.onclick = () => {
        const p = computePlan();
        const modeTxt = st.floorPct >= 0.25 ? 'v8.3 Floor30' : 'v8.2 DualMF_SMA_Lin';
        const lines = [
          `【SG FIRE 核心权益 ${modeTxt} 调仓清单 · ${liveAsOf}】`,
          `核心占比 ${st.corePct}% (VWRA ${Math.round(st.vwraSplit * 100)}% : AVGS ${Math.round((1 - st.vwraSplit) * 100)}%) | 防御 ${p.roTicker} | USD/SGD ${liveFx.toFixed(4)}`,
          `信号：VWRA ${p.v.votes}/3 (${fmtPct(p.vwraRawInCore / st.vwraSplit, 0)}) · AVGS ${p.a.votes}/3 (${fmtPct(p.avgsRawInCore / (1 - st.vwraSplit), 0)}) · HYG/IEI ${fmtSigned(p.C.hyg_iei_vs_sma150, 2)}`,
          '---'
        ];
        lastOrderSummary.forEach(r => {
          lines.push(`${r.sym.padEnd(7)} | 目标 ${r.targetSh} 股 (${fmtUsd(r.targetValUsd)}, 总池${fmtPct(r.totalWeight, 1)}) | 当前 ${r.curSh} 股 | ${r.actionText}`);
        });
        lines.push('提醒：AVGS.L / IB01.L 请在 21:30–23:30 SGT 挂 Limit 限价单；新增全市场资金优先买 WEBN.DE。');
        const txt = lines.join('\n');
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(txt).then(() => toast('已复制核心调仓清单')).catch(() => toast('复制失败，请手动选中复制'));
        } else {
          toast('当前浏览器不支持自动复制');
        }
      };
    }

    const applyBtn = $('cfApplyBtn');
    if (applyBtn) {
      applyBtn.onclick = () => {
        const p = computePlan();
        p.rows.forEach(r => { st.sh[r.sym] = r.targetSh; });
        st.lastExec = {
          date: new Date().toISOString().slice(0, 10),
          vwraExp: p.vwraEffInCore / st.vwraSplit,
          avgsExp: p.avgsEffInCore / (1 - st.vwraSplit),
          roTicker: p.roTicker,
          floorPct: st.floorPct
        };
        saveState();
        render();
        toast('已按目标股数更新核心持仓记录');
      };
    }
  }

  function init() {
    if ($('coreFactorRoot')) {
      render();
      fetch('snapshot.json?t=' + Date.now(), { cache: 'no-store' })
        .then(r => r.ok ? r.json() : null)
        .then(snap => { if (snap) window.onSatelliteSnapshot(snap); })
        .catch(() => {});
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
