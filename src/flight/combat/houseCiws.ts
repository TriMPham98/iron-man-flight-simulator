import * as THREE from 'three';
import type { Particles } from '../fx/particles';
import type { Streaks } from '../fx/streaks';
import type { EventBus } from '../sim/events';
import { HOME_HEIGHT, type Heightfield } from '../world/heightfield';
import { structureTop, TOWERS } from '../world/house';
import { FRAME_YAW, toWorld } from '../world/houseCliff';
import { segmentToCore } from './hitShape';
import { box, chamfer, cyl, glowMaterial, merge, paint, slats } from './modelKit';
import { hazeAll } from '../render/haze';
import type { Hostile } from './types';

/**
 * Malibu Automated CIWS Perimeter Battery (House Defences Capstone L3 / L5).
 *
 * Phalanx-pattern close-in weapon systems built into the house's roofs:
 *  - Tier 0 (L0–L2): not fitted.
 *  - Tier 1 (L3–L4): 1 mount in the east rooftop drum, 650 m range.
 *  - Tier 2 (L5): a second mount in the west drum (the pair covers the whole
 *    house, as a warship carries two), cyan perimeter rings, 900 m range,
 *    faster slew and a higher rate of fire.
 *
 * Each mount sits in a silo under a roof hatch while the sky is clear. When
 * something hostile comes inside 6 km it goes to battle stations in stages:
 * amber beacons strobe and the seals vent, the doors run back on their
 * rails, the gun climbs out of the pit on its elevator and locks, then the
 * head runs a slew check and the search antenna spins up (≈5 s, the second
 * mount a beat behind the first). Fire control then cues the head onto the
 * nearest threat. It slews with real rate and acceleration limits,
 * leads the target (time of flight and drop), spins the six-barrel rotor up
 * before the first round, and fires bursts of ballistic 20 mm rounds — every
 * third a tracer — that have to physically reach the target. Bursts are cut
 * for a kill assessment, then it re-engages or switches. Idle a while, it
 * stows again.
 *
 * Performance: every part is one InstancedMesh shared by all mounts (ten
 * draws for the whole battery), rounds live in a fixed pool, target search
 * runs at 5 Hz, and the fine parts drop out with distance.
 */

export const CIWS_L3_RANGE = 650;
export const CIWS_L5_RANGE = 900;

/** The whole mount (hatch, doors, gun) is built at this scale so its rails fit inside a drum's top. */
export const MOUNT_SCALE = 0.75;

/** Muzzle velocity (m/s), gravity, round life (s). */
const ROUND_SPEED = 1100;
const G = 9.81;
const ROUND_LIFE = 1.7;
/** Rounds per second per mount (simulated; a real Phalanx is 75/s). */
const RATE = [0, 55, 75] as const;
const DAMAGE = [0, 2.6, 3.4] as const;
/** Proximity-fuzed rounds: how far off the skin a pass still bursts (m), and the share of a direct hit it does. */
const FUZE = [0, 3, 4] as const;
const PROX_SHARE = 0.6;
/** Cone of fire (rad, 1σ-ish half-width). */
const DISPERSION = [0, 0.0026, 0.0018] as const;
/** Slew limits (rad/s) and slew acceleration (rad/s²). */
const SLEW_YAW = [0, 2.0, 2.6] as const;
const SLEW_PITCH = [0, 1.6, 2.1] as const;
const SLEW_ACCEL = 9;
/** Servo stiffness near the aim point (1/s). */
const SERVO_GAIN = 40;
/** Gun elevation limits (rad). */
const ELEV_MIN = -0.3;
const ELEV_MAX = 1.42;
/** Barrel spin-up (s) and visual rotor speed at full spin (rad/s). */
const SPIN_UP = 0.35;
const ROTOR_SPEED = 60;
/** Longest burst (s) before a kill assessment pause (s). */
const BURST_MAX = 1.6;
const ASSESS = 0.3;
/**
 * The deploy sequence (s): beacons and venting, then the doors, then the
 * climb, then the slew check. Stowing runs it backwards, faster.
 */
const DOORS_AT = 0.8;
const DOORS_OPEN = 2.0;
const RISE_DONE = 4.6;
const CHECK_DONE = 5.8;
const STOW_RATE = 1.6;
/** The second mount starts this far behind the first (s). */
const STAGGER = 0.7;
/** Elevator stroke (m): the whole gun sits below the pit opening when down. */
const STROKE = 4.9;
/**
 * Barrel elevation while in the silo and riding the lift (rad): at 45° the
 * gun's plan is smallest (barrels forward and dome back both inside ±1.8 m),
 * so it clears the opening.
 */
const PARK_ELEV = Math.PI / 4;
/** Half the silo opening (m): the parked gun's plan (±1.25 × ±1.77) plus clearance. */
const OPEN_HALF = 2.0;
/** The top of the gun (antenna) above the lift origin (m). */
const GUN_TOP = 4.8;
const STOW_AFTER = 9;
/** How far any part of a mount can reach from its site (m): doors on their rails, the stroke below, barrels at any angle. */
const SITE_REACH = 7 * MOUNT_SCALE;
/** Fire control watches out this far (m) to go to battle stations and cue. */
const ALERT_RANGE = 6000;
/** Target search period (s). */
const SEARCH_PERIOD = 0.2;
/** Fine parts (barrel rotor, antenna) drop out past this (m); the whole battery past the second. */
const DETAIL_RANGE = 1600;
const DRAW_RANGE = 5000;
const POOL = 640;

/** Mount sites in the house frame (x along the cliff, z out to sea): the rooftop drums, east then west. */
const SITES: ReadonlyArray<readonly [number, number]> = TOWERS.map((t) => [t.x, t.z] as const);

// ── Geometry (built once) ──

