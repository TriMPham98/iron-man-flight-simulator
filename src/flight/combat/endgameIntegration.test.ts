import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import type { Suit } from '../../suit/Suit';
import type { Particles } from '../fx/particles';
import { EnemySync } from '../net/enemySync';
import { decodeWorldState } from '../net/protocol';
import { EventBus, type SimEvent } from '../sim/events';
import { FlightModel } from '../sim/flightModel';
import type { Controls } from '../sim/input';
import { STOCK_SPEC, UPGRADES } from '../sim/upgrades';
import { HOME, HOME_HEIGHT, type Heightfield } from '../world/heightfield';
import { Combat, MIN_DAMAGE_TAKEN } from './combat';
import { waveScaling } from './difficulty';
import { ARMORED_JAM_FLOOR } from './drones';
import type { SurfaceQuery } from './explosions';
import { HAMMER_MAX_HP } from './hammerDrone';

const ctx2d = new Proxy({}, { get: () => () => ({ addColorStop() {} }) });
vi.stubGlobal('document', { createElement: () => ({ getContext: () => ctx2d }) });

function idleControls(): Controls {
  return {
    aimYaw: 0,
    aimPitch: 0,
    throttle: 0,
    lateral: 0,
    vertical: 0,
    forward: 0,
    boost: false,
    brake: false,
    fire: false,
    missile: false,
    unibeam: false,
    flares: false,
    launcher: false,
    pressed: new Set(),
    zoom: 0,
  };
}

function makeHarness() {
  const ground: SurfaceQuery & { water: boolean; y: number } = {
    water: true,
    y: 0,
    surface: () => ground.y,
    isWater: () => ground.water,
  };

  const field = {
    heightAt: () => HOME_HEIGHT,
    surfaceAt: () => HOME_HEIGHT,
    raycast: () => -1,
    normalAt: (_x: number, _z: number, out = new THREE.Vector3()) => out.set(0, 1, 0),
    inBounds: () => true,
  } as unknown as Heightfield;

  const model = new FlightModel({
    surface: (x, z) => ground.surface(x, z),
    isWater: (x, z) => ground.isWater(x, z),
    normal: (_x, _z, out = new THREE.Vector3()) => out.set(0, 1, 0),
  });
  model.pos.set(HOME.x, 500, HOME.y);
  model.vel.set(0, 0, 0);

  const suit = {
    palms: [
      { bone: 'handL', at: [0, 0, 0], normal: [0, 0, 1] },
      { bone: 'handR', at: [0, 0, 0], normal: [0, 0, 1] },
    ],
    boneWorldPoint: (_bone: string, _at: readonly [number, number, number], out: THREE.Vector3) => out.copy(model.pos),
    boneWorldDir: (_bone: string, _dir: readonly [number, number, number], out: THREE.Vector3) => out.set(0, 0, 1),
    setSystemsPower: vi.fn(),
    weaponHardware: {
      fx: {
        setLoadout: vi.fn(),
        siloMuzzle: () => ({ ok: false, caliber: 0 }),
        launcherMuzzle: () => ({ ok: false, caliber: 0, length: 0 }),
      },
      modelWorld: new THREE.Matrix4(),
      muzzle: () => model.pos.clone(),
    },
  } as unknown as Suit;

  const particles = {
    emit: vi.fn(),
    burst: vi.fn(),
  } as unknown as Particles;

  const events = new EventBus();
  const log: SimEvent[] = [];
  events.on((e) => log.push(e));

  const combat = new Combat(field, ground, model, suit, particles, events, () => {}, {});
  return { combat, model, ground, particles, events, log };
}

