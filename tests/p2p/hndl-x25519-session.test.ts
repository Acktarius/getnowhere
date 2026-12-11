/**
 * Harvest-now session seal: live frames must not open from recorded X25519 alone.
 * @see docs/security/encryption.md
 */

import { x25519 } from "@noble/curves/ed25519.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { describe, expect, it } from "vitest";
import { ConcealSmartMessageAdapter } from "@/services/conceal/ConcealSmartMessageAdapter";
import {
  decodeLiveFrame,
  encodeLiveFrame,
} from "@/services/p2p/liveFrameCodec";
import {
  importKeyHex,
  P2PEncryptionAdapter,
} from "@/services/p2p/P2PEncryptionAdapter";
import { SessionBootstrapAdapter } from "@/services/p2p/sessionBootstrap";
import {
  deriveInviteSalt,
  deriveRelationshipId,
} from "@/services/protocol/ids";
import { buildChatAad, buildProofAad } from "@/services/protocol/proofAad";
import {
  encodeRegisterSmartBody,
  hydrateCreateHandshake,
  parseChatSmartBody,
} from "@/services/protocol/SmartMessageProtocolAdapter";
import type {
  ChatContentEnvelopeV1,
  ChatInviteHandshake,
  P2PSessionConfig,
} from "@/types/protocol";

