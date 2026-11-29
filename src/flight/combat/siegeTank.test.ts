import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { Heightfield } from '../world/heightfield';
import { SiegeTank } from './siegeTank';

/** Flat ground 40 m up everywhere, nothing in the way. */
const flat = {
  heightAt: () => 40,
  surfaceAt: () => 40,
  raycast: () => -1,
} as unknown as Heightfield;

const HOME = new THREE.Vector2(0, 0);

/** A tank, and a point `d` metres out from it along a direction in its own frame (where the suit fires from). */
function setup() {
  const tank = new SiegeTank(flat, HOME);
  const from = (x: number, y: number, z: number, d = 600) =>
    new THREE.Vector3(x, y, z).normalize().multiplyScalar(d).applyQuaternion(tank.mesh.quaternion).add(tank.pos);
  return { tank, from };
}

/** What a 100-point hit on the hull takes off it, fired from `shooter`. */
function hullHit(tank: SiegeTank, shooter: THREE.Vector3, kind: 'repulsor' | 'unibeam' = 'repulsor'): number {
  const before = tank.hull.hp;
  tank.update(0.016, 0, { pos: shooter, vel: new THREE.Vector3(), alive: true, hit: () => {} }, shooter, [], { live: [], launch: () => {}, shootDown: () => {} } as never, { emit: () => {}, burst: () => {} } as never, { blast: () => {}, muzzle: () => {}, burn: () => {} } as never, { emit: () => {} } as never, { marks: [], struck: () => {} });
  tank.hull.damage(100, tank.hull.pos, kind);
  return before - tank.hull.hp;
}

describe('siege tank', () => {
  it('comes in from inland, out of the gun’s reach of the house', () => {
    const { tank } = setup();
    expect(tank.pos.z).toBeLessThan(0);
    expect(Math.hypot(tank.pos.x, tank.pos.z)).toBeGreaterThan(3000);
  });

  it('shrugs off the front, takes some on the sides and all of it from above or behind', () => {
    const { tank, from } = setup();
    const front = hullHit(tank, from(0, 0.1, 1));
    const side = hullHit(tank, from(1, 0.1, 0));
    const rear = hullHit(tank, from(0, 0.1, -1));
    const top = hullHit(tank, from(0.2, 1, 0.3));
    expect(front).toBeLessThan(20);
    expect(side).toBeGreaterThan(front);
    expect(side).toBeLessThan(rear);
    expect(rear).toBeCloseTo(100);
    expect(top).toBeCloseTo(100);
    // The beam cuts the front better than the guns
    expect(hullHit(tank, from(0, 0.1, 1), 'unibeam')).toBeGreaterThan(front);
  });

  it('lets the armour go once the engine is out', () => {
    const { tank, from } = setup();
    tank.engine.damage(1e6, tank.engine.pos, 'missile');
    expect(tank.armoured).toBe(false);
    expect(hullHit(tank, from(0, 0.1, 1))).toBeGreaterThanOrEqual(70);
  });

  it('takes a ground pound on the engine deck, and little of it anywhere else', () => {
    const { tank } = setup();
    const deck = tank.engine.poundAt.clone();
    expect(deck.y).toBeCloseTo(41);
    const engine = tank.engine.hp;
    const gun = tank.gun.hp;
    for (const p of tank.parts) p.damage(800, deck, 'ram');
    expect(engine - tank.engine.hp).toBeGreaterThan(500);
    expect(gun - tank.gun.hp).toBeLessThan(200);
    expect(tank.hull.alive).toBe(true);
  });

  it('hides from the seekers in its smoke', () => {
    const { tank, from } = setup();
    expect(tank.parts.some((p) => p.noLock)).toBe(false);
    tank.hull.hp = tank.hull.maxHp * 0.62;
    hullHit(tank, from(0, 1, 0));
    hullHit(tank, from(0, 1, 0));
    expect(tank.parts.every((p) => p.noLock)).toBe(true);
  });
});
