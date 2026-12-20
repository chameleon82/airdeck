import test from 'node:test';
import assert from 'node:assert/strict';
import { GestureMapper, analyzeHand, buildControls, rowAt, controlName, layout, NOMINAL_OMEGA, PITCH_RANGE, calibratePinch, DEFAULT_MIN_REACH, DEFAULT_MAX_REACH, DEFAULT_REF_REACH, NEAR_CM, FAR_CM, REF_CM, DEFAULT_MARGIN, DEFAULT_FLAT_ON, APPROACH_CM, NUDGE_MAX, LOCK_ON, TOUCH_DEPTH_CM, SLIDER_FAR_GAIN, sliderGain, fingerShape } from '../src/gestures.js';

const W = 1280;
const H = 720;
const view = { w: W, h: H };
const FPS = 30;
const L = layout(W, H);
const [A, B] = L.decks;
const mid = (r) => ({ x: (r.x0 + r.x1) / 2, y: (r.y0 + r.y1) / 2 });

// Build a 21-landmark hand (normalized, un-mirrored) with the pinch point at view pixel (px, py).
function hand(px, py, { pinched = true } = {}) {
  const nx = 1 - px / W; // undo the mirror
  const ny = py / H;
  const lm = Array.from({ length: 21 }, () => ({ x: nx, y: ny + 0.2, z: 0 }));
  lm[0] = { x: nx, y: ny + 0.3, z: 0 }; // wrist
  lm[9] = { x: nx, y: ny + 0.15, z: 0 }; // middle MCP -> hand size 0.15*H px
  const gap = pinched ? 0.002 : 0.1;
  lm[4] = { x: nx - gap / 2, y: ny, z: 0 };
  lm[8] = { x: nx + gap / 2, y: ny, z: 0 };
  return lm;
}
const at = (p, opts) => hand(p.x, p.y, opts);

test('a two-finger pinch on a record grabs nothing (records take a flat hand now)', () => {
  const m = fresh();
  const s = m.update([hand(B.platter.cx + 50, B.platter.cy)], 0, view);
  assert.deepEqual(s.grabbed, [false, false]);
  assert.equal(s.active.size, 0);
  assert.deepEqual(s.nudge, [0, 0]);
  assert.deepEqual(s.drag, [0, 0]);
});

test('open hand, or pinch on empty space, grabs nothing', () => {
  const m = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 });
  assert.deepEqual(m.update([hand(A.platter.cx, A.platter.cy, { pinched: false })], 0, view).grabbed, [false, false]);
  assert.deepEqual(m.update([hand(5, H - 5)], 1, view).grabbed, [false, false]);
});

// Pinch with a given thumb-index gap as a fraction of palm length (palm = 0.15 * H pixels).
function gapHand(px, py, ratio) {
  const lm = hand(px, py);
  const half = (ratio * 0.15 * H) / W / 2; // normalized x half-gap
  lm[4] = { ...lm[4], x: lm[4].x - half };
  lm[8] = { ...lm[8], x: lm[8].x + half };
  return lm;
}

test('hysteresis: a slightly relaxed pinch keeps the grab, opening further lets go at once', () => {
  const m = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 });
  const p = mid(L.mixer.xfader);
  assert.equal(m.update([gapHand(p.x, p.y, 0.1)], 0, view).active.has('xfader'), true);
  assert.equal(m.update([gapHand(p.x, p.y, 0.35)], 1 / 30, view).active.has('xfader'), true); // between on (0.27) and off (0.39)
  assert.equal(m.update([gapHand(p.x, p.y, 0.9)], 2 / 30, view).active.has('xfader'), true); // one clearly open frame: a glitch?
  assert.equal(m.update([gapHand(p.x, p.y, 0.9)], 3 / 30, view).active.has('xfader'), false); // two in a row: released
});

test('a briefly ambiguous pinch does not drop a grab, but a few frames of it do', () => {
  const m = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 });
  const p = mid(L.mixer.xfader);
  m.update([gapHand(p.x, p.y, 0.1)], 0, view);
  assert.equal(m.update([gapHand(p.x, p.y, 0.5)], 1 / 30, view).active.has('xfader'), true); // 1 frame past the release threshold
  assert.equal(m.update([gapHand(p.x, p.y, 0.5)], 2 / 30, view).active.has('xfader'), true); // 2
  assert.equal(m.update([gapHand(p.x, p.y, 0.1)], 3 / 30, view).active.has('xfader'), true); // pinch is back: the counter resets
  assert.equal(m.update([gapHand(p.x, p.y, 0.5)], 4 / 30, view).active.has('xfader'), true);
  assert.equal(m.update([gapHand(p.x, p.y, 0.5)], 5 / 30, view).active.has('xfader'), true);
  assert.equal(m.update([gapHand(p.x, p.y, 0.5)], 6 / 30, view).active.has('xfader'), false); // 3 in a row: let go
});

test('fingers that are only moderately apart do not start a grab', () => {
  for (const ratio of [0.33, 0.45, 0.8]) {
    const s = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 }).update([gapHand(mid(L.mixer.xfader).x, mid(L.mixer.xfader).y, ratio)], 0, view);
    assert.equal(s.active.has('xfader'), false, `ratio ${ratio}`);
  }
  assert.equal(new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 }).update([gapHand(mid(L.mixer.xfader).x, mid(L.mixer.xfader).y, 0.15)], 0, view).active.has('xfader'), true);
});

test('a pinch must hold for two frames before it grabs (default), and two open frames end it (one is a glitch)', () => {
  const m = new GestureMapper({ refReach: 0.15, margin: 0 });
  const p = mid(L.mixer.xfader);
  assert.equal(m.update([hand(p.x, p.y)], 0, view).active.has('xfader'), false); // first frame: not yet
  assert.equal(m.update([hand(p.x, p.y)], 1 / 30, view).active.has('xfader'), true);
  assert.equal(m.update([gapHand(p.x, p.y, 0.9)], 2 / 30, view).active.has('xfader'), true); // a single open frame is ignored
  assert.equal(m.update([gapHand(p.x, p.y, 0.9)], 3 / 30, view).active.has('xfader'), false); // two in a row release
  // a lone one-frame glitch never grabs
  const g = new GestureMapper({ refReach: 0.15, margin: 0 });
  g.update([gapHand(p.x, p.y, 0.9)], 0, view);
  g.update([hand(p.x, p.y)], 1 / 30, view);
  assert.equal(g.update([gapHand(p.x, p.y, 0.9)], 2 / 30, view).active.has('xfader'), false);
});

// MediaPipe world landmarks (metres): wrist at the origin, palm 9.5 cm long, thumb and index tips `gapCm` apart.
function worldHand(gapCm) {
  const lm = Array.from({ length: 21 }, () => ({ x: 0, y: 0, z: 0 }));
  lm[9] = { x: 0, y: -0.095, z: 0 };
  lm[4] = { x: -gapCm / 200, y: -0.12, z: 0 };
  lm[8] = { x: gapCm / 200, y: -0.12, z: 0 };
  return lm;
}

test('pinch uses the 3D world landmarks when available: depth gap is not a pinch, a real touch is', () => {
  const p = mid(L.mixer.xfader);
  const touching = hand(p.x, p.y); // image-space tips overlap either way
  const apart = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 }).update([touching], 0, view, [worldHand(5)]); // 5 cm apart in space
  assert.equal(apart.active.has('xfader'), false);
  assert.ok(apart.hands[0].pinchRatio > 0.4, `${apart.hands[0].pinchRatio}`);
  const close = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 }).update([touching], 0, view, [worldHand(1)]);
  assert.equal(close.active.has('xfader'), true);
  // the reverse: tips far apart in the image but touching in 3D still counts
  const wide = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 }).update([gapHand(p.x, p.y, 0.9)], 0, view, [worldHand(1)]);
  assert.equal(wide.active.has('xfader'), true);
});

test('the pinch threshold is adjustable', () => {
  const p = mid(L.mixer.xfader);
  const loose = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1, pinchOn: 0.35 });
  assert.equal(loose.update([gapHand(p.x, p.y, 0.3)], 0, view).active.has('xfader'), true);
  const strict = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1, pinchOn: 0.12 });
  assert.equal(strict.update([gapHand(p.x, p.y, 0.15)], 0, view).active.has('xfader'), false);
});

// Grab a slider cap where it sits, then drag the pinch point to (tx, ty) over 20 frames and hold 10 more.
function dragFrom(m, from, to) {
  let s = m.update([hand(from.x, from.y)], 0, view);
  for (let i = 1; i <= 30; i++) {
    const f = Math.min(i, 20) / 20;
    s = m.update([hand(from.x + (to.x - from.x) * f, from.y + (to.y - from.y) * f)], i / FPS, view);
  }
  return s;
}
const fresh = () => new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 });

test('tempo slider is horizontal and relative: right fast, left slow, grabbing the cap does not jump', () => {
  const len = A.tempo.x1 - A.tempo.x0;
  const c = mid(A.tempo); // cap rests at the centre (pitch 0)
  assert.equal(fresh().update([hand(c.x, c.y)], 0, view).pitch[0], 0); // grabbed, no jump
  const quarter = dragFrom(fresh(), c, { x: c.x + len * 0.25, y: c.y }).pitch[0];
  assert.ok(quarter > PITCH_RANGE * 0.4 && quarter < PITCH_RANGE * 0.55, `${quarter}`); // a quarter of travel = half the range
  assert.ok(dragFrom(fresh(), c, { x: c.x - len * 0.25, y: c.y }).pitch[0] < -PITCH_RANGE * 0.4);
  assert.ok(Math.abs(dragFrom(fresh(), c, { x: A.tempo.x1 + len * 0.2, y: c.y }).pitch[0] - PITCH_RANGE) < 1e-9);
  assert.ok(Math.abs(dragFrom(fresh(), c, { x: A.tempo.x0 - len * 0.2, y: c.y }).pitch[0] + PITCH_RANGE) < 1e-9);
  assert.equal(dragFrom(fresh(), c, { x: c.x + len * 0.25, y: c.y }).pitch[1], 0); // other deck untouched
});

test('grabbing a slider never moves it, wherever the pinch lands: tempo, volume faders and crossfader', () => {
  const tempo = mid(A.tempo);
  assert.equal(fresh().update([hand(A.tempo.x1, tempo.y)], 0, view).pitch[0], 0, 'a pinch at the far end of the tempo slider');
  assert.equal(fresh().update([hand(A.tempo.x0, tempo.y)], 0, view).pitch[0], 0);
  const f = L.mixer.faders[0];
  const top = fresh().update([hand((f.x0 + f.x1) / 2, f.y0 + 4)], 0, view);
  assert.equal(top.mixer.ch[0].fader, 1, 'a pinch at the top of a volume fader leaves it where it was');
  const bottom = fresh().update([hand((f.x0 + f.x1) / 2, f.y1 - 4)], 0, view);
  assert.equal(bottom.mixer.ch[0].fader, 1);
  const x = L.mixer.xfader;
  assert.equal(fresh().update([hand(x.x0 + 3, mid(x).y)], 0, view).mixer.xfader, 0.5, 'a pinch at the end of the crossfader');
  assert.equal(fresh().update([hand(x.x1 - 3, mid(x).y)], 0, view).mixer.xfader, 0.5);
});

test('after such a grab the slider follows the hand\'s movement from where it was', () => {
  const x = L.mixer.xfader;
  const len = x.x1 - x.x0;
  const m = fresh();
  m.update([hand(x.x0 + 5, mid(x).y)], 0, view); // grabbed at the far end of the travel while the cap is in the middle
  let s;
  for (let i = 1; i <= 12; i++) s = m.update([hand(x.x0 + 5 + (0.2 * len * i) / 12, mid(x).y)], i / FPS, view);
  for (let i = 13; i <= 20; i++) s = m.update([hand(x.x0 + 5 + 0.2 * len, mid(x).y)], i / FPS, view);
  assert.ok(Math.abs(s.mixer.xfader - 0.7) < 0.03, `${s.mixer.xfader}`);
});

test('tempo follows the hand one-to-one at the surface and closer', () => {
  const len = A.tempo.x1 - A.tempo.x0;
  const c = mid(A.tempo);
  const drag = (px, cm = 30) => {
    const m = fresh();
    m.update([sizedHand(c.x, c.y, reachAt(cm))], 0, view);
    let s;
    for (let i = 1; i <= 12; i++) s = m.update([sizedHand(c.x + (px * i) / 12, c.y, reachAt(cm))], i / FPS, view);
    for (let i = 13; i <= 18; i++) s = m.update([sizedHand(c.x + px, c.y, reachAt(cm))], i / FPS, view);
    return s.pitch[0];
  };
  const per = (PITCH_RANGE * 2) / len;
  assert.ok(Math.abs(drag(100) - 100 * per) <= 0.0005, `${drag(100)} vs ${100 * per}`);
  assert.ok(Math.abs(drag(100, 27) - 100 * per) <= 0.0005, 'closer than the surface: still one-to-one');
});

test('the farther the hand is from the camera the finer the tempo (the same movement counts for less)', () => {
  const c = mid(A.tempo);
  const drag = (cm) => {
    const m = fresh();
    m.update([sizedHand(c.x, c.y, reachAt(cm))], 0, view);
    let s;
    for (let i = 1; i <= 12; i++) s = m.update([sizedHand(c.x + (80 * i) / 12, c.y, reachAt(cm))], i / FPS, view);
    for (let i = 13; i <= 18; i++) s = m.update([sizedHand(c.x + 80, c.y, reachAt(cm))], i / FPS, view);
    return s.pitch[0];
  };
  const [near, mid1, far] = [drag(30), drag(34), drag(38)];
  assert.ok(near > mid1 * 1.5 && mid1 > far * 1.5, `${near} > ${mid1} > ${far}`);
  assert.ok(far > 0 && far < near * 0.2, `far hand counts ~10%: ${far} vs ${near}`);
  assert.equal(sliderGain(30, 30), 1);
  assert.equal(sliderGain(25, 30), 1, 'closer than the surface is not coarser still');
  assert.ok(Math.abs(sliderGain(38, 30) - SLIDER_FAR_GAIN) < 1e-9);
  assert.ok(sliderGain(34, 30) < 1 && sliderGain(34, 30) > SLIDER_FAR_GAIN);
});

test('tempo sliders sit above their platters and stay on the right side of the screen', () => {
  for (const l of [layout(1280, 720), layout(640, 480), layout(1920, 1080)]) {
    for (const d of l.decks) {
      assert.ok(d.tempo.y1 < d.platter.cy - d.platter.r * 1.05, 'slider clear of platter');
      assert.ok(d.tempo.y0 > 0 && d.tempo.x0 >= 0);
      assert.ok(d.tempo.x1 - d.tempo.x0 > 150 || l.decks[0].platter.r < 90);
      assert.ok(d.platter.cy + d.platter.r * 1.05 < d.play.y0);
    }
  }
});

test('START/STOP is a one-shot press (a poke), not retriggered', () => {
  const p = mid(B.play);
  const presses = jab(fresh(), p.x, p.y).flatMap((s) => s.presses.play);
  assert.equal(presses.filter(Boolean).length, 1);
  assert.deepEqual(presses.find(Boolean) && jab(fresh(), p.x, p.y).find((s) => s.presses.play.some(Boolean)).presses.play, [false, true]);
});
test('crossfader and channel faders follow the hand relative to the grab', () => {
  const x = L.mixer.xfader;
  const len = x.x1 - x.x0;
  const xc = { x: x.x0 + 0.5 * len, y: mid(x).y }; // cap rests at the centre
  assert.ok(Math.abs(fresh().update([hand(xc.x, xc.y)], 0, view).mixer.xfader - 0.5) < 1e-9); // no jump on grab
  assert.ok(Math.abs(dragFrom(fresh(), xc, { x: x.x1 + len * 0.2, y: xc.y }).mixer.xfader - 1) < 1e-9);
  assert.ok(Math.abs(dragFrom(fresh(), xc, { x: x.x0 - len * 0.2, y: xc.y }).mixer.xfader) < 1e-9);

  const f = L.mixer.faders[1];
  const flen = f.y1 - f.y0;
  const cap = { x: mid(f).x, y: f.y1 - 1 * flen }; // channel faders start at the top: 100%
  assert.ok(Math.abs(fresh().update([hand(cap.x, cap.y)], 0, view).mixer.ch[1].fader - 1) < 1e-9);
  const pulled = dragFrom(fresh(), cap, { x: cap.x, y: cap.y + flen * 0.3 }).mixer;
  assert.ok(Math.abs(pulled.ch[1].fader - 0.7) < 0.03, `${pulled.ch[1].fader}`);
  assert.equal(pulled.ch[0].fader, 1); // other channel untouched
  const up = dragFrom(fresh(), cap, { x: cap.x, y: f.y0 - flen * 0.1 }).mixer;
  assert.ok(Math.abs(up.ch[1].fader - 1) < 1e-9, 'already at the top');
  const down = dragFrom(fresh(), cap, { x: cap.x, y: cap.y + flen * 0.4 }).mixer.ch[1].fader;
  assert.ok(Math.abs(down - 0.6) < 0.03, `${down}`);
});

// Closed-pinch hand at view pixel (px, py) whose palm points along `angle` (radians, clockwise on screen).
function rolledHand(px, py, angle) {
  const norm = (x, y) => ({ x: 1 - x / W, y: y / H, z: 0 });
  const lm = Array.from({ length: 21 }, () => norm(px, py));
  const len = 0.15 * H;
  const wrist = { x: px - Math.cos(angle) * len, y: py - Math.sin(angle) * len };
  lm[0] = norm(wrist.x, wrist.y);
  for (const [k, spread] of [[5, -0.25], [9, 0], [13, 0.12], [17, 0.25]]) {
    lm[k] = norm(wrist.x + Math.cos(angle + spread) * len, wrist.y + Math.sin(angle + spread) * len);
  }
  lm[4] = norm(px - 1, py);
  lm[8] = norm(px + 1, py);
  return lm;
}

