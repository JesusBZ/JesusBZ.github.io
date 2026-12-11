import json
import math
import warnings
from pathlib import Path
import numpy as np
from scipy import stats as scipy_stats
from statsmodels.tsa.holtwinters import ExponentialSmoothing
from statsmodels.tsa.seasonal import seasonal_decompose

warnings.filterwarnings("ignore")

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


BALANCE_PARAMS = {
    "Grocery & Perecederos": {"dso": 3, "dio": 38, "dpo": 42},
    "Mercancía General & Hogar": {"dso": 5, "dio": 75, "dpo": 55},
    "Salud, Farmacia & Óptica": {"dso": 9, "dio": 45, "dpo": 40},
    "Walmart eCommerce & Pickup": {"dso": 4, "dio": 30, "dpo": 38},
    "Sam's Club (Mayorista)": {"dso": 3, "dio": 32, "dpo": 30},
    "Walmart Connect & Marketplace": {"dso": 35, "dio": 2, "dpo": 20},
}
DEFAULT_BALANCE_PARAMS = {"dso": 6, "dio": 40, "dpo": 40}
DUPONT_PARAMS_PY = {
    "daPct": 0.022,
    "interestPct": 0.004,
    "taxRate": 0.24,
    "fixedAssetsToRev": 0.38,
    "cashToRev": 0.04,
    "debtToRev": 0.20,
}
MONTHS_SHORT = ["Ene", "Feb", "Mar", "Abr", "May", "Jun", "Jul", "Ago", "Sep", "Oct", "Nov", "Dic"]


def build_dataset(dataset_key: str, seed: int):
    meta = DATASETS_META[dataset_key]
    rng = create_rng(seed)
    bal_rng = create_rng((int(seed) ^ 0x9E3779B9) & MASK32)
    rows = []
    shock_pos = 14 + math.floor(rng() * 10)
    shock_neg = 24 + math.floor(rng() * 10)

    for t in range(36):
        cm = (t + 1) % 12
        cal_year = 2023 + (t + 1) // 12
        fy = 2024 + t // 12
        fiscal_month = (t % 12) + 1
        fq = f"Q{(t % 12) // 3 + 1}"
        cal_q = f"Q{cm // 3 + 1}"
        ym = f"{cal_year}-{cm + 1:02d}"
        month_short = f"{MONTHS_SHORT[cm]} {str(cal_year)[2:]}"

        for ui, u in enumerate(meta["units"]):
            trend = math.pow(1.0 + u["growth"], t)
            seas = u["seas"][cm]
            bp = BALANCE_PARAMS.get(u["name"], DEFAULT_BALANCE_PARAMS)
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

                    rev_gross_bgt = rev_bgt / (1.0 - 0.042)
                    disc_bgt = rev_gross_bgt - rev_bgt
                    mkt_bgt = rev_bgt * 0.0288
                    sga_bgt = opex_bgt - mkt_bgt

                    z1, z2, z3 = rand_norm(bal_rng), rand_norm(bal_rng), rand_norm(bal_rng)
                    ar_bal = rev_real * (bp["dso"] / 30.0) * (1.0 + 0.05 * z1)
                    inv_bal = cogs_real * (bp["dio"] / 30.0) * (1.0 + 0.06 * z2)
                    ap_bal = cogs_real * (bp["dpo"] / 30.0) * (1.0 + 0.05 * z3)

                    rows.append({
                        "year": f"FY{fy}", "quarter": fq, "calYear": str(cal_year), "calQuarter": cal_q,
                        "monthIdx": cm, "fiscalMonth": fiscal_month, "ym": ym, "monthShort": month_short,
                        "unit": u["name"], "region": reg["name"], "segment": seg["name"],
                        "qty": q_real, "qtyBgt": q_bgt, "price": p_net, "priceBgt": p_bgt,
                        "discPct": disc_pct, "discountAmt": discount_amt, "revGross": rev_gross,
                        "mktSpend": mkt_spend, "revReal": rev_real, "revBudget": rev_bgt,
                        "cogsReal": cogs_real, "cogsBudget": cogs_bgt,
                        "opexReal": opex_real, "opexBudget": opex_bgt,
                        "ebitdaReal": ebitda_real, "ebitdaBudget": ebitda_bgt,
                        "taxCapex": tax_capex, "fcfReal": fcf_real,
                        "revGrossBudget": rev_gross_bgt, "discountBudget": disc_bgt,
                        "mktBudget": mkt_bgt, "sgaBudget": sga_bgt,
                        "arBal": ar_bal, "invBal": inv_bal, "apBal": ap_bal,
                    })
    return rows


