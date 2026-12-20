import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// Static checks on index.html for the things that make the page usable on a phone. They can't prove it looks
// right, but they stop a later edit from quietly bringing back the bugs that trapped the Start button.
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const css = html.match(/<style>([\s\S]*?)<\/style>/)[1];
const rule = (selector) => {
  const m = css.match(new RegExp(`(^|\\n)\\s*${selector.replace(/[.#]/g, '\\$&')}\\s*\\{([^}]*)\\}`));
  return m ? m[2] : '';
};

test('viewport meta is set for phones', () => {
  assert.match(html, /<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"/);
});

test('the intro screen scrolls by itself, and Start is pinned inside it', () => {
  assert.match(rule('#intro'), /overflow-y:\s*auto/);
  assert.match(rule('#intro'), /position:\s*fixed/);
  assert.match(rule('.intro-bar'), /position:\s*sticky/);
  assert.match(rule('.intro-bar'), /bottom:\s*0/);
  const bar = html.indexOf('class="intro-bar"');
  assert.ok(bar > html.indexOf('id="intro"') && html.indexOf('id="start"') > bar, 'Start button is inside the sticky bar');
  assert.ok(html.indexOf('id="start"') < html.indexOf('id="rotate"'), 'and it is part of the intro, not a later block');
});

test('portrait phones get a "turn to landscape" screen', () => {
  assert.match(html, /id="rotate"/);
  assert.match(css, /@media \(orientation: portrait\) and \(max-width: 900px\)\s*\{\s*#rotate\s*\{\s*display:\s*flex/);
});

test('on small screens the controls fold behind a menu button', () => {
  assert.match(html, /id="menuBtn"/);
  const small = css.slice(css.indexOf('@media (max-width: 900px), (max-height: 560px)'));
  assert.match(small, /#menuBtn:not\(\[hidden\]\)\s*\{\s*display:\s*block/);
  assert.match(small, /#controls\s*\{[^}]*display:\s*none/);
  assert.match(small, /#controls\.open\s*\{\s*display:\s*flex/);
});

test('the hidden attribute still wins over display rules', () => {
  assert.match(css, /\[hidden\]\s*\{\s*display:\s*none\s*!important/);
});

test('the page height follows the visible area on mobile browsers (dvh) and does not scroll the body', () => {
  assert.match(rule('html, body'), /height:\s*100dvh/);
  assert.match(rule('html, body'), /overflow:\s*hidden/);
});

test('phones start fullscreen/landscape from the Start tap and use a lighter camera stream', () => {
  const main = fs.readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  const start = main.slice(main.indexOf('async function start()'));
  assert.ok(start.indexOf('fullscreen.enter()') > -1 && start.indexOf('fullscreen.enter()') < start.indexOf('await'), 'called before any await, so it is still inside the tap');
  const hands = fs.readFileSync(new URL('../src/hands.js', import.meta.url), 'utf8');
  assert.match(hands, /isCoarse\(\)[\s\S]*640[\s\S]*360/);
  const audio = fs.readFileSync(new URL('../src/audio.js', import.meta.url), 'utf8');
  const create = audio.slice(audio.indexOf('export async function createAudio'));
  assert.ok(create.indexOf('ctx.resume()') > create.indexOf('new AudioContext') && create.indexOf('ctx.resume()') < create.indexOf('await'), 'audio resumed synchronously in the tap');
});

test('file choosers announce themselves to the fullscreen keeper and ask it to restore afterwards', () => {
  const main = fs.readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  assert.match(main, /willOpenDialog\(\)[\s\S]{0,120}showDirectoryPicker|fullscreen\.willOpenDialog\(\); \/\/ the chooser/);
  assert.ok((main.match(/fullscreen\.restore\(\)/g) ?? []).length >= 3, 'restored after the folder chooser, the folder picker and the single-file choosers');
  assert.match(main, /\$\(`file\$\{i\}`\)\.addEventListener\('click', \(\) => fullscreen\.willOpenDialog\(\)\)/);
  assert.match(html, /id="fsBtn"/);
});

test('there are no Threading or Quality settings: the detector is always in the background and drawing is always light', () => {
  assert.doesNotMatch(html, /id="threading"/);
  assert.doesNotMatch(html, /id="quality"/);
  const main = fs.readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  assert.match(main, /stage\.setQuality\('low'\)/);
  assert.doesNotMatch(main, /threadingSel|qualitySel|savedThreading/);
  const worker = fs.readFileSync(new URL('../src/hands-worker.js', import.meta.url), 'utf8');
  assert.doesNotMatch(worker, /threading\s*[=:]/);
});
