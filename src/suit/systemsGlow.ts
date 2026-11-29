import * as THREE from 'three';

/** Independent suit systems that can ignite on different beats. */
export type SuitSystem = 'reactor' | 'eyes' | 'repulsors';

export interface SystemPowers {
  reactor: number;
  eyes: number;
  repulsors: number;
}

export interface GlowMaterial {
  material: THREE.MeshStandardMaterial;
  /** Peak emissive scale once a system is fully online. */
  baseIntensity: number;
}

const POWER_EMISSIVE_BOOST = 1.05;

/**
 * Classify a world-space surface point into a suit system so the single
 * emissive atlas can be packed as R=reactor, G=eyes, B=repulsors.
 *
 * Hang-pose palms sit at r ≈ 0.28–0.40 (not >0.42). An older radial-only
 * palm gate let those verts fall into the chest-reactor fallback, so
 * gauntlet#246 (and its L/R twin) glowed when the arc reactor ignited —
 * long before the hands clamped on.
 */
export function classifySystemPoint(
  p: THREE.Vector3,
  minY: number,
  yRange: number,
): SuitSystem {
  const yNorm = (p.y - minY) / yRange;
  const radial = Math.hypot(p.x, p.z);
  const ax = Math.abs(p.x);

  // Helmet / faceplate
  if (yNorm > 0.84) return 'eyes';

  // Boot thrusters
  if (yNorm < 0.12) return 'repulsors';

  // Hands / gauntlets / lower arms — lateral hang pose (both palms).
  // Prefer |x| so front-chest protrusion cannot steal these verts.
  if (yNorm >= 0.35 && yNorm < 0.72 && ax >= 0.2) return 'repulsors';
  // Outer palm / finger tips (high absolute radial at hang height)
  if (yNorm >= 0.22 && yNorm < 0.62 && radial >= 0.26) return 'repulsors';

  // Arc reactor — medial chest core only
  if (yNorm >= 0.52 && yNorm < 0.84 && ax < 0.16 && radial < 0.32) {
    return 'reactor';
  }

  // Upper torso fallback → reactor only when clearly on the core
  if (yNorm >= 0.5 && ax < 0.14 && radial < 0.28) return 'reactor';
  return 'repulsors';
}

function channelIndex(sys: SuitSystem): number {
  if (sys === 'reactor') return 0;
  if (sys === 'eyes') return 1;
  return 2;
}

function readTextureImageData(
  tex: THREE.Texture,
): { data: ImageData; w: number; h: number } | null {
  const img = tex.image as { width?: number; height?: number } | null;
  if (!img) return null;
  const w = Number(img.width) || 0;
  const h = Number(img.height) || 0;
  if (w < 2 || h < 2) return null;

  try {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(img as CanvasImageSource, 0, 0, w, h);
    return { data: ctx.getImageData(0, 0, w, h), w, h };
  } catch {
    return null;
  }
}

/**
 * Darken albedo where the emissive map is bright so sockets read cold/off
 * until systems power up via emissive only.
 */
export function darkenAlbedoGlowRegions(
  material: THREE.MeshStandardMaterial,
  emissiveData?: { data: ImageData; w: number; h: number } | null,
): { data: ImageData; w: number; h: number } | null {
  const map = material.map;
  const emap = material.emissiveMap;
  if (!map?.image || !emap?.image) return emissiveData ?? null;

  const em = emissiveData ?? readTextureImageData(emap);
  if (!em) return null;
  const base = readTextureImageData(map);
  if (!base) return em;

  const { data: baseData, w, h } = base;
  const emBytes = em.data.data;
  const baseBytes = baseData.data;
  const darkR = 10;
  const darkG = 12;
  const darkB = 16;

  for (let i = 0; i < baseBytes.length; i += 4) {
    const r = emBytes[i];
    const g = emBytes[i + 1];
    const b = emBytes[i + 2];
    const maxC = r > g ? (r > b ? r : b) : g > b ? g : b;
    if (maxC < 16) continue;
    const t = Math.min(1, (maxC / 255) * 1.55);
    const inv = 1 - t;
    baseBytes[i] = Math.round(baseBytes[i] * inv + darkR * t);
    baseBytes[i + 1] = Math.round(baseBytes[i + 1] * inv + darkG * t);
    baseBytes[i + 2] = Math.round(baseBytes[i + 2] * inv + darkB * t);
  }

  try {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return em;
    ctx.putImageData(baseData, 0, 0);
    map.image = canvas;
    map.needsUpdate = true;
  } catch {
    // leave albedo
  }
  return em;
}

