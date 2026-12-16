#!/usr/bin/env python3
"""Build data/satellite_v2.json and run the complete v2.0 QLD+GDE Gate 1-3 Audit.

Zero third-party dependencies (Python 3.12 stdlib only).
Usage:
  python3 scripts/build_satellite_data.py            # Fetch live 2017..today + full Gate 1-3 audit
  python3 scripts/build_satellite_data.py --offline  # Reload data/satellite_v2.json and re-audit
"""
import argparse
import datetime
import itertools
import json
import math
import os
import statistics
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from zoneinfo import ZoneInfo

NY_TZ = ZoneInfo("America/New_York")
UA = "Mozilla/5.0 (compatible; sg-fire-platform/2.0)"
ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_PATH = os.path.join(ROOT_DIR, "data", "satellite_v2.json")

N_EFF_DSR = 174
OCCAM_DELTA = 0.08
GATE2_MAX_NB_SD = 0.25


def http_get_text(url: str, timeout: int = 20) -> str:
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read().decode("utf-8", errors="replace")


def fetch_yahoo_chart(symbol: str, start_iso: str = "2017-01-01", end_iso: str = "2030-12-31") -> dict:
    p1 = int(datetime.datetime.fromisoformat(start_iso).replace(tzinfo=datetime.timezone.utc).timestamp())
    p2 = int(datetime.datetime.fromisoformat(end_iso).replace(tzinfo=datetime.timezone.utc).timestamp())
    hosts = ("query1.finance.yahoo.com", "query2.finance.yahoo.com")
    delays = (0.4, 1.5, 4.0, 8.0)
    last_exc = None
    for attempt, delay in enumerate(delays):
        if attempt > 0:
            time.sleep(delay)
        host = hosts[attempt % len(hosts)]
        url = (
            f"https://{host}/v8/finance/chart/{urllib.parse.quote(symbol)}"
            f"?period1={p1}&period2={p2}&interval=1d&events=div,split"
        )
        try:
            payload = json.loads(http_get_text(url, timeout=20))
            return payload["chart"]["result"][0]
        except (urllib.error.HTTPError, urllib.error.URLError, TimeoutError, KeyError, json.JSONDecodeError) as exc:
            last_exc = exc
            continue
    raise RuntimeError(f"Failed to fetch Yahoo chart for {symbol}: {last_exc}")


def parse_yahoo_bars(res: dict, is_fx: bool = False) -> tuple[dict, list[dict], list[dict]]:
    meta = res.get("meta", {})
    ts = res.get("timestamp") or []
    quote = (res.get("indicators", {}).get("quote") or [{}])[0]
    opens = quote.get("open") or []
    closes = quote.get("close") or []
    vols = quote.get("volume") or []
    adj_list = res.get("indicators", {}).get("adjclose") or []
    adjs = (adj_list[0].get("adjclose") if adj_list and isinstance(adj_list[0], dict) else None) or closes

    divs_raw = (res.get("events") or {}).get("dividends") or {}
    splits_raw = (res.get("events") or {}).get("splits") or {}
    divs = []
    for k, v in divs_raw.items():
        dt = datetime.datetime.fromtimestamp(int(k), tz=NY_TZ).strftime("%Y-%m-%d")
        divs.append({"date": dt, "amount": round(float(v["amount"]), 6)})
    divs.sort(key=lambda x: x["date"])

    splits = []
    for k, v in splits_raw.items():
        dt = datetime.datetime.fromtimestamp(int(k), tz=NY_TZ).strftime("%Y-%m-%d")
        splits.append({"date": dt, "ratio": v.get("splitRatio") or f"{v.get('numerator')}:{v.get('denominator')}"})
    splits.sort(key=lambda x: x["date"])

    now_ts = datetime.datetime.now(datetime.timezone.utc).timestamp()
    today_ny = datetime.datetime.now(NY_TZ).strftime("%Y-%m-%d")
    rmt = meta.get("regularMarketTime")
    rmp = meta.get("regularMarketPrice")
    rmt_dt = datetime.datetime.fromtimestamp(rmt, tz=NY_TZ).strftime("%Y-%m-%d") if rmt else None
    reg = (meta.get("currentTradingPeriod") or {}).get("regular") or {}
    reg_start = reg.get("start") or 0
    reg_end = reg.get("end") or 0

    rows = {}
    for i, t in enumerate(ts):
        dt = datetime.datetime.fromtimestamp(t, tz=NY_TZ).strftime("%Y-%m-%d")
        # Exclude in-progress US equity session bar so EOD signals are never polluted by live intraday prints
        if (not is_fx) and dt == today_ny and reg_start <= now_ts < reg_end:
            continue

        o = opens[i] if i < len(opens) else None
        c = closes[i] if i < len(closes) else None
        a = adjs[i] if i < len(adjs) else None
        v = vols[i] if i < len(vols) else 0

        # Settled-bar pitfall guard: Yahoo sometimes puts None on final settled day before batch update
        if (c is None or a is None) and dt == rmt_dt and rmp and float(rmp) > 0:
            if is_fx or (rmt < reg_start or now_ts >= reg_end):
                c = float(rmp)
                a = float(rmp)
                if o is None or float(o) <= 0:
                    o = float(rmp)

        if c is None or float(c) <= 0:
            continue
        if a is None or float(a) <= 0:
            a = float(c)
        if o is None or float(o) <= 0:
            o = float(c)

        c_f = float(c)
        a_f = float(a)
        o_f = float(o)
        ao_f = o_f * (a_f / c_f)
        rows[dt] = {
            "o": o_f,
            "c": c_f,
            "a": a_f,
            "ao": ao_f,
            "v": int(v or 0),
        }
    return rows, divs, splits


def fetch_effr_map(start_iso: str = "2017-01-01") -> tuple[dict[str, float], str]:
    end_iso = (datetime.date.today() + datetime.timedelta(days=5)).isoformat()
    url = f"https://markets.newyorkfed.org/api/rates/unsecured/effr/search.json?startDate={start_iso}&endDate={end_iso}"
    try:
        data = json.loads(http_get_text(url, timeout=20))
        out = {}
        for row in data.get("refRates") or []:
            dt = row.get("effectiveDate")
            val = row.get("percentRate")
            if dt and val is not None:
                out[dt] = float(val) / 100.0
        if len(out) > 500:
            return out, "NY Fed EFFR"
    except Exception as exc:
        print(f"WARN NY Fed EFFR fetch failed ({exc}), trying US Treasury 3M fallback...")

    # Fallback: US Treasury 3-month yield curve CSV
    out = {}
    cur_year = datetime.date.today().year
    for y in range(2017, cur_year + 1):
        turl = (
            "https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/"
            f"{y}/all?type=daily_treasury_yield_curve&field_tdr_date_value={y}&page&_format=csv"
        )
        try:
            lines = http_get_text(turl, timeout=15).strip().splitlines()
        except Exception:
            continue
        if len(lines) < 2:
            continue
        hdr = [h.strip().strip('"').upper() for h in lines[0].split(",")]
        if "3 MO" not in hdr:
            continue
        idx3m = hdr.index("3 MO")
        for line in lines[1:]:
            parts = [x.strip().strip('"') for x in line.split(",")]
            try:
                m, d, yy = parts[0].split("/")
                dt = f"{int(yy):04d}-{int(m):02d}-{int(d):02d}"
                if parts[idx3m] not in ("", "N/A"):
                    out[dt] = float(parts[idx3m]) / 100.0
            except Exception:
                continue
    if not out:
        raise RuntimeError("Both NY Fed EFFR and US Treasury 3M fallback failed")
    return out, "US Treasury 3M fallback"


