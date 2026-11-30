import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { boneSpec } from '../../suit/rig';
import type { Suit } from '../../suit/Suit';
import type { GameAudio, PlayOptions } from '../audio/gameAudio';
import { SFX, Soundscape } from '../audio/soundscape';
import type { Particles } from '../fx/particles';
import { animateWarMachinePack, buildWarMachinePack, WM_POD_TUBES } from '../net/suitVisuals';
import { EventBus, type SimEvent } from '../sim/events';
import { FlightModel } from '../sim/flightModel';
import type { Controls } from '../sim/input';
import { gunArm } from '../sim/suitDriver';
import { REACTOR_KEYS } from '../sim/reactorPower';
import type { Heightfield } from '../world/heightfield';
import { Combat } from './combat';
import type { SurfaceQuery } from './explosions';
import {
  BUSTER_DAMAGE,
  CANNON_INTERVAL,
  DUEL_MINIGUN_DMG_SCALE,
  DUEL_UNIBEAM_DPS_SCALE,
  MINIGUN_DAMAGE,
} from './playerWeapons';
import type { Hostile } from './types';

const ctx2d = new Proxy({}, { get: () => () => ({ addColorStop() {} }) });
vi.stubGlobal('document', { createElement: () => ({ getContext: () => ctx2d }) });

function makeControls(overrides: Partial<Controls> = {}): Controls {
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
    ...overrides,
  };
}

