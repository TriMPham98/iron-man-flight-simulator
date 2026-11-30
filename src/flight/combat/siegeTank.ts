import * as THREE from 'three';
import type { Particles } from '../fx/particles';
import type { EventBus } from '../sim/events';
import type { Heightfield } from '../world/heightfield';
import type { Round } from './drones';
import type { Explosions } from './explosions';
import type { Missiles } from './missiles';
import { beam, box, chamfer, cyl, frustum, glowMaterial, loft, merge, paint, slats, type Paint, type V3 } from './modelKit';
import type { DamageKind, EnemyScale, Hostile, HouseTarget, PlayerTarget } from './types';

/**
 * The siege tank: a 31 m tracked hull (36 m with the gun forward) that comes
 * in over the hills from inland and grinds toward the house. It doesn't care
 * about the suit. It drives until it can see the house over the ground in
 * between, halts, lays the main gun and fires a few rounds, then moves on to
 * another firing spot. Two AA mounts on the turret roof keep the suit honest.
 *
 * It is fought a piece at a time, and the way in matters:
 *  - the hull's armour depends on where the shot comes from: the front plate
 *    shrugs off nearly everything, the sides take some, and the top and rear
 *    take it all (dive on it, or get behind it);
 *  - the engine deck at the back is the soft spot, and what the ground pound
 *    is for: a slam on it hurts it badly and rings the turret for a moment.
 *    With the engine gone it stops dead and the armour stops holding;
 *  - each track out slows it, and with both gone it's stuck where it is;
 *  - the main gun is the one laid on the house: knock it out and the house is
 *    safe from it;
 *  - an active protection system on the turret roof shoots down a share of
 *    the seekers sent at it, and twice, when it's badly hurt, it pops a smoke
 *    screen the seekers can't lock through.
 * Kill the hull and the ammunition cooks off: the turret goes up.
 */

const mats = {
  paint: new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.4, roughness: 0.64 }),
  glow: glowMaterial(),
  charred: new THREE.MeshStandardMaterial({ color: 0x0c0b0a, metalness: 0.2, roughness: 0.95 }),
};

const C = {
  top: 0x5c6052,
  side: 0x4d5146,
  belly: 0x33352e,
  edge: 0x22241f,
  dark: 0x141512,
  steel: 0x5e625f,
  track: 0x272620,
  wheel: 0x3a3c35,
  glass: 0x07090c,
};

/** Top road speed (m/s), the most it turns (rad/s), and the steepest ground it will drive (rise over run). */
const DRIVE_SPEED = 12;
const TURN_RATE = 0.24;
const MAX_GRADE = 0.5;
/** How far out from the house it comes in (m). */
const SPAWN_R = 3300;
/** The main gun: reach to the house (m), the nearest it closes, seconds between rounds, rounds a stand, and the share of the house each takes. */
const GUN_RANGE = 3000;
const MIN_RANGE = 1000;
const GUN_RELOAD = 5;
const ROUNDS_PER_STAND = 5;
export const GUN_DAMAGE = 0.08;
/** How fast the turret swings (rad/s). */
const TURRET_SLEW = 0.7;
/** AA mounts: reach (m), round speed (m/s), rounds a second, burst and pause (s), armour a round takes off. */
const AA_RANGE = 2300;
const AA_ROUND = 1100;
const AA_RATE = 14;
const AA_BURST = 1.8;
const AA_PAUSE = 1.4;
const AA_DAMAGE = 4;
/** Active protection: reach (m), seconds between shots, and the chance each shot takes the seeker. */
const APS_RANGE = 90;
const APS_RELOAD = 1.6;
const APS_CHANCE = 0.8;
/** The smoke screen: the hull's health it pops at, and how long it hangs (s). */
const SMOKE_AT = [0.6, 0.3];
const SMOKE_TIME = 7;
/** Hull armour by where the shot comes from (share let through). */
const ARMOUR_FRONT = 0.12;
const ARMOUR_SIDE = 0.45;
/** How long a pound on the engine deck leaves the turret dazed (s). */
const STUN_TIME = 3.5;
/** How often it checks what it can see over the hills (s). */
const LOS_PERIOD = 0.3;
/** Exhaust, dust and damage smoke are only drawn this close to the suit (m). */
const FX_RANGE = 3000;
/** Detail switch (m). */
const LOD_FAR = 1500;
/** How long the wreck stays after the turret goes up (s). */
const WRECK_LIFE = 80;

/** Heights in the hull's frame (ground = 0, +Z forward). */
const DECK = 6.2;
const TURRET_AT = new THREE.Vector3(0, DECK, 1.0);
const GUN_PIVOT = new THREE.Vector3(0, 1.7, 6.4);
const MUZZLE_Z = 15.6;
const WHEEL_R = 1.15;
const WHEEL_Y = 2.0;
const TRACK_X = 5.25;
const ROAD_WHEELS = [-11, -7.86, -4.71, -1.57, 1.57, 4.71, 7.86, 11];

type Role = 'hull' | 'engine' | 'track' | 'gun' | 'aa' | 'aps';

const STATS: Record<Role, { hp: number; radius: number; label: string }> = {
  hull: { hp: 3000, radius: 5.6, label: 'HULL' },
  engine: { hp: 900, radius: 4, label: 'ENGINE' },
  track: { hp: 750, radius: 2.4, label: 'TRACK' },
  gun: { hp: 650, radius: 1.2, label: 'MAIN GUN' },
  aa: { hp: 240, radius: 1.3, label: 'AA GUN' },
  aps: { hp: 260, radius: 1.4, label: 'APS' },
};

let nextId = 20000;

const UP = new THREE.Vector3(0, 1, 0);
const FWD = new THREE.Vector3(0, 0, 1);
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** One lockable, destructible piece of the tank. */
export class TankPart implements Hostile {
  readonly id = nextId++;
  readonly kind = 'tank' as const;
  readonly pos = new THREE.Vector3();
  readonly vel = new THREE.Vector3();
  readonly radius: number;
  readonly maxHp: number;
  hp: number;
  alive = true;
  threatened = 0;
  readonly span?: readonly [THREE.Vector3, THREE.Vector3];
  /** Burning since it was knocked out (s). */
  burnT = 0;
  /** Went up with the tank instead of being shot off it (no kill, no award). */
  scuttled = false;
  private readonly pound = new THREE.Vector3();

  constructor(
    readonly owner: SiegeTank,
    readonly role: Role,
    /** What it rides on (the hull, the turret, the gun). */
    readonly anchor: THREE.Object3D,
    /** Hit centre in the anchor's frame. */
    readonly local: THREE.Vector3,
    /** What gets scorched when it's shot away. */
    readonly visual: THREE.Object3D | null,
    /** The ends of a long one's spine, in the anchor's frame. */
    readonly spanLocal?: readonly [THREE.Vector3, THREE.Vector3],
    hpScale = 1,
  ) {
    const s = STATS[role];
    this.radius = s.radius;
    this.maxHp = this.hp = Math.round(s.hp * hpScale);
    if (spanLocal) this.span = [new THREE.Vector3(), new THREE.Vector3()];
  }

  get whole(): SiegeTank {
    return this.owner;
  }

  /** In the smoke the seekers can't paint it. */
  get noLock(): boolean {
    return this.owner.smoked;
  }

  get hardened(): boolean {
    return this.role === 'hull' && this.owner.armoured;
  }

