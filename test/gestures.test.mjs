import test from 'node:test';
import assert from 'node:assert/strict';
import { GestureMapper, analyzeHand, buildControls, rowAt, controlName, layout, NOMINAL_OMEGA, PITCH_RANGE, calibratePinch, DEFAULT_MIN_REACH, DEFAULT_MAX_REACH, DEFAULT_REF_REACH, NEAR_CM, FAR_CM, REF_CM, DEFAULT_MARGIN, BRAKE_MAX, SPIN_MAX } from '../src/gestures.js';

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

function spin(m, deck, degPerFrame, frames, t0 = 0) {
  const { cx, cy, r } = deck.platter;
  let s;
  for (let i = 0; i < frames; i++) {
    const a = (degPerFrame * i * Math.PI) / 180;
    s = m.update([hand(cx + r * 0.7 * Math.cos(a), cy + r * 0.7 * Math.sin(a))], t0 + i / FPS, view);
  }
  return s;
}

test('pinch inside a platter grabs that deck and stops the record', () => {
  const m = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 });
  const s = m.update([hand(B.platter.cx + 50, B.platter.cy)], 0, view);
  assert.deepEqual(s.grabbed, [false, true]);
  assert.equal(s.jogRate[1], 0);
});

test('open hand, or pinch on empty space, grabs nothing', () => {
  const m = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 });
  assert.deepEqual(m.update([hand(A.platter.cx, A.platter.cy, { pinched: false })], 0, view).grabbed, [false, false]);
  assert.deepEqual(m.update([hand(5, H - 5)], 1, view).grabbed, [false, false]);
});

test('clockwise rotation at nominal speed gives rate ~ +1', () => {
  const m = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 });
  const s = spin(m, A, ((NOMINAL_OMEGA / FPS) * 180) / Math.PI, 90);
  assert.ok(Math.abs(s.jogRate[0] - 1) < 0.15, `rate ${s.jogRate[0]}`);
});

test('counter-clockwise rotation gives negative rate', () => {
  const s = spin(new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 }), A, -6, 60);
  assert.ok(s.jogRate[0] < -0.5, `rate ${s.jogRate[0]}`);
});

test('releasing the pinch frees the record after the grace period', () => {
  const m = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 });
  spin(m, A, 6, 20);
  assert.equal(m.update([], 1.0, view).grabbed[0], true); // short dropout tolerated
  const s = m.update([], 1.5, view);
  assert.equal(s.grabbed[0], false);
  assert.equal(s.jogRate[0], 0);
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
  const p = { x: A.platter.cx + 50, y: A.platter.cy };
  assert.equal(m.update([gapHand(p.x, p.y, 0.1)], 0, view).grabbed[0], true);
  assert.equal(m.update([gapHand(p.x, p.y, 0.35)], 1 / 30, view).grabbed[0], true); // between on (0.27) and off (0.39)
  assert.equal(m.update([gapHand(p.x, p.y, 0.9)], 2 / 30, view).grabbed[0], false); // clearly open: released at once
});

test('a briefly ambiguous pinch does not drop a grab, but a few frames of it do', () => {
  const m = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 });
  const p = { x: A.platter.cx + 50, y: A.platter.cy };
  m.update([gapHand(p.x, p.y, 0.1)], 0, view);
  assert.equal(m.update([gapHand(p.x, p.y, 0.5)], 1 / 30, view).grabbed[0], true); // 1 frame past the release threshold
  assert.equal(m.update([gapHand(p.x, p.y, 0.5)], 2 / 30, view).grabbed[0], true); // 2
  assert.equal(m.update([gapHand(p.x, p.y, 0.1)], 3 / 30, view).grabbed[0], true); // pinch is back: the counter resets
  assert.equal(m.update([gapHand(p.x, p.y, 0.5)], 4 / 30, view).grabbed[0], true);
  assert.equal(m.update([gapHand(p.x, p.y, 0.5)], 5 / 30, view).grabbed[0], true);
  assert.equal(m.update([gapHand(p.x, p.y, 0.5)], 6 / 30, view).grabbed[0], false); // 3 in a row: let go
});

