# Electron desktop (decision + runbook)

**Status:** Adopted for packaged **desktop**. Complements web-dev sidecar and
mobile Bare. MVP shell lives in `desktop-electron/`.

## Intent

- **Desktop package:** Electron shell around the Vite UI.
- Hyperswarm stays **out of the renderer**. Packaged builds own a private
  sidecar child; localhost Alice/Bob testing may share or isolate sidecars
  (below).
- **Mobile:** unchanged — Expo UI + Bare worklet (`mobile-p2p-runtime.md`).
- **Out of scope:** React Native desktop, Nitro Hyperswarm modules.

## Packaged vs development

Identity is resolved by `desktop-electron/desktop-identity.mjs` from
`app.isPackaged` (not from a default `alice` role).

| | Packaged (`getnowhere` / `.deb`) | Dev harness |
|---|---|---|
| Role | none | `GNH_ROLE` (`alice` / `bob`) |
| Log prefix | `[desktop]` | `[desktop:alice]` |
| `userData` | `~/.config/getnowhere` | `~/.config/getnowhere-desktop-<role>` |
| Partition | `persist:gnh` | `persist:gnh-<role>` |
| Window title | `Get NowHere` | `Get NowHere — Alice [shared:owner]` |
| Swarm | always own sidecar; never attach | shared attach or isolated |
| Port | ephemeral (`HOLEPUNCH_PORT=0`) unless overridden | `7901` / bob isolated `7902` |
| Port handoff | Node IPC `{ type: "listening", port }` | `waitForPort` |
| Bridge token | per-launch `randomUUID()`; no lockfile | shared default or UUID |
| Single instance | yes (`requestSingleInstanceLock` after `setPath`) | no (Alice/Bob need two) |

Local bridge transport policy (ws → wss → IPC roadmap):
`docs/architecture/local-bridge-transport.md`.

Packaged builds **ignore** `GNH_ROLE`, `GNH_SWARM_MODE`, and `GNH_SIDECAR_TOKEN`.
They still honor `HOLEPUNCH_HOST`, `HOLEPUNCH_PORT`, `GNH_UI_URL`, `GNH_NODE_BIN`,
and `GNH_HOLEPUNCH_WS_URL` as operational overrides.

Pre-release note: renaming `userData` / partition orphans older
`getnowhere-desktop-alice` trees (no migration). Remove with
`rm -rf ~/.config/getnowhere-desktop-alice ~/.config/getnowhere-desktop-bob`.
After a hard kill, a stale Chromium `SingletonLock` under `~/.config/getnowhere`
can block relaunch until removed.

## Room session keys

Live send/recv keys are not part of the wallet export. Electron main encrypts
them with `safeStorage` into `room-sessions.bin` in `userData` (Alice and Bob
already have separate directories). If the Linux backend is `basic_text`,
there is no OS secret service, so the renderer stores the row on the open
wallet instead and the backup download omits it. The browser debug build
still uses `localStorage`.

## Dev: two instances on one PC (Alice / Bob)

Goal: two Electron windows, two Conceal wallets, Hyperswarm via sidecar child(ren).
**Dev only** — not used by packaged installs.

### Swarm modes (`GNH_SWARM_MODE`)

| Mode | Ports | Behavior | Use when |
|---|---|---|---|
| `shared` (default) | both use `:7901` | First binder **owns** the child; second **attaches**. Closing the owner drops the bridge for the attacher. Local WS fan-out only — **not** two independent Hyperswarm peers. | Quick UI / fan-out tests |
| `isolated` | alice `:7901`, bob `:7902` (defaults) | Each window **owns** its own sidecar. Peers meet via real DHT + Noise. | Verifying end-to-end Hyperswarm + L1 session seal |

Window title tags: `[shared:owner]`, `[shared:attach]`, or `[isolated]`.

### Per-session WS auth token

**Shared mode (Alice/Bob same PC):** default token is `gnh-desktop-shared` so both
windows always match. Owner also writes `$TMPDIR/gnh-sidecar-<host>-<port>.token`.

**Isolated mode:** each role gets a random UUID token for its own sidecar.

**IPC (default desktop transport):** Electron main sends that same token to the
sidecar with `{ type: "ipc-auth-token", token }` on the Node parent channel,
then the IPC client’s first line is `{ type: "auth", token }`. The token is
not placed in the sidecar environment or argv, and the renderer never receives
it. An empty token exits the sidecar; a second one is ignored. Shared-mode
attach reads the existing `0600` token lockfile before that auth line — a path
lock with no token lock is logged as stale, since the default would fail auth.
The socket lives in a `0700` directory and is bound under a `0177` umask, then
`chmod` `0600`. Peer-credential checks (`SO_PEERCRED`, `getpeereid`,
named-pipe ACL) are not used.

The `GNH_HOLEPUNCH_WS_URL` debug override still passes `--gnh-ws-token` in
renderer argv, so that token is readable from `/proc/<pid>/cmdline` by a
same-user process. That override is dev-only and is not a ship path.

