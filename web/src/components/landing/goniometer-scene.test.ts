import { InstancedMesh, Matrix4, type Object3D, Quaternion, type Scene, Vector3 } from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createGoniometerScene } from './goniometer-scene';

// jsdom has no WebGL, so only the renderer is replaced. The scene it is given is real.
const gpu = vi.hoisted(() => ({
  scene: null as Scene | null, renders: 0, size: [0, 0], released: 0,
}));
vi.mock('three', async (importOriginal) => ({
  ...(await importOriginal<typeof import('three')>()),
  WebGLRenderer: class {
    setPixelRatio() {}
    setSize(width: number, height: number) { gpu.size = [width, height]; }
    render(scene: Scene) { gpu.scene = scene; gpu.renders++; }
    dispose() {}
    forceContextLoss() { gpu.released++; }
  },
}));

let resize: () => void;
let container: HTMLElement;
let frames: FrameRequestCallback[];
let now: number;

/** Runs frames at 60 a second until the scene stops asking for them. */
function settle(limit = 600): number {
  let count = 0;
  while (frames.length > 0) {
    if (++count > limit) throw new Error('The scene never stopped drawing');
    now += 1000 / 60;
    frames.shift()?.(now);
  }
  return count;
}

function trail(): InstancedMesh {
  const found: Object3D[] = [];
  gpu.scene?.traverse((object) => { if (object instanceof InstancedMesh) found.push(object); });
  if (!found[0]) throw new Error('No trail was drawn');
  return found[0] as InstancedMesh;
}

/** The flexion that the lower leg, the second mesh of the group, is showing. */
function shownFlexion(): number {
  const leg = trail().parent?.children[1];
  const direction = new Vector3(0, 1, 0).applyQuaternion(leg?.quaternion ?? new Quaternion());
  return ((Math.atan2(direction.y, direction.x) * 180) / Math.PI + 540) % 360;
}

function create({ angle = 110, reduced = false, onVisibleChange = vi.fn() } = {}) {
  const scene = createGoniometerScene(container, { angle, reducedMotion: () => reduced, onVisibleChange });
  if (!scene) throw new Error('No scene');
  return scene;
}

beforeEach(() => {
  Object.assign(gpu, { scene: null, renders: 0, size: [0, 0], released: 0 });
  frames = [];
  now = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback));
  vi.stubGlobal('cancelAnimationFrame', () => { frames = []; });
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { resize = callback; }
    observe() {}
    disconnect() {}
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({} as unknown as null);
  container = document.createElement('div');
  Object.defineProperties(container, {
    clientWidth: { value: 600, configurable: true }, clientHeight: { value: 400 },
  });
  document.body.append(container);
});

afterEach(() => container.remove());

describe('createGoniometerScene', () => {
  it('returns null and adds nothing without WebGL', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    expect(createGoniometerScene(container, { angle: 110, reducedMotion: () => false, onVisibleChange: vi.fn() })).toBeNull();
    expect(container.childElementCount).toBe(0);
  });

  it('swings out from straight to its first angle, then stops drawing', () => {
    create({ angle: 110 });
    expect(shownFlexion()).toBeCloseTo(0);
    settle();
    expect(shownFlexion()).toBeCloseTo(110);
    const { renders } = gpu;
    settle();
    expect(gpu.renders).toBe(renders);
  });

  it('follows a new angle and leaves a frame for every five degrees behind it', () => {
    const scene = create();
    settle();
    scene.setAngle(140);
    settle();
    expect(shownFlexion()).toBeCloseTo(140);
    expect(trail().count).toBe(28);
    scene.setAngle(95);
    settle();
    expect(trail().count).toBe(19);
    const depth = (index: number) => {
      const matrix = new Matrix4();
      trail().getMatrixAt(index, matrix);
      return new Vector3().setFromMatrixPosition(matrix).z;
    };
    expect(depth(0)).toBeLessThan(depth(18));
    expect(depth(18)).toBeLessThan(0);
  });

  it('goes straight to each angle with reduced motion', () => {
    const scene = create({ reduced: true });
    expect(shownFlexion()).toBeCloseTo(110);
    scene.setAngle(130);
    expect(shownFlexion()).toBeCloseTo(130);
    expect(frames).toHaveLength(0);
  });

  it('redraws when its container changes size, but not while hidden', () => {
    create({ reduced: true });
    Object.defineProperty(container, 'clientWidth', { value: 320, configurable: true });
    resize();
    expect(gpu.size).toEqual([320, 400]);
    Object.defineProperty(container, 'clientWidth', { value: 0, configurable: true });
    resize();
    expect(gpu.size).toEqual([320, 400]);
  });

  it('reports a lost and restored graphics context, and draws again', () => {
    const onVisibleChange = vi.fn();
    create({ reduced: true, onVisibleChange });
    const canvas = container.querySelector('canvas');
    canvas?.dispatchEvent(new Event('webglcontextlost'));
    expect(onVisibleChange).toHaveBeenLastCalledWith(false);
    const { renders } = gpu;
    canvas?.dispatchEvent(new Event('webglcontextrestored'));
    expect(onVisibleChange).toHaveBeenLastCalledWith(true);
    expect(gpu.renders).toBe(renders + 1);
  });

  it('stops drawing and releases the graphics context when disposed', () => {
    const scene = create();
    expect(frames).toHaveLength(1);
    scene.dispose();
    expect(frames).toHaveLength(0);
    expect(gpu.released).toBe(1);
    expect(container.childElementCount).toBe(0);
  });
});
