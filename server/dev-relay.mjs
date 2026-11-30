#!/usr/bin/env node
/**
 * Zero-dependency local WebSocket room relay for testing Iron Man + War Machine
 * multiplayer on localhost without needing Wrangler or any npm packages.
 *
 * Implements the same `/room/:code` protocol as `server/worker.ts`, including
 * the `?rejoin=<id>` seat swap for a pilot whose link dropped.
 * `npm run dev` hosts it on Vite's own port (see vite.config.ts); `npm run mp:dev` runs it alone on ws://localhost:8787.
 */

import http from 'node:http';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';

const PORT = Number(process.env.PORT ?? 8787);
const MAX_PLAYERS = 2;
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

/** @typedef {{ socket: import('node:net').Socket, id: string, role: 'host'|'guest', suit: 'ironman'|'warmachine', mode: 'coop'|'duel', callsign: string, buf: Buffer, closed: boolean }} Client */
/** @type {Map<string, { code: string, startedAt: number, clients: Set<Client> }>} */
const rooms = new Map();

function sanitizeRoom(raw) {
  return String(raw || '').toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 12) || 'MALIBU';
}

function encodeFrame(opcode, payload) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  const len = data.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, data]);
}

function sendFrame(client, opcode, payload) {
  if (client.closed || client.socket.destroyed) return;
  try {
    client.socket.write(encodeFrame(opcode, payload));
  } catch {
    /* ignore write after close */
  }
}

function sendJson(client, obj) {
  sendFrame(client, 0x1, Buffer.from(JSON.stringify(obj), 'utf8'));
}

function peerPublic(c) {
  return { id: c.id, role: c.role, suit: c.suit, mode: c.mode, callsign: c.callsign };
}

function consumeFrames(client, onMessage, onClose) {
  while (client.buf.length >= 2) {
    const b0 = client.buf[0];
    const b1 = client.buf[1];
    const opcode = b0 & 0x0f;
    const masked = (b1 & 0x80) !== 0;
    let payloadLen = b1 & 0x7f;
    let offset = 2;

    if (payloadLen === 126) {
      if (client.buf.length < 4) return;
      payloadLen = client.buf.readUInt16BE(2);
      offset = 4;
    } else if (payloadLen === 127) {
      if (client.buf.length < 10) return;
      payloadLen = Number(client.buf.readBigUInt64BE(2));
      offset = 10;
    }

    const maskOffset = offset;
    if (masked) offset += 4;
    if (client.buf.length < offset + payloadLen) return;

    const payload = Buffer.allocUnsafe(payloadLen);
    if (masked) {
      for (let i = 0; i < payloadLen; i++) {
        payload[i] = client.buf[offset + i] ^ client.buf[maskOffset + (i & 3)];
      }
    } else {
      client.buf.copy(payload, 0, offset, offset + payloadLen);
    }

    client.buf = client.buf.subarray(offset + payloadLen);

    if (opcode === 0x8) {
      sendFrame(client, 0x8, Buffer.alloc(0));
      onClose();
      return;
    }
    if (opcode === 0x9) {
      sendFrame(client, 0xa, payload);
      continue;
    }
    if (opcode === 0xa) continue;
    if (opcode === 0x1 || opcode === 0x2) {
      onMessage(opcode, payload);
    }
  }
}

/**
 * Handle a WebSocket upgrade for `/room/:code`. Returns false (socket untouched) for any other path, so the
 * relay can share an HTTP server with Vite, whose HMR socket upgrades on the same port.
 * @param {http.IncomingMessage} req
 * @param {import('node:net').Socket} socket
 */
