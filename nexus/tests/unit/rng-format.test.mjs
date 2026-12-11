import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createRng, randNorm } from '../../src/core/rng.js';
import { csvSafeText, esc, fmtMoney, fmtNum, fmtPct, shortUnitLabel } from '../../src/core/format.js';
import { createInitialState, createStore } from '../../src/core/store.js';
import { debounce, throttle, withPerfMark } from '../../src/core/timing.js';
import { initDeferredAnalytics } from '../../src/core/analytics-deferred.js';
import { DATA_SCHEMA_VERSION, DEFAULT_MC_SEED, DEFAULT_SEED, NEXUS_VERSION } from '../../src/core/version.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rngFixture = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'rng.json'), 'utf8')
);

test('rng matches Python Mulberry32 and Box-Muller reference for multiple seeds including 0', () => {
  for (const seedKey of ['20261121', '987654', '123', '0']) {
    const expected = rngFixture[seedKey];
    const rng1 = createRng(Number(seedKey));
    for (let i = 0; i < 10; i += 1) {
      assert.ok(Math.abs(rng1() - expected.uniform[i]) <= 1e-12, `uniform mismatch seed=${seedKey} i=${i}`);
    }
    const rng2 = createRng(Number(seedKey));
    for (let i = 0; i < 10; i += 1) {
      assert.ok(Math.abs(randNorm(rng2) - expected.normal[i]) <= 1e-12, `normal mismatch seed=${seedKey} i=${i}`);
    }
  }
  const shifted = randNorm(createRng(42), 10, 2);
  assert.ok(Number.isFinite(shifted));
});

test('format helpers handle escaping, money, numbers, percents, unit labels and CSV safety', () => {
  assert.equal(esc(`A&B<"C">'D'`), 'A&amp;B&lt;&quot;C&quot;&gt;&#39;D&#39;');
  assert.equal(esc(null), '');

  assert.equal(fmtMoney(Infinity), '$0');
  assert.equal(fmtMoney(2_724_572_489, true), '$2.72B');
  assert.equal(fmtMoney(-112_847_207, true), '-$112.85M');
  assert.equal(fmtMoney(4_560, true), '$4.6k');
  assert.equal(fmtMoney(1234, false), '$1,234');
  assert.equal(fmtMoney(-520, true), '-$520');

  assert.equal(fmtNum(Infinity), '0');
  assert.equal(fmtNum(1_500_000_000), '1.50B');
  assert.equal(fmtNum(40_970_000), '40.97M');
  assert.equal(fmtNum(842), '842');

  assert.equal(fmtPct(NaN), '0.0%');
  assert.equal(fmtPct(0.1244), '12.4%');
  assert.equal(fmtPct(0.056, true), '+5.6%');
  assert.equal(fmtPct(-0.056, true), '-5.6%');

  assert.equal(shortUnitLabel('Mercancía General & Hogar'), 'Mercancía General');
  assert.equal(shortUnitLabel('A very long custom business unit name indeed'), 'A very long custom b...');
  assert.equal(shortUnitLabel(null), '');

  assert.equal(csvSafeText('=cmd()'), `"'=cmd()"`);
  assert.equal(csvSafeText('+SUM(A1)'), `"'+SUM(A1)"`);
  assert.equal(csvSafeText('Normal "Quoted"'), '"Normal ""Quoted"""');
  assert.equal(csvSafeText(null), '""');
});

test('version constants and store subscriptions behave predictably', () => {
  assert.equal(DATA_SCHEMA_VERSION, 'wmt-param-v2');
  assert.equal(DEFAULT_SEED, 20261121);
  assert.equal(DEFAULT_MC_SEED, 987654);
  assert.ok(NEXUS_VERSION.includes('phase-2'));

  const store = createStore(createInitialState());
  const events = [];
  const unsub = store.subscribe((next, prev, reason) => {
    events.push({ reason, prevSeed: prev.seed, nextSeed: next.seed });
  });

  store.setState((s) => s, 'noop');
  assert.equal(events.length, 0);

  store.patch({ seed: 999 }, 'seed');
  store.patchNested('filters', { year: '2025' }, 'filter');
  assert.equal(store.getState().seed, 999);
  assert.equal(store.getState().filters.year, '2025');
  assert.equal(events.length, 2);

  unsub();
  store.patch({ seed: 1000 }, 'after-unsub');
  assert.equal(events.length, 2);
});

test('timing helpers (debounce, throttle, withPerfMark) work deterministically with mock timers', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  let debCount = 0;
  const deb = debounce((x) => {
    debCount += x;
  }, 100);
  deb(1);
  deb(2);
  t.mock.timers.tick(50);
  assert.equal(debCount, 0);
  t.mock.timers.tick(60);
  assert.equal(debCount, 2);

  deb(5);
  deb.cancel();
  t.mock.timers.tick(200);
  assert.equal(debCount, 2);

  let thrVals = [];
  const thr = throttle((v) => thrVals.push(v), 100);
  t.mock.timers.tick(150);
  thr('a');
  thr('b');
  thr('c');
  assert.deepEqual(thrVals, ['a']);
  t.mock.timers.tick(110);
  assert.deepEqual(thrVals, ['a', 'c']);
  t.mock.timers.tick(120);
  thr('d');
  assert.deepEqual(thrVals, ['a', 'c', 'd']);

  const perf = withPerfMark('unit', () => 42);
  assert.equal(perf.result, 42);
  assert.equal(perf.mark, 'unit');
  assert.ok(perf.durationMs >= 0);
});

test('initDeferredAnalytics defers GA4 loading until first user interaction', () => {
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;

  const listeners = {};
  const appended = [];
  globalThis.window = {
    addEventListener(ev, fn) {
      listeners[ev] = fn;
    },
    removeEventListener(ev) {
      delete listeners[ev];
    }
  };
  globalThis.document = {
    head: {
      appendChild(node) {
        appended.push(node);
      }
    },
    createElement(tag) {
      return { tag, async: false, src: '' };
    }
  };

  try {
    const trigger = initDeferredAnalytics();
    assert.ok(listeners.pointerdown && listeners.keydown && listeners.touchstart && listeners.scroll);
    assert.equal(appended.length, 0);

    listeners.pointerdown();
    assert.equal(appended.length, 1);
    assert.ok(appended[0].src.includes('googletagmanager.com/gtag/js?id=G-9M6MYPFL3M'));
    assert.equal(globalThis.window.dataLayer.length, 2);
    assert.equal(Object.keys(listeners).length, 0);

    // Calling again is idempotent
    trigger();
    assert.equal(appended.length, 1);
  } finally {
    if (prevWin === undefined) delete globalThis.window;
    else globalThis.window = prevWin;
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
  }
});