const PAYMENT_ID_A = "11".repeat(32);
const PAYMENT_ID_B = "22".repeat(32);

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function sameBytes(a: Uint8Array | undefined, b: Uint8Array): boolean {
  if (!a || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function encodeInfo(info: {
  protocolVersion: number;
  cipherSuite: string;
  relationshipId: string;
  roomId: string;
}): Uint8Array {
  return new TextEncoder().encode(
    `${info.protocolVersion}|${info.cipherSuite}|${info.relationshipId}|${info.roomId}`,
  );
}

type ArchivedChat = {
  handshake: ChatInviteHandshake;
  initiator: P2PSessionConfig;
  responder: P2PSessionConfig;
  /** X25519 scalars standing in for a later break of the recorded public keys. */
  alicePrivate: Uint8Array;
  bobPrivate: Uint8Array;
};

/**
 * Invite, register, derive, through the same adapters the accept path uses.
 * Chain bodies are the smart-message plaintexts Conceal encrypts on send.
 */
async function archiveAcceptedChat(): Promise<ArchivedChat> {
  const alice = await P2PEncryptionAdapter.generateEphemeralKeypair();
  const bob = await P2PEncryptionAdapter.generateEphemeralKeypair();
  const relationshipId = await deriveRelationshipId(PAYMENT_ID_A, PAYMENT_ID_B);

  const composed = await ConcealSmartMessageAdapter.composeInviteMessage({
    contactId: "contact-1",
    senderAlias: "alice",
    relationshipId,
    handshakeOverrides: {
      senderEphemeralPublicKey: alice.publicKeyHex,
    },
  });
  const created = parseChatSmartBody(composed.smartBody);
  if (created?.action !== "create") {
    throw new Error("create body did not parse");
  }
  const handshake = await hydrateCreateHandshake(
    created.payload.handshake,
    relationshipId,
  );
  const salt = await deriveInviteSalt(
    relationshipId,
    handshake.roomId,
    handshake.inviteId,
  );
  if (handshake.salt !== salt) {
    throw new Error("hydrated salt diverged from payment-id derivation");
  }
  if (handshake.senderEphemeralPublicKey !== alice.publicKeyHex) {
    throw new Error("create body dropped the sender X25519 public key");
  }

  const acceptance = {
    type: "chat.register" as const,
    inviteId: handshake.inviteId,
    receiverEphemeralPublicKey: bob.publicKeyHex,
    replayId: handshake.replayId,
    acceptedAt: new Date().toISOString(),
  };
  const registerBody = encodeRegisterSmartBody(acceptance);
  const parsedRegister = parseChatSmartBody(registerBody);
  if (parsedRegister?.action !== "register") {
    throw new Error("register body did not parse");
  }
  if (parsedRegister.payload.receiverEphemeralPublicKey !== bob.publicKeyHex) {
    throw new Error("register body dropped the receiver X25519 public key");
  }
  const recorded: ChatInviteHandshake = {
    ...handshake,
    receiverEphemeralPublicKey:
      parsedRegister.payload.receiverEphemeralPublicKey,
  };

  const initiator = await SessionBootstrapAdapter.deriveSession({
    invite: recorded,
    acceptance: parsedRegister.payload,
    peerRole: "initiator",
    localPrivateKeyRef: alice.privateKeyRef,
  });
  const responder = await SessionBootstrapAdapter.deriveSession({
    invite: recorded,
    acceptance: parsedRegister.payload,
    peerRole: "responder",
    localPrivateKeyRef: bob.privateKeyRef,
  });

  return {
    handshake: recorded,
    initiator,
    responder,
    alicePrivate: hexToBytes(alice.privateKeyHex),
    bobPrivate: hexToBytes(bob.privateKeyHex),
  };
}

/**
 * Session OKM from the two X25519 scalars and the handshake fields carried
 * in the create/register bodies (salt recomputed from the relationship id).
 * No KEM shared secret is mixed in.
 */
function classicalOkm(archived: ArchivedChat): Uint8Array {
  const { handshake, alicePrivate, bobPrivate } = archived;
  const bobPub = hexToBytes(handshake.receiverEphemeralPublicKey ?? "");
  const shared = x25519.getSharedSecret(alicePrivate, bobPub);
  const mirrored = x25519.getSharedSecret(
    bobPrivate,
    hexToBytes(handshake.senderEphemeralPublicKey),
  );
  if (bytesToHex(shared) !== bytesToHex(mirrored)) {
    throw new Error("X25519 shared secrets diverged");
  }
  return hkdf(
    sha256,
    shared,
    hexToBytes(handshake.salt),
    encodeInfo({
      protocolVersion: handshake.protocolVersion,
      cipherSuite: handshake.cipherSuite,
      relationshipId: handshake.relationshipId,
      roomId: handshake.roomId,
    }),
    64,
  );
}

function classicalSessionId(
  okm: Uint8Array,
  handshake: ChatInviteHandshake,
): string {
  return bytesToHex(
    hkdf(
      sha256,
      okm,
      new TextEncoder().encode("gnh-session-id-v1"),
      encodeInfo({
        protocolVersion: handshake.protocolVersion,
        cipherSuite: handshake.cipherSuite,
        relationshipId: handshake.relationshipId,
        roomId: handshake.roomId,
      }),
      16,
    ),
  );
}

async function openArchivedFrame(
  session: P2PSessionConfig,
  classicalRecvKey: Uint8Array,
  sessionId: string,
  frameB64: string,
  aadFor: (session: P2PSessionConfig) => Uint8Array,
): Promise<Uint8Array | null> {
  const decoded = decodeLiveFrame(frameB64);
  if (!decoded) throw new Error("archived live frame did not decode");
  const ref = `rk:classical-${bytesToHex(classicalRecvKey).slice(0, 8)}`;
  importKeyHex(ref, bytesToHex(classicalRecvKey));
  const archivedSession: P2PSessionConfig = {
    ...session,
    sessionId,
    recvKeyRef: ref,
    recvCounter: 0,
  };
  const opened = await P2PEncryptionAdapter.open({
    session: archivedSession,
    counter: decoded.counter,
    ciphertext: decoded.ciphertext,
    aad: aadFor(archivedSession),
  });
  return opened?.plaintext ?? null;
}

describe("classical X25519 session seal", () => {
  it("initiator chat frames stay sealed against an X25519-only archive", async () => {
    const archived = await archiveAcceptedChat();
    const envelope: ChatContentEnvelopeV1 = {
      schemaVersion: 1,
      messageId: "m-live-1",
      clientId: "alice",
      sentAt: "2026-12-11T00:00:00.000Z",
      kind: "text",
      text: "relationship history",
    };
    const plaintext = new TextEncoder().encode(JSON.stringify(envelope));
    const sealed = await P2PEncryptionAdapter.seal({
      session: archived.initiator,
      plaintext,
      aad: buildChatAad(archived.initiator.roomId, archived.initiator),
    });
    const frame = encodeLiveFrame(sealed.counter, sealed.ciphertext);
    const peer = await P2PEncryptionAdapter.open({
      session: archived.responder,
      counter: sealed.counter,
      ciphertext: sealed.ciphertext,
      aad: buildChatAad(archived.responder.roomId, archived.responder),
    });
    expect(sameBytes(peer?.plaintext, plaintext)).toBe(true);

    const okm = classicalOkm(archived);
    const opened = await openArchivedFrame(
      archived.responder,
      okm.slice(0, 32),
      classicalSessionId(okm, archived.handshake),
      frame,
      (session) => buildChatAad(session.roomId, session),
    );
    expect(opened).toBeNull();
  });

  it("responder chat frames stay sealed against an X25519-only archive", async () => {
    const archived = await archiveAcceptedChat();
    const envelope: ChatContentEnvelopeV1 = {
      schemaVersion: 1,
      messageId: "m-live-2",
      clientId: "bob",
      sentAt: "2026-12-11T00:00:01.000Z",
      kind: "text",
      text: "reply kept after the session",
    };
    const plaintext = new TextEncoder().encode(JSON.stringify(envelope));
    const sealed = await P2PEncryptionAdapter.seal({
      session: archived.responder,
      plaintext,
      aad: buildChatAad(archived.responder.roomId, archived.responder),
    });
    const frame = encodeLiveFrame(sealed.counter, sealed.ciphertext);
    const peer = await P2PEncryptionAdapter.open({
      session: archived.initiator,
      counter: sealed.counter,
      ciphertext: sealed.ciphertext,
      aad: buildChatAad(archived.initiator.roomId, archived.initiator),
    });
    expect(sameBytes(peer?.plaintext, plaintext)).toBe(true);

    const okm = classicalOkm(archived);
    const opened = await openArchivedFrame(
      archived.initiator,
      okm.slice(32, 64),
      classicalSessionId(okm, archived.handshake),
      frame,
      (session) => buildChatAad(session.roomId, session),
    );
    expect(opened).toBeNull();
  });

  it("post-connect proof frames stay sealed against an X25519-only archive", async () => {
    const archived = await archiveAcceptedChat();
    const envelope = {
      schemaVersion: 1 as const,
      messageId: `proof-${archived.initiator.roomId}-0`,
      clientId: "system",
      sentAt: "2026-12-11T00:00:02.000Z",
      kind: "proof" as const,
      text: `proof:v1:${archived.initiator.sessionId}`,
    };
    const plaintext = new TextEncoder().encode(JSON.stringify(envelope));
    const sealed = await P2PEncryptionAdapter.seal({
      session: archived.initiator,
      plaintext,
      aad: buildProofAad(archived.initiator.roomId, archived.initiator),
    });
    const frame = encodeLiveFrame(sealed.counter, sealed.ciphertext);
    const peer = await P2PEncryptionAdapter.open({
      session: archived.responder,
      counter: sealed.counter,
      ciphertext: sealed.ciphertext,
      aad: buildProofAad(archived.responder.roomId, archived.responder),
    });
    expect(sameBytes(peer?.plaintext, plaintext)).toBe(true);

    const okm = classicalOkm(archived);
    const sessionId = classicalSessionId(okm, archived.handshake);
    const opened = await openArchivedFrame(
      archived.responder,
      okm.slice(0, 32),
      sessionId,
      frame,
      (session) => buildProofAad(session.roomId, session),
    );
    expect(opened).toBeNull();
  });
});