test('fingers that are only moderately apart do not start a grab', () => {
  for (const ratio of [0.33, 0.45, 0.8]) {
    const s = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 }).update([gapHand(A.platter.cx + 50, A.platter.cy, ratio)], 0, view);
    assert.equal(s.grabbed[0], false, `ratio ${ratio}`);
  }
  assert.equal(new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 }).update([gapHand(A.platter.cx + 50, A.platter.cy, 0.15)], 0, view).grabbed[0], true);
});

test('a pinch must hold for two frames before it grabs (default), and one open frame ends it', () => {
  const m = new GestureMapper({ refReach: 0.15, margin: 0 });
  const p = { x: A.platter.cx + 50, y: A.platter.cy };
  assert.equal(m.update([hand(p.x, p.y)], 0, view).grabbed[0], false); // first frame: not yet
  assert.equal(m.update([hand(p.x, p.y)], 1 / 30, view).grabbed[0], true);
  assert.equal(m.update([gapHand(p.x, p.y, 0.9)], 2 / 30, view).grabbed[0], false); // single open frame releases
  // a lone one-frame glitch never grabs
  const g = new GestureMapper({ refReach: 0.15, margin: 0 });
  g.update([gapHand(p.x, p.y, 0.9)], 0, view);
  g.update([hand(p.x, p.y)], 1 / 30, view);
  assert.equal(g.update([gapHand(p.x, p.y, 0.9)], 2 / 30, view).grabbed[0], false);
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
  const p = { x: A.platter.cx + 50, y: A.platter.cy };
  const touching = hand(p.x, p.y); // image-space tips overlap either way
  const apart = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 }).update([touching], 0, view, [worldHand(5)]); // 5 cm apart in space
  assert.equal(apart.grabbed[0], false);
  assert.ok(apart.hands[0].pinchRatio > 0.4, `${apart.hands[0].pinchRatio}`);
  const close = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 }).update([touching], 0, view, [worldHand(1)]);
  assert.equal(close.grabbed[0], true);
  // the reverse: tips far apart in the image but touching in 3D still counts
  const wide = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 }).update([gapHand(p.x, p.y, 0.9)], 0, view, [worldHand(1)]);
  assert.equal(wide.grabbed[0], true);
});

test('the pinch threshold is adjustable', () => {
  const p = { x: A.platter.cx + 50, y: A.platter.cy };
  const loose = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1, pinchOn: 0.35 });
  assert.equal(loose.update([gapHand(p.x, p.y, 0.3)], 0, view).grabbed[0], true);
  const strict = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1, pinchOn: 0.12 });
  assert.equal(strict.update([gapHand(p.x, p.y, 0.15)], 0, view).grabbed[0], false);
});

test('both decks can be scratched at once with two hands', () => {
  const m = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 });
  let s;
  for (let i = 0; i < 20; i++) {
    const a = (6 * i * Math.PI) / 180;
    const pa = { x: A.platter.cx + 60 * Math.cos(a), y: A.platter.cy + 60 * Math.sin(a) };
    const pb = { x: B.platter.cx + 60 * Math.cos(-a), y: B.platter.cy + 60 * Math.sin(-a) };
    s = m.update([at(pa), at(pb)], i / FPS, view);
  }
  assert.deepEqual(s.grabbed, [true, true]);
  assert.ok(s.jogRate[0] > 0.3 && s.jogRate[1] < -0.3, `${s.jogRate}`);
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

