import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/services/poke/applyPushWakeSetting", () => ({
  applyPushWakeEnabled: vi.fn(async () => ({ on: false })),
}));

vi.mock("@/services/storage/appDataLifecycle", () => ({
  deleteWalletData: vi.fn(async () => undefined),
  resetAppData: vi.fn(async () => undefined),
}));

vi.mock("@/services/storage/walletSessionExit", () => ({
  runWalletSessionExit: vi.fn(async () => undefined),
  walletSessionExit: vi.fn(async () => undefined),
}));

vi.mock("@/services/notifications/publishBackgroundNotification", () => ({
  onNotificationPrivacyChanged: vi.fn(),
}));

vi.mock("@/lib/mobile/gnhMobileBridgeTypes", () => ({
  isMobileHost: () => true,
  isMobileAndroid: () => false,
}));

vi.mock("@/lib/mobile/nativeNotificationsBridge", () => ({
  requestNotificationPermission: vi.fn(async () => ({
    status: "unavailable",
    alertEnabled: false,
  })),
  getNotificationPermissionStatus: vi.fn(async () => ({
    status: "unavailable",
    alertEnabled: false,
  })),
}));

vi.mock("@/lib/network/auto-node", () => ({
  refreshAutoNode: vi.fn(async () => undefined),
}));

vi.mock("@/lib/network/node-preference", () => ({
  setPreferredNode: vi.fn(),
}));

vi.mock("@/services/conceal/ConcealWalletService", () => ({
  getInternalWalletNodeUrl: () => "https://example.node/",
  updateWalletSyncSettings: vi.fn(async () => undefined),
  setWalletCreationHeight: vi.fn(async (h: number) => h),
}));

vi.mock("@/hooks/useNavNotificationBadges", () => ({
  useNavNotificationBadges: () => ({
    contactsUnread: false,
    chatsUnread: false,
  }),
}));

vi.mock("@/services/conceal/sync", () => ({
  getRuntime: () => null,
}));

vi.mock("@/state/walletStore", () => ({
  useWalletStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({
      setNode: vi.fn(),
      resync: vi.fn(async () => undefined),
      resyncFromCreationHeight: vi.fn(async () => undefined),
      resetAndRescanFromCreationHeight: vi.fn(async () => undefined),
      restartScanFromCreationHeight: vi.fn(async () => undefined),
      syncStatus: "synced",
    }),
}));

import { SettingsScreen } from "@/screens/settings/SettingsScreen";
import { getStorage } from "@/services/storage/StorageAdapter";
import { useSettingsStore } from "@/state/settingsStore";

describe("SettingsScreen Enable link", () => {
  beforeEach(() => {
    getStorage().removeItem("gnh.settings");
    useSettingsStore.getState().reset();
  });

  afterEach(cleanup);

  it("lists Enable link under Biometrics and before Wallet password", async () => {
    render(
      <MemoryRouter initialEntries={["/settings"]}>
        <SettingsScreen />
      </MemoryRouter>,
    );
    const section = screen.getByText("Security").closest(".section");
    expect(section).not.toBeNull();
    const titles = [
      ...section!.querySelectorAll(".row__title, .privacy-setting-item__title"),
    ].map((el) => el.textContent);
    expect(titles).toEqual([
      "Biometrics & auto-lock",
      "Enable link",
      "Wallet password",
      "Backup",
    ]);
    const link = screen.getByRole("switch", { name: "Enable link" });
    expect(link).toHaveAttribute("aria-checked", "false");
    await userEvent.click(link);
    expect(useSettingsStore.getState().linksEnabled).toBe(true);
  });
});
