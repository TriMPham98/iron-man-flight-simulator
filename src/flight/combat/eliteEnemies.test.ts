import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import type { Particles } from '../fx/particles';
import type { Streaks } from '../fx/streaks';
import { EventBus, type SimEvent } from '../sim/events';
import type { Heightfield } from '../world/heightfield';
import { CANNON_DAMAGE, Dreadnought } from './dreadnought';
import {
  ACE_FLARE_COOLDOWN,
  BOMB_BAY_CRIT_MULT,
  BOMB_DAMAGE,
  Drone,
  HEAVY_BOMB_DAMAGE,
  HEAVY_BOMB_RELEASE,
  HEAVY_BOMBER_CIWS_ARMOR,
  type Round,
} from './drones';
import type { Explosions, SurfaceQuery } from './explosions';
import { Frigate } from './frigate';
import { HAMMER_FLARE_COOLDOWN, HAMMER_ICED_DAMAGE_MULT, HAMMER_MAX_HP, HammerDrone } from './hammerDrone';
import { Missiles } from './missiles';
import { ENEMY_ICING_ALT, isLightAircraft } from './physicsWeapons';
import { SamSite } from './sams';
import { GUN_DAMAGE, SiegeTank } from './siegeTank';
import type { HouseTarget, PlayerTarget } from './types';

// Missiles & flare sprites create a 2D canvas glow texture in headless Node
const ctx = new Proxy({}, { get: () => () => ({ addColorStop() {} }) });
vi.stubGlobal('document', { createElement: () => ({ getContext: () => ctx }) });

const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

function makeTestEnv(surfaceY = 0) {
  const events = new EventBus();
  const log: SimEvent[] = [];
  events.on((e) => log.push(e));

  const particleCalls: Array<{ kind: string; at: THREE.Vector3 }> = [];
  const particles = {
    emit: vi.fn((kind: string, at: THREE.Vector3) => particleCalls.push({ kind, at: at.clone() })),
    burst: vi.fn((kind: string, at: THREE.Vector3) => particleCalls.push({ kind, at: at.clone() })),
  } as unknown as Particles;

  const streaks = {
    add: vi.fn(),
  } as unknown as Streaks;

  const explosions = {
    blast: vi.fn(),
    muzzle: vi.fn(),
    burn: vi.fn(),
  } as unknown as Explosions;

  const ground: SurfaceQuery = {
    surface: () => surfaceY,
    isWater: () => false,
  };

  const field = {
    heightAt: () => surfaceY,
    surfaceAt: () => surfaceY,
    raycast: () => -1,
  } as unknown as Heightfield;

  const missiles = new Missiles(particles, explosions, ground, events);

  const playerHits: Array<{ amount: number; kind: 'bullet' | 'missile' | 'beam' }> = [];
  const player: PlayerTarget = {
    pos: v(0, 600, 0),
    vel: v(0, 0, 0),
    alive: true,
    hit(amount, _at, kind) {
      playerHits.push({ amount, kind });
    },
  };

  const houseStrikes: Array<{ at: THREE.Vector3; damage?: number }> = [];
  const house: HouseTarget = {
    marks: [v(0, 120, 0)],
    struck(at, damage) {
      houseStrikes.push({ at: at.clone(), damage });
    },
  };

  return { events, log, particles, particleCalls, streaks, explosions, ground, field, missiles, player, playerHits, house, houseStrikes };
}