/**
 * Pack authored emissive into R/G/B by body region so each system can
 * ignite independently (reactor ≠ eyes ≠ repulsors).
 */
export function packSystemsEmissiveMap(
  root: THREE.Object3D,
  material: THREE.MeshStandardMaterial,
  emissiveData?: { data: ImageData; w: number; h: number } | null,
): void {
  const emap = material.emissiveMap;
  if (!emap?.image) return;

  const src = emissiveData ?? readTextureImageData(emap);
  if (!src) return;
  const { data: srcData, w, h } = src;
  const srcBytes = srcData.data;

  const packed = new ImageData(w, h);
  const outBytes = packed.data;
  const wM1 = w - 1;
  const hM1 = h - 1;

  const stamp = (
    u: number,
    v: number,
    ch: number,
    radius: number,
  ) => {
    const uc = u < 0 ? 0 : u > 1 ? 1 : u;
    const vc = v < 0 ? 0 : v > 1 ? 1 : v;
    const px = Math.round(uc * wM1);
    const py = Math.round(vc * hM1);
    const si = (py * w + px) * 4;
    const r = srcBytes[si];
    const g = srcBytes[si + 1];
    const b = srcBytes[si + 2];
    const maxC = r > g ? (r > b ? r : b) : g > b ? g : b;
    // Fast skip: ~98% of the suit has dark emissive texels (< 0.04 * 255 ≈ 10)
    if (maxC < 11) return;
    const x0 = px - radius < 0 ? 0 : px - radius;
    const x1 = px + radius >= w ? wM1 : px + radius;
    const y0 = py - radius < 0 ? 0 : py - radius;
    const y1 = py + radius >= h ? hM1 : py + radius;
    for (let y = y0; y <= y1; y++) {
      let idx = (y * w + x0) * 4;
      for (let x = x0; x <= x1; x++, idx += 4) {
        if (maxC > outBytes[idx + ch]) outBytes[idx + ch] = maxC;
        outBytes[idx + 3] = 255;
      }
    }
  };

  root.updateMatrixWorld(true);
  let minY = Infinity;
  let maxY = -Infinity;
  const tmp = new THREE.Vector3();
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh || !mesh.geometry) return;
    const pos = mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    if (!pos) return;
    const mw = mesh.matrixWorld;
    for (let i = 0; i < pos.count; i++) {
      tmp.fromBufferAttribute(pos, i).applyMatrix4(mw);
      if (tmp.y < minY) minY = tmp.y;
      if (tmp.y > maxY) maxY = tmp.y;
    }
  });
  const yRange = Math.max(1e-4, maxY - minY);
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();

  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh || !mesh.geometry) return;
    const pos = mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    const uv = mesh.geometry.getAttribute('uv') as THREE.BufferAttribute | null;
    if (!pos || !uv) return;

    const mw = mesh.matrixWorld;
    const index = mesh.geometry.index;
    const indexArr = index ? index.array : null;
    const triCount = (index ? index.count : pos.count) / 3;

    for (let t = 0; t < triCount; t++) {
      const base3 = t * 3;
      const i0 = indexArr ? indexArr[base3] : base3;
      const i1 = indexArr ? indexArr[base3 + 1] : base3 + 1;
      const i2 = indexArr ? indexArr[base3 + 2] : base3 + 2;

      const u0 = uv.getX(i0);
      const v0 = uv.getY(i0);
      const u1 = uv.getX(i1);
      const v1 = uv.getY(i1);
      const u2 = uv.getX(i2);
      const v2 = uv.getY(i2);

      // Quick vertex/centroid luminance check before world-space classification
      const uc0 = u0 < 0 ? 0 : u0 > 1 ? 1 : u0;
      const vc0 = v0 < 0 ? 0 : v0 > 1 ? 1 : v0;
      const uc1 = u1 < 0 ? 0 : u1 > 1 ? 1 : u1;
      const vc1 = v1 < 0 ? 0 : v1 > 1 ? 1 : v1;
      const uc2 = u2 < 0 ? 0 : u2 > 1 ? 1 : u2;
      const vc2 = v2 < 0 ? 0 : v2 > 1 ? 1 : v2;
      const s0 = (Math.round(vc0 * hM1) * w + Math.round(uc0 * wM1)) * 4;
      const s1 = (Math.round(vc1 * hM1) * w + Math.round(uc1 * wM1)) * 4;
      const s2 = (Math.round(vc2 * hM1) * w + Math.round(uc2 * wM1)) * 4;
      const cu = (u0 + u1 + u2) / 3;
      const cv = (v0 + v1 + v2) / 3;
      const sc = (Math.round((cv < 0 ? 0 : cv > 1 ? 1 : cv) * hM1) * w + Math.round((cu < 0 ? 0 : cu > 1 ? 1 : cu) * wM1)) * 4;
      if (
        srcBytes[s0] < 11 && srcBytes[s0 + 1] < 11 && srcBytes[s0 + 2] < 11 &&
        srcBytes[s1] < 11 && srcBytes[s1 + 1] < 11 && srcBytes[s1 + 2] < 11 &&
        srcBytes[s2] < 11 && srcBytes[s2 + 1] < 11 && srcBytes[s2 + 2] < 11 &&
        srcBytes[sc] < 11 && srcBytes[sc + 1] < 11 && srcBytes[sc + 2] < 11
      ) {
        continue;
      }

      a.fromBufferAttribute(pos, i0).applyMatrix4(mw);
      b.fromBufferAttribute(pos, i1).applyMatrix4(mw);
      c.fromBufferAttribute(pos, i2).applyMatrix4(mw);
      tmp.copy(a).add(b).add(c).multiplyScalar(1 / 3);
      const ch = channelIndex(classifySystemPoint(tmp, minY, yRange));

      stamp(u0, v0, ch, 2);
      stamp(u1, v1, ch, 2);
      stamp(u2, v2, ch, 2);
      // Midpoints & centroid for denser coverage on small glow islands
      stamp((u0 + u1) * 0.5, (v0 + v1) * 0.5, ch, 1);
      stamp((u1 + u2) * 0.5, (v1 + v2) * 0.5, ch, 1);
      stamp((u2 + u0) * 0.5, (v2 + v0) * 0.5, ch, 1);
      stamp(cu, cv, ch, 1);
    }
  });

  // Fill any leftover bright source texels using nearest packed neighbor
  for (let y = 0; y < h; y++) {
    let i = y * w * 4;
    for (let x = 0; x < w; x++, i += 4) {
      const r0 = srcBytes[i];
      const g0 = srcBytes[i + 1];
      const b0 = srcBytes[i + 2];
      const srcLum = r0 > g0 ? (r0 > b0 ? r0 : b0) : g0 > b0 ? g0 : b0;
      if (srcLum < 20) continue;
      if (outBytes[i] + outBytes[i + 1] + outBytes[i + 2] > 0) continue;

      let best = -1;
      let bestD = Infinity;
      for (let rad = 1; rad <= 6 && best < 0; rad++) {
        const dy0 = y - rad < 0 ? -y : -rad;
        const dy1 = y + rad >= h ? hM1 - y : rad;
        const dx0 = x - rad < 0 ? -x : -rad;
        const dx1 = x + rad >= w ? wM1 - x : rad;
        for (let dy = dy0; dy <= dy1; dy++) {
          const rowOff = (y + dy) * w;
          for (let dx = dx0; dx <= dx1; dx++) {
            const ni = (rowOff + x + dx) * 4;
            for (let ch = 0; ch < 3; ch++) {
              if (outBytes[ni + ch] > 0) {
                const d = dx * dx + dy * dy;
                if (d < bestD) {
                  bestD = d;
                  best = ch;
                }
              }
            }
          }
        }
      }
      if (best >= 0) {
        outBytes[i + best] = srcLum;
        outBytes[i + 3] = 255;
      } else {
        // Unclassified bright texel → reactor (chest core is the usual leftover)
        outBytes[i] = srcLum;
        outBytes[i + 3] = 255;
      }
    }
  }

  try {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.putImageData(packed, 0, 0);
    const packedTex = new THREE.CanvasTexture(canvas);
    packedTex.colorSpace = THREE.NoColorSpace;
    packedTex.flipY = emap.flipY;
    packedTex.wrapS = emap.wrapS;
    packedTex.wrapT = emap.wrapT;
    packedTex.needsUpdate = true;
    material.emissiveMap = packedTex;
    material.needsUpdate = true;
  } catch {
    // keep original map
  }
}

