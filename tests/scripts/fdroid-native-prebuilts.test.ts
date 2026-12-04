import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  statSync,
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
  TOOL_PINS,
  withArm64Abi,
} from "../../native-wrapper/scripts/fdroid-native-pins.mjs";
import {
  androidMakeDefines,
  envWithNativeTools,
  linkCmakeModules,
  pinBareHeadersDownload,
} from "../../native-wrapper/scripts/fdroid-native-tools.mjs";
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
    expect(TOOL_PINS.bareCompatNapi).toBe("1.4.0");
    expect(TOOL_PINS.bareHeaders).toBe("1.28.7");
  });

  it("pins addon configure to NDK 28 and the shared libc++", () => {
    const ndk = "/sdk/ndk/28.2.13676358";
    const env = envWithNativeTools(
      { ANDROID_NDK_LATEST_HOME: "/sdk/ndk/30.0.16248370", PATH: "/usr/bin" },
      "/tools/bin",
      ndk,
    );
    expect(env.ANDROID_NDK_LATEST_HOME).toBe(ndk);
    expect(env.ANDROID_NDK_HOME).toBe(ndk);
    expect(env.ANDROID_NDK_ROOT).toBe(ndk);
    expect(env.ANDROID_NDK).toBe(ndk);
    expect(env.PATH.startsWith(`/tools/bin${path.delimiter}`)).toBe(true);
    expect(androidMakeDefines(ndk)).toEqual([
      `ANDROID_NDK:PATH=${ndk}`,
      "ANDROID_STL:STRING=c++_shared",
    ]);
  });

  it("puts cmake and ninja runtime bins ahead of the npm shim", () => {
    const repo = tempRepo();
    const binDir = path.join(repo, "node_modules", ".bin");
    const cmake = path.join(
      repo,
      "node_modules/cmake-runtime-linux-x64/bin/cmake",
    );
    const ninja = path.join(
      repo,
      "node_modules/ninja-runtime/node_modules/ninja-runtime-linux-x64/bin/ninja",
    );
    mkdirSync(path.dirname(cmake), { recursive: true });
    mkdirSync(path.dirname(ninja), { recursive: true });
    writeFileSync(cmake, "", { mode: 0o644 });
    writeFileSync(ninja, "", { mode: 0o644 });

    const env = envWithNativeTools({ PATH: "/usr/bin" }, binDir, "/sdk/ndk");
    expect(env.PATH.split(path.delimiter).slice(0, 3)).toEqual([
      path.dirname(cmake),
      path.dirname(ninja),
      binDir,
    ]);
    expect(statSync(cmake).mode & 0o111).not.toBe(0);
    expect(statSync(ninja).mode & 0o111).not.toBe(0);
  });

  it("links bare-compat-napi only when the addon cmake resolves it", () => {
    const repo = tempRepo();
    const tools = path.join(repo, "tools");
    for (const name of [
      "cmake-bare",
      "cmake-fetch",
      "cmake-napi",
      "cmake-npm",
      "bare-compat-napi",
    ]) {
      const include = path.join(tools, "node_modules", name, "include");
      mkdirSync(include, { recursive: true });
      writeFileSync(
        path.join(
          include,
          name === "bare-compat-napi" ? "bare.h" : "marker.txt",
        ),
        "ok",
      );
    }

    const sodium = path.join(repo, "sodium-native");
    mkdirSync(sodium);
    writeFileSync(
      path.join(sodium, "CMakeLists.txt"),
      "resolve_node_module(bare-compat-napi compat)\n",
    );
    linkCmakeModules(sodium, tools);
    expect(
      existsSync(
        path.join(sodium, "node_modules/bare-compat-napi/include/bare.h"),
      ),
    ).toBe(true);

    const bareUrl = path.join(repo, "bare-url");
    mkdirSync(bareUrl);
    writeFileSync(
      path.join(bareUrl, "CMakeLists.txt"),
      "find_package(cmake-bare REQUIRED PATHS node_modules/cmake-bare)\n",
    );
    linkCmakeModules(bareUrl, tools);
    expect(existsSync(path.join(bareUrl, "node_modules/cmake-bare"))).toBe(
      true,
    );
    expect(
      existsSync(path.join(bareUrl, "node_modules/bare-compat-napi")),
    ).toBe(false);
  });

  it("pins only the bare-headers download inside cmake-bare", () => {
    const repo = tempRepo();
    const cmakeDir = path.join(repo, "addon/node_modules/cmake-bare");
    mkdirSync(cmakeDir, { recursive: true });
    const cmake = [
      "function(download_bare result)",
      '  set(ARGV_VERSION "latest")',
      "endfunction()",
      "function(download_bare_headers result)",
      '  set(ARGV_VERSION "latest")',
      "endfunction()",
      "",
    ].join("\n");
    const cmakePath = path.join(cmakeDir, "cmake-bare.cmake");
    writeFileSync(cmakePath, cmake);
    pinBareHeadersDownload(path.join(repo, "addon"), "1.28.7");
    const patched = readFileSync(cmakePath, "utf8");
    expect(patched).toContain(
      'function(download_bare result)\n  set(ARGV_VERSION "latest")',
    );
    expect(patched).toContain(
      'function(download_bare_headers result)\n  set(ARGV_VERSION "1.28.7")',
    );
    pinBareHeadersDownload(path.join(repo, "addon"), "1.28.7");
    expect(readFileSync(cmakePath, "utf8")).toBe(patched);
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
