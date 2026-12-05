import * as THREE from 'three';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { armorPieceDef, cutArmor, type PieceBuffers } from './armorPieces';
import { fillArmpits } from './armpitFill';
import { boneIndex, computeSkinWeights, skinWeightsAt } from './rig';
import { createRig, type SuitRig } from './rigPose';
import { createHologramMaterial } from './suitEffects';
import {
  attachSystemsShader,
  cloneGlowMaterial,
  darkenAlbedoGlowRegions,
  packSystemsEmissiveMap,
  type GlowMaterial,
} from './systemsGlow';
import type { ArmorPiece } from './waves';

const MODEL_URL = '/models/ironman.glb';
/** Local Draco wasm/js decoders vendored under public/draco/ (no CDN). */
const DRACO_DECODER_PATH = '/draco/';

export type { GlowMaterial } from './systemsGlow';

/**
 * Keep the GLB's original colors / maps / metalness / roughness.
 * Only nudge env reflection strength so the current lighting can show shine.
 */
function enhanceMaterials(root: THREE.Object3D): void {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const mat of mats) {
      if (!mat) continue;
      const m = mat as THREE.MeshStandardMaterial;
      if (!('metalness' in m)) continue;

      // Preserve authored color & texture; do not recolor or rebuild materials
      // Slight env boost so studio lights / env map read as gloss on metal
      if (typeof m.envMapIntensity === 'number') {
        m.envMapIntensity = Math.max(m.envMapIntensity, 1.35);
      }
      m.needsUpdate = true;
    }
  });
}

/**
 * Capture glow materials, darken baked-on systems in the albedo, pack the
 * emissive atlas into R/G/B (reactor / eyes / repulsors), and attach the
 * sequenced systems shader. All systems start at power 0.
 */
function prepareGlowMaterials(root: THREE.Object3D): GlowMaterial[] {
  const seen = new Set<THREE.Material>();
  const glow: GlowMaterial[] = [];

  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const mat of mats) {
      if (!mat || seen.has(mat)) continue;
      seen.add(mat);
      const m = mat as THREE.MeshStandardMaterial;
      if (!('emissive' in m)) continue;

      const hasMap = !!m.emissiveMap;
      const hasStrength =
        typeof m.emissiveIntensity === 'number' && m.emissiveIntensity > 0;
      if (!hasMap && !hasStrength) continue;

      const authored = hasStrength ? m.emissiveIntensity : 0;
      const base = THREE.MathUtils.clamp(
        Math.max(authored, hasMap ? 2.0 : 1.4),
        1.2,
        2.4,
      );

      // Cold sockets until each system ignites (emissive islands only —
      // do not crush general albedo / ambient response)
      const emData = darkenAlbedoGlowRegions(m);
      packSystemsEmissiveMap(root, m, emData);
      attachSystemsShader(m);

      glow.push({ material: m, baseIntensity: base });
    }
  });

  return glow;
}

/**
 * World-space lift applied to {@link Suit.group} after load — keeps feet
 * above the scan ring / pad without shifting plate rest poses (absolute Y
 * thresholds in classify/merge stay stable).
 */
export const SUIT_GROUND_CLEARANCE = 0.05;

/**
 * Normalize model orientation/scale so it stands ~1.85m on y=0, facing camera.
 * Do **not** bake pad clearance here — that rewrites rest Y and changes
 * assembly classification / faceplate merges.
 */
function normalizeModel(root: THREE.Object3D): void {
  root.updateMatrixWorld(true);

  let box = new THREE.Box3().setFromObject(root);
  let size = box.getSize(new THREE.Vector3());

  if (size.z > size.y * 1.25 && size.z > size.x) {
    root.rotation.x = -Math.PI / 2;
    root.updateMatrixWorld(true);
    box = new THREE.Box3().setFromObject(root);
    size = box.getSize(new THREE.Vector3());
  } else if (size.x > size.y * 1.25 && size.x > size.z) {
    root.rotation.z = Math.PI / 2;
    root.updateMatrixWorld(true);
    box = new THREE.Box3().setFromObject(root);
    size = box.getSize(new THREE.Vector3());
  }

  const targetHeight = 1.85;
  const s = targetHeight / Math.max(size.y, 1e-4);
  root.scale.multiplyScalar(s);
  root.updateMatrixWorld(true);

  box = new THREE.Box3().setFromObject(root);
  const center = box.getCenter(new THREE.Vector3());
  root.position.x -= center.x;
  root.position.z -= center.z;
  root.position.y -= box.min.y;
  root.updateMatrixWorld(true);
}

