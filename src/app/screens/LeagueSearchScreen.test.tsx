import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { Platform } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import type { CrossSchedule } from '../../common/divisionScheduling'
import type { SearchGroupResult } from '../../common/search/types'
import { copyOf, seenDuring } from '../../test/fadingCopy'
import { FakeSearchServer } from '../../test/fakeSearchSocket'
import { propsAbove, propsOf } from '../../test/fiberProps'
import {
  fill,
  find,
  mount,
  preferMotion,
  press,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import { eventually } from '../../test/testTime'
import { GroupSearchCard } from '../components/GroupSearchCard'
import { InPlaceFade } from '../components/InPlaceFade'
import { CarriedFade, MoveScope } from '../components/Moved'
import { MovedReveal } from '../components/MovedReveal'
import { Reveal, type RevealProps } from '../components/Reveal'
import {
  type SearchSocketFactory,
  SearchSocketFactoryContext
} from '../hooks/searchSocketFactory'
import { schedulerRun } from '../scheduling/schedulerRun'
import { GroupRelationshipRow } from './GroupRelationshipRow'
import { LeagueSearchScreen } from './LeagueSearchScreen'
import { SearchFieldDock } from './SearchFieldDock'

type Rowed = React.ComponentProps<typeof MovedReveal>

const FIELD = 'Search leagues you’re an admin of'
const league = (name: string, city = 'Demo City, OH'): SearchGroupResult => ({
  kind: 'league',
  id: `lea_${name.toLowerCase()}`,
  name,
  imageUrl: null,
  cityLine: null,
  associations: city,
  follow: null
})
const LEAGUES = [league('Westside'), league('Eastside'), league('Northside')]

let server: FakeSearchServer
let opened: string[] = []

function fake(
  run: CrossSchedule = { leagues: [], groups: [], countInBoth: true }
): { client: TeamStationClient; control: { fail: boolean } } {
  const control = { fail: false }
  const client = {
    baseUrl: 'https://demo.example/api/v1',
    token: 'token',
    scheduleSetup: async (leagueId: string) => {
      if (control.fail) throw new Error('down')
      return { leagueId, divisions: [], fields: [], crossSchedule: run }
    },
    seasons: async (leagueId: string) => ({
      seasons: [
        {
          id: 'szn_e',
          name: 'Spring',
          startsOn: '2027-03-01',
          endsOn: '2027-05-31',
          timezone: 'UTC',
          leagueId,
          divisions: []
        }
      ],
      more: false
    }),
    leagueBrief: async (id: string) => ({
      group: {
        name: LEAGUES.find(item => item.id === id)!.name,
        imageUrl: null,
        locality: null
      }
    }),
    saveCrossSchedule: async (_id: string, value: CrossSchedule) => value
  } as unknown as TeamStationClient
  return { client, control }
}

async function show(
  client: TeamStationClient,
  factory: SearchSocketFactory | undefined = server.factory
): Promise<void> {
  await mount(
    <SearchSocketFactoryContext.Provider value={factory}>
      <LeagueSearchScreen
        client={client}
        leagueId="lea_westside"
        runSeasonId="szn_w"
        onOpenLeague={id => {
          opened.push(id)
        }}
      />
    </SearchSocketFactoryContext.Provider>
  )
  await settle(30)
}

const input = (): HTMLInputElement =>
  document.querySelector<HTMLInputElement>(`input[aria-label="${FIELD}"]`)!
/** Presses a key in the field, and says whether the screen took it. */
async function key(name: string): Promise<boolean> {
  const event = new window.KeyboardEvent('keydown', {
    key: name,
    bubbles: true,
    cancelable: true
  })
  await act(async () => {
    input().dispatchEvent(event)
  })
  await settle(20)
  return event.defaultPrevented
}
/** Each card found: its league, and whether the keyboard is on it. */
const cards = (): unknown[] =>
  propsOf<React.ComponentProps<typeof GroupSearchCard>>(GroupSearchCard).map(
    ({ group, highlighted }) => [group.name, highlighted]
  )
const added = (): string[] =>
  propsOf<React.ComponentProps<typeof GroupRelationshipRow>>(
    GroupRelationshipRow
  ).map(({ group }) => group.name)
/** Whether the `Reveal` around these words is on show. */
const revealed = (words: string): boolean | undefined => {
  const node = [...document.querySelectorAll('[dir="auto"]')].find(
    item => item.textContent === words
  )
  if (node == null) return undefined
  return propsAbove<RevealProps>(node, Reveal)[0].shown
}

describe('the search for leagues to schedule with', () => {
  beforeEach(() => {
    opened = []
    // As the server: the leagues administered whose names hold the words.
    server = new FakeSearchServer(({ text: words }) => ({
      results: LEAGUES.filter(item =>
        item.name.toLowerCase().includes(words.toLowerCase())
      )
    }))
  })
  afterEach(unmount)

  it('asks only for leagues the person administers, and lists each but the schedule’s own in a card', async () => {
    await show(fake().client)
    expect(document.activeElement).equals(input())
    expect(server.frames).deep.equals([])
    expect(
      revealed('Type a league’s name. Only leagues you administer are listed.')
    ).equals(true)
    await fill(FIELD, 'side')
    await settle(30)
    expect(server.last).deep.include({
      text: 'side',
      mode: 'adminLeagues',
      location: null
    })
    expect(cards()).deep.equals([
      ['Eastside', true],
      ['Northside', false]
    ])
    expect(text()).includes('Demo City, OH')
    expect(
      revealed('Type a league’s name. Only leagues you administer are listed.')
    ).equals(undefined)
  })

  it('moves the highlight with the arrows, and adds with Enter, the cursor staying in the field', async () => {
    const { client } = fake()
    await show(client)
    // With nothing found, the field keeps its keys.
    expect(await key('ArrowDown')).equals(false)
    await fill(FIELD, 'side')
    await settle(30)
    await key('ArrowUp')
    expect(cards()[0]).deep.equals(['Eastside', true])
    expect(await key('ArrowDown')).equals(true)
    await key('ArrowDown')
    expect(cards()).deep.equals([
      ['Eastside', false],
      ['Northside', true]
    ])
    expect(await key('a')).equals(false)
    expect(await key('Enter')).equals(true)
    expect(added()).deep.equals(['Northside'])
    expect(document.activeElement).equals(input())
    expect(input().value).equals('side')
    // Its card says so, the word taking the other's place, and adds no more.
    expect(find('Northside, added')!.getAttribute('aria-disabled')).equals(
      'true'
    )
    expect(
      propsOf<{ id: string }>(InPlaceFade)
        .map(({ id }) => id)
        .filter(id => id.startsWith('add'))
    ).deep.equals(['add', 'added'])
    await key('Enter')
    expect(added()).deep.equals(['Northside'])
    // A tap adds too.
    input().blur()
    await press('Add Eastside')
    // The list as it was has faded out.
    await settle(300)
    expect(added()).deep.equals(['Northside', 'Eastside'])
    expect(document.activeElement).equals(input())
  })

  it('draws no league for a letter typed, and the two an arrow moves between', async () => {
    const back = preferMotion(false)
    try {
      server.answer = () => ({
        results: [...LEAGUES, league('Lakeside')]
      })
      await show(
        fake({
          leagues: [{ leagueId: 'lea_eastside', seasonId: 'szn_e' }],
          groups: [],
          countInBoth: true
        }).client
      )
      await fill(FIELD, 'side')
      await settle(300)
      const drawn = (): object[] => [
        ...propsOf<object>(GroupSearchCard),
        ...propsOf<object>(GroupRelationshipRow)
      ]
      const before = drawn()
      expect(before).length(4)
      /** Which of them were drawn since. */
      const again = (): number[] =>
        drawn().flatMap((props, index) =>
          props === before[index] ? [] : [index]
        )
      // The answer to it is still to come.
      server.answer = undefined
      await fill(FIELD, 'sid')
      expect(again()).deep.equals([])
      await key('ArrowDown')
      expect(again()).deep.equals([0, 1])
    } finally {
      back()
    }
  })

  it('adds nothing with Enter until what was typed last is answered', async () => {
    await show(fake().client)
    await fill(FIELD, 'east')
    await settle(30)
    expect(cards()).deep.equals([['Eastside', true]])
    // Typed over, the last answer's leagues stand until the next one comes.
    const { answer } = server
    server.answer = undefined
    await fill(FIELD, 'north')
    expect(cards()).deep.equals([['Eastside', true]])
    expect(await key('Enter')).equals(true)
    expect(added()).deep.equals([])
    server.answer = answer
    await fill(FIELD, 'norths')
    await settle(30)
    expect(cards()).deep.equals([['Northside', true]])
    await key('Enter')
    expect(added()).deep.equals(['Northside'])
  })

  it('lists a league with no season, which neither a tap nor the keyboard adds', async () => {
    const { client } = fake()
    server.answer = () => ({
      results: [
        { ...league('Lakeside'), hasSeason: false },
        { ...league('Eastside'), hasSeason: true },
        { ...league('Creekside'), hasSeason: false }
      ]
    })
    await show(client)
    await fill(FIELD, 'side')
    await settle(30)
    const lakeside = find('Lakeside, Needs a season first')!
    expect(lakeside.getAttribute('aria-disabled')).equals('true')
    expect(lakeside.textContent).includes('Demo City, OH')
    expect(lakeside.textContent).includes('Needs a season first')
    await act(async () => {
      lakeside.click()
    })
    expect(added()).deep.equals([])
    // The arrows pass it by.
    for (const arrow of ['ArrowUp', 'ArrowDown', 'ArrowDown']) {
      await key(arrow)
      expect(cards()).deep.equals([
        ['Lakeside', false],
        ['Eastside', true],
        ['Creekside', false]
      ])
    }
    server.answer = () => ({
      results: [{ ...league('Lakeside'), hasSeason: false }]
    })
    await fill(FIELD, 'lake')
    await settle(30)
    await key('ArrowDown')
    // Enter is the list's still, and adds nothing.
    expect(await key('Enter')).equals(true)
    expect(added()).deep.equals([])
  })

  it('opens an added league from its row, and Remove takes it out', async () => {
    const { client } = fake({
      leagues: [{ leagueId: 'lea_eastside', seasonId: 'szn_e' }],
      groups: [],
      countInBoth: true
    })
    await show(client)
    expect(added()).deep.equals(['Eastside'])
    await press('Open Eastside')
    expect(opened).deep.equals(['lea_eastside'])
    await press('Remove Eastside')
    expect(schedulerRun(client, 'lea_westside').leagues).deep.equals([])
    expect(revealed('Eastside')).equals(undefined)
  })

  it('says when nothing matches, when the only match is its own league, and what the server refused', async () => {
    await show(fake().client)
    await fill(FIELD, 'zzz')
    await settle(30)
    expect(revealed('No league you administer matches.')).equals(true)
    await fill(FIELD, 'west')
    await settle(30)
    expect(revealed('Already in this schedule.')).equals(true)
    server.answer = undefined
    await fill(FIELD, 'x')
    await act(async () => {
      server.refuse('internal', 'Search failed. Try again.')
    })
    await settle(20)
    expect(revealed('Search failed. Try again.')).equals(true)
  })

  it('says it needs a connection, or to sign in again', async () => {
    const { client } = fake()
    let refused = 0
    client.onSessionRefused = () => {
      refused++
    }
    await show(client)
    await act(async () => {
      server.disconnect()
    })
    await settle(20)
    expect(revealed('Search needs a connection.')).equals(true)
    await unmount()
    server = new FakeSearchServer()
    await show(client)
    await act(async () => {
      server.signOut()
    })
    await settle(20)
    expect(text()).includes('Your session has ended.')
    expect(refused).equals(1)
    await unmount()
    await mount(
      <LeagueSearchScreen
        client={client}
        leagueId="lea_westside"
        onOpenLeague={() => undefined}
      />
    )
    expect(revealed('Search needs a connection.')).equals(true)
  })

  it('adds nothing until the saved schedule is read, and reads it again on Retry', async () => {
    const { client, control } = fake()
    control.fail = true
    await show(client)
    expect(text()).includes('The leagues in this schedule could not load.')
    await fill(FIELD, 'east')
    await settle(30)
    await key('Enter')
    expect(find('Add Eastside')!.getAttribute('aria-disabled')).equals('true')
    expect(added()).deep.equals([])
    control.fail = false
    await press('Retry')
    await settle(30)
    await press('Add Eastside')
    expect(added()).deep.equals(['Eastside'])
  })

  it('moves the cards under one that gets taller or shorter, whose own height eases', async () => {
    const row = (name: string): Rowed =>
      propsAbove<Rowed>(
        document.querySelector(`[aria-label="Add ${name}"]`) ??
          document.querySelector(`[aria-label^="${name}, "]`)!,
        MovedReveal
      )[0]
    const arrangement = (): string =>
      propsOf<React.ComponentProps<typeof MoveScope>>(MoveScope)[0].arrangement
    await show(fake().client)
    await fill(FIELD, 'side')
    await settle(30)
    expect([row('Eastside').resizes, row('Eastside').size]).deep.equals([
      true,
      'Demo City, OH'
    ])
    const north = row('Northside').size
    let before = arrangement()
    const answers = async (east: SearchGroupResult): Promise<void> => {
      server.answer = () => ({ results: [east, LEAGUES[2]] })
      await fill(FIELD, `${input().value}x`)
      await settle(30)
      expect(arrangement()).not.equals(before)
      before = arrangement()
      expect(row('Northside').size).equals(north)
    }
    await answers(league('Eastside', 'Demo City, OH\nDemo Association'))
    expect(row('Eastside').size).equals('Demo City, OH\nDemo Association')
    await answers({ ...LEAGUES[1], hasSeason: false })
    expect(row('Eastside').size).matches(/^Demo City, OH\nNeeds /)
  })

  for (const phone of ['ios', 'android', 'web'] as const)
    it(`on ${phone}, fades a card that gets taller into its new size`, async () => {
      const os = Platform.OS
      const undo = preferMotion(false)
      try {
        await show(fake().client)
        await fill(FIELD, 'north')
        await settle(30)
        await press('Add Northside')
        await fill(FIELD, 'east')
        await eventually(
          'Eastside alone found',
          async () => {
            await settle(20)
            return cards().map(card => (card as unknown[])[0])
          },
          names => names.join() === 'Eastside'
        )
        Platform.OS = phone
        // On a card found: the league added says its city too.
        const place = (city: string): HTMLElement | undefined =>
          [
            ...document.querySelectorAll<HTMLElement>(
              '[data-testid="group-search-card"] [dir="auto"]'
            )
          ].find(item => item.textContent === city)
        const longer = 'Demo City by the Long River, OH'
        server.answer = () => ({ results: [league('Eastside', longer)] })
        // Both copies on the page at once.
        const seen = await seenDuring(
          async () => {
            await fill(FIELD, 'easts')
            await eventually(
              'the old card gone',
              async () => {
                await settle(20)
                return place(longer) != null && place('Demo City, OH') == null
              },
              gone => gone
            )
          },
          () => {
            const [old, now] = [place('Demo City, OH'), place(longer)]
            if (old == null || now == null) return undefined
            return {
              leaves: copyOf(old).leaving,
              stays: !copyOf(now).leaving
            }
          }
        )
        expect(seen.find(at => at != null)).deep.equals({
          leaves: true,
          stays: true
        })
        // By the frames drawn on a phone, whatever holds it as it starts.
        expect(
          propsAbove<RevealProps>(place(longer)!, MovedReveal)[0].paced
        ).equals(phone !== 'web')
      } finally {
        Platform.OS = os
        undo()
      }
    })

  it('carries Add with its card', async () => {
    await show(fake().client)
    await fill(FIELD, 'side')
    await settle(30)
    const words = (): string[] =>
      // The heading over the leagues added counts them in one too.
      propsOf<React.ComponentProps<typeof CarriedFade>>(CarriedFade)
        .map(({ id }) => id)
        .filter(id => id.startsWith('add'))
    expect(words()).deep.equals(['add', 'add'])
    await press('Add Eastside')
    expect(words()).deep.equals(['added', 'add'])
  })

  it('docks its field on a phone, with no highlight and no cursor until it is tapped', async () => {
    const was = Platform.OS
    try {
      Platform.OS = 'ios'
      await show(fake().client)
      expect(propsOf(SearchFieldDock)).length(1)
      expect(document.activeElement).not.equals(input())
      await fill(FIELD, 'side')
      await settle(30)
      expect(cards()).deep.equals([
        ['Eastside', undefined],
        ['Northside', undefined]
      ])
      expect(await key('Enter')).equals(false)
      expect(added()).deep.equals([])
    } finally {
      await unmount()
      Platform.OS = was
    }
  })
})
