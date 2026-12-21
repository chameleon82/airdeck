import test from 'node:test';
import assert from 'node:assert/strict';
import { GestureMapper, layout } from '../src/gestures.js';
import { TouchController, bendFor, BEND_CURVE, TEMPO_TAP_STEP } from '../src/touch.js';

const W = 1280;
const H = 720;
const L = layout(W, H);
const [A, B] = L.decks;
const mid = (r) => ({ x: (r.x0 + r.x1) / 2, y: (r.y0 + r.y1) / 2 });

function setup() {
  const mapper = new GestureMapper({ refReach: 0.15, margin: 0 });
  const log = [];
  const touch = new TouchController({
    mapper,
    size: () => ({ w: W, h: H }),
    actions: { play: (d) => log.push(`play${d}`), cue: (d) => log.push(`cue${d}`), eject: (d) => log.push(`eject${d}`), time: (d) => log.push(`time${d}`) },
  });
  return { mapper, touch, log };
}

test('taps on the buttons do what the hands would do', () => {
  const { mapper, touch, log } = setup();
  for (const [rect, name] of [[A.play, 'play0'], [B.cue, 'cue1'], [A.eject, 'eject0'], [B.time, 'time1']]) {
    const p = mid(rect);
    assert.equal(touch.down(1, p.x, p.y), true, name);
    touch.up(1);
  }
  assert.deepEqual(log, ['play0', 'cue1', 'eject0', 'time1']);
  const m = mid(A.mode);
  assert.equal(mapper.platterMode[0], 'bend');
  touch.down(2, m.x, m.y);
  touch.up(2);
  assert.equal(mapper.platterMode[0], 'vinyl', 'the mode key toggles');
  const sw = L.mixer.xfadeSwitch;
  touch.down(3, sw.cx, sw.cy);
  touch.up(3);
  assert.equal(mapper.mixer.xfadeOff, true, 'the crossfader switch');
  const c = mid(L.mixer.curve);
  touch.down(4, c.x, c.y);
  assert.equal(mapper.mixer.sharp, true, 'the curve key');
});

test('knobs turn by dragging up and down, relative to where the finger went down', () => {
  const { mapper, touch } = setup();
  const k = L.mixer.knobs.find((x) => x.ch === 0 && x.key === 'lo');
  touch.down(1, k.cx, k.cy);
  touch.move(1, k.cx, k.cy - H * 0.15, 0.1);
  assert.ok(Math.abs(mapper.mixer.ch[0].lo - 1) < 0.01, `up by half the range: ${mapper.mixer.ch[0].lo}`);
  touch.move(1, k.cx + 30, k.cy + H * 0.45, 0.2);
  assert.equal(mapper.mixer.ch[0].lo, 0, 'down, and held at the end');
  touch.up(1);
  touch.move(1, k.cx, k.cy - 100, 0.3);
  assert.equal(mapper.mixer.ch[0].lo, 0, 'a finger that is up does nothing');
});

test('sliders follow the finger without jumping when it lands: tempo, volume faders and the crossfader', () => {
  const { mapper, touch } = setup();
  const t = mid(A.tempo);
  touch.down(1, A.tempo.x1 - 5, t.y); // lands at the far end
  assert.equal(mapper.pitch[0], 0, 'no jump');
  touch.move(1, A.tempo.x1 - 5 - (A.tempo.x1 - A.tempo.x0) / 4, t.y, 0.1);
  assert.ok(Math.abs(mapper.pitch[0] + 0.04) < 1e-9, `a quarter of the slider to the left is -4%: ${mapper.pitch[0]}`);
  touch.up(1);

  const f = L.mixer.faders[1];
  const fx = (f.x0 + f.x1) / 2;
  touch.down(2, fx, f.y0 + 3);
  assert.equal(mapper.mixer.ch[1].fader, 1, 'a volume does not jump when touched');
  touch.move(2, fx, f.y0 + 3 + (f.y1 - f.y0) * 0.4, 0.2);
  assert.ok(Math.abs(mapper.mixer.ch[1].fader - 0.6) < 1e-9, `${mapper.mixer.ch[1].fader}`);
  touch.up(2);

  const x = L.mixer.xfader;
  const xc = mid(x);
  touch.down(3, xc.x, xc.y);
  touch.move(3, xc.x + (x.x1 - x.x0) * 0.25, xc.y, 0.3);
  assert.ok(Math.abs(mapper.mixer.xfader - 0.75) < 1e-9);
});

test('two fingers work at once on two controls', () => {
  const { mapper, touch } = setup();
  const k = L.mixer.knobs.find((x) => x.ch === 1 && x.key === 'hi');
  const f = L.mixer.faders[0];
  touch.down(1, k.cx, k.cy);
  touch.down(2, (f.x0 + f.x1) / 2, f.y0 + 3);
  touch.move(1, k.cx, k.cy - H * 0.06, 0.1);
  touch.move(2, (f.x0 + f.x1) / 2, f.y0 + 3 + (f.y1 - f.y0) * 0.5, 0.1);
  assert.ok(mapper.mixer.ch[1].hi > 0.6);
  assert.ok(Math.abs(mapper.mixer.ch[0].fader - 0.5) < 1e-9);
});

