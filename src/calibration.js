// Guided calibration, pure logic (no DOM). Steps, each held for a moment while the app measures:
//   distance  hold the hands (relaxed, as when playing) at the most comfortable distance -> centres the touch plane
//   closed    hold a firm pinch                                                          \  -> personal pinch threshold
//   open      hold the thumb and index wide apart                                       /
//   twist     pinch and turn the hand left and right as far as is comfortable           -> knob sweep
// Progress only advances while the reading is in the step's target zone, so the user gets clear feedback and the
// samples recorded are clean. Pinch maths lives in calibratePinch() in gestures.js.
import { calibratePinch } from './gestures.js';

export const CLOSED_ZONE_MAX = 0.45; // a pinch reading below this counts as "pinched"
export const OPEN_ZONE_MIN = 0.55; // a reading above this counts as "open"
export const STEPS = ['distance', 'closed', 'open', 'twist'];
const HOLD_FRAMES = { distance: 60, closed: 40, open: 40, twist: 90 }; // good frames each step needs (30 fps)
const SETTLE_S = 0.8; // each step gives the user time to get into the pose before it starts counting
const TIMEOUT_S = 25; // per step
const STEADY = 0.2; // distance step: reach may vary by this fraction over the last second and still count as holding still
const STEADY_WINDOW = 20;
export const TWIST_TARGET = 0.9; // radians (~50 deg) of total twist needed before the twist step can finish
const SWEEP_SHARE = 0.8; // the knob's full range is this share of the user's comfortable twist range
export const SWEEP_LIMITS = [1.0, 2.6];

const median = (arr) => [...arr].sort((a, b) => a - b)[Math.floor(arr.length / 2)];
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

export class Calibration {
  constructor({ steps = STEPS } = {}) {
    this.steps = steps;
    this.index = 0;
    this.phase = steps[0]; // one of the steps, then 'done' | 'failed'
    this.count = 0;
    this.samples = { distance: [], closed: [], open: [], twist: [] };
    this.reading = null; // the number that matters for this step this frame (null = no hand)
    this.reach = null; // mean apparent hand size in view (any step), for the live distance display
    this.inZone = false;
    this.range = null; // twist step: { min, max } of the twist so far, radians
    this.result = null;
    this.message = '';
    this._t0 = null;
    this._recent = [];
    this._roll = null;
  }

  get progress() {
    if (this.phase === 'done') return 1;
    const time = Math.min(1, this.count / HOLD_FRAMES[this.phase]);
    return this.phase === 'twist' && this.range ? Math.min(time, (this.range.max - this.range.min) / TWIST_TARGET) : time;
  }

  get step() {
    return this.index < this.steps.length ? this.index + 1 : 0;
  }

  /**
   * @param hands the hands in view this frame: { pinch, reach, roll } each (a bare number is a pinch reading)
   * @param t seconds
   */
  update(hands, t) {
    if (this.phase === 'done' || this.phase === 'failed') return;
    const hs = hands.map((h) => (typeof h === 'number' ? { pinch: h } : h));
    this._t0 ??= t;
    if (t - this._t0 > TIMEOUT_S) return this._fail();
    const reaches = hs.map((h) => h.reach).filter((r) => r !== undefined);
    this.reach = reaches.length ? reaches.reduce((a, b) => a + b, 0) / reaches.length : null;

    this[`_${this.phase}`](hs, t - this._t0 < SETTLE_S);

    if (this.count >= HOLD_FRAMES[this.phase] && this._complete()) this._advance(t);
  }

  _complete() {
    return this.phase !== 'twist' || (this.range && this.range.max - this.range.min >= TWIST_TARGET);
  }

  _hold(ok, good, bad) {
    if (ok) {
      this.count++;
      this.message = good;
    } else {
      this.count = Math.max(0, this.count - 2);
      this.message = bad;
    }
  }

  // Hold the hands still, wherever is most comfortable for playing.
  _distance(hs, settling) {
    this.reading = this.reach;
    this._recent.push(this.reach);
    if (this._recent.length > STEADY_WINDOW) this._recent.shift();
    const steady =
      this.reach !== null &&
      this._recent.length >= STEADY_WINDOW &&
      !this._recent.includes(null) &&
      (Math.max(...this._recent) - Math.min(...this._recent)) / this.reach < STEADY;
    this.inZone = steady && !settling;
    if (this.reading === null) {
      this.count = Math.max(0, this.count - 2);
      this.message = 'Show your hands to the camera';
    } else if (settling) {
      this.count = 0;
      this.message = 'Get ready…';
    } else {
      this._hold(steady, 'Good, hold still', 'Hold your hands still where you would normally play');
      if (steady) this.samples.distance.push(this.reach);
    }
  }