/** Per-material fitting FX: bind-height dissolve cut. */
export interface FitFx {
  /** Fragments above this bind-space height are cut away (99 = none). */
  cutY: number;
}

/** Optional per-mode emissive tint & armor rim highlight overrides. */
export interface SystemVisuals {
  reactorTint?: THREE.ColorRepresentation;
  eyesTint?: THREE.ColorRepresentation;
  repulsorsTint?: THREE.ColorRepresentation;
  rimColor?: THREE.ColorRepresentation;
  rimStrength?: number;
}

interface ResolvedSystemVisuals {
  reactorTint: THREE.Color;
  eyesTint: THREE.Color;
  repulsorsTint: THREE.Color;
  rimColor: THREE.Color;
  rimStrength: number;
}

const DEFAULT_REACTOR_TINT = new THREE.Color(0.45, 0.9, 1.0);
const DEFAULT_EYES_TINT = new THREE.Color(1.0, 0.94, 0.72);
const DEFAULT_REPULSORS_TINT = new THREE.Color(0.45, 0.9, 1.0);
const DEFAULT_RIM_COLOR = new THREE.Color(0.35, 0.85, 1.0);

function defaultSystemVisuals(): ResolvedSystemVisuals {
  return {
    reactorTint: DEFAULT_REACTOR_TINT.clone(),
    eyesTint: DEFAULT_EYES_TINT.clone(),
    repulsorsTint: DEFAULT_REPULSORS_TINT.clone(),
    rimColor: DEFAULT_RIM_COLOR.clone(),
    rimStrength: 0,
  };
}

