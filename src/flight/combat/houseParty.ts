import * as THREE from 'three';
import type { Particles } from '../fx/particles';
import type { Streaks } from '../fx/streaks';
import type { EventBus } from '../sim/events';
import type { FlightModel } from '../sim/flightModel';
import { GRAVITY } from '../world/config';
import { PAD, PAD_Y } from '../world/house';
import type { Explosions, SurfaceQuery } from './explosions';
import { segmentToCore } from './hitShape';
import type { Missiles } from './missiles';
import { box, frustum, glowMaterial, loft, merge, paint, type V3 } from './modelKit';
import { hazeAll } from '../render/haze';
import type { Hostile } from './types';

/**
 * House Party Protocol (Pillar 4B):
 *  1. Autonomous Wingmen (`KeyP`): Wakes 1–2 Iron Legion drone suits on the
 *     Malibu landing pad, which power up, lift off and pitch into flight.
 *     They orbit the battle space, prioritize threats shelling the Malibu house
 *     (bombers, SAMs, dreadnought cannon), fire repulsor bursts & micro-rockets,
 *     and peel attacking drones off the player for 45 seconds.
 *  2. Mid-Air Hot-Swap Rescue: When the player's armor hits 0 with 0 reserves left,
 *     if the emergency Hot-Swap pod is ready, JARVIS launches a glowing spare Mark
 *     chassis from Malibu to intercept the falling pilot mid-air! Catching it
 *     (flying/steering within 35 m and pressing P/Space, or automatic dock at 14 m)
 *     snaps the pilot into a fresh 100% armor suit with a 35% overcharge surge.
 */

export const HOUSE_PARTY_KEY = 'KeyP';
export const HOUSE_PARTY_DURATION = 45;
export const HOUSE_PARTY_COOLDOWN = 60;
export const HOT_SWAP_FALL_TIME = 6.8;
export const HOT_SWAP_CATCH_R = 36;
export const HOT_SWAP_AUTO_R = 15;
export const HOT_SWAP_POD_SPEED = 420;
export const HOT_SWAP_MIN_ALT = 115;

/** Wingman repulsor: damage per bolt, muzzle speed (m/s), and how hard it bends onto its target (1/s). */
export const WINGMAN_BOLT_DAMAGE = 48;
const BOLT_SPEED = 820;
const BOLT_HOMING = 5;
const BOLT_LIFE = 1.1;
const BOLT_PAD = 2.2;
/** Seconds between bolts, plus up to this much jitter so the two suits don't fire in lockstep. */
const FIRE_INTERVAL = 0.3;
const FIRE_JITTER = 0.08;
const FIRE_RANGE = 650;
const STRAFE_RADIUS = 200;
/** A wingman reconsiders its target this often (s), and only switches for a clearly better one. */
const RETARGET_INTERVAL = 1.2;
const RETARGET_MARGIN = 0.75;
const MISSILE_INTERVAL = 3.5;
const MISSILE_DAMAGE = 110;
/** Hostiles this close to the player count as being on the player's tail. */
const PEEL_RANGE = 380;

export interface WingmanSuitSpec {
  readonly callsign: string;
  /** Plating, the trim on it, and the undersuit between plates. */
  readonly primary: number;
  readonly trim: number;
  readonly under: number;
  readonly glow: THREE.Color;
}

/** Iron Legion: the house's remote-piloted drone suits, silver-white plate with red trim. */
const WINGMAN_SPECS: readonly WingmanSuitSpec[] = [
  { callsign: 'IRON LEGION · IL-01', primary: 0xc9ced6, trim: 0x9b1818, under: 0x2a2e35, glow: new THREE.Color(0.72, 0.9, 1.0) },
  { callsign: 'IRON LEGION · IL-02', primary: 0xbfc5ce, trim: 0x9b1818, under: 0x2a2e35, glow: new THREE.Color(0.72, 0.9, 1.0) },
];

/** Boot exhaust: a flame cone under each sole, its top at the sole (scaled down the boot axis by thrust). */
const PLUME_LEN = 0.9;
let plumeGeo: THREE.BufferGeometry | null = null;
function bootPlumeGeometry(): THREE.BufferGeometry {
  return (plumeGeo ??= merge(
    [-1, 1].map((s) => new THREE.ConeGeometry(0.075, PLUME_LEN, 10, 1, true).rotateX(Math.PI).translate(s * 0.14, -PLUME_LEN / 2, 0)),
  ));
}

let sharedGlowMat: THREE.MeshStandardMaterial | null = null;
function wingmanGlowMat(): THREE.MeshStandardMaterial {
  return (sharedGlowMat ??= glowMaterial());
}

/** Glow parts: eyes and chest (lit at boot), and the palm and boot jets (lit with thrust). */
interface WingmanGeometry {
  body: THREE.BufferGeometry;
  lights: THREE.BufferGeometry;
  jets: THREE.BufferGeometry;
}

const geoBySpec = new Map<string, WingmanGeometry>();

