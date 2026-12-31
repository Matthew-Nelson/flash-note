import {
  CapsuleGeometry, Color, DirectionalLight, Group, HemisphereLight, InstancedMesh, Matrix4, Mesh,
  MeshStandardMaterial, PerspectiveCamera, Quaternion, Scene, SphereGeometry, Vector3, WebGLRenderer,
} from 'three';

import { BASELINE_DEGREES, KNEE, lowerLegDirection, MAX_DEGREES } from './knee-flexion';

const VIEW_HEIGHT = 10;
const FIELD_OF_VIEW = 28;
const LIMB_LENGTH = 5;
/** Long enough to run off the edge of the widest layout. */
const THIGH_LENGTH = 11;
const LIMB_RADIUS = 0.62;
const TRAIL_STEP = 5;
const TRAIL_COUNT = MAX_DEGREES / TRAIL_STEP;
/** How far each degree of the trail falls behind the leg. */
const TRAIL_DEPTH = 0.022;

const BACKGROUND = new Color('#123B32');
const EARLIER = new Color('#3F8A70');
const GAINED = new Color('#A9D178');
const BASELINE = new Color('#F8F8F2');
const LEG = new Color('#D2EDAA');

/** Seconds for the leg to cover most of the way to a new angle. */
const FOLLOW_SECONDS = 0.05;
const ENTRANCE_SECONDS = 0.45;
const SETTLED_DEGREES = 0.05;

export interface GoniometerScene {
  setAngle(degrees: number): void;
  dispose(): void;
}

interface Options {
  angle: number;
  /** Read at each change, because the visitor can switch it at any time. */
  reducedMotion: () => boolean;
  /** The browser can take the graphics context away, and may give it back. */
  onVisibleChange: (visible: boolean) => void;
}

function trailColor(degrees: number): Color {
  if (degrees === BASELINE_DEGREES) return BASELINE;
  if (degrees > BASELINE_DEGREES) return GAINED;
  // Fades in from the background, so the oldest frames don't compete with the text over them
  return BACKGROUND.clone().lerp(EARLIER, 0.06 + 0.94 * (degrees / BASELINE_DEGREES) ** 1.6);
}

/**
 * A leg bending at the knee, leaving a frame behind every few degrees.
 * Draws only while something is changing. Returns null without WebGL 2.
 */
