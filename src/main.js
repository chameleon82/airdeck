import { createAudio } from './audio.js';
import { HandTracker, HAND_CONNECTIONS } from './hands.js';
import { createTracker } from './hands-worker.js';
import { GestureMapper, analyzeHand, NEAR_CM, FAR_CM } from './gestures.js';
import { Calibration, CLOSED_ZONE_MAX, OPEN_ZONE_MIN, TWIST_TARGET } from './calibration.js';
import { Stage } from './scene.js';
import { FullscreenKeeper } from './fullscreen.js';
import { MusicController } from './music.js';
import { tracksFromDirectory, tracksFromFileList, trackTitle } from './library.js';

const $ = (id) => document.getElementById(id);
const video = $('video');
const stageEl = $('stage');
const hud = $('hud');
const status = $('status');

let tracker = new HandTracker(video); // replaced by createTracker() when Start is tapped
const mapper = new GestureMapper();
const stage = new Stage($('bg'), $('gl'), $('overlay'));

let audio = null;
let music = null; // the library and the on-screen track browser (created with the audio)
let noteText = '';
let noteUntil = 0;
const toastEl = $('toast');
let toastTimer = 0;
const say = (msg, ms = 7000) => {
  noteText = msg;
  noteUntil = performance.now() + ms;
  toastEl.textContent = msg;
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toastEl.hidden = true), ms);
};
let state = null;
let fps = 0;
let lastDetect = 0;
let drawMs = 0; // average time spent drawing a frame
let loopFps = 0; // frames drawn per second (the cam figure below is detections per second)
let lastLoop = 0;

function fit() {
  const vw = video.videoWidth || 1280;
  const vh = video.videoHeight || 720;
  const s = Math.min(innerWidth / vw, innerHeight / vh);
  const w = Math.round(vw * s);
  const h = Math.round(vh * s);
  stageEl.style.width = `${w}px`;
  stageEl.style.height = `${h}px`;
  stage.resize(w, h);
  inset.height = Math.round((inset.width * vh) / vw); // keep the inset in the camera's aspect ratio
}

function togglePlay(i) {
  audio.decks[i].togglePlay();
  $(`play${i}`).textContent = `${audio.decks[i].playing ? 'Pause' : 'Play'} ${'AB'[i]}`;
}

const coarse = matchMedia('(pointer: coarse)').matches;
// The hand model always runs on a background thread (the main thread is only a fallback if that can't start).
const makeTracker = (pref) =>
  createTracker(video, {
    pref,
    verdict: localStorage.getItem('gpuVerdict'),
    onVerdict: (v) => localStorage.setItem('gpuVerdict', v),
  });
const savedDelegate = ['auto', 'gpu', 'cpu'].includes(localStorage.getItem('delegate')) ? localStorage.getItem('delegate') : 'auto';

// Phones: fullscreen and landscape. The keeper (fullscreen.js) re-enters fullscreen after a file chooser knocks the page
// out of it, on the next tap, and the button below is the obvious way to do it by hand.
const fsBtn = $('fsBtn');
const fullscreen = new FullscreenKeeper({
  doc: document,
  onLost: () => (fsBtn.hidden = false),
  onRestored: () => (fsBtn.hidden = true),
});
fsBtn.addEventListener('click', () => fullscreen.enter());

async function start() {
  if (coarse) fullscreen.enter(); // called straight from the Start tap: browsers only allow fullscreen from a tap
  $('start').disabled = true;
  try {
    status.textContent = 'Rendering demo tracks…';
    audio = await createAudio();
    music = new MusicController({ decks: audio.decks, size: () => ({ w: stage.w, h: stage.h }) });
    music.onLoad = (deck, title, ok) => {
      $(`play${deck}`).textContent = `Play ${'AB'[deck]}`;
      say(ok ? `Loaded “${title}” into deck ${'AB'[deck]}. Press START/STOP to play it.` : audio.decks[deck].error, ok ? 6000 : 10000);
    };
    status.textContent = 'Starting camera + loading hand model…';
    tracker = await makeTracker(savedDelegate);
  } catch (err) {
    console.error(err);
    status.textContent = `Error: ${err.message}`;
    $('start').disabled = false;
    return;
  }
  $('intro').hidden = true;
  $('controls').hidden = false;
  $('menuBtn').hidden = false;
  fit();
  stage.setQuality('low'); // always the light drawing mode: lower resolution, no blurred glows, overlay at ~30 fps
  say('To play your own music: open the menu, choose “Music folder…”, then tap EJECT on a deck. (EJECT works with a pinch, a mouse click or a tap.)', 14000);
  addEventListener('resize', fit);
  addEventListener('orientationchange', () => setTimeout(fit, 300)); // phones report the new size a moment late
  togglePlay(0);
  requestAnimationFrame(loop);
}

