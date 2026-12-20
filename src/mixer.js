// Pure mixer model (DJM-250MK2-style): state shape and value -> audio parameter mappings.

export const EQ_KEYS = ['hi', 'mid', 'lo'];
const EQ_KILL_DB = -40;
const EQ_BOOST_DB = 6;
const TRIM_KILL_DB = -30;
const TRIM_BOOST_DB = 9;

export function defaultMixer() {
  return {
    xfader: 0.5, // 0 = deck A, 1 = deck B
    sharp: false, // crossfader curve: false = smooth cut, true = sharp (scratch) cut
    xfadeOff: false, // true: the crossfader is switched off, both channels play at their faders
    master: 0.7,
    ch: [0, 1].map(() => ({ fader: 1, trim: 0.5, hi: 0.5, mid: 0.5, lo: 0.5, color: 0.5 })),
  };
}

// Knob 0..1 -> dB. Centre (0.5) is flat, fully left kills the band.
export function eqDb(v) {
  return v < 0.5 ? EQ_KILL_DB * (1 - v * 2) : EQ_BOOST_DB * (v - 0.5) * 2;
}

export function trimDb(v) {
  return v < 0.5 ? TRIM_KILL_DB * (1 - v * 2) : TRIM_BOOST_DB * (v - 0.5) * 2;
}

export const dbToGain = (db) => 10 ** (db / 20);

// Crossfader: smooth = both full in the middle and the far side cut linearly over half the travel;
// sharp = full everywhere and cut only in the last 5% of travel.
export function crossfadeGains(x, { sharp = false, xfadeOff = false } = {}) {
  if (xfadeOff) return [1, 1];
  const k = sharp ? 20 : 2;
  return [Math.min(1, k * (1 - x)), Math.min(1, k * x)];
}

// Channel fader taper (squared feels closer to a hardware fader than linear).
export const faderGain = (v) => v * v;

export const masterGain = (v) => v * v * 1.2;

// COLOR knob: left of centre sweeps a low-pass down, right of centre sweeps a high-pass up.
export function colorFilter(v) {
  const lowpass = v < 0.5 ? 200 * 100 ** (v * 2) : 22000; // 200 Hz .. 20 kHz
  const highpass = v > 0.5 ? 20 * 500 ** ((v - 0.5) * 2) : 20; // 20 Hz .. 10 kHz
  return { lowpass, highpass };
}

// Level meter: dB -> number of lit segments (of `n`) over -24 dB .. +12 dB.
export function meterSegments(db, n = 12) {
  const frac = (Math.max(-24, Math.min(12, db)) + 24) / 36;
  return db <= -60 ? 0 : Math.round(frac * n);
}
