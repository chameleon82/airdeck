import test from 'node:test';
import assert from 'node:assert/strict';
import { isAudioFile, trackTitle, sortTracks, tracksFromFileList, tracksFromDirectory, TrackBrowser, hitBrowser } from '../src/library.js';
import { layout } from '../src/gestures.js';

const file = (name, rel = '', type = '') => ({ name, type, webkitRelativePath: rel });

test('audio files are recognised by extension or mime type', () => {
  for (const n of ['a.mp3', 'B.WAV', 'c.m4a', 'd.flac', 'e.ogg', 'f.opus', 'g.aac', 'h.aiff']) assert.ok(isAudioFile(file(n)), n);
  assert.ok(isAudioFile(file('mystery', '', 'audio/mpeg')));
  for (const n of ['cover.jpg', 'notes.txt', 'song.mp3.bak', 'playlist.m3u']) assert.ok(!isAudioFile(file(n)), n);
});

test('titles are tidied for display', () => {
  assert.equal(trackTitle('01_Daft_Punk-Around_the_World.mp3'), '01 Daft Punk-Around the World');
  assert.equal(trackTitle('  spaced   out .WAV'), 'spaced out');
});

test('tracks sort naturally and case-insensitively, folders first', () => {
  const t = (title, folder = '') => ({ title, folder });
  const sorted = sortTracks([t('track 10'), t('Track 2'), t('b', 'Zed'), t('a', 'abc'), t('track 1')]);
  assert.deepEqual(sorted.map((x) => x.title), ['track 1', 'Track 2', 'track 10', 'a', 'b']);
});

test('a folder pick (webkitdirectory) keeps only audio, with the subfolder as the group', () => {
  const list = [
    file('x.mp3', 'Music/House/x.mp3'),
    file('top.mp3', 'Music/top.mp3'),
    file('cover.jpg', 'Music/House/cover.jpg'),
    file('y.wav', 'Music/Deep/Sub/y.wav'),
  ];
  const tracks = tracksFromFileList(list);
  assert.deepEqual(tracks.map((t) => [t.title, t.folder]), [['top', ''], ['y', 'Deep / Sub'], ['x', 'House']]);
  assert.equal(tracks[0].file, list[1]);
});

test('a plain multi-file pick (no folder info, e.g. Android) works too', () => {
  const tracks = tracksFromFileList([file('b.mp3'), file('a.mp3'), file('note.txt')]);
  assert.deepEqual(tracks.map((t) => t.title), ['a', 'b']);
  assert.ok(tracks.every((t) => t.folder === ''));
});

// A fake FileSystemDirectoryHandle.
const dir = (name, entries) => ({ kind: 'directory', name, async *values() { yield* entries; } });
const fileEntry = (name) => ({ kind: 'file', name, getFile: async () => file(name) });

test('a directory handle is walked recursively, skipping hidden folders and non-audio', async () => {
  const root = dir('Music', [
    fileEntry('one.mp3'),
    fileEntry('readme.txt'),
    dir('House', [fileEntry('two.flac'), dir('Deep', [fileEntry('three.wav')])]),
    dir('.Trash', [fileEntry('gone.mp3')]),
  ]);
  const tracks = await tracksFromDirectory(root);
  assert.deepEqual(tracks.map((t) => [t.title, t.folder]), [['one', ''], ['two', 'House'], ['three', 'House / Deep']]);
});

test('directory walking is bounded in depth and in count', async () => {
  const deep = dir('d0', [dir('d1', [dir('d2', [fileEntry('deep.mp3')])]), fileEntry('top.mp3')]);
  assert.deepEqual((await tracksFromDirectory(deep, { maxDepth: 1 })).map((t) => t.title), ['top']);
  const many = dir('m', Array.from({ length: 50 }, (_, i) => fileEntry(`t${i}.mp3`)));
  assert.equal((await tracksFromDirectory(many, { maxTracks: 10 })).length, 10);
});

test('browser model: scroll is clamped, pages move by a screenful, and short lists do not scroll', () => {
  const b = new TrackBrowser();
  b.show(1, 30, 8);
  assert.deepEqual([b.open, b.deck, b.scroll, b.maxScroll], [true, 1, 0, 22]);
  b.scrollBy(-5);
  assert.equal(b.scroll, 0);
  b.scrollBy(100);
  assert.equal(b.scroll, 22);
  b.scroll = 0;
  b.page(1);
  assert.equal(b.scroll, 7, 'one row of overlap');
  b.page(-1);
  assert.equal(b.scroll, 0);
  b.show(0, 3, 8);
  b.scrollBy(5);
  assert.equal(b.scroll, 0, 'everything fits, nothing to scroll');
  b.close();
  assert.equal(b.open, false);
});

test('browser geometry: a usable number of rows, everything inside the panel, buttons clear of the list', () => {
  for (const [w, h] of [[1280, 720], [1920, 1080], [1024, 768], [640, 360]]) {
    const g = layout(w, h).browser;
    assert.ok(g.visible >= 5, `${w}x${h}: ${g.visible} rows`);
    const inside = (r) => r.x0 >= g.panel.x0 && r.x1 <= g.panel.x1 && r.y0 >= g.panel.y0 && r.y1 <= g.panel.y1;
    assert.ok(inside(g.list), 'list in panel');
    for (const [name, r] of Object.entries(g.buttons)) {
      assert.ok(inside(r), `${name} in panel`);
      assert.ok(r.x0 >= g.list.x1 || r.y1 <= g.list.y0, `${name} does not cover the list`);
    }
    assert.ok(g.buttons.up.y1 < g.buttons.down.y0, 'page buttons do not overlap');
    assert.ok(g.rowH >= h * 0.07, 'rows are big enough to hit with a hand');
  }
});

test('hitBrowser tells rows, buttons and empty list space apart, respecting the scroll', () => {
  const [w, h] = [1280, 720];
  const g = layout(w, h).browser;
  const mid = (r) => [(r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2];
  assert.deepEqual(hitBrowser(w, h, ...mid(g.buttons.close), 0, 20), { kind: 'button', id: 'close' });
  assert.deepEqual(hitBrowser(w, h, ...mid(g.buttons.up), 0, 20), { kind: 'button', id: 'up' });
  assert.deepEqual(hitBrowser(w, h, ...mid(g.buttons.down), 0, 20), { kind: 'button', id: 'down' });
  const x = (g.list.x0 + g.list.x1) / 2;
  assert.deepEqual(hitBrowser(w, h, x, g.list.y0 + g.rowH * 0.5, 0, 20), { kind: 'row', index: 0 });
  assert.deepEqual(hitBrowser(w, h, x, g.list.y0 + g.rowH * 2.5, 0, 20), { kind: 'row', index: 2 });
  assert.deepEqual(hitBrowser(w, h, x, g.list.y0 + g.rowH * 2.5, 5, 20), { kind: 'row', index: 7 }, 'scrolled by 5 rows');
  assert.deepEqual(hitBrowser(w, h, x, g.list.y0 + g.rowH * 0.2, 2.5, 20), { kind: 'row', index: 2 }, 'half-row scroll');
  assert.deepEqual(hitBrowser(w, h, x, g.list.y0 + g.rowH * 0.7, 2.5, 20), { kind: 'row', index: 3 }, 'half-row scroll, further down');
  assert.deepEqual(hitBrowser(w, h, x, g.list.y0 + g.rowH * 4.5, 0, 3), { kind: 'list' }, 'below the last track');
  assert.equal(hitBrowser(w, h, 5, 5, 0, 20), null);
});
