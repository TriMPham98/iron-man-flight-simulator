import * as THREE from 'three';
import type {
  FxBurst,
  PieceFrame,
  SuitUpFrame,
} from '../animation/suitUpChoreography';
import type { ArmorPieceId } from './armorPieces';
import type { ArmorPiece } from './waves';
import {
  loadSuitModel,
  SUIT_GROUND_CLEARANCE,
  type GlowMaterial,
} from './loadSuitModel';
import { boneSpec, type BoneName } from './rig';
import { applyPose, BIND_POSE, bindRig, type SuitPose, type SuitRig } from './rigPose';
import { FloorHatches, RigOverlay, SuitParticles } from './suitEffects';
import {
  applySystemUniforms,
  type SuitSystem,
  type SystemPowers,
  type SystemVisuals,
} from './systemsGlow';
import type { ReactorMode } from '../flight/sim/reactorPower';
import {
  createDiagnosticScan,
  type DiagnosticScan,
} from './diagnosticScan';
import { FitKinematics } from '../workshop/fittingKinematics';
import type { FlapId, FlightCheckFrame } from '../animation/flightCheck';
import { armorPieceDef } from './armorPieces';
import { buildFlightFlaps, flapMotion, type Flap } from './flightFlaps';
import { FlightFx, type PalmEmitter } from './flightFx';
import { ReactorPowerDown } from './reactorFx';
import { WeaponsFx, type WeaponTarget } from './weaponsFx';
import { FIT_TASKS } from '../workshop/fittingProgram';
import { FOOT_HATCH_RADIUS, ROOM_HEIGHT } from '../workshop/workshopEnvironment';

/** Stow clip planes parked out of reach (nothing clipped). */
const NO_CLIP = 1e4;
/** Cached palm measurements so flight Suit.create() avoids two 2K getImageData readbacks. */
let cachedPalms: PalmEmitter[] | null = null;

/**
 * The rigged Mark III: skinned seamless mesh, skinned suit-up pieces, the
 * fitting hologram and its effects. Choreography drives it one frame at a
 * time through {@link applyFrame}; robots read the same part frames through
 * {@link kin}.
 */
export class Suit {
  readonly group = new THREE.Group();
  pieces: ArmorPiece[] = [];
  rig!: SuitRig;
  /** Part frames (cradle → carry → socket) on the posed rig. */
  kin!: FitKinematics;
  private model!: THREE.Group;
  private modelInv = new THREE.Matrix4();
  private finalModel: THREE.Group | null = null;
  private finalMesh!: THREE.SkinnedMesh;
  private hologram!: THREE.SkinnedMesh;
  private hologramMat!: THREE.ShaderMaterial;
  private overlay!: RigOverlay;
  private hatches!: FloorHatches;
  private particles!: SuitParticles;
  private glowMaterials: GlowMaterial[] = [];
  private powers: SystemPowers = { reactor: 0, eyes: 0, repulsors: 0 };
  private systemVisuals: SystemVisuals = {};
  private reactorMode: ReactorMode = 'BALANCED';
  private modePulse = 0;
  private overchargeActive = false;
  private shieldFlash = 0;
  private shieldAura!: THREE.SkinnedMesh;
  private shieldAuraMat!: THREE.ShaderMaterial;
  private assemblyMode = true;
  private diagnostic: DiagnosticScan | null = null;
  /** Frame with every part waiting on its cradle (reset target). */
  private restFrame: SuitUpFrame | null = null;
  private readonly frames = new Map<ArmorPieceId, THREE.Matrix4>();
  /**
   * Dark inside of the shell, drawn wherever the armor is seen from behind
   * (into an open flap, under a raised plate) so the suit never reads as
   * hollow or see-through during the flight check.
   */
  private cavity!: THREE.SkinnedMesh;
  /** Back faces of each moving flap (it swings away from the cavity). */
  private flapBacks = new Map<Flap, THREE.SkinnedMesh>();
  private flightFx!: FlightFx;
  /** Palm repulsor centres + normals, measured off the gauntlets (bind space). */
  palms: PalmEmitter[] = [];
  private weapons!: WeaponsFx;
  private readonly reactorFx = new ReactorPowerDown();
  private flightActive = false;
  private flaps: Flap[] = [];
  private readonly _ventP: [number, number, number] = [0, 0, 0];
  private readonly _ventD: [number, number, number] = [0, 0, 0];
  private flapRests = new Map<ArmorPieceId, THREE.SkinnedMesh>();
  private flapped = new Set<ArmorPieceId>();
  /**
   * World clip at the deck and the ceiling, shared by every part: parts
   * riding their stands away vanish into the floor ports / ceiling irises
   * instead of passing through the slab. Parked out of reach otherwise
   * (the planes always exist, so turning them on never recompiles).
   */
  private readonly pieceById = new Map<ArmorPieceId, ArmorPiece>();
  private readonly pieceFrameScratch = new Map<ArmorPieceId, PieceFrame>();
  private readonly stowClip = [
    new THREE.Plane(new THREE.Vector3(0, 1, 0), NO_CLIP),
    new THREE.Plane(new THREE.Vector3(0, -1, 0), NO_CLIP),
  ];
  private readonly _hm = new THREE.Matrix4();

