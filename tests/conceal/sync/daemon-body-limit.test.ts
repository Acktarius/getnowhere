// @vitest-environment node
/**
 * Untrusted daemon and pool responses must stop at {@link MAX_DAEMON_RESPONSE_BYTES}.
 * A later fix should reject with that byte count in the error message.
 */
import { createDaemonClient, type DaemonClient } from "conceal-wallet-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getCuratedPoolListUrl } from "@/lib/config";
import { probeNode } from "@/lib/network/node-probe";
import { fetchSmartNodes } from "@/lib/network/smart-nodes";
import { testNodeUrlReachability } from "@/lib/validation/node-url";
import {
  daemonFetch,
  fetchWithBufferedBody,
} from "@/services/conceal/sync/daemon-fetch";
import { fetchRangeMultiSource } from "@/services/conceal/sync/multi-source-fetch";
import { fetchVerifiedRange } from "@/services/conceal/sync/runtime";

/**
 * Ceiling for one buffered daemon, pool-list, or height-probe body.
 * 32 MiB still holds a 1000-block Nightmare batch; a denser range splits.
 */
const MAX_DAEMON_RESPONSE_BYTES = 32 * 1024 * 1024;
const CHUNK_BYTES = 64 * 1024;
const EXTRA_CHUNKS = 4;

const EVIL_NODE = "https://evil-pool.example/daemon/";
const HONEST_NODE = "https://honest-pool.example/daemon/";

const SIZE_ERROR = new RegExp(
  `exceeds the maximum of ${MAX_DAEMON_RESPONSE_BYTES} bytes`,
);

type Attempt = {
  response: Response;
  bytesPulled: () => number;
  total: number;
};

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

/** Chunked 200 body with no usable length, larger than the cap. */
function oversizedAttempt(contentLength?: string): Attempt {
  const total = MAX_DAEMON_RESPONSE_BYTES + CHUNK_BYTES * EXTRA_CHUNKS;
  let pulled = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (pulled >= total) {
        controller.close();
        return;
      }
      const n = Math.min(CHUNK_BYTES, total - pulled);
      controller.enqueue(new Uint8Array(n).fill(0x61));
      pulled += n;
    },
  });
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  if (contentLength !== undefined) headers["content-length"] = contentLength;
  return {
    response: new Response(stream, { status: 200, headers }),
    bytesPulled: () => pulled,
    total,
  };
}

function assertStoppedEarly(attempt: Attempt): void {
  expect(attempt.bytesPulled()).toBeLessThanOrEqual(
    MAX_DAEMON_RESPONSE_BYTES + CHUNK_BYTES,
  );
  expect(attempt.bytesPulled()).toBeLessThan(attempt.total);
}

/** Assert rejection without diffing a buffered body if the read is still unbounded. */
async function expectOversizedRejected(
  work: Promise<unknown>,
  attempt?: Attempt,
): Promise<void> {
  let message = "";
  let rejected = false;
  try {
    await work;
  } catch (error) {
    rejected = true;
    message = error instanceof Error ? error.message : String(error);
  }
  if (attempt) assertStoppedEarly(attempt);
  if (!rejected) {
    throw new Error(
      `oversized body was buffered to completion (${attempt ? attempt.bytesPulled() : "arrayBuffer"} bytes read)`,
    );
  }
  expect(message).toMatch(SIZE_ERROR);
}

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function rawTx(height: number) {
  return {
    transaction: { vin: [], vout: [] },
    timestamp: 1,
    output_indexes: [],
    height,
    block_hash: "aa",
    hash: `h${height}`,
    fee: 0,
  };
}

