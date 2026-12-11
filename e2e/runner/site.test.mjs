import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'

import {
  handedSite,
  hasSite,
  mailbox,
  setHandedSite,
  setSite,
  SITE_SECRETS,
  stackAddressesOf,
  stackDomain,
  stackPool,
  testingSpace,
  testingSpaceSiteOf
} from './site.mjs'
import { main as poolMain, originOf, pagesOriginOf } from './stacks/pool.mjs'
import { TEST_SITE } from './test/useTestSite.mjs'
import { loadSite, TESTING_SECRETS } from './testingSecrets.mjs'

const blocked = pattern => error =>
  error?.name === 'Blocked' && pattern.test(error.message)

/** A fake Mason: `secrets` (the testing Space's place, the mailbox) as the teamstation-e2e project's secrets, `pairs` as its address pairs. */
const fakeSiteMason = (secrets, pairs = []) => {
  const variants = Object.entries(SITE_SECRETS)
    .filter(([name]) => secrets[name] != null)
    .map(([name, masonName], i) => ({
      id: `v${i}`,
      name: masonName,
      configs: [],
      value:
        typeof secrets[name] === 'string'
          ? secrets[name]
          : JSON.stringify(secrets[name])
    }))
  const calls = []
  const fetchFn = async url => {
    const path = new URL(url).pathname
    calls.push(path)
    const listing = '/api/v2/projects/teamstation-e2e/secrets'
    const body =
      path === '/api/v2/addresses'
        ? { pairs }
        : path === listing
          ? variants.map(({ id, name, configs }) => ({ id, name, configs }))
          : {
              value: variants.find(row => path === `${listing}/${row.id}`).value
            }
    return { status: 200, json: async () => body }
  }
  return {
    calls,
    fetchFn,
    resolveTarget: () => ({
      origin: 'https://mason.example.test',
      key: 'k',
      source: 'MASON_API_KEY'
    })
  }
}

const PAIRS = [
  { name: 'beta.loaded.example.test', region: 'r2', state: 'free' },
  { name: 'alpha.loaded.example.test', region: 'r2', state: 'held' }
]

const loadFrom = mason =>
  loadSite({ resolveTarget: mason.resolveTarget, fetchFn: mason.fetchFn })

