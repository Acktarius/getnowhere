import { afterEach, describe, expect, it, vi } from "vitest";
import { OPEN_URL_CHANNEL, openExternalUrl } from "@/lib/chat/openExternalUrl";

describe("openExternalUrl", () => {
  afterEach(() => {
    delete window.gnhDesktop;
    delete window.ReactNativeWebView;
    vi.restoreAllMocks();
  });

  it("asks the desktop bridge and skips the mobile shell", async () => {
    const desktop = vi.fn(async () => undefined);
    const postMessage = vi.fn();
    window.gnhDesktop = { openExternalUrl: desktop };
    window.ReactNativeWebView = { postMessage };
    await openExternalUrl("https://example.com/a");
    expect(desktop).toHaveBeenCalledWith("https://example.com/a");
    expect(postMessage).not.toHaveBeenCalled();
  });

  it("posts an http(s) url to the mobile shell", async () => {
    const postMessage = vi.fn();
    window.ReactNativeWebView = { postMessage };
    await openExternalUrl("https://example.com/a");
    expect(postMessage).toHaveBeenCalledWith(
      JSON.stringify({
        channel: OPEN_URL_CHANNEL,
        direction: "event",
        url: "https://example.com/a",
      }),
    );
  });

  it("opens a new tab in the plain browser", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    await openExternalUrl("https://example.com/a");
    expect(open).toHaveBeenCalledWith(
      "https://example.com/a",
      "_blank",
      "noopener,noreferrer",
    );
  });

  it("does nothing for a non-http url", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    await openExternalUrl("javascript:alert(1)");
    expect(open).not.toHaveBeenCalled();
  });
});
