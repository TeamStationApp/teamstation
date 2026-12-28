# Contributing to TeamStation

What a change to TeamStation needs to know: where things live, the
conventions, how to run and test it, and how live streaming hangs together.
For what TeamStation is and how to try it, see the [README](README.md).

The native apps — TS Director, TS Cameraman, TS Distributor and the rest — are
in `mobile/apps/`, and each has its own README with its build scripts and
tests. See [`mobile/README.md`](mobile/README.md). The guidelines for coding
agents are in [`AGENTS.md`](AGENTS.md).

**The source is `src/`, and it is the only thing built here.** One
`package.json` at this level, one lockfile, one set of tsconfigs.

## Layout

| Directory | What lives there |
| --- | --- |
| `src/common/` | Types and cleaners shared by server and app. No I/O, no Node-only imports. |
| `src/server/` | Express 5 API, clustered across every CPU. Postgres through Kysely. |
| `src/migrate/` | The database migrations, their runner and its command line. |
| `src/app/` | The client. `react-native-web` renders it in a browser; `ios/` and `android/` render the same files on a phone — see `src/MOBILE.md`. |
| `ios/`, `android/` | The native projects, beside the package because that is where React Native takes its project root from. The server build leaves them out. |
| `src/maestro/` | Flows that walk every screen on a phone, run at every gate. |

## Where the site's address lives

`src/common/primaryUrl.ts`, and nowhere else:

```ts
export const PRIMARY_HOST = 'app.teamstation.app'
```

**A host, not a URL — no scheme is written down anywhere.** `https` is
implied, except for an IP address or `localhost`, which imply `http`; those
are the two things nobody holds a certificate for and the two things a server
you are running yourself is reached by. RTMP is always `rtmp://`, there being
no encrypted RTMP here to choose between.

Everything builds its URLs from it: playback links, invites, sign-in e-mails,
the RTMP address an operator pastes into a camera, and the address TS Director
talks to. Swift cannot import a TypeScript module, so `AppServer.defaultHost`
in `TeamStationKit` carries the same string — and a test on each side reads
the other language's source and fails if the two disagree.

A deployment that is **not** production says its own name once, in its own
`serverConfig.json`:

```json
{ "primaryUrlOverride": "devhost2.example-ts.test" }
```

Optionally with a port — `127.0.0.1:9100` for a server you are running
yourself. Production leaves it empty, because production is the address in the
source.

It was three places once — a literal in the iOS app, a copy saved into every
iPad's settings, and a line in each deployment's `serverConfig.json`. When the
site moved from `tube2.gamestation.co` to `app.teamstation.app` the saved copies
did not, and a Director went on asking PeerTube for its games, getting a 400
with an empty body, which reads as nothing being wrong at all. A committed
`config.json` fixed that and introduced its own: a branch wanting a
development server had to edit a tracked file, and then remember not to land
it.

## Conventions

- **TypeScript only, Node 24.** No Python, no Java.
- **`cleaners` on every API request and response**, in both directions. Declare
  `export const asFoo = asObject({...})`, then
  `export type Foo = ReturnType<typeof asFoo>`.
- **One error shape** for every failure the API returns — see
  `src/common/errors.ts`.
- **camelCase filenames**; `PascalCase` only for React components.
- **Prettier as configured in `.prettierrc.json`**: no semicolons, single
  quotes, 80 columns, `arrowParens: avoid`, no trailing commas. Imports are
  sorted by `eslint-config-standard-kit`.
- Tests are `<subject>.test.ts` beside their subject, run by mocha through
  sucrase — `npm test` from this directory sweeps `src/**`.
- **Every feature branch updates `CHANGELOG.md`** under `## Unreleased`, one
  `- added:`, `- changed:` or `- fixed:` line per change. See `AGENTS.md`,
  "Update the changelog".

## Running it

Everything is driven from **this directory** — the package, the lockfile and
the tsconfigs are here, and `src/` is the source they build.

```sh
npm install
npm run migrate      # create or update the schema
npm start            # API on 127.0.0.1:9100
npm run start.ingest # live RTMP ingest on live.port
npm run start.web    # the app on 127.0.0.1:8080, rebuilt as you save
npm test
npm run lint
```

`npm run build` compiles `src/` to `lib/` and `npm run build.web` bundles the
app to `dist/`, both at the root.

