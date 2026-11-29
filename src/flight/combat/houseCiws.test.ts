import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { HouseCiws, MOUNT_SCALE } from "./houseCiws";
import { HOME_HEIGHT } from "../world/heightfield";
import { structureTop, TOWERS } from "../world/house";
import { toWorld } from "../world/houseCliff";
describe("HouseCiws silo", () => {
  it("parked gun fits the opening at every lift height, and the hatch sits on the roof", () => {
    const field = { heightAt: () => 54, raycast: () => -1 } as any;
    const c = new HouseCiws(field) as any;
    const m = c.mounts[0];
    m.root.position.set(0, 0, 0);
    m.root.rotation.set(0, 0, 0);
    m.root.updateMatrixWorld(true);
    const b = new THREE.Box3();
    const v = new THREE.Vector3();
    for (const k of ["lift", "yaw", "pitch", "rotor", "antenna", "ring"]) {
      const node = k === "ring" ? m.lift : m[k];
      const pos = c.meshes[k].geometry.getAttribute("position");
      for (let i = 0; i < pos.count; i++)
        b.expandByPoint(
          v.fromBufferAttribute(pos, i).applyMatrix4(node.matrixWorld),
        );
    }
    expect(Math.max(-b.min.x, b.max.x, -b.min.z, b.max.z)).toBeLessThan(
      2.0 - 0.1,
    );
    // The rails and open doors (±4.2 × ±2.4 at full size) stand on the drum's top
    for (const t of TOWERS)
      for (const [du, dv] of [
        [-4.2, -2.4],
        [4.2, -2.4],
        [4.2, 2.4],
        [-4.2, 2.4],
        [0, 0],
      ]) {
        const w = toWorld(t.x + du * MOUNT_SCALE, t.z + dv * MOUNT_SCALE);
        expect(structureTop(field, w.x, w.y) - HOME_HEIGHT).toBeCloseTo(9.3 + t.h, 1);
      }
  });
});