export interface LoadedSuitModel {
  /** Model-space root (feet at local y=0); parent of everything below. */
  group: THREE.Group;
  /** Seamless finished suit — shown after assembly completes. */
  finalModel: THREE.Group;
  /** Single skinned mesh inside {@link finalModel}. */
  finalMesh: THREE.SkinnedMesh;
  /** JARVIS fitting ghost sharing the body geometry + skeleton. */
  hologram: THREE.SkinnedMesh;
  rig: SuitRig;
  /** Movie suit-up components (skinned, detached bind). */
  pieces: ArmorPiece[];
  /** Final-mesh materials with authored emissive (reactor / eyes / repulsors) */
  glowMaterials: GlowMaterial[];
}

/**
 * Bake every source mesh into one model-space geometry (position, normal,
 * uv, index). All primitives on this GLB share one material.
 */
function mergeBody(root: THREE.Object3D): {
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
} {
  root.updateMatrixWorld(true);
  const meshes: THREE.Mesh[] = [];
  root.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh);
  });
  if (meshes.length === 0) throw new Error('Suit GLB has no meshes');

  let vertCount = 0;
  let indexCount = 0;
  for (const m of meshes) {
    const n = m.geometry.getAttribute('position').count;
    vertCount += n;
    indexCount += m.geometry.index ? m.geometry.index.count : n;
  }

  const pos = new Float32Array(vertCount * 3);
  const nrm = new Float32Array(vertCount * 3);
  const uv = new Float32Array(vertCount * 2);
  const index = new Uint32Array(indexCount);
  const v = new THREE.Vector3();
  const normalMatrix = new THREE.Matrix3();
  let vo = 0;
  let io = 0;
  for (const m of meshes) {
    const g = m.geometry;
    if (!g.getAttribute('normal')) g.computeVertexNormals();
    const p = g.getAttribute('position') as THREE.BufferAttribute;
    const nAttr = g.getAttribute('normal') as THREE.BufferAttribute;
    const uAttr = g.getAttribute('uv') as THREE.BufferAttribute | undefined;
    normalMatrix.getNormalMatrix(m.matrixWorld);
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i).applyMatrix4(m.matrixWorld);
      pos.set([v.x, v.y, v.z], (vo + i) * 3);
      v.fromBufferAttribute(nAttr, i).applyMatrix3(normalMatrix).normalize();
      nrm.set([v.x, v.y, v.z], (vo + i) * 3);
      if (uAttr) uv.set([uAttr.getX(i), uAttr.getY(i)], (vo + i) * 2);
    }
    if (g.index) {
      for (let i = 0; i < g.index.count; i++) index[io++] = g.index.getX(i) + vo;
    } else {
      for (let i = 0; i < p.count; i++) index[io++] = i + vo;
    }
    vo += p.count;
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geometry.setIndex(new THREE.BufferAttribute(index, 1));
  const mat = meshes[0].material;
  return { geometry, material: Array.isArray(mat) ? mat[0] : mat };
}

/** Bind every vertex of a part to one bone. */
function rigidTo(buf: PieceBuffers, bone: number): void {
  for (let i = 0; i < buf.skinWeight.length; i += 4) {
    buf.skinIndex[i] = bone;
    buf.skinIndex[i + 1] = buf.skinIndex[i + 2] = buf.skinIndex[i + 3] = 0;
    buf.skinWeight[i] = 1;
    buf.skinWeight[i + 1] = buf.skinWeight[i + 2] = buf.skinWeight[i + 3] = 0;
  }
}

function pieceGeometry(buf: PieceBuffers): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(buf.positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(buf.normals, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(buf.uvs, 2));
  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(buf.skinIndex, 4));
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(buf.skinWeight, 4));
  geo.setIndex(new THREE.BufferAttribute(buf.indices, 1));
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

function skinnedMesh(
  geometry: THREE.BufferGeometry,
  material: THREE.Material,
  name: string,
): THREE.SkinnedMesh {
  const mesh = new THREE.SkinnedMesh(geometry, material);
  mesh.name = name;
  // Detached bind: the mesh's own matrix composes on top of skinning, which
  // is how pieces travel in before docking (see Suit.syncPieces).
  mesh.bindMode = THREE.DetachedBindMode;
  mesh.frustumCulled = false;
  return mesh;
}

