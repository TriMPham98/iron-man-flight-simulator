import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import type { Particles } from '../fx/particles';
import type { EventBus } from '../sim/events';
import type { Explosions } from './explosions';
import { Missiles } from './missiles';
import type { Hostile, PlayerTarget } from './types';

// The rocket's glow draws itself on a canvas
const ctx = new Proxy({}, { get: () => () => ({ addColorStop() {} }) });
vi.stubGlobal('document', { createElement: () => ({ getContext: () => ctx }) });

const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

/** A ship's worth of parts: the hull's capsule along Z, a launcher on its deck, a radar up the mast. */
function ship() {
  const whole = {};
  const taken = new Map<string, number>();
  const part = (label: string, pos: THREE.Vector3, radius: number, span?: [THREE.Vector3, THREE.Vector3]): Hostile => ({
    id: taken.size,
    kind: 'ship',
    label,
    whole,
    pos,
    vel: v(0, 0, 0),
    radius,
    span,
    hp: 1e6,
    maxHp: 1e6,
    alive: true,
    threatened: 0,
    damage: (amount) => (taken.set(label, (taken.get(label) ?? 0) + amount), false),
  });
  const vls = part('vls', v(0, 7.2, 30), 5);
  const radar = part('radar', v(0, 34.3, -6), 3.6);
  const hull = part('hull', v(0, 8, -2), 9, [v(0, 5, -56), v(0, 5, 56)]);
  taken.set('vls', 0).set('radar', 0).set('hull', 0);
  return { parts: [vls, radar, hull], vls, radar, hull, taken };
}

function missiles() {
  const stub = { emit() {}, burst() {}, blast() {} };
  return new Missiles(stub as unknown as Particles, stub as unknown as Explosions, { surface: () => 0, isWater: () => true }, stub as unknown as EventBus);
}

const player: PlayerTarget = { pos: v(0, 0, -5000), vel: v(0, 0, 0), alive: true, hit() {} };

function fly(ms: Missiles, hostiles: Hostile[]) {
  for (let i = 0; i < 600 && ms.live.length; i++) ms.update(1 / 60, hostiles, player);
}

describe('player missiles on a ship', () => {
  it('a seeker locked on the launcher, fired low off the beam, goes off on the launcher', () => {
    const s = ship();
    const ms = missiles();
    ms.launch({ team: 'player', from: v(400, 3, 30), vel: v(-60, 0, 0), target: s.vls });
    fly(ms, s.parts);
    expect(s.taken.get('vls')).toBeGreaterThan(120);
  });

  it('a burst just off the side splashes the hull', () => {
    const s = ship();
    const ms = missiles();
    ms.launch({ team: 'player', from: v(400, 3, 0), vel: v(-60, 0, 0), target: null, aimPoint: v(18, 1, 0) });
    fly(ms, s.parts);
    expect(s.taken.get('hull')).toBeGreaterThan(0);
  });

  it('splash reaches a small part measured from its skin, not its centre', () => {
    const s = ship();
    const ms = missiles();
    // Bursts 14 m below the radar's centre: past the blast's reach of its centre, inside it of its skin
    ms.launch({ team: 'player', from: v(0, 20.3, -400), vel: v(0, 0, 60), target: null, aimPoint: v(0, 20.3, -6) });
    fly(ms, [s.radar]);
    expect(s.taken.get('radar')).toBeGreaterThan(0);
  });
});

describe('strafe-dash repulsor bloom', () => {
  it('pulls a seeker in its last instant onto the bloom, and the suit takes nothing', () => {
    const spy = vi.spyOn(Math, 'random').mockReturnValue(0);
    const ms = missiles();
    let hits = 0;
    const suit: PlayerTarget = { pos: v(0, 500, 0), vel: v(0, 0, 0), alive: true, hit: () => void hits++ };
    // Terminal (~0.25 s out) and far (~2 s out)
    ms.launch({ team: 'enemy', from: v(0, 500, 85), vel: v(0, 0, -340), target: suit, coast: 0 });
    ms.launch({ team: 'enemy', from: v(0, 500, -700), vel: v(0, 0, 340), target: suit, coast: 0 });
    for (const m of ms.live) m.age = 0.1;
    const bloom = { pos: v(-1.2, 500, 0), heat: 2 };
    expect(ms.offerBloom(bloom, suit.pos, suit.vel)).toBe(1);
    expect(ms.live[0].target).toBe(bloom);
    expect(ms.live[1].target).toBe(suit);
    // The dash carries the suit off the bloom: the bitten round goes off on it
    suit.vel.set(60, 0, 0);
    for (let i = 0; i < 30; i++) {
      suit.pos.addScaledVector(suit.vel, 1 / 60);
      ms.update(1 / 60, [], suit);
    }
    expect(ms.live).toHaveLength(1);
    expect(hits).toBe(0);
    spy.mockRestore();
  });
});

describe('scaled enemy seekers and flare resistance', () => {
  it('supports custom speed, turn, and clamped flareResist on launch', () => {
    const ms = missiles();
    ms.launch({
      team: 'enemy',
      from: v(0, 200, 300),
      vel: v(0, 0, -100),
      target: player,
      speed: 480,
      turn: 31,
      flareResist: 0.45,
    });
    ms.launch({
      team: 'enemy',
      from: v(0, 200, 300),
      vel: v(0, 0, -100),
      target: player,
      flareResist: 1.5,
    });
    expect(ms.live[0].speed).toBe(480);
    expect(ms.live[0].turn).toBe(31);
    expect(ms.live[0].flareResist).toBe(0.45);
    expect(ms.live[1].flareResist).toBe(0.85);
  });

  it('reduces offerDecoy and offerBloom pull probability according to flareResist', () => {
    const ms = missiles();
    const suit: PlayerTarget = { pos: v(0, 500, 0), vel: v(0, 0, 0), alive: true, hit() {} };
    // Base offerDecoy threshold is 0.62; with flareResist = 0.5 effective threshold is 0.31
    ms.launch({ team: 'enemy', from: v(0, 500, 200), vel: v(0, 0, -340), target: suit, flareResist: 0.5, coast: 0 });
    ms.launch({ team: 'enemy', from: v(0, 500, -200), vel: v(0, 0, 340), target: suit, flareResist: 0, coast: 0 });
    const flare = { pos: v(5, 500, 0), heat: 1 };

    const spy = vi.spyOn(Math, 'random').mockReturnValue(0.4);
    ms.offerDecoy(flare, suit.pos);
    // 0.4 >= 0.31 -> flare-resistant missile keeps tracking suit; 0.4 < 0.62 -> baseline missile is decoyed
    expect(ms.live[0].target).toBe(suit);
    expect(ms.live[1].target).toBe(flare);

    // For offerBloom: chance=0.8 with flareResist=0.6 -> effective chance = 0.8 * (1 - 0.3) = 0.56
    ms.live[0].age = 0.1;
    ms.live[0].pos.set(0, 500, 80);
    const bloom = { pos: v(-1.2, 500, 0), heat: 2 };
    ms.live[0].flareResist = 0.6;
    spy.mockReturnValue(0.65);
    expect(ms.offerBloom(bloom, suit.pos, suit.vel)).toBe(0);
    expect(ms.live[0].target).toBe(suit);

    // Still pulls on well-timed dodge below effective chance (0.5 < 0.56)
    spy.mockReturnValue(0.5);
    expect(ms.offerBloom(bloom, suit.pos, suit.vel)).toBe(1);
    expect(ms.live[0].target).toBe(bloom);
    spy.mockRestore();
  });
});
