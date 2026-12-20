// Pure gesture logic: hand landmarks -> deck + mixer controls. No DOM/audio so it can be unit-tested in node.
import { defaultMixer } from './mixer.js';

export const NOMINAL_OMEGA = (2 * Math.PI * 33.333) / 60; // rad/s of a 33 1/3 RPM platter
export const PITCH_RANGE = 0.08;

// Pinch = thumb tip to index tip distance as a fraction of palm length (wrist to middle knuckle), measured in
// MediaPipe's metric 3D coordinates when available. ~0.1 when touching, ~0.3 for an "OK" gap, 0.6+ open.
export const DEFAULT_PINCH_ON = 0.27; // a pinch starts below this...
const PINCH_HYSTERESIS = 1.45; // ...and ends (after a few frames) above this multiple of it
const DEFAULT_CONFIRM_FRAMES = 2; // frames the pinch must hold before it grabs (filters one-frame glitches)
const SLIDER_MAX_OFFSET = 0.08; // a slider cap follows the hand with the grab offset, up to this fraction of travel
const LOST_GRACE_S = 0.15;
// A grab is sticky: once you hold a control it keeps following your hand through wobble in the tracking.
const KNOB_LOST_GRACE_S = 0.4; // knobs survive a longer tracking dropout (twisting the wrist hides fingers)
const RELEASE_FRAMES = 3; // ambiguous "fingers a bit open" frames in a row before a grab lets go...
const HARD_OPEN = 1.35; // ...but a clearly open hand (this multiple of the release threshold) lets go at once
const LOOSE_RATIO = 1.15; // fingers that stay this much looser than the start threshold for LOOSE_FRAMES frames let go too,
const LOOSE_FRAMES = 8; // so relaxing the pinch a little is enough to release, without opening the hand wide
const APPLY_LIMIT = 1.3; // a held control only follows the hand while the pinch is still this firm (so letting go never moves it)
const HOLD_REACH = [0.6, 1.4]; // a held grab tolerates the hand drifting this far outside the reach limits
// Touching the record without pinching (a pointing finger, like a DJ's fingertip on a real platter):
//  - on the rim it drags: the nearer the edge, the slower (up to -BRAKE_MAX)
//  - circling near the centre spins the label: clockwise speeds up, anticlockwise slows (up to +-SPIN_MAX)
export const BRAKE_MAX = 0.08;
export const SPIN_MAX = 0.08;
const RIM_START = 0.7; // fraction of platter radius where rim drag begins
const SPIN_MIN = 0.15; // inner dead zone around the spindle (finger jitter would read as huge angular speed)
const SPIN_OUTER = 0.45;
const SPIN_GAIN = 0.04; // nudge per nominal-platter angular speed of the fingertip
const SPIN_DEADBAND = 0.5; // in units of nominal angular speed
const AIM_INDEX_WEIGHT = 0.75;
const AIM_MEMORY_S = 0.3; // a pinch grabs what the hand was aiming at just before the fingers closed
const OPEN_RATIO = 0.6; // above this the fingers count as open (aiming), below it they are closing
const TRACK_KEEP_S = 0.2;
// The screen shows only the central part of the camera frame: `margin` is the fraction of the frame cut from
// each side (the camera watches 1 / (1 - 2 * margin) times the screen's width and height). A hand at the screen's edge is then still well inside what the camera sees, so it isn't clipped.
export const DEFAULT_MARGIN = 0.2;
// Hands act on a flat "touch plane" about 30-40 cm from the camera: farther than FAR_CM turns a hand grey, closer
// than NEAR_CM turns it red, and out-of-range hands are ignored. Distance is judged from the hand's apparent size
// ("reach": palm size as a fraction of the camera frame height). Calibration records the user's own comfortable
// reach, and the band is centred there: FAR_CM / REF_CM of it on the far side, NEAR_CM / REF_CM on the near side.
export const NEAR_CM = 30;
export const FAR_CM = 40;
export const REF_CM = 35; // the middle of the band
export const DEFAULT_REF_REACH = 0.345; // reach at REF_CM for a typical webcam (about 45 deg vertical view) and hand
export const DEFAULT_MIN_REACH = (DEFAULT_REF_REACH * REF_CM) / FAR_CM; // hand size below which a hand is too far
export const DEFAULT_MAX_REACH = (DEFAULT_REF_REACH * REF_CM) / NEAR_CM; // above this it is too close
const REACH_RELEASE = 0.85; // hysteresis: an engaged hand stays engaged until 15% past either threshold
const REACH_SMOOTH_S = 0.1;
const KNOB_SWEEP = 1.7; // radians (~100 deg) of hand twist for a knob's full range: a comfortable wrist turn

// Landmark indices (MediaPipe hand model)
const WRIST = 0, THUMB_TIP = 4, INDEX_TIP = 8, MIDDLE_MCP = 9;
const PALM_MCPS = [5, 9, 13, 17]; // knuckle joints: fixed to the palm, so they ignore finger movement

const STICKY_RANGE = 1.4; // an armed (hovered) control stays armed until the cursor is this far from it (1 = its edge)
const ARM_SWITCH = 0.6; // ...or another control is clearly (this factor) closer

