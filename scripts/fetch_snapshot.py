#!/usr/bin/env python3
"""Fetch daily ETF, VIX, FX and macro snapshot (Yahoo Finance chart API + US Treasury CSV, zero third-party deps)."""
import datetime
import json
import math
import os
import time
import urllib.error
import urllib.parse
import urllib.request
from zoneinfo import ZoneInfo

UA = "Mozilla/5.0 (compatible; Google-Agent; +https://developers.google.com/crawling/docs/crawlers-fetchers/google-agent)"
TICKERS = ["VWRA.L", "WEBN.DE", "AVGS.L", "CBU0.L", "IGLN.L", "IB01.L", "XWR.SI", "XUS.SI"]


def fetch_chart(symbol: str, range_str: str = "1y", interval: str = "1d", events: str = "") -> dict:
    hosts = ("query1.finance.yahoo.com", "query2.finance.yahoo.com")
    delays = (0.8, 3.0, 6.0)
    ev_q = f"&events={urllib.parse.quote(events)}" if events else ""
    for attempt, delay in enumerate(delays):
        time.sleep(delay)
        host = hosts[attempt % len(hosts)]
        url = f"https://{host}/v8/finance/chart/{urllib.parse.quote(symbol)}?range={range_str}&interval={interval}{ev_q}"
        req = urllib.request.Request(url, headers={"User-Agent": UA})
        try:
            with urllib.request.urlopen(req, timeout=12) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            if exc.code in (429, 500, 502, 503, 504) and attempt < len(delays) - 1:
                continue
            raise
        except urllib.error.URLError:
            if attempt < len(delays) - 1:
                continue
            raise


BOT_UA = "sg-fire-platform-snapshot/1.0 (+https://github.com/srtian/sg-fire-platform)"


def fetch_text(url: str) -> str:
    req = urllib.request.Request(url, headers={"User-Agent": BOT_UA})
    with urllib.request.urlopen(req, timeout=15) as resp:
        return resp.read().decode("utf-8", errors="replace")


def extract_settled_bars(res: dict, is_fx: bool = False):
    """Extract settled bars (t_sec, date_str, open, close, adjclose, volume), backfilling settled regularMarketPrice if needed."""
    meta = res.get("meta", {})
    tz_name = meta.get("exchangeTimezoneName") or "UTC"
    try:
        ex_tz = ZoneInfo(tz_name)
    except Exception:
        ex_tz = datetime.timezone.utc

    ts = res.get("timestamp") or []
    quote = (res.get("indicators", {}).get("quote") or [{}])[0]
    opens = quote.get("open") or []
    closes = quote.get("close") or []
    vols = quote.get("volume") or []
    adj_list = res.get("indicators", {}).get("adjclose") or []
    adjs = (adj_list[0].get("adjclose") if adj_list and isinstance(adj_list[0], dict) else None) or closes

    now_ts = datetime.datetime.now(datetime.timezone.utc).timestamp()
    today_ex = datetime.datetime.now(ex_tz).strftime("%Y-%m-%d")
    rmt = meta.get("regularMarketTime")
    rmp = meta.get("regularMarketPrice")
    rmt_dt = datetime.datetime.fromtimestamp(rmt, tz=ex_tz).strftime("%Y-%m-%d") if rmt else None
    reg = (meta.get("currentTradingPeriod") or {}).get("regular") or {}
    reg_start = reg.get("start") or 0
    reg_end = reg.get("end") or 0

    out = []
    for i, t in enumerate(ts):
        dt = datetime.datetime.fromtimestamp(t, tz=ex_tz).strftime("%Y-%m-%d")
        if (not is_fx) and dt == today_ex and reg_start <= now_ts < reg_end:
            continue
        o = opens[i] if i < len(opens) else None
        c = closes[i] if i < len(closes) else None
        a = adjs[i] if i < len(adjs) else None
        v = vols[i] if i < len(vols) else 0
        if (c is None or a is None) and dt == rmt_dt and rmp and float(rmp) > 0:
            if is_fx or (rmt < reg_start or now_ts >= reg_end):
                c = float(rmp)
                a = float(rmp)
                if o is None or float(o) <= 0:
                    o = float(rmp)
        if c is None or float(c) <= 0:
            continue
        c_f = float(c)
        a_f = float(a) if (a is not None and float(a) > 0) else c_f
        o_f = float(o) if (o is not None and float(o) > 0) else c_f
        out.append({"ts": t, "date": dt, "o": o_f, "c": c_f, "a": a_f, "v": int(v or 0)})
    return out


