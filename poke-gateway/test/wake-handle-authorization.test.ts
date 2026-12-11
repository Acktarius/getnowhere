/**
 * A chat partner who learns a device poke handle must not replace or delete
 * the Apple push registration. Owner rotation and deletion require ownerSecret.
 * @see docs/features/peer-wake-notification.md
 */

import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import BetterSqlite3 from "better-sqlite3";
import Fastify, { type FastifyInstance } from "fastify";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { buildPokeRegisterBody } from "@/services/poke/pokeGatewayClient";
import {
  encodeCreateSmartBody,
  encodeRegisterSmartBody,
  parseChatSmartBody,
} from "@/services/protocol/SmartMessageProtocolAdapter";
import type {
  ChatInviteHandshake,
  ChatRegisterPayload,
} from "@/types/protocol";
import { closeDb, getHandle, type HandleRow, openDb } from "../src/db.js";
import {
  _resetPokeRateLimitsForTests,
  _resetRegisterRateLimitsForTests,
} from "../src/rateLimit.js";
import { registerRoutes } from "../src/routes.js";

const VICTIM_TOKEN = "victim-apns-token-placeholder";
const ATTACKER_TOKEN = "attacker-apns-token-placeholder";
const ROTATED_TOKEN = "victim-rotated-apns-token-placeholder";
const WRONG_SECRET = "wrong-owner-secret-placeholder";

const apnsCalls = vi.hoisted(() => ({
  items: [] as { path: string; body: string; authority: string }[],
}));

vi.mock("node:http2", () => ({
  connect() {
    return {
      close() {},
      on() {},
      request(headers: Record<string, string>) {
        let onResponse:
          | ((headers: Record<string, unknown>) => void)
          | undefined;
        let onEnd: (() => void) | undefined;
        const req = {
          setTimeout() {},
          setEncoding() {},
          on(event: string, cb: (...args: never[]) => void) {
            if (event === "response") onResponse = cb as typeof onResponse;
            if (event === "end") onEnd = cb as typeof onEnd;
            return req;
          },
          end(payload: string) {
            apnsCalls.items.push({
              path: String(headers[":path"]),
              body: payload,
              authority: String(headers[":authority"]),
            });
            queueMicrotask(() => {
              onResponse?.({ ":status": 200 });
              onEnd?.();
            });
          },
        };
        return req;
      },
    };
  },
}));

type RegisterJson = {
  pokeHandle?: string;
  ownerSecret?: string;
  error?: string;
};

function sampleHandshake(
  overrides: Partial<ChatInviteHandshake> = {},
): ChatInviteHandshake {
  const now = Math.floor(Date.now() / 1000);
  return {
    protocolVersion: 1,
    inviteId: "aabbccdd",
    relationshipId: "bb".repeat(32),
    roomId: "11223344",
    cipherSuite: "CHACHA20_POLY1305_V1",
    senderEphemeralPublicKey: "11".repeat(32),
    kdf: "HKDF_SHA256_V1",
    nonceSeed: "22".repeat(8),
    nonceStrategy: "counter_from_seed",
    salt: "33".repeat(16),
    inviteExpiry: now + 3600,
    roomTtl: now + 86400,
    replayId: "44".repeat(8),
    roomTopic: "general",
    ...overrides,
  };
}

function sampleRegister(
  overrides: Partial<ChatRegisterPayload> = {},
): ChatRegisterPayload {
  return {
    type: "chat.register",
    inviteId: "aabbccdd",
    receiverEphemeralPublicKey: "55".repeat(32),
    replayId: "44".repeat(8),
    ...overrides,
  };
}

/**
 * Same device handle the app puts on chat.create and chat.register.
 * Returns only what a partner can parse back out of those bodies.
 */
function partnerViewOf(pokeHandle: string): {
  fromCreate: string | undefined;
  fromRegister: string | undefined;
  createBody: string;
  registerBody: string;
} {
  const createBody = encodeCreateSmartBody(
    sampleHandshake(),
    undefined,
    undefined,
    pokeHandle,
  );
  const registerBody = encodeRegisterSmartBody(
    sampleRegister({
      inviteId: "eeff0011",
      replayId: "66".repeat(8),
      pokeHandle,
    }),
  );
  const created = parseChatSmartBody(createBody, {
    allowSeenReplay: true,
    allowExpiredInvite: true,
  });
  const registered = parseChatSmartBody(registerBody, {
    allowSeenReplay: true,
  });
  if (created?.action !== "create")
    throw new Error("create body did not parse");
  if (registered?.action !== "register") {
    throw new Error("register body did not parse");
  }
  return {
    fromCreate: created.payload.senderPokeHandle,
    fromRegister: registered.payload.pokeHandle,
    createBody,
    registerBody,
  };
}

function persistedRows(dbPath: string): string {
  const conn = new BetterSqlite3(dbPath);
  try {
    conn.pragma("wal_checkpoint(FULL)");
    const names = conn
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
      )
      .all() as { name: string }[];
    const chunks: string[] = [];
    for (const { name } of names) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) continue;
      chunks.push(
        JSON.stringify(conn.prepare(`SELECT * FROM "${name}"`).all()),
      );
    }
    return chunks.join("\n");
  } finally {
    conn.close();
  }
}