export function controlName(id) {
  let m;
  if ((m = /^knob(-?\d)(\w+)$/.exec(id))) return m[1] === '-1' ? m[2].toUpperCase() : `CH${+m[1] + 1} ${m[2].toUpperCase()}`;
  if ((m = /^jog(\d)$/.exec(id))) return `DECK ${'AB'[m[1]]}`;
  if ((m = /^play(\d)$/.exec(id))) return `DECK ${'AB'[m[1]]} START/STOP`;
  if ((m = /^eject(\d)$/.exec(id))) return `DECK ${'AB'[m[1]]} EJECT`;
  if ((m = /^tempo(\d)$/.exec(id))) return `DECK ${'AB'[m[1]]} TEMPO`;
  if ((m = /^fader(\d)$/.exec(id))) return `CH${+m[1] + 1} FADER`;
  return { xfader: 'CROSSFADER', curve: 'CURVE', reverse: 'REVERSE', 'm:list': 'TRACK LIST', 'm:up': 'PAGE UP', 'm:down': 'PAGE DOWN', 'm:close': 'CLOSE' }[id] ?? id;
}

// Everything is laid out as fractions of the (mirrored) camera view. The mixer mirrors a DJM-250MK2:
// per channel TRIM / HI / MID / LOW / COLOR knobs and a fader, mirrored about a centred level meter and
// crossfader (no master knob: the output level is fixed).
const KNOB_ROWS = { trim: 0.085, hi: 0.195, mid: 0.305, lo: 0.415, color: 0.535 };
const CH_U = [0.19, 0.81]; // channel column centres, as a fraction of the panel width: mirrored about the centre line

export function layout(w, h) {
  // One all-in-one device: a single chassis holding deck A | mixer | deck B side by side with no gaps. The mixer is
  // kept as narrow as its controls allow, and the decks (and their records) get the width that frees up.
  const ph = h * 0.94;
  const pw = Math.min(w * 0.27, ph * 0.5);
  const px0 = (w - pw) / 2;
  const py0 = h * 0.03;
  const P = (u, v) => ({ x: px0 + u * pw, y: py0 + v * ph });
  const rect = (u0, v0, u1, v1) => {
    const a = P(u0, v0);
    const b = P(u1, v1);
    return { x0: a.x, y0: a.y, x1: b.x, y1: b.y };
  };

  const edge = w * 0.012;
  const chassis = { x0: edge, x1: w - edge, y0: h * 0.015, y1: h * 0.985 };
  const sectionW = px0 - chassis.x0;
  const r = Math.min((sectionW / 2) * 0.86, h * 0.28); // leaves room for the chrome ring inside the section
  const decks = [0, 1].map((i) => {
    const section = i === 0 ? { x0: chassis.x0, x1: px0 } : { x0: px0 + pw, x1: chassis.x1 };
    const cx = (section.x0 + section.x1) / 2;
    return {
      section,
      platter: { cx, cy: h * 0.47, r },
      // horizontal tempo slider centred above the platter: left = slower, right = faster
      tempo: { x0: cx - r, x1: cx + r, y0: h * 0.045, y1: h * 0.105 },
      // round START/STOP button below the platter (no cue on a PLX-1000); the hit area is its bounding square
      play: { x0: cx - h * 0.06, x1: cx + h * 0.06, y0: h * 0.865 - h * 0.06, y1: h * 0.865 + h * 0.06 },
      // EJECT opens the track browser for this deck; it sits beside START/STOP
      // the display strip showing what is loaded in this deck, along the bottom of its section
      display: { x0: section.x0 + (section.x1 - section.x0) * 0.07, x1: section.x1 - (section.x1 - section.x0) * 0.07, y0: h * 0.948, y1: h * 0.978 },
      eject: { x0: cx + h * 0.1, x1: cx + h * 0.215, y0: h * 0.865 - h * 0.04, y1: h * 0.865 + h * 0.04 },
    };
  });

  const knobR = Math.min(pw * 0.066, h * 0.031); // about 22 px at 720p, whatever the mixer's width
  const knobs = [];
  CH_U.forEach((u, ch) => {
    for (const [key, v] of Object.entries(KNOB_ROWS)) {
      const p = P(u, v);
      knobs.push({ ch, key, cx: p.x, cy: p.y, r: knobR });
    }
  });

  // The virtual track browser: a panel over the middle of the device with a header, the list and a column of buttons.
  const bp = { x0: w * 0.2, x1: w * 0.8, y0: h * 0.05, y1: h * 0.95 };
  const bpad = h * 0.025;
  const btn = h * 0.11;
  const rowH = h * 0.08;
  const list = { x0: bp.x0 + bpad, x1: bp.x1 - bpad * 2 - btn, y0: bp.y0 + h * 0.15, y1: bp.y1 - h * 0.06 };
  const browser = {
    panel: bp,
    list,
    rowH,
    visible: Math.max(1, Math.floor((list.y1 - list.y0) / rowH)),
    buttons: {
      close: { x0: bp.x1 - bpad - h * 0.15, x1: bp.x1 - bpad, y0: bp.y0 + bpad * 0.7, y1: bp.y0 + bpad * 0.7 + h * 0.075 },
      up: { x0: bp.x1 - bpad - btn, x1: bp.x1 - bpad, y0: list.y0, y1: list.y0 + btn * 1.15 },
      down: { x0: bp.x1 - bpad - btn, x1: bp.x1 - bpad, y0: list.y1 - btn * 1.15, y1: list.y1 },
    },
  };

  const fw = Math.min(pw * 0.06, h * 0.028);
  return {
    chassis,
    browser,
    decks,
    mixer: {
      panel: rect(0, 0, 1, 1),
      knobs,
      meter: rect(0.39, 0.07, 0.61, 0.38),
      faders: CH_U.map((u) => rect(u - fw / pw, 0.65, u + fw / pw, 0.84)),
      xfader: rect(0.19, 0.915, 0.81, 0.965),
      curve: rect(0.35, 0.66, 0.65, 0.72),
      reverse: rect(0.35, 0.76, 0.65, 0.82),
    },
  };
}

