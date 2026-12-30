import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { Platform } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import type { VenueSummary } from '../../common/venues'
import { CoverableScene, coverAndReveal } from '../../test/coverableScene'
import { copyOf } from '../../test/fadingCopy'
import { propsAbove, propsOf } from '../../test/fiberProps'
import {
  fill,
  find,
  mount,
  press,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import { movedViews, movingEverything, standStill } from '../../test/movedViews'
import { InPlaceFade } from '../components/InPlaceFade'
import { NameLine } from '../components/NameLine'
import { Reveal, type RevealProps } from '../components/Reveal'
import { Screen } from '../components/Screen'
import { SearchField } from '../components/SearchField'
import { openSchedulerRun, schedulerRun } from '../scheduling/schedulerRun'
import { tsBallpark } from '../theme/tsBallpark'
import { FieldManagerScreen, getStyles, VenueCard } from './FieldManagerScreen'
import { SearchFieldClearance, SearchFieldDock } from './SearchFieldDock'

const OWN: VenueSummary = {
  id: 'ven_demo',
  placeId: 'example-park',
  name: 'Example Park',
  address: '1 Example Way',
  owners: [{ claimId: 'vcl_a', leagueId: 'lea_a', name: 'Demo League A' }],
  pendingClaim: false,
  claimed: true,
  group: 'yours',
  league: false,
  distanceKm: null
}

describe('the Field Manager', () => {
  afterEach(unmount)

  it('lists and searches while the location prompt is unanswered, then sorts by distance once it is', async () => {
    const asked: Array<{ query?: string; near?: unknown }> = []
    let answer: (position: {
      latitude: number
      longitude: number
    }) => void = () => undefined
    const client = {
      venues: async (options: { query?: string; near?: unknown }) => {
        asked.push(options)
        return [OWN]
      }
    } as unknown as TeamStationClient
    const pending = new Promise<{ latitude: number; longitude: number }>(
      resolve => {
        answer = resolve
      }
    )
    const locate = async (): Promise<{ latitude: number; longitude: number }> =>
      await pending
    await mount(
      <FieldManagerScreen
        client={client}
        onOpenVenue={() => undefined}
        onOpenPlace={() => undefined}
        locate={locate}
      />
    )
    await settle(50)
    expect(text()).includes('Example Park')
    expect(asked).deep.equals([{ query: '', near: undefined }])
    await fill('Search venues', 'Park')
    await settle(600)
    expect(asked.at(-1)).deep.equals({ query: 'Park', near: undefined })
    await act(async () => {
      answer({ latitude: 40, longitude: -75 })
      await pending
    })
    await settle(600)
    expect(asked.at(-1)).deep.equals({
      query: 'Park',
      near: { latitude: 40, longitude: -75 }
    })
  })

  it('reads the list again on coming back from a venue', async () => {
    const asked: Array<{ query?: string }> = []
    const client = {
      venues: async (options: { query?: string }) => {
        asked.push(options)
        return [OWN]
      }
    } as unknown as TeamStationClient
    await mount(
      <CoverableScene>
        <FieldManagerScreen
          client={client}
          locate={async () => null}
          onOpenVenue={() => undefined}
          onOpenPlace={() => undefined}
        />
      </CoverableScene>
    )
    await settle(20)
    const reads = asked.length
    expect(reads).greaterThan(0)
    await coverAndReveal()
    await settle(20)
    expect(asked.length).equals(reads + 1)
  })

  it('lists every place a search finds, after the person’s own venues', async () => {
    const parks = Array.from({ length: 13 }, (_, index): VenueSummary => ({
      id: null,
      placeId: `park-${index}`,
      name: `Demo Park ${index + 1}`,
      address: `${index + 1} Park Row, Demo City`,
      owners: [],
      pendingClaim: false,
      claimed: false,
      group: 'unclaimed',
      league: false,
      distanceKm: null
    }))
    const client = {
      venues: async ({ query }: { query?: string }) =>
        query === '' ? [OWN] : [OWN, ...parks]
    } as unknown as TeamStationClient
    await mount(
      <FieldManagerScreen
        client={client}
        onOpenVenue={() => undefined}
        onOpenPlace={() => undefined}
        locate={async () => await Promise.reject(new Error('denied'))}
      />
    )
    await settle(50)
    await fill('Search venues', 'Park')
    await settle(600)
    expect(text()).includes('Unclaimed venues')
    for (const park of parks)
      expect(find(`Open ${park.name}`), park.name).not.equals(undefined)
    expect(text().indexOf('Example Park')).lessThan(
      text().indexOf('Demo Park 1')
    )
  })
})

describe('one league’s Field Manager', () => {
  afterEach(unmount)

  const EAST = 'lea_east'
  const venue = (
    id: string,
    name: string,
    changes: Partial<VenueSummary>
  ): VenueSummary => ({ ...OWN, id, name, owners: [], ...changes })
  const EASTFIELD = venue('ven_east', 'East Park', {
    group: 'claimed',
    league: true
  })
  const LISTED = [
    EASTFIELD,
    // The person's other league's, claimed all the same.
    venue('ven_west', 'West Park', { group: 'yours' }),
    venue('ven_free', 'Free Park', { group: 'unclaimed', claimed: false })
  ]
  function fake(): {
    client: TeamStationClient
    asked: unknown[]
    control: { fail: boolean }
  } {
    const asked: unknown[] = []
    const control = { fail: false }
    const client = {
      leagueBrief: async () => ({ group: { name: 'Eastside' } }),
      venues: async (options: { query?: string }) => {
        asked.push(options)
        if (control.fail) throw new Error('down')
        return options.query === ''
          ? [EASTFIELD]
          : options.query === 'zzz'
            ? []
            : LISTED
      },
      // The run it was opened from.
      scheduleSetup: async (leagueId: string) => ({
        leagueId,
        divisions: [],
        fields: [],
        crossSchedule: {
          leagues: [{ leagueId: EAST, seasonId: 'szn_e' }],
          groups: [],
          countInBoth: true
        }
      })
    } as unknown as TeamStationClient
    return { client, asked, control }
  }
  const show = async (
    client: TeamStationClient,
    opened: string[] = [],
    runLeagueId: string | undefined = undefined
  ): Promise<void> => {
    await mount(
      <FieldManagerScreen
        client={client}
        leagueId={EAST}
        runLeagueId={runLeagueId}
        locate={async () => null}
        onOpenVenue={id => {
          opened.push(id)
        }}
        onOpenPlace={() => undefined}
      />
    )
    await settle(50)
  }
  /** Whether the words' own `Reveal` is on show; none when not drawn. */
  const revealed = (words: string): boolean | undefined => {
    const node = [...document.querySelectorAll('[dir="auto"]')].find(
      item => item.textContent === words
    )
    return node == null
      ? undefined
      : propsAbove<RevealProps>(node, Reveal)[0].shown
  }
  /**
   * The "none" note's `Reveal`: the one that comes and goes, and eases a
   * change of its height.
   */
  const note = (): RevealProps | undefined =>
    propsOf<RevealProps>(Reveal).find(
      ({ resizes, shown }) => resizes === true && shown != null
    )

  it('names the league, and lists its venues alone until a search', async () => {
    const { client, asked } = fake()
    await show(client)
    for (const options of asked)
      expect(options).deep.equals({
        query: '',
        near: undefined,
        leagueIds: [EAST]
      })
    expect(asked).not.length(0)
    expect(text()).includes('Eastside venues')
    expect(text()).includes('East Park')
    expect(text()).not.includes('Allow location access')
    expect(revealed('Claimed venues')).equals(undefined)
    await fill('Search venues', 'Park')
    await settle(600)
    for (const title of [
      'Eastside venues',
      'Claimed venues',
      'Unclaimed venues'
    ])
      expect(revealed(title), title).equals(true)
    const words = text()
    const order = [
      'Eastside venues',
      'East Park',
      'Claimed venues',
      'West Park',
      'Unclaimed venues',
      'Free Park'
    ].map(word => words.indexOf(word))
    expect(order).deep.equals([...order].sort((a, b) => a - b))
    // Cleared, the others go at once, before the next answer.
    await fill('Search venues', '')
    for (const gone of [
      'Claimed venues',
      'West Park',
      'Unclaimed venues',
      'Free Park'
    ])
      expect(revealed(gone), gone).equals(undefined)
    expect(revealed('East Park')).equals(true)
  })

  it('asks once, half a second after typing stops, and at once when the search is cleared', async () => {
    const { client, asked } = fake()
    await show(client)
    const opened = asked.length
    const queries = (): unknown[] =>
      (asked.slice(opened) as Array<{ query?: string }>).map(
        ({ query }) => query
      )
    for (const typed of ['P', 'Pa', 'Park']) {
      await fill('Search venues', typed)
      await settle(100)
    }
    await settle(200)
    expect(asked.length).equals(opened)
    await settle(400)
    expect(queries()).deep.equals(['Park'])
    await fill('Search venues', '')
    await settle(50)
    expect(queries()).deep.equals(['Park', ''])
  })

  for (const platform of ['web', 'ios', 'android'] as const)
    it(`has its search ${platform === 'web' ? 'at the top' : 'floating at the bottom, the last row clear of it,'} on ${platform}`, async () => {
      const os = Object.getOwnPropertyDescriptor(Platform, 'OS')!
      Object.defineProperty(Platform, 'OS', { ...os, value: platform })
      try {
        await show(fake().client)
        const top = platform === 'web'
        const fields =
          propsOf<React.ComponentProps<typeof SearchField>>(SearchField)
        expect(
          fields.map(({ placeholder, testID }) => [placeholder, testID])
        ).deep.equals([['Search venues', 'Field Manager search field']])
        const field = document.querySelector('[aria-label="Search venues"]')!
        expect(propsAbove(field, SearchFieldDock)).length(top ? 0 : 1)
        expect(propsAbove(field, Screen)).length(top ? 1 : 0)
        expect(propsOf(SearchFieldClearance)).length(top ? 0 : 1)
        const last = document.querySelector('[aria-label="Open East Park"]')!
        const clearance = document.querySelector(
          '[data-testid="search-field-clearance"]'
        )
        if (top) expect(clearance).equals(null)
        else
          expect(
            last.compareDocumentPosition(clearance!) &
              Node.DOCUMENT_POSITION_FOLLOWING
          ).not.equals(0)
        // A drag of the list puts a phone's keyboard away.
        expect(
          propsOf<React.ComponentProps<typeof Screen>>(Screen)[0]
            .onScrollBeginDrag != null
        ).equals(!top)
      } finally {
        await unmount()
        Object.defineProperty(Platform, 'OS', os)
      }
    })

  it('draws none of the venues found for another letter typed', async () => {
    const { client } = fake()
    const opened: string[] = []
    await show(client, opened)
    await fill('Search venues', 'Pa')
    await settle(600)
    const cards = propsOf(VenueCard)
    expect(cards.length).greaterThan(1)
    await fill('Search venues', 'Par')
    expect(propsOf(VenueCard)).deep.equals(cards)
    expect(propsOf(VenueCard).every((card, i) => card === cards[i])).equals(
      true
    )
    await press('Open East Park')
    expect(opened).length(1)
  })

  it('fades the league’s name in where its line stood empty, and over its venues', async () => {
    const { client } = fake()
    let answer: () => void = () => undefined
    client.leagueBrief = (async () => {
      await new Promise<void>(resolve => {
        answer = resolve
      })
      return { group: { name: 'Eastside' } }
    }) as unknown as TeamStationClient['leagueBrief']
    await show(client)
    const named = (): string[] =>
      propsOf<{ name: string }>(NameLine).map(({ name }) => name)
    const titled = (words: string): string =>
      propsAbove<{ id: string }>(
        [...document.querySelectorAll('[role="heading"]')].find(
          node => node.textContent === words
        )!,
        InPlaceFade
      )[0].id
    expect(named()).deep.equals([''])
    expect(titled('The league’s venues')).equals('The league’s venues')
    const back = movingEverything()
    await act(async () => {
      answer()
    })
    back()
    // A long name moves what is under it: the search, whose words are its
    // field's own, and the venues.
    const moved = movedViews()
    expect(moved.some(words => words.includes('East Park'))).equals(true)
    expect(
      document
        .querySelector('[aria-label="Search venues"]')!
        .closest('[style*="REA-LAYOUT"]')
    ).not.equals(null)
    expect(named()).deep.equals(['Eastside'])
    expect(titled('Eastside venues')).equals('Eastside venues')
  })

  it('fades the old heading out where it stood, with Reduce Motion on, as the league’s name takes two lines above it', async () => {
    const { client } = fake()
    let answer: () => void = () => undefined
    client.leagueBrief = (async () => {
      await new Promise<void>(resolve => {
        answer = resolve
      })
      return { group: { name: 'Greater Eastside' } }
    }) as unknown as TeamStationClient['leagueBrief']
    await show(client)
    const heading = (words: string): Element =>
      [...document.querySelectorAll('[role="heading"]')].find(
        node => node.textContent === words
      )!
    // Where the page has everything, before the name and after.
    Object.defineProperty(HTMLElement.prototype, 'getBoundingClientRect', {
      configurable: true,
      value: () =>
        new window.DOMRect(
          0,
          heading('Greater Eastside venues') == null ? 228 : 247,
          300,
          20
        )
    })
    try {
      await act(async () => {
        answer()
      })
      const old = copyOf(heading('The league’s venues'))
      expect(old.leaving).equals(true)
      expect(old.view.style.top).equals('-19px')
      expect(copyOf(heading('Greater Eastside venues')).leaving).equals(false)
    } finally {
      Reflect.deleteProperty(HTMLElement.prototype, 'getBoundingClientRect')
    }
  })

  it('swaps what it says of an empty list where it stands', async () => {
    const { client } = fake()
    client.venues = async () => []
    await show(client)
    expect(note()?.shown).equals(true)
    const said = (): string =>
      propsAbove<{ id: string }>(
        [...document.querySelectorAll('[dir="auto"]')].find(node =>
          /^No (claimed )?venues/.test(node.textContent ?? '')
        )!,
        InPlaceFade
      )[0].id
    expect(said()).includes('No claimed venues yet.')
    await fill('Search venues', 'zzz')
    await settle(600)
    expect(note()?.shown).equals(true)
    expect(said()).includes('No venues match.')
  })

  it('says when the venues cannot be read, and reads them on Retry', async () => {
    const { client, control } = fake()
    control.fail = true
    await show(client)
    expect(text()).includes('Venues could not load.')
    control.fail = false
    await press('Retry')
    await settle(50)
    expect(text()).includes('East Park')
  })

  it('moves the venues with Reduce Motion on as the alert or the location note comes or goes above them', async () => {
    const { client, control } = fake()
    client.venues = async () => {
      if (control.fail) throw new Error('down')
      return [OWN]
    }
    await mount(
      <CoverableScene>
        <FieldManagerScreen
          client={client}
          locate={async () => null}
          onOpenVenue={() => undefined}
          onOpenPlace={() => undefined}
        />
      </CoverableScene>
    )
    await settle(50)
    expect(text()).includes('Allow location access')
    const back = movingEverything()
    const title = 'Your leagues’ venues'
    try {
      control.fail = true
      await coverAndReveal()
      await settle(50)
      expect(text()).includes('Venues could not load.')
      const moved = movedViews()
      expect(moved).includes(title)
      expect(moved.some(words => words.includes('Example Park'))).equals(true)
      standStill()
      control.fail = false
      await press('Retry')
      await settle(50)
      expect(movedViews()).includes(title)
      standStill()
      await fill('Search venues', 'P')
      expect(movedViews()).includes(title)
    } finally {
      back()
    }
  })

  it('has the run it was opened from read the league again once a venue was opened', async () => {
    const { client } = fake()
    await openSchedulerRun(client, 'lea_west', undefined)
    const opened: string[] = []
    // The league's own Field Manager is no run's.
    await show(client, opened)
    await press('Open East Park')
    expect(schedulerRun(client, 'lea_west').marks).equals(0)
    await unmount()
    await show(client, opened, 'lea_west')
    await press('Open East Park')
    expect(schedulerRun(client, 'lea_west').marks).equals(1)
    expect(opened).deep.equals(['ven_east', 'ven_east'])
  })
})

describe('the Field Manager page’s end', function () {
  it('is its last venue card, with no space of its own after it', function () {
    expect(getStyles(tsBallpark).page).deep.equals({ gap: tsBallpark.rem(1) })
  })
})
