# The end-to-end suite

A test here holds three things only: the app navigation, as Mason commands on the devices it is handed; the scenario's declared needs; and its expected results. Where it runs is not its business. The runner lives in `e2e/runner/`; it runs the checkout it is in, imports a test file, procures what its spec declares (a pool stack, devices on a Mason target, this machine's browser on a local `mason daemon`, the app build), and calls `runScenario` in `core/harness.ts` with what it got. From this checkout, after `npm run e2e.install` (which installs the runner's own packages) and `npm run e2e -- doctor`:

```sh
npm run e2e -- run e2e/tests/<category>/<feature>/<behaviour>.e2e.ts \
  [--scenario s] [--surface s] [--stack <pool name>] [--fault <fault>] \
  --app teamstation-ios=<app id> --app teamstation-android=<app id> [--secrets -]
npm run e2e -- sweep [--category c]    # runs this checkout's committed, pushed HEAD
```

Its flags, exit codes, secrets and goldens are in `e2e/runner/README.md`. TeamStation's own tools that need what the runner hands over (`npm run test.models`) run under its `exec`:

```sh
npm run e2e -- exec --secret-names anthropic -- npm run test.models
```

`test.models` (`scripts/testModels.mjs`) runs the real-model evals, the `*.models.ts` files under `src/` (dictation's interpreter cases and Tess's), and reports each one's cases passed and the tokens and dollars it spent. They are not end-to-end scenarios and not legacy suite files: `validate` does not list them.

`npm run e2e` (`core/cli.ts`) answers the authoring commands itself:

```sh
npm run -s e2e -- list [--category c] [--surface s] [--json]
npm run -s e2e -- needs <test file | spec id> --json    # the needs as the runner reads them
npm run -s e2e -- validate [--strict]
npm run -s e2e -- select --changed <file>… | --base <ref>
npm run -s e2e -- manifest                              # rewrites e2e/manifest.json
npm run -s e2e -- dump <world> --stack-handle <file>    # the handle file npm run e2e -- stack up writes
npm run -s e2e -- scorecard [--ledger <path>]
```

Every other command (`run`, `sweep`, `stack`, `doctor`, `secrets`, `devices`, `exec`, `goldens`, `judge-eval`) it forwards to the runner, `node e2e/runner/cli.mjs`, with the same arguments, standard streams and exit code. When `e2e/runner/node_modules` is missing it first installs the runner's packages (`npm run e2e.install`); when they are out of date it is blocked, asking for `npm run e2e.install` while no run is going.

## What the runner hands over

Nothing here reads a settings or secrets file of its own: there is no `~/.config/teamstation-e2e/local.json`, `E2E_LOCAL_SETTINGS` or secrets file. The end-to-end runner hands everything over, for the scenario it runs and for every process it or `exec` starts, and puts the previous environment back after:

- **The handoff** (`Handoff` in `core/harness.ts`, with no version: the runner and the harness are always the same checkout): `target`, the Mason target's origin (`''` with no device role, never its key); `devices`, each by its qualified id `<udid>@<node>`, with `deviceClass`, `real`, `cloud` and `webcamCrop`; `apps`, `browser`, `stack` (with `stack.handle`, the path of the pool stack's handle file the runner holds, never its contents: `runScenario` reads it with `core/attach.ts` `readHandleFile`, version 4 or later, registers nothing and, for a spec that needs `stream-publisher` or `rtmp-bench` (`HANDLE_SERVICES`), forwards the stack's Postgres through `mason ssh --forward` for the scenario's whole run, and gives the opened handle as `ctx.stack.attached`), the declared `secrets`, `fault`, `aiBudgetUsd`, `goldensDir`, `runDir`; `tools`, the paths of the runner's `ffmpeg`, `ffprobe` and `tesseract`; and `settings`, the handed settings below. `runScenario` runs each scenario as one run (`core/runScope.ts` `inRun`): its live clients, its environment (`live.env`: the handover file, the Mason client's paths and daemon, the tools, the target; read with `runEnv()`, never set in the process's) and its shortfalls are that run's alone, so a sweep's concurrent scenarios in one process never see each other's. A rig's `connectDaemon` attaches a leased device through the runner's own client.
- **The handover** (`TS_E2E_HANDOVER`, `<runDir>/handover.json`, mode 0600), read by `loadSettings()` in `core/settings.ts`: `target`, `tools`, `settings` (`mailbox`, `seats`, `seatCommand`, `seatManifest`, `judgeBudgetUsd`, `gogEnvFile`, `webcam: { url }`) and `secrets`, the testing secrets TeamStation reads itself (the spec's declared ones, `anthropic`, `speech`, `googlePlaces`, `directorTake`). `readSecret(settings, name)` reads one; a missing one is Blocked: `secret "<name>" was not handed over: run under the end-to-end runner (npm run e2e -- run | exec)`.
- **The environment** (in `live.env` for an in-process run, read through `runEnv()`; a child process the run starts is given it; `npm run e2e -- exec` sets it in the one command's environment): `MASON_CLI_ROOT` (the runner's `@edge.app/mason`, from npm, loaded by `handedClient()`), `MASON_CLI_BIN` (the `mason` installed on the machine, which the runner found; nothing else looks for one; `requireMasonBin()`, as `requireMasonRoot()` reads `MASON_CLI_ROOT`), `MASON_DAEMON_HOME` (the run's daemon home in its scratch, never `~/.mason/daemon`; a Mason client in this process reads it, so it must be this process's too), `MASON_CONFIG` (the run's `mason` config path, never `~/.mason/config.json`), `TS_E2E_MASON_HOME` (the HOME every `mason` client command runs with, `mason ssh`, `mason scp`, `mason devices …`, so its ssh store and data are the run's; never a daemon's, which keeps the real HOME for Xcode and Android), `MASON_DAEMON` (the run's local daemon), `TS_E2E_FFMPEG`, `TS_E2E_FFPROBE` and `TS_E2E_TESSERACT` (the runner's tools, read only by `core/tools.ts` `toolPath`, for `video.ts`, `judge.ts` and the guard in `rigs/platform/sponsorGame.ts`), and, only when the run resolved a target, `MASON_URL` and `MASON_API_KEY`. `connectDaemon` reaches a qualified id through `Mason.connect({ url: <MASON_URL>/api/v2/test-devices, token: MASON_API_KEY })` and a browser or simulator through `Mason.connect({ daemon, hub: false })`; without them it is Blocked. Every Mason launch (a `Mason.connect`, a client loaded from `MASON_CLI_ROOT`, a spawn of `MASON_CLI_BIN` or of a child that will start a client) first checks the three homes through `core/masonHome.ts` (`masonHome.cjs` for plain JavaScript): each must be set and absolute, and, symlinks followed, outside `~/.mason` for both HOME and this user's home; otherwise it is Blocked, naming the variable and the path, so a script run by hand never falls back to the deployed Mason worker's home. `requireMasonBin()` and `requireMasonRoot()` check them too; a child gets them through `masonChildEnv()`, a `mason` client command through `masonClientEnv()`. `TS_FFMPEG` keeps its one meaning, the pinned FFmpeg the stack server uses: the runner never sets it, and a caller's value reaches every process unchanged.

A scenario that runs a tool Mason does not give it notes it (`core/shortfalls.ts`): `gog` (`mail.ts`), the seat command (`seatLog.ts`, `fixtures.ts`) and `swift` (`video.ts`). `result.json` carries them as `shortfalls`, and the runner reports them in its **Mason shortfalls** section.

## Writing a spec

`tests/<category>/<feature>/<behaviour>.e2e.ts` default-exports `defineHarness({...})` from `core/spec.ts`:

- `id`, `title`, `kind` (`e2e` or `integration`), and `covers`, the globs of the code it proves, which `select` reads.
- `surfaces`: for each of `web-chromium`, `web-safari-ios`, `web-chrome-android`, `ios-app` and `android-app`, the device roles and, on a web surface, the browser.
  - A role is `{ role, needs, simulator }`. `needs` are a device class (`ios-phone`, `ipad`, `android-phone`, `android-tablet`, `apple-tv`) and features (`camera`, `microphone`, `push`, `gpu`, `keyboard-hardware`, `bench-webcam`: in the bench webcam's view; `network-shaping`: Mason shapes the phone's own link; `appearance`: Mason sets and restores the phone's OS appearance and accessibility settings, which a simulator always can; `tv-picture`: Mason returns the picture the device draws, video included; `memory-profiling`: Mason samples the device's per-process memory), never a device's name. The runner leases a physical hub device with them first, and makes a simulator or emulator only for `simulator: 'allowed'` when none is free. `camera`, `push`, `gpu`, `bench-webcam`, `network-shaping`, `tv-picture` and `memory-profiling`, and any assertion on a camera, microphone, real keyboard or GPU, mean `simulator: 'never'`.
  - `scenarioNeeds` maps a scenario to the features every device role of that scenario needs on top of its own, on every surface: `network-shaping` for a scenario that shapes the phone's link, `appearance` for one that sets dark or light mode, the text size, Reduce Motion or Reduce Transparency. The other scenarios keep the spec's roles. Each scenario that needs a feature declares it, even when all do. `validate` rejects a key that names no scenario, a word that is not a feature, an empty list, and the map on a spec with no device role. The scenario's manifest row and the needs `runScenario` is given carry the added features; a real-only one makes the role `simulator: 'never'`. `needs --json` prints the spec's needs: the `scenarioNeeds` map as declared, beside `surfaces` holding the spec-wide roles. Under `--strict`, a spec whose imports reach `e2e/rigs/platform/phoneNetwork.ts` must declare `network-shaping` on a role or a scenario. The check is per spec, not per scenario: once one scenario declares it, a new scenario of that spec that calls `drop`, `stall` or `shapeLink` with no `scenarioNeeds` entry of its own still passes, and is placed on a phone Mason may not shape, so give each shaped scenario its entry.
  - A browser is `{ role, needs }`: `video` (with `codecs`, such as `['hevc']`) when the page plays video, `gpu` when it draws in 3D. The runner leases it from the Mason mesh by those needs (`runner/meshBrowsers.mjs`): `gpu` takes a browser with the `gpu` feature, `video` or a codec one with `videoDecode`, `hevc` one with `hevc` too, and a browser with neither need takes any free one without a GPU, the fewest features first (a GPU browser draws other pixels; Mason's decoding browsers all carry `gpu`, so a video row's class is always `-gpu`). A browser another holder has is waited for as long as a device is (`deviceWaitMinutes`); none on the mesh that carries them blocks the row `runner:needs-mason-browser:<features>` before a stack is made. No browser row opens a browser on the runner's machine.
  - A spec covering the 3D screens (`src/app/scoring/**`, `src/app/replay/**`, `src/app/field/**`) declares `gpu` on every role and browser, unless all it covers of them is the drag engine flat lists share (`FLAT_FILES` in `core/capabilities.ts`).
- `stack`: `isolated`, a pool stack of its own, or `none`. `services` names what the stack must supply beyond the ref's API and web build: `mail-capture`, `push-capture`, `real-model`, `dictation-model`, `reverse-proxy`, `oauth-provider`, `log-collector`, `stream-publisher` (the stack's publisher machine and its synthetic cameras), `rtmp-bench` (the stack's RTMP ingest open to the bench's address). A run on a stack without one is blocked, naming it.
- `fixtures`: the worlds it seeds or restores; `apps`: the app kinds it launches (`teamstation-ios`, `teamstation-android`, `teamstation-tvos`), each ending in the platform Mason builds it for (`tvos` for an `apple-tv` role), whose ids the caller passes; a run checks only the kinds whose suffix is its surface's or a device role's platform, and every kind with no suffix (`appsFor`). A variant kind (`teamstation-bench-*`, `teamstation-stack-*`, `teamstation-baseline-*`, `button-icons-fixture-*`) is a build the runner has Mason make (`runner/appVariants.mjs`), named in `apps` in place of the ordinary kind, never beside it. `installs` (`{ <scenario>: { <role>: [<first kind>, <second kind>?] } }`, kinds without the suffix) installs the first kind for that role, and `ctx.installApp(role, kind)` installs the second over it, keeping its data, through the runner's installer (blocked when the runner gave none); `secrets`: the third-party keys the test itself reads with `ctx.secret`, which the caller passes. Nothing else of the caller's reaches a test.
- `costUsd`, `minutes`, `faults`, `guards`, `manual`, `exclusive`, `quarantine`, `sendsNoMail`, as `core/spec.ts` documents them.

A scenario takes a `HarnessContext`: `ctx.attached(role)` is the maestro-d device the runner leased for the role, `ctx.app(kind)` the caller's app id, `ctx.browser(size, emulation)` a browser leased from the Mason mesh, attached at that window size, whose `m` is the Mason device a phone row gets (each call leases another; `close()` releases it), `ctx.stack.origin` the stack's web build and API, `ctx.stack.pagesOrigin` its pages stand-in, and `ctx.stack.control` its control routes (`seed`, `rateLimits`, `restartApi`, `serverLog`, `setFault`, `jev`, `remux`, `mail`, `push`, `pages`). `ctx.runDir` is the only place a scenario writes.

- `ctx.browserPermission('notifications', 'granted' | 'denied' | 'prompt', { on?, optional? })` answers the browser's permission question for the stack's origin (on a Mason browser by Mason steps: `granted` is `grantPermissions`, `prompt` is `resetPermissions`, and `denied`, which Mason cannot set, blocks the row `mason-gap:browser-permission-deny`); the page's `Notification.permission` then reads `granted`, `denied` or `default`, and `push` follows it. Without `on`, on `web-chromium` it sets every browser `ctx.browser` opened and each one it opens later, before its first page; `on` (a browser `ctx.browser` returned, or its `m`) sets that one alone, on any surface. Safari on an iPhone, Chrome on an Android phone and the apps cannot: the run is blocked, "notification permission is not settable on web-safari-ios", unless `optional: true`, which degrades it with that reason and answers false.
- `ctx.appLinkOrigin` is the https origin the installed phone build claims for its universal links and App Links, and `ctx.appLinkScheme` the custom scheme only that build claims, as a link's start. Both come from the build's config in `Masonfile.ts`, by the app id the caller passed: the develop app (`app.teamstation.develop`) is `https://develop.teamstation.app` and `teamstation-develop://`, whichever server it talks to; the stable app is `https://app.teamstation.app` and `teamstation://`. They are the surface's build; `ctx.appLinks(role)` answers a role's (`{ appId, origin, scheme, schemes }`). An app id no phone build has blocks the run, naming it.

- Name a test for the behaviour it proves, never its project.
- Importing a spec has no side effects: load server code inside the scenario.
- A scenario sets up its own state and depends on no other scenario.
- Drive the UI through Mason steps on `m`, and read the page only through the session's `web` (`core/masonPage.ts`, built on Mason's `evalBrowserScript`): `web.evaluate(fn, ...args)` runs `fn` in the page and answers its result, `web.waitFor(predicate, { timeout }, ...args)` waits until it answers truthy, `web.url()` is the page's address, and `web.reload()` reloads it, even at an address with a fragment. `fn` is sent as source, so it closes over nothing (pass what it needs as `args`), and it takes and answers JSON values. Write it without `?.` and `??`: specs load through sucrase, which turns them into helper calls the page lacks (`web` names that error). `evaluate` gives up after 60 s, and `waitFor` gives each evaluation the time left (at least 5 s), each sent as Mason's own step timeout, so a script the page never answers ends with an error naming it. A Mason browser has no puppeteer `page`, until the spec is ported (`core/meshSession.ts`): a spec that asks `ctx.browser` for an emulation only CDP gave (`clock` and `beforeLoad`, mason#80; `reducedMotion` and `touch`, mason#79; `observeNetwork`, mason#77; `widest`, mason#68) is Blocked naming the gap before any lease, and one that still reads the page or calls `resize` (mason#68) is Blocked naming the gap when it reaches that call, after the lease and attach. `timeZone` is served when the leased browser already runs in that zone, by any of its IANA names (`US/Pacific` is `America/Los_Angeles`), read after the attach; when it runs in another, the row is Blocked mason#79 naming both zones and the lease is released. Its goldens are the mesh's own class, `chromium-<w>x<h>-<major>-mesh`, with `-gpu` for a browser that renders with a GPU; a page the hub draws at another size than asked blocks the row `mason-gap:browser-resize`.
- A device's own steps are maestro-d commands: `setStatusBar`, `startRecording`/`stopRecording`, `setNetworkConditions`, `setAirplaneMode`, `openLink`, `clearState`, `launchApp`, `keyboardVisible`, `pressKey`. The runner points the app at the stack before the scenario; after its own `clearState`, a scenario calls `pointAtStack` (`rigs/app/pointAtStack.ts`).
- A rig or spec launches the app fresh with `launchAppFresh` (`core/cloudPhone.ts`), never `clearState` itself: a cloud phone (AWS Device Farm, `ctx.cloud(role)`) comes freshly installed and refuses the clear, so its first fresh launch goes without one, and the end-to-end runner keeps off the cloud any spec whose source, or a rig it imports outside `core/`, names `clearState`.
- Which app is in front is a hierarchy assertion: the expected content is on screen, and no node id carries `ctx.app(kind) + ':id/'`.
- A page a device or browser must open (a link destination, a download) is scripted on the stack's pages stand-in, `ctx.stack.control.pages.script({ [path]: { type, body, headers, holdMs, probe } })`, and linked at `ctx.stack.pagesOrigin`. An unscripted path answers a page that prints its own path, query and fragment; `pages.requests(since)` lists what it served.

## The lint

`validate --strict` holds every source file under `tests/` and `rigs/` (`.ts`, `.tsx`, `.js`, `.mjs`, `.cjs`, `.swift`) to the `no-infra` rule: no import of `node:child_process`, `node:net`, `node:http(s)`, `node:os` or `puppeteer` (a type-only one included), no `process.env`, and no hostname, IP address, port literal, device serial or UDID shape, or home path. Mocha unit tests (`*.test.ts`) run on no runner and are outside it. Local work that is not a device step belongs to the assertion layer that owns the comparison: reference images to `visual.reference`, frames and encoding to `video.frames` and `video.encode`.

It also rejects the old vocabulary (`hardware`, `stack: 'seat'`, the service names `api`, `web`, `smtp`, `tess-model`), a role without `simulator`, a spec covering the 3D screens without `gpu`, and an `ask` checkpoint. It skips a rig that no spec reaches and an unconverted legacy module does, until that module's category converts, and prints how many it skipped.

## Checkpoints and goldens

`ctx.checkpoint(id, { expect, readBack, golden, compare, prompt })` states what must be true of the screen. It looks at the device attached or opened last, or at `on`. Layers run in order, and `result.json` records each one's verdict:

1. Invariants, with no opt-out: error text, an empty hierarchy, a blank frame, browser console errors, the app leaving the foreground, and API 5xx. A check the surface cannot make records `not-available`, never a pass.
2. `expect`, maestro-d selectors that must be on screen, or not with `absent: true`, and `readBack`, which throws when what was shown was not saved. `readJson` and `eventually` in `core/readback.ts` help.
3. `golden`, compared against the image the runner fetched for the checkpoint's pin, `goldens/<suite>/<goldenKey>.sha256`, as `<goldensDir>/<goldenKey>.png`. `mask` leaves elements out. Above the default 0.1%, `maxDifferingPercent` needs a `reason`, and lint rejects anything above 1%. A checkpoint with no golden in the directory is `unbaselined` (exit 4), whatever the device answers; a run handed no directory compares against its own empty `<runDir>/goldens`, so each of its golden checkpoints is. The images live on the testing Space, which only the end-to-end runner reads and writes (`run --accept-goldens`); review a golden change as the pin diff, with the before and after the runner writes.
4. `compare: 'ai'` with a `prompt`, a plain statement of what a golden cannot pin (a video frame, live data), which maestro-d's `assertWithAI` answers where the screenshot is taken. `pass` passes; `unsure` is `needs-review`; a `fail` fails the run only once the waterfall has reached the bar in `goldens/judge-bar.json`, and is `needs-review` below it. With `reference`, an earlier screen of the run (a PNG under its run directory, a `takeScreenshot` into `ctx.artifact`, say), the judge sees both screens and the prompt says what must have changed between them and what must not: one check over a before and an after, such as a list that gained a row and kept its place. Jev judges one image, so such a check starts at Claude.

The first two stop the scenario. A golden mismatch fails the run at the end, so one run shows every screen that moved.

The golden store is gone: the runner's `npm run e2e -- judge-eval` scores the judges, and its `goldens` commands keep the goldens and the judge corpus.

## Motion

A change to what a screen already shows animates (the UI state animation rule): a snap, a jump or a one-frame swap is a defect. `core/motion.ts` checks it on the web. `checkMotion(page, label, act, { dir })` installs a sampler in the page that records every named element (a text leaf, a test id, an accessible name, a role) on each animation frame: its box in the viewport, what the viewport and its clipping ancestors leave of it (for a `position: fixed` element, the viewport, or the transformed ancestor that holds it), and its opacity through its ancestors. It waits until nothing has changed for 600 ms (`quietMs`, at most `maxMs`, 6 s), so the first frame is where everything rests, runs `act`, waits again until nothing has changed for 600 ms after `act` returns, and writes `<dir>/<label>.json` with every frame, each holding only the boxes that changed (a second check of the same label in the same directory is numbered, not overwritten). A wait that reaches `maxMs` is recorded in the report's `settled` (`{ before, after }`): when either is false, the first or last frame may be mid-motion, and the flags measured from them (`backwards`, `distort`) may be wrong. The report's `changed` is false when nothing sampled changed after the frame before the action (a change that started after the page settled, or never started): no flags then mean nothing. A throw from `act` still stops the sampler and the screencast. Its flags:

- `snap`: an edge moves more than 8 px between two frames and neither the frame before nor the one after moves the same way (an eased move has frames around its big step). Elements that jumped the same distance in the same frame are one flag (a scroll or a section's jump).
- `backwards`: an edge moves more than 8 px past where it started, away from where it ends (a curve run with negative progress).
- `distort`: a text leaf (an element with its own text and no child elements, with a test id or name or without) drawn more than 8 px outside the sizes from its size before to its size after (a scale transform on a view that changes size); a leaf its container stretches passes through those sizes.
- `pop-in` and `pop-out`: drawn whole at full opacity in the viewport in one frame, from nothing or to nothing; `exit-snap` when its enter had frames in an earlier check given the same `entered` set. Sliding in from off the viewport or from under a clip is a move, which the jump checks judge: an element already on the page counts as drawn whole only once 90% of it is inside both the viewport and its clip. One mounted or unmounted between two frames is whole when 90% of its part in the viewport shows, however far it hangs past the fold, unless it goes on with frames: drawn at under half its largest size and growing (a scale or a height from zero; shrinking on exit), or partly past the viewport and moving (a slide on or off at the edge).
- `swap`: an element's text or name changed at full opacity in one frame (a one-frame swap), the text of an element with a test id or name included; an element that gains text where it had none pops in, and one that loses it pops out.
- With `reducedMotion: true`: a move is allowed while the element is faded (a cross-fade), and `reduced-slide` flags a slide of more than 40 px at full opacity.

A flagged check also writes `<label>-strip.png`, the screencast frames around each flag (`stripError` in the report says why one could not be drawn). `strict: true` throws a `MotionError`; `ignore` drops a flag that names only known elements outside the change. A spec's `ctx.browser` page is one; acting stays a maestro-d step inside `act`.

`npm run -s motion-check -- <job.ts> [--out <dir>] [--mode motion|reduced|both]` runs a job file in a local Chrome: its default export (`MotionJob` in `core/motionCli.ts`) names a `url` (a pool stack, a seat, or a screen bundled with a fake client), an optional `setup`, and `steps`, each with a `label`, an optional `prepare` that reaches the state and an `act` that makes the change; each callback is given puppeteer's `Page`. Each step runs with motion on and with `prefers-reduced-motion: reduce`, each mode in its own page in a fresh browser context, so cookies and storage one mode's steps leave never reach the other's, and a mode's steps share one `entered` set. A page that cannot be opened or set up is an error for its mode, and the other mode still runs. It writes the reports under `--out` (default `motion-check/<time>`, which git ignores), with a `summary.json`; a step's line and its summary entry say when the page never settled. A step whose action changed nothing the sampler saw is an error, not clean. It exits 1 when anything is flagged, 2 when a step could not run or changed nothing. It drives a browser flat out, so it runs on a test machine (a Mason test machine, an e2e node); on a Mac it refuses unless `MOTION_CHECK_LOCAL=1`. It installs puppeteer's Chrome first when it is missing (the checkout's `.npmrc` keeps `npm ci` from downloading it) and runs it without Chrome's sandbox as root, or with `MOTION_CHECK_NO_SANDBOX=1` where the system keeps an unprivileged user from the sandbox (a launch error about the sandbox names it). Inside a spec, `checkMotion` runs where the runner put the browser. Run it before QA for every state change a plan's UI changes table names, and fix what it flags.

## Proving a test catches failures

`faults/catalogue.ts` lists every fault, each applied from outside the app, and the layers meant to catch it. A spec names the faults it must catch in `faults`. The end-to-end runner's `run <file> --fault <fault>` sets the fault (a proxy fault on the stack's fault server, a style fault on the page, `app-crash` as maestro-d `stopApp`) before the scenario, clears it after, and appends the result's row to its ledger; it exits 0 when the scenario went red under the fault and records which layer turned it red. A test that merely crashed is `test-crash`, which no fault expects. `npm run -s e2e -- scorecard --ledger <path>` counts those rows.

Once a category leaves `pendingCategories` in `legacy.json` (an ordered subset of `MODULES` in `core/modules.ts`), `validate` fails unless its specs name every fault, or `EXCUSED` in the catalogue says why one cannot reach it. Schedule, umpires and playback have left it, so they are held to the full catalogue.

The stream faults, `frozen-video` and `no-audio`, are applied by the fault server to the HLS the API answers (`faults/streamFaults.ts`): `frozen-video` serves a player its first segment and holds the rest, `no-audio` strips every track but the video one. Each rewritten piece is served under an HMAC of its index, which only a playlist that named it carries, and ends in its file's name; the fault server keeps every piece of a playlist while it is in use, and drops a playlist's pieces only once it has gone untouched for two fault changes and two hours. Runs that share a stack share its fault: setting the fault already set changes nothing, and once it is cleared a piece a player already knows is served as it came, never a 404. A `VideoCheckError` from `core/video.ts` (a picture that never starts, a picture that stops, an audio track that decodes nothing) is the `video` layer.

## Worlds, accounts and mail

A scenario never shares data with another. `ctx.fixture(name)` seeds a scripted world on the stack through its seed route, under its own nonce; the manifest it returns, with its passwords, stays in the scenario's memory. Worlds live in `src/server/dev/fixtures/`. A dump world (`fixtures/dumps/<world>.dump` with its `<world>.accounts.json`) is restored by the runner before the scenario, and `ctx.account(role)` is its committed testing account.

```sh
npm run fixtures -- <world> --json --mailbox <mailbox>
```

The script refuses unless `serverConfig.testSettings` is true, which production never sets, and refuses a database holding any address but a `+` address on the mailbox or one on `example.test`.

- `ctx.signIn(role)` uses the surface's real password form, and sends no mail. It fails unless the person ends up signed in.
- `ctx.address(label)` returns a fresh `+` address on the test mailbox: the label, then the run's nonce and the call's count, so every call gives a new one (`ctx.address('invite')` twice is two addresses). Keep the one you were given to type it in or read its mail. Lint rejects any other address in a test, unless it is on `example.test` in a spec marked `sendsNoMail: true`.
- `ctx.mail(address, from, { since? })` waits for what the app really sent, read from the stack's mail capture, and answers the newest message from `from` at or after `since` (the attempt's start by default; pass the first one's `at + 1` to wait for a second code). Nothing it reads goes to the run directory.

## Media on the stack

A scenario never reaches a stack's Space itself, and runs FFmpeg only through `core/video.ts`, with the FFmpeg the runner hands over: short clips and fixtures it sends or uploads (`encode`, `hlsFixture`, and `runFfmpeg` for one the stack's `clip` action cannot make, such as the sponsor reel under its rate cap; `clip` caps at 6 Mbit/s) and decoding recordings (`frames`, `decodeFirstFrame`). The stack's media work goes through `ctx.stack.control.remux({ action, ... })`, on the stack, and `stackMedia(stackControl(ctx))` (`rigs/media/stackSpace.ts`) is its client. Never encode a long recording on a stack: ten FFmpegs on one starved its Caddy and API (S20). The long media come from the **stack-media catalogue** instead, encoded once on a Mac and kept public in the dev Space under `e2e-fixtures/stack-media/<sha256 of its index.json>/`. `faults/mediaCatalogue.json` names that prefix but no bucket, a cloud resource's name: the stack's fault server takes the dev Space's bucket from `E2E_MEDIA_BUCKET` in its environment, which the runner's stack (`runner/stacks/pool.mjs`) writes into `faults.env`, and answers 501 without it.

| Action              | Asks                                                           | Answers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------- | -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `test-pattern`      | `{ gameId, label, startAt, title?, seconds?, layout?, wait? }` | One angle (`Primary`, `Home`, `1st`, `3rd`) of the test pattern (`rigs/playback/testPattern.ts`: 1080p60 HEVC at about 4 Mbit/s, keyed every 2 s, 5630.3 s, the frame counter, the angle's name and the media clock burned in) as a ready program video of the game: its objects copied into the stack's Space and its row written. `layout` is `segments` (an upload's today: a secret path, public pieces; the default) or `single-file`. A ready program video of the game with that title is answered as it is. → `{ videoId, layout, durationSec, bytes, objects, reused, staged, copied }`            |
| `test-pattern-live` | `{ url, label, seconds, mode?, size?, fps? }`                  | The angle sent to the camera's app and key on the stack's own RTMP port, answered once FFmpeg has sent pictures. `copy` (the default for a catalogue angle) sends the catalogue's encode as it is, with no encoding; `encode` draws and encodes it with libx265 ultrafast under `nice` on three threads, at `size` and `fps` (640x360 at 30): about 1.8 vCPUs while it sends, so one encoded angle per 4-vCPU pool stack, and four live angles only by `copy` (1.5% CPU each). `broadcast-status { id }` and `broadcast-stop { id }` take its id. → `{ id, mode, label, t0, events, stderr, exit, queued }` |
| `recording`         | `{ gameId, title, startAt, seconds, wait? }`                   | The catalogue's recording (640x360 30 fps H.264 and a tone, an hour) cut to `seconds` without encoding and taken in by the app's own `ingestVideoFile`, as an upload is, so the game gets its sponsor logos. → `{ videoId, durationSec, bytes }`                                                                                                                                                                                                                                                                                                                                                            |
| `media-job`         | `{ id }`                                                       | A `wait: false` action's `{ state, done, total, result?, error?, updatedAt }`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `still`             | `{ width, height, source, path }`                              | A PNG of a lavfi source (`color=c=orange`, `testsrc2`, `smptebars`, …) on the pages stand-in. → `{ path, bytes }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `clip`              | `{ width, height, fps, seconds, path, sound? }`                | An H.264 MP4 of the moving pattern (up to 600 s), with a tone unless `sound: false`, encoded on the stack under `nice` on two threads, at most 6 Mbit/s. → `{ path, bytes }`                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `blob`              | `{ bytes, path }`                                              | A file of that many zero bytes, for a size limit. → `{ path, bytes }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

- **Copies, not encodes.** The first `test-pattern` of a layout and angle on a stack copies the catalogue's objects into the stack's Space under `e2e-media/<sha256's first 16>/` (a CopyObject across buckets, or a read and a put when the stack's key may not read the dev Space); every video then copies them within the stack's Space, which its key always may.
- **Waits on progress, not a clock.** The client asks `test-pattern` and `recording` with `wait: false` and polls `media-job` until it is done; it gives up only when the job has stood still for five minutes (`untilMediaJob`). Called directly without `wait: false`, they answer when done, inside the remux route's 21-minute control timeout.
- **Sponsor recordings.** `recordGame(stackControl(ctx), { gameId, startAt, angles? })` (`rigs/media/sponsorRecordings.ts`) records each angle through `recording`.
- **Making the catalogue.** On a Mac, with an FFmpeg that has drawtext and VideoToolbox (the pinned build in `~/.local`), in a scratch directory outside git and any synced folder (about 25 GB): `node -r sucrase/register e2e/faults/stackMediaCatalogue.ts encode|package|upload|verify --dir <dir> --ffmpeg <ffmpeg> [--keys <dev Space keys file>]`. `upload` rewrites `faults/mediaCatalogue.json`; commit it.

## Request rules and the recording

The stack's fault server (`faults/server.ts`, the proxy in `faults/proxy.ts`) sits between Caddy and the API, so it sees every API request and every `/socket` upgrade. It applies request rules and keeps a recording of the chat's traffic.

### Request rules

A **request rule** (`faults/requestRules.ts`) fails, empties, defers or holds one kind of request: who sent it, in which conversation, and how often. A spec installs one through `ctx.stack.control.call`:

```ts
const { rule } = await ctx.stack.control.call('PUT', 'rules', {
  person: viewerId,
  conversation: conversationId,
  class: 'send',
  action: 'hold-then-fail',
  holdMs: 30000
})
// ... the app sends; the POST is held ...
await ctx.stack.control.call('POST', `rules/${rule.id}/release`)
await ctx.stack.control.call('DELETE', `rules/${rule.id}`)
```

| Route                            | Answer                                                       |
| -------------------------------- | ------------------------------------------------------------ |
| `PUT /__e2e/rules`               | `{ rule }`, with its id (`r<n>`), `matched: 0` and `held: 0` |
| `GET /__e2e/rules`               | `{ rules }`, each with its live `matched` and `held` counts  |
| `POST /__e2e/rules/<id>/release` | `{ settled }`: settles what it holds now; the rule stays     |
| `DELETE /__e2e/rules/<id>`       | `{ cleared: [id], settled }`                                 |
| `DELETE /__e2e/rules`            | `{ cleared: [ids], settled }`, every rule                    |

A rule is `{ class, action, person?, conversation?, beforeAtMost?, times?, holdMs?, status?, code? }`. `class` names the request (`REQUEST_CLASSES`):

| Class                          | Request                                                                                  |
| ------------------------------ | ---------------------------------------------------------------------------------------- |
| `send`                         | `POST /api/v1/chat/conversations/:c/messages`                                            |
| `history`                      | `GET /api/v1/chat/conversations/:c/messages`, any query                                  |
| `history-page`                 | the same with a `before` query, an older page; `beforeAtMost` narrows it to `before ≤ n` |
| `preferences`                  | `PATCH /api/v1/chat/conversations/:c/preferences`                                        |
| `epochs`                       | `GET /api/v1/chat/conversations/:c/epochs` with `boxesAfter`                             |
| `epoch-post`                   | `POST /api/v1/chat/conversations/:c/epochs`                                              |
| `attachment`                   | `GET /api/v1/chat/attachments/:id`                                                       |
| `person-by-slug`               | `GET /api/v1/users` with `slug`: the mention picker's lookup of a whole slug             |
| `player`                       | `GET /api/v1/players/:id`, any query: the read behind a Player page                      |
| `dm-reach`                     | `GET /api/v1/chat/dm-reach`: whether the reader may message a person                     |
| `dm-start`                     | `POST /api/v1/chat/dms`: a conversation started from a Message pill or New message       |
| `roles`                        | `GET /api/v1/me/roles`, which decides the Player page's gear and Walk-up                 |
| `player-guardians`             | `GET`, `POST` and `DELETE` under `/api/v1/teams/:id/players/:user/guardians`             |
| `event-replies`                | `GET /api/v1/events/:id/info`                                                            |
| `event-reply`                  | `PUT /api/v1/events/:id/rsvps/:user`                                                     |
| `sponsor-rows`                 | `GET /api/v1/sponsor-rows`                                                               |
| `player-highlights`            | `GET /api/v1/players/:id/highlights`                                                     |
| `player-stats`                 | `GET /api/v1/players/:id/stats`                                                          |
| `player-save`                  | `PUT /api/v1/teams/:id/players/:user/settings` and `/api/v1/players/:user/settings`      |
| `person-age`                   | `PUT /api/v1/people/:user/age`, which saves a birth month                                |
| `group`                        | `GET /api/v1/teams/:id`, `/seasons/:id` or `/leagues/:id`, not `/teams/search`           |
| `person-page`                  | the same with `/people/:user`                                                            |
| `team-games`                   | `GET /api/v1/teams/:id/games`                                                            |
| `standings`                    | `GET /api/v1/seasons/:id/standings`                                                      |
| `scope-invites`                | `GET /api/v1/invites`                                                                    |
| `follows`                      | `GET /api/v1/me/follows`                                                                 |
| `follow`, `unfollow`           | `PUT` and `DELETE /api/v1/me/follows/:kind/:id`                                          |
| `role-give`                    | `PUT /api/v1/manage/:kind/:id/people/:user/roles/:role`                                  |
| `group-save`                   | `PUT /api/v1/groups/:kind/:id`                                                           |
| `group-people`                 | `GET /api/v1/manage/:kind/:id`                                                           |
| `game-requests`                | `GET /api/v1/game-requests`                                                              |
| `safesport-save`               | `PUT /api/v1/manage/league/:id/safesport`                                                |
| `umpire-save`                  | `PUT /api/v1/leagues/:id/umpire-settings`                                                |
| `person-remove`                | `DELETE /api/v1/manage/:kind/:id/people/:user`                                           |
| `participation-end`            | `DELETE /api/v1/seasons/:id/memberships/:team`                                           |
| `parent-leave`                 | `PUT /api/v1/parent-links`                                                               |
| `relationship-request`         | `POST /api/v1/relationship-requests`                                                     |
| `account`                      | `GET /api/v1/me/account`                                                                 |
| `account-save`                 | `PUT /api/v1/me/account/name`, `/photo`, `/password` and `/emails/primary`               |
| `account-code`                 | `POST /api/v1/me/account/password/reset`, `/emails/request` and `/emails/confirm`        |
| `account-delete`               | `DELETE /api/v1/me/account`                                                              |
| `chat-blocks`, `chat-unblock`  | `GET /api/v1/chat/blocks`; `DELETE /api/v1/chat/blocks/:user`                            |
| `affiliations`                 | `GET /api/v1/me/affiliations`                                                            |
| `api-keys`, `api-key-delete`   | `GET /api/v1/me/api-keys`; `DELETE /api/v1/me/api-keys/:id`                              |
| `user-directory`               | `GET /api/v1/users` with `view`                                                          |
| `user-administration`          | `GET /api/v1/users/:id/administration`                                                   |
| `node-logins`, `node-sessions` | `GET /api/v1/node/logins`; `GET /api/v1/node/sessions`                                   |
| `socket`                       | the upgrade of `/socket`; it takes only `fail`                                           |

- `person` is a user id: the rule matches only requests whose session (bearer token, else the session cookie) is that user's. The fault server asks the API's `/api/v1/auth/me` with the request's own credentials, and remembers the answer for a minute; requests with the same credential that arrive while it asks share that one question. A request it could not name (the API refused, failed or timed out) has no person and meets no person's rule. `conversation` matches only that conversation's path.
- `action`: `fail` answers `status` (400–599, 503 by default) with `{ code, message }`, `code` an API error code (`internal` by default, as a real server failure reads); `empty` answers 200 `[]` (`history` and `history-page` only); `defer` holds the request until the rule is released or cleared, then forwards it; `hold-then-release` holds it for `holdMs`, or until released or cleared, then forwards it; `hold-then-fail` holds it the same way, then fails it.
- `times` (1–100) is how many requests the rule claims; without it the rule applies until cleared. `holdMs` (1–600000) bounds a hold; a hold without it ends at 600000 ms.
- Rules match in the order they were installed, and the first live one wins. Clearing a rule settles what it holds by its action. A held request whose client goes away is dropped, never forwarded.
- The harness keeps the id of each rule a run installs through `ctx.stack.control` until the run deletes it, and deletes the ones left when the run ends, however it ends, so a run that dies before its own clear leaves no rule on the stack. It never deletes another run's rules (`DELETE /__e2e/rules` would), and counts a 404 as already gone. A spec deletes its own rules by id, as above; `DELETE /__e2e/rules` is an escape hatch for a stack no other run is using.
- The rules run after the scoring outage and the event gates, and before the read delay. A request a gate lets through meets them too.

Chat fault relays and per-person gates build on this interface rather than a second proxy: they map onto the existing classes and actions, as the chat fault relay below does. A new class goes into `REQUEST_CLASSES` only when no existing one fits.

### The recording

The fault server always records (`faults/chatRecording.ts`). It keeps the newest 20,000 events, each numbered by `event`, which rises by one across the whole server, with `at`, `type`, `actorId` (the person who asked, or `null`) and, where the path names one, `conversationId`. Every answer carries `firstEvent`, the oldest number it still holds: a spec that needs every event since some `lastEvent` fails when `firstEvent` is past `lastEvent + 1`, since the ones between fell off the cap. The conversation fixture's snapshot (`rigs/chat/fixtureProxy.ts`) does this for every `afterEvent` it handed out. A spec reads the events after the last one it saw:

```ts
const { lastEvent } = await ctx.stack.control.call('GET', 'recording')
// ... the app asks for an older page ...
const { events } = await ctx.stack.control.call(
  'GET',
  `recording?after=${lastEvent}&person=${viewerId}&type=history-page`
)
```

| Route                                                        | Answer                                                                           |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| `GET /__e2e/recording?after=<n>&person=&conversation=&type=` | `{ events, lastEvent, firstEvent }`: the events numbered above `after`, filtered |
| `GET /__e2e/recording/sockets?person=`                       | `{ sockets }`: the sockets open through the proxy now                            |

| Type                   | When                                                               | Fields                                                                                                                                                                                                                                                                                                               |
| ---------------------- | ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rule-matched`         | a rule claims a request                                            | `ruleId`, `action`, `class`, `method`, `path`, `query`                                                                                                                                                                                                                                                               |
| `rule-settled`         | a held request is settled, or its client closes                    | `ruleId`, `class`, `by` (`release`, `clear`, `hold`, or `closed` when its client left first), `outcome` (`forwarded`, `failed`, `closed`), `status` (when failed)                                                                                                                                                    |
| `history-page`         | a `history` request is answered, by the API or an `empty` rule     | `query`, `status`, `rows` (`id`, `seq`, `kind`), `empty`, `operationsOnly` (rows, none a `post`), `injected` (by a rule)                                                                                                                                                                                             |
| `media-request`        | an `attachment` request                                            | `method`, `path`                                                                                                                                                                                                                                                                                                     |
| `person-lookup-failed` | the API named no person for a request's session (`actorId` `null`) | `status` (the API's, or `null` when it never answered), `reason` (`status <n>`, `no user id`, `timeout`, or the connection error's code), and the request it was for: `class`, `method`, `path` and, where the path names one, `conversationId` (the first request, when several with one session shared the lookup) |

- A `person-lookup-failed` event names no person, so a read filtered by `person=` never shows it; read by `conversation=` (or unfiltered) to see why a person's rule missed.
- `query` is the request's parsed query: `before`, `after` and `limit` as numbers when the URL has them, any other parameter as its string, and `{}` for none.
- To read a history page, the proxy keeps a copy of the API's JSON answer, up to 2 MiB, as it sends the same bytes on. A longer or non-JSON answer streams through unrecorded; a JSON one that does not parse records its `status` with no `rows`.
- A socket (`faults/socketFrames.ts` decodes its frames as they pass, changing nothing) is `{ connectionId, actorId, path, status, openedAt, clientPayloadBytes, serverPayloadBytes, chatMessageHints }`. `status` is 101, or the upstream's refusal, which carries no payload bytes. Only text and binary frames count; ping, pong and close do not. Each `{ type: 'chat', conversationId, seq, kind }` frame the server sends adds a hint. A socket leaves the list when either side closes.

## The chat fault relay

`rigs/chat/chatFaultRelay.ts` holds, fails, delays or empties one person's chat requests in one conversation, in the legacy relay's vocabulary, on the stack's fault server. `chatFaultRelay(ctx.stack.control, actors)` names each actor (a `userId` and a `conversationId`); `control([actor, action, gateId, delay?])` installs one request rule (`PUT /__e2e/rules`) for it, and `control(['clear'])` deletes every rule the relay installed, which settles what each holds by its action. A stack with no control routes, or whose fault server has no request rules, blocks the scenario.

| Action                               | Class          | No delay | With a delay (ms, up to 60000) | Claims | Audit `mode` |
| ------------------------------------ | -------------- | -------- | ------------------------------ | ------ | ------------ |
| `send`, `failure`, `pending-failure` | `send`         | `fail`   | `hold-then-fail`               | 1      | `failure`    |
| `success`, `pending-success`         | `send`         | refused  | `hold-then-release`            | 1      | `success`    |
| `page`                               | `history-page` | `fail`   | `hold-then-fail`               | 1      | `failure`    |
| `empty`                              | `history-page` | `empty`  | refused                        | 1      | `empty`      |
| `delay`                              | `history-page` | refused  | `hold-then-release`            | 1      | `success`    |
| `history-delay`                      | `epochs`       | refused  | `hold-then-release`            | 1      | `success`    |
| `history-failure`                    | `epochs`       | `fail`   | `hold-then-fail`               | 1      | `failure`    |
| `history-outage`                     | `epochs`       | `fail`   | `hold-then-fail`               | 100    | `failure`    |
| `epoch-delay`                        | `epoch-post`   | refused  | `hold-then-release`            | 1      | `success`    |

A failure answers 503 with the code `internal`, as a real server failure does. A `gateId` is used once per relay. `audit()` answers the relay's rows from the fault server's recording, in its event order: a consumption carries `method`, `mode` and the claims left (`remaining`), a settlement carries `event` (`delay-released`, or `closed` when the client went away first) and its `outcome`. Rows hold ids, counts, methods and times, never a message body. The relay reads only the events since its first gate, and `audit()` fails when the recording no longer holds the oldest of them, rather than count from what is left. `lookupFailures()` names each request since the first gate whose session the fault server could not name (`person-lookup-failed`): such a request meets no person's rule, so a wait for a gate names them when it gives up.

- **A rule matches a person, not a device.** Every client the scenario runs for that person counts, so a spec keeps its own clients for the faulted person off the ruled class while a rule is live.
- **A chat engine reads `history-page` too.** The class goes by the query, not the caller: any `GET` of messages with `before` is `history-page`. A running chat engine sends `after` and `before` together when it catches up after a socket alert, and `before` alone when it opens a conversation it has not synced, so a person's harness engine left running can claim a `history-page` rule. A spec stops that engine (`world.away`) before such a rule, or makes sure nothing reaches it (no post, no alert) while the rule is live. A harness client's `chatMessages` with no `before` is `history`.
- **`held(gateId)`, not clocks.** Audit rows carry the stack's clock as `stackAt`, for the record only. To prove an action happened while a request was still held, read `held(gateId)` right after the action, or, when the request may be claimed after it, check the audit has no settlement for the gate yet. Never compare a row's time with `Date.now()`.
- **Clear in `finally`.** A scenario clears in its `finally` too; a second `clear` sends nothing, and the audit still answers the cleared gates' rows.

## Assessment and draft coverage

`npm run coverage.assessmentsDraft -- unit` measures the unit tests of the lines this branch changes since it left `develop`, and fails under 90%. `-- combined` adds the integration tier and holds each changed production file and the total to 95%.

## Phone tab bar

`npm run coverage.tabBar` measures JavaScript unit tests and the hosted tab-bar XCTest suite. Set `TS_TAB_IOS` to your task simulator, or pass `-- --js-only` for the JavaScript gate. Each changed production file and the total must reach 90% in unit tests and 95% after combining measured counters. A unit run reaching both thresholds needs no additional fixture.

To include integration or XCTest measurements, run a collector on the same revision. Each successful invocation prints a fresh `measured.json` file. Supply each file through `--supplement` when running the gate. The examples use an owned simulator.

```sh
node scripts/tab-bar-collect-coverage.mjs node node_modules/.bin/mocha -r sucrase/register --timeout 60000 src/server/tess/sitemap.integration.test.ts
node scripts/tab-bar-collect-coverage.mjs xctest TeamStationTests/GlassViewTests
npm run coverage.tabBar -- --supplement "$JS_RECEIPT" --supplement "$NATIVE_RECEIPT"
```

The XCTest mode accepts `TS_TAB_DERIVED_DATA` for your run's build cache.