// Pinch a knob and twist the whole hand by `deg` over 15 frames; returns the resulting channel/mixer state.
function twist(knob, deg, { drift = 0, mapper = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 }) } = {}) {
  const base = -Math.PI / 2; // hand pointing up
  let s = mapper.update([rolledHand(knob.cx, knob.cy, base)], 0, view);
  for (let i = 1; i <= 15; i++) {
    const a = base + (((deg * i) / 15) * Math.PI) / 180;
    s = mapper.update([rolledHand(knob.cx, knob.cy + (drift * i) / 15, a)], i / FPS, view);
  }
  return s.mixer;
}

test('knobs: twisting the hand clockwise raises, anticlockwise lowers, others untouched', () => {
  const lo = knobAt(0, 'lo');
  assert.equal(new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 }).update([], 0, view).mixer.ch[0].lo, 0.5);
  assert.ok(twist(lo, 60).ch[0].lo > 0.6);
  assert.ok(twist(lo, -60).ch[0].lo < 0.4);
  assert.equal(twist(lo, 60).ch[0].hi, 0.5);
  assert.equal(twist(lo, 60).ch[1].lo, 0.5);
});

test('knobs: moving the hand without twisting changes nothing', () => {
  const lo = knobAt(0, 'lo');
  assert.equal(twist(lo, 0, { drift: 60 }).ch[0].lo, 0.5);
});

test('knobs: a twist of about 110 degrees sweeps the full range, then clamps', () => {
  const lo = knobAt(0, 'lo');
  assert.equal(twist(lo, 110).ch[0].lo, 1);
  assert.equal(twist(lo, -110).ch[0].lo, 0);
});

test('knobs: a pinned knob reverses immediately when you twist back', () => {
  const lo = knobAt(0, 'lo');
  const m = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 });
  let s = twist(lo, 180, { mapper: m }); // overshoot the end stop
  assert.equal(s.ch[0].lo, 1);
  let t = 2;
  const a0 = -Math.PI / 2 + Math.PI;
  for (let i = 1; i <= 10; i++) s = m.update([rolledHand(lo.cx, lo.cy, a0 - (i * 3 * Math.PI) / 180)], t + i / FPS, view);
  assert.ok(s.mixer.ch[0].lo < 1, `${s.mixer.ch[0].lo}`);
});

test('every channel has TRIM, HI, MID, LOW and COLOR knobs, and there is no master knob', () => {
  const keys = L.mixer.knobs.map((k) => `${k.ch}${k.key}`);
  for (const ch of [0, 1]) for (const k of ['trim', 'hi', 'mid', 'lo', 'color']) assert.ok(keys.includes(`${ch}${k}`));
  assert.equal(L.mixer.knobs.length, 10);
  assert.ok(!L.mixer.knobs.some((k) => k.key === 'master' || k.ch < 0));
});

test('the curve key toggles once per pinch', () => {
  const m = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 });
  const c = mid(L.mixer.curve);
  m.update([at(c)], 0, view);
  assert.equal(m.update([at(c)], 1 / 30, view).mixer.sharp, true); // held: no re-toggle
  m.update([], 1, view);
  m.update([], 1.5, view); // past the dropout grace: really released
  assert.equal(m.update([at(c)], 2, view).mixer.sharp, false);
});

test('layout fits a 16:9 view without overlaps', () => {
  const l = layout(1280, 720);
  const [a, b] = l.decks;
  assert.ok(a.platter.cx + a.platter.r < l.mixer.panel.x0);
  assert.ok(b.platter.cx - b.platter.r > l.mixer.panel.x1);
  assert.ok(a.platter.r > 100);
  for (const k of l.mixer.knobs) {
    assert.ok(k.cx - k.r > l.mixer.panel.x0 && k.cx + k.r < l.mixer.panel.x1);
    assert.ok(k.cy - k.r > l.mixer.panel.y0 && k.cy + k.r < l.mixer.panel.y1);
  }
});

test('one hand cannot hold two controls', () => {
  const m = fresh();
  const k = knobAt(0, 'lo');
  const s = m.update([hand(k.cx, k.cy)], 0, view);
  assert.equal(s.active.size, 1);
});

// Open hand whose aim point (75% index tip, 25% thumb tip) lands exactly on view pixel (px, py).
function openHand(px, py) {
  const nx = 1 - px / W;
  const ny = py / H;
  const lm = Array.from({ length: 21 }, () => ({ x: nx, y: ny + 0.2, z: 0 }));
  lm[0] = { x: nx, y: ny + 0.3, z: 0 };
  lm[9] = { x: nx, y: ny + 0.15, z: 0 };
  lm[8] = { x: nx, y: ny - 0.04, z: 0 };
  lm[4] = { x: nx, y: ny + 0.12, z: 0 };
  for (const k of [12, 16, 20]) lm[k] = { x: nx, y: ny - 0.04, z: 0 }; // all four fingers extended: an open hand, not a pointer
  return lm;
}

const knobAt = (ch, key) => L.mixer.knobs.find((k) => k.ch === ch && k.key === key);

test('where hit areas overlap the nearest control wins, regardless of list order', () => {
  const circle = (id, cx) => ({ id, kind: 'knob', cx, cy: 300, r: 60, ch: 0, key: id });
  const pick = (x, order) => {
    const m = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 });
    m.update([], 0, view); // initialises the control list
    m._controls = order.map((c) => ({ ...circle(c, c === 'a' ? 300 : 340), by: ['pinch'] }));
    return [...m.update([hand(x, 300)], 1, view).active];
  };
  assert.deepEqual(pick(310, ['a', 'b']), ['a']);
  assert.deepEqual(pick(310, ['b', 'a']), ['a']);
  assert.deepEqual(pick(330, ['a', 'b']), ['b']);
  assert.deepEqual(pick(330, ['b', 'a']), ['b']);
});

test('knob hit areas are generous but never swallow a neighbouring knob centre', () => {
  const ks = L.mixer.knobs.filter((k) => k.ch === 0);
  const hit = buildControls(W, H).find((c) => c.id === 'knob0lo').r;
  assert.ok(hit >= ks[0].r * 1.8, 'big enough to catch a slightly-off pinch');
  for (let i = 1; i < ks.length; i++) assert.ok(ks[i].cy - ks[i - 1].cy > hit, "a knob's centre is outside its neighbour's area");
});

test('a pinch grabs what the hand was aiming at, even if it drifts while closing', () => {
  const hi = knobAt(0, 'hi');
  const mid_ = knobAt(0, 'mid');
  const m = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 });
  for (let i = 0; i < 4; i++) m.update([openHand(hi.cx, hi.cy)], i / FPS, view);
  // fingers close and the hand slides down onto the neighbouring knob
  const s = m.update([hand(mid_.cx, mid_.cy)], 4 / FPS, view);
  assert.deepEqual([...s.active], ['knob0hi']);
});

test('without prior aiming the pinch position is used', () => {
  const mid_ = knobAt(0, 'mid');
  const s = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 }).update([hand(mid_.cx, mid_.cy)], 0, view);
  assert.deepEqual([...s.active], ['knob0mid']);
});

test('hovering an open hand highlights the control without grabbing it', () => {
  const lo = knobAt(1, 'lo');
  const m = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 });
  let s;
  for (let i = 0; i < 3; i++) s = m.update([openHand(lo.cx, lo.cy)], i / FPS, view);
  assert.deepEqual([...s.hover], ['knob1lo']);
  assert.equal(s.active.size, 0);
});

test('stale aim is ignored: a pinch long after aiming uses the pinch position', () => {
  const hi = knobAt(0, 'hi');
  const mid_ = knobAt(0, 'mid');
  const m = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 });
  m.update([openHand(hi.cx, hi.cy)], 0, view);
  const s = m.update([hand(mid_.cx, mid_.cy)], 1, view);
  assert.deepEqual([...s.active], ['knob0mid']);
});

// Same pinch hand, but with the palm `len` (fraction of view height) long: smaller = farther from the camera.
function sizedHand(px, py, len, opts) {
  const lm = hand(px, py, opts);
  const ny = py / H;
  lm[0] = { ...lm[0], y: ny + 2 * len };
  lm[9] = { ...lm[9], y: ny + len };
  return lm;
}

test('a hand that is too far away is ignored: no grab, no hover, no press', () => {
  const k = knobAt(0, 'hi');
  const m = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 });
  let s;
  for (let i = 0; i < 5; i++) s = m.update([sizedHand(k.cx, k.cy, 0.05)], i / FPS, view);
  assert.equal(s.active.size, 0);
  assert.equal(s.hover.size, 0);
  assert.equal(s.hands[0].active, false);
  s = m.update([sizedHand(mid(A.play).x, mid(A.play).y, 0.05)], 1, view);
  assert.deepEqual(s.presses.play, [false, false]);
});

test('the same hand close enough works', () => {
  const k = knobAt(0, 'hi');
  const s = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 }).update([sizedHand(k.cx, k.cy, 0.15)], 0, view);
  assert.equal(s.hands[0].active, true);
  assert.deepEqual([...s.active], ['knob0hi']);
});

test('moving the hand away releases a grab; reach threshold is adjustable', () => {
  const k = knobAt(0, 'hi');
  const m = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 });
  m.update([sizedHand(k.cx, k.cy, 0.15)], 0, view);
  let s;
  for (let i = 1; i <= 45; i++) s = m.update([sizedHand(k.cx, k.cy, 0.05)], i / FPS, view);
  assert.equal(s.active.size, 0); // gone for good (a short dropout is tolerated, a long one is not)

  const strict = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 });
  strict.minReach = 0.2;
  assert.equal(strict.update([sizedHand(k.cx, k.cy, 0.15)], 0, view).active.size, 0);
  const lax = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 });
  lax.minReach = 0.05;
  assert.equal(lax.update([sizedHand(k.cx, k.cy, 0.08)], 0, view).active.size, 1);
});

test('reach has hysteresis: a hand just under the far limit stays engaged, but cannot engage there', () => {
  const k = knobAt(0, 'hi');
  const m = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 });
  const edge = m.minReach;
  m.update([sizedHand(k.cx, k.cy, edge * 1.2)], 0, view); // engaged
  for (let i = 1; i <= 20; i++) m.update([sizedHand(k.cx, k.cy, edge * 0.92)], i / FPS, view);
  assert.equal(m.update([sizedHand(k.cx, k.cy, edge * 0.92)], 21 / FPS, view).hands[0].active, true);
  const fresh_ = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 });
  assert.equal(fresh_.update([sizedHand(k.cx, k.cy, edge * 0.92)], 0, view).hands[0].active, false);
});

test('tilting the palm towards the camera (short length, full width) still counts as near', () => {
  const k = knobAt(0, 'hi');
  const lm = sizedHand(k.cx, k.cy, 0.05); // palm length foreshortened
  lm[5] = { ...lm[5], x: lm[5].x - 0.04 };
  lm[17] = { ...lm[17], x: lm[17].x + 0.04 }; // but palm width is still large
  assert.equal(new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 }).update([lm], 0, view).hands[0].active, true);
});

test('zones: far hands are "far", good hands "ok", hands too close "near"; far and near are ignored', () => {
  const k = knobAt(0, 'hi');
  const zone = (len) => new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 }).update([sizedHand(k.cx, k.cy, len)], 0, view);
  assert.equal(zone(0.05).hands[0].zone, 'far');
  assert.equal(zone(0.15).hands[0].zone, 'ok');
  const near = zone(0.3);
  assert.equal(near.hands[0].zone, 'near');
  assert.equal(near.hands[0].active, false);
  assert.equal(near.active.size, 0);
  assert.equal(near.hover.size, 0);
});

test('near limit has hysteresis and is adjustable', () => {
  const k = knobAt(0, 'hi');
  const m = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 });
  const edge = m.maxReach;
  m.update([sizedHand(k.cx, k.cy, edge * 0.9)], 0, view);
  let s;
  for (let i = 1; i <= 20; i++) s = m.update([sizedHand(k.cx, k.cy, edge * 1.08)], i / FPS, view);
  assert.equal(s.hands[0].zone, 'ok'); // slightly past the limit: still engaged
  const fresh_ = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 }).update([sizedHand(k.cx, k.cy, edge * 1.08)], 0, view);
  assert.equal(fresh_.hands[0].zone, 'near');
  const roomy = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 });
  roomy.maxReach = 0.8;
  assert.equal(roomy.update([sizedHand(k.cx, k.cy, 0.6)], 0, view).hands[0].zone, 'ok');
});

// Normalized (un-mirrored) camera coordinates for a given view pixel, for a mapper with this margin.
const camFor = (px, py, margin) => {
  const crop = 1 - 2 * margin;
  return { x: 1 - (margin + (px / W) * crop), y: margin + (py / H) * crop };
};
const handAtCamera = (cam) => {
  const lm = Array.from({ length: 21 }, () => ({ x: cam.x, y: cam.y + 0.2, z: 0 }));
  lm[0] = { x: cam.x, y: cam.y + 0.3, z: 0 };
  lm[9] = { x: cam.x, y: cam.y + 0.15, z: 0 };
  lm[4] = { x: cam.x - 0.001, y: cam.y, z: 0 };
  lm[8] = { x: cam.x + 0.001, y: cam.y, z: 0 };
  return lm;
};

test('with a margin, screen edges map to points well inside the camera frame', () => {
  const m = 0.12;
  for (const [px, py] of [[0, 0], [W, 0], [0, H], [W, H]]) {
    const cam = camFor(px, py, m);
    assert.ok(cam.x >= m - 1e-9 && cam.x <= 1 - m + 1e-9 && cam.y >= m - 1e-9 && cam.y <= 1 - m + 1e-9);
  }
  // and the mapping round-trips: the hand at that camera point lands on that screen pixel
  const info = analyzeHand(handAtCamera(camFor(900, 200, m)), W, H, m);
  assert.ok(Math.abs(info.point.x - 900) < 1 && Math.abs(info.point.y - 200) < 1, `${info.point.x},${info.point.y}`);
});

test('a hand outside the cropped area is tracked beyond the screen edge, not clamped', () => {
  const info = analyzeHand(handAtCamera({ x: 0.04, y: 0.5 }), W, H, 0.12); // 4% from the camera's left edge
  assert.ok(info.point.x > W, `${info.point.x}`); // mirrored: camera-left is screen-right, past the edge
});

test('controls at the screen corner are reachable with the hand well inside the camera frame', () => {
  const m = 0.12;
  const tempo = mid(B.tempo); // deck B's tempo slider, in the top-right corner of the screen
  const cam = camFor(tempo.x, tempo.y, m);
  const s = new GestureMapper({ refReach: 0.15, margin: m, confirmFrames: 1 }).update([handAtCamera(cam)], 0, view);
  assert.ok(s.active.has('tempo1'));
  assert.ok(cam.x > m && cam.x < 1 - m && cam.y > m, 'and the hand is inside the camera frame');
  // a margin-less mapper reads the same camera point somewhere else entirely
  const off = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 }).update([handAtCamera(cam)], 0, view);
  assert.equal(off.active.has('tempo1'), false);
});
test('reach (distance proxy) does not depend on the crop', () => {
  const lm = handAtCamera({ x: 0.5, y: 0.4 });
  const a = analyzeHand(lm, W, H, 0).reach;
  const b = analyzeHand(lm, W, H, 0.15).reach;
  assert.ok(Math.abs(a - b) < 1e-9, `${a} ${b}`);
});

test('pinch ratio and twist angle are unaffected by the crop', () => {
  const lm = handAtCamera({ x: 0.5, y: 0.4 });
  const a = analyzeHand(lm, W, H, 0);
  const b = analyzeHand(lm, W, H, 0.15);
  assert.ok(Math.abs(a.pinchRatio - b.pinchRatio) < 1e-9);
  assert.ok(Math.abs(a.roll - b.roll) < 1e-9);
});

test('the default mapper uses the default margin', () => {
  assert.equal(new GestureMapper().margin, DEFAULT_MARGIN);
});

test('knobs stick to the hand: it can wander far from the knob while twisting', () => {
  const lo = knobAt(0, 'lo');
  assert.ok(twist(lo, 60, { drift: 250 }).ch[0].lo > 0.6, 'followed the twist 250 px away from the knob');
  assert.ok(twist(lo, 60, { drift: -150 }).ch[0].lo > 0.6);
});

test('knobs stick through glitchy pinch frames and a short tracking dropout', () => {
  const lo = knobAt(0, 'lo');
  const m = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 });
  const base = -Math.PI / 2;
  const deg = (d) => base + (d * Math.PI) / 180;
  const open = (a) => {
    const lm = rolledHand(lo.cx, lo.cy, a);
    lm[4] = { ...lm[4], x: lm[4].x - 0.02 }; // thumb pulled away: pinch ratio ~0.45, wobble not release
    lm[8] = { ...lm[8], x: lm[8].x + 0.02 };
    return lm;
  };
  m.update([rolledHand(lo.cx, lo.cy, deg(0))], 0, view);
  let s;
  for (let i = 1; i <= 8; i++) s = m.update([rolledHand(lo.cx, lo.cy, deg(i * 4))], i / FPS, view);
  const mid1 = s.mixer.ch[0].lo;
  assert.ok(mid1 > 0.5);
  s = m.update([open(deg(36))], 9 / FPS, view); // two wobbly frames
  s = m.update([open(deg(40))], 10 / FPS, view);
  assert.equal(s.grabbed.length, 2);
  assert.ok(s.active.has('knob0lo'), 'still holding the knob');
  s = m.update([], 11 / FPS, view); // hand lost for a moment (wrist twist hides fingers)
  s = m.update([], 14 / FPS, view);
  assert.ok(s.active.has('knob0lo'), 'survives a 0.1 s dropout');
  for (let i = 15; i <= 22; i++) s = m.update([rolledHand(lo.cx, lo.cy, deg(40 + (i - 14) * 4))], i / FPS, view);
  assert.ok(s.mixer.ch[0].lo > mid1, `${s.mixer.ch[0].lo} should have kept rising past ${mid1}`);
});