  get label(): string {
    return this.role === 'hull' && this.owner.armoured ? 'HULL ARMD' : STATS[this.role].label;
  }

  /** A pound drives into the ground under it, not into the steel up top. */
  get poundAt(): THREE.Vector3 {
    return this.owner.groundUnder(this.pos, this.pound);
  }

  damage(amount: number, at: THREE.Vector3, kind: DamageKind): boolean {
    if (!this.alive) return false;
    this.hp -= this.owner.soak(this, amount, at, kind);
    if (this.hp <= 0) {
      this.hp = 0;
      this.alive = false;
      return true;
    }
    return false;
  }
}

interface Geo {
  hull: THREE.BufferGeometry;
  hullGlow: THREE.BufferGeometry;
  heat: THREE.BufferGeometry;
  hullFar: THREE.BufferGeometry;
  wheel: THREE.BufferGeometry;
  turret: THREE.BufferGeometry;
  turretGlow: THREE.BufferGeometry;
  turretFar: THREE.BufferGeometry;
  mantlet: THREE.BufferGeometry;
  barrel: THREE.BufferGeometry;
  barrelFar: THREE.BufferGeometry;
  aaBase: THREE.BufferGeometry;
  aaHead: THREE.BufferGeometry;
  aps: THREE.BufferGeometry;
  apsHead: THREE.BufferGeometry;
}

let geoCache: Geo | null = null;

/** A flat run of track from a to b ([y, z] in the hull's frame), at x, w across and t thick. */
function band(x: number, a: [number, number], b: [number, number], w: number, t: number, color: Paint): THREE.BufferGeometry {
  const dy = b[0] - a[0];
  const dz = b[1] - a[1];
  const g = new THREE.BoxGeometry(w, t, Math.hypot(dy, dz) + t * 0.6);
  g.rotateX(-Math.atan2(dy, dz));
  return paint(g.translate(x, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2), color);
}

function geometry(): Geo {
  if (geoCache) return geoCache;
  const hull: THREE.BufferGeometry[] = [];
  const glow: THREE.BufferGeometry[] = [];

  // Lower hull between the tracks, the nose plate raked back under the glacis
  hull.push(frustum({ hw0: 3.9, z0: -13.6, z1: 13.4, y0: 1.0, hw1: 3.9, z2: -14.8, z3: 15.6, y1: 4.4 }, C.belly));
  // The upper hull over the tracks: a long shallow glacis up to the turret ring
  const deck = { hw0: 6.75, z0: -15.4, z1: 15.7, y0: 4.4, hw1: 6.2, z2: -15.0, z3: 10.6, y1: DECK };
  hull.push(frustum(deck, (e, s) => (s < 0 ? C.belly : s > 0 || e === 0 ? C.top : C.side)));
  // Driver's hatch and periscopes on the glacis, lights at the corners
  hull.push(band(-2.4, [4.98, 14.2], [5.43, 12.9], 1.4, 0.14, C.edge), box(1.0, 0.25, 0.4, C.glass, -2.4, 6.12, 10.9));
  for (const s of [-1, 1]) {
    glow.push(paint(new THREE.BoxGeometry(0.6, 0.35, 0.2).translate(s * 5.7, 4.75, 15.62), new THREE.Color(1, 0.86, 0.62), 3));
    glow.push(paint(new THREE.BoxGeometry(0.5, 0.3, 0.2).translate(s * 5.9, 5.3, -15.36), new THREE.Color(1, 0.08, 0.03), 3));
  }
  // The engine deck at the back: a grille over the hot engine, intakes either side
  hull.push(...slats(10, 8.6, 0.16, 0.38, 0.8, C.dark, 0, DECK + 0.1, -10.2, 'z'));
  for (const s of [-1, 1]) hull.push(box(1.6, 0.5, 8.4, C.side, s * 5.3, DECK + 0.25, -10.2));
  const heat = paint(new THREE.BoxGeometry(8.6, 0.05, 7.6).translate(0, DECK + 0.03, -10.2), new THREE.Color(1, 0.32, 0.07), 1);
  // Exhaust louvres in the rear plate, a tow bar under them
  for (const s of [-1, 1]) hull.push(...slats(5, 3.0, 0.16, 0.3, 0.36, C.dark, s * 3.0, 5.2, -15.25, 'y'));
  hull.push(box(5, 0.5, 0.6, C.edge, 0, 3.0, -15.0));
  // Stowage bins along the fenders beside the turret
  for (const s of [-1, 1]) {
    hull.push(box(1.0, 0.8, 7, C.edge, s * 5.75, DECK + 0.4, 0.5));
    for (const z of [-2, 0.5, 3]) hull.push(box(1.06, 0.84, 0.1, C.dark, s * 5.75, DECK + 0.4, z));
  }

  // The tracks: bottom and top runs, the wraps round the idler and the sprocket, skirts over the top half
  for (const s of [-1, 1]) {
    const tx = s * TRACK_X;
    hull.push(band(tx, [0.6, -13.0], [0.6, 13.2], 2.7, 0.5, C.track));
    hull.push(band(tx, [4.1, -14.2], [4.1, 14.8], 2.7, 0.45, C.track));
    const front: [number, number][] = [[0.6, 13.2], [1.9, 15.3], [3.3, 15.8], [4.1, 14.8]];
    const rear: [number, number][] = [[0.6, -13.0], [1.8, -15.0], [3.2, -15.5], [4.1, -14.2]];
    for (const arc of [front, rear]) for (let i = 0; i < arc.length - 1; i++) hull.push(band(tx, arc[i], arc[i + 1], 2.7, 0.5, C.track));
    hull.push(box(0.3, 2.4, 26.5, C.side, s * 6.8, 3.2, 0.8));
    for (let k = 0; k < 6; k++) hull.push(box(0.34, 2.4, 0.12, C.edge, s * 6.8, 3.2, -11.5 + k * 4.6));
  }

  // Road wheel (shared by the sprocket and idler): a disc, a hub and a spoke so it reads turning
  const wheel = merge([
    cyl(WHEEL_R, WHEEL_R, 0.8, 16, C.wheel, 'x', 0, 0, 0),
    cyl(0.45, 0.45, 0.9, 8, C.dark, 'x', 0, 0, 0),
    box(0.86, WHEEL_R * 1.7, 0.22, C.edge, 0, 0, 0),
  ]);

  // Far off: the hull as a few blocks
  const hullFar = merge([
    frustum({ hw0: 6.9, z0: -15.4, z1: 15.8, y0: 0.4, hw1: 6.9, z2: -15.4, z3: 15.8, y1: 4.4 }, C.side),
    frustum(deck, C.top),
  ]);

  // The turret: a wide faceted wedge on its ring, the bustle out the back
  const tr = (z: number, hw: number, h: number): V3[] => [
    [hw, 0.35, z], [hw + 0.35, h * 0.5, z], [hw * 0.84, h, z],
    [-hw * 0.84, h, z], [-hw - 0.35, h * 0.5, z], [-hw, 0.35, z],
  ];
  const turretColor = (e: number, sg: number) => (sg < 0 || sg > 3 ? C.side : e === 2 ? C.top : e === 5 ? C.belly : C.side);
  const turret: THREE.BufferGeometry[] = [
    paint(new THREE.CylinderGeometry(4.0, 4.1, 0.45, 20).translate(0, 0.22, 0), C.dark),
    loft([tr(6.7, 2.4, 2.7), tr(5.0, 4.2, 3.2), tr(-4.4, 4.5, 3.5), tr(-8.1, 4.0, 3.2), tr(-8.7, 3.3, 2.7)], turretColor),
    // Commander's cupola, the gunner's sight, the bustle bin, two whip aerials
    cyl(0.95, 0.85, 0.6, 12, C.side, 'y', 1.2, 3.65, -0.8),
    cyl(0.92, 0.92, 0.2, 12, C.glass, 'y', 1.2, 3.95, -0.8),
    cyl(0.7, 0.7, 0.12, 12, C.top, 'y', 1.2, 4.1, -0.8),
    box(1.0, 0.8, 1.3, C.side, -2.2, 3.55, 3.4),
    box(0.75, 0.45, 0.05, C.glass, -2.2, 3.6, 4.07),
    box(7.2, 1.1, 0.6, C.edge, 0, 1.9, -8.95),
    beam([-3.0, 3.2, -7.2], [-3.0, 7.6, -7.4], 0.04, C.dark),
    beam([3.0, 3.2, -7.2], [3.0, 6.6, -7.4], 0.04, C.dark),
  ];
  const turretGlow: THREE.BufferGeometry[] = [];
  for (const s of [-1, 1]) {
    // Smoke dischargers on the cheeks, sensor panels along the flanks
    turret.push(box(0.5, 0.9, 0.9, C.edge, s * 4.75, 2.1, 3.8));
    for (const i of [-1, 1]) for (const j of [-1, 1]) turret.push(cyl(0.15, 0.15, 0.3, 8, C.dark, 'z', s * 4.75 + i * 0.12, 2.1 + j * 0.2, 4.35));
    turret.push(box(0.1, 0.8, 1.3, C.glass, s * 4.88, 1.75, 0.5));
    turretGlow.push(paint(new THREE.BoxGeometry(0.06, 0.1, 2.2).translate(s * 4.7, 2.75, 3.6), new THREE.Color(1, 0.06, 0.02), 4));
  }
  const turretFar = loft([tr(6.7, 2.4, 2.7), tr(-4.4, 4.5, 3.5), tr(-8.7, 3.3, 2.7)], C.side);

  // The gun: a mantlet and the long barrel, fume extractor halfway, a ring at the muzzle
  const mantlet = chamfer(2.6, 2.0, 1.8, 0.3, C.side, 0, 0, 0.5);
  const barrel = merge([
    cyl(0.6, 0.48, 14.2, 14, C.steel, 'z', 0, 0, 8.5),
    cyl(0.74, 0.74, 1.9, 14, C.edge, 'z', 0, 0, 7.6),
    cyl(0.62, 0.62, 0.7, 12, C.dark, 'z', 0, 0, 15.3),
    cyl(0.64, 0.64, 0.16, 12, C.edge, 'z', 0, 0, 4.2),
    cyl(0.58, 0.58, 0.16, 12, C.edge, 'z', 0, 0, 11.6),
  ]);
  const barrelFar = cyl(0.6, 0.5, 14.2, 6, C.steel, 'z', 0, 0, 8.5);

  // An AA mount: a ring, and a head with two barrels and a sight
  const aaBase = merge([cyl(0.6, 0.7, 0.5, 10, C.edge, 'y', 0, 0.25, 0)]);
  const aaHead = merge([
    box(1.1, 0.8, 1.4, C.side, 0, 0, 0),
    cyl(0.09, 0.09, 2.4, 6, C.dark, 'z', -0.26, 0.05, 1.8),
    cyl(0.09, 0.09, 2.4, 6, C.dark, 'z', 0.26, 0.05, 1.8),
    box(0.4, 0.3, 0.1, C.glass, 0, 0.2, 0.72),
  ]);

  // Active protection: a mast with a turning sensor head and two launcher boxes
  const aps = merge([
    cyl(0.5, 0.6, 0.9, 10, C.edge, 'y', 0, 0.45, 0),
    box(0.9, 0.7, 1.2, C.side, -0.9, 0.5, 0),
    box(0.9, 0.7, 1.2, C.side, 0.9, 0.5, 0),
    box(0.6, 0.5, 0.05, C.dark, -0.9, 0.5, 0.62),
    box(0.6, 0.5, 0.05, C.dark, 0.9, 0.5, 0.62),
  ]);
  const apsHead = merge([cyl(0.35, 0.45, 0.6, 10, C.steel, 'y', 0, 0, 0), box(0.7, 0.4, 0.08, C.glass, 0, 0.05, 0.4)]);

  geoCache = {
    hull: merge(hull),
    hullGlow: merge(glow),
    heat,
    hullFar,
    wheel,
    turret: merge(turret),
    turretGlow: merge(turretGlow),
    turretFar,
    mantlet,
    barrel,
    barrelFar,
    aaBase,
    aaHead,
    aps,
    apsHead,
  };
  return geoCache;
}

