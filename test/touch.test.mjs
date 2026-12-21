import test from 'node:test';
import assert from 'node:assert/strict';
import { GestureMapper, layout } from '../src/gestures.js';
import { TouchController } from '../src/touch.js';

const W = 1280;
const H = 720;
const L = layout(W, H);
const [A, B] = L.decks;
const mid = (r) => ({ x: (r.x0 + r.x1) / 2, y: (r.y0 + r.y1) / 2 });

function setup() {
  const mapper = new GestureMapper({ refReach: 0.15, margin: 0 });
  const log = [];
  const touch = new TouchController({
    mapper,
    size: () => ({ w: W, h: H }),
    actions: { play: (d) => log.push(`play${d}`), cue: (d) => log.push(`cue${d}`), eject: (d) => log.push(`eject${d}`), time: (d) => log.push(`time${d}`) },
  });
  return { mapper, touch, log };
}

test('taps on the buttons do what the hands would do', () => {
  const { mapper, touch, log } = setup();
  for (const [rect, name] of [[A.play, 'play0'], [B.cue, 'cue1'], [A.eject, 'eject0'], [B.time, 'time1']]) {
    const p = mid(rect);
    assert.equal(touch.down(1, p.x, p.y), true, name);
    touch.up(1);
  }
  assert.deepEqual(log, ['play0', 'cue1', 'eject0', 'time1']);
  const m = mid(A.mode);
  assert.equal(mapper.platterMode[0], 'bend');
  touch.down(2, m.x, m.y);
  touch.up(2);
  assert.equal(mapper.platterMode[0], 'vinyl', 'the mode key toggles');
  const sw = L.mixer.xfadeSwitch;
  touch.down(3, sw.cx, sw.cy);
  touch.up(3);
  assert.equal(mapper.mixer.xfadeOff, true, 'the crossfader switch');
  const c = mid(L.mixer.curve);
  touch.down(4, c.x, c.y);
  assert.equal(mapper.mixer.sharp, true, 'the curve key');
});

test('knobs turn by dragging up and down, relative to where the finger went down', () => {
  const { mapper, touch } = setup();
  const k = L.mixer.knobs.find((x) => x.ch === 0 && x.key === 'lo');
  touch.down(1, k.cx, k.cy);
  touch.move(1, k.cx, k.cy - H * 0.15, 0.1);
  assert.ok(Math.abs(mapper.mixer.ch[0].lo - 1) < 0.01, `up by half the range: ${mapper.mixer.ch[0].lo}`);
  touch.move(1, k.cx + 30, k.cy + H * 0.45, 0.2);
  assert.equal(mapper.mixer.ch[0].lo, 0, 'down, and held at the end');
  touch.up(1);
  touch.move(1, k.cx, k.cy - 100, 0.3);
  assert.equal(mapper.mixer.ch[0].lo, 0, 'a finger that is up does nothing');
});

test('sliders follow the finger without jumping when it lands: tempo, volume faders and the crossfader', () => {
  const { mapper, touch } = setup();
  const t = mid(A.tempo);
  touch.down(1, A.tempo.x1 - 5, t.y); // lands at the far end
  assert.equal(mapper.pitch[0], 0, 'no jump');
  touch.move(1, A.tempo.x1 - 5 - (A.tempo.x1 - A.tempo.x0) / 4, t.y, 0.1);
  assert.ok(Math.abs(mapper.pitch[0] + 0.04) < 1e-9, `a quarter of the slider to the left is -4%: ${mapper.pitch[0]}`);
  touch.up(1);

  const f = L.mixer.faders[1];
  const fx = (f.x0 + f.x1) / 2;
  touch.down(2, fx, f.y0 + 3);
  assert.equal(mapper.mixer.ch[1].fader, 1, 'a volume does not jump when touched');
  touch.move(2, fx, f.y0 + 3 + (f.y1 - f.y0) * 0.4, 0.2);
  assert.ok(Math.abs(mapper.mixer.ch[1].fader - 0.6) < 1e-9, `${mapper.mixer.ch[1].fader}`);
  touch.up(2);

  const x = L.mixer.xfader;
  const xc = mid(x);
  touch.down(3, xc.x, xc.y);
  touch.move(3, xc.x + (x.x1 - x.x0) * 0.25, xc.y, 0.3);
  assert.ok(Math.abs(mapper.mixer.xfader - 0.75) < 1e-9);
});

