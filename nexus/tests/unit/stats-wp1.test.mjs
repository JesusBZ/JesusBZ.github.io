import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  betaInc,
  chi2Cdf,
  fCdf,
  gammaP,
  lnGamma,
  normCdf,
  normInv,
  tCdf,
  tInv
} from '../../src/calc/stats/distributions.js';
import { cholesky, invert, matMul, transpose } from '../../src/calc/stats/matrix.js';
import { quantile, quantileSorted } from '../../src/calc/stats/quantile.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const statsFix = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'stats.json'), 'utf8')
);
const dist = statsFix.distributions;

test('statistical CDFs and inverses match scipy reference within exact tolerances', () => {
  // lnGamma reflection & gammaP edge cases
  assert.ok(Math.abs(Math.exp(lnGamma(0.5)) - Math.sqrt(Math.PI)) < 1e-12);
  assert.ok(Number.isNaN(gammaP(0, 1)));
  assert.equal(gammaP(2, 0), 0);
  assert.equal(betaInc(2, 2, 0), 0);
  assert.equal(betaInc(2, 2, 1), 1);

  for (const [x, expected] of dist.normCdf) {
    assert.ok(Math.abs(normCdf(x) - expected) <= 1e-9, `normCdf(${x})`);
  }
  assert.equal(normCdf(Infinity), 1);
  assert.equal(normCdf(-Infinity), 0);

  for (const [p, expected] of dist.normInv) {
    assert.ok(Math.abs(normInv(p) - expected) <= 1e-8, `normInv(${p})`);
  }
  assert.equal(normInv(0), -Infinity);
  assert.equal(normInv(1), Infinity);

  for (const [dfStr, cases] of Object.entries(dist.tCdf)) {
    const df = Number(dfStr);
    for (const [tVal, expected] of cases) {
      assert.ok(Math.abs(tCdf(tVal, df) - expected) <= 1e-9, `tCdf(${tVal}, ${df})`);
    }
    for (const [p, expected] of dist.tInv[dfStr]) {
      assert.ok(Math.abs(tInv(p, df) - expected) <= 1e-6, `tInv(${p}, ${df})`);
    }
  }
  assert.equal(tCdf(Infinity, 10), 1);
  assert.equal(tCdf(-Infinity, 10), 0);
  assert.equal(tInv(0, 10), -Infinity);
  assert.equal(tInv(1, 10), Infinity);
  assert.equal(tInv(0.5, 10), 0);

  for (const [kStr, cases] of Object.entries(dist.chi2Cdf)) {
    const k = Number(kStr);
    for (const [x, expected] of cases) {
      assert.ok(Math.abs(chi2Cdf(x, k) - expected) <= 1e-9, `chi2Cdf(${x}, ${k})`);
    }
  }

  for (const [x, d1, d2, expected] of dist.fCdf) {
    assert.ok(Math.abs(fCdf(x, d1, d2) - expected) <= 1e-9, `fCdf(${x}, ${d1}, ${d2})`);
  }
});

test('matrix operations (cholesky, invert, transpose, matMul) and quantile type 7 work cleanly', () => {
  const L = cholesky(dist.spd);
  for (let i = 0; i < 4; i += 1) {
    for (let j = 0; j < 4; j += 1) {
      assert.ok(Math.abs(L[i][j] - dist.spdCholesky[i][j]) <= 1e-12);
    }
  }
  const recon = matMul(L, transpose(L));
  for (let i = 0; i < 4; i += 1) {
    for (let j = 0; j < 4; j += 1) {
      assert.ok(Math.abs(recon[i][j] - dist.spd[i][j]) <= 1e-12);
    }
  }

  const inv = invert(dist.spd);
  for (let i = 0; i < 4; i += 1) {
    for (let j = 0; j < 4; j += 1) {
      assert.ok(Math.abs(inv[i][j] - dist.spdInv[i][j]) <= 1e-11);
    }
  }

  assert.throws(() => cholesky([[1, 2], [2, 1]]), /Matriz no definida positiva/);
  assert.throws(() => cholesky([[1, 0]]), /cuadrada/);
  assert.throws(() => invert([[1, 2], [2, 4]]), /singular/);
  assert.deepEqual(transpose([]), []);

  assert.equal(quantile([], 0.5), 0);
  assert.equal(quantileSorted([10, 20, 30, 40], 0), 10);
  assert.equal(quantileSorted([10, 20, 30, 40], 1), 40);
  assert.ok(Math.abs(quantile([40, 10, 30, 20], 0.25) - 17.5) < 1e-12);
  assert.ok(Math.abs(quantileSorted([10, 20, 30, 40], 0.9) - 37) < 1e-12);
});
