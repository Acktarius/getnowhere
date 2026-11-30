/**
 * Expo shell: bundled Vite UI + Bare Hyperswarm worklet behind gnhMobile bridge.
 * @see docs/builds/expo-eas-android-build.md
 * @see docs/builds/expo-eas-ios-build.md
 */
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AppStateStatus, KeyboardEvent } from "react-native";
import {
  ActivityIndicator,
  AppState,
  Dimensions,
  Keyboard,
  Linking,
  Platform,
  StyleSheet,
  View,
} from "react-native";
import type { WebViewMessageEvent } from "react-native-webview";
import { WebView } from "react-native-webview";
import { createBridgeToken } from "./src/bridgeToken";
import {
  getBundledUiIndexUri,
  getBundledUiReadAccessUrl,
  getIosUiAssetPrefix,
} from "./src/bundledUiUri";
import type { GnhMobileBridge } from "./src/GnhMobileBridge";
import {
  isGnhBackgroundSyncNativeAvailable,
  registerBackgroundSyncWebViewInjector,
  resolveNativeBackgroundSync,
  setNativeAppInBackground,
} from "./src/gnhBackgroundSyncNative";
import { nativeClearBadge } from "./src/gnhNotificationsNative";
import { getPushTokenForPoke, onPushTokenRefresh } from "./src/gnhPokeNative";
import {
  nativeClearClipboard,
  nativeCopySensitive,
  securePrefsGet,
  securePrefsRemove,
  securePrefsSet,
  walletFileExists,
} from "./src/gnhSecurityNative";
import { handleNotificationsWebViewMessage } from "./src/handleNotificationsWebViewMessage";
import { handleNtfyWakeWebViewMessage } from "./src/handleNtfyWakeWebViewMessage";
import { handleOpenExternalUrlMessage } from "./src/handleOpenExternalUrlMessage";
import { handlePokeWebViewMessage } from "./src/handlePokeWebViewMessage";
import { handlePrivacyWebViewMessage } from "./src/handlePrivacyWebViewMessage";
import {
  buildSecurityResolveScript,
  handleSecurityWebViewMessage,
  shouldInjectSecurityResponse,
} from "./src/handleSecurityWebViewMessage";
import {
  buildBridgeEventDispatchScript,
  buildMobileBridgeInjection,
  buildNotificationsResolveScript,
  buildPokeTokenDispatchScript,
} from "./src/injectMobileBridge";
import { installNotificationTapListener } from "./src/installNotificationTapListener";
import {
  iosKeyboardInsetScript,
  iosKeyboardOverlapPx,
  isIosKeyboardDismissMessage,
} from "./src/iosKeyboardInset";
import {
  DEFAULT_AUTO_LOCK_TIMEOUT_SEC,
  isWalletPresentFromNative,
  normalizeAutoLockTimeoutSec,
  shouldStayLockedOnForeground,
} from "./src/nativeLockGate";
import { parseRecoverWorkletCommand } from "./src/recoverWorkletMessage";
import {
  buildSaveTextFileResolveScript,
  handleSaveTextFileWebViewMessage,
} from "./src/saveTextFileFromWebView";
import { buildLifecycleDispatchScript } from "./src/securityBridgeInjection";
import { tokensEqual } from "./src/tokensEqual";
import {
  applyWalletSessionMessage,
  buildWalletSessionRestoreScript,
  copyWalletSessionIfValid,
  hasWalletSession,
  hydrateWalletSessionFromPersist,
  markWalletSessionBackgrounded,
  markWalletSessionForeground,
  parseWalletSessionMessage,
  setWalletSessionPersist,
  WALLET_SESSION_PREFS_KEY,
} from "./src/walletSessionKeepAlive";
import {
  getWebViewOriginWhitelist,
  isAllowedWebViewNavigationUrl,
  isPublicDocsHttpsUrl,
} from "./src/webviewNavigation";

SplashScreen.preventAutoHideAsync().catch(() => {});

