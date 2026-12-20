import test from 'node:test';
import assert from 'node:assert/strict';
import { HandPainter, shadowFor, pressureColor } from '../src/handdraw.js';

// a recording 2D context
function fakeCtx(canvas) {
  const calls = [];
  const g = new Proxy({ canvas, calls }, {
    get: (t, k) => (k in t ? t[k] : (...a) => calls.push([k, ...a])),
    set: (t, k, v) => ((t[k] = v), true),
  });
  return g;
}
const layerCanvas = (w, h) => {
  const c = { width: w, height: h };
  c.getContext = () => (c.ctx ??= fakeCtx(c));
  return c;
};
const hand = (cm, extra = {}) => ({
  active: true,
  zone: 'ok',
  cm,
  points: Array.from({ length: 21 }, (_, i) => ({ x: 300 + (i % 5) * 12, y: 200 + Math.floor(i / 5) * 20 })),
  ...extra,
});

test('the shadow is faint and displaced when the hand is high, and tight and dark at the surface', () => {
  const high = shadowFor(10, 60);
  const low = shadowFor(0, 60);
  const through = shadowFor(-3, 60);
  assert.ok(high.dx > 10 && high.dy > high.dx, 'down and to the right');
  assert.equal(low.dx, 0);
  assert.equal(through.dy, 0, 'through the surface it sits right under the hand');
  assert.ok(low.alpha > high.alpha, 'darker when close');
  assert.ok(high.spread > low.spread, 'softer when high');
  assert.ok(shadowFor(40, 60).dx <= shadowFor(5, 60).dx + 1e-9, 'it starts 5 cm in front of the surface');
  assert.equal(shadowFor(5.01, 60).alpha, shadowFor(30, 60).alpha, 'and is faintest there');
  assert.ok(low.alpha > 0.6 && low.alpha < 0.7, 'a cool dark shadow at the surface, still see-through');
  assert.equal(low.red, 0);
  assert.ok(shadowFor(-2, 60).red > 0.4 && shadowFor(-4, 60).red === 1, 'redder the deeper through the surface');
  assert.equal(shadowFor(-4, 60).color, 'rgb(190,12,12)');
});

test('a hand is painted as a shadow and then a silhouette, each through the scratch layer', () => {
  const g = fakeCtx({ width: 1600, height: 900 });
  const p = new HandPainter(layerCanvas);
  p.paint(g, [hand(34)], { surfaceCm: 30, w: 800, h: 450 });
  const images = g.calls.filter((c) => c[0] === 'drawImage');
  assert.equal(images.length, 4, 'two shadow passes, the fill and the outline');
  assert.ok(images[0][6] > images[0][2] / 2, 'the shadow is shifted from the hand (dest x beyond source x in css px)');
  assert.equal(p.layer.width, 1600, 'the scratch layer matches the device pixels');
  assert.equal(p.lg.calls.filter((c) => c[0] === 'setTransform').at(-1)[1], 2);
});

test('shadows go under every hand: all shadows first, then the hands', () => {
  const g = fakeCtx({ width: 800, height: 450 });
  const p = new HandPainter(layerCanvas);
  p.paint(g, [hand(33), hand(34, { points: hand(0).points.map((q) => ({ x: q.x + 200, y: q.y })) })], { surfaceCm: 30, w: 800, h: 450 });
  const n = g.calls.filter((c) => c[0] === 'drawImage').length;
  assert.equal(n, 8, 'each hand: two shadow passes, an outline, and (once close) a fill');
});

test('with no scratch layer it still draws directly, and out-of-range hands are tinted', () => {
  const g = fakeCtx({ width: 800, height: 450 });
  const p = new HandPainter(() => null);
  p.paint(g, [hand(45, { active: false, zone: 'far' }), hand(15, { active: false, zone: 'near' })], { surfaceCm: 30, w: 800, h: 450 });
  assert.ok(g.calls.some((c) => c[0] === 'stroke'));
  assert.equal(g.calls.filter((c) => c[0] === 'drawImage').length, 0);
});

test('the inside greys in as the hand comes down; a high hand is only an outline', () => {
  const draws = (cm) => {
    const g = fakeCtx({ width: 800, height: 450 });
    new HandPainter(layerCanvas).paint(g, [hand(cm)], { surfaceCm: 30, w: 800, h: 450 });
    return g.calls.filter((c) => c[0] === 'drawImage').length;
  };
  assert.equal(draws(45), 3, 'outline and shadow only');
  assert.equal(draws(30), 4, 'at the surface the fill is there too');
});

test('a flat hand that presses (a record) never gets a red shadow, a pointing one does', () => {
  assert.equal(shadowFor(-4, 60, false).red, 0);
  assert.equal(shadowFor(-4, 60, false).color, 'rgb(0,0,0)');
  const shadowFill = (flat) => {
    const g = fakeCtx({ width: 800, height: 450 });
    const p = new HandPainter(layerCanvas);
    const seen = new Set();
    const orig = p.makeLayer;
    p.makeLayer = (w, h) => {
      const c = orig(w, h);
      const ctx = c.getContext('2d');
      return { ...c, width: c.width, height: c.height, getContext: () => new Proxy(ctx, { set: (t, k, v) => (k === 'fillStyle' && seen.add(v), (t[k] = v), true), get: (t, k) => t[k] }) };
    };
    p.paint(g, [hand(26, { flat })], { surfaceCm: 30, w: 800, h: 450 });
    return seen;
  };
  assert.ok(shadowFill(false).has('rgb(190,12,12)'), 'a pointing hand through the surface: red');
  assert.ok(!shadowFill(true).has('rgb(190,12,12)'), 'a flat pressing hand: not');
});

test('pressure colours: green and greener as the record is sped up, amber to red as it is slowed', () => {
  const bend = (nudge) => pressureColor({ pressure: 0.5, nudge });
  const sat = (c) => Number(/hsl\(\d+, (\d+)%/.exec(c)[1]);
  assert.match(bend(0.02), /^hsl\(140,/);
  assert.ok(sat(bend(0.08)) > sat(bend(0.02)), 'faster, greener');
  assert.match(bend(-0.02), /^hsl\((3\d|2\d),/);
  assert.match(bend(-0.08), /^hsl\(0,/);
  assert.match(bend(0), /^hsl\(48,/);
  assert.equal(pressureColor({ pressure: 1, locked: true, vinyl: true }), '#4cff8a');
  assert.match(pressureColor({ pressure: 1, vinyl: true }), /^hsl\(0,/);
});
