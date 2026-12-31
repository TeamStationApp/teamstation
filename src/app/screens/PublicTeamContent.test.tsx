import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import type { GamesPageQuery, TeamStationClient } from '../../common/api'
import {
  asGroupDetail,
  asPublicGame,
  asPublicGroup,
  type PublicGame
} from '../../common/publicGroups'
import { standingText } from '../../test/fadingCopy'
import { propsOf } from '../../test/fiberProps'
import {
  type FrameClock,
  installFrameClock,
  runFrames
} from '../../test/frameClock'
import { preferMotion } from '../../test/gameFormDom'
import { expectSpacedRows } from '../../test/listGaps'
import { listProps, reachEnd } from '../../test/PagedListStandIn'
import { countsOf, pageOf } from '../../test/pageOf'
import { moves, nameNode, stackedHeight } from '../../test/peopleRows'
import { layOutEach, layOutWide } from '../../test/revealDom'
import { Screen } from '../components'
import { RowMotion } from '../components/EasedRow'
import { ThemeProvider } from '../theme/ThemeContext'
import { PublicTeamContent } from './PublicTeamContent'

let root: Root | undefined
/** Each `show` is a page opened afresh, not a list refreshed where it is. */
let shown = 0
let asked: Array<{ kind: string; id: string; query: GamesPageQuery }> = []
afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  asked = []
  document.body.replaceChildren()
})
const group = asPublicGroup({
  id: 'demo',
  kind: 'team',
  name: 'Demo Team',
  imageUrl: null,
  locality: {
    timezone: 'UTC',
    placeId: 'demo',
    city: 'Demo City',
    region: 'CA',
    country: 'US'
  }
})
const game = (
  patch: Record<string, unknown> = {}
): ReturnType<typeof asPublicGame> =>
  asPublicGame({
    id: 'game',
    homeTeam: { id: 'home', name: 'Demo Home' },
    awayTeam: { id: 'away', name: 'Demo Away' },
    divisionId: null,
    startAt: '2026-10-01T18:00:00Z',
    venue: 'Field One',
    status: 'final',
    homeScore: 2,
    awayScore: 3,
    cancellationReason: null,
    withdrawnByTeamId: null,
    ...patch
  })
/** What a guest's read of the public games answers: `games`, by page. */
function publicClient(
  games: readonly PublicGame[],
  more: Record<string, unknown> = {}
): TeamStationClient {
  return {
    ...more,
    publicGamesPage: async (
      kind: string,
      id: string,
      query: GamesPageQuery = {}
    ) => {
      asked.push({ kind, id, query })
      const rows =
        query.hasVideo === true
          ? games.filter(row => (row.videoCount ?? 0) > 0)
          : games
      return pageOf(rows, query, {
        counts: countsOf(games.map(row => ({ ...row, status: row.status })))
      })
    }
  } as unknown as TeamStationClient
}

