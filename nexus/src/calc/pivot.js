import { groupByColumnar } from '../data/columnar.js';

export function computePivot(table, indices, options = {}) {
  const grpKey = options.groupBy || 'unit';
  const q = String(options.search || '').trim().toLowerCase();
  const sortCol = options.sortCol || 'revReal';
  const sortAsc = Boolean(options.sortAsc);

  let groups = groupByColumnar(table, indices, grpKey);
  let totalRev = 0;
  for (let i = 0; i < groups.length; i += 1) totalRev += groups[i].revReal;

  const byRevDesc = groups.slice().sort((a, b) => b.revReal - a.revReal);
  let cum = 0;
  const paretoMap = new Map();
  for (let i = 0; i < byRevDesc.length; i += 1) {
    const g = byRevDesc[i];
    cum += totalRev > 0 ? g.revReal / totalRev : 0;
    paretoMap.set(g.key, cum);
  }

  if (q) {
    groups = groups.filter((g) => String(g.key).toLowerCase().includes(q));
  }

  const dir = sortAsc ? 1 : -1;
  groups.sort((a, b) => {
    if (sortCol === 'key') return String(a.key).localeCompare(String(b.key)) * dir;
    return ((a[sortCol] || 0) - (b[sortCol] || 0)) * dir;
  });

  const rows = groups.map((g) => {
    const share = totalRev > 0 ? g.revReal / totalRev : 0;
    const paretoCum = paretoMap.get(g.key) || 0;
    return {
      ...g,
      share,
      paretoCum,
      isTop80: paretoCum <= 0.805
    };
  });

  return { rows, totalRev };
}
