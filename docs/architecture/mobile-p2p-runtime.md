# Mobile P2P runtime (decision)

**Status:** Decided direction for **mobile** delivery. Web-dev stays Vite +
sidecar. Packaged **desktop** is Electron — see
`docs/architecture/electron-desktop.md`.

## Problem

Earlier docs implied “Expo WebView wraps the Vite app and somehow joins Hyperswarm.”
That is misaligned with Holepunch:

- Hyperswarm needs a Bare/Node-class runtime (UDP / DHT / Noise streams).
- Plain browser and plain WebView JavaScript are **UI environments**, not Hyperswarm hosts.
- Holepunch’s documented mobile path is **Expo / React Native UI + Bare worklet**
  (`react-native-bare-kit`, `bare-expo`), with RPC/IPC to the “Pear-end.”

React Native / Expo is **mobile only** in this project. Desktop packaging uses
Electron, not React Native.

## Options considered

| Option | What it is | Verdict |
|---|---|---|
| A. Vite in Expo WebView only | Static UI in WebView; no real swarm host | **Reject** for P2P — WebView cannot own Hyperswarm |
| B. Nitro / custom native “Hyperswarm module” | Re-host DHT/UDP/Noise in a custom native module | **Reject** — out of scope; use Bare |
| C. Expo UI + Bare worklet (Hyperswarm in Bare JS) | Official Holepunch mobile shape | **Adopt (mobile)** |
| D. Vite + Node sidecar | Current `holepunch-sidecar/` | **Keep (web-dev)** |
| E. Electron desktop | Vite renderer + Hyperswarm in main / Pear-end | **Adopt (desktop)** — see `electron-desktop.md` |

## Adopted mobile architecture

```text
┌─────────────────────────────────────────────────────────────┐
│  UI (no hyperswarm import)                                  │
│  • Mobile: Expo UI (screens; optional WebView for UI only)  │
└──────────────────────────┬──────────────────────────────────┘
                           │ typed bridge (same command/event contract)
┌──────────────────────────▼──────────────────────────────────┐
│  P2P runtime (owns Hyperswarm)                              │
│  • Bare worklet via `react-native-bare-kit`                 │
└─────────────────────────────────────────────────────────────┘
```

Cross-platform map:

| Surface | UI | Hyperswarm host | Bridge |
|---|---|---|---|
| Web-dev | Vite | Node `holepunch-sidecar/` | WebSocket |
| Desktop | Vite in Electron renderer | Electron main / Pear-end | IPC / pear-bridge |
| Mobile | Expo | Bare worklet | Bare IPC |

### Invariant (all platforms)

1. UI never imports `hyperswarm`.
2. Runtime joins **32-byte** topics (`topicRef` = 64 hex chars).
3. Bridge messages follow the **current wire schema** in
   `docs/architecture/holepunch-sidecar.md` § Bridge contract (live).
4. Topic derivation is only the formula in `docs/architecture/pairing-and-topics.md`
   (and `deriveTopicRef` in code).
5. App-layer peer verification after transport connect; topic alone is not trust.
6. Sealed chat frames are opaque to the runtime (ChaCha20-Poly1305 **L1 session
   seal** — not a separate L3). Hyperswarm Noise is **L2**. See
   `docs/security/encryption.md`.

### Mobile implementation sketch

- Expo app in `native-wrapper/` (EAS Build / Submit unchanged).
- Start a Bare `Worklet` that loads a packed Pear-end bundle (swarm manager).
- Implement the **same** bridge commands/events over Bare IPC instead of WS.
- UI uses a `ChatTransport` / bridge client that swaps backend:
  - web-dev: WebSocket sidecar
  - desktop: Electron IPC (see `electron-desktop.md`)
  - mobile: Bare IPC
- Do **not** put Hyperswarm in the Hermes UI bundle.

References:

- https://docs.pears.com/guides/making-a-bare-mobile-app
- https://www.npmjs.com/package/react-native-bare-kit
- https://github.com/holepunchto/bare-expo

## Delivery phases (mobile track)

| Phase | Scope | Networking host |
|---|---|---|
| A — web-dev | Vite UI + sidecar | Node Hyperswarm |
| B — mobile MVP (Android) | Expo WebView + Bare worklet + `window.gnhMobile` | Bare Hyperswarm |

Phase B is implemented in `native-wrapper/` (see **Implementation layout** below).
Android device verification (2026-08): packed Bare worklet boots, DHT announces room
topics, and opens Hyperswarm connections to desktop peers. iOS uses the same Bare
bundle; device P2P sign-off on iOS is deferred.

## Bare worklet packaging (Android)

End-to-end path from repo to on-device Hyperswarm:

