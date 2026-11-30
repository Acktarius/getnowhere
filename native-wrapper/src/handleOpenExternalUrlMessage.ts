/**
 * Chat link taps from the Vite UI. Opens the system browser; never the WebView.
 * @see docs/architecture/mobile-p2p-runtime.md
 */
import { Linking } from "react-native";

const MAX_URL_LENGTH = 8192;

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

type OpenUrlMessage = {
  channel?: string;
  direction?: string;
  url?: unknown;
};

/** Same rules as src/lib/chat/openableUrl.ts. */
export function parseOpenableHttpUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_URL_LENGTH) return null;
  if (hasControlChar(trimmed)) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password) return null;
  if (!parsed.hostname) return null;
  return parsed.href;
}

/** True when this message is a chat-link open request (opened or rejected). */
export function handleOpenExternalUrlMessage(raw: string): boolean {
  let msg: OpenUrlMessage;
  try {
    msg = JSON.parse(raw) as OpenUrlMessage;
  } catch {
    return false;
  }
  if (msg.channel !== "gnh-open-url" || msg.direction !== "event") return false;
  const url = parseOpenableHttpUrl(msg.url);
  if (url) {
    void Linking.openURL(url).catch(() => undefined);
  }
  return true;
}
