/**
 * A person built from the logo's capsules, and the physics that makes them go limp.
 * Units are arbitrary. The floor is at y = 0 and y points up.
 */

export const STAGE_HEIGHT = 8;
/** Shallow, so that it falls to the side instead of folding up toward the viewer. */
const STAGE_DEPTH = 0.3;

/** Standing, seen from the front. `radius` is how near the floor or a wall it can get. */
const POSE = {
  crown: { x: 0, y: 6.3, z: 0, radius: 0.5 },
  neck: { x: 0, y: 4.75, z: 0, radius: 0.4 },
  leftShoulder: { x: -0.72, y: 4.45, z: 0, radius: 0.3 },
  rightShoulder: { x: 0.72, y: 4.45, z: 0, radius: 0.3 },
  leftElbow: { x: -1.3, y: 3.5, z: 0, radius: 0.24 },
  rightElbow: { x: 1.3, y: 3.5, z: 0, radius: 0.24 },
  leftHand: { x: -1.55, y: 2.4, z: 0, radius: 0.22 },
  rightHand: { x: 1.55, y: 2.4, z: 0, radius: 0.22 },
  pelvis: { x: 0, y: 3, z: 0, radius: 0.5 },
  leftHip: { x: -0.38, y: 2.75, z: 0, radius: 0.32 },
  rightHip: { x: 0.38, y: 2.75, z: 0, radius: 0.32 },
  leftKnee: { x: -0.5, y: 1.55, z: 0, radius: 0.28 },
  rightKnee: { x: 0.5, y: 1.55, z: 0, radius: 0.28 },
  leftFoot: { x: -0.58, y: 0.27, z: 0, radius: 0.27 },
  rightFoot: { x: 0.58, y: 0.27, z: 0, radius: 0.27 },
} as const;

export type PointName = keyof typeof POSE;
export const POINTS = Object.keys(POSE) as PointName[];
export const JOINTS = POINTS.filter((name) => /Shoulder|Elbow|Hip|Knee/.test(name));

/** Drawn as capsules, back to front. `start` skips part of the way from the first point, for the neck. */
export const LIMBS: { from: PointName; to: PointName; radius: number; start?: number }[] = [
  { from: 'leftHip', to: 'leftKnee', radius: 0.31 },
  { from: 'rightHip', to: 'rightKnee', radius: 0.31 },
  { from: 'leftKnee', to: 'leftFoot', radius: 0.26 },
  { from: 'rightKnee', to: 'rightFoot', radius: 0.26 },
  { from: 'neck', to: 'pelvis', radius: 0.68 },
  { from: 'leftShoulder', to: 'leftElbow', radius: 0.25 },
  { from: 'rightShoulder', to: 'rightElbow', radius: 0.25 },
  { from: 'leftElbow', to: 'leftHand', radius: 0.21 },
  { from: 'rightElbow', to: 'rightHand', radius: 0.21 },
  { from: 'neck', to: 'crown', radius: 0.45, start: 0.65 },
];

export interface Vector { x: number; y: number; z: number }

const distance = (a: Vector, b: Vector) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const limit = (value: number, most: number) => Math.min(most, Math.max(-most, value));

/** The two ends of a limb's center line. */
export function limbEnds(at: Record<PointName, Vector>, { from, to, start = 0 }: (typeof LIMBS)[number]): [Vector, Vector] {
  const [a, b] = [at[from], at[to]];
  return [
    { x: a.x + (b.x - a.x) * start, y: a.y + (b.y - a.y) * start, z: a.z + (b.z - a.z) * start },
    b,
  ];
}

export const STANDING: Record<PointName, Vector> = POSE;