function loop(now) {
  requestAnimationFrame(loop);
  const { decks, mixer } = audio;

  const detected = tracker.detect();
  if (calib) stepCalibration(now, detected);
  if (detected && !calib) {
    fps += 0.1 * (1000 / Math.max(now - lastDetect, 1) - fps);
    lastDetect = now;
    mapper.browser = music.mapperView(); // while the track browser is open, hands only act on it
    state = mapper.update(detected.landmarks, now / 1000, { w: stage.w, h: stage.h }, detected.world);
    music.applyUi(state.ui);
    decks.forEach((deck, i) => {
      if (state.presses.eject[i]) music.openFor(i);
      if (state.presses.play[i]) togglePlay(i);
      deck.control({ grabbed: state.grabbed[i], jogRate: state.jogRate[i], pitch: state.pitch[i], nudge: state.nudge[i] });
    });
    mixer.apply(state.mixer);
  }

  const browserView = music.renderState();
  if (browserView) browserView.loading = decks[music.browser.deck].loading;
  const drawStart = performance.now();
  if (!inset.hidden) drawInset();
  stage.render({
    angles: decks.map((d) => d.angle),
    state,
    playing: decks.map((d) => d.playing),
    levels: mixer.levels(),
    decks: decks.map((d) => ({ title: d.title, loading: d.loading, error: d.error, justLoaded: now - d.loadedAt < 2500 })),
    browser: browserView,
  });
  drawMs += 0.1 * (performance.now() - drawStart - drawMs);
  loopFps += 0.1 * (1000 / Math.max(now - lastLoop, 1) - loopFps);
  lastLoop = now;

  const reaches = (state?.hands ?? []).map((hd) => `${hd.cm.toFixed(0)}cm`).join('/');
  const pinches = (state?.hands ?? []).map((hd) => hd.pinchRatio.toFixed(2)).join('/');
  const idle = tracker.landmarker && tracker.stats.lastAt && now - tracker.stats.lastAt > 2000;
  const warn = tracker.error ? ` · ⚠ ${tracker.error}` : idle ? ' · ⚠ no camera frames reaching the detector' : !tracker.stats.frames ? ' · waiting for the first frame…' : '';
  hud.textContent =
    `${tracker.label ?? '…'} f${tracker.stats.frames}/h${tracker.stats.withHands} · cam ${fps.toFixed(0)} fps · infer ${tracker.inferMs.toFixed(0)} ms · draw ${drawMs.toFixed(0)} ms @${loopFps.toFixed(0)} fps · dist ${reaches || '-'} · pinch ${pinches || '-'} (on <${mapper.pinchOn.toFixed(2)}) · ` +
    decks
      .map((d, i) => `${'AB'[i]} ${d.rate.toFixed(2)}x ${((state?.pitch[i] ?? 0) * 100).toFixed(1)}%${state?.grabbed[i] ? ' GRAB' : ''}`)
      .join(' · ') + warn + (tracker.note ? ` · ℹ ${tracker.note}` : '') + (noteText && now < noteUntil ? ` · ♪ ${noteText}` : '');
}

// Margin: the screen shows only the central crop of the camera frame (see DEFAULT_MARGIN in gestures.js)
const margin = $('margin');
const savedMargin = localStorage.getItem('margin');
if (savedMargin !== null && savedMargin !== '') mapper.margin = Number(savedMargin);
margin.value = mapper.margin;
const applyMargin = () => {
  mapper.margin = Number(margin.value);
  $('marginVal').textContent = `${(mapper.margin * 100).toFixed(0)}%`;
};
applyMargin();
margin.addEventListener('input', () => {
  applyMargin();
  localStorage.setItem('margin', margin.value);
});

