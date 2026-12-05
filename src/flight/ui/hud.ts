import * as THREE from 'three';
import { MINI_ROCKETS } from '../../animation/flightCheck';
import { RESERVES, type Combat } from '../combat/combat';
import { LAUNCHER_PER_ARM } from '../combat/playerWeapons';
import { isAircraft } from '../combat/types';
import type { SimEvent } from '../sim/events';
import type { FlightModel } from '../sim/flightModel';
import { AUTOLAND_LOCK_R, CRUISE_MAX } from '../sim/flightModel';
import type { GroundProbe } from '../sim/flightModel';
import type { ReactorMode } from '../sim/reactorPower';
import type { SuitWireframe } from './suitWireframe';
import { BULLSEYE_R, CENTRED_R } from '../world/landingPad';

/**
 * JARVIS's heads-up display, drawn on a 2D canvas over the frame each
 * frame: thin cyan linework, numbers in mono, labels in Michroma. Flight
 * symbology (aim reticle, flight-path marker, pitch ladder, speed and
 * altitude tapes, heading), suit status (armour, thrust, g), the arsenal,
 * target brackets with lock diamonds and lead pips, off-screen arrows,
 * a heading-up radar, incoming-missile warnings and JARVIS's voice as text.
 * Coming in to the pad: its marker and range, then a landing scope (the
 * suit's offset over the deck, its marks and drift), and auto-land (the
 * scope zooming in on its last trims onto the centre, then locking on).
 *
 * It answers what happens: it boots panel by panel when the suit comes
 * online, glitches and shakes when the armour takes a hit (the armour arc
 * leaving a draining ghost of what was lost), stamps SPLASH on a kill,
 * banners a wave in and out, snaps brackets onto new contacts and locks,
 * and the radar's blips flare as the sweep passes them.
 */

const CYAN = 'rgba(126, 232, 255, 0.92)';
const CYAN_DIM = 'rgba(126, 232, 255, 0.38)';
const CYAN_FAINT = 'rgba(126, 232, 255, 0.16)';
/** Panel labels: dimmer than a reading, brighter than the linework (they sit on glass). */
const CYAN_LABEL = 'rgba(150, 236, 255, 0.66)';
const WHITE = 'rgba(235, 250, 255, 0.95)';
const AMBER = 'rgba(255, 184, 77, 0.95)';
const RED = 'rgba(255, 70, 60, 0.95)';
const PEER_GREEN = 'rgba(100, 245, 168, 0.95)';
/** How long the ground-pound prompt spends solving the dive before it reads as flown (s). */
const POUND_SOLVE = 0.5;
const GLYPHS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

/** The first `p` (0–1) of a line, typed out. */
function typeOut(str: string, p: number): string {
  return str.slice(0, Math.ceil(str.length * Math.min(1, Math.max(0, p))));
}

/** A line resolving left to right out of scrambled glyphs as `p` runs 0 → 1 (spaces and marks stay put). */
function decode(str: string, p: number, time: number): string {
  if (p >= 1) return str;
  const done = Math.floor(str.length * Math.max(0, p));
  const tick = Math.floor(time * 30);
  let out = str.slice(0, done);
  for (let i = done; i < str.length; i++) {
    const ch = str[i];
    out += /[A-Z0-9]/.test(ch) ? GLYPHS[(i * 7 + tick * 13) % GLYPHS.length] : ch;
  }
  return out;
}

/** A number's digits spinning (same length), for a readout still being worked out. */
function spin(digits: string, time: number): string {
  const tick = Math.floor(time * 30);
  return digits.replace(/\d/g, (_, i: number) => String((tick * 7 + i * 3) % 10));
}
const MONO = '"JetBrains Mono", ui-monospace, Menlo, monospace';
const JARVIS = 'Michroma, "Eurostile", sans-serif';
/** m/s → knots. */
const KNOTS = 1.943844;
/** Landing scope: the half-width it shows (m), the deck's radius (m). */
const SCOPE_M = 8;
const PAD_EDGE = 7;
/** How far ahead the scope's drift vector reaches (s). */
const DRIFT_LEAD = 1.5;
/** The tightest the scope zooms to on auto-land's last trims (half-width, m). */
const SCOPE_FINE_M = 0.12;
/** A distance off the pad centre, down to the millimetre close in. */
const offText = (d: number) =>
  d >= 1 ? `${d.toFixed(d < 10 ? 1 : 0)} m` : d >= 0.1 ? `${(d * 100).toFixed(0)} cm` : d >= 0.01 ? `${(d * 100).toFixed(1)} cm` : `${(d * 1000).toFixed(0)} mm`;

/** The glass behind the panels. */
const GLASS = 'rgba(2, 14, 24, 0.34)';
/** How long the house stays on alert after a round lands on it (s): the radar ping, the chevron home, the callout. */
const HOUSE_ALERT = 3.5;

/** The house's tier colour: quiet cyan, amber under 60%, red under 30%. */
function houseTone(hp: number): string {
  return hp < 0.3 ? RED : hp < 0.6 ? AMBER : CYAN;
}
const JARVIS_TAG = 'J.A.R.V.I.S.  ';
/** Boot: when each panel comes up after the HUD does (s), and how long it takes. */
const BOOT = { visor: 0, reticle: 0.1, ladder: 0.25, heading: 0.35, tapes: 0.45, status: 0.6, weapons: 0.72, radar: 0.85, suit: 1.0, fps: 0.95 } as const;
const BOOT_RISE = 0.35;
/** Frame-rate readout: frames in its sparkline, how often the number updates (s), and the frame time its graph tops out at (ms). */
const FPS_BARS = 40;
const FPS_SAMPLE = 0.5;
const FPS_GRAPH_MS = 50;
/** Frame-rate bands: cyan holding 55+, amber dipping under, red under 30. */
const fpsColor = (fps: number) => (fps >= 55 ? CYAN : fps >= 30 ? AMBER : RED);
/** Cheap deterministic flicker (0–1) from a time and a seed. */
const flick = (t: number, seed: number) => {
  const v = Math.sin(Math.floor(t * 40) * 12.9898 + seed * 78.233) * 43758.5453;
  return v - Math.floor(v);
};

interface Line {
  text: string;
  t: number;
  wrapKey?: string;
  wrapRows?: string[];
  wrapWidth?: number;
}

/** A SPLASH stamped where a hostile died (`streak`: its place in a run of quick kills). */
interface Splash {
  at: THREE.Vector3;
  kind: string;
  t: number;
  streak: number;
}

/** Where a hit on the armour came from (world direction off the suit), for the arc round the sight. */
interface Impact {
  dir: THREE.Vector3;
  t: number;
  heavy: boolean;
}

/** A wave's tally, kept as it's fought and shown once the sky is clear. */
interface Tally {
  wave: number;
  t0: number;
  kills: number;
  shots: number;
  hits: number;
  /** Armour lost (points of 100). */
  lost: number;
  /** R&D earned. */
  rd?: number;
  /** Set on the clear: when it was cleared and how long the wave took (s). */
  t?: number;
  dur?: number;
}

/** HUD moments the sound engine answers (`n`: the streak count). */
export type HudCue = 'zone' | 'streak' | 'tally' | 'tallyDone';

/** Speed streaks at the edge of the view: fixed seeds (angle, phase, pace). */
const STREAKS = Array.from({ length: 40 }, (_, i) => {
  const h = (k: number) => {
    const v = Math.sin(i * 91.7 + k * 47.3) * 43758.5453;
    return v - Math.floor(v);
  };
  return { a: h(1) * Math.PI * 2, p: h(2), v: 0.7 + h(3) * 0.8 };
});

/** Deterministic water-droplet seeds across the helmet faceplate (normalized x/y, size, speed). */
const VISOR_DROPS = Array.from({ length: 34 }, (_, i) => {
  const h = (k: number) => {
    const v = Math.sin(i * 127.1 + k * 311.7) * 43758.5453;
    return v - Math.floor(v);
  };
  return {
    x: 0.06 + h(1) * 0.88,
    y: 0.06 + h(2) * 0.88,
    r: 1.8 + h(3) * 3.6,
    phase: h(4),
    speed: 0.45 + h(5) * 0.85,
  };
});

/** Deterministic frost-crystal branch anchors along the four visor corners. */
const FROST_ANCHORS: ReadonlyArray<{ cx: number; cy: number; angle: number; len: number }> = [
  { cx: 0, cy: 0, angle: 0.42, len: 0.24 },
  { cx: 0, cy: 0, angle: 0.85, len: 0.22 },
  { cx: 0, cy: 0, angle: 1.18, len: 0.19 },
  { cx: 1, cy: 0, angle: Math.PI - 0.42, len: 0.24 },
  { cx: 1, cy: 0, angle: Math.PI - 0.85, len: 0.22 },
  { cx: 1, cy: 0, angle: Math.PI - 1.18, len: 0.19 },
  { cx: 0, cy: 1, angle: -0.42, len: 0.24 },
  { cx: 0, cy: 1, angle: -0.85, len: 0.22 },
  { cx: 0, cy: 1, angle: -1.18, len: 0.19 },
  { cx: 1, cy: 1, angle: Math.PI + 0.42, len: 0.24 },
  { cx: 1, cy: 1, angle: Math.PI + 0.85, len: 0.22 },
  { cx: 1, cy: 1, angle: Math.PI + 1.18, len: 0.19 },
];

/** A run of kills inside this many seconds of each other is a streak. */
const STREAK_GAP = 3.5;
const STREAK_NAME = ['SPLASH', 'SPLASH TWO', 'SPLASH THREE', 'SPLASH FOUR', 'SPLASH FIVE'];

/** Per-mode minor banner copy shown on reactor power routing switches. */
const REACTOR_BANNER: Record<ReactorMode, { title: string; sub: string; color: string }> = {
  THRUST: { title: 'THRUST OVERDRIVE', sub: '+18% SPEED & THRUST · +1.5G', color: CYAN },
  WEAPONS: { title: 'WEAPONS HOT', sub: '+30% FIRE RATE & DMG · FAST UNIBEAM', color: RED },
  SHIELDS: { title: 'ARMOUR REINFORCED', sub: '−30% DAMAGE TAKEN · +60% REGEN', color: AMBER },
  BALANCED: { title: 'POWER BALANCED', sub: 'ALL SYSTEMS NOMINAL', color: CYAN },
};

/** A banner across the upper third (waves, Mach 1). */
interface Banner {
  title: string;
  sub: string;
  color: string;
  t: number;
  /** A short one (Mach 1, decoys): smaller and quicker. */
  minor: boolean;
}

export class Hud {
  private readonly ctx: CanvasRenderingContext2D;
  private w = 0;
  private h = 0;
  private dpr = 1;
  private time = 0;
  private readonly lines: Line[] = [];
  private readonly _v = new THREE.Vector3();
  private readonly _v2 = new THREE.Vector3();
  /** Where the top-right column's plate ends this frame (CSS px), for what tucks under it. */
  private stackBottom = 0;
  private readonly _w = new THREE.Vector3();
  private readonly _u = new THREE.Vector3();
  private readonly _p = new THREE.Vector3();
  private readonly _e = new THREE.Euler();
  /** HUD visibility 0–1 (eases in after take-off / boot). */
  alpha = 1;
  /** A band along the bottom to keep clear (CSS px): the touch controls. */
  bottomInset = 0;
  /** Floor on the HUD's scale (a phone's short side would make it unreadable). */
  minScale = 0;
  /** How to call a wave, for the prompt under the radar (the touch overlay has a button). */
  waveKey = 'N';
  /** How to hand the suit to auto-land (the touch overlay's button says LAND). */
  landKey = 'TAB';
  /** Auto-land: on offer, flying, or neither (set by the app each frame). */
  autoLand: 'ready' | 'active' | null = null;
  /** TEMP: on the ground and free to lift off (set by the app each frame). */
  takeoff = false;
  /** The R&D refit on offer (standing on the pad, or with the suit lost): its prompt, or null. */
  refitHint: string | null = null;
  private refitAlpha = 0;
  /** The prompt as last shown (it fades out on it). */
  private refitText = '';
  private takeoffAlpha = 0;
  private freefallAlpha = 0;
  private poundAlpha = 0;
  private poundRange = 0;
  /** The pound prompt's panel width as last drawn (CSS px), so the trajectory prompt can grow out of it. */
  private poundW = 0;
  /** Seconds since the pound engaged (its trajectory being solved, then flown), and whether it was engaged last frame. */
  private poundT = 0;
  private pounding = false;
  /** The free-fall prompt's panel width, eased so it reshapes rather than jumps between lines. */
  private freefallW = 0;
  private promptAlpha = 0;
  private promptT = 0;
  private promptState: 'ready' | 'active' = 'ready';
  private killFlash = 0;
  /** The landing pad's centre on its deck, if there's one to bring the suit in to. */
  pad: THREE.Vector3 | null = null;
  private scopeAlpha = 0;
  /** The scope's half-width as it zooms (m), and how long auto-land has been locked on (s). */
  private scopeSpan = SCOPE_M;
  private lockT = 0;
  private hitMarker = 0;
  /** The suit's thrusters (0–1 each), for the helmet's suit diagram. */
  jets: { bootL: number; bootR: number; palmL: number; palmR: number } | null = null;
  /** The suit's own wireframe for the helmet's suit diagram (set once the suit is built). */
  wireframe: SuitWireframe | null = null;
  /**
   * Helmet view: the head-mounted panels float on a soft spring against
   * the turn and the g (CSS px), so the head reads as moving inside the
   * shell; the world-fixed symbology stays where it belongs.
   */
  private readonly sway = new THREE.Vector2();
  private readonly swayVel = new THREE.Vector2();
  private readonly lastQ = new THREE.Quaternion();
  private readonly _q = new THREE.Quaternion();
  /** Since the HUD (or the reactor) last came up (s): the panels boot in order. */
  private bootT = 0;
  private wasShown = false;
  private wasDown = false;
  /** A hit: the shake (0–1), its glitch, and the armour the arc still shows as a draining ghost. */
  private shake = 0;
  private glitch = 0;
  private armorGhost = 1;
  private ghostHold = 0;
  private armorFlash = 0;
  /**
   * The house: what it lost hangs on its bar as a ghost before it drains, a
   * few seconds of alert after each round lands on it (the radar ping, the
   * chevron home, the callout), and a 0–1 flash for the shock ring and marker.
   */
  private houseGhost = 1;
  private houseGhostHold = 0;
  private houseAlert = 0;
  private housePing = 0;
  /** The reticle's kick on a repulsor shot (0–1). */
  private recoil = 0;
  /** Thrust as the bar shows it (eased). */
  private thrustShown = 0;
  private readonly splashes: Splash[] = [];
  private banner: Banner | null = null;
  /** R&D awards as they come in (points, what for, when), each shown a moment under the sight. */
  private readonly awards: Array<{ pts: number; why: string; t: number }> = [];
  /** When each contact was first seen on screen and first locked (HUD time), for the snap-in. */
  private readonly seenAt = new Map<number, number>();
  private readonly lockedAt = new Map<number, number>();
  private killsShown = 0;
  private killPop = 0;
  /** Kill confirm on the sight (0–1), the current streak and when it last grew. */
  private killConfirm = 0;
  private streak = 0;
  private lastKillT = -99;
  private readonly impacts: Impact[] = [];
  /** The suit's position, live (set by the app): a hit's direction is read off it when it lands. */
  suitPos: THREE.Vector3 | null = null;
  /** The sun on screen (CSS px) and how much of it is getting through (0–1), set by the app: text near it gets a heavier halo, and the helmet's visor tints toward it. */
  readonly sun = new THREE.Vector3(0, 0, 0);
  /** Missile threat: the ring's radius as last drawn (CSS px), and a flash as a seeker is decoyed off. */
  private threatR = 0;
  private decoyFlash = 0;
  /** Lead pips: which contacts' pips are on the sight, and since when. */
  private readonly zoneAt = new Map<number, number>();
  private zoneCueT = -99;
  /** The wave being fought, and the last one cleared (shown as a summary). */
  private tally: Tally | null = null;
  private summary: Tally | null = null;
  private tallyTickT = 0;
  private tallyDone = false;
  /** Sound for HUD-only moments (wired by the app). */
  onCue: ((cue: HudCue, n?: number) => void) | null = null;
  /** Weapon rows: the state each last showed, and when it changed (for the flash). */
  private readonly rowState = new Map<string, { key: string; t: number }>();
  /** Diegetic helmet visor surface states (0–1): sea-spray droplets and high-altitude frost creep. */
  private visorWet = 0;
  private visorFrost = 0;
  /** Brief HUD accent pulse when switching reactor power mode or firing 400% overcharge (0–1). */
  private modePulse = 0;
  private modePulseColor = CYAN;
  private readonly maxDpr: number;
  /** 2D canvas shadowBlur halo (disabled on low quality & touch devices for frame rate). */
  shadow = true;
  /** The frame-rate readout under the radar's shoulder (a graphics setting). */
  showFps = true;
  /** Settings › Display › Text size: every HUD label and readout drawn this much larger (0.75–1.6). */
  textScale = 1;
  /** A multiplayer duel's score (set by the app; null outside one): on the radar's plate in place of the wave tally. */
  duel: { me: number; them: number; foe: string } | null = null;
  /** The other pilot in a multiplayer room (set by the app each frame): their blip on the radar. */
  peer: { pos: THREE.Vector3; foe: boolean } | null = null;
  /** Wall-clock frame times (ms, a ring), the window being averaged, and what the readout shows. */
  private readonly frameMs = new Float32Array(FPS_BARS);
  private frameHead = 0;
  private lastFrameAt = 0;
  private fpsWindow = 0;
  private fpsFrames = 0;
  private fpsWorst = 0;
  private fpsShown = 0;
  private msShown = 0;
  private lowShown = 0;
  /** Cached ground surface height under the suit for the current draw() frame. */
  private frameSurface = 0;
  /** Current sway translation in CSS px (replaces ctx.getTransform() in glareAt). */
  private glareOx = 0;
  private glareOy = 0;
  /** Cached measureText widths keyed by font + text, cleared on resize / textScale change. */
  private readonly widthCache = new Map<string, number>();
  private widthCacheScale = 1;
  /** Reused maps for drawTargets() to avoid per-frame Map allocations. */
  private readonly lockedMap = new Map<number, number>();
  private readonly atOrderMap = new Map<number, number>();
  /** Offscreen cached radar base (disc + rings + 36 bezel ticks) & sweep wedge. */
  private radarBaseCanvas: HTMLCanvasElement | null = null;
  private radarSweepCanvas: HTMLCanvasElement | null = null;
  private radarCacheKey = '';
  private radarCachePad = 0;
  /** Event-driven gamepad connection flag (avoids per-frame navigator.getGamepads IPC). */
  private gamepadConnected = false;

  constructor(private readonly canvas: HTMLCanvasElement, opts: { maxDpr?: number } = {}) {
    this.maxDpr = opts.maxDpr ?? 2;
    this.ctx = canvas.getContext('2d')!;
    Object.assign(canvas.style, { position: 'fixed', left: '0', top: '0', pointerEvents: 'none', zIndex: '2' });
    this.glow = true;
    if (typeof window !== 'undefined') {
      const checkPad = () => {
        const pads = navigator.getGamepads?.() ?? [];
        let any = false;
        for (let i = 0; i < pads.length; i++) if (pads[i]?.connected) { any = true; break; }
        this.gamepadConnected = any;
      };
      checkPad();
      window.addEventListener('gamepadconnected', () => { this.gamepadConnected = true; });
      window.addEventListener('gamepaddisconnected', checkPad);
    }
    this.resize(window.innerWidth, window.innerHeight);
    // The canvas only draws in a web font once it's loaded, and only asks
    // for the glyph ranges the page's own text has used: load both faces'
    // every weight the HUD draws in up front (Windows Chrome otherwise drew
    // some labels in the fallback face, letters mismatched across a prompt)
    const fonts = typeof document !== 'undefined' ? document.fonts : undefined;
    if (fonts?.load) {
      const sample = 'AUTO-LAND PAD IN RANGE TAKE CONTROL 0123456789 ·▾▴◂▸—–';
      for (const f of ['400 12px Michroma', '500 12px "JetBrains Mono"', '600 12px "JetBrains Mono"']) void fonts.load(f, sample).catch(() => {});
    }
  }

  /** Holographic bloom flag (full-canvas CSS drop-shadow omitted to avoid per-frame 4K compositor blur). */
  set glow(_on: boolean) {
    this.canvas.style.filter = 'none';
  }

  /** The sim's events the HUD answers (wired by the app). */
  event(e: SimEvent): void {
    switch (e.kind) {
      case 'jarvis':
        if (e.text) this.say(e.text);
        break;
      case 'kill':
        this.kill(e.at, e.text);
        break;
      case 'repulsorHit':
      case 'minigunHit':
      case 'cannonHit':
        if (e.value) {
          this.hit();
          if (this.tally) this.tally.hits++;
        }
        break;
      case 'repulsorFire':
        this.recoil = 1;
        if (this.tally) this.tally.shots++;
        break;
      case 'minigunFire':
      case 'cannonFire':
        this.recoil = Math.max(this.recoil, 0.55);
        if (this.tally) this.tally.shots++;
        break;
      case 'hitArmor': {
        const k = THREE.MathUtils.clamp((e.value ?? 5) / 12, 0.15, 1);
        this.shake = Math.min(1, this.shake + k);
        this.glitch = Math.min(1, this.glitch + k);
        this.armorFlash = 1;
        this.ghostHold = 0.5;
        if (this.tally) this.tally.lost += e.value ?? 0;
        if (e.at && this.suitPos) {
          const dir = e.at.clone().sub(this.suitPos);
          if (dir.lengthSq() > 1e-4) {
            this.impacts.push({ dir: dir.normalize(), t: this.time, heavy: (e.value ?? 0) >= 12 });
            if (this.impacts.length > 8) this.impacts.shift();
          }
        }
        break;
      }
      case 'waveStart':
        this.showBanner(`WAVE ${e.value ?? ''}`, 'HOSTILES INBOUND', RED);
        this.tally = { wave: e.value ?? 0, t0: this.time, kills: 0, shots: 0, hits: 0, lost: 0 };
        this.summary = null;
        break;
      case 'waveClear':
        this.showBanner('SKY CLEAR', `WAVE ${e.value ?? ''} COMPLETE`, CYAN);
        if (this.tally) {
          this.summary = { ...this.tally, t: this.time, dur: this.time - this.tally.t0 };
          this.tallyDone = false;
          this.tallyTickT = 0;
        }
        this.tally = null;
        break;
      case 'sonicBoom':
        this.showBanner('MACH 1', 'THROUGH THE BARRIER', WHITE, true);
        break;
      case 'groundPound':
        if (e.value) this.showBanner('GROUND POUND', 'SHOCKWAVE', AMBER, true);
        break;
      case 'freefall':
        if (e.value) this.showBanner('FREE FALL', '2×Q HOVER · Q DIVE · E CATCH', AMBER, true);
        else if (e.text === 'catch') this.showBanner('THRUSTERS LIT', 'CATCHING FALL', CYAN, true);
        break;
      case 'missileDecoyed':
        this.showBanner('DECOYED', 'MISSILE OFF THE SCENT', CYAN, true);
        this.decoyFlash = 1;
        break;
      case 'rdAward': {
        const pts = e.value ?? 0;
        this.awards.push({ pts, why: e.text ?? '', t: this.time });
        if (this.awards.length > 4) this.awards.shift();
        // (the clear's own payout lands just after the clear: it joins that tally)
        const sm = this.tally ?? (this.summary && this.time - (this.summary.t ?? 0) < 0.5 ? this.summary : null);
        if (sm) sm.rd = (sm.rd ?? 0) + pts;
        break;
      }
      case 'intercept':
        this.showBanner('INTERCEPT', e.text === 'house' ? 'HOUSE BATTERY · ROUND DOWN' : 'POINT DEFENCE · ROUND DOWN', CYAN, true);
        break;
      case 'houseHit': {
        this.shake = Math.min(1, this.shake + 0.25);
        this.houseAlert = HOUSE_ALERT;
        this.houseGhostHold = 0.6;
        this.housePing = 1;
        // Near the end, each hit tears the projection a little: JARVIS's servers are in that house
        if ((e.value ?? 1) < 0.25) this.glitch = Math.max(this.glitch, 0.4);
        break;
      }
      case 'houseLost':
        this.glitch = 1;
        break;
      case 'redeploy':
        this.bootT = 0;
        this.houseGhost = 1;
        this.houseAlert = 0;
        this.housePing = 0;
        this.tally = null;
        this.summary = null;
        break;
      case 'reactorMode': {
        const mode: ReactorMode =
          e.text === 'THRUST' || e.text === 'WEAPONS' || e.text === 'SHIELDS' ? e.text : 'BALANCED';
        const b = REACTOR_BANNER[mode];
        this.showBanner(b.title, b.sub, b.color, true);
        this.modePulse = 1;
        this.modePulseColor = b.color;
        break;
      }
      case 'reactorOvercharge':
        if (e.value) {
          this.showBanner('400% OVERCHARGE', 'ARC REACTOR CAPACITY SURGE', WHITE, true);
          this.modePulse = 1;
          this.modePulseColor = WHITE;
        }
        break;
      case 'payloadDetonation':
        this.showBanner('PAYLOAD DETONATED', e.value ? `CHAIN AIRBURST · +${e.value} ESCORT${e.value === 1 ? '' : 'S'}` : 'BOMB BAY CRITICAL', AMBER, true);
        break;
      case 'housePartyLaunch':
        this.showBanner('HOUSE PARTY', e.value === 2 ? 'IRON LEGION · 2 UNITS POWERING UP' : 'IRON LEGION · UNIT POWERING UP', CYAN, true);
        break;
      case 'hotSwapLaunch':
        this.showBanner('HOT-SWAP INBOUND', 'STEER INTO POD OR PRESS P', AMBER, false);
        break;
      case 'hotSwapCatch':
        this.showBanner('SUIT TRANSFER COMPLETE', 'FULL ARMOUR ONLINE', CYAN, true);
        this.bootT = 0;
        break;
      case 'reactivePulse':
        this.showBanner(e.value === 2 ? 'NANITE SURGE' : 'REACTIVE PULSE', 'EMERGENCY SHIELD BRACE', WHITE, true);
        break;
      case 'grappleThrow':
      case 'thrusterPunch':
        this.hitMarker = Math.max(this.hitMarker, 0.85);
        this.recoil = Math.max(this.recoil, 0.65);
        break;
      case 'grappleGrab':
        this.recoil = Math.max(this.recoil, 0.45);
        break;
    }
  }

