#!/usr/bin/env python3
"""Fetch daily ETF & VIX snapshot from Yahoo Finance Chart API (zero third-party deps)."""
import datetime
import json
import math
import os
import urllib.parse
import urllib.request

UA = "Mozilla/5.0 (compatible; Google-Agent; +https://developers.google.com/crawling/docs/crawlers-fetchers/google-agent)"
TICKERS = ["VWRA.L", "WEBN.DE", "AVGS.L", "CBU0.L", "IGLN.L", "IB01.L", "XWR.SI", "XUS.SI"]


def fetch_chart(symbol: str, range_str: str = "1y") -> dict:
    url = f"https://query1.finance.yahoo.com/v8/finance/chart/{urllib.parse.quote(symbol)}?range={range_str}&interval=1d"
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=12) as resp:
        return json.loads(resp.read().decode("utf-8"))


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
    etfs = {}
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

    ratio = None
    if "^VIX" in vix_data and "^VIX3M" in vix_data and vix_data["^VIX3M"]["last"] > 0:
        ratio = round(vix_data["^VIX"]["last"] / vix_data["^VIX3M"]["last"], 3)

    fx_payload = {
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

    as_of = (
        datetime.datetime.fromtimestamp(latest_ts, tz=datetime.timezone.utc).strftime("%Y-%m-%d")
        if latest_ts
        else datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%d")
    )

    payload = {
        "as_of": as_of,
        "generated_utc": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "vix": {
            "vix": vix_data.get("^VIX", {}).get("last"),
            "vix3m": vix_data.get("^VIX3M", {}).get("last"),
            "ratio": ratio,
            "spark20": vix_data.get("^VIX", {}).get("spark20", []),
        },
        "fx": fx_payload,
        "etfs": etfs,
    }

    out_path = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "snapshot.json")
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)
    print(f"Wrote {out_path} ({len(etfs)} ETFs, as_of={as_of})")


if __name__ == "__main__":
    main()
