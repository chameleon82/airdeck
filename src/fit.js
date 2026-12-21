// How big the stage (the equipment) is on the page, and whether the camera picture is the right way round for it. Pure.
//
// The stage has the shape of the camera picture, so that a hand keeps its proportions from the camera to the screen. But after
// turning a phone or tablet the camera can go on delivering the old, upright-in-portrait picture (9:16) for a moment, or for
// good on some devices, and the equipment must not be drawn that shape in a landscape window: while they disagree the stage
// is 16:9 in a landscape window (and 9:16 in a portrait one).
export const DESIGN_ASPECT = 16 / 9;

export function stageSize({ videoW, videoH, winW, winH }) {
  const vw = videoW || 1280;
  const vh = videoH || 720;
  const winLandscape = winW >= winH;
  const camLandscape = vw >= vh;
  const aspect = camLandscape === winLandscape ? vw / vh : winLandscape ? DESIGN_ASPECT : 1 / DESIGN_ASPECT;
  const s = Math.min(winW / aspect, winH); // the height that fits: the width is aspect times it
  const h = Math.round(s);
  return { w: Math.round(s * aspect), h, aspect, cameraTurned: camLandscape !== winLandscape };
}

// The picture size to ask the camera for so that it matches the window's orientation (landscape or portrait).
export function wantedCameraSize({ winW, winH, coarse }) {
  const long = coarse ? 640 : 1280;
  const short = coarse ? 360 : 720;
  return winW >= winH ? { width: long, height: short } : { width: short, height: long };
}
