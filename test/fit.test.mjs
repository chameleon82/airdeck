import test from 'node:test';
import assert from 'node:assert/strict';
import { stageSize, wantedCameraSize } from '../src/fit.js';

test('a landscape camera in a landscape window: the stage has the camera\'s shape, as large as fits', () => {
  assert.deepEqual(stageSize({ videoW: 1280, videoH: 720, winW: 1920, winH: 1000 }), { w: 1778, h: 1000, aspect: 16 / 9, cameraTurned: false });
  const s = stageSize({ videoW: 640, videoH: 480, winW: 1000, winH: 800 });
  assert.ok(Math.abs(s.w / s.h - 4 / 3) < 0.01 && s.w <= 1000 && s.h <= 800);
});

test('a turned phone: a portrait camera picture in a landscape window does not make the equipment 9:16', () => {
  const s = stageSize({ videoW: 360, videoH: 640, winW: 2184, winH: 1968 }); // a big, nearly square inner screen
  assert.equal(s.cameraTurned, true);
  assert.ok(Math.abs(s.w / s.h - 16 / 9) < 0.01, `${s.w}x${s.h}`);
  assert.ok(s.w <= 2184 && s.h <= 1968);
  const phone = stageSize({ videoW: 480, videoH: 640, winW: 900, winH: 400 });
  assert.ok(phone.w > phone.h, 'landscape');
});

test('the other way round: a landscape picture in a portrait window gives a portrait stage', () => {
  const s = stageSize({ videoW: 1280, videoH: 720, winW: 400, winH: 900 });
  assert.equal(s.cameraTurned, true);
  assert.ok(s.w < s.h);
});

test('before the camera has a picture the stage is 16:9, and it always fits the window', () => {
  const s = stageSize({ videoW: 0, videoH: 0, winW: 1000, winH: 1000 });
  assert.ok(Math.abs(s.w / s.h - 16 / 9) < 0.01);
  for (const [vw, vh, ww, wh] of [[1280, 720, 2184, 1968], [360, 640, 2184, 1968], [640, 360, 500, 900], [1280, 720, 1, 1]]) {
    const r = stageSize({ videoW: vw, videoH: vh, winW: ww, winH: wh });
    assert.ok(r.w <= ww + 1 && r.h <= wh + 1, `${vw}x${vh} in ${ww}x${wh}: ${r.w}x${r.h}`);
  }
});

test('the camera is asked for the shape of the window', () => {
  assert.deepEqual(wantedCameraSize({ winW: 1200, winH: 800, coarse: false }), { width: 1280, height: 720 });
  assert.deepEqual(wantedCameraSize({ winW: 900, winH: 400, coarse: true }), { width: 640, height: 360 });
  assert.deepEqual(wantedCameraSize({ winW: 400, winH: 900, coarse: true }), { width: 360, height: 640 });
});