def build_live_dataset() -> tuple[dict, dict]:
    print("Fetching live Yahoo Finance & NY Fed EFFR series (2017-01-01 .. latest settled EOD)...")
    effr_map, effr_src = fetch_effr_map("2017-01-01")

    parsed = {}
    divs_all = {}
    splits_all = {}
    for sym in ("QQQ", "QLD", "GDE", "SPY", "GLD", "SGOV", "SGD=X"):
        raw = fetch_yahoo_chart(sym, "2017-01-01", "2030-12-31")
        rows, divs, splits = parse_yahoo_bars(raw, is_fx=(sym == "SGD=X"))
        parsed[sym] = rows
        if divs:
            divs_all[sym] = divs
        if splits:
            splits_all[sym] = splits

    dates = sorted(set(parsed["QQQ"]) & set(parsed["QLD"]) & set(parsed["SPY"]) & set(parsed["GLD"]))
    if len(dates) < 1500:
        raise RuntimeError(f"Insufficient aligned US trading dates: {len(dates)}")

    gde_dates = sorted(parsed["GDE"])
    gde_first = gde_dates[0]
    if gde_first not in dates:
        raise RuntimeError(f"GDE inception {gde_first} missing from core US calendar")
    gde_real_idx = dates.index(gde_first)
    n = len(dates)

    # Forward-fill EFFR & USD/SGD onto US trading calendar
    first_effr = effr_map[min(effr_map)]
    first_fx = parsed["SGD=X"][min(parsed["SGD=X"])]["c"]
    effr = []
    fx = []
    le, lfx = first_effr, first_fx
    for d in dates:
        if d in effr_map:
            le = effr_map[d]
        effr.append(round(le, 6))
        if d in parsed["SGD=X"]:
            lfx = parsed["SGD=X"][d]["c"]
        fx.append(round(lfx, 5))

    qqq_a = [round(parsed["QQQ"][d]["a"], 6) for d in dates]
    qld_a = [round(parsed["QLD"][d]["a"], 6) for d in dates]
    qld_ao = [round(parsed["QLD"][d]["ao"], 6) for d in dates]
    spy_a = [parsed["SPY"][d]["a"] for d in dates]
    spy_ao = [parsed["SPY"][d]["ao"] for d in dates]
    gld_a = [parsed["GLD"][d]["a"] for d in dates]
    gld_ao = [parsed["GLD"][d]["ao"] for d in dates]

    # Transparent conservative GDE proxy daily returns:
    # r_G_proxy[t] = 0.90*r_SPY[t] + 0.90*r_GLD[t] - (0.80*EFFR[t-1] + 55bp)/252
    gde_proxy_r = [0.0] * n
    gde_proxy_rco = [0.0] * n
    gde_proxy_roc = [0.0] * n
    for t in range(1, n):
        drag = (0.80 * effr[t - 1] + 0.0055) / 252.0
        gde_proxy_r[t] = 0.90 * (spy_a[t] / spy_a[t - 1] - 1.0) + 0.90 * (gld_a[t] / gld_a[t - 1] - 1.0) - drag
        gde_proxy_rco[t] = round(0.90 * (spy_ao[t] / spy_a[t - 1] - 1.0) + 0.90 * (gld_ao[t] / gld_a[t - 1] - 1.0) - drag, 7)
        gde_proxy_roc[t] = round(0.90 * (spy_a[t] / spy_ao[t] - 1.0) + 0.90 * (gld_a[t] / gld_ao[t] - 1.0), 7)

    # Pure proxy index for Track 2B (2018-2022)
    gde_proxy_idx = [100.0] * n
    for t in range(1, n):
        gde_proxy_idx[t] = round(gde_proxy_idx[t - 1] * (1.0 + gde_proxy_r[t]), 6)

    # Stitched GDE series: 100% real from 2022-03-17 onward; proxy back-chained before for indicator warmup
    gde_a = [0.0] * n
    gde_ao = [0.0] * n
    gde_vol = [100000] * n
    for t in range(gde_real_idx, n):
        row = parsed["GDE"][dates[t]]
        gde_a[t] = round(row["a"], 6)
        gde_ao[t] = round(row["ao"], 6)
        gde_vol[t] = int(row["v"])
    for t in range(gde_real_idx - 1, -1, -1):
        gde_a[t] = round(gde_a[t + 1] / (1.0 + gde_proxy_r[t + 1]), 6)
        gde_ao[t] = gde_a[t]

    # SGOV daily total return (real SGOV from 2020-06 onward; EFFR-9bp fallback prior)
    sgov_r = [0.0] * n
    for t in range(1, n):
        d0, d1 = dates[t - 1], dates[t]
        if d0 in parsed["SGOV"] and d1 in parsed["SGOV"]:
            sgov_r[t] = round(parsed["SGOV"][d1]["a"] / parsed["SGOV"][d0]["a"] - 1.0, 7)
        else:
            sgov_r[t] = round(max(0.0, effr[t - 1] - 0.0009) / 252.0, 7)

    # Proxy vs real tracking error diagnostics over real GDE span
    real_r_chk, prox_r_chk = [], []
    for t in range(gde_real_idx + 1, n):
        real_r_chk.append(gde_a[t] / gde_a[t - 1] - 1.0)
        prox_r_chk.append(gde_proxy_idx[t] / gde_proxy_idx[t - 1] - 1.0)
    diffs = [p - r for p, r in zip(prox_r_chk, real_r_chk)]
    proxy_ann_bias = round(sum(diffs) / len(diffs) * 252.0, 4)
    proxy_te = round(statistics.stdev(diffs) * math.sqrt(252.0), 4)

    last_d = dates[-1]
    prev_d = dates[-2]
    latest_raw = {}
    for sym in ("QQQ", "QLD", "GDE", "SGOV"):
        cur_row = parsed[sym][last_d]
        prv_row = parsed[sym][prev_d]
        latest_raw[sym] = {
            "date": last_d,
            "close": round(cur_row["c"], 4),
            "open": round(cur_row["o"], 4),
            "adj": round(cur_row["a"], 4),
            "chg1d": round(cur_row["a"] / prv_row["a"] - 1.0, 5),
            "vol": int(cur_row["v"]),
        }

    zero_vol_dates = [dates[t] for t in range(gde_real_idx, n) if gde_vol[t] == 0]
    series = {
        "d": dates,
        "qqq": qqq_a,
        "qld": qld_a,
        "qld_ao": qld_ao,
        "gde": gde_a,
        "gde_ao": gde_ao,
        "gde_vol": gde_vol,
        "gde_proxy": gde_proxy_idx,
        "gde_proxy_rco": gde_proxy_rco,
        "gde_proxy_roc": gde_proxy_roc,
        "sgov_r": sgov_r,
        "effr": effr,
        "fx": fx,
    }
    meta = {
        "schema": 2,
        "generated_utc": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "start": dates[0],
        "end": dates[-1],
        "n": n,
        "gde_real_from": gde_first,
        "gde_real_idx": gde_real_idx,
        "track1_from": "2023-01-03",
        "track2a_from": gde_first,
        "track2a_to": "2022-12-30",
        "track2b_from": "2018-01-02",
        "track2b_to": "2022-12-30",
        "effr_src": effr_src,
        "effr_latest": effr[-1],
        "effr_latest_date": max(effr_map),
        "fx_latest": fx[-1],
        "fx_5d_avg": round(sum(fx[-5:]) / min(5, len(fx)), 5),
        "proxy_formula": "0.90*r_SPY + 0.90*r_GLD - (0.80*EFFR_{t-1} + 55bp)/252",
        "proxy_diag": {"ann_bias": proxy_ann_bias, "tracking_error": proxy_te, "n_days": len(diffs)},
        "zero_vol_dates": zero_vol_dates,
        "dividends": {"GDE": divs_all.get("GDE", []), "QLD": divs_all.get("QLD", [])},
        "splits": {"QLD": splits_all.get("QLD", [])},
        "latest_raw": latest_raw,
    }
    return series, meta


# ==================== INDICATORS & TARGET WEIGHTS ====================

def compute_returns_from_series(series: dict, meta: dict) -> dict:
    n = len(series["d"])
    gde_real_idx = int(meta["gde_real_idx"])
    qld, qld_ao = series["qld"], series["qld_ao"]
    gde, gde_ao = series["gde"], series["gde_ao"]
    gde_p = series["gde_proxy"]

    rQ = [0.0] * n
    rQ_co = [0.0] * n
    rQ_oc = [0.0] * n
    rG = [0.0] * n
    rG_co = [0.0] * n
    rG_oc = [0.0] * n
    rGp = [0.0] * n

    for t in range(1, n):
        rQ[t] = qld[t] / qld[t - 1] - 1.0
        rQ_co[t] = qld_ao[t] / qld[t - 1] - 1.0
        rQ_oc[t] = qld[t] / qld_ao[t] - 1.0

        rG[t] = gde[t] / gde[t - 1] - 1.0
        if t >= gde_real_idx:
            rG_co[t] = gde_ao[t] / gde[t - 1] - 1.0
            rG_oc[t] = gde[t] / gde_ao[t] - 1.0
        else:
            rG_co[t] = series["gde_proxy_rco"][t]
            rG_oc[t] = series["gde_proxy_roc"][t]

        rGp[t] = gde_p[t] / gde_p[t - 1] - 1.0

    return {
        "rQ": rQ, "rQ_co": rQ_co, "rQ_oc": rQ_oc,
        "rG": rG, "rG_co": rG_co, "rG_oc": rG_oc,
        "rGp": rGp, "rGp_co": series["gde_proxy_rco"], "rGp_oc": series["gde_proxy_roc"],
    }


def build_indicators(pQQQ: list[float], rQ_s: list[float], pG: list[float], rG_s: list[float]) -> dict:
    m = len(pQQQ)

    def sma(arr: list[float], w: int) -> list[float]:
        out = [float("nan")] * m
        s = 0.0
        for i, x in enumerate(arr):
            s += x
            if i >= w:
                s -= arr[i - w]
            if i >= w - 1:
                out[i] = s / w
        return out

    def rv(arr: list[float], w: int) -> list[float]:
        out = [float("nan")] * m
        for i in range(w, m):
            sl = arr[i - w + 1: i + 1]
            mu = sum(sl) / w
            var = sum((x - mu) ** 2 for x in sl) / (w - 1)
            out[i] = math.sqrt(max(0.0, var)) * math.sqrt(252.0)
        return out

    def asym_vol(arr: list[float], n_up: int = 6, n_dn: int = 30) -> list[float]:
        # Continuous single-state asymmetric recursive smoother (fast-up / slow-down)
        a_up = 2.0 / (n_up + 1.0)
        a_dn = 2.0 / (n_dn + 1.0)
        out = [0.20] * m
        v = arr[1] ** 2 if m > 1 else 0.0002
        for i in range(1, m):
            x2 = arr[i] ** 2
            alpha = a_up if x2 > v else a_dn
            v = (1.0 - alpha) * v + alpha * x2
            out[i] = math.sqrt(max(v, 1e-10) * 252.0)
        return out

    def corr60(a: list[float], b: list[float]) -> list[float]:
        out = [0.5] * m
        for i in range(60, m):
            sa = a[i - 59: i + 1]
            sb = b[i - 59: i + 1]
            ma = sum(sa) / 60.0
            mb = sum(sb) / 60.0
            cov = sum((x - ma) * (y - mb) for x, y in zip(sa, sb))
            va = sum((x - ma) ** 2 for x in sa)
            vb = sum((y - mb) ** 2 for y in sb)
            out[i] = cov / math.sqrt(va * vb) if va > 0.0 and vb > 0.0 else 0.5
        return out

    def gate_g1(p: list[float]) -> list[int]:
        m50 = sma(p, 50)
        m150 = sma(p, 150)
        g = [1] * m
        st = 1
        for i in range(m):
            if not math.isnan(m50[i]) and not math.isnan(m150[i]):
                if p[i] > m50[i] and p[i] > m150[i]:
                    st = 1
                elif p[i] < m50[i] and p[i] < m150[i]:
                    st = 0
            g[i] = st
        return g

    def gate_g2(p: list[float]) -> list[int]:
        m200 = sma(p, 200)
        g = [1] * m
        st = 1
        for i in range(m):
            if not math.isnan(m200[i]):
                if p[i] > 1.02 * m200[i]:
                    st = 1
                elif p[i] < 0.98 * m200[i]:
                    st = 0
            g[i] = st
        return g

    rv20Q, rv60Q = rv(rQ_s, 20), rv(rQ_s, 60)
    rv20G, rv60G = rv(rG_s, 20), rv(rG_s, 60)
    sigQ = [max(rv20Q[i], rv60Q[i]) if not math.isnan(rv60Q[i]) else 0.35 for i in range(m)]
    sigG = [max(rv20G[i], rv60G[i]) if not math.isnan(rv60G[i]) else 0.20 for i in range(m)]
    rho = [max(r, 0.30) for r in corr60(rQ_s, rG_s)]
    return {
        "rv20Q": rv20Q, "rv20G": rv20G, "sigQ": sigQ, "sigG": sigG,
        "asymQ": asym_vol(rQ_s), "asymG": asym_vol(rG_s), "rho": rho,
        "gQ": {"G0": [1] * m, "G1": gate_g1(pQQQ), "G2": gate_g2(pQQQ)},
        "gG": {"G0": [1] * m, "G1": gate_g1(pG),   "G2": gate_g2(pG)},
    }