test('a held grab tolerates the hand drifting a little outside the reach limits', () => {
  const k = knobAt(0, 'hi');
  const m = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 });
  m.update([sizedHand(k.cx, k.cy, 0.15)], 0, view);
  let s;
  for (let i = 1; i <= 30; i++) s = m.update([sizedHand(k.cx, k.cy, m.minReach * 0.8)], i / FPS, view); // "too far" but not by much
  assert.equal(s.hands[0].active, false);
  assert.ok(s.active.has('knob0hi'), 'the held knob is kept');
});

test('two hands hold both LO knobs at once, whatever order the detector lists them in', () => {
  const lo0 = knobAt(0, 'lo');
  const lo1 = knobAt(1, 'lo');
  const m = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 });
  const base = -Math.PI / 2;
  let s;
  for (let i = 0; i <= 15; i++) {
    const a = (i * 4 * Math.PI) / 180;
    const h0 = rolledHand(lo0.cx, lo0.cy, base + a); // clockwise
    const h1 = rolledHand(lo1.cx, lo1.cy, base - a); // anticlockwise
    s = m.update(i % 2 ? [h0, h1] : [h1, h0], i / FPS, view);
  }
  assert.ok(s.active.has('knob0lo') && s.active.has('knob1lo'));
  assert.ok(s.mixer.ch[0].lo > 0.6, `ch1 lo ${s.mixer.ch[0].lo}`);
  assert.ok(s.mixer.ch[1].lo < 0.4, `ch2 lo ${s.mixer.ch[1].lo}`);
});

test('when one hand drops out, its grab does not steal the other hand, and it resumes without a jump', () => {
  const lo0 = knobAt(0, 'lo');
  const lo1 = knobAt(1, 'lo');
  const m = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 });
  const base = -Math.PI / 2;
  const deg = (d) => (d * Math.PI) / 180;
  let s;
  const frame = (i, a0, a1) => {
    const hands = [];
    if (a0 !== null) hands.push(rolledHand(lo0.cx, lo0.cy, base + deg(a0)));
    if (a1 !== null) hands.push(rolledHand(lo1.cx, lo1.cy, base + deg(a1)));
    return m.update(hands, i / FPS, view);
  };
  for (let i = 0; i <= 6; i++) s = frame(i, i * 3, i * 3); // both twist clockwise together
  const before0 = s.mixer.ch[0].lo;
  const before1 = s.mixer.ch[1].lo;
  for (let i = 7; i <= 15; i++) s = frame(i, null, i * 3); // hand 1 vanishes for 0.3 s; hand 2 keeps twisting
  assert.equal(s.mixer.ch[0].lo, before0, 'ch1 lo must not move while its hand is gone');
  assert.ok(s.mixer.ch[1].lo > before1);
  const gone0 = s.mixer.ch[0].lo;
  s = frame(16, 70, 48); // hand 1 is back, having rotated a lot meanwhile
  assert.ok(Math.abs(s.mixer.ch[0].lo - gone0) < 0.02, `jumped to ${s.mixer.ch[0].lo} from ${gone0}`);
  for (let i = 17; i <= 22; i++) s = frame(i, 70 + (i - 16) * 3, 48 + (i - 16) * 3);
  assert.ok(s.mixer.ch[0].lo > gone0, 'and carries on turning afterwards');
});

test('calibratePinch: threshold sits between the firm-pinch and open readings', () => {
  const closed = Array.from({ length: 40 }, (_, i) => 0.15 + (i % 5) * 0.01); // firm pinch reads ~0.15-0.19
  const open = Array.from({ length: 40 }, (_, i) => 0.8 + (i % 5) * 0.02);
  const res = calibratePinch(closed, open);
  assert.ok(res.on > 0.19 && res.on < 0.4, `${res.on}`);
  assert.ok(res.on * 1.45 * 1.35 < res.open, 'even the clearly-open threshold stays below the open readings');
  assert.ok(res.on > res.closed, 'start threshold is above the firm-pinch readings');
});

test('calibratePinch refuses too little data or indistinguishable states', () => {
  const few = [0.1, 0.1, 0.1];
  const ok = Array.from({ length: 30 }, () => 0.8);
  assert.equal(calibratePinch(few, ok), null);
  assert.equal(calibratePinch(ok, few), null);
  assert.equal(calibratePinch(Array(30).fill(0.5), Array(30).fill(0.6)), null); // open barely differs from closed
});

test('a calibrated threshold is used for grabbing', () => {
  const closed = Array(30).fill(0.3); // this user\'s firm pinch reads high
  const open = Array(30).fill(0.9);
  const { on } = calibratePinch(closed, open);
  const p = mid(L.mixer.xfader);
  assert.equal(new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 }).update([gapHand(p.x, p.y, 0.3)], 0, view).active.has('xfader'), false); // default threshold misses it
  assert.equal(new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1, pinchOn: on }).update([gapHand(p.x, p.y, 0.3)], 0, view).active.has('xfader'), true);
});

test('a pinch slightly off a knob still grabs it (generous hit area)', () => {
  const k = knobAt(0, 'lo');
  const s = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 }).update([hand(k.cx + k.r * 1.6, k.cy + k.r * 0.8)], 0, view);
  assert.deepEqual([...s.active], ['knob0lo']);
});

test('armed control is sticky: the hover highlight does not flicker when the cursor wobbles between controls', () => {
  const hi = knobAt(0, 'hi');
  const mid_ = knobAt(0, 'mid');
  const m = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 });
  let s;
  for (let i = 0; i < 6; i++) s = m.update([openHand(hi.cx, hi.cy)], i / FPS, view);
  assert.deepEqual([...s.hover], ['knob0hi']);
  const between = (hi.cy + mid_.cy) / 2 + 5; // slightly nearer the MID knob, inside both areas
  s = m.update([openHand(hi.cx, between)], 6 / FPS, view);
  assert.deepEqual([...s.hover], ['knob0hi'], 'stays on HI');
  for (let i = 7; i < 40; i++) s = m.update([openHand(mid_.cx, mid_.cy)], i / FPS, view);
  assert.deepEqual([...s.hover], ['knob0mid'], 'moves on when clearly over MID');
});

test('tracking survives a fast hand: pinch frames keep counting while the hand moves', () => {
  const lo = knobAt(0, 'lo');
  const m = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 3 });
  let s;
  for (let i = 0; i < 5; i++) s = m.update([hand(lo.cx + i * 70, lo.cy)], i / FPS, view); // 2100 px/s sweep
  assert.ok(m.tracks.length === 1, `one hand, ${m.tracks.length} tracks`);
  assert.ok(s.active.has('knob0lo') || s.hands[0].track.pinchFrames >= 3);
});

test('status text explains what a hand is doing', () => {
  const lo = knobAt(0, 'lo');
  const m = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 });
  let s = m.update([gapHand(lo.cx, lo.cy, 0.5)], 0, view);
  assert.match(s.hands[0].status, /CH1 LO · pinch 0\.5\d \(needs < 0\.27\)/);
  s = m.update([hand(5, H - 5)], 1, view);
  assert.match(s.hands[0].status, /nothing under the cursor/);
  m.update([], 2, view);
  m.update([], 3, view);
  s = m.update([hand(lo.cx, lo.cy)], 4, view);
  assert.equal(s.hands[0].status, 'holding CH1 LO');
  assert.equal(controlName('tempo1'), 'DECK B TEMPO');
  assert.equal(controlName('play0'), 'DECK A START/STOP');
});

// Pinch hand whose thumb swings away by `dx` (normalized x) while the palm and index tip stay put: this is
// what opening the fingers looks like, and it moves the thumb-index midpoint without moving the palm.
function thumbAway(px, py, dx) {
  const lm = hand(px, py);
  lm[4] = { ...lm[4], x: lm[4].x - dx };
  return lm;
}

test('letting go of the tempo slider does not move it, however the fingers open', () => {
  const c = mid(A.tempo);
  const len = A.tempo.x1 - A.tempo.x0;
  const m = fresh();
  m.update([hand(c.x, c.y)], 0, view);
  let s;
  for (let i = 1; i <= 8; i++) s = m.update([hand(c.x + len * 0.2 * (i / 8), c.y)], i / FPS, view);
  for (let i = 9; i <= 30; i++) s = m.update([hand(c.x + len * 0.2, c.y)], i / FPS, view); // hand rests, smoothing settles
  const held = s.pitch[0];
  assert.ok(held > 0.02, `dragged: ${held}`);
  // the thumb swings away over a few frames, palm still: the pinch point shifts by up to ~100 px
  let t = 31;
  for (const dx of [0.012, 0.03, 0.06, 0.09]) s = m.update([thumbAway(c.x + len * 0.2, c.y, dx)], t++ / FPS, view);
  assert.ok(Math.abs(s.pitch[0] - held) < 1e-4, `value unchanged while letting go: ${s.pitch[0]} vs ${held}`);
  assert.equal(s.grabbed.length, 2);
  assert.equal(s.active.has('tempo0'), false, 'and it has let go');
});

test('a tempo slider follows the palm, not the thumb-index midpoint', () => {
  const c = mid(A.tempo);
  const m = fresh();
  m.update([hand(c.x, c.y)], 0, view);
  // the pinch point alone drifts 60 px sideways (thumb wanders) while the palm is still: no movement
  let s;
  for (let i = 1; i <= 10; i++) s = m.update([thumbAway(c.x, c.y, 0.005 * i)], i / FPS, view);
  assert.ok(Math.abs(s.pitch[0]) < 1e-9, `${s.pitch[0]}`);
});

test('relaxing the pinch a little (not opening wide) lets go after a short while', () => {
  const p = mid(L.mixer.xfader);
  const m = fresh();
  m.update([gapHand(p.x, p.y, 0.1)], 0, view);
  let s;
  for (let i = 1; i <= 6; i++) s = m.update([gapHand(p.x, p.y, 0.33)], i / FPS, view); // loosened, still under the release threshold
  assert.equal(s.active.has('xfader'), true, 'not yet');
  for (let i = 7; i <= 12; i++) s = m.update([gapHand(p.x, p.y, 0.33)], i / FPS, view);
  assert.equal(s.active.has('xfader'), false, 'released after ~8 loose frames');
  // a firm pinch with one loose blip never releases
  const k = fresh();
  k.update([gapHand(p.x, p.y, 0.1)], 0, view);
  for (let i = 1; i <= 30; i++) s = k.update([gapHand(p.x, p.y, i % 5 === 0 ? 0.33 : 0.12)], i / FPS, view);
  assert.equal(s.active.has('xfader'), true);
});

test('a control stops following the hand as soon as the pinch loosens (no drag while letting go)', () => {
  const lo = L.decks[0];
  const c = mid(lo.tempo);
  const m = fresh();
  m.update([hand(c.x, c.y)], 0, view);
  let s = m.update([hand(c.x + 40, c.y)], 1 / 30, view);
  const before = s.pitch[0];
  s = m.update([gapHand(c.x + 140, c.y, 0.36)], 2 / 30, view); // loosened past 1.3 x on while the hand moved a lot
  assert.equal(s.pitch[0], before);
});

test('the release threshold is tighter than before: a clearly relaxed hand releases without opening wide', () => {
  const m = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 });
  assert.ok(Math.abs(m.pinchOff - m.pinchOn * 1.45) < 1e-12);
  assert.ok(m.pinchOff < 0.42);
});

test('the touch plane is 30-40 cm: the default band and the distance estimate agree', () => {
  const m = new GestureMapper();
  assert.equal(m.minReach, DEFAULT_MIN_REACH);
  assert.equal(m.maxReach, DEFAULT_MAX_REACH);
  assert.ok(Math.abs(m.distanceCm(DEFAULT_REF_REACH) - REF_CM) < 1e-9);
  assert.ok(Math.abs(m.distanceCm(DEFAULT_MIN_REACH) - FAR_CM) < 1e-9);
  assert.ok(Math.abs(m.distanceCm(DEFAULT_MAX_REACH) - NEAR_CM) < 1e-9);
  assert.ok(m.distanceCm(0.2) > m.distanceCm(0.4), 'smaller = farther');
});

test('calibrating a reference reach re-centres the band on the user\'s comfortable distance', () => {
  const m = new GestureMapper();
  m.setReference(0.2);
  assert.ok(Math.abs(m.minReach - (0.2 * REF_CM) / FAR_CM) < 1e-12);
  assert.ok(Math.abs(m.maxReach - (0.2 * REF_CM) / NEAR_CM) < 1e-12);
  assert.ok(m.minReach < 0.2 && 0.2 < m.maxReach, 'the reference sits inside its own band');
  // a hand at exactly the reference size is engaged; one a quarter smaller or larger is not
  const k = knobAt(0, 'hi');
  const at = (len) => new GestureMapper({ refReach: 0.2, margin: 0, confirmFrames: 1 }).update([sizedHand(k.cx, k.cy, len)], 0, view).hands[0].zone;
  assert.equal(at(0.2), 'ok');
  assert.equal(at(0.2 * 0.75), 'far');
  assert.equal(at(0.2 * 1.25), 'near');
});

test('out-of-range hands say how far they are and which way to move', () => {
  const k = knobAt(0, 'hi');
  const m = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 });
  const far = m.update([sizedHand(k.cx, k.cy, 0.05)], 0, view).hands[0];
  assert.match(far.status, /^move closer \(\d+ cm\)$/);
  const near = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 }).update([sizedHand(k.cx, k.cy, 0.4)], 0, view).hands[0];
  assert.match(near.status, /^too close \(\d+ cm\)$/);
  assert.ok(far.cm > near.cm);
});

test('knob sweep is configurable (set by the twist calibration)', () => {
  const lo = knobAt(0, 'lo');
  const full = (sweep) => {
    const m = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 });
    m.knobSweep = sweep;
    return twist(lo, 40, { mapper: m }).ch[0].lo;
  };
  assert.ok(full(1.0) > full(2.4), 'a smaller sweep needs less twist for the same change');
});

test('all-in-one device: one chassis, deck | mixer | deck tile it with no gaps', () => {
  for (const [w, h] of [[1280, 720], [1920, 1080], [640, 480], [1024, 576]]) {
    const l = layout(w, h);
    const [a, b] = l.decks;
    const p = l.mixer.panel;
    assert.equal(a.section.x0, l.chassis.x0, 'deck A starts at the chassis edge');
    assert.ok(Math.abs(a.section.x1 - p.x0) < 1e-9, 'deck A ends where the mixer starts');
    assert.ok(Math.abs(b.section.x0 - p.x1) < 1e-9, 'deck B starts where the mixer ends');
    assert.equal(b.section.x1, l.chassis.x1, 'deck B ends at the chassis edge');
    for (const d of l.decks) {
      assert.ok(d.platter.cx - d.platter.r * 1.1 >= d.section.x0 && d.platter.cx + d.platter.r * 1.1 <= d.section.x1, `${w}x${h}: ring inside its section`);
      assert.ok(d.platter.cy + d.platter.r * 1.1 < l.chassis.y1 && d.platter.cy - d.platter.r * 1.1 > l.chassis.y0);
    }
  }
});

test('the mixer is compact and the records are bigger than before the merge', () => {
  const l = layout(1280, 720);
  const mixerW = l.mixer.panel.x1 - l.mixer.panel.x0;
  assert.ok(mixerW < 0.28 * 1280, `mixer ${mixerW}px wide`);
  assert.ok(l.decks[0].platter.r > 185, `record radius ${l.decks[0].platter.r}`); // was about 146, then 175
  assert.ok(Math.abs(l.decks[0].platter.r - l.decks[1].platter.r) < 1e-9 && Math.abs(l.decks[0].platter.cx + l.decks[1].platter.cx - 1280) < 1e-9, 'symmetric');
});

test('compact mixer keeps knobs a usable size and clear of each other', () => {
  for (const [w, h] of [[1280, 720], [1920, 1080]]) {
    const l = layout(w, h);
    const ks = l.mixer.knobs.filter((k) => k.ch === 0);
    assert.ok(ks[0].r >= h * 0.03 && ks[0].r <= h * 0.033, `${ks[0].r}`);
    for (let i = 1; i < ks.length; i++) assert.ok(ks[i].cy - ks[i - 1].cy > ks[i].r * 3);
    const [c0, c1] = [l.mixer.knobs.find((k) => k.ch === 0 && k.key === 'lo'), l.mixer.knobs.find((k) => k.ch === 1 && k.key === 'lo')];
    assert.ok(c1.cx - c0.cx > c0.r * 5, 'the two channels do not crowd each other');
  }
});

test('the mixer is symmetric about its centre line', () => {
  for (const [w, h] of [[1280, 720], [1920, 1080], [1024, 768], [640, 480]]) {
    const l = layout(w, h);
    const p = l.mixer.panel;
    const mx = (p.x0 + p.x1) / 2;
    const mirror = (x) => 2 * mx - x;
    const close = (a, b, what) => assert.ok(Math.abs(a - b) < 1e-6, `${w}x${h} ${what}: ${a} vs ${b}`);
    for (const key of ['trim', 'hi', 'mid', 'lo', 'color']) {
      const a = l.mixer.knobs.find((k) => k.ch === 0 && k.key === key);
      const b = l.mixer.knobs.find((k) => k.ch === 1 && k.key === key);
      close(mirror(a.cx), b.cx, `${key} knobs`);
      close(a.cy, b.cy, `${key} rows`);
    }
    close(mirror(l.mixer.faders[0].x0), l.mixer.faders[1].x1, 'faders');
    for (const [name, r] of [['meter', l.mixer.meter], ['crossfader', l.mixer.xfader], ['curve key', l.mixer.curve]]) {
      close((r.x0 + r.x1) / 2, mx, `${name} centred`);
    }
    close(l.decks[0].platter.cx + l.decks[1].platter.cx, w, 'records mirrored about the screen centre');
    close(mx, w / 2, 'mixer centred on screen');
  }
});

test('the records got the width the master section freed', () => {
  const l = layout(1280, 720);
  assert.ok(l.decks[0].platter.r >= 190, `${l.decks[0].platter.r}`);
});