/** Retry delays after resume — WebView sandbox may still be frozen on first inject. */
const FOREGROUND_INJECT_RETRY_MS = [0, 300, 900] as const;
const APP_ACCESS_CREDENTIAL_PREFS_KEY = "gnh.appAccessCredentialId";
const LOCKED_SECURE_PREFS_ALLOWLIST = [
  APP_ACCESS_CREDENTIAL_PREFS_KEY,
  "gnh-biometric-enrollment",
] as const;

type PendingForeground = {
  backgroundElapsedMs?: number;
};

function resolveBridgeToken(): string | null {
  try {
    return createBridgeToken();
  } catch (err) {
    console.error("[gnh-mobile] bridge token generation failed", err);
    return null;
  }
}

function parseLifecycleHostMessage(raw: string): { type?: string } | null {
  try {
    const msg = JSON.parse(raw) as { channel?: string; type?: string };
    if (msg.channel !== "gnh-lifecycle") return null;
    return msg;
  } catch {
    return null;
  }
}

function parseBackgroundSyncMessage(raw: string): {
  requestId: string;
  outcome: string;
} | null {
  try {
    const msg = JSON.parse(raw) as {
      channel?: string;
      direction?: string;
      requestId?: string;
      outcome?: string;
    };
    if (msg.channel !== "gnh-background-sync" || msg.direction !== "response") {
      return null;
    }
    if (!msg.requestId || !msg.outcome) return null;
    return { requestId: msg.requestId, outcome: msg.outcome };
  } catch {
    return null;
  }
}

