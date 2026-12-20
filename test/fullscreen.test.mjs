import test from 'node:test';
import assert from 'node:assert/strict';
import { FullscreenKeeper } from '../src/fullscreen.js';

// A fake document and root element with controllable fullscreen behaviour.
function setup({ supported = true, allow = true } = {}) {
  const listeners = {};
  const doc = {
    fullscreenElement: null,
    addEventListener: (type, fn) => ((listeners[type] ??= new Set()).add(fn)),
    removeEventListener: (type, fn) => listeners[type]?.delete(fn),
  };
  const calls = { request: 0, lock: [] };
  const root = {};
  const state = { allow };
  if (supported) {
    root.requestFullscreen = async () => {
      calls.request++;
      if (!state.allow) throw new TypeError('Permissions check failed');
      doc.fullscreenElement = root;
      fire('fullscreenchange');
    };
  }
  doc.documentElement = root;
  const fire = (type) => [...(listeners[type] ?? [])].forEach((fn) => fn({ type }));
  const events = [];
  const keeper = new FullscreenKeeper({
    doc,
    root,
    lock: async (o) => calls.lock.push(o),
    onLost: () => events.push('lost'),
    onRestored: () => events.push('restored'),
  });
  const leaveFullscreen = () => {
    doc.fullscreenElement = null;
    fire('fullscreenchange');
  };
  const tap = () => fire('pointerup');
  return { keeper, doc, calls, events, state, fire, leaveFullscreen, tap, listeners };
}

test('enter goes fullscreen, locks landscape and remembers that fullscreen is wanted', async () => {
  const s = setup();
  assert.equal(await s.keeper.enter(), true);
  assert.equal(s.keeper.isFull, true);
  assert.deepEqual(s.calls.lock, ['landscape']);
  assert.equal(s.keeper.wanted, true);
  assert.deepEqual(s.events, ['restored']);
});

test('where fullscreen is unsupported (iOS Safari) nothing happens and nothing breaks', async () => {
  const s = setup({ supported: false });
  assert.equal(s.keeper.supported, false);
  assert.equal(await s.keeper.enter(), false);
  assert.equal(s.keeper.wanted, false);
  s.fire('fullscreenchange');
  assert.deepEqual(s.events, []);
});

test('if the browser refuses (no recent tap) enter reports false but still remembers the wish', async () => {
  const s = setup({ allow: false });
  assert.equal(await s.keeper.enter(), false);
  assert.equal(s.keeper.wanted, true);
  assert.deepEqual(s.calls.lock, [], 'no orientation lock without fullscreen');
});

test('a file chooser knocks the page out: tell the page, and return on the next tap', async () => {
  const s = setup();
  await s.keeper.enter();
  s.events.length = 0;
  s.keeper.willOpenDialog();
  s.leaveFullscreen(); // the chooser opened
  assert.deepEqual(s.events, ['lost'], 'the page can show a "go fullscreen" button');
  assert.equal(s.calls.request, 1, 'not re-requested without a tap');
  s.tap(); // the user taps the screen after choosing
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(s.calls.request, 2);
  assert.equal(s.keeper.isFull, true);
  assert.deepEqual(s.events, ['lost', 'restored']);
  assert.deepEqual(s.calls.lock, ['landscape', 'landscape'], 'landscape is locked again');
});

test('restore() right after the dialog closes returns immediately when the browser allows it', async () => {
  const s = setup();
  await s.keeper.enter();
  s.keeper.willOpenDialog();
  s.leaveFullscreen();
  assert.equal(await s.keeper.restore(), true);
  assert.equal(s.keeper.isFull, true);
  assert.equal(s.calls.request, 2);
});

test('if that first attempt is refused, the next tap still brings it back', async () => {
  const s = setup();
  await s.keeper.enter();
  s.keeper.willOpenDialog();
  s.leaveFullscreen();
  s.state.allow = false;
  assert.equal(await s.keeper.restore(), false);
  assert.equal(s.keeper.isFull, false);
  s.state.allow = true; // a tap grants the permission
  s.tap();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(s.keeper.isFull, true);
});

test('the tap listeners are one-shot: they are removed once fullscreen is back', async () => {
  const s = setup();
  await s.keeper.enter();
  s.keeper.willOpenDialog();
  s.leaveFullscreen();
  assert.equal([...s.listeners.pointerup].length, 1);
  s.tap();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal([...s.listeners.pointerup].length, 0);
  const before = s.calls.request;
  s.tap();
  s.tap();
  assert.equal(s.calls.request, before, 'later taps do nothing');
});

test('leaving fullscreen on purpose shows the button but does not fight the user with every tap', async () => {
  const s = setup();
  await s.keeper.enter();
  s.events.length = 0;
  s.leaveFullscreen(); // swipe down / back gesture, no dialog announced
  assert.deepEqual(s.events, ['lost']);
  s.tap();
  s.tap();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(s.calls.request, 1, 'taps alone do not re-enter');
  assert.equal(await s.keeper.enter(), true, 'the button does');
});

test('willOpenDialog does nothing unless fullscreen is wanted and active', async () => {
  const s = setup();
  s.keeper.willOpenDialog();
  assert.equal(s.keeper.expectLoss, false);
  await s.keeper.enter();
  s.keeper.willOpenDialog();
  assert.equal(s.keeper.expectLoss, true);
  s.leaveFullscreen();
  await s.keeper.restore();
  assert.equal(s.keeper.expectLoss, false, 'cleared once fullscreen is back');
});

test('a keeper that never entered fullscreen ignores fullscreen changes', () => {
  const s = setup();
  s.doc.fullscreenElement = s.doc.documentElement;
  s.fire('fullscreenchange');
  s.doc.fullscreenElement = null;
  s.fire('fullscreenchange');
  assert.deepEqual(s.events, ['restored'], 'only the entering is reported, never a "lost"');
});
