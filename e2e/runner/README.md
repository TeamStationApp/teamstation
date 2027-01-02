# The end-to-end runner

TeamStation's end-to-end tests hold app navigation, their declared needs and
their expected results. Everything about where a test runs is here: the
pool stacks, the devices on Mason's nodes, this machine's browser, the app
builds, the goldens and the caller's secrets.

The runner runs the checkout it is in. It lives in `e2e/runner/`, has its
own packages (`npm run e2e.install` installs them), and every command runs
from the TeamStation checkout through `npm run e2e`, which forwards
everything but its authoring commands to `node e2e/runner/cli.mjs`. It
loads this checkout's own harness (`e2e/core/harness.ts`) and specs, so
the handover has no version. `--checkout` is refused on every command
(`the runner runs the checkout it is in: cd to <path> and run npm run -s
e2e there`, exit 2), as is a test file in another checkout: to run an
older commit, check it out, and that commit's runner runs it. A spec or rig
never imports the runner (`no-runner-import`, `npm run -s e2e -- validate
--strict`); the runner reaches `e2e/core` through `load.mjs` alone.

```
npm run e2e -- run e2e/tests/<category>/<feature>/<behaviour>.e2e.ts \
  [--scenario s] [--surface s] [--stack <id | <pool name>>] [--fault <fault>] \
  [--stage <stage>] [--accept-goldens <checkpoint>…] [--label <label>] \
  [--build-ref <branch or commit> [--app-at-build-ref]] \
  [--run-dir <dir>] [--artifacts <dir>] [--keep-screens] \
  [--stack-handle <file>] [--run-id <id>] [--exclude-devices <id>@<node>,…] \
  [--allow-cloud] [--dev-space <bucket>/<region>] \
  [--lease [<role>=]<lease id>:<device id>@<node>]… \
  --app <kind>=<app id>… [--secrets -]
```

1. It imports the test file and this checkout's `e2e/core/harness.ts`
   through the checkout's own sucrase (`load.mjs`); a test file in another
   checkout is refused (exit 2), one in none is a harness error (exit 3).
2. It reads the spec's needs through the harness's `normalizedNeeds`.
3. It checks the caller's DigitalOcean key, fetches the testing secrets
   the scenario needs that the caller did not hand over from Mason by name
   (see "Secrets"), checks the app ids and declared secrets, then fetches
   the scenario's pinned goldens from the testing Space, before it asks
   for anything: only the pins of the row's own surface, and for a mesh
   browser row only the mesh class at `GOLDEN_CHROMIUM_BUILD` of the row's
   GPU class (`goldens.mjs` pinFitsRow): `-mesh-gpu` for a need with
   features, which always gets a GPU browser, plain `-mesh` for a generic
   one, which never does (`meshBrowsers.mjs` takesGpuBrowser). A screen
   with no pin at that build takes the nearest older build's of the same
   class instead (`goldens.mjs` pinsForRow), which the harness compares it
   with. A pin of
   the other GPU class is neither fetched nor blocking. A kept pin no
   stage holds is written as `goldens-in/<goldenKey>.missing` (the
   scenario's markers from an earlier run into the same directory are
   removed first). A missing pin of the row's mesh class blocks the run
   here, before anything is procured, since a mesh browser's class is
   known now; a device class is known only once the harness reads the
   device, so only a compare against that key is Blocked by it.
