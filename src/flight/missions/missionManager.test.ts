import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { DIFFICULTY } from '../combat/difficulty';
import type { Drone, DroneType, Round } from '../combat/drones';
import type { EnemyScale, Hostile } from '../combat/types';
import {
  CRUISE_CLEAR_BONUS,
  CRUISE_GRAPPLE_DURATION,
  CRUISE_HP,
  CRUISE_IMPACT_RADIUS,
  CRUISE_REDIRECT_REWARD,
  CRUISE_SHOOTDOWN_REWARD,
  CRUISE_WAVE1_SPEED,
  CRUISE_WAVE2_SPEED,
  CruiseMissileMission,
} from './cruiseMissile';
import {
  MISSION_DEBRIEF_SECONDS,
  MISSIONS,
  MissionManager,
  HAMMER_CLEAR_REWARD,
} from './missionManager';
import {
  RESCUE_CLEAR_BONUS,
  RESCUE_MAX_REL_SPEED,
  RESCUE_PERFECT_BONUS,
  RESCUE_POD_COUNT,
  RESCUE_POD_REWARD,
  RescueMission,
} from './rescueMission';
import {
  STEALTH_CLEAR_REWARD,
  STEALTH_GHOST_BONUS,
  STEALTH_MAST_HP,
  STEALTH_RADAR_CEILING,
  STEALTH_TURRET_BONUS,
  STEALTH_TURRET_HP,
  StealthStrikeMission,
} from './stealthStrike';
import type { MissionCombatAdapter, MissionContext, MissionControls } from './types';

function makeControls(overrides: Partial<MissionControls> = {}): MissionControls {
  return {
    vertical: 0,
    boost: false,
    brake: false,
    pressed: new Set(),
    aimY: 0,
    ...overrides,
  };
}

