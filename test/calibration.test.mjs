import test from 'node:test';
import assert from 'node:assert/strict';
import { PinchCalibration, CLOSED_ZONE_MAX, OPEN_ZONE_MIN } from '../src/calibration.js';

const DT = 1 / 30;
// Feed `frames` frames of the same readings starting at time t; returns the next time.
function feed(cal, readings, frames, t) {
  for (let i = 0; i < frames; i++, t += DT) cal.update(readings, t);
  return t;
}

test('step 1 waits for the user to be ready, then fills while the pinch is held', () => {
  const cal = new PinchCalibration();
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
  const cal = new PinchCalibration();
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
  const cal = new PinchCalibration();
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
  const cal = new PinchCalibration();
  let t = feed(cal, [0.1], 70, 0);
  assert.equal(cal.phase, 'open');
  t = feed(cal, [0.1], 10, t); // still pinching right after the switch
  assert.equal(cal.progress, 0);
  assert.equal(cal.samples.open.length, 0);
  assert.match(cal.message, /open/i);
});

test('two hands: step 1 uses the most pinched one, step 2 the most open one', () => {
  const cal = new PinchCalibration();
  let t = feed(cal, [0.14, 0.8], 15, 0);
  assert.equal(cal.reading, 0.14);
  t = feed(cal, [0.14, 0.8], 60, t);
  assert.equal(cal.phase, 'open');
  t = feed(cal, [0.14, 0.85], 20, t);
  assert.equal(cal.reading, 0.85);
});

test('only in-zone readings are recorded as samples', () => {
  const cal = new PinchCalibration();
  let t = feed(cal, [0.1], 30, 0);
  t = feed(cal, [0.6], 6, t); // out of zone
  assert.ok(cal.samples.closed.every((v) => v < CLOSED_ZONE_MAX));
  assert.ok(!cal.samples.closed.includes(0.6));
  assert.ok(OPEN_ZONE_MIN > CLOSED_ZONE_MAX - 0.01);
});

test('fails with a helpful message when no clear pinch is ever seen', () => {
  const cal = new PinchCalibration();
  feed(cal, [0.7], 30 * 26, 0); // 26 s of an open hand during the pinch step
  assert.equal(cal.phase, 'failed');
  assert.match(cal.message, /couldn't get a clear reading/i);
  assert.equal(cal.result, null);
});

test('fails when pinched and open readings are too similar to tell apart', () => {
  const cal = new PinchCalibration();
  let t = feed(cal, [0.4], 80, 0); // in the closed zone, but barely
  assert.equal(cal.phase, 'open');
  feed(cal, [0.6], 80, t); // in the open zone, but barely: gap under 0.2
  assert.equal(cal.phase, 'failed');
});

test('a finished or failed calibration ignores further input', () => {
  const cal = new PinchCalibration();
  let t = feed(cal, [0.16], 80, 0);
  t = feed(cal, [0.9], 80, t);
  const res = cal.result;
  feed(cal, [0.1], 50, t);
  assert.equal(cal.phase, 'done');
  assert.equal(cal.result, res);
});
