export const DATASETS_META = {
  WALMART_WMT: {
    name: 'Walmart Inc. (NYSE: WMT) · Retail Omnicanal & Supercenters',
    regions: [
      { name: 'Walmart U.S. (Norteamérica)', weight: 0.58 },
      { name: 'México & Centroamérica (Walmex)', weight: 0.19 },
      { name: 'Canadá & Cono Sur', weight: 0.13 },
      { name: 'Mercados Internacionales', weight: 0.10 }
    ],
    segments: [
      { name: 'Supercenters & Hipermercados', weight: 0.54, marginBonus: 0.008 },
      { name: 'Omnicanal Pickup & Delivery', weight: 0.28, marginBonus: 0.015 },
      { name: 'Neighborhood Markets & Express', weight: 0.18, marginBonus: -0.008 }
    ],
    units: [
      { name: 'Grocery & Perecederos', baseQ: 340000, price: 54.5, cogsPct: 0.735, opexPct: 0.168, growth: 0.011, seas: [0.95, 0.94, 0.99, 0.98, 1.01, 1.02, 1.03, 1.04, 1.02, 1.05, 1.16, 1.24] },
      { name: 'Mercancía General & Hogar', baseQ: 145000, price: 68.0, cogsPct: 0.695, opexPct: 0.190, growth: 0.009, seas: [0.86, 0.88, 0.94, 0.95, 0.99, 1.01, 1.00, 1.06, 1.02, 1.08, 1.28, 1.38] },
      { name: 'Salud, Farmacia & Óptica', baseQ: 112000, price: 46.8, cogsPct: 0.685, opexPct: 0.192, growth: 0.014, seas: [1.04, 1.02, 1.01, 0.99, 0.98, 0.98, 0.97, 0.99, 1.01, 1.04, 1.07, 1.11] },
      { name: 'Walmart eCommerce & Pickup', baseQ: 128000, price: 62.4, cogsPct: 0.708, opexPct: 0.185, growth: 0.022, seas: [0.92, 0.93, 0.97, 0.99, 1.03, 1.05, 1.08, 1.06, 1.07, 1.12, 1.29, 1.36] },
      { name: "Sam's Club (Mayorista)", baseQ: 82000, price: 118.5, cogsPct: 0.778, opexPct: 0.126, growth: 0.013, seas: [0.93, 0.94, 0.99, 0.98, 1.02, 1.04, 1.03, 1.04, 1.05, 1.07, 1.18, 1.27] },
      { name: 'Walmart Connect & Marketplace', baseQ: 36000, price: 94.0, cogsPct: 0.340, opexPct: 0.295, growth: 0.026, seas: [0.90, 0.92, 0.98, 1.00, 1.04, 1.06, 1.05, 1.08, 1.10, 1.16, 1.32, 1.40] }
    ]
  },
  RETAIL_CLUB: {
    name: 'Club Mayorista & Membresías (Formato Warehouse Retail)',
    regions: [
      { name: 'Estados Unidos & Puerto Rico', weight: 0.62 },
      { name: 'Canadá & México', weight: 0.20 },
      { name: 'Europa (España / Reino Unido)', weight: 0.10 },
      { name: 'Asia-Pacífico', weight: 0.08 }
    ],
    segments: [
      { name: 'Membresía Ejecutiva (2% Recompensa)', weight: 0.52, marginBonus: 0.012 },
      { name: 'Membresía Comercial / B2B', weight: 0.29, marginBonus: 0.004 },
      { name: 'Membresía Estándar & Digital', weight: 0.19, marginBonus: -0.006 }
    ],
    units: [
      { name: 'Alimentos & Frescos Mayorista', baseQ: 210000, price: 88.0, cogsPct: 0.810, opexPct: 0.102, growth: 0.012, seas: [0.94, 0.95, 0.99, 0.98, 1.01, 1.03, 1.03, 1.04, 1.04, 1.06, 1.17, 1.26] },
      { name: 'Marca Propia (Private Label)', baseQ: 135000, price: 74.5, cogsPct: 0.745, opexPct: 0.112, growth: 0.017, seas: [0.95, 0.96, 1.00, 1.00, 1.02, 1.04, 1.04, 1.05, 1.06, 1.08, 1.18, 1.25] },
      { name: 'Electrónica, Hogar & Línea Blanca', baseQ: 64000, price: 162.0, cogsPct: 0.770, opexPct: 0.118, growth: 0.010, seas: [0.85, 0.88, 0.93, 0.95, 1.00, 1.02, 1.01, 1.05, 1.03, 1.09, 1.31, 1.39] },
      { name: 'Farmacia, Óptica & Bienestar', baseQ: 72000, price: 58.0, cogsPct: 0.710, opexPct: 0.145, growth: 0.015, seas: [1.03, 1.01, 1.00, 0.99, 0.99, 0.98, 0.98, 1.00, 1.02, 1.04, 1.08, 1.12] },
      { name: 'Ingresos por Membresías Anuales', baseQ: 95000, price: 65.0, cogsPct: 0.120, opexPct: 0.220, growth: 0.016, seas: [1.02, 0.98, 1.00, 0.99, 1.00, 1.01, 1.00, 1.01, 1.03, 1.04, 1.06, 1.09] },
      { name: 'E-Commerce & Entrega Directa', baseQ: 58000, price: 112.0, cogsPct: 0.760, opexPct: 0.135, growth: 0.021, seas: [0.91, 0.93, 0.97, 0.99, 1.03, 1.05, 1.06, 1.05, 1.07, 1.12, 1.28, 1.35] }
    ]
  },
  RETAIL_OMNI: {
    name: 'Cadena Retail Especializado, Supermercados & Farmacia',
    regions: [
      { name: 'Región Metropolitana Norte', weight: 0.36 },
      { name: 'Corredor Centro-Occidente', weight: 0.28 },
      { name: 'Región Sur & Costa', weight: 0.21 },
      { name: 'Hub Logístico Omnicanal', weight: 0.15 }
    ],
    segments: [
      { name: 'Tiendas Gran Formato', weight: 0.49, marginBonus: 0.010 },
      { name: 'App Móvil & Quick-Commerce', weight: 0.31, marginBonus: 0.012 },
      { name: 'Tiendas de Proximidad / Express', weight: 0.20, marginBonus: -0.010 }
    ],
    units: [
      { name: 'Supermercado & Despensa', baseQ: 185000, price: 31.5, cogsPct: 0.680, opexPct: 0.195, growth: 0.012, seas: [0.96, 0.95, 1.00, 0.99, 1.02, 1.03, 1.04, 1.04, 1.05, 1.07, 1.14, 1.22] },
      { name: 'Farmacia & Salud Clínica', baseQ: 145000, price: 24.8, cogsPct: 0.610, opexPct: 0.210, growth: 0.014, seas: [1.02, 0.99, 1.00, 0.99, 1.01, 1.03, 1.04, 1.03, 1.05, 1.08, 1.11, 1.18] },
      { name: 'Cuidado Personal & Dermo', baseQ: 118000, price: 21.4, cogsPct: 0.570, opexPct: 0.225, growth: 0.015, seas: [0.91, 0.95, 0.99, 1.01, 1.08, 1.03, 1.01, 1.03, 1.05, 1.09, 1.17, 1.26] },
      { name: 'Delivery & Última Milla', baseQ: 96000, price: 28.5, cogsPct: 0.640, opexPct: 0.215, growth: 0.022, seas: [0.94, 0.95, 0.98, 1.00, 1.05, 1.06, 1.05, 1.06, 1.08, 1.12, 1.24, 1.31] },
      { name: 'Hogar & Electrodomésticos', baseQ: 62000, price: 48.0, cogsPct: 0.665, opexPct: 0.205, growth: 0.009, seas: [0.89, 0.91, 0.96, 0.98, 1.02, 1.03, 1.02, 1.04, 1.05, 1.08, 1.22, 1.29] },
      { name: 'Marcas Propias Exclusivas', baseQ: 74000, price: 25.6, cogsPct: 0.520, opexPct: 0.200, growth: 0.019, seas: [0.95, 0.96, 1.00, 1.01, 1.03, 1.05, 1.04, 1.05, 1.08, 1.10, 1.16, 1.23] }
    ]
  }
};

export const BALANCE_PARAMS = {
  'Grocery & Perecederos': { dso: 3, dio: 38, dpo: 42 },
  'Mercancía General & Hogar': { dso: 5, dio: 75, dpo: 55 },
  'Salud, Farmacia & Óptica': { dso: 9, dio: 45, dpo: 40 },
  'Walmart eCommerce & Pickup': { dso: 4, dio: 30, dpo: 38 },
  "Sam's Club (Mayorista)": { dso: 3, dio: 32, dpo: 30 },
  'Walmart Connect & Marketplace': { dso: 35, dio: 2, dpo: 20 }
};

export const DEFAULT_BALANCE_PARAMS = { dso: 6, dio: 40, dpo: 40 };

export const DUPONT_PARAMS = {
  daPct: 0.022,
  interestPct: 0.004,
  taxRate: 0.24,
  fixedAssetsToRev: 0.38,
  cashToRev: 0.04,
  debtToRev: 0.20
};

export const DEFAULT_REGIONS = DATASETS_META.WALMART_WMT.regions;
export const DEFAULT_SEGMENTS = DATASETS_META.WALMART_WMT.segments;
export const MONTHS_SHORT = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