test('a pinch far from the tempo cap moves it only part of the way (no big jump)', () => {
  const s = fresh().update([hand(A.tempo.x1, mid(A.tempo).y)], 0, view);
  assert.ok(s.pitch[0] > 0 && s.pitch[0] < PITCH_RANGE * 0.9, `${s.pitch[0]}`);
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

test('START/STOP is a one-shot press, not retriggered while held; there is no cue', () => {
  const m = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 });
  const p = mid(B.play);
  assert.deepEqual(m.update([at(p)], 0, view).presses.play, [false, true]);
  assert.deepEqual(m.update([at(p)], 1 / 30, view).presses.play, [false, false]);
  assert.equal(A.cue, undefined);
  assert.equal('cue' in m.update([], 3, view).presses, false);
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
  const cap = { x: mid(f).x, y: f.y1 - 0.8 * flen }; // channel faders start at 0.8
  assert.ok(Math.abs(fresh().update([hand(cap.x, cap.y)], 0, view).mixer.ch[1].fader - 0.8) < 1e-9);
  const up = dragFrom(fresh(), cap, { x: cap.x, y: f.y0 - flen * 0.1 }).mixer;
  assert.ok(Math.abs(up.ch[1].fader - 1) < 1e-9);
  assert.equal(up.ch[0].fader, 0.8); // other channel untouched
  const down = dragFrom(fresh(), cap, { x: cap.x, y: cap.y + flen * 0.4 }).mixer.ch[1].fader;
  assert.ok(Math.abs(down - 0.4) < 0.03, `${down}`);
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

test('curve and reverse toggle once per pinch', () => {
  const m = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 });
  const c = mid(L.mixer.curve);
  m.update([at(c)], 0, view);
  assert.equal(m.update([at(c)], 1 / 30, view).mixer.sharp, true); // held: no re-toggle
  m.update([], 1, view);
  m.update([], 1.5, view); // past the dropout grace: really released
  assert.equal(m.update([at(c)], 2, view).mixer.sharp, false);
  m.update([], 2.5, view);
  m.update([], 2.8, view);
  assert.equal(m.update([at(mid(L.mixer.reverse))], 3, view).mixer.reverse, true);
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
  const m = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 });
  const s = m.update([hand(A.platter.cx, A.platter.cy)], 0, view);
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
  return lm;
}

const knobAt = (ch, key) => L.mixer.knobs.find((k) => k.ch === ch && k.key === key);

test('where hit areas overlap the nearest control wins, regardless of list order', () => {
  const circle = (id, cx) => ({ id, kind: 'knob', cx, cy: 300, r: 60, ch: 0, key: id });
  const pick = (x, order) => {
    const m = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 });
    m.update([], 0, view); // initialises the control list
    m._controls = order.map((c) => circle(c, c === 'a' ? 300 : 340));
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

// Open hand with only the index finger out, fingertip at view pixel (px, py). Palm is 0.15*H long.
function pointingHand(px, py) {
  const n = (x, y) => ({ x: 1 - x / W, y: y / H, z: 0 });
  const wrist = { x: px, y: py + 0.3 * H };
  const lm = Array.from({ length: 21 }, () => n(wrist.x, wrist.y));
  const along = (f, dx = 0) => n(px + dx, wrist.y - (wrist.y - py) * f);
  lm[0] = n(wrist.x, wrist.y);
  lm[9] = n(px + 8, wrist.y - 0.15 * H);
  lm[5] = n(px - 8, wrist.y - 0.15 * H);
  lm[13] = n(px + 16, wrist.y - 0.14 * H);
  lm[17] = n(px + 24, wrist.y - 0.12 * H);
  lm[6] = along(0.6);
  lm[8] = along(1); // index extended: tip is farther from the wrist than its PIP
  for (const [tip, pip] of [[12, 10], [16, 14], [20, 18]]) {
    lm[pip] = along(0.6, 14);
    lm[tip] = along(0.3, 14); // curled: tip closer to the wrist than its PIP
  }
  lm[4] = along(0.35, -30); // thumb tucked, far from the index tip
  return lm;
}

const platterOf = (deck) => deck.platter;
const pointAt = (m, deck, rho, angle, t) => {
  const { cx, cy, r } = platterOf(deck);
  return m.update([pointingHand(cx + Math.cos(angle) * r * rho, cy + Math.sin(angle) * r * rho)], t, view);
};

test('a pointing hand is recognised as pointing; a pinch and an open hand are not', () => {
  assert.equal(new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 }).update([pointingHand(300, 300)], 0, view).hands[0].pointing, true);
  assert.equal(new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 }).update([hand(300, 300)], 0, view).hands[0].pointing, false);
  assert.equal(new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 }).update([openHand(300, 300)], 0, view).hands[0].pointing, false);
});

