// What the runner takes from a TeamStation checkout: the test file and the
// harness entry, `e2e/core/harness.ts`, both through the checkout's own
// sucrase (`node_modules/sucrase/register`), so they compile as the
// checkout's own tools would. TeamStation never imports devops. The harness
// must read the handoff version this runner writes; another is a harness
// error. The Mason client is devops's own `@edge.app/mason-cli`, packed
// from Mason's source into vendor/mason/ and installed by npm ci.
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'

import { Blocked, HarnessFault } from './secrets.mjs'

/**
 * The handoff versions this runner writes, oldest first: 2, and 3, which
 * adds `stack.handle` (the stack handle file's path). A checkout gets the
 * version its harness reads.
 */
export const HANDOFF_VERSIONS = [2, 3]

/** The newest handoff version this runner writes. */
export const NEWEST_HANDOFF = HANDOFF_VERSIONS.at(-1)

export const HARNESS_FILE = join('e2e', 'core', 'harness.ts')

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

/**
 * The handoff version a checkout's harness reads, from its harness file's
 * `export const HARNESS_VERSION = <n>` line, without loading the checkout
 * (which needs its node_modules). A harness file that is missing, or has no
 * such line, is Blocked naming it. `harness` names another harness file, for
 * tests.
 */
export function harnessVersionOf(
  checkout,
  { harness = join(checkout, HARNESS_FILE) } = {}
) {
  let text
  try {
    text = readFileSync(harness, 'utf8')
  } catch {
    throw new Blocked(`no harness at ${harness}`)
  }
  const found = /^export const HARNESS_VERSION = (\d+)\b/m.exec(text)
  if (found == null)
    throw new Blocked(
      `${harness} has no \`export const HARNESS_VERSION = <n>\` line`
    )
  return Number(found[1])
}

/**
 * The checkout's spec and harness: registers its sucrase, requires the test
 * file (its default export is the spec) and the harness entry, and checks
 * the harness's version. `harness` names another harness file, for tests.
 */
export function loadCheckout(
  file,
  { checkout = checkoutOf(file), harness = join(checkout, HARNESS_FILE) } = {}
) {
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
  if (!HANDOFF_VERSIONS.includes(entry.HARNESS_VERSION)) {
    throw new HarnessFault(
      `harness version ${String(entry.HARNESS_VERSION)}, runner writes ${HANDOFF_VERSIONS.join(' or ')}`
    )
  }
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

/** Where devops's own packages are: the packed Mason client is required from here, never from a checkout or PATH. */
export const RUNNER_PACKAGE = new URL('./package.json', import.meta.url)

/**
 * The packed Mason client, `@edge.app/mason-cli` (vendor/mason/), from
 * devops's own node_modules: `{ Mason, root }`, `root` its package
 * directory (handed to TeamStation as MASON_CLI_ROOT). Blocks when it is not
 * installed, or is no client that reaches a hub.
 */
export function loadMasonClient({
  from = RUNNER_PACKAGE,
  name = '@edge.app/mason-cli'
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
  return { Mason: client.Mason, root }
}
