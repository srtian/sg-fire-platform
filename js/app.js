// UI: monthly tracker, plan, stress test, rebalance, market, navigation
// Classic script (no modules/build step): top-level declarations are shared across js/*.js in load order.

// ==================== 3. EXPECTED TRAJECTORY & MONTHLY LOGS ====================
function monthDiff(ymStart, ymEnd) {
  const [y1, m1] = ymStart.split('-').map(Number);
  const [y2, m2] = ymEnd.split('-').map(Number);
  return (y2 - y1) * 12 + (m2 - m1);
}

function addMonths(ym, offset) {
  const [y, m] = ym.split('-').map(Number);
  const total = y * 12 + (m - 1) + offset;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  return `${ny}-${String(nm).padStart(2, '0')}`;
}

function expectedLiquidAtMonth(ym, rateYr = TRAJ_MEDIAN_RATE) {
  const m = Math.max(0, monthDiff('2026-12', ym));
  const rMo = Math.pow(1 + rateYr, 1 / 12) - 1;
  const pmt = 137500 / 12;
  let val = 970000;
  for (let i = 0; i < m; i++) val = val * (1 + rMo) + pmt;
  return Math.round(val);
}

const LOG_STORAGE_KEY = 'sg_fire_v70_monthly_logs_v1';
const LEGACY_LOG_KEY = 'sg_fire_v51_monthly_logs_v1';
const DEFAULT_LOGS = [
  { month: '2026-12', nonSrs: 890000, srs: 80000, cpf: 30000, saved: 0, cnDays: 0, action: '初始基线盘点', note: 'v7.0 起步基线：非 SRS 89 万 + SRS 8 万 + CPF 3 万' }
];

let monthlyLogs = [];
let currentG5Target = 1900000;
let trajectoryChart = null;

function showToast(msg) {
  const el = document.getElementById('toastBanner');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(el._timer);
  el._timer = setTimeout(() => el.classList.add('hidden'), 2800);
}

function normalizeLogItem(r) {
  const nonSrs = r.nonSrs !== undefined ? Number(r.nonSrs) : Math.round((Number(r.liquid) || 0) * 0.9175);
  const srs = r.srs !== undefined ? Number(r.srs) : Math.max(0, (Number(r.liquid) || 0) - nonSrs);
  return {
    month: r.month,
    nonSrs: Math.max(0, nonSrs),
    srs: Math.max(0, srs),
    cpf: Math.max(0, Number(r.cpf) || 0),
    saved: Number(r.saved) || 0,
    cnDays: Math.max(0, Number(r.cnDays) || 0),
    action: r.action || '盘点记账',
    note: r.note || ''
  };
}

function loadMonthlyLogs() {
  try {
    const raw = localStorage.getItem(LOG_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        monthlyLogs = parsed.map(normalizeLogItem);
        return;
      }
    }
    const leg = localStorage.getItem(LEGACY_LOG_KEY);
    if (leg) {
      const parsed = JSON.parse(leg);
      if (Array.isArray(parsed) && parsed.length > 0) {
        monthlyLogs = parsed.map(normalizeLogItem);
        saveMonthlyLogs();
        return;
      }
    }
  } catch (e) {}
  monthlyLogs = JSON.parse(JSON.stringify(DEFAULT_LOGS));
}

function saveMonthlyLogs() {
  try { localStorage.setItem(LOG_STORAGE_KEY, JSON.stringify(monthlyLogs)); } catch (e) {}
  if (typeof markLocalVaultDirty === 'function') markLocalVaultDirty();
}

function renderMonthlyDashboard() {
  monthlyLogs.sort((a, b) => a.month.localeCompare(b.month));
  const latest = monthlyLogs[monthlyLogs.length - 1] || DEFAULT_LOGS[0];
  const latestTotal = latest.nonSrs + latest.srs;
  const expNow = expectedLiquidAtMonth(latest.month, TRAJ_MEDIAN_RATE);
  const gap = latestTotal - expNow;
  const gapPct = expNow > 0 ? (gap / expNow) * 100 : 0;

  document.getElementById('mKpiActual').textContent = `S$${(latestTotal / 10000).toFixed(1)}万`;
  const badge = document.getElementById('mKpiGapBadge');
  if (Math.abs(gap) < 1500) {
    badge.className = 'text-xs font-semibold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700';
    badge.textContent = '贴合预期';
  } else if (gap > 0) {
    badge.className = 'text-xs font-semibold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 num';
    badge.textContent = `领先 +S$${(gap / 10000).toFixed(1)}万 (${gapPct.toFixed(1)}%)`;
  } else {
    badge.className = 'text-xs font-semibold px-2 py-0.5 rounded-full bg-rose-100 text-rose-700 num';
    badge.textContent = `落后 S$${(gap / 10000).toFixed(1)}万 (${gapPct.toFixed(1)}%)`;
  }
  document.getElementById('mKpiActualSub').textContent = `非 SRS S$${(latest.nonSrs / 10000).toFixed(1)}万 · SRS S$${(latest.srs / 10000).toFixed(1)}万 · 含 CPF S$${((latestTotal + latest.cpf) / 10000).toFixed(1)}万`;

  const g5Pct = Math.min(100, (latestTotal / currentG5Target) * 100);
  const g5Rem = Math.max(0, currentG5Target - latestTotal);
  document.getElementById('mKpiG5Pct').textContent = `${g5Pct.toFixed(1)}%`;
  document.getElementById('mKpiG5Rem').textContent = g5Rem > 0 ? `还差 S$${(g5Rem / 10000).toFixed(1)}万` : '已达 G5 自由线！';
  document.getElementById('mKpiG5Bar').style.width = `${g5Pct}%`;

  const monthsElapsed = Math.max(0, monthDiff('2026-12', latest.month));
  const estAge = 30 + Math.floor(monthsElapsed / 12);
  const L_real = getCpfLifePV(estAge, 47487, false) / Math.pow(1.0215, Math.max(0, 35 - estAge));
  const aFac = calcAnnuityFactor(0.01, Math.max(10, 100 - estAge));
  let arvaNow = (latestTotal + 0.85 * L_real) / aFac;
  if (estAge < 63 && latest.srs > 0) {
    const aSrs = calcAnnuityFactor(0.01, Math.max(1, 63 - estAge));
    arvaNow = Math.min(arvaNow, (1.05 * latest.nonSrs) / aSrs);
  }
  document.getElementById('mKpiArvaNow').textContent = `S$${(arvaNow / 10000).toFixed(2)}万`;
  const arvaAtG5 = (currentG5Target + 0.85 * (getCpfLifePV(35, 47487, false) / Math.pow(1.0215, 5))) / calcAnnuityFactor(0.01, 65);
  document.getElementById('mKpiArvaSub').textContent = `35 岁达 S$${(currentG5Target / 10000).toFixed(0)}万 + OA→SA 起步 S$${(arvaAtG5 / 10000).toFixed(2)}万/年`;

  const latestYear = latest.month.slice(0, 4);
  const yearCnDays = monthlyLogs.filter(r => r.month.startsWith(latestYear)).reduce((s, r) => s + r.cnDays, 0);
  const yearSaved = monthlyLogs.filter(r => r.month.startsWith(latestYear)).reduce((s, r) => s + r.saved, 0);
  document.getElementById('mKpiCnDays').textContent = `${yearCnDays} 天`;
  const cnBadge = document.getElementById('mKpiCnBadge');
  if (yearCnDays >= 160) {
    cnBadge.className = 'text-xs font-semibold px-2 py-0.5 rounded-full bg-rose-100 text-rose-700';
    cnBadge.textContent = '逼近 183 天红线！';
  } else if (yearCnDays >= 120) {
    cnBadge.className = 'text-xs font-semibold px-2 py-0.5 rounded-full bg-amber-100 text-amber-800';
    cnBadge.textContent = '已达 4 个月计划';
  } else {
    cnBadge.className = 'text-xs font-semibold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700';
    cnBadge.textContent = `${latestYear} 年 <183 天安全`;
  }
  document.getElementById('mKpiSaveSub').textContent = `${latestYear} 年累计净投入 S$${(yearSaved / 10000).toFixed(2)}万 · 年目标 13.75万`;

  const tbody = document.getElementById('monthlyLogTableBody');
  tbody.innerHTML = [...monthlyLogs].reverse().map(r => {
    const tot = r.nonSrs + r.srs;
    const exp = expectedLiquidAtMonth(r.month, TRAJ_MEDIAN_RATE);
    const diff = tot - exp;
    const diffCls = diff > 1500 ? 'text-emerald-700 font-bold' : (diff < -1500 ? 'text-rose-600 font-bold' : 'text-slate-500');
    const diffStr = `${diff >= 0 ? '+' : ''}${(diff / 10000).toFixed(2)}万`;
    return `
      <tr class="hover:bg-slate-50">
        <td class="px-3 py-2.5 font-bold text-slate-900 whitespace-nowrap num">${r.month}</td>
        <td class="px-3 py-2.5 text-right whitespace-nowrap num">
          <div class="font-bold text-slate-900">S$${(tot / 10000).toFixed(2)}万</div>
          <div class="text-[10px] text-slate-400">${(r.nonSrs / 10000).toFixed(1)}万 / ${(r.srs / 10000).toFixed(1)}万</div>
        </td>
        <td class="px-3 py-2.5 text-right text-slate-500 whitespace-nowrap num">S$${(exp / 10000).toFixed(2)}万</td>
        <td class="px-3 py-2.5 text-right whitespace-nowrap num ${diffCls}">${diffStr}</td>
        <td class="px-3 py-2.5 text-slate-600">
          <span class="inline-block px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 font-semibold mr-1">${r.action}</span>
          <span>${r.note || '—'}</span>
          ${r.cnDays > 0 ? `<span class="ml-1 text-[11px] text-amber-700">(在华 ${r.cnDays} 天)</span>` : ''}
        </td>
        <td class="px-3 py-2.5 text-center">
          <button type="button" data-del-month="${r.month}" class="text-slate-400 hover:text-rose-600 font-bold px-1.5 py-0.5 rounded" aria-label="删除记录">×</button>
        </td>
      </tr>
    `;
  }).join('');

  tbody.querySelectorAll('[data-del-month]').forEach(btn => {
    btn.addEventListener('click', () => {
      if (monthlyLogs.length <= 1) { showToast('至少保留 1 条初始基线记录'); return; }
      monthlyLogs = monthlyLogs.filter(item => item.month !== btn.dataset.delMonth);
      saveMonthlyLogs();
      renderMonthlyDashboard();
      showToast(`已删除 ${btn.dataset.delMonth} 记录`);
    });
  });

  renderTrajectoryChart();
  if (typeof applyPrivacyMask === 'function' && typeof privacyMasked !== 'undefined') {
    applyPrivacyMask(privacyMasked);
  }
}

