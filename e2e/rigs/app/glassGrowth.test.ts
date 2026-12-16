import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  atTop,
  expectedPaneBottom,
  type GlassFrame,
  grownOf,
  pinAtOf,
  readHierarchy
} from './glassGrowth'

describe('glassGrowth', () => {
  it('reads a pinned band that did not move as not yet the top', () => {
    const pinned = { headerBottom: 100, bandTop: 100 }
    expect(atTop(pinned, pinned)).equals(false)
  })

  it('reads a band below the header that stopped moving as the top', () => {
    const rest = { headerBottom: 100, bandTop: 160 }
    expect(atTop(rest, rest)).equals(true)
    expect(atTop({ headerBottom: 100, bandTop: 120 }, rest)).equals(false)
  })

  it('grows the pane over the travel the band has to its pin', () => {
    const at = (bandTop: number): GlassFrame => ({
      headerBottom: 100,
      bandTop,
      bandBottom: bandTop + 40,
      paneTop: 0,
      paneBottom: 0
    })
    const pinAt = pinAtOf(at(200))
    expect(pinAt).equals(100)
    expect(expectedPaneBottom(at(200), pinAt)).equals(100)
    expect(expectedPaneBottom(at(120), pinAt)).equals(120)
    expect(expectedPaneBottom(at(100), pinAt)).equals(140)
    expect(grownOf({ ...at(100), paneBottom: 140 })).equals(1)
  })

  it('reads the hierarchy again when a read fails, up to its limit', async () => {
    let calls = 0
    const flaky = {
      hierarchy: async (): Promise<unknown> => {
        calls++
        if (calls < 3) throw new Error('source timed out')
        return { id: 'root' }
      }
    }
    expect(await readHierarchy(flaky)).deep.equals({ id: 'root' })
    expect(calls).equals(3)
    calls = 0
    const dead = {
      hierarchy: async (): Promise<unknown> => {
        calls++
        throw new Error('gone')
      }
    }
    let failed = ''
    await readHierarchy(dead, 2).catch((error: unknown) => {
      failed = (error as Error).message
    })
    expect(failed).equals('gone')
    expect(calls).equals(2)
  })
})
