import {
  ChevronRight,
  Database,
  Download,
  Gauge,
  Info,
  KeyRound,
  Link2,
  Network,
  Pickaxe,
  RefreshCw,
  Shield,
  Trash2,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { BottomNav } from "@/components/BottomNav";
import { ConfirmModal } from "@/components/ConfirmModal";
import { NodeSelector } from "@/components/NodeSelector";
import { PrivacySettingItem } from "@/components/PrivacySettingItem";
import { ThemeSelector } from "@/components/ThemeSelector";
import { TopBar } from "@/components/TopBar";
import { useNavNotificationBadges } from "@/hooks/useNavNotificationBadges";
import { activeTabFromPath, isTabDetailPath } from "@/layouts/mainTabPaths";
import { clearClipboard } from "@/lib/clipboard/sensitiveClipboard";
import { isMobileHost } from "@/lib/mobile/gnhMobileBridgeTypes";
import { getNotificationPermissionStatus } from "@/lib/mobile/nativeNotificationsBridge";
import { refreshAutoNode } from "@/lib/network/auto-node";
import { setPreferredNode } from "@/lib/network/node-preference";
import {
  DEFAULT_SYNC_SPEED,
  readSpeedFromSyncSpeed,
  SYNC_SPEED_LABELS,
  SYNC_SPEED_OPTIONS,
  type SyncSpeed,
  syncSpeedFromReadSpeed,
} from "@/lib/sync-speed";
import { getNodeUrlFormatHints } from "@/lib/validation/node-url";
import { parseCreationHeightInput } from "@/lib/wallet/creation-height";
import {
  clampWalletCreationHeight,
  getInternalWalletNodeUrl,
  setWalletCreationHeight,
  updateWalletSyncSettings,
} from "@/services/conceal/ConcealWalletService";
import { getRuntime } from "@/services/conceal/sync";
import {
  NOTIFICATION_TOGGLE_PRIVACY_KEY,
  type NotificationToggle,
  runToggleOn,
  type ToggleFlowDeps,
  type ToggleOnResult,
} from "@/services/notifications/notificationToggleFlow";
import { onNotificationPrivacyChanged } from "@/services/notifications/publishBackgroundNotification";
import { reconcileNotificationToggles } from "@/services/notifications/reconcileNotificationToggles";
import { applyPushWakeEnabled } from "@/services/poke/applyPushWakeSetting";
import {
  deleteWalletData,
  resetAppData,
} from "@/services/storage/appDataLifecycle";
import { useSettingsStore } from "@/state/settingsStore";
import { toastError, toastSuccess } from "@/state/toastStore";
import { useWalletStore } from "@/state/walletStore";
import { version } from "../../../package.json";

type WipeConfirm = "delete" | "reset" | "delete-resync";

export function SettingsScreen() {
  const s = useSettingsStore();
  const navBadges = useNavNotificationBadges();
  const setNode = useWalletStore((w) => w.setNode);
  const resync = useWalletStore((w) => w.resync);
  const resyncFromCreationHeight = useWalletStore(
    (w) => w.resyncFromCreationHeight,
  );
  const resetAndRescanFromCreationHeight = useWalletStore(
    (w) => w.resetAndRescanFromCreationHeight,
  );
  const restartScanFromCreationHeight = useWalletStore(
    (w) => w.restartScanFromCreationHeight,
  );
  const syncStatus = useWalletStore((w) => w.syncStatus);
  const [showNodeSheet, setShowNodeSheet] = useState(false);
  const [customUrl, setCustomUrl] = useState("");
  const [showCustom, setShowCustom] = useState(false);
  const [currentNode, setCurrentNode] = useState(getInternalWalletNodeUrl());
  const [syncSpeed, setSyncSpeed] = useState<SyncSpeed>(DEFAULT_SYNC_SPEED);
  const [readMinerTx, setReadMinerTx] = useState(false);
  const [settingsBusy, setSettingsBusy] = useState(false);
  const [resyncBusy, setResyncBusy] = useState(false);
  const [creationHeight, setCreationHeight] = useState<number | null>(null);
  const [creationHeightDraft, setCreationHeightDraft] = useState("");
  const [editingCreationHeight, setEditingCreationHeight] = useState(false);
  const [creationHeightBusy, setCreationHeightBusy] = useState(false);
  const [wipeConfirm, setWipeConfirm] = useState<WipeConfirm | null>(null);
  const [restartConfirmHeight, setRestartConfirmHeight] = useState<
    number | null
  >(null);
  const [togglePending, setTogglePending] = useState<
    Partial<Record<NotificationToggle, boolean>>
  >({});
  const [toggleMessages, setToggleMessages] = useState<
    Partial<Record<NotificationToggle, string>>
  >({});
  const notificationAbortRef = useRef<AbortController | null>(null);
  const { pathname } = useLocation();
  const onSettingsPage =
    activeTabFromPath(pathname) === "settings" && !isTabDetailPath(pathname);

  /** The tab shell keeps this screen mounted, so "leaving Settings" is a route change. */
  useEffect(() => {
    if (!onSettingsPage) return;
    const controller = new AbortController();
    notificationAbortRef.current = controller;
    if (isMobileHost()) {
      void getNotificationPermissionStatus({ signal: controller.signal }).then(
        (reply) => {
          if (controller.signal.aborted) return;
          const { privacy, setPrivacy } = useSettingsStore.getState();
          const patch = reconcileNotificationToggles(privacy, reply);
          if (Object.keys(patch).length === 0) return;
          setPrivacy(patch);
          onNotificationPrivacyChanged();
        },
      );
    }
    return () => {
      controller.abort();
      setToggleMessages({});
      setTogglePending({});
    };
  }, [onSettingsPage]);

  useEffect(() => {
    void refreshAutoNode();
    const rt = getRuntime();
    if (rt?.raw.options) {
      setSyncSpeed(
        syncSpeedFromReadSpeed(Number(rt.raw.options.readSpeed ?? 0)),
      );
      setReadMinerTx(Boolean(rt.raw.options.checkMinerTx));
      setCurrentNode(getInternalWalletNodeUrl());
      const height = Math.max(0, Number(rt.raw.creationHeight ?? 0) || 0);
      setCreationHeight(height);
      setCreationHeightDraft(String(height));
    }
  }, []);

  async function applyNode(url: string) {
    setPreferredNode(url);
    setNode(url);
    setCurrentNode(url);
    setShowNodeSheet(false);
    await resync();
  }

  async function applySyncSpeed(speed: SyncSpeed) {
    setSyncSpeed(speed);
    setSettingsBusy(true);
    try {
      await updateWalletSyncSettings({
        readSpeed: readSpeedFromSyncSpeed(speed),
      });
    } finally {
      setSettingsBusy(false);
    }
  }

  async function applyMinerTx(on: boolean) {
    setReadMinerTx(on);
    setSettingsBusy(true);
    try {
      await updateWalletSyncSettings({ checkMinerTx: on });
    } finally {
      setSettingsBusy(false);
    }
  }

  function beginEditCreationHeight() {
    if (creationHeight === null || creationHeightBusy) return;
    setCreationHeightDraft(String(creationHeight));
    setEditingCreationHeight(true);
  }

  function cancelEditCreationHeight() {
    setCreationHeightDraft(
      creationHeight !== null ? String(creationHeight) : "",
    );
    setEditingCreationHeight(false);
  }

  async function commitCreationHeight() {
    if (creationHeight === null || creationHeightBusy) return;
    const parsed = parseCreationHeightInput(creationHeightDraft);
    if (Number.isNaN(parsed)) {
      toastError("Enter a valid creation height.");
      cancelEditCreationHeight();
      return;
    }
    if (parsed === creationHeight) {
      setEditingCreationHeight(false);
      return;
    }
    setCreationHeightBusy(true);
    try {
      if (syncStatus === "syncing") {
        const clamped = await clampWalletCreationHeight(parsed);
        if (clamped === creationHeight) {
          setEditingCreationHeight(false);
          return;
        }
        setRestartConfirmHeight(clamped);
        setEditingCreationHeight(false);
        return;
      }
      const saved = await setWalletCreationHeight(parsed);
      setCreationHeight(saved);
      setCreationHeightDraft(String(saved));
      setEditingCreationHeight(false);
      toastSuccess(
        saved !== parsed
          ? `Creation height saved as ${saved} (clamped below tip).`
          : "Creation height saved.",
      );
    } catch (err) {
      toastError((err as Error)?.message ?? "Could not save creation height.");
      cancelEditCreationHeight();
    } finally {
      setCreationHeightBusy(false);
    }
  }

  async function runRestartFromHeight() {
    if (restartConfirmHeight === null) return;
    const height = restartConfirmHeight;
    setCreationHeightBusy(true);
    try {
      const saved = await restartScanFromCreationHeight(height);
      setCreationHeight(saved);
      setCreationHeightDraft(String(saved));
      setRestartConfirmHeight(null);
      toastSuccess(`Scan restarted from ${saved}.`);
    } catch (err) {
      toastError((err as Error)?.message ?? "Could not restart the scan.");
    } finally {
      setCreationHeightBusy(false);
    }
  }

  async function runResyncFromCreation() {
    setResyncBusy(true);
    try {
      await resyncFromCreationHeight();
    } catch (err) {
      toastError((err as Error)?.message ?? "Resync failed.");
    } finally {
      setResyncBusy(false);
    }
  }

  async function runDeleteAndResync() {
    setResyncBusy(true);
    try {
      await resetAndRescanFromCreationHeight();
    } catch (err) {
      toastError((err as Error)?.message ?? "Delete and resync failed.");
      throw err;
    } finally {
      setResyncBusy(false);
    }
  }

  function setToggleMessage(toggle: NotificationToggle, message?: string) {
    setToggleMessages((m) => ({ ...m, [toggle]: message }));
  }

  function applyToggleResult(
    toggle: NotificationToggle,
    result: ToggleOnResult,
  ) {
    if (result.on) {
      s.setPrivacy({ [NOTIFICATION_TOGGLE_PRIVACY_KEY[toggle]]: true });
      onNotificationPrivacyChanged();
      setToggleMessage(toggle, undefined);
    } else if (result.message) {
      setToggleMessage(toggle, result.message);
    }
  }

  /** User-gesture flow: off persists at once; on waits for the OS answer (and Wake registration). */
  async function applyNotificationToggle(
    toggle: NotificationToggle,
    on: boolean,
  ) {
    setToggleMessage(toggle, undefined);
    if (!on) {
      if (toggle === "notifications") setToggleMessages({});
      if (toggle === "wake") {
        void applyPushWakeEnabled(false);
      } else {
        s.setPrivacy({ [NOTIFICATION_TOGGLE_PRIVACY_KEY[toggle]]: false });
        onNotificationPrivacyChanged();
      }
      return;
    }
    const signal = notificationAbortRef.current?.signal;
    if (!signal || signal.aborted) return;
    const options: ToggleFlowDeps = {
      signal,
      onLateResult: (late) => {
        if (!signal.aborted) applyToggleResult(toggle, late);
      },
    };
    setTogglePending((p) => ({ ...p, [toggle]: true }));
    try {
      const result =
        toggle === "wake"
          ? await applyPushWakeEnabled(true, options)
          : await runToggleOn(toggle, options);
      if (!signal.aborted) applyToggleResult(toggle, result);
    } finally {
      if (!signal.aborted) setTogglePending((p) => ({ ...p, [toggle]: false }));
    }
  }

  async function runWipe(kind: WipeConfirm) {
    try {
      if (kind === "delete") await deleteWalletData();
      else await resetAppData();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      toastError(
        kind === "delete"
          ? `Could not delete wallet: ${message}`
          : `Could not reset app data: ${message}`,
      );
      throw err;
    }
  }

  const customHints = getNodeUrlFormatHints(customUrl);

  return (
    <div className="screen">
      <TopBar title="Settings" bordered />
      <div
        className="screen-scroll stack stack--gap-4"
        style={{ padding: "16px 0 32px" }}
      >
        <ThemeSelector />

        <div className="section">
          <div className="section__head">
            <span className="section__title">Privacy</span>
          </div>
          <div className="card card--flush">
            <PrivacySettingItem
              title="Hide balances by default"
              description="Blur CCX amounts until you tap to reveal."
              on={s.privacy.hideBalancesByDefault}
              onToggle={(v) => s.setPrivacy({ hideBalancesByDefault: v })}
            />
            <hr className="divider divider--flush" />
            <PrivacySettingItem
              title="Blur in app switcher"
              description="Obscure the screen when the app moves to the background."
              on={s.privacy.blurInAppSwitcher}
              onToggle={(v) => s.setPrivacy({ blurInAppSwitcher: v })}
            />
            <hr className="divider divider--flush" />
            <PrivacySettingItem
              title="Clipboard reminder"
              description={
                s.showTips
                  ? "Toast after you copy a sensitive value. On Android and desktop, it points to Clear clipboard when you finish pasting."
                  : "Toast after you copy a sensitive value."
              }
              on={s.privacy.clearClipboardWarnings}
              onToggle={(v) => s.setPrivacy({ clearClipboardWarnings: v })}
            />
            <hr className="divider divider--flush" />
            <PrivacySettingItem
              title="Clear clipboard"
              description="Clears whatever is on the clipboard."
              trailing={
                <button
                  type="button"
                  className="btn btn--sm btn--secondary"
                  onClick={() => void clearClipboard()}
                >
                  Clear clipboard
                </button>
              }
            />
            <hr className="divider divider--flush" />
            <PrivacySettingItem
              title="P2P message retention"
              description={
                s.showTips
                  ? "Keep live (Holepunch) chats after Exit or when the app is killed. Off = live chats are session-only. Messages you paid to send on chain still show while the room is open."
                  : "Toggle off: P2P chat won't be retained"
              }
              on={s.privacy.localMessageRetention}
              onToggle={(v) => s.setPrivacy({ localMessageRetention: v })}
            />
          </div>
        </div>

        {/* OS notifications + poke wake: native-wrapper only (no desktop/web host). */}
        {isMobileHost() ? (
          <div className="section">
            <div className="section__head">
              <span className="section__title">Notifications</span>
            </div>
            <div className="card card--flush">
              <PrivacySettingItem
                title="Notifications"
                description="Badge the icon when invites or chain messages arrive."
                on={
                  !togglePending.notifications && s.privacy.notificationsEnabled
                }
                disabled={
                  togglePending.notifications ||
                  togglePending.wake ||
                  togglePending.banner
                }
                message={toggleMessages.notifications}
                onToggle={(v) =>
                  void applyNotificationToggle("notifications", v)
                }
              />
              <hr className="divider divider--flush" />
              <PrivacySettingItem
                title="Wake contact"
                description={
                  s.privacy.notificationsEnabled
                    ? "Generic APNs/ntfy ping when a room invite is accepted or a room gets a new message. No names or preview."
                    : "Turn on Notifications first."
                }
                on={
                  !togglePending.wake &&
                  s.privacy.notificationsEnabled &&
                  s.privacy.pushWakeEnabled
                }
                disabled={togglePending.wake}
                message={toggleMessages.wake}
                onToggle={
                  s.privacy.notificationsEnabled
                    ? (v) => void applyNotificationToggle("wake", v)
                    : undefined
                }
                trailing={
                  s.privacy.notificationsEnabled ? undefined : (
                    <span className="field__hint">Off</span>
                  )
                }
              />
              <hr className="divider divider--flush" />
              <PrivacySettingItem
                title="Notification banner"
                description={
                  s.privacy.notificationsEnabled
                    ? s.showTips
                      ? "Lock screen alert when invitation accepted or chain message received"
                      : "Lock screen alert"
                    : "Turn on Notifications first."
                }
                on={
                  !togglePending.banner &&
                  s.privacy.notificationsEnabled &&
                  s.privacy.notificationBannersEnabled
                }
                disabled={togglePending.banner}
                message={toggleMessages.banner}
                onToggle={
                  s.privacy.notificationsEnabled
                    ? (v) => void applyNotificationToggle("banner", v)
                    : undefined
                }
                trailing={
                  s.privacy.notificationsEnabled ? undefined : (
                    <span className="field__hint">Off</span>
                  )
                }
              />
            </div>
          </div>
        ) : null}

        <div className="section">
          <div className="section__head">
            <span className="section__title">Security</span>
          </div>
          <div className="card card--flush">
            {/* Native biometrics + idle/background auto-lock: mobile host only. */}
            {isMobileHost() ? (
              <LinkRow
                to="/settings/security"
                icon={Shield}
                title="Biometrics & auto-lock"
                sub="Auto-lock, app access, and data unlock"
              />
            ) : null}
            <PrivacySettingItem
              icon={Link2}
              title="Enable link"
              description="Tap http and https addresses in a chat bubble to open them in your browser."
              on={s.linksEnabled}
              onToggle={s.setLinksEnabled}
            />
            <LinkRow
              to="/settings/wallet-password"
              icon={KeyRound}
              title="Wallet password"
              sub="Change local wallet encryption password"
            />
            <LinkRow
              to="/settings/backup"
              icon={Download}
              title="Backup"
              sub="Reveal seed & keys, export QR, download encrypted wallet"
            />
          </div>
        </div>

        <div className="section">
          <div className="section__head">
            <span className="section__title">Sync</span>
          </div>
          <div className="card card--flush">
            <div
              className="row"
              style={{
                flexDirection: "column",
                alignItems: "stretch",
                gap: 10,
              }}
            >
              <div className="row-flex" style={{ gap: 10 }}>
                <RowLead icon={Gauge} />
                <div className="row__main">
                  <div className="row__title">Sync speed</div>
                  <span className="field__hint">Profiles</span>
                </div>
              </div>
              <div
                className="row-flex"
                style={{ flexWrap: "wrap", gap: 6, paddingLeft: 46 }}
              >
                {SYNC_SPEED_OPTIONS.map((speed) => (
                  <button
                    key={speed}
                    type="button"
                    disabled={settingsBusy}
                    className={`btn btn--sm ${syncSpeed === speed ? "btn--primary" : "btn--secondary"}`}
                    onClick={() => void applySyncSpeed(speed)}
                  >
                    {SYNC_SPEED_LABELS[speed]}
                  </button>
                ))}
              </div>
            </div>
            <hr className="divider divider--flush" />
            <PrivacySettingItem
              icon={Pickaxe}
              title="Read miner transactions"
              description="Include coinbase outputs when syncing — needed for solo mining."
              on={readMinerTx}
              onToggle={(v) => void applyMinerTx(v)}
            />
            <hr className="divider divider--flush" />
            <div
              className="row"
              style={{
                flexDirection: "column",
                alignItems: "stretch",
                gap: 10,
              }}
            >
              <div className="row-flex" style={{ gap: 10 }}>
                <RowLead icon={RefreshCw} />
                <div className="row__main">
                  <div className="row__title">Blockchain rescan</div>
                  <span className="field__hint">
                    {creationHeight !== null ? (
                      <>
                        Creation height:{" "}
                        {editingCreationHeight ? (
                          <input
                            className="input input--mono"
                            type="text"
                            inputMode="numeric"
                            aria-label="Creation height"
                            value={creationHeightDraft}
                            disabled={creationHeightBusy}
                            autoFocus
                            onChange={(e) =>
                              setCreationHeightDraft(
                                e.target.value.replace(/[^0-9]/g, ""),
                              )
                            }
                            onBlur={() => void commitCreationHeight()}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                (e.target as HTMLInputElement).blur();
                              }
                              if (e.key === "Escape") {
                                e.preventDefault();
                                cancelEditCreationHeight();
                              }
                            }}
                            style={{
                              display: "inline-block",
                              width: "8.5rem",
                              padding: "2px 8px",
                              fontSize: 13,
                              verticalAlign: "baseline",
                            }}
                          />
                        ) : (
                          <button
                            type="button"
                            className="btn btn--ghost btn--sm"
                            aria-label="Edit creation height"
                            disabled={
                              creationHeightBusy || resyncBusy || settingsBusy
                            }
                            onClick={() => beginEditCreationHeight()}
                            style={{
                              display: "inline",
                              padding: "0 4px",
                              minHeight: 0,
                              fontFamily: "var(--font-mono)",
                              fontSize: 13,
                              textDecoration: "underline",
                              textUnderlineOffset: 2,
                            }}
                          >
                            {creationHeight}
                          </button>
                        )}
                        . Resync rewinds the scan cursor; delete and resync
                        clears stored transactions first.
                      </>
                    ) : (
                      "Resync from wallet creation height (unlock wallet first)."
                    )}
                  </span>
                </div>
              </div>
              <div
                className="row-flex"
                style={{ flexWrap: "wrap", gap: 6, paddingLeft: 46 }}
              >
                <button
                  type="button"
                  disabled={
                    resyncBusy || settingsBusy || syncStatus === "syncing"
                  }
                  className="btn btn--sm btn--secondary"
                  onClick={() => void runResyncFromCreation()}
                >
                  {resyncBusy ? "Resyncing…" : "Resync"}
                </button>
                <button
                  type="button"
                  disabled={
                    resyncBusy || settingsBusy || syncStatus === "syncing"
                  }
                  className="btn btn--sm btn--danger"
                  onClick={() => setWipeConfirm("delete-resync")}
                >
                  Delete and resync
                </button>
              </div>
            </div>
          </div>
        </div>

        <div className="section">
          <div className="section__head">
            <span className="section__title">Advanced</span>
          </div>
          <div className="card card--flush">
            <Row
              icon={Network}
              title="Daemon Node"
              sub={currentNode}
              trailing={<ChevronRight size={18} className="mute" />}
              onClick={() => setShowNodeSheet(true)}
            />
            <hr className="divider divider--flush" />
            <Row
              icon={Database}
              title="Local cache"
              sub="Manage on-device cached data"
              trailing={
                <ChevronRight
                  size={16}
                  style={{ color: "var(--text-faint)" }}
                />
              }
            />
          </div>
        </div>

        <div className="section">
          <div className="section__head">
            <span className="section__title">About</span>
          </div>
          <div className="card card--flush">
            <LinkRow
              to="/settings/about"
              icon={Info}
              title="About Get NowHere"
              sub="Version, story, and licenses"
            />
          </div>
        </div>

        <div className="section" style={{ display: "grid", gap: 8 }}>
          <button
            type="button"
            className="btn btn--block btn--danger"
            onClick={() => setWipeConfirm("delete")}
          >
            <Trash2 size={15} /> Delete wallet
          </button>
          <button
            type="button"
            className="btn btn--block btn--danger"
            onClick={() => setWipeConfirm("reset")}
          >
            <Trash2 size={15} /> Reset app data
          </button>
          <p className="center faint" style={{ fontSize: 11.5, paddingTop: 8 }}>
            Get NowHere · v{version} · getnowhere.im
          </p>
        </div>
      </div>
      <BottomNav {...navBadges} />

      <ConfirmModal
        open={wipeConfirm === "delete"}
        title="Delete wallet?"
        body="This removes your wallet, contacts, and rooms. Theme and other preferences are kept. The app will reload."
        confirmLabel="Delete wallet"
        destructive
        busyLabel="Deleting…"
        onConfirm={() => runWipe("delete")}
        onClose={() => setWipeConfirm(null)}
      />
      <ConfirmModal
        open={restartConfirmHeight !== null}
        title="Restart scan?"
        body={
          restartConfirmHeight !== null
            ? `Discard the transactions found so far and start a new scan from ${restartConfirmHeight}?`
            : ""
        }
        confirmLabel="Restart scan"
        destructive
        busyLabel="Restarting…"
        onConfirm={() => runRestartFromHeight()}
        onClose={() => setRestartConfirmHeight(null)}
      />
      <ConfirmModal
        open={wipeConfirm === "delete-resync"}
        title="Delete and resync?"
        body="This clears all stored wallet transactions and received smart messages, then rescans from your wallet creation height. Balances will rebuild as blocks are scanned."
        confirmLabel="Delete and resync"
        destructive
        busyLabel="Rescanning…"
        onConfirm={() => runDeleteAndResync()}
        onClose={() => setWipeConfirm(null)}
      />
      <ConfirmModal
        open={wipeConfirm === "reset"}
        title="Reset all app data?"
        body="This removes your wallet, contacts, rooms, theme, and preferences. The app will reload."
        confirmLabel="Reset app data"
        destructive
        busyLabel="Resetting…"
        onConfirm={() => runWipe("reset")}
        onClose={() => setWipeConfirm(null)}
      />

      {showNodeSheet && (
        <div
          className="sheet-overlay"
          onClick={() => setShowNodeSheet(false)}
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0,0,0,0.5)",
            zIndex: 1000,
            display: "flex",
            alignItems: "flex-end",
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: "100%",
              maxHeight: "80vh",
              overflowY: "auto",
              background: "var(--bg-elev-1)",
              borderRadius: "20px 20px 0 0",
              padding:
                "24px 20px calc(env(safe-area-inset-bottom, 16px) + 16px)",
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                marginBottom: 20,
              }}
            >
              <h2 style={{ fontSize: 18, fontWeight: 700 }}>Daemon Node</h2>
              <button
                className="btn btn--sm btn--secondary"
                onClick={() => setShowNodeSheet(false)}
              >
                Close
              </button>
            </div>
            <p className="faint" style={{ fontSize: 12.5, marginBottom: 16 }}>
              Select a remote node for wallet sync. Changes apply on the next
              sync. Precedence: custom → preferred → auto → default.
            </p>

            <NodeSelector
              activeNodeUrl={currentNode}
              onUseNode={(url) => void applyNode(url)}
              onUseFastest={(url) => {
                if (url) void applyNode(url);
              }}
            />

            <hr className="divider" style={{ margin: "16px 0" }} />
            {!showCustom ? (
              <button
                className="btn btn--block btn--secondary"
                onClick={() => setShowCustom(true)}
              >
                Use custom node URL
              </button>
            ) : (
              <div>
                <input
                  className="input"
                  placeholder="https://your-node/daemon/"
                  value={customUrl}
                  onChange={(e) => setCustomUrl(e.target.value)}
                  style={{ width: "100%", marginBottom: 8 }}
                />
                {customHints.map((hint) => (
                  <p
                    key={hint}
                    style={{
                      fontSize: 12,
                      color: "var(--warning, #d4a017)",
                      marginBottom: 4,
                    }}
                  >
                    {hint}
                  </p>
                ))}
                <button
                  className="btn btn--block btn--primary"
                  disabled={!customUrl.trim()}
                  onClick={() => {
                    void applyNode(customUrl.trim());
                    setShowCustom(false);
                    setCustomUrl("");
                  }}
                >
                  Save custom node
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function LinkRow({
  to,
  icon: Icon,
  title,
  sub,
}: {
  to: string;
  icon: typeof Shield;
  title: string;
  sub: string;
}) {
  return (
    <Link
      to={to}
      className="row row--clickable"
      style={{ textDecoration: "none" }}
    >
      <RowLead icon={Icon} />
      <div className="row__main">
        <div className="row__title">{title}</div>
        <div
          className="row__sub"
          style={{ fontFamily: "inherit", fontSize: 12.5 }}
        >
          {sub}
        </div>
      </div>
      <ChevronRight size={16} style={{ color: "var(--text-faint)" }} />
    </Link>
  );
}

function Row({
  icon: Icon,
  title,
  sub,
  trailing,
  onClick,
}: {
  icon: typeof Shield;
  title: string;
  sub: string;
  trailing?: React.ReactNode;
  onClick?: () => void;
}) {
  return (
    <div
      className={onClick ? "row row--clickable" : "row"}
      onClick={onClick}
      role={onClick ? "button" : undefined}
      tabIndex={onClick ? 0 : undefined}
    >
      <RowLead icon={Icon} />
      <div className="row__main">
        <div className="row__title">{title}</div>
        <div
          className="row__sub"
          style={{ fontFamily: "inherit", fontSize: 12.5 }}
        >
          {sub}
        </div>
      </div>
      {trailing}
    </div>
  );
}

function RowLead({ icon: Icon }: { icon: typeof Shield }) {
  return (
    <div
      style={{
        width: 36,
        height: 36,
        borderRadius: 10,
        background: "var(--bg-elev-2)",
        color: "var(--text-muted)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
      }}
    >
      <Icon size={17} />
    </div>
  );
}