function renderTrajectoryChart() {
  const labels = [];
  const expV7 = [];
  const expV6 = [];
  const g5Line = [];
  const actualMap = {};
  monthlyLogs.forEach(r => { actualMap[r.month] = Number(((r.nonSrs + r.srs) / 10000).toFixed(2)); });

  const actualData = [];
  for (let i = 0; i <= 60; i++) {
    const ym = addMonths('2026-12', i);
    labels.push(ym);
    expV7.push(Number((expectedLiquidAtMonth(ym, TRAJ_MEDIAN_RATE) / 10000).toFixed(2)));
    expV6.push(Number((expectedLiquidAtMonth(ym, TRAJ_ARITH_RATE) / 10000).toFixed(2)));
    g5Line.push(Number((currentG5Target / 10000).toFixed(1)));
    actualData.push(actualMap[ym] !== undefined ? actualMap[ym] : null);
  }

  if (!trajectoryChart) {
    const ctx = document.getElementById('trajectoryChart').getContext('2d');
    trajectoryChart = new Chart(ctx, {
      type: 'line',
      data: {
        labels,
        datasets: [
          { label: '中位预期轨迹（实际 3.6%/年）', data: expV7, borderColor: '#059669', borderDash: [5, 4], borderWidth: 2, pointRadius: 0, tension: 0.25 },
          { label: '乐观轨迹（算术均值 4.35%/年）', data: expV6, borderColor: '#94a3b8', borderDash: [3, 3], borderWidth: 1.5, pointRadius: 0, tension: 0.25 },
          { label: '实际流动总池 (万 SGD)', data: actualData, borderColor: '#0f172a', backgroundColor: '#0f172a', borderWidth: 2.5, pointRadius: 4, spanGaps: true, tension: 0.2 },
          { label: '35 岁 G5 达标线', data: g5Line, borderColor: '#d97706', borderDash: [2, 3], borderWidth: 1.5, pointRadius: 0 }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: { legend: { position: 'bottom', labels: { boxWidth: 12, font: { size: 11 } } } },
        scales: {
          y: { beginAtZero: false, min: 90, grid: { color: '#f1f5f9' }, ticks: { callback: v => 'S$' + v + '万', font: { size: 11 } } },
          x: { grid: { display: false }, ticks: { maxTicksLimit: 10, font: { size: 11 } } }
        }
      }
    });
  } else {
    trajectoryChart.data.datasets[2].data = actualData;
    trajectoryChart.data.datasets[3].data = g5Line;
    trajectoryChart.update();
  }
}

// ==================== 4. OVERVIEW & 3-GEN CHARTS ====================
let currentOverviewStrategy = 'v70_rec';
let worldCeChart = null;
let leverRankChart = null;

function renderOverviewKPIs() {
  const s = STRATEGIES[currentOverviewStrategy];
  document.getElementById('kpiUipCe').textContent = s.uipCe;
  document.getElementById('kpiPuCe').textContent = s.puCe;
  document.getElementById('kpiCeSub').textContent = s.ceSub;
  document.getElementById('kpiDualCe').textContent = s.dualCe;
  document.getElementById('kpiDualDepl').textContent = s.dualDepl;
  document.getElementById('kpiDualSub').textContent = s.dualSub;
  document.getElementById('kpiWorstDrop').textContent = s.worstDrop;
  document.getElementById('kpiDropBadge').textContent = s.dropBadge;
  document.getElementById('kpiDropSub').textContent = s.dropSub;
  document.getElementById('kpiWealth85').textContent = s.w85Med;
  document.getElementById('kpiWealthDelta').textContent = s.wDelta;
  document.getElementById('kpiWealthSub').textContent = s.wSub;

  document.querySelectorAll('.strat-btn').forEach(btn => {
    const isActive = btn.dataset.strategy === currentOverviewStrategy;
    btn.classList.toggle('bg-emerald-600', isActive);
    btn.classList.toggle('text-white', isActive);
    btn.classList.toggle('bg-slate-700/70', !isActive);
    btn.classList.toggle('text-slate-200', !isActive);
  });
}

function initOverviewCharts() {
  const ctx1 = document.getElementById('worldCeChart').getContext('2d');
  worldCeChart = new Chart(ctx1, {
    type: 'bar',
    data: {
      labels: WORLD_CE_SERIES.labels,
      datasets: [
        { label: 'v5.1 推荐版 (无 ERS)', data: WORLD_CE_SERIES.v51, backgroundColor: '#94a3b8', borderRadius: 5 },
        { label: 'v6.0 原版 (40股+34债)', data: WORLD_CE_SERIES.v60, backgroundColor: '#f59e0b', borderRadius: 5 },
        { label: 'v7.0 终极版 (50→65股+垫)', data: WORLD_CE_SERIES.v70, backgroundColor: '#059669', borderRadius: 5 }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { position: 'bottom', labels: { boxWidth: 11, font: { size: 11 } } } },
      scales: {
        y: { beginAtZero: false, min: 3.6, max: 5.3, grid: { color: '#f1f5f9' }, ticks: { callback: v => v.toFixed(1) + '万', font: { size: 11 } } },
        x: { grid: { display: false }, ticks: { font: { size: 10 } } }
      }
    }
  });

  const ctx2 = document.getElementById('leverRankChart').getContext('2d');
  leverRankChart = new Chart(ctx2, {
    type: 'bar',
    data: {
      labels: LEVER_RANKING.map(l => l.name),
      datasets: [
        {
          label: '参数不确定世界 ΔCE (新元/年)',
          data: LEVER_RANKING.map(l => l.pu),
          backgroundColor: LEVER_RANKING.map(l => l.pu >= 0 ? '#059669' : '#e11d48'),
          borderRadius: 4
        },
        {
          label: '滞胀+债汇双杀 ΔCE (新元/年)',
          data: LEVER_RANKING.map(l => l.dual),
          backgroundColor: LEVER_RANKING.map(l => l.dual >= 0 ? '#34d399' : '#fda4af'),
          borderRadius: 4
        }
      ]
    },
    options: {
      indexAxis: 'y',
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { position: 'bottom', labels: { boxWidth: 11, font: { size: 11 } } } },
      scales: {
        x: { grid: { color: '#f1f5f9' }, ticks: { callback: v => (v >= 0 ? '+' : '') + (v / 1000).toFixed(1) + 'k', font: { size: 10 } } },
        y: { grid: { display: false }, ticks: { font: { size: 10 } } }
      }
    }
  });

  document.getElementById('extremePathsBody').innerHTML = EXTREME_PATHS.map(p => `
    <tr class="hover:bg-slate-50">
      <td class="px-4 py-2.5 font-bold text-slate-900">${p.label}</td>
      <td class="px-4 py-2.5 text-center text-slate-600 num">${p.v51}</td>
      <td class="px-4 py-2.5 text-center text-amber-800 num">${p.v60}</td>
      <td class="px-4 py-2.5 text-center font-bold text-emerald-800 bg-emerald-50/40 num">${p.v70}</td>
    </tr>
  `).join('');

  const colorMap = {
    emerald: 'bg-emerald-50 text-emerald-800 border-emerald-200',
    rose: 'bg-rose-50 text-rose-700 border-rose-200',
    amber: 'bg-amber-50 text-amber-800 border-amber-200',
    slate: 'bg-slate-100 text-slate-700 border-slate-200'
  };
  document.getElementById('auditCardsContainer').innerHTML = AUDIT_ITEMS.map(item => `
    <div class="p-3.5 rounded-xl border border-slate-200 bg-slate-50/60">
      <span class="inline-block px-2 py-0.5 rounded-md text-[10px] font-bold border ${colorMap[item.color]} mb-2">${item.tag}</span>
      <h4 class="text-xs font-bold text-slate-900 mb-1">${item.title}</h4>
      <p class="text-[11px] text-slate-600 leading-relaxed">${item.desc}</p>
    </div>
  `).join('');
}

let sandboxFanChart = null;

const SB_ALLOC_PRESETS = {
  v70: { label: 'v7.0', eq35: 0.50, eq50: 0.65, b35: 0.12, gold: 0.15, scv: 0.30, ter0: 0.0014, cap: 55000, floor: 30000, rule: 'arva' },
  v71: { label: 'v7.1 增强', eq35: 0.50, eq50: 0.65, b35: 0.12, gold: 0.15, scv: 0.40, ter0: 0.0007, cap: 60000, floor: 30000, rule: 'arva' },
  v72: { label: 'v7.2 弹性', eq35: 0.50, eq50: 0.65, b35: 0.12, gold: 0.15, scv: 0.40, ter0: 0.0007, cap: 70000, floor: 25000, rule: 'arva' }
};

const SB_RULE_NOTE = {
  arva: 'ARVA：每年 1 月按上年末资产（含 CPF LIFE 现值）定预算，±8% 平滑。',
  arva_asym: 'ARVA 快降：上调仍限 +8%，下调最多 −15%，坏年份更快压到地板。',
  arva_gate: 'ARVA + 亏损年减旅行：上年组合亏损时，当年在 ARVA 预算上再减 10%（不累积）。',
  ret1: '上年总收益法：今年可花 = 上年组合实际（扣通胀）收益 + CPF/兼职收入，夹在地板与上限之间。',
  ret3: '近 3 年平均收益法：同上，但用最近 3 年实际收益的平均值。',
  yield: '股息利息法：只花分红与利息（股 ~1.9%、债 ~4%、新币现金利息），本金不动。'
};

const SB_MATRIX_ROWS = [
  { cit: 'sc', alloc: 'v70', extra: 0 },
  { cit: 'sc', alloc: 'v71', extra: 0 },
  { cit: 'sc', alloc: 'v72', extra: 0 },
  { cit: 'pr_cntax', alloc: 'v70', extra: 0 },
  { cit: 'pr_cntax', alloc: 'v72', extra: 0 },
  { cit: 'pr_cntax', alloc: 'v72', extra: 1 },
  { cit: 'pr_lost', alloc: 'v70', extra: 0 },
  { cit: 'pr_lost', alloc: 'v72', extra: 0 },
  { cit: 'pr_lost', alloc: 'v72', extra: 2 }
];

function readSandboxParams() {
  const eq35 = Number(document.getElementById('sbEq35').value) / 100;
  const eq50 = Number(document.getElementById('sbEq50').value) / 100;
  let b35 = Number(document.getElementById('sbBond35').value) / 100;
  const gold = Number(document.getElementById('sbGold').value) / 100;
  if (eq35 + b35 + gold > 0.96) {
    b35 = Math.max(0, 0.96 - eq35 - gold);
    document.getElementById('sbBond35').value = Math.round(b35 * 100);
  }
  return {
    eq35, eq50, b35, gold,
    cap: Number(document.getElementById('sbCap').value),
    scv: Number(document.getElementById('sbScv').value) / 100,
    ter0: document.getElementById('sbWebnToggle').checked ? 0.0007 : 0.0014,
    wKey: document.getElementById('sbWorld').value,
    hdbMode: document.getElementById('sbHdb').value,
    extraWork: Number(document.getElementById('sbExtraWork').value),
    partTime: Number(document.getElementById('sbPartTime').value),
    useCpf: document.getElementById('sbCpfToggle').checked,
    useOaSa: document.getElementById('sbOaSaToggle').checked,
    useSmooth: document.getElementById('sbSmoothToggle').checked,
    useBreaker: document.getElementById('sbBreakerToggle').checked,
    isUnemp: document.getElementById('sbUnempToggle').checked,
    citizen: document.getElementById('sbCitizen').value,
    prLostAge: Number(document.getElementById('sbPrLostAge').value),
    arvaR: Number(document.getElementById('sbArvaR').value),
    floor: Number(document.getElementById('sbFloor').value),
    rule: document.getElementById('sbRule').value,
    muAdj: (document.getElementById('sbMacroToggle') || {}).checked && typeof macroCalibration === 'function' ? macroCalibration().muAdj : null,
    cutPct: document.getElementById('sbRule').value === 'arva_gate' ? 0.10 : 0.15
  };
}

