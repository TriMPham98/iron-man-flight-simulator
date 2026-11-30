import type { SimEvent } from './events';

/**
 * R&D: the suit's upgrades. Points are earned in the air (kills, cleared
 * waves, clean pad landings, decoyed seekers) and spent on the pad: ten
 * systems, each fitted a level at a time up to five (or on patching up the
 * house: see {@link HOUSE_REPAIR_COST}). Every level costs more
 * than the last, and the higher ones stay locked until the pilot has cleared
 * a deep enough wave.
 *
 * The systems read their numbers through a {@link SuitSpec}: multipliers on
 * their own tuning constants (1 = the stock Mark III), so a suit with
 * nothing fitted is exactly the suit as it flew before any of this.
 */

export interface SuitSpec {
  /** Share of each hit's damage the armour takes. */
  damageTaken: number;
  /** Reboots carried on top of the stock one. */
  reserves: number;
  /** Armour regeneration rate, and the quiet it waits for after a hit (×). */
  regenRate: number;
  regenDelay: number;
  /** Unibeam: seconds of beam from cold, and the time it takes to cool (×). */
  unibeamTime: number;
  unibeamCool: number;
  /** Repulsor bolt damage and the interval between shots (×). */
  repulsorDamage: number;
  repulsorInterval: number;
  /** Micro-missiles: paint time per target, reach, and a pod tube's reload (×). */
  missileLock: number;
  missileRange: number;
  rocketReload: number;
  /** Forearm launchers: a bay's reload (and the magazine's), paint time, reach (×). */
  launcherReload: number;
  launcherLock: number;
  launcherRange: number;
  /** Flares carried and the time to restock one (×). */
  flareMag: number;
  flareRestock: number;
  /** Boost: the boots' authority and the airspeed it flies to (×). */
  boostThrust: number;
  boostSpeed: number;
  /** Height the airfoils start to ice at, raised by this (m). */
  icingLift: number;
  /** Aim assist: how far out it takes a target, and the cone it snaps in (×). */
  assistRange: number;
  assistCone: number;
  /** Share of a jammer's hold on the seekers the suit shrugs off (0–1). */
  jamResist: number;
  /** Point defence: seconds between shots (0 = not fitted) and its reach (m). */
  pdInterval: number;
  pdRange: number;
  /** The house: share of each hit it takes, what a cleared wave puts back (0–1), and the odds its own battery stops an inbound round. */
  houseDamage: number;
  houseRepair: number;
  houseIntercept: number;
  /** R&D Capstone perk tiers (0 = locked, 1 = Level 3 perk, 2 = Level 5 upgraded capstone). */
  armorOverdriveTier: 0 | 1 | 2;
  reactorCapTier: 0 | 1 | 2;
  repulsorBlastTier: 0 | 1 | 2;
  missileRearAspect: 0 | 1 | 2;
  launcherClusterTier: 0 | 1 | 2;
  flareEmpTier: 0 | 1 | 2;
  machAuraTier: 0 | 1 | 2;
  sensorCritTier: 0 | 1 | 2;
  pdChainTier: 0 | 1 | 2;
  houseCiwsTier: 0 | 1 | 2;
}

/** What a cleared wave puts back on the house, by level of its defences (share of the whole). */
const HOUSE_REPAIR = [0.05, 0.06, 0.07, 0.08, 0.09, 0.10];
/** R&D to patch up one percent of the house on the pad. */
export const HOUSE_REPAIR_COST = 4;