**Run `npm run prepare` in every clone and every worktree after `npm ci`.**
The committed `.npmrc` sets `ignore-scripts=true`, so installation does not
run it automatically. Keep that policy; run `prepare` explicitly. Git shares
`core.hooksPath` across worktrees, but each worktree needs its own generated
`.husky/_/pre-commit` launcher and its own dependencies. Check both:

```sh
git config --get core.hooksPath   # .husky/_
test -x .husky/_/pre-commit
```

The pre-commit hook runs no test: lint, typecheck and the test suites never
run on the computer making the commit. They run on a Mason test machine, in
the commit gate (`remotePrecommit.sh <worktree>` from the teamstation-commit-gate
skill, which records `passed/<tree>` under
`~/.local/state/teamstation-commit-gate/`), and in CI. The hook checks that the
gate passed the tree being committed (through loop-kit's `kit gate commit`
when it is installed, else that record), or that the commit is inside a round
of a run on round gating, whose gate runs once on the round's combined tree.
Without a pass it refuses the commit and names the gate to run.

The commit gate is a maintainers' tool and is not in this repository. Without
it, commit with `TS_NO_COMMIT_GATE=1 git commit`: the hook skips the pass check,
the commit-msg hook still drops a `Co-authored-by:` trailer, and the tests
workflow runs `npm run precommit` on every pull request. Do not use
`git commit --no-verify`, which skips the commit-msg hook too.

`npm run precommit`, which the gate and CI run, runs lint, typecheck, `npm run e2e.ready`, `npm test` and
the end-to-end runner's own tests (`npm run test.e2eRunner`), stopping at the
first failure. `e2e.ready` installs the runner's packages
(`npm run e2e.install`, into `e2e/runner/node_modules`) when the clone has
none, and stops, saying to run `npm run e2e.install`, when they are out of
date. On a pull request the tests workflow also runs
`npm run -s e2e -- validate --strict`, the end-to-end tests' own rules. It is
not part of `precommit`. Run it before pushing a change under `e2e/`, one that
moves or deletes a file a test's `covers` names, or a new migration (a dump
world may fall only so far behind), after `npm run chat-crypto` and with
PostgreSQL 18's `pg_restore` on PATH. `npm test` runs the files in groups,
each in a mocha process of its own, as many at once as there are cores but
one (`TS_TEST_JOBS` sets how many; `TS_TEST_JOBS=1` runs one at a time), and
prints each group's output as it ends. It takes about 17 minutes on a 4-core
CI runner, and less on more cores. It needs Node 24,
FFmpeg 9.0.1 (with libx264/libx265), Redis, and PostgreSQL 18 with its
contrib modules (`auto_explain`), reached as a superuser test role: the suite
creates disposable test databases and roles, sets `session_replication_role`,
and loads `auto_explain` to hold the notification tab pages to the rows their
executed plans read; the notification tab page tests say so when the role
may not load it. Set `ffmpegPath` in the gitignored
`serverConfig.json` to that executable, set `TS_FFMPEG` to the same path
for the standalone media fixtures, and put its directory on PATH. Tests
use `TS_TEST_DATABASE_URL` or
`postgres://localhost:5433/postgres`; use a dedicated local test cluster.
Redis uses `TS_TEST_REDIS_URL` or `redis://127.0.0.1:6379/15`; reserve that
database for one test run at a time.
`npm test` includes source unit tests, database/API/media integration tests,
and bundled rendered-component tests, including native navigation adapters.
Browser/device `*.e2e.ts` scenarios require their own environments and are
not part of this command. The real-model evals, `*.models.ts`, ask Claude and
cost money: `npm run test.models` runs them and reports each one's pass rate
and spend (`scripts/testModels.mjs`).

`npm run test:portable` adds the event-control, deployment, hosting and
coverage-provenance contracts. Hosting tests need Caddy 2.11 or newer; set
`CADDY_BINARY` to its executable path (the default is Homebrew's Apple Silicon
path). Deployment tests need the locked Ruby bundle:

```sh
# Use Ruby 4 and Bundler 4.0.3 on PATH.
export BUNDLE_GEMFILE="$PWD/scripts/deploy/Gemfile"
export BUNDLE_PATH="$PWD/vendor/bundle"
BUNDLE_FROZEN=true bundle install
npm run test:portable
```

The system plist-reader check runs on macOS; Linux reports it as pending
while still running the Ruby profile and Xcode-project checks. Real signing,
Mason and hosting integration checks remain opt-in; a pending
case is not evidence that its external environment passed. GitHub Actions
runs `Test baseline` and `Portable contracts` on pushes and on the PR merge
result. Require both checks in the master ruleset, with branches up to date:
local hooks can be bypassed, and merely adding a workflow does not make its
checks required. The local gate checks the working tree; CI checks the actual
committed merge result, including partially staged changes.