  private modeColor(mode: ReactorMode, overcharge: boolean): string {
    if (overcharge) return WHITE;
    switch (mode) {
      case 'WEAPONS':
        return RED;
      case 'SHIELDS':
        return AMBER;
      case 'THRUST':
      case 'BALANCED':
      default:
        return CYAN;
    }
  }

  private showBanner(title: string, sub: string, color: string, minor = false): void {
    // (a minor one doesn't cut a wave's short)
    if (minor && this.banner && !this.banner.minor && this.time - this.banner.t < 2.2) return;
    this.banner = { title, sub, color, t: this.time, minor };
  }

  /** The view's size (CSS px), from the app (FlightApp.syncViewport); the canvas box is sized with it. */
  resize(w: number, h: number): void {
    this.dpr = Math.min(this.maxDpr, window.devicePixelRatio || 1);
    this.w = w;
    this.h = h;
    this.canvas.width = Math.round(this.w * this.dpr);
    this.canvas.height = Math.round(this.h * this.dpr);
    this.widthCache.clear();
    this.radarCacheKey = '';
  }

  say(text: string): void {
    this.lines.push({ text, t: this.time });
    if (this.lines.length > 3) this.lines.shift();
  }

  kill(at?: THREE.Vector3, kind?: string): void {
    this.killFlash = 1;
    this.killConfirm = 1;
    this.streak = this.time - this.lastKillT < STREAK_GAP ? this.streak + 1 : 1;
    this.lastKillT = this.time;
    if (this.streak >= 2) this.onCue?.('streak', this.streak);
    if (this.streak >= 3) this.showBanner(this.streak >= STREAK_NAME.length ? `SPLASH ×${this.streak}` : STREAK_NAME[this.streak - 1], 'MULTI-KILL', AMBER, true);
    if (at) this.splashes.push({ at: at.clone(), kind: (kind ?? '').toUpperCase(), t: this.time, streak: this.streak });
    if (this.splashes.length > 6) this.splashes.shift();
  }

  hit(): void {
    this.hitMarker = 1;
  }

  /** World point → screen px (null behind the camera). */
  private project(p: THREE.Vector3, cam: THREE.Camera): THREE.Vector3 | null {
    const v = this._p.copy(p).project(cam);
    if (v.z > 1 || v.z < -1) return null;
    return v.set((v.x * 0.5 + 0.5) * this.w, (-v.y * 0.5 + 0.5) * this.h, v.z);
  }

  draw(dt: number, cam: THREE.PerspectiveCamera, m: FlightModel, combat: Combat, ground: GroundProbe, helmet: boolean): void {
    this.time += dt;
    this.sampleFrame();
    this.killFlash = Math.max(0, this.killFlash - dt * 2);
    this.hitMarker = Math.max(0, this.hitMarker - dt * 4);
    this.recoil = Math.max(0, this.recoil - dt * 6);
    this.shake = Math.max(0, this.shake - dt * 2.5);
    this.glitch = Math.max(0, this.glitch - dt * 3);
    this.armorFlash = Math.max(0, this.armorFlash - dt * 3);
    this.modePulse = Math.max(0, this.modePulse - dt * 2.5);
    this.killPop = Math.max(0, this.killPop - dt * 3);
    this.killConfirm = Math.max(0, this.killConfirm - dt * 2.2);
    this.decoyFlash = Math.max(0, this.decoyFlash - dt * 2);
    if (combat.kills !== this.killsShown) {
      if (combat.kills > this.killsShown) {
        this.killPop = 1;
        if (this.tally) this.tally.kills += combat.kills - this.killsShown;
      }
      this.killsShown = combat.kills;
    }
    // Boot: from nothing, or the reactor coming back from a reboot
    const shown = this.alpha > 0.05;
    if (shown && !this.wasShown) this.bootT = 0;
    this.wasShown = shown;
    const down = combat.down > 0;
    if (this.wasDown && !down && !combat.lost) this.bootT = 0;
    this.wasDown = down;
    this.bootT += dt;
    // What the armour lost hangs on the arc a beat, then drains
    if (combat.armor >= this.armorGhost) this.armorGhost = combat.armor;
    else if ((this.ghostHold -= dt) <= 0) this.armorGhost = Math.max(combat.armor, this.armorGhost - dt * 0.4);
    // …and the house's the same way on its bar
    if (combat.houseHp >= this.houseGhost) this.houseGhost = combat.houseHp;
    else if ((this.houseGhostHold -= dt) <= 0) this.houseGhost = Math.max(combat.houseHp, this.houseGhost - dt * 0.3);
    this.houseAlert = Math.max(0, this.houseAlert - dt);
    this.housePing = Math.max(0, this.housePing - dt * 1.4);
    this.thrustShown += (m.throttle - this.thrustShown) * (1 - Math.exp(-dt / 0.08));
    const g = this.ctx;
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    g.clearRect(0, 0, this.w, this.h);
    if (this.alpha <= 0.01) return;
    // Rebooting it flickers; lost, it fades back behind the card
    g.globalAlpha = this.alpha * (combat.lost ? Math.max(0.15, 0.5 - combat.lostT * 0.15) : combat.down > 0 ? 0.25 + 0.25 * Math.sin(this.time * 20) : 1);
    g.lineCap = 'round';
    // Avoid global Skia/CoreGraphics shadowBlur on ~100 calls/frame; crisp halo is drawn in text()
    g.shadowBlur = 0;

    const cx = this.w / 2;
    const cy = this.h / 2;
    const s = Math.max(this.minScale, Math.min(this.w, this.h) / 900);
    // Sample ground height once for the whole HUD frame (used by visor fx, tapes & freefall)
    this.frameSurface = ground.surface(m.pos.x, m.pos.z);

    this.updateSway(dt, cam, m, helmet, s);
    this.glareOx = 0;
    this.glareOy = 0;
    // A hit knocks the whole projection about
    g.save();
    const shake = this.shake * this.shake * 10 * s;
    if (shake > 0.05) g.translate((flick(this.time, 1) - 0.5) * 2 * shake, (flick(this.time, 2) - 0.5) * 2 * shake);
    if (helmet) {
      this.drawVisorTint(g);
      this.drawDiegeticVisorFx(g, dt, m, combat, ground, s);
    }
    this.drawStreaks(g, cam, m, helmet, s, combat.reactor.mode, combat.reactor.overchargeActive);
    this.panel('ladder', 0, 0, () => this.drawLadder(g, cam, cx, cy, s));
    this.panel('reticle', 0, 0, () => this.drawReticle(g, cx, cy, s, combat));
    this.drawMarkers(g, cam, m, s);
    this.drawPadMarker(g, cam, m, combat, s);
    this.drawTargets(g, cam, m, combat, s);
    this.drawHousePartyMarkers(g, cam, m, combat, s);
    this.drawCloseQuartersPrompts(g, cam, m, combat, cx, cy, s);
    this.drawSplashes(g, cam, s);
    this.drawWarnings(g, cam, m, combat, s);
    this.drawImpacts(g, cam, cx, cy, s);
    // Head-mounted panels (they ride the sway in the helmet)
    g.save();
    if (helmet) {
      g.translate(this.sway.x, this.sway.y);
      this.glareOx = this.sway.x;
      this.glareOy = this.sway.y;
      const visorPulse = Math.max(this.modePulse, combat.reactor.modePulse, combat.reactor.overchargePulse);
      this.panel('visor', 0, 0, () =>
        this.drawVisor(g, s, combat.weapons.variant === 'warmachine', combat.armor, combat.reactor.mode, combat.reactor.overchargeActive, visorPulse),
      );
      this.panel('suit', -30 * s, 0, () => this.drawSuitDiagram(g, m, combat, s));
    }
    this.panel('tapes', 0, 14 * s, () => this.drawTapes(g, m, ground, s));
    this.panel('heading', 0, -24 * s, () => this.drawHeading(g, cam, s));
    this.panel('status', -40 * s, 0, () => {
      this.drawStatus(g, m, combat, s);
      this.drawReactor(g, combat, s);
    });
    this.panel('weapons', 40 * s, 0, () => this.drawWeapons(g, combat, s));
    this.panel('radar', 30 * s, -30 * s, () => this.drawRadar(g, cam, m, combat, s));
    this.drawScope(g, dt, cam, m, s);
    this.drawAutoLand(g, dt, m, s);
    this.drawTakeoff(g, dt, s);
    this.drawFreefallPrompt(g, dt, m, combat, ground, s);
    this.drawPoundPrompt(g, dt, m, combat, s);
    this.drawPoundLock(g, cam, m, combat, s);
    this.drawRefitHint(g, dt, s);
    this.drawLines(g, s);
    this.drawBoss(g, combat, s);
    this.drawTank(g, combat, s);
    this.drawBanner(g, s);
    this.drawSummary(g, dt, s);
    this.drawAwards(g, s);
    if (this.showFps) this.panel('fps', 30 * s, 0, () => this.drawFps(g, s));
    this.glareOx = 0;
    this.glareOy = 0;
    g.restore();
    if (combat.lost) this.drawLost(g, combat, cx, cy, s);
    g.restore();
    g.globalAlpha = 1;
    this.drawGlitch(g, s, helmet && combat.armor < 0.32 ? (0.32 - combat.armor) / 0.32 : 0);
  }

  /** Times this frame off the wall clock (the sim's dt is clamped and stops on pause). */
  private sampleFrame(): void {
    const now = performance.now();
    const ms = now - this.lastFrameAt;
    this.lastFrameAt = now;
    // (the first frame, or back from a hidden tab: not a frame worth counting)
    if (ms <= 0 || ms > 1000) return;
    this.frameMs[this.frameHead] = ms;
    this.frameHead = (this.frameHead + 1) % FPS_BARS;
    this.fpsWindow += ms;
    this.fpsFrames++;
    this.fpsWorst = Math.max(this.fpsWorst, ms);
    if (this.fpsWindow < FPS_SAMPLE * 1000) return;
    this.msShown = this.fpsWindow / this.fpsFrames;
    this.fpsShown = 1000 / this.msShown;
    this.lowShown = 1000 / this.fpsWorst;
    this.fpsWindow = 0;
    this.fpsFrames = 0;
    this.fpsWorst = 0;
  }

  /**
   * Frame rate on a chip of glass at the radar's left shoulder: the rate,
   * a sparkline of the last frames' times against a 60 fps line, and the
   * mean frame time and the window's worst frame. Bands go amber and red.
   */
  /**
   * The right-hand column every panel on that side lines up to: its right
   * edge (the same margin as Weapons and the awards) and the width of the
   * radar's bezel, which the plate under it matches.
   */
  private rightColumn(s: number): { right: number; width: number; left: number } {
    const right = this.w - 22 * s;
    const width = 140 * s;
    return { right, width, left: right - width };
  }

  private drawFps(g: CanvasRenderingContext2D, s: number): void {
    const w = 98 * s;
    const h = 46 * s;
    const column = this.rightColumn(s);
    const rightBound = column.left - 14 * s;
    // Tuck below the radar's plate on narrow screens so it never crowds the heading or altitude tapes
    const narrow = this.w / 2 + 195 * s > rightBound - w;
    const x = narrow ? column.right - w : rightBound - w;
    const y = narrow ? Math.max(this.stackBottom, 40 * s + 124 * s) + 8 * s : 24 * s;
    this.glass(g, x, y, w, h, s, true);
    const pad = 8 * s;
    const fps = this.fpsShown;
    const col = fps > 0 ? fpsColor(fps) : CYAN_DIM;
    this.text(g, 'FPS', x + pad, y + 11 * s, 7.5 * s, CYAN_LABEL, 'left', JARVIS, w * 0.4);
    this.text(g, fps > 0 ? `${Math.round(fps)}` : '--', x + w - pad, y + 11.5 * s, 13 * s, fps > 0 && fps < 30 && Math.sin(this.time * 8) > 0 ? WHITE : col, 'right', MONO, w * 0.45);
    // Sparkline: oldest on the left, a bar per frame, taller is slower
    const gx = x + pad;
    const gw = w - 2 * pad;
    const gy = y + 31 * s;
    const gh = 10 * s;
    const bw = gw / FPS_BARS;
    this.crisp(g, () => {
      g.fillStyle = CYAN_FAINT;
      g.fillRect(gx, gy, gw, 1);
      for (let i = 0; i < FPS_BARS; i++) {
        const ms = this.frameMs[(this.frameHead + i) % FPS_BARS];
        if (ms <= 0) continue;
        const bh = Math.max(1, Math.min(1, ms / FPS_GRAPH_MS) * gh);
        g.fillStyle = i === FPS_BARS - 1 ? WHITE : fpsColor(1000 / ms);
        g.globalAlpha *= 0.75;
        g.fillRect(gx + i * bw, gy - bh, Math.max(1, bw - 1 * s), bh);
        g.globalAlpha /= 0.75;
      }
      // The 60 fps line (dashed): bars over it are frames that missed
      const ly = Math.round(gy - (1000 / 60 / FPS_GRAPH_MS) * gh) + 0.5;
      g.strokeStyle = CYAN_DIM;
      g.lineWidth = 1;
      g.setLineDash([2 * s, 2 * s]);
      g.beginPath();
      g.moveTo(gx, ly);
      g.lineTo(gx + gw, ly);
      g.stroke();
      g.setLineDash([]);
    });
    const ms = this.msShown > 0 ? this.msShown.toFixed(1) : '--';
    this.text(g, `${ms}ms`, gx, y + h - 7 * s, 7 * s, CYAN_LABEL, 'left', MONO, gw / 2 - 3 * s);
    this.text(g, `MIN ${this.lowShown > 0 ? Math.round(this.lowShown) : '--'}`, gx + gw, y + h - 7 * s, 7 * s, this.lowShown > 0 ? fpsColor(this.lowShown) : CYAN_DIM, 'right', MONO, gw / 2 - 3 * s);
  }

  /** Runs a panel's drawing as it boots: flickering on and settling in from (dx, dy). */
  private panel(key: keyof typeof BOOT, dx: number, dy: number, fn: () => void): void {
    const r = THREE.MathUtils.clamp((this.bootT - BOOT[key]) / BOOT_RISE, 0, 1);
    if (r <= 0) return;
    if (r >= 1) return fn();
    const g = this.ctx;
    g.save();
    g.globalAlpha *= r * (flick(this.time, BOOT[key] * 10) > 0.3 ? 1 : 0.2);
    const e = (1 - r) ** 3;
    g.translate(dx * e, dy * e);
    fn();
    g.restore();
  }

  /** A hit tears a few bands of the projection sideways; low armour adds subtle chromatic helmet glitches. */
  private drawGlitch(g: CanvasRenderingContext2D, s: number, lowArmor = 0): void {
    const level = Math.max(this.glitch, lowArmor > 0 && flick(this.time * 0.45, 19) < lowArmor * 0.35 ? lowArmor * 0.42 : 0);
    if (level < 0.03) return;
    const W = this.canvas.width;
    const H = this.canvas.height;
    g.save();
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.shadowBlur = 0;
    g.globalAlpha = 0.7;
    for (let i = 0; i < 4; i++) {
      const r = flick(this.time, i * 3 + 1);
      if (r > level * 1.2) continue;
      const bh = Math.round((4 + flick(this.time, i * 3 + 2) * 26) * s * this.dpr);
      const y = Math.round(flick(this.time, i * 3 + 3) * (H - bh));
      const off = (flick(this.time, i * 3 + 4) - 0.5) * 50 * level * s * this.dpr;
      g.drawImage(this.canvas, 0, y, W, bh, off, y, W, bh);
      // Chromatic fringe tint on low-armour or heavy hit tears
      if (lowArmor > 0.15 || this.glitch > 0.35) {
        g.fillStyle = i % 2 === 0 ? `rgba(255, 50, 60, ${0.14 * level})` : `rgba(80, 225, 255, ${0.14 * level})`;
        g.fillRect(0, y, W, Math.max(2, bh * 0.35));
      }
    }
    g.restore();
  }

  /**
   * Where the hits came from: a red arc round the sight for each, turned
   * with the view (up is ahead, down is behind), fading out over a second.
   */
  private drawImpacts(g: CanvasRenderingContext2D, cam: THREE.PerspectiveCamera, cx: number, cy: number, s: number): void {
    const inv = this._q.copy(cam.quaternion).invert();
    for (let i = this.impacts.length - 1; i >= 0; i--) {
      const im = this.impacts[i];
      const age = this.time - im.t;
      if (age > 1.3) {
        this.impacts.splice(i, 1);
        continue;
      }
      const d = this._v.copy(im.dir).applyQuaternion(inv);
      // Screen angle: 0 = up (ahead), clockwise
      const a = Math.atan2(d.x, -d.z) - Math.PI / 2;
      const r = (64 + (im.heavy ? 8 : 0)) * s + age * 10 * s;
      const half = im.heavy ? 0.45 : 0.34;
      g.save();
      g.globalAlpha *= (1 - age / 1.3) ** 1.5;
      g.strokeStyle = age < 0.06 ? WHITE : RED;
      g.lineWidth = (im.heavy ? 6 : 4) * s;
      g.beginPath();
      g.arc(cx, cy, r, a - half, a + half);
      g.stroke();
      // A chevron at its middle, pointing out to the source
      g.lineWidth = 1.6;
      const px = cx + Math.cos(a) * (r + 8 * s);
      const py = cy + Math.sin(a) * (r + 8 * s);
      g.translate(px, py);
      g.rotate(a);
      g.beginPath();
      g.moveTo(-3 * s, -5 * s);
      g.lineTo(3 * s, 0);
      g.lineTo(-3 * s, 5 * s);
      g.stroke();
      g.restore();
    }
  }

  /** Friendly HUD markers for autonomous House Party wingmen and an inbound Mid-Air Hot-Swap suit pod. */
  private drawHousePartyMarkers(g: CanvasRenderingContext2D, cam: THREE.PerspectiveCamera, m: FlightModel, c: Combat, s: number): void {
    const hp = c.houseParty;
    for (const w of hp.wingmen) {
      if (w.done) continue;
      const p = this.project(w.pos, cam);
      if (!p) continue;
      const dist = w.pos.distanceTo(m.pos);
      const r = 7 * s;
      g.save();
      g.strokeStyle = w.returning ? CYAN_DIM : CYAN;
      g.lineWidth = 1.4;
      g.beginPath();
      g.moveTo(p.x, p.y - r);
      g.lineTo(p.x + r, p.y);
      g.lineTo(p.x, p.y + r);
      g.lineTo(p.x - r, p.y);
      g.closePath();
      g.stroke();
      const dText = dist > 1000 ? `${(dist / 1000).toFixed(1)}k` : `${Math.round(dist)}m`;
      this.text(g, `${w.callsign} · ${dText}`, p.x + r + 5 * s, p.y + 3 * s, 8 * s, CYAN);
      g.restore();
    }

    const swap = hp.hotSwapTelemetry(m.pos);
    if (!swap) return;
    const p = this.project(swap.podPos, cam);
    const pulse = 0.7 + 0.3 * Math.sin(this.time * 16);
    if (p) {
      const r = (swap.inCatchRange ? 22 : 14) * s * pulse;
      g.save();
      g.strokeStyle = swap.inCatchRange ? WHITE : AMBER;
      g.lineWidth = 2;
      g.beginPath();
      g.arc(p.x, p.y, r, 0, Math.PI * 2);
      g.stroke();
      this.text(g, `SUIT POD · ${Math.round(swap.distance)} M`, p.x, p.y - r - 8 * s, 9.5 * s, swap.inCatchRange ? WHITE : AMBER, 'center', JARVIS);
      g.restore();
    }
    const prompt = swap.inCatchRange
      ? `PRESS [P] OR [SPACE] TO HOT-SWAP · ${Math.round(swap.distance)} M`
      : `EMERGENCY CHASSIS INBOUND · ${Math.round(swap.distance)} M · ${swap.timeLeft.toFixed(1)} S`;
    this.text(g, prompt, this.w / 2, this.h / 2 + 134 * s, 10.5 * s, swap.inCatchRange ? WHITE : AMBER, 'center', JARVIS);
  }

  /** Close-Quarters target bracket & contextual prompts (GRAPPLE / THROW / THRUSTER PUNCH). */
  private drawCloseQuartersPrompts(
    g: CanvasRenderingContext2D,
    cam: THREE.PerspectiveCamera,
    _m: FlightModel,
    c: Combat,
    cx: number,
    cy: number,
    s: number,
  ): void {
    const cq = c.closeQuarters;
    const meleeTarget = cq.grabbedTarget ?? cq.availableMeleeTarget;
    if (meleeTarget && meleeTarget.alive) {
      const p = this.project(meleeTarget.pos, cam);
      if (p) {
        const r = 18 * s;
        g.save();
        g.strokeStyle = cq.grabbedTarget ? WHITE : CYAN;
        g.lineWidth = 1.8;
        g.setLineDash([4 * s, 3 * s]);
        g.beginPath();
        g.arc(p.x, p.y, r, 0, Math.PI * 2);
        g.stroke();
        g.setLineDash([]);
        g.restore();
      }
    }

    if (c.down <= 0 && !c.lost) {
      if (cq.grabbedTarget) {
        this.text(g, `[T] THROW TETHERED  ·  ${cq.grabRemaining.toFixed(1)}S`, cx, cy + 54 * s, 9.5 * s, WHITE, 'center', JARVIS);
      } else if (cq.availableMeleeTarget) {
        this.text(g, '[T] GRAPPLE   ·   [H] THRUSTER PUNCH', cx, cy + 54 * s, 9.5 * s, CYAN, 'center', JARVIS);
      }
    }
  }

  /** SPLASH where each kill fell: a burst ring, the stamp rising off it. */
  private drawSplashes(g: CanvasRenderingContext2D, cam: THREE.PerspectiveCamera, s: number): void {
    for (let i = this.splashes.length - 1; i >= 0; i--) {
      const sp = this.splashes[i];
      const age = this.time - sp.t;
      if (age > 1.8) {
        this.splashes.splice(i, 1);
        continue;
      }
      const p = this.project(sp.at, cam);
      if (!p) continue;
      const x = THREE.MathUtils.clamp(p.x, 60 * s, this.w - 60 * s);
      const y = THREE.MathUtils.clamp(p.y, 60 * s, this.h - 60 * s);
      g.save();
      // The burst: a ring thrown out and four shards
      if (age < 0.5) {
        const u = age / 0.5;
        const r = (10 + 46 * Math.sqrt(u)) * s;
        g.save();
        g.globalAlpha *= 1 - u;
        g.strokeStyle = WHITE;
        g.lineWidth = 2 * (1 - u) + 0.6;
        g.beginPath();
        g.arc(x, y, r, 0, Math.PI * 2);
        g.stroke();
        for (let k = 0; k < 4; k++) {
          const a = Math.PI / 4 + (k * Math.PI) / 2;
          g.beginPath();
          g.moveTo(x + Math.cos(a) * r * 0.55, y + Math.sin(a) * r * 0.55);
          g.lineTo(x + Math.cos(a) * r * 1.2, y + Math.sin(a) * r * 1.2);
          g.stroke();
        }
        g.restore();
      }
      const fade = age < 1.2 ? 1 : 1 - (age - 1.2) / 0.6;
      const pop = 1 + 0.5 * Math.exp(-age * 14);
      const rise = 18 * s + age * 14 * s;
      g.globalAlpha *= Math.max(0, fade);
      g.translate(x, y - rise);
      g.scale(pop, pop);
      const name = STREAK_NAME[Math.min(sp.streak, STREAK_NAME.length) - 1];
      this.text(g, name, 0, 0, (13 + Math.min(4, sp.streak - 1) * 1.5) * s, sp.streak > 1 ? AMBER : WHITE, 'center', JARVIS);
      if (sp.kind) this.text(g, sp.kind === 'SHIP' ? 'WARSHIP  DOWN' : sp.kind === 'BOSS' || sp.kind === 'TANK' ? 'SYSTEM  OUT' : `${sp.kind}  DOWN`, 0, 14 * s, 8 * s, CYAN, 'center', JARVIS);
      g.restore();
    }
  }

  /**
   * After a clear, the wave's tally under the banner: kills, repulsor
   * accuracy, armour lost and time, each row sliding in and counting up
   * (ticking as it goes), then holding a few seconds.
   */
  private drawSummary(g: CanvasRenderingContext2D, dt: number, s: number): void {
    const sm = this.summary;
    if (!sm || sm.t === undefined) return;
    const age = this.time - sm.t - 1;
    const LIFE = 7;
    if (age > LIFE) {
      this.summary = null;
      return;
    }
    if (age < 0) return;
    const COUNT = 1.2;
    const k = Math.min(1, age / COUNT);
    const ease = 1 - (1 - k) ** 3;
    if (k < 1) {
      this.tallyTickT -= dt;
      if (this.tallyTickT <= 0) {
        this.tallyTickT = 0.07;
        this.onCue?.('tally');
      }
    } else if (!this.tallyDone) {
      this.tallyDone = true;
      this.onCue?.('tallyDone');
    }
    const acc = sm.shots > 0 ? sm.hits / sm.shots : -1;
    const dur = sm.dur ?? 0;
    const shownDur = dur * ease;
    const rows: [string, string, string][] = [
      ['KILLS', `${Math.round(sm.kills * ease)}`, WHITE],
      ['ACCURACY', acc < 0 ? '—' : `${Math.round(acc * 100 * ease)}%`, acc >= 0.5 ? WHITE : CYAN],
      ['ARMOUR LOST', `${Math.round(sm.lost * ease)}`, sm.lost > 40 ? AMBER : CYAN],
      ['TIME', `${Math.floor(shownDur / 60)}:${`${Math.floor(shownDur % 60)}`.padStart(2, '0')}`, CYAN],
    ];
    if (sm.rd) rows.push(['R&D EARNED', `+${Math.round(sm.rd * ease)}`, AMBER]);
    const W = 280 * s;
    const H = (14 + 30 * Math.ceil(rows.length / 2)) * s;
    const x0 = this.w / 2 - W / 2;
    const y0 = this.h * 0.27 + 46 * s;
    const out = age > LIFE - 0.5 ? (age - (LIFE - 0.5)) / 0.5 : 0;
    g.save();
    g.globalAlpha *= (1 - out) * Math.min(1, age / 0.2);
    this.glass(g, x0, y0, W, H, s);
    for (let i = 0; i < rows.length; i++) {
      const [label, value, color] = rows[i];
      const r = THREE.MathUtils.clamp((age - i * 0.1) / 0.25, 0, 1);
      if (r <= 0) continue;
      const col = i % 2;
      const row = Math.floor(i / 2);
      const x = x0 + 16 * s + col * (W / 2);
      const y = y0 + 22 * s + row * 30 * s;
      g.save();
      g.globalAlpha *= r;
      g.translate((1 - r) ** 2 * -16 * s, 0);
      this.text(g, label, x, y - 7 * s, 7.5 * s, CYAN_LABEL, 'left', JARVIS, W / 2 - 24 * s);
      this.text(g, value, x, y + 8 * s, 14 * s, color, 'left', MONO, W / 2 - 24 * s);
      g.restore();
    }
    g.restore();
  }

