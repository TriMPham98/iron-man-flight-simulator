import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAudioEngine } from './engine';

describe('workshop audio engine stability and handoff voice retention', () => {
  const origAudio = globalThis.Audio;
  const origWindow = globalThis.window;

  afterEach(() => {
    globalThis.Audio = origAudio;
    globalThis.window = origWindow;
  });

  it('preserves handoff and launch voices on stopAllExcept with predicate', () => {
    const paused: string[] = [];
    class FakeAudio {
      preload = 'auto';
      src = '';
      currentSrc = '';
      volume = 1;
      playbackRate = 1;
      currentTime = 0;
      readyState = 4;
      duration = 2;
      play = vi.fn(() => Promise.resolve());
      pause = vi.fn(() => {
        paused.push(this.src);
      });
      load = vi.fn();
      removeAttribute = vi.fn();
      addEventListener = vi.fn();
      removeEventListener = vi.fn();
    }

    globalThis.Audio = FakeAudio as unknown as typeof Audio;
    globalThis.window = {
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      addEventListener: vi.fn(),
    } as unknown as Window & typeof globalThis;

    const engine = createAudioEngine();
    engine.play({ id: 'timeline-1', file: 'impact.mp3', offset: 0, duration: 1 });
    engine.play({ id: 'handoff-hud', file: 'binary-code-interface.mp3', offset: 0, duration: 1.8 });
    engine.play({ id: 'launch-1', file: 'thruster-burn.mp3', offset: 0, duration: 2 });

    expect(engine.activeCount()).toBe(3);

    engine.stopAllExcept(['jarvis-startup', 'handoff-hud'], (id) => id.startsWith('launch-'));

    // Only the timeline clip should have been stopped; handoff + launch survive seekCycle()
    expect(engine.activeCount()).toBe(2);
    expect(paused.some((s) => s.includes('impact.mp3'))).toBe(true);
    expect(paused.some((s) => s.includes('binary-code-interface.mp3'))).toBe(false);
    expect(paused.some((s) => s.includes('thruster-burn.mp3'))).toBe(false);
  });

  it('probeDuration resolves cleanly within timeout when media events never fire', async () => {
    class SilentAudio {
      preload = 'metadata';
      src = '';
      duration = Number.NaN;
      load = vi.fn();
      removeAttribute = vi.fn();
      addEventListener = vi.fn();
      removeEventListener = vi.fn();
    }
    globalThis.Audio = SilentAudio as unknown as typeof Audio;
    globalThis.window = {
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      addEventListener: vi.fn(),
    } as unknown as Window & typeof globalThis;

    const engine = createAudioEngine();
    const t0 = performance.now();
    const dur = await engine.probeDuration('jarvis-startup.mp3', 40);
    expect(dur).toBe(1);
    expect(performance.now() - t0).toBeLessThan(300);
  });
});