test('a crossfader that is switched off cannot be touched; the switch itself still can', () => {
  const { mapper, touch } = setup();
  mapper.mixer.xfadeOff = true;
  const xc = mid(L.mixer.xfader);
  assert.equal(touch.down(1, xc.x, xc.y), false);
  touch.move(1, xc.x + 50, xc.y, 0.1);
  assert.equal(mapper.mixer.xfader, 0.5);
  const sw = L.mixer.xfadeSwitch;
  touch.down(2, sw.cx, sw.cy);
  assert.equal(mapper.mixer.xfadeOff, false, 'tapping the switch turns it back on');
});

const W33 = (2 * Math.PI * 33.333) / 60; // the record's own angular speed

// A finger circling the record at `speed` times the record's speed (negative: anticlockwise), for `seconds`, from `angle0`.
function circle(touch, p, speed, seconds, { id = 1, t0 = 0, angle0 = 0 } = {}) {
  let t = t0;
  const n = Math.round(seconds * 60);
  for (let i = 1; i <= n; i++) {
    t = t0 + i / 60;
    const a = angle0 + W33 * speed * (i / 60);
    touch.move(id, p.cx + p.r * 0.6 * Math.cos(a), p.cy + p.r * 0.6 * Math.sin(a), t);
  }
  return t;
}

test('VINYL mode: a finger on a record holds it; moving round scratches it, and holding still stops it', () => {
  const { mapper, touch } = setup();
  mapper.toggleMode(0); // vinyl
  const p = A.platter;
  assert.deepEqual(touch.jogs(0).map((j) => j.grabbed), [false, false]);
  touch.down(1, p.cx + p.r * 0.6, p.cy, 0);
  assert.deepEqual(touch.jogs(0).map((j) => j.grabbed), [true, false], 'held');
  let t = circle(touch, p, 1, 0.5);
  const moving = touch.jogs(t)[0].rate;
  assert.ok(moving > 0.8 && moving < 1.2, `turning with the finger: ${moving}`);
  t = circle(touch, p, -1, 0.5, { t0: t, angle0: W33 * 0.5 });
  assert.ok(touch.jogs(t)[0].rate < -0.8, 'scratching back');
  let rate = 1;
  for (let i = 0; i < 20; i++) rate = touch.jogs(t + 0.1 + i / 60)[0].rate;
  assert.ok(Math.abs(rate) < 0.05, `held still: ${rate}`);
  touch.up(1);
  assert.deepEqual(touch.jogs(5), [{ grabbed: false, rate: 0, nudge: 0 }, { grabbed: false, rate: 0, nudge: 0 }], 'let go: it plays on');
});

test('BEND mode: a touch slows the record a little, forwards speeds it up, backwards slows it down, faster means more', () => {
  const { mapper, touch } = setup();
  assert.equal(mapper.platterMode[0], 'bend');
  const p = A.platter;
  assert.deepEqual(touch.jogs(0)[0], { grabbed: false, rate: 0, nudge: 0 }, 'nothing touching: nothing changes');
  touch.down(1, p.cx + p.r * 0.6, p.cy, 0);
  const rest = touch.jogs(0.01)[0];
  assert.equal(rest.grabbed, false, 'the record is not held: it keeps playing');
  assert.ok(rest.nudge < 0 && rest.nudge > -0.05, `a light touch slows it a little: ${rest.nudge}`);

  const speedAt = (s) => {
    const m = setup();
    m.touch.down(1, p.cx + p.r * 0.6, p.cy, 0);
    const t = circle(m.touch, p, s, 0.5);
    return m.touch.jogs(t)[0].nudge;
  };
  const slowFwd = speedAt(0.5);
  const fastFwd = speedAt(2);
  const back = speedAt(-1);
  assert.ok(slowFwd > 0 && fastFwd > slowFwd * 2, `forwards speeds it up, faster more: ${slowFwd} then ${fastFwd}`);
  assert.ok(back < rest.nudge, `backwards slows it more than resting: ${back}`);
  assert.ok(speedAt(-2) < back, 'faster backwards, slower');
  assert.ok(Math.abs(speedAt(30)) <= 0.5 + 1e-9, 'limited to 50% either way');
  // holding the finger still goes back to the small slowdown, and letting go to nothing
  const m = setup();
  m.touch.down(1, p.cx + p.r * 0.6, p.cy, 0);
  let t = circle(m.touch, p, 2, 0.4);
  assert.ok(m.touch.jogs(t)[0].nudge > 0.3);
  let n = 1;
  for (let i = 0; i < 30; i++) n = m.touch.jogs(t + 0.1 + i / 60)[0].nudge;
  assert.ok(n < 0 && n > -0.05, `still: the small slowdown, ${n}`);
  m.touch.up(1);
  assert.equal(m.touch.jogs(t + 1)[0].nudge, 0);
});

