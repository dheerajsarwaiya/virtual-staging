// Single-view metrology along one edge.
//
// A wall edge is a straight line in the world, so it's a straight line in the image — but
// perspective foreshortens it: equal world lengths map to unequal image lengths. Given the
// edge's vanishing point V (where world-parallel lines meet in the image), the world length
// between two image points is a projective (Möbius) function of position along the line:
//
//   w(t) = t / (tV − t)          // maps A→0 and V→∞ (world infinity)
//
// so a known sub-segment (e.g. a door) fixes the scale and yields the full edge length.

type Pt = [number, number];

// Intersection of the lines through (p1,p2) and (p3,p4). Null if (near) parallel — then the
// vanishing point is at infinity and lengths along the edge are simply proportional.
export function lineIntersect(p1: Pt, p2: Pt, p3: Pt, p4: Pt): Pt | null {
  const [x1, y1] = p1, [x2, y2] = p2, [x3, y3] = p3, [x4, y4] = p4;
  const den = (x1 - x2) * (y3 - y4) - (y1 - y2) * (x3 - x4);
  if (Math.abs(den) < 1e-6) return null;
  const a = x1 * y2 - y1 * x2, b = x3 * y4 - y3 * x4;
  return [(a * (x3 - x4) - (x1 - x2) * b) / den, (a * (y3 - y4) - (y1 - y2) * b) / den];
}

// Project a world point [x,y,z] to padded-frame pixels via K (3x3), R (3x3, world→camera),
// t (3). Then padded→raw using the resize_and_pad crop box, for overlaying on the photo.
export function projectPadded(
  K: number[][], R: number[][], t: number[], X: [number, number, number],
): Pt {
  const cx = R[0][0] * X[0] + R[0][1] * X[1] + R[0][2] * X[2] + t[0];
  const cy = R[1][0] * X[0] + R[1][1] * X[1] + R[1][2] * X[2] + t[1];
  const cz = R[2][0] * X[0] + R[2][1] * X[1] + R[2][2] * X[2] + t[2];
  return [(K[0][0] * cx) / cz + K[0][2], (K[1][1] * cy) / cz + K[1][2]];
}

export function paddedToRaw(
  p: Pt, cropBox: [number, number, number, number], nw: number, nh: number,
): Pt {
  const [x1, y1, x2, y2] = cropBox;
  return [((p[0] - x1) * nw) / (x2 - x1), ((p[1] - y1) * nh) / (y2 - y1)];
}

// Full length of edge A→B given a sub-segment (fracA..fracB along A→B, in image space) of
// known real length `subLen`, and the edge's vanishing point V (null = no foreshortening).
export function edgeLengthFromSubsegment(
  A: Pt, B: Pt, V: Pt | null, fracA: number, fracB: number, subLen: number,
): number {
  const len = Math.hypot(B[0] - A[0], B[1] - A[1]);
  const tB = len, tP1 = fracA * len, tP2 = fracB * len;
  if (!V) return (subLen * tB) / (tP2 - tP1); // VP at infinity → linear proportion
  const u: Pt = [(B[0] - A[0]) / len, (B[1] - A[1]) / len];
  const tV = (V[0] - A[0]) * u[0] + (V[1] - A[1]) * u[1]; // V's position along the edge line
  const w = (t: number) => t / (tV - t);
  return (subLen * w(tB)) / (w(tP2) - w(tP1));
}
