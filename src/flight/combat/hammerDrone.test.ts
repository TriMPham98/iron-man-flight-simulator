import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import type { Particles } from '../fx/particles';
import type { Streaks } from '../fx/streaks';
import { EventBus, type SimEvent } from '../sim/events';
import { AWARD, Upgrades, type Store } from '../sim/upgrades';
import type { Explosions, SurfaceQuery } from './explosions';
import { Missiles } from './missiles';
import {
  HAMMER_BEAM_CHARGE,
  HAMMER_BEAM_DURATION,
  HAMMER_DASH_SPEED,
  HAMMER_FLARE_COOLDOWN,
  HAMMER_FLIGHT_POSTURE,
  HAMMER_ICED_DAMAGE_MULT,
  HAMMER_ICING_ALT,
  HAMMER_MAX_HP,
  HAMMER_STALL_DURATION,
  HammerDrone,
} from './hammerDrone';
import { isAircraft, type PlayerTarget } from './types';
import { waveAt } from './waves';

// Missiles & flare sprites create a 2D canvas glow texture
const ctx = new Proxy({}, { get: () => () => ({ addColorStop() {} }) });
vi.stubGlobal('document', { createElement: () => ({ getContext: () => ctx }) });

const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

function makeHarness(surfaceY = 0) {
  const events = new EventBus();
  const log: SimEvent[] = [];
  events.on((e) => log.push(e));

  const particleCalls: Array<{ kind: string; at: THREE.Vector3 }> = [];
  const particles = {
    emit: vi.fn((kind: string, at: THREE.Vector3) => particleCalls.push({ kind, at: at.clone() })),
    burst: vi.fn((kind: string, at: THREE.Vector3) => particleCalls.push({ kind, at: at.clone() })),
  } as unknown as Particles;

  const streakCalls: Array<{ a: THREE.Vector3; b: THREE.Vector3 }> = [];
  const streaks = {
    add: vi.fn((a: THREE.Vector3, b: THREE.Vector3) => streakCalls.push({ a: a.clone(), b: b.clone() })),
  } as unknown as Streaks;

  const blasts: Array<{ at: THREE.Vector3; size: number }> = [];
  const explosions = {
    blast: vi.fn((at: THREE.Vector3, size: number) => blasts.push({ at: at.clone(), size })),
    muzzle: vi.fn(),
  } as unknown as Explosions;

  const ground: SurfaceQuery = {
    surface: () => surfaceY,
    isWater: () => true,
  };

  const missiles = new Missiles(particles, explosions, ground, events);
  const fxParent = new THREE.Group();

  const hits: Array<{ amount: number; kind: 'bullet' | 'missile' | 'beam' }> = [];
  const player: PlayerTarget = {
    pos: v(0, 600, 0),
    vel: v(0, 0, 120),
    alive: true,
    hit(amount, _at, kind) {
      hits.push({ amount, kind });
    },
  };

  return { events, log, particles, particleCalls, streaks, streakCalls, explosions, blasts, ground, missiles, fxParent, player, hits };
}

function stepHammer(
  hammer: HammerDrone,
  h: ReturnType<typeof makeHarness>,
  seconds: number,
  dt = 1 / 60,
  startT = 0,
): number {
  let t = startT;
  const steps = Math.round(seconds / dt);
  for (let i = 0; i < steps; i++) {
    t += dt;
    h.events.time = t;
    hammer.update(dt, t, h.player, h.ground, h.missiles, h.particles, h.streaks, h.explosions, h.events, h.fxParent);
    h.missiles.update(dt, [hammer], h.player);
  }
  return t;
}

