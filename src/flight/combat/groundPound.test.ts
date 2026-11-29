import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { EMPTY_INPUT, FlightModel, type GroundProbe } from '../sim/flightModel';
import { pickPoundTarget, poundLead } from './groundPound';
import type { Hostile, HostileKind } from './types';

const flat: GroundProbe = {
  surface: () => 0,
  isWater: () => false,
  normal: (_x, _z, out: THREE.Vector3) => out.set(0, 1, 0),
};

const target = (kind: HostileKind, x: number, z: number): Hostile => ({
  id: Math.random(),
  kind,
  pos: new THREE.Vector3(x, 2, z),
  vel: new THREE.Vector3(),
  radius: 6,
  hp: 100,
  maxHp: 100,
  alive: true,
  threatened: 0,
  damage: () => false,
});

/** Pounds the target from (0, alt, 0): cruising level along +Z, or from a hover. Tracks how head-first it went in, and the least g it pulled. */
function pound(alt: number, at: THREE.Vector3, cruise = true) {
  const m = new FlightModel(flat);
  m.pos.set(0, alt, 0);
  m.grounded = false;
  m.airT = 5;
  if (cruise) {
    m.vel.set(0, 0, 150);
    m.flightness = 1;
    m.speedCmd = 150;
    m.posture = Math.PI / 2;
  }
  const input = EMPTY_INPUT();
  input.aim.set(0, 0, 1);
  input.throttle = 0.5;
  m.startPound(at);
  let contact = 'none';
  let hit = false;
  let t = 0;
  let headLast = 0;
  let gMin = Infinity;
  const head = new THREE.Vector3();
  for (; t < 10 && contact === 'none'; t += 1 / 120) {
    head.set(0, 1, 0).applyQuaternion(m.bodyQuaternion());
    if (m.speed > 1) headLast = head.dot(m.vel) / m.speed;
    m.step(1 / 120, input);
    gMin = Math.min(gMin, m.gLoad);
    if (m.contact !== 'none') {
      contact = m.contact;
      hit = m.poundHit;
    }
  }
  return { m, contact, hit, t, headLast, gMin };
}

describe('ground pound', () => {
  it.each([
    ['ahead, out of level flight', 300, 80, 500, true],
    ['steep and off to the side', 600, -100, 200, true],
    ['low and close', 150, 200, 300, true],
    ['from a hover', 300, 60, 80, false],
    ['long and shallow', 350, 0, 700, true],
  ])('dives head first onto the target and lands it as a pound: %s', (_name, alt, x, z, cruise) => {
    const at = new THREE.Vector3(x, 0, z);
    const { m, contact, hit, t, headLast, gMin } = pound(alt, at, cruise);
    expect(contact).toBe('heroLanding');
    expect(hit).toBe(true);
    expect(Math.hypot(m.pos.x - at.x, m.pos.z - at.z)).toBeLessThan(5);
    expect(t).toBeLessThan(5); // driven in, not floated down
    expect(headLast).toBeGreaterThan(0.95); // the head leads the way in
    expect(gMin).toBeGreaterThan(-1); // rolled over and pulled down onto it, never pushed
    expect(m.poundTarget).toBeNull();
  });

  it('locks the SAM nearest the look, skips aircraft, flat lines and out of range', () => {
    const pos = new THREE.Vector3(0, 300, 0);
    const aim = new THREE.Vector3(0, -0.5, 1).normalize();
    const ahead = target('sam', 0, 520);
    const flatLine = target('sam', 0, 1390); // only ~12° down
    const far = target('sam', 0, 3000);
    const drone = target('drone', 0, 500);
    const behind = target('sam', 0, -400);
    expect(pickPoundTarget(pos, aim, [far, drone, behind, flatLine, ahead], flat, null)).toBe(ahead);
    expect(pickPoundTarget(pos, aim, [far, drone, behind], flat, null)).toBeNull();
  });

  it('locks what is straight under it whatever the look, and holds a lock', () => {
    const pos = new THREE.Vector3(0, 300, 0);
    const aim = new THREE.Vector3(0, 0, 1);
    const under = target('sam', 20, 10);
    expect(pickPoundTarget(pos, aim, [under], flat, null)).toBe(under);
    const a = target('sam', 0, 300);
    const b = target('sam', 0, 500);
    expect(pickPoundTarget(pos, new THREE.Vector3(0, -0.5, 1).normalize(), [b, a], flat, a)).toBe(a);
  });

  it.each([
    ['crossing', 25, 0],
    ['running away', 0, 30],
    ['coming at it', 0, -30],
  ])('keeps steering onto a moving target and lands on it: %s', (_name, vx, vz) => {
    const m = new FlightModel(flat);
    m.pos.set(0, 400, 0);
    m.grounded = false;
    m.airT = 5;
    m.vel.set(0, 0, 150);
    m.flightness = 1;
    m.speedCmd = 150;
    m.posture = Math.PI / 2;
    const tank = target('sam', 0, 500);
    tank.vel.set(vx, 0, vz);
    const input = EMPTY_INPUT();
    input.aim.set(0, 0, 1);
    const at = new THREE.Vector3();
    const surface = () => 0;
    m.startPound(poundLead(m.pos, Math.max(m.speed, 190), tank.pos, tank.vel, surface, at));
    let hit = false;
    // (a target's vel is a frame-to-frame difference: noisy)
    const noisy = tank.vel.clone();
    // How much the path's turn changes step to step: a glide onto the lead, not a twitch
    let jerk = 0;
    let steps = 0;
    let frame = 0;
    const before = new THREE.Vector3();
    let turn: THREE.Vector3 | null = null;
    for (let t = 0; t < 10 && m.contact === 'none'; t += 1 / 120) {
      tank.pos.addScaledVector(tank.vel, 1 / 120);
      // (retargeted once a 30 fps frame, smoothed as the game does)
      if (++frame % 4 === 0) {
        noisy.lerp(tank.vel.clone().addScaledVector(new THREE.Vector3(Math.random() - 0.5, 0, Math.random() - 0.5), 8), 1 - Math.exp(-1 / 30 / 0.35));
        m.retargetPound(poundLead(m.pos, m.poundRate, tank.pos, noisy, surface, at));
      }
      before.copy(m.vel);
      m.step(1 / 120, input);
      hit = m.poundHit;
      const dv = m.vel.clone().sub(before);
      if (turn && t > 1 && m.poundTarget) {
        jerk += dv.distanceTo(turn);
        steps++;
      }
      turn = dv;
    }
    expect(hit).toBe(true);
    expect(jerk / steps).toBeLessThan(0.007); // (unsmoothed, the old way, ~0.04–0.08)
    expect(Math.hypot(m.pos.x - tank.pos.x, m.pos.z - tank.pos.z)).toBeLessThan(6);
  });
});
