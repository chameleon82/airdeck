import test from 'node:test';
import assert from 'node:assert/strict';

// The real Deck class, with the Web Audio pieces it touches stubbed.
const sent = [];
globalThis.AudioWorkletNode = class {
  constructor() {
    this.port = { onmessage: null, postMessage: (m) => sent.push(m) };
  }
  connect() {}
};
const { Deck } = await import('../src/audio.js');

function fakeBuffer(seconds = 2, sr = 8000) {
  const data = Float32Array.from({ length: seconds * sr }, (_, i) => Math.sin(i / 30) * 0.5);
  return { numberOfChannels: 1, sampleRate: sr, getChannelData: () => data };
}

function setup() {
  let release;
  const ctx = { sampleRate: 8000, decodeAudioData: () => new Promise((resolve) => (release = () => resolve(fakeBuffer()))) };
  const deck = new Deck(ctx, {});
  return { deck, release: () => release() };
}

test('choosing a new track stops the old one at once, before the new one has been decoded', async () => {
  const { deck, release } = setup();
  deck.playing = true;
  sent.length = 0;
  const loading = deck.loadTrack(new Blob([new Uint8Array(20)]), 'New');
  assert.equal(deck.playing, false, 'stopped as soon as the track is chosen');
  assert.equal(deck.loading, 'New');
  assert.ok(sent.some((m) => m.type === 'ctrl' && m.playing === false), 'and the audio thread was told');
  assert.ok(!sent.some((m) => m.type === 'load'), 'the new track is not in yet');
  await new Promise((r) => setTimeout(r, 10)); // the file is read, the decoder has it
  assert.equal(deck.playing, false, 'still stopped while it decodes');
  release();
  assert.equal(await loading, true);
  assert.ok(sent.some((m) => m.type === 'load'));
  assert.equal(deck.title, 'New');
  assert.equal(deck.loading, null);
  assert.equal(deck.playing, false, 'ready to play from the start, not playing by itself');
});

test('a file that cannot be decoded leaves the deck stopped with the old track in place and says why', async () => {
  const ctx = { sampleRate: 8000, decodeAudioData: () => Promise.reject(new Error('bad data')) };
  const deck = new Deck(ctx, {});
  deck.title = 'Old';
  deck.playing = true;
  assert.equal(await deck.loadTrack(new Blob([new Uint8Array(20)]), 'Broken'), false);
  assert.equal(deck.title, 'Old');
  assert.equal(deck.playing, false);
  assert.match(deck.error, /can't load "Broken": bad data/);
});