describe('Endgame Combat & Difficulty Integration', () => {
  it('enforces MIN_DAMAGE_TAKEN (0.38) floor when Armour L5, 400% Overcharge, and Reactive Brace stack', () => {
    expect(MIN_DAMAGE_TAKEN).toBe(0.38);
    const h = makeHarness();
    const spec = STOCK_SPEC();
    UPGRADES.find((u) => u.id === 'armour')!.apply(spec, 5);
    h.combat.spec = h.combat.weapons.spec = h.model.spec = spec;

    h.combat.reactor.feedOvercharge(1.0, 'test');
    expect(h.combat.reactor.overchargeActive).toBe(true);
    h.combat.reactiveBraceT = 2.0;

    // Raw stacked product is well below 0.38 (0.6 * 0.55 * 0.55 = 0.1815)
    expect(h.combat.spec.damageTaken * h.combat.reactor.modifiers.damageTaken * 0.55).toBeLessThan(MIN_DAMAGE_TAKEN);

    h.combat.armor = 1;
    h.combat.playerTarget.hit(100, h.model.pos, 'missile');
    expect(h.combat.armor).toBeCloseTo(1 - MIN_DAMAGE_TAKEN, 5);
  });

  it('keeps exact stock HP on Standard Waves 1–10 (100 drone, 1200 hammer, 2400 core)', () => {
    const h = makeHarness();
    expect(h.combat.difficulty).toBe('standard');

    for (let waveIdx = 0; waveIdx < 10; waveIdx++) {
      h.combat.callWave();
      expect(h.combat.wave).toBe(waveIdx);

      for (const d of h.combat.drones) {
        if (d.type === 'drone') expect(d.maxHp).toBe(100);
      }
      if (waveIdx === 7) {
        expect(h.combat.hammers).toHaveLength(1);
        expect(h.combat.hammer!.maxHp).toBe(HAMMER_MAX_HP);
        expect(h.combat.hammer!.maxHp).toBe(1200);
      }
      if (waveIdx === 9) {
        expect(h.combat.boss).not.toBeNull();
        expect(h.combat.boss!.core.maxHp).toBe(2400);
      }
      h.combat.clearHostiles();
    }
  });

  it('spawns compound Dreadnought + Hammer + Heavy Bombers + Armored Jammer on Ace Wave 15 with scaled HP', () => {
    const h = makeHarness();
    h.combat.setDifficulty('ace');
    h.combat.wave = 13; // next callWave() is 0-based index 14 (Wave 15)
    h.combat.callWave();

    const scale = waveScaling(14, 'ace');
    expect(h.combat.wave).toBe(14);
    expect(h.combat.boss).not.toBeNull();
    expect(h.combat.boss!.core.maxHp).toBe(Math.round(2400 * scale.hp));
    expect(h.combat.hammers.length).toBeGreaterThanOrEqual(1);
    expect(h.combat.hammers[0].maxHp).toBe(Math.round(HAMMER_MAX_HP * scale.hp));
    expect(h.combat.drones.some((d) => d.type === 'heavyBomber')).toBe(true);
    expect(h.combat.drones.some((d) => d.type === 'armoredJammer')).toBe(true);

    const heavy = h.combat.drones.find((d) => d.type === 'heavyBomber')!;
    const armJam = h.combat.drones.find((d) => d.type === 'armoredJammer')!;
    expect(heavy.maxHp).toBe(Math.round(680 * scale.hp));
    expect(armJam.maxHp).toBe(Math.round(260 * scale.hp));
  });

  it('armoredJammer enforces >= ARMORED_JAM_FLOOR (0.35) even against maxed Sensors L5 (jamResist = 0.8)', () => {
    const h = makeHarness();
    UPGRADES.find((u) => u.id === 'sensors')!.apply(h.combat.spec, 5);
    expect(h.combat.spec.jamResist).toBeCloseTo(0.8, 5);

    const aim = new THREE.Vector3(0, 0, 1);
    // Standard jammer is suppressed down to 1 - 0.8 = 0.20
    const stdJam = h.combat.spawnDrone(h.model.pos.clone().add(new THREE.Vector3(300, 0, 0)), new THREE.Vector3(-1, 0, 0), 'jammer');
    for (let i = 0; i < 40; i++) {
      h.combat.update(0.1, i * 0.1, idleControls(), aim, h.model.pos);
    }
    expect(h.combat.jam).toBeCloseTo(0.2, 2);
    h.combat.removeBody(stdJam);

    // Armored jammer enforces at least ARMORED_JAM_FLOOR (0.35)
    const armJam = h.combat.spawnDrone(h.model.pos.clone().add(new THREE.Vector3(300, 0, 0)), new THREE.Vector3(-1, 0, 0), 'armoredJammer');
    expect(armJam.ecmPierce).toBe(true);
    for (let i = 0; i < 40; i++) {
      h.combat.update(0.1, 4 + i * 0.1, idleControls(), aim, h.model.pos);
    }
    expect(h.combat.jam).toBeCloseTo(ARMORED_JAM_FLOOR, 2);
    expect(h.combat.jam).toBeGreaterThanOrEqual(ARMORED_JAM_FLOOR - 1e-3);
  });

  it('spawns dual Hammer Drones on Ace Wave 11 & Wave 16, updates & tracks both independently, and cleans up cleanly', () => {
    const h = makeHarness();
    h.combat.setDifficulty('ace');
    const aim = new THREE.Vector3(0, 0, 1);

    // Ace Wave 11 (0-based 10)
    h.combat.wave = 9;
    h.combat.callWave();
    expect(h.combat.hammers).toHaveLength(2);
    const [h1, h2] = h.combat.hammers;
    expect(h1).not.toBe(h2);
    expect(h1.pos.distanceTo(h2.pos)).toBeGreaterThan(200);
    expect(h.combat.hostiles).toContain(h1);
    expect(h.combat.hostiles).toContain(h2);

    const p1Before = h1.pos.clone();
    const p2Before = h2.pos.clone();
    h1.chargingBeam = true;
    h2.firingBeam = true;

    h.combat.update(0.1, 0.1, idleControls(), aim, h.model.pos);
    expect(h1.pos.distanceTo(p1Before)).toBeGreaterThan(1);
    expect(h2.pos.distanceTo(p2Before)).toBeGreaterThan(1);

    const tracked = Array.from(h.combat.trackers());
    expect(tracked).toContain(h1.pos);
    expect(tracked).toContain(h2.pos);

    // removeBody removes only the targeted Hammer Drone
    h.combat.removeBody(h1);
    expect(h.combat.hammers).toEqual([h2]);
    expect(h.combat.hammer).toBe(h2);
    expect(h.combat.hostiles).not.toContain(h1);
    expect(h.combat.hostiles).toContain(h2);

    h.combat.clearHostiles();
    expect(h.combat.hammers).toHaveLength(0);
    expect(h.combat.hammer).toBeNull();
    expect(h.combat.hostiles).toHaveLength(0);

    // Ace Wave 16 (0-based 15): frigate + dual Hammers
    h.combat.wave = 14;
    h.combat.callWave();
    expect(h.combat.ships).toHaveLength(1);
    expect(h.combat.hammers).toHaveLength(2);

    // Verify EnemySync replicates both Hammer Drones to a guest sim
    const guest = makeHarness().combat;
    const hs = new EnemySync(h.combat);
    const gs = new EnemySync(guest);
    hs.reset('host');
    gs.reset('guest');
    for (let i = 0; i < 4; i++) {
      h.combat.update(1 / 30, 1 + i / 30, idleControls(), aim, h.model.pos);
      const out = hs.update(1 / 30, true);
      guest.update(1 / 30, 1 + i / 30, idleControls(), aim, guest.hammer?.pos ?? h.model.pos);
      if (out.world) gs.onWorld(decodeWorldState(out.world)!);
      gs.update(1 / 30, true);
    }
    expect(guest.hammers).toHaveLength(2);
  });

  it('Combat.setDifficulty() updates difficulty and emits JARVIS callouts without duplicate emissions', () => {
    const h = makeHarness();
    h.log.length = 0;

    h.combat.setDifficulty('standard');
    expect(h.log.filter((e) => e.kind === 'jarvis')).toHaveLength(0);

    h.combat.setDifficulty('veteran');
    expect(h.combat.difficulty).toBe('veteran');
    expect(h.log.at(-1)?.text).toContain('Veteran');

    h.combat.setDifficulty('ace');
    expect(h.combat.difficulty).toBe('ace');
    expect(h.log.at(-1)?.text).toContain('Ace');

    h.combat.setDifficulty('standard');
    expect(h.combat.difficulty).toBe('standard');
    expect(h.log.at(-1)?.text).toContain('standard');
  });

  it('resetRun() preserves chosen difficulty while resetting reserves, houseHp, jam, and run state', () => {
    const h = makeHarness();
    UPGRADES.find((u) => u.id === 'armour')!.apply(h.combat.spec, 5);
    h.combat.setDifficulty('ace');
    h.combat.wave = 14;
    h.combat.callWave();
    h.combat.reserves = 0;
    h.combat.houseHp = 0.25;
    h.combat.jam = 0.6;
    h.combat.weapons.jam = 0.6;
    h.combat.lost = true;

    h.combat.resetRun();

    expect(h.combat.difficulty).toBe('ace');
    expect(h.combat.wave).toBe(-1);
    expect(h.combat.reserves).toBe(h.combat.maxReserves);
    expect(h.combat.houseHp).toBe(1);
    expect(h.combat.jam).toBe(0);
    expect(h.combat.weapons.jam).toBe(0);
    expect(h.combat.lost).toBe(false);
    expect(h.combat.hammers).toHaveLength(0);
    expect(h.combat.boss).toBeNull();
    expect(h.combat.hostiles).toHaveLength(0);
  });
});
