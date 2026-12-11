import { aggregateColumnar, filterIndices, groupByColumnar } from '../data/columnar.js';

export function createTableMemo() {
  let lastTable = null;
  const filterCache = new Map();
  let groupCache = new WeakMap();
  let aggCache = new WeakMap();

  function ensureTable(table) {
    if (table !== lastTable) {
      filterCache.clear();
      groupCache = new WeakMap();
      aggCache = new WeakMap();
      lastTable = table;
    }
  }

  function memoFilter(table, filters = {}, ignoreKey = null) {
    ensureTable(table);
    const key = JSON.stringify([
      filters.year || 'ALL',
      filters.quarter || 'ALL',
      filters.region || 'ALL',
      filters.segment || 'ALL',
      filters.unit || 'ALL',
      ignoreKey || null
    ]);
    if (filterCache.has(key)) {
      return filterCache.get(key);
    }
    const res = filterIndices(table, filters, ignoreKey);
    if (filterCache.size >= 32) {
      const oldestKey = filterCache.keys().next().value;
      filterCache.delete(oldestKey);
    }
    filterCache.set(key, res);
    return res;
  }

  function memoGroup(table, indices, groupKey) {
    ensureTable(table);
    const cacheKeyObj = indices || table;
    let mapForIndices = groupCache.get(cacheKeyObj);
    if (!mapForIndices) {
      mapForIndices = new Map();
      groupCache.set(cacheKeyObj, mapForIndices);
    }
    if (mapForIndices.has(groupKey)) {
      return mapForIndices.get(groupKey);
    }
    const res = groupByColumnar(table, indices, groupKey);
    mapForIndices.set(groupKey, res);
    return res;
  }

  function memoAgg(table, indices) {
    ensureTable(table);
    const cacheKeyObj = indices || table;
    if (aggCache.has(cacheKeyObj)) {
      return aggCache.get(cacheKeyObj);
    }
    const res = aggregateColumnar(table, indices);
    aggCache.set(cacheKeyObj, res);
    return res;
  }

  return { memoFilter, memoGroup, memoAgg };
}
