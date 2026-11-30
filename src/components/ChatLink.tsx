import { Fragment, type ReactNode } from "react";
import { splitOpenableLinks } from "@/lib/chat/openableUrl";
import { openExternalUrl } from "@/lib/chat/openExternalUrl";

/** Tappable http(s) address. Does not navigate the app window. */
export function ChatLink({ url, children }: { url: string; children: string }) {
  return (
    <button
      type="button"
      className="msg-link"
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        void openExternalUrl(url);
      }}
      onPointerDown={(e) => e.stopPropagation()}
      onPointerUp={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
    >
      {children}
    </button>
  );
}

/** React nodes for chat text with bare http(s) URLs turned into ChatLink. */
export function linkifyChatText(text: string, keyPrefix: string): ReactNode[] {
  return splitOpenableLinks(text).map((part, i) =>
    part.kind === "link" ? (
      <ChatLink key={`${keyPrefix}-a${i}`} url={part.url}>
        {part.label}
      </ChatLink>
    ) : (
      <Fragment key={`${keyPrefix}-t${i}`}>{part.value}</Fragment>
    ),
  );
}
