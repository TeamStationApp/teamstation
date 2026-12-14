// What the runner takes from the TeamStation checkout it lives in: the test
// file and the harness entry, `e2e/core/harness.ts`, through the checkout's
// sucrase (`node_modules/sucrase/register`), so they compile as the
// checkout's own tools would. The runner runs the checkout it is in, so
// the harness is always this tree's and the handover has no version. The
// Mason client is the npm package `@edge.app/mason`, a dependency of the
// runner's own, installed by npm run e2e.install.
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { Blocked, HarnessFault } from './secrets.mjs'

/** The TeamStation checkout this runner is in: two folders above it. */
export const TEAMSTATION_ROOT = fileURLToPath(
  new URL('../..', import.meta.url)
).replace(/[\\/]$/, '')

export const HARNESS_FILE = join('e2e', 'core', 'harness.ts')

/** This checkout's harness entry, beside the runner. */
export const HARNESS = fileURLToPath(
  new URL('../core/harness.ts', import.meta.url)
)

/** Why the runner refuses another checkout: it runs the one it is in. */
export const otherCheckout = path =>
  `the runner runs the checkout it is in: cd to ${path} and run npm run -s e2e there`

/** The TeamStation checkout a test file is in: the nearest folder above it holding the harness entry. */
export function checkoutOf(file) {
  let dir = dirname(resolve(file))
  for (;;) {
    if (existsSync(join(dir, HARNESS_FILE))) return dir
    const up = dirname(dir)
    if (up === dir)
      throw new HarnessFault(
        `${file} is in no TeamStation checkout: no ${HARNESS_FILE} above it`
      )
    dir = up
  }
}

/** A path with its symbolic links resolved, as far as it exists. */
const real = path => {
  try {
    return realpathSync(path)
  } catch {
    return resolve(path)
  }
}

/**
 * The spec and the harness of the checkout the runner is in: registers its
 * sucrase, requires the test file (its default export is the spec) and the
 * harness entry beside the runner. A test file in another checkout is
 * refused (Blocked, naming it), one in no checkout is a harness error.
 * `checkout` and `harness` name another checkout and harness file, for the
 * runner's own tests.
 */
export function loadCheckout(
  file,
  { checkout = TEAMSTATION_ROOT, harness = join(checkout, HARNESS_FILE) } = {}
) {
  // Always by the file's own checkout: a worktree nested inside this one is another checkout.
  const other = checkoutOf(file)
  if (real(other) !== real(checkout)) throw new Blocked(otherCheckout(other))
  const required = createRequire(join(checkout, 'package.json'))
  let register
  try {
    register = required.resolve('sucrase/register')
  } catch {
    throw new HarnessFault(
      `${checkout} has no node_modules/sucrase: run npm ci there`
    )
  }
  required(register)
  const entry = required(resolve(harness))
  for (const name of ['runScenario', 'normalizedNeeds', 'handoffProblem']) {
    if (typeof entry[name] !== 'function')
      throw new HarnessFault(`${harness} exports no ${name}`)
  }
  const module = required(resolve(file))
  const spec = module.default ?? module
  if (spec == null || typeof spec.id !== 'string' || spec.scenarios == null)
    throw new HarnessFault(`${file} exports no spec as its default`)
  return { checkout, spec, harness: entry }
}

/** The Mason client's npm package. It carries `mason` binaries too, which the runner never runs (mason.mjs masonCliBin). */
export const MASON_CLIENT = '@edge.app/mason'

/** Where the runner's own packages are: the Mason client is required from here. */
export const RUNNER_PACKAGE = new URL('./package.json', import.meta.url)

/**
 * The Mason client, `@edge.app/mason`, from the runner's own
 * node_modules: `{ Mason, root, version }`, `root` its package directory
 * (handed to TeamStation as MASON_CLI_ROOT). Blocks when it is not
 * installed, or is no client that reaches a hub.
 */
export function loadMasonClient({
  from = RUNNER_PACKAGE,
  name = MASON_CLIENT
} = {}) {
  const required = createRequire(from)
  let manifest
  try {
    manifest = required.resolve(`${name}/package.json`)
  } catch {
    throw new Blocked(
      `no ${name} in the runner's node_modules: run npm run e2e.install`
    )
  }
  const root = dirname(manifest)
  const client = required(name)
  if (typeof client.Mason?.connect !== 'function')
    throw new Blocked(`${name} at ${root} has no Mason.connect`)
  if (typeof client.Mason.prototype?.hubStatus !== 'function')
    throw new Blocked(
      `${name} at ${root} has no Mason.prototype.hubStatus: it is no client that leases through a hub`
    )
  const { version } = JSON.parse(readFileSync(manifest, 'utf8'))
  return { Mason: client.Mason, root, version }
}
