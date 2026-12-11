import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { useAppAccessLocked } from "@/hooks/useAppAccessLocked";
import {
  _resetAppAccessControllerForTests,
  isAppAccessLocked,
  lock as lockAppAccess,
} from "@/lib/mobile/AppAccessController";
import { AppLockScreen } from "@/screens/AppLockScreen";
import { assertCanSendMessages } from "@/services/protocol/composerGate";
import { useAuthStore } from "@/state/authStore";
import { useSettingsStore } from "@/state/settingsStore";
import { useWalletStore } from "@/state/walletStore";
import {
  invokeBiometricCommand,
  walletFileRead,
} from "../../native-wrapper/src/gnhSecurityNative";
import {
  buildSecurityResolveScript,
  handleSecurityWebViewMessage,
  type SecurityLockState,
} from "../../native-wrapper/src/handleSecurityWebViewMessage";
import { securityBridgeInjectionJs } from "../../native-wrapper/src/securityBridgeInjection";

vi.mock("../../native-wrapper/src/gnhSecurityNative", () => ({
  invokeBiometricCommand: vi.fn(async () => ({ error: "unsupported" })),
  securePrefsGet: vi.fn(async () => null),
  securePrefsSet: vi.fn(async () => true),
  securePrefsRemove: vi.fn(async () => true),
  walletFileExists: vi.fn(async () => ({ exists: true })),
  walletFileRead: vi.fn(async () => ({ value: "wallet-session-mounted" })),
  walletFileWrite: vi.fn(async () => ({ ok: true })),
  walletFileRemove: vi.fn(async () => ({ ok: true })),
}));

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const enrolledAccount = "app-credential-id";
const generation = 4;

type NativeReport = {
  resultJson: string;
  biometricCopyCount: number;
  biometricAccounts: string[];
  accountsReturningSecret: string[];
  authorizingReadSucceeded: boolean;
};

type Gate = { locked: boolean; generation: number };

let driverBin = "";
let swiftLibPath = "";

function resolveSwiftc(): string {
  const fromEnv = process.env.SWIFTC;
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  const bundled = "/tmp/swift-toolchain/usr/bin/swiftc";
  if (existsSync(bundled)) return bundled;
  return "swiftc";
}

function compileDriver(): void {
  const swiftc = resolveSwiftc();
  const toolchainUsr = resolve(dirname(swiftc), "..");
  swiftLibPath = join(toolchainUsr, "lib/swift/linux");
  const work = mkdtempSync(join(tmpdir(), "gnh-app-lock-"));
  const cache = join(work, "cache");
  const compile = (args: string[]) => {
    const result = spawnSync(swiftc, args, {
      cwd: repoRoot,
      encoding: "utf8",
      env: process.env,
    });
    if (result.status !== 0) {
      throw new Error(
        `swiftc failed\n${result.stderr || ""}\n${result.stdout || ""}`,
      );
    }
  };
  compile([
    "-parse-as-library",
    "-module-cache-path",
    cache,
    "-emit-module",
    "-module-name",
    "LocalAuthentication",
    "-emit-module-path",
    join(work, "LocalAuthentication.swiftmodule"),
    "-c",
    "tests/ios-app-lock-bypass/shims/LocalAuthentication.swift",
    "-o",
    join(work, "LocalAuthentication.o"),
  ]);
  compile([
    "-parse-as-library",
    "-module-cache-path",
    cache,
    "-emit-module",
    "-module-name",
    "Security",
    "-emit-module-path",
    join(work, "Security.swiftmodule"),
    "-c",
    "tests/ios-app-lock-bypass/shims/Security.swift",
    "-o",
    join(work, "Security.o"),
  ]);
  driverBin = join(work, "gnh-app-lock-driver");
  compile([
    "-parse-as-library",
    "-module-cache-path",
    cache,
    "-I",
    work,
    "-o",
    driverBin,
    "native-wrapper/ios-native/GnhSecurity/GnhSecurePrefs.swift",
    "native-wrapper/ios-native/GnhSecurity/GnhBiometricModule.swift",
    "tests/ios-app-lock-bypass/driver.swift",
    join(work, "Security.o"),
    join(work, "LocalAuthentication.o"),
  ]);
}