function makeHarness(opts: { withHammer?: boolean } = {}) {
  const padPos = new THREE.Vector3(0, 54.35, 1210);
  const pos = padPos.clone();
  const vel = new THREE.Vector3(0, 0, 0);
  const model = {
    pos,
    vel,
    get speed() {
      return vel.length();
    },
    grounded: false,
    forward: (out = new THREE.Vector3()) => out.set(0, 0, 1),
  };

  let inCloud = 0;
  const world = {
    get inCloud() {
      return inCloud;
    },
    setCloud(v: number) {
      inCloud = v;
    },
    heightAt: () => -60,
    surface: (_x: number, _z: number) => 0,
    isWater: () => true,
  };

  const awards: Array<{ points: number; reason: string }> = [];
  const jarvisLines: string[] = [];
  const launchedMissiles: unknown[] = [];
  const blasts: Array<{ at: THREE.Vector3; size: number }> = [];
  const houseHits: Array<{ at: THREE.Vector3; damage?: number }> = [];
  const spawnedDroneTypes: DroneType[] = [];
  let nextDroneId = 100;

  const hostiles: Hostile[] = [];
  const drones: Drone[] = [];
  const rounds: Round[] = [];
  const group = new THREE.Group();

  let mockHammer: Hostile | null = null;
  let lastHammerScale: EnemyScale | undefined;

  const combat: MissionCombatAdapter = {
    wavesEnabled: true,
    group,
    hostiles,
    drones,
    guns: { rounds },
    missiles: {
      launch: (m) => {
        launchedMissiles.push(m);
      },
    },
    explosions: {
      blast: (at, size) => {
        blasts.push({ at: at.clone(), size });
      },
      muzzle: () => {},
    },
    playerTarget: {
      pos,
      vel,
      alive: true,
      hit: () => {},
    },
    house: {
      marks: [padPos.clone()],
      struck: (at, damage) => {
        houseHits.push({ at: at.clone(), damage });
      },
    },
    spawnDrone: (at, heading, type = 'drone') => {
      spawnedDroneTypes.push(type);
      const fake = {
        id: nextDroneId++,
        kind: type,
        pos: at.clone(),
        vel: heading.clone().normalize().multiplyScalar(150),
        radius: 2.6,
        hp: 100,
        maxHp: 100,
        alive: true,
        threatened: 0,
        crashed: false,
        mesh: new THREE.Group(),
        damage(amt: number): boolean {
          fake.hp -= amt;
          if (fake.hp <= 0) {
            fake.alive = false;
            return true;
          }
          return false;
        },
      };
      const drone = fake as unknown as Drone;
      drones.push(drone);
      hostiles.push(drone);
      group.add(drone.mesh);
      return drone;
    },
    ...(opts.withHammer
      ? {
          spawnHammer: (_near?: THREE.Vector3, scale?: EnemyScale): Hostile => {
            lastHammerScale = scale;
            const hammerMesh = new THREE.Group();
            group.add(hammerMesh);
            const hammer: Hostile & { mode: string; crashed: boolean; mesh: THREE.Object3D } = {
              id: 7777,
              kind: 'boss',
              label: 'HAMMER DRONE',
              pos: new THREE.Vector3(0, 600, 2600),
              vel: new THREE.Vector3(0, 0, -250),
              radius: 2.4,
              hp: 900,
              maxHp: 900,
              alive: true,
              threatened: 0,
              mode: 'attack',
              crashed: false,
              mesh: hammerMesh,
              damage(amt: number) {
                hammer.hp -= amt;
                if (hammer.hp <= 0) {
                  hammer.hp = 0;
                  hammer.alive = false;
                  return true;
                }
                return false;
              },
            };
            mockHammer = hammer;
            hostiles.push(hammer);
            return hammer;
          },
        }
      : {}),
  };

  const ctxBase: Omit<MissionContext, 'root'> = {
    model,
    world,
    combat,
    particles: { emit: vi.fn(), burst: vi.fn() },
    events: {
      emit: (kind, init) => {
        if (kind === 'jarvis' && init?.text) jarvisLines.push(init.text);
      },
    },
    padPos,
    awardRd: (points, reason) => awards.push({ points, reason }),
    playCue: vi.fn(),
  };

  const manager = new MissionManager(ctxBase);
  return {
    manager,
    model,
    world,
    combat,
    padPos,
    awards,
    jarvisLines,
    launchedMissiles,
    blasts,
    houseHits,
    spawnedDroneTypes,
    getHammer: () => mockHammer,
    getLastHammerScale: () => lastHammerScale,
  };
}

