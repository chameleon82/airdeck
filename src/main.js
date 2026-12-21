import { createAudio } from './audio.js';
import { HandTracker, HAND_CONNECTIONS } from './hands.js';
import { createTracker } from './hands-worker.js';
import { GestureMapper, analyzeHand, DEFAULT_REF_REACH, FAR_OFFSET_CM, NEAR_OFFSET_CM } from './gestures.js';
import { Calibration, CLOSED_ZONE_MAX, OPEN_ZONE_MIN, TWIST_TARGET, CLICK_DROP_ON, CLICKS_NEEDED } from './calibration.js';
import { Stage } from './scene.js';
import { FullscreenKeeper } from './fullscreen.js';
import { MusicController } from './music.js';
import { handsOverRect } from './overlap.js';
import { BUILD } from './version.js';
import { TouchController } from './touch.js';
import { stageSize, wantedCameraSize } from './fit.js';
import { tracksFromDirectory, tracksFromFileList } from './library.js';

const $ = (id) => document.getElementById(id);
const video = $('video');
const stageEl = $('stage');
$('build').textContent = `version: ${BUILD}`;
const hud = $('hud');
const status = $('status');

let tracker = new HandTracker(video); // replaced by createTracker() when Start is tapped
let touch = null; // the touchscreen / mouse control of the device (touch.js)
let touchOnly = false; // started without the camera: no hand tracking, just touch
// what stands in for the hand tracker when there is none
const noTracker = { detect: () => null, stats: { frames: 0, withHands: 0, lastAt: 0 }, inferMs: 0, label: 'touch only', landmarker: null, error: null, note: null, async setDelegate() {} };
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

let fitKey = '';
let cameraAsked = 0;
function fit() {
  const vw = video.videoWidth || 1280;
  const vh = video.videoHeight || 720;
  const { w, h, cameraTurned } = stageSize({ videoW: vw, videoH: vh, winW: innerWidth, winH: innerHeight });
  fitKey = `${innerWidth}x${innerHeight}x${vw}x${vh}`;
  stageEl.style.width = `${w}px`;
  stageEl.style.height = `${h}px`;
  stage.resize(w, h);
  inset.height = Math.round((inset.width * vh) / vw); // keep the inset in the camera's aspect ratio
  // The device was turned but the camera still delivers the picture for the other way up: ask it for the right shape (it
  // then sends a `resize` event, which fits the stage again).
  if (cameraTurned && !touchOnly) askCameraForWindowShape();
}

function askCameraForWindowShape() {
  const track = video.srcObject?.getVideoTracks?.()[0];
  if (!track?.applyConstraints || performance.now() - cameraAsked < 1500) return;
  cameraAsked = performance.now();
  const { width, height } = wantedCameraSize({ winW: innerWidth, winH: innerHeight, coarse });
  track.applyConstraints({ width: { ideal: width }, height: { ideal: height } }).catch(() => {});
}

const timeRemaining = [true, true]; // per deck: the time readout shows what is left (true) or what has played (false)

// CUE: stop and return to the start
function cueDeck(i) {
  audio.decks[i].cue();
}

