'use strict'

/**
 * The run's Mason homes, checked before anything starts a Mason client: the
 * one place that knows them, required by the TypeScript harness
 * (`masonHome.ts`) and by the plain JavaScript scripts alike.
 *
 * Without them a Mason client falls back into `~/.mason`: the JS client's
 * daemon home and its `leases.json` (`MASON_DAEMON_HOME`, else
 * `~/.mason/daemon`), the `mason` CLI's config (`MASON_CONFIG`, else
 * `$HOME/.mason/config.json`), and its ssh store and data directory
 * (`$HOME/.mason`, movable only through HOME). On a bench Mac that is the
 * deployed Mason worker's own home. So the end-to-end runner hands each run
 * three paths in its scratch, and every launch refuses when one is missing,
 * relative, or inside `~/.mason`, whatever symlinks lie on the way:
 *
 * - `MASON_DAEMON_HOME`: the run's daemon home;
 * - `MASON_CONFIG`: the run's CLI config path;
 * - `TS_E2E_MASON_HOME`: the HOME every `mason` client command runs with
 *   (`mason ssh`, `mason scp`, `mason devices …`), never a daemon, which
 *   needs the real HOME for Xcode and Android.
 */

const { lstatSync, readlinkSync, realpathSync } = require('node:fs')
const os = require('node:os')
const {
  basename,
  dirname,
  isAbsolute,
  join,
  resolve,
  sep
} = require('node:path')

/** The three variables, in the order they are checked. */
const MASON_HOME_VARS = Object.freeze([
  'MASON_DAEMON_HOME',
  'MASON_CONFIG',
  'TS_E2E_MASON_HOME'
])

/** What a caller outside the end-to-end runner is told. */
const UNDER_RUNNER =
  'run under the end-to-end runner (npm run e2e -- run | exec)'

/** A launch refused for its Mason homes; the harness reports it as Blocked. */
class MasonHomeRefused extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message)
    this.name = 'MasonHomeRefused'
  }
}

/**
 * `path` with every symlink on it followed, as far as it exists: the real
 * path of its nearest existing ancestor, then the rest of its segments. A
 * dangling link is followed to where it points.
 *
 * @param {string} path
 * @returns {string}
 */
function realPath(path, depth = 0) {
  const absolute = resolve(path)
  if (depth > 40) {
    throw new MasonHomeRefused(`${absolute}: too many symbolic links`)
  }
  try {
    return realpathSync(absolute)
  } catch {
    // Not there yet, or a link to somewhere not there yet.
  }
  const parent = dirname(absolute)
  if (parent === absolute) return absolute
  const realParent = realPath(parent, depth + 1)
  const here = join(realParent, basename(absolute))
  let link
  try {
    link = lstatSync(here).isSymbolicLink() ? readlinkSync(here) : undefined
  } catch {
    link = undefined
  }
  return link == null ? here : realPath(resolve(realParent, link), depth + 1)
}

/**
 * Whether `path` is `root` or inside it; without regard to case on the
 * Macs' and Windows' file systems, which ignore it.
 *
 * @param {string} path
 * @param {string} root
 */
function isWithin(path, root, platform = process.platform) {
  const fold = platform === 'darwin' || platform === 'win32'
  const a = fold ? path.toLowerCase() : path
  const b = fold ? root.toLowerCase() : root
  return a === b || a.startsWith(b.endsWith(sep) ? b : b + sep)
}

/**
 * @typedef {object} MasonHomeOptions
 * @property {() => string} [homedir] This user's home, for tests (`os.homedir`).
 * @property {string} [platform] For tests (`process.platform`).
 */

/**
 * The `~/.mason` directories no run may use: under the environment's HOME
 * and under this user's home, each with its symlinks followed.
 *
 * @param {Record<string, string | undefined>} env
 * @param {MasonHomeOptions} options
 * @returns {string[]}
 */
function forbiddenRoots(env, options) {
  const homes = [env.HOME, (options.homedir ?? os.homedir)()].filter(
    home => home != null && home !== '' && isAbsolute(home)
  )
  return [...new Set(homes.map(home => realPath(join(home, '.mason'))))]
}

/**
 * The run's three Mason homes from `env`, each checked: set, absolute, and
 * not inside `<home>/.mason` for this user's home or the environment's HOME,
 * symlinks followed. `TS_E2E_MASON_HOME/.mason`, where a client command
 * keeps its ssh store and data, is held to the same rule, so the real HOME
 * is refused there too. Throws MasonHomeRefused naming the variable and the
 * path; never falls back.
 *
 * @param {Record<string, string | undefined>} env
 * @param {MasonHomeOptions} [options]
 * @returns {{ MASON_DAEMON_HOME: string, MASON_CONFIG: string, TS_E2E_MASON_HOME: string }}
 */