describe('MissionManager architecture & Hammer adapter', () => {
  it('exposes all 4 selectable missions and pauses/restores auto-wave spawning cleanly', () => {
    const h = makeHarness();
    expect(h.manager.definitions).toHaveLength(4);
    expect(MISSIONS.map((m) => m.id)).toEqual(['rescue', 'cruise', 'stealth', 'hammer']);
    expect(h.combat.wavesEnabled).toBe(true);

    expect(h.manager.startMission('rescue')).toBe(true);
    expect(h.combat.wavesEnabled).toBe(false);
    expect(h.manager.activeId).toBe('rescue');
    expect(h.manager.telemetry?.phase).toBe('active');

    h.manager.abortMission();
    expect(h.combat.wavesEnabled).toBe(true);
    expect(h.manager.activeId).toBeNull();
    expect(h.manager.telemetry).toBeNull();
  });

  it('handles Hammer drone Duel cleanly when spawnHammer is not yet integrated', () => {
    const h = makeHarness({ withHammer: false });
    expect(h.manager.hammerAvailable).toBe(false);
    expect(h.manager.startMission('hammer')).toBe(false);
    // Waves immediately restored and informative standby notice emitted
    expect(h.combat.wavesEnabled).toBe(true);
    expect(h.manager.activeId).toBeNull();
    expect(h.jarvisLines.some((l) => /offline|integration/i.test(l))).toBe(true);
    // Debrief clears after MISSION_DEBRIEF_SECONDS
    h.manager.update(MISSION_DEBRIEF_SECONDS + 0.1, makeControls());
    expect(h.manager.telemetry).toBeNull();
  });

  it('launches and completes Hammer drone Duel when combat.spawnHammer is present', () => {
    const h = makeHarness({ withHammer: true });
    expect(h.manager.hammerAvailable).toBe(true);
    expect(h.manager.startMission('hammer')).toBe(true);
    expect(h.combat.wavesEnabled).toBe(false);

    const hammer = h.getHammer()!;
    expect(hammer).toBeTruthy();
    hammer.damage(9999, hammer.pos, 'unibeam');

    const tel = h.manager.update(0.05, makeControls());
    expect(tel?.phase).toBe('victory');
    expect(h.manager.completed.has('hammer')).toBe(true);
    expect(h.combat.wavesEnabled).toBe(true);
    expect(h.awards.some((a) => a.points === HAMMER_CLEAR_REWARD)).toBe(true);
  });

  it('cleanly tears down a living Hammer drone on abort/switch (crashed=true, mode=dying, mesh hidden/removed) and supports silent reset cleanup', () => {
    const h = makeHarness({ withHammer: true });
    expect(h.manager.startMission('hammer')).toBe(true);
    const hammer = h.getHammer() as Hostile & { crashed: boolean; mode: string; mesh: THREE.Object3D };
    expect(hammer.alive).toBe(true);
    expect(h.combat.hostiles).toContain(hammer);

    const linesBefore = h.jarvisLines.length;
    h.manager.abortMission(true);

    expect(hammer.alive).toBe(false);
    expect(hammer.crashed).toBe(true);
    expect(hammer.mode).toBe('dying');
    expect(hammer.mesh.visible).toBe(false);
    expect(h.combat.hostiles).not.toContain(hammer);
    expect(h.combat.group.children).not.toContain(hammer.mesh);
    expect(h.combat.wavesEnabled).toBe(true);
    expect(h.manager.activeId).toBeNull();
    // Silent reset/redeploy abort does not emit extra JARVIS abort chatter
    expect(h.jarvisLines.length).toBe(linesBefore);
  });
});

