// Skeuomorphic hardware look for the decks and mixer, drawn with plain Canvas 2D.
//  - drawBackground(): static art (chassis, panel, scales, slots, labels). Rendered once per resize.
//  - draw*(): dynamic parts (knob caps, fader caps, LEDs, buttons) drawn every frame on top.
// Only the CanvasRenderingContext2D API is used, so it also renders in node for visual checks.

const TAU = Math.PI * 2;
const GLOW = { active: '#4cff8a', hover: '#ffd34c' };

const rr = (g, x, y, w, h, r) => {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
};
const circ = (g, x, y, r) => {
  g.beginPath();
  g.arc(x, y, r, 0, TAU);
};
const lin = (g, x0, y0, x1, y1, stops) => {
  const gr = g.createLinearGradient(x0, y0, x1, y1);
  for (const [o, c] of stops) gr.addColorStop(o, c);
  return gr;
};
const rad = (g, x0, y0, r0, x1, y1, r1, stops) => {
  const gr = g.createRadialGradient(x0, y0, r0, x1, y1, r1);
  for (const [o, c] of stops) gr.addColorStop(o, c);
  return gr;
};
const line = (g, x0, y0, x1, y1) => {
  g.beginPath();
  g.moveTo(x0, y0);
  g.lineTo(x1, y1);
  g.stroke();
};
const text = (g, str, x, y, px, { color = 'rgba(232,234,238,0.82)', align = 'center', weight = '600', spacing = 0.6 } = {}) => {
  g.font = `${weight} ${px}px "Helvetica Neue", Helvetica, Arial, sans-serif`;
  g.fillStyle = color;
  g.textAlign = align;
  g.textBaseline = 'middle';
  if ('letterSpacing' in g) g.letterSpacing = `${spacing}px`;
  g.fillText(str, x, y);
  if ('letterSpacing' in g) g.letterSpacing = '0px';
};
// knob angle for a 0..1 value: -135deg .. +135deg measured from straight down, canvas radians
export const knobAngle = (v) => Math.PI * 0.75 + v * Math.PI * 1.5;

// Blurred shadows are the most expensive thing drawn every frame; a phone's CPU-rasterised canvas spends tens of
// milliseconds on them. In "lite" mode the animated parts skip them (the static artwork keeps its shadows: it is
// drawn once per resize).
let lite = false;
export function setLite(on) {
  lite = on;
}
export const isLite = () => lite;
function shadow(g, color, blur, offsetY = 0) {
  if (lite) return;
  g.shadowColor = color;
  g.shadowBlur = blur;
  g.shadowOffsetY = offsetY;
}

function glow(g, kind, drawPath) {
  if (!kind) return;
  g.save();
  g.strokeStyle = GLOW[kind];
  if (lite) {
    // no blur: a wide faint stroke under a crisp one reads as a glow
    g.globalAlpha = 0.3;
    g.lineWidth = 7;
    drawPath();
    g.stroke();
    g.globalAlpha = 1;
  } else {
    shadow(g, GLOW[kind], 12);
  }
  g.lineWidth = 2.5;
  drawPath();
  g.stroke();
  g.restore();
}

function screw(g, x, y, r) {
  circ(g, x, y, r);
  g.fillStyle = rad(g, x - r * 0.3, y - r * 0.3, r * 0.1, x, y, r, [[0, '#9a9ea5'], [0.6, '#4b4e55'], [1, '#2a2c31']]);
  g.fill();
  g.strokeStyle = 'rgba(0,0,0,0.7)';
  g.lineWidth = Math.max(1, r * 0.22);
  const a = ((x * 7 + y * 3) % 6) / 6 * Math.PI;
  line(g, x - Math.cos(a) * r * 0.65, y - Math.sin(a) * r * 0.65, x + Math.cos(a) * r * 0.65, y + Math.sin(a) * r * 0.65);
}