4. It procures: the stack `--stack` names, the one whose handle
   `--stack-handle` gives (a sweep's, which the sweep owns; such a run needs
   no DigitalOcean key, and the Mason target only for a device role or a
   testing secret it was not handed), or a pool stack it brings up
   (labelled with the checkout's branch, in the dev Space `--dev-space`
   names, else Mason's `DEV_SPACE`: see "Stacks") and takes down after; per role a
   free physical device on a Mason node (see "Devices through Mason"), else
   a simulator where the spec allows one,
   else it waits `deviceWaitMinutes` (`deviceWaitBeforeStackMinutes`, 40, for
   its first device when its stack comes after them) and blocks (a device another holder
   leases between the listing and the run's lease, `DEVICE_IN_USE`, is
   passed over for the next free match, else the role
   goes on as though none had been free), or, for a role `--lease` names,
   the device its caller already holds (see "A lease the caller holds");
   the Mason build of the
   caller's app id made at exactly the commit the stack runs (with no stack,
   the checkout's; with `--app-at-build-ref`, the one `--build-ref` names),
   looked up on `--build-ref`, else the checkout's branch, else that commit
   (see "What `--build-ref` names"), with the build key (see "The build key"). When Mason has no build of that commit (refs with no
   build, or whose builds are all at other commits), the runner requests one (see
   "Requested builds"), follows the run until Mason lists its build of the
   app for the platform (never waiting for its other stages) and installs
   that build.
   Each ref's lookup lists the
   newest 500 builds, the most Mason's builds API answers (it takes no
   commit to ask by and no cursor). With none at the commit on any ref, a
   full answer for a branch a request could go on (unless a variant's build at
   the commit was listed, so the listing reached it), or for a commit with no branch to ask after it,
   is a harness error that says so, since the build may be older than that,
   and requests none. The
   run logs the server's commit, the app's and the checkout's. It is installed by the device's own node (on a leased device
   that holds a newer build, which Android refuses as a downgrade, after
   an uninstall of that app id), then `clearState`, the develop build's
   server link (`teamstation-develop://server?origin=…`), `killApp` and
   `launchApp`, so the app's fresh launch talks to the stack; and a
   browser row's browsers, leased from the Mason mesh through the same
   target (`meshBrowsers.mjs`): the free `platform web` browser carrying
   every feature the need names (`gpu`; `videoDecode` for video or a
   codec; `hevc`; `networkLog`, which none lists yet), the fewest other
   features first, never an excluded one. The runner requires a GPU browser
   for a row with features (a video row never takes a decoding browser
   without `gpu`) and never gives a GPU browser to a generic row (its pixels
   differ), which a row that needs only `networkLog` stays. The mesh is asked before
   the stack is made, and the first browser is leased before the scenario
   starts, so a row the mesh cannot serve is Blocked
   `runner:needs-mason-browser:<features>`, naming the mesh's browsers,
   and `gpu` when that is all one of them lacks; the harness leases each
   further `ctx.browser()`
   from the same pool. A golden row (a pin of the mesh class, `…-mesh` or
   `…-mesh-gpu` of any build, under its scenario, or a run or sweep that
   accepts goldens, `goldens.mjs` goldenRows) takes only a browser of
   `GOLDEN_CHROMIUM_BUILD`, the one Chromium build its `-mesh` pins were
   taken on, read from the browser's `model`: it waits for one as for a
   held browser, never takes another build, and is Blocked
   `runner:needs-mason-browser:<features>@chromium-<build>` when none
   frees in time. A pin of another class (a Mac's `-mac`, say) no mesh
   browser matches, so it makes no golden row: such a row leases any
   build, its captures are unbaselined, and the run says it has no
   `-mesh` pin. Every lease the run takes is renewed while it is held
   and released when its session closes or the run ends (a caller's
   lease is neither renewed nor released); the handoff's
   `browser` is `{ placement: 'mesh', device, features, version }`, and
   `result.json`'s `runner.browser` names the first. No browser row starts
   a browser on this machine. A leased device that another session
   (a hub's own, say) has attached is `blocked: device <id> is attached by
another session`; the runner never detaches it (under a caller's lease
   it closes that session first).
5. It writes the handover (see "The handoff and the handover"), calls
   `runScenario(spec, scenario, handoff, { maestro })` with its own
   connected client, then releases everything in `finally`: the handover's
   files go, and the environment it set comes back as it was. The run's
   `result.json` gets `runner.shortfalls` and its `run.log` ends with a
   **Mason shortfalls** section (see "Mason shortfalls").

## The handoff and the handover

The handoff has no version: the runner and the harness are the same
checkout. A pool stack's handoff names `stack.handle`, the path of the
stack's handle file (never its contents); the harness reads the stack's
machine and database through it. It
carries `target` (the Mason target's origin, never its key; `''` when the
surface has no device role), `surface`, `devices` (each `{ id:
'<udid>@<node>', deviceClass, real, cloud?, webcamCrop? }`, `webcamCrop`
the device's crop as Mason lists it: a `bench-webcam` role on a device
without one is Blocked `mason-gap:webcam-crops`), `apps`, `browser?`,
`stack`, `secrets` (the spec's declared ones), `fault?`, `aiBudgetUsd`,
`goldensDir?`, `runDir`, `tools` (`{ ffmpeg, ffprobe, tesseract }`, by
path) and `settings` (`{ mailbox, seats, seatCommand, seatManifest,
judgeBudgetUsd, gogEnvFile?, webcam?: { url } }`).

The handover (`handover.mjs`) is what TeamStation's own code reads:
`<runDir>/handover.json`, mode 0600, with the target, the tools, the
settings, and the testing secrets the spec declares, and no other (`exec`:
those its command names or is handed); the gog keyring goes to `<runDir>/gog-keyring.env`
(0600), which `settings.gogEnvFile` names. Both go when the run ends, as a
stack's handle goes when the stack is down: the one approved exception to
deleting a computed path (`ownFiles.mjs` removeOwnFile), held to a plain
file name the runner wrote, directly in the directory it made, resolved
with its links and never itself a link, so nothing outside the run's own
files (another run's included) can be removed. While the scenario runs, and for
every process the harness starts, the environment holds `TS_E2E_HANDOVER`,
`MASON_CLI_ROOT`, `MASON_CLI_BIN`, the run's Mason homes (`MASON_DAEMON_HOME`,
`MASON_CONFIG`, and `TS_E2E_MASON_HOME`, the HOME a `mason` client command
such as `mason ssh` runs with), `MASON_DAEMON` (the run's local daemon), `TS_E2E_FFMPEG`,
`TS_E2E_FFPROBE`, `TS_E2E_TESSERACT` and, only for a run that needs the
Mason client (a device role, or a pool stack whose machine its rigs reach
by `mason ssh`), `MASON_URL` and `MASON_API_KEY` (a caller's are taken
away for a run without them). The
runner never sets, overrides or unsets `TS_FFMPEG`, `TS_FFPROBE`,
`TS_TESSERACT` or `PATH`: a caller's pinned FFmpeg reaches the harness as
it was. Both files are deleted when the run ends, fails or is stopped.

```
npm run e2e -- exec [--secret-names a,b] [--secrets -] [--run-dir d] -- <command…>
```

runs one command with what a run hands over: a run directory (printed;
`--run-dir`, else `exec-<id>` under the runs directory), the testing
secrets `--secret-names` names (fetched from Mason, which needs a target:
Blocked without one) or `--secrets -` hands on stdin, the handover file and
environment. It runs the command in its own process group and passes
SIGINT and SIGTERM on to it once (a terminal's Ctrl-C reaches exec alone), deletes the
handover's files, and exits with the command's code (128 + the signal's
number when one ended it). Without `--secret-names` a target is used only
when one resolves; with none the handover's `target` is `''` and no
`MASON_URL` or `MASON_API_KEY` is handed. It is how TeamStation's own tools
run with what the runner hands over (`npm run test.models`).

## Tools

ffmpeg, ffprobe and tesseract come with the runner's packages and are handed by path, never
looked up on `PATH` (`tools.mjs`): ffmpeg from `ffmpeg-static` 5.3.0 (its
install script allowed in `package.json` `allowScripts`), ffprobe from
`ffprobe-static` 3.1.0, and tesseract as `tools/tesseract.mjs`, an
executable that answers `tesseract <image> stdout [--psm n] [-c
tessedit_char_whitelist=…]` with `tesseract.js` 7.0.0 and the English data
of `@tesseract.js-data/eng` 1.0.0 from node_modules (no network), its cache
in the state directory. `checkTools()` (run by `doctor`) checks ffmpeg's
`drawtext` filter, its `h264_videotoolbox` encoder on macOS, `ffprobe
-version`, and the shim reading `42` from `test/fixtures/digits-42.png`; a
failure is a harness error naming the tool and the capability.
`ffprobe-static` 3.1.0's `darwin/arm64` binary is an x86_64 build, which a
Mac without Rosetta cannot run: there the check fails naming ffprobe.

## Mason shortfalls

Mason is meant to be the only tool. Until it is, `shortfalls.mjs` holds
the committed table of what a scenario uses that Mason does not give it,
each row with the rule that derives it from the scenario's needs and a
suggested Mason issue: `gog` (a mail fixture), the seat command (a seat
stack or fixture; seats are an allowed exception, still listed), `swift`
(a role that needs `video`, on macOS), the native simulator and emulator
tools (a legacy spec, or a simulator or emulator role), `createdb`,
`dropdb`, `psql` (a legacy spec on the legacy local stack), `pg_dump`,
`pg_restore`, `psql` (a dump world), `rsync` over OpenSSH's `ssh` (a
streaming spec, which mirrors its HLS tree that way; a pool stack itself
is a Mason test machine reached by `mason ssh` and `mason scp`, so adds
none), and each
`mason-gap:<capability>` a Blocked reason names (`js-client-target`,
`testing-secrets`, `webcam-crops`, `pinned-target`, `build-trigger-key`),
and each `setup-gap:<what>` one names: `setup-gap:goldens-imported`, a
pinned golden no stage of the testing Space holds (the goldens were not
imported; a row whose checkpoint compares against it is blocked, exit 2,
naming the key, the hash and the stage chain, and a row that never
compares it, such as one whose device is of another class, is not). A run's
`result.json` carries them, with those the harness met at run time, as
`runner.shortfalls` (`{ scenario, step, tool | capability, why, issue }`,
each once); its `run.log` ends with the **Mason shortfalls** section. A
sweep's `summary.json` (`shortfalls`) and `sweep.log` total them by tool
or capability with their scenario counts.

## Doctor

```
npm run e2e -- doctor [--category c | --only <spec#scenario[@surface]>…]
```

is the preflight. It prints the Mason client's version and package
directory; the installed `mason`'s version, path and `drivers/`; the Mason
target's origin and source (never
the key) and whether `GET …/api/v2/test-devices/status` answers, and
accepts that `mason`'s version; every
committed setting with its source and the state directory (a `local.json`
there is named as ignored); by path, what
the runner left in its state directory and never deletes (partial
director-take downloads in
`fixtures/director-take/.partial/`), each to be removed by name once no
run uses it; the runner's daemon home; `checkTools()`; one generic Mason
mesh browser, leased through the runner's mesh browser pool for five
minutes at most (`DOCTOR_LEASE_SECONDS`, never renewed, so one it never
releases ends by itself; never a browser the settings' `excludeDevices`
names), the doctor's own page (`DOCTOR_HTML`, its title
in large text) drawn there by writing it into `about:blank`, because a
mesh browser opens web addresses only, screenshotted as
`doctor-browser.png` in its run directory and released, the line naming
the browser and its version (when no generic browser it may lease is
free and at least one is held by another lease or in use, it says
`mesh browser: skipped: no free Mason browser (…)`, which does not change
the exit code; a mesh that lists none it may lease, or only ones listed
not ready or not available, is Blocked `runner:needs-mason-browser`);
which mapped testing secrets Mason has; where a
pool stack's dev Space comes from (`--dev-space`, else Mason's `DEV_SPACE`,
with whether Mason has it) and where its certificate archives are kept
(the testing Space's `stack-certificates/`, or `TS_E2E_CERTIFICATES`'s
directory); and the Mason shortfalls of the selected scenarios of this checkout's
`e2e/manifest.json` (streaming's included), totalled. Every check runs
whatever the ones before it answered. Exit 0, or 2 when any is Blocked or
fails. The doctor never starts a browser or a daemon on its own machine,
and runs the mesh browser check only once the client, the `mason` binary,
the target, its status and the daemon home all answered.

Stopped by SIGINT (^C) or SIGTERM (a kill), a lone run says so and lets go
of what it holds, as its `finally` would (`held.mjs`, `cli.mjs`
`stopOnSignals`): its leases by the ids it recorded, its local browser
daemon, the stack it brought up, for a minute at most
(`RUN_RELEASE_GRACE_MS`). It then asks the Mason target to release every
lease still labelled `e2e-run <run id> ` under the principal its grants
answered (a lease granted while its call was in flight, whose id it never
recorded), logging each one, a refusal, or `Mason: no lease of this run
left`. A lease the run's caller holds (`--lease`) is never released, by id
or by label: its device is detached and the lease left. Its `result.json` is Blocked `stopped by SIGINT` (or `SIGTERM`) and
it exits 130 (SIGINT) or 143 (SIGTERM). A second signal while it is still
letting go exits at once, 130 or 143 by that signal, leaving what was not
yet released to its lease's end. The same signal again within a second
(`SIGNAL_REPEAT_WINDOW_MS`) is the same stop, not a second one: a
terminal's Ctrl-C reaches `npm run e2e` and the runner both, and npm passes
its copy on. Without `--run-id` a run's id is its start
and the process id (`20261207-223005-4242`); the run's label starts with it.

The Mason target away for a while (it restarts for an upgrade:
`DAEMON_UNAVAILABLE`; a node's link is down until it relinks:
`PEER_UNAVAILABLE`) is ridden
out (`hubOutage.mjs`): a hub call safe to send again (the connect, a
listing, a lease other than a cloud phone's, an attach, a screenshot or
another read, a release) says one line, re-connects, and is
tried again with a backoff (2 s doubling, at most 30 s) for up to
`HUB_OUTAGE_MS`, five minutes; then it fails as it would have at once. A
step (a tap, a launch, an install, a flow) is never sent again, as the hub
may have run it: the run is a harness error naming the hub outage, never
the scenario's failure, and its `result.json` names it in
`runner.hubOutage`. No other error code is retried.

Exit codes: 0 passed, 1 failed, 2 blocked, 3 harness error, 4 needs review
or unbaselined; 130 and 143 when SIGINT or SIGTERM stopped it. With `--fault`, 0 when the fault was caught and 1 when not;
the result's detection row is appended to `config.ledger` (never for a
blocked run or a harness error). The run directory holds `run.log` and
`result.json`, neither with a secret in it (and, while the scenario runs,
the handover's files). `--keep-screens` keeps nothing while every browser row runs on a Mason mesh browser, which keeps no `assertVisible` screens for a remote caller; the run says so in its log.

## Secrets

The runner reads no vault, keychain, 1Password item or settings file.

- **There is no secrets file.** The Mason key comes with the Mason target
  (see "Devices through Mason"): it makes every machine and Space a run
  uses (its pool stacks and browser machines are Mason test machines),
  needing `testMachines.lease` and `testStorage.use`, Mason's manager role,
  and reads the testing secrets; it never touches builds, which the build
  key alone finds, requests and downloads. No cloud token is the
  runner's. `--secrets-file` is refused, `there is no secrets file: …`,
  exit 2; the retired names a caller may still hand over on stdin
  (`digitalocean`, `digitaloceanTest`, `maestroHubToken`, `mason`) are never
  read nor handed out.
- **The testing secrets** come from Mason, fetched by name at run time
  (`testingSecrets.mjs`) from the `teamstation-e2e` project's secrets on
  the Mason target (see "Devices through Mason"): the runner lists the
  project's variants, takes each name's default variant (the one limited to
  no build config) and fetches it by its id; Mason audits each fetch.
  Nothing is written to disk, and every value is redacted from what the
  runner prints and writes. The names, runner's to Mason's:

  | Runner             | Mason                | What it is                                                                                                                  |
  | ------------------ | -------------------- | --------------------------------------------------------------------------------------------------------------------------- |
  | `testingSpace`     | `TESTING_SPACE`      | the testing Space's key, `<access key>:<secret key>` (goldens, fixtures, the AI corpus); every run needs it                 |
  | `anthropic`        | `ANTHROPIC`          | an Anthropic key: a `real-dictation` stack's dictation, a `real-model` stack's text, a test that declares it                |
  | `jev`              | `JEV`                | TypeSafe's Jev key: a test that declares it                                                                                 |
  | `speech`           | `SPEECH`             | an xAI key: a `real-dictation` stack's dictation and narration                                                              |
  | `googleMaps`       | `GOOGLE_MAPS`        | a Google Maps web key: a `google-maps` stack's map                                                                          |
  | `googlePlaces`     | `GOOGLE_PLACES`      | a Google Places key, for a test that declares it                                                                            |
  | `webcam`           | `WEBCAM_URL`         | the bench camera's stream, for a `bench-webcam` role                                                                        |
  | `gogKeyring`       | `GOG_KEYRING`        | the test mailbox's gog keyring (a file), for the `mail` fixture                                                             |
  | `apns`             | `APNS`               | APNs credentials as JSON text, `{ keyId, teamId, p8Key, topic }`: a `real-push` stack's push                                |
  | `devSpace`         | `DEV_SPACE`          | the dev Space that holds the synthetic camera fixtures, `<bucket>/<region>`: a pool stack's, when no `--dev-space` is given |
  | `testingSpaceSite` | `TESTING_SPACE_SITE` | the testing Space's place, JSON `{ "endpoint", "region", "bucket" }` (site.mjs)                                             |
  | `mailbox`          | `MAILBOX`            | the test mailbox a seat fixture's accounts are addressed at, when a scenario reads mail; optional (site.mjs)                |

  The last two, and Mason's address pairs, are the site: the runner names
  no infrastructure of its own, as a Jenkinsfile names none. The stacks'
  domain, pool names and region come from the address pairs (`GET
/api/v2/addresses`: each pair is `<pool name>.<domain>`, with its
  region). Every command that reaches a stack, the testing Space or a seat
  (`run`, `sweep`, `stack`, `goldens`, `judge-eval`, `exec`, and `npm run
e2e-stack`) loads them from Mason when it starts. A missing
  TESTING_SPACE_SITE, or no address pairs, blocks, naming it; nothing falls
  back to a built-in value.

  A run fetches what its scenario needs: `testingSpace`, its declared
  secrets, its stack services' (`real-dictation`: `speech` and `anthropic`;
  `google-maps`: `googleMaps`; `real-model`: `anthropic`; `real-push`: `apns`), `devSpace` when it brings a pool stack up without `--dev-space`, and the rows above that its roles, fixtures
  and file call for. A browser row fetches no AI key: its Mason mesh
  browser runs its AI checks on the hub's own keys. A name Mason lacks blocks, `secret <name> is not
among Mason's teamstation-e2e secrets (<NAME>)`; one with only
  config-limited variants, `secret <name> has no default variant …`; a
  project Mason answers 404 or 403 for, `mason-gap:testing-secrets`.

- **The director take** is a fixture secret: `directorTake`, which
  `director-take-finish` declares, is the testing Space object
  `fixtures/director-take/take.mov`, downloaded with the `testingSpace` key
  into `~/.config/teamstation-e2e/fixtures/director-take/take.mov` (reused
  while its size and ETag match) and handed over as that path. Without the
  object the run is blocked, `the director take is not in the testing
Space (fixtures/director-take/take.mov)`.
- **On stdin** (`--secrets -`), the same JSON may also carry testing
  secrets, which are then used as given and not fetched: a sweep fetches
  the union its items need once and hands each run its share this way, and
  a browser droplet, which has no Mason key, gets its runs' secrets so.

The runner hands a test only the secrets its spec declares; `speech`, `anthropic` and `googleMaps` go to the one stack
brought up with their service, into its `serverConfig.json` alone.

`npm run e2e -- secrets check [--secrets -]` prints
the names stdin hands over, then, from Mason, which mapped
testing secrets exist (`present`, `missing`, or `no default variant`), by
name only, never a value; exit 2 when there is no Mason target or Mason has
no `teamstation-e2e` secrets for the key. App ids come from `--app
<kind>=<id>` (a sweep's also from the committed `apps`, see "Settings"); a
spec's kind with none blocks, naming it.

## Devices through Mason

Every device is leased, listed and released through a Mason target with
Mason's JavaScript client, the npm package `@edge.app/mason` (its types
are `@edge.app/mason-types`), at the exact version the runner's
`package.json` names and `npm run e2e.install` installs. The package
carries `mason` binaries of its own, which the runner never runs: it hands
the client the installed `mason` below as `MASON_CLI_BIN`, which the client
takes before its own. To move to another version, change both packages in
`e2e/runner/package.json` with its lock, and commit them.

- **The target** (`mason.mjs` `masonTarget`), chosen as the mason CLI
  chooses one: `MASON_TARGET`, that target of the client config (blocked
  when the config has none; a `MASON_API_KEY` beside it is not used, and
  `doctor` and `exec` say which target they took and where from); else
  `MASON_API_KEY`, with `MASON_URL` (required: the runner names no Mason
  of its own: pass the address of the Mason your key is for); else the client
  config `mason login` writes, `MASON_CONFIG` or `~/.mason/config.json`
  (`{ version: 1, defaults: { test, builds }, targets }`), its
  `defaults.test` target, then `defaults.builds`. On a Mason node
  `~/.mason` is the node's own data directory: its `config.json` counts as
  no client config. With neither: `blocked: no Mason target: set
MASON_API_KEY (and MASON_URL), or run mason login`. A pinned target
  (`MASON_PIN`, or a `mason login --pin` target) is `blocked:
mason-gap:pinned-target`: neither the client nor the runner can check a
  certificate pin. The key is never printed; the origin and where it came
  from are. The same target serves the app builds (`/api/v2/builds`).
- **The build key** (`mason.mjs` `buildKeyOf`): `MASON_BUILD_API_KEY`,
  project `teamstation`'s key, with no secrets. It alone finds, requests
  and downloads the app builds (`/api/v2/builds`, `/api/v2/runs`, a
  build's install); the target's key (`MASON_API_KEY`, project
  `teamstation-e2e`: secrets, devices, machines, storage) never touches
  builds, and the build key goes nowhere else. `MASON_BUILDS_API_KEY`, its
  old name, is still read this release when the new one is not set. A run
  whose device role installs an app is `blocked: no Mason build key: set
MASON_BUILD_API_KEY …` without one, before anything is asked. It is
  redacted as the others are; `doctor` says which variable it came from,
  never the key. Each key is read from its key file into the environment
  in the command that runs the runner, and never printed:

  ```bash
  MASON_URL=<your Mason address> \
  MASON_API_KEY=$(node -p "require('<main key file>').token") \
  MASON_BUILD_API_KEY=$(node -p "require('<build key file>').token") \
  npm run e2e -- run …
  ```

- **What `--build-ref` names** (`buildRefs.mjs`): a branch, or a commit, in
  full or shortened (`HEAD` is the checkout's). 4 to 39 hex characters are a
  branch when origin has one of exactly that name, else the server's commit
  when it starts with them, else the checkout's commit they name; any other
  such value is blocked, never sent to Mason as a branch. Without
  `--build-ref` it is the checkout's branch, or, on a detached checkout, the
  server's commit. The app is built at the server's commit, unless
  `--app-at-build-ref` is given (below). An app named by a branch is looked up
  and requested there. One named by a commit is looked up by that commit, over
  every branch's builds but `master`'s, which are production's (the TV app has
  one id on every branch), then on the branch it is requested on, then on
  develop when that holds it; and it is
  requested under a branch that holds the commit on origin, so that Mason's
  run list shows a branch's name: the checkout's own, else develop when the
  commit is its tip, else another branch whose tip it is, else develop when
  it holds the commit, else any other that does (the first by name each time),
  and one named a backup last; never `master`. A checkout of develop has no
  branch of its own here. A branch gone from
  origin, or moved there since the last fetch, does not count (develop does:
  it only moves on); when origin's branches cannot be listed, those last
  fetched serve, and the run says so.
- **An app of another commit than the server's** (`--app-at-build-ref`): a
  `--build-ref` that names another commit than the server's is blocked, naming
  both commits and this flag, before a build is looked up or requested, a
  device leased or a stack made. With the flag, exactly the commit
  `--build-ref` names is looked up, requested and installed, so an older app
  runs on a newer server, or the reverse. The flag needs a commit: with no
  `--build-ref`, or a branch, it is blocked; so is `--accept-goldens` or
  `--fault` beside it when the commits differ, since this checkout's pins, or its
  rows in the fault ledger, would be another commit's. `result.json` has the app's commit
  and the server's in `runner.app` (`commit`, `serverCommit`) for every run that
  installs an app, so a pass of another commit's app says so. The bench, icon fixture and
  per-stack variants and a second install's fresh run are built at that commit
  too. A baseline kind (`teamstation-baseline-<p>`) is built at the commit
  `e2e/baselines.json` pins, with the flag or without it. A run or sweep that
  installs no app reads neither.
- **Requested builds** (`buildRuns.mjs`): with no build of the commit a
  role needs, the runner follows a run of the platform's workflow of
  project `teamstation` (`tvos` for a tvOS build: the Masonfile's
  request-only workflow, the only one that publishes the TV app; `build`
  for iOS and Android) already queued or running at exactly that commit
  (`GET /api/v2/runs`, when the key may list runs; for an app named by its
  commit on any branch but `master`, whose runs publish another app, the
  queued ones read before the running ones, so one that starts in between is
  not missed; of several, a running one, then one on the branch a request
  would go on first; one only queued on a branch no request would go on is
  followed just when a request would wait too, each of its own branches having
  a run under way; one whose stage of the platform needed has failed already is
  passed over on any branch, since it may go on for hours with its other
  platform, which still takes its build from it, so the two may end on
  different runs), else requests one, at most one for both. A run being cancelled counts as none
  under way: it is neither followed nor waited behind. When someone cancels the
  run being followed before it has the build, as a lane does once it has the
  platform it wanted, the runner looks again for a run at the commit, which
  another runner may have requested by then, and requests one when there is
  none; any other end without the build, a run past its workflow's timeout
  included, blocks. The request is
  `POST /api/v2/runs` with `{ project: 'teamstation', workflow, branch,
commit, params: { seat: 'production' } }` (the seat a string: a branch other than master
  on `production` builds the develop app against the standing develop
  environment, and the run points the app at its stack itself). A run is
  never requested without a branch, which TeamStation's Masonfile would
  read as master and build the production app. A commit no branch on origin but
  `master` holds, on a checkout that is detached or on `master`, has none: the run ends saying so and
  naming `--build-ref <branch>` (with `--app-at-build-ref`, which needs a
  commit there, push the commit to a branch or check one out), as a harness error when the builds of every
  branch fill Mason's answer (the usual case: the build may be older than the
  500 it lists), else blocked.
  A commit the checkout has not fetched is on the branches whose tip it is;
  when it is none's, which branch holds it is not known, so none is chosen, the
  checkout's own included, and the run says so at once. A finished build at
  exactly that commit (looked up by the commit, then on the checkout's branch
  and develop) or a run under way at it is still used, as for a stack brought
  up from another clone; only a run that has to be requested is blocked, saying
  to fetch the commit and run again.
  Mason runs one run of a workflow per branch at a time, so when the
  checkout's own branch has a run under way, develop has none, and the commit
  is develop's tip, the request goes on develop. Any older commit of develop's
  that the checkout's own branch does not hold, and that is no other branch's
  tip, is requested on develop too, with two effects on develop: until
  that run ends Mason makes no run for a push to develop, and then builds only
  the newest commit pushed, so those between are never built; and the older
  commit's build becomes develop's newest, which whoever downloads develop's
  latest build then gets. Push the commit to a branch of your own to avoid
  both. A request for develop's tip has the first effect alone; a baseline
  (below) is always requested on develop, and has both. An
  ordinary build's request that waits behind another run says which, and so
  does a variant's that has both branches to choose from; one with a single
  branch to go on (a baseline always) does not look. Nor is a run ever
  requested on `master`: there the Masonfile's `release` and `play`
  stages (seat `production` on master) would upload the build to
  TestFlight or Google Play, so a master build with no run under way is
  blocked saying so, and a run someone requested is followed. Each (commit, app,
  platform) build is obtained before any device is leased, so no device
  waits idle on Mason, except one the caller already holds (`--lease`): a
  lone run obtains its own before its first lease, and makes its pool stack
  after its last one, so a run that gets no device makes no stack (the stack
  comes first when the app is built for it, `teamstation-stack-<platform>`,
  with `--allow-cloud`, as a cloud phone bills from its lease, or when no
  place that can hold it has its image yet; a stack that devices wait for
  goes where its image is, before a VM host without it, and one not up 30
  minutes after the last device was leased, when one is a shared phone, lets
  them go and blocks),
  and a sweep obtains every build its Mac items install once, beside its
  stacks, before its Mac pass, and hands them to its runs. At most one run is
  requested per commit and workflow for every build of a run, or of a sweep: the
  iOS and Android builds share a `build` run, the TV's is a `tvos` run. It
  asks Mason for the run's ready build of the app for the platform, default
  variant (`GET /api/v2/builds?run=…`), and the run (`GET
/api/v2/runs/:id`) every 30 s, saying each change of status, and takes
  the build as soon as Mason lists it, while the run is still running: a
  build run builds iOS and Android in parallel stages, and the other
  platform's stage is never waited for (the live Mason may never start an
  Android builder, so such a run never ends). A stage of the needed
  platform that fails, is cancelled or times out while the run goes on is
  blocked at once naming the stage. A run still queued
  after two hours, or with no build two hours after it left the queue, is a
  harness error naming the run, which is left as it is. A 403 to the request is `blocked:
mason-gap:build-trigger-key`: the build key may not request runs, and no
  other key is tried. Any other refusal is blocked with Mason's error; a
  run that ends other than `succeeded` or `unstable` with no such build is
  blocked with Mason's reason and its failed stages, and one that published no build
  of the app for the platform is blocked saying so. A lookup passes over a
  build whose run (`GET /api/v2/runs/:id`, read once per lookup) was not the
  `build` workflow with its default params, each missing key read as its
  default (`seat` production, `chatBench` `'false'`): a bench or per-stack
  build of the same app at the same commit is never an ordinary row's. A
  run record with no `params` object blocks `mason-gap:run-params`. A run
  Mason will not read to the key (a builds-only key) leaves the build taken
  as the default, said in the run's log: that key requests no variant run.
- **App variants** (`appVariants.mjs`): a spec may name, in place of the
  ordinary kind, `teamstation-bench-<p>` (the develop app, `build` with
  `chatBench: 'true'`), `button-icons-fixture-<p>`
  (`app.teamstation.app.icons`, workflow `icon-fixture`),
  `teamstation-baseline-<p>` (the develop app at the checkout's
  `e2e/baselines.json` `native-upgrade-baseline`, requested on develop) or
  `teamstation-stack-<p>` (`seat` = the run's stack host). `--app` need not
  name them, nor a kind of the other platform (`appsFor`: the surface's and
  its roles' kinds, and every kind with no suffix). Its build is never
  looked up by app and commit: the run that made it is reused from the
  state directory's `variant-runs.json` (one per workflow, commit and
  params) while it is under way or Mason still lists its unexpired build of
  the platform, whether it succeeded, failed or was cancelled (as a lane
  cancels a run once its iOS build is taken), else requested with
  `{ project, branch, workflow, params, commit }`, its branch chosen as an
  ordinary build's is, and followed (`GET /api/v2/runs/:id`, every 30 s for up to two
  hours in the queue and two once it runs) only until Mason lists a ready build of it for the kind's app id,
  platform and variant (`GET /api/v2/builds?run=…`; an iOS simulator's
  `simulator`, any other device's the default), which is taken then: a
  `build` run builds iOS and Android in parallel stages, and an iOS
  variant never waits for the Android stage (one waiting for an Android
  machine to start), nor the other way round. The `-ios` and `-android`
  kinds of a variant share its one run, and each waits for its own
  platform's build alone. A sweep starts its variant runs before its Mac
  pass, and the pass's wait for each ends once that platform's build is
  listed (`variant <kind>: running, its ios build published; …`), or the
  run ends. A stage of the needed platform that
  fails or is cancelled while the run goes on (when the run record shows
  its stages, `build/ios/archive`) blocks at once naming it; a run that
  ends failed or cancelled with no such build, or ends with no build of
  the variant, blocks `mason-gap:build-variant` with Mason's reason, or,
  for an iOS kind, `mason-gap:ios-signing` when Mason's own words name
  signing: the run's reason or description, or an iOS stage's reason, never
  a stage's name (`build/android/sign`), an Android kind, nor a cancelled
  run or stage.
- **Two installs**: a spec's `installs: { <scenario>: { <role>: [<first>,
<second>] } }` (kinds without the suffix) installs the first kind and
  points it at the stack, then hands the harness `live.installer(role,
kind)`, which installs the second over it with no uninstall and opens the
  stack link without `clearState`. The second build must be numbered above
  the first, or Android refuses it: one that is not is replaced by a fresh
  run's of the same kind, requested on the branch the first was built on when
  that is one it may be requested on (the develop app is numbered branch by
  branch), and one still not newer fails the run before
  anything is installed. A downgrade during the second install fails naming
  both builds; nothing is uninstalled. A role given one kind (`[<first>]`)
  installs that kind's build and keeps no second install.
- **The connection**: `Mason.connect({ url: '<origin>/api/v2/test-devices',
token })`. A client that cannot reach the target (one that asks
  `/v1/status` and gets the target's sign-in redirect) blocks a run that
  needs a device, `devices` and a sweep's device items as
  `blocked: mason-gap:js-client-target: …`, exit 2. Device ids are
  `<id>@<node>`; the method names and error codes (`DEVICE_IN_USE`,
  `DAEMON_UNAVAILABLE`, `PEER_UNAVAILABLE`, `BUSY`, `DEVICE_NOT_FOUND`) are
  maestro-d's, as the client keeps them.
- **Lease holders**: a lease goes with the client's `holder` set to
  `e2e-run <run id> <label> @<host>`, which Mason keeps as the lease's
  `label` (at most 64 characters); the lease's `holder` is the key's
  principal (`key:<id>`). A run releases the leases it was granted by id; a
  stopped sweep then releases, over the target's REST (no JS client
  needed), every lease whose `label` starts with its runs' prefix
  (`e2e-run <stamp>-m`) and whose `holder` is the principal a grant
  recorded (`mesh.mjs` `releaseLeasesByHolder`; 404 and 410 count as
  released, another answer is logged and left).
- **The local daemon**: this machine's browser runs on a local `mason
daemon` (`Mason.connect({ daemon, hub: false, idleTimeout })`) under the
  run's own Mason homes (`mason.mjs` `runMasonHomes`), `<scratch>/mason/`:
  `daemon/` (0700, `MASON_DAEMON_HOME`; its engine build cache a link to
  `~/.config/teamstation-e2e/mason/cache`), `config.json` (`MASON_CONFIG`)
  and `home/` (0700, the HOME of `mason ssh` and `mason scp`, whose key
  store is `$HOME/.mason/ssh`). The scratch is the run directory of a `run`,
  `exec`, `doctor`, `devices` or `judge-eval`, a sweep's directory for all
  its runs (they share its process, and the in-process client reads one
  `MASON_DAEMON_HOME`), a droplet run's `/home/runner/runs/<n>`, a pool
  context's own `runs/stacks-*`, and a daily run's temporary directory.
  Nothing falls back to Mason's default `~/.mason`, the Mason node's own
  engine's: a home not given, or inside `~/.mason` with symbolic links
  followed, is refused before anything starts, and the client connects only
  once this process's `MASON_DAEMON_HOME` and `MASON_CONFIG` are the run's
  and it has no `MASON_TARGET` or `MASON_PIN`: every daemon the client
  starts inherits the process's environment whole (`readyLocalDaemon` sets
  them, after the target is resolved from the caller's own, and puts the
  caller's values back once the last run holding them is done; HOME stays
  the real one, which a daemon needs for Xcode and Android).
- **The binary** (`mason.mjs` `installedMason`): the `mason` installed on
  this machine, the first on `PATH` with its links followed
  (`/usr/local/bin/mason` is `/opt/mason/<version>/bin/mason`), or the one
  `MASON_CLI_BIN` names. The npm package's own launcher on `PATH` is passed
  over: it runs whatever `MASON_CLI_BIN` names, so it cannot be named there.
  Its `drivers/` sit beside its `bin/`, as every Mason release lays them
  out. The runner brings no `mason`, fetches none and asks for no version.
  No `mason` is Blocked (exit 2), saying how to install one. The Mason
  hosts decide which versions they accept: one that refuses this `mason`
  makes the run Blocked (exit 2), never a failed test, with the host's own
  words, which name the oldest version it accepts and say to run
  `mason update`; `doctor` says so before any run. `doctor`, `exec` and
  each run's `run.log` name the client's version and the binary's path and
  version; a run's `result.json` has both in `runner.mason`: `client`
  (`{ name, version, path }`) and `binary` (`{ version, path }`).

```
npm run e2e -- devices
```

lists the target's devices: id (`<id>@<node>`), node, kind, free or held,
class and features, and name.

### A lease the caller holds

```
npm run e2e -- run <file> --surface ios-app \
  --lease 4b1d7c02-9e35-4f6a-8d21-0c5e7a913f64@node-b:FAKEPHONE01@node-b
