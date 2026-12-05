import { findSound, SOUNDS } from './sounds';

/** localStorage key — empty `{ clips: [] }` is a valid intentional save. */
export const TIMELINE_STORAGE_KEY = 'mark-suit-audio-timeline-v1';

export type TimelineClip = {
  /** Unique instance id on the track. */
  id: string;
  /** Catalog sound id, or custom- for user drops. */
  soundId: string;
  label: string;
  file: string;
  /** Timeline start (seconds, assembly time). */
  start: number;
  /** Source crop in (seconds into file). */
  cropIn: number;
  /** Source crop out (seconds into file, exclusive end). */
  cropOut: number;
  /** Full source length (seconds). */
  sourceDuration: number;
  /** Lane index (0-based) for visual stacking. */
  lane: number;
  /**
   * Peak gain 0–1 (Logic-style clip volume). Default 1.
   * Fades ramp to/from this level.
   */
  volume: number;
  /** Fade-in length in seconds from clip start (0 = none). */
  fadeIn: number;
  /** Fade-out length in seconds ending at clip end (0 = none). */
  fadeOut: number;
  /**
   * Playback rate / pitch multiplier (1 = original).
   * Timeline region length stays in source seconds; audio runs at this rate.
   */
  pitch: number;
};

/** Allowed pitch range (HTMLAudioElement playbackRate sweet spot). */
export const PITCH_MIN = 0.5;
export const PITCH_MAX = 2;

export type TimelineSnapshot = {
  version: 1;
  clips: TimelineClip[];
  /**
   * Bundled seed generation this snapshot was based on.
   * Bump `choreVersion` in choreTimeline.seed.json when promoting a new
   * local mix so Vercel (and other origins) pick it up instead of stale saves.
   */
  choreVersion?: number;
  /** Wall-clock ms when this snapshot was written (debug / multi-tab). */
  updatedAt?: number;
};

export function clipDuration(c: TimelineClip): number {
  return Math.max(0, c.cropOut - c.cropIn);
}

export function clipEnd(c: TimelineClip): number {
  return c.start + clipDuration(c);
}

export function clampCrop(c: TimelineClip): TimelineClip {
  const src = Math.max(0.05, c.sourceDuration);
  let cropIn = Math.min(Math.max(0, c.cropIn), src - 0.05);
  let cropOut = Math.min(Math.max(cropIn + 0.05, c.cropOut), src);
  return clampGain({
    ...c,
    cropIn,
    cropOut,
    sourceDuration: src,
    start: Math.max(0, c.start),
  });
}

/** Clamp pitch to a safe playback-rate range; default 1. */
export function clampPitchValue(pitch: unknown): number {
  const p =
    typeof pitch === 'number' && Number.isFinite(pitch) ? pitch : 1;
  return Math.min(PITCH_MAX, Math.max(PITCH_MIN, p));
}

/**
 * Clamp volume 0–1, pitch, and fades so fadeIn + fadeOut never exceed clip
 * length (same idea as Logic’s region fade handles).
 */
export function clampGain(c: TimelineClip): TimelineClip {
  const dur = Math.max(0, c.cropOut - c.cropIn);
  let volume =
    typeof c.volume === 'number' && Number.isFinite(c.volume) ? c.volume : 1;
  volume = Math.min(1, Math.max(0, volume));
  let fadeIn =
    typeof c.fadeIn === 'number' && Number.isFinite(c.fadeIn) ? c.fadeIn : 0;
  let fadeOut =
    typeof c.fadeOut === 'number' && Number.isFinite(c.fadeOut) ? c.fadeOut : 0;
  fadeIn = Math.max(0, fadeIn);
  fadeOut = Math.max(0, fadeOut);
  if (dur > 0 && fadeIn + fadeOut > dur) {
    const s = dur / (fadeIn + fadeOut);
    fadeIn *= s;
    fadeOut *= s;
  }
  const pitch = clampPitchValue(c.pitch);
  return { ...c, volume, fadeIn, fadeOut, pitch };
}

/**
 * Instantaneous gain at time `t` into the clip (0 = start), applying
 * fade-in / sustain peak / fade-out. Used by the engine and envelope draw.
 */
export function gainAtTime(
  t: number,
  clipDur: number,
  peak: number,
  fadeIn: number,
  fadeOut: number,
): number {
  if (clipDur <= 0 || peak <= 0) return 0;
  const x = Math.max(0, Math.min(clipDur, t));
  let g = peak;
  if (fadeIn > 1e-6 && x < fadeIn) {
    g = peak * (x / fadeIn);
  }
  if (fadeOut > 1e-6 && x > clipDur - fadeOut) {
    const u = Math.max(0, (clipDur - x) / fadeOut);
    g = Math.min(g, peak * u);
  }
  return Math.min(1, Math.max(0, g));
}

