import test from 'node:test';
import assert from 'node:assert/strict';
import { Calibration, CLOSED_ZONE_MAX, OPEN_ZONE_MIN, STEPS, SWEEP_LIMITS, flatOnFromGaps, FLAT_TOGETHER_MAX, chordMinFromPeaks, CHORD_MIN_LIMITS } from '../src/calibration.js';

const DT = 1 / 30;
// Feed `frames` frames of the same readings starting at time t; returns the next time.
function feed(cal, readings, frames, t) {
  for (let i = 0; i < frames; i++, t += DT) cal.update(readings, t);
  return t;
}

test('step 1 waits for the user to be ready, then fills while the pinch is held', () => {
  const cal = new Calibration({ steps: ['closed', 'open'] });
  assert.equal(cal.phase, 'closed');
  assert.equal(cal.step, 1);
  let t = feed(cal, [0.12], 10, 0); // still inside the settle time
  assert.equal(cal.progress, 0);
  t = feed(cal, [0.12], 40, t); // 14 frames of settle left, then ~26 counted
  assert.ok(cal.progress > 0.3 && cal.progress < 1, `${cal.progress}`);
  assert.equal(cal.inZone, true);
  assert.match(cal.message, /holding/i);
});

test('progress only advances in the target zone and drains when the pose is lost', () => {
  const cal = new Calibration({ steps: ['closed', 'open'] });
  let t = feed(cal, [0.1], 40, 0);
  const good = cal.progress;
  assert.ok(good > 0.3);
  t = feed(cal, [0.7], 5, t); // fingers open during the pinch step
  assert.ok(cal.progress < good, 'drains');
  assert.equal(cal.inZone, false);
  assert.match(cal.message, /closer/i);
  t = feed(cal, [], 3, t); // hand disappears
  assert.equal(cal.reading, null);
  assert.match(cal.message, /show your hand/i);
});

test('full run: pinch, then open, produces a personal threshold and finishes', () => {
  const cal = new Calibration({ steps: ['closed', 'open'] });
  let t = feed(cal, [0.16], 80, 0);
  assert.equal(cal.phase, 'open');
  assert.equal(cal.step, 2);
  t = feed(cal, [0.9], 80, t);
  assert.equal(cal.phase, 'done');
  assert.equal(cal.progress, 1);
  const { on, closed, open } = cal.result;
  assert.ok(on > closed && on < open, `${closed} < ${on} < ${open}`);
  assert.ok(Math.abs(closed - 0.16) < 1e-9 && Math.abs(open - 0.9) < 1e-9);
});

test('step 2 gives time to open the hand: the pinch frames just after step 1 do not count', () => {
  const cal = new Calibration({ steps: ['closed', 'open'] });
  let t = feed(cal, [0.1], 70, 0);
  assert.equal(cal.phase, 'open');
  t = feed(cal, [0.1], 10, t); // still pinching right after the switch
  assert.equal(cal.progress, 0);
  assert.equal(cal.samples.open.length, 0);
  assert.match(cal.message, /open/i);
});

test('two hands: step 1 uses the most pinched one, step 2 the most open one', () => {
  const cal = new Calibration({ steps: ['closed', 'open'] });
  let t = feed(cal, [0.14, 0.8], 15, 0);
  assert.equal(cal.reading, 0.14);
  t = feed(cal, [0.14, 0.8], 60, t);
  assert.equal(cal.phase, 'open');
  t = feed(cal, [0.14, 0.85], 20, t);
  assert.equal(cal.reading, 0.85);
});

test('only in-zone readings are recorded as samples', () => {
  const cal = new Calibration({ steps: ['closed', 'open'] });
  let t = feed(cal, [0.1], 30, 0);
  t = feed(cal, [0.6], 6, t); // out of zone
  assert.ok(cal.samples.closed.every((v) => v < CLOSED_ZONE_MAX));
  assert.ok(!cal.samples.closed.includes(0.6));
  assert.ok(OPEN_ZONE_MIN > CLOSED_ZONE_MAX - 0.01);
});

