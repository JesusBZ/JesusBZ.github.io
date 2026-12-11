import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.resolve(__dirname, '..', '.tmp');
const OUT_FILE = path.join(OUT_DIR, 'big_100k.csv');

const UNITS = [
  'Grocery & Perecederos',
  'Mercancía General & Hogar',
  'Salud, Farmacia & Óptica',
  'Walmart eCommerce & Pickup',
  "Sam's Club (Mayorista)",
  'Walmart Connect & Marketplace'
];

const REGIONS = [
  'Walmart U.S. (Norteamérica)',
  'México & Centroamérica (Walmex)',
  'Canadá & Cono Sur',
  'Mercados Internacionales'
];

async function generate() {
  await fs.mkdir(OUT_DIR, { recursive: true });
  const lines = ['Fecha,Unidad,Region,Ingresos_Reales,Presupuesto,Costo_Total,Volumen_Q'];
  let seed = 135792468;
  const nextRand = () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  for (let i = 0; i < 100_000; i += 1) {
    const yr = 2024 + (i % 3);
    const mo = (i % 12) + 1;
    const ym = `${yr}-${mo < 10 ? '0' + mo : mo}`;
    const unit = UNITS[i % UNITS.length];
    const reg = REGIONS[(i >> 2) % REGIONS.length];
    const rev = Math.round(5000 + nextRand() * 45000);
    const bgt = Math.round(rev * (0.92 + nextRand() * 0.16));
    const cost = Math.round(rev * (0.52 + nextRand() * 0.18));
    const qty = Math.max(10, Math.round(rev / (40 + nextRand() * 35)));
    lines.push(`${ym},"${unit}","${reg}",${rev},${bgt},${cost},${qty}`);
  }

  await fs.writeFile(OUT_FILE, lines.join('\n') + '\n', 'utf8');
  console.log(`Generated ${lines.length - 1} rows at ${OUT_FILE}`);
}

generate().catch((err) => {
  console.error(err);
  process.exit(1);
});
