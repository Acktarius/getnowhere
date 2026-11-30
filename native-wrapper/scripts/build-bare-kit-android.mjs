/**
 * Build bare-kit v2.0.2 for arm64-v8a and install the Gradle prefab layout.
 * @see docs/builds/fdroid-android-natives.md
 */
import { execFileSync } from "node:child_process"
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { ANDROID_ABI, BARE, BARE_KIT, isArm64Elf, withArm64Abi } from "./fdroid-native-pins.mjs"
import {
  ensureNativeTools,
  envWithNativeTools,
  requireAndroidHome,
  requireNdk,
  run,
  runOut,
} from "./fdroid-native-tools.mjs"

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..")

function fail(message) {
  console.error(message)
  process.exit(1)
}

function ensureBareKitSource(dest) {
  if (!existsSync(join(dest, ".git"))) {
    mkdirSync(dirname(dest), { recursive: true })
    console.log(`Cloning bare-kit ${BARE_KIT.tag} into ${dest}`)
    run("git", ["clone", "--depth", "1", "--branch", BARE_KIT.tag, BARE_KIT.repo, dest])
  }
  const head = runOut("git", ["rev-parse", "HEAD"], { cwd: dest })
  if (head !== BARE_KIT.commit) {
    fail(
      `bare-kit at ${dest} is ${head}, need ${BARE_KIT.commit}. Remove that directory and retry.`,
    )
  }
  console.log(`bare-kit ${BARE_KIT.tag} ${head}`)
}

/** Confirm the fetched bare checkout is the pinned commit. Its CMakeLists has no version. */
function assertFetchedBare(cloneDir) {
  /** @type {string[]} */
  const lists = []
  walkCmake(cloneDir, lists, 0)
  /** @type {string | null} */
  let matched = null
  for (const file of lists) {
    const text = readFileSync(file, "utf8")
    if (!/project\s*\(\s*bare\s/.test(text)) continue
    matched = file
    const gitDir = findGit(dirname(file))
    if (!gitDir) fail(`Fetched bare at ${file} has no .git checkout to verify.`)
    const head = runOut("git", ["rev-parse", "HEAD"], { cwd: gitDir })
    if (head !== BARE.commit) fail(`Fetched bare ${head} != ${BARE.commit} (${BARE.tag}).`)
    console.log(`bare ${BARE.tag} ${head}`)
    break
  }
  if (!matched) fail(`Could not find fetched bare sources under ${cloneDir}.`)
}

/** @param {string} dir @param {string[]} out @param {number} depth */
function walkCmake(dir, out, depth) {
  if (depth > 12) return
  let names = []
  try {
    names = readdirSync(dir)
  } catch {
    return
  }
  for (const name of names) {
    if (name === "node_modules" || name === ".git") continue
    const path = join(dir, name)
    let isDir = false
    try {
      isDir = statSync(path).isDirectory()
    } catch {
      continue
    }
    if (!isDir) {
      if (name === "CMakeLists.txt") out.push(path)
      continue
    }
    walkCmake(path, out, depth + 1)
  }
}

/** @param {string} start */
function findGit(start) {
  let dir = start
  for (let i = 0; i < 4; i += 1) {
    if (existsSync(join(dir, ".git"))) return dir
    const parent = dirname(dir)
    if (parent === dir) return null
    dir = parent
  }
  return null
}

function installFromAar(aar, dest) {
  const extracted = join(tmpdir(), `bare-kit-aar-${process.pid}`)
  rmSync(extracted, { recursive: true, force: true })
  mkdirSync(extracted, { recursive: true })
  execFileSync(
    "python3",
    [
      "-c",
      "import sys, zipfile; from pathlib import Path; Path(sys.argv[2]).mkdir(parents=True, exist_ok=True); zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])",
      aar,
      extracted,
    ],
    { stdio: "inherit" },
  )

  const soSrc = join(extracted, "jni", ANDROID_ABI, "libbare-kit.so")
  const jarSrc = join(extracted, "classes.jar")
  const manifestSrc = join(extracted, "AndroidManifest.xml")
  if (!existsSync(soSrc) || !existsSync(jarSrc) || !existsSync(manifestSrc)) {
    fail(
      `AAR ${aar} is missing libbare-kit.so, classes.jar, or AndroidManifest.xml for ${ANDROID_ABI}.`,
    )
  }

  rmSync(dest, { recursive: true, force: true })
  const jniDest = join(dest, "jni", ANDROID_ABI)
  mkdirSync(jniDest, { recursive: true })
  cpSync(soSrc, join(jniDest, "libbare-kit.so"))
  cpSync(jarSrc, join(dest, "classes.jar"))
  cpSync(manifestSrc, join(dest, "AndroidManifest.xml"))
  const rTxt = join(extracted, "R.txt")
  if (existsSync(rTxt)) cpSync(rTxt, join(dest, "R.txt"))
  rmSync(extracted, { recursive: true, force: true })

  const described = execFileSync("file", [join(jniDest, "libbare-kit.so")], { encoding: "utf8" })
  if (!isArm64Elf(described)) fail(`libbare-kit.so is not ARM aarch64:\n${described}`)
  console.log(described.trim())
}

function buildBareKit() {
  requireAndroidHome()
  const ndk = requireNdk()
  const tools = ensureNativeTools(repoRoot)
  const env = envWithNativeTools(process.env, tools.binDir, ndk)
  const clone = join(repoRoot, "native-wrapper/.fdroid-src/bare-kit")
  ensureBareKitSource(clone)
  console.log("npm ci in bare-kit (package-lock from the pinned commit)")
  run("npm", ["ci"], { cwd: clone, env })

  const gradlePath = join(clone, "android/build.gradle")
  const gradle = readFileSync(gradlePath, "utf8")
  const patched = withArm64Abi(gradle)
  if (patched !== gradle) writeFileSync(gradlePath, patched)

  console.log(`Gradle :bare-kit:assembleRelease (${ANDROID_ABI})`)
  run("./gradlew", [":bare-kit:assembleRelease", "--no-daemon"], { cwd: clone, env })
  assertFetchedBare(clone)

  const aarDir = join(clone, "android/build/outputs/aar")
  const aars = existsSync(aarDir) ? readdirSync(aarDir).filter((name) => name.endsWith("-release.aar")) : []
  if (aars.length !== 1) fail(`Expected one release AAR in ${aarDir}, found ${aars.join(", ") || "none"}.`)

  const dest = join(
    repoRoot,
    "native-wrapper/node_modules/react-native-bare-kit/android/libs/bare-kit",
  )
  installFromAar(join(aarDir, aars[0]), dest)
  console.log(`Installed bare-kit into ${dest}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  buildBareKit()
}