// ---- EJECT and the modal track browser
const BR = L.browser;
const listX = (BR.list.x0 + BR.list.x1) / 2;
const rowY = (i, scroll = 0) => BR.list.y0 + (i - scroll + 0.5) * BR.rowH;
const browserMapper = (count = 30, scroll = 0) => {
  const m = fresh();
  m.browser = { count, scroll };
  m.update([], 0, view); // lets the mapper notice the browser is open
  return m;
};
// fingers open: the pinch ends after two open frames (one alone is taken for a glitch)
const lift = (m, t) => (m.update([gapHand(listX, 300, 0.9)], t - 0.02, view), m.update([gapHand(listX, 300, 0.9)], t, view));

test('each deck has an EJECT key beside START/STOP, inside its section and clear of everything else', () => {
  for (const [w, h] of [[1280, 720], [1024, 768], [640, 360]]) {
    const l = layout(w, h);
    l.decks.forEach((d) => {
      assert.ok(d.eject.x0 >= d.play.x1, 'beside, not on top of, START/STOP');
      assert.ok(d.eject.x1 <= d.section.x1 && d.eject.x0 >= d.section.x0, 'inside the deck section');
      assert.ok(d.eject.y0 > d.platter.cy + d.platter.r * 1.05, 'below the record');
      assert.ok(d.eject.x1 - d.eject.x0 > Math.min(h * 0.08, (d.section.x1 - d.section.x0) * 0.13) && d.eject.y1 - d.eject.y0 > h * 0.06, 'big enough to hit (the keys shrink a little in a squarer window)');
    });
  }
});

test('EJECT, START/STOP and the mode key are not pinchable: a pinch on them does nothing', () => {
  for (const rect of [A.eject, B.play, A.mode]) {
    const c = mid(rect);
    const s = fresh().update([hand(c.x, c.y)], 0, view);
    assert.equal(s.active.size, 0);
    assert.deepEqual([s.presses.eject, s.presses.play, s.presses.mode], [[false, false], [false, false], [false, false]]);
  }
});
test('with the browser closed the track list does not exist, and EJECT does nothing while it is open', () => {
  const closed = fresh();
  assert.deepEqual(closed.update([at({ x: listX, y: rowY(2) })], 0, view).ui.picks, []);
  const open = browserMapper();
  const press = open.update([at(mid(L.decks[0].eject))], 1, view).presses;
  assert.deepEqual(press.eject, [false, false]);
});

test('while the browser is open only it reacts: knobs, faders and records are inert', () => {
  const m = browserMapper();
  const lo = knobAt(0, 'lo');
  const s = m.update([hand(lo.cx, lo.cy)], 1, view);
  assert.ok(!s.active.has('knob0lo'), 'the knob under the panel is not grabbed (the pinch lands on the track list instead)');
  assert.deepEqual([...s.active], ['m:list']);
  const platter = m.update([hand(L.decks[0].platter.cx, L.decks[0].platter.cy)], 2, view);
  assert.deepEqual(platter.grabbed, [false, false]);
  assert.deepEqual(platter.nudge, [0, 0]);
  assert.deepEqual(platter.drag, [0, 0]);
});

test('opening the browser lets go of whatever was held, and closing restores normal control', () => {
  const m = fresh();
  const lo = knobAt(0, 'lo');
  m.update([hand(lo.cx, lo.cy)], 0, view);
  assert.ok(m.update([hand(lo.cx, lo.cy)], 1 / 30, view).active.has('knob0lo'));
  m.browser = { count: 5, scroll: 0 };
  const during = m.update([hand(lo.cx, lo.cy)], 2 / 30, view);
  assert.ok(!during.active.has('knob0lo'), 'the held knob was let go');
  m.browser = null;
  m.update([], 1, view);
  m.update([], 1.5, view);
  assert.ok(m.update([hand(lo.cx, lo.cy)], 2, view).active.has('knob0lo'));
});

test('tapping a track (pinch and let go without moving) picks that row', () => {
  const m = browserMapper();
  m.update([hand(listX, rowY(3))], 0.1, view);
  m.update([hand(listX, rowY(3))], 0.13, view);
  const s = lift(m, 0.2);
  assert.deepEqual(s.ui.picks, [3]);
});

test('the row picked accounts for the current scroll', () => {
  const m = browserMapper(40, 12.4);
  m.update([hand(listX, rowY(15, 12.4))], 0.1, view);
  assert.deepEqual(lift(m, 0.2).ui.picks, [15]);
});

test('tapping below the last track, or holding too long, picks nothing', () => {
  const m = browserMapper(2);
  m.update([hand(listX, rowY(5))], 0.1, view);
  assert.deepEqual(lift(m, 0.2).ui.picks, [], 'no track there');
  const slow = browserMapper();
  slow.update([hand(listX, rowY(2))], 0.1, view);
  for (let i = 1; i <= 30; i++) slow.update([hand(listX, rowY(2))], 0.1 + i / 30, view);
  assert.deepEqual(lift(slow, 2).ui.picks, [], 'a long press is not a tap');
});

test('dragging the list scrolls it like a touch screen, and is not a tap', () => {
  const m = browserMapper();
  let total = 0;
  m.update([hand(listX, rowY(5))], 0.1, view);
  for (let i = 1; i <= 20; i++) total += m.update([hand(listX, rowY(5) - (BR.rowH * 3 * i) / 20)], 0.1 + i / 30, view).ui.scroll;
  for (let i = 21; i <= 30; i++) total += m.update([hand(listX, rowY(5) - BR.rowH * 3)], 0.1 + i / 30, view).ui.scroll; // let the smoothing settle
  assert.ok(Math.abs(total - 3) < 0.25, `scrolled ${total} rows for a 3-row drag up`);
  assert.deepEqual(lift(m, 1.5).ui.picks, [], 'a drag does not pick a track');
  // dragging down scrolls back
  let back = 0;
  m.update([], 2, view);
  m.update([], 2.5, view);
  m.update([hand(listX, rowY(2))], 3, view);
  for (let i = 1; i <= 20; i++) back += m.update([hand(listX, rowY(2) + (BR.rowH * 2 * i) / 20)], 3 + i / 30, view).ui.scroll;
  assert.ok(back < -1, `${back}`);
});

test('the page and close buttons are one-shot presses', () => {
  const m = browserMapper();
  const press = (name, t) => m.update([at(mid(BR.buttons[name]))], t, view).ui.presses;
  assert.deepEqual(press('down', 1), ['down']);
  assert.deepEqual(m.update([at(mid(BR.buttons.down))], 1.03, view).ui.presses, [], 'not repeated while held');
  m.update([], 2, view);
  m.update([], 2.5, view);
  assert.deepEqual(press('up', 3), ['up']);
  m.update([], 4, view);
  m.update([], 4.5, view);
  assert.deepEqual(press('close', 5), ['close']);
});

test('the track under a free hand is highlighted', () => {
  const m = browserMapper(30, 2);
  let s;
  for (let i = 0; i < 6; i++) s = m.update([openHand(listX, rowY(6, 2))], 1 + i / FPS, view);
  assert.equal(s.ui.hoverRow, 6);
  assert.ok(s.hover.has('m:list'));
  const none = m.update([], 5, view);
  assert.equal(none.ui.hoverRow, null);
});

test('rowAt maps heights to rows and rejects outside the list', () => {
  assert.equal(rowAt(BR.list.y0 - 1, BR, 0, 10), null);
  assert.equal(rowAt(BR.list.y1, BR, 0, 10), null);
  assert.equal(rowAt(BR.list.y0 + 1, BR, 0, 10), 0);
  assert.equal(rowAt(BR.list.y0 + BR.rowH * 1.01, BR, 0, 10), 1);
  assert.equal(rowAt(BR.list.y0 + BR.rowH * 1.01, BR, 3, 10), 4);
  assert.equal(rowAt(BR.list.y0 + BR.rowH * 5.5, BR, 0, 3), null, 'past the last track');
});

// A pinch that is still held when the browser opens or closes must be released before it can grab again; otherwise
// letting go of EJECT would "tap" whatever track is under the hand and load it by accident.
test('a pinch held while the browser opens does not grab the list or tap a track when it is released', () => {
  const m = fresh();
  const eject = mid(L.decks[0].eject);
  m.update([hand(eject.x, eject.y)], 0, view); // pinching EJECT
  m.browser = { count: 30, scroll: 0 }; // the page opens the browser
  for (let i = 1; i <= 8; i++) {
    const s = m.update([hand(eject.x, eject.y)], i / FPS, view);
    assert.equal(s.active.size, 0, 'the held pinch grabs nothing');
    assert.deepEqual(s.ui.picks, []);
  }
  const released = m.update([gapHand(eject.x, eject.y, 0.9)], 0.4, view);
  assert.deepEqual(released.ui.picks, [], 'letting go taps nothing');
  // after letting go, a fresh pinch works normally
  m.update([hand(listX, rowY(2))], 0.5, view);
  assert.ok(m.update([hand(listX, rowY(2))], 0.53, view).active.has('m:list'));
});

test('a pinch held while the browser closes does not grab whatever is under it', () => {
  const m = browserMapper();
  const close = mid(BR.buttons.close);
  assert.deepEqual(m.update([hand(close.x, close.y)], 1, view).ui.presses, ['close']);
  m.browser = null; // the page closes it
  for (let i = 1; i <= 6; i++) {
    const s = m.update([hand(close.x, close.y)], 1 + i / FPS, view);
    assert.equal(s.active.size, 0, 'nothing under the still-held pinch is grabbed');
    assert.deepEqual(s.presses.eject, [false, false]);
  }
  m.update([gapHand(close.x, close.y, 0.9)], 2, view); // fingers open
  const lo = knobAt(0, 'lo');
  m.update([hand(lo.cx, lo.cy)], 2.5, view);
  assert.ok(m.update([hand(lo.cx, lo.cy)], 2.53, view).active.has('knob0lo'), 'normal control is back after the release');
});

test('the lockout only affects the hand that was pinching: the other hand works at once', () => {
  const m = fresh();
  const eject = mid(L.decks[0].eject);
  m.update([hand(eject.x, eject.y)], 0, view);
  m.browser = { count: 30, scroll: 0 };
  const other = { x: listX + 40, y: rowY(3) };
  let s;
  for (let i = 1; i <= 3; i++) s = m.update([hand(eject.x, eject.y), hand(other.x, other.y)], i / FPS, view);
  assert.ok(s.active.has('m:list'), 'the second hand grabs the list');
  assert.equal(s.active.size, 1);
});

test('each deck has a display strip along the bottom of its section, clear of START/STOP, EJECT and the edges', () => {
  for (const [w, h] of [[1280, 720], [1024, 768], [640, 360], [1920, 1080]]) {
    const l = layout(w, h);
    l.decks.forEach((d) => {
      const r = d.display;
      assert.ok(r.x0 >= d.section.x0 && r.x1 <= d.section.x1, 'inside its section');
      assert.ok(r.y1 <= l.chassis.y1 && r.y1 - r.y0 >= h * 0.025, 'inside the chassis and tall enough to read');
      assert.ok(r.y0 >= d.play.y1 - h * 0.01, 'below the START/STOP button');
      assert.ok(r.y0 >= d.eject.y1, 'below the EJECT key');
      assert.ok(r.x1 - r.x0 > (d.section.x1 - d.section.x0) * 0.8, 'wide enough for a track name');
    });
  }
});

// ---------------------------------------------------------------------------------------------------------------
// Records: a flat hand (four fingers together) pushed toward the camera. Pressure comes from depth, and what it does
// depends on the deck's mode: 'vinyl' (slow, then hold and scratch) or 'bend' (friction nudges the speed).

// Apparent hand size (fraction of the view height) for a given pressure with the test mappers' reference 0.15:
// pressure 0 is the surface (35 cm), pressure 1 is TOUCH_DEPTH_CM closer.
const reachFor = (p) => (0.15 * REF_CM) / (REF_CM - TOUCH_DEPTH_CM * p);

// A flat hand: four fingers extended and together, the middle of the fingertips (the "pad") at view pixel (px, py).
// `spread` widens the fingers (1 = together), `fist` curls them. The wrist-to-knuckle length gives the apparent size.
function flatHand(px, py, { reach = 0.15, spread = 1, fist = false } = {}) {
  const n = (x, y) => ({ x: 1 - x / W, y: y / H, z: 0 });
  const s = 0.04 * H * (reach / 0.15); // knuckle spacing
  // wrist-to-fingertip length such that the wrist-to-middle-knuckle distance (0.45 of it, plus the knuckle's sideways
  // offset of s/2) is exactly `reach` of the view height
  const len = Math.sqrt((reach * H) ** 2 - (0.5 * s) ** 2) / 0.45;
  const lm = Array.from({ length: 21 }, () => n(px, py + len));
  lm[0] = n(px, py + len);
  const xs = [-1.5, -0.5, 0.5, 1.5];
  [5, 9, 13, 17].forEach((k, i) => (lm[k] = n(px + xs[i] * s, py + len - 0.45 * len)));
  // the tips: the index and middle fingertips are centred on the touch point (px, py)
  const txs = [-0.5, 0.5, 1.5, 2.5];
  [8, 12, 16, 20].forEach((k, i) => (lm[k] = n(px + txs[i] * s * 0.8 * spread, fist ? py + len * 0.52 : py)));
  lm[4] = n(px - 3 * s, py + len * 0.5); // thumb at the side, far from the index fingertip
  return lm;
}

// Hold a flat hand on `deck` at `pressure` for `frames` frames; optionally moving the pad around the record.
function press(m, deck, pressure, { frames = 25, t0 = 0, degPerFrame = 0, radius = 0.6, startDeg = 0, spread, fist } = {}) {
  const { cx, cy, r } = deck.platter;
  let s;
  for (let i = 0; i < frames; i++) {
    const a = ((startDeg + degPerFrame * i) * Math.PI) / 180;
    s = m.update([flatHand(cx + Math.cos(a) * r * radius, cy + Math.sin(a) * r * radius, { reach: reachFor(pressure), spread, fist })], t0 + i / FPS, view);
  }
  return s;
}
const NOMINAL_DEG_PER_FRAME = ((NOMINAL_OMEGA / FPS) * 180) / Math.PI;

test('finger shape: together and extended is a flat hand; spread fingers and a fist are not', () => {
  const shape = (lm) => analyzeHand(lm, W, H, 0).fingers;
  const flat = shape(flatHand(500, 300));
  assert.ok(flat.extended && flat.gap < 0.36, `${JSON.stringify(flat)}`);
  const spread = shape(flatHand(500, 300, { spread: 2.6 }));
  assert.ok(spread.extended && spread.gap > 0.5, 'fingers apart: not together');
  const fist = shape(flatHand(500, 300, { fist: true }));
  assert.equal(fist.extended, false, 'curled fingers are not extended, even though the tips are close together');
  assert.ok(fingerShape(Array.from({ length: 21 }, () => ({ x: 0, y: 0, z: 0 }))).gap >= 0, 'degenerate input does not throw');
});

test('a flat hand at the surface only hovers; pushing toward the camera touches, and pressure follows the depth', () => {
  const at = (p) => press(fresh(), A, p).touch[0];
  assert.equal(at(0).contact, false, 'at the surface: hovering');
  assert.equal(at(0.02).contact, false, 'a hair past it: still below the touch threshold');
  assert.ok(at(0.5).contact);
  const p = [0.25, 0.5, 0.75, 1].map((x) => at(x).pressure);
  p.forEach((v, i) => assert.ok(Math.abs(v - [0.25, 0.5, 0.75, 1][i]) < 0.03, `pressure ${v}`));
  assert.ok(p[0] < p[1] && p[1] < p[2] && p[2] < p[3], 'more depth, more pressure');
});

test('only a few centimetres matter: the whole range of pressure is TOUCH_DEPTH_CM deep, from the surface', () => {
  assert.equal(TOUCH_DEPTH_CM, 4);
  const pressure = (cm) => {
    const m = fresh();
    const { cx, cy } = A.platter;
    let s;
    for (let i = 0; i < 20; i++) s = m.update([flatHand(cx + 60, cy, { reach: reachAt(cm) })], i / FPS, view);
    return s.touch[0].pressure;
  };
  assert.equal(pressure(38), 0, 'far side of the band');
  assert.equal(pressure(32), 0, 'in front of the surface');
  assert.equal(pressure(30), 0, 'at the surface');
  assert.ok(Math.abs(pressure(28) - 0.5) < 0.03, `${pressure(28)}`);
  assert.ok(Math.abs(pressure(26) - 1) < 0.03, `${pressure(26)}`);
});
test('a hand that is too far (grey) or too close (red) does not touch, even when it is flat', () => {
  const m = fresh();
  const { cx, cy } = A.platter;
  let s;
  for (let i = 0; i < 10; i++) s = m.update([flatHand(cx + 60, cy, { reach: 0.07 })], i / FPS, view);
  assert.equal(s.hands[0].zone, 'far');
  assert.equal(s.touch[0].contact, false);
  const near = fresh();
  for (let i = 0; i < 10; i++) s = near.update([flatHand(cx + 60, cy, { reach: 0.3 })], i / FPS, view);
  assert.equal(s.hands[0].zone, 'near');
  assert.equal(s.touch[0].contact, false);
});

test('the hand has to be over a record, and a different deck is not touched', () => {
  const m = fresh();
  const s = press(m, A, 0.8);
  assert.equal(s.touch[0].contact, true);
  assert.equal(s.touch[1].contact, false, 'the other record is untouched');
  const out = fresh();
  const { cx, cy, r } = A.platter;
  let t;
  for (let i = 0; i < 20; i++) t = out.update([flatHand(cx + r * 1.4, cy, { reach: reachFor(0.8) })], i / FPS, view);
  assert.equal(t.touch[0].contact, false, 'pressed beside the record: nothing');
});

test('only four fingers together touch: a spread hand or a fist pressed just as hard does nothing', () => {
  assert.equal(press(fresh(), A, 1, { spread: 2.6 }).touch[0].contact, false);
  assert.equal(press(fresh(), A, 1, { fist: true }).touch[0].contact, false);
  assert.equal(press(fresh(), A, 1).touch[0].contact, true);
});

