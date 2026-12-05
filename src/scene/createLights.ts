import * as THREE from 'three';

export interface SceneLights {
  ambient: THREE.AmbientLight;
  hemi: THREE.HemisphereLight;
  key: THREE.DirectionalLight;
  rim: THREE.DirectionalLight;
  fill: THREE.DirectionalLight;
  front: THREE.DirectionalLight;
  kick: THREE.DirectionalLight;
  /** Cool rear fill — illuminates back plates when orbiting behind the suit. */
  back: THREE.DirectionalLight;
  /** Reactive cyan chest/face fill driven by arc reactor + eyes power (always in scene, 0 when off). */
  reactor: THREE.PointLight;
  /** Transient warm orange flash driven by clamp / rivet spark bursts (always in scene, 0 when idle). */
  spark: THREE.PointLight;
  group: THREE.Group;
}

/**
 * Hangar lighting rig + two pre-mounted reactive point lights (reactor bounce
 * and spark flash). Keeping both in the scene at intensity 0 avoids any
 * mid-sequence shader recompilation.
 */
export function createLights(): SceneLights {
  const group = new THREE.Group();
  group.name = 'lights';

  const ambient = new THREE.AmbientLight(0x4a5570, 1.25);
  group.add(ambient);

  const hemi = new THREE.HemisphereLight(0xa8c4e8, 0x2a1820, 1.55);
  group.add(hemi);

  // Warm-white key — gold F0 * warm light keeps yellow specular
  const key = new THREE.DirectionalLight(0xfff0dd, 3.6);
  key.position.set(4, 7.5, 3.5);
  group.add(key);

  // Cool cyan rim for red plate edges (lower so it doesn't bleach gold)
  const rim = new THREE.DirectionalLight(0x7ad4f0, 2.2);
  rim.position.set(-5, 3.8, -3.2);
  group.add(rim);

  const fill = new THREE.DirectionalLight(0xb0a0e0, 1.15);
  fill.position.set(-2.8, 1.8, 3.5);
  group.add(fill);

  // Soft warm front — readable face/chest without white clipping
  const front = new THREE.DirectionalLight(0xfff5ea, 2.6);
  front.position.set(0.4, 2.8, 5.5);
  group.add(front);

  const frontSide = new THREE.DirectionalLight(0xffe8d0, 1.6);
  frontSide.position.set(3.2, 2, 4.5);
  group.add(frontSide);

  const kick = new THREE.DirectionalLight(0x5ec8d8, 0.7);
  kick.position.set(0.2, -1.8, 2.8);
  group.add(kick);

  // Cool steel-cyan rear — hangar bounce matching rim/reactor palette so the
  // spine and calf plates read when the camera orbits behind the figure.
  const back = new THREE.DirectionalLight(0x9ad8f0, 2.0);
  back.position.set(1.2, 3.6, -5.8);
  group.add(back);

  // Soft warm rear kick — keeps gold trim from going dead black on the back
  const backWarm = new THREE.DirectionalLight(0xffe4c8, 0.9);
  backWarm.position.set(-2.4, 2.2, -4.5);
  group.add(backWarm);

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
    fill,
    front,
    kick,
    back,
    reactor,
    spark,
    group,
  };
}
