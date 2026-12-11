import test from 'node:test';
import assert from 'node:assert/strict';

import { getPalette, OKABE_ITO } from '../../src/charts/palette.js';

test('WP1 getPalette supports dark/light themes and colorblind Okabe-Ito palette', () => {
  const darkBrand = getPalette('dark', 'brand');
  const lightBrand = getPalette('light', 'brand');
  const darkCvd = getPalette('dark', 'cvd');
  const lightCvd = getPalette('light', 'cvd');

  assert.equal(darkBrand.isLight, false);
  assert.equal(darkBrand.isCvd, false);
  assert.equal(lightBrand.isLight, true);
  assert.equal(darkCvd.isCvd, true);
  assert.deepEqual(darkCvd.series, OKABE_ITO);
  assert.equal(darkCvd.emerald, '#56B4E9');
  assert.equal(darkCvd.rose, '#ff9e44');
  assert.equal(lightCvd.emerald, '#005a8e');
  assert.equal(lightCvd.rose, '#a84300');
});
