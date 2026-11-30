# Stark Flight Multiplayer Server

Lightweight 2-player room relay (Iron Man + War Machine) built for **Cloudflare Workers + Durable Objects** (Free Plan: $0/mo, ~14 match-hours/day free) with a zero-dependency local Node dev relay.

## 1. Local Development (No Cloudflare Account Needed)

```bash
# Game + room relay on one port (the relay rides Vite's server at ws://<host>:5173/room/:code)
npm run dev
```

Because the relay shares the page's origin, a second computer only needs to reach port 5173: open the invite link (it uses your LAN address, e.g. `http://10.0.0.x:5173/flight.html?room=…`). `vite preview` hosts the relay the same way. `npm run mp:dev` runs it standalone on port 8787 for any other static server; point the page at it with `?server=ws://<host>:8787`.

Dropped links retry automatically (backoff up to 8 s, ~1 min total) and rejoin the same room, so restarting the dev server or a Wi‑Fi blip doesn't end the session.

Open two browser tabs to `http://localhost:5173/flight.html`, press **M** (Multiplayer), host a room in Tab 1, and join with the room code in Tab 2.

*(Tip: You can also pick **LOCAL 2-TAB** mode inside the Multiplayer drawer to test two tabs on the same browser via `BroadcastChannel` without even starting the relay!)*

## 2. Free Production Deploy (Cloudflare Workers + Vercel)

1. Deploy the Durable Object Worker once (free Cloudflare account):
   ```bash
   cd server
   npx wrangler login
   npx wrangler deploy
   ```
2. Copy the deployed URL (e.g. `wss://stark-flight-mp.<your-subdomain>.workers.dev`).
3. In your **Vercel** project settings, add the environment variable:
   ```
   VITE_MP_SERVER=wss://stark-flight-mp.<your-subdomain>.workers.dev
   ```
4. Redeploy on Vercel. Both players can now join via `?room=XXXXX` invite links from anywhere!

## Reconnects

A client whose link drops retries on its own (up to 10 times, backing off) and
asks for its old seat with `/room/CODE?rejoin=<its id>`. `worker.ts` hands the
seat back (same id, role and suit) and tells the other pilot `peerUpdated`, not
`peerLeft`. `dev-relay.mjs` doesn't do the seat swap: locally a reconnect is an
ordinary join, so it only succeeds while the room has a free seat.
