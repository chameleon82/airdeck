// Pure gesture logic: hand landmarks -> deck + mixer controls. No DOM/audio so it can be unit-tested in node.
import { defaultMixer } from './mixer.js';

export const NOMINAL_OMEGA = (2 * Math.PI * 33.333) / 60; // rad/s of a 33 1/3 RPM platter
export const PITCH_RANGE = 0.08;

// Pinch = thumb tip to index tip distance as a fraction of palm length (wrist to middle knuckle), measured in
// MediaPipe's metric 3D coordinates when available. ~0.1 when touching, ~0.3 for an "OK" gap, 0.6+ open.
export const DEFAULT_PINCH_ON = 0.27; // a pinch starts below this...
const PINCH_HYSTERESIS = 1.45; // ...and ends (after a few frames) above this multiple of it
const DEFAULT_CONFIRM_FRAMES = 2; // frames the pinch must hold before it grabs (filters one-frame glitches)
// The sliders' accuracy (tempo, channel faders, crossfader) follows the hand's distance: at the virtual surface or
// closer the slider follows the hand one-to-one (coarse, quick), and the farther in front of the surface the hand is,
// the less of its movement counts, down to SLIDER_FAR_GAIN at the far edge of the band (fine, calm).
export const SLIDER_FAR_GAIN = 0.1;
export function sliderGain(cm, surfaceCm) {
  const far = Math.min(1, Math.max(0, (cm - surfaceCm) / FAR_OFFSET_CM));
  return SLIDER_FAR_GAIN ** far;
}
const LOST_GRACE_S = 0.4; // a held control waits this long for its hand to be seen again (it never lets go because the model blinked)
// A grab is sticky: once you hold a control it keeps following your hand through wobble in the tracking.
const KNOB_LOST_GRACE_S = 0.6; // knobs survive a longer tracking dropout (twisting the wrist hides fingers)
const RELEASE_FRAMES = 3; // ambiguous "fingers a bit open" frames in a row before a grab lets go...
const HARD_OPEN = 1.35; // ...but a clearly open hand (this multiple of the release threshold) lets go at once
const LOOSE_RATIO = 1.15; // fingers that stay this much looser than the start threshold for LOOSE_FRAMES frames let go too,
const LOOSE_FRAMES = 8; // so relaxing the pinch a little is enough to release, without opening the hand wide
// A loose pinch (the other fingers straight: the thumb and index tips then rest further apart) reads higher than a firm one
// and sits close to the release thresholds, so every grab remembers how tightly it was pinched (its lowest reading) and
// its release thresholds sit that far above it instead of at the fixed values.
const PINCH_START_3D = 1.5; // a new pinch may start on the image gap when the 3D gap is under this multiple of the limit...
const PINCH_START_2D = 0.85; // ...and the image gap, scaled up by this, is under the limit
const GRAB_HEADROOM = 0.22; // lets go when the reading rises this far above the grab's own firm level (if that is above the fixed threshold)
const LOOSE_HEADROOM = 0.07;
const APPLY_HEADROOM = 0.1;
const BASE_CREEP = 0.004; // the remembered firm level rises this much per frame at most, so a slowly loosening pinch is still noticed
const RELEASE_MAX = 0.62;
const APPLY_LIMIT = 1.3; // a held control only follows the hand while the pinch is still this firm (so letting go never moves it)
const HOLD_REACH = [0.6, 1.4]; // a held grab tolerates the hand drifting this far outside the reach limits
// Touching a record is a different gesture from grabbing a control: a FLAT HAND, four fingers extended and held together,
// like a palm laid on a real platter (a two-finger pinch no longer grabs records). Depth is pressure: the hand has to be
// pushed toward the camera past the "surface" (REF_CM, the calibrated comfortable distance) to touch the record at all,
// and pressure grows over the next TOUCH_DEPTH_CM, so only a few centimetres of movement matter, and pushing harder
// does more. What pressure does depends on the deck's mode:
//  - VINYL: a light touch drags the record (more pressure = slower, down to a stop); pressing past LOCK_ON holds it to
//    the hand, so turning the hand scratches (a firm hold, like a hand on the vinyl).
//  - BEND:  the record is never held. The hand's speed around the record, in units of the record's own speed, sets the
//    nudge: resting = full slow-down, half speed = neutral, the record's own speed or more = full speed-up (capped at
//    +-NUDGE_MAX, scaled by pressure). Sweeping clockwise speeds the record up, anticlockwise slows it.
// ONE VIRTUAL SURFACE for the whole device, like the glass of a touch screen, at a locked distance from the camera
// (`surfaceCm`, 30 by default; calibration places it where the user holds a flat hand). Everything works against it:
//  - hovering and aiming happen in FRONT of it (farther from the camera: say 33-36 cm when the surface is at 30);
//  - a CLICK happens when the pointing fingertip passes THROUGH the surface (gets closer than surfaceCm). The fingertip's
//    distance is the hand's distance (from its apparent size) minus how far the index finger has curled toward the camera
//    (the tracker's per-finger depth), so curling just the finger and moving the whole hand both click, and where it
//    clicks is where the finger was aimed before it moved. A real crossing needs the finger to have hovered above the
//    surface for a moment first, and it must come back above before it can click again, as on real glass;
//  - a flat hand pressed past the surface touches a record, and pressure is how far through it goes.
// A ring around the cursor fills over the last APPROACH_CM before the surface. Within LOCK_CM of the surface the button
// under the cursor is locked: the cursor holds still and the click goes to that button, however the finger drifts as it
// curls or comes closer at an angle, until the hand clearly moves away.
// A depth reading from the finger only counts in proportion to how much the finger visibly shortens (CHORD_MIN), so the
// noisy depth estimate cannot click by itself.
export const APPROACH_CM = 3;
const HOVER_MIN_CM = 0.8; // "above the surface" means at least this much farther than it (a dead band avoids flicker)
export const CHORD_MIN = 0.08; // how much the finger must shorten to count fully (calibration learns the user's own)
const PALM_CM = 9.5; // wrist to middle knuckle, to turn normalised depth into centimetres when metric landmarks are missing
const LOCK_CM = 4; // once the fingertip is this close to the surface (or closer) the button under the cursor is locked in...
const LOCK_RELEASE = 0.1; // ...until the hand really moves away from it by this fraction of min(w, h)
const LOCK_RELEASE_COMMITTED = 0.15; // ...but once the finger is within LOCK_COMMIT_CM of the surface (the push has begun: a forward push also slides sideways) it takes a lot more
const LOCK_COMMIT_CM = 2;
const POINT_GRACE_S = 0.3; // a finger that was hovering over a button stays a pointer this long after the pose is lost (a fast push blurs it)
const POINT_EXT_LOOSE = 1.0; // a pointer stays a pointer while the finger curls (its tip no longer has to be far out)
const POKE_BASE_MIN = 0.12;
const POKE_BASE_MAX = 0.32;
const POKE_TRAVEL = 0.06; // ...while the fingertip moves sideways by less than this fraction of min(w, h): a jab, not a swipe
const POKE_REFRACTORY_S = 0.7;
const POINT_EXT = 1.4; // the index finger is extended: its tip this many times farther from the wrist than its knuckle
const POINTER_EASE_S = 0.07; // the cursor slides to its shifted position over about this long
const POINT_MIN_PINCH = 0.55; // ...and the thumb is tucked away: thumb and index tips far apart (this rules out a pinch)
const POINT_CURL = 1.3; // the other three are curled: their tips are closer than this many times their knuckle's distance
export const TOUCH_DEPTH_CM = 4; // pressure goes from 0 at the surface to 1 this far closer to the camera
export const NUDGE_MAX = 0.08; // pitch-bend authority at full pressure (+-8%, like the tempo range)
const TOUCH_ON = 0.06; // pressure at which a touch starts...
const TOUCH_OFF = 0.03; // ...and stops
export const LOCK_ON = 0.45; // vinyl mode: pressure that holds the record to the hand...
const LOCK_OFF = 0.3; // ...and lets it go again
// Fingers count as together when the average gap between neighbouring fingertips is at most this fraction of the palm width
// (measured in the image plane: fingertip depth is the noisiest part of hand tracking). Calibration measures the user's own
// flat hand and sets this limit from it; this is the default until then.
export const DEFAULT_FLAT_ON = 0.55;
const FLAT_RELEASE = 1.3; // ...and they stay together until the gap grows past this multiple of the limit
const FINGER_EXT = 1.4; // a finger is extended when its tip is this many times farther from the wrist than its knuckle
const PAD_MIN_RADIUS = 0.12; // inside this fraction of the record radius the hand's angle is too jumpy to use
const TOUCH_LOST_GRACE_S = 0.12;
export const PLATTER_MODES = ['vinyl', 'bend'];
const AIM_INDEX_WEIGHT = 0.75;
const TOUCH_SETTLE_S = 0.8; // after a hand lets go of a record, its relaxing fingers can't grab a control (they look like a pinch)
const AIM_MEMORY_S = 0.3; // a pinch grabs what the hand was aiming at just before the fingers closed
const OPEN_RATIO = 0.6; // above this the fingers count as open (aiming), below it they are closing
const TRACK_KEEP_S = 0.35; // a hand that drops out of detection this long (a fast move blurs it) is still the same hand when it returns
const TRACK_MATCH = 0.6; // ...if it comes back within this fraction of min(w, h) of where it was
// The screen shows only the central part of the camera frame: `margin` is the fraction of the frame cut from
// each side (the camera watches 1 / (1 - 2 * margin) times the screen's width and height). A hand at the screen's edge is then still well inside what the camera sees, so it isn't clipped.
export const DEFAULT_MARGIN = 0.2;
// Hands work in a band around the virtual surface: farther than FAR_OFFSET_CM behind it turns a hand grey, closer than
// NEAR_OFFSET_CM in front of it turns it red, and out-of-range hands are ignored. Distance is judged from the hand's
// apparent size ("reach": palm size as a fraction of the camera frame height). Calibration records the reach of the hand
// held AT the surface (`refReach`) and the distance of the surface is the locked number `surfaceCm`, so a distance is
// surfaceCm * refReach / reach, in the same centimetres everywhere.
export const DEFAULT_SURFACE_CM = 30;
export const FAR_OFFSET_CM = 8;
export const NEAR_OFFSET_CM = 5;
export const REF_CM = DEFAULT_SURFACE_CM; // the default surface
export const NEAR_CM = REF_CM - NEAR_OFFSET_CM;
export const FAR_CM = REF_CM + FAR_OFFSET_CM;
export const DEFAULT_REF_REACH = (0.345 * 35) / DEFAULT_SURFACE_CM; // reach at the surface for a typical webcam (about 45 deg vertical view) and hand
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
  if ((m = /^mode(\d)$/.exec(id))) return `DECK ${'AB'[m[1]]} VINYL/BEND`;
  if ((m = /^play(\d)$/.exec(id))) return `DECK ${'AB'[m[1]]} START/STOP`;
  if ((m = /^eject(\d)$/.exec(id))) return `DECK ${'AB'[m[1]]} EJECT`;
  if ((m = /^cue(\d)$/.exec(id))) return `DECK ${'AB'[m[1]]} CUE`;
  if ((m = /^time(\d)$/.exec(id))) return `DECK ${'AB'[m[1]]} TIME (remaining / elapsed)`;
  if ((m = /^tempo(\d)$/.exec(id))) return `DECK ${'AB'[m[1]]} TEMPO`;
  if ((m = /^fader(\d)$/.exec(id))) return `CH${+m[1] + 1} FADER`;
  return { xfader: 'CROSSFADER', xfadeSwitch: 'CROSSFADER ON/OFF', curve: 'CURVE', 'm:list': 'TRACK LIST', 'm:up': 'PAGE UP', 'm:down': 'PAGE DOWN', 'm:close': 'CLOSE' }[id] ?? id;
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
    // the keys beside START/STOP: CUE and the mode key on one side, EJECT on the other, all the same size
    const gap = h * 0.012;
    const keyW = Math.min(h * 0.115, ((cx - section.x0) - (section.x1 - section.x0) * 0.04 - h * 0.06 - 2 * gap) / 2);
    const keyY = { y0: h * 0.865 - h * 0.04, y1: h * 0.865 + h * 0.04 };
    const cueX1 = cx - h * 0.06 - gap;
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
      // Pointer shift: while a finger points over this deck (above the button row), the cursor is moved down by this
      // much, so a finger at the height of the record's centre lands on the START/STOP row and the hand barely moves
      // between scratching and clicking. Fingers already low enough (below `limit`) point at what is under them.
      pointer: { shift: h * 0.865 - h * 0.47, limit: h * 0.865 - h * 0.06 - h * 0.05, maxY: h * 0.865 + h * 0.04 },
      // VINYL / BEND mode key, on the other side of START/STOP from EJECT
      mode: { x0: cueX1 - 2 * keyW - gap, x1: cueX1 - keyW - gap, ...keyY },
      // the time readout under the key row: how much of the track is left (or has played); a click switches it
      time: { x0: cx - (section.x1 - section.x0) * 0.17, x1: cx + (section.x1 - section.x0) * 0.17, y0: h * 0.917, y1: h * 0.943 },
      // CUE: stops the deck and returns the track to its cue point (the start), just left of START/STOP
      cue: { x0: cueX1 - keyW, x1: cueX1, ...keyY },
      eject: { x0: cx + h * 0.06 + gap, x1: cx + h * 0.06 + gap + keyW, ...keyY },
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
      // a small round switch right above the crossfader: lit = the crossfader is on
      xfadeSwitch: (() => {
        const c = P(0.5, 0.884);
        const r = Math.min(pw * 0.03, h * 0.0125);
        return { x0: c.x - r, x1: c.x + r, y0: c.y - r, y1: c.y + r, cx: c.x, cy: c.y, r };
      })(),
      curve: rect(0.4, 0.7, 0.6, 0.76),
    },
  };
}