test('a flat hand pressed on the record does not also press the controls under it', () => {
  const s = press(fresh(), A, 0.8);
  assert.equal(s.active.size, 0);
  assert.deepEqual(s.presses.play, [false, false]);
});

// ---- BEND (the default): friction pulls the speed toward the hand's, within +-NUDGE_MAX, scaled by pressure
test('the decks start in BEND mode', () => {
  const s = fresh().update([], 0, view);
  assert.deepEqual(s.mode, ['bend', 'bend']);
});

test('bend: a resting hand slows the record, more the harder it presses, never holds it', () => {
  const nudge = (p) => press(fresh(), A, p).nudge[0];
  assert.ok(Math.abs(nudge(1) + NUDGE_MAX) < 0.004, `${nudge(1)}`);
  assert.ok(Math.abs(nudge(0.5) + NUDGE_MAX * 0.5) < 0.004, `${nudge(0.5)}`);
  assert.ok(nudge(0.25) > nudge(0.5) && nudge(0.5) > nudge(1), 'harder = slower');
  const s = press(fresh(), A, 1);
  assert.deepEqual(s.grabbed, [false, false], 'bend mode never holds the record');
  assert.deepEqual(s.drag, [0, 0]);
  assert.deepEqual(s.jogRate, [0, 0]);
});

test('bend: sweeping clockwise at the record\'s own speed gives the full speed-up (half that speed is neutral)', () => {
  const nudge = (rate, p = 1) => press(fresh(), A, p, { degPerFrame: NOMINAL_DEG_PER_FRAME * rate, frames: 70 }).nudge[0];
  assert.ok(Math.abs(nudge(0.5)) < 0.012, `half speed is neutral: ${nudge(0.5)}`);
  assert.ok(nudge(1) > NUDGE_MAX * 0.85, `at the record's own speed: ${nudge(1)}`);
  assert.ok(nudge(0.75) > 0.02 && nudge(0.75) < nudge(1), `in between: ${nudge(0.75)}`);
  assert.ok(nudge(2) <= NUDGE_MAX + 1e-9 && nudge(4) <= NUDGE_MAX + 1e-9, 'capped at the pitch-bend range');
  assert.ok(nudge(-1) < -NUDGE_MAX * 0.85, 'sweeping anticlockwise slows it');
  assert.ok(nudge(1, 0.5) < nudge(1, 1) && nudge(1, 0.5) > 0.02, 'with less pressure the push has less effect');
});

test('bend: the speed-up is reachable with an ordinary sweep (about 8 cm per second of hand movement)', () => {
  // the record's own speed is 33 1/3 rpm: at 60% of the record radius that is only a few hundred pixels per second
  const { r } = A.platter;
  const pxPerSecond = NOMINAL_OMEGA * r * 0.6;
  assert.ok(pxPerSecond < 450, `${pxPerSecond} px/s on screen`);
  assert.ok(press(fresh(), A, 1, { degPerFrame: NOMINAL_DEG_PER_FRAME, frames: 70 }).nudge[0] > 0);
});

test('bend: lifting the hand lets go at once', () => {
  const m = fresh();
  press(m, A, 1);
  assert.ok(m.update([flatHand(A.platter.cx + 60, A.platter.cy, { reach: reachFor(1) })], 1, view).nudge[0] < 0);
  assert.deepEqual(m.update([], 1.05, view).nudge, [0, 0]);
});

// ---- VINYL: a light touch drags, a firm press holds the record to the hand so turning the hand scratches
test('vinyl: a light touch drags the record, more the harder it presses, without holding it', () => {
  const drag = (p) => {
    const m = fresh();
    m.toggleMode(0);
    return press(m, A, p);
  };
  const ds = [0.1, 0.2, 0.3, 0.4].map((p) => drag(p).drag[0]);
  assert.ok(ds.every((d, i) => d > 0 && d < 1 && (i === 0 || d > ds[i - 1])), `${ds}`);
  const s = drag(0.3);
  assert.deepEqual(s.grabbed, [false, false], 'not held yet');
  assert.deepEqual(s.nudge, [0, 0]);
  assert.equal(s.jogRate[0], 0);
});

test('vinyl: a firm press holds the record, and turning the hand turns the record (scratch)', () => {
  const rate = (deg) => {
    const m = fresh();
    m.toggleMode(0);
    return press(m, A, 0.8, { degPerFrame: deg, frames: 80 });
  };
  const still = rate(0);
  assert.equal(still.grabbed[0], true);
  assert.ok(Math.abs(still.jogRate[0]) < 0.1, `held still: the record stops (${still.jogRate[0]})`);
  assert.equal(still.drag[0], 0);
  const cw = rate(NOMINAL_DEG_PER_FRAME);
  assert.ok(Math.abs(cw.jogRate[0] - 1) < 0.2, `clockwise at the record's own speed: ${cw.jogRate[0]}`);
  assert.ok(rate(-NOMINAL_DEG_PER_FRAME * 2).jogRate[0] < -1.5, 'anticlockwise, fast: backwards');
  assert.deepEqual(rate(NOMINAL_DEG_PER_FRAME).grabbed, [true, false], 'only that deck');
});

test('vinyl: the hold has hysteresis: it grips at LOCK_ON and lets go well below it', () => {
  const m = fresh();
  m.toggleMode(0);
  const hold = (p, t0) => press(m, A, p, { frames: 25, t0 }).grabbed[0];
  assert.equal(hold(0.2, 0), false);
  assert.equal(hold(LOCK_ON + 0.15, 1), true, 'pressed past LOCK_ON');
  assert.equal(hold(0.35, 2), true, 'eased off a little: still held');
  assert.equal(hold(0.15, 3), false, 'eased off a lot: let go');
  assert.equal(hold(0.35, 4), false, 'and it does not re-grip until LOCK_ON is reached again');
});

test('vinyl: a held record survives one lost frame but not a real lift', () => {
  const m = fresh();
  m.toggleMode(0);
  press(m, A, 0.8, { frames: 25, t0: 0 }); // the last frame with a hand is at 24/30 s
  assert.equal(m.update([], 25 / 30, view).grabbed[0], true, 'one dropped frame');
  assert.equal(m.update([], 26 / 30, view).grabbed[0], true, 'two');
  const gone = m.update([], 1.4, view);
  assert.equal(gone.grabbed[0], false);
  assert.equal(gone.jogRate[0], 0);
});

test('both records can be held and scratched at once, one hand each, in opposite directions', () => {
  const m = fresh();
  m.toggleMode(0);
  m.toggleMode(1);
  let s;
  for (let i = 0; i < 80; i++) {
    const a = (NOMINAL_DEG_PER_FRAME * i * Math.PI) / 180;
    const pa = [A.platter.cx + A.platter.r * 0.6 * Math.cos(a), A.platter.cy + A.platter.r * 0.6 * Math.sin(a)];
    const pb = [B.platter.cx + B.platter.r * 0.6 * Math.cos(-a), B.platter.cy + B.platter.r * 0.6 * Math.sin(-a)];
    s = m.update([flatHand(...pa, { reach: reachFor(0.8) }), flatHand(...pb, { reach: reachFor(0.8) })], i / FPS, view);
  }
  assert.deepEqual(s.grabbed, [true, true]);
  assert.ok(s.jogRate[0] > 0.7 && s.jogRate[1] < -0.7, `${s.jogRate}`);
});

test('two hands on the same record: the harder press counts', () => {
  const m = fresh();
  let s;
  const { cx, cy, r } = A.platter;
  for (let i = 0; i < 25; i++) s = m.update([flatHand(cx - r * 0.5, cy, { reach: reachFor(0.3) }), flatHand(cx + r * 0.5, cy, { reach: reachFor(0.9) })], i / FPS, view);
  assert.ok(Math.abs(s.touch[0].pressure - 0.9) < 0.04, `${s.touch[0].pressure}`);
});

// ---- the VINYL / BEND key
test('the mode key toggles that deck between BEND and VINYL, once per poke', () => {
  const m = fresh();
  const key = mid(A.mode);
  const first = jab(m, key.x, key.y);
  assert.deepEqual(first.at(-1).mode, ['vinyl', 'bend']);
  assert.equal(first.flatMap((s) => s.presses.mode[0]).filter(Boolean).length, 1, 'one press, not repeated while the finger stays');
  const second = jab(m, key.x, key.y, { t0: first.t + 2 });
  assert.deepEqual(second.at(-1).mode, ['bend', 'bend'], 'a second poke goes back');
  const other = jab(m, mid(B.mode).x, mid(B.mode).y, { t0: second.t + 2 });
  assert.deepEqual(other.at(-1).mode, ['bend', 'vinyl'], 'the other deck has its own mode');
});
test('toggleMode lets go of a held record so the new mode starts clean', () => {
  const m = fresh();
  m.toggleMode(0); // vinyl
  assert.equal(press(m, A, 0.8).grabbed[0], true);
  m.toggleMode(0); // back to bend
  const s = m.update([flatHand(A.platter.cx + 60, A.platter.cy, { reach: reachFor(0.8) })], 2, view);
  assert.equal(s.grabbed[0], false);
});

test('the mode key sits left of START/STOP, inside the deck section and clear of the other keys', () => {
  for (const [w, h] of [[1280, 720], [1024, 768], [640, 360], [1920, 1080]]) {
    for (const d of layout(w, h).decks) {
      assert.ok(d.mode.x1 <= d.play.x0, 'left of START/STOP');
      assert.ok(d.mode.x0 >= d.section.x0, 'inside the section');
      assert.ok(d.eject.x0 >= d.play.x1, 'EJECT is on the other side');
      assert.ok(d.cue.x1 <= d.play.x0 && d.cue.x0 >= d.mode.x1, 'CUE sits between the mode key and START/STOP');
      assert.ok(d.eject.x1 <= d.section.x1, 'EJECT inside the section');
      assert.ok(d.mode.y0 > d.platter.cy + d.platter.r * 1.05, 'below the record');
      assert.ok(d.mode.x1 - d.mode.x0 > Math.min(h * 0.08, (d.section.x1 - d.section.x0) * 0.13), 'big enough to hit');
    }
  }
});

// ---- guidance and the other modes of the app
test('the hint text says what a flat hand is doing, or what it needs to do', () => {
  const hover = press(fresh(), A, 0).hands[0].status;
  assert.match(hover, /DECK A: fingers together ✓ · push \d+\.\d cm closer to the camera to touch/);
  const bend = press(fresh(), A, 0.5).hands[0].status;
  assert.match(bend, /DECK A slowing it -\d\.\d% \(sweep clockwise to speed it up\) · pressure 5\d%/);
  const push = press(fresh(), A, 0.8, { degPerFrame: NOMINAL_DEG_PER_FRAME, frames: 70 }).hands[0].status;
  assert.match(push, /DECK A speeding it up \+?\d\.\d% · pressure 8\d%/);
  const steady = press(fresh(), A, 0.8, { degPerFrame: NOMINAL_DEG_PER_FRAME * 0.5, frames: 70 }).hands[0].status;
  assert.match(steady, /DECK A holding its speed/);
  const m = fresh();
  m.toggleMode(0);
  assert.match(press(m, A, 0.2).hands[0].status, /DECK A slowing it/);
  assert.match(press(fresh(), A, 0).hands[0].status, /DECK A/);
  const m2 = fresh();
  m2.toggleMode(0);
  assert.match(press(m2, A, 0.9).hands[0].status, /holding it: turn your hand to scratch/);
});

test('while the track browser is open, records are inert', () => {
  const m = fresh();
  m.browser = { count: 10, scroll: 0 };
  const s = press(m, A, 1);
  assert.equal(s.touch[0].contact, false);
  assert.deepEqual([s.nudge, s.drag, s.grabbed], [[0, 0], [0, 0], [false, false]]);
});

test('the control names include the mode key', () => {
  assert.equal(controlName('mode1'), 'DECK B VINYL/BEND');
});

// ---- explaining why a flat hand is not working
const statusOf = (lm, m = fresh()) => m.update([lm], 0, view).hands[0].status;
const onRecord = (opts) => flatHand(A.platter.cx + 60, A.platter.cy, opts);

test('hint: curled fingers over a record are called out', () => {
  assert.match(statusOf(onRecord({ fist: true })), /DECK A: straighten your four fingers/);
});

test('hint: spread fingers over a record show the measured gap and the limit', () => {
  const text = statusOf(onRecord({ spread: 2.6 }));
  assert.match(text, /DECK A: put your four fingers together \(gap 0\.\d\d, needs under 0\.55\)/);
  const gap = Number(text.match(/gap (\d\.\d\d)/)[1]);
  assert.ok(gap > 0.55, `${gap}`);
});

test('hint: four fingers together but not pushed in: how many cm to go, shrinking as you approach', () => {
  const cm = (reach) => Number(statusOf(onRecord({ reach })).match(/push (\d+\.\d) cm/)[1]);
  const far = cm(0.15 * 0.9); // 38.9 cm: the surface is at 35
  const near = cm(0.15 * 0.97);
  assert.ok(far > near && near > 0, `${far} then ${near}`);
  assert.ok(Math.abs(far - 3.9) < 0.3, `${far}`);
});

test('hint: nothing about records when the hand is not over one, or is pinching', () => {
  const away = statusOf(flatHand(W / 2, H * 0.3, {}));
  assert.doesNotMatch(away, /DECK/);
  const pinch = statusOf(hand(A.platter.cx + 60, A.platter.cy));
  assert.doesNotMatch(pinch, /straighten|put your four fingers|push/);
});

test('fingers that are only a little apart still count as together (the limit is not razor thin)', () => {
  assert.ok(press(fresh(), A, 0.8, { spread: 1.3 }).touch[0].contact, 'natural, slightly relaxed fingers');
  assert.ok(!press(fresh(), A, 0.8, { spread: 2.2 }).touch[0].contact, 'clearly spread fingers do not');
});

test('the flat-hand flag is exposed per hand, for drawing the fingertips', () => {
  const s = fresh().update([onRecord({}), flatHand(W - 100, 100, { spread: 2.6 })], 0, view);
  assert.deepEqual(s.hands.map((h) => h.flat), [true, false]);
});

test('the "together" limit is a setting: a calibrated flat hand moves it, and the hysteresis follows', () => {
  const m = fresh();
  assert.equal(m.flatOn, DEFAULT_FLAT_ON);
  assert.ok(Math.abs(m.flatOff - m.flatOn * 1.3) < 1e-12);
  // a hand with fingers about 0.35 apart is flat under the default limit, but not for a user calibrated to a strict 0.3
  const loose = (limit) => {
    const mm = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1, flatOn: limit });
    return press(mm, A, 0.8, { spread: 1.35 }).touch[0].contact; // spread 1.35 reads ~0.36
  };
  assert.equal(loose(0.55), true);
  assert.equal(loose(0.3), false);
});

test('the measured finger gap is the average, in the image plane: depth noise and one outlier finger do not decide it', () => {
  const lm = flatHand(500, 300);
  const base = analyzeHand(lm, W, H, 0).fingers.gap;
  // push one fingertip far away in depth only (z): the gap must not change
  const noisy = lm.map((p) => ({ ...p }));
  noisy[20] = { ...noisy[20], z: 0.3 };
  noisy[8] = { ...noisy[8], z: -0.3 };
  assert.ok(Math.abs(analyzeHand(noisy, W, H, 0).fingers.gap - base) < 1e-9, 'depth does not enter the gap');
  // moving only the little fingertip sideways changes the average by a third of what it would change the maximum
  const wide = lm.map((p) => ({ ...p }));
  wide[20] = { ...wide[20], x: wide[20].x - 0.05 };
  const after = analyzeHand(wide, W, H, 0).fingers.gap;
  assert.ok(after > base && after < base + 0.5);
});

// ---------------------------------------------------------------------------------------------------------------
// The poke: a pointing index finger (the others curled, thumb tucked) that jabs a few cm toward the camera is a click.

// A pointing hand with the index fingertip at view pixel (px, py) and the given apparent size.
// `flex` (0..1) curls the index finger toward the camera: its tip comes ~4 cm closer than its knuckle (depth) and
// moves toward the palm, so the finger looks shorter (about 30% at 1). `zNoise` adds depth jitter (cm) to the tip.
function pointHand(px, py, { reach = 0.15, flex = 0, zNoise = 0, fingerRatio } = {}) {
  const n = (x, y) => ({ x: 1 - x / W, y: y / H, z: 0 });
  const s = 0.04 * H * (reach / 0.15);
  const len = Math.sqrt((reach * H) ** 2 - (0.5 * s) ** 2) / 0.45;
  const lm = Array.from({ length: 21 }, () => n(px, py + len));
  lm[0] = n(px, py + len);
  const xs = [-1.5, -0.5, 0.5, 1.5];
  [5, 9, 13, 17].forEach((k, i) => (lm[k] = n(px + xs[i] * s, py + len - 0.45 * len)));
  lm[8] = n(px, py + flex * 0.3 * 0.55 * len); // the index finger is extended: its tip is the pointer
  const sizePx = reach * H;
  lm[8].z = ((-flex * 4 + zNoise) * sizePx) / (W * 9.5); // normalised depth, same scale as x: 4 cm at full flex
  if (fingerRatio) lm[8] = n(px, py + len - fingerRatio * Math.hypot(0.45 * len, 1.5 * s)); // a half-extended finger
  [12, 16, 20].forEach((k, i) => (lm[k] = n(px + xs[i + 1] * s, py + len - 0.4 * len))); // the others are curled
  lm[4] = n(px - 2 * s, py + len * 0.6); // the thumb is tucked away
  return lm;
}

// Apparent size of the hand at a distance in cm, for the test mappers (their reference reach 0.15 is the surface, REF_CM).
const reachAt = (cm) => (0.15 * REF_CM) / cm;

