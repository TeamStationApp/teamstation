# The phone apps

`src/app` has been a React Native application since it was written — views, text,
`StyleSheet`, Reanimated, Gesture Handler, a theme with no hex code in any
screen — and `react-native-web` is what renders it in a browser. These are the
same sources, rendered by iOS and Android instead.

There is no second app. There is one app, and a handful of files that exist
twice because a browser and a handset genuinely disagree.

## Running it

From the **repository root**, which is where the package is and therefore
where React Native takes its project root from: `ios/`, `android/`,
`index.js`, `metro.config.js` and `babel.config.js` all sit beside it, and the
sources they build are under `src/`.

```sh
npm install                # once
(cd ios && pod install)    # once, and after any native dependency changes
npm run metro              # leave running

npm run ios                # or: open ios/TeamStation.xcworkspace
npm run android
```

The first Android build fetches an SDK level and build-tools of its own —
React Native 0.87 compiles against 37 — so it takes a while and needs the
network, and then does not again.

`pod install` wants a UTF-8 locale. CocoaPods under Homebrew's Ruby throws
`Unicode Normalization not appropriate for ASCII-8BIT` without one:

```sh
(cd ios && LANG=en_US.UTF-8 pod install)
```

It talks to **production** by default — `PRIMARY_HOST` from
`src/common/primaryUrl.ts`, the same name the server builds its own links
from — so there is nothing else to start. Point it somewhere else for a day's
work against a local server:

```sh
TS_API_BASE_URL=http://192.168.1.20:9100/api/v1 npx react-native start --reset-cache
TS_API_BASE_URL=http://192.168.1.20:9100/api/v1 npm run ios
```

`--reset-cache` is not optional. Babel inlines the value and Metro caches the
transform, so changing it between runs silently keeps the old one baked in.

A LAN address, not the loopback: on a simulator `127.0.0.1` is the Mac, and on
a handset it is the handset. `app/native/config.ts` refuses a loopback rather
than building an app that can only talk to the machine that made it.

The sign-in screen offers an
e-mail code first; the password is behind *Use a password instead*.

## The rule: `foo.tsx` is the web, `foo.native.tsx` is the phone

`build.mjs`'s `resolveExtensions` contains no `.native.*`, so **the web bundle
cannot pick one up**; Metro prefers `.native.tsx`. That is the structural
guarantee, and it is worth being precise about what it does and does not say:
the shared files *are* edited — a `GlassView` in place of a glass style, a
`collapsable` on a card, a field that names its own return key — but every one
of those changes lands on **both** ends. Nothing is done to a shared file for
one platform's benefit alone; where the two genuinely disagree, that is what a
sibling is for. What exists twice:

| | |
|---|---|
| `navigation/useAddressBar` | `window.history` there; a history array and Android's Back here |
| `theme/fonts` | a CSS font stack there; one family name here |
| `assets/index` | a data URL there; a Metro asset here |
| `components/TsMark` | inline `<svg>` there; `react-native-svg` here |
| `components/Gradient` | a CSS gradient there; two SVG stops here |
| `components/GlassView` | `backdrop-filter` there; `UIGlassEffect` here |
| `components/useHandoff` | `getBoundingClientRect` there; `measure` on the animation thread here |
| `platform/clipboard`, `sessionStore`, `safeArea`, `nativeDriver` | what a browser gets for free |
| `player/VideoView`, `attachHls`, `engine` | a `<video>` and `hls.js` there; `react-native-video` here |
| `player/useKeyboardShortcuts` | arrow keys there; nothing to bind here |
| `screens/GameWatchLayout` | the one forked **region**, below |
| `field/FieldCanvas` | a `<canvas>` and WebGL2 there; expo-gl's `GLView` here, below |
| `scoring/OutcomePicker`, `scoring/MoreMenu` | the web's drop menus; here `DropMenuView` over `dropMenu.ts`: tap opens above the button, drag up and release chooses, with hover and submenus |
| `chat/keyStore` | the chat key record in IndexedDB `ts-chat`, sealed under a non-extractable AES-GCM `CryptoKey`, there; one Keychain / Keystore item through `react-native-keychain` (`AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY`) here. Both keep `chat/keyRecord.ts`'s JSON |
| `chat/thisDevice` | the user agent's browser and system there; "iPhone", "iPad" or the Android maker and model here |
| `chat/chatFiles` | attachments: an `<input type="file">`, and opened bytes shown, played and saved through a `Blob` URL there; `react-native-image-picker` (photo library), `@react-native-documents/picker` (any file) and `react-native-blob-util` (reading, the cache file a picture or video is shown from, the share sheet) here. They share `chatFileTypes.ts` |
| `chat/ChatVideo` | an opened video in a `<video>` on its Blob URL there; `react-native-video` on its cache file here (`chatVideoProps.ts`) |

**A native sibling may not import from its own web twin.** Metro resolves
`./foo` inside `foo.native.tsx` back to `foo.native.tsx`, and the binding is
`undefined` at run time — silently. Anything two siblings share goes in a third
module that is neither of them: `videoViewProps.ts`, `gradientProps.ts`,
`keyboardShortcuts.ts`, `handoff.ts`, `insets.ts`, `resumeAfterRecovery.ts`,
`gameWatchLayoutProps.ts`.

`tsconfig.native.json` catches that, and much else. It resolves the way Metro
does — `moduleSuffixes: [".native", ""]` — and its library has **no `dom`**, so
a stray `window` or `getBoundingClientRect` is a compile error rather than a
crash on a device. Run all three:

```sh
npm run typecheck          # the page, and the server
npm run typecheck.native   # the app
```

## The scoring field: expo-gl without Expo

The scoring field is three.js through `@react-three/fiber`, and on a phone
Fiber draws through **expo-gl**, which needs **expo-modules-core**. Those two
are the only Expo packages installed; there is no `expo` package and no other
`expo-*`. Never a WebView.

### Versions, and why these

| | |
|---|---|
| `expo-gl` | **58.0.1** |
| `expo-modules-core` | **58.0.4** |
| `expo-modules-autolinking` | **58.0.3** (the Podfile and Gradle tooling, not app code) |
| `expo-modules-jsi` | **58.0.3**, pinned by an override |

React Native 0.87 falls between two Expo SDKs. SDK 57 (targets 0.86) was
tried first and **does not build** against 0.87:

- Android: its Gradle plugins compile with Kotlin 2.1.20, and 0.87's
  Gradle 9.4.1 ships a Kotlin 2.3 standard library that compiler cannot read.
- iOS: `ExpoModulesCore` precompiles React from 0.87's prebuilt
  `React.framework` and fails on `-Werror=non-modular-include-in-framework-module`.

