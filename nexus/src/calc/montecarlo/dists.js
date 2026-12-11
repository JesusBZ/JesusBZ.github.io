import { normCdf, normInv } from '../stats/distributions.js';

const TRUNC_LO = -3.0;
const TRUNC_HI = 3.0;
const PHI_LO = normCdf(TRUNC_LO);
const PHI_HI = normCdf(TRUNC_HI);
const PHI_SPAN = PHI_HI - PHI_LO;
const SQRT6 = Math.sqrt(6);

export function clampProb(u) {
  return Math.max(1e-12, Math.min(1 - 1e-12, u));
}

export function transformUniformToMarginal(uRaw, dist = 'truncnorm', mu = 0, sigma = 0.05) {
  const u = clampProb(uRaw);
  if (sigma <= 0) return mu;

  if (dist === 'lognorm') {
    const targetMean = Math.max(0.05, 1 + mu);
    const s2 = Math.log(1 + (sigma * sigma) / (targetMean * targetMean));
    const s = Math.sqrt(s2);
    const m = Math.log(targetMean) - 0.5 * s2;
    return Math.exp(m + s * normInv(u)) - 1;
  }

  if (dist === 'triangular') {
    const a = sigma * SQRT6;
    if (u < 0.5) {
      return mu + a * (Math.sqrt(2 * u) - 1);
    }
    return mu + a * (1 - Math.sqrt(2 * (1 - u)));
  }

  // Default: Normal truncated to ±3 sigma around mu
  const uTrunc = clampProb(PHI_LO + u * PHI_SPAN);
  return mu + sigma * normInv(uTrunc);
}

export function sampleMarginalFromNormZ(z, dist = 'truncnorm', mu = 0, sigma = 0.05) {
  return transformUniformToMarginal(normCdf(z), dist, mu, sigma);
}
