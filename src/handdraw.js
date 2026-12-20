// Hands drawn as solid silhouettes (palm, tapering fingers, thumb) with a shadow cast on the equipment. The shadow tells
// how far the hand is from the virtual surface: high above it the shadow is faint and displaced down and to the right,
// and as the hand comes down to the surface it tightens and darkens until it sits right under the hand.
const FINGERS = [
  [1, 2, 3, 4], // thumb
  [5, 6, 7, 8],
  [9, 10, 11, 12],
  [13, 14, 15, 16],
  [17, 18, 19, 20],
];
const FINGER_WIDTH = [0.32, 0.27, 0.28, 0.26, 0.22]; // of the palm width, at the knuckle
const TAPER = 0.1; // each finger segment is this much slimmer than the one before it
const PALM = [0, 1, 5, 9, 13, 17];
const FILL = '#1c1e23'; // the hand fills with the same grey as its shadow as it comes down to the equipment
const SHADOW_MAX_CM = 5; // the shadow starts this far in front of the surface (35 cm for a 30 cm surface), faint and displaced
const SHADOW_SHIFT = 0.12; // displacement per cm of height, in palm widths
const RED_DEPTH_CM = 4; // going through the surface the shadow turns red over this many cm (full red at 26 cm for 30)
const SHADOW_DIR = { x: 0.55, y: 0.85 }; // light from the upper left
const FILL_ALPHA = 0.18; // the darkest the inside gets, at the surface: nearly clear, so the equipment under the hand stays visible
const RIM_WIDTH = 0.008; // outline thickness, in palm widths

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

// Shadow from a hand's height above the surface in cm (negative = through it): faint and displaced at the edge of its
// range, dark and right under the hand at the surface, and redder the deeper the hand goes through it (unless `allowRed`
// is off, for a flat hand that is meant to press).
export function shadowFor(heightCm, palm, allowRed = true) {
  const k = Math.min(1, Math.max(0, heightCm) / SHADOW_MAX_CM);
  const red = allowRed ? Math.min(1, Math.max(0, -heightCm) / RED_DEPTH_CM) : 0;
  const mix = (a, b) => Math.round(a + (b - a) * red);
  return {
    dx: SHADOW_DIR.x * k * SHADOW_MAX_CM * SHADOW_SHIFT * palm,
    dy: SHADOW_DIR.y * k * SHADOW_MAX_CM * SHADOW_SHIFT * palm,
    spread: 0.02 + 0.14 * k,
    alpha: 0.64 - 0.42 * k,
    red,
    color: `rgb(${mix(0, 190)},${mix(0, 12)},${mix(0, 12)})`,
  };
}

// One flat-coloured silhouette (no alpha, so overlaps don't show), `grow` pixels fatter than the hand.
function trace(g, p, palm, color, grow) {
  g.lineCap = 'round';
  g.lineJoin = 'round';
  g.fillStyle = color;
  g.strokeStyle = color;
  g.beginPath();
  PALM.forEach((k, i) => (i ? g.lineTo(p[k].x, p[k].y) : g.moveTo(p[k].x, p[k].y)));
  g.closePath();
  g.fill();
  g.lineWidth = palm * 0.2 + grow;
  g.stroke();
  FINGERS.forEach((chain, f) => {
    for (let i = 0; i < chain.length - 1; i++) {
      g.lineWidth = palm * FINGER_WIDTH[f] * (1 - TAPER * i) + grow;
      g.beginPath();
      g.moveTo(p[chain[i]].x, p[chain[i]].y);
      g.lineTo(p[chain[i + 1]].x, p[chain[i + 1]].y);
      g.stroke();
    }
  });
}

export class HandPainter {
  /** @param makeLayer (w, h) => canvas-like with getContext('2d'); null/undefined = draw straight onto the target */
  constructor(makeLayer) {
    this.makeLayer = makeLayer ?? defaultLayer;
    this.layer = null;
  }

  // a scratch canvas the size of the target in device pixels, drawn in the same units as the target
  _layer(w, h, scale) {
    const pw = Math.round(w * scale);
    const ph = Math.round(h * scale);
    if (!this.layer || this.layer.width !== pw || this.layer.height !== ph) {
      this.layer = this.makeLayer(pw, ph);
      this.lg = this.layer?.getContext('2d') ?? null;
    }
    this.lg?.setTransform(scale, 0, 0, scale, 0, 0);
    this.scale = scale;
    return this.lg;
  }