def series_pairs(symbol: str, range_str: str, interval: str = "1d", adjusted: bool = False):
    res = fetch_chart(symbol, range_str, interval)["chart"]["result"][0]
    bars = extract_settled_bars(res, is_fx=symbol.endswith("=X"))
    return [(b["ts"], b["a"] if adjusted else b["c"]) for b in bars]


def treasury_table(kind: str, cols):
    """Multi-tenor yields from the US Treasury's public daily yield-curve CSV. kind: 'real' or 'nominal'."""
    typ = "daily_treasury_real_yield_curve" if kind == "real" else "daily_treasury_yield_curve"
    table = {}
    year = datetime.date.today().year
    cutoff = (datetime.date.today() - datetime.timedelta(days=400)).isoformat()
    for y in (year - 1, year):
        url = ("https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/"
               f"{y}/all?type={typ}&field_tdr_date_value={y}&page&_format=csv")
        lines = fetch_text(url).strip().splitlines()
        if len(lines) < 2:
            continue
        header = [h.strip().strip('"').upper() for h in lines[0].split(",")]
        idxs = {c: header.index(c) for c in cols if c in header}
        if not idxs:
            continue
        for line in lines[1:]:
            parts = [x.strip().strip('"') for x in line.split(",")]
            try:
                m, d, yy = parts[0].split("/")
                dt = f"{yy}-{int(m):02d}-{int(d):02d}"
            except (ValueError, IndexError):
                continue
            if dt < cutoff:
                continue
            row_vals = {}
            for c, idx in idxs.items():
                if idx < len(parts) and parts[idx] not in ("", "N/A"):
                    try:
                        row_vals[c] = float(parts[idx])
                    except ValueError:
                        continue
            if row_vals:
                table.setdefault(dt, {}).update(row_vals)
    return dict(sorted(table.items()))


