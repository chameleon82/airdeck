// Guided pinch calibration, pure logic (no DOM). Two steps: hold a firm pinch, then hold the hand wide open.
// Progress only advances while the reading is in the step's target zone, so the user gets clear feedback and
// the samples recorded are clean. The final threshold comes from calibratePinch() in gestures.js.
import { calibratePinch } from './gestures.js';

export const CLOSED_ZONE_MAX = 0.45; // a pinch reading below this counts as "pinched" for step 1
export const OPEN_ZONE_MIN = 0.55; // a reading above this counts as "open" for step 2
const HOLD_FRAMES = 40; // about 1.3 s of good frames per step at 30 fps
const SETTLE_S = 0.8; // after step 1, give the user time to open the hand before step 2 starts counting
const TIMEOUT_S = 25; // per step

export class PinchCalibration {
  constructor() {
    this.phase = 'closed'; // 'closed' -> 'open' -> 'done' | 'failed'
    this.count = 0;
    this.samples = { closed: [], open: [] };
    this.reading = null; // the reading that matters this frame (null = no hand)
    this.inZone = false;
    this.result = null;
    this.message = '';
    this._t0 = null;
  }

  get progress() {
    return this.phase === 'done' ? 1 : Math.min(1, this.count / HOLD_FRAMES);
  }

  get step() {
    return this.phase === 'closed' ? 1 : this.phase === 'open' ? 2 : 0;
  }

  /** @param ratios pinch readings of the hands in view this frame; @param t seconds */
  update(ratios, t) {
    if (this.phase === 'done' || this.phase === 'failed') return;
    this._t0 ??= t;
    if (t - this._t0 > TIMEOUT_S) return this._fail();
    const closed = this.phase === 'closed';

    // the hand that is most "in the pose": the most pinched one in step 1, the most open one in step 2
    this.reading = ratios.length ? (closed ? Math.min(...ratios) : Math.max(...ratios)) : null;
    this.inZone = this.reading !== null && (closed ? this.reading < CLOSED_ZONE_MAX : this.reading > OPEN_ZONE_MIN);
    const settling = t - this._t0 < SETTLE_S;

    if (this.reading === null) {
      this.message = 'Show your hand to the camera';
      this.count = Math.max(0, this.count - 2);
    } else if (settling) {
      this.message = closed ? 'Get ready…' : 'Now open your hand…';
      this.count = 0;
    } else if (this.inZone) {
      this.count++;
      this.samples[this.phase].push(this.reading);
      this.message = closed ? 'Good, keep holding the pinch' : 'Good, keep your fingers wide';
    } else {
      this.count = Math.max(0, this.count - 2);
      this.message = closed
        ? `Fingertips closer: touch thumb and index tips (reading ${this.reading.toFixed(2)}, need under ${CLOSED_ZONE_MAX})`
        : `Spread thumb and index further apart (reading ${this.reading.toFixed(2)}, need over ${OPEN_ZONE_MIN})`;
    }

    if (this.count >= HOLD_FRAMES) {
      if (closed) {
        this.phase = 'open';
        this.count = 0;
        this._t0 = t; // new step: fresh settle time and timeout
      } else {
        this._finish();
      }
    }
  }

  _finish() {
    const res = calibratePinch(this.samples.closed, this.samples.open);
    if (!res) return this._fail();
    this.result = res;
    this.phase = 'done';
    this.message = `Done: start threshold ${res.on.toFixed(2)}`;
  }

  _fail() {
    this.phase = 'failed';
    this.message = "Couldn't get a clear reading. Make sure one hand is in view, pinch with the tips touching, then open fully.";
  }
}
