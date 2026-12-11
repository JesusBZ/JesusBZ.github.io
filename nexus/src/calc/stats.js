export function median(arr) {
  if (!arr || arr.length === 0) return 0;
  const s = Array.from(arr).sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : 0.5 * (s[mid - 1] + s[mid]);
}

export function computeZMadSeries(vals) {
  if (!vals || vals.length === 0) return [];
  const med = median(vals);
  const absDevs = vals.map((v) => Math.abs(v - med));
  const mad = median(absDevs);
  const denom = Math.max(1.4826 * mad, Math.abs(med) * 0.04, 1e-6);
  return vals.map((v) => (v - med) / denom);
}

export function pearson(a, b) {
  if (!a || !b || a.length === 0 || a.length !== b.length) return 0;
  const n = a.length;
  let sa = 0;
  let sb = 0;
  for (let i = 0; i < n; i += 1) {
    sa += a[i];
    sb += b[i];
  }
  const ma = sa / n;
  const mb = sb / n;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < n; i += 1) {
    const xa = a[i] - ma;
    const xb = b[i] - mb;
    num += xa * xb;
    da += xa * xa;
    db += xb * xb;
  }
  return (da > 0 && db > 0) ? +(num / Math.sqrt(da * db)).toFixed(2) : 0;
}

export function olsRegression(xReg, yReg) {
  if (!xReg || !yReg || xReg.length === 0 || xReg.length !== yReg.length) {
    return { slope: 0, intercept: 0, rOls: 0, r2: 0, xMin: 0, xMax: 0 };
  }
  const n = xReg.length;
  let sx = 0;
  let sy = 0;
  let xMin = Infinity;
  let xMax = -Infinity;
  for (let i = 0; i < n; i += 1) {
    sx += xReg[i];
    sy += yReg[i];
    if (xReg[i] < xMin) xMin = xReg[i];
    if (xReg[i] > xMax) xMax = xReg[i];
  }
  const mx = sx / n;
  const my = sy / n;
  let covXY = 0;
  let varX = 0;
  for (let i = 0; i < n; i += 1) {
    covXY += (xReg[i] - mx) * (yReg[i] - my);
    varX += (xReg[i] - mx) * (xReg[i] - mx);
  }
  const slope = varX > 0 ? covXY / varX : 0;
  const intercept = my - slope * mx;
  const rOls = pearson(xReg, yReg);
  const r2 = rOls * rOls;
  return { slope, intercept, rOls, r2, xMin, xMax };
}
