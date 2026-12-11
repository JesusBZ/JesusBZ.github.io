import json
import math
from pathlib import Path
import numpy as np
from scipy import stats as scipy_stats

HERE = Path(__file__).resolve().parent
FIXTURES_DIR = HERE.parent.parent / "tests" / "fixtures"
FIXTURES_DIR.mkdir(parents=True, exist_ok=True)

MASK32 = 0xFFFFFFFF


def to_int32(x: int) -> int:
    x &= MASK32
    return x - 0x100000000 if (x & 0x80000000) else x


def imul32(a: int, b: int) -> int:
    return to_int32((a & MASK32) * (b & MASK32))


def create_rng(seed: int):
    a = (int(seed) & MASK32) or 123456789

    def rng() -> float:
        nonlocal a
        a = (a + 0x6D2B79F5) & MASK32
        t = a
        t = imul32((t & MASK32) ^ ((t & MASK32) >> 15), t | 1)
        u = t & MASK32
        t = u ^ ((u + imul32(u ^ (u >> 7), u | 61)) & MASK32)
        u2 = t & MASK32
        return ((u2 ^ (u2 >> 14)) & MASK32) / 4294967296.0

    return rng


def rand_norm(rng) -> float:
    u1 = max(1e-7, rng())
    u2 = rng()
    return math.sqrt(-2.0 * math.log(u1)) * math.cos(2.0 * math.pi * u2)


def js_round(x: float) -> int:
    return int(math.floor(x + 0.5))