export function createGoniometerScene(container: HTMLElement, options: Options): GoniometerScene | null {
  const canvas = document.createElement('canvas');
  // Asked for here because the renderer logs to the console and throws when there is none
  const context = canvas.getContext('webgl2', { alpha: true, antialias: true });
  if (!context) return null;

  const renderer = new WebGLRenderer({ canvas, context });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
  canvas.className = 'block h-full w-full';
  container.append(canvas);

  const scene = new Scene();
  const camera = new PerspectiveCamera(FIELD_OF_VIEW, 1, 1, 60);
  camera.position.z = VIEW_HEIGHT / 2 / Math.tan((FIELD_OF_VIEW * Math.PI) / 360);
  scene.add(new HemisphereLight('#F8F8F2', '#123B32', 2.2));
  const light = new DirectionalLight('#FFFFFF', 2.4);
  light.position.set(-4, 7, 9);
  scene.add(light);

  const leg = new Group();
  // Turned slightly, which is what shows the trail's depth
  leg.rotation.set(0.12, 0.3, 0);
  scene.add(leg);

  // Both start at the knee, so that they turn around it
  const limb = new CapsuleGeometry(LIMB_RADIUS, LIMB_LENGTH - LIMB_RADIUS, 12, 28).translate(0, LIMB_LENGTH / 2, 0);
  const upperLimb = new CapsuleGeometry(LIMB_RADIUS, THIGH_LENGTH - LIMB_RADIUS, 12, 28).translate(0, THIGH_LENGTH / 2, 0);
  const joint = new SphereGeometry(0.2, 20, 14);
  const legMaterial = new MeshStandardMaterial({ color: LEG, roughness: 0.55 });
  const jointMaterial = new MeshStandardMaterial({ color: BACKGROUND, roughness: 0.6 });
  const trailMaterial = new MeshStandardMaterial({ roughness: 0.75 });

  const up = new Vector3(0, 1, 0);
  const oneSize = new Vector3(1, 1, 1);
  const towards = (degrees: number) =>
    new Quaternion().setFromUnitVectors(
      up,
      new Vector3(Math.cos(lowerLegDirection(degrees)), Math.sin(lowerLegDirection(degrees)), 0),
    );

  const thigh = new Mesh(upperLimb, legMaterial);
  thigh.quaternion.setFromUnitVectors(up, new Vector3(1, 0, 0));
  const lowerLeg = new Mesh(limb, legMaterial);
  const knee = new Mesh(joint, jointMaterial);
  knee.position.z = LIMB_RADIUS;
  const trail = new InstancedMesh(limb, trailMaterial, TRAIL_COUNT);
  // The frames move, and its bounds are measured only once
  trail.frustumCulled = false;
  for (let i = 0; i < TRAIL_COUNT; i++) trail.setColorAt(i, trailColor(i * TRAIL_STEP));
  leg.add(thigh, lowerLeg, knee, trail);

  let target = options.angle;
  let shown = options.reducedMotion() ? target : 0;
  let entering = true;
  let request = 0;
  let last = 0;

  function pose() {
    lowerLeg.quaternion.copy(towards(shown));
    const matrix = new Matrix4();
    let count = 0;
    while (count < TRAIL_COUNT && count * TRAIL_STEP < shown) {
      const degrees = count * TRAIL_STEP;
      const behind = new Vector3(0, 0, -(shown - degrees) * TRAIL_DEPTH);
      trail.setMatrixAt(count, matrix.compose(behind, towards(degrees), oneSize));
      count++;
    }
    trail.count = count;
    trail.instanceMatrix.needsUpdate = true;
  }

  function render() {
    pose();
    renderer.render(scene, camera);
  }

  function step(now: number) {
    const seconds = Math.min(0.05, Math.max(0, now - last) / 1000);
    last = now;
    shown += (target - shown) * (1 - Math.exp(-seconds / (entering ? ENTRANCE_SECONDS : FOLLOW_SECONDS)));
    const settled = Math.abs(target - shown) < SETTLED_DEGREES;
    if (settled) {
      shown = target;
      entering = false;
    }
    render();
    request = settled ? 0 : requestAnimationFrame(step);
  }

  function move() {
    if (options.reducedMotion()) {
      cancelAnimationFrame(request);
      request = 0;
      shown = target;
      render();
    } else if (request === 0) {
      last = performance.now();
      request = requestAnimationFrame(step);
    }
  }

  function resize() {
    const { clientWidth: width, clientHeight: height } = container;
    if (width === 0 || height === 0) return;
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    leg.position.set((KNEE.x - 0.5) * VIEW_HEIGHT * camera.aspect, (0.5 - KNEE.y) * VIEW_HEIGHT, 0);
    render();
  }

  const lost = () => options.onVisibleChange(false);
  const restored = () => {
    render();
    options.onVisibleChange(true);
  };
  canvas.addEventListener('webglcontextlost', lost);
  canvas.addEventListener('webglcontextrestored', restored);
  const observer = new ResizeObserver(resize);
  observer.observe(container);
  resize();
  move();

  return {
    setAngle(degrees) {
      target = degrees;
      entering = false;
      move();
    },
    dispose() {
      cancelAnimationFrame(request);
      observer.disconnect();
      canvas.removeEventListener('webglcontextlost', lost);
      canvas.removeEventListener('webglcontextrestored', restored);
      trail.dispose();
      limb.dispose();
      upperLimb.dispose();
      joint.dispose();
      legMaterial.dispose();
      jointMaterial.dispose();
      trailMaterial.dispose();
      renderer.dispose();
      // Browsers allow only a few contexts, and otherwise keep this one until it is garbage collected
      renderer.forceContextLoss();
      canvas.remove();
    },
  };
}
