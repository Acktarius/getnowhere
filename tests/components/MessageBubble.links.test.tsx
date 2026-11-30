import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MessageBubble } from "@/components/MessageBubble";
import { useSettingsStore } from "@/state/settingsStore";
import type { ChatMessage } from "@/types/models";

const openExternalUrl = vi.fn(async () => undefined);

vi.mock("@/lib/chat/openExternalUrl", () => ({
  openExternalUrl: (url: string) => openExternalUrl(url),
}));

function message(partial: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: "m1",
    roomId: "room-1",
    direction: "in",
    text: "see https://example.com/docs.",
    createdAt: "2026-01-01T12:00:00.000Z",
    status: "delivered",
    channel: "live",
    kind: "text",
    ...partial,
  };
}

describe("MessageBubble links", () => {
  beforeEach(() => {
    openExternalUrl.mockClear();
    useSettingsStore.setState({ linksEnabled: false });
  });

  afterEach(() => {
    cleanup();
    useSettingsStore.setState({ linksEnabled: false });
  });

  it("leaves a url as text while the setting is off", () => {
    render(<MessageBubble message={message()} />);
    expect(screen.queryByRole("button", { name: /example.com/ })).toBeNull();
    expect(screen.getByText(/https:\/\/example.com\/docs/)).toBeInTheDocument();
  });

  it("opens the url and does not open the reaction picker", async () => {
    useSettingsStore.setState({ linksEnabled: true });
    const onReact = vi.fn();
    render(<MessageBubble message={message()} onReact={onReact} />);
    await userEvent.click(
      screen.getByRole("button", { name: "https://example.com/docs" }),
    );
    expect(openExternalUrl).toHaveBeenCalledWith("https://example.com/docs");
    expect(onReact).not.toHaveBeenCalled();
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("linkifies a chain bubble and leaves a code span plain", () => {
    useSettingsStore.setState({ linksEnabled: true });
    const { rerender } = render(
      <MessageBubble
        message={message({ channel: "relay", text: "http://example.com" })}
      />,
    );
    expect(
      screen.getByRole("button", { name: "http://example.com" }),
    ).toBeInTheDocument();

    rerender(
      <MessageBubble
        message={message({ text: "run `https://example.com` now" })}
      />,
    );
    expect(screen.queryByRole("button", { name: /example.com/ })).toBeNull();
    expect(screen.getByText("https://example.com")).toBeInTheDocument();
  });
});