function panelBody(g, x, y, w, h, radius, u) {
  g.save();
  g.shadowColor = 'rgba(0,0,0,0.65)';
  g.shadowBlur = 20 * u;
  g.shadowOffsetY = 6 * u;
  rr(g, x, y, w, h, radius);
  g.fillStyle = lin(g, x, y, x, y + h, [[0, '#2d2f35'], [0.5, '#202126'], [1, '#141518']]);
  g.fill();
  g.restore();

  // brushed-metal grain (deterministic, so it does not shimmer between resizes)
  g.save();
  rr(g, x, y, w, h, radius);
  g.clip();
  for (let yy = y, i = 0; yy < y + h; yy += 2 * u, i++) {
    g.fillStyle = `rgba(255,255,255,${0.008 + 0.022 * (((i * 7919) % 17) / 17)})`;
    g.fillRect(x, yy, w, Math.max(1, u));
  }
  g.restore();

  rr(g, x, y, w, h, radius);
  g.strokeStyle = '#050506';
  g.lineWidth = 2 * u;
  g.stroke();
  rr(g, x + 1.5 * u, y + 1.5 * u, w - 3 * u, h - 3 * u, radius - 1.5 * u);
  g.strokeStyle = 'rgba(255,255,255,0.08)';
  g.lineWidth = 1;
  g.stroke();

  const m = 15 * u;
  for (const [sx, sy] of [[x + m, y + m], [x + w - m, y + m], [x + m, y + h - m], [x + w - m, y + h - m]]) screw(g, sx, sy, 4.5 * u);
}

// horizontal slot with graduations above and below
function hSlot(g, x0, x1, yc, u, { ticks = 10, major = 5, tickGap = 10 * u, tickLen = 5 * u } = {}) {
  rr(g, x0, yc - 3 * u, x1 - x0, 6 * u, 3 * u);
  g.fillStyle = '#030304';
  g.fill();
  g.strokeStyle = 'rgba(0,0,0,0.9)';
  g.lineWidth = 1;
  g.stroke();
  line(g, x0 + 2 * u, yc + 3.5 * u, x1 - 2 * u, yc + 3.5 * u); // lower lip highlight
  g.strokeStyle = 'rgba(255,255,255,0.06)';
  line(g, x0 + 2 * u, yc + 3.5 * u, x1 - 2 * u, yc + 3.5 * u);
  for (let i = 0; i <= ticks; i++) {
    const x = x0 + ((x1 - x0) * i) / ticks;
    const big = i % major === 0;
    g.strokeStyle = big ? 'rgba(255,255,255,0.8)' : 'rgba(255,255,255,0.4)';
    g.lineWidth = big ? 1.6 * u : 1 * u;
    const len = big ? tickLen * 1.6 : tickLen;
    line(g, x, yc - tickGap - len, x, yc - tickGap);
    line(g, x, yc + tickGap, x, yc + tickGap + len);
  }
}

function vSlot(g, xc, y0, y1, u, { ticks = 10, major = 5, tickGap = 21 * u, tickLen = 5 * u } = {}) {
  rr(g, xc - 3 * u, y0, 6 * u, y1 - y0, 3 * u);
  g.fillStyle = '#030304';
  g.fill();
  g.strokeStyle = 'rgba(0,0,0,0.9)';
  g.lineWidth = 1;
  g.stroke();
  for (let i = 0; i <= ticks; i++) {
    const y = y0 + ((y1 - y0) * i) / ticks;
    const big = i % major === 0;
    g.strokeStyle = big ? 'rgba(255,255,255,0.8)' : 'rgba(255,255,255,0.4)';
    g.lineWidth = big ? 1.6 * u : 1 * u;
    const len = big ? tickLen * 1.6 : tickLen;
    line(g, xc - tickGap - len, y, xc - tickGap, y);
    line(g, xc + tickGap, y, xc + tickGap + len, y);
  }
}

export function drawBackground(g, w, h, L) {
  const u = h / 720;
  g.clearRect(0, 0, w, h);
  const c = L.chassis;
  panelBody(g, c.x0, c.y0, c.x1 - c.x0, c.y1 - c.y0, 18 * u, u); // one chassis for the whole device
  L.decks.forEach((d) => deckSection(g, d, u));
  mixerPanel(g, L, u);
}

