import * as THREE from 'three';
import type { DeviceTier } from '../../scene/deviceProfile';
import { createAtmosphere, type Atmosphere } from './atmosphere';
import { Heightfield } from './heightfield';
import { Ocean } from './ocean';
import { Terrain } from './terrain';
import { Vegetation } from './vegetation';
import { buildHouse } from './house';
import { gradeDrive } from './drive';
import { LandingPad } from './landingPad';
import { GARDEN } from './housePlants';
import { Clouds } from './clouds';
import { hazeAll } from '../render/haze';

export interface WorldOptions {
  touch?: boolean;
  tier?: DeviceTier;
}

export interface WorldBuildParts {
  atmosphere: Atmosphere;
  field: Heightfield;
  terrain: Terrain;
  ocean: Ocean;
  vegetation: Vegetation;
  house: THREE.Group;
  pad: LandingPad;
  clouds: Clouds;
}

/** Land, sea and sky, built once at boot (synchronously or paced across idle frames). */
export class World {
  readonly field: Heightfield;
  readonly atmosphere: Atmosphere;
  readonly terrain: Terrain;
  readonly ocean: Ocean;
  readonly vegetation: Vegetation;
  readonly clouds: Clouds;
  readonly pad: LandingPad;
  /** 0–1: the eye is inside a cloud. */
  inCloud = 0;
  readonly group = new THREE.Group();
  time = 0;

  constructor(renderer: THREE.WebGLRenderer, scene: THREE.Scene, opts: WorldOptions = {}, prebuilt?: WorldBuildParts) {
    if (prebuilt) {
      this.atmosphere = prebuilt.atmosphere;
      this.field = prebuilt.field;
      this.terrain = prebuilt.terrain;
      this.ocean = prebuilt.ocean;
      this.vegetation = prebuilt.vegetation;
      this.pad = prebuilt.pad;
      this.clouds = prebuilt.clouds;
      this.group.add(this.terrain.group, this.ocean.mesh, this.vegetation.group, prebuilt.house, this.pad.group, this.clouds.mesh);
      this.group.name = 'world';
      scene.add(this.group);
      return;
    }
    const touch = opts.touch ?? false;
    const tier = opts.tier ?? (touch ? 'phone' : 'desktop');
    const t0 = performance.now();
    this.atmosphere = createAtmosphere(renderer, scene);
    const t1 = performance.now();
    this.field = Heightfield.generate(renderer);
    // The drive's bed, cut in before anything samples the ground
    const drive = gradeDrive(this.field);
    const t2 = performance.now();
    console.info(`[flight] sky ${Math.round(t1 - t0)} ms, heightfield ${Math.round(t2 - t1)} ms`);
    this.terrain = new Terrain(this.field, this.atmosphere.uniforms, this.field.texels);
    this.ocean = new Ocean(this.field, this.atmosphere.uniforms, renderer, {
      foamRes: touch ? 256 : 512,
      anisotropy: touch ? 2 : 8,
      touch,
    });
    const { group: house, garden } = buildHouse(this.field, drive);
    this.vegetation = new Vegetation(this.field, this.atmosphere.uniforms, renderer, {
      species: GARDEN,
      plants: garden,
      shadeRes: tier === 'phone' ? 512 : tier === 'tablet' ? 1024 : 2048,
      maxCache: touch ? 1200 : 3000,
      plantBudgetMs: touch ? 1.5 : 2.5,
      touch,
    });
    this.terrain.setPlantShade(this.vegetation.shade);
    hazeAll(house, this.atmosphere.uniforms);
    this.pad = new LandingPad();
    hazeAll(this.pad.group, this.atmosphere.uniforms);
    this.clouds = new Clouds(this.atmosphere.uniforms);
    this.group.add(this.terrain.group, this.ocean.mesh, this.vegetation.group, house, this.pad.group, this.clouds.mesh);
    this.group.name = 'world';
    scene.add(this.group);
  }

  /**
   * Builds the world incrementally across paced sub-steps so background preload
   * behind the workshop makes progress in small chunks instead of one long stall.
   */
  static async build(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    opts: WorldOptions = {},
    pace: (step: string) => Promise<void> = async () => {},
  ): Promise<World> {
    const touch = opts.touch ?? false;
    const tier = opts.tier ?? (touch ? 'phone' : 'desktop');
    const t0 = performance.now();
    await pace('world-sky');
    const atmosphere = createAtmosphere(renderer, scene);
    const t1 = performance.now();
    await pace('world-field');
    const field = Heightfield.generate(renderer);
    const drive = gradeDrive(field);
    const t2 = performance.now();
    console.info(`[flight] sky ${Math.round(t1 - t0)} ms, heightfield ${Math.round(t2 - t1)} ms`);
    await pace('world-surface');
    const terrain = new Terrain(field, atmosphere.uniforms, field.texels);
    const ocean = new Ocean(field, atmosphere.uniforms, renderer, {
      foamRes: touch ? 256 : 512,
      anisotropy: touch ? 2 : 8,
      touch,
    });
    await pace('world-house');
    const { group: house, garden } = buildHouse(field, drive);
    const vegetation = new Vegetation(field, atmosphere.uniforms, renderer, {
      species: GARDEN,
      plants: garden,
      shadeRes: tier === 'phone' ? 512 : tier === 'tablet' ? 1024 : 2048,
      maxCache: touch ? 1200 : 3000,
      plantBudgetMs: touch ? 1.5 : 2.5,
      touch,
    });
    terrain.setPlantShade(vegetation.shade);
    hazeAll(house, atmosphere.uniforms);
    await pace('world-pad');
    const pad = new LandingPad();
    hazeAll(pad.group, atmosphere.uniforms);
    const clouds = new Clouds(atmosphere.uniforms);
    return new World(renderer, scene, opts, { atmosphere, field, terrain, ocean, vegetation, house, pad, clouds });
  }

  update(dt: number, camera: THREE.PerspectiveCamera): void {
    this.time += dt;
    this.terrain.update(camera, this.time);
    this.ocean.update(camera, this.time);
    this.vegetation.update(camera, this.time);
    this.inCloud = this.clouds.update(dt, camera);
  }
}