Configuration is written by `cleaner-config` to `serverConfig.json` **at the
root** on first run; it is gitignored, and every field has a default.

## Live streaming

A game can be given a stream URL with its key in it — `rtmp://host:port/live/…`
— which is pasted into streaming software or picked from a list by TS Director.
One stream arrives and is recorded as this machine's own HLS, `-c copy`. The
split can also send it onward to further RTMP destinations, also `-c copy`.

| Piece | Where |
| --- | --- |
| The RTMP ingest and the split | `src/server/live/splitter.ts` — node-media-server, one ffmpeg child per leg |
| What keeps it in step with the database | `src/server/live/controller.ts` |
| Keys, their window, and sealing | `src/server/live/streamKeys.ts`, `src/server/live/secrets.ts` |
| Turning a finished stream into a recording | `src/server/live/finishVideo.ts` |
| The Space, and proving the copy arrived | `src/server/media/spacesVideo.ts` |

Four things are worth knowing before changing any of it:

- **The ingest is a process of its own.** Two processes run from the same
  build, read the same `serverConfig.json`, the same database and the same
  `mediaDir`, and never share a restart:

  | Process | Start | Owns |
  | --- | --- | --- |
  | The API | `npm start` (`src/server/index.ts`) | HTTP, sockets, the stats builder and the push sender; writes `live_streams` rows and mints playback and publish URLs |
  | The ingest | `npm run start.ingest` (`src/server/ingest/main.ts`) | the RTMP port and the ffmpeg children writing each game's HLS |

  The API never calls the ingest: an endpoint writes the `live_streams` row,
  its trigger sends a `live_changes` notice on the change feed when the write
  commits, and the ingest's controller acts on it within about 100 ms. So an
  API that crashes or is restarted for a deploy leaves every publisher
  connected and every recording growing; viewers lose the picture until the
  API answers again, and the playlist then has the gap in it. Locally, start
  both, in either order.

  The ingest starts nothing until it holds the RTMP port. Then — and only on
  its own cold start — it sets leftover `publishing` rows to `idle`, since the
  ffmpeg children of the previous ingest died with it. It answers
  `GET /health` on `127.0.0.1` alone, at `live.healthPort` or
  `listenPort + 1000`: `200 {"ingest":true}` while its RTMP listener is up,
  `503` while it is not.

  **One ingest per deployment.** A publish and every reconnect of its key
  land on the one ingest, whose ffmpeg is the only writer of that video's
  directory (`append_list`, numbering read back by `playlistContinuation`).
  A second ingest accepting the key would be a second writer on the playlist,
  and a balancer spraying reconnects cannot see the key inside the RTMP
  connect. More than one ingest machine needs a key pinned to one owner for
  the life of a publish; that is a later change. The API is the tier that can
  sit behind an ordinary balancer.

  **Restarting the ingest drops every game,** so an app deploy never does it.
  It is a separate action that runs only when
  `node lib/server/live/ingestQuiet.js` exits 0 (no row `publishing`; 1 when
  one is, 2 when the database cannot be read). A migration that changes a
  column the ingest reads stays additive until the ingest has been started
  on the new build.
- **A video's `kind` is `live` for ever**, including long after the stream has
  finished and become an ordinary recording. `status` is what moves: `live`,
  then `processing`, then `ready`.
- **Keys are sealed, not hashed.** Unlike a session token, a stream key exists
  to be read back and pasted, so `live_streams` keeps both a hash (to check an
  incoming publish against) and a sealed copy (to show again). Changing
  `sessionSecret` makes the sealed copies unreadable, which means rotating
  every key rather than recovering them.
- **Media under a secret path is public to whoever holds the path.** A video's
  pieces and recording sit under `videos/<id>-<secret>/`
  (`src/server/media/videoPrefix.ts`), public-read and served through the CDN
  with no signature. The path is only handed out with a playlist, after the
  playlist route's own checks. Nothing takes it back: hiding the video,
  replacing it with an upload, or removing someone from the team stops the
  API serving them a playlist, but a path they already hold keeps working
  until the video is deleted (and, at the edge, for up to 10 minutes after).

Locally, `npm run fake-space` stands in for the object store with
signatures enforced, so the whole path — live, ended, packed up, uploaded,
verified, swept — runs on one machine with no network and no bill.
