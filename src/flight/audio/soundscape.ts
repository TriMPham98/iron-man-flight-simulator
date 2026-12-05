import * as THREE from 'three';
import type { Combat } from '../combat/combat';
import type { SuitVariant } from '../net/protocol';
import type { SimEvent } from '../sim/events';
import { G_LIMIT, type FlightModel } from '../sim/flightModel';
import type { HudCue } from '../ui/hud';
import { SPEED_OF_SOUND } from '../world/config';
import type { Emitter, GameAudio, Loop } from './gameAudio';

/**
 * What the sim sounds like: every event mapped to its recordings, and the
 * loops (boots, wind, beam, drone engines, the missile warning) steered from
 * the flight state each frame. One sonic family — metal and sub — over the
 * project's own suit library (thrusters, servos, repulsors) and the CC0
 * kit (see public/sounds/flight/CREDITS.md).
 */

const LIB = '/sounds/';
const KIT = '/sounds/flight/';

export const SFX = {
  // Suit (project library)
  thrusterBurn: `${LIB}thruster-burn.mp3`,
  thrusterIgnite: `${LIB}thruster-ignite.mp3`,
  touchdown: `${LIB}touchdown.mp3`,
  footstep: `${LIB}footstep.mp3`,
  repulsor: `${LIB}repulsor.mp3`,
  impact: `${LIB}impact.mp3`,
  metalClang: `${LIB}metal-clang.mp3`,
  servoWhir: `${LIB}servo-whir.mp3`,
  weaponDeploy: `${LIB}weapon-deploy.mp3`,
  weaponLock: `${LIB}weapon-lock.mp3`,
  weaponStow: `${LIB}weapon-stow.mp3`,
  sparkCrackle: `${LIB}spark-crackle.mp3`,
  steamRelease: `${LIB}steam-release.mp3`,
  electricMotor: `${LIB}electric-motor.mp3`,
  metalResonate: `${LIB}metal-resonate.mp3`,
  unclampDry: `${LIB}unclamp-dry.mp3`,
  // War Machine heavy mechanical hardware (project library)
  ratchet: `${LIB}ratchet.mp3`,
  metalSliding: `${LIB}metal-sliding.mp3`,
  metalTighten: `${LIB}metal-tighten.mp3`,
  steamHiss: `${LIB}steam-hiss.mp3`,
  // Combat and air (CC0 kit, picked by eye from their spectrograms)
  explosionNear: `${KIT}explosion-near.mp3`,
  explosionSub: `${KIT}explosion-sub.mp3`,
  explosionHuge: `${KIT}explosion-huge.mp3`,
  sonicBoomNear: `${KIT}sonic-boom-near.mp3`,
  sonicBoomFar: `${KIT}sonic-boom-far.mp3`,
  heroThud: `${KIT}hero-thud.mp3`,
  deepBoom: `${KIT}deep-boom.mp3`,
  rocket1: `${KIT}rocket-1.mp3`,
  rocket2: `${KIT}rocket-2.mp3`,
  flyby: `${KIT}flyby.mp3`,
  strafeDash: `${KIT}strafe-dash.mp3`,
  charge: `${KIT}charge.mp3`,
  repulsorZap: `${KIT}repulsor-zap.mp3`,
  // HUD: a seeker's growl and lock tone, the RWR's pulse, the HUD's chimes
  lockTick: `${KIT}lock-tick.mp3`,
  lockTone: `${KIT}lock-tone.mp3`,
  seekerGrowl: `${KIT}seeker-growl.mp3`,
  rwrPulse: `${KIT}rwr-pulse.mp3`,
  rwrChirp: `${KIT}rwr-chirp.mp3`,
  killConfirm: `${KIT}kill-confirm.mp3`,
  jarvisBlip: `${KIT}jarvis-blip.mp3`,
  waveStart: `${KIT}wave-start.mp3`,
  waveClear: `${KIT}wave-clear.mp3`,
  ping1: `${KIT}ping-1.mp3`,
  ping2: `${KIT}ping-2.mp3`,
  ping3: `${KIT}ping-3.mp3`,
  ping4: `${KIT}ping-4.mp3`,
  flarePop: `${KIT}flare-pop.mp3`,
  gun: `${KIT}gun.mp3`,
  // A round glancing off the plates: the steel ringing on
  bulletRing: `${KIT}bullet-ring.mp3`,
  // The frigate's Phalanx: the buzz-saw (sliced) and its echo off the land
  ciwsBurst: `${KIT}ciws-burst.mp3`,
  ciwsTail: `${KIT}ciws-tail.mp3`,
  splash: `${KIT}splash.mp3`,
  splashBig: `${KIT}splash-big.mp3`,
  samLaunch: `${KIT}sam-launch.mp3`,
  // An enemy seeker: the motor lighting off the rail, its roar in flight,
  // and the air torn open as one goes by close
  missileIgnite: `${KIT}missile-ignite.mp3`,
  missileMotor: `${KIT}missile-motor.mp3`,
  missilePass: `${KIT}missile-pass.mp3`,
  wind: `${KIT}wind.mp3`,
  jet: `${KIT}jet.mp3`,
  jetLoop: `${KIT}jet-loop.mp3`,
  buffet: `${KIT}buffet.mp3`,
  // The world under a low pass: open sea, the coast's breakers, wind in the
  // trees on the hills, white water thrashed up by the boots
  sea: `${KIT}sea.mp3`,
  surf: `${KIT}surf.mp3`,
  trees: `${KIT}trees.mp3`,
  spray: `${KIT}spray.mp3`,
} as const;

/** Rounds hitting the suit: eight takes of bullets on steel, one event each. */
const BULLET_HITS = [1, 2, 3, 4, 5, 6, 7, 8].map((i) => `${KIT}bullet-hit-${i}.mp3`);
/** A round going by within a few metres: its supersonic snap (whip cracks). */
const BULLET_CRACKS = [1, 2, 3, 4].map((i) => `${KIT}bullet-crack-${i}.mp3`);

type Seeker = Combat['missiles']['live'][number];

/** Seekers heard by their motors past this (m): the nearest {@link MOTORS}. */
const MOTOR_RANGE = 2000;
const MOTORS = 3;
/** A seeker going by inside this (m) tears the air past the ears. */
const PASS_MISS = 45;
/** Peaks into the pass takes (s): the bright tear, and the long body under it. */
const PASS_PEAK = 0.135;
const FLYBY_PEAK = 0.5;
const FLYBY_RATE = 1.3;
const ZERO = new THREE.Vector3();

/** Points on the ring sampled round the ear for sea vs land. */
const RING = 8;

/**
 * Where the suit has been (s, sim clock): an observer hears it from where it
 * *was* when the sound left it, so the ear needs the last few seconds.
 */
class Track {
  private readonly t: number[] = [];
  private readonly p: THREE.Vector3[] = [];
  private head = 0;
  private n = 0;
  constructor(private readonly size = 512) {
    for (let i = 0; i < size; i++) {
      this.t.push(0);
      this.p.push(new THREE.Vector3());
    }
  }

  push(t: number, at: THREE.Vector3): void {
    this.head = (this.head + 1) % this.size;
    this.t[this.head] = t;
    this.p[this.head].copy(at);
    this.n = Math.min(this.size, this.n + 1);
  }

  /** Position at time t (held at the ends of the record). */
  at(t: number, out: THREE.Vector3): THREE.Vector3 {
    if (!this.n) return out.set(0, 0, 0);
    let i = this.head;
    for (let k = 0; k < this.n - 1; k++) {
      const j = (i - 1 + this.size) % this.size;
      if (this.t[j] <= t) {
        const span = this.t[i] - this.t[j];
        const u = span > 1e-6 ? THREE.MathUtils.clamp((t - this.t[j]) / span, 0, 1) : 1;
        return out.copy(this.p[j]).lerp(this.p[i], u);
      }
      i = j;
    }
    return out.copy(this.p[i]);
  }
}

/** Least time between two plays of a state-change sound (s). */
const DEBOUNCE: Partial<Record<SimEvent['kind'], number>> = {
  takeoff: 0.4,
  footstep: 0.12,
  landed: 0.4,
  touchdown: 0.4,
  heroLanding: 0.4,
  padLanding: 0.4,
  splash: 0.15,
  skip: 0.15,
  boostStart: 0.3,
  ricochet: 0.08,
};

const pick = <T>(xs: readonly T[]): T => xs[Math.floor(Math.random() * xs.length)];

/**
 * The audio engine as the other pilot's suit may use it: through the air
 * only. Its cockpit cues (the HUD bus) are theirs, not ours, so they're
 * dropped, and it never moves or muffles the listener.
 */
