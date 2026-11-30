import type {
  ClientControlMessage,
  MatchMode,
  PeerInfo,
  ServerControlMessage,
  SuitVariant,
} from './protocol';
import { sanitizeRoomCode } from './protocol';

export type TransportStatus = 'disconnected' | 'connecting' | 'connected' | 'error';
export type TransportBackend = 'websocket' | 'local';

export interface ConnectOptions {
  room: string;
  suit: SuitVariant;
  mode: MatchMode;
  callsign?: string;
  /** Override server base URL (e.g. wss://stark-flight-mp.workers.dev). */
  serverUrl?: string;
}

/**
 * Transport abstraction so the game can run over Cloudflare Durable Objects
 * WebSockets today, a same-browser BroadcastChannel for instant 2-tab tests,
 * or a WebRTC DataChannel in the future without touching sim code.
 */
export interface NetTransport {
  readonly backend: TransportBackend;
  readonly status: TransportStatus;
  readonly rttMs: number;
  readonly endpointLabel: string;
  onStatus: (status: TransportStatus, detail?: string) => void;
  onControl: (msg: ServerControlMessage) => void;
  onBinary: (buf: ArrayBuffer) => void;
  connect(opts: ConnectOptions): void;
  disconnect(): void;
  sendControl(msg: ClientControlMessage): void;
  sendBinary(buf: ArrayBuffer): void;
}

const LOCAL_HOST_RE = /^(localhost|127\.0\.0\.1|\[?::1\]?)$/;
const LAN_HOST_RE = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/;

/**
 * Resolve the WebSocket server base URL: explicit override, `?server=`, `VITE_MP_SERVER`, then the page's own
 * origin whenever Vite serves it (dev, preview, LAN, or a tunnel), since the relay rides the same port at `/room/:code`.
 */
export function resolveServerBaseUrl(override?: string): string | null {
  const clean = (s: string) => s.trim().replace(/\/+$/, '');
  if (override && override.trim()) return clean(override);

  if (typeof location !== 'undefined') {
    const q = new URLSearchParams(location.search).get('server');
    if (q && q.trim()) return clean(q);
  }

  const env = (import.meta as unknown as { env?: Record<string, string | boolean | undefined> }).env;
  const envUrl = env?.VITE_MP_SERVER;
  if (typeof envUrl === 'string' && envUrl.trim()) return clean(envUrl);

  if (typeof location !== 'undefined' && location.origin.startsWith('http')) {
    const host = location.hostname;
    if (env?.DEV === true || LOCAL_HOST_RE.test(host) || LAN_HOST_RE.test(host) || host.endsWith('.local')) {
      return location.origin;
    }
  }
  return null;
}