/**
 * Inject per-system uniforms so reactor / eyes / repulsors can ramp independently.
 * Powers live on material.userData so values set before first compile still apply.
 *
 * Also adds a height cut with a glowing front, used by the reset dissolve.
 */
export function attachSystemsShader(
  material: THREE.MeshStandardMaterial,
): void {
  material.emissive.setRGB(1, 1, 1);
  material.emissiveIntensity = 1;
  material.userData.systemPowers = {
    reactor: 0,
    eyes: 0,
    repulsors: 0,
  } satisfies SystemPowers;
  material.userData.fitFx = { cutY: 99 } satisfies FitFx;
  material.userData.systemVisuals = defaultSystemVisuals();

  material.onBeforeCompile = (shader) => {
    const p = material.userData.systemPowers as SystemPowers;
    const fx = material.userData.fitFx as FitFx;
    const vis = (material.userData.systemVisuals as ResolvedSystemVisuals | undefined) ?? defaultSystemVisuals();
    shader.uniforms.uReactor = { value: p.reactor };
    shader.uniforms.uEyes = { value: p.eyes };
    shader.uniforms.uRepulsors = { value: p.repulsors };
    shader.uniforms.uCutY = { value: fx.cutY };
    shader.uniforms.uReactorTint = { value: vis.reactorTint.clone() };
    shader.uniforms.uEyesTint = { value: vis.eyesTint.clone() };
    shader.uniforms.uRepulsorsTint = { value: vis.repulsorsTint.clone() };
    shader.uniforms.uRimColor = { value: vis.rimColor.clone() };
    shader.uniforms.uRimStrength = { value: vis.rimStrength };
    material.userData.shader = shader;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        /* glsl */ `
        #include <common>
        varying float vBindY;
        `,
      )
      .replace(
        '#include <begin_vertex>',
        /* glsl */ `
        #include <begin_vertex>
        vBindY = position.y;
        `,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        /* glsl */ `
        #include <common>
        uniform float uReactor;
        uniform float uEyes;
        uniform float uRepulsors;
        uniform float uCutY;
        uniform vec3 uReactorTint;
        uniform vec3 uEyesTint;
        uniform vec3 uRepulsorsTint;
        uniform vec3 uRimColor;
        uniform float uRimStrength;
        varying float vBindY;
        `,
      )
      .replace(
        '#include <clipping_planes_fragment>',
        /* glsl */ `
        #include <clipping_planes_fragment>
        if (vBindY > uCutY) discard;
        `,
      )
      .replace(
        '#include <emissivemap_fragment>',
        /* glsl */ `
        #ifdef USE_EMISSIVEMAP
          vec4 emPacked = texture2D( emissiveMap, vEmissiveMapUv );
          float reactorM = emPacked.r * uReactor;
          float eyesM = emPacked.g * uEyes;
          float repulsorsM = emPacked.b * uRepulsors;
          // Per-system tints (defaults: cyan reactor/repulsors + warm eye slits)
          vec3 sysTint =
            uReactorTint * reactorM +
            uEyesTint * eyesM +
            uRepulsorsTint * repulsorsM;
          totalEmissiveRadiance = sysTint * emissive;
        #endif
        if (uRimStrength > 0.001) {
          float rim = pow(1.0 - clamp(abs(dot(normalize(normal), normalize(vViewPosition))), 0.0, 1.0), 2.5);
          totalEmissiveRadiance += uRimColor * rim * uRimStrength;
        }
        // Dissolve front
        float front = 1.0 - smoothstep(0.0, 0.03, uCutY - vBindY);
        totalEmissiveRadiance += vec3(0.35, 0.85, 1.0) * front * step(uCutY, 50.0) * 2.5;
        `,
      );
  };

  material.customProgramCacheKey = () => 'ironman-systems-glow-v4';
}