DATASETS_META = {
    "WALMART_WMT": {
        "regions": [
            {"name": "Walmart U.S. (Norteamérica)", "weight": 0.58},
            {"name": "México & Centroamérica (Walmex)", "weight": 0.19},
            {"name": "Canadá & Cono Sur", "weight": 0.13},
            {"name": "Mercados Internacionales", "weight": 0.10},
        ],
        "segments": [
            {"name": "Supercenters & Hipermercados", "weight": 0.54, "marginBonus": 0.008},
            {"name": "Omnicanal Pickup & Delivery", "weight": 0.28, "marginBonus": 0.015},
            {"name": "Neighborhood Markets & Express", "weight": 0.18, "marginBonus": -0.008},
        ],
        "units": [
            {"name": "Grocery & Perecederos", "baseQ": 340000, "price": 54.5, "cogsPct": 0.735, "opexPct": 0.168, "growth": 0.011, "seas": [0.95, 0.94, 0.99, 0.98, 1.01, 1.02, 1.03, 1.04, 1.02, 1.05, 1.16, 1.24]},
            {"name": "Mercancía General & Hogar", "baseQ": 145000, "price": 68.0, "cogsPct": 0.695, "opexPct": 0.190, "growth": 0.009, "seas": [0.86, 0.88, 0.94, 0.95, 0.99, 1.01, 1.00, 1.06, 1.02, 1.08, 1.28, 1.38]},
            {"name": "Salud, Farmacia & Óptica", "baseQ": 112000, "price": 46.8, "cogsPct": 0.685, "opexPct": 0.192, "growth": 0.014, "seas": [1.04, 1.02, 1.01, 0.99, 0.98, 0.98, 0.97, 0.99, 1.01, 1.04, 1.07, 1.11]},
            {"name": "Walmart eCommerce & Pickup", "baseQ": 128000, "price": 62.4, "cogsPct": 0.708, "opexPct": 0.185, "growth": 0.022, "seas": [0.92, 0.93, 0.97, 0.99, 1.03, 1.05, 1.08, 1.06, 1.07, 1.12, 1.29, 1.36]},
            {"name": "Sam's Club (Mayorista)", "baseQ": 82000, "price": 118.5, "cogsPct": 0.778, "opexPct": 0.126, "growth": 0.013, "seas": [0.93, 0.94, 0.99, 0.98, 1.02, 1.04, 1.03, 1.04, 1.05, 1.07, 1.18, 1.27]},
            {"name": "Walmart Connect & Marketplace", "baseQ": 36000, "price": 94.0, "cogsPct": 0.340, "opexPct": 0.295, "growth": 0.026, "seas": [0.90, 0.92, 0.98, 1.00, 1.04, 1.06, 1.05, 1.08, 1.10, 1.16, 1.32, 1.40]},
        ],
    },
    "RETAIL_CLUB": {
        "regions": [
            {"name": "Estados Unidos & Puerto Rico", "weight": 0.62},
            {"name": "Canadá & México", "weight": 0.20},
            {"name": "Europa (España / Reino Unido)", "weight": 0.10},
            {"name": "Asia-Pacífico", "weight": 0.08},
        ],
        "segments": [
            {"name": "Membresía Ejecutiva (2% Recompensa)", "weight": 0.52, "marginBonus": 0.012},
            {"name": "Membresía Comercial / B2B", "weight": 0.29, "marginBonus": 0.004},
            {"name": "Membresía Estándar & Digital", "weight": 0.19, "marginBonus": -0.006},
        ],
        "units": [
            {"name": "Alimentos & Frescos Mayorista", "baseQ": 210000, "price": 88.0, "cogsPct": 0.810, "opexPct": 0.102, "growth": 0.012, "seas": [0.94, 0.95, 0.99, 0.98, 1.01, 1.03, 1.03, 1.04, 1.04, 1.06, 1.17, 1.26]},
            {"name": "Marca Propia (Private Label)", "baseQ": 135000, "price": 74.5, "cogsPct": 0.745, "opexPct": 0.112, "growth": 0.017, "seas": [0.95, 0.96, 1.00, 1.00, 1.02, 1.04, 1.04, 1.05, 1.06, 1.08, 1.18, 1.25]},
            {"name": "Electrónica, Hogar & Línea Blanca", "baseQ": 64000, "price": 162.0, "cogsPct": 0.770, "opexPct": 0.118, "growth": 0.010, "seas": [0.85, 0.88, 0.93, 0.95, 1.00, 1.02, 1.01, 1.05, 1.03, 1.09, 1.31, 1.39]},
            {"name": "Farmacia, Óptica & Bienestar", "baseQ": 72000, "price": 58.0, "cogsPct": 0.710, "opexPct": 0.145, "growth": 0.015, "seas": [1.03, 1.01, 1.00, 0.99, 0.99, 0.98, 0.98, 1.00, 1.02, 1.04, 1.08, 1.12]},
            {"name": "Ingresos por Membresías Anuales", "baseQ": 95000, "price": 65.0, "cogsPct": 0.120, "opexPct": 0.220, "growth": 0.016, "seas": [1.02, 0.98, 1.00, 0.99, 1.00, 1.01, 1.00, 1.01, 1.03, 1.04, 1.06, 1.09]},
            {"name": "E-Commerce & Entrega Directa", "baseQ": 58000, "price": 112.0, "cogsPct": 0.760, "opexPct": 0.135, "growth": 0.021, "seas": [0.91, 0.93, 0.97, 0.99, 1.03, 1.05, 1.06, 1.05, 1.07, 1.12, 1.28, 1.35]},
        ],
    },
}


