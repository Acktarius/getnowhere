import { Linking } from "react-native";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { handleOpenExternalUrlMessage } from "../../native-wrapper/src/handleOpenExternalUrlMessage";

describe("handleOpenExternalUrlMessage", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(Linking, "openURL").mockResolvedValue(undefined);
  });

  it("opens an https url", () => {
    const handled = handleOpenExternalUrlMessage(
      JSON.stringify({
        channel: "gnh-open-url",
        direction: "event",
        url: "https://example.com/a",
      }),
    );
    expect(handled).toBe(true);
    expect(Linking.openURL).toHaveBeenCalledWith("https://example.com/a");
  });

  it("consumes a non-http url without opening it", () => {
    const handled = handleOpenExternalUrlMessage(
      JSON.stringify({
        channel: "gnh-open-url",
        direction: "event",
        url: "javascript:alert(1)",
      }),
    );
    expect(handled).toBe(true);
    expect(Linking.openURL).not.toHaveBeenCalled();
  });

  it("ignores other channels", () => {
    expect(
      handleOpenExternalUrlMessage(
        JSON.stringify({ channel: "gnh-privacy", direction: "event" }),
      ),
    ).toBe(false);
  });
});