function deckSection(g, d, u) {
  const { cx, cy, r } = d.platter;

  // soft shadow, chrome ring and dark well under the platter
  circ(g, cx, cy + r * 0.04, r * 1.22);
  g.fillStyle = rad(g, cx, cy, r * 0.98, cx, cy, r * 1.22, [[0, 'rgba(0,0,0,0.55)'], [1, 'rgba(0,0,0,0)']]);
  g.fill();
  circ(g, cx, cy, r * 1.1);
  g.fillStyle = lin(g, cx - r, cy - r, cx + r, cy + r, [[0, '#d4d8dd'], [0.35, '#6e737a'], [0.55, '#e4e7ea'], [1, '#4b4f55']]);
  g.fill();
  circ(g, cx, cy, r * 1.045);
  g.fillStyle = '#040405';
  g.fill();

  // tempo plate with slot, graduations and range labels
  const t = d.tempo;
  const yc = (t.y0 + t.y1) / 2;
  rr(g, t.x0 - 12 * u, t.y0 - 8 * u, t.x1 - t.x0 + 24 * u, t.y1 - t.y0 + 16 * u, 8 * u);
  g.fillStyle = 'rgba(0,0,0,0.38)';
  g.fill();
  g.strokeStyle = 'rgba(255,255,255,0.07)';
  g.lineWidth = 1;
  g.stroke();
  hSlot(g, t.x0, t.x1, yc, u, { ticks: 16, major: 8, tickGap: 9 * u, tickLen: 3.5 * u });
  const mx = (t.x0 + t.x1) / 2;
  g.strokeStyle = '#ff8a3d';
  g.lineWidth = 2 * u;
  line(g, mx, yc - 9 * u - 7 * u, mx, yc - 9 * u); // centre detent
  text(g, '−8', t.x0, t.y0 - 2 * u, 9 * u, { color: 'rgba(255,255,255,0.55)' });
  text(g, '+8', t.x1, t.y0 - 2 * u, 9 * u, { color: 'rgba(255,255,255,0.55)' });
  text(g, 'TEMPO', mx, t.y0 - 2 * u, 9.5 * u, { color: 'rgba(255,255,255,0.75)', spacing: 1.5 });

  // START/STOP well + label
  const p = d.play;
  const pcx = (p.x0 + p.x1) / 2;
  const pcy = (p.y0 + p.y1) / 2;
  const half = (p.x1 - p.x0) / 2;
  circ(g, pcx, pcy, half * 0.98);
  g.fillStyle = rad(g, pcx, pcy, half * 0.5, pcx, pcy, half, [[0, '#0b0c0e'], [1, '#050506']]);
  g.fill();
  g.strokeStyle = 'rgba(255,255,255,0.09)';
  g.lineWidth = 1.5 * u;
  g.stroke();
  text(g, 'START / STOP', pcx, p.y1 + 9 * u, 9 * u, { spacing: 1.2, color: 'rgba(255,255,255,0.7)' });
}

