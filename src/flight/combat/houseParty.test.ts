import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import type { Particles } from '../fx/particles';
import type { Streaks } from '../fx/streaks';
import { EventBus } from '../sim/events';
import { FlightModel } from '../sim/flightModel';
import type { Explosions, SurfaceQuery } from './explosions';
import { PAD, PAD_Y } from '../world/house';
import {
  HousePartyManager,
  LEGION_BOOT,
  LEGION_IGNITE,
  LEGION_LIFT,
  LEGION_STAGGER,
  LEGION_TRANSITION,
  WINGMAN_BOLT_DAMAGE,
} from './houseParty';
import type { Missiles } from './missiles';
import type { DamageKind, Hostile } from './types';

const ctx2d = new Proxy({}, { get: () => () => ({ addColorStop() {} }) });
vi.stubGlobal('document', { createElement: () => ({ getContext: () => ctx2d }) });

const noop = () => {};
const particles = { emit: noop, burst: noop } as unknown as Particles;
const streaks = { add: noop } as unknown as Streaks;
const explosions = { muzzle: noop } as unknown as Explosions;
const missiles = { launch: noop } as unknown as Missiles;
/** Above the Malibu pad the wingmen launch from. */
const near = (x: number, y: number, z: number) => new THREE.Vector3(PAD.x + x, PAD_Y + y, PAD.y + z);
const ground: SurfaceQuery = { surface: () => 0, isWater: () => true } as unknown as SurfaceQuery;

/** A drone weaving across the sky that records every hit it takes. */
function weaver(id: number, at: THREE.Vector3, extra: Partial<Hostile> = {}): Hostile & { taken: number; hits: number; t: number } {
  const base = at.clone();
  return {
    id,
    kind: 'drone',
    pos: at.clone(),
    vel: new THREE.Vector3(),
    radius: 2.6,
    hp: 1e9,
    maxHp: 1e9,
    alive: true,
    threatened: 0,
    taken: 0,
    hits: 0,
    t: 0,
    damage(amount: number, _at: THREE.Vector3, _k: DamageKind) {
      this.taken += amount;
      this.hits++;
      return false;
    },
    step(this: { t: number; pos: THREE.Vector3; vel: THREE.Vector3 }, dt: number) {
      this.t += dt;
      const prev = this.pos.clone();
      this.pos.set(base.x + Math.sin(this.t * 0.8) * 300, base.y + Math.sin(this.t * 1.3) * 40, base.z + Math.cos(this.t * 0.6) * 250);
      this.vel.copy(this.pos).sub(prev).divideScalar(dt);
    },
    ...extra,
  } as Hostile & { taken: number; hits: number; t: number };
}

function run(hostiles: (Hostile & { step?: (dt: number) => void })[], seconds: number) {
  const hp = new HousePartyManager();
  const events = new EventBus();
  const model = new FlightModel({
    surface: () => 0,
    isWater: () => true,
    normal: (_x: number, _z: number, out = new THREE.Vector3()) => out.set(0, 1, 0),
  });
  model.pos.copy(near(0, 400, 0));
  let shots = 0;
  events.on((e) => {
    if (e.kind === 'repulsorFire') shots++;
  });
  hp.deploy(2, events);
  const dt = 1 / 60;
  for (let i = 0; i < seconds / dt; i++) {
    for (const h of hostiles) h.step?.(dt);
    hp.update(dt, i * dt, model, hostiles, ground, missiles, particles, streaks, explosions, events, false, noop);
  }
  return { hp, shots: () => shots };
}

describe('House Party wingmen', () => {
  it('land most of their repulsor bolts on a weaving drone', () => {
    const d = weaver(1, near(200, 450, 300));
    const { shots } = run([d], 36);
    // Unguided point-tested bolts landed ~1 in 100 here; these land most of them
    expect(d.hits).toBeGreaterThan(shots() * 0.6);
    expect(d.hits).toBeGreaterThan(80);
    expect(d.taken).toBe(d.hits * WINGMAN_BOLT_DAMAGE);
  });

  it('leave a shielded core for anything they can actually hurt', () => {
    const core = weaver(1, near(100, 420, 100), { kind: 'boss', hardened: true } as Partial<Hostile>);
    const drone = weaver(2, near(600, 450, 500));
    run([core, drone], 20);
    expect(drone.hits).toBeGreaterThan(core.hits * 4);
  });
});

describe('Iron Legion startup', () => {
  const STARTUP = LEGION_BOOT + LEGION_IGNITE + LEGION_LIFT + LEGION_TRANSITION;

  /** Steps a deployed pair, recording each unit's phase, position and the events. */
  function startup(seconds: number) {
    const hp = new HousePartyManager();
    const events = new EventBus();
    const log: string[] = [];
    events.on((e) => log.push(e.kind));
    const model = new FlightModel({ surface: () => 0, isWater: () => true, normal: (_x: number, _z: number, out = new THREE.Vector3()) => out.set(0, 1, 0) });
    model.pos.copy(near(400, 300, 400));
    const enemy = weaver(1, near(300, 300, 300));
    hp.deploy(2, events);
    const dt = 1 / 60;
    const frames: { t: number; phase: string[]; y: number[]; speed: number[] }[] = [];
    for (let i = 0; i < seconds / dt; i++) {
      hp.update(dt, i * dt, model, [enemy], ground, missiles, particles, streaks, explosions, events, false, noop);
      frames.push({ t: (i + 1) * dt, phase: hp.wingmen.map((w) => w.phase), y: hp.wingmen.map((w) => w.pos.y - PAD_Y), speed: hp.wingmen.map((w) => w.vel.length()) });
    }
    return { hp, log, frames, enemy };
  }

  it('stands on the pad through boot and ignition, staggered unit by unit', () => {
    const { frames } = startup(LEGION_BOOT + LEGION_IGNITE - 0.05);
    for (const f of frames) for (const y of f.y) expect(y).toBeCloseTo(1.12, 2);
    expect(frames[Math.round(0.3 * 60)].phase).toEqual(['boot', 'standby']);
    expect(frames.at(-1)!.phase[0]).toBe('ignite');
  });

  it('lifts off slowly, then pitches over and accelerates into flight', () => {
    const lift = LEGION_BOOT + LEGION_IGNITE;
    const { frames } = startup(LEGION_STAGGER + STARTUP + 0.2);
    const at = (s: number) => frames[Math.round(s * 60) - 1];
    // A hover climb, not a missile launch
    for (const f of frames.filter((f) => f.t > lift && f.t < lift + LEGION_LIFT)) {
      expect(f.speed[0]).toBeLessThan(12);
    }
    expect(at(lift + LEGION_LIFT).y[0]).toBeGreaterThan(5);
    expect(at(lift + LEGION_LIFT).y[0]).toBeLessThan(20);
    // Pitching over: the speed builds to cruise
    expect(at(STARTUP - 0.05).speed[0]).toBeGreaterThan(120);
    expect(at(STARTUP + 0.1).phase[0]).toBe('flight');
    expect(frames.at(-1)!.phase).toEqual(['flight', 'flight']);
  });

  it('boots and ignites each unit once, and holds fire until airborne', () => {
    const { log, enemy } = startup(STARTUP);
    expect(log.filter((k) => k === 'legionBoot')).toHaveLength(2);
    expect(log.filter((k) => k === 'legionIgnite')).toHaveLength(2);
    expect(log).not.toContain('repulsorFire');
    expect(enemy.hits).toBe(0);
  });
});