test('two fingers work at once on two controls', () => {
  const { mapper, touch } = setup();
  const k = L.mixer.knobs.find((x) => x.ch === 1 && x.key === 'hi');
  const f = L.mixer.faders[0];
  touch.down(1, k.cx, k.cy);
  touch.down(2, (f.x0 + f.x1) / 2, f.y0 + 3);
  touch.move(1, k.cx, k.cy - H * 0.06, 0.1);
  touch.move(2, (f.x0 + f.x1) / 2, f.y0 + 3 + (f.y1 - f.y0) * 0.5, 0.1);
  assert.ok(mapper.mixer.ch[1].hi > 0.6);
  assert.ok(Math.abs(mapper.mixer.ch[0].fader - 0.5) < 1e-9);
});

test('a crossfader that is switched off cannot be touched; the switch itself still can', () => {
  const { mapper, touch } = setup();
  mapper.mixer.xfadeOff = true;
  const xc = mid(L.mixer.xfader);
  assert.equal(touch.down(1, xc.x, xc.y), false);
  touch.move(1, xc.x + 50, xc.y, 0.1);
  assert.equal(mapper.mixer.xfader, 0.5);
  const sw = L.mixer.xfadeSwitch;
  touch.down(2, sw.cx, sw.cy);
  assert.equal(mapper.mixer.xfadeOff, false, 'tapping the switch turns it back on');
});

test('a finger on a record holds it; moving round scratches it, and holding still stops it', () => {
  const { touch } = setup();
  const p = A.platter;
  assert.deepEqual(touch.jogs(0).map((j) => j.grabbed), [false, false]);
  touch.down(1, p.cx + p.r * 0.6, p.cy, 0);
  assert.deepEqual(touch.jogs(0).map((j) => j.grabbed), [true, false], 'held');
  // a finger circling clockwise at the record's own speed (33 1/3 rpm = 3.49 rad/s), for half a second
  const w = (2 * Math.PI * 33.333) / 60;
  let t = 0;
  for (let i = 1; i <= 30; i++) {
    t = i / 60;
    touch.move(1, p.cx + p.r * 0.6 * Math.cos(w * t), p.cy + p.r * 0.6 * Math.sin(w * t), t);
  }
  const moving = touch.jogs(t)[0].rate;
  assert.ok(moving > 0.8 && moving < 1.2, `turning with the finger: ${moving}`);
  // anticlockwise: backwards
  for (let i = 1; i <= 30; i++) {
    const a = w * 0.5 - w * (i / 60);
    touch.move(1, p.cx + p.r * 0.6 * Math.cos(a), p.cy + p.r * 0.6 * Math.sin(a), 0.5 + i / 60);
  }
  assert.ok(touch.jogs(1)[0].rate < -0.8, 'scratching back');
  // finger still: the record stops
  let rate = 1;
  for (let i = 0; i < 20; i++) rate = touch.jogs(1.2 + i / 60)[0].rate;
  assert.ok(Math.abs(rate) < 0.05, `held still: ${rate}`);
  touch.up(1);
  assert.deepEqual(touch.jogs(2), [{ grabbed: false, rate: 0 }, { grabbed: false, rate: 0 }], 'let go: it plays on');
});

test('a touch on empty space does nothing', () => {
  const { touch } = setup();
  assert.equal(touch.down(1, 5, 5), false);
  touch.move(1, 50, 50, 0.1);
  touch.up(1);
});