// The mixer is a face plate set into the chassis between the two decks: a slightly darker inset with a groove
// (seam) on each side, so the three sections read as one device.
function mixerPanel(g, L, u) {
  const M = L.mixer;
  const c = L.chassis;
  const p = M.panel;
  const pw = p.x1 - p.x0;
  const ph = p.y1 - p.y0;
  const X = (f) => p.x0 + f * pw;
  const Y = (f) => p.y0 + f * ph;

  const plate = { x0: p.x0, x1: p.x1, y0: c.y0 + 6 * u, y1: c.y1 - 6 * u };
  g.save();
  rr(g, plate.x0, plate.y0, plate.x1 - plate.x0, plate.y1 - plate.y0, 12 * u);
  g.fillStyle = lin(g, 0, plate.y0, 0, plate.y1, [[0, '#1b1c20'], [1, '#101113']]);
  g.fill();
  g.clip();
  for (let yy = plate.y0, i = 0; yy < plate.y1; yy += 2 * u, i++) {
    g.fillStyle = `rgba(255,255,255,${0.006 + 0.014 * (((i * 6151) % 13) / 13)})`;
    g.fillRect(plate.x0, yy, plate.x1 - plate.x0, Math.max(1, u));
  }
  g.restore();
  // seams: a dark groove with a light lip, top to bottom, either side of the plate
  for (const x of [plate.x0, plate.x1]) {
    g.strokeStyle = 'rgba(0,0,0,0.85)';
    g.lineWidth = 3 * u;
    line(g, x, c.y0 + 4 * u, x, c.y1 - 4 * u);
    g.strokeStyle = 'rgba(255,255,255,0.1)';
    g.lineWidth = 1;
    line(g, x + (x === plate.x0 ? 2 : -2) * u, c.y0 + 4 * u, x + (x === plate.x0 ? 2 : -2) * u, c.y1 - 4 * u);
  }
  for (const [sx, sy] of [[plate.x0 + 12 * u, plate.y0 + 12 * u], [plate.x1 - 12 * u, plate.y0 + 12 * u], [plate.x0 + 12 * u, plate.y1 - 12 * u], [plate.x1 - 12 * u, plate.y1 - 12 * u]]) screw(g, sx, sy, 4 * u);

  // section dividers and the sound-colour band
  g.strokeStyle = 'rgba(255,255,255,0.13)';
  g.lineWidth = 1.2 * u;
  rr(g, X(0.03), Y(0.48), pw * 0.94, ph * 0.1, 6 * u);
  g.fillStyle = 'rgba(255,255,255,0.045)';
  g.fill();
  text(g, 'SOUND COLOR', X(0.5), Y(0.51), 7.5 * u, { color: 'rgba(255,255,255,0.6)', spacing: 1 });
  text(g, 'FILTER', X(0.5), Y(0.55), 7.5 * u, { color: 'rgba(255,255,255,0.6)', spacing: 1.5 });

  // knob scales and labels
  for (const k of M.knobs) {
    for (let i = 0; i <= 10; i++) {
      const a = knobAngle(i / 10);
      const big = i === 0 || i === 5 || i === 10;
      g.strokeStyle = i === 5 ? 'rgba(255,170,60,0.95)' : big ? 'rgba(255,255,255,0.8)' : 'rgba(255,255,255,0.4)';
      g.lineWidth = (big ? 1.8 : 1.1) * u;
      const r0 = k.r * 1.3;
      const r1 = k.r * (big ? 1.62 : 1.48);
      line(g, k.cx + Math.cos(a) * r0, k.cy + Math.sin(a) * r0, k.cx + Math.cos(a) * r1, k.cy + Math.sin(a) * r1);
    }
    text(g, k.key.toUpperCase(), k.cx, k.cy - k.r * 2.05, 9.5 * u, { spacing: 1.2 });
  }

  // level meter housing
  const m = M.meter;
  rr(g, m.x0 - 5 * u, m.y0 - 5 * u, m.x1 - m.x0 + 10 * u, m.y1 - m.y0 + 24 * u, 6 * u);
  g.fillStyle = '#04060a';
  g.fill();
  g.strokeStyle = 'rgba(255,255,255,0.14)';
  g.lineWidth = 1.2 * u;
  g.stroke();
  const mw = m.x1 - m.x0;
  [['1', 0.16], ['M', 0.5], ['2', 0.84]].forEach(([label, f]) => text(g, label, m.x0 + mw * f, m.y1 + 10 * u, 8 * u, { color: 'rgba(255,255,255,0.65)', spacing: 0.3 }));

  // channel faders
  M.faders.forEach((f, ch) => {
    const xc = (f.x0 + f.x1) / 2;
    vSlot(g, xc, f.y0, f.y1, u, { tickGap: (f.x1 - f.x0) / 2 + 3 * u });
    text(g, String(ch + 1), xc, f.y0 - 17 * u, 22 * u, { weight: '700', color: 'rgba(255,255,255,0.88)' });
  });

  // curve / reverse key wells
  for (const b of [M.curve, M.reverse]) {
    rr(g, b.x0 - 4 * u, b.y0 - 4 * u, b.x1 - b.x0 + 8 * u, b.y1 - b.y0 + 8 * u, 7 * u);
    g.fillStyle = 'rgba(0,0,0,0.5)';
    g.fill();
  }
  text(g, 'CROSS F. CURVE', X(0.5), M.curve.y0 - 11 * u, 6.8 * u, { color: 'rgba(255,255,255,0.6)', spacing: 0.4 });
  text(g, 'CROSS F. DIRECTION', X(0.5), M.reverse.y0 - 11 * u, 6.8 * u, { color: 'rgba(255,255,255,0.6)', spacing: 0.4 });

  // crossfader
  const x = M.xfader;
  const yc = (x.y0 + x.y1) / 2;
  hSlot(g, x.x0, x.x1, yc, u, { ticks: 10, major: 5, tickGap: (x.y1 - x.y0) / 2 + 2 * u, tickLen: 4 * u });
  text(g, 'A', x.x0 - 16 * u, yc, 13 * u, { weight: '700' });
  text(g, 'B', x.x1 + 16 * u, yc, 13 * u, { weight: '700' });
  text(g, 'AIRDECK', X(0.5), Y(0.868), 12 * u, { weight: '800', color: 'rgba(255,255,255,0.8)', spacing: 2 });
}

// ---------------------------------------------------------------- dynamic parts