interface AaMount {
  part: TankPart;
  root: THREE.Group;
  head: THREE.Group;
  fireT: number;
  pauseT: number;
  roundAcc: number;
  track: number;
}

type Mode = 'advance' | 'halt';

export class SiegeTank {
  readonly mesh = new THREE.Group();
  readonly parts: TankPart[] = [];
  readonly hull: TankPart;
  readonly engine: TankPart;
  readonly gun: TankPart;
  readonly aps: TankPart;
  readonly pos = new THREE.Vector3();
  readonly vel = new THREE.Vector3();
  heading = 0;
  /** The turret went up: it's a burning wreck (all its parts dead). */
  dead = false;
  /** Burnt out and gone (the manager removes it). */
  gone = false;
  /** The manager has scored the kill. */
  reported = false;
  /** A hit just glanced off the armour (s left on the HUD's flash). */
  deflectT = 0;
  mode: Mode = 'advance';
  /** Where it stands (the mesh origin, on the ground). */
  private readonly ground = new THREE.Vector3();
  private readonly goal = new THREE.Vector3();
  private readonly body = new THREE.Group();
  private readonly turret = new THREE.Group();
  private readonly gunPitch = new THREE.Group();
  private readonly barrel = new THREE.Group();
  private readonly apsHead: THREE.Mesh;
  private readonly wheels: THREE.InstancedMesh;
  private readonly heatMat = glowMaterial();
  private readonly glows: THREE.Mesh[] = [];
  private readonly tracks: TankPart[] = [];
  private readonly aa: AaMount[] = [];
  private speed = 0;
  private rolled = 0;
  private rolledDrawn = -1;
  private rock = 0;
  private rockV = 0;
  private readonly lastGoal = { d: Infinity, t: 0 };
  private stuck = 0;
  /** The house spot this stand is laid on, whether the gun can see it, and the suit in sight of the AA. */
  private mark: THREE.Vector3 | null = null;
  private sighted = false;
  private seesSuit = false;
  private losT = 0;
  private reload = 2;
  private standRounds = 0;
  private lostSightT = 0;
  private shellT = 0;
  private recoil = 0;
  private apsT = 0;
  private smokeT = 0;
  private smokes = 0;
  private stunT = 0;
  private stunPending = false;
  private fxT = 0;
  private dustAcc = 0;
  private deadT = 0;
  private readonly turretVel = new THREE.Vector3();
  private readonly turretSpin = new THREE.Vector3();
  private turretLanded = false;
  private readonly ricochets: THREE.Vector3[] = [];
  /** Where the suit is (the hull's armour is by which way the shot comes in). */
  private readonly shooter = new THREE.Vector3();
  private readonly said = new Set<string>();
  private readonly _before = new THREE.Vector3();
  private readonly _s = new THREE.Vector3();
  private readonly _sq = new THREE.Quaternion();
  private readonly _v = new THREE.Vector3();
  private readonly _w = new THREE.Vector3();
  private readonly _u = new THREE.Vector3();
  private readonly _q = new THREE.Quaternion();
  private readonly _q2 = new THREE.Quaternion();
  private readonly _m = new THREE.Matrix4();
  private readonly _o = new THREE.Object3D();

