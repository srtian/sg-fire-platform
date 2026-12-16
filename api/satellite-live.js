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

async function fetchYahoo(sym) {
  const hosts = ['query1.finance.yahoo.com', 'query2.finance.yahoo.com'];
  let lastErr = null;
  for (let i = 0; i < hosts.length; i++) {
    const url = `https://${hosts[i]}/v8/finance/chart/${encodeURIComponent(sym)}?range=1mo&interval=1d&events=div,split`;
    try {
      const data = await fetchJson(url, 8000);
      return data.chart.result[0];
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error(`Failed ${sym}`);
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
    const syms = ['QQQ', 'QLD', 'GDE', 'SPY', 'GLD', 'SGOV', 'SGD=X'];
    const [effrRes, ...chartRes] = await Promise.allSettled([
      fetchJson('https://markets.newyorkfed.org/api/rates/unsecured/effr/last/10.json', 7000),
      ...syms.map(s => fetchYahoo(s))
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
      .sort();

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
    ['QQQ', 'QLD', 'GDE', 'SGOV'].forEach(sym => {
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

    const latestEodDate = commonDates.length ? commonDates[commonDates.length - 1] : null;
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
