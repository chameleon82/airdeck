// Guided calibration, pure logic (no DOM). It uses BOTH hands: the left and the right one are measured separately (they
// read a little differently to the camera), and each step waits until both hands have done their part. Steps:
//   distance  hold both hands FLAT (index and middle fingers straight and together) still where you want the virtual surface
//             -> the surface distance, each hand's size reading, and how "together" a flat hand looks to this user
//   closed    hold a firm pinch with each hand                                         \  -> personal pinch threshold
//   open      hold the thumb and index wide apart                                       /     (for each hand)
//   twist     pinch and turn the hand left and right as far as is comfortable           -> knob sweep (for each hand)
//   click     point one finger and curl just the fingertip toward the camera, twice     -> how much shortening is a click
// If only one hand is available (a step is not finished within SOLO_AFTER_S), one hand is enough. Progress only advances
// while the readings are in the step's target zone. Pinch maths lives in calibratePinch() in gestures.js.
import { calibratePinch } from './gestures.js';

export const CLOSED_ZONE_MAX = 0.45; // a pinch reading below this counts as "pinched"
export const OPEN_ZONE_MIN = 0.55; // a reading above this counts as "open"
export const STEPS = ['distance', 'closed', 'open', 'twist', 'click'];
export const CLICKS_NEEDED = 2; // clicks per hand in the click step
const HOLD_FRAMES = { distance: 60, closed: 40, open: 40, twist: 90, click: CLICKS_NEEDED }; // good frames each step needs (30 fps); the click step counts clicks
const SETTLE_S = 0.8; // each step gives the user time to get into the pose before it starts counting
const TIMEOUT_S = 25; // per step
export const SOLO_AFTER_S = 10; // after this long in a step one hand will do
const STEADY = 0.2; // distance step: reach may vary by this fraction over the last second and still count as holding still
const STEADY_WINDOW = 20;
export const TWIST_TARGET = 0.9; // radians (~50 deg) of total twist needed before the twist step can finish
const SWEEP_SHARE = 0.8; // the knob's full range is this share of the user's comfortable twist range
export const SWEEP_LIMITS = [1.0, 2.6];
export const CLICK_DROP_ON = 0.05; // the pointing finger's chord shortens by this fraction: it is curling toward the camera
const CLICK_DROP_OFF = 0.02; // ...and it is back out when it is within this of its full length again
const CLICK_WINDOW_S = 0.8; // the finger's full length is its longest chord over this long
export const CHORD_MIN_LIMITS = [0.04, 0.12];
const SIDES = ['L', 'R'];

const median = (arr) => [...arr].sort((a, b) => a - b)[Math.floor(arr.length / 2)];
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
export const FLAT_TOGETHER_MAX = 0.9; // a gap this big is plainly spread fingers, not a flat hand to learn from

// The "fingers together" limit from the user's own flat hand: the typical fingertip gap while they held it, with
// a margin for wobble. Returns null when too few frames were measured.
export function flatOnFromGaps(gaps) {
  if (gaps.length < 15) return null;
  return Math.min(0.9, Math.max(0.3, median(gaps) * 1.3 + 0.05));
}
// How much the finger must visibly shorten to count as a click, from the peak shortening of the user's own clicks.
export function chordMinFromPeaks(peaks) {
  if (peaks.length < 2) return null;
  return clamp(median(peaks) * 0.5, ...CHORD_MIN_LIMITS);
}
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const sweepFor = (span) => clamp(span * SWEEP_SHARE, SWEEP_LIMITS[0], SWEEP_LIMITS[1]);
const SIDE_NAME = { L: 'left', R: 'right' };

function freshSide() {
  return { samples: { distance: [], gap: [], closed: [], open: [], twist: [] }, clicks: [], recent: [], roll: null, range: null, chords: [], down: false, peak: 0 };
}