export const STOCK_SPEC = (): SuitSpec => ({
  damageTaken: 1,
  reserves: 0,
  regenRate: 1,
  regenDelay: 1,
  unibeamTime: 1,
  unibeamCool: 1,
  repulsorDamage: 1,
  repulsorInterval: 1,
  missileLock: 1,
  missileRange: 1,
  rocketReload: 1,
  launcherReload: 1,
  launcherLock: 1,
  launcherRange: 1,
  flareMag: 1,
  flareRestock: 1,
  boostThrust: 1,
  boostSpeed: 1,
  icingLift: 0,
  assistRange: 1,
  assistCone: 1,
  jamResist: 0,
  pdInterval: 0,
  pdRange: 0,
  houseDamage: 1,
  houseRepair: HOUSE_REPAIR[0],
  houseIntercept: 0,
  armorOverdriveTier: 0,
  reactorCapTier: 0,
  repulsorBlastTier: 0,
  missileRearAspect: 0,
  launcherClusterTier: 0,
  flareEmpTier: 0,
  machAuraTier: 0,
  sensorCritTier: 0,
  pdChainTier: 0,
  houseCiwsTier: 0,
});

export type UpgradeId = 'armour' | 'reactor' | 'repulsors' | 'missiles' | 'launchers' | 'flares' | 'propulsion' | 'sensors' | 'pointDefence' | 'house';

/** One line of what an upgrade does: its label, and the value at a level (0 = stock). */
type Stat = [label: string, show: (level: number) => string];

/** Behavior-changing capstone perk unlocked at Level 3 and upgraded at Level 5. */
export interface CapstonePerk {
  readonly level: 3 | 5;
  readonly name: string;
  readonly desc: string;
}

export interface Upgrade {
  id: UpgradeId;
  name: string;
  /** Where on the suit it lives. */
  part: string;
  /** R&D price of each level, first to last. */
  costs: readonly number[];
  stats: Stat[];
  /** Behavior-changing capstone perks unlocked at Level 3 and Level 5. */
  perks: readonly [CapstonePerk, CapstonePerk];
  /** Writes the upgrade's effect at a level (1 to {@link MAX_LEVEL}) into the spec. */
  apply: (spec: SuitSpec, level: number) => void;
}

/** Capstone tier from upgrade level: 0 below L3, 1 at L3–L4, 2 at L5. */
export const capstoneTier = (level: number): 0 | 1 | 2 => (level >= 5 ? 2 : level >= 3 ? 1 : 0);

/** Levels in every system. */
export const MAX_LEVEL = 5;
/**
 * The best wave the pilot must have cleared before each level can be fitted:
 * points alone don't buy a Mark V, it has to be earned the hard way.
 */
export const LEVEL_GATE: readonly number[] = [0, 2, 4, 6, 8];
/** Each level's price, as a multiple of the first. */
const LADDER = [1, 1.8, 3, 4.5, 6.5];
const ladder = (base: number) => LADDER.map((k) => Math.round((base * k) / 10) * 10);
/** Stock at level 0 to `max` at the top level, in even steps. */
const step = (stock: number, max: number) => (level: number) => stock + ((max - stock) * level) / MAX_LEVEL;

/** Where the airfoils ice with the stock boots (m; flightModel's ICING_ALT, kept here to spare it a cycle). */
const ICING_ALT = 9000;

const pct = (k: number) => (Math.abs(k) < 0.005 ? 'STOCK' : `${k > 0 ? '+' : '−'}${Math.round(Math.abs(k) * 100)}%`);
const km = (m: number) => `${m.toFixed(1)} km`;
const sec = (v: number, d = 1) => `${v.toFixed(d)} s`;

const armourTaken = step(1, 0.6);
const armourDelay = step(1, 0.6);
/** Reboots on top of the stock one, by level. */
const ARMOUR_RESERVES = [0, 0, 1, 1, 1, 2];
const beamTime = step(1, 1.8);
const beamCool = step(1, 0.6);
const regen = step(1, 1.8);
const boltDamage = step(1, 1.45);
const boltInterval = step(1, 0.72);
const missileLock = step(1, 0.6);
const missileRange = step(1, 1.45);
const podReload = step(1, 0.55);
const bayReload = step(1, 0.55);
const bayLock = step(1, 0.55);
const bayRange = step(1, 1.4);
/** Flares carried, by level (the stock drum holds 64). */
const FLARES = [64, 72, 80, 96, 112, 128];
const flareRestock = step(1, 0.5);
const thrust = step(1, 1.3);
const topSpeed = step(1, 1.35);
const icing = step(0, 3000);
const assist = step(1, 1.6);
const eccm = step(0, 0.8);
/** Point defence, by level: seconds between shots (0 = none) and reach (m). */
const PD_INTERVAL = [0, 9, 7.5, 6, 4.5, 3];
const PD_RANGE = [0, 250, 300, 350, 420, 500];
const houseTaken = step(1, 0.65);
/** The house's own battery, by level: the odds it stops a round coming in. */
const HOUSE_INTERCEPT = [0, 0.07, 0.14, 0.21, 0.28, 0.35];