async function show(
  tab: 'team' | 'schedule' | 'videos' | 'stats',
  patch: Record<string, unknown> = {},
  onOpenGame?: React.ComponentProps<typeof PublicTeamContent>['onOpenGame'],
  client?: TeamStationClient
): Promise<void> {
  const detail = asGroupDetail({
    group,
    parents: [{ ...group, kind: 'league', id: 'league' }],
    children: [],
    participatingDivisions: [{ ...group, kind: 'division', id: 'division' }],
    competingTeams: [],
    games: [game()],
    staff: [{ name: 'Demo A.', roles: ['coach', 'admin'] }],
    canManage: false,
    nonMemberView: false,
    ...patch
  })
  if (root == null) {
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  }
  await act(async () => {
    root!.render(
      <ThemeProvider>
        <Screen pagedList>
          <PublicTeamContent
            key={++shown}
            client={client ?? publicClient(detail.games)}
            detail={detail}
            tab={tab}
            onOpenGame={onOpenGame}
          />
        </Screen>
      </ThemeProvider>
    )
  })
}
describe('minimal public team information', () => {
  it('opens public video and schedule rows without autoplay and keeps staff inert', async () => {
    const opened: unknown[][] = []
    const open = (...args: unknown[]): void => {
      opened.push(args)
    }
    await show(
      'videos',
      { games: [game({ videoCount: 1 }), game({ id: 'empty' })] },
      open
    )
    expect(document.querySelectorAll('[role="button"]')).has.length(1)
    await act(async () => {
      document.querySelector<HTMLElement>('[role="button"]')!.click()
    })
    expect(opened[0]).deep.equals([
      'game',
      'Demo Away at Demo Home',
      { tab: 'watch', autoPlay: false }
    ])
    await show('schedule', {}, open)
    await act(async () => {
      document.querySelector<HTMLElement>('[role="button"]')!.click()
    })
    expect(opened[1]).deep.equals([
      'game',
      'Demo Away at Demo Home',
      { autoPlay: false }
    ])
    await show('team', { staff: [{ name: 'Mike T.', roles: ['coach'] }] })
    expect(document.body.textContent).includes('STAFF')
    expect(document.querySelector('[role="button"], a, [tabindex="0"]')).equals(
      null
    )
    await show('team', {
      staff: [{ name: 'Mike T.', roles: ['coach'], isHeadCoach: true }]
    })
    expect(document.body.textContent).includes('Manager/Head Coach')
    await show('team', { staff: [] })
    expect(document.body.textContent).includes('No public staff listed')
    await show('videos', { games: [] })
    expect(document.body.textContent).includes(
      'No game has a video attached yet'
    )
    await show('stats')
    expect(document.body.textContent).includes('membership is required')
  })
  it('spaces its cards a gap apart, with nothing after the last', async () => {
    await show('schedule', {
      games: [game({ id: 'g1' }), game({ id: 'g2' }), game({ id: 'g3' })]
    })
    expectSpacedRows(
      [...document.querySelectorAll('[data-testid^="public-game-"]')],
      0.75
    )
  })

  it('uses the member role badge and subtitle without making staff navigable', async () => {
    await show('team', {
      staff: [
        {
          name: 'Babe R.',
          roles: ['admin'],
          inheritedFrom: { level: 'league', role: 'admin' }
        },
        {
          name: 'Mike T.',
          roles: ['coach', 'scorekeeper'],
          inheritedFrom: { level: 'division', role: 'coach' }
        }
      ]
    })
    for (const text of [
      'League admin',
      'Division coach',
      'Coach · Scorekeeper'
    ])
      expect(document.body.textContent).includes(text)
    expect(document.querySelector('[role="button"], a, [tabindex="0"]')).equals(
      null
    )
  })
  it('shows location, parent relationships, participation and short staff names', async () => {
    await show('team', {
      group: { ...group, external: true },
      custodian: { ...group, kind: 'league' }
    })
    for (const text of [
      'Demo City',
      'Parent league: Demo Team',
      'Participating division: Demo Team',
      'Demo A.',
      'Coach',
      'Placeholder team',
      'Managed by Demo Team'
    ])
      expect(document.body.textContent).includes(text)
  })
  it('shows real results and keeps pending/canceled rows from showing a misleading score', async () => {
    await show('schedule')
    expect(document.body.textContent).includes('3–2')
    expect(document.body.textContent).includes('Field One')
    await show('schedule', {
      games: [
        game({ pendingApproval: true, venue: null }),
        game({
          id: 'withdrawn',
          status: 'cancelled',
          cancellationReason: 'withdrawal',
          withdrawnByTeamName: 'Demo Away'
        }),
        game({ id: 'canceled', status: 'cancelled' }),
        game({
          id: 'scheduled',
          homeScore: null,
          awayScore: null,
          status: 'scheduled'
        })
      ]
    })
    expect(document.body.textContent).includes('Pending approval')
    expect(document.body.textContent).includes('Demo Away withdrew')
    expect(document.body.textContent).not.includes('3–2')
  })

  describe('its lists', () => {
    const division = Array.from({ length: 60 }, (_row, index) =>
      game({
        id: `game${index}`,
        startAt: new Date(Date.UTC(2026, 3, index + 1)).toISOString(),
        homeTeam: { id: 'home', name: `Home ${index}` },
        homeScore: null,
        awayScore: null,
        videoCount: index % 2 === 0 ? 2 : 0
      })
    )
    const hasRow = (index: number): boolean =>
      (listProps().data as readonly PublicGame[]).some(
        row => row.id === `game${index}`
      )

    it('reads the schedule by page, in the order it is played', async () => {
      await show('schedule', { games: [] }, undefined, publicClient(division))
      expect(asked).deep.equals([
        { kind: 'team', id: 'demo', query: { order: 'asc' } }
      ])
      expect(hasRow(0)).equals(true)
      expect(hasRow(49)).equals(true)
      expect(hasRow(50)).equals(false)
      await act(async () => {
        reachEnd()
      })
      expect(asked[1].query).deep.equals({ order: 'asc', cursor: 'next:50' })
      expect(hasRow(59)).equals(true)
    })

    it('asks Videos for games with a video, and reads the note from counts', async () => {
      await show('videos', { games: [] }, undefined, publicClient(division))
      expect(asked).deep.equals([
        { kind: 'team', id: 'demo', query: { order: 'asc', hasVideo: true } }
      ])
      expect(document.body.textContent).includes('30 with video')
      expect(hasRow(0)).equals(true)
      expect(hasRow(1)).equals(false)
      // More than the first page holds: the list's, not what is loaded.
      const many = division.map(row => ({ ...row, videoCount: 1 }))
      await show('videos', { games: [] }, undefined, publicClient(many))
      expect(document.body.textContent).includes('60 with video')
      expect(hasRow(59)).equals(false)
      await act(async () => {
        reachEnd()
      })
      expect(hasRow(59)).equals(true)
    })

    it('reads nothing on a tab with no list', async () => {
      await show('team')
      await show('stats')
      expect(asked).deep.equals([])
    })

    it('says why a list could not load, and retries', async () => {
      let fail = true
      const answers = publicClient([game()])
      const client = {
        publicGamesPage: async (...args: unknown[]) => {
          if (fail) throw new Error('Offline for now')
          return await (
            answers.publicGamesPage as (...a: unknown[]) => unknown
          )(...args)
        }
      } as unknown as TeamStationClient
      await show('schedule', { games: [] }, undefined, client)
      expect(document.querySelector('[role="alert"]')?.textContent).equals(
        'Offline for now'
      )
      expect(document.body.textContent).not.includes('No games scheduled')
      fail = false
      await act(async () => {
        document.querySelector<HTMLElement>('[role="button"]')!.click()
      })
      expect(document.querySelector('[role="alert"]')).equals(null)
      expect(document.body.textContent).includes('Demo Away')
    })
  })
})

