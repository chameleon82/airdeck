import test from 'node:test';
import assert from 'node:assert/strict';

// Run the real deck worklet in node with the AudioWorklet globals stubbed.
let Deck;
globalThis.AudioWorkletProcessor = class {
  constructor() {
    this.port = { onmessage: null, postMessage() {} };
  }
};
globalThis.registerProcessor = (name, cls) => {
  if (name === 'deck') Deck = cls;
};
await import('../src/deck-worklet.js');

function deck() {
  const d = new Deck();
  d.port.onmessage({ data: { type: 'load', channels: [Float32Array.from({ length: 480000 }, (_, i) => Math.sin(i / 20))] } });
  return d;
}
const ctrl = (d, o) => d.port.onmessage({ data: { type: 'ctrl', grabbed: false, jogRate: 0, pitch: 0, nudge: 0, drag: 0, playing: true, ...o } });
const run = (d, blocks = 400) => {
  const out = [[new Float32Array(128), new Float32Array(128)]];
  for (let i = 0; i < blocks; i++) d.process([], out);
  return d.rate;
};

test('playing at normal speed settles at rate 1', () => {
  const d = deck();
  ctrl(d, {});
  assert.ok(Math.abs(run(d) - 1) < 0.01);
});

test('pitch and nudge add to the rate', () => {
  const d = deck();
  ctrl(d, { pitch: 0.04, nudge: 0.03 });
  assert.ok(Math.abs(run(d) - 1.07) < 0.01);
});

test('drag slows the record proportionally and stops it at 1 (vinyl mode, light touch)', () => {
  const half = deck();
  ctrl(half, { drag: 0.5 });
  assert.ok(Math.abs(run(half) - 0.5) < 0.01, 'half the speed');
  const stopped = deck();
  ctrl(stopped, { drag: 1 });
  assert.ok(Math.abs(run(stopped)) < 0.01, 'stopped');
  const withPitch = deck();
  ctrl(withPitch, { pitch: 0.08, drag: 0.5 });
  assert.ok(Math.abs(run(withPitch) - 0.54) < 0.01, 'drag scales the pitched speed');
});

test('letting go of the drag spins the record back up smoothly, not in one jump', () => {
  const d = deck();
  ctrl(d, { drag: 1 });
  run(d);
  ctrl(d, { drag: 0 });
  const r1 = run(d, 2);
  assert.ok(r1 > 0 && r1 < 0.5, `ramping: ${r1}`);
  assert.ok(Math.abs(run(d, 600) - 1) < 0.01);
});

test('a held record (scratching) follows the hand exactly, forwards and backwards, ignoring drag and pitch', () => {
  const d = deck();
  ctrl(d, { grabbed: true, jogRate: -1.5, pitch: 0.08, drag: 0.5 });
  assert.ok(Math.abs(run(d) + 1.5) < 0.01);
});

test('a stopped deck stays stopped whatever the hand does', () => {
  const d = deck();
  ctrl(d, { playing: false, drag: 0.5, nudge: 0.05 });
  assert.ok(Math.abs(run(d)) < 0.01);
});

test('controls from before the drag existed (no drag field) still work', () => {
  const d = deck();
  d.port.onmessage({ data: { type: 'ctrl', grabbed: false, jogRate: 0, pitch: 0, nudge: 0, playing: true } });
  assert.ok(Math.abs(run(d) - 1) < 0.01);
});

test('a seek puts the read head at the position and stops any speed carried over (CUE)', () => {
  const d = deck();
  ctrl(d, {});
  run(d, 300);
  assert.ok(d.pos > 1000 && d.rate > 0.9, `${d.pos} ${d.rate}`);
  d.port.onmessage({ data: { type: 'seek', pos: 0 } });
  assert.equal(d.pos, 0);
  assert.equal(d.rate, 0);
  ctrl(d, { playing: false });
  run(d, 50);
  assert.equal(d.pos, 0, 'it stays at the start when stopped');
  d.port.onmessage({ data: { type: 'seek', pos: 1e12 } });
  assert.ok(d.pos <= 480000 - 1, 'a seek past the end is held inside the track');
});
