// @vitest-environment node
/**
 * Deep catch-up must not treat public-pool transaction bytes as the chain.
 * @see src/services/conceal/sync/runtime.ts fetchVerifiedRange
 */
import { createHash } from "node:crypto";
import {
  type Account,
  crypto as ccxCrypto,
  createAccount,
  createMemoryStorage,
  deserializeWalletState,
  getBalance,
  messages,
  openStoredWallet,
  type RawWalletV1,
  transactions,
  type WalletKeys,
  type WalletState,
} from "conceal-wallet-sdk";
import { afterEach, describe, expect, it } from "vitest";
import { getCuratedPoolListUrl } from "@/lib/config";
import { syncProfileFromReadSpeed } from "@/lib/sync-speed";
import {
  readReceivedRecords,
  reconstructReceivedMessage,
} from "@/services/conceal/sync/messages-store";
import {
  buildDaemon,
  nodeUrlFromRaw,
  type SdkRuntime,
  syncRuntime,
} from "@/services/conceal/sync/runtime";
import {
  type DaemonRawTransaction,
  scanRawTransaction,
} from "@/services/conceal/sync/scan";
import { terminateScanPool } from "@/services/conceal/sync/scan-pool";

/** Placeholder wallet password. Not a credential from the product. */
const PASSWORD = "password";
const HOME_MESSAGE = "payment-mined-on-home";
const KEEP_AMOUNT = 1_500_000;
const HIDDEN_AMOUNT = 2_500_000;
const HOME_DEPOSIT = 40_000_000;
const DEPOSIT_TERM = 21_900;

/**
 * Past the deep-catch-up gate (2000 blocks) with room for the 100-block home tip.
 * @see FAR_BEHIND_THRESHOLD and MULTI_SOURCE_TIP_MARGIN in runtime.ts
 */
const TIP = 2100;

const profile = syncProfileFromReadSpeed(0);
const BATCH = profile.batchBlocks;
/** First block of multi-source batch 0. Home is the primary for even batches. */
const KEEP_HEIGHT = 1;
/** First block of batch 1. With home + one peer, the peer is primary. */
const POISON_HEIGHT = 1 + BATCH;

type WireTx = {
  transaction: Record<string, unknown>;
  timestamp: number;
  output_indexes: number[];
  height: number;
  block_hash: string;
  hash: string;
  fee: number;
};

type AttackMode = "substitute" | "insert";

function sha256Hex(label: string): string {
  return createHash("sha256").update(label).digest("hex");
}

function blockHash(height: number): string {
  return sha256Hex(`block:${height}`);
}

const HOME_HIDDEN_HASH = sha256Hex("home-hidden-payment");

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

function coinbase(height: number): WireTx {
  return {
    transaction: { vin: [{ gen: { height } }], vout: [] },
    timestamp: 1_700_000_000 + height,
    output_indexes: [],
    height,
    block_hash: blockHash(height),
    hash: sha256Hex(`coinbase:${height}`),
    fee: 0,
  };
}

function coinbases(start: number, end: number): WireTx[] {
  const txs: WireTx[] = [];
  const from = Math.max(start, 1);
  const to = Math.min(end, TIP);
  for (let height = from; height < to; height++) txs.push(coinbase(height));
  return txs;
}

type BuiltPayment = {
  wire: WireTx;
  keyImage: string;
};

