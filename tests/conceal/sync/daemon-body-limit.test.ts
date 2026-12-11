// @vitest-environment node
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { probeNodes } from "@/lib/network/node-probe";
import { fetchSmartNodes } from "@/lib/network/smart-nodes";
import { testNodeUrlReachability } from "@/lib/validation/node-url";
import { buildDaemon as buildAdapterDaemon } from "@/services/conceal/ConcealWalletAdapter";
import { fetchWithBufferedBody } from "@/services/conceal/sync/daemon-fetch";
import { buildDaemon } from "@/services/conceal/sync/runtime";

/**
 * One daemon body must stay far below a mobile WebView heap.
 * Chunked responses omit Content-Length, so the cap is on bytes read.
 */
const MAX_DAEMON_RESPONSE_BYTES = 16 * 1024 * 1024;
const CHUNK_BYTES = 64 * 1024;
/** Body the hostile peer keeps offering past the cap. */
const OFFERED_BYTES = MAX_DAEMON_RESPONSE_BYTES + 8 * 1024 * 1024;
/**
 * Socket buffers can accept a little more than the client retains.
 * Still well under {@link OFFERED_BYTES}, so a full read fails.
 */
const MAX_ACCEPTED_BYTES = MAX_DAEMON_RESPONSE_BYTES + 4 * 1024 * 1024;

process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";

const certs = (() => {
  const dir = mkdtempSync(join(tmpdir(), "daemon-body-limit-"));
  const keyPath = join(dir, "key.pem");
  const certPath = join(dir, "cert.pem");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-keyout",
      keyPath,
      "-out",
      certPath,
      "-days",
      "1",
      "-nodes",
      "-subj",
      "/CN=127.0.0.1",
    ],
    { stdio: "ignore" },
  );
  return { key: readFileSync(keyPath), cert: readFileSync(certPath) };
})();

type BodyServer = {
  origin: string;
  accepted: () => number;
  close: () => Promise<void>;
};

function listen(server: Server): Promise<BodyServer> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address() as AddressInfo;
      resolve({
        origin: `https://127.0.0.1:${address.port}/`,
        accepted: () => acceptedBytes(server),
        close: () =>
          new Promise((done, fail) => {
            server.close((error) => (error ? fail(error) : done()));
          }),
      });
    });
  });
}

const acceptedByServer = new WeakMap<Server, () => number>();

function acceptedBytes(server: Server): number {
  return acceptedByServer.get(server)?.() ?? 0;
}

/** Chunked 200 whose body does not end until the client stops reading. */
async function oversizedDaemon(): Promise<BodyServer> {
  let accepted = 0;
  const chunk = Buffer.alloc(CHUNK_BYTES, 0x61);
  const server = createServer(certs, (request, response) => {
    let stopped = false;
    const stop = () => {
      stopped = true;
    };
    request.on("aborted", stop);
    response.on("close", stop);
    response.writeHead(200, { "content-type": "application/json" });
    const writeMore = () => {
      if (stopped) return;
      while (accepted < OFFERED_BYTES) {
        const ok = response.write(chunk);
        accepted += chunk.length;
        if (!ok) {
          response.once("drain", writeMore);
          return;
        }
      }
      response.end();
    };
    writeMore();
  });
  acceptedByServer.set(server, () => accepted);
  return listen(server);
}

async function heightDaemon(height: number): Promise<BodyServer> {
  const server = createServer(certs, (_request, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ status: "OK", height }));
  });
  acceptedByServer.set(server, () => 0);
  return listen(server);
}

async function settleAccepted(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 100));
}

const servers: BodyServer[] = [];

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.resetModules();
  const open = servers.splice(0);
  await Promise.all(open.map((server) => server.close()));
});

