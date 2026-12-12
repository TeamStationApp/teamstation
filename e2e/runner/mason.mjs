// The Mason the runner works through: its target (where devices, builds and
// testing secrets are), the pinned `mason` binary a local daemon runs, the
// runner's own daemon home, and the client's connection to the target.
//
// The target comes from the caller's environment, never from a file of the
// runner's: `MASON_TARGET` (a target of the client config, as the mason CLI
// takes it), else `MASON_API_KEY` with `MASON_URL` (no default: the
// runner names no Mason; the caller passes its address), else the client config `mason login`
// writes (`MASON_CONFIG`, default `~/.mason/config.json`). On a Mason node
// `~/.mason` is the node's own data directory, whose `config.json` has
// another shape: it counts as no client config. A pinned target is refused
// (`mason-gap:pinned-target`): the client checks a pin (`Mason.connect`'s
// `pin`), but the runner's own REST calls (testing secrets, the leases a
// run left behind) cannot.
//
// The binary is the v2.5.0 release's `mason-cli` bundle for this platform,
// checked against the SHA-256 in mason.json and unpacked whole into the
// runner's state directory, so its `drivers/` sit beside its `bin/`, where
// the engine looks for them. Never `mason` from PATH: on a Mason node that
// is the node's own binary. The daemon home is the runner's, never the
// node's `~/.mason/daemon`, which holds the node's own engine.
import { createHash } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'

import { loadConfig } from './config.mjs'
import { hubSleep, rideOutHubOutage } from './hubOutage.mjs'
import { execFile } from './mason/remote.mjs'
import { Blocked, HarnessFault, remember } from './secrets.mjs'

export const MASON = JSON.parse(
  readFileSync(new URL('./mason.json', import.meta.url), 'utf8')
)

/** Why a run has no target. */
export const NO_TARGET =
  'no Mason target: set MASON_API_KEY (and MASON_URL), or run mason login'

/** Why a key alone is no target: the runner holds no Mason address of its own. */
export const NO_MASON_URL =
  'MASON_API_KEY is set without MASON_URL: the runner holds no Mason address of its own, so set MASON_URL, the address of the Mason your key is for, with your key'

/** The capability a run that needs a device lacks until the JS client reaches a target. */
export const JS_CLIENT_GAP = 'mason-gap:js-client-target'

/** The capability a pinned target needs, which the runner's own REST calls lack. */
export const PINNED_GAP = 'mason-gap:pinned-target'

const isObject = value =>
  value != null && typeof value === 'object' && !Array.isArray(value)

/** A target's origin, `https://host[:port]`, from the URL the caller gave. */
export function originOf(url, where) {
  let parsed
  try {
    parsed = new URL(String(url))
  } catch {
    throw new Blocked(`${where} is no URL: ${url}`)
  }
  if (!['http:', 'https:'].includes(parsed.protocol))
    throw new Blocked(`${where} is neither http:// nor https://: ${url}`)
  return parsed.origin
}

/** The client config at `file`, when it is one `mason login` wrote: `{ version: 1, defaults, targets }`. */
function clientConfig(file, readFile) {
  let text
  try {
    text = readFile(file)
  } catch {
    return undefined
  }
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    return undefined
  }
  if (!isObject(parsed) || parsed.version !== 1 || !isObject(parsed.targets))
    return undefined
  return parsed
}

/**
 * The Mason target: `{ origin, key, source }`, chosen as the mason CLI
 * chooses a remote command's (Mason's engine/pkg/mason/client/resolve.go):
 * `MASON_TARGET` first, the client config's target of that name (Blocked
 * when the config has none, naming the targets it has; a caller's
 * MASON_API_KEY is then not used, and `source` says so); else
 * `MASON_API_KEY` (with `MASON_URL`); else the client config's
 * `defaults.test` target, then its `defaults.builds`. Blocked with NO_TARGET
 * when there is none, and `mason-gap:pinned-target` for a pinned one. The
 * key is remembered at once, so no line the runner prints holds it. What
 * the runner then hands on (a run's handover, the relay's environment) is
 * the chosen target's MASON_URL and MASON_API_KEY, with MASON_TARGET
 * cleared: the same target, reached in a home whose config holds none.
 */
