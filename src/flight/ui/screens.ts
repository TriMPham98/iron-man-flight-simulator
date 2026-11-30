import './screens.css';
import { DIFFICULTY, DIFFICULTY_ORDER, isDifficultyId, type DifficultyId } from '../combat/difficulty';
import { isTouchDevice } from '../sim/touchMath';
import { HOUSE_REPAIR_COST, MAX_LEVEL, UPGRADES, type RefitRefusal, type Upgrades } from '../sim/upgrades';
import { deviceProfile, type DeviceTier } from '../../scene/deviceProfile';

/**
 * Boot, title and pause screens over the sim: JARVIS-styled, quiet, and out
 * of the way the moment the suit is flying.
 *
 * The pause menu is a holographic panel: resume / camera, the
 * controls reference (ground and flight), audio levels (master, effects,
 * JARVIS's voice) and a graphics preset. The same glass opens as the R&D
 * refit bay on the pad (or with the suit lost): the suit's upgrades,
 * bought a level at a time with the sim held, and nothing else. Mouse, keyboard
 * (arrows, Enter, Esc) and gamepad (D-pad / left stick, A, B, Start) drive
 * both; every setting persists in localStorage. Styles: ./screens.css.
 */

type Row = [key: string, action: string];

/**
 * The controls reference. GROUND = on foot (the movement keys walk; E
 * takes off and they fly), FLIGHT = in the air, ANY TIME = both.
 */
export const CONTROLS: { ground: Row[]; flight: Row[]; combat: Row[]; always: Row[] } = {
  ground: [
    ['MOUSE', 'look · turn'],
    ['W A S D', 'walk · sidestep'],
    ['E', 'take off'],
  ],
  flight: [
    ['MOUSE', 'aim / steer'],
    ['W / S', 'throttle'],
    ['A / D', 'roll · strafe'],
    ['E / Q', 'ascend · descend (glide in flight)'],
    ['2× Q', 'free fall (Q dive · E catch)'],
    ['SHIFT', 'boost'],
    ['X', 'brake (palm jets)'],
    ['2× A / D', 'lateral strafe burst'],
  ],
  combat: [
    ['LMB', 'repulsors / cannons'],
    ['RMB', 'paint · fire rockets'],
    ['SPACE', 'unibeam / Vulcan'],
    ['C', 'wrist laser / flak sweep'],
    ['F', 'flares / chaff'],
    ['G', 'forearm launchers'],
    ['T', 'grapple / throw'],
    ['H', 'thruster punch'],
    ['1–4 / B', 'reactor power / overcharge'],
  ],
  always: [
    ['V', 'camera'],
    ['WHEEL', 'camera distance'],
    ['N', 'call a wave (sky clear)'],
    ['P', 'House Party / hot-swap'],
    ['J', 'missions'],
    ['M', 'multiplayer'],
    ['U', 'R&D refit (on the pad)'],
    ['TAB', 'auto-land (near the pad)'],
    ['ESC', 'pause'],
  ],
};

export type Quality = 'low' | 'medium' | 'high' | 'ultra';
export const QUALITY: Record<Quality, { label: string; note: string }> = {
  low: { label: 'LOW', note: '0.7× res · no shadows · 0× AA' },
  medium: { label: 'MEDIUM', note: '1.0× res · 2× AA' },
  high: { label: 'HIGH', note: '1.25× res · 4× AA' },
  ultra: { label: 'ULTRA', note: 'native · 4× AA' },
};

export interface Settings {
  invertY: boolean;
  sensitivity: number;
  /** Master volume (0–1). */
  volume: number;
  /** Effects volume (0–1). */
  sfx: number;
  quality: Quality;
  /** Combat & mission difficulty tier ('standard' | 'veteran' | 'ace'). */
  difficulty: DifficultyId;
  /** Touch screens: on-screen controls opacity (0.2–1). */
  touchOpacity: number;
  /** Touch screens: stick on the right, buttons on the left. */
  leftHanded: boolean;
  /** The HUD's frame-rate readout (under the radar's left shoulder). */
  showFps: boolean;
  /** Size of the HUD's and the menus' text (1 = as designed; 0.75–1.6). */
  uiScale: number;
}

const DEFAULTS: Settings = { invertY: false, sensitivity: 1, volume: 0.9, sfx: 1, quality: 'ultra', difficulty: 'standard', touchOpacity: 0.75, leftHanded: false, showFps: true, uiScale: 1 };

/** First-run graphics preset: a phone's or tablet's GPU starts lower (the menu still goes up to ULTRA). */
const TIER_QUALITY: Record<DeviceTier, Quality> = { phone: 'medium', tablet: 'high', desktop: 'ultra' };

/** The on-screen controls reference (touch screens, in place of the keys). */
const TOUCH_ROWS: Row[] = [
  ['L STICK', 'throttle · roll / strafe (walk on foot)'],
  ['STICK TO RING', 'boost · take off (on foot)'],
  ['DRAG', 'aim / steer · look'],
  ['LOOK UP / DOWN', 'climb · descend and land (hover)'],
  ['FIRE / MSL / BEAM', 'drag while held to aim'],
  ['BRAKE', 'palm brake · flare to a hover'],
  ['MSL', 'hold to paint, release to fire'],
  ['FLR / POD', 'flares · forearm launchers'],
  ['WAVE', 'call a wave (shows when the sky is clear)'],
  ['LAND', 'auto-land (shows near the pad)'],
  ['REFIT', 'R&D refit (shows on the pad)'],
  ['CAM / ❚❚', 'camera · pause'],
];
const STORE = 'mk3-flight-settings';

/** What the pause menu's buttons do (wired by the app: src/flight/ui/flightSettings.ts). */
export interface PauseActions {
  /** Next camera; returns its name. */
  cycleCamera?: () => string;
  cameraName?: () => string;
  /** Resume without pointer lock (a pad or a key that can't take the lock). */
  forceResume?: () => void;
  /** Open the JARVIS Mission Selector drawer. */
  openMissions?: () => void;
  /** Open the JARVIS Multiplayer Uplink drawer. */
  openMultiplayer?: () => void;
}