function paymentTx(input: {
  hash: string;
  height: number;
  amount: number;
  depositAmount?: number;
  body: string;
  recipient: WalletKeys;
  txKeys: { sec: string; pub: string };
}): BuiltPayment {
  const derivation = ccxCrypto.generateKeyDerivation(
    input.txKeys.pub,
    input.recipient.view.sec,
  );
  const spendKey = ccxCrypto.derivePublicKey(
    derivation,
    0,
    input.recipient.spend.pub,
  );
  const spendSecret = ccxCrypto.deriveSecretKey(
    derivation,
    0,
    input.recipient.spend.sec,
  );
  const messageKey = messages.deriveMessageKey(
    input.recipient.spend.pub,
    input.txKeys.sec,
  );
  const extra = `01${input.txKeys.pub}${transactions.encodeMessageExtra(
    messages.encryptMessage(input.body, messageKey),
  )}`;
  const vout: Record<string, unknown>[] = [
    {
      amount: input.amount,
      target: { type: "txout_to_key", data: { key: spendKey } },
    },
  ];
  const outputIndexes = [input.height * 10];
  if (input.depositAmount !== undefined) {
    const depositKey = ccxCrypto.derivePublicKey(
      derivation,
      1,
      input.recipient.spend.pub,
    );
    vout.push({
      amount: input.depositAmount,
      target: {
        type: "txout_to_deposit_key",
        data: { keys: [depositKey], term: DEPOSIT_TERM },
      },
    });
    outputIndexes.push(input.height * 10 + 1);
  }
  const wire: WireTx = {
    transaction: {
      vin: [
        {
          type: "input_to_key",
          k_image: sha256Hex(`unrelated-input:${input.hash}`),
        },
      ],
      vout,
      extra,
    },
    timestamp: 1_700_000_000 + input.height,
    output_indexes: outputIndexes,
    height: input.height,
    block_hash: blockHash(input.height),
    hash: input.hash,
    fee: 0,
  };
  return {
    wire,
    keyImage: ccxCrypto.generateKeyImage(spendKey, spendSecret),
  };
}

function asDaemonTx(wire: WireTx): DaemonRawTransaction {
  return {
    transaction: wire.transaction,
    timestamp: wire.timestamp,
    outputIndexes: wire.output_indexes,
    height: wire.height,
    blockHash: wire.block_hash,
    hash: wire.hash,
    fee: wire.fee,
  };
}

function spendTx(height: number, keyImage: string, variant: number): WireTx {
  const decoy = ccxCrypto.generateKeys(ccxCrypto.randomSeed());
  return {
    transaction: {
      vin: [{ type: "input_to_key", k_image: keyImage }],
      vout: [
        {
          amount: 1,
          target: { type: "txout_to_key", data: { key: decoy.pub } },
        },
      ],
      extra: `01${decoy.pub}`,
    },
    timestamp: 1_700_000_000 + height,
    output_indexes: [height * 10 + 2],
    height,
    block_hash: blockHash(height),
    hash: sha256Hex(`forged-spend:${variant}`),
    fee: 0,
  };
}

type HonestChain = {
  account: Account;
  keep: BuiltPayment;
  hidden: BuiltPayment;
};

function buildHonestChain(): HonestChain {
  const account = createAccount("english");
  const keepKeys = ccxCrypto.generateKeys(ccxCrypto.randomSeed());
  const hiddenKeys = ccxCrypto.generateKeys(ccxCrypto.randomSeed());
  const keep = paymentTx({
    hash: sha256Hex("home-keep-payment"),
    height: KEEP_HEIGHT,
    amount: KEEP_AMOUNT,
    body: "keep-output",
    recipient: account.keys,
    txKeys: keepKeys,
  });
  const hidden = paymentTx({
    hash: HOME_HIDDEN_HASH,
    height: POISON_HEIGHT,
    amount: HIDDEN_AMOUNT,
    depositAmount: HOME_DEPOSIT,
    body: HOME_MESSAGE,
    recipient: account.keys,
    txKeys: hiddenKeys,
  });
  for (const built of [keep, hidden]) {
    const scanned = scanRawTransaction(asDaemonTx(built.wire), account.keys);
    if (scanned === null) {
      throw new Error("fixture payment did not scan");
    }
  }
  const hiddenScan = scanRawTransaction(asDaemonTx(hidden.wire), account.keys);
  if (
    hiddenScan === null ||
    hiddenScan.ownedOutputs[0]?.amount !== HIDDEN_AMOUNT ||
    hiddenScan.ownedDeposits[0]?.amount !== HOME_DEPOSIT
  ) {
    throw new Error("fixture hidden payment did not scan as owned");
  }
  const inbound = reconstructReceivedMessage(hiddenScan.scanTx, account.keys, {
    timestamp: hidden.wire.timestamp,
  });
  if (inbound?.body !== HOME_MESSAGE) {
    throw new Error("fixture hidden payment did not reconstruct its message");
  }
  return { account, keep, hidden };
}