export function masonTarget({
  env: given = process.env,
  home = given.HOME ?? homedir(),
  readFile = file => readFileSync(file, 'utf8')
} = {}) {
  // The caller's own client config and target, never the run's homes readyLocalDaemon set in the process.
  const env = callerEnvOf(given)
  const file =
    env.MASON_CONFIG != null && env.MASON_CONFIG !== ''
      ? env.MASON_CONFIG
      : join(home, '.mason', 'config.json')
  const named = env.MASON_TARGET
  if (named != null && named !== '') {
    const config = clientConfig(file, readFile)
    if (config == null)
      throw new Blocked(
        `MASON_TARGET is ${named}, and ${file} is no client config mason login wrote: run mason login, or unset MASON_TARGET`
      )
    if (!Object.hasOwn(config.targets, named))
      throw new Blocked(
        `MASON_TARGET is ${named}, which ${file} has no target of (it has ${Object.keys(config.targets).join(', ') || 'none'})`
      )
    const ignored =
      env.MASON_API_KEY != null && env.MASON_API_KEY !== ''
        ? '; MASON_API_KEY not used, as the mason CLI does not'
        : ''
    return configTarget(
      config,
      named,
      file,
      `${file}#${named} (MASON_TARGET${ignored})`
    )
  }
  if (env.MASON_API_KEY != null && env.MASON_API_KEY !== '') {
    const key = env.MASON_API_KEY
    remember(key)
    if (env.MASON_PIN != null && env.MASON_PIN !== '')
      throw new Blocked(
        `${PINNED_GAP}: MASON_PIN is set, and the runner's REST calls cannot check a certificate pin; use a target with a public certificate`
      )
    if (env.MASON_URL == null || env.MASON_URL === '')
      throw new Blocked(NO_MASON_URL)
    const url = env.MASON_URL
    return { origin: originOf(url, 'MASON_URL'), key, source: 'MASON_API_KEY' }
  }
  const config = clientConfig(file, readFile)
  if (config == null) throw new Blocked(NO_TARGET)
  const name = [config.defaults?.test, config.defaults?.builds].find(
    value => typeof value === 'string' && value !== ''
  )
  if (name == null)
    throw new Blocked(
      `${NO_TARGET} (${file} names no defaults.test or defaults.builds target)`
    )
  return configTarget(config, name, file, `${file}#${name}`)
}

/** The client config's target `name` as `{ origin, key, source }`: Blocked without a url and a key, or pinned. */
function configTarget(config, name, file, source) {
  const target = config.targets[name]
  if (
    !isObject(target) ||
    typeof target.url !== 'string' ||
    typeof target.key !== 'string' ||
    target.key === ''
  )
    throw new Blocked(
      `${NO_TARGET} (${file} has no target ${name} with a url and a key)`
    )
  remember(target.key)
  if (target.pin != null && target.pin !== '')
    throw new Blocked(
      `${PINNED_GAP}: ${file}#${name} is pinned, and the runner's REST calls cannot check a certificate pin; use a target with a public certificate`
    )
  return {
    origin: originOf(target.url, `${file}#${name}`),
    key: target.key,
    source
  }
}

/** The variable the build key comes from: project teamstation's key, which finds, requests and downloads its builds, and nothing else. */
export const BUILD_KEY_ENV = 'MASON_BUILD_API_KEY'

/** The build key's name before MASON_BUILD_API_KEY, still read for this release when the new one is not set. */
export const OLD_BUILD_KEY_ENV = 'MASON_BUILDS_API_KEY'

/** Why a run whose device role installs an app is Blocked without a build key. */
export const NO_BUILD_KEY = `no Mason build key: set ${BUILD_KEY_ENV} to project teamstation's key, which finds, requests and downloads the app builds (MASON_API_KEY never touches builds)`

/**
 * The key Mason's builds are found, requested and downloaded with
 * (`/api/v2/builds`, `/api/v2/runs`, and nothing else): MASON_BUILD_API_KEY,
 * else MASON_BUILDS_API_KEY (its old name, for this release), as
 * `{ key, source }`; undefined when neither is set. Never the target's key.
 * Remembered, so it is redacted as the others are.
 */