// Hold a pointing finger at (x, y) hovering `hover` cm from the camera (the surface is at REF_CM = 30, so 33 is in front
// of it), then push the whole hand through the surface to `press` cm over `riseFrames` frames. `drift` moves the
// fingertip sideways by that many pixels during the push. Returns every frame's state.
function jab(m, x, y, { hover = 33, press = 28, hold = 14, riseFrames = 4, after = 8, t0 = 0, drift = 0, driftY = 0, make = pointHand, fps = FPS } = {}) {
  const states = [];
  let t = t0;
  for (let i = 0; i < hold; i++, t += 1 / fps) states.push(m.update([make(x, y, { reach: reachAt(hover) })], t, view));
  for (let i = 1; i <= riseFrames + after; i++, t += 1 / fps) {
    const k = Math.min(1, i / riseFrames);
    states.push(m.update([make(x + drift * k, y + driftY * k, { reach: reachAt(hover + (press - hover) * k) })], t, view));
  }
  states.t = t;
  return states;
}
const picksOf = (states) => states.flatMap((s) => s.ui.picks);
const pressesOf = (states) => states.flatMap((s) => s.ui.presses);

test('the pointer pose: index finger out, others curled, thumb tucked; nothing else counts', () => {
  const pose = (lm) => analyzeHand(lm, W, H, 0).pointing;
  assert.equal(pose(pointHand(500, 300)), true);
  assert.equal(pose(flatHand(500, 300)), false, 'a flat hand has all four fingers out');
  assert.equal(pose(flatHand(500, 300, { fist: true })), false, 'a fist has the index curled too');
  assert.equal(pose(openHand(500, 300)), false, 'an open hand');
  assert.equal(pose(hand(500, 300)), false, 'a pinch');
});

test('a pointing finger aims exactly at its fingertip (not weighted toward the thumb)', () => {
  const info = analyzeHand(pointHand(500, 300), W, H, 0);
  assert.ok(Math.abs(info.aim.x - 500) < 1 && Math.abs(info.aim.y - 300) < 1, `${info.aim.x},${info.aim.y}`);
});

test('poking a track in the browser picks it, where the fingertip was before it jabbed', () => {
  const m = browserMapper();
  const states = jab(m, listX, rowY(3));
  assert.deepEqual(picksOf(states), [3]);
});

test('the click lands on the row the finger was on, even if it drifts a little during the jab', () => {
  const m = browserMapper();
  assert.deepEqual(picksOf(jab(m, listX, rowY(3), { drift: BR.rowH * 0.45 })), [3], 'drifted half a row: still row 3');
});

test('a jab that sweeps across the screen is a move, not a click', () => {
  assert.deepEqual(picksOf(jab(browserMapper(), listX, rowY(3), { drift: 200 })), []);
});

test('poking the page and close buttons presses them', () => {
  for (const name of ['up', 'down', 'close']) {
    const c = mid(BR.buttons[name]);
    const states = jab(browserMapper(), c.x, c.y);
    assert.deepEqual(pressesOf(states), [name], name);
    assert.deepEqual(picksOf(states), []);
  }
});

test('a click needs a real crossing: hover first, then go through the surface (a slow push is fine, like glass)', () => {
  assert.deepEqual(picksOf(jab(browserMapper(), listX, rowY(2), { riseFrames: 60, after: 5 })), [2], 'pushing slowly through still clicks');
  assert.deepEqual(picksOf(jab(browserMapper(), listX, rowY(2), { press: 31 })), [], 'hovering close without going through');
  assert.deepEqual(picksOf(jab(browserMapper(), listX, rowY(2), { hold: 2 })), [], 'going through the instant the hand appears');
  assert.deepEqual(picksOf(jab(browserMapper(), listX, rowY(2), { hover: 29, press: 27 })), [], 'a hand that never was in front of the surface');
  assert.deepEqual(picksOf(jab(browserMapper(), listX, rowY(2), { press: 29.5 })), [2], 'just through is enough');
});
test('only the pointer pose clicks: a flat hand or a fist jabbing forward does nothing', () => {
  assert.deepEqual(picksOf(jab(browserMapper(), listX, rowY(2), { make: flatHand })), []);
  assert.deepEqual(picksOf(jab(browserMapper(), listX, rowY(2), { make: (x, y, o) => flatHand(x, y, { ...o, fist: true }) })), []);
});

test('clicks are rate-limited and need the finger to come back out: a bounce does not click twice, a later one does', () => {
  const m = browserMapper();
  const first = jab(m, listX, rowY(2));
  assert.deepEqual(picksOf(first), [2]);
  let t = first.t;
  const out = [];
  for (let i = 0; i < 2; i++, t += 1 / FPS) out.push(m.update([pointHand(listX, rowY(2), { reach: reachAt(33) })], t, view)); // back out in front
  const quick = jab(m, listX, rowY(2), { hold: 0, riseFrames: 3, after: 3, t0: t });
  assert.deepEqual(picksOf([...out, ...quick]), [], 'about 0.3 s after the first click: still cooling down');
  const later = jab(m, listX, rowY(2), { t0: t + 2 });
  assert.deepEqual(picksOf(later), [2]);
  // staying through the surface does not click again either
  const stuck = [];
  for (let i = 0; i < 40; i++, t += 1 / FPS) stuck.push(m.update([pointHand(listX, rowY(2), { reach: reachAt(27) })], t + 10, view));
  assert.deepEqual(picksOf(stuck), []);
});
test('a hand outside the distance band cannot click', () => {
  const m = browserMapper();
  const states = [];
  for (let i = 0; i < 30; i++) states.push(m.update([pointHand(listX, rowY(2), { reach: 0.07 * (1 + 0.1 * Math.min(1, Math.max(0, (i - 20) / 4))) })], i / FPS, view));
  assert.equal(states.at(-1).hands[0].zone, 'far');
  assert.deepEqual(picksOf(states), []);
});

test('poking START/STOP, EJECT and the mode key sends those presses; poking the crossfader curve toggles it', () => {
  const fired = (rect, pick) => jab(fresh(), mid(rect).x, mid(rect).y).map((s) => pick(s)).filter(Boolean);
  assert.deepEqual(fired(B.play, (s) => s.presses.play[1]), [true]);
  assert.deepEqual(fired(A.eject, (s) => s.presses.eject[0]), [true]);
  const states = jab(fresh(), mid(B.mode).x, mid(B.mode).y);
  assert.deepEqual(states.at(-1).mode, ['bend', 'vinyl'], 'the mode key toggled that deck');
  assert.equal(jab(fresh(), mid(L.mixer.curve).x, mid(L.mixer.curve).y).at(-1).mixer.sharp, true);
});

test('poking a knob, fader or slider does nothing to it (they are not clickable)', () => {
  const lo = knobAt(0, 'lo');
  const states = jab(fresh(), lo.cx, lo.cy);
  assert.equal(states.at(-1).mixer.ch[0].lo, 0.5);
  const f = mid(L.mixer.faders[0]);
  assert.ok(Math.abs(jab(fresh(), f.x, f.y).at(-1).mixer.ch[0].fader - 1) < 1e-9);
  const tempo = mid(A.tempo);
  assert.equal(jab(fresh(), tempo.x, tempo.y).at(-1).pitch[0], 0);
});

test('each click reports where and on what, so the screen can show a ripple', () => {
  const states = jab(browserMapper(), listX, rowY(4));
  const pokes = states.flatMap((s) => s.pokes);
  assert.equal(pokes.length, 1);
  assert.equal(pokes[0].control, 'm:list');
  assert.ok(Math.abs(pokes[0].x - listX) < 2 && Math.abs(pokes[0].y - rowY(4)) < 2);
});

test('progress toward a click fills over the last 3 cm before the surface, for the ring around the cursor', () => {
  const progressAt = (cm) => {
    const m = browserMapper();
    let s;
    for (let i = 0; i < 20; i++) s = m.update([pointHand(listX, rowY(3), { reach: reachAt(cm) })], i / FPS, view);
    return s.hands[0].poke.progress;
  };
  assert.equal(progressAt(34), 0, 'well in front');
  assert.equal(progressAt(33), 0, 'exactly APPROACH_CM in front: the ring starts here');
  assert.ok(Math.abs(progressAt(31.5) - 0.5) < 0.05, `halfway: ${progressAt(31.5)}`);
  assert.ok(progressAt(30.2) > 0.9, 'nearly at the surface');
  assert.equal(progressAt(29), 1, 'through it');
  assert.equal(APPROACH_CM, 3);
});
test('the hint says to poke, and how far along the approach is; a pinch is not mistaken for a pointer', () => {
  const m = browserMapper();
  const idle = m.update([pointHand(listX, rowY(2), { reach: reachAt(34) })], 0, view).hands[0].status;
  assert.match(idle, /pointing at TRACK LIST · poke toward the camera to click/);
  const none = fresh().update([pointHand(5, H - 5)], 0, view).hands[0].status;
  assert.match(none, /pointing: aim at a key or a track, then poke toward the camera/);
  assert.doesNotMatch(statusOf(hand(listX, rowY(2))), /poke/);
  const near = browserMapper();
  let s;
  for (let i = 0; i < 20; i++) s = near.update([pointHand(listX, rowY(2), { reach: reachAt(31.5) })], i / FPS, view);
  assert.match(s.hands[0].status, /\(\d\d%\)/);
});
test('a pinch grab still works, and a pointing hand does not grab anything', () => {
  const lo = knobAt(0, 'lo');
  assert.ok(fresh().update([hand(lo.cx, lo.cy)], 0, view).active.has('knob0lo'));
  assert.equal(fresh().update([pointHand(lo.cx, lo.cy)], 0, view).active.size, 0);
});

// ---------------------------------------------------------------------------------------------------------------
// Each gesture owns its own controls: pinch = tempo (and the mixer's knobs and faders), flat hand = the record,
// pointer = the buttons. The pointer's cursor is shifted down onto the button row while it points over a deck.
const hoverOf = (lm, m = fresh(), frames = 8) => {
  let s;
  for (let i = 0; i < frames; i++) s = m.update([lm], i / FPS, view);
  return s;
};

test('a pinch over a deck takes the tempo slider and nothing else down there', () => {
  const c = mid(A.tempo);
  assert.ok(fresh().update([hand(c.x, c.y)], 0, view).active.has('tempo0'));
  const hit = (rect) => [...fresh().update([hand(mid(rect).x, mid(rect).y)], 0, view).active];
  assert.deepEqual(hit(A.play), []);
  assert.deepEqual(hit(A.eject), []);
  assert.deepEqual(hit(A.mode), []);
});

test('a pointer cannot grab or even highlight the continuous controls (knobs, faders, tempo)', () => {
  const lo = knobAt(0, 'lo');
  assert.equal(hoverOf(pointHand(lo.cx, lo.cy)).hover.size, 0);
  const f = mid(L.mixer.faders[1]);
  assert.equal(hoverOf(pointHand(f.x, f.y)).hover.size, 0);
  const tp = mid(A.tempo);
  assert.equal(hoverOf(pointHand(tp.x, tp.y)).hover.size, 0);
  assert.equal(hoverOf(pointHand(lo.cx, lo.cy)).active.size, 0);
});

test('the pointer still takes the mixer\'s curve key, and a pinch does too', () => {
  const c = mid(L.mixer.curve);
  assert.ok(hoverOf(pointHand(c.x, c.y)).hover.has('curve'));
  assert.ok(fresh().update([hand(c.x, c.y)], 0, view).active.has('curve'));
});

test('a pointing finger over the middle of a record puts the cursor on the buttons below', () => {
  const { cx, cy } = A.platter;
  const at = (x) => hoverOf(pointHand(x, cy));
  assert.ok(at(cx).hover.has('play0'), 'above START/STOP');
  assert.ok(at(mid(A.eject).x).hover.has('eject0'), 'above EJECT');
  assert.ok(at(mid(A.mode).x).hover.has('mode0'), 'above VINYL/BEND');
  const s = at(cx);
  assert.ok(s.hands[0].cursorShift > 250, `shift ${s.hands[0].cursorShift}`);
  assert.ok(Math.abs(s.hands[0].track.p.y - mid(A.play).y) < 40, 'the cursor is on the button row');
  assert.ok(Math.abs(s.hands[0].track.p.x - cx) < 2, 'and it has not moved sideways');
});

test('a poke from over the record presses the button below it', () => {
  const { cx, cy } = A.platter;
  const states = jab(fresh(), cx, cy);
  assert.equal(states.flatMap((s) => s.presses.play).filter((v) => v).length, 1);
  assert.equal(states.flatMap((s) => s.pokes).length, 1);
  assert.equal(states.flatMap((s) => s.pokes)[0].control, 'play0');
  const eject = jab(fresh(), mid(A.eject).x, cy);
  assert.ok(eject.some((s) => s.presses.eject[0]));
  const mode = jab(fresh(), mid(B.mode).x, cy);
  assert.deepEqual(mode.at(-1).mode, ['bend', 'vinyl']);
});

test('a finger that is already down at the buttons points at them directly (no shift)', () => {
  const c = mid(B.play);
  const s = hoverOf(pointHand(c.x, c.y));
  assert.equal(s.hands[0].cursorShift, 0);
  assert.ok(s.hover.has('play1'));
});

test('the shift is only over a deck: in the mixer the finger points at what is under it', () => {
  const c = mid(L.mixer.curve);
  const s = hoverOf(pointHand(c.x, c.y));
  assert.equal(s.hands[0].cursorShift, 0);
  assert.deepEqual([...s.hover], ['curve']);
});

test('the shift is off while the track browser is open: the cursor is exactly the fingertip', () => {
  const m = browserMapper();
  const s = hoverOf(pointHand(BR.list.x0 + 60, rowY(3)), m);
  assert.equal(s.hands[0].cursorShift, 0);
  assert.equal(s.ui.hoverRow, 3);
});

test('the cursor slides down onto the buttons instead of jumping, and back up when the pose changes', () => {
  const { cx, cy } = A.platter;
  const m = fresh();
  const shifts = [];
  for (let i = 0; i < 12; i++) shifts.push(m.update([pointHand(cx, cy)], i / FPS, view).hands[0].cursorShift);
  assert.ok(shifts[0] === 0 || shifts[0] < shifts.at(-1) * 0.5, `starts near zero: ${shifts[0]}`);
  assert.ok(shifts.every((v, i) => i === 0 || v >= shifts[i - 1] - 1e-9), 'grows steadily');
  assert.ok(shifts.at(-1) > 250, `ends at the full shift: ${shifts.at(-1)}`);
  const back = [];
  for (let i = 12; i < 24; i++) back.push(m.update([flatHand(cx, cy)], i / FPS, view).hands[0].cursorShift);
  assert.ok(back.at(-1) < 5, `a flat hand is not shifted: ${back.at(-1)}`);
  assert.ok(back[0] > back.at(-1), 'it eases back rather than snapping');
});

test('the shifted cursor never goes below the button row', () => {
  const { cx } = A.platter;
  const s = hoverOf(pointHand(cx, L.decks[0].pointer.limit - 5));
  assert.ok(s.hands[0].track.p.y <= L.decks[0].pointer.maxY + 1e-6, `${s.hands[0].track.p.y}`);
});

test('the pointer shift has sensible geometry for every screen shape', () => {
  for (const [w, h] of [[1280, 720], [1024, 768], [640, 360], [1920, 1080]]) {
    for (const d of layout(w, h).decks) {
      const buttons = (d.play.y0 + d.play.y1) / 2;
      assert.ok(Math.abs(d.platter.cy + d.pointer.shift - buttons) < 1e-6, 'the record centre lands on the button row');
      assert.ok(d.pointer.limit < d.play.y0 && d.pointer.maxY > d.play.y1 - h * 0.05 && d.pointer.maxY < d.display.y0, 'limits are around the button row');
      assert.ok(d.pointer.shift > h * 0.3, 'a real shift, so the hand can stay high in the camera frame');
    }
  }
});

test('pinching still remembers what it was aimed at, and never an aimed-at button', () => {
  // the pointer armed a button; closing into a pinch must not let the pinch grab it
  const m = fresh();
  const c = mid(A.mode);
  for (let i = 0; i < 6; i++) m.update([pointHand(c.x, c.y)], i / FPS, view);
  const s = m.update([hand(c.x, c.y)], 7 / FPS, view);
  assert.equal(s.active.size, 0);
  assert.deepEqual(s.presses.mode, [false, false]);
});

test('the hint explains the pointer: what it is pointing at', () => {
  const { cx, cy } = A.platter;
  assert.match(hoverOf(pointHand(cx, cy)).hands[0].status, /pointing at DECK A START\/STOP · poke toward the camera to click/);
});

// ---- the finger-only click: curl the index finger toward the camera, without moving the hand
function flexJab(m, x, y, { flex = 1, riseFrames = 3, hold = 14, after = 6, t0 = 0, zNoise = 0, worlds = false, hover = 32.5, fps = FPS } = {}) {
  const states = [];
  let time = t0;
  const frame = (k) => {
    const lm = pointHand(x, y, { reach: reachAt(hover), flex: k, zNoise: zNoise ? (states.length % 2 ? zNoise : -zNoise) : 0 });
    states.push(m.update([lm], time, view, worlds ? [worldOf(lm, reachAt(hover))] : []));
    time += 1 / fps;
  };
  for (let i = 0; i < hold; i++) frame(0);
  for (let i = 1; i <= riseFrames + after; i++) frame(Math.min(1, i / riseFrames) * flex);
  states.t = time;
  return states;
}

// Metric world landmarks for a hand made of normalised ones: x, y and z in metres, palm length 9.5 cm.
function worldOf(lm, reach) {
  const k = 0.095 / (reach * H);
  return lm.map((p) => ({ x: (1 - p.x) * W * k, y: p.y * H * k, z: p.z * W * k }));
}

test('curling just the index finger toward the camera clicks, without the hand moving', () => {
  const states = flexJab(browserMapper(), listX, rowY(3));
  assert.deepEqual(picksOf(states), [3]);
  assert.ok(states.every((s) => Math.abs(s.hands[0].reach - reachAt(32.5)) < 1e-9), 'the hand itself did not get closer: only the finger moved');
});

test('the click lands on the row that was aimed at, even though the curling fingertip moves in the image', () => {
  // the helper moves the tip about 40 px toward the palm as the finger curls: more than half a row
  const states = flexJab(browserMapper(), listX, rowY(3));
  assert.deepEqual(picksOf(states), [3], 'not row 4, where the fingertip ends up');
});