describe('U34 a public team’s sponsored rows', () => {
  it('places the team’s league’s rows among its games, signed out, and opens the sponsor’s site', async () => {
    const games = [
      game({ id: 'g1', startAt: '2026-10-01T18:00:00Z', venue: 'Field One' }),
      game({ id: 'g2', startAt: '2026-10-08T18:00:00Z', venue: 'Field Two' })
    ]
    const rowsAsked: unknown[] = []
    const client = publicClient(games, {
      sponsorRows: async (query: unknown) => {
        rowsAsked.push(query)
        return [
          {
            id: 'srw_a',
            leagueId: 'lea_al',
            logoUrl: '',
            backgroundUrl: '',
            title: 'Harbor Bakery',
            message: 'Fresh bread after games.',
            url: 'https://example.test/bread',
            textColor: 'dark',
            startsAt: '2026-10-04T18:00:00Z'
          }
        ]
      }
    })
    await show('schedule', { games }, undefined, client)
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    expect(rowsAsked).deep.equals([{ team: 'demo', public: true }])
    const page = document.body.textContent ?? ''
    const places = ['Field One', 'Harbor Bakery', 'Field Two'].map(each =>
      page.indexOf(each)
    )
    expect(places[0]).greaterThan(-1)
    expect([...places].sort((a, b) => a - b)).deep.equals(places)

    const opened: unknown[][] = []
    // eslint-disable-next-line @typescript-eslint/unbound-method -- Restored after.
    const open = window.open
    window.open = (...args: unknown[]) => {
      opened.push(args)
      return null
    }
    try {
      await act(async () => {
        document
          .querySelector<HTMLElement>('[data-testid="sponsored-schedule-row"]')!
          .click()
      })
    } finally {
      window.open = open
    }
    expect(opened).deep.equals([
      ['https://example.test/bread', '_blank', 'noopener']
    ])
  })

  it('shows the videos list with no row and reads none', async () => {
    const rowsAsked: unknown[] = []
    const games = [game({ videoCount: 1 })]
    await show(
      'videos',
      { games },
      undefined,
      publicClient(games, {
        sponsorRows: async (query: unknown) => {
          rowsAsked.push(query)
          return []
        }
      })
    )
    expect(rowsAsked).deep.equals([])
    expect(
      document.querySelector('[data-testid="sponsored-schedule-row"]')
    ).equals(null)
  })
})