npm run e2e -- run <file> --surface web-safari-ios \
  --lease scorer-a=4b1d7c02-9e35-4f6a-8d21-0c5e7a913f64@node-b:FAKEPHONE01@node-b \
  --lease scorer-b=c86f2a19-31d4-4b07-a5e8-72f09b64d3e1@node-k:FAKE13PRO01@node-k
```

A run leases its devices and releases them at its end, so a caller that
runs one test after another frees the phone between them, and another
holder may take it. `--lease [<role>=]<lease id>:<device id>@<node>`
(`callerLeases.mjs`), once per device role, has the run drive that role's
device under a lease its caller already holds. The lease id is given whole,
as `mason lease --json` prints it: `<uuid>@<node>`, its own node included. One
given without it is refused as no longer live. The role may be left out when
the surface has one device role. Roles it does not name are procured as ever,
and never get a device it names. `sweep` refuses the flag: its scheduler
places the devices.

- **The runner never renews or releases the lease**: not at the run's end,
  on a failure, on a signal, or when its Mason client closes. The caller
  takes it for long enough to last the whole run, and releases it. One
  lease serves one run at a time.
- **What is checked**, before a stack is made: the lease is live and is on
  that device, and Mason lists the device, which is a physical phone, tablet
  or TV, not excluded, ready, and meets the role's needs. The lease must be
  held by the runner's own Mason key. When the device is procured, the runner
  checks again that the lease is live and on that device, and that the device
  is ready. Anything else is `blocked`, exit 2, naming the role, the lease and the
  device, as is a malformed value, a lease, device or role given twice, a
  role the surface does not have, and any lease on a surface with no device
  role.
- **Sessions**: the runner closes any session open on the device when it
  checks the lease, so the run gets a new one, and closes its own at the
  end. The lease stays through both. Once the lease is no longer live the
  runner sends the device nothing, as it may be another holder's.
- **Once the run lets go of the device** (at its end, or on a signal while
  its stack still comes down) nothing the run or its scenario calls reaches
  it, though the lease is live: a call under way is cut, a new one and an
  attach are refused, and an attach still unanswered is detached as soon as
  it is answered. The run, or its stop, waits for that answer up to 5 minutes
  from when it let go, then says `an attach to <device> was not answered in
  time: its session may be left open`.
- **The device is held while the stack comes up and the build is made.**
  Running the row once without the flag first leaves the build ready, so
  the caller takes its lease only after that.

`run.log` says `<role>: physical <class> <device> under the caller's lease
<id>, which ends <time>`. At the end it says `<device> is not attached; the
caller's lease <id> is left as it is` when no session is open any more (the
harness closes its own as the scenario ends), or `detached <device>; the
caller's lease <id> is left as it is` when the runner closed one.

