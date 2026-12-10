// Browser droplets: the sweep's no-video, no-GPU browser scenarios, each
// run by the runner on a droplet of its own that runs no stack and reaches
// a separate pool stack over public HTTPS, like any client.
//
// N Mason test machines come from the daily image (a Mason snapshot that
// already holds Node, Go and the `runner` user), labelled
// `teamstation-e2e-browser`, the sweep's run tag and `e2e-browser-<stamp>-NN`,
// recorded in the sweep's ledger as soon as each is asked for. A browser
// runner serves nothing, so it asks Mason for no public address or name and
// sets no firewall of its own; Mason reaches it through its relay alone. As `runner`, a setup script
// unpacks teamstation-devops at the runner's own commit (sent as an archive:
// the repository is private, and a droplet holds no GitHub credential),
// fetches TeamStation at the ref, and runs `npm ci` in each, three tries
// with a backoff. devops's `npm ci` brings the packed Mason client
// (vendor/mason), and its runner fetches the pinned linux `mason` binary
// into its own state directory at its first local daemon (mason.mjs): no
// maestro-d is built, and no settings file is written (config.mjs reads
// none). The browser is the mason daemon's cdp default, the stock headless
// `chromium` that driver downloads at its first attach; the image's Google
// Chrome is not used.
//
// Each droplet then works through its share, longest first: for each
// scenario it takes a slot on one of the sweep's stacks, runs the runner
// there with the secrets on the command's stdin (the testing secrets it
// needs, as the sweep fetched them from Mason, and `jev` and `anthropic`
// whenever there, for its local daemon's attach; the droplet has no Mason
// key), and copies the run
// directory back. Every machine of the run's tag is destroyed in `finally`,
// whatever happened; Mason's TTL ends any that outlive the process.
//
// A blip on the way to a droplet is ridden out (steadyHost): every ssh and
// scp is tried again after 5, 15 and 30 seconds, each retry said, but only
// when that is safe. A command that may run once (the setup scripts, which
// move the files they are handed, and the run itself) is tried again only
// when ssh never reached the droplet, so it never started; a session that
// dropped mid-run may have run it, so the run is not started again, and its
// run directory is fetched as usual. A copy, a fetch of the results and the
// read-only browser report are safe to repeat, so any ssh failure (exit 255)
// is tried again.
//
// Each run has the sweep's ceiling, max(10 min, 3 × its manifest minutes)
// (harness.mjs runCeilingMs; a droplet item has no device role, so no
// device wait): the runner runs under `timeout`, and a run that outlives it
// (exit 124, or 137 once `--kill-after` had to kill it past the ceiling) is
// that row's harness error naming the ceiling and the droplet. A 137 before
// the ceiling is a SIGKILL no ceiling sent (the droplet's OOM killer, say):
// a harness error naming it, not the ceiling. Either way the run's
// result.json brings nothing home (no fault ledger row, no golden pins),
// and its runner had no chance to clean up, so the pass does, before the
// run's stack slot is freed: it clears the stack's fault (clearStackFault),
// retiring the stack when that fails, and stops the run's browser daemon on
// the droplet.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { REPOSITORY } from './config.mjs'
import { readSuite, writePin } from './goldens.mjs'
import {
  ceilingReason,
  clearStackFault,
  runCeilingMs,
  runnerArgs,
  slugOf,
  taintedReason
} from './harness.mjs'
import { imageSnapshot } from './images/image.mjs'
import { MASON, masonHomesOf } from './mason.mjs'
import { destroyLabelled, requestOf } from './mason/machines.mjs'
import { execFile } from './mason/remote.mjs'
import { unreached } from './mason/sshRetry.mjs'
import { withRetries } from './netRetry.mjs'
import { AI_KEYS, Blocked, RETIRED_KEYS } from './secrets.mjs'
import { BROWSER_TAG, browserDropletName } from './stacks/names.mjs'
import { shellQuote } from './stacks/pool.mjs'
import { keyOf } from './sweep/items.mjs'
import { FIXTURE_SECRETS, neededSecrets } from './testingSecrets.mjs'

export { BROWSER_TAG }

const HOME = '/home/runner'
/** A browser machine's size, unless the sweep's `--browser-size` names another: its own, not the daily image's `size`. One browser runs on each. */
export const BROWSER_SIZE = 's-4vcpu-8gb-amd'

