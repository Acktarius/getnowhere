import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SecuritySettingsScreen } from "@/screens/settings/SecuritySettingsScreen";
import { getStorage } from "@/services/storage/StorageAdapter";
import { useSettingsStore } from "@/state/settingsStore";

describe("SecuritySettingsScreen links", () => {
  beforeEach(() => {
    getStorage().removeItem("gnh.settings");
    useSettingsStore.getState().reset();
  });

  afterEach(cleanup);

  it("places Enable link after the biometric switches and persists it", async () => {
    render(
      <MemoryRouter>
        <SecuritySettingsScreen />
      </MemoryRouter>,
    );
    const switches = screen
      .getAllByRole("switch")
      .map((el) => el.getAttribute("aria-label"));
    expect(switches.indexOf("Unlock data with biometrics")).toBeLessThan(
      switches.indexOf("Enable link"),
    );
    const link = screen.getByRole("switch", { name: "Enable link" });
    expect(link).toHaveAttribute("aria-checked", "false");
    await userEvent.click(link);
    expect(link).toHaveAttribute("aria-checked", "true");
    expect(useSettingsStore.getState().linksEnabled).toBe(true);
  });
});