function handleRoomUpgrade(req, socket) {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
  const match = url.pathname.match(/^\/room\/([^/]+)$/);
  if (!match) return false;
  const key = req.headers['sec-websocket-key'];
  if (!key) {
    socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
    socket.destroy();
    return true;
  }

  const code = sanitizeRoom(decodeURIComponent(match[1]));
  let room = rooms.get(code);
  if (!room) {
    room = { code, startedAt: Date.now(), clients: new Set() };
    rooms.set(code, room);
  }
  // A pilot whose link dropped comes back for their own seat: the old socket
  // may not have closed yet (a dead connection can linger), so it is let go
  // quietly (no peerLeft) and the pilot keeps id, role, suit and callsign
  const rejoin = url.searchParams.get('rejoin');
  const stale = rejoin ? [...room.clients].find((c) => c.id === rejoin) : undefined;
  if (stale) {
    stale.closed = true;
    room.clients.delete(stale);
    try {
      stale.socket.destroy();
    } catch {
      /* already gone */
    }
  }
  if (room.clients.size >= MAX_PLAYERS) {
    socket.write('HTTP/1.1 409 Conflict\r\nContent-Type: text/plain\r\n\r\nRoom full');
    socket.destroy();
    return true;
  }

  const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
  );
  socket.setNoDelay(true);

  const existing = [...room.clients];
  const host = existing.find((c) => c.role === 'host');
  // (a rejoin keeps its seat, unless the other pilot was handed the host's while it was away)
  const role = stale && !(stale.role === 'host' && host) ? stale.role : host ? 'guest' : 'host';
  const defaultSuit = role === 'guest' && host?.suit === 'ironman' ? 'warmachine' : 'ironman';

  /** @type {Client} */
  const client = {
    socket,
    id: stale?.id ?? crypto.randomUUID().slice(0, 8),
    role,
    suit: stale?.suit ?? defaultSuit,
    mode: stale?.mode ?? host?.mode ?? 'coop',
    callsign: stale?.callsign ?? (defaultSuit === 'warmachine' ? 'RHODES' : 'STARK'),
    buf: Buffer.alloc(0),
    closed: false,
  };
  room.clients.add(client);

  sendJson(client, {
    type: 'welcome',
    id: client.id,
    room: code,
    role: client.role,
    suit: client.suit,
    mode: client.mode,
    peers: existing.map(peerPublic),
    worldTime: (Date.now() - room.startedAt) / 1000,
  });

  for (const other of existing) {
    sendJson(other, stale ? { type: 'peerUpdated', peer: peerPublic(client) } : { type: 'peerJoined', peer: peerPublic(client) });
  }

  const cleanup = () => {
    if (client.closed) return;
    client.closed = true;
    room.clients.delete(client);
    const remaining = [...room.clients];
    let newHostId;
    if (client.role === 'host' && remaining.length > 0) {
      remaining[0].role = 'host';
      newHostId = remaining[0].id;
    }
    for (const other of remaining) {
      sendJson(other, { type: 'peerLeft', id: client.id, newHostId });
    }
    if (room.clients.size === 0) rooms.delete(code);
    try {
      socket.destroy();
    } catch {
      /* ignore */
    }
  };

  socket.on('data', (chunk) => {
    client.buf = Buffer.concat([client.buf, chunk]);
    consumeFrames(
      client,
      (opcode, payload) => {
        if (opcode === 0x2) {
          for (const other of room.clients) {
            if (other !== client) sendFrame(other, 0x2, payload);
          }
          return;
        }
        let msg;
        try {
          msg = JSON.parse(payload.toString('utf8'));
        } catch {
          return;
        }
        if (msg.type === 'ping') {
          sendJson(client, { type: 'pong', t: typeof msg.t === 'number' ? msg.t : 0, serverTime: (Date.now() - room.startedAt) / 1000 });
        } else if (msg.type === 'hello' || msg.type === 'select') {
          if (msg.suit === 'ironman' || msg.suit === 'warmachine') {
            client.suit = msg.suit;
            if (!msg.callsign) client.callsign = client.suit === 'warmachine' ? 'RHODES' : 'STARK';
          }
          if (typeof msg.callsign === 'string' && msg.callsign.trim()) {
            client.callsign = msg.callsign.trim().toUpperCase().slice(0, 14);
          }
          if (msg.mode === 'coop' || msg.mode === 'duel') {
            client.mode = msg.mode;
          }
          for (const other of room.clients) {
            if (other !== client) sendJson(other, { type: 'peerUpdated', peer: peerPublic(client) });
          }
        } else if (msg.type === 'event' && msg.event && typeof msg.event === 'object') {
          for (const other of room.clients) {
            if (other !== client) sendJson(other, { type: 'event', from: client.id, event: msg.event });
          }
        }
      },
      cleanup,
    );
  });

  socket.on('close', cleanup);
  socket.on('error', cleanup);
  return true;
}

/**
 * Serve rooms at `/room/:code` on an existing HTTP server (Vite's dev/preview server), so the game and relay
 * share one origin and one port: LAN guests, tunnels and firewalls only ever see the page's port.
 * @param {http.Server} httpServer
 */
export function attachRelay(httpServer) {
  httpServer.on('upgrade', (req, socket) => {
    handleRoomUpgrade(req, socket);
  });
}

const server = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
  if (url.pathname === '/health' || url.pathname === '/') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, service: 'stark-mp-dev', rooms: rooms.size, maxPlayers: MAX_PLAYERS }));
    return;
  }
  res.writeHead(404);
  res.end('Not found');
});

server.on('upgrade', (req, socket) => {
  if (!handleRoomUpgrade(req, socket)) {
    socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
    socket.destroy();
  }
});

// Standalone relay (`npm run mp:dev`) for pages served by something other than Vite; open them with
// `?server=ws://<host>:8787`. `npm run dev` / `vite preview` host the relay themselves via attachRelay().
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  server.on('error', (err) => {
    console.error(`[stark-mp-dev] ${err.code === 'EADDRINUSE' ? `port ${PORT} already in use` : err.message}`);
    process.exit(1);
  });
  server.listen(PORT, () => {
    console.log(`[stark-mp-dev] WebSocket room relay listening on ws://localhost:${PORT}`);
  });
}