test('pointing at the rim brakes the record, more towards the edge; lifting lets go', () => {
  const at_ = (rho) => {
    const m = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 });
    let s;
    for (let i = 0; i < 4; i++) s = pointAt(m, A, rho, 0.3, i / FPS);
    return s;
  };
  assert.equal(at_(0.6).nudge[0], 0); // inside the rim band
  const light = at_(0.8).nudge[0];
  const heavy = at_(1.0).nudge[0];
  assert.ok(light < 0 && heavy < light, `${light} ${heavy}`);
  assert.ok(Math.abs(heavy + BRAKE_MAX) < 1e-9);
  assert.equal(at_(1.0).nudge[1], 0); // the other deck is untouched
  const m = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 });
  pointAt(m, A, 1.0, 0, 0);
  assert.equal(m.update([], 0.05, view).nudge[0], 0);
});

test('circling a pointing finger near the centre speeds up (cw) or slows (acw), capped', () => {
  const circle = (degPerFrame, frames = 40) => {
    const m = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 });
    let s;
    for (let i = 0; i < frames; i++) s = pointAt(m, A, 0.3, (degPerFrame * i * Math.PI) / 180, i / FPS);
    return s;
  };
  const cw = circle(12).nudge[0];
  const acw = circle(-12).nudge[0];
  assert.ok(cw > 0.01 && acw < -0.01, `${cw} ${acw}`);
  assert.ok(circle(60).nudge[0] <= SPIN_MAX + 1e-9);
  assert.equal(circle(0).nudge[0], 0); // holding still on the label does nothing
  assert.equal(circle(1).nudge[0], 0); // tiny drift stays inside the dead band
});

test('touching does not happen with a pinch or with an out-of-range hand', () => {
  const m = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 });
  const { cx, cy, r } = A.platter;
  const s = m.update([hand(cx + r * 0.95, cy)], 0, view); // a pinch on the rim grabs (scratch) instead
  assert.equal(s.nudge[0], 0);
  assert.equal(s.grabbed[0], true);
  const far = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 });
  const small = pointingHand(cx + r * 0.95, cy);
  const sc = 0.3; // shrink the hand around its fingertip so it reads as far away
  const tip = small[8];
  const shrunk = small.map((p) => ({ ...p, x: tip.x + (p.x - tip.x) * sc, y: tip.y + (p.y - tip.y) * sc }));
  const sf = far.update([shrunk], 0, view);
  assert.equal(sf.hands[0].active, false);
  assert.equal(sf.nudge[0], 0);
});

