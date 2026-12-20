// Is a hand over a rectangle on the page (the camera view inset, which sits on top of part of the equipment)? Pure.
// Hand points are in stage pixels; `stageBox` is the stage's box on the page in CSS pixels and `stageSize` its drawing size.
export function pageRect(box, margin = 0) {
  return { x0: box.left - margin, x1: box.right + margin, y0: box.top - margin, y1: box.bottom + margin };
}

export function handsOverRect(hands, rect, stageBox, stageSize, margin = 28) {
  if (!hands?.length || !rect) return false;
  const sx = stageBox.width / stageSize.w;
  const sy = stageBox.height / stageSize.h;
  const r = pageRect(rect, margin);
  const inside = (p) => {
    if (!p) return false;
    const x = stageBox.left + p.x * sx;
    const y = stageBox.top + p.y * sy;
    return x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1;
  };
  // the cursor (where the hand acts), the flat hand's touch point, and the index fingertip
  return hands.some((h) => inside(h.track?.p) || inside(h.track?.pad) || inside(h.points?.[8]));
}