export function buildKeyOf(env = process.env) {
  for (const name of [BUILD_KEY_ENV, OLD_BUILD_KEY_ENV]) {
    const given = env[name]
    if (given == null || given === '') continue
    remember(given)
    return { key: given, source: name }
  }
  return undefined
}

/** The build key (buildKeyOf), or Blocked NO_BUILD_KEY. */
export function requireBuildKey(env = process.env) {
  const found = buildKeyOf(env)
  if (found == null) throw new Blocked(NO_BUILD_KEY)
  return found
}

/** Where a target's test devices are: the URL the client connects to, and the leases' REST routes. */
export const devicesUrl = origin =>
  `${String(origin).replace(/\/+$/, '')}/api/v2/test-devices`

/** The release's bundle for a platform, `mason-cli-<version>-<os>-<arch>.tar.gz`. */
export const bundleName = (platform, arch, version = MASON.version) =>
  `mason-cli-${version}-${platform}-${arch}.tar.gz`

/** The `drivers/` beside the `bin/` a binary sits in, where the engine finds them. */
export const driversOf = bin => resolve(dirname(bin), '..', 'drivers')

/**
 * The `mason` binary a local daemon runs. `MASON_CLI_BIN` when set (a
 * HarnessFault when no `drivers/` sit beside its `bin/`); else the pinned
 * release's, under `<stateDir>/mason/<version>/<os>-<arch>/`, fetched once,
 * checked against mason.json's SHA-256, unpacked whole into this run's own
 * directory beside it and renamed into place. Nothing is deleted: a
 * download whose SHA-256 differs is never unpacked, and is a HarnessFault
 * naming the directory it was left in; a run that lost the rename to
 * another leaves its copy, named, and `doctor` lists every one left
 * (unpackingLeftovers). Callers take it through pinnedMasonBin, once per
 * process. `PATH` is never read.
 */
export async function masonCliBin({
  env = process.env,
  stateDir,
  platform = process.platform,
  arch = process.arch,
  fetchFn = fetch,
  exec = execFile,
  sums = MASON.sha256,
  release = MASON.release,
  version = MASON.version,
  say = () => {}
} = {}) {
  const given = env.MASON_CLI_BIN
  if (given != null && given !== '') {
    if (!existsSync(given))
      throw new HarnessFault(`MASON_CLI_BIN ${given} is no file`)
    if (!existsSync(driversOf(given)))
      throw new HarnessFault(
        `MASON_CLI_BIN ${given} has no drivers/ beside its bin/ (${driversOf(given)}): a local daemon could drive no simulator or emulator; use a whole mason-cli bundle`
      )
    return given
  }
  if (stateDir == null)
    throw new HarnessFault('masonCliBin needs the runner state directory')
  const target = `${platform}-${arch}`
  const dir = join(stateDir, 'mason', version, target)
  const bundle = `mason-cli-${version}`
  const bin = join(dir, bundle, 'bin', 'mason')
  if (existsSync(bin) && existsSync(driversOf(bin))) return bin
  if (existsSync(dir))
    throw new HarnessFault(
      `${dir} holds no whole mason-cli ${version} bundle (no ${bin} with drivers/ beside it): remove that directory and run again`
    )
  const name = bundleName(platform, arch, version)
  const sha = sums[name]
  if (sha == null)
    throw new Blocked(
      `no mason-cli ${version} release for ${target} (mason.json lists ${Object.keys(sums).join(', ')})`
    )
  const url = `${release}/${name}`
  say(`fetching ${url}`)
  const reply = await fetchFn(url, { redirect: 'follow' })
  if (!reply.ok) throw new HarnessFault(`${url} answered ${reply.status}`)
  const bytes = Buffer.from(await reply.arrayBuffer())
  mkdirSync(dirname(dir), { recursive: true })
  // This run's own directory beside the bundle's: two runs fetching at once never share an archive or an unpacking.
  const unpacking = mkdtempSync(join(dirname(dir), `${target}.unpacking-`))
  const archive = join(unpacking, name)
  writeFileSync(archive, bytes)
  const got = createHash('sha256').update(bytes).digest('hex')
  if (got !== sha)
    throw new HarnessFault(
      `${name} has SHA-256 ${got}, not the ${sha} mason.json pins; it is not unpacked, and is left in ${unpacking}: remove that directory`
    )
  const untar = await exec('tar', ['-xzf', archive, '-C', unpacking])
  if (untar.code !== 0)
    throw new HarnessFault(
      `tar -xzf ${name} failed: ${String(untar.stderr).trim()}; remove ${unpacking}`
    )
  const unpacked = join(unpacking, bundle, 'bin', 'mason')
  if (!existsSync(unpacked) || !existsSync(driversOf(unpacked)))
    throw new HarnessFault(
      `${name} holds no ${bundle}/bin/mason with drivers/ beside it (unpacked in ${unpacking})`
    )
  try {
    renameSync(unpacking, dir)
  } catch (error) {
    // Another run renamed its whole bundle into place first: that one is used, and this run's copy goes.
    if (!existsSync(bin) || !existsSync(driversOf(bin))) throw error
    say(
      `mason ${version} for ${target}: ${bin}, put in place by another run; this run's copy is left in ${unpacking}`
    )
    return bin
  }
  say(`mason ${version} for ${target}: ${bin} (SHA-256 checked)`)
  return bin
}

