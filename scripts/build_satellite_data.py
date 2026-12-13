#!/usr/bin/env python3
"""Build data/satellite_history.json (columnar) for the 进攻卫星 tab.

Input : a CSV with columns date,qqq_adj,qld_adj,tqqq_adj,irx_pct (e.g. market_data_aligned.csv,
        1999-03-10 warm-up .. latest). Pre-inception QLD/TQQQ are synthesised (2x/3x QQQ minus
        financing and drag: 1.67%/yr and 2.57%/yr), exactly as in the research audit.
Usage : python3 scripts/build_satellite_data.py path/to/market_data_aligned.csv
Output: data/satellite_history.json  {meta, d, p, r1, r2, r3, irx}
        The browser derives MA/vol/signals/backtests from these columns (js/satellite.js).
"""
import json, os, sys
import pandas as pd

DRAG2, DRAG3 = 0.0167, 0.0257


def main(csv):
    df = pd.read_csv(csv, parse_dates=["date"]).set_index("date").sort_index()
    r1 = df["qqq_adj"].pct_change()
    rq = df["qld_adj"].pct_change()
    rt = df["tqqq_adj"].pct_change()
    rf = df["irx_pct"].clip(lower=0.0) / 100.0
    rf_prev = rf.shift(1).bfill()
    r2 = rq.where(rq.notna(), 2.0 * r1 - (rf_prev + DRAG2) / 252.0)
    r3 = rt.where(rt.notna(), 3.0 * r1 - (2.0 * rf_prev + DRAG3) / 252.0)
    # first row (warm-up start) has no return -> stored as null
    bad = pd.concat([df["qqq_adj"], r1, r2, r3, rf], axis=1).iloc[1:].isna().sum().sum()
    assert bad == 0, f"NaN in core columns: {bad}"
    nn = lambda x, k: None if x != x else round(float(x), k)
    out = {
        "meta": {
            "schema": 1, "start": str(df.index[0].date()), "sim_from": "2000-01-03", "end": str(df.index[-1].date()),
            "n": len(df), "qld_real_from": str(rq.first_valid_index().date()),
            "tqqq_real_from": str(rt.first_valid_index().date()),
            "synth_drag_2x": DRAG2, "synth_drag_3x": DRAG3,
            "note": "p=QQQ adj close; r*=simple daily returns; irx=^IRX decimal (clipped >=0)",
        },
        "d": [str(x.date()) for x in df.index],
        "p": [round(float(x), 4) for x in df["qqq_adj"]],
        "r1": [nn(x, 7) for x in r1],
        "r2": [nn(x, 7) for x in r2],
        "r3": [nn(x, 7) for x in r3],
        "irx": [round(float(x), 5) for x in rf],
    }
    dst = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "data", "satellite_history.json")
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    with open(dst, "w") as f:
        json.dump(out, f, separators=(",", ":"))
    print("wrote", dst, out["meta"]["n"], "rows", out["meta"]["start"], "..", out["meta"]["end"])


if __name__ == "__main__":
    main(sys.argv[1])