/**
 * Hand the main thread back briefly between heavy build steps so the loader
 * keeps painting (a 0ms timeout, not rAF: rAF stalls in background tabs, and
 * 16ms sleeps add unnecessary latency across steps).
 */
const yieldToPaint = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** Share of the load ratio spent downloading (the rest is the build). */
const DOWNLOAD_SHARE = 0.7;

const MAT_TEXTURE_SLOTS = [
  'map',
  'emissiveMap',
  'normalMap',
  'roughnessMap',
  'metalnessMap',
  'aoMap',
  'alphaMap',
  'bumpMap',
  'displacementMap',
] as const;

interface CachedSuitTemplate {
  cut: PieceBuffers[];
  /** Pre-merged seamless body geometry template (cloned cheaply per Suit instance). */
  finalGeoTemplate: THREE.BufferGeometry;
  baseMaterial: THREE.Material;
  baseGlowIntensity: number | null;
}

let cachedTemplatePromise: Promise<CachedSuitTemplate> | null = null;
const templateProgressListeners = new Set<(ratio: number) => void>();
let lastTemplateRatio = 0;

function emitTemplateProgress(ratio: number): void {
  lastTemplateRatio = Math.max(lastTemplateRatio, ratio);
  for (const fn of templateProgressListeners) fn(lastTemplateRatio);
}

/**
 * Clone a material with fresh Texture + Source wrappers pointing at the same
 * CPU image/canvas backing stores, so two WebGLRenderers (workshop & flight)
 * can independently upload and dispose their own GPU textures.
 */
function isolateMaterialForInstance(src: THREE.Material): THREE.Material {
  const cloned = src.clone();
  const rec = cloned as unknown as Record<string, unknown>;
  for (const slot of MAT_TEXTURE_SLOTS) {
    const tex = rec[slot] as THREE.Texture | null | undefined;
    if (!tex || !tex.isTexture) continue;
    const copy = tex.clone();
    copy.source = new THREE.Source(tex.image);
    copy.needsUpdate = true;
    rec[slot] = copy;
  }
  return cloned;
}

function loadSuitTemplate(): Promise<CachedSuitTemplate> {
  if (cachedTemplatePromise) return cachedTemplatePromise;

  lastTemplateRatio = 0;
  cachedTemplatePromise = (async () => {
    const loader = new GLTFLoader();
    const draco = new DRACOLoader();
    draco.setDecoderPath(DRACO_DECODER_PATH);
    loader.setDRACOLoader(draco);

    try {
      const gltf = await new Promise<Awaited<ReturnType<typeof loader.loadAsync>>>(
        (resolve, reject) => {
          loader.load(
            MODEL_URL,
            resolve,
            (e) => {
              if (e.total) emitTemplateProgress((e.loaded / e.total) * DOWNLOAD_SHARE);
            },
            reject,
          );
        },
      );

      emitTemplateProgress(DOWNLOAD_SHARE);
      await yieldToPaint();

      const model = gltf.scene;
      enhanceMaterials(model);
      normalizeModel(model);

      // Pack reactor / eyes / repulsors on the source hierarchy (world-space
      // classification), then bake everything into one model-space body.
      const glowMaterials = prepareGlowMaterials(model);
      const { geometry: body, material } = mergeBody(model);

      // ── Rig: auto-skin to the procedural skeleton ───────────────────────
      const positions = body.getAttribute('position').array as Float32Array;
      const indices = body.index!.array as Uint32Array;
      const skin = computeSkinWeights(positions, indices);
      emitTemplateProgress(0.84);
      await yieldToPaint();

      // ── Cut the movie suit-up components (clean planar seams) ───────────
      const cut = cutArmor({
        positions,
        normals: body.getAttribute('normal').array as Float32Array,
        uvs: body.getAttribute('uv').array as Float32Array,
        indices,
        island: skin.island,
        islandLimb: skin.islandLimb,
        skinIndex: skin.skinIndex,
        skinWeight: skin.skinWeight,
        headBone: boneIndex('head'),
        weightsAt: (x, y, z, island, outIndex, outWeight) => {
          const rigid = skin.islandBone[island];
          if (rigid >= 0) {
            outIndex[0] = rigid;
            outWeight[0] = 1;
            return;
          }
          skinWeightsAt(x, y, z, skin.islandLimb[island], outIndex, outWeight);
        },
      });
      body.dispose();
      // Red, not gold, inside the armpits (seen once the arms come up)
      fillArmpits(cut, material);
      // Helmet + faceplate are rigid shells on the head: skin them 100% to it
      // so a head turn never shears the chin away from the mask
      const headIdx = boneIndex('head');
      for (const buf of cut) {
        if (buf.id === 'helmet' || buf.id === 'faceplate') rigidTo(buf, headIdx);
      }
      emitTemplateProgress(0.95);
      await yieldToPaint();

      const baseGlow = glowMaterials.find((g) => g.material === material);
      const tmpGeos = cut.map((buf) => pieceGeometry(buf));
      const finalGeoTemplate = mergeGeometries(tmpGeos, false);
      for (const g of tmpGeos) g.dispose();
      if (!finalGeoTemplate) throw new Error('Failed to merge suit pieces');
      finalGeoTemplate.computeBoundingBox();
      finalGeoTemplate.computeBoundingSphere();
      return {
        cut,
        finalGeoTemplate,
        baseMaterial: material,
        baseGlowIntensity: baseGlow ? baseGlow.baseIntensity : null,
      };
    } catch (err) {
      cachedTemplatePromise = null;
      throw err;
    } finally {
      draco.dispose();
    }
  })();

  return cachedTemplatePromise;
}