/**
 * The unpacking directories masonCliBin left beside the pinned bundle, by
 * path: a fetch under way, or the copy of a run that lost the rename to
 * another or whose download failed its check (masonCliBin deletes
 * nothing). `doctor` lists them so they can be removed by name.
 */
export function unpackingLeftovers(stateDir, version = MASON.version) {
  const dir = join(stateDir, 'mason', version)
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter(name => name.includes('.unpacking-'))
    .sort()
    .map(name => join(dir, name))
}

/** The pinned binary each state directory resolved to, once per process. */
const pinnedBins = new Map()

/**
 * The `mason` binary every runner call runs (`mason ssh`, `mason scp`, a
 * local daemon): masonCliBin for the runner's state directory (config.mjs
 * stateDir), resolved once per process. Never PATH's `mason`.
 */
export async function pinnedMasonBin({
  env = process.env,
  stateDir = loadConfig({ env }).stateDir,
  ...rest
} = {}) {
  const key = `${env.MASON_CLI_BIN ?? ''}\u0000${stateDir}`
  if (!pinnedBins.has(key)) {
    const resolving = masonCliBin({ env, stateDir, ...rest })
    pinnedBins.set(key, resolving)
    // A failed resolve is asked again next time: the next call may have the network.
    resolving.catch(() => pinnedBins.delete(key))
  }
  return await pinnedBins.get(key)
}

/**
 * A run's own Mason homes, under its scratch directory (the run directory
 * of a `run` or `exec`, a sweep's directory, a daily run's own temporary
 * directory), never `~/.mason`, which on a Mason node is the node's own
 * engine's: `daemon` (MASON_DAEMON_HOME: the client's run files, its
 * daemons' sockets and logs, leases.json, the engine's config.json and
 * caches), `config` (MASON_CONFIG: the CLI's config.json, which `mason
 * login` writes and a launch never reads from the caller's; the runner
 * hands MASON_URL and MASON_API_KEY instead), and `cli` (the HOME a `mason`
 * client command runs with: `mason ssh` and `mason scp` keep their key
 * store in `$HOME/.mason/ssh`, and a remote command's data directory is
 * `$HOME/.mason`).
 */
export function masonHomesOf(scratch) {
  const root = join(resolve(scratch), 'mason')
  return {
    root,
    daemon: join(root, 'daemon'),
    config: join(root, 'config.json'),
    cli: join(root, 'home')
  }
}

/** `path` with every symbolic link in the part of it that exists followed, and the rest as given. */
export function realPathOf(path) {
  const rest = []
  let head = resolve(path)
  for (;;) {
    try {
      return join(realpathSync(head), ...rest.reverse())
    } catch {
      const parent = dirname(head)
      if (parent === head) return resolve(path)
      rest.push(basename(head))
      head = parent
    }
  }
}

