import * as THREE from 'three';
import { Suit } from '../../suit/Suit';
import { Jets, type JetState } from '../fx/jets';
import { Particles } from '../fx/particles';
import { SonicBoomFx } from '../fx/sonicBoom';
import { GVaporFx } from '../fx/gVapor';
import { WaterFx } from '../fx/water';
import { ReactorVentFx, type VentKind } from '../fx/reactorVent';
import { patchLogDepth } from '../render/depth';
import { PAD, PAD_R, PAD_Y } from '../world/house';
import { gradeLanding } from '../world/landingPad';
import { hazeAll } from '../render/haze';
import { createEyeClip, eyeClipAll } from '../render/eyeClip';
import type { World } from '../world/world';
import { CameraRig } from './cameraRig';
import { EMPTY_INPUT, FlightModel, POUND_SPEED_MIN, type FlightInput } from './flightModel';
import { groundProbe } from './ground';
import type { Controls } from './input';
import { SuitDriver } from './suitDriver';
import { Combat } from '../combat/combat';
import { pickPoundTarget, poundLead } from '../combat/groundPound';
import type { SuitVariant } from '../net/protocol';
import type { WarMachinePack } from '../net/suitVisuals';
import { EventBus } from './events';
import { HitStop } from './hitStop';
import type { ReactorMode } from './reactorPower';
import { SPEED_OF_SOUND } from '../world/config';

/** Physics runs at a fixed rate whatever the display does. */
export const PHYSICS_HZ = 120;
/** The pilot's eyes behind the faceplate (bind space). */
const EYE_AT = [0, 1.77, 0.07] as const;
/** Bind-space centre of the helmet shell and the radius that takes it all (m). */
const HELMET_CLIP_AT = [0, 1.73, 0.02] as const;
const HELMET_CLIP_R = 0.16;
/**
 * The pilot's neck and shoulders inside the collar (bind space, chest to
 * neck, and radius): with the helmet cut away, a look down went in at the
 * neck ring and on into the empty torso.
 */
const NECK_FROM = [0, 1.36, -0.02] as const;
const NECK_TO = [0, 1.52, -0.02] as const;
const NECK_R = 0.115;
/** How long (s) a strafe dash's repulsor bloom holds a seeker that bit on it. */
const BLOOM_LIFE = 0.5;
const UP = new THREE.Vector3(0, 1, 0);
/** Auto-land is on offer within this far of the pad (m) and this high over it (m). */
export const AUTOLAND_RANGE = 300;
export const AUTOLAND_CEILING = 150;

/**
 * One flight: the suit, its flight model and body language, the camera,
 * and everything it leaves in the air. Stepped by the frame loop.
 */
/** The glide's share of its full tilt the moment E / Q goes down, and how long a hold takes to build to all of it (s). */
const GLIDE_START = 0.3;
const GLIDE_RAMP = 2.5;

