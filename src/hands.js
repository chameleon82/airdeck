// Webcam + MediaPipe Hand Landmarker.
// MediaPipe Tasks Vision builds the page can use. The newer one is tried first: it is the current stable release,
// has the same HandLandmarker API, and is the one more likely to work on phone GPUs. The older one stays selectable
// (and is the automatic fallback if the newer one can't be loaded).
export const ENGINES = ['1.5.0', '0.10.21'];
const mpBase = (version) => `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${version}`;
const MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

export const HAND_CONNECTIONS = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17],
];

const isCoarse = () => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
const NO_FRAME_SIGNAL_MS = 33; // without any new-frame signal from the browser, detect at most every ~30 fps

// Which detector setups to try, in order. `pref` is 'auto' | 'gpu' | 'gpu-canvas' | 'cpu'. A setup is a backend plus
// whether each camera frame is first copied into a canvas (`canvas`). The GPU backend is fast but on some phones
// it returns nothing when fed the <video> element directly (its video-to-texture upload comes back blank), so on
// phones 'auto' feeds it from a canvas, and a self-check (see HandTracker) drops it for CPU if it still sees no hands
// where the CPU backend does. `verdict` is that remembered outcome: 'ok' | 'bad' | null.
export function delegateOrder(pref, coarse, verdict = null) {
  // `canvas`: copy each frame into a canvas first. `gl`: give the detector its own WebGL canvas, which MediaPipe's
  // documentation says GPU processing needs; without it the library makes one itself, and on some Android browsers
  // that internal one is what fails (fast, but no hands).
  const gpu = (viaCanvas) => ({ delegate: 'GPU', canvas: viaCanvas, gl: viaCanvas });
  const cpu = { delegate: 'CPU', canvas: false, gl: false };
  if (pref === 'cpu') return [cpu];
  if (pref === 'gpu') return [gpu(false), cpu];
  if (pref === 'gpu-canvas') return [gpu(true), cpu];
  if (!coarse) return [gpu(false), cpu];
  return verdict === 'bad' ? [cpu] : [gpu(true), cpu];
}

const VERIFY_EVERY_MS = 3000; // while the GPU backend has found no hands, test a frame with the CPU one this often
const VERIFY_MAX = 20; // ...at most this many times (about a minute), then assume nobody is in front of the camera

export class HandTracker {
  constructor(video) {
    this.video = video;
    this.landmarker = null;
    this.engine = null; // MediaPipe version in use
    this.pref = 'auto';
    this.delegate = null; // 'GPU' | 'CPU' once running
    this.canvasInput = false; // frames are copied into a canvas before detection
    this.verdict = null; // remembered result of the GPU self-check: 'ok' | 'bad' | null
    this.onVerdict = null; // called with 'ok' | 'bad' so the page can remember it
    this.note = null; // something worth telling the user, shown in the HUD
    this.lastVideoTime = -1;
    this.inferMs = 0;
    this.error = null; // last problem, shown in the HUD so it can be diagnosed on a phone without dev tools
    this.stats = { frames: 0, withHands: 0, lastAt: 0 };
    this._frameReady = false;
    this._useFrameCallback = false;
    this._lastDetectAt = 0;
    this._failures = 0;
    this._fileset = null;
    this._HandLandmarker = null;
    this._switching = false;
    this._makeCanvas = () => document.createElement('canvas');
    this._import = (url) => import(url);
    this._canvas = null;
    this._shot = null;
    this._watch = false; // running the GPU self-check
    this._verifying = false;
    this._lastCheck = 0;
    this._checks = 0;
    this._probe = null; // a CPU detector in IMAGE mode, created only if the self-check needs it
  }

  get label() {
    return this.delegate ? `${this.delegate}${this.canvasInput ? '·canvas' : ''}` : null;
  }

  async init(pref = 'auto', engine = ENGINES[0]) {
    const stream = await navigator.mediaDevices.getUserMedia({
      // phones get a lighter stream: they have to run the hand model as well
      video: isCoarse()
        ? { width: { ideal: 640 }, height: { ideal: 360 }, frameRate: { ideal: 30 }, facingMode: 'user' }
        : { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 60 }, facingMode: 'user' },
      audio: false,
    });
    // Some devices (mostly phones) can zoom out: use the widest view so hands near the edges stay in frame.
    const track = stream.getVideoTracks()[0];
    const zoom = track.getCapabilities?.().zoom;
    if (zoom) await track.applyConstraints({ advanced: [{ zoom: zoom.min }] }).catch(() => {});
    this.video.srcObject = stream;
    await this.video.play();
    this.watchFrames();

