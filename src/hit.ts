type El = { frame: { x: number; y: number; w: number; h: number } };

/** Smallest-area element whose frame contains the point. Ties go to the earlier (front-most) one. */
export function hitTest<T extends El>(elements: T[], x: number, y: number): T | null {
  let best: T | null = null;
  for (const e of elements) {
    const f = e.frame;
    if (x < f.x || y < f.y || x >= f.x + f.w || y >= f.y + f.h) continue;
    if (!best || f.w * f.h < best.frame.w * best.frame.h) best = e;
  }
  return best;
}