// Optional inset showing the full camera frame (mirrored), the screen's area, and the tracked hands
const inset = $('inset');
const ictx = inset.getContext('2d');
const showCam = $('showCam');
showCam.checked = localStorage.getItem('showCam') === '1';
const applyInset = () => {
  inset.hidden = !showCam.checked;
  localStorage.setItem('showCam', showCam.checked ? '1' : '0');
};
applyInset();
showCam.addEventListener('change', applyInset);

function drawInset() {
  const iw = inset.width;
  const ih = inset.height;
  ictx.save();
  ictx.scale(-1, 1);
  ictx.drawImage(video, -iw, 0, iw, ih);
  ictx.restore();
  ictx.fillStyle = 'rgba(0,0,0,0.35)'; // dim everything outside the screen's area
  const m = mapper.margin;
  const [x, y, cw, ch] = [m * iw, m * ih, (1 - 2 * m) * iw, (1 - 2 * m) * ih];
  ictx.fillRect(0, 0, iw, y);
  ictx.fillRect(0, y + ch, iw, ih - y - ch);
  ictx.fillRect(0, y, x, ch);
  ictx.fillRect(x + cw, y, iw - x - cw, ch);
  ictx.strokeStyle = '#ffd34c';
  ictx.lineWidth = 2;
  ictx.strokeRect(x, y, cw, ch);
  for (const hand of state?.hands ?? []) {
    ictx.fillStyle = hand.active ? '#5ad1ff' : hand.zone === 'near' ? '#ff6b6b' : '#aaa';
    for (const p of hand.lm) ictx.fillRect((1 - p.x) * iw - 1.5, p.y * ih - 1.5, 3, 3);
  }
}

// Pinch strictness: the thumb-index gap (as a fraction of palm length) below which a pinch starts
const pinch = $('pinch');
const savedPinch = Number(localStorage.getItem('pinchOn'));
if (savedPinch > 0) mapper.pinchOn = savedPinch;
pinch.value = mapper.pinchOn;
const showPinch = () => ($('pinchVal').textContent = mapper.pinchOn.toFixed(2));
showPinch();
pinch.addEventListener('input', () => {
  mapper.pinchOn = Number(pinch.value);
  localStorage.setItem('pinchOn', pinch.value);
  showPinch();
});

// Guided calibration (logic in calibration.js): distance, pinch, open, twist. A panel shows each pose, a live view of
// the hand, and a gauge with the target zone. The controls are frozen meanwhile so practice moves don't change anything.
const cp = {
  panel: $('calibPanel'),
  step: $('cpStep'),
  title: $('cpTitle'),
  hand: $('cpHand'),
  zone: $('cpZone'),
  marks: $('cpMarks'),
  marker: $('cpMarker'),
  endL: $('cpEndL'),
  endR: $('cpEndR'),
  reading: $('cpReading'),
  fill: $('cpFill'),
  msg: $('cpMsg'),
  done: $('cpDone'),
};
const cpCtx = cp.hand.getContext('2d');
let calib = null;
const deg = (rad) => `${Math.abs((rad * 180) / Math.PI).toFixed(0)}°`;
const CP_TITLES = {
  distance: 'Hold your hands where you will play, about 30–40 cm from the camera',
  closed: 'Pinch: touch your thumb and index fingertips together',
  open: 'Open: spread your thumb and index finger wide apart',
  twist: 'Twist: keep pinching and turn your hand left and right, as far as is comfortable',
  done: 'Calibrated',
  failed: 'That did not work, try again',
};
// What the gauge shows in each step: its range, the target zone, and the labels at both ends.
const PINCH_ENDS = ['0 = fingertips touching', '1 = wide apart'];
const GAUGES = {
  distance: { lo: 15, hi: 70, zone: () => [NEAR_CM, FAR_CM], ends: ['15 cm (too close)', '70 cm (far)'] },
  closed: { lo: 0, hi: 1, zone: () => [0, CLOSED_ZONE_MAX], ends: PINCH_ENDS },
  open: { lo: 0, hi: 1, zone: () => [OPEN_ZONE_MIN, 1], ends: PINCH_ENDS },
  twist: { lo: -1.6, hi: 1.6, zone: (c) => (c.range ? [c.range.min, c.range.max] : null), ends: ['◄ turn left', 'turn right ►'] },
};

