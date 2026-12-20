import test from 'node:test';
import assert from 'node:assert/strict';
import { handsOverRect } from '../src/overlap.js';
import fs from 'node:fs';

const stageBox = { left: 100, top: 0, width: 1280, height: 720, right: 1380, bottom: 720 };
const size = { w: 1280, h: 720 };
// the camera view: bottom right of the page, 256 x 144
const inset = { left: 1100, right: 1356, top: 500, bottom: 644 };
const hand = (p, extra = {}) => ({ track: { p, pad: { x: 0, y: 0 } }, points: Array.from({ length: 21 }, () => ({ x: 0, y: 0 })), ...extra });

test('a hand whose cursor is over the camera view is over it (stage pixels are mapped onto the page)', () => {
  assert.equal(handsOverRect([hand({ x: 1100, y: 560 })], inset, stageBox, size), true); // x 1100 + 100 = 1200 on the page
  assert.equal(handsOverRect([hand({ x: 300, y: 300 })], inset, stageBox, size), false);
  assert.equal(handsOverRect([], inset, stageBox, size), false);
  assert.equal(handsOverRect([hand({ x: 1100, y: 560 })], null, stageBox, size), false);
});

test('a margin around it counts, the touch point and the index fingertip count, and the page scale is respected', () => {
  assert.equal(handsOverRect([hand({ x: 990, y: 560 })], inset, stageBox, size, 28), true, '10 px short of the left edge on the page');
  assert.equal(handsOverRect([hand({ x: 800, y: 560 })], inset, stageBox, size, 28), false);
  const pad = hand({ x: 0, y: 0 });
  pad.track.pad = { x: 1100, y: 560 };
  assert.equal(handsOverRect([pad], inset, stageBox, size), true, 'a flat hand touching there');
  const tip = hand({ x: 0, y: 0 });
  tip.points[8] = { x: 1100, y: 560 };
  assert.equal(handsOverRect([tip], inset, stageBox, size), true, 'a fingertip there');
  // the stage drawn at half its size on the page: the same stage point lands elsewhere
  const half = { left: 0, top: 0, width: 640, height: 360, right: 640, bottom: 360 };
  assert.equal(handsOverRect([hand({ x: 1100, y: 560 })], inset, half, size), false);
});

test('the camera view fades while a hand is over it, lets mouse clicks through, and never blocks the equipment', () => {
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /#inset \{[^}]*pointer-events: none/);
  assert.match(html, /#inset \{[^}]*transition: opacity/);
  const main = fs.readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  assert.match(main, /handsOverRect\(state\?\.hands/);
  assert.match(main, /inset\.style\.opacity = over \? '0\.1' : '1'/);
});