describe('the site', () => {
  afterEach(() => setSite(TEST_SITE))

  it('is two testing secrets, each among the names the runner fetches, and Mason’s address pairs', () => {
    assert.deepEqual(SITE_SECRETS, {
      testingSpaceSite: 'TESTING_SPACE_SITE',
      mailbox: 'MAILBOX'
    })
    for (const [name, masonName] of Object.entries(SITE_SECRETS))
      assert.equal(TESTING_SECRETS[name], masonName)
  })

  it('loads from Mason once and hands each value to the code that reads it', async () => {
    setSite(undefined)
    assert.equal(hasSite(), false)
    const space = {
      endpoint: 'https://space.example.test',
      region: 'r1',
      bucket: 'loaded-bucket'
    }
    const mason = fakeSiteMason(
      { testingSpaceSite: space, mailbox: 'loaded@example.test' },
      PAIRS
    )
    await loadFrom(mason)
    assert.equal(hasSite(), true)
    assert.deepEqual(testingSpace(), space)
    assert.equal(stackDomain(), 'loaded.example.test')
    assert.deepEqual(stackPool(), ['alpha', 'beta'])
    assert.equal(mailbox(), 'loaded@example.test')
    // A stack's addresses are built from the site, never a committed name.
    assert.equal(originOf('alpha'), 'https://alpha.loaded.example.test')
    assert.equal(
      pagesOriginOf('beta'),
      'https://pages.beta.loaded.example.test'
    )
    // A loaded site is not fetched again.
    const before = mason.calls.length
    await loadFrom(mason)
    assert.equal(mason.calls.length, before)
  })

  it('blocks, naming what is missing, with no default; no mailbox is no block', async () => {
    setSite(undefined)
    await assert.rejects(
      loadFrom(fakeSiteMason({ mailbox: 'm@example.test' }, PAIRS)),
      blocked(/TESTING_SPACE_SITE/)
    )
    assert.equal(hasSite(), false)
    assert.throws(
      () => stackDomain(),
      blocked(/^mason-gap:testing-secrets: no stack domain: .*address pairs/)
    )
    assert.throws(() => testingSpace(), blocked(/TESTING_SPACE_SITE/))
    assert.throws(() => mailbox(), blocked(/MAILBOX/))
    assert.throws(() => originOf('x'), blocked(/address pairs/))
    await assert.rejects(
      loadFrom(fakeSiteMason({ testingSpaceSite: TEST_SITE.testingSpaceSite })),
      blocked(/lists no stack address/)
    )
    await loadFrom(
      fakeSiteMason({ testingSpaceSite: TEST_SITE.testingSpaceSite }, PAIRS)
    )
    assert.equal(mailbox(), '')
    assert.equal(stackDomain(), 'loaded.example.test')
  })

  it('lets npm run e2e-stack load the site before it names a stack, and not for its usage', async () => {
    setSite(undefined)
    const loads = []
    const said = []
    const deps = {
      env: { HOME: '/nowhere' },
      say: line => said.push(line),
      loadSite: async options => {
        loads.push(options)
        throw Object.assign(new Error('no site here'), { name: 'Blocked' })
      }
    }
    assert.equal(await poolMain(['status'], deps), 1)
    assert.equal(loads.length, 1)
    assert.match(said.at(-1), /no site here/)
    assert.equal(await poolMain([], deps), 2)
    assert.equal(loads.length, 1)
  })

  it('hands the site over as JSON text and holds it again from that text', () => {
    const text = handedSite()
    setSite(undefined)
    setHandedSite(text)
    assert.deepEqual(testingSpace(), TEST_SITE.testingSpaceSite)
    assert.deepEqual(stackPool(), TEST_SITE.stackAddresses.pool)
    assert.equal(mailbox(), TEST_SITE.mailbox)
    assert.throws(() => setHandedSite('{'), blocked(/not JSON/))
  })

  it('refuses malformed values, naming them', () => {
    assert.throws(
      () => testingSpaceSiteOf('{'),
      blocked(/TESTING_SPACE_SITE is not JSON/)
    )
    assert.throws(
      () => testingSpaceSiteOf({ endpoint: 'e', region: 'r' }),
      blocked(/TESTING_SPACE_SITE's bucket is not set/)
    )
    assert.throws(
      () => stackAddressesOf({ pairs: [] }),
      blocked(/lists no stack address/)
    )
    assert.throws(
      () => stackAddressesOf([{ name: 'bare', region: 'r' }]),
      blocked(/not <pool name>\.<domain>/)
    )
    assert.throws(
      () =>
        stackAddressesOf([
          { name: 'a.one.example.test', region: 'r' },
          { name: 'b.two.example.test', region: 'r' }
        ]),
      blocked(/not one domain/)
    )
    // Pairs in several regions are one pool: each keeps its own region.
    assert.deepEqual(
      stackAddressesOf([
        { name: 'a.d.example.test', region: 'r1' },
        { name: 'b.d.example.test', region: 'r2' }
      ]),
      { domain: 'd.example.test', pool: ['a', 'b'] }
    )
    assert.deepEqual(stackAddressesOf({ pairs: PAIRS }), {
      domain: 'loaded.example.test',
      pool: ['alpha', 'beta']
    })
    assert.throws(
      () => setSite({ ...TEST_SITE, stackAddresses: { domain: 'd' } }),
      blocked(/no stack addresses/)
    )
    assert.throws(
      () => setSite({ ...TEST_SITE, mailbox: ' ' }),
      blocked(/MAILBOX is not set/)
    )
  })
})
