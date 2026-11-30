import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  ADDONS,
  addonSoName,
  BARE,
  BARE_KIT,
  isArm64Elf,
  withArm64Abi,
} from "../../native-wrapper/scripts/fdroid-native-pins.mjs";
import {
  fdroidWorkflowProblems,
  trackedPrebuiltProblems,
} from "../../native-wrapper/scripts/fdroid-pre-tag.mjs";
import {
  androidPrebuildDirs,
  fixedPrebuiltDirs,
  stripBarePrebuilts,
} from "../../native-wrapper/scripts/fdroid-strip-bare-prebuilts.mjs";

const root = path.resolve(import.meta.dirname, "../..");

function tempRepo(): string {
  return mkdtempSync(path.join(tmpdir(), "fdroid-strip-"));
}

describe("fdroid strip", () => {
  it("removes bare-kit libs and android prebuilds, and leaves other hosts", () => {
    const repo = tempRepo();
    const so = path.join(
      repo,
      "native-wrapper/node_modules/react-native-bare-kit/android/libs/bare-kit/jni/arm64-v8a/libbare-kit.so",
    );
    const addon = path.join(
      repo,
      "native-wrapper/android/app/src/main/addons/arm64-v8a/libx.so",
    );
    const androidPrebuild = path.join(
      repo,
      "holepunch-sidecar/node_modules/sodium-native/prebuilds/android-arm64/sodium-native.bare",
    );
    const linuxPrebuild = path.join(
      repo,
      "holepunch-sidecar/node_modules/sodium-native/prebuilds/linux-x64/sodium-native.bare",
    );
    const nested = path.join(
      repo,
      "native-wrapper/node_modules/udx-native/node_modules/bare-fs/prebuilds/android-arm/bare-fs.bare",
    );
    for (const file of [so, addon, androidPrebuild, linuxPrebuild, nested]) {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, "elf");
    }

    const first = stripBarePrebuilts(repo);
    expect(existsSync(so)).toBe(false);
    expect(existsSync(addon)).toBe(false);
    expect(existsSync(androidPrebuild)).toBe(false);
    expect(existsSync(nested)).toBe(false);
    expect(existsSync(linuxPrebuild)).toBe(true);
    expect(first.removed).toHaveLength(4);
    expect(first.absent).toContain(fixedPrebuiltDirs(repo)[1]);

    const hosts = androidPrebuildDirs(
      path.join(repo, "holepunch-sidecar/node_modules"),
    );
    expect(hosts).toEqual([]);
    const second = stripBarePrebuilts(repo);
    expect(second.removed).toEqual([]);
  });
});

describe("fdroid pins", () => {
  it("keeps the bare-kit and addon pins used by react-native-bare-kit 0.13.3", () => {
    expect(BARE_KIT.commit).toBe("95f269bb31dba0b87af72a740aafb2190833debc");
    expect(BARE.commit).toBe("252b3782b8a510ade4ccb32598477db20a8d91c8");
    expect(ADDONS.map((addon) => addon.name)).toEqual([
      "sodium-native",
      "udx-native",
      "bare-url",
      "bare-fs",
      "bare-type",
      "bare-path",
      "bare-inspect",
    ]);
    expect(addonSoName("sodium-native", "5.1.0")).toBe(
      "libsodium-native.5.1.0.so",
    );
  });

  it("inserts an arm64 abi filter once", () => {
    const gradle = "android {\n  defaultConfig {\n    minSdk 29\n  }\n}\n";
    const once = withArm64Abi(gradle);
    expect(once).toContain('abiFilters "arm64-v8a"');
    expect(withArm64Abi(once)).toBe(once);
  });

  it("recognises an aarch64 ELF description", () => {
    expect(
      isArm64Elf("ELF 64-bit LSB shared object, ARM aarch64, version 1"),
    ).toBe(true);
    expect(isArm64Elf("ELF 64-bit LSB shared object, x86-64")).toBe(false);
  });
});

describe("fdroid pre-tag", () => {
  it("accepts the workflow and release script in this repo", () => {
    const workflow = readFileSync(
      path.join(root, ".github/workflows/build-signed-apk.yml"),
      "utf8",
    );
    const release = readFileSync(
      path.join(root, "native-wrapper/scripts/build-android-release.mjs"),
      "utf8",
    );
    expect(fdroidWorkflowProblems(workflow, release)).toEqual([]);
    expect(
      trackedPrebuiltProblems([
        "native-wrapper/assets/bare/app.bundle",
        "README.md",
      ]),
    ).toEqual([]);
    expect(trackedPrebuiltProblems(["vendor/libbare-kit.so"])).toEqual([
      "vendor/libbare-kit.so",
    ]);
  });

  it("passes npm run pre:fdroid", () => {
    const output = execFileSync("npm", ["run", "pre:fdroid"], {
      cwd: root,
      encoding: "utf8",
    });
    expect(output).toContain("F-Droid pre-tag check passed.");
  });
});