// Flat list of hit-testable controls. Order matters: specific controls first, platters last.
export function buildControls(w, h, modal = false) {
  const L = layout(w, h);
  const c = [];
  const rectCtl = (id, kind, rect, extra) => c.push({ id, kind, rect, ...extra });
  if (modal) {
    // while the track browser is open only it reacts: its buttons first, then the list
    for (const [key, rect] of Object.entries(L.browser.buttons)) rectCtl(`m:${key}`, 'mbutton', rect, { key });
    rectCtl('m:list', 'list', L.browser.list, {});
    return c;
  }
  L.mixer.knobs.forEach((k) => c.push({ id: `knob${k.ch}${k.key}`, kind: 'knob', cx: k.cx, cy: k.cy, r: k.r * 2, ch: k.ch, key: k.key })); // generous: the nearest knob wins where areas overlap
  L.decks.forEach((d, i) => {
    rectCtl(`play${i}`, 'play', d.play, { deck: i });
    rectCtl(`eject${i}`, 'eject', d.eject, { deck: i });
    rectCtl(`tempo${i}`, 'tempo', d.tempo, { deck: i });
  });
  rectCtl('curve', 'toggle', L.mixer.curve, { key: 'sharp' });
  rectCtl('reverse', 'toggle', L.mixer.reverse, { key: 'reverse' });
  L.mixer.faders.forEach((rect, ch) => rectCtl(`fader${ch}`, 'fader', rect, { ch }));
  rectCtl('xfader', 'xfader', L.mixer.xfader, {});
  L.decks.forEach((d, i) => c.push({ id: `jog${i}`, kind: 'jog', deck: i, cx: d.platter.cx, cy: d.platter.cy, r: d.platter.r * 1.05 }));
  return c;
}

// Personal pinch threshold from two short recordings of the thumb-index ratio: fingers firmly pinched and fingers
// wide open. The start threshold sits 16% of the way from the closed readings to the open ones, which puts the
// release threshold (1.45x) at roughly 40% and the clearly-open threshold (1.35x again) at roughly 75%.
// Returns null when there is too little data or the two states are not distinguishable.
export function calibratePinch(closed, open) {
  if (closed.length < 15 || open.length < 15) return null;
  const q = (arr, p) => [...arr].sort((a, b) => a - b)[Math.min(arr.length - 1, Math.floor(p * arr.length))];
  const c = q(closed, 0.9); // a firm pinch's worst readings
  const o = q(open, 0.1); // an open hand's smallest readings
  if (o - c < 0.2) return null;
  return { on: clamp(c + 0.16 * (o - c), 0.1, 0.45), closed: c, open: o };
}

// Which track row is at height y in the browser list, given the scroll (in rows) and the number of tracks.
export function rowAt(y, g, scroll, count) {
  if (y < g.list.y0 || y >= g.list.y1) return null;
  const row = Math.floor((y - g.list.y0) / g.rowH + scroll);
  return row >= 0 && row < count ? row : null;
}

const TAP_MOVE = 0.02; // a pinch on the track list that moves less than this (fraction of min(w, h)) is a tap, not a drag
const TAP_MS = 700;

export class OneEuro {
  constructor(minCutoff = 2.0, beta = 0.02, dCutoff = 1.0) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
    this.reset();
  }
  reset() {
    this.x = null;
    this.dx = 0;
    this.t = null;
  }
  static alpha(cutoff, dt) {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / dt);
  }
  filter(value, t) {
    if (this.x === null) {
      this.x = value;
      this.t = t;
      return value;
    }
    const dt = Math.max(t - this.t, 1e-3);
    this.t = t;
    const dRaw = (value - this.x) / dt;
    this.dx += OneEuro.alpha(this.dCutoff, dt) * (dRaw - this.dx);
    const cutoff = this.minCutoff + this.beta * Math.abs(this.dx);
    this.x += OneEuro.alpha(cutoff, dt) * (value - this.x);
    return this.x;
  }
}

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// Landmarks arrive normalized and un-mirrored over the whole camera frame; convert to mirrored view pixels
// (selfie view) of the central crop. Hands in the cropped-away margin land outside [0, w] x [0, h].
const toView = (lm, w, h, margin) => {
  const s = 1 / (1 - 2 * margin);
  return lm.map((p) => ({ x: ((1 - p.x) - margin) * s * w, y: (p.y - margin) * s * h }));
};