Main hands `{ role?, bridgeTransport, … }` to preload via
`additionalArguments` (primary — same path as v0.1.6) and sync IPC
`gnh:get-desktop-info` (secondary). Default desktop transport is **native IPC**
(`bridgeTransport: "ipc"`, `sendCommand` / `onBridgeEvent` on `window.gnhDesktop`).
Set `GNH_HOLEPUNCH_WS_URL` to force loopback WebSocket (debug override).

`gnh:sidecar-command` is fail-closed: only the bound `BrowserWindow` may invoke
it, and only after `sanitizeSidecarCommand` copies `ping` / `join` / `leave` /
`frame` (64-hex `topicRef`, payload ≤ 262144 bytes). `{ type: "auth" }` never
crosses this proxy. If the NDJSON socket closes after auth, main emits
`{ type: "error", code: "sidecar_error" }` so the UI goes offline (no automatic
reconnect). `gnh:get-desktop-info` stays fail-open while the window id is
unbound (about:blank preload race). Privileged IPC also requires
`event.senderFrame.url` to match the resolved UI origin (packaged `file:` UI
directory, or loopback `http(s)` such as Vite `127.0.0.1:5173`). `will-navigate`
cancels any other document navigation; `setWindowOpenHandler` denies new
windows. `gnh:open-external-url` is the exception for a chat link: the same
window and origin checks apply, then `shell.openExternal` opens an `http` or
`https` URL in the system browser. The address never loads inside the window.
Hash-router changes stay in-page and are not blocked. `GNH_UI_URL`
must be a local file or loopback URL — a remote override is refused before
the window is created. The sidecar IPC path itself requires
first-line auth within 5s, at most 8 concurrent Unix-socket clients, and
Bare-parity command rate limits (`rate_limited` is not treated as offline).
Remote swarm ingress is capped in the sidecar (`remote_rate_limited`; also not
offline).

Legacy WS fields when `bridgeTransport === "ws"`: `holepunchWsUrl`, `wsToken`.
Preload prefers argv when present. Do **not** use `executeJavaScript` into the
page main-world (XSS surface).

v0.1.7 briefly made IPC-only the delivery path; sandboxed preload can miss
that round-trip on `about:blank`, fall back to `ws://127.0.0.1:7901` with an
empty token, and reconnect-loop while the real sidecar listens on an
ephemeral port. Register IPC before `new BrowserWindow` anyway (see
`desktop-info-ipc.cjs`).

`preload.cjs` must stay a **single file**: sandboxed preload cannot
`require('./preload-bridge.cjs')` (that threw after v0.1.6 and left
`window.gnhDesktop` undefined). Pure helpers are mirrored in
`preload-bridge.cjs` for `node --test` only. Base URL and token stay
separate — `HolepunchSidecarClient.ts` reassembles `?token=`. Root `.env`
`VITE_HOLEPUNCH_WS_URL` is browser web-dev only.

Optional: set the same `GNH_SIDECAR_TOKEN` in both terminals. Web-dev
(`npm run holepunch` without the env) stays open (no token).

### Shared-mode table

| Instance | `GNH_ROLE` | Storage | Swarm |
|---|---|---|---|
| Alice | `alice` | `userData` + `persist:gnh-alice` | First to bind `:7901` **owns** sidecar child |
| Bob | `bob` | `userData` + `persist:gnh-bob` | Attaches to existing `:7901` |

Either start order works in shared mode. Closing the **attacher** only stops that UI.

### Shell UX

- Default `BrowserWindow` size is **600×800** (onboarding-friendly width; Vite
  `.app-shell` desktop max-width remains 760px).
- No application / window menu bar (`Menu.setApplicationMenu(null)`).
- Use the window **close** control to exit.
- Close always quits that Electron app; if it owns the sidecar child, the child
  receives SIGTERM (then SIGKILL) so swarm + UI stop together for that owner.

### Commands

Install once:

```bash
npm run holepunch:install
npm run desktop:install
```

Terminal 1 — Vite UI:

```bash
npm run dev
```

Terminal 2 — Alice:

```bash
npm run desktop:alice
```

Terminal 3 — Bob:

```bash
npm run desktop:bob
```

Import / create a different wallet in each window. Live chat uses the sidecar
bridge via `window.gnhDesktop` (IPC by default; WebSocket when
`GNH_HOLEPUNCH_WS_URL` is set).

Optional env (**dev harness**; packaged ignores the first three):