function runNativeUnlock(mode: string): NativeReport {
  const result = spawnSync(driverBin, [mode], {
    encoding: "utf8",
    env: {
      ...process.env,
      LD_LIBRARY_PATH: [swiftLibPath, process.env.LD_LIBRARY_PATH]
        .filter(Boolean)
        .join(":"),
    },
  });
  if (result.status !== 0) {
    throw new Error(
      `driver ${mode} failed\n${result.stderr || ""}\n${result.stdout || ""}`,
    );
  }
  return JSON.parse(result.stdout) as NativeReport;
}

function installBridge(
  nativeResult: Record<string, unknown>,
  gate: Gate,
): void {
  vi.mocked(invokeBiometricCommand).mockReset();
  vi.mocked(invokeBiometricCommand).mockImplementation(async (payload) => {
    if (payload.action === "unlockAppAccess") return nativeResult;
    return { error: "failed" };
  });
  vi.mocked(walletFileRead).mockClear();

  const lockState: SecurityLockState = {
    isLocked: () => gate.locked,
    getGeneration: () => gate.generation,
    onAppAccessUnlockSuccess: (seen) => {
      if (seen !== gate.generation) return;
      gate.locked = false;
    },
  };

  window.gnhMobile = {
    platform: "ios",
    sendCommand: () => {},
    onBridgeEvent: () => () => {},
  };
  window.ReactNativeWebView = {
    postMessage: (raw: string) => {
      handleSecurityWebViewMessage(
        raw,
        (response) => {
          runWebViewScript(buildSecurityResolveScript(response));
        },
        lockState,
      );
    },
  };
  runWebViewScript(securityBridgeInjectionJs(gate.generation));
  window.gnhMobile.setLockGeneration?.(gate.generation);
}

/** Run a string the native shell injects into the WebView. */
function runWebViewScript(source: string): void {
  const run = new Function(source) as () => unknown;
  run();
}

async function readWalletFileWhileGate(
  gate: Gate,
): Promise<Record<string, unknown>> {
  let resolved: Record<string, unknown> | null = null;
  const handled = handleSecurityWebViewMessage(
    JSON.stringify({
      channel: "gnh-wallet-file",
      direction: "command",
      requestId: "req-wallet",
      action: "read",
      lockGeneration: gate.generation,
    }),
    (response) => {
      resolved = response;
    },
    {
      isLocked: () => gate.locked,
      getGeneration: () => gate.generation,
    },
  );
  expect(handled).toBe(true);
  await vi.waitFor(() => expect(resolved).not.toBeNull());
  return resolved as Record<string, unknown>;
}

async function attemptUnlock(mode: string): Promise<{
  report: NativeReport;
  gate: Gate;
  walletRead: Record<string, unknown>;
}> {
  const report = runNativeUnlock(mode);
  const nativeResult = JSON.parse(report.resultJson) as Record<string, unknown>;
  const gate: Gate = { locked: true, generation };
  _resetAppAccessControllerForTests();
  useSettingsStore.getState().setAppAccessBiometric(true);
  lockAppAccess("background");
  useAuthStore.setState({ unlocked: false, busy: false, error: null });
  useWalletStore.setState({ initialized: true });
  installBridge(nativeResult, gate);
  await useAuthStore.getState().unlockViaBiometric();
  const walletRead = await readWalletFileWhileGate(gate);
  return { report, gate, walletRead };
}

function LockHarness() {
  const locked = useAppAccessLocked();
  const enabled = useSettingsStore((s) => s.appAccessBiometricEnabled);
  if (enabled && locked) return <AppLockScreen />;
  return <div data-testid="main-app">Main app</div>;
}

