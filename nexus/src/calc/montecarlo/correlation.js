import { cholesky } from '../stats/matrix.js';

export const RISK_NAMES = ['dQ', 'dP', 'dCogs', 'dOpex'];
export const RISK_SIGMAS = [0.085, 0.042, 0.048, 0.038];

export const CORR_PRESETS = {
  indep: [
    [1.0, 0.0, 0.0, 0.0],
    [0.0, 1.0, 0.0, 0.0],
    [0.0, 0.0, 1.0, 0.0],
    [0.0, 0.0, 0.0, 1.0]
  ],
  base: [
    [1.0, -0.30, 0.20, 0.15],
    [-0.30, 1.0, 0.25, 0.10],
    [0.20, 0.25, 1.0, 0.45],
    [0.15, 0.10, 0.45, 1.0]
  ],
  stress: [
    [1.0, -0.55, 0.35, 0.30],
    [-0.55, 1.0, 0.55, 0.40],
    [0.35, 0.55, 1.0, 0.70],
    [0.30, 0.40, 0.70, 1.0]
  ]
};

export function getCorrelationMatrix(preset = 'base') {
  return (CORR_PRESETS[preset] || CORR_PRESETS.base).map((r) => r.slice());
}

export function getCorrelationFactor(preset = 'base') {
  return cholesky(getCorrelationMatrix(preset));
}

export function applyCholesky(L, zVec) {
  const n = L.length;
  const out = new Array(n);
  for (let i = 0; i < n; i += 1) {
    let sum = 0;
    const row = L[i];
    for (let k = 0; k <= i; k += 1) {
      sum += row[k] * zVec[k];
    }
    out[i] = sum;
  }
  return out;
}