const TORSO: PointName[] = ['neck', 'leftShoulder', 'rightShoulder', 'pelvis', 'leftHip', 'rightHip'];
const BONES: [PointName, PointName][] = [
  ['neck', 'crown'],
  ['leftShoulder', 'leftElbow'], ['leftElbow', 'leftHand'],
  ['rightShoulder', 'rightElbow'], ['rightElbow', 'rightHand'],
  ['leftHip', 'leftKnee'], ['leftKnee', 'leftFoot'],
  ['rightHip', 'rightKnee'], ['rightKnee', 'rightFoot'],
  // Every pair in the torso, which keeps it rigid
  ...TORSO.flatMap((a, i) => TORSO.slice(i + 1).map((b): [PointName, PointName] => [a, b])),
];

/** How close points may come. Keeps joints from folding flat and limbs from passing through each other. */
const JOINT_LIMITS: [PointName, PointName, number][] = [
  ['crown', 'leftShoulder', 1.35], ['crown', 'rightShoulder', 1.35], ['crown', 'pelvis', 2.4],
  ['leftShoulder', 'leftHand', 0.9], ['rightShoulder', 'rightHand', 0.9],
  ['leftHip', 'leftFoot', 1.1], ['rightHip', 'rightFoot', 1.1],
  ['neck', 'leftKnee', 1.5], ['neck', 'rightKnee', 1.5],
  ['leftKnee', 'rightKnee', 0.55], ['leftFoot', 'rightFoot', 0.5],
  ['leftHand', 'pelvis', 0.7], ['rightHand', 'pelvis', 0.7],
];

const STEP_SECONDS = 1 / 60;
const GRAVITY = 32 * STEP_SECONDS ** 2;
const PASSES = 14;
/** The farthest anything travels in a step, so that a hard fling can't pull the figure apart. */
const TOP_SPEED = 0.45;
const RESTING_SPEED = 0.004;
const RESTING_STEPS = 30;

interface Point extends Vector { before: Vector; readonly radius: number }

export class Ragdoll {
  readonly points: Record<PointName, Point>;
  /** Half the width between the walls. */
  halfWidth = 4;
  private grabbed: { name: PointName; x: number; y: number } | null = null;
  private standingSteps = 0;
  private standingAt = 0;
  private lean = 1;
  private restingSteps = 0;
  private remainder = 0;
  /** Where everything was a step ago. */
  private previous: Record<PointName, Vector> = POSE;

  constructor() {
    this.points = Object.fromEntries(POINTS.map((name) => {
      const { x, y, z, radius } = POSE[name];
      return [name, { x, y, z, radius, before: { x, y, z } }];
    })) as Record<PointName, Point>;
  }

  /**
   * Where to draw everything. Steps come 60 times a second, whatever the screen's rate, so this
   * is the part of the way from the last step to the newest that has passed.
   */
  get pose(): Record<PointName, Vector> {
    const part = this.remainder / STEP_SECONDS;
    return Object.fromEntries(POINTS.map((name) => {
      const [from, to] = [this.previous[name], this.points[name]];
      return [name, {
        x: from.x + (to.x - from.x) * part,
        y: from.y + (to.y - from.y) * part,
        z: from.z + (to.z - from.z) * part,
      }];
    })) as Record<PointName, Vector>;
  }

  get resting(): boolean {
    return this.restingSteps >= RESTING_STEPS;
  }

  /** Gets up where it lies, and goes limp again when the time is up. */
  stand(seconds: number) {
    this.standingSteps = Math.round(seconds / STEP_SECONDS);
    this.standingAt = limit(this.points.pelvis.x, Math.max(0, this.halfWidth - 2));
    this.restingSteps = 0;
  }

  /** Takes hold of the nearest point, if one is within reach. */
  grab(x: number, y: number, reach: number): boolean {
    const away = (name: PointName) => Math.hypot(this.points[name].x - x, this.points[name].y - y);
    const name = POINTS.reduce((nearest, next) => (away(next) < away(nearest) ? next : nearest));
    if (away(name) > reach) return false;
    this.grabbed = { name, x, y };
    this.standingSteps = 0;
    this.restingSteps = 0;
    return true;
  }

  drag(x: number, y: number) {
    if (this.grabbed) Object.assign(this.grabbed, { x, y });
  }