/** The `~/.mason` a Mason launch stays out of: `<HOME>/.mason` for the environment's HOME and the account's own, symbolic links followed. */
export function nodeMasonDirs({
  env = process.env,
  homedir: home = homedir
} = {}) {
  return [
    ...new Set(
      [env.HOME, home()]
        .filter(dir => dir != null && dir !== '')
        .map(dir => realPathOf(join(dir, '.mason')))
    )
  ]
}

/**
 * `path` resolved, when it is a Mason home or config a launch may use: a
 * HarnessFault when it is not set (a launch is never left to Mason's
 * default, `~/.mason`), not absolute, or, with its symbolic links
 * followed, `~/.mason` or inside it.
 */
export function refuseNodeMason(
  path,
  what,
  { env = process.env, homedir: home = homedir } = {}
) {
  if (path == null || path === '')
    throw new HarnessFault(
      `${what} is not set: a Mason launch runs only under its run's own Mason home, never Mason's default ~/.mason (run it through the runner: npm run e2e -- run | exec)`
    )
  if (!isAbsolute(path))
    throw new HarnessFault(
      `${what} is ${path}, no absolute path: a Mason launch runs only under its run's own Mason home`
    )
  const real = realPathOf(path)
  for (const dir of nodeMasonDirs({ env, homedir: home })) {
    if (real === dir || real.startsWith(`${dir}${sep}`))
      throw new HarnessFault(
        `${what} is ${path}${real === resolve(path) ? '' : ` (${real})`}, in ${dir}: on a Mason node that is the node's own engine's; a run's Mason launches never use it`
      )
  }
  return resolve(path)
}

/**
 * The run's Mason homes under `scratch` (masonHomesOf), each checked
 * (refuseNodeMason) before anything starts, the daemon home and the CLI
 * home made 0700, its engine build cache a link to `cache` when given. A
 * HarnessFault without a scratch directory: no launch is left to Mason's default.
 */
export function runMasonHomes({
  scratch,
  cache,
  env = process.env,
  homedir: home = homedir
} = {}) {
  if (scratch == null || scratch === '')
    throw new HarnessFault(
      "no run directory was given for the run's Mason homes: a Mason launch runs only under its run's own, never Mason's default ~/.mason"
    )
  const homes = masonHomesOf(scratch)
  const checked = { env, homedir: home }
  refuseNodeMason(homes.root, "the run's Mason directory", checked)
  refuseNodeMason(homes.daemon, 'MASON_DAEMON_HOME', checked)
  refuseNodeMason(homes.config, 'MASON_CONFIG', checked)
  refuseNodeMason(homes.cli, "the mason CLI's HOME", checked)
  for (const dir of [homes.root, homes.daemon, homes.cli]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    chmodSync(dir, 0o700)
  }
  // The engine's build cache (`<home>/cache`: the iOS runner builds, minutes each) is shared by the runs: a link to `cache`.
  if (cache != null) {
    const shared = refuseNodeMason(
      cache,
      "the Mason engine's build cache",
      checked
    )
    mkdirSync(shared, { recursive: true, mode: 0o700 })
    const link = join(homes.daemon, 'cache')
    try {
      symlinkSync(shared, link)
    } catch (error) {
      // An earlier run's link (or the engine's own directory) is left as it is.
      if (error.code !== 'EEXIST') throw error
    }
  }
  return homes
}

/** The variables every process that starts a Mason client or daemon carries: the run's daemon home and CLI config. */
export const masonLaunchEnv = homes => ({
  MASON_DAEMON_HOME: homes.daemon,
  MASON_CONFIG: homes.config
})

/** The variables a `mason` client command (`mason ssh`, `mason scp`) runs with: masonLaunchEnv's, and HOME the run's CLI home. */
export const masonCliEnv = homes => ({
  ...masonLaunchEnv(homes),
  HOME: homes.cli
})

/** The run's daemon home (runMasonHomes), for `doctor` to show. */
export const daemonHome = options => runMasonHomes(options).daemon

/** The variables readyLocalDaemon sets in the process for the run: its daemon home, pinned binary and CLI config. */
const RUN_VARS = ['MASON_DAEMON_HOME', 'MASON_CLI_BIN', 'MASON_CONFIG']

/** The caller's target variables readyLocalDaemon takes out of the process while a run holds it: a daemon the client starts gets none. */
const CALLER_TARGET_VARS = ['MASON_TARGET', 'MASON_PIN']

