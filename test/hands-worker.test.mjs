import test from 'node:test';
import assert from 'node:assert/strict';
import { WorkerTracker, createTracker } from '../src/hands-worker.js';
import { HandTracker } from '../src/hands.js';

let clock = 0;
Object.defineProperty(globalThis, 'performance', { value: { now: () => clock }, configurable: true });
const bitmaps = [];
globalThis.createImageBitmap = async () => {
  const b = { closed: false, close() { this.closed = true; } };
  bitmaps.push(b);
  return b;
};
const tick = () => new Promise((r) => setTimeout(r, 0));
const hand = () => Array.from({ length: 21 }, () => ({ x: 0.5, y: 0.5, z: 0 }));

function fakeVideo() {
  const v = { readyState: 4, currentTime: 0, srcObject: {}, _cb: null };
  v.requestVideoFrameCallback = (cb) => { v._cb = cb; };
  v.newFrame = () => v._cb?.();
  return v;
}
function fakeWorker() {
  const w = { sent: [], terminated: false, onmessage: null, onerror: null };
  w.postMessage = (msg, transfer) => w.sent.push({ ...msg, transfer });
  w.terminate = () => { w.terminated = true; };
  w.emit = (data) => w.onmessage({ data });
  w.last = (type) => [...w.sent].reverse().find((m) => m.type === type);
  return w;
}
// A tracker whose worker has finished starting up.
async function readyTracker({ pref = 'auto', delegate = 'CPU' } = {}) {
  const video = fakeVideo();
  const w = fakeWorker();
  const t = new WorkerTracker(video, { makeWorker: () => w });
  const started = t.init(pref);
  await tick();
  w.emit({ type: 'ready', delegate });
  await started;
  return { t, w, video };
}
const result = (n = 1, ms = 40) => ({ type: 'result', landmarks: Array.from({ length: n }, hand), world: Array.from({ length: n }, hand), ms });

test('init starts the worker with the CPU backend by default and the GPU one when asked', async () => {
  const a = await readyTracker({ pref: 'auto' });
  assert.equal(a.w.last('init').delegate, 'CPU');
  const b = await readyTracker({ pref: 'gpu', delegate: 'GPU' });
  assert.equal(b.w.last('init').delegate, 'GPU');
  assert.equal(b.t.label, 'GPU·worker');
  assert.ok(b.t.landmarker, 'reports a running detector');
});

test('if the worker has no GPU it says so and uses CPU', async () => {
  const { t } = await readyTracker({ pref: 'gpu', delegate: 'CPU' });
  assert.equal(t.label, 'CPU·worker');
  assert.match(t.note, /no GPU in the background thread, using CPU/);
});

test('a worker that fails to start rejects init, with the reason', async () => {
  const video = fakeVideo();
  const w = fakeWorker();
  const t = new WorkerTracker(video, { makeWorker: () => w });
  const started = t.init('auto');
  await tick();
  w.emit({ type: 'error', message: 'wasm blocked', fatal: true });
  await assert.rejects(started, /hand model failed to start: wasm blocked/);
  assert.match(t.error, /wasm blocked/);
  assert.equal(t.landmarker, null);
});

test('a worker script that cannot even load (onerror) rejects init too', async () => {
  const video = fakeVideo();
  const w = fakeWorker();
  const t = new WorkerTracker(video, { makeWorker: () => w });
  const started = t.init('auto');
  await tick();
  w.onerror({ message: 'Failed to fetch module' });
  await assert.rejects(started, /background detector crashed: Failed to fetch module/);
});

test('detect sends one camera frame to the worker (transferred) and nothing until a new frame arrives', async () => {
  const { t, w, video } = await readyTracker();
  clock = 1000;
  assert.equal(t.detect(), null);
  assert.equal(w.sent.filter((m) => m.type === 'frame').length, 0, 'no camera frame yet');
  video.newFrame();
  assert.equal(t.detect(), null, 'nothing finished yet');
  await tick();
  const frames = w.sent.filter((m) => m.type === 'frame');
  assert.equal(frames.length, 1);
  assert.equal(frames[0].ts, 1000);
  assert.equal(frames[0].transfer.length, 1, 'the bitmap is transferred, not copied');
});

test('only one frame is in flight: frames that arrive while the worker is busy are skipped', async () => {
  const { t, w, video } = await readyTracker();
  clock = 1000;
  video.newFrame();
  t.detect();
  await tick();
  for (let i = 0; i < 5; i++) {
    clock += 16;
    video.newFrame();
    t.detect();
    await tick();
  }
  assert.equal(w.sent.filter((m) => m.type === 'frame').length, 1, 'still just the first one');
  w.emit(result());
  clock += 16;
  video.newFrame();
  t.detect();
  await tick();
  assert.equal(w.sent.filter((m) => m.type === 'frame').length, 2, 'the worker is free again, so the newest frame goes in');
  assert.equal(w.sent.filter((m) => m.type === 'frame')[1].ts, clock, 'and it is the newest, not a stale one');
});

test('a finished result is handed over exactly once, and updates the stats', async () => {
  const { t, w, video } = await readyTracker();
  clock = 5000;
  video.newFrame();
  t.detect();
  await tick();
  clock = 5050;
  w.emit(result(2, 38));
  const out = t.detect();
  assert.equal(out.landmarks.length, 2);
  assert.equal(t.detect(), null, 'the same result is not delivered twice');
  assert.deepEqual({ ...t.stats }, { frames: 1, withHands: 1, lastAt: 5050 });
  assert.equal(t.inferMs, 38);
  w.emit(result(0));
  assert.equal(t.detect().landmarks.length, 0, 'empty results are delivered too (no hands in view)');
  assert.equal(t.stats.withHands, 1);
});