When a setup step or the scenario does not pass, the run reads each lease
again. One that has ended since, by running out or by being released, makes
the run `blocked`, exit 2, with the reason `the caller's lease <id> on
<device> (role <role>) is no longer live (when the run took it, it was to end
at <time>); the scenario: <its own reason>`, or `; the setup step <phase>:
<its error>` (the phases of `runner.setupFailed`) when the run had not
reached the scenario. No golden is accepted, no fault row is written and
`runner.setupFailed` is absent. A scenario that passed stays `passed`. A hub
outage or a signal that stopped the run keeps its own reason.

## Device capabilities

Mason keeps each device's `capabilities` JSON as its node's device
configuration writes it. The generic capabilities sit at its top level; the
one TeamStation-specific capability sits under the `teamstation` key:

```json
{
  "class": "ios-phone",
  "features": ["camera", "gpu"],
  "teamstation": { "benchWebcam": true }
}
```

`class` is one of `ios-phone`, `ipad`, `android-phone`, `android-tablet`,
`apple-tv`; `features` any of `camera`, `microphone`, `push`, `gpu`,
`keyboard-hardware`. `teamstation.benchWebcam` is set on the devices the bench
webcam can see, and reads as the feature `bench-webcam`. Other keys are
ignored; a device with no `class` matches nothing. `npm run e2e -- devices`
lists the target's devices with each one's class and features.