  /** R&D awards, stacked neatly above the arsenal panel: each rises in, holds, and fades. */
  private drawAwards(g: CanvasRenderingContext2D, s: number): void {
    const LIFE = 2.2;
    while (this.awards.length && this.time - this.awards[0].t > LIFE) this.awards.shift();
    const x = this.w - 22 * s;
    let y = this.h - 216 * s - this.bottomInset;
    for (let i = this.awards.length - 1; i >= 0; i--) {
      const a = this.awards[i];
      const age = this.time - a.t;
      const k = Math.min(1, age / 0.2);
      const out = age > LIFE - 0.5 ? (age - (LIFE - 0.5)) / 0.5 : 0;
      g.save();
      g.globalAlpha *= k * (1 - out);
      const dy = (1 - k) * 6 * s;
      this.text(g, `+${a.pts} R&D`, x, y + dy, 10.5 * s, AMBER, 'right', MONO, 62 * s);
      if (a.why) this.text(g, a.why, x - 68 * s, y + dy, 7.5 * s, CYAN_LABEL, 'right', JARVIS);
      g.restore();
      y -= 17 * s;
    }
  }

  /** A banner across the upper third: rules drawn out from the middle, the title tracking in. */
  private drawBanner(g: CanvasRenderingContext2D, s: number): void {
    const b = this.banner;
    if (!b) return;
    const life = b.minor ? 1.6 : 3;
    const age = this.time - b.t;
    if (age > life) {
      this.banner = null;
      return;
    }
    const cx = this.w / 2;
    const cy = this.h * (b.minor ? 0.24 : 0.27);
    const open = 1 - (1 - Math.min(1, age / 0.35)) ** 3;
    const out = age > life - 0.4 ? (age - (life - 0.4)) / 0.4 : 0;
    const size = (b.minor ? 14 : 24) * s;
    // (as wide as the title and its tracking at the text size set, so neither line runs past the rules)
    g.font = `400 ${size * this.textScale}px ${JARVIS}`;
    const titleW = g.measureText(b.title).width + b.title.length * size * this.textScale * 0.3;
    g.font = `400 ${size * 0.34 * this.textScale}px ${JARVIS}`;
    const subW = g.measureText(b.sub).width + b.sub.length * size * 0.12 * this.textScale;
    const vs = size * this.textScale;
    const half = Math.min(this.w / 2 - 12 * s, Math.max((b.minor ? 110 : 190) * s, Math.max(titleW, subW) / 2 + 18 * s));
    g.save();
    g.globalAlpha *= 1 - out;
    // Rules, out from the centre (they close back in on the way out)
    const reach = half * open * (1 - out * 0.6);
    g.strokeStyle = b.color;
    g.lineWidth = 1.2;
    for (const dy of [-vs * 0.95, vs * 1.25]) {
      g.beginPath();
      g.moveTo(cx - reach, cy + dy);
      g.lineTo(cx + reach, cy + dy);
      g.stroke();
    }
    // End caps
    g.fillStyle = b.color;
    for (const sx of [-1, 1]) {
      g.fillRect(cx + sx * reach - 1.5 * s, cy - vs * 0.95 - 3 * s, 3 * s, 6 * s);
    }
    // The title tracks in, flickering on
    if (age > 0.12) {
      const t = Math.min(1, (age - 0.12) / 0.4);
      if (t > 0.6 || flick(this.time, 9) > 0.35) {
        g.fillStyle = 'rgba(2, 14, 24, 0.4)';
        g.fillRect(cx - reach, cy - vs * 0.95, reach * 2, vs * 2.2);
        // (the spacing trails the last letter too: shift by half of it to stay centred)
        const track = (0.35 + (1 - t) * 0.6) * size * 0.3;
        g.letterSpacing = `${track}px`;
        this.text(g, b.title, cx + track / 2, cy + vs * 0.05, size, b.minor ? WHITE : b.color, 'center', JARVIS);
        g.letterSpacing = `${size * 0.12}px`;
        this.text(g, b.sub, cx + size * 0.06, cy + vs * 0.85, size * 0.34, CYAN, 'center', JARVIS);
        g.letterSpacing = '0px';
      }
    }
    g.restore();
  }

  /** The dreadnought, while it's up: its core under the heading tape, the shield over it, and a pip per engine. */
  private drawBoss(g: CanvasRenderingContext2D, c: Combat, s: number): void {
    const b = c.boss;
    if (!b || b.falling) return;
    // (centred, and narrowed if it would run into the radar's column)
    const W = Math.max(160 * s, Math.min(300 * s, 2 * (this.rightColumn(s).left - 24 * s - this.w / 2)));
    const x0 = this.w / 2 - W / 2;
    const y = (this.bottomInset > 0 ? 150 : 104) * s;
    const hp = b.core.hp / b.core.maxHp;
    g.save();
    this.glass(g, x0 - 10 * s, y - 16 * s, W + 20 * s, 38 * s, s);
    this.text(g, 'DREADNOUGHT', x0, y - 6 * s, 8 * s, RED, 'left', JARVIS, W / 2 - 6 * s);
    const shield = b.shielded;
    this.text(g, shield ? 'CORE SHIELDED' : 'CORE OPEN', x0 + W, y - 6 * s, 8 * s, shield ? (b.shieldFlash > 0.3 ? WHITE : AMBER) : CYAN, 'right', JARVIS, W / 2 - 6 * s);
    // Bars drawn crisp, like the thrust meter and the minimap: no dark shadow halo round them
    this.meterBar(g, x0, y + 3 * s, W, 4 * s, hp, shield ? AMBER : RED, 'rgba(255,255,255,0.14)');
    // Engines: she falls with the last of them
    const n = b.enginesUp;
    this.crisp(g, () => {
      for (let i = 0; i < 4; i++) {
        g.fillStyle = i < n ? RED : 'rgba(255,255,255,0.16)';
        g.fillRect(x0 + i * 12 * s, y + 12 * s, 9 * s, 3 * s);
      }
    });
    this.text(g, 'ENGINES', x0 + 54 * s, y + 14 * s, 7 * s, CYAN_LABEL, 'left', JARVIS, 80 * s);
    if (b.shelling && Math.sin(this.time * 10) > 0) this.text(g, 'CANNON ON THE HOUSE', x0 + W, y + 14 * s, 7 * s, AMBER, 'right', JARVIS, W - 144 * s);
    g.restore();
  }

  /** The siege tank, while it fights (and no dreadnought has the spot): its hull, where to hit it, a pip per track. */
  private drawTank(g: CanvasRenderingContext2D, c: Combat, s: number): void {
    const k = c.tank;
    if (!k || k.dead || (c.boss && !c.boss.falling)) return;
    const W = Math.max(160 * s, Math.min(300 * s, 2 * (this.rightColumn(s).left - 24 * s - this.w / 2)));
    const x0 = this.w / 2 - W / 2;
    const y = (this.bottomInset > 0 ? 150 : 104) * s;
    const hp = k.hull.hp / k.hull.maxHp;
    g.save();
    this.glass(g, x0 - 10 * s, y - 16 * s, W + 20 * s, 38 * s, s);
    this.text(g, 'SIEGE TANK', x0, y - 6 * s, 8 * s, RED, 'left', JARVIS, W / 2 - 6 * s);
    const [state, tone] = k.smoked
      ? ['SMOKE · NO LOCK', AMBER]
      : k.deflectT > 0
        ? ['DEFLECTED', WHITE]
        : k.armoured
          ? ['HIT TOP OR REAR', AMBER]
          : ['ENGINE OUT', CYAN];
    this.text(g, state, x0 + W, y - 6 * s, 8 * s, tone, 'right', JARVIS, W / 2 - 6 * s);
    this.meterBar(g, x0, y + 3 * s, W, 4 * s, hp, k.armoured ? AMBER : RED, 'rgba(255,255,255,0.14)');
    const n = k.tracksUp;
    this.crisp(g, () => {
      for (let i = 0; i < 2; i++) {
        g.fillStyle = i < n ? RED : 'rgba(255,255,255,0.16)';
        g.fillRect(x0 + i * 12 * s, y + 12 * s, 9 * s, 3 * s);
      }
    });
    this.text(g, 'TRACKS', x0 + 30 * s, y + 14 * s, 7 * s, CYAN_LABEL, 'left', JARVIS, 80 * s);
    if (k.shelling && Math.sin(this.time * 10) > 0) this.text(g, 'GUN ON THE HOUSE', x0 + W, y + 14 * s, 7 * s, AMBER, 'right', JARVIS, W - 120 * s);
    g.restore();
  }

  /** The suit is lost: the run's tally, then the redeploy prompt. */
  private drawLost(g: CanvasRenderingContext2D, c: Combat, cx: number, cy: number, s: number): void {
    g.save();
    g.globalAlpha = this.alpha * Math.min(1, c.lostT / 0.6);
    this.text(g, c.lostWhy === 'house' ? 'HOUSE LOST' : 'SUIT LOST', cx, cy - 70 * s, 26 * s, RED, 'center', JARVIS);
    if (c.lostWhy === 'house') this.text(g, 'JARVIS OFFLINE  ·  NO UPLINK', cx, cy - 96 * s, 9 * s, AMBER, 'center', JARVIS);
    this.text(g, `WAVE ${Math.max(1, c.wave + 1)}  ·  KILLS ${c.kills}`, cx, cy - 38 * s, 13 * s, WHITE, 'center');
    if (c.redeployReady) {
      g.globalAlpha *= 0.55 + 0.45 * Math.sin(this.time * 3);
      this.text(g, `${this.waveKey} — REDEPLOY`, cx, cy + 46 * s, 11 * s, AMBER, 'center', JARVIS);
    }
    g.restore();
  }

  /**
   * A line of HUD text (at the text size set). `maxW`: the room it has on a
   * panel or plate; a line that would run past it is set smaller to fit, so
   * it never crosses the border (the wide face, a long value, a big text size).
   */
  private measureWidth(g: CanvasRenderingContext2D, fontSpec: string, str: string): number {
    if (this.textScale !== this.widthCacheScale) {
      this.widthCache.clear();
      this.widthCacheScale = this.textScale;
    }
    const key = `${fontSpec}\0${str}`;
    let w = this.widthCache.get(key);
    if (w === undefined) {
      w = g.measureText(str).width;
      if (this.widthCache.size > 512) this.widthCache.clear();
      this.widthCache.set(key, w);
    }
    return w;
  }

  private text(g: CanvasRenderingContext2D, str: string, x: number, y: number, size: number, color: string, align: CanvasTextAlign = 'left', font = MONO, maxW?: number): void {
    size *= this.textScale;
    const weight = font === JARVIS ? 400 : 500;
    let fontSpec = `${weight} ${size}px ${font}`;
    g.font = fontSpec;
    if (maxW !== undefined && maxW > 0) {
      const w = this.measureWidth(g, fontSpec, str);
      if (w > maxW) {
        fontSpec = `${weight} ${(size * maxW) / w}px ${font}`;
        g.font = fontSpec;
      }
    }
    g.fillStyle = color;
    g.textAlign = align;
    g.textBaseline = 'middle';
    // Fast dark outline halo replaces per-call Skia shadowBlur (heavier into sun glare)
    if (this.shadow) {
      const gl = this.glareAt(x, y);
      g.strokeStyle = gl > 0.05 ? `rgba(0, 8, 16, ${Math.min(0.95, 0.72 + 0.23 * gl)})` : 'rgba(0, 10, 20, 0.68)';
      g.lineWidth = Math.max(1.5, size * (0.18 + 0.14 * gl));
      g.lineJoin = 'round';
      g.strokeText(str, x, y);
    }
    g.fillText(str, x, y);
  }

  /** How hard the sun glares at a point on screen (0–1). */
  private glareAt(x: number, y: number): number {
    if (this.sun.z < 0.02) return 0;
    const px = x + this.glareOx;
    const py = y + this.glareOy;
    const R = 0.42 * Math.max(this.w, this.h);
    const k = Math.max(0, 1 - Math.hypot(px - this.sun.x, py - this.sun.y) / R);
    return Math.min(1, this.sun.z) * k * k;
  }

  /** The helmet's visor polarising toward the sun: a soft dark bloom where it sits. */
  private drawVisorTint(g: CanvasRenderingContext2D): void {
    const vis = Math.min(1, this.sun.z);
    if (vis < 0.02) return;
    const R = 0.42 * Math.max(this.w, this.h);
    const grad = g.createRadialGradient(this.sun.x, this.sun.y, 0, this.sun.x, this.sun.y, R);
    grad.addColorStop(0, `rgba(4, 14, 24, ${0.34 * vis})`);
    grad.addColorStop(0.5, `rgba(4, 14, 24, ${0.14 * vis})`);
    grad.addColorStop(1, 'rgba(4, 14, 24, 0)');
    g.save();
    g.shadowBlur = 0;
    g.fillStyle = grad;
    g.fillRect(0, 0, this.w, this.h);
    g.restore();
  }

  /**
   * Speed: faint streaks running out from where the suit is headed, coming
   * in past Mach 0.75 and full by Mach 1.2 (boosted in THRUST / 400% OVERCHARGE).
   */
  private drawStreaks(
    g: CanvasRenderingContext2D,
    cam: THREE.PerspectiveCamera,
    m: FlightModel,
    helmet: boolean,
    s: number,
    mode: ReactorMode = 'BALANCED',
    overcharge = false,
  ): void {
    if (m.grounded || m.speed < 4) return;
    const thrustMode = mode === 'THRUST' || overcharge;
    const modeScale = overcharge ? 1.55 : mode === 'THRUST' ? 1.45 : mode === 'SHIELDS' ? 0.72 : 1;
    const fallStreaks = m.freefall * THREE.MathUtils.smoothstep(-m.vel.y, 20, 95) * (helmet ? 0.65 : 0.45);
    const k = Math.max(
      fallStreaks,
      Math.min(1.45, THREE.MathUtils.smoothstep(m.mach, thrustMode ? 0.52 : 0.75, 1.2) * (helmet ? 1 : 0.75) * modeScale),
    );
    if (k < 0.01) return;
    const fp = this.project(this._v.copy(m.pos).addScaledVector(m.vel, 200 / m.speed), cam);
    const ox = fp ? THREE.MathUtils.clamp(fp.x, this.w * 0.2, this.w * 0.8) : this.w / 2;
    const oy = fp ? THREE.MathUtils.clamp(fp.y, this.h * 0.2, this.h * 0.8) : this.h / 2;
    const diag = Math.hypot(this.w, this.h);
    const pace = 0.5 + 1.2 * k;
    g.save();
    g.shadowBlur = 0;
    g.lineWidth = thrustMode ? 1.35 : 1;
    for (const st of STREAKS) {
      const u = (st.p + this.time * pace * st.v) % 1;
      const r = diag * (0.3 + 0.38 * u);
      const len = (24 + 110 * u) * s * k;
      const a = Math.min(0.48, 0.3 * k * Math.sin(Math.PI * u));
      const c = Math.cos(st.a);
      const sn = Math.sin(st.a);
      g.strokeStyle = overcharge
        ? `rgba(235, 252, 255, ${a})`
        : mode === 'THRUST'
          ? `rgba(175, 245, 255, ${a})`
          : `rgba(225, 248, 255, ${a})`;
      g.beginPath();
      g.moveTo(ox + c * r, oy + sn * r);
      g.lineTo(ox + c * (r + len), oy + sn * (r + len));
      g.stroke();
    }
    g.restore();
  }

  private updateSway(dt: number, cam: THREE.Camera, m: FlightModel, helmet: boolean, s: number): void {
    // The view's turn rate this frame (rad/s, camera axes)
    const q = this._q.copy(this.lastQ).invert().multiply(cam.quaternion);
    this.lastQ.copy(cam.quaternion);
    let goalX = 0;
    let goalY = 0;
    if (helmet && dt > 1e-4) {
      const k = 2 / dt;
      const yawRate = THREE.MathUtils.clamp(q.y * k, -3, 3);
      const pitchRate = THREE.MathUtils.clamp(q.x * k, -3, 3);
      // Panels lag the turn, and sink as the g piles on
      goalX = yawRate * 9 * s;
      goalY = pitchRate * 9 * s + THREE.MathUtils.clamp(m.gLoad - 1, 0, 9) * 2.2 * s;
    }
    const w = 9;
    const h = Math.min(dt, 0.05);
    this.swayVel.x += (w * w * (goalX - this.sway.x) - 2 * 0.6 * w * this.swayVel.x) * h;
    this.swayVel.y += (w * w * (goalY - this.sway.y) - 2 * 0.6 * w * this.swayVel.y) * h;
    this.sway.addScaledVector(this.swayVel, h);
    this.sway.clampLength(0, 26 * s);
  }

  /**
   * Diegetic Helmet-Cam Visor FX (Pillar 6A):
   *  1. High-altitude frost creep (crystalline veins + frosty corner vignette as icing builds).
   *  2. Water droplets & wind-driven sea-spray streaks on the faceplate after skimming / splash-diving.
   *  3. Subtle glass micro-fractures near the visor rim below 35% armour.
   */
  private drawDiegeticVisorFx(
    g: CanvasRenderingContext2D,
    dt: number,
    m: FlightModel,
    combat: Combat,
    ground: GroundProbe,
    s: number,
  ): void {
    // 1. Update visor surface wetness (immersion, wetness, or low fast water skim)
    const clearance = m.pos.y - m.hipHeight() - this.frameSurface;
    const skimming = ground.isWater(m.pos.x, m.pos.z) && clearance < 14 && m.speed > 18;
    const wetGoal = Math.min(1, Math.max(m.wetness, m.immersion > 0 ? 1 : 0, skimming ? 0.65 : 0));
    const wetRate = wetGoal > this.visorWet ? 6.0 : 0.22 + Math.min(0.6, m.speed / 280);
    this.visorWet += (wetGoal - this.visorWet) * (1 - Math.exp(-dt * wetRate));

    // 2. Update visor frost creep (starts creeping 450 m below icing altitude, full at icing = 1)
    const preFrost = THREE.MathUtils.smoothstep(m.pos.y, m.icingAlt - 450, m.icingAlt + 200) * 0.28;
    const frostGoal = Math.min(1, Math.max(preFrost, m.icing));
    this.visorFrost += (frostGoal - this.visorFrost) * (1 - Math.exp(-dt * (frostGoal > this.visorFrost ? 1.8 : 1.1)));

    g.save();
    g.shadowBlur = 0;

    // ── Water Droplets & Radial Wind Streaks ──
    if (this.visorWet > 0.03) {
      const cx = this.w / 2;
      const cy = this.h / 2;
      const airPush = THREE.MathUtils.clamp(m.speed / 120, 0, 2.2);
      const a = Math.min(0.75, this.visorWet * 0.72);
      for (const d of VISOR_DROPS) {
        const drift = ((this.time * (0.14 + 0.45 * airPush) * d.speed + d.phase) % 1);
        const bx = d.x * this.w;
        const by = d.y * this.h;
        // Streak radially away from centre at speed, or drip downward in hover
        const vx = bx - cx;
        const vy = by - cy;
        const vLen = Math.max(1, Math.hypot(vx, vy));
        const dx = (vx / vLen) * airPush * 34 * s;
        const dy = ((vy / vLen) * airPush * 34 + (1 - Math.min(1, airPush)) * 22) * s;
        const px = bx + dx * drift;
        const py = by + dy * drift;
        const streakLen = (4 + 26 * airPush) * s * this.visorWet;
        const fade = Math.sin(Math.PI * drift) * a;
        if (fade < 0.02) continue;

        g.strokeStyle = `rgba(210, 242, 255, ${fade * 0.55})`;
        g.lineWidth = Math.max(1, d.r * 0.42 * s);
        g.beginPath();
        g.moveTo(px, py);
        g.lineTo(px - (dx / Math.max(1, Math.hypot(dx, dy))) * streakLen, py - (dy / Math.max(1, Math.hypot(dx, dy))) * streakLen);
        g.stroke();

        // Droplet head highlight
        g.fillStyle = `rgba(230, 248, 255, ${fade * 0.72})`;
        g.beginPath();
        g.arc(px, py, d.r * 0.55 * s, 0, Math.PI * 2);
        g.fill();
      }
    }

    // ── High-Altitude Frost Creep ──
    if (this.visorFrost > 0.03) {
      const f = this.visorFrost;
      const R = Math.max(this.w, this.h) * 0.72;
      const grad = g.createRadialGradient(this.w / 2, this.h / 2, R * (0.72 - 0.25 * f), this.w / 2, this.h / 2, R);
      grad.addColorStop(0, 'rgba(190, 232, 255, 0)');
      grad.addColorStop(0.65, `rgba(195, 236, 255, ${0.14 * f})`);
      grad.addColorStop(1, `rgba(225, 246, 255, ${0.44 * f})`);
      g.fillStyle = grad;
      g.fillRect(0, 0, this.w, this.h);

      // Crystalline frost tendrils branching inward from all four visor corners
      g.strokeStyle = `rgba(220, 246, 255, ${0.52 * f})`;
      g.lineWidth = 1.1 * s;
      const diag = Math.hypot(this.w, this.h);
      for (const anc of FROST_ANCHORS) {
        const ox = anc.cx * this.w;
        const oy = anc.cy * this.h;
        const len = anc.len * diag * f;
        const ex = ox + Math.cos(anc.angle) * len;
        const ey = oy + Math.sin(anc.angle) * len;
        g.beginPath();
        g.moveTo(ox, oy);
        g.lineTo(ex, ey);
        // Secondary crystalline spurs
        for (const frac of [0.38, 0.68]) {
          const sx = ox + (ex - ox) * frac;
          const sy = oy + (ey - oy) * frac;
          const spur = len * 0.24 * (1 - frac * 0.4);
          g.moveTo(sx, sy);
          g.lineTo(sx + Math.cos(anc.angle + 0.52) * spur, sy + Math.sin(anc.angle + 0.52) * spur);
          g.moveTo(sx, sy);
          g.lineTo(sx + Math.cos(anc.angle - 0.52) * spur, sy + Math.sin(anc.angle - 0.52) * spur);
        }
        g.stroke();
      }
      if (m.icing > 0.05) {
        this.text(g, `EXTERIOR ICE · ${Math.round(m.icing * 100)}%`, this.w / 2, this.h * 0.14, 9.5 * s, WHITE, 'center', JARVIS);
      }
    }

    // ── Critical Armour Visor Micro-Fractures (< 35% armour) ──
    if (combat.armor < 0.35 && !combat.lost) {
      const dmg = THREE.MathUtils.clamp((0.35 - combat.armor) / 0.35, 0, 1);
      g.strokeStyle = `rgba(215, 240, 255, ${0.18 + 0.45 * dmg})`;
      g.lineWidth = 1.0 * s;
      // Top-right & bottom-left hairline glass spiderweb cracks near visor rim
      const cracks: ReadonlyArray<ReadonlyArray<[number, number]>> = [
        [
          [0.98, 0.14],
          [0.92, 0.17],
          [0.88, 0.22],
          [0.85, 0.24],
        ],
        [
          [0.92, 0.17],
          [0.89, 0.13],
          [0.84, 0.11],
        ],
        [
          [0.03, 0.84],
          [0.08, 0.79],
          [0.13, 0.77],
        ],
        [
          [0.08, 0.79],
          [0.11, 0.85],
          [0.16, 0.88],
        ],
      ];
      for (let c = 0; c < cracks.length; c++) {
        if (c >= 2 && dmg < 0.45) continue;
        const pts = cracks[c];
        g.beginPath();
        g.moveTo(pts[0][0] * this.w, pts[0][1] * this.h);
        for (let i = 1; i < pts.length; i++) {
          const k = Math.min(1, dmg * 1.4);
          const x = THREE.MathUtils.lerp(pts[0][0], pts[i][0], k) * this.w;
          const y = THREE.MathUtils.lerp(pts[0][1], pts[i][1], k) * this.h;
          g.lineTo(x, y);
        }
        g.stroke();
      }
    }

    g.restore();
  }

  private drawVisor(
    g: CanvasRenderingContext2D,
    s: number,
    warmachine = false,
    armor = 1,
    mode: ReactorMode = 'BALANCED',
    overcharge = false,
    modePulse = 0,
  ): void {
    // Helmet frame: the curved edges of the visor and a scan line
    const modeCol = this.modeColor(mode, overcharge);
    g.save();
    g.strokeStyle = modePulse > 0.05 || overcharge ? modeCol : CYAN_FAINT;
    if (modePulse > 0.05 || overcharge) {
      g.globalAlpha *= Math.min(0.65, 0.18 + modePulse * 0.45 + (overcharge ? 0.18 : 0));
    }
    g.lineWidth = modePulse > 0.1 ? 1.6 : 1;
    const r = Math.max(this.w, this.h) * 0.62;
    g.beginPath();
    g.arc(this.w / 2, this.h / 2, r, Math.PI * 0.82, Math.PI * 1.18);
    g.stroke();
    g.beginPath();
    g.arc(this.w / 2, this.h / 2, r, -Math.PI * 0.18, Math.PI * 0.18);
    g.stroke();
    g.restore();
    // Brackets at the projection's corners, the edge of what JARVIS can draw on
    const mx = this.w * 0.06;
    const my = this.h * 0.08;
    const k = 18 * s;
    g.save();
    g.strokeStyle = mode !== 'BALANCED' || overcharge || modePulse > 0.05 ? modeCol : CYAN_DIM;
    if (mode !== 'BALANCED' && !overcharge && modePulse <= 0.05) g.globalAlpha *= 0.65;
    for (const [x, y, dx, dy] of [
      [mx, my, 1, 1],
      [this.w - mx, my, -1, 1],
      [mx, this.h - my, 1, -1],
      [this.w - mx, this.h - my, -1, -1],
    ]) {
      g.beginPath();
      g.moveTo(x, y + dy * k);
      g.lineTo(x, y);
      g.lineTo(x + dx * k, y);
      g.stroke();
    }
    g.restore();
    const damaged = armor < 0.35;
    const statusLabel = damaged
      ? 'VISOR INTEGRITY COMPROMISED'
      : warmachine
        ? 'WM MK II  ·  HUD ONLINE'
        : 'MK III  ·  HUD ONLINE';
    this.text(g, statusLabel, mx + 4 * s, my + k + 10 * s, 7.5 * s, damaged ? RED : warmachine ? AMBER : CYAN_DIM, 'left', JARVIS);
    const y = ((this.time * 0.12) % 1) * this.h;
    g.fillStyle = 'rgba(126,232,255,0.03)';
    g.fillRect(0, y, this.w, 2 * s);
  }

