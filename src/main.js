import { createAudio } from './audio.js';
import { HandTracker, HAND_CONNECTIONS } from './hands.js';
import { GestureMapper, analyzeHand } from './gestures.js';
import { PinchCalibration, CLOSED_ZONE_MAX, OPEN_ZONE_MIN } from './calibration.js';
import { Stage } from './scene.js';

const $ = (id) => document.getElementById(id);
const video = $('video');
const stageEl = $('stage');
const hud = $('hud');
const status = $('status');

const tracker = new HandTracker(video);
const mapper = new GestureMapper();
const stage = new Stage($('bg'), $('gl'), $('overlay'));

let audio = null;
let state = null;
let fps = 0;
let lastDetect = 0;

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

async function start() {
  $('start').disabled = true;
  try {
    status.textContent = 'Rendering demo tracks…';
    audio = await createAudio();
    status.textContent = 'Starting camera + loading hand model…';
    await tracker.init();
  } catch (err) {
    console.error(err);
    status.textContent = `Error: ${err.message}`;
    $('start').disabled = false;
    return;
  }
  $('intro').hidden = true;
  $('controls').hidden = false;
  fit();
  addEventListener('resize', fit);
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
    state = mapper.update(detected.landmarks, now / 1000, { w: stage.w, h: stage.h }, detected.world);
    decks.forEach((deck, i) => {
      if (state.presses.play[i]) togglePlay(i);
      deck.control({ grabbed: state.grabbed[i], jogRate: state.jogRate[i], pitch: state.pitch[i], nudge: state.nudge[i] });
    });
    mixer.apply(state.mixer);
  }

  if (!inset.hidden) drawInset();
  stage.render({
    angles: decks.map((d) => d.angle),
    state,
    playing: decks.map((d) => d.playing),
    levels: mixer.levels(),
  });

  const reaches = (state?.hands ?? []).map((hd) => `${(hd.track.reach * 100).toFixed(0)}%`).join('/');
  const pinches = (state?.hands ?? []).map((hd) => hd.pinchRatio.toFixed(2)).join('/');
  hud.textContent =
    `cam ${fps.toFixed(0)} fps · infer ${tracker.inferMs.toFixed(0)} ms · reach ${reaches || '-'} · pinch ${pinches || '-'} (on <${mapper.pinchOn.toFixed(2)}) · ` +
    decks
      .map((d, i) => `${'AB'[i]} ${d.rate.toFixed(2)}x ${((state?.pitch[i] ?? 0) * 100).toFixed(1)}%${state?.grabbed[i] ? ' GRAB' : ''}`)
      .join(' · ');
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

// Guided pinch calibration (logic in calibration.js): a panel shows each pose, a live view of the hand, and a
// gauge with the target zone. The controls are frozen meanwhile so practice pinches don't move anything.
const cp = {
  panel: $('calibPanel'),
  step: $('cpStep'),
  title: $('cpTitle'),
  pinchCard: $('cpPinchCard'),
  openCard: $('cpOpenCard'),
  hand: $('cpHand'),
  zone: $('cpZone'),
  marks: $('cpMarks'),
  marker: $('cpMarker'),
  reading: $('cpReading'),
  fill: $('cpFill'),
  msg: $('cpMsg'),
  done: $('cpDone'),
};
const cpCtx = cp.hand.getContext('2d');
let calib = null;
const pct = (v) => `${Math.min(100, Math.max(0, v * 100))}%`;
const CP_TITLES = {
  closed: 'Pinch: touch your thumb and index fingertips together',
  open: 'Open: spread your thumb and index finger wide apart',
  done: 'Pinch calibrated',
  failed: 'That did not work, try again',
};

function openCalibration() {
  if (!audio) return;
  calib = new PinchCalibration();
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
  calib.update(infos.map((i) => i.pinchRatio), now / 1000);
  if (calib.phase === 'done') {
    const { on } = calib.result;
    mapper.pinchOn = on;
    pinch.value = on;
    localStorage.setItem('pinchOn', String(on));
    showPinch();
  }
  renderCalibration(infos);
}