/**
 * The ten systems, five levels each. A first wave buys a first level of
 * something cheap; maxing the suit takes many long runs and a record of
 * deep waves to show for them.
 */
export const UPGRADES: readonly Upgrade[] = [
  {
    id: 'armour',
    name: 'ARMOUR',
    part: 'PLATING',
    costs: ladder(300),
    stats: [
      ['DAMAGE TAKEN', (l) => pct(armourTaken(l) - 1)],
      ['RESERVES', (l) => `${1 + ARMOUR_RESERVES[l]}`],
      ['REGEN AFTER', (l) => sec(6 * armourDelay(l))],
    ],
    perks: [
      { level: 3, name: 'REACTIVE PULSE', desc: 'Below 25% armour: auto EMP knockback + 2 s shield brace' },
      { level: 5, name: 'AUTO-NANITE SURGE', desc: 'Reactive pulse also restores +12% armour & +18% overcharge' },
    ],
    apply: (s, l) => {
      s.damageTaken = armourTaken(l);
      s.reserves = ARMOUR_RESERVES[l];
      s.regenDelay = armourDelay(l);
      s.armorOverdriveTier = capstoneTier(l);
    },
  },
  {
    id: 'reactor',
    name: 'ARC REACTOR',
    part: 'CHEST',
    costs: ladder(300),
    stats: [
      ['UNIBEAM', (l) => sec(4 * beamTime(l))],
      ['BEAM COOL', (l) => sec(7 * beamCool(l))],
      ['ARMOUR REGEN', (l) => pct(regen(l) - 1)],
    ],
    perks: [
      { level: 3, name: 'CAPACITOR SIPHON', desc: '+25% overcharge charge rate & 9.5 s 400% duration' },
      { level: 5, name: 'SUSTAINED OVERDRIVE', desc: '+50% overcharge charge rate, 10.5 s duration & faster recharge' },
    ],
    apply: (s, l) => {
      s.unibeamTime = beamTime(l);
      s.unibeamCool = beamCool(l);
      s.regenRate = regen(l);
      s.reactorCapTier = capstoneTier(l);
    },
  },
  {
    id: 'repulsors',
    name: 'REPULSORS',
    part: 'PALMS',
    costs: ladder(250),
    stats: [
      ['BOLT DAMAGE', (l) => pct(boltDamage(l) - 1)],
      ['RATE OF FIRE', (l) => pct(1 / boltInterval(l) - 1)],
    ],
    perks: [
      { level: 3, name: 'CONCUSSIVE PULSE', desc: 'Every 3rd hit triggers an 18 m concussive shock blast' },
      { level: 5, name: 'PALM SHOCKWAVE', desc: 'Every 2nd hit triggers a 32 m blast & vents beam heat' },
    ],
    apply: (s, l) => {
      s.repulsorDamage = boltDamage(l);
      s.repulsorInterval = boltInterval(l);
      s.repulsorBlastTier = capstoneTier(l);
    },
  },
  {
    id: 'missiles',
    name: 'MICRO-MISSILES',
    part: 'SHOULDERS',
    costs: ladder(250),
    stats: [
      ['PAINT TIME', (l) => pct(missileLock(l) - 1)],
      ['REACH', (l) => km(3.2 * missileRange(l))],
      ['POD RELOAD', (l) => pct(podReload(l) - 1)],
    ],
    perks: [
      { level: 3, name: 'WIDE-ASPECT PAINT', desc: '42° helmet lock cone for effortless high-G tracking' },
      { level: 5, name: '360° HELMET LOCK', desc: 'Full spherical rear-aspect lock — paint pursuers behind you' },
    ],
    apply: (s, l) => {
      s.missileLock = missileLock(l);
      s.missileRange = missileRange(l);
      s.rocketReload = podReload(l);
      s.missileRearAspect = capstoneTier(l);
    },
  },
  {
    id: 'launchers',
    name: 'FOREARM LAUNCHERS',
    part: 'FOREARMS',
    costs: ladder(250),
    stats: [
      ['BAY RELOAD', (l) => pct(bayReload(l) - 1)],
      ['PAINT TIME', (l) => pct(bayLock(l) - 1)],
      ['REACH', (l) => km(4.5 * bayRange(l))],
    ],
    perks: [
      { level: 3, name: 'SHRAPNEL WARHEAD', desc: '+35% blast radius & destabilizing shockwave on impact' },
      { level: 5, name: 'TANDEM CLUSTER', desc: 'Secondary proximity airburst hits nearby hostiles within 45 m' },
    ],
    apply: (s, l) => {
      s.launcherReload = bayReload(l);
      s.launcherLock = bayLock(l);
      s.launcherRange = bayRange(l);
      s.launcherClusterTier = capstoneTier(l);
    },
  },
  {
    id: 'flares',
    name: 'COUNTERMEASURES',
    part: 'HIPS',
    costs: ladder(150),
    stats: [
      ['FLARES', (l) => `${FLARES[l]}`],
      ['RESTOCK', (l) => sec(flareRestock(l), 2)],
    ],
    perks: [
      { level: 3, name: 'SMART CHAFF SCREEN', desc: 'Flare salvos push back & destabilize close pursuing drones' },
      { level: 5, name: 'EMP FLARE CURTAIN', desc: 'Salvos emit an EMP snap that detonates seekers within 45 m' },
    ],
    apply: (s, l) => {
      s.flareMag = FLARES[l] / FLARES[0];
      s.flareRestock = flareRestock(l);
      s.flareEmpTier = capstoneTier(l);
    },
  },
  {
    id: 'propulsion',
    name: 'PROPULSION',
    part: 'BOOTS',
    costs: ladder(400),
    stats: [
      ['BOOST THRUST', (l) => pct(thrust(l) - 1)],
      ['TOP SPEED', (l) => `M ${(1.5 * topSpeed(l)).toFixed(2)}`],
      ['ICES AT', (l) => km((ICING_ALT + icing(l)) / 1000)],
    ],
    perks: [
      { level: 3, name: 'TRANSONIC RAM SHIELD', desc: 'Wider +40% kinetic ramming & 45 m Mach-boost shock pulses' },
      { level: 5, name: 'MACH 2.0 SUPERCRUISE', desc: 'Mach 2.0 shock pulse shatters up to 2 seekers (1.6 s cd) & scatters drones' },
    ],
    apply: (s, l) => {
      s.boostThrust = thrust(l);
      s.boostSpeed = topSpeed(l);
      s.icingLift = icing(l);
      s.machAuraTier = capstoneTier(l);
    },
  },
  {
    id: 'sensors',
    name: 'SENSORS',
    part: 'HELMET',
    costs: ladder(150),
    stats: [
      ['ASSIST RANGE', (l) => km(1.8 * assist(l))],
      ['ASSIST CONE', (l) => `${(4.5 * assist(l)).toFixed(1)}°`],
      ['JAM RESIST', (l) => (l ? `${Math.round(eccm(l) * 100)}%` : 'NONE')],
    ],
    perks: [
      { level: 3, name: 'WEAK-POINT TELEMETRY', desc: '+12% precision damage on assisted & +20% on weak-point targets' },
      { level: 5, name: 'PREDICTIVE LOCK SUITE', desc: '+20% precision damage & +40% bonus on iced / open-bay weak-points' },
    ],
    apply: (s, l) => {
      s.assistRange = assist(l);
      s.assistCone = assist(l);
      s.jamResist = eccm(l);
      s.sensorCritTier = capstoneTier(l);
    },
  },
  {
    // A collar laser that burns down a round coming in (a seeker on the
    // suit, or one bound for the house that passes within its reach)
    id: 'pointDefence',
    name: 'POINT DEFENCE',
    part: 'COLLAR',
    costs: ladder(350),
    stats: [
      ['SHOT EVERY', (l) => (l ? sec(PD_INTERVAL[l]) : 'NOT FITTED')],
      ['REACH', (l) => (l ? `${PD_RANGE[l]} m` : '—')],
    ],
    perks: [
      { level: 3, name: 'DUAL-BEAM COLLAR', desc: 'Burns down up to 2 inbound seekers per firing cycle' },
      { level: 5, name: 'ACTIVE INTERCEPT GRID', desc: 'Also zaps enemy drones inside 180 m with defensive arc bolts' },
    ],
    apply: (s, l) => {
      s.pdInterval = PD_INTERVAL[l];
      s.pdRange = PD_RANGE[l];
      s.pdChainTier = capstoneTier(l);
    },
  },
  {
    id: 'house',
    name: 'HOUSE DEFENCES',
    part: 'MALIBU',
    costs: ladder(300),
    stats: [
      ['DAMAGE TAKEN', (l) => pct(houseTaken(l) - 1)],
      ['REPAIR / WAVE', (l) => `+${Math.round(HOUSE_REPAIR[l] * 100)}%`],
      ['INTERCEPTS', (l) => (l ? `${Math.round(HOUSE_INTERCEPT[l] * 100)}%` : 'NONE')],
    ],
    perks: [
      { level: 3, name: 'MALIBU CIWS TURRETS', desc: 'A roof-silo CIWS gun rises to shred bombers and drones (650 m)' },
      { level: 5, name: 'STARK PERIMETER GRID', desc: 'A second roof gun covers the west wing; both get cyan perimeter rings, 900 m range & faster fire' },
    ],
    apply: (s, l) => {
      s.houseDamage = houseTaken(l);
      s.houseRepair = HOUSE_REPAIR[l];
      s.houseIntercept = HOUSE_INTERCEPT[l];
      s.houseCiwsTier = capstoneTier(l);
    },
  },
];

