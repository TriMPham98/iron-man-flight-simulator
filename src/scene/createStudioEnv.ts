import * as THREE from 'three';
import { COLORS } from '../utils/colors';

/**
 * Bake a warm studio PMREM so gold metal keeps color in reflections.
 * Disposes the PMREM generator after use.
 */
export function applyStudioEnvironment(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
): void {
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color(COLORS.bg);
  envScene.add(new THREE.HemisphereLight(0xc0d4f0, 0x1a1018, 1.8));
  const envKey = new THREE.DirectionalLight(0xfff2dc, 4.0);
  envKey.position.set(3, 8, 2);
  envScene.add(envKey);
  const envKey2 = new THREE.DirectionalLight(0xffe8c8, 2.4);
  envKey2.position.set(-2, 4, 5);
  envScene.add(envKey2);
  const envRim = new THREE.DirectionalLight(0x66d0e8, 2.2);
  envRim.position.set(-5, 3, -3);
  envScene.add(envRim);
  // Cool rear for env reflections when orbiting behind the suit
  const envBack = new THREE.DirectionalLight(0x7ec8e8, 2.0);
  envBack.position.set(1, 3.5, -5.5);
  envScene.add(envBack);
  const envHot = new THREE.DirectionalLight(0xfff0e0, 2.8);
  envHot.position.set(0, 2, 6);
  envScene.add(envHot);
  // Secondary fills folded from real-time lights into baked PMREM (zero per-fragment cost)
  const envFrontSide = new THREE.DirectionalLight(0xffe8d0, 1.8);
  envFrontSide.position.set(3.2, 2, 4.5);
  envScene.add(envFrontSide);
  const envFill = new THREE.DirectionalLight(0xb0a0e0, 1.3);
  envFill.position.set(-2.8, 1.8, 3.5);
  envScene.add(envFill);
  const envKick = new THREE.DirectionalLight(0x5ec8d8, 0.9);
  envKick.position.set(0.2, -1.8, 2.8);
  envScene.add(envKick);
  const envBackWarm = new THREE.DirectionalLight(0xffe4c8, 1.1);
  envBackWarm.position.set(-2.4, 2.2, -4.5);
  envScene.add(envBackWarm);
  const envMap = pmrem.fromScene(envScene, 0.02).texture;
  scene.environment = envMap;
  scene.environmentIntensity = 1.25;
  pmrem.dispose();
}
