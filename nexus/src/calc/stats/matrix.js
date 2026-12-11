export function cholesky(A) {
  const n = A.length;
  const L = Array.from({ length: n }, () => new Array(n).fill(0));
  for (let i = 0; i < n; i += 1) {
    if (!A[i] || A[i].length !== n) {
      throw new Error('La matriz debe ser cuadrada');
    }
    for (let j = 0; j <= i; j += 1) {
      let sum = 0;
      for (let k = 0; k < j; k += 1) {
        sum += L[i][k] * L[j][k];
      }
      if (i === j) {
        const diag = A[i][i] - sum;
        if (!(diag > 0)) {
          throw new Error('Matriz no definida positiva');
        }
        L[i][j] = Math.sqrt(diag);
      } else {
        L[i][j] = (A[i][j] - sum) / L[j][j];
      }
    }
  }
  return L;
}

export function invert(A) {
  const n = A.length;
  const aug = Array.from({ length: n }, (_, i) => {
    const row = new Array(2 * n).fill(0);
    for (let j = 0; j < n; j += 1) row[j] = A[i][j];
    row[n + i] = 1;
    return row;
  });

  for (let col = 0; col < n; col += 1) {
    let pivotRow = col;
    let maxAbs = Math.abs(aug[col][col]);
    for (let r = col + 1; r < n; r += 1) {
      const cand = Math.abs(aug[r][col]);
      if (cand > maxAbs) {
        maxAbs = cand;
        pivotRow = r;
      }
    }
    if (maxAbs < 1e-14) {
      throw new Error('Matriz singular o casi singular');
    }
    if (pivotRow !== col) {
      const tmp = aug[col];
      aug[col] = aug[pivotRow];
      aug[pivotRow] = tmp;
    }

    const invPivot = 1 / aug[col][col];
    for (let j = 0; j < 2 * n; j += 1) {
      aug[col][j] *= invPivot;
    }
    for (let r = 0; r < n; r += 1) {
      if (r === col) continue;
      const factor = aug[r][col];
      if (factor === 0) continue;
      for (let j = 0; j < 2 * n; j += 1) {
        aug[r][j] -= factor * aug[col][j];
      }
    }
  }

  return aug.map((row) => row.slice(n));
}

export function transpose(A) {
  if (!A.length) return [];
  const rows = A.length;
  const cols = A[0].length;
  const out = Array.from({ length: cols }, () => new Array(rows));
  for (let i = 0; i < rows; i += 1) {
    for (let j = 0; j < cols; j += 1) {
      out[j][i] = A[i][j];
    }
  }
  return out;
}

export function matMul(A, B) {
  const rA = A.length;
  const cA = rA ? A[0].length : 0;
  const cB = B.length ? B[0].length : 0;
  const out = Array.from({ length: rA }, () => new Array(cB).fill(0));
  for (let i = 0; i < rA; i += 1) {
    for (let k = 0; k < cA; k += 1) {
      const aik = A[i][k];
      for (let j = 0; j < cB; j += 1) {
        out[i][j] += aik * B[k][j];
      }
    }
  }
  return out;
}