describe('HammerDrone (Pillar 3A — Supersonic Hammer drone Boss)', () => {
  it('builds a 2.1–2.4 m armored humanoid silhouette implementing Hostile cleanly', () => {
    const hammer = new HammerDrone(v(0, 500, 1500), v(0, 0, -1));
    expect(hammer.kind).toBe('hammer');
    expect(isAircraft(hammer.kind)).toBe(true);
    expect(hammer.label).toBe('HAMMER DRONE');
    expect(hammer.hp).toBe(HAMMER_MAX_HP);
    expect(hammer.maxHp).toBe(HAMMER_MAX_HP);
    expect(hammer.alive).toBe(true);
    expect(hammer.chargingBeam).toBe(false);
    expect(hammer.firingBeam).toBe(false);
    expect(hammer.iced).toBe(false);

    // Measure upright humanoid silhouette height (armor meshes only, excluding exhaust cones/sprites)
    const bodyGroup = hammer.mesh.children[0];
    bodyGroup.rotation.set(0, 0, 0);
    hammer.mesh.position.set(0, 0, 0);
    hammer.mesh.quaternion.identity();
    hammer.mesh.updateMatrixWorld(true);

    const box = new THREE.Box3();
    let meshCount = 0;
    bodyGroup.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) {
        const m = o as THREE.Mesh;
        // Skip additive exhaust plume cones
        if ((m.material as THREE.MeshBasicMaterial).blending === THREE.AdditiveBlending) return;
        meshCount++;
        const g = m.geometry;
        g.computeBoundingBox();
        if (g.boundingBox) {
          const b = g.boundingBox.clone().applyMatrix4(m.matrixWorld);
          box.union(b);
        }
      }
    });
    const height = box.max.y - box.min.y;
    expect(meshCount).toBeGreaterThanOrEqual(4);
    expect(height).toBeGreaterThanOrEqual(2.1);
    expect(height).toBeLessThanOrEqual(2.4);
  });

  it('articulates posture upright during beam stance vs prone at supersonic flight speed', () => {
    const h = makeHarness();
    const hammer = new HammerDrone(v(0, 600, 600), v(0, 0, -1));
    // Fly fast in dash mode -> prone flight posture
    hammer.mode = 'dash';
    stepHammer(hammer, h, 1.5);
    expect(hammer.vel.length()).toBeGreaterThan(340);
    expect(hammer.posture).toBeGreaterThan(HAMMER_FLIGHT_POSTURE * 0.85);
    expect(h.particleCalls.some((p) => p.kind === 'vapor')).toBe(true);

    // Enter beam charge -> flares upright toward posture 0
    hammer.mode = 'beamCharge';
    hammer.chargingBeam = true;
    stepHammer(hammer, h, 0.8);
    expect(hammer.posture).toBeLessThan(0.25);
  });

  it('pops countermeasure flares on cooldown when threatened and decoys player seekers', () => {
    const h = makeHarness();
    const hammer = new HammerDrone(v(0, 600, 500), v(0, 0, -1));
    const rand = vi.spyOn(Math, 'random').mockReturnValue(0.1);
    try {
      // Launch player seeker tracking the Hammer drone
      h.missiles.launch({
        team: 'player',
        from: v(0, 600, 0),
        vel: v(0, 0, 260),
        target: hammer,
      });
      expect(h.missiles.live.length).toBe(1);
      expect(h.missiles.live[0].target).toBe(hammer);

      // Threaten the hammer -> pops flares and breaks into evade
      hammer.threatened = 1;
      stepHammer(hammer, h, 0.05);

      expect(hammer.mode).toBe('evade');
      expect(hammer.flares.length).toBeGreaterThan(0);
      expect(hammer.flareCooldown).toBeGreaterThan(HAMMER_FLARE_COOLDOWN - 0.5);
      expect(h.missiles.live[0].decoyed).toBe(true);
      expect(h.missiles.live[0].target).not.toBe(hammer);
      expect(h.log.some((e) => e.kind === 'flarePop')).toBe(true);

      // Cooldown prevents spamming flares while still threatened
      const flareCount = hammer.flares.length;
      hammer.threatened = 1;
      stepHammer(hammer, h, 0.2);
      expect(hammer.flares.length).toBeLessThanOrEqual(flareCount);

      // Decoyed player missile runs down its flare and detonates without damaging the hammer
      const hpBefore = hammer.hp;
      stepHammer(hammer, h, 3.0);
      expect(hammer.hp).toBe(hpBefore);
    } finally {
      rand.mockRestore();
    }
  });

  it('telegraphs chest Unibeam for ~1.1 s, then sweeps and damages the player in its line', () => {
    const h = makeHarness();
    const hammer = new HammerDrone(v(0, 600, 350), v(0, 0, -1));
    h.player.pos.set(0, 600, 0);
    h.player.vel.set(0, 0, 0);

    // Put hammer in strafe with beam ready
    hammer.mode = 'strafe';
    (hammer as unknown as { beamCooldown: number }).beamCooldown = 0;

    // Trigger charge
    let t = stepHammer(hammer, h, 0.05);
    expect(hammer.chargingBeam).toBe(true);
    expect(hammer.firingBeam).toBe(false);
    expect(hammer.label).toContain('HAMMER DRONE');
    expect(h.log.some((e) => e.kind === 'unibeamCharge')).toBe(true);
    expect(h.log.some((e) => e.kind === 'jarvis' && e.text?.toLowerCase().includes('unibeam'))).toBe(true);

    // Mid-charge: still charging, not yet firing
    t = stepHammer(hammer, h, HAMMER_BEAM_CHARGE * 0.5, 1 / 60, t);
    expect(hammer.chargingBeam).toBe(true);
    expect(hammer.firingBeam).toBe(false);
    expect(hammer.beamCharge).toBeGreaterThan(0.4);
    expect(hammer.beamCharge).toBeLessThan(1);

    // Complete charge -> transitions into firing sweep
    t = stepHammer(hammer, h, HAMMER_BEAM_CHARGE * 0.65, 1 / 60, t);
    expect(hammer.chargingBeam).toBe(false);
    expect(hammer.firingBeam).toBe(true);
    expect(h.log.some((e) => e.kind === 'unibeamFire')).toBe(true);

    // Hold stationary player in sweep path -> beam streaks drawn and player takes damage
    t = stepHammer(hammer, h, 0.9, 1 / 60, t);
    expect(h.streakCalls.length).toBeGreaterThan(0);
    expect(h.hits.length).toBeGreaterThan(0);

    // Finish beam duration -> returns to strafe
    stepHammer(hammer, h, HAMMER_BEAM_DURATION, 1 / 60, t);
    expect(hammer.firingBeam).toBe(false);
    expect(hammer.mode).toBe('strafe');
  });

  it('fires twin palm repulsor streaks and shoulder micro-missile pairs in dogfight', () => {
    const h = makeHarness();
    const hammer = new HammerDrone(v(0, 600, 700), v(0, 0, -1));
    h.player.pos.set(0, 600, 0);
    h.player.vel.set(0, 0, 0);
    hammer.mode = 'strafe';
    (hammer as unknown as { repulsorT: number; missileT: number; beamCooldown: number }).repulsorT = 0;
    (hammer as unknown as { repulsorT: number; missileT: number; beamCooldown: number }).missileT = 0;
    (hammer as unknown as { repulsorT: number; missileT: number; beamCooldown: number }).beamCooldown = 99;

    stepHammer(hammer, h, 0.4);
    expect(h.log.some((e) => e.kind === 'enemyFire')).toBe(true);
    expect(h.log.some((e) => e.kind === 'enemyMissile')).toBe(true);
    expect(h.missiles.live.filter((m) => m.team === 'enemy').length).toBeGreaterThanOrEqual(2);
    expect(hammer.bolts.length).toBeGreaterThan(0);
  });

  it('implements the high-altitude icing trap: builds ice above 8,800 m, freezes for ~6 s, takes 2× damage, and thaws', () => {
    const h = makeHarness();
    const hammer = new HammerDrone(v(0, HAMMER_ICING_ALT + 400, 500), v(0, 0, -1));
    h.player.pos.set(0, HAMMER_ICING_ALT + 500, 0);
    h.player.vel.set(0, 0, 0);
    (hammer as unknown as { beamCooldown: number }).beamCooldown = 99;

    // Step until icing reaches 1
    let t = 0;
    for (let i = 0; i < 400 && !hammer.iced; i++) {
      t = stepHammer(hammer, h, 1 / 60, 1 / 60, t);
    }

    expect(hammer.icing).toBe(1);
    expect(hammer.iced).toBe(true);
    expect(hammer.mode).toBe('iced');
    expect(hammer.label).toContain('ICED');
    expect(h.log.some((e) => e.kind === 'jarvis' && e.text?.includes('gold-titanium'))).toBe(true);
    expect(h.particleCalls.some((p) => p.kind === 'vapor')).toBe(true);

    // Takes 2× damage while frozen in stall
    const hpBefore = hammer.hp;
    hammer.damage(100, hammer.pos, 'repulsor');
    expect(hammer.hp).toBeCloseTo(hpBefore - 100 * HAMMER_ICED_DAMAGE_MULT);

    // Tumbles downward under gravity (velocity.y drops)
    const vyBefore = hammer.vel.y;
    t = stepHammer(hammer, h, 1.0, 1 / 60, t);
    expect(hammer.vel.y).toBeLessThan(vyBefore);

    // Recovers after ~6 s stall if still airborne
    t = stepHammer(hammer, h, HAMMER_STALL_DURATION, 1 / 60, t);
    expect(hammer.iced).toBe(false);
    expect(hammer.mode).not.toBe('iced');
    expect(hammer.alive).toBe(true);
  });

  it('shatters immediately on ocean/ground impact while frozen in an iced stall', () => {
    const h = makeHarness(0);
    const hammer = new HammerDrone(v(0, 25, 0), v(0, -1, 0));
    hammer.vel.set(0, -40, 0);
    hammer.icing = 1;
    hammer.iced = true;
    hammer.iceStallT = HAMMER_STALL_DURATION;
    hammer.mode = 'iced';

    stepHammer(hammer, h, 1.0);
    expect(hammer.alive).toBe(false);
    expect(hammer.shattered).toBe(true);
    expect(hammer.crashed).toBe(true);
    expect(h.blasts.length).toBeGreaterThan(0);
    expect(h.log.some((e) => e.kind === 'jarvis' && e.text?.toLowerCase().includes('shattered'))).toBe(true);
  });

  it('awards R&D payout on hammer destruction and appears in wave progression', () => {
    const data = new Map<string, string>();
    const store: Store = { getItem: (k) => data.get(k) ?? null, setItem: (k, val) => void data.set(k, val) };
    const u = new Upgrades(store);
    const got: string[] = [];
    u.onAward = (_pts, why) => got.push(why);

    u.event({ kind: 'destroyed', t: 10, text: 'hammer' });
    expect(u.state.rd).toBe(AWARD.hammer);
    expect(got).toEqual(['HAMMER DRONE DOWN']);

    // Wave 8 (index 7) and recurring Wave 11 (index 10) feature the Hammer drone
    expect(waveAt(7).hammer).toBe(true);
    expect(waveAt(10).hammer).toBe(true);
    // Supersonic boost target exceeds Mach 1
    expect(HAMMER_DASH_SPEED).toBeGreaterThan(340);
  });

  it('never clips or gets stuck below the map during steep supersonic dives, beam stances, or 180° recovery', () => {
    // Rising mountain ridge terrain under the ace
    const h = makeHarness(0);
    h.ground.surface = (x, z) => (x > -200 && z < 400 ? 180 : 20);
    h.player.pos.set(0, 185, 0);
    h.player.vel.set(0, 0, 0);

    // 1. Steep supersonic dash straight into a 180 m cliff
    const hammer = new HammerDrone(v(0, 260, 260), v(0, -0.7, -0.7));
    hammer.mode = 'dash';
    hammer.vel.set(0, -300, -310);
    let t = 0;
    for (let i = 0; i < 180; i++) {
      t = stepHammer(hammer, h, 1 / 60, 1 / 60, t);
      const floor = Math.max(h.ground.surface(hammer.pos.x, hammer.pos.z), 0);
      expect(hammer.pos.y).toBeGreaterThanOrEqual(floor + 17.9);
    }

    // 2. Diving straight into beamCharge -> beamFire near the ridge must not coast underground
    hammer.pos.set(0, 202, 50);
    hammer.vel.set(0, -180, -60);
    hammer.mode = 'beamCharge';
    hammer.chargingBeam = true;
    for (let i = 0; i < 200; i++) {
      t = stepHammer(hammer, h, 1 / 60, 1 / 60, t);
      const floor = Math.max(h.ground.surface(hammer.pos.x, hammer.pos.z), 0);
      expect(hammer.pos.y).toBeGreaterThanOrEqual(floor + 17.9);
    }
    // After beamFire finishes with near-zero velocity, must resume flying instead of freezing
    expect(hammer.mode).toBe('strafe');
    t = stepHammer(hammer, h, 0.5, 1 / 60, t);
    expect(hammer.vel.length()).toBeGreaterThan(50);

    // 3. Antiparallel straight-down dive starting underground recovers immediately and climbs out
    hammer.pos.set(0, -80, 0);
    hammer.vel.set(0, -250, 0);
    hammer.mode = 'stalk';
    t = stepHammer(hammer, h, 1.5, 1 / 60, t);
    const floor = Math.max(h.ground.surface(hammer.pos.x, hammer.pos.z), 0);
    expect(hammer.pos.y).toBeGreaterThan(floor + 30);
    expect(hammer.vel.y).toBeGreaterThan(0);
  });
});