export function analyzeHand(lm, w, h, margin = 0, world = null) {
  const p = toView(lm, w, h, margin);
  const size = dist(p[WRIST], p[MIDDLE_MCP]) || 1;
  // Prefer the metric 3D landmarks: the flat image can't tell a thumb in front of the index from one touching it.
  const d3 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
  const pinchRatio = world ? d3(world[THUMB_TIP], world[INDEX_TIP]) / (d3(world[WRIST], world[MIDDLE_MCP]) || 1) : dist(p[THUMB_TIP], p[INDEX_TIP]) / size;
  const point = {
    x: (p[THUMB_TIP].x + p[INDEX_TIP].x) / 2,
    y: (p[THUMB_TIP].y + p[INDEX_TIP].y) / 2,
  };
  // Where the hand is "pointing": weighted towards the index tip, which moves less than the thumb while closing.
  const aim = {
    x: AIM_INDEX_WEIGHT * p[INDEX_TIP].x + (1 - AIM_INDEX_WEIGHT) * p[THUMB_TIP].x,
    y: AIM_INDEX_WEIGHT * p[INDEX_TIP].y + (1 - AIM_INDEX_WEIGHT) * p[THUMB_TIP].y,
  };
  // Pointing pose: index finger extended, the other three curled (an intentional "touch" with one finger).
  const reachOf = (k) => dist(p[k], p[WRIST]);
  const pointing = reachOf(INDEX_TIP) > reachOf(6) && [[12, 10], [16, 14], [20, 18]].every(([tip, pip]) => reachOf(tip) < reachOf(pip));
  // Palm centre: unlike the thumb-index midpoint it doesn't move when the fingers open, so sliders follow this.
  const palm = { x: 0, y: 0 };
  for (const k of PALM_MCPS) {
    palm.x += p[k].x / PALM_MCPS.length;
    palm.y += p[k].y / PALM_MCPS.length;
  }
  return { lm, pinchRatio, point, palm, aim, tip: p[INDEX_TIP], pointing, roll: palmAngle(p), reach: handReach(p, h, 1 - 2 * margin), points: p };
}

// Apparent hand size / view height: a distance proxy (bigger = closer to the camera). Takes the larger of
// palm length and palm width so tilting the hand towards or across the camera doesn't read as "far".
export function handReach(p, h, crop = 1) {
  const length = dist(p[WRIST], p[MIDDLE_MCP]);
  const width = dist(p[5], p[17]) * 1.2; // palm is ~80% as wide as it is long
  return (Math.max(length, width) / h) * crop; // as a fraction of the camera frame, whatever the crop
}

// In-plane angle of the hand (radians, clockwise-positive on screen): the average direction from the
// wrist to the knuckles. Twisting the hand like turning a knob rotates this; moving the hand does not.
export function palmAngle(p) {
  let sx = 0;
  let sy = 0;
  for (const k of PALM_MCPS) {
    const dx = p[k].x - p[WRIST].x;
    const dy = p[k].y - p[WRIST].y;
    const len = Math.hypot(dx, dy) || 1;
    sx += dx / len;
    sy += dy / len;
  }
  return Math.atan2(sy, sx);
}

// How close `pt` is to a control: 0 = on it, 1 = at the edge of its hit area, >1 = a miss.
function hitScore(ctl, pt, pad) {
  if (ctl.rect) {
    const { x0, x1, y0, y1 } = ctl.rect;
    const dx = Math.max(x0 - pt.x, 0, pt.x - x1);
    const dy = Math.max(y0 - pt.y, 0, pt.y - y1);
    return Math.hypot(dx, dy) / pad;
  }
  return Math.hypot(pt.x - ctl.cx, pt.y - ctl.cy) / ctl.r;
}

export class GestureMapper {
  constructor({ margin = DEFAULT_MARGIN, pinchOn = DEFAULT_PINCH_ON, confirmFrames = DEFAULT_CONFIRM_FRAMES, refReach = DEFAULT_REF_REACH } = {}) {
    this.margin = margin;
    this.pinchOn = pinchOn;
    this.confirmFrames = confirmFrames;
    this.grabs = []; // { ctl, last, fx, fy, lostSince, jog?, anchorY?, anchorVal? }
    this.pitch = [0, 0];
    this.jogRate = [0, 0];
    this.mixer = defaultMixer();
    this.setReference(refReach);
    this.knobSweep = KNOB_SWEEP;
    this.browser = null; // { count, scroll } while the track browser is open: then only it reacts to hands
    this._modal = false;
    this._lockout = new Set(); // hands whose pinch was already held when the browser opened or closed
    this._ui = { scroll: 0, picks: [], presses: [], hoverRow: null };
    this._trackId = 0;
    this.tracks = []; // per-hand smoothed aim point + last open-hand aim
    this._size = '';
    this._controls = [];
  }

