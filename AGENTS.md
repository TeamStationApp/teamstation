# Agent guidelines for teamstation

## Source directory map

Read `src/DIRECTORY_MAP.md` before exploring the source. Whenever files or directories
under `src/` are added, moved, renamed, deleted, or otherwise structurally changed,
check whether `src/DIRECTORY_MAP.md` needs updating. Include any required map update
in the same commit as the structural change. Keep the map within 4,000 characters,
with paths relative to `src/` and naming only files or folders in the shipped source
index. Tess receives this compact map in her cached system prompt.

## Push your work

**Do not leave code on the local machine, committed or uncommitted.** Local commits are not
backed up remotely. Push changes so maintainers can review them from any workstation.

- Commit and `git push` as soon as a change is coherent. Do not wait to be asked.
- Feature branches only. Never push directly to `master`.
- **Never force-push `master` or `develop`.** Force-pushing your own feature branch, to fold
  fixups or rebase it, needs no say-so: use `--force-with-lease`, after pushing a backup
  branch of what it replaces.
- Anything else genuinely destructive — deleting someone else's branch, rewriting history
  someone else's work builds on, discarding someone else's commits — requires explicit user approval.

If a change is not ready to push, it is not finished; say so rather than leaving it on disk.

## Update the changelog

Every feature branch adds its changes to `CHANGELOG.md`, under `## Unreleased` at the top, in the
same branch as the change. A branch is not ready for a PR or a merge without it.

- One line per change, starting `- added:`, `- changed:` or `- fixed:`, kept in that order. Write
  what a person using the app (or building it) sees, not how the code does it.
- Add only under `## Unreleased`. Never edit a released version's section.
- A release moves the `## Unreleased` lines under a new `## <version> (<YYYY-MM-DD>)` heading, and
  the commit Mason built the published store build from is tagged `v<version>`. The tag goes on
  the build that is live in the App Store, matched by its build number, not on the commit that set
  the package version.
- The same privacy rules apply as everywhere else in this repository: no real names, teams or
  places.

## This repository is public: privacy and security

Everything committed here — code, tests, fixtures, docs, comments and commit messages, in every
commit of every branch — is published. A branch is not ready for a PR or a merge until you have
reviewed it for what follows and fixed what you found.

### Never commit

- **Real people's names**: players (most of them children), parents, guardians, coaches,
  scorekeepers, users. Nor anything that identifies them indirectly: their teams, clubs, leagues,
  fields, schools or neighbourhoods, real game dates and scores, screenshots or photos of rosters.
  Keep author attribution in `package.json`; use neutral roles in documentation.
- **Credentials of any kind**: API keys, tokens, passwords, private keys, session or signing
  secrets, invite codes, stream keys, including "test" values copied from a real system.
- **How the servers are laid out or run**: hostnames other than the public product domains,
  addresses of real networks (the test bench included), which port or database serves what in
  production, bucket, cluster, cache and volume names, server paths, process-manager and
  reverse-proxy setup, deploy and provisioning steps, firewall rules, SSH access, which accounts can
  do what, and counts or contents of production data. Deployment scripts and runbooks are kept in a
  separate private repository: never add them here. The end-to-end runner (`e2e/runner/`) is not one:
  it assumes Mason, which is open source, the way a Jenkinsfile assumes Jenkins, and lives here. It
  is handed every secret and infrastructure name it uses (server and host names, buckets, regions,
  keys), and its code and comments name none of them.
- **Personal device identifiers**: UDIDs, serial numbers, MAC addresses, device names
  (`<name>'s iPhone`), Wi-Fi network names, local hostnames, home-directory paths.
- `Co-authored-by:` trailers.

### What to use instead

| Instead of                                | Use                                                                                                                                                                       |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A person's name                           | A real MLB player's name. A team named for its coach takes an MLB player's surname.                                                                                       |
| A real team, league, club, field or place | A neutral invented one.                                                                                                                                                   |
| A real network address                    | `192.168.x.x` where the code needs a private address, otherwise a documentation range (`192.0.2.x`, `198.51.100.x`, `203.0.113.x`). Never an address from a real network. |
| A hostname                                | `*.example.test` (or `example.com`).                                                                                                                                      |
| A server or home path                     | `/var/app/...`, `/Users/dev/...`.                                                                                                                                         |
| A device identifier                       | A zero-filled value of the same format (`00000000-0000-4000-8000-000000000001`, `02:00:00:00:00:01`), keeping any prefix the code requires.                               |
| A secret, code or key                     | A placeholder of the same shape.                                                                                                                                          |
| Prose about the infrastructure            | The engineering reason without the layout: "behind the reverse proxy, the client address comes from X-Forwarded-For", not where the proxy runs or what it forwards to.    |

A player shipped in the app itself (the placeholder teams of Practice Scoring) is no real person:
the name joins one MLB player's first name to another's last name.

### Before every PR or merge

1. **Read every commit on the branch yourself**, in order, with its message:
   `git log --reverse --format='%n==== %h %an%n%B' -p origin/master..HEAD`. Read every added file in
   full, not only the hunks, and open every added image, video, audio file and PDF.
2. Ask of each line whether it could identify a real person, or help someone map or reach the
   servers. When you cannot tell whether a name is real, replace it.
3. **Fix each finding by hand**, one occurrence at a time, in the file with the context in front of
   you. No search-and-replace tools, regex replacement or scripts: use `grep` only to find what is
   left. Keep the shape the code and tests rely on (length, initials, a required prefix, an escaped
   apostrophe) and keep it consistent across every file that refers to the same thing.
4. **Fix it in the commit that introduced it**, not in a commit on top: the history is published
   too. Fold the fixes in with fixup commits and a rebase of your own branch.