def build_dataset(dataset_key: str, seed: int):
    meta = DATASETS_META[dataset_key]
    rng = create_rng(seed)
    rows = []
    years = [2024, 2025, 2026]
    shock_pos = 14 + math.floor(rng() * 10)
    shock_neg = 24 + math.floor(rng() * 10)

    for yi, yr in enumerate(years):
        for m in range(12):
            t = yi * 12 + m
            qtr = f"Q{m // 3 + 1}"
            ym = f"{yr}-{m + 1:02d}"
            for ui, u in enumerate(meta["units"]):
                trend = math.pow(1.0 + u["growth"], t)
                seas = u["seas"][m]
                for reg in meta["regions"]:
                    for si, seg in enumerate(meta["segments"]):
                        share = reg["weight"] * seg["weight"]
                        bgt_noise = 1.0 + 0.02 * rand_norm(rng)
                        q_bgt = max(1, js_round(u["baseQ"] * share * trend * seas * bgt_noise))
                        p_bgt = u["price"] * math.pow(1.002, t) * (1.0 + (0.06 if si == 0 else (-0.07 if si == 2 else 0.0)))
                        rev_bgt = q_bgt * p_bgt

                        exec_shock = 1.0 + 0.05 * rand_norm(rng)
                        if t == shock_pos and ui == 0:
                            exec_shock *= 1.24
                        if t == shock_neg and ui == 1:
                            exec_shock *= 0.80

                        disc_pct = max(0.01, min(0.14, 0.042 + 0.018 * rand_norm(rng) - (exec_shock - 1.0) * 0.10))
                        q_real = max(1, js_round(q_bgt * exec_shock))
                        p_gross = p_bgt * (1.0 + 0.02 * rand_norm(rng))
                        p_net = p_gross * (1.0 - disc_pct)

                        rev_gross = q_real * p_gross
                        discount_amt = rev_gross - (q_real * p_net)
                        rev_real = q_real * p_net

                        cogs_rate_bgt = max(0.12, u["cogsPct"] - seg["marginBonus"] * 0.5)
                        cogs_rate_real = max(0.12, cogs_rate_bgt * (1.0 + 0.018 * rand_norm(rng)))
                        cogs_bgt = rev_bgt * cogs_rate_bgt
                        cogs_real = rev_real * cogs_rate_real

                        mkt_spend = rev_real * (0.024 + 0.006 * abs(rand_norm(rng)))
                        opex_bgt = rev_bgt * u["opexPct"]
                        opex_real = rev_bgt * u["opexPct"] * 0.55 + rev_real * u["opexPct"] * 0.45 * (1.0 + 0.025 * rand_norm(rng))

                        ebitda_bgt = rev_bgt - cogs_bgt - opex_bgt
                        ebitda_real = rev_real - cogs_real - opex_real
                        tax_capex = max(0.0, ebitda_real * 0.24) + rev_real * 0.026
                        fcf_real = ebitda_real - tax_capex

                        rows.append({
                            "year": str(yr), "quarter": qtr, "ym": ym,
                            "unit": u["name"], "region": reg["name"], "segment": seg["name"],
                            "qty": q_real, "qtyBgt": q_bgt, "price": p_net, "priceBgt": p_bgt,
                            "discPct": disc_pct, "discountAmt": discount_amt, "revGross": rev_gross,
                            "mktSpend": mkt_spend, "revReal": rev_real, "revBudget": rev_bgt,
                            "cogsReal": cogs_real, "cogsBudget": cogs_bgt,
                            "opexReal": opex_real, "opexBudget": opex_bgt,
                            "ebitdaReal": ebitda_real, "ebitdaBudget": ebitda_bgt,
                            "taxCapex": tax_capex, "fcfReal": fcf_real,
                        })
    return rows


def agg_rows(rows):
    keys = [
        "qty", "qtyBgt", "revGross", "discountAmt", "mktSpend",
        "revReal", "revBudget", "cogsReal", "cogsBudget",
        "opexReal", "opexBudget", "ebitdaReal", "ebitdaBudget",
        "taxCapex", "fcfReal",
    ]
    out = {k: sum(r[k] for r in rows) for k in keys}
    out["n"] = len(rows)
    out["grossReal"] = out["revReal"] - out["cogsReal"]
    out["grossBudget"] = out["revBudget"] - out["cogsBudget"]
    out["ebitdaMargin"] = out["ebitdaReal"] / out["revReal"] if out["revReal"] > 0 else 0.0
    out["attainment"] = out["revReal"] / out["revBudget"] if out["revBudget"] > 0 else 0.0
    out["avgPrice"] = out["revReal"] / out["qty"] if out["qty"] > 0 else 0.0
    out["avgPriceBgt"] = out["revBudget"] / out["qtyBgt"] if out["qtyBgt"] > 0 else 0.0
    return out