  private readonly hpScale: number;
  private readonly dmgScale: number;
  private readonly fireRateScale: number;
  private readonly spreadScale: number;
  private readonly houseDmgScale: number;

  constructor(
    private readonly field: Heightfield,
    private readonly home: THREE.Vector2,
    scale?: EnemyScale,
  ) {
    this.hpScale = scale?.hp ?? 1;
    this.dmgScale = scale?.damage ?? 1;
    this.fireRateScale = scale?.fireRate ?? 1;
    this.spreadScale = scale?.spread ?? 1;
    this.houseDmgScale = scale?.houseDamage ?? 1;
    this.reload = 2 / this.fireRateScale;
    const g = geometry();
    this.heatMat.emissiveIntensity = 0.6;
    // Hull, with the wheels turning under the skirts
    const hullLod = new THREE.LOD();
    const hullHi = new THREE.Group();
    const hullGlow = new THREE.Mesh(g.hullGlow, mats.glow);
    const heat = new THREE.Mesh(g.heat, this.heatMat);
    this.glows.push(hullGlow, heat);
    this.wheels = new THREE.InstancedMesh(g.wheel, mats.paint, 20);
    hullHi.add(new THREE.Mesh(g.hull, mats.paint), hullGlow, heat, this.wheels);
    hullLod.addLevel(hullHi, 0);
    hullLod.addLevel(new THREE.Mesh(g.hullFar, mats.paint), LOD_FAR, 0.08);
    this.body.add(hullLod);
    this.spinWheels();
    this.wheels.computeBoundingSphere();
    // Turret, gun and the roof gear
    const turretLod = new THREE.LOD();
    const turretHi = new THREE.Group();
    const turretGlow = new THREE.Mesh(g.turretGlow, mats.glow);
    this.glows.push(turretGlow);
    turretHi.add(new THREE.Mesh(g.turret, mats.paint), turretGlow);
    turretLod.addLevel(turretHi, 0);
    turretLod.addLevel(new THREE.Mesh(g.turretFar, mats.paint), LOD_FAR, 0.08);
    this.turret.position.copy(TURRET_AT);
    this.turret.add(turretLod);
    this.gunPitch.position.copy(GUN_PIVOT);
    const barrelLod = new THREE.LOD();
    barrelLod.addLevel(new THREE.Mesh(g.barrel, mats.paint), 0);
    barrelLod.addLevel(new THREE.Mesh(g.barrelFar, mats.paint), LOD_FAR, 0.08);
    this.barrel.add(barrelLod);
    this.gunPitch.add(new THREE.Mesh(g.mantlet, mats.paint), this.barrel);
    this.turret.add(this.gunPitch);
    this.body.add(this.turret);
    this.mesh.add(this.body);

    const add = (role: Role, anchor: THREE.Object3D, at: V3, visual: THREE.Object3D | null, span?: [V3, V3]): TankPart => {
      const p = new TankPart(this, role, anchor, new THREE.Vector3(...at), visual, span && [new THREE.Vector3(...span[0]), new THREE.Vector3(...span[1])], this.hpScale);
      this.parts.push(p);
      return p;
    };
    this.hull = add('hull', this.body, [0, 4.2, 0], null, [[0, 4.2, -11.5], [0, 4.2, 11.5]]);
    this.engine = add('engine', this.body, [0, 4.6, -10.5], heat);
    for (const s of [-1, 1]) this.tracks.push(add('track', this.body, [s * 5.4, 2.4, 0], null, [[s * 5.4, 2.4, -12], [s * 5.4, 2.4, 12]]));
    this.gun = add('gun', this.gunPitch, [0, 0, 8.5], this.barrel, [[0, 0, 2], [0, 0, MUZZLE_Z - 0.4]]);
    for (const s of [-1, 1]) {
      const root = new THREE.Group();
      root.position.set(s * 2.9, 3.45, -3.4);
      const head = new THREE.Group();
      head.position.y = 0.85;
      const far = (geo: THREE.BufferGeometry) => {
        const l = new THREE.LOD();
        l.addLevel(new THREE.Mesh(geo, mats.paint), 0);
        l.addLevel(new THREE.Object3D(), LOD_FAR, 0.08);
        return l;
      };
      head.add(far(g.aaHead));
      root.add(far(g.aaBase), head);
      this.turret.add(root);
      this.aa.push({ part: add('aa', root, [0, 0.85, 0.3], root), root, head, fireT: 0, pauseT: 1 + Math.random() * 2, roundAcc: 0, track: 0 });
    }
    const aps = new THREE.Group();
    aps.position.set(0, 3.3, -7.0);
    this.apsHead = new THREE.Mesh(g.apsHead, mats.paint);
    this.apsHead.position.y = 1.2;
    aps.add(new THREE.Mesh(g.aps, mats.paint), this.apsHead);
    this.turret.add(aps);
    this.aps = add('aps', aps, [0, 0.8, 0], aps);

    this.mesh.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) o.castShadow = false;
    });

    // In over the hills from inland, a good way out, nose on the house
    let found = false;
    for (let k = 0; k < 40 && !found; k++) {
      const a = Math.atan2(-1, 0.15) + (Math.random() - 0.5) * 1.2;
      const r = SPAWN_R + Math.random() * 500;
      const x = home.x + Math.cos(a) * r;
      const z = home.y + Math.sin(a) * r;
      if (field.heightAt(x, z) > 6 && this.grade(x, z) < MAX_GRADE * 0.7) {
        this.ground.set(x, 0, z);
        found = true;
      }
    }
    if (!found) this.ground.set(home.x, 0, home.y - SPAWN_R);
    this.heading = Math.atan2(home.x - this.ground.x, home.y - this.ground.z);
    this.turret.rotation.y = 0;
    this.nextGoal(SPAWN_R - GUN_RANGE + 300, 0);
    this.pose(1, 1);
  }

  /** The engine still runs: the hull's armour holds. */
  get armoured(): boolean {
    return this.engine.alive;
  }

  get tracksUp(): number {
    return this.tracks.filter((p) => p.alive).length;
  }

  get smoked(): boolean {
    return this.smokeT > 0;
  }

  /** The main gun is laid on the house now, or was a moment ago. */
  get shelling(): boolean {
    return !this.dead && this.gun.alive && this.shellT > 0;
  }

  /** Can it move at all (and how well: 0–1). */
  private get mobility(): number {
    if (!this.engine.alive) return 0;
    const n = this.tracksUp;
    return n === 2 ? 1 : n === 1 ? 0.4 : 0;
  }

  /** The ground under a point, a metre up (where a pound on that part drives in). */
  groundUnder(p: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 {
    return out.set(p.x, this.field.surfaceAt(p.x, p.z) + 1, p.z);
  }

  /** What a hit on a part actually takes off it. */
  soak(p: TankPart, amount: number, at: THREE.Vector3, kind: DamageKind): number {
    // A slam through the ground: the engine deck takes it, the rest is shaken
    if (kind === 'ram') {
      const d = at.distanceTo(p.pos);
      if (p.role === 'engine') {
        if (d >= 14) return amount * 0.25;
        if (amount > 150) {
          this.stunT = STUN_TIME;
          this.stunPending = true;
        }
        return amount * 0.75;
      }
      if (p.role === 'hull') return amount * (this.engine.alive ? 0.3 : 0.6);
      return amount * (d < 10 ? 0.5 : 0.15);
    }
    if (p.role !== 'hull') return amount;
    // The hull: by which way the shot comes in (the suit's bearing, in the hull's frame)
    const to = this._s.copy(this.shooter).sub(this.pos).applyQuaternion(this._sq.copy(this.mesh.quaternion).invert());
    const len = to.length();
    let k = 1;
    if (len > 1) {
      to.divideScalar(len);
      if (to.y > 0.5 || to.z < -0.45) k = 1;
      else if (to.z > 0.55) k = ARMOUR_FRONT;
      else k = ARMOUR_SIDE;
    }
    if (kind === 'unibeam') k = Math.min(1, k * 1.8);
    if (!this.engine.alive) k = Math.max(k, 0.7);
    if (k < 0.3) {
      this.deflectT = 0.35;
      if (this.ricochets.length < 4) this.ricochets.push(at.clone());
    }
    return amount * k;
  }

  // ── Sim ──────────────────────────────────────────────────────────────
  update(
    dt: number,
    t: number,
    player: PlayerTarget,
    shooter: THREE.Vector3,
    rounds: Round[],
    missiles: Missiles,
    particles: Particles,
    explosions: Explosions,
    events: EventBus,
    house: HouseTarget,
  ): void {
    if (this.gone) return;
    this.shooter.copy(shooter);
    const near = player.pos.distanceToSquared(this.pos) < FX_RANGE * FX_RANGE;
    if (this.dead) {
      this.wreckUpdate(dt, particles, explosions);
      return;
    }
    if (!this.hull.alive) {
      this.brewUp(explosions, events);
      return;
    }
    const before = this._before.copy(this.ground);
    this.deflectT = Math.max(0, this.deflectT - dt);
    this.stunT = Math.max(0, this.stunT - dt);
    this.shellT = Math.max(0, this.shellT - dt);
    this.reload -= dt;
    if (this.stunPending) {
      this.stunPending = false;
      this.say(events, 'stun', 'That rang its bell, sir. The turret is dazed — a few seconds.');
    }
    for (const at of this.ricochets) particles.burst('spark', at, 6, 14, undefined, 1, { scale: 0.9 });
    this.ricochets.length = 0;

    this.look(dt, player, house);
    this.decide(dt);
    this.drive(dt, particles, near);
    this.pose(dt, 1 - Math.exp(-dt * 3));
    this.vel.copy(this.ground).sub(before).divideScalar(Math.max(dt, 1e-4));
    for (const p of this.parts) p.vel.copy(this.vel);

    this.aimGun(dt, house, missiles, explosions, particles, events);
    for (const m of this.aa) if (m.part.alive) this.updateAa(m, dt, player, rounds, particles, events);
    if (this.aps.alive) this.updateAps(dt, missiles, particles, events);
    this.updateSmoke(dt, particles, events);
    this.heatMat.emissiveIntensity = 0.35 + 0.35 * Math.min(1, this.speed / DRIVE_SPEED) + 0.06 * Math.sin(t * 7);
    if (near) this.fx(dt, particles);
  }

  /** What it can see over the hills: the house from the gun, the suit from the roof. */
  private look(dt: number, player: PlayerTarget, house: HouseTarget): void {
    this.losT -= dt;
    if (this.losT > 0) return;
    this.losT = LOS_PERIOD;
    const eye = this._v.copy(this.ground).setY(this.ground.y + 9);
    const fromHome = Math.hypot(this.ground.x - this.home.x, this.ground.z - this.home.y);
    this.sighted = false;
    if (this.gun.alive && fromHome < GUN_RANGE && house.marks.length) {
      this.mark ??= house.marks[Math.floor(Math.random() * house.marks.length)];
      const to = this._u.copy(this.mark).sub(eye);
      const d = to.length();
      this.sighted = this.field.raycast(eye, to.divideScalar(d), d - 10) < 0;
    }
    this.seesSuit = false;
    if (player.alive && player.pos.distanceToSquared(this.pos) < AA_RANGE * AA_RANGE) {
      eye.y += 2;
      const to = this._u.copy(player.pos).sub(eye);
      const d = to.length();
      this.seesSuit = d < 1 || this.field.raycast(eye, to.divideScalar(d), d - 5) < 0;
    }
  }

  /** Drive on, or halt and shoot: a few rounds a stand, then off to another spot. */
  private decide(dt: number): void {
    const mobile = this.mobility > 0;
    if (this.mode === 'advance') {
      if (this.sighted) {
        this.mode = 'halt';
        this.standRounds = 0;
        this.lostSightT = 0;
      }
      return;
    }
    this.lostSightT = this.sighted ? 0 : this.lostSightT + dt;
    if (!mobile) return;
    if (!this.gun.alive || this.lostSightT > 4 || this.standRounds >= ROUNDS_PER_STAND) {
      this.mode = 'advance';
      this.mark = null;
      this.nextGoal(this.standRounds >= ROUNDS_PER_STAND ? 250 : 150, (Math.random() < 0.5 ? -1 : 1) * (0.12 + Math.random() * 0.12));
    }
  }

  /** A new spot `closer` metres nearer the house (never inside MIN_RANGE), swung round it by `swing` (rad): the first of a few that's dry, drivable ground. */
  private nextGoal(closer: number, swing: number): void {
    const rx = this.ground.x - this.home.x;
    const rz = this.ground.z - this.home.y;
    const r = Math.max(MIN_RANGE, Math.hypot(rx, rz) - closer);
    const a0 = Math.atan2(rz, rx) + swing;
    for (let k = 0; k < 12; k++) {
      const a = a0 + (k ? (Math.random() - 0.5) * 0.5 : 0);
      const x = this.home.x + Math.cos(a) * r;
      const z = this.home.y + Math.sin(a) * r;
      if (this.field.heightAt(x, z) > 6 && this.grade(x, z) < MAX_GRADE * 0.8) {
        this.goal.set(x, 0, z);
        break;
      }
      if (k === 11) this.goal.copy(this.ground);
    }
    this.lastGoal.d = Infinity;
    this.lastGoal.t = 0;
    this.stuck = 0;
  }

  private grade(x: number, z: number): number {
    const e = 6;
    const f = this.field;
    return Math.hypot(f.heightAt(x + e, z) - f.heightAt(x - e, z), f.heightAt(x, z + e) - f.heightAt(x, z - e)) / (2 * e);
  }

  /** Steer for the goal round the steep and the wet ground, slowing for the turns; or sit, halted. */
  private drive(dt: number, particles: Particles, near: boolean): void {
    const mob = this.mobility;
    let want = 0;
    if (this.mode === 'advance' && mob > 0) {
      const dx = this.goal.x - this.ground.x;
      const dz = this.goal.z - this.ground.z;
      const dist = Math.hypot(dx, dz);
      if (dist < 25) {
        this.nextGoal(300, (Math.random() - 0.5) * 0.3);
      } else {
        // Give up on a spot it can't reach
        this.lastGoal.t += dt;
        if (this.lastGoal.t > 8) {
          if (dist > this.lastGoal.d - 25) this.stuck++;
          this.lastGoal.d = dist;
          this.lastGoal.t = 0;
          if (this.stuck >= 2) this.nextGoal(0, (Math.random() < 0.5 ? -1 : 1) * 0.25);
        }
        const aim = Math.atan2(dx, dz);
        let best = this.heading;
        let bestCost = Infinity;
        for (let k = -4; k <= 4; k++) {
          const h = this.heading + k * 0.25;
          const x = this.ground.x + Math.sin(h) * 34;
          const z = this.ground.z + Math.cos(h) * 34;
          const g = Math.max(this.grade(x, z), Math.abs(this.field.heightAt(x, z) - this.ground.y) / 34);
          const cost = Math.abs(wrap(aim - h)) + (g > MAX_GRADE ? 10 : g * 2) + (this.field.heightAt(x, z) < 4 ? 20 : 0);
          if (cost < bestCost) {
            bestCost = cost;
            best = h;
          }
        }
        const turn = wrap(best - this.heading);
        const rate = TURN_RATE * (mob < 1 ? 0.5 : 1);
        this.heading += THREE.MathUtils.clamp(turn, -rate * dt, rate * dt);
        want = DRIVE_SPEED * mob * (1 - Math.min(0.85, Math.abs(turn) * 1.2));
      }
    }
    // A thrown track drags it round toward that side
    if (mob > 0 && mob < 1 && this.speed > 0.5) this.heading += (this.tracks[0].alive ? 1 : -1) * 0.05 * dt;
    this.speed += (want - this.speed) * (1 - Math.exp(-dt * 0.7));
    if (mob === 0) this.speed *= Math.exp(-dt * 2);
    const step = this.speed * dt;
    this.ground.x += Math.sin(this.heading) * step;
    this.ground.z += Math.cos(this.heading) * step;
    this.rolled += step;
    // Dust off the tracks
    if (!near) return;
    this.dustAcc += step;
    while (this.dustAcc > 3) {
      this.dustAcc -= 3;
      for (const s of [-1, 1]) {
        if (!this.tracks[s < 0 ? 0 : 1].alive) continue;
        const at = this._v.set(s * TRACK_X, 0.6, -15).applyMatrix4(this.mesh.matrixWorld);
        particles.emit('dust', at, this._u.set(0, 1.5, 0), { scale: 1.6, life: 1.4 });
      }
    }
  }

  /** Sit the hull on the ground under its corners (eased: the weight doesn't twitch), and carry every part along. */
  private pose(dt: number, ease: number): void {
    const f = this.field;
    const s = Math.sin(this.heading);
    const c = Math.cos(this.heading);
    const at = (fw: number, r: number) => f.surfaceAt(this.ground.x + s * fw + c * r, this.ground.z + c * fw - s * r);
    const fl = at(12, -6);
    const fr = at(12, 6);
    const bl = at(-12, -6);
    const br = at(-12, 6);
    const y = (fl + fr + bl + br) / 4;
    this.ground.y += (y - this.ground.y) * Math.min(1, ease * 3);
    const fwd = this._v.set(s, (fl + fr - (bl + br)) / 2 / 24, c).normalize();
    const right = this._u.set(c, (fr + br - (fl + bl)) / 2 / 12, -s).normalize();
    const up = this._w.crossVectors(fwd, right).normalize();
    right.crossVectors(up, fwd);
    this._m.makeBasis(right, up, fwd);
    this._q.setFromRotationMatrix(this._m);
    this.mesh.quaternion.slerp(this._q, ease);
    this.mesh.position.copy(this.ground);
    // The gun's kick rocks it back on its suspension
    this.rockV += (-this.rock * 18 - this.rockV * 4) * dt;
    this.rock += this.rockV * dt;
    this.body.rotation.x = this.rock;
    this.recoil = Math.max(0, this.recoil - dt * 1.6);
    this.barrel.position.z = -1.4 * this.recoil * this.recoil;
    this.spinWheels();
    this.carryParts();
  }

  private spinWheels(): void {
    if (Math.abs(this.rolled - this.rolledDrawn) < 0.02) return;
    this.rolledDrawn = this.rolled;
    let i = 0;
    for (const s of [-1, 1]) {
      // (a dead track's wheels stop)
      const turn = this.tracks[s < 0 ? 0 : 1]?.alive === false ? 0 : this.rolled / WHEEL_R;
      for (const [z, y] of [...ROAD_WHEELS.map((z) => [z, WHEEL_Y]), [-14.1, 2.9], [14.4, 2.9]]) {
        this._o.position.set(s * TRACK_X, y, z);
        this._o.rotation.set(turn, 0, 0);
        this._o.updateMatrix();
        this.wheels.setMatrixAt(i++, this._o.matrix);
      }
    }
    this.wheels.instanceMatrix.needsUpdate = true;
  }

  private carryParts(): void {
    this.mesh.updateMatrixWorld(true);
    this.pos.copy(this.hull.local).applyMatrix4(this.body.matrixWorld);
    for (const p of this.parts) {
      p.pos.copy(p.local).applyMatrix4(p.anchor.matrixWorld);
      if (p.span && p.spanLocal) {
        p.span[0].copy(p.spanLocal[0]).applyMatrix4(p.anchor.matrixWorld);
        p.span[1].copy(p.spanLocal[1]).applyMatrix4(p.anchor.matrixWorld);
      }
    }
  }

  /** Multiplayer puppet (guest): wear the host's pose over whatever this frame's own update did. */
  netPose(pos: THREE.Vector3, vel: THREE.Vector3, meshPos: THREE.Vector3, meshQ: THREE.Quaternion): void {
    this.ground.copy(meshPos);
    this.mesh.position.copy(meshPos);
    this.mesh.quaternion.copy(meshQ);
    this.vel.copy(vel);
    const f = this._v.set(0, 0, 1).applyQuaternion(meshQ);
    this.heading = Math.atan2(f.x, f.z);
    this.carryParts();
    this.pos.copy(pos);
  }

  /** Swing the turret onto the house all the way in; halted with it in sight, lay the gun and fire. */
  private aimGun(dt: number, house: HouseTarget, missiles: Missiles, explosions: Explosions, particles: Particles, events: EventBus): void {
    const target = this.mark ?? (house.marks.length ? house.marks[0] : null);
    if (!target) return;
    const hullQ = this._q2.copy(this.mesh.quaternion).invert();
    const turretAt = this.turret.getWorldPosition(this._v);
    const local = this._u.copy(target).sub(turretAt).applyQuaternion(hullQ);
    const yaw = Math.atan2(local.x, local.z);
    const err = wrap(yaw - this.turret.rotation.y);
    const slew = this.stunT > 0 || !this.gun.alive ? 0 : TURRET_SLEW;
    this.turret.rotation.y += THREE.MathUtils.clamp(err, -slew * dt, slew * dt);
    // (lofted a touch with the range)
    const elev = THREE.MathUtils.clamp(Math.atan2(local.y, Math.hypot(local.x, local.z)) + Math.hypot(local.x, local.z) * 0.00002, -0.1, 0.3);
    if (this.gun.alive && this.stunT <= 0) this.gunPitch.rotation.x += (-elev - this.gunPitch.rotation.x) * Math.min(1, dt * 1.5);
    if (this.mode === 'halt' && this.sighted) this.shellT = 4;
    const ready = this.gun.alive && this.mode === 'halt' && this.sighted && this.speed < 1.5 && this.stunT <= 0 && Math.abs(err) < 0.02 && this.reload <= 0;
    if (!ready || !this.mark) return;
    this.reload = (GUN_RELOAD + Math.random()) / this.fireRateScale;
    this.standRounds++;
    this.say(events, 'gun', 'It has the house in its sights, sir. The main gun — knock it out, or get on top of it.');
    this.barrel.updateMatrixWorld(true);
    const from = this._v.set(0, 0, MUZZLE_Z + 0.4).applyMatrix4(this.barrel.matrixWorld);
    const dir = this._w.set(0, 0, 1).transformDirection(this.barrel.matrixWorld);
    const gunDmg = GUN_DAMAGE * this.houseDmgScale;
    missiles.launch({ team: 'enemy', from, vel: dir.clone().multiplyScalar(140), target: null, aimPoint: this.mark, onImpact: (p) => house.struck(p, gunDmg), coast: 0.25, caliber: 0.34, length: 1.8 });
    explosions.muzzle(from, dir, 6);
    particles.emit('flash', from, undefined, { scale: 3 });
    // The blast flattens the dust round it, and the hull rocks back on its springs
    for (let i = 0; i < 18; i++) {
      const a = (i / 18) * Math.PI * 2;
      const at = this._u.set(from.x + Math.cos(a) * 4, this.field.surfaceAt(from.x, from.z) + 0.6, from.z + Math.sin(a) * 4);
      particles.emit('dust', at, this._w.set(Math.cos(a) * 14, 1, Math.sin(a) * 14), { scale: 2.2, life: 1.2 });
    }
    this.recoil = 1;
    this.rockV -= 0.35 * Math.cos(this.turret.rotation.y);
    events.emit('enemyMissile', { at: from.clone(), value: 1 });
  }

  private updateAa(m: AaMount, dt: number, player: PlayerTarget, rounds: Round[], particles: Particles, events: EventBus): void {
    const at = m.part.pos;
    const to = this._v.copy(player.pos).sub(at);
    const dist = to.length();
    const tgo = dist / AA_ROUND;
    const lead = this._w.copy(player.pos).addScaledVector(player.vel, tgo).sub(at).normalize();
    // In the mount's own frame: it can't shoot down through the turret roof
    const local = lead.applyQuaternion(m.root.getWorldQuaternion(this._q).invert());
    const can = player.alive && this.seesSuit && this.stunT <= 0 && dist < AA_RANGE && local.y > -0.08;
    if (can) {
      m.track += dt;
      m.head.quaternion.slerp(this._q2.setFromUnitVectors(FWD, local), Math.min(1, dt * 3.5));
      const err = this._u.set(0, 0, 1).applyQuaternion(m.head.quaternion).angleTo(local);
      if (m.fireT > 0) m.fireT -= dt;
      else if (m.pauseT > 0) m.pauseT -= dt;
      else if (err < 0.07 && m.track > 0.5) {
        m.fireT = AA_BURST;
        m.pauseT = AA_PAUSE + Math.random();
        events.emit('enemyFire', { at: at.clone(), value: 6 });
      }
    } else {
      m.track = 0;
      m.fireT = 0;
      m.pauseT = Math.max(m.pauseT, 0.6);
      m.head.quaternion.slerp(this._q2.identity(), Math.min(1, dt));
    }
    if (m.fireT <= 0) return;
    m.head.updateMatrixWorld();
    const muzzle = this._v.set(0, 0.05, 3.0).applyMatrix4(m.head.matrixWorld);
    const dir = this._w.set(0, 0, 1).transformDirection(m.head.matrixWorld);
    m.roundAcc += dt * AA_RATE * this.fireRateScale;
    const spread = 0.015 * this.spreadScale;
    while (m.roundAcc >= 1) {
      m.roundAcc--;
      const d = new THREE.Vector3(dir.x + (Math.random() - 0.5) * spread, dir.y + (Math.random() - 0.5) * spread, dir.z + (Math.random() - 0.5) * spread).normalize();
      rounds.push({ p: muzzle.clone(), v: d.multiplyScalar(AA_ROUND), life: 2, dmg: AA_DAMAGE * this.dmgScale });
      particles.emit('flash', muzzle, undefined, { scale: 0.18 });
    }
  }

  /** Active protection: a charge fired at a seeker closing on it, a few times a minute. */
  private updateAps(dt: number, missiles: Missiles, particles: Particles, events: EventBus): void {
    this.apsHead.rotation.y += dt * 2.2;
    this.apsT -= dt;
    if (this.apsT > 0) return;
    for (const m of missiles.live) {
      if (m.team !== 'player' || m.age < 0.2 || m.pos.distanceToSquared(this.pos) > APS_RANGE * APS_RANGE) continue;
      // (closing: not one going away from it)
      if (this._v.copy(this.pos).sub(m.pos).dot(m.vel) <= 0) continue;
      this.apsT = APS_RELOAD / this.fireRateScale;
      particles.emit('flash', this.aps.pos, undefined, { scale: 0.8 });
      if (Math.random() < APS_CHANCE) {
        particles.burst('spark', m.pos, 10, 18, undefined, 1, { scale: 1 });
        missiles.shootDown(m);
        this.say(events, 'aps', 'Its active protection is swatting the missiles, sir. Take out the launcher on the turret roof, or use the guns.');
      }
      return;
    }
  }

  /** Badly hurt, it pops smoke: the seekers can't lock it while the screen hangs. */
  private updateSmoke(dt: number, particles: Particles, events: EventBus): void {
    if (this.smokes < SMOKE_AT.length && this.hull.hp / this.hull.maxHp < SMOKE_AT[this.smokes]) {
      this.smokes++;
      this.smokeT = SMOKE_TIME;
      this.say(events, `smoke${this.smokes}`, 'It has popped smoke, sir. The seekers can’t see through it — guns and the beam will.');
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * Math.PI * 2 + this.heading + this.turret.rotation.y;
        const at = this._v.copy(this.pos).add(this._u.set(Math.sin(a) * 6, 3, Math.cos(a) * 6));
        particles.emit('smoke', at, this._u.set(Math.sin(a) * 9, 3, Math.cos(a) * 9), { scale: 4, life: 3 });
      }
    }
    if (this.smokeT <= 0) return;
    this.smokeT -= dt;
    if (Math.random() < dt * 14) {
      const at = this._v.copy(this.pos).add(this._u.set((Math.random() - 0.5) * 30, Math.random() * 8, (Math.random() - 0.5) * 30));
      particles.emit('smoke', at, this._u.set((Math.random() - 0.5) * 2, 1, (Math.random() - 0.5) * 2), { scale: 4.5, life: 2.5 });
    }
  }

  /** Exhaust off the back (heavy when it's pulling), smoke and fire off whatever's been shot away. */
  private fx(dt: number, particles: Particles): void {
    this.fxT += dt;
    if (this.fxT < 0.1) return;
    const step = this.fxT;
    this.fxT = 0;
    if (this.engine.alive) {
      const pull = this.speed / DRIVE_SPEED;
      for (const s of [-1, 1]) {
        const at = this._v.set(s * 3.0, 5.2, -15.6).applyMatrix4(this.body.matrixWorld);
        const out = this._u.set(0, 0.4, -1).transformDirection(this.body.matrixWorld).multiplyScalar(3);
        particles.emit(pull > 0.4 ? 'darkSmoke' : 'smoke', at, out.add(this._w.set(0, 1.5, 0)), { scale: 0.45 + 0.45 * pull, life: 1.1 });
      }
    }
    for (const p of this.parts) {
      if (p.alive) continue;
      p.burnT += step;
      const k = Math.max(0.35, 1 - p.burnT / 60) * (p.role === 'engine' ? 1.8 : 1);
      particles.emit('darkSmoke', p.pos, this._u.set(0, 2.5, 0), { scale: 1.1 * k });
      if (Math.random() < 0.6 * k) particles.emit('fire', p.pos, this._u.set(0, 1.5, 0), { scale: 0.9 * k });
    }
  }

  /** Fire-control that has the suit (the RWR's lock warning): the AA mounts. */
  *trackers(): Generator<THREE.Vector3> {
    for (const m of this.aa) if (m.part.alive && m.track > 0.3) yield m.part.pos;
  }

  /** A part was shot away: it blows, and what's left of it is scorched black. */
  partDestroyed(p: TankPart, explosions: Explosions, events: EventBus): void {
    if (this.dead || p.role === 'hull') return;
    explosions.blast(p.pos, p.role === 'engine' ? 12 : p.role === 'track' ? 9 : 6, { debris: 12, vel: this.vel });
    p.visual?.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) (o as THREE.Mesh).material = mats.charred;
    });
    switch (p.role) {
      case 'gun':
        this.gunPitch.rotation.x = 0.12;
        this.mark = null;
        events.emit('jarvis', { text: 'The main gun is out, sir. The house is safe from that, at least.' });
        break;
      case 'track':
        this.rolledDrawn = -1;
        this.spinWheels();
        events.emit('jarvis', { text: this.tracksUp === 1 ? 'A track is off, sir. She is limping.' : 'Both tracks gone. It isn’t going anywhere now.' });
        break;
      case 'engine':
        explosions.burn(p.pos, 50, 4);
        events.emit('jarvis', { text: 'The engine is burning, sir. It is dead in its tracks, and that armour won’t hold much longer.' });
        break;
      case 'aps':
        events.emit('jarvis', { text: 'Active protection is down. The missiles will get through now.' });
        break;
      case 'aa':
        events.emit('jarvis', { text: this.aa.some((m) => m.part.alive) ? 'One of its AA mounts is gone.' : 'Both AA mounts are out, sir. It can’t touch you.' });
        break;
    }
  }

  /** The hull's gone through: the ammunition cooks off and the turret goes up. */
  private brewUp(explosions: Explosions, events: EventBus): void {
    this.dead = true;
    this.deadT = 0;
    this.speed = 0;
    this.smokeT = 0;
    for (const p of this.parts) {
      if (p.alive) p.scuttled = true;
      p.alive = false;
    }
    const turretAt = this.turret.getWorldPosition(this._v);
    explosions.blast(turretAt, 24, { debris: 34, burn: true });
    explosions.blast(this.engine.pos, 14, { debris: 14, burn: true });
    explosions.burn(this.pos, WRECK_LIFE * 0.8, 6);
    this.mesh.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.material = mats.charred;
    });
    for (const g of this.glows) g.visible = false;
    // (in the hull's frame: up out of the ring, and tumbling)
    this.turretVel.set((Math.random() - 0.5) * 8, 30 + Math.random() * 8, (Math.random() - 0.5) * 8);
    this.turretSpin.set((Math.random() - 0.5) * 2.4, (Math.random() - 0.5) * 3, (Math.random() - 0.5) * 2.4);
    events.emit('jarvis', { text: 'Ammunition cook-off. That turret is going into orbit, sir.' });
  }

  private wreckUpdate(dt: number, particles: Particles, explosions: Explosions): void {
    this.deadT += dt;
    // Secondaries for a few seconds after
    if (this.deadT < 6 && Math.random() < dt * 1.4) {
      const at = this._v.set((Math.random() - 0.5) * 10, 4 + Math.random() * 3, (Math.random() - 0.5) * 26).applyMatrix4(this.body.matrixWorld);
      explosions.blast(at, 5 + Math.random() * 5, { debris: 6 });
    }
    if (!this.turretLanded) {
      const down = this._u.set(0, -1, 0).applyQuaternion(this._q2.copy(this.mesh.quaternion).invert());
      this.turretVel.addScaledVector(down, 9.81 * dt);
      this.turret.position.addScaledVector(this.turretVel, dt);
      this.turret.rotation.x += this.turretSpin.x * dt;
      this.turret.rotation.y += this.turretSpin.y * dt;
      this.turret.rotation.z += this.turretSpin.z * dt;
      const w = this.turret.getWorldPosition(this._v);
      if (this.turretVel.dot(down) > 0 && w.y < this.field.surfaceAt(w.x, w.z) + 2) {
        this.turretLanded = true;
        explosions.blast(w, 8, { debris: 10 });
        particles.burst('dust', w, 20, 14, UP, 1.2, { scale: 2.4 });
        explosions.burn(w, WRECK_LIFE * 0.6, 3);
      }
      this.mesh.updateMatrixWorld(true);
    }
    if (this.deadT > WRECK_LIFE) {
      this.gone = true;
      this.mesh.visible = false;
    }
  }

  private say(events: EventBus, key: string, text: string): void {
    if (this.said.has(key)) return;
    this.said.add(key);
    events.emit('jarvis', { text });
  }

  // ── Contact ──────────────────────────────────────────────────────────
  /** Keep the suit out of the steel: the hull as a box, the turret as a drum on it. */
  collide(p: THREE.Vector3, v: THREE.Vector3): void {
    if (this.gone || p.distanceToSquared(this.ground) > 40 * 40) return;
    const inv = this._q2.copy(this.mesh.quaternion).invert();
    const local = this._v.copy(p).sub(this.ground).applyQuaternion(inv);
    const pad = 1.2;
    let n: THREE.Vector3 | null = null;
    // The turret (while it's on): a drum on the deck
    if (!this.dead) {
      const dx = local.x - TURRET_AT.x;
      const dz = local.z - TURRET_AT.z;
      const r = Math.hypot(dx, dz);
      const R = 5 + pad;
      if (r < R && local.y > DECK - 0.5 && local.y < DECK + 3.6 + pad) {
        const side = R - r;
        const top = DECK + 3.6 + pad - local.y;
        if (top < side) {
          local.y += top;
          n = this._w.set(0, 1, 0);
        } else {
          const k = r > 1e-3 ? 1 / r : 0;
          local.x += dx * k * side;
          local.z += dz * k * side;
          n = this._w.set(dx * k, 0, dz * k);
        }
      }
    }
    // The hull
    const hw = 6.95 + pad;
    const pen = [local.x + hw, hw - local.x, local.y + pad, DECK + pad - local.y, local.z + 15.6 + pad, 16 + pad - local.z];
    if (pen.every((d) => d > 0)) {
      let best = 0;
      for (let i = 1; i < 6; i++) if (pen[i] < pen[best]) best = i;
      n = this._w.set(0, 0, 0);
      n.setComponent(Math.floor(best / 2), best % 2 ? 1 : -1);
      local.addScaledVector(n, pen[best]);
    }
    if (!n) return;
    p.copy(local.applyQuaternion(this.mesh.quaternion).add(this.ground));
    n.applyQuaternion(this.mesh.quaternion);
    const into = v.dot(n) - this.vel.dot(n);
    if (into < 0) v.addScaledVector(n, -into);
  }
}
