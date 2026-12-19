import test from 'node:test';
import assert from 'node:assert/strict';
import * as skin from '../src/skin.js';
import { layout } from '../src/gestures.js';

// A fake 2D canvas context that records every blurred-shadow request and how many drawing calls were made.
function fakeContext() {
  const stats = { shadowBlurs: [], calls: 0 };
  const grad = { addColorStop() {} };
  const target = {
    createLinearGradient: () => grad,
    createRadialGradient: () => grad,
    measureText: () => ({ width: 10 }),
  };
  const ctx = new Proxy(target, {
    get(t, key) {
      if (key in t) return t[key];
      if (key === 'stats') return stats;
      return (...args) => {
        stats.calls++;
        return undefined;
      };
    },
    set(t, key, value) {
      if (key === 'shadowBlur' && value > 0) stats.shadowBlurs.push(value);
      t[key] = value;
      return true;
    },
  });
  return ctx;
}

// Draw every animated part once, in its most decorated state (lit, highlighted, pressed).
function drawAll(g) {
  const L = layout(1280, 720);
  for (const k of L.mixer.knobs) skin.drawKnob(g, k, 0.7, { style: 'silver', highlight: 'active' });
  for (const f of L.mixer.faders) skin.drawCap(g, (f.x0 + f.x1) / 2, (f.y0 + f.y1) / 2, 30, 26, true, 'hover');
  skin.drawKey(g, L.mixer.curve, 'SMOOTH', { on: true, highlight: 'active' });
  skin.drawKey(g, L.mixer.reverse, 'REVERSE', { on: true, highlight: 'hover' });
  skin.drawMeter(g, L.mixer.meter, [12, 12, 12]);
  for (const d of L.decks) skin.drawStartStop(g, d.play, { on: true, pressed: true, highlight: 'active' });
}

test('full quality draws glows and soft shadows on the animated parts', () => {
  skin.setLite(false);
  const g = fakeContext();
  drawAll(g);
  assert.ok(g.stats.shadowBlurs.length > 30, `${g.stats.shadowBlurs.length} blurred shadows`);
});

test('lite quality draws no blurred shadows at all in the animated parts', () => {
  skin.setLite(true);
  const g = fakeContext();
  drawAll(g);
  skin.setLite(false);
  assert.deepEqual(g.stats.shadowBlurs, []);
  assert.ok(g.stats.calls > 100, 'it still draws everything');
});

test('lite mode still shows highlights (wide faint stroke instead of a glow)', () => {
  skin.setLite(true);
  const g = fakeContext();
  const L = layout(1280, 720);
  const widths = [];
  const proxy = new Proxy(g, {
    set(t, k, v) {
      if (k === 'lineWidth') widths.push(v);
      return Reflect.set(t, k, v);
    },
    get: (t, k) => t[k],
  });
  skin.drawKnob(proxy, L.mixer.knobs[0], 0.5, { highlight: 'hover' });
  skin.setLite(false);
  assert.ok(widths.includes(7), 'a wide halo stroke is drawn');
});

test('the lite flag can be read back', () => {
  skin.setLite(true);
  assert.equal(skin.isLite(), true);
  skin.setLite(false);
  assert.equal(skin.isLite(), false);
});