| Variable | Default | Meaning | Packaged |
|---|---|---|---|
| `GNH_ROLE` | `alice` | `alice` \| `bob` (storage partition + title) | ignored |
| `GNH_SWARM_MODE` | `shared` | `shared` \| `isolated` | ignored (always isolated) |
| `GNH_SIDECAR_TOKEN` | random / shared default | Required by sidecar when set | ignored (fresh UUID) |
| `HOLEPUNCH_HOST` | `127.0.0.1` | Swarm bind / attach host | honored |
| `HOLEPUNCH_PORT` | `7901` (bob isolated: `7902`) | Sidecar listen port (`0` = ephemeral) | honored |
| `GNH_HOLEPUNCH_WS_URL` | (unset — IPC) | Forces WS base URL + token handoff | honored |
| `GNH_UI_URL` | `http://127.0.0.1:5173` (dev) / embedded `resources/ui` (packaged) | UI origin override (`loadURL`); packaged default is `loadFile` | honored |
| `GNH_NODE_BIN` | `node` (dev) / bundled runtime (packaged) | Node used to spawn sidecar | honored |

Isolated commands:

```bash
npm run desktop:alice:isolated
npm run desktop:bob:isolated
```

### Two physical machines

Use one sidecar (or one Electron app) **per machine**. Do not expect shared-mode
localhost fan-out to reach the other PC.

**Same LAN lab:** HyperDHT prefers a private-address LAN shortcut when both
peers share one reflexive public host (both off VPN). Ubuntu UFW (or similar)
default-deny will block that inbound UDP even when DHT bootstrap succeeds —
allow LAN UDP on **both** hosts for the test, then restart the apps. Allowing
TCP `7901` alone is useless (localhost bridge only). **Quick local tip:** put
**one** peer on a VPN so HyperDHT holepunches like an internet pair and you can
test L2 without editing UFW (masks the same-LAN path — see
`docs/architecture/holepunch-sidecar.md`).

**Internet / different NATs (product path):** ordinary users must **not** be
required to edit UFW or open ports. Outbound UDP + holepunch is the normal
path; hostile NAT needs an L2 relay, not a firewall cookbook.

Full triage (topic match, NAT buckets, connection-direction dedup logs):
`docs/architecture/holepunch-sidecar.md` § Two machines on one LAN.

On Linux, Electron may pass a read-only UFW advisory into the renderer after
repeated Holepunch timeouts; it never requests elevation or changes rules.

## Architecture (MVP)

```text
Alice Electron ──┐
                 ├── ws://127.0.0.1:7901 ── holepunch-sidecar (Hyperswarm)
Bob Electron ────┘
        │
        └── each loads Vite UI in an isolated session partition
```

Longer term (release packaging): embed swarm in Electron main / pear-electron
instead of a child process; keep the **same** bridge message schema.

### Bridge invariant

Same live schema as web-dev (`HolepunchSidecarClient.ts`):

- Commands: `ping` | `join` | `leave` | `frame`
- Events: `pong` | `ready` | `peers` | `frame` | `error`

### Layout

```text
desktop-electron/
  package.json
  desktop-identity.mjs  # packaged vs Alice/Bob decision table
  sidecar-command.mjs   # renderer command allowlist for gnh:sidecar-command
  ui-navigation.mjs     # UI origin allowlist + will-navigate / window-open deny
  open-external-url.mjs # http(s) check for gnh:open-external-url
  main.mjs              # window + sidecar child lifecycle; owns gnh:get-desktop-info IPC
  preload-bridge.cjs    # pure normalize/resolve helpers for node:test (mirror of preload.cjs)
  preload.cjs           # self-contained sandboxed preload → exposeInMainWorld("gnhDesktop", ...)
```

`preload.cjs` is the runtime bridge (argv + sync IPC). It never reads
`process.env`. `preload-bridge.cjs` mirrors the same normalize/resolve helpers
for `node --test` only — sandboxed preload cannot `require` sibling files
(Electron polyfill). `main.mjs` is the single place that knows
`app.isPackaged`; an independent env fallback in preload was the packaged
`GNH_ROLE=alice` leak (shell env inherited at launch).

## Delivery phases

| Phase | Scope | Networking host |
|---|---|---|
| A — now | Vite + sidecar (browser) | Node |
| B — desktop MVP | Electron + sidecar **child** (Alice/Bob share `:7901`) | Node child |
| B1 — Forge Linux | Embedded Vite `dist/` + Electron Forge zip/deb with bundled sidecar | Node child in package |
| B2 — later | Optional embed swarm in Electron main / pear-electron | In-process |
| C — mobile | Expo + Bare worklet | Bare |

Packaging runbook: `docs/builds/github-pages-and-desktop.md`.

## Wording

Prefer:

- “Electron desktop shell; Hyperswarm via a localhost sidecar child.”
- “Packaged builds use an ephemeral bridge port and a per-launch token.”
- “Close stops that app’s UI and, if it owns the sidecar, the swarm.”

Avoid:

- “The Electron renderer joins Hyperswarm.”
- “React Native desktop.”
- “Nitro Hyperswarm module.”
- Implying packaged installs are “Alice”.

See also: `mobile-p2p-runtime.md`, `holepunch-sidecar.md`, `pear-runtime.md`.
