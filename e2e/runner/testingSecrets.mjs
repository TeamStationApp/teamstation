// The testing secrets, fetched from Mason by name at run time: the
// `teamstation-e2e` project's secrets (Mason's docs/api.md §6), on the
// Mason target (mason.mjs). The runner lists the project's variants
// (`GET <origin>/api/v2/projects/teamstation-e2e/secrets`, without
// contents), takes for each name it needs the default variant (the one
// whose `configs` is empty; a name has at most one) and passes over the
// variants limited to build configs, then fetches each by its id, which
// Mason audits as viewed. Every value is remembered for redaction at once.
// Nothing is written to disk, but the one fixture secret: the director take,
// a testing Space object downloaded into the runner's state directory, and
// handed over as its path.
import { randomBytes } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { basename, dirname, join } from 'node:path'

import { BENCH_WEBCAM, TV_PICTURE } from './capabilities.mjs'
import { spaceClient } from './goldens.mjs'
import { Blocked, HarnessFault, remember, spaceKeyOf } from './secrets.mjs'
import { hasSite, setSite, SITE_SECRETS, stackAddressesOf } from './site.mjs'
import { broughtUpWith, SERVICE_SECRETS } from './stacks/pool.mjs'

/** The Mason project that holds the testing secrets. */
export const PROJECT = 'teamstation-e2e'

/** The capability a Blocked reason names when Mason holds no testing secrets for the runner. */
export const SECRETS_GAP = 'mason-gap:testing-secrets'

/**
 * The runner's name of each testing secret, to Mason's. `testingSpace` is
 * `<access key>:<secret key>`; `gogKeyring` is a file. `apns` is JSON text
 * (`{ keyId, teamId, p8Key, topic }`), fetched and remembered as text like
 * the rest; a `real-push` stack's sections parse it (stacks/pool.mjs apnsOf).
 * `devSpace` is the dev Space that holds e2e-fixtures/synthetic,
 * `<bucket>/<region>`, which a pool stack reads when no `--dev-space` is
 * given (stacks/pool.mjs devSpaceFrom).
 */
export const TESTING_SECRETS = {
  anthropic: 'ANTHROPIC',
  jev: 'JEV',
  speech: 'SPEECH',
  googleMaps: 'GOOGLE_MAPS',
  googlePlaces: 'GOOGLE_PLACES',
  testingSpace: 'TESTING_SPACE',
  webcam: 'WEBCAM_URL',
  benchTv: 'BENCH_TV_URL',
  gogKeyring: 'GOG_KEYRING',
  apns: 'APNS',
  devSpace: 'DEV_SPACE',
  ...SITE_SECRETS
}

/** The secrets a spec may declare that are testing Space objects, not Mason secrets: name to the object's key. */
export const FIXTURE_SECRETS = {
  directorTake: 'fixtures/director-take/take.mov'
}

/** The fixture whose scenarios read the test mailbox with gog, and so need its keyring. */
export const MAIL_FIXTURE = 'mail'

const unique = names => [...new Set(names)]

/**
 * The testing secrets a scenario needs, `{ names, optional }`: the testing
 * Space's key (goldens), the spec's declared secrets (a fixture secret
 * pulls in the testing Space too), its stack services' (real-dictation:
 * speech and anthropic; google-maps: googleMaps), `webcam` for a
 * bench-webcam role, `benchTv` (the capture card's stream) for a tv-picture
 * role, and `gogKeyring` for the mail fixture. `optional` is
 * empty: a browser row's browser is a Mason mesh browser, whose AI checks
 * run on the hub's own keys, so no AI key is fetched for it.
 */
export function neededSecrets({
  secrets = [],
  services = [],
  fixtures = [],
  roles = []
} = {}) {
  const names = ['testingSpace', ...secrets]
  for (const service of broughtUpWith(services))
    names.push(...SERVICE_SECRETS[service])
  if (roles.some(role => (role.needs ?? []).includes(BENCH_WEBCAM)))
    names.push('webcam')
  if (roles.some(role => (role.needs ?? []).includes(TV_PICTURE)))
    names.push('benchTv')
  if (fixtures.includes(MAIL_FIXTURE)) names.push('gogKeyring')
  const required = unique(names)
  return {
    names: required,
    optional: []
  }
}

/** A Mason secrets route's URL on the target. */
const secretsUrl = (origin, rest = '') =>
  `${origin.replace(/\/+$/, '')}/api/v2/projects/${PROJECT}/secrets${rest}`

