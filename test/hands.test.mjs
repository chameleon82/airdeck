import test from 'node:test';
import assert from 'node:assert/strict';
import { HandTracker, delegateOrder, ENGINES } from '../src/hands.js';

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
  const v = { readyState: 4, currentTime, videoWidth: 640, videoHeight: 360, _cb: null };
  if (frameCallbacks) v.requestVideoFrameCallback = (cb) => { v._cb = cb; };
  v.newFrame = () => v._cb?.(); // the browser delivering a camera frame
  return v;
}

test('delegate order: phones feed the GPU from a canvas, desktop uses the video directly, and the user can force any', () => {
  const gpu = (canvas) => ({ delegate: 'GPU', canvas, gl: canvas });
  const cpu = { delegate: 'CPU', canvas: false, gl: false };
  assert.deepEqual(delegateOrder('auto', true), [gpu(true), cpu]);
  assert.deepEqual(delegateOrder('auto', false), [gpu(false), cpu]);
  assert.deepEqual(delegateOrder('auto', true, 'bad'), [cpu], 'a phone whose GPU was found broken goes straight to CPU');
  assert.deepEqual(delegateOrder('auto', true, 'ok'), [gpu(true), cpu]);
  assert.deepEqual(delegateOrder('gpu', true), [gpu(false), cpu]);
  assert.deepEqual(delegateOrder('gpu-canvas', false), [gpu(true), cpu]);
  assert.deepEqual(delegateOrder('cpu', false), [cpu]);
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

// A canvas stand-in that records what was drawn into it.
function fakeCanvas() {
  const c = { width: 0, height: 0, draws: [] };
  c.getContext = () => ({ drawImage: (src, x, y, w, h) => c.draws.push({ src, w, h }) });
  return c;
}

test('with canvas input the detector is given a copy in a canvas, not the video element', () => {
  const v = fakeVideo({ frameCallbacks: true });
  const t = new HandTracker(v);
  const seen = [];
  t.landmarker = { detectForVideo: (input) => (seen.push(input), { landmarks: [], worldLandmarks: [] }) };
  t._makeCanvas = fakeCanvas;
  t.canvasInput = true;
  t.watchFrames();
  clock += 33;
  v.newFrame();
  t.detect();
  assert.equal(seen.length, 1);
  assert.notEqual(seen[0], v, 'not the <video>');
  assert.deepEqual([seen[0].width, seen[0].height], [640, 360]);
  assert.equal(seen[0].draws[0].src, v, 'the frame was drawn into the canvas first');
  // and the label tells the user which path is running
  t.delegate = 'GPU';
  assert.equal(t.label, 'GPU·canvas');
  t.canvasInput = false;
  assert.equal(t.label, 'GPU');
});

// A tracker that is running the GPU backend in the phone "auto" setup, with a CPU detector available for the check.
function gpuTracker({ cpuFindsHands }) {
  const v = fakeVideo({ frameCallbacks: true });
  const t = new HandTracker(v);
  t.landmarker = fakeLandmarker({ hands: 0 });
  t.delegate = 'GPU';
  t._watch = true;
  t._makeCanvas = fakeCanvas;
  t._HandLandmarker = {};
  const created = [];
  t._create = async (delegate, mode = 'VIDEO') => {
    created.push(`${delegate}/${mode}`);
    if (mode === 'IMAGE') return { detect: () => ({ landmarks: cpuFindsHands ? [hand()] : [] }), close() {} };
    return fakeLandmarker({ hands: 1 });
  };
  const verdicts = [];
  t.onVerdict = (x) => verdicts.push(x);
  t.watchFrames();
  const frame = () => {
    clock += 33;
    v.newFrame();
    return t.detect();
  };
  return { t, created, verdicts, frame };
}

test('self-check: GPU sees no hands but the CPU does -> switch to CPU, remember it, tell the user', async () => {
  const { t, created, verdicts, frame } = gpuTracker({ cpuFindsHands: true });
  clock = 10000;
  for (let i = 0; i < 25; i++) frame();
  assert.deepEqual(created, [], 'not before the detector has run for a while (30 frames)');
  for (let i = 0; i < 10; i++) frame();
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(created, ['CPU/IMAGE', 'CPU/VIDEO'], 'a CPU probe, then the real CPU detector');
  assert.equal(t.delegate, 'CPU');
  assert.deepEqual(verdicts, ['bad']);
  assert.match(t.note, /GPU detector found no hands where the CPU one did/);
  assert.equal(t.canvasInput, false);
  assert.equal(t._watch, false, 'and it stops checking');
});

test('self-check: nobody in front of the camera (CPU finds nothing either) keeps the GPU, checks sparingly', async () => {
  const { t, created, verdicts, frame } = gpuTracker({ cpuFindsHands: false });
  clock = 10000;
  for (let i = 0; i < 40; i++) frame();
  for (let round = 0; round < 3; round++) {
    clock += 3000;
    frame();
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.equal(t.delegate, 'GPU');
  assert.deepEqual(verdicts, []);
  assert.equal(created.filter((c) => c === 'CPU/IMAGE').length, 1, 'one probe detector, reused');
  const before = t.landmarker.calls.length;
  clock += 1000; // less than 3 s since the last check: no new check
  frame();
  assert.equal(t.landmarker.calls.length, before + 1, 'detection itself carries on every frame');
});

test('self-check: if the GPU detector finds a hand by itself it is remembered as working, and no probe is ever made', () => {
  const { t, created, verdicts, frame } = gpuTracker({ cpuFindsHands: true });
  t.landmarker = fakeLandmarker({ hands: 1 });
  clock = 10000;
  for (let i = 0; i < 5; i++) frame();
  assert.deepEqual(verdicts, ['ok']);
  assert.deepEqual(created, []);
  assert.equal(t._watch, false);
});

test('self-check only runs in the phone auto setup, and gives up after a minute', async () => {
  const off = gpuTracker({ cpuFindsHands: true });
  off.t._watch = false; // e.g. the user picked a backend by hand, or on desktop
  clock = 10000;
  for (let i = 0; i < 40; i++) off.frame();
  clock += 3000;
  off.frame();
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(off.created, []);
  assert.equal(off.t.delegate, 'GPU');

  const { t, created, frame } = gpuTracker({ cpuFindsHands: false });
  clock = 10000;
  for (let i = 0; i < 40; i++) frame();
  for (let round = 0; round < 40; round++) {
    clock += 3100;
    frame();
    await new Promise((r) => setTimeout(r, 1));
  }
  assert.ok(t._checks <= 20, `${t._checks} checks`);
  assert.equal(created.filter((c) => c === 'CPU/IMAGE').length, 1);
});

// MediaPipe stand-ins for the engine loader and createFromOptions.
function fakeModule(log, tag) {
  return {
    FilesetResolver: { forVisionTasks: async (base) => (log.push(`fileset ${base}`), { base }) },
    HandLandmarker: {
      createFromOptions: async (fileset, options) => {
        log.push(`create ${tag} ${options.baseOptions.delegate}/${options.runningMode}${options.canvas ? '+canvas' : ''}`);
        return fakeLandmarker();
      },
    },
  };
}

test('newest MediaPipe is the default engine, the old one stays available', () => {
  assert.deepEqual(ENGINES, ['1.5.0', '0.10.21']);
});

test('loads the requested MediaPipe build from the CDN with its own wasm folder', async () => {
  const t = new HandTracker(fakeVideo());
  const log = [];
  t._import = async (url) => (log.push(`import ${url}`), fakeModule(log, 'x'));
  await t.loadEngine('1.5.0');
  assert.equal(t.engine, '1.5.0');
  assert.deepEqual(log, [
    'import https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.5.0/vision_bundle.mjs',
    'fileset https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.5.0/wasm',
  ]);
  assert.equal(t.note, null);
});

test('if the requested engine cannot be loaded the other one is used, and the user is told', async () => {
  const t = new HandTracker(fakeVideo());
  const log = [];
  t._import = async (url) => {
    log.push(url.match(/@(\d[\d.]*)\//)[1]);
    if (url.includes('@1.5.0')) throw new Error('404');
    return fakeModule([], 'old');
  };
  await t.loadEngine('1.5.0');
  assert.deepEqual(log, ['1.5.0', '0.10.21']);
  assert.equal(t.engine, '0.10.21');
  assert.match(t.note, /MediaPipe 1\.5\.0 could not be loaded, using 0\.10\.21/);
});

test('if no engine can be loaded the error is surfaced', async () => {
  const t = new HandTracker(fakeVideo());
  t._import = async () => {
    throw new Error('offline');
  };
  await assert.rejects(() => t.loadEngine('1.5.0'), /offline/);
  assert.match(t.error, /could not load MediaPipe: offline/);
});

test('the GPU detector gets its own WebGL canvas in the canvas setups, the CPU one and plain GPU do not', async () => {
  const t = new HandTracker(fakeVideo());
  const log = [];
  t._import = async () => fakeModule(log, 'v');
  t._makeCanvas = fakeCanvas;
  await t.loadEngine('1.5.0');
  log.length = 0;
  await t.setDelegate('gpu-canvas');
  await t.setDelegate('gpu');
  await t.setDelegate('cpu');
  assert.deepEqual(log, ['create v GPU/VIDEO+canvas', 'create v GPU/VIDEO', 'create v CPU/VIDEO']);
});

test('switching engine while running re-creates the detector with the same backend preference', async () => {
  const t = new HandTracker(fakeVideo());
  const log = [];
  t._import = async (url) => fakeModule(log, url.match(/@(\d[\d.]*)\//)[1]);
  t._makeCanvas = fakeCanvas;
  await t.loadEngine('0.10.21');
  await t.setDelegate('gpu-canvas');
  log.length = 0;
  await t.setEngine('1.5.0');
  assert.equal(t.engine, '1.5.0');
  assert.deepEqual(log.filter((l) => l.startsWith('create')), ['create 1.5.0 GPU/VIDEO+canvas']);
  assert.equal(t.label, 'GPU·canvas');
});