/** Heights in each part's own frame. */
const PED_H = 1.15; // pedestal top (yaw bearing) above the lift origin
const PIVOT_Y = 1.35; // trunnion axis above the yaw bearing
const GUN_Y = -0.12; // barrel axis below the trunnions
const MUZZLE_Z = 2.25;
const DOME_TOP = 1.92;

const WHITE = 0xe9ecef;
const GREY = 0xb6bcc4;
const STEEL = 0x5b636d;
const DARK = 0x23272d;
const BLACK = 0x121417;

interface Geos {
  frame: THREE.BufferGeometry;
  door: THREE.BufferGeometry;
  lift: THREE.BufferGeometry;
  yaw: THREE.BufferGeometry;
  pitch: THREE.BufferGeometry;
  rotor: THREE.BufferGeometry;
  antenna: THREE.BufferGeometry;
  ring: THREE.BufferGeometry;
  lamp: THREE.BufferGeometry;
  beacon: THREE.BufferGeometry;
}

let geos: Geos | null = null;
function buildGeos(): Geos {
  if (geos) return geos;
  // Hatch coaming: a raised steel frame round the silo opening
  const H = OPEN_HALF;
  const frame = merge([
    box(2 * H + 0.4, 0.14, 0.2, STEEL, 0, 0.07, H + 0.1),
    box(2 * H + 0.4, 0.14, 0.2, STEEL, 0, 0.07, -H - 0.1),
    box(0.2, 0.14, 2 * H, STEEL, H + 0.1, 0.07, 0),
    box(0.2, 0.14, 2 * H, STEEL, -H - 0.1, 0.07, 0),
    // Door rails outside the coaming, long enough to carry the open doors, standing on the roof
    box(4 * H + 0.4, 0.19, 0.12, DARK, 0, 0.095, H + 0.3),
    box(4 * H + 0.4, 0.19, 0.12, DARK, 0, 0.095, -H - 0.3),
    // The silo opening: a dark pit face just above the roof. It hides the
    // gun until it climbs through, so it reads as rising out of the house
    box(2 * H, 0.06, 2 * H, 0x08090a, 0, 0.03, 0),
  ]);
  // One door leaf (slides along x): a ribbed plate riding the rails, its leading edge sealed
  const door = merge([
    box(H, 0.1, 2 * H + 0.8, GREY, H / 2, 0.24, 0),
    ...slats(5, H - 0.2, 0.03, 0.08, (2 * H) / 5, STEEL, H / 2, 0.305, 0, 'z'),
    box(0.06, 0.13, 2 * H + 0.76, DARK, 0.03, 0.24, 0),
  ]);
  // Amber beacons on two corners of the coaming: they strobe while the mount moves
  const beacon = merge([
    cyl(0.09, 0.09, 0.16, 8, new THREE.Color(1.0, 0.55, 0.1), 'y', H + 0.1, 0.22, H + 0.1, 7),
    cyl(0.09, 0.09, 0.16, 8, new THREE.Color(1.0, 0.55, 0.1), 'y', -H - 0.1, 0.22, -H - 0.1, 7),
  ]);
  // Elevator: the pedestal with its bolted flange and service hatch
  const lift: THREE.BufferGeometry[] = [
    cyl(1.25, 1.25, 0.18, 20, STEEL, 'y', 0, 0.09, 0),
    cyl(0.98, 0.9, PED_H - 0.18, 16, WHITE, 'y', 0, 0.18 + (PED_H - 0.18) / 2, 0),
    cyl(1.02, 1.02, 0.07, 20, DARK, 'y', 0, PED_H - 0.085, 0),
    box(0.5, 0.42, 0.05, GREY, 0, 0.6, 0.965),
  ];
  for (let k = 0; k < 12; k++) {
    const a = (k / 12) * Math.PI * 2;
    lift.push(cyl(0.045, 0.045, 0.06, 6, DARK, 'y', Math.cos(a) * 1.12, 0.21, Math.sin(a) * 1.12));
  }
  // Yaw: turntable, trunnion arms, the electronics cabinet behind
  const yaw = merge([
    cyl(1.05, 1.08, 0.26, 20, WHITE, 'y', 0, 0.13, 0),
    cyl(1.09, 1.09, 0.05, 20, DARK, 'y', 0, 0.27, 0),
    chamfer(0.22, 1.3, 0.9, 0.05, WHITE, 0.8, 0.82, 0.0),
    chamfer(0.22, 1.3, 0.9, 0.05, WHITE, -0.8, 0.82, 0.0),
    cyl(0.16, 0.16, 0.12, 12, DARK, 'x', 0.95, PIVOT_Y, 0),
    cyl(0.16, 0.16, 0.12, 12, DARK, 'x', -0.95, PIVOT_Y, 0),
    chamfer(1.3, 0.5, 0.5, 0.06, WHITE, 0, 0.5, -1.35),
    ...slats(3, 0.9, 0.04, 0.03, 0.12, STEEL, 0, 0.47, -1.61, 'y'),
    box(0.3, 0.1, 0.03, DARK, 0.35, 0.64, -1.62),
  ]);
  // Elevating mass: the radome (search radar above, track radar below), the
  // linkless magazine drum, the gun housing and the barrel cradle
  const pitch: THREE.BufferGeometry[] = [
    cyl(0.64, 0.64, 1.05, 22, WHITE, 'y', 0, 0.78, -0.25),
    paint(new THREE.SphereGeometry(0.64, 22, 9, 0, Math.PI * 2, 0, Math.PI / 2).translate(0, 1.3, -0.25), WHITE),
    cyl(0.655, 0.655, 0.05, 22, GREY, 'y', 0, 0.95, -0.25),
    cyl(0.66, 0.62, 0.1, 22, DARK, 'y', 0, 0.22, -0.25),
    // Track radar window on the radome's face
    cyl(0.34, 0.34, 0.1, 16, GREY, 'z', 0, 0.62, 0.35),
    cyl(0.28, 0.28, 0.06, 16, 0x2f3540, 'z', 0, 0.62, 0.41),
    // Magazine drum (axis along the gun) with stiffening rings
    cyl(0.4, 0.4, 1.0, 18, GREY, 'z', 0, -0.3, -0.35),
    cyl(0.42, 0.42, 0.06, 18, STEEL, 'z', 0, -0.3, 0.08),
    cyl(0.42, 0.42, 0.06, 18, STEEL, 'z', 0, -0.3, -0.35),
    cyl(0.42, 0.42, 0.06, 18, STEEL, 'z', 0, -0.3, -0.8),
    cyl(0.4, 0.3, 0.1, 18, STEEL, 'z', 0, -0.3, -0.9),
    // Feed chute up to the gun, gun housing and drive motor
    box(0.2, 0.3, 0.3, DARK, 0.18, -0.12, 0.38),
    chamfer(0.5, 0.42, 0.62, 0.06, STEEL, 0, GUN_Y, 0.42),
    cyl(0.12, 0.12, 0.3, 10, DARK, 'x', 0.32, GUN_Y + 0.1, 0.35),
    // Barrel cradle out front
    cyl(0.2, 0.2, 0.12, 14, STEEL, 'z', 0, GUN_Y, 0.8),
  ];
  // Rotor: six barrels round the axis, mid clamp and muzzle restraint
  const rotor: THREE.BufferGeometry[] = [
    cyl(0.17, 0.17, 0.2, 14, DARK, 'z', 0, 0, 0.82),
    cyl(0.155, 0.155, 0.07, 14, DARK, 'z', 0, 0, 1.55),
    cyl(0.16, 0.16, 0.12, 14, BLACK, 'z', 0, 0, MUZZLE_Z - 0.12),
  ];
  for (let k = 0; k < 6; k++) {
    const a = (k / 6) * Math.PI * 2;
    rotor.push(cyl(0.032, 0.03, 1.5, 7, BLACK, 'z', Math.cos(a) * 0.1, Math.sin(a) * 0.1, 0.75 + 1.5 / 2));
  }
  // Search antenna on a short mast atop the dome
  const antenna = merge([
    cyl(0.05, 0.06, 0.22, 8, DARK, 'y', 0, 0.11, 0),
    box(0.95, 0.12, 0.06, GREY, 0, 0.26, 0.02),
    box(0.9, 0.08, 0.02, DARK, 0, 0.26, 0.06),
  ]);
  // Glow: the L5 perimeter ring round the hatch, and the status lamp on the cabinet
  // (the ring rides the base flange, so it comes up out of the pit with the gun)
  const ring = paint(new THREE.TorusGeometry(1.32, 0.045, 6, 28).rotateX(Math.PI / 2).translate(0, 0.2, 0), new THREE.Color(0.45, 0.92, 1.0), 5);
  const lamp = merge([
    box(0.12, 0.08, 0.03, new THREE.Color(0.55, 0.95, 1.0), -0.35, 0.64, -1.62),
    box(0.05, 0.05, 0.03, new THREE.Color(1.0, 0.35, 0.15), -0.15, 0.64, -1.62),
  ]);
  geos = { frame, door, beacon, lift: merge(lift), yaw, pitch: merge(pitch), rotor: merge(rotor), antenna, ring, lamp };
  return geos;
}