describe('Mid-Air Rescue ("Barrel of Monkeys")', () => {
  it('deploys 4 pods at 2200–3200 m, warns on Mach flyby, catches when speed matched, and delivers to Malibu PAD', () => {
    const h = makeHarness();
    h.manager.startMission('rescue');
    const mission = h.manager.current as RescueMission;
    expect(mission.pods).toHaveLength(RESCUE_POD_COUNT);
    for (const p of mission.pods) {
      expect(p.pos.y).toBeGreaterThanOrEqual(2200);
      expect(p.pos.y).toBeLessThanOrEqual(3200);
    }

    // Attempt a Mach 1 pass through Pod 1 -> should warn, NOT catch
    const pod1 = mission.pods[0];
    h.model.pos.copy(pod1.pos);
    h.model.vel.set(0, 0, 340);
    const fastTel = h.manager.update(0.05, makeControls());
    expect(mission.carrying).toBeNull();
    expect(pod1.state).toBe('falling');
    expect(fastTel?.warning).toMatch(/TOO FAST/i);
    expect(h.jarvisLines.some((l) => /Too fast, sir/i.test(l))).toBe(true);

    // Match descent velocity (<35 m/s relative) -> catches pod & spawns harassing drones
    h.model.pos.copy(pod1.pos);
    h.model.vel.copy(pod1.vel).add(new THREE.Vector3(5, 0, 0));
    expect(h.model.vel.distanceTo(pod1.vel)).toBeLessThan(RESCUE_MAX_REL_SPEED);
    h.manager.update(0.05, makeControls());
    expect(mission.carrying).toBe(pod1);
    expect(pod1.state).toBe('carrying');
    expect(h.spawnedDroneTypes.length).toBeGreaterThanOrEqual(2);

    // Fly back and hover over Malibu PAD -> delivers pod and awards R&D
    h.model.pos.copy(h.padPos).add(new THREE.Vector3(0, 6, 0));
    h.model.vel.set(0, 0, 0);
    h.manager.update(0.05, makeControls());
    expect(mission.carrying).toBeNull();
    expect(pod1.state).toBe('rescued');
    expect(mission.rescuedCount).toBe(1);
    expect(h.awards.some((a) => a.points === RESCUE_POD_REWARD)).toBe(true);

    // Catch and deliver the remaining 3 pods for a perfect victory
    for (let i = 1; i < RESCUE_POD_COUNT; i++) {
      const pod = mission.pods[i];
      h.model.pos.copy(pod.pos);
      h.model.vel.copy(pod.vel);
      h.manager.update(0.05, makeControls());
      expect(mission.carrying).toBe(pod);

      h.model.pos.copy(h.padPos).add(new THREE.Vector3(0, 4, 0));
      h.model.vel.set(0, 0, 0);
      h.manager.update(0.05, makeControls());
      expect(pod.state).toBe('rescued');
    }

    expect(mission.outcome).toBe('victory');
    expect(h.manager.completed.has('rescue')).toBe(true);
    expect(h.combat.wavesEnabled).toBe(true);
    // Perfect clear pays 4*pod + clear + perfect bonus
    const totalRd = h.awards.reduce((s, a) => s + a.points, 0);
    expect(totalRd).toBe(RESCUE_POD_COUNT * RESCUE_POD_REWARD + RESCUE_CLEAR_BONUS + RESCUE_PERFECT_BONUS);
    // Harassing mission drones cleaned up on mission end
    expect(h.combat.drones).toHaveLength(0);
  });

  it('fails if too many pods splash into the ocean', () => {
    const h = makeHarness();
    h.manager.startMission('rescue');
    const mission = h.manager.current as RescueMission;
    // Drop 3 pods near sea level so they splash down
    for (let i = 0; i < 3; i++) {
      mission.pods[i].pos.y = 2;
    }
    // Rescue pod 4 alone (1/4 < min 2)
    mission.pods[3].pos.y = 2;
    h.manager.update(0.2, makeControls());
    expect(mission.lostCount).toBe(4);
    expect(mission.outcome).toBe('failed');
    expect(h.manager.activeId).toBeNull();
    expect(h.combat.wavesEnabled).toBe(true);
  });
});

describe('Cruise Missile Intercept & Redirect', () => {
  it('supports Heroic Redirect (18m proximity grapple + climb >35° for 1.5s) and Weapon Shootdown across 2 waves', () => {
    const h = makeHarness();
    h.manager.startMission('cruise');
    const mission = h.manager.current as CruiseMissileMission;

    const m1 = mission.activeMissile!;
    expect(m1).toBeTruthy();
    expect(m1.targetSpeed).toBe(CRUISE_WAVE1_SPEED);
    expect(h.combat.hostiles).toContain(m1);

    // Stay within 18 m of Wave 1 missile at matched speed while holding climb (KeyE / vertical=1)
    for (let step = 0; step < 35 && mission.activeMissile === m1; step++) {
      h.model.pos.copy(m1.pos).add(new THREE.Vector3(0, -4, 0));
      h.model.vel.copy(m1.vel);
      h.manager.update(0.06, makeControls({ vertical: 1, aimY: 0.45 }));
    }

    expect(CRUISE_GRAPPLE_DURATION).toBe(1.5);
    expect(m1.redirected).toBe(true);
    expect(m1.alive).toBe(false);
    expect(h.combat.hostiles).not.toContain(m1);
    expect(mission.redirectedCount).toBe(1);
    expect(h.awards.some((a) => a.points === CRUISE_REDIRECT_REWARD && a.reason === 'MISSILE REDIRECTED')).toBe(true);

    // Advance past inter-wave delay -> Wave 2 faster missile launches
    for (let i = 0; i < 40 && !mission.activeMissile; i++) {
      h.manager.update(0.1, makeControls());
    }
    const m2 = mission.activeMissile!;
    expect(m2).toBeTruthy();
    expect(m2.targetSpeed).toBe(CRUISE_WAVE2_SPEED);
    expect(m2.targetSpeed).toBeGreaterThan(m1.targetSpeed);

    // Shoot down Wave 2 with weapons
    m2.damage(9999, m2.pos, 'unibeam');
    const finalTel = h.manager.update(0.05, makeControls());
    expect(finalTel?.phase).toBe('victory');
    expect(mission.stoppedCount).toBe(2);
    expect(h.manager.completed.has('cruise')).toBe(true);
    expect(h.awards.some((a) => a.points === CRUISE_SHOOTDOWN_REWARD)).toBe(true);
    expect(h.awards.some((a) => a.points === CRUISE_CLEAR_BONUS)).toBe(true);
  });

  it('fails if an un-stopped cruise missile impacts the Malibu house', () => {
    const h = makeHarness();
    h.manager.startMission('cruise');
    const mission = h.manager.current as CruiseMissileMission;
    const m1 = mission.activeMissile!;
    // Move missile just outside impact radius heading straight into pad
    m1.pos.copy(h.padPos).add(new THREE.Vector3(0, 0, CRUISE_IMPACT_RADIUS - 10));
    const tel = h.manager.update(0.05, makeControls());
    expect(m1.struckHouse).toBe(true);
    expect(tel?.phase).toBe('failed');
    expect(h.houseHits.length).toBeGreaterThanOrEqual(1);
    expect(h.combat.wavesEnabled).toBe(true);
  });
});