  private readonly _bm = new THREE.Matrix4();
  private readonly _tf = new THREE.Matrix4();
  private readonly _v = new THREE.Vector3();
  private readonly _dir = new THREE.Vector3();

  private constructor() {
    this.group.name = 'suit';
  }

  static async create(onProgress?: (r: number) => void): Promise<Suit> {
    const suit = new Suit();
    const loaded = await loadSuitModel(onProgress);
    suit.model = loaded.group;
    suit.group.add(loaded.group);
    suit.pieces = loaded.pieces;
    suit.finalModel = loaded.finalModel;
    suit.glowMaterials = loaded.glowMaterials;
    suit.rig = loaded.rig;
    suit.hologram = loaded.hologram;
    suit.finalMesh = loaded.finalMesh;
    suit.hologramMat = loaded.hologram.material as THREE.ShaderMaterial;

    // Lift whole rig in world space only — bind pose stays feet-at-0.
    suit.group.position.y = SUIT_GROUND_CLEARANCE;
    // Slight heroic lean
    suit.group.rotation.x = -0.03;

    // Bind once the rig sits at its final world placement. Every skinned
    // mesh shares the skeleton and binds against the model group, so a
    // piece's own matrix (identity when docked) composes on top of skinning.
    suit.group.updateMatrixWorld(true);
    const skeleton = bindRig(suit.rig);
    const bindMatrix = suit.model.matrixWorld.clone();
    suit.modelInv.copy(bindMatrix).invert();
    // Flight-check flaps: the model's own panels, split off their parts
    const split = buildFlightFlaps(suit.pieces);
    suit.flaps = split.flaps;
    suit.flapRests = split.rests;
    for (const f of split.flaps) for (const id of f.parts) suit.flapped.add(id);
    const flapMeshes = [
      ...split.flaps.map((f) => f.mesh),
      ...split.flaps.flatMap((f) => (f.walls ? [f.walls] : [])),
      ...split.rests.values(),
    ];
    for (const m of flapMeshes) suit.model.add(m);
    for (const p of suit.pieces) {
      suit.pieceById.set(p.id, p);
      ((p.mesh as THREE.Mesh).material as THREE.Material).clippingPlanes = suit.stowClip;
    }
    // Interior shell: back faces only, pushed back in depth so where the
    // model has two layers back to back (one facing in, one out) the outer
    // face always wins and nothing flickers
    const inside = new THREE.MeshStandardMaterial({
      color: 0x14100f,
      metalness: 0.6,
      roughness: 0.55,
      side: THREE.BackSide,
      polygonOffset: true,
      polygonOffsetFactor: 2,
      polygonOffsetUnits: 4,
    });
    const shell = (geo: THREE.BufferGeometry, name: string) => {
      const m = new THREE.SkinnedMesh(geo, inside);
      m.name = name;
      m.frustumCulled = false;
      m.visible = false;
      suit.model.add(m);
      return m;
    };
    suit.cavity = shell(loaded.finalMesh.geometry, 'suit-cavity');
    for (const f of split.flaps) {
      // A plate drawn from both sides already shows its own back; a second
      // back-face shell on it fights it for depth
      const mats = Array.isArray(f.mesh.material) ? f.mesh.material : [f.mesh.material];
      if (mats.every((m) => m.side === THREE.DoubleSide)) continue;
      const back = shell(f.mesh.geometry, `flap-back-${f.id}`);
      back.matrixAutoUpdate = false;
      suit.flapBacks.set(f, back);
    }
    suit.shieldAuraMat = createShieldAuraMaterial();
    suit.shieldAura = new THREE.SkinnedMesh(loaded.finalMesh.geometry, suit.shieldAuraMat);
    suit.shieldAura.name = 'suit-shield-aura';
    suit.shieldAura.bindMode = THREE.DetachedBindMode;
    suit.shieldAura.frustumCulled = false;
    suit.shieldAura.renderOrder = 2;
    suit.shieldAura.visible = false;
    suit.model.add(suit.shieldAura);

    const meshes: THREE.SkinnedMesh[] = [
      ...flapMeshes,
      suit.cavity,
      ...suit.flapBacks.values(),
      loaded.finalMesh,
      loaded.hologram,
      suit.shieldAura,
      ...suit.pieces.map((p) => p.mesh as THREE.SkinnedMesh),
    ];
    for (const m of meshes) m.bind(skeleton, bindMatrix);
    suit.kin = new FitKinematics(suit.rig, bindMatrix);
    for (const p of suit.pieces) suit.frames.set(p.id, new THREE.Matrix4());

    suit.overlay = new RigOverlay(suit.rig);
    suit.model.add(suit.overlay.group);
    // Centre hatch glow sits on the platform top (= the soles, model y 0)
    suit.hatches = new FloorHatches(0, 0, FOOT_HATCH_RADIUS, 0.002);
    suit.model.add(suit.hatches.group);
    suit.particles = new SuitParticles();
    suit.model.add(suit.particles.group);
    suit.palms = cachedPalms ?? (cachedPalms = measurePalms(suit.pieces));
    suit.flightFx = new FlightFx(suit.palms);
    suit.model.add(suit.flightFx.group);
    suit.weapons = new WeaponsFx(suit.flaps);
    suit.model.add(suit.weapons.group);
    suit.model.add(suit.reactorFx.group);

    suit.resetToStart();
    return suit;
  }

