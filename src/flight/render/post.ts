import * as THREE from 'three';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import type { ReactorMode } from '../sim/reactorPower';

/**
 * The flight sim's frame: the scene into a 4× multisampled HDR target with a
 * float depth buffer (reversed-Z keeps 1 cm precision underfoot and the
 * mountains 30 km off from fighting), a quarter-resolution bloom, then one
 * full-screen pass for the camera: lens flare off the sun, a touch of
 * chromatic fringe at speed, vignette, damage and cloud white-out, ACES and
 * dithered output.
 *
 * The scene target may be smaller than the canvas (the adaptive resolution
 * sheds scene pixels, never the canvas's): the final pass then rebuilds the
 * picture at the canvas's size with a Catmull-Rom filter, sharper than the
 * browser's own bilinear stretch of a small canvas, and the lens work
 * (grain, vignette, flare) is done at full resolution.
 */
export interface LensState {
  /** Sun position in UV (0–1) and how visible it is (0–1). */
  sunUv: THREE.Vector2;
  sunVis: number;
  /** Speed effect 0–1 (edge fringe, slight radial smear). */
  speed: number;
  /** Damage flash 0–1 (red edge pulse). */
  damage: number;
  /** In-cloud white-out 0–1. */
  cloud: number;
  /** Exposure multiplier (eye adaptation, flashbangs). */
  exposure: number;
  /** Helmet view: stronger vignette, visor tint. */
  helmet: number;
  /** Active reactor power mode (defaults to 'BALANCED'). */
  reactorMode?: ReactorMode;
  /** Decaying 0–1 pulse on reactor mode switch or overcharge trigger (defaults to 0). */
  modePulse?: number;
  /** Whether 400% overcharge is active (defaults to false). */
  overchargeActive?: boolean;
}