def eval_scenario(base, d_q, d_p, elast, d_cogs, d_opex, wacc_pct, n_months):
    q_mult = max(0.2, (1.0 + d_q) * (1.0 + elast * d_p))
    p_mult = max(0.2, 1.0 + d_p)
    sim_rev = base["revReal"] * q_mult * p_mult
    sim_cogs = base["cogsReal"] * q_mult * (1.0 + d_cogs)
    sim_opex = base["opexReal"] * (1.0 + d_opex)
    sim_ebitda = sim_rev - sim_cogs - sim_opex
    sim_tax_capex = max(0.0, sim_ebitda * 0.24) + sim_rev * 0.026
    sim_fcf = sim_ebitda - sim_tax_capex
    wacc = max(0.03, wacc_pct / 100.0)
    annual_fcf = sim_fcf * (12.0 / max(1, n_months))
    npv5y = sum((annual_fcf * math.pow(1.04, yr - 1)) / math.pow(1.0 + wacc, yr) for yr in range(1, 6))
    return {
        "rev": sim_rev,
        "ebitda": sim_ebitda,
        "margin": sim_ebitda / sim_rev if sim_rev > 0 else 0.0,
        "fcf": sim_fcf,
        "npv5y": npv5y,
    }


def hw_legacy(y_hist, horizon=12, ci=0.95):
    n = len(y_hist)
    L = 12
    z_crit = 1.96 if ci >= 0.94 else (1.645 if ci >= 0.89 else 1.282)
    fitted = []
    fc_vals = []
    if n >= 24:
        alpha, beta, gamma = 0.42, 0.14, 0.35
        first_avg = sum(y_hist[:L]) / L
        seasonals = [y_hist[i] - first_avg for i in range(L)]
        level = first_avg
        trend = (y_hist[L] - y_hist[0]) / L
        for t in range(n):
            val = y_hist[t]
            s_prev = seasonals[t % L]
            fitted.append(level + trend + s_prev)
            last_lvl = level
            level = alpha * (val - s_prev) + (1.0 - alpha) * (level + trend)
            trend = beta * (level - last_lvl) + (1.0 - beta) * trend
            seasonals[t % L] = gamma * (val - level) + (1.0 - gamma) * s_prev
        for h in range(1, horizon + 1):
            fc_vals.append(max(0.0, level + h * trend * math.pow(0.96, h) + seasonals[(n + h - 1) % L]))
    else:
        lvl = y_hist[0]
        trd = (y_hist[-1] - y_hist[0]) / max(1, n - 1)
        for k in range(n):
            fitted.append(lvl + trd)
            prev_l = lvl
            lvl = 0.5 * y_hist[k] + 0.5 * (lvl + trd)
            trd = 0.2 * (lvl - prev_l) + 0.8 * trd
        for hh in range(1, horizon + 1):
            fc_vals.append(max(0.0, lvl + hh * trd))

    residuals = [y_hist[j] - fitted[j] for j in range(n)]
    sq_err = sum(e * e for e in residuals)
    abs_pct = sum(abs(residuals[j]) / max(1.0, abs(y_hist[j])) for j in range(n))
    mean_y = sum(y_hist) / n
    ss_tot = sum((y - mean_y) ** 2 for y in y_hist)
    rmse = math.sqrt(sq_err / n)
    mape = abs_pct / n
    r2 = max(0.0, 1.0 - sq_err / max(1.0, ss_tot))

    up = [fc_vals[f - 1] + z_crit * rmse * math.sqrt(1.0 + 0.22 * f) for f in range(1, horizon + 1)]
    lo = [max(0.0, fc_vals[f - 1] - z_crit * rmse * math.sqrt(1.0 + 0.22 * f)) for f in range(1, horizon + 1)]
    return {"fitted": fitted, "fcVals": fc_vals, "up": up, "lo": lo, "rmse": rmse, "mape": mape, "r2": r2, "residuals": residuals}


