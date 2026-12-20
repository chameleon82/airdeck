import test from 'node:test';
import assert from 'node:assert/strict';
import { eqDb, trimDb, colorFilter, meterSegments, crossfadeGains, faderGain, defaultMixer } from '../src/mixer.js';

test('eqDb: flat in the centre, kill at 0, +6 dB at 1', () => {
  assert.equal(eqDb(0.5), 0);
  assert.equal(eqDb(0), -40);
  assert.equal(eqDb(1), 6);
  assert.ok(eqDb(0.25) < 0 && eqDb(0.75) > 0);
});

test('crossfader: centre passes both, ends cut the opposite deck', () => {
  assert.deepEqual(crossfadeGains(0.5), [1, 1]);
  assert.deepEqual(crossfadeGains(0), [1, 0]);
  assert.deepEqual(crossfadeGains(1), [0, 1]);
  assert.deepEqual(crossfadeGains(0.25), [1, 0.5]);
});

test('crossfader sharp curve only cuts at the very ends', () => {
  assert.deepEqual(crossfadeGains(0.5, { sharp: true }), [1, 1]);
  assert.deepEqual(crossfadeGains(0.1, { sharp: true }), [1, 1]);
  assert.deepEqual(crossfadeGains(1, { sharp: true }), [0, 1]);
});

test('trim: flat in the centre, -30 dB floor, +9 dB max', () => {
  assert.equal(trimDb(0.5), 0);
  assert.equal(trimDb(0), -30);
  assert.equal(trimDb(1), 9);
});

test('color knob: off at centre, low-pass left, high-pass right', () => {
  const c = colorFilter(0.5);
  assert.equal(c.lowpass, 22000);
  assert.equal(c.highpass, 20);
  assert.ok(colorFilter(0).lowpass < 300 && colorFilter(0).highpass === 20);
  assert.ok(colorFilter(1).highpass > 5000 && colorFilter(1).lowpass === 22000);
});

test('meter segments: silent is 0, clipping lights all', () => {
  assert.equal(meterSegments(-90), 0);
  assert.equal(meterSegments(12), 12);
  assert.ok(meterSegments(-6) > meterSegments(-18));
});

test('fader taper is monotonic and bounded', () => {
  assert.equal(faderGain(0), 0);
  assert.equal(faderGain(1), 1);
  assert.ok(faderGain(0.5) < 0.5);
});

test('defaultMixer gives independent channels', () => {
  const m = defaultMixer();
  m.ch[0].hi = 0;
  assert.equal(m.ch[1].hi, 0.5);
});

test('with the crossfader switched off both channels play at their faders, wherever it is', () => {
  for (const x of [0, 0.3, 0.5, 1]) assert.deepEqual(crossfadeGains(x, { xfadeOff: true }), [1, 1]);
  assert.deepEqual(crossfadeGains(0, { xfadeOff: false }), [1, 0]);
});