function masonHomes(env, options = {}) {
  /** @type {Record<string, string>} */
  const homes = {}
  for (const name of MASON_HOME_VARS) {
    const value = env[name]
    if (value == null || value === '') {
      throw new MasonHomeRefused(
        `${name} is not set: ${UNDER_RUNNER}; a Mason client is never started without the run's own homes, so it never falls back to ~/.mason`
      )
    }
    if (!isAbsolute(value)) {
      throw new MasonHomeRefused(
        `${name}=${value} is not an absolute path: ${UNDER_RUNNER}`
      )
    }
    homes[name] = value
  }
  const roots = forbiddenRoots(env, options)
  for (const name of MASON_HOME_VARS) {
    const value = homes[name]
    const used =
      name === 'TS_E2E_MASON_HOME' ? [value, join(value, '.mason')] : [value]
    for (const path of used) {
      const real = realPath(path)
      const root = roots.find(each => isWithin(real, each, options.platform))
      if (root != null) {
        throw new MasonHomeRefused(
          `${name}=${value} puts Mason in ${real}, inside ${root}: that is the machine's own Mason home (a deployed worker's), never a run's; ${UNDER_RUNNER}`
        )
      }
    }
  }
  return /** @type {{ MASON_DAEMON_HOME: string, MASON_CONFIG: string, TS_E2E_MASON_HOME: string }} */ (
    homes
  )
}

/**
 * The environment a child that may start a Mason client is given: `env`'s
 * variables (a copy), its three homes checked and present. HOME is left as
 * it is: a daemon needs the real one.
 *
 * @param {Record<string, string | undefined>} env
 * @param {MasonHomeOptions} [options]
 * @returns {Record<string, string>}
 */
function masonChildEnv(env, options = {}) {
  const homes = masonHomes(env, options)
  /** @type {Record<string, string>} */
  const child = {}
  for (const [name, value] of Object.entries(env)) {
    if (typeof value === 'string') child[name] = value
  }
  return { ...child, ...homes }
}

/**
 * The environment of a `mason` client command (`mason ssh`, `mason scp`,
 * `mason devices …`; never a daemon): masonChildEnv's, with HOME at
 * `TS_E2E_MASON_HOME`, so its ssh store and data are the run's.
 *
 * @param {Record<string, string | undefined>} env
 * @param {MasonHomeOptions} [options]
 * @returns {Record<string, string>}
 */
function masonClientEnv(env, options = {}) {
  const child = masonChildEnv(env, options)
  return { ...child, HOME: child.TS_E2E_MASON_HOME }
}

/**
 * The run's homes, for a Mason client loaded into this process: it reads
 * this process's MASON_DAEMON_HOME, not the run's, and every daemon it
 * starts inherits this process's environment whole, so this process's
 * MASON_DAEMON_HOME and MASON_CONFIG must be the run's (neither resolving
 * into `~/.mason`, for this process's HOME or this user's), and its
 * MASON_TARGET and MASON_PIN the run's own or none, never a caller's for a
 * daemon to inherit. HOME is not asked: a daemon keeps the real one (Xcode,
 * Android), and the two Mason paths it would derive from it are these.
 * Refused otherwise; this process's environment is never changed to make
 * them so.
 *
 * @param {Record<string, string | undefined>} env The run's variables.
 * @param {Record<string, string | undefined>} processEnv This process's.
 * @param {MasonHomeOptions} [options]
 */
function inProcessMasonHomes(env, processEnv, options = {}) {
  const homes = masonHomes(env, options)
  const own = processEnv.MASON_DAEMON_HOME
  if (
    own == null ||
    own === '' ||
    realPath(own) !== realPath(homes.MASON_DAEMON_HOME)
  ) {
    throw new MasonHomeRefused(
      `the Mason client in this process reads this process's MASON_DAEMON_HOME (${own == null || own === '' ? 'unset' : own}), not the run's (${homes.MASON_DAEMON_HOME}): it would use another daemon home; ${UNDER_RUNNER}`
    )
  }
  const config = processEnv.MASON_CONFIG
  if (
    config == null ||
    config === '' ||
    realPath(config) !== realPath(homes.MASON_CONFIG)
  ) {
    throw new MasonHomeRefused(
      `a daemon the Mason client in this process starts reads this process's MASON_CONFIG (${config == null || config === '' ? `unset: Mason's default ~/.mason/config.json` : config}), not the run's (${homes.MASON_CONFIG}); ${UNDER_RUNNER}`
    )
  }
  const roots = [
    ...new Set([
      ...forbiddenRoots(processEnv, options),
      ...forbiddenRoots(env, options)
    ])
  ]
  for (const [name, value] of [
    ['MASON_DAEMON_HOME', own],
    ['MASON_CONFIG', config]
  ]) {
    const real = realPath(value)
    const root = roots.find(each => isWithin(real, each, options.platform))
    if (root != null) {
      throw new MasonHomeRefused(
        `this process's ${name}=${value} puts Mason in ${real}, inside ${root}: that is the machine's own Mason home (a deployed worker's), never a run's; ${UNDER_RUNNER}`
      )
    }
  }
  for (const name of ['MASON_TARGET', 'MASON_PIN']) {
    const set = processEnv[name]
    const run = env[name]
    if (set != null && set !== '' && set !== run) {
      throw new MasonHomeRefused(
        `this process's ${name} is ${set}, not the run's (${run == null || run === '' ? 'none' : run}): a daemon the Mason client in this process starts would inherit a target of the caller's; ${UNDER_RUNNER}`
      )
    }
  }
  return homes
}

module.exports = {
  MASON_HOME_VARS,
  MasonHomeRefused,
  inProcessMasonHomes,
  isWithin,
  masonChildEnv,
  masonClientEnv,
  masonHomes,
  realPath
}