def main():
    # 1. rng.json
    rng_out = {}
    for seed in [20261121, 987654, 123, 0]:
        r1 = create_rng(seed)
        u_vals = [r1() for _ in range(10)]
        r2 = create_rng(seed)
        n_vals = [rand_norm(r2) for _ in range(10)]
        rng_out[str(seed)] = {"uniform": u_vals, "normal": n_vals}
    (FIXTURES_DIR / "rng.json").write_text(json.dumps(rng_out, indent=2), encoding="utf-8")

    # 2. generator.json
    wmt_rows = build_dataset("WALMART_WMT", 20261121)
    club_rows = build_dataset("RETAIL_CLUB", 12345)
    wmt_agg = agg_rows(wmt_rows)
    club_agg = agg_rows(club_rows)

    by_unit = {}
    for r in wmt_rows:
        by_unit.setdefault(r["unit"], []).append(r)
    by_region = {}
    for r in wmt_rows:
        by_region.setdefault(r["region"], []).append(r)
    by_month = {}
    for r in wmt_rows:
        by_month.setdefault(r["ym"], []).append(r)

    gen_out = {
        "WALMART_WMT_20261121": {
            "total": wmt_agg,
            "byUnit": {k: agg_rows(v) for k, v in by_unit.items()},
            "byRegion": {k: agg_rows(v) for k, v in by_region.items()},
            "byMonth": {k: agg_rows(v) for k, v in sorted(by_month.items())},
            "sampleFirst3": wmt_rows[:3],
            "sampleLast2": wmt_rows[-2:],
        },
        "RETAIL_CLUB_12345": {
            "total": club_agg,
            "sampleFirst2": club_rows[:2],
        },
    }
    (FIXTURES_DIR / "generator.json").write_text(json.dumps(gen_out, indent=2), encoding="utf-8")

    # 3. stats.json (using numpy & scipy)
    months_sorted = [k for k in sorted(by_month.keys())]
    mo_rev = np.array([sum(r["revReal"] for r in by_month[k]) for k in months_sorted], dtype=float)
    mo_ebitda = np.array([sum(r["ebitdaReal"] for r in by_month[k]) for k in months_sorted], dtype=float)
    mo_qty = np.array([sum(r["qty"] for r in by_month[k]) for k in months_sorted], dtype=float)

    med_rev = float(np.median(mo_rev))
    mad_rev = float(np.median(np.abs(mo_rev - med_rev)))
    denom_rev = max(1.4826 * mad_rev, abs(med_rev) * 0.04, 1e-6)
    zmad_rev = ((mo_rev - med_rev) / denom_rev).tolist()

    # Constant array fallback test for Z-MAD
    const_arr = np.array([100.0, 100.0, 100.0, 100.0, 120.0])
    med_c = float(np.median(const_arr))
    mad_c = float(np.median(np.abs(const_arr - med_c)))
    denom_c = max(1.4826 * mad_c, abs(med_c) * 0.04, 1e-6)
    zmad_const = ((const_arr - med_c) / denom_c).tolist()

    lin = scipy_stats.linregress(mo_rev, mo_ebitda)
    stats_out = {
        "moRev": mo_rev.tolist(),
        "moEbitda": mo_ebitda.tolist(),
        "moQty": mo_qty.tolist(),
        "medianRev": med_rev,
        "zmadRev": zmad_rev,
        "constArr": const_arr.tolist(),
        "zmadConst": zmad_const,
        "pearsonRevQty": round(float(np.corrcoef(mo_rev, mo_qty)[0, 1]), 2),
        "ols": {
            "slope": float(lin.slope),
            "intercept": float(lin.intercept),
            "rRaw": float(lin.rvalue),
            "rRounded": round(float(lin.rvalue), 2),
        },
    }
    (FIXTURES_DIR / "stats.json").write_text(json.dumps(stats_out, indent=2), encoding="utf-8")

    # 4. hw_legacy.json
    hw36 = hw_legacy(mo_rev.tolist(), horizon=12, ci=0.95)
    hw12 = hw_legacy(mo_rev[:12].tolist(), horizon=6, ci=0.80)
    (FIXTURES_DIR / "hw_legacy.json").write_text(json.dumps({"hw36": hw36, "hw12": hw12}, indent=2), encoding="utf-8")

    # 5. scenario.json
    scen_cases = [
        {"name": "base", "dQ": 0.0, "dP": 0.0, "elast": -0.65, "dCogs": 0.0, "dOpex": 0.0, "wacc": 7.5},
        {"name": "bull", "dQ": 0.12, "dP": 0.035, "elast": -0.50, "dCogs": -0.025, "dOpex": -0.02, "wacc": 7.0},
        {"name": "stress", "dQ": -0.08, "dP": -0.025, "elast": -0.95, "dCogs": 0.045, "dOpex": 0.04, "wacc": 9.5},
        {"name": "clampFloor", "dQ": -0.95, "dP": -0.95, "elast": -0.50, "dCogs": 0.10, "dOpex": 0.10, "wacc": 1.0},
    ]
    scen_results = {}
    for c in scen_cases:
        scen_results[c["name"]] = eval_scenario(wmt_agg, c["dQ"], c["dP"], c["elast"], c["dCogs"], c["dOpex"], c["wacc"], 36)
    (FIXTURES_DIR / "scenario.json").write_text(json.dumps({"baseAgg": wmt_agg, "cases": scen_results}, indent=2), encoding="utf-8")

    # 6. mc_reference.json (exact JS replication + high-N numpy SE bounds)
    mc_rng = create_rng(987654)
    n_sim = 2000
    sims = []
    beat = 0
    for _ in range(n_sim):
        sq = 0.085 * rand_norm(mc_rng)
        sp = 0.042 * rand_norm(mc_rng)
        sc = 0.048 * rand_norm(mc_rng)
        so = 0.038 * rand_norm(mc_rng)
        res = eval_scenario(wmt_agg, sq, sp, -0.65, sc, so, 7.5, 36)["ebitda"]
        sims.append(res)
        if res >= wmt_agg["ebitdaBudget"]:
            beat += 1
    sims.sort()
    k05 = math.floor(0.05 * n_sim)
    p05 = sims[k05]
    cvar95 = sum(sims[:k05]) / max(1, k05)
    p50 = sims[math.floor(0.50 * n_sim)]
    p90 = sims[math.floor(0.90 * n_sim)]
    prob = beat / n_sim

    np_rng = np.random.default_rng(42)
    n_big = 200_000
    sq_v = 0.085 * np_rng.standard_normal(n_big)
    sp_v = 0.042 * np_rng.standard_normal(n_big)
    sc_v = 0.048 * np_rng.standard_normal(n_big)
    so_v = 0.038 * np_rng.standard_normal(n_big)
    q_m = np.maximum(0.2, (1.0 + sq_v) * (1.0 - 0.65 * sp_v))
    p_m = np.maximum(0.2, 1.0 + sp_v)
    eb_v = wmt_agg["revReal"] * q_m * p_m - wmt_agg["cogsReal"] * q_m * (1.0 + sc_v) - wmt_agg["opexReal"] * (1.0 + so_v)
    se_mean = float(np.std(eb_v, ddof=1) / math.sqrt(n_sim))
    # Median SE ≈ 1.253 * SE_mean for roughly Gaussian outcomes
    se_p50 = 1.2533 * se_mean

    mc_out = {
        "exact_987654_2000": {
            "p05": p05,
            "cvar95": cvar95,
            "p50": p50,
            "p90": p90,
            "probBeat": prob,
        },
        "numpy_200k_reference": {
            "mean": float(np.mean(eb_v)),
            "p50": float(np.median(eb_v)),
            "p05": float(np.quantile(eb_v, 0.05)),
            "probBeat": float(np.mean(eb_v >= wmt_agg["ebitdaBudget"])),
            "seMeanAt2000": se_mean,
            "seP50At2000": se_p50,
        },
    }
    (FIXTURES_DIR / "mc_reference.json").write_text(json.dumps(mc_out, indent=2), encoding="utf-8")
    print("All 6 Python reference fixtures written cleanly to", FIXTURES_DIR)


if __name__ == "__main__":
    main()
