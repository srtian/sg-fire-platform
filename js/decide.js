// Decision support: macro dashboard (pre-committed rules), plan impact, decision journal, saved holdings.
// Classic script loaded after app.js; shares the global scope with data/core/engine/app/sync.

const HOLDINGS_KEY = 'sg_fire_holdings_v1';
const JOURNAL_KEY = 'sg_fire_journal_v1';
const MACRO_OVR_KEY = 'sg_fire_macro_manual_v1';
const JOURNAL_TYPES = ['季度检查', '再平衡', '加仓', '减仓', '不操作', '规则修订', '其他'];
const STATUS_STYLE = {
  trigger: { label: '触发', cls: 'bg-rose-100 text-rose-700', ring: 'border-rose-200 bg-rose-50/40' },
  watch: { label: '观察', cls: 'bg-amber-100 text-amber-800', ring: 'border-amber-200 bg-amber-50/30' },
  ok: { label: '正常', cls: 'bg-emerald-100 text-emerald-800', ring: 'border-slate-200 bg-slate-50/60' },
  na: { label: '待录入', cls: 'bg-slate-200 text-slate-700', ring: 'border-dashed border-slate-300 bg-white' }
};

let macroLive = {};
let macroVix = null;
let macroOverrides = {};   // user-entered monthly indicators: { cape: {last, as_of}, cnPpi: {last, period, as_of} }
let savedHoldings = null;
let decisionJournal = [];
let macroImpactCache = null;
let macroImpactTimer = null;
let journalDeleteArm = null;