function citizenNoteText(P) {
  if (P.citizen === 'pr_sg') return '未入籍、但每年在新加坡住满 183 天并以新加坡为主住所：中新税收协定的加比规则通常判你为新加坡居民，财务结果与基准相同。代价是无法真正旅居；单身 PR 不能买组屋（已自动改为不买）；REP 仍需定期续签。';
  if (P.citizen === 'pr_cntax') return `未入籍且旅居、不再是新加坡税务居民：持中国身份证/户籍会被推定为“在中国境内有住所”，按 ${Math.round(P.cnTax * 100)}% 对新币安全垫利息与每次提款中的已实现收益计税（FIRE 时成本基础假设为市值的 85%）。单身 PR 不能买组屋（已自动改为不买）。`;
  if (P.citizen === 'pr_lost') return `PR 于 ${Math.max(P.prLostAge, 35 + P.extraWork)} 岁因 REP 未续签失效：假设 CPF 余额一次性提取并入流动池；失去 CPF LIFE 年金与 MediShield Life（每年预算中 S$3,000 改付国际医疗险，可在代码中调整）；同时按中国税务居民计税。偏乐观之处：REP 过期是否等同“放弃 PR”从而可全额提 CPF 尚待确认；SRS 仍按 63 岁解锁，实际可能要等满 10 年非 PR 才能免罚提取。`;
  return '已入籍（基准）：35 岁后可按单身公民购买转售组屋；注销户籍后，中国税务居民身份按 183 天 / 6 年规则判定。';
}