// Rotary knob. `style`: 'silver' (trim), 'dark' (EQ), 'color' (filter, blue indicator).
export function drawKnob(g, k, value, { style = 'dark', highlight = null } = {}) {
  const { cx, cy, r } = k;
  const a = knobAngle(value);

  // contact shadow
  circ(g, cx + r * 0.08, cy + r * 0.2, r * 1.32);
  g.fillStyle = rad(g, cx, cy, r * 0.9, cx, cy, r * 1.32, [[0, 'rgba(0,0,0,0.6)'], [1, 'rgba(0,0,0,0)']]);
  g.fill();

  // knurled skirt (turns with the knob)
  g.save();
  g.translate(cx, cy);
  g.rotate(a);
  circ(g, 0, 0, r * 1.12);
  g.fillStyle = lin(g, -r, -r, r, r, [[0, '#4a4d54'], [0.5, '#1a1b1f'], [1, '#08080a']]);
  g.fill();
  for (let i = 0; i < 36; i++) {
    const t = (i / 36) * TAU;
    g.strokeStyle = i % 2 ? 'rgba(255,255,255,0.16)' : 'rgba(0,0,0,0.55)';
    g.lineWidth = Math.max(1, r * 0.07);
    line(g, Math.cos(t) * r * 0.93, Math.sin(t) * r * 0.93, Math.cos(t) * r * 1.1, Math.sin(t) * r * 1.1);
  }
  g.restore();

  // cap
  const silver = style === 'silver';
  circ(g, cx, cy, r * 0.86);
  g.fillStyle = silver
    ? rad(g, cx - r * 0.3, cy - r * 0.38, r * 0.05, cx, cy, r * 0.9, [[0, '#f3f4f6'], [0.45, '#b4b8be'], [1, '#6c7077']])
    : rad(g, cx - r * 0.3, cy - r * 0.38, r * 0.05, cx, cy, r * 0.9, [[0, '#5b5e66'], [0.5, '#2a2c31'], [1, '#111214']]);
  g.fill();
  g.strokeStyle = 'rgba(0,0,0,0.65)';
  g.lineWidth = 1.2;
  g.stroke();
  circ(g, cx, cy, r * 0.6);
  g.strokeStyle = silver ? 'rgba(0,0,0,0.12)' : 'rgba(255,255,255,0.07)';
  g.lineWidth = 1;
  g.stroke();
  if (style === 'color') {
    circ(g, cx, cy, r * 0.86);
    g.strokeStyle = '#8c929a';
    g.lineWidth = r * 0.1;
    g.stroke();
  }

  // pointer
  g.strokeStyle = silver ? '#1a1b1f' : style === 'color' ? '#59c2ff' : '#f2f2f2';
  g.lineCap = 'round';
  g.lineWidth = Math.max(2, r * 0.15);
  line(g, cx + Math.cos(a) * r * 0.28, cy + Math.sin(a) * r * 0.28, cx + Math.cos(a) * r * 0.76, cy + Math.sin(a) * r * 0.76);
  g.lineCap = 'butt';

  glow(g, highlight, () => circ(g, cx, cy, r * 1.22));
}

// Fader/crossfader/tempo cap. `vertical` = travels up/down (channel fader).
export function drawCap(g, x, y, w, h, vertical, highlight = null) {
  g.save();
  shadow(g, 'rgba(0,0,0,0.75)', 7, 3);
  rr(g, x - w / 2, y - h / 2, w, h, 3);
  g.fillStyle = vertical
    ? lin(g, x - w / 2, 0, x + w / 2, 0, [[0, '#5a5d65'], [0.12, '#35373d'], [0.5, '#1b1c20'], [0.88, '#35373d'], [1, '#5a5d65']])
    : lin(g, 0, y - h / 2, 0, y + h / 2, [[0, '#5a5d65'], [0.12, '#35373d'], [0.5, '#1b1c20'], [0.88, '#35373d'], [1, '#5a5d65']]);
  g.fill();
  g.restore();
  rr(g, x - w / 2, y - h / 2, w, h, 3);
  g.strokeStyle = 'rgba(0,0,0,0.8)';
  g.lineWidth = 1;
  g.stroke();

  // grip ridges and the white index line
  g.lineWidth = 1;
  for (const f of [-0.34, -0.22, 0.22, 0.34]) {
    g.strokeStyle = 'rgba(255,255,255,0.12)';
    if (vertical) line(g, x - w * 0.42, y + h * f, x + w * 0.42, y + h * f);
    else line(g, x + w * f, y - h * 0.42, x + w * f, y + h * 0.42);
  }
  g.strokeStyle = '#f1f1f1';
  g.lineWidth = Math.max(1.5, (vertical ? h : w) * 0.1);
  if (vertical) line(g, x - w * 0.46, y, x + w * 0.46, y);
  else line(g, x, y - h * 0.46, x, y + h * 0.46);

  glow(g, highlight, () => rr(g, x - w / 2 - 2, y - h / 2 - 2, w + 4, h + 4, 5));
}