function wingmanGeometry(spec: WingmanSuitSpec): WingmanGeometry {
  const cached = geoBySpec.get(spec.callsign);
  if (cached) return cached;
  const body: THREE.BufferGeometry[] = [];
  const lights: THREE.BufferGeometry[] = [];
  const jets: THREE.BufferGeometry[] = [];
  const { primary, trim, under } = spec;

  const ring = (y: number, w: number, fz: number, bz: number): V3[] => [
    [0, y, fz],
    [w, y, 0],
    [0, y, bz],
    [-w, y, 0],
  ];
  // Helmet: a squarer drone faceplate, red crown, slit eyes
  body.push(
    loft([ring(0.78, 0.105, 0.135, -0.1), ring(0.96, 0.13, 0.155, -0.13), ring(1.12, 0.065, 0.075, -0.08)], (_e, s) =>
      s >= 1 ? trim : primary,
    ),
    box(0.12, 0.08, 0.05, primary, 0, 0.91, 0.125),
    box(0.03, 0.12, 0.06, trim, 0, 1.03, 0.1),
  );
  for (const s of [-1, 1]) {
    lights.push(paint(new THREE.BoxGeometry(0.055, 0.014, 0.02).translate(s * 0.042, 0.975, 0.15), spec.glow, 6));
  }
  // Torso: plated chest with a red keel, dark waist, plated hips
  body.push(
    frustum({ hw0: 0.18, z0: 0.12, z1: -0.11, y0: 0.14, hw1: 0.3, z2: 0.19, z3: -0.16, y1: 0.68 }, (e) => (e === 0 ? primary : under)),
    box(0.05, 0.4, 0.03, trim, 0, 0.36, 0.17),
    frustum({ hw0: 0.17, z0: 0.11, z1: -0.1, y0: -0.06, hw1: 0.16, z2: 0.11, z3: -0.1, y1: 0.16 }, under),
    frustum({ hw0: 0.15, z0: 0.1, z1: -0.1, y0: -0.16, hw1: 0.2, z2: 0.13, z3: -0.12, y1: -0.04 }, primary),
  );
  // Chest light: a trapezoid, not a round reactor
  const chest = new THREE.Shape();
  chest.moveTo(-0.09, 0.05);
  chest.lineTo(0.09, 0.05);
  chest.lineTo(0.05, -0.05);
  chest.lineTo(-0.05, -0.05);
  chest.closePath();
  lights.push(paint(new THREE.ShapeGeometry(chest).translate(0, 0.5, 0.2), spec.glow, 8));

  // Shoulders (red caps), arms, legs
  for (const s of [-1, 1]) {
    body.push(
      box(0.2, 0.17, 0.23, primary, s * 0.32, 0.62, 0),
      box(0.21, 0.05, 0.24, trim, s * 0.32, 0.72, 0),
      box(0.11, 0.52, 0.12, under, s * 0.35, 0.26, 0.04),
      box(0.12, 0.3, 0.13, primary, s * 0.35, 0.12, 0.045),
      box(0.1, 0.12, 0.1, primary, s * 0.35, -0.04, 0.06),
      box(0.15, 0.46, 0.17, primary, s * 0.14, -0.38, 0),
      box(0.13, 0.48, 0.17, under, s * 0.14, -0.84, 0.02),
      box(0.14, 0.32, 0.175, primary, s * 0.14, -0.78, 0.025),
      box(0.145, 0.04, 0.18, trim, s * 0.14, -0.6, 0.025),
    );
    jets.push(
      paint(new THREE.CircleGeometry(0.042, 8).rotateX(Math.PI / 2).translate(s * 0.35, -0.105, 0.06), spec.glow, 6),
      paint(new THREE.CircleGeometry(0.062, 8).rotateX(Math.PI / 2).translate(s * 0.14, -1.09, 0), new THREE.Color(1.0, 0.85, 0.6), 7),
    );
  }
  const built = { body: merge(body), lights: merge(lights), jets: merge(jets) };
  geoBySpec.set(spec.callsign, built);
  return built;
}

let podGeoCache: { body: THREE.BufferGeometry; glow: THREE.BufferGeometry } | null = null;
function hotSwapPodGeometry() {
  if (podGeoCache) return podGeoCache;
  const ring = (z: number, r: number): V3[] =>
    Array.from({ length: 8 }, (_, i) => {
      const a = (i / 8) * Math.PI * 2;
      return [Math.cos(a) * r, Math.sin(a) * r, z] as V3;
    });
  const body = merge([
    loft(
      [ring(1.4, 0.12), ring(0.9, 0.48), ring(-0.9, 0.52), ring(-1.35, 0.34)],
      (_e, s) => (s === 0 ? 0xd8a842 : s === 1 ? 0x9b1818 : 0x262b33),
    ),
    box(1.3, 0.08, 0.55, 0xd8a842, 0, 0, -0.7),
    box(0.08, 1.3, 0.55, 0xd8a842, 0, 0, -0.7),
  ]);
  const glow = merge([
    paint(new THREE.TorusGeometry(0.51, 0.045, 6, 16).translate(0, 0, 0.25), new THREE.Color(0.55, 0.92, 1.0), 8),
    paint(new THREE.ConeGeometry(0.32, 1.4, 10).rotateX(-Math.PI / 2).translate(0, 0, -2.0), new THREE.Color(1.0, 0.72, 0.25), 9),
  ]);
  podGeoCache = { body, glow };
  return podGeoCache;
}

export interface WingmanBolt {
  p: THREE.Vector3;
  v: THREE.Vector3;
  life: number;
  target: Hostile | null;
}

