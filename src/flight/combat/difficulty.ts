import type { EnemyScale } from './types';

export type DifficultyId = 'standard' | 'veteran' | 'ace';

export interface DifficultyProfile {
  readonly id: DifficultyId;
  readonly label: 'STANDARD' | 'VETERAN' | 'ACE';
  readonly shortLabel: string;
  readonly note: string;
  readonly hpScale: number;
  readonly dmgScale: number;
  readonly missileSpeedScale: number;
  readonly missileTurnScale: number;
  readonly fireRateScale: number;
  readonly spreadScale: number;
  readonly houseDmgScale: number;
  readonly flareResist: number;
  readonly bossResist: number;
  readonly rdMult: 1 | 1.25 | 1.6;
  readonly missionSpeedScale: number;
  readonly missionLockScale: number;
}

export const DIFFICULTY: Record<DifficultyId, DifficultyProfile> = {
  standard: {
    id: 'standard',
    label: 'STANDARD',
    shortLabel: 'STD',
    note: 'stock–L3 · balanced progression',
    hpScale: 1.0,
    dmgScale: 1.0,
    missileSpeedScale: 1.0,
    missileTurnScale: 1.0,
    fireRateScale: 1.0,
    spreadScale: 1.0,
    houseDmgScale: 1.0,
    flareResist: 0,
    bossResist: 1.0,
    rdMult: 1,
    missionSpeedScale: 1.0,
    missionLockScale: 1.0,
  },
  veteran: {
    id: 'veteran',
    label: 'VETERAN',
    shortLabel: 'VET',
    note: 'L3–L5 · tougher waves · +25% R&D',
    hpScale: 1.35,
    dmgScale: 1.25,
    missileSpeedScale: 1.15,
    missileTurnScale: 1.12,
    fireRateScale: 1.18,
    spreadScale: 0.85,
    houseDmgScale: 1.2,
    flareResist: 0.2,
    bossResist: 0.8,
    rdMult: 1.25,
    missionSpeedScale: 1.1,
    missionLockScale: 1.25,
  },
  ace: {
    id: 'ace',
    label: 'ACE',
    shortLabel: 'ACE',
    note: 'max-suit endgame · elite airwings · +60% R&D',
    hpScale: 1.8,
    dmgScale: 1.45,
    missileSpeedScale: 1.3,
    missileTurnScale: 1.22,
    fireRateScale: 1.35,
    spreadScale: 0.7,
    houseDmgScale: 1.35,
    flareResist: 0.38,
    bossResist: 0.65,
    rdMult: 1.6,
    missionSpeedScale: 1.18,
    missionLockScale: 1.5,
  },
};

export const DIFFICULTY_ORDER: readonly DifficultyId[] = ['standard', 'veteran', 'ace'];

export interface WaveScaling extends Required<EnemyScale> {
  readonly difficulty: DifficultyId;
  readonly waveNumber: number;
  readonly compound: boolean;
}

/** Whether multiple boss or heavy units deploy together on the given 0-based wave index. */
export function isCompoundWave(waveIndex: number, difficulty: DifficultyId = 'standard'): boolean {
  const n = Math.max(0, Math.floor(waveIndex));
  if (n < 9) return false;
  if (n === 9) return difficulty === 'ace';
  const extra = n - 9;
  if (extra % 5 === 0) return true;
  if (extra % 3 === 0) return true;
  return extra % 5 === 1 && (extra >= 6 || difficulty === 'ace');
}

/** Compute enemy scaling multipliers for a 0-based wave index (0 = Wave 1) and difficulty. */
export function waveScaling(waveIndex: number, difficulty: DifficultyId = 'standard'): WaveScaling {
  const n = Math.max(0, Math.floor(waveIndex));
  const profile = DIFFICULTY[difficulty];
  const extra = n < 10 ? 0 : n - 9;
  return {
    hp: profile.hpScale * (1 + 0.12 * extra),
    damage: Math.min(2.6, profile.dmgScale * (1 + 0.06 * extra)),
    missileSpeed: Math.min(1.8, profile.missileSpeedScale * (1 + 0.035 * extra)),
    missileTurn: Math.min(1.65, profile.missileTurnScale * (1 + 0.03 * extra)),
    fireRate: Math.min(1.85, profile.fireRateScale * (1 + 0.04 * extra)),
    spread: Math.max(0.45, profile.spreadScale / (1 + 0.04 * extra)),
    houseDamage: Math.min(2.0, profile.houseDmgScale * (1 + 0.04 * extra)),
    flareResist: Math.min(0.6, profile.flareResist + 0.025 * extra),
    bossResist: Math.max(0.55, profile.bossResist - 0.02 * extra),
    difficulty,
    waveNumber: n + 1,
    compound: isCompoundWave(n, difficulty),
  };
}

export function isDifficultyId(v: unknown): v is DifficultyId {
  return v === 'standard' || v === 'veteran' || v === 'ace';
}
