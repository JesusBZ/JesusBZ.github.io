import { DUPONT_PARAMS } from '../data/datasets-meta.js';
import { t } from '../core/i18n.js';

export function computeDupont(baseAgg, nMonths, wc = {}) {
  const months = Math.max(1, Number(nMonths) || 12);
  const rev = (Number(baseAgg?.revReal) || 0) * (12 / months);
  const ebitda = (Number(baseAgg?.ebitdaReal) || 0) * (12 / months);

  if (rev <= 0) {
    return {
      invalid: true,
      warning: t('dup.revWarn', 'Ingresos anualizados no positivos; DuPont no disponible.')
    };
  }

  const da = DUPONT_PARAMS.daPct * rev;
  const interest = DUPONT_PARAMS.interestPct * rev;
  const preTax = ebitda - da - interest;
  const ni = preTax > 0 ? preTax * (1 - DUPONT_PARAMS.taxRate) : preTax;

  const avgAr = Number(wc?.avgAr) || 0;
  const avgInv = Number(wc?.avgInv) || 0;
  const avgAp = Number(wc?.avgAp) || 0;

  const fixedAssets = rev * DUPONT_PARAMS.fixedAssetsToRev;
  const cash = rev * DUPONT_PARAMS.cashToRev;
  const assets = fixedAssets + cash + avgAr + avgInv;
  const debt = rev * DUPONT_PARAMS.debtToRev;
  const liabilities = avgAp + debt;
  const equity = assets - liabilities;

  if (equity <= 0 || assets <= 0) {
    return {
      invalid: true,
      warning: t('dup.eqWarn', 'Patrimonio o activos no positivos; ROE DuPont no definido.')
    };
  }

  const netMargin = ni / rev;
  const assetTurnover = rev / assets;
  const equityMultiplier = assets / equity;
  const roe = netMargin * assetTurnover * equityMultiplier;
  const roeDirect = ni / equity;

  return {
    invalid: false,
    rev,
    ebitda,
    da,
    interest,
    preTax,
    ni,
    fixedAssets,
    cash,
    avgAr,
    avgInv,
    assets,
    avgAp,
    debt,
    liabilities,
    equity,
    netMargin,
    assetTurnover,
    equityMultiplier,
    roe,
    roeDirect
  };
}
