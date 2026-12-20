import test from 'node:test';
import assert from 'node:assert/strict';
import { MusicController } from '../src/music.js';
import { layout } from '../src/gestures.js';

const W = 1280;
const H = 720;
const G = layout(W, H).browser;
const mid = (r) => [(r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2];
const listX = (G.list.x0 + G.list.x1) / 2;
const rowY = (i, scroll = 0) => G.list.y0 + (i - scroll + 0.5) * G.rowH;

function fakeDecks() {
  const loads = [];
  const deck = (name) => ({ title: `demo ${name}`, loading: null, loads, loadTrack: async (file, title) => (loads.push(`${name}:${title}`), true) });
  return [deck('A'), deck('B')];
}
const tracks = (n) => Array.from({ length: n }, (_, i) => ({ title: `Track ${i + 1}`, folder: i < 5 ? '' : 'Deep', file: { name: `t${i}.mp3` } }));
function controller(n = 30) {
  const decks = fakeDecks();
  const c = new MusicController({ decks, size: () => ({ w: W, h: H }) });
  c.setTracks(tracks(n));
  return { c, decks, loads: decks[0].loads };
}

test('closed by default: nothing to show, nothing reacts', () => {
  const { c } = controller();
  assert.equal(c.open, false);
  assert.equal(c.renderState(), null);
  assert.equal(c.mapperView(), null);
  assert.equal(c.pointerDown(100, 100), false);
  assert.equal(c.wheel(50), false);
  assert.equal(c.key('Escape'), false);
  c.applyUi({ scroll: 3, presses: ['down'], picks: [2], hoverRow: 1 }); // stray gesture output is ignored
  assert.equal(c.browser.scroll, 0);
});

test('opening for a deck shows the list at the top and tells the gesture mapper', () => {
  const { c } = controller(30);
  c.openFor(1);
  assert.equal(c.open, true);
  assert.equal(c.browser.deck, 1);
  assert.equal(c.browser.visible, G.visible);
  assert.deepEqual(c.mapperView(), { count: 30, scroll: 0 });
  const r = c.renderState();
  assert.equal(r.deck, 1);
  assert.equal(r.tracks.length, 30);
  c.openFor(0); // already open: ignored
  assert.equal(c.browser.deck, 1);
});

test('a gesture tap loads that track into the deck it was opened for, and closes the browser', async () => {
  const { c, decks } = controller();
  c.openFor(1);
  const result = c.pick(4);
  assert.equal(c.open, false, 'closes at once so the deck can show "loading"');
  assert.equal(await result, true);
  assert.deepEqual(decks[1].loads, ['B:Track 5']);
});

test('applyUi: scroll drag, page buttons, close, and picks all work and clamp', () => {
  const { c, loads } = controller(40);
  c.openFor(0);
  c.applyUi({ scroll: 3.5, presses: [], picks: [], hoverRow: 2 });
  assert.equal(c.browser.scroll, 3.5);
  assert.equal(c.hoverRow, 2);
  c.applyUi({ scroll: 0, presses: ['down'], picks: [], hoverRow: null });
  assert.equal(c.browser.scroll, 3.5 + (G.visible - 1));
  c.applyUi({ scroll: 0, presses: ['up', 'up', 'up'], picks: [], hoverRow: null });
  assert.equal(c.browser.scroll, 0, 'clamped at the top');
  c.applyUi({ scroll: 1000, presses: [], picks: [], hoverRow: null });
  assert.equal(c.browser.scroll, 40 - G.visible, 'clamped at the bottom');
  c.applyUi({ scroll: 0, presses: ['close'], picks: [], hoverRow: null });
  assert.equal(c.open, false);
  assert.equal(loads.length, 0);
});

test('a pick through the gesture output loads the track', async () => {
  const { c, loads } = controller();
  c.openFor(0);
  c.applyUi({ scroll: 0, presses: [], picks: [7], hoverRow: null });
  await Promise.resolve();
  assert.deepEqual(loads, ['A:Track 8']);
  assert.equal(c.open, false);
});

test('a pick of a row that does not exist (an empty library) loads nothing', async () => {
  const { c, loads } = controller(0);
  c.openFor(0);
  assert.equal(await c.pick(0), false);
  assert.equal(c.open, true, 'stays open so the empty-library message can be read');
  assert.deepEqual(loads, []);
});

test('mouse or touch: tap a track', async () => {
  const { c, loads } = controller();
  c.openFor(0);
  assert.equal(c.pointerDown(listX, rowY(2)), true);
  c.pointerMove(listX, rowY(2) + 3); // a little wobble is still a tap
  c.pointerUp(listX, rowY(2) + 3);
  await Promise.resolve();
  assert.deepEqual(loads, ['A:Track 3']);
});

test('mouse or touch: drag scrolls the list and is not a tap', () => {
  const { c, loads } = controller(40);
  c.openFor(0);
  c.pointerDown(listX, rowY(4));
  c.pointerMove(listX, rowY(4) - G.rowH * 3);
  assert.ok(Math.abs(c.browser.scroll - 3) < 1e-9, `${c.browser.scroll}`);
  c.pointerUp(listX, rowY(4) - G.rowH * 3);
  assert.equal(loads.length, 0);
  assert.equal(c.open, true);
  // dragging back down scrolls back up and clamps at the top
  c.pointerDown(listX, rowY(1));
  c.pointerMove(listX, rowY(1) + G.rowH * 10);
  assert.equal(c.browser.scroll, 0);
  c.pointerUp(listX, rowY(1) + G.rowH * 10);
});

test('mouse or touch: the buttons work, and taps account for the scroll', async () => {
  const { c, loads } = controller(40);
  c.openFor(0);
  c.pointerDown(...mid(G.buttons.down));
  c.pointerUp(...mid(G.buttons.down));
  assert.equal(c.browser.scroll, G.visible - 1);
  const s = c.browser.scroll;
  c.pointerDown(listX, rowY(s + 2, s));
  c.pointerUp(listX, rowY(s + 2, s));
  await Promise.resolve();
  assert.deepEqual(loads, [`A:Track ${s + 3}`]);
  c.openFor(1);
  c.pointerDown(...mid(G.buttons.close));
  c.pointerUp(...mid(G.buttons.close));
  assert.equal(c.open, false);
});

test('mouse hover highlights the row under the pointer', () => {
  const { c } = controller();
  c.openFor(0);
  c.pointerMove(listX, rowY(3));
  assert.equal(c.hoverRow, 3);
  c.pointerMove(5, 5);
  assert.equal(c.hoverRow, null);
});

test('wheel and keyboard scroll, page and close', () => {
  const { c } = controller(40);
  c.openFor(0);
  assert.equal(c.wheel(G.rowH * 2), true);
  assert.equal(c.browser.scroll, 1);
  assert.equal(c.key('ArrowDown'), true);
  assert.equal(c.browser.scroll, 2);
  assert.equal(c.key('ArrowUp'), true);
  assert.equal(c.key('PageDown'), true);
  assert.equal(c.browser.scroll, 1 + G.visible - 1);
  assert.equal(c.key('PageUp'), true);
  assert.equal(c.browser.scroll, 1);
  assert.equal(c.key('x'), false, 'other keys are left alone');
  assert.equal(c.key('Escape'), true);
  assert.equal(c.open, false);
});

test('loading a new folder while the browser is open keeps the scroll valid', () => {
  const { c } = controller(40);
  c.openFor(0);
  c.browser.scroll = 30;
  c.setTracks(tracks(12));
  assert.ok(c.browser.scroll <= Math.max(0, 12 - G.visible));
  assert.equal(c.mapperView().count, 12);
});

test('the render state shows what is loaded in the deck so the list can mark it', () => {
  const { c, decks } = controller();
  decks[0].title = 'Track 3';
  c.openFor(0);
  assert.equal(c.renderState().loadedTitle, 'Track 3');
});

test('a click or tap on EJECT opens the browser for that deck (no hand needed)', () => {
  const { c } = controller();
  const d = layout(W, H).decks;
  assert.deepEqual(c.tapDevice(...mid(d[1].eject)), { kind: 'eject', deck: 1 });
  assert.equal(c.open, true);
  assert.equal(c.browser.deck, 1);
});

test('a click or tap on START/STOP is reported for the page to act on, and nothing else opens', () => {
  const { c } = controller();
  const d = layout(W, H).decks;
  assert.deepEqual(c.tapDevice(...mid(d[0].play)), { kind: 'play', deck: 0 });
  assert.equal(c.open, false);
  assert.equal(c.tapDevice(5, 5), null);
  assert.equal(c.tapDevice(W / 2, H / 2), null, 'the mixer is not clickable');
});

test('while the browser is open, taps go to the browser and EJECT/START-STOP taps are ignored', () => {
  const { c } = controller();
  c.openFor(0);
  const d = layout(W, H).decks;
  assert.equal(c.tapDevice(...mid(d[1].eject)), null);
  assert.equal(c.browser.deck, 0, 'the other deck did not take over');
});

test('a click or tap on the VINYL/BEND key is reported for the page to act on', () => {
  const { c } = controller();
  const d = layout(W, H).decks;
  assert.deepEqual(c.tapDevice(...mid(d[0].mode)), { kind: 'mode', deck: 0 });
  assert.deepEqual(c.tapDevice(...mid(d[1].mode)), { kind: 'mode', deck: 1 });
  assert.equal(c.open, false);
});

test('tapping CUE on the device is reported for the caller, and does not open the browser', () => {
  const { c } = controller();
  const d = layout(W, H).decks;
  assert.deepEqual(c.tapDevice(...mid(d[1].cue)), { kind: 'cue', deck: 1 });
  assert.equal(c.open, false);
});

test('tapping the time readout on the device is reported (to switch remaining / elapsed)', () => {
  const { c } = controller();
  const d = layout(W, H).decks;
  assert.deepEqual(c.tapDevice(...mid(d[0].time)), { kind: 'time', deck: 0 });
  assert.equal(c.open, false);
});

// ---- the browser opens on the loaded track, and tracks that were played are marked
test('opening the browser scrolls to the track loaded in that deck (in the middle of the list), and not otherwise', () => {
  const { c, decks } = controller(60);
  c.openFor(0);
  assert.equal(c.browser.scroll, 0, 'nothing loaded from the list: the top');
  c.close();
  decks[1].trackFile = { name: 't40.mp3' }; // the same file as track 41
  c.openFor(1);
  const visible = c.browser.visible;
  assert.ok(Math.abs(c.browser.scroll - (40 - (visible - 1) / 2)) < 1e-9, `${c.browser.scroll}`);
  assert.ok(40 >= c.browser.scroll && 40 <= c.browser.scroll + visible, 'the loaded row is on screen');
  c.close();
  decks[0].trackFile = { name: 't1.mp3' };
  c.openFor(0);
  assert.equal(c.browser.scroll, 0, 'near the top: not scrolled past it');
  c.close();
  decks[0].trackFile = { name: 't59.mp3' };
  c.openFor(0);
  assert.equal(c.browser.scroll, c.browser.maxScroll, 'near the end: as far as the list goes');
});

test('a track counts as played after 30 seconds of it have been listened to, not before', () => {
  const { c, decks } = controller(5);
  const d = Object.assign(decks[0], { trackFile: { name: 't2.mp3' }, duration: 200, time: 0, playing: false });
  const run = (from, to) => {
    d.playing = true;
    for (let t = from; t <= to; t += 0.05) {
      d.time = t;
      c.tick();
    }
  };
  run(0, 25); // 25 s
  assert.equal(c.isPlayed(c.tracks[2]), false);
  run(25, 32); // past 30 s
  assert.equal(c.isPlayed(c.tracks[2]), true);
  assert.equal(c.isPlayed(c.tracks[3]), false, 'only that track');
});

test('only listening counts: jumps, scrubbing and a paused deck do not', () => {
  const { c, decks } = controller(5);
  const d = Object.assign(decks[0], { trackFile: { name: 't0.mp3' }, duration: 100, time: 0, playing: true });
  d.time = 0;
  c.tick();
  d.time = 90; // a jump (a click on a position, a scratch to the end)
  c.tick();
  d.time = 95;
  c.tick();
  assert.equal(c.isPlayed(c.tracks[0]), false, 'a jump is not listening');
  d.playing = false;
  for (let t = 0; t < 60; t += 0.05) {
    d.time = t;
    c.tick();
  }
  assert.equal(c.isPlayed(c.tracks[0]), false, 'paused is not listening');
  d.playing = true;
  for (let t = 0; t < 32; t += 0.05) {
    d.time = t;
    c.tick();
  }
  assert.equal(c.isPlayed(c.tracks[0]), true, 'thirty-one seconds, played');
});

test('loading another track starts the count again, a played track stays played, and demo loops are never marked', () => {
  const { c, decks } = controller(5);
  const d = Object.assign(decks[0], { trackFile: { name: 't0.mp3' }, duration: 100, time: 0, playing: true });
  for (let t = 0; t < 20; t += 0.05) {
    d.time = t;
    c.tick();
  }
  d.trackFile = { name: 't1.mp3' }; // another track is loaded: the 20 s do not count for it
  d.time = 0;
  for (let t = 0; t < 20; t += 0.05) {
    d.time = t;
    c.tick();
  }
  assert.equal(c.isPlayed(c.tracks[0]), false);
  assert.equal(c.isPlayed(c.tracks[1]), false);
  for (let t = 20; t < 32; t += 0.05) {
    d.time = t;
    c.tick();
  }
  assert.equal(c.isPlayed(c.tracks[1]), true);
  d.trackFile = { name: 't0.mp3' };
  c.tick();
  assert.equal(c.isPlayed(c.tracks[1]), true, 'still played');
  const demo = Object.assign(decks[1], { trackFile: null, duration: 100, time: 0, playing: true });
  for (let t = 0; t < 80; t += 0.05) {
    demo.time = t;
    c.tick();
  }
  assert.equal(c.played.size, 1, 'the demo loop is not a library track');
});

test('a re-chosen folder (new File objects for the same files) keeps what was played, and the browser says which row is loaded or played', () => {
  const { c, decks } = controller(6);
  const d = Object.assign(decks[0], { trackFile: { name: 't3.mp3' }, duration: 10, time: 0, playing: true });
  for (let t = 0; t < 6; t += 0.05) {
    d.time = t;
    c.tick();
  }
  c.setTracks(tracks(6)); // the same names again, as new objects
  c.openFor(0);
  const ui = c.renderState();
  assert.equal(ui.rowState(c.tracks[3]), 'loaded', 'loaded in this deck');
  d.trackFile = null;
  assert.equal(c.renderState().rowState(c.tracks[3]), 'played', 'played this session');
  assert.equal(c.renderState().rowState(c.tracks[4]), null);
});

test('a very short track needs half of it, not 30 seconds', () => {
  const { c, decks } = controller(3);
  const d = Object.assign(decks[0], { trackFile: { name: 't1.mp3' }, duration: 20, time: 0, playing: true });
  for (let t = 0; t < 8; t += 0.05) {
    d.time = t;
    c.tick();
  }
  assert.equal(c.isPlayed(c.tracks[1]), false, '8 of 20 s');
  for (let t = 8; t < 11; t += 0.05) {
    d.time = t;
    c.tick();
  }
  assert.equal(c.isPlayed(c.tracks[1]), true, 'ten of twenty seconds');
});
