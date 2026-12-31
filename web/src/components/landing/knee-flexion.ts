/** Last visit's measurement in the example. The range starts here, so the note never reports a loss. */
export const BASELINE_DEGREES = 95;
export const INITIAL_DEGREES = 110;
export const MAX_DEGREES = 140;

/** Where the knee sits in the drawing, as a fraction of its width and height. */
export const KNEE = { x: 0.64, y: 0.46 };

export function clampFlexion(degrees: number): number {
  return Math.min(MAX_DEGREES, Math.max(BASELINE_DEGREES, degrees));
}

/** Where the lower leg points, in radians counterclockwise from the right. The leg faces left and 0° is straight. */
export function lowerLegDirection(degrees: number): number {
  return Math.PI + (degrees * Math.PI) / 180;
}

/** Degrees of flexion added by a pointer moving around the knee. Offsets are from the knee, with y pointing down. */
export function dragDegrees(from: { x: number; y: number }, to: { x: number; y: number }): number {
  const turn = Math.atan2(-to.y, to.x) - Math.atan2(-from.y, from.x);
  // The short way around, because atan2 jumps by a full turn to the left of the knee
  return (Math.atan2(Math.sin(turn), Math.cos(turn)) * 180) / Math.PI;
}
