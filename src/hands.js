// Webcam + MediaPipe Hand Landmarker.
const MP_VERSION = '0.10.21';
const MP_BASE = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_VERSION}`;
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

// Which detector backends to try, in order. The GPU one is fastest but misbehaves on some phones (it can throw,
// or quietly return nothing), so phones default to the CPU backend; `pref` is 'auto' | 'gpu' | 'cpu'.
export function delegateOrder(pref, coarse) {
  if (pref === 'gpu') return ['GPU', 'CPU'];
  if (pref === 'cpu') return ['CPU'];
  return coarse ? ['CPU'] : ['GPU', 'CPU'];
}

export class HandTracker {
  constructor(video) {
    this.video = video;
    this.landmarker = null;
    this.delegate = null; // 'GPU' | 'CPU' once running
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
  }

  async init(pref = 'auto') {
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

    const { FilesetResolver, HandLandmarker } = await import(`${MP_BASE}/vision_bundle.mjs`);
    this._HandLandmarker = HandLandmarker;
    this._fileset = await FilesetResolver.forVisionTasks(`${MP_BASE}/wasm`);
    await this.setDelegate(pref);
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
    const old = this.landmarker;
    this.landmarker = null; // detect() idles while we switch
    old?.close?.();
    try {
      let lastErr = null;
      for (const delegate of delegateOrder(pref, isCoarse())) {
        try {
          this.landmarker = await this._create(delegate);
          this.delegate = delegate;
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

  _create(delegate) {
    return this._HandLandmarker.createFromOptions(this._fileset, {
      baseOptions: { modelAssetPath: MODEL_URL, delegate },
      runningMode: 'VIDEO',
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
    try {
      res = this.landmarker.detectForVideo(v, now);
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
    return { landmarks: res.landmarks, world: res.worldLandmarks };
  }
}