function openCalibration() {
  if (!audio) return;
  calib = new Calibration();
  mapper.update([], performance.now() / 1000, { w: stage.w, h: stage.h }); // let go of anything held
  cp.panel.hidden = false;
  cp.done.hidden = true;
  renderCalibration([]);
}

function closeCalibration() {
  calib = null;
  cp.panel.hidden = true;
}

function stepCalibration(now, detected) {
  if (!detected || calib.phase === 'done' || calib.phase === 'failed') return; // no new frame, or finished
  const infos = detected.landmarks.map((lm, i) => analyzeHand(lm, stage.w, stage.h, mapper.margin, detected.world[i]));
  calib.update(infos.map((i) => ({ pinch: i.pinchRatio, reach: i.reach, roll: i.roll })), now / 1000);
  if (calib.phase === 'done') applyCalibration(calib.result);
  renderCalibration(infos);
}

// Use and remember the calibrated values.
function applyCalibration(r) {
  mapper.pinchOn = r.on;
  pinch.value = r.on;
  showPinch();
  mapper.setReference(r.refReach);
  mapper.knobSweep = r.sweep;
  localStorage.setItem('pinchOn', String(r.on));
  localStorage.setItem('refReach', String(r.refReach));
  localStorage.setItem('knobSweep', String(r.sweep));
}

function renderCalibration(infos) {
  const ph = calib.phase;
  const finished = ph === 'done' || ph === 'failed';
  cp.step.textContent = finished ? (ph === 'done' ? 'Finished' : 'Calibration failed') : `Step ${calib.step} of ${calib.steps.length}`;
  cp.title.textContent = CP_TITLES[ph];
  for (const name of calib.steps) $(`cpCard-${name}`).classList.toggle('active', ph === name);

  // gauge: target zone for this step, live marker, and (when finished) where your readings and thresholds landed
  const g = GAUGES[ph] ?? GAUGES.closed;
  const at = (v) => `${Math.min(100, Math.max(0, ((v - g.lo) / (g.hi - g.lo)) * 100))}%`;
  const zone = finished ? null : g.zone(calib);
  cp.zone.hidden = !zone;
  if (zone) {
    cp.zone.style.left = at(zone[0]);
    cp.zone.style.width = `${parseFloat(at(zone[1])) - parseFloat(at(zone[0]))}%`;
  }
  const value = ph === 'distance' ? (calib.reading === null ? null : mapper.distanceCm(calib.reading)) : calib.reading;
  cp.marker.hidden = value === null || finished;
  cp.marker.style.left = at(value ?? g.lo);
  cp.marker.classList.toggle('ok', calib.inZone);
  cp.endL.textContent = g.ends[0];
  cp.endR.textContent = g.ends[1];
  cp.reading.textContent =
    finished || value === null
      ? value === null && !finished ? 'no hand in view' : ''
      : ph === 'distance'
        ? `about ${value.toFixed(0)} cm (an estimate from your hand's size)`
        : ph === 'twist'
          ? `turned ${deg(value)} ${value < 0 ? 'left' : 'right'}, covered ${calib.range ? deg(calib.range.max - calib.range.min) : '0°'} so far (need ${deg(TWIST_TARGET)})`
          : `reading ${value.toFixed(2)}`;
  cp.fill.style.width = `${calib.progress * 100}%`;
  if (ph === 'done') {
    const r = calib.result;
    const near = mapper.distanceCm(mapper.maxReach).toFixed(0);
    const far = mapper.distanceCm(mapper.minReach).toFixed(0);
    cp.msg.textContent =
      `Hands act on a flat zone from about ${near} to ${far} cm (an estimate): farther turns grey, closer turns red. ` +
      `A grab starts when your pinch reads below ${mapper.pinchOn.toFixed(2)} and lets go above ${mapper.pinchOff.toFixed(2)}. ` +
      `A knob sweeps its full range over ${deg(mapper.knobSweep)} of hand twist.`;
  } else {
    cp.msg.textContent = calib.message;
  }
  cp.done.hidden = !finished;
  cp.done.textContent = ph === 'failed' ? 'Close' : 'Done';
  $('cpCancel').textContent = finished ? 'Close' : 'Cancel (Esc)';
  // after finishing, show where the pinched / open readings and the grab / release thresholds landed on the 0..1 gauge
  const pinchScale = GAUGES.closed;
  const atP = (v) => `${Math.min(100, Math.max(0, (v / (pinchScale.hi - pinchScale.lo)) * 100))}%`;
  cp.marks.innerHTML =
    ph === 'done'
      ? [
          [calib.result.closed, '#5ad1ff', 'pinched'],
          [calib.result.open, '#5ad1ff', 'open'],
          [mapper.pinchOn, '#4cff8a', 'grab below'],
          [mapper.pinchOff, '#ff6b6b', 'release above'],
        ]
          .map(([v, c, label]) => `<div class="cp-mark" style="left:${atP(v)};background:${c}"><span style="color:${c}">${label}</span></div>`)
          .join('')
      : '';
  if (ph === 'done') {
    cp.endL.textContent = PINCH_ENDS[0];
    cp.endR.textContent = PINCH_ENDS[1];
  }
  drawCalibHand(infos);
}

