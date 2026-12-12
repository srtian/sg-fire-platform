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

UA = "Mozilla/5.0 (compatible; Google-Agent; +https://developers.google.com/crawling/docs/crawlers-fetchers/google-agent)"
TICKERS = ["VWRA.L", "WEBN.DE", "AVGS.L", "CBU0.L", "IGLN.L", "IB01.L", "XWR.SI", "XUS.SI"]


def fetch_chart(symbol: str, range_str: str = "1y", interval: str = "1d") -> dict:
    hosts = ("query1.finance.yahoo.com", "query2.finance.yahoo.com")
    delays = (0.8, 3.0, 6.0)
    for attempt, delay in enumerate(delays):
        time.sleep(delay)
        host = hosts[attempt % len(hosts)]
        url = f"https://{host}/v8/finance/chart/{urllib.parse.quote(symbol)}?range={range_str}&interval={interval}"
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


def series_pairs(symbol: str, range_str: str, interval: str = "1d", adjusted: bool = False):
    res = fetch_chart(symbol, range_str, interval)["chart"]["result"][0]
    ts = res.get("timestamp", [])
    closes = None
    if adjusted:
        adj_list = res["indicators"].get("adjclose")
        if adj_list and isinstance(adj_list, list) and isinstance(adj_list[0], dict):
            closes = adj_list[0].get("adjclose")
    if not closes:
        closes = res["indicators"]["quote"][0].get("close", [])
    return [(ts[i], closes[i]) for i in range(min(len(ts), len(closes))) if closes[i] is not None and closes[i] > 0]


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
            ts = res.get("timestamp", [])
            closes_raw = res["indicators"]["quote"][0].get("close", [])
            pairs = [(ts[i], closes_raw[i]) for i in range(min(len(ts), len(closes_raw))) if closes_raw[i] is not None]
            closes = [p[1] for p in pairs]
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

    payload = {
        "as_of": as_of,
        "generated_utc": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "vix": vix_payload,
        "fx": fx_payload,
        "etfs": etfs,
        "macro": macro,
    }

    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)
    print(f"Wrote {out_path} ({len(etfs)} ETFs, macro={sorted(macro)}, as_of={as_of})")


if __name__ == "__main__":
    main()
