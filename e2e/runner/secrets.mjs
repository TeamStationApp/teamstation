// The caller's secrets, and nothing else's. The runner reads no vault,
// keychain or 1Password item, and no settings file.
//
// There is no secrets file: the Mason key comes with the Mason target
// (mason.mjs, `MASON_API_KEY` or `mason login`'s config), and it makes every
// machine and Space a run uses (its pool stacks and browser machines are
// Mason test machines). Every other secret is a testing secret, fetched by
// name at run time from the `teamstation-e2e` project (testingSecrets.mjs).
// JSON on stdin (`--secrets -`) hands over testing secrets, as a sweep or
// the daily runner hands its own child runs, which use them as given instead
// of fetching; the retired names a caller may still hand over (the
// DigitalOcean, hub and Mason tokens) are never read nor handed out. A test
// is handed only the third-party keys its spec declares.
// `jev` and `anthropic`, when there, also go to the runner's local browser
// daemon for its AI checks, declared or not. `speech`, an xAI key, and
// `anthropic` also go to the one stack a `real-dictation` scenario is run
// on, and `googleMaps` to the one a `google-maps` scenario is run on, into
// that machine's serverConfig.json alone (stacks/pool.mjs). Every value read
// or fetched is redacted from what the runner prints and writes.
import { readFileSync } from 'node:fs'

import { hide, rememberSecret } from './redact.mjs'

/**
 * Keys the runner once took from the caller and no longer reads: DigitalOcean
 * API tokens, the maestro-d hub's token and the Mason key (it comes with the
 * target). A caller may still hand them over, so no test or browser machine
 * is ever handed one, and nothing requires them.
 */
export const RETIRED_KEYS = [
  'digitalocean',
  'digitaloceanTest',
  'maestroHubToken',
  'mason'
]
/** Every key of the runner's own: the retired ones, and the testing Space's (a testing secret the runner keeps). */
export const RUNNER_KEYS = [...RETIRED_KEYS, 'testingSpace']
/** The keys a local daemon's AI checks spend, sent at its web attach whenever supplied. */
export const AI_KEYS = ['jev', 'anthropic']

/** A need the run cannot meet: exit 2, never a failure of the app. */
export class Blocked extends Error {
  constructor(reason) {
    super(reason)
    this.name = 'Blocked'
  }
}

/** The runner or the harness itself broke: exit 3. */
export class HarnessFault extends Error {
  constructor(reason) {
    super(reason)
    this.name = 'HarnessFault'
  }
}

function parse(text, where) {
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Blocked(`the secrets in ${where} are not JSON`)
  }
  if (parsed == null || typeof parsed !== 'object' || Array.isArray(parsed))
    throw new Blocked(
      `the secrets in ${where} are not an object of name to value`
    )
  const secrets = {}
  for (const [name, value] of Object.entries(parsed)) {
    // `$about` and the like describe the names; they are no secret.
    if (name.startsWith('$') || value == null || value === '') continue
    secrets[name] = value
    remember(value)
  }
  return secrets
}

/**
 * Every string inside a value, kept from what is printed. One under
 * MIN_SECRET characters is no real key, and hiding it would garble every
 * line it happens to occur in.
 */
export const MIN_SECRET = 8

export function remember(value) {
  if (typeof value === 'string' && value.length >= MIN_SECRET)
    rememberSecret(value)
  else if (value != null && typeof value === 'object')
    Object.values(value).forEach(remember)
}

/** Why `--secrets-file` is refused. */
export const NO_SECRETS_FILE =
  'there is no secrets file: the Mason key comes with the Mason target (MASON_API_KEY, or mason login), and every other secret is a testing secret fetched from Mason'

/**
 * The secrets a caller handed over on stdin (`source` '-'), or none. Empty
 * values count as not handed over. Any other source is refused: there is no
 * secrets file.
 */
export function readSecrets(
  source,
  { readStdin = () => readFileSync(0, 'utf8') } = {}
) {
  if (source == null) return {}
  if (source === '-') return parse(readStdin(), 'stdin')
  throw new Blocked(NO_SECRETS_FILE)
}

/** Blocks, naming the first of `names` the caller did not supply. */
export function requireInfrastructure(secrets, names) {
  for (const name of names) {
    if (secrets[name] == null)
      throw new Blocked(`the caller supplied no ${name}`)
  }
}

/**
 * What a test is handed: exactly the names its spec declares, never an
 * infrastructure key. Blocks naming a declared one the caller did not supply.
 */
export function declaredSecrets(secrets, declared = []) {
  const handed = {}
  for (const name of declared) {
    if (RUNNER_KEYS.includes(name))
      throw new HarnessFault(
        `the spec declares ${name}, which is the runner's own and never a test's`
      )
    if (secrets[name] == null) throw new Blocked(`secret ${name} not supplied`)
    handed[name] = String(secrets[name])
  }
  return handed
}

/** The local daemon's AI keys for its web attach, or undefined when the caller supplied neither. */
export function aiKeysOf(secrets) {
  const keys = {
    ...(secrets.jev == null ? {} : { jevKey: String(secrets.jev) }),
    ...(secrets.anthropic == null
      ? {}
      : { anthropicKey: String(secrets.anthropic) })
  }
  return Object.keys(keys).length === 0 ? undefined : keys
}

/**
 * The testing Space key: `{ accessKey, secretKey }`, or the same as
 * `"<access key>:<secret key>"`.
 */
export function spaceKeyOf(value) {
  if (value == null) return undefined
  if (
    typeof value === 'object' &&
    typeof value.accessKey === 'string' &&
    typeof value.secretKey === 'string'
  )
    return { accessKey: value.accessKey, secretKey: value.secretKey }
  if (typeof value === 'string') {
    const at = value.indexOf(':')
    if (at > 0 && at < value.length - 1)
      return { accessKey: value.slice(0, at), secretKey: value.slice(at + 1) }
  }
  throw new Blocked(
    'testingSpace is neither { accessKey, secretKey } nor "<access key>:<secret key>"'
  )
}

/** Text with every secret value this process read taken out. */
export const redact = text => hide(text)