export class Game {
  readonly model: FlightModel;
  readonly driver = new SuitDriver();
  readonly rig: CameraRig;
  readonly particles: Particles;
  readonly jets = new Jets();
  readonly ground: ReturnType<typeof groundProbe>;
  readonly input: FlightInput = EMPTY_INPUT();
  readonly events = new EventBus();
  readonly combat: Combat;
  readonly hitStop = new HitStop();
  /** Active local suit variant ('ironman' Mk III vs 'warmachine' Mk II). */
  suitVariant: SuitVariant = 'ironman';
  time = 0;
  private acc = 0;
  readonly head = new THREE.Vector3();
  /** The helmet view's cut-away round the head (see eyeClip.ts). */
  private readonly eyeClip = createEyeClip();
  private readonly _aim = new THREE.Vector3();
  private readonly _poundAt = new THREE.Vector3();
  /** The pound target's velocity, smoothed: its own is a frame-to-frame difference, and the lead multiplies its jitter by seconds. */
  private readonly poundVel = new THREE.Vector3();
  private controls: Controls | null = null;
  /** The pilot has the stick (set by the app each frame): E / Q in flight glide along the path rather than climb / fall. */
  pilotGlide = false;
  /** How long E / Q has been held one way in flight (s), and which way. */
  private glideHold = 0;
  private glideDir = 0;
  /** Double-tap Q free fall latch: boots cut until E / W / Shift / 2×Q or landing. */
  freefall = false;
  private wasFreefall = false;
  private wasGrounded = true;
  /** Vapour cone and shock ring at Mach 1 (and when, with hysteresis). */
  readonly sonic: SonicBoomFx;
  readonly gVapor: GVaporFx;
  /** Splashes, wakes and water running off the armour. */
  readonly water: WaterFx;
  /** Steam blown out from under the flaps on a reactor re-route. */
  private readonly vent = new ReactorVentFx();
  private wasBoosting = false;
  /** The pad capture is holding (with hysteresis, for the cue). */
  private padHeld = false;
  /** The suit is flying itself down onto the pad (L: {@link toggleAutoLand}). */
  autoLand = false;
  /** The pilot has let go since auto-land took over (from then on a hand on the controls takes it back). */
  private autoLandLetGo = false;
  private frameDt = 0;
  /** 0–1: how cleanly the air runs head-to-toe down the body (the vapour only forms then). */
  private cleanFlow = 1;
  private readonly _owed = new THREE.Vector3();
  private readonly _axis = new THREE.Vector3();
  private readonly _clip = new THREE.Vector3();
  private readonly _dashV = new THREE.Vector3();
  private readonly _bloomF = new THREE.Vector3();
  private readonly _bloomU = new THREE.Vector3();
  private readonly _vaporF = new THREE.Vector3();
  private readonly _vaporA = new THREE.Vector3();
  private readonly _vaporB = new THREE.Vector3();
  private readonly _vaporR = new THREE.Vector3();
  private readonly _vaporP = new THREE.Vector3();
  private readonly _vaporV = new THREE.Vector3();
  private readonly _jetState: JetState & { mode?: ReactorMode; overcharge?: boolean } = {
    bootL: 0,
    bootR: 0,
    palmL: 0,
    palmR: 0,
    palmBoost: 0,
  };
  /** Strafe-dash repulsor blooms still hot enough to hold a seeker. */
  private readonly blooms: { pos: THREE.Vector3; vel: THREE.Vector3; heat: number; eaten: boolean; t: number }[] = [];
  private readonly _neckTo = new THREE.Vector3();
  /** Seals the collar in the helmet view (dark, like the suit's lining). */
  private readonly neck = new THREE.Mesh(
    new THREE.CapsuleGeometry(NECK_R, NECK_TO[1] - NECK_FROM[1], 6, 16),
    new THREE.MeshStandardMaterial({ color: 0x14100f, metalness: 0.6, roughness: 0.55 }),
  );

  constructor(
    readonly world: World,
    readonly suit: Suit,
    readonly scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    opts: { maxParticles?: number } = {},
  ) {
    // Detach workshop-only flare point light so flight shaders don't compile an unused point light
    suit.detachWorkshopLights();
    // (the sea's swell at the clock the ocean is drawn at, and its foam map)
    this.ground = groundProbe(world.field, () => world.time, (ax, az, bx, bz, r, amount, inner) => world.ocean.foam(ax, az, bx, bz, r, amount, inner));
    this.model = new FlightModel(this.ground);
    this.model.landingAid = { x: PAD.x, z: PAD.y, y: PAD_Y };
    this.rig = new CameraRig(camera);
    this.particles = new Particles(world.atmosphere.uniforms, opts.maxParticles);
    this.sonic = new SonicBoomFx(world.atmosphere.uniforms);
    scene.add(this.sonic.group);
    this.gVapor = new GVaporFx(suit, world.atmosphere.uniforms);
    scene.add(this.gVapor.group);
    this.water = new WaterFx(suit);
    this.combat = new Combat(world.field, this.ground, this.model, suit, this.particles, this.events, (amount, at) => {
      this.rig.shake += amount > 15 ? 1.4 : 0.25;
      this.particles.burst('spark', at, 6, 10, undefined, 1);
    }, world.atmosphere.uniforms);
    this.combat.hitStop = this.hitStop;
    this.events.on((e) => {
      if (e.kind === 'reactorOvercharge') {
        if (e.value) this.rig.shake += 1.25;
        else this.ventReactor('PURGE');
      }
      else if (e.kind === 'reactorMode') {
        this.rig.shake += 0.14;
        this.emitReactorModeFx(e.text as ReactorMode | undefined);
        this.ventReactor((e.text as ReactorMode | undefined) ?? this.combat.reactor.mode);
      } else if (e.kind === 'laserCutterFire') this.rig.shake += 0.35;
      else if (e.kind === 'minigunStart') this.rig.shake += 0.1;
      else if (e.kind === 'minigunFire') this.rig.shake = Math.min(0.45, this.rig.shake + 0.045);
      else if (e.kind === 'cannonFire') this.rig.shake = Math.min(0.35, this.rig.shake + 0.04);
      else if (e.kind === 'launcherFire' && this.combat.weapons.variant === 'warmachine') this.rig.shake += 0.55;
      else if (e.kind === 'payloadDetonation') this.rig.shake += 1.4;
      else if (e.kind === 'hotSwapCatch') this.rig.shake += 1.6;
      else if (e.kind === 'reactivePulse') this.rig.shake += 0.9;
      else if (e.kind === 'strafeDash') this.rig.shake += 0.16;
    });
    this.neck.visible = false;
    this.neck.receiveShadow = true;
    scene.add(suit.group, this.neck, this.particles.group, this.jets.group, this.combat.group);
    patchLogDepth(suit.group);
    patchLogDepth(this.neck);
    hazeAll(suit.group, world.atmosphere.uniforms);
    hazeAll(this.neck, world.atmosphere.uniforms);
    eyeClipAll(suit.group, this.eyeClip);
    suit.forEachMesh((m) => {
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      const lit = mats.every((x) => (x as THREE.MeshStandardMaterial).isMeshStandardMaterial && !x.transparent);
      m.castShadow = lit;
      m.receiveShadow = lit;
    });
    suit.showFinal();
    suit.setSystemsPower({ reactor: 1, eyes: 1, repulsors: 1 });
    this.reset();
  }