describe('Sea-Skimming Stealth Strike', () => {
  it('masks below 38 m AGL and in clouds, triggers SAM/interceptor alert at 100% radar lock, and awards Ghost bonus if undetected', () => {
    const h = makeHarness();
    h.manager.startMission('stealth');
    const mission = h.manager.current as StealthStrikeMission;
    expect(mission.mast).toBeTruthy();
    expect(mission.turrets).toHaveLength(2);

    // Fly at 22 m AGL inside radar range -> STEALTH: MASKED, radarLock stays 0
    h.model.pos.copy(mission.relayPos).add(new THREE.Vector3(0, 22, -1500));
    const lowTel = h.manager.update(0.5, makeControls());
    expect(mission.masked).toBe(true);
    expect(mission.radarLock).toBe(0);
    expect(lowTel?.badge?.text).toMatch(/MASKED/i);

    // Climb to 1500 m INSIDE a cloud (inCloud > 0.25) -> still masked!
    h.model.pos.y = 1500;
    h.world.setCloud(0.6);
    const cloudTel = h.manager.update(0.5, makeControls());
    expect(mission.masked).toBe(true);
    expect(mission.maskedBy).toBe('cloud');
    expect(mission.radarLock).toBe(0);
    expect(cloudTel?.badge?.text).toMatch(/CLOUD/i);

    // Destroy optional turret + primary mast while undetected -> Ghost Strike bonus!
    mission.turrets[0].damage(999, mission.turrets[0].pos, 'repulsor');
    h.manager.update(0.05, makeControls());
    expect(h.awards.some((a) => a.points === STEALTH_TURRET_BONUS)).toBe(true);

    mission.mast!.damage(9999, mission.mast!.pos, 'unibeam');
    const winTel = h.manager.update(0.05, makeControls());
    expect(winTel?.phase).toBe('victory');
    expect(h.awards.some((a) => a.points === STEALTH_CLEAR_REWARD + STEALTH_GHOST_BONUS)).toBe(true);
  });

  it('fills radar lock above 38 m in open air, fires SAM salvos & scrambles interceptors, and breaks lock when diving back low', () => {
    const h = makeHarness();
    h.manager.startMission('stealth');
    const mission = h.manager.current as StealthStrikeMission;

    // Fly exposed at 220 m AGL in open air 1.2 km from AEGIS relay
    h.world.setCloud(0);
    h.model.pos.copy(mission.relayPos).add(new THREE.Vector3(0, STEALTH_RADAR_CEILING + 180, -1200));

    for (let i = 0; i < 40; i++) {
      h.manager.update(0.15, makeControls());
    }
    expect(mission.masked).toBe(false);
    expect(mission.radarLock).toBe(1);
    expect(mission.alerted).toBe(true);
    expect(mission.everAlerted).toBe(true);
    expect(h.launchedMissiles.length).toBeGreaterThanOrEqual(1);
    expect(h.spawnedDroneTypes).toContain('interceptor');

    // Dive back below 38 m AGL -> radar lock drains and alert clears
    h.model.pos.y = 18;
    for (let i = 0; i < 30; i++) {
      h.manager.update(0.15, makeControls());
    }
    expect(mission.masked).toBe(true);
    expect(mission.radarLock).toBe(0);
    expect(mission.alerted).toBe(false);

    // Completing after an alert awards base reward without Ghost bonus
    mission.mast!.damage(9999, mission.mast!.pos, 'missile');
    h.manager.update(0.05, makeControls());
    expect(mission.outcome).toBe('victory');
    expect(h.awards.some((a) => a.points === STEALTH_CLEAR_REWARD)).toBe(true);
    expect(h.awards.some((a) => a.points === STEALTH_CLEAR_REWARD + STEALTH_GHOST_BONUS)).toBe(false);
  });
});

