// ==================== 进攻卫星 v2.0 (QLD + GDE + 美元生息储备) ====================
// 四闸门收敛架构 · 新加坡作息友好型执行 (08:00-12:00 SGT -> GAT 10:00 ET Adaptive Limit)
// 精简双子页设计：「今日决策 & 下单」+「回测与审计」；支持 /api/satellite-live、snapshot.json 降级与 E2EE 同步。
(function () {
  'use strict';

  const SAT_KEY_V2 = 'sg_fire_satellite_v2';
  const SAT_KEY_V1 = 'sg_fire_satellite_v1';
  const DATA_URL = 'data/satellite_v2.json';
  const LIVE_API_URL = '/api/satellite-live';

  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const pct = (x, d = 1) => (Number(x) * 100).toFixed(d) + '%';
  const signedPct = (x, d = 1) => `${x >= 0 ? '+' : '−'}${Math.abs(Number(x) * 100).toFixed(d)}%`;
  const fx = (x, d = 2) => Number(x).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  const usd = x => '$' + Math.round(Number(x) || 0).toLocaleString('en-US');
  const sgd = x => 'S$' + Math.round(Number(x) || 0).toLocaleString('en-US');
  const toast = msg => { if (typeof showToast === 'function') showToast(msg); };
  const applyMask = () => {
    if (typeof applyPrivacyMask === 'function' && typeof privacyMasked !== 'undefined') {
      applyPrivacyMask(privacyMasked);
    }
  };

  function defaultState() {
    return {
      activeId: null, // null -> follows audit.gate3.active_id (F1_35_v14_G0)
      sh: { QLD: 0, GDE: 0, SGOV: 0 },
      cashUsd: 0,
      ibkrNavUsd: 0,
      totalLiquidSgd: 0,
      peakUsd: 0,
      peakSgd: 0,
      cashStreakDays: 0,
      carryoverLock: false,
      cooldownDaysLeft: 0,
      otherUsAssetsUsd: 0,
      pxOverride: { QLD: null, GDE: null, SGOV: null, USDSGD: null, USDSGD_5D: null },
      gate4: {
        startDate: '2026-12-16',
        fullScaleOverride: false,
        slipHistory: []
      }
    };
  }

  function sanitizeState(raw) {
    const d = defaultState();
    if (!raw || typeof raw !== 'object') return d;
    if (typeof raw.activeId === 'string' && raw.activeId) d.activeId = raw.activeId;
    if (raw.sh && typeof raw.sh === 'object') {
      d.sh.QLD = Math.max(0, Math.floor(Number(raw.sh.QLD) || 0));
      d.sh.GDE = Math.max(0, Math.floor(Number(raw.sh.GDE) || 0));
      d.sh.SGOV = Math.max(0, Math.floor(Number(raw.sh.SGOV) || 0));
    }
    ['cashUsd', 'ibkrNavUsd', 'totalLiquidSgd', 'peakUsd', 'peakSgd', 'otherUsAssetsUsd'].forEach(k => {
      if (raw[k] != null) d[k] = Math.max(0, Number(raw[k]) || 0);
    });
    d.cashStreakDays = Math.max(0, Math.floor(Number(raw.cashStreakDays) || 0));
    d.cooldownDaysLeft = Math.max(0, Math.floor(Number(raw.cooldownDaysLeft) || 0));
    d.carryoverLock = Boolean(raw.carryoverLock);
    if (raw.pxOverride && typeof raw.pxOverride === 'object') {
      ['QLD', 'GDE', 'SGOV', 'USDSGD', 'USDSGD_5D'].forEach(k => {
        const v = Number(raw.pxOverride[k]);
        d.pxOverride[k] = (v > 0 && isFinite(v)) ? v : null;
      });
    }
    if (raw.gate4 && typeof raw.gate4 === 'object') {
      if (typeof raw.gate4.startDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.gate4.startDate)) {
        d.gate4.startDate = raw.gate4.startDate;
      }
      d.gate4.fullScaleOverride = Boolean(raw.gate4.fullScaleOverride);
      if (Array.isArray(raw.gate4.slipHistory)) {
        d.gate4.slipHistory = raw.gate4.slipHistory.slice(-40).map(x => ({
          date: String(x.date || '').slice(0, 10),
          sym: String(x.sym || 'GDE'),
          bp: Number(x.bp) || 0,
          note: String(x.note || '').slice(0, 80)
        }));
      }
    }
    return d;
  }

  function loadSaved() {
    try {
      const r2 = JSON.parse(localStorage.getItem(SAT_KEY_V2) || 'null');
      if (r2) return sanitizeState(r2);
      const r1 = JSON.parse(localStorage.getItem(SAT_KEY_V1) || 'null');
      if (r1) {
        const mig = defaultState();
        mig.cashUsd = Math.max(0, Number(r1.free) || 0);
        mig.otherUsAssetsUsd = Math.max(0, Number(r1.other) || 0);
        if (r1.sh && r1.sh.x2) mig.sh.QLD = Math.max(0, Math.floor(Number(r1.sh.x2) || 0));
        return mig;
      }
    } catch (e) {}
    return defaultState();
  }

  let saved = loadSaved();
  function persistSaved(markDirty = true) {
    try { localStorage.setItem(SAT_KEY_V2, JSON.stringify(saved)); } catch (e) {}
    if (markDirty && typeof markLocalVaultDirty === 'function') markLocalVaultDirty();
  }

  let DATA = null;
  let RETS = null;
  let IND = null;
  let FLAGS = null;
  let loading = false;
  let liveMeta = { status: 'static', source: 'satellite_v2.json', fetchedUtc: '', marketState: 'CLOSED' };
  let lastSnapshot = null;

  let ui = {
    subTab: 'cockpit', // 'cockpit' | 'backtest'
    btCandId: null,
    btTrack: 'track1', // 'track1' | 'track2a' | 'track2b' | 'full'
    btCost: 'base',    // 'base' | 'cost3x' | 'close' | 'extreme80'
    btCash: 'effr',    // 'effr' | 'sgov' | 'zero'
    btAsym: false,
    btLog: true,
    btAdvOpen: false,
    auditOpen: false,
    auditFam: 'ALL',
    auditPassOnly: false,
    auditSort: 's_final'
  };
  let charts = { eq: null, dd: null };
  let lastDecision = null;

  window.getSatelliteState = () => JSON.parse(JSON.stringify(saved));
  window.setSatelliteState = (s, opts = {}) => {
    if (!s || typeof s !== 'object') return;
    saved = sanitizeState(s);
    persistSaved(opts.markDirty !== false);
    if (DATA) renderAll();
  };

  window.onSatelliteSnapshot = function (snap) {
    if (!snap || typeof snap !== 'object') return;
    lastSnapshot = snap;
    if (!DATA || liveMeta.status === 'live') return;
    applySnapshotFallback(snap);
    if ($('satSubView') && ui.subTab === 'cockpit') renderCockpit();
  };

  function applySnapshotFallback(snap) {
    if (!DATA || !snap || !snap.satellite) return;
    const sat = snap.satellite;
    const m = DATA.meta;
    if (sat.effr != null && (!m.effr_latest_date || (sat.effr_date && sat.effr_date >= m.effr_latest_date))) {
      m.effr_latest = sat.effr;
      m.effr_latest_date = sat.effr_date || m.effr_latest_date;
    }
    if (sat.usdsgd_spot != null) m.fx_latest = sat.usdsgd_spot;
    if (sat.usdsgd_5d != null) m.fx_5d_avg = sat.usdsgd_5d;
    if (sat.quotes && m.latest_raw) {
      ['QQQ', 'QLD', 'GDE', 'SGOV'].forEach(sym => {
        const q = sat.quotes[sym];
        if (q && (!m.latest_raw[sym] || q.as_of >= m.latest_raw[sym].date)) {
          m.latest_raw[sym] = {
            date: q.as_of, close: q.price, open: q.open, adj: q.adj,
            chg1d: (q.chg1d || 0) / 100, vol: q.vol
          };
        }
      });
    }
    liveMeta = { status: 'snapshot', source: `snapshot.json (${sat.as_of || snap.as_of})`, fetchedUtc: snap.generated_utc || '', marketState: 'CLOSED' };
  }

  function rebuildDerived() {
    const E = window.SatV2Engine;
    RETS = E.computeReturns(DATA.series, DATA.meta);
    IND = E.buildIndicators(DATA.series.qqq, RETS.rQ, DATA.series.gde, RETS.rG);
    FLAGS = E.buildCalendarFlags(DATA.series.d);
  }

  async function refreshLiveMarket(userTriggered = false) {
    const btn = $('satRefreshBtn');
    if (btn) { btn.disabled = true; btn.textContent = '刷新中…'; }
    try {
      const resp = await fetch(`${LIVE_API_URL}?t=${Date.now()}`, { cache: 'no-store' });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const live = await resp.json();
      if (!live || !live.ok) throw new Error((live && live.error) || 'API invalid');
      DATA = window.SatV2Engine.patchLiveData(DATA, live);
      rebuildDerived();
      liveMeta = {
        status: 'live',
        source: `/api/satellite-live (${live.latest_eod_date})`,
        fetchedUtc: live.fetched_utc,
        marketState: live.market_state || 'CLOSED'
      };
      if (userTriggered) toast(`已同步实时行情 · EOD ${live.latest_eod_date} · EFFR ${(live.effr * 100).toFixed(2)}%`);
      renderHeaderAndStatus();
      renderSubTab();
    } catch (err) {
      // Graceful fallback to snapshot.json (e.g., on GitHub Pages or static local server)
      try {
        const snapResp = await fetch(`./snapshot.json?t=${Date.now()}`, { cache: 'no-store' });
        if (snapResp.ok) {
          const snap = await snapResp.json();
          lastSnapshot = snap;
          applySnapshotFallback(snap);
          if (userTriggered) toast(`已同步每日静态快照 (${snap.as_of})；实时 API 仅 Vercel 部署可用`);
        } else if (userTriggered) {
          toast('使用本地内置数据集（离线模式）');
        }
      } catch (e2) {
        if (userTriggered) toast('使用本地内置数据集（离线模式）');
      }
      renderHeaderAndStatus();
      renderSubTab();
    } finally {
      const b = $('satRefreshBtn');
      if (b) { b.disabled = false; b.textContent = '刷新实时行情'; }
    }
  }

  function getCandidateRow(id) {
    if (!DATA || !DATA.audit) return null;
    if (id === 'F0S_FALLBACK') {
      const fb = DATA.audit.gate3.fallback_35_40_25;
      return { id: 'F0S_FALLBACK', family: 'F0-Static', spec: ['F0S_FALLBACK', 0.35, 0, 'G0'], tau: 0, desc: '结构性低杠杆保底 (35% QLD + 40% GDE + 25% 储备)', cagr: fb.t1_cagr, mdd_usd_e1: fb.t1_mdd, sharpe_e1: fb.t1_sharpe, track2a_mdd: fb.t2a_mdd, track2b_mdd: fb.t2b_mdd };
    }
    return DATA.audit.candidates.find(r => r.id === id) || null;
  }

  function getActiveSpecAndId() {
    const g3 = DATA.audit.gate3;
    const defId = g3.active_id;
    const chosenId = saved.activeId || defId;
    if (chosenId === DATA.audit.gate2.sibling.id) {
      return { id: chosenId, spec: DATA.audit.gate2.sibling.spec };
    }
    const row = getCandidateRow(chosenId);
    if (row) return { id: row.id, spec: row.spec };
    return { id: defId, spec: g3.active_spec };
  }

  function buildUserStateForEngine() {
    const lr = DATA.meta.latest_raw || {};
    const s = DATA.series;
    const n = s.d.length - 1;
    const defQ = lr.QLD ? lr.QLD.close : s.qld[n];
    const defG = lr.GDE ? lr.GDE.close : s.gde[n];
    const defS = lr.SGOV ? lr.SGOV.close : 100.5;
    const defFx = DATA.meta.fx_latest || s.fx[n];
    const defFx5 = DATA.meta.fx_5d_avg || defFx;

    let totLiq = saved.totalLiquidSgd;
    if (!(totLiq > 0) && typeof latestLiquid === 'function') {
      try {
        const lq = latestLiquid();
        if (lq && lq.liquid > 0) totLiq = lq.liquid;
      } catch (e) {}
    }

    return {
      sh: saved.sh,
      cashUsd: saved.cashUsd,
      ibkrNavUsd: saved.ibkrNavUsd,
      totalLiquidSgd: totLiq,
      peakUsd: saved.peakUsd,
      peakSgd: saved.peakSgd,
      cashStreakDays: saved.cashStreakDays,
      carryoverLock: saved.carryoverLock,
      cooldownDaysLeft: saved.cooldownDaysLeft,
      otherUsAssetsUsd: saved.otherUsAssetsUsd,
      px: {
        QLD: saved.pxOverride.QLD || defQ,
        GDE: saved.pxOverride.GDE || defG,
        SGOV: saved.pxOverride.SGOV || defS,
        USDSGD: saved.pxOverride.USDSGD || defFx,
        USDSGD_5D: saved.pxOverride.USDSGD_5D || defFx5
      },
      gate4: saved.gate4
    };
  }

  // ---------- Skeleton & Navigation (2 Clean Sub-Tabs) ----------
  function setSubNavActive() {
    if (!$('satSubNav')) return;
    $('satSubNav').querySelectorAll('.satSubBtn').forEach(b => {
      const on = b.dataset.satTab === ui.subTab;
      b.className = `satSubBtn shrink-0 px-3 py-1.5 rounded-lg text-xs font-semibold border transition ${on ? 'bg-emerald-600 text-white border-emerald-600' : 'border-slate-200 text-slate-700 hover:bg-slate-50'}`;
    });
  }

  function ensureSkeleton() {
    const root = $('satelliteRoot');
    if (!root || root.dataset.v2Ready) return;
    root.dataset.v2Ready = '1';
    root.innerHTML = `
      <div class="card-surface p-4 sm:p-5">
        <div class="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div class="min-w-0">
            <div class="flex items-center gap-2 flex-wrap">
              <h2 class="text-lg sm:text-xl font-extrabold text-slate-900">进攻卫星 · QLD + GDE 双杠杆</h2>
              <span id="satGateBadge" class="px-2 py-0.5 text-[11px] font-bold rounded-full bg-emerald-100 text-emerald-800">加载中…</span>
              <span id="satGrayBadge" class="px-2 py-0.5 text-[11px] font-bold rounded-full bg-slate-100 text-slate-700">灰度</span>
            </div>
            <p class="text-xs text-slate-500 mt-1">1.8x–1.9x 风险体 × 美元储备调节阀 · 新加坡早晨 08:00–12:00 决策，挂 GAT 10:00 ET Adaptive 限价单。</p>
          </div>
          <div class="flex items-center gap-2 flex-wrap shrink-0">
            <span id="satFreshBadge" class="text-[11px] px-2.5 py-1 rounded-full bg-slate-100 text-slate-700 font-semibold">—</span>
            <button type="button" id="satRefreshBtn" class="px-3 py-1.5 rounded-lg bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 transition">刷新实时行情</button>
          </div>
        </div>
        <div id="satSubNav" class="flex gap-1.5 pt-3 mt-3 border-t border-slate-100">
          ${[
            ['cockpit', '今日决策 & 下单'],
            ['backtest', '回测与审计']
          ].map(([k, lbl]) => `<button type="button" data-sat-tab="${k}" class="satSubBtn shrink-0 px-3 py-1.5 rounded-lg text-xs font-semibold border transition ${ui.subTab === k ? 'bg-emerald-600 text-white border-emerald-600' : 'border-slate-200 text-slate-700 hover:bg-slate-50'}">${lbl}</button>`).join('')}
        </div>
      </div>
      <div id="satSubView" class="space-y-5"></div>`;

    $('satRefreshBtn').addEventListener('click', () => refreshLiveMarket(true));
    $('satSubNav').querySelectorAll('.satSubBtn').forEach(btn => {
      btn.addEventListener('click', () => {
        ui.subTab = btn.dataset.satTab;
        setSubNavActive();
        renderSubTab();
      });
    });
  }

  function renderHeaderAndStatus() {
    if (!DATA) return;
    const { id } = getActiveSpecAndId();
    const g3 = DATA.audit.gate3;
    const gb = $('satGateBadge');
    if (gb) {
      const isActive = id === g3.active_id;
      gb.textContent = isActive ? `${id} · Gate 1-3 ${g3.verdict}` : `${id} · 手动切换`;
      gb.className = `px-2 py-0.5 text-[11px] font-bold rounded-full ${isActive ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'}`;
    }

    const sched = window.SatV2Engine.getScheduleContext(DATA.meta.end);
    const g4 = saved.gate4;
    const wks = g4.startDate ? Math.max(1, Math.floor((Date.now() - Date.parse(g4.startDate)) / (7 * 86400000)) + 1) : 1;
    const grayOn = !g4.fullScaleOverride && wks <= 4;
    const grayEl = $('satGrayBadge');
    if (grayEl) {
      grayEl.textContent = grayOn ? `Gate 4 第 ${wks}/4 周 · 50% 灰度` : 'Gate 4 · 100% 目标规模';
      grayEl.className = `px-2 py-0.5 text-[11px] font-bold rounded-full ${grayOn ? 'bg-sky-100 text-sky-800' : 'bg-slate-100 text-slate-700'}`;
    }

    const fb = $('satFreshBadge');
    if (fb) {
      const effrPct = ((DATA.meta.effr_latest || 0) * 100).toFixed(2);
      const fx5 = (DATA.meta.fx_5d_avg || DATA.meta.fx_latest || 1.3).toFixed(4);
      const stale = sched.staleBizDays > 0;
      const srcTag = liveMeta.status === 'live' ? '实时' : (liveMeta.status === 'snapshot' ? '快照' : '基线');
      fb.textContent = `${srcTag} EOD ${DATA.meta.end} · EFFR ${effrPct}% · FX5d ${fx5}${stale ? ` · 滞后 ${sched.staleBizDays} 日` : ''}`;
      fb.className = `text-[11px] px-2.5 py-1 rounded-full font-semibold ${stale ? 'bg-amber-100 text-amber-800 border border-amber-300' : 'bg-emerald-50 text-emerald-800 border border-emerald-200'}`;
    }
  }

  function renderSubTab() {
    if (!DATA) return;
    if (ui.subTab === 'cockpit') renderCockpit();
    else renderBacktestView();
    applyMask();
    if (window.lucide) try { lucide.createIcons(); } catch (e) {}
  }

  function renderAll() {
    ensureSkeleton();
    renderHeaderAndStatus();
    renderSubTab();
  }

  // ==================== SUB-TAB 1: 今日决策 & 下单 ====================
  function renderCockpit() {
    const view = $('satSubView');
    if (!view || !DATA) return;
    const us = buildUserStateForEngine();

    view.innerHTML = `
      <div id="satCockpitHero" class="card-surface p-4 sm:p-6"></div>

      <div class="card-surface p-4 sm:p-6">
        <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-3">
          <div>
            <h3 class="font-bold text-slate-900 text-base">实盘持仓与 IBKR 下单计算器</h3>
            <p class="text-xs text-slate-500 mt-0.5">先卖后买 + 0.50% 安全垫 + 含费上限缩放（严禁负现金）；输入即时自动保存并接入加密云同步。</p>
          </div>
          <span id="satLockPill" class="hidden px-2.5 py-1 rounded-full text-[11px] font-bold bg-rose-100 text-rose-700 shrink-0">CARRYOVER_LOCK 开启</span>
        </div>

        <div id="satHoldingsForm"></div>
        <div id="satOrderTicket" class="mt-4"></div>
      </div>

      <details id="satGate4Details" class="card-surface p-4 sm:p-5">
        <summary class="cursor-pointer font-bold text-slate-900 text-sm select-none">Gate 4 · 90 天实盘灰度与 GDE 滑点记录（&gt;35bp 自动放宽死区至 7.5%）</summary>
        <div id="satGate4Panel" class="mt-3"></div>
      </details>

      <details id="satPlaybookDetails" class="card-surface p-4 sm:p-5">
        <summary class="cursor-pointer font-bold text-slate-900 text-sm select-none">新加坡 IBKR 执行清单（早晨挂单 · S/A 物理划出 · 现金与遗产税）</summary>
        <div class="mt-3 grid grid-cols-1 md:grid-cols-2 gap-3 text-xs text-slate-700 leading-relaxed">
          <div class="rounded-xl bg-slate-50 border border-slate-200 p-3 space-y-1">
            <div class="font-bold text-slate-900">① 早晨决策 & 挂单时机（08:00–12:00 SGT）</div>
            <p>• <b>周三常规调仓</b>（绝对权重偏离 ≥ 5%，超 35bp 滑点自动放宽至 7.5%）；任意交易日触发趋势翻空 / QLD−6% / 3日−6% / 回撤−12% 时，次日仅挂减仓单（<b>只减不加</b>）。</p>
            <p>• TWS / 手机端选 <b>Adaptive (Patient) Limit + GAT 10:00:00 US/Eastern</b>，避开开盘前 30 分钟点差，<b>严禁 GDE 裸挂 MOC</b>。</p>
          </div>
          <div class="rounded-xl bg-slate-50 border border-slate-200 p-3 space-y-1">
            <div class="font-bold text-slate-900">② 先卖后买、防透支 & CARRYOVER_LOCK</div>
            <p>• 卖单先于买单执行，买单按含动态滑点上限缩放并留 <b>0.50%</b> 美元安全垫。若 GDE 零成交未成交，开启 <code>CARRYOVER_LOCK</code> 次日优先出清并冻结买单。</p>
            <p>• GDE 除息在途期间以总回报复权价计算信号，现金未到账前切勿重复计入购买力。</p>
          </div>
          <div class="rounded-xl bg-slate-50 border border-slate-200 p-3 space-y-1">
            <div class="font-bold text-slate-900">③ S/A &gt; 20% 物理划出至 18%</div>
            <p>• 按 5 日平滑 USD/SGD 监控，一旦 S/A &gt; 20%，<b>2 个交易日内</b>将超额资金物理划出至非进攻仓 A−S（严禁留在 S 池充数），并触发 20 日只出不进冷却期。</p>
            <p>• 同步监测 USD 与 SGD 双币种回撤；SGD 突破 −22% 标红复核。</p>
          </div>
          <div class="rounded-xl bg-slate-50 border border-slate-200 p-3 space-y-1">
            <div class="font-bold text-slate-900">④ 现金计息、SGOV & $60k 遗产税</div>
            <p>• IBKR 闲置美元前 $10k 不计息（NAV &lt; $100k 线性打折）；仅当 EFFR ≥ 1% 且持现 ≥ 5 日才换 SGOV（3bp 摩擦）。</p>
            <p>• QLD / GDE / SGOV 均计入美国遗产税 NRA <b>$60k</b> 免税红线；Gate 4 前 4 周先以 <b>50%</b> 规模灰度运行。</p>
          </div>
        </div>
      </details>`;

    renderHoldingsForm(us);
    updateCockpitDynamic(getActiveSpecAndId().spec);
  }

  function renderHoldingsForm(us) {
    const box = $('satHoldingsForm');
    if (!box) return;
    const { id } = getActiveSpecAndId();
    const sibId = DATA.audit.gate2.sibling.id;
    const choices = [
      [DATA.audit.gate3.active_id, `${DATA.audit.gate3.active_id}（Gate 1-3 冠军推荐）`],
      [sibId, `${sibId}（预注册低一档 v_p 备选）`],
      ['F2_35_v14_G0', 'F2_35_v14_G0（全腿协方差控波）'],
      ['F3_v18_G2', 'F3_v18_G2（零参逆波动率预算）'],
      ['F1_35_v14_G1', 'F1_35_v14_G1（加双均线趋势门控）'],
      ['F0S_FALLBACK', 'F0S_FALLBACK（结构保底 35/40/25）'],
      ['F0S_50', 'F0S_50（静态 50/50 季度对照）']
    ];

    const inp = (elId, val, step, label, sens, placeholder = '') => `
      <label class="block">
        <span class="text-[11px] text-slate-500 block truncate">${label}</span>
        <input id="${elId}" type="number" inputmode="decimal" step="${step}" value="${val}" placeholder="${placeholder}" ${sens ? 'data-sensitive="true"' : ''}
          class="mt-0.5 w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-sm num focus:outline-none focus:ring-2 focus:ring-emerald-500">
      </label>`;

    box.innerHTML = `
      <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5">
        ${inp('satShQLD', saved.sh.QLD, 1, 'QLD 现有股数', true)}
        ${inp('satShGDE', saved.sh.GDE, 1, 'GDE 现有股数', true)}
        ${inp('satShSGOV', saved.sh.SGOV, 1, 'SGOV 现有股数', true)}
        ${inp('satCashUsd', saved.cashUsd, 100, '可用美元现金 (USD)', true)}
        ${inp('satTotLiqSgd', us.totalLiquidSgd || 0, 1000, '总流动资产 A (SGD, 测 S/A)', true)}
      </div>

      <div class="flex flex-wrap items-center gap-2 mt-2.5 text-[11px]">
        <button type="button" id="satSyncLiquidBtn" class="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold">↻ 同步本月总流动资产 A</button>
        <span class="text-slate-400">当前策略 <b class="text-slate-700">${esc(id)}</b> · ${saved.gate4.fullScaleOverride ? '100% 全额' : '50% 灰度'}</span>
      </div>

      <details id="satAdvancedDetails" class="mt-3 rounded-xl border border-slate-200 bg-slate-50/60 px-3 py-2.5">
        <summary class="text-xs font-bold text-slate-700 cursor-pointer select-none">高级参数、策略切换与价格覆盖（IBKR NAV / Peak / 冷却期 / CARRYOVER_LOCK）</summary>
        <div class="mt-3 space-y-3">
          <div class="flex flex-wrap items-center gap-2">
            <select id="satActiveSelect" class="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-800 bg-white">
              ${choices.map(([cid, label]) => `<option value="${esc(cid)}" ${id === cid ? 'selected' : ''}>${esc(label)}</option>`).join('')}
            </select>
            <button type="button" id="satGrayToggle" class="px-2.5 py-1.5 rounded-lg border text-xs font-semibold ${saved.gate4.fullScaleOverride ? 'bg-slate-900 text-white border-slate-900' : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-100'}">${saved.gate4.fullScaleOverride ? '100% 全额运行' : '50% 灰度模式'}</button>
            <button type="button" id="satCarryoverBtn" class="px-2.5 py-1.5 rounded-lg border text-xs font-semibold ${saved.carryoverLock ? 'bg-rose-600 text-white border-rose-600' : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-100'}">${saved.carryoverLock ? 'CARRYOVER_LOCK: 开启（冻结买单）' : 'CARRYOVER_LOCK: 正常'}</button>
            <button type="button" id="satResetPeakBtn" class="px-2.5 py-1.5 rounded-lg bg-white border border-slate-200 hover:bg-slate-100 text-slate-700 text-xs font-semibold">更新高点 Peak</button>
            <button type="button" id="satResetPxBtn" class="px-2.5 py-1.5 rounded-lg bg-white border border-slate-200 hover:bg-slate-100 text-slate-700 text-xs font-semibold">恢复实时参考价</button>
          </div>
          <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5">
            ${inp('satIbkrNav', saved.ibkrNavUsd, 1000, 'IBKR 总 NAV (USD, 计息阶梯)', true)}
            ${inp('satPeakUsd', saved.peakUsd, 500, '卫星高点 Peak (USD)', true)}
            ${inp('satOtherUs', saved.otherUsAssetsUsd, 1000, '其他美股资产 (USD, 遗产税)', true)}
            ${inp('satCashStreak', saved.cashStreakDays, 1, '连续持现天数 (SGOV ≥5d)', false)}
            ${inp('satCooldown', saved.cooldownDaysLeft, 1, 'S/A 冷却剩余天数', false)}
          </div>
          <div class="grid grid-cols-2 sm:grid-cols-5 gap-2 pt-1 border-t border-slate-200">
            ${inp('satPxQLD', saved.pxOverride.QLD || '', 0.01, `覆盖 QLD 现价 ($${fx(us.px.QLD)})`, false, fx(us.px.QLD))}
            ${inp('satPxGDE', saved.pxOverride.GDE || '', 0.01, `覆盖 GDE 现价 ($${fx(us.px.GDE)})`, false, fx(us.px.GDE))}
            ${inp('satPxSGOV', saved.pxOverride.SGOV || '', 0.01, `覆盖 SGOV 现价 ($${fx(us.px.SGOV)})`, false, fx(us.px.SGOV))}
            ${inp('satPxFX', saved.pxOverride.USDSGD || '', 0.0001, `覆盖 USD/SGD (${fx(us.px.USDSGD, 4)})`, false, fx(us.px.USDSGD, 4))}
            ${inp('satPxFX5', saved.pxOverride.USDSGD_5D || '', 0.0001, `覆盖 5日 FX (${fx(us.px.USDSGD_5D, 4)})`, false, fx(us.px.USDSGD_5D, 4))}
          </div>
        </div>
      </details>`;

    const gNum = elId => { const e = $(elId); return e ? Math.max(0, parseFloat(e.value) || 0) : 0; };
    const gOpt = elId => { const e = $(elId); const v = e ? parseFloat(e.value) : NaN; return (v > 0 && isFinite(v)) ? v : null; };

    box.querySelectorAll('input').forEach(el => {
      el.addEventListener('input', () => {
        saved.sh.QLD = Math.floor(gNum('satShQLD'));
        saved.sh.GDE = Math.floor(gNum('satShGDE'));
        saved.sh.SGOV = Math.floor(gNum('satShSGOV'));
        saved.cashUsd = gNum('satCashUsd');
        saved.ibkrNavUsd = gNum('satIbkrNav');
        saved.totalLiquidSgd = gNum('satTotLiqSgd');
        saved.peakUsd = gNum('satPeakUsd');
        saved.otherUsAssetsUsd = gNum('satOtherUs');
        saved.cashStreakDays = Math.floor(gNum('satCashStreak'));
        saved.cooldownDaysLeft = Math.floor(gNum('satCooldown'));
        saved.pxOverride.QLD = gOpt('satPxQLD');
        saved.pxOverride.GDE = gOpt('satPxGDE');
        saved.pxOverride.SGOV = gOpt('satPxSGOV');
        saved.pxOverride.USDSGD = gOpt('satPxFX');
        saved.pxOverride.USDSGD_5D = gOpt('satPxFX5');
        persistSaved(true);
        updateCockpitDynamic(getActiveSpecAndId().spec);
      });
    });

    $('satActiveSelect').addEventListener('change', e => {
      saved.activeId = e.target.value;
      persistSaved(true);
      renderHeaderAndStatus();
      updateCockpitDynamic(getActiveSpecAndId().spec);
    });

    $('satGrayToggle').addEventListener('click', () => {
      saved.gate4.fullScaleOverride = !saved.gate4.fullScaleOverride;
      persistSaved(true);
      renderHeaderAndStatus();
      $('satGrayToggle').textContent = saved.gate4.fullScaleOverride ? '100% 全额运行' : '50% 灰度模式';
      $('satGrayToggle').className = `px-2.5 py-1.5 rounded-lg border text-xs font-semibold ${saved.gate4.fullScaleOverride ? 'bg-slate-900 text-white border-slate-900' : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-100'}`;
      updateCockpitDynamic(getActiveSpecAndId().spec);
    });

    $('satSyncLiquidBtn').addEventListener('click', () => {
      if (typeof latestLiquid === 'function') {
        const lq = latestLiquid();
        if (lq && lq.liquid > 0) {
          saved.totalLiquidSgd = Math.round(lq.liquid);
          $('satTotLiqSgd').value = saved.totalLiquidSgd;
          persistSaved(true);
          updateCockpitDynamic(getActiveSpecAndId().spec);
          toast(`已同步 ${lq.month} 总流动资产 ${sgd(lq.liquid)}`);
          return;
        }
      }
      toast('未检测到本月记录中的流动资产');
    });

    $('satResetPeakBtn').addEventListener('click', () => {
      if (!lastDecision) return;
      saved.peakUsd = Math.round(lastDecision.current.totalUsd * 100) / 100;
      saved.peakSgd = Math.round(lastDecision.current.totalSgdSpot * 100) / 100;
      if ($('satPeakUsd')) $('satPeakUsd').value = saved.peakUsd;
      persistSaved(true);
      updateCockpitDynamic(getActiveSpecAndId().spec);
      toast(`已重置卫星历史高点为 ${usd(saved.peakUsd)}`);
    });

    $('satCarryoverBtn').addEventListener('click', () => {
      saved.carryoverLock = !saved.carryoverLock;
      persistSaved(true);
      const b = $('satCarryoverBtn');
      b.textContent = saved.carryoverLock ? 'CARRYOVER_LOCK: 开启（冻结买单）' : 'CARRYOVER_LOCK: 正常';
      b.className = `px-2.5 py-1.5 rounded-lg border text-xs font-semibold ${saved.carryoverLock ? 'bg-rose-600 text-white border-rose-600' : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-100'}`;
      updateCockpitDynamic(getActiveSpecAndId().spec);
    });

    $('satResetPxBtn').addEventListener('click', () => {
      saved.pxOverride = { QLD: null, GDE: null, SGOV: null, USDSGD: null, USDSGD_5D: null };
      ['satPxQLD', 'satPxGDE', 'satPxSGOV', 'satPxFX', 'satPxFX5'].forEach(i => { if ($(i)) $(i).value = ''; });
      persistSaved(true);
      updateCockpitDynamic(getActiveSpecAndId().spec);
      toast('已恢复实时参考报价');
    });
  }

  function syncHoldingsInputsInPlace() {
    if ($('satShQLD')) $('satShQLD').value = saved.sh.QLD;
    if ($('satShGDE')) $('satShGDE').value = saved.sh.GDE;
    if ($('satShSGOV')) $('satShSGOV').value = saved.sh.SGOV;
    if ($('satCashUsd')) $('satCashUsd').value = saved.cashUsd;
    if ($('satPeakUsd')) $('satPeakUsd').value = saved.peakUsd;
    const b = $('satCarryoverBtn');
    if (b) {
      b.textContent = saved.carryoverLock ? 'CARRYOVER_LOCK: 开启（冻结买单）' : 'CARRYOVER_LOCK: 正常';
      b.className = `px-2.5 py-1.5 rounded-lg border text-xs font-semibold ${saved.carryoverLock ? 'bg-rose-600 text-white border-rose-600' : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-100'}`;
    }
  }

  function updateCockpitDynamic(spec) {
    const us = buildUserStateForEngine();
    const dec = window.SatV2Engine.computeLiveDecision(DATA, IND, RETS, spec, us);
    lastDecision = dec;
    const lp = $('satLockPill');
    if (lp) lp.classList.toggle('hidden', !saved.carryoverLock);
    renderHeroSection(dec, spec);
    renderOrderTicketSection(dec);
    renderGate4Panel(dec);
    applyMask();
  }

  function renderHeroSection(dec, spec) {
    const hero = $('satCockpitHero');
    if (!hero) return;
    const t = dec.triggers, tgt = dec.target, cur = dec.current, sig = dec.signals, sc = dec.schedule;
    const [fam, a, vp, gate] = spec;

    const themeMap = {
      HOLD: ['bg-emerald-50 border-emerald-200 text-emerald-950', '今日无需操作（按兵不动）'],
      REBALANCE: ['bg-sky-50 border-sky-200 text-sky-950', '今日周三常规再平衡 · 新加坡早晨挂单'],
      REDUCE_ONLY: ['bg-rose-50 border-rose-200 text-rose-950', '触发日频熔断 · 严格「只减不加」'],
      CARRYOVER_LOCK: ['bg-rose-50 border-rose-300 text-rose-950', 'CARRYOVER_LOCK · 优先平仓 GDE，冻结全部买单'],
      SETUP: ['bg-slate-50 border-slate-200 text-slate-900', '请填写下方持仓与现金以生成今日指令']
    };
    const [cls, headline] = themeMap[t.mode] || themeMap.HOLD;
    const wdNames = ['', '周一', '周二', '周三', '周四', '周五', '周六', '周日'];
    const schedLine = `SGT ${sc.sgtTime} (${sc.inMorningWindow ? '08:00–12:00 推荐窗' : '非晨间窗'}) · 下盘: ${sc.nextSessionDate} (${wdNames[sc.nextSessionWeekday]}) 10:00 ET Adaptive Limit`;

    const tile = (k, v, sub, tone = '') => `
      <div class="rounded-xl bg-slate-50 border border-slate-100 px-3 py-2.5">
        <div class="text-[11px] text-slate-500">${k}</div>
        <div class="font-extrabold num text-sm mt-0.5 ${tone || 'text-slate-900'}">${v}</div>
        ${sub ? `<div class="text-[10px] text-slate-500 mt-0.5 leading-snug">${sub}</div>` : ''}
      </div>`;

    const gateShort = gate === 'G0'
      ? `QQQ $${fx(sig.qqqClose)} · GDE $${fx(sig.gdeClose)} · G0 恒开`
      : `门控 Q:${sig.gQ ? '开' : '关'} ($${fx(sig.qqqClose)}) · G:${sig.gG ? '开' : '关'} ($${fx(sig.gdeClose)})`;

    hero.innerHTML = `
      <div class="rounded-xl border ${cls} p-4">
        <div class="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div>
            <div class="text-[11px] font-semibold opacity-75">${schedLine}</div>
            <div class="text-lg sm:text-xl font-extrabold mt-0.5">${headline}</div>
            <ul class="text-xs mt-1.5 space-y-0.5 opacity-90">${t.reasons.map(r => `<li>• ${esc(r)}</li>`).join('')}</ul>
          </div>
          <div class="shrink-0 grid grid-cols-3 gap-2 text-center bg-white/70 rounded-xl p-2.5 border border-black/5">
            <div><div class="text-[10px] text-slate-500">目标 QLD</div><div class="text-lg font-extrabold num text-slate-900">${pct(tgt.wQ)}</div></div>
            <div><div class="text-[10px] text-slate-500">目标 GDE</div><div class="text-lg font-extrabold num text-slate-900">${pct(tgt.wG)}</div></div>
            <div><div class="text-[10px] text-slate-500">美元储备</div><div class="text-lg font-extrabold num text-emerald-700">${pct(tgt.wC)}</div></div>
          </div>
        </div>
        <div class="mt-3 pt-3 border-t border-black/10 flex flex-wrap items-center justify-between gap-2 text-xs">
          <span>穿透敞口：<b>美股 ${pct(tgt.equityExp)}</b> · <b>黄金 ${pct(tgt.goldExp)}</b> · <b>总杠杆 ${tgt.grossLev.toFixed(2)}x</b></span>
          <span>${tgt.inStage1Gray ? `Gate 4 第 ${tgt.weeksActive}/4 周 <b>50% 灰度</b>（满额 ${pct(tgt.rawWQ)}/${pct(tgt.rawWG)}）· ` : ''}死区 ±${(tgt.deadbandUsed * 100).toFixed(1)}% · ${fam} a=${(a * 100).toFixed(0)}%</span>
        </div>
      </div>

      ${sc.staleBizDays > 0 ? `<div class="mt-3 rounded-xl bg-amber-50 border border-amber-200 px-3.5 py-2 text-xs text-amber-900 font-semibold">⚠️ 数据可能滞后 ${sc.staleBizDays} 个交易日（EOD 至 ${dec.asOf}，预期至 ${sc.expectedEodDate}），可点右上角「刷新实时行情」同步。</div>` : ''}
      ${dec.accountRisk.exDivAlert ? `<div class="mt-3 rounded-xl bg-amber-50 border border-amber-200 px-3.5 py-2 text-xs text-amber-900"><b>GDE 近期除息（${dec.accountRisk.exDivAlert.date} 派 $${dec.accountRisk.exDivAlert.amount.toFixed(3)}/股）：</b>策略按复权净值算信号；未到 Pay Date 前切勿重复计入购买力。</div>` : ''}

      <div class="grid grid-cols-2 lg:grid-cols-4 gap-2.5 mt-3">
        ${tile('波动率包络 σ & 相关性', `QLD ${pct(sig.sigQ)} · GDE ${pct(sig.sigG)}`, `v_p=${pct(vp, 0)} · ρ=${sig.rhoUsed.toFixed(2)} · ${gateShort}`)}
        ${tile('EFFR & IBKR 现金利率', `${pct(sig.effr, 2)} · 基准 ${pct(sig.benchmarkCash, 2)}`, `IBKR 实得 ${pct(sig.estIbkrCashRate, 2)} · ${sig.sgovEligible ? '满足 SGOV 切换' : `持现 ${sig.cashStreak}/5 日`}`)}
        ${tile('双币种回撤 (USD / SGD)', `${signedPct(cur.ddUsd)} / ${signedPct(cur.ddSgd)}`, cur.sgdRedFlag ? '⚠️ SGD 回撤破 −22% 红线，强制复核！' : '监控线 USD −12%/−8% · SGD −22%', cur.sgdRedFlag || cur.ddUsd <= -0.12 ? 'text-rose-700' : 'text-slate-900')}
        ${tile('当前持仓净值 & 单边滑点', `<span data-sensitive="true">${usd(cur.totalUsd)}</span> / <span data-sensitive="true">${sgd(cur.totalSgdSpot)}</span>`, `占比 ${pct(cur.curQ)}/${pct(cur.curG)}/${pct(cur.curC)} · 滑点 ${dec.slippage.sQ_bp}/${dec.slippage.sG_bp}bp`)}
      </div>`;
  }

  function renderOrderTicketSection(dec) {
    const box = $('satOrderTicket');
    if (!box) return;
    const ar = dec.accountRisk, ord = dec.orders, cur = dec.current;

    const saPct = Math.min(100, (ar.saRatio / 0.25) * 100);
    const saColor = ar.saTriggered ? 'bg-rose-500' : (ar.saRatio >= 0.18 ? 'bg-amber-500' : 'bg-emerald-500');
    const usColor = ar.usSitusUsd >= 60000 ? 'bg-rose-500' : (ar.usSitusUsd >= 55000 ? 'bg-amber-500' : 'bg-emerald-500');

    const rowsHtml = ord.rows.map(r => {
      const act = r.delta === 0
        ? '<span class="text-slate-400">不动</span>'
        : (r.delta > 0
          ? `<b class="text-emerald-700">买入 ${r.delta} 股</b> (${usd(r.delta * r.px)})`
          : `<b class="text-rose-700">卖出 ${-r.delta} 股</b> (${usd(-r.delta * r.px)})`);
      const seq = r.delta < 0 ? '<span class="px-1.5 py-0.5 rounded bg-rose-100 text-rose-700 text-[10px] font-bold">① 先卖</span>'
        : (r.delta > 0 ? '<span class="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-700 text-[10px] font-bold">② 后买</span>' : '<span class="text-[10px] text-slate-400">—</span>');
      return `<tr class="border-t border-slate-100">
        <td class="py-2 pr-2">${seq}</td>
        <td class="py-2 pr-2 font-bold text-slate-900">${r.sym}</td>
        <td class="py-2 pr-2 num text-xs" data-sensitive="true">${r.curSh} → ${r.tgtSh}</td>
        <td class="py-2 pr-2 text-xs" data-sensitive="true">${act}</td>
        <td class="py-2 pr-2 num text-[11px] text-slate-500">${r.slipBp}bp</td>
        <td class="py-2 text-[11px] text-slate-600 hidden sm:table-cell">Adaptive (Patient) Limit · GAT 10:00 ET</td>
      </tr>`;
    }).join('');

    box.innerHTML = `
      <div class="grid grid-cols-1 lg:grid-cols-2 gap-3 mb-4">
        <div class="rounded-xl border ${ar.saTriggered ? 'border-rose-300 bg-rose-50/50' : 'border-slate-200 bg-slate-50/60'} p-3">
          <div class="flex justify-between items-center text-xs font-semibold">
            <span>总账户占比 S / A（5 日平滑 FX ${fx(cur.fx5d, 4)}）</span>
            <span class="num ${ar.saTriggered ? 'text-rose-700' : 'text-slate-800'}" data-sensitive="true">${ar.totalLiquidSgd > 0 ? `${pct(ar.saRatio)} (${sgd(cur.totalSgd5d)} / ${sgd(ar.totalLiquidSgd)})` : '请填入总流动资产 A'}</span>
          </div>
          <div class="h-2 rounded-full bg-slate-200 overflow-hidden mt-1.5">
            <div class="${saColor} h-full" style="width:${saPct}%"></div>
          </div>
          <div class="text-[11px] mt-1.5 ${ar.saTriggered ? 'text-rose-800 font-semibold' : 'text-slate-600'}">
            ${ar.saTriggered
              ? `⚠️ S/A > 20%！须在 <b>2 个交易日内</b>物理划出 <b data-sensitive="true">${sgd(ar.physicalTransferSgd)}</b>（≈ <b data-sensitive="true">${usd(ar.physicalTransferUsd)}</b>）至非进攻仓 A−S（严禁留在 S 池内），将占比压回 18% 并启动 20 日冷却期。`
              : (ar.cooldownDaysLeft > 0 ? `正在 20 日只出不进冷却期（剩 ${ar.cooldownDaysLeft} 个交易日），禁止外部资金流入 S 池。` : '阈值：> 20% 触发物理划出至 18%（含 20 日冷却期防锯齿）。')}
          </div>
        </div>

        <div class="rounded-xl border border-slate-200 bg-slate-50/60 p-3">
          <div class="flex justify-between items-center text-xs font-semibold">
            <span>美国遗产税敞口（NRA $60k 免税额）</span>
            <span class="num" data-sensitive="true">${usd(ar.usSitusUsd)} / $60,000</span>
          </div>
          <div class="h-2 rounded-full bg-slate-200 overflow-hidden mt-1.5">
            <div class="${usColor} h-full" style="width:${ar.estatePct}%"></div>
          </div>
          <div class="text-[11px] mt-1.5 ${ar.usSitusUsd >= 60000 ? 'text-rose-700 font-semibold' : 'text-slate-600'}">
            ${ar.usSitusUsd >= 60000 ? '⚠️ 已超 $60k 美国资产免税线（QLD/GDE/SGOV 均为美国注册 ETF），请评估仓位规模与对冲。' : (ar.usSitusUsd >= 55000 ? '接近 $60k 红线，注意总美股资产规模。' : '低于 $60k 红线；前 $10k 闲置美元 IBKR 不计息，NAV < $100k 按比例打折。')}
          </div>
        </div>
      </div>

      <div class="overflow-x-auto rounded-xl border border-slate-200">
        <table class="w-full text-sm">
          <thead class="bg-slate-50"><tr class="text-[11px] text-slate-500 text-left">
            <th class="py-2 px-2">顺序</th><th class="py-2 pr-2">标的</th><th class="py-2 pr-2">现持→目标</th>
            <th class="py-2 pr-2">建议操作</th><th class="py-2 pr-2">动态滑点</th><th class="py-2 pr-2 hidden sm:table-cell">IBKR 委托设置</th>
          </tr></thead>
          <tbody class="px-2">${rowsHtml}</tbody>
        </table>
      </div>

      <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mt-3 text-xs">
        <div class="text-slate-600">
          预估成交滑点 <b class="num" data-sensitive="true">${usd(ord.estCostUsd)}</b> ·
          成交后现金垫 <b class="num text-emerald-700" data-sensitive="true">${usd(ord.postCashUsd)} (${pct(ord.postCashPct, 2)})</b>（保证 ≥ 0）
        </div>
        <div class="flex flex-wrap gap-2">
          <button type="button" id="satCopyTicketBtn" class="px-3 py-1.5 rounded-lg bg-slate-900 text-white font-semibold hover:bg-slate-800">一键复制 IBKR 挂单清单</button>
          <button type="button" id="satApplyOrdersBtn" class="px-3 py-1.5 rounded-lg bg-emerald-600 text-white font-semibold hover:bg-emerald-700">应用成交至当前持仓</button>
        </div>
      </div>`;

    $('satCopyTicketBtn').addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(ord.clipboardText);
        toast('已复制 IBKR GAT 10:00 ET Adaptive 挂单清单');
      } catch (e) {
        toast('复制失败，请检查浏览器剪贴板权限');
      }
    });

    $('satApplyOrdersBtn').addEventListener('click', () => {
      if (cur.totalUsd <= 0) { toast('请先填入有效持仓'); return; }
      saved.sh.QLD = ord.rows[0].tgtSh;
      saved.sh.GDE = ord.rows[1].tgtSh;
      saved.sh.SGOV = ord.rows[2].tgtSh;
      saved.cashUsd = Math.max(0, Math.round(ord.postCashUsd * 100) / 100);
      if (cur.totalUsd > saved.peakUsd) saved.peakUsd = Math.round(cur.totalUsd * 100) / 100;
      if (cur.totalSgdSpot > saved.peakSgd) saved.peakSgd = Math.round(cur.totalSgdSpot * 100) / 100;
      if (dec.triggers.mode === 'CARRYOVER_LOCK') saved.carryoverLock = false;
      persistSaved(true);
      syncHoldingsInputsInPlace();
      updateCockpitDynamic(getActiveSpecAndId().spec);
      toast('已按预估成交更新持仓股数与现金安全垫');
    });
  }

  function renderGate4Panel(dec) {
    const panel = $('satGate4Panel');
    if (!panel) return;
    const g4 = saved.gate4;
    const avgBp = dec.target.avgGdeSlipBp;
    const slipHist = g4.slipHistory || [];
    panel.innerHTML = `
      <div class="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs mb-3">
        <div class="rounded-lg bg-slate-50 p-2.5">
          <div class="text-slate-500">灰度起步日 & 当前周次</div>
          <div class="flex items-center gap-2 mt-1">
            <input type="date" id="satG4Start" value="${esc(g4.startDate)}" class="rounded border border-slate-200 px-2 py-1 text-xs">
            <span class="font-bold">第 ${dec.target.weeksActive} 周 (${(dec.target.rolloutScale * 100).toFixed(0)}%)</span>
          </div>
        </div>
        <div class="rounded-lg bg-slate-50 p-2.5">
          <div class="text-slate-500">GDE 实盘均值滑点（近 8 笔）</div>
          <div class="font-extrabold num text-sm mt-1 ${avgBp > 35 ? 'text-rose-700' : 'text-emerald-700'}">${slipHist.filter(x => x.sym === 'GDE').length ? `${avgBp.toFixed(1)} bp` : '暂无记录'}</div>
          <div class="text-[10px] text-slate-500">阈值 35bp · 当前死区 ${(dec.target.deadbandUsed * 100).toFixed(1)}%</div>
        </div>
        <div class="rounded-lg bg-slate-50 p-2.5">
          <div class="text-slate-500">记录实盘成交滑点</div>
          <div class="flex gap-1.5 mt-1">
            <select id="satSlipSym" class="rounded border border-slate-200 px-1.5 py-1 text-xs"><option value="GDE">GDE</option><option value="QLD">QLD</option></select>
            <input id="satSlipBp" type="number" step="1" placeholder="bp (如 18)" class="w-20 rounded border border-slate-200 px-2 py-1 text-xs num">
            <button type="button" id="satAddSlipBtn" class="px-2 py-1 rounded bg-slate-900 text-white text-xs font-semibold">记一笔</button>
          </div>
        </div>
      </div>
      ${slipHist.length ? `<div class="text-[11px] text-slate-600 flex flex-wrap gap-2">${slipHist.slice(-8).reverse().map(x => `<span class="px-2 py-0.5 rounded bg-slate-100 num">${esc(x.date)} ${esc(x.sym)} ${x.bp}bp</span>`).join('')}</div>` : ''}`;

    $('satG4Start').addEventListener('change', e => {
      if (e.target.value) {
        saved.gate4.startDate = e.target.value;
        persistSaved(true);
        renderHeaderAndStatus();
        updateCockpitDynamic(getActiveSpecAndId().spec);
      }
    });
    $('satAddSlipBtn').addEventListener('click', () => {
      const bp = parseFloat($('satSlipBp').value);
      if (!isFinite(bp) || bp < 0 || bp > 500) { toast('请输入 0–500 bp 的实盘滑点'); return; }
      saved.gate4.slipHistory.push({
        date: new Date().toISOString().slice(0, 10),
        sym: $('satSlipSym').value,
        bp: Math.round(bp * 10) / 10
      });
      persistSaved(true);
      updateCockpitDynamic(getActiveSpecAndId().spec);
      toast(`已记录 ${$('satSlipSym').value} 实盘滑点 ${bp}bp`);
    });
  }

  // ==================== SUB-TAB 2: 回测与审计 ====================
  function renderBacktestView() {
    const view = $('satSubView');
    if (!view || !DATA) return;
    const E = window.SatV2Engine;
    if (!ui.btCandId) ui.btCandId = DATA.audit.gate3.active_id;

    const a = DATA.audit, g1 = a.gate1, g2 = a.gate2, g3 = a.gate3, g4 = a.gate4;
    const ch = g2.champion;
    const sp = a.stress_paths;

    const quickPicks = [
      [g3.active_id, `${g3.active_id} (冠军)`],
      ['F2_35_v14_G0', 'F2 协方差控波'],
      ['F3_v18_G2', 'F3 零参预算'],
      ['F0S_FALLBACK', '结构保底 35/40/25'],
      ['F0S_50', '静态 50/50 基准']
    ];
    const tracks = [
      ['track1', '轨道 1 · 2023–26 主实盘'],
      ['track2a', '轨道 2A · 2022 实盘熊市'],
      ['track2b', '轨道 2B · 2018–22 代理熊市'],
      ['full', '全样本 · 2018–26']
    ];
    const costs = [
      ['base', '基础动态滑点'],
      ['cost3x', '3×动态成本'],
      ['close', '次日收盘成交'],
      ['extreme80', 'GDE 80bp 极端冲击']
    ];
    const cashTracks = [
      ['effr', 'EFFR-50bp 同源'],
      ['sgov', 'SGOV 5日验证轨'],
      ['zero', '0% 现金下界']
    ];
    const fams = ['ALL', 'F0-Static', 'F0-Trend', 'F1', 'F2', 'F3'];
    let rows = a.candidates.slice();
    if (ui.auditFam !== 'ALL') rows = rows.filter(r => r.family === ui.auditFam);
    if (ui.auditPassOnly) rows = rows.filter(r => r.stage1_pass);
    const sortMap = {
      s_final: (x, y) => y.s_final - x.s_final,
      q25: (x, y) => y.q25 - x.q25,
      rob_sharpe: (x, y) => y.rob_sharpe - x.rob_sharpe,
      cagr: (x, y) => y.cagr - x.cagr,
      mdd_usd: (x, y) => x.mdd_usd - y.mdd_usd,
      cdar95: (x, y) => x.cdar95 - y.cdar95,
      track2a_mdd: (x, y) => x.track2a_mdd - y.track2a_mdd,
      track2b_mdd: (x, y) => x.track2b_mdd - y.track2b_mdd
    };
    rows.sort(sortMap[ui.auditSort] || sortMap.s_final);

    view.innerHTML = `
      <div id="satBtCard" class="card-surface p-4 sm:p-6 space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h3 class="font-bold text-slate-900 text-base">双轨交互回测（真实 T+1 10:00 ET 开盘 · 严禁未来函数）</h3>
          <select id="satBtSelect" class="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold bg-white max-w-full">
            ${a.candidates.map(r => `<option value="${esc(r.id)}" ${ui.btCandId === r.id ? 'selected' : ''}>${esc(r.id)} (${r.family} · S=${r.s_final.toFixed(3)})</option>`).join('')}
            <option value="F0S_FALLBACK" ${ui.btCandId === 'F0S_FALLBACK' ? 'selected' : ''}>F0S_FALLBACK (结构性低杠杆 35/40/25)</option>
          </select>
        </div>

        <div class="flex gap-1.5 overflow-x-auto pb-1">
          ${quickPicks.map(([id, lbl]) => `<button type="button" data-bt-id="${id}" class="satBtPick shrink-0 px-2.5 py-1 rounded-lg border text-xs font-semibold ${ui.btCandId === id ? 'bg-emerald-600 text-white border-emerald-600' : 'border-slate-200 text-slate-700'}">${lbl}</button>`).join('')}
        </div>

        <div class="flex flex-wrap gap-1.5">
          ${tracks.map(([k, lbl]) => `<button type="button" data-bt-trk="${k}" class="satBtTrk px-2.5 py-1 rounded-lg border text-xs ${ui.btTrack === k ? 'bg-slate-900 text-white border-slate-900' : 'border-slate-200 text-slate-700'}">${lbl}</button>`).join('')}
        </div>

        <details id="satBtAdvDetails" ${ui.btAdvOpen ? 'open' : ''} class="rounded-xl border border-slate-200 bg-slate-50/60 px-3 py-2">
          <summary class="text-xs font-semibold text-slate-700 cursor-pointer select-none">回测成本 / 现金口径 / 波动率消融设置（当前：${esc(costs.find(c => c[0] === ui.btCost)[1])} · ${esc(cashTracks.find(c => c[0] === ui.btCash)[1])}）</summary>
          <div class="mt-2.5 space-y-2">
            <div class="flex flex-wrap gap-1.5">
              ${costs.map(([k, lbl]) => `<button type="button" data-bt-cst="${k}" class="satBtCst px-2.5 py-1 rounded-lg border text-xs ${ui.btCost === k ? 'bg-slate-900 text-white border-slate-900' : 'bg-white border-slate-200 text-slate-700'}">${lbl}</button>`).join('')}
            </div>
            <div class="flex flex-wrap items-center gap-1.5">
              ${cashTracks.map(([k, lbl]) => `<button type="button" data-bt-csh="${k}" class="satBtCsh px-2.5 py-1 rounded-lg border text-xs ${ui.btCash === k ? 'bg-sky-700 text-white border-sky-700' : 'bg-white border-slate-200 text-slate-700'}">${lbl}</button>`).join('')}
              <button type="button" id="satBtAsymBtn" class="px-2.5 py-1 rounded-lg border text-xs ${ui.btAsym ? 'bg-amber-600 text-white border-amber-600' : 'bg-white border-slate-200 text-slate-700'}">${ui.btAsym ? '波动率: 快升慢降平滑(6/30d)消融' : '波动率: max(RV20,RV60)主网格'}</button>
            </div>
          </div>
        </details>

        <div id="satBtKpis" class="grid grid-cols-2 lg:grid-cols-4 gap-2.5 pt-1"></div>

        <div class="pt-1">
          <div class="flex items-center justify-between mb-1">
            <span class="text-xs font-semibold text-slate-600">净值曲线（USD vs SGD vs 50/50 静态基准，起点 = 1）</span>
            <button type="button" id="satLogBtn" class="text-[11px] px-2 py-1 rounded-md border border-slate-200 text-slate-600">${ui.btLog ? '对数坐标' : '线性坐标'}</button>
          </div>
          <div class="relative h-60 sm:h-72"><canvas id="satEqChart"></canvas></div>
        </div>
        <div class="pt-1">
          <span class="text-xs font-semibold text-slate-600">双币种回撤曲线（USD −20% 底线 · SGD −22% 红线）</span>
          <div class="relative h-40 sm:h-48"><canvas id="satDdChart"></canvas></div>
        </div>
      </div>

      <div class="card-surface p-4 sm:p-5">
        <div class="text-xs font-bold text-slate-900 mb-2.5">四闸门晋级决策树摘要（Go / Revise / Fallback）</div>
        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs">
          <div class="rounded-xl border border-emerald-200 bg-emerald-50/60 p-3">
            <div class="flex justify-between items-center font-bold text-emerald-900"><span>Gate 1 · 数学与数据验真</span><span class="px-1.5 py-0.5 rounded bg-emerald-600 text-white text-[10px]">PASS</span></div>
            <p class="mt-1 text-[11px] text-emerald-900/90">${g1.checks.map(c => esc(c.name)).join(' · ')}</p>
          </div>
          <div class="rounded-xl border border-emerald-200 bg-emerald-50/60 p-3">
            <div class="flex justify-between items-center font-bold text-emerald-900"><span>Gate 2 · 轨道 1 高原优胜</span><span class="px-1.5 py-0.5 rounded bg-emerald-600 text-white text-[10px]">${esc(g2.status)}</span></div>
            <p class="mt-1 text-[11px] text-emerald-900/90">冠军 <b>${esc(g2.champion_id)}</b> (S=${ch.s_final.toFixed(3)}, Q25=${ch.q25.toFixed(3)}) · 领先最优 F0 +${g2.lead_over_f0.toFixed(3)} · 通过 ${g2.stage1_passed}/${g2.total_candidates}</p>
          </div>
          <div class="rounded-xl border border-emerald-200 bg-emerald-50/60 p-3">
            <div class="flex justify-between items-center font-bold text-emerald-900"><span>Gate 3 · 轨道 2 熊市压力</span><span class="px-1.5 py-0.5 rounded bg-emerald-600 text-white text-[10px]">${esc(g3.verdict)}</span></div>
            <p class="mt-1 text-[11px] text-emerald-900/90">2022 MDD <b>${pct(g3.champ_t2a_mdd)}</b>（−${pct(g3.champ_t2a_red, 0)}）· 18–22 代理 <b>${pct(g3.champ_t2b_mdd)}</b>（−${pct(g3.champ_t2b_red, 0)}）</p>
          </div>
          <div class="rounded-xl border border-sky-200 bg-sky-50/60 p-3">
            <div class="flex justify-between items-center font-bold text-sky-900"><span>Gate 4 · 90 天实盘灰度</span><span class="px-1.5 py-0.5 rounded bg-sky-700 text-white text-[10px]">ACTIVE</span></div>
            <p class="mt-1 text-[11px] text-sky-900/90">前 ${g4.stage1_weeks} 周 <b>${pct(g4.stage1_scale, 0)}</b> 试跑；GDE 滑点 ≤${g4.gde_slip_threshold_bp}bp → 100%，否则死区扩至 7.5%</p>
          </div>
        </div>
      </div>

      <details id="satAuditDetails" ${ui.auditOpen ? 'open' : ''} class="card-surface p-4 sm:p-6">
        <summary class="cursor-pointer font-bold text-slate-900 text-sm select-none">完整审计细节：3 条实战压力路径 · DSR/PBO · 现金消融 · 逐年收益 · 48 候选全表（点行切换回测）</summary>
        <div class="mt-4 space-y-5">
          <div>
            <h4 class="font-bold text-slate-900 text-sm mb-2">v2.0 新增三条实战压力测试路径</h4>
            <div id="satStressGrid" class="grid grid-cols-1 lg:grid-cols-3 gap-3">
              <div class="rounded-xl border border-slate-200 p-3 text-xs space-y-1">
                <div class="font-bold text-slate-900">${esc(sp.path1.title)}</div>
                <p class="text-slate-600">旧版留池内：<b class="text-rose-700">S/A 升至 ${pct(sp.path1.old_bug_final_sa)}</b>；v2.0 物理划出 <b>${sp.path1.v2_transfer_count} 次</b>（${sgd(sp.path1.v2_total_transferred_sgd)}），年末稳在 <b class="text-emerald-700">${pct(sp.path1.v2_final_sa)}</b>。</p>
              </div>
              <div class="rounded-xl border border-slate-200 p-3 text-xs space-y-1">
                <div class="font-bold text-slate-900">${esc(sp.path2.title)}</div>
                <p class="text-slate-600">Day 1 触发熔断减仓至 ${pct(sp.path2.day1_post_lock.wQ)} 并进入 <b>CARRYOVER_LOCK</b>；Day 2 80bp 出清零负现金；全历史 80bp Track 1 MDD <b class="text-emerald-700">${pct(sp.path2.hist_80bp_gde.track1_mdd)}</b>。</p>
              </div>
              <div class="rounded-xl border border-slate-200 p-3 text-xs space-y-1">
                <div class="font-bold text-slate-900">${esc(sp.path3.title)}</div>
                <p class="text-slate-600">FX −10% 叠加策略 −15% 合成 SGD 回撤 <b class="text-rose-700">−${pct(sp.path3.combined_sgd_mdd)}</b>（破 −22% 红线）；冠军 2022 实盘 USD ${pct(sp.path3.historical_dual_ccy.champion_track2a.usd)} / SGD ${pct(sp.path3.historical_dual_ccy.champion_track2a.sgd)}。</p>
              </div>
            </div>
          </div>

          <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div class="rounded-xl border border-slate-200 p-3.5 text-xs space-y-2">
              <div class="font-bold text-slate-900">多重检验（DSR N_eff=${a.dsr.n_eff} &amp; CSCV PBO）</div>
              <div class="grid grid-cols-2 gap-2">
                <div class="rounded-lg bg-slate-50 p-2"><div class="text-slate-500">冠军 DSR</div><div class="font-extrabold num text-sm text-emerald-700">${(a.dsr.dsr * 100).toFixed(1)}%</div><div class="text-[10px] text-slate-400">SR ${a.dsr.sr_annual.toFixed(3)} vs SR₀ ${a.dsr.sr0_annual.toFixed(3)}</div></div>
                <div class="rounded-lg bg-slate-50 p-2"><div class="text-slate-500">冠军 CSCV 样本外分位</div><div class="font-extrabold num text-sm text-slate-900">${pct(a.pbo.champ_avg_oos_pct, 1)}</div><div class="text-[10px] text-slate-400">924 切分 · 全网格 PBO ${pct(a.pbo.pbo, 1)}</div></div>
              </div>
            </div>
            <div class="rounded-xl border border-slate-200 p-3.5 text-xs space-y-2">
              <div class="font-bold text-slate-900">现金同源校验 &amp; 波动率消融（${esc(a.ablation.champion_id)}）</div>
              <div class="overflow-x-auto">
                <table class="w-full text-[11px] num">
                  <thead><tr class="text-slate-500 text-left border-b border-slate-100"><th class="py-1">策略</th><th>EFFR-50bp</th><th>SGOV 5日</th><th>0% 同源</th><th>旧错配惩罚</th></tr></thead>
                  <tbody>
                    ${Object.values(a.cash_tracks).map(ct => `<tr class="border-b border-slate-50"><td class="py-1 font-semibold">${esc(ct.id)}</td><td>${ct.effr_same.sharpe.toFixed(3)}</td><td>${ct.sgov_5d.sharpe.toFixed(3)}</td><td>${ct.zero_same.sharpe.toFixed(3)}</td><td class="text-rose-700 font-bold">${ct.legacy_flaw_zero_vs_effr.penalty.toFixed(3)}</td></tr>`).join('')}
                  </tbody>
                </table>
              </div>
              <div class="text-[11px] text-slate-600">主包络 max(RV20,RV60) Sharpe <b>${a.ablation.main_max_rv20_rv60.t1_sharpe.toFixed(3)}</b>（暴露 ${pct(a.ablation.main_max_rv20_rv60.t1_exp, 0)}）；快升慢降平滑 Sharpe ${a.ablation.asym_ewma_6u_30d.t1_sharpe.toFixed(3)}（暴露 ${pct(a.ablation.asym_ewma_6u_30d.t1_exp, 0)}）。</div>
            </div>
          </div>

          <div>
            <h4 class="font-bold text-slate-900 text-sm mb-2">逐自然年收益对比（USD / SGD vs 50/50 静态）</h4>
            <div id="satHeat" class="overflow-x-auto"></div>
          </div>

          <div>
            <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-2">
              <h4 class="font-bold text-slate-900 text-sm">48 正交候选全景审计表（点击任意行切换回测曲线）</h4>
              <div class="flex flex-wrap items-center gap-1.5">
                ${fams.map(f => `<button type="button" data-afam="${f}" class="satAFam px-2 py-1 rounded border text-[11px] font-semibold ${ui.auditFam === f ? 'bg-slate-900 text-white border-slate-900' : 'border-slate-200 text-slate-700'}">${f}</button>`).join('')}
                <button type="button" id="satAPassBtn" class="px-2 py-1 rounded border text-[11px] font-semibold ${ui.auditPassOnly ? 'bg-emerald-600 text-white border-emerald-600' : 'border-slate-200 text-slate-700'}">仅看通过</button>
                <select id="satASort" class="rounded border border-slate-200 px-2 py-1 text-[11px] bg-white">
                  ${[['s_final', '按 S_final 降序'], ['q25', '按 Q25 降序'], ['rob_sharpe', '按稳健 Sharpe'], ['cagr', '按 CAGR'], ['mdd_usd', '按 MDD 升序'], ['cdar95', '按 CDaR95 升序'], ['track2a_mdd', '按 2022 MDD'], ['track2b_mdd', '按 18-22 MDD']].map(([k, l]) => `<option value="${k}" ${ui.auditSort === k ? 'selected' : ''}>${l}</option>`).join('')}
                </select>
              </div>
            </div>
            <div class="overflow-x-auto">
              <table class="w-full text-xs num">
                <thead><tr class="text-[11px] text-slate-500 text-left border-b border-slate-200">
                  <th class="py-2 pr-2">候选 ID</th><th class="pr-2">家族</th><th class="pr-2">阶段1</th>
                  <th class="pr-2">CAGR</th><th class="pr-2">MDD(Max)</th><th class="pr-2">CDaR95</th>
                  <th class="pr-2">RobSh</th><th class="pr-2">Q25</th><th class="pr-2">SD</th><th class="pr-2">τ</th><th class="pr-2">S_final</th>
                  <th class="pr-2">2022 MDD</th><th class="pr-2">18-22 MDD</th><th>暴露</th>
                </tr></thead>
                <tbody>
                  ${rows.map(r => {
                    const isChamp = r.id === g2.champion_id;
                    return `<tr data-jump-id="${esc(r.id)}" class="satARow cursor-pointer border-b border-slate-100 hover:bg-emerald-50/50 ${isChamp ? 'bg-emerald-50/70 font-semibold' : ''}">
                      <td class="py-1.5 pr-2 font-bold text-slate-900">${esc(r.id)}${isChamp ? ' ★' : ''}</td>
                      <td class="pr-2 text-slate-600">${esc(r.family)}</td>
                      <td class="pr-2">${r.stage1_pass ? '<span class="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[10px]">通过</span>' : '<span class="px-1.5 py-0.5 rounded bg-slate-100 text-slate-500 text-[10px]">淘汰</span>'}</td>
                      <td class="pr-2">${pct(r.cagr)}</td>
                      <td class="pr-2 ${r.mdd_usd > 0.20 ? 'text-rose-700' : ''}">${pct(r.mdd_usd)}</td>
                      <td class="pr-2 ${r.cdar95 > 0.18 ? 'text-rose-700' : ''}">${pct(r.cdar95)}</td>
                      <td class="pr-2">${r.rob_sharpe.toFixed(3)}</td>
                      <td class="pr-2">${r.q25.toFixed(3)}</td>
                      <td class="pr-2 ${r.nb_sd > 0.25 ? 'text-rose-700' : ''}">${r.nb_sd.toFixed(3)}</td>
                      <td class="pr-2">${r.tau.toFixed(2)}</td>
                      <td class="pr-2 font-bold">${r.s_final.toFixed(3)}</td>
                      <td class="pr-2">${pct(r.track2a_mdd)}</td>
                      <td class="pr-2">${pct(r.track2b_mdd)}</td>
                      <td>${pct(r.avg_exp, 0)}</td>
                    </tr>`;
                  }).join('')}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </details>`;

    const meta = DATA.meta, dates = DATA.series.d;
    const row = getCandidateRow(ui.btCandId) || DATA.audit.gate2.champion;
    const spec = row.spec;

    let rng, useProx = false, indUsed = IND;
    if (ui.btTrack === 'track1') rng = E.idxRange(dates, meta.track1_from, meta.end);
    else if (ui.btTrack === 'track2a') rng = E.idxRange(dates, meta.track2a_from, meta.track2a_to);
    else if (ui.btTrack === 'track2b') {
      rng = E.idxRange(dates, meta.track2b_from, meta.track2b_to);
      useProx = true;
      indUsed = E.buildIndicators(DATA.series.qqq, RETS.rQ, DATA.series.gde_proxy, RETS.rGp);
    } else {
      rng = E.idxRange(dates, meta.track2b_from, meta.end);
    }

    const simOpts = {
      useProxyGde: useProx,
      costMult: ui.btCost === 'cost3x' ? 3.0 : 1.0,
      execMode: ui.btCost === 'close' ? 'close' : 'open',
      cashMode: ui.btCash,
      rfMode: ui.btCash === 'zero' ? 'same' : 'effr',
      useAsymVol: ui.btAsym,
      extremeGde80bp: ui.btCost === 'extreme80'
    };

    const res = E.simulate(spec, DATA.series, RETS, indUsed, FLAGS, rng[0], rng[1], simOpts);
    const bench = E.simulate(['F0S', 0.50, 0, 'G0'], DATA.series, RETS, indUsed, FLAGS, rng[0], rng[1], simOpts);

    const kpi = (t, v, c, sub) => `<div class="rounded-lg bg-slate-50 px-3 py-2"><div class="text-[11px] text-slate-500">${t}</div><div class="font-extrabold num text-sm sm:text-base ${c || 'text-slate-900'}">${v}</div><div class="text-[10px] text-slate-400">${sub}</div></div>`;
    const sgdRed = res.mddSgd > 0.22;
    $('satBtKpis').innerHTML = [
      kpi('年化 CAGR (USD / SGD)', `${pct(res.cagr)} / ${pct(res.cagrSgd)}`, 'text-emerald-700', `50/50 静态 ${pct(bench.cagr)}`),
      kpi('最大回撤 (USD / SGD)', `${pct(res.mdd)} / ${pct(res.mddSgd)}`, sgdRed || res.mdd > 0.20 ? 'text-rose-700' : 'text-slate-900', `50/50 静态 ${pct(bench.mdd)}${sgdRed ? ' · 超 SGD -22%!' : ''}`),
      kpi('同源 Sharpe / CDaR 95%', `${res.sharpe.toFixed(3)} / ${pct(res.cdar95)}`, res.cdar95 <= 0.18 ? 'text-emerald-700' : 'text-rose-700', `50/50 静态 ${bench.sharpe.toFixed(3)} / ${pct(bench.cdar95)}`),
      kpi('平均暴露 / 换手与负现金', `${pct(res.avgExp, 0)} · ${res.tradesYr.toFixed(1)}次/年`, res.negCash === 0 ? 'text-emerald-700' : 'text-rose-700', `负现金 ${res.negCash} 日 · CARRYOVER ${res.carryoverEvents} 次`)
    ].join('');

    const len = res.eqUsd.length;
    const step = Math.max(1, Math.ceil(len / 900));
    const idxs = [];
    for (let i = 0; i < len; i += step) idxs.push(i);
    if (idxs[idxs.length - 1] !== len - 1) idxs.push(len - 1);

    const labels = idxs.map(i => res.dates[i]);
    if (charts.eq) charts.eq.destroy();
    if (charts.dd) charts.dd.destroy();
    const baseOpt = {
      responsive: true, maintainAspectRatio: false, animation: false,
      interaction: { mode: 'index', intersect: false },
      elements: { point: { radius: 0 } },
      plugins: { legend: { labels: { boxWidth: 10, font: { size: 11 } } } },
      scales: { x: { ticks: { maxTicksLimit: 6, font: { size: 10 } } } }
    };
    const ds = (l, d, c, w) => ({ label: l, data: d, borderColor: c, borderWidth: w, fill: false, tension: 0 });
    charts.eq = new Chart($('satEqChart'), {
      type: 'line',
      data: {
        labels,
        datasets: [
          ds(`${ui.btCandId} (USD)`, idxs.map(i => res.eqUsd[i]), '#059669', 2),
          ds(`${ui.btCandId} (SGD)`, idxs.map(i => res.eqSgd[i]), '#0284c7', 1.5),
          ds('50/50 静态基准 (USD)', idxs.map(i => bench.eqUsd[i]), '#94a3b8', 1.3)
        ]
      },
      options: Object.assign({}, baseOpt, { scales: { x: baseOpt.scales.x, y: { type: ui.btLog ? 'logarithmic' : 'linear', ticks: { font: { size: 10 }, callback: v => Number(v).toFixed(1) + 'x' } } } })
    });
    charts.dd = new Chart($('satDdChart'), {
      type: 'line',
      data: {
        labels,
        datasets: [
          ds('USD 回撤 %', idxs.map(i => res.ddUsd[i] * 100), '#e11d48', 1.8),
          ds('SGD 回撤 %', idxs.map(i => res.ddSgd[i] * 100), '#f59e0b', 1.3),
          ds('50/50 静态 USD 回撤 %', idxs.map(i => bench.ddUsd[i] * 100), '#94a3b8', 1)
        ]
      },
      options: Object.assign({}, baseOpt, { scales: { x: baseOpt.scales.x, y: { ticks: { font: { size: 10 }, callback: v => v + '%' } } } })
    });

    // Natural-year heatmap
    const yrsU = {}, yrsS = {}, yrsB = {};
    for (let i = 1; i < res.dates.length; i++) {
      const y = res.dates[i].slice(0, 4);
      const r = res.rets[i - 1], rb = bench.rets[i - 1];
      const rs = (res.eqSgd[i] / res.eqSgd[i - 1]) - 1.0;
      yrsU[y] = (yrsU[y] || 1) * (1 + r);
      yrsS[y] = (yrsS[y] || 1) * (1 + rs);
      yrsB[y] = (yrsB[y] || 1) * (1 + rb);
    }
    const ys = Object.keys(yrsU).sort();
    const bg = v => { const x = Math.max(-0.4, Math.min(0.6, v)); return x >= 0 ? `rgba(16,185,129,${0.12 + x / 0.6 * 0.55})` : `rgba(244,63,94,${0.12 + -x / 0.4 * 0.55})`; };
    $('satHeat').innerHTML = `<table class="text-xs num border-separate border-spacing-1 min-w-full">
      <thead><tr class="text-slate-500"><th class="text-left">年份</th>${ys.map(y => `<th>${y}</th>`).join('')}</tr></thead>
      <tbody>${[['策略 USD', yrsU], ['策略 SGD', yrsS], ['50/50 静态', yrsB]].map(([lbl, mp]) =>
        `<tr><td class="font-semibold text-slate-700 pr-2 whitespace-nowrap">${lbl}</td>${ys.map(y => {
          const v = mp[y] - 1;
          return `<td class="text-center rounded px-2 py-1.5" style="background:${bg(v)}">${(v * 100).toFixed(1)}%</td>`;
        }).join('')}</tr>`).join('')}</tbody></table>`;

    $('satBtAdvDetails').addEventListener('toggle', e => { ui.btAdvOpen = e.target.open; });
    $('satAuditDetails').addEventListener('toggle', e => { ui.auditOpen = e.target.open; });

    $('satBtSelect').addEventListener('change', e => { ui.btCandId = e.target.value; renderBacktestView(); });
    $('satLogBtn').addEventListener('click', () => { ui.btLog = !ui.btLog; renderBacktestView(); });
    $('satBtAsymBtn').addEventListener('click', () => { ui.btAsym = !ui.btAsym; renderBacktestView(); });
    view.querySelectorAll('.satBtPick').forEach(b => b.addEventListener('click', () => { ui.btCandId = b.dataset.btId; renderBacktestView(); }));
    view.querySelectorAll('.satBtTrk').forEach(b => b.addEventListener('click', () => { ui.btTrack = b.dataset.btTrk; renderBacktestView(); }));
    view.querySelectorAll('.satBtCst').forEach(b => b.addEventListener('click', () => { ui.btCost = b.dataset.btCst; renderBacktestView(); }));
    view.querySelectorAll('.satBtCsh').forEach(b => b.addEventListener('click', () => { ui.btCash = b.dataset.btCsh; renderBacktestView(); }));

    view.querySelectorAll('.satAFam').forEach(b => b.addEventListener('click', () => { ui.auditFam = b.dataset.afam; ui.auditOpen = true; renderBacktestView(); }));
    $('satAPassBtn').addEventListener('click', () => { ui.auditPassOnly = !ui.auditPassOnly; ui.auditOpen = true; renderBacktestView(); });
    $('satASort').addEventListener('change', e => { ui.auditSort = e.target.value; ui.auditOpen = true; renderBacktestView(); });
    view.querySelectorAll('.satARow').forEach(tr => tr.addEventListener('click', () => {
      ui.btCandId = tr.dataset.jumpId;
      renderBacktestView();
      const card = $('satBtCard');
      if (card) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
      toast(`已切换回测标的为 ${ui.btCandId}`);
    }));
  }

  // ---------- Entry ----------
  window.onSatelliteShown = function () {
    ensureSkeleton();
    if (DATA) {
      renderHeaderAndStatus();
      setTimeout(() => { if (charts.eq) charts.eq.resize(); if (charts.dd) charts.dd.resize(); }, 30);
      return;
    }
    if (loading) return;
    loading = true;
    const sub = $('satSubView');
    if (sub) sub.innerHTML = '<div class="card-surface p-8 text-center text-sm text-slate-500">正在加载 QLD + GDE v2.0 审计数据集（约 340KB，仅首次）…</div>';
    fetch(DATA_URL, { cache: 'no-cache' })
      .then(r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
      .then(json => {
        DATA = json;
        rebuildDerived();
        if (lastSnapshot) applySnapshotFallback(lastSnapshot);
        renderAll();
        refreshLiveMarket(false);
      })
      .catch(err => {
        loading = false;
        if (sub) sub.innerHTML = `<div class="card-surface p-6 text-sm text-rose-700">加载失败（${esc(err.message)}）。请确认 <code>data/satellite_v2.json</code> 可访问后重试。</div>`;
      });
  };
})();
