import test from 'node:test';
import assert from 'node:assert/strict';
import { estimateBpm, onsetCurve } from '../src/bpm.js';

const SR = 22050;
// A synthetic track: a kick every beat (a decaying sine), an off-beat hat (noise burst), a little noise underneath.
function track(bpm, { seconds = 40, hat = true, swing = 0, offset = 0.13 } = {}) {
  const n = Math.floor(seconds * SR);
  const out = new Float32Array(n);
  let seed = 12345;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296) * 2 - 1;
  for (let i = 0; i < n; i++) out[i] = 0.01 * rnd();
  const beat = 60 / bpm;
  for (let k = 0; offset + k * beat < seconds - 0.3; k++) {
    const s0 = Math.floor((offset + k * beat) * SR);
    for (let i = 0; i < 0.25 * SR && s0 + i < n; i++) out[s0 + i] += 0.8 * Math.exp(-i / (0.05 * SR)) * Math.sin(2 * Math.PI * (60 + 80 * Math.exp(-i / (0.02 * SR))) * (i / SR));
    if (hat) {
      const h0 = Math.floor((offset + (k + 0.5 + swing) * beat) * SR);
      for (let i = 0; i < 0.04 * SR && h0 + i < n; i++) out[h0 + i] += 0.25 * Math.exp(-i / (0.01 * SR)) * rnd();
    }
  }
  return [out, out];
}

test('finds the tempo of a steady dance beat to within a few tenths of a BPM', () => {
  for (const bpm of [120, 126, 128, 100, 140]) {
    const r = estimateBpm(track(bpm), SR);
    assert.ok(r && Math.abs(r.bpm - bpm) <= 0.4, `${bpm} -> ${r?.bpm}`);
  }
});

test('works with kicks only, and with a beat that starts a little late', () => {
  assert.ok(Math.abs(estimateBpm(track(124, { hat: false, offset: 1.7 }), SR).bpm - 124) <= 0.4);
});

test('an estimate far outside the usual range is folded into it (a half or double tempo)', () => {
  const r = estimateBpm(track(64, { seconds: 50 }), SR); // a very slow track reads as double time
  assert.ok(r.bpm >= 85 && r.bpm < 175, `${r.bpm}`);
});

test('silence, noise-free emptiness and very short tracks give no estimate', () => {
  assert.equal(estimateBpm([new Float32Array(SR * 30)], SR), null);
  assert.equal(estimateBpm(track(120, { seconds: 4 }), SR), null);
  assert.equal(estimateBpm([], SR), null);
});

test('the onset curve peaks on the beats', () => {
  const { onset, hop } = onsetCurve(track(120, { hat: false, offset: 0.2 }), SR, { seconds: 10 });
  const peaks = [];
  for (let i = 2; i < onset.length - 2; i++) if (onset[i] > 0.5 * Math.max(...onset) && onset[i] >= onset[i - 1] && onset[i] > onset[i + 1]) peaks.push(i * hop);
  const gaps = peaks.slice(1).map((p, i) => p - peaks[i]).filter((g) => g > 0.2);
  assert.ok(gaps.length > 5 && gaps.every((g) => Math.abs(g - 0.5) < 0.03), `${gaps}`);
});

test('the beat grid: the tempo to a hundredth and where a beat falls, within a few milliseconds', () => {
  for (const [bpm, offset] of [[120, 0.13], [126, 0.4], [128, 0.05], [100, 0.31]]) {
    const r = estimateBpm(track(bpm, { offset, seconds: 50 }), SR);
    const period = 60 / bpm;
    assert.ok(Math.abs(r.grid.bpm - bpm) <= 0.06, `${bpm} -> ${r.grid.bpm}`);
    const d = (((r.grid.offset - offset) % period) + period) % period;
    assert.ok(Math.min(d, period - d) <= 0.02, `${bpm}: beat at ${r.grid.offset.toFixed(3)}, really ${offset}`);
  }
});

test('over a long track the grid stays on the beats (the tempo is accurate enough not to drift)', () => {
  const bpm = 124;
  const r = estimateBpm(track(bpm, { offset: 0.2, seconds: 120 }), SR);
  const period = 60 / bpm;
  const beats = Math.floor((119 - 0.2) / period); // the last beat of the track
  const real = 0.2 + beats * period;
  const guess = r.grid.offset + Math.round((real - r.grid.offset) / (60 / r.grid.bpm)) * (60 / r.grid.bpm);
  assert.ok(Math.abs(guess - real) <= 0.04, `${guess} vs ${real}`);
});
