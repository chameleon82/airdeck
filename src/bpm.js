// Tempo estimate for a decoded track (pure, no DOM). It looks at when the sound gets suddenly louder (onsets) and finds the
// tempo whose beat grid lands on the most of them. Good for the steady beat of dance music; it can still be off by a
// factor of two or lock to a different beat on loose or acoustic music, so the result is shown as an estimate.
const HOP_S = 0.005; // the onset curve has one value per 5 ms
const MIN_BPM = 70;
const MAX_BPM = 180;
const FOLD = [85, 175]; // an estimate outside this range is halved or doubled into it
const ANALYSE_S = 60; // only this much of the track is analysed (from a little way in, where the beat has started)

// Onset strength per hop: how much louder than just before (smoothed energy, in a light compressed scale).
export function onsetCurve(channels, sampleRate, { seconds = ANALYSE_S } = {}) {
  const n = channels[0].length;
  const len = Math.min(n, Math.round(seconds * sampleRate));
  const start = Math.min(Math.max(0, n - len), Math.round(Math.min(n * 0.15, 20 * sampleRate)));
  const hop = Math.max(1, Math.round(HOP_S * sampleRate));
  const frames = Math.floor(len / hop);
  const env = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    let sum = 0;
    for (const ch of channels) {
      let e = 0;
      for (let i = start + f * hop, end = i + hop; i < end; i++) e += ch[i] * ch[i];
      sum += e;
    }
    env[f] = Math.sqrt(sum / (hop * channels.length));
  }
  // light smoothing, then the rise over the previous ~20 ms, compressed so loud sections do not dominate
  const onset = new Float32Array(frames);
  for (let f = 4; f < frames; f++) {
    const now = (env[f] + env[f - 1]) / 2;
    const before = (env[f - 3] + env[f - 4]) / 2;
    onset[f] = Math.max(0, Math.log1p(40 * now) - Math.log1p(40 * before));
  }
  return { onset, hop: hop / sampleRate, startSec: start / sampleRate };
}

const ONSET_LAG_S = 0.0075; // the onset curve peaks this long after the sound really starts

// The best beat grid of `period` hops between beats: the sum of the onset curve (strongest of two neighbouring hops) on the
// grid, tried at every half-hop offset. Returns { score, offset } (offset in hops, 0 <= offset < period).
function bestPhase(onset, period) {
  const beats = Math.floor((onset.length - period) / period) - 1;
  let best = { score: -1, offset: 0 };
  if (beats < 8) return best;
  for (let off = 0; off < period; off += 0.5) {
    let sum = 0;
    for (let k = 0; k < beats; k++) {
      const i = Math.floor(off + k * period);
      sum += Math.max(onset[i], onset[i + 1] ?? 0);
    }
    if (sum > best.score) best = { score: sum, offset: off };
  }
  return best;
}

// Autocorrelation of the onset curve (mean removed) for lags 0..maxLag hops: how alike the curve is to itself shifted by a lag.
function autocorrelation(onset, maxLag) {
  const n = onset.length;
  let mean = 0;
  for (const v of onset) mean += v;
  mean /= n;
  const x = Float32Array.from(onset, (v) => v - mean);
  const acf = new Float32Array(maxLag + 1);
  for (let lag = 0; lag <= maxLag; lag++) {
    let sum = 0;
    for (let i = 0; i + lag < n; i++) sum += x[i] * x[i + lag];
    acf[lag] = sum / (n - lag);
  }
  return acf;
}

const at = (acf, lag) => {
  const i = Math.floor(lag);
  if (i + 1 >= acf.length) return 0;
  return acf[i] + (acf[i + 1] - acf[i]) * (lag - i);
};

/**
 * @param channels the decoded audio, one Float32Array per channel
 * @returns { bpm, confidence } (bpm to 0.1), or null when the track is too short or has no clear beat
 */
export function estimateBpm(channels, sampleRate) {
  if (!channels?.length || channels[0].length < sampleRate * 8) return null;
  const { onset, hop, startSec } = onsetCurve(channels, sampleRate);
  const lagOf = (bpm) => 60 / bpm / hop;
  const acf = autocorrelation(onset, Math.ceil(lagOf(MIN_BPM) * 4) + 2);
  if (!(acf[0] > 1e-9)) return null;
  // a tempo's score: the curve resembles itself one beat later, and (less) two and four beats later
  const score = (bpm) => {
    const l = lagOf(bpm);
    return at(acf, l) + 0.6 * at(acf, 2 * l) + 0.3 * at(acf, 4 * l);
  };
  let best = { bpm: MIN_BPM, score: -Infinity };
  for (let bpm = MIN_BPM; bpm <= MAX_BPM; bpm += 0.25) {
    const sc = score(bpm);
    if (sc > best.score) best = { bpm, score: sc };
  }
  for (let bpm = best.bpm - 0.4; bpm <= best.bpm + 0.4; bpm += 0.1) {
    const sc = score(bpm);
    if (sc > best.score) best = { bpm, score: sc };
  }
  let bpm = best.bpm;
  while (bpm < FOLD[0]) bpm *= 2;
  while (bpm >= FOLD[1]) bpm /= 2;
  // the beat grid: the tempo to a hundredth (so the lines stay on the beats across a whole track), and where a beat falls
  let grid = { score: -1, bpm, offset: 0 };
  for (let b = bpm - 0.15; b <= bpm + 0.15; b += 0.01) {
    const ph = bestPhase(onset, lagOf(b));
    if (ph.score > grid.score) grid = { score: ph.score, bpm: b, offset: ph.offset };
  }
  const period = 60 / grid.bpm;
  const first = (((startSec + grid.offset * hop - ONSET_LAG_S) % period) + period) % period;
  return {
    bpm: Math.round(bpm * 10) / 10,
    grid: { bpm: Math.round(grid.bpm * 100) / 100, offset: first },
    confidence: Math.max(0, Math.min(1, best.score / acf[0])),
  };
}