function makeHarness() {
  const ground: SurfaceQuery = {
    surface: () => 0,
    isWater: () => false,
  };
  const field = {
    heightAt: () => 0,
    surfaceAt: () => 0,
    raycast: () => -1,
    normalAt: (_x: number, _z: number, out = new THREE.Vector3()) => out.set(0, 1, 0),
    inBounds: () => true,
  } as unknown as Heightfield;

  const model = new FlightModel({
    surface: () => 0,
    isWater: () => false,
    normal: (_x: number, _z: number, out = new THREE.Vector3()) => out.set(0, 1, 0),
  });
  model.pos.set(0, 200, 0);
  model.vel.set(0, 0, 0);

  const chest = new THREE.Bone();
  const suit = {
    rig: { bones: { chest } },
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
  const pack = buildWarMachinePack();
  chest.position.copy(model.pos);
  chest.add(pack.root, pack.wristL.root, pack.wristR.root);
  combat.weapons.setVariant('warmachine', pack);

  return { combat, pack, model, events, log, particles };
}

function makeHostile(id: number, pos: THREE.Vector3, hp = 120): Hostile {
  const h: Hostile = {
    id,
    kind: 'drone',
    pos: pos.clone(),
    vel: new THREE.Vector3(),
    radius: 4,
    hp,
    maxHp: hp,
    alive: true,
    threatened: 0,
    damage(amount: number) {
      this.hp -= amount;
      if (this.hp <= 0) {
        this.hp = 0;
        this.alive = false;
        return true;
      }
      return false;
    },
  };
  return h;
}

describe('War Machine Unique Weapons, Animations & Soundscape', () => {
  it('animates M134 barrel spin inertia, breech recoil, heat glow, 6-tube pod lid, dorsal vents, and forearm pods', () => {
    const pack = buildWarMachinePack();
    expect(pack.podMissiles).toHaveLength(WM_POD_TUBES);
    expect(pack.podLeds).toHaveLength(WM_POD_TUBES);

    const chestQ = new THREE.Quaternion();
    const aim = new THREE.Vector3(0.35, 0.2, 0.9).normalize();

    // 1. Firing spins barrels up, kicks carriage back, opens pod lid & dorsal vents, extends forearm pods
    for (let i = 0; i < 30; i++) {
      animateWarMachinePack(pack, 1 / 60, {
        aimWorld: aim,
        chestWorldQuat: chestQ,
        minigunFiring: true,
        minigunShot: i % 3 === 0,
        podOpen: 1,
        podArmed: 4,
        podLoaded: 5,
        ventOpen: 1,
        wristDeploy: 1,
        wristLoaded: [true, false],
        wristLock: [1, 0],
        flakSweepActive: true,
        wristKickL: i === 5 ? 1 : 0,
      });
    }

    expect(pack.anim.barrelSpeed).toBeGreaterThan(35);
    expect(pack.barrels.rotation.z).toBeGreaterThan(2);
    expect(pack.turret.rotation.y).toBeGreaterThan(0.15);
    expect(pack.carriage.position.z).toBeLessThan(-0.005);
    expect(pack.barrelHeatMat.emissiveIntensity).toBeGreaterThan(0.05);
    expect(pack.podLid.rotation.x).toBeLessThan(-1.2);
    expect(pack.podMissiles[5].visible).toBe(false); // 5 loaded -> index 5 hidden
    expect(pack.podMissiles[0].visible).toBe(true);
    expect(pack.ventL.rotation.y).toBeLessThan(-0.4);
    expect(pack.ventR.rotation.y).toBeGreaterThan(0.4);
    expect(pack.wristL.slide.position.y).toBeGreaterThan(0.01);
    expect(pack.wristL.shroud.rotation.z).toBeLessThan(-1.0);
    expect(pack.wristL.shell.visible).toBe(true);
    expect(pack.wristR.shell.visible).toBe(false);

    // 2. Releasing fire lets barrels coast down with inertia rather than freezing instantaneously
    const speedAtRelease = pack.anim.barrelSpeed;
    animateWarMachinePack(pack, 0.05, {
      aimWorld: aim,
      chestWorldQuat: chestQ,
      minigunFiring: false,
      minigunShot: false,
      podOpen: 0,
      podArmed: 0,
      podLoaded: 5,
      ventOpen: 0,
      wristDeploy: 0,
      wristLoaded: [true, true],
      wristLock: [0, 0],
      flakSweepActive: false,
    });
    expect(pack.anim.barrelSpeed).toBeGreaterThan(10);
    expect(pack.anim.barrelSpeed).toBeLessThan(speedAtRelease);
  });

  it('lays the M134 straight down the flight path when the suit is prone, and level ahead when upright', () => {
    const lay = (chestQ: THREE.Quaternion, aim: THREE.Vector3) => {
      const pack = buildWarMachinePack();
      pack.root.quaternion.copy(chestQ);
      for (let i = 0; i < 90; i++) {
        animateWarMachinePack(pack, 1 / 60, {
          aimWorld: aim,
          chestWorldQuat: chestQ,
          minigunFiring: false,
          minigunShot: false,
          podOpen: 0,
          podArmed: 0,
          podLoaded: 6,
          ventOpen: 0,
          wristDeploy: 0,
          wristLoaded: [true, true],
          wristLock: [0, 0],
          flakSweepActive: false,
        });
      }
      pack.root.updateMatrixWorld(true);
      const pos = new THREE.Vector3();
      const bore = new THREE.Vector3();
      pack.minigunMuzzle(pos, bore);
      return bore;
    };
    const ahead = new THREE.Vector3(0, 0, 1);
    // Prone (chest pitched forward 90°: its front faces the ground, its spine runs along the flight path)
    const prone = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2);
    expect(lay(prone, ahead).dot(ahead)).toBeGreaterThan(0.98);
    // Upright hover
    expect(lay(new THREE.Quaternion(), ahead).dot(ahead)).toBeGreaterThan(0.98);
    // Diving prone at 30°
    const dive = new THREE.Vector3(0, -0.5, Math.sqrt(0.75));
    expect(lay(prone, dive).dot(dive)).toBeGreaterThan(0.98);
  });

  it('Space fires the auto-locking M134 shoulder minigun instead of Unibeam, tracking off-axis targets and shredding them', () => {
    const h = makeHarness();
    // Place an enemy 25° off boresight (outside Mk III 4.5° repulsor assist, well inside War Machine's 45° Vulcan auto-lock!)
    const target = makeHostile(101, new THREE.Vector3(140, 200, 300), 80);
    h.combat.hostiles.push(target);

    const aim = new THREE.Vector3(0, 0, 1);
    let t = 0;
    for (let i = 0; i < 65; i++) {
      t += 1 / 60;
      h.events.time = t;
      h.combat.update(1 / 60, t, makeControls({ unibeam: true }), aim, h.model.pos);
    }

    // Never triggered Iron Man's Unibeam or slow stance
    expect(h.combat.weapons.unibeamOn).toBe(false);
    expect(h.combat.weapons.stance).toBe(false);
    expect(h.log.some((e) => e.kind === 'unibeamFire')).toBe(false);

    // Auto-locked off-axis target, fired Vulcan rounds, heated barrels, and destroyed the target
    expect(h.log.some((e) => e.kind === 'minigunStart')).toBe(true);
    expect(h.log.filter((e) => e.kind === 'minigunFire').length).toBeGreaterThan(8);
    expect(h.log.some((e) => e.kind === 'minigunHit' && e.value === 1)).toBe(true);
    expect(target.alive).toBe(false);
    expect(h.combat.weapons.unibeamHeat).toBeGreaterThan(0.1);

    // Releasing Space emits minigunStop
    t += 1 / 60;
    h.events.time = t;
    h.combat.update(1 / 60, t, makeControls({ unibeam: false }), aim, h.model.pos);
    expect(h.log.some((e) => e.kind === 'minigunStop')).toBe(true);
  });

  it('uses War Machine 6-tube shoulder pod, heavy Bunker-Busters, and wider dual-gauntlet flak sweep', () => {
    const h = makeHarness();
    expect(h.combat.weapons.rocketCapacity).toBe(6);

    const aim = new THREE.Vector3(0, 0, 1);
    let t = 0;
    // Hold RMB to open external 6-tube shoulder pod (Mk III internal trap flaps stay closed!)
    for (let i = 0; i < 30; i++) {
      t += 1 / 60;
      h.events.time = t;
      h.combat.update(1 / 60, t, makeControls({ missile: true }), aim, h.model.pos);
    }
    expect(h.combat.weapons.arms.silos).toBe(0);
    expect(h.pack.podLid.rotation.x).toBeLessThan(-1.2);

    // Release RMB -> rockets launch with War Machine heavier payload (155 dmg, 5.8 blast)
    for (let i = 0; i < 20; i++) {
      t += 1 / 60;
      h.events.time = t;
      h.combat.update(1 / 60, t, makeControls({ missile: false }), aim, h.model.pos);
    }
    expect(h.combat.missiles.live.length).toBeGreaterThanOrEqual(1);
    expect(h.combat.missiles.live[0].damage).toBe(155);
    expect(h.combat.missiles.live[0].blast).toBe(5.8);

    // Trigger C -> dual-gauntlet flak sweep raises BOTH arms and activates wider sweep
    t += 1 / 60;
    h.events.time = t;
    h.combat.update(1 / 60, t, makeControls({ pressed: new Set([REACTOR_KEYS.LASER_CUTTER]) }), aim, h.model.pos);
    t += 1 / 60;
    h.events.time = t;
    h.combat.update(1 / 60, t, makeControls(), aim, h.model.pos);
    expect(h.combat.weapons.laserCutterActive).toBe(true);
    expect(h.combat.weapons.arms.aimL).toBeGreaterThan(0);
    expect(h.combat.weapons.arms.aimR).toBeGreaterThan(0);

    // Hold G -> deploys external forearm Bunker-Buster pods (Mk III forearm lids stay flush)
    h.combat.missiles.clear();
    for (let i = 0; i < 32; i++) {
      t += 1 / 60;
      h.events.time = t;
      h.combat.update(1 / 60, t, makeControls({ launcher: true }), aim, h.model.pos);
    }
    expect(h.combat.weapons.arms.launchers).toBe(0);
    expect(h.pack.wristL.shroud.rotation.z).toBeLessThan(-1.0);
    // Release G -> one armour-piercing round down the heavy barrel: no missile leaves the suit
    for (let i = 0; i < 30; i++) {
      t += 1 / 60;
      h.events.time = t;
      h.combat.update(1 / 60, t, makeControls({ launcher: false }), aim, h.model.pos);
    }
    expect(h.log.filter((e) => e.kind === 'launcherFire')).toHaveLength(1);
    expect(h.combat.missiles.live).toHaveLength(0);
  });

  const fly = (h: ReturnType<typeof makeHarness>, seconds: number, controls: Partial<Controls>, t0 = 0) => {
    let t = t0;
    for (let i = 0; i < Math.round(seconds * 60); i++) {
      t += 1 / 60;
      h.events.time = t;
      h.combat.update(1 / 60, t, makeControls(controls), new THREE.Vector3(0, 0, 1), h.model.pos);
    }
    return t;
  };

  it('LMB fires the gauntlet cannons, both arms in turn at their own cadence, and never a repulsor', () => {
    const h = makeHarness();
    const target = makeHostile(201, new THREE.Vector3(0, 200, 300), 120);
    const kinds: string[] = [];
    const damage = target.damage.bind(target);
    target.damage = (amount, at, kind) => {
      kinds.push(kind);
      return damage(amount, at, kind);
    };
    h.combat.hostiles.push(target);
    fly(h, 1.2, { fire: true });

    const shots = h.log.filter((e) => e.kind === 'cannonFire');
    expect(shots.length).toBeGreaterThan(8);
    expect(shots.length).toBeLessThanOrEqual(Math.ceil(1.2 / CANNON_INTERVAL));
    for (let i = 1; i < shots.length; i++) expect(shots[i].side).not.toBe(shots[i - 1].side);
    expect(h.log.some((e) => e.kind.startsWith('repulsor'))).toBe(false);
    expect(h.combat.weapons.arms.chargeL + h.combat.weapons.arms.chargeR).toBe(0);
    expect(kinds.length).toBeGreaterThan(0);
    expect(new Set(kinds)).toEqual(new Set(['bullet']));
    expect(target.alive).toBe(false);
  });

  it('keeps Iron Man on repulsors', () => {
    const h = makeHarness();
    h.combat.weapons.setVariant('ironman');
    fly(h, 1, { fire: true });
    expect(h.log.some((e) => e.kind === 'repulsorFire')).toBe(true);
    expect(h.log.some((e) => e.kind === 'cannonFire')).toBe(false);
    expect(h.combat.weapons.arms.guns).toBe(false);
  });

  it('a Bunker-Buster punches through what it kills and bursts on what stops it', () => {
    const h = makeHarness();
    const soft = makeHostile(301, new THREE.Vector3(0, 200, 250), 100);
    const hard = makeHostile(302, new THREE.Vector3(0, 200, 600), 2000);
    const behind = makeHostile(303, new THREE.Vector3(0, 200, 900), 100);
    h.combat.hostiles.push(soft, hard, behind);
    const t = fly(h, 0.45, { launcher: true });
    fly(h, 2, {}, t);
    expect(h.log.filter((e) => e.kind === 'launcherFire').length).toBeGreaterThan(0);
    expect(soft.alive).toBe(false);
    expect(hard.alive).toBe(true);
    expect((hard.maxHp - hard.hp) % BUSTER_DAMAGE).toBeCloseTo(0);
    expect(hard.hp).toBeLessThan(hard.maxHp);
    expect(behind.hp).toBe(behind.maxHp);
    expect(h.log.some((e) => e.kind === 'bigExplosion')).toBe(true);
  });

  it('a Bunker-Buster painted on one piece of a ship is not stopped by the hull round it', () => {
    const h = makeHarness();
    const whole = {};
    const hull = Object.assign(makeHostile(401, new THREE.Vector3(0, 200, 380), 5000), { radius: 30, whole });
    const gun = Object.assign(makeHostile(402, new THREE.Vector3(0, 200, 400), 1000), { whole });
    h.combat.hostiles.push(hull, gun);
    h.combat.weapons.launcherQueue = [gun];
    fly(h, 2, {});
    expect(gun.maxHp - gun.hp).toBe(BUSTER_DAMAGE);
  });

  it('the cannons run the gauntlet barrels out without opening the Bunker-Buster breech', () => {
    const h = makeHarness();
    fly(h, 0.6, { fire: true });
    expect(h.pack.anim.wristDeploy).toBeGreaterThan(0.9);
    expect(h.pack.wristL.shroud.rotation.z).toBeCloseTo(0);
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const dir = new THREE.Vector3();
    h.pack.wristL.cannonWorld(0, a, dir);
    h.pack.wristL.cannonWorld(1, b, dir);
    expect(a.distanceTo(b)).toBeCloseTo(0.048);
  });

  it('lays the forearm itself along the line for a gun arm', () => {
    const E = new THREE.Vector3(...boneSpec('forearm.L').head);
    const W = new THREE.Vector3(...boneSpec('hand.L').head);
    for (const aim of [new THREE.Vector3(0, 0, 1), new THREE.Vector3(0.4, 0.3, 0.85).normalize(), new THREE.Vector3(0.1, -0.6, 0.8).normalize()]) {
      const twist = -Math.PI / 2;
      const [abd, flex] = gunArm(aim, twist, 0.08);
      const fore = W.clone().sub(E).normalize();
      fore.applyAxisAngle(new THREE.Vector3(1, 0, 0), -0.08).applyAxisAngle(new THREE.Vector3(0, 1, 0), twist);
      fore.applyAxisAngle(new THREE.Vector3(0, 0, 1), abd).applyAxisAngle(new THREE.Vector3(1, 0, 0), flex);
      expect(fore.dot(aim)).toBeGreaterThan(0.98);
    }
  });

  it('plays the warship Phalanx CIWS buzz-saw for War Machine minigun and alters weapon audio vs Iron Man Mk III', () => {
    const played: Array<{ url: string; opts: PlayOptions }> = [];
    const fakeAudio = {
      ready: true,
      play: vi.fn((url: string, opts: PlayOptions = {}) => {
        played.push({ url, opts });
        return null;
      }),
    } as unknown as GameAudio;

    const model = { pos: new THREE.Vector3() } as FlightModel;
    const sounds = new Soundscape(fakeAudio);

    // Iron Man's primary is the repulsor; War Machine's is gunfire
    const energy = [SFX.repulsor, SFX.repulsorZap] as string[];
    sounds.variant = 'ironman';
    sounds.on({ kind: 'repulsorFire', at: new THREE.Vector3(), t: 1 }, model);
    expect(played.some((p) => p.url === SFX.repulsor)).toBe(true);

    played.length = 0;
    sounds.variant = 'warmachine';
    sounds.on({ kind: 'cannonFire', at: new THREE.Vector3(), t: 2 }, model);
    expect(played.some((p) => p.url === SFX.gun)).toBe(true);
    expect(played.some((p) => energy.includes(p.url))).toBe(false);

    // War Machine shoulder minigun uses the warship CIWS buzz-saw & tail
    played.length = 0;
    sounds.on({ kind: 'minigunStart', at: new THREE.Vector3(), t: 3 }, model);
    sounds.on({ kind: 'minigunFire', at: new THREE.Vector3(), t: 3.15 }, model);
    sounds.on({ kind: 'minigunFire', at: new THREE.Vector3(), t: 3.20 }, model); // inside 0.21 s slice -> throttled
    sounds.on({ kind: 'minigunFire', at: new THREE.Vector3(), t: 3.40 }, model); // next crossfade slice
    sounds.on({ kind: 'minigunStop', at: new THREE.Vector3(), value: 0.6, t: 3.55 }, model);

    expect(played.filter((p) => p.url === SFX.ciwsBurst)).toHaveLength(2);
    expect(played.some((p) => p.url === SFX.ciwsTail)).toBe(true);
    expect(played.some((p) => p.url === SFX.steamHiss)).toBe(true);

    // Bunker-Buster and flak sweep are guns too: no rocket motors, no zaps
    played.length = 0;
    sounds.on({ kind: 'launcherFire', at: new THREE.Vector3(), t: 4 }, model);
    expect(played.some((p) => p.url === SFX.gun && (p.opts.rate ?? 1) < 0.6)).toBe(true);
    expect(played.some((p) => p.url === SFX.deepBoom)).toBe(true);
    expect(played.some((p) => ([SFX.samLaunch, SFX.rocket1] as string[]).includes(p.url))).toBe(false);

    played.length = 0;
    sounds.on({ kind: 'laserCutterFire', at: new THREE.Vector3(), t: 5 }, model);
    expect(played.some((p) => p.url === SFX.gun)).toBe(true);
    expect(played.some((p) => energy.includes(p.url))).toBe(false);
  });

  describe('1v1 duel balance, lock-ons, and manual repulsor lead', () => {
    it('repulsor & cannons compute a reasonable lead reticle without aim-assisting off-center shots', () => {
      const h = makeHarness();
      h.combat.weapons.setVariant('ironman');
      // Target 3° off boresight (inside HUD reticle tracking cone, NOT on the crosshair!)
      const offCenter = makeHostile(501, new THREE.Vector3(21, 200, 400), 200);
      offCenter.vel.set(40, 0, 0);
      h.combat.hostiles.push(offCenter);

      fly(h, 0.7, { fire: true });
      // HUD lead reticle tracks the target and produces a finite lead ahead along vel
      expect(h.combat.weapons.assist).toBe(offCenter);
      const lead = h.combat.weapons.leadPoint(offCenter, new THREE.Vector3(), false);
      expect(lead.x).toBeGreaterThan(offCenter.pos.x);
      // Repulsor bolts fire strictly along crosshair (no aim-assist bend onto the 3° target)
      expect(offCenter.hp).toBe(200);
      expect(h.log.some((e) => e.kind === 'repulsorFire')).toBe(true);
    });

    it('missiles and wrist launchers lock onto 1v1 duelFoes and expose them in Combat.targets()', () => {
      const h = makeHarness();
      h.combat.weapons.setVariant('ironman');
      const duelFoe = makeHostile(502, new THREE.Vector3(0, 200, 450), 500);
      h.combat.duelFoes.push(duelFoe);
      expect(h.combat.targets()).toContain(duelFoe);

      // Hold RMB -> locks onto duelFoe cleanly and launches homing missile
      let t = fly(h, 0.35, { missile: true });
      expect(h.combat.weapons.locks).toContain(duelFoe);
      t = fly(h, 0.2, { missile: false }, t);
      expect(h.combat.missiles.live.some((m) => m.target === duelFoe)).toBe(true);

      // Hold G -> wrist launcher locks onto duelFoe and fires a homing heavy launcher round
      h.combat.missiles.clear();
      t = fly(h, 0.45, { launcher: true }, t);
      expect(h.combat.weapons.launcherLocks).toContain(duelFoe);
      fly(h, 0.3, { launcher: false }, t);
      expect(h.combat.missiles.live.some((m) => m.heavy && m.target === duelFoe)).toBe(true);
    });

    it('nerfs Unibeam and M134 in 1v1 duel (tighter M134 cone, no Unibeam auto-snap, lower duel DPS)', () => {
      // 1. M134 drops lock on a 25° off-boresight target in 1v1 (locks in PVE, too wide in 1v1)
      const wm = makeHarness();
      const wideFoe = makeHostile(503, new THREE.Vector3(140, 200, 300), 500);
      wm.combat.duelFoes.push(wideFoe);
      let t = fly(wm, 0.4, { unibeam: true });
      expect(wm.combat.weapons.minigunTarget).toBeNull();
      expect(wideFoe.hp).toBe(500);

      // Inside 1v1 15° cone, M134 locks but deals nerfed DUEL_MINIGUN_DMG_SCALE damage per tracer
      const closeFoe = makeHostile(504, new THREE.Vector3(0, 200, 300), 1000);
      wm.combat.duelFoes[0] = closeFoe;
      t = fly(wm, 0.5, { unibeam: true }, t);
      const dmgTaken = 1000 - closeFoe.hp;
      expect(dmgTaken).toBeGreaterThan(0);
      const hits = wm.log.filter((e) => e.kind === 'minigunHit' && e.value === 1).length;
      expect(dmgTaken).toBeCloseTo(hits * MINIGUN_DAMAGE * DUEL_MINIGUN_DMG_SCALE, 1);

      // 2. Iron Man Unibeam in 1v1 does not auto-snap onto an off-center duel foe and deals nerfed DPS on direct hit
      const im = makeHarness();
      im.combat.weapons.setVariant('ironman');
      const offFoe = makeHostile(505, new THREE.Vector3(14, 200, 400), 1000);
      im.combat.duelFoes.push(offFoe);
      fly(im, 1.4, { unibeam: true });
      expect(offFoe.hp).toBe(1000); // no auto-snap onto 2° off-axis duel opponent

      const imDirect = makeHarness();
      imDirect.combat.weapons.setVariant('ironman');
      const onFoe = makeHostile(506, new THREE.Vector3(0, 200, 400), 1000);
      imDirect.combat.duelFoes.push(onFoe);
      fly(imDirect, 1.5, { unibeam: true });
      const beamDmg = 1000 - onFoe.hp;
      expect(beamDmg).toBeGreaterThan(20);
      // Full un-nerfed 160 DPS over ~0.65s burn would be ~104; nerfed at 0.45× is ~45
      expect(beamDmg).toBeLessThan(100 * DUEL_UNIBEAM_DPS_SCALE + 20);
    });
  });

  describe('L5 Sensor Crit & War Machine M134 Balance Caps', () => {
    it('applies tuned sensorCritMultiplier tiers for assisted and weak-point targets', () => {
      const h = makeHarness();
      const target = Object.assign(makeHostile(601, new THREE.Vector3(0, 200, 300), 500), {
        bayOpen: false,
        frozen: false,
        iced: false,
      });

      // Stock (tier 0)
      h.combat.weapons.spec.sensorCritTier = 0;
      h.combat.weapons.assist = target;
      expect(h.combat.weapons.sensorCritMultiplier(target)).toBe(1);

      // L3 (tier 1): +12% assisted, +20% weak-point
      h.combat.weapons.spec.sensorCritTier = 1;
      expect(h.combat.weapons.sensorCritMultiplier(target)).toBeCloseTo(1.12);
      h.combat.weapons.assist = null;
      h.combat.weapons.minigunTarget = target;
      expect(h.combat.weapons.sensorCritMultiplier(target)).toBeCloseTo(1.12);
      target.bayOpen = true;
      expect(h.combat.weapons.sensorCritMultiplier(target)).toBeCloseTo(1.2);

      // L5 (tier 2): +20% assisted, +40% weak-point
      h.combat.weapons.spec.sensorCritTier = 2;
      target.bayOpen = false;
      expect(h.combat.weapons.sensorCritMultiplier(target)).toBeCloseTo(1.2);
      target.frozen = true;
      expect(h.combat.weapons.sensorCritMultiplier(target)).toBeCloseTo(1.4);
      target.frozen = false;
      target.iced = true;
      expect(h.combat.weapons.sensorCritMultiplier(target)).toBeCloseTo(1.4);
    });

    it('applies diminishing repulsorDamage scaling to War Machine M134 tracers and tuned kill overcharge feed', () => {
      // 1. Stock M134 tracer deals exact MINIGUN_DAMAGE (20) per hit
      const stockH = makeHarness();
      const stockTarget = makeHostile(602, new THREE.Vector3(0, 200, 260), 1000);
      stockH.combat.hostiles.push(stockTarget);
      fly(stockH, 0.45, { unibeam: true });
      const stockHits = stockH.log.filter((e) => e.kind === 'minigunHit' && e.value === 1).length;
      expect(stockHits).toBeGreaterThan(0);
      expect(1000 - stockTarget.hp).toBeCloseTo(stockHits * MINIGUN_DAMAGE, 2);

      // 2. L5 M134 tracer applies diminishing scaling: 1 + (1.45 - 1) * 0.65 = 1.2925× (not full 1.45×)
      const l5H = makeHarness();
      l5H.combat.weapons.spec.repulsorDamage = 1.45;
      const l5Target = makeHostile(603, new THREE.Vector3(0, 200, 260), 1000);
      l5H.combat.hostiles.push(l5Target);
      fly(l5H, 0.45, { unibeam: true });
      const l5Hits = l5H.log.filter((e) => e.kind === 'minigunHit' && e.value === 1).length;
      expect(l5Hits).toBeGreaterThan(0);
      const expectedPerHit = MINIGUN_DAMAGE * (1 + (1.45 - 1) * 0.65);
      expect(1000 - l5Target.hp).toBeCloseTo(l5Hits * expectedPerHit, 2);
      expect(1000 - l5Target.hp).toBeLessThan(l5Hits * MINIGUN_DAMAGE * 1.45);

      // 3. M134 kill feeds 0.10 overcharge (down from 0.14); Iron Man unibeam kill feeds 0.16 (down from 0.22)
      const ocWm = makeHarness();
      const fragile1 = makeHostile(604, new THREE.Vector3(0, 200, 220), 10);
      ocWm.combat.hostiles.push(fragile1);
      fly(ocWm, 0.35, { unibeam: true });
      expect(fragile1.alive).toBe(false);
      expect(ocWm.combat.reactor.overcharge).toBeCloseTo(0.10, 3);

      const ocIm = makeHarness();
      ocIm.combat.weapons.setVariant('ironman');
      const fragile2 = makeHostile(605, new THREE.Vector3(0, 200, 220), 10);
      ocIm.combat.hostiles.push(fragile2);
      fly(ocIm, 1.1, { unibeam: true });
      expect(fragile2.alive).toBe(false);
      expect(ocIm.combat.reactor.overcharge).toBeCloseTo(0.16, 3);
    });
  });
});
