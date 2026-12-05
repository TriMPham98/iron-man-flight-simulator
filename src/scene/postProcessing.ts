import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';

export interface PostStack {
  composer: EffectComposer | null;
  bloom: UnrealBloomPass | null;
  useBloom: boolean;
  resize: (w: number, h: number) => void;
  render: (delta?: number) => void;
  setBloomStrength: (v: number) => void;
  /** Override exposure multiplier (1 = base exposure, >1 overexposes for shaft exit). */
  setExposureScale: (scale: number) => void;
}

export interface CreatePostProcessingOptions {
  /** Prefer enabling bloom (still disabled on software GL). Default true. */
  preferBloom?: boolean;
  /** Run UnrealBloom at half resolution (cheaper mips). Default false (full-res). */
  halfResBloom?: boolean;
  /** Explicit bloom resolution scale (0–1); overrides halfResBloom when set. */
  bloomScale?: number;
}

export function createPostProcessing(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.Camera,
  preferBloomOrOptions: boolean | CreatePostProcessingOptions = true,
): PostStack {
  const options: CreatePostProcessingOptions =
    typeof preferBloomOrOptions === 'boolean'
      ? { preferBloom: preferBloomOrOptions, halfResBloom: false }
      : preferBloomOrOptions;

  let useBloom = options.preferBloom !== false;
  const halfResBloom = options.halfResBloom === true;
  const bloomScale = options.bloomScale ?? (halfResBloom ? 0.5 : 1);

  try {
    const gl = renderer.getContext();
    const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
    if (debugInfo) {
      const rendererStr = gl.getParameter(
        debugInfo.UNMASKED_RENDERER_WEBGL,
      ) as string;
      if (/SwiftShader|llvmpipe|Software/i.test(rendererStr)) {
        useBloom = false;
      }
    }
  } catch {
    // keep default
  }

  if (!useBloom) {
    const baseExp = renderer.toneMappingExposure;
    return {
      composer: null,
      bloom: null,
      useBloom: false,
      resize: () => {},
      render: () => {
        renderer.render(scene, camera);
      },
      setBloomStrength: () => {},
      setExposureScale: (scale: number) => {
        renderer.toneMappingExposure = baseExp * scale;
      },
    };
  }

  const size = new THREE.Vector2();
  renderer.getSize(size);

  // Avoid double tone-mapping: RenderPass writes HDR, OutputPass tone-maps once.
  const previousToneMapping = renderer.toneMapping;
  const previousExposure = renderer.toneMappingExposure;
  renderer.toneMapping = THREE.NoToneMapping;

  const composer = new EffectComposer(renderer);
  composer.setSize(size.x, size.y);
  composer.setPixelRatio(renderer.getPixelRatio());

  const renderPass = new RenderPass(scene, camera);
  composer.addPass(renderPass);

  // Very restrained bloom — soft glint on powered systems only.
  // halfResBloom: mips at 0.5× drawing-buffer size (cheaper fullscreen passes).
  const bloom = new UnrealBloomPass(
    new THREE.Vector2(1, 1),
    0.12,
    0.4,
    0.94,
  );
  // Bloom passes are full-screen quads that never use depth/stencil: skip allocating 11 depth RBs
  bloom.renderTargetBright.depthBuffer = false;
  bloom.renderTargetBright.stencilBuffer = false;
  for (const rt of bloom.renderTargetsHorizontal) {
    rt.depthBuffer = false;
    rt.stencilBuffer = false;
  }
  for (const rt of bloom.renderTargetsVertical) {
    rt.depthBuffer = false;
    rt.stencilBuffer = false;
  }
  composer.addPass(bloom);

  const outputPass = new OutputPass();
  composer.addPass(outputPass);
  // Fold the bloom's additive blend into the output pass: the bloom pass
  // would otherwise spend a full-resolution pass adding its (low-res) glow
  // onto the HDR frame right before the output pass reads that frame again.
  // Same sum (rgb · a, as the blend's SRC_ALPHA/ONE), one fewer full pass.
  // A hidden material makes three skip the draw.
  const folded = outputPass.material.fragmentShader
    .replace('uniform sampler2D tDiffuse;', 'uniform sampler2D tDiffuse;\nuniform sampler2D tBloom;')
    .replace(
      'gl_FragColor = texture2D( tDiffuse, vUv );',
      'gl_FragColor = texture2D( tDiffuse, vUv );\n\t\t\tvec4 bloomTexel = texture2D( tBloom, vUv );\n\t\t\tgl_FragColor.rgb += bloomTexel.rgb * bloomTexel.a;',
    );
  // (Kept as a separate blend if a three upgrade ever changes the shader text)
  if (folded.includes('bloomTexel')) {
    (outputPass.uniforms as Record<string, THREE.IUniform>).tBloom = { value: bloom.renderTargetsHorizontal[0].texture };
    outputPass.material.fragmentShader = folded;
    bloom.blendMaterial.visible = false;
  }

  // Restore exposure used by OutputPass via renderer state it reads
  const baseExposure = Math.max(previousExposure, 1.7);
  let exposureScale = 1;
  renderer.toneMapping = previousToneMapping;
  renderer.toneMappingExposure = baseExposure;

  /**
   * EffectComposer.addPass / setSize force every pass to full CSS×DPR.
   * Re-apply bloom resolution afterward so halfResBloom actually sticks
   * (constructor size alone is overwritten on the first addPass).
   * @param cssW CSS pixel width (same units as composer.setSize)
   * @param cssH CSS pixel height
   */
  const syncBloomSize = (cssW: number, cssH: number) => {
    const dpr = renderer.getPixelRatio();
    const bw = Math.max(1, Math.round(cssW * dpr * bloomScale));
    const bh = Math.max(1, Math.round(cssH * dpr * bloomScale));
    if (typeof bloom.setSize === 'function') {
      bloom.setSize(bw, bh);
    }
    bloom.resolution.set(bw, bh);
  };
  // Init: re-assert after addPass overwrote constructor sizing
  syncBloomSize(size.x, size.y);

  return {
    composer,
    bloom,
    useBloom: true,
    resize: (w: number, h: number) => {
      composer.setSize(w, h);
      composer.setPixelRatio(renderer.getPixelRatio());
      // Must run after setSize — composer resizes all passes to full res
      syncBloomSize(w, h);
    },
    render: () => {
      // RenderPass must not apply tone mapping mid-pipeline
      const tm = renderer.toneMapping;
      renderer.toneMapping = THREE.NoToneMapping;
      renderer.toneMappingExposure = baseExposure * exposureScale;
      composer.render();
      renderer.toneMapping = tm;
      renderer.toneMappingExposure = baseExposure * exposureScale;
    },
    setBloomStrength: (v: number) => {
      bloom.strength = v;
    },
    setExposureScale: (scale: number) => {
      exposureScale = Math.max(0.1, scale);
    },
  };
}
