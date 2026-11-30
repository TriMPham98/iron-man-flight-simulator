import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocketTransport } from './transport';

class FakeSocket {
  static OPEN = 1;
  static all: FakeSocket[] = [];
  readyState = 0;
  binaryType = '';
  sent: string[] = [];
  private handlers: Record<string, ((ev: unknown) => void)[]> = {};
  constructor(public url: string) {
    FakeSocket.all.push(this);
  }
  addEventListener(type: string, fn: (ev: unknown) => void): void {
    (this.handlers[type] ??= []).push(fn);
  }
  emit(type: string, ev: unknown = {}): void {
    if (type === 'open') this.readyState = 1;
    for (const fn of this.handlers[type] ?? []) fn(ev);
  }
  send(data: string): void {
    this.sent.push(data);
  }
  close(): void {
    this.readyState = 3;
  }
}

const opts = { room: 'STARK1', suit: 'ironman' as const, mode: 'coop' as const, serverUrl: 'ws://relay.test' };
const last = () => FakeSocket.all[FakeSocket.all.length - 1];

describe('WebSocketTransport reconnect', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    FakeSocket.all = [];
    vi.stubGlobal('WebSocket', FakeSocket);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('retries a refused relay with backoff and recovers when it comes up', () => {
    const t = new WebSocketTransport();
    const statuses: string[] = [];
    t.onStatus = (s) => statuses.push(s);
    t.connect(opts);
    expect(last().url).toBe('ws://relay.test/room/STARK1');

    last().emit('error');
    last().emit('close');
    expect(t.status).toBe('connecting');
    expect(FakeSocket.all).toHaveLength(1);

    vi.advanceTimersByTime(500);
    expect(FakeSocket.all).toHaveLength(2);
    last().emit('open');
    expect(t.status).toBe('connected');
    expect(JSON.parse(last().sent[0]).type).toBe('hello');
    expect(statuses).not.toContain('error');
  });

  it('times out a socket that never opens (silently dropped packets)', () => {
    const t = new WebSocketTransport();
    t.connect(opts);
    vi.advanceTimersByTime(6000);
    expect(t.status).toBe('connecting');
    vi.advanceTimersByTime(500);
    expect(FakeSocket.all).toHaveLength(2);
  });

  it('drops a half-open link that stops answering pings', () => {
    const t = new WebSocketTransport();
    t.connect(opts);
    last().emit('open');
    vi.advanceTimersByTime(8000);
    expect(t.status).toBe('connecting');
  });

  it('gives up with an error after repeated failures, and disconnect stops retries', () => {
    const t = new WebSocketTransport();
    t.connect(opts);
    for (let i = 0; i < 20 && t.status !== 'error'; i++) {
      last().emit('error');
      vi.advanceTimersByTime(8000);
    }
    expect(t.status).toBe('error');

    const t2 = new WebSocketTransport();
    t2.connect(opts);
    last().emit('error');
    const before = FakeSocket.all.length;
    t2.disconnect();
    vi.advanceTimersByTime(10000);
    expect(FakeSocket.all).toHaveLength(before);
    expect(t2.status).toBe('disconnected');
  });

  it('takes its own seat back after the link drops', () => {
    const t = new WebSocketTransport();
    t.connect(opts);
    last().emit('open');
    last().emit('message', { data: JSON.stringify({ type: 'welcome', id: 'me42', room: 'STARK1', role: 'host', suit: 'ironman', mode: 'coop', peers: [], worldTime: 0 }) });
    last().emit('close', { code: 1006 });
    expect(t.status).toBe('connecting');
    vi.advanceTimersByTime(500);
    expect(last().url).toBe('ws://relay.test/room/STARK1?rejoin=me42');
  });
});
