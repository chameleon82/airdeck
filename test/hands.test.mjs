import test from 'node:test';
import assert from 'node:assert/strict';
import { HandTracker, delegateOrder } from '../src/hands.js';

// A controllable clock, so frame-rate limiting can be tested exactly.
let clock = 0;
Object.defineProperty(globalThis, 'performance', { value: { now: () => clock }, configurable: true });

const hand = () => Array.from({ length: 21 }, () => ({ x: 0.5, y: 0.5, z: 0 }));
function fakeLandmarker({ hands = 0, throws = false } = {}) {
  const calls = [];
  return {
    calls,
    closed: false,
    close() { this.closed = true; },
    detectForVideo(video, ts) {
      calls.push(ts);
      if (throws) throw new Error('GPU kaboom');
      return { landmarks: Array.from({ length: hands }, hand), worldLandmarks: Array.from({ length: hands }, hand) };
    },
  };
}
function fakeVideo({ frameCallbacks = true, currentTime = 0 } = {}) {
  const v = { readyState: 4, currentTime, _cb: null };
  if (frameCallbacks) v.requestVideoFrameCallback = (cb) => { v._cb = cb; };
  v.newFrame = () => v._cb?.(); // the browser delivering a camera frame
  return v;
}

test('delegate order: phones default to CPU, desktop tries GPU first, and the user can force either', () => {
  assert.deepEqual(delegateOrder('auto', true), ['CPU']);
  assert.deepEqual(delegateOrder('auto', false), ['GPU', 'CPU']);
  assert.deepEqual(delegateOrder('gpu', true), ['GPU', 'CPU']);
  assert.deepEqual(delegateOrder('cpu', false), ['CPU']);
});

test('detection follows camera frame callbacks even when video.currentTime never changes (phones)', () => {
  const v = fakeVideo({ frameCallbacks: true, currentTime: 0 });
  const t = new HandTracker(v);
  t.landmarker = fakeLandmarker();
  t.watchFrames();
  assert.equal(t.detect(), null, 'no frame yet');
  for (let i = 1; i <= 5; i++) {
    clock += 33;
    v.newFrame();
    assert.ok(t.detect(), `frame ${i} is detected although currentTime is stuck at 0`);
    assert.equal(t.detect(), null, 'and the same frame is never processed twice');
  }
  assert.equal(t.landmarker.calls.length, 5);
});

test('without frame callbacks it still keeps detecting if currentTime is stuck, at a bounded rate', () => {
  const v = fakeVideo({ frameCallbacks: false, currentTime: 0 });
  const t = new HandTracker(v);
  t.landmarker = fakeLandmarker();
  clock = 1000;
  assert.ok(t.detect(), 'first call');
  clock += 10;
  assert.equal(t.detect(), null, 'too soon, no new frame signal at all');
  clock += 40;
  assert.ok(t.detect(), 'enough time has passed to assume a new frame');
  v.currentTime = 0.5; // a working currentTime counts as a new frame at once
  clock += 1;
  assert.ok(t.detect());
});

test('stats count processed frames and frames with hands, for the on-screen diagnostics', () => {
  const v = fakeVideo({ frameCallbacks: true });
  const t = new HandTracker(v);
  t.landmarker = fakeLandmarker({ hands: 0 });
  t.watchFrames();
  clock = 5000;
  v.newFrame();
  t.detect();
  t.landmarker = fakeLandmarker({ hands: 2 });
  clock = 5033;
  v.newFrame();
  const out = t.detect();
  assert.equal(out.landmarks.length, 2);
  assert.deepEqual({ frames: t.stats.frames, withHands: t.stats.withHands }, { frames: 2, withHands: 1 });
  assert.equal(t.stats.lastAt, 5033);
});

test('a detector that throws is survivable: the error is recorded and the loop gets null, not an exception', () => {
  const v = fakeVideo({ frameCallbacks: true });
  const t = new HandTracker(v);
  t.landmarker = fakeLandmarker({ throws: true });
  t.delegate = 'CPU';
  t.watchFrames();
  v.newFrame();
  assert.equal(t.detect(), null);
  assert.match(t.error, /detector error: GPU kaboom/);
});

test('a GPU detector that keeps throwing is replaced by the CPU one', async () => {
  const v = fakeVideo({ frameCallbacks: true });
  const t = new HandTracker(v);
  t.landmarker = fakeLandmarker({ throws: true });
  t.delegate = 'GPU';
  t._HandLandmarker = {};
  const made = [];
  t._create = async (delegate) => {
    made.push(delegate);
    return fakeLandmarker({ hands: 1 });
  };
  t.watchFrames();
  for (let i = 0; i < 3; i++) {
    clock += 33;
    v.newFrame();
    t.detect();
  }
  await new Promise((r) => setTimeout(r)); // let the switch finish
  assert.deepEqual(made, ['CPU'], 'only the CPU backend was created, and it replaced the failing one');
  assert.equal(t.delegate, 'CPU');
  assert.equal(t.error, null, 'the error clears once the replacement works');
  clock += 33;
  v.newFrame();
  assert.ok(t.detect(), 'and detection resumes');
});

test('switching delegate closes the old detector and falls back when the first choice cannot start', async () => {
  const t = new HandTracker(fakeVideo());
  const old = fakeLandmarker();
  t.landmarker = old;
  t._HandLandmarker = {};
  const tried = [];
  t._create = async (delegate) => {
    tried.push(delegate);
    if (delegate === 'GPU') throw new Error('no WebGL2');
    return fakeLandmarker();
  };
  await t.setDelegate('gpu');
  assert.equal(old.closed, true);
  assert.deepEqual(tried, ['GPU', 'CPU']);
  assert.equal(t.delegate, 'CPU');
});

test('if no backend can start, the reason is surfaced', async () => {
  const t = new HandTracker(fakeVideo());
  t._HandLandmarker = {};
  t._create = async () => {
    throw new Error('wasm blocked');
  };
  await assert.rejects(() => t.setDelegate('auto'), /wasm blocked/);
  assert.match(t.error, /hand model failed to start: wasm blocked/);
});

test('detect does nothing while the detector is being swapped or the video has no data', () => {
  const v = fakeVideo({ frameCallbacks: true });
  const t = new HandTracker(v);
  t.watchFrames();
  v.newFrame();
  assert.equal(t.detect(), null, 'no landmarker yet');
  t.landmarker = fakeLandmarker();
  v.readyState = 1;
  assert.equal(t.detect(), null, 'video not ready');
});
