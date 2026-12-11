import { makeWaterfallOption } from './waterfall.js';

export function buildPvmOption(pvmWaterfall, pal) {
  return makeWaterfallOption(pvmWaterfall, pal, pal.indigo, null);
}