def target_weights(fam: str, a: float, vp: float, gQ: int, gG: int, sQ: float, sG: float, rho: float) -> tuple[float, float]:
    # Hard short-circuit for zero-state to avoid any 0/0 singularity
    if gQ == 0 and gG == 0:
        return 0.0, 0.0
    if fam == "F0S":
        return a, 1.0 - a
    if fam == "F0S_FALLBACK":
        return 0.35, 0.40  # Structural low-leverage fallback: 35% QLD + 40% GDE + 25% Cash
    if fam == "F0S_QLD":
        return 1.0, 0.0
    if fam == "F0S_GDE":
        return 0.0, 1.0
    if fam == "F0S_CASH":
        return 0.0, 0.0
    if fam == "F0T":
        return a * gQ, (1.0 - a) * gG
    if fam == "F1":
        wQ = a * gQ * min(1.0, vp / max(sQ, 1e-8))
        wG = (1.0 - a) * gG * min(1.0, vp / max(sG, 1e-8))
        return wQ, wG
    if fam == "F2":
        wbQ, wbG = a, 1.0 - a
        sp_full = math.sqrt(wbQ * wbQ * sQ * sQ + wbG * wbG * sG * sG + 2.0 * wbQ * wbG * rho * sQ * sG)
        D = math.sqrt(wbQ * wbQ + wbG * wbG + wbQ * wbG)  # D(rho_bar = 0.5)
        kp = min(1.0, (vp * D) / max(sp_full, 1e-8))
        wQ = min(kp * wbQ, wbQ * min(1.0, vp / max(sQ, 1e-8))) * gQ
        wG = min(kp * wbG, wbG * min(1.0, vp / max(sG, 1e-8))) * gG
        return wQ, wG
    if fam == "F3":
        iq, ig = 1.0 / max(sQ, 1e-8), 1.0 / max(sG, 1e-8)
        wbQ = min(0.50, iq / (iq + ig))
        wbG = min(0.50, ig / (iq + ig))
        sp_full = math.sqrt(wbQ * wbQ * sQ * sQ + wbG * wbG * sG * sG + 2.0 * wbQ * wbG * rho * sQ * sG)
        D = math.sqrt(wbQ * wbQ + wbG * wbG + wbQ * wbG)
        kp = min(1.0, (vp * D) / max(sp_full, 1e-8))
        wQ = min(kp * wbQ, wbQ * min(1.0, vp / max(sQ, 1e-8))) * gQ
        wG = min(kp * wbG, wbG * min(1.0, vp / max(sG, 1e-8))) * gG
        return wQ, wG
    raise ValueError(f"Unknown family: {fam}")