/** R&D points for what the pilot does. */
export const AWARD = {
  drone: 10,
  interceptor: 20,
  jammer: 30,
  bomber: 40,
  sam: 25,
  /** Each part of a frigate shot off it, and the ship going under. */
  ship: 15,
  frigate: 100,
  /** Each piece shot off the dreadnought, and the thing itself coming down. */
  boss: 20,
  dreadnought: 300,
  /** Each piece shot off the siege tank, and the tank itself going up. */
  tank: 20,
  siegeTank: 250,
  /** Supersonic Hammer drone. */
  hammer: 250,
  /** A cleared wave: the base plus this × its number, and half as much again with no hit taken. */
  waveBase: 40,
  wave: 30,
  /** Pad landings by grade, once the suit has been up long enough to have flown somewhere. */
  bullseye: 20,
  centred: 10,
  onPad: 5,
  decoy: 5,
  /** The first time through the barrier on each flight. */
  sonicBoom: 10,
  /** Physics-combat bonuses: hero-landing shockwave kill, high-speed kinetic ram, icing crash kill, bomber payload chain-detonation. */
  heroSlam: 30,
  kineticRam: 25,
  iceKill: 25,
  payloadDetonation: 45,
} as const;
/** What the award for a kill is called, where the kind's own name won't do. */
const DOWNED: Partial<Record<string, string>> = { frigate: 'WARSHIP SUNK', boss: 'DREADNOUGHT SYSTEM OUT', dreadnought: 'DREADNOUGHT DOWN', hammer: 'HAMMER DRONE DOWN', tank: 'SIEGE TANK SYSTEM OUT', siegeTank: 'SIEGE TANK DOWN' };
/** A landing only pays after this long in the air (s): no hopping on the pad for points. */
export const LANDING_MIN_AIR = 30;