/** How long a browser machine lives: a sweep's longest share, with room; the sweep destroys it at its end. */
export const BROWSER_TTL_MINUTES = 24 * 60

/** A browser machine's own label: `e2e-browser-<stamp>-NN`, within Mason's 60 characters whatever the sweep's label. */
export const browserMachineLabel = (stamp, index) =>
  `e2e-browser-${stamp}-${String(index).padStart(2, '0')}`

/** TeamStation's build of its chat crypto addon, which `npm ci` does not make. */
export const CHAT_CRYPTO = 'scripts/chatCryptoBuild.mjs'
/** The scheduler addon's build script in a TeamStation checkout. */
export const SCHEDULER = 'scripts/schedulerBuild.mjs'

/** Where a droplet keeps the stacks' handles, the run directories and the checkouts. */
export const DROPLET_PATHS = {
  stacks: `${HOME}/stacks`,
  runs: `${HOME}/runs`,
  devops: `${HOME}/devops`,
  teamstation: `${HOME}/teamstation`
}

/** The handle a droplet's runner gets: what the harness reaches the stack by, nothing it could reach the droplet with. */
export function dropletHandle(handle) {
  return {
    id: handle.id,
    name: handle.name,
    origin: handle.origin,
    ...(handle.faults == null ? {} : { faults: handle.faults }),
    ...(handle.pagesOrigin == null ? {} : { pagesOrigin: handle.pagesOrigin }),
    services: Array.isArray(handle.services) ? handle.services : []
  }
}

/**
 * The secrets a droplet run is handed on its stdin: the testing secrets the
 * scenario needs (testingSecrets.mjs neededSecrets: the Space, its declared
 * names, its stack services', …) and the AI keys, each when the sweep has
 * it. Never a DigitalOcean key, and never a fixture secret, whose value is a
 * path on this machine.
 */
export function secretsForDroplet(secrets, item = {}) {
  const { names, optional } = neededSecrets({
    ...item,
    browser: item.browser ?? {}
  })
  const handed = [...new Set([...names, ...optional, ...AI_KEYS])].filter(
    name =>
      !RETIRED_KEYS.includes(name) && !Object.hasOwn(FIXTURE_SECRETS, name)
  )
  return Object.fromEntries(
    handed
      .filter(name => secrets[name] != null)
      .map(name => [name, secrets[name]])
  )
}

/** What `runner` runs once on a fresh droplet: unpack devops, fetch TeamStation, install both. */
export function setupScript({ ref }) {
  const fetchAt = (url, at, dir) => [
    `mkdir -p ${dir}`,
    `git -C ${dir} init -q`,
    `git -C ${dir} fetch -q --depth 1 ${url} ${shellQuote(at)}`,
    `git -C ${dir} checkout -q FETCH_HEAD`
  ]
  return [
    'set -xeo pipefail',
    'export PATH=/usr/local/go/bin:/opt/node/bin:/opt/rust/cargo/bin:$PATH',
    'export RUSTUP_HOME=/opt/rust/rustup CARGO_HOME=/opt/rust/cargo',
    'cd ~',
    // npm ci, three tries with a backoff: the registry drops a droplet's connection now and then.
    'retry() { for try in 1 2 3; do "$@" && return 0; [ "$try" = 3 ] && return 1; sleep $((try * 20)); done; }',
    'install=(npm ci --no-audit --no-fund --loglevel=error)',
    `mkdir -p ${DROPLET_PATHS.devops} && tar -xzf ~/devops.tgz -C ${DROPLET_PATHS.devops} && rm ~/devops.tgz`,
    `(cd ${DROPLET_PATHS.devops} && retry "\${install[@]}")`,
    ...fetchAt(REPOSITORY, ref, DROPLET_PATHS.teamstation),
    // The chat crypto Node addon, which the chat specs' worlds and rigs load; a ref from before it has no script.
    `(cd ${DROPLET_PATHS.teamstation} && retry "\${install[@]}" && if [ -f ${CHAT_CRYPTO} ]; then node ${CHAT_CRYPTO} node; fi)`,
    // The scheduler's Node addon, which the auto-scheduler specs' API runs load, as the daily image builds it; a ref from before it has no script.
    `(cd ${DROPLET_PATHS.teamstation} && if [ -f ${SCHEDULER} ]; then node ${SCHEDULER} node; fi)`,
    `mkdir -p ${DROPLET_PATHS.runs}`,
    'echo "setup done: node $(node --version)"'
  ].join('\n')
}

