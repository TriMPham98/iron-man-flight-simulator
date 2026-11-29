import { afterEach, describe, expect, it, vi } from 'vitest';
import { GameAudio } from './gameAudio';
import { SFX, Soundscape } from './soundscape';

function makeMockAudioContext(state: AudioContextState = 'suspended') {
  const makeParam = (initial = 0) => ({
    value: initial,
    setTargetAtTime: vi.fn(),
    setValueAtTime: vi.fn(),
    linearRampToValueAtTime: vi.fn(),
    cancelScheduledValues: vi.fn(),
  });
  const makeNode = () => ({
    connect: vi.fn(function (this: unknown, target: unknown) {
      return target;
    }),
    gain: makeParam(1),
    frequency: makeParam(20000),
    Q: makeParam(1),
    delayTime: makeParam(0),
    threshold: makeParam(-14),
    knee: makeParam(10),
    ratio: makeParam(4),
    attack: makeParam(0.004),
    release: makeParam(0.25),
    playbackRate: makeParam(1),
    positionX: makeParam(0),
    positionY: makeParam(0),
    positionZ: makeParam(0),
    start: vi.fn(),
    stop: vi.fn(),
    type: 'lowpass',
    panningModel: 'HRTF',
    distanceModel: 'inverse',
    refDistance: 10,
    rolloffFactor: 1,
    maxDistance: 100000,
    loop: false,
    buffer: null as unknown,
  });

  const ctx = {
    state,
    currentTime: 0,
    sampleRate: 48000,
    destination: makeNode(),
    listener: {
      positionX: makeParam(0),
      positionY: makeParam(0),
      positionZ: makeParam(0),
      forwardX: makeParam(0),
      forwardY: makeParam(0),
      forwardZ: makeParam(-1),
      upX: makeParam(0),
      upY: makeParam(1),
      upZ: makeParam(0),
    },
    resume: vi.fn(async () => {
      ctx.state = 'running';
    }),
    suspend: vi.fn(async () => {
      ctx.state = 'suspended';
    }),
    createGain: vi.fn(() => makeNode()),
    createDynamicsCompressor: vi.fn(() => makeNode()),
    createBiquadFilter: vi.fn(() => makeNode()),
    createDelay: vi.fn(() => makeNode()),
    createPanner: vi.fn(() => makeNode()),
    createBuffer: vi.fn(() => ({
      numberOfChannels: 1,
      length: 1,
      sampleRate: 48000,
      duration: 1 / 48000,
      getChannelData: () => new Float32Array(1),
    })),
    createBufferSource: vi.fn(() => makeNode()),
    decodeAudioData: vi.fn(async () => ({
      numberOfChannels: 1,
      length: 48000 * 5,
      sampleRate: 48000,
      duration: 5,
      getChannelData: () => new Float32Array(48000 * 5),
    })),
  };
  return ctx;
}

describe('GameAudio direct-to-flight unlock and progressive decode', () => {
  const origAudioContext = globalThis.AudioContext;
  const origAudioBuffer = globalThis.AudioBuffer;
  const origFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.AudioContext = origAudioContext;
    globalThis.AudioBuffer = origAudioBuffer;
    globalThis.fetch = origFetch;
  });

  it('resumes a suspended AudioContext inside unlock() and resolves once core files decode without waiting for slow combat files', async () => {
    class MockAudioContext {
      constructor() {
        return makeMockAudioContext('suspended') as unknown as MockAudioContext;
      }
    }
    class MockAudioBuffer {
      readonly numberOfChannels: number;
      readonly length: number;
      readonly sampleRate: number;
      readonly duration: number;
      private readonly chs: Float32Array[];
      constructor(opts: { numberOfChannels: number; length: number; sampleRate: number }) {
        this.numberOfChannels = opts.numberOfChannels;
        this.length = opts.length;
        this.sampleRate = opts.sampleRate;
        this.duration = opts.length / opts.sampleRate;
        this.chs = Array.from({ length: opts.numberOfChannels }, () => new Float32Array(opts.length));
      }
      getChannelData(i: number) {
        return this.chs[i]!;
      }
    }
    globalThis.AudioContext = MockAudioContext as unknown as typeof AudioContext;
    globalThis.AudioBuffer = MockAudioBuffer as unknown as typeof AudioBuffer;

    let resolveSlowFetch!: () => void;
    const slowUrl = SFX.explosionHuge;
    globalThis.fetch = vi.fn((url: string | URL | Request) => {
      const s = String(url);
      if (s === slowUrl) {
        return new Promise<Response>((resolve) => {
          resolveSlowFetch = () =>
            resolve({
              ok: true,
              arrayBuffer: async () => new ArrayBuffer(16),
            } as Response);
        });
      }
      return Promise.resolve({
        ok: true,
        arrayBuffer: async () => new ArrayBuffer(16),
      } as Response);
    }) as unknown as typeof fetch;

    const audio = new GameAudio();
    const mockCtx = new MockAudioContext() as unknown as ReturnType<typeof makeMockAudioContext>;
    Object.setPrototypeOf(mockCtx, MockAudioContext.prototype);
    audio.makeContext = () => mockCtx as unknown as BaseAudioContext;

    const core = [SFX.thrusterBurn, SFX.wind];
    audio.prioritize(core);
    void audio.preload([...core, slowUrl]);

    // unlock() must resolve after core buffers decode even though slowUrl hasn't resolved yet
    await audio.unlock();

    expect(mockCtx.resume).toHaveBeenCalled();
    expect(audio.ready).toBe(true);
    expect(audio.hasCoreBuffers()).toBe(true);
    expect(audio.hasBuffer(SFX.thrusterBurn)).toBe(true);
    expect(audio.hasBuffer(slowUrl)).toBe(false);

    // Soundscape.start() attaches decoded loops progressively without duplicating them
    const scape = new Soundscape(audio);
    scape.start();
    const sourcesAfterFirst = mockCtx.createBufferSource.mock.calls.length;
    // Calling start() again while some loops are still pending must not re-create already started loops
    scape.start();
    expect(mockCtx.createBufferSource.mock.calls.length).toBe(sourcesAfterFirst);

    resolveSlowFetch();
  });
});
