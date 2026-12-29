# Phone access (remote control)

Switchboard can serve its own UI to a phone (or any browser) on the same network: the laptop's Wi-Fi, the phone's
hotspot in a car, or a Tailscale network. The phone gets the same screens with a mobile layout, installable to the
home screen (PWA manifest, no service worker), after pairing once with a QR code or a 6-digit code.

It is **off by default**. When on, anyone who can reach the port still needs a paired device's session cookie;
pairing needs a token or code shown only in the desktop app. A paired device can do everything the desktop UI can
(including starting agents), except the actions listed under "Not available remotely".

## Modules

| File                                | Contents                                                                                                                  |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `src/shared/remote.ts`              | Wire protocol: constants (cookie, header, paths), RPC types, the remote allowlist, push message type                      |
| `src/main/remote/auth.ts`           | `RemoteAuth`: secret, devices, pairing tokens/codes, session cookies, CSRF tokens, rate limits. Pure logic + a JSON store |
| `src/main/remote/server.ts`         | `startRemoteServer(opts)`: HTTP server for static files, `/api/*` and the WebSocket                                       |
| `src/main/remote/addresses.ts`      | `lanUrls(port, interfaces)`: the URLs a phone can use                                                                     |
| `src/main/remote/service.ts`        | `RemoteService`: start/stop from settings, status, pairing, revoke; used by IPC                                           |
| `src/renderer/transport/web.ts`     | `createWebApi()`: a `SwitchboardApi` over fetch + WebSocket (the renderer in a phone browser)                             |
| `src/renderer/screens/Pair.tsx`     | Pairing screen shown in web mode when not paired                                                                          |
| `src/renderer/screens/Settings.tsx` | New "Phone access" section (desktop only)                                                                                 |

## `RemoteAuth` (`src/main/remote/auth.ts`)

```ts
export interface RemoteDevice {
  id: string;
  name: string;
  createdAt: number;
  lastSeenAt: number;
}
export interface PairingOffer {
  token: string;
  code: string;
  expiresAt: number;
}

export class RemoteAuth {
  /** Loads or creates `<dir>/remote.json` ({ secret, devices }); the secret is 32 random bytes, hex. */
  constructor(dir: string, opts?: { now?: () => number; pairingTtlMs?: number; maxCodeAttempts?: number });
  /** Starts a pairing: a 64-hex-char token and a 6-digit numeric code, valid for pairingTtlMs (default 10 min).
   *  Starting a new pairing invalidates the previous one. */
  startPairing(): PairingOffer;
  /** Completes pairing with the token OR the code. On success creates a device and returns it with its cookie value.
   *  The pairing is single-use. A wrong code counts an attempt; after maxCodeAttempts (default 5) wrong codes the
   *  pairing is cancelled. Expired/unknown/used → null. Token comparison is constant-time. */
  pair(input: { token?: string; code?: string; deviceName?: string }): { device: RemoteDevice; cookie: string } | null;
  /** cookie = `<deviceId>.<hex HMAC-SHA256(secret, deviceId)>`. Returns the device if the signature is valid and the
   *  device exists (not revoked), updating lastSeenAt (persisted at most once a minute). Otherwise null. */
  verifyCookie(cookie: string | undefined): RemoteDevice | null;
  /** hex HMAC-SHA256(secret, 'csrf:' + deviceId) */
  csrfFor(deviceId: string): string;
  /** Constant-time comparison against csrfFor(deviceId). */
  checkCsrf(deviceId: string, token: string | undefined): boolean;
  devices(): RemoteDevice[];
  revoke(deviceId: string): boolean;
  /** Sliding-window limiter for /api/pair: at most 10 attempts per 60 s per key (the client IP). */
  allowPairAttempt(key: string): boolean;
}
```

Device ids: 16 random bytes, hex. Device name: trimmed, at most 60 characters, default `"Phone"`. The store is written
atomically; a corrupt `remote.json` is backed up as `remote.json.corrupt-<time>` and replaced (all devices must
re-pair).

## Server (`src/main/remote/server.ts`)

```ts
export interface RemoteServerOptions {
  port: number; // 0 = any free port (tests)
  host?: string; // default '0.0.0.0'
  auth: RemoteAuth;
  staticDir: string; // the built renderer (out/renderer)
  /** Request handlers by IPC channel name, the same functions the desktop IPC uses. */
  handlers: Record<string, (...args: unknown[]) => unknown>;
  log?: (line: string) => void;
}
export interface RemoteServer {
  port: number;
  /** Sends a push message to every authenticated WebSocket client. */
  push(channel: string, ...args: unknown[]): void;
  /** Disconnects a device's sockets (after revoke). */
  disconnectDevice(deviceId: string): void;
  close(): Promise<void>;
}
export function startRemoteServer(opts: RemoteServerOptions): Promise<RemoteServer>;
```

HTTP API (all JSON; constants in `src/shared/remote.ts`):