test('rim drag and spin on the same deck combine; decks are independent', () => {
  const m = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 });
  let s;
  for (let i = 0; i < 40; i++) {
    const rim = pointingHand(B.platter.cx + B.platter.r * 0.95, B.platter.cy);
    const spin = pointingHand(
      A.platter.cx + A.platter.r * 0.3 * Math.cos(i * 0.2),
      A.platter.cy + A.platter.r * 0.3 * Math.sin(i * 0.2),
    );
    s = m.update([spin, rim], i / FPS, view);
  }
  assert.ok(s.nudge[0] > 0 && s.nudge[1] < 0, `${s.nudge}`);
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
  const play = mid(B.play); // deck B START/STOP, near the bottom-right of the screen
  const cam = camFor(play.x, play.y, m);
  const s = new GestureMapper({ refReach: 0.15, margin: m, confirmFrames: 1 }).update([handAtCamera(cam)], 0, view);
  assert.deepEqual(s.presses.play, [false, true]);
  assert.ok(cam.x > m && cam.y < 1 - m + 0.2);
  // a margin-less mapper reads the same camera point somewhere else entirely
  const off = new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 }).update([handAtCamera(cam)], 0, view);
  assert.deepEqual(off.presses.play, [false, false]);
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
  for (let i = 1; i <= 30; i++) s = m.update([sizedHand(k.cx, k.cy, DEFAULT_MIN_REACH * 0.8)], i / FPS, view); // "too far" but not by much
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
  const p = { x: A.platter.cx + 50, y: A.platter.cy };
  assert.equal(new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1 }).update([gapHand(p.x, p.y, 0.3)], 0, view).grabbed[0], false); // default threshold misses it
  assert.equal(new GestureMapper({ refReach: 0.15, margin: 0, confirmFrames: 1, pinchOn: on }).update([gapHand(p.x, p.y, 0.3)], 0, view).grabbed[0], true);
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
  for (let i = 1; i <= 15; i++) s = m.update([hand(c.x + len * 0.2 * (i / 15), c.y)], i / FPS, view);
  for (let i = 16; i <= 30; i++) s = m.update([hand(c.x + len * 0.2, c.y)], i / FPS, view); // hand rests, smoothing settles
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
  const p = { x: A.platter.cx + 50, y: A.platter.cy };
  const m = fresh();
  m.update([gapHand(p.x, p.y, 0.1)], 0, view);
  let s;
  for (let i = 1; i <= 6; i++) s = m.update([gapHand(p.x, p.y, 0.33)], i / FPS, view); // loosened, still under the release threshold
  assert.equal(s.grabbed[0], true, 'not yet');
  for (let i = 7; i <= 12; i++) s = m.update([gapHand(p.x, p.y, 0.33)], i / FPS, view);
  assert.equal(s.grabbed[0], false, 'released after ~8 loose frames');
  // a firm pinch with one loose blip never releases
  const k = fresh();
  k.update([gapHand(p.x, p.y, 0.1)], 0, view);
  for (let i = 1; i <= 30; i++) s = k.update([gapHand(p.x, p.y, i % 5 === 0 ? 0.33 : 0.12)], i / FPS, view);
  assert.equal(s.grabbed[0], true);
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
    for (const [name, r] of [['meter', l.mixer.meter], ['crossfader', l.mixer.xfader], ['curve key', l.mixer.curve], ['reverse key', l.mixer.reverse]]) {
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
const lift = (m, t) => m.update([gapHand(listX, 300, 0.9)], t, view); // fingers open: the pinch ends at once

test('each deck has an EJECT key beside START/STOP, inside its section and clear of everything else', () => {
  for (const [w, h] of [[1280, 720], [1024, 768], [640, 360]]) {
    const l = layout(w, h);
    l.decks.forEach((d) => {
      assert.ok(d.eject.x0 >= d.play.x1, 'beside, not on top of, START/STOP');
      assert.ok(d.eject.x1 <= d.section.x1 && d.eject.x0 >= d.section.x0, 'inside the deck section');
      assert.ok(d.eject.y0 > d.platter.cy + d.platter.r * 1.05, 'below the record');
      assert.ok(d.eject.x1 - d.eject.x0 > h * 0.08 && d.eject.y1 - d.eject.y0 > h * 0.06, 'big enough to hit');
    });
  }
});

test('pinching EJECT is a one-shot press for that deck', () => {
  const m = fresh();
  const p = mid(L.decks[1].eject);
  assert.deepEqual(m.update([at(p)], 0, view).presses.eject, [false, true]);
  assert.deepEqual(m.update([at(p)], 1 / 30, view).presses.eject, [false, false], 'not repeated while held');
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