// Flat list of hit-testable controls. Order matters: specific controls first, platters last.
export function buildControls(w, h, modal = false) {
  const L = layout(w, h);
  const c = [];
  // `by` says which gestures can use a control: the pinch drives the continuous controls (tempo, knobs, faders), the
  // pointer (a finger poke) drives the buttons; the track browser and the mixer's two keys take either.
  const BY = { knob: ['pinch'], tempo: ['pinch'], fader: ['pinch'], xfader: ['pinch'], play: ['pointer'], eject: ['pointer'], cue: ['pointer'], time: ['pointer', 'pinch'], mode: ['pointer'], toggle: ['pinch', 'pointer'], mbutton: ['pinch', 'pointer'], list: ['pinch', 'pointer'] };
  const rectCtl = (id, kind, rect, extra) => c.push({ id, kind, rect, by: BY[kind], ...extra });
  if (modal) {
    // while the track browser is open only it reacts: its buttons first, then the list
    for (const [key, rect] of Object.entries(L.browser.buttons)) rectCtl(`m:${key}`, 'mbutton', rect, { key });
    rectCtl('m:list', 'list', L.browser.list, {});
    return c;
  }
  L.mixer.knobs.forEach((k) => c.push({ id: `knob${k.ch}${k.key}`, kind: 'knob', by: BY.knob, cx: k.cx, cy: k.cy, r: k.r * 2, ch: k.ch, key: k.key })); // generous: the nearest knob wins where areas overlap
  L.decks.forEach((d, i) => {
    rectCtl(`play${i}`, 'play', d.play, { deck: i });
    rectCtl(`eject${i}`, 'eject', d.eject, { deck: i });
    rectCtl(`cue${i}`, 'cue', d.cue, { deck: i });
    rectCtl(`time${i}`, 'time', d.time, { deck: i });
    rectCtl(`mode${i}`, 'mode', d.mode, { deck: i });
    rectCtl(`tempo${i}`, 'tempo', d.tempo, { deck: i });
  });
  rectCtl('curve', 'toggle', L.mixer.curve, { key: 'sharp' });
  L.mixer.faders.forEach((rect, ch) => rectCtl(`fader${ch}`, 'fader', rect, { ch }));
  rectCtl('xfader', 'xfader', L.mixer.xfader, {});
  rectCtl('xfadeSwitch', 'toggle', L.mixer.xfadeSwitch, { key: 'xfadeOff' });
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
  // The same gap measured in the image only: it does not suffer from the depth noise of the 3D landmarks (which is what
  // inflates the reading when the hand is rotated), so a held pinch uses the smaller of the two.
  const pinchRatio2d = dist(p[THUMB_TIP], p[INDEX_TIP]) / size;
  const point = {
    x: (p[THUMB_TIP].x + p[INDEX_TIP].x) / 2,
    y: (p[THUMB_TIP].y + p[INDEX_TIP].y) / 2,
  };
  // Where the hand is aiming: exactly at the index fingertip when the finger is pointing; otherwise weighted towards the
  // index tip, which moves less than the thumb while closing a pinch.
  const pointing = pinchRatio >= POINT_MIN_PINCH && isPointing(world ?? p);
  // a looser test that a pointer passes while its finger curls for a click (the tracker keeps the pointer pose through it)
  const pointingLoose = pinchRatio >= POINT_MIN_PINCH * 0.8 && isPointing(world ?? p, POINT_EXT_LOOSE);
  const aim = pointing || pointingLoose
    ? { x: p[INDEX_TIP].x, y: p[INDEX_TIP].y }
    : {
        x: AIM_INDEX_WEIGHT * p[INDEX_TIP].x + (1 - AIM_INDEX_WEIGHT) * p[THUMB_TIP].x,
        y: AIM_INDEX_WEIGHT * p[INDEX_TIP].y + (1 - AIM_INDEX_WEIGHT) * p[THUMB_TIP].y,
      };
  // Palm centre: unlike the thumb-index midpoint it doesn't move when the fingers open, so sliders follow this.
  const palm = { x: 0, y: 0 };
  for (const k of PALM_MCPS) {
    palm.x += p[k].x / PALM_MCPS.length;
    palm.y += p[k].y / PALM_MCPS.length;
  }
  // Where a flat hand touches: between the index and middle fingertips (the pair a DJ presses a record with), even though
  // all four fingers have to be together for the hand to count as flat.
  const pad = { x: (p[8].x + p[12].x) / 2, y: (p[8].y + p[12].y) / 2 };
  // The index finger's flex, for the finger-only click: how long it looks (tip to knuckle, in palm lengths) and how far
  // the tip is closer to the camera than the knuckle (cm; positive = closer). Metric landmarks give the depth directly;
  // otherwise it is estimated from the normalised depth, which shares the image's scale.
  const chord = dist(p[INDEX_TIP], p[5]) / size;
  const crop = 1 / (1 - 2 * margin);
  const tipDepthCm = world ? (world[5].z - world[INDEX_TIP].z) * 100 : (((lm[5].z ?? 0) - (lm[INDEX_TIP].z ?? 0)) * w * crop / size) * PALM_CM;
  return { lm, pinchRatio, pinchRatio2d, point, palm, aim, pad, pointing, pointingLoose, chord, tipDepthCm, tip: p[INDEX_TIP], fingers: fingerShape(world ?? p), roll: palmAngle(p), reach: handReach(p, h, 1 - 2 * margin), points: p };
}