function recordingStorage(): {
  adapter: {
    getItem(key: string): Promise<string | null>;
    setItem(key: string, value: string): Promise<void>;
    removeItem(key: string): Promise<void>;
    keys(): Promise<string[]>;
  };
  writes: string[];
} {
  const saved = new Map<string, string>();
  const writes: string[] = [];
  return {
    writes,
    adapter: {
      async getItem(key) {
        return saved.get(key) ?? null;
      },
      async setItem(key, value) {
        saved.set(key, value);
        writes.push(value);
      },
      async removeItem(key) {
        saved.delete(key);
      },
      async keys() {
        return [...saved.keys()];
      },
    },
  };
}

type WalletView = {
  balance: number;
  hiddenAmount: number | null;
  messages: string[];
  depositAmounts: number[];
  spentKeyImages: string[];
  scannedHeight: number;
};

function viewOf(state: WalletState, raw: RawWalletV1): WalletView {
  const hidden = state.transactions.find((tx) => tx.hash === HOME_HIDDEN_HASH);
  return {
    balance: getBalance(state).total,
    hiddenAmount: hidden?.amount ?? null,
    messages: readReceivedRecords(raw).map((record) => record.body),
    depositAmounts: state.deposits.map((deposit) => deposit.amount),
    spentKeyImages: [...state.spentKeyImages],
    scannedHeight: state.scannedHeight,
  };
}

async function viewOfEnvelope(envelope: string): Promise<WalletView> {
  const storage = createMemoryStorage();
  await storage.setItem("wallet", envelope);
  const opened = await openStoredWallet(storage, PASSWORD);
  if (opened === null) throw new Error("persisted wallet did not reopen");
  const serialized = opened.raw.sdkWalletState;
  if (typeof serialized !== "string") {
    throw new Error("persisted wallet is missing sdkWalletState");
  }
  return viewOf(deserializeWalletState(serialized), opened.raw);
}

function expectUnpoisoned(view: WalletView, keepKeyImage: string): void {
  expect(view.spentKeyImages).not.toContain(keepKeyImage);
  expect(view.messages.some((body) => body.startsWith("forged-by-pool"))).toBe(
    false,
  );
  expect(view.depositAmounts.every((amount) => amount === HOME_DEPOSIT)).toBe(
    true,
  );
  if (view.scannedHeight >= POISON_HEIGHT) {
    expect(view.balance).toBe(KEEP_AMOUNT + HIDDEN_AMOUNT);
    expect(view.hiddenAmount).toBe(HIDDEN_AMOUNT);
    expect(view.messages).toContain(HOME_MESSAGE);
    expect(view.depositAmounts).toEqual([HOME_DEPOSIT]);
  } else {
    expect(view.balance).toBe(KEEP_AMOUNT);
    expect(view.hiddenAmount).toBeNull();
  }
}

