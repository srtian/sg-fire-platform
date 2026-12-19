// ==================== 进攻卫星 v3.0 · 正交多因子月末驾驶舱 ====================
// 策略：QLD (Q_3F: EMA50/200 + 12M动量 + HYG/IEI信用 × 25%轻度波动率阀)
//       GDE (G_3Leg: SPY/SMA200 + GLD/SMA200 + TIP/SMA200 三灯投票)
//       避险停泊 DynBond (CBU0 6M>0 → LSE:CBU0，否则 → LSE:IB01，爱尔兰 Acc 零预扣税)
// 比例：卫星内部 40% QLD : 60% GDE；积累期 30% 总流动池 (12Q/18G)，35岁 FIRE后 20% (8Q/12G)
// 频率：月末检查一次 + 单腿目标变化 <10% 死区过滤（年均交易 ~6 次）
(function () {
  'use strict';

  const SAT_V3_KEY = 'sg_fire_satellite_v3';
  const LIVE_API_URL = '/api/satellite-live';
  const DEADBAND = 0.10; // ±10% exposure deadband inside each leg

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

  // Fallback verified 2026-12-18 snapshot so UI is never blank offline
  const SEED_FACTORS = {
    as_of: '2026-12-18',
    qqq: {
      as_of: '2026-12-18', ema50_vs_200: -0.00608, ema_on: false,
      r3m: -0.08574, r6m: -0.08042, r12m: 0.13437, m12_on: true,
      hyg_iei_vs_sma150: -0.01157, credit_on: false,
      rvol20: 0.4431, vol_scale: 0.5642, qld_target_q3f: 0.1881, qld_target_simple: 0.5
    },
    gde: {
      legs: {
        spy: { as_of: '2026-12-18', vs_sma200: -0.00568, r12m: 0.09865, on: false },
        gld: { as_of: '2026-12-18', vs_sma200: -0.15114, r12m: -0.16354, on: false },
        tip: { as_of: '2026-12-18', vs_sma200: -0.01433, r12m: -0.0111, on: false }
      },
      lights_on: 0,
      gde_target_g3l: 0.0
    },
    risk_off: { as_of: '2026-12-17', cbu0_r6m: -0.01071, ticker: 'IB01.L', bond_on: false }
  };

  const SEED_QUOTES = {
    QLD: 77.10, GDE: 46.72, 'CBU0.L': 152.41, 'IB01.L': 123.08, QQQ: 677.90
  };

  function defaultV3State() {
    return {
      satPct: 30,          // % of total liquid pool (default 30% = 12% QLD + 18% GDE)
      qldSplit: 0.40,      // QLD share inside satellite (0.40 -> 40:60)
      mode: 'q3f',         // 'q3f' | 'simple'
      totalOverride: 0,    // 0 = auto-pull latest liquid pool from 本月 ledger
      useDeadband: true,   // ±10% exposure deadband
      sh: { QLD: 0, GDE: 0, 'CBU0.L': 0, 'IB01.L': 0 },
      lastExec: null,      // { date, qldExp, gdeExp, roTicker }
      notes: ''
    };
  }

  function sanitizeV3(raw) {
    const d = defaultV3State();
    if (!raw || typeof raw !== 'object') return d;
    const sp = Number(raw.satPct);
    if (isFinite(sp) && sp >= 0 && sp <= 60) d.satPct = Math.round(sp);
    const qs = Number(raw.qldSplit);
    if (isFinite(qs) && qs >= 0 && qs <= 1) d.qldSplit = Number(qs.toFixed(2));
    if (raw.mode === 'q3f' || raw.mode === 'simple') d.mode = raw.mode;
    if (raw.totalOverride != null) d.totalOverride = Math.max(0, Number(raw.totalOverride) || 0);
    if (typeof raw.useDeadband === 'boolean') d.useDeadband = raw.useDeadband;
    if (raw.sh && typeof raw.sh === 'object') {
      ['QLD', 'GDE', 'CBU0.L', 'IB01.L'].forEach(k => {
        d.sh[k] = Math.max(0, Math.floor(Number(raw.sh[k]) || 0));
      });
    }
    if (raw.lastExec && typeof raw.lastExec === 'object') {
      d.lastExec = {
        date: String(raw.lastExec.date || '').slice(0, 10),
        qldExp: Math.max(0, Math.min(1, Number(raw.lastExec.qldExp) || 0)),
        gdeExp: Math.max(0, Math.min(1, Number(raw.lastExec.gdeExp) || 0)),
        roTicker: raw.lastExec.roTicker === 'CBU0.L' ? 'CBU0.L' : 'IB01.L'
      };
    }
    return d;
  }

  function loadV3() {
    try {
      const r = JSON.parse(localStorage.getItem(SAT_V3_KEY) || 'null');
      return sanitizeV3(r);
    } catch (e) { return defaultV3State(); }
  }

  let st = loadV3();
  let liveFactors = null;
  let liveQuotes = Object.assign({}, SEED_QUOTES);
  let liveFx = 1.3024;
  let liveSource = 'snapshot';
  let liveAsOf = SEED_FACTORS.as_of;
  let refreshing = false;
  let lastOrderSummary = [];

  function saveV3(markDirty = true) {
    try { localStorage.setItem(SAT_V3_KEY, JSON.stringify(st)); } catch (e) {}
    if (markDirty && typeof markLocalVaultDirty === 'function') markLocalVaultDirty();
  }

  window.getSatelliteV3State = () => JSON.parse(JSON.stringify(st));
  window.setSatelliteV3State = (raw, opts = {}) => {
    st = sanitizeV3(raw);
    saveV3(opts.markDirty !== false);
    if ($('satFactorRoot')) render();
  };

  // Auto-sync when global snapshot.json loads or refreshes
  const prevOnSatSnap = window.onSatelliteSnapshot;
  window.onSatelliteSnapshot = function (snap) {
    if (typeof prevOnSatSnap === 'function') prevOnSatSnap(snap);
    if (snap && snap.fx && snap.fx.usdsgd > 0) liveFx = Number(snap.fx.usdsgd);
    if (snap && snap.satellite) {
      if (snap.satellite.usdsgd_spot > 0) liveFx = Number(snap.satellite.usdsgd_spot);
      if (snap.satellite.quotes) {
        Object.keys(snap.satellite.quotes).forEach(k => {
          const p = Number(snap.satellite.quotes[k]?.price);
          if (p > 0) liveQuotes[k] = p;
        });
      }
      if (snap.satellite.factors && snap.satellite.factors.qqq) {
        liveFactors = snap.satellite.factors;
        liveAsOf = snap.satellite.factors.as_of || snap.satellite.as_of || snap.as_of || liveAsOf;
        liveSource = 'snapshot.json';
      }
    }
    if (snap && snap.etfs) {
      ['CBU0.L', 'IB01.L'].forEach(k => {
        const p = Number(snap.etfs[k]?.price);
        if (p > 0 && !snap.satellite?.quotes?.[k]) liveQuotes[k] = p;
      });
    }
    if ($('satFactorRoot')) render();
  };

  function applyLiveApiData(data, srcLabel = 'Vercel 实时') {
    if (!data || typeof data !== 'object') return;
    if (data.fx_spot > 0) liveFx = Number(data.fx_spot);
    if (data.quotes) {
      Object.keys(data.quotes).forEach(k => {
        const p = Number(data.quotes[k]?.price);
        if (p > 0) liveQuotes[k] = p;
      });
    }
    if (data.factors && data.factors.qqq) {
      liveFactors = data.factors;
      liveAsOf = data.factors.as_of || data.latest_eod_date || liveAsOf;
      liveSource = srcLabel;
    }
    if ($('satFactorRoot')) render();
  }

  window.onSatelliteV3LiveData = data => applyLiveApiData(data, 'Vercel 实时');
  window.refreshSatelliteV3UI = () => { if ($('satFactorRoot')) render(); };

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
      if (typeof window.onCoreFactorLiveData === 'function') window.onCoreFactorLiveData(data);
      toast('已刷新核心 v8.2 与卫星 v3.0 最新信号');
    } catch (e) {
      // Fallback: reload snapshot.json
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
    return 1024000; // Default 105w - 2.6w CPF = 102.4w liquid (96.1w non-SRS + 6.3w SRS)
  }

  function getTotalLiquidSgd() {
    return st.totalOverride > 0 ? st.totalOverride : getLatestLedgerLiquidSgd();
  }

  function getMonthEndStatus() {
    // Use Singapore date (UTC+8)
    const now = new Date();
    const sgtStr = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Singapore', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
    const [y, m, d] = sgtStr.split('-').map(Number);
    const lastDay = new Date(Date.UTC(y, m, 0));
    // Roll back weekend to last weekday
    while (lastDay.getUTCDay() === 0 || lastDay.getUTCDay() === 6) {
      lastDay.setUTCDate(lastDay.getUTCDate() - 1);
    }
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
    const F = liveFactors || SEED_FACTORS;
    const q = F.qqq || SEED_FACTORS.qqq;
    const g = F.gde || SEED_FACTORS.gde;
    const ro = F.risk_off || SEED_FACTORS.risk_off;

    const qExpRaw = st.mode === 'simple' ? Number(q.qld_target_simple) : Number(q.qld_target_q3f);
    const gExpRaw = Number(g.gde_target_g3l);
    const roTicker = ro.ticker === 'CBU0.L' ? 'CBU0.L' : 'IB01.L';

    const totalSgd = getTotalLiquidSgd();
    const totalUsd = totalSgd / liveFx;
    const satFrac = st.satPct / 100;
    const satUsd = totalUsd * satFrac;
    const satSgd = totalSgd * satFrac;

    const qldCapTotal = satFrac * st.qldSplit;         // e.g. 0.30 * 0.40 = 0.12
    const gdeCapTotal = satFrac * (1 - st.qldSplit);   // e.g. 0.30 * 0.60 = 0.18

    // Calculate current actual values & implied exposures inside each leg
    const px = {
      QLD: liveQuotes.QLD || SEED_QUOTES.QLD,
      GDE: liveQuotes.GDE || SEED_QUOTES.GDE,
      'CBU0.L': liveQuotes['CBU0.L'] || SEED_QUOTES['CBU0.L'],
      'IB01.L': liveQuotes['IB01.L'] || SEED_QUOTES['IB01.L']
    };

    const curVal = {};
    ['QLD', 'GDE', 'CBU0.L', 'IB01.L'].forEach(k => { curVal[k] = (st.sh[k] || 0) * px[k]; });
    const qldCapUsd = satUsd * st.qldSplit;
    const gdeCapUsd = satUsd * (1 - st.qldSplit);

    const curQExp = qldCapUsd > 0 ? curVal.QLD / qldCapUsd : 0;
    const curGExp = gdeCapUsd > 0 ? curVal.GDE / gdeCapUsd : 0;
    const hasAnyPos = (curVal.QLD + curVal.GDE + curVal['CBU0.L'] + curVal['IB01.L']) > 100;

    // Optional ±10% deadband inside each leg (only skip partial trims; always allow full exit to 0!)
    const qSkipBand = st.useDeadband && hasAnyPos && qExpRaw > 0 && Math.abs(qExpRaw - curQExp) < DEADBAND;
    const gSkipBand = st.useDeadband && hasAnyPos && gExpRaw > 0 && Math.abs(gExpRaw - curGExp) < DEADBAND;
    const qExpEff = qSkipBand ? curQExp : qExpRaw;
    const gExpEff = gSkipBand ? curGExp : gExpRaw;

    const tgtUsd = {
      QLD: qldCapUsd * qExpEff,
      GDE: gdeCapUsd * gExpEff,
      'CBU0.L': 0,
      'IB01.L': 0
    };
    const idleUsd = Math.max(0, satUsd - tgtUsd.QLD - tgtUsd.GDE);
    tgtUsd[roTicker] = idleUsd;

    const rows = ['QLD', 'GDE', 'CBU0.L', 'IB01.L'].map(sym => {
      const targetVal = tgtUsd[sym];
      const targetSh = px[sym] > 0 ? Math.floor(targetVal / px[sym]) : 0;
      const curSh = st.sh[sym] || 0;
      const deltaSh = targetSh - curSh;
      const deltaUsd = deltaSh * px[sym];
      const satWeight = satUsd > 0 ? targetVal / satUsd : 0;
      const totalWeight = totalUsd > 0 ? targetVal / totalUsd : 0;

      let actionText = '持有不动';
      let actionCls = 'bg-slate-100 text-slate-600';
      if ((sym === 'QLD' && qSkipBand) || (sym === 'GDE' && gSkipBand)) {
        actionText = '死区内不动 (<10%)';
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
        satWeight, totalWeight, actionText, actionCls
      };
    });

    return {
      F, q, g, ro, roTicker,
      totalSgd, totalUsd, satFrac, satUsd, satSgd,
      qldCapTotal, gdeCapTotal,
      qExpRaw, gExpRaw, qExpEff, gExpEff, qSkipBand, gSkipBand,
      idleUsd, rows
    };
  }

  window.getSatelliteV3LiveSummary = function () {
    const p = computePlan();
    const roRow = p.roTicker === 'CBU0.L' ? p.rows[2] : p.rows[3];
    return {
      satPct: st.satPct,
      qldSplit: st.qldSplit,
      mode: st.mode,
      qldTotalWeight: p.rows[0].totalWeight,
      gdeTotalWeight: p.rows[1].totalWeight,
      roTotalWeight: roRow.totalWeight,
      roTicker: p.roTicker,
      totalSgd: p.totalSgd,
      liveFx
    };
  };

  function render() {
    const root = $('satFactorRoot');
    if (!root) return;
    const p = computePlan();
    const me = getMonthEndStatus();
    lastOrderSummary = p.rows;

    const qRow = p.rows[0], gRow = p.rows[1], cbuRow = p.rows[2], ibRow = p.rows[3];
    const roRow = p.roTicker === 'CBU0.L' ? cbuRow : ibRow;
    const needsTrade = p.rows.some(r => r.deltaSh !== 0 && !(r.sym === 'QLD' && p.qSkipBand) && !(r.sym === 'GDE' && p.gSkipBand));
    const qLights = (p.q.ema_on ? 1 : 0) + (p.q.m12_on ? 1 : 0) + (p.q.credit_on ? 1 : 0);
    const gLights = p.g.lights_on != null ? p.g.lights_on : ((p.g.legs.spy.on ? 1 : 0) + (p.g.legs.gld.on ? 1 : 0) + (p.g.legs.tip.on ? 1 : 0));

    const bannerCls = me.isWindow
      ? 'border-amber-300 bg-gradient-to-r from-amber-50 to-white'
      : 'border-emerald-200 bg-gradient-to-r from-emerald-50/70 to-white';
    const windowPill = me.isWindow
      ? '<span class="px-2.5 py-0.5 rounded-full text-xs font-extrabold bg-amber-500 text-white">月末调仓窗口已开启</span>'
      : `<span class="px-2.5 py-0.5 rounded-full text-xs font-bold bg-slate-900 text-white">平时无需操作 · 下次检查 ${esc(me.nextDate)}${me.daysLeft != null ? `（还有 ${me.daysLeft} 天）` : ''}</span>`;

    const presetBtns = [
      [30, 0.40, '积累期 30% ⭐', '12Q/18G'],
      [25, 0.40, '均衡 25%', '10Q/15G'],
      [20, 0.40, 'FIRE后 20%', '8Q/12G'],
      [15, 0.40, '保守 15%', '6Q/9G']
    ].map(([sp, qs, lbl, sub]) => {
      const act = st.satPct === sp && Math.abs(st.qldSplit - qs) < 0.01;
      return `<button type="button" data-sat-preset="${sp}:${qs}" class="px-3 py-1.5 rounded-xl text-xs font-bold border transition ${act ? 'bg-slate-900 text-white border-slate-900' : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'}">
        ${esc(lbl)} <span class="${act ? 'text-emerald-300' : 'text-slate-400'} font-semibold">${esc(sub)}</span>
      </button>`;
    }).join('');

    root.innerHTML = `
      <!-- Top One-Glance Decision Banner -->
      <div class="card-surface p-5 sm:p-6 border ${bannerCls} space-y-4">
        <div class="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div class="space-y-1.5">
            <div class="flex flex-wrap items-center gap-2">
              <h2 class="text-lg sm:text-xl font-extrabold text-slate-900">进攻卫星 v3.0 · 正交多因子</h2>
              ${windowPill}
              <span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-white border border-slate-200 text-slate-600">信号基准 ${esc(liveAsOf)} · ${esc(liveSource)}</span>
            </div>
            <p class="text-sm font-bold text-slate-800 num" data-sensitive="true">
              目标持仓（占总流动池 ${fmtWan(p.totalSgd)}）：
              <span class="text-emerald-700">QLD ${fmtPct(qRow.totalWeight, 1)}</span> ·
              <span class="text-amber-700">GDE ${fmtPct(gRow.totalWeight, 1)}</span> ·
              <span class="text-indigo-700">${p.roTicker === 'CBU0.L' ? 'CBU0' : 'IB01'} 避险停泊 ${fmtPct(roRow.totalWeight, 1)}</span>
            </p>
            <p class="text-xs text-slate-500">每月最后一个交易日收盘后检查 1 次（年均约 6 笔），单腿变化 &lt;10% 自动跳过；空仓停泊爱尔兰 UCITS Acc 零美国预扣税。</p>
          </div>
          <div class="flex flex-wrap items-center gap-2 shrink-0">
            <div class="inline-flex rounded-xl border border-slate-200 bg-white p-0.5 text-xs font-semibold">
              <button type="button" data-sat-mode="q3f" class="px-2.5 py-1.5 rounded-lg transition ${st.mode === 'q3f' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-50'}">Q_3F 三因子 (推荐)</button>
              <button type="button" data-sat-mode="simple" class="px-2.5 py-1.5 rounded-lg transition ${st.mode === 'simple' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-50'}">Q_Simple 极简</button>
            </div>
            <button type="button" id="satV3RefreshBtn" class="px-3 py-2 rounded-xl text-xs font-bold bg-emerald-600 text-white hover:bg-emerald-700 transition">
              ${refreshing ? '刷新中…' : '↻ 刷新实时信号'}
            </button>
          </div>
        </div>

        <!-- 20.5Y Verified Summary Strip -->
        <div class="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-2 border-t border-slate-200/70 text-xs">
          <div class="bg-white/90 rounded-xl border border-slate-200/80 px-3 py-2">
            <div class="text-[10px] text-slate-500">卫星 20.5Y 实测 (40Q:60G)</div>
            <div class="font-extrabold text-slate-900 num mt-0.5">21.6% / yr · Sharpe 0.97</div>
          </div>
          <div class="bg-white/90 rounded-xl border border-slate-200/80 px-3 py-2">
            <div class="text-[10px] text-slate-500">卫星最大回撤 (含 08 / 22)</div>
            <div class="font-extrabold text-emerald-700 num mt-0.5">-28.8%（vs B&amp;H -63.8%）</div>
          </div>
          <div class="bg-white/90 rounded-xl border border-slate-200/80 px-3 py-2">
            <div class="text-[10px] text-slate-500">样本内 / 样本外 Sharpe</div>
            <div class="font-extrabold text-slate-900 num mt-0.5">IS 1.02 · OOS 0.93</div>
          </div>
          <div class="bg-white/90 rounded-xl border border-slate-200/80 px-3 py-2 flex flex-col justify-between">
            <div>
              <div class="text-[10px] text-slate-500">总组合 (v8.2 核心+卫星)</div>
              <div class="font-extrabold text-slate-900 num mt-0.5">SGD 10.3% · SR 0.82 · DD -12.8%</div>
            </div>
            <button type="button" id="satV3GoCoreBtn" class="text-[10px] text-emerald-700 font-bold hover:underline text-left mt-0.5">查看核心 VWRA+AVGS 三因子 →</button>
          </div>
        </div>
      </div>

      <!-- 3 Simple Traffic-Light Factor Cards -->
      <div class="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <!-- QLD Card -->
        <div class="card-surface p-5 space-y-3 border-t-4 ${p.qExpRaw > 0.5 ? 'border-t-emerald-500' : (p.qExpRaw > 0 ? 'border-t-amber-500' : 'border-t-rose-400')}">
          <div class="flex items-start justify-between gap-2">
            <div>
              <div class="text-xs font-bold text-slate-500">进攻腿 1 · 卫星上限 ${Math.round(st.qldSplit * 100)}%（总池 ${fmtPct(p.qldCapTotal, 0)}）</div>
              <h3 class="text-lg font-extrabold text-slate-900 mt-0.5">QLD <span class="text-xs font-semibold text-slate-400">2x 纳指100 · $${p.rows[0].px.toFixed(2)}</span></h3>
            </div>
            <div class="text-right">
              <div class="text-2xl font-extrabold num ${p.qExpRaw > 0.5 ? 'text-emerald-700' : (p.qExpRaw > 0 ? 'text-amber-700' : 'text-rose-600')}">${fmtPct(p.qExpRaw, 0)}</div>
              <div class="text-[10px] font-semibold text-slate-500">占 QLD 额度</div>
            </div>
          </div>
          <div class="space-y-2 text-xs">
            <div class="flex items-center justify-between bg-slate-50 rounded-lg px-3 py-2">
              <span class="font-medium text-slate-700">趋势：QQQ EMA50 &gt; EMA200</span>
              ${lightBadge(p.q.ema_on, fmtSigned(p.q.ema50_vs_200, 2))}
            </div>
            <div class="flex items-center justify-between bg-slate-50 rounded-lg px-3 py-2">
              <span class="font-medium text-slate-700">动量：QQQ 12 个月收益 &gt; 0</span>
              ${lightBadge(p.q.m12_on, fmtSigned(p.q.r12m, 1))}
            </div>
            <div class="flex items-center justify-between bg-slate-50 rounded-lg px-3 py-2 ${st.mode === 'simple' ? 'opacity-40' : ''}">
              <span class="font-medium text-slate-700">信用：HYG/IEI &gt; SMA150</span>
              ${lightBadge(p.q.credit_on, fmtSigned(p.q.hyg_iei_vs_sma150, 2))}
            </div>
          </div>
          <div class="pt-2 border-t border-slate-100 text-xs ${st.mode === 'simple' ? 'text-slate-400' : 'text-slate-600'}">
            <div class="flex items-center justify-between mb-1">
              <span>波动率安全阀（20D 年化 &gt;25% 缩放）</span>
              <strong class="num">${fmtPct(p.q.rvol20, 1)} → 系数 ${fmtPct(st.mode === 'simple' ? 1 : p.q.vol_scale, 0)}</strong>
            </div>
            <div class="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
              <div class="h-full ${p.q.vol_scale < 0.8 ? 'bg-amber-500' : 'bg-emerald-500'}" style="width:${Math.round((st.mode === 'simple' ? 1 : p.q.vol_scale) * 100)}%"></div>
            </div>
            <p class="mt-2 text-[11px] text-slate-500 num" data-sensitive="true">
              ${st.mode === 'simple' ? `双因子：${(p.q.ema_on ? 1 : 0) + (p.q.m12_on ? 1 : 0)}/2 灯亮` : `三因子：${qLights}/3 灯亮 × ${fmtPct(p.q.vol_scale, 0)}`}
              → 目标 <strong>${fmtPct(qRow.totalWeight, 1)}</strong>（≈ ${fmtWan(qRow.targetValUsd * liveFx)}）
            </p>
          </div>
        </div>

        <!-- GDE Card -->
        <div class="card-surface p-5 space-y-3 border-t-4 ${gLights === 3 ? 'border-t-emerald-500' : (gLights > 0 ? 'border-t-amber-500' : 'border-t-rose-400')}">
          <div class="flex items-start justify-between gap-2">
            <div>
              <div class="text-xs font-bold text-slate-500">进攻腿 2 · 卫星上限 ${Math.round((1 - st.qldSplit) * 100)}%（总池 ${fmtPct(p.gdeCapTotal, 0)}）</div>
              <h3 class="text-lg font-extrabold text-slate-900 mt-0.5">GDE <span class="text-xs font-semibold text-slate-400">90%股+90%金 · $${p.rows[1].px.toFixed(2)}</span></h3>
            </div>
            <div class="text-right">
              <div class="text-2xl font-extrabold num ${gLights === 3 ? 'text-emerald-700' : (gLights > 0 ? 'text-amber-700' : 'text-rose-600')}">${fmtPct(p.gExpRaw, 0)}</div>
              <div class="text-[10px] font-semibold text-slate-500">${gLights}/3 灯亮</div>
            </div>
          </div>
          <div class="space-y-2 text-xs">
            <div class="flex items-center justify-between bg-slate-50 rounded-lg px-3 py-2">
              <span class="font-medium text-slate-700">美股灯：SPY &gt; SMA200</span>
              ${lightBadge(p.g.legs.spy.on, fmtSigned(p.g.legs.spy.vs_sma200, 2))}
            </div>
            <div class="flex items-center justify-between bg-slate-50 rounded-lg px-3 py-2">
              <span class="font-medium text-slate-700">黄金灯：GLD &gt; SMA200</span>
              ${lightBadge(p.g.legs.gld.on, fmtSigned(p.g.legs.gld.vs_sma200, 2))}
            </div>
            <div class="flex items-center justify-between bg-slate-50 rounded-lg px-3 py-2">
              <span class="font-medium text-slate-700">实际利率灯：TIP &gt; SMA200</span>
              ${lightBadge(p.g.legs.tip.on, fmtSigned(p.g.legs.tip.vs_sma200, 2))}
            </div>
          </div>
          <div class="pt-2 border-t border-slate-100 text-[11px] text-slate-500 space-y-1">
            <p>拆开底层判断，防止黄金单边暴涨掩盖美股走弱；<strong>TIP 上涨 = 实际利率下降</strong>，同时利好美股和黄金。</p>
            <p class="num" data-sensitive="true">目标档位 ${gLights}/3 → 总池 <strong>${fmtPct(gRow.totalWeight, 1)}</strong>（≈ ${fmtWan(gRow.targetValUsd * liveFx)}）</p>
          </div>
        </div>

        <!-- Dynamic Risk-Off Card -->
        <div class="card-surface p-5 space-y-3 border-t-4 border-t-indigo-500">
          <div class="flex items-start justify-between gap-2">
            <div>
              <div class="text-xs font-bold text-slate-500">动态避险停泊池 · 爱尔兰 Acc 0% 预扣税</div>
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
              ${lightBadge(p.ro.bond_on, fmtSigned(p.ro.cbu0_r6m, 2))}
            </div>
            <div class="rounded-lg px-3 py-2.5 ${p.roTicker === 'CBU0.L' ? 'bg-indigo-50 border border-indigo-200 text-indigo-900' : 'bg-sky-50 border border-sky-200 text-sky-900'}">
              <strong>规则结论：</strong>${p.roTicker === 'CBU0.L'
                ? '美债处于上升趋势，空仓资金停泊 <strong>LSE: CBU0</strong>（7–10Y 美债，赚降息资本利得，如 2008 +18%）。'
                : '美债 6M 走弱，空仓资金停泊 <strong>LSE: IB01</strong>（0–1Y 超短美债，规避 2022 式债跌，年化吃无风险利息且零预扣税）。'}
            </div>
          </div>
          <div class="pt-2 border-t border-slate-100 text-[11px] text-slate-500">
            <p class="num" data-sensitive="true">停泊金额：<strong>${fmtUsd(p.idleUsd)}</strong>（≈ ${fmtWan(p.idleUsd * liveFx)}），已彻底替代旧版美股 SGOV。</p>
          </div>
        </div>
      </div>

      <!-- Target Ratio & IBKR Order Calculator -->
      <div class="card-surface p-5 sm:p-6 space-y-4">
        <div class="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <h3 class="text-base font-extrabold text-slate-900">实盘持仓与月末调仓计算器</h3>
            <p class="text-xs text-slate-500">填入当前实盘股数即可自动给出明确买卖股数与死区提醒（自动保存并接入 AES-256 加密同步）</p>
          </div>
          <div class="flex flex-wrap gap-1.5">${presetBtns}</div>
        </div>

        <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 bg-slate-50 p-3.5 rounded-xl border border-slate-200 text-xs">
          <div>
            <label for="sv3TotalSgd" class="block font-semibold text-slate-700 mb-1">总流动池 (SGD)</label>
            <input type="number" id="sv3TotalSgd" step="1000" min="0" value="${Math.round(p.totalSgd)}" data-sensitive="true" class="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white font-bold num" />
            <div class="text-[10px] text-slate-400 mt-0.5">${st.totalOverride > 0 ? '手动覆盖 · <button type="button" id="sv3AutoTotalBtn" class="underline text-emerald-700">恢复联动本月</button>' : '已自动联动「本月」'}</div>
          </div>
          <div>
            <label for="sv3SatPct" class="block font-semibold text-slate-700 mb-1">卫星上限 (%)</label>
            <input type="number" id="sv3SatPct" step="1" min="0" max="50" value="${st.satPct}" class="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white font-bold num" />
            <div class="text-[10px] text-slate-400 mt-0.5">当前 ${fmtWan(p.satSgd)}</div>
          </div>
          <div>
            <label for="sv3ShQLD" class="block font-semibold text-slate-700 mb-1">持有 QLD (股)</label>
            <input type="number" id="sv3ShQLD" step="1" min="0" value="${st.sh.QLD}" data-sensitive="true" class="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white font-bold num" />
            <div class="text-[10px] text-slate-400 mt-0.5">市价 $${p.rows[0].px.toFixed(2)}</div>
          </div>
          <div>
            <label for="sv3ShGDE" class="block font-semibold text-slate-700 mb-1">持有 GDE (股)</label>
            <input type="number" id="sv3ShGDE" step="1" min="0" value="${st.sh.GDE}" data-sensitive="true" class="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white font-bold num" />
            <div class="text-[10px] text-slate-400 mt-0.5">市价 $${p.rows[1].px.toFixed(2)}</div>
          </div>
          <div>
            <label for="sv3ShCBU0" class="block font-semibold text-slate-700 mb-1">卫星停泊 CBU0 (股)</label>
            <input type="number" id="sv3ShCBU0" step="1" min="0" value="${st.sh['CBU0.L']}" data-sensitive="true" class="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white font-bold num" />
            <div class="text-[10px] text-slate-400 mt-0.5">市价 $${p.rows[2].px.toFixed(2)}</div>
          </div>
          <div>
            <label for="sv3ShIB01" class="block font-semibold text-slate-700 mb-1">卫星停泊 IB01 (股)</label>
            <input type="number" id="sv3ShIB01" step="1" min="0" value="${st.sh['IB01.L']}" data-sensitive="true" class="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white font-bold num" />
            <div class="text-[10px] text-slate-400 mt-0.5">市价 $${p.rows[3].px.toFixed(2)}</div>
          </div>
        </div>

        <div class="overflow-x-auto">
          <table class="w-full text-xs text-left border-collapse">
            <thead>
              <tr class="border-b border-slate-200 text-slate-500">
                <th class="py-2.5 px-3 font-semibold">标的</th>
                <th class="py-2.5 px-3 font-semibold text-right">目标占比 (卫星 / 总池)</th>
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
                    ${esc(r.sym === 'CBU0.L' ? 'LSE: CBU0' : (r.sym === 'IB01.L' ? 'LSE: IB01' : 'US: ' + r.sym))}
                    <span class="block text-[10px] font-normal text-slate-400">${r.sym === 'QLD' ? '2x 纳指100' : (r.sym === 'GDE' ? '1.8x 美股+黄金' : (r.sym === 'CBU0.L' ? '7–10Y 美债 Acc' : '0–1Y 超短美债 Acc'))}</span>
                  </td>
                  <td class="py-3 px-3 text-right num whitespace-nowrap">
                    <strong class="text-slate-900">${fmtPct(r.satWeight, 1)}</strong>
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
            <input type="checkbox" id="sv3DeadbandChk" ${st.useDeadband ? 'checked' : ''} class="rounded border-slate-300 text-emerald-600" />
            <span>启用 ±10% 单腿死区（避免小幅波动频繁下单；清仓至 0% 不受限制）</span>
          </label>
          <div class="flex flex-wrap items-center gap-2">
            <span class="text-[11px] text-slate-400 num">USD/SGD ${liveFx.toFixed(4)}</span>
            <button type="button" id="sv3CopyBtn" class="px-3 py-1.5 rounded-lg font-bold bg-slate-900 text-white hover:bg-slate-800 transition">一键复制调仓清单</button>
            <button type="button" id="sv3ApplyBtn" ${needsTrade ? '' : 'disabled'} class="px-3 py-1.5 rounded-lg font-bold bg-emerald-600 text-white hover:bg-emerald-700 disabled:bg-slate-200 disabled:text-slate-400 transition">应用目标至当前持仓</button>
          </div>
        </div>
        ${st.lastExec ? `<p class="text-[11px] text-slate-400 num">上次记录调仓：${esc(st.lastExec.date)}（QLD ${fmtPct(st.lastExec.qldExp, 0)} · GDE ${fmtPct(st.lastExec.gdeExp, 0)} · 停泊 ${esc(st.lastExec.roTicker)}）</p>` : ''}
      </div>

      <!-- Simple Monthly 3-Step SOP -->
      <div class="card-surface p-4 sm:p-5 bg-slate-50/70">
        <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-1 mb-2">
          <h4 class="text-xs font-extrabold text-slate-800 uppercase tracking-wide">月末 3 分钟执行纪律（双频分离）</h4>
          <span class="text-[11px] text-slate-500">核心底仓 70% 用 ±5% 偏离带季度看；进攻卫星 30% 只在月末看</span>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs text-slate-700">
          <div class="bg-white rounded-xl border border-slate-200 p-3"><strong>① 月末看灯</strong>：每个月最后一个交易日收盘后打开本页点「刷新实时信号」，核对 6 盏灯与目标股数。</div>
          <div class="bg-white rounded-xl border border-slate-200 p-3"><strong>② 先卖后买 · 限价单</strong>：IBKR 下单务必用 <strong>Limit / Adaptive</strong>（尤其 <code>GDE</code>），避开美股开盘前 5 分钟宽价差。</div>
          <div class="bg-white rounded-xl border border-slate-200 p-3"><strong>③ 35 岁切换防守</strong>：正式 FIRE 后只需把上方 preset 切到 <strong>「FIRE后 20% (8Q/12G)」</strong>，规则不变。</div>
        </div>
      </div>
    `;

    bindEvents();
    applyMask();
  }

  function bindEvents() {
    const rb = $('satV3RefreshBtn');
    if (rb) rb.onclick = refreshLive;

    const goCore = $('satV3GoCoreBtn');
    if (goCore) goCore.onclick = () => { if (typeof switchTab === 'function') switchTab('plan'); };

    document.querySelectorAll('[data-sat-mode]').forEach(btn => {
      btn.onclick = () => {
        st.mode = btn.dataset.satMode;
        saveV3();
        render();
        if (typeof window.refreshCoreFactorUI === 'function') window.refreshCoreFactorUI();
      };
    });

    document.querySelectorAll('[data-sat-preset]').forEach(btn => {
      btn.onclick = () => {
        const [sp, qs] = btn.dataset.satPreset.split(':').map(Number);
        st.satPct = sp;
        st.qldSplit = qs;
        saveV3();
        render();
        if (typeof window.refreshCoreFactorUI === 'function') window.refreshCoreFactorUI();
        toast(`已切换至卫星占比 ${sp}%（${Math.round(sp * qs)}Q / ${Math.round(sp * (1 - qs))}G）`);
      };
    });

    const autoBtn = $('sv3AutoTotalBtn');
    if (autoBtn) autoBtn.onclick = () => { st.totalOverride = 0; saveV3(); render(); if (typeof window.refreshCoreFactorUI === 'function') window.refreshCoreFactorUI(); };

    const bindNum = (id, fn, syncCore = false) => {
      const el = $(id);
      if (!el) return;
      el.addEventListener('change', () => {
        fn(Number(el.value));
        saveV3();
        render();
        if (syncCore && typeof window.refreshCoreFactorUI === 'function') window.refreshCoreFactorUI();
      });
    };
    bindNum('sv3TotalSgd', v => { st.totalOverride = Math.max(0, v || 0); }, true);
    bindNum('sv3SatPct', v => { st.satPct = Math.max(0, Math.min(50, Math.round(v || 0))); }, true);
    bindNum('sv3ShQLD', v => { st.sh.QLD = Math.max(0, Math.floor(v || 0)); });
    bindNum('sv3ShGDE', v => { st.sh.GDE = Math.max(0, Math.floor(v || 0)); });
    bindNum('sv3ShCBU0', v => { st.sh['CBU0.L'] = Math.max(0, Math.floor(v || 0)); });
    bindNum('sv3ShIB01', v => { st.sh['IB01.L'] = Math.max(0, Math.floor(v || 0)); });

    const dbChk = $('sv3DeadbandChk');
    if (dbChk) dbChk.onchange = () => { st.useDeadband = dbChk.checked; saveV3(); render(); };

    const copyBtn = $('sv3CopyBtn');
    if (copyBtn) {
      copyBtn.onclick = () => {
        const p = computePlan();
        const lines = [
          `【SG FIRE 进攻卫星 v3.0 调仓清单 · ${liveAsOf}】`,
          `策略：${st.mode === 'simple' ? 'Q_Simple' : 'Q_3F'} + G_3Leg + DynBond(${p.roTicker}) | 卫星占比 ${st.satPct}% | USD/SGD ${liveFx.toFixed(4)}`,
          `信号：QLD 目标 ${fmtPct(p.qExpRaw, 0)} · GDE 目标 ${fmtPct(p.gExpRaw, 0)} · 停泊 ${p.roTicker}`,
          '---'
        ];
        lastOrderSummary.forEach(r => {
          lines.push(`${r.sym.padEnd(7)} | 目标 ${r.targetSh} 股 (${fmtUsd(r.targetValUsd)}, 总池${fmtPct(r.totalWeight, 1)}) | 当前 ${r.curSh} 股 | ${r.actionText}`);
        });
        lines.push('提醒：先卖后买，IBKR 务必挂 Limit / Adaptive 限价单。');
        const txt = lines.join('\n');
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(txt).then(() => toast('已复制调仓清单')).catch(() => toast('复制失败，请手动选中复制'));
        } else {
          toast('当前浏览器不支持自动复制');
        }
      };
    }

    const applyBtn = $('sv3ApplyBtn');
    if (applyBtn) {
      applyBtn.onclick = () => {
        const p = computePlan();
        p.rows.forEach(r => { st.sh[r.sym] = r.targetSh; });
        st.lastExec = {
          date: new Date().toISOString().slice(0, 10),
          qldExp: p.qExpEff,
          gdeExp: p.gExpEff,
          roTicker: p.roTicker
        };
        saveV3();
        render();
        toast('已按目标股数更新当前持仓记录');
      };
    }
  }

  function init() {
    if ($('satFactorRoot')) {
      render();
      // Gently pull fresh snapshot.json in case it finished loading before this script ran
      fetch('snapshot.json?t=' + Date.now(), { cache: 'no-store' })
        .then(r => r.ok ? r.json() : null)
        .then(snap => { if (snap) window.onSatelliteSnapshot(snap); })
        .catch(() => {});
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
