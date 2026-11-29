import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { safeCompileAsync, warmUp } from './warmUp';

describe('safeCompileAsync and warmUp', () => {
  it('resolves within timeout even if compileAsync hangs forever', async () => {
    const renderer = {
      compileAsync: vi.fn(() => new Promise<THREE.Object3D>(() => {})),
      compile: vi.fn(),
      initTexture: vi.fn(),
    } as unknown as THREE.WebGLRenderer;
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera();

    const t0 = performance.now();
    await safeCompileAsync(renderer, scene, camera, 40);
    const elapsed = performance.now() - t0;

    expect(renderer.compileAsync).toHaveBeenCalledTimes(1);
    expect(elapsed).toBeLessThan(300);
  });

  it('falls back to synchronous compile when compileAsync rejects', async () => {
    const renderer = {
      compileAsync: vi.fn(() => Promise.reject(new Error('driver stall'))),
      compile: vi.fn(),
      initTexture: vi.fn(),
    } as unknown as THREE.WebGLRenderer;
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera();

    await safeCompileAsync(renderer, scene, camera, 100);
    expect(renderer.compile).toHaveBeenCalledWith(scene, camera);
  });

  it('always restores hidden object visibility after warmUp', async () => {
    const renderer = {
      compileAsync: vi.fn(() => Promise.resolve(new THREE.Scene())),
      compile: vi.fn(),
      initTexture: vi.fn(),
    } as unknown as THREE.WebGLRenderer;
    const scene = new THREE.Scene();
    const hiddenMesh = new THREE.Mesh(
      new THREE.BoxGeometry(),
      new THREE.MeshBasicMaterial(),
    );
    hiddenMesh.visible = false;
    scene.add(hiddenMesh);
    const camera = new THREE.PerspectiveCamera();

    let sawVisibleDuringRender = false;
    await warmUp(renderer, scene, camera, () => {
      sawVisibleDuringRender = hiddenMesh.visible;
    });

    expect(sawVisibleDuringRender).toBe(true);
    expect(hiddenMesh.visible).toBe(false);
  });
});
