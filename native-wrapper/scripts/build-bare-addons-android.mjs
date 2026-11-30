/**
 * Build the worklet's Android addons from their CMake sources, then bare-link them.
 * @see docs/builds/fdroid-android-natives.md
 */
import { execFileSync } from "node:child_process"
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import {
  ADDONS,
  ANDROID_ABI,
  BARE_HOST,
  TOOL_PINS,
  addonSoName,
  isArm64Elf,
} from "./fdroid-native-pins.mjs"
import {
  androidMakeDefines,
  ensureNativeTools,
  envWithNativeTools,
  linkCmakeModules,
  pinBareHeadersDownload,
  requireAndroidHome,
  requireNdk,
  run,
} from "./fdroid-native-tools.mjs"

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..")
const wrapperRoot = join(repoRoot, "native-wrapper")

function fail(message) {
  console.error(message)
  process.exit(1)
}

/** @param {string} soPath */
function assertElf(soPath) {
  const described = execFileSync("file", [soPath], { encoding: "utf8" })
  if (!isArm64Elf(described)) fail(`${soPath} is not ARM aarch64:\n${described}`)
  console.log(described.trim())
}

/** @param {string} packageDir */
function removeAndroidPrebuilds(packageDir) {
  const prebuilds = join(packageDir, "prebuilds")
  if (!existsSync(prebuilds)) return
  for (const host of readdirSync(prebuilds)) {
    if (!host.startsWith("android-")) continue
    const dir = join(prebuilds, host)
    rmSync(dir, { recursive: true, force: true })
    console.log(`remove ${dir}`)
  }
}

function buildAddons() {
  requireAndroidHome()
  const ndk = requireNdk()
  const tools = ensureNativeTools(repoRoot)
  const env = envWithNativeTools(process.env, tools.binDir, ndk)
  const bareMake = join(tools.binDir, "bare-make")
  const androidDir = join(wrapperRoot, "android")
  if (!existsSync(androidDir)) {
    fail("Missing native-wrapper/android. Run expo prebuild --platform android first.")
  }

  for (const addon of ADDONS) {
    const packageDir = join(repoRoot, "holepunch-sidecar/node_modules", addon.name)
    const manifest = join(packageDir, "package.json")
    if (!existsSync(manifest)) {
      fail(`Missing ${manifest}. Run npm ci --prefix holepunch-sidecar first.`)
    }
    const pkg = JSON.parse(readFileSync(manifest, "utf8"))
    if (pkg.version !== addon.version) {
      fail(`${addon.name} is ${pkg.version}; lockfile pin is ${addon.version}.`)
    }
    if (!existsSync(join(packageDir, "CMakeLists.txt"))) {
      fail(`${addon.name} has no CMakeLists.txt`)
    }

    console.log(`Building ${addon.name}@${addon.version} for ${BARE_HOST}`)
    removeAndroidPrebuilds(packageDir)
    linkCmakeModules(packageDir, tools.dir)
    pinBareHeadersDownload(packageDir, TOOL_PINS.bareHeaders)
    const buildDir = join(packageDir, "build-fdroid")
    rmSync(buildDir, { recursive: true, force: true })
    const defines = androidMakeDefines(ndk).flatMap((entry) => ["--define", entry])
    run(
      bareMake,
      [
        "generate",
        "--platform",
        "android",
        "--arch",
        "arm64",
        "--source",
        packageDir,
        "--build",
        buildDir,
        ...defines,
      ],
      { cwd: packageDir, env },
    )
    run(bareMake, ["build", "--build", buildDir], { cwd: packageDir, env })
    run(
      bareMake,
      ["install", "--build", buildDir, "--prefix", join(packageDir, "prebuilds")],
      { cwd: packageDir, env },
    )

    const built = join(packageDir, "prebuilds", BARE_HOST, `${addon.name}.bare`)
    if (!existsSync(built)) fail(`bare-make did not install ${built}`)
    assertElf(built)
  }

  console.log("Linking built addons into android/app/src/main/addons")
  run("node", ["scripts/link-bare-addons.mjs"], { cwd: wrapperRoot, env })

  const staged = join(androidDir, "app/src/main/addons", ANDROID_ABI)
  for (const addon of ADDONS) {
    const so = join(staged, addonSoName(addon.name, addon.version))
    if (!existsSync(so)) fail(`bare-link did not stage ${so}`)
    assertElf(so)
  }
  for (const extra of ["armeabi-v7a", "x86", "x86_64"]) {
    const dir = join(androidDir, "app/src/main/addons", extra)
    if (existsSync(dir)) fail(`Refusing to leave ${extra} addon binaries in ${dir}`)
  }
  console.log(`Staged ${ADDONS.length} arm64 addons in ${staged}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  buildAddons()
}