function renderCalibration(infos) {
  const ph = calib.phase;
  cp.step.textContent = calib.step ? `Step ${calib.step} of 2` : ph === 'done' ? 'Finished' : 'Calibration failed';
  cp.title.textContent = CP_TITLES[ph];
  cp.pinchCard.classList.toggle('active', ph === 'closed');
  cp.openCard.classList.toggle('active', ph === 'open');

  // gauge: target zone for this step, live marker, and (when finished) where your readings and thresholds landed
  const zone = ph === 'closed' ? [0, CLOSED_ZONE_MAX] : ph === 'open' ? [OPEN_ZONE_MIN, 1] : null;
  cp.zone.hidden = !zone;
  if (zone) {
    cp.zone.style.left = pct(zone[0]);
    cp.zone.style.width = pct(zone[1] - zone[0]);
  }
  cp.marker.hidden = calib.reading === null || !zone;
  cp.marker.style.left = pct(calib.reading ?? 0);
  cp.marker.classList.toggle('ok', calib.inZone);
  cp.reading.textContent = calib.reading === null ? 'no hand in view' : `reading ${calib.reading.toFixed(2)}`;
  cp.fill.style.width = pct(calib.progress);
  cp.msg.textContent =
    ph === 'done'
      ? `Your pinched fingers read about ${calib.result.closed.toFixed(2)} and open fingers about ${calib.result.open.toFixed(2)}. A grab now starts below ${mapper.pinchOn.toFixed(2)} and lets go above ${mapper.pinchOff.toFixed(2)}.`
      : calib.message;
  cp.done.hidden = ph !== 'done' && ph !== 'failed';
  cp.done.textContent = ph === 'failed' ? 'Close' : 'Done';
  cp.marks.innerHTML =
    ph === 'done'
      ? [
          [calib.result.closed, '#5ad1ff', 'pinched'],
          [calib.result.open, '#5ad1ff', 'open'],
          [mapper.pinchOn, '#4cff8a', 'grab below'],
          [mapper.pinchOff, '#ff6b6b', 'release above'],
        ]
          .map(([v, c, label]) => `<div class="cp-mark" style="left:${pct(v)};background:${c}"><span style="color:${c}">${label}</span></div>`)
          .join('')
      : '';
  drawCalibHand(infos);
}

// Live skeleton of the hand that is being measured, with the thumb and index tips joined by a line that turns
// green when the reading is where this step wants it.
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
  const wantMin = calib.phase === 'closed';
  const best = infos.reduce((a, b) => ((wantMin ? b.pinchRatio < a.pinchRatio : b.pinchRatio > a.pinchRatio) ? b : a));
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

const hints = $('hints');
hints.checked = localStorage.getItem('hints') !== '0';
stage.hints = hints.checked;
hints.addEventListener('change', () => {
  stage.hints = hints.checked;
  localStorage.setItem('hints', hints.checked ? '1' : '0');
});

const reach = $('reach');
const savedReach = Number(localStorage.getItem('reach'));
if (savedReach > 0) mapper.minReach = savedReach;
reach.value = mapper.minReach;
const showReach = () => ($('reachVal').textContent = `${(mapper.minReach * 100).toFixed(0)}%`);
showReach();
reach.addEventListener('input', () => {
  mapper.minReach = Number(reach.value);
  localStorage.setItem('reach', reach.value);
  showReach();
});

$('start').addEventListener('click', start);
[0, 1].forEach((i) => {
  $(`play${i}`).addEventListener('click', () => togglePlay(i));
  $(`file${i}`).addEventListener('change', async (e) => {
    const f = e.target.files[0];
    if (f) await audio.decks[i].loadFile(f);
  });
});
addEventListener('keydown', (e) => {
  if (!audio || $('controls').hidden) return;
  if (e.key === '1') togglePlay(0);
  if (e.key === '2') togglePlay(1);
});
