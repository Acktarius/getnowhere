/** WebView → shell messages on the `gnh-lifecycle` channel. */
export type LifecycleHostMessage = {
  type?: string;
  deliveredType?: string;
};

/** Parse a raw WebView message; null unless it is on `gnh-lifecycle`. */
export function parseLifecycleHostMessage(
  raw: string,
): LifecycleHostMessage | null {
  try {
    const msg = JSON.parse(raw) as LifecycleHostMessage & { channel?: string };
    if (msg.channel !== "gnh-lifecycle") return null;
    return msg;
  } catch {
    return null;
  }
}

/**
 * True only when the WebView acked a `foreground` dispatch.
 * A late `background` ack must not cancel the pending foreground retries.
 */
export function isForegroundDelivered(msg: LifecycleHostMessage): boolean {
  return (
    msg.type === "lifecycle-delivered" && msg.deliveredType === "foreground"
  );
}