/** Each environment readyLocalDaemon readied: the values it put aside (undefined: unset) and how many runs hold it. */
const readied = new WeakMap()

/**
 * `env` as the caller gave it: for an environment readyLocalDaemon readied
 * (the process's, while a run holds it), a copy with the caller's own
 * MASON_CONFIG, MASON_TARGET and MASON_PIN back, so a target is still
 * resolved from the caller's client config, never from the run's; any
 * other `env` as it is.
 */
export function callerEnvOf(env) {
  const held = readied.get(env)
  if (held == null) return env
  const caller = { ...env }
  for (const name of ['MASON_CONFIG', ...CALLER_TARGET_VARS]) {
    const value = held.displaced[name]
    if (value == null) delete caller[name]
    else caller[name] = value
  }
  return caller
}

/**
 * Readies this process for the in-process Mason client, before the client
 * connects to anything: in `setEnv` (the process's environment, where the
 * in-process client reads them at each call, for its run files and leases,
 * and which every daemon it starts inherits whole), `MASON_DAEMON_HOME` the
 * run's daemon home under `scratch` (runMasonHomes), `MASON_CLI_BIN` the
 * pinned binary, `MASON_CONFIG` the run's CLI config, and the caller's
 * `MASON_TARGET` and `MASON_PIN` unset, so a daemon it starts never reads
 * `~/.mason/config.json` or a target of the caller's. HOME is left as it
 * is: a daemon needs the real one (Xcode, Android), and both of the Mason
 * paths it would derive from it are set. The caller's own values go back
 * when the last run holding the environment calls `release` (callerEnvOf
 * answers them meanwhile, for resolving the target). A process holds one
 * run's homes at a time (a sweep's runs share the sweep's): one that would
 * set another MASON_DAEMON_HOME or MASON_CLI_BIN than the one set, a
 * caller's own included, is a HarnessFault, never an overwrite under a run
 * that is still going; one already set to the same place, relative or with
 * a trailing slash, is set to its resolved path. Answers `{ home, homes,
 * bin, release }`; `release` acts once.
 */
export async function readyLocalDaemon({
  env = process.env,
  setEnv = process.env,
  scratch,
  homedir: home = homedir,
  ...rest
} = {}) {
  const homes = runMasonHomes({
    scratch,
    ...(rest.stateDir == null
      ? {}
      : { cache: join(rest.stateDir, 'mason', 'cache') }),
    env,
    homedir: home
  })
  // The process's one pinned binary: concurrent cold runs share its one fetch, never each unpacking their own.
  const bin = await pinnedMasonBin({ env, ...rest })
  const held = readied.get(setEnv)
  const want = {
    MASON_DAEMON_HOME: homes.daemon,
    MASON_CLI_BIN: bin,
    MASON_CONFIG: homes.config
  }
  // The caller's MASON_CONFIG is put aside, not refused: it names the client config the target came from. A run's is checked.
  for (const name of held == null
    ? ['MASON_DAEMON_HOME', 'MASON_CLI_BIN']
    : RUN_VARS) {
    const set = setEnv[name]
    // The same place, however the caller spelled it (`./mason-home`, `/tmp/home/`), is no other value.
    if (set != null && set !== '' && resolve(set) !== resolve(want[name]))
      throw new HarnessFault(
        `${name} is ${set} in this process, and this run's is ${want[name]}: the in-process Mason client has one home and binary per process (unset ${name}; the runner gives each run its own)`
      )
  }
  const holding = held ?? {
    displaced: Object.fromEntries(
      [...RUN_VARS, ...CALLER_TARGET_VARS].map(name => [name, setEnv[name]])
    ),
    holders: 0
  }
  for (const name of RUN_VARS) setEnv[name] = want[name]
  for (const name of CALLER_TARGET_VARS) delete setEnv[name]
  holding.holders += 1
  readied.set(setEnv, holding)
  let released = false
  const release = () => {
    if (released) return
    released = true
    holding.holders -= 1
    if (holding.holders > 0 || readied.get(setEnv) !== holding) return
    readied.delete(setEnv)
    for (const [name, value] of Object.entries(holding.displaced)) {
      if (value == null) delete setEnv[name]
      else setEnv[name] = value
    }
  }
  return { home: homes.daemon, homes, bin, release }
}

