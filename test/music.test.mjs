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