describe("poke registration authorization", () => {
  let app: FastifyInstance;
  let dbPath: string;
  let keyDir: string;

  beforeAll(() => {
    keyDir = mkdtempSync(path.join(tmpdir(), "gnh-apns-test-"));
    const { privateKey } = generateKeyPairSync("ec", {
      namedCurve: "prime256v1",
    });
    const pem = privateKey.export({ type: "pkcs8", format: "pem" });
    const keyPath = path.join(keyDir, "key.pem");
    writeFileSync(keyPath, pem);
    process.env.APNS_TEAM_ID = "TEAMPLACEHOLDER";
    process.env.APNS_KEY_ID = "KEYPLACEHOLDER";
    process.env.APNS_KEY_PATH = keyPath;
    process.env.APNS_BUNDLE_ID = "im.getnowhere.app";
  });

  afterAll(() => {
    rmSync(keyDir, { recursive: true, force: true });
    delete process.env.APNS_TEAM_ID;
    delete process.env.APNS_KEY_ID;
    delete process.env.APNS_KEY_PATH;
    delete process.env.APNS_BUNDLE_ID;
  });

  beforeEach(async () => {
    _resetRegisterRateLimitsForTests();
    _resetPokeRateLimitsForTests();
    apnsCalls.items.length = 0;
    dbPath = path.join(
      mkdtempSync(path.join(tmpdir(), "gnh-poke-db-")),
      "poke.db",
    );
    openDb(dbPath);
    app = Fastify({ logger: false });
    registerRoutes(app);
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
    closeDb();
    rmSync(path.dirname(dbPath), { recursive: true, force: true });
  });

  async function registerToken(
    token: string,
    pokeHandle?: string,
    ownerSecret?: string,
  ) {
    const body: Record<string, string> = buildPokeRegisterBody(
      "apns",
      token,
      pokeHandle ?? null,
    );
    if (ownerSecret !== undefined) body.ownerSecret = ownerSecret;
    const res = await app.inject({
      method: "POST",
      url: "/register",
      payload: body,
    });
    return { statusCode: res.statusCode, json: res.json() as RegisterJson };
  }

  async function removeRegistration(pokeHandle: string, ownerSecret?: string) {
    const payload: Record<string, string> = { pokeHandle };
    if (ownerSecret !== undefined) payload.ownerSecret = ownerSecret;
    const res = await app.inject({
      method: "DELETE",
      url: "/register",
      payload,
    });
    return { statusCode: res.statusCode, body: res.body };
  }

  async function poke(to: string) {
    _resetPokeRateLimitsForTests();
    apnsCalls.items.length = 0;
    const res = await app.inject({
      method: "POST",
      url: "/poke",
      payload: { to },
    });
    return res.statusCode;
  }

  function expectWakeFor(token: string) {
    expect(apnsCalls.items).toHaveLength(1);
    const call = apnsCalls.items[0];
    if (!call) throw new Error("expected one APNs post");
    expect(call.authority).toBe("api.push.apple.com");
    expect(call.path).toBe(`/3/device/${encodeURIComponent(token)}`);
    expect(JSON.parse(call.body)).toEqual({
      aps: {
        alert: { title: "Get NowHere", body: "New message" },
        sound: "default",
      },
    });
  }

  function expectRowUnchanged(before: HandleRow, handle: string) {
    expect(getHandle(handle)).toEqual(before);
  }

  it("refuses a partner who only learned the handle from chat.create to replace the token", async () => {
    const created = await registerToken(VICTIM_TOKEN);
    expect(created.statusCode).toBe(200);
    const pokeHandle = created.json.pokeHandle ?? "";
    const before = getHandle(pokeHandle);
    expect(before?.token).toBe(VICTIM_TOKEN);

    const shared = partnerViewOf(pokeHandle);
    expect(shared.fromCreate).toBe(pokeHandle);
    expect(shared.fromRegister).toBe(pokeHandle);
    expect(shared.createBody).not.toContain(VICTIM_TOKEN);
    expect(shared.registerBody).not.toContain(VICTIM_TOKEN);

    const attack = await registerToken(ATTACKER_TOKEN, shared.fromCreate);
    expect(await poke(shared.fromCreate ?? "")).toBe(202);
    expectWakeFor(VICTIM_TOKEN);
    expectRowUnchanged(before as HandleRow, pokeHandle);
    expect(attack.statusCode).toBeGreaterThanOrEqual(400);
  });

  it("refuses DELETE /register when the caller only knows the shared handle", async () => {
    const created = await registerToken(VICTIM_TOKEN);
    expect(created.statusCode).toBe(200);
    const pokeHandle = created.json.pokeHandle ?? "";
    const shared = partnerViewOf(pokeHandle);
    const before = getHandle(shared.fromRegister ?? "");
    expect(before?.token).toBe(VICTIM_TOKEN);

    const removed = await removeRegistration(shared.fromRegister ?? "");
    expect(await poke(shared.fromRegister ?? "")).toBe(202);
    expectWakeFor(VICTIM_TOKEN);
    expectRowUnchanged(before as HandleRow, pokeHandle);
    expect(removed.statusCode).toBeGreaterThanOrEqual(400);
  });

  it("lets the registering device rotate and delete with ownerSecret, and no other device", async () => {
    const victim = await registerToken(VICTIM_TOKEN);
    const other = await registerToken("other-apns-token-placeholder");
    expect(victim.statusCode).toBe(200);
    expect(other.statusCode).toBe(200);
    const victimHandle = victim.json.pokeHandle ?? "";
    const otherHandle = other.json.pokeHandle ?? "";
    const ownerSecret = victim.json.ownerSecret;
    expect(typeof ownerSecret).toBe("string");
    expect((ownerSecret ?? "").length).toBeGreaterThanOrEqual(22);
    expect(ownerSecret).not.toBe(victimHandle);
    expect(ownerSecret).not.toBe(VICTIM_TOKEN);

    const shared = partnerViewOf(victimHandle);
    expect(shared.createBody).not.toContain(ownerSecret ?? "\0");
    expect(shared.registerBody).not.toContain(ownerSecret ?? "\0");

    const rotated = await registerToken(
      ROTATED_TOKEN,
      victimHandle,
      ownerSecret,
    );
    expect(rotated.statusCode).toBe(200);
    expect(rotated.json.pokeHandle).toBe(victimHandle);
    expect(getHandle(victimHandle)?.token).toBe(ROTATED_TOKEN);
    expect(getHandle(otherHandle)?.token).toBe("other-apns-token-placeholder");

    expect(await poke(victimHandle)).toBe(202);
    expectWakeFor(ROTATED_TOKEN);

    const removed = await removeRegistration(victimHandle, ownerSecret);
    expect(removed.statusCode).toBe(204);
    expect(getHandle(victimHandle)).toBeUndefined();
    expect(getHandle(otherHandle)?.token).toBe("other-apns-token-placeholder");
  });

  it("does not treat one device's ownerSecret as authorization for another handle", async () => {
    const first = await registerToken(VICTIM_TOKEN);
    const second = await registerToken(ATTACKER_TOKEN);
    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    const handleA = first.json.pokeHandle ?? "";
    const handleB = second.json.pokeHandle ?? "";
    const secretA = first.json.ownerSecret;
    expect(typeof secretA).toBe("string");
    const beforeA = getHandle(handleA) as HandleRow;
    const beforeB = getHandle(handleB) as HandleRow;

    const updateB = await registerToken(ROTATED_TOKEN, handleB, secretA);
    expect(updateB.statusCode).toBeGreaterThanOrEqual(400);
    expectRowUnchanged(beforeA, handleA);
    expectRowUnchanged(beforeB, handleB);

    const deleteB = await removeRegistration(handleB, secretA);
    expect(deleteB.statusCode).toBeGreaterThanOrEqual(400);
    expectRowUnchanged(beforeA, handleA);
    expectRowUnchanged(beforeB, handleB);
  });

  it("rejects a wrong ownerSecret without changing either registration", async () => {
    const created = await registerToken(VICTIM_TOKEN);
    expect(created.statusCode).toBe(200);
    const pokeHandle = created.json.pokeHandle ?? "";
    const before = getHandle(pokeHandle) as HandleRow;

    const update = await registerToken(
      ATTACKER_TOKEN,
      pokeHandle,
      WRONG_SECRET,
    );
    expectRowUnchanged(before, pokeHandle);
    expect(update.statusCode).toBeGreaterThanOrEqual(400);

    const removed = await removeRegistration(pokeHandle, WRONG_SECRET);
    expect(removed.statusCode).toBeGreaterThanOrEqual(400);
    expectRowUnchanged(before, pokeHandle);
  });

  it("stores ownerSecret so the database dump does not contain the secret itself", async () => {
    const created = await registerToken(VICTIM_TOKEN);
    expect(created.statusCode).toBe(200);
    const pokeHandle = created.json.pokeHandle ?? "";
    const ownerSecret = created.json.ownerSecret;
    expect(typeof ownerSecret).toBe("string");
    expect((ownerSecret ?? "").length).toBeGreaterThanOrEqual(22);

    const shared = partnerViewOf(pokeHandle);
    expect(shared.createBody.includes(ownerSecret as string)).toBe(false);
    expect(shared.registerBody.includes(ownerSecret as string)).toBe(false);

    const dumped = persistedRows(dbPath);
    expect(dumped).toContain(pokeHandle);
    expect(dumped).not.toContain(ownerSecret as string);
  });

  it("still wakes the registered device when /poke carries only the handle", async () => {
    const created = await registerToken(VICTIM_TOKEN);
    expect(created.statusCode).toBe(200);
    const pokeHandle = created.json.pokeHandle ?? "";
    const shared = partnerViewOf(pokeHandle);
    expect(await poke(shared.fromCreate ?? "")).toBe(202);
    expectWakeFor(VICTIM_TOKEN);
    expect(persistedRows(dbPath)).toContain(pokeHandle);
  });
});