function runBrowserSandbox() {
  const P = readSandboxParams();
  const sgd35 = Math.max(0.04, 1 - P.eq35 - P.b35 - P.gold);

  document.getElementById('sbEq35Lbl').textContent = Math.round(P.eq35 * 100) + '%';
  document.getElementById('sbEq50Lbl').textContent = Math.round(P.eq50 * 100) + '%';
  document.getElementById('sbBond35Lbl').textContent = Math.round(P.b35 * 100) + '%';
  document.getElementById('sbGoldLbl').textContent = Math.round(P.gold * 100) + '%';
  document.getElementById('sbScvLbl').textContent = Math.round(P.scv * 100) + '%';
  document.getElementById('sbSgdAutoLbl').textContent = Math.round(sgd35 * 100) + '%';
  document.getElementById('sbCapLbl').textContent = `S$${(P.cap / 10000).toFixed(2).replace(/\.?0+$/, '')}万`;
  document.getElementById('sbCushionYears').textContent = ((sgd35 * 1900000) / 46000).toFixed(1) + ' 年';
  document.getElementById('sbFloorLbl').textContent = `S$${(P.floor / 10000).toFixed(2).replace(/\.?0+$/, '')}万`;
  document.getElementById('sbRuleNote').textContent = SB_RULE_NOTE[P.rule] || '';

  const isPR = P.citizen !== 'sc';
  const hdbSel = document.getElementById('sbHdb');
  hdbSel.disabled = isPR;
  hdbSel.classList.toggle('opacity-50', isPR);
  const lostSel = document.getElementById('sbPrLostAge');
  lostSel.disabled = P.citizen !== 'pr_lost';
  lostSel.classList.toggle('opacity-50', P.citizen !== 'pr_lost');
  const noteEl = document.getElementById('sbCitizenNote');
  noteEl.textContent = citizenNoteText(P);
  noteEl.className = `text-[11px] leading-relaxed rounded-lg px-3 py-2 border ${isPR ? 'bg-amber-50 border-amber-200 text-amber-900' : 'bg-slate-50 border-slate-200 text-slate-600'}`;

  const r = simulateSandbox(P);
  const refV6 = { UIP_Base: 47937, Stagfl_Dual: 40358, v6_Stress: 43274, Param_Unc: 47513 }[P.wKey];
  const deltaV6 = Math.round(r.ce - refV6);

  document.getElementById('sbOutCe').textContent = `S$${(r.ce / 10000).toFixed(2)}万`;
  const dEl = document.getElementById('sbOutCeDelta');
  dEl.textContent = `${deltaV6 >= 0 ? '+' : ''}${deltaV6.toLocaleString()} vs v6.0`;
  dEl.className = `text-[11px] font-bold num ${deltaV6 >= 0 ? 'text-emerald-700' : 'text-rose-600'}`;
  document.getElementById('sbOutDepl').textContent = `${r.deplPct.toFixed(1)}%`;
  document.getElementById('sbOutW85').textContent = `S$${(r.medW85 / 10000).toFixed(1)}万`;
  document.getElementById('sbOutC85').textContent = `S$${(r.p10C85 / 10000).toFixed(2)}万`;
  document.getElementById('sbOutYoy').textContent = `${r.p10Yoy.toFixed(1)}%`;
  document.getElementById('sbOutTax').textContent = r.avgTaxPerYr > 0 ? `S$${Math.round(r.avgTaxPerYr).toLocaleString()}` : '—';
  document.getElementById('sbOutCePooled').textContent = `S$${(r.cePooled / 10000).toFixed(2)}万`;
  document.getElementById('sbOutAvgC').textContent = `S$${(r.avgC / 10000).toFixed(2)}万`;
  document.getElementById('sbOutFloorPct').textContent = `${r.floorPct.toFixed(0)}%`;

  const yMax = Math.max(6.8, Math.ceil((P.cap / 10000 + 0.6) * 2) / 2);
  const agesPlot = Array.from({ length: 61 }, (_, i) => 35 + i);
  const labels = agesPlot.map(a => a + '岁');
  if (!sandboxFanChart) {
    const ctx = document.getElementById('sandboxFanChart').getContext('2d');
    sandboxFanChart = new Chart(ctx, {
      type: 'line',
      data: {
        labels,
        datasets: [
          { label: 'P90 消费 (万/年)', data: r.p90S, borderColor: '#10b981', borderDash: [4, 3], borderWidth: 1.5, pointRadius: 0, yAxisID: 'y' },
          { label: 'P50 中位消费 (万/年)', data: r.p50S, borderColor: '#059669', borderWidth: 2.5, pointRadius: 0, yAxisID: 'y' },
          { label: 'P10 较差消费 (万/年)', data: r.p10S, borderColor: '#e11d48', borderWidth: 2, pointRadius: 0, yAxisID: 'y' },
          { label: '流动资产中位数 (右轴/万)', data: r.w50S, borderColor: '#0f172a', backgroundColor: 'rgba(15,23,42,0.06)', borderDash: [2, 2], borderWidth: 1.5, fill: true, pointRadius: 0, yAxisID: 'y1' }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: { legend: { position: 'bottom', labels: { boxWidth: 11, font: { size: 10 } } } },
        scales: {
          y: { position: 'left', min: 1.5, max: yMax, grid: { color: '#f1f5f9' }, ticks: { callback: v => v + '万', font: { size: 10 } } },
          y1: { position: 'right', min: 0, grid: { drawOnChartArea: false }, ticks: { callback: v => v + '万', font: { size: 10 } } },
          x: { grid: { display: false }, ticks: { maxTicksLimit: 12, font: { size: 10 } } }
        }
      }
    });
  } else {
    sandboxFanChart.data.datasets[0].data = r.p90S;
    sandboxFanChart.data.datasets[1].data = r.p50S;
    sandboxFanChart.data.datasets[2].data = r.p10S;
    sandboxFanChart.data.datasets[3].data = r.w50S;
    sandboxFanChart.options.scales.y.max = yMax;
    sandboxFanChart.update();
  }
}

let sbMatrixDone = false;
function renderCitizenMatrix() {
  const body = document.getElementById('sbMatrixBody');
  if (!body) return;
  const worlds = ['UIP_Base', 'Stagfl_Dual', 'Param_Unc'];
  const base = {
    hdbMode: 'none', partTime: 0, useCpf: true, useOaSa: true,
    useSmooth: true, useBreaker: true, isUnemp: false, prLostAge: 40, arvaR: 0.01
  };
  const fmtCe = v => (v / 10000).toFixed(2);
  const deplCls = d => d >= 15 ? 'text-rose-600 font-bold' : (d >= 12.5 ? 'text-amber-700 font-semibold' : 'text-slate-500');
  let ref = null;
  const html = SB_MATRIX_ROWS.map(row => {
    const a = SB_ALLOC_PRESETS[row.alloc];
    const P = Object.assign({}, base, a, { citizen: row.cit, extraWork: row.extra });
    const rs = worlds.map(w => simulateSandbox(Object.assign({}, P, { wKey: w })));
    if (!ref) ref = rs[0].ce;
    const d = Math.round(rs[0].ce - ref);
    const meta = SB_CITIZEN_META[row.cit];
    const sub = row.cit === 'pr_lost' ? 'PR 40 岁失效' : meta.short;
    const extra = row.extra ? `<span class="ml-1 px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 text-[10px] font-bold">+多工作 ${row.extra} 年</span>` : '';
    return `<tr class="border-t border-slate-100">
      <td class="py-2 pr-2 font-semibold text-slate-800 whitespace-nowrap">${sub}${extra}</td>
      <td class="py-2 pr-2 whitespace-nowrap"><span class="px-1.5 py-0.5 rounded text-[10px] font-bold ${row.alloc === 'v72' ? 'bg-emerald-50 text-emerald-700' : (row.alloc === 'v71' ? 'bg-indigo-50 text-indigo-700' : 'bg-slate-100 text-slate-700')}">${a.label}</span></td>
      <td class="py-2 pr-2 text-right num font-bold text-slate-900">${fmtCe(rs[0].ce)}<span class="ml-1 text-[10px] ${d >= 0 ? 'text-emerald-700' : 'text-rose-600'}">${d === 0 ? '' : (d > 0 ? '+' : '') + d.toLocaleString()}</span></td>
      <td class="py-2 pr-2 text-right num">${fmtCe(rs[1].ce)} <span class="${deplCls(rs[1].deplPct)}">/ ${rs[1].deplPct.toFixed(1)}%</span></td>
      <td class="py-2 pr-2 text-right num">${fmtCe(rs[2].ce)} <span class="${deplCls(rs[2].deplPct)}">/ ${rs[2].deplPct.toFixed(1)}%</span></td>
      <td class="py-2 pr-2 text-right num">${(rs[0].medW85 / 10000).toFixed(0)}</td>
      <td class="py-2 text-right num">${rs[0].avgTaxPerYr > 0 ? Math.round(rs[0].avgTaxPerYr).toLocaleString() : '—'}</td>
    </tr>`;
  }).join('');
  body.innerHTML = html;
  sbMatrixDone = true;
}

function applySandboxPreset(p) {
  document.getElementById('sbEq35').value = Math.round(p.eq35 * 100);
  document.getElementById('sbEq50').value = Math.round(p.eq50 * 100);
  document.getElementById('sbBond35').value = Math.round(p.b35 * 100);
  document.getElementById('sbGold').value = Math.round(p.gold * 100);
  document.getElementById('sbScv').value = Math.round(p.scv * 100);
  document.getElementById('sbWebnToggle').checked = p.ter0 < 0.001;
  document.getElementById('sbCap').value = p.cap;
  document.getElementById('sbFloor').value = p.floor;
  document.getElementById('sbRule').value = p.rule;
  document.getElementById('sbArvaR').value = '0.01';
}

// ==================== 6. GLIDEPATH VIEW ====================
let currentGlidepathMode = 'myplan';
let glideAreaChart = null;
let glideDonutChart = null;

function updateGlidepathView() {
  const age = parseInt(document.getElementById('ageSlider').value, 10) || 30;
  const weights = getWeightsForAge(age, currentGlidepathMode);
  const info = getStageInfo(age, currentGlidepathMode);
  const offshoreEq = weights[0] + weights[1];
  const wholeEq = offshoreEq * info.wholeRatio;

  document.getElementById('sliderAgeLabel').textContent = `${age} 岁`;
  document.getElementById('sliderYearLabel').textContent = `${2026 + (age - 30)} 年`;
  document.getElementById('sliderStageBadge').textContent = info.badge;
  document.getElementById('sliderOffshoreEq').textContent = `${offshoreEq.toFixed(1)}%`;
  document.getElementById('sliderWholeEq').textContent = `~${wholeEq.toFixed(1)}%`;
  document.getElementById('donutAgeTitle').textContent = `${age} 岁`;
  document.getElementById('stageMemoBox').textContent = info.memo;

  document.getElementById('glidepathWeightsStrip').innerHTML = BUCKET_META.map((b, i) => `
    <div class="p-3 rounded-xl border border-slate-200 bg-slate-50">
      <div class="flex items-center gap-1.5 text-xs font-bold text-slate-800">
        <span class="w-2.5 h-2.5 rounded-full shrink-0" style="background:${b.color}"></span>
        <span class="truncate">${b.name}</span>
      </div>
      <div class="text-xl font-extrabold text-slate-900 mt-1 num">${weights[i].toFixed(1)}%</div>
      <div class="text-[11px] text-slate-500 truncate">${b.sub}</div>
    </div>
  `).join('');

  if (glideDonutChart) {
    glideDonutChart.data.datasets[0].data = weights;
    glideDonutChart.update();
  }
  renderGlidepathAreaChart();
}

function renderGlidepathAreaChart() {
  const ages = [];
  const series = [[], [], [], [], []];
  for (let a = 30; a <= 85; a++) {
    ages.push(a + '岁');
    const w = getWeightsForAge(a, currentGlidepathMode);
    w.forEach((val, idx) => series[idx].push(val));
  }
  if (!glideAreaChart) {
    const ctx = document.getElementById('glidepathAreaChart').getContext('2d');
    glideAreaChart = new Chart(ctx, {
      type: 'line',
      data: {
        labels: ages,
        datasets: BUCKET_META.map((b, idx) => ({
          label: b.name,
          data: series[idx],
          backgroundColor: b.color + 'cc',
          borderColor: b.color,
          borderWidth: 1.5,
          fill: true,
          pointRadius: 0,
          tension: 0.15
        }))
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: { legend: { position: 'bottom', labels: { boxWidth: 11, font: { size: 11 } } } },
        scales: {
          y: { stacked: true, min: 0, max: 100, ticks: { callback: v => v + '%', font: { size: 11 } } },
          x: { grid: { display: false }, ticks: { maxTicksLimit: 10, font: { size: 11 } } }
        }
      }
    });
  } else {
    series.forEach((s, idx) => { glideAreaChart.data.datasets[idx].data = s; });
    glideAreaChart.update();
  }
}

function initGlidepathDonut() {
  const ctx = document.getElementById('glidepathDonutChart').getContext('2d');
  glideDonutChart = new Chart(ctx, {
    type: 'doughnut',
    data: {
      labels: BUCKET_META.map(b => b.name),
      datasets: [{ data: getWeightsForAge(30, currentGlidepathMode), backgroundColor: BUCKET_META.map(b => b.color), borderWidth: 2, borderColor: '#ffffff' }]
    },
    options: { responsive: true, maintainAspectRatio: false, cutout: '62%', plugins: { legend: { display: false } } }
  });
}

// ==================== 7. REBALANCE + ARVA v7.0 CALCULATOR ====================
let lastComputedArva = 30000;

function calculateRebalance() {
  const ageRaw = parseInt(document.getElementById('rbAge').value, 10);
  const age = isNaN(ageRaw) ? 30 : Math.max(30, Math.min(85, ageRaw));
  const mode = document.getElementById('rbStrategy').value;
  const flowType = document.getElementById('rbFlowType').value;
  const flowAmt = Math.max(0, parseFloat(document.getElementById('rbFlowAmount').value) || 0);
  const prevSpend = Math.max(0, parseFloat(document.getElementById('rbPrevSpend').value) || 46000);
  const dd = Math.max(0, parseFloat(document.getElementById('rbDrawdown').value) || 0);
  const srsLockedInput = Math.max(0, parseFloat(document.getElementById('rbSrsLocked').value) || 0);
  const cpfN = Math.max(0, parseFloat(document.getElementById('rbCpfN').value) || 47487);
  const cpfStarted = document.getElementById('rbCpfStarted').checked && age >= 65;
  const lazyMode = document.getElementById('rbLazyMode').checked;

  const vals = [
    Math.max(0, parseFloat(document.getElementById('valCore').value) || 0),
    Math.max(0, parseFloat(document.getElementById('valScv').value) || 0),
    Math.max(0, parseFloat(document.getElementById('valBond').value) || 0),
    Math.max(0, parseFloat(document.getElementById('valCash').value) || 0),
    Math.max(0, parseFloat(document.getElementById('valGold').value) || 0)
  ];

  const totalCurrent = vals.reduce((a, b) => a + b, 0);
  const wSrs = age < 63 ? Math.min(srsLockedInput, totalCurrent) : 0;
  const wLiq = Math.max(0, totalCurrent - wSrs);
  const signedFlow = flowType === 'contribute' ? flowAmt : -Math.min(flowAmt, wLiq);
  const totalPost = Math.max(0, totalCurrent + signedFlow);
  const targetWeights = getWeightsForAge(age, mode);

  // ARVA v7.0
  const L_raw = getCpfLifePV(age, cpfN, cpfStarted);
  const lDisc = mode === 'v60_orig' ? 1.0 : (mode === 'v51_rec' ? 0.75 : 0.85);
  const aFac = calcAnnuityFactor(0.01, Math.max(1, 100 - age));
  let arva = (totalCurrent + lDisc * L_raw) / aFac;

  let bridgeCap = null;
  if (age < 63 && wSrs > 0) {
    const aSrs = calcAnnuityFactor(0.01, Math.max(1, 63 - age));
    bridgeCap = (1.05 * wLiq) / aSrs;
    arva = Math.min(arva, bridgeCap);
  }
  if (mode !== 'v60_orig' && prevSpend > 0 && age >= 35) {
    arva = Math.max(prevSpend * 0.92, Math.min(prevSpend * 1.08, arva));
  }
  const myP = getMyPlan();
  const maxCap = mode === 'myplan' ? myP.cap : ((mode === 'v70_rec' || mode === 'v51_rec') ? 55000 : 50000);
  const floorS = mode === 'myplan' ? myP.floor : 30000;
  arva = Math.max(floorS, Math.min(maxCap, arva));
  lastComputedArva = Math.round(arva / 100) * 100;

  const cpfCurrIncome = cpfStarted ? cpfN : 0;
  const drawFromNonSrs = Math.max(0, lastComputedArva - cpfCurrIncome);

  document.getElementById('arvaSuggestedVal').textContent = `S$${lastComputedArva.toLocaleString()} / 抽 S$${drawFromNonSrs.toLocaleString()}`;
  document.getElementById('arvaFormulaDetail').textContent =
    `非SRS流动池 W_liq=S$${(wLiq/10000).toFixed(1)}万 · SRS锁仓 S$${(wSrs/10000).toFixed(1)}万 · L×${lDisc}=S$${((lDisc*L_raw)/10000).toFixed(1)}万 · ä=${aFac.toFixed(1)}` +
    (bridgeCap ? ` · 63岁桥接上限 S$${(bridgeCap/10000).toFixed(2)}万` : '');

  const cashYears = lastComputedArva > 0 ? vals[3] / lastComputedArva : 0;
  const tier1Rec = Math.min(vals[3], Math.round(lastComputedArva * 2.8));
  const tier2Ssb = Math.max(0, Math.min(200000, vals[3] - tier1Rec));
  document.getElementById('arvaCushionDetail').textContent =
    `新币安全垫覆盖：${cashYears.toFixed(1)} 年开支（建议 Tier-1 现金/T-bill S$${(tier1Rec/10000).toFixed(1)}万 + Tier-2 SSB S$${(tier2Ssb/10000).toFixed(1)}万）`;

  // Guardrail Banner
  const banner = document.getElementById('guardrailBanner');
  const gTitle = document.getElementById('guardrailTitle');
  const gDesc = document.getElementById('guardrailDesc');
  banner.className = 'rounded-xl p-3.5 border flex items-start gap-3';
  if (dd >= 15) {
    banner.classList.add('bg-rose-50', 'border-rose-200', 'text-rose-900');
    gTitle.textContent = `触发 15% 熊市熔断（回撤 ${dd}% ≥ 15%）：`;
    gDesc.textContent = '严禁卖出一股股票！提取 100% 从新币安全垫（Tier-1 现金/SSB）→ 超配美债 → 黄金依次抽取。';
  } else if (dd >= 10) {
    banner.classList.add('bg-amber-50', 'border-amber-200', 'text-amber-900');
    gTitle.textContent = `回撤预警（${dd}%）：`;
    gDesc.textContent = '优先消耗安全垫与超配债券，避免在下跌前夕卖出股票；触及 15% 将自动停卖股。';
  } else {
    banner.classList.add('bg-emerald-50', 'border-emerald-200', 'text-emerald-900');
    gTitle.textContent = `市场常态（回撤 ${dd}%）：`;
    gDesc.textContent = lazyMode
      ? '±5pp 懒人纪律生效中：若各资产偏离均在 ±5pp 内，仅用新增资金补欠配 / 仅从超配资产提款，零无效换手。'
      : '主动再平衡模式：直接按目标占比精确拉回全部 5 类积木。';
  }

  // Compute actions respecting lazy ±5pp mode & 15% circuit breaker
  const curPcts = vals.map(v => (totalCurrent > 0 ? (v / totalCurrent) * 100 : 0));
  const anyBreached = totalCurrent > 0 && curPcts.some((cp, i) => Math.abs(cp - targetWeights[i]) >= 5);
  let actions = [0, 0, 0, 0, 0];

  if (flowType === 'withdraw' && dd >= 15 && flowAmt > 0) {
    let rem = Math.min(flowAmt, wLiq);
    for (const idx of [3, 2, 4, 0, 1]) {
      const tk = Math.min(rem, vals[idx]);
      actions[idx] = -tk;
      rem -= tk;
    }
  } else if (!lazyMode || anyBreached || flowAmt === 0) {
    actions = vals.map((v, i) => totalPost * (targetWeights[i] / 100) - v);
  } else {
    // Lazy mode within ±5pp: route cash flow ONLY in one direction (only buy underweights or only sell overweights)
    const diffs = vals.map((v, i) => totalPost * (targetWeights[i] / 100) - v);
    if (signedFlow >= 0) {
      const posSum = diffs.reduce((s, d) => s + Math.max(0, d), 0);
      actions = posSum > 0 ? diffs.map(d => (Math.max(0, d) / posSum) * signedFlow) : targetWeights.map(w => (w / 100) * signedFlow);
    } else {
      const negSum = diffs.reduce((s, d) => s + Math.max(0, -d), 0);
      actions = negSum > 0 ? diffs.map(d => -(Math.max(0, -d) / negSum) * Math.abs(signedFlow)) : targetWeights.map(w => -(w / 100) * Math.abs(signedFlow));
    }
  }

  document.getElementById('rebalanceTableBody').innerHTML = BUCKET_META.map((b, i) => {
    const curPct = curPcts[i];
    const tgtPct = targetWeights[i];
    const absDev = curPct - tgtPct;
    const triggered = totalCurrent > 0 && Math.abs(absDev) >= 5;
    const act = Math.round(actions[i]);
    let actHtml = '<span class="text-slate-400">持有不动</span>';
    if (act > 100) actHtml = `<span class="text-emerald-700 font-bold num">+买入 S$${act.toLocaleString()}</span>`;
    else if (act < -100) actHtml = `<span class="text-rose-600 font-bold num">-卖出 S$${Math.abs(act).toLocaleString()}</span>`;

    const badgeHtml = triggered
      ? '<span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-800">触发 ±5pp</span>'
      : '<span class="px-2 py-0.5 rounded-full text-[11px] font-medium bg-slate-100 text-slate-600">正常区间</span>';

    return `
      <tr class="hover:bg-slate-50/70">
        <td class="px-4 py-3"><div class="font-bold text-slate-900 text-xs sm:text-sm">${b.name}</div><div class="text-[11px] text-slate-400">${b.sub}</div></td>
        <td class="px-4 py-3 text-right font-medium text-slate-800 num">S$${Math.round(vals[i]).toLocaleString()}</td>
        <td class="px-4 py-3 text-right font-medium text-slate-700 num">${curPct.toFixed(1)}%</td>
        <td class="px-4 py-3 text-right font-bold text-slate-900 num">${tgtPct.toFixed(1)}%</td>
        <td class="px-4 py-3 text-right font-semibold num ${absDev > 0 ? 'text-emerald-700' : (absDev < 0 ? 'text-amber-600' : 'text-slate-500')}">${absDev >= 0 ? '+' : ''}${absDev.toFixed(1)}%</td>
        <td class="px-4 py-3 text-center">${badgeHtml}</td>
        <td class="px-4 py-3 text-right text-xs sm:text-sm">${actHtml}</td>
      </tr>
    `;
  }).join('');

  document.getElementById('rbTotalCurrent').textContent = `S$${Math.round(totalCurrent).toLocaleString()}`;
  document.getElementById('rbTotalPost').textContent = `S$${Math.round(totalPost).toLocaleString()}`;
  document.getElementById('rbSummaryBadge').innerHTML = anyBreached ? '<span class="text-amber-700">存在 ±5pp 偏离</span>' : '<span class="text-emerald-700">权重健康（免无效卖仓）</span>';

  const fxUsd = flowAmt / LIVE_USDSGD;
  const inflSgd = Math.round(6667 * LIVE_USDSGD);
  document.getElementById('rbFxRateBadge').textContent = `USD/SGD = ${LIVE_USDSGD.toFixed(4)}`;
  const fxEl = document.getElementById('fxAdviceText');
  if (flowAmt <= 0) {
    fxEl.textContent = '无新增/提取现金流：仅在存在 ±5pp 触发项时，在 IBKR 内部以美元直接调仓（零换汇损耗）。';
  } else if (fxUsd >= 6667) {
    fxEl.textContent = `本次金额约 US$${Math.round(fxUsd).toLocaleString()}（≥ US$6,667 ≈ S$${inflSgd.toLocaleString()} 拐点）：强烈建议在 IBKR SG 手动换汇（0.002%，最低 US$2），AVGS/XWR 务必使用限价单。`;
  } else {
    fxEl.textContent = `本次金额约 US$${Math.round(fxUsd).toLocaleString()}（< US$6,667 ≈ S$${inflSgd.toLocaleString()} 拐点）：使用 IBKR SG「Cash 账户自动换汇」（0.03% 点差、免 US$2 最低费）最划算；严禁 Margin 账户开启。`;
  }
}

// ==================== 8. ETFS, FX, MACRO & CHECKLIST ====================
let currentEtfCat = 'all';
let selectedEtfTicker = 'VWRA.L';
let etfSearchQuery = '';
let etfDetailChart = null;

function renderMacroCards() {
  document.getElementById('macroCardsGrid').innerHTML = MACRO_DATA.map(m => `
    <div class="p-3.5 rounded-xl border border-slate-200 bg-slate-50/70">
      <div class="flex items-center justify-between gap-1 mb-1">
        <span class="text-[11px] font-semibold text-slate-500 truncate">${m.label}</span>
        <span class="px-1.5 py-0.5 rounded text-[10px] font-bold bg-emerald-100 text-emerald-800 shrink-0">${m.badge}</span>
      </div>
      <div class="text-lg font-extrabold text-slate-900 num">${m.dynamicFx ? LIVE_USDSGD.toFixed(4) : m.val}</div>
      <div class="text-[11px] text-slate-500 mt-1 leading-snug">${m.dynamicFx ? `IBKR 手动换汇拐点 US$6,667（约 S$${Math.round(6667 * LIVE_USDSGD).toLocaleString()}）` : m.note}</div>
    </div>
  `).join('');
}

function getTrendStatus(e) {
  if (e.ma200 === null || e.r1y === null) return { label: '新上市观察', cls: 'bg-slate-100 text-slate-600' };
  const above200 = e.price >= e.ma200;
  const posMom = e.r1y >= 0;
  if (above200 && posMom) return { label: '上升', cls: 'bg-emerald-100 text-emerald-800' };
  if (!above200 && !posMom) return { label: '下降', cls: 'bg-rose-100 text-rose-700' };
  return { label: '混合', cls: 'bg-amber-100 text-amber-800' };
}

function fmtPctCell(v) {
  if (v === null || v === undefined || isNaN(v)) return '<span class="text-slate-400">—</span>';
  const cls = v > 0 ? 'text-emerald-700 font-semibold' : (v < 0 ? 'text-rose-600 font-semibold' : 'text-slate-500');
  return `<span class="num ${cls}">${v > 0 ? '+' : ''}${v.toFixed(2)}%</span>`;
}

function drawMiniSpark(svgId, arr, stroke) {
  const svg = document.getElementById(svgId);
  if (!svg || !arr || arr.length < 2) return;
  const min = Math.min(...arr);
  const max = Math.max(...arr);
  const span = Math.max(1e-6, max - min);
  const pts = arr.map((v, i) => {
    const x = (i / (arr.length - 1)) * 240;
    const y = 36 - ((v - min) / span) * 30;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(' ');
  svg.innerHTML = `<polyline fill="none" stroke="${stroke}" stroke-width="2" points="${pts}" />`;
}

function renderMarketStateTiles(snap) {
  drawMiniSpark('vixSparkSvg', VIX_SPARK, '#059669');
  drawMiniSpark('fxSparkSvg', FX_SPARK, '#0f172a');

  if (snap && snap.vix && snap.vix.vix) {
    const vix = snap.vix.vix, vix3m = snap.vix.vix3m, ratio = snap.vix.ratio;
    document.getElementById('tileVixRatio').textContent = ratio !== null ? ratio.toFixed(3) : '—';
    document.getElementById('tileVixDetail').textContent = `${vix.toFixed(2)} / ${vix3m ? vix3m.toFixed(2) : '—'}`;
    const vb = document.getElementById('vixStateBadge');
    if (ratio > 1.05) { vb.className = 'px-2 py-0.5 rounded-full text-[11px] font-bold bg-rose-100 text-rose-700'; vb.textContent = '极端恐慌'; }
    else if (ratio > 1.0) { vb.className = 'px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-800'; vb.textContent = '短期倒挂'; }
    else { vb.className = 'px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800'; vb.textContent = '常态正挂'; }
  }

  const vwra = ETF_LIST.find(x => x.ticker === 'VWRA.L');
  if (vwra) {
    document.getElementById('tileVwraDd').textContent = `${vwra.dd.toFixed(2)}%`;
    const absDd = Math.abs(vwra.dd);
    const rem = Math.max(0, 15 - absDd);
    document.getElementById('tileVwraRem').textContent = absDd >= 15 ? '已触发停卖股熔断！' : `距 15% 线余 ${rem.toFixed(2)}%`;
    document.getElementById('tileVwraBar').style.width = `${Math.min(100, (absDd / 15) * 100).toFixed(1)}%`;
    document.getElementById('tileVwraBar').className = `h-full rounded-full transition-all ${absDd >= 15 ? 'bg-rose-600' : (absDd >= 10 ? 'bg-amber-500' : 'bg-emerald-500')}`;
    const bb = document.getElementById('breakerStateBadge');
    bb.className = `px-2 py-0.5 rounded-full text-[11px] font-bold ${absDd >= 15 ? 'bg-rose-100 text-rose-700' : 'bg-emerald-100 text-emerald-800'}`;
    bb.textContent = absDd >= 15 ? '熔断触发' : '未触发';
  }

  const igln = ETF_LIST.find(x => x.ticker === 'IGLN.L');
  const cbu0 = ETF_LIST.find(x => x.ticker === 'CBU0.L');
  if (igln && cbu0) {
    document.getElementById('tileIglnDd').textContent = `${igln.dd.toFixed(2)}%`;
    document.getElementById('tileCbu0Price').textContent = `$${cbu0.price.toFixed(2)}`;
    document.getElementById('tileDefNote').textContent = `IGLN $${igln.price.toFixed(2)}（MA200 $${igln.ma200 ? igln.ma200.toFixed(2) : '—'}）· CBU0 1M ${cbu0.r1m >= 0 ? '+' : ''}${cbu0.r1m.toFixed(2)}%`;
  }

  document.getElementById('tileFxRate').textContent = LIVE_USDSGD.toFixed(4);
  document.getElementById('tileFxInflection').textContent = `拐点 S$${Math.round(6667 * LIVE_USDSGD).toLocaleString()}`;
  if (snap && snap.fx && snap.fx.r1m !== null && snap.fx.r1m !== undefined) {
    document.getElementById('fxChgBadge').textContent = `1M ${snap.fx.r1m >= 0 ? '+' : ''}${snap.fx.r1m.toFixed(2)}%`;
  }
}

function renderEtfDetail(ticker) {
  const e = ETF_LIST.find(x => x.ticker === ticker) || ETF_LIST[0];
  selectedEtfTicker = e.ticker;
  const tr = getTrendStatus(e);
  document.getElementById('detailTitle').textContent = `${e.code} · ${e.name}`;
  document.getElementById('detailDesc').textContent = e.note;
  const badge = document.getElementById('detailTrendBadge');
  badge.className = `px-3 py-1 rounded-full text-xs font-bold self-start sm:self-auto ${tr.cls}`;
  badge.textContent = `长期趋势：${tr.label}`;

  document.getElementById('detailMom').textContent = e.r1y !== null ? `${e.r1y >= 0 ? '+' : ''}${e.r1y.toFixed(2)}% (12M)` : '2026-10-13 新上市';
  if (e.ma200 !== null) {
    const dist = ((e.price / e.ma200) - 1) * 100;
    document.getElementById('detailDist200').textContent = `${dist >= 0 ? '+' : ''}${dist.toFixed(2)}% (MA200: ${e.ccy}${e.ma200.toFixed(2)})`;
  } else {
    document.getElementById('detailDist200').textContent = '上市不足 200 交易日';
  }
  document.getElementById('detailRange').textContent = `${e.ccy}${e.lo52.toFixed(2)} – ${e.ccy}${e.hi52.toFixed(2)}`;
  document.getElementById('detailTax').textContent = `${e.channel} · ${e.tax}`;
  document.getElementById('detailVolRsi').textContent = `20日波动：${e.vol20 !== null ? e.vol20.toFixed(1) + '%' : '新上市'} ｜ RSI(14)：${e.rsi !== null ? e.rsi.toFixed(1) : '—'}`;

  const base = e.spark[0] || 1;
  const norm = e.spark.map(v => Number(((v / base) * 100).toFixed(2)));
  const labels = norm.map((_, idx) => idx === norm.length - 1 ? '最新' : `T-${norm.length - 1 - idx}`);
  const ctx = document.getElementById('etfDetailChart').getContext('2d');
  if (!etfDetailChart) {
    etfDetailChart = new Chart(ctx, {
      type: 'line',
      data: {
        labels,
        datasets: [{
          label: `${e.code} 归一化走势 (起点=100)`,
          data: norm,
          borderColor: '#059669',
          backgroundColor: 'rgba(5, 150, 105, 0.12)',
          borderWidth: 2,
          fill: true,
          pointRadius: 2,
          tension: 0.2
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: {
          y: { grid: { color: '#f1f5f9' }, ticks: { font: { size: 11 } } },
          x: { grid: { display: false }, ticks: { maxTicksLimit: 8, font: { size: 10 } } }
        }
      }
    });
  } else {
    etfDetailChart.data.labels = labels;
    etfDetailChart.data.datasets[0].label = `${e.code} 归一化走势 (起点=100)`;
    etfDetailChart.data.datasets[0].data = norm;
    etfDetailChart.data.datasets[0].borderColor = e.dd <= -15 ? '#e11d48' : '#059669';
    etfDetailChart.data.datasets[0].backgroundColor = e.dd <= -15 ? 'rgba(225, 29, 72, 0.10)' : 'rgba(5, 150, 105, 0.12)';
    etfDetailChart.update();
  }
}

function renderEtfTable() {
  const q = etfSearchQuery.trim().toLowerCase();
  const list = ETF_LIST.filter(e => {
    const catOk = currentEtfCat === 'all' || e.cat === currentEtfCat;
    const qOk = !q || e.code.toLowerCase().includes(q) || e.name.toLowerCase().includes(q) || e.ticker.toLowerCase().includes(q);
    return catOk && qOk;
  });
  const tbody = document.getElementById('etfTableBody');
  if (list.length === 0) {
    tbody.innerHTML = '<tr><td colspan="14" class="px-4 py-6 text-center text-slate-400">没有匹配的 ETF 标的</td></tr>';
    return;
  }
  tbody.innerHTML = list.map(e => {
    const tr = getTrendStatus(e);
    const isSel = e.ticker === selectedEtfTicker;
    return `
      <tr data-etf-ticker="${e.ticker}" class="cursor-pointer transition ${isSel ? 'bg-emerald-50/70' : 'hover:bg-slate-50'}">
        <td class="px-3 py-2.5"><div class="font-bold text-slate-900 whitespace-nowrap">${e.name}</div><div class="text-[10px] text-slate-400">${e.channel}</div></td>
        <td class="px-3 py-2.5 font-extrabold text-emerald-800 whitespace-nowrap">${e.code}</td>
        <td class="px-3 py-2.5 text-center border-r border-slate-100"><span class="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 font-bold num">${e.ter}</span></td>
        <td class="px-3 py-2.5 text-right font-bold text-slate-900 whitespace-nowrap num">${e.ccy}${e.price.toFixed(2)}</td>
        <td class="px-3 py-2.5 text-right whitespace-nowrap">${fmtPctCell(e.chg1d)}</td>
        <td class="px-3 py-2.5 text-right whitespace-nowrap">${fmtPctCell(e.r1m)}</td>
        <td class="px-3 py-2.5 text-right whitespace-nowrap">${fmtPctCell(e.r1y)}</td>
        <td class="px-3 py-2.5 text-right text-slate-500 whitespace-nowrap num">${e.ccy}${e.hi52.toFixed(2)}</td>
        <td class="px-3 py-2.5 text-right border-r border-slate-100 font-bold num ${e.dd <= -15 ? 'text-rose-600' : 'text-slate-700'} whitespace-nowrap">${e.dd.toFixed(2)}%</td>
        <td class="px-3 py-2.5 text-right text-slate-600 whitespace-nowrap num">${e.ma50 !== null ? e.ccy + e.ma50.toFixed(2) : '—'}</td>
        <td class="px-3 py-2.5 text-right text-slate-600 whitespace-nowrap num">${e.ma200 !== null ? e.ccy + e.ma200.toFixed(2) : '—'}</td>
        <td class="px-3 py-2.5 text-right text-slate-600 whitespace-nowrap num">${e.vol20 !== null ? e.vol20.toFixed(1) + '%' : '—'}</td>
        <td class="px-3 py-2.5 text-right font-semibold num ${e.rsi >= 70 ? 'text-amber-600' : (e.rsi <= 35 ? 'text-emerald-700' : 'text-slate-700')} whitespace-nowrap">${e.rsi !== null ? e.rsi.toFixed(1) : '—'}</td>
        <td class="px-3 py-2.5 text-center whitespace-nowrap"><span class="px-2 py-0.5 rounded-full text-[11px] font-bold ${tr.cls}">${tr.label}</span></td>
      </tr>
    `;
  }).join('');

  // FIXED Bug 1: only update selected ETF detail & row highlight on click!
  tbody.querySelectorAll('tr[data-etf-ticker]').forEach(row => {
    row.addEventListener('click', () => {
      selectedEtfTicker = row.dataset.etfTicker;
      renderEtfTable();
      renderEtfDetail(selectedEtfTicker);
    });
  });
}

async function loadLocalSnapshotJson(silent) {
  const pill = document.getElementById('etfStatusPill');
  if (!silent) {
    pill.className = 'px-2.5 py-1 rounded-full text-[11px] font-bold bg-amber-50 text-amber-700 border border-amber-200';
    pill.textContent = '● 正在拉取最新快照…';
  }
  try {
    const resp = await fetch(`./snapshot.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!resp.ok) throw new Error('no snapshot.json');
    const snap = await resp.json();
    let updated = 0;
    if (snap && snap.etfs) {
      for (const e of ETF_LIST) {
        const live = snap.etfs[e.ticker];
        if (!live) continue;
        ['price', 'chg1d', 'r1m', 'r1y', 'hi52', 'lo52', 'dd', 'ma50', 'ma200', 'vol20', 'rsi', 'spark'].forEach(k => {
          if (live[k] !== undefined) e[k] = live[k];
        });
        updated++;
      }
    }
    if (snap && snap.vix && Array.isArray(snap.vix.spark20) && snap.vix.spark20.length > 2) {
      VIX_SPARK = snap.vix.spark20.slice();
    }
    if (snap && snap.fx && snap.fx.usdsgd) {
      LIVE_USDSGD = Number(snap.fx.usdsgd);
      if (Array.isArray(snap.fx.spark20) && snap.fx.spark20.length > 2) FX_SPARK = snap.fx.spark20.slice();
    }
    if (snap && snap.as_of) {
      document.getElementById('etfLatestDate').textContent = snap.as_of;
      document.getElementById('marketStateAsOf').textContent = `Yahoo Finance · ${snap.as_of}`;
    }
    renderMarketStateTiles(snap);
    renderMacroCards();
    if (typeof applyMacroSnapshot === 'function') applyMacroSnapshot(snap);
    if (typeof onSatelliteSnapshot === 'function') onSatelliteSnapshot(snap);
    calculateRebalance();
    renderEtfTable();
    renderEtfDetail(selectedEtfTicker);
    pill.className = 'px-2.5 py-1 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200';
    pill.textContent = `● 自动快照已同步 (${snap.as_of || '最新'})`;
    if (!silent) showToast(`已同步最新每日快照（${updated} 只 ETF + USD/SGD ${LIVE_USDSGD.toFixed(4)}）`);
    return true;
  } catch (err) {
    renderMarketStateTiles(null);
    if (typeof applyMacroSnapshot === 'function') applyMacroSnapshot(null);
    pill.className = 'px-2.5 py-1 rounded-full text-[11px] font-bold bg-slate-100 text-slate-700 border border-slate-200';
    pill.textContent = '● 使用内置 2026-12-08 快照';
    if (!silent) showToast('当前为本地离线模式，已保留内置 2026-12-08 核验快照');
    return false;
  }
}

const CHECK_STORAGE_KEY = 'sg_fire_v70_checklist_v1';
const LEGACY_CHECK_KEY = 'sg_fire_v51_checklist_v1';
const G5_TARGET_KEY = 'sg_fire_v70_g5_target_v1';
let checkedState = {};

function loadG5Target() {
  try {
    const val = parseInt(localStorage.getItem(G5_TARGET_KEY), 10);
    if ([1710000, 1900000, 2090000, 2330000].includes(val)) {
      currentG5Target = val;
    }
  } catch (e) {}
}

function saveG5Target() {
  try { localStorage.setItem(G5_TARGET_KEY, String(currentG5Target)); } catch (e) {}
  if (typeof markLocalVaultDirty === 'function') markLocalVaultDirty();
}

function syncG5ButtonsUI() {
  document.querySelectorAll('.g5-btn').forEach(b => {
    const act = parseInt(b.dataset.g5, 10) === currentG5Target;
    b.classList.toggle('bg-slate-900', act);
    b.classList.toggle('text-white', act);
    b.classList.toggle('text-slate-600', !act);
    b.classList.toggle('active', act);
  });
}

function loadChecklistState() {
  try {
    const raw = localStorage.getItem(CHECK_STORAGE_KEY) || localStorage.getItem(LEGACY_CHECK_KEY);
    if (raw) checkedState = JSON.parse(raw) || {};
  } catch (e) { checkedState = {}; }
}

function saveChecklistState() {
  try { localStorage.setItem(CHECK_STORAGE_KEY, JSON.stringify(checkedState)); } catch (e) {}
  if (typeof markLocalVaultDirty === 'function') markLocalVaultDirty();
}

function renderChecklist() {
  const container = document.getElementById('checklistContainer');
  let total = 0, done = 0;
  container.innerHTML = ROADMAP_STAGES.map(st => {
    const itemsHtml = st.items.map(it => {
      total++;
      const isChecked = Boolean(checkedState[it.id]);
      if (isChecked) done++;
      return `
        <label class="flex items-start gap-2 p-2.5 rounded-lg border ${isChecked ? 'bg-emerald-50/70 border-emerald-200' : 'bg-white border-slate-200 hover:bg-slate-50'} cursor-pointer transition">
          <input type="checkbox" data-check-id="${it.id}" ${isChecked ? 'checked' : ''} class="mt-0.5 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500" />
          <span class="text-xs leading-relaxed ${isChecked ? 'line-through text-slate-400' : 'text-slate-700'}">${it.text}</span>
        </label>
      `;
    }).join('');
    return `
      <div class="rounded-xl border border-slate-200 bg-slate-50/60 p-3.5 space-y-2.5">
        <div><div class="text-xs font-extrabold text-slate-900">${st.stage}</div><div class="text-[11px] font-medium text-emerald-700">${st.subtitle}</div></div>
        <div class="space-y-2">${itemsHtml}</div>
      </div>
    `;
  }).join('');

  const pct = total > 0 ? Math.round((done / total) * 100) : 0;
  document.getElementById('checklistProgressText').textContent = `已完成 ${done} / ${total} 项 (${pct}%)`;
  document.getElementById('checklistProgressBar').style.width = `${pct}%`;

  container.querySelectorAll('input[type="checkbox"]').forEach(cb => {
    cb.addEventListener('change', () => {
      checkedState[cb.dataset.checkId] = cb.checked;
      saveChecklistState();
      renderChecklist();
    });
  });
  renderNextSteps();
}

// ==================== 9. NAVIGATION & INIT ====================
const VIEW_IDS = ['monthly', 'plan', 'stress', 'etfs', 'satellite', 'archive'];
// old tab names (bookmarks / earlier links) → new pages
const VIEW_ALIASES = { overview: 'archive', sandbox: 'stress', rebalance: 'plan', roadmap: 'plan', market: 'etfs' };

function resolveViewId(id) {
  const v = VIEW_ALIASES[id] || id;
  return VIEW_IDS.includes(v) ? v : 'monthly';
}

function switchTab(tabId, opts = {}) {
  tabId = resolveViewId(tabId);
  document.querySelectorAll('.view-section').forEach(sec => sec.classList.toggle('active', sec.id === `view-${tabId}`));
  document.querySelectorAll('[data-tab]').forEach(btn => btn.classList.toggle('active', btn.dataset.tab === tabId));
  if (!opts.keepHash && !String(location.hash).startsWith('#pair=')) {
    try { history.replaceState(null, '', `#${tabId}`); } catch (e) {}
  }
  if (!opts.keepScroll) window.scrollTo({ top: 0 });
  setTimeout(() => {
    if (tabId === 'monthly' && trajectoryChart) trajectoryChart.resize();
    if (tabId === 'archive') { if (worldCeChart) worldCeChart.resize(); if (leverRankChart) leverRankChart.resize(); }
    if (tabId === 'stress') {
      if (!sbMatrixDone) setTimeout(renderCitizenMatrix, 80);
      if (sandboxFanChart) sandboxFanChart.resize();
    }
    if (tabId === 'plan') {
      if (glideAreaChart) glideAreaChart.resize();
      if (glideDonutChart) glideDonutChart.resize();
    }
    if (tabId === 'etfs' && etfDetailChart) etfDetailChart.resize();
    if (tabId === 'satellite' && typeof onSatelliteShown === 'function') onSatelliteShown();
    if (typeof onViewShown === 'function') onViewShown(tabId);
  }, 50);
}

function scrollToRoadmap() {
  switchTab('plan', { keepScroll: true });
  setTimeout(() => {
    const el = document.getElementById('checklistContainer');
    const card = el && el.closest('.card-surface');
    (card || el || document.body).scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, 80);
}

// ==================== MY PLAN (current executed parameters; synced) ====================
const MY_PLAN_KEY = 'sg_fire_my_plan_v1';
const DEFAULT_MY_PLAN = Object.freeze({
  label: 'v7.2 弹性版', eq35: 0.50, eq50: 0.65, b35: 0.12, gold: 0.15, scv: 0.40, ter0: 0.0007,
  cap: 70000, floor: 25000, rule: 'arva', arvaR: 0.01, savedAt: ''
});
let myPlan = Object.assign({}, DEFAULT_MY_PLAN);

function sanitizePlan(p) {
  const d = DEFAULT_MY_PLAN, out = {};
  const num = (v, lo, hi, def) => (typeof v === 'number' && isFinite(v) && v >= lo && v <= hi) ? v : def;
  out.label = typeof p?.label === 'string' && p.label.trim() ? p.label.trim().slice(0, 40) : d.label;
  out.eq35 = num(p?.eq35, 0.2, 0.9, d.eq35); out.eq50 = num(p?.eq50, 0.2, 0.9, d.eq50);
  out.b35 = num(p?.b35, 0, 0.5, d.b35); out.gold = num(p?.gold, 0, 0.3, d.gold);
  out.scv = num(p?.scv, 0, 0.6, d.scv); out.ter0 = num(p?.ter0, 0, 0.01, d.ter0);
  out.cap = num(p?.cap, 30000, 120000, d.cap); out.floor = num(p?.floor, 10000, 60000, d.floor);
  out.rule = ['arva', 'arva_asym', 'arva_gate', 'ret1', 'ret3', 'yield'].includes(p?.rule) ? p.rule : d.rule;
  out.arvaR = num(p?.arvaR, 0, 0.05, d.arvaR);
  out.savedAt = typeof p?.savedAt === 'string' ? p.savedAt : '';
  return out;
}

function getMyPlan() { return myPlan; }

function loadMyPlan() {
  try {
    const raw = localStorage.getItem(MY_PLAN_KEY);
    if (raw) myPlan = sanitizePlan(JSON.parse(raw));
  } catch (e) { myPlan = Object.assign({}, DEFAULT_MY_PLAN); }
}

function setMyPlan(p, { markDirty = true, rerender = true } = {}) {
  myPlan = sanitizePlan(p);
  try { localStorage.setItem(MY_PLAN_KEY, JSON.stringify(myPlan)); } catch (e) {}
  if (rerender) {
    renderPlanCard();
    updateGlidepathView();
    calculateRebalance();
  }
  if (markDirty && typeof markLocalVaultDirty === 'function') markLocalVaultDirty();
}

const RULE_LABEL = { arva: 'ARVA ±8% 平滑', arva_asym: 'ARVA 坏年快降', arva_gate: 'ARVA + 亏损年减旅行', ret1: '上年总收益法', ret3: '近 3 年收益法', yield: '只花股息利息' };

function renderPlanCard() {
  const P = getMyPlan();
  const w35 = sbGetWeightsFn(P)(35).map(x => Math.round(x * 100));
  const w50 = sbGetWeightsFn(P)(50).map(x => Math.round(x * 100));
  const fmtW = w => `股 ${w[0] + w[1]}%（核心 ${w[0]} · AVGS ${w[1]}）· 美债 ${w[2]}% · 新币垫 ${w[3]}% · 金 ${w[4]}%`;
  const wan = v => `${(v / 10000).toFixed(2).replace(/\.?0+$/, '')} 万`;
  const tiles = [
    ['35 岁 FIRE 起点配置', fmtW(w35)],
    ['50 岁稳态配置', fmtW(w50)],
    ['支出规则', `${RULE_LABEL[P.rule] || P.rule} · 实际折现 ${(P.arvaR * 100).toFixed(1)}% · 核心股费率 ${(P.ter0 * 100).toFixed(2)}%`],
    ['地板 / 软上限（× CPI）', `必要支出地板 S$${wan(P.floor)} · 软上限 S$${wan(P.cap)}`]
  ];
  document.getElementById('planKpis').innerHTML = tiles.map(([k, v]) => `
    <div class="p-3.5 rounded-xl bg-slate-50 border border-slate-200">
      <div class="text-[11px] text-slate-500 font-medium">${k}</div>
      <div class="mt-1 text-xs font-bold text-slate-900 leading-relaxed num">${v}</div>
    </div>`).join('');
  document.getElementById('planLabelBadge').textContent = P.label;
  document.getElementById('headerPlanBadge').textContent = P.label.startsWith('v7.2') ? 'v7.2' : '自定义';
  document.getElementById('planSavedAt').textContent = P.savedAt ? `更新于 ${P.savedAt.slice(0, 10)}` : '默认方案';
  const st = document.getElementById('planSpendText');
  if (st) st.textContent = `必要支出地板 S$${wan(P.floor)}（便宜地方躺平也要花的钱，含医疗险与父母支持）不随市场削减；ARVA 预算减去地板是弹性部分，用于旅行等可选开支，最高到 S$${wan(P.cap)}。地板每年按 CPI 加 3–5% 医疗通胀复核。`;
}

function renderNextSteps() {
  const box = document.getElementById('nextStepsList');
  if (!box) return;
  const pending = [];
  ROADMAP_STAGES.forEach(st => st.items.forEach(it => { if (!checkedState[it.id]) pending.push({ ...it, stage: st.stage }); }));
  if (!pending.length) {
    box.innerHTML = '<div class="text-xs text-emerald-700 font-semibold">路线图上的事项都已完成。</div>';
    return;
  }
  box.innerHTML = pending.slice(0, 3).map(it => `
    <label class="flex items-start gap-2.5 p-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 cursor-pointer">
      <input type="checkbox" data-next-id="${it.id}" class="mt-0.5 w-4 h-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500" />
      <span class="text-xs leading-relaxed text-slate-700"><span class="block text-[10px] font-bold text-emerald-700">${it.stage}</span>${it.text}</span>
    </label>`).join('');
  box.querySelectorAll('input[data-next-id]').forEach(cb => cb.addEventListener('change', () => {
    checkedState[cb.dataset.nextId] = cb.checked;
    saveChecklistState();
    renderChecklist();
  }));
}

document.addEventListener('DOMContentLoaded', () => {
  if (window.lucide && typeof window.lucide.createIcons === 'function') window.lucide.createIcons();

  document.querySelectorAll('[data-tab]').forEach(btn => btn.addEventListener('click', () => switchTab(btn.dataset.tab)));
  document.getElementById('jumpToRoadmapBtn').addEventListener('click', scrollToRoadmap);
  document.getElementById('nextStepsAllBtn').addEventListener('click', scrollToRoadmap);
  window.addEventListener('hashchange', () => {
    const h = String(location.hash || '').slice(1);
    if (h && !h.startsWith('pair=')) switchTab(h, { keepHash: true });
  });

  // My plan
  document.getElementById('planOpenStressBtn').addEventListener('click', () => {
    applySandboxPreset(getMyPlan());
    runBrowserSandbox();
    switchTab('stress');
  });
  document.getElementById('planResetBtn').addEventListener('click', () => {
    setMyPlan(Object.assign({}, DEFAULT_MY_PLAN, { savedAt: new Date().toISOString() }));
    showToast('已恢复 v7.2 推荐方案');
  });
  document.getElementById('sbSaveAsPlanBtn').addEventListener('click', () => {
    const P = readSandboxParams();
    const same = ['eq35', 'eq50', 'b35', 'gold', 'scv', 'ter0', 'cap', 'floor', 'rule', 'arvaR'].every(k => P[k] === DEFAULT_MY_PLAN[k]);
    setMyPlan({ ...P, label: same ? DEFAULT_MY_PLAN.label : `自定义 ${new Date().toISOString().slice(0, 10)}`, savedAt: new Date().toISOString() });
    showToast('已保存为我的计划：调仓、滑行路径与 ARVA 预算已按新参数更新');
  });

  // G5 buttons
  document.querySelectorAll('.g5-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      currentG5Target = parseInt(btn.dataset.g5, 10) || 1900000;
      syncG5ButtonsUI();
      saveG5Target();
      renderMonthlyDashboard();
    });
  });

  // Monthly log form
  document.getElementById('monthlyLogForm').addEventListener('submit', e => {
    e.preventDefault();
    const rec = {
      month: document.getElementById('logMonth').value,
      nonSrs: Math.max(0, parseFloat(document.getElementById('logNonSrs').value) || 0),
      srs: Math.max(0, parseFloat(document.getElementById('logSrs').value) || 0),
      cpf: Math.max(0, parseFloat(document.getElementById('logCpf').value) || 0),
      saved: parseFloat(document.getElementById('logSaved').value) || 0,
      cnDays: Math.max(0, parseInt(document.getElementById('logCnDays').value, 10) || 0),
      action: document.getElementById('logActionType').value,
      note: document.getElementById('logNote').value.trim()
    };
    if (!rec.month) return;
    const idx = monthlyLogs.findIndex(r => r.month === rec.month);
    if (idx >= 0) monthlyLogs[idx] = rec;
    else monthlyLogs.push(rec);
    saveMonthlyLogs();
    renderMonthlyDashboard();
    document.getElementById('logMonth').value = addMonths(rec.month, 1);
    document.getElementById('logNote').value = '';
    showToast(`已保存 ${rec.month} 资产与操作记录`);
  });

  document.getElementById('resetMonthlyLogBtn').addEventListener('click', () => {
    monthlyLogs = JSON.parse(JSON.stringify(DEFAULT_LOGS));
    saveMonthlyLogs();
    renderMonthlyDashboard();
    showToast('已恢复 2026-12 初始基线');
  });

  document.getElementById('exportLogBtn').addEventListener('click', () => {
    const payload = buildVaultPayload();
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `sg_fire_v70_backup_${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('已导出全量 JSON 备份（月度账本 + 执行清单 + G5）');
  });

  document.getElementById('importLogInput').addEventListener('change', e => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        if (parsed && parsed.format === 'sg-fire-e2ee-vault') {
          const pass = getEffectivePassphrase();
          if (!pass) {
            openSyncModal();
            setSyncModalMessage('检测到 AES-256 加密保险库文件，请先输入主密码，再点击下方「导入加密保险库」解锁。', 'info');
            return;
          }
          const decrypted = await decryptVaultEnvelope(parsed, pass);
          applyVaultPayload(decrypted, { markDirty: true });
          showToast(`成功解密导入 ${decrypted.monthlyLogs.length} 条记录与执行清单`);
        } else if (parsed && Array.isArray(parsed.monthlyLogs) && parsed.monthlyLogs.length > 0) {
          applyVaultPayload(parsed, { markDirty: true });
          showToast(`成功导入 v7.0 全量备份（${parsed.monthlyLogs.length} 条记录）`);
        } else if (Array.isArray(parsed) && parsed.length > 0 && parsed[0].month) {
          applyVaultPayload({ monthlyLogs: parsed }, { markDirty: true });
          showToast(`成功导入 ${parsed.length} 条月度记录`);
        } else {
          showToast('JSON 格式不匹配，未导入');
        }
      } catch (err) {
        showToast(err && err.message ? err.message : '无法解析导入文件');
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  });

  // Overview strategy switch
  document.querySelectorAll('.strat-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      currentOverviewStrategy = btn.dataset.strategy;
      renderOverviewKPIs();
    });
  });

  // Sandbox controls & presets
  ['sbEq35', 'sbEq50', 'sbBond35', 'sbGold', 'sbScv', 'sbCap', 'sbWorld', 'sbHdb', 'sbExtraWork', 'sbPartTime', 'sbCitizen', 'sbPrLostAge', 'sbArvaR', 'sbFloor', 'sbRule', 'sbCpfToggle', 'sbOaSaToggle', 'sbSmoothToggle', 'sbBreakerToggle', 'sbUnempToggle', 'sbWebnToggle'].forEach(id => {
    const el = document.getElementById(id);
    el.addEventListener('input', runBrowserSandbox);
    el.addEventListener('change', runBrowserSandbox);
  });

  document.getElementById('sbPresetV72Btn').addEventListener('click', () => {
    applySandboxPreset(SB_ALLOC_PRESETS.v72);
    document.getElementById('sbCpfToggle').checked = true;
    document.getElementById('sbOaSaToggle').checked = true;
    document.getElementById('sbSmoothToggle').checked = true;
    document.getElementById('sbBreakerToggle').checked = true;
    runBrowserSandbox();
  });

  document.getElementById('sbPresetV71Btn').addEventListener('click', () => {
    applySandboxPreset(SB_ALLOC_PRESETS.v71);
    document.getElementById('sbCpfToggle').checked = true;
    document.getElementById('sbOaSaToggle').checked = true;
    document.getElementById('sbSmoothToggle').checked = true;
    document.getElementById('sbBreakerToggle').checked = true;
    runBrowserSandbox();
  });

  document.getElementById('sbMatrixBtn').addEventListener('click', () => {
    const btn = document.getElementById('sbMatrixBtn');
    btn.textContent = '计算中…';
    setTimeout(() => { renderCitizenMatrix(); btn.textContent = '重新计算'; }, 30);
  });

  document.getElementById('sbPresetV7Btn').addEventListener('click', () => {
    applySandboxPreset(SB_ALLOC_PRESETS.v70);
    document.getElementById('sbCitizen').value = 'sc';
    document.getElementById('sbPrLostAge').value = '40';
    document.getElementById('sbEq35').value = 50;
    document.getElementById('sbEq50').value = 65;
    document.getElementById('sbBond35').value = 12;
    document.getElementById('sbGold').value = 15;
    document.getElementById('sbCap').value = 55000;
    document.getElementById('sbHdb').value = 'none';
    document.getElementById('sbExtraWork').value = '0';
    document.getElementById('sbPartTime').value = '0';
    document.getElementById('sbCpfToggle').checked = true;
    document.getElementById('sbOaSaToggle').checked = true;
    document.getElementById('sbSmoothToggle').checked = true;
    document.getElementById('sbBreakerToggle').checked = true;
    document.getElementById('sbUnempToggle').checked = false;
    runBrowserSandbox();
  });

  document.getElementById('sbPresetV6Btn').addEventListener('click', () => {
    document.getElementById('sbEq35').value = 40;
    document.getElementById('sbEq50').value = 40;
    document.getElementById('sbBond35').value = 34;
    document.getElementById('sbGold').value = 15;
    document.getElementById('sbScv').value = 30;
    document.getElementById('sbWebnToggle').checked = false;
    document.getElementById('sbArvaR').value = '0.01';
    document.getElementById('sbFloor').value = 30000;
    document.getElementById('sbRule').value = 'arva';
    document.getElementById('sbCap').value = 50000;
    document.getElementById('sbHdb').value = 'none';
    document.getElementById('sbExtraWork').value = '0';
    document.getElementById('sbPartTime').value = '0';
    document.getElementById('sbCpfToggle').checked = true;
    document.getElementById('sbOaSaToggle').checked = false;
    document.getElementById('sbSmoothToggle').checked = false;
    document.getElementById('sbBreakerToggle').checked = false;
    document.getElementById('sbUnempToggle').checked = false;
    runBrowserSandbox();
  });

  document.getElementById('sbPresetZeroBondBtn').addEventListener('click', () => {
    document.getElementById('sbEq35').value = 60;
    document.getElementById('sbEq50').value = 70;
    document.getElementById('sbBond35').value = 0;
    document.getElementById('sbGold').value = 12;
    document.getElementById('sbCap').value = 57500;
    document.getElementById('sbCpfToggle').checked = true;
    document.getElementById('sbOaSaToggle').checked = true;
    document.getElementById('sbSmoothToggle').checked = true;
    document.getElementById('sbBreakerToggle').checked = true;
    document.getElementById('sbUnempToggle').checked = false;
    runBrowserSandbox();
  });

  document.getElementById('sbPresetUnempBtn').addEventListener('click', () => {
    document.getElementById('sbEq35').value = 50;
    document.getElementById('sbEq50').value = 65;
    document.getElementById('sbBond35').value = 12;
    document.getElementById('sbGold').value = 15;
    document.getElementById('sbCap').value = 55000;
    document.getElementById('sbUnempToggle').checked = true;
    runBrowserSandbox();
  });

  // Glidepath controls
  document.querySelectorAll('#glidepathPathGroup .pill-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      currentGlidepathMode = btn.dataset.path;
      document.querySelectorAll('#glidepathPathGroup .pill-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      updateGlidepathView();
    });
  });
  document.getElementById('ageSlider').addEventListener('input', updateGlidepathView);

  // Rebalance controls & presets
  ['rbAge', 'rbStrategy', 'rbFlowType', 'rbFlowAmount', 'rbPrevSpend', 'rbDrawdown', 'rbSrsLocked', 'rbCpfN', 'rbCpfStarted', 'rbLazyMode', 'valCore', 'valScv', 'valBond', 'valCash', 'valGold'].forEach(id => {
    const el = document.getElementById(id);
    el.addEventListener('input', calculateRebalance);
    el.addEventListener('change', calculateRebalance);
  });

  document.getElementById('applyArvaBtn').addEventListener('click', () => {
    document.getElementById('rbFlowType').value = 'withdraw';
    const cpfStarted = document.getElementById('rbCpfStarted').checked && Number(document.getElementById('rbAge').value) >= 65;
    const cpfN = Math.max(0, parseFloat(document.getElementById('rbCpfN').value) || 0);
    const draw = Math.max(0, lastComputedArva - (cpfStarted ? cpfN : 0));
    document.getElementById('rbFlowAmount').value = draw;
    calculateRebalance();
    showToast(`已将非 SRS 抽取额 S$${draw.toLocaleString()} 填入提款额`);
  });

  document.getElementById('presetAge30Btn').addEventListener('click', () => {
    document.getElementById('rbAge').value = 30;
    document.getElementById('rbStrategy').value = 'v70_rec';
    document.getElementById('rbFlowType').value = 'contribute';
    document.getElementById('rbFlowAmount').value = 34000;
    document.getElementById('rbDrawdown').value = 0;
    document.getElementById('rbSrsLocked').value = 80000;
    document.getElementById('rbCpfStarted').checked = false;
    document.getElementById('valCore').value = 400000;
    document.getElementById('valScv').value = 170000;
    document.getElementById('valBond').value = 100000;
    document.getElementById('valCash').value = 180000;
    document.getElementById('valGold').value = 120000;
    calculateRebalance();
  });

  document.getElementById('presetAge35Btn').addEventListener('click', () => {
    document.getElementById('rbAge').value = 35;
    document.getElementById('rbStrategy').value = 'v70_rec';
    document.getElementById('rbFlowType').value = 'withdraw';
    document.getElementById('rbFlowAmount').value = 46000;
    document.getElementById('rbPrevSpend').value = 46000;
    document.getElementById('rbDrawdown').value = 0;
    document.getElementById('rbSrsLocked').value = 190000;
    document.getElementById('rbCpfStarted').checked = false;
    document.getElementById('valCore').value = 665000;
    document.getElementById('valScv').value = 285000;
    document.getElementById('valBond').value = 228000;
    document.getElementById('valCash').value = 437000;
    document.getElementById('valGold').value = 285000;
    calculateRebalance();
  });

  document.getElementById('presetCrashBtn').addEventListener('click', () => {
    document.getElementById('rbAge').value = 35;
    document.getElementById('rbStrategy').value = 'v70_rec';
    document.getElementById('rbFlowType').value = 'withdraw';
    document.getElementById('rbFlowAmount').value = 42300;
    document.getElementById('rbPrevSpend').value = 46000;
    document.getElementById('rbDrawdown').value = 22;
    document.getElementById('rbSrsLocked').value = 155000;
    document.getElementById('rbCpfStarted').checked = false;
    document.getElementById('valCore').value = 518000;
    document.getElementById('valScv').value = 222000;
    document.getElementById('valBond').value = 235000;
    document.getElementById('valCash').value = 440000;
    document.getElementById('valGold').value = 305000;
    calculateRebalance();
  });

  // FIXED Bug 1 & Bug 2: ETF filters & search NEVER reset selected ETF to VWRA.L or re-trigger loadLocalSnapshotJson!
  document.querySelectorAll('#etfFilterGroup .pill-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      currentEtfCat = btn.dataset.cat;
      document.querySelectorAll('#etfFilterGroup .pill-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      renderEtfTable();
    });
  });
  document.getElementById('etfSearchInput').addEventListener('input', e => {
    etfSearchQuery = e.target.value;
    renderEtfTable();
  });
  document.getElementById('refreshEtfBtn').addEventListener('click', () => loadLocalSnapshotJson(false));

  // Copy IPS v7.0
  document.getElementById('copyIpsBtn').addEventListener('click', () => {
    const text = document.getElementById('ipsV70Text').textContent;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => showToast('已复制 IPS v7.0 核心条款')).catch(() => fallbackCopy(text));
    } else {
      fallbackCopy(text);
    }
  });

  function fallbackCopy(text) {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); showToast('已复制 IPS v7.0 核心条款'); } catch (e) { showToast('请手动选中复制'); }
    document.body.removeChild(ta);
  }

  document.getElementById('resetChecklistBtn').addEventListener('click', () => {
    checkedState = {};
    saveChecklistState();
    renderChecklist();
    showToast('已重置路线图进度');
  });

  // Privacy Mask toggle listener
  const privacyBtn = document.getElementById('privacyMaskBtn');
  if (privacyBtn) {
    privacyBtn.addEventListener('click', () => togglePrivacyMask());
  }

  // Sync modal wiring & E2EE handlers
  wireSyncModalHandlers();

  // Init all views & auto-sync snapshot.json on load!
  loadG5Target();
  syncG5ButtonsUI();
  loadMonthlyLogs();
  loadPrivacyMask();
  renderMonthlyDashboard();
  renderOverviewKPIs();
  initOverviewCharts();
  loadMyPlan();
  renderPlanCard();
  initSandboxEngine();
  applySandboxPreset(getMyPlan());
  runBrowserSandbox();
  initGlidepathDonut();
  updateGlidepathView();
  calculateRebalance();
  renderMacroCards();
  renderMarketStateTiles(null);
  renderEtfTable();
  renderEtfDetail('VWRA.L');
  loadChecklistState();
  renderChecklist();
  loadSyncStateFromStorage();
  populateSyncModalFields();
  updateSyncStatusUI();
  loadLocalSnapshotJson(true);

  renderNextSteps();
  const initialHash = String(location.hash || '').slice(1);
  if (initialHash && !initialHash.startsWith('pair=')) switchTab(initialHash, { keepHash: true, keepScroll: true });

  appInitialized = true;
  if (!handlePairingHash()) {
    maybeAutoPullOnLoad();
    updateUnlockBar();
  }
});