test('a touch on empty space does nothing', () => {
  const { touch } = setup();
  assert.equal(touch.down(1, 5, 5), false);
  touch.move(1, 50, 50, 0.1);
  touch.up(1);
});

test('the bend curve has the steps in between: 3% at rest, then 8%, 15%, 30% and 50% as the finger speeds up, either way', () => {
  assert.ok(Math.abs(bendFor(0) + 0.03) < 1e-12, 'resting: 3% slower');
  for (const [rate, change] of [[0.3, 0.08], [0.6, 0.15], [1, 0.3], [2, 0.5]]) {
    assert.ok(Math.abs(bendFor(rate) - change) < 1e-12, `forwards at ${rate}: +${change}`);
    assert.ok(Math.abs(bendFor(-rate) + change) < 1e-12, `backwards at ${rate}: -${change}`);
  }
  assert.equal(bendFor(50), 0.5);
  assert.equal(bendFor(-50), -0.5);
  // always increasing with the finger's speed, with no jumps
  let prev = bendFor(-3);
  for (let r = -3; r <= 3; r += 0.01) {
    const v = bendFor(r);
    assert.ok(v >= prev - 1e-12 && v - prev < 0.02, `smooth at ${r}`);
    prev = v;
  }
  assert.ok(BEND_CURVE.every((p, i, a) => !i || p[0] > a[i - 1][0]), 'the points are in order');
  assert.ok(bendFor(0.2) > 0.03 && bendFor(0.2) < 0.08, 'between 3% and 8% in between');
  assert.ok(bendFor(0.45) > 0.08 && bendFor(0.45) < 0.15, 'between 8% and 15%');
});

test('tapping the tempo slider to the left of its cap lowers the tempo by 0.1%, to the right raises it by 0.1%', () => {
  const { mapper, touch } = setup();
  const t = mid(A.tempo);
  const len = A.tempo.x1 - A.tempo.x0;
  const tap = (x, t0 = 0, dt = 0.1) => {
    touch.down(1, x, t.y, t0);
    touch.up(1, t0 + dt);
  };
  tap(t.x + len * 0.25);
  assert.ok(Math.abs(mapper.pitch[0] - TEMPO_TAP_STEP) < 1e-12, `right of the cap: +0.1% (${mapper.pitch[0]})`);
  tap(t.x + len * 0.4, 1);
  tap(t.x + len * 0.1, 2);
  assert.ok(Math.abs(mapper.pitch[0] - 3 * TEMPO_TAP_STEP) < 1e-12, 'each tap is another step');
  // the cap has moved with the tempo, so the left side is where it was
  tap(t.x - len * 0.3, 3);
  tap(t.x - len * 0.3, 4);
  tap(t.x - len * 0.3, 5);
  tap(t.x - len * 0.3, 6);
  assert.ok(Math.abs(mapper.pitch[0] + TEMPO_TAP_STEP) < 1e-12, `left of the cap: -0.1% each (${mapper.pitch[0]})`);
  assert.equal(mapper.pitch[1], 0, 'the other deck is untouched');
  // the tempo stays on a 0.1% grid (no float drift) and inside +-8%
  for (let i = 0; i < 200; i++) tap(t.x + len * 0.5, 10 + i);
  assert.ok(mapper.pitch[0] > 0.075 && mapper.pitch[0] <= 0.08, `${mapper.pitch[0]}: taps go on until the cap is at the end of the slider`);
  assert.ok(Math.abs(mapper.pitch[0] * 1000 - Math.round(mapper.pitch[0] * 1000)) < 1e-9, 'on the 0.1% grid');
});

test('a drag on the tempo slider is not a tap, nor a long press, nor a tap on the cap itself', () => {
  const { mapper, touch } = setup();
  const t = mid(A.tempo);
  const len = A.tempo.x1 - A.tempo.x0;
  touch.down(1, t.x + len * 0.3, t.y, 0);
  touch.move(1, t.x + len * 0.3 + 20, t.y, 0.05);
  touch.move(1, t.x + len * 0.3, t.y, 0.1); // back where it started: still a drag
  touch.up(1, 0.12);
  assert.equal(mapper.pitch[0], 0);
  touch.down(2, t.x + len * 0.3, t.y, 1);
  touch.up(2, 2); // held for a second
  assert.equal(mapper.pitch[0], 0);
  touch.down(3, t.x + 3, t.y, 3); // on the cap
  touch.up(3, 3.05);
  assert.equal(mapper.pitch[0], 0);
});
