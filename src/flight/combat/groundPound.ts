import type * as THREE from 'three';
import { isGroundTarget, type Hostile } from './types';

/**
 * Ground-pound lock: in the air the suit marks the ground target it could
 * drive down onto — the one nearest the look (or nearest straight under it)
 * — and Q sends it in, head first (see FlightModel.startPound).
 */

/** Farthest it locks a pound from (m). */
export const POUND_RANGE = 1400;
/** Lowest it pounds from above the target (m): any closer and it's a step, not a slam. */
const POUND_MIN_DROP = 15;
/** Shallowest line it drives down (rad, ~12°): flatter is a strafing run, not a pound. */
const POUND_MIN_DIVE = 0.21;
/** How far off the look, or off straight down, a target can be to lock (rad, ~28°). */
const POUND_CONE = 0.49;
/** A held lock keeps until it's this far off (rad, ~40°). */
const POUND_HOLD = 0.7;

export interface PoundSurface {
  isWater(x: number, z: number): boolean;
}

/** How far off a pound it is (rad): the angle off the look, or off straight down, whichever's less. */
function poundOff(pos: THREE.Vector3, aim: THREE.Vector3, h: Hostile): number {
  const dx = h.pos.x - pos.x;
  const dy = h.pos.y - pos.y;
  const dz = h.pos.z - pos.z;
  const d = Math.hypot(dx, dy, dz);
  const look = Math.acos(Math.max(-1, Math.min(1, (dx * aim.x + dy * aim.y + dz * aim.z) / (d * Math.max(1e-6, aim.length())))));
  const below = Math.acos(Math.max(-1, Math.min(1, -dy / d)));
  return Math.min(look, below);
}

/**
 * The ground target to pound from pos, looking along aim: the current lock
 * while it's alive and still roughly in view, else the best new one.
 */
export function pickPoundTarget(
  pos: THREE.Vector3,
  aim: THREE.Vector3,
  hostiles: readonly Hostile[],
  ground: PoundSurface,
  current: Hostile | null,
): Hostile | null {
  let best: Hostile | null = null;
  let bestOff = Infinity;
  for (const h of hostiles) {
    if (!h.alive || !isGroundTarget(h.kind) || ground.isWater(h.pos.x, h.pos.z)) continue;
    const drop = pos.y - h.pos.y;
    const d = pos.distanceTo(h.pos);
    if (drop < POUND_MIN_DROP || d > POUND_RANGE || drop / d < Math.sin(POUND_MIN_DIVE)) continue;
    const off = poundOff(pos, aim, h);
    if (h === current && off < POUND_HOLD) return h;
    if (off < POUND_CONE && off < bestOff) {
      bestOff = off;
      best = h;
    }
  }
  return best;
}
