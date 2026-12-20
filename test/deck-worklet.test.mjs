import test from 'node:test';
import assert from 'node:assert/strict';

// Run the real deck worklet in node with the AudioWorklet globals stubbed.
globalThis.__sent = [];
let Deck;
globalThis.AudioWorkletProcessor = class {
  constructor() {
    this.port = { onmessage: null, postMessage: (m) => globalThis.__sent.push(m) };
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

function shortDeck(len) {
  const d = new Deck();
  d.port.onmessage({ data: { type: 'load', channels: [Float32Array.from({ length: len }, (_, i) => 0.5 + Math.sin(i / 7) * 0.4)] } });
  return d;
}

test('a track that plays to its end stops, rewinds to the start and says so, instead of looping', () => {
  globalThis.__sent.length = 0;
  const d = shortDeck(3000);
  ctrl(d, {});
  const out = [[new Float32Array(128), new Float32Array(128)]];
  let ended = -1;
  for (let i = 0; i < 80 && ended < 0; i++) {
    d.process([], out);
    if (globalThis.__sent.some((m) => m.type === 'ended')) ended = i;
  }
  assert.ok(ended > 0, 'the end was reached');
  assert.equal(d.pos, 0, 'back at the start');
  assert.equal(d.rate, 0);
  assert.equal(d.playing, false);
  const tail = Array.from(out[0][0]).slice(-8);
  assert.ok(tail.every((v) => v === 0), 'silence after the end inside that block');
  // it stays stopped: more blocks do not move or play it
  for (let i = 0; i < 20; i++) d.process([], out);
  assert.equal(d.pos, 0);
  assert.equal(d.rate, 0);
});

test('an older "playing" message cannot restart a deck that has just ended; pressing play afterwards does', () => {
  const d = shortDeck(3000);
  ctrl(d, {});
  const out = [[new Float32Array(128), new Float32Array(128)]];
  for (let i = 0; i < 80; i++) d.process([], out);
  assert.equal(d.pos, 0);
  ctrl(d, { playing: true }); // a control message that was already on its way
  for (let i = 0; i < 20; i++) d.process([], out);
  assert.equal(d.pos, 0, 'still stopped');
  ctrl(d, { playing: false }); // the page has seen that it ended
  ctrl(d, { playing: true }); // and the DJ presses play
  for (let i = 0; i < 20; i++) d.process([], out);
  assert.ok(d.pos > 100, `plays again from the start: ${d.pos}`);
});

test('scratching back past the start stops at the start, and a hand holding the record at the end keeps it there', () => {
  const back = shortDeck(48000);
  back.pos = 100;
  ctrl(back, { grabbed: true, jogRate: -4 });
  run(back, 20);
  assert.equal(back.pos, 0);
  const held = shortDeck(5000);
  held.pos = 4900;
  ctrl(held, { grabbed: true, jogRate: 3 });
  run(held, 20);
  assert.ok(held.pos >= 4990 && held.pos <= 4999.01, `${held.pos}`);
});