export interface UpgradeState {
  rd: number;
  /** Each system's level fitted (0 = stock). */
  level: Record<UpgradeId, number>;
  /** All the R&D ever earned (for the record). */
  earned: number;
  /** The deepest wave ever cleared: what unlocks the higher levels. */
  best: number;
}

const none = (): Record<UpgradeId, number> => Object.fromEntries(UPGRADES.map((u) => [u.id, 0])) as Record<UpgradeId, number>;
export const FRESH_STATE = (): UpgradeState => ({ rd: 0, level: none(), earned: 0, best: 0 });

/** The storage the ledger keeps itself in (localStorage in the page). */
export interface Store {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
}

const STORE = 'mk3-flight-rd';

/** Why a purchase was refused, or null when it went through. */
export type RefitRefusal = 'cost' | 'max' | 'locked' | null;

export class Upgrades {
  readonly state: UpgradeState;
  /** The live spec the suit's systems read (mutated in place on every change). */
  readonly spec = STOCK_SPEC();
  /** Difficulty / mode R&D payout multiplier applied to combat/wave/physics/decoy events. */
  rdMultiplier = 1;
  private readonly changed: Array<() => void> = [];
  /** Called with each award (points, what for), for the HUD. */
  onAward: (points: number, reason: string) => void = () => {};
  /** Sim time the suit last left the ground, a hit since the wave began, the flight's sonic boom paid, auto-land on this flight. */
  private tookOff = -Infinity;
  private hitThisWave = false;
  private boomPaid = false;
  private autoLanded = false;

