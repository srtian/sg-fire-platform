// ==================== 进攻卫星 v2.0 纯前端引擎 (QLD + GDE + 美元生息储备) ====================
// 与 scripts/build_satellite_data.py 100% 逐日数学与状态机对齐。
// 经典脚本（无构建步骤）：浏览器挂载 window.SatV2Engine，Node 测试环境导出 module.exports。
(function (root) {
  'use strict';

  const NY_TZ = 'America/New_York';
  const SGT_TZ = 'Asia/Singapore';

  function roundTo(x, d) {
    const p = Math.pow(10, d);
    return Math.round(x * p) / p;
  }

  function formatTzParts(ms, timeZone) {
    const fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      weekday: 'short'
    });
    const parts = {};
    fmt.formatToParts(new Date(ms)).forEach(p => { parts[p.type] = p.value; });
    const wdMap = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };
    const hour = Number(parts.hour) % 24;
    const minute = Number(parts.minute);
    return {
      date: `${parts.year}-${parts.month}-${parts.day}`,
      time: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
      hour,
      minute,
      mins: hour * 60 + minute,
      wd: wdMap[parts.weekday] || 1
    };
  }

  function addDaysIso(iso, delta) {
    const [y, m, d] = iso.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + delta));
    return dt.toISOString().slice(0, 10);
  }

  function isoWeekday(iso) {
    const [y, m, d] = iso.split('-').map(Number);
    const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    return wd === 0 ? 7 : wd; // 1=Mon .. 7=Sun
  }

  function isoWeekKey(iso) {
    const [y, m, d] = iso.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    const dayNum = dt.getUTCDay() || 7;
    dt.setUTCDate(dt.getUTCDate() + 4 - dayNum);
    const yearStart = new Date(Date.UTC(dt.getUTCFullYear(), 0, 1));
    const weekNo = Math.ceil((((dt - yearStart) / 86400000) + 1) / 7);
    return `${dt.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
  }

  function businessDaysBetween(aIso, bIso) {
    if (!aIso || !bIso || aIso >= bIso) return 0;
    let cur = addDaysIso(aIso, 1);
    let cnt = 0;
    while (cur <= bIso && cnt < 30) {
      if (isoWeekday(cur) <= 5) cnt++;
      cur = addDaysIso(cur, 1);
    }
    return cnt;
  }

  function getScheduleContext(latestEodDate, nowMs = Date.now()) {
    const sgt = formatTzParts(nowMs, SGT_TZ);
    const ny = formatTzParts(nowMs, NY_TZ);
    const isUsWeekend = ny.wd >= 6;
    const isUsOpenNow = !isUsWeekend && ny.mins >= 9 * 60 + 30 && ny.mins < 16 * 60;

    // Next US regular session for Singapore morning order placement
    let nextSession = ny.date;
    if (!isUsWeekend && ny.mins < 16 * 60) {
      nextSession = ny.date;
    } else {
      let step = 1;
      while (step <= 4) {
        const cand = addDaysIso(ny.date, step);
        if (isoWeekday(cand) <= 5) {
          nextSession = cand;
          break;
        }
        step++;
      }
    }

    // Most recent US trading weekday expected to have closed by now
    let expectedEod = ny.date;
    if (!isUsWeekend && ny.mins >= 16 * 60) {
      expectedEod = ny.date;
    } else {
      let step = 1;
      while (step <= 4) {
        const cand = addDaysIso(ny.date, -step);
        if (isoWeekday(cand) <= 5) {
          expectedEod = cand;
          break;
        }
        step++;
      }
    }

    const nextWd = isoWeekday(nextSession);
    const isNextWed = nextWd === 3;
    const inMorningWindow = sgt.hour >= 8 && sgt.hour < 12;
    const staleBizDays = latestEodDate ? businessDaysBetween(latestEodDate, expectedEod) : 99;
    return {
      sgtDate: sgt.date,
      sgtTime: sgt.time,
      sgtHour: sgt.hour,
      inMorningWindow,
      nyDate: ny.date,
      nyTime: ny.time,
      isUsOpenNow,
      nextSessionDate: nextSession,
      nextSessionWeekday: nextWd,
      isNextWed,
      expectedEodDate: expectedEod,
      staleBizDays
    };
  }

  // ---------- Live Patch Helper ----------
  function patchLiveData(baseData, livePayload) {
    if (!baseData || !baseData.series) return baseData;
    const base = baseData;
    if (!livePayload || !livePayload.ok) return base;

    const clonedMeta = Object.assign({}, base.meta);
    const s = base.series;
    const newBars = (livePayload.recent_bars || []).filter(b => b && b.d && b.d > s.d[s.d.length - 1]);

    let seriesOut = s;
    if (newBars.length > 0) {
      seriesOut = {
        d: s.d.slice(),
        qqq: s.qqq.slice(),
        qld: s.qld.slice(),
        qld_ao: s.qld_ao.slice(),
        gde: s.gde.slice(),
        gde_ao: s.gde_ao.slice(),
        gde_vol: s.gde_vol.slice(),
        gde_proxy: s.gde_proxy.slice(),
        gde_proxy_rco: s.gde_proxy_rco.slice(),
        gde_proxy_roc: s.gde_proxy_roc.slice(),
        sgov_r: s.sgov_r.slice(),
        effr: s.effr.slice(),
        fx: s.fx.slice()
      };
      for (let i = 0; i < newBars.length; i++) {
        const b = newBars[i];
        const prevG = seriesOut.gde[seriesOut.gde.length - 1];
        const prevGp = seriesOut.gde_proxy[seriesOut.gde_proxy.length - 1];
        const prevE = seriesOut.effr[seriesOut.effr.length - 1];
        const prevFx = seriesOut.fx[seriesOut.fx.length - 1];
        const gRet = prevG > 0 ? b.gde / prevG - 1 : 0;
        seriesOut.d.push(b.d);
        seriesOut.qqq.push(b.qqq);
        seriesOut.qld.push(b.qld);
        seriesOut.qld_ao.push(b.qld_ao);
        seriesOut.gde.push(b.gde);
        seriesOut.gde_ao.push(b.gde_ao);
        seriesOut.gde_vol.push(b.gde_vol || 0);
        seriesOut.gde_proxy.push(roundTo(prevGp * (1 + gRet), 6));
        seriesOut.gde_proxy_rco.push(roundTo(b.gde_ao / prevG - 1, 7));
        seriesOut.gde_proxy_roc.push(roundTo(b.gde / b.gde_ao - 1, 7));
        seriesOut.sgov_r.push(b.sgov_r != null ? b.sgov_r : 0);
        seriesOut.effr.push(b.effr != null ? b.effr : prevE);
        seriesOut.fx.push(b.fx != null ? b.fx : prevFx);
      }
      clonedMeta.end = seriesOut.d[seriesOut.d.length - 1];
      clonedMeta.n = seriesOut.d.length;
    }

    if (livePayload.effr != null) {
      clonedMeta.effr_latest = livePayload.effr;
      clonedMeta.effr_latest_date = livePayload.effr_date || clonedMeta.effr_latest_date;
    }
    if (livePayload.fx_spot != null) clonedMeta.fx_latest = livePayload.fx_spot;
    if (livePayload.fx_5d != null) clonedMeta.fx_5d_avg = livePayload.fx_5d;
    if (livePayload.quotes) {
      const mergedRaw = Object.assign({}, clonedMeta.latest_raw || {});
      ['QQQ', 'QLD', 'GDE', 'SGOV'].forEach(sym => {
        if (livePayload.quotes[sym]) {
          mergedRaw[sym] = {
            date: livePayload.quotes[sym].as_of,
            close: livePayload.quotes[sym].price,
            open: livePayload.quotes[sym].open,
            adj: livePayload.quotes[sym].adj,
            chg1d: roundTo((livePayload.quotes[sym].chg1d || 0) / 100, 5),
            vol: livePayload.quotes[sym].vol,
            live_quote: livePayload.quotes[sym].live_quote || null
          };
        }
      });
      clonedMeta.latest_raw = mergedRaw;
    }
    if (livePayload.dividends && livePayload.dividends.GDE) {
      const seen = new Set((clonedMeta.dividends && clonedMeta.dividends.GDE || []).map(x => x.date));
      const gdeDivs = ((clonedMeta.dividends && clonedMeta.dividends.GDE) || []).slice();
      livePayload.dividends.GDE.forEach(x => { if (!seen.has(x.date)) gdeDivs.push(x); });
      clonedMeta.dividends = Object.assign({}, clonedMeta.dividends || {}, { GDE: gdeDivs.sort((a, b) => a.date.localeCompare(b.date)) });
    }
    clonedMeta.live_fetched_utc = livePayload.fetched_utc;
    clonedMeta.market_state = livePayload.market_state || 'CLOSED';

    return { meta: clonedMeta, series: seriesOut, audit: base.audit };
  }

  // ---------- Returns, Indicators, Sizing (Exact Python Parity) ----------
  function computeReturns(series, meta) {
    const n = series.d.length;
    const gdeRealIdx = Number(meta.gde_real_idx);
    const qld = series.qld, qldAo = series.qld_ao;
    const gde = series.gde, gdeAo = series.gde_ao;
    const gdeP = series.gde_proxy;

    const rQ = new Float64Array(n), rQ_co = new Float64Array(n), rQ_oc = new Float64Array(n);
    const rG = new Float64Array(n), rG_co = new Float64Array(n), rG_oc = new Float64Array(n);
    const rGp = new Float64Array(n);

    for (let t = 1; t < n; t++) {
      rQ[t] = qld[t] / qld[t - 1] - 1.0;
      rQ_co[t] = qldAo[t] / qld[t - 1] - 1.0;
      rQ_oc[t] = qld[t] / qldAo[t] - 1.0;

      rG[t] = gde[t] / gde[t - 1] - 1.0;
      if (t >= gdeRealIdx) {
        rG_co[t] = gdeAo[t] / gde[t - 1] - 1.0;
        rG_oc[t] = gde[t] / gdeAo[t] - 1.0;
      } else {
        rG_co[t] = series.gde_proxy_rco[t];
        rG_oc[t] = series.gde_proxy_roc[t];
      }
      rGp[t] = gdeP[t] / gdeP[t - 1] - 1.0;
    }
    return {
      rQ, rQ_co, rQ_oc,
      rG, rG_co, rG_oc,
      rGp, rGp_co: series.gde_proxy_rco, rGp_oc: series.gde_proxy_roc
    };
  }

  function smaArr(arr, w) {
    const m = arr.length;
    const out = new Float64Array(m).fill(NaN);
    let s = 0.0;
    for (let i = 0; i < m; i++) {
      s += arr[i];
      if (i >= w) s -= arr[i - w];
      if (i >= w - 1) out[i] = s / w;
    }
    return out;
  }

  function rvArr(arr, w) {
    const m = arr.length;
    const out = new Float64Array(m).fill(NaN);
    for (let i = w; i < m; i++) {
      let s = 0.0;
      for (let k = i - w + 1; k <= i; k++) s += arr[k];
      const mu = s / w;
      let ss = 0.0;
      for (let k = i - w + 1; k <= i; k++) {
        const d = arr[k] - mu;
        ss += d * d;
      }
      out[i] = Math.sqrt(Math.max(0.0, ss / (w - 1))) * Math.sqrt(252.0);
    }
    return out;
  }

  function asymVolArr(arr, nUp = 6, nDn = 30) {
    const m = arr.length;
    const aUp = 2.0 / (nUp + 1.0), aDn = 2.0 / (nDn + 1.0);
    const out = new Float64Array(m).fill(0.20);
    let v = m > 1 ? arr[1] * arr[1] : 0.0002;
    for (let i = 1; i < m; i++) {
      const x2 = arr[i] * arr[i];
      const alpha = x2 > v ? aUp : aDn;
      v = (1.0 - alpha) * v + alpha * x2;
      out[i] = Math.sqrt(Math.max(v, 1e-10) * 252.0);
    }
    return out;
  }

  function corr60Arr(a, b) {
    const m = a.length;
    const out = new Float64Array(m).fill(0.5);
    for (let i = 60; i < m; i++) {
      let sa = 0.0, sb = 0.0;
      for (let k = i - 59; k <= i; k++) { sa += a[k]; sb += b[k]; }
      const ma = sa / 60.0, mb = sb / 60.0;
      let cov = 0.0, va = 0.0, vb = 0.0;
      for (let k = i - 59; k <= i; k++) {
        const da = a[k] - ma, db = b[k] - mb;
        cov += da * db; va += da * da; vb += db * db;
      }
      out[i] = (va > 0.0 && vb > 0.0) ? (cov / Math.sqrt(va * vb)) : 0.5;
    }
    return out;
  }

  function buildIndicators(pQQQ, rQ_s, pG, rG_s) {
    const m = pQQQ.length;
    const ma50Q = smaArr(pQQQ, 50), ma150Q = smaArr(pQQQ, 150), ma200Q = smaArr(pQQQ, 200);
    const ma50G = smaArr(pG, 50), ma150G = smaArr(pG, 150), ma200G = smaArr(pG, 200);

    function gateG1(p, m50, m150) {
      const g = new Uint8Array(m);
      let st = 1;
      for (let i = 0; i < m; i++) {
        if (!Number.isNaN(m50[i]) && !Number.isNaN(m150[i])) {
          if (p[i] > m50[i] && p[i] > m150[i]) st = 1;
          else if (p[i] < m50[i] && p[i] < m150[i]) st = 0;
        }
        g[i] = st;
      }
      return g;
    }
    function gateG2(p, m200) {
      const g = new Uint8Array(m);
      let st = 1;
      for (let i = 0; i < m; i++) {
        if (!Number.isNaN(m200[i])) {
          if (p[i] > 1.02 * m200[i]) st = 1;
          else if (p[i] < 0.98 * m200[i]) st = 0;
        }
        g[i] = st;
      }
      return g;
    }

    const rv20Q = rvArr(rQ_s, 20), rv60Q = rvArr(rQ_s, 60);
    const rv20G = rvArr(rG_s, 20), rv60G = rvArr(rG_s, 60);
    const sigQ = new Float64Array(m), sigG = new Float64Array(m);
    for (let i = 0; i < m; i++) {
      sigQ[i] = !Number.isNaN(rv60Q[i]) ? Math.max(rv20Q[i], rv60Q[i]) : 0.35;
      sigG[i] = !Number.isNaN(rv60G[i]) ? Math.max(rv20G[i], rv60G[i]) : 0.20;
    }
    const rho60 = corr60Arr(rQ_s, rG_s);
    const rho = new Float64Array(m);
    for (let i = 0; i < m; i++) rho[i] = Math.max(rho60[i], 0.30);

    const ones = new Uint8Array(m).fill(1);
    return {
      rv20Q, rv60Q, rv20G, rv60G, sigQ, sigG,
      asymQ: asymVolArr(rQ_s), asymG: asymVolArr(rG_s),
      rho60, rho,
      ma50Q, ma150Q, ma200Q, ma50G, ma150G, ma200G,
      gQ: { G0: ones, G1: gateG1(pQQQ, ma50Q, ma150Q), G2: gateG2(pQQQ, ma200Q) },
      gG: { G0: ones, G1: gateG1(pG, ma50G, ma150G),     G2: gateG2(pG, ma200G) }
    };
  }

  function targetWeights(fam, a, vp, gQ, gG, sQ, sG, rho) {
    if (gQ === 0 && gG === 0) return [0.0, 0.0];
    if (fam === 'F0S') return [a, 1.0 - a];
    if (fam === 'F0S_FALLBACK') return [0.35, 0.40];
    if (fam === 'F0S_QLD') return [1.0, 0.0];
    if (fam === 'F0S_GDE') return [0.0, 1.0];
    if (fam === 'F0S_CASH') return [0.0, 0.0];
    if (fam === 'F0T') return [a * gQ, (1.0 - a) * gG];
    if (fam === 'F1') {
      return [
        a * gQ * Math.min(1.0, vp / Math.max(sQ, 1e-8)),
        (1.0 - a) * gG * Math.min(1.0, vp / Math.max(sG, 1e-8))
      ];
    }
    if (fam === 'F2') {
      const wbQ = a, wbG = 1.0 - a;
      const sp = Math.sqrt(wbQ * wbQ * sQ * sQ + wbG * wbG * sG * sG + 2.0 * wbQ * wbG * rho * sQ * sG);
      const D = Math.sqrt(wbQ * wbQ + wbG * wbG + wbQ * wbG);
      const kp = Math.min(1.0, (vp * D) / Math.max(sp, 1e-8));
      return [
        Math.min(kp * wbQ, wbQ * Math.min(1.0, vp / Math.max(sQ, 1e-8))) * gQ,
        Math.min(kp * wbG, wbG * Math.min(1.0, vp / Math.max(sG, 1e-8))) * gG
      ];
    }
    if (fam === 'F3') {
      const iq = 1.0 / Math.max(sQ, 1e-8), ig = 1.0 / Math.max(sG, 1e-8);
      const wbQ = Math.min(0.50, iq / (iq + ig));
      const wbG = Math.min(0.50, ig / (iq + ig));
      const sp = Math.sqrt(wbQ * wbQ * sQ * sQ + wbG * wbG * sG * sG + 2.0 * wbQ * wbG * rho * sQ * sG);
      const D = Math.sqrt(wbQ * wbQ + wbG * wbG + wbQ * wbG);
      const kp = Math.min(1.0, (vp * D) / Math.max(sp, 1e-8));
      return [
        Math.min(kp * wbQ, wbQ * Math.min(1.0, vp / Math.max(sQ, 1e-8))) * gQ,
        Math.min(kp * wbG, wbG * Math.min(1.0, vp / Math.max(sG, 1e-8))) * gG
      ];
    }
    throw new Error(`Unknown family: ${fam}`);
  }

  function buildCalendarFlags(dates) {
    const n = dates.length;
    const isWed = new Uint8Array(n), isQtr = new Uint8Array(n);
    const rebalWeeks = new Set();
    let prevQ = null;
    for (let i = 0; i < n; i++) {
      const d = dates[i];
      const wd = isoWeekday(d);
      const wk = isoWeekKey(d);
      if (wd >= 3 && !rebalWeeks.has(wk)) {
        isWed[i] = 1;
        rebalWeeks.add(wk);
      }
      const q = `${d.slice(0, 4)}-${Math.floor((Number(d.slice(5, 7)) - 1) / 3)}`;
      if (prevQ !== null && q !== prevQ) isQtr[i] = 1;
      prevQ = q;
    }
    return { isWed, isQtr };
  }

  function slipQ(rv20, mult = 1.0) {
    return ((!Number.isNaN(rv20) && rv20 > 0.45) ? 0.0015 : 0.0005) * mult;
  }

  function slipG(rv20, rPrev, mult = 1.0, extreme80bp = false) {
    if (extreme80bp) return 0.0080 * mult;
    let b = 0.0015;
    if (!Number.isNaN(rv20) && rv20 > 0.25) b = Math.max(b, 0.0040);
    if (rPrev < -0.03) b = Math.max(b, 0.0060);
    return b * mult;
  }

  function idxRange(dates, a, b) {
    let i0 = 0, i1 = dates.length - 1;
    while (i0 < dates.length && dates[i0] < a) i0++;
    while (i1 > 0 && dates[i1] > b) i1--;
    return [i0, i1];
  }

  // ---------- Simulator ----------
  function simulate(cand, series, retsMap, ind, flags, i0, i1, opts = {}) {
    const [fam, a, vp, gate] = cand;
    const isStatic = fam.startsWith('F0S');
    const useProxyGde = Boolean(opts.useProxyGde);
    const costMult = opts.costMult != null ? opts.costMult : 1.0;
    const execMode = opts.execMode || 'open';
    const cashMode = opts.cashMode || 'effr';
    const rfMode = opts.rfMode || 'same';
    const useAsymVol = Boolean(opts.useAsymVol);
    const deadband = opts.deadband != null ? opts.deadband : 0.05;
    const extreme80bp = Boolean(opts.extremeGde80bp);

    const effr = series.effr, fx = series.fx, sgovR = series.sgov_r;
    const volG = series.gde_vol;
    const rQ = retsMap.rQ, rQ_co = retsMap.rQ_co, rQ_oc = retsMap.rQ_oc;
    const rG_s = useProxyGde ? retsMap.rGp : retsMap.rG;
    const rG_co_s = useProxyGde ? retsMap.rGp_co : retsMap.rG_co;
    const rG_oc_s = useProxyGde ? retsMap.rGp_oc : retsMap.rG_oc;
    const sQ_arr = useAsymVol ? ind.asymQ : ind.sigQ;
    const sG_arr = useAsymVol ? ind.asymG : ind.sigG;

    let [wQ, wG] = targetWeights(fam, a, vp, ind.gQ[gate][i0], ind.gG[gate][i0], sQ_arr[i0], sG_arr[i0], ind.rho[i0]);
    let wC = Math.max(0.0, 1.0 - wQ - wG);

    let nav = 1.0, peak = 1.0, ddMon = false, carryover = false;
    let cashStreak = 0, inSgov = false;
    const histR = [0.0, 0.0, 0.0];

    const mLenMax = Math.max(0, i1 - i0);
    const rets = [], rfList = [], expList = [];
    const eqUsd = [1.0], eqSgd = [1.0], ddUsd = [0.0], ddSgd = [0.0];
    const simDates = [series.d[i0]];
    let navSgd = 1.0, peakSgd = 1.0;
    let negCash = 0, trades = 0, carryoverEvents = 0;

    for (let t = i0 + 1; t <= i1; t++) {
      const tm = t - 1;
      const gQp = ind.gQ[gate][tm], gGp = ind.gG[gate][tm];
      const [tQ, tG] = targetWeights(fam, a, vp, gQp, gGp, sQ_arr[tm], sG_arr[tm], ind.rho[tm]);

      const rEffrDay = Math.max(0.0, effr[tm] - 0.0050) / 252.0;
      let sgovCost = 0.0, rCashDay = rEffrDay;
      if (cashMode === 'zero') {
        rCashDay = 0.0;
      } else if (cashMode === 'sgov') {
        cashStreak = wC >= 0.05 ? cashStreak + 1 : 0;
        const wantSgov = effr[tm] >= 0.01 && cashStreak >= 5 && wC >= 0.05;
        if (wantSgov !== inSgov) {
          sgovCost = 0.0003 * wC;
          inSgov = wantSgov;
        }
        rCashDay = inSgov ? sgovR[t] : rEffrDay;
      }

      const rfDay = rfMode === 'effr' ? rEffrDay : (rfMode === 'same' ? (cashMode === 'zero' ? 0.0 : rEffrDay) : 0.0);
      rfList.push(rfDay);

      const rcoQ = execMode === 'open' ? rQ_co[t] : rQ[t];
      const rcoG = execMode === 'open' ? rG_co_s[t] : rG_s[t];
      const rocQ = execMode === 'open' ? rQ_oc[t] : 0.0;
      const rocG = execMode === 'open' ? rG_oc_s[t] : 0.0;

      const vQ = wQ * (1.0 + rcoQ);
      const vG = wG * (1.0 + rcoG);
      const vC = wC * (1.0 + (execMode === 'open' ? 0.0 : rCashDay)) - sgovCost;
      const preTot = vQ + vG + vC;
      const curQ = vQ / preTot, curG = vG / preTot, curC = vC / preTot;

      let doTrade = false, reduceOnly = false;
      if (isStatic) {
        if ((fam === 'F0S' || fam === 'F0S_FALLBACK') && flags.isQtr[t]) doTrade = true;
      } else {
        const ddPrev = nav / peak - 1.0;
        if (ddPrev <= -0.12) ddMon = true;
        else if (ddPrev >= -0.08) ddMon = false;
        const r3 = (1.0 + histR[histR.length - 1]) * (1.0 + histR[histR.length - 2]) * (1.0 + histR[histR.length - 3]) - 1.0;
        const cbGate = (gQp === 0 && curQ > 1e-6) || (gGp === 0 && curG > 1e-6);
        const cbDrop = (rQ[tm] <= -0.06) || (r3 <= -0.06);

        if (cbDrop) {
          doTrade = true; reduceOnly = true;
        } else if (flags.isWed[t]) {
          const dbHit = (
            Math.abs(tQ - curQ) >= deadband ||
            Math.abs(tG - curG) >= deadband ||
            (tQ === 0.0 && curQ > 1e-6) ||
            (tG === 0.0 && curG > 1e-6) ||
            (tQ > 0.0 && curQ <= 1e-6) ||
            (tG > 0.0 && curG <= 1e-6)
          );
          if (dbHit || cbGate) { doTrade = true; reduceOnly = false; }
        } else if (cbGate || ddMon) {
          if (tQ < curQ - 1e-4 || tG < curG - 1e-4) { doTrade = true; reduceOnly = true; }
        }

        const capQ = fam === 'F3' ? 0.50 : a;
        const capG = fam === 'F3' ? 0.50 : (1.0 - a);
        if (curQ > capQ + 1e-4 || curG > capG + 1e-4) {
          doTrade = true;
          if (!flags.isWed[t]) reduceOnly = true;
        }
      }

      const volTodayG = useProxyGde ? 100000 : volG[t];
      let newQ = curQ, newG = curG, newC = curC;
      if (carryover) {
        if (volTodayG > 0) {
          const sellG = Math.max(0.0, curG - Math.min(curG, tG));
          const sGr = slipG(ind.rv20G[tm], rG_s[tm], costMult, extreme80bp);
          newG = curG - sellG;
          newC = curC + sellG * (1.0 - sGr);
          carryover = false;
          if (sellG > 1e-6) trades++;
        }
      } else if (doTrade) {
        const desQ = reduceOnly ? Math.min(curQ, tQ) : tQ;
        const desG = reduceOnly ? Math.min(curG, tG) : tG;
        const sQr = slipQ(ind.rv20Q[tm], costMult);
        const sGr = slipG(ind.rv20G[tm], rG_s[tm], costMult, extreme80bp);

        const sellQ = Math.max(0.0, curQ - desQ);
        let sellG = Math.max(0.0, curG - desG);
        if (sellG > 1e-6 && volTodayG === 0) {
          sellG = 0.0;
          carryover = true;
          carryoverEvents++;
        }
        newQ = curQ - sellQ;
        newG = curG - sellG;
        newC = curC + sellQ * (1.0 - sQr) + sellG * (1.0 - sGr);

        if (!carryover && !reduceOnly) {
          let buyQ = Math.max(0.0, desQ - newQ);
          let buyG = Math.max(0.0, desG - newG);
          if (buyG > 1e-6 && volTodayG === 0) buyG = 0.0;
          const cushion = isStatic ? 0.0 : 0.0050;
          const avail = Math.max(0.0, newC - cushion);
          const need = buyQ * (1.0 + sQr) + buyG * (1.0 + sGr);
          if (need > avail && need > 1e-12) {
            const sc = avail / need;
            buyQ *= sc;
            buyG *= sc;
          }
          newQ += buyQ;
          newG += buyG;
          newC -= buyQ * (1.0 + sQr) + buyG * (1.0 + sGr);
        }
        if (Math.abs(newQ - curQ) + Math.abs(newG - curG) > 1e-5) trades++;
      }

      if (newC < -1e-9) negCash++;

      const postTot = newQ + newG + newC;
      const endQ = newQ * (1.0 + rocQ);
      const endG = newG * (1.0 + rocG);
      const endC = newC * (1.0 + (execMode === 'open' ? rCashDay : 0.0));
      const endSum = endQ + endG + endC;
      const dayR = preTot * endSum - 1.0;

      rets.push(dayR);
      expList.push((newQ + newG) / postTot);
      nav *= 1.0 + dayR;
      if (nav > peak) peak = nav;
      const du = nav / peak - 1.0;

      const fxR = fx[t] / fx[t - 1] - 1.0;
      navSgd *= (1.0 + dayR) * (1.0 + fxR);
      if (navSgd > peakSgd) peakSgd = navSgd;
      const ds = navSgd / peakSgd - 1.0;

      eqUsd.push(nav);
      eqSgd.push(navSgd);
      ddUsd.push(du);
      ddSgd.push(ds);
      simDates.push(series.d[t]);
      histR.push(dayR);

      wQ = endQ / endSum;
      wG = endG / endSum;
      wC = endC / endSum;
    }

    const mLen = rets.length;
    if (mLen < 2) return null;
    let mddUsd = 0.0, mddSgd = 0.0;
    const ddsPos = new Array(mLen);
    for (let k = 0; k < mLen; k++) {
      const du = -ddUsd[k + 1], ds = -ddSgd[k + 1];
      ddsPos[k] = du;
      if (du > mddUsd) mddUsd = du;
      if (ds > mddSgd) mddSgd = ds;
    }
    ddsPos.sort((x, y) => y - x);
    const k5 = Math.max(1, Math.ceil(0.05 * mLen));
    let cdSum = 0.0;
    for (let k = 0; k < k5; k++) cdSum += ddsPos[k];
    const cdar95 = cdSum / k5;

    let sumEx = 0.0;
    const ex = new Array(mLen);
    for (let k = 0; k < mLen; k++) { ex[k] = rets[k] - rfList[k]; sumEx += ex[k]; }
    const me = sumEx / mLen;
    let ssEx = 0.0;
    for (let k = 0; k < mLen; k++) { const d = ex[k] - me; ssEx += d * d; }
    const sde = Math.sqrt(ssEx / (mLen - 1));
    const sharpe = sde > 1e-12 ? (me / sde * Math.sqrt(252.0)) : 0.0;
    const cagr = Math.pow(nav, 252.0 / mLen) - 1.0;
    const cagrSgd = Math.pow(navSgd, 252.0 / mLen) - 1.0;
    const avgExp = expList.reduce((s, x) => s + x, 0) / mLen;

    return {
      cagr, cagrSgd,
      mdd: mddUsd, mddSgd, cdar95,
      sharpe, avgExp,
      tradesYr: trades / (mLen / 252.0),
      negCash, carryoverEvents,
      dates: simDates, rets, eqUsd, eqSgd, ddUsd, ddSgd,
      multUsd: nav, multSgd: navSgd
    };
  }

  // ---------- Live Morning Cockpit & Order Ticket Decision ----------
  function computeLiveDecision(data, ind, retsMap, candSpec, userState, nowMs = Date.now()) {
    const s = data.series;
    const meta = data.meta;
    const n = s.d.length;
    const i = n - 1;
    const [fam, a, vp, gate] = candSpec;

    const latestEodDate = s.d[i];
    const sched = getScheduleContext(latestEodDate, nowMs);

    const gQ = ind.gQ[gate][i];
    const gG = ind.gG[gate][i];
    const sigQ = ind.sigQ[i];
    const sigG = ind.sigG[i];
    const rv20Q = ind.rv20Q[i];
    const rv20G = ind.rv20G[i];
    const rho60 = ind.rho60[i];
    const rhoUsed = ind.rho[i];
    const effr = meta.effr_latest != null ? Number(meta.effr_latest) : s.effr[i];

    const [rawWQ, rawWG] = targetWeights(fam, a, vp, gQ, gG, sigQ, sigG, rhoUsed);

    // Gate 4 rollout scale (50% for first 4 weeks unless graduated)
    const g4 = userState.gate4 || {};
    const weeksActive = g4.startDate ? Math.max(1, Math.floor((Date.now() - Date.parse(g4.startDate)) / (7 * 86400000)) + 1) : 1;
    const inStage1Gray = !g4.fullScaleOverride && weeksActive <= 4;
    const rolloutScale = inStage1Gray ? 0.50 : 1.0;

    // Auto-widen deadband to 7.5% if realized 4w GDE slippage > 35bp
    const slipHist = Array.isArray(g4.slipHistory) ? g4.slipHistory : [];
    const gdeSlips = slipHist.filter(x => x && x.sym === 'GDE').slice(-8);
    const avgGdeSlipBp = gdeSlips.length ? (gdeSlips.reduce((acc, x) => acc + Number(x.bp || 0), 0) / gdeSlips.length) : 0;
    const deadbandUsed = avgGdeSlipBp > 35 ? 0.075 : 0.05;

    const tgtQ = rawWQ * rolloutScale;
    const tgtG = rawWG * rolloutScale;
    const tgtC = Math.max(0.0, 1.0 - tgtQ - tgtG);

    const eqExp = 2.0 * tgtQ + 0.90 * tgtG;
    const goldExp = 0.90 * tgtG;
    const grossLev = 2.0 * tgtQ + 1.80 * tgtG;

    // Live quotes & FX (fallback to latest settled bar)
    const lr = meta.latest_raw || {};
    const pxQ = Number((userState.px && userState.px.QLD > 0) ? userState.px.QLD : (lr.QLD ? lr.QLD.close : s.qld[i]));
    const pxG = Number((userState.px && userState.px.GDE > 0) ? userState.px.GDE : (lr.GDE ? lr.GDE.close : s.gde[i]));
    const pxSgov = Number((userState.px && userState.px.SGOV > 0) ? userState.px.SGOV : (lr.SGOV ? lr.SGOV.close : 100.5));
    const fxSpot = Number((userState.px && userState.px.USDSGD > 0) ? userState.px.USDSGD : (meta.fx_latest || s.fx[i]));
    const fx5d = Number((userState.px && userState.px.USDSGD_5D > 0) ? userState.px.USDSGD_5D : (meta.fx_5d_avg || fxSpot));

    const sh = userState.sh || { QLD: 0, GDE: 0, SGOV: 0 };
    const shQ = Math.max(0, Math.floor(Number(sh.QLD) || 0));
    const shG = Math.max(0, Math.floor(Number(sh.GDE) || 0));
    const shS = Math.max(0, Math.floor(Number(sh.SGOV) || 0));
    const freeUsd = Math.max(0, Number(userState.cashUsd) || 0);

    const valQ = shQ * pxQ;
    const valG = shG * pxG;
    const valSgov = shS * pxSgov;
    const valReserve = valSgov + freeUsd;
    const totalUsd = valQ + valG + valReserve;
    const totalSgdSpot = totalUsd * fxSpot;
    const totalSgd5d = totalUsd * fx5d;

    const curQ = totalUsd > 0 ? valQ / totalUsd : 0.0;
    const curG = totalUsd > 0 ? valG / totalUsd : 0.0;
    const curC = totalUsd > 0 ? valReserve / totalUsd : 1.0;

    // IBKR NAV cash interest tier + SGOV 5-day advisor
    const ibkrNav = Number(userState.ibkrNavUsd) > 0 ? Number(userState.ibkrNavUsd) : totalUsd;
    const benchmarkCash = Math.max(0, effr - 0.0050);
    const navScale = ibkrNav >= 100000 ? 1.0 : Math.min(1.0, ibkrNav / 100000.0);
    const idleAbove10k = Math.max(0, freeUsd - 10000);
    const estIbkrCashRate = freeUsd > 0 ? (benchmarkCash * navScale * (idleAbove10k / freeUsd)) : 0;
    const cashStreak = Math.max(0, Math.floor(Number(userState.cashStreakDays) || 0));
    const sgovEligible = effr >= 0.01 && cashStreak >= 5 && curC >= 0.05;

    // Drawdowns & circuit breakers
    const peakUsd = Math.max(totalUsd, Number(userState.peakUsd) || totalUsd);
    const peakSgd = Math.max(totalSgdSpot, Number(userState.peakSgd) || totalSgdSpot);
    const ddUsd = peakUsd > 0 ? (totalUsd / peakUsd - 1.0) : 0.0;
    const ddSgd = peakSgd > 0 ? (totalSgdSpot / peakSgd - 1.0) : 0.0;
    const sgdRedFlag = ddSgd <= -0.22;

    const rQ_1d = retsMap.rQ[i];
    const rG_1d = retsMap.rG[i];
    const rQ_3d = i >= 3 ? ((1 + retsMap.rQ[i]) * (1 + retsMap.rQ[i - 1]) * (1 + retsMap.rQ[i - 2]) - 1) : 0;
    const rG_3d = i >= 3 ? ((1 + retsMap.rG[i]) * (1 + retsMap.rG[i - 1]) * (1 + retsMap.rG[i - 2]) - 1) : 0;
    const approx3d = curQ * rQ_3d + curG * rG_3d;

    const cbGate = (gQ === 0 && curQ > 1e-4) || (gG === 0 && curG > 1e-4);
    const cbDrop = (rQ_1d <= -0.06) || (approx3d <= -0.06);
    const cbDd = ddUsd <= -0.12;
    const capQ = (fam === 'F3' ? 0.50 : a) * rolloutScale;
    const capG = (fam === 'F3' ? 0.50 : (1.0 - a)) * rolloutScale;
    const capBreach = totalUsd > 0 && (curQ > capQ + 1e-4 || curG > capG + 1e-4);

    const wedHit = (
      Math.abs(tgtQ - curQ) >= deadbandUsed ||
      Math.abs(tgtG - curG) >= deadbandUsed ||
      (tgtQ === 0 && curQ > 1e-4) ||
      (tgtG === 0 && curG > 1e-4) ||
      (tgtQ > 0 && curQ <= 1e-4) ||
      (tgtG > 0 && curG <= 1e-4)
    );

    const carryoverLock = Boolean(userState.carryoverLock);
    const isStatic = fam.startsWith('F0S');

    let mode = 'HOLD';
    let reduceOnly = false;
    const reasons = [];

    if (totalUsd <= 0) {
      mode = 'SETUP';
      reasons.push('请先在下方持仓区填入现有股数与可用美元现金');
    } else if (carryoverLock) {
      mode = 'CARRYOVER_LOCK';
      reduceOnly = true;
      reasons.push('昨日 GDE 零成交未出清：今日优先平仓 GDE，清零前冻结全部买单');
    } else if (cbDrop) {
      mode = 'REDUCE_ONLY';
      reduceOnly = true;
      reasons.push(rQ_1d <= -0.06 ? `QLD 单日暴跌 ${(rQ_1d * 100).toFixed(1)}% ≤ −6% 触发熔断` : `组合近 3 日累跌 ${(approx3d * 100).toFixed(1)}% ≤ −6% 触发熔断`);
    } else if (!isStatic && sched.isNextWed && (wedHit || cbGate || capBreach)) {
      mode = 'REBALANCE';
      reduceOnly = false;
      if (cbGate) reasons.push('趋势门控翻空 + 周三常规调仓');
      if (capBreach) reasons.push('单腿或双腿权重超限（优先于死区）');
      if (wedHit) reasons.push(`周三常规再平衡（偏离超过 ${(deadbandUsed * 100).toFixed(1)}% 死区）`);
    } else if (!isStatic && (cbGate || (cbDd && (tgtQ < curQ - 1e-4 || tgtG < curG - 1e-4)) || capBreach)) {
      mode = 'REDUCE_ONLY';
      reduceOnly = true;
      if (cbGate) reasons.push('趋势门控翻空：触发日频「只减不加」熔断');
      if (cbDd && (tgtQ < curQ - 1e-4 || tgtG < curG - 1e-4)) reasons.push(`组合回撤 ${(ddUsd * 100).toFixed(1)}% ≤ −12%：日频减仓监控（回撤收窄至 −8% 内解除）`);
      if (capBreach) reasons.push('开盘前重检超限：按「只减不加」削减超额仓位');
    } else {
      mode = 'HOLD';
      reasons.push(sched.isNextWed ? `周三检查：偏离在 ${(deadbandUsed * 100).toFixed(1)}% 死区内，今日不动` : '非周三且无熔断或超限触发，今日按兵不动');
    }

    // Dynamic slippage rates
    const sQ_rate = slipQ(rv20Q, 1.0);
    const sG_rate = slipG(rv20G, rG_1d, 1.0, false);

    // Whole-share Sell-First / Buy-Second order engine (never negative cash)
    const desQ = reduceOnly ? Math.min(curQ, tgtQ) : tgtQ;
    const desG = reduceOnly ? Math.min(curG, tgtG) : tgtG;

    let dShQ = 0, dShG = 0, dShSgov = 0;
    if (totalUsd > 0 && (mode === 'REBALANCE' || mode === 'REDUCE_ONLY' || mode === 'CARRYOVER_LOCK')) {
      const targetShQ = Math.floor((desQ * totalUsd) / pxQ);
      const targetShG = Math.floor((desG * totalUsd) / pxG);

      // Step 1: Sells first
      let sellShQ = mode === 'CARRYOVER_LOCK' ? 0 : Math.max(0, shQ - targetShQ);
      let sellShG = Math.max(0, shG - targetShG);
      let cashAfterSells = freeUsd + sellShQ * pxQ * (1 - sQ_rate) + sellShG * pxG * (1 - sG_rate);

      // Step 2: Buys second (strictly frozen on REDUCE_ONLY or CARRYOVER_LOCK)
      let buyShQ = 0, buyShG = 0;
      if (!reduceOnly && mode !== 'CARRYOVER_LOCK') {
        let wantBuyValQ = Math.max(0, targetShQ - shQ) * pxQ;
        let wantBuyValG = Math.max(0, targetShG - shG) * pxG;
        const cushionUsd = 0.0050 * totalUsd;
        // If cash short after SGOV, calculate how much SGOV must be sold to fund buys (before cushion)
        const needWithSlip = wantBuyValQ * (1 + sQ_rate) + wantBuyValG * (1 + sG_rate);
        if (needWithSlip > Math.max(0, cashAfterSells - cushionUsd) && shS > 0) {
          const deficit = needWithSlip - Math.max(0, cashAfterSells - cushionUsd);
          const sellSgovSh = Math.min(shS, Math.ceil(deficit / (pxSgov * 0.9997)));
          dShSgov -= sellSgovSh;
          cashAfterSells += sellSgovSh * pxSgov * 0.9997;
        }
        const availForBuys = Math.max(0, cashAfterSells - cushionUsd);
        if (needWithSlip > availForBuys && needWithSlip > 1e-6) {
          const sc = availForBuys / needWithSlip;
          wantBuyValQ *= sc;
          wantBuyValG *= sc;
        }
        buyShQ = Math.floor(wantBuyValQ / pxQ);
        buyShG = Math.floor(wantBuyValG / pxG);
        // Double-guard whole-share rounding vs cash
        while (buyShQ * pxQ * (1 + sQ_rate) + buyShG * pxG * (1 + sG_rate) > cashAfterSells - cushionUsd + 1e-6) {
          if (buyShQ > 0) buyShQ--;
          else if (buyShG > 0) buyShG--;
          else break;
        }
        cashAfterSells -= buyShQ * pxQ * (1 + sQ_rate) + buyShG * pxG * (1 + sG_rate);
      }

      dShQ = buyShQ - sellShQ;
      dShG = buyShG - sellShG;

      // Step 3: Sweep excess cash into SGOV only when eligible & surplus >= 1 share + 0.50% cushion
      if (!reduceOnly && mode !== 'CARRYOVER_LOCK' && sgovEligible) {
        const tgtSgovUsd = Math.max(0, tgtC * totalUsd - 0.0050 * totalUsd);
        const curSgovUsd = (shS + dShSgov) * pxSgov;
        if (tgtSgovUsd - curSgovUsd >= pxSgov && cashAfterSells - 0.0050 * totalUsd >= pxSgov * 1.0003) {
          const addS = Math.floor(Math.min(tgtSgovUsd - curSgovUsd, cashAfterSells - 0.0050 * totalUsd) / (pxSgov * 1.0003));
          if (addS > 0) {
            dShSgov += addS;
            cashAfterSells -= addS * pxSgov * 1.0003;
          }
        }
      }
    }

    const postShQ = shQ + dShQ, postShG = shG + dShG, postShS = shS + dShSgov;
    const estCostUsd = (dShQ !== 0 ? Math.abs(dShQ) * pxQ * sQ_rate : 0) + (dShG !== 0 ? Math.abs(dShG) * pxG * sG_rate : 0) + (dShSgov !== 0 ? Math.abs(dShSgov) * pxSgov * 0.0003 : 0);
    const postCashUsd = freeUsd - dShQ * pxQ - dShG * pxG - dShSgov * pxSgov - estCostUsd;

    // Total account S/A > 20% -> 18% physical transfer check (5-day smoothed FX)
    const totalLiquidSgd = Math.max(0, Number(userState.totalLiquidSgd) || 0);
    const saRatio = totalLiquidSgd > 0 ? totalSgd5d / totalLiquidSgd : 0;
    const cooldownDaysLeft = Math.max(0, Math.floor(Number(userState.cooldownDaysLeft) || 0));
    const saTriggered = totalLiquidSgd > 0 && saRatio > 0.20;
    const physicalTransferSgd = saTriggered ? Math.max(0, totalSgd5d - 0.18 * totalLiquidSgd) : 0;
    const physicalTransferUsd = fx5d > 0 ? physicalTransferSgd / fx5d : 0;

    // US Estate Tax $60k NRA check (QLD, GDE, SGOV are all US-domiciled ETFs)
    const otherUs = Math.max(0, Number(userState.otherUsAssetsUsd) || 0);
    const usSitusUsd = valQ + valG + valSgov + otherUs;
    const estatePct = Math.min(100, (usSitusUsd / 60000) * 100);

    // Recent GDE ex-div alert (within 5 business days)
    const gdeDivs = (meta.dividends && meta.dividends.GDE) || [];
    const lastDiv = gdeDivs.length ? gdeDivs[gdeDivs.length - 1] : null;
    const divDaysAgo = lastDiv ? businessDaysBetween(lastDiv.date, latestEodDate) : 999;
    const exDivAlert = lastDiv && divDaysAgo >= 0 && divDaysAgo <= 5 ? lastDiv : null;

    // Gate trigger thresholds for display
    const trigQ = gate === 'G1'
      ? (gQ ? Math.min(ind.ma50Q[i], ind.ma150Q[i]) : Math.max(ind.ma50Q[i], ind.ma150Q[i]))
      : (gate === 'G2' ? (gQ ? 0.98 * ind.ma200Q[i] : 1.02 * ind.ma200Q[i]) : null);
    const trigG = gate === 'G1'
      ? (gG ? Math.min(ind.ma50G[i], ind.ma150G[i]) : Math.max(ind.ma50G[i], ind.ma150G[i]))
      : (gate === 'G2' ? (gG ? 0.98 * ind.ma200G[i] : 1.02 * ind.ma200G[i]) : null);

    // IBKR Clipboard Order Ticket (SG morning -> GAT 10:00 ET Adaptive Patient Limit)
    const ticketLines = [
      `[SG FIRE 进攻卫星 v2.0 | 策略 ${fam}_${Math.round(a * 100)}_v${Math.round(vp * 100)}_${gate} | EOD ${latestEodDate}]`,
      `状态: ${mode} | 执行窗: 08:00-12:00 SGT 挂 GAT 10:00:00 US/Eastern | 订单类型: IBKR Adaptive (Patient) Limit (严禁 GDE 裸挂 MOC)`,
      `目标仓位: QLD ${(tgtQ * 100).toFixed(1)}% · GDE ${(tgtG * 100).toFixed(1)}% · 美元储备 ${(tgtC * 100).toFixed(1)}% (灰度系数 ${(rolloutScale * 100).toFixed(0)}%)`,
      `1) QLD: ${dShQ === 0 ? '不动' : (dShQ > 0 ? `BUY ${dShQ}` : `SELL ${-dShQ}`)} 股 @ Adaptive Limit 参考 $${pxQ.toFixed(2)} (先卖后买)`,
      `2) GDE: ${dShG === 0 ? '不动' : (dShG > 0 ? `BUY ${dShG}` : `SELL ${-dShG}`)} 股 @ Adaptive Limit 参考 $${pxG.toFixed(2)} (预估单边滑点 ${Math.round(sG_rate * 10000)}bp)`,
      `3) SGOV: ${dShSgov === 0 ? '不动' : (dShSgov > 0 ? `BUY ${dShSgov}` : `SELL ${-dShSgov}`)} 股 @ Limit $${pxSgov.toFixed(2)}`,
      `预计成交后留存美元安全垫: $${Math.max(0, postCashUsd).toFixed(2)} (${totalUsd > 0 ? (Math.max(0, postCashUsd) / totalUsd * 100).toFixed(2) : '0.00'}%)`
    ];
    if (saTriggered) {
      ticketLines.push(`⚠️ S/A = ${(saRatio * 100).toFixed(1)}% > 20%: 须在 2 个交易日内物理划出 S$${Math.round(physicalTransferSgd).toLocaleString()} (≈ US$${Math.round(physicalTransferUsd).toLocaleString()}) 至非进攻仓 A-S，并启动 20 日只出不进冷却期`);
    }

    return {
      asOf: latestEodDate,
      schedule: sched,
      signals: {
        qqqClose: lr.QQQ ? lr.QQQ.close : s.qqq[i],
        gdeClose: lr.GDE ? lr.GDE.close : s.gde[i],
        gdeAdj: s.gde[i],
        gQ, gG, sigQ, sigG, rv20Q, rv20G, rho60, rhoUsed, effr,
        benchmarkCash, estIbkrCashRate, navScale, sgovEligible, cashStreak,
        trigQ, trigG,
        ma50Q: ind.ma50Q[i], ma150Q: ind.ma150Q[i], ma200Q: ind.ma200Q[i],
        ma50G: ind.ma50G[i], ma150G: ind.ma150G[i], ma200G: ind.ma200G[i]
      },
      target: {
        wQ: tgtQ, wG: tgtG, wC: tgtC, rawWQ, rawWG,
        equityExp: eqExp, goldExp, grossLev,
        rolloutScale, inStage1Gray, weeksActive, deadbandUsed, avgGdeSlipBp
      },
      current: {
        valQ, valG, valSgov, freeUsd, valReserve, totalUsd, totalSgdSpot, totalSgd5d,
        curQ, curG, curC, pxQ, pxG, pxSgov, fxSpot, fx5d,
        ddUsd, ddSgd, sgdRedFlag, peakUsd, peakSgd
      },
      triggers: { cbGate, cbDrop, cbDd, capBreach, wedHit, carryoverLock, mode, reduceOnly, reasons },
      slippage: { sQ_bp: Math.round(sQ_rate * 10000), sG_bp: Math.round(sG_rate * 10000), sQ_rate, sG_rate },
      accountRisk: {
        totalLiquidSgd, saRatio, saTriggered, physicalTransferSgd, physicalTransferUsd, cooldownDaysLeft,
        usSitusUsd, estatePct, exDivAlert
      },
      orders: {
        sellFirstCount: (dShQ < 0 ? 1 : 0) + (dShG < 0 ? 1 : 0) + (dShSgov < 0 ? 1 : 0),
        buySecondCount: (dShQ > 0 ? 1 : 0) + (dShG > 0 ? 1 : 0) + (dShSgov > 0 ? 1 : 0),
        rows: [
          { sym: 'QLD', curSh: shQ, delta: dShQ, tgtSh: postShQ, px: pxQ, slipBp: Math.round(sQ_rate * 10000), phase: dShQ < 0 ? 1 : 2 },
          { sym: 'GDE', curSh: shG, delta: dShG, tgtSh: postShG, px: pxG, slipBp: Math.round(sG_rate * 10000), phase: dShG < 0 ? 1 : 2 },
          { sym: 'SGOV', curSh: shS, delta: dShSgov, tgtSh: postShS, px: pxSgov, slipBp: 3, phase: dShSgov < 0 ? 1 : 2 }
        ],
        estCostUsd,
        postCashUsd: Math.max(0, postCashUsd),
        postCashPct: totalUsd > 0 ? Math.max(0, postCashUsd) / totalUsd : 0,
        clipboardText: ticketLines.join('\n')
      }
    };
  }

  const api = {
    isoWeekday,
    isoWeekKey,
    businessDaysBetween,
    getScheduleContext,
    patchLiveData,
    computeReturns,
    buildIndicators,
    targetWeights,
    buildCalendarFlags,
    slipQ,
    slipG,
    idxRange,
    simulate,
    computeLiveDecision
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.SatV2Engine = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