  // Centre the 30-40 cm band on the hand size (reach) the user finds most comfortable.
  setReference(refReach) {
    this.refReach = refReach;
    this.minReach = (refReach * REF_CM) / FAR_CM;
    this.maxReach = (refReach * REF_CM) / NEAR_CM;
  }

  // Estimated distance in cm from a hand's reach, for a typical webcam and hand (an estimate: it only reads
  // right if the camera's field of view and the hand are typical).
  distanceCm(reach) {
    return (REF_CM * DEFAULT_REF_REACH) / reach;
  }

  get pinchOff() {
    return this.pinchOn * PINCH_HYSTERESIS;
  }

  /**
   * @param hands array of landmark arrays (normalized, un-mirrored)
   * @param t time in seconds
   * @param view {w, h} size in pixels of the mirrored view
   * @param worlds optional MediaPipe world landmarks (metres), one array per hand, for exact pinch distance
   */
  update(hands, t, { w, h }, worlds = []) {
    const modal = !!this.browser;
    const modeChanged = modal !== this._modal;
    if (this._size !== `${w}x${h}` || modeChanged) {
      this._size = `${w}x${h}`;
      this._modal = modal;
      this._controls = buildControls(w, h, modal);
      const L = layout(w, h);
      this._platters = L.decks.map((d) => d.platter);
      this._browserGeo = L.browser;
      this.grabs = []; // opening or closing the browser lets go of everything held
    }
    this._ui = { scroll: 0, picks: [], presses: [], hoverRow: null };
    const m = Math.min(w, h);
    const pad = m * 0.03;
    const infos = hands.map((lm, i) => analyzeHand(lm, w, h, this.margin, worlds[i]));
    this._track(infos, t, m);
    this._arm(infos, t, pad);

    // Opening or closing the track browser must not turn a pinch that is still held into a grab or a tap on whatever
    // is now under the hand (letting go of EJECT would "tap" a track; letting go of CLOSE would grab a control).
    // Such a pinch is ignored until the fingers have opened.
    if (modeChanged) for (const info of infos) if (info.track.wasPinching && info.pinchRatio < this.pinchOff) this._lockout.add(info.track.id);
    const ids = new Set(infos.map((info) => info.track.id));
    for (const id of [...this._lockout]) {
      const info = infos.find((x) => x.track.id === id);
      if (!info || info.pinchRatio >= this.pinchOn) this._lockout.delete(id);
    }
    const used = new Set();
    const presses = { play: [false, false], eject: [false, false] };

    // Existing grabs stick to the nearest hand. Knobs only care about the twist, not where the hand is, so they
    // follow any nearby hand; the others tolerate a generous drift. A grab ends when the fingers clearly open
    // (at once), when they look slightly open for a few frames in a row, or when the hand is gone for a while.
    // Each grab is bound to one hand (its tracked identity), so with two hands holding two controls they can't be
    // swapped, whatever order the detector lists the hands in, and one hand dropping out can't make its grab steal
    // the other hand. A grab whose hand was lost for longer than the track memory re-binds to an unclaimed hand.
    const claimed = new Set(this.grabs.map((g) => g.track));
    const heldBefore = this.grabs;
    this.grabs = heldBefore.filter((g) => {
      const usable = (info, i) => !used.has(i) && (info.active || info.holdOk);
      let best = infos.findIndex((info, i) => info.track === g.track && usable(info, i));
      if (best < 0) {
        let bestD = m * (g.ctl.kind === 'knob' ? 0.9 : 0.6);
        infos.forEach((info, i) => {
          if (!usable(info, i) || claimed.has(info.track) || info.pinchRatio >= this.pinchOff) return;
          const d = dist(info.point, g.last);
          if (d < bestD) {
            bestD = d;
            best = i;
          }
        });
        if (best >= 0) {
          claimed.add(infos[best].track);
          g.track = infos[best].track;
          this._resync(g, infos[best], t);
        }
      }
      if (best >= 0) {
        const info = infos[best];
        used.add(best);
        g.lostSince = null;
        const r = info.pinchRatio;
        if (r >= this.pinchOff) {
          g.openFrames = (g.openFrames ?? 0) + 1;
          if (r >= this.pinchOff * HARD_OPEN || g.openFrames >= RELEASE_FRAMES) {
            used.delete(best); // this hand is free again
            return false;
          }
          return true; // ambiguous frame: hold the control where it is, don't act on it
        }
        g.openFrames = 0;
        // fingers relaxed a little but not opened: let go after a short while
        g.looseFrames = r >= this.pinchOn * LOOSE_RATIO ? (g.looseFrames ?? 0) + 1 : 0;
        if (g.looseFrames >= LOOSE_FRAMES) {
          used.delete(best);
          return false;
        }
        // the control only follows the hand while the pinch is firm, so the finger movement of letting go can't move it
        if (r < this.pinchOn * APPLY_LIMIT) this._apply(g, info, t);
        return true;
      }
      g.lostSince ??= t;
      return t - g.lostSince <= (g.ctl.kind === 'knob' ? KNOB_LOST_GRACE_S : LOST_GRACE_S);
    });
    // a pinch on the track list that was let go without moving much is a tap on the track it started on
    for (const g of heldBefore) {
      if (this.grabs.includes(g) || !g.list) continue;
      if (g.list.moved < m * TAP_MOVE && (t - g.list.t0) * 1000 < TAP_MS && g.list.startRow !== null) this._ui.picks.push(g.list.startRow);
    }

    // fresh pinches grab whichever control they land on
    infos.forEach((info, i) => {
      if (used.has(i) || !info.active || info.pinchRatio >= this.pinchOn) return;
      const tr = info.track;
      if (this._lockout.has(tr.id)) return; // still holding the pinch that was there when the browser opened or closed
      if (tr.pinchFrames < this.confirmFrames) return; // not held long enough yet
      const free = (c) => !this.grabs.some((g) => g.ctl.id === c.id);
      const remembered = t - tr.openT < AIM_MEMORY_S && tr.openArmed && free(tr.openArmed) ? tr.openArmed : null;
      const ctl = remembered ?? this._pick(tr.p, pad, free);
      if (!ctl) return;
      used.add(i);
      const g = { ctl, track: tr, fx: new OneEuro(), fy: new OneEuro(), lostSince: null };
      const pt = { x: g.fx.filter(info.point.x, t), y: g.fy.filter(info.point.y, t) };
      g.last = pt;
      if (ctl.kind === 'jog') {
        g.jog = { angle: Math.atan2(pt.y - ctl.cy, pt.x - ctl.cx), omega: 0, t };
        this.jogRate[ctl.deck] = 0; // grabbing the record stops it
      } else if (ctl.kind === 'knob') {
        g.rollPrev = info.roll;
        g.theta = 0; // twist accumulated since the grab, unwrapped
        g.fr = new OneEuro(1.0, 0.05);
        g.fPrev = g.fr.filter(0, t);
      } else if (ctl.kind === 'toggle') {
        this.mixer[ctl.key] = !this.mixer[ctl.key];
      } else if (ctl.kind === 'play') {
        presses.play[ctl.deck] = true;
      } else if (ctl.kind === 'eject') {
        presses.eject[ctl.deck] = true;
      } else if (ctl.kind === 'mbutton') {
        this._ui.presses.push(ctl.key);
      } else if (ctl.kind === 'list') {
        const { scroll, count } = this.browser;
        g.list = { y: pt.y, moved: 0, t0: t, startRow: rowAt(pt.y, this._browserGeo, scroll, count) };
      } else {
        this._apply(g, info, t, true);
      }
      this.grabs.push(g);
    });

    const grabbed = [0, 1].map((d) => this.grabs.some((g) => g.ctl.kind === 'jog' && g.ctl.deck === d));
    grabbed.forEach((on, d) => {
      if (!on) this.jogRate[d] = 0;
    });

    const touch = this._modal ? [{ brake: 0, spin: 0 }, { brake: 0, spin: 0 }] : this._touch(infos, used, t);

    // controls under hands that are not holding anything yet (shown as a hover highlight)
    const hover = new Set();
    infos.forEach((info, i) => {
      if (used.has(i) || !info.active) return;
      if (info.track.armed) hover.add(info.track.armed.id);
    });
    infos.forEach((info) => (info.status = this._status(info)));
    if (this._modal) {
      // the track row under a free hand's cursor, for the highlight
      const free = infos.find((info, i) => !used.has(i) && info.active);
      if (free) this._ui.hoverRow = rowAt(free.track.p.y, this._browserGeo, this.browser.scroll, this.browser.count);
    }

    return {
      grabbed,
      jogRate: [...this.jogRate],
      pitch: [...this.pitch],
      presses,
      ui: this._ui,
      touch,
      nudge: touch.map((x) => x.brake + x.spin),
      mixer: this.mixer,
      active: new Set(this.grabs.map((g) => g.ctl.id)),
      hover,
      pinchOn: this.pinchOn,
      pinchOff: this.pinchOff,
      hands: infos,
    };
  }