const FINAL_FRAG = /* glsl */ `
precision highp float;
uniform sampler2D tScene;
uniform sampler2D tBloom;
uniform vec2 uRes;
uniform vec2 uSrcRes;
uniform float uUpscale;
uniform float uLowCost;
uniform float uTime;
uniform vec2 uSunUv;
uniform float uSunVis;
uniform float uSpeed;
uniform float uDamage;
uniform float uCloud;
uniform float uExposure;
uniform float uHelmet;
uniform float uAspect;
uniform vec3 uModeColor;
uniform float uModePulse;
uniform float uOvercharge;
uniform float uThrustBoost;
varying vec2 vUv;

vec3 RRTAndODTFit(vec3 v) {
  vec3 a = v * (v + 0.0245786) - 0.000090537;
  vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081;
  return a / b;
}
vec3 aces(vec3 c) {
  const mat3 IN = mat3(vec3(0.59719, 0.07600, 0.02840), vec3(0.35458, 0.90834, 0.13383), vec3(0.04823, 0.01566, 0.83777));
  const mat3 OUT = mat3(vec3(1.60475, -0.10208, -0.00327), vec3(-0.53108, 1.10813, -0.07276), vec3(-0.07367, -0.00605, 1.07602));
  c = IN * c;
  c = RRTAndODTFit(c);
  return clamp(OUT * c, 0.0, 1.0);
}
vec3 toSrgb(vec3 c) {
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}
float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }

// Catmull-Rom upscale of the scene (five bilinear taps: the corner taps,
// a few percent of the weight, are dropped and the rest renormalised), in a
// tone-compressed space so an HDR glint can't ring a dark halo round itself
vec3 safeHdr(vec3 c) {
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  if (!(l >= 0.0 && l < 60000.0)) return vec3(0.0);
  return max(c, 0.0);
}
vec3 safeScene(vec2 uv) {
  vec3 c = texture2D(tScene, uv).rgb;
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  if (l >= 0.0 && l < 60000.0) {
    // Suppress isolated single-pixel HDR fireflies without softening broad sun/plumes/beams
    if (l > 12.0) {
      vec2 px = 1.0 / max(uSrcRes, vec2(1.0));
      vec3 n0 = safeHdr(texture2D(tScene, uv + vec2(px.x, 0.0)).rgb);
      vec3 n1 = safeHdr(texture2D(tScene, uv - vec2(px.x, 0.0)).rgb);
      vec3 n2 = safeHdr(texture2D(tScene, uv + vec2(0.0, px.y)).rgb);
      vec3 n3 = safeHdr(texture2D(tScene, uv - vec2(0.0, px.y)).rgb);
      float nl = max(max(dot(n0, vec3(0.2126, 0.7152, 0.0722)), dot(n1, vec3(0.2126, 0.7152, 0.0722))),
                     max(dot(n2, vec3(0.2126, 0.7152, 0.0722)), dot(n3, vec3(0.2126, 0.7152, 0.0722))));
      if (l > max(4.0, nl * 2.5)) {
        vec3 avg = (n0 + n1 + n2 + n3) * 0.25;
        return max(avg, vec3(0.0));
      }
    }
    return max(c, 0.0);
  }
  // Step outside a 1-texel bilinear footprint so a poisoned texel doesn't bleed into its own fallback
  vec2 px = 1.5 / max(uSrcRes, vec2(1.0));
  vec3 sum = vec3(0.0);
  float count = 0.0;
  vec2 offs[4];
  offs[0] = vec2(px.x, 0.0);
  offs[1] = vec2(-px.x, 0.0);
  offs[2] = vec2(0.0, px.y);
  offs[3] = vec2(0.0, -px.y);
  for (int i = 0; i < 4; i++) {
    vec3 nc = texture2D(tScene, clamp(uv + offs[i], 0.001, 0.999)).rgb;
    float nl = dot(nc, vec3(0.2126, 0.7152, 0.0722));
    if (nl >= 0.0 && nl < 60000.0) {
      sum += max(nc, 0.0);
      count += 1.0;
    }
  }
  return count > 0.0 ? sum / count : vec3(0.0);
}
vec3 squash(vec3 c) { return c / (1.0 + max(c.r, max(c.g, c.b))); }
vec3 sceneSharp(vec2 uv) {
  vec2 p = uv * uSrcRes;
  vec2 tc = floor(p - 0.5) + 0.5;
  vec2 f = p - tc;
  vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
  vec2 w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
  vec2 w2 = f * (0.5 + f * (2.0 - 1.5 * f));
  vec2 w3 = f * f * (-0.5 + 0.5 * f);
  vec2 w12 = w1 + w2;
  vec2 t0 = (tc - 1.0) / uSrcRes;
  vec2 t3 = (tc + 2.0) / uSrcRes;
  vec2 t12 = (tc + w2 / w12) / uSrcRes;
  float wU = w12.x * w0.y;
  float wL = w0.x * w12.y;
  float wC = w12.x * w12.y;
  float wR = w3.x * w12.y;
  float wD = w12.x * w3.y;
  vec3 hU = safeHdr(texture2D(tScene, vec2(t12.x, t0.y)).rgb);
  vec3 hL = safeHdr(texture2D(tScene, vec2(t0.x, t12.y)).rgb);
  vec3 hC = safeHdr(texture2D(tScene, vec2(t12.x, t12.y)).rgb);
  vec3 hR = safeHdr(texture2D(tScene, vec2(t3.x, t12.y)).rgb);
  vec3 hD = safeHdr(texture2D(tScene, vec2(t12.x, t3.y)).rgb);
  // Suppress isolated single-pixel HDR fireflies using the 4 already-fetched neighbours
  float lC = dot(hC, vec3(0.2126, 0.7152, 0.0722));
  if (lC > 12.0) {
    float nl = max(max(dot(hU, vec3(0.2126, 0.7152, 0.0722)), dot(hD, vec3(0.2126, 0.7152, 0.0722))),
                   max(dot(hL, vec3(0.2126, 0.7152, 0.0722)), dot(hR, vec3(0.2126, 0.7152, 0.0722))));
    if (lC > max(4.0, nl * 2.5)) hC = (hU + hD + hL + hR) * 0.25;
  }
  vec3 cU = squash(hU);
  vec3 cL = squash(hL);
  vec3 cC = squash(hC);
  vec3 cR = squash(hR);
  vec3 cD = squash(hD);
  vec3 r = cU * wU + cL * wL + cC * wC + cR * wR + cD * wD;
  vec3 lo = min(cC, min(min(cU, cD), min(cL, cR)));
  vec3 hi = max(cC, max(max(cU, cD), max(cL, cR)));
  r = clamp(r / (wU + wL + wC + wR + wD), lo, min(hi, vec3(0.9995)));
  return r / (1.0 - max(r.r, max(r.g, r.b)));
}

// Soft disc ghost at a point along the flare axis
vec3 ghost(vec2 uv, vec2 at, float size, vec3 tint) {
  vec2 d = (uv - at) * vec2(uAspect, 1.0);
  float r = length(d) / size;
  return tint * smoothstep(1.0, 0.6, r) * (0.5 + 0.5 * smoothstep(0.4, 1.0, r));
}

void main() {
  vec2 uv = vUv;
  vec2 c = uv - 0.5;
  float c2 = dot(c, c);
  // Chromatic fringe toward the edges at speed (and in the visor)
  float fr = (uSpeed * 0.0035 * uThrustBoost + uHelmet * 0.0012) * c2 * 4.0;
  vec3 hdr;
  if (uLowCost > 0.5) {
    hdr = safeHdr(texture2D(tScene, uv).rgb);
  } else {
    if (uUpscale > 0.5) {
      hdr = sceneSharp(uv);
      if (fr > 1e-5) {
        hdr.r = safeHdr(texture2D(tScene, uv - c * fr).rgb).r;
        hdr.b = safeHdr(texture2D(tScene, uv + c * fr).rgb).b;
      }
    } else if (fr > 1e-5) {
      hdr.r = safeHdr(texture2D(tScene, uv - c * fr).rgb).r;
      hdr.g = safeScene(uv).g;
      hdr.b = safeHdr(texture2D(tScene, uv + c * fr).rgb).b;
    } else {
      hdr = safeScene(uv);
    }
    // Supersonic peripheral speed-smear: keeps the centre razor-sharp while the
    // screen edges streak back past Mach 0.85 (amplified in THRUST / 400% OVERCHARGE)
    if (uSpeed > 0.04 && c2 > 0.06) {
      float smearK = min(1.5, uSpeed * uThrustBoost) * smoothstep(0.06, 0.32, c2);
      vec2 stepUv = c * (0.012 * smearK);
      vec3 s1 = safeHdr(texture2D(tScene, clamp(uv - stepUv, 0.001, 0.999)).rgb);
      vec3 s2 = safeHdr(texture2D(tScene, clamp(uv - stepUv * 2.0, 0.001, 0.999)).rgb);
      hdr = mix(hdr, (hdr + s1 + s2) * (1.0 / 3.0), min(0.68, smearK * 0.42));
    }
  }
  hdr += safeHdr(texture2D(tBloom, uv).rgb);

  // Lens flare: ghosts strung through the centre opposite the sun
  if (uSunVis > 0.001) {
    vec2 axis = vec2(0.5) - uSunUv;
    vec3 f = vec3(0.0);
    f += ghost(uv, uSunUv + axis * 0.55, 0.035, vec3(0.9, 0.55, 0.25)) * 0.35;
    f += ghost(uv, uSunUv + axis * 0.85, 0.06, vec3(0.35, 0.6, 0.9)) * 0.18;
    f += ghost(uv, uSunUv + axis * 1.25, 0.022, vec3(0.6, 0.9, 0.5)) * 0.3;
    f += ghost(uv, uSunUv + axis * 1.6, 0.11, vec3(0.8, 0.45, 0.65)) * 0.09;
    f += ghost(uv, uSunUv + axis * 2.05, 0.045, vec3(0.9, 0.7, 0.4)) * 0.14;
    // Veiling glare round the sun itself and a faint anamorphic streak
    vec2 ds = (uv - uSunUv) * vec2(uAspect, 1.0);
    f += vec3(1.0, 0.75, 0.5) * 0.25 * exp(-length(ds) * 9.0);
    f += vec3(1.0, 0.7, 0.45) * 0.35 * exp(-abs(ds.y) * 140.0) * exp(-abs(ds.x) * 2.2);
    hdr += f * uSunVis;
  }

  // In a cloud: the world goes milky white
  hdr = mix(hdr, vec3(1.25, 1.2, 1.15), uCloud * 0.85);

  hdr *= uExposure;
  vec3 col = aces(hdr);

  // Vignette (heavier in the helmet), damage pulses red at the edges
  float r2 = dot(c * vec2(uAspect * 0.8, 1.0), c * vec2(uAspect * 0.8, 1.0));
  col *= mix(1.0, smoothstep(1.2, 0.15, r2), 0.45 + 0.35 * uHelmet);
  col = mix(col, vec3(0.75, 0.05, 0.03), uDamage * smoothstep(0.08, 0.6, r2) * 0.7);
  // Reactor mode switch edge wash & 400% overcharge perimeter shimmer
  col += uModeColor * (uModePulse * 0.14 + uOvercharge * 0.035) * smoothstep(0.14, 0.72, r2) * (0.6 + 0.4 * uHelmet);
  // Visor: a faint cool tint, subtly shifted on mode switch / overcharge
  vec3 visorTint = mix(vec3(0.92, 1.0, 1.06), uModeColor * 0.6 + 0.55, clamp(uModePulse * 0.65 + uOvercharge * 0.35, 0.0, 1.0));
  col = mix(col, col * visorTint, uHelmet * 0.6);
  // Inside the helmet: the faceplate's rim, far too close to focus, closes
  // in on the corners of the view (the brow sags a touch at the middle);
  // the HUD projector lights its inner lip
  if (uHelmet > 0.001) {
    vec2 q = c * 2.0;
    q.y += 0.06 * (1.0 - q.x * q.x) * step(0.0, q.y);
    float d = pow(pow(abs(q.x) / 1.03, 3.2) + pow(abs(q.y) / 0.97, 3.2), 1.0 / 3.2);
    float rim = smoothstep(1.0, 1.3, d);
    vec3 shell = vec3(0.045, 0.028, 0.024) * (0.6 + 0.4 * smoothstep(1.5, 1.05, d));
    col = mix(col, shell, rim * uHelmet);
    float lip = exp(-pow((d - 1.08) / 0.05, 2.0));
    col += uModeColor * (0.018 + 0.042 * uModePulse + 0.024 * uOvercharge) * lip * uHelmet;
  }

  col = toSrgb(col);
  // Film grain / dither (kills banding in the sky gradients)
  col += (hash(uv * uRes + fract(uTime) * 61.0) - 0.5) / 255.0 * 2.0;
  gl_FragColor = vec4(col, 1.0);
}
`;