/** Asks Mason one secrets route, with the target's key; answers the parsed JSON. */
async function ask(target, rest, { fetchFn, what }) {
  let response
  try {
    response = await fetchFn(secretsUrl(target.origin, rest), {
      headers: {
        authorization: `Bearer ${target.key}`,
        accept: 'application/json'
      },
      signal: AbortSignal.timeout(60_000)
    })
  } catch (error) {
    throw new HarnessFault(
      `Mason (${target.origin}) did not answer ${what}: ${error.message}`
    )
  }
  if (response.status === 404 || response.status === 403)
    throw new Blocked(
      `${SECRETS_GAP}: Mason answered ${response.status} for ${what} of the ${PROJECT} project's secrets on ${target.origin}`
    )
  if (response.status === 401)
    throw new Blocked(
      `Mason refused the key from ${target.source} (401) for ${what} of the ${PROJECT} secrets`
    )
  if (response.status >= 300)
    throw new HarnessFault(
      `Mason answered ${response.status} for ${what} of the ${PROJECT} secrets`
    )
  try {
    return await response.json()
  } catch {
    throw new HarnessFault(
      `Mason's answer for ${what} of the ${PROJECT} secrets is not JSON`
    )
  }
}

/** The project's secret variants, without contents: Blocked `mason-gap:testing-secrets` when the project answers 404 or 403. */
export async function listTestingSecrets({ target, fetchFn = fetch }) {
  const answer = await ask(target, '', { fetchFn, what: 'the list' })
  const variants = Array.isArray(answer) ? answer : answer?.secrets
  if (!Array.isArray(variants))
    throw new HarnessFault(
      `Mason's list of the ${PROJECT} secrets is not a list`
    )
  return variants
}

/** The default variant of a Mason name (`configs` empty), or why there is none: 'missing' or 'configs'. */
export function defaultVariant(variants, masonName) {
  const named = variants.filter(variant => variant?.name === masonName)
  if (named.length === 0) return { missing: 'missing' }
  const chosen = named.find(variant => (variant.configs ?? []).length === 0)
  return chosen == null ? { missing: 'configs' } : { variant: chosen }
}

/** A fetched variant's contents as text: `{ value }`, `{ text }` or base64 `{ contents }`. */
export function contentsOf(answer, name) {
  if (typeof answer?.value === 'string') return answer.value
  if (typeof answer?.text === 'string') return answer.text
  if (typeof answer?.contents === 'string')
    return Buffer.from(answer.contents, 'base64').toString('utf8')
  throw new HarnessFault(
    `Mason answered no value, text or contents for the testing secret ${name}`
  )
}

/**
 * The director take, downloaded once from the testing Space into
 * `<stateDir>/fixtures/director-take/take.mov` with the `testingSpace` key,
 * and reused while its size and ETag match the object's. Answers its path;
 * Blocked when the object is not in the Space.
 *
 * The object (3.5 GB or more) is streamed to this download's own temporary
 * file beside the take, never held whole in memory; its size, and its ETag
 * when the GET answers one, are checked against the listing's, and only
 * then is it renamed over the take, and its stamp, written to its own
 * temporary file, renamed over the old stamp after it. A rename never
 * truncates the take another run is reading: two runs that miss at once
 * each rename a whole copy of the same object into place. The stamp goes
 * last, so a stop between the two leaves the new take beside the old stamp,
 * which the next run downloads again. A download that fails leaves its own
 * temporary file in `.partial/`, named in its error (nothing here deletes),
 * and the kept take and stamp as they were; `doctor` lists every file left
 * in `.partial/` by path (partialDownloads), to be removed by name.
 */
export async function fixturePath(name, { stateDir, space, say = () => {} }) {
  const key = FIXTURE_SECRETS[name]
  const what = name === 'directorTake' ? 'director take' : name
  const file = join(stateDir, key)
  const stamp = `${file}.etag`
  const [object] = (await space.list(key)).filter(row => row.key === key)
  if (object == null)
    throw new Blocked(`the ${what} is not in the testing Space (${key})`)
  const etag = String(object.etag ?? '')
  const kept =
    existsSync(file) && existsSync(stamp)
      ? { size: statSync(file).size, etag: readFileSync(stamp, 'utf8').trim() }
      : undefined
  if (kept != null && kept.size === object.size && kept.etag === etag) {
    say(`${name}: ${key} as kept in the state directory (size and ETag match)`)
    return file
  }
  say(
    `${name}: downloading ${key} (${object.size} bytes) from the testing Space`
  )
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  // This download's own pair of temporary files, in .partial/ beside the fixture: no other run's download ever writes them.
  mkdirSync(join(dirname(file), '.partial'), { recursive: true, mode: 0o700 })
  const part = join(
    dirname(file),
    '.partial',
    `${basename(file)}-${process.pid}-${randomBytes(6).toString('hex')}`
  )
  const partStamp = `${part}.etag`
  try {
    const got = await space.download(key, part)
    if (got == null)
      throw new Blocked(`the ${what} is not in the testing Space (${key})`)
    if (got.bytes !== object.size)
      throw new HarnessFault(
        `the ${what} downloaded ${got.bytes} bytes, not the ${object.size} the testing Space lists (${key})`
      )
    if (got.etag != null && etag !== '' && got.etag !== etag)
      throw new HarnessFault(
        `the ${what} downloaded has ETag ${got.etag}, not the ${etag} the testing Space lists (${key})`
      )
    writeFileSync(partStamp, `${etag}\n`, { mode: 0o600 })
    renameSync(part, file)
    renameSync(partStamp, stamp)
  } catch (error) {
    // Nothing is deleted: this download's own pair is left beside the fixture, named, and the next download writes its own.
    if (existsSync(part))
      error.message = `${error.message}; the partial download is left at ${part}`
    throw error
  }
  return file
}