/**
 * An Iron Legion unit's startup on the pad, in seconds from its own start
 * (each unit is staggered by {@link LEGION_STAGGER}): it stands dark, its eyes
 * and chest light flicker on, the boot jets spool and catch on the pad, it
 * climbs out in a slow hover, then pitches over and accelerates into flight.
 */
export const LEGION_STAGGER = 0.7;
export const LEGION_BOOT = 1.3;
export const LEGION_IGNITE = 0.9;
export const LEGION_LIFT = 1.7;
export const LEGION_TRANSITION = 1.5;
/** Hover climb rate at the end of the lift (m/s), and the speed the pitch-over reaches (m/s). */
const LIFT_CLIMB = 9;
const TRANSITION_SPEED = 150;
/** Prone flight: how far the body tips forward inside the heading wrapper (rad). */
const PRONE = 1.38;
/** Standing on the pad: the body's centre sits this far above the deck (the boot soles at -1.09). */
const STAND_H = 1.12;

export type LegionPhase = 'standby' | 'boot' | 'ignite' | 'liftoff' | 'transition' | 'flight';

export class WingmanSuit {
  readonly mesh = new THREE.Group();
  readonly pos = new THREE.Vector3();
  readonly vel = new THREE.Vector3();
  readonly callsign: string;
  life = HOUSE_PARTY_DURATION;
  returning = false;
  done = false;
  target: Hostile | null = null;
  /** Seconds since deploy; the startup runs off this, after this unit's stagger. */
  age = 0;
  private fireT = 0.6;
  private missileT = 2.5;
  private retargetT = 0;
  private trailT = 0;
  private jetT = 0;
  private lastPhase: LegionPhase = 'standby';
  private readonly startDelay: number;
  private readonly pad = new THREE.Vector3();
  /** Which way it faces on the pad and pitches over toward (flat, unit). */
  private readonly heading = new THREE.Vector3(0, 0, 1);
  private readonly orbitSide: number;
  private readonly orbitPhase: number;
  private readonly body = new THREE.Group();
  private readonly bodyMat: THREE.MeshStandardMaterial;
  private readonly lightsMat = glowMaterial();
  private readonly jetsMat = glowMaterial();
  private readonly plumeMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(1.0, 0.72, 0.42).multiplyScalar(3),
    transparent: true,
    opacity: 0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    toneMapped: false,
  });
  private readonly plume: THREE.Mesh;
  private readonly _v = new THREE.Vector3();
  private readonly _w = new THREE.Vector3();
  private readonly _m = new THREE.Matrix4();
  private readonly _q = new THREE.Quaternion();
  private readonly _foot = new THREE.Vector3();
  private readonly _down = new THREE.Vector3();

  constructor(
    readonly index: number,
    spawnPos: THREE.Vector3,
    hazeUniforms?: Record<string, THREE.IUniform>,
  ) {
    const spec = WINGMAN_SPECS[index % WINGMAN_SPECS.length];
    this.callsign = spec.callsign;
    this.orbitSide = index % 2 === 0 ? 1 : -1;
    this.orbitPhase = index * Math.PI;
    this.startDelay = index * LEGION_STAGGER;
    const g = wingmanGeometry(spec);
    this.bodyMat = new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.78, roughness: 0.24 });
    this.lightsMat.emissiveIntensity = 0;
    this.jetsMat.emissiveIntensity = 0;
    this.plume = new THREE.Mesh(bootPlumeGeometry(), this.plumeMat);
    this.plume.position.y = -1.1;
    this.plume.visible = false;
    this.body.add(new THREE.Mesh(g.body, this.bodyMat), new THREE.Mesh(g.lights, this.lightsMat), new THREE.Mesh(g.jets, this.jetsMat), this.plume);
    this.mesh.add(this.body);
    if (hazeUniforms && Object.keys(hazeUniforms).length > 0) hazeAll(this.mesh, hazeUniforms);
    // Standing on the deck, powered down
    this.pad.copy(spawnPos);
    this.pad.y = spawnPos.y + STAND_H;
    this.pos.copy(this.pad);
    this.vel.set(0, 0, 0);
    this.orient();
  }

  /** Where it is in the startup (or 'flight' once it has flown off). */
  get phase(): LegionPhase {
    const t = this.age - this.startDelay;
    if (t < 0) return 'standby';
    if (t < LEGION_BOOT) return 'boot';
    if (t < LEGION_BOOT + LEGION_IGNITE) return 'ignite';
    if (t < LEGION_BOOT + LEGION_IGNITE + LEGION_LIFT) return 'liftoff';
    if (t < LEGION_BOOT + LEGION_IGNITE + LEGION_LIFT + LEGION_TRANSITION) return 'transition';
    return 'flight';
  }

  /** Airborne and free to fight. */
  get airborne(): boolean {
    return this.phase === 'flight';
  }

  update(
    dt: number,
    t: number,
    playerPos: THREE.Vector3,
    hostiles: readonly Hostile[],
    ground: SurfaceQuery,
    bolts: WingmanBolt[],
    missiles: Missiles,
    particles: Particles,
    events: EventBus,
  ): void {
    if (this.done) return;
    this.age += dt;
    const phase = this.phase;
    if (phase !== 'flight') {
      this.startup(dt, phase, playerPos, particles, events);
      return;
    }
    this.lightsMat.emissiveIntensity = 1;
    this.jetsMat.emissiveIntensity = 0.85;
    this.setPlume(0.8);
    this.life -= dt;
    if (this.life <= 0) this.returning = true;

    const homePos = this._w.set(PAD.x, PAD_Y + 12, PAD.y);
    if (this.returning) {
      const toHome = this._v.copy(homePos).sub(this.pos);
      const dist = toHome.length();
      if (dist < 28 || this.life < -10) {
        this.done = true;
        this.mesh.visible = false;
        return;
      }
      toHome.divideScalar(Math.max(dist, 1));
      const wantVel = toHome.multiplyScalar(220);
      this.vel.lerp(wantVel, 1 - Math.exp(-dt * 3));
      this.pos.addScaledVector(this.vel, dt);
      this.orient();
      this.emitTrail(dt, particles);
      return;
    }

    // Pick priority target: house-threat (bomber / sam / boss) first, else nearest alive hostile
    this.retargetT -= dt;
    if (!this.target || !this.target.alive || this.retargetT <= 0) {
      this.retargetT = RETARGET_INTERVAL;
      const keep = this.target?.alive ? this.target : null;
      const best = pickWingmanTarget(this.pos, playerPos, hostiles);
      if (!keep || !best || keep.hardened) this.target = best;
      else if (best !== keep && wingmanScore(this.pos, playerPos, best) < wingmanScore(this.pos, playerPos, keep) * RETARGET_MARGIN) {
        this.target = best;
      }
    }

    const desired = new THREE.Vector3();
    let targetSpeed = 195;
    if (this.target && this.target.alive) {
      const toT = this._v.copy(this.target.pos).sub(this.pos);
      const dist = Math.max(1, toT.length());
      const dirT = toT.clone().divideScalar(dist);
      // Orbit the target to strafe it from inside repulsor range
      const tang = new THREE.Vector3(-dirT.z * this.orbitSide, 0, dirT.x * this.orbitSide);
      const radial = THREE.MathUtils.clamp((dist - STRAFE_RADIUS) / 220, -0.7, 1.0);
      desired.copy(tang).multiplyScalar(0.75).addScaledVector(dirT, radial);
      desired.y = THREE.MathUtils.clamp((this.target.pos.y + 45 - this.pos.y) / 180, -0.5, 0.65);
      desired.normalize();
      targetSpeed = dist > 700 ? 290 : 195;

      // Draw agro: nearby drones react to the wingman's pressure
      if (dist < 420 && this.target.threatened < 0.8) {
        this.target.threatened = Math.max(this.target.threatened, 0.9);
      }

      // Fire twin repulsor bursts at target
      this.fireT -= dt;
      if (dist < FIRE_RANGE && this.fireT <= 0) {
        this.fireT = FIRE_INTERVAL + Math.random() * FIRE_JITTER;
        const lead = this.target.pos.clone().addScaledVector(this.target.vel, dist / BOLT_SPEED);
        const shotDir = lead.sub(this.pos).normalize();
        bolts.push({
          p: this.pos.clone().addScaledVector(shotDir, 1.6),
          v: shotDir.multiplyScalar(BOLT_SPEED),
          life: BOLT_LIFE,
          target: this.target,
        });
        particles.emit('flash', this.pos, this.vel, { scale: 0.14 });
        events.emit('repulsorFire', { at: this.pos, side: this.index % 2 === 0 ? 'L' : 'R' });
      }

      // Occasional wingman micro-rocket salvo
      this.missileT -= dt;
      if (dist > 250 && dist < 1600 && !this.target.noLock && this.missileT <= 0) {
        this.missileT = MISSILE_INTERVAL + Math.random() * 1.0;
        missiles.launch({
          team: 'player',
          from: this.pos.clone(),
          vel: this.vel.clone().addScaledVector(dirT, 35),
          target: this.target,
          coast: 0.15,
          caliber: 0.008,
          length: 0.16,
          damage: MISSILE_DAMAGE,
        });
        events.emit('missileLaunch', { at: this.pos });
      }
    } else {
      // Escort formation orbiting the player
      const ang = t * 0.65 + this.orbitPhase;
      const goal = new THREE.Vector3(
        playerPos.x + Math.cos(ang) * 95,
        Math.max(playerPos.y + 18, ground.surface(playerPos.x, playerPos.z) + 30),
        playerPos.z + Math.sin(ang) * 95,
      );
      desired.copy(goal).sub(this.pos);
      const d = desired.length();
      if (d > 1) desired.divideScalar(d);
      targetSpeed = THREE.MathUtils.clamp(d * 1.4, 70, 280);
    }

    // Terrain clearance
    const surf = Math.max(ground.surface(this.pos.x, this.pos.z), 0);
    if (this.pos.y < surf + 26) desired.y = Math.max(desired.y, 0.65);
    desired.normalize();

    const wantVel = desired.multiplyScalar(targetSpeed);
    this.vel.lerp(wantVel, 1 - Math.exp(-dt * 3.2));
    this.pos.addScaledVector(this.vel, dt);
    if (this.pos.y < surf + 12) {
      this.pos.y = surf + 12;
      if (this.vel.y < 10) this.vel.y = 10;
    }

    this.orient();
    this.emitTrail(dt, particles);
  }

  /** Standing, booting, lifting off, pitching over: everything before it is free to fight. */
  private startup(dt: number, phase: LegionPhase, playerPos: THREE.Vector3, particles: Particles, events: EventBus): void {
    const t = this.age - this.startDelay;
    if (phase !== this.lastPhase) {
      this.lastPhase = phase;
      if (phase === 'boot') {
        // Face the fight (the player), or straight off the pad if they're standing on it
        const flat = this._v.copy(playerPos).sub(this.pad).setY(0);
        if (flat.lengthSq() > 30 * 30) this.heading.copy(flat.normalize());
        else this.heading.set(this.orbitSide * 0.5, 0, 1).normalize();
        events.emit('legionBoot', { at: this.pos, value: this.index });
      } else if (phase === 'ignite') {
        events.emit('legionIgnite', { at: this.pos, value: this.index });
      } else if (phase === 'liftoff') {
        particles.burst('dust', this.footAt(0), 6, 9, new THREE.Vector3(0, 0.3, 0), 1, { scale: 0.45, life: 1.2 });
      }
    }

    let lean = 0;
    let thrust = 0;
    if (phase === 'standby') {
      this.lightsMat.emissiveIntensity = 0;
    } else if (phase === 'boot') {
      // Lights flicker, catch, then settle to full
      const p = t / LEGION_BOOT;
      const flick = p < 0.55 ? (Math.sin(t * 61 + this.index * 2.3) * Math.sin(t * 23) > 0.15 ? 1 : 0.12) : 1;
      this.lightsMat.emissiveIntensity = THREE.MathUtils.smoothstep(p, 0.1, 0.8) * flick;
    } else {
      this.lightsMat.emissiveIntensity = 1;
    }

    if (phase === 'ignite') {
      // Jets spool on the deck: sputter, then a steady burn, still standing
      const p = (t - LEGION_BOOT) / LEGION_IGNITE;
      const sputter = p < 0.45 ? 0.35 + 0.65 * Math.abs(Math.sin(t * 37 + this.index)) : 1;
      thrust = (0.25 + 0.55 * p) * sputter;
      this.pos.copy(this.pad);
      this.vel.set(0, 0, 0);
    } else if (phase === 'liftoff') {
      // A slow hover climb, a little wander that the stabilisers trim out
      const p = (t - LEGION_BOOT - LEGION_IGNITE) / LEGION_LIFT;
      thrust = 0.9 + 0.1 * p;
      const settle = (1 - p) * 1.6;
      this.vel.set(
        Math.sin(t * 3.1 + this.index) * settle,
        LIFT_CLIMB * THREE.MathUtils.smoothstep(p, 0, 0.6),
        Math.cos(t * 2.7 + this.index * 1.7) * settle,
      );
      this.pos.addScaledVector(this.vel, dt);
      lean = 0.06 * p;
    } else if (phase === 'transition') {
      // Pitch over and go: the climb carries on while the speed builds along the heading
      const p = (t - LEGION_BOOT - LEGION_IGNITE - LEGION_LIFT) / LEGION_TRANSITION;
      const ease = p * p * (3 - 2 * p);
      thrust = 1;
      this.vel.copy(this.heading).multiplyScalar(TRANSITION_SPEED * ease);
      this.vel.y = THREE.MathUtils.lerp(LIFT_CLIMB, 22, ease);
      this.pos.addScaledVector(this.vel, dt);
      lean = THREE.MathUtils.lerp(0.06, PRONE, ease);
    }
    this.jetsMat.emissiveIntensity = thrust;
    this.setPlume(thrust);
    this.body.rotation.x = lean;
    this.orientHeading();
    this.emitJets(dt, thrust, particles);
  }

  /** The exhaust flames: longer and brighter with thrust, with a fast flicker. */
  private setPlume(thrust: number): void {
    this.plume.visible = thrust > 0.05;
    if (!this.plume.visible) return;
    const flick = 0.85 + 0.15 * Math.sin(this.age * 83 + this.index * 3.1) * Math.sin(this.age * 47);
    this.plume.scale.set(0.6 + 0.4 * thrust, Math.max(0.05, thrust * flick), 0.6 + 0.4 * thrust);
    this.plumeMat.opacity = Math.min(1, 0.35 + 0.65 * thrust);
  }

  /** World position of a boot sole (side -1 / 1; 0 for between them). */
  private footAt(side: number): THREE.Vector3 {
    return this._foot.set(side * 0.14, -1.12, 0).applyEuler(this.body.rotation).applyQuaternion(this.mesh.quaternion).add(this.pos);
  }

  /** Boot exhaust while it lifts off: a hot core and a plume pushed out along the boot axis. */
  private emitJets(dt: number, thrust: number, particles: Particles): void {
    if (thrust <= 0.05) return;
    this.jetT += dt;
    const down = this._down.set(0, -1, 0).applyEuler(this.body.rotation).applyQuaternion(this.mesh.quaternion).multiplyScalar(14 * thrust);
    const onDeck = this.pos.y - this.pad.y < 3;
    while (this.jetT >= 0.03) {
      this.jetT -= 0.03;
      for (const s of [-1, 1]) {
        const at = this.footAt(s);
        particles.emit('plasma', at, down, { scale: 0.35 * thrust, life: 0.14 });
        particles.emit('fire', at, down, { scale: 0.22 * thrust, life: 0.18 });
      }
      if (onDeck && Math.random() < 0.12) particles.emit('dust', this.footAt(0), undefined, { scale: 0.35, life: 0.7 });
    }
  }

  /** Upright on the heading (the startup): the body's lean does the pitching. */
  private orientHeading(): void {
    this._m.lookAt(new THREE.Vector3(), this.heading, new THREE.Vector3(0, 1, 0));
    this._q.setFromRotationMatrix(this._m);
    this._q.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI));
    this.mesh.position.copy(this.pos);
    this.mesh.quaternion.copy(this._q);
  }

  private orient(): void {
    if (this.phase !== 'flight') {
      this.orientHeading();
      return;
    }
    this.body.rotation.x = PRONE;
    const dir = this._v.copy(this.vel);
    if (dir.lengthSq() < 1) dir.set(0, 0, 1);
    else dir.normalize();
    this._m.lookAt(new THREE.Vector3(), dir, new THREE.Vector3(0, 1, 0));
    this._q.setFromRotationMatrix(this._m);
    this._q.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI));
    this.mesh.position.copy(this.pos);
    this.mesh.quaternion.copy(this._q);
  }

  private emitTrail(dt: number, particles: Particles): void {
    this.trailT += dt;
    while (this.trailT >= 0.045) {
      this.trailT -= 0.045;
      particles.emit('trail', this.pos, undefined, { scale: 0.45, life: 0.6 });
    }
  }

  dispose(): void {
    this.bodyMat.dispose();
    this.lightsMat.dispose();
    this.jetsMat.dispose();
    this.plumeMat.dispose();
  }
}

