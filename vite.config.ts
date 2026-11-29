import { statSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { defineConfig, type Plugin } from 'vitest/config';

/** This machine's private-LAN IPv4, so invite links work for a pilot on another computer. */
function lanIPv4(): string {
  for (const addrs of Object.values(networkInterfaces())) {
    for (const a of addrs ?? []) {
      if (a.family === 'IPv4' && !a.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address)) {
        return a.address;
      }
    }
  }
  return '';
}

/** Rooms at ws(s)://<page host>/room/:code, served by the dev relay on Vite's own port (dev and preview). */
function devRelay(): Plugin {
  // Runtime URL import keeps esbuild from inlining the relay into the bundled config; the mtime query
  // reloads it after an edit (Node caches ES modules by URL across Vite's config restarts).
  const loadRelay = () => {
    const file = resolve(__dirname, 'server/dev-relay.mjs');
    return import(`${pathToFileURL(file).href}?v=${statSync(file).mtimeMs}`);
  };
  return {
    name: 'stark-mp-dev-relay',
    config: (_cfg, { command }) =>
      command === 'serve'
        ? { define: { 'import.meta.env.VITE_DEV_LAN_HOST': JSON.stringify(process.env.VITEST ? '' : lanIPv4()) } }
        : undefined,
    async configureServer(server) {
      if (process.env.VITEST || !server.httpServer) return;
      (await loadRelay()).attachRelay(server.httpServer);
    },
    async configurePreviewServer(server) {
      (await loadRelay()).attachRelay(server.httpServer);
    },
  };
}

export default defineConfig({
  plugins: [devRelay()],
  server: {
    port: 5173,
    host: true, // expose on the LAN so a second player can join the local relay
    open: false,
  },
  build: {
    target: 'es2022',
    sourcemap: true,
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        // Open-world flight sim (the finished suit, flown)
        flight: resolve(__dirname, 'flight.html'),
      },
    },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