  /** Back on the terrace by the house, facing the sea. */
  reset(): void {
    // Heading toward the sun-side horizon over the water (south-west)
    const heading = Math.atan2(-0.55, 1);
    this.freefall = false;
    this.wasFreefall = false;
    this.stopAutoLand(false);
    this.hitStop.reset();
    this.vent.reset();
    this.model.placeOnGround(PAD.x, PAD.y, heading);
    this.rig.lookHeading(heading, -0.05);
  }

  /** Switch local combat weapons & telemetry between Iron Man Mk III and War Machine Mk II. */
  setSuitVariant(variant: SuitVariant, pack: WarMachinePack | null = null): void {
    this.suitVariant = variant;
    this.combat.weapons.setVariant(variant, pack);
  }

  /** The suit was lost: a fresh run from the pad, wave one next. */
  redeploy(): void {
    this.combat.resetRun();
    this.reset();
    const n = this.combat.reserves;
    const name = this.suitVariant === 'warmachine' ? 'War Machine' : 'Mark III';
    this.events.emit('jarvis', { text: `${name} redeployed. Full armour, ${n === 1 ? 'one reserve' : `${n} reserves`}, sir.` });
  }

  /** Standing on the pad's deck: the suit can be refitted there. */
  get onPad(): boolean {
    const m = this.model;
    return m.grounded && Math.hypot(m.pos.x - PAD.x, m.pos.z - PAD.y) < PAD_R && Math.abs(m.pos.y - PAD_Y) < 2;
  }

