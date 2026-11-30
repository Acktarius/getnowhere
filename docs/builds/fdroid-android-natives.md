# F-Droid Bare natives

Two cases. You only type the commands in the case you are in.

## Case 1: Local build

You do **not** install NDK `28.2.13676358`. You do **not** set `FDROID_FROM_SOURCE`.

Sideload a release APK on your device:

```bash
npm run mobile:android:release:test
```

Unsigned APK only:

```bash
npm run mobile:android:release
```

Both use the Bare Kit and addon `.so` files that npm already installed.

## Case 2: Tag the commit that builds the F-Droid APK

You still do **not** install the NDK or compile natives on your machine. GitHub Actions does that when the tag arrives.

```bash
npm run pre:fdroid
git tag v<version>-f-droid
```

Push that tag when you want the workflow to run. `.github/workflows/build-signed-apk.yml` installs the NDK, compiles Bare Kit and the addons, and signs the APK. The signed APK is the GitHub Release artifact F-Droid can point at.

`pre:fdroid` only checks the repo. It does not compile and it does not commit.

The rest of this file is for the workflow and the fdroiddata recipe, not for a local build.

Hermes (`hermesc`) and Expo / WebView binaries are unchanged. A fdroiddata
`scanignore` for those may stay. Do not `scanignore` the Bare paths below.

## What is compiled

ABI is **arm64-v8a** only (`android-arm64`). That matches
`expo-build-properties` `android.buildArchs` in `native-wrapper/app.json`.

| Piece | Pin |
|---|---|
| `react-native-bare-kit` | 0.13.3. Its git tag downloads bare-kit **v2.0.2** prebuilds. This build compiles that tag instead. |
| bare-kit | tag `v2.0.2`, commit `95f269bb31dba0b87af72a740aafb2190833debc` |
| bare | tag `v1.28.1`, commit `252b3782b8a510ade4ccb32598477db20a8d91c8` |
| NDK | `28.2.13676358` (bare-kit `android/build.gradle`) |
| CMake / Ninja / bare-make | `cmake-runtime` 4.1.1, `ninja-runtime` 1.13.1, `bare-make` 1.7.2 |
| CMake modules | `cmake-bare` 1.7.6, `cmake-fetch` 1.4.9, `cmake-napi` 1.2.2, `cmake-npm` 1.1.0 (bare-kit v2.0.2 lockfile) |
| `bare-compat-napi` | 1.4.0. Linked into `sodium-native` and `udx-native` before configure. `npm ci` does not install it. 1.4.1 changes `js_set_array_elements`. |
| `bare-headers` | 1.28.7. `cmake-bare` would download `@latest`. 1.32+ changes the same function. libjstl `#098664c` passes `const js_value_t **`. |
| JDK | 21 |

Worklet addons, from `holepunch-sidecar/package-lock.json`. Native library
commits are the `fetch_package` lines in each package's `CMakeLists.txt`.

| Package | Version | Native fetch |
|---|---|---|
| `sodium-native` | 5.1.0 | `libsodium#e18eee6`, `libjstl#098664c` |
| `udx-native` | 1.20.7 | `libudx#759bf76`, `libjstl#098664c` |
| `bare-url` | 2.4.5 | `libutf#f0d532e`, `liburl#c00e0d7` |
| `bare-fs` | 4.7.4 | — |
| `bare-type` | 1.1.0 | — |
| `bare-path` | 3.1.1 | — |
| `bare-inspect` | 3.1.4 | — |

`native-wrapper` also installs copies of some of these (for example
`bare-fs` 4.8.0). The packed worklet uses the sidecar copies. The strip step
deletes both trees' `prebuilds/android-*` directories. The build step
recompiles the seven sidecar packages and links those into
`native-wrapper/android/app/src/main/addons/arm64-v8a/`.

Bare Kit lands in the layout Gradle already imports:

```text
native-wrapper/node_modules/react-native-bare-kit/android/libs/bare-kit/
  classes.jar
  AndroidManifest.xml
  jni/arm64-v8a/libbare-kit.so
```

