// Hand tracking with the detector on a background thread. Same surface as HandTracker (hands.js) as far as the
// page uses it: init(), detect(), setDelegate(), stats, label, error, note, inferMs.
//
// The page never waits for the model: detect() starts a new detection when the camera has a fresh frame and the
// worker is free (one frame in flight at a time; frames arriving meanwhile are skipped, so latency stays low), and
// hands over a finished result once. The screen and audio keep running at full speed in between.
import { HandTracker, startCamera, isCoarse } from './hands.js';

const NO_FRAME_SIGNAL_MS = 33;
const INIT_TIMEOUT_MS = 60000; // downloading the model and wasm on a slow connection takes a while

export class WorkerTracker {
  constructor(video, { makeWorker = () => new Worker(new URL('./detector-worker.js', import.meta.url), { type: 'module' }) } = {}) {
    this.video = video;
    this._makeWorker = makeWorker;
    this.worker = null;
    this.ready = false;
    this.delegate = null;
    this.pref = 'auto';
    this.verdict = null; // unused here (the GPU self-check lives in HandTracker); kept so both trackers look alike
    this.onVerdict = null;
    this.note = null;
    this.error = null;
    this.inferMs = 0;
    this.stats = { frames: 0, withHands: 0, lastAt: 0 };
    this._busy = false; // a frame is out with the worker
    this._result = null;
    this._frameReady = false;
    this._useFrameCallback = false;
    this._lastDetectAt = 0;
    this._lastVideoTime = -1;
    this._pending = null; // { resolve, reject } for the current init
    this._disposed = false;
  }

  get landmarker() {
    return this.ready ? this.worker : null; // the page only asks whether a detector is running
  }

  get label() {
    return this.delegate ? `${this.delegate}·worker` : null;
  }

  async init(pref = 'auto') {
    if (!this.video.srcObject) await startCamera(this.video);
    this._watchFrames();
    this.worker = this._makeWorker();
    this.worker.onmessage = ({ data }) => this._onMessage(data);
    this.worker.onerror = (e) => this._fail(`background detector crashed: ${e?.message ?? 'script failed to load'}`);
    await this.setDelegate(pref);
  }

  // Which backend the worker should try: phones default to CPU (reliable), 'gpu' asks for the GPU one.
  async setDelegate(pref) {
    this.pref = pref;
    this.ready = false;
    this._busy = false;
    this._result = null;
    const delegate = pref === 'gpu' ? 'GPU' : 'CPU';
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => this._fail('background detector took too long to start'), INIT_TIMEOUT_MS);
      this._pending = {
        resolve: (v) => (clearTimeout(timer), resolve(v)),
        reject: (e) => (clearTimeout(timer), reject(e)),
      };
      this.worker.postMessage({ type: 'init', delegate });
    });
  }

  _onMessage(data) {
    if (this._disposed) return;
    if (data.type === 'ready') {
      this.ready = true;
      this.delegate = data.delegate;
      this.error = null;
      if (this.pref === 'gpu' && data.delegate !== 'GPU') this.note = 'no GPU in the background thread, using CPU';
      this._pending?.resolve();
      this._pending = null;
    } else if (data.type === 'result') {
      this._busy = false;
      this.inferMs = data.ms;
      this.stats.frames++;
      this.stats.lastAt = performance.now();
      if (data.landmarks.length) this.stats.withHands++;
      this._result = { landmarks: data.landmarks, world: data.world };
    } else if (data.type === 'error') {
      this._busy = false;
      if (data.fatal) this._fail(`hand model failed to start: ${data.message}`);
      else this.error = `detector error: ${data.message}`;
    }
  }

  _fail(message) {
    this.error = message;
    this._pending?.reject(new Error(message));
    this._pending = null;
  }

  _watchFrames() {
    const v = this.video;
    if (typeof v.requestVideoFrameCallback !== 'function') return;
    this._useFrameCallback = true;
    const tick = () => {
      if (this._disposed) return;
      this._frameReady = true;
      v.requestVideoFrameCallback(tick);
    };
    v.requestVideoFrameCallback(tick);
  }

  _newFrame(now) {
    if (this._useFrameCallback) return this._frameReady;
    return this.video.currentTime !== this._lastVideoTime || now - this._lastDetectAt > NO_FRAME_SIGNAL_MS;
  }

  // Call every animation frame. Starts a detection if one can start, and returns a finished result at most once.
  detect() {
    const v = this.video;
    const now = performance.now();
    if (this.ready && !this._busy && v.readyState >= 2 && this._newFrame(now)) this._submit(now);
    const result = this._result;
    this._result = null;
    return result;
  }

  _submit(now) {
    this._frameReady = false;
    this._lastVideoTime = this.video.currentTime;
    this._lastDetectAt = now;
    this._busy = true;
    createImageBitmap(this.video)
      .then((bitmap) => {
        if (this._disposed || !this.ready) return bitmap.close?.();
        this.worker.postMessage({ type: 'frame', bitmap, ts: now }, [bitmap]);
      })
      .catch((err) => {
        this._busy = false;
        this.error = `could not read the camera frame: ${err?.message ?? err}`;
      });
  }

  dispose() {
    this._disposed = true;
    this.ready = false;
    this.worker?.terminate?.();
  }
}

// Pick and start a tracker. The background-thread one is the default on phones (and when asked for); if it can't
// start, fall back to the main-thread one so the app still works.
export async function createTracker(video, opts = {}) {
  const {
    threading = 'auto',
    pref = 'auto',
    coarse = isCoarse(),
    hasWorker = typeof Worker !== 'undefined',
    verdict = null,
    onVerdict = null,
    makeWorkerTracker = (v) => new WorkerTracker(v),
    makeMainTracker = (v) => new HandTracker(v),
    openCamera = startCamera,
  } = opts;
  if (!video.srcObject) await openCamera(video);
  let note = null;
  if (threading === 'worker' || (threading === 'auto' && coarse)) {
    if (hasWorker) {
      const w = makeWorkerTracker(video);
      try {
        await w.init(pref);
        return w;
      } catch (err) {
        w.dispose?.();
        note = `background detector unavailable (${err?.message ?? err}), using the main thread`;
      }
    } else if (threading === 'worker') {
      note = 'this browser has no background threads, using the main thread';
    }
  }
  const m = makeMainTracker(video);
  m.verdict = verdict;
  m.onVerdict = onVerdict;
  await m.init(pref);
  if (note) m.note = note;
  return m;
}
