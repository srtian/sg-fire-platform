// Vercel Serverless Function (Node.js runtime, zero dependencies)
// Fetches recent settled EOD bars & real-time market quotes for QQQ, QLD, GDE, SPY, GLD, SGOV, SGD=X + NY Fed EFFR.
const UA = 'Mozilla/5.0 (compatible; sg-fire-platform/2.0)';
const NY_FMT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit'
});

function toNyDate(sec) {
  return NY_FMT.format(new Date(sec * 1000));
}

async function fetchJson(url, timeoutMs = 8000) {
  const res = await fetch(url, {
    headers: { 'User-Agent': UA },
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.json();
}

async function fetchYahoo(sym, rangeStr = '1mo') {
  const hosts = ['query1.finance.yahoo.com', 'query2.finance.yahoo.com'];
  let lastErr = null;
  for (let i = 0; i < hosts.length; i++) {
    const url = `https://${hosts[i]}/v8/finance/chart/${encodeURIComponent(sym)}?range=${encodeURIComponent(rangeStr)}&interval=1d&events=div,split`;
    try {
      const data = await fetchJson(url, 9000);
      return data.chart.result[0];
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error(`Failed ${sym}`);
}

function calcEma(vals, span) {
  if (!vals.length) return null;
  const k = 2 / (span + 1);
  let e = vals[0];
  for (let i = 1; i < vals.length; i++) e = vals[i] * k + e * (1 - k);
  return e;
}
function calcSma(vals, p) {
  if (vals.length < p) return null;
  let s = 0;
  for (let i = vals.length - p; i < vals.length; i++) s += vals[i];
  return s / p;
}
function calcRvol20(closes) {
  if (closes.length < 22) return null;
  const rets = [];
  for (let i = closes.length - 20; i < closes.length; i++) {
    if (closes[i - 1] > 0 && closes[i] > 0) rets.push(closes[i] / closes[i - 1] - 1);
  }
  if (rets.length < 20) return null;
  const mu = rets.reduce((a, b) => a + b, 0) / 20;
  const vr = rets.reduce((a, b) => a + (b - mu) * (b - mu), 0) / 19;
  return Math.sqrt(vr) * Math.sqrt(252);
}

function computeFactors(parsed) {
  const f = {};
  const hBars = (parsed.HYG && parsed.HYG.bars) || {};
  const iBars = (parsed.IEI && parsed.IEI.bars) || {};
  const crDates = Object.keys(hBars).filter(d => iBars[d] && iBars[d].a > 0).sort();
  const crRatios = crDates.map(d => hBars[d].a / iBars[d].a);
  const crSma = calcSma(crRatios, 150);
  const crGap = crSma ? crRatios[crRatios.length - 1] / crSma - 1 : 0;
  const credOn = crSma ? crGap > 0 : true;

  const qOrd = (parsed.QQQ && parsed.QQQ.ordered) || [];
  if (qOrd.length >= 253) {
    const qc = qOrd.map(r => r.a);
    const ema50 = calcEma(qc, 50), ema200 = calcEma(qc, 200);
    const emaGap = (ema50 && ema200) ? ema50 / ema200 - 1 : 0;
    const r12m = qc[qc.length - 1] / qc[qc.length - 253] - 1;
    const r6m = qc[qc.length - 1] / qc[qc.length - 127] - 1;
    const r3m = qc[qc.length - 1] / qc[qc.length - 64] - 1;
    const rvol20 = calcRvol20(qc) || 0.25;
    const volScale = Math.min(1, 0.25 / rvol20);

    const emaOn = emaGap > 0, m12On = r12m > 0;
    const vote = ((emaOn ? 1 : 0) + (m12On ? 1 : 0) + (credOn ? 1 : 0)) / 3;
    f.qqq = {
      as_of: qOrd[qOrd.length - 1].date,
      ema50_vs_200: Number(emaGap.toFixed(5)),
      ema_on: emaOn,
      r3m: Number(r3m.toFixed(5)),
      r6m: Number(r6m.toFixed(5)),
      r12m: Number(r12m.toFixed(5)),
      m12_on: m12On,
      hyg_iei_vs_sma150: Number(crGap.toFixed(5)),
      credit_on: credOn,
      rvol20: Number(rvol20.toFixed(4)),
      vol_scale: Number(volScale.toFixed(4)),
      qld_target_q3f: Number((vote * volScale).toFixed(4)),
      qld_target_simple: Number((0.5 * (emaOn ? 1 : 0) + 0.5 * (m12On ? 1 : 0)).toFixed(4))
    };
  }
  const legs = {};
  let gCnt = 0, gOn = 0;
  [['spy', 'SPY'], ['gld', 'GLD'], ['tip', 'TIP']].forEach(([k, sym]) => {
    const ord = (parsed[sym] && parsed[sym].ordered) || [];
    if (ord.length >= 200) {
      const cs = ord.map(r => r.a);
      const sma200 = calcSma(cs, 200);
      const gap = sma200 ? cs[cs.length - 1] / sma200 - 1 : 0;
      const r12 = ord.length >= 253 ? cs[cs.length - 1] / cs[cs.length - 253] - 1 : null;
      const on = gap > 0;
      legs[k] = {
        as_of: ord[ord.length - 1].date,
        vs_sma200: Number(gap.toFixed(5)),
        r12m: r12 != null ? Number(r12.toFixed(5)) : null,
        on
      };
      gCnt++;
      if (on) gOn++;
    }
  });
  if (gCnt === 3) {
    f.gde = { legs, lights_on: gOn, gde_target_g3l: Number((gOn / 3).toFixed(4)) };
  }
  const cbuOrd = (parsed['CBU0.L'] && parsed['CBU0.L'].ordered) || [];
  if (cbuOrd.length >= 127) {
    const cc = cbuOrd.map(r => r.a);
    const r6 = cc[cc.length - 1] / cc[cc.length - 127] - 1;
    f.risk_off = {
      as_of: cbuOrd[cbuOrd.length - 1].date,
      cbu0_r6m: Number(r6.toFixed(5)),
      ticker: r6 > 0 ? 'CBU0.L' : 'IB01.L',
      bond_on: r6 > 0
    };
  }
  // Core v8.2 MF3_SMA_Lin_M: [Price>SMA200 + 12M excess(vs IB01.L)>0 + HYG/IEI>SMA150] / 3
  const ibOrd = ((parsed['IB01.L'] && parsed['IB01.L'].ordered) || [])
    .filter(r => r.a >= 90)
    .slice()
    .sort((a, b) => a.date.localeCompare(b.date));
  const core = {};
  const coreDates = [];
  if (ibOrd.length > 0) {
    [['vwra', 'VWRA.L'], ['avgs', 'AVGS.L']].forEach(([k, sym]) => {
      const ord = ((parsed[sym] && parsed[sym].ordered) || [])
        .slice()
        .sort((a, b) => a.date.localeCompare(b.date));
      if (ord.length < 200) return;
      const cs = ord.map(r => r.a);
      const sma200 = calcSma(cs, 200);
      const vsSma200 = sma200 ? cs[cs.length - 1] / sma200 - 1 : 0;
      const sma200On = vsSma200 > 0;

      const ibs = [];
      const ratiosEx = [];
      let j = 0;
      let curIb = ibOrd[0].a;
      for (let i = 0; i < ord.length; i++) {
        const dt = ord[i].date;
        while (j < ibOrd.length && ibOrd[j].date <= dt) {
          curIb = ibOrd[j].a;
          j++;
        }
        ibs.push(curIb);
        ratiosEx.push(curIb > 0 ? ord[i].a / curIb : ord[i].a);
      }

      const baseIdx = ratiosEx.length >= 253 ? ratiosEx.length - 253 : 0;
      const r12m = cs[cs.length - 1] / cs[baseIdx] - 1;
      const ib01R12m = ibs[ibs.length - 1] / ibs[baseIdx] - 1;
      const r12mExRf = ratiosEx[ratiosEx.length - 1] / ratiosEx[baseIdx] - 1;
      const m12On = r12mExRf > 0;
      const votes = (sma200On ? 1 : 0) + (m12On ? 1 : 0) + (credOn ? 1 : 0);
      const asOf = ord[ord.length - 1].date;
      core[k] = {
        as_of: asOf,
        price: Number(cs[cs.length - 1].toFixed(2)),
        sma200: Number(sma200.toFixed(2)),
        vs_sma200: Number(vsSma200.toFixed(5)),
        sma200_on: sma200On,
        r12m: Number(r12m.toFixed(5)),
        ib01_r12m: Number(ib01R12m.toFixed(5)),
        r12m_ex_rf: Number(r12mExRf.toFixed(5)),
        m12_on: m12On,
        credit_on: credOn,
        votes,
        target_mf3: Number((votes / 3).toFixed(4))
      };
      coreDates.push(asOf);
    });
  }
  if (core.vwra && core.avgs) {
    const ro = f.risk_off || {};
    coreDates.sort();
    f.core = {
      as_of: coreDates[coreDates.length - 1],
      credit_on: credOn,
      hyg_iei_vs_sma150: Number(crGap.toFixed(5)),
      risk_off_ticker: ro.ticker || 'IB01.L',
      cbu0_r6m: ro.cbu0_r6m != null ? ro.cbu0_r6m : null,
      vwra: core.vwra,
      avgs: core.avgs
    };
  }
  return f;
}

function parseBars(res, isFx = false) {
  const meta = res.meta || {};
  const ts = res.timestamp || [];
  const q = ((res.indicators || {}).quote || [{}])[0];
  const opens = q.open || [];
  const closes = q.close || [];
  const vols = q.volume || [];
  const adjList = (res.indicators || {}).adjclose || [];
  const adjs = (adjList[0] && adjList[0].adjclose) || closes;

  const nowSec = Math.floor(Date.now() / 1000);
  const todayNy = toNyDate(nowSec);
  const rmt = meta.regularMarketTime || 0;
  const rmp = Number(meta.regularMarketPrice || 0);
  const rmtDt = rmt ? toNyDate(rmt) : null;
  const reg = (meta.currentTradingPeriod || {}).regular || {};
  const regStart = reg.start || 0;
  const regEnd = reg.end || 0;

  let marketState = 'CLOSED';
  if (!isFx && regStart && regEnd) {
    if (nowSec >= regStart && nowSec < regEnd) marketState = 'OPEN';
    else if (nowSec < regStart) marketState = 'PRE';
    else marketState = 'POST';
  }

  const bars = {};
  const ordered = [];
  for (let i = 0; i < ts.length; i++) {
    const dt = toNyDate(ts[i]);
    if (!isFx && dt === todayNy && regStart <= nowSec && nowSec < regEnd) {
      continue;
    }
    let o = opens[i];
    let c = closes[i];
    let a = adjs[i];
    const v = vols[i] != null ? vols[i] : 0;
    if ((c == null || a == null) && dt === rmtDt && rmp > 0) {
      if (isFx || rmt < regStart || nowSec >= regEnd) {
        c = rmp;
        a = rmp;
        if (o == null || o <= 0) o = rmp;
      }
    }
    if (c == null || c <= 0) continue;
    const cf = Number(c);
    const af = (a != null && a > 0) ? Number(a) : cf;
    const of = (o != null && o > 0) ? Number(o) : cf;
    const row = {
      date: dt,
      o: of,
      c: cf,
      a: af,
      ao: of * (af / cf),
      v: Math.round(Number(v) || 0)
    };
    bars[dt] = row;
    ordered.push(row);
  }

  const divs = Object.entries(((res.events || {}).dividends) || {}).map(([k, v]) => ({
    date: toNyDate(Number(k)),
    amount: Number(v.amount || 0)
  })).sort((a, b) => a.date.localeCompare(b.date));

  return {
    bars,
    ordered,
    divs,
    marketState,
    liveQuote: rmp > 0 ? { price: rmp, time: rmt ? toNyDate(rmt) : todayNy } : null
  };
}

module.exports = async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'public, s-maxage=300, stale-while-revalidate=600');
  try {
    const syms = ['QQQ', 'QLD', 'GDE', 'SPY', 'GLD', 'TIP', 'HYG', 'IEI', 'CBU0.L', 'IB01.L', 'VWRA.L', 'AVGS.L', 'SGOV', 'SGD=X'];
    const longSyms = new Set(['QQQ', 'SPY', 'GLD', 'TIP', 'HYG', 'IEI', 'CBU0.L', 'IB01.L', 'VWRA.L', 'AVGS.L']);
    const [effrRes, ...chartRes] = await Promise.allSettled([
      fetchJson('https://markets.newyorkfed.org/api/rates/unsecured/effr/last/10.json', 7000),
      ...syms.map(s => fetchYahoo(s, longSyms.has(s) ? '2y' : '1mo'))
    ]);

    const parsed = {};
    let marketState = 'CLOSED';
    syms.forEach((sym, idx) => {
      const r = chartRes[idx];
      if (r.status === 'fulfilled') {
        parsed[sym] = parseBars(r.value, sym === 'SGD=X');
        if (sym === 'QQQ') marketState = parsed[sym].marketState;
      }
    });

    if (!parsed.QQQ || !parsed.QLD || !parsed.GDE) {
      res.status(502).json({ ok: false, error: 'Upstream market quote unavailable' });
      return;
    }

    const effrMap = {};
    let effrLatest = null;
    let effrDate = null;
    if (effrRes.status === 'fulfilled') {
      const refs = (effrRes.value.refRates || []).filter(r => r.effectiveDate && r.percentRate != null);
      if (refs.length) {
        effrLatest = Number(refs[0].percentRate) / 100;
        effrDate = refs[0].effectiveDate;
      }
      refs.forEach(r => { effrMap[r.effectiveDate] = Number(r.percentRate) / 100; });
    }

    const commonDates = Object.keys(parsed.QQQ.bars)
      .filter(d => parsed.QLD.bars[d] && parsed.GDE.bars[d])
      .sort()
      .slice(-30);

    // Forward-fill EFFR & FX onto aligned US dates
    const fxOrdered = parsed['SGD=X'] ? parsed['SGD=X'].ordered : [];
    const fxSpot = fxOrdered.length ? Number(fxOrdered[fxOrdered.length - 1].c.toFixed(4)) : null;
    const fx5Slice = fxOrdered.slice(-5);
    const fx5d = fx5Slice.length
      ? Number((fx5Slice.reduce((s, r) => s + r.c, 0) / fx5Slice.length).toFixed(4))
      : fxSpot;

    let lastEffr = effrLatest;
    const effrDatesSorted = Object.keys(effrMap).sort();
    if (effrDatesSorted.length) lastEffr = effrMap[effrDatesSorted[0]];

    let lastFx = fxOrdered.length ? fxOrdered[0].c : fxSpot;
    const recentBars = [];
    for (let i = 0; i < commonDates.length; i++) {
      const d = commonDates[i];
      if (effrMap[d] != null) lastEffr = effrMap[d];
      if (parsed['SGD=X'] && parsed['SGD=X'].bars[d]) lastFx = parsed['SGD=X'].bars[d].c;
      const bQ = parsed.QQQ.bars[d];
      const bQLD = parsed.QLD.bars[d];
      const bGDE = parsed.GDE.bars[d];
      const bSGOV = parsed.SGOV && parsed.SGOV.bars[d];
      const prevD = i > 0 ? commonDates[i - 1] : null;
      const prevSGOV = prevD && parsed.SGOV && parsed.SGOV.bars[prevD];
      const sgovR = (bSGOV && prevSGOV)
        ? Number((bSGOV.a / prevSGOV.a - 1).toFixed(7))
        : (lastEffr != null ? Number((Math.max(0, lastEffr - 0.0009) / 252).toFixed(7)) : 0);

      recentBars.push({
        d,
        qqq: Number(bQ.a.toFixed(6)),
        qld: Number(bQLD.a.toFixed(6)),
        qld_ao: Number(bQLD.ao.toFixed(6)),
        gde: Number(bGDE.a.toFixed(6)),
        gde_ao: Number(bGDE.ao.toFixed(6)),
        gde_vol: bGDE.v,
        sgov_r: sgovR,
        effr: lastEffr != null ? Number(lastEffr.toFixed(6)) : null,
        fx: lastFx != null ? Number(lastFx.toFixed(5)) : null
      });
    }

    const quotes = {};
    ['QQQ', 'QLD', 'GDE', 'SGOV', 'CBU0.L', 'IB01.L', 'VWRA.L', 'AVGS.L', 'SPY', 'GLD', 'TIP', 'HYG', 'IEI'].forEach(sym => {
      if (!parsed[sym] || parsed[sym].ordered.length < 2) return;
      const ord = parsed[sym].ordered;
      const cur = ord[ord.length - 1];
      const prv = ord[ord.length - 2];
      quotes[sym] = {
        price: Number(cur.c.toFixed(4)),
        open: Number(cur.o.toFixed(4)),
        adj: Number(cur.a.toFixed(4)),
        chg1d: Number(((cur.a / prv.a - 1) * 100).toFixed(2)),
        vol: cur.v,
        as_of: cur.date,
        live_quote: parsed[sym].liveQuote
      };
    });

    const factors = computeFactors(parsed);
    const latestEodDate = commonDates.length ? commonDates[commonDates.length - 1] : null;
    factors.as_of = latestEodDate;

    res.status(200).json({
      ok: true,
      fetched_utc: new Date().toISOString(),
      market_state: marketState,
      latest_eod_date: latestEodDate,
      effr: effrLatest != null ? Number(effrLatest.toFixed(6)) : null,
      effr_date: effrDate,
      fx_spot: fxSpot,
      fx_5d: fx5d,
      quotes,
      factors,
      dividends: {
        GDE: parsed.GDE.divs || [],
        QLD: parsed.QLD.divs || []
      },
      recent_bars: recentBars
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err && err.message ? err.message : 'Internal error' });
  }
};
