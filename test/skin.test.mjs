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

test('the deck display draws every state without throwing and shows the right text', () => {
  const L = layout(1280, 720);
  const drawn = [];
  const g = fakeContext();
  const proxy = new Proxy(g, {
    get(t, k) {
      if (k === 'fillText') return (str) => drawn.push(str);
      return t[k];
    },
  });
  skin.drawDeckDisplay(proxy, L.decks[0].display, { deck: 'A', text: 'My Track', kind: 'idle' });
  skin.drawDeckDisplay(proxy, L.decks[0].display, { deck: 'A', text: 'My Track', kind: 'loaded' });
  skin.drawDeckDisplay(proxy, L.decks[1].display, { deck: 'B', text: "can't load x", kind: 'error' });
  skin.drawDeckDisplay(proxy, L.decks[1].display, { deck: 'B', text: 'loading y…', kind: 'loading' });
  assert.equal(drawn.length, 4);
  assert.match(drawn[0], /^A\s+·\s+My Track$/);
  assert.match(drawn[1], /✓ LOADED/);
  assert.match(drawn[2], /can't load x/);
});

test('a very long track name is cut with an ellipsis instead of overflowing', () => {
  const L = layout(1280, 720);
  const widths = [];
  const g = fakeContext();
  g.measureText = (s) => ({ width: s.length * 8 }); // 8 px per character
  const out = [];
  const proxy = new Proxy(g, {
    get(t, k) {
      if (k === 'measureText') return t.measureText;
      if (k === 'fillText') return (str) => out.push(str);
      return t[k];
    },
  });
  const w = L.decks[0].display.x1 - L.decks[0].display.x0;
  skin.drawDeckDisplay(proxy, L.decks[0].display, { deck: 'A', text: 'x'.repeat(300), kind: 'idle' });
  assert.ok(out[0].endsWith('…'));
  assert.ok(out[0].length * 8 <= w - 16 + 8, `${out[0].length} chars for ${w}px`);
});

test('the crossfader switch draws lit and dark, with and without a highlight, without throwing', () => {
  const g = fakeContext();
  const sw = layout(1280, 720).mixer.xfadeSwitch;
  skin.drawRoundSwitch(g, sw, { on: true });
  skin.drawRoundSwitch(g, sw, { on: false, highlight: 'hover' });
  assert.ok(g.stats.calls > 10);
});

test('formatTime gives m:ss, and the time readout draws remaining, elapsed, low and empty without throwing', () => {
  assert.equal(skin.formatTime(0), '0:00');
  assert.equal(skin.formatTime(65.9), '1:05');
  assert.equal(skin.formatTime(3725), '62:05');
  assert.equal(skin.formatTime(-4), '0:00');
  const g = fakeContext();
  const r = layout(1280, 720).decks[0].time;
  skin.drawTimeReadout(g, r, { time: 100, duration: 300, remaining: true });
  skin.drawTimeReadout(g, r, { time: 100, duration: 300, remaining: false, highlight: 'hover' });
  skin.drawTimeReadout(g, r, { time: 290, duration: 300, remaining: true });
  skin.drawTimeReadout(g, r, { time: 0, duration: 0, remaining: true });
  assert.ok(g.stats.calls > 20);
});

test('the track list shows a tick and a dimmer row for played tracks, an arrow for the loaded one, and a number otherwise', () => {
  const written = [];
  const g = new Proxy(
    { measureText: () => ({ width: 10 }), createLinearGradient: () => ({ addColorStop() {} }), createRadialGradient: () => ({ addColorStop() {} }) },
    {
      get(t, key) {
        if (key in t) return t[key];
        if (key === 'fillText') return (s) => written.push(s);
        return () => undefined;
      },
      set: (t, k, v) => ((t[k] = v), true),
    },
  );
  const L = layout(1280, 720);
  const tracks = ['One', 'Two', 'Three', 'Four'].map((title) => ({ title, folder: '' }));
  skin.drawBrowser(g, 1280, 720, L.browser, {
    deckName: 'A',
    tracks,
    scroll: 0,
    hoverRow: null,
    loadedTitle: 'Two',
    rowState: (t) => (t.title === 'Two' ? 'loaded' : t.title === 'Three' ? 'played' : null),
    mark: () => null,
  });
  assert.ok(written.includes('▶'), 'the loaded track');
  assert.ok(written.includes('✓'), 'the played track');
  assert.ok(written.includes('01') && written.includes('04'), 'the others are numbered');
  assert.ok(!written.includes('03'), 'a played track has a tick instead of its number');
});

test('a played row is a grey band with grey text, the loaded one is green', () => {
  const fills = [];
  const g = new Proxy(
    { measureText: () => ({ width: 10 }), createLinearGradient: () => ({ addColorStop() {} }), createRadialGradient: () => ({ addColorStop() {} }) },
    {
      get(t, key) {
        if (key in t) return t[key];
        return () => undefined;
      },
      set(t, k, v) {
        if (k === 'fillStyle' && typeof v === 'string') fills.push(v);
        t[k] = v;
        return true;
      },
    },
  );
  const L = layout(1280, 720);
  const tracks = ['One', 'Two', 'Three'].map((title) => ({ title, folder: '' }));
  skin.drawBrowser(g, 1280, 720, L.browser, { deckName: 'A', tracks, scroll: 0, hoverRow: null, rowState: (t) => (t.title === 'Two' ? 'loaded' : t.title === 'Three' ? 'played' : null), mark: () => null });
  assert.ok(fills.includes('rgba(150,156,168,0.26)'), 'the grey band behind the played row');
  assert.ok(fills.includes('#8d939e'), 'the played title in grey');
  assert.ok(fills.includes('#4cff8a'), 'the loaded one in green');
});
