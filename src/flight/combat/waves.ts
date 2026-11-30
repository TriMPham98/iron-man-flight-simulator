import { isCompoundWave, type DifficultyId } from './difficulty';

/**
 * What each wave brings. The first ten are written out, each one introducing
 * something: launchers, interceptors, the frigate, a bomber for the house, a
 * jammer, the siege tank at the ninth, and at the tenth the dreadnought.
 * After that they are generated, scaling into compound multi-boss assaults
 * and elite airwings.
 */

export interface Wave {
  drones: number;
  sams: number;
  interceptors?: number;
  bombers?: number;
  jammers?: number;
  frigate?: boolean;
  boss?: boolean;
  hammer?: boolean;
  tank?: boolean;
  /** Number of Hammer Drones (when >= 1, {@link hammer} is also true). */
  hammers?: number;
  /** Supersonic flare-popping Ace Interceptors. */
  aceInterceptors?: number;
  /** Armored stand-off bombers. */
  heavyBombers?: number;
  /** ECM-piercing armored jammers. */
  armoredJammers?: number;
  /** True when multiple boss or heavy units deploy together. */
  compound?: boolean;
  line: string;
}

const WAVES: readonly Wave[] = [
  { drones: 3, sams: 0, line: 'Sir, three bogeys coming over the ridge. Drone signatures.' },
  { drones: 5, sams: 0, line: 'Five more inbound. They are learning.' },
  { drones: 4, sams: 2, line: 'Surface-to-air sites are lighting up on the ridgeline. I suggest the flares. Stay where they can see you, or they will shell the house.' },
  { drones: 3, interceptors: 2, sams: 1, line: 'Fast movers, sir. Interceptors: they will not turn with you, but they will run you down.' },
  { drones: 2, sams: 1, frigate: true, line: 'A warship off the coast, sir. Guns fore and aft, a missile launcher on the foredeck. Take the radar first.' },
  { drones: 4, sams: 2, bombers: 1, line: 'A bomber, sir, and it is not here for you. It is lining up on the house.' },
  { drones: 3, interceptors: 2, jammers: 1, sams: 2, line: 'Something out there is jamming the seekers. Find the emitter and shoot it down by hand.' },
  { drones: 2, interceptors: 1, sams: 1, hammer: true, line: 'Sir — single supersonic contact, Hammer Industries signature. A combat drone, inbound at Mach 1.' },
  { drones: 3, interceptors: 2, sams: 2, tank: true, line: 'Ground contact inland, sir: a siege tank, and its gun is meant for the house. The front plate will shrug off almost anything. Hit it from above or behind.' },
  { drones: 0, interceptors: 2, sams: 0, boss: true, line: 'Sir, that is not a drone. Something very large is coming in off the sea, and it is heading for the house.' },
];

function endlessWaveLine(opts: {
  boss: boolean;
  frigate: boolean;
  tank: boolean;
  hammers: number;
  heavyBombers: number;
  armoredJammers: number;
}): string {
  const { boss, frigate, tank, hammers, heavyBombers, armoredJammers } = opts;
  if (boss && hammers >= 2) {
    return 'Dreadnought inbound with twin Hammer escorts and heavy bombers, sir. Maximum threat.';
  }
  if (boss && hammers >= 1) {
    return 'Dreadnought on approach with a Hammer drone escort and armored bombers, sir.';
  }
  if (boss) return 'Another dreadnought, sir. They do seem to have a budget.';
  if (frigate && tank) {
    return 'Compound assault, sir: warship off the coast and a siege tank pushing the ridge.';
  }
  if (frigate && hammers >= 2) {
    return 'Warship standing offshore with dual Hammer combat drones on the flank, sir.';
  }
  if (frigate && hammers === 1) {
    return 'Warship off the coast with a Hammer combat drone running interference, sir.';
  }
  if (hammers >= 2) {
    return 'Multiple Hammer signatures inbound at Mach 1, sir — dual combat drones and ace interceptors.';
  }
  if (tank && heavyBombers > 0 && armoredJammers > 0) {
    return 'Siege tank advancing under a heavy bomber wing and armored ECM, sir. Hit the top or rear.';
  }
  if (tank) return 'Another siege tank coming over the hills, sir. Same advice: top or rear.';
  if (hammers === 1) return 'Another Hammer drone on scope, sir. Supersonic, and armed — watch its chest reactor.';
  if (frigate) return 'Formation inbound, sir, and a warship standing in behind it.';
  return 'More of them, sir. Rather a lot more.';
}