Four features are Mason's own (`MASON_FEATURES`). `network-shaping`: the
device's listing says `trafficShaping: true` (Mason, or maestro-d, has a
traffic shaper configured for it, which `setTrafficShape` drives), and
only that: a `network-shaping` in the configured `features` is ignored; no
simulator has it. `tv-picture`: the listing says `tvPicture: true` (Mason
returns the picture the device draws, video included, as a PNG; an Apple
TV's HDMI picture). `memory-profiling`: the listing says
`memoryProfiling: true` (Mason samples the device's per-process memory).
Like `network-shaping`, each comes from its listing field alone, and no
simulator has either. `appearance`: Mason can set and restore the phone's OS
appearance and accessibility settings, listed in `features` as `camera` is;
a simulator always has it. A spec declares either per scenario
(`scenarioNeeds`), and the runner reads the chosen scenario's needs with
`normalizedNeeds(spec, scenario)`. When the roles that must have a physical
device (no simulator allowed, or `simulatorSlots` 0) are short only because
the mesh's devices of their class lack such a feature, the row is Blocked at
once, before any stack or lease, naming the gap:
`mason-gap:network-shaping: no physical ios-phone on the mesh has
network-shaping (asked: node-m)`, or `mason-gap:<feature>: needs 2 physical
<need> at once; the mesh has 1 with <feature> (asked: …)`. Roles of a
class that need the same Mason feature count together even when they differ
in another (`ios-phone network-shaping` and `ios-phone network-shaping
camera` want two shaped phones). An excluded
device still counts there, so a shortfall from `excludeDevices` keeps its own
reason, as does a mesh with no device of the class at all. A cloud phone has
none of the four.

## Stacks

`npm run e2e -- stack up [--label l] [--ref r] [--name <pool name>] [--bench-ip a] [--services real-dictation,google-maps,viewport-probe,stream-publisher,rtmp-bench] [--dev-space <bucket>/<region>]`,
`stack down <id>`, `stack status`, `stack prune`,
`stack certificates import <dir>`. The dev Space holds the synthetic
camera fixtures (`e2e-fixtures/synthetic`, which a stack's publisher
replays); no value is committed, as its bucket is not public. It is
`--dev-space`'s when given (`stack up`, `run`, `sweep` and
`npm run e2e-stack -- up` take it), else Mason's `DEV_SPACE` testing
secret (`<bucket>/<region>`, runner name `devSpace`). With neither, nothing
is made: `secret devSpace is not among Mason's teamstation-e2e secrets
(DEV_SPACE)`, exit 2. `--services`' keys are testing secrets, fetched
from Mason unless handed over on stdin.

A commit's server and web app are built once. The first stack of a commit
runs `npm run build` and `npm run build.web` and, once it is up, keeps the
result in the testing Space, `stack-app-builds/<recipe>/<commit>.tgz`
(`stacks/appBuild.mjs`); a later stack of the commit unpacks it instead, and
the run's log says which. The machine moves the archive itself, by URLs
signed for that one object, so it never holds the Space's key. A kept build
names no stack: its build number is `<version>-e2e-<commit>`, and each stack
writes its own media origins into the page's policy, and its own version into
`build.json`, which `/health` answers. A stack with `log-collector`, whose web
build carries its own DSN, makes its own build and keeps none. A kept build
that is missing or damaged, or a Space that does not answer (30 seconds, and
two minutes for the archive), costs only the time to build. Two stacks of a
commit that come up together each build. A stack that keeps a build removes
up to 20 older than two days. The recipe names the streamtest image, so a new
image takes no build made on an older one. Raise the number in
`appBuildRecipe` when what a build holds, or how it is made, changes.

Each pool name's Caddy certificates (its own and its pages site's, with
the ACME account) are kept between its stacks as one archive in the
testing Space, `stack-certificates/<name>.tgz`, read and written with the
`testingSpace` key (`stacks/certStore.mjs`), so a name asks Let's Encrypt
only when it renews. The archive holds a private TLS key: it goes to and
from the stack's machine over `mason ssh`, never through a file here, and
is never committed or printed. `TS_E2E_CERTIFICATES=<dir>` keeps them in a
local directory instead (mode 0700, one `<name>.tgz` at mode 0600).
`stack certificates import <dir>` uploads each `<name>.tgz` in `<dir>` to
the testing Space and prints names only; a file whose name is not a pool
name (one of Mason's address pairs) refuses the whole import. A stack's ledger
(what it made, so `down` and `reap` can end it) is in the state
directory's `ledgers/`, unless `TS_E2E_LEDGERS` names another directory.

A stack started without
a name (`stack up` or `npm run e2e-stack -- up` without `--name`, a run's
own stack, a sweep without `--names`) takes the lowest free testing name
among Mason's address pairs (`GET /api/v2/addresses`) in the region it
chooses (below); no name is committed here. With `--address-label <label>` (or the setting
`addressPairLabel`) Mason is asked for that lane's pairs alone
(`?label=`): lane slices are labels on the names, kept on Mason. A Mason
that does not filter by label answers every pair, and any free one is
taken. With none free it blocks as a Mason gap (`mason-gap:address-pairs:
no free address pair … on Mason …`, naming each holder). The pair's
assignment to the stack's machine is the lock: a pair another run took
first is refused, and the next free one is tried. `--name` and a sweep's
`--names` take the pool names they give. A ref whose
`serverConfigSchema.ts` names `analyticsReaderUrl` gets the stack's own
analytics reader: a role `<role>_reader`, made after migrations, that may
log in and read `analytics.events` and nothing else (no TEMP on the
database), as TeamStation's `AnalyticsReader` checks before each query,
named in `serverConfig.json`'s `analyticsReaderUrl`. A stack is
`e2e-stack-<label>-<YYYYMMDD-HHMMSS>` (`stacks/names.mjs`); the label is
`--label`, or the checkout's branch without its owner prefix in kebab case.
Without `--ref`, `stack up` deploys this checkout's `HEAD` commit, with or
without `--label`, so a run on the stack installs the Mason build made at
that commit (`npm run e2e-stack -- up` without `--ref` deploys `develop`).
The stack fetches that commit from GitHub, so `HEAD` must be pushed: `stack
up`, and a lone `run` that brings its own stack up, refuse before anything is
made when no branch on origin points at it, and say a failed `git ls-remote`
in git's own words (`pushed.mjs`).
A testing name, <pool name>, is one of Mason's address pairs: the fixed record
`<pool name>.<stack domain>` (the testing team's domain, never production's
teamstation.app) on its reserved IP. The stack's pages stand-in is
`pages.<pool name>.<stack domain>` (pool.mjs `PAGES_LABEL`), a fixed record at
the same IP: not the app's own origin and not under teamstation.app, so
the app previews a link to it as an external page. `up` asks Mason for the stack's
machine with that pair (`addressPairName`), and Mason assigns the reserved
IP before the machine's init script runs: the assignment is the lock, a pair
another run took first is refused and the next name tried, and the runner
never writes DNS or waits on name servers. Mason makes a
machine from a snapshot only where the snapshot is, so each region and cloud
account of the pairs has a streamtest image of its own, with the place in its
name, and a stack is made in one place (`choosePlace` in `stacks/pool.mjs`).
With `--name`, or a sweep's `--names`, it is the named pair's. Without one,
`up` chooses among the places with a free pair: a VM host before a cloud
region, whose machines are paid by the hour; then one whose image is there
already, else one whose image another run is building, else one to build it
in; of several alike, the one with the most free pairs. It says the place,
asks for the image's builder in that region (Mason's `region` on the create),
and takes its name only from there. It goes on to the next place when the
chosen one cannot hold the stack: its image is in another region or account
(the image is left alone, and used by its name until it expires unused or is
deleted on Mason), Mason put the builder in another region (the builder is
destroyed and no image is taken), Mason cannot make the machine there now (the
place offers no such machine, is full or does not answer, or the create failed),
or other runs took its free pairs meanwhile. With no place left, `up` blocks as
`mason-gap:machine-region`, saying why for each, and a named pair's place is
the only one tried; with no pair free it blocks as `mason-gap:address-pairs`
before any image is built, as it does for a name missing from Mason's pool. The
stack's machine, its publisher (with `stream-publisher`) and its Space (Mason test storage, named for
the stack id) carry the stack id as a label and a TTL (a day by default), so
Mason ends a stack nobody took down. The Space is made with one CORS rule
(`spaceCorsOf` in `stacks/pool.mjs`, Mason 2.3.0's `cors` on the create):
GET and HEAD from the stack's own origin (`https://<name>.<stack domain>`;
the pages stand-in reads nothing from the Space), allowing the `Range`
header, so the web app's presigned reads (chat attachment downloads, HLS
playlists and segments, the logo textures) pass the browser's CORS check.
Mason's rule takes no exposed headers, and those reads need none past the
CORS-safelisted ones. A rule Mason refuses fails `up` with Mason's reason;
a Mason that makes the Space without it (before 2.3.0) blocks `up` as
`mason-gap:space-cors`, and either way `up` takes the stack down. Each machine's init script sets its
ufw: a stack's 80 and 443 from anywhere, SSH from Mason's relay alone, and
RTMP from the bench only with `--bench-ip` (Postgres listens on localhost
alone, reached through `mason ssh --forward`); a publisher's SSH
from the relay, and 9400 from the stack's address as Mason answers it (the
machine's `address`). The stack's Caddy proxies `/__e2e/publishers` to the
publisher's address as Mason answers it (the machine's `address`). Both come
from the ready machine's record (`mason machine show <id> --json`), not from
the machine itself: on DigitalOcean that is the droplet's own IP, which it
sends from, and on a VM host the IP on its `eth0`. A ready machine with
no address blocks `up` as `mason-gap:machine-address`. A stack's
`services` are what the
ref's fault server names, and `dictation-model` when the ref's stand-ins
(`e2e/faults/standIns.ts`, run by the fault server) are there and
`e2e/faults/stackConfig.ts` has pointed dictation at them; a scenario that
needs the real model declares `real-model`.

