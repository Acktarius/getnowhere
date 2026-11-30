import { describe, expect, it } from "vitest";
import {
  parseOpenableHttpUrl,
  splitOpenableLinks,
} from "@/lib/chat/openableUrl";

describe("parseOpenableHttpUrl", () => {
  it("accepts http and https", () => {
    expect(parseOpenableHttpUrl("https://example.com/a")).toBe(
      "https://example.com/a",
    );
    expect(parseOpenableHttpUrl("http://example.com")).toBe(
      "http://example.com/",
    );
  });

  it("rejects other schemes, userinfo, and junk", () => {
    expect(parseOpenableHttpUrl("javascript:alert(1)")).toBeNull();
    expect(parseOpenableHttpUrl("file:///etc/passwd")).toBeNull();
    expect(parseOpenableHttpUrl("https://user:pass@example.com")).toBeNull();
    expect(parseOpenableHttpUrl("https://user@example.com")).toBeNull();
    expect(parseOpenableHttpUrl("not a url")).toBeNull();
    expect(parseOpenableHttpUrl("https://exa\nmple.com")).toBeNull();
  });
});

describe("splitOpenableLinks", () => {
  it("keeps surrounding text and trailing punctuation", () => {
    expect(splitOpenableLinks("see https://example.com.")).toEqual([
      { kind: "text", value: "see " },
      {
        kind: "link",
        url: "https://example.com/",
        label: "https://example.com",
      },
      { kind: "text", value: "." },
    ]);
  });

  it("keeps a balanced parenthesis inside the path", () => {
    const url = "https://en.wikipedia.org/wiki/URL_(disambiguation)";
    expect(splitOpenableLinks(url)).toEqual([
      { kind: "link", url, label: url },
    ]);
  });

  it("leaves a non-http scheme as text", () => {
    expect(splitOpenableLinks("ftp://example.com")).toEqual([
      { kind: "text", value: "ftp://example.com" },
    ]);
  });
});
