import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { useEffect } from 'react'
import { Text } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import { copyOf } from '../../test/fadingCopy'
import { mount, press, settle, text, unmount } from '../../test/gameFormDom'
import { readSchedulerRun } from '../scheduling/schedulerRun'
import { SeasonGate } from './NeedsSeason'

const SPINNER = '[aria-label="Loading the Auto-Scheduler"]'

describe('a screen of the Auto-Scheduler opened by its address', () => {
  afterEach(unmount)

  /** Asks how many seasons the league has, and counts the asking. */
  function fake(seasons: () => Promise<unknown[]>): {
    client: TeamStationClient
    asked: () => number
  } {
    let asked = 0
    const client = {
      seasons: async () => {
        asked++
        return { seasons: await seasons(), more: false }
      },
      scheduleSetup: async (leagueId: string) => ({
        leagueId,
        divisions: [],
        fields: []
      })
    } as unknown as TeamStationClient
    return { client, asked: () => asked }
  }
  let backs = 0
  const show = async (client: TeamStationClient): Promise<void> => {
    backs = 0
    await mount(
      <SeasonGate
        client={client}
        leagueId="lea_a"
        onBack={() => {
          backs++
        }}
      >
        <Text>The screen</Text>
      </SeasonGate>
    )
    await settle(20)
  }

  it('says a league with no season needs one, with Back, in place of the screen', async () => {
    await show(fake(async () => []).client)
    expect(text()).includes('This league needs a season first.')
    expect(text()).not.includes('The screen')
    await press('Back')
    expect(backs).equals(1)
  })

  it('waits for the answer, then opens for a league with one, or when nobody can say', async () => {
    let answer: (seasons: unknown[]) => void = () => undefined
    await show(
      fake(
        async () =>
          await new Promise(resolve => {
            answer = resolve
          })
      ).client
    )
    expect(text()).not.includes('The screen')
    answer([{}])
    await settle(20)
    expect(text()).includes('The screen')
    await unmount()
    await show(
      fake(async () => {
        throw new Error('down')
      }).client
    )
    expect(text()).includes('The screen')
  })

  it('fades the spinner out as the note, or the screen, fades in, mounted once', async () => {
    for (const found of [[], [{}]]) {
      let answer: (seasons: unknown[]) => void = () => undefined
      const { client, asked } = fake(
        async () =>
          await new Promise(resolve => {
            answer = resolve
          })
      )
      let mounts = 0
      const Counted = (): React.ReactElement => {
        useEffect(() => {
          mounts++
        }, [])
        return <Text testID="opened">The screen</Text>
      }
      await mount(
        <SeasonGate client={client} leagueId="lea_a" onBack={() => undefined}>
          <Counted />
        </SeasonGate>
      )
      const spinner = document.querySelector<HTMLElement>(SPINNER)!
      expect(copyOf(spinner).opacity).equals(1)
      answer(found)
      await settle(20)
      expect(copyOf(spinner).leaving).equals(true)
      const arrived = document.querySelector<HTMLElement>(
        found.length === 0 ? '[role="alert"]' : '[data-testid="opened"]'
      )!
      expect(copyOf(arrived).leaving).equals(false)
      expect(copyOf(arrived).opacity).lessThan(1)
      await settle(400)
      expect(document.querySelector(SPINNER)).equals(null)
      expect(copyOf(arrived).opacity).equals(1)
      expect(mounts).equals(found.length)
      expect(asked()).equals(1)
      await unmount()
    }
  })

  it('stands at once, asking nothing, over an Auto-Scheduler that is open', async () => {
    const { client, asked } = fake(async () => [])
    await readSchedulerRun(client, 'lea_a', 'szn_a')
    await show(client)
    expect(text()).includes('The screen')
    expect(asked()).equals(0)
  })
})
