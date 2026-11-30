/**
 * Check the tree is ready to tag `*-f-droid`. Does not compile or commit.
 * @see docs/builds/fdroid-android-natives.md
 */
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..")

/**
 * @param {string} workflow
 * @param {string} releaseScript
 */
export function fdroidWorkflowProblems(workflow, releaseScript) {
  /** @type {string[]} */
  const problems = []
  if (!workflow.includes('FDROID_FROM_SOURCE: "1"')) {
    problems.push('build-signed-apk.yml must set FDROID_FROM_SOURCE: "1" on the release step')
  }
  if (!workflow.includes("ndk;28.2.13676358")) {
    problems.push("build-signed-apk.yml must install NDK 28.2.13676358")
  }
  if (!workflow.includes("ANDROID_NDK_LATEST_HOME=$ANDROID_HOME/ndk/28.2.13676358")) {
    problems.push("build-signed-apk.yml must point ANDROID_NDK_LATEST_HOME at NDK 28.2.13676358")
  }
  if (!workflow.includes("npm run mobile:android:release")) {
    problems.push("build-signed-apk.yml must build with npm run mobile:android:release")
  }
  if (!releaseScript.includes('process.env.FDROID_FROM_SOURCE === "1"')) {
    problems.push('build-android-release.mjs must branch on FDROID_FROM_SOURCE === "1"')
  }
  if (!releaseScript.includes("mobile:fdroid:build-natives")) {
    problems.push("build-android-release.mjs must run mobile:fdroid:build-natives in that branch")
  }
  return problems
}

/** @param {string[]} paths */
export function trackedPrebuiltProblems(paths) {
  return paths.filter(
    (file) =>
      file.endsWith("libbare-kit.so") ||
      file.includes("prebuilds/android-") ||
      file.endsWith("libs/bare-kit/classes.jar"),
  )
}

function main() {
  const required = [
    "native-wrapper/scripts/fdroid-native-pins.mjs",
    "native-wrapper/scripts/fdroid-strip-bare-prebuilts.mjs",
    "native-wrapper/scripts/build-bare-kit-android.mjs",
    "native-wrapper/scripts/build-bare-addons-android.mjs",
    "docs/builds/fdroid-android-natives.md",
  ]
  /** @type {string[]} */
  const problems = []
  for (const rel of required) {
    if (!existsSync(join(repoRoot, rel))) problems.push(`missing ${rel}`)
  }

  const workflowPath = join(repoRoot, ".github/workflows/build-signed-apk.yml")
  const releasePath = join(repoRoot, "native-wrapper/scripts/build-android-release.mjs")
  const workflow = existsSync(workflowPath) ? readFileSync(workflowPath, "utf8") : ""
  const releaseScript = existsSync(releasePath) ? readFileSync(releasePath, "utf8") : ""
  if (!workflow) problems.push("missing .github/workflows/build-signed-apk.yml")
  if (!releaseScript) problems.push("missing native-wrapper/scripts/build-android-release.mjs")
  problems.push(...fdroidWorkflowProblems(workflow, releaseScript))

  const listed = execFileSync("git", ["ls-files", "-z"], { cwd: repoRoot, encoding: "utf8" })
    .split("\0")
    .filter(Boolean)
  const tracked = trackedPrebuiltProblems(listed)
  for (const file of tracked) problems.push(`tracked prebuild ${file}`)

  if (problems.length > 0) {
    console.error("F-Droid pre-tag check failed:")
    for (const problem of problems) console.error(`  ${problem}`)
    process.exit(1)
  }

  console.log("F-Droid pre-tag check passed.")
  console.log("Commit these scripts and docs, then tag that commit:")
  console.log("  git tag v<version>-f-droid")
  console.log("The tag workflow compiles Bare Kit and addons. Do not commit the .so files.")
  console.log("fdroiddata splits strip (prebuild) and build-natives (build) around the source scan.")
  console.log("See docs/builds/fdroid-android-natives.md")
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main()
}
