// Hand detection on a background thread (a module worker), so the page keeps drawing while the model runs.
// Messages in:  { type: 'init', delegate: 'CPU' | 'GPU' }   create (or re-create) the detector
//               { type: 'frame', bitmap, ts }                detect hands in one camera frame
// Messages out: { type: 'ready', delegate }                  detector is up (delegate may differ from the request)
//               { type: 'result', landmarks, world, ms }     one finished frame
//               { type: 'error', message, fatal }
import { MP_BASE, MODEL_URL, HAND_OPTIONS } from './hands.js';

let mp = null; // the loaded MediaPipe module
let fileset = null;
let landmarker = null;

async function loadMediaPipe() {
  if (mp) return;
  mp = await import(`${MP_BASE}/vision_bundle.mjs`);
  fileset = await mp.FilesetResolver.forVisionTasks(`${MP_BASE}/wasm`, true); // true: ES-module wasm loader, for module workers
}

// MediaPipe import()s its wasm loader as an ES module here, which sets a global (self.ModuleFactory) that the library
// then clears after taking it. A browser runs a module once per URL, so creating a second detector from the same URL
// finds the global empty and fails with "ModuleFactory not set". Each creation therefore gets its own URL (a query
// string the server ignores), which makes the loader run again. The wasm binary itself is still fetched from cache.
let loads = 0;
const filesetForNextLoad = () => ({ ...fileset, wasmLoaderPath: `${fileset.wasmLoaderPath}?load=${++loads}` });

function create(delegate) {
  return mp.HandLandmarker.createFromOptions(filesetForNextLoad(), {
    baseOptions: { modelAssetPath: MODEL_URL, delegate },
    // GPU processing needs a canvas to bind textures to; in a worker that is an OffscreenCanvas
    ...(delegate === 'GPU' ? { canvas: new OffscreenCanvas(1, 1) } : {}),
    runningMode: 'VIDEO',
    ...HAND_OPTIONS,
  });
}

async function init(requested) {
  await loadMediaPipe();
  landmarker?.close();
  landmarker = null;
  let used = requested;
  try {
    landmarker = await create(requested);
  } catch (err) {
    if (requested !== 'GPU') throw err;
    used = 'CPU'; // no GPU in this worker: the CPU detector still works
    landmarker = await create('CPU');
  }
  postMessage({ type: 'ready', delegate: used });
}

onmessage = async ({ data }) => {
  try {
    if (data.type === 'init') {
      await init(data.delegate);
    } else if (data.type === 'frame') {
      const t0 = performance.now();
      let res;
      try {
        res = landmarker.detectForVideo(data.bitmap, data.ts);
      } finally {
        data.bitmap.close?.();
      }
      postMessage({ type: 'result', landmarks: res.landmarks, world: res.worldLandmarks, ms: performance.now() - t0 });
    }
  } catch (err) {
    postMessage({ type: 'error', message: err?.message ?? String(err), fatal: data.type === 'init' });
  }
};