const BRIGHT_PASS_FRAG = /* glsl */ `
uniform sampler2D tDiffuse;
uniform vec3 defaultColor;
uniform float defaultOpacity;
uniform float luminosityThreshold;
uniform float smoothWidth;
varying vec2 vUv;
vec3 tap(vec2 uv, inout float wsum) {
  vec3 c = texture2D(tDiffuse, uv).rgb;
  // A single NaN or overflowed pixel would be blurred over the whole
  // frame by the mips and black it out: drop it here (NaN fails every
  // comparison, so it lands in the else)
  float l = luminance(c);
  if (!(l >= 0.0 && l < 60000.0)) c = vec3(0.0);
  else c = max(c, 0.0);
  float w = 1.0 / (1.0 + luminance(c));
  wsum += w;
  return c * w;
}
void main() {
  // four bilinear taps one source pixel off-centre cover the 4×4 block
  vec2 px = 1.0 / vec2(textureSize(tDiffuse, 0));
  float wsum = 0.0;
  vec3 c = tap(vUv + vec2(-px.x, -px.y), wsum) + tap(vUv + vec2(px.x, -px.y), wsum)
         + tap(vUv + vec2(-px.x, px.y), wsum) + tap(vUv + vec2(px.x, px.y), wsum);
  c /= wsum;
  float alpha = smoothstep(luminosityThreshold, luminosityThreshold + smoothWidth, luminance(c));
  gl_FragColor = mix(vec4(defaultColor, defaultOpacity), vec4(c, 1.0), alpha);
}
`;

