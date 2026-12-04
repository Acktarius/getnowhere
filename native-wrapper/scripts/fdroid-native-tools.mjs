/**
 * NDK lookup and pinned cmake / bare-make for the F-Droid native build.
 * @see docs/builds/fdroid-android-natives.md
 */
import { execFileSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { delimiter, join } from "node:path"
import { NDK_VERSION, TOOL_PINS } from "./fdroid-native-pins.mjs"

/**
 * @param {string} bin
 * @param {string[]} args
 * @param {{ cwd?: string, env?: NodeJS.ProcessEnv }} [opts]
 */
export function run(bin, args, opts = {}) {
  execFileSync(bin, args, {
    cwd: opts.cwd,
    env: opts.env ?? process.env,
    stdio: "inherit",
  })
}

/**
 * @param {string} bin
 * @param {string[]} args
 * @param {{ cwd?: string, env?: NodeJS.ProcessEnv }} [opts]
 */
export function runOut(bin, args, opts = {}) {
  return execFileSync(bin, args, {
    cwd: opts.cwd,
    env: opts.env ?? process.env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim()
}

export function requireAndroidHome() {
  const home = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || ""
  if (!home || !existsSync(home)) {
    console.error("Set ANDROID_HOME to the Android SDK.")
    process.exit(1)
  }
  return home
}

export function requireNdk() {
  const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || ""
  const fromEnv = process.env.ANDROID_NDK_HOME || process.env.ANDROID_NDK_ROOT || ""
  const candidate = fromEnv || (sdk ? join(sdk, "ndk", NDK_VERSION) : "")
  const props = candidate ? join(candidate, "source.properties") : ""
  if (!candidate || !existsSync(props)) {
    console.error(
      `Missing NDK ${NDK_VERSION}. Install it with:\n  sdkmanager --install "ndk;${NDK_VERSION}"\nThen set ANDROID_NDK_HOME to $ANDROID_HOME/ndk/${NDK_VERSION}.`,
    )
    process.exit(1)
  }
  const revision = readFileSync(props, "utf8").match(/^Pkg\.Revision\s*=\s*(\S+)/m)
  if (!revision || !revision[1].startsWith(NDK_VERSION)) {
    console.error(`NDK at ${candidate} is ${revision?.[1] ?? "unknown"}; need ${NDK_VERSION}.`)
    process.exit(1)
  }
  return candidate
}

function runtimeBinDir(binDir, packageName, parentName, executable) {
  const hoisted = join(binDir, "..", packageName, "bin")
  const nested = join(binDir, "..", parentName, "node_modules", packageName, "bin")
  for (const dir of [hoisted, nested]) {
    const file = join(dir, executable)
    if (existsSync(file)) {
      // The npm runtime packages ship some binaries without the execute bit.
      chmodSync(file, 0o755)
      return dir
    }
  }
  return null
}

/**
 * @param {NodeJS.ProcessEnv} base
 * @param {string} binDir
 * @param {string} ndk
 */
export function envWithNativeTools(base, binDir, ndk) {
  const cmakeBin = runtimeBinDir(binDir, "cmake-runtime-linux-x64", "cmake-runtime", "cmake")
  const ninjaBin = runtimeBinDir(binDir, "ninja-runtime-linux-x64", "ninja-runtime", "ninja")
  return {
    ...base,
    PATH: [cmakeBin, ninjaBin, binDir, base.PATH ?? ""].filter(Boolean).join(delimiter),
    ANDROID_NDK_HOME: ndk,
    ANDROID_NDK_ROOT: ndk,
    ANDROID_NDK: ndk,
    // cmake-toolchains checks this before ANDROID_NDK_HOME.
    ANDROID_NDK_LATEST_HOME: ndk,
  }
}

/**
 * Cache entries for `bare-make generate --define`.
 * Pins the NDK and links the libc++ already in the APK.
 * @param {string} ndk
 * @see docs/builds/fdroid-android-natives.md
 */
export function androidMakeDefines(ndk) {
  return [`ANDROID_NDK:PATH=${ndk}`, "ANDROID_STL:STRING=c++_shared"]
}

/** Install pinned bare-make, CMake 4.1.1, and Ninja under native-wrapper/.fdroid-src/tools. */
export function ensureNativeTools(repoRoot) {
  const dir = join(repoRoot, "native-wrapper", ".fdroid-src", "tools")
  const binDir = join(dir, "node_modules", ".bin")
  const stampPath = join(dir, "pin.json")
  const stamp = `${JSON.stringify(TOOL_PINS)}\n`
  mkdirSync(dir, { recursive: true })
  const ready =
    existsSync(stampPath) &&
    readFileSync(stampPath, "utf8") === stamp &&
    existsSync(join(binDir, "bare-make")) &&
    existsSync(join(binDir, "cmake"))

  if (!ready) {
    writeFileSync(
      join(dir, "package.json"),
      `${JSON.stringify(
        {
          private: true,
          description: "Pinned tools for the F-Droid Bare native build.",
          dependencies: {
            "bare-make": TOOL_PINS.bareMake,
            "cmake-runtime": TOOL_PINS.cmakeRuntime,
            "ninja-runtime": TOOL_PINS.ninjaRuntime,
            "cmake-bare": TOOL_PINS.cmakeBare,
            "cmake-fetch": TOOL_PINS.cmakeFetch,
            "cmake-napi": TOOL_PINS.cmakeNapi,
            "cmake-npm": TOOL_PINS.cmakeNpm,
            "bare-compat-napi": TOOL_PINS.bareCompatNapi,
          },
        },
        null,
        2,
      )}\n`,
    )
    rmSync(join(dir, "node_modules"), { recursive: true, force: true })
    rmSync(join(dir, "package-lock.json"), { force: true })
    console.log(`Installing pinned native tools in ${dir}`)
    run("npm", ["install"], { cwd: dir })
  }

  const version = runOut(join(binDir, "cmake"), ["--version"], {
    env: envWithNativeTools(process.env, binDir, requireNdk()),
  })
  if (!version.includes(TOOL_PINS.cmakeRuntime)) {
    console.error(`cmake --version did not report ${TOOL_PINS.cmakeRuntime}:\n${version}`)
    process.exit(1)
  }
  writeFileSync(stampPath, stamp)
  return { dir, binDir }
}

/**
 * Point each addon's CMake `node_modules/<tool>` path at the pinned tools tree.
 * @param {string} packageDir
 * @param {string} toolsDir
 */
export function linkCmakeModules(packageDir, toolsDir) {
  const names = ["cmake-bare", "cmake-fetch", "cmake-napi", "cmake-npm"]
  const cmakePath = join(packageDir, "CMakeLists.txt")
  if (existsSync(cmakePath) && readFileSync(cmakePath, "utf8").includes("bare-compat-napi")) {
    names.push("bare-compat-napi")
  }
  const destRoot = join(packageDir, "node_modules")
  mkdirSync(destRoot, { recursive: true })
  for (const name of names) {
    const from = join(toolsDir, "node_modules", name)
    const to = join(destRoot, name)
    if (!existsSync(from)) {
      console.error(`Missing ${from}. Re-run after deleting native-wrapper/.fdroid-src/tools.`)
      process.exit(1)
    }
    rmSync(to, { recursive: true, force: true })
    execFileSync("cp", ["-a", from, to], { stdio: "inherit" })
  }
}

/**
 * cmake-bare downloads bare-headers@latest. Pin that default to the 1.28 headers.
 * @param {string} packageDir
 * @param {string} version
 * @see docs/builds/fdroid-android-natives.md
 */
export function pinBareHeadersDownload(packageDir, version) {
  const cmakePath = join(packageDir, "node_modules/cmake-bare/cmake-bare.cmake")
  if (!existsSync(cmakePath)) {
    console.error(`Missing ${cmakePath}. Link cmake-bare into this addon first.`)
    process.exit(1)
  }
  const text = readFileSync(cmakePath, "utf8")
  const start = text.indexOf("function(download_bare_headers result)")
  if (start === -1) {
    console.error(`${cmakePath} has no download_bare_headers`)
    process.exit(1)
  }
  const next = text.indexOf("\nfunction(", start + 1)
  const end = next === -1 ? text.length : next
  const slice = text.slice(start, end)
  const pin = `set(ARGV_VERSION "${version}")`
  if (slice.includes(pin)) return
  const replaced = slice.replace('set(ARGV_VERSION "latest")', pin)
  if (replaced === slice) {
    console.error(`${cmakePath} download_bare_headers has no "latest" default`)
    process.exit(1)
  }
  writeFileSync(cmakePath, text.slice(0, start) + replaced + text.slice(end))
}