describe("daemon response body cap", () => {
  it("still accepts a normal getheight body", async () => {
    const node = await heightDaemon(4242);
    servers.push(node);
    await expect(testNodeUrlReachability(node.origin)).resolves.toBe(4242);
  });

  it("stops buffering a chunked body once it passes the cap", async () => {
    const node = await oversizedDaemon();
    servers.push(node);
    let rejected = false;
    try {
      await fetchWithBufferedBody(
        globalThis.fetch.bind(globalThis),
        `${node.origin}getheight`,
      );
    } catch {
      rejected = true;
    }
    expect(rejected).toBe(true);
    await settleAccepted();
    expect(node.accepted()).toBeGreaterThan(0);
    expect(node.accepted()).toBeLessThanOrEqual(MAX_ACCEPTED_BYTES);
  });

  it("discards a pool node whose getheight body passes the cap", async () => {
    const node = await oversizedDaemon();
    servers.push(node);
    await expect(testNodeUrlReachability(node.origin)).rejects.toThrow();
    await settleAccepted();
    expect(node.accepted()).toBeGreaterThan(0);
    expect(node.accepted()).toBeLessThanOrEqual(MAX_ACCEPTED_BYTES);
  });

  it("caps one listed peer while a healthy peer still returns its height", async () => {
    const hostile = await oversizedDaemon();
    const healthy = await heightDaemon(77);
    servers.push(hostile, healthy);
    const probes = await probeNodes([hostile.origin, healthy.origin]);
    await settleAccepted();
    const byUrl = new Map(probes.map((probe) => [probe.url, probe]));
    expect(byUrl.get(hostile.origin)?.reachable).toBe(false);
    expect(byUrl.get(healthy.origin)).toMatchObject({
      reachable: true,
      height: 77,
    });
    expect(hostile.accepted()).toBeGreaterThan(0);
    expect(hostile.accepted()).toBeLessThanOrEqual(MAX_ACCEPTED_BYTES);
  });

  it("caps getheight on the wallet daemon client", async () => {
    const node = await oversizedDaemon();
    servers.push(node);
    const daemon = buildDaemon(node.origin);
    await expect(daemon.getHeight()).rejects.toThrow();
    await settleAccepted();
    expect(node.accepted()).toBeGreaterThan(0);
    expect(node.accepted()).toBeLessThanOrEqual(MAX_ACCEPTED_BYTES);
  });

  it("caps getWalletSyncData bodies", async () => {
    const node = await oversizedDaemon();
    servers.push(node);
    const daemon = buildDaemon(node.origin);
    await expect(daemon.getWalletSyncData(1, 4, false)).rejects.toThrow();
    await settleAccepted();
    expect(node.accepted()).toBeGreaterThan(0);
    expect(node.accepted()).toBeLessThanOrEqual(MAX_ACCEPTED_BYTES);
  });

  it("caps mempool bodies read through the adapter daemon client", async () => {
    const node = await oversizedDaemon();
    servers.push(node);
    const daemon = buildAdapterDaemon(node.origin);
    await expect(daemon.getTransactionsPool()).rejects.toThrow();
    await settleAccepted();
    expect(node.accepted()).toBeGreaterThan(0);
    expect(node.accepted()).toBeLessThanOrEqual(MAX_ACCEPTED_BYTES);
  });

  it("caps the curated pool list body", async () => {
    const node = await oversizedDaemon();
    servers.push(node);
    const original = globalThis.fetch;
    vi.stubGlobal("fetch", (_input: RequestInfo | URL, init?: RequestInit) =>
      original(node.origin, init ?? {}),
    );
    await expect(
      fetchSmartNodes("https://explorer.conceal.network/daemon/"),
    ).rejects.toThrow();
    await settleAccepted();
    expect(node.accepted()).toBeGreaterThan(0);
    expect(node.accepted()).toBeLessThanOrEqual(MAX_ACCEPTED_BYTES);
  });

  it("caps getheight for a node the public pool lists during auto-select", async () => {
    const node = await oversizedDaemon();
    servers.push(node);
    const port = new URL(node.origin).port;
    const original = globalThis.fetch;
    vi.stubGlobal("window", { location: { origin: "http://127.0.0.1:5173" } });
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      const href = String(input instanceof Request ? input.url : input);
      if (href.startsWith(node.origin)) return original(href, init);
      if (href.includes("/pool/list")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              success: true,
              list: [
                {
                  id: "listed",
                  name: "listed",
                  url: { host: `127.0.0.1:${port}`, port },
                },
              ],
            }),
            {
              status: 200,
              headers: { "content-type": "application/json" },
            },
          ),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ status: "OK", height: 10 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    });
    vi.resetModules();
    const { refreshAutoNode } = await import("@/lib/network/auto-node");
    await refreshAutoNode();
    await settleAccepted();
    expect(node.accepted()).toBeGreaterThan(0);
    expect(node.accepted()).toBeLessThanOrEqual(MAX_ACCEPTED_BYTES);
  });
});