  // ── Frame application ─────────────────────────────────────────────

  /** Apply one evaluated choreography frame (pose, pieces, FX, systems). */
  applyFrame(frame: SuitUpFrame): void {
    this.endFlightCheck();
    this.stowClip[0].constant = NO_CLIP;
    this.stowClip[1].constant = NO_CLIP;
    this.setPose(frame.pose);

    if (frame.final) {
      this.showFinal();
    } else {
      this.assemblyMode = true;
      this.shieldAura.visible = false;
      if (this.finalModel) this.finalModel.visible = false;
      this.placePieces(frame.pieces);
    }

    this.hologramMat.uniforms.uReveal.value = frame.hologramReveal;
    this.hologramMat.uniforms.uClipBelow.value = frame.hologramClipBelow ?? -0.2;
    this.hologramMat.uniforms.uOpacity.value = frame.hologramOpacity;
    this.hologram.visible =
      !frame.final && frame.hologramOpacity > 0.003 && frame.hologramReveal > 0;
    this.overlay.update(frame.final ? 0 : frame.rigOpacity);
    this.hatches.setOpen(frame.hatch);
    const sealPulse = frame.sealPulse ?? 0;
    if (sealPulse > 0.005) {
      this.systemVisuals = { rimColor: 0x7beeff, rimStrength: sealPulse * 0.42 };
    } else if (this.reactorMode === 'BALANCED' && !this.overchargeActive && this.shieldFlash <= 0.005 && this.systemVisuals.rimStrength) {
      this.systemVisuals = {};
    }
    this.setSystemsPower(frame.systems);
  }

  /**
   * Put every part where its fitting channels say: cradle, robot carry,
   * insertion, or seated. Mesh matrix = frame · dock⁻¹ (identity when home).
   */
  private placePieces(pieceFrames: readonly PieceFrame[]): void {
    const byId = this.pieceFrameScratch;
    byId.clear();
    for (let i = 0; i < pieceFrames.length; i++) byId.set(pieceFrames[i].id, pieceFrames[i]);
    for (const task of FIT_TASKS) {
      const lead = byId.get(task.pieces[0]);
      if (!lead) continue;
      this.kin.taskFrame(task, lead, this._tf);
      for (const id of task.pieces) {
        const pf = byId.get(id);
        const piece = this.pieceById.get(id);
        if (!pf || !piece) continue;
        const frame = this.frames.get(id)!;
        this.kin.pieceFrame(task, this._tf, pf, frame);
        this.kin.meshMatrix(id, frame, piece.mesh.matrix);
        piece.mesh.matrixWorldNeedsUpdate = true;
        piece.mesh.visible = this.assemblyMode;
      }
    }
  }

  /**
   * Every part still on a cradle rides its stand by `shift`
   * (world y, per task) and is clipped at the deck / ceiling as it goes
   * through. Call after {@link applyFrame} (which parks the clip again).
   */
  rideStands(shift: (taskId: string) => number): void {
    // World up in model space (the rig stands with a slight lean)
    const up = this._dir.set(0, 1, 0).transformDirection(this.modelInv);
    for (const task of FIT_TASKS) {
      const dy = shift(task.id);
      if (dy === 0) continue;
      // Clip only while something rides (boots sinking into their hatch
      // below the deck stay whole)
      this.stowClip[0].constant = 0;
      this.stowClip[1].constant = ROOM_HEIGHT;
      this._bm.makeTranslation(up.x * dy, up.y * dy, up.z * dy);
      for (const id of task.pieces) {
        const piece = this.pieces.find((p) => p.id === id);
        if (!piece) continue;
        piece.mesh.matrix.premultiply(this._bm);
        piece.mesh.matrixWorldNeedsUpdate = true;
      }
    }
  }

  /** Seamless suit geometry (bind pose, model space). */
  get finalGeometry(): THREE.BufferGeometry {
    return this.finalMesh.geometry;
  }

  /** Bind-pose bounds of a part (model space). */
  pieceBounds(id: ArmorPieceId): THREE.Box3 | null {
    const piece = this.pieces.find((p) => p.id === id);
    const geo = (piece?.mesh as THREE.Mesh | undefined)?.geometry;
    if (!geo) return null;
    if (!geo.boundingBox) geo.computeBoundingBox();
    return geo.boundingBox;
  }

  /**
   * Carries the whole rig through the world (flight sim): a world transform
   * applied on top of the pose's own root placement. Skinned meshes, flaps,
   * weapons and FX all follow the bones, so the suit flies as one.
   */
  private carrier: THREE.Matrix4 | null = null;
  private readonly _carrier = new THREE.Matrix4();

  /** Fly the rig: a world matrix for the suit's model frame (null = stand in place). */
  setCarrier(world: THREE.Matrix4 | null): void {
    if (!world) {
      this.carrier = null;
      return;
    }
    this.carrier = this._carrier.multiplyMatrices(this.modelInv, world);
  }

  /** Pose the skeleton and refresh bone world matrices. */
  setPose(pose: SuitPose): void {
    applyPose(this.rig, pose);
    if (this.carrier) {
      const r = this.rig.root;
      this._hm.compose(r.position, r.quaternion, r.scale).premultiply(this.carrier);
      this._hm.decompose(r.position, r.quaternion, r.scale);
    }
    this.rig.root.updateWorldMatrix(true, true);
  }