  // The control each hand is "armed" on (shown as the hover highlight, and what a pinch will grab). It is sticky: an
  // armed control stays armed while the cursor is near it, and only gives way when another is clearly closer, so a
  // wobbling hand doesn't flicker between controls as the fingers close.
  _arm(infos, t, pad) {
    for (const info of infos) {
      const tr = info.track;
      const score = (c) => hitScore(c, tr.p, pad);
      const best = this._pick(tr.p, pad);
      const cur = tr.armed && this._controls.find((c) => c.id === tr.armed.id);
      let armed = best;
      if (cur && score(cur) <= STICKY_RANGE) armed = !best || best.id === cur.id || score(best) >= ARM_SWITCH * score(cur) ? cur : best;
      tr.armed = armed ?? null;
      if (info.pinchRatio > OPEN_RATIO) tr.openArmed = tr.armed;
    }
  }

  // One line saying what this hand is doing or why nothing is happening (shown next to its cursor).
  _status(info) {
    if (!info.active) return `${info.zone === 'near' ? 'too close' : 'move closer'} (${info.cm.toFixed(0)} cm)`;
    const held = this.grabs.find((g) => g.track === info.track);
    if (held) return `holding ${controlName(held.ctl.id)}`;
    const name = info.track.armed ? controlName(info.track.armed.id) : null;
    if (info.pinchRatio < this.pinchOn) return name ? `grabbing ${name}…` : 'pinching: nothing under the cursor';
    return `${name ?? 'no control here'} · pinch ${info.pinchRatio.toFixed(2)} (needs < ${this.pinchOn.toFixed(2)})`;
  }