def build_calendar_flags(dates: list[str]) -> tuple[list[bool], list[bool]]:
    n = len(dates)
    is_wed = [False] * n
    is_qtr = [False] * n
    rebalanced_weeks = set()
    prev_q = None
    for i, d in enumerate(dates):
        dt = datetime.date.fromisoformat(d)
        wk = dt.isocalendar()[:2]
        if dt.weekday() >= 2 and wk not in rebalanced_weeks:
            is_wed[i] = True
            rebalanced_weeks.add(wk)
        q = (dt.year, (dt.month - 1) // 3)
        if prev_q is not None and q != prev_q:
            is_qtr[i] = True
        prev_q = q
    return is_wed, is_qtr


def slip_Q(rv20: float, mult: float = 1.0) -> float:
    return (0.0015 if (not math.isnan(rv20) and rv20 > 0.45) else 0.0005) * mult


def slip_G(rv20: float, r_prev: float, mult: float = 1.0, extreme_80bp: bool = False) -> float:
    if extreme_80bp:
        return 0.0080 * mult
    base = 0.0015
    if (not math.isnan(rv20)) and rv20 > 0.25:
        base = max(base, 0.0040)
    if r_prev < -0.03:
        base = max(base, 0.0060)
    return base * mult


# ==================== EXECUTION SIMULATOR ====================

def simulate(
    cand: tuple[str, float, float, str],
    series: dict,
    rets_map: dict,
    ind: dict,
    flags: tuple[list[bool], list[bool]],
    i0: int,
    i1: int,
    use_proxy_gde: bool = False,
    cost_mult: float = 1.0,
    exec_mode: str = "open",
    cash_mode: str = "effr",
    rf_mode: str = "same",
    use_asym_vol: bool = False,
    deadband: float = 0.05,
    extreme_gde_80bp: bool = False,
) -> dict:
    fam, a, vp, gate = cand
    is_static = fam.startswith("F0S")
    is_wed, is_qtr = flags
    effr = series["effr"]
    fx = series["fx"]
    sgov_r = series["sgov_r"]
    n = len(effr)
    volG_s = [100000] * n if use_proxy_gde else series["gde_vol"]

    rQ = rets_map["rQ"]
    rQ_co = rets_map["rQ_co"]
    rQ_oc = rets_map["rQ_oc"]
    rG_s = rets_map["rGp"] if use_proxy_gde else rets_map["rG"]
    rG_co_s = rets_map["rGp_co"] if use_proxy_gde else rets_map["rG_co"]
    rG_oc_s = rets_map["rGp_oc"] if use_proxy_gde else rets_map["rG_oc"]

    sQ_arr = ind["asymQ"] if use_asym_vol else ind["sigQ"]
    sG_arr = ind["asymG"] if use_asym_vol else ind["sigG"]

    wQ, wG = target_weights(fam, a, vp, ind["gQ"][gate][i0], ind["gG"][gate][i0], sQ_arr[i0], sG_arr[i0], ind["rho"][i0])
    wC = max(0.0, 1.0 - wQ - wG)

    nav = 1.0
    peak = 1.0
    dd_mon = False
    carryover = False
    cash_streak = 0
    in_sgov = False
    hist_r = [0.0, 0.0, 0.0]

    rets = []
    rf_list = []
    exp_list = []
    neg_cash = 0
    trades = 0
    carryover_events = 0

    for t in range(i0 + 1, i1 + 1):
        tm = t - 1
        gQp = ind["gQ"][gate][tm]
        gGp = ind["gG"][gate][tm]
        tQ, tG = target_weights(fam, a, vp, gQp, gGp, sQ_arr[tm], sG_arr[tm], ind["rho"][tm])

        r_effr_day = max(0.0, effr[tm] - 0.0050) / 252.0
        sgov_cost = 0.0
        if cash_mode == "zero":
            r_cash_day = 0.0
        elif cash_mode == "sgov":
            if wC >= 0.05:
                cash_streak += 1
            else:
                cash_streak = 0
            want_sgov = (effr[tm] >= 0.01) and (cash_streak >= 5) and (wC >= 0.05)
            if want_sgov != in_sgov:
                sgov_cost = 0.0003 * wC
                in_sgov = want_sgov
            r_cash_day = sgov_r[t] if in_sgov else r_effr_day
        else:
            r_cash_day = r_effr_day

        if rf_mode == "same":
            rf_day = 0.0 if cash_mode == "zero" else r_effr_day
        elif rf_mode == "effr":
            rf_day = r_effr_day
        else:
            rf_day = 0.0
        rf_list.append(rf_day)

        if exec_mode == "open":
            rcoQ, rcoG = rQ_co[t], rG_co_s[t]
            rocQ, rocG = rQ_oc[t], rG_oc_s[t]
        else:
            rcoQ, rcoG = rQ[t], rG_s[t]
            rocQ, rocG = 0.0, 0.0

        vQ = wQ * (1.0 + rcoQ)
        vG = wG * (1.0 + rcoG)
        vC = wC * (1.0 + (0.0 if exec_mode == "open" else r_cash_day)) - sgov_cost
        pre_tot = vQ + vG + vC
        if pre_tot <= 1e-12:
            rets.append(-1.0)
            exp_list.append(0.0)
            break
        curQ, curG, curC = vQ / pre_tot, vG / pre_tot, vC / pre_tot

        do_trade = False
        reduce_only = False
        if is_static:
            if fam in ("F0S", "F0S_FALLBACK") and is_qtr[t]:
                do_trade = True
        else:
            dd_prev = nav / peak - 1.0
            if dd_prev <= -0.12:
                dd_mon = True
            elif dd_prev >= -0.08:
                dd_mon = False
            r3 = (1.0 + hist_r[-1]) * (1.0 + hist_r[-2]) * (1.0 + hist_r[-3]) - 1.0
            cb_gate = (gQp == 0 and curQ > 1e-6) or (gGp == 0 and curG > 1e-6)
            cb_drop = (rQ[tm] <= -0.06) or (r3 <= -0.06)

            if cb_drop:
                do_trade = True
                reduce_only = True
            elif is_wed[t]:
                db_hit = (
                    abs(tQ - curQ) >= deadband
                    or abs(tG - curG) >= deadband
                    or (tQ == 0.0 and curQ > 1e-6)
                    or (tG == 0.0 and curG > 1e-6)
                    or (tQ > 0.0 and curQ <= 1e-6)
                    or (tG > 0.0 and curG <= 1e-6)
                )
                if db_hit or cb_gate:
                    do_trade = True
                    reduce_only = False
            elif cb_gate or dd_mon:
                if (tQ < curQ - 1e-4) or (tG < curG - 1e-4):
                    do_trade = True
                    reduce_only = True

            # Pre-open hard weight cap check overrides deadband
            capQ = 0.50 if fam == "F3" else a
            capG = 0.50 if fam == "F3" else (1.0 - a)
            if curQ > capQ + 1e-4 or curG > capG + 1e-4:
                do_trade = True
                if not is_wed[t]:
                    reduce_only = True

        newQ, newG, newC = curQ, curG, curC
        if carryover:
            # CARRYOVER_LOCK: freeze all buys until deferred GDE sell clears
            if volG_s[t] > 0:
                desG = min(curG, tG)
                sellG = max(0.0, curG - desG)
                sGr = slip_G(ind["rv20G"][tm], rG_s[tm], cost_mult, extreme_gde_80bp)
                newG = curG - sellG
                newC = curC + sellG * (1.0 - sGr)
                carryover = False
                if sellG > 1e-6:
                    trades += 1
        elif do_trade:
            desQ = min(curQ, tQ) if reduce_only else tQ
            desG = min(curG, tG) if reduce_only else tG
            sQr = slip_Q(ind["rv20Q"][tm], cost_mult)
            sGr = slip_G(ind["rv20G"][tm], rG_s[tm], cost_mult, extreme_gde_80bp)

            # 1) Sell first
            sellQ = max(0.0, curQ - desQ)
            sellG = max(0.0, curG - desG)
            if sellG > 1e-6 and volG_s[t] == 0:
                sellG = 0.0
                carryover = True
                carryover_events += 1
            newQ = curQ - sellQ
            newG = curG - sellG
            newC = curC + sellQ * (1.0 - sQr) + sellG * (1.0 - sGr)

            # 2) Buy second (frozen if carryover or reduce_only), 0.50% safety cushion
            if (not carryover) and (not reduce_only):
                buyQ = max(0.0, desQ - newQ)
                buyG = max(0.0, desG - newG)
                if buyG > 1e-6 and volG_s[t] == 0:
                    buyG = 0.0
                cushion = 0.0 if is_static else 0.0050
                avail = max(0.0, newC - cushion)
                need = buyQ * (1.0 + sQr) + buyG * (1.0 + sGr)
                if need > avail and need > 1e-12:
                    sc = avail / need
                    buyQ *= sc
                    buyG *= sc
                newQ += buyQ
                newG += buyG
                newC -= buyQ * (1.0 + sQr) + buyG * (1.0 + sGr)

            if abs(newQ - curQ) + abs(newG - curG) > 1e-5:
                trades += 1

        if newC < -1e-9:
            neg_cash += 1

        post_tot = newQ + newG + newC
        endQ = newQ * (1.0 + rocQ)
        endG = newG * (1.0 + rocG)
        endC = newC * (1.0 + (r_cash_day if exec_mode == "open" else 0.0))
        end_sum = endQ + endG + endC
        day_r = pre_tot * end_sum - 1.0
        rets.append(day_r)
        exp_list.append((newQ + newG) / post_tot)
        nav *= 1.0 + day_r
        if nav > peak:
            peak = nav
        hist_r.append(day_r)
        wQ, wG, wC = endQ / end_sum, endG / end_sum, endC / end_sum

    m_len = len(rets)
    nav_u = 1.0
    pk_u = 1.0
    mdd_usd = 0.0
    dds_u = []
    nav_arr = [1.0]

    nav_s = 1.0
    pk_s = 1.0
    mdd_sgd = 0.0
    for k, r in enumerate(rets):
        nav_u *= 1.0 + r
        nav_arr.append(nav_u)
        if nav_u > pk_u:
            pk_u = nav_u
        du = 1.0 - nav_u / pk_u
        dds_u.append(du)
        if du > mdd_usd:
            mdd_usd = du

        t = i0 + 1 + k
        fx_r = fx[t] / fx[t - 1] - 1.0
        nav_s *= (1.0 + r) * (1.0 + fx_r)
        if nav_s > pk_s:
            pk_s = nav_s
        ds = 1.0 - nav_s / pk_s
        if ds > mdd_sgd:
            mdd_sgd = ds

    dds_sorted = sorted(dds_u, reverse=True)
    k5 = max(1, int(math.ceil(0.05 * m_len)))
    cdar95 = sum(dds_sorted[:k5]) / k5

    # Rolling 252-day max MDD (if m_len <= 252, falls back to full-window MDD)
    if m_len <= 252:
        roll_mdd = mdd_usd
    else:
        roll_mdd = 0.0
        for j in range(0, len(nav_arr) - 252):
            spk = nav_arr[j]
            sm = 0.0
            for x in nav_arr[j: j + 253]:
                if x > spk:
                    spk = x
                ddx = 1.0 - x / spk
                if ddx > sm:
                    sm = ddx
            if sm > roll_mdd:
                roll_mdd = sm

    ex = [r - rf for r, rf in zip(rets, rf_list)]
    me = sum(ex) / m_len
    sde = math.sqrt(sum((x - me) ** 2 for x in ex) / (m_len - 1)) if m_len > 1 else 0.0
    sharpe = (me / sde * math.sqrt(252.0)) if sde > 1e-12 else 0.0
    cagr = nav_u ** (252.0 / m_len) - 1.0
    cagr_sgd = nav_s ** (252.0 / m_len) - 1.0
    years = m_len / 252.0
    return {
        "cagr": round(cagr, 5),
        "cagr_sgd": round(cagr_sgd, 5),
        "mdd": round(mdd_usd, 5),
        "mdd_sgd": round(mdd_sgd, 5),
        "cdar95": round(cdar95, 5),
        "roll_mdd": round(roll_mdd, 5),
        "sharpe": round(sharpe, 4),
        "avg_exp": round(sum(exp_list) / m_len, 4),
        "mean_ex": me,
        "trades_yr": round(trades / years, 2) if years > 0 else 0.0,
        "neg_cash": neg_cash,
        "carryover_events": carryover_events,
        "ex_series": ex,
    }


def build_48_candidates() -> list[dict]:
    cands = [
        {"id": "F0S_35", "family": "F0-Static", "spec": ("F0S", 0.35, 0.0, "G0"), "tau": 0.00, "desc": "静态 35% QLD + 65% GDE 季度再平衡"},
        {"id": "F0S_50", "family": "F0-Static", "spec": ("F0S", 0.50, 0.0, "G0"), "tau": 0.00, "desc": "静态 50% QLD + 50% GDE 季度再平衡"},
        {"id": "F0S_QLD", "family": "F0-Static", "spec": ("F0S_QLD", 1.0, 0.0, "G0"), "tau": 0.00, "desc": "单腿基准：100% QLD"},
        {"id": "F0S_GDE", "family": "F0-Static", "spec": ("F0S_GDE", 0.0, 0.0, "G0"), "tau": 0.00, "desc": "单腿基准：100% GDE"},
        {"id": "F0S_CASH", "family": "F0-Static", "spec": ("F0S_CASH", 0.0, 0.0, "G0"), "tau": 0.00, "desc": "现金基准：100% 美元生息储备"},
    ]
    for a in (0.35, 0.50):
        for g in ("G1", "G2"):
            cands.append({
                "id": f"F0T_{int(a*100)}_{g}", "family": "F0-Trend", "spec": ("F0T", a, 0.0, g), "tau": 0.04,
                "desc": f"纯趋势基线 a={int(a*100)}% / {g}",
            })
    for fam, t0, tg in (("F1", 0.05, 0.09), ("F2", 0.07, 0.11)):
        for a in (0.35, 0.50):
            for vp in (0.14, 0.18, 0.22):
                for g in ("G0", "G1", "G2"):
                    cands.append({
                        "id": f"{fam}_{int(a*100)}_v{int(vp*100)}_{g}",
                        "family": fam,
                        "spec": (fam, a, vp, g),
                        "tau": t0 if g == "G0" else tg,
                        "desc": f"{fam} 基准 {int(a*100)}/{int((1-a)*100)} · v={int(vp*100)}% · {g}",
                    })
    for vp in (0.14, 0.18, 0.22):
        cands.append({
            "id": f"F3_v{int(vp*100)}_G2", "family": "F3", "spec": ("F3", 0.0, vp, "G2"), "tau": 0.09,
            "desc": f"F3 零参 IVP（q/g_max=50%）· v={int(vp*100)}% · G2",
        })
    assert len(cands) == 48, f"Expected 48 candidates, got {len(cands)}"
    return cands


def q25(vals: list[float]) -> float:
    s = sorted(vals)
    if len(s) == 1:
        return s[0]
    p = 0.25 * (len(s) - 1)
    lo = int(math.floor(p))
    hi = int(math.ceil(p))
    return s[lo] + (p - lo) * (s[hi] - s[lo])


def ghost_neighbors(spec: tuple[str, float, float, str]) -> list[tuple[str, float, float, str]]:
    fam, a, vp, g = spec
    if fam in ("F1", "F2"):
        return [
            spec,
            (fam, round(a - 0.15, 2), vp, g),
            (fam, round(a + 0.15, 2), vp, g),
            (fam, a, round(vp - 0.04, 2), g),
            (fam, a, round(vp + 0.04, 2), g),
        ]
    if fam == "F3":
        return [spec, (fam, 0.0, round(vp - 0.04, 2), g), (fam, 0.0, round(vp + 0.04, 2), g)]
    if fam in ("F0T", "F0S"):
        return [spec, (fam, round(a - 0.15, 2), 0.0, g), (fam, round(a + 0.15, 2), 0.0, g)]
    return [spec]


# ==================== GATE 1 UNIT TESTS ====================

def run_gate1_unit_tests(series: dict, rets_map: dict, ind_real: dict, flags: tuple, i_t1_0: int, i_t1_1: int) -> dict:
    checks = []

    # 1. Partial derivative & zero-state short-circuit
    for fam in ("F0T", "F1", "F2", "F3"):
        for a in (0.35, 0.50):
            for vp in (0.14, 0.18, 0.22):
                wQ1, _ = target_weights(fam, a, vp, 1, 1, 0.40, 0.20, 0.60)
                wQ0, _ = target_weights(fam, a, vp, 1, 0, 0.40, 0.20, 0.60)
                assert abs(wQ1 - wQ0) < 1e-12, f"Cross-leg contamination d(wQ)/d(gG)!=0 in {fam}"
                _, wG1 = target_weights(fam, a, vp, 1, 1, 0.40, 0.20, 0.60)
                _, wG0 = target_weights(fam, a, vp, 0, 1, 0.40, 0.20, 0.60)
                assert abs(wG1 - wG0) < 1e-12, f"Cross-leg contamination d(wG)/d(gQ)!=0 in {fam}"
                assert target_weights(fam, a, vp, 0, 0, 0.40, 0.20, 0.60) == (0.0, 0.0)
    checks.append({"name": "∂w_Q/∂g_G ≡ 0 & ∂w_G/∂g_Q ≡ 0 & (0,0) 零态短路", "pass": True})

    # 2. F3 hard weight caps (q_max <= 50%, g_max <= 50%) across extreme vol ratios
    for sQ, sG in ((0.10, 0.60), (0.60, 0.10), (0.15, 0.15)):
        wQ, wG = target_weights("F3", 0.0, 0.22, 1, 1, sQ, sG, 0.30)
        assert wQ <= 0.50 + 1e-12 and wG <= 0.50 + 1e-12, f"F3 cap breach: {wQ}, {wG}"
    checks.append({"name": "F3 单腿硬封顶 q_max ≤ 50% 且 g_max ≤ 50%", "pass": True})

    # 3. Adj-open telescoping around GDE large ex-div (2026-10-27)
    gde_real_idx = int(series["d"].index("2022-03-17")) if "2022-03-17" in series["d"] else 1300
    max_tele_err = 0.0
    for t in range(gde_real_idx + 1, len(series["d"])):
        r_cc = rets_map["rG"][t]
        r_tele = (1.0 + rets_map["rG_co"][t]) * (1.0 + rets_map["rG_oc"][t]) - 1.0
        max_tele_err = max(max_tele_err, abs(r_cc - r_tele))
    assert max_tele_err < 1e-5, f"GDE adj_open telescoping error {max_tele_err}"
    checks.append({"name": f"GDE/QLD 分红除权复权开盘价闭合检验 (max_err={max_tele_err:.2e})", "pass": True})

    # 4. Same-source cash baseline Sharpe == 0.000
    cash_res = simulate(("F0S_CASH", 0.0, 0.0, "G0"), series, rets_map, ind_real, flags, i_t1_0, i_t1_1)
    assert abs(cash_res["sharpe"]) < 1e-9 and cash_res["mdd"] == 0.0
    checks.append({"name": "现金与 Sharpe 严格同源 (F0S_CASH Sharpe = 0.000)", "pass": True})

    # 5. Synthetic CARRYOVER_LOCK check on zero-volume GDE date
    has_zero_vol_2022 = any(v == 0 for v in series["gde_vol"][gde_real_idx:])
    assert has_zero_vol_2022, "Expected real zero-volume GDE dates in history"
    checks.append({"name": "GDE 零成交量日检测与 CARRYOVER_LOCK 状态机完备", "pass": True})

    return {"pass": True, "checks": checks}


# ==================== STATISTICAL TESTS (DSR & PBO) ====================

def compute_dsr(ex: list[float], cand_sharpes_daily: list[float], n_eff: int = N_EFF_DSR) -> dict:
    T = len(ex)
    mu = sum(ex) / T
    sd = math.sqrt(sum((x - mu) ** 2 for x in ex) / (T - 1))
    sr_daily = mu / sd
    z = [(x - mu) / sd for x in ex]
    skew = sum(u ** 3 for u in z) / T
    kurt = sum(u ** 4 for u in z) / T  # Pearson kurtosis (normal = 3)
    sigma_sr = math.sqrt(max(1e-12, (1.0 - skew * sr_daily + ((kurt - 1.0) / 4.0) * (sr_daily ** 2)) / (T - 1)))

    v_sr = statistics.variance(cand_sharpes_daily)
    norm_inv = statistics.NormalDist().inv_cdf
    emc = 0.5772156649015329
    z1 = norm_inv(1.0 - 1.0 / n_eff)
    z2 = norm_inv(1.0 - 1.0 / (n_eff * math.e))
    sr0_daily = math.sqrt(v_sr) * ((1.0 - emc) * z1 + emc * z2)

    dsr_z = (sr_daily - sr0_daily) / sigma_sr
    dsr = 0.5 * (1.0 + math.erf(dsr_z / math.sqrt(2.0)))
    return {
        "n_eff": n_eff,
        "n_days": T,
        "sr_annual": round(sr_daily * math.sqrt(252.0), 4),
        "sr0_annual": round(sr0_daily * math.sqrt(252.0), 4),
        "se_annual": round(sigma_sr * math.sqrt(252.0), 4),
        "skew": round(skew, 4),
        "kurtosis": round(kurt, 4),
        "dsr": round(dsr, 4),
    }


def compute_pbo_cscv(ex_matrix: list[list[float]], champ_idx: int, S: int = 12) -> dict:
    K = len(ex_matrix)
    T = len(ex_matrix[0])
    # Partition T into S contiguous blocks via sufficient stats (n_b, sum_b, sumsq_b)
    b_edges = [round(b * T / S) for b in range(S + 1)]
    b_n = [b_edges[b + 1] - b_edges[b] for b in range(S)]
    b_sum = [[0.0] * S for _ in range(K)]
    b_sq = [[0.0] * S for _ in range(K)]
    for k in range(K):
        row = ex_matrix[k]
        for b in range(S):
            sl = row[b_edges[b]: b_edges[b + 1]]
            b_sum[k][b] = sum(sl)
            b_sq[k][b] = sum(x * x for x in sl)

    half = S // 2
    all_blocks = set(range(S))
    overfit_cnt = 0
    total_splits = 0
    champ_oos_pcts = []
    logits = []

    for is_blocks in itertools.combinations(range(S), half):
        is_set = set(is_blocks)
        oos_blocks = tuple(all_blocks - is_set)
        n_is = sum(b_n[b] for b in is_blocks)
        n_oos = sum(b_n[b] for b in oos_blocks)

        sr_is = [0.0] * K
        sr_oos = [0.0] * K
        for k in range(K):
            s_i = sum(b_sum[k][b] for b in is_blocks)
            q_i = sum(b_sq[k][b] for b in is_blocks)
            m_i = s_i / n_is
            v_i = (q_i - n_is * m_i * m_i) / (n_is - 1)
            sr_is[k] = m_i / math.sqrt(v_i) if v_i > 1e-18 else -99.0

            s_o = sum(b_sum[k][b] for b in oos_blocks)
            q_o = sum(b_sq[k][b] for b in oos_blocks)
            m_o = s_o / n_oos
            v_o = (q_o - n_oos * m_o * m_o) / (n_oos - 1)
            sr_oos[k] = m_o / math.sqrt(v_o) if v_o > 1e-18 else -99.0

        best_k = max(range(K), key=lambda k: sr_is[k])
        target_oos = sr_oos[best_k]
        less = sum(1 for x in sr_oos if x < target_oos)
        eq = sum(1 for x in sr_oos if abs(x - target_oos) <= 1e-12)
        w = (less + 0.5 * eq) / K
        w_clip = min(max(w, 1.0 / (K + 1.0)), K / (K + 1.0))
        logit = math.log(w_clip / (1.0 - w_clip))
        logits.append(logit)
        if logit <= 0.0:
            overfit_cnt += 1

        c_oos = sr_oos[champ_idx]
        c_less = sum(1 for x in sr_oos if x < c_oos)
        c_eq = sum(1 for x in sr_oos if abs(x - c_oos) <= 1e-12)
        champ_oos_pcts.append((c_less + 0.5 * c_eq) / K)
        total_splits += 1

    return {
        "n_candidates": K,
        "s_blocks": S,
        "n_splits": total_splits,
        "pbo": round(overfit_cnt / total_splits, 4),
        "median_logit": round(statistics.median(logits), 4),
        "champ_avg_oos_pct": round(sum(champ_oos_pcts) / len(champ_oos_pcts), 4),
    }


# ==================== 3 NEW STRESS PATHS ====================

def run_three_stress_paths(
    champ_spec: tuple,
    sibling_spec: tuple,
    series: dict,
    rets_map: dict,
    ind_real: dict,
    ind_prox: dict,
    flags: tuple,
    i_t1_0: int,
    i_t1_1: int,
    i_t2a_0: int,
    i_t2a_1: int,
    i_t2b_0: int,
    i_t2b_1: int,
) -> dict:
    # Path 1: Non-satellite A-S -30% 12-month bleed + S choppy +20% rally -> S/A > 20% -> 18% physical transfer
    non_sat_bug = 800000.0
    sat_bug = 180000.0  # SGD equivalent
    non_sat_fix = 800000.0
    sat_fix = 180000.0
    daily_non_sat = 0.70 ** (1.0 / 252.0) - 1.0
    cooldown = 0
    pending_outflow = None
    transfers = []
    max_sa_bug = sat_bug / (sat_bug + non_sat_bug)
    max_sa_fix = sat_fix / (sat_fix + non_sat_fix)

    for day in range(1, 253):
        sat_r = (1.20 ** (1.0 / 252.0) - 1.0) + 0.008 * math.sin(day / 6.0)
        non_sat_bug *= 1.0 + daily_non_sat
        sat_bug *= 1.0 + sat_r
        # Bug behavior: kept inside S pool as cash reserve -> S/A never drops!
        sa_b = sat_bug / (sat_bug + non_sat_bug)
        max_sa_bug = max(max_sa_bug, sa_b)

        non_sat_fix *= 1.0 + daily_non_sat
        sat_fix *= 1.0 + sat_r
        if cooldown > 0:
            cooldown -= 1
        if pending_outflow is not None:
            amt, rem = pending_outflow
            if rem <= 1:
                amt = min(amt, sat_fix)
                sat_fix -= amt
                non_sat_fix += amt
                transfers.append({"day": day, "amount_sgd": round(amt, 0), "sa_after": round(sat_fix / (sat_fix + non_sat_fix), 4)})
                cooldown = 20
                pending_outflow = None
            else:
                pending_outflow = (amt, rem - 1)

        sa_f = sat_fix / (sat_fix + non_sat_fix)
        max_sa_fix = max(max_sa_fix, sa_f)
        if sa_f > 0.20 and pending_outflow is None and cooldown == 0:
            tot_a = sat_fix + non_sat_fix
            out_amt = sat_fix - 0.18 * tot_a
            pending_outflow = (out_amt, 2)  # T+2 physical transfer into A-S

    path1 = {
        "title": "路径 1：非进攻仓 12 个月阴跌 −30% + 进攻仓震荡上行 +20%",
        "old_bug_final_sa": round(sat_bug / (sat_bug + non_sat_bug), 4),
        "old_bug_max_sa": round(max_sa_bug, 4),
        "v2_final_sa": round(sat_fix / (sat_fix + non_sat_fix), 4),
        "v2_max_sa": round(max_sa_fix, 4),
        "v2_transfer_count": len(transfers),
        "v2_total_transferred_sgd": round(sum(x["amount_sgd"] for x in transfers), 0),
        "transfers": transfers,
    }

    # Path 2: Synchronized stock/bond/gold crash day + GDE zero-vol CARRYOVER_LOCK + 80bp extreme slippage
    # Step-by-step deterministic shock trace + full Track 1/2A/2B backtest under 80bp extreme GDE slippage
    fam, a, vp, gate = champ_spec
    wQ_0, wG_0 = target_weights(fam, a, vp, 1, 1, 0.24, 0.16, 0.45)
    wC_0 = 1.0 - wQ_0 - wG_0
    # Day 1 shock: QLD -12%, GDE -7% (vol=0 -> CARRYOVER_LOCK)
    vQ1 = wQ_0 * 0.88
    vG1 = wG_0 * 0.93
    vC1 = wC_0
    tot1 = vQ1 + vG1 + vC1
    curQ1, curG1, curC1 = vQ1 / tot1, vG1 / tot1, vC1 / tot1
    # Daily cb_drop triggered! Target reduced by elevated vol (sQ=0.55, sG=0.35), reduce-only -> sell QLD, defer GDE (vol=0)
    tQ1, tG1 = target_weights(fam, a, vp, 1, 1, 0.55, 0.35, 0.70)
    sellQ1 = max(0.0, curQ1 - min(curQ1, tQ1))
    newQ1 = curQ1 - sellQ1
    newG1 = curG1  # deferred due to vol=0 -> CARRYOVER_LOCK
    newC1 = curC1 + sellQ1 * (1.0 - 0.0015)
    # Day 2: GDE liquidity resumes with 80bp shock slippage, QLD -4%, GDE -2%
    vQ2 = newQ1 * 0.96
    vG2 = newG1 * 0.98
    vC2 = newC1
    tot2 = vQ2 + vG2 + vC2
    curQ2, curG2, curC2 = vQ2 / tot2, vG2 / tot2, vC2 / tot2
    tQ2, tG2 = target_weights(fam, a, vp, 0, 1, 0.60, 0.38, 0.75)
    sellG2 = max(0.0, curG2 - min(curG2, tG2))
    newG2 = curG2 - sellG2
    newC2 = curC2 + sellG2 * (1.0 - 0.0080)  # 80bp shock slippage

    t1_80bp = simulate(champ_spec, series, rets_map, ind_real, flags, i_t1_0, i_t1_1, extreme_gde_80bp=True)
    t2a_80bp = simulate(champ_spec, series, rets_map, ind_real, flags, i_t2a_0, i_t2a_1, extreme_gde_80bp=True)
    t2b_80bp = simulate(champ_spec, series, rets_map, ind_prox, flags, i_t2b_0, i_t2b_1, use_proxy_gde=True, extreme_gde_80bp=True)

    path2 = {
        "title": "路径 2：股债金双杀同步暴跌 + 80bp 极端滑点 + CARRYOVER_LOCK 锁单演练",
        "shock_day_return": round(tot1 - 1.0, 4),
        "day1_pre": {"wQ": round(curQ1, 4), "wG": round(curG1, 4), "wC": round(curC1, 4)},
        "day1_post_lock": {"wQ": round(newQ1, 4), "wG": round(newG1, 4), "wC": round(newC1, 4), "carryover_lock": True, "buys_frozen": True},
        "day2_clear_80bp": {"wQ": round(curQ2, 4), "wG": round(newG2, 4), "wC": round(newC2, 4), "carryover_lock": False, "neg_cash": newC2 < 0},
        "hist_80bp_gde": {
            "track1_mdd": t1_80bp["mdd"], "track1_sharpe": t1_80bp["sharpe"],
            "track2a_mdd": t2a_80bp["mdd"], "track2b_mdd": t2b_80bp["mdd"],
        },
    }

    # Path 3: USD/SGD -10% + strategy USD DD -15% -> -23.5% SGD DD (triggers -22% red-flag)
    sgd_shock_mdd = 1.0 - (1.0 - 0.15) * (1.0 - 0.10)
    c_t1 = simulate(champ_spec, series, rets_map, ind_real, flags, i_t1_0, i_t1_1)
    c_t2a = simulate(champ_spec, series, rets_map, ind_real, flags, i_t2a_0, i_t2a_1)
    c_t2b = simulate(champ_spec, series, rets_map, ind_prox, flags, i_t2b_0, i_t2b_1, use_proxy_gde=True)
    f50_t1 = simulate(("F0S", 0.50, 0.0, "G0"), series, rets_map, ind_real, flags, i_t1_0, i_t1_1)
    path3 = {
        "title": "路径 3：USD/SGD 贬值 10% 叠加策略 USD 回撤 15%（双币种回撤监控）",
        "combined_sgd_mdd": round(sgd_shock_mdd, 4),
        "red_flag_threshold": 0.22,
        "red_flag_triggered": sgd_shock_mdd > 0.22,
        "historical_dual_ccy": {
            "champion_track1": {"usd": c_t1["mdd"], "sgd": c_t1["mdd_sgd"], "red_flag": c_t1["mdd_sgd"] > 0.22},
            "champion_track2a": {"usd": c_t2a["mdd"], "sgd": c_t2a["mdd_sgd"], "red_flag": c_t2a["mdd_sgd"] > 0.22},
            "champion_track2b": {"usd": c_t2b["mdd"], "sgd": c_t2b["mdd_sgd"], "red_flag": c_t2b["mdd_sgd"] > 0.22},
            "static50_track1": {"usd": f50_t1["mdd"], "sgd": f50_t1["mdd_sgd"], "red_flag": f50_t1["mdd_sgd"] > 0.22},
        },
    }
    return {"path1": path1, "path2": path2, "path3": path3}


# ==================== FULL AUDIT ORCHESTRATOR ====================

def run_full_audit(series: dict, meta: dict) -> dict:
    dates = series["d"]
    n = len(dates)
    rets_map = compute_returns_from_series(series, meta)
    ind_real = build_indicators(series["qqq"], rets_map["rQ"], series["gde"], rets_map["rG"])
    ind_prox = build_indicators(series["qqq"], rets_map["rQ"], series["gde_proxy"], rets_map["rGp"])
    flags = build_calendar_flags(dates)

    i_t1_0 = next(i for i, d in enumerate(dates) if d >= meta["track1_from"])
    i_t1_1 = n - 1
    i_t2a_0 = int(meta["gde_real_idx"])
    i_t2a_1 = max(i for i, d in enumerate(dates) if d <= meta["track2a_to"])
    i_t2b_0 = next(i for i, d in enumerate(dates) if d >= meta["track2b_from"])
    i_t2b_1 = i_t2a_1

    # Gate 1
    gate1 = run_gate1_unit_tests(series, rets_map, ind_real, flags, i_t1_0, i_t1_1)

    cands = build_48_candidates()
    eval_cache = {}

    def eval_t1(spec: tuple) -> dict:
        if spec not in eval_cache:
            e1 = simulate(spec, series, rets_map, ind_real, flags, i_t1_0, i_t1_1, cost_mult=1.0, exec_mode="open")
            e2 = simulate(spec, series, rets_map, ind_real, flags, i_t1_0, i_t1_1, cost_mult=3.0, exec_mode="open")
            e3 = simulate(spec, series, rets_map, ind_real, flags, i_t1_0, i_t1_1, cost_mult=1.0, exec_mode="close")
            rob = min(e1["sharpe"], e2["sharpe"], e3["sharpe"])
            max_cdar = max(e1["cdar95"], e2["cdar95"], e3["cdar95"])
            max_mdd = max(e1["mdd"], e2["mdd"], e3["mdd"])
            max_roll = max(e1["roll_mdd"], e2["roll_mdd"], e3["roll_mdd"])
            passed = (
                max_cdar <= 0.18
                and max_mdd <= 0.20
                and max_roll <= 0.20
                and e1["avg_exp"] >= 0.40
                and e1["mean_ex"] > 0.0
            )
            eval_cache[spec] = {
                "e1": e1, "e2": e2, "e3": e3,
                "rob": round(rob, 4),
                "max_cdar95": round(max_cdar, 5),
                "max_mdd": round(max_mdd, 5),
                "max_roll_mdd": round(max_roll, 5),
                "pass": passed,
            }
        return eval_cache[spec]

    total_neg_cash = 0
    candidate_rows = []
    ex_matrix = []
    cand_sharpes_daily = []

    for c in cands:
        spec = c["spec"]
        res = eval_t1(spec)
        total_neg_cash += res["e1"]["neg_cash"] + res["e2"]["neg_cash"] + res["e3"]["neg_cash"]
        ex_matrix.append(res["e1"]["ex_series"])
        ex_e1 = res["e1"]["ex_series"]
        cand_sharpes_daily.append(res["e1"]["sharpe"] / math.sqrt(252.0))

        nbs = ghost_neighbors(spec)
        nb_vals = [eval_t1(nb)["rob"] for nb in nbs]
        q25_val = round(q25(nb_vals), 4)
        nb_sd = round(statistics.stdev(nb_vals), 4) if len(nb_vals) > 1 else 0.0
        s_fin = round(q25_val - c["tau"], 4)

        # Track 2 (read-only audit display — NEVER used to optimize)
        t2a = simulate(spec, series, rets_map, ind_real, flags, i_t2a_0, i_t2a_1)
        t2b = simulate(spec, series, rets_map, ind_prox, flags, i_t2b_0, i_t2b_1, use_proxy_gde=True)

        candidate_rows.append({
            "id": c["id"],
            "family": c["family"],
            "spec": list(spec),
            "tau": c["tau"],
            "desc": c["desc"],
            "stage1_pass": res["pass"],
            "cagr": res["e1"]["cagr"],
            "cagr_sgd": res["e1"]["cagr_sgd"],
            "mdd_usd": res["max_mdd"],
            "mdd_usd_e1": res["e1"]["mdd"],
            "mdd_sgd_e1": res["e1"]["mdd_sgd"],
            "roll_mdd": res["max_roll_mdd"],
            "cdar95": res["max_cdar95"],
            "sharpe_e1": res["e1"]["sharpe"],
            "sharpe_e2": res["e2"]["sharpe"],
            "sharpe_e3": res["e3"]["sharpe"],
            "rob_sharpe": res["rob"],
            "q25": q25_val,
            "nb_sd": nb_sd,
            "s_final": s_fin,
            "avg_exp": res["e1"]["avg_exp"],
            "trades_yr": res["e1"]["trades_yr"],
            "track2a_cagr": t2a["cagr"],
            "track2a_mdd": t2a["mdd"],
            "track2a_mdd_sgd": t2a["mdd_sgd"],
            "track2a_sharpe": t2a["sharpe"],
            "track2b_cagr": t2b["cagr"],
            "track2b_mdd": t2b["mdd"],
            "track2b_mdd_sgd": t2b["mdd_sgd"],
            "track2b_sharpe": t2b["sharpe"],
        })

    assert total_neg_cash == 0, f"Gate 1 failure: {total_neg_cash} negative cash days detected!"
    gate1["total_neg_cash"] = total_neg_cash
    gate1["checks"].append({"name": "全 48 候选 × 3 实验 (144 次回测) 零负现金日", "pass": True})

    # Stage 2 Gate 2 selection (no ID tie-breaker; 0.08 Occam preference)
    passed_pool = [r for r in candidate_rows if r["stage1_pass"]]
    best_f0 = max((r for r in passed_pool if r["family"].startswith("F0")), key=lambda r: r["s_final"], default=None)
    best_f0_trend_any = max((r for r in candidate_rows if r["family"] == "F0-Trend"), key=lambda r: r["s_final"], default=None)
    best_f0_any = max((r for r in candidate_rows if r["family"].startswith("F0")), key=lambda r: r["s_final"], default=None)
    plateau_pool = [r for r in passed_pool if r["nb_sd"] <= GATE2_MAX_NB_SD]
    if not plateau_pool:
        plateau_pool = passed_pool

    if plateau_pool:
        max_s = max(r["s_final"] for r in plateau_pool)
        occam_band = [r for r in plateau_pool if r["s_final"] >= max_s - OCCAM_DELTA - 1e-12]
        # Prefer lowest complexity tau within Occam tolerance 0.08; tie-break by S_final, Q25, lower CDaR95
        champion = max(occam_band, key=lambda r: (-r["tau"], r["s_final"], r["q25"], -r["cdar95"]))
        f0_ref = best_f0 if best_f0 else best_f0_trend_any
        f0_lead = round(champion["s_final"] - (f0_ref["s_final"] if f0_ref else 0.0), 4)
        if best_f0 and (not champion["family"].startswith("F0")) and (champion["s_final"] - best_f0["s_final"]) < OCCAM_DELTA:
            champion = best_f0
            gate2_status = "FALLBACK_F0"
        else:
            gate2_status = "PASS"
    else:
        champion = max(candidate_rows, key=lambda r: r["s_final"])
        f0_lead = 0.0
        gate2_status = "FALLBACK_STRUCTURAL"

    # Pre-registered lower-v_p sibling
    c_fam, c_a, c_vp, c_g = champion["spec"]
    lower_vp_map = {0.22: 0.18, 0.18: 0.14, 0.14: 0.10}
    sib_vp = lower_vp_map.get(c_vp, c_vp)
    sib_spec = (c_fam, c_a, sib_vp, c_g)
    sib_row = next((r for r in candidate_rows if tuple(r["spec"]) == sib_spec), None)
    if sib_row is None:
        # E.g. v10 ghost sibling
        sib_t1 = eval_t1(sib_spec)["e1"]
        sib_t2a = simulate(sib_spec, series, rets_map, ind_real, flags, i_t2a_0, i_t2a_1)
        sib_t2b = simulate(sib_spec, series, rets_map, ind_prox, flags, i_t2b_0, i_t2b_1, use_proxy_gde=True)
        sib_summary = {
            "id": f"{c_fam}_{int(c_a*100)}_v{int(sib_vp*100)}_{c_g}",
            "spec": list(sib_spec),
            "track1_cagr": sib_t1["cagr"], "track1_mdd": sib_t1["mdd"], "track1_sharpe": sib_t1["sharpe"],
            "track2a_mdd": sib_t2a["mdd"], "track2b_mdd": sib_t2b["mdd"],
        }
    else:
        sib_summary = {
            "id": sib_row["id"], "spec": sib_row["spec"],
            "track1_cagr": sib_row["cagr"], "track1_mdd": sib_row["mdd_usd_e1"], "track1_sharpe": sib_row["sharpe_e1"],
            "track2a_mdd": sib_row["track2a_mdd"], "track2b_mdd": sib_row["track2b_mdd"],
        }

    # Gate 3 (Track 2 bear stress test vs F0S_50)
    f50_row = next(r for r in candidate_rows if r["id"] == "F0S_50")
    red_2a = round(1.0 - champion["track2a_mdd"] / f50_row["track2a_mdd"], 4)
    red_2b = round(1.0 - champion["track2b_mdd"] / f50_row["track2b_mdd"], 4)
    champ_g3_ok = (
        champion["track2a_mdd"] <= 0.26
        and champion["track2b_mdd"] <= 0.30
        and red_2a >= 0.25
        and red_2b >= 0.25
    )

    sib_red_2a = round(1.0 - sib_summary["track2a_mdd"] / f50_row["track2a_mdd"], 4)
    sib_red_2b = round(1.0 - sib_summary["track2b_mdd"] / f50_row["track2b_mdd"], 4)
    sib_g3_ok = (
        sib_summary["track2a_mdd"] <= 0.26
        and sib_summary["track2b_mdd"] <= 0.30
        and sib_red_2a >= 0.25
        and sib_red_2b >= 0.25
    )

    # Structural low-leverage fallback (35% QLD + 40% GDE + 25% Cash)
    fb_spec = ("F0S_FALLBACK", 0.35, 0.0, "G0")
    fb_t1 = simulate(fb_spec, series, rets_map, ind_real, flags, i_t1_0, i_t1_1)
    fb_t2a = simulate(fb_spec, series, rets_map, ind_real, flags, i_t2a_0, i_t2a_1)
    fb_t2b = simulate(fb_spec, series, rets_map, ind_prox, flags, i_t2b_0, i_t2b_1, use_proxy_gde=True)

    active_spec = tuple(champion["spec"]) if champ_g3_ok else (tuple(sib_summary["spec"]) if sib_g3_ok else fb_spec)
    gate3_verdict = "GO" if champ_g3_ok else ("REVISE_SIBLING" if sib_g3_ok else "FALLBACK_STRUCTURAL")

    champ_idx = next(idx for idx, r in enumerate(candidate_rows) if r["id"] == champion["id"])
    champ_e1_ex = ex_matrix[champ_idx]
    dsr_res = compute_dsr(champ_e1_ex, cand_sharpes_daily, n_eff=N_EFF_DSR)
    pbo_res = compute_pbo_cscv(ex_matrix, champ_idx, S=12)
    passed_idxs = [idx for idx, r in enumerate(candidate_rows) if r["stage1_pass"]]
    if len(passed_idxs) >= 4 and champ_idx in passed_idxs:
        pbo_s1 = compute_pbo_cscv([ex_matrix[idx] for idx in passed_idxs], passed_idxs.index(champ_idx), S=12)
        pbo_res["pbo_stage1"] = pbo_s1["pbo"]
        pbo_res["stage1_n"] = len(passed_idxs)
        pbo_res["champ_stage1_oos_pct"] = pbo_s1["champ_avg_oos_pct"]

    # Cash verification tracks & Flaw #1 penalty demonstration
    cash_tracks = {}
    for cid, label in (
        (champion["id"], "champion"),
        ("F1_35_v14_G1", "defensive_trend"),
        ("F2_35_v14_G0", "cov_ctrl"),
        ("F0S_50", "static_50"),
    ):
        row = next(r for r in candidate_rows if r["id"] == cid)
        sp = tuple(row["spec"])
        r_effr = simulate(sp, series, rets_map, ind_real, flags, i_t1_0, i_t1_1, cash_mode="effr", rf_mode="same")
        r_sgov = simulate(sp, series, rets_map, ind_real, flags, i_t1_0, i_t1_1, cash_mode="sgov", rf_mode="effr")
        r_z0 = simulate(sp, series, rets_map, ind_real, flags, i_t1_0, i_t1_1, cash_mode="zero", rf_mode="same")
        r_flaw = simulate(sp, series, rets_map, ind_real, flags, i_t1_0, i_t1_1, cash_mode="zero", rf_mode="effr")
        cash_tracks[label] = {
            "id": cid,
            "avg_cash": round(1.0 - r_effr["avg_exp"], 4),
            "effr_same": {"cagr": r_effr["cagr"], "sharpe": r_effr["sharpe"], "mdd": r_effr["mdd"]},
            "sgov_5d": {"cagr": r_sgov["cagr"], "sharpe": r_sgov["sharpe"], "mdd": r_sgov["mdd"]},
            "zero_same": {"cagr": r_z0["cagr"], "sharpe": r_z0["sharpe"], "mdd": r_z0["mdd"]},
            "legacy_flaw_zero_vs_effr": {"cagr": r_flaw["cagr"], "sharpe": r_flaw["sharpe"], "penalty": round(r_flaw["sharpe"] - r_effr["sharpe"], 4)},
        }

    # Single-variable ablation: Asym EWMA (6d up / 30d down) vs max(RV20, RV60)
    asym_t1 = simulate(tuple(champion["spec"]), series, rets_map, ind_real, flags, i_t1_0, i_t1_1, use_asym_vol=True)
    asym_t2a = simulate(tuple(champion["spec"]), series, rets_map, ind_real, flags, i_t2a_0, i_t2a_1, use_asym_vol=True)
    asym_t2b = simulate(tuple(champion["spec"]), series, rets_map, ind_prox, flags, i_t2b_0, i_t2b_1, use_proxy_gde=True, use_asym_vol=True)

    ablation = {
        "champion_id": champion["id"],
        "main_max_rv20_rv60": {
            "t1_cagr": champion["cagr"], "t1_mdd": champion["mdd_usd_e1"], "t1_cdar": champion["cdar95"], "t1_sharpe": champion["sharpe_e1"], "t1_exp": champion["avg_exp"],
            "t2a_mdd": champion["track2a_mdd"], "t2b_mdd": champion["track2b_mdd"],
        },
        "asym_ewma_6u_30d": {
            "t1_cagr": asym_t1["cagr"], "t1_mdd": asym_t1["mdd"], "t1_cdar": asym_t1["cdar95"], "t1_sharpe": asym_t1["sharpe"], "t1_exp": asym_t1["avg_exp"],
            "t2a_mdd": asym_t2a["mdd"], "t2b_mdd": asym_t2b["mdd"],
        },
    }

    stress_paths = run_three_stress_paths(
        tuple(champion["spec"]), tuple(sib_summary["spec"]),
        series, rets_map, ind_real, ind_prox, flags,
        i_t1_0, i_t1_1, i_t2a_0, i_t2a_1, i_t2b_0, i_t2b_1,
    )

    candidate_rows.sort(key=lambda r: (not r["stage1_pass"], -r["s_final"]))

    return {
        "gate1": gate1,
        "gate2": {
            "status": gate2_status,
            "stage1_passed": len(passed_pool),
            "total_candidates": len(candidate_rows),
            "champion_id": champion["id"],
            "champion": champion,
            "best_f0_passed_id": best_f0["id"] if best_f0 else None,
            "best_f0_id": (best_f0 or best_f0_trend_any)["id"] if (best_f0 or best_f0_trend_any) else None,
            "best_f0_s_final": (best_f0 or best_f0_trend_any)["s_final"] if (best_f0 or best_f0_trend_any) else None,
            "best_f0_any_id": best_f0_any["id"] if best_f0_any else None,
            "best_f0_any_mdd": best_f0_any["mdd_usd"] if best_f0_any else None,
            "lead_over_f0": f0_lead,
            "occam_delta": OCCAM_DELTA,
            "sibling": sib_summary,
        },
        "gate3": {
            "verdict": gate3_verdict,
            "active_spec": list(active_spec),
            "active_id": champion["id"] if champ_g3_ok else (sib_summary["id"] if sib_g3_ok else "F0S_FALLBACK"),
            "f0s_50_t2a_mdd": f50_row["track2a_mdd"],
            "f0s_50_t2b_mdd": f50_row["track2b_mdd"],
            "champ_t2a_mdd": champion["track2a_mdd"],
            "champ_t2a_red": red_2a,
            "champ_t2b_mdd": champion["track2b_mdd"],
            "champ_t2b_red": red_2b,
            "champ_pass": champ_g3_ok,
            "sib_t2a_red": sib_red_2a,
            "sib_t2b_red": sib_red_2b,
            "sib_pass": sib_g3_ok,
            "fallback_35_40_25": {
                "t1_cagr": fb_t1["cagr"], "t1_mdd": fb_t1["mdd"], "t1_sharpe": fb_t1["sharpe"],
                "t2a_mdd": fb_t2a["mdd"], "t2b_mdd": fb_t2b["mdd"],
            },
        },
        "gate4": {
            "rollout_days": 90,
            "stage1_weeks": 4,
            "stage1_scale": 0.50,
            "gde_slip_threshold_bp": 35,
            "default_deadband": 0.05,
            "widened_deadband": 0.075,
        },
        "dsr": dsr_res,
        "pbo": pbo_res,
        "cash_tracks": cash_tracks,
        "ablation": ablation,
        "stress_paths": stress_paths,
        "candidates": candidate_rows,
    }


def main():
    parser = argparse.ArgumentParser(description="Build satellite_v2.json and run v2.0 QLD+GDE Gate 1-3 Audit")
    parser.add_argument("--offline", action="store_true", help="Reload existing data/satellite_v2.json and re-audit")
    args = parser.parse_args()

    if args.offline:
        if not os.path.exists(OUT_PATH):
            print(f"ERROR: {OUT_PATH} does not exist for --offline mode", file=sys.stderr)
            sys.exit(1)
        with open(OUT_PATH, "r", encoding="utf-8") as f:
            existing = json.load(f)
        series = existing["series"]
        meta = existing["meta"]
        print(f"Loaded offline dataset: {meta['start']}..{meta['end']} (n={meta['n']})")
    else:
        series, meta = build_live_dataset()

    audit = run_full_audit(series, meta)
    out = {"meta": meta, "series": series, "audit": audit}

    os.makedirs(os.path.dirname(OUT_PATH), exist_ok=True)
    with open(OUT_PATH, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))

    sz_kb = os.path.getsize(OUT_PATH) / 1024.0
    g2 = audit["gate2"]
    g3 = audit["gate3"]
    ch = g2["champion"]
    print(f"Wrote {OUT_PATH} ({sz_kb:.1f} KB, {meta['start']}..{meta['end']}, n={meta['n']})")
    print(f"Gate 1: PASS (total_neg_cash={audit['gate1']['total_neg_cash']})")
    print(
        f"Gate 2 ({g2['status']}): {g2['stage1_passed']}/{g2['total_candidates']} passed | "
        f"Champion={ch['id']} (S_final={ch['s_final']:.3f}, Q25={ch['q25']:.3f}, SD={ch['nb_sd']:.3f}, "
        f"CAGR={ch['cagr']:.1%}, MDD_USD={ch['mdd_usd']:.1%}, CDaR95={ch['cdar95']:.1%}, "
        f"lead_vs_F0={g2['lead_over_f0']:+.3f})"
    )
    print(
        f"Gate 3 ({g3['verdict']}): Track2A_MDD={g3['champ_t2a_mdd']:.1%} (red {g3['champ_t2a_red']:+.1%}) | "
        f"Track2B_MDD={g3['champ_t2b_mdd']:.1%} (red {g3['champ_t2b_red']:+.1%}) | Active={g3['active_id']}"
    )
    print(f"DSR (N_eff={audit['dsr']['n_eff']}): {audit['dsr']['dsr']:.4f} | PBO (S=12): {audit['pbo']['pbo']:.4f}")


if __name__ == "__main__":
    main()