/** The public resolvers a browser droplet asks, in place of DigitalOcean's. */
export const PUBLIC_RESOLVERS = ['1.1.1.1', '1.0.0.1', '8.8.8.8']
/** A name whose answer shows which resolver a droplet asks: private from DigitalOcean's, public from the rest. */
export const SPACES_PROBE_HOST = 'sfo3.digitaloceanspaces.com'

/**
 * Root's lines that make a browser droplet resolve names as a client on the
 * internet does. DigitalOcean's own resolver, the one every droplet gets,
 * answers `*.sfo3.digitaloceanspaces.com` with a private address
 * (the Spaces endpoint inside the region). Chromium 158 puts a
 * private address in the `local` address space, and a fetch to it from a
 * public page (the stack's origin) needs the Local Network Access permission,
 * which headless Chromium never grants. The app's presigned GET of an
 * encrypted attachment or a link preview thumbnail then fails with
 * "Permission was denied for this request to access the `local` address
 * space", and the app says "That attachment could not be opened." A Mac, off
 * DigitalOcean's network, gets the public address and opens it.
 *
 * So resolved asks public resolvers, and each netplan link's own DNS (the
 * same private resolver) is cleared. The last line fails the setup if the
 * Spaces endpoint still resolves to a private address.
 */
export function publicDnsLines() {
  return [
    'install -d /etc/systemd/resolved.conf.d',
    `printf '[Resolve]\\nDNS=\\nDNS=${PUBLIC_RESOLVERS.join(' ')}\\n' >/etc/systemd/resolved.conf.d/zz-public-dns.conf`,
    'for network in /run/systemd/network/*.network; do [ -e "$network" ] || continue; install -d "/etc/systemd/network/$(basename "$network").d"; printf \'[Network]\\nDNS=\\n\' >"/etc/systemd/network/$(basename "$network").d/zz-public-dns.conf"; done',
    'networkctl reload && systemctl restart systemd-resolved',
    `for try in 1 2 3 4 5; do spaces=$(getent ahostsv4 ${SPACES_PROBE_HOST} | awk 'NR == 1 { print $1 }'); [ -n "$spaces" ] && break; sleep 2; done`,
    `case "$spaces" in ''|10.*|172.1[6-9].*|172.2[0-9].*|172.3[01].*|192.168.*) echo "${SPACES_PROBE_HOST} resolves to '$spaces', not a public address: a browser here could not fetch from the stack's Space" >&2; exit 1;; esac`,
    `echo "${SPACES_PROBE_HOST} resolves to $spaces"`
  ]
}

/** What root runs first: no package upgrades under the runs, public DNS, and the archive handed to runner. */
export function rootSetupScript() {
  return [
    'set -e',
    'systemctl disable --now apt-daily.timer apt-daily-upgrade.timer unattended-upgrades.service >/dev/null 2>&1 || true',
    ...publicDnsLines(),
    `install -d -o runner -g runner -m 0700 ${DROPLET_PATHS.stacks}`,
    `install -o runner -m 0600 /root/devops.tgz ${HOME}/devops.tgz && rm /root/devops.tgz`
  ].join('\n')
}

/** What root runs once the stacks are up: their handles handed to runner. */
export function rootHandlesScript(handles) {
  return [
    'set -e',
    ...handles.map(
      name =>
        `install -o runner -m 0600 /root/${name}.json ${DROPLET_PATHS.stacks}/${name}.json && rm /root/${name}.json`
    )
  ].join('\n')
}

/** A command `runner` runs in a login shell, from root's ssh. */
export const asRunner = command => `runuser -l runner -c ${shellQuote(command)}`

/** How long `timeout` waits after its TERM before it kills a run that is still going. */
export const KILL_AFTER_SECONDS = 60

/** The exit code of a run `timeout` ended at its ceiling with its TERM. */
export const CEILING_EXIT = 124

/** The exit code of a runner SIGKILLed: by `timeout`'s KILL after its ceiling, or by another (the droplet's OOM killer). */
export const KILLED_EXIT = 137