  release() {
    this.grabbed = null;
  }

  /** Wakes it, for when the walls have moved. */
  wake() {
    this.restingSteps = 0;
  }

  advance(seconds: number) {
    this.remainder += seconds;
    while (this.remainder >= STEP_SECONDS) {
      this.remainder -= STEP_SECONDS;
      this.step();
    }
  }

  private step() {
    this.previous = Object.fromEntries(
      POINTS.map((name) => {
        const { x, y, z } = this.points[name];
        return [name, { x, y, z }];
      }),
    ) as Record<PointName, Vector>;
    if (this.standingSteps > 0) {
      this.standUp();
      return;
    }
    for (const name of POINTS) {
      const point = this.points[name];
      const { x, y, z } = point;
      point.x += limit((x - point.before.x) * 0.985, TOP_SPEED);
      point.y += limit((y - point.before.y) * 0.985, TOP_SPEED) - GRAVITY;
      point.z += limit((z - point.before.z) * 0.95, TOP_SPEED);
      point.before = { x, y, z };
    }
    const held = this.grabbed && { ...this.grabbed, point: this.points[this.grabbed.name] };
    const holdX = held ? held.point.before.x + limit(held.x - held.point.before.x, TOP_SPEED) : 0;
    const holdY = held ? held.point.before.y + limit(held.y - held.point.before.y, TOP_SPEED) : 0;
    for (let pass = 0; pass < PASSES; pass++) {
      if (held) Object.assign(held.point, { x: holdX, y: holdY });
      for (const [a, b] of BONES) this.separate(a, b, distance(POSE[a], POSE[b]));
      for (const [a, b, least] of JOINT_LIMITS) {
        if (distance(this.points[a], this.points[b]) < least) this.separate(a, b, least);
      }
      this.keepInside();
    }
    const fastest = Math.max(...POINTS.map((name) => distance(this.points[name], this.previous[name])));
    this.restingSteps = !this.grabbed && fastest < RESTING_SPEED ? this.restingSteps + 1 : 0;
  }

  private standUp() {
    this.standingSteps--;
    for (const name of POINTS) {
      const point = this.points[name];
      point.x += (POSE[name].x + this.standingAt - point.x) * 0.14;
      point.y += (POSE[name].y - point.y) * 0.14;
      point.z += (POSE[name].z - point.z) * 0.14;
      point.before = { x: point.x, y: point.y, z: point.z };
    }
    if (this.standingSteps > 0) return;
    // Perfectly balanced, it would drop straight down. The knees give way, and it tips to alternate sides
    for (const name of ['crown', 'neck', 'leftShoulder', 'rightShoulder'] as const) {
      this.points[name].before.x -= 0.11 * this.lean;
    }
    this.points.leftKnee.before.z -= 0.05;
    this.points.rightKnee.before.x -= 0.05 * this.lean;
    this.lean = -this.lean;
  }

  /** Moves two points equally until they are `length` apart. */
  private separate(a: PointName, b: PointName, length: number) {
    const [from, to] = [this.points[a], this.points[b]];
    const apart = distance(from, to) || 1e-6;
    const share = (apart - length) / apart / 2;
    const [x, y, z] = [(to.x - from.x) * share, (to.y - from.y) * share, (to.z - from.z) * share];
    from.x += x; from.y += y; from.z += z;
    to.x -= x; to.y -= y; to.z -= z;
  }

  private keepInside() {
    for (const name of POINTS) {
      const point = this.points[name];
      const { radius, before } = point;
      point.x = limit(point.x, this.halfWidth - radius);
      point.z = limit(point.z, STAGE_DEPTH);
      point.y = Math.min(STAGE_HEIGHT - radius, point.y);
      if (point.y < radius) {
        point.y = radius;
        // Friction
        before.x += (point.x - before.x) * 0.06;
        before.z += (point.z - before.z) * 0.06;
      }
    }
  }
}