test('the cursor holds still while the finger flexes', () => {
  const states = flexJab(browserMapper(), listX, rowY(3));
  const ys = states.map((s) => s.hands[0].track.p.y);
  const settled = ys[10];
  assert.ok(Math.max(...ys.slice(10)) - Math.min(...ys.slice(10)) < 12, `moved ${Math.max(...ys.slice(10)) - Math.min(...ys.slice(10))} px`);
  assert.ok(Math.abs(ys.at(-1) - settled) < 12);
});

test('the pointer pose survives the curl, and only a pointer-ish hand keeps it', () => {
  const half = analyzeHand(pointHand(500, 300, { fingerRatio: 1.2 }), W, H, 0);
  assert.equal(half.pointing, false, 'a half-curled finger does not START a pointer');
  assert.equal(half.pointingLoose, true);
  const m = fresh();
  for (let i = 0; i < 6; i++) m.update([pointHand(500, 300)], i / FPS, view);
  assert.equal(m.update([pointHand(500, 300, { fingerRatio: 1.2 })], 6 / FPS, view).hands[0].pointing, true, 'but it keeps one');
  const flat = fresh();
  for (let i = 0; i < 6; i++) flat.update([pointHand(500, 300)], i / FPS, view);
  assert.equal(flat.update([flatHand(500, 300)], 6 / FPS, view).hands[0].pointing, false, 'a flat hand is not');
});

test('a small flex (about 1 cm), a slow flex, or a flex the instant the hand appears does not click', () => {
  assert.deepEqual(picksOf(flexJab(browserMapper(), listX, rowY(2), { flex: 0.25 })), []);
  assert.deepEqual(picksOf(flexJab(browserMapper(), listX, rowY(2), { riseFrames: 60, after: 5 })), [], 'curling slowly over 2 s');
  assert.deepEqual(picksOf(flexJab(browserMapper(), listX, rowY(2), { hold: 2 })), []);
  assert.deepEqual(picksOf(flexJab(browserMapper(), listX, rowY(2), { flex: 0.7 })), [2], 'about 3 cm is enough');
});

test('depth jitter alone never clicks: the finger must also visibly shorten', () => {
  const m = browserMapper();
  const states = [];
  for (let i = 0; i < 30; i++) states.push(m.update([pointHand(listX, rowY(2), { reach: reachAt(32.5), zNoise: i % 2 ? 5 : -5 })], i / FPS, view));
  assert.deepEqual(picksOf(states), []);
  assert.ok(states.every((s) => s.hands[0].poke.progress < 1));
});

test('it works with the tracker\'s metric landmarks too', () => {
  const states = flexJab(browserMapper(), listX, rowY(3), { worlds: true });
  assert.deepEqual(picksOf(states), [3]);
  const info = analyzeHand(pointHand(500, 300, { flex: 1 }), W, H, 0, worldOf(pointHand(500, 300, { flex: 1 }), 0.15));
  assert.ok(Math.abs(info.tipDepthCm - 4) < 0.2, `${info.tipDepthCm} cm`);
  const estimated = analyzeHand(pointHand(500, 300, { flex: 1 }), W, H, 0);
  assert.ok(Math.abs(estimated.tipDepthCm - info.tipDepthCm) < 0.3, 'and the estimate without them agrees');
});

test('curling a finger of a flat hand or a fist does not click (only the pointer pose does)', () => {
  const states = [];
  const m = browserMapper();
  for (let i = 0; i < 20; i++) states.push(m.update([flatHand(listX, rowY(2), { reach: 0.15 })], i / FPS, view));
  assert.deepEqual(picksOf(states), []);
});

test('progress toward a finger click rises as the finger curls, for the ring', () => {
  const states = flexJab(browserMapper(), listX, rowY(3), { flex: 0.45, riseFrames: 4, after: 2 });
  const p = states.map((s) => s.hands[0].poke.progress);
  assert.equal(p[0], 0);
  assert.ok(p.at(-1) > 0.4 && p.at(-1) < 1, `${p.at(-1)}`);
});

test('a finger click works from over a record too, onto the shifted button row', () => {
  const { cx, cy } = A.platter;
  const states = flexJab(fresh(), cx, cy);
  assert.equal(states.flatMap((s) => s.presses.play).filter(Boolean).length, 1);
  assert.equal(states.flatMap((s) => s.pokes).length, 1);
});

test('the older whole-hand jab still clicks', () => {
  assert.deepEqual(picksOf(jab(browserMapper(), listX, rowY(3))), [3]);
});

// ---------------------------------------------------------------------------------------------------------------
// One virtual surface for the whole device: a locked distance (30 cm by default). Hover in front of it, click by
// passing through it, press a record through it. All distances are in the same locked centimetres.
test('the surface is locked at 30 cm by default, and the calibrated hand is exactly on it', () => {
  const m = new GestureMapper();
  assert.equal(m.surfaceCm, 30);
  assert.ok(Math.abs(m.distanceCm(m.refReach) - 30) < 1e-9);
  assert.ok(Math.abs(m.distanceCm(m.refReach * 30 / 33) - 33) < 1e-9, 'a smaller hand is farther');
  const s = fresh().update([flatHand(A.platter.cx + 60, A.platter.cy, { reach: reachAt(30) })], 0, view);
  assert.ok(Math.abs(s.hands[0].cm - 30) < 0.01, `${s.hands[0].cm}`);
  assert.equal(s.surfaceCm, 30);
});

test('hovering at 33 to 36 cm and going through the 30 cm surface clicks; going nowhere near it does not', () => {
  for (const hover of [33, 34.5, 36]) {
    assert.deepEqual(picksOf(jab(browserMapper(), listX, rowY(2), { hover, press: 28 })), [2], `hovering at ${hover} cm`);
  }
  assert.deepEqual(picksOf(jab(browserMapper(), listX, rowY(2), { hover: 36, press: 32 })), [], 'moved closer but not through');
});

test('curling the finger from a hover at 33 cm clicks when the FINGERTIP gets closer than 30 cm', () => {
  // the finger curls 4 cm toward the camera at full flex: 33 - 4 = 29 cm, through the surface
  assert.deepEqual(picksOf(flexJab(browserMapper(), listX, rowY(3), { hover: 33, flex: 1 })), [3]);
  // from 36 cm the same curl only gets the tip to 32 cm: not through
  assert.deepEqual(picksOf(flexJab(browserMapper(), listX, rowY(3), { hover: 36, flex: 1 })), []);
  // from 36 cm the hand has to come closer too (here to 33 cm), and then the curl clicks
  const m = browserMapper();
  const states = [];
  let t = 0;
  for (let i = 0; i < 14; i++, t += 1 / FPS) states.push(m.update([pointHand(listX, rowY(3), { reach: reachAt(36) })], t, view));
  for (let i = 0; i < 8; i++, t += 1 / FPS) states.push(m.update([pointHand(listX, rowY(3), { reach: reachAt(36 - 3 * Math.min(1, i / 4)) })], t, view));
  for (let i = 0; i < 6; i++, t += 1 / FPS) states.push(m.update([pointHand(listX, rowY(3), { reach: reachAt(33), flex: Math.min(1, i / 3) })], t, view));
  assert.deepEqual(picksOf(states), [3]);
});

test('the fingertip distance is reported, in the same centimetres as the surface', () => {
  const m = browserMapper();
  let s;
  for (let i = 0; i < 20; i++) s = m.update([pointHand(listX, rowY(2), { reach: reachAt(33) })], i / FPS, view);
  assert.ok(Math.abs(s.hands[0].poke.tipCm - 33) < 0.3, `${s.hands[0].poke.tipCm}`);
  const through = browserMapper();
  const states = flexJab(through, listX, rowY(2), { hover: 33, flex: 1 });
  const atClick = states.find((s) => s.pokes.length);
  assert.ok(atClick.hands[0].poke.tipCm < 30 && atClick.hands[0].poke.tipCm > 28, `at the click the fingertip is just through the surface: ${atClick.hands[0].poke.tipCm}`);
});

test('the same surface serves records and clicks: pushing a flat hand through it presses, a pointer through it clicks', () => {
  const { cx, cy } = A.platter;
  assert.equal(fresh().update([flatHand(cx + 60, cy, { reach: reachAt(33) })], 0, view).touch[0].contact, false, 'in front of the surface: just hovering');
  assert.ok(press(fresh(), A, 0.5).touch[0].contact, 'through it: touching');
  const clicks = jab(fresh(), cx, cy);
  assert.equal(clicks.flatMap((s) => s.pokes).length, 1, 'and the pointer clicked when it went through');
});

test('moving the surface changes the scale of every "few centimetres", not the gestures', () => {
  const at = (surface, cm) => {
    const m = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1, surfaceCm: surface });
    const { cx, cy } = A.platter;
    let s;
    // hand size for being `cm` from the camera when the calibrated size (0.15) is `surface` cm away
    for (let i = 0; i < 20; i++) s = m.update([flatHand(cx + 60, cy, { reach: (0.15 * surface) / cm })], i / FPS, view);
    return s.touch[0].pressure;
  };
  assert.ok(Math.abs(at(30, 28) - 0.5) < 0.03);
  assert.ok(Math.abs(at(40, 38) - 0.5) < 0.03, 'at a 40 cm surface the same 2 cm through is the same pressure');
  assert.ok(Math.abs(at(40, 38) - at(30, 28)) < 0.02, 'identical, whatever the surface distance');
  const m = new GestureMapper();
  m.setSurface(40);
  assert.equal(m.surfaceCm, 40);
  assert.ok(Math.abs(m.distanceCm(m.refReach) - 40) < 1e-9);
  assert.ok(m.maxReach > m.refReach && m.minReach < m.refReach, 'the band stays around the surface');
  assert.ok(Math.abs(m.distanceCm(m.minReach) - (40 + 8)) < 1e-9 && Math.abs(m.distanceCm(m.maxReach) - (40 - 5)) < 1e-9);
});

test('a click at a different surface distance works the same way', () => {
  const m = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1, surfaceCm: 40 });
  m.browser = { count: 30, scroll: 0 };
  m.update([], 0, view);
  const states = [];
  let t = 0;
  const reach = (cm) => (0.15 * 40) / cm;
  for (let i = 0; i < 14; i++, t += 1 / FPS) states.push(m.update([pointHand(listX, rowY(2), { reach: reach(43) })], t, view));
  for (let i = 1; i <= 12; i++, t += 1 / FPS) states.push(m.update([pointHand(listX, rowY(2), { reach: reach(43 - 5 * Math.min(1, i / 4)) })], t, view));
  assert.deepEqual(picksOf(states), [2]);
});

test('fingers relaxing as a hand leaves a record are not a pinch: they grab nothing until they open', () => {
  const m = fresh();
  press(m, A, 0.8, { frames: 15 }); // slowing deck A with a flat hand
  const lo = knobAt(0, 'lo');
  let s;
  for (let i = 0; i < 12; i++) s = m.update([hand(lo.cx, lo.cy)], 15 / FPS + i / FPS, view); // the hand drops onto the mixer, fingers loosely closed
  assert.equal(s.active.size, 0, 'no accidental grab of the channel');
  const t = 2;
  m.update([gapHand(lo.cx, lo.cy, 0.9)], t, view); // fingers open
  m.update([hand(lo.cx, lo.cy)], t + 0.2, view);
  assert.ok(m.update([hand(lo.cx, lo.cy)], t + 0.23, view).active.has('knob0lo'), 'a deliberate pinch afterwards works');
});

test('close to the surface the button under the cursor is locked: drifting as the finger comes closer still clicks it', () => {
  const drift = BR.rowH * 0.9; // lands on the next row, but is not a sweep
  assert.ok(drift < 720 * 0.1, `${drift}`);
  assert.deepEqual(picksOf(jab(browserMapper(), listX, rowY(2), { driftY: drift })), [2], 'the click goes to the row that was aimed at');
});

test('the lock lets go when the hand clearly moves away, and then the swipe is not a click', () => {
  assert.deepEqual(picksOf(jab(browserMapper(), listX, rowY(2), { driftY: 200 })), []);
});

test('the cursor holds still on a locked button', () => {
  const states = jab(browserMapper(), listX, rowY(2), { driftY: 30, riseFrames: 8, after: 0 });
  const ys = states.slice(-4).map((s) => s.hands[0].track.p.y);
  assert.ok(Math.max(...ys) - Math.min(...ys) < 1, `${ys}`);
});

test('a pinching hand that moves next to the other hand keeps its knob (hands are matched by the closest pair)', () => {
  const lo = knobAt(0, 'lo');
  const m = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 });
  const open = (x) => gapHand(x, lo.cy, 0.9);
  let s;
  for (let i = 0; i < 4; i++) s = m.update([hand(lo.cx, lo.cy), open(lo.cx + 40)], i / FPS, view);
  assert.ok(s.active.has('knob0lo'), 'grabbed');
  // the pinching hand drifts toward the other hand: it is now nearer to the other hand's old spot than to its own
  s = m.update([hand(lo.cx + 25, lo.cy), open(lo.cx + 50)], 4 / FPS, view);
  s = m.update([hand(lo.cx + 45, lo.cy), open(lo.cx + 60)], 5 / FPS, view);
  assert.ok(s.active.has('knob0lo'), 'still held by the same hand');
});

test('a knob survives its hand moving a long way, and a dropout of a third of a second', () => {
  const lo = knobAt(0, 'lo');
  const m = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 });
  let s;
  for (let i = 0; i < 4; i++) s = m.update([hand(lo.cx, lo.cy)], i / FPS, view);
  assert.ok(s.active.has('knob0lo'));
  for (let i = 4; i < 14; i++) s = m.update([hand(lo.cx + (i - 3) * 40, lo.cy)], i / FPS, view); // 400 px away in 10 frames
  assert.ok(s.active.has('knob0lo'), 'far from the knob and still holding it');
  for (let i = 14; i < 24; i++) s = m.update([], i / FPS, view); // detection drops out for 0.33 s
  s = m.update([hand(lo.cx + 480, lo.cy)], 24 / FPS, view);
  assert.ok(s.active.has('knob0lo'), 'and again after the dropout');
});

test('the state says why the last grab ended (shown with Hints)', () => {
  const lo = knobAt(0, 'lo');
  const m = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 });
  let s;
  for (let i = 0; i < 4; i++) s = m.update([hand(lo.cx, lo.cy)], i / FPS, view);
  assert.equal(s.released, null);
  m.update([gapHand(lo.cx, lo.cy, 0.9)], 4 / FPS, view);
  s = m.update([gapHand(lo.cx, lo.cy, 0.9)], 4.5 / FPS, view);
  assert.match(s.released.why, /^fingers opened/);
  assert.equal(s.released.name, 'CH1 LO');
  for (let i = 5; i < 8; i++) s = m.update([hand(lo.cx, lo.cy)], i / FPS, view);
  for (let i = 8; i < 30; i++) s = m.update([], i / FPS, view);
  assert.match(s.released.why, /camera lost the hand/);
  assert.equal(m.update([], 10, view).released, null, 'it fades after a few seconds');
});

test('a hand pinching a knob next to a record does not also touch the record', () => {
  const lo = knobAt(0, 'lo');
  const m = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 });
  let s;
  for (let i = 0; i < 4; i++) s = m.update([hand(lo.cx, lo.cy)], i / FPS, view);
  const { cx, cy } = A.platter;
  for (let i = 4; i < 12; i++) s = m.update([hand(cx + (lo.cx - cx) * (1 - (i - 3) / 8), cy)], i / FPS, view); // drifts over the record
  assert.equal(s.touch[0].contact, false);
});

// ---- per-hand calibration: each hand's readings are rescaled so the shared thresholds suit both
test('per-hand pinch: a hand that reads tighter than average needs a looser reading to count', () => {
  const lo = knobAt(0, 'lo'); // on the left half: the left hand
  const grabsAt = (sides) => {
    const m = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 });
    m.setSides(sides);
    m.update([gapHand(lo.cx, lo.cy, 0.3)], 0, view);
    return m.update([gapHand(lo.cx, lo.cy, 0.3)], 1 / FPS, view).active.has('knob0lo');
  };
  assert.equal(grabsAt({}), false, 'a 0.3 reading is not a pinch on the shared threshold (0.27)');
  assert.equal(grabsAt({ L: { on: 0.34 } }), true, 'but this hand\'s own threshold is 0.34');
  assert.equal(grabsAt({ R: { on: 0.34 } }), false, 'the other hand\'s calibration does not apply to it');
});

test('per-hand twist: a hand that turns less than average moves a knob further per degree', () => {
  const lo = knobAt(0, 'lo');
  const turned = (sides) => {
    const m = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 });
    m.setSides(sides);
    const base = -Math.PI / 2;
    let s;
    for (let i = 0; i <= 10; i++) s = m.update([rolledHand(lo.cx, lo.cy, base + (i * 0.04))], i / FPS, view);
    return s.mixer.ch[0].lo - 0.5;
  };
  const plain = turned({});
  const small = turned({ L: { sweep: m0().knobSweep / 1.5 } });
  assert.ok(Math.abs(small - 1.5 * plain) < 0.02, `${small} vs ${plain}`);
});
const m0 = () => new GestureMapper({ refReach: 0.15 });

test('per-hand size: a hand that always reads larger is rescaled to the shared distance', () => {
  const { cx, cy } = A.platter;
  const readCm = (sides) => {
    const m = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 });
    m.setSides(sides);
    let s;
    for (let i = 0; i < 15; i++) s = m.update([flatHand(cx, cy, { reach: 0.18 })], i / FPS, view);
    return s.hands[0].cm;
  };
  assert.ok(Math.abs(readCm({}) - 25) < 1, `${readCm({})}`);
  assert.ok(Math.abs(readCm({ L: { reach: 0.18 } }) - 30) < 1, 'this hand at the surface reads 0.18');
});