```text
bare/entry.mjs + deps
  → bare-pack --linked (--host android-arm64, android-arm)
  → assets/bare/app.bundle.mjs (+ extracted app.bundle)
  → prepare-android-assets.mjs copies into android/app/src/main/assets/bare/
  → bare-link stages addon .so files → android/app/src/main/addons/
  → GnhMobileBridge loads bytes via expo-asset; Worklet.start("/app.bundle", …)
```

Commands (repo root):

```bash
npm run holepunch:install    # bare/node_modules symlink to sidecar deps
npm run mobile:sync-ui && npm run mobile:android
```

`sync-ui-dist.mjs` strips remote Google Fonts links from the copied `index.html`
and runs a bundled-UI audit (no external scripts; local module entry only).
See `native-wrapper/scripts/bundled-ui-audit.mjs`.

Optional: `BARE_ENTRY=other.mjs node native-wrapper/scripts/pack-bare.mjs` for
alternate pack entry points (default `entry.mjs`).

### Implementation constraints (Bare mobile)

These are required for a stable Android worklet — not optional Nitro/CMake steps:

| Constraint | Why |
|---|---|
| `import * as swarm from "./swarm.mjs"` | bare-pack linked bundles fail on named imports from local `.mjs` (`createSwarmMesh` SyntaxError). |
| No `process.on("SIGTERM")` / `process.exit` in worklet | Node sidecar pattern aborts RN (`SIGABRT` on `mqt_v_js`). Teardown: `worklet.terminate()` from `GnhMobileBridge.destroy()`. |
| Single worklet start (`bridgeStartingRef` in `App.tsx`) | `onLoadEnd` + `onError` both fire `onWebViewReady`; guard before `ensureStarted()`. |
| `BARE_INLINE_SMOKE` removed | Packed `.bundle` path is the only production start path. |

`bare-link` only stages addon `.so` files into `jniLibs`. Local and EAS builds
stage the npm prebuilds. The `*-f-droid` tag compiles Bare Kit and those addons
from source (`docs/builds/fdroid-android-natives.md`).

### Device verification (logcat)

```bash
adb logcat | grep -E 'swarm|gnh-mobile|SIGABRT|FATAL'
```

Healthy swarm activity when opening a room:

- `[swarm] DHT bootstrap ok`
- `[swarm] topic … announced (flushed)`
- `[swarm] connection open peer=…`

Cross-platform lab (Android + Electron desktop): same `topicRef` in room
diagnostics; desktop runs sidecar (`npm run holepunch` + `npm run dev` or
`npm run desktop:alice`). Symmetric NAT on mobile Wi‑Fi may log firewalled
warnings; relay paths can still connect. Post-transport **connection reset**
indicates app/session layer (L1 proof), not bundle mount — check both hosts.

## Implementation layout (phase B)

```text
native-wrapper/
  App.tsx                      # starts Worklet, wires WebView postMessage
  src/GnhMobileBridge.ts       # per-launch bridgeToken + Worklet IPC
  src/ipcLineProcessor.ts      # bounded NDJSON reassembly (maxNdjsonLineBytes)
  src/createLineReader.ts      # incremental splitter (parity with bare/swarm.mjs)
  src/injectMobileBridge.ts    # window.gnhMobile injection script
  src/webviewNavigation.ts     # asset-only navigation allowlist
  bare/
    entry.mjs                  # BareKit.IPC + swarm mesh
    bridge.mjs                 # same SidecarCommand/Event as holepunch-sidecar
    swarm.mjs                  # ported from holepunch-sidecar (no-hello policy)
    test/swarm-security.test.mjs
  assets/bare/app.bundle.mjs   # bare-pack output (gitignored)
  scripts/pack-bare.mjs
```

UI bridge selection (`src/services/p2p/HolepunchSidecarClient.ts`):

1. Test injection
2. `window.gnhMobile` → `createMobilePostMessageSidecarBackend()`
3. `window.gnhDesktop` → WebSocket (Electron)
4. Default WebSocket (browser dev)

### Security parity (mobile)

Mobile uses in-process Bare IPC + WebView `postMessage` (no localhost WebSocket).
Controls match packaged desktop / sidecar where applicable:

