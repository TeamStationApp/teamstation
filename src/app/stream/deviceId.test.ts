import { expect } from 'chai'
import { describe, it } from 'mocha'

import { SecureRandomUnavailable, secureUuid } from '../../common/secureRandom'
import {
  refusingSource,
  uuidAfter,
  withSecureSource
} from '../../test/secureSource'
import type { PreferenceStorage } from '../scoring/scoringPreferenceStore'
import { DEVICE_ID_KEY, deviceIdStore } from './deviceId'

function memory(initial: Record<string, string> = {}): PreferenceStorage & {
  values: Record<string, string>
  writes: number
} {
  const values = { ...initial }
  const store = {
    values,
    writes: 0,
    getItem: async (key: string) => values[key] ?? null,
    setItem: async (key: string, value: string) => {
      store.writes += 1
      values[key] = value
    }
  }
  return store
}

describe('this install’s device id', function () {
  it('is made once, kept, and the same on every later call', async function () {
    const storage = memory()
    let made = 0
    const id = deviceIdStore(storage, () => {
      made += 1
      return secureUuid()
    })
    const [first, second] = await Promise.all([id(), id()])
    expect(first).match(uuidAfter(''))
    expect(second).equals(first)
    expect(await id()).equals(first)
    expect(made).equals(1)
    expect(storage.writes).equals(1)
    expect(storage.values[DEVICE_ID_KEY]).equals(first)
  })

  it('is read back after a relaunch rather than made again', async function () {
    // The form an earlier version stored, which any UUID is.
    const kept = '00000000-0000-4000-8000-000000000001'
    const storage = memory({ [DEVICE_ID_KEY]: kept })
    const relaunched = deviceIdStore(storage, () => {
      throw new Error('made a new id')
    })
    expect(await relaunched()).equals(kept)
    expect(storage.writes).equals(0)
  })

  it('replaces a value that is not an id, and survives storage that refuses', async function () {
    const storage = memory({ [DEVICE_ID_KEY]: 'not an id' })
    const replaced = await deviceIdStore(storage)()
    expect(replaced).match(uuidAfter(''))
    expect(storage.values[DEVICE_ID_KEY]).equals(replaced)
    const broken: PreferenceStorage = {
      getItem: async () => {
        throw new Error('locked')
      },
      setItem: async () => {
        throw new Error('full')
      }
    }
    const id = deviceIdStore(
      broken,
      () => '00000000-0000-4000-8000-000000000002'
    )
    expect(await id()).equals('00000000-0000-4000-8000-000000000002')
    expect(await id()).equals('00000000-0000-4000-8000-000000000002')
  })

  it('keeps the stored id when a read fails once, and never writes over it', async function () {
    const kept = '00000000-0000-4000-8000-000000000001'
    const storage = memory({ [DEVICE_ID_KEY]: kept })
    let reads = 0
    const flaky: PreferenceStorage = {
      getItem: async key => {
        reads += 1
        if (reads === 1) throw new Error('busy')
        return await storage.getItem(key)
      },
      setItem: storage.setItem
    }
    expect(await deviceIdStore(flaky)()).equals(kept)
    expect(storage.writes).equals(0)

    // Unreadable every time: an id for this run, and the stored one left for
    // the next launch to read.
    const unreadable: PreferenceStorage = {
      getItem: async () => {
        throw new Error('locked')
      },
      setItem: storage.setItem
    }
    const id = deviceIdStore(
      unreadable,
      () => '00000000-0000-4000-8000-000000000003'
    )
    expect(await id()).equals('00000000-0000-4000-8000-000000000003')
    expect(storage.writes).equals(0)
    expect(storage.values[DEVICE_ID_KEY]).equals(kept)
  })

  it('fails the ask without a secure source, keeping nothing, and makes one at the next', async function () {
    const storage = memory()
    const id = deviceIdStore(storage)
    await withSecureSource(refusingSource, async () => {
      const asks = await Promise.allSettled([id(), id()])
      for (const ask of asks) {
        expect(ask.status).equals('rejected')
        expect((ask as PromiseRejectedResult).reason).instanceOf(
          SecureRandomUnavailable
        )
      }
    })
    expect(storage.values).deep.equals({})
    const [first, second] = await Promise.all([id(), id()])
    expect(first).match(uuidAfter(''))
    expect(second).equals(first)
    expect(storage.values[DEVICE_ID_KEY]).equals(first)
    expect(storage.writes).equals(1)
  })
})