// ── Sim ──

interface Mount {
  /** Transform-only nodes (not in the scene); their world matrices feed the instances. */
  root: THREE.Object3D;
  doorL: THREE.Object3D;
  doorR: THREE.Object3D;
  lift: THREE.Object3D;
  yaw: THREE.Object3D;
  pitch: THREE.Object3D;
  rotor: THREE.Object3D;
  antenna: THREE.Object3D;
  /** Trunnion position (fire control's reference), roughly constant once up. */
  readonly base: THREE.Vector3;
  /** Seconds into the deploy sequence: 0 stowed … {@link CHECK_DONE} up and checked. */
  deploy: number;
  /** Seconds this mount still waits before starting its sequence (the stagger). */
  delay: number;
  /** Going down: the head parks before the lift runs back. */
  stowing: boolean;
  idleT: number;
  target: Hostile | null;
  searchT: number;
  /** Cue from the house's battery: point here for a moment. */
  cue: THREE.Vector3 | null;
  cueT: number;
  yawRate: number;
  pitchRate: number;
  /** Last commanded angles: their rate of change is fed forward to the servos. */
  lastYaw: number;
  lastElev: number;
  /** This frame's commanded angles (yaw in the mount's frame, elevation), and whether they track something. */
  wantYaw: number;
  wantElev: number;
  haveAim: boolean;
  /** Fire control's track: the target it holds, its last velocity, and its filtered acceleration. */
  track: Hostile | null;
  trackVel: THREE.Vector3;
  trackAcc: THREE.Vector3;
  /** Barrel spin 0–1, the rotor angle, and the heat in the barrels. */
  spin: number;
  heat: number;
  burstT: number;
  assessT: number;
  roundAcc: number;
  roundN: number;
  soundT: number;
  hitSoundT: number;
  firing: boolean;
}

interface Round {
  p: THREE.Vector3;
  v: THREE.Vector3;
  prev: THREE.Vector3;
  life: number;
  dmg: number;
  /** Proximity fuze reach past the target's skin (m). */
  fuze: number;
  tracer: boolean;
  mount: number;
  live: boolean;
}

const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