describe('Standalone mission difficulty scaling', () => {
  it('keeps standard difficulty at exact stock HP, speed, lock rate, and R&D payouts', () => {
    const h = makeHarness({ withHammer: true });
    expect(h.manager.difficulty).toBe('standard');

    h.manager.startMission('cruise');
    const cruise = h.manager.current as CruiseMissileMission;
    expect(cruise.activeMissile!.maxHp).toBe(CRUISE_HP);
    expect(cruise.activeMissile!.targetSpeed).toBe(CRUISE_WAVE1_SPEED);
    h.manager.abortMission(true);

    h.manager.startMission('stealth');
    const stealth = h.manager.current as StealthStrikeMission;
    expect(stealth.mast!.maxHp).toBe(STEALTH_MAST_HP);
    expect(stealth.turrets[0].maxHp).toBe(STEALTH_TURRET_HP);
    h.manager.abortMission(true);

    h.manager.startMission('hammer');
    expect(h.getLastHammerScale()).toEqual({
      hp: 1,
      damage: 1,
      missileSpeed: 1,
      missileTurn: 1,
      fireRate: 1,
      flareResist: 0,
      bossResist: 1,
    });
    h.getHammer()!.damage(9999, h.getHammer()!.pos, 'unibeam');
    h.manager.update(0.05, makeControls());
    expect(h.awards.at(-1)?.points).toBe(HAMMER_CLEAR_REWARD);
  });

  it('scales Cruise Missile HP, speed, and shootdown/redirect/clear rewards on veteran and ace', () => {
    for (const id of ['veteran', 'ace'] as const) {
      const p = DIFFICULTY[id];
      const h = makeHarness();
      h.manager.difficulty = id;
      h.manager.startMission('cruise');
      const mission = h.manager.current as CruiseMissileMission;
      const m1 = mission.activeMissile!;
      expect(m1.maxHp).toBe(Math.round(CRUISE_HP * p.hpScale));
      expect(m1.targetSpeed).toBeCloseTo(CRUISE_WAVE1_SPEED * p.missionSpeedScale);

      // Redirect Wave 1
      for (let step = 0; step < 35 && mission.activeMissile === m1; step++) {
        h.model.pos.copy(m1.pos).add(new THREE.Vector3(0, -4, 0));
        h.model.vel.copy(m1.vel);
        h.manager.update(0.06, makeControls({ vertical: 1, aimY: 0.45 }));
      }
      expect(m1.redirected).toBe(true);
      expect(h.awards[0].points).toBe(Math.round(CRUISE_REDIRECT_REWARD * p.rdMult));

      // Wait for Wave 2
      for (let i = 0; i < 40 && !mission.activeMissile; i++) {
        h.manager.update(0.1, makeControls());
      }
      const m2 = mission.activeMissile!;
      expect(m2.maxHp).toBe(Math.round(CRUISE_HP * p.hpScale));
      expect(m2.targetSpeed).toBeCloseTo(CRUISE_WAVE2_SPEED * p.missionSpeedScale);

      // Shoot down Wave 2
      m2.damage(99999, m2.pos, 'unibeam');
      h.manager.update(0.05, makeControls());
      expect(mission.outcome).toBe('victory');
      expect(h.awards[1].points).toBe(Math.round(CRUISE_SHOOTDOWN_REWARD * p.rdMult));
      expect(h.awards[2].points).toBe(Math.round(CRUISE_CLEAR_BONUS * p.rdMult));
    }
  });

  it('scales Stealth Strike HP, radar lock fill speed, and turret/ghost/clear rewards on veteran and ace', () => {
    const measureLockAt = (difficulty: 'standard' | 'veteran' | 'ace') => {
      const h = makeHarness();
      h.manager.difficulty = difficulty;
      h.manager.startMission('stealth');
      const mission = h.manager.current as StealthStrikeMission;
      h.world.setCloud(0);
      h.model.pos.copy(mission.relayPos).add(new THREE.Vector3(0, STEALTH_RADAR_CEILING + 180, -2000));
      h.manager.update(0.5, makeControls());
      return { lock: mission.radarLock, mission, h };
    };

    const std = measureLockAt('standard');
    const vet = measureLockAt('veteran');
    const ace = measureLockAt('ace');

    expect(vet.lock).toBeCloseTo(std.lock * DIFFICULTY.veteran.missionLockScale, 5);
    expect(ace.lock).toBeCloseTo(std.lock * DIFFICULTY.ace.missionLockScale, 5);

    expect(vet.mission.mast!.maxHp).toBe(Math.round(STEALTH_MAST_HP * DIFFICULTY.veteran.hpScale));
    expect(vet.mission.turrets[0].maxHp).toBe(Math.round(STEALTH_TURRET_HP * DIFFICULTY.veteran.hpScale));
    expect(ace.mission.mast!.maxHp).toBe(Math.round(STEALTH_MAST_HP * DIFFICULTY.ace.hpScale));
    expect(ace.mission.turrets[0].maxHp).toBe(Math.round(STEALTH_TURRET_HP * DIFFICULTY.ace.hpScale));

    // Destroy turret + mast undetected on ace -> scaled rewards
    ace.mission.turrets[0].damage(9999, ace.mission.turrets[0].pos, 'repulsor');
    ace.h.manager.update(0.05, makeControls());
    expect(ace.h.awards.some((a) => a.points === Math.round(STEALTH_TURRET_BONUS * DIFFICULTY.ace.rdMult))).toBe(true);

    ace.mission.mast!.damage(9999, ace.mission.mast!.pos, 'unibeam');
    ace.h.manager.update(0.05, makeControls());
    expect(ace.h.awards.some((a) => a.points === Math.round((STEALTH_CLEAR_REWARD + STEALTH_GHOST_BONUS) * DIFFICULTY.ace.rdMult))).toBe(true);
  });

  it('passes difficulty EnemyScale to spawnHammer and scales Hammer Drone reward on veteran and ace', () => {
    for (const id of ['veteran', 'ace'] as const) {
      const p = DIFFICULTY[id];
      const h = makeHarness({ withHammer: true });
      h.manager.difficulty = id;
      h.manager.startMission('hammer');

      expect(h.getLastHammerScale()).toEqual({
        hp: p.hpScale,
        damage: p.dmgScale,
        missileSpeed: p.missileSpeedScale,
        missileTurn: p.missileTurnScale,
        fireRate: p.fireRateScale,
        flareResist: p.flareResist,
        bossResist: p.bossResist,
      });

      h.getHammer()!.damage(9999, h.getHammer()!.pos, 'unibeam');
      h.manager.update(0.05, makeControls());
      expect(h.awards.at(-1)?.points).toBe(Math.round(HAMMER_CLEAR_REWARD * p.rdMult));
    }
  });
});
