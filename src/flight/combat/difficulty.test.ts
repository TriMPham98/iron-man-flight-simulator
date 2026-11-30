import { describe, expect, it } from 'vitest';
import { DIFFICULTY, DIFFICULTY_ORDER, isDifficultyId, waveScaling } from './difficulty';
import { waveAt } from './waves';

describe('difficulty profiles and wave scaling', () => {
  it('defines the three ordered difficulty profiles with exact multipliers', () => {
    expect(DIFFICULTY_ORDER).toEqual(['standard', 'veteran', 'ace']);
    expect(DIFFICULTY.standard).toMatchObject({
      id: 'standard',
      label: 'STANDARD',
      hpScale: 1,
      dmgScale: 1,
      missileSpeedScale: 1,
      missileTurnScale: 1,
      fireRateScale: 1,
      spreadScale: 1,
      houseDmgScale: 1,
      flareResist: 0,
      bossResist: 1,
      rdMult: 1,
      missionSpeedScale: 1,
      missionLockScale: 1,
      note: 'stock–L3 · balanced progression',
    });
    expect(DIFFICULTY.veteran).toMatchObject({
      id: 'veteran',
      label: 'VETERAN',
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
      note: 'L3–L5 · tougher waves · +25% R&D',
    });
    expect(DIFFICULTY.ace).toMatchObject({
      id: 'ace',
      label: 'ACE',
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
      note: 'max-suit endgame · elite airwings · +60% R&D',
    });
  });

  it('validates difficulty IDs via isDifficultyId', () => {
    expect(isDifficultyId('standard')).toBe(true);
    expect(isDifficultyId('veteran')).toBe(true);
    expect(isDifficultyId('ace')).toBe(true);
    expect(isDifficultyId('nightmare')).toBe(false);
    expect(isDifficultyId('')).toBe(false);
    expect(isDifficultyId(null)).toBe(false);
    expect(isDifficultyId(undefined)).toBe(false);
    expect(isDifficultyId(1)).toBe(false);
  });

  it('keeps standard waves 1–10 at exact 1.0x baseline scaling', () => {
    for (let i = 0; i < 10; i++) {
      const s = waveScaling(i, 'standard');
      expect(s).toEqual({
        hp: 1,
        damage: 1,
        missileSpeed: 1,
        missileTurn: 1,
        fireRate: 1,
        spread: 1,
        houseDamage: 1,
        flareResist: 0,
        bossResist: 1,
        difficulty: 'standard',
        waveNumber: i + 1,
        compound: false,
      });
    }
  });

  it('scales endless waves past Wave 10 with exact formulas and clamps', () => {
    // Wave 11 (index 10, extra = 1) on standard
    const w11 = waveScaling(10, 'standard');
    expect(w11.waveNumber).toBe(11);
    expect(w11.hp).toBeCloseTo(1.12);
    expect(w11.damage).toBeCloseTo(1.06);
    expect(w11.missileSpeed).toBeCloseTo(1.035);
    expect(w11.missileTurn).toBeCloseTo(1.03);
    expect(w11.fireRate).toBeCloseTo(1.04);
    expect(w11.spread).toBeCloseTo(1 / 1.04);
    expect(w11.houseDamage).toBeCloseTo(1.04);
    expect(w11.flareResist).toBeCloseTo(0.025);
    expect(w11.bossResist).toBeCloseTo(0.98);

    // Wave 15 (index 14, extra = 5) on veteran
    const w15Vet = waveScaling(14, 'veteran');
    expect(w15Vet.compound).toBe(true);
    expect(w15Vet.hp).toBeCloseTo(1.35 * 1.6);
    expect(w15Vet.damage).toBeCloseTo(1.25 * 1.3);
    expect(w15Vet.flareResist).toBeCloseTo(0.2 + 0.125);
    expect(w15Vet.bossResist).toBeCloseTo(0.8 - 0.1);

    // Wave 20 (index 19, extra = 10) on ace
    const w20Ace = waveScaling(19, 'ace');
    expect(w20Ace.compound).toBe(true);
    expect(w20Ace.hp).toBeCloseTo(1.8 * 2.2);
    expect(w20Ace.damage).toBeCloseTo(Math.min(2.6, 1.45 * 1.6));
    expect(w20Ace.flareResist).toBe(0.6); // 0.38 + 0.25 = 0.63 -> clamped 0.6
    expect(w20Ace.bossResist).toBe(0.55); // 0.65 - 0.2 = 0.45 -> clamped 0.55

    // Extreme endless wave respects all upper/lower caps while HP continues growing
    const extreme = waveScaling(100, 'ace');
    expect(extreme.hp).toBeGreaterThan(15);
    expect(extreme.damage).toBe(2.6);
    expect(extreme.missileSpeed).toBe(1.8);
    expect(extreme.missileTurn).toBe(1.65);
    expect(extreme.fireRate).toBe(1.85);
    expect(extreme.spread).toBe(0.45);
    expect(extreme.houseDamage).toBe(2.0);
    expect(extreme.flareResist).toBe(0.6);
    expect(extreme.bossResist).toBe(0.55);
  });

  it('agrees with waveAt on compound wave flags across waves and difficulties', () => {
    for (const d of DIFFICULTY_ORDER) {
      for (let i = 0; i < 40; i++) {
        expect(waveScaling(i, d).compound).toBe(Boolean(waveAt(i, d).compound));
      }
    }
  });
});