/**
 * Every file in a fixture's `.partial/` directory, by path: a download
 * under way, or one a failed or stopped download left (fixturePath deletes
 * nothing). `doctor` lists them so they can be removed by name.
 */
export function partialDownloads(stateDir) {
  const out = []
  for (const key of Object.values(FIXTURE_SECRETS)) {
    const dir = join(stateDir, dirname(key), '.partial')
    if (existsSync(dir))
      for (const name of readdirSync(dir).sort()) out.push(join(dir, name))
  }
  return out
}

/**
 * Fetches `names` (each Blocked when Mason has no default variant of it)
 * and whichever of `optional` Mason lists, from the target's
 * `teamstation-e2e` project, all at once; answers runner name to value.
 * A fixture secret is downloaded from the testing Space with the `testingSpace` key (`space` makes its client) and answered
 * as its path: the caller's key when it handed one (`spaceKey`), else
 * Mason's. `resolveTarget` answers the target (by default `target`), and is
 * asked only when something is fetched from Mason: a fixture whose Space
 * key was handed in needs none, and `optional` alone is skipped without one.
 */
export async function fetchTestingSecrets({
  target,
  resolveTarget = () => target,
  names = [],
  optional = [],
  fetchFn = fetch,
  stateDir,
  testingSpace,
  spaceKey,
  space: makeSpace = spaceClient,
  say = () => {}
}) {
  const fixtures = names.filter(name => Object.hasOwn(FIXTURE_SECRETS, name))
  const wanted = unique([
    ...names.filter(name => !fixtures.includes(name)),
    ...(fixtures.length > 0 && spaceKey == null ? ['testingSpace'] : [])
  ])
  for (const name of wanted) {
    if (!Object.hasOwn(TESTING_SECRETS, name))
      throw new Blocked(
        `secret ${name} is not a testing secret the runner knows (e2e/runner/testingSecrets.mjs)`
      )
  }
  const fetched = {}
  const extra = optional.filter(
    name => !wanted.includes(name) && Object.hasOwn(TESTING_SECRETS, name)
  )
  const at =
    wanted.length > 0
      ? resolveTarget()
      : extra.length > 0
        ? optionalTarget(resolveTarget, say)
        : undefined
  if (at != null) {
    const variants = await listTestingSecrets({ target: at, fetchFn })
    const ids = {}
    for (const name of wanted) {
      const { variant, missing } = defaultVariant(
        variants,
        TESTING_SECRETS[name]
      )
      if (missing === 'missing')
        throw new Blocked(
          `secret ${name} is not among Mason's ${PROJECT} secrets (${TESTING_SECRETS[name]})`
        )
      if (missing === 'configs')
        throw new Blocked(
          `secret ${name} has no default variant in Mason's ${PROJECT} secrets (${TESTING_SECRETS[name]})`
        )
      ids[name] = variant.id
    }
    for (const name of extra) {
      const { variant } = defaultVariant(variants, TESTING_SECRETS[name])
      if (variant != null) ids[name] = variant.id
    }
    // Each variant at once: a run's half-dozen are one round-trip's wait, not six.
    const texts = await Promise.all(
      Object.entries(ids).map(async ([name, id]) => [
        name,
        contentsOf(
          await ask(at, `/${encodeURIComponent(id)}`, { fetchFn, what: name }),
          name
        )
      ])
    )
    for (const [, text] of texts) remember(text)
    for (const [name, text] of texts) fetched[name] = text
    say(
      `testing secrets from Mason's ${PROJECT} (${at.origin}): ${Object.keys(ids).join(', ') || 'none'}`
    )
  }
  for (const name of fixtures) {
    const space = makeSpace({
      key: spaceKeyOf(spaceKey ?? fetched.testingSpace),
      space: testingSpace
    })
    fetched[name] = await fixturePath(name, { stateDir, space, say })
  }
  return fetched
}