function toWsUrl(base: string, room: string, rejoin = ''): string {
  const wsBase = base.replace(/^http:\/\//i, 'ws://').replace(/^https:\/\//i, 'wss://');
  const url = `${wsBase}/room/${encodeURIComponent(sanitizeRoomCode(room) || 'MALIBU')}`;
  return rejoin ? `${url}?rejoin=${encodeURIComponent(rejoin)}` : url;
}

/** A socket that has not opened by now is treated as lost (firewalls that drop packets never send a refusal). */
const CONNECT_TIMEOUT_MS = 6000;
/** No pong for this long on an open socket means a half-open link (Wi-Fi roam, laptop sleep). */
const PONG_TIMEOUT_MS = 7000;
const RETRY_DELAYS_MS = [500, 1000, 2000, 4000, 8000];
/** Give up after this many consecutive failures without ever reaching the relay. */
const MAX_RETRIES = 12;

/**
 * Production & local-relay WebSocket transport targeting `server/worker.ts`
 * (Cloudflare Durable Objects) or `server/dev-relay.mjs` (hosted by Vite on the page's own port).
 * Dropped or refused links retry with backoff until `disconnect()`; the room code survives, so both pilots
 * land back in the same room when the relay returns.
 */
export class WebSocketTransport implements NetTransport {
  readonly backend: TransportBackend = 'websocket';
  status: TransportStatus = 'disconnected';
  rttMs = 0;
  endpointLabel = '';

  onStatus: (status: TransportStatus, detail?: string) => void = () => {};
  onControl: (msg: ServerControlMessage) => void = () => {};
  onBinary: (buf: ArrayBuffer) => void = () => {};

  private ws: WebSocket | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private lastPongAt = 0;
  private opts: ConnectOptions | null = null;
  private base = '';
  /** Our id in the room, so a reconnect takes back our own seat (same id, role and suit). */
  private selfId = '';
  private failures = 0;
  private lastTick = 0;
  private readonly retryNow = () => {
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
      this.open();
    }
  };

  connect(opts: ConnectOptions): void {
    this.disconnect();
    const base = resolveServerBaseUrl(opts.serverUrl);
    if (!base) {
      this.setStatus('error', 'NO SERVER CONFIGURED · SET VITE_MP_SERVER OR USE LOCAL 2-TAB');
      return;
    }
    this.opts = opts;
    this.base = base;
    this.selfId = '';
    this.endpointLabel = base.replace(/^(wss?|https?):\/\//, '');
    this.failures = 0;
    if (typeof window !== 'undefined') window.addEventListener('online', this.retryNow);
    this.open();
  }

  private open(): void {
    const opts = this.opts;
    if (!opts) return;
    this.setStatus(
      'connecting',
      this.failures === 0 ? `LINKING ${this.endpointLabel}` : `RELINKING ${this.endpointLabel} · TRY ${this.failures + 1}`,
    );

    let ws: WebSocket;
    try {
      ws = new WebSocket(toWsUrl(this.base, opts.room, this.selfId));
    } catch (err) {
      this.opts = null;
      this.setStatus('error', err instanceof Error ? err.message : 'WEBSOCKET INIT FAILED');
      return;
    }
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    this.connectTimer = setTimeout(() => this.drop(ws), CONNECT_TIMEOUT_MS);

    ws.addEventListener('open', () => {
      if (this.ws !== ws) return;
      this.clearConnectTimer();
      this.failures = 0;
      this.setStatus('connected', 'ONLINE');
      this.sendControl({
        type: 'hello',
        suit: opts.suit,
        mode: opts.mode,
        callsign: opts.callsign,
      });
      this.startPing();
    });

    ws.addEventListener('message', (ev) => {
      if (this.ws !== ws) return;
      if (ev.data instanceof ArrayBuffer) {
        this.onBinary(ev.data);
        return;
      }
      if (typeof ev.data === 'string') {
        let parsed: ServerControlMessage;
        try {
          parsed = JSON.parse(ev.data) as ServerControlMessage;
        } catch {
          return;
        }
        if (parsed.type === 'welcome') this.selfId = parsed.id;
        if (parsed.type === 'pong') {
          this.lastPongAt = performance.now();
          const rtt = Math.max(0, Math.round(performance.now() - parsed.t));
          this.rttMs = this.rttMs > 0 ? Math.round(this.rttMs * 0.65 + rtt * 0.35) : rtt;
        }
        this.onControl(parsed);
      }
    });

    ws.addEventListener('close', () => this.drop(ws));
    ws.addEventListener('error', () => this.drop(ws));
  }

  /** The socket failed, closed, or went silent: tear it down once and schedule the next attempt. */
  private drop(ws: WebSocket): void {
    if (this.ws !== ws) return;
    this.ws = null;
    this.stopPing();
    this.clearConnectTimer();
    try {
      ws.close();
    } catch {
      /* ignore */
    }
    if (!this.opts) return;
    this.rttMs = 0;
    this.failures++;
    if (this.failures > MAX_RETRIES) {
      this.opts = null;
      this.setStatus('error', `UNREACHABLE (${this.endpointLabel}) · IS npm run dev RUNNING?`);
      return;
    }
    const delay = RETRY_DELAYS_MS[Math.min(this.failures - 1, RETRY_DELAYS_MS.length - 1)];
    this.setStatus('connecting', `LINK LOST · RETRYING IN ${Math.ceil(delay / 1000)}s (${this.failures}/${MAX_RETRIES})`);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.open();
    }, delay);
  }

  disconnect(): void {
    this.opts = null;
    this.stopPing();
    this.clearConnectTimer();
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    if (typeof window !== 'undefined') window.removeEventListener('online', this.retryNow);
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      try {
        ws.close(1000, 'leave');
      } catch {
        /* ignore */
      }
    }
    this.rttMs = 0;
    if (this.status !== 'disconnected') this.setStatus('disconnected');
  }

  sendControl(msg: ClientControlMessage): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  sendBinary(buf: ArrayBuffer): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(buf);
    }
  }

  private startPing(): void {
    this.stopPing();
    this.lastPongAt = performance.now();
    this.sendControl({ type: 'ping', t: performance.now() });
    this.lastTick = performance.now();
    this.pingTimer = setInterval(() => {
      // A page that was frozen (building a suit, compiling shaders, in the
      // background) heard nothing because it wasn't listening: start the
      // silence count over rather than calling a live link dead
      const now = performance.now();
      if (now - this.lastTick > 4000) this.lastPongAt = now;
      this.lastTick = now;
      if (this.ws && now - this.lastPongAt > PONG_TIMEOUT_MS) {
        this.drop(this.ws);
        return;
      }
      this.sendControl({ type: 'ping', t: performance.now() });
    }, 2000);
  }

  private stopPing(): void {
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private clearConnectTimer(): void {
    if (this.connectTimer !== null) {
      clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
  }

  private setStatus(next: TransportStatus, detail?: string): void {
    this.status = next;
    this.onStatus(next, detail);
  }
}

type LocalEnvelope =
  | { kind: 'join'; from: string; peer: PeerInfo; startedAt: number }
  | { kind: 'here'; from: string; to: string; peer: PeerInfo; startedAt: number }
  | { kind: 'update'; from: string; peer: PeerInfo }
  | { kind: 'leave'; from: string }
  | { kind: 'event'; from: string; event: unknown }
  | { kind: 'bin'; from: string; data: ArrayBuffer };

/**
 * Zero-server same-browser transport backed by `BroadcastChannel`.
 * Open two tabs on the same origin (even on Vercel without a Worker deployed)
 * and fly Iron Man + War Machine together immediately.
 */
export class BroadcastChannelTransport implements NetTransport {
  readonly backend: TransportBackend = 'local';
  status: TransportStatus = 'disconnected';
  rttMs = 1;
  endpointLabel = 'LOCAL 2-TAB';

  onStatus: (status: TransportStatus, detail?: string) => void = () => {};
  onControl: (msg: ServerControlMessage) => void = () => {};
  onBinary: (buf: ArrayBuffer) => void = () => {};

  private ch: BroadcastChannel | null = null;
  private selfId = '';
  private selfPeer: PeerInfo | null = null;
  private room = '';
  private startedAt = 0;
  private remotePeer: PeerInfo | null = null;
  private unloadHandler: (() => void) | null = null;

  connect(opts: ConnectOptions): void {
    this.disconnect();
    if (typeof BroadcastChannel === 'undefined') {
      this.setStatus('error', 'BROADCAST CHANNEL UNSUPPORTED');
      return;
    }
    this.room = sanitizeRoomCode(opts.room) || 'MALIBU';
    this.selfId = Math.random().toString(36).slice(2, 10);
    this.startedAt = Date.now();
    this.remotePeer = null;

    this.selfPeer = {
      id: this.selfId,
      role: 'host',
      suit: opts.suit,
      mode: opts.mode,
      callsign: opts.callsign ?? (opts.suit === 'warmachine' ? 'RHODES' : 'STARK'),
    };

    const ch = new BroadcastChannel(`stark-flight-mp:${this.room}`);
    this.ch = ch;
    this.setStatus('connected', 'LOCAL 2-TAB');

    ch.onmessage = (ev: MessageEvent<LocalEnvelope>) => {
      const m = ev.data;
      if (!m || m.from === this.selfId) return;

      if (m.kind === 'bin') {
        this.onBinary(m.data);
        return;
      }

      if (m.kind === 'join') {
        // An existing tab hears a new tab arrive -> reply with `here`
        const incoming: PeerInfo = { ...m.peer, role: 'guest' };
        this.remotePeer = incoming;
        if (this.selfPeer) {
          ch.postMessage({
            kind: 'here',
            from: this.selfId,
            to: m.from,
            peer: this.selfPeer,
            startedAt: this.startedAt,
          } satisfies LocalEnvelope);
        }
        this.onControl({ type: 'peerJoined', peer: incoming });
        return;
      }

      if (m.kind === 'here' && m.to === this.selfId) {
        // We joined an existing host tab -> adopt guest role & host's clock
        this.remotePeer = m.peer;
        if (this.selfPeer) {
          this.selfPeer.role = 'guest';
          this.selfPeer.mode = m.peer.mode;
        }
        this.startedAt = m.startedAt;
        this.onControl({
          type: 'welcome',
          id: this.selfId,
          room: this.room,
          role: 'guest',
          suit: this.selfPeer?.suit ?? opts.suit,
          mode: m.peer.mode,
          peers: [m.peer],
          worldTime: (Date.now() - this.startedAt) / 1000,
        });
        return;
      }

      if (m.kind === 'update') {
        this.remotePeer = m.peer;
        this.onControl({ type: 'peerUpdated', peer: m.peer });
        return;
      }

      if (m.kind === 'leave') {
        if (this.remotePeer?.id === m.from) {
          this.remotePeer = null;
          let newHostId: string | undefined;
          if (this.selfPeer && this.selfPeer.role !== 'host') {
            this.selfPeer.role = 'host';
            newHostId = this.selfId;
          }
          this.onControl({ type: 'peerLeft', id: m.from, newHostId });
        }
        return;
      }

      if (m.kind === 'event') {
        this.onControl({ type: 'event', from: m.from, event: m.event as never });
      }
    };

    // Emit initial welcome as host; if another tab responds with `here`, we transition cleanly to guest
    this.onControl({
      type: 'welcome',
      id: this.selfId,
      room: this.room,
      role: 'host',
      suit: this.selfPeer.suit,
      mode: this.selfPeer.mode,
      peers: [],
      worldTime: 0,
    });

    ch.postMessage({
      kind: 'join',
      from: this.selfId,
      peer: this.selfPeer,
      startedAt: this.startedAt,
    } satisfies LocalEnvelope);

    if (typeof window !== 'undefined') {
      this.unloadHandler = () => this.disconnect();
      window.addEventListener('beforeunload', this.unloadHandler);
    }
  }

  disconnect(): void {
    if (this.unloadHandler && typeof window !== 'undefined') {
      window.removeEventListener('beforeunload', this.unloadHandler);
      this.unloadHandler = null;
    }
    if (this.ch) {
      try {
        this.ch.postMessage({ kind: 'leave', from: this.selfId } satisfies LocalEnvelope);
        this.ch.close();
      } catch {
        /* ignore */
      }
      this.ch = null;
    }
    this.remotePeer = null;
    if (this.status !== 'disconnected') this.setStatus('disconnected');
  }

  sendControl(msg: ClientControlMessage): void {
    if (!this.ch || !this.selfPeer) return;
    if (msg.type === 'hello' || msg.type === 'select') {
      if (msg.suit) {
        this.selfPeer.suit = msg.suit;
        if (!msg.callsign) this.selfPeer.callsign = msg.suit === 'warmachine' ? 'RHODES' : 'STARK';
      }
      if (msg.callsign) this.selfPeer.callsign = msg.callsign;
      if (msg.mode) this.selfPeer.mode = msg.mode;
      this.ch.postMessage({ kind: 'update', from: this.selfId, peer: { ...this.selfPeer } } satisfies LocalEnvelope);
    } else if (msg.type === 'event') {
      this.ch.postMessage({ kind: 'event', from: this.selfId, event: msg.event } satisfies LocalEnvelope);
    }
  }

  sendBinary(buf: ArrayBuffer): void {
    if (!this.ch) return;
    this.ch.postMessage({ kind: 'bin', from: this.selfId, data: buf } satisfies LocalEnvelope);
  }

  private setStatus(next: TransportStatus, detail?: string): void {
    this.status = next;
    this.onStatus(next, detail);
  }
}
