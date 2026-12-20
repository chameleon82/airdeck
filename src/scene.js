import * as THREE from 'three';
import { layout } from './gestures.js';
import { HAND_CONNECTIONS } from './hands.js';
import { meterSegments } from './mixer.js';
import { drawBackground, drawKnob, drawCap, drawStartStop, drawKey, drawMeter, drawEject, drawDeckDisplay, drawBrowser, setLite, isLite } from './skin.js';

function makePlatterTexture() {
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
  g.fillStyle = '#e8503a';
  g.beginPath();
  g.arc(mid, mid, mid * 0.3, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = '#fff';
  g.fillRect(mid - 6, mid - mid * 0.3, 12, mid * 0.14);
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
    const material = new THREE.MeshBasicMaterial({ map: makePlatterTexture(), transparent: true });
    this.platters = [0, 1].map(() => {
      const mesh = new THREE.Mesh(geometry, material);
      this.scene.add(mesh);
      return mesh;
    });
    this.w = 1;
    this.h = 1;
    this.hints = true; // per-hand status text next to the cursor
    this.dprCap = 2;
    this.overlayEvery = 0; // ms between redraws of the animated overlay (0 = every frame)
    this._lastOverlay = 0;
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
  render({ angles, state, playing, levels, decks = [], browser = null }) {
    this.platters.forEach((p, i) => (p.rotation.z = -angles[i])); // clockwise on screen
    this.renderer.render(this.scene, this.camera);
    const now = performance.now();
    if (now - this._lastOverlay >= this.overlayEvery) {
      this._lastOverlay = now;
      this._drawOverlay(state, playing, levels, decks, browser);
    }
  }

  _drawOverlay(state, playing, levels, decks, browser) {
    const { g, w, h } = this;
    const u = h / 720;
    const L = layout(w, h);
    const mixer = state?.mixer;
    const mark = (id) => (state?.active.has(id) ? 'active' : state?.hover.has(id) ? 'hover' : null);
    g.clearRect(0, 0, w, h);
    g.textAlign = 'center';
    g.textBaseline = 'middle';

    // mixer
    for (const k of L.mixer.knobs) {
      const v = mixer?.ch[k.ch][k.key] ?? 0.5;
      drawKnob(g, k, v, { style: KNOB_STYLE[k.key] ?? 'dark', highlight: mark(`knob${k.ch}${k.key}`) });
    }
    drawMeter(g, L.mixer.meter, [levels?.ch[0], levels?.master, levels?.ch[1]].map((db) => meterSegments(db ?? -90, 12)));
    L.mixer.faders.forEach((f, ch) => {
      const v = mixer?.ch[ch].fader ?? 0.8;
      drawCap(g, (f.x0 + f.x1) / 2, f.y1 - v * (f.y1 - f.y0), (f.x1 - f.x0) * 0.85, 26 * u, true, mark(`fader${ch}`));
    });
    drawKey(g, L.mixer.curve, mixer?.sharp ? 'SHARP' : 'SMOOTH', { on: mixer?.sharp, highlight: mark('curve') });
    drawKey(g, L.mixer.reverse, 'REVERSE', { on: mixer?.reverse, highlight: mark('reverse') });
    const x = L.mixer.xfader;
    drawCap(g, x.x0 + (mixer?.xfader ?? 0.5) * (x.x1 - x.x0), (x.y0 + x.y1) / 2, 18 * u, x.y1 - x.y0, false, mark('xfader'));

    // decks
    L.decks.forEach((d, i) => {
      const { cx, cy, r } = d.platter;
      const touch = state?.touch?.[i];

      // a grabbed record gets a green ring
      if (state?.grabbed[i]) {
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

      // touch zones (pointing finger): rim = drag/slow, centre = spin/speed up
      g.lineWidth = touch?.brake ? 5 : 1.5;
      g.strokeStyle = touch?.brake ? '#ff6b6b' : 'rgba(255,255,255,0.22)';
      g.setLineDash(touch?.brake ? [] : [4, 6]);
      g.beginPath();
      g.arc(cx, cy, r * 0.7, 0, Math.PI * 2);
      g.stroke();
      g.lineWidth = touch?.spin ? 5 : 1.5;
      g.strokeStyle = touch?.spin ? '#5ad1ff' : 'rgba(255,255,255,0.22)';
      g.setLineDash(touch?.spin ? [] : [4, 6]);
      g.beginPath();
      g.arc(cx, cy, r * 0.45, 0, Math.PI * 2);
      g.stroke();
      g.setLineDash([]);
      g.font = `600 ${11 * u}px ${FONT}`;
      g.fillStyle = 'rgba(255,255,255,0.5)';
      g.fillText('RIM: SLOW', cx, cy - r * 0.85);
      g.fillText('SPIN: FASTER', cx, cy + r * 0.3);
      const nudge = state?.nudge?.[i] ?? 0;
      if (nudge) {
        g.font = `700 ${14 * u}px ${FONT}`;
        g.fillStyle = nudge < 0 ? '#ff6b6b' : '#5ad1ff';
        g.fillText(`${nudge > 0 ? '+' : ''}${(nudge * 100).toFixed(1)}%`, cx, cy + r * 0.62);
      }

      // tempo slider cap + amber readout
      const t = d.tempo;
      const pitch = state?.pitch[i] ?? 0;
      const mx = (t.x0 + t.x1) / 2;
      drawCap(g, mx + (pitch / 0.08) * ((t.x1 - t.x0) / 2), (t.y0 + t.y1) / 2, 16 * u, 26 * u, false, mark(`tempo${i}`));
      g.font = `700 ${15 * u}px "DejaVu Sans Mono", Menlo, Consolas, monospace`;
      g.fillStyle = '#ffb347';
      g.fillText(`${pitch >= 0 ? '+' : ''}${(pitch * 100).toFixed(1)}%`, mx, t.y1 + 27 * u);

      drawStartStop(g, d.play, { on: playing?.[i], pressed: state?.active.has(`play${i}`), highlight: mark(`play${i}`) });
      drawEject(g, d.eject, { pressed: state?.active.has(`eject${i}`), highlight: mark(`eject${i}`) });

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
        loading: browser.loading,
        mark: mark2,
      });
    }

    if (!state) return;
    g.font = `600 ${12 * u}px ${FONT}`;

    // hand skeletons + pinch points
    for (const hand of state.hands) {
      if (!hand.active) {
        // out of range: shown but ignored. Grey = too far, red = too close.
        const near = hand.zone === 'near';
        g.strokeStyle = near ? 'rgba(255,70,70,0.9)' : 'rgba(160,160,160,0.55)';
        g.lineWidth = 2;
        g.beginPath();
        for (const [a, b] of HAND_CONNECTIONS) {
          g.moveTo(hand.points[a].x, hand.points[a].y);
          g.lineTo(hand.points[b].x, hand.points[b].y);
        }
        g.stroke();
        g.fillStyle = near ? '#ff6b6b' : 'rgba(255,255,255,0.8)';
        g.fillText(`${near ? 'too close' : 'move closer'} · ${hand.cm.toFixed(0)} cm`, hand.points[0].x, hand.points[0].y + 18);
        continue;
      }
      g.strokeStyle = 'rgba(80,200,255,0.9)';
      g.lineWidth = 2;
      g.beginPath();
      for (const [a, b] of HAND_CONNECTIONS) {
        g.moveTo(hand.points[a].x, hand.points[a].y);
        g.lineTo(hand.points[b].x, hand.points[b].y);
      }
      g.stroke();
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
      // one cursor per hand, at the smoothed aim point (the same point that picks the control):
      // hollow white ring = open, solid green dot = pinching
      const { x, y } = hand.track.p;
      if (hand.pinchRatio < (state.pinchOn ?? 0.22)) {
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
