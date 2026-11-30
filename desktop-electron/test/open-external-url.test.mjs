import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseOpenableHttpUrl } from "../open-external-url.mjs";

describe("parseOpenableHttpUrl", () => {
  it("accepts http and https", () => {
    assert.equal(
      parseOpenableHttpUrl("https://example.com/a"),
      "https://example.com/a",
    );
    assert.equal(parseOpenableHttpUrl("http://example.com"), "http://example.com/");
  });

  it("rejects other schemes and userinfo", () => {
    assert.equal(parseOpenableHttpUrl("javascript:alert(1)"), null);
    assert.equal(parseOpenableHttpUrl("https://user:pass@example.com"), null);
    assert.equal(parseOpenableHttpUrl("not a url"), null);
  });
});
