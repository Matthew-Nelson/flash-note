import { Mesh, type Scene, type Vector3 } from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createRagdollScene } from './ragdoll-scene';

// jsdom has no WebGL, so only the renderer is replaced. The scene and the physics are real.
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

const SIZE = { width: 400, height: 400 };
let resize: () => void;
let container: HTMLElement;
let frames: FrameRequestCallback[];
let now: number;

function run(count: number) {
  for (let i = 0; i < count && frames.length > 0; i++) {
    now += 1000 / 60;
    frames.shift()?.(now);
  }
}

function settle() {
  run(900);
  expect(frames).toHaveLength(0);
}

/** The torso is the fifth limb, and the head the last. */
function limb(index: number): Vector3 {
  const mesh = gpu.scene?.children.filter((child) => child instanceof Mesh)[index];
  if (!mesh) throw new Error('Nothing was drawn');
  return mesh.position;
}
const head = () => limb(9);

function create(onVisibleChange = vi.fn()) {
  const scene = createRagdollScene(container, onVisibleChange);
  if (!scene) throw new Error('No scene');
  return scene;
}

/** jsdom's PointerEvent drops coordinates. The stage is 8 units high, so a unit is 50px. */
function pointer(type: string, x: number, y: number, init: { isPrimary?: boolean; button?: number } = {}) {
  const event = new MouseEvent(type, { clientX: 200 + x * 50, clientY: 400 - y * 50, button: init.button ?? 0 });
  Object.assign(event, { pointerId: 1, isPrimary: init.isPrimary ?? true });
  container.querySelector('canvas')?.dispatchEvent(event);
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
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect')
    .mockReturnValue(new DOMRect(0, 0, SIZE.width, SIZE.height));
  HTMLElement.prototype.setPointerCapture = vi.fn();
  container = document.createElement('div');
  Object.defineProperties(container, {
    clientWidth: { value: SIZE.width, configurable: true }, clientHeight: { value: SIZE.height },
  });
  document.body.append(container);
});

afterEach(() => container.remove());

describe('createRagdollScene', () => {
  it('returns null and adds nothing without WebGL', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    expect(createRagdollScene(container, vi.fn())).toBeNull();
    expect(container.childElementCount).toBe(0);
  });

  it('stands, falls over, stops drawing, and gets up again when helped', () => {
    const scene = create();
    const standing = head().y;
    run(30);
    expect(head().y).toBeCloseTo(standing);
    settle();
    expect(head().y).toBeLessThan(standing / 2);
    scene.helpUp();
    run(50);
    expect(head().y).toBeCloseTo(standing, 1);
    settle();
  });

  it('can be picked up by the head, and falls when let go', () => {
    create();
    settle();
    pointer('pointerdown', head().x, head().y);
    pointer('pointermove', 0, 7);
    run(120);
    expect(head().y).toBeGreaterThan(5.5);
    pointer('pointerup', 0, 7);
    settle();
    expect(head().y).toBeLessThan(3);
  });

  it('ignores other buttons, extra fingers, and empty space', () => {
    create();
    settle();
    pointer('pointerdown', head().x, head().y, { button: 2 });
    pointer('pointerdown', head().x, head().y, { isPrimary: false });
    pointer('pointerdown', 0, 7.5);
    expect(frames).toHaveLength(0);

    pointer('pointerdown', head().x, head().y);
    pointer('pointermove', 0, 7);
    pointer('pointermove', 0, 0, { isPrimary: false });
    pointer('pointerup', 0, 0, { isPrimary: false });
    run(120);
    expect(head().y).toBeGreaterThan(5.5);
  });

  it('keeps the figure inside a narrower stage, and skips a hidden one', () => {
    create();
    settle();
    Object.defineProperty(container, 'clientWidth', { value: 300, configurable: true });
    resize();
    expect(gpu.size).toEqual([300, 400]);
    settle();
    expect(Math.abs(head().x)).toBeLessThan(3);
    Object.defineProperty(container, 'clientWidth', { value: 0, configurable: true });
    resize();
    expect(gpu.size).toEqual([300, 400]);
  });

  it('reports a lost and restored graphics context, and draws again', () => {
    const onVisibleChange = vi.fn();
    create(onVisibleChange);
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