  /** Fire a spark / steam burst at a bone-carried bind-space point. */
  emitBurst(b: FxBurst): void {
    const spec = boneSpec(b.bone);
    const bone = this.rig.bones[b.bone];
    const sample = (out: THREE.Vector3) => {
      this._bm.multiplyMatrices(this.modelInv, bone.matrixWorld);
      out
        .set(b.at[0] - spec.head[0], b.at[1] - spec.head[1], b.at[2] - spec.head[2])
        .applyMatrix4(this._bm);
    };
    sample(this._v);
    const dir = b.dir ? this._dir.set(b.dir[0], b.dir[1], b.dir[2]).normalize() : undefined;
    // Suit vents fire as pressure jets along their vent direction and track the bone
    const isSteam = b.kind === 'steam';
    this.particles.burst(b.kind, this._v, b.count, dir, {
      jet: isSteam,
      anchor: isSteam ? sample : undefined,
    });
  }

  /** Latest decaying spark-flash intensity (0–1.6) and its world-space position. */
  sparkFlash(outWorldPos: THREE.Vector3): number {
    const energy = this.particles.flashState(outWorldPos);
    if (energy > 0) outWorldPos.applyMatrix4(this.model.matrixWorld);
    return energy;
  }

  /** Arc reactor world position (pushed slightly forward off the chest plate). */
  reactorWorldPoint(out: THREE.Vector3): THREE.Vector3 {
    return this.boneWorldPoint('chest', [0, 1.38, 0.28], out);
  }

  clearFx(): void {
    this.particles.clear();
  }

  /** Hold back new sparks and smoke (the cycle run fast to somewhere). */
  muteFx(muted: boolean): void {
    this.particles.muted = muted;
  }

  /** Burst at a world point (robot tools — rivet strikes). */
  emitWorld(kind: 'sparks' | 'steam', world: THREE.Vector3, count: number, dirWorld?: THREE.Vector3): void {
    this._v.copy(world).applyMatrix4(this.modelInv);
    const dir = dirWorld ? this._dir.copy(dirWorld).normalize() : undefined;
    this.particles.burst(kind, this._v, count, dir);
  }

  /** A bind-space point carried by a bone, in world space (current pose). */
  boneWorldPoint(bone: BoneName, at: readonly [number, number, number], out: THREE.Vector3): THREE.Vector3 {
    const h = boneSpec(bone).head;
    return out.set(at[0] - h[0], at[1] - h[1], at[2] - h[2]).applyMatrix4(this.rig.bones[bone].matrixWorld);
  }

  /**
   * Where a flight flap vents from: the middle of its trailing (bottom) edge
   * on the outer skin, and the way gas blown out from under it leaves
   * (straight out of the shell, a little down), in world space. False when
   * the suit has no such flap.
   */
  flapVent(id: FlapId, at: THREE.Vector3, dir: THREE.Vector3): boolean {
    const f = this.flaps.find((fl) => fl.id === id);
    if (!f) return false;
    const b = f.bounds;
    const bone = armorPieceDef(f.piece.id).anchor;
    const p = this._ventP;
    const d = this._ventD;
    if (id.startsWith('shoulder')) {
      // Pauldron face: swings out sideways
      const out = id.endsWith('.L') ? 1 : -1;
      p[0] = out > 0 ? b.max.x : b.min.x;
      p[1] = b.min.y;
      p[2] = 0.5 * (b.min.z + b.max.z);
      d[0] = out;
      d[1] = -0.45;
      d[2] = 0;
    } else {
      // Back, hamstring and calf plates: out behind the suit
      p[0] = 0.5 * (b.min.x + b.max.x);
      p[1] = b.min.y;
      p[2] = b.min.z;
      d[0] = 0;
      d[1] = -0.45;
      d[2] = -1;
    }
    this.boneWorldPoint(bone, p, at);
    this.boneWorldDir(bone, d, dir);
    return true;
  }

  /** A bind-space direction carried by a bone, in world space (unit). */
  boneWorldDir(bone: BoneName, dir: readonly [number, number, number], out: THREE.Vector3): THREE.Vector3 {
    return out.set(dir[0], dir[1], dir[2]).transformDirection(this.rig.bones[bone].matrixWorld);
  }

