import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'

import { deviceStorage } from '../platform/deviceStorage'
import {
  clearHomeListExpanded,
  HOME_LIST_EXPANDED_KEY,
  readHomeListExpanded,
  writeHomeListExpanded
} from './homeListExpanded'

const collapsed = {
  teams: false,
  seasonList: false,
  divisions: false,
  leagues: false
}

describe('home list expanded', function () {
  afterEach(async () => {
    window.localStorage.removeItem(HOME_LIST_EXPANDED_KEY)
  })

  it('keeps a write for the next read, and clear removes it', async () => {
    expect(await readHomeListExpanded()).deep.equals(collapsed)
    await writeHomeListExpanded({
      teams: true,
      seasonList: true,
      divisions: false,
      leagues: true
    })
    expect(await readHomeListExpanded()).deep.equals({
      teams: true,
      seasonList: true,
      divisions: false,
      leagues: true
    })
    await clearHomeListExpanded()
    expect(window.localStorage.getItem(HOME_LIST_EXPANDED_KEY)).equals(null)
    expect(await readHomeListExpanded()).deep.equals(collapsed)
  })

  it('reads the Divisions flag a 1.x app stored under its old name, never as Seasons', async () => {
    window.localStorage.setItem(
      HOME_LIST_EXPANDED_KEY,
      '{"teams":false,"seasons":true,"leagues":true}'
    )
    expect(await readHomeListExpanded()).deep.equals({
      teams: false,
      seasonList: false,
      divisions: true,
      leagues: true
    })
    await writeHomeListExpanded(await readHomeListExpanded())
    expect(
      JSON.parse(window.localStorage.getItem(HOME_LIST_EXPANDED_KEY) ?? '{}')
    ).deep.equals({
      teams: false,
      seasonList: false,
      divisions: true,
      leagues: true
    })
  })

  it('keeps the Seasons flag apart from the Divisions one', async () => {
    window.localStorage.setItem(
      HOME_LIST_EXPANDED_KEY,
      '{"seasonList":true,"divisions":false}'
    )
    expect(await readHomeListExpanded()).deep.equals({
      ...collapsed,
      seasonList: true
    })
    window.localStorage.setItem(HOME_LIST_EXPANDED_KEY, '{"seasonList":"yes"}')
    expect(await readHomeListExpanded()).deep.equals(collapsed)
  })

  it('reads missing and unreadable storage as collapsed', async () => {
    expect(await readHomeListExpanded()).deep.equals(collapsed)
    for (const raw of ['{', 'null', '[]', 'true']) {
      window.localStorage.setItem(HOME_LIST_EXPANDED_KEY, raw)
      expect(await readHomeListExpanded(), raw).deep.equals(collapsed)
    }
    window.localStorage.setItem(
      HOME_LIST_EXPANDED_KEY,
      '{"teams":"yes","divisions":true}'
    )
    expect(await readHomeListExpanded()).deep.equals({
      ...collapsed,
      divisions: true
    })
  })

  it('stays collapsed when storage refuses', async () => {
    const getItem = deviceStorage.getItem
    const setItem = deviceStorage.setItem
    const removeItem = deviceStorage.removeItem
    deviceStorage.getItem = async () => {
      throw new Error('private')
    }
    deviceStorage.setItem = async () => {
      throw new Error('quota')
    }
    deviceStorage.removeItem = async () => {
      throw new Error('quota')
    }
    try {
      expect(await readHomeListExpanded()).deep.equals(collapsed)
      await writeHomeListExpanded({
        teams: true,
        seasonList: true,
        divisions: true,
        leagues: true
      })
      await clearHomeListExpanded()
      expect(window.localStorage.getItem(HOME_LIST_EXPANDED_KEY)).equals(null)
    } finally {
      deviceStorage.getItem = getItem
      deviceStorage.setItem = setItem
      deviceStorage.removeItem = removeItem
    }
  })
})