  /**
   * The suit as JARVIS draws it in the corner of the visor: its own panel
   * wireframe (the assembly's diagnostic scan), lit by the armour state,
   * a scan band sweeping it head to toe, each thruster glowing with its
   * output.
   */
  private drawSuitDiagram(g: CanvasRenderingContext2D, m: FlightModel, c: Combat, s: number): void {
    const wf = this.wireframe;
    if (!wf) return;
    const H = 144 * s;
    const k = H / wf.height;
    const W = wf.width * k;
    const cx = 74 * s;
    // Above the reactor card, which stacks on the status card
    const statusTop = this.h - 142 * s - this.bottomInset - 122 * s;
    const top = Math.max(150 * s, statusTop - H - 36 * s);
    const left = cx - W / 2;
    const armor = c.armor;
    const rgb = armor < 0.3 ? '255, 70, 60' : armor < 0.6 ? '255, 184, 77' : '126, 232, 255';
    g.save();
    g.shadowBlur = 0;
    g.drawImage(wf.canvas(rgb, 0.22), left, top, W, H);
    // The scan band: a slice of the bright copy, sweeping down and pausing
    const sweep = (this.time * 0.4) % 1.5;
    if (sweep < 1) {
      const band = wf.height * 0.07;
      const sy = sweep * (wf.height + band) - band;
      const y0 = Math.max(0, sy);
      const y1 = Math.min(wf.height, sy + band);
      if (y1 > y0) g.drawImage(wf.canvas(rgb, 0.6), 0, y0, wf.width, y1 - y0, left, top + y0 * k, W, (y1 - y0) * k);
    }
    // Thrusters: palms and boots, brightening with their output
    const j = this.jets;
    const R = c.reactor;
    const mode = R.mode;
    const oc = R.overchargeActive;
    const pulse = Math.max(this.modePulse, R.modePulse, R.overchargePulse);
    const modeCol = this.modeColor(mode, oc);
    const pt = (p: { x: number; y: number }) => ({ x: left + p.x * k, y: top + p.y * k });
    const palmL = pt(wf.pips.palmL);
    const palmR = pt(wf.pips.palmR);
    const bootL = pt(wf.pips.bootL);
    const bootR = pt(wf.pips.bootR);
    const midX = left + W / 2;
    const chestY = top + H * 0.28;
    const torsoY = top + H * 0.34;

    // Active subsystem highlights driven by reactor power mode / 400% overcharge
    const ringPulse = 0.65 + 0.35 * Math.sin(this.time * 9);
    if (mode === 'THRUST' || oc) {
      g.strokeStyle = oc ? WHITE : CYAN;
      g.lineWidth = (1.3 + pulse * 0.8) * s;
      for (const p of [palmL, palmR, bootL, bootR]) {
        g.beginPath();
        g.arc(p.x, p.y, (5.5 + pulse * 3.5) * s, 0, Math.PI * 2);
        g.stroke();
        // Downward thrust vector flare
        g.beginPath();
        g.moveTo(p.x, p.y + 4.5 * s);
        g.lineTo(p.x, p.y + (9 + 3 * ringPulse) * s);
        g.stroke();
      }
    }
    if (mode === 'WEAPONS' || oc) {
      const wCol = oc ? WHITE : RED;
      const wAccent = oc ? WHITE : AMBER;
      g.strokeStyle = wCol;
      g.lineWidth = (1.5 + pulse * 0.8) * s;
      // Chest Arc Reactor & Unibeam aperture
      g.beginPath();
      g.arc(midX, chestY, (5.2 + pulse * 2.5) * s, 0, Math.PI * 2);
      g.stroke();
      g.fillStyle = oc ? 'rgba(235, 250, 255, 0.35)' : 'rgba(255, 70, 60, 0.25)';
      g.fill();
      // Gauntlet weapon rails (forearms to repulsor palms)
      g.strokeStyle = wAccent;
      for (const [palm, sx] of [
        [palmL, -1],
        [palmR, 1],
      ] as const) {
        g.beginPath();
        g.arc(palm.x, palm.y, (4.8 + pulse * 2.5) * s, 0, Math.PI * 2);
        g.stroke();
        g.beginPath();
        g.moveTo(palm.x, palm.y);
        g.lineTo(midX + sx * W * 0.25, top + H * 0.31);
        g.stroke();
      }
    }
    if (mode === 'SHIELDS' || oc) {
      const sCol = oc ? WHITE : AMBER;
      const rx = W * 0.22;
      const ry = H * 0.145;
      g.save();
      g.globalAlpha *= 0.7 + 0.3 * ringPulse;
      g.strokeStyle = sCol;
      g.lineWidth = (1.5 + pulse * 0.8) * s;
      // Octagonal reinforced torso armour shell
      g.beginPath();
      g.moveTo(midX - rx * 0.65, torsoY - ry);
      g.lineTo(midX + rx * 0.65, torsoY - ry);
      g.lineTo(midX + rx, torsoY - ry * 0.35);
      g.lineTo(midX + rx * 0.85, torsoY + ry * 0.65);
      g.lineTo(midX + rx * 0.45, torsoY + ry);
      g.lineTo(midX - rx * 0.45, torsoY + ry);
      g.lineTo(midX - rx * 0.85, torsoY + ry * 0.65);
      g.lineTo(midX - rx, torsoY - ry * 0.35);
      g.closePath();
      g.fillStyle = oc ? 'rgba(235, 250, 255, 0.12)' : 'rgba(255, 184, 77, 0.14)';
      g.fill();
      g.stroke();
      g.restore();
    }

    const pip = (p: { x: number; y: number }, out: number) => {
      const t = THREE.MathUtils.clamp(out, 0, 1);
      const hot = mode === 'THRUST' || oc;
      g.fillStyle = t > 0.75 || (hot && t > 0.2) ? WHITE : t > 0.05 ? CYAN : hot ? CYAN_DIM : CYAN_FAINT;
      g.beginPath();
      g.arc(left + p.x * k, top + p.y * k, (1.6 + 2.6 * t + (hot ? 0.6 : 0)) * s, 0, Math.PI * 2);
      g.fill();
    };
    pip(wf.pips.palmL, j?.palmL ?? 0);
    pip(wf.pips.palmR, j?.palmR ?? 0);
    pip(wf.pips.bootL, j?.bootL ?? 0);
    pip(wf.pips.bootR, j?.bootR ?? 0);
    g.restore();
    const falling = m.freefall > 0.35 && !m.grounded;
    this.text(
      g,
      m.grounded ? 'SUIT · STANDING' : falling ? 'SUIT · FREE FALL' : 'SUIT · THRUSTERS',
      cx,
      top + H + 11 * s,
      7 * s,
      falling ? AMBER : CYAN_DIM,
      'center',
      JARVIS,
    );
    this.text(g, oc ? '400% OVERCHARGE' : `MODE · ${mode}`, cx, top + H + 22 * s, 7.5 * s, modeCol, 'center', JARVIS);
  }

  private drawReticle(g: CanvasRenderingContext2D, cx: number, cy: number, s: number, c: Combat): void {
    this.crisp(g, () => {
      const R = c.reactor;
      const mode = R.mode;
      const oc = R.overchargeActive;
      const pulse = Math.max(this.modePulse, R.modePulse, R.overchargePulse);
      const modeCol = this.modeColor(mode, oc);
      const r = 15 * s;
      // A shot kicks the ticks out
      const kick = this.recoil * this.recoil * 6 * s;

      // Mode switch expanding wave ring
      if (pulse > 0.01) {
        g.save();
        g.globalAlpha *= pulse * 0.85;
        g.strokeStyle = oc ? WHITE : this.modePulseColor;
        g.lineWidth = (1.4 + pulse) * s;
        g.beginPath();
        g.arc(cx, cy, r + (1 - pulse) * 26 * s, 0, Math.PI * 2);
        g.stroke();
        g.restore();
      }

      // Inner crosshair circle & cardinal ticks
      g.strokeStyle = oc ? WHITE : mode === 'WEAPONS' ? AMBER : CYAN;
      g.lineWidth = oc ? 1.5 : 1.2;
      g.beginPath();
      g.arc(cx, cy, r, 0, Math.PI * 2);
      g.stroke();
      g.strokeStyle = oc ? WHITE : mode === 'WEAPONS' ? RED : mode === 'SHIELDS' ? AMBER : CYAN;
      for (let i = 0; i < 4; i++) {
        const a = (i * Math.PI) / 2;
        const inner = (mode === 'WEAPONS' ? 2 : 3) * s;
        const outer = (mode === 'THRUST' ? 12 : 10) * s;
        g.beginPath();
        g.moveTo(cx + Math.cos(a) * (r + inner + kick), cy + Math.sin(a) * (r + inner + kick));
        g.lineTo(cx + Math.cos(a) * (r + outer + kick), cy + Math.sin(a) * (r + outer + kick));
        g.stroke();
      }

      // Per-mode reticle signature
      if (mode === 'THRUST' || oc) {
        // Swept speed chevrons flanking left & right
        g.strokeStyle = oc ? WHITE : CYAN;
        g.lineWidth = 1.4;
        for (const sx of [-1, 1]) {
          for (const layer of [0, 1]) {
            const ox = cx + sx * (r + (13 + layer * 6) * s + kick * 0.5);
            const h = (8 - layer * 2) * s;
            const back = sx * 5 * s;
            g.beginPath();
            g.moveTo(ox + back, cy - h);
            g.lineTo(ox, cy);
            g.lineTo(ox + back, cy + h);
            g.stroke();
          }
        }
      }
      if (mode === 'WEAPONS' || oc) {
        // Amber/red diagonal charging ticks + tighter precision pip
        const chargePull = (1 - Math.min(1, R.modePulse)) * 2 * s;
        g.strokeStyle = oc ? WHITE : RED;
        g.lineWidth = 1.4;
        for (let i = 0; i < 4; i++) {
          const a = Math.PI / 4 + (i * Math.PI) / 2;
          g.beginPath();
          g.moveTo(cx + Math.cos(a) * (r - 2 * s + chargePull), cy + Math.sin(a) * (r - 2 * s + chargePull));
          g.lineTo(cx + Math.cos(a) * (r + 9 * s + kick * 0.5), cy + Math.sin(a) * (r + 9 * s + kick * 0.5));
          g.stroke();
        }
        g.strokeStyle = oc ? WHITE : AMBER;
        g.lineWidth = 1.1;
        g.beginPath();
        g.arc(cx, cy, 4.2 * s, 0, Math.PI * 2);
        g.stroke();
      }
      if (mode === 'SHIELDS' || oc) {
        // Segmented protective barrier ring around the crosshair
        const br = r + 11.5 * s + kick * 0.3;
        g.strokeStyle = oc ? WHITE : AMBER;
        g.lineWidth = (oc ? 1.8 : 2.1) * s;
        const segs = 6;
        const gap = 0.22;
        for (let i = 0; i < segs; i++) {
          const a0 = (i * Math.PI * 2) / segs + gap * 0.5;
          const a1 = ((i + 1) * Math.PI * 2) / segs - gap * 0.5;
          g.beginPath();
          g.arc(cx, cy, br, a0, a1);
          g.stroke();
        }
      }

      // Outer rotating ring of arcs (faster in THRUST / WEAPONS / OVERCHARGE / repulsor fire)
      const rate = c.weapons.repulsorBusy ? 2.4 : oc ? 1.6 : mode === 'THRUST' ? 0.95 : mode === 'WEAPONS' ? 0.75 : 0.35;
      const turn = this.time * rate;
      const ro = r + (mode === 'SHIELDS' ? 19 : 17) * s + kick * 0.6;
      g.strokeStyle = oc ? WHITE : mode === 'WEAPONS' ? AMBER : mode === 'SHIELDS' ? CYAN_DIM : modeCol;
      g.lineWidth = oc ? 1.5 : 1.2;
      if (mode === 'BALANCED' && !oc) g.strokeStyle = CYAN_DIM;
      for (let i = 0; i < 3; i++) {
        const a = turn + (i * Math.PI * 2) / 3;
        g.beginPath();
        g.arc(cx, cy, ro, a, a + 0.55);
        g.stroke();
      }

      // Center pip (tighter single pixel in WEAPONS mode)
      g.fillStyle = mode === 'WEAPONS' && !oc ? AMBER : WHITE;
      if (mode === 'WEAPONS') g.fillRect(cx - 0.75, cy - 0.75, 1.5, 1.5);
      else g.fillRect(cx - 1, cy - 1, 2, 2);
      // A kill: a bold X slams onto the sight and lingers
      if (this.killConfirm > 0) {
        const t = 1 - this.killConfirm;
        const k = (11 + 10 * (1 - Math.min(1, t / 0.12)) ** 2) * s;
        g.save();
        g.globalAlpha *= Math.min(1, this.killConfirm * 2);
        g.strokeStyle = t < 0.08 ? WHITE : RED;
        g.lineWidth = 3;
        for (const [dx, dy] of [
          [1, 1],
          [-1, 1],
          [1, -1],
          [-1, -1],
        ]) {
          g.beginPath();
          g.moveTo(cx + dx * k * 0.55, cy + dy * k * 0.55);
          g.lineTo(cx + dx * k * 1.5, cy + dy * k * 1.5);
          g.stroke();
        }
        g.restore();
      }
      if (this.hitMarker > 0) {
        g.strokeStyle = `rgba(255,255,255,${this.hitMarker})`;
        g.lineWidth = 2;
        const k = 9 * s;
        for (const [dx, dy] of [
          [1, 1],
          [-1, 1],
          [1, -1],
          [-1, -1],
        ]) {
          g.beginPath();
          g.moveTo(cx + dx * k, cy + dy * k);
          g.lineTo(cx + dx * k * 1.8, cy + dy * k * 1.8);
          g.stroke();
        }
      }
    });
  }

  private drawMarkers(g: CanvasRenderingContext2D, cam: THREE.PerspectiveCamera, m: FlightModel, s: number): void {
    this.crisp(g, () => {
      // Flight-path marker: where the suit is actually going
      if (m.speed > 4) {
        const p = this.project(this._v.copy(m.pos).addScaledVector(m.vel, 200 / m.speed), cam);
        if (p) {
          g.strokeStyle = m.freefall > 0.35 && !m.grounded ? AMBER : WHITE;
          g.lineWidth = 1.4;
          const r = 6 * s;
          g.beginPath();
          g.arc(p.x, p.y, r, 0, Math.PI * 2);
          g.moveTo(p.x - r, p.y);
          g.lineTo(p.x - r * 2.6, p.y);
          g.moveTo(p.x + r, p.y);
          g.lineTo(p.x + r * 2.6, p.y);
          g.moveTo(p.x, p.y - r);
          g.lineTo(p.x, p.y - r * 2);
          g.stroke();
        }
      }
      // Nose: where the suit points (it chases the reticle)
      const nose = this.project(this._v.copy(m.pos).addScaledVector(m.thrustAxis(this._w).lerp(m.forward(this._u), 1 - m.flightness), 200), cam);
      if (nose && m.flightness > 0.3) {
        g.strokeStyle = CYAN_DIM;
        g.lineWidth = 1.2;
        const k = 7 * s;
        g.beginPath();
        g.moveTo(nose.x - k, nose.y - k * 0.4);
        g.lineTo(nose.x - k * 0.4, nose.y + k * 0.5);
        g.lineTo(nose.x, nose.y);
        g.lineTo(nose.x + k * 0.4, nose.y + k * 0.5);
        g.lineTo(nose.x + k, nose.y - k * 0.4);
        g.stroke();
      }
    });
  }

  /**
   * The pad out in the world: a marker on it with its range, while the suit's
   * in the air. In a run it's the house as well: once it's been hurt (or
   * while it's on alert) a ring round the diamond shows what's left of it,
   * the pair take the house's tier colour, and a hit flashes them white and
   * throws off a shock ring.
   */
  private drawPadMarker(g: CanvasRenderingContext2D, cam: THREE.PerspectiveCamera, m: FlightModel, c: Combat, s: number): void {
    const pad = this.pad;
    if (!pad || m.grounded) return;
    const d = Math.hypot(m.pos.x - pad.x, m.pos.z - pad.z);
    // (close in, the scope takes over)
    if (d < 12 || d > 4000) return;
    const p = this.project(pad, cam);
    if (!p) return;
    const a = THREE.MathUtils.smoothstep(d, 12, 30);
    const k = 6 * s;
    const run = c.wave >= 0;
    const hp = c.houseHp;
    const ring = run && (hp < 0.999 || this.houseAlert > 0);
    const color = !run ? CYAN : c.houseFlash > 0.5 ? WHITE : houseTone(hp);
    g.globalAlpha = this.alpha * a;
    g.strokeStyle = color;
    g.lineWidth = 1.2;
    g.beginPath();
    g.moveTo(p.x, p.y - k);
    g.lineTo(p.x + k, p.y);
    g.lineTo(p.x, p.y + k);
    g.lineTo(p.x - k, p.y);
    g.closePath();
    g.stroke();
    if (ring) {
      // Integrity, clockwise from the top: what's left, and what the last hit took hanging on in white
      const r = k + 5 * s;
      const A0 = -Math.PI / 2;
      this.crisp(g, () => {
        g.lineWidth = 2 * s;
        g.strokeStyle = CYAN_FAINT;
        g.beginPath();
        g.arc(p.x, p.y, r, 0, Math.PI * 2);
        g.stroke();
        if (this.houseGhost > hp + 0.002) {
          g.strokeStyle = 'rgba(255, 255, 255, 0.75)';
          g.beginPath();
          g.arc(p.x, p.y, r, A0 + Math.PI * 2 * hp, A0 + Math.PI * 2 * this.houseGhost);
          g.stroke();
        }
        g.strokeStyle = color;
        g.beginPath();
        g.arc(p.x, p.y, r, A0, A0 + Math.PI * 2 * hp);
        g.stroke();
        if (this.housePing > 0) {
          g.save();
          g.globalAlpha *= this.housePing;
          g.lineWidth = 1.5;
          g.strokeStyle = hp < 0.3 ? RED : AMBER;
          g.beginPath();
          g.arc(p.x, p.y, r + (1 - this.housePing) * 22 * s, 0, Math.PI * 2);
          g.stroke();
          g.restore();
        }
      });
    }
    const top = ring ? k + 13 * s : k + 8 * s;
    this.text(g, ring ? `PAD · ${Math.ceil(hp * 100)}%` : 'PAD', p.x, p.y - top, 7 * s, ring ? color : CYAN, 'center', JARVIS);
    this.text(g, d < 1000 ? `${Math.round(d)} m` : `${(d / 1000).toFixed(1)} km`, p.x, p.y + top + 1 * s, 9 * s, CYAN_DIM, 'center');
    g.globalAlpha = this.alpha;
  }

  /**
   * Landing scope under the reticle, close in over the pad: the deck seen
   * from above, turned with the view (up is where the camera looks), its
   * edge and centre marks, the suit's place over it and its drift.
   */
  private drawScope(g: CanvasRenderingContext2D, dt: number, cam: THREE.PerspectiveCamera, m: FlightModel, s: number): void {
    const pad = this.pad;
    let goal = 0;
    let dx = 0;
    let dz = 0;
    let h = 0;
    if (pad && !m.grounded) {
      dx = m.pos.x - pad.x;
      dz = m.pos.z - pad.z;
      h = m.pos.y - m.hipHeight() - pad.y;
      const d = Math.hypot(dx, dz);
      goal = (1 - THREE.MathUtils.smoothstep(d, 18, 30)) * (1 - THREE.MathUtils.smoothstep(h, 45, 60)) * (h > -0.5 ? 1 : 0);
    }
    this.scopeAlpha += (goal - this.scopeAlpha) * (1 - Math.exp(-dt / 0.2));
    // Auto-land over the mark: zoom in after the offset, down to centimetres
    // (eased in log, so each halving takes as long)
    const off = Math.hypot(dx, dz);
    const trimming = this.autoLand === 'active' && pad !== null && !m.grounded;
    const spanGoal = trimming ? THREE.MathUtils.clamp(off * 3, SCOPE_FINE_M, SCOPE_M) : SCOPE_M;
    this.scopeSpan = Math.exp(THREE.MathUtils.lerp(Math.log(this.scopeSpan), Math.log(spanGoal), 1 - Math.exp(-dt / 0.3)));
    const lock = trimming ? m.landLock : 0;
    this.lockT = lock >= 1 ? this.lockT + dt : 0;
    if (this.scopeAlpha < 0.01 || !pad) return;
    const cx = this.w / 2;
    const cy = this.h / 2 + 112 * s;
    const R = 38 * s;
    const px = R / this.scopeSpan;
    const fine = 1 - THREE.MathUtils.smoothstep(this.scopeSpan, 0.6, 2);
    // The view's heading: screen up is the camera's look, flattened
    const f = cam.getWorldDirection(this._v);
    const yaw = Math.atan2(f.x, f.z);
    const toScope = (x: number, z: number): [number, number] => {
      // right = f × up, so a point's across is its dot with (−fz, fx)
      const fwd = x * Math.sin(yaw) + z * Math.cos(yaw);
      const right = -x * Math.cos(yaw) + z * Math.sin(yaw);
      return [cx + right * px, cy - fwd * px];
    };
    const held = m.padPull;
    // Clear the ladder out from behind the scope and its readouts, so the
    // rung that runs through it doesn't read as one of its lines
    g.save();
    g.globalCompositeOperation = 'destination-out';
    g.globalAlpha = 0.9 * this.scopeAlpha;
    g.shadowBlur = 0;
    g.beginPath();
    g.arc(cx, cy, R + 6 * s, 0, Math.PI * 2);
    g.roundRect(cx - R - 58 * s, cy - 8 * s, 2 * (R + 58 * s), 16 * s, 8 * s);
    g.fill();
    g.restore();
    g.globalAlpha = this.alpha * this.scopeAlpha;
    g.lineWidth = 1;
    // Frame and the deck's marks
    g.fillStyle = 'rgba(0, 18, 28, 0.35)';
    g.beginPath();
    g.arc(cx, cy, R + 4 * s, 0, Math.PI * 2);
    g.fill();
    g.strokeStyle = CYAN_FAINT;
    g.beginPath();
    g.arc(cx, cy, R + 4 * s, 0, Math.PI * 2);
    g.stroke();
    // (zoomed in, the deck's marks run off past the rim)
    g.save();
    g.beginPath();
    g.arc(cx, cy, R + 3 * s, 0, Math.PI * 2);
    g.clip();
    g.strokeStyle = CYAN_DIM;
    g.beginPath();
    g.arc(cx, cy, PAD_EDGE * px, 0, Math.PI * 2);
    g.stroke();
    g.strokeStyle = held > 0.5 ? CYAN : CYAN_DIM;
    g.lineWidth = 1.2;
    g.beginPath();
    g.arc(cx, cy, CENTRED_R * px, 0, Math.PI * 2);
    g.stroke();
    g.strokeStyle = WHITE;
    g.beginPath();
    g.arc(cx, cy, BULLSEYE_R * px, 0, Math.PI * 2);
    g.stroke();
    for (let i = 0; i < 4; i++) {
      const a = (i * Math.PI) / 2;
      g.strokeStyle = CYAN_FAINT;
      g.beginPath();
      g.moveTo(cx + Math.cos(a) * (CENTRED_R + 0.6) * px, cy + Math.sin(a) * (CENTRED_R + 0.6) * px);
      g.lineTo(cx + Math.cos(a) * (PAD_EDGE - 0.5) * px, cy + Math.sin(a) * (PAD_EDGE - 0.5) * px);
      g.stroke();
    }
    // Zoomed in: a centimetre grid, the cross through the centre, and the
    // ring auto-land has to settle inside, filling as it holds there
    if (fine > 0.01) {
      g.globalAlpha = this.alpha * this.scopeAlpha * fine;
      g.strokeStyle = CYAN_FAINT;
      g.lineWidth = 1;
      const step = this.scopeSpan > 0.4 ? 0.1 : 0.02;
      for (let k = 1; k * step < this.scopeSpan * 1.1; k++) {
        g.beginPath();
        g.arc(cx, cy, k * step * px, 0, Math.PI * 2);
        g.stroke();
      }
      g.strokeStyle = CYAN_DIM;
      g.beginPath();
      g.moveTo(cx - R, cy);
      g.lineTo(cx + R, cy);
      g.moveTo(cx, cy - R);
      g.lineTo(cx, cy + R);
      g.stroke();
      const lr = Math.max(2.5 * s, AUTOLAND_LOCK_R * px);
      g.strokeStyle = lock >= 1 ? WHITE : CYAN;
      g.lineWidth = 1.2;
      g.beginPath();
      g.arc(cx, cy, lr, 0, Math.PI * 2);
      g.stroke();
      if (lock > 0) {
        g.strokeStyle = WHITE;
        g.lineWidth = 2;
        g.beginPath();
        g.arc(cx, cy, lr + 3 * s, -Math.PI / 2, -Math.PI / 2 + lock * Math.PI * 2);
        g.stroke();
      }
      // Locked on: brackets snap in round the centre, and a ring rolls out
      if (lock >= 1) {
        const t = Math.min(1, this.lockT / 0.25);
        const b = lr + 4 * s + (1 - t) * (1 - t) * 14 * s;
        const k = 4 * s;
        g.strokeStyle = WHITE;
        g.lineWidth = 1.6;
        for (let i = 0; i < 4; i++) {
          const a = Math.PI / 4 + (i * Math.PI) / 2;
          const bx = cx + Math.cos(a) * b;
          const by = cy + Math.sin(a) * b;
          const sx = -Math.sign(Math.cos(a));
          const sy = -Math.sign(Math.sin(a));
          g.beginPath();
          g.moveTo(bx + sx * k, by);
          g.lineTo(bx, by);
          g.lineTo(bx, by + sy * k);
          g.stroke();
        }
        if (this.lockT < 0.6) {
          g.globalAlpha = this.alpha * this.scopeAlpha * (1 - this.lockT / 0.6);
          g.beginPath();
          g.arc(cx, cy, lr + (R - lr) * Math.sqrt(this.lockT / 0.6), 0, Math.PI * 2);
          g.stroke();
        }
      }
      g.globalAlpha = this.alpha * this.scopeAlpha;
    }
    g.restore();
    // The suit over the deck
    const col = off <= BULLSEYE_R ? WHITE : off <= CENTRED_R ? CYAN : AMBER;
    let [sx, sy] = toScope(dx, dz);
    const out = Math.hypot(sx - cx, sy - cy);
    if (out > R) {
      sx = cx + ((sx - cx) * R) / out;
      sy = cy + ((sy - cy) * R) / out;
    }
    // Centring line: dashes from the suit in to the bullseye, running
    // inwards while the hold has it
    const dot = 3.2 * s;
    const toC = Math.hypot(sx - cx, sy - cy);
    const inner = Math.min(BULLSEYE_R, Math.max(AUTOLAND_LOCK_R, this.scopeSpan * 0.1));
    if (off > inner && toC > dot + inner * px) {
      const ux = (cx - sx) / toC;
      const uy = (cy - sy) / toC;
      g.strokeStyle = held > 0.5 ? col : CYAN_DIM;
      g.lineWidth = 1.2;
      g.setLineDash([2.5 * s, 2.5 * s]);
      g.lineDashOffset = held > 0.5 ? -this.time * 18 * s : 0;
      g.beginPath();
      g.moveTo(sx + ux * (dot + 2 * s), sy + uy * (dot + 2 * s));
      g.lineTo(cx - ux * inner * px, cy - uy * inner * px);
      g.stroke();
      g.setLineDash([]);
      g.lineDashOffset = 0;
    }
    // Drift: where the suit will be in a beat and a half, kept inside the scope
    // (zoomed in, the trim arrow takes over: a drift of centimetres a second
    // would run off the rim)
    const [vx, vy] = toScope(dx + m.vel.x * DRIFT_LEAD, dz + m.vel.z * DRIFT_LEAD);
    let ex = vx - sx;
    let ey = vy - sy;
    const len = Math.hypot(ex, ey);
    if (len > dot + 2 * s && fine < 0.99) {
      // (cut where it leaves the disc: |s + t·e| = R)
      const ox = sx - cx;
      const oy = sy - cy;
      const a = ex * ex + ey * ey;
      const b = ox * ex + oy * ey;
      const c = ox * ox + oy * oy - R * R;
      const t = Math.min(1, (-b + Math.sqrt(Math.max(0, b * b - a * c))) / a);
      ex *= t;
      ey *= t;
      const l = len * t;
      if (l > dot + 2 * s) {
        const ux = ex / l;
        const uy = ey / l;
        const tx = sx + ex;
        const ty = sy + ey;
        const k = Math.min(4 * s, l * 0.4);
        g.globalAlpha = this.alpha * this.scopeAlpha * (1 - fine);
        g.strokeStyle = col;
        g.lineWidth = 1.4;
        g.beginPath();
        g.moveTo(sx + ux * dot, sy + uy * dot);
        g.lineTo(tx, ty);
        g.moveTo(tx - ux * k - uy * k * 0.6, ty - uy * k + ux * k * 0.6);
        g.lineTo(tx, ty);
        g.lineTo(tx - ux * k + uy * k * 0.6, ty - uy * k - ux * k * 0.6);
        g.stroke();
        g.globalAlpha = this.alpha * this.scopeAlpha;
      }
    }
    // Trimming in: the push auto-land is nudging the suit with, off the dot
    if (fine > 0.01 && lock < 1) {
      const [qx, qy] = toScope(m.landPush.x, m.landPush.z);
      const tx = qx - cx;
      const ty = qy - cy;
      const tl = Math.hypot(tx, ty) / px;
      if (tl > 1e-3) {
        // (the push in m/s², drawn on a fixed scale and kept short)
        const l = Math.min(R * 0.45, 4 * s + tl * 6 * s);
        const ux = tx / (tl * px);
        const uy = ty / (tl * px);
        const ax = sx + ux * (dot + l);
        const ay = sy + uy * (dot + l);
        g.globalAlpha = this.alpha * this.scopeAlpha * fine;
        g.strokeStyle = WHITE;
        g.lineWidth = 1;
        g.beginPath();
        g.moveTo(sx + ux * (dot + 1.5 * s), sy + uy * (dot + 1.5 * s));
        g.lineTo(ax, ay);
        g.moveTo(ax - ux * 3 * s - uy * 2 * s, ay - uy * 3 * s + ux * 2 * s);
        g.lineTo(ax, ay);
        g.lineTo(ax - ux * 3 * s + uy * 2 * s, ay - uy * 3 * s - ux * 2 * s);
        g.stroke();
        g.globalAlpha = this.alpha * this.scopeAlpha;
      }
    }
    g.fillStyle = col;
    g.beginPath();
    g.arc(sx, sy, dot, 0, Math.PI * 2);
    g.fill();
    // Readouts: offset (to the millimetre close in), height over the deck, and the capture
    this.text(g, offText(off), cx - R - 10 * s, cy, 9 * s, col, 'right');
    this.text(g, `${Math.max(0, h).toFixed(h < 10 ? 1 : 0)} ▾`, cx + R + 10 * s, cy, 9 * s, CYAN, 'left');
    const label = lock >= 1 ? 'PAD · LOCKED' : trimming && fine > 0.5 ? 'PAD · HOLD · TRIM' : held > 0.5 ? 'PAD · HOLD' : 'PAD';
    this.text(g, label, cx, cy - R - 12 * s, 7 * s, held > 0.5 ? WHITE : CYAN_DIM, 'center', JARVIS);
    if (trimming && fine > 0.01) {
      // The trims still to make, across and along the view (the way to go, in mm)
      const fwd = -(dx * Math.sin(yaw) + dz * Math.cos(yaw));
      const right = dx * Math.cos(yaw) - dz * Math.sin(yaw);
      const mm = (v: number) => `${Math.min(999, Math.round(Math.abs(v) * 1000))}`.padStart(3, ' ');
      const trim = lock >= 1 ? 'ON CENTRE · SETTING DOWN' : `TRIM ${right < 0 ? '◂' : '▸'}${mm(right)}  ${fwd < 0 ? '▾' : '▴'}${mm(fwd)} mm`;
      g.globalAlpha = this.alpha * this.scopeAlpha * fine;
      this.text(g, trim, cx, cy + R + 13 * s, lock >= 1 ? 6.5 * s : 8 * s, lock >= 1 ? WHITE : CYAN, 'center', lock >= 1 ? JARVIS : MONO);
      g.globalAlpha = this.alpha * this.scopeAlpha;
    } else if (held < 0.5 && off < 16) this.text(g, 'HANDS OFF TO HOLD', cx, cy + R + 13 * s, 6 * s, CYAN_FAINT, 'center', JARVIS);
    g.globalAlpha = this.alpha;
  }