/**
 * How a droplet's run that a signal ended ended: `ceiling` for `timeout`'s
 * TERM (124), or a SIGKILL (137) once `elapsedMs` reached `ceilingMs`;
 * `killed` for a SIGKILL before it, which no ceiling sent; undefined for
 * any other exit.
 */
export function signalEnd(code, elapsedMs, ceilingMs) {
  if (code === CEILING_EXIT) return 'ceiling'
  if (code === KILLED_EXIT) return elapsedMs >= ceilingMs ? 'ceiling' : 'killed'
  return undefined
}

/** Why a droplet's runner SIGKILLed before its ceiling ended. */
export const killedReason = (dropletName, elapsedMs, ceilingMs) =>
  `the runner on ${dropletName} was killed (SIGKILL, exit 137) after ${Math.round(elapsedMs / 60_000)} min, before its ceiling of ${ceilingMs / 60_000} min (the droplet's OOM killer, say); the sweep cleaned up after it`

/**
 * The runner's command on the droplet for one item, the secrets on its
 * stdin, under `timeout` at the item's ceiling. The runner's own exit code
 * comes back, or `timeout`'s.
 */
export function dropletRunCommand(
  item,
  { apps, stackName, n, runId, stage, fault, acceptGoldens, buildRef }
) {
  const runDir = `${DROPLET_PATHS.runs}/${n}`
  const args = runnerArgs(item, {
    checkout: DROPLET_PATHS.teamstation,
    apps,
    stackHandle: `${DROPLET_PATHS.stacks}/${stackName}.json`,
    runDir,
    runId,
    stage,
    fault,
    acceptGoldens,
    buildRef
  })
  const seconds = runCeilingMs(item.minutes, 0) / 1000
  return asRunner(
    `export PATH=/opt/node/bin:$PATH && cd ${DROPLET_PATHS.devops} && timeout --kill-after=${KILL_AFTER_SECONDS} ${seconds} node src/e2e/cli.mjs ${args.map(shellQuote).join(' ')}; code=$?; tar -czf ${runDir}.tgz -C ${DROPLET_PATHS.runs} ${n}; exit $code`
  )
}

/** A droplet run's Mason homes: under its run directory `<runs>/<n>` (mason.mjs masonHomesOf), as the runner there makes them. */
export const dropletMasonHomes = n => masonHomesOf(`${DROPLET_PATHS.runs}/${n}`)

/**
 * Stops the browser daemon a droplet's run `n` opened (run.mjs names it
 * `e2e-run-<runId>`), with its Chromium: the runner's pinned `mason`
 * (mason.mjs masonCliBin) under that run's own Mason homes, never `~/.mason`.
 */
export const stopRunDaemon = (runId, n) => {
  const homes = dropletMasonHomes(n)
  return asRunner(
    `MASON_DAEMON_HOME=${homes.daemon} MASON_CONFIG=${homes.config} ~/.config/teamstation-e2e/mason/${MASON.version}/linux-*/mason-cli-${MASON.version}/bin/mason daemon stop --daemon e2e-run-${runId}`
  )
}

/** What the droplet says about its browser: the browsers its runs' mason daemons downloaded, and those daemons' first lines (each run's daemon home, mason.mjs runMasonHomes). */
export const BROWSER_REPORT = asRunner(
  `for home in ${DROPLET_PATHS.runs}/*/mason/daemon; do [ -d "$home" ] || continue; echo "browsers the mason daemon in $home downloaded: $(ls $home/browsers 2>/dev/null | tr "\\n" " ")"; for log in $home/run/*/startup.log; do [ -f "$log" ] && { echo "== $log"; head -n 5 "$log"; }; done; done; echo "chrome processes left: $(pgrep -c -f [c]hrom || true)"`
)

/**
 * What a droplet's run wrote on the droplet that belongs on this machine, as
 * a run here writes it: with `fault`, its detect row in this machine's fault
 * ledger (`faultLedger`); the goldens it accepted (result.json's
 * `runner.accepted`), pinned in the sweep's `checkout`.
 */