export class HouseCiws {
  readonly group = new THREE.Group();
  tier: 0 | 1 | 2 = 0;
  private readonly mounts: Mount[] = [];
  private readonly meshes: Record<keyof Geos, THREE.InstancedMesh>;
  private readonly rounds: Round[] = [];
  private live = 0;
  /** Any mount out of its silo (or on its way). */
  private manned = false;
  private readonly eligible: Hostile[] = [];
  private readonly _v = new THREE.Vector3();
  private readonly _aim = new THREE.Vector3();
  private readonly _m = new THREE.Vector3();
  private readonly _s = new THREE.Vector3();
  private readonly _c = new THREE.Vector3();
  private readonly _dir = new THREE.Vector3();
  private readonly _up = new THREE.Vector3(0, 1, 0);

  constructor(
    private readonly field: Heightfield,
    hazeUniforms?: Record<string, THREE.IUniform>,
  ) {
    this.group.name = 'house-ciws';
    const g = buildGeos();
    const body = new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.45, roughness: 0.42 });
    const glow = glowMaterial();
    const n = SITES.length;
    const make = (geo: THREE.BufferGeometry, mat: THREE.Material, count: number, shadow: boolean) => {
      const m = new THREE.InstancedMesh(geo, mat, count);
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      m.castShadow = shadow;
      m.receiveShadow = shadow;
      this.group.add(m);
      return m;
    };
    this.meshes = {
      frame: make(g.frame, body, n, false),
      door: make(g.door, body, n * 2, true),
      lift: make(g.lift, body, n, true),
      yaw: make(g.yaw, body, n, true),
      pitch: make(g.pitch, body, n, true),
      rotor: make(g.rotor, body, n, false),
      antenna: make(g.antenna, body, n, false),
      ring: make(g.ring, glow, n, false),
      lamp: make(g.lamp, glow, n, false),
      beacon: make(g.beacon, glow, n, false),
    };

    for (const [u, v] of SITES) {
      const w = toWorld(u, v);
      const roof = structureTop(field, w.x, w.y);
      const y = roof > -Infinity ? roof : Math.max(field.heightAt(w.x, w.y), HOME_HEIGHT);
      const root = new THREE.Object3D();
      root.position.set(w.x, y, w.y);
      root.rotation.y = FRAME_YAW;
      root.scale.setScalar(MOUNT_SCALE);
      const doorL = new THREE.Object3D();
      const doorR = new THREE.Object3D();
      doorR.rotation.y = Math.PI;
      const lift = new THREE.Object3D();
      const yaw = new THREE.Object3D();
      yaw.position.y = PED_H;
      const pitch = new THREE.Object3D();
      pitch.position.y = PIVOT_Y;
      pitch.rotation.order = 'YXZ';
      pitch.rotation.x = -PARK_ELEV;
      const rotor = new THREE.Object3D();
      rotor.position.y = GUN_Y;
      const antenna = new THREE.Object3D();
      antenna.position.set(0, DOME_TOP, -0.25);
      root.add(doorL, doorR, lift);
      lift.add(yaw);
      yaw.add(pitch);
      pitch.add(rotor, antenna);
      this.mounts.push({
        root, doorL, doorR, lift, yaw, pitch, rotor, antenna,
        base: new THREE.Vector3(w.x, y + (PED_H + PIVOT_Y) * MOUNT_SCALE, w.y),
        deploy: 0, idleT: 0, target: null, searchT: Math.random() * SEARCH_PERIOD, cue: null, cueT: 0,
        yawRate: 0, pitchRate: 0, lastYaw: 0, lastElev: 0, wantYaw: 0, wantElev: 0, haveAim: false, track: null, trackVel: new THREE.Vector3(), trackAcc: new THREE.Vector3(), spin: 0, heat: 0, burstT: 0, assessT: 0, roundAcc: 0, roundN: 0,
        soundT: 0, hitSoundT: 0, firing: false, delay: 0, stowing: false,
      });
    }
    for (let i = 0; i < POOL; i++) {
      this.rounds.push({ p: new THREE.Vector3(), v: new THREE.Vector3(), prev: new THREE.Vector3(), life: 0, dmg: 0, fuze: 0, tracer: false, mount: 0, live: false });
    }
    if (hazeUniforms && Object.keys(hazeUniforms).length > 0) hazeAll(this.group, hazeUniforms);
    this.writeInstances(Infinity);
    // Bound the battery by its sites, not its instances: built stowed (and
    // with none fitted) every instance is collapsed to the origin, and a
    // sphere computed from that culls the guns at most view angles. Each
    // site's reach covers the doors on their rails, the climb out of the pit
    // and the barrels at any angle.
    const bound = new THREE.Box3();
    for (const m of this.mounts) bound.expandByPoint(m.root.position);
    const sphere = bound.getBoundingSphere(new THREE.Sphere());
    sphere.radius += SITE_REACH;
    for (const m of Object.values(this.meshes)) m.boundingSphere = sphere.clone();
    this.group.visible = false;
  }

  get activeTurretCount(): number {
    return this.tier === 2 ? 2 : this.tier === 1 ? 1 : 0;
  }

  get range(): number {
    return this.tier === 2 ? CIWS_L5_RANGE : this.tier === 1 ? CIWS_L3_RANGE : 0;
  }

  /** Rounds in the air (for tests and the perf overlay). */
  get roundsInFlight(): number {
    return this.live;
  }

  /**
   * The house's battery is taking a shot at an inbound round: the nearest
   * mount that's up turns onto it, and the shot leaves from its muzzle.
   * Null when no mount is deployed.
   */
  interceptFrom(at: THREE.Vector3): THREE.Vector3 | null {
    let best: Mount | null = null;
    let bestD = Infinity;
    for (let i = 0; i < this.activeTurretCount; i++) {
      const m = this.mounts[i];
      if (m.deploy < RISE_DONE) continue;
      const d = m.base.distanceToSquared(at);
      if (d < bestD) {
        bestD = d;
        best = m;
      }
    }
    if (!best) return null;
    (best.cue ??= new THREE.Vector3()).copy(at);
    best.cueT = 0.8;
    best.idleT = 0;
    return this.muzzle(best, new THREE.Vector3());
  }

  update(
    dt: number,
    tier: 0 | 1 | 2,
    hostiles: readonly Hostile[],
    particles: Particles,
    streaks: Streaks,
    events: EventBus,
    onKill: (h: Hostile) => void,
    disabled = false,
    eye?: THREE.Vector3,
  ): void {
    this.tier = tier;
    const count = this.activeTurretCount;
    const range = this.range;

    // Everything fire control may engage, once per frame
    const el = this.eligible;
    el.length = 0;
    for (const h of hostiles) if (h.alive && h.kind !== 'sam' && h.kind !== 'ship' && h.kind !== 'tank') el.push(h);

    for (let i = 0; i < count; i++) {
      this.stepMount(this.mounts[i], i, dt, tier, range, el, particles, events, disabled);
      this.slew(this.mounts[i], tier, dt, disabled);
    }
    // Mounts beyond the fitted count (a reset) fold away at once
    for (let i = count; i < this.mounts.length; i++) {
      const m = this.mounts[i];
      m.deploy = 0;
      m.target = null;
      m.firing = false;
    }

    // Battle stations: JARVIS calls it as the first hatch unlocks, so there's time to look
    let moving = false;
    for (let i = 0; i < count; i++) if (this.mounts[i].deploy > 0) moving = true;
    if (moving && !this.manned) events.emit('jarvis', { text: count > 1 ? 'Hostiles inbound. Bringing the house guns up.' : 'Hostiles inbound. Bringing the house gun up.' });
    this.manned = moving;

    this.stepRounds(dt, el, particles, streaks, events, onKill);

    const far = eye ? eye.distanceTo(this.mounts[0].base) : 0;
    this.group.visible = count > 0 && far < DRAW_RANGE;
    if (this.group.visible) this.writeInstances(far);
  }

  reset(): void {
    for (const r of this.rounds) r.live = false;
    this.manned = false;
    this.live = 0;
    for (const m of this.mounts) {
      m.deploy = 0;
      m.idleT = 0;
      m.target = null;
      m.cue = null;
      m.track = null;
      m.cueT = 0;
      m.spin = 0;
      m.heat = 0;
      m.burstT = 0;
      m.assessT = 0;
      m.firing = false;
      m.delay = 0;
      m.stowing = false;
      m.yawRate = m.pitchRate = 0;
      m.yaw.rotation.y = 0;
      m.pitch.rotation.x = -PARK_ELEV;
    }
  }

  // ── Per mount ──

  private stepMount(m: Mount, index: number, dt: number, tier: 1 | 2 | 0, range: number, el: readonly Hostile[], particles: Particles, events: EventBus, disabled: boolean): void {
    // Deploy while anything hostile is about; stow after a quiet spell
    let alert = false;
    if (!disabled) {
      for (const h of el) {
        if (h.pos.distanceToSquared(m.base) < ALERT_RANGE * ALERT_RANGE) {
          alert = true;
          break;
        }
      }
    }
    m.idleT = alert || m.firing ? 0 : m.idleT + dt;
    const want = !disabled && (alert || m.idleT < STOW_AFTER) && (alert || m.deploy > 0);
    const prev = m.deploy;
    m.stowing = !want && m.deploy > 0;
    if (want) {
      if (prev === 0 && m.delay <= 0) m.delay = index * STAGGER;
      m.delay -= dt;
      if (m.delay <= 0) m.deploy = Math.min(CHECK_DONE, m.deploy + dt);
    } else if (m.deploy >= RISE_DONE && !disabled) {
      // Stowing: the head parks dead ahead and level first, then it all runs back down
      m.deploy = RISE_DONE;
      if (Math.abs(m.yaw.rotation.y) < 0.02 && Math.abs(m.pitch.rotation.x + PARK_ELEV) < 0.02 && Math.abs(m.yawRate) < 0.05) m.deploy -= dt * STOW_RATE;
    } else {
      m.delay = 0;
      m.deploy = Math.max(0, Math.min(m.deploy, RISE_DONE) - dt * STOW_RATE);
    }
    this.sequenceCues(m, prev, particles, events);
    const up = m.deploy >= RISE_DONE;
    this.pose(m);

    // Search antenna spins up once the gun is out of the pit
    if (up && !disabled) m.antenna.rotation.y += dt * (tier === 2 ? 7 : 5) * Math.min(1, (m.deploy - RISE_DONE + 0.2) / 1);

    // Target search (5 Hz), or drop a dead / out-of-range target at once
    m.searchT -= dt;
    if (m.target && (!m.target.alive || m.target.pos.distanceToSquared(m.base) > ALERT_RANGE * ALERT_RANGE)) {
      m.target = null;
      m.searchT = 0;
    }
    if (m.searchT <= 0 && up && !disabled) {
      m.searchT = SEARCH_PERIOD;
      m.target = this.pickTarget(m, index, el, range);
    }

    // Where to point: an intercept cue wins briefly, else the target's lead point, else park
    let wantYaw = 0;
    let wantElev = 0.12;
    let haveAim = false;
    let inRange = false;
    let dist = 0;
    m.cueT -= dt;
    if (m.cue && m.cueT > 0) {
      this._aim.copy(m.cue).sub(m.base);
      haveAim = true;
    } else if (m.target && up && !disabled) {
      dist = m.target.pos.distanceTo(m.base);
      this.trackTarget(m, m.target, dt);
      this.lead(m.base, m.target, m.trackAcc, this._aim);
      haveAim = true;
      inRange = dist < range;
    }
    if (haveAim) {
      wantYaw = Math.atan2(this._aim.x, this._aim.z) - FRAME_YAW;
      wantElev = THREE.MathUtils.clamp(Math.atan2(this._aim.y, Math.hypot(this._aim.x, this._aim.z)), ELEV_MIN, ELEV_MAX);
    }
    if (!up || m.stowing) {
      // In the silo, and on the way up or down, the barrels stand at the park angle so the gun fits the opening
      wantYaw = 0;
      wantElev = PARK_ELEV;
      haveAim = false;
    } else if (!haveAim && m.deploy < CHECK_DONE) {
      // Slew check after the climb: swing left, right, and bring the barrels down from park with a nod
      const k = (m.deploy - RISE_DONE) / (CHECK_DONE - RISE_DONE);
      wantYaw = Math.sin(k * Math.PI * 2) * 0.8;
      wantElev = PARK_ELEV * (1 - k) + Math.sin(k * Math.PI) * 0.3;
      haveAim = true;
    }

    m.wantYaw = wantYaw;
    m.wantElev = wantElev;
    m.haveAim = haveAim;
    // Off the aim point where the barrels are now (the servos move after the shot, see slew)
    const yawErr = wrap(wantYaw - m.yaw.rotation.y);
    const pitchErr = -wantElev - m.pitch.rotation.x;

    // Fire control: on target (allowing for its size), in range, rotor up
    const aimErr = Math.hypot(yawErr * Math.cos(wantElev), pitchErr);
    const tol = m.target ? 0.006 + (m.target.radius * 1.5) / Math.max(dist, 1) : 0;
    const shoot = !disabled && up && inRange && m.target !== null && aimErr < Math.max(tol, 0.01) && m.assessT <= 0;
    // Rotor: spin up when about to shoot, coast down after
    const spinTarget = shoot || (inRange && aimErr < 0.25 && !disabled) ? 1 : 0;
    m.spin = THREE.MathUtils.clamp(m.spin + (spinTarget ? dt : -dt * 0.5) / SPIN_UP, 0, 1);
    m.rotor.rotation.z += m.spin * m.spin * ROTOR_SPEED * dt;

    m.assessT = Math.max(0, m.assessT - dt);
    const firingNow = shoot && m.spin > 0.85;
    if (firingNow) {
      m.burstT += dt;
      if (m.burstT > BURST_MAX) {
        m.burstT = 0;
        m.assessT = ASSESS;
      }
    } else {
      m.burstT = 0;
    }
    if (m.firing && !firingNow) this.cease(m, events);
    m.firing = firingNow;
    m.heat = THREE.MathUtils.clamp(m.heat + (firingNow ? dt * 0.35 : -dt * 0.08), 0, 1);
    if (!firingNow) {
      m.roundAcc = 0;
      // Hot barrels smoke a little once the burst stops
      if (m.heat > 0.25 && Math.random() < dt * 6 * m.heat) particles.emit('smoke', this.muzzle(m, this._m), this._up, { scale: 0.22, life: 0.9, alpha: 0.35 * m.heat });
      return;
    }

    // Rounds out of the muzzle, a touch of dispersion each
    const muzzle = this.muzzle(m, this._m);
    const dir = this._dir.set(0, 0, 1).transformDirection(m.pitch.matrixWorld);
    const spread = DISPERSION[tier];
    m.roundAcc += dt * RATE[tier];
    while (m.roundAcc >= 1) {
      m.roundAcc--;
      const r = this.alloc();
      if (!r) break;
      m.roundN++;
      r.v.set(dir.x + (Math.random() - 0.5) * 2 * spread, dir.y + (Math.random() - 0.5) * 2 * spread, dir.z + (Math.random() - 0.5) * 2 * spread)
        .normalize()
        .multiplyScalar(ROUND_SPEED);
      r.p.copy(muzzle);
      r.prev.copy(muzzle);
      r.life = ROUND_LIFE;
      r.dmg = DAMAGE[tier];
      r.fuze = FUZE[tier];
      r.tracer = m.roundN % 3 === 0;
      r.mount = index;
    }
    if (Math.random() < 0.6) particles.emit('flash', muzzle, undefined, { scale: 0.11 + Math.random() * 0.05 });
    if (Math.random() < dt * 10) particles.emit('smoke', muzzle, this._s.copy(dir).multiplyScalar(4), { scale: 0.32, life: 0.55, alpha: 0.5 });
    // The buzz-saw is laid down in overlapping slices (see Soundscape)
    m.soundT -= dt;
    if (m.soundT <= 0) {
      m.soundT = 0.24;
      events.emit('houseCiws', { at: muzzle.clone(), text: 'fire' });
    }
  }

  /** Servo the head after this frame's shot: rate- and acceleration-limited, braking ahead of the stop. */
  private slew(m: Mount, tier: 0 | 1 | 2, dt: number, disabled: boolean): void {
    if (!disabled && m.deploy >= RISE_DONE && dt > 0) {
      // Feed the aim point's own angular rate forward so a crossing shot doesn't lag
      const ffYaw = m.haveAim ? THREE.MathUtils.clamp(wrap(m.wantYaw - m.lastYaw) / dt, -1.5, 1.5) : 0;
      const ffPitch = m.haveAim ? THREE.MathUtils.clamp(-(m.wantElev - m.lastElev) / dt, -1.5, 1.5) : 0;
      const yawErr = wrap(m.wantYaw - m.yaw.rotation.y);
      const pitchErr = -m.wantElev - m.pitch.rotation.x;
      m.yawRate = this.servo(m.yawRate, yawErr, ffYaw, SLEW_YAW[tier], dt);
      m.pitchRate = this.servo(m.pitchRate, pitchErr, ffPitch, SLEW_PITCH[tier], dt);
      m.yaw.rotation.y = wrap(m.yaw.rotation.y + m.yawRate * dt);
      m.pitch.rotation.x = THREE.MathUtils.clamp(m.pitch.rotation.x + m.pitchRate * dt, -ELEV_MAX, -ELEV_MIN);
    } else {
      m.yawRate = m.pitchRate = 0;
    }
    m.lastYaw = m.wantYaw;
    m.lastElev = m.wantElev;
  }

  /** Critically damped-ish servo: chase the error at up to `max` rad/s, braking so it lands on it. */
  private servo(rate: number, err: number, ff: number, max: number, dt: number): number {
    const brake = Math.sqrt(2 * SLEW_ACCEL * Math.abs(err)) * Math.sign(err);
    const want = THREE.MathUtils.clamp((Math.abs(brake) < Math.abs(err * SERVO_GAIN) ? brake : err * SERVO_GAIN) + ff, -max, max);
    const step = SLEW_ACCEL * dt;
    return rate + THREE.MathUtils.clamp(want - rate, -step, step);
  }

  /** Best thing to shoot: bombers first, then what's closest and closing; skips what the hills hide. */
  private pickTarget(m: Mount, index: number, el: readonly Hostile[], range: number): Hostile | null {
    let best: Hostile | null = null;
    let bestScore = Infinity;
    // Stay on what we have unless something clearly worse shows up
    const keep = m.target?.alive ? m.target : null;
    for (const h of el) {
      const to = this._v.copy(h.pos).sub(m.base);
      const d = to.length();
      if (d > ALERT_RANGE) continue;
      // Closing speed: a target running in is worth more than one going away
      const closing = -h.vel.dot(to) / Math.max(d, 1);
      let score = d - THREE.MathUtils.clamp(closing, -150, 300) * 0.6;
      if (h.kind === 'bomber') score *= 0.45;
      if (d > range) score += 2000;
      if (h === keep) score *= 0.8;
      // Spread the battery: a mount prefers what its neighbours aren't on
      for (let j = 0; j < this.activeTurretCount; j++) if (j !== index && this.mounts[j].target === h) score *= 1.25;
      if (score < bestScore) {
        bestScore = score;
        best = h;
      }
    }
    if (best && best !== keep && best.pos.distanceTo(m.base) < range) {
      const to = this._v.copy(best.pos).sub(m.base);
      const d = to.length();
      if (this.field.raycast(m.base, to.divideScalar(d), d - 5) >= 0) return keep;
    }
    return best;
  }

  /** Lead point (relative to `from`): the target's position at the round's time of flight, with drop. */
  private lead(from: THREE.Vector3, h: Hostile, acc: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 {
    out.copy(h.pos).sub(from);
    let t = out.length() / ROUND_SPEED;
    for (let k = 0; k < 3; k++) {
      out.copy(h.pos).addScaledVector(h.vel, t).addScaledVector(acc, 0.5 * t * t).sub(from);
      t = out.length() / ROUND_SPEED;
    }
    out.y += 0.5 * G * t * t;
    return out;
  }

  /** The track radar's filter: estimate how hard the target is manoeuvring, so the lead bends with it. */
  private trackTarget(m: Mount, h: Hostile, dt: number): void {
    if (m.track !== h || dt <= 0) {
      m.track = h;
      m.trackAcc.set(0, 0, 0);
    } else {
      const raw = this._c.copy(h.vel).sub(m.trackVel).divideScalar(dt);
      if (raw.lengthSq() > 300 * 300) raw.setLength(300);
      m.trackAcc.lerp(raw, 1 - Math.exp(-dt * 6));
    }
    m.trackVel.copy(h.vel);
  }

  private muzzle(m: Mount, out: THREE.Vector3): THREE.Vector3 {
    m.root.updateMatrixWorld(true);
    return out.set(0, 0, MUZZLE_Z).applyMatrix4(m.rotor.matrixWorld);
  }

  private cease(m: Mount, events: EventBus): void {
    m.soundT = 0;
    events.emit('houseCiws', { at: m.base.clone(), text: 'cease', value: m.heat });
  }

  // ── Rounds ──

  private alloc(): Round | null {
    if (this.live >= POOL) return null;
    for (const r of this.rounds) {
      if (!r.live) {
        r.live = true;
        this.live++;
        return r;
      }
    }
    return null;
  }

  private stepRounds(dt: number, el: readonly Hostile[], particles: Particles, streaks: Streaks, events: EventBus, onKill: (h: Hostile) => void): void {
    if (this.live === 0) return;
    for (const r of this.rounds) {
      if (!r.live) continue;
      r.prev.copy(r.p);
      r.v.y -= G * dt;
      r.p.addScaledVector(r.v, dt);
      r.life -= dt;
      let done = r.life <= 0;
      // Against everything fire control would shoot (segment vs hit shape)
      if (!done) {
        const segLen = ROUND_SPEED * dt;
        for (const h of el) {
          if (!h.alive) continue;
          // Cheap reject before the exact test
          const fuzeR = h.radius + r.fuze;
          const reach = fuzeR + segLen + (h.span ? h.span[0].distanceTo(h.span[1]) : 0);
          if (h.pos.distanceToSquared(r.p) > reach * reach) continue;
          const d2 = segmentToCore(h, r.prev, r.p, this._s, this._c);
          if (d2 < fuzeR * fuzeR) {
            // Straight into it, or the proximity fuze bursts it alongside (fragments, less punch)
            const direct = d2 < h.radius * h.radius;
            const killed = h.damage(direct ? r.dmg : r.dmg * PROX_SHARE, direct ? this._s : this._c, 'bullet');
            if (direct) {
              if (Math.random() < 0.5) particles.burst('spark', this._s, 3, 14, this._dir.copy(r.v).normalize().negate(), 0.9);
            } else if (Math.random() < 0.35) {
              particles.emit('flash', this._s, undefined, { scale: 0.07 });
              particles.burst('spark', this._s, 4, 22, undefined, 1);
            }
            const m = this.mounts[r.mount];
            if (m.hitSoundT <= 0) {
              m.hitSoundT = 0.11;
              events.emit('houseCiws', { at: this._s.clone(), text: 'hit' });
            }
            if (killed) onKill(h);
            done = true;
            break;
          }
        }
      }
      // Into the ground or the sea: a puff where it lands
      if (!done && r.v.y < 0) {
        const ground = this.field.heightAt(r.p.x, r.p.z);
        if (r.p.y < ground) {
          if (Math.random() < 0.3) particles.burst('dust', this._s.set(r.p.x, ground + 0.2, r.p.z), 2, 4, this._up, 0.6, { scale: 0.5 });
          done = true;
        }
      }
      if (done) {
        r.live = false;
        this.live--;
        continue;
      }
      // Tracer: a hot orange dash behind every third round
      if (r.tracer) {
        const k = Math.min(1, r.life / 0.3);
        streaks.add(this._s.copy(r.p).addScaledVector(r.v, -0.014), r.p, 7 * k, 2.6 * k, 0.7 * k, k, 0.06, 0.1);
      }
    }
    for (const m of this.mounts) m.hitSoundT = Math.max(0, m.hitSoundT - dt);
  }

  // ── Drawing ──

  /** The doors run back, then the lift climbs (easing in and out) and settles onto its locks. */
  private pose(m: Mount): void {
    const open = THREE.MathUtils.smoothstep(m.deploy, DOORS_AT, DOORS_OPEN);
    const rise = THREE.MathUtils.smootherstep(m.deploy, DOORS_OPEN - 0.1, RISE_DONE);
    // A few centimetres of overshoot as the lift brakes, then down onto the locks
    const settle = m.deploy > RISE_DONE - 0.25 && m.deploy < RISE_DONE + 0.3 ? Math.sin(((m.deploy - RISE_DONE + 0.25) / 0.55) * Math.PI) * 0.05 : 0;
    m.doorL.position.x = (OPEN_HALF + 0.05) * open;
    m.doorR.position.x = -(OPEN_HALF + 0.05) * open;
    m.lift.position.y = -STROKE * (1 - rise) + settle;
  }

  /** Sounds and puffs as the sequence passes each stage (either way). */
  private sequenceCues(m: Mount, prev: number, particles: Particles, events: EventBus): void {
    const d = m.deploy;
    const crossed = (at: number) => (prev < at && d >= at) || (prev >= at && d < at);
    const hatch = this._s.copy(m.base);
    hatch.y -= (PED_H + PIVOT_Y) * MOUNT_SCALE;
    if (prev === 0 && d > 0) events.emit('houseCiws', { at: hatch.clone(), text: 'deploy' });
    if (crossed(DOORS_AT)) {
      events.emit('houseCiws', { at: hatch.clone(), text: 'doors' });
      // The seals let go: a breath of vapour along the seam
      if (d > prev) for (let k = -1; k <= 1; k++) particles.burst('vapor', this._c.copy(hatch).add(this._v.set(0, 0.3, k * 1.1 * MOUNT_SCALE).applyAxisAngle(this._up, FRAME_YAW)), 4, 2.5, this._up, 0.8, { scale: 1.6, life: 2.5 });
    }
    if (d > prev && crossed(RISE_DONE)) events.emit('houseCiws', { at: m.base.clone(), text: 'lock' });
    if (d < prev && crossed(RISE_DONE - 0.01)) events.emit('houseCiws', { at: m.base.clone(), text: 'stow' });
  }

  /** Pose every mount's nodes and copy their world matrices into the instanced parts. */
  private writeInstances(far: number): void {
    const M = this.meshes;
    const n = this.activeTurretCount;
    const detail = far < DETAIL_RANGE;
    for (let i = 0; i < this.mounts.length; i++) {
      const m = this.mounts[i];
      this.pose(m);
      m.root.updateMatrixWorld(true);
      M.frame.setMatrixAt(i, m.root.matrixWorld);
      M.door.setMatrixAt(i * 2, m.doorL.matrixWorld);
      M.door.setMatrixAt(i * 2 + 1, m.doorR.matrixWorld);
      // Drawn once any of it is above the pit (the pit face hides what's still below)
      const shown = m.lift.position.y + GUN_TOP > 0;
      // Beacons strobe while the mount is moving
      const moving = m.deploy > 0 && m.deploy < RISE_DONE + 0.3;
      M.beacon.setMatrixAt(i, moving && Math.floor(performance.now() / 160) % 2 === 0 ? m.root.matrixWorld : ZERO);
      M.lift.setMatrixAt(i, shown ? m.lift.matrixWorld : ZERO);
      M.yaw.setMatrixAt(i, shown ? m.yaw.matrixWorld : ZERO);
      M.pitch.setMatrixAt(i, shown ? m.pitch.matrixWorld : ZERO);
      M.rotor.setMatrixAt(i, shown ? m.rotor.matrixWorld : ZERO);
      M.antenna.setMatrixAt(i, shown ? m.antenna.matrixWorld : ZERO);
      M.lamp.setMatrixAt(i, shown ? m.yaw.matrixWorld : ZERO);
      M.ring.setMatrixAt(i, shown ? m.lift.matrixWorld : ZERO);
    }
    for (const k of Object.keys(M) as (keyof Geos)[]) {
      const mesh = M[k];
      mesh.count = k === 'door' ? n * 2 : k === 'ring' ? (this.tier === 2 ? n : 0) : n;
      mesh.instanceMatrix.needsUpdate = true;
    }
    M.rotor.visible = M.antenna.visible = detail;
  }
}