// ---------- helpers ----------
const escHtml = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const todayIso = () => new Date().toISOString().slice(0, 10);
function addDaysIso(iso, days) {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
function daysBetween(a, b) {
  const da = Date.parse(a + 'T00:00:00Z'), db = Date.parse(b + 'T00:00:00Z');
  return isFinite(da) && isFinite(db) ? Math.round((db - da) / 86400000) : null;
}
function daysSince(iso) {
  if (!iso) return null;
  const d = String(iso).length === 7 ? iso + '-28' : String(iso).slice(0, 10);
  return daysBetween(d, todayIso());
}
const fmtPp = x => `${x >= 0 ? '+' : '−'}${Math.abs(x * 100).toFixed(1)}pp`;
const fmtSigned = (x, digits = 2) => `${x >= 0 ? '+' : '−'}${Math.abs(x).toFixed(digits)}`;
const wanS = v => `${(v / 10000).toFixed(1)} 万`;
function newest(...cands) {
  return cands.filter(v => v && typeof v.last === 'number' && isFinite(v.last))
    .sort((a, b) => String(b.as_of || '').localeCompare(String(a.as_of || '')))[0] || null;
}
function macroVal(key) {
  return newest(macroOverrides[key], macroLive && macroLive[key], MACRO_SEED[key]);
}
function manualVal(key) {
  return newest(macroOverrides[key], MACRO_MANUAL[key]);
}

// ---------- user-updated monthly indicators ----------
function sanitizeOverrides(o) {
  const out = {};
  if (!o || typeof o !== 'object') return out;
  const ok = d => /^\d{4}-\d{2}-\d{2}$/.test(d || '');
  if (o.cape && isFinite(o.cape.last) && o.cape.last > 5 && o.cape.last < 80 && ok(o.cape.as_of)) out.cape = { last: Number(o.cape.last), as_of: o.cape.as_of, src: '你手动更新' };
  if (o.cnPpi && isFinite(o.cnPpi.last) && Math.abs(o.cnPpi.last) < 50 && ok(o.cnPpi.as_of)) out.cnPpi = { last: Number(o.cnPpi.last), as_of: o.cnPpi.as_of, period: /^\d{4}-\d{2}$/.test(o.cnPpi.period || '') ? o.cnPpi.period : o.cnPpi.as_of.slice(0, 7), src: '你手动更新' };
  return out;
}
function loadOverrides() {
  try { macroOverrides = sanitizeOverrides(JSON.parse(localStorage.getItem(MACRO_OVR_KEY) || '{}')); } catch (e) { macroOverrides = {}; }
}
function getMacroOverrides() { return Object.keys(macroOverrides).length ? JSON.parse(JSON.stringify(macroOverrides)) : undefined; }
function setMacroOverrides(o, { markDirty = false } = {}) {
  macroOverrides = sanitizeOverrides(o);
  try { localStorage.setItem(MACRO_OVR_KEY, JSON.stringify(macroOverrides)); } catch (e) {}
  macroImpactCache = null;
  renderMacroDashboard();
  renderMonthlyMacroStrip();
  updateSbMacroLabel();
  if (markDirty && typeof markLocalVaultDirty === 'function') markLocalVaultDirty();
}
function quarterLabel(iso) {
  const d = new Date(iso + 'T00:00:00Z');
  return `${d.getUTCFullYear()} Q${Math.floor(d.getUTCMonth() / 3) + 1}`;
}

// ---------- holdings memory (used by the gold rule) ----------
function sanitizeHoldings(h) {
  if (!h || typeof h !== 'object') return null;
  const n = v => Math.max(0, Number(v) || 0);
  const out = {
    core: n(h.core), scv: n(h.scv), bond: n(h.bond), cash: n(h.cash), gold: n(h.gold),
    age: Math.max(25, Math.min(90, Math.round(Number(h.age) || 30))),
    srsLocked: n(h.srsLocked), updatedAt: typeof h.updatedAt === 'string' ? h.updatedAt : ''
  };
  return (out.core + out.scv + out.bond + out.cash + out.gold) > 0 ? out : null;
}
function loadHoldings() {
  try {
    const raw = localStorage.getItem(HOLDINGS_KEY);
    if (raw) savedHoldings = sanitizeHoldings(JSON.parse(raw));
  } catch (e) { savedHoldings = null; }
}
function persistHoldings() {
  try {
    if (savedHoldings) localStorage.setItem(HOLDINGS_KEY, JSON.stringify(savedHoldings));
    else localStorage.removeItem(HOLDINGS_KEY);
  } catch (e) {}
}
function fillHoldingsForm() {
  if (!savedHoldings) return;
  const set = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
  set('valCore', savedHoldings.core); set('valScv', savedHoldings.scv); set('valBond', savedHoldings.bond);
  set('valCash', savedHoldings.cash); set('valGold', savedHoldings.gold);
  set('rbAge', savedHoldings.age); set('rbSrsLocked', savedHoldings.srsLocked);
  if (typeof calculateRebalance === 'function') calculateRebalance();
}
function captureHoldingsFromForm() {
  const g = id => document.getElementById(id).value;
  savedHoldings = sanitizeHoldings({
    core: g('valCore'), scv: g('valScv'), bond: g('valBond'), cash: g('valCash'), gold: g('valGold'),
    age: g('rbAge'), srsLocked: g('rbSrsLocked'), updatedAt: new Date().toISOString()
  });
  persistHoldings();
  renderHoldingsNote();
  renderMacroDashboard();
  renderMonthlyMacroStrip();
  if (typeof markLocalVaultDirty === 'function') markLocalVaultDirty();
}
function setHoldings(h, { markDirty = false } = {}) {
  savedHoldings = sanitizeHoldings(h);
  persistHoldings();
  fillHoldingsForm();
  renderHoldingsNote();
  renderMacroDashboard();
  if (markDirty && typeof markLocalVaultDirty === 'function') markLocalVaultDirty();
}
function getHoldings() { return savedHoldings ? Object.assign({}, savedHoldings) : null; }
function renderHoldingsNote() {
  const el = document.getElementById('holdingsSavedNote');
  if (!el) return;
  el.textContent = savedHoldings
    ? `已保存你的持仓（${savedHoldings.updatedAt.slice(0, 10) || '本机'}），会加密同步到其他设备，并用于市场页的黄金偏离判断。点上面的示例按钮只做演示，不会覆盖已保存的持仓。`
    : '在上面填入你的真实持仓后会自动保存并加密同步；市场页的黄金偏离规则会用它来判断。';
}

// ---------- calibration ----------
function calcEcy() {
  const cape = macroVal('cape'), real = macroVal('real10');
  if (!cape || !real || !(cape.last > 0)) return null;
  const ey = 100 / cape.last;
  return { ey, real: real.last, ecy: ey - real.last, cape: cape.last };
}

function macroCalibration() {
  const C = MACRO_RULE_CFG;
  const cape = macroVal('cape'), real = macroVal('real10'), ecy = calcEcy();
  const eqAdj = cape ? -Math.min(0.02, Math.max(0, (cape.last - 25) * 0.001)) : 0;
  const bondAdj = real ? Math.max(-0.01, Math.min(0.015, (real.last - C.real10.modelReal) / 100)) : 0;
  return {
    muAdj: [eqAdj, 0, bondAdj, 0, 0], eqAdj, bondAdj,
    text: `核心股 ${fmtPp(eqAdj)} · 美债 ${fmtPp(bondAdj)}`,
    basis: `${ecy ? `ECY ${fmtSigned(ecy.ecy, 2)}% · ` : ''}CAPE ${cape ? cape.last.toFixed(1) : '—'} · 10 年实际利率 ${real ? real.last.toFixed(2) + '%' : '—'}`
  };
}

function latestLiquid() {
  if (typeof monthlyLogs === 'undefined' || !monthlyLogs.length) return null;
  const last = monthlyLogs.slice().sort((a, b) => String(a.month).localeCompare(String(b.month))).pop();
  return { month: last.month, liquid: (Number(last.nonSrs) || 0) + (Number(last.srs) || 0) };
}
function fireGate() {
  const C = MACRO_RULE_CFG.cape, cape = macroVal('cape'), e = calcEcy();
  const high = Boolean((cape && cape.last > C.trigger) || (e && e.ecy < C.ecyTrigger));
  return { gate: high ? C.gateHigh : C.gateBase, high };
}

// ---------- rules ----------
function evaluateMacroRules() {
  const C = MACRO_RULE_CFG;
  const rules = [];
  const stale = m => { const d = daysSince(m && m.as_of); return d !== null && d > C.staleDays; };

  // 1. US equity valuation & Excess CAPE Yield (ECY)
  const cape = macroVal('cape');
  if (cape) {
    const v = cape.last, e = calcEcy();
    const st = (v > C.cape.trigger || (e && e.ecy < C.cape.ecyTrigger)) ? 'trigger'
      : ((v > C.cape.watch || (e && e.ecy < C.cape.ecyWatch)) ? 'watch' : 'ok');
    const g = fireGate(), liq = latestLiquid();
    const gateLine = liq ? `流动资产 ${wanS(liq.liquid)}（${liq.month}）/ 门槛 ${wanS(g.gate)}，完成 ${Math.round(liq.liquid / g.gate * 100)}%` : `弹性 FIRE 门槛 ${wanS(g.gate)}`;
    rules.push({
      id: 'cape', name: '美股估值与赔率', metric: e ? `ECY · CAPE ${v.toFixed(1)}` : '席勒 CAPE',
      value: e ? `${fmtSigned(e.ecy, 2)}%` : v.toFixed(1), status: st,
      threshold: `ECY < ${C.cape.ecyTrigger}% 或 CAPE > ${C.cape.trigger} 触发`,
      action: st === 'trigger' ? '不择时减股；进攻仓（XND 等）≤ 5%；2027 建仓严格分 4–6 期不梭哈；34.5 岁弹性 FIRE 门槛从 171 万提到 190 万'
        : st === 'watch' ? '维持配置；弹性 FIRE 门槛仍按 171 万，但不要提前辞职' : '赔率正常：照常执行；弹性 FIRE 门槛 171 万',
      sub: `${e ? `盈利收益率 ${e.ey.toFixed(2)}% − 实际利率 ${e.real.toFixed(2)}% · ` : ''}${gateLine}`,
      tilt: 0, src: cape.src + '（月度，手动）', asOf: cape.as_of, stale: stale(cape), editable: 'cape'
    });
  }

  // 2. Real yield & 5Y5Y inflation anchor safety valve
  const real = macroVal('real10');
  if (real) {
    const v = real.last;
    const nom = macroVal('nom10');
    const infl = macroVal('infl5y5y');
    const inflHigh = Boolean(infl && infl.last > C.real10.inflTrigger);
    const inflWatch = Boolean(infl && infl.last > C.real10.inflWatch);
    let st = 'ok', action = '债券维持目标权重；新币安全垫继续滚 T-bill', tilt = 0;
    if (inflHigh) {
      st = 'trigger'; tilt = 0;
      action = '通胀预期脱锚（5Y5Y > 2.75%）：冻结加长久期美债，不挪用新币安全垫加 CBU0；守住黄金 15% 与短久期 T-bill';
    } else if (v > C.real10.trigger) {
      st = 'trigger'; tilt = C.real10.bondTiltPp;
      action = inflWatch
        ? `实际利率高但通胀预期略抬头（5Y5Y 2.5–2.75%）：优先用 2–5 年 SGS 阶梯而非拉长美债久期，加债 ≤ ${C.real10.bondTiltPp}pp（合计 ≤ ${C.real10.bondCapPct}%）`
        : `通胀锚稳且实际利率高：债券可从新币安全垫多挪 ≤ ${C.real10.bondTiltPp}pp 锁定收益（CBU0 或 SGS 阶梯），债券合计 ≤ ${C.real10.bondCapPct}%`;
    } else if (v >= C.real10.watch) {
      st = 'watch';
      action = inflWatch
        ? '实际利率中等且通胀预期偏高：不加长久期，到期 T-bill 优先继续滚短端'
        : '实际利率不低：到期的 T-bill 可以换成 2–5 年 SGS 阶梯';
    } else if (v < C.real10.low) {
      st = 'trigger'; tilt = 0;
      action = '实际利率很低：债券回到目标权重，安全垫只用 T-bill，不加长久期';
    } else if (inflWatch) {
      st = 'watch'; tilt = 0;
      action = '通胀预期偏高（5Y5Y > 2.5%）：暂不加长久期债券，守住黄金与新币安全垫';
    }
    const subParts = [];
    if (nom) subParts.push(`名义 10 年期 ${nom.last.toFixed(2)}%`);
    if (infl && typeof infl.be10 === 'number') subParts.push(`10Y BE ${infl.be10.toFixed(2)}%`);
    if (typeof real.chg1y === 'number') subParts.push(`一年变化 ${real.chg1y >= 0 ? '+' : ''}${real.chg1y.toFixed(2)}`);
    rules.push({
      id: 'real10', name: '实际利率与通胀锚',
      metric: infl ? `10Y TIPS · 5Y5Y ${infl.last.toFixed(2)}%` : '10 年期 TIPS',
      value: `${v.toFixed(2)}%`, status: st,
      threshold: `> ${C.real10.trigger}% 加债 · 5Y5Y > ${C.real10.inflTrigger}% 冻结久期`,
      action, tilt,
      sub: subParts.join(' · '),
      spark: real.spark, src: real.src, asOf: real.as_of, stale: stale(real)
    });
  }

  // 3. Stock-bond correlation
  const sb = macroLive && macroLive.stock_bond_corr;
  const ge = macroLive && macroLive.gold_equity_corr;
  if (sb && typeof sb.last === 'number') {
    const v = sb.last;
    const st = v > C.stockBond.trigger ? 'trigger' : (v > C.stockBond.watch ? 'watch' : 'ok');
    rules.push({
      id: 'stockBond', name: '股债相关性', metric: '3 年滚动（周）', value: v.toFixed(2), status: st,
      threshold: `> ${C.stockBond.trigger} 触发`,
      action: st === 'trigger' ? '债券对冲变弱：黄金保持 12–15%，T-bill 安全垫不减，不用加债来降风险'
        : st === 'watch' ? '对冲效果一般：维持黄金与安全垫目标' : '债券对冲正常：按目标权重执行',
      sub: ge && typeof ge.last === 'number' ? `黄金与全球股 1 年相关性 ${ge.last.toFixed(2)}（长期接近 0）` : '',
      tilt: 0, src: sb.src + ' · ' + (sb.window || ''), asOf: sb.as_of, stale: stale(sb)
    });
  } else {
    rules.push({ id: 'stockBond', name: '股债相关性', metric: '3 年滚动（周）', value: '—', status: 'na', threshold: `> ${C.stockBond.trigger} 触发`, action: '等待下一次每日快照计算（SPY / IEF 周收益）', tilt: 0, src: 'Yahoo', asOf: '' });
  }

  // 4. Gold vs target (needs the saved holdings)
  const igln = typeof ETF_LIST !== 'undefined' ? ETF_LIST.find(x => x.ticker === 'IGLN.L') : null;
  const ddLine = igln ? `IGLN 距 52 周高点 ${igln.dd.toFixed(1)}%` : '';
  if (savedHoldings) {
    const h = savedHoldings;
    const tot = h.core + h.scv + h.bond + h.cash + h.gold;
    const w = h.gold / tot * 100;
    const target = getWeightsForAge(h.age, 'myplan')[4];
    const dev = w - target;
    const gap = Math.abs(dev) / 100 * tot;
    let st = 'ok', action = '在目标附近，不用动';
    if (dev <= -C.gold.band) { st = 'trigger'; action = `低于目标 ${Math.abs(dev).toFixed(1)}pp：按纪律补回约 S$${(Math.round(gap / 100) * 100).toLocaleString()}（优先用新增资金），不因今年下跌而降低目标`; }
    else if (dev >= C.gold.band) { st = 'trigger'; action = `高于目标 ${dev.toFixed(1)}pp：卖出约 S$${(Math.round(gap / 100) * 100).toLocaleString()} 回到目标`; }
    else if (Math.abs(dev) >= C.gold.band / 2) { st = 'watch'; action = '略有偏离：下次投入时顺手往目标方向补'; }
    rules.push({
      id: 'gold', name: '黄金相对目标', metric: `${h.age} 岁目标 ${target.toFixed(1)}%`, value: `${w.toFixed(1)}%`, status: st,
      threshold: `偏离 ±${C.gold.band}pp 触发`, action, sub: `${ddLine} · 持仓更新于 ${h.updatedAt.slice(0, 10) || '—'}`,
      tilt: 0, src: '你保存的持仓', asOf: h.updatedAt.slice(0, 10), stale: daysSince(h.updatedAt.slice(0, 10)) > 45, needsHoldings: false
    });
  } else {
    rules.push({ id: 'gold', name: '黄金相对目标', metric: '需要你的持仓', value: '—', status: 'na', threshold: `偏离 ±${C.gold.band}pp 触发`, action: '在「我的计划 → 再平衡」填入真实持仓后自动判断', sub: ddLine, tilt: 0, src: '', asOf: '', needsHoldings: true });
  }

  // 5. RMB
  const cnh = macroVal('usdcnh');
  if (cnh) {
    const v = cnh.last;
    let st = 'ok', action = '按需换汇，境内保持约 1.5 年人民币支出';
    if (v < C.cnh.strong) { st = 'trigger'; action = '人民币偏强：境内保持 1.5–2 年人民币支出即可，不在强势时大笔把新币换成人民币；人民币走弱时再补'; }
    else if (v > C.cnh.weak) { st = 'trigger'; action = '人民币偏弱：可从新币分批补足境内 1.5–2 年人民币储备'; }
    rules.push({
      id: 'cnh', name: '人民币', metric: /CNY/.test(cnh.src || '') ? 'USD/CNY（在岸）' : 'USD/CNH', value: v.toFixed(3), status: st,
      threshold: `< ${C.cnh.strong} 偏强 · > ${C.cnh.weak} 偏弱`, action,
      sub: typeof cnh.r3m === 'number' ? `近 3 个月 ${cnh.r3m >= 0 ? '+' : ''}${cnh.r3m.toFixed(2)}%（负数 = 人民币升值）` : '',
      spark: cnh.spark, tilt: 0, src: cnh.src, asOf: cnh.as_of, stale: stale(cnh)
    });
  }

  // 6. China PPI (manual)
  const ppi = manualVal('cnPpi');
  if (ppi) {
    const v = ppi.last;
    const st = v > C.ppi.trigger ? 'trigger' : (v > C.ppi.watch ? 'watch' : 'ok');
    rules.push({
      id: 'ppi', name: '中国商品周期', metric: `PPI 同比（${ppi.period}）`, value: `${v >= 0 ? '+' : ''}${v.toFixed(1)}%`, status: st,
      threshold: `> ${C.ppi.trigger}% 触发`,
      action: st === 'trigger' ? `趁行情好分批减持 A 股金属矿业仓，降到该账户的 ${C.ppi.metalsCapPct}% 以下，所得留作人民币支出储备`
        : st === 'watch' ? '商品回暖：不加仓周期股，按计划清理集中持仓' : '按计划在 2027 年底前清理境内集中持仓',
      sub: MACRO_MANUAL.cnCpi ? `CPI 同比 ${MACRO_MANUAL.cnCpi.last >= 0 ? '+' : ''}${MACRO_MANUAL.cnCpi.last.toFixed(1)}%` : '',
      tilt: 0, src: ppi.src + '（手动）', asOf: ppi.as_of, stale: stale(ppi), editable: 'cnPpi'
    });
  }

  // 7. Credit stress & yield curve
  const cr = macroVal('credit_hy');
  const cv = macroVal('curve10_3m');
  if (cr) {
    const ddAbs = Math.abs(Math.min(0, cr.last));
    const curveInv = Boolean(cv && cv.last < C.credit.curveInvert);
    const curveUninv = Boolean(cv && typeof cv.min1y === 'number' && cv.min1y <= C.credit.curveReboundMin && cv.last >= 0);
    let st = 'ok';
    let action = '信用市场平稳：若股市回撤多属估值或事件扰动，按纪律执行再平衡与定投';
    if (ddAbs >= C.credit.trigger) {
      st = 'trigger';
      action = '信用利差显著走阔（衰退/流动性压力）：严守不加杠杆、不盲目抄底；确认新币现金桶够 2.5–3 年；临近 34.5 岁暂缓辞职';
    } else if (ddAbs >= C.credit.watch || curveInv || curveUninv) {
      st = 'watch';
      if (ddAbs >= C.credit.watch) action = '信用利差偏紧：保持定投纪律但不提前梭哈，确认应急金与现金桶到位';
      else if (curveInv) action = '收益率曲线倒挂（10Y−3M < 0）但信用尚稳：不做择时，提高衰退警惕';
      else action = '曲线刚解除倒挂（牛陡期）：历史上衰退易在此时浮现，暂缓大额进攻操作';
    }
    const subParts = [];
    if (cv) {
      subParts.push(`10Y−3M ${fmtSigned(cv.last, 2)}%`);
      if (typeof cv.spread2y === 'number') subParts.push(`10Y−2Y ${fmtSigned(cv.spread2y, 2)}%`);
    }
    if (typeof cr.r1m === 'number') subParts.push(`HYG/IEI 近 1 月 ${fmtSigned(cr.r1m, 2)}%`);
    rules.push({
      id: 'credit', name: '信用压力与曲线', metric: 'HYG/IEI 52 周回撤',
      value: `${cr.last.toFixed(2)}%`, status: st,
      threshold: `≤ −${C.credit.trigger}% 触发 · ≤ −${C.credit.watch}% 或倒挂观察`,
      action, sub: subParts.join(' · '),
      spark: cr.spark, tilt: 0, src: cr.src, asOf: cr.as_of, stale: stale(cr)
    });
  } else {
    rules.push({
      id: 'credit', name: '信用压力与曲线', metric: 'HYG/IEI 52 周回撤', value: '—', status: 'na',
      threshold: `≤ −${C.credit.trigger}% 触发 · ≤ −${C.credit.watch}% 或倒挂观察`,
      action: '等待下一次每日快照计算（HYG/IEI 与美债利差）', tilt: 0, src: 'Yahoo / US Treasury', asOf: ''
    });
  }

  // 8. Equity drawdown breaker
  const vwra = typeof ETF_LIST !== 'undefined' ? ETF_LIST.find(x => x.ticker === 'VWRA.L') : null;
  if (vwra) {
    const dd = Math.abs(vwra.dd);
    const st = dd >= C.drawdown.trigger ? 'trigger' : (dd >= C.drawdown.watch ? 'watch' : 'ok');
    const sub = (dd >= C.drawdown.watch && cr)
      ? `信用对照：HYG/IEI ${cr.last.toFixed(2)}%（${Math.abs(Math.min(0, cr.last)) >= C.credit.trigger ? '信用同步承压 · 偏周期/衰退熊市' : '信用尚稳 · 偏事件/估值回调'}）`
      : '';
    rules.push({
      id: 'drawdown', name: '全球股回撤', metric: 'VWRA 距 52 周高点', value: `${vwra.dd.toFixed(1)}%`, status: st,
      threshold: `≥ ${C.drawdown.trigger}% 熔断`,
      action: st === 'trigger' ? '熔断：当年不卖股，从新币现金桶和超配固收取钱；有新增资金优先买股'
        : st === 'watch' ? '接近熔断线：确认现金桶够 2.5 年支出' : '未触发',
      sub, tilt: 0, src: 'Yahoo VWRA.L', asOf: (typeof document !== 'undefined' && document.getElementById('etfLatestDate') || {}).textContent || '', stale: false
    });
  }
  return rules;
}

function evaluateRegimeMatrix(rules) {
  const C = MACRO_RULE_CFG;
  const capeRule = rules.find(r => r.id === 'cape');
  const creditRule = rules.find(r => r.id === 'credit');
  const drawRule = rules.find(r => r.id === 'drawdown');
  const ecyObj = calcEcy();
  const infl = macroVal('infl5y5y');
  const inflVal = infl ? infl.last : null;
  const cr = macroVal('credit_hy');
  const vixRatio = (macroVix && typeof macroVix.ratio === 'number') ? macroVix.ratio : null;
  const vwra = typeof ETF_LIST !== 'undefined' ? ETF_LIST.find(x => x.ticker === 'VWRA.L') : null;
  const vwraDd = vwra && typeof vwra.dd === 'number' ? Math.abs(vwra.dd) : 0;

  let slow = 'neutral';
  if ((capeRule && capeRule.status === 'trigger') || (inflVal !== null && inflVal > C.real10.inflTrigger)) slow = 'fragile';
  else if (capeRule && capeRule.status === 'ok' && ecyObj && ecyObj.ecy > 3.5 && !(inflVal !== null && inflVal > C.real10.inflWatch)) slow = 'favorable';

  let fast = 'calm';
  if ((creditRule && creditRule.status === 'trigger') || (drawRule && drawRule.status === 'trigger') || (vixRatio !== null && vixRatio > 1.05 && vwraDd >= 10)) fast = 'high';
  else if ((creditRule && creditRule.status === 'watch') || (drawRule && drawRule.status === 'watch') || (vixRatio !== null && vixRatio > 1.0)) fast = 'elevated';

  const matrix = {
    fragile: {
      calm: { quadrant: '高位钝化区', tone: 'amber', posture: '不择时减股；进攻仓 ≤ 5%；用 190 万高门槛；通胀锚稳则借高 TIPS 锁 ≤ 3pp 固收；2027 建仓严格分 4–6 期。' },
      elevated: { quadrant: '高位脆弱 · 波动抬头', tone: 'amber', posture: '不择时减股且严控进攻仓 ≤ 5%；保持 190 万高门槛，密切跟踪信用利差与现金桶冗余。' },
      high: { quadrant: '高估 + 压力释放区', tone: 'rose', posture: '严守 15% 熔断不卖股、绝不加杠杆抄底；确认 2.5–3 年新币现金桶到位，临近 34.5 岁暂缓辞职。' }
    },
    favorable: {
      calm: { quadrant: '健康扩张区', tone: 'emerald', posture: '赔率佳且信用平稳：标准执行计划，弹性 FIRE 门槛回 171 万，正常推进 40% AVGS 滑行。' },
      elevated: { quadrant: '赔率佳 · 常规震荡', tone: 'emerald', posture: '弹性 FIRE 门槛回 171 万，正常执行定投与 AVGS 滑行，回调下沿可顺手补仓。' },
      high: { quadrant: '恐慌错杀 · 逆向区', tone: 'emerald', posture: '赔率极佳且市场恐慌：守住现金桶不被动卖股，最值得用新增资金或超配现金逆向补足全球股与 AVGS。' }
    },
    neutral: {
      calm: { quadrant: '中性常规区', tone: 'emerald', posture: '宏观无明显逆风，按目标配置与季度再平衡节奏照常执行。' },
      elevated: { quadrant: '中性赔率 · 观察区', tone: 'amber', posture: '按目标权重执行、不做额外择时，提前核对新币安全垫与应急金。' },
      high: { quadrant: '中性赔率 · 压力冲击', tone: 'rose', posture: '若仅波动飙升而信用稳，按纪律定投；若信用同步走阔，启动熔断抽现金桶、暂停进攻仓。' }
    }
  };

  const cell = matrix[slow][fast];
  const slowWord = slow === 'fragile' ? '脆弱/高估' : (slow === 'favorable' ? '赔率佳' : '中性');
  const slowMeta = [ecyObj ? `ECY ${fmtSigned(ecyObj.ecy, 2)}%` : '', inflVal !== null ? `5Y5Y ${inflVal.toFixed(2)}%` : ''].filter(Boolean).join(' · ');
  const fastWord = fast === 'high' ? '高压力' : (fast === 'elevated' ? '警惕' : '平稳');
  const fastMeta = [cr ? `HYG/IEI ${cr.last.toFixed(2)}%` : '', vixRatio !== null ? `VIX/3M ${vixRatio.toFixed(3)}` : '', vwra ? `VWRA ${vwra.dd.toFixed(1)}%` : ''].filter(Boolean).join(' · ');

  return {
    slow,
    fast,
    quadrant: cell.quadrant,
    tone: cell.tone,
    posture: cell.posture,
    slowText: slowMeta ? `${slowWord}（${slowMeta}）` : slowWord,
    fastText: fastMeta ? `${fastWord}（${fastMeta}）` : fastWord
  };
}

function nextQuarterlyReview() {
  const last = decisionJournal.filter(e => e.type === '季度检查').map(e => e.date).sort().pop();
  if (!last) return { due: todayIso(), days: 0, last: null };
  const due = addDaysIso(last, 91);
  return { due, days: daysBetween(todayIso(), due), last };
}
function pendingReviews() {
  const t = todayIso();
  return decisionJournal.filter(e => e.reviewOn && e.reviewOn <= t && !e.outcome);
}

// ---------- rendering ----------
function sparkSvg(arr, stroke) {
  if (!Array.isArray(arr) || arr.length < 3) return '';
  const min = Math.min(...arr), max = Math.max(...arr), span = Math.max(1e-9, max - min);
  const pts = arr.map((v, i) => `${(i / (arr.length - 1) * 200).toFixed(1)},${(26 - (v - min) / span * 22).toFixed(1)}`).join(' ');
  return `<svg class="w-full h-7" viewBox="0 0 200 28" preserveAspectRatio="none" aria-hidden="true"><polyline fill="none" stroke="${stroke}" stroke-width="1.8" points="${pts}"/></svg>`;
}

function renderMacroDashboard() {
  const grid = document.getElementById('macroRuleGrid');
  if (!grid) return;
  const rules = evaluateMacroRules();
  const C = MACRO_RULE_CFG;
  const trig = rules.filter(r => r.status === 'trigger');
  const tilt = Math.min(C.maxTiltPp, trig.reduce((a, r) => a + (r.tilt || 0), 0));
  const q = nextQuarterlyReview();
  const pend = pendingReviews();

  document.getElementById('macroSummaryPills').innerHTML = [
    `<span class="px-2.5 py-1 rounded-full text-[11px] font-bold ${trig.length ? 'bg-rose-100 text-rose-700' : 'bg-emerald-100 text-emerald-800'}">${trig.length} 条规则触发</span>`,
    `<span class="px-2.5 py-1 rounded-full text-[11px] font-bold bg-slate-100 text-slate-700 num">宏观倾斜 ${tilt} / ±${C.maxTiltPp}pp</span>`,
    `<span class="px-2.5 py-1 rounded-full text-[11px] font-bold ${q.days <= 0 ? 'bg-amber-100 text-amber-800' : 'bg-slate-100 text-slate-700'}">${q.last ? (q.days <= 0 ? '季度检查已到期' : `下次季度检查 ${q.due}`) : '还没做过季度检查'}</span>`,
    pend.length ? `<span class="px-2.5 py-1 rounded-full text-[11px] font-bold bg-amber-100 text-amber-800">${pend.length} 条决策待复盘</span>` : ''
  ].join('');

  const regimeBox = document.getElementById('macroRegimeBar');
  if (regimeBox) {
    const reg = evaluateRegimeMatrix(rules);
    const pillMap = {
      rose: 'bg-rose-100 text-rose-800',
      amber: 'bg-amber-100 text-amber-800',
      emerald: 'bg-emerald-100 text-emerald-800'
    };
    regimeBox.innerHTML = `
      <div class="rounded-xl border border-slate-200 bg-slate-50/70 p-3 flex flex-col lg:flex-row lg:items-center justify-between gap-2.5 text-xs">
        <div class="flex flex-wrap items-center gap-1.5">
          <span class="px-2 py-0.5 rounded-full text-[11px] font-bold ${pillMap[reg.tone] || 'bg-slate-200 text-slate-800'}">${escHtml(reg.quadrant)}</span>
          <span class="px-2 py-0.5 rounded-md bg-white border border-slate-200 text-slate-700 num">慢变量：${escHtml(reg.slowText)}</span>
          <span class="px-2 py-0.5 rounded-md bg-white border border-slate-200 text-slate-700 num">快变量：${escHtml(reg.fastText)}</span>
        </div>
        <p class="text-[11px] text-slate-700 leading-relaxed">${escHtml(reg.posture)}</p>
      </div>`;
  }

  const todo = document.getElementById('macroTodo');
  todo.innerHTML = trig.length ? `
    <div class="rounded-xl border border-rose-200 bg-rose-50/50 p-3.5">
      <div class="text-xs font-bold text-rose-900 mb-2">现在该做的事（规则已触发，按事先写好的动作执行）</div>
      <ol class="space-y-1.5">
        ${trig.map((r, i) => `
          <li class="flex items-start justify-between gap-3 text-xs text-slate-800">
            <span class="leading-relaxed"><strong class="text-rose-800">${i + 1}. ${escHtml(r.name)}</strong>（${escHtml(r.value)}）：${escHtml(r.action)}</span>
            <button type="button" data-journal-rule="${r.id}" class="shrink-0 px-2 py-1 rounded-md text-[11px] font-bold bg-white border border-rose-200 text-rose-700 hover:bg-rose-100">记录决策</button>
          </li>`).join('')}
      </ol>
    </div>` : `<div class="rounded-xl border border-emerald-200 bg-emerald-50/60 p-3 text-xs text-emerald-900 font-semibold">没有规则触发：照常执行计划，不需要因为宏观做任何操作。</div>`;

  grid.innerHTML = rules.map(r => {
    const s = STATUS_STYLE[r.status];
    return `
    <article class="p-3.5 rounded-xl border ${s.ring} flex flex-col gap-1.5" data-rule="${r.id}">
      <div class="flex items-center justify-between gap-2 text-xs">
        <span class="font-bold text-slate-800">${escHtml(r.name)} <em class="not-italic font-normal text-slate-400">${escHtml(r.metric)}</em></span>
        <span class="px-2 py-0.5 rounded-full text-[10px] font-bold shrink-0 ${s.cls}">${s.label}</span>
      </div>
      <div class="flex items-baseline justify-between gap-2">
        <strong class="text-xl font-extrabold text-slate-900 num">${escHtml(r.value)}</strong>
        <span class="text-[10px] text-slate-500 text-right">${escHtml(r.threshold)}</span>
      </div>
      ${sparkSvg(r.spark, r.status === 'trigger' ? '#e11d48' : '#64748b')}
      <p class="text-[11px] leading-relaxed text-slate-700">${escHtml(r.action)}</p>
      ${r.sub ? `<p class="text-[10px] text-slate-500 num">${escHtml(r.sub)}</p>` : ''}
      <div class="mt-auto pt-1 flex items-center justify-between gap-2 text-[10px] text-slate-400">
        <span class="truncate">${escHtml(r.src)}${r.asOf ? ' · ' + escHtml(r.asOf) : ''}</span>
        ${r.stale ? '<span class="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 font-bold shrink-0">待更新</span>' : ''}
        ${r.needsHoldings ? '<button type="button" data-goto-holdings="1" class="px-1.5 py-0.5 rounded bg-slate-900 text-white font-bold shrink-0">去录入</button>' : ''}
        ${r.editable ? `<button type="button" data-edit-macro="${r.editable}" class="px-1.5 py-0.5 rounded bg-white border border-slate-300 text-slate-700 font-bold shrink-0">更新</button>` : ''}
      </div>
      ${r.editable ? `
      <form data-macro-form="${r.editable}" class="hidden flex flex-wrap items-center gap-1.5 pt-1 text-[11px]">
        <input name="v" type="number" step="0.1" required placeholder="${r.editable === 'cape' ? 'CAPE，如 39.8' : 'PPI 同比 %'}" class="w-24 px-2 py-1 rounded border border-slate-300 bg-white num" />
        ${r.editable === 'cnPpi' ? '<input name="p" type="month" required class="px-2 py-1 rounded border border-slate-300 bg-white num" />' : ''}
        <button type="submit" class="px-2 py-1 rounded bg-slate-900 text-white font-bold">保存</button>
        <span class="text-[10px] text-slate-400">${r.editable === 'cape' ? '来源：multpl.com 或 Shiller 数据' : '来源：国家统计局月度发布'}</span>
      </form>` : ''}
    </article>`;
  }).join('');

  const ctx = [];
  const fed = macroLive && macroLive.fed_upper;
  if (fed && typeof fed.last === 'number') ctx.push(`联邦基金利率上限 ${fed.last.toFixed(2)}%（${fed.as_of}）`);
  const infl = macroVal('infl5y5y');
  if (infl && typeof infl.last === 'number') ctx.push(`5Y5Y 通胀预期 ${infl.last.toFixed(2)}%（10Y BE ${typeof infl.be10 === 'number' ? infl.be10.toFixed(2) + '%' : '—'}）`);
  const cv = macroVal('curve10_3m');
  if (cv && typeof cv.last === 'number') ctx.push(`曲线 10Y−3M ${fmtSigned(cv.last, 2)}%${typeof cv.spread2y === 'number' ? ` · 10Y−2Y ${fmtSigned(cv.spread2y, 2)}%` : ''}`);
  if (MACRO_MANUAL.mas) ctx.push(`MAS：${MACRO_MANUAL.mas.text}（${MACRO_MANUAL.mas.as_of}）`);
  if (typeof LIVE_USDSGD === 'number') ctx.push(`USD/SGD ${LIVE_USDSGD.toFixed(4)}`);
  const cal = macroCalibration();
  ctx.push(`模型校准：${cal.text}（依据 ${cal.basis}）`);
  document.getElementById('macroContextRow').innerHTML = ctx.map(t => `<span class="px-2 py-1 rounded-md bg-slate-100 text-slate-600 num">${escHtml(t)}</span>`).join('');

  renderMacroImpact();
}

function scheduleMacroImpact() {
  if (macroImpactCache || macroImpactTimer) return;
  macroImpactTimer = setTimeout(() => {
    macroImpactTimer = null;
    try {
      const plan = getMyPlan();
      const cal = macroCalibration();
      const run = (wKey, muAdj) => simulateSandbox({ ...plan, wKey, muAdj });
      macroImpactCache = {
        key: cal.text + '|' + JSON.stringify(plan),
        cal,
        base: { uip: run('UIP_Base', null), stag: run('Stagfl_Dual', null) },
        adj: { uip: run('UIP_Base', cal.muAdj), stag: run('Stagfl_Dual', cal.muAdj) }
      };
    } catch (e) { macroImpactCache = { error: String(e && e.message || e) }; }
    renderMacroImpact();
  }, 60);
}

function renderMacroImpact() {
  const box = document.getElementById('macroImpact');
  if (!box) return;
  const cal = macroCalibration();
  const key = cal.text + '|' + JSON.stringify(getMyPlan());
  if (macroImpactCache && macroImpactCache.key !== key) macroImpactCache = null;
  const view = document.getElementById('view-etfs');
  if (!macroImpactCache) {
    box.innerHTML = '<div class="text-xs text-slate-500">正在用你的计划估算宏观影响…</div>';
    if (view && view.classList.contains('active')) scheduleMacroImpact();
    return;
  }
  if (macroImpactCache.error) { box.innerHTML = `<div class="text-xs text-rose-600">估算失败：${escHtml(macroImpactCache.error)}</div>`; return; }
  const { base, adj } = macroImpactCache;
  const ce = r => (r.ce / 10000).toFixed(2) + ' 万';
  const dp = r => r.deplPct.toFixed(1) + '%';
  const dDepl = adj.stag.deplPct - base.stag.deplPct;
  const verdict = dDepl >= 2
    ? `按当前估值和利率，滞胀世界耗尽率多出约 ${dDepl.toFixed(1)}pp。调配置只能挽回一小部分，主要靠规则消化：弹性 FIRE 门槛提高、守住地板、退休初期兼职。`
    : dDepl <= -1 ? '当前宏观环境对你的计划略有利，按计划执行即可。' : '当前宏观环境对计划影响不大，按计划执行即可。';
  box.innerHTML = `
    <div class="flex flex-col lg:flex-row gap-4">
      <div class="overflow-x-auto rounded-xl border border-slate-200 lg:w-3/5">
        <table class="min-w-full text-xs">
          <thead class="bg-slate-50 text-[11px] text-slate-600"><tr>
            <th class="px-3 py-2 text-left">「${escHtml(getMyPlan().label)}」</th>
            <th class="px-3 py-2 text-right">均衡世界 CE</th>
            <th class="px-3 py-2 text-right">滞胀世界 CE</th>
            <th class="px-3 py-2 text-right">滞胀耗尽率</th>
          </tr></thead>
          <tbody class="divide-y divide-slate-100 num">
            <tr><td class="px-3 py-2">模型基准</td><td class="px-3 py-2 text-right">${ce(base.uip)}</td><td class="px-3 py-2 text-right">${ce(base.stag)}</td><td class="px-3 py-2 text-right">${dp(base.stag)}</td></tr>
            <tr class="font-bold"><td class="px-3 py-2">按当前宏观校准<div class="font-normal text-[10px] text-slate-500">${escHtml(macroImpactCache.cal.text)}</div></td><td class="px-3 py-2 text-right">${ce(adj.uip)}</td><td class="px-3 py-2 text-right">${ce(adj.stag)}</td><td class="px-3 py-2 text-right ${dDepl >= 2 ? 'text-rose-600' : ''}">${dp(adj.stag)}</td></tr>
          </tbody>
        </table>
      </div>
      <div class="lg:w-2/5 text-xs text-slate-700 leading-relaxed space-y-2">
        <p>${escHtml(verdict)}</p>
        <p class="text-[11px] text-slate-500">校准方法：CAPE 每高于 25 一点，核心股预期回报少 0.1pp（最多 2pp）；10 年实际利率比模型隐含的 ${MACRO_RULE_CFG.real10.modelReal}% 高多少，美债就多多少（−1 到 +1.5pp）。400 条路径快速估算，压力测试页用同样的校准。</p>
        <button type="button" id="macroOpenStressBtn" class="px-3 py-1.5 rounded-lg text-xs font-bold bg-slate-900 text-white hover:bg-slate-800">在压力测试里打开（已开宏观校准）→</button>
      </div>
    </div>`;
  document.getElementById('macroOpenStressBtn').addEventListener('click', () => {
    applySandboxPreset(getMyPlan());
    const t = document.getElementById('sbMacroToggle');
    if (t) t.checked = true;
    runBrowserSandbox();
    switchTab('stress');
  });
}

function renderMonthlyMacroStrip() {
  const el = document.getElementById('macroStrip');
  if (!el) return;
  const rules = evaluateMacroRules();
  const trig = rules.filter(r => r.status === 'trigger');
  const q = nextQuarterlyReview();
  const pend = pendingReviews();
  const parts = [
    trig.length ? `<strong class="text-rose-700">${trig.length} 条宏观规则触发</strong>：${trig.map(r => escHtml(r.name)).join('、')}` : '<strong class="text-emerald-700">宏观规则均未触发</strong>',
    q.last ? (q.days <= 0 ? '<strong class="text-amber-700">季度检查已到期</strong>' : `下次季度检查 ${q.due}（${q.days} 天后）`) : '<strong class="text-amber-700">还没做过季度检查</strong>',
    pend.length ? `<strong class="text-amber-700">${pend.length} 条决策待复盘</strong>` : ''
  ].filter(Boolean);
  el.innerHTML = `
    <div class="flex items-start gap-3 min-w-0">
      <div class="w-8 h-8 rounded-lg bg-slate-900 text-white flex items-center justify-center shrink-0"><i data-lucide="gauge" class="w-4 h-4"></i></div>
      <div class="text-xs text-slate-700 leading-relaxed">${parts.join('<span class="mx-1.5 text-slate-300">·</span>')}</div>
    </div>
    <button type="button" id="macroStripBtn" class="px-3 py-1.5 rounded-lg text-xs font-bold bg-slate-100 text-slate-800 hover:bg-slate-200 shrink-0 self-start sm:self-center">查看仪表盘 →</button>`;
  if (window.lucide && typeof window.lucide.createIcons === 'function') window.lucide.createIcons();
  document.getElementById('macroStripBtn').addEventListener('click', () => {
    switchTab('etfs');
    setTimeout(() => document.getElementById('macroDashCard').scrollIntoView({ behavior: 'smooth', block: 'start' }), 80);
  });
}

function updateSbMacroLabel() {
  const el = document.getElementById('sbMacroLbl');
  if (el) el.textContent = macroCalibration().text;
}

function applyMacroSnapshot(snap) {
  if (snap && snap.macro && typeof snap.macro === 'object') macroLive = snap.macro;
  macroVix = (snap && snap.vix && typeof snap.vix === 'object') ? snap.vix : null;
  macroImpactCache = null;
  renderMacroDashboard();
  renderMonthlyMacroStrip();
  updateSbMacroLabel();
}

function onViewShown(id) {
  if (id === 'etfs') renderMacroImpact();
}

// ---------- decision journal ----------
function sanitizeJournalEntry(e) {
  if (!e || typeof e !== 'object') return null;
  const str = (v, n) => typeof v === 'string' ? v.slice(0, n) : '';
  const dateOk = v => /^\d{4}-\d{2}-\d{2}$/.test(v || '') ? v : '';
  const out = {
    id: str(e.id, 40) || ('j' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)),
    date: dateOk(e.date) || todayIso(),
    type: JOURNAL_TYPES.includes(e.type) ? e.type : '其他',
    title: str(e.title, 200),
    reason: str(e.reason, 2000),
    expect: str(e.expect, 1000),
    reviewOn: dateOk(e.reviewOn),
    outcome: str(e.outcome, 2000),
    verdict: ['符合预期', '部分符合', '不符合'].includes(e.verdict) ? e.verdict : '',
    reviewedAt: dateOk(e.reviewedAt),
    macro: null
  };
  if (e.macro && typeof e.macro === 'object') {
    out.macro = {
      triggered: Array.isArray(e.macro.triggered) ? e.macro.triggered.slice(0, 10).map(x => str(x, 60)) : [],
      values: e.macro.values && typeof e.macro.values === 'object'
        ? Object.fromEntries(Object.entries(e.macro.values).slice(0, 12).map(([k, v]) => [str(k, 30), str(String(v), 30)])) : {}
    };
  }
  return out.title ? out : null;
}
function loadJournal() {
  try {
    const raw = localStorage.getItem(JOURNAL_KEY);
    decisionJournal = raw ? JSON.parse(raw).map(sanitizeJournalEntry).filter(Boolean) : [];
  } catch (e) { decisionJournal = []; }
}
function saveJournal({ markDirty = true } = {}) {
  try { localStorage.setItem(JOURNAL_KEY, JSON.stringify(decisionJournal)); } catch (e) {}
  if (markDirty && typeof markLocalVaultDirty === 'function') markLocalVaultDirty();
}
function getJournal() { return decisionJournal.map(e => Object.assign({}, e)); }
function setJournal(list, { markDirty = false } = {}) {
  decisionJournal = (Array.isArray(list) ? list : []).map(sanitizeJournalEntry).filter(Boolean);
  saveJournal({ markDirty });
  renderJournal();
  renderMacroDashboard();
  renderMonthlyMacroStrip();
}
function macroSnapshotForJournal() {
  const rules = evaluateMacroRules();
  const values = {};
  rules.forEach(r => { if (r.value !== '—') values[r.name] = r.value; });
  return { triggered: rules.filter(r => r.status === 'trigger').map(r => r.name), values };
}