const defaultGain = () =>
  ({
    volume: 1,
    fadeIn: 0,
    fadeOut: 0,
    pitch: 1,
  }) as const;

let idSeq = 0;
export function newClipId(): string {
  idSeq += 1;
  return `clip-${Date.now().toString(36)}-${idSeq}`;
}

export function createClipFromSound(
  soundId: string,
  start: number,
  sourceDuration: number,
  lane = 0,
): TimelineClip | null {
  const def = findSound(soundId);
  if (!def) return null;
  const src = Math.max(0.05, sourceDuration);
  return clampCrop({
    id: newClipId(),
    soundId: def.id,
    label: def.label,
    file: def.file,
    start: Math.max(0, start),
    cropIn: 0,
    cropOut: src,
    sourceDuration: src,
    lane,
    ...defaultGain(),
  });
}

export function customSoundIds(clips: TimelineClip[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const c of clips) {
    if (findSound(c.soundId)) continue;
    if (seen.has(c.soundId)) continue;
    seen.add(c.soundId);
    out.push(c.soundId);
  }
  out.sort((a, b) => a.localeCompare(b));
  return out;
}

/** Default catalog track order (array index order in SOUNDS). */
export function defaultCatalogOrder(): string[] {
  return SOUNDS.map((s) => s.id);
}

/**
 * Resolve catalog sound ids in the given order (unknown ids skipped;
 * missing catalog ids appended in SOUNDS order).
 */