function togglePlay(i) {
  audio.decks[i].togglePlay();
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
let fsBtnTimer = 0;
const fullscreen = new FullscreenKeeper({
  doc: document,
  // a small corner button, never over the first screen or the controls, that goes away by itself (a tap anywhere also
  // returns to fullscreen when a file chooser knocked it out)
  onLost: () => {
    if (!$('intro').hidden) return;
    fsBtn.hidden = false;
    clearTimeout(fsBtnTimer);
    fsBtnTimer = setTimeout(() => (fsBtn.hidden = true), 5000);
  },
  onRestored: () => {
    clearTimeout(fsBtnTimer);
    fsBtn.hidden = true;
  },
});
fsBtn.addEventListener('click', () => fullscreen.enter());

async function start(mode = 'camera') {
  touchOnly = mode === 'touch';
  if (coarse) fullscreen.enter(); // called straight from the Start tap: browsers only allow fullscreen from a tap
  $('start').disabled = true;
  try {
    status.textContent = 'Rendering demo tracks…';
    audio = await createAudio();
    music = new MusicController({ decks: audio.decks, size: () => ({ w: stage.w, h: stage.h }) });
    music.onLoad = (deck, title, ok) => {
      // a track that loads says nothing on screen (the deck's display shows it, and the record's label shows its cover);
      // only a failure is a popup. What happened to the cover is still in the debug line.
      if (ok) {
        noteText = `loaded “${title}” into deck ${'AB'[deck]}: ${audio.decks[deck].coverNote}`;
        noteUntil = performance.now() + 8000;
      } else say(audio.decks[deck].error, 10000);
    };
    if (chosenTracks) music.setTracks(chosenTracks);
    touch = new TouchController({
      mapper,
      size: () => ({ w: stage.w, h: stage.h }),
      actions: {
        play: togglePlay,
        cue: cueDeck,
        eject: (d) => music.openFor(d),
        time: (d) => (timeRemaining[d] = !timeRemaining[d]),
        tap: (x, y) => stage.addRipple(x, y),
      },
    });
    if (touchOnly) {
      tracker = noTracker; // no camera, no hand model: light enough for any phone
      document.body.classList.add('touch-only');
      inset.hidden = true; // there is no camera picture to show
    } else {
      status.textContent = 'Starting camera + loading hand model…';
      tracker = await makeTracker(savedDelegate);
    }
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
  say(
    chosenTracks?.length
      ? `${chosenTracks.length} tracks ready. Point at EJECT under a deck and click (curl your fingertip toward the camera) to pick one. Two demo loops are loaded; press START/STOP on a deck to hear them.`
      : 'Two demo loops are loaded; press START/STOP on a deck to hear them. To play your own music: open the ☰ menu (bottom left), choose “Music folder…”, then click EJECT on a deck.',
    7000,
  );
  addEventListener('resize', fit);
  addEventListener('orientationchange', () => [100, 400, 1000, 2000].forEach((ms) => setTimeout(fit, ms))); // phones report the new size a moment late
  screen.orientation?.addEventListener?.('change', () => [100, 400, 1000].forEach((ms) => setTimeout(fit, ms)));
  video.addEventListener('resize', fit); // the camera's picture changed shape (a turned phone)
  requestAnimationFrame(loop);
}

// what a hand's clicks did this frame: the one-shot buttons
function applyPresses() {
  audio.decks.forEach((_, i) => {
    if (state.presses.eject[i]) music.openFor(i);
    if (state.presses.play[i]) togglePlay(i);
    if (state.presses.cue[i]) cueDeck(i);
    if (state.presses.time[i]) timeRemaining[i] = !timeRemaining[i];
  });
}

function loop(now) {
  requestAnimationFrame(loop);
  // the window or the camera picture changed shape without an event we heard (a folded or unfolded phone, a late camera)
  if (fitKey !== `${innerWidth}x${innerHeight}x${video.videoWidth || 1280}x${video.videoHeight || 720}`) fit();
  const { decks, mixer } = audio;

  const detected = tracker.detect();
  if (calib) stepCalibration(now, detected);
  if (detected && !calib) {
    fps += 0.1 * (1000 / Math.max(now - lastDetect, 1) - fps);
    lastDetect = now;
    mapper.browser = music.mapperView(); // while the track browser is open, hands only act on it
    state = mapper.update(detected.landmarks, now / 1000, { w: stage.w, h: stage.h }, detected.world);
    music.applyUi(state.ui);
    for (const poke of state.pokes) stage.addRipple(poke.x, poke.y); // a ring where a poke clicked
    applyPresses();
  } else if (touchOnly && !calib) {
    state = mapper.update([], now / 1000, { w: stage.w, h: stage.h }, []); // no hands: just keep the picture of the device current
    music.applyUi(state.ui);
  }
  if (state) {
    // the touchscreen changes the tempo between detections: show and play the current value
    state.pitch = [...mapper.pitch];
    const jogs = touch.jogs(now / 1000);
    decks.forEach((deck, i) => {
      deck.control({
        grabbed: state.grabbed[i] || jogs[i].grabbed, // a finger on the record holds it like a hand does
        jogRate: jogs[i].grabbed ? jogs[i].rate : state.jogRate[i],
        pitch: state.pitch[i],
        nudge: state.nudge[i] + jogs[i].nudge, // BEND mode under a finger: it speeds the record up or slows it down
        drag: state.drag[i],
      });
    });
    mixer.apply(state.mixer);
  }

  // a newly loaded track's cover goes onto its record's label
  decks.forEach((d, i) => {
    if (d.cover !== shownCover[i]) {
      shownCover[i] = d.cover;
      stage.setCover(i, d.cover);
    }
  });

  music.tick(); // which tracks have been played (30% listened to)
  const browserView = music.renderState();
  if (browserView) browserView.loading = decks[music.browser.deck].loading;
  const drawStart = performance.now();
  if (!inset.hidden) {
    drawInset();
    // the camera view sits on top of part of the equipment: while a hand is over it, it fades so the buttons under show
    const over = handsOverRect(state?.hands, inset.getBoundingClientRect(), stageEl.getBoundingClientRect(), { w: stage.w, h: stage.h });
    inset.style.opacity = over ? '0.1' : '1';
  }
  stage.render({
    angles: decks.map((d) => d.angle),
    state,
    playing: decks.map((d) => d.playing),
    modes: mapper.platterMode,
    levels: mixer.levels(),
    decks: decks.map((d) => ({ title: d.title, loading: d.loading, error: d.error, justLoaded: now - d.loadedAt < 2500, bpm: d.bpm, bpmExact: d.bpmExact, wave: d.wave, time: d.time, duration: d.duration, remaining: timeRemaining[decks.indexOf(d)], beat: d.beat, speed: d.playing ? d.rate : 1 + (state?.pitch[decks.indexOf(d)] ?? 0) })),
    browser: browserView,
  });
  drawMs += 0.1 * (performance.now() - drawStart - drawMs);
  loopFps += 0.1 * (1000 / Math.max(now - lastLoop, 1) - loopFps);
  lastLoop = now;

  const reaches = (state?.hands ?? []).map((hd) => `${hd.cm.toFixed(0)}cm`).join('/');
  const pinches = (state?.hands ?? []).map((hd) => (Math.abs(hd.pinchRaw - hd.pinchRatio) > 0.005 ? `${hd.pinchRatio.toFixed(2)} (raw ${hd.pinchRaw.toFixed(2)})` : hd.pinchRatio.toFixed(2))).join('/');
  const idle = tracker.landmarker && tracker.stats.lastAt && now - tracker.stats.lastAt > 2000;
  const warn = touchOnly ? '' : tracker.error ? ` · ⚠ ${tracker.error}` : idle ? ' · ⚠ no camera frames reaching the detector' : !tracker.stats.frames ? ' · waiting for the first frame…' : '';
  const full =
    `${BUILD} · surface ${mapper.surfaceCm} cm · ${tracker.label ?? '…'} f${tracker.stats.frames}/h${tracker.stats.withHands} · cam ${fps.toFixed(0)} fps · infer ${tracker.inferMs.toFixed(0)} ms · draw ${drawMs.toFixed(0)} ms @${loopFps.toFixed(0)} fps · dist ${reaches || '-'} · pinch ${pinches || '-'} (on <${mapper.pinchOn.toFixed(2)}) · ` +
    decks
      .map((d, i) => `${'AB'[i]} ${d.rate.toFixed(2)}x ${((state?.pitch[i] ?? 0) * 100).toFixed(1)}%${state?.grabbed[i] ? ' GRAB' : ''}`)
      .join(' · ') + warn + (tracker.note ? ` · ℹ ${tracker.note}` : '') + (noteText && now < noteUntil ? ` · ♪ ${noteText}` : '');
  // with debug info off only a problem is shown (no camera frames, a detector error)
  hud.textContent = debug.checked ? full : warn.replace(/^ · /, '');
  hud.hidden = !hud.textContent;
}

// Debug info: the line of numbers at the top left (off: only warnings are shown)
const debug = $('debug');
debug.checked = localStorage.getItem('debug') !== '0';
debug.addEventListener('change', () => localStorage.setItem('debug', debug.checked ? '1' : '0'));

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
const shownCover = [null, null]; // the cover pictures currently on the records' labels
const deg = (rad) => `${Math.abs((rad * 180) / Math.PI).toFixed(0)}°`;
const CP_TITLES = {
  distance: 'Hold both hands flat, four fingers straight and together, where you want the virtual surface: the plane you will click through',
  closed: 'Pinch with both hands: touch your thumb and index fingertips together',
  open: 'Open both hands: spread your thumb and index finger wide apart',
  twist: 'Twist: keep pinching with both hands and turn them left and right, as far as is comfortable',
  click: 'Click: point one finger on each hand and curl just the fingertip toward the camera and back, like tapping a key',
  done: 'Calibrated',
  failed: 'That did not work, try again',
};
// What the gauge shows in each step: its range, the target zone, and the labels at both ends.
const PINCH_ENDS = ['0 = fingertips touching', '1 = wide apart'];
const GAUGES = {
  distance: { lo: 15, hi: 70, zone: () => [mapper.surfaceCm - NEAR_OFFSET_CM, mapper.surfaceCm + FAR_OFFSET_CM], ends: ['15 cm (too close)', '70 cm (far)'] },
  closed: { lo: 0, hi: 1, zone: () => [0, CLOSED_ZONE_MAX], ends: PINCH_ENDS },
  open: { lo: 0, hi: 1, zone: () => [OPEN_ZONE_MIN, 1], ends: PINCH_ENDS },
  click: { lo: 0, hi: 0.3, zone: () => [CLICK_DROP_ON, 0.3], ends: ['finger straight', 'finger curled ►'] },
  twist: { lo: -1.6, hi: 1.6, zone: (c) => (c.range ? [c.range.min, c.range.max] : null), ends: ['◄ turn left', 'turn right ►'] },
};

function openCalibration() {
  if (!audio) return;
  calib = new Calibration({ both: true });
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
  // which hand is which: the left-most is the left one; a single hand by the half of the screen it is in
  const sideOf = (info) => (infos.length > 1 ? (info.aim.x <= Math.min(...infos.map((x) => x.aim.x)) ? 'L' : 'R') : info.aim.x < stage.w / 2 ? 'L' : 'R');
  infos.forEach((i) => (i.side = sideOf(i)));
  calib.update(infos.map((i) => ({ side: i.side, pinch: i.pinchRatio, reach: i.reach, roll: i.roll, gap: i.fingers.gap, extended: i.fingers.extended, pointing: i.pointing || i.pointingLoose, chord: i.chord })), now / 1000);
  if (calib.phase === 'done') applyCalibration(calib.result);
  renderCalibration(infos);
}

// Use and remember the calibrated values.
function applyCalibration(r) {
  mapper.pinchOn = r.on;
  pinch.value = r.on;
  showPinch();
  mapper.setReference(r.refReach);
  if (r.flatOn !== undefined) {
    mapper.flatOn = r.flatOn;
    localStorage.setItem('flatOn', String(r.flatOn));
  }
  mapper.knobSweep = r.sweep;
  mapper.setSides(r.sides);
  localStorage.setItem('sides', JSON.stringify(r.sides ?? {}));
  if (r.chordMin !== undefined) {
    mapper.chordMin = r.chordMin;
    localStorage.setItem('chordMin', String(r.chordMin));
  }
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
  // (while placing the surface the distance is read with the default camera model: the new reference is not set yet)
  const value = ph === 'distance' ? (calib.reading === null ? null : (mapper.surfaceCm * DEFAULT_REF_REACH) / calib.reading) : calib.reading;
  cp.marker.hidden = value === null || finished;
  cp.marker.style.left = at(value ?? g.lo);
  cp.marker.classList.toggle('ok', calib.inZone);
  cp.endL.textContent = g.ends[0];
  cp.endR.textContent = g.ends[1];
  cp.reading.textContent =
    finished || value === null
      ? value === null && !finished ? 'no hand in view' : ''
      : ph === 'distance'
        ? `about ${value.toFixed(0)} cm (an estimate from your hand's size)${calib.gap === null ? '' : ` · fingers gap ${calib.gap.toFixed(2)}`}`
        : ph === 'twist'
          ? `turned ${deg(value)} ${value < 0 ? 'left' : 'right'}, covered ${calib.range ? deg(calib.range.max - calib.range.min) : '0°'} so far (need ${deg(TWIST_TARGET)})`
          : ph === 'click'
            ? `finger curled ${(value * 100).toFixed(0)}% (a click starts at ${(CLICK_DROP_ON * 100).toFixed(0)}%) · clicks: left ${calib.clicks.L}/${CLICKS_NEEDED}, right ${calib.clicks.R}/${CLICKS_NEEDED}`
            : `reading ${value.toFixed(2)}`;
  if (!finished && calib.both && ph !== 'click') {
    const mark = (s) => (calib.sidesOk.has(s) ? '✓' : calib.sidesSeen.has(s) ? '…' : 'not in view');
    cp.reading.textContent += `${cp.reading.textContent ? ' · ' : ''}left hand ${mark('L')} · right hand ${mark('R')}`;
  }
  cp.fill.style.width = `${calib.progress * 100}%`;
  if (ph === 'done') {
    const r = calib.result;
    const S = mapper.surfaceCm;
    cp.msg.textContent =
      `The virtual surface is locked at ${S} cm. Hover your pointer in front of it (${S + 3}–${S + 6} cm) and go through it to click; a flat hand pressed through it touches a record. Farther than ${S + FAR_OFFSET_CM} cm a hand turns grey, closer than ${S - NEAR_OFFSET_CM} cm red. ` +
      `A grab starts when your pinch reads below ${mapper.pinchOn.toFixed(2)} and lets go above ${mapper.pinchOff.toFixed(2)}. ` +
      `A knob sweeps its full range over ${deg(mapper.knobSweep)} of hand twist. ` +
      (Object.keys(r.sides ?? {}).length ? `Your left and right hand are calibrated separately. ` : '') +
      (r.chordMin !== undefined ? `A click counts when your fingertip curls ${(r.chordMin * 200).toFixed(0)}% or more of the way.` : '');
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
  const aspect = (video.videoWidth || 16) / (video.videoHeight || 9);
  // one hand per side: the one this step cares about most
  const bySide = {};
  for (const info of infos) {
    const cur = bySide[info.side ?? 'L'];
    if (!cur || (wantOpen ? info.pinchRatio > cur.pinchRatio : info.pinchRatio < cur.pinchRatio)) bySide[info.side ?? 'L'] = info;
  }
  const shown = Object.entries(bySide);
  shown.forEach(([side, info]) => {
    const cell = shown.length > 1 ? { x0: side === 'L' ? 0 : W / 2, w: W / 2 } : { x0: 0, w: W };
    const pts = info.lm.map((p) => ({ x: (1 - p.x) * aspect, y: p.y }));
    const xs = pts.map((p) => p.x);
    const ys = pts.map((p) => p.y);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const k = 0.82 * Math.min(cell.w / (x1 - x0 || 1), H / (y1 - y0 || 1));
    const at = (p) => ({ x: cell.x0 + cell.w / 2 + (p.x - (x0 + x1) / 2) * k, y: H / 2 + (p.y - (y0 + y1) / 2) * k });
    const ok = calib.sidesOk.has(side);
    g.strokeStyle = ok ? 'rgba(76,255,138,0.75)' : 'rgba(160,170,185,0.8)';
    g.lineWidth = 3;
    g.lineCap = 'round';
    g.beginPath();
    for (const [a, b] of HAND_CONNECTIONS) {
      g.moveTo(at(pts[a]).x, at(pts[a]).y);
      g.lineTo(at(pts[b]).x, at(pts[b]).y);
    }
    g.stroke();
    const [th, ix] = [at(pts[4]), at(pts[8])];
    const col = ok ? '#4cff8a' : '#ffb347';
    g.strokeStyle = col;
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
  });
}

$('calib').addEventListener('click', openCalibration);
// back to the built-in defaults (the page reloads: press Start again)
$('resetCalib').addEventListener('click', () => {
  for (const key of ['sides', 'chordMin', 'flatOn', 'refReach', 'knobSweep', 'pinchOn']) localStorage.removeItem(key);
  location.reload();
});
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
if (saved('surfaceCm')) mapper.setSurface(saved('surfaceCm'));
if (saved('knobSweep')) mapper.knobSweep = saved('knobSweep');
if (saved('flatOn')) mapper.flatOn = saved('flatOn');
if (saved('chordMin')) mapper.chordMin = saved('chordMin');
try {
  mapper.setSides(JSON.parse(localStorage.getItem('sides') ?? '{}'));
} catch {}

// Detector backend: 'auto' (CPU on phones, GPU elsewhere), or force one. Switching re-creates the model live.
const delegateSel = $('delegate');
delegateSel.value = savedDelegate;
delegateSel.addEventListener('change', () => {
  localStorage.setItem('delegate', delegateSel.value);
  tracker.verdict = null; // choosing by hand clears what the self-check had decided
  localStorage.removeItem('gpuVerdict');
  tracker.setDelegate(delegateSel.value).catch((err) => console.error(err));
});

// The virtual surface: the locked distance (in cm) the whole device works against. Hover in front of it, click by going
// through it. Changing the number changes the scale of every "few centimetres" (click depth, pressure range, band).
const surfaceInput = $('surface');
surfaceInput.value = mapper.surfaceCm;
const showSurface = () => ($('surfaceVal').textContent = `${mapper.surfaceCm}`);
showSurface();
surfaceInput.addEventListener('input', () => {
  mapper.setSurface(Number(surfaceInput.value));
  localStorage.setItem('surfaceCm', surfaceInput.value);
  showSurface();
});

const hints = $('hints');
// The display in the middle of the mixer: the level meter, or both tracks' waveforms to match them by eye
const centreSel = $('center');
centreSel.value = localStorage.getItem('center') === 'wave' ? 'wave' : 'meter';
stage.center = centreSel.value;
centreSel.addEventListener('change', () => {
  stage.center = centreSel.value;
  localStorage.setItem('center', centreSel.value);
});
addEventListener('keydown', (e) => {
  if (e.key === 'w' && !e.ctrlKey && !e.metaKey && !e.altKey && !(e.target instanceof HTMLInputElement) && !(e.target instanceof HTMLSelectElement)) {
    centreSel.value = centreSel.value === 'wave' ? 'meter' : 'wave';
    centreSel.dispatchEvent(new Event('change'));
  }
});

// BPM next to the tempo change (off: ears only)
const showBpm = $('showBpm');
showBpm.checked = localStorage.getItem('bpm') !== '0';
stage.showBpm = showBpm.checked;
showBpm.addEventListener('change', () => {
  stage.showBpm = showBpm.checked;
  localStorage.setItem('bpm', showBpm.checked ? '1' : '0');
});

hints.checked = localStorage.getItem('hints') !== '0';
stage.hints = hints.checked;
hints.addEventListener('change', () => {
  stage.hints = hints.checked;
  localStorage.setItem('hints', hints.checked ? '1' : '0');
});

$('start').addEventListener('click', () => start('camera'));
$('startTouch').addEventListener('click', () => start('touch'));
$('menuBtn').addEventListener('click', () => $('controls').classList.toggle('open'));
addEventListener('keydown', (e) => {
  if (!audio || $('controls').hidden) return;
  if (e.key === '1') togglePlay(0);
  if (e.key === '2') togglePlay(1);
});

// ---- music library: choose a folder, then EJECT on a deck opens the track browser
// The folder can be chosen on the first screen, before the app has started: the tracks wait until it has.
let chosenTracks = null;
function useTracks(tracks) {
  chosenTracks = tracks;
  music?.setTracks(tracks);
  $('musicBtn').textContent = tracks.length ? `Music folder… (${tracks.length})` : 'Music folder…';
  // the first screen: a green tick when there is music, a clear note when there is not
  $('stepMusic').classList.toggle('done', tracks.length > 0);
  $('musicStatus').textContent = tracks.length
    ? `✓ ${tracks.length} tracks found. After Start, point at EJECT under a deck to pick one.`
    : 'No audio files found in that folder. Try another one, or skip this to play the demo loops.';
  $('introMusic').textContent = tracks.length ? 'Choose another folder…' : 'Choose music folder…';
  if (music) say(tracks.length ? `${tracks.length} tracks found. Now tap or pinch EJECT on a deck to pick one.` : 'No audio files found there. Try another folder.', 9000);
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
$('introMusic').addEventListener('click', chooseMusic);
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
  // a touch or a click on the device itself: buttons, knobs, sliders, records (touch.js)
  if (touch?.down(e.pointerId, e.offsetX, e.offsetY, e.timeStamp / 1000)) overlayEl.setPointerCapture(e.pointerId);
});
overlayEl.addEventListener('pointermove', (e) => {
  music?.pointerMove(e.offsetX, e.offsetY);
  touch?.move(e.pointerId, e.offsetX, e.offsetY, e.timeStamp / 1000);
});
overlayEl.addEventListener('pointerup', (e) => {
  music?.pointerUp(e.offsetX, e.offsetY);
  touch?.up(e.pointerId, e.timeStamp / 1000);
});
overlayEl.addEventListener('pointercancel', (e) => touch?.up(e.pointerId));
overlayEl.addEventListener('wheel', (e) => music?.wheel(e.deltaY) && e.preventDefault(), { passive: false });
addEventListener('keydown', (e) => {
  if (music?.key(e.code)) e.preventDefault();
  else if (audio && !$('controls').hidden && (e.key === '3' || e.key === '4')) music?.openFor(e.key === '3' ? 0 : 1);
});