  /**
   * The auto-land prompt under the scope: a key cap and AUTO-LAND while
   * it's on offer (popping in when the pad comes in range), then, once
   * handed over, what it's doing and the same key cap to take the suit back.
   */
  private drawAutoLand(g: CanvasRenderingContext2D, dt: number, m: FlightModel, s: number): void {
    const state = this.autoLand;
    if (state) {
      if (state !== this.promptState || this.promptAlpha < 0.01) this.promptT = 0;
      this.promptState = state;
    }
    this.promptT += dt;
    this.promptAlpha += ((state ? 1 : 0) - this.promptAlpha) * (1 - Math.exp(-dt / (state ? 0.12 : 0.25)));
    if (this.promptAlpha < 0.01) return;
    const active = this.promptState === 'active';
    const pad = this.pad;
    const padConnected = this.gamepadConnected;
    const key = this.landKey === 'TAB' && padConnected ? 'TAB · D-PAD ▼' : this.landKey;
    let readout: string | undefined;
    if (active) {
      const d = pad ? Math.hypot(m.pos.x - pad.x, m.pos.z - pad.z) : 0;
      const h = pad ? Math.max(0, m.pos.y - m.hipHeight() - pad.y) : 0;
      readout = `${offText(d)}  ▾${h.toFixed(h < 10 ? 1 : 0)}`;
    }
    // Pops in with a little overshoot
    const pop = 1 + 0.18 * Math.exp(-this.promptT * 10) * Math.cos(this.promptT * 26);
    const breathe = active ? 0.9 : 0.55 + 0.45 * (0.5 + 0.5 * Math.sin(this.promptT * 5));
    this.keyPrompt(g, s, {
      key,
      title: 'AUTO-LAND',
      sub: active ? 'TAKE CONTROL' : 'PAD IN RANGE',
      readout,
      accent: active ? CYAN : AMBER,
      subColor: active ? CYAN_DIM : AMBER,
      alpha: this.promptAlpha,
      breathe,
      pop,
      scan: active ? (this.promptT * 0.8) % 1 : -1,
    });
  }

  /** TEMP: a key cap and TAKE OFF under the scope while the suit stands on the ground. */
  private drawTakeoff(g: CanvasRenderingContext2D, dt: number, s: number): void {
    this.takeoffAlpha += ((this.takeoff ? 1 : 0) - this.takeoffAlpha) * (1 - Math.exp(-dt / (this.takeoff ? 0.12 : 0.25)));
    if (this.takeoffAlpha < 0.01) return;
    const padConnected = this.gamepadConnected;
    this.keyPrompt(g, s, {
      key: padConnected ? 'E · Ⓐ' : 'E',
      title: 'TAKE OFF',
      sub: 'HOLD TO CLIMB',
      accent: CYAN,
      subColor: CYAN_DIM,
      alpha: this.takeoffAlpha,
      breathe: 0.55 + 0.45 * (0.5 + 0.5 * Math.sin(this.time * 5)),
      pop: 1,
      scan: -1,
    });
  }

  /** Free-fall prompt under the scope: live sink speed, Q tuck dive, and E to catch. */
  private drawFreefallPrompt(
    g: CanvasRenderingContext2D,
    dt: number,
    m: FlightModel,
    c: Combat,
    _ground: GroundProbe,
    s: number,
  ): void {
    const pounding = m.poundTarget !== null;
    const active = !m.grounded && (m.freefall > 0.35 || pounding) && !this.autoLand && !this.takeoff && !c.lost && c.down <= 0;
    const shown = this.freefallAlpha >= 0.01;
    if (pounding && !this.pounding) {
      // Q pressed: this panel takes over from the pound prompt where it stands
      // (same alpha, same width) instead of fading in on top of it
      this.poundT = 0;
      if (this.poundAlpha > 0.01) {
        if (!shown) this.freefallW = this.poundW;
        this.freefallAlpha = Math.max(this.freefallAlpha, this.poundAlpha);
        this.poundAlpha = 0;
      }
    }
    this.pounding = pounding;
    if (pounding) this.poundT += dt;
    if (active && !shown && this.freefallAlpha < 0.01) this.freefallW = 0;
    this.freefallAlpha += ((active ? 1 : 0) - this.freefallAlpha) * (1 - Math.exp(-dt / (active ? 0.12 : 0.22)));
    if (this.freefallAlpha < 0.01) return;
    const ra = Math.max(0, m.pos.y - m.hipHeight() - this.frameSurface);
    const low = ra < 120 && m.vel.y < -25;
    const padConnected = this.gamepadConnected;
    const key = padConnected ? 'E · Ⓐ' : 'E';
    let title = m.fallTuck > 0.35 ? 'FREE FALL · DIVE' : 'FREE FALL';
    let sub = low ? 'E TO CATCH · PULL UP' : c.poundLock ? 'E CATCH · Q POUND' : 'E CATCH · Q DIVE · 2×Q HOVER';
    let subFit = sub;
    let readout = `▼ ${Math.max(0, Math.round(-m.vel.y))} M/S`;
    let accent = low ? RED : AMBER;
    let subColor = low ? RED : CYAN_DIM;
    let breathe = low ? 0.5 + 0.5 * (0.5 + 0.5 * Math.sin(this.time * 12)) : 0.72 + 0.28 * Math.sin(this.time * 4.5);
    let pop = 1;
    let scan = -1;
    let flash = 0;
    if (pounding) {
      // Solving the dive: the line types out over a scan sweep while the
      // readout spins, then settles into the speed and the abort key
      const t = this.poundT;
      const solving = t < POUND_SOLVE;
      title = 'GROUND POUND';
      const solveLine = 'SOLVING TRAJECTORY' + '.'.repeat(1 + (Math.floor(t * 10) % 3));
      const flyLine = 'AUTO TRAJECTORY · E ABORT';
      subFit = flyLine;
      sub = solving ? typeOut(solveLine, t / (POUND_SOLVE * 0.55)) : decode(flyLine, (t - POUND_SOLVE) / 0.3, this.time);
      readout = solving ? `▼ ${spin(String(Math.round(m.speed)), this.time)} M/S` : `▼ ${Math.round(m.speed)} M/S`;
      accent = AMBER;
      subColor = solving ? AMBER : CYAN_DIM;
      breathe = solving ? 1 : breathe;
      pop = 1 + 0.12 * Math.exp(-t * 10) * Math.cos(t * 26);
      scan = solving ? t / POUND_SOLVE : -1;
      // A flash on engaging, and a smaller one as the solution locks
      flash = Math.max(Math.exp(-t * 9), solving ? 0 : 0.6 * Math.exp(-(t - POUND_SOLVE) * 9));
    }
    const fit = this.keyPromptWidth(g, s, key, title, subFit, readout);
    this.freefallW = this.freefallW > 0 ? this.freefallW + (fit - this.freefallW) * (1 - Math.exp(-dt / 0.09)) : fit;
    this.keyPrompt(g, s, {
      key,
      title,
      sub,
      readout,
      accent,
      subColor,
      alpha: this.freefallAlpha,
      breathe,
      pop,
      scan,
      flash,
      width: this.freefallW,
    });
  }

  /** Flying with a ground target marked: a Q key cap and GROUND POUND under the scope (the free-fall prompt covers it once falling). */
  private drawPoundPrompt(g: CanvasRenderingContext2D, dt: number, m: FlightModel, c: Combat, s: number): void {
    const t = c.poundLock;
    const active = !!t && t.alive && !m.poundTarget && this.freefallAlpha < 0.01 && !this.autoLand && !this.takeoff;
    if (active) this.poundRange = m.pos.distanceTo(t.pos);
    this.poundAlpha += ((active ? 1 : 0) - this.poundAlpha) * (1 - Math.exp(-dt / (active ? 0.12 : 0.25)));
    if (this.poundAlpha < 0.01) return;
    this.poundW = this.keyPrompt(g, s, {
      key: 'Q',
      title: 'GROUND POUND',
      sub: 'TARGET LOCKED',
      readout: `${Math.round(this.poundRange)} M`,
      accent: AMBER,
      subColor: AMBER,
      alpha: this.poundAlpha,
      breathe: 0.55 + 0.45 * (0.5 + 0.5 * Math.sin(this.time * 5)),
      pop: 1,
      scan: -1,
    });
  }

  /** Ground-pound lock: a spinning bracket on the target Q would pound (white once driving in). */
  private drawPoundLock(g: CanvasRenderingContext2D, cam: THREE.Camera, m: FlightModel, c: Combat, s: number): void {
    const t = c.poundLock;
    if (!t || !t.alive) return;
    const p = this.project(t.pos, cam);
    if (!p) return;
    const range = m.pos.distanceTo(t.pos);
    const driving = m.poundTarget !== null;
    const col = driving ? WHITE : AMBER;
    const r = (16 + Math.min(14, range / 60)) * (driving ? 0.85 + 0.15 * Math.sin(this.time * 20) : 1) * s;
    g.save();
    g.shadowBlur = 0;
    g.strokeStyle = col;
    g.lineWidth = 2 * s;
    g.translate(p.x, p.y);
    g.rotate(this.time * (driving ? 5 : 1.6));
    for (let i = 0; i < 4; i++) {
      g.rotate(Math.PI / 2);
      g.beginPath();
      g.arc(0, 0, r, -0.45, 0.45);
      g.stroke();
    }
    g.restore();
    g.save();
    g.fillStyle = WHITE;
    g.fillRect(p.x - 1.5 * s, p.y - 1.5 * s, 3 * s, 3 * s);
    g.restore();
  }

  /**
   * One key prompt under the scope (take-off, auto-land): a key cap, a title
   * over a line of detail and an optional readout on the right, on a panel
   * sized to what's on it (at the text size set), so nothing runs over its edge.
   */
  private keyPrompt(
    g: CanvasRenderingContext2D,
    s: number,
    o: {
      key: string;
      title: string;
      sub: string;
      readout?: string;
      accent: string;
      subColor: string;
      alpha: number;
      breathe: number;
      pop: number;
      scan: number;
      /** A white flash over the frame and key cap (0–1). */
      flash?: number;
      /** The panel's width, when the caller eases it (defaults to what fits). */
      width?: number;
    },
  ): number {
    const ts = this.textScale;
    const width = (str: string, size: number, font: string) => {
      g.font = `${font === JARVIS ? 400 : 500} ${size * ts}px ${font}`;
      return g.measureText(str).width;
    };
    const pad = 10 * s;
    const keyW = Math.max(18 * s, width(o.key, 10 * s, MONO) + 12 * s);
    const keyH = Math.max(20 * s, 14 * s * ts);
    const W = o.width ?? this.keyPromptWidth(g, s, o.key, o.title, o.sub, o.readout);
    const H = Math.max(34 * s, keyH + 14 * s, (10 + 6.5) * s * ts + 17 * s);
    const x0 = -W / 2;
    const y0 = -H / 2;
    // The title over the detail line, the pair centred on the cap
    const block = (10 + 6.5) * s * ts + 3 * s;
    const titleY = -block / 2 + 5 * s * ts;
    const subY = block / 2 - 3.25 * s * ts;
    const cy = Math.min(this.h - 92 * s - this.bottomInset, this.h / 2 + 186 * s);
    g.save();
    g.translate(this.w / 2, cy);
    g.scale(o.pop, o.pop);
    const a = this.alpha * o.alpha;
    g.globalAlpha = a;
    g.shadowBlur = 0;
    g.fillStyle = 'rgba(0, 16, 26, 0.55)';
    g.fillRect(x0, y0, W, H);
    g.strokeStyle = o.accent;
    g.globalAlpha = a * o.breathe;
    g.lineWidth = 1.2;
    g.strokeRect(x0, y0, W, H);
    g.globalAlpha = a;
    // Corner ticks
    const t = 5 * s;
    g.lineWidth = 2;
    for (const [x, y, dx, dy] of [
      [x0, y0, 1, 1],
      [x0 + W, y0, -1, 1],
      [x0, y0 + H, 1, -1],
      [x0 + W, y0 + H, -1, -1],
    ]) {
      g.beginPath();
      g.moveTo(x, y + dy * t);
      g.lineTo(x, y);
      g.lineTo(x + dx * t, y);
      g.stroke();
    }
    // Working: a scanning bar along the foot
    if (o.scan >= 0) {
      g.fillStyle = o.accent;
      g.fillRect(x0 + o.scan * (W - 30 * s), y0 + H - 2 * s, 30 * s, 2 * s);
    }
    // The key cap
    const kx = x0 + pad;
    g.fillStyle = o.accent === AMBER ? 'rgba(255, 184, 77, 0.16)' : 'rgba(126, 232, 255, 0.14)';
    g.fillRect(kx, -keyH / 2, keyW, keyH);
    g.strokeStyle = o.accent;
    g.lineWidth = 1.2;
    g.strokeRect(kx, -keyH / 2, keyW, keyH);
    this.text(g, o.key, kx + keyW / 2, 0.5 * s, 10 * s, WHITE, 'center');
    const tx = kx + keyW + 10 * s;
    this.text(g, o.title, tx, titleY, 10 * s, WHITE, 'left', JARVIS);
    if (o.readout) this.text(g, o.readout, x0 + W - pad, titleY, 9 * s, o.accent, 'right');
    this.text(g, o.sub, tx, subY, 6.5 * s, o.subColor, 'left', JARVIS);
    if (o.flash && o.flash > 0.01) {
      g.globalAlpha = a * o.flash;
      g.fillStyle = 'rgba(255, 236, 200, 0.22)';
      g.fillRect(x0, y0, W, H);
      g.fillStyle = 'rgba(255, 236, 200, 0.5)';
      g.fillRect(kx, -keyH / 2, keyW, keyH);
      g.strokeStyle = WHITE;
      g.lineWidth = 1.6;
      g.strokeRect(x0, y0, W, H);
    }
    g.restore();
    g.globalAlpha = this.alpha;
    return W;
  }

  /** The width a key prompt's panel needs to hold its key, title, readout and line of detail. */
  private keyPromptWidth(g: CanvasRenderingContext2D, s: number, key: string, title: string, sub: string, readout?: string): number {
    const ts = this.textScale;
    const width = (str: string, size: number, font: string) => {
      g.font = `${font === JARVIS ? 400 : 500} ${size * ts}px ${font}`;
      return g.measureText(str).width;
    };
    const pad = 10 * s;
    const keyW = Math.max(18 * s, width(key, 10 * s, MONO) + 12 * s);
    const textW = Math.max(width(title, 10 * s, JARVIS) + (readout ? width(readout, 9 * s, MONO) + 14 * s : 0), width(sub, 6.5 * s, JARVIS));
    return pad + keyW + 10 * s + textW + pad;
  }

  /** Under the take-off prompt: the key to the R&D refit and the points to spend (or, between waves, the call home to it). */
  private drawRefitHint(g: CanvasRenderingContext2D, dt: number, s: number): void {
    const on = !!this.refitHint;
    if (this.refitHint) this.refitText = this.refitHint;
    this.refitAlpha += ((on ? 1 : 0) - this.refitAlpha) * (1 - Math.exp(-dt / (on ? 0.2 : 0.25)));
    if (this.refitAlpha < 0.01) return;
    g.save();
    g.globalAlpha = this.alpha * this.refitAlpha;
    g.shadowBlur = 0;
    const y = Math.min(this.h - 62 * s - this.bottomInset, this.h / 2 + 216 * s);
    this.text(g, this.refitText, this.w / 2, y, 7.5 * s, AMBER, 'center', JARVIS);
    g.restore();
    g.globalAlpha = this.alpha;
  }

  private drawLadder(g: CanvasRenderingContext2D, cam: THREE.PerspectiveCamera, cx: number, cy: number, s: number): void {
    const e = this._e.setFromQuaternion(cam.quaternion, 'YXZ');
    const pitch = e.x;
    const roll = e.z;
    const pxPerRad = this.h / 2 / Math.tan(THREE.MathUtils.degToRad(cam.fov / 2));
    g.save();
    g.translate(cx, cy);
    // (+ roll turns the camera anticlockwise: the world, and the ladder on
    // it, turns clockwise on the screen)
    g.rotate(roll);
    g.lineWidth = 1;
    for (let deg = -60; deg <= 60; deg += 10) {
      const a = THREE.MathUtils.degToRad(deg) - pitch;
      if (Math.abs(a) > 0.5) continue;
      const y = -Math.tan(a) * pxPerRad;
      const fade = 1 - Math.abs(a) / 0.5;
      const w = (deg === 0 ? 210 : 70) * s;
      const gap = 46 * s;
      g.strokeStyle = deg === 0 ? `rgba(126,232,255,${0.5 * fade})` : `rgba(126,232,255,${0.3 * fade})`;
      g.setLineDash(deg < 0 ? [5 * s, 4 * s] : []);
      g.beginPath();
      g.moveTo(-gap - w, y);
      g.lineTo(-gap, y);
      g.moveTo(gap, y);
      g.lineTo(gap + w, y);
      if (deg !== 0) {
        const tick = deg > 0 ? 6 * s : -6 * s;
        g.moveTo(-gap - w, y);
        g.lineTo(-gap - w, y + tick);
        g.moveTo(gap + w, y);
        g.lineTo(gap + w, y + tick);
      }
      g.stroke();
      g.setLineDash([]);
      if (deg !== 0) this.text(g, `${Math.abs(deg)}`, gap + w + 8 * s, y, 10 * s, `rgba(126,232,255,${0.45 * fade})`);
    }
    g.restore();
  }