test('a detector error mid-run is shown and does not wedge the pipeline', async () => {
  const { t, w, video } = await readyTracker();
  clock = 100;
  video.newFrame();
  t.detect();
  await tick();
  w.emit({ type: 'error', message: 'GPU kaboom', fatal: false });
  assert.match(t.error, /detector error: GPU kaboom/);
  clock = 140;
  video.newFrame();
  t.detect();
  await tick();
  assert.equal(w.sent.filter((m) => m.type === 'frame').length, 2, 'the next frame is still sent');
});

test('without a frame callback, a stuck currentTime still keeps detection going at a bounded rate', async () => {
  const { t, w, video } = await readyTracker();
  t._useFrameCallback = false;
  clock = 2000;
  t.detect();
  await tick();
  assert.equal(w.sent.filter((m) => m.type === 'frame').length, 1);
  w.emit(result());
  t.detect();
  clock += 10;
  t.detect(); // too soon, the clock says no new frame
  await tick();
  assert.equal(w.sent.filter((m) => m.type === 'frame').length, 1);
  clock += 40;
  t.detect();
  await tick();
  assert.equal(w.sent.filter((m) => m.type === 'frame').length, 2);
});

test('switching backend while running re-initialises the worker and holds frames until it is ready', async () => {
  const { t, w, video } = await readyTracker();
  const switching = t.setDelegate('gpu');
  assert.equal(t.landmarker, null, 'not ready during the switch');
  clock = 300;
  video.newFrame();
  t.detect();
  await tick();
  assert.equal(w.sent.filter((m) => m.type === 'frame').length, 0, 'no frames while switching');
  w.emit({ type: 'ready', delegate: 'GPU' });
  await switching;
  assert.equal(w.last('init').delegate, 'GPU');
  assert.equal(t.label, 'GPU·worker');
});

test('dispose stops the worker and ignores anything it says afterwards', async () => {
  const { t, w } = await readyTracker();
  t.dispose();
  assert.equal(w.terminated, true);
  w.emit(result());
  assert.equal(t.detect(), null);
  assert.equal(t.stats.frames, 0);
});

test('a bitmap that arrives after dispose is closed, not sent', async () => {
  const { t, w, video } = await readyTracker();
  bitmaps.length = 0;
  clock = 900;
  video.newFrame();
  t.detect();
  t.dispose();
  await tick();
  assert.equal(w.sent.filter((m) => m.type === 'frame').length, 0);
  assert.equal(bitmaps.at(-1).closed, true);
});

// ---- createTracker: choosing between the background thread and the main thread
function stubs({ workerFails = false } = {}) {
  const log = [];
  const makeWorkerTracker = () => ({
    kind: 'worker',
    init: async (pref) => {
      log.push(`worker.init ${pref}`);
      if (workerFails) throw new Error('boom');
    },
    dispose: () => log.push('worker.dispose'),
  });
  const makeMainTracker = () => ({
    kind: 'main',
    init: async (pref) => log.push(`main.init ${pref}`),
  });
  return { log, makeWorkerTracker, makeMainTracker, hasWorker: true, openCamera: async () => log.push('camera') };
}

test('createTracker: phones default to the background thread, desktop to the main thread', async () => {
  const p = stubs();
  assert.equal((await createTracker({}, { ...p, threading: 'auto', coarse: true })).kind, 'worker');
  const d = stubs();
  assert.equal((await createTracker({}, { ...d, threading: 'auto', coarse: false })).kind, 'main');
});

test('createTracker: the setting overrides the default either way', async () => {
  assert.equal((await createTracker({}, { ...stubs(), threading: 'worker', coarse: false })).kind, 'worker');
  assert.equal((await createTracker({}, { ...stubs(), threading: 'main', coarse: true })).kind, 'main');
});

test('createTracker opens the camera once, before either tracker starts, and passes the detector choice on', async () => {
  const s = stubs();
  await createTracker({}, { ...s, threading: 'worker', pref: 'gpu' });
  assert.deepEqual(s.log, ['camera', 'worker.init gpu']);
  const already = stubs();
  await createTracker({ srcObject: {} }, { ...already, threading: 'main' });
  assert.deepEqual(already.log, ['main.init auto'], 'a camera that is already open is not opened again');
});

test('createTracker: if the background thread cannot start, fall back to the main thread and say why', async () => {
  const s = stubs({ workerFails: true });
  const t = await createTracker({}, { ...s, threading: 'auto', coarse: true, verdict: 'bad' });
  assert.equal(t.kind, 'main');
  assert.deepEqual(s.log, ['camera', 'worker.init auto', 'worker.dispose', 'main.init auto']);
  assert.match(t.note, /background detector unavailable \(boom\), using the main thread/);
  assert.equal(t.verdict, 'bad', 'the remembered GPU verdict is handed to the main-thread tracker');
});

test('createTracker: no Worker support means the main thread, with a note only if background was asked for', async () => {
  const forced = await createTracker({}, { ...stubs(), threading: 'worker', hasWorker: false });
  assert.equal(forced.kind, 'main');
  assert.match(forced.note, /no background threads/);
  const auto = await createTracker({}, { ...stubs(), threading: 'auto', coarse: true, hasWorker: false });
  assert.equal(auto.kind, 'main');
  assert.equal(auto.note, undefined);
});

test('HandTracker.dispose frees the detector and ends the frame callbacks', () => {
  const v = fakeVideo();
  const t = new HandTracker(v);
  let closed = false;
  t.landmarker = { close: () => (closed = true) };
  t.watchFrames();
  t.dispose();
  assert.equal(closed, true);
  assert.equal(t.landmarker, null);
  v._cb?.(); // the browser calls the callback one last time
  assert.equal(t._frameReady, false);
});