// Are the four fingers extended and held together? `gap` is the largest distance between neighbouring fingertips as a
// fraction of the palm width (about 0.25 for fingers pressed together, 0.6 or more when spread), `extended` is false
// for a fist or curled fingers. Only ratios of distances are used, so it works on image or metric world landmarks.
const FINGER_TIPS = [8, 12, 16, 20];
const FINGER_MCPS = [5, 9, 13, 17];
// The pointer pose: index finger extended, middle, ring and little finger curled. Only ratios of distances, so it works
// on image or metric world landmarks.
export function isPointing(P, extension = POINT_EXT) {
  const d3 = (a, b) => Math.hypot(P[a].x - P[b].x, P[a].y - P[b].y, (P[a].z ?? 0) - (P[b].z ?? 0));
  const extended = d3(8, WRIST) >= extension * d3(5, WRIST);
  const curled = [[12, 9], [16, 13], [20, 17]].every(([tip, mcp]) => d3(tip, WRIST) < POINT_CURL * d3(mcp, WRIST));
  return extended && curled;
}

export function fingerShape(P) {
  const d2 = (a, b) => Math.hypot(P[a].x - P[b].x, P[a].y - P[b].y);
  const d3 = (a, b) => Math.hypot(P[a].x - P[b].x, P[a].y - P[b].y, (P[a].z ?? 0) - (P[b].z ?? 0));
  const width = d2(5, 17) || 1;
  // the AVERAGE gap (one outlying finger, usually the little one, should not decide it), in the image plane
  const gap = (d2(8, 12) + d2(12, 16) + d2(16, 20)) / 3 / width;
  const extended = FINGER_TIPS.every((tip, i) => d3(tip, WRIST) >= FINGER_EXT * d3(FINGER_MCPS[i], WRIST));
  return { gap, extended };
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
export function hitScore(ctl, pt, pad) {
  if (ctl.rect) {
    const { x0, x1, y0, y1 } = ctl.rect;
    const dx = Math.max(x0 - pt.x, 0, pt.x - x1);
    const dy = Math.max(y0 - pt.y, 0, pt.y - y1);
    return Math.hypot(dx, dy) / pad;
  }
  return Math.hypot(pt.x - ctl.cx, pt.y - ctl.cy) / ctl.r;
}

export class GestureMapper {
  constructor({ margin = DEFAULT_MARGIN, pinchOn = DEFAULT_PINCH_ON, confirmFrames = DEFAULT_CONFIRM_FRAMES, refReach = DEFAULT_REF_REACH, flatOn = DEFAULT_FLAT_ON, surfaceCm = DEFAULT_SURFACE_CM } = {}) {
    this.margin = margin;
    this.surfaceCm = surfaceCm;
    this.flatOn = flatOn;
    this.pinchOn = pinchOn;
    this.confirmFrames = confirmFrames;
    this.grabs = []; // { ctl, last, fx, fy, lostSince, anchorY?, anchorVal? }
    this.pitch = [0, 0];
    this.jogRate = [0, 0];
    this.platterMode = ['bend', 'bend']; // per deck: 'vinyl' (hold and scratch) or 'bend' (nudge the speed)
    this._pl = [0, 1].map(() => ({ touching: false, locked: false, trackId: null, angle: null, t: 0, omega: 0, lastContact: -Infinity }));
    this.mixer = defaultMixer();
    this.setReference(refReach);
    this.knobSweep = KNOB_SWEEP;
    this.chordMin = CHORD_MIN;
    this.sideCal = {}; // what calibration measured for the left ('L') and right ('R') hand: { reach, on, flatOn, sweep }
    this.browser = null; // { count, scroll } while the track browser is open: then only it reacts to hands
    this._modal = false;
    this._lockout = new Set(); // hands whose pinch was already held when the browser opened or closed
    this._ui = { scroll: 0, picks: [], presses: [], hoverRow: null };
    this._trackId = 0;
    this.tracks = []; // per-hand smoothed aim point + last open-hand aim
    this._size = '';
    this._controls = [];
  }

  // Per-hand calibration: each hand reads a little differently to the camera (size, pinch, finger gap, wrist twist). Its
  // readings are rescaled so the shared thresholds suit both: a hand whose pinch reads 20% tighter than the shared
  // threshold gets its ratio stretched by 20%, and so on.
  setSides(sides) {
    this.sideCal = sides ?? {};
  }

  _sideScale(side) {
    const c = this.sideCal?.[side];
    if (!c) return null;
    // a hand never reads more than about a third different from the shared values: a wild number means a bad measurement
    const k = (v, lo = 0.75, hi = 1.33) => clamp(v, lo, hi);
    return {
      reach: c.reach ? k(this.refReach / c.reach, 0.7, 1.43) : 1,
      pinch: c.on ? k(this.pinchOn / c.on) : 1,
      flat: c.flatOn ? k(this.flatOn / c.flatOn) : 1,
      roll: c.sweep ? k(this.knobSweep / c.sweep, 0.6, 1.67) : 1,
    };
  }

  // Put the surface where the hand has size `refReach` (calibration), and derive the band around it.
  setReference(refReach) {
    this.refReach = refReach;
    this._band();
  }

  // Lock the surface at `cm` from the camera: the number the whole device works against (it sets the scale of every
  // "few centimetres": the click depth, the pressure range, the band).
  setSurface(cm) {
    this.surfaceCm = cm;
    this._band();
  }

  _band() {
    this.minReach = (this.refReach * this.surfaceCm) / (this.surfaceCm + FAR_OFFSET_CM);
    this.maxReach = (this.refReach * this.surfaceCm) / (this.surfaceCm - NEAR_OFFSET_CM);
  }

  // Distance in cm from a hand's reach, in the locked scale (the calibrated hand is exactly at the surface).
  distanceCm(reach) {
    return (this.surfaceCm * this.refReach) / reach;
  }

  toggleMode(deck) {
    this.platterMode[deck] = this.platterMode[deck] === 'vinyl' ? 'bend' : 'vinyl';
    this._pl[deck] = { ...this._pl[deck], locked: false };
    return this.platterMode[deck];
  }

  get flatOff() {
    return this.flatOn * FLAT_RELEASE;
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
      this._pointerGeo = L.decks.map((d) => ({ x0: d.section.x0, x1: d.section.x1, ...d.pointer }));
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
    const presses = { play: [false, false], eject: [false, false], cue: [false, false], time: [false, false], mode: [false, false] };

    // pokes (the pointer-finger "click"): fire whatever is under the fingertip from before it jabbed forward
    const pokes = this._detectPokes(infos, t, m);
    for (const poke of pokes) {
      const ctl = poke.ctl ?? this._pick({ x: poke.x, y: poke.y }, pad, undefined, 'pointer');
      if (ctl) {
        poke.control = ctl.id;
        this._poke(ctl, poke, presses);
      }
    }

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
        let bestD = m * (g.ctl.kind === 'knob' ? 1.5 : 0.7); // a knob follows the twist only, so it may be picked up again anywhere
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
        if (g.lostSince !== null && g.lostSince !== undefined && g.track === infos[best].track) this._resync(g, info, t); // back after a dropout: carry on from here, no jump
        g.lostSince = null;
        // Once a pinch is held, only this hand's own thumb-index gap decides when it ends, and only a clear, lasting opening
        // does: the smaller of the 3D and the image gap (rotating the hand inflates the 3D one), and never on a single frame
        // (a clearly open one needs a second to confirm it).
        const r = Math.min(info.pinchRatio, info.pinchRatio2d ?? info.pinchRatio);
        g.base = g.base === undefined ? r : Math.min(g.base + BASE_CREEP, r);
        const off = Math.min(RELEASE_MAX, Math.max(this.pinchOff, g.base + GRAB_HEADROOM));
        if (r >= off) {
          g.openFrames = (g.openFrames ?? 0) + 1;
          if ((r >= off * HARD_OPEN && g.openFrames >= 2) || g.openFrames >= RELEASE_FRAMES) {
            used.delete(best); // this hand is free again
            this._released(g, t, `fingers opened (${r.toFixed(2)}, lets go above ${off.toFixed(2)})`);
            return false;
          }
          return true; // ambiguous frame: hold the control where it is, don't act on it
        }
        g.openFrames = 0;
        // fingers relaxed a little but not opened: let go after a short while
        const loose = Math.max(this.pinchOn * LOOSE_RATIO, g.base + LOOSE_HEADROOM);
        g.looseFrames = r >= loose ? (g.looseFrames ?? 0) + 1 : 0;
        if (g.looseFrames >= LOOSE_FRAMES) {
          used.delete(best);
          this._released(g, t, `pinch relaxed (${r.toFixed(2)}, firm is under ${loose.toFixed(2)})`);
          return false;
        }
        // the control only follows the hand while the pinch is firm, so the finger movement of letting go can't move it
        if (r < Math.max(this.pinchOn * APPLY_LIMIT, g.base + APPLY_HEADROOM)) this._apply(g, info, t);
        return true;
      }
      g.lostSince ??= t;
      const keep = t - g.lostSince <= (g.ctl.kind === 'knob' ? KNOB_LOST_GRACE_S : LOST_GRACE_S);
      if (!keep) {
        const own = infos.find((info) => info.track === g.track);
        this._released(g, t, own ? `hand out of range (${own.cm.toFixed(0)} cm)` : 'the camera lost the hand');
      }
      return keep;
    });
    // a pinch on the track list that was let go without moving much is a tap on the track it started on
    for (const g of heldBefore) {
      if (this.grabs.includes(g) || !g.list) continue;
      if (g.list.moved < m * TAP_MOVE && (t - g.list.t0) * 1000 < TAP_MS && g.list.startRow !== null) this._ui.picks.push(g.list.startRow);
    }

    // fresh pinches grab whichever control they land on
    infos.forEach((info, i) => {
      if (used.has(i) || !info.active || info.pinchStart >= this.pinchOn) return;
      const tr = info.track;
      if (this._lockout.has(tr.id)) return; // still holding the pinch that was there when the browser opened or closed
      if (t - (tr.touchT ?? -Infinity) < TOUCH_SETTLE_S) {
        this._lockout.add(tr.id); // a hand just coming off a record: this "pinch" is only the fingers relaxing, ignore it until they open
        return;
      }
      if (tr.pinchFrames < this.confirmFrames) return; // not held long enough yet
      const free = (c) => !this.grabs.some((g) => g.ctl.id === c.id);
      const remembered = t - tr.openT < AIM_MEMORY_S && tr.openArmed && tr.openArmed.by.includes('pinch') && free(tr.openArmed) ? tr.openArmed : null;
      const ctl = remembered ?? this._pick(tr.p, pad, free, 'pinch');
      if (!ctl) return;
      used.add(i);
      const g = { ctl, track: tr, fx: new OneEuro(), fy: new OneEuro(), lostSince: null, base: info.pinchRatio }; // `base`: how tight this pinch is
      const pt = { x: g.fx.filter(info.point.x, t), y: g.fy.filter(info.point.y, t) };
      g.last = pt;
      if (ctl.kind === 'mode') {
        this.toggleMode(ctl.deck);
        presses.mode[ctl.deck] = true;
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
      } else if (ctl.kind === 'cue') {
        presses.cue[ctl.deck] = true;
      } else if (ctl.kind === 'time') {
        presses.time[ctl.deck] = true;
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

    // Records: a flat hand pressed toward the camera (see the constants at the top). Not part of the pinch grabs.
    const touch = this._modal ? this._noTouch(t) : this._platterTouch(infos, t);
    const grabbed = touch.map((x) => x.locked);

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
      pokes: pokes.map(({ x, y, control }) => ({ x, y, control })),
      touch,
      nudge: touch.map((x) => x.nudge),
      drag: touch.map((x) => x.drag),
      mode: [...this.platterMode],
      mixer: this.mixer,
      active: new Set(this.grabs.map((g) => g.ctl.id)),
      hover,
      surfaceCm: this.surfaceCm,
      pinchOn: this.pinchOn,
      pinchOff: this.pinchOff,
      released: this._lastRelease && t - this._lastRelease.t < 4 ? this._lastRelease : null, // why the last grab ended, for the hints
      hands: infos,
    };
  }

  _released(g, t, why) {
    this._lastRelease = { id: g.ctl.id, name: controlName(g.ctl.id), why, t };
  }

  // How far the cursor is moved down for a finger pointing at `p`: over a deck (in its column, above the button row)
  // the cursor goes down by the deck's pointer shift; in the mixer, in the track browser, or already low: not at all.
  _pointerShift(p, pointing) {
    if (!pointing || this._modal) return 0;
    const geo = this._pointerGeo?.find((g) => p.x >= g.x0 && p.x <= g.x1);
    return geo && p.y < geo.limit ? geo.shift : 0;
  }

  // The lowest the shifted cursor may go: the bottom of the button row.
  _shiftCeiling(p) {
    const geo = this._pointerGeo?.find((g) => p.x >= g.x0 && p.x <= g.x1);
    return geo ? geo.maxY : Infinity;
  }

  // Click detection against the virtual surface (see the comment at the top). Returns the clicks that fired this frame:
  // where (the aimed position from just before the finger moved), and for which hand.
  _detectPokes(infos, t, m) {
    const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
    const S = this.surfaceCm;
    const fired = [];
    for (const info of infos) {
      const tr = info.track;
      info.poke = { progress: 0, tipCm: null };
      tr.pokeProgress = 0;
      const prevLock = tr.lock;
      tr.lock = null;
      tr.locked = false;
      const h = tr.hist ?? [];
      // (a hand that was hovering and then went past the "too close" limit in one quick push still counts for the click)
      const pushedTooFar = !info.active && info.zone === 'near' && tr.hoverStart !== undefined;
      if ((!info.active && !pushedTooFar) || !info.pointing || this._lockout.has(tr.id)) {
        tr.hoverStart = undefined;
        continue;
      }
      let base = h.filter((s) => t - s.t >= POKE_BASE_MIN && t - s.t <= POKE_BASE_MAX);
      // at a low frame rate (a phone: 10-15 fps) the window holds only one or two frames: take the newest few that are old
      // enough instead
      if (base.length < 3) base = h.filter((s) => t - s.t >= POKE_BASE_MIN).slice(-3);
      // the pointer must have been up and steady for the whole base window already, not just have appeared
      if (base.length < 2 || h.length < 3 || t - h[0].t < POKE_BASE_MAX) continue;
      // pointing steadily for the whole window up to now, not just this frame
      if (!h.every((s) => s.pointing || t - s.t > POKE_BASE_MAX)) {
        tr.hoverStart = undefined;
        continue;
      }
      // where the fingertip is relative to the surface: the hand's distance, minus how far the finger has curled toward
      // the camera (only counted in proportion to how much the finger visibly shortens, so depth noise cannot click)
      const recent = h.slice(-3);
      const handCm = (S * this.refReach) / median(recent.map((s) => s.reach));
      const chordBase = median(base.map((s) => s.chord));
      const chordDrop = chordBase > 0 ? (chordBase - median(recent.map((s) => s.chord))) / chordBase : 0;
      const curl = Math.max(0, median(recent.map((s) => s.dz)) - median(base.map((s) => s.dz)));
      const tipCm = handCm - clamp(chordDrop / this.chordMin, 0, 1) * curl;
      info.poke.tipCm = tipCm;
      // close to the surface the button under the cursor is locked, until the hand clearly moves away from it
      if (tipCm >= S + LOCK_CM) tr.lockBroken = false;
      else if (!tr.lockBroken) {
        const lock = prevLock ?? (tr.armed ? { ctl: tr.armed, x: tr.p.x, y: tr.p.y } : null);
        const release = tipCm < S + LOCK_COMMIT_CM ? LOCK_RELEASE_COMMITTED : LOCK_RELEASE;
        if (lock && Math.hypot(tr.raw.x - tr.pRaw.x, tr.raw.y - tr.pRaw.y) <= m * release) tr.lock = lock;
        else if (prevLock) tr.lockBroken = true; // the hand moved away: no new lock until the finger has come back out
        tr.locked = !!tr.lock;
      }
      info.poke.progress = clamp((S + APPROACH_CM - tipCm) / APPROACH_CM, 0, 1);
      tr.pokeProgress = info.poke.progress;
      if (tipCm >= S + HOVER_MIN_CM) tr.hoverStart ??= t; // hovering in front of the surface
      if (tipCm >= S) continue; // not through it yet
      const hovered = tr.hoverStart !== undefined && t - tr.hoverStart >= POKE_BASE_MIN;
      tr.hoverStart = undefined; // through the surface: it has to come back out before it can click again
      if (!hovered || t < (tr.pokeReadyAt ?? 0)) continue;
      if (tr.lock) {
        tr.pokeReadyAt = t + POKE_REFRACTORY_S;
        fired.push({ x: tr.lock.x, y: tr.lock.y, ctl: tr.lock.ctl, info });
        continue;
      }
      // a click goes straight through: if the fingertip swept across the screen meanwhile it was a move, not a click
      const anchor = base[Math.floor(base.length / 2)];
      const last = h[h.length - 1];
      if ([...base, last].some((s) => Math.hypot(s.x - anchor.x, s.y - anchor.y) > m * POKE_TRAVEL)) continue;
      tr.pokeReadyAt = t + POKE_REFRACTORY_S;
      fired.push({ x: anchor.x, y: anchor.y, info });
    }
    return fired;
  }

  // What a poke does to the control it landed on (the same as a pinch press for the one-shot keys).
  _poke(ctl, poke, presses) {
    switch (ctl.kind) {
      case 'play':
        presses.play[ctl.deck] = true;
        break;
      case 'eject':
        presses.eject[ctl.deck] = true;
        break;
      case 'cue':
        presses.cue[ctl.deck] = true;
        break;
      case 'time':
        presses.time[ctl.deck] = true;
        break;
      case 'mode':
        this.toggleMode(ctl.deck);
        presses.mode[ctl.deck] = true;
        break;
      case 'toggle':
        this.mixer[ctl.key] = !this.mixer[ctl.key];
        break;
      case 'mbutton':
        this._ui.presses.push(ctl.key);
        break;
      case 'list': {
        const row = rowAt(poke.y, this._browserGeo, this.browser.scroll, this.browser.count);
        if (row !== null) this._ui.picks.push(row);
        break;
      }
      default: // knobs, sliders: not clickable
    }
  }

  // The control each hand is "armed" on (shown as the hover highlight, and what a pinch will grab). It is sticky: an
  // armed control stays armed while the cursor is near it, and only gives way when another is clearly closer, so a
  // wobbling hand doesn't flicker between controls as the fingers close.
  _arm(infos, t, pad) {
    for (const info of infos) {
      const tr = info.track;
      const score = (c) => hitScore(c, tr.p, pad);
      const gesture = info.pointing ? 'pointer' : 'pinch';
      const best = this._pick(tr.p, pad, undefined, gesture);
      const cur = tr.armed && this._controls.find((c) => c.id === tr.armed.id && c.by.includes(gesture));
      let armed = best;
      if (cur && score(cur) <= STICKY_RANGE) armed = !best || best.id === cur.id || score(best) >= ARM_SWITCH * score(cur) ? cur : best;
      if (info.pointing && tr.lock) armed = tr.lock.ctl; // a locked button stays the target
      tr.armed = armed ?? null;
      if (info.pinchRatio > OPEN_RATIO && !info.pointing) tr.openArmed = tr.armed;
    }
  }

  // One line saying what this hand is doing or why nothing is happening (shown next to its cursor).
  _status(info) {
    if (!info.active) return `${info.zone === 'near' ? 'too close' : 'move closer'} (${info.cm.toFixed(0)} cm)`;
    if (info.touchDeck !== undefined) {
      const d = info.touchDeck;
      const nudge = this._pl[d].nudge ?? 0;
      const what =
        this.platterMode[d] === 'vinyl'
          ? this._pl[d].locked
            ? 'holding it: turn your hand to scratch'
            : 'slowing it'
          : nudge > 0.004
            ? `speeding it up ${(nudge * 100).toFixed(1)}%`
            : nudge < -0.004
              ? `slowing it ${(nudge * 100).toFixed(1)}% (sweep clockwise to speed it up)`
              : 'holding its speed';
      return `DECK ${'AB'[d]} ${what} · pressure ${Math.round(info.pressure * 100)}%`;
    }
    // An open hand over a record that is not touching it: say exactly what is missing.
    const over = this._platters.findIndex((pl) => Math.hypot(info.track.pad.x - pl.cx, info.track.pad.y - pl.cy) <= pl.r);
    if (over >= 0 && !info.pointing && info.pinchRatio >= this.pinchOn && !this.grabs.some((g) => g.track === info.track)) {
      const deck = `DECK ${'AB'[over]}`;
      const f = info.fingers;
      if (!f.extended) return `${deck}: straighten your four fingers (they look curled)`;
      if (!info.flat) return `${deck}: put your four fingers together (gap ${f.gap.toFixed(2)}, needs under ${this.flatOn.toFixed(2)})`;
      const cmBehind = this.distanceCm(info.track.reach) - (this.surfaceCm - TOUCH_ON * TOUCH_DEPTH_CM);
      return `${deck}: fingers together ✓ · push ${Math.max(0, cmBehind).toFixed(1)} cm closer to the camera to touch`;
    }
    if (info.pointing && !this.grabs.some((g) => g.track === info.track)) {
      const name = info.track.armed ? controlName(info.track.armed.id) : null;
      const depth = Math.round((info.poke?.progress ?? 0) * 100);
      return name ? `pointing at ${name} · poke toward the camera to click${depth > 5 ? ` (${depth}%)` : ''}` : 'pointing: aim at a key or a track, then poke toward the camera';
    }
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
    // Match hands to tracks by the closest pairs first (not hand by hand in detector order), so two hands that come close
    // together can't swap identities and hand a grab to the other, open, hand.
    const pairs = [];
    infos.forEach((info, i) => free.forEach((tr, k) => pairs.push({ i, k, d: dist(tr.raw, info.aim) })));
    pairs.sort((a, b) => a.d - b.d);
    const matched = new Map();
    const taken = new Set();
    for (const { i, k, d } of pairs) {
      if (d >= m * TRACK_MATCH || matched.has(i) || taken.has(k)) continue;
      matched.set(i, free[k]);
      taken.add(k);
    }
    infos.forEach((info, i) => {
      const tr = matched.get(i) ?? { id: ++this._trackId, fx: new OneEuro(1.5, 0.01), fy: new OneEuro(1.5, 0.01), px: new OneEuro(2, 0.02), py: new OneEuro(2, 0.02), openT: -Infinity };
      // which hand: by which half of the screen it is in (with a margin, so a hand near the middle doesn't flip)
      const mid = (this._size ? Number(this._size.split('x')[0]) : 0) / 2;
      const margin = mid * 0.08;
      tr.side = tr.side === 'L' ? (info.aim.x > mid + margin ? 'R' : 'L') : tr.side === 'R' ? (info.aim.x < mid - margin ? 'L' : 'R') : info.aim.x < mid ? 'L' : 'R';
      info.side = tr.side;
      info.pinchRaw = info.pinchRatio;
      const k = this._sideScale(tr.side);
      if (k) {
        info.pinchRatio *= k.pinch;
        info.pinchRatio2d *= k.pinch;
        info.reach *= k.reach;
        info.fingers = { ...info.fingers, gap: info.fingers.gap * k.flat };
      }
      info.rollScale = k?.roll ?? 1;
      // The reading a NEW pinch is judged by: the 3D gap, or (when that is only a little over the limit, as it is when the
      // hand is rotated and the depth is off) the image gap if that clearly says the fingers touch.
      info.pinchStart = info.pinchRatio < this.pinchOn * PINCH_START_3D ? Math.min(info.pinchRatio, info.pinchRatio2d / PINCH_START_2D) : info.pinchRatio;
      tr.raw = info.aim;
      const dtPrev = tr.seen === undefined ? 0 : t - tr.seen;
      // a pointer stays a pointer while its finger curls for a click
      if (info.pointing || info.pointingLoose) tr.pointSeen = t;
      // ...and, while it was hovering over a button, for a moment after the pose is lost, as a fast push blurs the finger:
      // otherwise the click it was about to make is missed
      const stillAiming = tr.hoverStart !== undefined && t - (tr.pointSeen ?? -Infinity) < POINT_GRACE_S && info.pinchStart >= this.pinchOn;
      tr.pointing = info.pointing || (!!tr.pointing && info.pointingLoose) || stillAiming;
      info.pointing = tr.pointing;
      // while a button is locked for the click the cursor holds still on it
      if (!(tr.pointing && tr.locked && tr.pRaw)) {
        tr.pRaw = { x: tr.fx.filter(info.aim.x, t), y: tr.fy.filter(info.aim.y, t) }; // where the hand points, smoothed
      }
      // The cursor is that point, moved down onto the button row while a finger points over a deck (it eases there, so
      // you see it slide down when you change from a flat hand to a pointer).
      const targetShift = this._pointerShift(tr.pRaw, info.pointing);
      tr.shift = (tr.shift ?? 0) + (targetShift - (tr.shift ?? 0)) * (1 - Math.exp(-dtPrev / POINTER_EASE_S));
      info.cursorShift = tr.shift;
      tr.p = tr.shift === 0 ? tr.pRaw : { x: tr.pRaw.x, y: Math.min(tr.pRaw.y + tr.shift, this._shiftCeiling(tr.pRaw)) };
      tr.pad = { x: tr.px.filter(info.pad.x, t), y: tr.py.filter(info.pad.y, t) }; // where a flat hand touches
      tr.wasPinching = tr.isPinching ?? false; // as of the previous frame
      tr.isPinching = info.pinchRatio < this.pinchOff;
      tr.pinchFrames = info.pinchStart < this.pinchOn ? (tr.pinchFrames ?? 0) + 1 : 0;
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
      // Four fingers together and extended (a flat hand), with hysteresis so a slightly loose hand doesn't flicker.
      tr.flat = info.fingers.extended && info.fingers.gap <= (tr.flat ? this.flatOff : this.flatOn);
      // A flat hand only means something over a record (there is nothing to scratch anywhere else), and never while the
      // thumb and index are pinching: a pinch with the other fingers straight must not be taken for a flat hand.
      const overRecord = (this._platters ?? []).some((pl) => Math.hypot(tr.pad.x - pl.cx, tr.pad.y - pl.cy) <= pl.r * 1.15);
      info.flat = tr.flat && overRecord && info.pinchRatio >= this.pinchOff;
      // Pressure: how far past the "surface" (the calibrated comfortable distance) the hand is pushed toward the camera.
      const cmFromSurface = this.surfaceCm - this.distanceCm(tr.reach); // positive when through the surface
      tr.pressure = clamp(cmFromSurface / TOUCH_DEPTH_CM, 0, 1);
      info.pressure = tr.pressure;
      // a short history of the pointer (the cursor, after the shift), for detecting pokes
      (tr.hist ??= []).push({ t, reach: info.reach, pointing: info.pointing, chord: info.chord, dz: info.tipDepthCm, x: tr.p.x, y: tr.p.y });
      while (tr.hist.length && t - tr.hist[0].t > 0.6) tr.hist.shift();
      info.cm = this.distanceCm(tr.reach);
      tr.seen = t;
      info.track = tr;
      next.push(tr);
    });
    this.tracks = next.concat(free.filter((_, k) => !taken.has(k)));
  }

  // The nearest control whose hit area contains `pt`.
  // The nearest control under `pt` that this gesture ('pinch' or 'pointer') may use.
  _pick(pt, pad, accept = () => true, gesture = null) {
    let best = null;
    let bestScore = 1;
    for (const c of this._controls) {
      if (!accept(c) || (gesture && !c.by.includes(gesture))) continue;
      if (c.id === 'xfader' && this.mixer.xfadeOff) continue; // switched off: it can't be grabbed
      const s = hitScore(c, pt, pad);
      if (s < bestScore) {
        bestScore = s;
        best = c;
      }
    }
    return best;
  }

  // Both records, nothing touching (the track browser is open, or no hands).
  _noTouch() {
    this.jogRate = [0, 0];
    this._pl.forEach((st) => Object.assign(st, { touching: false, locked: false, trackId: null, angle: null, omega: 0 }));
    return [0, 1].map((d) => ({ contact: false, pressure: 0, locked: false, mode: this.platterMode[d], drag: 0, nudge: 0, point: null }));
  }

  // A flat hand laid on a record. The hand whose finger pad is over the record and pressed hardest wins. What the
  // pressure does depends on the deck's mode (see the constants at the top). Recomputed every frame, so lifting the
  // hand lets go at once (after a very short grace, so one lost frame does not drop a held record).
  _platterTouch(infos, t) {
    return this._platters.map((pl, d) => {
      const st = this._pl[d];
      const mode = this.platterMode[d];
      const out = { contact: false, pressure: 0, locked: false, mode, drag: 0, nudge: 0, point: null };
      let best = null;
      for (const info of infos) {
        if (!info.active || !info.flat) continue;
        if (info.pinchRatio < this.pinchOff || this.grabs.some((g) => g.track === info.track)) continue; // a pinching hand is holding a control, not touching the record
        const tr = info.track;
        info.flatOver = info.flatOver ?? (Math.hypot(tr.pad.x - pl.cx, tr.pad.y - pl.cy) <= pl.r ? d : undefined);
        if (Math.hypot(tr.pad.x - pl.cx, tr.pad.y - pl.cy) > pl.r) continue; // the pad is not on this record
        const sameHand = st.touching && st.trackId === tr.id;
        if (tr.pressure <= (sameHand ? TOUCH_OFF : TOUCH_ON)) continue; // hovering above the surface
        if (!best || tr.pressure > best.track.pressure) best = info;
      }

      if (!best) {
        // lost contact: a held record survives a single dropped frame, nothing else does
        if (st.locked && t - st.lastContact < TOUCH_LOST_GRACE_S) {
          out.locked = true;
          out.contact = true;
          out.pressure = LOCK_OFF;
          return out;
        }
        Object.assign(st, { touching: false, locked: false, trackId: null, angle: null, omega: 0, nudge: 0 });
        this.jogRate[d] = 0;
        return out;
      }

      const tr = best.track;
      best.touchDeck = d;
      tr.touchT = t;
      const p = tr.pressure;
      // the hand's angular speed around the record's centre (clockwise positive, in units of the platter's own speed)
      const dx = tr.pad.x - pl.cx;
      const dy = tr.pad.y - pl.cy;
      if (st.trackId !== tr.id || st.angle === null) {
        st.angle = Math.atan2(dy, dx);
        st.omega = 0;
      } else {
        const angle = Math.atan2(dy, dx);
        const dt = Math.max(t - st.t, 1e-3);
        const inst = Math.hypot(dx, dy) > pl.r * PAD_MIN_RADIUS ? wrapAngle(angle - st.angle) / dt : 0;
        st.omega += 0.4 * (inst - st.omega);
        st.angle = angle;
      }
      st.t = t;
      st.touching = true;
      st.trackId = tr.id;
      st.lastContact = t;
      const handRate = st.omega / NOMINAL_OMEGA;

      out.contact = true;
      out.pressure = p;
      out.point = tr.pad;
      if (mode === 'vinyl') {
        st.locked = st.locked ? p > LOCK_OFF : p >= LOCK_ON;
        if (st.locked) {
          out.locked = true;
          this.jogRate[d] = clamp(handRate, -8, 8); // the record turns exactly as the hand does
        } else {
          const x = clamp(p / LOCK_ON, 0, 1);
          out.drag = x * x * (3 - 2 * x); // a light touch slows the record, more pressure slows it more
          this.jogRate[d] = 0;
        }
      } else {
        st.locked = false;
        this.jogRate[d] = 0;
        out.nudge = p * clamp(2 * handRate - 1, -1, 1) * NUDGE_MAX; // rest -> -8%, half the record's speed -> 0, its speed or more -> +8%
        st.nudge = out.nudge;
      }
      return out;
    });
  }

  // After a grab re-binds to a hand it lost, restart its reference points at the hand's current pose so the
  // control carries on from where it was instead of jumping by whatever the hand did during the dropout.
  _resync(g, info, t) {
    g.fx.reset();
    g.fy.reset();
    g.last = { x: g.fx.filter(info.point.x, t), y: g.fy.filter(info.point.y, t) };
    if (g.ctl.kind === 'knob') {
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
      case 'tempo':
      case 'fader':
      case 'xfader': {
        // Sliders follow the hand relative to where it grabbed them: the grab itself never moves the value, wherever the
        // pinch lands (a volume must not jump the moment you pinch it), only the hand's movement afterwards does.
        // They follow the PALM's movement, not the pinch point: opening the fingers to let go moves the pinch
        // point (the thumb swings away) but not the palm, so releasing doesn't drag the slider.
        const sl = this._slider(c);
        const len = sl.a1 - sl.a0;
        if (fresh) {
          g.pfx = new OneEuro();
          g.pfy = new OneEuro();
          g.palm0 = { x: g.pfx.filter(info.palm.x, t), y: g.pfy.filter(info.palm.y, t) };
          g.n0 = sl.n; // where the slider is when it is grabbed
        }
        const palm = fresh ? g.palm0 : { x: g.pfx.filter(info.palm.x, t), y: g.pfy.filter(info.palm.y, t) };
        // every slider (tempo, channel faders, crossfader) counts the hand's movement in proportion to its distance: finer the
        // farther from the camera, one-to-one at the surface or closer
        if (fresh) {
          g.accum = 0;
          g.prevP = palm[sl.axis];
        } else {
          g.accum += (palm[sl.axis] - g.prevP) * sliderGain(info.cm, this.surfaceCm);
          g.prevP = palm[sl.axis];
        }
        sl.set(clamp(g.n0 + g.accum / len, 0, 1));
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
        g.theta += wrapAngle(info.roll - g.rollPrev) * (info.rollScale ?? 1);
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
}