  constructor(private readonly store: Store | null = safeStorage()) {
    this.state = load(store);
    this.resolve();
  }

  /** Called whenever the points, the upgrades or the spec change. */
  onChange(fn: () => void): void {
    this.changed.push(fn);
  }

  /** Levels fitted so far, across every system. */
  get fitted(): number {
    return UPGRADES.reduce((n, u) => n + this.state.level[u.id], 0);
  }

  /** Some system's next level is unlocked and within the points banked. */
  get affordable(): boolean {
    return UPGRADES.some((u) => this.why(u.id) === null);
  }

  /** The next level's price, or null with the system maxed. */
  cost(id: UpgradeId): number | null {
    const l = this.state.level[id];
    return l < MAX_LEVEL ? UPGRADES.find((u) => u.id === id)!.costs[l] : null;
  }

  /** The wave still to clear before the next level unlocks, or null when it's open (or maxed). */
  lockedUntil(id: UpgradeId): number | null {
    const l = this.state.level[id];
    return l < MAX_LEVEL && this.state.best < LEVEL_GATE[l] ? LEVEL_GATE[l] : null;
  }

  /** Buys and fits a system's next level. */
  buy(id: UpgradeId): RefitRefusal {
    const no = this.why(id);
    if (no) return no;
    this.state.rd -= this.cost(id)!;
    this.state.level[id]++;
    this.commit();
    return null;
  }

  /** Why the next level can't be bought now, or null when it can. */
  private why(id: UpgradeId): RefitRefusal {
    const cost = this.cost(id);
    if (cost === null) return 'max';
    if (this.lockedUntil(id) !== null) return 'locked';
    return this.state.rd < cost ? 'cost' : null;
  }

  /** Takes points off the ledger for something other than a level (house repairs); false when there aren't enough. */
  spend(points: number): boolean {
    points = Math.ceil(points);
    if (points <= 0 || this.state.rd < points) return false;
    this.state.rd -= points;
    this.commit();
    return true;
  }

  earn(points: number, reason: string): void {
    if (points <= 0) return;
    this.state.rd += points;
    this.state.earned += points;
    this.commit();
    this.onAward(points, reason);
  }

  private scaleAward(pts: number): number {
    return this.rdMultiplier === 1 ? pts : Math.round(pts * this.rdMultiplier);
  }