def thin(values, n=24, digits=2):
    if not values:
        return []
    step = max(1, len(values) // n)
    out = [round(v, digits) for v in values[::step]][-n:]
    if out[-1] != round(values[-1], digits):
        out.append(round(values[-1], digits))
    return out


def pct_returns(closes):
    return [closes[i] / closes[i - 1] - 1.0 for i in range(1, len(closes)) if closes[i - 1] > 0]


def corr(a, b):
    n = min(len(a), len(b))
    if n < 20:
        return None
    a, b = a[-n:], b[-n:]
    ma, mb = sum(a) / n, sum(b) / n
    cov = sum((x - ma) * (y - mb) for x, y in zip(a, b))
    va = sum((x - ma) ** 2 for x in a)
    vb = sum((y - mb) ** 2 for y in b)
    if va <= 0 or vb <= 0:
        return None
    return round(cov / math.sqrt(va * vb), 2)


def aligned_returns(pairs_a, pairs_b, bucket=86400):
    """Align two (ts, close) series on calendar buckets and return paired returns."""
    da = {int(t // bucket): c for t, c in pairs_a}
    db = {int(t // bucket): c for t, c in pairs_b}
    keys = sorted(set(da) & set(db))
    ca = [da[k] for k in keys]
    cb = [db[k] for k in keys]
    return pct_returns(ca), pct_returns(cb)


def build_macro(prev_macro, etf_pairs):
    """Each field carries its own as_of; on fetch failure the previous good value is kept."""
    today = datetime.date.today().isoformat()
    yr_cutoff = (datetime.date.today() - datetime.timedelta(days=365)).isoformat()
    macro = dict(prev_macro or {})

    def keep(key, fn):
        try:
            val = fn()
            if val:
                macro[key] = val
        except Exception as exc:  # network / parse errors must not break the snapshot
            print(f"WARN macro.{key}: {exc}")

    nom_tbl = {}
    try:
        nom_tbl = treasury_table("nominal", ("3 MO", "2 YR", "5 YR", "10 YR"))
    except Exception as exc:
        print(f"WARN macro.treasury_nominal: {exc}")

    real_tbl = {}
    try:
        real_tbl = treasury_table("real", ("5 YR", "10 YR"))
    except Exception as exc:
        print(f"WARN macro.treasury_real: {exc}")

    def yield_field(tbl, kind, digits=2):
        def fn():
            rows = [(d, vals["10 YR"]) for d, vals in sorted(tbl.items()) if "10 YR" in vals]
            if not rows:
                return None
            vals = [v for _, v in rows]
            yr = [v for d, v in rows if d >= yr_cutoff]
            return {
                "last": round(vals[-1], digits),
                "as_of": rows[-1][0],
                "chg1y": round(vals[-1] - yr[0], digits) if yr else None,
                "spark": thin(yr or vals, 24, digits),
                "src": f"US Treasury {'real' if kind == 'real' else 'nominal'} yield curve 10Y",
            }
        return fn

    keep("real10", yield_field(real_tbl, "real"))
    keep("nom10", yield_field(nom_tbl, "nominal"))

    def infl_5y5y():
        dates = sorted(set(nom_tbl) & set(real_tbl))
        rows = []
        for d in dates:
            n, r = nom_tbl[d], real_tbl[d]
            if "10 YR" in n and "5 YR" in n and "10 YR" in r and "5 YR" in r:
                be10 = n["10 YR"] - r["10 YR"]
                be5 = n["5 YR"] - r["5 YR"]
                fwd = 2.0 * be10 - be5
                rows.append((d, fwd, be10, be5))
        if not rows:
            return None
        all_fwd = [x[1] for x in rows]
        yr_fwd = [x[1] for x in rows if x[0] >= yr_cutoff]
        last_date, last_fwd, last_be10, last_be5 = rows[-1]
        return {
            "last": round(last_fwd, 2),
            "be10": round(last_be10, 2),
            "be5": round(last_be5, 2),
            "as_of": last_date,
            "chg1y": round(last_fwd - yr_fwd[0], 2) if yr_fwd else None,
            "spark": thin(yr_fwd or all_fwd, 24, 2),
            "src": "US Treasury 5Y/10Y TIPS breakeven",
        }
    keep("infl5y5y", infl_5y5y)

    def curve_10_3m():
        rows = []
        for d, n in sorted(nom_tbl.items()):
            if "10 YR" in n and "3 MO" in n:
                s10_3m = n["10 YR"] - n["3 MO"]
                s10_2y = (n["10 YR"] - n["2 YR"]) if "2 YR" in n else None
                rows.append((d, s10_3m, s10_2y))
        if not rows:
            return None
        all_vals = [x[1] for x in rows]
        yr_vals = [x[1] for x in rows if x[0] >= yr_cutoff]
        last_date, last_s10_3m, last_s10_2y = rows[-1]
        return {
            "last": round(last_s10_3m, 2),
            "spread2y": round(last_s10_2y, 2) if last_s10_2y is not None else None,
            "min1y": round(min(yr_vals), 2) if yr_vals else None,
            "as_of": last_date,
            "spark": thin(yr_vals or all_vals, 24, 2),
            "src": "US Treasury 10Y-3M / 10Y-2Y",
        }
    keep("curve10_3m", curve_10_3m)

    def credit_hy():
        hyg_pairs = series_pairs("HYG", "1y", "1d", adjusted=True)
        iei_pairs = series_pairs("IEI", "1y", "1d", adjusted=True)
        da = {int(t // 86400): (t, c) for t, c in hyg_pairs}
        db = {int(t // 86400): (t, c) for t, c in iei_pairs}
        keys = sorted(set(da) & set(db))
        if len(keys) < 22:
            return None
        ratios = [da[k][1] / db[k][1] for k in keys]
        last_ratio = ratios[-1]
        hi52 = max(ratios)
        dd = round((last_ratio / hi52 - 1.0) * 100.0, 2)
        r1m = round((last_ratio / ratios[-22] - 1.0) * 100.0, 2)
        last_ts = max(da[keys[-1]][0], db[keys[-1]][0])
        as_of_str = datetime.datetime.fromtimestamp(last_ts, tz=datetime.timezone.utc).strftime("%Y-%m-%d")
        return {
            "last": dd,
            "ratio": round(last_ratio, 4),
            "r1m": r1m,
            "as_of": as_of_str,
            "spark": thin(ratios, 24, 4),
            "src": "Yahoo HYG/IEI (adj)",
        }
    keep("credit_hy", credit_hy)

    def cnh():
        for sym in ("CNY=X", "CNH=X", "USDCNH=X"):
            try:
                pairs = series_pairs(sym, "1y")
            except Exception as exc:
                print(f"WARN {sym}: {exc}")
                continue
            closes = [c for _, c in pairs]
            print(f"INFO {sym}: {len(closes)} closes")
            if len(closes) >= 22:
                break
        else:
            return None
        return {
            "last": round(closes[-1], 4),
            "as_of": datetime.datetime.fromtimestamp(pairs[-1][0], tz=datetime.timezone.utc).strftime("%Y-%m-%d"),
            "r3m": round((closes[-1] / closes[-63] - 1.0) * 100.0, 2) if len(closes) >= 63 else None,
            "spark": thin(closes, 24, 4),
            "src": f"Yahoo {sym}",
        }
    keep("usdcnh", cnh)

    def stock_bond():
        # 3-year weekly correlation of US equities (SPY) vs 7-10y Treasuries (IEF)
        ra, rb = aligned_returns(series_pairs("SPY", "3y", "1wk"), series_pairs("IEF", "3y", "1wk"), bucket=7 * 86400)
        val = corr(ra, rb)
        if val is None:
            return None
        return {"last": val, "as_of": today, "window": "3y weekly SPY/IEF", "src": "Yahoo"}
    keep("stock_bond_corr", stock_bond)

    def gold_equity():
        if "IGLN.L" not in etf_pairs or "VWRA.L" not in etf_pairs:
            return None
        ra, rb = aligned_returns(etf_pairs["VWRA.L"], etf_pairs["IGLN.L"])
        val = corr(ra[-252:], rb[-252:])
        if val is None:
            return None
        return {"last": val, "as_of": today, "window": "1y daily VWRA/IGLN", "src": "Yahoo"}
    keep("gold_equity_corr", gold_equity)

    return macro


def calc_rsi(closes, period=14):
    if len(closes) < period + 1:
        return None
    gains, losses = [], []
    for i in range(1, len(closes)):
        d = closes[i] - closes[i - 1]
        gains.append(max(d, 0.0))
        losses.append(max(-d, 0.0))
    avg_gain = sum(gains[-period:]) / period
    avg_loss = sum(losses[-period:]) / period
    if avg_loss == 0:
        return 100.0
    rs = avg_gain / avg_loss
    return round(100.0 - (100.0 / (1.0 + rs)), 1)


def calc_vol20(closes):
    if len(closes) < 22:
        return None
    rets = [math.log(closes[i] / closes[i - 1]) for i in range(1, len(closes)) if closes[i - 1] > 0 and closes[i] > 0]
    r20 = rets[-20:]
    if len(r20) < 20:
        return None
    mean = sum(r20) / len(r20)
    var = sum((x - mean) ** 2 for x in r20) / (len(r20) - 1)
    vol = math.sqrt(var) * math.sqrt(252) * 100.0
    return None if vol > 100 else round(vol, 1)


def _calc_ema(vals, span):
    if not vals:
        return None
    k = 2.0 / (span + 1.0)
    e = vals[0]
    for v in vals[1:]:
        e = v * k + e * (1.0 - k)
    return e


def _calc_sma(vals, period):
    if len(vals) < period:
        return None
    return sum(vals[-period:]) / float(period)


def _calc_simple_rvol20(closes):
    if len(closes) < 22:
        return None
    rets = [(closes[i] / closes[i - 1] - 1.0) for i in range(1, len(closes)) if closes[i - 1] > 0 and closes[i] > 0]
    r20 = rets[-20:]
    if len(r20) < 20:
        return None
    mean = sum(r20) / 20.0
    var = sum((x - mean) ** 2 for x in r20) / 19.0
    return math.sqrt(var) * math.sqrt(252.0)


def compute_orthogonal_factors(series_map):
    """Compute Q_3F (QLD), G_3Leg (GDE), DynBond (CBU0/IB01), and Core MF3_SMA_Lin_M (VWRA/AVGS) signals."""
    f = {}
    missing = []
    for sym in ("QQQ", "SPY", "GLD", "TIP", "HYG", "IEI", "CBU0.L", "IB01.L", "VWRA.L", "AVGS.L"):
        if sym not in series_map or len(series_map[sym]) < 130:
            missing.append(sym)

    # Shared credit ratio signal: HYG/IEI > SMA150
    hyg_map = dict(series_map.get("HYG") or [])
    iei_map = dict(series_map.get("IEI") or [])
    common_cr = sorted(set(hyg_map.keys()) & set(iei_map.keys()))
    ratios_cr = [hyg_map[d] / iei_map[d] for d in common_cr if iei_map[d] > 0]
    cr_sma150 = _calc_sma(ratios_cr, 150) if len(ratios_cr) >= 150 else None
    cr_gap = (ratios_cr[-1] / cr_sma150 - 1.0) if cr_sma150 else 0.0
    cred_on = bool(cr_gap > 0) if cr_sma150 else True

    # 1. Q_3F: EMA50>EMA200 + 12M>0 + HYG/IEI>SMA150, scaled by min(1, 25%/RVol20)
    qqq = series_map.get("QQQ") or []
    if len(qqq) >= 253:
        qc = [x[1] for x in qqq]
        ema50 = _calc_ema(qc, 50)
        ema200 = _calc_ema(qc, 200)
        ema_gap = (ema50 / ema200 - 1.0) if (ema50 and ema200) else 0.0
        r12m = qc[-1] / qc[-253] - 1.0
        r3m = qc[-1] / qc[-64] - 1.0 if len(qc) >= 64 else 0.0
        r6m = qc[-1] / qc[-127] - 1.0 if len(qc) >= 127 else 0.0
        rvol20 = _calc_simple_rvol20(qc) or 0.25
        vol_scale = min(1.0, 0.25 / rvol20) if rvol20 > 0 else 1.0

        ema_on = ema_gap > 0
        m12_on = r12m > 0
        q_vote = (int(ema_on) + int(m12_on) + int(cred_on)) / 3.0
        q_target_3f = round(q_vote * vol_scale, 4)
        q_target_simple = round(0.5 * int(ema_on) + 0.5 * int(m12_on), 4)

        f["qqq"] = {
            "as_of": qqq[-1][0],
            "ema50_vs_200": round(ema_gap, 5),
            "ema_on": ema_on,
            "r3m": round(r3m, 5),
            "r6m": round(r6m, 5),
            "r12m": round(r12m, 5),
            "m12_on": m12_on,
            "hyg_iei_vs_sma150": round(cr_gap, 5),
            "credit_on": cred_on,
            "rvol20": round(rvol20, 4),
            "vol_scale": round(vol_scale, 4),
            "qld_target_q3f": q_target_3f,
            "qld_target_simple": q_target_simple,
        }

    # 2. G_3Leg: SPY>SMA200 + GLD>SMA200 + TIP>SMA200
    g_legs = {}
    g_cnt = 0
    g_ok = 0
    for key, sym in (("spy", "SPY"), ("gld", "GLD"), ("tip", "TIP")):
        arr = series_map.get(sym) or []
        if len(arr) >= 200:
            cs = [x[1] for x in arr]
            sma200 = _calc_sma(cs, 200)
            gap = cs[-1] / sma200 - 1.0 if sma200 else 0.0
            r12 = cs[-1] / cs[-253] - 1.0 if len(cs) >= 253 else None
            on = gap > 0
            g_legs[key] = {
                "as_of": arr[-1][0],
                "vs_sma200": round(gap, 5),
                "r12m": round(r12, 5) if r12 is not None else None,
                "on": on,
            }
            g_cnt += 1
            if on:
                g_ok += 1
    if g_cnt == 3:
        f["gde"] = {
            "legs": g_legs,
            "lights_on": g_ok,
            "gde_target_g3l": round(g_ok / 3.0, 4),
        }

    # 3. DynBond: CBU0 6M (126 trading days) return > 0 -> CBU0.L else IB01.L
    cbu = series_map.get("CBU0.L") or []
    if len(cbu) >= 127:
        cc = [x[1] for x in cbu]
        r6 = cc[-1] / cc[-127] - 1.0
        f["risk_off"] = {
            "as_of": cbu[-1][0],
            "cbu0_r6m": round(r6, 5),
            "ticker": "CBU0.L" if r6 > 0 else "IB01.L",
            "bond_on": r6 > 0,
        }

    # 4. Core v8.2 MF3_SMA_Lin_M: [Price>SMA200 + 12M excess(vs IB01.L)>0 + HYG/IEI>SMA150] / 3
    ib_bars = sorted([(d, a) for d, a in (series_map.get("IB01.L") or []) if a >= 90.0], key=lambda x: x[0])
    core = {}
    core_dates = []
    if ib_bars:
        for key, sym in (("vwra", "VWRA.L"), ("avgs", "AVGS.L")):
            arr = sorted(series_map.get(sym) or [], key=lambda x: x[0])
            if len(arr) < 200:
                continue
            cs = [x[1] for x in arr]
            sma200 = _calc_sma(cs, 200)
            vs_sma200 = cs[-1] / sma200 - 1.0 if sma200 else 0.0
            sma200_on = bool(vs_sma200 > 0)

            # Align IB01.L onto asset dates (forward-fill latest IB01.L <= date; fallback to first IB01.L)
            ibs = []
            ratios_ex = []
            j = 0
            cur_ib = ib_bars[0][1]
            for d, a in arr:
                while j < len(ib_bars) and ib_bars[j][0] <= d:
                    cur_ib = ib_bars[j][1]
                    j += 1
                ibs.append(cur_ib)
                ratios_ex.append(a / cur_ib if cur_ib > 0 else a)

            look = 252 if len(ratios_ex) >= 253 else 0
            base_idx = -253 if look == 252 else 0
            r12m = cs[-1] / cs[base_idx] - 1.0
            ib01_r12m = ibs[-1] / ibs[base_idx] - 1.0
            r12m_ex_rf = ratios_ex[-1] / ratios_ex[base_idx] - 1.0
            m12_on = bool(r12m_ex_rf > 0)

            votes = int(sma200_on) + int(m12_on) + int(cred_on)
            core[key] = {
                "as_of": arr[-1][0],
                "price": round(cs[-1], 2),
                "sma200": round(sma200, 2),
                "vs_sma200": round(vs_sma200, 5),
                "sma200_on": sma200_on,
                "r12m": round(r12m, 5),
                "ib01_r12m": round(ib01_r12m, 5),
                "r12m_ex_rf": round(r12m_ex_rf, 5),
                "m12_on": m12_on,
                "credit_on": cred_on,
                "votes": votes,
                "target_mf3": round(votes / 3.0, 4),
            }
            core_dates.append(arr[-1][0])

    if "vwra" in core and "avgs" in core:
        ro = f.get("risk_off") or {}
        f["core"] = {
            "as_of": max(core_dates),
            "credit_on": cred_on,
            "hyg_iei_vs_sma150": round(cr_gap, 5),
            "risk_off_ticker": ro.get("ticker", "IB01.L"),
            "cbu0_r6m": ro.get("cbu0_r6m"),
            "vwra": core["vwra"],
            "avgs": core["avgs"],
        }

    if f:
        f["missing"] = missing
    return f


def build_satellite_snapshot(prev_sat, fx_closes):
    """Latest settled quotes for satellite & factor tickers, NY Fed EFFR, FX, and v3.0/v8.2 orthogonal factors."""
    sat = dict(prev_sat or {})
    quotes = dict(sat.get("quotes") or {})
    latest_dt = sat.get("as_of") or ""

    fetch_syms = ("QQQ", "QLD", "GDE", "SGOV", "SPY", "GLD", "TIP", "HYG", "IEI", "CBU0.L", "IB01.L", "VWRA.L", "AVGS.L")
    long_syms = ("QQQ", "SPY", "GLD", "TIP", "HYG", "IEI", "CBU0.L", "IB01.L", "VWRA.L", "AVGS.L")
    series_map = {}
    for sym in fetch_syms:
        try:
            range_str = "2y" if sym in long_syms else "1mo"
            res = fetch_chart(sym, range_str, "1d", events="div,split")["chart"]["result"][0]
            bars = extract_settled_bars(res, is_fx=False)
            if len(bars) >= 2:
                cur, prv = bars[-1], bars[-2]
                quotes[sym] = {
                    "price": round(cur["c"], 4),
                    "open": round(cur["o"], 4),
                    "adj": round(cur["a"], 4),
                    "chg1d": round((cur["a"] / prv["a"] - 1.0) * 100.0, 2),
                    "vol": cur["v"],
                    "as_of": cur["date"],
                }
                if sym in long_syms:
                    if sym == "IB01.L":
                        series_map[sym] = [(b["date"], b["a"]) for b in bars if b["a"] >= 90.0]
                    else:
                        series_map[sym] = [(b["date"], b["a"]) for b in bars]
                if sym in ("QQQ", "QLD", "GDE") and cur["date"] > latest_dt:
                    latest_dt = cur["date"]
        except Exception as exc:
            print(f"WARN satellite.{sym}: {exc}")

    # Compute orthogonal v3.0 factor signals (preserve previous if partial fetch fails)
    new_factors = compute_orthogonal_factors(series_map)
    if new_factors:
        prev_f = dict(sat.get("factors") or {})
        merged_f = dict(prev_f)
        for k, v in new_factors.items():
            merged_f[k] = v
        merged_f["as_of"] = latest_dt
        sat["factors"] = merged_f

    # NY Fed official EFFR (fallback to US Treasury 3 MO if unavailable)
    try:
        effr_raw = json.loads(fetch_text("https://markets.newyorkfed.org/api/rates/unsecured/effr/last/5.json"))
        refs = [r for r in (effr_raw.get("refRates") or []) if r.get("percentRate") is not None]
        if refs:
            sat["effr"] = round(float(refs[0]["percentRate"]) / 100.0, 6)
            sat["effr_date"] = refs[0].get("effectiveDate")
            sat["effr_src"] = "NY Fed EFFR"
    except Exception as exc:
        print(f"WARN satellite.effr: {exc}")
        if "effr" not in sat:
            try:
                nom = treasury_table("nominal", ("3 MO",))
                rows = [(d, v["3 MO"]) for d, v in sorted(nom.items()) if "3 MO" in v]
                if rows:
                    sat["effr"] = round(rows[-1][1] / 100.0, 6)
                    sat["effr_date"] = rows[-1][0]
                    sat["effr_src"] = "US Treasury 3M fallback"
            except Exception as exc2:
                print(f"WARN satellite.effr_fallback: {exc2}")

    if fx_closes:
        sat["usdsgd_spot"] = round(fx_closes[-1], 4)
        w5 = fx_closes[-5:]
        sat["usdsgd_5d"] = round(sum(w5) / len(w5), 4)

    sat["as_of"] = latest_dt
    sat["quotes"] = quotes
    return sat


def main():
    out_path = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "snapshot.json")
    prev_payload = {}
    try:
        with open(out_path, encoding="utf-8") as f:
            prev_payload = json.load(f)
    except Exception:
        pass

    prev_etfs = prev_payload.get("etfs", {})
    etfs = dict(prev_etfs)
    etf_pairs = {}
    latest_ts = 0

    for t in TICKERS:
        try:
            data = fetch_chart(t, "1y")
            res = data["chart"]["result"][0]
            bars = extract_settled_bars(res, is_fx=False)
            pairs = [(b["ts"], b["c"]) for b in bars]
            closes = [b["c"] for b in bars]
            if len(closes) < 2:
                continue
            etf_pairs[t] = pairs
            latest_ts = max(latest_ts, pairs[-1][0])
            price = closes[-1]
            prev = closes[-2]
            hi52 = max(closes)
            lo52 = min(closes)
            ma50 = sum(closes[-50:]) / min(50, len(closes)) if len(closes) >= 30 else None
            ma200 = sum(closes[-200:]) / 200.0 if len(closes) >= 180 else None
            r1m = ((price / closes[-22]) - 1.0) * 100.0 if len(closes) >= 22 else None
            r1y = ((price / closes[0]) - 1.0) * 100.0 if len(closes) >= 180 else None
            step = max(1, len(closes) // 24)
            spark = [round(closes[i], 2) for i in range(0, len(closes), step)][-24:]
            if spark[-1] != round(price, 2):
                spark.append(round(price, 2))
            etfs[t] = {
                "price": round(price, 2),
                "chg1d": round(((price / prev) - 1.0) * 100.0, 2),
                "r1m": round(r1m, 2) if r1m is not None else None,
                "r1y": round(r1y, 2) if r1y is not None else None,
                "hi52": round(hi52, 2),
                "lo52": round(lo52, 2),
                "dd": round(((price / hi52) - 1.0) * 100.0, 2),
                "ma50": round(ma50, 2) if ma50 is not None else None,
                "ma200": round(ma200, 2) if ma200 is not None else None,
                "vol20": calc_vol20(closes),
                "rsi": calc_rsi(closes),
                "spark": spark,
            }
        except Exception as exc:
            print(f"WARN {t}: {exc}")

    vix_data = {}
    for sym in ["^VIX", "^VIX3M"]:
        try:
            d = fetch_chart(sym, "3mo")
            closes = [c for c in d["chart"]["result"][0]["indicators"]["quote"][0].get("close", []) if c is not None]
            if closes:
                vix_data[sym] = {
                    "last": round(closes[-1], 2),
                    "spark20": [round(x, 2) for x in closes[-20:]],
                }
        except Exception as exc:
            print(f"WARN {sym}: {exc}")

    prev_vix = prev_payload.get("vix", {})
    vix_last = vix_data.get("^VIX", {}).get("last", prev_vix.get("vix"))
    vix3m_last = vix_data.get("^VIX3M", {}).get("last", prev_vix.get("vix3m"))
    ratio = round(vix_last / vix3m_last, 3) if (vix_last and vix3m_last and vix3m_last > 0) else prev_vix.get("ratio")
    vix_payload = {
        "vix": vix_last,
        "vix3m": vix3m_last,
        "ratio": ratio,
        "spark20": vix_data.get("^VIX", {}).get("spark20") or prev_vix.get("spark20", []),
    }

    fx_payload = prev_payload.get("fx") or {
        "usdsgd": 1.295,
        "chg1d": None,
        "r1m": None,
        "r3m": None,
        "spark20": [],
    }
    fx_closes = []
    try:
        fx_raw = fetch_chart("SGD=X", "3mo")
        fx_closes = [c for c in fx_raw["chart"]["result"][0]["indicators"]["quote"][0].get("close", []) if c is not None]
        if len(fx_closes) >= 2:
            last_fx = fx_closes[-1]
            prev_fx = fx_closes[-2]
            fx_payload = {
                "usdsgd": round(last_fx, 4),
                "chg1d": round(((last_fx / prev_fx) - 1.0) * 100.0, 2),
                "r1m": round(((last_fx / fx_closes[-22]) - 1.0) * 100.0, 2) if len(fx_closes) >= 22 else None,
                "r3m": round(((last_fx / fx_closes[0]) - 1.0) * 100.0, 2) if len(fx_closes) >= 3 else None,
                "spark20": [round(x, 4) for x in fx_closes[-20:]],
            }
    except Exception as exc:
        print(f"WARN SGD=X: {exc}")

    fresh_as_of = (
        datetime.datetime.fromtimestamp(latest_ts, tz=datetime.timezone.utc).strftime("%Y-%m-%d")
        if latest_ts
        else ""
    )
    prev_as_of = prev_payload.get("as_of") or ""
    as_of = fresh_as_of if (fresh_as_of and fresh_as_of >= prev_as_of) else (prev_as_of or datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%d"))

    prev_macro = prev_payload.get("macro", {})
    macro = build_macro(prev_macro, etf_pairs)
    satellite = build_satellite_snapshot(prev_payload.get("satellite", {}), fx_closes)

    payload = {
        "as_of": as_of,
        "generated_utc": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "vix": vix_payload,
        "fx": fx_payload,
        "etfs": etfs,
        "macro": macro,
        "satellite": satellite,
    }

    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)
    print(f"Wrote {out_path} ({len(etfs)} ETFs, macro={sorted(macro)}, sat={sorted(satellite.get('quotes', {}))}, as_of={as_of})")


if __name__ == "__main__":
    main()

