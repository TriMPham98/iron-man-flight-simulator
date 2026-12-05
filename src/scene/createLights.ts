import * as THREE from 'three';

export interface SceneLights {
  ambient: THREE.AmbientLight;
  hemi: THREE.HemisphereLight;
  key: THREE.DirectionalLight;
  rim: THREE.DirectionalLight;
  front: THREE.DirectionalLight;
  /** Cool rear fill — illuminates back plates when orbiting behind the suit. */
  back: THREE.DirectionalLight;
  /** Reactive cyan chest/face fill driven by arc reactor + eyes power (always in scene, 0 when off). */
  reactor: THREE.PointLight;
  /** Transient warm orange flash driven by clamp / rivet spark bursts (always in scene, 0 when idle). */
  spark: THREE.PointLight;
  group: THREE.Group;
}

/**
 * Hangar lighting rig: 4 hero directional lights + hemisphere/ambient + two
 * reactive point lights (reactor bounce and spark flash). Secondary static
 * fills (frontSide, fill, kick, backWarm) are baked into the studio PMREM
 * (`createStudioEnv.ts`) to cut per-fragment BRDF loops in half with the same look.
 */
export function createLights(): SceneLights {
  const group = new THREE.Group();
  group.name = 'lights';

  const ambient = new THREE.AmbientLight(0x525d78, 1.45);
  group.add(ambient);

  const hemi = new THREE.HemisphereLight(0xa8c4e8, 0x30222c, 1.85);
  group.add(hemi);

  // Warm-white key — gold F0 * warm light keeps yellow specular
  const key = new THREE.DirectionalLight(0xfff0dd, 4.1);
  key.position.set(4, 7.5, 3.5);
  group.add(key);

  // Cool cyan rim for red plate edges (lower so it doesn't bleach gold)
  const rim = new THREE.DirectionalLight(0x88d4f0, 2.5);
  rim.position.set(-5, 3.8, -3.2);
  group.add(rim);

  // Soft warm front — absorbs frontSide warmth while keeping face/chest crisp
  const front = new THREE.DirectionalLight(0xfff2e4, 3.3);
  front.position.set(1.2, 2.6, 5.2);
  group.add(front);

  // Cool steel-cyan rear — hangar bounce matching rim/reactor palette so the
  // spine and calf plates read when the camera orbits behind the figure.
  const back = new THREE.DirectionalLight(0xaad6eb, 2.4);
  back.position.set(0.4, 3.3, -5.6);
  group.add(back);

  // Reactive cyan bounce from the arc reactor & eyes onto chest/jaw/robot arms
  const reactor = new THREE.PointLight(0x7beeff, 0, 4.4, 2);
  reactor.position.set(0, 1.38, 0.42);
  group.add(reactor);

  // Transient warm spark-flash light placed at the latest clamp / rivet strike
  const spark = new THREE.PointLight(0xffaa52, 0, 3.8, 2);
  spark.position.set(0, 1.2, 0.3);
  group.add(spark);

  return {
    ambient,
    hemi,
    key,
    rim,
    front,
    back,
    reactor,
    spark,
    group,
  };
}