describe("iOS app lock ignores biometric failure", () => {
  beforeAll(() => {
    compileDriver();
  }, 60_000);

  afterEach(() => {
    cleanup();
    _resetAppAccessControllerForTests();
    useAuthStore.setState({ unlocked: true, busy: false, error: null });
    useSettingsStore.getState().setAppAccessBiometric(false);
    useWalletStore.setState({ initialized: false });
    delete window.gnhMobile;
    delete window.ReactNativeWebView;
  });

  afterAll(() => {
    _resetAppAccessControllerForTests();
  });

  it.each(["userCancel", "authFailed", "successNil"])(
    "keeps the mounted wallet locked when the keychain read is %s",
    async (mode) => {
      const { report, gate, walletRead } = await attemptUnlock(mode);
      expect(report.biometricCopyCount).toBeGreaterThanOrEqual(1);
      expect(report.biometricAccounts[0]).toBe(enrolledAccount);
      expect(report.authorizingReadSucceeded).toBe(false);
      const native = JSON.parse(report.resultJson) as {
        ok?: boolean;
        error?: string;
      };
      expect(native.ok).not.toBe(true);
      expect(native.error).toMatch(/^(cancelled|failed)$/);
      expect(isAppAccessLocked()).toBe(true);
      expect(useAuthStore.getState().unlocked).toBe(false);
      expect(gate.locked).toBe(true);
      expect(walletRead).toMatchObject({ reason: "locked" });
      expect(walletFileRead).not.toHaveBeenCalled();
      expect(() => assertCanSendMessages("connected")).toThrow(
        /App access locked/,
      );
      expect(useWalletStore.getState().initialized).toBe(true);
    },
  );

  it("unlocks only after the enrolled keychain item is read", async () => {
    const { report, gate, walletRead } = await attemptUnlock("success");
    expect(report.authorizingReadSucceeded).toBe(true);
    expect(report.accountsReturningSecret).toEqual([enrolledAccount]);
    expect(JSON.parse(report.resultJson)).toMatchObject({ ok: true });
    expect(isAppAccessLocked()).toBe(false);
    expect(useAuthStore.getState().unlocked).toBe(true);
    expect(gate.locked).toBe(false);
    expect(walletRead).toMatchObject({ value: "wallet-session-mounted" });
    expect(walletFileRead).toHaveBeenCalledOnce();
    expect(() => assertCanSendMessages("connected")).not.toThrow();
    expect(useWalletStore.getState().initialized).toBe(true);
  });

  it("stays locked when no app-access credential is enrolled", async () => {
    const { report, gate, walletRead } =
      await attemptUnlock("missingCredential");
    expect(report.biometricCopyCount).toBe(0);
    expect(report.authorizingReadSucceeded).toBe(false);
    expect(JSON.parse(report.resultJson)).toMatchObject({ error: "failed" });
    expect(isAppAccessLocked()).toBe(true);
    expect(gate.locked).toBe(true);
    expect(walletRead).toMatchObject({ reason: "locked" });
    expect(walletFileRead).not.toHaveBeenCalled();
  });

  it.each(["background", "screenOff"] as const)(
    "resume from %s does not open the app when biometrics are cancelled",
    async (reason) => {
      const report = runNativeUnlock("userCancel");
      const nativeResult = JSON.parse(report.resultJson) as Record<
        string,
        unknown
      >;
      const gate: Gate = { locked: true, generation };
      _resetAppAccessControllerForTests();
      useSettingsStore.getState().setAppAccessBiometric(true);
      lockAppAccess(reason);
      useAuthStore.setState({ unlocked: false, busy: false, error: null });
      useWalletStore.setState({ initialized: true });
      installBridge(nativeResult, gate);

      render(<LockHarness />);
      await waitFor(
        () => {
          expect(
            vi.mocked(invokeBiometricCommand).mock.calls.length,
          ).toBeGreaterThan(0);
          expect(useAuthStore.getState().busy).toBe(false);
        },
        { timeout: 3000 },
      );

      expect(report.authorizingReadSucceeded).toBe(false);
      expect(screen.getByText("App lock")).toBeInTheDocument();
      expect(screen.queryByTestId("main-app")).not.toBeInTheDocument();
      expect(isAppAccessLocked()).toBe(true);
      expect(gate.locked).toBe(true);
      expect(useWalletStore.getState().initialized).toBe(true);
    },
  );
});
