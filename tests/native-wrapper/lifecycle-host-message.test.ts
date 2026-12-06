import { describe, expect, it } from "vitest";
import {
  isForegroundDelivered,
  parseLifecycleHostMessage,
} from "../../native-wrapper/src/lifecycleHostMessage";

function delivered(deliveredType: string): string {
  return JSON.stringify({
    channel: "gnh-lifecycle",
    direction: "event",
    type: "lifecycle-delivered",
    deliveredType,
  });
}

describe("parseLifecycleHostMessage", () => {
  it("reads gnh-lifecycle messages", () => {
    expect(
      parseLifecycleHostMessage(
        JSON.stringify({ channel: "gnh-lifecycle", type: "ui-ready" }),
      ),
    ).toMatchObject({ type: "ui-ready" });
  });

  it("ignores other channels and invalid JSON", () => {
    expect(
      parseLifecycleHostMessage(JSON.stringify({ channel: "gnh-bridge" })),
    ).toBeNull();
    expect(parseLifecycleHostMessage("not json")).toBeNull();
  });
});

describe("isForegroundDelivered", () => {
  it("clears the pending foreground only on a foreground ack", () => {
    const msg = parseLifecycleHostMessage(delivered("foreground"));
    expect(msg && isForegroundDelivered(msg)).toBe(true);
  });

  it("keeps the pending foreground when a late background ack arrives", () => {
    const msg = parseLifecycleHostMessage(delivered("background"));
    expect(msg && isForegroundDelivered(msg)).toBe(false);
  });

  it("ignores non-delivery lifecycle messages", () => {
    expect(
      isForegroundDelivered({ type: "ui-ready", deliveredType: "foreground" }),
    ).toBe(false);
  });
});
