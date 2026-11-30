import { parseOpenableHttpUrl } from "@/lib/chat/openableUrl";

/** WebView → Expo shell. Native opens the URL with Linking.openURL. */
export const OPEN_URL_CHANNEL = "gnh-open-url";

/**
 * Open an http(s) URL in the system browser.
 * Desktop uses IPC. Mobile posts to the Expo shell. Vite dev uses window.open.
 */
export async function openExternalUrl(raw: string): Promise<void> {
  const url = parseOpenableHttpUrl(raw);
  if (!url) return;
  try {
    const desktop = window.gnhDesktop?.openExternalUrl;
    if (desktop) {
      await desktop(url);
      return;
    }
    if (typeof window.ReactNativeWebView?.postMessage === "function") {
      window.ReactNativeWebView.postMessage(
        JSON.stringify({
          channel: OPEN_URL_CHANNEL,
          direction: "event",
          url,
        }),
      );
      return;
    }
    window.open(url, "_blank", "noopener,noreferrer");
  } catch {
    /* host refused */
  }
}
