/**
 * Pinned Bare Kit and addon sources for the F-Droid native build.
 * @see docs/builds/fdroid-android-natives.md
 */

/** bare-kit tag v2.0.2. react-native-bare-kit 0.13.3 fetches this release. */
export const BARE_KIT = {
  repo: "https://github.com/holepunchto/bare-kit.git",
  tag: "v2.0.2",
  commit: "95f269bb31dba0b87af72a740aafb2190833debc",
}

/** `fetch_package("github:holepunchto/bare@1.28.1")` in that bare-kit commit. */
export const BARE = {
  tag: "v1.28.1",
  commit: "252b3782b8a510ade4ccb32598477db20a8d91c8",
}

/** bare-kit android/build.gradle at v2.0.2. */
export const NDK_VERSION = "28.2.13676358"

export const ANDROID_ABI = "arm64-v8a"
export const BARE_HOST = "android-arm64"

/** Versions locked by bare-kit v2.0.2 package-lock.json, plus bare-make 1.7.2. */
export const TOOL_PINS = {
  bareMake: "1.7.2",
  cmakeRuntime: "4.1.1",
  ninjaRuntime: "1.13.1",
  cmakeBare: "1.7.6",
  cmakeFetch: "1.4.9",
  cmakeNapi: "1.2.2",
  cmakeNpm: "1.1.0",
  /** Last 1.4.x whose js_set_array_elements takes const js_value_t *. */
  bareCompatNapi: "1.4.0",
  /** Last 1.28 headers. 1.32+ changes the same js_set_array_elements const. */
  bareHeaders: "1.28.7",
}

/**
 * Addon packages the packed worklet loads from holepunch-sidecar.
 * Versions match holepunch-sidecar/package-lock.json.
 */
export const ADDONS = [
  { name: "sodium-native", version: "5.1.0" },
  { name: "udx-native", version: "1.20.7" },
  { name: "bare-url", version: "2.4.5" },
  { name: "bare-fs", version: "4.7.4" },
  { name: "bare-type", version: "1.1.0" },
  { name: "bare-path", version: "3.1.1" },
  { name: "bare-inspect", version: "3.1.4" },
]

/** @param {string} name @param {string} version */
export function addonSoName(name, version) {
  return `lib${name}.${version}.so`
}

/**
 * Limit a bare-kit Android library module to arm64-v8a.
 * @param {string} gradle
 */
export function withArm64Abi(gradle) {
  if (gradle.includes(`abiFilters "${ANDROID_ABI}"`)) return gradle
  const needle = "defaultConfig {"
  const index = gradle.indexOf(needle)
  if (index === -1) {
    throw new Error("bare-kit android/build.gradle has no defaultConfig block")
  }
  const insert = `${needle}\n    ndk {\n      abiFilters "${ANDROID_ABI}"\n    }\n`
  return gradle.slice(0, index) + insert + gradle.slice(index + needle.length)
}

/** @param {string} fileOutput */
export function isArm64Elf(fileOutput) {
  return fileOutput.includes("ARM aarch64") || fileOutput.includes("aarch64")
}