/**
 * How much a wingman wants `h` (lower is better): close to the wingman and the
 * player, house threats first, anything on the player's tail next. A target
 * its bolts would barely scratch (a shielded core, an armed hull) comes last.
 */
function wingmanScore(pos: THREE.Vector3, playerPos: THREE.Vector3, h: Hostile): number {
  const d = pos.distanceTo(h.pos);
  const dp = playerPos.distanceTo(h.pos);
  const priorityBias =
    h.kind === 'bomber' ? 0.35 : h.kind === 'sam' ? 0.55 : h.kind === 'boss' || h.kind === 'tank' ? 0.6 : h.kind === 'hammer' ? 0.65 : 1.0;
  const peel = dp < PEEL_RANGE ? 0.5 : 1;
  const hardened = h.hardened ? 20 : 1;
  return (d * 0.6 + dp * 0.4) * priorityBias * peel * hardened;
}

function pickWingmanTarget(pos: THREE.Vector3, playerPos: THREE.Vector3, hostiles: readonly Hostile[]): Hostile | null {
  let best: Hostile | null = null;
  let bestScore = Infinity;
  for (const h of hostiles) {
    if (!h.alive) continue;
    const score = wingmanScore(pos, playerPos, h);
    if (score < bestScore) {
      bestScore = score;
      best = h;
    }
  }
  return best;
}