  // Hold a firm pinch: the most pinched hand counts.
  _closed(hs, settling) {
    this._pinchStep(hs, settling, true);
  }

  // Hold the thumb and index wide apart: the most open hand counts.
  _open(hs, settling) {
    this._pinchStep(hs, settling, false);
  }

  _pinchStep(hs, settling, closed) {
    const ratios = hs.map((h) => h.pinch);
    this.reading = ratios.length ? (closed ? Math.min(...ratios) : Math.max(...ratios)) : null;
    this.inZone = this.reading !== null && (closed ? this.reading < CLOSED_ZONE_MAX : this.reading > OPEN_ZONE_MIN);
    if (this.reading === null) {
      this.count = Math.max(0, this.count - 2);
      this.message = 'Show your hand to the camera';
    } else if (settling) {
      this.count = 0;
      this.message = closed ? 'Get ready…' : 'Now open your hand…';
    } else {
      this._hold(
        this.inZone,
        closed ? 'Good, keep holding the pinch' : 'Good, keep your fingers wide',
        closed
          ? `Fingertips closer: touch thumb and index tips (reading ${this.reading.toFixed(2)}, need under ${CLOSED_ZONE_MAX})`
          : `Spread thumb and index further apart (reading ${this.reading.toFixed(2)}, need over ${OPEN_ZONE_MIN})`,
      );
      if (this.inZone) this.samples[this.phase].push(this.reading);
    }
  }

  // Keep a pinch and turn the hand left and right as far as is comfortable. `reading` is the twist so far
  // (radians, unwrapped, relative to where the step started); the range it covers sets the knob sweep.
  _twist(hs, settling) {
    const pinching = hs.filter((h) => h.pinch < CLOSED_ZONE_MAX && h.roll !== undefined).sort((a, b) => a.pinch - b.pinch)[0];
    this.inZone = !!pinching && !settling;
    if (!pinching) {
      this._roll = null;
      this.reading = this.range ? this.reading : null;
      this.count = Math.max(0, this.count - 1);
      this.message = hs.length ? 'Keep pinching while you turn your hand' : 'Show your hand to the camera';
      return;
    }
    if (this._roll === null) this._roll = { prev: pinching.roll, acc: this.reading ?? 0 };
    this._roll.acc += wrap(pinching.roll - this._roll.prev);
    this._roll.prev = pinching.roll;
    this.reading = this._roll.acc;
    if (settling) {
      this.count = 0;
      this.message = 'Get ready…';
      return;
    }
    this.samples.twist.push(this.reading);
    const lo = Math.min(...this.samples.twist);
    const hi = Math.max(...this.samples.twist);
    this.range = { min: lo, max: hi };
    this.count++;
    this.message =
      hi - lo >= TWIST_TARGET
        ? 'Good, now a little more each way if it feels comfortable'
        : 'Turn your hand left and right as far as is comfortable';
  }

  _advance(t) {
    this.index++;
    if (this.index >= this.steps.length) return this._finish();
    this.phase = this.steps[this.index];
    this.count = 0;
    this._t0 = t; // new step: fresh settle time and timeout
    this._recent = [];
  }

  _finish() {
    const res = {};
    if (this.steps.includes('closed') && this.steps.includes('open')) {
      const pinch = calibratePinch(this.samples.closed, this.samples.open);
      if (!pinch) return this._fail();
      Object.assign(res, pinch);
    }
    if (this.steps.includes('distance')) res.refReach = median(this.samples.distance);
    if (this.steps.includes('twist')) {
      const range = this.range.max - this.range.min;
      res.sweep = Math.min(SWEEP_LIMITS[1], Math.max(SWEEP_LIMITS[0], range * SWEEP_SHARE));
      res.twistRange = range;
    }
    this.result = res;
    this.phase = 'done';
    this.message = 'Calibrated';
  }

  _fail() {
    this.phase = 'failed';
    this.message =
      "Couldn't get a clear reading. Keep one hand in view, hold each pose steadily (hands still, tips touching, then wide apart, then turn while pinching) and try again.";
  }
}
