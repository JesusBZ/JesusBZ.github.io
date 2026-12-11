export async function readGlobalKpis(page) {
  return page.evaluate(() => {
    const ids = [
      'kpiRevVal', 'kpiRevValSub',
      'kpiEbitdaVal', 'kpiEbitdaValSub',
      'kpiFcfVal', 'kpiFcfValSub',
      'kpiAttVal', 'kpiAttValSub',
      'kpiQtyVal', 'kpiQtyValSub',
      'kpiHealthVal', 'kpiHealthValSub'
    ];
    const out = {};
    for (const id of ids) {
      const el = document.getElementById(id);
      out[id] = el ? el.textContent.replace(/\s+/g, ' ').trim() : null;
    }
    const chips = Array.from(document.querySelectorAll('#activeFilterStrip .nx-chip, #activeFilterStrip button, #activeFilterStrip span'))
      .map((el) => el.textContent.replace(/\s+/g, ' ').trim())
      .filter(Boolean);
    const biRows = Array.from(document.querySelectorAll('#tbBiUnits tr')).map((tr) => ({
      unit: tr.getAttribute('data-unit') || '',
      cells: Array.from(tr.querySelectorAll('td')).map((td) => td.textContent.replace(/\s+/g, ' ').trim())
    }));
    const biFoot = Array.from(document.querySelectorAll('#tfBiUnits tr td, #tfBiUnits tr th'))
      .map((td) => td.textContent.replace(/\s+/g, ' ').trim());
    return { kpis: out, chips, biRows, biFoot };
  });
}

export async function readPnlView(page) {
  return page.evaluate(() => ({
    rows: Array.from(document.querySelectorAll('#tbPnl4Levels tr')).map((tr) => ({
      cls: tr.className,
      cells: Array.from(tr.querySelectorAll('td')).map((td) => td.textContent.replace(/\s+/g, ' ').trim())
    }))
  }));
}

export async function readAnalyticsView(page) {
  return page.evaluate(() => ({
    labModelStats: document.getElementById('labModelStats')?.textContent.replace(/\s+/g, ' ').trim(),
    labOlsFormula: document.getElementById('labOlsFormula')?.textContent.replace(/\s+/g, ' ').trim()
  }));
}

export async function readWhatIfDefault(page) {
  return page.evaluate(() => {
    const ids = [
      'simKpiRev', 'simKpiRevSub',
      'simKpiEbitda', 'simKpiEbitdaSub',
      'simKpiNpv', 'simKpiNpvSub',
      'simKpiVar', 'simKpiVarSub',
      'simKpiProb', 'simKpiProbSub',
      'lblDQ', 'lblDP', 'lblElast', 'lblDCogs', 'lblDOpex', 'lblWacc'
    ];
    const out = {};
    for (const id of ids) {
      out[id] = document.getElementById(id)?.textContent.replace(/\s+/g, ' ').trim() ?? null;
    }
    return out;
  });
}

export async function readWhatIfBullPreset(page) {
  return page.evaluate(() => {
    const ids = [
      'simKpiRev', 'simKpiRevSub', 'simKpiEbitda', 'simKpiEbitdaSub', 'simKpiNpv',
      'lblDQ', 'lblDP', 'lblElast', 'lblDCogs', 'lblDOpex', 'lblWacc'
    ];
    const out = {};
    for (const id of ids) {
      out[id] = document.getElementById(id)?.textContent.replace(/\s+/g, ' ').trim() ?? null;
    }
    return out;
  });
}

export async function readExplorerView(page) {
  return page.evaluate(() => ({
    pivotGroupBy: document.getElementById('pivGroupBy')?.value,
    rows: Array.from(document.querySelectorAll('#tbPivot tr')).map((tr) =>
      Array.from(tr.querySelectorAll('td')).map((td) => td.textContent.replace(/\s+/g, ' ').trim())
    )
  }));
}
