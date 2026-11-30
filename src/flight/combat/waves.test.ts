import { describe, expect, it } from 'vitest';
import { waveAt } from './waves';

describe('waves', () => {
  it('opens on three drones and nothing else across all difficulties', () => {
    for (const diff of ['standard', 'veteran', 'ace'] as const) {
      const w = waveAt(0, diff);
      expect(w.drones).toBe(3);
      expect(w.sams + (w.interceptors ?? 0) + (w.bombers ?? 0) + (w.jammers ?? 0)).toBe(0);
      expect(w.frigate || w.boss || w.hammer || w.tank || w.compound).toBeFalsy();
    }
  });

  it('preserves standard Waves 1–10 introduction order with single heavy units', () => {
    const first = (has: (n: number) => boolean) => Array.from({ length: 10 }, (_, n) => n).find(has)! + 1;
    expect(first((n) => !!waveAt(n, 'standard').interceptors)).toBe(4);
    expect(first((n) => !!waveAt(n, 'standard').frigate)).toBe(5);
    expect(first((n) => !!waveAt(n, 'standard').bombers)).toBe(6);
    expect(first((n) => !!waveAt(n, 'standard').jammers)).toBe(7);
    expect(first((n) => !!waveAt(n, 'standard').hammer)).toBe(8);
    expect(first((n) => !!waveAt(n, 'standard').tank)).toBe(9);
    expect(first((n) => !!waveAt(n, 'standard').boss)).toBe(10);

    for (let n = 0; n < 10; n++) {
      const w = waveAt(n);
      expect([w.frigate, w.boss, w.hammer, w.tank].filter(Boolean).length).toBeLessThanOrEqual(1);
      expect(w.compound).toBeFalsy();
      expect(w.aceInterceptors).toBeUndefined();
      expect(w.heavyBombers).toBeUndefined();
      expect(w.armoredJammers).toBeUndefined();
    }
  });

  it('deploys compound boss waves and elite airwings past Wave 10', () => {
    const count = (n: number) => {
      const w = waveAt(n);
      return (
        w.drones +
        w.sams +
        (w.interceptors ?? 0) +
        (w.aceInterceptors ?? 0) +
        (w.bombers ?? 0) +
        (w.heavyBombers ?? 0) +
        (w.jammers ?? 0) +
        (w.armoredJammers ?? 0)
      );
    };
    expect(count(13)).toBeGreaterThan(count(10));

    // Wave 11 (extra=1): Hammer assault + ace interceptors, hammer: true compatibility
    const w11 = waveAt(10);
    expect(w11.hammer).toBe(true);
    expect(w11.hammers).toBe(1);
    expect(w11.aceInterceptors).toBeGreaterThanOrEqual(1);

    // Wave 13 (extra=3): Frigate + Siege Tank compound wave + Heavy Bomber wing + Armored Jammer
    const w13 = waveAt(12);
    expect(w13.frigate).toBe(true);
    expect(w13.tank).toBe(true);
    expect(w13.compound).toBe(true);
    expect(w13.heavyBombers).toBeGreaterThanOrEqual(2);
    expect(w13.armoredJammers).toBeGreaterThanOrEqual(1);

    // Wave 15 (extra=5): Dreadnought + Hammer Drone + Heavy Bomber + Armored Jammer
    const w15 = waveAt(14);
    expect(w15.boss).toBe(true);
    expect(w15.frigate).toBe(false);
    expect(w15.hammer).toBe(true);
    expect(w15.hammers).toBe(1);
    expect(w15.heavyBombers).toBeGreaterThanOrEqual(1);
    expect(w15.armoredJammers).toBeGreaterThanOrEqual(1);
    expect(w15.compound).toBe(true);

    // Wave 16 (extra=6): Frigate + dual Hammer Drones
    const w16 = waveAt(15);
    expect(w16.frigate).toBe(true);
    expect(w16.hammer).toBe(true);
    expect(w16.hammers).toBe(2);
    expect(w16.compound).toBe(true);

    // Wave 20 (extra=10): Dreadnought + dual Hammer Drones
    const w20 = waveAt(19);
    expect(w20.boss).toBe(true);
    expect(w20.hammer).toBe(true);
    expect(w20.hammers).toBe(2);
    expect(w20.compound).toBe(true);

    // Backwards compatibility: hammer === true whenever hammers >= 1
    for (let n = 0; n < 40; n++) {
      const w = waveAt(n);
      if ((w.hammers ?? 0) >= 1) expect(w.hammer).toBe(true);
    }
    expect(Array.from({ length: 30 }, (_, n) => waveAt(n + 10).tank).filter(Boolean).length).toBeGreaterThan(2);
  });

  it('applies Veteran and Ace elite upgrades and higher SAM caps', () => {
    // Ace upgrades within Waves 6–10
    expect(waveAt(5, 'ace').heavyBombers).toBeGreaterThanOrEqual(1);
    expect(waveAt(6, 'ace').armoredJammers).toBeGreaterThanOrEqual(1);
    expect(waveAt(6, 'ace').jammers).toBe(0);
    expect(waveAt(7, 'ace').aceInterceptors).toBeGreaterThanOrEqual(1);

    const w10Ace = waveAt(9, 'ace');
    expect(w10Ace.boss).toBe(true);
    expect(w10Ace.hammer).toBe(true);
    expect(w10Ace.hammers).toBe(1);
    expect(w10Ace.compound).toBe(true);

    // Ace Wave 11 spawns dual Hammers early
    const w11Ace = waveAt(10, 'ace');
    expect(w11Ace.hammers).toBe(2);
    expect(w11Ace.compound).toBe(true);

    // Veteran and Ace escalate elite counts & SAM caps past standard
    const w22Std = waveAt(21, 'standard');
    const w22Vet = waveAt(21, 'veteran');
    const w22Ace = waveAt(21, 'ace');
    expect(w22Std.sams).toBe(6);
    expect(w22Vet.sams).toBe(8);
    expect(w22Ace.sams).toBe(10);
    expect(w22Ace.drones).toBeGreaterThan(w22Vet.drones);
    expect(w22Vet.drones).toBeGreaterThan(w22Std.drones);
    expect(w22Ace.aceInterceptors ?? 0).toBeGreaterThan(w22Std.aceInterceptors ?? 0);
  });
});