test('a wild per-hand calibration is limited, so a bad measurement cannot make pinching hard', () => {
  const lo = knobAt(0, 'lo');
  const m = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 });
  m.setSides({ L: { on: 0.1 } }); // this would multiply the readings by 2.7
  const s = m.update([gapHand(lo.cx, lo.cy, 0.2)], 0, view);
  assert.ok(s.hands[0].pinchRatio <= s.hands[0].pinchRaw * 1.34, `${s.hands[0].pinchRatio} vs raw ${s.hands[0].pinchRaw}`);
  assert.ok(s.hands[0].pinchRatio > s.hands[0].pinchRaw * 1.3, 'but it is still stretched as far as the limit allows');
});

test('the touch point is between the index and middle fingertips', () => {
  const lm = flatHand(500, 300);
  const info = analyzeHand(lm, W, H, 0);
  assert.ok(Math.abs(info.pad.x - 500) < 1 && Math.abs(info.pad.y - 300) < 1, `${info.pad.x}, ${info.pad.y}`);
});

test('clicks work at the low frame rates of a phone (10 and 15 fps)', () => {
  for (const fps of [10, 15, 20]) {
    const hold = Math.ceil(fps * 0.5); // the same half second of hovering
    const picks = picksOf(jab(browserMapper(), listX, rowY(2), { fps, hold, riseFrames: Math.max(1, Math.round(fps * 0.13)), after: Math.ceil(fps * 0.3) }));
    assert.deepEqual(picks, [2], `${fps} fps`);
  }
});

test('curling just the finger also clicks at a phone\'s frame rate', () => {
  for (const fps of [10, 15]) {
    const picks = picksOf(flexJab(browserMapper(), listX, rowY(2), { fps, hold: Math.ceil(fps * 0.5), riseFrames: 2, after: 4, hover: 31.5 }));
    assert.deepEqual(picks, [2], `${fps} fps`);
  }
});

test('all four fingers must be together to touch a record, and the touch point is between the index and middle fingers', () => {
  const { cx, cy, r } = A.platter;
  const run = (edit, px = cx + r * 0.6, py = cy) => {
    const m = fresh();
    let s;
    for (let i = 0; i < 20; i++) {
      const lm = flatHand(px, py, { reach: reachFor(0.8) });
      edit?.(lm);
      s = m.update([lm], i / FPS, view);
    }
    return s;
  };
  assert.equal(run().touch[0].contact, true, 'four fingers together');
  const ringCurled = (lm) => {
    for (const [tip, knuckle] of [[16, 13], [20, 17]]) lm[tip] = { ...lm[knuckle] };
  };
  assert.equal(run(ringCurled).touch[0].contact, false, 'ring and little finger curled in: not four fingers');
  assert.equal(run((lm) => (lm[20] = { ...lm[20], x: lm[20].x - 0.3 })).touch[0].contact, false, 'little finger far out: not together');
  // the point that touches: between the index and middle fingertips, not the middle of all four
  const s = run(null, cx, cy);
  assert.ok(Math.abs(s.hands[0].track.pad.x - cx) < 6 && Math.abs(s.hands[0].track.pad.y - cy) < 6, `${JSON.stringify(s.hands[0].track.pad)}`);
});

test('a flat hand only counts over a record, and never while pinching (a pinch with straight fingers is not a flat hand)', () => {
  const { cx, cy, r } = A.platter;
  const flatAt = (x, y, edit) => {
    const m = fresh();
    let s;
    for (let i = 0; i < 6; i++) {
      const lm = flatHand(x, y, { reach: reachFor(0.3) });
      edit?.(lm);
      s = m.update([lm], i / FPS, view);
    }
    return s.hands[0];
  };
  assert.equal(flatAt(cx + r * 0.3, cy).flat, true, 'over the record');
  const mixer = mid(L.mixer.panel);
  assert.equal(flatAt(mixer.x, mixer.y).flat, false, 'over the mixer there is nothing to scratch');
  const pinch = (lm) => (lm[4] = { ...lm[8] }); // the thumb meets the index tip; the other three fingers stay straight and together
  const h = flatAt(cx + r * 0.3, cy, pinch);
  assert.ok(h.pinchRatio < 0.3, `${h.pinchRatio}`);
  assert.equal(h.flat, false, 'a pinch is not a flat hand, even over a record');
  // and the pinch grabs a knob with the other fingers straight
  const lo = knobAt(0, 'lo');
  const m = fresh();
  let s;
  for (let i = 0; i < 4; i++) {
    const lm = flatHand(lo.cx, lo.cy, { reach: reachFor(0.3) });
    lm[4] = { ...lm[8] };
    s = m.update([lm], i / FPS, view);
  }
  assert.equal(s.hands[0].flat, false);
});

test('a loose pinch (straight fingers) is held with headroom of its own: ordinary wobble does not drop it', () => {
  const p = mid(L.mixer.xfader);
  const run = (base, wobble, frames = 4) => {
    const m = fresh();
    m.update([gapHand(p.x, p.y, base)], 0, view);
    let s;
    for (let i = 1; i <= 6; i++) s = m.update([gapHand(p.x, p.y, base)], i / FPS, view);
    for (let i = 7; i < 7 + frames; i++) s = m.update([gapHand(p.x, p.y, wobble)], i / FPS, view);
    return s.active.has('xfader'); // right after the wobble (a released pinch would just grab again afterwards)
  };
  // a pinch that reads 0.25 and wobbles up to 0.41 for a few frames: above the fixed release level (0.39), but not for this pinch
  assert.equal(run(0.23, 0.38), true, 'loose pinch survives a wobble');
  // the same wobble on a firm pinch (reads 0.1) is a deliberate opening and lets go
  assert.equal(run(0.1, 0.38), false, 'a firm pinch that opens this far is released');
  // a real opening releases a loose pinch at once
  const m = fresh();
  m.update([gapHand(p.x, p.y, 0.23)], 0, view);
  for (let i = 1; i <= 4; i++) m.update([gapHand(p.x, p.y, 0.23)], i / FPS, view);
  m.update([gapHand(p.x, p.y, 0.9)], 5 / FPS, view);
  assert.equal(m.update([gapHand(p.x, p.y, 0.9)], 6 / FPS, view).active.has('xfader'), false);
});

test('each deck has a CUE key between the mode key and START/STOP; a poke presses it once, and a pinch does nothing', () => {
  for (const d of [A, B]) {
    assert.ok(d.cue.x1 <= d.play.x0 && d.cue.x0 >= d.mode.x1, 'between MODE and START/STOP');
    assert.ok(d.cue.x0 >= d.section.x0 && d.cue.y0 > d.platter.cy + d.platter.r * 1.05);
  }
  const p = mid(B.cue);
  const presses = jab(fresh(), p.x, p.y).flatMap((s) => s.presses.cue);
  assert.equal(presses.filter(Boolean).length, 1);
  assert.deepEqual(jab(fresh(), p.x, p.y).find((s) => s.presses.cue.some(Boolean)).presses.cue, [false, true]);
  assert.equal(controlName('cue0'), 'DECK A CUE');
  assert.equal(fresh().update([hand(mid(A.cue).x, mid(A.cue).y)], 0, view).active.size, 0, 'a pinch does not press it');
  assert.deepEqual(fresh().update([], 1, view).presses.cue, [false, false]);
});

test('the crossfader and the channel faders get finer with distance, like the tempo', () => {
  const x = L.mixer.xfader;
  const xc = mid(x);
  const f = L.mixer.faders[0];
  const fc = { x: (f.x0 + f.x1) / 2, y: f.y0 + 0.5 * (f.y1 - f.y0) };
  const move = (c, dx, dy, cm) => {
    const m = fresh();
    m.update([sizedHand(c.x, c.y, reachAt(cm))], 0, view);
    let s;
    for (let i = 1; i <= 12; i++) s = m.update([sizedHand(c.x + (dx * i) / 12, c.y + (dy * i) / 12, reachAt(cm))], i / FPS, view);
    for (let i = 13; i <= 18; i++) s = m.update([sizedHand(c.x + dx, c.y + dy, reachAt(cm))], i / FPS, view);
    return s.mixer;
  };
  const xNear = Math.abs(move(xc, 60, 0, 30).xfader - 0.5);
  const xFar = Math.abs(move(xc, 60, 0, 38).xfader - 0.5);
  assert.ok(xNear > 0.05 && xFar > 0 && xFar < xNear * 0.2, `crossfader: ${xNear} near, ${xFar} far`);
  const fNear = Math.abs(move(fc, 0, 40, 30).ch[0].fader - 1); // both channels start at 100%: pull it down
  const fFar = Math.abs(move(fc, 0, 40, 38).ch[0].fader - 1);
  assert.ok(fNear > 0.05 && fFar < fNear * 0.2, `fader: ${fNear} near, ${fFar} far`);
  assert.ok(Math.abs(move(xc, 60, 0, 27).xfader - move(xc, 60, 0, 30).xfader) < 0.01, 'closer than the surface is not coarser');
});

// ---- holding a pinch: once captured, only a clear and lasting unpinch of that hand ends it
test('a held pinch ignores depth noise: when the hand is rotated the 3D gap inflates, the image says still pinched', () => {
  const p = mid(L.mixer.xfader);
  const m = fresh();
  let t = 0;
  const go = (noisy) => {
    const lm = hand(p.x, p.y);
    const world = worldOf(lm, 0.15);
    if (noisy) world[4] = { ...world[4], z: world[4].z + 0.09 };
    return m.update([lm], (t += 1 / FPS), view, [world]);
  };
  go(false);
  go(false);
  assert.ok(go(false).active.has('xfader'), 'grabbed');
  assert.ok(go(true).hands[0].pinchRatio > 0.6, 'the 3D reading says open');
  for (let i = 0; i < 12; i++) assert.ok(go(true).active.has('xfader'), `still held through noisy frame ${i}`);
});

test('a single bad frame never lets go of a held pinch, a lasting opening does', () => {
  const p = mid(L.mixer.xfader);
  const m = fresh();
  for (let i = 0; i < 6; i++) m.update([gapHand(p.x, p.y, 0.12)], i / FPS, view);
  assert.ok(m.update([gapHand(p.x, p.y, 1.2)], 6 / FPS, view).active.has('xfader'), 'one wildly open frame');
  assert.ok(m.update([gapHand(p.x, p.y, 0.12)], 7 / FPS, view).active.has('xfader'));
  m.update([gapHand(p.x, p.y, 0.9)], 8 / FPS, view);
  assert.equal(m.update([gapHand(p.x, p.y, 0.9)], 9 / FPS, view).active.has('xfader'), false, 'two open frames in a row');
});

test('a held slider waits for its hand: 0.3 s without a detection does not let go, and it carries on afterwards', () => {
  const x = L.mixer.xfader;
  const p = mid(x);
  const m = fresh();
  for (let i = 0; i < 4; i++) m.update([hand(p.x, p.y)], i / FPS, view);
  let s;
  for (let i = 4; i < 13; i++) s = m.update([], i / FPS, view); // 0.3 s of nothing
  assert.ok(s.active.has('xfader'), 'still held');
  s = m.update([hand(p.x, p.y)], 13 / FPS, view);
  assert.ok(s.active.has('xfader'));
  assert.ok(Math.abs(s.mixer.xfader - 0.5) < 0.01, 'and it did not jump');
});

test('a new pinch may start on the image gap when the 3D gap is only a little over the limit (a rotated hand), but not when it is far over', () => {
  const p = mid(L.mixer.xfader);
  const grabs = (zOffset) => {
    const m = fresh();
    let s;
    for (let i = 0; i < 4; i++) {
      const lm = hand(p.x, p.y);
      const world = worldOf(lm, 0.15);
      world[4] = { ...world[4], z: world[4].z + zOffset };
      s = m.update([lm], i / FPS, view, [world]);
    }
    return s.active.has('xfader');
  };
  assert.equal(grabs(0), true, 'a plain pinch');
  assert.equal(grabs(0.033), true, 'the 3D gap reads 0.35 (limit 0.27) but the image shows the fingers touching');
  assert.equal(grabs(0.09), false, 'the 3D gap reads far over the limit: that is an open hand');
});

test('a small round switch right above the crossfader turns it off and on; off, the crossfader cannot be grabbed', () => {
  const sw = L.mixer.xfadeSwitch;
  const x = L.mixer.xfader;
  assert.ok(sw.y1 < x.y0 && sw.cx > x.x0 && sw.cx < x.x1, 'above the crossfader');
  assert.ok(sw.r > 4 && sw.r < 14, 'small');
  assert.ok(sw.x0 > L.mixer.panel.x0 && sw.x1 < L.mixer.panel.x1);
  assert.equal(controlName('xfadeSwitch'), 'CROSSFADER ON/OFF');
  const m = fresh();
  assert.equal(m.update([hand(sw.cx, sw.cy)], 0, view).mixer.xfadeOff, true, 'a pinch switches it off, once');
  m.update([hand(sw.cx, sw.cy)], 2 / FPS, view);
  assert.equal(m.update([hand(sw.cx, sw.cy)], 3 / FPS, view).mixer.xfadeOff, true, 'holding does not toggle again');
  m.update([], 1, view);
  m.update([], 1.5, view);
  // switched off: a pinch on the crossfader grabs nothing and the value stays
  const c = mid(x);
  m.update([hand(c.x, c.y)], 2, view);
  const s = m.update([hand(c.x + 30, c.y)], 2.05, view);
  assert.equal(s.active.has('xfader'), false);
  assert.equal(s.mixer.xfader, 0.5);
  // and a poke on the switch turns it back on
  const states = jab(m, sw.cx, sw.cy, { t0: 5 });
  assert.equal(states.at(-1).mixer.xfadeOff, false, 'a poke toggles it');
});

test('the crossfader switch keeps a clear gap above the crossfader, and below the AIRDECK label', () => {
  for (const [w, h] of [[1280, 720], [1920, 1080], [1024, 768]]) {
    const l = layout(w, h);
    const sw = l.mixer.xfadeSwitch;
    assert.ok(l.mixer.xfader.y0 - sw.y1 >= h * 0.014, `${w}x${h}: gap ${l.mixer.xfader.y0 - sw.y1}`);
    const labelY = l.mixer.panel.y0 + 0.856 * (l.mixer.panel.y1 - l.mixer.panel.y0);
    assert.ok(sw.y0 - labelY >= h * 0.009, 'clear of the label');
  }
});

// ---- a fast push: the finger may go straight through to "too close", and blur
test('a fast, hard push straight into the red zone still clicks (the hand was hovering a moment before)', () => {
  for (const fps of [30, 15, 10]) {
    const picks = picksOf(jab(browserMapper(), listX, rowY(2), { fps, hold: Math.ceil(fps * 0.5), press: 14, riseFrames: 1, after: 4 }));
    assert.deepEqual(picks, [2], `${fps} fps, pushed to 14 cm in one frame`);
  }
});

test('a hand that is already too close does not click: it has to have been hovering first', () => {
  const m = browserMapper();
  const states = [];
  for (let i = 0; i < 20; i++) states.push(m.update([pointHand(listX, rowY(2), { reach: reachAt(22) })], i / FPS, view));
  assert.deepEqual(picksOf(states), []);
});

test('the pointer pose blurring during the push does not lose the click', () => {
  let calls = 0;
  // the finger is a clean pointer while it hovers, then the camera sees an open blur for the frames of the push
  const make = (x, y, o) => (++calls <= 14 ? pointHand(x, y, o) : flatHand(x, y, { reach: o.reach }));
  const picks = picksOf(jab(browserMapper(), listX, rowY(2), { hold: 14, riseFrames: 3, after: 5, make }));
  assert.deepEqual(picks, [2]);
});

test('a finger that only drifted off the pointer pose without ever hovering over a button does not click', () => {
  let calls = 0;
  const make = (x, y, o) => (++calls <= 3 ? pointHand(x, y, o) : flatHand(x, y, { reach: o.reach }));
  assert.deepEqual(picksOf(jab(browserMapper(), listX, rowY(2), { hold: 6, riseFrames: 3, after: 5, make })), []);
});

test('a forward push that slides sideways (more than before the push) still clicks the button that was locked', () => {
  const slide = 90; // px: over the 72 px that used to let the lock go, under a real sweep
  for (const fps of [30, 15]) {
    const picks = picksOf(jab(browserMapper(), listX, rowY(2), { fps, hold: Math.ceil(fps * 0.5), driftY: slide, riseFrames: Math.max(2, Math.round(fps * 0.12)), after: 4 }));
    assert.deepEqual(picks, [2], `${fps} fps: the row that was aimed at`);
  }
  // a big sweep across the screen while pushing is still not a click
  assert.deepEqual(picksOf(jab(browserMapper(), listX, rowY(2), { driftY: 230 })), []);
});

test('each deck has a time readout between the key row and the display strip; a poke or a pinch switches it, once', () => {
  for (const [w, h] of [[1280, 720], [1024, 768], [640, 360]]) {
    for (const d of layout(w, h).decks) {
      assert.ok(d.time.y0 > d.play.y1 || d.time.y0 > d.cue.y1, 'below the keys');
      assert.ok(d.time.y1 < d.display.y0, 'above the display strip');
      assert.ok(d.time.x0 >= d.section.x0 && d.time.x1 <= d.section.x1, 'inside the section');
      assert.ok(d.time.x1 - d.time.x0 > h * 0.15 && d.time.y1 - d.time.y0 > h * 0.02, 'big enough to read and hit');
    }
  }
  const p = mid(A.time);
  const states = jab(fresh(), p.x, p.y);
  assert.equal(states.flatMap((s) => s.presses.time).filter(Boolean).length, 1, 'a poke');
  assert.deepEqual(states.find((s) => s.presses.time.some(Boolean)).presses.time, [true, false]);
  const m = fresh();
  assert.deepEqual(m.update([hand(p.x, p.y)], 0, view).presses.time, [true, false], 'a pinch');
  assert.deepEqual(m.update([hand(p.x, p.y)], 1 / FPS, view).presses.time, [false, false], 'held: not again');
  assert.equal(controlName('time1'), 'DECK B TIME (remaining / elapsed)');
});
