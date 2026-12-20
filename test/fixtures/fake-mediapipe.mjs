// A stand-in for MediaPipe Tasks Vision. Behaviour is steered through globalThis.__mp.
const mp = (globalThis.__mp ??= { log: [], gpuFails: false, createFails: false, detectThrows: false, hands: 1 });
// The real library import()s the wasm loader module, which sets self.ModuleFactory; the library then clears it. A module
// runs once per URL, so loading the same URL again leaves ModuleFactory unset ("ModuleFactory not set.").
const loadedLoaders = (globalThis.__loaders ??= new Set());

export const FilesetResolver = {
  forVisionTasks: async (base, useModule) => {
    mp.log.push(`fileset ${base} module=${useModule}`);
    return { wasmLoaderPath: `${base}/vision_wasm${useModule ? '_module' : ''}_internal.js`, wasmBinaryPath: `${base}/vision_wasm_internal.wasm` };
  },
};

export const HandLandmarker = {
  createFromOptions: async (fileset, options) => {
    mp.log.push(`create ${options.baseOptions.delegate} ${options.runningMode} hands=${options.numHands}${options.canvas ? ' canvas' : ''}`);
    if (loadedLoaders.has(fileset.wasmLoaderPath)) throw new Error('ModuleFactory not set.');
    loadedLoaders.add(fileset.wasmLoaderPath);
    if (mp.createFails) throw new Error('model download failed');
    if (options.baseOptions.delegate === 'GPU' && mp.gpuFails) throw new Error('no WebGL2 in this worker');
    return {
      closed: false,
      close() { this.closed = true; mp.log.push('close'); },
      detectForVideo(bitmap, ts) {
        mp.log.push(`detect ${ts}`);
        if (mp.detectThrows) throw new Error('inference blew up');
        const lm = Array.from({ length: 21 }, () => ({ x: 0.5, y: 0.5, z: 0 }));
        return { landmarks: Array.from({ length: mp.hands }, () => lm), worldLandmarks: Array.from({ length: mp.hands }, () => lm) };
      },
    };
  },
};
