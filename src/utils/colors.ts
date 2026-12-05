/** Mark III–inspired titanium-gold alloy palette */
export const COLORS = {
  // Candy-apple armor red (film-adjacent, not flat)
  red: 0xa50f18,
  // Arc reactor / HUD
  reactor: 0x6ee7ff,
  reactorCore: 0xe8fcff,
  /**
   * Cool hangar void — shared by scene.background, FogExp2, CSS --bg,
   * and the WebGL clear color so loader → canvas never flashes a mismatch.
   */
  bg: 0x070b14,
} as const;