  applyControls(c: Controls): void {
    this.controls = c;
    this.rig.turn(c.aimYaw, c.aimPitch);
    // Boosting home under auto-land, the look swings round after the travel,
    // so the chase stays behind the suit through the turn and the way in
    // (and the hover at the end faces the pad, not back along the pass)
    // On the run-in the suit turns to face the pad, and the look follows it round
    const m = this.model;
    const homing = m.homing && Math.hypot(m.vel.x, m.vel.z) > 5;
    if (this.autoLand && (homing || !m.homing)) {
      const f = this.rig.aim(this._aim);
      const off = (homing ? Math.atan2(m.vel.x, m.vel.z) : m.heading) - Math.atan2(f.x, f.z);
      this.rig.turn(Math.atan2(Math.sin(off), Math.cos(off)) * (1 - Math.exp(-this.frameDt / (homing ? 0.5 : 0.8))), 0);
    }
    // Chase and shoulder only. One mouse notch moves the lens a little under
    // half of what it used to (0.6 close … 2.2 pulled back).
    if (this.rig.mode === 'chase' || this.rig.mode === 'shoulder') {
      this.rig.zoom = THREE.MathUtils.clamp(this.rig.zoom + c.zoom * 0.035, 0.6, 2.2);
    }
    const i = this.input;
    i.aim.copy(this.rig.aim(this._aim));
    i.lateral = c.lateral;
    i.vertical = c.vertical;
    i.glide = 0;
    if (m.grounded || m.immersion > 0.3 || this.combat.down > 0 || this.autoLand) {
      this.freefall = false;
      m.cancelPound();
    } else {
      // Q with a ground target marked dives head first into a ground pound
      // (the second tap of a 2×Q, already pounding, doesn't also drop it into a fall)
      const lock = this.combat.poundLock;
      if (c.pressed.has('KeyQ') && lock && !m.poundTarget) {
        this.poundVel.copy(lock.vel);
        m.startPound(poundLead(m.pos, Math.max(m.speed, POUND_SPEED_MIN), lock.poundAt ?? lock.pos, this.poundVel, (x, z) => this.ground.surface(x, z), new THREE.Vector3()));
        this.freefall = false;
        this.events.emit('groundPound', { at: m.pos, value: 0 });
      } else if (c.freefallToggle && !m.poundTarget) {
        this.freefall = !this.freefall;
      }
      // (E, or the boost, pulls out of it)
      if (m.poundTarget && (c.pressed.has('KeyE') || c.vertical > 0.15 || c.boost)) m.cancelPound();
      if (c.freefall) this.freefall = true;
      if (this.freefall && !c.freefallToggle && (c.pressed.has('KeyE') || c.vertical > 0.15 || c.boost || c.throttle > 0.15)) {
        this.freefall = false;
      }
    }
    i.freefall = this.freefall;
    // The pilot's E / Q in flight climb and descend along the path, at a rate
    // that goes with the airspeed; 2×Q cuts the boots into a free fall
    // (scripted reels keep the raw climb / fall command)
    // — and the longer the key's held, the steeper it goes: a nudge first,
    // building to the full climb or dive over GLIDE_RAMP s
    if (this.pilotGlide && !i.freefall && m.flightness > 0.5 && !m.grounded) {
      const dir = Math.abs(c.vertical) > 0.05 ? Math.sign(c.vertical) : 0;
      this.glideHold = dir !== 0 && dir === this.glideDir ? this.glideHold + this.frameDt : 0;
      this.glideDir = dir;
      i.glide = c.vertical * (GLIDE_START + (1 - GLIDE_START) * THREE.MathUtils.smoothstep(this.glideHold, 0, GLIDE_RAMP));
      i.vertical = 0;
    } else {
      this.glideHold = 0;
      this.glideDir = 0;
    }
    i.throttle = c.throttle;
    i.boost = c.boost;
    i.brake = c.brake;
    i.stance = this.combat.weapons.stance;
    // Rebooting: the stick is dead
    if (this.combat.down > 0) {
      i.vertical = i.lateral = i.throttle = i.glide = 0;
      i.boost = i.brake = i.freefall = false;
    }
    // Backing up in a hover: S with the throttle already closed
    i.forward = c.forward + (c.throttle < 0 && this.model.speedCmd < 1 ? -1 : 0);
    if (c.pressed.has('Tab')) this.toggleAutoLand();
    if (c.strafeDash && this.combat.down <= 0 && !this.combat.lost && !this.autoLand) {
      if (this.model.strafeDash(c.strafeDash)) {
        this.events.emit('strafeDash', { at: this.model.pos, value: c.strafeDash });
        // The pushing palm's bloom, blown out to the far side: a seeker in
        // its last instant may bite on it instead of the suit
        const m = this.model;
        const out = this._dashV.crossVectors(m.forward(this._bloomF), m.up(this._bloomU)).normalize().multiplyScalar(-c.strafeDash);
        const bloom = { pos: m.pos.clone().addScaledVector(out, 1.2), vel: out.multiplyScalar(25).add(m.vel), heat: 2, eaten: false, t: BLOOM_LIFE };
        this.blooms.push(bloom);
        this.combat.missiles.offerBloom(bloom, m.pos, m.vel);
      }
    }
    // (it drifts off on the plume and cools; a seeker still on it flies on blind)
    for (let i = this.blooms.length - 1; i >= 0; i--) {
      const b = this.blooms[i];
      b.pos.addScaledVector(b.vel, this.frameDt);
      b.t -= this.frameDt;
      if (b.t <= 0) b.eaten = true;
      if (b.eaten) this.blooms.splice(i, 1);
    }
    // A hand on the stick, the throttle or the boost takes it back (once
    // they've been let go: whatever was held as L went in doesn't count)
    if (this.autoLand) {
      const hands = Math.abs(c.lateral) > 0.3 || Math.abs(c.vertical) > 0.5 || Math.abs(c.forward) > 0.3 || Math.abs(c.throttle) > 0.3 || c.boost;
      if (!hands) this.autoLandLetGo = true;
      else if (this.autoLandLetGo) this.stopAutoLand(true);
    }
    if (this.autoLand) {
      // (the brakes and palms take the speed off a fast arrival; slower,
      // they'd only drag against the run in)
      i.lateral = i.vertical = i.throttle = i.forward = 0;
      i.boost = false;
      i.brake = this.model.speed > 45;
    }
    this.model.autoLand = this.autoLand;
  }

