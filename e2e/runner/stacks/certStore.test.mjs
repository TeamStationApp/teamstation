import assert from 'node:assert/strict'
import {
  existsSync,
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
  certificatesLocation,
  certStore
} from './certStore.mjs'

describe('the certificate store', () => {
  let dir
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cert-store-'))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('lives at TS_E2E_CERTIFICATES, else in the keys directory under HOME', () => {
    assert.equal(
      certificatesLocation({ HOME: '/h', TS_E2E_CERTIFICATES: '/given' }),
      '/given'
    )
    assert.equal(
      certificatesLocation({ HOME: '/h' }),
      join('/h', '.config', 'teamstation-e2e', 'certificates')
    )
    assert.ok(
      certificatesLocation({}).endsWith(
        join('.config', 'teamstation-e2e', 'certificates')
      )
    )
    assert.equal(certStore('/given').location, '/given')
  })

  it('names one archive per pool name, and refuses a name that is a path', () => {
    assert.equal(
      certificateFile('/given', 'e2e-01'),
      join('/given', 'e2e-01.tgz')
    )
    for (const name of ['../e2e-01', 'a/b', '', '.hidden'])
      assert.throws(
        () => certificateFile('/given', name),
        /not a pool name for a certificate store/
      )
  })

  it('loads nothing for a name it keeps none for, and what it saved for one', async () => {
    const location = join(dir, 'certs')
    const store = certStore(location)
    assert.equal(await store.load('e2e-01'), undefined)
    assert.equal(
      await store.save('e2e-01', async file => {
        writeFileSync(file, 'packed')
        return { code: 0 }
      }),
      true
    )
    const kept = await store.load('e2e-01')
    assert.equal(kept, join(location, 'e2e-01.tgz'))
    assert.equal(readFileSync(kept, 'utf8'), 'packed')
    assert.equal(statSync(kept).mode & 0o777, 0o600)
    assert.equal(statSync(location).mode & 0o777, 0o700)
  })

  it('keeps nothing when the write fails, and leaves the store at mode 0700', async () => {
    const location = join(dir, 'certs')
    const store = certStore(location)
    assert.equal(await store.save('e2e-02', async () => ({ code: 1 })), false)
    assert.equal(await store.save('e2e-02', async () => undefined), false)
    assert.equal(existsSync(join(location, 'e2e-02.tgz')), false)
    assert.equal(statSync(location).mode & 0o777, 0o700)
  })
})