function clientFor(nodeUrl: string): DaemonClient {
  return createDaemonClient({
    nodeUrl,
    allowInsecure: true,
    timeoutMs: 30_000,
    fetch: daemonFetch,
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("bounded daemon response bodies", () => {
  it("still accepts a small height body through daemonFetch", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse({ status: "OK", height: 120 })),
    );
    await expect(clientFor(HONEST_NODE).getHeight()).resolves.toBe(120);
  });

  it("aborts a chunked body once it passes the cap", async () => {
    const attempt = oversizedAttempt();
    await expectOversizedRejected(
      fetchWithBufferedBody(
        async () => attempt.response,
        `${EVIL_NODE}getheight`,
      ),
      attempt,
    );
  });

  it("aborts when content-length understates a chunked body", async () => {
    const attempt = oversizedAttempt("128");
    await expectOversizedRejected(
      fetchWithBufferedBody(
        async () => attempt.response,
        `${EVIL_NODE}get_raw_transactions_by_heights`,
      ),
      attempt,
    );
  });

  it("rejects an arrayBuffer body larger than the cap", async () => {
    const payload = new Uint8Array(MAX_DAEMON_RESPONSE_BYTES + 1);
    const response = new Response(payload, {
      status: 200,
      headers: { "content-type": "application/json" },
    });
    // Enter the no-reader branch; arrayBuffer still returns this payload.
    Object.defineProperty(response, "body", {
      configurable: true,
      get() {
        return { getReader: () => undefined };
      },
    });
    await expectOversizedRejected(
      fetchWithBufferedBody(async () => response, `${EVIL_NODE}getheight`),
    );
  });

  it.each([
    ["getheight", (client: DaemonClient) => client.getHeight()],
    ["getinfo", (client: DaemonClient) => client.getInfo()],
    ["feeaddress", (client: DaemonClient) => client.getNodeFeeAddress()],
    [
      "get_raw_transactions_by_heights",
      (client: DaemonClient) => client.getWalletSyncData(10, 11, true),
    ],
    [
      "getrawtransactionspool",
      (client: DaemonClient) => client.getTransactionsPool(),
    ],
    ["getrandom_outs", (client: DaemonClient) => client.getRandomOuts([1], 1)],
    [
      "sendrawtransaction",
      (client: DaemonClient) => client.sendRawTransaction("aa"),
    ],
  ] as const)(
    "daemonFetch stops an oversized %s body before the SDK parses it",
    async (_path, call) => {
      const attempt = oversizedAttempt();
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => attempt.response),
      );
      await expectOversizedRejected(call(clientFor(EVIL_NODE)), attempt);
    },
    60_000,
  );

  it("stops an oversized getheight probe and does not treat the node as healthy", async () => {
    const attempt = oversizedAttempt();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => attempt.response),
    );
    await expectOversizedRejected(testNodeUrlReachability(EVIL_NODE), attempt);

    const again = oversizedAttempt();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => again.response),
    );
    const probe = await probeNode(EVIL_NODE);
    expect(probe.reachable).toBe(false);
    expect(probe.height).toBeNull();
    assertStoppedEarly(again);
  });

  it("still accepts a small getheight probe", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse({ status: "OK", height: 50 })),
    );
    await expect(testNodeUrlReachability(HONEST_NODE)).resolves.toBe(50);
  });

  it("stops an oversized curated pool list before parsing nodes", async () => {
    const attempt = oversizedAttempt();
    const poolUrl = getCuratedPoolListUrl();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        expect(requestUrl(input)).toBe(poolUrl);
        return attempt.response;
      }),
    );
    await expectOversizedRejected(fetchSmartNodes(HONEST_NODE), attempt);
  });

  it("still parses a small curated pool list", async () => {
    const poolUrl = getCuratedPoolListUrl();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        expect(requestUrl(input)).toBe(poolUrl);
        return jsonResponse({
          success: true,
          list: [
            {
              id: "honest",
              name: "Honest",
              url: { host: "honest-pool.example/daemon", port: "443" },
            },
          ],
        });
      }),
    );
    const nodes = await fetchSmartNodes(HONEST_NODE);
    expect(nodes.map((node) => node.url)).toContain(HONEST_NODE);
  });

  it("uses the next sync source when a pool node returns an oversized block range", async () => {
    const attempt = oversizedAttempt();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = requestUrl(input);
        if (url.startsWith(EVIL_NODE)) return attempt.response;
        if (url.startsWith(HONEST_NODE)) {
          return jsonResponse({
            status: "OK",
            transactions: [rawTx(10)],
          });
        }
        throw new Error(`unexpected fetch ${url}`);
      }),
    );
    const seen: number[] = [];
    await fetchRangeMultiSource({
      start: 10,
      end: 11,
      batchSize: 1,
      sources: [
        {
          label: EVIL_NODE,
          height: 100,
          fetch: (start, end) =>
            fetchVerifiedRange(clientFor(EVIL_NODE), start, end, false, 100),
        },
        {
          label: HONEST_NODE,
          height: 100,
          fetch: (start, end) =>
            fetchVerifiedRange(clientFor(HONEST_NODE), start, end, false, 100),
        },
      ],
      onBatch: (items) => {
        for (const tx of items) seen.push(tx.height);
      },
    });
    expect(seen).toEqual([10]);
    assertStoppedEarly(attempt);
  }, 60_000);
});