// Live skeleton of the hand being measured, with the thumb and index tips joined by a line that turns green when
// the reading is where this step wants it.
function drawCalibHand(infos) {
  const g = cpCtx;
  const W = cp.hand.width;
  const H = cp.hand.height;
  g.fillStyle = '#0b0c0f';
  g.fillRect(0, 0, W, H);
  g.textAlign = 'center';
  if (!infos.length) {
    g.fillStyle = '#9aa0a8';
    g.font = '14px sans-serif';
    g.fillText('No hand in view', W / 2, H / 2);
    return;
  }
  const wantOpen = calib.phase === 'open';
  const best = infos.reduce((a, b) => ((wantOpen ? b.pinchRatio > a.pinchRatio : b.pinchRatio < a.pinchRatio) ? b : a));
  const aspect = (video.videoWidth || 16) / (video.videoHeight || 9);
  const pts = best.lm.map((p) => ({ x: (1 - p.x) * aspect, y: p.y }));
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const k = 0.82 * Math.min(W / (x1 - x0 || 1), H / (y1 - y0 || 1));
  const at = (p) => ({ x: W / 2 + (p.x - (x0 + x1) / 2) * k, y: H / 2 + (p.y - (y0 + y1) / 2) * k });
  g.strokeStyle = 'rgba(160,170,185,0.8)';
  g.lineWidth = 3;
  g.lineCap = 'round';
  g.beginPath();
  for (const [a, b] of HAND_CONNECTIONS) {
    g.moveTo(at(pts[a]).x, at(pts[a]).y);
    g.lineTo(at(pts[b]).x, at(pts[b]).y);
  }
  g.stroke();
  const [th, ix] = [at(pts[4]), at(pts[8])];
  const col = calib.inZone ? '#4cff8a' : '#ffb347';
  g.strokeStyle = col;
  g.lineWidth = 3;
  g.setLineDash([6, 5]);
  g.beginPath();
  g.moveTo(th.x, th.y);
  g.lineTo(ix.x, ix.y);
  g.stroke();
  g.setLineDash([]);
  g.fillStyle = col;
  for (const p of [th, ix]) {
    g.beginPath();
    g.arc(p.x, p.y, 9, 0, Math.PI * 2);
    g.fill();
  }
}

$('calib').addEventListener('click', openCalibration);
$('cpCancel').addEventListener('click', closeCalibration);
cp.done.addEventListener('click', closeCalibration);
addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && calib) closeCalibration();
});

// remembered calibration
const saved = (key) => {
  const v = Number(localStorage.getItem(key));
  return v > 0 ? v : null;
};
if (saved('refReach')) mapper.setReference(saved('refReach'));
if (saved('knobSweep')) mapper.knobSweep = saved('knobSweep');