  // Keep a smoothed aim point per hand (matched frame to frame by proximity) and remember
  // where it was while the fingers were still open.
  _track(infos, t, m) {
    const free = this.tracks.filter((tr) => t - tr.seen <= TRACK_KEEP_S);
    const next = [];
    for (const info of infos) {
      let best = -1;
      let bestD = m * 0.45;
      free.forEach((tr, k) => {
        const d = dist(tr.raw, info.aim);
        if (d < bestD) {
          bestD = d;
          best = k;
        }
      });
      const tr = best >= 0 ? free.splice(best, 1)[0] : { id: ++this._trackId, fx: new OneEuro(1.5, 0.01), fy: new OneEuro(1.5, 0.01), tx: new OneEuro(1.5, 0.01), ty: new OneEuro(1.5, 0.01), openT: -Infinity };
      tr.raw = info.aim;
      tr.p = { x: tr.fx.filter(info.aim.x, t), y: tr.fy.filter(info.aim.y, t) };
      tr.tip = { x: tr.tx.filter(info.tip.x, t), y: tr.ty.filter(info.tip.y, t) };
      tr.wasPinching = tr.isPinching ?? false; // as of the previous frame
      tr.isPinching = info.pinchRatio < this.pinchOff;
      tr.pinchFrames = info.pinchRatio < this.pinchOn ? (tr.pinchFrames ?? 0) + 1 : 0;
      if (info.pinchRatio > OPEN_RATIO) {
        tr.openAim = tr.p;
        tr.openT = t;
      }
      // smoothed distance proxy with hysteresis: engaged hands may act, others are ignored
      const dt = tr.seen === undefined ? 0 : t - tr.seen;
      tr.reach = tr.reach === undefined ? info.reach : tr.reach + (1 - Math.exp(-dt / REACH_SMOOTH_S)) * (info.reach - tr.reach);
      const lo = this.minReach * (tr.engaged ? REACH_RELEASE : 1);
      const hi = this.maxReach / (tr.engaged ? REACH_RELEASE : 1);
      tr.engaged = tr.reach > lo && tr.reach < hi;
      info.active = tr.engaged;
      info.holdOk = tr.reach > this.minReach * HOLD_REACH[0] && tr.reach < this.maxReach * HOLD_REACH[1];
      info.zone = tr.engaged ? 'ok' : tr.reach <= lo ? 'far' : 'near';
      info.cm = this.distanceCm(tr.reach);
      tr.seen = t;
      info.track = tr;
      next.push(tr);
    }
    this.tracks = next.concat(free);
  }

  // The nearest control whose hit area contains `pt`.
  _pick(pt, pad, accept = () => true) {
    let best = null;
    let bestScore = 1;
    for (const c of this._controls) {
      if (!accept(c)) continue;
      const s = hitScore(c, pt, pad);
      if (s < bestScore) {
        bestScore = s;
        best = c;
      }
    }
    return best;
  }

  // Pointing-finger touches on the records: rim drag (brake) and spindle spin (nudge). Not accumulated,
  // recomputed every frame, so lifting the finger lets go immediately.
  _touch(infos, used, t) {
    const touch = [{ brake: 0, spin: 0 }, { brake: 0, spin: 0 }];
    infos.forEach((info, i) => {
      const tr = info.track;
      let spinning = false;
      if (info.active && info.pointing && !used.has(i)) {
        this._platters.forEach((pl, d) => {
          const dx = tr.tip.x - pl.cx;
          const dy = tr.tip.y - pl.cy;
          const rho = Math.hypot(dx, dy) / pl.r;
          if (rho >= RIM_START && rho <= 1.05) {
            const depth = clamp((rho - RIM_START) / (1 - RIM_START), 0, 1);
            touch[d].brake = Math.min(touch[d].brake, -BRAKE_MAX * depth);
          } else if (rho >= SPIN_MIN && rho <= SPIN_OUTER) {
            spinning = true;
            const angle = Math.atan2(dy, dx);
            const sp = tr.spin?.deck === d ? tr.spin : (tr.spin = { deck: d, angle, omega: 0, t });
            const dt = Math.max(t - sp.t, 1e-3);
            sp.omega += 0.4 * (wrapAngle(angle - sp.angle) / dt - sp.omega);
            sp.angle = angle;
            sp.t = t;
            const speed = Math.max(0, Math.abs(sp.omega) / NOMINAL_OMEGA - SPIN_DEADBAND);
            touch[d].spin = Math.sign(sp.omega) * Math.min(SPIN_MAX, SPIN_GAIN * speed);
          }
        });
      }
      if (!spinning) tr.spin = null;
    });
    return touch;
  }