/**
 * The run's daemon home, when the in-process client and the daemons it
 * starts would use the run's homes: this process's MASON_DAEMON_HOME (where
 * the client reads it) set, outside `~/.mason`, and the run's `home`; its
 * MASON_CONFIG the run's (beside `home`, masonHomesOf) and outside
 * `~/.mason`; and no MASON_TARGET or MASON_PIN, a caller's, for a daemon
 * to inherit. A HarnessFault otherwise, before the client connects.
 */
export function inProcessHome(
  home,
  { env = process.env, homedir: own = homedir } = {}
) {
  const set = refuseNodeMason(
    env.MASON_DAEMON_HOME,
    "this process's MASON_DAEMON_HOME (the in-process Mason client's)",
    { env, homedir: own }
  )
  const want = refuseNodeMason(home, "the run's daemon home", {
    env,
    homedir: own
  })
  if (set !== want)
    throw new HarnessFault(
      `this process's MASON_DAEMON_HOME is ${env.MASON_DAEMON_HOME}, not the run's daemon home ${home}: the in-process Mason client would use another home`
    )
  const config = refuseNodeMason(
    env.MASON_CONFIG,
    "this process's MASON_CONFIG (the one a daemon the in-process client starts reads)",
    { env, homedir: own }
  )
  const runConfig = join(dirname(want), 'config.json')
  if (config !== runConfig)
    throw new HarnessFault(
      `this process's MASON_CONFIG is ${env.MASON_CONFIG}, not the run's ${runConfig}: a daemon the in-process Mason client starts would read another client config`
    )
  for (const name of CALLER_TARGET_VARS) {
    if (env[name] != null && env[name] !== '')
      throw new HarnessFault(
        `this process's ${name} is ${env[name]}: a daemon the in-process Mason client starts would inherit a target of the caller's, not the run's (the runner unsets it; mason.mjs readyLocalDaemon)`
      )
  }
  return set
}

/**
 * Whether a connect failed because the client cannot reach a target: a
 * client from before Mason 377e1cef keeps only the URL's host and port and
 * asks `/v1/…`, and a Mason that does not serve `/api/v2/test-devices`
 * answers the client that does with a redirect to its sign-in page (Mason's
 * 303, which the client reports as `HTTP 303`), 404, or a page that is no
 * JSON, or the client refuses as USAGE.
 */
export function jsClientGapOf(error) {
  if (error == null) return false
  if (error.code === 'USAGE') return true
  const message = String(error.message ?? error)
  return (
    /\bHTTP (3\d\d|404)\b|\b404\b.*not found|not valid JSON|Unexpected token|is not JSON|non-JSON/i.test(
      message
    ) || error instanceof SyntaxError
  )
}

/**
 * The client connected to the target's devices, `Mason.connect({ url:
 * devicesUrl(origin), token: key })`, once this process's MASON_DAEMON_HOME
 * is the run's `home` (inProcessHome), riding out a short outage as every
 * hub call does (`ride` false: once, for a caller that rides it out
 * itself). One the client cannot make yet is Blocked
 * `mason-gap:js-client-target`, naming the answer.
 */
export async function connectTarget({
  Mason,
  target,
  home,
  env = process.env,
  homedir: own = homedir,
  say = () => {},
  sleep = hubSleep,
  clock,
  ride = true,
  onRide
}) {
  // The client records the target's leases in its home: the run's, never ~/.mason/daemon.
  inProcessHome(home, { env, homedir: own })
  const url = devicesUrl(target.origin)
  const once = async () => await Mason.connect({ url, token: target.key })
  try {
    return ride
      ? await rideOutHubOutage(once, {
          what: `connecting to ${url}`,
          say,
          sleep,
          clock,
          ...(onRide == null ? {} : { onRide })
        })
      : await once()
  } catch (error) {
    if (jsClientGapOf(error))
      throw new Blocked(
        `${JS_CLIENT_GAP}: the Mason client cannot reach ${url} yet (${error.code ?? error.name}: ${error.message})`
      )
    throw error
  }
}