  /** Auto-land can be handed the suit now: in the air, near the pad, systems up. */
  get autoLandReady(): boolean {
    const m = this.model;
    if (this.autoLand || m.grounded || m.power < 0.5 || this.combat.down > 0) return false;
    const h = m.pos.y - m.hipHeight() - PAD_Y;
    return Math.hypot(m.pos.x - PAD.x, m.pos.z - PAD.y) < AUTOLAND_RANGE && h > -1 && h < AUTOLAND_CEILING;
  }

  /** Hand the suit to auto-land (or take it back). */
  toggleAutoLand(): void {
    if (this.autoLand) this.stopAutoLand(true);
    else if (this.autoLandReady) {
      this.autoLand = true;
      this.autoLandLetGo = false;
      this.events.emit('autoLand', { at: this.model.pos, value: 1 });
      this.events.emit('jarvis', { text: 'Auto-land engaged. Bringing you in, sir.' });
    }
  }

  private stopAutoLand(byPilot: boolean): void {
    if (!this.autoLand) return;
    this.autoLand = false;
    this.model.autoLand = false;
    this.events.emit('autoLand', { at: this.model.pos, value: 0 });
    if (byPilot) this.events.emit('jarvis', { text: 'Auto-land off. You have control.' });
  }

  update(dt: number, rawDt = dt): void {
    this.time += dt;
    this.frameDt = dt;
    this.events.time = this.time;
    this.acc += dt;
    this.model.power += ((this.combat.down > 0 ? 0 : 1) - this.model.power) * (1 - Math.exp(-dt / 0.25));
    this.lockPound();
    const h = 1 / PHYSICS_HZ;
    let steps = 0;
    while (this.acc >= h && steps < 12) {
      this.model.step(h, this.input);
      this.onContact();
      this.acc -= h;
      steps++;
    }
    if (steps >= 12) this.acc = 0;

    this.watchFlight();
    // Down (or knocked out of the sky): it's done
    if (this.autoLand && (this.model.grounded || this.combat.down > 0)) this.stopAutoLand(!this.model.grounded);
    const aim = this.rig.aim(this._aim);

    // Advance micro hit-stop using unscaled rawDt so impact pauses recover cleanly
    this.hitStop.update(rawDt);

    // Weapons sight from the pilot's eye; a planted camera isn't where he is
    const eye = this.rig.mode === 'flyby' || this.rig.mode === 'attract' ? this.head : this.rig.camera.position;
    if (this.controls) {
      this.combat.update(dt, this.time, this.controls, aim, eye);
      this.rig.shake += this.combat.consumeShake();
    }
    // The physics runs on a fixed 120 Hz clock, so a rendered frame lands 0,
    // 1, 2 or 3 steps on from the last: drawn raw, the suit (and anything
    // watching it, like the cinematic cameras) judders by whole steps — a
    // couple of metres at speed. Draw the frame at the render clock instead:
    // carry the body on by the time the physics still owes it (< 1 step),
    // then hand the true state back to the physics
    // (the shift is kept, not re-derived from the velocity on the way back:
    // a shot's recoil lands in between, and undoing it at the new velocity
    // left the suit a few mm off every time — a creep under sustained fire)
    const owed = this._owed.copy(this.model.vel).multiplyScalar(this.acc);
    // …but never down past the ground the next step will stop it on: diving
    // in fast, the carry put the suit (and the chase camera) a metre under
    // the hillside for the frame before the touchdown
    const mp = this.model.pos;
    if (owed.y < 0 && !this.model.grounded && !this.ground.isWater(mp.x + owed.x, mp.z + owed.z)) {
      const floor = this.ground.surface(mp.x + owed.x, mp.z + owed.z) + this.model.hipHeight();
      owed.y = Math.max(owed.y, Math.min(0, floor - mp.y));
    }
    this.model.pos.add(owed);
    this.driver.update(dt, this.suit, this.model, aim, this.combat.weapons.arms);
    // Hero landing: the fist hits the ground a beat after the boots
    const strike = this.driver.strike;
    if (strike) {
      this.driver.strike = null;
      this.rig.shake += 0.7;
      this.particles.burst('dust', strike.at, 12, 6, new THREE.Vector3(0, 0.6, 0), 1, { scale: 0.9 });
      this.particles.burst('spark', strike.at, 14, 6, new THREE.Vector3(0, 1, 0), 1);
    }
    this.suit.update(dt);
    this.world.pad.update(dt, this.model);
    // Shots leave the suit's hardware where it is drawn this frame
    if (this.controls) this.combat.afterPose();
    this.suit.boneWorldPoint('head', EYE_AT, this.head);
    this.rig.setReactorState(this.combat.reactor.mode, this.combat.reactor.modePulse, this.combat.reactor.overchargeActive);
    this.rig.update(dt, this.model, this.head, this.ground);
    // The suit's own shadow box rides with it
    const sun = this.world.atmosphere.sun;
    sun.target.position.copy(this.model.pos);
    sun.position.copy(this.model.pos).addScaledVector(this.world.atmosphere.uniforms.uSunDir.value as THREE.Vector3, 120);
    // In the helmet the pilot sees his own suit (arms, chest, boots) from
    // outside only, with the helmet itself cut away round the eye
    const helmet = this.rig.mode === 'helmet';
    this.suit.boneWorldPoint('head', HELMET_CLIP_AT, this._clip);
    this.eyeClip.uEyeClip.value.set(this._clip.x, this._clip.y, this._clip.z, helmet ? HELMET_CLIP_R : 0);
    this.neck.visible = helmet;
    if (helmet) {
      const a = this.suit.boneWorldPoint('chest', NECK_FROM, this.neck.position);
      const b = this.suit.boneWorldPoint('neck', NECK_TO, this._neckTo);
      b.sub(a);
      a.addScaledVector(b, 0.5);
      this.neck.quaternion.setFromUnitVectors(UP, b.normalize());
    }
    const o = this.driver.outputs;
    this.jets.eye = helmet ? this.rig.camera.position : null;
    const jetState = this._jetState;
    jetState.bootL = o.bootL;
    jetState.bootR = o.bootR;
    jetState.palmL = o.palmL;
    jetState.palmR = o.palmR;
    jetState.palmBoost = o.palmBoost;
    jetState.mode = this.combat.reactor.mode;
    jetState.overcharge = this.combat.reactor.overchargeActive;
    this.jets.update(dt, this.suit, jetState, this.ground, this.particles, this.model.vel);
    // Strafe dash: the pushing palm's exhaust blows out of that palm, along
    // its jet (right dash → the left hand firing off to the left)
    if (this.model.strafeDashActive > 0 && this.model.strafeDashDir !== 0) {
      const i = this.model.strafeDashDir > 0 ? 0 : 1;
      const k = i === 0 ? o.palmL : o.palmR;
      if (k > 0.35) {
        const n = this.jets.palmNozzle(i);
        const v = this._dashV.copy(n.dir).multiplyScalar(22 * k).add(this.model.vel);
        for (let j = 0; j < 2; j++) this.particles.emit('plasma', n.pos, v, { scale: 0.7, life: 0.45 });
        this.particles.burst('vapor', n.pos, 1, 9 * k, n.dir, 0.35, { scale: 0.9, life: 0.5 });
      }
    }
    this.vent.update(dt, this.suit, this.particles, this.model.vel);
    this.water.update(dt, this.model, this.particles);
    this.particles.update(dt, this.rig.camera);
    this.sonic.update(dt, this.model.pos, this.model.vel, this.model.speed / SPEED_OF_SOUND, this.cleanFlow);
    this.gVapor.group.visible = !helmet;
    this.gVapor.update(dt, this.suit, this.rig.camera, this.model.gLoad, this.model.speed, this.model.flightness, this.model.pos.y);
    this.model.pos.sub(owed);
  }