describe('Elite drone variants', () => {
  it('aceInterceptor flies supersonic, maps to interceptor kind, and pops cooldown-gated flare decoys', () => {
    const env = makeTestEnv();
    const ace = new Drone(v(0, 600, 500), v(0, 0, -1), 'aceInterceptor');

    expect(ace.kind).toBe('interceptor');
    expect(ace.label).toBe('ACE INT');
    expect(ace.hp).toBe(150);
    expect(ace.maxHp).toBe(150);
    expect(ace.ecmPierce).toBe(false);
    expect(ace.vel.length()).toBeGreaterThanOrEqual(370);
    expect(isLightAircraft('aceInterceptor')).toBe(true);
    expect(ENEMY_ICING_ALT.aceInterceptor).toBe(9200);

    const rand = vi.spyOn(Math, 'random').mockReturnValue(0.1);
    try {
      env.missiles.launch({
        team: 'player',
        from: v(0, 600, 0),
        vel: v(0, 0, 260),
        target: ace,
      });
      expect(env.missiles.live[0].target).toBe(ace);

      ace.threatened = 1;
      ace.update(0.05, 0.05, env.player, env.ground, [], env.missiles, env.particles, env.explosions, env.events);

      expect(ace.flareCd).toBeCloseTo(ACE_FLARE_COOLDOWN, 2);
      expect(env.missiles.live[0].decoyed).toBe(true);
      expect(env.missiles.live[0].target).not.toBe(ace);
      expect(env.log.some((e) => e.kind === 'flarePop')).toBe(true);
      expect(env.particleCalls.some((p) => p.kind === 'spark')).toBe(true);

      // Cooldown prevents immediate re-decoying of a second missile
      env.missiles.launch({
        team: 'player',
        from: v(0, 600, 0),
        vel: v(0, 0, 260),
        target: ace,
      });
      ace.threatened = 1;
      ace.update(0.2, 0.25, env.player, env.ground, [], env.missiles, env.particles, env.explosions, env.events);
      expect(env.missiles.live[1].decoyed).toBe(false);
      expect(env.missiles.live[1].target).toBe(ace);
    } finally {
      rand.mockRestore();
    }
  });

  it('aceInterceptor launches faster, flare-resistant seekers', () => {
    const env = makeTestEnv();
    const ace = new Drone(v(0, 600, 1500), v(0, 0, -1), 'aceInterceptor');
    ace.mode = 'attack';
    (ace as unknown as { missileT: number; lockT: number }).missileT = 0;
    (ace as unknown as { lockT: number }).lockT = 2;

    ace.update(0.05, 0.05, env.player, env.ground, [], env.missiles, env.particles, env.explosions, env.events);

    const launched = env.missiles.live.find((m) => m.team === 'enemy');
    expect(launched).toBeDefined();
    expect(launched!.speed).toBeGreaterThanOrEqual(390);
    expect(launched!.flareResist).toBeGreaterThanOrEqual(0.25);
  });

  it('heavyBomber releases stand-off cruise bombs at 2400 m and resists CIWS bullets until bay opens', () => {
    const env = makeTestEnv();
    const heavy = new Drone(v(0, 520, HEAVY_BOMB_RELEASE + 500), v(0, 0, -1), 'heavyBomber');

    expect(heavy.kind).toBe('bomber');
    expect(heavy.label).toBe('HVY BMR');
    expect(heavy.hp).toBe(680);
    expect(heavy.maxHp).toBe(680);
    expect(isLightAircraft('heavyBomber')).toBe(false);
    expect(ENEMY_ICING_ALT.heavyBomber).toBe(8400);

    // Closed-bay bullet armor halves bullet damage, while repulsors deal full damage
    expect(heavy.bayOpen).toBe(false);
    const hp0 = heavy.hp;
    heavy.damage(100, heavy.pos, 'bullet');
    expect(hp0 - heavy.hp).toBeCloseTo(100 * HEAVY_BOMBER_CIWS_ARMOR, 4);

    const hp1 = heavy.hp;
    heavy.damage(100, heavy.pos, 'repulsor');
    expect(hp1 - heavy.hp).toBeCloseTo(100, 4);

    // Step inside HEAVY_BOMB_RELEASE + 650 (3050 m): bay opens and bullet crit applies
    let t = 0;
    for (let i = 0; i < 60; i++) {
      t += 0.05;
      heavy.update(0.05, t, env.player, env.ground, [], env.missiles, env.particles, env.explosions, env.events, env.house);
    }
    expect(heavy.bayOpen).toBe(true);
    const hp2 = heavy.hp;
    heavy.damage(100, heavy.pos, 'bullet');
    expect(hp2 - heavy.hp).toBeCloseTo(100 * BOMB_BAY_CRIT_MULT, 4);

    // Continue approach across 2400 m -> drops 2-bomb stick outside CIWS 900 m range
    for (let i = 0; i < 80; i++) {
      t += 0.05;
      heavy.update(0.05, t, env.player, env.ground, [], env.missiles, env.particles, env.explosions, env.events, env.house);
      if (env.missiles.live.length >= 2) break;
    }
    const distFromHouse = Math.hypot(heavy.pos.x, heavy.pos.z);
    expect(distFromHouse).toBeGreaterThan(1500);
    expect(distFromHouse).toBeLessThanOrEqual(HEAVY_BOMB_RELEASE);
    expect(env.missiles.live.length).toBeGreaterThanOrEqual(1);

    // Verify bomb onImpact passes HEAVY_BOMB_DAMAGE (0.09)
    env.missiles.live[0].onImpact?.(v(0, 120, 0));
    expect(env.houseStrikes[0]?.damage).toBeCloseTo(HEAVY_BOMB_DAMAGE, 5);
  });

  it('armoredJammer exposes ecmPierce, higher HP, and short-range defensive tail gun inside 600 m', () => {
    const env = makeTestEnv();
    const stdJam = new Drone(v(0, 600, 500), v(0, 0, -1), 'jammer');
    const ecmJam = new Drone(v(0, 600, 500), v(0, 0, -1), 'armoredJammer');

    expect(stdJam.ecmPierce).toBe(false);
    expect(ecmJam.kind).toBe('jammer');
    expect(ecmJam.label).toBe('ECM JAM');
    expect(ecmJam.noLock).toBe(true);
    expect(ecmJam.ecmPierce).toBe(true);
    expect(ecmJam.hp).toBe(260);
    expect(ecmJam.hp).toBeGreaterThan(stdJam.hp);
    expect(isLightAircraft('armoredJammer')).toBe(true);
    expect(ENEMY_ICING_ALT.armoredJammer).toBe(8400);

    // Outside 600 m (700 m away): defensive turret holds fire
    const farRounds: Round[] = [];
    env.player.pos.set(0, 600, -200); // 700 m from z=500
    ecmJam.update(0.1, 0.1, env.player, env.ground, farRounds, env.missiles, env.particles, env.explosions, env.events);
    expect(farRounds.length).toBe(0);

    // Inside 600 m (450 m away): defensive turret fires rounds
    const nearRounds: Round[] = [];
    env.player.pos.set(0, 600, 50);
    for (let i = 0; i < 6; i++) {
      ecmJam.update(0.1, 0.2 + i * 0.1, env.player, env.ground, nearRounds, env.missiles, env.particles, env.explosions, env.events);
    }
    expect(nearRounds.length).toBeGreaterThan(0);
  });
});

