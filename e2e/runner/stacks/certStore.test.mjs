import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'

import {
  certificateFile,
  certificateKey,
  CERTIFICATES_PREFIX,
  certificatesLocation,
  certificateStoreOf,
  certStore,
  importCertificates,
  spaceCertStore
} from './certStore.mjs'

/** A testing Space's client holding objects in memory, as goldens.mjs spaceClient answers. */
function fakeSpace() {
  const objects = new Map()
  const puts = []
  return {
    objects,
    puts,
    get: async key => objects.get(key),
    put: async (key, bytes, type) => {
      puts.push({ key, type })
      objects.set(key, Buffer.from(bytes))
    }
  }
}

describe('the certificate store', () => {
  let dir
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cert-store-'))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('is the testing Space, unless TS_E2E_CERTIFICATES names a local directory', () => {
    assert.equal(
      certificatesLocation({ HOME: '/h', TS_E2E_CERTIFICATES: '/given' }),
      '/given'
    )
    assert.equal(certificatesLocation({ HOME: '/h' }), undefined)
    assert.equal(certificatesLocation({ TS_E2E_CERTIFICATES: '' }), undefined)
    assert.equal(certStore('/given').location, '/given')
    assert.equal(
      certificateStoreOf({ env: { TS_E2E_CERTIFICATES: '/given' } }).where,
      '/given (TS_E2E_CERTIFICATES)'
    )
    assert.equal(
      certificateStoreOf({
        env: { HOME: '/h' },
        space: async () => fakeSpace()
      }).where,
      'the testing Space (stack-certificates/)'
    )
    assert.equal(CERTIFICATES_PREFIX, 'stack-certificates/')
  })

  it('names one archive per pool name, and refuses a name that is a path', () => {
    assert.equal(
      certificateFile('/given', 'pool-01'),
      join('/given', 'pool-01.tgz')
    )
    assert.equal(certificateKey('pool-01'), 'stack-certificates/pool-01.tgz')
    for (const name of ['../pool-01', 'a/b', '', '.hidden']) {
      assert.throws(
        () => certificateFile('/given', name),
        /not a pool name for a certificate store/
      )
      assert.throws(
        () => certificateKey(name),
        /not a pool name for a certificate store/
      )
    }
  })

  it('loads nothing for a name it keeps none for, and what it saved for one, locally', async () => {
    const location = join(dir, 'certs')
    const store = certStore(location)
    assert.equal(await store.load('pool-01'), undefined)
    assert.equal(await store.save('pool-01', Buffer.from('packed')), true)
    const file = join(location, 'pool-01.tgz')
    assert.equal((await store.load('pool-01')).toString('utf8'), 'packed')
    assert.equal(readFileSync(file, 'utf8'), 'packed')
    assert.equal(statSync(file).mode & 0o777, 0o600)
    assert.equal(statSync(location).mode & 0o777, 0o700)
    assert.equal(existsSync(`${file}.new`), false)
  })

  it('loads, saves and misses in the testing Space, asking for its client once, when first used', async () => {
    const space = fakeSpace()
    let made = 0
    const store = spaceCertStore(async () => {
      made++
      return space
    })
    assert.equal(made, 0)
    assert.equal(await store.load('pool-01'), undefined)
    assert.equal(await store.save('pool-01', Buffer.from('packed')), true)
    assert.deepEqual(space.puts, [
      { key: 'stack-certificates/pool-01.tgz', type: 'application/gzip' }
    ])
    assert.equal((await store.load('pool-01')).toString('utf8'), 'packed')
    assert.equal(made, 1)
    await assert.rejects(
      store.save('../pool-01', Buffer.from('x')),
      /not a pool name/
    )
  })

  it('imports each <name>.tgz of a directory to the store, saying names only', async () => {
    const from = join(dir, 'bundles')
    mkdirSync(from)
    writeFileSync(join(from, 'pool-02.tgz'), 'second private key')
    writeFileSync(join(from, 'pool-01.tgz'), 'first private key')
    writeFileSync(join(from, 'notes.txt'), 'not an archive')
    const space = fakeSpace()
    const said = []
    const names = await importCertificates({
      dir: from,
      store: spaceCertStore(async () => space),
      pool: ['pool-01', 'pool-02', 'pool-03'],
      say: line => said.push(line)
    })
    assert.deepEqual(names, ['pool-01', 'pool-02'])
    assert.equal(
      space.objects.get('stack-certificates/pool-01.tgz').toString('utf8'),
      'first private key'
    )
    assert.deepEqual(said, [
      'imported pool-01 to the testing Space (stack-certificates/)',
      'imported pool-02 to the testing Space (stack-certificates/)'
    ])
    assert.ok(!said.join('\n').includes('private key'))
  })

  it('refuses an import holding a name that is not a pool name, before anything is saved, and an empty or missing directory', async () => {
    const from = join(dir, 'bundles')
    mkdirSync(from)
    writeFileSync(join(from, 'pool-01.tgz'), 'key')
    writeFileSync(join(from, 'prod.tgz'), 'key')
    const space = fakeSpace()
    const store = spaceCertStore(async () => space)
    await assert.rejects(
      importCertificates({ dir: from, store, pool: ['pool-01'] }),
      error =>
        error.name === 'Blocked' &&
        error.message ===
          'not pool names (pool-01 … pool-01), so nothing was imported: prod.tgz'
    )
    assert.equal(space.objects.size, 0)
    const empty = join(dir, 'empty')
    mkdirSync(empty)
    await assert.rejects(
      importCertificates({ dir: empty, store, pool: ['pool-01'] }),
      error =>
        error.name === 'Blocked' &&
        /no <name>\.tgz certificate archive/.test(error.message)
    )
    await assert.rejects(
      importCertificates({ dir: join(dir, 'none'), store, pool: ['pool-01'] }),
      error =>
        error.name === 'Blocked' &&
        /no directory of certificate archives at/.test(error.message)
    )
  })
})
