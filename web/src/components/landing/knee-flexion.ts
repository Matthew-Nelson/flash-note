/** Last visit's measurement in the example. The range starts here, so the note never reports a loss. */
export const BASELINE_DEGREES = 95;
export const INITIAL_DEGREES = 110;
export const MAX_DEGREES = 140;

/** Where the knee sits in the drawing, as a fraction of its width and height. */
export const KNEE = { x: 0.64, y: 0.46 };

function clampFlexion(degrees: number): number {
  return Math.min(MAX_DEGREES, Math.max(BASELINE_DEGREES, degrees));
}

/** Where the lower leg points, in radians counterclockwise from the right. The leg faces left and 0° is straight. */
export function lowerLegDirection(degrees: number): number {
  return Math.PI + (degrees * Math.PI) / 180;
}

const MIDDLE_DEGREES = (BASELINE_DEGREES + MAX_DEGREES) / 2;

/** Which way a pointer is from the knee, in degrees. Flexion and this angle grow together. y points down. */
export function pointerDegrees(fromKnee: { x: number; y: number }): number {
  return (Math.atan2(-fromKnee.y, fromKnee.x) * 180) / Math.PI;
}

/**
 * The nearest flexion the knee allows to where a pointer is pulling it. Angles repeat every
 * full turn, so past the far side of the circle the leg goes to its other limit.
 */
export function pulledFlexion(degrees: number): number {
  const turns = Math.round((degrees - MIDDLE_DEGREES) / 360);
  return clampFlexion(degrees - turns * 360);
}