describe('EnemyScale support across all enemy classes', () => {
  it('scales Drone HP, cannon damage/fireRate, seeker stats, and bomber houseDamage', () => {
    const env = makeTestEnv();
    const scale = {
      hp: 1.5,
      damage: 1.5,
      missileSpeed: 1.2,
      missileTurn: 1.25,
      fireRate: 2,
      spread: 0.5,
      houseDamage: 1.5,
      flareResist: 0.4,
    };

    const drone = new Drone(v(0, 600, 850), v(0, 0, -1), 'drone', scale);
    expect(drone.maxHp).toBe(150);
    expect(drone.hp).toBe(150);

    // Nose cannon burst + seeker launch
    drone.mode = 'attack';
    (drone as unknown as { gunT: number; missileT: number; lockT: number }).gunT = 0;
    (drone as unknown as { missileT: number }).missileT = 0;
    (drone as unknown as { lockT: number }).lockT = 2;
    const rounds: Round[] = [];
    drone.update(0.1, 0.1, env.player, env.ground, rounds, env.missiles, env.particles, env.explosions, env.events);

    expect(rounds.length).toBeGreaterThan(0);
    expect(rounds[0].dmg).toBeCloseTo(6, 5); // 4 * 1.5
    expect((drone as unknown as { gunT: number }).gunT).toBeLessThanOrEqual(0.85); // (0.9..1.7)/2
    const seeker = env.missiles.live[0];
    expect(seeker.damage).toBe(39); // Math.round(26 * 1.5)
    expect(seeker.speed).toBeCloseTo(396, 4); // 330 * 1.2
    expect(seeker.turn).toBeCloseTo(27.5, 4); // 22 * 1.25
    expect(seeker.flareResist).toBeCloseTo(0.4, 4);

    // Bomber & heavyBomber houseDamage scaling
    const stdBomber = new Drone(v(0, 520, 1100), v(0, 0, -1), 'bomber', scale);
    const heavyBomber = new Drone(v(0, 520, 2200), v(0, 0, -1), 'heavyBomber', scale);
    stdBomber.mode = 'attack';
    heavyBomber.mode = 'attack';
    stdBomber.update(0.05, 0.05, env.player, env.ground, [], env.missiles, env.particles, env.explosions, env.events, env.house);
    heavyBomber.update(0.05, 0.05, env.player, env.ground, [], env.missiles, env.particles, env.explosions, env.events, env.house);

    env.missiles.live[1].onImpact?.(v(0, 120, 0));
    env.missiles.live[2].onImpact?.(v(0, 120, 0));
    expect(env.houseStrikes[0].damage).toBeCloseTo(BOMB_DAMAGE * 1.5, 5);
    expect(env.houseStrikes[1].damage).toBeCloseTo(HEAVY_BOMB_DAMAGE * 1.5, 5);
  });

  it('scales SamSite HP, reload, player missiles, and house strikes', () => {
    const env = makeTestEnv(40);
    const sam = new SamSite(v(0, 40, 2000), new THREE.Vector2(0, 0), {
      hp: 1.5,
      damage: 1.5,
      missileSpeed: 1.2,
      missileTurn: 1.2,
      fireRate: 2,
      houseDamage: 1.5,
      flareResist: 0.35,
    });
    expect(sam.maxHp).toBe(330);
    expect(sam.hp).toBe(330);

    // Force immediate player salvo
    (sam as unknown as { track: number; reload: number }).track = 3;
    (sam as unknown as { reload: number }).reload = 0;
    env.player.pos.set(0, 500, 1000);
    sam.update(0.05, 0.05, env.player, env.house, env.field, env.missiles, env.events, env.explosions, env.particles);

    const playerMsl = env.missiles.live[0];
    expect(playerMsl).toBeDefined();
    expect(playerMsl.damage).toBe(39);
    expect(playerMsl.speed).toBeCloseTo(396, 4);
    expect(playerMsl.turn).toBeCloseTo(26.4, 4);
    expect(playerMsl.flareResist).toBeCloseTo(0.35, 4);
    expect((sam as unknown as { reload: number }).reload).toBeLessThanOrEqual(10.5);

    // Force house salvo
    env.player.alive = false;
    (sam as unknown as { salvo: number; track: number; onHouse: number; reload: number }).salvo = 0;
    (sam as unknown as { track: number }).track = 0;
    (sam as unknown as { onHouse: number }).onHouse = 4;
    (sam as unknown as { reload: number }).reload = 0;
    sam.update(0.05, 0.1, env.player, env.house, env.field, env.missiles, env.events, env.explosions, env.particles);
    const houseMsl = env.missiles.live[1];
    expect(houseMsl).toBeDefined();
    houseMsl.onImpact?.(v(0, 120, 0));
    expect(env.houseStrikes[0].damage).toBeCloseTo(0.05 * 1.5, 5);
  });

  it('scales Frigate part HP, CIWS damage/fireRate, and VLS missiles', () => {
    const env = makeTestEnv(-30);
    const frigate = new Frigate(env.field, v(0, 200, 0), {
      hp: 1.5,
      damage: 1.5,
      missileSpeed: 1.2,
      missileTurn: 1.25,
      fireRate: 2,
      spread: 0.5,
      flareResist: 0.3,
    });

    expect(frigate.radar.maxHp).toBe(390);
    expect(frigate.vls.maxHp).toBe(675);
    expect(frigate.hull.maxHp).toBe(3900);

    // Force CIWS firing & VLS launch
    for (const c of (frigate as unknown as { ciws: Array<{ fireT: number; roundAcc: number }> }).ciws) {
      c.fireT = 1.0;
    }
    (frigate as unknown as { vlsReload: number }).vlsReload = 0;
    env.player.pos.copy(frigate.pos).add(v(0, 300, 800));
    const rounds: Round[] = [];
    frigate.update(0.1, 0.1, env.player, env.field, rounds, env.missiles, env.particles, env.explosions, env.events);
    // Advance 0.4 s for vlsT = 0.35 to fire
    frigate.update(0.4, 0.5, env.player, env.field, rounds, env.missiles, env.particles, env.explosions, env.events);

    expect(rounds.length).toBeGreaterThan(0);
    expect(rounds[0].dmg).toBeCloseTo(3, 5); // CIWS_DAMAGE 2 * 1.5
    const vlsMsl = env.missiles.live[0];
    expect(vlsMsl).toBeDefined();
    expect(vlsMsl.damage).toBe(39);
    expect(vlsMsl.speed).toBeCloseTo(396, 4);
    expect(vlsMsl.turn).toBeCloseTo(27.5, 4);
    expect(vlsMsl.flareResist).toBeCloseTo(0.3, 4);
  });

  it('scales Dreadnought part HP, turrets, batteries, cannon, and unshielded core bossResist (bypassed by unibeam/ram)', () => {
    const env = makeTestEnv(0);
    const dread = new Dreadnought(
      new THREE.Vector2(0, 0),
      () => ({ alive: true }),
      {
        hp: 1.5,
        damage: 1.5,
        missileSpeed: 1.2,
        missileTurn: 1.2,
        fireRate: 2,
        spread: 0.5,
        houseDamage: 1.5,
        flareResist: 0.4,
        bossResist: 0.65,
      },
    );

    expect(dread.core.maxHp).toBe(3600);
    expect(dread.cannon.maxHp).toBe(825);

    // Knock out both shield emitters so core is unshielded
    for (const p of dread.parts) {
      if (p.role === 'emitter') p.damage(1e6, p.pos, 'missile');
    }
    expect(dread.shielded).toBe(false);

    // Standard repulsor / missile damage on unshielded core is scaled by bossResist (0.65)
    const hp0 = dread.core.hp;
    dread.core.damage(100, dread.core.pos, 'repulsor');
    expect(hp0 - dread.core.hp).toBeCloseTo(65, 4);

    const hp1 = dread.core.hp;
    dread.core.damage(100, dread.core.pos, 'missile');
    expect(hp1 - dread.core.hp).toBeCloseTo(65, 4);

    // Unibeam and ram bypass bossResist and deal full 100 damage
    const hp2 = dread.core.hp;
    dread.core.damage(100, dread.core.pos, 'unibeam');
    expect(hp2 - dread.core.hp).toBeCloseTo(100, 4);

    const hp3 = dread.core.hp;
    dread.core.damage(100, dread.core.pos, 'ram');
    expect(hp3 - dread.core.hp).toBeCloseTo(100, 4);

    // Verify turret, battery, and cannon scaling
    dread.pos.set(0, 520, 1200); // within CANNON_RANGE 2900
    for (const tu of (dread as unknown as { turrets: Array<{ fireT: number }> }).turrets) {
      tu.fireT = 1.0;
    }
    for (const b of (dread as unknown as { batteries: Array<{ reload: number }> }).batteries) {
      b.reload = 0;
    }
    (dread as unknown as { cannonT: number }).cannonT = 0;
    env.player.pos.copy(dread.pos).add(v(0, 200, 0));

    const rounds: Round[] = [];
    dread.update(0.1, 0.1, env.player, env.field, rounds, env.missiles, env.particles, env.explosions, env.events, env.house);

    expect(rounds.length).toBeGreaterThan(0);
    expect(rounds[0].dmg).toBeCloseTo(4.5, 5); // TURRET_DAMAGE 3 * 1.5
    const batteryMsl = env.missiles.live.find((m) => m.target === env.player);
    expect(batteryMsl).toBeDefined();
    expect(batteryMsl!.damage).toBe(39);
    expect(batteryMsl!.speed).toBeCloseTo(396, 4);
    expect(batteryMsl!.flareResist).toBeCloseTo(0.4, 4);

    const cannonMsl = env.missiles.live.find((m) => m.onImpact !== null);
    expect(cannonMsl).toBeDefined();
    cannonMsl!.onImpact!(v(0, 120, 0));
    expect(env.houseStrikes[0].damage).toBeCloseTo(CANNON_DAMAGE * 1.5, 5);
  });

  it('scales SiegeTank part HP, AA guns, main gun reload/houseDamage, and APS reload', () => {
    const env = makeTestEnv(40);
    const tank = new SiegeTank(env.field, new THREE.Vector2(0, 0), {
      hp: 1.5,
      damage: 1.5,
      fireRate: 2,
      spread: 0.5,
      houseDamage: 1.5,
    });

    expect(tank.hull.maxHp).toBe(4500);
    expect(tank.engine.maxHp).toBe(1350);
    expect(tank.gun.maxHp).toBe(975);

    // Force AA firing + main gun firing (inside GUN_RANGE 3000 m and AA_RANGE 2300 m)
    (tank as unknown as { ground: THREE.Vector3 }).ground.set(0, 40, -2500);
    env.player.pos.set(0, 240, -2300);
    tank.mode = 'halt';
    (tank as unknown as { sighted: boolean; speed: number; reload: number; mark: THREE.Vector3 }).sighted = true;
    (tank as unknown as { speed: number }).speed = 0;
    (tank as unknown as { reload: number }).reload = 0;
    (tank as unknown as { mark: THREE.Vector3 }).mark = env.house.marks[0];
    tank.heading = Math.atan2(env.house.marks[0].x - 0, env.house.marks[0].z - -2500);
    (tank as unknown as { turret: THREE.Group }).turret.rotation.y = 0;
    (tank as unknown as { pose: (dt: number, ease: number) => void }).pose(0.016, 1);
    tank.update(0.016, 0, env.player, env.player.pos, [], env.missiles, env.particles, env.explosions, env.events, env.house);
    (tank as unknown as { reload: number }).reload = 0;

    for (const aa of (tank as unknown as { aa: Array<{ fireT: number }> }).aa) {
      aa.fireT = 1.0;
    }

    // Launch a closing player missile within APS_RANGE (90 m) to test APS reload scaling
    env.missiles.launch({
      team: 'player',
      from: tank.pos.clone().add(v(0, 20, 40)),
      vel: v(0, -100, -200),
      target: tank.hull,
    });
    const m = env.missiles.live[env.missiles.live.length - 1];
    m.age = 0.3;
    m.pos.copy(tank.pos).add(v(0, 10, 20));
    m.vel.copy(tank.pos).sub(m.pos).normalize().multiplyScalar(200);

    const rounds: Round[] = [];
    tank.update(0.1, 0.1, env.player, env.player.pos, rounds, env.missiles, env.particles, env.explosions, env.events, env.house);

    expect(rounds.length).toBeGreaterThan(0);
    expect(rounds[0].dmg).toBeCloseTo(6, 5); // AA_DAMAGE 4 * 1.5
    expect((tank as unknown as { apsT: number }).apsT).toBeCloseTo(0.8, 4); // APS_RELOAD 1.6 / 2

    const shell = env.missiles.live.find((x) => x.onImpact !== null);
    expect(shell).toBeDefined();
    shell!.onImpact!(v(0, 120, 0));
    expect(env.houseStrikes[0].damage).toBeCloseTo(GUN_DAMAGE * 1.5, 5);
  });

  it('scales HammerDrone HP, damage, flareCooldown, missiles, and bossResist (bypassed by iced/unibeam/ram)', () => {
    const env = makeTestEnv(0);
    const hammer = new HammerDrone(v(0, 600, 600), v(0, 0, -1), {
      hp: 1.8,
      damage: 1.5,
      missileSpeed: 1.2,
      missileTurn: 1.25,
      fireRate: 2, // capped at 1.4 for flareCooldown
      flareResist: 0.38,
      bossResist: 0.65,
    });

    expect(hammer.maxHp).toBe(Math.round(HAMMER_MAX_HP * 1.8));
    expect(hammer.hp).toBe(Math.round(HAMMER_MAX_HP * 1.8));

    // Un-iced bossResist applies to repulsor/missile, bypassed by unibeam and ram
    const hp0 = hammer.hp;
    hammer.damage(100, hammer.pos, 'repulsor');
    expect(hp0 - hammer.hp).toBeCloseTo(65, 4);

    const hp1 = hammer.hp;
    hammer.damage(100, hammer.pos, 'unibeam');
    expect(hp1 - hammer.hp).toBeCloseTo(100, 4);

    const hp2 = hammer.hp;
    hammer.damage(100, hammer.pos, 'ram');
    expect(hp2 - hammer.hp).toBeCloseTo(100, 4);

    // While iced, bossResist is bypassed and full 2x HAMMER_ICED_DAMAGE_MULT applies
    hammer.iced = true;
    const hp3 = hammer.hp;
    hammer.damage(100, hammer.pos, 'repulsor');
    expect(hp3 - hammer.hp).toBeCloseTo(100 * HAMMER_ICED_DAMAGE_MULT, 4);
    hammer.iced = false;

    // flareCooldown scaled by 1 / Math.min(1.4, fireRate)
    hammer.popFlares(env.missiles, env.particles, env.events);
    expect(hammer.flareCooldown).toBeCloseTo(HAMMER_FLARE_COOLDOWN / 1.4, 4);

    // Shoulder missiles & palm repulsor bolts scaled
    hammer.mode = 'strafe';
    hammer.vel.set(0, 0, -150);
    (hammer as unknown as { repulsorT: number; missileT: number; beamCooldown: number }).repulsorT = 0;
    (hammer as unknown as { missileT: number }).missileT = 0;
    (hammer as unknown as { beamCooldown: number }).beamCooldown = 99;
    env.player.pos.set(0, 600, 0);
    hammer.update(0.1, 0.1, env.player, env.ground, env.missiles, env.particles, env.streaks, env.explosions, env.events);

    const msl = env.missiles.live.find((m) => m.team === 'enemy');
    expect(msl).toBeDefined();
    expect(msl!.damage).toBe(39);
    expect(msl!.speed).toBeCloseTo(396, 4);
    expect(msl!.turn).toBeCloseTo(27.5, 4);
    expect(msl!.flareResist).toBeCloseTo(0.38, 4);

    // Verify palm bolt damage scaled (place a bolt directly onto player)
    hammer.bolts.push({ p: env.player.pos.clone().add(v(0, 0, -5)), v: v(0, 0, 200), life: 1 });
    hammer.update(0.05, 0.15, env.player, env.ground, env.missiles, env.particles, env.streaks, env.explosions, env.events);
    expect(env.playerHits.some((h) => h.kind === 'bullet' && Math.abs(h.amount - 9) < 1e-4)).toBe(true);

    // Verify beam DPS scaled (25 * 1.5 * 0.14 = 5.25)
    hammer.mode = 'beamFire';
    hammer.firingBeam = true;
    (hammer as unknown as { beamT: number; beamHitT: number }).beamT = 1.0;
    (hammer as unknown as { beamHitT: number }).beamHitT = 0;
    (hammer as unknown as { beamDir: THREE.Vector3 }).beamDir.copy(env.player.pos).sub(hammer.pos).normalize();
    (hammer as unknown as { trackPos: THREE.Vector3 }).trackPos.copy(env.player.pos);
    hammer.update(0.05, 0.2, env.player, env.ground, env.missiles, env.particles, env.streaks, env.explosions, env.events);
    expect(env.playerHits.some((h) => h.kind === 'beam' && Math.abs(h.amount - 5.25) < 1e-4)).toBe(true);
  });
});
