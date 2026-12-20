import test from 'node:test';
import assert from 'node:assert/strict';
import { computePeaks, peakBetween, WAVE_BIN_S } from '../src/waveform.js';
import * as skin from '../src/skin.js';
import { layout } from '../src/gestures.js';

const SR = 8000;
// one second of silence, then a burst, then silence again
const burst = () => {
  const x = new Float32Array(SR * 3);
  for (let i = SR; i < SR * 1.1; i++) x[i] = 0.5 * Math.sin(i);
  return x;
};

test('the overview has one value per 10 ms, loudest sample of each slice, normalised', () => {
  const { peaks, binSec } = computePeaks([burst()], SR);
  assert.ok(Math.abs(binSec - WAVE_BIN_S) < 1e-6);
  assert.equal(peaks.length, Math.ceil((SR * 3) / (SR * 0.01)));
  assert.equal(peaks[10], 0, 'silence');
  assert.ok(peaks[105] > 0.9, 'the burst is full height after normalising');
  assert.equal(peaks[250], 0);
  assert.ok(peaks.every((v) => v >= 0 && v <= 1));
});

test('both channels count, and an empty track is fine', () => {
  const quiet = new Float32Array(SR);
  const loud = new Float32Array(SR);
  loud[4000] = 0.9;
  const { peaks } = computePeaks([quiet, loud], SR);
  assert.ok(peaks[50] > 0, 'the loud right channel shows');
  assert.equal(computePeaks([new Float32Array(0)], SR).peaks.length, 0);
});

test('peakBetween finds the loudest slice in a time range and is zero outside the track', () => {
  const wave = computePeaks([burst()], SR);
  assert.ok(peakBetween(wave, 0.95, 1.2) > 0.9);
  assert.equal(peakBetween(wave, 0.1, 0.8), 0);
  assert.equal(peakBetween(wave, -5, -1), 0);
  assert.equal(peakBetween(wave, 10, 12), 0);
});

// ---- drawing: a recording context
function recorder() {
  const calls = [];
  return new Proxy({ calls }, {
    get: (t, k) => (k in t ? t[k] : (...a) => (calls.push([k, ...a]), undefined)),
    set: (t, k, v) => ((t[k] = v), true),
  });
}

test('the waveform display draws a column per deck, a dimmer past, and the playhead', () => {
  const m = layout(1280, 720).mixer.meter;
  const wave = computePeaks([burst()], SR);
  const g = recorder();
  skin.drawWaveforms(g, m, [{ wave, time: 1.05, color: '#5ad1ff' }, { wave: null, time: 0, color: '#ffb347' }]);
  const rects = g.calls.filter((c) => c[0] === 'fillRect');
  assert.ok(rects.length > 5, 'the burst is drawn');
  const w = m.x1 - m.x0;
  const burstRects = rects.filter((c) => c[1] >= m.x0 && c[1] < m.x0 + w * 0.5 && c[4] === 1 && c[3] > 2);
  assert.ok(burstRects.length >= 3);
  assert.ok(rects.some((c) => c[4] === 2), 'the playhead line');
});

test('when the burst is exactly under the playhead it is drawn around the middle', () => {
  const m = layout(1280, 720).mixer.meter;
  const wave = computePeaks([burst()], SR);
  const g = recorder();
  skin.drawWaveforms(g, m, [{ wave, time: 1.05, color: '#5ad1ff' }, { wave: null, time: 0, color: '#fff' }]);
  const ys = g.calls.filter((c) => c[0] === 'fillRect' && c[4] === 1 && c[3] > 0.5 * (m.x1 - m.x0) * 0.2).map((c) => c[2]);
  assert.ok(ys.length > 3);
  const mid = (m.y0 + m.y1) / 2;
  assert.ok(Math.abs(ys.reduce((a, b) => a + b, 0) / ys.length - mid) < (m.y1 - m.y0) * 0.08, 'centred on the playhead');
});

test('beat lines: one per beat at the right distance, stronger on every fourth, closer together at a faster speed', () => {
  const m = layout(1280, 720).mixer.meter;
  const w = m.x1 - m.x0;
  const colW = w * 0.46;
  const silent = { peaks: new Float32Array(5000), binSec: 0.01 };
  const linesFor = (speed) => {
    const g = recorder();
    skin.drawWaveforms(g, m, [{ wave: silent, time: 20.25, color: '#fff', speed, beat: { bpm: 120, offset: 0 } }, { wave: silent, time: 0, color: '#fff' }]);
    return g.calls.filter((c) => c[0] === 'fillRect' && Math.abs(c[3] - colW) < 1e-6 && c[4] <= 2).map((c) => ({ y: c[2] + c[4] / 2, h: c[4] }));
  };
  const a = linesFor(1);
  assert.ok(a.length >= 11 && a.length <= 13, `${a.length} beats in six seconds at 120 BPM`);
  const gap = (lines) => lines.slice(1).map((l, i) => lines[i].y - l.y)[2];
  const pxPerSec = (m.y1 - m.y0) / 6;
  assert.ok(Math.abs(gap(a) - 0.5 * pxPerSec) < 0.01, `${gap(a)} vs ${0.5 * pxPerSec}`);
  assert.equal(a.filter((l) => l.h === 2).length, 3, 'a stronger line on every fourth beat');
  assert.ok(Math.abs(gap(linesFor(1.1)) - (0.5 * pxPerSec) / 1.1) < 0.01, 'a faster deck has its beats closer together');
  // the beat that has just played is on the playhead's other side; the next one is above it
  const mid = (m.y0 + m.y1) / 2;
  assert.ok(a.some((l) => l.y < mid) && a.some((l) => l.y > mid));
  // no beat grid, no lines
  const g = recorder();
  skin.drawWaveforms(g, m, [{ wave: silent, time: 5, color: '#fff' }, { wave: silent, time: 0, color: '#fff' }]);
  assert.equal(g.calls.filter((c) => c[0] === 'fillRect' && Math.abs(c[3] - colW) < 1e-6 && c[4] <= 2).length, 0);
});
