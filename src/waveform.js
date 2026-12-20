// Waveform overview of a track (pure, no DOM): the loudest sample in every short slice of time, which is all the
// scrolling waveform display needs. A 10 minute track is about 60 000 numbers.
export const WAVE_BIN_S = 0.01; // one value per 10 ms

/**
 * @param channels the decoded audio, one Float32Array per channel
 * @returns { peaks: Float32Array (0..1, normalised to the track's loud parts), binSec }
 */
export function computePeaks(channels, sampleRate, binSec = WAVE_BIN_S) {
  const n = channels[0]?.length ?? 0;
  const per = Math.max(1, Math.round(binSec * sampleRate));
  const bins = Math.ceil(n / per);
  const peaks = new Float32Array(bins);
  for (let b = 0; b < bins; b++) {
    const end = Math.min(n, (b + 1) * per);
    let m = 0;
    for (const ch of channels) {
      for (let i = b * per; i < end; i++) {
        const v = ch[i] < 0 ? -ch[i] : ch[i];
        if (v > m) m = v;
      }
    }
    peaks[b] = m;
  }
  // normalise to the loud parts (the 99th percentile, so one click does not flatten everything)
  const sorted = Float32Array.from(peaks).sort();
  const ref = sorted[Math.floor(sorted.length * 0.99)] || sorted[sorted.length - 1] || 1;
  for (let b = 0; b < bins; b++) peaks[b] = Math.min(1, peaks[b] / ref);
  return { peaks, binSec: per / sampleRate };
}

// The loudest value between two times (seconds); 0 outside the track.
export function peakBetween(wave, t0, t1) {
  const { peaks, binSec } = wave;
  const a = Math.max(0, Math.floor(t0 / binSec));
  const b = Math.min(peaks.length - 1, Math.floor(t1 / binSec));
  if (b < a || t1 < 0 || t0 > peaks.length * binSec) return 0;
  let m = 0;
  for (let i = a; i <= b; i++) if (peaks[i] > m) m = peaks[i];
  return m;
}
