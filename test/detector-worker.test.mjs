import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

// Run the real worker script in node, with the worker globals stubbed and MediaPipe replaced by a fake.
register('./fixtures/https-hook.mjs', import.meta.url);
const mp = (globalThis.__mp = { log: [], gpuFails: false, createFails: false, detectThrows: false, hands: 1 });
globalThis.OffscreenCanvas = class { constructor(w, h) { this.width = w; this.height = h; } };
const out = [];
globalThis.postMessage = (m) => out.push(m);
globalThis.onmessage = null;
await import('../src/detector-worker.js');
const send = (data) => globalThis.onmessage({ data });
const reset = () => {
  out.length = 0;
  mp.log.length = 0;
  globalThis.__loaders?.clear?.(); // (the library's loader modules are cached per URL, see the fake)
  Object.assign(mp, { gpuFails: false, createFails: false, detectThrows: false, hands: 1 });
};
const bitmap = () => ({ closed: false, close() { this.closed = true; } });

test('init loads MediaPipe once, with the module-worker wasm loader, and reports ready', async () => {
  reset();
  await send({ type: 'init', delegate: 'CPU' });
  assert.deepEqual(out, [{ type: 'ready', delegate: 'CPU' }]);
  assert.ok(mp.log.some((l) => /^fileset .*@1\.5\.0\/wasm module=true$/.test(l)) || mp.log.some((l) => l.includes('module=true')), `${mp.log}`);
  assert.ok(mp.log.includes('create CPU VIDEO hands=2'));
  reset();
  await send({ type: 'init', delegate: 'CPU' });
  assert.ok(!mp.log.some((l) => l.startsWith('fileset')), 'the library is not loaded a second time');
  assert.ok(mp.log.includes('close'), 'the previous detector is closed when re-initialising');
});

test('the GPU detector gets an OffscreenCanvas', async () => {
  reset();
  await send({ type: 'init', delegate: 'GPU' });
  assert.deepEqual(out, [{ type: 'ready', delegate: 'GPU' }]);
  assert.ok(mp.log.includes('create GPU VIDEO hands=2 canvas'));
});

test('if the GPU detector cannot start in the worker it falls back to CPU and says so', async () => {
  reset();
  mp.gpuFails = true;
  await send({ type: 'init', delegate: 'GPU' });
  assert.deepEqual(out, [{ type: 'ready', delegate: 'CPU' }]);
  assert.deepEqual(mp.log.filter((l) => l.startsWith('create')), ['create GPU VIDEO hands=2 canvas', 'create CPU VIDEO hands=2']);
});

test('if even the CPU detector cannot start, a fatal error is reported', async () => {
  reset();
  mp.createFails = true;
  await send({ type: 'init', delegate: 'CPU' });
  assert.deepEqual(out, [{ type: 'error', message: 'model download failed', fatal: true }]);
});

test('a frame goes in, hands come out, and the bitmap is released', async () => {
  reset();
  await send({ type: 'init', delegate: 'CPU' });
  out.length = 0;
  const b = bitmap();
  await send({ type: 'frame', bitmap: b, ts: 1234 });
  assert.equal(out.length, 1);
  assert.equal(out[0].type, 'result');
  assert.equal(out[0].landmarks.length, 1);
  assert.equal(out[0].landmarks[0].length, 21);
  assert.equal(out[0].world.length, 1);
  assert.equal(typeof out[0].ms, 'number');
  assert.ok(mp.log.includes('detect 1234'));
  assert.equal(b.closed, true);
});

test('an empty frame (no hands) still produces a result', async () => {
  reset();
  await send({ type: 'init', delegate: 'CPU' });
  out.length = 0;
  mp.hands = 0;
  await send({ type: 'frame', bitmap: bitmap(), ts: 1 });
  assert.deepEqual([out[0].type, out[0].landmarks.length], ['result', 0]);
});

test('an inference error is reported as non-fatal and the bitmap is still released', async () => {
  reset();
  await send({ type: 'init', delegate: 'CPU' });
  out.length = 0;
  mp.detectThrows = true;
  const b = bitmap();
  await send({ type: 'frame', bitmap: b, ts: 5 });
  assert.deepEqual(out, [{ type: 'error', message: 'inference blew up', fatal: false }]);
  assert.equal(b.closed, true);
  mp.detectThrows = false;
  out.length = 0;
  await send({ type: 'frame', bitmap: bitmap(), ts: 6 });
  assert.equal(out[0].type, 'result', 'the worker carries on after an error');
});

test('creating a second detector in the same worker works (the library clears its loader global after each use)', async () => {
  reset();
  await send({ type: 'init', delegate: 'CPU' });
  await send({ type: 'init', delegate: 'CPU' }); // e.g. the user switches the Detector setting
  await send({ type: 'init', delegate: 'GPU' });
  assert.deepEqual(out, [
    { type: 'ready', delegate: 'CPU' },
    { type: 'ready', delegate: 'CPU' },
    { type: 'ready', delegate: 'GPU' },
  ]);
});

test('GPU failing first and CPU taking over in the same worker does not hit "ModuleFactory not set"', async () => {
  reset();
  mp.gpuFails = true;
  await send({ type: 'init', delegate: 'GPU' });
  assert.deepEqual(out, [{ type: 'ready', delegate: 'CPU' }]);
});