/** The target for optional names alone: none, said, when no target resolves (they never block). */
function optionalTarget(resolveTarget, say) {
  try {
    return resolveTarget()
  } catch (error) {
    if (!(error instanceof Blocked || error?.name === 'Blocked')) throw error
    say(`optional testing secrets not fetched: ${error.message}`)
    return undefined
  }
}

/**
 * The caller's secrets with every one of `names` (and whichever of
 * `optional` Mason lists) the caller did not hand over fetched from Mason:
 * one merged object. Nothing is fetched, and no target needed, when the
 * caller handed every name (a sweep's child runs, the daily runner's); a
 * fixture secret is downloaded with the caller's `testingSpace` when it
 * handed that. `resolveTarget` answers the Mason target, or blocks without
 * one, and is asked only when Mason is.
 */
export async function testingSecretsFor({
  given = {},
  names = [],
  optional = [],
  resolveTarget,
  fetchFn,
  stateDir,
  testingSpace,
  space,
  say = () => {},
  fetchSecrets = fetchTestingSecrets
}) {
  const missing = names.filter(name => given[name] == null)
  const maybe = optional.filter(
    name => given[name] == null && !missing.includes(name)
  )
  if (missing.length === 0 && maybe.length === 0) return { ...given }
  const asked = {
    resolveTarget,
    names: missing,
    optional: maybe,
    fetchFn,
    stateDir,
    testingSpace,
    ...(given.testingSpace == null ? {} : { spaceKey: given.testingSpace }),
    space,
    say
  }
  // Every required name handed: the optional ones Mason has are still fetched, and never block.
  const fetched =
    missing.length === 0
      ? await optionalSecrets(asked, fetchSecrets)
      : await fetchSecrets(asked)
  return { ...given, ...fetched }
}

/**
 * The `optional` names Mason has, fetched as fetchTestingSecrets does, none
 * required: a target that does not resolve, or a project Mason does not
 * serve (`mason-gap:testing-secrets`), is said and answers what was had,
 * nothing, never a block.
 */
export async function optionalSecrets(
  { say = () => {}, ...asked },
  fetchSecrets = fetchTestingSecrets
) {
  try {
    return await fetchSecrets({ ...asked, names: [], say })
  } catch (error) {
    if (!(error instanceof Blocked || error?.name === 'Blocked')) throw error
    say(`optional testing secrets not fetched: ${error.message}`)
    return {}
  }
}

/**
 * What `secrets check` prints of Mason: for each mapped name, whether a
 * default variant exists (names only, never a value). Blocked as the list
 * is when the project cannot be reached.
 */
export async function checkTestingSecrets({ target, fetchFn = fetch }) {
  const variants = await listTestingSecrets({ target, fetchFn })
  return Object.entries(TESTING_SECRETS).map(([name, masonName]) => {
    const { missing } = defaultVariant(variants, masonName)
    return {
      name,
      masonName,
      state:
        missing == null
          ? 'present'
          : missing === 'configs'
            ? 'no default variant'
            : 'missing'
    }
  })
}

/**
 * Loads the site (site.mjs) from Mason once: the testing Space's place
 * (TESTING_SPACE_SITE), the test mailbox when Mason holds one (MAILBOX), and
 * the stacks' addresses from Mason's address pairs. Blocked, naming what is
 * missing; nothing falls back to a value of the runner's.
 */
export async function loadSite({ resolveTarget, fetchFn = fetch, say }) {
  if (hasSite()) return
  const target = resolveTarget()
  const [secrets, pairs] = await Promise.all([
    fetchTestingSecrets({
      resolveTarget: () => target,
      names: ['testingSpaceSite'],
      optional: ['mailbox'],
      fetchFn,
      say
    }),
    addressPairs(target, fetchFn)
  ])
  setSite({ ...secrets, stackAddresses: stackAddressesOf(pairs) })
}

/** Mason's address pairs, `GET /api/v2/addresses`, with the target's key. */
async function addressPairs(target, fetchFn) {
  const url = `${target.origin.replace(/\/+$/, '')}/api/v2/addresses`
  let response
  try {
    response = await fetchFn(url, {
      headers: {
        authorization: `Bearer ${target.key}`,
        accept: 'application/json'
      },
      signal: AbortSignal.timeout(60_000)
    })
  } catch (error) {
    throw new HarnessFault(
      `Mason (${target.origin}) did not answer its address pairs: ${error.message}`
    )
  }
  if (response.status >= 300)
    throw new Blocked(
      `Mason answered ${response.status} for its address pairs (GET /api/v2/addresses), which name the stacks`
    )
  return await response.json()
}