  /** Every mesh of the suit (shadow / layer setup). */
  forEachMesh(fn: (m: THREE.Mesh) => void): void {
    this.group.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) fn(o as THREE.Mesh);
    });
  }

  /** World position of a part's centre as currently placed. */
  pieceWorldPosition(id: ArmorPieceId, out: THREE.Vector3): THREE.Vector3 | null {
    const piece = this.pieces.find((p) => p.id === id);
    const frame = this.frames.get(id);
    if (!piece || !frame) return null;
    return out.copy(piece.restPosition).applyMatrix4(frame).applyMatrix4(this.model.matrixWorld);
  }

  /**
   * Per-frame: particles + hologram scanlines. `projectionScale` is the
   * drawing-buffer height / (2·tan(fov/2)) so sparks keep a physical size.
   */
  update(dt: number, projectionScale?: number): void {
    if (projectionScale) this.particles.setProjectionScale(projectionScale);
    this.particles.update(dt);
    this.hologramMat.uniforms.uTime.value += dt;
    this.shieldAuraMat.uniforms.uTime.value += dt;
    if (this.shieldFlash > 0) {
      this.shieldFlash = Math.max(0, this.shieldFlash - dt * 3.2);
      this.syncReactorVisuals();
    }
  }

  // ── Flight-control check (showcase turn) ──────────────────────────

  /**
   * Show the finished suit as its seated parts so flaps can actuate, posed
   * by the flight check. `null` / inactive hands back to the seamless suit.
   */
  setFlightCheck(f: FlightCheckFrame | null, t = 0): void {
    if (!f || !f.active) {
      this.endFlightCheck();
      return;
    }
    this.flightActive = true;
    this.setPose(f.pose);
    if (this.finalModel) this.finalModel.visible = false;
    // A part whose flaps are all seated shows as its original, unsplit
    // mesh: no seams and no coincident flap / rest faces. It only splits
    // while one of its flaps is moving. Nothing is drawn in the opening.
    const openPieces = new Set<ArmorPieceId>();
    for (const flap of this.flaps) {
      if ((f.flaps[flap.id] ?? 0) > 1e-4) for (const id of flap.parts) openPieces.add(id);
    }
    for (const piece of this.pieces) {
      const mesh = piece.mesh as THREE.Mesh;
      mesh.matrix.identity();
      mesh.matrixWorldNeedsUpdate = true;
      mesh.visible = !openPieces.has(piece.id);
    }
    for (const [id, rest] of this.flapRests) rest.visible = openPieces.has(id);
    this.cavity.visible = openPieces.size > 0;
    for (const flap of this.flaps) {
      const k = f.flaps[flap.id] ?? 0;
      const m = flap.mesh;
      const back = this.flapBacks.get(flap);
      m.visible = flap.parts.some((id) => openPieces.has(id));
      m.matrixWorldNeedsUpdate = true;
      if (back) back.visible = k > 1e-4;
      if (k <= 1e-4) {
        m.matrix.identity();
        // Walls only exist once the plate has left the shell.
        if (flap.walls) flap.walls.visible = false;
        continue;
      }
      // frame = dock · motion; mesh matrix = frame · dock⁻¹
      const frame = this.kin.dock(armorPieceDef(flap.piece.id).anchor, this._tf).multiply(flapMotion(flap, k, this._hm, f.spin[flap.id] ?? 0));
      this.kin.meshMatrix(flap.piece.id, frame, m.matrix);
      if (back) {
        back.matrix.copy(m.matrix);
        back.matrixWorldNeedsUpdate = true;
      }
      if (flap.walls) {
        flap.walls.visible = true;
        flap.walls.matrix.copy(m.matrix);
        flap.walls.matrixWorldNeedsUpdate = true;
      }
    }
    this.flightFx.update(f, t, this.rig, this.modelInv, this.particles);
    this.weapons.update(f, t, this.rig, this.modelInv, this.particles);
  }

  /** Arc reactor power-down overlay on the doff clock (s), or null to hide it. */
  setReactorPowerDown(t: number | null): void {
    this.reactorFx.update(t, this.rig, this.modelInv);
  }

  /** Weapon hardware (muzzles, magazine) and its model → world matrix (flight sim). */
  get weaponHardware(): { fx: WeaponsFx; modelWorld: THREE.Matrix4 } {
    return { fx: this.weapons, modelWorld: this.model.matrixWorld };
  }

  /** Deployed weapons for the HUD reticles, in world space. */
  weaponTargets(f: FlightCheckFrame): WeaponTarget[] {
    if (!this.flightActive) return [];
    const targets = this.weapons.targets(f);
    for (const w of targets) w.at.applyMatrix4(this.model.matrixWorld);
    return targets;
  }

  /** Detach workshop-only point lights before adding the suit to the open-world flight scene. */
  detachWorkshopLights(): void {
    this.weapons.detachLight();
  }

  private endFlightCheck(): void {
    if (!this.flightActive) return;
    this.flightActive = false;
    this.flightFx.hide();
    this.weapons.hide();
    this.cavity.visible = false;
    for (const m of this.flapBacks.values()) m.visible = false;
    for (const m of [
      ...this.flaps.map((f) => f.mesh),
      ...this.flaps.flatMap((f) => (f.walls ? [f.walls] : [])),
      ...this.flapRests.values(),
    ]) m.visible = false;
    for (const p of this.pieces) {
      p.mesh.matrix.identity();
      p.mesh.matrixWorldNeedsUpdate = true;
      p.mesh.visible = false;
    }
    this.setPose(BIND_POSE);
    if (this.finalModel) this.finalModel.visible = true;
  }

  isFlightCheckActive(): boolean {
    return this.flightActive;
  }

  // ── Visibility modes ──────────────────────────────────────────────

  /** Assembly mode with every piece hidden (pad empty). */
  showAssembly(): void {
    this.endFlightCheck();
    this.assemblyMode = true;
    this.shieldAura.visible = false;
    this.stopDiagnosticScan();
    if (this.finalModel) this.finalModel.visible = false;
    for (const p of this.pieces) p.mesh.visible = false;
  }

  /** Leave seamless mode for scrubbing — the next frame decides visibility. */
  resumeAssemblyVisuals(): void {
    this.endFlightCheck();
    this.assemblyMode = true;
    this.shieldAura.visible = false;
    this.stopDiagnosticScan();
    if (this.finalModel) this.finalModel.visible = false;
  }

  /** Seamless skinned suit; hide pieces + fitting FX. */
  showFinal(): void {
    this.assemblyMode = false;
    for (const p of this.pieces) p.mesh.visible = false;
    if (this.finalModel) this.finalModel.visible = true;
    this.hologram.visible = false;
    this.overlay.update(0);
  }

  // ── Diagnostic wireframe (showcase orbit) ─────────────────────────

  /**
   * Build wireframe geometry once while still hidden.
   * Call at showcase-orbit start so the ease-out scan has no first-frame hitch.
   */
  prepareDiagnosticScan(): void {
    if (!this.finalModel) return;
    if (!this.diagnostic) {
      this.diagnostic = createDiagnosticScan(this.finalModel);
    }
    this.diagnostic.setProgress(0);
    this.diagnostic.setVisible(false);
  }

  /**
   * Ensure the wireframe overlay exists and is visible.
   * Does **not** reset progress — use {@link setDiagnosticScanProgress}.
   */
  startDiagnosticScan(): void {
    this.endFlightCheck();
    if (!this.finalModel) return;
    // Wireframe is built from bind-pose geometry
    this.setPose(BIND_POSE);
    this.finalModel.visible = true;
    if (!this.diagnostic) {
      this.diagnostic = createDiagnosticScan(this.finalModel);
    }
    this.diagnostic.setVisible(true);
  }

  /** Drive diagnostic reveal 0–1 (no-op if scan was never started). */
  setDiagnosticScanProgress(amount: number): void {
    this.diagnostic?.setProgress(amount);
  }

  /** Hide overlay; keeps the built wireframe for the next pass. */
  stopDiagnosticScan(): void {
    if (!this.diagnostic) return;
    this.diagnostic.setProgress(0);
    this.diagnostic.setVisible(false);
  }

  isDiagnosticScanActive(): boolean {
    return !!this.diagnostic?.group.visible;
  }

  // ── Soft-restart reset ────────────────────────────────────────────

  /** Frame whose part layout is the "all parts on their cradles" state. */
  setRestFrame(frame: SuitUpFrame): void {
    this.restFrame = frame;
  }

  resetToStart(): void {
    this.endFlightCheck();
    this.powers = { reactor: 0, eyes: 0, repulsors: 0 };
    this.reactorMode = 'BALANCED';
    this.modePulse = 0;
    this.overchargeActive = false;
    this.shieldFlash = 0;
    this.systemVisuals = {};
    this.shieldAura.visible = false;
    this.applySystems();
    this.showAssembly();
    this.clearFx();
    this.setPose(BIND_POSE);
    this.hologram.visible = false;
    this.hologramMat.uniforms.uReveal.value = 0;
    this.hologramMat.uniforms.uClipBelow.value = -0.2;
    this.overlay.update(0);
    this.hatches.setOpen(0);
    if (this.restFrame) this.placePieces(this.restFrame.pieces);
  }

  // ── Systems glow ──────────────────────────────────────────────────

  /** Set one system 0–3 (reactor / eyes / repulsors; 0–1 nominal, >1 overdrive). */
  setSystemPower(system: SuitSystem, amount: number): void {
    this.powers[system] = THREE.MathUtils.clamp(amount, 0, 3);
    this.applySystems();
  }

  /** Set all systems at once (suit emissive only — scene lights unchanged). */
  setSystemsPower(powers: Partial<SystemPowers>): void {
    if (powers.reactor !== undefined) {
      this.powers.reactor = THREE.MathUtils.clamp(powers.reactor, 0, 3);
    }
    if (powers.eyes !== undefined) {
      this.powers.eyes = THREE.MathUtils.clamp(powers.eyes, 0, 3);
    }
    if (powers.repulsors !== undefined) {
      this.powers.repulsors = THREE.MathUtils.clamp(powers.repulsors, 0, 3);
    }
    this.applySystems();
  }

  /**
   * Drive per-mode emissive tinting, armor rim pulse, and the 3D shield aura
   * without touching assembly / doff behavior.
   */
  setReactorState(
    mode: ReactorMode,
    opts?: { modePulse?: number; overcharge?: boolean; shieldFlash?: number },
  ): void {
    this.reactorMode = mode;
    this.modePulse = THREE.MathUtils.clamp(opts?.modePulse ?? 0, 0, 1);
    this.overchargeActive = !!opts?.overcharge;
    if (opts?.shieldFlash !== undefined) {
      this.shieldFlash = Math.max(this.shieldFlash, THREE.MathUtils.clamp(opts.shieldFlash, 0, 1.5));
    }
    this.syncReactorVisuals();
  }

  /** Trigger a brief shield impact ripple / armor rim flash (SHIELDS mode). */
  triggerShieldFlash(strength = 1): void {
    this.shieldFlash = Math.min(1.5, Math.max(this.shieldFlash, strength));
    this.syncReactorVisuals();
  }

  private syncReactorVisuals(): void {
    const mode = this.reactorMode;
    const pulse = this.modePulse;
    const oc = this.overchargeActive;
    const flash = this.shieldFlash;

    if (oc) {
      const t = this.shieldAuraMat.uniforms.uTime.value as number;
      const throb = 0.8 + 0.2 * Math.sin(t * 20);
      this.systemVisuals = {
        reactorTint: 0xdaf9ff,
        eyesTint: 0xfffce0,
        repulsorsTint: 0xdaf9ff,
        rimColor: 0x9ef0ff,
        rimStrength: 0.38 * throb + pulse * 0.2,
      };
    } else if (mode === 'THRUST') {
      this.systemVisuals = {
        reactorTint: pulse > 0.2 ? 0xd2fbff : 0xaef4ff,
        eyesTint: 0xfff2c2,
        repulsorsTint: 0x58b8ff,
        rimColor: 0x58e2ff,
        rimStrength: 0.22 + pulse * 0.65,
      };
    } else if (mode === 'WEAPONS') {
      this.systemVisuals = {
        reactorTint: 0x9ce8ff,
        eyesTint: 0xffc85a,
        repulsorsTint: 0xffe4a8,
        rimColor: 0xff8a2b,
        rimStrength: 0.24 + pulse * 0.65,
      };
    } else if (mode === 'SHIELDS') {
      this.systemVisuals = {
        reactorTint: flash > 0.1 ? 0xffdf78 : 0xffca54,
        eyesTint: 0xffe896,
        repulsorsTint: 0x7ec8ff,
        rimColor: flash > 0.15 ? 0xffcf56 : 0x70c8ff,
        rimStrength: 0.14 + pulse * 0.24 + flash * 0.5,
      };
    } else {
      this.systemVisuals = {
        rimColor: 0x70d8ff,
        rimStrength: pulse * 0.25 + flash * 0.4,
      };
    }

    const showAura = !this.assemblyMode && (mode === 'SHIELDS' || oc || flash > 0.01);
    this.shieldAura.visible = showAura;
    if (showAura) {
      const u = this.shieldAuraMat.uniforms;
      if (mode === 'SHIELDS') {
        (u.uColor.value as THREE.Color).setHex(0x52c6ff);
        (u.uFlashColor.value as THREE.Color).setHex(0xffc94d);
        u.uOpacity.value = 0.06 + 0.14 * pulse + 0.24 * flash;
        u.uRipple.value = Math.min(0.95, pulse * 0.55 + flash * 0.85);
        u.uExpand.value = 0.003 + 0.003 * flash;
      } else {
        (u.uColor.value as THREE.Color).setHex(0x7beaff);
        (u.uFlashColor.value as THREE.Color).setHex(0xffffff);
        u.uOpacity.value = oc ? 0.1 + 0.08 * pulse : 0.18 * flash;
        u.uRipple.value = oc ? 0.35 : flash * 0.75;
        u.uExpand.value = 0.003;
      }
    }

    this.applySystems();
  }

  getSystemPowers(): Readonly<SystemPowers> {
    return this.powers;
  }

  getPower(): number {
    return Math.max(this.powers.reactor, this.powers.eyes, this.powers.repulsors);
  }

  private applySystems(): void {
    applySystemUniforms(this.glowMaterials, this.powers, 1, this.systemVisuals);
  }

  isAssemblyMode(): boolean {
    return this.assemblyMode;
  }

  dispose(): void {
    this.diagnostic?.dispose();
    this.diagnostic = null;
    this.overlay.dispose();
    this.hatches.dispose();
    this.reactorFx.dispose();
    this.particles.dispose();
    this.group.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const mesh = obj as THREE.Mesh;
        mesh.geometry?.dispose();
        const mats = Array.isArray(mesh.material)
          ? mesh.material
          : [mesh.material];
        for (const m of mats) m?.dispose?.();
      }
    });
  }
}

