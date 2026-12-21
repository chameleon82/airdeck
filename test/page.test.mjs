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

test('on every screen the controls fold behind the menu button', () => {
  assert.match(html, /id="menuBtn"/);
  const base = css.slice(0, css.indexOf('@media'));
  assert.match(base, /#menuBtn:not\(\[hidden\]\)\s*\{\s*display:\s*block/);
  assert.match(base, /#controls\s*\{[^}]*display:\s*none/);
  assert.match(base, /#controls\.open\s*\{\s*display:\s*flex/);
});

test('debug info can be switched off (and is remembered)', () => {
  assert.match(html, /id="debug" type="checkbox"/);
  const main = fs.readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  assert.match(main, /localStorage\.setItem\('debug'/);
  assert.match(main, /hud\.textContent = debug\.checked \? full : warn/);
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
  const start = main.slice(main.indexOf('async function start('));
  assert.ok(start.indexOf('fullscreen.enter()') > -1 && start.indexOf('fullscreen.enter()') < start.indexOf('await'), 'called before any await, so it is still inside the tap');
  const hands = fs.readFileSync(new URL('../src/hands.js', import.meta.url), 'utf8');
  assert.match(hands, /isCoarse\(\)[\s\S]*640[\s\S]*360/);
  const audio = fs.readFileSync(new URL('../src/audio.js', import.meta.url), 'utf8');
  const create = audio.slice(audio.indexOf('export async function createAudio'));
  assert.ok(create.indexOf('ctx.resume()') > create.indexOf('new AudioContext') && create.indexOf('ctx.resume()') < create.indexOf('await'), 'audio resumed synchronously in the tap');
});

test('the folder choosers announce themselves to the fullscreen keeper and ask it to restore afterwards', () => {
  const main = fs.readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  assert.match(main, /willOpenDialog\(\)[\s\S]{0,120}showDirectoryPicker|fullscreen\.willOpenDialog\(\); \/\/ the chooser/);
  assert.ok((main.match(/fullscreen\.restore\(\)/g) ?? []).length >= 2, 'restored after the folder chooser and the folder picker');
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

test('every calibration step has a picture card in the panel', async () => {
  const { STEPS } = await import('../src/calibration.js');
  for (const step of STEPS) assert.match(html, new RegExp(`id="cpCard-${step}"`), step);
});

test('the page has a favicon: a real .ico with 16, 32 and 48 pixel images', () => {
  assert.match(html, /<link rel="icon" href="favicon\.ico"/);
  const ico = fs.readFileSync(new URL('../favicon.ico', import.meta.url));
  assert.equal(ico.readUInt16LE(0), 0, 'reserved');
  assert.equal(ico.readUInt16LE(2), 1, 'an icon file');
  const count = ico.readUInt16LE(4);
  const sizes = [];
  for (let i = 0; i < count; i++) {
    const e = 6 + i * 16;
    sizes.push(ico[e]);
    const len = ico.readUInt32LE(e + 8);
    const off = ico.readUInt32LE(e + 12);
    assert.equal(ico.subarray(off, off + 8).toString('latin1'), '\x89PNG\r\n\x1a\n', 'a PNG image');
    assert.ok(off + len <= ico.length);
  }
  assert.deepEqual(sizes, [16, 32, 48]);
});

test('BPM can be switched off (and is remembered), and the tempo readout still works without it', () => {
  assert.match(html, /id="showBpm" type="checkbox"/);
  const main = fs.readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  assert.match(main, /localStorage\.setItem\('bpm'/);
  assert.match(main, /stage\.showBpm = showBpm\.checked/);
  const scene = fs.readFileSync(new URL('../src/scene.js', import.meta.url), 'utf8');
  assert.match(scene, /this\.showBpm \? decks\[i\]\?\.bpm : null/);
});

test('the centre of the mixer can show the level meter or waveforms, chosen in the menu', () => {
  assert.match(html, /id="center"[\s\S]*?value="meter"[\s\S]*?value="wave"/);
  const main = fs.readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  assert.match(main, /localStorage\.setItem\('center'/);
  assert.match(main, /stage\.center = centreSel\.value/);
});

test('the first screen explains the three steps, and music can be chosen before starting', () => {
  const intro = html.slice(html.indexOf('id="intro"'), html.indexOf('id="fsBtn"'));
  assert.match(intro, /class="steps"/);
  assert.match(intro, /Choose your music/);
  assert.match(intro, /id="introMusic"/);
  assert.match(intro, /id="musicStatus"/);
  assert.match(intro, /Press Start/);
  assert.match(intro, /Play with your hands/);
  assert.match(intro, /<details class="more">/);
  const main = fs.readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  assert.match(main, /\$\('introMusic'\)\.addEventListener\('click', chooseMusic\)/);
  assert.match(main, /if \(chosenTracks\) music\.setTracks\(chosenTracks\)/);
  assert.match(main, /music\?\.setTracks\(tracks\)/);
});

test('the time readout switches between remaining and elapsed from hands, mouse and touch', () => {
  const main = fs.readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  assert.match(main, /state\.presses\.time\[i\]\) timeRemaining\[i\] = !timeRemaining\[i\]/);
  assert.match(main, /time: \(d\) => \(timeRemaining\[d\] = !timeRemaining\[d\]\)/, 'and from touch and the mouse');
  assert.match(main, /const timeRemaining = \[true, true\]/);
});

test('the page shows which version it is, on the first screen and in the debug line', () => {
  assert.match(html, /id="build"/);
  const main = fs.readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  assert.match(main, /import \{ BUILD \} from '\.\/version\.js'/);
  assert.match(main, /\$\('build'\)\.textContent = `version: \$\{BUILD\}`/);
  assert.match(main, /`\$\{BUILD\} · surface/);
  assert.match(fs.readFileSync(new URL('../src/version.js', import.meta.url), 'utf8'), /export const BUILD = '/);
});

test('the touchscreen: pointer events drive the device, and a touch-only start needs no camera', () => {
  const main = fs.readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  assert.match(main, /touch\?\.down\(e\.pointerId/);
  assert.match(main, /touch\?\.move\(e\.pointerId/);
  assert.match(main, /touch\?\.up\(e\.pointerId/);
  assert.match(main, /pointercancel/);
  assert.match(main, /start\('touch'\)/);
  assert.match(main, /if \(touchOnly\) \{\s*tracker = noTracker/);
  assert.match(html, /id="startTouch"/);
  assert.match(css, /body\.touch-only \.hand-only \{ display: none !important/);
  assert.match(rule('#overlay'), /touch-action:\s*none/);
});

test('menu items about the hands are hidden in touch-only mode', () => {
  for (const id of ['delegate', 'surface', 'calib', 'resetCalib', 'pinch', 'showCam', 'margin', 'hints']) {
    const own = html.match(new RegExp(`<[^>]*id="${id}"[^>]*>`))[0]; // the element itself
    const wrapper = html.match(new RegExp(`<label[^>]*>(?:(?!</label>)[\\s\\S])*id="${id}"`))?.[0] ?? ''; // or the label around it
    assert.ok(/hand-only/.test(own) || /hand-only/.test(wrapper), `${id} is marked hand-only`);
  }
});

test('a track that loads is not announced with a popup (only a failed load is)', () => {
  const main = fs.readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  const onLoad = main.slice(main.indexOf('music.onLoad = '), main.indexOf('if (chosenTracks) music.setTracks'));
  assert.doesNotMatch(onLoad, /say\([^)]*Loaded/);
  assert.match(onLoad, /else say\(audio\.decks\[deck\]\.error/);
  assert.match(onLoad, /noteText = `loaded/);
});

test('the fullscreen button is a small corner button that hides itself and never covers the first screen or the controls', () => {
  assert.match(html, /<button id="fsBtn" hidden[^>]*>⛶<\/button>/);
  const fs_ = rule('#fsBtn');
  assert.match(fs_, /top:/);
  assert.match(fs_, /right:/);
  assert.doesNotMatch(fs_, /bottom:/);
  assert.doesNotMatch(fs_, /left: 50%/);
  assert.match(fs_, /width:\s*44px/);
  const main = fs.readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  assert.match(main, /if \(!\$\('intro'\)\.hidden\) return;/);
  assert.match(main, /setTimeout\(\(\) => \(fsBtn\.hidden = true\), 5000\)/);
});

test('the message after Start is up for seven seconds, not longer', () => {
  const main = fs.readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  const after = main.slice(main.indexOf("stage.setQuality('low');"), main.indexOf("addEventListener('resize', fit)"));
  assert.match(after, /\n    7000,\n  \);/);
  assert.doesNotMatch(after, /14000/);
});

test('turning the device: the stage is refitted on window, orientation and camera-picture changes, and the camera is asked for the right shape', () => {
  const main = fs.readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  assert.match(main, /addEventListener\('resize', fit\)/);
  assert.match(main, /video\.addEventListener\('resize', fit\)/);
  assert.match(main, /screen\.orientation\?\.addEventListener\?\.\('change'/);
  assert.match(main, /applyConstraints/);
  assert.match(main, /stageSize\(\{ videoW: vw, videoH: vh, winW: innerWidth, winH: innerHeight \}\)/);
  assert.match(main, /if \(fitKey !== /, 'checked every frame too');
});