5. Change data only (fixtures, test strings, comments, docs, commit messages), never behaviour, and
   run the tests the changed files belong to.
6. Optionally, check for credentials with gitleaks:
   `gitleaks git --log-opts="origin/master..HEAD"`. It is a second opinion, not the review.
7. When you hand the branch back or open the PR, say that you did this review and what you changed,
   by kind, without quoting what you removed. Tell the user at once about anything that may already have
   leaked: a credential has to be rotated and an invite code revoked, whatever the history says.

## Test coverage

- Every fix or feature needs appropriate regression tests: unit tests for isolated
  logic, integration tests for boundaries and persistence, and end-to-end tests
  for user journeys. Use the combination appropriate to the behavior.
- Keep unit-only coverage gates at **90% minimum**. Require **95% minimum
  combined executable-line coverage** from unit, integration, and end-to-end
  tests for the production code implementing the work. Apply the combined gate
  to changed executable lines in each changed file and overall; new production
  files must meet 95% across their executable lines. Do not require unit tests
  alone to reach 95%.
- Merge measured coverage counters from the same source revision before
  calculating combined coverage. Never average percentages, count passing tests
  as coverage, or infer end-to-end coverage from screenshots.
- Include every fix/feature and its affected production code in the coverage
  scope. Missing instrumentation or source maps is a failure, not an exclusion.
  Exclude test code, fixtures, generated code and type-only declarations; do not
  exclude uncovered production paths or add meaningless tests to raise the score.
- Run the relevant tests and coverage gate before declaring the work complete.
  Report the measured combined percentage, scope, and any remaining gaps. For UI
  tweaks, use `coverage.uiTweaks` against the feature branch's integration base.

## UI rules

Before adding or changing a screen, read [docs/ui-rules.md](docs/ui-rules.md). A picker of more
choices than fit on one line is a list of rows, never pills, and stacked Cancel actions are centered, using blue beneath a red destructive primary and red otherwise.
Pill labels stay on their straight run, with horizontal padding of at least half
the explicit shell height; see the pill rule in that document.
A search field floats at the bottom of its screen and rises above the keyboard when
focused; see "A search field floats at the bottom" in that document.

## API design

Before adding or changing a route under `/api/v1`, read [docs/api.md](docs/api.md). A filter
or a search is a query parameter on the collection that already exists, never a new path.

## Dictation phrases

When a sentence scores wrong and you add it to the dictation prompt, add that sentence to the
Haiku integration tests and rerun all of them. See [docs/dictation.md](docs/dictation.md).

## TS Director: pass the device UDID

Whenever asked to **fix, change, or finish** TS Director (`mobile/apps/tsDirector`), treat
verification as part of the work — not an optional follow-up.

### Device

- Do **not** hard-code a simulator or hardware UDID in scripts, tests, docs defaults, or agent
  rules.
- The user specifies the target for the run. Pass it as `DIRECTOR_DEVICE_UDID` (or
  `DIRECTOR_SIMULATOR_UDID` for a simulator). Fail if it is missing.
- A test must not name a device; it reads the UDID from the environment and passes it to
  maestro-d as `device:`, so the same test can hit different iPads.
- Do not boot or shut down simulators. Target an already-running instance.
- Do not use the 2018 A12X unless the user explicitly selected it.

### How much testing

After the code change, run **as much of the testing that already exists** as the change can affect:

1. Once per checkout, a `clientConfig.json` in `mobile/apps/tsDirector/` (gitignored: the signing
   team and the app link host, from the deployment repository's `appLinks.mjs client director`);
   every Director build and test script stops without it
2. `DIRECTOR_DEVICE_UDID=<udid> ./scripts/build-sim.sh` (simulator) or `build-device.sh`
   (hardware) so there is an `.app` to test
3. `DIRECTOR_SIMULATOR_UDID=<udid> ./scripts/test-unit.sh` when Swift logic changed
4. The maestro-d TypeScript tests that cover the product/UI/pipeline area you changed (see
   **UI and device tests** below)

Quote the line that names the UDID. Fix failures before handing back.

### Before launching a build on an iPad holding footage

Retention sweeps the camera archive at app launch. Check the build's retention settings before
running anything against an iPad with an unrecovered take on it. A short retention window can
delete an unrecovered take, so check the setting before that build.

## UI and device tests: Mason in TypeScript

Every UI, simulator, emulator and device test is driven by **Mason** and written in
**TypeScript** against its JavaScript client, `import { Mason } from '@edge.app/mason'`,
loaded from the package directory `MASON_CLI_ROOT` names (`mobile/test/maestroD.ts` shows how).
The binary is `MASON_CLI_BIN`, the `mason` installed on the machine. Both are set by the end-to-end
runner: run under it (`npm run e2e -- run | exec`). This
applies to every app in the repository: TS Director, TS Cameraman, TS Watcher, TS Distributor and
the web app in a mobile browser.

- **No new Maestro YAML flows.** Do not add `.yaml` flows, and do not use `maestro-runner test` or
  `scripts/run-maestro.js` as the test for new work. The YAML flows that already exist stay until
  someone migrates them; they are not the standard, and they are not required for handing back.
- Write a test as `e2e/tests/<category>/<feature>/<behaviour>.e2e.ts`, whichever app it drives
  (`e2e/README.md`, "Writing a spec"). Every pull request refuses a new one anywhere else.
- Each agent uses its own daemon name (`MASON_DAEMON=<name>`); daemons are not shared. Run
  `mason daemon ps` before attaching, and always pin the device with `device:`.
- Mason's daemon docs are in its repository's `engine/docs/daemon/` (`js.md`, `rest.md`,
  `cli.md`, `commands.md`).
- A result on a real device is confirmed with a frame from the bench webcam as well as a Mason
  screenshot.