/** The R&D refit bay's ledger and gate (wired by the app). */
export interface RefitMenu {
  upgrades: Upgrades;
  /** Why the suit can't be refitted right now, or null when it can. */
  gate(): string | null;
  /** The house, to patch up with R&D: what's left of it (0–1; null when there's no run to repair it for), and putting a share of it back. */
  house?: { hp(): number | null; repair(share: number): void };
}

/** The most of the house one purchase puts back (share of the whole). */
const REPAIR_STEP = 0.25;

/** The repair row's key among the upgrade rows. */
const REPAIR_ROW = 'house-repair';

const REFUSAL: Record<Exclude<RefitRefusal, null>, string> = {
  cost: 'NOT ENOUGH R&D',
  max: 'FULLY UPGRADED',
  locked: 'CLEAR A DEEPER WAVE TO UNLOCK THE NEXT LEVEL',
};

/** The title's quick start: enough to get off the pad (ESC has the rest). */
const TITLE_KEYS: Row[] = [
  ['MOUSE', 'aim'],
  ['W / S', 'throttle'],
  ['E', 'take off · climb'],
  ['LMB', 'repulsors'],
  ['ESC', 'all controls'],
];

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&${{ '&': 'amp', '<': 'lt', '>': 'gt', '"': 'quot' }[c]};`);
const rows = (r: Row[]) => r.map(([k, v]) => `<kbd>${esc(k)}</kbd><span>${esc(v)}</span>`).join('');

export class Screens {
  private readonly root: HTMLElement;
  private readonly boot: HTMLElement;
  private readonly title: HTMLElement;
  private readonly pause: HTMLElement;
  private readonly lines: HTMLElement;
  private readonly bar: HTMLElement;
  private log: string[] = [];
  private readonly listeners: Array<(s: Settings) => void> = [];
  private onResume: () => void = () => {};
  private padRaf = 0;
  private padPrev: boolean[] = [];
  private padRepeat = 0;
  private padAxisHeld = 0;
  private lastFocus: HTMLElement | null = null;
  /** Drops the title's engage listeners. */
  private titleOff: () => void = () => {};
  settings: Settings;
  /** The app's settings hook (kept for the app; others use {@link addSettingsListener}). */
  onSettings: (s: Settings) => void = () => {};
  actions: PauseActions = {};
  private refitMenu: RefitMenu | null = null;
  /** The glass shows the pause menu, or the refit bay. */
  private mode: 'pause' | 'refit' = 'pause';
  /** The bay was opened from the pause menu: Esc / B goes back to it. */
  private refitFromPause = false;
  /** The pause menu's open tab (kept while the bay is up). */
  private tab = 'controls';
  /** The refit's last word (a refusal, a purchase), shown over the tracks. */
  private refitMsg = '';
  /** A touch-first device: tap copy, the touch settings and reference. */
  readonly touch = isTouchDevice();

  /**
   * @param root The UI layer (defaults to #flight-ui).
   * @param opts.embedded Flown into from the workshop: no boot screen.
   */
  constructor(root?: HTMLElement, opts: { embedded?: boolean } = {}) {
    this.root = root ?? document.getElementById('flight-ui')!;
    const saved = (() => {
      try {
        return JSON.parse(localStorage.getItem(STORE) ?? 'null') as Partial<Settings> | null;
      } catch {
        return null;
      }
    })();
    const defaults: Settings = { ...DEFAULTS, quality: TIER_QUALITY[deviceProfile().tier] };
    this.settings = { ...defaults, ...(saved ?? {}) };
    if (!(this.settings.quality in QUALITY)) this.settings.quality = defaults.quality;
    if (!isDifficultyId(this.settings.difficulty)) this.settings.difficulty = defaults.difficulty;
    if (!(this.settings.uiScale >= 0.75 && this.settings.uiScale <= 1.6)) this.settings.uiScale = 1;
    this.root.classList.toggle('touch', this.touch);
    const touchFields = `
                <div class="fp-h" style="margin-top:16px">TOUCH</div>
                <div class="fp-field"><label for="fp-topa">OPACITY</label>
                  <input class="fp-range" id="fp-topa" type="range" min="0.2" max="1" step="0.05" data-k="touchOpacity"><output for="fp-topa"></output></div>
                <div class="fp-field toggle"><span class="lbl" id="fp-lh-l">LEFT-HANDED</span>
                  <button class="fp-switch" role="switch" aria-labelledby="fp-lh-l" data-k="leftHanded"></button></div>`;
    const keyRef = `
                  <section><div class="fp-h">GROUND</div><div class="fp-rows" data-rows="ground">${rows(CONTROLS.ground)}</div>
                    <div class="fp-h" style="margin-top:4px">SYSTEMS</div><div class="fp-rows" data-rows="always">${rows(CONTROLS.always)}</div></section>
                  <section><div class="fp-h">FLIGHT</div><div class="fp-rows" data-rows="flight">${rows(CONTROLS.flight)}</div>
                    <div class="fp-h" style="margin-top:4px">COMBAT &amp; REACTOR</div><div class="fp-rows" data-rows="combat">${rows(CONTROLS.combat)}</div></section>`;
    const touchRef = `
                  <section class="wide"><div class="fp-h">TOUCH</div><div class="fp-rows" data-rows="touch">${rows(TOUCH_ROWS)}</div></section>`;
    // The title carries only what gets the suit off the pad; the full
    // reference lives in the pause menu
    const titleKeys = TITLE_KEYS.map(([k, v]) => `<span><kbd>${esc(k)}</kbd>${esc(v)}</span>`).join('');
    const pct = (k: 'volume' | 'sfx', label: string, id: string) => `
      <div class="fp-field"><label for="${id}">${label}</label>
        <input class="fp-range" id="${id}" type="range" min="0" max="1" step="0.05" data-k="${k}">
        <output for="${id}"></output></div>`;
    this.root.innerHTML = `
      <div class="screen boot"><div class="ring"><div class="core"></div></div><div class="lines"></div><div class="bar"><i></i></div></div>
      <div class="screen title hidden">
        <a class="back" href="/" title="Back to the workshop">&#x2190; WORKSHOP</a>
        <div class="t-main">
          <div class="t-eyebrow"><i class="t-reactor" aria-hidden="true"></i>STARK INDUSTRIES · J.A.R.V.I.S.</div>
          <h1>MARK <em>III</em></h1>
          <div class="t-rule" aria-hidden="true"><i></i></div>
          <div class="sub">FLIGHT · MALIBU · GOLDEN HOUR</div>
          <button class="cta" type="button"><span class="t-cta-label">${this.touch ? 'TAP TO ENGAGE' : 'CLICK TO ENGAGE'}</span><i aria-hidden="true">&#x2192;</i></button>
          <div class="keys">${titleKeys}</div>
        </div>
        <div class="t-status" aria-hidden="true">
          <span><b>34.0259°N</b> 118.7798°W</span><span>ARMOUR <b>100%</b></span><span>REACTOR <b>STABLE</b></span><span class="ok"><i></i>FLIGHT READY</span>
        </div>
      </div>
      <div class="screen pause hidden" role="dialog" aria-modal="true" aria-labelledby="fp-title">
        <div class="fp-scrim" data-act="resume" title="Resume"></div>
        <div class="fp-panel">
          <i class="fp-sweep"></i><i class="fp-sweep2"></i>
          <i class="fp-corner tl"></i><i class="fp-corner tr"></i><i class="fp-corner bl"></i><i class="fp-corner br"></i>
          <header class="fp-head">
            <div class="fp-reactor" aria-hidden="true"></div>
            <div>
              <div class="fp-eyebrow" data-eyebrow>J.A.R.V.I.S. · FLIGHT SYSTEMS</div>
              <h2 id="fp-title">PAUSED</h2>
              <div class="fp-status"><span class="dot"></span>SIM HELD · MK III<span data-rd-sum hidden> · <span data-rd-pts></span> R&amp;D</span><span class="fp-cam"> · <span data-cam-name></span> CAM</span></div>
            </div>
            <button class="fp-btn primary fp-done" data-act="done">DONE <kbd>U</kbd></button>
          </header>
          <div class="fp-body">
            <nav class="fp-nav" aria-label="Pause menu">
              <button class="fp-btn primary" data-act="resume">RESUME <kbd>ESC</kbd></button>
              <button class="fp-btn" data-act="camera">CAMERA <span class="val" data-cam-name></span></button>
              <button class="fp-btn" data-act="missions" hidden>MISSIONS <kbd>J</kbd></button>
              <button class="fp-btn" data-act="multiplayer" hidden>MULTIPLAYER <kbd>M</kbd></button>
              <button class="fp-btn" data-act="refit" hidden>R&amp;D REFIT <span class="val" data-rd-pts></span></button>
              <div class="fp-sep"></div>
              <button class="fp-btn" data-tab="controls" role="tab" aria-selected="true" aria-controls="fp-controls">CONTROLS</button>
              <button class="fp-btn" data-tab="combat" role="tab" aria-selected="false" aria-controls="fp-combat">COMBAT</button>
              <button class="fp-btn" data-tab="audio" role="tab" aria-selected="false" aria-controls="fp-audio">AUDIO</button>
              <button class="fp-btn" data-tab="graphics" role="tab" aria-selected="false" aria-controls="fp-graphics">GRAPHICS</button>
              <div class="fp-sep"></div>
              <a class="fp-btn exit" href="/" data-act="workshop">&#x2190; BACK TO WORKSHOP</a>
            </nav>
            <div class="fp-panes">
              <section class="fp-pane on" id="fp-controls" role="tabpanel" data-pane="controls">
                <div class="fp-h">AIM</div>
                <div class="fp-field"><label for="fp-sens">SENSITIVITY</label>
                  <input class="fp-range" id="fp-sens" type="range" min="0.3" max="2.5" step="0.05" data-k="sensitivity"><output for="fp-sens"></output></div>
                <div class="fp-field toggle"><span class="lbl" id="fp-inv-l">INVERT PITCH</span>
                  <button class="fp-switch" role="switch" aria-labelledby="fp-inv-l" data-k="invertY"></button></div>${this.touch ? touchFields : ''}
                <div class="fp-ref" style="margin-top:16px">${this.touch ? touchRef : keyRef}
                  <section class="wide"><div class="fp-h">GAMEPAD</div><div class="fp-rows">${rows([
                    ['R STICK', 'aim'],
                    ['L STICK', 'move · strafe · roll'],
                    ['RT / LT', 'throttle · brake'],
                    ['A / X', 'climb · descend'],
                    ['RB / LB', 'repulsors · rockets'],
                    ['Y / B', 'unibeam · flares'],
                    ['L3 / R3', 'boost · camera'],
                    ['D-PAD UP', 'call a wave'],
                    ['D-PAD DOWN', 'auto-land'],
                    ['START', 'pause'],
                  ])}</div></section>
                </div>
              </section>
              <section class="fp-pane" id="fp-rd" aria-label="R&amp;D refit" data-pane="rd"></section>
              <section class="fp-pane" id="fp-combat" role="tabpanel" data-pane="combat">
                <div class="fp-h">COMBAT DIFFICULTY</div>
                <div class="fp-seg fp-seg-3" role="radiogroup" aria-label="Combat difficulty">
                  ${DIFFICULTY_ORDER
                    .map((id) => `<button role="radio" data-diff="${id}" aria-checked="false">${DIFFICULTY[id].label}<small>${DIFFICULTY[id].note}</small></button>`)
                    .join('')}
                </div>
                <p class="fp-note">Waves 11+ engage endless threat scaling and compound boss assaults (dual Hammer drones, Dreadnought escorts, Frigate &amp; Siege Tank battlegroups). Higher tiers strengthen hostiles, seeker flare-resistance, and standalone missions while boosting all R&amp;D payouts (1.0× / 1.25× / 1.6×).</p>
              </section>
              <section class="fp-pane" id="fp-audio" role="tabpanel" data-pane="audio">
                <div class="fp-h">LEVELS</div>
                ${pct('volume', 'MASTER', 'fp-vol')}
                ${pct('sfx', 'EFFECTS', 'fp-sfx')}
              </section>
              <section class="fp-pane" id="fp-graphics" role="tabpanel" data-pane="graphics">
                <div class="fp-h">QUALITY PRESET</div>
                <div class="fp-seg" role="radiogroup" aria-label="Graphics quality">
                  ${(Object.keys(QUALITY) as Quality[])
                    .map((q) => `<button role="radio" data-q="${q}" aria-checked="false">${QUALITY[q].label}<small>${QUALITY[q].note}</small></button>`)
                    .join('')}
                </div>
                <div class="fp-h" style="margin-top:16px">DISPLAY</div>
                <div class="fp-field toggle"><span class="lbl" id="fp-fs-l">FULLSCREEN</span>
                  <button class="fp-switch" role="switch" aria-labelledby="fp-fs-l" data-fs></button></div>
                <div class="fp-field"><label for="fp-ui">TEXT SIZE</label>
                  <input class="fp-range" id="fp-ui" type="range" min="0.75" max="1.6" step="0.05" data-k="uiScale"><output for="fp-ui"></output></div>
                <div class="fp-h" style="margin-top:16px">DIAGNOSTICS</div>
                <div class="fp-field toggle"><span class="lbl" id="fp-fps-l">FRAME RATE</span>
                  <button class="fp-switch" role="switch" aria-labelledby="fp-fps-l" data-k="showFps"></button></div>
              </section>
            </div>
          </div>
          <footer class="fp-foot">
            <span class="kb p"><b>&#x2191;&#x2193;</b>navigate</span><span class="kb p"><b>&#x2190;&#x2192;</b>adjust</span><span class="kb p"><b>ENTER</b>select</span><span class="kb p"><b>ESC</b>resume</span>
            <span class="pad p"><b>D-PAD</b>navigate · adjust</span><span class="pad p"><b>A</b>select</span><span class="pad p"><b>B</b>back</span><span class="pad p"><b>START</b>resume</span>
            <span class="kb r"><b>&#x2191;&#x2193;</b>select</span><span class="kb r"><b>ENTER</b>buy</span><span class="kb r"><b>U · ESC</b>done</span>
            <span class="pad r"><b>D-PAD</b>select</span><span class="pad r"><b>A</b>buy</span><span class="pad r"><b>B</b>back</span><span class="pad r"><b>START</b>done</span>
          </footer>
        </div>
      </div>`;
    this.boot = this.root.querySelector('.boot')!;
    this.title = this.root.querySelector('.title')!;
    this.pause = this.root.querySelector('.pause')!;
    this.lines = this.root.querySelector('.boot .lines')!;
    this.bar = this.root.querySelector('.boot .bar i')!;
    if (opts.embedded) {
      this.boot.style.transition = 'none';
      this.boot.classList.add('hidden');
    }
    if (this.touch) {
      // No page scroll, zoom, text selection or long-press menu; phones held upright are asked to turn
      document.documentElement.classList.add('tc-touch');
      for (const ev of ['gesturestart', 'gesturechange', 'dblclick']) document.addEventListener(ev, (e) => e.preventDefault());
      this.root.insertAdjacentHTML('beforeend', '<div class="tc-rotate"><div class="tc-phone"></div><div>ROTATE TO LANDSCAPE</div></div>');
    }
    this.bindPause();
    this.syncInputs();
  }

  /** Called with the settings whenever one changes (and not at once). */
  addSettingsListener(fn: (s: Settings) => void): void {
    this.listeners.push(fn);
  }

  private save(): void {
    try {
      localStorage.setItem(STORE, JSON.stringify(this.settings));
    } catch {
      /* private mode */
    }
    this.onSettings(this.settings);
    for (const fn of this.listeners) fn(this.settings);
  }

  private set<K extends keyof Settings>(k: K, v: Settings[K]): void {
    this.settings[k] = v;
    this.syncInputs();
    if (k === 'difficulty') this.renderRefit();
    this.save();
  }

  /** Every control shows the current settings. */
  private syncInputs(): void {
    const s = this.settings;
    for (const input of this.pause.querySelectorAll<HTMLInputElement>('input.fp-range')) {
      const k = input.dataset.k as 'volume' | 'sfx' | 'sensitivity' | 'touchOpacity' | 'uiScale';
      input.value = String(s[k]);
      const p = (Number(input.value) - Number(input.min)) / (Number(input.max) - Number(input.min));
      input.style.setProperty('--v', `${(p * 100).toFixed(1)}%`);
      const out = input.parentElement!.querySelector('output')!;
      out.textContent = k === 'sensitivity' ? `${s[k].toFixed(2)}×` : `${Math.round(s[k] * 100)}%`;
      input.setAttribute('aria-valuetext', out.textContent);
    }
    for (const sw of this.pause.querySelectorAll<HTMLElement>('.fp-switch[data-k]')) {
      sw.setAttribute('aria-checked', String(s[sw.dataset.k as 'invertY' | 'leftHanded' | 'showFps']));
    }
    for (const b of this.pause.querySelectorAll<HTMLElement>('[data-q]')) {
      const on = b.dataset.q === s.quality;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
    }
    for (const b of this.pause.querySelectorAll<HTMLElement>('[data-diff]')) {
      const on = b.dataset.diff === s.difficulty;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
    }
  }

  private bindPause(): void {
    const p = this.pause;
    for (const input of p.querySelectorAll<HTMLInputElement>('input.fp-range')) {
      input.addEventListener('input', () => this.set(input.dataset.k as 'volume', Number(input.value)));
    }
    // Fullscreen: the page's, not a saved setting (the browser decides; Esc there leaves it)
    const fs = p.querySelector<HTMLElement>('[data-fs]')!;
    const fsSync = () => fs.setAttribute('aria-checked', String(!!document.fullscreenElement));
    if (!document.fullscreenEnabled) fs.closest<HTMLElement>('.fp-field')!.hidden = true;
    fs.addEventListener('click', () => this.setFullscreen(!document.fullscreenElement));
    document.addEventListener('fullscreenchange', fsSync);
    fsSync();
    for (const sw of p.querySelectorAll<HTMLElement>('.fp-switch[data-k]')) {
      const k = sw.dataset.k as 'invertY' | 'leftHanded' | 'showFps';
      sw.addEventListener('click', () => this.set(k, !this.settings[k]));
    }
    for (const b of p.querySelectorAll<HTMLElement>('[data-q]')) b.addEventListener('click', () => this.set('quality', b.dataset.q as Quality));
    for (const b of p.querySelectorAll<HTMLElement>('[data-diff]')) b.addEventListener('click', () => this.set('difficulty', b.dataset.diff as DifficultyId));
    for (const b of p.querySelectorAll<HTMLElement>('[data-tab]')) {
      b.addEventListener('click', () => this.showTab(b.dataset.tab!));
      b.addEventListener('focus', () => this.showTab(b.dataset.tab!));
    }
    // R&D: the price buys, and Enter / A on a row (a click with no pointer behind it) buys too
    p.querySelector('#fp-rd')!.addEventListener('click', (e) => {
      const t = e as MouseEvent;
      const target = t.target as HTMLElement;
      const row = target.closest<HTMLElement>('.rd-row');
      if (!row || !this.refitMenu) return;
      if (row.dataset.up === REPAIR_ROW) {
        if (target.closest('[data-buy]') || t.detail === 0) this.repairHouse();
      } else if (target.closest('[data-buy]') || t.detail === 0) {
        const up = UPGRADES.find((x) => x.id === row.dataset.up)!;
        this.refit((u) => u.buy(up.id), `${up.name} · LEVEL ${this.refitMenu.upgrades.state.level[up.id] + 1} FITTED`);
      }
      row.focus();
    });
    p.addEventListener('click', (e) => {
      const el = (e.target as HTMLElement).closest<HTMLElement>('[data-act]');
      if (!el) return;
      const act = el.dataset.act;
      if (act === 'resume' || act === 'done') this.resume();
      else if (act === 'refit') this.showRefit(true);
      else if (act === 'missions') {
        this.setPaused(false, () => {});
        this.actions.openMissions?.();
      } else if (act === 'multiplayer') {
        this.setPaused(false, () => {});
        this.actions.openMultiplayer?.();
      } else if (act === 'camera') {
        this.actions.cycleCamera?.();
        this.showCamera();
      }
      // 'workshop' is a plain link
    });
    // On the window: focus may be anywhere (the canvas, the body) when it opens
    window.addEventListener('keydown', (e) => {
      if (this.paused) this.onKey(e);
    });
    p.addEventListener('pointermove', () => p.classList.remove('gamepad'));
  }

  /** Hands the screens the suit's R&D ledger: the bay can open from here on. */
  setRefit(menu: RefitMenu): void {
    this.refitMenu = menu;
    this.pause.querySelector<HTMLElement>('[data-rd-sum]')!.hidden = false;
    menu.upgrades.onChange(() => this.renderRefit());
    this.renderRefit();
  }

  /**
   * Turns the held glass into the refit bay, first track focused (the sim
   * must be held, and the suit on the pad or lost).
   * @param fromPause Opened from the pause menu: Esc / B goes back to it.
   */
  showRefit(fromPause = false): void {
    if (!this.refitMenu || !this.paused || this.refitMenu.gate()) return;
    this.refitFromPause = fromPause;
    this.setMode('refit');
    requestAnimationFrame(() => this.focus(this.firstItem(), this.pause.classList.contains('gamepad')));
  }

  /** The pause menu, or the refit bay: the head, the pane, the footer's keys. */
  private setMode(mode: 'pause' | 'refit'): void {
    this.mode = mode;
    const refit = mode === 'refit';
    this.pause.classList.toggle('refit', refit);
    this.pause.querySelector('[data-eyebrow]')!.textContent = refit ? 'STARK INDUSTRIES · R&D' : 'J.A.R.V.I.S. · FLIGHT SYSTEMS';
    this.pause.querySelector('#fp-title')!.textContent = refit ? 'REFIT' : 'PAUSED';
    this.showPane(refit ? 'rd' : this.tab);
    this.refitMsg = '';
    this.renderRefit();
  }

  /** A refit, if the suit can take one here: refused, the reason shows. */
  private refit(fn: (u: Upgrades) => RefitRefusal, done?: string): void {
    const m = this.refitMenu;
    if (!m) return;
    const gate = m.gate();
    const no = gate ? null : fn(m.upgrades);
    this.refitMsg = gate ?? (no ? REFUSAL[no] : (done ?? ''));
    this.renderRefit();
  }

  /** What a press of the repair row would do now: the share it would put back and its price (null with nothing to mend, or nothing to pay with). */
  private repairOffer(): { share: number; cost: number } | null {
    const m = this.refitMenu;
    const hp = m?.house?.hp() ?? null;
    if (!m || hp === null || hp > 0.995) return null;
    // (whole percents: as much as the step, the damage and the points allow)
    const pts = Math.min(Math.round(REPAIR_STEP * 100), Math.ceil((1 - hp) * 100), Math.floor(m.upgrades.state.rd / HOUSE_REPAIR_COST));
    return pts > 0 ? { share: pts / 100, cost: pts * HOUSE_REPAIR_COST } : null;
  }

  private repairHouse(): void {
    const m = this.refitMenu;
    const hp = m?.house?.hp() ?? null;
    if (!m?.house || hp === null) return;
    if (hp > 0.995) {
      this.refitMsg = 'THE HOUSE IS WHOLE';
      this.renderRefit();
      return;
    }
    const offer = this.repairOffer();
    this.refit((u) => {
      if (!offer || !u.spend(offer.cost)) return 'cost';
      m.house!.repair(offer.share);
      return null;
    }, offer ? `HOUSE REPAIRED · +${Math.round(offer.share * 100)}%` : undefined);
  }

  /** The R&D pane: points, levels fitted and the wave record up top, the house's repairs, then a row per system. */
  private renderRefit(): void {
    const m = this.refitMenu;
    if (!m) return;
    const u = m.upgrades;
    for (const el of this.pause.querySelectorAll('[data-rd-pts]')) el.textContent = `${u.state.rd}`;
    const gate = m.gate();
    this.pause.querySelector<HTMLElement>('[data-act="refit"]')!.hidden = !!gate;
    const pane = this.pause.querySelector<HTMLElement>('#fp-rd')!;
    const focused = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('.rd-row')?.dataset.up;
    const padFocus = !!pane.querySelector('.pad-focus');
    const rowsHtml = UPGRADES.map((up) => {
      const level = u.state.level[up.id];
      const cost = u.cost(up.id);
      const lock = u.lockedUntil(up.id);
      const pips = Array.from({ length: MAX_LEVEL }, (_, i) => `<i class="rd-pip${i < level ? ' on' : ''}"></i>`).join('');
      // Each line: now → what the next level would make it
      const stats = up.stats
        .map(([label, show]) => {
          const now = show(level);
          const then = cost !== null ? show(level + 1) : null;
          return `<span><small>${esc(label)}</small>${esc(now)}${then && then !== now ? `<em>&#x2192; ${esc(then)}</em>` : ''}</span>`;
        })
        .join('');
      const perks = up.perks
        .map((pk) => {
          const active = level >= pk.level;
          const next = cost !== null && level + 1 === pk.level;
          return `<span class="rd-perk${active ? ' on' : next ? ' next' : ''}" title="${esc(pk.desc)}"><b>L${pk.level}</b> ${esc(pk.name)}<em>${esc(pk.desc)}</em></span>`;
        })
        .join('');
      const afford = cost !== null && lock === null && u.state.rd >= cost;
      const buy =
        cost === null
          ? '<span class="rd-max">MAX</span>'
          : lock !== null
            ? `<span class="rd-lock">CLEAR WAVE ${lock}</span>`
            : `<button class="rd-buy${afford && !gate ? '' : ' dim'}" data-buy tabindex="-1">${cost}<small>R&amp;D</small></button>`;
      const label = cost === null ? 'maxed' : lock !== null ? `next level needs wave ${lock} cleared` : `next level ${cost} R&D`;
      return `<div class="rd-row${cost === null ? ' owned' : ''}" tabindex="0" data-up="${up.id}" aria-label="${esc(up.name)}: level ${level} of ${MAX_LEVEL}, ${label}">
        <div class="rd-name">${esc(up.name)}<small>${esc(up.part)}</small></div>
        <div class="rd-pips">${pips}</div>
        <div class="rd-buyc">${buy}</div>
        <div class="rd-stats">${stats}</div>
        <div class="rd-perks">${perks}</div>
      </div>`;
    }).join('');
    const hp = m.house?.hp() ?? null;
    let houseHtml = '';
    if (hp !== null) {
      const offer = this.repairOffer();
      const whole = hp > 0.995;
      const pct = Math.ceil(hp * 100);
      const price = Math.min(Math.round(REPAIR_STEP * 100), Math.ceil((1 - hp) * 100)) * HOUSE_REPAIR_COST;
      const buy = whole ? '<span class="rd-max">WHOLE</span>' : `<button class="rd-buy${offer && !gate ? '' : ' dim'}" data-buy tabindex="-1">${offer ? offer.cost : price}<small>R&amp;D</small></button>`;
      houseHtml = `<div class="rd-row${whole ? ' owned' : ''}" tabindex="0" data-up="${REPAIR_ROW}" aria-label="House repairs: ${pct} percent standing${whole ? '' : `, repair for ${offer ? offer.cost : price} R&D`}">
        <div class="rd-name">HOUSE REPAIRS<small>MALIBU</small></div>
        <div class="rd-pips"><span class="rd-max">${pct}%</span></div>
        <div class="rd-buyc">${buy}</div>
        <div class="rd-stats"><span><small>STANDING</small>${pct}%${offer ? `<em>&#x2192; ${Math.min(100, pct + Math.round(offer.share * 100))}%</em>` : ''}</span><span><small>PRICE</small>${HOUSE_REPAIR_COST} R&amp;D / 1%</span><span><small>LOSE THE HOUSE</small>LOSE THE RUN</span></div>
      </div>`;
    }
    const hint = this.touch ? 'TAP THE PRICE TO BUY THE NEXT LEVEL' : 'ENTER BUYS THE NEXT LEVEL';
    const dp = DIFFICULTY[this.settings.difficulty];
    const diffLabel = dp.rdMult === 1 ? dp.label : `${dp.label} · +${Math.round((dp.rdMult - 1) * 100)}%`;
    pane.innerHTML = `
      <div class="rd-top">
        <div class="rd-stat"><small>R&amp;D</small><b>${u.state.rd}</b></div>
        <div class="rd-stat"><small>LEVELS</small><b>${u.fitted}/${UPGRADES.length * MAX_LEVEL}</b></div>
        <div class="rd-stat"><small>BEST WAVE</small><b>${u.state.best}</b></div>
        <div class="rd-stat diff-${dp.id}"><small>DIFFICULTY</small><b>${diffLabel}</b></div>
      </div>
      <p class="fp-note rd-gate${gate ? ' shut' : ''}">${esc(this.refitMsg || gate || '')}${this.refitMsg || gate ? '' : hint}</p>
      <div class="rd-rows">${houseHtml}${rowsHtml}</div>`;
    if (focused) this.focus(pane.querySelector<HTMLElement>(`[data-up="${focused}"]`) ?? undefined, padFocus);
  }

  private showTab(tab: string): void {
    this.tab = tab;
    this.showPane(tab);
  }

  private showPane(pane: string): void {
    for (const b of this.pause.querySelectorAll<HTMLElement>('[data-tab]')) b.setAttribute('aria-selected', String(b.dataset.tab === pane));
    for (const s of this.pause.querySelectorAll<HTMLElement>('[data-pane]')) s.classList.toggle('on', s.dataset.pane === pane);
  }

  private showCamera(): void {
    const name = (this.actions.cameraName?.() ?? '').toUpperCase();
    for (const el of this.pause.querySelectorAll('[data-cam-name]')) el.textContent = name;
  }

  /** Into or out of fullscreen (the whole page, so the menus and HUD come along). */
  private setFullscreen(on: boolean): void {
    const done = on ? document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }) : document.exitFullscreen?.();
    void done?.catch(() => {});
  }

  /** When the menu last opened (ms, performance clock). */
  private openedAt = -1e9;

  private resume(): void {
    if (!this.paused) return;
    this.onResume();
    // Pointer lock can be refused (no gesture: a pad, Esc, Chrome's re-lock
    // cooldown): resume anyway — a click on the view takes the mouse again
    setTimeout(() => {
      if (this.paused) this.actions.forceResume?.();
    }, 300);
  }

  // ── Navigation ──────────────────────────────────────────────────────────

  private navItems(): HTMLElement[] {
    return [...this.pause.querySelectorAll<HTMLElement>('.fp-nav .fp-btn:not([hidden])')];
  }

  /** Where focus lands on opening: Resume, or the bay's first track. */
  private firstItem(): HTMLElement | undefined {
    return this.mode === 'refit' ? this.paneItems()[0] : this.navItems()[0];
  }

  /** The focusable controls of the open pane, in order (a radio group is one stop). */
  private paneItems(): HTMLElement[] {
    const pane = this.pause.querySelector<HTMLElement>('.fp-pane.on');
    if (!pane) return [];
    return [...pane.querySelectorAll<HTMLElement>('input.fp-range, .fp-switch, [data-q][aria-checked="true"], [data-diff][aria-checked="true"], .rd-row')];
  }

  private focus(el: HTMLElement | undefined, pad = false): void {
    if (!el) return;
    for (const x of this.pause.querySelectorAll('.pad-focus')) x.classList.remove('pad-focus');
    if (pad) el.classList.add('pad-focus');
    el.focus();
    el.scrollIntoView({ block: 'nearest' });
    this.lastFocus = el;
  }

  /** Moves focus up/down within the current column (the menu, or the open pane). */
  private move(dir: 1 | -1, pad = false): void {
    const active = document.activeElement as HTMLElement | null;
    const cur = active && this.pause.contains(active) ? active : this.lastFocus;
    const inPane = !!cur?.closest('.fp-panes');
    // The bay is one column: the tracks, then DONE
    const list = this.mode === 'refit' ? [...this.paneItems(), this.pause.querySelector<HTMLElement>('.fp-done')!] : inPane ? this.paneItems() : this.navItems();
    const i = cur ? list.indexOf(cur) : -1;
    this.focus(list[i < 0 ? 0 : (i + dir + list.length) % list.length], pad);
  }

  /** Left/right: adjust the focused control, or cross between the menu and the pane. */
  private adjust(dir: 1 | -1, pad = false): boolean {
    const cur = document.activeElement as HTMLElement | null;
    if (!cur || !this.pause.contains(cur)) return false;
    if (cur instanceof HTMLInputElement && cur.type === 'range') {
      const step = Number(cur.step) || 0.05;
      const v = Math.min(Number(cur.max), Math.max(Number(cur.min), Number(cur.value) + dir * step));
      this.set(cur.dataset.k as 'volume', +(Math.round(v / step) * step).toFixed(3));
      return true;
    }
    if (cur.dataset.q) {
      const qs = Object.keys(QUALITY) as Quality[];
      const i = qs.indexOf(cur.dataset.q as Quality);
      if (dir < 0 && i === 0) return this.toNav(pad);
      const next = qs[Math.min(qs.length - 1, Math.max(0, i + dir))];
      this.set('quality', next);
      this.focus(this.pause.querySelector<HTMLElement>(`[data-q="${next}"]`)!, pad);
      return true;
    }
    if (cur.dataset.diff) {
      const i = DIFFICULTY_ORDER.indexOf(cur.dataset.diff as DifficultyId);
      if (dir < 0 && i === 0) return this.toNav(pad);
      const next = DIFFICULTY_ORDER[Math.min(DIFFICULTY_ORDER.length - 1, Math.max(0, i + dir))];
      this.set('difficulty', next);
      this.focus(this.pause.querySelector<HTMLElement>(`[data-diff="${next}"]`)!, pad);
      return true;
    }
    if (cur.hasAttribute('data-fs')) {
      const on = !!document.fullscreenElement;
      if (dir < 0 && !on) return this.toNav(pad);
      if (dir > 0 !== on) this.setFullscreen(dir > 0);
      return true;
    }
    if (cur.classList.contains('fp-switch')) {
      const k = cur.dataset.k as 'invertY' | 'leftHanded' | 'showFps';
      if (dir < 0 && !this.settings[k]) return this.toNav(pad);
      this.set(k, dir > 0);
      return true;
    }
    // (an upgrade row has nothing to adjust)
    if (cur.dataset.up) return true;
    if (cur.dataset.act === 'camera') {
      this.actions.cycleCamera?.();
      this.showCamera();
      return true;
    }
    if (cur.dataset.tab && dir > 0) {
      this.focus(this.paneItems()[0], pad);
      return true;
    }
    return false;
  }

  private toNav(pad: boolean): boolean {
    const tab = this.pause.querySelector<HTMLElement>('[data-tab][aria-selected="true"]');
    this.focus(tab ?? this.navItems()[0], pad);
    return true;
  }

  /** B / Esc / Backspace: out of a pane first (or the bay, back to the menu it came from), then resume. */
  private back(pad = false): void {
    if (this.mode === 'refit') {
      if (!this.refitFromPause) return this.resume();
      this.setMode('pause');
      this.focus(this.pause.querySelector<HTMLElement>('[data-act="refit"]') ?? this.navItems()[0], pad);
    } else if ((document.activeElement as HTMLElement | null)?.closest('.fp-panes')) this.toNav(pad);
    else this.resume();
  }

  private onKey(e: KeyboardEvent): void {
    // The Esc that let go of the mouse (and so opened the menu) arrives just
    // after it: it isn't a press to close it again (the menu used to flash
    // shut and reopen as the re-lock was refused)
    if (e.key === 'Escape' && (e.repeat || performance.now() - this.openedAt < 450)) return;
    this.pause.classList.remove('gamepad');
    for (const x of this.pause.querySelectorAll('.pad-focus')) x.classList.remove('pad-focus');
    const k = e.key;
    let handled = true;
    if (k === 'ArrowDown') this.move(1);
    else if (k === 'ArrowUp') this.move(-1);
    else if (k === 'ArrowRight') handled = this.adjust(1);
    else if (k === 'ArrowLeft') handled = this.adjust(-1);
    else if (k === 'Escape' || k === 'Backspace') this.back();
    // U: the bay's own key, both ways
    else if (e.code === 'KeyU' && !e.repeat) {
      if (this.mode === 'refit') this.resume();
      else this.showRefit(true);
    }
    else if (e.code === 'KeyJ' && !e.repeat && this.actions.openMissions) {
      this.setPaused(false, () => {});
      this.actions.openMissions();
    }
    else if (e.code === 'KeyM' && !e.repeat && this.actions.openMultiplayer) {
      this.setPaused(false, () => {});
      this.actions.openMultiplayer();
    }
    else if (k === 'Enter' || k === ' ') {
      const el = document.activeElement as HTMLElement | null;
      if (el && this.pause.contains(el) && !(el instanceof HTMLInputElement)) el.click();
      else handled = false;
    } else handled = false;
    if (handled) {
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  }

  /** Gamepad, while the menu is open: D-pad / left stick, A, B, Start. */
  private pollPad = (): void => {
    this.padRaf = requestAnimationFrame(this.pollPad);
    const pad = [...(navigator.getGamepads?.() ?? [])].find((g) => g && g.connected);
    if (!pad) return;
    const down = (i: number) => (pad.buttons[i]?.value ?? 0) > 0.5;
    const edge = (i: number) => {
      const now = down(i);
      const was = this.padPrev[i] ?? true; // held from before the menu opened: wait for a release
      this.padPrev[i] = now;
      return now && !was;
    };
    // Stick as a D-pad, with key-repeat
    const ay = pad.axes[1] ?? 0;
    const ax = pad.axes[0] ?? 0;
    const dirs: Array<[boolean, () => void]> = [
      [down(12) || ay < -0.6, () => this.move(-1, true)],
      [down(13) || ay > 0.6, () => this.move(1, true)],
      [down(14) || ax < -0.6, () => void this.adjust(-1, true)],
      [down(15) || ax > 0.6, () => void this.adjust(1, true)],
    ];
    const held = dirs.findIndex(([on]) => on);
    const now = performance.now();
    if (held >= 0) {
      if (this.padAxisHeld !== held + 1 || now > this.padRepeat) {
        this.padRepeat = now + (this.padAxisHeld === held + 1 ? 110 : 380);
        this.padAxisHeld = held + 1;
        this.pause.classList.add('gamepad');
        if (!this.pause.contains(document.activeElement)) this.focus(this.firstItem(), true);
        else dirs[held][1]();
      }
    } else {
      this.padAxisHeld = 0;
    }
    if (edge(0)) {
      this.pause.classList.add('gamepad');
      const el = document.activeElement as HTMLElement | null;
      if (el && this.pause.contains(el)) el.click();
      else this.focus(this.firstItem(), true);
    }
    if (edge(1)) this.back(true);
    if (edge(9)) this.resume();
  };

  // ── Boot / title ────────────────────────────────────────────────────────

  progress(p: number, line?: string): void {
    this.bar.style.width = `${Math.round(p * 100)}%`;
    if (line) {
      this.log.push(line);
      this.log = this.log.slice(-5);
      this.lines.innerHTML = this.log.map((l, i) => `<div style="opacity:${0.45 + (i / this.log.length) * 0.55}">${l}</div>`).join('');
    }
  }

  showTitle(onEngage: () => void, skip = false, opts: { handoff?: boolean } = {}): void {
    this.boot.classList.add('hidden');
    if (skip) return;
    if (opts.handoff) {
      // Arrived from the workshop: a lighter card over the hovering suit
      this.title.classList.add('handoff');
      this.title.querySelector('.t-cta-label')!.textContent = this.touch ? 'TAP TO TAKE CONTROL' : 'CLICK TO TAKE CONTROL';
    }
    this.title.classList.remove('hidden');
    const done = () => {
      this.titleOff();
      this.title.classList.add('hidden');
      onEngage();
    };
    const go = (e: Event) => {
      // The workshop link leaves; anywhere else engages
      if ((e.target as HTMLElement).closest('a')) return;
      done();
    };
    // Enter (or Space) engages too: still a user gesture, so the pointer lock takes
    const key = (e: KeyboardEvent) => {
      if ((e.key !== 'Enter' && e.key !== ' ') || e.repeat || (e.target as HTMLElement).closest?.('a')) return;
      e.preventDefault();
      done();
    };
    this.title.addEventListener('click', go);
    document.addEventListener('keydown', key);
    this.titleOff = () => {
      this.title.removeEventListener('click', go);
      document.removeEventListener('keydown', key);
      this.titleOff = () => {};
    };
  }

  hideTitle(): void {
    this.titleOff();
    this.boot.style.transition = 'none';
    this.boot.classList.add('hidden');
    this.title.classList.add('hidden');
  }

  /** Whether the pause menu is up. */
  get paused(): boolean {
    return !this.pause.classList.contains('hidden');
  }

  setPaused(paused: boolean, onResume: () => void): void {
    const was = this.paused;
    this.onResume = onResume;
    this.pause.classList.toggle('hidden', !paused);
    cancelAnimationFrame(this.padRaf);
    if (paused) {
      this.showCamera();
      const mBtn = this.pause.querySelector<HTMLElement>('[data-act="missions"]');
      if (mBtn) mBtn.hidden = !this.actions.openMissions;
      const mpBtn = this.pause.querySelector<HTMLElement>('[data-act="multiplayer"]');
      if (mpBtn) mpBtn.hidden = !this.actions.openMultiplayer;
      this.syncInputs();
      this.refitMsg = '';
      this.renderRefit();
      if (!was) {
        this.openedAt = performance.now();
        // Opens as the pause menu (the bay is asked for after)
        this.setMode('pause');
        this.padPrev = [];
        this.padAxisHeld = 0;
        this.pause.classList.toggle(
          'gamepad',
          [...(navigator.getGamepads?.() ?? [])].some((g) => g && g.connected),
        );
        // Focus lands on Resume, or the bay's first track (drawn as focused only for keys / pad)
        requestAnimationFrame(() => this.focus(this.firstItem(), this.pause.classList.contains('gamepad')));
      }
      this.padRaf = requestAnimationFrame(this.pollPad);
    } else if (this.pause.contains(document.activeElement)) {
      (document.activeElement as HTMLElement).blur();
    }
  }

  fail(msg: string): void {
    this.progress(1, `<span style="color:#ff6a5a">${msg}</span>`);
  }
}