  /** Take-off, boost and the sound barrier. */
  private watchFlight(): void {
    const m = this.model;
    if (this.wasGrounded && !m.grounded) this.events.emit('takeoff', { at: m.pos });
    this.wasGrounded = m.grounded;
    if (this.freefall !== this.wasFreefall) {
      if (this.freefall) {
        this.events.emit('freefall', { at: m.pos, value: 1 });
      } else if (!m.grounded && m.immersion <= 0.3 && this.combat.down <= 0 && !this.autoLand) {
        this.events.emit('freefall', { at: m.pos, value: 0, text: m.vel.y < -15 ? 'catch' : 'hover' });
      }
      this.wasFreefall = this.freefall;
    }
    if (m.boosting !== this.wasBoosting) this.events.emit(m.boosting ? 'boostStart' : 'boostEnd', { at: m.pos });
    this.wasBoosting = m.boosting;
    const held = m.padPull > (this.padHeld ? 0.3 : 0.7);
    if (held !== this.padHeld) this.events.emit('padCapture', { at: m.pos, value: held ? 1 : 0 });
    this.padHeld = held;
    if (this.sonic.crossed(m.speed / SPEED_OF_SOUND, this.frameDt)) {
      // The pilot still doesn't hear his own boom; the shock does jolt the
      // picture, the same kick as the first flight sim
      this.events.emit('sonicBoom', { at: m.pos, value: m.speed });
      this.combat.onSonicBoom(m.pos, m.vel);
      this.rig.shake += 1.6;
    }
    // Transonic: the vapour cone (SonicBoomFx) clings to the suit; a few
    // wisps tear off its rim. Only with the body flying head first into the
    // air: a reversal swings it broadside and tail first while the speed it
    // spends on the turn bleeds back through the barrier, and a cone and
    // wisps laid along the travel then stood off the suit like a parachute
    const align = m.speed > 1 ? m.thrustAxis(this._axis).dot(m.vel) / m.speed : 1;
    this.cleanFlow = THREE.MathUtils.smoothstep(align, 0.8, 0.95);
    const trans = Math.exp(-Math.pow((m.mach - 0.975) / 0.035, 2)) * Math.exp(-Math.max(0, m.pos.y) / 3500) * this.cleanFlow;
    if (trans > 0.15 && Math.random() < trans * 0.3) {
      const f = this._vaporF.copy(m.vel).normalize();
      const a = this._vaporA.crossVectors(UP, f).normalize();
      const b = this._vaporB.crossVectors(f, a);
      const v = this._vaporV.copy(m.vel).multiplyScalar(0.92);
      for (let i = 0; i < 6; i++) {
        const t = Math.random() * Math.PI * 2;
        const r = this._vaporR.copy(a).multiplyScalar(Math.cos(t)).addScaledVector(b, Math.sin(t));
        const p = this._vaporP.copy(m.pos).addScaledVector(r, 0.9 + Math.random() * 0.6).addScaledVector(f, -0.3);
        this.particles.emit('vapor', p, v, { scale: 1.6 * trans });
      }
    }
    // (high-g vapour off the back and the tips: GVaporFx)
  }