function upgradeWrittenWave(n: number, base: Wave, difficulty: DifficultyId): Wave {
  if (difficulty === 'standard' || n < 3) return base;
  const isAce = difficulty === 'ace';
  const out: Wave = {
    ...base,
    drones: base.drones > 0 ? base.drones + (isAce ? 2 : 1) : 0,
    sams: base.sams > 0 ? base.sams + (isAce ? 2 : 1) : (isAce && n === 9 ? 2 : 0),
  };
  if (base.hammer) out.hammers = 1;
  if (n >= 5 && isAce) {
    out.heavyBombers = n === 6 ? 0 : 1;
  }
  if (n === 8 && !isAce) {
    out.heavyBombers = 1;
  }
  if (n >= 6 && isAce && (base.jammers ?? 0) > 0) {
    out.armoredJammers = base.jammers;
    out.jammers = 0;
  } else if (n === 8 && isAce) {
    out.armoredJammers = 1;
  }
  if (n >= 7) {
    out.aceInterceptors = 1;
  }
  if (n === 9 && isAce) {
    out.hammer = true;
    out.hammers = 1;
    out.compound = true;
    out.line = 'Dreadnought off the coast with a Hammer combat drone escort, sir. Brace for compound assault.';
  }
  return out;
}

/**
 * What a wave brings (0 = the first): the written ones (with elite upgrades on
 * Veteran/Ace past Wave 3), then endless escalating waves with compound boss
 * deployments, elite airwings, and difficulty-scaled SAM caps.
 */
export function waveAt(n: number, difficulty: DifficultyId = 'standard'): Wave {
  const index = Math.max(0, Math.floor(n));
  if (index < WAVES.length) return upgradeWrittenWave(index, WAVES[index], difficulty);

  const extra = index - WAVES.length + 1;
  const boss = extra % 5 === 0;
  const frigate = !boss && extra % 3 === 0;

  let hammers = 0;
  let tank = false;
  if (boss) {
    hammers = extra >= 10 || difficulty === 'ace' ? 2 : 1;
  } else if (frigate) {
    if (extra % 5 === 1) {
      hammers = extra >= 6 || difficulty === 'ace' ? 2 : 1;
    } else if (extra % 5 === 3) {
      tank = true;
    } else if ((extra / 3) % 2 === 1) {
      tank = true;
    } else {
      hammers = extra >= 6 || difficulty === 'ace' ? 2 : 1;
    }
  } else if (extra % 5 === 1) {
    hammers = extra >= 6 || difficulty === 'ace' ? 2 : 1;
  } else if (extra % 5 === 3) {
    tank = true;
  }

  const hammer = hammers >= 1;
  const diffTier = difficulty === 'ace' ? 2 : difficulty === 'veteran' ? 1 : 0;

  const aceInterceptors =
    (difficulty === 'ace'
      ? 1 + Math.floor((extra + 1) / 2)
      : difficulty === 'veteran'
        ? 1 + Math.floor(extra / 3)
        : extra >= 4
          ? Math.floor((extra - 2) / 3)
          : 0) + (extra % 5 === 1 ? 1 : 0);

  let heavyBombers = 0;
  if (boss) {
    heavyBombers = Math.max(1, Math.floor(extra / 5) + (difficulty === 'ace' ? 1 : 0));
  } else if (extra % 5 === 3) {
    heavyBombers = 2 + Math.floor(extra / 6) + (difficulty === 'ace' ? 1 : 0);
  } else if (extra >= 3 || difficulty !== 'standard') {
    heavyBombers = Math.floor((extra + diffTier) / 3);
  }

  let armoredJammers = 0;
  if (boss) {
    armoredJammers = 1 + (extra >= 10 && difficulty !== 'standard' ? 1 : 0);
  } else if (extra % 5 === 3) {
    armoredJammers = 1 + (extra >= 8 && difficulty === 'ace' ? 1 : 0);
  } else if (difficulty === 'ace') {
    armoredJammers = extra >= 2 ? 1 + (extra >= 10 ? 1 : 0) : 0;
  } else if (difficulty === 'veteran') {
    armoredJammers = extra >= 3 && extra % 2 === 1 ? 1 : 0;
  } else {
    armoredJammers = extra >= 6 && extra % 2 === 0 ? 1 : 0;
  }

  const jammers = armoredJammers > 0 ? 0 : extra % 2;
  const samCap = difficulty === 'ace' ? 10 : difficulty === 'veteran' ? 8 : 6;
  const sams = boss
    ? Math.min(samCap, (difficulty === 'standard' ? 1 : difficulty === 'veteran' ? 2 : 3) + Math.floor(extra / 10))
    : Math.min(samCap, 3 + Math.floor(extra / 2) + diffTier);

  const compound = isCompoundWave(index, difficulty);

  return {
    drones: 4 + extra + (difficulty === 'ace' ? 3 : difficulty === 'veteran' ? 2 : 0),
    interceptors: 2 + Math.floor(extra / 2) + diffTier,
    aceInterceptors,
    bombers: boss ? 0 : 1 + Math.floor(extra / 3) + (difficulty === 'ace' ? 1 : 0),
    heavyBombers,
    jammers,
    armoredJammers,
    sams,
    frigate,
    boss,
    hammer,
    hammers,
    tank,
    compound,
    line: endlessWaveLine({ boss, frigate, tank, hammers, heavyBombers, armoredJammers }),
  };
}