// Detector backend: 'auto' (CPU on phones, GPU elsewhere), or force one. Switching re-creates the model live.
const delegateSel = $('delegate');
delegateSel.value = savedDelegate;
delegateSel.addEventListener('change', () => {
  localStorage.setItem('delegate', delegateSel.value);
  tracker.verdict = null; // choosing by hand clears what the self-check had decided
  localStorage.removeItem('gpuVerdict');
  tracker.setDelegate(delegateSel.value).catch((err) => console.error(err));
});

const hints = $('hints');
hints.checked = localStorage.getItem('hints') !== '0';
stage.hints = hints.checked;
hints.addEventListener('change', () => {
  stage.hints = hints.checked;
  localStorage.setItem('hints', hints.checked ? '1' : '0');
});

$('start').addEventListener('click', start);
$('menuBtn').addEventListener('click', () => $('controls').classList.toggle('open'));
[0, 1].forEach((i) => {
  $(`play${i}`).addEventListener('click', () => togglePlay(i));
  $(`file${i}`).addEventListener('click', () => fullscreen.willOpenDialog());
  $(`file${i}`).addEventListener('change', async (e) => {
    fullscreen.restore();
    const f = e.target.files[0];
    if (f) music.onLoad(i, trackTitle(f.name), await audio.decks[i].loadTrack(f, trackTitle(f.name)));
    e.target.value = '';
  });
});
addEventListener('keydown', (e) => {
  if (!audio || $('controls').hidden) return;
  if (e.key === '1') togglePlay(0);
  if (e.key === '2') togglePlay(1);
});

// ---- music library: choose a folder, then EJECT on a deck opens the track browser
function useTracks(tracks) {
  music.setTracks(tracks);
  $('musicBtn').textContent = tracks.length ? `Music folder… (${tracks.length})` : 'Music folder…';
  say(tracks.length ? `${tracks.length} tracks found. Now tap or pinch EJECT on a deck to pick one.` : 'No audio files found there. Try another folder.', 9000);
}

// Choosing a folder must come from a real click or tap (browsers require it), so this is a button, not a gesture.
async function chooseMusic() {
  fullscreen.willOpenDialog(); // the chooser will knock a fullscreen page out of fullscreen
  if (typeof showDirectoryPicker !== 'function') {
    $('musicInput').click(); // browsers without the folder picker: a folder or multi-file chooser instead
    return;
  }
  let dir;
  try {
    dir = await showDirectoryPicker({ id: 'airdeck-music', mode: 'read' });
  } catch (err) {
    if (err.name !== 'AbortError') say(`could not open the folder: ${err.message}`, 10000);
    return;
  }
  say('reading the folder…');
  useTracks(await tracksFromDirectory(dir));
  fullscreen.restore();
}
$('musicBtn').addEventListener('click', chooseMusic);
$('musicInput').addEventListener('change', (e) => {
  useTracks(tracksFromFileList(e.target.files));
  e.target.value = '';
  fullscreen.restore(); // try to go back to fullscreen now; if the browser refuses, the next tap does
});

// mouse / touch / keyboard on the track browser (hands are the main way, these are a convenience)
const overlayEl = $('overlay');
overlayEl.addEventListener('pointerdown', (e) => {
  if (!music) return;
  if (music.pointerDown(e.offsetX, e.offsetY)) {
    overlayEl.setPointerCapture(e.pointerId);
    return;
  }
  const hit = music.tapDevice(e.offsetX, e.offsetY); // a click or tap on EJECT / START-STOP
  if (hit?.kind === 'play') togglePlay(hit.deck);
});
overlayEl.addEventListener('pointermove', (e) => music?.pointerMove(e.offsetX, e.offsetY));
overlayEl.addEventListener('pointerup', (e) => music?.pointerUp(e.offsetX, e.offsetY));
overlayEl.addEventListener('wheel', (e) => music?.wheel(e.deltaY) && e.preventDefault(), { passive: false });
addEventListener('keydown', (e) => {
  if (music?.key(e.code)) e.preventDefault();
  else if (audio && !$('controls').hidden && (e.key === '3' || e.key === '4')) music?.openFor(e.key === '3' ? 0 : 1);
});