  /** Ground pound: in the air, mark the ground target 2×Q would drive the suit down onto. */
  private lockPound(): void {
    const m = this.model;
    const c = this.combat;
    const prev = c.poundLock;
    let lock: typeof prev = null;
    if (m.poundTarget) {
      lock = prev && prev.alive ? prev : null;
      // (the target's moving: steer onto where it'll be, not where it was)
      if (lock) {
        this.poundVel.lerp(lock.vel, 1 - Math.exp(-this.frameDt / 0.35));
        m.retargetPound(poundLead(m.pos, m.poundRate, lock.poundAt ?? lock.pos, this.poundVel, (x, z) => this.ground.surface(x, z), this._poundAt));
      }
    } else if (!m.grounded && !this.autoLand && c.down <= 0 && !c.lost && m.immersion < 0.3) {
      lock = pickPoundTarget(m.pos, this.rig.aim(this._aim), c.hostiles, this.ground, prev);
    }
    if (lock && lock !== prev) this.events.emit('lockTick', { at: lock.pos, value: 1 });
    c.poundLock = lock;
  }

  private onContact(): void {
    const m = this.model;
    if (m.contact === 'none') return;
    // (the ground never hurts the suit: every hard arrival is a hero landing)
    this.events.emit(m.contact, { at: m.pos, value: m.impactSpeed });
    const below = m.pos.clone();
    below.y = this.ground.surface(m.pos.x, m.pos.z) + 0.1;
    if (m.contact === 'heroLanding') {
      // Harder the arrival, the bigger the ring
      const k = THREE.MathUtils.clamp((m.impactSpeed - 7) / 30, 0, 1);
      const pound = m.poundHit;
      this.rig.shake += (pound ? 2.4 : 1.2) + this.combat.onHeroLanding(below, m.impactSpeed, pound);
      if (pound) {
        this.hitStop.trigger(0.09, 0.08);
        this.events.emit('groundPound', { at: below, value: 1 });
      }
      // A ring of dust blown flat off the impact, low and quick to settle
      for (let i = 0; i < 22; i++) {
        const a = (i / 22) * Math.PI * 2;
        this.particles.emit('dust', below, new THREE.Vector3(Math.cos(a) * 16, 0.4, Math.sin(a) * 16), { scale: 0.55 + 0.4 * k, life: 0.6 + 0.4 * k });
      }
      this.particles.burst('spark', below, 18, 7, new THREE.Vector3(0, 0.8, 0), 1);
    } else if (m.contact === 'splash') {
      this.rig.shake += Math.min(1.5, m.impactSpeed / 25);
      this.water.plunge(below, m.impactSpeed, m.impactVel, this.ground, this.particles);
    } else if (m.contact === 'skip') {
      this.rig.shake += Math.min(0.8, m.impactSpeed / 30);
      this.water.skip(below, m.impactSpeed, m.impactVel, this.ground, this.particles);
    } else if (m.contact === 'touchdown') {
      this.particles.burst('dust', below, 10, 5, new THREE.Vector3(0, 0.2, 0), 1);
    }
    if (m.contact === 'landed' || m.contact === 'touchdown' || m.contact === 'heroLanding') this.gradePad(below);
  }

