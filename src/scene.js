import * as THREE from 'three';
import { layout } from './gestures.js';
import { HandPainter, pressureColor } from './handdraw.js';
import { meterSegments } from './mixer.js';
import { drawBackground, drawKnob, drawCap, drawStartStop, drawKey, drawTimeReadout, drawMeter, drawRoundSwitch, drawWaveforms, drawEject, drawDeckDisplay, drawBrowser, setLite, isLite } from './skin.js';

// `cover`: the track's picture (drawable), shown on the record's label instead of the plain orange-red one
function makePlatterTexture(cover = null) {
  const size = 1024;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  const mid = size / 2;

  g.fillStyle = '#111';
  g.beginPath();
  g.arc(mid, mid, mid - 2, 0, Math.PI * 2);
  g.fill();

  for (let r = mid * 0.36; r < mid - 12; r += 3) {
    g.strokeStyle = `rgba(255,255,255,${0.03 + 0.05 * Math.random()})`;
    g.lineWidth = 1;
    g.beginPath();
    g.arc(mid, mid, r, 0, Math.PI * 2);
    g.stroke();
  }

  // conic sheen so the rotation is visible
  const sheen = g.createConicGradient(0, mid, mid);
  sheen.addColorStop(0, 'rgba(255,255,255,0.0)');
  sheen.addColorStop(0.08, 'rgba(255,255,255,0.18)');
  sheen.addColorStop(0.16, 'rgba(255,255,255,0.0)');
  sheen.addColorStop(0.5, 'rgba(255,255,255,0.0)');
  sheen.addColorStop(0.58, 'rgba(255,255,255,0.18)');
  sheen.addColorStop(0.66, 'rgba(255,255,255,0.0)');
  g.fillStyle = sheen;
  g.beginPath();
  g.arc(mid, mid, mid - 4, 0, Math.PI * 2);
  g.fill();

  // silver strobe rim like a PLX-1000: ring of dots, so the platter's rotation is easy to see
  g.fillStyle = '#9aa0a6';
  g.beginPath();
  g.arc(mid, mid, mid - 2, 0, Math.PI * 2);
  g.arc(mid, mid, mid * 0.93, 0, Math.PI * 2, true);
  g.fill();
  g.fillStyle = '#20242a';
  for (let k = 0; k < 120; k++) {
    const a = (k / 120) * Math.PI * 2;
    g.beginPath();
    g.arc(mid + Math.cos(a) * mid * 0.965, mid + Math.sin(a) * mid * 0.965, 5, 0, Math.PI * 2);
    g.fill();
  }

  // label with a marker so the angle is readable
  const labelR = mid * 0.3;
  g.fillStyle = '#e8503a';
  g.beginPath();
  g.arc(mid, mid, labelR, 0, Math.PI * 2);
  g.fill();
  if (cover) {
    // the cover, cropped square from its middle and clipped to the label
    const side = Math.min(cover.width, cover.height);
    g.save();
    g.beginPath();
    g.arc(mid, mid, labelR, 0, Math.PI * 2);
    g.clip();
    g.drawImage(cover, (cover.width - side) / 2, (cover.height - side) / 2, side, side, mid - labelR, mid - labelR, labelR * 2, labelR * 2);
    g.restore();
    g.strokeStyle = 'rgba(0,0,0,0.55)';
    g.lineWidth = 4;
    g.beginPath();
    g.arc(mid, mid, labelR, 0, Math.PI * 2);
    g.stroke();
  }
  g.fillStyle = cover ? 'rgba(255,255,255,0.9)' : '#fff';
  g.fillRect(mid - 6, mid - labelR, 12, mid * 0.14);
  g.fillStyle = '#111';
  g.beginPath();
  g.arc(mid, mid, 10, 0, Math.PI * 2);
  g.fill();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

const ACTIVE = '#4cff8a';
const HOVER = '#ffd34c';
const FONT = '"Helvetica Neue", Helvetica, Arial, sans-serif';

const KNOB_STYLE = { trim: 'silver', color: 'color' };

export class Stage {
  // Layers, bottom to top: video, bg (static hardware art), gl (platters), overlay (animated controls + hands)
  constructor(bgCanvas, webglCanvas, overlayCanvas) {
    this.renderer = new THREE.WebGLRenderer({ canvas: webglCanvas, alpha: true, antialias: true });
    this.renderer.setClearColor(0x000000, 0);
    this.scene = new THREE.Scene();
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -10, 10);
    this.bg = bgCanvas;
    this.bgCtx = bgCanvas.getContext('2d');
    this.overlay = overlayCanvas;
    this.g = overlayCanvas.getContext('2d');
    const geometry = new THREE.CircleGeometry(1, 96);
    this.platters = [0, 1].map(() => {
      const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ map: makePlatterTexture(), transparent: true }));
      this.scene.add(mesh);
      return mesh;
    });
    this.w = 1;
    this.h = 1;
    this.hints = true; // per-hand status text next to the cursor
    this.showBpm = true; // the BPM next to the tempo change
    this.center = 'meter'; // the display in the middle of the mixer: 'meter' (levels) or 'wave' (both tracks' waveforms)
    this.ripples = []; // clicks that just happened: { x, y, t }, drawn as expanding rings
    this.dprCap = 2;
    this.overlayEvery = 0; // ms between redraws of the animated overlay (0 = every frame)
    this._lastOverlay = 0;
  }

  // Put a track's cover picture on a record's label (null: the plain label again).
  setCover(deck, cover) {
    const material = this.platters[deck].material;
    material.map?.dispose();
    material.map = makePlatterTexture(cover);
    material.needsUpdate = true;
  }

  addRipple(x, y) {
    this.ripples.push({ x, y, t: performance.now() });
  }

  // 'high' = full detail. 'low' = for phones: lower resolution canvases, no blurred shadows in the animated parts,
  // and the overlay redrawn at most about 30 times a second (the WebGL records still turn every frame).
  setQuality(mode) {
    const low = mode === 'low';
    this.dprCap = low ? 1 : 2;
    this.overlayEvery = low ? 33 : 0;
    setLite(low);
    if (this.w > 1) this.resize(this.w, this.h); // new canvas sizes, and the static art is redrawn
  }

  resize(w, h) {
    this.w = w;
    this.h = h;
    const dpr = Math.min(devicePixelRatio, this.dprCap);
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(w, h, false);
    for (const [canvas, ctx] of [[this.bg, this.bgCtx], [this.overlay, this.g]]) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    this.camera.left = -w / 2;
    this.camera.right = w / 2;
    this.camera.top = h / 2;
    this.camera.bottom = -h / 2;
    this.camera.updateProjectionMatrix();
    const L = layout(w, h);
    L.decks.forEach(({ platter }, i) => {
      this.platters[i].scale.set(platter.r, platter.r, 1);
      // view coords (y down, origin top-left) -> three coords (y up, origin centre)
      this.platters[i].position.set(platter.cx - w / 2, h / 2 - platter.cy, 0);
    });
    drawBackground(this.bgCtx, w, h, L);
  }

  // decks: [{ title, loading, error }] for the labels; browser: the track browser's state, or null when closed
  render({ angles, state, playing, levels, decks = [], browser = null, modes = ['bend', 'bend'] }) {
    this.platters.forEach((p, i) => (p.rotation.z = -angles[i])); // clockwise on screen
    this.renderer.render(this.scene, this.camera);
    const now = performance.now();
    if (now - this._lastOverlay >= this.overlayEvery) {
      this._lastOverlay = now;
      this._drawOverlay(state, playing, levels, decks, browser, modes);
    }
  }

  _drawOverlay(state, playing, levels, decks, browser, modes = ['bend', 'bend']) {
    const { g, w, h } = this;
    const u = h / 720;
    const L = layout(w, h);
    const mixer = state?.mixer;
    const mark = (id) => (state?.active.has(id) ? 'active' : state?.hover.has(id) ? 'hover' : null);
    g.clearRect(0, 0, w, h);
    const onTop = []; // drawn after the hands
    // draw a control now, and again on top of the hands while it is being held, so a hand never hides what it is turning
    const draw = (id, fn) => {
      fn();
      if (state?.active.has(id)) onTop.push(fn);
    };
    g.textAlign = 'center';
    g.textBaseline = 'middle';

    // mixer
    for (const k of L.mixer.knobs) {
      const v = mixer?.ch[k.ch][k.key] ?? 0.5;
      draw(`knob${k.ch}${k.key}`, () => drawKnob(g, k, v, { style: KNOB_STYLE[k.key] ?? 'dark', highlight: mark(`knob${k.ch}${k.key}`) }));
    }
    if (this.center === 'wave') drawWaveforms(g, L.mixer.meter, [0, 1].map((i) => ({ wave: decks[i]?.wave, time: decks[i]?.time ?? 0, speed: decks[i]?.speed, beat: this.showBpm ? decks[i]?.beat : null, color: i === 0 ? '#5ad1ff' : '#ffb347' })));
    else drawMeter(g, L.mixer.meter, [levels?.ch[0], levels?.master, levels?.ch[1]].map((db) => meterSegments(db ?? -90, 12)));
    L.mixer.faders.forEach((f, ch) => {
      const v = mixer?.ch[ch].fader ?? 1;
      draw(`fader${ch}`, () => drawCap(g, (f.x0 + f.x1) / 2, f.y1 - v * (f.y1 - f.y0), (f.x1 - f.x0) * 0.85, 26 * u, true, mark(`fader${ch}`)));
    });
    draw('curve', () => drawKey(g, L.mixer.curve, mixer?.sharp ? 'SHARP' : 'SMOOTH', { on: mixer?.sharp, highlight: mark('curve') }));
    const x = L.mixer.xfader;
    draw('xfadeSwitch', () => drawRoundSwitch(g, L.mixer.xfadeSwitch, { on: !mixer?.xfadeOff, highlight: mark('xfadeSwitch') }));
    draw('xfader', () => {
      if (mixer?.xfadeOff) g.globalAlpha = 0.3; // switched off: the cap is dimmed
      drawCap(g, x.x0 + (mixer?.xfader ?? 0.5) * (x.x1 - x.x0), (x.y0 + x.y1) / 2, 18 * u, x.y1 - x.y0, false, mixer?.xfadeOff ? null : mark('xfader'));
      g.globalAlpha = 1;
    });

    // decks
    L.decks.forEach((d, i) => {
      const { cx, cy, r } = d.platter;
      const touch = state?.touch?.[i];

      // a grabbed record gets a green ring (while a hand touches it, the pressure ring is that ring: it turns green)
      if (state?.grabbed[i] && !touch?.contact) {
        g.strokeStyle = ACTIVE;
        g.lineWidth = 3;
        if (!isLite()) {
          g.shadowColor = ACTIVE;
          g.shadowBlur = 10;
        }
        g.beginPath();
        g.arc(cx, cy, r * 1.04, 0, Math.PI * 2);
        g.stroke();
        g.shadowBlur = 0;
      }

      // What touching this record does in the deck's current mode, and the pressure of a hand that is on it
      const vinyl = modes[i] === 'vinyl';
      g.font = `600 ${10.5 * u}px ${FONT}`;
      g.fillStyle = 'rgba(255,255,255,0.45)';
      g.textAlign = 'center';
      g.fillText(vinyl ? 'VINYL · press to slow · press hard to hold' : 'BEND · press to slow · sweep clockwise to speed up', cx, cy - r * 0.8);
      g.fillText('four fingers together, hand toward the camera', cx, cy - r * 0.8 + 14 * u);
      // drawn after the hands, so the pressure stays readable on top of the hand and its shadow
      if (touch?.contact) onTop.push(() => {
        const p = touch.pressure;
        const col = pressureColor({ pressure: p, nudge: state?.nudge?.[i] ?? 0, vinyl, locked: touch.locked });
        g.strokeStyle = col;
        g.lineWidth = 7 * u;
        g.lineCap = 'round';
        g.beginPath();
        g.arc(cx, cy, r * 1.07, -Math.PI / 2, -Math.PI / 2 + Math.max(0.02, p) * Math.PI * 2);
        g.stroke();
        g.lineCap = 'butt';
        if (touch.point) {
          g.lineWidth = 3;
          g.beginPath();
          g.arc(touch.point.x, touch.point.y, 18 * u, 0, Math.PI * 2);
          g.stroke();
        }
        if (!vinyl) {
          // a clockwise arrow around the record: the direction that speeds it up (bright while that is what you are doing)
          const speeding = (state?.nudge?.[i] ?? 0) > 0.004;
          g.strokeStyle = speeding ? ACTIVE : 'rgba(255,255,255,0.55)';
          g.fillStyle = g.strokeStyle;
          g.lineWidth = 4 * u;
          g.lineCap = 'round';
          const a0 = -2.35;
          const a1 = -1.2;
          g.beginPath();
          g.arc(cx, cy, r * 0.9, a0, a1);
          g.stroke();
          const tipX = cx + Math.cos(a1) * r * 0.9;
          const tipY = cy + Math.sin(a1) * r * 0.9;
          const dir = a1 + Math.PI / 2; // tangent, clockwise
          g.beginPath();
          g.moveTo(tipX + Math.cos(dir) * 12 * u, tipY + Math.sin(dir) * 12 * u);
          g.lineTo(tipX + Math.cos(dir + 2.5) * 12 * u, tipY + Math.sin(dir + 2.5) * 12 * u);
          g.lineTo(tipX + Math.cos(dir - 2.5) * 12 * u, tipY + Math.sin(dir - 2.5) * 12 * u);
          g.closePath();
          g.fill();
          g.lineCap = 'butt';
        }
        g.font = `700 ${19 * u}px ${FONT}`;
        g.fillStyle = col;
        g.lineJoin = 'round';
        g.lineWidth = 5 * u;
        g.strokeStyle = 'rgba(0,0,0,0.75)'; // an outline keeps it readable over the hand
        g.strokeText(`${Math.round(p * 100)}%`, cx, cy + r * 0.55);
        g.fillText(`${Math.round(p * 100)}%`, cx, cy + r * 0.55);
        g.font = `700 ${12 * u}px ${FONT}`;
        const nudge = state?.nudge?.[i] ?? 0;
        const detail = touch.locked ? 'HOLDING: turn your hand to scratch' : vinyl ? `DRAG ${Math.round(touch.drag * 100)}%` : `${nudge >= 0 ? '+' : ''}${(nudge * 100).toFixed(1)}%`;
        g.lineWidth = 4 * u;
        g.strokeText(detail, cx, cy + r * 0.55 + 20 * u);
        g.fillText(detail, cx, cy + r * 0.55 + 20 * u);
      });

      // tempo slider cap + amber readout
      const t = d.tempo;
      const pitch = state?.pitch[i] ?? 0;
      const mx = (t.x0 + t.x1) / 2;
      draw(`tempo${i}`, () => drawCap(g, mx + (pitch / 0.08) * ((t.x1 - t.x0) / 2), (t.y0 + t.y1) / 2, 16 * u, 26 * u, false, mark(`tempo${i}`)));
      draw(`tempo${i}`, () => {
        g.font = `700 ${15 * u}px "DejaVu Sans Mono", Menlo, Consolas, monospace`;
        g.fillStyle = '#ffb347';
        // the tempo change, and (if switched on) the track's BPM at that speed: `~` marks an estimate
        const bpm = this.showBpm ? decks[i]?.bpm : null;
        const pct = `${pitch >= 0 ? '+' : ''}${(pitch * 100).toFixed(1)}%`;
        g.fillText(bpm ? `${pct}  ·  ${decks[i].bpmExact ? '' : '~'}${(bpm * (1 + pitch)).toFixed(1)} BPM` : pct, mx, t.y1 + 27 * u);
      });

      draw(`play${i}`, () => drawStartStop(g, d.play, { on: playing?.[i], pressed: state?.active.has(`play${i}`), highlight: mark(`play${i}`) }));
      draw(`eject${i}`, () => drawEject(g, d.eject, { pressed: state?.active.has(`eject${i}`), highlight: mark(`eject${i}`) }));
      draw(`time${i}`, () => drawTimeReadout(g, d.time, { time: decks[i]?.time ?? 0, duration: decks[i]?.duration ?? 0, remaining: decks[i]?.remaining ?? true, highlight: mark(`time${i}`) }));
      draw(`cue${i}`, () => drawKey(g, d.cue, 'CUE', { on: false, highlight: mark(`cue${i}`) }));
      draw(`mode${i}`, () => drawKey(g, d.mode, vinyl ? 'VINYL' : 'BEND', { on: vinyl, highlight: mark(`mode${i}`) }));

      // what is loaded in this deck
      const info = decks[i];
      if (info) {
        const kind = info.loading ? 'loading' : info.error ? 'error' : info.justLoaded ? 'loaded' : 'idle';
        const label = info.loading ? `loading ${info.loading}…` : info.error ?? info.title;
        drawDeckDisplay(g, d.display, { deck: 'AB'[i], text: label, kind });
      }
    });

    if (browser) {
      const mark2 = (id) => (state?.active.has(id) ? 'active' : state?.hover.has(id) ? 'hover' : null);
      drawBrowser(g, w, h, L.browser, {
        deckName: 'AB'[browser.deck],
        tracks: browser.tracks,
        scroll: browser.scroll,
        hoverRow: browser.hoverRow ?? state?.ui?.hoverRow ?? null,
        loadedTitle: browser.loadedTitle,
        rowState: browser.rowState,
        loading: browser.loading,
        mark: mark2,
      });
    }

    // a ripple wherever a poke just clicked
    const nowMs = performance.now();
    this.ripples = this.ripples.filter((rp) => nowMs - rp.t < 550);
    for (const rp of this.ripples) {
      const k = (nowMs - rp.t) / 550;
      g.strokeStyle = `rgba(76,255,138,${1 - k})`;
      g.lineWidth = 4 * u * (1 - k) + 1;
      g.beginPath();
      g.arc(rp.x, rp.y, (10 + 46 * k) * u, 0, Math.PI * 2);
      g.stroke();
    }

    if (!state) return;
    g.font = `600 ${12 * u}px ${FONT}`;

    // hands as silhouettes with a shadow that shows how high above the virtual surface they are, then the pinch points
    this.handPainter ??= new HandPainter();
    // a pointing hand over a deck is drawn lowered by the cursor's shift, so its fingertip is on the button it is aimed at
    const drawn = state.hands.map((hand) => {
      const dy = hand.pointing ? hand.track.p.y - hand.track.pRaw.y : 0;
      return dy > 1 ? { ...hand, points: hand.points.map((q) => ({ x: q.x, y: q.y + dy })) } : hand;
    });
    this.handPainter.paint(g, drawn, { surfaceCm: state.surfaceCm, w, h });
    for (const draw of onTop) draw();
    if (this.hints && state.released) {
      // why the last grab ended (shown for a few seconds): tells what to change when a control keeps slipping away
      const text = `released ${state.released.name}: ${state.released.why}`;
      g.font = `600 ${12 * u}px ${FONT}`;
      const tw = g.measureText(text).width + 16 * u;
      g.fillStyle = 'rgba(0,0,0,0.78)';
      g.fillRect(w / 2 - tw / 2, 40 * u, tw, 22 * u);
      g.fillStyle = '#ffb347';
      g.textAlign = 'center';
      g.fillText(text, w / 2, 40 * u + 11 * u);
    }
    for (const hand of drawn) {
      if (!hand.active) {
        // out of range: shown but ignored. Grey = too far, red = too close.
        const near = hand.zone === 'near';
        g.fillStyle = near ? '#ff6b6b' : 'rgba(255,255,255,0.8)';
        g.fillText(`${near ? 'too close' : 'move closer'} · ${hand.cm.toFixed(0)} cm`, hand.points[0].x, hand.points[0].y + 18);
        continue;
      }
      if (this.hints) {
        // what this hand is doing, or why nothing happens
        g.font = `600 ${11 * u}px ${FONT}`;
        const label = hand.status;
        const tw = g.measureText(label).width + 12 * u;
        const tx = Math.min(Math.max(hand.track.p.x, tw / 2 + 4), w - tw / 2 - 4);
        const ty = hand.track.p.y + 26 * u;
        g.fillStyle = 'rgba(0,0,0,0.72)';
        g.beginPath();
        g.roundRect?.(tx - tw / 2, ty - 9 * u, tw, 18 * u, 5 * u);
        if (!g.roundRect) g.rect(tx - tw / 2, ty - 9 * u, tw, 18 * u);
        g.fill();
        g.fillStyle = hand.status.startsWith('holding') ? ACTIVE : '#fff';
        g.fillText(label, tx, ty);
      }
      // a pointing finger. Over a deck the cursor is shifted down onto the button row (so the hand can stay high): the
      // real fingertip is a small dot, joined by a dashed line to the cursor ring, which fills as the finger jabs toward
      // the camera (at full it clicks). A soft band marks the button row the cursor is on.
      if (hand.pointing) {
        const cur = hand.track.p;
        const shifted = (hand.cursorShift ?? 0) > 6;
        const prog = hand.poke?.progress ?? 0;
        if (shifted) {
          const d = L.decks.find((dk) => cur.x >= dk.section.x0 && cur.x <= dk.section.x1);
          if (d) {
            g.fillStyle = 'rgba(255,211,76,0.13)';
            g.fillRect(d.mode.x0 - 8 * u, d.play.y0 - 4 * u, d.eject.x1 - d.mode.x0 + 16 * u, d.play.y1 - d.play.y0 + 8 * u);
          }
        }
        // a depth bar beside the cursor: where the fingertip is relative to the virtual surface (the line). Hover in front of
        // it (above the line), go through it (below) to click.
        if (hand.poke?.tipCm != null && state.surfaceCm) {
          const S = state.surfaceCm;
          const top = S + 6;
          const bottom = S - 3;
          const bx = cur.x + 38 * u;
          const by = cur.y - 40 * u;
          const bh = 80 * u;
          const y = (cm) => by + (Math.min(top, Math.max(bottom, cm)) - top) / (bottom - top) * bh;
          g.fillStyle = 'rgba(0,0,0,0.55)';
          g.fillRect(bx - 8 * u, by - 4 * u, 22 * u, bh + 8 * u);
          g.fillStyle = 'rgba(76,255,138,0.28)'; // beyond the surface: a click
          g.fillRect(bx - 4 * u, y(S), 14 * u, by + bh - y(S));
          g.strokeStyle = '#fff';
          g.lineWidth = 2 * u;
          g.beginPath();
          g.moveTo(bx - 8 * u, y(S));
          g.lineTo(bx + 14 * u, y(S));
          g.stroke();
          g.fillStyle = hand.poke.tipCm < S ? ACTIVE : '#ffd34c';
          g.beginPath();
          const ty = y(hand.poke.tipCm);
          g.moveTo(bx + 14 * u, ty);
          g.lineTo(bx + 26 * u, ty - 6 * u);
          g.lineTo(bx + 26 * u, ty + 6 * u);
          g.closePath();
          g.fill();
          g.font = `700 ${10 * u}px ${FONT}`;
          g.fillStyle = '#fff';
          g.textAlign = 'left';
          g.fillText(`${S}`, bx + 17 * u, y(S) + 3 * u);
          g.textAlign = 'center';
        }
        g.lineWidth = 3 * u;
        g.strokeStyle = 'rgba(255,255,255,0.45)';
        g.beginPath();
        g.arc(cur.x, cur.y, 20 * u, 0, Math.PI * 2);
        g.stroke();
        if (prog > 0.02) {
          g.strokeStyle = prog >= 1 ? ACTIVE : '#ffd34c';
          g.lineWidth = 5 * u;
          g.lineCap = 'round';
          g.beginPath();
          g.arc(cur.x, cur.y, 20 * u, -Math.PI / 2, -Math.PI / 2 + prog * Math.PI * 2);
          g.stroke();
          g.lineCap = 'butt';
        }
      }
      // the four fingertips: green when they count as a flat hand (four fingers together and straight), amber if not
      // (only over a record: that is the only place the hand shape matters, so the mixer stays uncluttered)
      const overRecord = L.decks.some((dk) => Math.hypot(hand.track.pad.x - dk.platter.cx, hand.track.pad.y - dk.platter.cy) <= dk.platter.r * 1.15);
      if (overRecord && !hand.pointing && hand.pinchRatio >= (state.pinchOff ?? 0.4)) {
        g.fillStyle = hand.flat ? ACTIVE : '#ffb347';
        for (const k of [8, 12, 16, 20]) {
          g.beginPath();
          g.arc(hand.points[k].x, hand.points[k].y, 5 * u, 0, Math.PI * 2);
          g.fill();
        }
      }
      // one cursor per hand, at the smoothed aim point (the same point that picks the control):
      // hollow white ring = open, solid green dot = pinching
      // A flat hand has its marker where it touches (between the index and middle fingertips), and none at all while it is
      // pressing a record: the record's pressure ring is the one circle then.
      const flat = hand.flat && !hand.pointing;
      if (hand.touchDeck !== undefined) continue;
      const { x, y } = flat ? hand.track.pad : hand.track.p;
      if (!flat && hand.pinchRatio < (state.pinchOn ?? 0.22)) {
        g.fillStyle = ACTIVE;
        g.beginPath();
        g.arc(x, y, 9 * u, 0, Math.PI * 2);
        g.fill();
      } else {
        g.strokeStyle = '#fff';
        g.lineWidth = 2.5;
        g.beginPath();
        g.arc(x, y, 11 * u, 0, Math.PI * 2);
        g.stroke();
      }
    }
  }
}