function outsideOnly(audio: GameAudio): GameAudio {
  return new Proxy(audio, {
    get(target, key) {
      if (key === 'play') return (url: string, o: { ui?: boolean } = {}) => (o.ui ? null : target.play(url, o));
      if (key === 'loop') return (url: string, o: { ui?: boolean } = {}) => (o.ui ? null : target.loop(url, o));
      if (key === 'setListener' || key === 'muffle') return () => {};
      const v = Reflect.get(target, key, target);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
}

export class Soundscape {
  /** Active suit chassis: shifts War Machine's weapons & thrusters into a heavier, mechanical-ballistic sibling timbre. */
  variant: SuitVariant = 'ironman';
  private thrust: Loop | null = null;
  private boost: Loop | null = null;
  private wind: Loop | null = null;
  private beam: Loop | null = null;
  /** The airstream shaking the flared brakes (X). */
  private buffet: Loop | null = null;
  private engines: Array<{ loop: Loop; id: number }> = [];
  /** Motors on the nearest enemy seekers. */
  private motors: Array<{ loop: Loop; s: Seeker | null }> = [];
  /** Seekers already heard going by (one pass each). */
  private readonly passed = new WeakSet<Seeker>();
  private readonly _s = new THREE.Vector3();
  private readonly _sv = new THREE.Vector3();
  /** The seeker painting targets (missiles, launchers): growl, then the solid tone. */
  private growl: Loop | null = null;
  private lockTone: Loop | null = null;
  private warnT = 0;
  /** Next of the RWR's lock beeps (a radar holding the suit, nothing in the air yet). */
  private lockT = 0;
  private readonly _l = new THREE.Vector3();
  /** The last round on the armour: when (sim s), and which take it was. */
  private lastBullet = -99;
  private lastBulletTake = -1;
  /** War Machine shoulder Vulcan CIWS buzz-saw crossfade & impact throttle timestamps (sim s). */
  private lastWmCiws = -99;
  private lastWmHit = -99;
  private lastWmCannonHit = -99;
  private readonly _r = new THREE.Vector3();
  private readonly _c = new THREE.Vector3();
  private started = false;
  private rocketSide = 0;
  /** When each state-change sound last played (s, sim time). */
  private readonly lastAt = new Map<string, number>();
  private readonly _v = new THREE.Vector3();
  private readonly _w = new THREE.Vector3();
  /** The air torn open by a fast pass (heard from outside only). */
  private roar: Loop | null = null;
  /** The suit's own loops, heard as the pilot (in the suit) … */
  private onboard: GainNode | null = null;
  /** … or through the air from a camera standing off (see {@link Emitter}). */
  private air: Emitter | null = null;
  private readonly track = new Track();
  /** Sound clock (s): the frames' dt summed. */
  private now = 0;
  /** 0 = the pilot's ears, 1 = the camera's (smoothed: views crossfade). */
  private observer = 0;
  /** An outside camera is ahead of a supersonic suit, outside its Mach cone. */
  private coneArmed = false;
  /** Where the ears were last frame. */
  private readonly ear = new THREE.Vector3();
  private lastBoom = -99;
  /** The wingman's Mach cone (multiplayer): armed while the ear is still ahead of it. */
  private wingArmed = false;
  private wingLastBoom = -99;
  private readonly _wr = new THREE.Vector3();
  /** The helmet view is the pilot's own ears. */
  /** External muffle floor (0 = open air, >0 = enclosed launch shaft opening up on exit). */
  muffleFloor = 0;
  private helmet = false;
  /** The ground under the ears: open sea, breakers on the coast, wind in the trees. */
  private sea: Loop | null = null;
  private surf: Loop | null = null;
  private trees: Loop | null = null;
  /** The boots skimming the sea (the suit's own, like the thrust). */
  private spray: Loop | null = null;
  /** Share of the ground round the ears that is sea (0–1, smoothed). */
  private water = 0;
  /** The ears' height above the ground or sea (m, smoothed). */
  private earHeight = 100;
  /** Ridge passes: the clearance last frame, and the lowest since it began falling. */
  private lastClear = Infinity;
  private dipLow = Infinity;
  private lastRidge = -99;

  /**
   * `remote`: the other pilot's suit in multiplayer, heard only as an outside
   * camera hears a suit (the cinematic mix: its burn, boost, roar and weapons
   * through the air, distance, delay and Doppler included). It never owns the
   * listener, the cockpit's warnings or the ambience: those are this pilot's.
   */
  private readonly audio: GameAudio;

  constructor(
    audio: GameAudio,
    private readonly remote = false,
  ) {
    this.audio = remote ? outsideOnly(audio) : audio;
  }

  static coreFiles(): string[] {
    return [
      SFX.thrusterBurn,
      SFX.thrusterIgnite,
      SFX.wind,
      SFX.sea,
      SFX.surf,
      SFX.trees,
      SFX.spray,
      SFX.jetLoop,
      SFX.buffet,
      SFX.jarvisBlip,
      SFX.steamRelease,
    ];
  }

  static files(): string[] {
    return [...Object.values(SFX), ...BULLET_HITS, ...BULLET_CRACKS];
  }

  /**
   * The other pilot's suit, per frame (a `remote` soundscape): its loops
   * from where it flies, heard at the ears {@link ear} the local mix set.
   */
  updateRemote(dt: number, m: FlightModel, ear: THREE.Vector3, opts: { visible: boolean; beamOn: boolean; mode?: string; overcharge?: boolean; down?: boolean }): void {
    const A = this.audio;
    if (!A.ready) return;
    this.now += dt;
    this.observer = 1;
    this.start();
    const ctx = A.ctx;
    if (ctx && this.onboard) this.onboard.gain.setTargetAtTime(0, ctx.currentTime, 0.05);
    this.track.push(this.now, m.pos);
    // (ahead of a supersonic suit's Mach cone it isn't heard yet)
    let gate = opts.visible ? 1 : 0;
    if (gate && m.mach > 1.0 && m.speed > 1) {
      const r = this._w.copy(ear).sub(m.pos);
      const ahead = -r.dot(m.vel) / (r.length() * m.speed + 1e-6);
      gate = ahead > Math.sqrt(1 - 1 / (m.mach * m.mach)) ? 1 : 0;
    }
    this.ear.copy(ear);
    this.air?.update(this.track, this.now, ear, opts.visible ? 1 : 0, gate);
    const on = opts.visible && !opts.down ? 1 : 0;
    const thr = m.throttle;
    const wmPitch = this.variant === 'warmachine' ? 0.88 : 1;
    const modePitch = opts.overcharge ? 1.09 : opts.mode === 'THRUST' ? 1.06 : opts.mode === 'SHIELDS' ? 0.95 : 1;
    const modeGain = opts.overcharge ? 1.12 : opts.mode === 'THRUST' ? 1.08 : 1;
    this.thrust?.set(on * (m.grounded ? 0 : (0.15 + 0.9 * thr) * modeGain), (0.82 + 0.42 * thr) * wmPitch * modePitch, 16000);
    this.boost?.set(on * (m.boosting ? 0.55 * modeGain : 0), (1.35 + 0.2 * thr) * wmPitch * modePitch, 11000);
    const tear = THREE.MathUtils.smoothstep(m.speed, 40, 320);
    this.roar?.set(opts.visible ? tear * (0.9 + 0.5 * (m.boosting ? 1 : 0)) : 0, 0.85 + 0.3 * tear);
    const q = THREE.MathUtils.smoothstep(m.speed, 6, 140);
    const pull = THREE.MathUtils.smoothstep(m.gLoad, 4, G_LIMIT);
    this.buffet?.set(on * Math.max(m.airbrake * 1.1, pull * 0.5) * q, 0.72 + 0.38 * q, 900 + 5000 * q);
    this.beam?.set(on && opts.beamOn ? 0.6 : 0, 1.9, opts.beamOn ? 9000 : 2000);
    this.spray?.set(0, 1);
  }

  /**
   * Start / progressively attach loops as their buffers decode (safe to call
   * repeatedly until every loop is live, so audio starts immediately without
   * waiting on all ~75 combat files to decode).
   */
  start(): void {
    if (this.started || !this.audio.ready) return;
    const A = this.audio;
    // Everything the suit itself makes splits two ways: the pilot's mix
    // and the air path to an outside camera (crossfaded by view)
    this.onboard ??= A.bus();
    this.air ??= A.emitter(22);
    const out = this.onboard && this.air ? [this.onboard, this.air.input] : undefined;
    this.thrust ??= A.loop(SFX.thrusterBurn, { start: 0.9, end: 4.4, out });
    this.boost ??= A.loop(SFX.thrusterBurn, { start: 1.4, end: 3.9, out });
    this.wind ??= A.loop(SFX.wind);
    this.beam ??= A.loop(SFX.thrusterBurn, { start: 1.0, end: 3.0, out });
    this.buffet ??= A.loop(SFX.buffet, { out });
    this.roar ??= A.loop(SFX.jetLoop, { out: this.air ? [this.air.input] : undefined });
    this.spray ??= A.loop(SFX.spray, { out });
    if (this.remote) {
      if (this.thrust && this.boost && this.wind && this.beam && this.buffet && this.roar && this.spray) {
        this.started = true;
      }
      return;
    }
    this.sea ??= A.loop(SFX.sea);
    this.surf ??= A.loop(SFX.surf);
    this.trees ??= A.loop(SFX.trees);
    this.growl ??= A.loop(SFX.seekerGrowl, { ui: true });
    this.lockTone ??= A.loop(SFX.lockTone, { ui: true });
    if (
      this.thrust &&
      this.boost &&
      this.wind &&
      this.beam &&
      this.buffet &&
      this.roar &&
      this.spray &&
      this.sea &&
      this.surf &&
      this.trees &&
      this.growl &&
      this.lockTone
    ) {
      this.started = true;
    }
  }

  /** Watching from a camera off the suit (flyby, planted, title). */
  private get outside(): boolean {
    return this.observer > 0.5;
  }

  /**
   * The boom as a standing-off camera gets it the moment the Mach cone
   * sweeps over it: the DCS boom heard from far off — the bow and tail
   * cracks, then the long rumble rolling back off the hills — however
   * close the pass, so the cinematic shots sound like a jet heard from the ground.
   */
  private distantBoom(at: THREE.Vector3): void {
    const A = this.audio;
    if (this.now - this.lastBoom < 1.5) return;
    this.lastBoom = this.now;
    A.play(SFX.sonicBoomFar, { at, ref: 60, propagate: false, gain: 1.4, echo: 0.4 });
  }

  /**
   * The other pilot's sonic boom (multiplayer), heard the way a jet's is
   * from the ground: nothing while the ear is ahead of their Mach cone, then
   * the double crack the instant the cone sweeps over it — wherever this
   * pilot is looking from, the helmet included (it's not their own noise).
   * Called each frame with the wingman's state (null: none in the air).
   */
  wingman(pos: THREE.Vector3 | null, vel: THREE.Vector3, mach: number): void {
    const A = this.audio;
    if (!A.ready || !pos || mach <= 1 || vel.lengthSq() < 1) {
      this.wingArmed = false;
      return;
    }
    const r = this._wr.copy(this.ear).sub(pos);
    const d = r.length();
    const ahead = -r.dot(vel) / (d * vel.length() + 1e-6);
    const inCone = ahead > Math.sqrt(1 - 1 / (mach * mach));
    if (!inCone) this.wingArmed = true;
    else if (this.wingArmed) {
      this.wingArmed = false;
      if (this.now - this.wingLastBoom > 1.5 && d < 9000) {
        this.wingLastBoom = this.now;
        // (a shock front arriving: no travel delay, and it carries a long way)
        const near = d < 350;
        A.play(near ? SFX.sonicBoomNear : SFX.sonicBoomFar, { at: pos, ref: near ? 120 : 900, propagate: false, gain: near ? 1.2 : 1.5, echo: 0.45 });
      }
    }
  }

  /** The sea: the slap, the body going in, spray coming down after. */
  private splash(at: THREE.Vector3, speed: number): void {
    const A = this.audio;
    const k = THREE.MathUtils.clamp((speed - 2) / 40, 0, 1);
    A.play(k > 0.5 ? SFX.splashBig : SFX.splash, { at, gain: Math.min(1.3, 0.45 + 0.9 * k), ref: 12, vary: 0.06 });
    if (k > 0.25) {
      // Weight hitting water is a thump under the slap
      A.play(SFX.heroThud, { at, gain: 0.25 + 0.6 * k, rate: 0.7, lowpass: 900, ref: 12 });
      A.play(SFX.explosionSub, { at, gain: 0.3 * k, lowpass: 220, ref: 14 });
    }
    // The spray falling back
    if (k > 0.15) A.play(SFX.splash, { at, gain: 0.2 + 0.35 * k, rate: 1.25, vary: 0.08, ref: 12, delay: 0.35 + 0.25 * k, lowpass: 9000 });
  }

  /**
   * A round on the armour. The frigate's gun lands up to twenty a second:
   * each a different take of a bullet on steel (never the same one twice
   * running), some ringing the plate on, and under them the knock of the hit
   * through the shell — heavier in the helmet, where the pilot is inside it.
   */
  private bulletHit(at: THREE.Vector3, t: number): void {
    const A = this.audio;
    if (t >= this.lastBullet && t - this.lastBullet < 0.03) return;
    this.lastBullet = t;
    let i = Math.floor(Math.random() * (BULLET_HITS.length - 1));
    if (i >= this.lastBulletTake) i++;
    this.lastBulletTake = i;
    A.play(BULLET_HITS[i], { at, propagate: false, gain: 0.5 + 0.3 * Math.random(), vary: 0.08, ref: 4 });
    if (Math.random() < 0.3) A.play(SFX.bulletRing, { at, propagate: false, gain: 0.25, vary: 0.12, ref: 4, delay: 0.01 });
    A.play(SFX.heroThud, { at, propagate: false, gain: this.helmet ? 0.35 : 0.18, rate: 1.6, vary: 0.1, lowpass: 700, ref: 4, duration: 0.2 });
  }

  on(e: SimEvent, m: FlightModel): void {
    const A = this.audio;
    if (!A.ready) return;
    const at = e.at;
    // Contact and regime changes come from state edges; if a state ever
    // flaps (lift off / settle on alternate physics steps) these must not
    // machine-gun the same sample at 120 Hz
    const gap = DEBOUNCE[e.kind];
    if (gap !== undefined) {
      const last = this.lastAt.get(e.kind);
      if (last !== undefined && e.t >= last && e.t - last < gap) return;
      this.lastAt.set(e.kind, e.t);
    }
    const wm = this.variant === 'warmachine';
    switch (e.kind) {
      case 'takeoff':
        A.play(SFX.thrusterIgnite, { at, gain: wm ? 1.0 : 0.9, rate: wm ? 0.84 : 1, ref: 8 });
        if (wm) A.play(SFX.heroThud, { at, gain: 0.35, rate: 0.85, lowpass: 650, ref: 8 });
        break;
      case 'footstep': {
        // On foot: a heavy boot (the CC0 metal thud, lifted) with the
        // library footstep's clank from its loud middle on top
        const k = e.value ?? 0.5;
        A.play(SFX.heroThud, { at, gain: (0.22 + 0.4 * k) * (wm ? 1.18 : 1), rate: (1.35 - 0.2 * k) * (wm ? 0.82 : 1), vary: 0.06, ref: 6 });
        A.play(SFX.footstep, { at, gain: (0.12 + 0.2 * k) * (wm ? 1.15 : 1), rate: wm ? 0.86 : 1, offset: 0.38, duration: 0.42, vary: 0.08, ref: 6 });
        break;
      }
      case 'landed':
      case 'touchdown':
        A.play(SFX.touchdown, { at, gain: e.kind === 'touchdown' ? 1 : 0.6, ref: 8 });
        break;
      case 'heroLanding':
        A.play(SFX.heroThud, { at, gain: 1.2, ref: 10 });
        A.play(SFX.deepBoom, { at, gain: 0.9, ref: 10, echo: 0.3 });
        A.play(SFX.impact, { at, gain: 0.7, ref: 8, delay: 0.02 });
        break;
      case 'groundPound':
        if (e.value) {
          // On top of the hero landing's: a second, lower crater of a boom
          A.play(SFX.deepBoom, { at, gain: 1.1, rate: 0.7, ref: 12, echo: 0.45, delay: 0.03 });
          A.play(SFX.heroThud, { at, gain: 0.9, rate: 0.75, lowpass: 700, ref: 10 });
        } else {
          A.play(SFX.missileIgnite, { at, gain: 0.7, rate: 0.8, ref: 10, duration: 0.6 });
        }
        break;
      case 'splash':
        if (at) this.splash(at, e.value ?? 5);
        break;
      case 'skip':
        // Skipped off the top: the slap without the body going under
        if (at) A.play(SFX.splash, { at, gain: Math.min(1, 0.35 + (e.value ?? 5) / 30), rate: 1.15, vary: 0.08, ref: 12 });
        break;
      case 'autoLand':
        // Handed over: the HUD's lock and the boots trimming; handed back: a click
        if (e.value) {
          A.play(SFX.lockTone, { ui: true, gain: 0.25, duration: 0.35 });
          A.play(SFX.servoWhir, { at: m.pos, gain: 0.35, ref: 6, delay: 0.1 });
        } else A.play(SFX.lockTick, { ui: true, gain: 0.2, rate: 0.7 });
        break;
      case 'freefall':
        if (e.value) {
          A.play(SFX.steamRelease, { at: m.pos, gain: 0.35, rate: 0.9, ref: 6 });
          A.play(SFX.lockTick, { ui: true, gain: 0.22, rate: 0.68 });
        } else if (e.text === 'catch') {
          A.play(SFX.thrusterIgnite, { at: m.pos, gain: 0.55, rate: 1.05, offset: 0.4, fadeIn: 0.02, ref: 8 });
        }
        break;
      case 'padCapture':
        // The pad has the suit: one soft tick (nothing when it lets go)
        if (e.value) A.play(SFX.lockTick, { ui: true, gain: 0.22, rate: 0.8 });
        break;
      case 'padLanding':
        // The pad's clamps take the boots; the closer to the mark, the
        // fuller the answer: the deck ringing under them, the HUD's chime
        if (e.text === 'onPad') {
          A.play(SFX.weaponLock, { at, gain: 0.3, ref: 6, delay: 0.06 });
        } else if (e.text === 'centred') {
          A.play(SFX.weaponLock, { at, gain: 0.55, ref: 6, delay: 0.06 });
          A.play(SFX.killConfirm, { ui: true, gain: 0.2, rate: 0.85, delay: 0.18 });
        } else {
          A.play(SFX.weaponLock, { at, gain: 0.7, ref: 6, delay: 0.06 });
          A.play(SFX.metalResonate, { at, gain: 0.4, ref: 8, delay: 0.1, duration: 2.2 });
          A.play(SFX.killConfirm, { ui: true, gain: 0.32, delay: 0.16 });
        }
        break;
      case 'sonicBoom':
        // DCS-style: silent in the helmet (the pilot flies ahead of his own
        // noise, he never hears a boom). The chase and shoulder cameras get
        // the DCS boom right on the jet as it breaks through; a standing-off
        // camera hears it only when the Mach cone sweeps over it (update())
        if (!this.helmet && !this.outside && this.now - this.lastBoom > 1.5) {
          this.lastBoom = this.now;
          A.play(SFX.sonicBoomNear, { gain: 1.1, echo: 0.3 });
        }
        break;
      case 'boostStart':
        A.play(SFX.rocket1, { at, gain: wm ? 0.92 : 0.8, rate: wm ? 0.6 : 0.7, ref: 10 });
        A.play(SFX.thrusterIgnite, { at, gain: wm ? 0.72 : 0.6, rate: wm ? 0.76 : 0.85, ref: 8 });
        break;
      case 'repulsorCharge':
        break;
      case 'repulsorFire':
        A.play(SFX.repulsor, { at, gain: 0.75, vary: 0.07, ref: 10, offset: 0.05 });
        A.play(SFX.repulsorZap, { at, gain: 0.22, vary: 0.08, ref: 10, rate: 0.85 });
        // The blast has weight: a short low punch under the whine
        A.play(SFX.heroThud, { at, gain: 0.3, rate: 1.7, vary: 0.06, lowpass: 900, ref: 10, duration: 0.25 });
        break;
      case 'repulsorHit':
        A.play(SFX.explosionNear, { at, gain: 0.28, rate: 1.5, vary: 0.08, ref: 25, duration: 0.6 });
        A.play(SFX.sparkCrackle, { at, gain: 0.5, vary: 0.1, ref: 25 });
        A.play(pick([SFX.ping1, SFX.ping2, SFX.ping3, SFX.ping4]), { at, gain: 0.35, vary: 0.1, ref: 25 });
        break;
      case 'cannonFire':
        // Each 20 mm round its own report (the gun take, dropped in pitch), the
        // breech slamming under it
        A.play(SFX.gun, { at, propagate: false, gain: 0.58, rate: 0.84, vary: 0.05, ref: 14, duration: 0.28 });
        A.play(SFX.heroThud, { at, propagate: false, gain: 0.2, rate: 1.5, vary: 0.06, lowpass: 750, ref: 10, duration: 0.14 });
        break;
      case 'cannonHit':
        // Shells land as fast as they leave: no more than one voice every 70 ms
        if (e.t < this.lastWmCannonHit || e.t - this.lastWmCannonHit >= 0.07) {
          this.lastWmCannonHit = e.t;
          A.play(SFX.explosionNear, { at, gain: 0.28, rate: 1.5, vary: 0.1, ref: 28, duration: 0.4 });
          if (e.value) A.play(SFX.bulletRing, { at, gain: 0.32, rate: 0.82, vary: 0.12, ref: 28 });
        }
        break;
      case 'minigunStart':
        // Mechanical motor spin-up + feed belt ratchet clack before the Phalanx buzz-saw tears loose
        A.play(SFX.electricMotor, { at: at ?? m.pos, gain: 0.48, rate: 1.55, lowpass: 4800, ref: 10, duration: 0.28 });
        A.play(SFX.ratchet, { at: at ?? m.pos, gain: 0.42, rate: 1.25, ref: 8, duration: 0.22 });
        break;
      case 'minigunFire':
        // Ferocious warship Phalanx CIWS buzz-saw, crossfaded in overlapping slices every 0.21 s
        // right off War Machine's shoulder with a heavy breech-recoil punch underneath
        if (e.t < this.lastWmCiws || e.t - this.lastWmCiws >= 0.21) {
          this.lastWmCiws = e.t;
          A.play(SFX.ciwsBurst, {
            at: at ?? m.pos,
            propagate: false,
            gain: 0.95,
            rate: 0.96,
            vary: 0.03,
            ref: 22,
            echo: 0.34,
            offset: Math.random() * 2.85,
            duration: 0.4,
            fadeIn: 0.14,
          });
          A.play(SFX.heroThud, { at: at ?? m.pos, propagate: false, gain: 0.26, rate: 1.18, lowpass: 650, ref: 12, duration: 0.18 });
        }
        break;
      case 'minigunStop':
        // Iconic CIWS echo tail rolling off the hills + barrel-cool steam hiss if hot
        this.lastWmCiws = -99;
        A.play(SFX.ciwsTail, { at: at ?? m.pos, propagate: false, gain: 0.85, rate: 0.96, ref: 22, echo: 0.28 });
        if ((e.value ?? 0) >= 0.95) {
          A.play(SFX.steamRelease, { at: at ?? m.pos, gain: 0.48, rate: 0.85, ref: 8, duration: 1.3 });
          A.play(SFX.metalClang, { at: at ?? m.pos, gain: 0.22, rate: 0.82, ref: 8, delay: 0.1 });
        } else if ((e.value ?? 0) > 0.3) {
          A.play(SFX.steamHiss, { at: at ?? m.pos, gain: 0.24, rate: 1.05, ref: 8, duration: 0.55 });
        }
        break;
      case 'minigunHit':
        // Throttled crisp tungsten-on-metal flak pops so 20 rds/s stays punchy without voice clipping
        if (e.t < this.lastWmHit || e.t - this.lastWmHit >= 0.055) {
          this.lastWmHit = e.t;
          A.play(SFX.explosionNear, { at, gain: 0.22, rate: 1.75, vary: 0.1, ref: 28, duration: 0.32 });
          A.play(SFX.sparkCrackle, { at, gain: 0.38, rate: 0.92, vary: 0.12, ref: 26, duration: 0.25 });
          if (e.value) A.play(SFX.bulletRing, { at, gain: 0.28, rate: 0.95, vary: 0.14, ref: 28 });
        }
        break;
      case 'siloOpen':
        if (wm) {
          // Heavy armored 6-tube shoulder pod hydraulics & steel blast door slam
          A.play(SFX.servoWhir, { at: m.pos, gain: 0.65, rate: 0.72, ref: 6 });
          A.play(SFX.metalSliding, { at: m.pos, gain: 0.55, rate: 0.88, ref: 6, duration: 0.38 });
          A.play(SFX.weaponDeploy, { at: m.pos, gain: 0.75, rate: 0.76, ref: 6, delay: 0.09 });
          A.play(SFX.metalClang, { at: m.pos, gain: 0.28, rate: 0.82, ref: 6, delay: 0.15 });
        } else {
          A.play(SFX.servoWhir, { at: m.pos, gain: 0.6, ref: 6 });
          A.play(SFX.weaponDeploy, { at: m.pos, gain: 0.7, ref: 6, delay: 0.12 });
        }
        break;
      case 'siloClose':
        if (wm) {
          A.play(SFX.metalSliding, { at: m.pos, gain: 0.45, rate: 0.8, ref: 6, duration: 0.32 });
          A.play(SFX.weaponStow, { at: m.pos, gain: 0.62, rate: 0.74, ref: 6 });
          A.play(SFX.metalTighten, { at: m.pos, gain: 0.42, rate: 0.88, ref: 6, delay: 0.12 });
        } else {
          A.play(SFX.weaponStow, { at: m.pos, gain: 0.55, ref: 6 });
        }
        break;
      case 'lockTick':
      case 'lockFull':
        // One beep per target painted, each a step up; War Machine sits a minor third lower & grittier
        A.play(SFX.lockTick, { ui: true, gain: 0.42, rate: (wm ? 0.8 : 1) + (wm ? 0.045 : 0.05) * ((e.value ?? 1) - 1) });
        break;
      case 'missileLaunch':
        if (wm) {
          A.play(this.rocketSide++ % 2 ? SFX.rocket1 : SFX.rocket2, { at, gain: 1.05, rate: 0.78, vary: 0.07, ref: 10 });
          A.play(SFX.missileIgnite, { at, gain: 0.48, rate: 0.92, vary: 0.06, ref: 12, duration: 0.55 });
          A.play(SFX.heroThud, { at, gain: 0.35, rate: 0.95, lowpass: 620, ref: 10, duration: 0.2 });
        } else {
          A.play(this.rocketSide++ % 2 ? SFX.rocket1 : SFX.rocket2, { at, gain: 1.1, vary: 0.08, ref: 10 });
        }
        break;
      case 'launcherFire':
        if (wm) {
          // Bunker-Buster: an anti-materiel gun's report (the gun take dropped an
          // octave over a sub-bass concussion, echoing off the hills), the round's
          // supersonic crack, then the breech cycling and the case rattling clear
          A.play(SFX.gun, { at, gain: 1.15, rate: 0.46, vary: 0.03, ref: 16, duration: 0.9, echo: 0.4 });
          A.play(pick(BULLET_CRACKS), { at, gain: 0.55, rate: 0.8, ref: 14 });
          A.play(SFX.deepBoom, { at, gain: 0.7, lowpass: 900, ref: 12 });
          A.play(SFX.explosionSub, { at, gain: 0.55, ref: 10 });
          A.play(SFX.weaponLock, { at: m.pos, gain: 0.6, rate: 0.8, ref: 6, delay: 0.16 });
          A.play(SFX.metalClang, { at: m.pos, gain: 0.2, rate: 1.4, ref: 6, delay: 0.3 });
        } else {
          A.play(SFX.weaponLock, { at, gain: 0.7, ref: 6 });
          A.play(SFX.rocket1, { at, gain: 1, rate: 0.75, ref: 10, delay: 0.03 });
          A.play(SFX.explosionSub, { at, gain: 0.35, ref: 10 });
        }
        break;
      case 'weaponDeploy':
        if (wm) {
          A.play(SFX.metalSliding, { at: m.pos, gain: 0.52, rate: 0.86, ref: 6, duration: 0.36 });
          A.play(SFX.weaponDeploy, { at: m.pos, gain: 0.75, rate: 0.74, ref: 6 });
          A.play(SFX.ratchet, { at: m.pos, gain: 0.38, rate: 1.1, ref: 6, delay: 0.08, duration: 0.24 });
        } else {
          A.play(SFX.weaponDeploy, { at: m.pos, gain: 0.7, ref: 6 });
        }
        break;
      case 'weaponStow':
        if (wm) {
          A.play(SFX.weaponStow, { at: m.pos, gain: 0.62, rate: 0.72, ref: 6 });
          A.play(SFX.metalTighten, { at: m.pos, gain: 0.44, rate: 0.85, ref: 6, delay: 0.08 });
        } else {
          A.play(SFX.weaponStow, { at: m.pos, gain: 0.55, ref: 6 });
        }
        break;
      case 'laserCutterFire':
        if (wm) {
          // Dual-gauntlet flak sweep: both cannons flat out, the airbursts behind them
          for (let i = 0; i < 8; i++) {
            A.play(SFX.gun, { at: at ?? m.pos, gain: 0.62, rate: 0.78, vary: 0.07, ref: 12, delay: i * 0.08, duration: 0.3 });
          }
          A.play(SFX.explosionNear, { at: at ?? m.pos, gain: 0.45, rate: 1.12, ref: 16, delay: 0.15, duration: 0.5 });
        } else {
          A.play(SFX.repulsorZap, { at: at ?? m.pos, gain: 0.9, rate: 1.35, ref: 10 });
          A.play(SFX.sparkCrackle, { at: at ?? m.pos, gain: 0.8, rate: 1.2, ref: 10 });
          A.play(SFX.electricMotor, { at: at ?? m.pos, gain: 0.45, rate: 1.8, duration: 0.65, ref: 8 });
        }
        break;
      case 'reactorMode':
        switch (e.text) {
          case 'THRUST':
            // Turbine spool-up: high-rev electric whine + thruster ignition surge + crisp chime
            A.play(SFX.electricMotor, { at: m.pos, propagate: false, gain: 0.42, rate: 1.5, duration: 0.35, ref: 6 });
            A.play(SFX.thrusterIgnite, { at: m.pos, propagate: false, gain: 0.45, rate: 1.25, offset: 0.35, fadeIn: 0.02, duration: 0.38, ref: 8 });
            A.play(SFX.lockTick, { ui: true, gain: 0.28, rate: 1.45 });
            // Leg vents blowing off
            A.play(SFX.steamRelease, { at: m.pos, propagate: false, gain: 0.34, rate: 1.2, delay: 0.06, duration: 0.55, ref: 6 });
            break;
          case 'WEAPONS':
            // Weapon arming + capacitor whine + repulsor snap
            A.play(SFX.weaponDeploy, { at: m.pos, propagate: false, gain: 0.48, rate: 1.15, duration: 0.35, ref: 6 });
            A.play(SFX.charge, { ui: true, gain: 0.42, rate: 1.35, duration: 0.38 });
            A.play(SFX.repulsorZap, { at: m.pos, propagate: false, gain: 0.24, rate: 1.4, delay: 0.05, ref: 6 });
            A.play(SFX.steamRelease, { at: m.pos, propagate: false, gain: 0.32, rate: 1.05, delay: 0.06, duration: 0.5, ref: 6 });
            break;
          case 'SHIELDS':
            // Deep magnetic clamp + heavy armour brace thud
            A.play(SFX.weaponLock, { at: m.pos, propagate: false, gain: 0.52, rate: 0.78, ref: 6 });
            A.play(SFX.heroThud, { at: m.pos, propagate: false, gain: 0.46, rate: 0.72, lowpass: 550, duration: 0.28, ref: 6 });
            A.play(SFX.metalTighten, { at: m.pos, propagate: false, gain: 0.34, rate: 0.85, delay: 0.04, ref: 6 });
            A.play(SFX.steamRelease, { at: m.pos, propagate: false, gain: 0.36, rate: 0.82, delay: 0.07, duration: 0.85, ref: 6 });
            break;
          default:
            // BALANCED: clean neutral double-chirp + light servo settle
            A.play(SFX.lockTick, { ui: true, gain: 0.26, rate: 1.0 });
            A.play(SFX.lockTick, { ui: true, gain: 0.22, rate: 1.18, delay: 0.09 });
            A.play(SFX.servoWhir, { at: m.pos, propagate: false, gain: 0.2, rate: 1.15, duration: 0.2, ref: 6 });
            A.play(SFX.steamRelease, { at: m.pos, propagate: false, gain: 0.22, rate: 1.1, delay: 0.06, duration: 0.4, ref: 6 });
            break;
        }
        break;
      case 'reactorOvercharge':
        if (e.value) {
          A.play(SFX.charge, { ui: true, gain: 0.85, rate: 1.15 });
          A.play(SFX.explosionSub, { at: m.pos, gain: 0.75, ref: 10 });
          A.play(SFX.sparkCrackle, { at: m.pos, gain: 0.85, ref: 8 });
        } else {
          A.play(SFX.steamRelease, { at: m.pos, gain: 0.4, ref: 6, duration: 0.9 });
        }
        break;
      case 'payloadDetonation':
        A.play(SFX.explosionHuge, { at, gain: 1.1, ref: 60, echo: 0.55 });
        A.play(SFX.deepBoom, { at, gain: 0.85, ref: 50 });
        A.play(SFX.killConfirm, { ui: true, gain: 0.36, rate: 1.15 });
        break;
      case 'repulsorPulse':
        A.play(SFX.repulsorZap, { at, gain: 0.45, rate: 0.75, ref: 24 });
        A.play(SFX.heroThud, { at, gain: 0.4, rate: 1.15, lowpass: 800, ref: 24, duration: 0.25 });
        break;
      case 'reactivePulse':
        A.play(SFX.repulsorZap, { at: m.pos, gain: 0.75, rate: 0.65, ref: 12 });
        A.play(SFX.explosionSub, { at: m.pos, gain: 0.65, ref: 12 });
        A.play(SFX.sparkCrackle, { at: m.pos, gain: 0.65, ref: 10 });
        break;
      case 'housePartyLaunch':
        A.play(SFX.waveStart, { ui: true, gain: 0.42, rate: 1.15 });
        break;
      case 'legionBoot':
        // Power-on: the servos take up the stance, the reactor hum comes up
        A.play(SFX.unclampDry, { at, gain: 0.7, rate: 1.1, ref: 14 });
        A.play(SFX.servoWhir, { at, gain: 0.75, rate: 0.95, ref: 14, delay: 0.15 });
        A.play(SFX.electricMotor, { at, gain: 0.55, rate: 0.85, ref: 14, delay: 0.35, duration: 1.0 });
        break;
      case 'legionIgnite':
        A.play(SFX.thrusterIgnite, { at, gain: 0.95, rate: 0.95, ref: 24 });
        A.play(SFX.steamHiss, { at, gain: 0.5, rate: 0.9, ref: 16, delay: 0.1, duration: 0.8 });
        A.play(SFX.thrusterBurn, { at, gain: 0.6, rate: 0.85, ref: 24, delay: 0.4, duration: 2.6 });
        break;
      case 'hotSwapLaunch':
        A.play(SFX.rocket2, { at, gain: 0.9, rate: 0.82, ref: 25 });
        A.play(SFX.rwrChirp, { ui: true, gain: 0.45, rate: 1.2 });
        break;
      case 'hotSwapCatch':
        A.play(SFX.metalClang, { at: m.pos, gain: 0.9, rate: 1.05, ref: 8 });
        A.play(SFX.weaponLock, { at: m.pos, gain: 0.75, ref: 8, delay: 0.06 });
        A.play(SFX.charge, { ui: true, gain: 0.72, rate: 1.1 });
        break;
      case 'strafeDash': {
        // Lateral RCS burst: pressurized vent blast + thruster ignition body
        // (skipped past its ~0.35 s silent lead-in) + crisp attitude-jet hiss
        // (skipped past its ~0.2 s lead-in) + tight low-end G-kick, zero travel lag
        const p = at ?? m.pos;
        A.play(SFX.strafeDash, { at: p, propagate: false, gain: wm ? 0.72 : 0.62, rate: wm ? 0.9 : 1.12, vary: 0.06, ref: 10 });
        A.play(SFX.thrusterIgnite, { at: p, propagate: false, gain: wm ? 0.52 : 0.46, rate: wm ? 1.0 : 1.22, vary: 0.05, offset: 0.44, fadeIn: 0.015, duration: wm ? 0.4 : 0.36, lowpass: 7500, ref: 10 });
        A.play(SFX.steamHiss, { at: p, propagate: false, gain: wm ? 0.26 : 0.22, rate: wm ? 1.02 : 1.28, vary: 0.06, offset: 0.24, fadeIn: 0.01, duration: wm ? 0.3 : 0.26, lowpass: 7500, ref: 8 });
        A.play(SFX.heroThud, { at: p, propagate: false, gain: wm ? 0.38 : 0.24, rate: wm ? 0.95 : 1.35, vary: 0.05, lowpass: wm ? 520 : 420, duration: wm ? 0.22 : 0.18, ref: 8 });
        break;
      }
      case 'grappleGrab':
        A.play(SFX.weaponLock, { at: at ?? m.pos, gain: 0.78, rate: 1.15, ref: 8 });
        A.play(SFX.metalClang, { at: at ?? m.pos, gain: 0.55, rate: 1.25, ref: 8 });
        break;
      case 'grappleThrow':
        A.play(SFX.rocket2, { at: at ?? m.pos, gain: 0.9, rate: 0.95, ref: 10 });
        A.play(SFX.heroThud, { at: at ?? m.pos, gain: 0.65, rate: 1.15, ref: 8, duration: 0.3 });
        break;
      case 'thrusterPunch':
        A.play(SFX.impact, { at: at ?? m.pos, gain: 0.95, rate: 0.9, ref: 10 });
        A.play(SFX.heroThud, { at: at ?? m.pos, gain: 0.85, rate: 1.25, ref: 8, duration: 0.35 });
        A.play(SFX.metalClang, { at: at ?? m.pos, gain: 0.55, rate: 0.95, ref: 8 });
        break;
      case 'unibeamCharge':
        A.play(SFX.charge, { at: m.pos, gain: 0.9, ref: 8, delay: 0.15 });
        break;
      case 'unibeamFire':
        A.play(SFX.explosionSub, { at: m.pos, gain: 0.55, ref: 8 });
        A.play(SFX.repulsor, { at: m.pos, gain: 0.9, rate: 0.6, ref: 8 });
        break;
      case 'unibeamEnd':
        A.play(SFX.steamRelease, { at: m.pos, gain: 0.35, ref: 6, duration: 1.4 });
        break;
      case 'flareSalvo':
        if (wm) {
          A.play(SFX.ratchet, { at: m.pos, gain: 0.495, rate: 1.15, ref: 6, duration: 0.45 });
          A.play(SFX.electricMotor, { at: m.pos, gain: 0.352, rate: 1.25, ref: 6, duration: 0.85 });
        } else {
          A.play(SFX.electricMotor, { at: m.pos, gain: 0.385, rate: 1.6, ref: 6, duration: 0.9 });
        }
        break;
      case 'flarePop':
        A.play(SFX.flarePop, { at, gain: wm ? 0.748 : 0.66, rate: wm ? 0.78 : 1, vary: 0.12, ref: 8 });
        break;
      case 'explosion':
        A.play(SFX.explosionNear, { at, gain: 1, vary: 0.08, ref: 40, echo: 0.3 });
        A.play(SFX.explosionSub, { at, gain: 0.7, vary: 0.05, ref: 40 });
        break;
      case 'bigExplosion':
        A.play(SFX.explosionHuge, { at, gain: 1.15, vary: 0.05, ref: 60, echo: 0.6 });
        A.play(SFX.explosionSub, { at, gain: 0.9, ref: 60 });
        A.play(SFX.explosionNear, { at, gain: 0.6, ref: 60, delay: 0.05 });
        break;
      case 'hitArmor':
        if ((e.value ?? 0) > 15) {
          A.play(SFX.metalClang, { at, gain: 0.9, vary: 0.05, ref: 6 });
          A.play(SFX.impact, { at, gain: 0.7, ref: 6 });
        } else if (at) {
          this.bulletHit(at, e.t);
        }
        break;
      case 'ricochet':
        // Supersonic rounds: the snap of one going past, right at the suit
        A.play(pick(BULLET_CRACKS), { at, propagate: false, gain: 0.5, vary: 0.1, ref: 6 });
        break;
      case 'enemyFire':
        if (e.text === 'ciws') {
          // The Phalanx's buzz-saw, laid down a slice at a time (one every
          // 0.24 s, each 0.4 s long from a random point of the take, so they
          // overlap and crossfade into one unbroken burst: ~1 dB more swing
          // than the take itself)
          A.play(SFX.ciwsBurst, { at, gain: 1, ref: 90, echo: 0.25, offset: Math.random() * 2.85, duration: 0.4, fadeIn: 0.16 });
        } else if (e.text === 'ciwsCease') {
          A.play(SFX.ciwsTail, { at, gain: 1, ref: 90, echo: 0.2 });
        } else {
          for (let i = 0; i < (e.value ?? 4); i++) A.play(SFX.gun, { at, gain: 0.7, vary: 0.06, ref: 40, delay: i * 0.07, duration: 0.35 });
        }
        break;
      case 'houseCiws':
        // The house's own Phalanx mounts: hatch servos, the sliced buzz-saw, its echo, rounds striking far off
        if (e.text === 'fire') {
          A.play(SFX.ciwsBurst, { at, gain: 0.9, ref: 70, echo: 0.3, offset: Math.random() * 2.85, duration: 0.4, fadeIn: 0.16 });
        } else if (e.text === 'cease') {
          A.play(SFX.ciwsTail, { at, gain: 0.9, ref: 70, echo: 0.3 });
          if ((e.value ?? 0) > 0.5) A.play(SFX.steamHiss, { at, gain: 0.3, rate: 1.1, ref: 8, duration: 0.6, delay: 0.2 });
        } else if (e.text === 'deploy') {
          // Locks released: a clack and the hydraulics pressurising
          A.play(SFX.unclampDry, { at, gain: 0.6, rate: 0.8, ref: 20 });
          A.play(SFX.electricMotor, { at, gain: 0.35, rate: 0.7, lowpass: 2400, ref: 20, duration: 0.8 });
        } else if (e.text === 'doors') {
          A.play(SFX.steamRelease, { at, gain: 0.4, rate: 1.1, ref: 18, duration: 0.9 });
          A.play(SFX.metalSliding, { at, gain: 0.55, rate: 0.8, ref: 22, duration: 1.3 });
        } else if (e.text === 'lock') {
          // Out of the pit and onto its locks
          A.play(SFX.weaponDeploy, { at, gain: 0.6, rate: 0.75, ref: 20 });
          A.play(SFX.metalClang, { at, gain: 0.45, rate: 0.7, ref: 20, delay: 0.05 });
        } else if (e.text === 'stow') {
          A.play(SFX.weaponStow, { at, gain: 0.55, rate: 0.75, ref: 20 });
          A.play(SFX.metalSliding, { at, gain: 0.45, rate: 0.8, ref: 22, duration: 1.3, delay: 1.2 });
        } else if (e.text === 'hit') {
          A.play(pick([SFX.ping1, SFX.ping2, SFX.ping3, SFX.ping4]), { at, gain: 0.3, vary: 0.12, ref: 30 });
        }
        break;
      case 'enemyMissile':
        if (e.value === 1) A.play(SFX.samLaunch, { at, gain: 1, ref: 60, echo: 0.4 });
        else A.play(SFX.missileIgnite, { at, gain: 0.9, vary: 0.05, ref: 40, echo: 0.2 });
        break;
      case 'droneFlyby':
        A.play(SFX.flyby, { at, vel: this._v.set(0, 0, 0), gain: 0.9, ref: 25, vary: 0.05 });
        // The pass, from the loud middle of a real jet flyby
        A.play(SFX.jet, { at, gain: 0.8, ref: 30, offset: 2.5, duration: 4 });
        break;
      case 'kill':
        A.play(SFX.killConfirm, { ui: true, gain: 0.32 });
        break;
      case 'waveStart':
        A.play(SFX.waveStart, { ui: true, gain: 0.5 });
        break;
      case 'waveClear':
        A.play(SFX.waveClear, { ui: true, gain: 0.5 });
        break;
      case 'suitCritical':
        A.play(SFX.unclampDry, { ui: true, gain: 0.8 });
        A.play(SFX.metalResonate, { ui: true, gain: 0.5, rate: 0.8 });
        break;
      case 'reboot':
        // Systems spinning back up (no voice: the HUD carries the words)
        A.play(SFX.electricMotor, { ui: true, gain: 0.6 });
        A.play(SFX.thrusterIgnite, { ui: true, gain: 0.5, delay: 0.25 });
        break;
      case 'jarvis':
        A.play(SFX.jarvisBlip, { ui: true, gain: 0.22 });
        break;
      default:
        break;
    }
  }

  /**
   * The HUD's own moments, off the kit's HUD chimes: a light tick as the
   * lead pip settles on the sight, a rising second chime on each kill of a
   * streak, and the tally counting up after a clear.
   */
  hud(cue: HudCue, n = 0): void {
    const A = this.audio;
    if (!A.ready) return;
    switch (cue) {
      case 'zone':
        A.play(SFX.lockTick, { ui: true, gain: 0.12, rate: 1.6 });
        break;
      case 'streak':
        A.play(SFX.killConfirm, { ui: true, gain: 0.26, rate: Math.min(1.5, 1.08 + 0.08 * (n - 2)), delay: 0.14 });
        break;
      case 'tally':
        A.play(SFX.lockTick, { ui: true, gain: 0.07, rate: 2 });
        break;
      case 'tallyDone':
        A.play(SFX.killConfirm, { ui: true, gain: 0.2, rate: 0.9 });
        break;
    }
  }

  /**
   * What the land and sea sound like from low over them. Round the ears: the
   * open sea's wash, the breakers where it meets the coast, wind through the
   * trees on the hills — all fading with height (from a few hundred metres
   * up it's only the airstream) and under the pilot's own wind (`masked`).
   * Made by the suit: white water thrashed up when the boots skim the sea,
   * the treetops thrashing in a low hover's downwash, and the air slapping
   * back off a ridge crest taken fast and close.
   */
  private terrain(dt: number, m: FlightModel, cam: THREE.Camera, masked: number): void {
    const g = m.ground;
    const ear = cam.position;
    const floor = Math.max(g.surface(ear.x, ear.z), 0);
    const ease = 1 - Math.exp(-dt / 0.6);
    this.earHeight += (Math.max(0, ear.y - floor) - this.earHeight) * ease;
    const h = this.earHeight;
    // Sea vs land: the ground under the ears and a ring round it, wider the
    // higher the ears (the coast is heard from further off up there)
    const r = 90 + 1.5 * h;
    let wet = g.isWater(ear.x, ear.z) ? 2 : 0;
    for (let i = 0; i < RING; i++) {
      const a = (i / RING) * Math.PI * 2;
      if (g.isWater(ear.x + r * Math.cos(a), ear.z + r * Math.sin(a))) wet++;
    }
    this.water += (wet / (RING + 2) - this.water) * ease;
    const sea = this.water;
    // Breakers wherever sea and land share the ring
    const coast = 1 - Math.abs(2 * sea - 1);
    const quiet = 1 - 0.65 * masked;
    this.sea?.set(sea * (1 - 0.6 * coast) * quiet * 0.42 / (1 + h / 45), 1, 2500 + 9000 / (1 + h / 40));
    this.surf?.set(coast * quiet * 0.7 / (1 + h / 70), 1, 3000 + 14000 / (1 + h / 50));
    // Hills: wind in the trees, and the treetops thrashing under the boots
    // in a low hover (the downwash, so it's the throttle not the airspeed)
    const below = m.clearance;
    const overLand = !g.isWater(m.pos.x, m.pos.z);
    const wash = overLand && !m.grounded ? m.throttle * THREE.MathUtils.smoothstep(-below, -35, -4) * (1 - THREE.MathUtils.smoothstep(m.speed, 20, 70)) : 0;
    const leaves = (1 - sea) * quiet * 0.4 / (1 + h / 30);
    this.trees?.set(leaves + 0.55 * wash, 1 + 0.25 * wash, 5000 + 12000 * Math.min(1, leaves * 3 + wash));
    // Skimming the sea: the boots' jets tearing up white water, louder with
    // the throttle and the speed it's dragged across the surface at
    // (and in it, the body itself cutting through the water)
    const skim = !overLand && !m.grounded ? Math.max(THREE.MathUtils.smoothstep(-below, -18, -1.5), Math.min(1, m.immersion * 4)) : 0;
    const fast = THREE.MathUtils.smoothstep(m.speed, 5, 140);
    this.spray?.set(skim * Math.min(1.2, 0.45 * m.throttle + 0.8 * fast), 0.85 + 0.35 * fast, 2500 + 15000 * skim);
    // A ridge crest taken fast and close: the air slaps back off the rock
    // as it flicks past under the boots
    if (below < this.lastClear) {
      this.dipLow = Math.min(this.dipLow, below);
    } else if (this.dipLow < 30 && this.lastClear < 30) {
      const k = THREE.MathUtils.smoothstep(m.speed, 50, 250) * (1 - this.dipLow / 30);
      if (overLand && k > 0.1 && this.now - this.lastRidge > 0.6) {
        this.lastRidge = this.now;
        const at = this._r.set(m.pos.x, g.surface(m.pos.x, m.pos.z), m.pos.z);
        this.audio.play(SFX.flyby, { at, gain: 0.35 + 0.75 * k, rate: 0.75 + 0.3 * k, vary: 0.06, ref: 12, offset: 0.15 });
        this.audio.play(SFX.heroThud, { at, gain: 0.25 * k, rate: 0.6, lowpass: 400, ref: 12 });
      }
      this.dipLow = Infinity;
    } else {
      this.dipLow = Infinity;
    }
    this.lastClear = below;
  }

  /**
   * Enemy seekers heard for themselves, not only through the RWR: the
   * motor's roar on the nearest three, louder and brighter as each closes,
   * its pitch riding the closing speed — it climbs on the way in and drops
   * as it goes by — and a near miss tearing the air past the ears, the peak
   * of the tear laid on the closest approach.
   */
  private seekers(m: FlightModel, combat: Combat, cam: THREE.Camera): void {
    const A = this.audio;
    const ear = cam.position;
    // (the ears ride the suit in its own views; a camera standing off is still)
    const earVel = this.helmet ? m.vel : ZERO;
    const near = combat.missiles.live
      .filter((s) => s.team === 'enemy' && s.age > s.coast * 0.5)
      .map((s) => ({ s, dist: s.pos.distanceTo(ear) }))
      .filter((x) => x.dist < MOTOR_RANGE)
      .sort((a, b) => a.dist - b.dist)
      .slice(0, MOTORS);
    for (const e of this.motors) {
      if (!near.some((x) => x.s === e.s)) {
        e.loop.stop();
        e.s = null;
      }
    }
    this.motors = this.motors.filter((e) => e.s);
    for (const { s, dist } of near) {
      let e = this.motors.find((x) => x.s === s);
      if (!e) {
        const loop = A.loop(SFX.missileMotor, { spatial: true, ref: 30 });
        if (!loop) continue;
        e = { loop, s };
        this.motors.push(e);
      }
      // Doppler from both ends: the seeker running at the ears, the ears
      // running from it (a chase from behind barely shifts)
      const dir = this._s.copy(ear).sub(s.pos).divideScalar(Math.max(dist, 1e-3));
      const toward = s.vel.dot(dir);
      const fleeing = earVel.dot(dir);
      const rate = THREE.MathUtils.clamp((SPEED_OF_SOUND - fleeing) / Math.max(60, SPEED_OF_SOUND - toward), 0.65, 1.6);
      e.loop.place(s.pos);
      e.loop.set(1.1 * (1 - dist / MOTOR_RANGE), rate, 18000 * Math.exp(-dist / 700) + 600);
      // A near miss: where it passes closest, and how soon
      if (this.passed.has(s)) continue;
      const r = this._s.copy(s.pos).sub(ear);
      const v = this._sv.copy(s.vel).sub(earVel);
      const vv = v.lengthSq();
      if (vv < 1) continue;
      const tca = -r.dot(v) / vv;
      if (tca < 0 || tca > FLYBY_PEAK / FLYBY_RATE) continue;
      const miss = r.addScaledVector(v, tca).length();
      // (a hit is the blast's to sound)
      if (miss > PASS_MISS || miss < 3.5) continue;
      this.passed.add(s);
      const k = 1 - miss / PASS_MISS;
      const at = this._s.copy(s.pos).addScaledVector(s.vel, tca);
      A.play(SFX.missilePass, { at, propagate: false, ref: 8, gain: 0.5 + 0.7 * k, vary: 0.06, delay: Math.max(0, tca - PASS_PEAK), offset: Math.max(0, PASS_PEAK - tca) });
      A.play(SFX.flyby, { at, propagate: false, ref: 8, gain: 0.6 * k, rate: FLYBY_RATE, offset: FLYBY_PEAK - tca * FLYBY_RATE });
    }
  }

  update(dt: number, m: FlightModel, combat: Combat, cam: THREE.Camera, helmet: boolean, beamOn: boolean): void {
    const A = this.audio;
    if (!A.ready) return;
    this.helmet = helmet;
    this.now += dt;
    // Whose ears: the pilot's in the suit views, the camera's when it
    // stands off (flyby, a directed shot, the title orbit)
    const outside = cam.userData.observer === true;
    this.observer += ((outside ? 1 : 0) - this.observer) * (1 - Math.exp(-dt / 0.18));
    if (Math.abs(this.observer - (outside ? 1 : 0)) < 1e-3) this.observer = outside ? 1 : 0;
    A.setListener(cam, helmet ? m.vel : this._v.set(0, 0, 0), dt);
    A.muffle(Math.max(this.muffleFloor, combat.down > 0 ? 0.65 : helmet ? 0.18 : 0));
    this.start();
    this.track.push(this.now, m.pos);
    const sup = THREE.MathUtils.smoothstep(m.mach, 0.95, 1.08);
    const camD = cam.position.distanceTo(m.pos);
    const near = 1 / (1 + camD / 12);
    // Equal-power crossfade between the two ways of hearing the suit
    const inside = Math.cos(this.observer * Math.PI * 0.5);
    const out = Math.sin(this.observer * Math.PI * 0.5);
    const ctx = A.ctx;
    if (ctx && this.onboard) this.onboard.gain.setTargetAtTime(inside * near * 1.6, ctx.currentTime, 0.05);
    // Supersonic: an observer ahead of the suit's Mach cone hears nothing of
    // it yet — then the shock front, then the roar from behind it
    let gate = 1;
    if (m.mach > 1.0 && m.speed > 1) {
      const r = this._w.copy(cam.position).sub(m.pos);
      const ahead = -r.dot(m.vel) / (r.length() * m.speed + 1e-6);
      const cone = Math.sqrt(1 - 1 / (m.mach * m.mach));
      const inCone = ahead > cone;
      if (!inCone) this.coneArmed = true;
      if (inCone && this.coneArmed && this.outside) this.distantBoom(m.pos);
      if (inCone) this.coneArmed = false;
      gate = inCone ? 1 : 0;
    } else {
      this.coneArmed = false;
    }
    this.ear.copy(cam.position);
    this.air?.update(this.track, this.now, cam.position, out, gate);
    // Boots: louder and higher with throttle; War Machine's heavier chassis sits a touch deeper
    const thr = m.throttle;
    const wmPitch = this.variant === 'warmachine' ? 0.88 : 1;
    const rMode = combat.reactor?.mode;
    const rOver = combat.reactor?.overchargeActive;
    const modePitch = rOver ? 1.09 : rMode === 'THRUST' ? 1.06 : rMode === 'SHIELDS' ? 0.95 : 1;
    const modeGain = rOver ? 1.12 : rMode === 'THRUST' ? 1.08 : 1;
    const supIn = sup * (1 - this.observer);
    const lp = THREE.MathUtils.lerp(16000, 2200, supIn);
    this.thrust?.set((m.grounded ? 0 : (0.15 * (1 - m.freefall) + 0.9 * thr) * modeGain) * (1 - 0.4 * supIn), (0.82 + 0.42 * thr) * wmPitch * modePitch, lp);
    this.boost?.set(m.boosting ? 0.55 * modeGain * (1 - 0.5 * supIn) : 0, (1.35 + 0.2 * thr) * wmPitch * modePitch, lp * 0.7);
    // The air torn open behind a fast suit: only from outside it
    const tear = THREE.MathUtils.smoothstep(m.speed, 40, 320);
    this.roar?.set(tear * (0.9 + 0.5 * (m.boosting ? 1 : 0)), 0.85 + 0.3 * tear);
    // Wind: rises with the square of airspeed, opens up as it builds; free fall brings its own rush
    // (the pilot's, in the helmet — a camera on a hillside hears a breeze)
    const fallRush = m.freefall * THREE.MathUtils.smoothstep(-m.vel.y, 12, 95);
    const air = Math.min(1, Math.max((m.speed / 260) ** 2, fallRush * 0.72));
    const windEar = Math.max(inside, fallRush * (1 - this.observer * 0.45));
    this.wind?.set(
      (0.05 + 0.85 * air) * windEar + 0.04 * out,
      0.9 + 0.3 * Math.min(1, m.speed / 400) * windEar + 0.14 * fallRush * m.fallTuck,
      600 + 9000 * Math.min(1, m.speed / 300) * windEar,
    );
    // Air brake: the flared plates shake in the stream, a rumble that grows
    // with the air pressing on them (nothing to buffet in a hover); a hard
    // pull or free fall shakes the armour too
    const q = THREE.MathUtils.smoothstep(m.speed, 6, 140);
    const pull = THREE.MathUtils.smoothstep(m.gLoad, 4, G_LIMIT);
    this.buffet?.set(Math.max(m.airbrake * 1.1, pull * 0.5, m.freefall * (0.45 + 0.35 * m.fallTuck)) * q, 0.72 + 0.38 * q, 900 + 5000 * q);
    this.beam?.set(beamOn ? 0.6 / Math.max(0.3, near * 1.6) : 0, 1.9, beamOn ? 9000 : 2000);
    this.terrain(dt, m, cam, air * inside);
    // Seeker: a low growl while it searches, higher and louder once it has
    // heat, then the solid tone with every round locked
    const seek = combat.weapons.seeker;
    this.growl?.set(seek === 1 ? 0.16 : seek === 2 ? 0.24 : 0, seek === 2 ? 1.3 : 1, 2800);
    this.lockTone?.set(seek === 3 ? 0.3 : 0, 1, 8000);
    // Missile warning: the RWR's rising sweep from the side the nearest
    // seeker is coming from, quickening as it closes — half a second apart
    // at five seconds out, six a second in the last one — and swelling
    // louder and sharper as it does
    let tgo = Infinity;
    for (const t of combat.threats()) {
      const r = this._r.copy(t.pos).sub(m.pos);
      const d = r.length();
      const closing = -r.dot(this._c.copy(t.vel).sub(m.vel)) / Math.max(d, 1e-3);
      const go = d / Math.max(30, closing);
      if (go < tgo) {
        tgo = go;
        this._w.copy(t.pos);
      }
    }
    if (tgo < Infinity) {
      this.warnT -= dt;
      if (this.warnT <= 0) {
        this.warnT = THREE.MathUtils.clamp(0.1 * tgo, 0.16, 0.5);
        const at = this._w.sub(cam.position).normalize().multiplyScalar(3).add(cam.position);
        // Fast sweeps are cut short so they stay separate
        const close = 1 - THREE.MathUtils.smoothstep(tgo, 0.8, 8);
        A.play(SFX.rwrChirp, { at, ref: 3, propagate: false, gain: 0.3 + 0.55 * close, rate: 1 + 0.15 * close, duration: Math.min(0.225, 0.8 * this.warnT) });
      }
      this.lockT = 0;
    } else {
      this.warnT = 0;
      // Nothing in the air yet, but a fire-control radar (a SAM truck, the
      // frigate's guns) has the suit: a low double beep from its side, every
      // 1.2 s far off, quicker and louder the closer the radar is
      let near = Infinity;
      for (const p of combat.trackers()) {
        const d = p.distanceToSquared(m.pos);
        if (d < near) {
          near = d;
          this._l.copy(p);
        }
      }
      if (near < Infinity) {
        this.lockT -= dt;
        if (this.lockT <= 0) {
          const close = 1 - THREE.MathUtils.smoothstep(Math.sqrt(near), 600, 5000);
          this.lockT = 1.2 - 0.55 * close;
          const at = this._l.sub(cam.position).normalize().multiplyScalar(3).add(cam.position);
          for (const delay of [0, 0.2]) A.play(SFX.rwrPulse, { at, ref: 3, propagate: false, gain: 0.2 + 0.3 * close, rate: 0.84 + 0.1 * close, delay, duration: 0.15 });
        }
      } else {
        this.lockT = 0;
      }
    }
    this.seekers(m, combat, cam);
    // Engines on the nearest drones
    const near3 = combat.drones
      .filter((d) => d.alive)
      .map((d) => ({ d, dist: d.pos.distanceTo(cam.position) }))
      .filter((x) => x.dist < 2500)
      .sort((a, b) => a.dist - b.dist)
      .slice(0, 3);
    for (const e of this.engines) {
      if (!near3.some((x) => x.d.id === e.id)) {
        e.loop.stop();
        e.id = -1;
      }
    }
    this.engines = this.engines.filter((e) => e.id >= 0);
    for (const { d, dist } of near3) {
      let e = this.engines.find((x) => x.id === d.id);
      if (!e) {
        const loop = A.loop(SFX.jetLoop, { spatial: true, ref: 40 });
        if (!loop) continue;
        e = { loop, id: d.id };
        this.engines.push(e);
      }
      // Doppler from the closing speed
      const dir = this._v.copy(cam.position).sub(d.pos).normalize();
      const closing = d.vel.dot(dir);
      const rate = THREE.MathUtils.clamp(SPEED_OF_SOUND / Math.max(80, SPEED_OF_SOUND - closing), 0.6, 1.8);
      e.loop.place(d.pos);
      e.loop.set(0.9 * (1 - dist / 2500), rate, 20000 * Math.exp(-dist / 1400) + 400);
    }
  }
}
