import {
  type BufferGeometry, CapsuleGeometry, DirectionalLight, HemisphereLight, Mesh, MeshStandardMaterial,
  PerspectiveCamera, Scene, SphereGeometry, Vector3, WebGLRenderer,
} from 'three';

import { JOINTS, limbEnds, LIMBS, Ragdoll, STAGE_HEIGHT, STANDING } from './ragdoll';

const FIELD_OF_VIEW = 26;
const REACH = 1.3;
/** Long enough to look at before it goes limp. */
const STANDING_SECONDS = 1.1;

export interface RagdollScene {
  helpUp(): void;
  dispose(): void;
}

/**
 * Draws the ragdoll, and lets a pointer pick it up and throw it. Stops drawing once it
 * comes to rest. Returns null without WebGL 2.
 */
export function createRagdollScene(
  container: HTMLElement,
  /** The browser can take the graphics context away, and may give it back. */
  onVisibleChange: (visible: boolean) => void,
): RagdollScene | null {
  const canvas = document.createElement('canvas');
  // Asked for here because the renderer logs to the console and throws when there is none
  const context = canvas.getContext('webgl2', { alpha: true, antialias: true });
  if (!context) return null;

  const renderer = new WebGLRenderer({ canvas, context });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
  canvas.className = 'absolute inset-0 h-full w-full touch-none cursor-grab active:cursor-grabbing';
  container.append(canvas);

  const scene = new Scene();
  const camera = new PerspectiveCamera(FIELD_OF_VIEW, 1, 1, 60);
  camera.position.set(0, STAGE_HEIGHT / 2, STAGE_HEIGHT / 2 / Math.tan((FIELD_OF_VIEW * Math.PI) / 360));
  scene.add(new HemisphereLight('#F8F8F2', '#123B32', 2.2));
  const light = new DirectionalLight('#FFFFFF', 2.4);
  light.position.set(-4, 9, 9);
  scene.add(light);

  const skin = new MeshStandardMaterial({ color: '#D2EDAA', roughness: 0.55 });
  const ink = new MeshStandardMaterial({ color: '#123B32', roughness: 0.6 });
  const geometries: BufferGeometry[] = [];
  const limbs = LIMBS.map((limb) => {
    const [from, to] = limbEnds(STANDING, limb);
    const geometry = new CapsuleGeometry(limb.radius, Math.hypot(to.x - from.x, to.y - from.y), 10, 24);
    geometries.push(geometry);
    const mesh = new Mesh(geometry, skin);
    scene.add(mesh);
    return { limb, mesh };
  });
  const dot = new SphereGeometry(0.09, 16, 12);
  geometries.push(dot);
  const joints = JOINTS.map((name) => {
    const mesh = new Mesh(dot, ink);
    scene.add(mesh);
    return { name, mesh };
  });

  const ragdoll = new Ragdoll();
  const up = new Vector3(0, 1, 0);
  let request = 0;
  let last = 0;

  function render() {
    const { pose } = ragdoll;
    for (const { limb, mesh } of limbs) {
      const [a, b] = limbEnds(pose, limb);
      const from = new Vector3(a.x, a.y, a.z);
      const to = new Vector3(b.x, b.y, b.z);
      mesh.position.lerpVectors(from, to, 0.5);
      mesh.quaternion.setFromUnitVectors(up, to.sub(from).normalize());
    }
    // On the side of the limb that faces the viewer, whichever way it has turned
    for (const { name, mesh } of joints) {
      const { x, y, z } = pose[name];
      mesh.position.set(x, y, z + ragdoll.points[name].radius);
    }
    renderer.render(scene, camera);
  }

  function step(now: number) {
    // A hidden tab stops drawing, and carries on from where it was
    ragdoll.advance(Math.min(0.05, Math.max(0, now - last) / 1000));
    last = now;
    render();
    request = ragdoll.resting ? 0 : requestAnimationFrame(step);
  }

  function run() {
    if (request !== 0) return;
    last = performance.now();
    request = requestAnimationFrame(step);
  }

  function resize() {
    const { clientWidth: width, clientHeight: height } = container;
    if (width === 0 || height === 0) return;
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    ragdoll.halfWidth = (STAGE_HEIGHT * camera.aspect) / 2;
    ragdoll.wake();
    render();
    run();
  }

  function at(event: PointerEvent): [number, number] {
    const { left, top, width, height } = canvas.getBoundingClientRect();
    const scale = STAGE_HEIGHT / height;
    return [(event.clientX - left - width / 2) * scale, STAGE_HEIGHT - (event.clientY - top) * scale];
  }
  const grab = (event: PointerEvent) => {
    if (!event.isPrimary || event.button !== 0 || !ragdoll.grab(...at(event), REACH)) return;
    canvas.setPointerCapture(event.pointerId);
    run();
  };
  const drag = (event: PointerEvent) => {
    if (event.isPrimary) ragdoll.drag(...at(event));
  };
  const release = (event: PointerEvent) => {
    if (event.isPrimary) ragdoll.release();
  };
  const lost = () => onVisibleChange(false);
  const restored = () => {
    render();
    onVisibleChange(true);
  };
  canvas.addEventListener('pointerdown', grab);
  canvas.addEventListener('pointermove', drag);
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);
  canvas.addEventListener('webglcontextlost', lost);
  canvas.addEventListener('webglcontextrestored', restored);
  const observer = new ResizeObserver(resize);
  observer.observe(container);

  ragdoll.stand(STANDING_SECONDS);
  resize();

  return {
    helpUp() {
      ragdoll.stand(STANDING_SECONDS);
      run();
    },
    dispose() {
      cancelAnimationFrame(request);
      observer.disconnect();
      canvas.removeEventListener('webglcontextlost', lost);
      canvas.removeEventListener('webglcontextrestored', restored);
      for (const geometry of geometries) geometry.dispose();
      skin.dispose();
      ink.dispose();
      renderer.dispose();
      // Browsers allow only a few contexts, and otherwise keep this one until it is garbage collected
      renderer.forceContextLoss();
      canvas.remove();
    },
  };
}
