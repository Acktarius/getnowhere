/**
 * Delete npm-shipped Bare Kit and Android addon prebuilds before the F-Droid scan.
 * @see docs/builds/fdroid-android-natives.md
 */
import { existsSync, readdirSync, rmSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..")

/** Directories removed whole. Addon prebuilds are discovered separately. */
export function fixedPrebuiltDirs(root) {
  return [
    join(root, "native-wrapper/node_modules/react-native-bare-kit/android/libs"),
    join(root, "native-wrapper/node_modules/react-native-bare-kit/android/src/main/addons"),
    join(root, "native-wrapper/android/app/src/main/addons"),
  ]
}

/**
 * Hoisted `prebuilds/android-*` plus one nested `node_modules` level.
 * @param {string} modulesRoot
 */
export function androidPrebuildDirs(modulesRoot) {
  /** @type {string[]} */
  const found = []
  if (!existsSync(modulesRoot)) return found

  const packages = []
  for (const name of readdirSync(modulesRoot)) {
    if (name === ".bin") continue
    const pkg = join(modulesRoot, name)
    if (name.startsWith("@")) {
      for (const inner of safeReaddir(pkg)) packages.push(join(pkg, inner))
    } else {
      packages.push(pkg)
    }
  }

  for (const pkg of packages) {
    collectAndroidHosts(join(pkg, "prebuilds"), found)
    const nested = join(pkg, "node_modules")
    for (const name of safeReaddir(nested)) {
      if (name === ".bin" || name.startsWith("@")) continue
      collectAndroidHosts(join(nested, name, "prebuilds"), found)
    }
  }
  return found
}

/** @param {string} root */
export function stripBarePrebuilts(root) {
  /** @type {string[]} */
  const removed = []
  /** @type {string[]} */
  const absent = []

  for (const dir of fixedPrebuiltDirs(root)) {
    if (!existsSync(dir)) {
      absent.push(dir)
      console.log(`absent ${dir}`)
      continue
    }
    rmSync(dir, { recursive: true, force: true })
    removed.push(dir)
    console.log(`remove ${dir}`)
  }

  for (const modulesRoot of [
    join(root, "holepunch-sidecar/node_modules"),
    join(root, "native-wrapper/node_modules"),
  ]) {
    if (!existsSync(modulesRoot)) {
      absent.push(modulesRoot)
      console.log(`absent ${modulesRoot}`)
      continue
    }
    const hosts = androidPrebuildDirs(modulesRoot)
    if (hosts.length === 0) console.log(`no android prebuilds under ${modulesRoot}`)
    for (const dir of hosts) {
      rmSync(dir, { recursive: true, force: true })
      removed.push(dir)
      console.log(`remove ${dir}`)
    }
  }

  return { removed, absent }
}

/** @param {string} dir */
function safeReaddir(dir) {
  if (!existsSync(dir)) return []
  return readdirSync(dir)
}

/** @param {string} prebuilds @param {string[]} found */
function collectAndroidHosts(prebuilds, found) {
  if (!existsSync(prebuilds)) return
  for (const host of readdirSync(prebuilds)) {
    if (host.startsWith("android-")) found.push(join(prebuilds, host))
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log("Stripping Bare prebuilds for the F-Droid scan")
  stripBarePrebuilts(repoRoot)
}
