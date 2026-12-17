import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, useState } from 'react'

import type { TeamStationClient } from '../../common/api'
import { calendarDateText } from '../../common/groupCreation'
import {
  type LeagueTimes,
  type LeagueTimesLeague,
  leagueTimesSummary
} from '../../common/leagueTimesSummary'
import {
  layOutAll,
  mount,
  preferMotion,
  press,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import {
  before,
  lineOf,
  sectionHeaders,
  showsLine
} from '../../test/sectionHeadersDom'
import { hasLabel } from '../../test/venueDom'
import { SceneShownProvider } from '../components/sceneShown'
import { handedLeagueTimes, takeHandedLeagueTimes } from './leagueTimesHandoff'
import { LeagueTimeWindowsList } from './LeagueTimeWindowsList'

const TITLE = 'League time windows'
const ADD = 'Add time windows'

const dated = [
  {
    from: '2027-03-01',
    until: '2027-06-30',
    hours: [1, 2, 3, 4, 5].map(weekday => ({
      weekday,
      start: '17:00',
      end: '20:00'
    }))
  }
]

const league = (
  overrides: Partial<LeagueTimesLeague> & { leagueId: string; name: string }
): LeagueTimesLeague => ({
  imageUrl: null,
  owner: false,
  canEdit: false,
  windows: dated,
  blackouts: [],
  timedBlackouts: [],
  ...overrides
})

const NORTH = league({
  leagueId: 'lea_north',
  name: 'Demo League North',
  owner: true,
  imageUrl: 'https://images.example.test/north.png'
})
const SOUTH = league({
  leagueId: 'lea_south',
  name: 'Demo League South',
  windows: null
})
const ALPHA = league({
  leagueId: 'lea_alpha',
  name: 'Demo League Alpha',
  windows: []
})

const times = (overrides: Partial<LeagueTimes> = {}): LeagueTimes => ({
  fieldName: 'Field 1',
  venueName: 'Example Park',
  byVenue: false,
  fieldWindows: dated,
  leagues: [NORTH, ALPHA, SOUTH],
  viewerLeagues: [],
  ...overrides
})

/** A client answering each read in turn, the last answer again after. */
function fakeClient(...answers: Array<LeagueTimes | Error>): {
  client: TeamStationClient
  reads: Array<[string, string, string | undefined]>
} {
  const reads: Array<[string, string, string | undefined]> = []
  const client = {
    leagueTimes: async (
      venueId: string,
      fieldId: string,
      leagueId?: string
    ) => {
      reads.push([venueId, fieldId, leagueId])
      const answer = answers[Math.min(reads.length, answers.length) - 1]
      if (answer instanceof Error) throw answer
      return answer
    }
  } as unknown as TeamStationClient
  return { client, reads }
}

/** The list on a field screen that is shown, or covered by a screen over it. */
function Shown({
  client,
  signedIn,
  opened,
  cover
}: {
  client: TeamStationClient
  signedIn?: boolean
  opened: string[]
  cover?: (set: (shown: boolean) => void) => void
}): React.ReactElement {
  const [shown, setShown] = useState(true)
  cover?.(setShown)
  return (
    <SceneShownProvider value={shown}>
      <LeagueTimeWindowsList
        client={client}
        venueId="ven_1"
        fieldId="fld_1"
        signedIn={signedIn}
        onOpenLeague={leagueId => {
          opened.push(leagueId)
        }}
      />
    </SceneShownProvider>
  )
}

/** Each row of the list: its accessible name. */
const rows = (): string[] =>
  [...document.querySelectorAll('[role="button"][aria-label]')]
    .map(node => node.getAttribute('aria-label')!)
    .filter(name => name.startsWith('Demo League '))

const today = calendarDateText(new Date())!

/**
 * The height a league's row is drawn at by its own view, the nearest that
 * sets one: `auto` as it stands, `0px` as it starts to grow.
 */
function rowHeight(name: string): string {
  for (
    let node = document.querySelector<HTMLElement>(`[aria-label^="${name},"]`);
    node != null;
    node = node.parentElement
  )
    if (node.style.height !== '') return node.style.height
  return ''
}

/** A client whose reads each wait for the answer the test gives. */
function heldClient(): {
  client: TeamStationClient
  answer: (value: LeagueTimes | Error) => Promise<void>
} {
  let give: (value: LeagueTimes | Error) => void = () => undefined
  const client = {
    leagueTimes: async () => {
      const value = await new Promise<LeagueTimes | Error>(resolve => {
        give = resolve
      })
      if (value instanceof Error) throw value
      return value
    }
  } as unknown as TeamStationClient
  return {
    client,
    answer: async value => {
      await act(async () => {
        give(value)
      })
      await settle(0)
    }
  }
}

/**
 * A hidden sheet slides down before it goes, and jsdom runs no CSS
 * animation: its end is announced by hand.
 */
async function animationsEnd(): Promise<void> {
  await act(async () => {
    for (const node of document.body.querySelectorAll('div'))
      for (const name of ['animationend', 'webkitAnimationEnd'])
        node.dispatchEvent(new window.Event(name, { bubbles: true }))
    await settle(0)
  })
}

describe('the league time windows list', () => {
  afterEach(unmount)

  it('lists each league’s times with its tile, owners marked, under a header drawn as written, and opens a league’s screen', async () => {
    const { client, reads } = fakeClient(times())
    const opened: string[] = []
    await mount(<Shown client={client} opened={opened} />)
    expect(reads).deep.equals([['ven_1', 'fld_1', undefined]])
    expect(sectionHeaders()).deep.equals([TITLE])
    expect(showsLine(TITLE.toUpperCase())).equals(false)
    // In the answer's order, owners first, each with its times in short.
    expect(rows()).deep.equals([
      `Demo League North, Owner, ${leagueTimesSummary(dated, today)}`,
      'Demo League Alpha, No date windows',
      'Demo League South, The field’s date windows'
    ])
    expect(showsLine('Mar 1 – Jun 30 · 5 days a week')).equals(
      today.startsWith('2027')
    )
    expect(showsLine('Owner')).equals(true)
    // A long summary wraps rather than losing its days, to a third line
    // beside the Owner badge on the narrowest phone.
    const subtitle = [...document.querySelectorAll('div, span')].find(
      node => node.textContent === leagueTimesSummary(dated, today)
    )
    expect(subtitle, 'the owner’s summary').not.equals(undefined)
    if (subtitle != null)
      expect(getComputedStyle(subtitle).webkitLineClamp).equals('3')
    const [north, alpha] = [
      ...document.querySelectorAll(
        '[role="button"][aria-label^="Demo League "]'
      )
    ]
    // Each row has its league's tile: its picture, or its initials.
    expect(north.innerHTML).includes('https://images.example.test/north.png')
    expect(alpha.querySelector('[data-testid="emblem"]'), 'tile').not.equals(
      null
    )
    // Only the owner is marked.
    expect(alpha.textContent).not.includes('Owner')
    expect(before(lineOf(TITLE), north)).equals(true)
    await press('Demo League South, The field’s date windows')
    await press(`Demo League North, Owner, ${leagueTimesSummary(dated, today)}`)
    expect(opened).deep.equals(['lea_south', 'lea_north'])
    // The league's screen is handed what the list read, once.
    expect(handedLeagueTimes('ven_1', 'fld_1')).deep.equals(times())
    expect(takeHandedLeagueTimes('ven_1', 'fld_1')).deep.equals(times())
    expect(handedLeagueTimes('ven_1', 'fld_1')).equals(undefined)
    // Nothing to add for a viewer whose leagues all have times.
    expect(hasLabel(ADD)).equals(false)
    expect(text()).not.includes(ADD)
  })

  it('shows nothing while it loads, then a failure with its own Retry', async () => {
    let answer: (value: LeagueTimes | Error) => void = () => undefined
    let calls = 0
    const client = {
      leagueTimes: async () => {
        calls++
        const value = await new Promise<LeagueTimes | Error>(resolve => {
          answer = resolve
        })
        if (value instanceof Error) throw value
        return value
      }
    } as unknown as TeamStationClient
    await mount(<Shown client={client} opened={[]} />)
    expect(text()).equals('')
    expect(sectionHeaders()).deep.equals([])
    await act(async () => {
      answer(new Error('offline'))
    })
    await settle(0)
    expect(sectionHeaders()).deep.equals([TITLE])
    expect(text()).includes('League time windows could not load.')
    expect(document.querySelector('[role="alert"]')?.textContent).equals(
      'League time windows could not load.'
    )
    await press('Retry league time windows')
    expect(calls).equals(2)
    // The failure stays on show until the answer replaces it.
    expect(sectionHeaders()).deep.equals([TITLE])
    expect(text()).includes('League time windows could not load.')
    await act(async () => {
      answer(times())
    })
    await settle(0)
    expect(text()).not.includes('could not load')
    expect(rows()).length(3)
  })

  it('says no league has set times, with no empty card, when there is no row and nothing to add', async () => {
    const { client } = fakeClient(times({ leagues: [] }))
    await mount(<Shown client={client} opened={[]} />)
    expect(sectionHeaders()).deep.equals([TITLE])
    expect(showsLine('No league has set times for this field.')).equals(true)
    expect(rows()).deep.equals([])
    expect(text()).not.includes(ADD)
  })

  it('adds one league’s times from the pill under the header with no row, and under the rows with some', async () => {
    const mine = [
      { leagueId: 'lea_mine', name: 'Demo League West', owner: true }
    ]
    const empty = fakeClient(times({ leagues: [], viewerLeagues: mine }))
    const opened: string[] = []
    await mount(<Shown client={empty.client} opened={opened} />)
    // The pill under the header, read for its league.
    const pill = document.querySelector(
      `[aria-label="${ADD} for Demo League West"]`
    )!
    expect(pill.textContent).equals(ADD)
    expect(before(lineOf(TITLE), pill)).equals(true)
    expect(showsLine('No league has set times for this field.')).equals(false)
    expect(
      document.querySelectorAll(`[aria-label="${ADD} for Demo League West"]`)
    ).length(1)
    await press(`${ADD} for Demo League West`)
    expect(opened).deep.equals(['lea_mine'])
    await unmount()

    const listed = fakeClient(times({ viewerLeagues: mine }))
    await mount(<Shown client={listed.client} opened={opened} />)
    // With rows, the same pill under them: the header never changes.
    const action = document.querySelector(
      `[aria-label="${ADD} for Demo League West"]`
    )!
    expect(action.textContent).equals(ADD)
    expect(
      document.querySelectorAll(`[aria-label="${ADD} for Demo League West"]`)
    ).length(1)
    expect(before(lineOf('Demo League South'), action)).equals(true)
    expect(
      document.querySelector('[data-testid="settings-pill-header-action"]')
    ).equals(null)
    await press(`${ADD} for Demo League West`)
    expect(opened).deep.equals(['lea_mine', 'lea_mine'])
  })

  it('asks which league to add times for when the viewer runs several with none', async () => {
    const viewerLeagues = [
      { leagueId: 'lea_east', name: 'Demo League East', owner: false },
      { leagueId: 'lea_west', name: 'Demo League West', owner: false }
    ]
    const opened: string[] = []
    const { client } = fakeClient(times({ leagues: [], viewerLeagues }))
    await mount(<Shown client={client} opened={opened} />)
    expect(hasLabel(`${ADD} for Demo League East`)).equals(false)
    await press(ADD)
    expect(showsLine(`${ADD} for`)).equals(true)
    expect(opened).deep.equals([])
    await press('Demo League West')
    expect(opened).deep.equals(['lea_west'])
    // Hidden, it is still drawn while it slides back down, then gone.
    expect(showsLine(`${ADD} for`)).equals(true)
    await animationsEnd()
    expect(showsLine(`${ADD} for`)).equals(false)
    await unmount()

    // Under rows, the pill opens the same choice.
    const again = fakeClient(times({ viewerLeagues }))
    await mount(<Shown client={again.client} opened={opened} />)
    await press(ADD)
    await press('Demo League East')
    expect(opened).deep.equals(['lea_west', 'lea_east'])
  })

  it('reads again each time the field screen is revealed', async () => {
    const { client, reads } = fakeClient(
      times({ leagues: [] }),
      times({ leagues: [SOUTH] })
    )
    let cover: (shown: boolean) => void = () => undefined
    await mount(
      <Shown
        client={client}
        opened={[]}
        cover={set => {
          cover = set
        }}
      />
    )
    expect(reads).length(1)
    // A league's screen pushed over the field changes its times.
    await act(async () => {
      cover(false)
    })
    await settle(0)
    expect(reads).length(1)
    await act(async () => {
      cover(true)
    })
    await settle(0)
    expect(reads).length(2)
    expect(rows()).deep.equals(['Demo League South, The field’s date windows'])
  })

  it('with motion on, shrinks a row that went while a league’s screen was over it, and the Add under the rows, keeping its header', async () => {
    const restore = preferMotion(false)
    try {
      const mine = [
        { leagueId: 'lea_mine', name: 'Demo League West', owner: false }
      ]
      const { client } = fakeClient(
        times({ viewerLeagues: mine }),
        times({ leagues: [NORTH, SOUTH] })
      )
      let cover: (shown: boolean) => void = () => undefined
      await mount(
        <Shown
          client={client}
          opened={[]}
          cover={set => {
            cover = set
          }}
        />
      )
      await settle(0)
      await layOutAll()
      expect(hasLabel(`${ADD} for Demo League West`)).equals(true)
      const header = lineOf(TITLE)
      await act(async () => {
        cover(false)
      })
      await act(async () => {
        cover(true)
      })
      await settle(0)
      // Alpha's row and the Add go, drawn as they were and read by no one.
      const going = [...document.querySelectorAll('[aria-hidden="true"]')]
      expect(
        going.some(
          node => node.textContent?.includes('Demo League Alpha') === true
        )
      ).equals(true)
      expect(going.some(node => node.textContent === ADD)).equals(true)
      expect(lineOf(TITLE)).equals(header)
      await settle(400)
      expect(rows()).deep.equals([
        `Demo League North, Owner, ${leagueTimesSummary(dated, today)}`,
        'Demo League South, The field’s date windows'
      ])
      expect(text()).not.includes(ADD)
      expect(document.querySelector('[aria-hidden="true"]')).equals(null)
    } finally {
      restore()
    }
  })

  it('with motion on, draws the rows of the first answer standing in the card as the section fades in, not each growing after', async () => {
    const restore = preferMotion(false)
    try {
      const { client, answer } = heldClient()
      await mount(<Shown client={client} opened={[]} />)
      await settle(0)
      await answer(times())
      expect(rows()).length(3)
      for (const name of [
        'Demo League North',
        'Demo League Alpha',
        'Demo League South'
      ])
        expect(rowHeight(name)).equals('auto')
    } finally {
      restore()
    }
  })

  it('with motion on, brings Retry’s rows in the card as it grows in the failure’s place, rather than each after it', async () => {
    const restore = preferMotion(false)
    try {
      const { client, answer } = heldClient()
      await mount(<Shown client={client} opened={[]} />)
      await settle(0)
      await answer(new Error('offline'))
      await layOutAll()
      await press('Retry league time windows')
      await answer(times())
      // The card grows from nothing with its rows standing in it, as the
      // failure shrinks.
      const north = document.querySelector<HTMLElement>(
        '[aria-label^="Demo League North,"]'
      )!
      let card: HTMLElement | null = north
      while (card != null && card.style.height !== '0px')
        card = card.parentElement
      expect(card).not.equals(null)
      for (const name of [
        'Demo League North',
        'Demo League Alpha',
        'Demo League South'
      ])
        expect(rowHeight(name)).equals('auto')
      await layOutAll()
      await settle(400)
      expect(text()).not.includes('could not load')
      expect(rows()).length(3)
      expect(rowHeight('Demo League North')).equals('auto')
    } finally {
      restore()
    }
  })

  it('reads nothing and draws nothing signed out', async () => {
    const { client, reads } = fakeClient(times())
    await mount(<Shown client={client} signedIn={false} opened={[]} />)
    expect(reads).deep.equals([])
    expect(text()).equals('')
  })
})