`libc++_shared.so` stays the copy React Native packages. The script does not
install a second one. `libbare-kit.so` is linked with `c++_shared`. Addon
configure sets `ANDROID_STL` to `c++_shared` and `ANDROID_NDK_LATEST_HOME` to
NDK `28.2.13676358`. `cmake-toolchains` reads that variable before
`ANDROID_NDK_HOME`, and the runner image points it at a newer NDK.

Pins live in `native-wrapper/scripts/fdroid-native-pins.mjs`.

## Tag workflow

`.github/workflows/build-signed-apk.yml` runs on tags matching `*-f-droid`
and on manual dispatch. It installs NDK `28.2.13676358` and platform 34, then
runs `npm run mobile:android:release` with `FDROID_FROM_SOURCE=1`.

That flag, only in this workflow, strips the npm prebuilds and runs
`npm run mobile:fdroid:build-natives` after assets are staged and before
`assembleRelease`. There is no F-Droid source scan inside GitHub Actions, so
strip and compile can share one job.

The operator commands for this case are in Case 2 above. `pre:fdroid` checks that the workflow, the release script, and the pin file agree, and that git is not tracking `libbare-kit.so`, `classes.jar`, or `prebuilds/android-*`. Built natives are produced on the builder. Committing them would put vendor binaries back in the tree the scanner sees.

The build needs network to clone the pinned bare-kit commit and to fetch the
pinned bare / libsodium / libudx sources. It does not download a bare-kit
release zip.

Cache directory (gitignored): `native-wrapper/.fdroid-src/`.

## fdroiddata recipe

Run strip in `prebuild`, after anything that copies prebuilds. Run the native
build in `build`, after the scan. `npm run mobile:android:release` would
compile and assemble in one step, so the recipe calls the pieces instead.

`prebuild` (before the scan):

```bash
npm ci
npm ci --prefix native-wrapper
npm ci --prefix holepunch-sidecar
npm run mobile:sync-ui
( cd native-wrapper && npx expo prebuild --platform android --clean )
python3 scripts/fix-for-fdroid.py
node native-wrapper/scripts/prepare-android-assets.mjs
node native-wrapper/scripts/apply-android-version.mjs
npm run mobile:fdroid:strip-prebuilts
```

`build` (after the scan):

```bash
npm run mobile:fdroid:build-natives
cd native-wrapper/android && ./gradlew assembleRelease
```

Builder image: JDK 21, `ANDROID_HOME`, NDK `28.2.13676358`, platform
`android-34` (bare-kit) plus the app platforms Expo already asks for. Node is
whatever the rest of the recipe uses (CI uses Node 24).

`mobile:fdroid:build-natives` strips again, then compiles. The second strip
drops any prebuild that reappeared. The scan itself only sees the first strip.

## Check the tree

After `npm run mobile:fdroid:strip-prebuilts` and before the scan, these are
empty:

```bash
find native-wrapper/node_modules/react-native-bare-kit/android/libs \
  -name 'libbare-kit.so'
find holepunch-sidecar/node_modules native-wrapper/node_modules \
  -path '*/prebuilds/android-*' -type d
find native-wrapper/android/app/src/main/addons -name '*.so'
```

After `npm run mobile:fdroid:build-natives`, `file` reports ARM aarch64:

```bash
file native-wrapper/node_modules/react-native-bare-kit/android/libs/bare-kit/jni/arm64-v8a/libbare-kit.so
find native-wrapper/android/app/src/main/addons/arm64-v8a -name '*.so'
```

There should be one `.so` per addon (`libsodium-native.5.1.0.so`,
`libudx-native.1.20.7.so`, `libbare-url.2.4.5.so`, `libbare-fs.4.7.4.so`,
`libbare-type.1.1.0.so`, `libbare-path.3.1.1.so`, `libbare-inspect.3.1.4.so`)
and no `armeabi-v7a`, `x86`, or `x86_64` directory under `addons/`.