export class Calibration {
  /** @param both measure the left and the right hand (one hand is enough after SOLO_AFTER_S); false: any hand counts */
  constructor({ steps = STEPS, both = false } = {}) {
    this.steps = steps;
    this.both = both;
    this.index = 0;
    this.phase = steps[0]; // one of the steps, then 'done' | 'failed'
    this.count = 0;
    this.samples = { distance: [], gap: [], closed: [], open: [], twist: [] };
    this.per = { L: freshSide(), R: freshSide() };
    this.sidesOk = new Set(); // the hands that are doing what this step asks right now
    this.sidesSeen = new Set();
    this.gap = null; // distance step: the finger gap of the flattest hand in view
    this.reading = null; // the number that matters for this step this frame (null = no hand)
    this.reach = null; // mean apparent hand size in view (any step), for the live distance display
    this.inZone = false;
    this.range = null; // twist step: { min, max } of the twist so far, radians (of the hand that has turned least)
    this.clicks = { L: 0, R: 0 };
    this.result = null;
    this.message = '';
    this._t0 = null;
    this._solo = false;
  }

  get progress() {
    if (this.phase === 'done') return 1;
    const time = Math.min(1, this.count / HOLD_FRAMES[this.phase]);
    return this.phase === 'twist' && this.range ? Math.min(time, (this.range.max - this.range.min) / TWIST_TARGET) : time;
  }

  get step() {
    return this.index < this.steps.length ? this.index + 1 : 0;
  }

  // how many hands each step needs right now
  get need() {
    return this.both && !this._solo ? 2 : 1;
  }

  /**
   * @param hands the hands in view this frame: { pinch, reach, roll, gap, extended, side, pointing, chord } each (a bare
   *   number is a pinch reading). `side` is 'L' | 'R' (default 'L').
   * @param t seconds
   */
  update(hands, t) {
    if (this.phase === 'done' || this.phase === 'failed') return;
    const hs = hands.map((h) => (typeof h === 'number' ? { pinch: h } : h));
    this._t0 ??= t;
    if (t - this._t0 > TIMEOUT_S) return this._fail();
    this._solo = t - this._t0 > SOLO_AFTER_S;
    const reaches = hs.map((h) => h.reach).filter((r) => r !== undefined);
    this.reach = reaches.length ? reaches.reduce((a, b) => a + b, 0) / reaches.length : null;
    const by = { L: [], R: [] };
    for (const h of hs) by[h.side === 'R' ? 'R' : 'L'].push(h);
    this.sidesSeen = new Set(SIDES.filter((s) => by[s].length));

    this[`_${this.phase}`](by, t - this._t0 < SETTLE_S, t);

    if (this.count >= HOLD_FRAMES[this.phase] && this._complete()) this._advance(t);
  }

  _complete() {
    if (this.phase === 'twist') return SIDES.filter((s) => this._span(s) >= TWIST_TARGET).length >= this.need;
    return true;
  }