  // After a grab re-binds to a hand it lost, restart its reference points at the hand's current pose so the
  // control carries on from where it was instead of jumping by whatever the hand did during the dropout.
  _resync(g, info, t) {
    g.fx.reset();
    g.fy.reset();
    g.last = { x: g.fx.filter(info.point.x, t), y: g.fy.filter(info.point.y, t) };
    if (g.jog) {
      g.jog.angle = Math.atan2(g.last.y - g.ctl.cy, g.last.x - g.ctl.cx);
      g.jog.t = t;
    } else if (g.ctl.kind === 'knob') {
      g.rollPrev = info.roll;
      g.fPrev = g.fr.filter(g.theta, t);
    } else if (g.ctl.kind === 'tempo' || g.ctl.kind === 'fader' || g.ctl.kind === 'xfader') {
      this._apply(g, info, t, true); // re-measures the grab offset against the cap's current position
    }
  }

  // Uniform view of the three slider kinds: the axis they travel on, its extent, and the value as 0..1 along it.
  _slider(c) {
    if (c.kind === 'tempo') {
      return {
        axis: 'x',
        a0: c.rect.x0,
        a1: c.rect.x1,
        n: this.pitch[c.deck] / (2 * PITCH_RANGE) + 0.5, // left = slower, right = faster
        set: (n) => (this.pitch[c.deck] = (n - 0.5) * 2 * PITCH_RANGE),
      };
    }
    if (c.kind === 'fader') {
      return { axis: 'y', a0: c.rect.y0, a1: c.rect.y1, n: 1 - this.mixer.ch[c.ch].fader, set: (n) => (this.mixer.ch[c.ch].fader = 1 - n) };
    }
    return { axis: 'x', a0: c.rect.x0, a1: c.rect.x1, n: this.mixer.xfader, set: (n) => (this.mixer.xfader = n) };
  }

  _knob(c) {
    return c.ch < 0 ? this.mixer[c.key] : this.mixer.ch[c.ch][c.key];
  }

  _setKnob(c, v) {
    if (c.ch < 0) this.mixer[c.key] = v;
    else this.mixer.ch[c.ch][c.key] = v;
  }

  _apply(g, info, t, fresh = false) {
    const c = g.ctl;
    const raw = info.point;
    const pt = fresh ? g.last : { x: g.fx.filter(raw.x, t), y: g.fy.filter(raw.y, t) };
    g.last = pt;
    switch (c.kind) {
      case 'jog':
        this._jog(g, pt, t);
        break;
      case 'tempo':
      case 'fader':
      case 'xfader': {
        // Sliders follow the hand relative to where the cap was grabbed, so a stray or slightly-off grab
        // doesn't make the value jump (a grab far from the cap still moves it by the excess).
        // They follow the PALM's movement, not the pinch point: opening the fingers to let go moves the pinch
        // point (the thumb swings away) but not the palm, so releasing doesn't drag the slider.
        const sl = this._slider(c);
        const len = sl.a1 - sl.a0;
        if (fresh) {
          g.pfx = new OneEuro();
          g.pfy = new OneEuro();
          g.palm0 = { x: g.pfx.filter(info.palm.x, t), y: g.pfy.filter(info.palm.y, t) };
          g.pin0 = pt;
          g.offset = clamp(pt[sl.axis] - (sl.a0 + sl.n * len), -SLIDER_MAX_OFFSET * len, SLIDER_MAX_OFFSET * len);
        }
        const palm = fresh ? g.palm0 : { x: g.pfx.filter(info.palm.x, t), y: g.pfy.filter(info.palm.y, t) };
        const p = g.pin0[sl.axis] + (palm[sl.axis] - g.palm0[sl.axis]);
        sl.set(clamp((p - g.offset - sl.a0) / len, 0, 1));
        break;
      }
      case 'list': {
        // dragging the list scrolls it like a touch screen: the content follows the finger
        g.list.moved += Math.abs(pt.y - g.list.y);
        this._ui.scroll -= (pt.y - g.list.y) / this._browserGeo.rowH;
        g.list.y = pt.y;
        break;
      }
      case 'knob': {
        g.theta += wrapAngle(info.roll - g.rollPrev);
        g.rollPrev = info.roll;
        const f = g.fr.filter(g.theta, t);
        // incremental, so a knob pinned at its end stop reverses as soon as you twist back
        this._setKnob(c, clamp(this._knob(c) + (f - g.fPrev) / this.knobSweep, 0, 1));
        g.fPrev = f;
        break;
      }
      default: // play and the toggles are one-shot presses
    }
  }

  _jog(g, pt, t) {
    const { cx, cy, r, deck } = g.ctl;
    const jog = g.jog;
    const rx = pt.x - cx;
    const ry = pt.y - cy;
    if (Math.hypot(rx, ry) > (r / 1.05) * 0.12) {
      const angle = Math.atan2(ry, rx);
      const dt = Math.max(t - jog.t, 1e-3);
      jog.omega += 0.5 * (wrapAngle(angle - jog.angle) / dt - jog.omega);
      jog.angle = angle;
      this.jogRate[deck] = clamp(jog.omega / NOMINAL_OMEGA, -8, 8);
    }
    jog.t = t;
  }
}
