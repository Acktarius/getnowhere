/** Fail a release build that skipped R8. @see docs/builds/expo-eas-android-build.md */
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * @param {string} androidDir Generated `native-wrapper/android` directory.
 * @returns {string} Path to the non-empty release `mapping.txt`.
 */
export function assertR8Mapping(androidDir) {
  const mappingPath = join(androidDir, "app", "build", "outputs", "mapping", "release", "mapping.txt");
  if (!existsSync(mappingPath) || statSync(mappingPath).size === 0) {
    throw new Error(
      `R8 did not run: ${mappingPath} is missing or empty. ` +
        "Re-run expo prebuild so android/gradle.properties has android.enableMinifyInReleaseBuilds=true.",
    );
  }
  return mappingPath;
}