    await this.loadEngine(engine);
    await this.setDelegate(pref);
  }

  // Load a MediaPipe build; if it can't be loaded, fall back to the other one.
  async loadEngine(version) {
    const order = [version, ...ENGINES.filter((v) => v !== version)];
    let lastErr = null;
    for (const v of order) {
      try {
        const { FilesetResolver, HandLandmarker } = await this._import(`${mpBase(v)}/vision_bundle.mjs`);
        this._fileset = await FilesetResolver.forVisionTasks(`${mpBase(v)}/wasm`);
        this._HandLandmarker = HandLandmarker;
        this.engine = v;
        if (v !== version) this.note = `MediaPipe ${version} could not be loaded, using ${v}`;
        return;
      } catch (err) {
        lastErr = err;
      }
    }
    this.error = `could not load MediaPipe: ${lastErr?.message ?? lastErr}`;
    throw lastErr;
  }

  // Switch MediaPipe build while running (re-creates the detector).
  async setEngine(version) {
    await this.loadEngine(version);
    await this.setDelegate(this.pref);
  }

  // Ask the browser to tell us about each new camera frame. `video.currentTime` is not a reliable "new frame"
  // signal for live camera streams on every mobile browser (it can sit still), so it is only a fallback.
  watchFrames() {
    const v = this.video;
    if (typeof v.requestVideoFrameCallback !== 'function') return;
    this._useFrameCallback = true;
    const tick = () => {
      this._frameReady = true;
      v.requestVideoFrameCallback(tick);
    };
    v.requestVideoFrameCallback(tick);
  }

  // (Re)create the detector with the first backend of the preference order that works.
  async setDelegate(pref) {
    if (this._switching) return;
    this._switching = true;
    this.pref = pref;
    const old = this.landmarker;
    this.landmarker = null; // detect() idles while we switch
    old?.close?.();
    try {
      let lastErr = null;
      for (const opt of delegateOrder(pref, isCoarse(), this.verdict)) {
        try {
          this.landmarker = await this._create(opt.delegate, 'VIDEO', opt.gl);
          this.delegate = opt.delegate;
          this.canvasInput = opt.canvas;
          this._watch = pref === 'auto' && isCoarse() && opt.delegate === 'GPU' && this.verdict !== 'ok';
          this._checks = 0;
          this._failures = 0;
          this.error = null;
          return;
        } catch (err) {
          lastErr = err;
        }
      }
      this.error = `hand model failed to start: ${lastErr?.message ?? lastErr}`;
      throw lastErr;
    } finally {
      this._switching = false;
    }
  }

  _create(delegate, runningMode = 'VIDEO', glCanvas = false) {
    return this._HandLandmarker.createFromOptions(this._fileset, {
      baseOptions: { modelAssetPath: MODEL_URL, delegate },
      // GPU processing is documented to need a canvas to bind its textures to; a fresh one per detector
      ...(delegate === 'GPU' && glCanvas ? { canvas: this._makeCanvas() } : {}),
      runningMode,
      numHands: 2,
      minHandDetectionConfidence: 0.5,
      minHandPresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
    });
  }

  // True when the camera has produced a frame we have not looked at yet.
  _newFrame(now) {
    const v = this.video;
    if (this._useFrameCallback) return this._frameReady;
    return v.currentTime !== this.lastVideoTime || now - this._lastDetectAt > NO_FRAME_SIGNAL_MS;
  }

  // Returns { landmarks, world } (image-space and metric 3D, one array per hand) for a new video frame, or null
  // if there is no new frame yet (or the detector is not ready or just failed).
  detect() {
    const v = this.video;
    const now = performance.now();
    if (!this.landmarker || v.readyState < 2 || !this._newFrame(now)) return null;
    this._frameReady = false;
    this.lastVideoTime = v.currentTime;
    this._lastDetectAt = now;
    let res;
    let input = v;
    try {
      if (this.canvasInput) input = this._snapshot(v, '_canvas');
      res = this.landmarker.detectForVideo(input, now);
    } catch (err) {
      this.error = `detector error: ${err?.message ?? err}`;
      // a backend that keeps throwing is replaced by the CPU one
      if (++this._failures >= 3 && this.delegate === 'GPU') this.setDelegate('cpu').catch(() => {});
      return null;
    }
    this._failures = 0;
    this.inferMs = performance.now() - now;
    this.stats.frames++;
    this.stats.lastAt = now;
    if (res.landmarks.length) this.stats.withHands++;
    this._selfCheck(now, input);
    return { landmarks: res.landmarks, world: res.worldLandmarks };
  }

  // Copy the current camera frame into a canvas (kept per slot so the copies never overwrite each other).
  _snapshot(source, slot) {
    const c = (this[slot] ??= this._makeCanvas());
    const w = source.videoWidth ?? source.width;
    const h = source.videoHeight ?? source.height;
    if (c.width !== w) c.width = w;
    if (c.height !== h) c.height = h;
    (c._ctx ??= c.getContext('2d')).drawImage(source, 0, 0, w, h);
    return c;
  }

  // The GPU backend can quietly return nothing on some phones. While it has never found a hand, now and then run
  // the same frame through a CPU detector: if that one finds a hand and the GPU one did not, the GPU one is broken
  // here, so switch to CPU and remember it. If the GPU backend finds a hand by itself, remember that it works.
  _selfCheck(now, input) {
    if (!this._watch || this._verifying || this.delegate !== 'GPU') return;
    if (this.stats.withHands > 0) {
      this._watch = false;
      this._setVerdict('ok');
      return;
    }
    if (this.stats.frames < 30 || now - this._lastCheck < VERIFY_EVERY_MS || this._checks >= VERIFY_MAX) return;
    this._lastCheck = now;
    this._checks++;
    this._verifying = true;
    const shot = this._snapshot(input, '_shot'); // this frame, frozen while the CPU detector gets ready
    this._verifyWithCpu(shot)
      .catch((err) => (this.error = `self-check failed: ${err?.message ?? err}`))
      .finally(() => (this._verifying = false));
  }

  async _verifyWithCpu(shot) {
    this._probe ??= await this._create('CPU', 'IMAGE');
    const found = this._probe.detect(shot).landmarks.length > 0;
    if (!found || this.delegate !== 'GPU' || this.stats.withHands > 0) return;
    this._watch = false;
    this.note = 'the GPU detector found no hands where the CPU one did, so switched to CPU';
    this._setVerdict('bad');
    this._probe.close?.();
    this._probe = null;
    await this.setDelegate('cpu');
  }

  _setVerdict(v) {
    this.verdict = v;
    this.onVerdict?.(v);
  }
}