| Control | Mobile |
|---|---|
| No NDJSON `hello` / Hyperswarm-only topic adoption | `bare/swarm.mjs` (same as sidecar) |
| `connTopics` frame gating | `bare/swarm.mjs` |
| `frame_requires_join`, size limits, error codes | `bare/bridge.mjs` |
| Opaque L1-sealed frames | Unchanged app crypto path |
| Per-launch bridge token (`randomUUID`, constant-time compare) | `GnhMobileBridge` + `bare/auth.mjs` |
| RN IPC NDJSON line cap (`maxNdjsonLineBytes` 262144) | `GnhMobileBridge` → `IpcLineProcessor` / `createLineReader.ts` |
| WebView navigation restricted to packaged `ui/` (Android `android_asset`, iOS app-bundle `ui/`) — iOS `/var`→`/private/var` via `buildIosBundledUiPaths` / `normalizeIosFileUrl` | `App.tsx` → `webviewNavigation.ts` / `bundledUiUri.ts` |
| `allowingReadAccessToURL` scoped to `ui/` only (same canonical path as WebView `source`; not the whole `.app` root) | `bundledUiUri.getBundledUiReadAccessUrl()` |
| Bridge token not readable in WebView JS (`sendCommand` closure only) | `injectMobileBridge.ts` |
| CSPRNG-only bridge token (expo-crypto on RN) | `bridgeToken.ts` + `App.tsx` |
| `worklet.start(..., [bridgeToken])` → `Bare.argv[0]` in worklet | `GnhMobileBridge.doStart()` + `bare/entry.mjs` |
| Bridge command rate limits (`rate_limited`) | `bare/bridge.mjs` + `bare/rateLimit.mjs` |
| Swarm ingress limits (`remote_rate_limited`) | `bare/swarm.mjs` + `bare/rateLimit.mjs` (sidecar parity) |
| Ephemeral loopback port | N/A — bridge is in-process only |
| Worklet teardown | `App.tsx` cleanup → `GnhMobileBridge.destroy()` → `worklet.terminate()` (no in-worklet SIGTERM) |

**Pending hardening (2026-08 review):** findings 08–15 addressed in code/docs;
manual Android smoke (task 6.2) and Hermes `crypto.randomUUID` device check remain.
OpenSpec `openspec/changes/archive/2026-08-06-mobile-bridge-hardening/`.

### WebView trust model

The bundled Vite UI runs inside a mobile WebView loading only the packaged `ui/`
tree (`file:///android_asset/ui/` on Android; `…/App.app/ui/` on iOS). Top-level
navigation to `http(s)://`, `intent://`, or other asset paths is blocked via
`onShouldStartLoadWithRequest` using `isAllowedWebViewNavigationUrl`. A chat
link tap posts `{ channel: "gnh-open-url" }`. The shell opens that `http` or
`https` URL with `Linking.openURL` and still refuses to load it in the WebView.
On iOS, `buildIosBundledUiPaths` / `normalizeIosFileUrl` canonicalize the WebView `source`,
allowlist prefix, and `allowingReadAccessToURL` to the same `/private/var`…`/ui`
form (also `file://localhost/…` and percent-encoding). Navigation allowlist
accepts expo’s prefix **or** any `*.app/ui/` file URL — still not the whole
`.app` root (SEC-2026-023). Denied URLs log `[gnh-webview] nav denied` for
device syslog. The per-launch
bridge token lives in the RN host and in the injected script closure — it is **not**
published as `window.gnhMobile.bridgeToken`. WebView JS can call `sendCommand` (which
still attaches the token in postMessage payloads validated by RN), but cannot read
the secret for exfiltration by untrusted scripts that lack postMessage access.
`allowUniversalAccessFromFileURLs` is disabled; same-directory asset loads use
`allowFileAccessFromFileURLs` for the packaged bundle only.

Bridge tokens are UUID v4 from CSPRNG. On Hermes/RN, `expo-crypto` provides native
`randomUUID`; Web Crypto is used when present (tests/browser). No `Math.random`
fallback. The
worklet enforces per-type token-bucket rate limits on `join`, `leave`, `frame`,
and `ping` (default burst: 8 join/leave, 40 frame/s sustained); excess commands
return `{ type: "error", code: "rate_limited" }`. The Node sidecar uses the same
buckets (`holepunch-sidecar/src/rateLimit.mjs`). Remote Hyperswarm ingress uses
a tighter pair of buckets (20 burst / 10 frames/s, 8 MiB burst / 4 MiB/s) plus
an 8-stream inbound cap; excess emits `remote_rate_limited` and does not mark
the bridge offline (`docs/architecture/holepunch-sidecar.md`).

Bridge tokens are UUID v4 (`crypto.randomUUID`) — fixed 36-character length. The
constant-time compare may short-circuit on length mismatch; this is acceptable
because token format is fixed (finding 14). Revisit if variable-length tokens are
introduced.

`desktop-electron/` is unchanged by the mobile track.

Desktop Electron is a **parallel** track (`electron-desktop.md`), not a
replacement for this mobile plan.

## Wording rules

Prefer:

- “Expo UI with a Bare Hyperswarm worklet behind the bridge.”
- “Desktop uses Electron; mobile uses Expo + Bare.”
- “Web-dev uses a Node sidecar that mirrors the Pear-end.”

Avoid:

- “The WebView joins Hyperswarm.”
- “Nitro module for Hyperswarm.”
- “React Native desktop app.”
- “Pear-native” when you mean the Node sidecar — say **Pear-shaped Node sidecar**
  or **Bare worklet** as appropriate.

See also: `electron-desktop.md`, `holepunch-sidecar.md`, `pear-runtime.md`,
`pairing-and-topics.md`, `folder-structure.md`.