export class FlightPost {
  private rt: THREE.WebGLRenderTarget;
  private readonly bloom: UnrealBloomPass;
  private readonly final: FullScreenQuad;
  private readonly uniforms: Record<string, THREE.IUniform>;
  private time = 0;
  /** Scene target size as a fraction of the canvas's drawing buffer (≤ 1). */
  private scale = 1;
  private lowCost = false;
  private halfBloom = false;
  private bilinearUpscale = false;

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly scene: THREE.Scene,
    private readonly camera: THREE.PerspectiveCamera,
  ) {
    this.rt = this.makeTarget(4);
    this.bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.32, 0.5, 1.3);
    // The glow is added in the final pass, so the pass's own last step (blend
    // it back over the scene) is skipped outright: drawn invisible, it still
    // rendered into the multisampled scene target and paid a full-resolution
    // resolve for nothing (~0.75 ms on an M1 Pro)
    const quad = (this.bloom as unknown as { fsQuad: FullScreenQuad }).fsQuad;
    const draw = quad.render.bind(quad);
    quad.render = (r) => {
      if (quad.material !== this.bloom.blendMaterial) draw(r);
    };
    // The bright pass reads the frame at quarter resolution, one tap per
    // texel: a lone glint off a wave crest or the armour (HDR in the
    // thousands) lands in a single texel and blurs out as a glowing square.
    // Gather the texel's whole 4×4 footprint instead, Karis-weighted, so
    // isolated sparkles average away while broad highlights (the sun, the
    // glitter path, the jets) bloom as before
    this.bloom.materialHighPassFilter.fragmentShader = BRIGHT_PASS_FRAG;
    this.bloom.materialHighPassFilter.needsUpdate = true;
    this.uniforms = {
      tScene: { value: this.rt.texture },
      tBloom: { value: this.bloom.renderTargetsHorizontal[0].texture },
      uRes: { value: new THREE.Vector2(1, 1) },
      uSrcRes: { value: new THREE.Vector2(1, 1) },
      uUpscale: { value: 0 },
      uLowCost: { value: 0 },
      uTime: { value: 0 },
      uSunUv: { value: new THREE.Vector2() },
      uSunVis: { value: 0 },
      uSpeed: { value: 0 },
      uDamage: { value: 0 },
      uCloud: { value: 0 },
      uExposure: { value: 1 },
      uHelmet: { value: 0 },
      uAspect: { value: 1 },
      uModeColor: { value: new THREE.Vector3(0.25, 0.75, 0.9) },
      uModePulse: { value: 0 },
      uOvercharge: { value: 0 },
      uThrustBoost: { value: 1 },
    };
    this.final = new FullScreenQuad(
      new THREE.ShaderMaterial({
        uniforms: this.uniforms,
        vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
        fragmentShader: FINAL_FRAG,
        depthTest: false,
        depthWrite: false,
      }),
    );
    this.resize();
  }

  private makeTarget(samples: number): THREE.WebGLRenderTarget {
    const depth = new THREE.DepthTexture(1, 1, THREE.FloatType);
    const rt = new THREE.WebGLRenderTarget(1, 1, {
      type: THREE.HalfFloatType,
      samples,
      depthTexture: depth,
      depthBuffer: true,
    });
    // The float depth is there for reversed-Z's precision, not to be read:
    // nothing samples it, so the multisampled depth is never resolved into
    // it (a full-size 32F blit every frame) and is discarded instead
    rt.resolveDepthBuffer = false;
    return rt;
  }

  /** Adjust MSAA samples on the HDR scene target (0, 2 or 4). */
  setSamples(samples: number): void {
    const clamped = Math.max(0, Math.min(4, samples));
    if (this.rt.samples === clamped) return;
    const prev = this.rt;
    this.rt = this.makeTarget(clamped);
    this.uniforms.tScene.value = this.rt.texture;
    this.resize();
    prev.dispose();
  }

  /** Use lower-cost bloom resolution and bilinear upscale on low quality (keeps ACES). */
  setLowCost(low: boolean): void {
    if (this.lowCost === low) return;
    this.lowCost = low;
    this.uniforms.uLowCost.value = low ? 1 : 0;
    this.resize();
  }

  /** Run bloom at eighth-res instead of quarter-res (cheaper fill rate on mobile GPUs). */
  setHalfBloom(half: boolean): void {
    if (this.halfBloom === half) return;
    this.halfBloom = half;
    this.resize();
  }

  /** Skip the 5-tap Catmull-Rom upscale when adaptive resolution downscales (cheaper on mobile). */
  setBilinearUpscale(bilinear: boolean): void {
    if (this.bilinearUpscale === bilinear) return;
    this.bilinearUpscale = bilinear;
    this.resize();
  }

  /** The scene's share of the canvas resolution; takes hold at the next {@link resize}. */
  setScale(scale: number): void {
    this.scale = THREE.MathUtils.clamp(scale, 0.1, 1);
  }

  resize(): void {
    const out = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    const size = new THREE.Vector2(Math.max(1, Math.round(out.x * this.scale)), Math.max(1, Math.round(out.y * this.scale)));
    this.rt.setSize(size.x, size.y);
    // UnrealBloomPass halves again internally: quarter-res normally, eighth-res on low/mobile
    const bloomDiv = this.lowCost || this.halfBloom ? 4 : 2;
    this.bloom.setSize(Math.max(8, Math.round(size.x / bloomDiv)), Math.max(8, Math.round(size.y / bloomDiv)));
    (this.uniforms.uRes.value as THREE.Vector2).copy(out);
    (this.uniforms.uSrcRes.value as THREE.Vector2).copy(size);
    this.uniforms.uUpscale.value = !this.bilinearUpscale && (size.x < out.x || size.y < out.y) ? 1 : 0;
    this.uniforms.uAspect.value = out.x / Math.max(1, out.y);
  }

  render(dt: number, lens: LensState): void {
    this.time += dt;
    const r = this.renderer;
    r.setRenderTarget(this.rt);
    r.clear();
    r.render(this.scene, this.camera);
    this.bloom.render(r, null as unknown as THREE.WebGLRenderTarget, this.rt, dt, false);
    const u = this.uniforms;
    u.uTime.value = this.time;
    (u.uSunUv.value as THREE.Vector2).copy(lens.sunUv);
    u.uSunVis.value = lens.sunVis;
    u.uSpeed.value = lens.speed;
    u.uDamage.value = lens.damage;
    u.uCloud.value = lens.cloud;
    u.uExposure.value = lens.exposure;
    u.uHelmet.value = lens.helmet;
    const mode = lens.reactorMode ?? 'BALANCED';
    const oc = lens.overchargeActive ? 1 : 0;
    u.uModePulse.value = THREE.MathUtils.clamp(lens.modePulse ?? 0, 0, 1);
    u.uOvercharge.value = oc;
    u.uThrustBoost.value = oc ? 1.45 : mode === 'THRUST' ? 1.38 : mode === 'SHIELDS' ? 0.8 : 1;
    const mc = u.uModeColor.value as THREE.Vector3;
    if (oc) mc.set(0.82, 0.96, 1.0);
    else if (mode === 'THRUST') mc.set(0.32, 0.92, 1.0);
    else if (mode === 'WEAPONS') mc.set(1.0, 0.34, 0.18);
    else if (mode === 'SHIELDS') mc.set(1.0, 0.74, 0.24);
    else mc.set(0.25, 0.75, 0.9);
    r.setRenderTarget(null);
    this.final.render(r);
  }
}