describe('a public team’s Admins and Staff, read again while they show', () => {
  let restore: (() => void) | undefined
  let clock: FrameClock | undefined
  afterEach(() => {
    clock?.restore()
    clock = undefined
    restore?.()
    restore = undefined
  })

  interface Listed {
    name: string
    userId?: string
    roles?: string[]
    inheritedFrom?: { level: string; role: string }
  }
  const admin = (name: string, more: Partial<Listed> = {}): Listed => ({
    name,
    roles: ['admin'],
    ...more
  })
  const wait = async (ms: number): Promise<void> => {
    await runFrames(clock!, ms)
  }
  /** The stored page first, then the server's in its place. */
  async function draw(staff: Listed[]): Promise<void> {
    restore ??= preferMotion(false)
    const detail = asGroupDetail({
      group,
      parents: [],
      children: [],
      participatingDivisions: [],
      competingTeams: [],
      games: [],
      staff,
      canManage: false,
      nonMemberView: false
    })
    const first = root == null
    if (root == null) {
      const host = document.createElement('div')
      document.body.append(host)
      root = createRoot(host)
    }
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <PublicTeamContent
            client={publicClient([])}
            detail={detail}
            tab="team"
          />
        </ThemeProvider>
      )
    })
    if (first) clock = installFrameClock(performance.now())
  }
  /** How many rows show this name, leaving ones left out. */
  const shows = (name: string): number => standingText().split(name).length - 1

  it('crosses to a new badge and slides who changed places, told by their ids', async () => {
    const badge = { inheritedFrom: { level: 'league', role: 'admin' } }
    await draw([
      admin('Babe R.', { userId: 'usr_1', ...badge }),
      admin('Ty C.', { userId: 'usr_2', ...badge })
    ])
    expect(propsOf(RowMotion)).deep.equals([])
    await draw([
      admin('Ty C.', { userId: 'usr_2' }),
      admin('Babe R.', { userId: 'usr_1', ...badge })
    ])
    // Three frames for a copy of the old look to be drawn.
    await wait(48)
    expect(moves(['Ty C.', 'Babe R.'])).deep.equals([true, true])
    expect(shows('League admin')).equals(1)
    // The old badge fades out over the new row.
    expect((document.body.textContent ?? '').split('League admin')).has.length(
      3
    )
    await wait(700)
    expect((document.body.textContent ?? '').split('League admin')).has.length(
      2
    )
  })

  it('tells people apart by name where the server sends no ids', async () => {
    const [ruth, cobb, piazza] = [
      admin('Babe R.'),
      admin('Ty C.'),
      admin('Mike P.')
    ]
    await draw([ruth, cobb])
    const before = nameNode('Babe R.')
    await draw([piazza, ruth, cobb])
    expect(nameNode('Babe R.')).equals(before)
    expect(propsOf(RowMotion)).has.length(1)
    expect(moves(['Mike P.', 'Babe R.', 'Ty C.'])).deep.equals([
      false,
      false,
      false
    ])
    await wait(700)
    await draw([ruth, cobb])
    expect(moves(['Babe R.', 'Ty C.'])).deep.equals([false, false])
    expect(shows('Mike P.')).equals(0)
    await wait(700)
    await draw([cobb, ruth])
    expect(moves(['Babe R.', 'Ty C.'])).deep.equals([true, true])
  })

  it('grows a section in with its first person and collapses it with its last', async () => {
    const coach: Listed = { name: 'Tim R.', roles: ['coach'] }
    const putBack = layOutEach(stackedHeight)
    try {
      const sections = (): HTMLElement[] => [
        ...document.querySelectorAll<HTMLElement>(
          '[data-testid="public-staff"]'
        )
      ]
      const line = (): HTMLElement | undefined =>
        [...document.querySelectorAll<HTMLElement>('[dir="auto"]')].find(
          node => node.textContent === 'No public staff listed.'
        )
      /** The box that eases the line that says there is nobody. */
      const lineBox = (): HTMLElement => line()!.parentElement!.parentElement!
      await draw([admin('Babe R.')])
      expect(sections().map(box => box.style.height)).deep.equals(['auto'])
      expect(line()).equals(undefined)

      await draw([admin('Babe R.'), coach])
      const [admins, staff] = sections()
      expect([admins, staff].map(box => box.style.height)).deep.equals([
        'auto',
        '0px'
      ])
      await wait(700)
      expect(staff.style.height).equals('auto')

      await draw([])
      expect(
        sections().map(box => box.getAttribute('aria-hidden'))
      ).deep.equals(['true', 'true'])
      expect(staff.textContent).includes('Tim R.')
      expect(lineBox().style.height).equals('0px')
      await wait(700)
      expect(sections()).deep.equals([])
      expect(lineBox().style.height).equals('auto')

      await draw([coach])
      expect(lineBox().getAttribute('aria-hidden')).equals('true')
      expect(sections().map(box => box.style.height)).deep.equals(['0px'])
      await wait(700)
      expect(line()).equals(undefined)
    } finally {
      putBack()
    }
  })

  it('follows the window’s edge as it is dragged, easing nothing after it', async () => {
    let width = 402
    let more = 0
    const heights = layOutEach(node => stackedHeight(node) + more)
    const widths = layOutWide(() => width)
    try {
      const boxes = (): string[] =>
        [
          ...document.querySelectorAll<HTMLElement>(
            '[data-testid="public-staff"]'
          )
        ].map(box => box.style.height)
      await draw([admin('Babe R.')])
      width = 390
      more = 11
      await draw([admin('Babe R.')])
      expect(boxes()).deep.equals(['auto'])
      // At that width, a new height is eased to.
      more = 40
      await draw([admin('Babe R.')])
      expect(boxes()).not.deep.equals(['auto'])
    } finally {
      heights()
      widths()
    }
  })

  it('keeps a row for each of two people of one name, with no ids', async () => {
    const twin = admin('Mike T.')
    await draw([twin, twin])
    expect(shows('Mike T.')).equals(2)
    await draw([twin])
    expect(shows('Mike T.')).equals(1)
    await wait(700)
    expect((document.body.textContent ?? '').split('Mike T.')).has.length(2)
  })
})
