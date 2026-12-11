export function quantileSorted(sortedArr, p) {
  if (!sortedArr || sortedArr.length === 0) return 0;
  const n = sortedArr.length;
  if (p <= 0) return sortedArr[0];
  if (p >= 1) return sortedArr[n - 1];
  const h = (n - 1) * p;
  const lo = Math.floor(h);
  const frac = h - lo;
  if (lo + 1 >= n) return sortedArr[n - 1];
  return sortedArr[lo] + frac * (sortedArr[lo + 1] - sortedArr[lo]);
}

export function quantile(arr, p) {
  if (!arr || arr.length === 0) return 0;
  const s = Array.from(arr).sort((a, b) => a - b);
  return quantileSorted(s, p);
}
