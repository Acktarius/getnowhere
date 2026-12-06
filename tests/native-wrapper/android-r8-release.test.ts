import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { assertR8Mapping } from "../../native-wrapper/scripts/assert-r8-mapping.mjs";

type BuildPropertiesAndroid = {
  enableMinifyInReleaseBuilds?: boolean;
  enableShrinkResourcesInReleaseBuilds?: boolean;
  extraProguardRules?: string;
};

function buildPropertiesAndroid(): BuildPropertiesAndroid {
  const appJson = JSON.parse(
    readFileSync(resolve(__dirname, "../../native-wrapper/app.json"), "utf8"),
  );
  const entry = appJson.expo.plugins.find(
    (plugin: unknown) =>
      Array.isArray(plugin) && plugin[0] === "expo-build-properties",
  );
  return entry[1].android;
}

function androidDirWithMapping(contents?: string): string {
  const androidDir = mkdtempSync(join(tmpdir(), "gnh-r8-"));
  if (contents !== undefined) {
    const mappingDir = join(androidDir, "app/build/outputs/mapping/release");
    mkdirSync(mappingDir, { recursive: true });
    writeFileSync(join(mappingDir, "mapping.txt"), contents);
  }
  return androidDir;
}

describe("Android R8 release config", () => {
  it("enables minify without resource shrinking", () => {
    const android = buildPropertiesAndroid();
    expect(android.enableMinifyInReleaseBuilds).toBe(true);
    expect(android.enableShrinkResourcesInReleaseBuilds).not.toBe(true);
  });

  it("keeps only the WorkManager worker constructor", () => {
    const rules = buildPropertiesAndroid().extraProguardRules ?? "";
    expect(rules).toContain(
      "-keep class im.getnowhere.app.backgroundsync.BlockchainRemoteSyncWorker",
    );
    expect(rules).toContain(
      "public <init>(android.content.Context, androidx.work.WorkerParameters);",
    );
    expect(rules).not.toMatch(/\.\*\*/);
    expect(rules).not.toMatch(/tink|security\.crypto/i);
  });

  it("only silences the stripped FCM classes, never keeps them", () => {
    const rules = buildPropertiesAndroid().extraProguardRules ?? "";
    const dontwarn = rules
      .split("\n")
      .filter((line) => line.startsWith("-dontwarn "))
      .map((line) => line.slice("-dontwarn ".length));
    expect(dontwarn).toEqual([
      "com.google.android.gms.tasks.OnCompleteListener",
      "com.google.android.gms.tasks.Task",
      "com.google.firebase.messaging.FirebaseMessaging",
      "com.google.firebase.messaging.FirebaseMessagingService",
      "com.google.firebase.messaging.RemoteMessage$Notification",
      "com.google.firebase.messaging.RemoteMessage",
    ]);
    expect(rules).not.toMatch(/-keep\S* class com\.google/);
  });
});

describe("assertR8Mapping", () => {
  it("returns the mapping path when R8 wrote it", () => {
    const androidDir = androidDirWithMapping("a.b -> c:\n");
    expect(assertR8Mapping(androidDir)).toBe(
      join(androidDir, "app/build/outputs/mapping/release/mapping.txt"),
    );
  });

  it("fails when mapping.txt is missing", () => {
    expect(() => assertR8Mapping(androidDirWithMapping())).toThrow(
      /R8 did not run/,
    );
  });

  it("fails when mapping.txt is empty", () => {
    expect(() => assertR8Mapping(androidDirWithMapping(""))).toThrow(
      /R8 did not run/,
    );
  });
});