/** Packed emissive atlas (B = repulsors) as pixels, for locating the repulsor. */
function emissivePixels(mat: THREE.Material | undefined): { d: Uint8ClampedArray; w: number; h: number; flipY: boolean } | null {
  const tex = (mat as THREE.MeshStandardMaterial | undefined)?.emissiveMap;
  const img = tex?.image as { width?: number; height?: number } | undefined;
  if (!tex || !img || typeof document === 'undefined') return null;
  const w = Number(img.width) || 0;
  const h = Number(img.height) || 0;
  if (w < 2 || h < 2) return null;
  try {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const g = c.getContext('2d', { willReadFrequently: true })!;
    g.drawImage(img as CanvasImageSource, 0, 0, w, h);
    return { d: g.getImageData(0, 0, w, h).data, w, h, flipY: tex.flipY };
  } catch {
    return null;
  }
}

/**
 * Repulsor centre + normal per hand, measured off the gauntlet: the faces
 * whose emissive texels light up as repulsor (blue channel of the packed
 * glow atlas) on the palm. Falls back to the palm-facing panels.
 */
function measurePalms(pieces: readonly ArmorPiece[]): PalmEmitter[] {
  return (['L', 'R'] as const).map((side) => {
    const s = side === 'L' ? 1 : -1;
    const mesh = pieces.find((p) => p.id === `gauntlet.${side}`)?.mesh as THREE.Mesh | undefined;
    const geo = mesh?.geometry;
    const fallback: PalmEmitter = { bone: `hand.${side}`, at: [s * 0.347, 0.975, 0.035], normal: [-s * 0.98, -0.15, 0.06] };
    if (!geo?.index) return fallback;
    const pos = geo.getAttribute('position');
    const uv = geo.getAttribute('uv');
    const em = emissivePixels(mesh?.material as THREE.Material);
    const idx = geo.index.array;
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const c = new THREE.Vector3();
    const n = new THREE.Vector3();
    const glowing = (i: number) => {
      if (!em || !uv) return 0;
      const u = ((uv.getX(i) % 1) + 1) % 1;
      const v = ((uv.getY(i) % 1) + 1) % 1;
      const px = Math.min(em.w - 1, Math.floor(u * em.w));
      const py = Math.min(em.h - 1, Math.floor((em.flipY ? 1 - v : v) * em.h));
      const k = (py * em.w + px) * 4;
      return em.d[k + 2] / 255;
    };
    const accumulate = (useGlow: boolean) => {
      const sumN = new THREE.Vector3();
      const sumP = new THREE.Vector3();
      let area = 0;
      for (let t = 0; t < idx.length; t += 3) {
        a.fromBufferAttribute(pos, idx[t]);
        b.fromBufferAttribute(pos, idx[t + 1]);
        c.fromBufferAttribute(pos, idx[t + 2]);
        n.subVectors(b, a).cross(c.clone().sub(a));
        const w = n.length() / 2;
        if (w < 1e-9) continue;
        n.normalize();
        const cx = (a.x + b.x + c.x) / 3;
        const cy = (a.y + b.y + c.y) / 3;
        // Palm side of the hand, between wrist and knuckles
        if (n.x * s > -0.3 || cy < 0.92 || cy > 1.03) continue;
        let k = 1;
        if (useGlow) {
          k = (glowing(idx[t]) + glowing(idx[t + 1]) + glowing(idx[t + 2])) / 3;
          if (k < 0.35) continue;
        } else if (n.x * s > -0.6 || Math.abs(cy - 0.975) > 0.04 || cx * s < 0.32 || cx * s > 0.375) continue;
        sumN.addScaledVector(n, w * k);
        sumP.add(new THREE.Vector3(cx, cy, (a.z + b.z + c.z) / 3).multiplyScalar(w * k));
        area += w * k;
      }
      return area > 1e-7 ? { n: sumN.normalize(), p: sumP.divideScalar(area) } : null;
    };
    const r = accumulate(true) ?? accumulate(false);
    if (!r) return fallback;
    return { bone: `hand.${side}`, at: [r.p.x, r.p.y, r.p.z], normal: [r.n.x, r.n.y, r.n.z] };
  });
}

function createShieldAuraMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    name: 'suit-shield-aura',
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -4,
    blending: THREE.AdditiveBlending,
    side: THREE.FrontSide,
    uniforms: {
      uColor: { value: new THREE.Color(0x52c6ff) },
      uFlashColor: { value: new THREE.Color(0xffc94d) },
      uOpacity: { value: 0 },
      uTime: { value: 0 },
      uRipple: { value: 0 },
      uExpand: { value: 0.003 },
    },
    vertexShader: /* glsl */ `
      #include <common>
      #include <skinning_pars_vertex>
      uniform float uExpand;
      varying vec3 vViewNormal;
      varying vec3 vViewDir;
      varying float vViewDist;
      varying float vBindY;
      void main() {
        #include <beginnormal_vertex>
        #include <skinbase_vertex>
        #include <skinnormal_vertex>
        #include <defaultnormal_vertex>
        #include <begin_vertex>
        #include <skinning_vertex>
        float expLen = length(objectNormal);
        if (expLen > 1e-5) transformed += objectNormal * (uExpand / expLen);
        vBindY = position.y;
        #include <project_vertex>
        vViewNormal = vec3(0.0, 0.0, 1.0);
        float nLen = length(transformedNormal);
        if (nLen > 1e-5) vViewNormal = transformedNormal / nLen;
        vViewDist = length(mvPosition.xyz);
        vViewDir = vec3(0.0, 0.0, 1.0);
        if (vViewDist > 1e-5) vViewDir = -mvPosition.xyz / vViewDist;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform vec3 uFlashColor;
      uniform float uOpacity;
      uniform float uTime;
      uniform float uRipple;
      varying vec3 vViewNormal;
      varying vec3 vViewDir;
      varying float vViewDist;
      varying float vBindY;
      void main() {
        float camFade = smoothstep(0.30, 0.68, vViewDist);
        float facing = clamp(abs(dot(vViewNormal, vViewDir)), 0.0, 1.0);
        float rim = pow(1.0 - facing, 3.4);
        float wave = 0.5 + 0.5 * sin(vBindY * 18.0 - uTime * 7.5);
        float rippleWave = exp(-pow(fract(vBindY * 0.65 - uTime * 2.4) - 0.5, 2.0) * 28.0) * uRipple;
        vec3 col = mix(uColor, uFlashColor, clamp(uRipple * 0.75, 0.0, 1.0));
        float alpha = (rim * (0.35 + 0.25 * wave) + rippleWave * (0.2 + 0.65 * rim)) * uOpacity * camFade;
        gl_FragColor = vec4(col * (0.75 + 0.7 * uRipple), alpha);
      }
    `,
  });
}