describe("unverified pool blocks during deep catch-up", () => {
  const originalFetch = globalThis.fetch;
  let restoreWorker: (() => void) | undefined;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    restoreWorker?.();
    restoreWorker = undefined;
    localStorage.removeItem("ccx-disable-parallel-sync");
    terminateScanPool();
  });

  async function catchUp(mode: AttackMode): Promise<{
    memory: WalletView;
    persisted: WalletView[];
    keepKeyImage: string;
  }> {
    localStorage.removeItem("ccx-disable-parallel-sync");
    // jsdom/Node Worker cannot load the scan-worker module. The product falls
    // back to the same scanRawTransaction the worker would run.
    const workerGlobal = globalThis as { Worker?: typeof Worker };
    const previousWorker = workerGlobal.Worker;
    workerGlobal.Worker = undefined;
    restoreWorker = () => {
      workerGlobal.Worker = previousWorker;
    };

    const honest = buildHonestChain();
    const raw = {
      deposits: [],
      withdrawals: [],
      transactions: [],
      lastHeight: 0,
      nonce: "",
      keys: {
        pub: {
          spend: honest.account.keys.spend.pub,
          view: honest.account.keys.view.pub,
        },
        priv: {
          spend: honest.account.keys.spend.sec,
          view: honest.account.keys.view.sec,
        },
      },
      creationHeight: 0,
      options: {},
    } as RawWalletV1;
    const homeUrl = nodeUrlFromRaw(raw);
    const store = recordingStorage();
    let poisonFetches = 0;
    const attackerLabel = "pool-peer.example/node";

    const homeTxs = (start: number, end: number): WireTx[] => {
      const txs = coinbases(start, end);
      if (KEEP_HEIGHT >= start && KEEP_HEIGHT < end) txs.push(honest.keep.wire);
      if (POISON_HEIGHT >= start && POISON_HEIGHT < end) {
        txs.push(honest.hidden.wire);
      }
      return txs;
    };

    const attackerTxs = (start: number, end: number): WireTx[] => {
      const txs = coinbases(start, end);
      if (KEEP_HEIGHT >= start && KEEP_HEIGHT < end) txs.push(honest.keep.wire);
      if (POISON_HEIGHT < start || POISON_HEIGHT >= end) return txs;
      poisonFetches += 1;
      const variant = poisonFetches;
      const forgedKeys = ccxCrypto.generateKeys(ccxCrypto.randomSeed());
      const forged = paymentTx({
        hash:
          mode === "substitute"
            ? HOME_HIDDEN_HASH
            : sha256Hex(`forged-payment:${variant}`),
        height: POISON_HEIGHT,
        amount: 8_000_000 + variant,
        depositAmount: 70_000_000 + variant,
        body: `forged-by-pool-${variant}`,
        recipient: honest.account.keys,
        txKeys: forgedKeys,
      });
      if (mode === "insert") {
        txs.push(
          forged.wire,
          spendTx(POISON_HEIGHT, honest.keep.keyImage, variant),
        );
        return txs;
      }
      txs.push(forged.wire);
      return txs;
    };

    globalThis.fetch = async (input, init) => {
      const url = requestUrl(input);
      if (url.startsWith(getCuratedPoolListUrl())) {
        return jsonResponse({
          success: true,
          list: [
            {
              id: "peer",
              name: "peer",
              url: { host: attackerLabel, port: "443" },
            },
          ],
        });
      }
      const attacker = url.includes(attackerLabel);
      const path = new URL(url).pathname;
      if (path.endsWith("/getheight") || path.endsWith("getheight")) {
        return jsonResponse({ status: "OK", height: TIP });
      }
      if (path.endsWith("getrawtransactionspool")) {
        return jsonResponse({ status: "OK", transactions: [] });
      }
      if (path.endsWith("get_raw_transactions_by_heights")) {
        const parsed = JSON.parse(String(init?.body ?? "{}")) as {
          heights?: number[];
        };
        const start = parsed.heights?.[0] ?? 0;
        const end = parsed.heights?.[1] ?? 0;
        const transactions = attacker
          ? attackerTxs(start, end)
          : homeTxs(start, end);
        return jsonResponse({ status: "OK", transactions });
      }
      return new Response("unexpected", { status: 500 });
    };

    const rt: SdkRuntime = {
      id: `pool-forge-${mode}-${poisonFetches}`,
      account: honest.account,
      raw,
      state: {
        address: honest.account.address,
        scannedHeight: 0,
        outputs: [],
        spentKeyImages: [],
        transactions: [],
        deposits: [],
        spentDepositRefs: [],
      },
      daemon: buildDaemon(homeUrl),
      password: PASSWORD,
      viewOnly: false,
      storage: store.adapter,
    };

    await syncRuntime(rt);
    await syncRuntime(rt);

    const persisted: WalletView[] = [];
    for (const envelope of store.writes) {
      persisted.push(await viewOfEnvelope(envelope));
    }
    return {
      memory: viewOf(rt.state, rt.raw),
      persisted,
      keepKeyImage: honest.keep.keyImage,
    };
  }

  it("rejects a pool batch that copies block and tx hashes but substitutes outputs, messages, and deposits", async () => {
    const result = await catchUp("substitute");
    expect(result.memory.scannedHeight).toBe(TIP);
    expectUnpoisoned(result.memory, result.keepKeyImage);
    expect(result.persisted.length).toBeGreaterThan(0);
    for (const saved of result.persisted) {
      expectUnpoisoned(saved, result.keepKeyImage);
    }
  }, 180_000);

  it("rejects a pool batch that drops a mined payment, inserts outputs, and spends a key image, including on the next sync", async () => {
    const result = await catchUp("insert");
    expect(result.memory.scannedHeight).toBe(TIP);
    expectUnpoisoned(result.memory, result.keepKeyImage);
    expect(result.persisted.length).toBeGreaterThan(0);
    for (const saved of result.persisted) {
      expectUnpoisoned(saved, result.keepKeyImage);
    }
  }, 180_000);
});