SDK 58 (targets 0.88) carries the 0.87 fixes by name in its changelogs: the
Gradle plugins on Kotlin 2.2.21 and AGP 9.2.1 (0.87's), headers resolved from
0.87's self-contained XCFrameworks, and Expo module views receiving props on
0.87. Each version is the newest one at least seven days old when it was
chosen (the machine's `min-release-age`); `expo-modules-core` 58.0.4 asks for
`expo-modules-jsi ~58.0.3`, which would otherwise resolve to a newer release.

`overrides` also lets `expo-modules-core` accept the app's
`react-native-worklets` 0.12: its optional peer range stops at 0.10. The
worklets integration is not used by expo-gl.

`ios/Podfile` sets **iOS 18.0**, the floor of the TS Director and TS Cameraman
Swift packages in `mobile/apps/common` that the phone's streaming code shares.
`ExpoModulesCore` and `expo-gl` declare 16.4; React Native's own floor is 15.1.
The project's deployment target moved with it.

### What stands in for the `expo` package

Installing `expo` would bring its CLI, `expo-asset`, `expo-file-system`,
`expo-font`, `expo-constants` and `expo-keep-awake`, and autolinking would
link every one of them into both apps. What this app needs from it is small,
and lives in `src/app/native/expoStandIn/`, installed as `expo` by a `file:`
dependency (so `npm ci` on the server installs it too):

- **The peer.** `expo-gl` names `expo` as a peer, and imports its
  `expo-modules-core` API from it. `index.js` re-exports that API.
- **`bin/autolinking`**, the one line Expo's Podfile and Gradle tooling run.
- **`assets.js`**, which `metro.config.js` resolves `expo-asset` and
  `expo-file-system` to. Fiber's native entry imports both, to load textures
  and files by URL. The field computes every surface and loads nothing by URL
  except a team's logo, so on a phone **the dugouts show no logo**; the load
  fails and `useTeamLogo` already treats that as no logo.

And the three pieces of native glue the `expo` package would otherwise own:

| | |
|---|---|
| `ios/Podfile` | `use_expo_modules!`, defined in place from `expo-modules-autolinking` (what `expo/scripts/autolinking.rb` does) |
| `ios/TeamStation/TSExpoModules.mm` | installs the Expo modules into each JavaScript runtime, as `EXReactNativeFactory` does — a category on `RCTReactNativeFactory`, which overrides nothing |
| `android/settings.gradle`, `build.gradle`, `app/build.gradle` | the `expo-autolinking-settings` plugin and `useExpoModules()`, `expo-root-project`, and `expo-autolinking` applied to the app |
| `android/.../ExpoModulesPackage.kt` | the `expo` package's `ExpoModulesPackage`, over the list `expo-autolinking` generates, added in `MainApplication` |

When bumping Expo, take one SDK line for all four packages and diff those
files against the same version of the `expo` package; they are copies.

### What the phone's field does differently

- **No shadow maps.** With `shadows` on, expo-gl on the Pixel 10 drew frames
  with the field missing or speckled whenever players moved. The players'
  blob shadows (`PlayerShadows`) still draw.
- **A new Canvas when the size changes.** expo-gl sizes its drawing buffer
  once, so a rotated phone drew the old frame stretched and torn.
- **Its own touch bridge** (`field/fieldTouches.ts`). Fiber's native Canvas
  sends the press from `onPanResponderStart`, and on the iPhone no press ever
  reached the scene. The bridge sends the same DOM pointer events from the
  responder grant, so the raycast hit-testing is the web's own.
- **Nameplates are views over the canvas** (`field/NativeNameplates.tsx`), as
  the browser's are HTML over its canvas, from the same `onNameplates` report.
  What a plate says is rendered by React when it changes; where it is moves
  each frame on the UI thread through a Reanimated shared value, so a moving
  player re-renders nothing.
- **The browser's resolution cap** (`fieldResolution.ts`, 1.25 on a phone).
  expo-gl always draws at the screen's full ratio, so the Canvas is laid out
  smaller and stretched over the field, and `FieldRenderScale` holds the
  scene at the field's own size so framing and hit-testing match the web.
  The scene's props come through a relay (`fieldPropsRelay.ts`) so the
  Canvas element never changes: Fiber reconfigures, and resizes, on every
  render of it.
- **The scoreboard texture is drawn when its words change**, not when the
  scoring screen hands over a new object with the same words: redrawing the
  1024×512 bulbs cost about 120 ms a render on the Pixel.
- **One trajectory angle a frame.** The drag reports every touch move and
  each report re-renders the scoring screen; `frameThrottle.ts` hands on the
  latest once a frame (on both ends).
- **The menu button is filled**, not glass: iOS 26's glass cannot see into
  the GL field and drew it empty.
- three's CommonJS build calls Node's `process.emitWarning`, so
  `metro.config.js` resolves `three` to its ES module, and `babel.config.js`
  adds the class static block transform three's classes need.

`tsconfig.native.json` includes `field/fiberNativeEvents.d.ts`, which declares
the DOM pointer members `FieldScene` reads, as Fiber's native events carry
them.

### Testing it on a phone against this Mac

A **Release** build embeds the bundle, so it needs no Metro; set
`TS_API_BASE_URL` on the build and Babel inlines it. Android's release
variant refuses cleartext HTTP, so a local run needs a variant that allows it
(a `localRelease` copied from `release` with
`manifestPlaceholders.usesCleartextTraffic = "true"`, not committed).

The URL is part of the bundle, so a build for a new URL has to make a new
bundle. Xcode's bundle phase always does, with `--reset-cache`. Gradle's
bundle task skips work it calls up to date, and the environment is not
something it compares, so `app/build.gradle` declares `TS_API_BASE_URL` as an
input of every bundle task: a changed value rebuilds the bundle, and the same
value leaves it alone. Build, install, then read the URL out of what is on
the phone rather than trusting the build:

```sh
cd android
TS_API_BASE_URL=http://<lan-ip>:9120/api/v1 ./gradlew assembleLocalRelease --console=plain \
  | grep createBundle        # no UP-TO-DATE after a URL change
adb install -r app/build/outputs/apk/localRelease/app-localRelease.apk
adb pull "$(adb shell pm path app.teamstation.app | sed -n 's/^package://p' | head -1)" installed.apk
unzip -p installed.apk assets/index.android.bundle | grep -ao 'http://[0-9.]*:[0-9]*/api/v1' | sort -u
```

On iOS the same check is
`grep -ao 'http://[0-9.]*:[0-9]*/api/v1' build-device/Build/Products/Release-iphoneos/TeamStation.app/main.jsbundle`.

WDA on the iPhone can report the phone as landscape while it is upright; a
point tap then lands at the transposed position. Tap by text wherever you
can.

## The chat crypto core

Chat's crypto is one Rust crate, `crates/chat-crypto` (RustCrypto and dalek
primitives plus chat's own constructions), with one entry point,
`chat_crypto_call(op, input)`, over the byte layout in
`src/common/chatCrypto/coreCall.ts`. The phones link it as a static library
and reach it through `NativeChatCrypto`, a pure C++ TurboModule
(`native/chatCrypto/`, spec `src/app/chat/NativeChatCrypto.ts`, generated
into the app's `TeamStationWalkUpMusicSpec` codegen library). The web loads
the same crate as WebAssembly, and Node as a Node-API addon.

- **Toolchain**: `rustup` (https://rustup.rs). The crate's
  `rust-toolchain.toml` pins the version and brings the iOS, Android and
  WebAssembly targets on first use. Android also needs
  `cargo install cargo-ndk`.
- **iOS**: the TeamStation target's "Build chat crypto" phase runs
  `scripts/chatCryptoNative.sh ios`. It builds every architecture in `ARCHS`
  and joins them into `ios/build/chatCrypto/<platform>/libchat_crypto.a`,
  which the target links (`-lchat_crypto`). `ChatCryptoProvider.mm` hands the
  module to React Native through `codegenConfig.ios.modulesProvider`, so a
  change to the spec needs `pod install`.
- **Android**: `buildChatCryptoRust` (`android/app/build.gradle`) runs
  `scripts/chatCryptoNative.sh android <abis>` for `reactNativeArchitectures`
  before CMake. The app's own `src/main/jni/CMakeLists.txt` and `OnLoad.cpp`
  (React Native's defaults plus the module) link the library into
  `libappmodules.so`. After a change to the spec, `rm -rf android/app/.cxx`.

No JavaScript implementation stands behind it: when the module is missing,
`core.native.ts` throws `ChatCryptoUnavailable('noNativeModule')` and every
chat screen shows "Chat is not available in this build" (`ChatCoreGate`).
Randomness comes from the core too, so the app has no
`react-native-get-random-values`, and no `@noble` or
`react-native-quick-crypto` either.

### The bench build

`/dev/chat-bench` (`src/app/dev/ChatBenchScreen.tsx`) first runs every frozen
vector (`chatCrypto/frozenVectors.json`, through `vectors.ts`) through
the phone's core and shows `vectors ok`. Then it times the core: 20 MiB
sealed and opened, and 1,000 HPKE wraps. The route
exists only in a build made with `TS_CHAT_BENCH=1`
(`src/app/dev/chatBench.native.ts`; the web twin is always off). It is drawn
before the session check and needs no server, so build it with no
`TS_API_BASE_URL`:

```sh
cd ios
TS_CHAT_BENCH=1 xcodebuild -workspace TeamStation.xcworkspace -scheme TeamStation \
  -configuration Release -sdk iphonesimulator -destination 'id=<udid>' -derivedDataPath build-sim
xcrun simctl install <udid> build-sim/Build/Products/Release-iphonesimulator/TeamStation.app
(cd ../android && TS_CHAT_BENCH=1 ./gradlew assembleRelease)
```

then run the end-to-end spec `messaging/phone-chat/crypto-bench`
(`e2e/tests/messaging/phone-chat/crypto-bench.e2e.ts`) from the end-to-end
runner with that build as the app; with any other build it blocks, naming
the bench build it needs. It fails under 100 MB/s.
Compare with `node scripts/chatCryptoBench.mjs`. Like `TS_API_BASE_URL`, the
variable is an input of Gradle's bundle task, and `metro.config.js` keys
Metro's cache on both, so a transform made for the bench is never reused by
another build.

## The Auto-Scheduler's engine (C++ over HiGHS)

The Auto-Scheduler builds every schedule exactly with its C++ engine
(`native/scheduler`), which solves its models with HiGHS. The phones carry it
compiled in, as a pure C++ TurboModule, `NativeScheduler`
(`native/scheduler/phone/`, spec `src/app/scheduling/NativeScheduler.ts`):
`build(request, onProgress)` runs one build on a thread of its own, with an
8 MB stack and a high priority (`QOS_CLASS_USER_INITIATED` on iOS, nice -8 on
Android), and answers `{ promise, cancel, decide }`. The web runs the same
engine as our own WebAssembly in a worker, loaded only when a schedule is
built, and Node uses the engine's addon (`scripts/schedulerBuild.mjs node`).
`src/common/scheduler/engine.native.ts`, `engine.web.ts` and `engine.ts` wrap
each.

- **Source**: `native/highs/highs-source.json` pins HiGHS (version, commit,
  archive URL and sha256), a CMake release for the Mac and for Linux x64,
  and, for the web, Emscripten. `scripts/highsSource.mjs` fetches and checks
  HiGHS into `native/highs/vendor/` (git-ignored), and fetches this host's
  CMake only when the host has none on `PATH`, as Mason's NoMac hosts and the
  Linux droplets that build the server and the web do not.
- **iOS**: the TeamStation target's "Build the scheduler" phase runs
  `scripts/highsNative.sh ios`, which builds HiGHS and the engine for every
  architecture in `ARCHS` and joins them into
  `ios/build/highs/<platform>/libhighs.a`, `libhighs_extras.a` and
  `libscheduler_core.a`; the target links all three and compiles
  `NativeScheduler.cpp`. `SchedulerProvider.mm` hands the module to React
  Native through `codegenConfig.ios.modulesProvider`, so a change to the spec
  needs `pod install`.
- **Android**: Gradle's `fetchHighsSource` runs `scripts/highsSource.mjs`
  before CMake, and `src/main/jni/CMakeLists.txt` builds the pinned HiGHS with
  `add_subdirectory` and links it, with the engine's sources and
  `NativeScheduler.cpp`, into `libappmodules.so`. `OnLoad.cpp` returns the
  module by name.
- **Check the engine on the Mac**: `node scripts/highsNativeSmoke.mjs` builds
  the engine's sources against the pinned HiGHS as the module does, builds the
  synthetic packed league with it and with the Node addon, and fails if their
  counts differ.

An app built without the module answers every build with the `noSolver`
failure: the device cannot run the scheduler, and nothing is built.

## Walk-up music: the app's own TurboModule

`WalkUpMusic` is the one native module the app writes itself. Its spec is
`src/app/walkup/NativeWalkUpMusic.ts`, which `codegenConfig` in
`package.json` names `TeamStationWalkUpMusicSpec`; the screens use it through
`walkUpMusic.native.ts`, which is one call to the shared `makeWalkUpMusic.ts`.

- **iOS** (`ios/TeamStation/WalkUpMusic/`): `RCTWalkUpMusic.mm` over
  `WalkUpMusic.swift` (MusicKit) and `SystemVolume.swift` (the fades).
  `codegenConfig.ios.modulesProvider` maps the name to the class, so a new
  spec needs `pod install`. Catalog search and playback need the **MusicKit
  App Service** enabled on the `app.teamstation.app` App ID, and playback an
  Apple Music subscription on the phone; without them a search fails with
  Apple's own words, which the picker shows. The library search is only
  asked with media-library access: MediaPlayer crashes without it.
- **Android** (`android/.../co/teamstation/app/walkup/`): MediaStore, the
  system file picker and Media3 ExoPlayer, registered in `MainApplication`
  through `WalkUpMusicPackage`. The app's codegen library is linked by CMake
  only if it existed when CMake was configured: after adding or renaming a
  spec, `rm -rf android/app/.cxx` or the app starts with "'WalkUpMusic' could
  not be found".
- **Local files are matched by a hash** of the normalised title and artist
  and the length (`localFileId.ts`, `LocalFileId.kt`), held together by
  `localFileId.fixtures.json`; `(cd android && ./gradlew :app:testDebugUnitTest
  --tests '*LocalFileIdTest')` is the Kotlin half.
- **On a phone under test**: Maestro's `launchApp` grants every permission,
  so a check that starts without music access launches with that permission
  unset through maestro-d (`launchApp` and `setPermissions` with
  `permissions`, in `e2e/tests/scoring/walk-up/local-song-android.e2e.ts`).
  Every playback report is logged under the `WalkUpMusic` tag and kept in
  Sentry as a `walkUpMusic` breadcrumb (`musicLog.ts`).

## The video

Six modules drive the picture and every one was written against
`HTMLVideoElement`. They speak to `VideoHandle` now — exactly the members they
use, which `HTMLVideoElement` satisfies without being told to, so the web path
is a type change and nothing else.

`NativeVideoHandle` implements the same shape over a `react-native-video`
player, and it **owns the playhead** rather than reporting it: the quarter-speed
crawl integrates against `currentTime` frame by frame and the angle switch reads
it at the instant of the swap, while the player offers a promise and a callback
four times a second. When the app comes back to the front the handle plays on,
from where it stopped, a picture that was playing when the app left, and leaves
one the viewer or the app had paused as it was; a full-screen tile waits for the
grid to start it with the others. A stop under Control Center is played on too.
On an iPhone a stop because the audio route was lost (headphones disconnected)
with the picture in sight is a pause, unless it went with the other screen
(AirPlay ended from Control Center): the return then plays the game on, on the
phone. An iPhone's live game can come back playing with no picture and no error:
when AVPlayer has not said within a second of playing that it has a picture to
show, the stream is loaded again, once, at that place. A pause or Control Center
meanwhile only puts that second off to the next play. One that comes back paused
after at least five seconds out of sight has two seconds to say so, begun again
on each return until it has, and stays paused. The table above `leftAt` in
`nativeVideoHandle.ts` lists what a return does from each state. AVPlayer also
says when its picture goes; the app's patch of react-native-video passes on
which of the two it was, and only a picture that came counts. `ios/patches/`
holds one patch for this and one for the grid, and `pod install` puts on
whichever is missing: change neither once it has landed, or a checkout that has
the old one no longer installs, but add another. A reload the live watch makes
by itself, in front too, plays once it has a picture: told to play at once, it
is stopped by the last word of the player it replaces. While the picture is on
another screen it plays at once, as the phone may never say that it has one. A
picture paused before or during the absence, or just after it, keeps its place
until it plays: a position the player reports from somewhere else, as a live
AVPlayer does when it fails on the return, is not believed, a reload puts the
picture back at the place, and a player that moved without failing is sent back
when it is played. A new address for it opens there too, still paused
(`pausedPlaceSec`).

Two things about that are worth knowing before changing it:

- It tracks the **seek target**, not a count of seeks outstanding. ExoPlayer
  keeps one boolean and coalesces: ten seeks in ten frames — which is what a
  crawl does — are answered once, so a counter stays positive for ever and the
  playhead freezes where the crawl left it. There is a one-second watchdog for
  the seek Android never acknowledges at all, which is one issued while paused
  **and** buffering — a stalled live stream.
- **iOS and Android differ here more than anywhere else.** `RCTVideo` answers
  every seek; ExoPlayer does not. Anything about the playhead looks perfect on
  the simulator and can still be wrong on the emulator, so judge it on Android.

A failure that names the **address** escalates at once instead of climbing the
retry ladder: a playback URL carries a short-lived signed token, and once it has
expired the same address can never work. `addressIsWrong()` classifies it and
the caller mints a fresh URL.

## The one forked region

`app/screens/GameWatchLayout.tsx` and `.native.tsx`. The watch half of the game
screen is `position: sticky` plus a nested scroller with a measured height —
two things a browser does with a style and a phone cannot do at all.

The contract is what keeps the fork from spreading: it takes the **seven
rendered blocks** the screen has already built, as `ReactNode`s, and never a
game, a client or a list of highlights. Neither file knows what a game is.

The peg is a clamped `translateY` on the animation thread, not
`stickyHeaderIndices`. A sticky header docks at the scroll view's own top edge,
and this app's glass header *overlays* the scroll view, so it would peg the
picture **behind** the header — and the one lever that moves a sticky header
down is iOS-only. The clamp is what `sticky` inherits from its containing block
and is what stops the picture riding out over the stream panel.

## Liquid Glass

`ios/TeamStation/TSGlassView.mm`, a legacy `RCTViewManager` that React Native
0.87 still mounts under Fabric and finds by name. iOS 26 draws `UIGlassEffect`,
which refracts and highlights what passes beneath it; earlier versions draw
`systemThinMaterial`, which is what the CSS `backdrop-filter` was imitating.

No tint crosses the bridge by default: the effect adapts to what is behind
it, and a tint on top reads as coloured plastic. Where somebody has asked for
less transparency the JavaScript draws a filled view and never mounts the
glass — the same branch a browser without `backdrop-filter` takes, and what
Android gets too.

The one tinted glass is the glass tab strip's pill (`GlassTabs`, which every
`PillTabs` strip draws): `GlassView`'s `tint` (`#RRGGBB` or `#RRGGBBAA`, iOS
only) crosses as a hex string in `glassTint` and becomes the
`UIGlassEffect`'s own `tintColor`, so it is still glass — the strip's green at
55% at rest, 20% while the pill travels or is held. A change of tint on screen
is animated. A `TSGlassView` that is first laid out with no size (the pill
before its tabs are measured) applies its effect again the first time it gets
one, since iOS 26's glass set on an empty view never draws. Before iOS 26 the
tint is a wash at 70% over the blur. Android and the web ignore `tint` and
draw the filled green pill.

A page that waits out of sight on iOS is set beside the screen, never at
`opacity: 0` (`hiddenScene` in `app/navigation`, for the stack's covered
pages; `TabPages` for its kept ones). iOS does not draw glass made under a
transparent parent, and does not draw it once the parent is opaque either, and
a waiting page's glass can be made while it waits: a full-screen modal takes
every page out of the window and puts it back, and a page two deep is mounted
again beneath the top. A simulator draws it all the same: look on an iPhone. A
page set aside measures beside the screen too, so a place in the window is read
when it is used, never kept from `onLayout`.

## Fonts

Built, not downloaded. `app/assets/fonts/README.md` says why in full; the short
version is that Space Grotesk's variable font defaults to **Light**, and
Material Symbols files its ligatures as **required** (`rlig`), so the obvious
subset throws every icon away.

```sh
python3 -m venv tools/.venv                      # gitignored, and still there in a month
tools/.venv/bin/pip install fonttools
tools/.venv/bin/python tools/makeFonts.py        # after adding to IconName
node tools/makeAppIcons.mjs                      # the icon, from the mark's own paths
```

## Testing

The web app is the thing that must not break, and the shared edits are large
enough that a typecheck does not settle it. Stand it up locally — both ends
are already configured for each other, `serverConfig.json` allowlists
`127.0.0.1:8080` and `build.mjs` points a served bundle at `:9100` — and look:

```sh
npm start          # the API, on 9100, against teamstation_dev
npm run start.web  # the app, on 8080, pointed at it
```

The four things worth looking at are the ones a compiler cannot judge: the
watch tab at desktop width (the card scrolls past, the picture pegs, the
highlight column measures itself to the window), the same at phone width, the
header's computed `backdrop-filter`, and the manage table.

```sh
maestro --device <udid|serial> test maestro/smoke.yaml
```

Maestro directly, and not `mobile/scripts/run-maestro.js`. That runner exists
so the TS Director flows can name no device and be pointed at one iPad or
another; these flows have the same property — none of them names a device —
but the runner also knows about Director's build scripts and its simulator
conventions, which have nothing to do with this app. One flag is cheaper than
teaching it about a second project.

Every screen the app has, in one pass. It exists to catch the failure this port
is most exposed to — a screen that draws nothing because something in it
reached for the DOM — which is invisible to a typecheck and obvious the moment
anything looks. Run it at every gate, not at the end; it has already found a
crash on Android, a dead deep link on iOS, and a Back button that did nothing.

The two pieces of native logic that cannot be reasoned about from reading are
pure modules with tests of their own, because neither can be loaded in a test
otherwise: `player/seekTracker.ts` (whether to believe the player about the
playhead, which is where ExoPlayer's coalescing and its silence about a
paused-and-buffering seek both land) and `navigation/history.ts` (the rules a
browser would have kept, which went wrong twice while this was being built and
both times looked like a hang).

Nothing in the suite depends on the host's free disk any more.
`server/live/controller.ts` takes `freeBytes` as an option now, defaulting to
the real one, because it did not: `sync()` asked the **machine** how full it
was, and a laptop that filled up during an unrelated build failed four
assertions in `server/live/sync.integration.test.ts` with nothing in the message to
suggest the code was fine. The test hands it a terabyte; the one case that
wants the refusal raises the floor instead.

`maestro/androidBack.yaml` covers the one question only Android can ask: its
system Back walks the **address**, so from the box score the first press
returns to the video and the second leaves the game — which is what a browser
does with the same two addresses.

### The native tests

`TeamStationTests` runs inside the app, against its real scene, window and
links, on a simulator with no other build that claims `teamstation://`. Debug
loads its JS from Metro, and a red box leaves `testTheAppRunsInOneSceneWindow`
presenting on a root that is already presenting, so start a fresh Metro, and
restart it after any install:

```sh
npm run metro
cd ios
xcodebuild test -workspace TeamStation.xcworkspace -scheme TeamStation \
  -destination 'platform=iOS Simulator,id=<simulator>'
```

The `platform/ios-scene` end-to-end specs (`e2e/tests/platform/ios-scene/`)
cover launch (`links#relaunch`), the four kinds of link (`links` for the
scheme, `web-links` for the link host, each closed and running), typing kept
through the background (`background-typing`) and the iPad each way up
(`tablet-orientations`).

## Push notifications

A chat message sends each member's devices a wake with no readable content
in it, only the encrypted envelope. The phone or browser decrypts it and shows
a notification only for a direct message or a mention of its own user. An
event reminder is plain text, sent two hours before an event the person said
yes to. The server needs no key to build any of this, and every transport
whose keys are missing simply is not made.

The two switches in Account, **Notify for direct messages and mentions** and
**Notify for RSVPed events**, belong to each device, not to the account. A
phone or browser keeps its own for whoever is signed in on it
(`src/app/platform/notificationSwitches.ts`: `localStorage` on the web,
AsyncStorage on a phone), both off until turned on there, and kept through a
sign-out. It posts them with its push registration and patches them when one
changes (`PATCH /me/push-registrations/:id`, its own session's only). Nothing
syncs them between devices, and an administrator's view of somebody's account
does not show them. A chat wake goes only to registrations with `messages`
on, and a reminder only to those with `rsvp_events` on, and nobody without
one is owed it. A read takes its notifications down from every other live
device of the reader's, whatever its switches now.

A device's registers, switch changes, catch-ups and sign-out run one after
another, in one engine every platform shares (`sharedPushDevice` in
`src/app/platform/pushState.ts`), and each reads the switches stored when it
runs, so the last change is what the server ends with. A register or patch
that fails is tried again after 5 s, 30 s and 2 min, and at the next
foreground, which also registers a device allowed in its settings since, and
a browser whose switches another tab changed.

People rarely find Account's switches, so the app asks once, per person per
device, right after an RSVP answer and on entering messaging from inside the
app (the Chat tab, a Message button, a conversation opened from a list),
never from a notification's tap or a link (`src/app/push/NotificationAskHost.tsx`,
`notificationAsk.ts`). It waits for chat's own gates, the age sheet and this
device's approvals, and for any other modal to close. Allowed already, it
turns both switches on with no question; not decided, its **Continue** turns
both on and shows the system's question, and **Not Now** changes nothing;
refused at the system, Continue turns both on and opens the app's
notification settings (`TSPush.openSettings`), or on the web says to allow
them in the browser's site settings. The first answer is kept beside the
switches (`teamstation:askedNotifications:<user id>`), and after it the app
never asks that person again on that device, or changes their switches
itself.

### The push queue and the push sender

The API never sends a push itself. A new post, and the primary's reminder
sweep every five minutes, each write a small request to a Valkey stream,
`<redis prefix>:push:requests`, on the server's own `redis` settings. A
separate process, the push sender (`src/server/push/sender/`), reads it as
the consumer group `push-senders`, works out who hears of each request, and
sends. It is the only process that reads the APNs, FCM and VAPID keys.

- The server's primary forks and supervises one sender wherever
  `backgroundJobs` is on, as it does the stats builder, and stops it on the
  way down. `node lib/server/push/sender/start.js` runs one on its own.
- A request that fails is tried again after 5 s, 30 s, 2 min and 10 min, and
  after the fifth try is kept on `<prefix>:push:dead` with its error. A send a
  service refuses for good (APNs 400s such as `BadDeviceToken`, FCM
  `INVALID_ARGUMENT` or `SENDER_ID_MISMATCH`, Web Push 400 or 403) is logged
  and not tried again, and its registration is marked (`rejected_at`) and
  sent nothing more until the device posts it again. It is kept rather than
  deleted because APNs also answers `BadDeviceToken` for a good token sent to
  the other environment. A dead token's registration is deleted.
- A person keeps the 20 registrations they posted most recently; a new one
  past that removes their least recently posted.
- Each transport has at most 32 sends under way at once.
- A sender joins the group as `<host>:<pid>`. On the way up it lets go of the
  consumers that have held nothing for a minute, which stopped senders leave.
  Another sender takes over a request left unsettled for a minute, so while a
  sender works on what it holds it claims it afresh every 20 s: a slow batch
  is never taken over and sent twice.
- A sender holds up to 32 requests at once and settles each as it finishes,
  reading more as room comes free, so one slow request (a large conversation
  with APNs slow) holds up no other: a held DM still goes when its hold ends.
- While Valkey or the database is away, the sender waits a second between
  tries, doubling up to 30 s, and logs the outage once a minute.
- **Valkey is required for pushes.** Without it a post still sends, and its
  wake is lost and logged; a reminder is queued again by the next sweep.

### No notification for a message already seen

- **The hold.** The sender waits `push.chatHoldSeconds` (15 by default) after
  a post before it wakes anybody, parking the request in `<prefix>:push:later`
  meanwhile. It then leaves out everyone whose read cursor is at the message or
  past it, and everyone who has written in the conversation since. The
  one-hour stale bound and the retries are unchanged, and a retry is not held
  again.
- **The conversation on screen.** The app tells each device which
  conversation it shows in the foreground, with the app active (not under
  Notification Center, the app switcher or a call, where it reads nothing
  either): `TSPush.setActiveConversation` on a
  phone, where Android posts nothing for it and iOS's `willPresent` shows no
  banner. A browser's service worker shows nothing while a focused, visible
  window is at `/chat/<id>`. Safari and Firefox end a subscription that is
  sent pushes that show nothing, so there it shows the notification and takes
  it down at once.
- **Clear on read.** A wake that may go to someone marks them woken in that
  conversation (`<prefix>:push:woken:<user>:<conversation>`, kept a day). The
  mark is made before their read cursor is looked at, so a read at any moment
  is either seen, and they are not woken, or finds the mark; a mark made for
  someone found to have read already is taken back. When their read cursor
  moves while the mark is there, the read route queues a `read` request, and
  the sender tells their other devices to take down the notifications tagged
  `chat:<id>` for messages up to the one they read to. Each notification keeps
  its message's `seq` (web `data`, Android extras, iOS `userInfo`), so a clear
  that arrives late, behind the alert for a later message, leaves that one up.
  Android gets a normal-priority data message and Chrome and Edge a web push,
  each kept 8 h, and iOS a background push, kept 8 h as well. Safari and
  Firefox get none, because a push that shows nothing would spend their
  quota. Their
  notifications go when a TeamStation tab opens the conversation. The device
  that read clears its own as it marks the conversation read. A device whose
  clear fails keeps the mark, and the clear is sent again to that device
  alone.
- **Signing out.** The app deletes the device's registration
  (`DELETE /me/push-registrations/:id`, its own session's only) while its
  session can still do so, waiting 3 s at most, then signs out, and the
  device lets go of its address whatever the server answered: the browser
  unsubscribes, Android deletes its FCM token and an iPhone unregisters from
  APNs, registering again only once a signed-in app asks for a token. A
  sign-in that starts meanwhile registers only once that is done, and a
  logout that would come after it is not sent, so it cannot end the new
  session. Signed out, a phone shows nothing it would post on its own: no
  wake, not even a DM's sender, and on Android no reminder. A browser's
  worker shows a push only while the server says the person it is for is
  signed in there.
- **Web wakes** are kept by the push service for an hour, the same bound the
  sender puts on a wake, so a browser opened after a night closed is not handed
  every wake it missed. **iOS alerts** (DMs, and group messages with
  `iosFiltering`) are kept by APNs for an hour too, since APNs hands an alert
  to a reachable phone at once; iOS background wakes, which APNs and iOS may
  hold back to save battery, are kept 8 h, as Android's are.

### What has to exist outside the repository

None of these are in git, and none should be:

- **An APNs auth key** (`AuthKey_<keyId>.p8`) for the team, with Push
  Notifications enabled on both App IDs, `app.teamstation.app` and
  `app.teamstation.develop`.
- **App IDs for the two notification extensions**,
  `app.teamstation.app.notifications` and
  `app.teamstation.develop.notifications`. Mason's `teamstation` project lists
  both in its app records' `apple.bundleIds`, so its archive signs the
  extension with an ad hoc profile of its own.
- **A Firebase project** whose `google-services.json` covers both Android
  application ids. Mason's `teamstation` project holds the file as the secret
  file `google-services.json`, which the Android `compile` stage declares and
  `copyGoogleServices` copies into `android/app`. `android/app/build.gradle` applies the
  google-services plugin only when `android/app/google-services.json` exists,
  so a checkout without it builds an app with no FCM token and nothing else
  changes.
- **An FCM service account** with the Firebase Cloud Messaging API, for the
  server's HTTP v1 sends.
- **Apple's notification-filtering entitlement**
  (`com.apple.developer.usernotifications.filtering`). Until Apple grants it,
  group mentions on iOS are background pushes, which iOS delivers when it
  likes and never to an app the user swiped away. DMs and reminders are alerts
  and always arrive. Once it is granted, sign the extension with
  `TeamStationNotifications.filtering.entitlements` (`TS_NSE_ENTITLEMENTS`, set
  in `Masonfile.ts` as `NSE_ENTITLEMENTS`) and turn on `push.iosFiltering`.
  Every group message is then an alert, and the extension hides the ones that
  don't mention the reader.

### `serverConfig.json`

```json
"push": {
  "apns": { "keyId": "…", "teamId": "…", "p8Key": "-----BEGIN PRIVATE KEY-----…", "topic": "app.teamstation.app" },
  "fcm": { "projectId": "…", "clientEmail": "…@….iam.gserviceaccount.com", "privateKey": "-----BEGIN PRIVATE KEY-----…" },
  "webPush": { "publicKey": "…", "privateKey": "…", "subject": "mailto:…" },
  "iosFiltering": false,
  "logFile": "",
  "logOnly": false,
  "chatHoldSeconds": 15
}
```

- A section with an empty value counts as missing, and that platform gets no
  pushes.
- `apns.topic` is the bundle id of the app this server's users run:
  `app.teamstation.develop` on a development seat.
- A registration carries its own APNs environment, `development` from a
  debug build and `production` from Mason's archive (`TS_APS_ENVIRONMENT`), and
  the transport picks the APNs host from it.
- `webPush` is a VAPID pair, made once with `npx web-push generate-vapid-keys`.
- `logFile` writes every push the push sender sends as one JSON line,
  alongside whatever transports exist. The device tests read it.
- `logOnly` makes that log the only transport: every push is written there
  and none is sent on, while browsers still get the Web Push key to subscribe
  with. End-to-end stacks set it, since their headless browsers' push services
  refuse the stack's pushes as gone.
- `chatHoldSeconds` is how long a post waits before it wakes anybody. The
  device tests' stacks set it to 2.

### Mason's inputs

| Input | Where | What |
| --- | --- | --- |
| `TS_APS_ENVIRONMENT` | `Masonfile.ts` archive `xcargs` | `production`; the project's default is `development` |
| `TS_NSE_ENTITLEMENTS` | `Masonfile.ts` archive `xcargs` | The extension's entitlements file: `TeamStationNotifications.entitlements`, or the `.filtering` one once Apple grants it |
| `TS_APP_BUNDLE_ID` | `project.pbxproj`, rewritten by `applyDevelopIdentity` | The app's id; the extension is `$(TS_APP_BUNDLE_ID).notifications` |
| `google-services.json` | Mason project secret file, declared by the Android `compile` stage | Firebase's configuration, copied into `android/app` by `copyGoogleServices` from `ctx.secretFile` |

### Testing it on a simulator and an emulator

There is no Firebase on the emulator and no APNs on the simulator. The
notification scenarios are end-to-end specs the end-to-end runner runs against a
pool stack, whose push capture takes every push the server sends:
`e2e/tests/platform/push/browser.e2e.ts` and `league-management.e2e.ts` in a
browser, and `phone.e2e.ts` on real phones (`push`, never a simulator).

`scripts/push-coverage.mjs` measures the unit, integration, Mason, Kotlin
and XCTest runs. One run at a time:

```sh
# The Kotlin unit tests.
export JAVA_HOME=<a JDK 17 to 21> ANDROID_HOME=<the SDK>
export TS_ANDROID_DEBUG_KEYSTORE=$HOME/.android/debug.keystore
TS_COVERAGE_BASE=origin/develop node scripts/push-coverage.mjs run kotlin

# TeamStationTests over the wake vectors, on a simulator you booted.
TS_COVERAGE_BASE=origin/develop TS_PUSH_IOS_DEVICE=<udid> \
TS_PUSH_IOS_HOST=<this Mac's LAN address> node scripts/push-coverage.mjs run xctest
```

With every one of those variables set, `TS_COVERAGE_BASE=origin/develop npm
run coverage.push` runs them all and applies the gate: 95% of the changed
lines combined and 90% of the isolated logic in unit tests alone.

- **The Kotlin build** wants `JAVA_HOME` set to a JDK from 17 to 21. Gradle
  under a newer JDK fails before it compiles anything. It also wants
  `TS_ANDROID_DEBUG_KEYSTORE`, as any debug build here does.
- **The iOS builds** bundle their JavaScript with the API at this Mac's LAN
  address, not the loopback, because `app/native/config.ts` refuses a loopback
  (see *Running it*).
- The scenarios themselves are `platform/push/browser`,
  `platform/push/league-management` and `platform/push/phone`
  (`e2e/tests/platform/push/`, with their rigs in `e2e/rigs/push/`), run with
  `npm run e2e -- run <file>` against a stack with `push-capture`.

**What the simulator cannot show.** In Xcode 27.2, `simctl push` delivers an
alert without running the Notification Service Extension, and it refuses a
push with no alert. So a push delivered on the simulator shows:

- the alert's placeholder text, not the decrypted DM;
- no background group wake;
- no filtering suppression;
- no background `read` push taking a notification down.

`ChatWakeDecryptorTests` covers the first three over the same vectors the web
and Android decryptors are tested with, and `PushTests` covers the last. Seeing them on a phone needs a real APNs
delivery, and so the APNs key.

## What this costs the server

`.gitattributes` keeps `ios/`, `android/`, `maestro/` and `tools/` out of a
`git archive HEAD src` — checked, and it does: the archive holds none of them
and is 3.4 MB, which is small either way.

The packages are the real weight, and they cannot be solved with a flag:
a server install is a plain `npm ci` and has to be, because the server starts
through `sucrase` from `devDependencies`. Measured in this tree:

| | |
|---|---|
| Added by this branch (`react-native-video`, `-svg`, `-safe-area-context`, clipboard, async-storage, the CLI) | **81 MB** |
| Already there before it (`react-native`, Reanimated, Gesture Handler, Worklets) | **1.5 GB** |
| Whole `node_modules` | 1.9 GB |

So the server was already carrying React Native five times over; this branch
adds about five per cent to that. Splitting the package in two is the real
answer and is a change of its own.

## Gate iOS on the iPad simulator, not the iPhone one

**Maestro's driver is broken on the iPhone 17 Pro simulator, in three ways
that are one fault wearing three hats.** On the iPad Pro simulator, on the
same build and the same JavaScript, none of them happen.

1. **The view hierarchy stops at about y = 390 points.** On a signed-out login
   card the heading and subtitle come through and the `E-MAIL ADDRESS` label
   below them does not. On Home it stops at `FINAL` and omits `Watch`, `Box
   Score`, `YOUR TEAMS` and all ten team rows.
2. **A coordinate tap below that line lands on something higher up.**
3. **A drag is delivered as a tap.** Two swipes, one entirely below the fold
   and one entirely above it, each opened a game row instead of scrolling.

What rules out the app as the cause, in order of how conclusive it is:

- **The iPad publishes everything** — the same Home down to a team row at
  y = 1336, all four header destinations, and drags scroll it.
- **Android publishes the identical screens** in full, and its `FINAL` sits at
  the same y as iOS's; it simply keeps going.
- Above the cutoff sits `Account, review`, a `Pressable` with a label,
  published normally. Below it sits `E-MAIL ADDRESS`, a plain `Text` — the
  same kind of node as the subtitle forty points above that *is* published.
  A boundary that keeps a pressable and drops a text is not about the node.
- Swapping `Screen`'s `Animated.ScrollView` for a plain one changed nothing,
  and neither did removing `automaticallyAdjustKeyboardInsets`. Reanimated is
  not it either.

So: **run the iOS flows against the iPad Pro simulator.** `tapOn` by name
works there, drags work, and iOS does not have to drop out of the gate. The
iPhone simulator is for screenshots only until its driver is fixed.

Two things this invalidates rather than proves, and they are worth naming
because they were written down as facts once already:

- The sign-in card on iOS "does not scroll with the keyboard up" and
  "`keyboardDismissMode` does not fire". Both were observed only through a
  driver that cannot drag. Untested, not false — retry on the iPad.
- A real accessibility defect below the cutoff has not been ruled out on the
  iPhone, because the instrument cannot see there. It has only been shown that
  the app is not the reason Maestro cannot.

## Installing on a real iPhone

The team that signs the app is not written in this repository. It comes from a
gitignored `clientConfig.json` at the root, `{ "appOrigin", "appleTeamId" }`,
which the deployment repository writes (`appLinks.mjs client app <file>`; with
`--no-app-origin` for a build that talks to a server without app links).
`scripts/clientConfig.mjs` turns it into the `clientConfig.xcconfig` the build
takes: `DEVELOPMENT_TEAM`, the app link host, and the entitlements that claim it.
Xcode needs to be signed in to that team's Apple account; automatic signing does
the rest.

```sh
node scripts/clientConfig.mjs . --entitlements TeamStation/TeamStation.entitlements
cd ios
xcodebuild -workspace TeamStation.xcworkspace -scheme TeamStation \
  -xcconfig ../clientConfig.xcconfig \
  -configuration Release -sdk iphoneos -destination 'generic/platform=iOS' \
  -derivedDataPath build-device -allowProvisioningUpdates \
  CODE_SIGN_STYLE=Automatic

xcrun devicectl device install app --device <device-id> \
  build-device/Build/Products/Release-iphoneos/TeamStation.app
```

`xcrun devicectl list devices` gives the id. Build **Release**, not Debug: the
JS is bundled into the app, so it needs neither Metro nor this Mac, and
`app/native/config.ts` defaults a device build to production.

The native apps under `mobile/apps` work the same way: each app directory has
its own `clientConfig.json`, and its `scripts/common.sh` turns it into the
`clientConfig.xcconfig` its build scripts pass. NDIProbe, a target in
Director's project with no build script of its own, takes Director's:

```sh
node scripts/clientConfig.mjs mobile/apps/tsDirector
xcodebuild -project mobile/apps/tsDirector/Director.xcodeproj -scheme NDIProbe \
  -xcconfig mobile/apps/tsDirector/clientConfig.xcconfig \
  -sdk iphoneos -destination 'generic/platform=iOS' -allowProvisioningUpdates
```

It gets the team and claims no link host: only the app targets map
`TS_APP_ENTITLEMENTS`.

`generic/platform=iOS` rather than the phone's own id, because pinning the id
fails outright the moment the phone is off the network — and a build that
needs the device present to *compile* is a build you cannot prepare in
advance.

### A VPN on the phone stops a wireless install

Wireless installs go over Bonjour on the local network: the Mac has to see the
phone advertising on the same LAN. A VPN on the phone pulls its traffic into
the tunnel, and unless it is set to allow local network access the phone stops
being visible — `devicectl list devices` moves it from `connected` to
`unavailable`, and the install fails with `CoreDeviceService was unable to
locate a device`.

Three ways round it, easiest first: **plug in a cable**, which bypasses
networking entirely; turn the VPN off for the few seconds an install takes; or
enable local network access in the VPN client.

## Never put `minWidth` on a flex item in a row that divides

The rule, and it is checkable: **on a row that shares out free space, a
`minWidth` on a flex item costs you its minimum *plus* its grow share on iOS,
and only its minimum in a browser — and no flex property will get it back.**

The manage table lost 118 points to this. Each `Change role` column asked for
`flex: 1.3` with a `minWidth` of 88. The browser grew it to 76, saw that was
under the floor, froze it there and shared the rest over the other columns.
Yoga reserved the 88 first and then added a grow share on top, landing at
147. Two such columns, so `TEAM` and `DIVISION` dropped from 56 points to 45,
`DIVISION` needs about 52, and its heading broke mid-word as `SEASO` / `N`.

`flexShrink: 0` does **not** rescue this, and the reason is worth knowing:
Yoga's clamp is on the *cross axis*, not a shrink, so no flex property has any
purchase on it. The same clamp is why an oversized child overflows its column
in a browser and draws whole, and is cut on iOS.

Use a fixed `width` with `flexGrow: 0` instead, and take the width out of the
table's total rather than out of its neighbours. That is what the box score's
`cell` does — and why that table, which is the same kind of sideways scroller
on the same screen, has never had this problem: **it never divides free space
at all.** Every stat cell is a fixed width, the row has no declared width, and
the content container has no `flexGrow`. No division, nothing for the two
platforms to disagree about.

## Running the sweep against a local server

The suite runs against production by default. To run it locally — which is
the only way to test a branch's *own* web app rather than what is deployed —
four things have to line up, and three of them bit before they worked.

```sh
npm run start                                     # API, from serverConfig.json
TS_SERVE_PORT=8090 TS_API_BASE_URL=http://127.0.0.1:9100/api/v1 npm run start.web
```

- **`TS_SERVE_PORT`.** Two worktrees are often served at once and the second
  silently fails to bind. Use it rather than killing whatever holds 8080 —
  that will be another branch's server.
- **`corsOrigins` in `serverConfig.json`** lists the origins the API will
  answer with credentials. It ships with `:8080` only, so a web app served on
  any other port renders *signed out* with no error worth reading.
- **The app cannot use a loopback URL**: on a handset `127.0.0.1` is the
  handset, and `app/native/config.ts` refuses one. Build with the Mac's LAN
  address and set `listenHost` to `0.0.0.0` so the simulator can reach it:
  `TS_API_BASE_URL=http://<lan-ip>:9100/api/v1 xcodebuild …`
- **Sign-in links on a local server.** A build with an `appOrigin` asks for
  links on the app's own host, and a server whose `serverConfig.json` has no
  `appLinks` answers that request 400. Either build with
  `appLinks.mjs client <app> --no-app-origin`, so the app asks for ordinary
  web links, or give the local server the apps' link hosts with
  `appLinks.mjs serverConfig <in> <out> --origin http://<lan-ip>:9100` (both in
  the deployment repository). The second also sets the server's public origin
  and CORS; it pins no event-control issuer for a fresh local config, which
  has issued no keys under another origin.
- **The dev database has none of the fixtures** the flows expect:
  the flows' sign-in, its password, and the invite code
  the clipboard check reads. Add them to the dev database rather than editing
  the flows, so the same suite runs unchanged against both. `TEAM_ID` is the
  one thing that genuinely differs, and it is a parameter.

```sh
maestro test -e TEAM_ID=tem_xxx maestro/smoke.yaml
```

## Drive the app with its own URL scheme, not with taps

On the iPhone simulator **Maestro cannot deliver touches at all**: `tapOn` by
text, `tapOn` by point and `swipe` all report `COMPLETED` and change nothing.
A null result from a tap there is worthless.

`xcrun simctl openurl` goes round it completely, because every screen in this
app has an address:

```sh
xcrun simctl openurl <udid> "teamstation://teams/<id>/manage"
xcrun simctl openurl <udid> "teamstation://games/<id>?tab=boxScore"
```

That reaches every screen, tab and filter without a press, and it is how the
landscape and manage-table faults were both measured. Pair it with
`xcrun simctl io <udid> screenshot` and the Maestro *hierarchy*, which does
still work — it is only touch that is dead, and the old truncation at y≈390
is gone, so bounds can be measured to the point.

## When an iOS gate run wedges: shut the simulator down

`Save Password?` is the one thing that can stop an iOS flow dead. It is
offered the moment the sign-in form is submitted, it **re-presents on every
launch until it is answered**, and while it is up Maestro cannot see the app
at all — the hierarchy is the status bar and nothing else.

Nothing in Maestro's reach clears it: not `tapOn: 'Not Now'`, not a point tap
at its measured centre, and it survives `simctl terminate` and `launch`.

```sh
xcrun simctl shutdown <udid> && sleep 5 && xcrun simctl boot <udid>
```

That clears it. `maestro/signIn.yaml` taps it blind at the right coordinates
during the run, guarded on platform and on the home screen not already
showing, and then asserts `YOUR TEAMS` — so if the tap misses, the run fails
saying the home screen is not there rather than timing out thirty seconds
later on something unrelated.

Two smaller ones from the same afternoon, both on the Android emulator and
both fixed in the flow rather than worked around by hand: the keyboard
sometimes opens **fullscreen** (the IME's extract editor) and covers the card,
so the flow uses the Back key rather than tapping the heading to dismiss it;
and the emulator can come back in **landscape**, where `Use a password
instead` is below the fold, so the flow scrolls to it.

## Known differences from the web, deliberately

- **Android has no glass.** It gets `theme.glassFallbackColor` and an
  elevation, which is exactly the branch `glassStyle` takes in a browser
  without `backdrop-filter`. Blurring a backdrop on Android means compositing
  it to a bitmap every frame, under a scrolling list, for a tint that is
  already legible.
- **No edge-swipe back on iOS.** The chevron in the header is the way back, as
  it is on the web. An edge pan was written and did not fire — it never
  activated against the scroll view's own recogniser — and was removed rather
  than shipped dead.

  Trying again: the cheap answer is `react-native-screens` and a single
  `ScreenStack` around the pushed screens, which gets the **system's** back
  recogniser for nothing rather than imitating it. (That package was installed
  for a while and dropped, correctly, because nothing used it.) Making the
  hand-rolled pan work instead means `blocksExternalGesture` against the outer
  scroller — and then against `PillTabs` and the manage table too, both of
  which put horizontal scrollers near the screen edge, so the cost is higher
  than it looks.
- **`minSdkVersion` is 30** (Android 11), the floor of the shared phone
  streaming library (`mobile/apps/common/android/streamcore`). Numeric font
  weights need 28 on their own, because they only resolve from there and the
  app asks for 500 and 600 in about twenty-five places.
- **Text does not scale with the OS.** The web app does not either — that is
  the parity answer — but on a phone it is a real accessibility difference,
  and it is not a one-line fix: React 19 dropped `defaultProps` for function
  components, so the usual `Text.defaultProps.allowFontScaling = false` is
  simply ignored. Making it scale properly means `theme.rem` reading
  `PixelRatio.getFontScale()` so the boxes grow with the type, on both ends.
- **Only two cards ever preview a video at once**, and that is structural
  rather than a matter of vigilance. `videoUrl` reaches a `VideoPoster` from
  `HomeScreen.tsx:188` (the live card) and from `HomeScreen.tsx:263` through
  `GameHeroCard`. `GameRowProps` has no `videoUrl` field at all, and `GameRow`
  is the only thing the four list screens render, so putting a preview in a
  list would need a new prop — a visible, greppable change.

  The path that *is* one prop away is `GameScreen.tsx:764`, which renders a
  `GameHeroCard` without a `videoUrl`. Give it one and there are three
  decoders on the screen that is already decoding the game.
- **Neither app is signed for anything but a simulator.** Android's release
  build still uses the debug keystore the template ships, which is fine for an
  emulator and is not a thing to put on a phone somebody else owns; iOS has no
  `DEVELOPMENT_TEAM` at all. Both want Paul's accounts, and the App Links and
  universal links below want the same two facts.
- **Sign-in links open the app on its own link host.** A build whose
  `clientConfig.json` names an `appOrigin` sends it with every sign-in request,
  and the server mails `<appOrigin>/signin/<token>?server=<itself>`. The build
  claims only `/signin/` on that host: iOS through `TeamStation.entitlements`
  (`applinks:$(TS_APP_LINK_HOST)`, signed in only when the xcconfig names it),
  Android through `android/app/src/appLinks/AndroidManifest.xml`, merged only
  when there is a host. The server answers that host's
  `apple-app-site-association` and `assetlinks.json` from its own config. The
  app spends a link only for its own server, or one whose OpenID issuer is
  `<server>/oauth`; otherwise it says whose link it is. The custom
  `teamstation://` scheme works as before.
- **A `linkHost=seat` build works only with a seat that registers its own
  origin.** It claims `https://developN.teamstation.app` as its app origin
  (`LINK_HOST_PARAM` in `Masonfile.ts`), so that origin must be one of the
  seat server's `appLinks.apps`. Otherwise the seat's host serves no link
  files, and every sign-in by code from the build is refused with "appOrigin
  is not an app this server signs in to". Such a build cannot scan its seat's
  TV sign-in QR code, which names `develop.teamstation.app`; type the TV's
  eight letters instead.
- **The TeamStation app shares saved passwords with the web sign-in's host.**
  That host is the link host on develop and on a seat, but production's site
  is `web.teamstation.app` and its link host `app.teamstation.app`, so a
  production build names the site apart in `TS_WEB_CREDENTIALS_HOST`
  (`webCredentialsHost` in `Masonfile.ts` for Mason's builds,
  `scripts/clientConfig.mjs` and `android/app/build.gradle` for local ones;
  elsewhere it is the link host).
  iOS claims it through `webcredentials:` in `TeamStation.entitlements`, Android
  through the `asset_statements` string in `android/app/build.gradle`. The
  server grants it back on its public origin's host only: `webcredentials` in
  the `apple-app-site-association`, `get_login_creds` in `assetlinks.json`.
  Where that origin is a registered TeamStation app's own link host, only that
  app is granted. Otherwise every registered one is, but the production app
  only on production's own site.