/** Set a material's dissolve height (before or after first compile). */
export function setFitFx(material: THREE.Material, cutY: number): void {
  const fx = material.userData.fitFx as FitFx | undefined;
  if (!fx) return;
  fx.cutY = cutY;
  const shader = material.userData.shader as
    | { uniforms: Record<string, { value: number }> }
    | undefined;
  if (shader?.uniforms.uCutY) shader.uniforms.uCutY.value = cutY;
}

/**
 * Per-part material sharing maps and the compiled program with `base`, so
 * the dissolve can differ per part. Draw calls already differ per
 * mesh; a distinct material makes three re-upload uniforms per draw.
 */
export function cloneGlowMaterial(base: THREE.MeshStandardMaterial): THREE.MeshStandardMaterial {
  const m = base.clone();
  attachSystemsShader(m);
  return m;
}

export function applySystemUniforms(
  glowMaterials: GlowMaterial[],
  powers: SystemPowers,
  pulse = 1,
  visuals?: SystemVisuals,
): void {
  for (const { material, baseIntensity } of glowMaterials) {
    const scale = baseIntensity * POWER_EMISSIVE_BOOST * pulse;
    const scaled: SystemPowers = {
      reactor: powers.reactor * scale,
      eyes: powers.eyes * scale,
      repulsors: powers.repulsors * scale,
    };
    material.userData.systemPowers = scaled;

    let vis = material.userData.systemVisuals as ResolvedSystemVisuals | undefined;
    if (!vis) {
      vis = defaultSystemVisuals();
      material.userData.systemVisuals = vis;
    }
    if (visuals) {
      if (visuals.reactorTint !== undefined) vis.reactorTint.set(visuals.reactorTint);
      else vis.reactorTint.copy(DEFAULT_REACTOR_TINT);
      if (visuals.eyesTint !== undefined) vis.eyesTint.set(visuals.eyesTint);
      else vis.eyesTint.copy(DEFAULT_EYES_TINT);
      if (visuals.repulsorsTint !== undefined) vis.repulsorsTint.set(visuals.repulsorsTint);
      else vis.repulsorsTint.copy(DEFAULT_REPULSORS_TINT);
      if (visuals.rimColor !== undefined) vis.rimColor.set(visuals.rimColor);
      else vis.rimColor.copy(DEFAULT_RIM_COLOR);
      vis.rimStrength = visuals.rimStrength ?? 0;
    }

    const shader = material.userData.shader as
      | {
          uniforms: {
            uReactor: { value: number };
            uEyes: { value: number };
            uRepulsors: { value: number };
            uReactorTint?: { value: THREE.Color };
            uEyesTint?: { value: THREE.Color };
            uRepulsorsTint?: { value: THREE.Color };
            uRimColor?: { value: THREE.Color };
            uRimStrength?: { value: number };
          };
        }
      | undefined;
    if (!shader?.uniforms) continue;
    shader.uniforms.uReactor.value = scaled.reactor;
    shader.uniforms.uEyes.value = scaled.eyes;
    shader.uniforms.uRepulsors.value = scaled.repulsors;
    if (visuals) {
      shader.uniforms.uReactorTint?.value.copy(vis.reactorTint);
      shader.uniforms.uEyesTint?.value.copy(vis.eyesTint);
      shader.uniforms.uRepulsorsTint?.value.copy(vis.repulsorsTint);
      shader.uniforms.uRimColor?.value.copy(vis.rimColor);
      if (shader.uniforms.uRimStrength) shader.uniforms.uRimStrength.value = vis.rimStrength;
    }
  }
}