`real-dictation`, `google-maps`, `real-model`, `real-push`, `stack-builds`,
`log-collector`, `viewport-probe`, `stream-publisher` and `rtmp-bench` are the services a stack is brought up with, rather than ones every stack of the ref has (`BROUGHT_UP` in
`stacks/pool.mjs`, each with the caller's secrets it needs and the
serverConfig.json sections those keys make). A scenario declares one in
`services`, with its secret in `secrets` and `stack: 'isolated'`; `stack up
--services real-dictation` (or `google-maps`, or both, comma-separated)
brings one up by hand. A stack may be brought up with both: it gets both
sections, and its services line reports both.

`real-dictation` needs `speech` and `anthropic`, and is blocked naming
whichever is missing. That stack's serverConfig.json `dictation` is
`{ apiKey: <the caller's speech>, baseUrl: 'https://api.x.ai/v1', sttUrl:
'wss://api.x.ai/v1/stt', anthropic: { apiKey: <the caller's anthropic> } }`:
xAI's own recogniser and Grok as TeamStation's schema defaults them, and
Anthropic's entry, whose `baseUrl` the schema defaults to Anthropic's own,
so `/health` offers Claude Haiku, production's default dictation model,
beside Grok, and the app picks it. It replaces the stand-ins' whole
`dictation` section, written after `stackConfig.ts` has pointed the rest at
the stand-ins (Tess, Places and the pages stay on them); `speech` gets the
caller's speech key too. Its services line reports `real-dictation`, and
not `dictation-model`, whatever the Anthropic entry, and `up` fails when it
does not. Every other stack keeps the stand-ins.

`google-maps` needs `googleMaps`. That stack's serverConfig.json has
`googleMaps: { webApiKey: <the caller's googleMaps> }`, as TeamStation's
schema names it, so the app's Info tab draws Google's map rather than
Leaflet's; its services line reports `google-maps` when
`googleMaps.webApiKey` is a key other than `stub`, and `up` fails when it
does not. Every other stack has no `googleMaps`.

`real-model` needs `anthropic`. That stack's serverConfig.json `tess` and
`recap` each get
`{ apiKey: <the caller's anthropic>, baseUrl: 'https://api.anthropic.com/v1' }`
merged key by key over the stand-in's (their other settings stay), so Tess
answers, and recaps are written, by Anthropic's real models; its services
line reports `real-model` when `tess.apiKey` is a key and `tess.baseUrl` is
not the loopback's.

`real-push` needs `apns`, one testing secret holding JSON text (a Mason
testing secret is one text value): `apnsOf` parses it before anything is
made, requires `keyId`, `teamId`, `p8Key` and `topic` as non-empty strings,
and redacts each, else blocks with `secret apns (APNS) is not JSON holding
keyId, teamId, p8Key and topic`. That stack's serverConfig.json `push` gets
`{ apns: { keyId, teamId, p8Key, topic }, logOnly: false }` merged over the
stand-ins' (the capture's `logFile` stays, so every send is still
recorded, and iOS sends also reach Apple); its services line reports
`real-push` when `push.apns` has a key and `push.logOnly` is false. `topic`
is the develop bundle id: develop builds are signed for production APNs.

`stack-builds`, `log-collector` and `viewport-probe` need no secret.

- `stack-builds` runs the stack builder (`stacks/builder.mjs`, root's unit
  `teamstation-e2e-builder` on 127.0.0.1:9600, beside the restarter and
  behind the fault token): `POST /__e2e/builds { name, ref?, mergeBaseWith?,
webEnv?, api? }` builds another commit's web build (and API build with
  `api`) in a worktree of its own blobless clone, with the commit's own Rust
  toolchain, under `nice`, one at a time; `GET /__e2e/builds/<name>` answers
  `{ state, sha, log }`; `POST /__e2e/serve { web?, api?, config? }` serves
  one (the site from the symlink `/srv/e2e/web`, the API through a runtime
  drop-in for its unit) and `{ web: 'current', api: 'current' }` restores the
  stack's own. `webEnv` takes the web build's test opt-ins alone
  (`BUILD_ENV_ALLOWED`), and `config` the keys of `CONFIG_ALLOWED`; a build's
  TS_SENTRY_DSN is the one the stack's own build.web had.
- `log-collector` runs TeamStation's real log collector (`npm run
build.logs`, unit `teamstation-e2e-logs` on 127.0.0.1:9700) in front of the
  ref's OpenSearch stand-in, which the fault server runs over TLS on
  127.0.0.1:9701 with a certificate and credentials the deploy makes under
  `/srv/e2e/logs`. Caddy sends `/ingest/*` and `/api/*/envelope` to it, and
  the stack's own web build posts to it: its `TS_SENTRY_DSN` is
  `https://develop@<site>/102`, the web project (app `TS web`), as a seat's
  is; project 101 (app `TS`) takes the app builds' rows. The collector's
  spool is the file `/srv/e2e/logs/spool/rows.jsonl`.
- `viewport-probe` puts the viewport probe pages
  (`e2e/fixtures/viewportProbe`) in the stack's own web build: the deploy
  runs `stage.mjs` right after `npm run build.web`, and Caddy serves them
  under `/viewportProbe/`. A phone browser's layout is read through them. It
  has no unit; the deploy checks that the scoring page is the probe's. The
  specs that open the pages declare it: `platform/web/scoring-toolbar`,
  `scoring/layout/device-matrix` and `scoring/layout/side-column`. A
  stack handed to any of them with `--stack` must be brought up with
  `--services viewport-probe`, whichever surface it is for: `services` holds
  for every surface of a spec, so their native rows are blocked without it
  too.

Each is started after the restarter, with its health waited on (or its
pages looked for), and only then named in the services line, which is
printed after them; `up` fails when the line leaves out a service it was
brought up with.

`stream-publisher` makes the publisher machine beside the stack: its
init script, its ufw rule (9400 from the stack's address as Mason answers
it, the machine's `address`), the
stack's Caddy route `/__e2e/publishers` and the handle's `publisher` (`{
machine, ip, url, token }`). It fetches `e2e/publisher/replayServer.ts` and
`rtmpPublish.ts` at the stack's commit, else (a commit from before they
moved) those under `e2e/rigs/streaming/`; the stack's services report
`stream-publisher` once the replay server's health answers, and `up` fails
when the commit has neither. A stack without it has no publisher machine,
route, rule or `publisher`, and its ledger none. Bring one up with it
through `npm run e2e -- stack up --services stream-publisher`.