export async function loadSuitModel(
  onProgress?: (ratio: number) => void,
): Promise<LoadedSuitModel> {
  if (onProgress) {
    if (lastTemplateRatio > 0) onProgress(lastTemplateRatio);
    templateProgressListeners.add(onProgress);
  }
  let template: CachedSuitTemplate;
  try {
    template = await loadSuitTemplate();
  } finally {
    if (onProgress) templateProgressListeners.delete(onProgress);
  }

  const group = new THREE.Group();
  group.name = 'suitModel';

  const rig = createRig();
  group.add(rig.root);

  // Per-instance isolated base material (fresh Texture + Source wrappers so
  // disposing one WebGL context never affects another).
  const instanceBase = isolateMaterialForInstance(template.baseMaterial);
  const glowMaterials: GlowMaterial[] = [];
  if (template.baseGlowIntensity !== null) {
    const std = instanceBase as THREE.MeshStandardMaterial;
    attachSystemsShader(std);
    glowMaterials.push({ material: std, baseIntensity: template.baseGlowIntensity });
  }

  // Share one clipped material across all 29 armor pieces and one clip-free
  // material for the seamless final mesh (cuts 30 materials -> 2).
  const sharedPieceMat: THREE.Material =
    template.baseGlowIntensity === null
      ? instanceBase
      : (() => {
          const m = cloneGlowMaterial(instanceBase as THREE.MeshStandardMaterial);
          glowMaterials.push({ material: m, baseIntensity: template.baseGlowIntensity });
          return m;
        })();

  const pieces: ArmorPiece[] = [];
  for (const buf of template.cut) {
    const def = armorPieceDef(buf.id);
    const geo = pieceGeometry(buf);
    const mesh = skinnedMesh(geo, sharedPieceMat, `piece-${def.id}`);
    mesh.matrixAutoUpdate = false;
    mesh.visible = false;
    group.add(mesh);
    const restPosition = new THREE.Vector3();
    geo.boundingBox!.getCenter(restPosition);
    pieces.push({
      id: def.id,
      label: def.label,
      mesh,
      wave: def.wave,
      anchor: def.anchor,
      restPosition,
      def,
    });
  }

  // Seamless suit = pre-merged template cloned cheaply (fresh VAO per WebGL context)
  const finalGeo = template.finalGeoTemplate.clone();

  const finalModel = new THREE.Group();
  finalModel.name = 'finalSuit';
  const finalMesh = skinnedMesh(finalGeo, instanceBase, 'suit-final');
  finalModel.add(finalMesh);
  finalModel.visible = false;
  group.add(finalModel);

  const hologram = skinnedMesh(finalGeo, createHologramMaterial(), 'suit-hologram');
  hologram.renderOrder = 3;
  hologram.visible = false;
  group.add(hologram);

  onProgress?.(1);

  return {
    group,
    finalModel,
    finalMesh,
    hologram,
    rig,
    pieces,
    glowMaterials,
  };
}