  /** Set down on the pad: graded on how near its centre the boots came down. */
  private gradePad(below: THREE.Vector3): void {
    const m = this.model;
    const offset = Math.hypot(m.pos.x - PAD.x, m.pos.z - PAD.y);
    if (offset >= PAD_R || Math.abs(below.y - 0.1 - PAD_Y) > 0.05) return;
    const grade = gradeLanding(offset);
    this.world.pad.landed(grade);
    this.events.emit('padLanding', { at: m.pos, value: offset, text: grade });
    if (grade === 'onPad') return;
    // The boots' wash blown flat across the deck, out from the mark
    const n = grade === 'bullseye' ? 14 : 8;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      this.particles.emit('dust', below, new THREE.Vector3(Math.cos(a) * 12, 0.2, Math.sin(a) * 12), { scale: 0.3, life: 0.4 });
    }
    if (grade === 'bullseye') {
      this.rig.shake += 0.35;
      this.particles.burst('spark', below, 10, 4, new THREE.Vector3(0, 1, 0), 1);
    }
  }

  /** Crack the flaps for this re-route and blow the steam out from under them. */
  private ventReactor(kind: VentKind): void {
    const p = this.vent.trigger(kind);
    if (p) this.driver.vent(p.flaps, p.dur + 0.15, p.open);
  }

  /** Emit a crisp reactor-routing plasma & spark puff around the suit when switching modes. */
  private emitReactorModeFx(mode: ReactorMode = this.combat.reactor.mode): void {
    const at = this.model.pos;
    const baseVel = this.model.vel;
    let c0: THREE.Color;
    let c1: THREE.Color;
    if (mode === 'THRUST') {
      c0 = new THREE.Color(2.6, 8.8, 14);
      c1 = new THREE.Color(0.4, 2.2, 6);
    } else if (mode === 'WEAPONS') {
      c0 = new THREE.Color(14, 5.5, 1.5);
      c1 = new THREE.Color(6, 1.2, 0.2);
    } else if (mode === 'SHIELDS') {
      c0 = new THREE.Color(2.8, 6.5, 14);
      c1 = new THREE.Color(12, 9.5, 3);
    } else {
      c0 = new THREE.Color(5, 9, 12);
      c1 = new THREE.Color(1, 3, 5);
    }
    this.particles.emit('plasma', at, baseVel, { scale: 1.3, life: 0.9, color: c0, end: c1 });
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + Math.random() * 0.4;
      const v = this._dashV.set(Math.cos(a) * 6, (Math.random() - 0.5) * 4, Math.sin(a) * 6).add(baseVel);
      this.particles.emit('spark', at, v, { scale: 1.1, life: 0.65, color: c0, end: c1 });
    }
  }
}