export function broughtHome(
  result,
  { fault, faultLedger, checkout, say = () => {} }
) {
  if (result == null) return
  const ran = !['blocked', 'harness-error'].includes(result.status)
  if (fault != null && result.detect != null && ran && faultLedger != null) {
    mkdirSync(dirname(faultLedger), { recursive: true })
    appendFileSync(faultLedger, `${JSON.stringify(result.detect)}\n`)
    say(
      `fault ${fault}: ${result.detect.caught ? 'caught' : 'not caught'}; the row is in ${faultLedger}`
    )
  }
  const accepted = Array.isArray(result.runner?.accepted)
    ? result.runner.accepted
    : []
  if (accepted.length > 0 && checkout != null) {
    const suite = readSuite(checkout)
    for (const { goldenKey, sha } of accepted) {
      writePin(checkout, suite, goldenKey, sha)
      say(`pinned ${goldenKey} at ${sha} in ${checkout}`)
    }
  }
}

/** scp's own failures to reach or keep the droplet: exit 255, a connect-phase message, or a lost connection. */
const scpLost = ({ code, stderr }) =>
  code === 255 ||
  unreached({ code: 255, stderr }) ||
  /^(lost connection|scp: Connection closed)$/m.test(stderr)

/** ssh's last line of complaint, for a retry's message. */
const lastLine = stderr =>
  String(stderr).trim().split('\n').at(-1) || 'no message'

/**
 * `host` (remote()) with each command tried again on ssh's own failures,
 * after each of BACKOFF_MS, each retry told to `say`:
 *  - `ssh` is for a command that must run at most once: only a connection
 *    that never reached the droplet (sshRetry's `unreached`: exit 255 with a
 *    connect-phase message) is tried again, as the command never started;
 *  - `sshAgain` is for a command safe to run twice (a read): any exit 255;
 *  - `copyTo` and `copyBack` write the same file again: any exit 255, a
 *    connect-phase message, or scp's lost connection.
 * The last result is answered when the retries run out.
 */
export function steadyHost(host, { sleep, say = () => {} }) {
  const tried = (what, retryable) => async run =>
    await withRetries(run, {
      retryable: ({ value }) =>
        value != null && retryable(value) ? lastLine(value.stderr) : undefined,
      sleep,
      onRetry: ({ attempt, of, waitMs, why }) =>
        say(
          `${what} failed (${why}); retry ${attempt} of ${of} in ${waitMs / 1000} s`
        )
    })
  return {
    ...host,
    ssh: async (command, input, what = 'ssh') =>
      await tried(
        `${what} (ssh never reached the droplet)`,
        unreached
      )(() => host.ssh(command, input)),
    sshAgain: async (command, input, what = 'ssh') =>
      await tried(
        what,
        result => result.code === 255
      )(() => host.ssh(command, input)),
    copyTo: async (from, to) =>
      await tried(
        `copying ${from.split('/').at(-1)}`,
        scpLost
      )(() => host.copyTo(from, to)),
    copyBack: async (from, to) =>
      await tried(
        `fetching ${from.split('/').at(-1)}`,
        scpLost
      )(() => host.copyBack(from, to))
  }
}

/**
 * The runner's own commit as a gzipped tar: HEAD's tree, or, when the
 * worktree differs from it, what `git commit -a` would write (tracked and
 * added files; nothing untracked), through a copy of the index, so no ref,
 * file or the worktree's own index is touched.
 */
export async function archiveOwnCommit(exec, root, file) {
  const git = async (args, what) => {
    const ran = await exec('env', [
      `GIT_INDEX_FILE=${file}.index`,
      'git',
      '-C',
      root,
      ...args
    ])
    if (ran.code !== 0) throw new Error(`${what} failed: ${ran.stderr.trim()}`)
    return ran.stdout.trim()
  }
  const commit = await git(['rev-parse', 'HEAD'], "reading the runner's commit")
  const head = await git(
    ['rev-parse', 'HEAD^{tree}'],
    "reading the runner's tree"
  )
  // A copy of the worktree's index, brought up to the worktree's tracked files: what `git commit -a` would write.
  const index = (
    await exec('git', [
      '-C',
      root,
      'rev-parse',
      '--path-format=absolute',
      '--git-path',
      'index'
    ])
  ).stdout.trim()
  const copied = await exec('cp', [index, `${file}.index`])
  if (copied.code !== 0)
    throw new Error(
      `copying the runner's index failed: ${copied.stderr.trim()}`
    )
  await git(['add', '-u'], "reading the runner's worktree")
  const tree = await git(['write-tree'], "writing the runner's worktree")
  await exec('rm', ['-f', `${file}.index`])
  await git(
    ['archive', '--format=tar.gz', '-o', file, tree],
    "archiving the runner's commit"
  )
  return { commit, dirty: tree !== head }
}