export interface HotSwapState {
  active: boolean;
  podPos: THREE.Vector3;
  podVel: THREE.Vector3;
  distance: number;
  inCatchRange: boolean;
  timeLeft: number;
}

export class HousePartyManager {
  readonly group = new THREE.Group();
  readonly wingmen: WingmanSuit[] = [];
  readonly bolts: WingmanBolt[] = [];

  /** Cooldown before House Party wingmen can be called again (s). */
  cooldown = 0;
  /** Whether emergency Mid-Air Hot-Swap is armed for this run. */
  hotSwapAvailable = true;
  /** Active Mid-Air Hot-Swap rescue sequence state. */
  hotSwapActive = false;
  hotSwapTimer = 0;
  readonly podPos = new THREE.Vector3();
  readonly podVel = new THREE.Vector3();
  private readonly podMesh = new THREE.Group();
  private podTrailT = 0;
  private wavesSinceSwap = 0;
  private readonly _v = new THREE.Vector3();
  private readonly _m = new THREE.Matrix4();
  private readonly _q = new THREE.Quaternion();
  private readonly _prev = new THREE.Vector3();
  private readonly _dir = new THREE.Vector3();
  private readonly _s = new THREE.Vector3();
  private readonly _c = new THREE.Vector3();

  constructor(private readonly hazeUniforms?: Record<string, THREE.IUniform>) {
    this.group.name = 'house-party';
    const pg = hotSwapPodGeometry();
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.68, roughness: 0.32 });
    this.podMesh.add(new THREE.Mesh(pg.body, mat), new THREE.Mesh(pg.glow, wingmanGlowMat()));
    this.podMesh.visible = false;
    if (hazeUniforms && Object.keys(hazeUniforms).length > 0) hazeAll(this.podMesh, hazeUniforms);
    this.group.add(this.podMesh);
  }

  get activeCount(): number {
    return this.wingmen.filter((w) => !w.done && !w.returning).length;
  }

  get maxRemaining(): number {
    let m = 0;
    for (const w of this.wingmen) if (!w.done && !w.returning) m = Math.max(m, w.life);
    return m;
  }

  get ready(): boolean {
    return this.cooldown <= 0 && this.activeCount === 0;
  }

  /** Wake 1 (or 2) Iron Legion units on the Malibu pad; each runs its startup, then flies off to fight. */
  deploy(count: 1 | 2, events: EventBus): boolean {
    if (!this.ready) return false;
    this.cooldown = HOUSE_PARTY_COOLDOWN;
    for (let i = 0; i < count; i++) {
      const offsetX = count === 2 ? (i === 0 ? -5.5 : 5.5) : 0;
      const w = new WingmanSuit(i, new THREE.Vector3(PAD.x + offsetX, PAD_Y, PAD.y), this.hazeUniforms);
      this.wingmen.push(w);
      this.group.add(w.mesh);
    }
    events.emit('housePartyLaunch', { at: new THREE.Vector3(PAD.x, PAD_Y + 4, PAD.y), value: count });
    events.emit('jarvis', {
      text:
        count === 2
          ? 'House Party Protocol, sir. Waking two Iron Legion units on the pad.'
          : 'House Party Protocol, sir. Waking an Iron Legion unit on the pad.',
    });
    return true;
  }

  /**
   * Attempt to trigger an emergency Mid-Air Hot-Swap when armor hits 0 with 0 reserves.
   * Returns true if Hot-Swap took over (preventing immediate suit loss).
   */
  tryStartHotSwap(
    model: FlightModel,
    ground: SurfaceQuery,
    particles: Particles,
    events: EventBus,
  ): boolean {
    if (!this.hotSwapAvailable || this.hotSwapActive) return false;
    this.hotSwapAvailable = false;
    this.hotSwapActive = true;
    this.hotSwapTimer = HOT_SWAP_FALL_TIME;
    this.wavesSinceSwap = 0;

    // If shot down very close to the ground/sea, fire emergency ejection kick so there's room for the mid-air catch!
    const surf = Math.max(ground.surface(model.pos.x, model.pos.z), 0);
    if (model.pos.y - surf < HOT_SWAP_MIN_ALT) {
      model.vel.y = Math.max(model.vel.y, 48);
      model.pos.y = Math.max(model.pos.y, surf + 28);
    }

    // Launch the spare suit pod from Malibu (or clamped within 1.4 km so intercept completes inside the fall window)
    const pad = new THREE.Vector3(PAD.x, PAD_Y + 8, PAD.y);
    const toPlayer = this._v.copy(model.pos).sub(pad);
    const dist = toPlayer.length();
    if (dist > 1350) {
      this.podPos.copy(model.pos).addScaledVector(toPlayer.normalize(), -1350);
      this.podPos.y = Math.max(this.podPos.y, Math.max(ground.surface(this.podPos.x, this.podPos.z), 0) + 120);
    } else {
      this.podPos.copy(pad);
    }
    this.podVel.copy(model.pos).sub(this.podPos).normalize().multiplyScalar(HOT_SWAP_POD_SPEED);
    this.podMesh.position.copy(this.podPos);
    this.podMesh.visible = true;
    particles.burst('spark', this.podPos, 16, 14, new THREE.Vector3(0, 1, 0), 1);

    events.emit('hotSwapLaunch', { at: this.podPos });
    events.emit('jarvis', {
      text: 'Reserves exhausted — launching emergency Mark chassis! Steer into the pod or press P to hot-swap mid-air, sir!',
    });
    return true;
  }

  /** Step wingmen, their bolts, and an active Hot-Swap pod. Returns 'caught' | 'missed' | null for Hot-Swap. */
  update(
    dt: number,
    t: number,
    model: FlightModel,
    hostiles: readonly Hostile[],
    ground: SurfaceQuery,
    missiles: Missiles,
    particles: Particles,
    streaks: Streaks,
    explosions: Explosions,
    events: EventBus,
    catchPressed: boolean,
    onKill: (h: Hostile) => void,
  ): 'caught' | 'missed' | null {
    if (this.cooldown > 0 && this.activeCount === 0) {
      this.cooldown = Math.max(0, this.cooldown - dt);
    }

    let anyReturningNow = false;
    for (let i = this.wingmen.length - 1; i >= 0; i--) {
      const w = this.wingmen[i];
      const wasReturning = w.returning;
      w.update(dt, t, model.pos, hostiles, ground, this.bolts, missiles, particles, events);
      if (!wasReturning && w.returning) anyReturningNow = true;
      if (w.done) {
        this.group.remove(w.mesh);
        w.dispose();
        this.wingmen.splice(i, 1);
      }
    }
    if (anyReturningNow && this.activeCount === 0) {
      events.emit('jarvis', { text: 'Iron Legion returning to the Malibu bay, sir.' });
    }

    // Update wingman repulsor bolts: they bend onto their target and are swept
    // as segments, so a fast bolt can't step through a drone between frames
    for (let i = this.bolts.length - 1; i >= 0; i--) {
      const b = this.bolts[i];
      const prev = this._prev.copy(b.p);
      const tgt = b.target?.alive ? b.target : null;
      if (tgt) {
        // Steer for where the target will be when the bolt gets there, not where it is
        const speed = b.v.length();
        const tgo = b.p.distanceTo(tgt.pos) / Math.max(speed, 1);
        const want = this._dir.copy(tgt.pos).addScaledVector(tgt.vel, tgo).sub(b.p);
        if (want.lengthSq() > 1e-6 && speed > 1e-3) {
          want.normalize();
          b.v.divideScalar(speed).lerp(want, 1 - Math.exp(-dt * BOLT_HOMING)).normalize().multiplyScalar(speed);
        }
      }
      b.p.addScaledVector(b.v, dt);
      b.life -= dt;
      let hit = false;
      // A bolt sent for one piece of a ship flies past the rest of it
      const whole = tgt?.whole;
      for (const h of hostiles) {
        if (!h.alive || (whole && h.whole === whole && h !== tgt)) continue;
        if (segmentToCore(h, prev, b.p, this._s, this._c) < (h.radius + BOLT_PAD) ** 2) {
          const at = this._s;
          const killed = h.damage(WINGMAN_BOLT_DAMAGE, at, 'repulsor');
          particles.burst('spark', at, 10, 12, undefined, 0.9);
          if (killed) onKill(h);
          hit = true;
          break;
        }
      }
      if (!hit && b.life > 0) {
        streaks.add(prev, b.p, 3.2, 6.5, 11, 0.95, 0.14, 0.28);
      } else {
        this.bolts.splice(i, 1);
      }
    }

    // Update active Mid-Air Hot-Swap pod
    if (!this.hotSwapActive) return null;
    this.hotSwapTimer -= dt;
    // Lead player's falling trajectory smoothly
    const dist = this.podPos.distanceTo(model.pos);
    const tgo = Math.min(1.0, dist / HOT_SWAP_POD_SPEED);
    const intercept = this._v.copy(model.pos).addScaledVector(model.vel, tgo * 0.65);
    const dir = intercept.sub(this.podPos);
    const len = dir.length();
    if (len > 1e-3) dir.divideScalar(len);
    const speed = dist < 120 ? Math.max(220, model.vel.length() + 140) : HOT_SWAP_POD_SPEED;
    this.podVel.copy(dir).multiplyScalar(speed);
    this.podPos.addScaledVector(this.podVel, dt);
    this.podMesh.position.copy(this.podPos);
    if (len > 1e-3) {
      this._m.lookAt(new THREE.Vector3(), dir, new THREE.Vector3(0, 1, 0));
      this._q.setFromRotationMatrix(this._m);
      this._q.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI));
      this.podMesh.quaternion.copy(this._q);
    }

    // Bright pod beacon trail
    this.podTrailT += dt;
    while (this.podTrailT >= 0.025) {
      this.podTrailT -= 0.025;
      particles.emit('plasma', this.podPos, undefined, { scale: 0.75, life: 0.45 });
      particles.emit('fire', this.podPos, undefined, { scale: 0.55, life: 0.3 });
    }

    const curDist = this.podPos.distanceTo(model.pos);
    const caught = curDist <= HOT_SWAP_AUTO_R || (catchPressed && curDist <= HOT_SWAP_CATCH_R);
    if (caught) {
      this.hotSwapActive = false;
      this.podMesh.visible = false;
      particles.burst('plasma', model.pos, 26, 20, undefined, 1.1, { scale: 1.2 });
      particles.burst('spark', model.pos, 24, 18, undefined, 1.0);
      explosions.muzzle(model.pos, new THREE.Vector3(0, 1, 0), 1.4);
      // Arrest vertical fall velocity so the pilot resumes clean flight immediately
      model.vel.y = Math.max(model.vel.y * 0.25, 16);
      events.emit('hotSwapCatch', { at: model.pos });
      events.emit('jarvis', { text: 'Mid-air suit transfer complete. Full armour online — try not to scratch this one, sir.' });
      return 'caught';
    }

    // Fail if the pilot hits the ground/sea or timer expires before docking
    const surf = ground.surface(model.pos.x, model.pos.z);
    if (this.hotSwapTimer <= 0 || model.pos.y <= surf + 2.2) {
      this.hotSwapActive = false;
      this.podMesh.visible = false;
      return 'missed';
    }

    // Apply light gravity hint only if needed (FlightModel already integrates fall gravity while down)
    void GRAVITY;
    return null;
  }

  /** Re-arm emergency Hot-Swap every 3 cleared waves. */
  onWaveClear(): void {
    if (!this.hotSwapAvailable) {
      this.wavesSinceSwap++;
      if (this.wavesSinceSwap >= 3) {
        this.hotSwapAvailable = true;
        this.wavesSinceSwap = 0;
      }
    }
  }

  /** Live telemetry snapshot for HUD rendering. */
  hotSwapTelemetry(playerPos: THREE.Vector3): HotSwapState | null {
    if (!this.hotSwapActive) return null;
    const distance = this.podPos.distanceTo(playerPos);
    return {
      active: true,
      podPos: this.podPos,
      podVel: this.podVel,
      distance,
      inCatchRange: distance <= HOT_SWAP_CATCH_R,
      timeLeft: Math.max(0, this.hotSwapTimer),
    };
  }

  reset(): void {
    for (const w of this.wingmen) {
      this.group.remove(w.mesh);
      w.dispose();
    }
    this.wingmen.length = 0;
    this.bolts.length = 0;
    this.cooldown = 0;
    this.hotSwapAvailable = true;
    this.hotSwapActive = false;
    this.hotSwapTimer = 0;
    this.wavesSinceSwap = 0;
    this.podMesh.visible = false;
  }
}