def agg_rows(rows):
    keys = [
        "qty", "qtyBgt", "revGross", "discountAmt", "mktSpend",
        "revReal", "revBudget", "cogsReal", "cogsBudget",
        "opexReal", "opexBudget", "ebitdaReal", "ebitdaBudget",
        "taxCapex", "fcfReal",
        "revGrossBudget", "discountBudget", "mktBudget", "sgaBudget",
        "arBal", "invBal", "apBal",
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
    p_mult = max(0.2, 1.0 + d_p)
    q_mult = max(0.2, (1.0 + d_q) * math.pow(p_mult, elast))
    sim_rev = base["revReal"] * q_mult * p_mult
    sim_cogs = base["cogsReal"] * q_mult * (1.0 + d_cogs)
    sim_opex = base["opexReal"] * (1.0 + d_opex)
    sim_ebitda = sim_rev - sim_cogs - sim_opex
    sim_tax_capex = max(0.0, sim_ebitda * 0.24) + sim_rev * 0.026
    sim_fcf = sim_ebitda - sim_tax_capex
    wacc = max(0.03, wacc_pct / 100.0)
    annual_fcf = sim_fcf * (12.0 / max(1, n_months))
    npv5y = sum((annual_fcf * math.pow(1.04, yr - 1)) / math.pow(1.0 + wacc, yr) for yr in range(1, 6))
    cm = sim_rev - sim_cogs
    return {
        "rev": sim_rev,
        "cogs": sim_cogs,
        "opex": sim_opex,
        "cm": cm,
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
    by_fmonth = {}
    for r in wmt_rows:
        by_fmonth.setdefault(str(r["fiscalMonth"]), []).append(r)
    by_fy = {}
    for r in wmt_rows:
        by_fy.setdefault(r["year"], []).append(r)

    gen_out = {
        "WALMART_WMT_20261121": {
            "total": wmt_agg,
            "byUnit": {k: agg_rows(v) for k, v in by_unit.items()},
            "byRegion": {k: agg_rows(v) for k, v in by_region.items()},
            "byMonth": {k: agg_rows(v) for k, v in sorted(by_month.items())},
            "byFiscalMonth": {k: agg_rows(v) for k, v in by_fmonth.items()},
            "byFiscalYear": {k: agg_rows(v) for k, v in sorted(by_fy.items())},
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
    denom_rev = 1.4826 * mad_rev
    zmad_rev = ((mo_rev - med_rev) / denom_rev).tolist() if denom_rev > 0 else [0.0] * len(mo_rev)

    # Constant array fallback test for Z-MAD (no floor -> MAD=0 => all 0)
    const_arr = np.array([100.0, 100.0, 100.0, 100.0, 120.0])
    med_c = float(np.median(const_arr))
    mad_c = float(np.median(np.abs(const_arr - med_c)))
    denom_c = 1.4826 * mad_c
    zmad_const = ((const_arr - med_c) / denom_c).tolist() if denom_c > 0 else [0.0] * len(const_arr)

    lin = scipy_stats.linregress(mo_rev, mo_ebitda)
    p_probs = [1e-6, 0.001, 0.025, 0.1, 0.5, 0.9, 0.975, 0.999]
    x_norm = [-4.0, -2.5, -1.96, 0.0, 1.28155, 1.96, 3.5]
    t_vals = [-3.2, -1.5, 0.0, 1.8, 4.1]
    chi2_vals = [0.0, 0.5, 2.5, 5.99, 12.0]
    f_cases = [[0.0, 2, 10], [1.2, 1, 34], [3.5, 3, 30], [8.0, 5, 12]]
    spd = np.array([
        [1.0, -0.30, 0.0, 0.0],
        [-0.30, 1.0, 0.25, 0.0],
        [0.0, 0.25, 1.0, 0.40],
        [0.0, 0.0, 0.40, 1.0],
    ], dtype=float)
    dist_out = {
        "normCdf": [[xv, float(scipy_stats.norm.cdf(xv))] for xv in x_norm],
        "normInv": [[pv, float(scipy_stats.norm.ppf(pv))] for pv in p_probs],
        "tCdf": {
            str(df): [[tv, float(scipy_stats.t.cdf(tv, df))] for tv in t_vals]
            for df in [3, 10, 34]
        },
        "tInv": {
            str(df): [[pv, float(scipy_stats.t.ppf(pv, df))] for pv in [0.001, 0.025, 0.1, 0.5, 0.9, 0.975, 0.999]]
            for df in [3, 10, 34]
        },
        "chi2Cdf": {
            str(k): [[xv, float(scipy_stats.chi2.cdf(xv, k))] for xv in chi2_vals]
            for k in [1, 2, 5]
        },
        "fCdf": [[xv, d1, d2, float(scipy_stats.f.cdf(xv, d1, d2))] for xv, d1, d2 in f_cases],
        "spd": spd.tolist(),
        "spdCholesky": np.linalg.cholesky(spd).tolist(),
        "spdInv": np.linalg.inv(spd).tolist(),
    }
    stats_out = {
        "moRev": mo_rev.tolist(),
        "moEbitda": mo_ebitda.tolist(),
        "moQty": mo_qty.tolist(),
        "medianRev": med_rev,
        "zmadRev": zmad_rev,
        "constArr": const_arr.tolist(),
        "zmadConst": zmad_const,
        "pearsonRevQty": round(float(np.corrcoef(mo_rev, mo_qty)[0, 1]), 2),
        "pearsonRevQtyRaw": float(np.corrcoef(mo_rev, mo_qty)[0, 1]),
        "ols": {
            "slope": float(lin.slope),
            "intercept": float(lin.intercept),
            "rRaw": float(lin.rvalue),
            "rRounded": round(float(lin.rvalue), 2),
        },
        "distributions": dist_out,
    }
    (FIXTURES_DIR / "stats.json").write_text(json.dumps(stats_out, indent=2), encoding="utf-8")

    # 4. scenario.json (temp kept until WP6 expands it)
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

    # 5. mc_reference.json (WP6: Cholesky/LHS/distributions/scipy/sensitivity + 200k copula SE bounds)
    CORR_PRESETS_PY = {
        "indep": np.eye(4, dtype=float),
        "base": np.array([
            [1.0, -0.30, 0.20, 0.15],
            [-0.30, 1.0, 0.25, 0.10],
            [0.20, 0.25, 1.0, 0.45],
            [0.15, 0.10, 0.45, 1.0],
        ], dtype=float),
        "stress": np.array([
            [1.0, -0.55, 0.35, 0.30],
            [-0.55, 1.0, 0.55, 0.40],
            [0.35, 0.55, 1.0, 0.70],
            [0.30, 0.40, 0.70, 1.0],
        ], dtype=float),
    }
    for pname, pmat in CORR_PRESETS_PY.items():
        assert np.all(np.linalg.eigvalsh(pmat) > 0), f"Matrix {pname} not SPD"

    # Python ports matching distributions.js & rng.js identically
    def norm_cdf_py(x):
        return 0.5 * (1.0 + math.erf(x / math.sqrt(2.0)))

    def norm_inv_py(p):
        if p <= 0.0:
            return -math.inf
        if p >= 1.0:
            return math.inf
        a1, a2, a3, a4, a5, a6 = -39.69683028665376, 220.9460984245205, -275.9285104469687, 138.3577518672690, -30.66479806614716, 2.506628277459239
        b1, b2, b3, b4, b5 = -54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572
        c1, c2, c3, c4, c5, c6 = -0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783
        d1, d2, d3, d4 = 0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416
        plow, phigh = 0.02425, 1.0 - 0.02425
        if p < plow:
            q = math.sqrt(-2.0 * math.log(p))
            return (((((c1 * q + c2) * q + c3) * q + c4) * q + c5) * q + c6) / ((((d1 * q + d2) * q + d3) * q + d4) * q + 1.0)
        if p <= phigh:
            q = p - 0.5
            r = q * q
            return ((((((a1 * r + a2) * r + a3) * r + a4) * r + a5) * r + a6) * q) / (((((b1 * r + b2) * r + b3) * r + b4) * r + b5) * r + 1.0)
        q = math.sqrt(-2.0 * math.log(1.0 - p))
        return -(((((c1 * q + c2) * q + c3) * q + c4) * q + c5) * q + c6) / ((((d1 * q + d2) * q + d3) * q + d4) * q + 1.0)

    def clamp_p(u):
        return max(1e-12, min(1.0 - 1e-12, u))

    phi_lo, phi_hi = norm_cdf_py(-3.0), norm_cdf_py(3.0)
    phi_span = phi_hi - phi_lo

    def transform_marginal_py(u_raw, dist, mu, sigma):
        u = clamp_p(u_raw)
        if sigma <= 0:
            return mu
        if dist == "lognorm":
            tmean = max(0.05, 1.0 + mu)
            s2 = math.log(1.0 + (sigma * sigma) / (tmean * tmean))
            s = math.sqrt(s2)
            m = math.log(tmean) - 0.5 * s2
            return math.exp(m + s * norm_inv_py(u)) - 1.0
        if dist == "triangular":
            a = sigma * math.sqrt(6.0)
            if u < 0.5:
                return mu + a * (math.sqrt(2.0 * u) - 1.0)
            return mu + a * (1.0 - math.sqrt(2.0 * (1.0 - u)))
        u_tr = clamp_p(phi_lo + u * phi_span)
        return mu + sigma * norm_inv_py(u_tr)

    # Verify scipy marginals table
    u_grid = [0.01, 0.1, 0.25, 0.5, 0.75, 0.9, 0.99]
    mu_t, sig_t = 0.02, 0.085
    tmean_t = 1.0 + mu_t
    s2_t = math.log(1.0 + (sig_t ** 2) / (tmean_t ** 2))
    s_t = math.sqrt(s2_t)
    m_t = math.log(tmean_t) - 0.5 * s2_t
    a_t = sig_t * math.sqrt(6.0)
    dists_scipy = {
        "u": u_grid,
        "mu": mu_t,
        "sigma": sig_t,
        "truncnorm": [float(scipy_stats.truncnorm.ppf(u, -3.0, 3.0, loc=mu_t, scale=sig_t)) for u in u_grid],
        "lognorm": [float(scipy_stats.lognorm.ppf(u, s=s_t, scale=math.exp(m_t)) - 1.0) for u in u_grid],
        "triangular": [float(scipy_stats.triang.ppf(u, 0.5, loc=mu_t - a_t, scale=2.0 * a_t)) for u in u_grid],
    }

    SIGMAS_PY = [0.085, 0.042, 0.048, 0.038]
    L_base = np.linalg.cholesky(CORR_PRESETS_PY["base"])

    def sim_py_wp6(dist_name, sampling_name, corr_name="base", n_sim_v=2000, seed_v=987654):
        rng_s = create_rng(seed_v)
        L_m = np.linalg.cholesky(CORR_PRESETS_PY[corr_name])
        lhs_z = None
        if sampling_name == "lhs":
            lhs_z = [[0.0] * n_sim_v for _ in range(4)]
            for d in range(4):
                perm = list(range(n_sim_v))
                for i in range(n_sim_v - 1, 0, -1):
                    j = math.floor(rng_s() * (i + 1))
                    perm[i], perm[j] = perm[j], perm[i]
                for i in range(n_sim_v):
                    u_s = clamp_p((perm[i] + rng_s()) / n_sim_v)
                    lhs_z[d][i] = norm_inv_py(u_s)
        eb_vals = []
        beat_c = 0
        for i in range(n_sim_v):
            z_in = [lhs_z[d][i] for d in range(4)] if lhs_z is not None else [rand_norm(rng_s) for _ in range(4)]
            z_c = [sum(L_m[r, c] * z_in[c] for c in range(r + 1)) for r in range(4)]
            shocks = [transform_marginal_py(norm_cdf_py(z_c[d]), dist_name, 0.0, SIGMAS_PY[d]) for d in range(4)]
            eb = eval_scenario(wmt_agg, shocks[0], shocks[1], -0.65, shocks[2], shocks[3], 7.5, 36)["ebitda"]
            eb_vals.append(eb)
            if eb >= wmt_agg["ebitdaBudget"]:
                beat_c += 1
        arr = np.sort(np.asarray(eb_vals, dtype=float))
        mean_v = float(np.mean(arr))
        p05_v = float(np.quantile(arr, 0.05))
        p10_v = float(np.quantile(arr, 0.10))
        p50_v = float(np.quantile(arr, 0.50))
        p90_v = float(np.quantile(arr, 0.90))
        tail_v = float(np.mean(arr[arr <= p05_v]))
        return {
            "mean": mean_v,
            "p05": p05_v,
            "p10": p10_v,
            "p50": p50_v,
            "p90": p90_v,
            "var95": mean_v - p05_v,
            "cvar95": mean_v - tail_v,
            "probBeat": beat_c / n_sim_v,
        }

    exact_combos = {}
    for s_m in ("mc", "lhs"):
        for d_m in ("truncnorm", "lognorm", "triangular"):
            exact_combos[f"{s_m}_{d_m}_base"] = sim_py_wp6(d_m, s_m, "base", 2000, 987654)

    # 200k Gaussian copula reference for base + truncnorm & base + lognorm
    np_rng = np.random.default_rng(42)
    n_big = 200_000
    z_raw = np_rng.standard_normal((n_big, 4))
    z_corr = z_raw @ L_base.T
    u_corr = scipy_stats.norm.cdf(z_corr)
    shocks_tn = np.column_stack([
        scipy_stats.truncnorm.ppf(u_corr[:, d], -3.0, 3.0, loc=0.0, scale=SIGMAS_PY[d])
        for d in range(4)
    ])
    p_m = np.maximum(0.2, 1.0 + shocks_tn[:, 1])
    q_m = np.maximum(0.2, (1.0 + shocks_tn[:, 0]) * np.power(p_m, -0.65))
    eb_v = wmt_agg["revReal"] * q_m * p_m - wmt_agg["cogsReal"] * q_m * (1.0 + shocks_tn[:, 2]) - wmt_agg["opexReal"] * (1.0 + shocks_tn[:, 3])
    se_mean = float(np.std(eb_v, ddof=1) / math.sqrt(2000))
    se_p50 = 1.2533 * se_mean

    # Sensitivity breakeven reference
    w_base = {"dQ": 0.0, "dP": 0.0, "elast": -0.65, "dCogs": 0.0, "dOpex": 0.0, "wacc": 7.5}
    sim0 = eval_scenario(wmt_agg, 0.0, 0.0, -0.65, 0.0, 0.0, 7.5, 36)
    cm_ratio = sim0["cm"] / sim0["rev"]
    be_rev = sim0["opex"] / cm_ratio
    dol_v = sim0["cm"] / sim0["ebitda"]

    mc_out = {
        "distsScipy": dists_scipy,
        "exactCombos": exact_combos,
        "numpy_200k_reference": {
            "mean": float(np.mean(eb_v)),
            "p50": float(np.median(eb_v)),
            "p05": float(np.quantile(eb_v, 0.05)),
            "probBeat": float(np.mean(eb_v >= wmt_agg["ebitdaBudget"])),
            "seMeanAt2000": se_mean,
            "seP50At2000": se_p50,
        },
        "breakeven": {
            "cmRatio": cm_ratio,
            "breakevenRev": be_rev,
            "safetyMarginPct": (sim0["rev"] - be_rev) / sim0["rev"],
            "dol": dol_v,
        },
    }
    (FIXTURES_DIR / "mc_reference.json").write_text(json.dumps(mc_out, indent=2), encoding="utf-8")

    # 6. variance.json (WP3: PVM 3-factor, EBITDA contribution-margin bridge, comparatives)
    sum_qa = sum(r["qty"] for r in wmt_rows)
    sum_qb = sum(r["qtyBgt"] for r in wmt_rows)
    unit_agg = {k: agg_rows(v) for k, v in by_unit.items()}
    pvm_units = {}
    rev_vol = rev_mix = rev_price = cm_vol = cm_mix = cm_price = cm_cost = 0.0
    for uname, ug in unit_agg.items():
        pb = ug["revBudget"] / ug["qtyBgt"]
        pa = ug["revReal"] / ug["qty"]
        mix_a = ug["qty"] / sum_qa
        mix_b = ug["qtyBgt"] / sum_qb
        u_vol = (sum_qa - sum_qb) * mix_b * pb
        u_mix = sum_qa * (mix_a - mix_b) * pb
        u_price = (pa - pb) * ug["qty"]
        cmb = (ug["revBudget"] - ug["cogsBudget"]) / ug["qtyBgt"]
        ca = ug["cogsReal"] / ug["qty"]
        cb = ug["cogsBudget"] / ug["qtyBgt"]
        u_cm_vol = (sum_qa - sum_qb) * mix_b * cmb
        u_cm_mix = sum_qa * (mix_a - mix_b) * cmb
        u_cm_cost = -(ca - cb) * ug["qty"]
        rev_vol += u_vol
        rev_mix += u_mix
        rev_price += u_price
        cm_vol += u_cm_vol
        cm_mix += u_cm_mix
        cm_price += u_price
        cm_cost += u_cm_cost
        pvm_units[uname] = {"vol": u_vol, "mix": u_mix, "price": u_price}
    d_opex = -(wmt_agg["opexReal"] - wmt_agg["opexBudget"])

    mo_agg = {k: agg_rows(v) for k, v in sorted(by_month.items())}
    fy26_yms = [k for k in sorted(mo_agg.keys()) if k >= "2025-02"]
    fy25_yms = [k for k in sorted(mo_agg.keys()) if "2024-02" <= k <= "2025-01"]
    fy26_q4_yms = [k for k in sorted(mo_agg.keys()) if k >= "2025-11"]
    fy25_q4_yms = [k for k in sorted(mo_agg.keys()) if "2024-11" <= k <= "2025-01"]
    rev_26_01 = mo_agg["2026-01"]["revReal"]
    rev_25_12 = mo_agg["2025-12"]["revReal"]
    rev_25_01 = mo_agg["2025-01"]["revReal"]
    ytd_rev_26 = sum(mo_agg[k]["revReal"] for k in fy26_yms)
    ytd_rev_25 = sum(mo_agg[k]["revReal"] for k in fy25_yms)
    qtd_rev_26 = sum(mo_agg[k]["revReal"] for k in fy26_q4_yms)
    qtd_rev_25 = sum(mo_agg[k]["revReal"] for k in fy25_q4_yms)

    var_out = {
        "revVol": rev_vol,
        "revMix": rev_mix,
        "revPrice": rev_price,
        "cmVol": cm_vol,
        "cmMix": cm_mix,
        "cmPrice": cm_price,
        "cmCost": cm_cost,
        "dOpex": d_opex,
        "pvmByUnit": pvm_units,
        "comparativesFiscalDefaultRev": {
            "refYm": "2026-01",
            "mes": rev_26_01,
            "momPct": (rev_26_01 - rev_25_12) / rev_25_12,
            "yoyPct": (rev_26_01 - rev_25_01) / rev_25_01,
            "qtd": qtd_rev_26,
            "qtdYoyPct": (qtd_rev_26 - qtd_rev_25) / qtd_rev_25,
            "ytd": ytd_rev_26,
            "ytdYoyPct": (ytd_rev_26 - ytd_rev_25) / ytd_rev_25,
            "ltm": ytd_rev_26,
            "ltmYoyPct": (ytd_rev_26 - ytd_rev_25) / ytd_rev_25,
        },
    }
    (FIXTURES_DIR / "variance.json").write_text(json.dumps(var_out, indent=2), encoding="utf-8")

    # 7. forecast.json (WP4: statsmodels HW, seasonal_decompose, backtest, bootstrap, anomalies)
    def sm_hw_bundle(series_vals):
        y = np.asarray(series_vals, dtype=float)
        L = 12
        l0 = float(np.mean(y[:L]))
        b0 = float((np.mean(y[L : 2 * L]) - l0) / L)
        out = {}
        for seas in ("add", "mul"):
            s0 = (y[:L] - l0) if seas == "add" else (y[:L] / l0)
            m = ExponentialSmoothing(
                y,
                trend="add",
                seasonal=seas,
                seasonal_periods=L,
                initialization_method="known",
                initial_level=l0,
                initial_trend=b0,
                initial_seasonal=s0,
            )
            r_fixed = m.fit(smoothing_level=0.3, smoothing_trend=0.1, smoothing_seasonal=0.2, optimized=False)
            r_opt = m.fit(optimized=True)
            fc12 = r_fixed.forecast(12).tolist()
            l_t = float(r_fixed.level[-1])
            b_t = float(r_fixed.trend[-1])
            s_hist = r_fixed.season
            if seas == "add":
                fc_tb = [float(l_t + h * b_t + s_hist[-12 + ((h - 1) % 12)]) for h in range(1, 13)]
            else:
                fc_tb = [float((l_t + h * b_t) * s_hist[-12 + ((h - 1) % 12)]) for h in range(1, 13)]
            for i in range(11):
                assert abs(fc_tb[i] - fc12[i]) <= 1e-6 * max(1.0, abs(fc12[i])), f"HW textbook mismatch h={i+1}"
            out[seas] = {
                "fixedFitted": r_fixed.fittedvalues.tolist(),
                "fixedForecast12": fc12,
                "fixedForecastTextbook12": fc_tb,
                "fixedSse": float(r_fixed.sse),
                "optSse": float(r_opt.sse),
            }
        return out

    synth_rng = np.random.default_rng(7)
    t_idx = np.arange(36)
    synth_series = (1000.0 + 18.0 * t_idx + 120.0 * np.sin(2.0 * np.pi * t_idx / 12.0) + synth_rng.normal(0.0, 15.0, 36)).tolist()

    dec_rev = seasonal_decompose(mo_rev, model="additive", period=12, extrapolate_trend="freq")
    dec_resid = dec_rev.resid.tolist()

    # Exact backtest at fixed params (0.3, 0.1, 0.2) for moRev
    def hw_fixed_py(y_list, seas, h_out, a=0.3, b_p=0.1, g=0.2):
        L = 12
        l = sum(y_list[:L]) / L
        b = (sum(y_list[L : 2 * L]) / L - l) / L
        s = [(y_list[i] - l) if seas == "add" else (y_list[i] / l) for i in range(L)]
        fitted = []
        n_y = len(y_list)
        for ti in range(n_y):
            sp = s[ti % L]
            lp, bp = l, b
            fitted.append((lp + bp) * sp if seas == "mul" else lp + bp + sp)
            l = (a * (y_list[ti] / sp) + (1 - a) * (lp + bp)) if seas == "mul" else (a * (y_list[ti] - sp) + (1 - a) * (lp + bp))
            b = b_p * (l - lp) + (1 - b_p) * bp
            s[ti % L] = (g * (y_list[ti] / (lp + bp)) + (1 - g) * sp) if seas == "mul" else (g * (y_list[ti] - lp - bp) + (1 - g) * sp)
        fc = [((l + hh * b) * s[(n_y + hh - 1) % L]) if seas == "mul" else (l + hh * b + s[(n_y + hh - 1) % L]) for hh in range(1, h_out + 1)]
        return fitted, fc, [y_list[i] - fitted[i] for i in range(n_y)], l, b, s

    bt_err = {k: {"ape": [], "smape": [], "mase": []} for k in ("hw_add", "hw_mul", "snaive", "naive", "ma3")}
    mo_list = mo_rev.tolist()
    for t0 in range(24, len(mo_list) - 3 + 1):
        y_tr = mo_list[:t0]
        act = mo_list[t0 : t0 + 3]
        sc = max(1e-9, sum(abs(y_tr[ti] - y_tr[ti - 12]) for ti in range(12, t0)) / (t0 - 12))
        preds = {
            "hw_add": hw_fixed_py(y_tr, "add", 3)[1],
            "hw_mul": hw_fixed_py(y_tr, "mul", 3)[1],
            "snaive": [y_tr[t0 - 12 + hh] for hh in range(3)],
            "naive": [y_tr[-1]] * 3,
            "ma3": [sum(y_tr[-3:]) / 3.0] * 3,
        }
        for mid, pr in preds.items():
            for hi in range(3):
                e = abs(act[hi] - pr[hi])
                bt_err[mid]["ape"].append(e / max(1e-9, abs(act[hi])))
                bt_err[mid]["smape"].append(2 * e / max(1e-9, abs(act[hi]) + abs(pr[hi])))
                bt_err[mid]["mase"].append(e / sc)
    bt_summary = {k: {"mape": float(np.mean(v["ape"])), "smape": float(np.mean(v["smape"])), "mase": float(np.mean(v["mase"]))} for k, v in bt_err.items()}

    # Bootstrap exact replication in Python (B=500, bootSeed=20261211, additive fixed 0.3/0.1/0.2)
    _, _, resids_add, l_end, b_end, s_end = hw_fixed_py(mo_list, "add", 12)
    boot_rng = create_rng(20261211)
    B_boot = 500
    traj = [[] for _ in range(12)]
    for _ in range(B_boot):
        cl, cb, cs = l_end, b_end, list(s_end)
        for h in range(12):
            idx = (len(mo_list) + h) % 12
            sp = cs[idx]
            lp, bp = cl, cb
            yhat = lp + bp + sp
            ystar = yhat + resids_add[math.floor(boot_rng() * len(mo_list))]
            traj[h].append(ystar)
            cl = 0.3 * (ystar - sp) + 0.7 * (lp + bp)
            cb = 0.1 * (cl - lp) + 0.9 * bp
            cs[idx] = 0.2 * (ystar - lp - bp) + 0.8 * sp
    boot_lo = [float(np.quantile(traj[h], 0.025)) for h in range(12)]
    boot_up = [float(np.quantile(traj[h], 0.975)) for h in range(12)]

    # Anomalies on dec_resid: Z-MAD (no floor), IQR, GESD
    r_arr = np.asarray(dec_resid, dtype=float)
    r_med = float(np.median(r_arr))
    r_mad = float(np.median(np.abs(r_arr - r_med)))
    z_dec = ((r_arr - r_med) / (1.4826 * r_mad)).tolist()
    q1_r, q3_r = float(np.quantile(r_arr, 0.25)), float(np.quantile(r_arr, 0.75))
    iqr_r = q3_r - q1_r
    iqr_flags_py = ((r_arr < q1_r - 1.5 * iqr_r) | (r_arr > q3_r + 1.5 * iqr_r)).tolist()

    def gesd_py(vals, alpha=0.05):
        n_g = len(vals)
        max_r = max(1, math.floor(0.1 * n_g))
        work = list(enumerate(vals))
        steps = []
        for i in range(1, max_r + 1):
            m = len(work)
            mean_v = sum(v for _, v in work) / m
            sd_v = math.sqrt(sum((v - mean_v) ** 2 for _, v in work) / max(1, m - 1))
            if sd_v <= 0:
                break
            best_p, max_ratio = max(enumerate(work), key=lambda kv: abs(kv[1][1] - mean_v) / sd_v)
            df = n_g - i - 1
            p = 1.0 - alpha / (2.0 * (n_g - i + 1))
            tc = float(scipy_stats.t.ppf(p, df))
            lam = ((n_g - i) * tc) / math.sqrt((df + tc * tc) * (n_g - i + 1))
            orig_i, _ = work.pop(best_p)
            steps.append((orig_i, abs(max_ratio[1] - mean_v) / sd_v, lam))
        k_out = 0
        for idx_s, (_, r_s, lam_s) in enumerate(steps):
            if r_s > lam_s:
                k_out = idx_s + 1
        flags = [False] * n_g
        for oi, _, _ in steps[:k_out]:
            flags[oi] = True
        return flags, [s[1] for s in steps], [s[2] for s in steps]

    esd_test_vec = [0.2, 0.1, -0.3, 0.4, -0.2, 0.0, 0.3, -0.1, 0.2, -0.4, 0.1, 0.0, 9.5, -0.1, 0.2, 0.3, -8.2, 0.1, -0.2, 0.0]
    esd_flags_v, esd_rs, esd_lams = gesd_py(esd_test_vec, 0.05)

    fc_out = {
        "moRev": mo_list,
        "synth": synth_series,
        "hwMoRev": sm_hw_bundle(mo_list),
        "hwSynth": sm_hw_bundle(synth_series),
        "decomposeMoRev": {
            "trend": dec_rev.trend.tolist(),
            "seasonal": dec_rev.seasonal.tolist(),
            "resid": dec_resid,
        },
        "backtestFixed": bt_summary,
        "bootstrapFixed": {"lo": boot_lo, "up": boot_up},
        "anomalies": {
            "zmadDec": z_dec,
            "iqrDec": iqr_flags_py,
            "esdTestVec": esd_test_vec,
            "esdFlags": esd_flags_v,
            "esdR": esd_rs,
            "esdLambda": esd_lams,
        },
    }
    (FIXTURES_DIR / "forecast.json").write_text(json.dumps(fc_out, indent=2), encoding="utf-8")

    # ── WP5 OLS + CORRELATION P-VALUES (statsmodels + scipy) ──────────────
    import statsmodels.api as sm
    from statsmodels.stats.stattools import durbin_watson, jarque_bera
    from statsmodels.stats.diagnostic import het_breuschpagan

    mo_aggs_sorted = [gen_out["WALMART_WMT_20261121"]["byMonth"][k] for k in months_sorted]
    mo_qty = [m["qty"] for m in mo_aggs_sorted]
    mo_price = [m["avgPrice"] for m in mo_aggs_sorted]
    mo_disc = [(m["discountAmt"] / m["revGross"] if m["revGross"] > 0 else 0.0) for m in mo_aggs_sorted]
    mo_mkt = [m["mktSpend"] for m in mo_aggs_sorted]
    mo_rev_v = [m["revReal"] for m in mo_aggs_sorted]
    mo_ebitda_v = [m["ebitdaReal"] for m in mo_aggs_sorted]

    def ols_bundle(y_arr, x_cols):
        y_np = np.asarray(y_arr, dtype=float)
        X_mat = sm.add_constant(np.column_stack(x_cols) if len(x_cols) > 1 else np.asarray(x_cols[0], dtype=float))
        mod = sm.OLS(y_np, X_mat).fit()
        ci_arr = mod.conf_int(alpha=0.05)
        dw = float(durbin_watson(mod.resid))
        bp_lm, bp_p, _, _ = het_breuschpagan(mod.resid, X_mat)
        jb_s, jb_p, jb_skew, jb_kurt = jarque_bera(mod.resid)
        cooks_d, _ = mod.get_influence().cooks_distance
        return {
            "n": int(len(y_np)),
            "k": int(X_mat.shape[1]),
            "params": mod.params.tolist(),
            "bse": mod.bse.tolist(),
            "tvalues": mod.tvalues.tolist(),
            "pvalues": mod.pvalues.tolist(),
            "confInt": ci_arr.tolist(),
            "r2": float(mod.rsquared),
            "r2Adj": float(mod.rsquared_adj),
            "fvalue": float(mod.fvalue),
            "fpvalue": float(mod.f_pvalue),
            "rmse": float(np.sqrt(mod.mse_resid)),
            "fitted": mod.fittedvalues.tolist(),
            "resid": mod.resid.tolist(),
            "durbinWatson": dw,
            "bpLm": float(bp_lm),
            "bpPval": float(bp_p),
            "jbStat": float(jb_s),
            "jbPval": float(jb_p),
            "cooksD": cooks_d.tolist(),
        }

    vecs = [mo_qty, mo_price, mo_disc, mo_mkt, mo_rev_v, mo_ebitda_v]
    corr_r = []
    corr_p = []
    for r_i in range(len(vecs)):
        rr = []
        rp = []
        for c_i in range(len(vecs)):
            r_val, p_val = scipy_stats.pearsonr(vecs[r_i], vecs[c_i])
            rr.append(float(r_val))
            rp.append(0.0 if abs(r_val) >= 0.9999999999 else float(p_val))
        corr_r.append(rr)
        corr_p.append(rp)

    ols_out = {
        "xLabels": months_sorted,
        "vectors": {"qty": mo_qty, "price": mo_price, "disc": mo_disc, "mkt": mo_mkt, "rev": mo_rev_v, "ebitda": mo_ebitda_v},
        "simple": ols_bundle(mo_ebitda_v, [mo_rev_v]),
        "multi": ols_bundle(mo_ebitda_v, [mo_qty, mo_price, mo_mkt]),
        "corrR": corr_r,
        "corrP": corr_p,
    }
    (FIXTURES_DIR / "ols.json").write_text(json.dumps(ols_out, indent=2), encoding="utf-8")

    # ── WP7 VALUATION, WORKING CAPITAL & DUPONT ────────────────────────────
    def wc_slice_py(mo_list_s):
        s_ar = sum(m["arBal"] for m in mo_list_s)
        s_inv = sum(m["invBal"] for m in mo_list_s)
        s_ap = sum(m["apBal"] for m in mo_list_s)
        s_rev = sum(m["revReal"] for m in mo_list_s)
        s_cogs = sum(m["cogsReal"] for m in mo_list_s)
        dso_v = (s_ar / s_rev) * 30.0 if s_rev > 0 else 0.0
        dio_v = (s_inv / s_cogs) * 30.0 if s_cogs > 0 else 0.0
        dpo_v = (s_ap / s_cogs) * 30.0 if s_cogs > 0 else 0.0
        n_m = len(mo_list_s)
        return {
            "dso": dso_v,
            "dio": dio_v,
            "dpo": dpo_v,
            "ccc": dso_v + dio_v - dpo_v,
            "avgAr": s_ar / n_m,
            "avgInv": s_inv / n_m,
            "avgAp": s_ap / n_m,
        }

    def wc_py(rows_s):
        bm = {}
        for r in rows_s:
            bm.setdefault(r["ym"], []).append(r)
        mo_s = [agg_rows(bm[k]) for k in sorted(bm.keys())]
        full = wc_slice_py(mo_s)
        prior_v = None
        delta_v = None
        if len(mo_s) >= 24:
            cur12 = wc_slice_py(mo_s[-12:])
            prev12 = wc_slice_py(mo_s[-24:-12])
            prior_v = prev12
            delta_v = {
                "dso": cur12["dso"] - prev12["dso"],
                "dio": cur12["dio"] - prev12["dio"],
                "dpo": cur12["dpo"] - prev12["dpo"],
                "ccc": cur12["ccc"] - prev12["ccc"],
            }
        return {**full, "prior": prior_v, "delta": delta_v, "nMonths": len(mo_s)}

    def dcf_py(agg_s, n_m, wacc_pct=7.5, tax_pct=24.0, capex_pct=2.6, da_pct=2.2, g5_pct=4.0, g_term_pct=2.0, nwc_days=0.0):
        w_d, t_r, c_p, da_p, g5_d, gt_d = wacc_pct / 100.0, tax_pct / 100.0, capex_pct / 100.0, da_pct / 100.0, g5_pct / 100.0, g_term_pct / 100.0
        if gt_d >= w_d or w_d <= 0:
            return {"invalid": True}
        ann_rev = agg_s["revReal"] * (12.0 / n_m)
        marg = agg_s["ebitdaReal"] / agg_s["revReal"]
        rev_prev = ann_rev
        years_v = []
        sum_pv = 0.0
        for yr_t in range(1, 6):
            rv = ann_rev * ((1.0 + g5_d) ** yr_t)
            eb = rv * marg
            da_v = da_p * rv
            ebit_v = eb - da_v
            nop = ebit_v * (1.0 - t_r) if ebit_v > 0 else ebit_v
            dnwc = (nwc_days / 365.0) * (rv - rev_prev)
            fcf_v = nop + da_v - c_p * rv - dnwc
            pv_v = fcf_v / ((1.0 + w_d) ** yr_t)
            years_v.append({"year": yr_t, "rev": rv, "ebitda": eb, "ebit": ebit_v, "nopat": nop, "deltaNwc": dnwc, "fcf": fcf_v, "pv": pv_v})
            sum_pv += pv_v
            rev_prev = rv
        tv_v = years_v[-1]["fcf"] * (1.0 + gt_d) / (w_d - gt_d)
        pv_tv_v = tv_v / ((1.0 + w_d) ** 5)
        ev_v = sum_pv + pv_tv_v
        return {"invalid": False, "years": years_v, "sumPvFcf": sum_pv, "tv": tv_v, "pvTv": pv_tv_v, "ev": ev_v, "tvShare": pv_tv_v / ev_v}

    def dupont_py(agg_s, n_m, wc_d):
        rev_a = agg_s["revReal"] * (12.0 / n_m)
        eb_a = agg_s["ebitdaReal"] * (12.0 / n_m)
        da_v = DUPONT_PARAMS_PY["daPct"] * rev_a
        int_v = DUPONT_PARAMS_PY["interestPct"] * rev_a
        pre_t = eb_a - da_v - int_v
        ni_v = pre_t * (1.0 - DUPONT_PARAMS_PY["taxRate"]) if pre_t > 0 else pre_t
        assets_v = rev_a * (DUPONT_PARAMS_PY["fixedAssetsToRev"] + DUPONT_PARAMS_PY["cashToRev"]) + wc_d["avgAr"] + wc_d["avgInv"]
        liab_v = wc_d["avgAp"] + DUPONT_PARAMS_PY["debtToRev"] * rev_a
        eq_v = assets_v - liab_v
        nm = ni_v / rev_a
        at = rev_a / assets_v
        em = assets_v / eq_v
        return {"ni": ni_v, "assets": assets_v, "liabilities": liab_v, "equity": eq_v, "netMargin": nm, "assetTurnover": at, "equityMultiplier": em, "roe": nm * at * em, "roeDirect": ni_v / eq_v}

    wc_full_py = wc_py(wmt_rows)
    dcf_full_py = dcf_py(wmt_agg, 36, nwc_days=wc_full_py["ccc"])
    dp_full_py = dupont_py(wmt_agg, 36, wc_full_py)

    fy25_rows = [r for r in wmt_rows if r["year"] == "FY2025"]
    fy25_agg = agg_rows(fy25_rows)
    wc_fy25_py = wc_py(fy25_rows)
    dcf_fy25_py = dcf_py(fy25_agg, 12, nwc_days=wc_fy25_py["ccc"])
    dp_fy25_py = dupont_py(fy25_agg, 12, wc_fy25_py)

    val_out = {
        "full": {"wc": wc_full_py, "dcf": dcf_full_py, "dupont": dp_full_py},
        "fy25": {"wc": wc_fy25_py, "dcf": dcf_fy25_py, "dupont": dp_fy25_py},
        "invalidDcf": dcf_py(wmt_agg, 36, wacc_pct=6.0, g_term_pct=6.0),
    }
    (FIXTURES_DIR / "valuation.json").write_text(json.dumps(val_out, indent=2), encoding="utf-8")

    # ── UI-EXPECTED (Python port of format.js for WMT seed 20261121 default view) ──
    def fmt_money_py(v, compact=False):
        if not math.isfinite(v):
            return "$0"
        sign = "-" if v < 0 else ""
        ab = abs(v)
        if compact:
            if ab >= 1e9:
                return f"{sign}${ab / 1e9:.2f}B"
            if ab >= 1e6:
                return f"{sign}${ab / 1e6:.2f}M"
            if ab >= 1e3:
                return f"{sign}${ab / 1e3:.1f}k"
        return f"{sign}${int(math.floor(ab + 0.5)):,}"

    def fmt_pct_py(v, plus=False):
        if not math.isfinite(v):
            return "0.0%"
        p = f"{v * 100:.1f}%"
        return ("+" + p) if (plus and v > 0) else p

    def fmt_num_py(v):
        if not math.isfinite(v):
            return "0"
        if abs(v) >= 1e9:
            return f"{v / 1e9:.2f}B"
        if abs(v) >= 1e6:
            return f"{v / 1e6:.2f}M"
        return f"{int(math.floor(v + 0.5)):,}"

    ui_expected = {
        "kpiRevVal": fmt_money_py(wmt_agg["revReal"], True),
        "kpiEbitdaVal": fmt_money_py(wmt_agg["ebitdaReal"], True),
        "kpiFcfVal": fmt_money_py(wmt_agg["fcfReal"], True),
        "kpiAttVal": fmt_pct_py(wmt_agg["attainment"], False),
        "kpiQtyVal": fmt_num_py(wmt_agg["qty"]),
        "wcDsoText": f"{wc_full_py['dso']:.1f} d",
        "wcCccText": f"{wc_full_py['ccc']:.1f} d",
        "dcfEvCompact": fmt_money_py(dcf_full_py["ev"], True),
    }
    (FIXTURES_DIR / "ui-expected.json").write_text(json.dumps(ui_expected, indent=2), encoding="utf-8")
    print("Python reference fixtures written cleanly to", FIXTURES_DIR)


if __name__ == "__main__":
    main()
