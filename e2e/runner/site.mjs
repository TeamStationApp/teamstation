// The site the runner runs against: the testing Space, the stacks' addresses
// and the test mailbox. None of it is committed here. The runner assumes
// Mason, as a Jenkinsfile assumes Jenkins, and is handed every name: the
// Mason address and key by the caller's environment (mason.mjs); the
// stacks' addresses by Mason's address pairs (`GET /api/v2/addresses`: each
// pair's name is `<pool name>.<domain>`, with its region); the testing
// Space's place, and the test mailbox when there is one, as testing secrets
// of Mason's teamstation-e2e project (testingSecrets.mjs). All of it is
// loaded once when a command starts (cli.mjs main, stacks/pool.mjs main) and
// read here after. Nothing has a default: a name that was not handed over
// blocks, naming where it comes from.
import { Blocked } from './secrets.mjs'

/** The capability a Blocked reason names when Mason holds no testing secrets for the runner. */
const SECRETS_GAP = 'mason-gap:testing-secrets'

/** The runner's names of the site's testing secrets, to Mason's: the testing Space's place, and the test mailbox, which only a scenario that reads mail needs. */
export const SITE_SECRETS = {
  testingSpaceSite: 'TESTING_SPACE_SITE',
  mailbox: 'MAILBOX'
}

/** Where the stacks' addresses come from: Mason's address pairs. */
const PAIRS = "Mason's address pairs (GET /api/v2/addresses)"

let site

const parsed = (text, name) => {
  if (text != null && typeof text === 'object') return text
  try {
    return JSON.parse(String(text))
  } catch {
    throw new Blocked(`the testing secret ${SITE_SECRETS[name]} is not JSON`)
  }
}

const words = (value, what) => {
  if (typeof value !== 'string' || value.trim() === '')
    throw new Blocked(`the testing secret ${what} is not set`)
  return value.trim()
}

/** The testing Space's place, `{ endpoint, region, bucket }`, from TESTING_SPACE_SITE's JSON. */
export function testingSpaceSiteOf(text) {
  const value = parsed(text, 'testingSpaceSite')
  const field = key => words(value?.[key], `TESTING_SPACE_SITE's ${key}`)
  return {
    endpoint: field('endpoint'),
    region: field('region'),
    bucket: field('bucket')
  }
}

/**
 * The stacks' addresses, `{ domain, pool }`, from Mason's address pairs:
 * each pair's name is `<pool name>.<domain>`, and every pair shares one
 * domain. `pool` is the pool names, sorted. Each pair keeps its own region,
 * which the pool reads from the pair itself.
 */
export function stackAddressesOf(pairs) {
  const rows = Array.isArray(pairs) ? pairs : pairs?.pairs
  if (!Array.isArray(rows) || rows.length === 0)
    throw new Blocked(`${SECRETS_GAP}: ${PAIRS} lists no stack address`)
  const parts = rows.map(row => {
    const match = /^([a-z0-9-]+)\.([a-z0-9.-]+\.[a-z]+)$/.exec(
      String(row?.name ?? '')
    )
    if (match == null)
      throw new Blocked(
        `${PAIRS} names a pair ${JSON.stringify(row?.name)}, not <pool name>.<domain>`
      )
    return { name: match[1], domain: match[2] }
  })
  const domains = [...new Set(parts.map(part => part.domain))]
  if (domains.length !== 1)
    throw new Blocked(`${PAIRS} spans ${domains.join(', ')}, not one domain`)
  return {
    domain: domains[0],
    pool: parts.map(part => part.name).sort()
  }
}

/** The stacks' addresses as stackAddressesOf answers them: a domain and a non-empty pool of names. */
const stackOf = value => {
  if (
    typeof value?.domain !== 'string' ||
    value.domain === '' ||
    !Array.isArray(value.pool) ||
    value.pool.length === 0
  )
    throw new Blocked(`${SECRETS_GAP}: no stack addresses from ${PAIRS}`)
  return { domain: value.domain, pool: [...value.pool] }
}

/**
 * Holds the site the runner was handed: `{ testingSpaceSite, stackAddresses,
 * mailbox? }`, the testing Space's place as Mason holds it (JSON text or
 * parsed), the stacks' addresses as `{ domain, pool }` (stackAddressesOf),
 * and the mailbox when Mason has one; or undefined to forget it.
 */
export function setSite(values) {
  site =
    values == null
      ? undefined
      : {
          testingSpace: testingSpaceSiteOf(values.testingSpaceSite),
          stack: stackOf(values.stackAddresses),
          mailbox:
            values.mailbox == null
              ? undefined
              : words(values.mailbox, 'MAILBOX')
        }
}

/** Whether the site has been handed over. */
export const hasSite = () => site != null

const held = (part, where) => {
  if (site == null)
    throw new Blocked(
      `${SECRETS_GAP}: no ${part}: the runner reads it from ${where} on Mason, which this command has not loaded`
    )
  return site
}

const secret = name => `the ${name} testing secret`

/** The testing Space, `{ endpoint, region, bucket }`. */
export const testingSpace = () =>
  held('testing Space', secret(SITE_SECRETS.testingSpaceSite)).testingSpace

/** The stacks' domain: a stack is `<name>.<domain>`. */
export const stackDomain = () => held('stack domain', PAIRS).stack.domain

/** The names a stack may take. */
export const stackPool = () => held('stack pool', PAIRS).stack.pool

/** The test mailbox a seat fixture's accounts are addressed at, or '' when Mason holds none: only a scenario that reads mail needs it (its gog keyring is GOG_KEYRING). */
export const mailbox = () =>
  held('test mailbox', secret(SITE_SECRETS.mailbox)).mailbox ?? ''

/** The site as setSite takes it, as JSON text: what a sweep hands a run on a machine with no Mason access (a browser droplet) on its stdin, as `site`. */
export const handedSite = () => {
  const {
    testingSpace: space,
    stack,
    mailbox: box
  } = held('site', `${secret(SITE_SECRETS.testingSpaceSite)} and ${PAIRS}`)
  return JSON.stringify({
    testingSpaceSite: space,
    stackAddresses: stack,
    ...(box == null ? {} : { mailbox: box })
  })
}

/** Holds a site handed over as handedSite's JSON text. */
export function setHandedSite(text) {
  let value
  try {
    value = JSON.parse(String(text))
  } catch {
    throw new Blocked('the site handed over on stdin is not JSON')
  }
  setSite(value)
}
