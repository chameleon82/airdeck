// Test-only module hook: serve the MediaPipe CDN URL from a local fake, so detector-worker.js can run in node.
export async function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith('https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@')) {
    return { url: new URL('./fake-mediapipe.mjs', import.meta.url).href, shortCircuit: true };
  }
  return nextResolve(specifier, context);
}