function prefillJournal({ type, title, reason, expect, reviewDays }) {
  const f = document.getElementById('journalForm');
  if (!f) return;
  document.getElementById('jType').value = type || '其他';
  document.getElementById('jTitle').value = title || '';
  document.getElementById('jReason').value = reason || '';
  document.getElementById('jExpect').value = expect || '';
  document.getElementById('jReviewOn').value = addDaysIso(todayIso(), reviewDays || 182);
  document.getElementById('journalFormWrap').classList.remove('hidden');
  document.getElementById('journalCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
  setTimeout(() => document.getElementById('jTitle').focus(), 300);
}

function renderJournal() {
  const list = document.getElementById('journalList');
  if (!list) return;
  const t = todayIso();
  const items = decisionJournal.slice().sort((a, b) => (b.date + b.id).localeCompare(a.date + a.id));
  document.getElementById('journalCount').textContent = `${items.length} 条`;
  if (!items.length) {
    list.innerHTML = '<div class="text-xs text-slate-500 p-3 rounded-lg border border-dashed border-slate-300">还没有记录。每次再平衡、减仓、或者决定「不操作」时记一笔：写下理由和判断标准，到期回来复盘，时间长了就能看出自己哪类判断靠谱。</div>';
    return;
  }
  list.innerHTML = items.map(e => {
    const due = e.reviewOn && e.reviewOn <= t && !e.outcome;
    const verdictCls = e.verdict === '符合预期' ? 'bg-emerald-100 text-emerald-800' : e.verdict === '不符合' ? 'bg-rose-100 text-rose-700' : 'bg-amber-100 text-amber-800';
    return `
    <article class="p-3.5 rounded-xl border ${due ? 'border-amber-300 bg-amber-50/40' : 'border-slate-200 bg-white'} space-y-1.5" data-jid="${escHtml(e.id)}">
      <div class="flex items-start justify-between gap-2">
        <div class="min-w-0">
          <div class="flex flex-wrap items-center gap-1.5 text-[10px]">
            <span class="font-bold text-slate-500 num">${e.date}</span>
            <span class="px-1.5 py-0.5 rounded bg-slate-900 text-white font-bold">${escHtml(e.type)}</span>
            ${e.outcome ? `<span class="px-1.5 py-0.5 rounded font-bold ${verdictCls}">已复盘 · ${escHtml(e.verdict || '—')}</span>` : (e.reviewOn ? `<span class="px-1.5 py-0.5 rounded font-bold ${due ? 'bg-amber-200 text-amber-900' : 'bg-slate-100 text-slate-600'}">${due ? '待复盘' : '复盘日 ' + e.reviewOn}</span>` : '')}
          </div>
          <h4 class="text-sm font-bold text-slate-900 mt-1">${escHtml(e.title)}</h4>
        </div>
        <button type="button" data-jdel="${escHtml(e.id)}" class="text-[10px] font-semibold px-2 py-1 rounded-md ${journalDeleteArm === e.id ? 'bg-rose-600 text-white' : 'text-slate-400 hover:text-rose-600'} shrink-0">${journalDeleteArm === e.id ? '确认删除' : '删除'}</button>
      </div>
      ${e.reason ? `<p class="text-xs text-slate-700 leading-relaxed"><span class="font-semibold text-slate-500">理由：</span>${escHtml(e.reason)}</p>` : ''}
      ${e.expect ? `<p class="text-xs text-slate-700 leading-relaxed"><span class="font-semibold text-slate-500">判断标准：</span>${escHtml(e.expect)}</p>` : ''}
      ${e.macro ? `<div class="flex flex-wrap gap-1 text-[10px]">${e.macro.triggered.map(n => `<span class="px-1.5 py-0.5 rounded bg-rose-50 text-rose-700 border border-rose-100">${escHtml(n)}</span>`).join('')}${Object.entries(e.macro.values).map(([k, v]) => `<span class="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 num">${escHtml(k)} ${escHtml(v)}</span>`).join('')}</div>` : ''}
      ${e.outcome ? `<p class="text-xs text-slate-800 leading-relaxed border-t border-slate-100 pt-1.5"><span class="font-semibold text-slate-500">复盘（${e.reviewedAt}）：</span>${escHtml(e.outcome)}</p>` : ''}
      ${due ? `
        <div class="border-t border-amber-200 pt-2 space-y-1.5">
          <textarea data-jout="${escHtml(e.id)}" rows="2" placeholder="结果怎样？当时的理由还成立吗？下次会怎么做？" class="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs bg-white"></textarea>
          <div class="flex flex-wrap items-center gap-2">
            <select data-jverdict="${escHtml(e.id)}" class="px-2 py-1 rounded-lg border border-slate-300 text-xs bg-white">
              <option>符合预期</option><option>部分符合</option><option>不符合</option>
            </select>
            <button type="button" data-jreview="${escHtml(e.id)}" class="px-2.5 py-1 rounded-lg text-xs font-bold bg-amber-600 text-white hover:bg-amber-700">保存复盘</button>
          </div>
        </div>` : ''}
    </article>`;
  }).join('');
}

function journalStats() {
  const done = decisionJournal.filter(e => e.outcome && e.verdict);
  if (!done.length) return '';
  const hit = done.filter(e => e.verdict === '符合预期').length;
  return `已复盘 ${done.length} 条，符合预期 ${hit} 条（${Math.round(hit / done.length * 100)}%）`;
}

function initDecisionSupport() {
  loadOverrides();
  loadHoldings();
  loadJournal();
  fillHoldingsForm();
  renderHoldingsNote();

  // Holdings: only user edits are saved (demo preset buttons set values without input events)
  let holdTimer = null;
  ['valCore', 'valScv', 'valBond', 'valCash', 'valGold', 'rbAge', 'rbSrsLocked'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('input', () => { clearTimeout(holdTimer); holdTimer = setTimeout(captureHoldingsFromForm, 600); });
  });

  // Stress-test macro toggle
  const tg = document.getElementById('sbMacroToggle');
  if (tg) tg.addEventListener('change', () => runBrowserSandbox());
  updateSbMacroLabel();

  // Dashboard actions (delegated)
  const dash = document.getElementById('macroDashCard');
  if (dash) dash.addEventListener('click', ev => {
    const rb = ev.target.closest('[data-journal-rule]');
    if (rb) {
      const r = evaluateMacroRules().find(x => x.id === rb.dataset.journalRule);
      if (r) prefillJournal({
        type: r.id === 'gold' ? '再平衡' : (r.id === 'ppi' ? '减仓' : (r.id === 'credit' ? '不操作' : '规则修订')),
        title: `${r.name}（${r.value}）：`,
        reason: `规则触发：${r.threshold}。预设动作：${r.action}`,
        expect: '', reviewDays: 182
      });
      return;
    }
    const ed = ev.target.closest('[data-edit-macro]');
    if (ed) {
      const f = dash.querySelector(`[data-macro-form="${ed.dataset.editMacro}"]`);
      if (f) { f.classList.toggle('hidden'); f.querySelector('input[name=v]').focus(); }
      return;
    }
    if (ev.target.closest('[data-goto-holdings]')) {
      switchTab('plan');
      setTimeout(() => { const el = document.getElementById('valCore'); if (el) { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); el.focus(); } }, 120);
    }
  });

  if (dash) dash.addEventListener('submit', ev => {
    const f = ev.target.closest('[data-macro-form]');
    if (!f) return;
    ev.preventDefault();
    const key = f.dataset.macroForm;
    const v = parseFloat(f.querySelector('input[name=v]').value);
    if (!isFinite(v)) return;
    const next = Object.assign({}, macroOverrides);
    if (key === 'cape') next.cape = { last: v, as_of: todayIso() };
    else next.cnPpi = { last: v, period: f.querySelector('input[name=p]').value, as_of: todayIso() };
    setMacroOverrides(next, { markDirty: true });
    showToast(key === 'cape' ? `CAPE 已更新为 ${v}` : `中国 PPI 已更新为 ${v}%`);
  });

  // Journal form
  const form = document.getElementById('journalForm');
  if (form) {
    document.getElementById('journalNewBtn').addEventListener('click', () => prefillJournal({ type: '其他', reviewDays: 182 }));
    document.getElementById('journalCancelBtn').addEventListener('click', () => document.getElementById('journalFormWrap').classList.add('hidden'));
    document.getElementById('jType').addEventListener('change', e => {
      document.getElementById('jReviewOn').value = addDaysIso(todayIso(), e.target.value === '季度检查' ? 91 : 182);
    });
    document.getElementById('journalQuarterBtn').addEventListener('click', () => {
      const snap = macroSnapshotForJournal();
      prefillJournal({
        type: '季度检查',
        title: `${quarterLabel(todayIso())} 季度宏观检查：${snap.triggered.length} 条触发`,
        reason: snap.triggered.length ? `触发：${snap.triggered.join('、')}。逐条执行或写明不执行的理由。` : '没有规则触发，照常执行。',
        expect: '', reviewDays: 91
      });
    });
    form.addEventListener('submit', ev => {
      ev.preventDefault();
      const entry = sanitizeJournalEntry({
        date: todayIso(),
        type: document.getElementById('jType').value,
        title: document.getElementById('jTitle').value.trim(),
        reason: document.getElementById('jReason').value.trim(),
        expect: document.getElementById('jExpect').value.trim(),
        reviewOn: document.getElementById('jReviewOn').value,
        macro: document.getElementById('jAttachMacro').checked ? macroSnapshotForJournal() : null
      });
      if (!entry) { showToast('请先写下决策内容'); return; }
      decisionJournal.push(entry);
      saveJournal();
      form.reset();
      document.getElementById('jAttachMacro').checked = true;
      document.getElementById('journalFormWrap').classList.add('hidden');
      renderJournal();
      renderMacroDashboard();
      renderMonthlyMacroStrip();
      document.getElementById('journalStats').textContent = journalStats();
      showToast(`已记录：${entry.title.slice(0, 24)}（复盘日 ${entry.reviewOn || '未设'}）`);
    });
    document.getElementById('journalList').addEventListener('click', ev => {
      const del = ev.target.closest('[data-jdel]');
      if (del) {
        const id = del.dataset.jdel;
        if (journalDeleteArm === id) {
          decisionJournal = decisionJournal.filter(e => e.id !== id);
          journalDeleteArm = null;
          saveJournal();
          renderMacroDashboard();
          renderMonthlyMacroStrip();
        } else {
          journalDeleteArm = id;
          setTimeout(() => { if (journalDeleteArm === id) { journalDeleteArm = null; renderJournal(); } }, 4000);
        }
        renderJournal();
        return;
      }
      const rv = ev.target.closest('[data-jreview]');
      if (rv) {
        const id = rv.dataset.jreview;
        const txt = document.querySelector(`[data-jout="${CSS.escape(id)}"]`).value.trim();
        if (!txt) { showToast('先写一句复盘结论'); return; }
        const e = decisionJournal.find(x => x.id === id);
        if (!e) return;
        e.outcome = txt.slice(0, 2000);
        e.verdict = document.querySelector(`[data-jverdict="${CSS.escape(id)}"]`).value;
        e.reviewedAt = todayIso();
        saveJournal();
        renderJournal();
        renderMacroDashboard();
        renderMonthlyMacroStrip();
        document.getElementById('journalStats').textContent = journalStats();
        showToast('复盘已保存');
      }
    });
    document.getElementById('journalStats').textContent = journalStats();
  }

  renderJournal();
  renderMacroDashboard();
  renderMonthlyMacroStrip();
}

document.addEventListener('DOMContentLoaded', initDecisionSupport);