`rtmp-bench` opens the stack's RTMP port (1936) to the address the bench's
phones publish from, and records it as the handle's `rtmpBench: {
address }`. With `--bench-ip` that is the address (which `--bench-ip`
opens on any stack), and nothing more is asked. Without it, once the stack
is healthy, `up` asks the stack's fault server who is calling (`GET
<origin>/__e2e/caller`, behind the fault token: the first
`X-Forwarded-For` hop Caddy saw) and runs `ufw allow proto tcp from
<address> to any port 1936` on the stack's machine. An address that is not
a public IPv4 or IPv6 one (private, loopback, link-local and the like)
blocks `up`: `rtmp-bench: the stack saw the caller as <address>, not a
public address`. `down` needs nothing more, as the machine goes.

Each key reaches the machine only inside the deploy script on ssh's stdin,
in a quoted heredoc and never as an argument, and lives in that machine's
serverConfig.json until the stack comes down; it is redacted from every
line printed, and no ledger, handle, run directory or result holds it.
A run brings its own stack up with what its spec declares; a sweep brings
one stack more up for each set of the services needing a secret that its
scenarios declare (one for `real-dictation` scenarios, one for `google-maps`
ones, one for those declaring both, one for `real-model`), and one for each
set of the streaming services (`stream-publisher`, `rtmp-bench`), which
need no secret but make a stack of their own, on the lowest free testing name Mason lists, or with `--names` on its
names after the plain stacks'. A scenario takes only a
stack that has every one it declares, the one with no others first; the
others take those stacks only when every other stack is full. Without a
set's secrets, the sweep brings no stack up for it and says so, and those
scenarios are blocked naming the secret. The other services, which need no
secret (`stack-builds`, `log-collector`, `viewport-probe`), make no stack of their own: every stack of
a sweep whose scenarios declare one is brought up with it, and they choose
no stack.

### Machine sizes

| Machine                                     | Size              | Set by                                                                                                                                           |
| ------------------------------------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| A pool stack                                | `s-4vcpu-8gb-amd` | `SIZE` in `stacks/pool.mjs`, used by `stack up`, `run` and the sweep; `--size` names another (lane C's broadcast stacks take `s-8vcpu-16gb-amd`) |
| A sweep's browser machine, one browser each | `s-4vcpu-8gb-amd` | `BROWSER_SIZE` in `browserDroplets.mjs`; the sweep's `--browser-size` names another. Not the daily image's `size`                                |
| A stack's publisher                         | `s-1vcpu-2gb-amd` | `PUBLISHER_SIZE` in `stacks/pool.mjs`                                                                                                            |
| The image builder                           | `s-4vcpu-8gb-amd` | `builderSize` in `images/stack.json`                                                                                                             |

A size is a DigitalOcean slug or `<cores>x<GB>` (`4x8`), read as Mason's
minimum cores and memory; Mason picks the cheapest size that meets them.
A pool stack also asks for a 50 GB disk (`STACK_DISK_GB` in
`stacks/pool.mjs`), as the image builder does (`BUILDER_DISK_GB` in
`images/image.mjs`): `npm ci`, the build and the images fill the 10 GB a
VM host gives its VM by default, while DigitalOcean's 4-core sizes
already carry 160 GB. A VM host offers disks only up to what it has free, so
one with less refuses the create (`No size has 50 GB of disk …`), and `up`
leaves that place for the next one rather than asking for less.
A Mason request names no CPU class, so a slug's `-amd` is dropped: every
machine is a Regular droplet (`lscpu`: DO-Regular), slower than the Premium AMD
droplets these sizes named before Mason. Wall-clock tests on these machines
are measured against that class, not against the older AMD runs.

The stacks boot from the streamtest image and the browser machines from the
stack image (`images/image.mjs`), both Mason snapshots. A snapshot's
minimum disk is its builder's, and Mason makes a machine from it only on a
size with at least that disk. So both images are built on the smallest size
made from them, and every larger size can boot them too: `images/stack.json`
keeps its `size`, `s-8vcpu-16gb-amd`. `builderSize` is in
`images/stack.json`, whose contents name the image, so changing it builds new images
on the next run that needs them.

`npm run e2e-stack` (`stacks/pool.mjs`'s own entry, which a person and the
reaper's launchd job call) keeps its usage and takes its
Mason from the Mason target, as the runner does (`MASON_API_KEY` with
`MASON_URL`, which has no default, else `mason login`'s
config); without one it stops before making anything. Its `up` brings up
a plain stack, seeded with `baseline` as the runner's are; a stack with
services is `npm run e2e -- stack up --services …`. A ledger
from before Mason (a DigitalOcean stack's) is never acted on: `status` and
`reap` name it, to be taken down with an older runner.

`reap` reads this machine's ledgers (`~/.config/teamstation-e2e/ledgers`), so
the reaper's launchd job (`app.teamstation.e2eStackReap`) goes on every machine
that brings up stacks, each with a TeamStation clone of its own: a stack
another machine's run left is unknown to it, and is destroyed only as an
orphan, after 24 hours. The reap loads no installed package, so the job
pulls and reaps and installs nothing.

`reap` (and `npm run e2e -- stack prune`, but not `up`'s own reap) also
takes down a stack that is idle: one this machine brought up, over two
hours old, that no run of this machine still holds (its ledger's process
is gone), whose machine has carried no more than 0.01 Mbps, in and out
together, for two hours. Each reap reads the machine's boot id and byte
counters through `mason ssh` and keeps that sample in
`~/.config/teamstation-e2e/ledgers/traffic/<id>.json`; a reboot, or two
samples more than 45 minutes apart, counts the quiet again. A stack nobody
uses carries about 0.001 to 0.005 Mbps. One in use passes 0.03, and one with
a publisher streaming to it carries several Mbps. A stack kept for later
runs is held by its traffic, not its process: a lone `stack up` exits once
it prints the handle. Without traffic, the stack's Mason TTL still ends it
after a day.

## Goldens

On the private testing bucket (Mason's TESTING_SPACE_SITE) (site.mjs `testingSpace()`), as
`goldens/<stage>/<suiteDir>/<goldenKey>.<sha256>.png`; a branch's stage is
its name with `/` turned into `_`. A TeamStation commit pins each golden in
`e2e/goldens/<suiteDir>/<goldenKey>.sha256`.

- `run … --accept-goldens <checkpoint>…` (or `sweep … --accept-goldens`)
  uploads the run's candidates into its own stage only (never develop or
  master) and rewrites the pins;
- `goldens merge --from <stage> --to <stage>` promotes a stage and records
  `promotions/<from>.json`; `goldens drop --stage <stage>` deletes a stage
  only after that;
- `goldens prune` deletes what no pin of origin/master,
  origin/develop (50 first-parent commits each) or an open branch names;
- `goldens import --from-store <dir> --manifest <file> --to <stage>` and
  `goldens pins --manifest <file>` move the old store in, pinning into this
  checkout.

## The sweep

```
npm run e2e -- sweep [--category c] \
  [--only <spec>#<scenario>[@<surface>]…] [--stacks K] [--names <pool name>…] [--browser-droplets N] \
  [--size s] [--browser-size s] [--stage s] [--fault f] [--accept-goldens <checkpoint>…] \
  [--max-devices <class>=<n>,…] [--exclude-devices <id>@<node>,…] [--allow-cloud] \
  [--build-ref <branch or commit> [--app-at-build-ref]] [--app <kind>=<id>…] [--dev-space <bucket>/<region>] [--secrets -]
```

Every scenario of this checkout's `e2e/manifest.json` on each surface it
declares, streaming's included (each on its own stack brought up with
`stream-publisher`). A sweep runs this checkout's HEAD, and only HEAD
(`sweep.mjs` `checkoutFor`): `--ref` is refused (check the ref out and
sweep there), as is a tree with uncommitted changes to tracked files, and a
HEAD no branch on origin points at (`git ls-remote --heads origin`), since
its stacks deploy only a pushed commit; each refusal exits 2 before
anything is made. Its browser droplets fetch TeamStation at HEAD's commit
from GitHub (committed files only; nothing is sent from the Mac), and its
stacks deploy the same commit. The sweep's directory keeps `sweep.log`, `ledger.json`,
`summary.json` and every run's directory. It brings K pool stacks (default 1, at most 16:
one per pool name) of HEAD's commit up, each on the lowest free testing
name Mason lists (with `--address-label`, that lane's), and runs two passes at once against them.
One plain stack runs up to three scenarios at once, which is enough for most
sweeps, and each set of keyed services still gets a stack of its own (below).
An exclusive scenario (one that changes its stack, such as
`platform/offline/cached-screens`) holds a stack alone while the others wait,
so a sweep with one plain stack and an exclusive scenario among others says
so in one line, naming `--stacks 2`. With `--names`, every
stack the sweep brings up takes its name from it, in order: the K plain
stacks first (without `--stacks`, as many as the names the sets of services
leave), then one per set of services (below). A `--names` with fewer names
than those stacks together blocks before anything is brought up, saying how
many it needs and which sets; the sweep never takes a free name outside it.
Every run, the Mac's and the browser droplets', gets the sweep's ref as
its `--build-ref`: `--build-ref`, else the checkout's branch, else (a
detached checkout) its commit, a commit in full. What it names is settled
once, before anything is made, when a Mac item installs an app (see "What
`--build-ref` names"), and every Mac run is handed the answer; each installs
the Mason build made at the stacks' commit, or with `--app-at-build-ref`,
which goes to every run beside it, at the commit `--build-ref` names. A build
Mason lacks is requested on a branch only: with no branch on origin that holds
HEAD's commit, a detached
checkout's sweep ends its device runs naming `--build-ref <branch>` (see
"Requested builds").
`--fault` and `--accept-goldens` go to every run, the Mac's and the browser
droplets', as `run` takes them, so a lane that may not open a browser on
the Mac can still run a fault or accept goldens. A fault's detect rows go to
this machine's ledger, the droplets' included. Accepted goldens go up into
the sweep's own stage (never develop or master, refused before anything is
brought up) and are pinned in the sweep's checkout; a browser droplet's run
reports them in `result.json`'s `runner.accepted`, and the sweep pins them
here.

- **the droplet pass** (`browserDroplets.mjs`): off. `--browser-droplets`
  above 0 is refused (Blocked, before anything is made): every browser row
  leases its browser from the Mason mesh, and a droplet's runner is handed
  no Mason key. Module 16 removes the pass; until then it reads: every browser scenario
  with no device role whose browser needs neither `video` nor `gpu`, and no
  dump world, dealt longest first to N browser droplets. A
  browser droplet runs no stack: it is a Mason test machine of its own from
  the daily image, labelled `teamstation-e2e-browser`, the sweep's run tag
  and `e2e-browser-<stamp>-<NN>`, reached only through Mason's relay and
  setting no firewall of its own, running maestro-d's
  stock headless `chromium` and this runner (TeamStation at the sweep's
  HEAD, fetched from GitHub at its commit), and it reaches its pool stack
  over HTTPS like any client. Like a client, it resolves names through
  public resolvers (1.1.1.1, 1.0.0.1, 8.8.8.8), not DigitalOcean's, which
  answers the Spaces endpoint with a private address that headless
  Chromium's Local Network Access check refuses to fetch from a public
  page; its setup fails if the endpoint still resolves privately. Each
  scenario's secrets go to its run on
  stdin, as the sweep fetched them from Mason: the testing secrets it needs
  (`testingSpace`, its declared names, its stack services'), and `jev` and
  `anthropic` when there; never `mason`, any other Mason key or a fixture
  secret's path. A droplet fetches that commit (`git fetch --depth 1`, tried
  three times) and runs `npm ci` and
  `npm run e2e.install` in it (which brings the Mason client), and installs
  Mason's command line with Mason's own installer
  (`install.sh --cli --user`, the release of the client's version, into
  `~/.mason/cli`, linked as `~/.local/bin/mason`), also tried three times, then runs
  `node e2e/runner/cli.mjs` there with that on its `PATH`; it builds no maestro-d and writes no settings file. Every browser droplet is destroyed when the pass ends;
- **the Mac pass** (`sweep/scheduler.mjs`): everything else, longest
  first, each as soon as all its roles can be met by free physical
  devices on Mason's nodes (or simulators where the spec allows them, `simulatorSlots` at
  once), and, for a browser row, a free browser slot (`browserSlots`, 4: the
  browser rows it runs at once, each leasing its browser from the Mason mesh).
  The pass claims a free mesh browser that serves the row's needs and hands
  it to the row's run, which tries it first and falls back to its usual
  ranking when another holder took it, and no lease of the run (its
  first or a later one) takes a browser the pass claimed for another row:
  it waits instead, naming that claim in its wait line and in a Blocked
  reason; the run reports the browser
  its first lease took, and the claim moves onto that one. A claim lasts
  until the mesh lists that browser leased or the row ends, never dropped
  because the browser was briefly not ready, attached or busy. While a
  started row whose claimed browser another holder leased has leased none,
  the free browser it would lease is kept for it, and other rows start on
  the rest. `--max-devices
ios-phone=1,android-phone=1` caps how
  many physical devices of each class the sweep holds at once: a role whose
  class is at its cap takes a simulator where the spec allows one, or waits,
  and a scenario needing more of a class than its cap is blocked, naming
  the cap (`device cap ios-phone=0`). With `simulatorSlots` 0 no role takes
  a simulator, whatever its spec says, so a role capped at 0 is blocked at
  once, and the runner itself makes no simulator under that setting or for
  a class at its cap. A hub that answers a create with "this hub shares
  only config.json devices" cannot make one: the next hub is asked, and
  with none left the role is blocked, not a harness error. A scenario that
  waits never holds back one behind it. What the mesh has is every device
  the sweep has seen listed, held or not, so a device missing from one
  listing (an iPhone re-enumerating) only makes its scenarios wait; one
  whose roles that may not use a simulator no set of those devices could
  meet at once (none of the need, or two iPhones on a mesh of one) is
  blocked at once.

Each stack runs up to `stackSlots` scenarios at once (default 3); an
exclusive scenario holds a stack alone. "Longest first" is the duration
each scenario last took (`durations`; a blocked row or a harness error,
a run ended at its ceiling among them, records none), else its spec's
`minutes`. The app
ids are `--app`, else `apps`. One summary counts every item's status once;
the sweep's directory (under `runsDir`) holds `sweep.log`, `ledger.json`
(every droplet it made, stacks and browser droplets), each run's directory
and `summary.json`. Every stack, and every browser droplet with its key, is
taken down whatever happened: a sweep that stops before its droplet pass
ends (its Mac pass threw) stops that pass and destroys its droplets itself. Exit 0
when every item passed, 1 when one did not, 2 blocked, 3 when the sweep
itself stopped. Stopped by a signal (^C, a kill), it starts no more runs,
first releases what its runs in flight hold (device leases by their
recorded ids, created simulators, local browser daemons; it waits a minute
at most), then asks Mason to release every lease labelled with its runs'
prefix (`e2e-run <stamp>-m…`) under their principal, logging each one, a
refusal, or `Mason: no lease of this sweep's runs left`.
A run whose lease Mason grants after that (a lease taken with its attach
answers only once the device is attached) releases it at once and blocks.
Then it takes down its stacks, each in its release list from the
moment its ledger is written, before its droplets are made: a stack still
being made is stopped at its next step, which takes down what it made, and
one that has not stopped in two minutes is taken down from its ledger, and
again once it stops, so what a create answering late made goes too. Then
its browser machines (labelled `teamstation-e2e-browser` and its run tag),
and it asks Mason once more, just before it exits, for a lease granted
meanwhile. What a killed sweep could not is destroyed by the next one once
twelve hours old, and by `reap` (every 15 minutes, its key's machines) once six hours old when
its sweep is not going on: its `ledger.json` names its host and pid (one
from before it did counts as going on until neither it nor its newest run's
`result.json` has changed for 24 hours), and a sweep with no ledger on the
machine is judged by its age alone.

The sweep's own listing of the target's devices rides out an outage the same way,
for up to five minutes, then the sweep stops as before. An item a hub
outage stopped mid-step runs again from its start, once, when the
outage struck before its scenario began, or mid-scenario in a scenario
that is not exclusive (one that is holds its stack whole because it
changes the stack as a whole, which its half run may have left changed);
it waits in the queue until the hub lists its devices again. Otherwise
its harness error, naming the hub, is its row, and the sweep goes on.

Each run has a wall-clock ceiling: max(10 min, 3 × its manifest
`minutes`), plus `deviceWaitMinutes` (default 20) once per device role,
since the runner procures its roles one after another and each may wait
that long for a busy device (`platform/tv-login/tv-qr#tv-qr-to-phone`, two
roles and 4 minutes, gets max(10, 12) + 2 × 20 = 52 min). A row still
waiting for a device ends Blocked by that wait, as before; only a run
whose own work hangs reaches the ceiling. The sweep then ends it as a
harness error, `ran past its ceiling of <N> min (…)`, and goes on. On the
Mac, the run has its own release registry, registered on the sweep's (so a
stopped sweep still releases it): past the ceiling the sweep abandons it,
refusing its stack calls from then on and cutting those in flight (a run
that wakes later cannot set a fault on, or seed, a stack another item now
holds), and releases what it holds (leases, created devices, its browser
daemon and profiles), waiting at most 2 min for that before it goes on.
An abandoned run that settles later accepts no goldens, appends no fault
ledger row, and writes its result.json as a harness error saying it was
abandoned. One abandoned while it restored a dump world over the stack's
ssh restores no further world, and its stack is retired (`…, which may
still write over <stack>, so <stack> takes no more items`): the restore
under way may still finish over the next item's data.
A Mac run whose hub outage could explain its ceiling (one it was still
riding out, or ride-outs that took a tenth of the ceiling or more) keeps
that outage on its row (`hubOutage`, and its reason names it), with
`during` the phase it was abandoned in, so the sweep runs it again as it
would a run the outage stopped (never an exclusive one abandoned
mid-scenario). A short blip it recovered from names nothing. On a browser droplet, the runner runs under `timeout
--kill-after=60 <seconds>`, and an exit 124, or 137 once the run reached
its ceiling, is the ceiling's row, naming the droplet. A 137 before the
ceiling is a SIGKILL no ceiling sent (the droplet's OOM killer, say): its
row is a harness error naming that, not the ceiling. Either way the run's
result.json brings nothing home (no fault ledger row, no golden pins), and
the pass stops the run's browser daemon there (`maestro-d stop --daemon
e2e-run-<runId>`, written to the droplet's log).
Either way, before the run's stack slot is freed, the sweep clears any
fault the run left set on its stack (`PUT <faults.url>fault` with
`{"fault":null}` and the stack's bearer token, from the stack's handle),
and for an exclusive scenario, which holds the stack whole, resets the Jev
and pages stand-ins it may have scripted (`PUT <faults.url>jev {}` and
`PUT <faults.url>pages {}`; a 404, no such stand-in, is nothing to reset).
A stack with no fault server has nothing to clear: the harness sets a
proxy fault only through one, and only an exclusive scenario or a sweep
with `--fault` sets one: for any other item a failed clear is only said,
and the stack kept. When a clear or a reset fails, the row says
so (`…, so <stack> takes no more items`) and the stack is retired: no
scenario takes it again. Once every stack is
retired, the scenarios still waiting end as harness errors, `every stack
of the sweep was retired after a run past its ceiling`, and the sweep
writes its summary once the runs still going end.

## Judging the AI checks

```
npm run e2e -- judge-eval [--import-from-store <dir>] [--budget-usd n] [--secrets -]
```

Scores the daemon's AI-check waterfall (Jev, Haiku, Sonnet, Opus) over the image
items of the labelled corpus on the testing Space (`corpus/manifest.json`
and its files), in this machine's browser through a local `mason daemon` of
its own (under the runner's daemon home, with the installed `mason`) whose attaches carry the caller's `jev` and `anthropic`. Each image is
opened alone on a margin-free page at its own width and height and asked
its question with `assertWithAI`. Log items are skipped; an `unsure` on a
defect is a miss. It merges `judges.waterfall` into
this checkout's `e2e/goldens/judge-bar.json`, keeping the other entries, for the
caller to commit; recall 0.95 and false failures 0.02 are the bar.
`--import-from-store` first copies the old store's `corpus/` into the
Space, skipping what is there. It needs `testingSpace`, `jev` and
`anthropic`, testing secrets fetched from Mason unless handed over on
stdin, and blocks without one before the browser opens.

## Settings

No settings file: `config.mjs` `loadConfig` answers committed defaults,
which the command line's flags override, and fixed paths in the runner's
state directory, `~/.config/teamstation-e2e/`. A `local.json` there, or
`TS_E2E_CONFIG` naming one, is read by nothing.

| Setting                                                                                                              | Value                                                                                                                                                       |
| -------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `deviceWaitBeforeStackMinutes`                                                                                       | 40: the wait for the first device of a lone run that makes its stack after its devices (`deviceWaitMinutes` for every other)                                |
| `browserSlots`, `deviceWaitMinutes`, `leaseSeconds`, `stackSlots`, `simulatorSlots`, `aiBudgetUsd`, `judgeBudgetUsd` | 4, 20, 3600, 3, 2, 1, 1; `--browser-slots` sets a sweep's browser slots                                                                                     |
| `apps`                                                                                                               | `teamstation-ios` and `teamstation-android`: `app.teamstation.develop`; `teamstation-tvos`: `app.teamstation.tv`                                            |
| `mailbox`                                                                                                            | the test mailbox                                                                                                                                            |
| `seats`                                                                                                              | none: the seat droplet holds no tester seat                                                                                                                 |
| `seatCommand`                                                                                                        | none: `TS_E2E_SEAT_COMMAND` or `--seat-command`; without either a seat fixture blocks (`a seat stack needs --seat-command <path> (or TS_E2E_SEAT_COMMAND)`) |
| `seatManifest`, `runsDir`, `ledger`, `durations`, `stateDir`                                                         | `seat-manifest.json`, `runs/`, `ledger.jsonl`, `durations.json` and the directory itself, in the state directory                                            |
| `testingSpace`                                                                                                       | the testing Space's endpoint and bucket; its key is the `testingSpace` testing secret                                                                       |
| `addressPairLabel`                                                                                                   | none: any free address pair; `--address-label` (run, sweep, stack up)                                                                                       |
| `excludeDevices`, `maxDevices`                                                                                       | none: `--exclude-devices` (run, sweep) and `--max-devices` (sweep)                                                                                          |
| `allowCloud`                                                                                                         | off: `--allow-cloud` (run, sweep)                                                                                                                           |
| `devSpace`                                                                                                           | none committed: `--dev-space <bucket>/<region>` (run, sweep, stack up), else Mason's `DEV_SPACE` testing secret                                             |

No credentials, and no Mason hub, client, binary or URL: the Mason target
is the caller's environment's (see "Devices through Mason"), and every
secret but the `mason` key of the run's machines a testing secret (see
"Secrets").

### Excluded devices

`excludeDevices` is a list of qualified device ids, `<id>@<node>` as
`npm run e2e -- devices` prints them, that the runner never leases, lists
as a candidate or counts as available: devices reserved for someone else
for a while, or one that fails every attach. It is `--exclude-devices
id@node,id@node` on `sweep` and `run`, for that command; a standing
exclusion is Mason's node device configuration. It applies wherever a device is chosen: the mesh's candidates,
the sweep scheduler (an excluded device is never set aside, and does not
count toward what the mesh has), the runner's procurement (an excluded
device the sweep set aside is passed over) and its wait for a free device.
A role whose every matching physical device is excluded, with no
simulator or cloud phone to take, is blocked at once naming them (`no
physical ios-phone that is not excluded: the mesh's matching ios-phone
devices are excluded: …@node-k (excludeDevices; asked: …)`), not left to
wait. A sweep logs its exclusions once at its start, and a run once
before it procures its devices.

```
npm run e2e -- sweep … --exclude-devices FAKE13PRO01@node-k,FAKEPIXEL801@node-k
```

### Device quarantine

A sweep stops giving items to a device whose runs end two times in a row
(`QUARANTINE_AFTER`, `sweep/scheduler.mjs`) in a harness-error at device
setup: an iPhone missing from the app's provisioning profile (`failed to
install app: your app is not properly signed for this device`), or one
whose WebDriverAgent will not build. Each run's `result.json` names the
setup step a harness-error stopped in `runner.setupFailed` (`{ phase,
role, device }`, the phase one of `prepare`, `lease`, `attach`, `build`,
`installApp`, `clearState`, `serverLink`, `launch`, `browser` or
`handoff`), and only a step on a physical device names one. A hub outage,
a blocked run or a scenario's own failure counts against no device, and a
run that gets the device through setup resets its count. The sweep logs
one line naming the quarantined device and its last error, hands it to
each later run as excluded, and lists it under `quarantined` in
`summary.json`. Its items go to other matching devices, or are blocked
with `the only matching devices were quarantined this sweep: …@node-m
(<last error>)`. The quarantine ends with the sweep; Mason's node device
configuration is the durable form.

### Cloud phones

`--allow-cloud` (on `run` and `sweep`; the setting `allowCloud`) lets a
role run on a real phone in AWS Device Farm, leased through the Mason node
that holds the credentials (`cloud.mjs`), once no free physical device or
allowed simulator meets the role, before the wait. A role goes there only when it is an
`android-phone` or `ios-phone`, declares none of `camera`, `microphone`,
`push`, `keyboard-hardware` and `bench-webcam`, and its spec file and the
rigs it imports (not `e2e/core`) call none of the steps a cloud phone
refuses: screen recordings and streams, `addMedia`, traffic shaping and
network conditions, `setPermissions` (iOS), airplane and dark mode,
biometrics, `uninstallApp`, notifications, the keychain and `clearState`.
TeamStation's needs vocabulary declares none of those steps, so the source
is read, for the whole file, for the call forms that make them
(`m.clearState(`, `.setPermissions(`, `startRecording(`,
`launchApp({ clearState: true })`, a permission map such as
`permissions: { all: 'unset' }`): a word in a comment or a string, a
field's name or type (`permissions: string[]`) and a method's declaration
are no call. What a cloud phone may cost is Mason's: its one cloud budget
refuses a lease past it, and the runner keeps no trial gate, cap or spend
ledger of its own. The lease has a 5-minute idle release; the runner skips `clearState` on
the fresh phone, releases it as soon as the scenario ends, and writes the
device minutes the release reports to `run.log` and `result.json`'s
`runner.cloud`. The harness is told the phone is a
cloud one (its `platformInfo` says `android-cloud` or `ios-cloud`, never a
simulator), so `result.json` and the golden keys label it
`android-cloud-device-<size>-<os>`, not the `android-simulator-…` Device
Farm's Pixels report themselves as.