  private tape(g: CanvasRenderingContext2D, x: number, cy: number, value: number, step: number, label: (v: number) => string, side: 1 | -1, s: number, bug?: number): void {
    const H = 220 * s;
    const pxPer = H / (step * 6);
    g.save();
    g.beginPath();
    g.rect(x - 70 * s, cy - H / 2, 140 * s, H);
    g.clip();
    g.strokeStyle = CYAN_DIM;
    g.lineWidth = 1;
    const base = Math.floor(value / step) * step;
    for (let k = -5; k <= 5; k++) {
      const v = base + k * step;
      const y = cy - (v - value) * pxPer;
      // (fading out toward the ends of the tape)
      const fade = Math.max(0, 1 - (Math.abs(y - cy) / (H / 2)) ** 2);
      // (and kept clear of the readout box and its label above, and the
      // Mach / g or radar / climb readouts stacked under it: the numbers
      // used to run through those as the tape rolled past)
      const ts = this.textScale;
      const out = y < cy ? cy - y - 16 * s * ts : y - cy - 36 * s * ts;
      const clear = THREE.MathUtils.smoothstep(out, 0, 18 * s);
      g.strokeStyle = `rgba(126, 232, 255, ${0.5 * fade})`;
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x + side * 10 * s, y);
      g.stroke();
      const half = y - (step / 2) * pxPer;
      g.beginPath();
      g.moveTo(x, half);
      g.lineTo(x + side * 5 * s, half);
      g.stroke();
      this.text(g, label(v), x + side * 16 * s, y, 10 * s, `rgba(126, 232, 255, ${0.6 * fade * clear})`, side > 0 ? 'left' : 'right');
    }
    if (bug !== undefined) {
      const y = THREE.MathUtils.clamp(cy - (bug - value) * pxPer, cy - H / 2, cy + H / 2);
      g.fillStyle = AMBER;
      g.beginPath();
      g.moveTo(x - side * 2 * s, y);
      g.lineTo(x - side * 10 * s, y - 5 * s);
      g.lineTo(x - side * 10 * s, y + 5 * s);
      g.fill();
    }
    g.restore();
    g.strokeStyle = CYAN_FAINT;
    g.beginPath();
    g.moveTo(x, cy - H / 2);
    g.lineTo(x, cy + H / 2);
    g.stroke();
  }

  private drawTapes(g: CanvasRenderingContext2D, m: FlightModel, _ground: GroundProbe, s: number): void {
    const cy = this.h / 2;
    const lx = this.w / 2 - 300 * s;
    const rx = this.w / 2 + 300 * s;
    // Airspeed in knots, as a flight HUD reads it (Mach 1 ≈ 667 kt)
    const spd = m.speed * KNOTS;
    this.tape(g, lx, cy, spd, 50, (v) => (v >= 0 ? `${v}` : ''), -1, s, m.speedTarget * KNOTS);
    this.tape(g, rx, cy, m.pos.y, 100, (v) => `${v}`, 1, s);
    // Readout boxes, pointing in at their tape; their digits roll like a drum counter
    const ts = this.textScale;
    const box = (x: number, label: string, value: number, align: 1 | -1) => {
      const bw = 74 * s * ts;
      const bh = 24 * s * ts;
      const tip = 7 * s;
      const near = x + align * 3 * s;
      const far = near + align * bw;
      g.beginPath();
      g.moveTo(near, cy);
      g.lineTo(near + align * tip, cy - bh / 2);
      g.lineTo(far, cy - bh / 2);
      g.lineTo(far, cy + bh / 2);
      g.lineTo(near + align * tip, cy + bh / 2);
      g.closePath();
      g.fillStyle = 'rgba(2, 14, 24, 0.5)';
      g.fill();
      g.strokeStyle = CYAN;
      g.lineWidth = 1.2;
      g.stroke();
      const mid = (near + align * tip + far) / 2;
      this.drum(g, value, mid, cy, 15 * s, bh - 3 * s);
      this.text(g, label, mid, cy - bh / 2 - 10 * s * ts, 8 * s, CYAN_LABEL, 'center', JARVIS, bw + 6 * s);
    };
    box(lx, 'AIRSPEED KT', spd, -1);
    box(rx, 'ALT MSL', m.pos.y, 1);
    const mach = m.mach;
    // (centred under the box, stacked clear of it at the text size set)
    const ox = (6.5 + 37 * ts) * s;
    const y1 = cy + 26 * s * ts;
    const y2 = cy + 42 * s * ts;
    const room = 74 * s * ts;
    this.text(g, `M ${mach.toFixed(2)}`, lx - ox, y1, 11 * s, mach > 0.98 ? AMBER : CYAN, 'center', MONO, room);
    this.text(g, `G ${m.gLoad.toFixed(1)}`, lx - ox, y2, 11 * s, m.gLoad > 8 ? AMBER : CYAN_DIM, 'center', MONO, room);
    const ra = m.pos.y - m.hipHeight() - this.frameSurface;
    this.text(g, `R ${Math.max(0, Math.round(ra))}`, rx + ox, y1, 11 * s, ra < 50 ? AMBER : CYAN, 'center', MONO, room);
    const vs = m.vel.y;
    const vsColor = m.freefall > 0.35 ? (ra < 120 && vs < -25 ? RED : AMBER) : CYAN_DIM;
    this.text(g, `${vs >= 0 ? '▲' : '▼'} ${Math.abs(vs).toFixed(0)}`, rx + ox, y2, 11 * s, vsColor, 'center', MONO, room);
  }

  /**
   * A number on a drum counter, centred on (x, y) and clipped to a window
   * `win` tall: the units tick over, and each higher digit turns over only
   * as everything below it rolls past 9.
   */
  private drum(g: CanvasRenderingContext2D, value: number, x: number, y: number, size: number, win: number): void {
    if (value < 0 || !Number.isFinite(value)) {
      this.text(g, `${Math.round(value)}`, x, y + size * 0.03, size, WHITE, 'center');
      return;
    }
    // (the digits are drawn at the text size set: measure them there)
    g.font = `500 ${size * this.textScale}px ${MONO}`;
    const dw = g.measureText('0').width;
    const n = Math.max(1, `${Math.floor(value)}`.length);
    const pitch = size * this.textScale * 1.15;
    g.save();
    g.beginPath();
    g.rect(x - (n * dw) / 2 - 2, y - win / 2, n * dw + 4, win);
    g.clip();
    for (let k = 0; k < n; k++) {
      const place = 10 ** k;
      const d = Math.floor(value / place) % 10;
      // How far this digit has turned toward the next: it holds still,
      // then flicks over in the last stretch (readable, but still a drum)
      const below = value % place;
      const turn = k === 0 ? value - Math.floor(value) : below > place - 1 ? below - (place - 1) : 0;
      const roll = THREE.MathUtils.smoothstep(turn, 0.85, 1);
      const dx = x + (n / 2 - k - 0.5) * dw;
      const dy = y + size * 0.03 + roll * pitch;
      this.text(g, `${d}`, dx, dy, size, WHITE, 'center');
      if (roll > 0.01) this.text(g, `${(d + 1) % 10}`, dx, dy - pitch, size, WHITE, 'center');
    }
    g.restore();
  }

  private drawHeading(g: CanvasRenderingContext2D, cam: THREE.PerspectiveCamera, s: number): void {
    const f = cam.getWorldDirection(this._v);
    // Compass: 0° = north (−Z), clockwise
    let hdg = THREE.MathUtils.radToDeg(Math.atan2(f.x, -f.z));
    if (hdg < 0) hdg += 360;
    const cx = this.w / 2;
    const y = 44 * s;
    const W = 340 * s;
    const pxPerDeg = W / 70;
    g.save();
    g.beginPath();
    g.rect(cx - W / 2, y - 20 * s, W, 44 * s);
    g.clip();
    g.strokeStyle = CYAN_DIM;
    g.lineWidth = 1;
    const start = Math.floor((hdg - 40) / 5) * 5;
    for (let d = start; d <= hdg + 40; d += 5) {
      const x = cx + (d - hdg) * pxPerDeg;
      const major = d % 10 === 0;
      // (fading out toward the ends)
      const fade = Math.max(0, 1 - (Math.abs(x - cx) / (W / 2)) ** 2);
      g.strokeStyle = `rgba(126, 232, 255, ${0.5 * fade})`;
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x, y + (major ? 9 : 5) * s);
      g.stroke();
      if (d % 30 === 0) {
        const n = ((d % 360) + 360) % 360;
        const name = n === 0 ? 'N' : n === 90 ? 'E' : n === 180 ? 'S' : n === 270 ? 'W' : `${n / 10}`.padStart(2, '0');
        this.text(g, name, x, y + 20 * s, 10 * s, `rgba(126, 232, 255, ${(n % 90 === 0 ? 0.95 : 0.55) * fade})`, 'center');
      }
    }
    g.restore();
    // The heading in a box, pointing down at the tape
    const bw = 40 * s;
    const bh = 17 * s;
    const by = y - 21 * s;
    g.beginPath();
    g.moveTo(cx - bw / 2, by - bh / 2);
    g.lineTo(cx + bw / 2, by - bh / 2);
    g.lineTo(cx + bw / 2, by + bh / 2);
    g.lineTo(cx + 5 * s, by + bh / 2);
    g.lineTo(cx, y - 1 * s);
    g.lineTo(cx - 5 * s, by + bh / 2);
    g.lineTo(cx - bw / 2, by + bh / 2);
    g.closePath();
    g.fillStyle = 'rgba(2, 14, 24, 0.5)';
    g.fill();
    g.strokeStyle = CYAN;
    g.lineWidth = 1.2;
    g.stroke();
    this.text(g, `${Math.round(hdg).toString().padStart(3, '0')}`, cx, by + 0.5 * s, 12 * s, WHITE, 'center');
  }

  private drawTargets(g: CanvasRenderingContext2D, cam: THREE.PerspectiveCamera, _m: FlightModel, c: Combat, s: number): void {
    const W = c.weapons;
    const locked = this.lockedMap;
    locked.clear();
    W.locks.forEach((h, i) => locked.set(h.id, i + 1));
    // Forearm launcher: painted (or queued) targets in firing order, and
    // which arm takes each
    const atLocks = W.launcherLocks.length ? W.launcherLocks : W.launcherQueue;
    const atOrder = this.atOrderMap;
    atOrder.clear();
    atLocks.forEach((h, i) => {
      if (h) atOrder.set(h.id, i);
    });
    const cx = this.w / 2;
    const cy = this.h / 2;
    // Locks let go: they snap in again next time
    for (const id of this.lockedAt.keys()) if (!locked.has(id)) this.lockedAt.delete(id);
    for (const h of c.targets()) {
      if (!h.alive) {
        this.seenAt.delete(h.id);
        this.zoneAt.delete(h.id);
        continue;
      }
      const dist = h.pos.distanceTo(cam.position);
      const p = this.project(h.pos, cam);
      const onScreen = p && p.x > 0 && p.x < this.w && p.y > 0 && p.y < this.h;
      const hostileColor = isAircraft(h.kind) ? RED : AMBER;
      if (!onScreen) {
        this.seenAt.delete(h.id);
        if (dist > 7000) continue;
        // Edge arrow pointing toward it
        const rel = this._v.copy(h.pos).applyMatrix4(cam.matrixWorldInverse);
        const ang = Math.atan2(-rel.y, rel.x);
        const R = Math.min(this.w, this.h) * 0.42;
        const ax = cx + Math.cos(ang) * R;
        const ay = cy + Math.sin(ang) * R;
        this.crisp(g, () => {
          g.save();
          g.translate(ax, ay);
          g.rotate(ang);
          g.fillStyle = hostileColor;
          g.beginPath();
          g.moveTo(9 * s, 0);
          g.lineTo(-5 * s, -6 * s);
          g.lineTo(-5 * s, 6 * s);
          g.fill();
          g.restore();
        });
        continue;
      }
      const size = THREE.MathUtils.clamp(2600 / dist, 9, 60) * s;
      const x = p.x;
      const y = p.y;
      // A new contact: the brackets close in on it from wide, flickering
      let seen = this.seenAt.get(h.id);
      if (seen === undefined) this.seenAt.set(h.id, (seen = this.time));
      const acq = Math.min(1, (this.time - seen) / 0.3);
      const bs = size * (1 + 1.6 * (1 - acq) ** 2);
      this.crisp(g, () => {
        g.save();
        if (acq < 1) g.globalAlpha *= flick(this.time, h.id) > 0.3 ? 1 : 0.3;
        g.strokeStyle = hostileColor;
        g.lineWidth = 1.3;
        // Corner brackets
        const k = bs * 0.4;
        for (const [sx, sy] of [
          [-1, -1],
          [1, -1],
          [1, 1],
          [-1, 1],
        ]) {
          g.beginPath();
          g.moveTo(x + sx * bs, y + sy * (bs - k));
          g.lineTo(x + sx * bs, y + sy * bs);
          g.lineTo(x + sx * (bs - k), y + sy * bs);
          g.stroke();
        }
        g.restore();
      });
      const label = `${h.label ?? (h.kind === 'sam' ? 'SAM' : 'DRN')} ${dist > 1000 ? (dist / 1000).toFixed(1) + 'k' : Math.round(dist)}`;
      if (acq >= 1) this.text(g, label, x + size + 6 * s, y - size + 6 * s, 9 * s, hostileColor);
      // Bomber Open-Bay Payload Weak-Point indicator (Pillar 6B)
      if (h.kind === 'bomber' && (h as { bayOpen?: boolean }).bayOpen) {
        const pulse = 0.65 + 0.35 * Math.sin(this.time * 14);
        g.save();
        g.globalAlpha *= pulse;
        this.crisp(g, () => {
          g.strokeStyle = AMBER;
          g.lineWidth = 1.6;
          g.beginPath();
          g.arc(x, y + size * 0.25, size * 0.55, 0, Math.PI * 2);
          g.stroke();
        });
        this.text(g, 'BAY OPEN · CRIT', x, y - size - 8 * s, 8.5 * s, AMBER, 'center', JARVIS);
        g.restore();
      }
      // Health bar
      const hp = h.hp / h.maxHp;
      if (hp < 0.999) {
        this.crisp(g, () => {
          g.fillStyle = 'rgba(255,255,255,0.18)';
          g.fillRect(x - size, y + size + 4 * s, size * 2, 2.5 * s);
          g.fillStyle = hostileColor;
          g.fillRect(x - size, y + size + 4 * s, size * 2 * Math.max(0, hp), 2.5 * s);
        });
      }
      // Missile lock: a spinning diamond, numbered in salvo order (one per enemy)
      const n = locked.get(h.id);
      if (n) {
        // Locking on slams the diamond in from wide, with a flash ring
        let since = this.lockedAt.get(h.id);
        if (since === undefined) this.lockedAt.set(h.id, (since = this.time));
        const lt = this.time - since;
        const slam = 1 + 1.8 * (1 - Math.min(1, lt / 0.2)) ** 2;
        this.crisp(g, () => {
          if (lt < 0.45) {
            g.save();
            g.globalAlpha *= 1 - lt / 0.45;
            g.strokeStyle = WHITE;
            g.lineWidth = 1;
            g.beginPath();
            g.arc(x, y, size * (1.4 + lt * 4), 0, Math.PI * 2);
            g.stroke();
            g.restore();
          }
          g.save();
          g.translate(x, y);
          g.rotate(this.time * 2 + (slam - 1) * 2);
          g.strokeStyle = WHITE;
          g.lineWidth = 1.6;
          const d = size * 1.35 * slam;
          g.beginPath();
          g.moveTo(0, -d);
          g.lineTo(d, 0);
          g.lineTo(0, d);
          g.lineTo(-d, 0);
          g.closePath();
          g.stroke();
          g.restore();
        });
        this.text(g, `${n}`, x - size - 6 * s, y - size + 6 * s, 9 * s, WHITE, 'right');
      }
      // Lead pip (repulsors / cannons, or the unibeam's short sweep lag) on every
      // target in gun range, tied to it by a line: put the sight on the pip.
      // The assisted one is bold, with a dot at its centre
      if (dist < W.assistRange) {
        const lead = this.project(W.leadPoint(h, this._v), cam);
        if (lead) {
          const on = W.assist === h;
          const r = (on ? 7 : 5) * s;
          // On the sight: the pip fills and a bracket snaps round it (a tick, once, on the assisted one)
          const inZone = Math.hypot(lead.x - cx, lead.y - cy) < 10 * s + r;
          let zt = this.zoneAt.get(h.id);
          if (inZone && zt === undefined) {
            this.zoneAt.set(h.id, (zt = this.time));
            if (on && this.time - this.zoneCueT > 0.25) {
              this.zoneCueT = this.time;
              this.onCue?.('zone');
            }
          } else if (!inZone && zt !== undefined) {
            this.zoneAt.delete(h.id);
            zt = undefined;
          }
          this.crisp(g, () => {
            if (zt !== undefined) {
              const snap = 1 + 1.2 * (1 - Math.min(1, (this.time - zt) / 0.12)) ** 2;
              const b = (r + 5 * s) * snap;
              const k = 4 * s;
              g.save();
              g.strokeStyle = WHITE;
              g.lineWidth = 1.6;
              for (let q = 0; q < 4; q++) {
                const a = Math.PI / 4 + (q * Math.PI) / 2;
                const bx = lead.x + Math.cos(a) * b;
                const by = lead.y + Math.sin(a) * b;
                const sx = -Math.sign(Math.cos(a));
                const sy = -Math.sign(Math.sin(a));
                g.beginPath();
                g.moveTo(bx + sx * k, by);
                g.lineTo(bx, by);
                g.lineTo(bx, by + sy * k);
                g.stroke();
              }
              g.fillStyle = 'rgba(235, 250, 255, 0.35)';
              g.beginPath();
              g.arc(lead.x, lead.y, r, 0, Math.PI * 2);
              g.fill();
              g.restore();
            }
            const dx = lead.x - x;
            const dy = lead.y - y;
            const dl = Math.hypot(dx, dy);
            g.strokeStyle = on || zt !== undefined ? WHITE : CYAN;
            g.lineWidth = on || zt !== undefined ? 1.8 : 1.25;
            if (dl > r + 2 * s) {
              g.setLineDash([3 * s, 3 * s]);
              g.beginPath();
              g.moveTo(x + (dx / dl) * Math.min(dl, size * 0.5), y + (dy / dl) * Math.min(dl, size * 0.5));
              g.lineTo(lead.x - (dx / dl) * r, lead.y - (dy / dl) * r);
              g.stroke();
              g.setLineDash([]);
            }
            g.beginPath();
            g.arc(lead.x, lead.y, r, 0, Math.PI * 2);
            g.stroke();
            g.fillStyle = on || zt !== undefined ? WHITE : CYAN;
            g.beginPath();
            g.arc(lead.x, lead.y, (on || zt !== undefined ? 1.7 : 1.1) * s, 0, Math.PI * 2);
            g.fill();
          });
        }
      }
      const at = atOrder.get(h.id);
      if (at !== undefined) {
        // Amber ring that closes on lock; the next round's target pulses
        const next = at === 0;
        const r = size * (next ? 1.55 + 0.12 * Math.sin(this.time * 12) : 1.6);
        this.crisp(g, () => {
          g.strokeStyle = AMBER;
          g.lineWidth = next ? 2 : 1.2;
          g.beginPath();
          g.arc(x, y, r, 0, Math.PI * 2);
          g.stroke();
          for (let k = 0; k < 4; k++) {
            const a = (k * Math.PI) / 2 + Math.PI / 4;
            g.beginPath();
            g.moveTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
            g.lineTo(x + Math.cos(a) * (r + 5 * s), y + Math.sin(a) * (r + 5 * s));
            g.stroke();
          }
        });
        this.text(g, `AT${at + 1}`, x + r + 3 * s, y + r, 8 * s, AMBER);
      }
      // War Machine M134 shoulder Vulcan auto-lock indicator
      if (W.variant === 'warmachine' && W.minigunTarget === h) {
        const hot = W.minigunFiring;
        const r = size * (hot ? 1.48 + 0.1 * Math.sin(this.time * 28) : 1.42);
        this.crisp(g, () => {
          g.save();
          g.strokeStyle = hot ? WHITE : AMBER;
          g.lineWidth = hot ? 2 : 1.35;
          g.setLineDash(hot ? [] : [4 * s, 3 * s]);
          g.beginPath();
          g.moveTo(x, y - r);
          g.lineTo(x + r, y);
          g.lineTo(x, y + r);
          g.lineTo(x - r, y);
          g.closePath();
          g.stroke();
          g.setLineDash([]);
          g.restore();
        });
        this.text(g, hot ? 'VULCAN TRACK' : 'VULCAN LOCK', x, y - r - 8 * s, 7.5 * s, hot ? WHITE : AMBER, 'center', JARVIS);
      }
    }
    // Launcher paint: an amber cone matching LAUNCHER_CONE (15°)
    if (W.launcherLockProgress > 0) {
      const r = Math.tan(THREE.MathUtils.degToRad(15)) * (this.h / 2 / Math.tan(THREE.MathUtils.degToRad(cam.fov / 2)));
      this.crisp(g, () => {
        g.strokeStyle = 'rgba(255, 184, 77, 0.35)';
        g.lineWidth = 1;
        g.setLineDash([2 * s, 5 * s]);
        g.beginPath();
        g.arc(cx, cy, r, 0, Math.PI * 2);
        g.stroke();
        g.setLineDash([]);
        g.strokeStyle = AMBER;
        g.lineWidth = 2;
        g.beginPath();
        g.arc(cx, cy, r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * W.launcherLockProgress);
        g.stroke();
      });
      const lockLbl = W.variant === 'warmachine' ? 'BB LOCK' : 'AT LOCK';
      this.text(g, `${lockLbl} ${W.launcherLocks.length}/${W.launcherAmmo}`, cx, cy + r + 14 * s, 9 * s, AMBER, 'center');
    }
    // Spacebar gauge round the sight: Unibeam charge/heat (Mk III) or Vulcan spool/barrel heat (War Machine)
    const wmGunActive = W.variant === 'warmachine' && (W.minigunSpool > 0 || W.minigunFiring);
    if (W.unibeamCharge > 0 || W.unibeamOn || wmGunActive) {
      this.crisp(g, () => {
        const r = 26 * s;
        const on = W.unibeamOn || W.minigunFiring;
        const charge = W.variant === 'warmachine' ? W.minigunSpool : W.unibeamCharge;
        g.strokeStyle = CYAN_FAINT;
        g.lineWidth = 3 * s;
        g.beginPath();
        g.arc(cx, cy, r, 0, Math.PI * 2);
        g.stroke();
        g.strokeStyle = on ? (W.variant === 'warmachine' ? AMBER : WHITE) : W.variant === 'warmachine' ? AMBER : CYAN;
        g.beginPath();
        g.arc(cx, cy, r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * (on ? 1 : charge));
        g.stroke();
        if (on) {
          const heat = W.unibeamHeat;
          g.strokeStyle = heat > 0.8 ? RED : heat > 0.55 ? AMBER : W.variant === 'warmachine' ? AMBER : CYAN;
          g.lineWidth = 2 * s;
          g.beginPath();
          g.arc(cx, cy, r + 6 * s, Math.PI * 0.75, Math.PI * 0.75 + Math.PI * 1.5 * heat);
          g.stroke();
        }
      });
    }
    // Missile lock cone while painting
    if (W.lockProgress > 0) {
      this.crisp(g, () => {
        const r = Math.tan(THREE.MathUtils.degToRad(19)) * (this.h / 2 / Math.tan(THREE.MathUtils.degToRad(cam.fov / 2)));
        g.strokeStyle = CYAN_DIM;
        g.lineWidth = 1;
        g.setLineDash([3 * s, 6 * s]);
        g.beginPath();
        g.arc(cx, cy, r, 0, Math.PI * 2);
        g.stroke();
        g.setLineDash([]);
        g.strokeStyle = CYAN;
        g.lineWidth = 2;
        g.beginPath();
        g.arc(cx, cy, r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * W.lockProgress);
        g.stroke();
      });
    }
  }

  /**
   * A panel's glass: a fill darkening toward the foot, a hairline edge with
   * one corner chamfered (the outer top one), and bright ticks on the rest.
   */
  /** Runs non-text card/radar geometry with shadowBlur disabled so dark halos don't outline bars or blips. */
  private crisp(g: CanvasRenderingContext2D, fn: () => void): void {
    const blur = g.shadowBlur;
    if (blur !== 0) g.shadowBlur = 0;
    fn();
    if (blur !== 0) g.shadowBlur = blur;
  }

  /** Draws a sharp track + fill meter bar without dark shadow blur. */
  private meterBar(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, frac: number, color: string, track = CYAN_FAINT): void {
    this.crisp(g, () => {
      g.fillStyle = track;
      g.fillRect(x, y, w, h);
      g.fillStyle = color;
      g.fillRect(x, y, w * THREE.MathUtils.clamp(frac, 0, 1), h);
    });
  }

  private glass(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, s: number, right = false): void {
    g.save();
    g.shadowBlur = 0;
    const grad = g.createLinearGradient(x, y, x, y + h);
    grad.addColorStop(0, 'rgba(2, 14, 24, 0.14)');
    grad.addColorStop(1, GLASS);
    g.fillStyle = grad;
    const c = 12 * s;
    g.beginPath();
    if (right) {
      g.moveTo(x, y);
      g.lineTo(x + w - c, y);
      g.lineTo(x + w, y + c);
      g.lineTo(x + w, y + h);
      g.lineTo(x, y + h);
    } else {
      g.moveTo(x + c, y);
      g.lineTo(x + w, y);
      g.lineTo(x + w, y + h);
      g.lineTo(x, y + h);
      g.lineTo(x, y + c);
    }
    g.closePath();
    g.fill();
    // Into the glare, the glass darkens so what's on it still reads
    const gl = this.glareAt(x + w / 2, y + h / 2);
    if (gl > 0.02) {
      g.fillStyle = `rgba(2, 12, 20, ${0.45 * gl})`;
      g.fill();
    }
    g.strokeStyle = CYAN_DIM;
    g.lineWidth = 1.5;
    const k = 7 * s;
    const corners: [number, number, number, number][] = [
      [x, y + h, 1, -1],
      [x + w, y + h, -1, -1],
      right ? [x, y, 1, 1] : [x + w, y, -1, 1],
    ];
    for (const [px, py, dx, dy] of corners) {
      g.beginPath();
      g.moveTo(px, py + dy * k);
      g.lineTo(px, py);
      g.lineTo(px + dx * k, py);
      g.stroke();
    }
    // The chamfer, lit
    g.strokeStyle = CYAN;
    g.beginPath();
    if (right) {
      g.moveTo(x + w - c, y);
      g.lineTo(x + w, y + c);
    } else {
      g.moveTo(x, y + c);
      g.lineTo(x + c, y);
    }
    g.stroke();
    g.restore();
  }

  private drawStatus(g: CanvasRenderingContext2D, m: FlightModel, c: Combat, s: number): void {
    const bottomY = this.h - 28 * s - this.bottomInset;
    const panelH = 114 * s;
    const panelY = bottomY - panelH;
    const x = 40 * s;
    const y = panelY + 22 * s;
    this.glass(g, 22 * s, panelY, 248 * s, panelH, s);
    // Armour arc: a tick per tenth, what's left, and what a hit took (a
    // white ghost that hangs a beat, then drains)
    const r = 34 * s;
    const ax = x + r;
    const ay = y + r;
    const A0 = Math.PI * 0.75;
    const SPAN = Math.PI * 1.5;
    const R = c.reactor;
    const oc = R.overchargeActive;
    const shieldMode = R.mode === 'SHIELDS';
    const thrustMode = R.mode === 'THRUST';
    const pulse = Math.max(this.modePulse, R.modePulse, R.overchargePulse);
    this.crisp(g, () => {
      g.lineWidth = 1;
      g.strokeStyle = shieldMode ? AMBER : oc ? WHITE : CYAN_DIM;
      for (let i = 0; i <= 10; i++) {
        const a = A0 + (SPAN * i) / 10;
        const r0 = r + 5 * s;
        const r1 = r + (i % 5 === 0 ? 10 : 7.5) * s;
        g.beginPath();
        g.moveTo(ax + Math.cos(a) * r0, ay + Math.sin(a) * r0);
        g.lineTo(ax + Math.cos(a) * r1, ay + Math.sin(a) * r1);
        g.stroke();
      }
      if (shieldMode || oc) {
        const shieldAlpha = 0.62 + 0.38 * Math.sin(this.time * 6) + pulse * 0.25;
        g.save();
        g.globalAlpha *= Math.min(1, shieldAlpha);
        g.strokeStyle = oc ? WHITE : AMBER;
        g.lineWidth = (2.2 + pulse * 0.8) * s;
        g.beginPath();
        g.arc(ax, ay, r + 12 * s, A0, A0 + SPAN);
        g.stroke();
        g.restore();
      }
      g.lineWidth = 4 * s;
      g.strokeStyle = CYAN_FAINT;
      g.beginPath();
      g.arc(ax, ay, r, A0, A0 + SPAN);
      g.stroke();
      const armor = c.armor;
      if (this.armorGhost > armor + 0.002) {
        g.strokeStyle = `rgba(255, 255, 255, ${0.55 + 0.4 * this.armorFlash})`;
        g.beginPath();
        g.arc(ax, ay, r, A0 + SPAN * armor, A0 + SPAN * this.armorGhost);
        g.stroke();
      }
      const low = armor < 0.3;
      const armorColor = low ? RED : armor < 0.6 ? AMBER : CYAN;
      g.strokeStyle = this.armorFlash > 0.5 ? WHITE : armorColor;
      g.beginPath();
      g.arc(ax, ay, r, A0, A0 + SPAN * armor);
      g.stroke();
      // A bright cap on the arc's end
      const ea = A0 + SPAN * armor;
      g.fillStyle = WHITE;
      g.beginPath();
      g.arc(ax + Math.cos(ea) * r, ay + Math.sin(ea) * r, 2.6 * s, 0, Math.PI * 2);
      g.fill();
    });
    const armor = c.armor;
    const low = armor < 0.3;
    const numColor = this.armorFlash > 0 ? RED : low && Math.sin(this.time * 8) > 0 ? RED : WHITE;
    this.text(g, `${Math.round(armor * 100)}`, ax, ay - 2 * s, 20 * s, numColor, 'center', MONO, r * 1.5);
    this.text(g, shieldMode ? 'SHIELD +' : 'ARMOR', ax, ay + 16 * s, 7.5 * s, shieldMode ? AMBER : oc ? WHITE : CYAN_LABEL, 'center', JARVIS, r * 1.7);
    // Reserves: a diamond per reboot left, in the arc's open foot
    this.crisp(g, () => {
      for (let i = 0; i < RESERVES; i++) {
        const px = ax + (i - (RESERVES - 1) / 2) * 11 * s;
        const py = ay + 28 * s;
        const d = 3.5 * s;
        g.beginPath();
        g.moveTo(px, py - d);
        g.lineTo(px + d, py);
        g.lineTo(px, py + d);
        g.lineTo(px - d, py);
        g.closePath();
        if (i < c.reserves) {
          g.fillStyle = c.reserves === 1 ? AMBER : CYAN;
          g.fill();
        } else {
          g.strokeStyle = CYAN_FAINT;
          g.lineWidth = 1.2 * s;
          g.stroke();
        }
      }
    });
    // Thrust: segments filling (eased) to the throttle, the leading one lit;
    // on boost they shimmer amber; in THRUST mode they glow electric cyan/white
    const bx = x + r * 2 + 24 * s;
    this.text(g, thrustMode ? 'THRUST +' : 'THRUST', bx, y - 6 * s, 8 * s, oc || thrustMode ? WHITE : CYAN_LABEL, 'left', JARVIS, 78 * s);
    this.text(g, `${Math.round(this.thrustShown * 100)}%`, bx + 118 * s, y - 6 * s, 9 * s, oc || thrustMode ? WHITE : CYAN, 'right', MONO, 36 * s);
    const N = 20;
    const lit = this.thrustShown * N;
    this.crisp(g, () => {
      for (let i = 0; i < N; i++) {
        const on = i < lit;
        const lead = on && i + 1 >= lit;
        const hi = i > 13;
        let col = on
          ? hi
            ? oc
              ? WHITE
              : thrustMode
                ? WHITE
                : AMBER
            : oc
              ? WHITE
              : thrustMode
                ? 'rgba(170, 248, 255, 0.98)'
                : CYAN
          : thrustMode || oc
            ? 'rgba(126, 232, 255, 0.28)'
            : CYAN_FAINT;
        if (on && (m.boosting || thrustMode || oc) && Math.sin(this.time * 18 - i * 0.7) > 0.3) col = WHITE;
        if (lead) col = WHITE;
        g.fillStyle = col;
        const sh = (8 + (i / N) * 6) * s;
        g.fillRect(bx + i * 6 * s, y + 20 * s - sh, 4 * s, sh);
      }
      if (thrustMode || oc) {
        g.fillStyle = oc ? WHITE : CYAN;
        g.fillRect(bx, y + 22 * s, 118 * s, 1.5 * s);
      }
    });
    const falling = !m.grounded && m.freefall > 0.35;
    const hovering = !m.grounded && !falling && m.flightness < 0.5;
    const hoverVert = hovering ? (m.vel.y > 2.5 ? 'ASCEND' : m.vel.y < -2.5 ? 'DESCEND' : '') : '';
    const cmd = m.boosting
      ? 'BOOST'
      : m.grounded
        ? 'GROUND'
        : falling
          ? m.fallTuck > 0.35
            ? 'FREE FALL · DIVE'
            : 'FREE FALL'
          : hovering
            ? hoverVert
              ? `HOVER · ${hoverVert}`
              : 'HOVER'
            : `CRUISE ${Math.round((m.speedCmd / CRUISE_MAX) * 100)}%`;
    this.text(g, cmd, bx, y + 38 * s, 12 * s, m.boosting || falling ? AMBER : WHITE, 'left', MONO, 262 * s - bx);
    if (c.lost || c.down > 0) {
      this.text(g, c.lost ? 'SUIT OFFLINE' : 'POWER REBOOT', bx, y + 58 * s, 9 * s, RED, 'left', MONO, 262 * s - bx);
    } else if (m.icing > 0.01) {
      this.text(g, `ICING ${Math.round(m.icing * 100)}%`, bx, y + 58 * s, 9 * s, AMBER, 'left', MONO, 262 * s - bx);
    } else if (falling) {
      this.text(g, `BOOTS CUT · ${Math.max(0, Math.round(-m.vel.y))} M/S`, bx, y + 58 * s, 9 * s, AMBER, 'left', MONO, 262 * s - bx);
    } else if (hoverVert === 'DESCEND') {
      this.text(g, '2×Q FREE FALL', bx, y + 58 * s, 9 * s, CYAN_DIM, 'left', MONO, 262 * s - bx);
    } else if (m.grounded) {
      // (Mach reads under the airspeed tape: not repeated here)
      this.text(g, 'STANDING BY', bx, y + 58 * s, 9 * s, CYAN_LABEL, 'left', MONO, 262 * s - bx);
    }
  }

  /**
   * Diegetic Arc Reactor power-allocation widget: active mode badge
   * (`BAL` / `THR` / `WPN` / `SHD` / `400%`), 3-way routing bars, sweeping
   * wrist laser cutter readiness, and the 400% overcharge capacitor meter.
   */
  private drawReactor(g: CanvasRenderingContext2D, c: Combat, s: number): void {
    const R = c.reactor;
    const W = c.weapons;
    // Stacked above the status (thrust) card, same column and width
    const x0 = 22 * s;
    const panelW = 248 * s;
    const panelH = 114 * s;
    const y0 = this.h - 28 * s - this.bottomInset - 114 * s - 8 * s - panelH;
    this.glass(g, x0, y0, panelW, panelH, s);

    const oc = R.overchargeActive;
    const pulse = oc ? 0.65 + 0.35 * Math.sin(this.time * 16) : 1;
    const modeCol = oc
      ? WHITE
      : R.mode === 'THRUST'
        ? CYAN
        : R.mode === 'WEAPONS'
          ? RED
          : R.mode === 'SHIELDS'
            ? AMBER
            : CYAN;

    // Mode flash highlight on switch or overcharge surge
    const flash = Math.max(R.modePulse * 0.35, R.overchargePulse * 0.65);
    if (flash > 0.01) {
      g.save();
      g.shadowBlur = 0;
      g.fillStyle = oc ? `rgba(180, 240, 255, ${flash * 0.35})` : `rgba(126, 232, 255, ${flash * 0.25})`;
      g.fillRect(x0 + 2 * s, y0 + 2 * s, panelW - 4 * s, panelH - 4 * s);
      g.restore();
    }

    const px = x0 + 10 * s;
    const rx = x0 + panelW - 10 * s;
    this.text(g, 'REACTOR', px, y0 + 12 * s, 7.5 * s, CYAN_LABEL, 'left', JARVIS, (rx - px) * 0.45);
    g.save();
    g.globalAlpha *= pulse;
    this.text(g, R.displayCode, rx, y0 + 12 * s, 9.5 * s, modeCol, 'right', JARVIS, (rx - px) * 0.52);
    g.restore();

    // 3-way live power allocation bars
    const levels = R.axisLevels;
    const axes: ReadonlyArray<{ key: string; label: string; level: number; active: boolean; color: string }> = [
      { key: '1', label: 'THR', level: levels.thrust, active: oc || R.mode === 'THRUST', color: oc ? WHITE : CYAN },
      { key: '2', label: 'WPN', level: levels.weapons, active: oc || R.mode === 'WEAPONS', color: oc ? WHITE : RED },
      { key: '3', label: 'SHD', level: levels.shields, active: oc || R.mode === 'SHIELDS', color: oc ? WHITE : AMBER },
    ];
    const barX = px + 44 * s;
    const barW = panelW - 64 * s;
    axes.forEach((ax, i) => {
      const ay = y0 + (28 + i * 14) * s;
      this.text(g, `${ax.key} ${ax.label}`, px, ay, 8 * s, ax.active ? ax.color : CYAN_DIM, 'left', MONO, barX - px - 4 * s);
      this.meterBar(g, barX, ay - 2.5 * s, barW, 5 * s, ax.level, ax.active ? ax.color : ax.level < 0.5 ? CYAN_DIM : CYAN);
    });

    // Wrist laser cutter / War Machine dual-gauntlet flak sweep readiness ([C])
    const isWM = W.variant === 'warmachine';
    const cy = y0 + 73 * s;
    const cutStatus = W.laserCutterActive
      ? isWM ? 'SWEEPING' : 'SLICING'
      : W.laserCutterReady
        ? 'READY'
        : W.laserCutterCooldown > 0
          ? `COOL ${W.laserCutterCooldown.toFixed(1)}s`
          : 'HOT';
    const cutCol = W.laserCutterActive ? WHITE : W.laserCutterReady ? (isWM ? AMBER : RED) : W.laserCutterCooldown > 0 ? CYAN_DIM : AMBER;
    this.text(g, isWM ? 'C · FLAK SWEEP' : 'C · LASER', px, cy, 7.5 * s, CYAN_LABEL, 'left', JARVIS, (rx - px) * 0.56);
    this.text(g, cutStatus, rx, cy, 8.5 * s, cutCol, 'right', MONO, (rx - px) * 0.4);

    // Overcharge capacitor bar (0–100% -> 400% surge countdown, or post-surge lockout cooldown)
    const oy = y0 + 91 * s;
    const cooling = !oc && R.overchargeCooldown > 0;
    const ocLabel = oc
      ? `400%  ${R.overchargeRemaining.toFixed(1)}s`
      : cooling
        ? `COOL ${R.overchargeCooldown.toFixed(1)}s`
        : `${Math.round(R.overcharge * 100)}%`;
    const ocVal = oc || !cooling
      ? THREE.MathUtils.clamp(R.overcharge, 0, 1)
      : THREE.MathUtils.clamp(R.overchargeCooldown / Math.max(0.1, R.overchargeCooldownDuration), 0, 1);
    const ocTextCol = oc ? WHITE : cooling ? CYAN_DIM : R.overcharge > 0.75 ? AMBER : CYAN;
    const ocBarCol = oc ? WHITE : cooling ? 'rgba(126, 210, 255, 0.42)' : R.overcharge > 0.75 ? AMBER : CYAN;
    this.text(g, 'OVERCHARGE', px, oy, 7 * s, oc ? WHITE : CYAN_LABEL, 'left', JARVIS, (rx - px) * 0.5);
    this.text(g, ocLabel, rx, oy, 8.5 * s, ocTextCol, 'right', MONO, (rx - px) * 0.46);
    this.meterBar(g, px, oy + 9 * s, panelW - 20 * s, 4 * s, ocVal, ocBarCol, cooling ? 'rgba(126, 210, 255, 0.1)' : CYAN_FAINT);
  }

  private drawWeapons(g: CanvasRenderingContext2D, c: Combat, s: number): void {
    const W = c.weapons;
    const panelW = 200 * s;
    const panelH = 172 * s;
    const bottomY = this.h - 28 * s - this.bottomInset;
    const x0 = this.w - 22 * s - panelW;
    const y0 = bottomY - panelH;
    const x = this.w - 36 * s;
    const rowLeft = x0 + 14 * s;
    const rowW = x - rowLeft;
    let y = y0 + 20 * s;
    this.glass(g, x0, y0, panelW, panelH, s, true);
    // A row lights up as its state changes (`key`: what counts as a change; defaults to the value)
    const row = (label: string, value: string, color: string, extra?: (bx: number, by: number, bw: number) => void, key = value) => {
      let st = this.rowState.get(label);
      if (!st) this.rowState.set(label, (st = { key, t: -99 }));
      else if (st.key !== key) {
        st.key = key;
        st.t = this.time;
      }
      const flash = Math.max(0, 1 - (this.time - st.t) / 0.6);
      if (flash > 0) {
        g.save();
        g.shadowBlur = 0;
        g.fillStyle = `rgba(126, 232, 255, ${0.2 * flash})`;
        g.fillRect(rowLeft - 6 * s, y - 9 * s, rowW + 12 * s, 21 * s);
        g.fillStyle = `rgba(235, 250, 255, ${flash})`;
        g.fillRect(rowLeft - 6 * s, y - 9 * s, 2 * s, 21 * s);
        g.restore();
      }
      this.text(g, label, rowLeft, y, 7.5 * s, CYAN_LABEL, 'left', JARVIS, rowW * 0.52);
      this.text(g, value, x, y, 10.5 * s, color, 'right', MONO, rowW * 0.44);
      if (extra) this.crisp(g, () => extra(rowLeft, y + 9 * s, rowW));
      y += 26 * s;
    };
    const isWM = W.variant === 'warmachine';
    const primaryOn = isWM ? W.cannonsFiring : W.repulsorBusy;
    row(isWM ? '20MM CANNONS' : 'REPULSORS', primaryOn ? 'FIRING' : 'READY', primaryOn ? WHITE : isWM ? AMBER : CYAN);
    // Pods: Mk III 4+4 internal traps vs War Machine 6-tube left-shoulder box pod
    row(isWM ? 'SHOULDER POD' : 'MISSILES', `${W.rockets}/${W.rocketCapacity}`, W.rockets ? (isWM ? AMBER : CYAN) : RED, (bx, by, bw) => {
      if (isWM) {
        const cap = W.rocketCapacity;
        const step = bw / cap;
        for (let i = 0; i < cap; i++) {
          g.fillStyle = i < W.rockets ? AMBER : CYAN_FAINT;
          g.fillRect(bx + i * step, by, Math.max(4 * s, step - 6 * s), 3 * s);
        }
      } else {
        const perPod = MINI_ROCKETS / 2;
        const podGap = 12 * s;
        const podW = (bw - podGap) / 2;
        const step = podW / perPod;
        for (let p = 0; p < 2; p++) {
          for (let i = 0; i < perPod; i++) {
            g.fillStyle = i < W.pods[p] ? CYAN : CYAN_FAINT;
            g.fillRect(bx + p * (podW + podGap) + i * step, by, Math.max(4 * s, step - 4 * s), 3 * s);
          }
        }
      }
    });
    // Spacebar special: Mk III Unibeam vs War Machine Auto-Lock Shoulder M134 Vulcan
    const heat = W.unibeamHeat;
    const over = W.unibeamOverheat;
    const blink = Math.sin(this.time * 10) > 0;
    if (isWM) {
      const gunText = over
        ? 'OVERHEAT'
        : W.minigunFiring
          ? W.minigunTarget ? 'AUTO-FIRE' : 'FIRING'
          : W.minigunSpool > 0.05
            ? `SPOOL ${Math.round(W.minigunSpool * 100)}%`
            : heat > 0.02
              ? `COOL ${Math.round(heat * 100)}°`
              : W.minigunTarget ? 'LOCKED' : 'READY';
      const gunColor = over ? (blink ? RED : AMBER) : W.minigunFiring ? WHITE : W.minigunTarget ? AMBER : CYAN;
      const gunKey = over ? 'over' : W.minigunFiring ? 'fire' : W.minigunSpool > 0.05 ? 'spool' : heat > 0.02 ? 'cool' : W.minigunTarget ? 'lock' : 'ready';
      row('VULCAN M134', gunText, gunColor, (bx, by, bw) => {
        this.meterBar(g, bx, by, bw, 3 * s, heat, over ? RED : heat > 0.8 ? RED : heat > 0.5 ? AMBER : W.minigunFiring ? WHITE : AMBER);
        g.fillStyle = CYAN_DIM;
        g.fillRect(bx + bw * 0.35 - 0.5 * s, by - 2 * s, 1 * s, 7 * s);
      }, gunKey);
    } else {
      const ubText = over ? 'OVERHEAT' : W.unibeamOn ? 'DISCHARGE' : W.unibeamCharge > 0 ? `CHARGE ${Math.round(W.unibeamCharge * 100)}%` : heat > 0.02 ? `COOL ${Math.round(heat * 100)}°` : 'READY';
      const ubColor = over ? (blink ? RED : AMBER) : W.unibeamOn ? WHITE : CYAN;
      const ubKey = over ? 'over' : W.unibeamOn ? 'on' : W.unibeamCharge > 0 ? 'charge' : heat > 0.02 ? 'cool' : 'ready';
      row('UNIBEAM', ubText, ubColor, (bx, by, bw) => {
        this.meterBar(g, bx, by, bw, 3 * s, heat, over ? RED : heat > 0.8 ? RED : heat > 0.55 ? AMBER : W.unibeamOn ? WHITE : CYAN);
        // Where the lockout releases
        g.fillStyle = CYAN_DIM;
        g.fillRect(bx + bw * 0.35 - 0.5 * s, by - 2 * s, 1 * s, 7 * s);
      }, ubKey);
    }
    row(isWM ? 'CHAFF' : 'FLARES', `${W.flares}`, W.flareCooldown > 0 ? CYAN_DIM : CYAN);
    const atBusy = W.launcherQueue.length > 0;
    row(isWM ? 'BUNKER BUST' : 'AT PODS', atBusy ? `FIRING ${W.launcherQueue.length}` : W.launcherAmmo ? `${W.launcherAmmo} RDS` : 'RELOAD', atBusy ? WHITE : W.launcherAmmo ? (isWM ? AMBER : CYAN) : RED, (bx, by, bw) => {
      const podGap = 12 * s;
      const podW = (bw - podGap) / 2;
      const step = podW / LAUNCHER_PER_ARM;
      for (let p = 0; p < 2; p++) {
        for (let i = 0; i < LAUNCHER_PER_ARM; i++) {
          g.fillStyle = i < W.launcherRounds[p] ? AMBER : CYAN_FAINT;
          g.fillRect(bx + p * (podW + podGap) + i * step, by, Math.max(4 * s, step - 3 * s), 3 * s);
        }
      }
    });
    const hp = c.houseParty;
    const hpText = hp.hotSwapActive
      ? 'HOT-SWAP'
      : hp.activeCount > 0
        ? `${hp.activeCount} ACTIVE ${Math.ceil(hp.maxRemaining)}S`
        : hp.cooldown > 0
          ? `COOL ${Math.ceil(hp.cooldown)}S`
          : 'READY [P]';
    const hpColor = hp.hotSwapActive ? AMBER : hp.activeCount > 0 ? WHITE : hp.cooldown > 0 ? CYAN_DIM : CYAN;
    const hpKey = hp.hotSwapActive ? 'swap' : hp.activeCount > 0 ? 'on' : hp.cooldown > 0 ? 'cool' : 'ready';
    row('HOUSE PARTY', hpText, hpColor, undefined, hpKey);
  }

  private ensureRadarCache(R: number, s: number): void {
    const key = `${Math.round(R * 10)}:${Math.round(this.dpr * 100)}`;
    if (this.radarCacheKey === key && this.radarBaseCanvas && this.radarSweepCanvas) return;
    this.radarCacheKey = key;
    const pad = Math.ceil(R + 10 * s);
    this.radarCachePad = pad;
    const dim = Math.max(2, Math.round(pad * 2 * this.dpr));
    // 1. Static base: glass disc, range rings, crosshairs, and 36 batched bezel ticks
    const base = this.radarBaseCanvas ?? document.createElement('canvas');
    base.width = base.height = dim;
    this.radarBaseCanvas = base;
    const bg = base.getContext('2d')!;
    bg.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    bg.clearRect(0, 0, pad * 2, pad * 2);
    const disc = bg.createRadialGradient(pad, pad, 0, pad, pad, R + 6 * s);
    disc.addColorStop(0, 'rgba(2, 14, 24, 0.12)');
    disc.addColorStop(1, GLASS);
    bg.fillStyle = disc;
    bg.beginPath();
    bg.arc(pad, pad, R + 6 * s, 0, Math.PI * 2);
    bg.fill();
    bg.strokeStyle = CYAN_FAINT;
    bg.lineWidth = 1;
    for (const k of [1, 0.66, 0.33]) {
      bg.beginPath();
      bg.arc(pad, pad, R * k, 0, Math.PI * 2);
      bg.stroke();
    }
    bg.beginPath();
    bg.moveTo(pad - R, pad);
    bg.lineTo(pad + R, pad);
    bg.moveTo(pad, pad - R);
    bg.lineTo(pad, pad + R);
    bg.stroke();
    bg.strokeStyle = CYAN_DIM;
    bg.beginPath();
    for (let i = 0; i < 36; i++) {
      const a = (i * Math.PI) / 18;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const r1 = R + (i % 9 === 0 ? 7 : 4) * s;
      bg.moveTo(pad + ca * (R + 2 * s), pad + sa * (R + 2 * s));
      bg.lineTo(pad + ca * r1, pad + sa * r1);
    }
    bg.stroke();
    // 2. Pre-baked conic sweep wedge + leading edge (rotated per frame via drawImage)
    const sweep = this.radarSweepCanvas ?? document.createElement('canvas');
    sweep.width = sweep.height = dim;
    this.radarSweepCanvas = sweep;
    const sg = sweep.getContext('2d')!;
    sg.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    sg.clearRect(0, 0, pad * 2, pad * 2);
    const grad = sg.createConicGradient?.(-0.9, pad, pad);
    if (grad) {
      grad.addColorStop(0, 'rgba(126,232,255,0)');
      grad.addColorStop(0.142, 'rgba(126,232,255,0.22)');
      grad.addColorStop(0.144, 'rgba(126,232,255,0)');
      sg.fillStyle = grad;
      sg.beginPath();
      sg.arc(pad, pad, R, 0, Math.PI * 2);
      sg.fill();
    }
    sg.strokeStyle = CYAN;
    sg.lineWidth = 1;
    sg.beginPath();
    sg.moveTo(pad, pad);
    sg.lineTo(pad + R, pad);
    sg.stroke();
  }

  private drawRadar(g: CanvasRenderingContext2D, cam: THREE.PerspectiveCamera, m: FlightModel, c: Combat, s: number): void {
    const R = 62 * s;
    const col = this.rightColumn(s);
    const x = col.right - col.width / 2;
    const y = 40 * s + R;
    const range = 7000;
    this.ensureRadarCache(R, s);
    const pad = this.radarCachePad;
    const SWEEP = 1.4;
    const sw = (this.time * SWEEP) % (Math.PI * 2);
    if (this.radarBaseCanvas) g.drawImage(this.radarBaseCanvas, x - pad, y - pad, pad * 2, pad * 2);
    if (this.radarSweepCanvas) {
      g.save();
      g.translate(x, y);
      g.rotate(sw);
      g.drawImage(this.radarSweepCanvas, -pad, -pad, pad * 2, pad * 2);
      g.restore();
    }
    this.crisp(g, () => {
      // How long since the sweep last passed a point (s): blips flare, then fade
      const swept = (px: number, py: number) => {
        const a = Math.atan2(py - y, px - x);
        return ((((sw - a) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)) / SWEEP;
      };
      const f = cam.getWorldDirection(this._v);
      const hdg = Math.atan2(f.x, -f.z);
      const place = (p: THREE.Vector3) => {
        const dx = p.x - m.pos.x;
        const dz = p.z - m.pos.z;
        // Heading-up: rotate world into the camera's heading
        const rx = dx * Math.cos(hdg) + dz * Math.sin(hdg);
        const ry = dx * Math.sin(hdg) - dz * Math.cos(hdg);
        const d = Math.hypot(rx, ry);
        const k = Math.min(1, d / range);
        return { px: x + (rx / Math.max(d, 1)) * k * R, py: y - (ry / Math.max(d, 1)) * k * R };
      };
      const plot = (p: THREE.Vector3, color: string, size: number, tri = false) => {
        const { px, py } = place(p);
        const since = swept(px, py);
        g.save();
        g.globalAlpha *= 0.35 + 0.65 * Math.exp(-since * 1.4);
        if (since < 0.5) {
          // (a ping ring thrown off as the sweep crosses it)
          g.save();
          g.globalAlpha *= 1 - since / 0.5;
          g.strokeStyle = color;
          g.lineWidth = 1;
          g.beginPath();
          g.arc(px, py, size + since * 16 * s, 0, Math.PI * 2);
          g.stroke();
          g.restore();
        }
        g.fillStyle = color;
        if (tri) {
          g.beginPath();
          g.moveTo(px, py - size);
          g.lineTo(px - size, py + size);
          g.lineTo(px + size, py + size);
          g.fill();
        } else g.fillRect(px - size / 2, py - size / 2, size, size);
        g.restore();
      };
      // The pad: the same open diamond as its marker in the world, pinned to the rim when out of range
      if (this.pad) {
        const { px, py } = place(this.pad);
        const k = 4.5 * s;
        // Taking fire, it flashes the house's alarm colour and throws off a shock ring: one glance gives its bearing
        const alert = c.wave >= 0 && this.houseAlert > 0;
        const alarm = c.houseHp < 0.3 ? RED : AMBER;
        if (alert && this.housePing > 0) {
          g.save();
          g.globalAlpha *= this.housePing;
          g.strokeStyle = alarm;
          g.lineWidth = 1.2;
          g.beginPath();
          g.arc(px, py, k + (1 - this.housePing) * 16 * s, 0, Math.PI * 2);
          g.stroke();
          g.restore();
        }
        g.strokeStyle = !alert ? CYAN : c.houseFlash > 0.5 ? WHITE : Math.sin(this.time * 10) > 0 ? alarm : CYAN;
        g.lineWidth = alert ? 1.8 : 1.2;
        g.beginPath();
        g.moveTo(px, py - k);
        g.lineTo(px + k, py);
        g.lineTo(px, py + k);
        g.lineTo(px - k, py);
        g.closePath();
        g.stroke();
      }
      for (const h of c.targets()) if (h.alive) plot(h.pos, isAircraft(h.kind) ? RED : AMBER, (h.kind === 'bomber' ? 6 : 4) * s, !isAircraft(h.kind));
      for (const w of c.houseParty.wingmen) if (!w.done) plot(w.pos, CYAN, 4.5 * s);
      if (c.houseParty.hotSwapActive) plot(c.houseParty.podPos, WHITE, 5 * s);
      for (const ms of c.threats()) plot(ms.pos, WHITE, 3 * s);
      for (const ms of c.missiles.strikes()) plot(ms.pos, AMBER, 2.5 * s);
      // The other pilot: their own chevron, green as a wingman, red as a duel's foe
      if (this.peer) {
        const { px, py } = place(this.peer.pos);
        const k = 5 * s;
        g.fillStyle = this.peer.foe ? RED : PEER_GREEN;
        g.beginPath();
        g.moveTo(px, py - k);
        g.lineTo(px + k * 0.8, py + k * 0.7);
        g.lineTo(px, py + k * 0.25);
        g.lineTo(px - k * 0.8, py + k * 0.7);
        g.closePath();
        g.fill();
      }
      g.fillStyle = WHITE;
      g.beginPath();
      g.moveTo(x, y - 6 * s);
      g.lineTo(x - 4 * s, y + 4 * s);
      g.lineTo(x + 4 * s, y + 4 * s);
      g.fill();
      // North on the rim (the scope turns with the heading), and the range it shows
      const n = place(this._v2.set(m.pos.x, 0, m.pos.z - range * 2));
      const na = Math.atan2(n.py - y, n.px - x);
      g.strokeStyle = WHITE;
      g.lineWidth = 1.6;
      g.beginPath();
      g.moveTo(x + Math.cos(na) * (R - 3 * s), y + Math.sin(na) * (R - 3 * s));
      g.lineTo(x + Math.cos(na) * (R + 7 * s), y + Math.sin(na) * (R + 7 * s));
      g.stroke();
      this.text(g, 'N', x + Math.cos(na) * (R - 10 * s), y + Math.sin(na) * (R - 10 * s), 7 * s, CYAN_LABEL, 'center', JARVIS);
    });
    this.text(g, `${range / 1000} KM`, x + R * 0.8, y + R * 0.94, 6.5 * s, CYAN_LABEL, 'left', MONO);
    this.drawRadarStack(g, c, x, y + R + 12 * s, s);
  }

  /**
   * The top-right column: the radar, and under it one plate of glass that
   * holds, top to bottom, the house (once a run is going: it's what ends
   * the run, so it comes first), a row of the wave / kills / hostiles, and
   * the call for the next wave. A duel puts its score there instead. Laid
   * out from what's showing, and where it ends is kept for whatever sits
   * under it (the FPS meter on a narrow screen).
   */
  private drawRadarStack(g: CanvasRenderingContext2D, c: Combat, cx: number, top: number, s: number): void {
    const { width: W } = this.rightColumn(s);
    const x0 = cx - W / 2;
    const pad = 10 * s;
    const inner = W - 2 * pad;
    const duel = this.duel;
    const run = c.wave >= 0;
    let alive = 0;
    for (let i = 0; i < c.hostiles.length; i++) if (c.hostiles[i].alive) alive++;
    const due = c.autoWaveIn;
    const prompt = !duel && !alive && c.waveReady;
    const diff = c.difficulty ?? 'standard';
    const diffTier = !duel && diff !== 'standard' ? diff : null;
    const HOUSE_H = 40 * s;
    const DIFF_H = diffTier ? 17 * s : 0;
    const TALLY_H = 30 * s;
    const DUEL_H = 48 * s;
    const PROMPT_H = (due !== null ? 26 : 16) * s;
    const H = (duel ? DUEL_H : (run ? HOUSE_H : 0) + DIFF_H + TALLY_H + (prompt ? PROMPT_H : 0)) + 4 * s;
    this.glass(g, x0, top, W, H, s, true);
    this.stackBottom = top + H;
    const pop = 1 + 0.45 * this.killPop * this.killPop;
    if (duel) {
      this.text(g, `DUEL · ${duel.foe}`, x0 + pad, top + 11 * s, 8 * s, RED, 'left', JARVIS, inner);
      g.save();
      g.translate(cx, top + 27 * s);
      g.scale(pop, pop);
      this.text(g, `YOU ${duel.me}  –  ${duel.them}`, 0, 0, 12 * s, this.killFlash > 0 ? WHITE : CYAN, 'center', MONO, inner);
      g.restore();
      this.text(g, 'FIRST TO DOWN THE OTHER SCORES', cx, top + 42 * s, 6 * s, CYAN_LABEL, 'center', JARVIS, inner);
      return;
    }
    let y = top;
    if (run) {
      this.drawHouseModule(g, c, x0, y, W, s);
      y += HOUSE_H;
      this.crisp(g, () => {
        g.fillStyle = CYAN_FAINT;
        g.fillRect(x0 + pad, y, inner, 1);
      });
    }
    if (diffTier) {
      const isAce = diffTier === 'ace';
      const badgeText = isAce ? 'ACE' : 'VETERAN';
      const badgeColor = isAce ? '#ff4c44' : '#ffb84d';
      const badgeFill = isAce ? 'rgba(255, 76, 68, 0.16)' : 'rgba(255, 184, 77, 0.14)';
      const badgeBorder = isAce ? 'rgba(255, 76, 68, 0.55)' : 'rgba(255, 184, 77, 0.55)';
      const by = y + 8.5 * s;
      const bw = 64 * s;
      const bh = 11 * s;
      const bx = x0 + W - pad - bw;
      this.text(g, 'THREAT TIER', x0 + pad, by, 6.5 * s, CYAN_LABEL, 'left', JARVIS, inner - bw - 6 * s);
      this.crisp(g, () => {
        g.fillStyle = badgeFill;
        g.fillRect(bx, by - bh / 2, bw, bh);
        g.strokeStyle = badgeBorder;
        g.lineWidth = 1;
        g.strokeRect(bx, by - bh / 2, bw, bh);
      });
      this.text(g, badgeText, bx + bw / 2, by, 7 * s, badgeColor, 'center', JARVIS, bw - 4 * s);
      y += DIFF_H;
      this.crisp(g, () => {
        g.fillStyle = CYAN_FAINT;
        g.fillRect(x0 + pad, y, inner, 1);
      });
    }
    // Wave, kills, hostiles: three cells, a small label over each number
    const cell = inner / 3;
    const ly = y + 10 * s;
    const vy = y + 22 * s;
    const cells: Array<[string, string, string]> = [
      run ? ['WAVE', `${c.wave + 1}`, CYAN] : ['FLIGHT', 'FREE', CYAN],
      ['KILLS', `${c.kills}`, this.killFlash > 0 ? WHITE : CYAN],
      ['HOSTILES', `${alive}`, alive ? RED : CYAN_DIM],
    ];
    cells.forEach(([label, value, color], i) => {
      const mx = x0 + pad + cell * (i + 0.5);
      this.text(g, label, mx, ly, 6.5 * s, CYAN_LABEL, 'center', JARVIS, cell - 4 * s);
      g.save();
      g.translate(mx, vy);
      // (the kill count pops on a kill)
      if (i === 1) g.scale(pop, pop);
      this.text(g, value, 0, 0, 11 * s, color, 'center', MONO, cell - 4 * s);
      g.restore();
    });
    y += TALLY_H;
    if (prompt) {
      // A wave is on offer: a slow pulse, and the countdown once a run is going
      this.crisp(g, () => {
        g.fillStyle = CYAN_FAINT;
        g.fillRect(x0 + pad, y, inner, 1);
      });
      g.save();
      g.globalAlpha *= 0.55 + 0.45 * Math.sin(this.time * 3);
      this.text(g, `${this.waveKey} — CALL WAVE ${c.wave + 2}`, cx, y + 9 * s, 8.5 * s, AMBER, 'center', JARVIS, inner);
      g.restore();
      if (due !== null) this.text(g, `INBOUND IN ${Math.ceil(due)}`, cx, y + 20 * s, 8 * s, AMBER, 'center', JARVIS, inner);
    }
  }

  /**
   * What's left of the house, once a run is going, at the top of the plate
   * under the radar: a segmented bar notched where JARVIS calls the damage
   * (75 / 50 / 25%), what the last salvo took hanging on it before it drains,
   * the CIWS battery's pips, and a status line that goes from quiet to
   * UNDER FIRE to a pulsing CRITICAL.
   */
  private drawHouseModule(g: CanvasRenderingContext2D, c: Combat, x0: number, y0: number, W: number, s: number): void {
    const hp = c.houseHp;
    const crit = hp < 0.3;
    const tone = houseTone(hp);
    const flash = c.houseFlash > 0.5;
    const col = flash ? WHITE : tone;
    const pulse = crit ? 0.55 + 0.45 * Math.sin(this.time * 8) : 1;
    const pad = 10 * s;
    const left = x0 + pad;
    const bw = W - 2 * pad;
    const ly = y0 + 10 * s;
    this.text(g, 'MALIBU', left, ly, 8 * s, crit && Math.sin(this.time * 8) > 0 ? RED : CYAN_LABEL, 'left', JARVIS, bw * 0.45);
    // The rooftop battery: a pip a mount, lit while it has rounds in the air
    const mounts = c.houseCiws.activeTurretCount;
    if (mounts > 0) {
      const lw = g.measureText('MALIBU').width;
      const firing = c.houseCiws.roundsInFlight > 0;
      this.crisp(g, () => {
        for (let i = 0; i < mounts; i++) {
          g.fillStyle = firing ? (Math.sin(this.time * 18 + i * 2) > 0 ? WHITE : AMBER) : CYAN;
          g.beginPath();
          g.arc(left + lw + (6 + i * 6) * s, ly, 1.8 * s, 0, Math.PI * 2);
          g.fill();
        }
      });
    }
    this.text(g, `${Math.ceil(hp * 100)}%`, x0 + W - pad, ly, 10 * s, col, 'right', MONO, bw * 0.4);
    // The bar: track, the ghost of the last salvo, what's left, and the callout notches
    const by = y0 + 17 * s;
    const bh = 5.5 * s;
    this.crisp(g, () => {
      g.fillStyle = CYAN_FAINT;
      g.fillRect(left, by, bw, bh);
      if (this.houseGhost > hp + 0.002) {
        g.fillStyle = `rgba(255, ${this.houseGhostHold > 0 ? 255 : 200}, ${this.houseGhostHold > 0 ? 255 : 120}, 0.8)`;
        g.fillRect(left + bw * hp, by, bw * (this.houseGhost - hp), bh);
      }
      g.save();
      g.globalAlpha *= pulse;
      g.fillStyle = col;
      g.fillRect(left, by, bw * hp, bh);
      g.restore();
      g.fillStyle = 'rgba(2, 14, 24, 0.85)';
      for (const q of [0.25, 0.5, 0.75]) g.fillRect(left + bw * q - 0.75 * s, by, 1.5 * s, bh);
      g.fillStyle = CYAN_DIM;
      for (const q of [0.25, 0.5, 0.75]) g.fillRect(left + bw * q - 0.5 * s, by - 2.5 * s, 1 * s, 2 * s);
    });
    // Status: quiet, taking fire, or about to go
    const sy = y0 + 31 * s;
    if (crit) {
      g.save();
      g.globalAlpha *= pulse;
      this.text(g, this.houseAlert > 0 ? 'CRITICAL · UNDER FIRE' : 'CRITICAL', left, sy, 7 * s, RED, 'left', JARVIS, bw);
      g.restore();
    } else if (this.houseAlert > 0 || c.houseUnderFire) {
      if (Math.sin(this.time * 10) > -0.3) this.text(g, 'UNDER FIRE', left, sy, 7 * s, AMBER, 'left', JARVIS, bw);
    } else this.text(g, mounts > 0 ? 'STRUCTURE · CIWS ONLINE' : 'STRUCTURE INTEGRITY', left, sy, 6.5 * s, CYAN_DIM, 'left', JARVIS, bw);
  }

  private drawWarnings(g: CanvasRenderingContext2D, cam: THREE.PerspectiveCamera, m: FlightModel, c: Combat, s: number): void {
    const cx = this.w / 2;
    const cy = this.h / 2;
    const blink = Math.sin(this.time * 14) > 0;
    // Incoming seekers: a chevron toward each and a flashing callout
    const threats = c.threats();
    // The nearest seeker's time to impact: the ring round the sight closes with it
    let tti = Infinity;
    for (const t of threats) {
      const rel = this._v.copy(m.pos).sub(t.pos);
      const d = rel.length();
      const closing = (t.vel.dot(rel) - m.vel.dot(rel)) / Math.max(d, 1e-3);
      if (closing > 1) tti = Math.min(tti, d / closing);
    }
    if (threats.length) {
      const u = Number.isFinite(tti) ? THREE.MathUtils.clamp(tti / 6, 0, 1) : 1;
      const goal = (40 + 110 * u) * s;
      this.threatR = this.threatR > 0 ? this.threatR + (goal - this.threatR) * 0.25 : goal;
      const close = tti < 1.5;
      const pulse = close ? 0.5 + 0.5 * Math.sin(this.time * 30) : 0.7 + 0.3 * Math.sin(this.time * 8);
      g.save();
      g.strokeStyle = RED;
      g.globalAlpha *= pulse * (Number.isFinite(tti) ? 1 : 0.4);
      g.lineWidth = close ? 2.4 : 1.6;
      // Segments turning against each other, closing to a solid ring at the end
      const gap = 0.35 * u;
      for (let i = 0; i < 6; i++) {
        const a = (i * Math.PI) / 3 + this.time * (i % 2 ? 0.8 : -0.8) * u;
        g.beginPath();
        g.arc(cx, cy, this.threatR, a + gap / 2, a + Math.PI / 3 - gap / 2);
        g.stroke();
      }
      g.restore();
      const ttiText = Number.isFinite(tti) ? `  ${tti.toFixed(1)}s` : '';
      if (blink || close) this.text(g, `${threats.length > 1 ? `MISSILES ×${threats.length}` : 'MISSILE'}${ttiText}`, cx, cy + 88 * s, 16 * s, RED, 'center', JARVIS);
      this.text(g, 'F — FLARES', cx, cy + 108 * s, 9 * s, AMBER, 'center', JARVIS);
      for (const t of threats) {
        const rel = this._v.copy(t.pos).applyMatrix4(cam.matrixWorldInverse);
        const ang = Math.atan2(-rel.y, rel.x);
        const R = 70 * s;
        g.save();
        g.translate(cx + Math.cos(ang) * R, cy + Math.sin(ang) * R);
        g.rotate(ang);
        g.strokeStyle = RED;
        g.lineWidth = 2;
        g.beginPath();
        g.moveTo(-5 * s, -7 * s);
        g.lineTo(4 * s, 0);
        g.lineTo(-5 * s, 7 * s);
        g.stroke();
        g.restore();
      }
    }
    // A seeker pulled off by the flares: the ring blows out white
    if (this.decoyFlash > 0 && this.threatR > 0) {
      const t = 1 - this.decoyFlash;
      g.save();
      g.globalAlpha *= this.decoyFlash;
      g.strokeStyle = WHITE;
      g.lineWidth = 2.5 * this.decoyFlash + 0.5;
      g.beginPath();
      g.arc(cx, cy, this.threatR + t * 90 * s, 0, Math.PI * 2);
      g.stroke();
      g.restore();
    }
    if (!threats.length && this.decoyFlash <= 0) this.threatR = 0;
    // The other pilot has this suit painted: nothing in the air yet
    if (!threats.length && c.netTrackers.length && blink) this.text(g, 'MISSILE LOCK', cx, cy + 88 * s, 16 * s, RED, 'center', JARVIS);
    // The house being shelled: a callout and an amber caret toward each launcher doing it
    const hit = c.wave >= 0 && this.houseAlert > 0;
    if (c.houseUnderFire || hit) {
      const hp = c.houseHp;
      const tone = hp < 0.3 ? RED : AMBER;
      const label = hit ? `HOUSE UNDER FIRE · ${Math.ceil(hp * 100)}%` : 'HOUSE UNDER FIRE';
      // The first second of a volley it holds steady on a strip of glass, so the shake has a reason; then it blinks
      const fresh = hit && this.houseAlert > HOUSE_ALERT - 1.2;
      if (fresh) {
        g.save();
        g.shadowBlur = 0;
        const sw = 230 * s;
        const grad = g.createLinearGradient(cx - sw / 2, 0, cx + sw / 2, 0);
        grad.addColorStop(0, 'rgba(2, 14, 24, 0)');
        grad.addColorStop(0.2, GLASS);
        grad.addColorStop(0.8, GLASS);
        grad.addColorStop(1, 'rgba(2, 14, 24, 0)');
        g.fillStyle = grad;
        g.fillRect(cx - sw / 2, cy - 99 * s, sw, 22 * s);
        g.fillStyle = tone;
        g.fillRect(cx - sw * 0.3, cy - 78 * s, sw * 0.6, 1 * s);
        g.restore();
      }
      if (fresh || blink) this.text(g, label, cx, cy - 88 * s, 13 * s, hit ? tone : AMBER, 'center', JARVIS);
      for (const p of c.shellers()) {
        const rel = this._v.copy(p).applyMatrix4(cam.matrixWorldInverse);
        const ang = Math.atan2(-rel.y, rel.x);
        const R = 82 * s;
        g.save();
        g.translate(cx + Math.cos(ang) * R, cy + Math.sin(ang) * R);
        g.rotate(ang);
        g.strokeStyle = AMBER;
        g.lineWidth = 1.6;
        g.beginPath();
        g.moveTo(-4 * s, -6 * s);
        g.lineTo(4 * s, 0);
        g.lineTo(-4 * s, 6 * s);
        g.stroke();
        g.restore();
      }
    }
    // Hit while it's behind the suit (or off the screen): a chevron at the edge of the sight pointing home
    if (hit && this.pad) this.drawHouseChevron(g, cam, m, c, cx, cy, s);
    if (m.pos.y > m.icingAlt && blink) this.text(g, 'ICE ON THE AIRFOILS', cx, cy - 64 * s, 11 * s, AMBER, 'center', JARVIS);
    // A jammer has the seekers: it can't be painted, so it has to be found and gunned
    if (c.jam > 0.15 && (blink || c.jam < 0.5)) this.text(g, c.jam > 0.6 ? 'SEEKERS JAMMED — GUN THE EMITTER' : 'JAMMING — LOCKS SLOWED', cx, cy - 110 * s, 10 * s, AMBER, 'center', JARVIS);
    if (c.down > 0 && !c.lost) this.text(g, 'POWER FAILURE — REBOOTING', cx, cy - 40 * s, 14 * s, RED, 'center', JARVIS);
  }

  /** The way home to a house under fire, when it isn't on the screen: a pulsing chevron out past the missile ring, with its range. */
  private drawHouseChevron(g: CanvasRenderingContext2D, cam: THREE.PerspectiveCamera, m: FlightModel, c: Combat, cx: number, cy: number, s: number): void {
    const pad = this.pad!;
    const rel = this._v.copy(pad).applyMatrix4(cam.matrixWorldInverse);
    const p = rel.z < 0 ? this.project(pad, cam) : null;
    const M = 24 * s;
    if (p && p.x > M && p.x < this.w - M && p.y > M && p.y < this.h - M) return;
    // (straight behind, the screen-plane direction is unstable: lean it down)
    const ang = Math.hypot(rel.x, rel.y) < 1e-3 ? Math.PI / 2 : Math.atan2(-rel.y, rel.x);
    const R = 132 * s;
    const tone = c.houseHp < 0.3 ? RED : AMBER;
    const d = Math.hypot(m.pos.x - pad.x, m.pos.z - pad.z);
    g.save();
    g.globalAlpha *= (0.6 + 0.4 * Math.sin(this.time * 9)) * Math.min(1, this.houseAlert / 0.5);
    g.save();
    g.translate(cx + Math.cos(ang) * R, cy + Math.sin(ang) * R);
    g.rotate(ang);
    g.strokeStyle = c.houseFlash > 0.5 ? WHITE : tone;
    g.lineWidth = 2.4;
    for (const o of [0, 6 * s]) {
      g.beginPath();
      g.moveTo(-6 * s + o, -8 * s);
      g.lineTo(4 * s + o, 0);
      g.lineTo(-6 * s + o, 8 * s);
      g.stroke();
    }
    g.restore();
    const tx = cx + Math.cos(ang) * (R - 26 * s);
    const ty = cy + Math.sin(ang) * (R - 26 * s);
    this.text(g, 'HOUSE', tx, ty - 5 * s, 8 * s, tone, 'center', JARVIS);
    this.text(g, d < 1000 ? `${Math.round(d)} m` : `${(d / 1000).toFixed(1)} km`, tx, ty + 6 * s, 8 * s, CYAN_DIM, 'center');
    g.restore();
  }

  private drawLines(g: CanvasRenderingContext2D, s: number): void {
    const top = this.bottomInset > 0;
    const size = 12 * s * this.textScale;
    const lh = 17 * s * this.textScale;
    const gap = 9 * s * this.textScale;
    // JARVIS subtitles sit centered on screen, in the channel between the left
    // column (status + reactor) and Weapons, mirrored so the block stays
    // centered; lift above the cards when the viewport is too narrow.
    const sideClear = 286 * s;
    const openChannel = this.w - 2 * sideClear;
    const narrowDesktop = !top && openChannel < 260 * s;
    const x = this.w / 2;
    const maxW = top
      ? Math.max(180 * s, Math.min(520 * s, this.w - 300 * s, 2 * (this.rightColumn(s).left - 16 * s - this.w / 2) - 60 * s))
      : narrowDesktop
        ? Math.max(180 * s, Math.min(520 * s, this.w - 88 * s))
        : Math.min(580 * s, openChannel - 28 * s);
    g.font = `500 ${size}px ${MONO}`;
    let y = top ? 104 * s : narrowDesktop ? this.h - 216 * s : this.h - 46 * s;
    let rowsLeft = 6;
    for (let i = this.lines.length - 1; i >= 0 && rowsLeft > 0; i--) {
      const l = this.lines[i];
      const age = this.time - l.t;
      if (age > 7) continue;
      const newest = i === this.lines.length - 1;
      const fontSpec = `500 ${size}px ${MONO}`;
      g.font = fontSpec;
      const wrapKey = `${fontSpec}:${Math.round(maxW)}`;
      if (l.wrapKey !== wrapKey || !l.wrapRows) {
        l.wrapKey = wrapKey;
        l.wrapRows = this.wrapLine(g, l.text, maxW);
        let maxRowW = 0;
        for (const r of l.wrapRows) maxRowW = Math.max(maxRowW, this.measureWidth(g, fontSpec, r));
        l.wrapWidth = maxRowW;
      }
      let rows = l.wrapRows;
      if (!newest && rows.length > rowsLeft) break;
      if (rows.length > rowsLeft) rows = rows.slice(0, rowsLeft);
      rowsLeft -= rows.length;
      const blockH = (rows.length - 1) * lh;
      // Bottom: the block grows upward from y; top: downward
      const y0 = top ? y : y - blockH;
      const shown = Math.min(l.text.length, Math.floor(age * 55));
      const a = age > 6 ? 1 - (age - 6) : 1;
      g.globalAlpha = this.alpha * a * (newest ? 1 : 0.55);
      if (newest) {
        // A strip of glass under the block (sized to the whole of it, so it
        // doesn't grow as it types), and a block cursor while it does
        const fw = l.wrapWidth ?? 0;
        const left = x - fw / 2;
        g.save();
        g.shadowBlur = 0;
        const grad = g.createLinearGradient(left - 30 * s, 0, left + fw + 30 * s, 0);
        grad.addColorStop(0, 'rgba(2, 14, 24, 0)');
        grad.addColorStop(0.15, GLASS);
        grad.addColorStop(0.85, GLASS);
        grad.addColorStop(1, 'rgba(2, 14, 24, 0)');
        g.fillStyle = grad;
        g.fillRect(left - 30 * s, y0 - 11 * s, fw + 60 * s, blockH + 22 * s);
        g.fillStyle = CYAN;
        g.fillRect(left - 12 * s, y0 - 6 * s, 2 * s, blockH + 12 * s);
        g.restore();
        // Typed row by row from the left of where the whole block will sit, so it doesn't drift
        let budget = JARVIS_TAG.length + shown;
        let cursor: { x: number; y: number } | null = null;
        for (let r = 0; r < rows.length && budget > 0; r++) {
          const typed = rows[r].slice(0, budget);
          const ry = y0 + r * lh;
          this.text(g, typed, left, ry, size, WHITE, 'left');
          cursor = { x: left + this.measureWidth(g, fontSpec, typed), y: ry };
          budget -= rows[r].length + 1;
        }
        if (cursor && (shown < l.text.length || (age < 2.5 && Math.sin(this.time * 9) > 0))) {
          // (crisp: under the HUD's shadow blur the block cursor wore a gray halo)
          const at = cursor;
          this.crisp(g, () => {
            g.fillStyle = CYAN;
            g.fillRect(at.x + 2 * s, at.y - 6 * s, 6 * s, 12 * s);
          });
        }
      } else rows.forEach((r, k) => this.text(g, r, x, y0 + k * lh, size, CYAN_DIM, 'center'));
      y = top ? y0 + blockH + lh + gap : y0 - lh - gap;
    }
    g.globalAlpha = this.alpha;
  }

  /** A JARVIS line, tagged and broken at spaces into rows no wider than maxW (in the current font). */
  private wrapLine(g: CanvasRenderingContext2D, text: string, maxW: number): string[] {
    const words = text.split(' ');
    const rows: string[] = [];
    // Starts one space short, so the join below lands the tag's double space
    let row = JARVIS_TAG.slice(0, -1);
    for (const w of words) {
      const next = `${row} ${w}`;
      if (g.measureText(next).width <= maxW || row === '') row = next;
      else {
        rows.push(row);
        row = w;
      }
    }
    rows.push(row);
    return rows;
  }
}