  // Draw `hands` (in screen px: `points`, `cm`, `active`, `zone`) over `g`. All shadows first, then the hands.
  paint(g, hands, { surfaceCm = 30, w, h } = {}) {
    const lg = this._layer(w, h, (g.canvas?.width ?? w) / w);
    const shapes = hands.map((hand) => {
      const p = hand.points;
      const palm = Math.max(10, dist(p[5], p[17]));
      const pad = palm * 1.2;
      const xs = p.map((q) => q.x);
      const ys = p.map((q) => q.y);
      const x0 = Math.max(0, Math.floor(Math.min(...xs) - pad));
      const y0 = Math.max(0, Math.floor(Math.min(...ys) - pad));
      const box = { x: x0, y: y0, w: Math.min(w, Math.ceil(Math.max(...xs) + pad)) - x0, h: Math.min(h, Math.ceil(Math.max(...ys) + pad)) - y0 };
      const height = hand.cm - surfaceCm;
      return { hand, p, palm, box, shadow: shadowFor(height, palm, !hand.flat), closeness: 1 - Math.min(1, Math.max(0, height) / SHADOW_MAX_CM) };
    });
    for (const s of shapes) this._shadow(g, lg, s);
    for (const s of shapes) this._hand(g, lg, s);
  }

  // `alpha` of a silhouette `grow` px fatter than the hand, shifted by (dx, dy), through the scratch layer. `ring`: only
  // the band between the hand and the silhouette `grow` px fatter (an outline).
  _stamp(g, lg, { p, palm, box }, color, grow, alpha, dx, dy, ring = false) {
    if (box.w <= 0 || box.h <= 0) return;
    if (!lg) {
      if (ring) return;
      g.save();
      g.globalAlpha = alpha;
      g.translate(dx, dy);
      trace(g, p, palm, color, grow);
      g.restore();
      return;
    }
    lg.clearRect(box.x, box.y, box.w, box.h);
    trace(lg, p, palm, color, grow);
    if (ring) {
      lg.globalCompositeOperation = 'destination-out';
      trace(lg, p, palm, '#000', 0);
      lg.globalCompositeOperation = 'source-over';
    }
    g.save();
    g.globalAlpha = alpha;
    const k = this.scale;
    g.drawImage(this.layer, box.x * k, box.y * k, box.w * k, box.h * k, box.x + dx, box.y + dy, box.w, box.h);
    g.restore();
  }

  _shadow(g, lg, s) {
    const { dx, dy, spread, alpha, color } = s.shadow;
    // a soft outer halo and a tighter core: the higher the hand, the wider and fainter
    this._stamp(g, lg, s, color, s.palm * spread * 2, alpha * 0.5, dx, dy);
    this._stamp(g, lg, s, color, s.palm * spread * 0.5, alpha, dx, dy);
  }

  // A pale outline always; the inside stays clear while the hand is high and greys in as it comes down to the surface.
  _hand(g, lg, s) {
    const { hand } = s;
    const rim = s.shadow.color; // the shadow's own colour, near or far
    const fill = hand.active ? FILL_ALPHA * s.closeness : 0;
    if (fill > 0.01) this._stamp(g, lg, s, FILL, 0, fill, 0, 0);
    this._stamp(g, lg, s, rim, Math.max(0.8, s.palm * RIM_WIDTH), hand.active ? 0.7 : 0.6, 0, 0, true);
  }
}

function defaultLayer(w, h) {
  if (typeof OffscreenCanvas === 'function') return new OffscreenCanvas(w, h);
  if (typeof document !== 'undefined') {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }
  return null;
}

// The colour of a record's pressure display. BEND: pale green that deepens to vivid green as the hand speeds the record up
// (the forward spin), amber to red as it slows it, yellow while it holds its speed. VINYL: yellow to red with the
// pressure, green once the record is held to the hand.
export function pressureColor({ pressure, nudge = 0, vinyl = false, locked = false }, nudgeMax = 0.08) {
  if (locked) return '#4cff8a';
  if (vinyl) return `hsl(${55 - 55 * pressure}, 95%, 56%)`;
  const k = Math.min(1, Math.abs(nudge) / nudgeMax);
  if (nudge > 0.004) return `hsl(140, ${Math.round(45 + 55 * k)}%, ${Math.round(68 - 20 * k)}%)`;
  if (nudge < -0.004) return `hsl(${Math.round(40 - 40 * k)}, 95%, 58%)`;
  return 'hsl(48, 90%, 62%)';
}
