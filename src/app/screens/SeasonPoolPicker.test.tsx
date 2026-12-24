import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'

import type { TeamStationClient } from '../../common/api'
import {
  asSeasonPlayerPage,
  type SeasonPlayer,
  type SeasonPlayerChoice,
  type SeasonPlayerPage
} from '../../common/seasons'
import {
  buttons,
  find,
  mount,
  press,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import { SeasonPoolPicker } from './SeasonPoolPicker'

const player = (name: string, team?: string): SeasonPlayer => ({
  userId: `usr_${name.replace(/\W/g, '')}`,
  name,
  avatarUrl: null,
  teams:
    team == null ? [] : [{ id: 'tem_demo', name: team, division: 'Majors' }],
  added: team == null
})
const aaron = player('Hank Aaron')
const banks = player('Ernie Banks', 'Demo Hawks')
const betts = player('Mookie Betts')

describe('adding players from a season', function () {
  let offered: SeasonPlayer[]
  let pageSize: number
  let fails: Error | undefined
  let asks: unknown[]
  let added: SeasonPlayerChoice[]
  let refuse: Error | undefined
  let hold: Promise<void> | undefined
  let left: number
  const client = {
    seasonPlayers: async (
      id: string,
      ask: { cursor?: string; limit?: number }
    ): Promise<SeasonPlayerPage> => {
      asks.push([id, ask])
      if (fails != null) throw fails
      const from = Number(ask.cursor ?? 0)
      const to = from + pageSize
      return asSeasonPlayerPage({
        items: offered.slice(from, to),
        nextCursor: to < offered.length ? String(to) : null,
        prevCursor: null,
        anchorId: null,
        counts: null,
        ...(from === 0 ? { total: offered.length } : {})
      })
    }
  } as unknown as TeamStationClient
  const show = async (): Promise<void> => {
    await mount(
      <SeasonPoolPicker
        client={client}
        seasonId="szn_spring"
        offer={{ forAssessment: 'sat' }}
        onAdd={async choice => {
          added.push(choice)
          await hold
          if (refuse != null) throw refuse
        }}
        onBack={() => {
          left++
        }}
      />
    )
    await settle(300)
  }
  /** The switch labelled `label`, on or off. */
  const on = (label: string): boolean =>
    document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!
      .checked
  const flip = async (label: string): Promise<void> => {
    await act(async () => {
      document
        .querySelector<HTMLElement>(`input[aria-label="${label}"]`)!
        .click()
    })
    await settle(300)
  }

  /** Presses the Add that reads `label`: the live face, over the idle one. */
  const pressAdd = async (label: string): Promise<void> => {
    const live = buttons().findLast(node => node.textContent === label)
    expect(live, label).not.equals(undefined)
    await act(async () => {
      live!.click()
    })
    await settle(0)
  }

  beforeEach(() => {
    offered = [aaron, banks, betts]
    pageSize = 100
    fails = refuse = hold = undefined
    asks = []
    added = []
    left = 0
  })
  afterEach(unmount)

  it('lists whom the assessment may add, and adds those turned on', async function () {
    await show()
    expect(asks).deep.equals([
      ['szn_spring', { forAssessment: 'sat', cursor: undefined, limit: 100 }]
    ])
    expect(find('Hank Aaron, Not on a team')).not.equals(undefined)
    expect(find('Ernie Banks, Demo Hawks · Majors')).not.equals(undefined)
    // Nothing is chosen: Add does nothing.
    await pressAdd('Add')
    expect(added).deep.equals([])
    await flip('Add Hank Aaron')
    // The row flips its switch as the switch itself does.
    await press('Mookie Betts, Not on a team')
    await settle(300)
    expect([on('Add Hank Aaron'), on('Add Ernie Banks')]).deep.equals([
      true,
      false
    ])
    await pressAdd('Add 2')
    expect(added).deep.equals([{ playerIds: [aaron.userId, betts.userId] }])
    expect(left).equals(1)
  })

  it('turns everybody on, those not loaded too, and leaves out one turned off', async function () {
    pageSize = 2
    offered = [
      ...offered,
      ...Array.from({ length: 1200 }, (_, i) => player(`Player${i} Demo`))
    ]
    await show()
    expect(find('Everybody, 1,203 players')).not.equals(undefined)
    await flip('Add everybody')
    expect(on('Add Ernie Banks')).equals(true)
    expect(find('Add 1,203')).not.equals(undefined)
    await flip('Add Ernie Banks')
    expect(on('Add everybody')).equals(false)
    await pressAdd('Add 1,202')
    expect(added).deep.equals([{ all: true, exceptIds: [banks.userId] }])
  })

  it('takes everybody off again', async function () {
    await show()
    await flip('Add everybody')
    await flip('Add everybody')
    expect(on('Add Hank Aaron')).equals(false)
    expect(find('Add')).not.equals(undefined)
  })

  it('keeps every switch when an add fails, says why, and reads the offer again', async function () {
    refuse = new Error('A player you chose is no longer in this season')
    await show()
    await flip('Add Hank Aaron')
    await flip('Add Mookie Betts')
    offered = [aaron, banks]
    await pressAdd('Add 2')
    await settle(400)
    expect(text()).includes('A player you chose is no longer in this season')
    expect(left).equals(0)
    expect(on('Add Hank Aaron')).equals(true)
    // The one who left is offered no more, so no longer counted.
    refuse = undefined
    await pressAdd('Add 1')
    expect(added.at(-1)).deep.equals({ playerIds: [aaron.userId] })
    expect(left).equals(1)
  })

  it('lets go of the first player listed too, once they have left the season', async function () {
    refuse = new Error('A player you chose is no longer in this season')
    await show()
    await flip('Add Hank Aaron')
    await flip('Add Mookie Betts')
    offered = [banks, betts]
    await pressAdd('Add 2')
    await settle(400)
    expect(text()).not.includes('Hank Aaron')
    refuse = undefined
    await pressAdd('Add 1')
    expect(added.at(-1)).deep.equals({ playerIds: [betts.userId] })
  })

  it('adds once however often it is pressed, and Cancel adds nobody', async function () {
    let release = (): void => undefined
    hold = new Promise(resolve => {
      release = resolve
    })
    await show()
    await flip('Add Hank Aaron')
    await pressAdd('Add 1')
    await flip('Add Ernie Banks')
    expect(on('Add Ernie Banks')).equals(false)
    expect(added).length(1)
    await act(async () => {
      release()
    })
    await settle()
    expect(left).equals(1)
    await unmount()
    await show()
    await press('Cancel')
    expect(left).equals(2)
    expect(added).length(1)
  })

  it('says when there is nobody to add, and when they could not load, and retries', async function () {
    offered = []
    await show()
    expect(text()).includes(
      'Everybody in the season who can be added has been.'
    )
    await unmount()
    offered = [aaron]
    fails = new Error('socket hang up')
    await show()
    expect(text()).includes('socket hang up')
    fails = undefined
    await press('Retry')
    await settle(300)
    expect(text()).includes('Hank Aaron')
  })

  it('keeps its head as it is at every count', async function () {
    await show()
    const head = document.querySelector('[data-testid="pool-picker-head"]')!
    const [title, , add] = [...head.children]
    const widths = (): string[] => [
      getComputedStyle(title).flexBasis,
      getComputedStyle(add).minWidth
    ]
    const before = widths()
    // The title has the whole line, whatever Add under it reads.
    expect(title.textContent).match(/^Add players from/)
    expect(before[0]).equals('100%')
    expect(parseFloat(before[1])).greaterThan(0)
    await flip('Add everybody')
    expect(add.textContent).includes('Add 3')
    expect(widths()).deep.equals(before)
  })
})
