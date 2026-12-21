// Touchscreen (and mouse) control of the whole device, so AirDeck can be played on a phone that is too slow for hand
// tracking, or with the camera off. Pure logic: main.js feeds it pointer events and reads back what the decks should do.
//   buttons (START/STOP, CUE, EJECT, VINYL/BEND, the time readout, SMOOTH/SHARP, the crossfader switch): a tap
//   knobs: drag up or down
//   faders, the crossfader and the tempo sliders: drag along them (the grab itself never moves them); a quick tap on a tempo
//     slider to the left of its cap lowers the tempo by 0.1%, to the right of it raises it by 0.1%
//   records, VINYL mode: put a finger on it and move it round to scratch; holding still stops the record, letting go lets it play
//   records, BEND mode: a touch slows it a little; moving the finger round forwards speeds it up, backwards slows it more,
//     the faster the finger goes the more
// Several fingers work at once (two hands on two controls). It changes the same state the hands change (the mapper's mixer,
// tempo and mode), so the two ways of playing mix freely.
import { buildControls, layout, hitScore, NOMINAL_OMEGA, PITCH_RANGE } from './gestures.js';

const KNOB_DRAG = 0.3; // a knob goes through its whole range over this fraction of the stage height of vertical drag
const PAD = 0.03; // how far from a control a finger still counts as on it, as a fraction of min(width, height) (at least 10 px)
const PLATTER_MIN_RADIUS = 0.12; // inside this share of the record's radius the angle is too jumpy to scratch with
const MAX_RATE = 8;
export const TEMPO_TAP_STEP = 0.001; // a tap beside the tempo cap moves the tempo by this much (0.1%)
const TAP_MOVE_PX = 8; // a touch that moves less than this...
const TAP_MAX_S = 0.4; // ...and ends within this long is a tap
const CAP_DEAD_PX = 8; // a tap this close to the cap itself does nothing
// BEND mode: how much a finger on the record changes its speed, by how fast the finger goes round it. `rate` is the finger's
// angular speed in record speeds (1 = as fast as the record turns), positive = clockwise (forwards). The steps are 2%, 5%,
// 8%, 15%, 30% and 50%, with a straight line between them. The small ones (2 to 8%) take up the slow and middle finger
// speeds (up to about 0.7 of the record's own speed), the comfortable range for matching BPM; the big ones are for a quick
// spin. A finger resting on the record slows it by 2%; backwards, the same steps the other way.
export const BEND_CURVE = [
  [-3, -0.5],
  [-1.8, -0.3],
  [-1.1, -0.15],
  [-0.7, -0.08],
  [-0.35, -0.05],
  [-0.1, -0.035],
  [0, -0.02],
  [0.1, 0.02],
  [0.35, 0.05],
  [0.7, 0.08],
  [1.1, 0.15],
  [1.8, 0.3],
  [3, 0.5],
];
export function bendFor(rate) {
  const pts = BEND_CURVE;
  if (rate <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    if (rate <= pts[i][0]) {
      const [x0, y0] = pts[i - 1];
      const [x1, y1] = pts[i];
      return y0 + ((y1 - y0) * (rate - x0)) / (x1 - x0);
    }
  }
  return pts[pts.length - 1][1];
}
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export class TouchController {
  /**
   * @param mapper the GestureMapper whose mixer / pitch / platterMode the touches change
   * @param size () => { w, h } of the stage
   * @param actions { play(deck), cue(deck), eject(deck), time(deck), tap?(x, y) } what the one-shot buttons do
   */
  constructor({ mapper, size, actions }) {
    this.mapper = mapper;
    this.size = size;
    this.actions = actions;
    this.touches = new Map(); // pointer id -> what it is doing
    this._key = '';
    this._controls = [];
    this._omega = [0, 0]; // each record's angular speed under a finger, rad/s (clockwise positive)
    this._lastMove = [-Infinity, -Infinity];
  }

  _geometry() {
    const { w, h } = this.size();
    if (this._key !== `${w}x${h}`) {
      this._key = `${w}x${h}`;
      this._controls = buildControls(w, h, false);
      this._layout = layout(w, h);
    }
    return { w, h, controls: this._controls, layout: this._layout };
  }

  // The control under a finger (the nearest one whose area, with some margin, contains it), or null.
  pick(x, y) {
    const { w, h, controls } = this._geometry();
    const pad = Math.max(10, Math.min(w, h) * PAD);
    let best = null;
    let bestScore = 1;
    for (const c of controls) {
      if (c.id === 'xfader' && this.mapper.mixer.xfadeOff) continue; // switched off: it cannot be moved
      const s = hitScore(c, { x, y }, pad);
      if (s < bestScore) {
        bestScore = s;
        best = c;
      }
    }
    return best;
  }

  platterAt(x, y) {
    const { layout: L } = this._geometry();
    return L.decks.findIndex(({ platter: p }) => Math.hypot(x - p.cx, y - p.cy) <= p.r * 1.05);
  }

  /** A finger went down. Returns true when it landed on something. */
  down(id, x, y, t = 0) {
    const c = this.pick(x, y);
    if (c) return this._grab(id, c, x, y, t);
    const d = this.platterAt(x, y);
    if (d >= 0) {
      const p = this._geometry().layout.decks[d].platter;
      this.touches.set(id, { platter: d, angle: Math.atan2(y - p.cy, x - p.cx), t });
      this._omega[d] = 0;
      this._lastMove[d] = t;
      return true;
    }
    return false;
  }

  _grab(id, c, x, y, t) {
    const m = this.mapper;
    switch (c.kind) {
      case 'play':
        this.actions.play(c.deck);
        break;
      case 'cue':
        this.actions.cue(c.deck);
        break;
      case 'eject':
        this.actions.eject(c.deck);
        break;
      case 'time':
        this.actions.time(c.deck);
        break;
      case 'mode':
        m.toggleMode(c.deck);
        break;
      case 'toggle':
        m.mixer[c.key] = !m.mixer[c.key];
        break;
      case 'knob':
        this.touches.set(id, { c, y0: y, v0: m._knob(c) });
        return true;
      case 'tempo':
      case 'fader':
      case 'xfader': {
        const sl = m._slider(c);
        this.touches.set(id, { c, sl, pos0: sl.axis === 'x' ? x : y, n0: sl.n, t0: t, moved: 0 });
        return true;
      }
      default:
        return false;
    }
    this.actions.tap?.(x, y);
    return true;
  }

  move(id, x, y, t = 0) {
    const tc = this.touches.get(id);
    if (!tc) return;
    const m = this.mapper;
    if (tc.platter !== undefined) {
      const p = this._geometry().layout.decks[tc.platter].platter;
      const dx = x - p.cx;
      const dy = y - p.cy;
      const angle = Math.atan2(dy, dx);
      if (Math.hypot(dx, dy) > p.r * PLATTER_MIN_RADIUS) {
        const dt = Math.max(t - tc.t, 1e-3);
        const inst = wrap(angle - tc.angle) / dt;
        this._omega[tc.platter] += 0.5 * (inst - this._omega[tc.platter]);
        this._lastMove[tc.platter] = t;
      }
      tc.angle = angle;
      tc.t = t;
    } else if (tc.c.kind === 'knob') {
      const { h } = this._geometry();
      m._setKnob(tc.c, clamp(tc.v0 + (tc.y0 - y) / (h * KNOB_DRAG), 0, 1));
    } else {
      const { sl } = tc;
      const len = sl.a1 - sl.a0;
      tc.moved = Math.max(tc.moved, Math.abs((sl.axis === 'x' ? x : y) - tc.pos0));
      sl.set(clamp(tc.n0 + ((sl.axis === 'x' ? x : y) - tc.pos0) / len, 0, 1));
    }
  }

  up(id, t = 0) {
    const tc = this.touches.get(id);
    this.touches.delete(id);
    if (tc?.platter !== undefined) this._omega[tc.platter] = 0;
    // a quick tap on a tempo slider beside its cap: a small step that way
    if (tc?.c?.kind === 'tempo' && tc.moved < TAP_MOVE_PX && t - tc.t0 < TAP_MAX_S) {
      const { sl } = tc;
      const cap = sl.a0 + tc.n0 * (sl.a1 - sl.a0);
      const d = tc.pos0 - cap;
      if (Math.abs(d) > CAP_DEAD_PX) {
        const m = this.mapper;
        const next = Math.round((m.pitch[tc.c.deck] + Math.sign(d) * TEMPO_TAP_STEP) / TEMPO_TAP_STEP) * TEMPO_TAP_STEP;
        m.pitch[tc.c.deck] = clamp(next, -PITCH_RANGE, PITCH_RANGE);
      }
    }
  }

  // Per deck: in VINYL mode whether a finger holds the record and the speed it makes it turn at (1 = normal), and in BEND
  // mode the speed change (a fraction) its finger makes. Call every frame: a finger that stops moving stops the record
  // (VINYL) or just leaves the small slowdown (BEND).
  jogs(t) {
    return [0, 1].map((d) => {
      const held = [...this.touches.values()].some((tc) => tc.platter === d);
      if (held && t - this._lastMove[d] > 0.06) this._omega[d] *= 0.6; // no movement lately: the finger is still
      const rate = held ? clamp(this._omega[d] / NOMINAL_OMEGA, -MAX_RATE, MAX_RATE) : 0;
      if (held && this.mapper.platterMode[d] === 'bend') {
        // BEND: the finger nudges the speed; the record keeps playing under it
        return { grabbed: false, rate: 0, nudge: bendFor(rate) };
      }
      return { grabbed: held, rate, nudge: 0 };
    });
  }
}