  _span(side) {
    const r = this.per[side].range;
    return r ? r.max - r.min : 0;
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

  // "Left hand" / "Right hand" / "Both hands", for the messages (with one-hand mode off they say "your hand")
  _who(sides) {
    if (!this.both) return 'your hand';
    return sides.length > 1 ? 'both hands' : `your ${SIDE_NAME[sides[0]]} hand`;
  }

  // the sides still to do their part (present or not)
  _missing(ok) {
    return SIDES.filter((s) => !ok.has(s));
  }

  // Hold both hands flat (index and middle fingers straight and together) still, wherever is most comfortable for playing.
  _distance(by, settling) {
    const ok = new Set();
    let shown = null;
    let sawHand = false;
    let notExtended = false;
    for (const s of SIDES) {
      const hs = by[s];
      if (!hs.length) {
        this.per[s].recent = [];
        continue;
      }
      sawHand = true;
      const p = this.per[s];
      // the hands that are flat enough to learn from: fingers straight, and not plainly spread (older callers send neither)
      const flat = hs.filter((h) => h.extended !== false && (h.gap === undefined || h.gap < FLAT_TOGETHER_MAX));
      if (hs.some((h) => h.extended === false)) notExtended = true;
      const best = flat.filter((h) => h.gap !== undefined).sort((a, b) => a.gap - b.gap)[0];
      if (best && (shown === null || best.gap < shown)) shown = best.gap;
      const reaches = hs.map((h) => h.reach).filter((r) => r !== undefined);
      const reach = reaches.length ? reaches.reduce((a, b) => a + b, 0) / reaches.length : null;
      p.recent.push(reach);
      if (p.recent.length > STEADY_WINDOW) p.recent.shift();
      const steady =
        reach !== null &&
        p.recent.length >= STEADY_WINDOW &&
        !p.recent.includes(null) &&
        (Math.max(...p.recent) - Math.min(...p.recent)) / reach < STEADY;
      if (steady && flat.length > 0 && !settling) {
        ok.add(s);
        p.pending = { reach, gap: best ? best.gap : undefined };
      }
    }
    this.gap = shown;
    this.reading = this.reach;
    this.sidesOk = ok;
    this.inZone = ok.size >= this.need;
    if (!sawHand) {
      this.count = Math.max(0, this.count - 2);
      this.message = 'Show your hands to the camera';
    } else if (settling) {
      this.count = 0;
      this.message = 'Get ready…';
    } else if (this.both && this.sidesSeen.size < this.need) {
      this.count = Math.max(0, this.count - 2);
      this.message = `Bring ${this._who(this._missing(this.sidesSeen))} into view too, flat, side by side`;
    } else if (!this.inZone && ok.size === 0 && this._flatCount(by) === 0) {
      this.count = Math.max(0, this.count - 2);
      this.message = notExtended
        ? 'Straighten your index and middle fingers: hold your hands flat toward the camera'
        : 'Put your index and middle fingers together: hold flat hands, like laying them on a record';
    } else {
      const lacking = this._missing(ok).filter((s) => this.sidesSeen.has(s) || this.need === 2);
      this._hold(
        this.inZone,
        ok.size > 1 ? 'Good, hold both hands still' : 'Good, hold still',
        this.both && lacking.length ? `Hold ${this._who(lacking)} flat and still where you would normally play` : 'Hold your flat hand still where you would normally play',
      );
      if (this.inZone) {
        for (const s of ok) {
          const { reach, gap } = this.per[s].pending;
          this.per[s].samples.distance.push(reach);
          this.samples.distance.push(reach);
          if (gap !== undefined) {
            this.per[s].samples.gap.push(gap);
            this.samples.gap.push(gap);
          }
        }
      }
    }
  }

  _flatCount(by) {
    return SIDES.reduce((n, s) => n + by[s].filter((h) => h.extended !== false && (h.gap === undefined || h.gap < FLAT_TOGETHER_MAX)).length, 0);
  }

  // Hold a firm pinch: each hand's most pinched finger pair counts.
  _closed(by, settling) {
    this._pinchStep(by, settling, true);
  }

  // Hold the thumb and index wide apart: each hand's most open one counts.
  _open(by, settling) {
    this._pinchStep(by, settling, false);
  }

  _pinchStep(by, settling, closed) {
    const bests = {};
    for (const s of SIDES) {
      if (!by[s].length) continue;
      const ratios = by[s].map((h) => h.pinch);
      bests[s] = closed ? Math.min(...ratios) : Math.max(...ratios);
    }
    const sides = Object.keys(bests);
    const inZoneOf = (v) => (closed ? v < CLOSED_ZONE_MAX : v > OPEN_ZONE_MIN);
    const ok = new Set(sides.filter((s) => inZoneOf(bests[s])));
    // the number shown is the hand that is furthest from the target (the one still to do it)
    this.reading = sides.length ? (closed ? Math.max(...sides.map((s) => bests[s])) : Math.min(...sides.map((s) => bests[s]))) : null;
    this.sidesOk = ok;
    this.inZone = this.reading !== null && ok.size >= this.need;
    if (this.reading === null) {
      this.count = Math.max(0, this.count - 2);
      this.message = this.both ? 'Show your hands to the camera' : 'Show your hand to the camera';
    } else if (settling) {
      this.count = 0;
      this.message = closed ? 'Get ready…' : 'Now open your hands…';
    } else if (this.both && sides.length < this.need) {
      this.count = Math.max(0, this.count - 2);
      this.message = `Bring ${this._who(this._missing(this.sidesSeen))} into view too`;
    } else {
      const laggard = sides.filter((s) => !ok.has(s));
      const who = this.both && laggard.length ? `${SIDE_NAME[laggard[0]][0].toUpperCase()}${SIDE_NAME[laggard[0]].slice(1)} hand: ` : '';
      const shown = laggard.length ? bests[laggard[0]] : this.reading;
      this._hold(
        this.inZone,
        closed ? 'Good, keep holding the pinch' : 'Good, keep your fingers wide',
        closed
          ? `${who}Fingertips closer: touch thumb and index tips (reading ${shown.toFixed(2)}, need under ${CLOSED_ZONE_MAX})`
          : `${who}Spread thumb and index further apart (reading ${shown.toFixed(2)}, need over ${OPEN_ZONE_MIN})`,
      );
      if (this.inZone) {
        for (const s of ok) {
          this.per[s].samples[this.phase].push(bests[s]);
          this.samples[this.phase].push(bests[s]);
        }
      }
    }
  }

  // Keep a pinch and turn each hand left and right as far as is comfortable. `reading` is the twist so far (radians,
  // unwrapped, relative to where the step started) of the hand that has turned least; the range it covers sets the sweep.
  _twist(by, settling) {
    const pinching = {};
    for (const s of SIDES) {
      const p = by[s].filter((h) => h.pinch < CLOSED_ZONE_MAX && h.roll !== undefined).sort((a, b) => a.pinch - b.pinch)[0];
      if (p) pinching[s] = p;
      else this.per[s].roll = null;
    }
    const sides = Object.keys(pinching);
    this.sidesOk = new Set(sides);
    this.inZone = sides.length >= this.need && !settling;
    // the twist of each pinching hand so far
    for (const s of sides) {
      const p = this.per[s];
      if (p.roll === null) p.roll = { prev: pinching[s].roll, acc: p.lastReading ?? 0 };
      p.roll.acc += wrap(pinching[s].roll - p.roll.prev);
      p.roll.prev = pinching[s].roll;
      p.lastReading = p.roll.acc;
    }
    const shownSide = this._laggard(sides.length ? sides : SIDES.filter((s) => this.per[s].range));
    this.reading = shownSide ? this.per[shownSide].lastReading ?? null : null;
    if (!sides.length) {
      this.count = Math.max(0, this.count - 1);
      this._showRange();
      this.message = this.sidesSeen.size ? 'Keep pinching while you turn your hand' : this.both ? 'Show your hands to the camera' : 'Show your hand to the camera';
      return;
    }
    if (settling) {
      this.count = 0;
      this.message = 'Get ready…';
      return;
    }
    for (const s of sides) {
      const p = this.per[s];
      p.samples.twist.push(p.roll.acc);
      this.samples.twist.push(p.roll.acc);
      p.range = { min: Math.min(...p.samples.twist), max: Math.max(...p.samples.twist) };
    }
    this._showRange();
    if (sides.length < this.need) {
      this.count = Math.max(0, this.count - 1);
      this.message = `Pinch with ${this._who(this._missing(new Set(sides)))} too, and turn both`;
      return;
    }
    this.count++;
    const done = SIDES.filter((s) => this._span(s) >= TWIST_TARGET);
    this.message =
      done.length >= this.need
        ? 'Good, now a little more each way if it feels comfortable'
        : this.both && sides.length > 1
          ? 'Turn both hands left and right as far as is comfortable'
          : 'Turn your hand left and right as far as is comfortable';
  }

  // the hand that has turned least (or, for one hand, the one that has turned most)
  _laggard(sides) {
    if (!sides.length) return null;
    const spans = sides.map((s) => [s, this._span(s)]).sort((a, b) => a[1] - b[1]);
    return this.need === 2 ? spans[0][0] : spans[spans.length - 1][0];
  }

  _showRange() {
    const s = this._laggard(SIDES.filter((x) => this.per[x].range));
    this.range = s ? { ...this.per[s].range } : null;
  }

  // Point one finger and curl just its tip toward the camera, like tapping a key. A click is the finger's chord shortening
  // by CLICK_DROP_ON of its full length (the longest chord over the last CLICK_WINDOW_S) and coming back.
  _click(by, settling, t) {
    const pointing = {};
    for (const s of SIDES) {
      const p = this.per[s];
      const h = by[s].find((x) => x.pointing && x.chord > 0);
      if (!h) {
        p.chords = [];
        p.down = false;
        continue;
      }
      pointing[s] = h;
      p.chords.push({ t, chord: h.chord });
      while (p.chords.length && t - p.chords[0].t > CLICK_WINDOW_S) p.chords.shift();
      const full = Math.max(...p.chords.map((c) => c.chord));
      const drop = (full - h.chord) / full;
      p.drop = drop;
      if (settling) continue;
      if (!p.down && drop >= CLICK_DROP_ON) {
        p.down = true;
        p.peak = drop;
      } else if (p.down) {
        p.peak = Math.max(p.peak, drop);
        if (drop <= CLICK_DROP_OFF) {
          p.down = false;
          p.clicks.push(p.peak);
        }
      }
    }
    const sides = Object.keys(pointing);
    this.sidesOk = new Set(sides);
    this.inZone = sides.length >= this.need && !settling;
    this.clicks = { L: this.per.L.clicks.length, R: this.per.R.clicks.length };
    this.reading = sides.length ? Math.max(...sides.map((s) => this.per[s].drop)) : null;
    const done = SIDES.filter((s) => this.clicks[s] >= CLICKS_NEEDED);
    this.count = this.need === 2 ? Math.min(CLICKS_NEEDED, this.clicks.L, this.clicks.R) : Math.min(CLICKS_NEEDED, Math.max(this.clicks.L, this.clicks.R));
    if (settling) {
      this.message = 'Get ready…';
    } else if (!sides.length) {
      this.message = this.both ? 'Point with one finger on each hand (the others curled, thumb tucked)' : 'Point with one finger (the others curled, thumb tucked)';
    } else {
      const left = SIDES.filter((s) => !done.includes(s));
      const who = this.both && left.length ? `${SIDE_NAME[left[0]]} hand: ` : '';
      this.message =
        this.count >= CLICKS_NEEDED
          ? 'Good'
          : `${who}curl just your fingertip toward the camera and back, like tapping a key (${Math.min(...(this.need === 2 ? [this.clicks.L, this.clicks.R] : [Math.max(this.clicks.L, this.clicks.R)]))} of ${CLICKS_NEEDED})`;
    }
  }

  _advance(t) {
    this.index++;
    if (this.index >= this.steps.length) return this._finish();
    this.phase = this.steps[this.index];
    this.count = 0;
    this._t0 = t; // new step: fresh settle time and timeout
    this._solo = false;
    this.sidesOk = new Set();
    for (const s of SIDES) {
      this.per[s].recent = [];
      this.per[s].chords = [];
      this.per[s].down = false;
    }
  }

  _finish() {
    const res = { sides: {} };
    const S = (s) => this.per[s].samples;
    if (this.steps.includes('closed') && this.steps.includes('open')) {
      const pinch = calibratePinch(this.samples.closed, this.samples.open);
      if (!pinch) return this._fail();
      Object.assign(res, pinch);
      for (const s of SIDES) {
        const own = calibratePinch(S(s).closed, S(s).open);
        if (own) res.sides[s] = { ...res.sides[s], on: own.on, closed: own.closed, open: own.open };
      }
    }
    if (this.steps.includes('distance')) {
      res.refReach = median(this.samples.distance);
      const flatOn = flatOnFromGaps(this.samples.gap);
      if (flatOn !== null) res.flatOn = flatOn;
      for (const s of SIDES) {
        if (S(s).distance.length < 15) continue;
        res.sides[s] = { ...res.sides[s], reach: median(S(s).distance) };
        const own = flatOnFromGaps(S(s).gap);
        if (own !== null) res.sides[s].flatOn = own;
      }
    }
    if (this.steps.includes('twist')) {
      const spans = SIDES.filter((s) => this._span(s) > 0).map((s) => this._span(s));
      const range = spans.length ? spans.reduce((a, b) => a + b, 0) / spans.length : 0;
      res.sweep = sweepFor(range);
      res.twistRange = range;
      for (const s of SIDES) if (this._span(s) > 0) res.sides[s] = { ...res.sides[s], sweep: sweepFor(this._span(s)) };
    }
    if (this.steps.includes('click')) {
      const chordMin = chordMinFromPeaks([...this.per.L.clicks, ...this.per.R.clicks]);
      if (chordMin !== null) res.chordMin = chordMin;
    }
    // a side with no readings of its own is left out, and uses the shared values
    for (const s of SIDES) if (!Object.keys(res.sides[s] ?? {}).length) delete res.sides[s];
    this.result = res;
    this.phase = 'done';
    this.message = 'Calibrated';
  }

  _fail() {
    this.phase = 'failed';
    this.message =
      "Couldn't get a clear reading. Keep your hands in view, hold each pose steadily (flat hands still, then pinching, then wide apart, then turn while pinching, then tap with a pointing finger) and try again.";
  }
}