  /** Pays out on the sim's events. */
  event(e: SimEvent): void {
    switch (e.kind) {
      case 'destroyed': {
        const kind = e.text as keyof typeof AWARD;
        const pts = AWARD[kind];
        if (typeof pts === 'number') this.earn(this.scaleAward(pts), DOWNED[kind] ?? `${kind.toUpperCase()} DOWN`);
        break;
      }
      case 'waveStart':
        this.hitThisWave = false;
        break;
      case 'hitArmor':
        this.hitThisWave = true;
        break;
      case 'waveClear': {
        const n = e.value ?? 1;
        // (the record moves before the payout, so the bay sees it as the points land)
        this.state.best = Math.max(this.state.best, n);
        const base = AWARD.waveBase + AWARD.wave * n;
        const pts = this.hitThisWave ? base : Math.round(base * 1.5);
        this.earn(this.scaleAward(pts), this.hitThisWave ? `WAVE ${n} CLEAR` : `WAVE ${n} · UNTOUCHED`);
        break;
      }
      case 'takeoff':
        this.tookOff = e.t;
        this.boomPaid = false;
        this.autoLanded = false;
        break;
      case 'autoLand':
        if (e.value) this.autoLanded = true;
        break;
      case 'padLanding': {
        const grade = e.text as 'bullseye' | 'centred' | 'onPad';
        if (!this.autoLanded && e.t - this.tookOff >= LANDING_MIN_AIR && grade in AWARD) {
          this.earn(this.scaleAward(AWARD[grade]), grade === 'onPad' ? 'ON THE PAD' : `${grade.toUpperCase()} LANDING`);
        }
        // (one payout a flight)
        this.tookOff = Infinity;
        break;
      }
      case 'missileDecoyed':
        this.earn(this.scaleAward(AWARD.decoy), 'DECOYED');
        break;
      case 'sonicBoom':
        if (!this.boomPaid) {
          this.boomPaid = true;
          this.earn(this.scaleAward(AWARD.sonicBoom), 'MACH 1');
        }
        break;
      case 'heroSlam':
        this.earn(this.scaleAward(AWARD.heroSlam * Math.max(1, e.value ?? 1)), 'SHOCKWAVE SLAM');
        break;
      case 'kineticRam':
        this.earn(this.scaleAward(AWARD.kineticRam), 'KINETIC RAM');
        break;
      case 'iceKill':
        this.earn(this.scaleAward(AWARD.iceKill), 'ICING KILL');
        break;
      case 'payloadDetonation':
        this.earn(this.scaleAward(AWARD.payloadDetonation + Math.max(0, e.value ?? 0) * 15), 'PAYLOAD CHAIN-DETONATION');
        break;
    }
  }

  /** Wipes the ledger (tests, or a fresh start). */
  reset(): void {
    Object.assign(this.state, FRESH_STATE());
    this.commit();
  }

  private resolve(): void {
    Object.assign(this.spec, STOCK_SPEC());
    for (const u of UPGRADES) if (this.state.level[u.id] > 0) u.apply(this.spec, this.state.level[u.id]);
  }

  private commit(): void {
    this.resolve();
    try {
      this.store?.setItem(STORE, JSON.stringify(this.state));
    } catch {
      /* private mode */
    }
    for (const fn of this.changed) fn();
  }
}

function safeStorage(): Store | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

/** The saved ledger, cleaned up: unknown upgrades dropped, levels clamped (a save from the buy-once ledger keeps each upgrade as its first level). */
function load(store: Store | null): UpgradeState {
  const s = FRESH_STATE();
  let saved: { rd?: unknown; earned?: unknown; best?: unknown; level?: Record<string, unknown>; owned?: Record<string, unknown> } | null = null;
  try {
    saved = JSON.parse(store?.getItem(STORE) ?? 'null');
  } catch {
    saved = null;
  }
  if (!saved || typeof saved !== 'object') return s;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(1e9, Math.max(0, Math.floor(v))) : 0);
  s.rd = num(saved.rd);
  s.earned = num(saved.earned);
  s.best = num(saved.best);
  for (const u of UPGRADES) {
    const v = saved.level ? saved.level[u.id] : saved.owned?.[u.id];
    s.level[u.id] = v === true ? 1 : Math.min(MAX_LEVEL, num(v));
  }
  return s;
}