export function normalizeCatalogOrder(
  order: readonly string[] | null | undefined,
): string[] {
  if (!order || order.length === 0) return defaultCatalogOrder();
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of order) {
    if (!findSound(id) || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  for (const s of SOUNDS) {
    if (seen.has(s.id)) continue;
    out.push(s.id);
  }
  return out;
}

/**
 * Lane index for a sound id: catalog order, then sorted custom tracks.
 */
export function laneForSoundId(
  soundId: string,
  customs: readonly string[] = [],
  catalogOrder: readonly string[] = defaultCatalogOrder(),
): number {
  const order = normalizeCatalogOrder(catalogOrder);
  const cat = order.indexOf(soundId);
  if (cat >= 0) return cat;
  const cIdx = customs.indexOf(soundId);
  if (cIdx >= 0) return order.length + cIdx;
  // Unknown custom — append after known customs
  return order.length + customs.length;
}

export type TrackRow = {
  lane: number;
  soundId: string;
  label: string;
  /** Catalog sample vs user-imported / orphan. */
  kind: 'catalog' | 'custom';
};

/**
 * One track row per catalog sound (in `catalogOrder`), then customs.
 * Pass a duration-sorted order from the panel for shortest → longest.
 */
export function listTrackRows(
  clips: TimelineClip[],
  catalogOrder: readonly string[] = defaultCatalogOrder(),
): TrackRow[] {
  const order = normalizeCatalogOrder(catalogOrder);
  const customs = customSoundIds(clips);
  const rows: TrackRow[] = order.map((id, i) => {
    const def = findSound(id)!;
    return {
      lane: i,
      soundId: def.id,
      label: def.label,
      kind: 'catalog' as const,
    };
  });
  for (let i = 0; i < customs.length; i++) {
    const id = customs[i]!;
    const sample = clips.find((c) => c.soundId === id);
    rows.push({
      lane: order.length + i,
      soundId: id,
      label: sample?.label || id.replace(/^custom-/, ''),
      kind: 'custom',
    });
  }
  return rows;
}

/**
 * Assign each clip to its sound’s fixed track (one line per sample).
 * Same sample instances share a track; different samples never stack.
 */
export function assignLanes(
  clips: TimelineClip[],
  catalogOrder: readonly string[] = defaultCatalogOrder(),
): TimelineClip[] {
  const order = normalizeCatalogOrder(catalogOrder);
  const customs = customSoundIds(clips);
  return clips.map((c) => ({
    ...c,
    lane: laneForSoundId(c.soundId, customs, order),
  }));
}

/** True when a clip can be written to localStorage and survive a reload. */
export function isPersistableClip(c: unknown): c is TimelineClip {
  if (!c || typeof c !== 'object') return false;
  const clip = c as Partial<TimelineClip>;
  if (typeof clip.id !== 'string' || !clip.id) return false;
  if (typeof clip.soundId !== 'string') return false;
  if (typeof clip.file !== 'string' || !clip.file) return false;
  // Object URLs die across reloads — never persist them
  if (clip.file.startsWith('blob:')) return false;
  if (typeof clip.start !== 'number' || !Number.isFinite(clip.start)) return false;
  if (typeof clip.cropIn !== 'number' || !Number.isFinite(clip.cropIn)) return false;
  if (typeof clip.cropOut !== 'number' || !Number.isFinite(clip.cropOut)) return false;
  if (
    typeof clip.sourceDuration !== 'number' ||
    !Number.isFinite(clip.sourceDuration)
  ) {
    return false;
  }
  return true;
}

/**
 * Normalize a stored/seed clip: re-bind catalog file paths, clamp crops.
 * Returns null if the clip cannot be used after reload.
 */
export function normalizeClip(raw: unknown): TimelineClip | null {
  if (!isPersistableClip(raw)) return null;
  const def = findSound(raw.soundId);
  const r = raw as Partial<TimelineClip>;
  const base: TimelineClip = {
    id: raw.id,
    soundId: raw.soundId,
    label:
      typeof raw.label === 'string' && raw.label
        ? raw.label
        : (def?.label ?? raw.soundId),
    // Prefer live catalog path so renames still resolve
    file: def?.file ?? raw.file,
    start: raw.start,
    cropIn: raw.cropIn,
    cropOut: raw.cropOut,
    sourceDuration: raw.sourceDuration,
    lane: typeof raw.lane === 'number' && Number.isFinite(raw.lane) ? raw.lane : 0,
    // Older saves omit gain/pitch — default to full volume, unity pitch, no fades
    volume:
      typeof r.volume === 'number' && Number.isFinite(r.volume) ? r.volume : 1,
    fadeIn:
      typeof r.fadeIn === 'number' && Number.isFinite(r.fadeIn) ? r.fadeIn : 0,
    fadeOut:
      typeof r.fadeOut === 'number' && Number.isFinite(r.fadeOut) ? r.fadeOut : 0,
    pitch:
      typeof r.pitch === 'number' && Number.isFinite(r.pitch) ? r.pitch : 1,
  };
  return clampCrop(base);
}

function readStorageRaw(): string | null {
  try {
    return window.localStorage.getItem(TIMELINE_STORAGE_KEY);
  } catch {
    return null;
  }
}

/** Whether any timeline snapshot is already stored (including an empty list). */
export function hasSavedTimeline(): boolean {
  return readStorageRaw() != null;
}

/**
 * Parse clips from a snapshot object or JSON value.
 * Invalid entries are dropped; empty list is a valid result.
 */
export function parseTimelineClips(data: unknown): TimelineClip[] | null {
  if (!data || typeof data !== 'object') return null;
  const snap = data as Partial<TimelineSnapshot>;
  if (snap.version !== 1 || !Array.isArray(snap.clips)) return null;
  const keep: TimelineClip[] = [];
  for (const raw of snap.clips) {
    const n = normalizeClip(raw);
    if (n) keep.push(n);
  }
  return assignLanes(keep);
}

export function loadTimeline(): TimelineClip[] {
  try {
    const raw = readStorageRaw();
    if (!raw) return [];
    const data = JSON.parse(raw) as unknown;
    const clips = parseTimelineClips(data);
    // Corrupt / wrong version → treat as empty user save (do not re-seed)
    return clips ?? [];
  } catch {
    return [];
  }
}

/** Active seed generation stamped into saves (module-level, set by init). */
let activeChoreVersion: number | undefined;

/**
 * Persist the full clip list (adds, moves, crops, deletes, clear).
 * Empty arrays are saved intentionally so deletes survive reload.
 * Returns false if storage is unavailable (private mode / quota).
 */
export function saveTimeline(clips: TimelineClip[]): boolean {
  try {
    // Only write clips that can survive a reload. Guard each entry so one
    // bad clip cannot throw and abort the whole save (which used to leave
    // deletes unpersisted).
    const persistable: TimelineClip[] = [];
    for (const c of clips) {
      if (!isPersistableClip(c)) continue;
      const n = normalizeClip(c);
      if (n) persistable.push(n);
    }
    const snap: TimelineSnapshot = {
      version: 1,
      clips: persistable,
      ...(activeChoreVersion != null
        ? { choreVersion: activeChoreVersion }
        : {}),
      updatedAt: Date.now(),
    };
    const payload = JSON.stringify(snap);
    window.localStorage.setItem(TIMELINE_STORAGE_KEY, payload);

    // Verify write — catches quota edge cases that setItem doesn't throw for
    const roundTrip = window.localStorage.getItem(TIMELINE_STORAGE_KEY);
    if (roundTrip !== payload) {
      console.warn('[audio-timeline] save verification failed');
      return false;
    }
    return true;
  } catch (err) {
    console.warn('[audio-timeline] failed to save clips', err);
    return false;
  }
}

/** Normalize raw seed/export clip arrays into lane-assigned clips. */
export function clipsFromSeed(seedClips: unknown): TimelineClip[] {
  const fromSeed: TimelineClip[] = [];
  if (Array.isArray(seedClips)) {
    for (const raw of seedClips) {
      const n = normalizeClip(raw);
      if (n) fromSeed.push(n);
    }
  }
  return assignLanes(fromSeed);
}

function readStoredChoreVersion(): number | null {
  try {
    const raw = readStorageRaw();
    if (!raw) return null;
    const data = JSON.parse(raw) as Partial<TimelineSnapshot>;
    return typeof data.choreVersion === 'number' &&
      Number.isFinite(data.choreVersion)
      ? data.choreVersion
      : null;
  } catch {
    return null;
  }
}

/**
 * Load saved clips, or seed when nothing is stored / seed generation changed.
 * After a matching seed write, deletes/clears stay permanent across refresh
 * until the bundled `choreVersion` advances.
 *
 * @param seedChoreVersion Bundled seed generation (from choreTimeline.seed.json)
 */
export function initTimelineClips(
  seedClips: unknown,
  seedChoreVersion?: number,
): TimelineClip[] {
  if (seedChoreVersion != null && Number.isFinite(seedChoreVersion)) {
    activeChoreVersion = seedChoreVersion;
  }

  if (hasSavedTimeline()) {
    const storedVer = readStoredChoreVersion();
    // Re-seed when missing version (legacy) or seed file was bumped.
    // Keeps localhost and Vercel on the same shipped mix after deploys.
    const seedMatches =
      seedChoreVersion == null ||
      (storedVer != null && storedVer === seedChoreVersion);
    if (seedMatches) {
      return loadTimeline();
    }
  }

  const clips = clipsFromSeed(seedClips);
  // Always write — including empty — so the next visit never re-seeds
  // until choreVersion advances again.
  saveTimeline(clips);
  return clips;
}

export function formatExportCard(clips: TimelineClip[], assemblyDuration: number): string {
  const sorted = [...clips].sort((a, b) => a.start - b.start);
  const lines: string[] = [
    '## Audio timeline',
    '',
    `assemblyDuration: ${assemblyDuration.toFixed(3)}s`,
    `clips: ${sorted.length}`,
    '',
  ];

  if (sorted.length === 0) {
    lines.push('(no clips)');
    return lines.join('\n');
  }

  lines.push(
    '| # | start | end | id | cropIn | cropOut | vol | pitch | fadeIn | fadeOut | label |',
  );
  lines.push(
    '|--:|------:|----:|----|-------:|--------:|----:|------:|-------:|--------:|-------|',
  );
  sorted.forEach((c, i) => {
    lines.push(
      `| ${i + 1} | ${c.start.toFixed(3)} | ${clipEnd(c).toFixed(3)} | \`${c.soundId}\` | ${c.cropIn.toFixed(3)} | ${c.cropOut.toFixed(3)} | ${c.volume.toFixed(2)} | ${c.pitch.toFixed(2)} | ${c.fadeIn.toFixed(3)} | ${c.fadeOut.toFixed(3)} | ${c.label} |`,
    );
  });

  lines.push('');
  lines.push('```json');
  lines.push(
    JSON.stringify(
      {
        unit: 'seconds',
        assemblyDuration: Number(assemblyDuration.toFixed(3)),
        events: sorted.map((c) => ({
          t: Number(c.start.toFixed(3)),
          end: Number(clipEnd(c).toFixed(3)),
          id: c.soundId,
          file: c.file,
          cropIn: Number(c.cropIn.toFixed(3)),
          cropOut: Number(c.cropOut.toFixed(3)),
          volume: Number(c.volume.toFixed(3)),
          pitch: Number(c.pitch.toFixed(3)),
          fadeIn: Number(c.fadeIn.toFixed(3)),
          fadeOut: Number(c.fadeOut.toFixed(3)),
          label: c.label,
        })),
      },
      null,
      2,
    ),
  );
  lines.push('```');
  lines.push('');
  lines.push('<!-- paste this card in chat for assembly SFX cues -->');
  return lines.join('\n');
}

export { SOUNDS };