test('fails with a helpful message when no clear pinch is ever seen', () => {
  const cal = new Calibration({ steps: ['closed', 'open'] });
  feed(cal, [0.7], 30 * 26, 0); // 26 s of an open hand during the pinch step
  assert.equal(cal.phase, 'failed');
  assert.match(cal.message, /couldn't get a clear reading/i);
  assert.equal(cal.result, null);
});

test('fails when pinched and open readings are too similar to tell apart', () => {
  const cal = new Calibration({ steps: ['closed', 'open'] });
  let t = feed(cal, [0.4], 80, 0); // in the closed zone, but barely
  assert.equal(cal.phase, 'open');
  feed(cal, [0.6], 80, t); // in the open zone, but barely: gap under 0.2
  assert.equal(cal.phase, 'failed');
});

test('a finished or failed calibration ignores further input', () => {
  const cal = new Calibration({ steps: ['closed', 'open'] });
  let t = feed(cal, [0.16], 80, 0);
  t = feed(cal, [0.9], 80, t);
  const res = cal.result;
  feed(cal, [0.1], 50, t);
  assert.equal(cal.phase, 'done');
  assert.equal(cal.result, res);
});

// ---- the four-step flow: distance -> pinch -> open -> twist
const pose = (o) => [{ pinch: 0.9, reach: 0.3, roll: 0, ...o }];

// Feed frames where `fn(i)` gives the hands for frame i; returns the next time.
function run(cal, frames, t, fn) {
  for (let i = 0; i < frames; i++, t += DT) cal.update(fn(i), t);
  return t;
}

test('the default flow has five steps in order', () => {
  assert.deepEqual(STEPS, ['distance', 'closed', 'open', 'twist', 'click']);
  const cal = new Calibration();
  assert.equal(cal.phase, 'distance');
  assert.equal(cal.step, 1);
});

test('distance step: holding the hands still records the comfortable reach', () => {
  const cal = new Calibration();
  let t = run(cal, 100, 0, () => pose({ reach: 0.32 }));
  assert.equal(cal.phase, 'closed', 'moved on after holding still');
  assert.equal(cal.samples.distance.length > 40, true);
  const med = cal.samples.distance.sort((a, b) => a - b)[Math.floor(cal.samples.distance.length / 2)];
  assert.ok(Math.abs(med - 0.32) < 1e-9);
});

test('distance step: waving the hands around does not count, with a clear instruction', () => {
  const cal = new Calibration();
  run(cal, 90, 0, (i) => pose({ reach: i % 2 ? 0.2 : 0.4 })); // size flips by a factor of two every frame
  assert.equal(cal.phase, 'distance');
  assert.equal(cal.progress, 0);
  assert.match(cal.message, /hold your (flat )?hand still/i);
});

test('distance step: two hands are averaged and no hands asks to show them', () => {
  const cal = new Calibration();
  run(cal, 5, 0, () => [{ pinch: 0.8, reach: 0.3 }, { pinch: 0.8, reach: 0.34 }]);
  assert.ok(Math.abs(cal.reach - 0.32) < 1e-9);
  run(cal, 3, 1, () => []);
  assert.equal(cal.reading, null);
  assert.match(cal.message, /show your hands?/i);
});

// A full run: still hands, firm pinch, wide open, then twist +-`halfRange` radians while pinching.
function fullRun(halfRange, { reach = 0.28 } = {}) {
  const cal = new Calibration({ steps: ['distance', 'closed', 'open', 'twist'] });
  let t = run(cal, 100, 0, () => pose({ reach }));
  t = run(cal, 80, t, () => pose({ reach, pinch: 0.15 }));
  t = run(cal, 80, t, () => pose({ reach, pinch: 0.9 }));
  assert.equal(cal.phase, 'twist');
  // twist back and forth for ~6 s
  t = run(cal, 180, t, (i) => pose({ reach, pinch: 0.15, roll: Math.sin(i / 14) * halfRange }));
  return cal;
}

test('full run finishes with the distance, pinch threshold and knob sweep', () => {
  const cal = fullRun(0.9); // total twist range about 1.8 rad
  assert.equal(cal.phase, 'done');
  const r = cal.result;
  assert.ok(Math.abs(r.refReach - 0.28) < 1e-9);
  assert.ok(r.on > r.closed && r.on < r.open);
  assert.ok(r.twistRange > 1.5 && r.twistRange < 1.9, `${r.twistRange}`);
  assert.ok(Math.abs(r.sweep - r.twistRange * 0.8) < 1e-9);
});

test('knob sweep follows the comfortable twist range, within limits', () => {
  assert.ok(fullRun(1.2).result.sweep > fullRun(0.6).result.sweep, 'a wider wrist range gives a wider sweep');
  assert.ok(fullRun(0.5).result.sweep >= SWEEP_LIMITS[0], 'never below the lower limit');
  assert.ok(fullRun(2.9).result.sweep <= SWEEP_LIMITS[1], 'never above the upper limit');
});

test('twist step: needs a pinch, and enough movement, before it finishes', () => {
  const cal = new Calibration({ steps: ['twist'] });
  // hands open (no pinch) while turning: nothing counts
  let t = run(cal, 60, 0, (i) => pose({ pinch: 0.9, roll: Math.sin(i / 5) }));
  assert.equal(cal.progress, 0);
  assert.match(cal.message, /keep pinching/i);
  // pinching but hardly turning: time passes, range is too small to finish
  t = run(cal, 150, t, () => pose({ pinch: 0.15, roll: 0.05 }));
  assert.equal(cal.phase, 'twist');
  assert.match(cal.message, /turn your hand/i);
  assert.ok(cal.progress < 0.2, `${cal.progress}`);
  // now turn properly
  run(cal, 150, t, (i) => pose({ pinch: 0.15, roll: Math.sin(i / 12) * 0.7 }));
  assert.equal(cal.phase, 'done');
});

test('twist step handles the angle wrapping around, so a big turn is not lost', () => {
  const cal = new Calibration({ steps: ['twist'] });
  // roll goes 3.0 -> -3.0 across the +-pi seam, which is only a small real rotation the long way round
  let t = run(cal, 30, 0, () => pose({ pinch: 0.15, roll: 3.0 }));
  run(cal, 20, t, (i) => pose({ pinch: 0.15, roll: 3.0 + (i / 20) * 0.5 > Math.PI ? 3.0 + (i / 20) * 0.5 - 2 * Math.PI : 3.0 + (i / 20) * 0.5 }));
  assert.ok(cal.range.max - cal.range.min < 0.7, `${cal.range.max - cal.range.min}`);
});

// ---- the distance step also learns what a flat hand looks like for this user
const flatPose = (gap, o = {}) => [{ pinch: 0.9, reach: 0.3, roll: 0, gap, extended: true, ...o }];

test('distance step: curled fingers are asked to straighten, and nothing counts', () => {
  const cal = new Calibration({ steps: ['distance'] });
  run(cal, 90, 0, () => flatPose(0.3, { extended: false }));
  assert.equal(cal.progress, 0);
  assert.match(cal.message, /straighten your index and middle fingers/i);
});

test('distance step: spread fingers are asked to come together, and nothing counts', () => {
  const cal = new Calibration({ steps: ['distance'] });
  run(cal, 90, 0, () => flatPose(FLAT_TOGETHER_MAX + 0.1));
  assert.equal(cal.progress, 0);
  assert.match(cal.message, /put your index and middle fingers together/i);
});

test('distance step: a steady flat hand counts, and its finger gap is reported live', () => {
  const cal = new Calibration({ steps: ['distance'] });
  run(cal, 40, 0, () => flatPose(0.41));
  assert.ok(cal.progress > 0);
  assert.equal(cal.gap, 0.41);
  assert.equal(cal.inZone, true);
});

test('distance step: of several hands, the flattest one is measured', () => {
  const cal = new Calibration({ steps: ['distance'] });
  run(cal, 5, 0, () => [...flatPose(0.8), ...flatPose(0.33), ...flatPose(0.2, { extended: false })]);
  assert.equal(cal.gap, 0.33);
});

test('the finish reports the limit for "four fingers together" learned from the user\'s own flat hand', () => {
  const cal = new Calibration({ steps: ['distance'] });
  run(cal, 120, 0, () => flatPose(0.4));
  assert.equal(cal.phase, 'done');
  assert.ok(Math.abs(cal.result.flatOn - (0.4 * 1.3 + 0.05)) < 1e-9, `${cal.result.flatOn}`);
  assert.ok(cal.result.flatOn > 0.4, 'the limit is above their own flat hand');
});

test('without finger data (older callers) the distance step still works and offers no limit', () => {
  const cal = new Calibration({ steps: ['distance'] });
  run(cal, 120, 0, () => [{ pinch: 0.9, reach: 0.3 }]);
  assert.equal(cal.phase, 'done');
  assert.equal(cal.result.flatOn, undefined);
});

test('flatOnFromGaps: needs enough frames, scales with the hand, and is kept in a sane range', () => {
  assert.equal(flatOnFromGaps([0.4, 0.4]), null);
  const gaps = (v) => Array(40).fill(v);
  assert.ok(Math.abs(flatOnFromGaps(gaps(0.3)) - 0.44) < 1e-9);
  assert.ok(flatOnFromGaps(gaps(0.5)) > flatOnFromGaps(gaps(0.3)), 'looser hands get a looser limit');
  assert.equal(flatOnFromGaps(gaps(0.05)), 0.3, 'never absurdly strict');
  assert.equal(flatOnFromGaps(gaps(1.5)), 0.9, 'never absurdly loose');
  assert.equal(flatOnFromGaps([...gaps(0.3), 5, 5]), flatOnFromGaps(gaps(0.3)), 'a few outliers do not move the median');
});

// ---- both hands: each is measured on its own, and each step waits for both
const two = (l, r) => [{ side: 'L', extended: true, gap: 0.3, pinch: 0.9, reach: 0.3, roll: 0, ...l }, { side: 'R', extended: true, gap: 0.3, pinch: 0.9, reach: 0.3, roll: 0, ...r }];

test('both hands: the surface step waits for the second hand, then records each hand on its own', () => {
  const cal = new Calibration({ steps: ['distance'], both: true });
  let t = run(cal, 60, 0, () => [two({ reach: 0.3 }, {})[0]]); // only the left hand
  assert.equal(cal.progress, 0);
  assert.match(cal.message, /right hand/i);
  t = run(cal, 100, t, () => two({ reach: 0.3 }, { reach: 0.36 }));
  assert.equal(cal.phase, 'done');
  const r = cal.result;
  assert.ok(Math.abs(r.sides.L.reach - 0.3) < 1e-9 && Math.abs(r.sides.R.reach - 0.36) < 1e-9, JSON.stringify(r.sides));
  assert.ok(r.refReach >= 0.3 && r.refReach <= 0.36);
});

test('both hands: one hand is enough after a while, and the other side just uses the shared values', () => {
  const cal = new Calibration({ steps: ['distance'], both: true });
  run(cal, 30 * 24, 0, () => [two({ reach: 0.3 }, {})[0]]);
  assert.equal(cal.phase, 'done');
  assert.ok(cal.result.sides.L && !cal.result.sides.R);
});

test('both hands: pinch thresholds are learned per hand', () => {
  const cal = new Calibration({ steps: ['closed', 'open'], both: true });
  let t = run(cal, 80, 0, () => two({ pinch: 0.12 }, { pinch: 0.2 }));
  assert.equal(cal.phase, 'open');
  t = run(cal, 80, t, () => two({ pinch: 0.85 }, { pinch: 0.95 }));
  assert.equal(cal.phase, 'done');
  const { sides } = cal.result;
  assert.ok(sides.L.on < sides.R.on, `${sides.L.on} < ${sides.R.on}`);
  assert.ok(sides.L.on > sides.L.closed && sides.R.on < sides.R.open);
});

test('both hands: a pinch step does not finish until the slower hand is in the zone, and says which', () => {
  const cal = new Calibration({ steps: ['closed', 'open'], both: true });
  run(cal, 60, 0, () => two({ pinch: 0.12 }, { pinch: 0.7 }));
  assert.equal(cal.phase, 'closed');
  assert.equal(cal.inZone, false);
  assert.match(cal.message, /^Right hand: .*closer/);
});

test('both hands: each hand has its own twist range, and both must turn far enough', () => {
  const cal = new Calibration({ steps: ['twist'], both: true });
  let t = run(cal, 100, 0, (i) => two({ pinch: 0.15, roll: Math.sin(i / 12) * 0.7 }, { pinch: 0.15, roll: 0.02 })); // right hand hardly turns
  assert.equal(cal.phase, 'twist');
  assert.ok(cal.range.max - cal.range.min < 0.2, 'the display shows the hand that has turned least');
  run(cal, 200, t, (i) => two({ pinch: 0.15, roll: Math.sin(i / 12) * 0.7 }, { pinch: 0.15, roll: Math.sin(i / 9) * 0.55 }));
  assert.equal(cal.phase, 'done');
  const { sides } = cal.result;
  assert.ok(sides.L.sweep > sides.R.sweep, `${sides.L.sweep} > ${sides.R.sweep}`);
});

// ---- the click step: curl the pointing fingertip twice with each hand
const pointer = (side, chord) => ({ side, pointing: true, chord, pinch: 0.9, reach: 0.3 });
const tap = (cal, t, sides, depth, { frames = 10 } = {}) => {
  for (let i = 0; i < frames; i++, t += DT) cal.update(sides.map((s) => pointer(s, 100 - depth * Math.sin((Math.PI * i) / (frames - 1)) * 100)), t);
  for (let i = 0; i < 6; i++, t += DT) cal.update(sides.map((s) => pointer(s, 100)), t);
  return t;
};

test('click step: counts finger curls per hand and needs two from each', () => {
  const cal = new Calibration({ steps: ['click'], both: true });
  let t = run(cal, 30, 0, () => [pointer('L', 100), pointer('R', 100)]);
  t = tap(cal, t, ['L'], 0.15);
  t = tap(cal, t, ['L'], 0.15);
  assert.deepEqual(cal.clicks, { L: 2, R: 0 });
  assert.equal(cal.phase, 'click', 'the right hand still has to click');
  assert.match(cal.message, /right hand/i);
  t = tap(cal, t, ['R'], 0.2);
  t = tap(cal, t, ['R'], 0.2);
  assert.equal(cal.phase, 'done');
  // half the typical peak shortening, within limits
  assert.ok(Math.abs(cal.result.chordMin - 0.0875) < 0.02, `${cal.result.chordMin}`);
});

test('click step: a tiny wobble is not a click, and a finger that is not pointing counts nothing', () => {
  const cal = new Calibration({ steps: ['click'] });
  let t = run(cal, 30, 0, () => [pointer('L', 100)]);
  t = tap(cal, t, ['L'], 0.02);
  assert.deepEqual(cal.clicks, { L: 0, R: 0 });
  run(cal, 20, t, () => [{ side: 'L', pointing: false, chord: 50, pinch: 0.9 }]);
  assert.match(cal.message, /point with one finger/i);
});

test('click step: chordMin is half the typical peak, kept in a sane range', () => {
  assert.equal(chordMinFromPeaks([0.02, 0.03]), CHORD_MIN_LIMITS[0]);
  assert.equal(chordMinFromPeaks([0.5, 0.6]), CHORD_MIN_LIMITS[1]);
  assert.equal(chordMinFromPeaks([0.1]), null);
});