export default function App() {
  const [loading, setLoading] = useState(true);
  const [sessionHydrated, setSessionHydrated] = useState(false);
  const [pendingWalletRestore, setPendingWalletRestore] = useState<
    string | null
  >(null);
  const [blurInAppSwitcher, setBlurInAppSwitcher] = useState(false);
  const [appState, setAppState] = useState<AppStateStatus>(
    AppState.currentState,
  );
  const bridgeRef = useRef<GnhMobileBridge | null>(null);
  const bridgeStartingRef = useRef(false);
  const webViewRef = useRef<WebView>(null);
  const backgroundAtMsRef = useRef<number | null>(null);
  const pendingForegroundRef = useRef<PendingForeground | null>(null);
  const flushTimeoutsRef = useRef<ReturnType<typeof setTimeout>[]>([]);
  const nativeLockRef = useRef({ locked: false, generation: 0 });
  const lockNativeSecurityGate = useCallback(() => {
    if (nativeLockRef.current.locked) return;
    nativeLockRef.current.locked = true;
    nativeLockRef.current.generation += 1;
  }, []);

  const unlockNativeSecurityGate = useCallback((generation: number) => {
    if (generation !== nativeLockRef.current.generation) return;
    nativeLockRef.current.locked = false;
  }, []);
  /** Native-read gate inputs; fail closed (present / enrolled) until read. */
  const walletPresentRef = useRef(true);
  const appAccessEnrolledRef = useRef(true);
  const autoLockTimeoutSecRef = useRef(DEFAULT_AUTO_LOCK_TIMEOUT_SEC);
  const refreshNativeGateInputs = useCallback(() => {
    void walletFileExists()
      .then((result) => {
        walletPresentRef.current = isWalletPresentFromNative(result);
      })
      .catch(() => {
        walletPresentRef.current = true;
      });
    void securePrefsGet(APP_ACCESS_CREDENTIAL_PREFS_KEY)
      .then((credentialId) => {
        appAccessEnrolledRef.current =
          typeof credentialId === "string" && credentialId.length > 0;
      })
      .catch(() => {
        appAccessEnrolledRef.current = true;
      });
  }, []);

  const bridgeToken = useMemo(() => resolveBridgeToken(), []);
  /** Native cover for OS app-switcher snapshots (critical on iOS). */
  const obscureInSwitcher =
    blurInAppSwitcher && (appState === "inactive" || appState === "background");

  const injectedBeforeLoad = bridgeToken
    ? buildMobileBridgeInjection(
        bridgeToken,
        Platform.OS === "android" ? "android" : "ios",
        pendingWalletRestore,
        nativeLockRef.current.generation,
      )
    : "";

  const injectLifecycle = useCallback(
    (type: string, backgroundElapsedMs?: number) => {
      const webView = webViewRef.current;
      if (!webView) {
        console.warn("[gnh-lifecycle] inject skipped — no WebView", {
          type,
          backgroundElapsedMs,
        });
        return false;
      }
      console.warn("[gnh-lifecycle] inject", { type, backgroundElapsedMs });
      webView.injectJavaScript(
        buildLifecycleDispatchScript(type, backgroundElapsedMs),
      );
      return true;
    },
    [],
  );

  const clearForegroundFlushTimeouts = useCallback(() => {
    for (const id of flushTimeoutsRef.current) clearTimeout(id);
    flushTimeoutsRef.current = [];
  }, []);

  const flushPendingForeground = useCallback(() => {
    const pending = pendingForegroundRef.current;
    if (!pending) return;
    injectLifecycle("foreground", pending.backgroundElapsedMs);
  }, [injectLifecycle]);

  const schedulePendingForegroundFlush = useCallback(() => {
    clearForegroundFlushTimeouts();
    for (const delayMs of FOREGROUND_INJECT_RETRY_MS) {
      const id = setTimeout(() => flushPendingForeground(), delayMs);
      flushTimeoutsRef.current.push(id);
    }
  }, [clearForegroundFlushTimeouts, flushPendingForeground]);

  const noteBackground = useCallback(() => {
    lockNativeSecurityGate();
    refreshNativeGateInputs();
    if (backgroundAtMsRef.current == null) {
      backgroundAtMsRef.current = Date.now();
    }
    markWalletSessionBackgrounded(backgroundAtMsRef.current);
    console.warn("[gnh-lifecycle] AppState background", {
      backgroundAtMs: backgroundAtMsRef.current,
    });
    setNativeAppInBackground(true);
    injectLifecycle("background");
  }, [injectLifecycle, lockNativeSecurityGate, refreshNativeGateInputs]);

  const noteForeground = useCallback(() => {
    const elapsedMs =
      backgroundAtMsRef.current != null
        ? Date.now() - backgroundAtMsRef.current
        : undefined;
    backgroundAtMsRef.current = null;
    if (
      nativeLockRef.current.locked &&
      !shouldStayLockedOnForeground({
        walletPresent: walletPresentRef.current,
        appAccessEnrolled: appAccessEnrolledRef.current,
        autoLockTimeoutSec: autoLockTimeoutSecRef.current,
        backgroundElapsedMs: elapsedMs,
      })
    ) {
      nativeLockRef.current.locked = false;
    }
    pendingForegroundRef.current = { backgroundElapsedMs: elapsedMs };
    if (typeof elapsedMs === "number") {
      copyWalletSessionIfValid(elapsedMs);
    }
    if (hasWalletSession()) {
      markWalletSessionForeground();
    } else {
      setPendingWalletRestore(null);
    }
    console.warn("[gnh-lifecycle] AppState foreground", {
      backgroundElapsedMs: elapsedMs,
      hasWebView: !!webViewRef.current,
      sessionAlive: hasWalletSession(),
    });
    setNativeAppInBackground(false);
    webViewRef.current?.injectJavaScript(
      `window.gnhMobile&&window.gnhMobile.setLockGeneration&&window.gnhMobile.setLockGeneration(${nativeLockRef.current.generation});true;`,
    );
    if (Platform.OS === "ios") {
      void nativeClearBadge();
    }
    schedulePendingForegroundFlush();
  }, [schedulePendingForegroundFlush]);

  const injectPokeToken = useCallback((platform: "apns", token: string) => {
    webViewRef.current?.injectJavaScript(
      buildPokeTokenDispatchScript(platform, token),
    );
  }, []);

  const injectWalletSessionRestore = useCallback(() => {
    const elapsed =
      backgroundAtMsRef.current != null
        ? Date.now() - backgroundAtMsRef.current
        : (pendingForegroundRef.current?.backgroundElapsedMs ?? 0);
    void hydrateWalletSessionFromPersist(Date.now()).then((fromPersist) => {
      const password = fromPersist ?? copyWalletSessionIfValid(elapsed);
      setPendingWalletRestore(password);
      webViewRef.current?.injectJavaScript(
        buildWalletSessionRestoreScript(password),
      );
    });
  }, []);

  const onWebViewReady = useCallback(() => {
    setLoading(false);
    void SplashScreen.hideAsync();
    injectWalletSessionRestore();
    flushPendingForeground();
    // Best-effort: fetch push token and deliver to WebView for gateway registration.
    void getPushTokenForPoke().then((result) => {
      if (result) injectPokeToken(result.platform, result.token);
    });

    if (!bridgeToken || bridgeRef.current || bridgeStartingRef.current) {
      return;
    }
    bridgeStartingRef.current = true;

    void (async () => {
      try {
        const { GnhMobileBridge } = await import("./src/GnhMobileBridge");
        const bridge = new GnhMobileBridge(bridgeToken);
        bridgeRef.current = bridge;
        await bridge.ensureStarted();
        bridge.onEvent((evt) => {
          webViewRef.current?.injectJavaScript(
            buildBridgeEventDispatchScript(evt),
          );
        });
      } catch (err) {
        bridgeStartingRef.current = false;
        console.error("[gnh-mobile] Bare worklet start failed", err);
      }
    })();
  }, [
    bridgeToken,
    flushPendingForeground,
    injectPokeToken,
    injectWalletSessionRestore,
  ]);

  useEffect(() => {
    return () => {
      clearForegroundFlushTimeouts();
      bridgeRef.current?.destroy();
      bridgeRef.current = null;
      bridgeStartingRef.current = false;
    };
  }, [clearForegroundFlushTimeouts]);

  // iOS: never block forever on the native splash logo while WebView loads.
  useEffect(() => {
    if (Platform.OS !== "ios") return;
    void SplashScreen.hideAsync();
  }, []);

  // iOS keyboard frame → WebView. Visual viewport alone left the composer short.
  useEffect(() => {
    if (Platform.OS !== "ios") return;
    const push = (heightPx: number) => {
      webViewRef.current?.injectJavaScript(iosKeyboardInsetScript(heightPx));
    };
    const onFrame = (e: KeyboardEvent) => {
      push(
        iosKeyboardOverlapPx(Dimensions.get("window").height, e.endCoordinates),
      );
    };
    const subs = [
      Keyboard.addListener("keyboardWillChangeFrame", onFrame),
      Keyboard.addListener("keyboardWillHide", () => push(0)),
      Keyboard.addListener("keyboardDidHide", () => push(0)),
    ];
    return () => {
      for (const sub of subs) sub.remove();
    };
  }, []);

  useEffect(() => installNotificationTapListener(), []);

  useEffect(() => {
    if (!isGnhBackgroundSyncNativeAvailable()) return;
    return registerBackgroundSyncWebViewInjector((script) => {
      webViewRef.current?.injectJavaScript(script);
    });
  }, []);

  useEffect(() => {
    let cleanup: (() => void) | undefined;
    void onPushTokenRefresh((result) => {
      injectPokeToken(result.platform, result.token);
    }).then((fn) => {
      cleanup = fn;
    });
    return () => cleanup?.();
  }, [injectPokeToken]);

  useEffect(() => {
    refreshNativeGateInputs();
  }, [refreshNativeGateInputs]);

  useEffect(() => {
    setWalletSessionPersist({
      get: () => securePrefsGet(WALLET_SESSION_PREFS_KEY),
      set: async (value) => {
        await securePrefsSet(WALLET_SESSION_PREFS_KEY, value);
      },
      remove: async () => {
        await securePrefsRemove(WALLET_SESSION_PREFS_KEY);
      },
    });
    void hydrateWalletSessionFromPersist(Date.now())
      .then((password) => {
        setPendingWalletRestore(password);
      })
      .finally(() => {
        setSessionHydrated(true);
      });
    return () => setWalletSessionPersist(null);
  }, []);

  useEffect(() => {
    // Keep Android lifecycle wiring as before; also enable on iOS for lock/UI.
    const dispatch = (state: AppStateStatus) => {
      console.warn("[gnh-lifecycle] AppState change", state);
      setAppState(state);
      if (state === "background") {
        noteBackground();
        return;
      }
      if (state === "active") {
        noteForeground();
      }
    };
    const sub = AppState.addEventListener("change", dispatch);
    return () => sub.remove();
  }, [noteBackground, noteForeground]);

  const onWebViewMessage = useCallback(
    (event: WebViewMessageEvent) => {
      const raw = event.nativeEvent.data;
      if (Platform.OS === "ios" && isIosKeyboardDismissMessage(raw)) {
        Keyboard.dismiss();
        return;
      }
      if (!nativeLockRef.current.locked) {
        const timeoutSec = normalizeAutoLockTimeoutSec(
          parseWalletSessionMessage(raw)?.autoLockTimeoutSec,
        );
        if (timeoutSec != null) autoLockTimeoutSecRef.current = timeoutSec;
      }
      if (applyWalletSessionMessage(raw)) {
        return;
      }
      const bgSync = parseBackgroundSyncMessage(raw);
      if (bgSync) {
        resolveNativeBackgroundSync(bgSync.requestId, bgSync.outcome);
        return;
      }
      if (handleOpenExternalUrlMessage(raw)) {
        return;
      }
      if (
        handlePrivacyWebViewMessage(raw, setBlurInAppSwitcher, {
          copySensitive: nativeCopySensitive,
          clearClipboard: nativeClearClipboard,
          resolve: (response) => {
            webViewRef.current?.injectJavaScript(
              buildSecurityResolveScript(response),
            );
          },
        })
      ) {
        return;
      }
      if (handleNtfyWakeWebViewMessage(raw)) {
        return;
      }
      if (
        handleNotificationsWebViewMessage(raw, (reply) => {
          webViewRef.current?.injectJavaScript(
            buildNotificationsResolveScript(reply),
          );
        })
      ) {
        return;
      }
      if (
        handlePokeWebViewMessage(raw, () => {
          void getPushTokenForPoke().then((result) => {
            if (result) injectPokeToken(result.platform, result.token);
          });
        })
      ) {
        return;
      }
      const recoverWorklet = parseRecoverWorkletCommand(raw);
      if (recoverWorklet) {
        if (
          !nativeLockRef.current.locked &&
          bridgeToken != null &&
          tokensEqual(recoverWorklet.token, bridgeToken)
        ) {
          void bridgeRef.current?.recover().then(() => {
            webViewRef.current?.injectJavaScript(
              buildBridgeEventDispatchScript({ type: "pong" }),
            );
          });
        }
        return;
      }
      const lifecycleMsg = parseLifecycleHostMessage(raw);
      if (lifecycleMsg?.type === "ui-ready") {
        console.warn("[gnh-lifecycle] WebView ui-ready");
        flushPendingForeground();
        return;
      }
      if (lifecycleMsg?.type === "lifecycle-delivered") {
        console.warn("[gnh-lifecycle] WebView delivered", lifecycleMsg);
        pendingForegroundRef.current = null;
        clearForegroundFlushTimeouts();
        return;
      }
      if (
        handleSaveTextFileWebViewMessage(raw, (result) => {
          webViewRef.current?.injectJavaScript(
            buildSaveTextFileResolveScript(result),
          );
        })
      ) {
        return;
      }
      if (
        handleSecurityWebViewMessage(
          raw,
          (response) => {
            const currentGeneration = nativeLockRef.current.generation;
            if (!shouldInjectSecurityResponse(response, currentGeneration)) {
              console.warn("[gnh-security] dropped stale response", {
                channel: response.channel,
                action: response.action,
                responseGeneration: response.lockGeneration,
                currentGeneration,
              });
              return;
            }
            webViewRef.current?.injectJavaScript(
              buildSecurityResolveScript(response),
            );
          },
          {
            isLocked: () => nativeLockRef.current.locked,
            getGeneration: () => nativeLockRef.current.generation,
            allowedSecurePrefsGetKeys: LOCKED_SECURE_PREFS_ALLOWLIST,
            onAppAccessUnlockSuccess: unlockNativeSecurityGate,
          },
        )
      ) {
        return;
      }
      if (nativeLockRef.current.locked) {
        try {
          const parsed = JSON.parse(raw) as {
            channel?: string;
            direction?: string;
          };
          if (
            parsed.channel === "gnh-bridge" &&
            parsed.direction === "command"
          ) {
            return;
          }
        } catch {
          /* ignore parse failures for non-JSON messages */
        }
      }
      bridgeRef.current?.handleWebViewMessage(raw);
    },
    [
      clearForegroundFlushTimeouts,
      flushPendingForeground,
      injectPokeToken,
      unlockNativeSecurityGate,
      bridgeToken,
    ],
  );

  const uiUri = useMemo(() => getBundledUiIndexUri(), []);
  const uiReadAccessUrl = useMemo(() => getBundledUiReadAccessUrl(), []);
  const iosUiPrefix = useMemo(() => getIosUiAssetPrefix(), []);
  const extraPrefixes = useMemo(
    () => (iosUiPrefix ? [iosUiPrefix] : []),
    [iosUiPrefix],
  );
  const originWhitelist = useMemo(
    () => getWebViewOriginWhitelist(extraPrefixes),
    [extraPrefixes],
  );
  // Packaged ui/ only (SEC-2026-023). Deny logs show the real WKWebView URL in syslog.
  // @see docs/architecture/mobile-p2p-runtime.md
  const allowNav = useCallback(
    (url: string) => {
      if (isPublicDocsHttpsUrl(url)) {
        void Linking.openURL(url).catch((err) => {
          console.warn("[gnh-webview] open public docs failed", err);
        });
        return false;
      }
      const ok = isAllowedWebViewNavigationUrl(url, extraPrefixes);
      if (!ok) {
        console.warn("[gnh-webview] nav denied", url);
      }
      return ok;
    },
    [extraPrefixes],
  );

  if (!bridgeToken || !uiUri || !sessionHydrated) {
    return (
      <View style={styles.center}>
        <ActivityIndicator color="#c9a227" />
      </View>
    );
  }

  return (
    <View style={styles.root}>
      <StatusBar style="light" />
      {loading ? (
        <View style={styles.loader}>
          <ActivityIndicator color="#c9a227" size="large" />
        </View>
      ) : null}
      <WebView
        ref={webViewRef}
        source={{ uri: uiUri }}
        style={styles.webview}
        hideKeyboardAccessoryView={Platform.OS === "ios"}
        originWhitelist={originWhitelist}
        allowFileAccess
        allowFileAccessFromFileURLs
        allowingReadAccessToURL={uiReadAccessUrl}
        javaScriptEnabled
        domStorageEnabled
        mediaCapturePermissionGrantType="grantIfSameHostElsePrompt"
        injectedJavaScriptBeforeContentLoaded={injectedBeforeLoad}
        onShouldStartLoadWithRequest={(event) => allowNav(event.url)}
        onLoadEnd={onWebViewReady}
        onContentProcessDidTerminate={() => {
          webViewRef.current?.reload();
        }}
        onRenderProcessGone={() => {
          webViewRef.current?.reload();
        }}
        onMessage={onWebViewMessage}
        onError={(e) => {
          console.error("WebView error", e.nativeEvent);
          onWebViewReady();
        }}
      />
      {obscureInSwitcher ? (
        <View
          pointerEvents="none"
          style={styles.appSwitcherObscure}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: "#0a0b0f",
  },
  webview: {
    flex: 1,
    backgroundColor: "#0a0b0f",
  },
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#0a0b0f",
  },
  loader: {
    ...StyleSheet.absoluteFill,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#0a0b0f",
    zIndex: 1,
  },
  appSwitcherObscure: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "#0a0b0f",
    zIndex: 2,
  },
});