// Round brushed-metal START/STOP button with a blue illuminated ring (lit while the deck is playing).
export function drawStartStop(g, rect, { on, pressed = false, highlight = null }) {
  const cx = (rect.x0 + rect.x1) / 2;
  const cy = (rect.y0 + rect.y1) / 2;
  const R = ((rect.x1 - rect.x0) / 2) * 0.8;

  g.save();
  if (on) shadow(g, '#3da5ff', R * 0.9);
  circ(g, cx, cy, R * 1.1);
  g.strokeStyle = on ? '#8fd6ff' : '#18232e';
  g.lineWidth = R * 0.17;
  g.stroke();
  g.restore();

  circ(g, cx, cy, R);
  g.fillStyle = lin(g, cx - R, cy - R, cx + R, cy + R, [[0, '#d2d6db'], [0.5, '#6d727a'], [1, '#2c2e33']]);
  g.fill();

  const face = R * (pressed ? 0.8 : 0.86);
  circ(g, cx, cy, face);
  g.fillStyle = rad(g, cx - face * 0.35, cy - face * 0.4, face * 0.05, cx, cy, face, [[0, '#f1f3f5'], [0.5, '#aeb3ba'], [1, '#7a8088']]);
  g.fill();
  g.lineWidth = 1;
  for (let i = 1; i <= 8; i++) {
    circ(g, cx, cy, (face * i) / 8.5);
    g.strokeStyle = i % 2 ? 'rgba(255,255,255,0.1)' : 'rgba(0,0,0,0.07)';
    g.stroke();
  }
  if (on) {
    circ(g, cx, cy, face);
    g.fillStyle = rad(g, cx, cy, 0, cx, cy, face, [[0, 'rgba(61,165,255,0)'], [1, 'rgba(61,165,255,0.28)']]);
    g.fill();
  }
  glow(g, highlight, () => circ(g, cx, cy, R * 1.26));
}

// Rectangular key with an LED (curve / reverse).
export function drawKey(g, rect, label, { on, highlight = null }) {
  const w = rect.x1 - rect.x0;
  const h = rect.y1 - rect.y0;
  g.save();
  shadow(g, 'rgba(0,0,0,0.7)', 5, 2);
  rr(g, rect.x0, rect.y0, w, h, 5);
  g.fillStyle = lin(g, 0, rect.y0, 0, rect.y1, [[0, '#4a4d54'], [0.5, '#2d2f35'], [1, '#202227']]);
  g.fill();
  g.restore();
  rr(g, rect.x0, rect.y0, w, h, 5);
  g.strokeStyle = 'rgba(255,255,255,0.14)';
  g.lineWidth = 1;
  g.stroke();

  const led = Math.min(h * 0.18, 4.5);
  g.save();
  if (on) shadow(g, '#ff9a2e', 9);
  circ(g, rect.x0 + w * 0.5, rect.y0 + h * 0.27, led);
  g.fillStyle = on ? '#ffb347' : '#3a2a14';
  g.fill();
  g.restore();
  text(g, label, rect.x0 + w / 2, rect.y0 + h * 0.68, Math.max(7, h * 0.3), { spacing: 1 });
  glow(g, highlight, () => rr(g, rect.x0 - 2, rect.y0 - 2, w + 4, h + 4, 7));
}

// LED level meter: three columns (channel 1, output, channel 2), `lit` = number of lit segments of 12 for each.
export function drawMeter(g, m, lit) {
  const segs = 12;
  const mw = m.x1 - m.x0;
  const segH = (m.y1 - m.y0) / segs;
  const colW = mw * 0.22;
  [0.16, 0.5, 0.84].forEach((f, c) => {
    const x = m.x0 + mw * f - colW / 2;
    for (let s = 0; s < segs; s++) {
      const color = s >= 10 ? '#ff4040' : s >= 8 ? '#ffa030' : '#4cff8a';
      const on = s < lit[c];
      g.save();
      if (on) shadow(g, color, 5);
      g.fillStyle = color;
      g.globalAlpha = on ? 1 : 0.13;
      g.fillRect(x, m.y1 - (s + 1) * segH + 1, colW, Math.max(1, segH - 2));
      g.restore();
    }
  });
}