| Request                                         | Auth                                 | Response                                                                                                                                                                                        |
| ----------------------------------------------- | ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/pair` `{token?, code?, deviceName?}` | none; rate limited per IP            | `200 {csrf, device}` + `Set-Cookie: sb_session=<cookie>; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000`; `401 {error}` on a bad/expired token or code; `429 {error}` when rate limited     |
| `GET /api/session`                              | cookie                               | `200 {authenticated: true, csrf, device}` or `200 {authenticated: false}`                                                                                                                       |
| `POST /api/rpc` `{method, args}`                | cookie + `x-switchboard-csrf` header | `200 {ok: true, result}`; `200 {ok: false, error}` when the handler throws (error = message); `401` no/invalid cookie; `403` bad CSRF or a method not in `REMOTE_METHODS`; `400` malformed body |
| `GET /api/ws` (WebSocket upgrade)               | cookie                               | push messages `{type: 'push', channel, args}`; the server pings every 20 s                                                                                                                      |
| `POST /api/logout`                              | cookie + CSRF                        | revokes this device, clears the cookie                                                                                                                                                          |
| anything else, GET                              | none                                 | static files from `staticDir`; unknown paths without an extension → `index.html` (SPA); `..` traversal → 404                                                                                    |

Rules:

- Requests whose `Origin` header is present and differs from `http(s)://<Host header>` are rejected with `403`
  (POSTs and the WebSocket upgrade). This blocks other websites from driving the API.
- Bodies over 1 MB → `413`.
- `/api/*` responses send `Cache-Control: no-store`. Every response sends `X-Content-Type-Options: nosniff`,
  `Referrer-Policy: no-referrer`, and HTML responses the same Content-Security-Policy as `index.html`.
- Credentials never appear in logs (no cookies, tokens, codes or CSRF values).
- `push` only reaches sockets whose device is still valid; `disconnectDevice` closes them with code 4401.

`REMOTE_METHODS` (in `src/shared/remote.ts`) is every request channel in `IPC` **except** `system:pickFolder` (needs a
desktop dialog), `engines:login` (opens a terminal on the laptop), `settings:update` (settings include executable paths
and start commands), and every `remote:*` channel (managing phone access stays on the desktop).

## Remote service and desktop UI

`RemoteService` (`src/main/remote/service.ts`): `start()`/`stop()` according to `settings.remote.enabled`,
`status(): RemoteStatus`, `startPairing(): Promise<PairingInfo>` (adds `url` = first LAN URL + `/#pair=<token>`,
and `qrSvg` = an SVG QR code of that URL from the `qrcode` package), `revoke(id)`, `onChange(cb)`.
`lanUrls(port, os.networkInterfaces())` lists `http://<ipv4>:<port>` for every non-internal IPv4 address, private
ranges (10/8, 172.16/12, 192.168/16, 100.64/10 for Tailscale) first.

IPC (desktop only): `remote:status`, `remote:setEnabled(enabled)`, `remote:startPairing`, `remote:revoke(id)`;
push `push:remote` with `RemoteStatus`. Settings → **Phone access**: on/off switch, the URLs, **Pair a phone** (QR code,
6-digit code, countdown), paired devices with last seen and **Remove**, and a note that Windows asks once to allow the
app on private networks.

## Web client (`src/renderer/transport/web.ts`, `Pair.tsx`)

- `api.ts` exports `window.switchboard` when present (desktop) and `createWebApi()` otherwise.
- `createWebApi(base = location.origin)`: every `SwitchboardApi` request method maps to `POST /api/rpc` with
  `{method: <IPC channel>, args}` (`credentials: 'same-origin'`, header `x-switchboard-csrf`). `{ok:false,error}`
  rejects with `Error(error)`; HTTP 401 rejects with a `NotPairedError`. Methods not available remotely reject with a
  clear message (`pickFolder` resolves `null`).
- `on.*` listeners attach to one WebSocket (`/api/ws`), opened on first subscribe, reconnecting with backoff 1 s → 10 s;
  after a reconnect the app re-fetches sessions and the open session's events (the store exposes `resync()`).
- `isRemote: true` on the web API (desktop API: absent) so the UI can hide desktop-only controls (Browse, Sign in,
  Settings edits, Phone access).
- The app first calls `GET /api/session`. Not authenticated → `Pair` screen: if the URL hash has `#pair=<token>` it
  pairs automatically (then clears the hash); otherwise it asks for the 6-digit code and a device name.

## Mobile layout and PWA

- At widths ≤ 760 px: the top bar shows brand, route pill and New task; navigation becomes a bottom tab bar; the
  Sessions screen shows either the list or the selected session (with a Back button), and the session's activity
  panels move below the timeline behind tabs (**Timeline** / **Files** / **Agents** / **Stats**). Touch targets ≥ 44 px.
- `src/renderer/public/manifest.webmanifest` (name Switchboard, `display: standalone`, theme `#0E0F11`), icons 192,
  512 and maskable 512 made from `build/icon.png`, and `apple-touch-icon.png`; `index.html` links the manifest and sets
  `theme-color` and `viewport-fit=cover`. No service worker.

## Security notes

- Plain HTTP on the local network: anyone on the same network can see traffic. Use it on networks you trust (your
  phone's hotspot, home Wi-Fi) or over Tailscale (encrypted). The docs and the Settings section say so.
- Pairing tokens are single-use and expire; codes allow 5 wrong tries; `/api/pair` is rate limited per IP.
- A paired phone can start agents with any permission level on any folder, exactly like the desktop.