/**
 * Runs the droplet pass: `shares` (from dealLongestFirst) on one browser
 * droplet each. `ready` settles with the sweep's stacks once they are up,
 * `{ stacks, handles }` (its StackSlots, and each pool name's handle): no
 * droplet is asked for, nor its image built, until it has, so a sweep whose
 * stacks fail makes none; when it rejects, every scenario is Blocked (or a
 * harness error) naming why. `ledger`
 * is the sweep's ledger, written by `save` each time it changes. `signal`,
 * once aborted (the sweep ended first), makes no droplet more and starts no
 * scenario more, and no droplet waits on the stacks or a slot any longer.
 * `remoteFor(id)` is a machine's remote(), asked with the key `machines`
 * makes them with. Answers every item's row.
 */
export async function runDropletPass(
  shares,
  {
    machines,
    remoteFor,
    exec = execFile,
    ready,
    secrets,
    apps,
    ref,
    buildRef,
    stage,
    fault,
    acceptGoldens = [],
    faultLedger,
    checkout,
    size = BROWSER_SIZE,
    runTag,
    label = '',
    stamp,
    dir,
    devopsRoot,
    ledger,
    save,
    say = () => {},
    onResult = () => {},
    aiBudgetUsd,
    clock = () => Date.now(),
    sleep,
    signal,
    fetchFn
  }
) {
  if (shares.length === 0) return []
  // Rejects once the sweep has ended without this pass.
  const ended = new Promise((resolve, reject) => {
    const stop = () => reject(new Error('the sweep ended'))
    if (signal?.aborted) stop()
    else signal?.addEventListener('abort', stop, { once: true })
  })
  ended.catch(() => undefined)
  // The stacks' failure, once `ready` rejects: no machine is made after it, and one made already is not set up.
  let stacksFailed
  const failed = Promise.resolve(ready).then(
    () => new Promise(() => {}),
    error => {
      stacksFailed = error
      throw error
    }
  )
  failed.catch(() => undefined)
  const unlessEnded = async promise =>
    await Promise.race([promise, ended, failed])
  const goingOn = () => {
    if (signal?.aborted) throw new Error('the sweep ended')
    if (stacksFailed != null) throw stacksFailed
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const archive = join(dir, 'devops.tgz')
  const own = await archiveOwnCommit(exec, devopsRoot, archive)
  say(
    `browser droplets get teamstation-devops at ${own.commit.slice(0, 7)}${own.dirty ? ' (the worktree, uncommitted changes included)' : ''}, TeamStation at ${ref}`
  )
  // Each pool name's droplet handle, written once, when the stacks are up.
  let written
  const stacksUp = async () =>
    await (written ??= Promise.resolve(ready).then(({ stacks, handles }) => {
      for (const [stackName, handle] of Object.entries(handles))
        writeFileSync(
          join(dir, `${stackName}.json`),
          JSON.stringify(dropletHandle(handle)),
          { mode: 0o600 }
        )
      return { stacks, names: Object.keys(handles) }
    }))
  const hostOf = remoteFor
  const results = []
  const finish = row => {
    results.push(row)
    onResult(row)
  }
  try {
    // The builder carries the sweep's labels, so a sweep killed while it builds leaves it to the next one's leftovers.
    // No machine is asked for, nor its image built, while the stacks' outcome is pending or once they have failed:
    // the pass waits for them first, and each droplet below then stops before its create.
    await unlessEnded(stacksUp()).catch(() => undefined)
    const image =
      stacksFailed == null && signal?.aborted !== true
        ? await imageSnapshot(machines, {
            name: runTag,
            remoteFor: hostOf,
            say,
            labels: [BROWSER_TAG, runTag]
          })
        : undefined
    let n = 0
    const one = async (share, index) => {
      const dropletName = browserDropletName(label, stamp, index + 1)
      const row = {
        role: 'browser',
        name: dropletName,
        labels: [BROWSER_TAG, runTag, browserMachineLabel(stamp, index + 1)]
      }
      ledger.resources.droplets.push(row)
      save()
      const log = join(dir, `${dropletName}.log`)
      const note = line => writeFileSync(log, `${line}\n`, { flag: 'a' })
      try {
        goingOn()
        const recordId = made => {
          row.id = made.id
          save()
        }
        const machine = await machines.make(
          requestOf({
            purpose: `${dropletName}: browser scenarios of ${label === '' ? 'a sweep' : label}`,
            labels: row.labels,
            ttlMinutes: BROWSER_TTL_MINUTES,
            size,
            fromSnapshot: image
          }),
          { say: line => say(`${dropletName}: ${line}`), onCreated: recordId }
        )
        recordId(machine)
        // A create already asked for when the stacks failed: destroyed below, never set up.
        goingOn()
        say(
          `${dropletName}: up as ${machine.id}, ${share.length} scenario(s); it runs no stack`
        )
        const host = steadyHost(hostOf(machine.id), {
          sleep,
          say: line => {
            say(`${dropletName}: ${line}`)
            note(line)
          }
        })
        await host.waitForSsh()
        const copy = async file => {
          const copied = await host.copyTo(
            file,
            `/root/${file.split('/').at(-1)}`
          )
          if (copied.code !== 0)
            throw new Error(
              `copying ${file.split('/').at(-1)} to ${dropletName} failed: ${copied.stderr.trim()}`
            )
        }
        goingOn()
        await copy(archive)
        const rooted = await host.ssh(
          'bash -s',
          rootSetupScript(),
          'root setup'
        )
        if (rooted.code !== 0)
          throw new Error(
            `${dropletName}'s root setup failed: ${rooted.stderr.trim()}`
          )
        goingOn()
        const setup = await host.ssh(
          asRunner('bash -s'),
          setupScript({ ref }),
          'setup'
        )
        note(`$ setup (as runner)\n${setup.stdout}${setup.stderr}`)
        if (setup.code !== 0)
          throw new Error(
            `${dropletName}'s setup failed: ${setup.stderr.trim().split('\n').slice(-5).join(' | ')}`
          )
        say(`${dropletName}: teamstation-devops and TeamStation installed`)
        const { stacks, names } = await unlessEnded(stacksUp())
        for (const stackName of names)
          await copy(join(dir, `${stackName}.json`))
        const handed = await host.ssh(
          'bash -s',
          rootHandlesScript(names),
          "handing over the stacks' handles"
        )
        if (handed.code !== 0)
          throw new Error(
            `handing ${dropletName} the stacks' handles failed: ${handed.stderr.trim()}`
          )
        for (const item of share) {
          goingOn()
          const slot = await unlessEnded(stacks.take(item))
          const index = ++n
          const started = clock()
          const runId = `${stamp}-b${index}`
          try {
            say(
              `start ${keyOf(item)} on ${dropletName}, against ${slot.stack.name}`
            )
            // Started again only when ssh never reached the droplet; a session that dropped mid-run is not, and its results are fetched.
            const ran = await host.ssh(
              dropletRunCommand(item, {
                apps,
                stackName: slot.stack.name,
                n: index,
                runId,
                stage,
                fault,
                acceptGoldens,
                buildRef
              }),
              JSON.stringify(secretsForDroplet(secrets, item)),
              `run ${keyOf(item)}`
            )
            // How long the run itself took, before its results are fetched: what tells its ceiling from a SIGKILL before it.
            const elapsedMs = clock() - started
            note(
              `$ run ${keyOf(item)} against ${slot.stack.name} (exit ${ran.code})\n${ran.stdout}${ran.stderr}`
            )
            const local = join(dir, 'runs')
            mkdirSync(local, { recursive: true })
            const tgz = join(local, `${index}.tgz`)
            // A run that never started left nothing to fetch.
            const back = unreached(ran)
              ? ran
              : await host.copyBack(`${DROPLET_PATHS.runs}/${index}.tgz`, tgz)
            let result
            if (
              back.code === 0 &&
              (await exec('tar', ['-xzf', tgz, '-C', local])).code === 0
            ) {
              try {
                result = JSON.parse(
                  readFileSync(
                    join(local, String(index), 'result.json'),
                    'utf8'
                  )
                )
              } catch {
                result = undefined
              }
            }
            const ceilingMs = runCeilingMs(item.minutes, 0)
            const signalled = signalEnd(ran.code, elapsedMs, ceilingMs)
            // A run a signal ended is a harness error: it leaves no ledger row and no golden pins.
            if (signalled == null)
              broughtHome(result, {
                fault,
                faultLedger,
                checkout,
                say: line => say(`${dropletName}: ${line}`)
              })
            // Ended by a signal (its ceiling, or a SIGKILL before it): its runner cleaned nothing up, so the pass does, before the slot is freed.
            let ceiling
            let tainted = false
            if (signalled != null) {
              if (signalled === 'ceiling') {
                ceiling = ceilingReason(item, {}, dropletName)
                say(
                  `ceiling ${keyOf(item)}: ran past ${ceilingMs / 60_000} min on ${dropletName} (exit ${ran.code}); the sweep ended it`
                )
              } else {
                ceiling = killedReason(dropletName, elapsedMs, ceilingMs)
                say(`killed ${keyOf(item)}: ${ceiling}`)
              }
              note(`${signalled}: ${ceiling}`)
              const why = await clearStackFault({
                file: slot.stack.file,
                exclusive: item.exclusive === true,
                fault,
                say: line => say(`${dropletName}: ${line}`),
                ...(fetchFn == null ? {} : { fetchFn })
              })
              if (why != null) {
                tainted = true
                ceiling += taintedReason(slot.stack.name)
                say(
                  `${dropletName}: the fault on ${slot.stack.name} could not be cleared (${why}); it takes no more items`
                )
                stacks.retire(slot.stack)
              }
              const stopped = await host.sshAgain(
                stopRunDaemon(runId, index),
                undefined,
                "stopping the run's browser daemon"
              )
              note(
                `$ mason daemon stop --daemon e2e-run-${runId} (exit ${stopped.code})\n${stopped.stdout}${stopped.stderr}`
              )
            }
            finish({
              key: keyOf(item),
              id: item.id,
              surface: item.surface,
              status:
                ceiling == null
                  ? (result?.status ?? 'harness-error')
                  : 'harness-error',
              ...(ceiling != null
                ? {
                    reason: ceiling,
                    ...(signalled === 'ceiling' ? { ceiling: true } : {})
                  }
                : result?.reason == null
                  ? result == null
                    ? {
                        reason: `no result.json came back from ${dropletName} (exit ${ran.code}${ran.code === 255 ? `: ${lastLine(ran.stderr)}` : ''})`
                      }
                    : {}
                  : { reason: result.reason }),
              ...(tainted ? { stackTainted: true } : {}),
              placement: result?.runner?.placement ?? 'droplet',
              // The Mason shortfalls the run met, which the sweep totals.
              ...(Array.isArray(result?.runner?.shortfalls) &&
              result.runner.shortfalls.length > 0
                ? { shortfalls: result.runner.shortfalls }
                : {}),
              droplet: dropletName,
              stack: slot.stack.name,
              code: ran.code,
              seconds: (clock() - started) / 1000,
              runDir: join(local, String(index)),
              slug: slugOf(item)
            })
          } finally {
            slot.release()
          }
        }
        const report = await host.sshAgain(
          BROWSER_REPORT,
          undefined,
          'the browser report'
        )
        note(`$ the droplet's browser\n${report.stdout}${report.stderr}`)
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        say(`${dropletName}: ${reason}`)
        note(`stopped: ${reason}`)
        // The stacks Blocked (a Mason gap): the items are Blocked with that reason, not a harness error.
        const blocked =
          error === stacksFailed &&
          (error instanceof Blocked || error?.name === 'Blocked')
        for (const item of share)
          if (!results.some(row => row.key === keyOf(item)))
            finish({
              key: keyOf(item),
              id: item.id,
              surface: item.surface,
              status: blocked ? 'blocked' : 'harness-error',
              reason: blocked ? reason : `${dropletName}: ${reason}`,
              placement: 'droplet',
              droplet: dropletName
            })
      } finally {
        if (row.id != null) {
          await machines
            .destroy(row.id)
            .catch(error => say(`destroying ${dropletName}: ${error.message}`))
          row.destroyed = true
          save()
          say(`${dropletName}: destroyed`)
        }
      }
    }
    await Promise.all(shares.map(one))
  } finally {
    // Anything of the run's tag a create left without answering.
    for (const gone of await destroyLabelled(machines, runTag).catch(() => []))
      say(`destroyed ${gone}, left by a create that never answered`)
  }
  return results
}
