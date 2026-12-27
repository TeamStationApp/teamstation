import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import type {
  GamesPageQuery,
  GameSummary,
  TeamStationClient,
  TeamSummary
} from '../../common/api'
import { HttpError } from '../../common/errors'
import { userIdOfGumbo } from '../../common/userId'
import { preferMotion } from '../../test/gameFormDom'
import { nodeSqliteExecutor } from '../../test/nodeSqliteExecutor'
import {
  listProps,
  reachEnd,
  reachStart,
  reportAnchor
} from '../../test/PagedListStandIn'
import { pageOfGames } from '../../test/pageOf'
import { layOutEach, onPhone } from '../../test/revealDom'
import {
  FIRST_ROW,
  type FixtureDivision,
  type FixtureGame,
  LAST_ROW,
  NEXT_ROW,
  TEAM_ID,
  TEAM_NAME,
  teamScheduleAnswer
} from '../../test/teamScheduleFixture'
import { ContentEase } from '../components/contentEase'
import { Screen } from '../components/Screen'
import { type PagedRows, usePagedList } from '../hooks/usePagedList'
import { cacheFileName, openCacheStore } from '../sync/cacheStore'
import { CachingClient } from '../sync/cachingClient'
import { ThemeProvider } from '../theme/ThemeContext'
import { tsBallpark } from '../theme/tsBallpark'
import { TeamPage } from './TeamPage'
import { rowsKeptDrawn, ScheduleRows, TeamScreen } from './TeamScreen'

/**
 * The team's own schedule: the nav bar schedule's rows, one line each, in the
 * order the division is played. The fixture is the one the end-to-end tests
 * serve, so a row here is the row a phone draws.
 */
let root: Root | undefined
let host: HTMLElement | undefined

const NOW = Date.now()

const delay = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/** A client that answers from the fixture, as the fixture's server does. */
function fixtureClient(
  division: FixtureDivision = 'normal',
  extra: (games: Array<Record<string, unknown>>) => unknown[] = games => games
): TeamStationClient {
  const get = (path: string): unknown =>
    teamScheduleAnswer('GET', `/api/v1${path}`, NOW, undefined, division).body
  return {
    teamGamesPage: async (_teamId: string, query?: GamesPageQuery) =>
      pageOfGames(
        extra(get(`/teams/${TEAM_ID}/games`) as never[]) as FixtureGame[],
        query
      ),
    roster: async (teamId: string) => get(`/teams/${teamId}/roster`),
    teamStats: async (teamId: string) => get(`/teams/${teamId}/stats`),
    teamPitchingStats: async (teamId: string) =>
      get(`/teams/${teamId}/stats?kind=pitching`),
    standings: async (divisionId: string) =>
      get(`/divisions/${divisionId}/standings`),
    invites: async () => get('/invites'),
    follows: async () => []
  } as unknown as TeamStationClient
}

const TEAM: TeamSummary = {
  id: TEAM_ID,
  name: TEAM_NAME,
  shortName: null,
  logoPath: null,
  logoUrl: null,
  record: null,
  divisionCategory: 'unscheduled',
  canViewPrivate: true,
  kind: 'full'
}

interface Opened {
  gameId: string
  title: string
  options?: { autoPlay?: boolean }
}

async function mount(
  division: FixtureDivision = 'normal',
  initialTab = 'schedule',
  client: TeamStationClient = fixtureClient(division),
  onCreateGame?: () => void,
  nonMemberView = false
): Promise<Opened[]> {
  const opened: Opened[] = []
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => {
    root?.render(
      <ThemeProvider>
        <TeamScreen
          client={client}
          team={TEAM}
          initialTab={initialTab}
          onCreateGame={onCreateGame}
          nonMemberView={nonMemberView}
          onOpenGame={(gameId, title, options) => {
            opened.push({ gameId, title, options })
          }}
        />
      </ThemeProvider>
    )
    await delay(20)
  })
  return opened
}

afterEach(async function () {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  host?.remove()
  host = undefined
})

describe('schedule event creation entry', () => {
  for (const division of ['normal', 'empty'] as const)
    it(`ends a ${division} schedule with a centered blue Add Game pill`, async () => {
      let creates = 0
      await mount(division, 'schedule', fixtureClient(division), () => {
        creates++
      })
      const card = document.querySelector<HTMLElement>(
        '[data-testid="add-game-button"]'
      )!
      expect(card).not.equals(null)
      expect(card.parentElement!.lastElementChild).equals(card)
      expect(getComputedStyle(card).backgroundColor).equals('rgb(29, 78, 216)')
      expect(getComputedStyle(card).borderTopStyle).not.equals('dashed')
      expect(getComputedStyle(card).alignItems).equals('center')
      expect(getComputedStyle(card).justifyContent).equals('center')
      await act(async () => {
        card.click()
      })
      expect(creates).equals(1)
    })
  it('does not offer creation on a non-member schedule', async () => {
    await mount('normal', 'schedule', fixtureClient(), undefined, true)
    expect(document.querySelector('[data-testid="add-game-button"]')).equals(
      null
    )
  })
  it('offers creation to an authorized placeholder custodian without private membership', async () => {
    let creates = 0
    await mount(
      'normal',
      'schedule',
      fixtureClient(),
      () => {
        creates++
      },
      true
    )
    const card = document.querySelector<HTMLElement>(
      '[data-testid="add-game-button"]'
    )!
    expect(card).not.equals(null)
    await act(async () => {
      card.click()
    })
    expect(creates).equals(1)
  })
})

const rows = (): HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>('[data-testid="scheduleGame"]')
]
/** Each row's lines, the way a reader takes them in. */
const linesOf = (row: HTMLElement): string[] =>
  [...row.querySelectorAll('div')]
    .filter(node => node.childElementCount === 0)
    .map(node => node.textContent ?? '')
    .filter(line => line !== '')

describe('a team’s schedule', function () {
  it('draws one row a game, in the order the division is played', async function () {
    await mount()
    const teams = rows().map(row =>
      linesOf(row).find(line => /^(@|vs) /.test(line))
    )
    expect(teams).deep.equals([
      'vs Cranes',
      '@ Bisons',
      'vs Otters',
      '@ Herons',
      'vs Foxes',
      '@ Badgers',
      'vs Hawks',
      '@ Owls',
      'vs Falcons',
      '@ Pelicans',
      'vs Ravens',
      '@ Comets',
      'vs Lynx',
      '@ Marlins'
    ])
  })

  it('spaces its cards a gap apart, with nothing after the last', async function () {
    await mount('normal', 'schedule', fixtureClient('normal'), () => {})
    const games = rows()
    const gaps = [
      ...document.querySelectorAll<HTMLElement>('[data-testid="list-gap"]')
    ]
    expect(games.length).to.be.greaterThan(1)
    expect(gaps.length).equals(games.length - 1)
    for (const gap of gaps)
      expect(getComputedStyle(gap).height).equals(
        `${tsBallpark.rem(tsBallpark.spaceMdRem)}px`
      )
    for (const row of games)
      expect(getComputedStyle(row).paddingBottom).equals('0px')
    // Add Game keeps its distance from the last card.
    const add = document.querySelector<HTMLElement>(
      '[data-testid="add-game-button"]'
    )!
    const margins: string[] = []
    for (
      let node = add.parentElement;
      node != null && margins.length < 4;
      node = node.parentElement
    )
      margins.push(getComputedStyle(node).marginTop)
    expect(margins).to.include(`${tsBallpark.rem(tsBallpark.spaceMdRem)}px`)
  })

  it('names a practice Practice and another event by its title, in place of the teams', async function () {
    const event = (
      game: Record<string, unknown>,
      id: string,
      eventType: string,
      title: string
    ): Record<string, unknown> => ({
      ...game,
      id,
      eventKind: 'event',
      eventType,
      title,
      awayTeamName: '',
      status: 'scheduled',
      homeScore: null,
      awayScore: null,
      videoCount: 0
    })
    const opened = await mount(
      'normal',
      'schedule',
      fixtureClient('normal', games => [
        ...games,
        {
          ...event(games[0], 'tev_practice', 'practice', 'Morning drills'),
          // Replies are taken for what is still to come.
          startAt: new Date(NOW + 7 * 86_400_000).toISOString(),
          playerRsvps: { yes: 2, unknown: 1, no: 0 }
        },
        event(games[0], 'tev_dinner', 'other', 'Team dinner')
      ])
    )
    // Its RSVP control is named for the practice, not its stored title.
    expect(document.querySelector('[aria-label="RSVP: Practice"]')).not.equals(
      null
    )
    const named = rows().map(row => linesOf(row))
    expect(named.some(lines => lines.includes('Practice'))).equals(true)
    expect(named.some(lines => lines.includes('Morning drills'))).equals(false)
    expect(named.some(lines => lines.includes('Team dinner'))).equals(true)
    const practice = rows().find(row => linesOf(row).includes('Practice'))!
    await act(async () => {
      practice.querySelector<HTMLElement>('[role="button"]')!.click()
      await delay(10)
    })
    expect(opened.map(item => item.title)).deep.equals(['Practice'])
  })

  it('draws a card with nothing to answer or count compact, with the weekday on its time line', async function () {
    await mount(
      'live',
      'schedule',
      fixtureClient('live', games =>
        games.map(game =>
          game.status === 'inProgress'
            ? { ...game, playerRsvps: { yes: 0, unknown: 0, no: 0 } }
            : game.status === 'scheduled'
              ? { ...game, playerRsvps: { yes: 1, unknown: 1, no: 0 } }
              : game
        )
      )
    )
    const card = (name: string): HTMLElement =>
      rows().find(row => linesOf(row).some(line => line.endsWith(name)))!
    const live = card('Owls')
    const next = card('Falcons')
    // The live game has nothing to answer and no replies to count: no RSVP
    // line, no weekday over a rule, and the weekday leads its time.
    expect(live.querySelector('[data-testid^="schedule-rsvps-"]')).equals(null)
    expect(live.querySelector('[data-testid="schedule-weekday"]')).equals(null)
    expect(
      live.querySelector('[data-testid="schedule-date-separator"]')
    ).equals(null)
    const liveTime = live.querySelector('[data-testid="schedule-time"]')!
    expect(liveTime.textContent).match(/^(Sun|Mon|Tue|Wed|Thu|Fri|Sat) \d/)
    // A game still to come keeps the RSVP line and the full date column.
    expect(next.querySelector('[data-testid^="schedule-rsvps-"]')).not.equals(
      null
    )
    expect(next.querySelector('[data-testid="schedule-weekday"]')).not.equals(
      null
    )
    expect(
      next.querySelector('[data-testid="schedule-time"]')!.textContent
    ).match(/^\d/)
    // In both, the time and the address are bold.
    for (const row of [live, next]) {
      const time = row.querySelector('[data-testid="schedule-time"]')!
      const venue = [...row.querySelectorAll('[dir="auto"]')].find(node =>
        /Park|Field/.test(node.textContent ?? '')
      )!
      expect(getComputedStyle(time).fontWeight).equals('700')
      expect(getComputedStyle(venue).fontWeight).equals('700')
    }
  })

  it('keeps a recorded game’s result at the card’s right edge, the camera clear of its time and address', async function () {
    await mount(
      'normal',
      'schedule',
      fixtureClient('normal', games =>
        games.map(game => ({
          ...game,
          playerRsvps: { yes: 1, unknown: 1, no: 0 }
        }))
      )
    )
    const recorded = rows().find(
      row =>
        row.querySelector('[aria-label="Video"]') != null &&
        row.querySelector('[data-testid^="schedule-rsvps-"]') != null
    )!
    expect(recorded).not.equals(undefined)
    const badge = [...recorded.querySelectorAll<HTMLElement>('div')].find(
      node =>
        /^[WL] \d/.test(node.textContent ?? '') && node.childElementCount === 0
    )!
    // Nothing between the badge's line and the card's body holds it off the
    // edge (the badge's own padding is inside it).
    const body = recorded.querySelector('[data-testid="schedule-body"]')!
    let line: HTMLElement | null = badge
    while (line != null && !/^(vs|@) /.test(line.textContent ?? ''))
      line = line.parentElement
    for (
      let node: HTMLElement | null = line;
      node != null && node !== body;
      node = node.parentElement
    )
      expect(getComputedStyle(node).paddingRight, node.textContent!).oneOf([
        '',
        '0px'
      ])
    // The lines beside the camera make room for it.
    const time = recorded.querySelector('[data-testid="schedule-time"]')!
    expect(getComputedStyle(time).paddingRight).equals('24px')
  })

  it('names events the same way on a visitor’s schedule', async function () {
    const opened = await mount(
      'normal',
      'schedule',
      fixtureClient('normal', games => [
        ...games,
        {
          ...games[0],
          id: 'tev_visitor_practice',
          eventKind: 'event',
          eventType: 'practice',
          title: 'Morning drills',
          awayTeamName: '',
          status: 'scheduled',
          homeScore: null,
          awayScore: null,
          videoCount: 0
        }
      ]),
      undefined,
      true
    )
    const practice = rows().find(row => linesOf(row).includes('Practice'))!
    expect(linesOf(practice)).not.includes('Morning drills')
    await act(async () => {
      practice.querySelector<HTMLElement>('[role="button"]')!.click()
      await delay(10)
    })
    expect(opened.map(item => item.title)).deep.equals(['Practice'])
  })

  it('says only who it is against, never the team’s own name', async function () {
    await mount()
    for (const row of rows()) {
      expect(row.textContent).not.includes(TEAM_NAME)
    }
    expect(document.body.textContent).includes('14 games, 6 to play')
  })

  it('opens the game it was pressed on, named for both sides', async function () {
    const opened = await mount()
    const away = rows().find(row => linesOf(row).includes('@ Owls'))!
    const home = rows().find(row => linesOf(row).includes(NEXT_ROW))!
    await act(async () => {
      away.querySelector<HTMLElement>('[role="button"]')!.click()
      home.querySelector<HTMLElement>('[role="button"]')!.click()
      await delay(10)
    })
    expect(opened).deep.equals([
      {
        gameId: 'gam_mudcats08',
        title: 'Mudcats @ Owls',
        options: { autoPlay: false }
      },
      {
        gameId: 'gam_mudcats09',
        title: 'Mudcats vs Falcons',
        options: { autoPlay: false }
      }
    ])
  })

  it('opens the automatic event section from the schedule even when a recording exists', async function () {
    const opened = await mount()
    const first = rows()[0]
    await act(async () => {
      first.querySelector<HTMLElement>('[role="button"]')!.click()
      await delay(10)
    })
    expect(opened[0]).deep.equals({
      gameId: 'gam_mudcats01',
      title: 'Mudcats vs Cranes',
      options: { autoPlay: false }
    })
  })

  it('scores each finished game from this team’s side', async function () {
    await mount()
    const hawks = rows().find(row => linesOf(row).includes('vs Hawks'))!
    const owls = rows().find(row => linesOf(row).includes('@ Owls'))!
    // At home the Mudcats won 5–2, and away at the Owls lost 3–6: ours first
    // either way, not away–home.
    expect(linesOf(hawks)).includes('W 5\u20132')
    expect(linesOf(owls)).includes('L 3\u20136')
  })

  it('marks a game being played LIVE', async function () {
    await mount('live')
    const owls = rows().find(row => linesOf(row).includes('@ Owls'))!
    expect(owls.textContent).includes('LIVE')
  })

  it('says when there are no games', async function () {
    await mount('empty')
    expect(rows()).deep.equals([])
    expect(document.body.textContent).includes('No games scheduled.')
  })

  it('keeps Add Game a list gap below whatever an empty schedule shows', async function () {
    const gapAboveAdd = (): string[] => {
      const add = document.querySelector<HTMLElement>(
        '[data-testid="add-game-button"]'
      )!
      const margins: string[] = []
      for (
        let node = add.parentElement;
        node != null && margins.length < 4;
        node = node.parentElement
      )
        margins.push(getComputedStyle(node).marginTop)
      return margins
    }
    const gap = `${tsBallpark.rem(tsBallpark.spaceMdRem)}px`
    const again = async (): Promise<void> => {
      await act(async () => {
        root?.unmount()
      })
      document.body.innerHTML = ''
    }
    // Nothing scheduled: the empty card, then Add Game a gap below it.
    await mount('empty', 'schedule', fixtureClient('empty'), () => {})
    expect(document.body.textContent).includes('No games scheduled.')
    expect(gapAboveAdd(), 'under the empty card').to.include(gap)
    await again()
    // A failed read: Retry, then Add Game a gap below it.
    const failing = Object.assign(fixtureClient('empty'), {
      teamGamesPage: async () => {
        throw new Error('offline')
      }
    })
    await mount('empty', 'schedule', failing, () => {})
    for (
      let turn = 0;
      turn < 50 &&
      document.querySelector('[data-testid="paged-list-empty-failed"]') == null;
      turn++
    )
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 10))
      })
    expect(
      document.querySelector('[data-testid="paged-list-empty-failed"]'),
      'Retry'
    ).not.equals(null)
    expect(gapAboveAdd(), 'under Retry').to.include(gap)
  })
})

describe('a team’s schedule, a page at a time', function () {
  /** An upcoming game with replies to answer, among the rest. */
  const answering = (games: Array<Record<string, unknown>>): unknown[] =>
    games.map(game =>
      game.status === 'scheduled'
        ? { ...game, playerRsvps: { yes: 0, unknown: 1, no: 0 } }
        : game
    )
  const attendee = {
    userId: userIdOfGumbo(102),
    gumboId: 102,
    name: 'Babe R',
    response: null,
    canReply: true,
    isPlayer: true,
    isTeamParticipant: true,
    avatarUrl: null
  }

  it('asks for the next game, and opens on the row the server names', async function () {
    const asked: Array<GamesPageQuery | undefined> = []
    const client = fixtureClient()
    const reads = client.teamGamesPage.bind(client)
    client.teamGamesPage = async (id, query) => {
      asked.push(query)
      return await reads(id, query)
    }
    await mount('normal', 'schedule', client)
    expect(asked).deep.includes({ around: 'next', order: 'asc' })
    const { anchorKey, alwaysRenderKeys, data } = listProps() as unknown as {
      anchorKey: string
      alwaysRenderKeys: string[]
      data: GameSummary[]
    }
    const next = data.findIndex(game => game.id === anchorKey)
    expect(linesOf(rows()[next])).includes(NEXT_ROW)
    expect(alwaysRenderKeys[0]).equals(anchorKey)
    expect(rowsKeptDrawn(data, anchorKey, 800)).deep.equals(
      data.slice(next, next + 7).map(game => game.id)
    )
    expect(rowsKeptDrawn(data, null, 800)).equals(undefined)
  })

  it('tells the pinned head where the row is, on a phone', async function () {
    const heard: number[] = []
    const client = fixtureClient()
    const list = { current: undefined as PagedRows<GameSummary> | undefined }
    function Rows(): React.ReactElement {
      list.current = usePagedList<GameSummary>({
        listKey: 'rows',
        keyOf: game => game.id,
        read: async cursor =>
          await client.teamGamesPage(
            TEAM_ID,
            cursor == null ? { around: 'next' } : { cursor }
          )
      })
      return (
        <Screen pagedList>
          <ScheduleRows
            client={client}
            list={list.current}
            teamId={TEAM_ID}
            nonMemberView={false}
            nextRow={{
              handleLayout: event => {
                heard.push(event.nativeEvent.layout.y)
              }
            }}
            onOpen={() => undefined}
          />
        </Screen>
      )
    }
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root?.render(
        <ThemeProvider>
          <Rows />
        </ThemeProvider>
      )
      await delay(20)
    })
    await act(async () => {
      reportAnchor(420)
    })
    expect(heard).deep.equals([420])
  })

  it('eases Add Game out and in with the role that has it, and tells the page of each', async function () {
    const motion = preferMotion(false)
    const layout = layOutEach(() => 40)
    const phone = onPhone()
    try {
      const told: Array<[number, number]> = []
      const client = fixtureClient('empty')
      function Rows(props: { onCreateGame?: () => void }): React.ReactElement {
        const list = usePagedList<GameSummary>({
          listKey: 'rows',
          keyOf: game => game.id,
          read: async () => await client.teamGamesPage(TEAM_ID)
        })
        return (
          <Screen pagedList>
            <ScheduleRows
              client={client}
              list={list}
              teamId={TEAM_ID}
              nonMemberView={false}
              nextRow={{}}
              onOpen={() => undefined}
              onCreateGame={props.onCreateGame}
            />
          </Screen>
        )
      }
      const tell = (change: number, ms: number): void => {
        told.push([change, ms])
      }
      host = document.createElement('div')
      document.body.appendChild(host)
      root = createRoot(host)
      const draw = async (onCreateGame?: () => void): Promise<void> => {
        await act(async () => {
          root?.render(
            <ThemeProvider>
              <ContentEase.Provider value={tell}>
                <Rows onCreateGame={onCreateGame} />
              </ContentEase.Provider>
            </ThemeProvider>
          )
        })
      }
      const rest = async (): Promise<void> => {
        await act(async () => {
          await delay(700)
        })
      }
      const add = (): Element | null =>
        document.querySelector('[data-testid="add-game-button"]')
      await draw(() => undefined)
      await rest()
      expect(add()).not.equals(null)
      told.length = 0
      // The role is taken: still drawn, out of reach, the page told at once.
      await draw()
      expect(add()?.closest('[aria-hidden="true"]') == null).equals(false)
      expect(told).deep.equals([[-40, 400]])
      await rest()
      expect(add()).equals(null)
      // And given again.
      told.length = 0
      await draw(() => undefined)
      await rest()
      expect(add()?.closest('[aria-hidden="true"]') == null).equals(true)
      expect(told.map(([change]) => change)).deep.equals([40])
    } finally {
      phone()
      layout()
      motion()
    }
  })

  /** The fixture's rows, a few at a time. */
  const paging = (limit = 3, client = fixtureClient()): TeamStationClient => {
    const reads = client.teamGamesPage.bind(client)
    client.teamGamesPage = async (id, query) =>
      await reads(id, { ...query, limit })
    return client
  }

  it('walks up to older rows and down to later ones as the list reports its ends', async function () {
    await mount('normal', 'schedule', paging())
    await act(async () => {
      reachStart()
      await delay(10)
    })
    expect(linesOf(rows()[0])).includes(FIRST_ROW)
    await act(async () => {
      reachEnd()
      await delay(10)
    })
    expect(linesOf(rows().at(-1)!)).includes(LAST_ROW)
  })

  it('offers Retry above the first row when an older page fails', async function () {
    const client = paging()
    await mount('normal', 'schedule', client)
    const opening = rows().map(row => row.textContent)
    const reads = client.teamGamesPage.bind(client)
    client.teamGamesPage = async () => {
      throw new Error('Schedule offline')
    }
    await act(async () => {
      reachStart()
      await delay(10)
    })
    expect(rows().map(row => row.textContent)).deep.equals(opening)
    const start = document.querySelector(
      '[data-testid="paged-list-start-failed"]'
    )!
    expect(start.textContent).includes('Could not load more')
    expect(
      start.compareDocumentPosition(rows()[0]) &
        window.Node.DOCUMENT_POSITION_FOLLOWING
    ).not.equals(0)
    expect(
      document.querySelector('[data-testid="paged-list-end-failed"]')
    ).equals(null)
    client.teamGamesPage = reads
    const retry = [
      ...start.querySelectorAll<HTMLElement>('[role="button"]')
    ].find(node => node.textContent === 'Retry')!
    await act(async () => {
      retry.click()
      await delay(10)
    })
    expect(linesOf(rows()[0])).includes(FIRST_ROW)
    expect(
      document.querySelector('[data-testid="paged-list-start-failed"]')
    ).equals(null)
  })

  it('reads on through the library as it reports its end', async function () {
    const recorded = fixtureClient('normal', games =>
      games.map(game => ({ ...game, videoCount: 1 }))
    )
    await mount('normal', 'videos', paging(10, recorded))
    const held = (): number =>
      (listProps() as unknown as { data: unknown[] }).data.length
    const first = held()
    await act(async () => {
      reachEnd()
      await delay(10)
    })
    expect(held()).greaterThan(first)
  })

  it('holds an answer in the list, so a row drawn afresh shows it', async function () {
    const client = fixtureClient('normal', answering)
    client.eventInfo = (async () => ({
      replyUserIds: [attendee.userId],
      attendees: [attendee]
    })) as unknown as TeamStationClient['eventInfo']
    client.saveRsvp = async (_id, userId, response) => ({ userId, response })
    await mount('normal', 'schedule', client)
    const { data } = listProps() as unknown as {
      data: Array<{ id: string; playerRsvps?: { yes: number } }>
    }
    const game = data.find(row => row.playerRsvps != null)!
    const press = async (id: string): Promise<void> => {
      await act(async () => {
        document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!.click()
        await delay(10)
      })
    }
    await press(`schedule-rsvp-control-${game.id}`)
    await press(`event-rsvp-${attendee.userId}-0`)
    await act(async () => {
      ;[...document.querySelectorAll<HTMLElement>('[role="button"]')]
        .find(button => button.textContent === 'Done')!
        .click()
      await delay(10)
    })
    const after = (
      listProps() as unknown as {
        data: Array<{ id: string; playerRsvps: { yes: number } }>
      }
    ).data.find(row => row.id === game.id)!
    expect(after.playerRsvps).deep.equals({ yes: 1, unknown: 0, no: 0 })
  })
})

describe('a team’s tabs, each started under the pills', function () {
  /** The page's scroll offset, as the stubbed scroller keeps it. */
  let scrollTop = 0
  const ROW = 100
  const VIEWPORT = 400
  const original = {
    // eslint-disable-next-line @typescript-eslint/unbound-method -- restored onto the prototype it came from
    rect: HTMLElement.prototype.getBoundingClientRect,
    scrollTop: Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop'),
    clientHeight: Object.getOwnPropertyDescriptor(
      Element.prototype,
      'clientHeight'
    )
  }
  const scrolls = (node: Element): boolean =>
    ['auto', 'scroll'].includes(getComputedStyle(node).overflowY)

  beforeEach(function () {
    scrollTop = 0
    // jsdom lays nothing out: each schedule row stands ROW below the last,
    // what holds them ends with the last, and everything else sits at the top.
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      const games = [
        ...document.querySelectorAll('[data-testid="scheduleGame"]')
      ]
      const at = games.indexOf(this)
      if (at < 0 && games.length > 0 && this.contains(games[0]))
        return {
          top: 0,
          bottom: games.length * ROW,
          height: games.length * ROW
        } as unknown as DOMRect
      if (at < 0) return original.rect.call(this)
      return {
        top: at * ROW,
        bottom: at * ROW + ROW,
        height: ROW
      } as unknown as DOMRect
    }
    Object.defineProperty(Element.prototype, 'scrollTop', {
      configurable: true,
      get(this: Element) {
        return scrolls(this) ? scrollTop : 0
      },
      set(this: Element, y: number) {
        if (scrolls(this)) scrollTop = y
      }
    })
    Object.defineProperty(Element.prototype, 'clientHeight', {
      configurable: true,
      get(this: Element) {
        return scrolls(this) ? VIEWPORT : 0
      }
    })
  })

  afterEach(function () {
    HTMLElement.prototype.getBoundingClientRect = original.rect
    for (const key of ['scrollTop', 'clientHeight'] as const) {
      const descriptor = original[key]
      if (descriptor != null)
        Object.defineProperty(Element.prototype, key, descriptor)
    }
  })

  const tap = async (label: string): Promise<void> => {
    const pill = [
      ...document.querySelectorAll<HTMLElement>('[role="tab"]')
    ].find(node => (node.textContent ?? '').startsWith(label))
    expect(pill, label).not.equals(undefined)
    await act(async () => {
      pill!.click()
      await delay(10)
    })
  }

  it('opens the schedule at its next game, and other tabs at their top', async function () {
    await mount('normal', 'videos')
    expect(scrollTop).equals(0)
    await tap('Schedule')
    // vs Falcons is the ninth game.
    expect(scrollTop).equals(8 * ROW)
    await tap('Videos')
    expect(scrollTop).equals(0)
  })

  it('opens the schedule at a practice or other event when it is the next thing on it', async function () {
    for (const [eventType, title] of [
      ['practice', 'Morning drills'],
      ['other', 'Team dinner']
    ] as const) {
      await mount(
        'normal',
        'schedule',
        fixtureClient('normal', games => [
          ...games,
          {
            ...games[0],
            id: `tev_next_${eventType}`,
            eventKind: 'event',
            eventType,
            title,
            awayTeamId: '',
            awayTeamName: '',
            status: 'scheduled',
            homeScore: null,
            awayScore: null,
            videoCount: 0,
            // Two days out: before vs Falcons, a week out.
            startAt: new Date(NOW + 2 * 86_400_000).toISOString()
          }
        ])
      )
      expect(linesOf(rows()[8]).join(' ')).includes(
        eventType === 'practice' ? 'Practice' : title
      )
      expect(scrollTop, eventType).equals(8 * ROW)
      await act(async () => {
        root?.unmount()
      })
      root = undefined
      host?.remove()
      host = undefined
      scrollTop = 0
    }
  })

  it('opens at the next game on first load when the address says schedule', async function () {
    await mount('normal', 'schedule')
    expect(scrollTop).equals(8 * ROW)
  })

  it('opens a finished division toward its last game, with no room under it', async function () {
    await mount('over', 'schedule')
    // The last game is the anchor, but the page stops where that game rests
    // just above the nav bar: no further, so the games before it still show.
    expect(scrollTop)
      .greaterThan(9 * ROW)
      .and.lessThan(13 * ROW)
  })

  it('scrolls a schedule that fits on the screen not at all', async function () {
    await mount(
      'normal',
      'schedule',
      fixtureClient('normal', games => games.slice(7, 9))
    )
    expect(rows()).length(2)
    expect(scrollTop).equals(0)
  })

  it('opens an empty schedule at its top', async function () {
    await mount('empty', 'schedule')
    expect(scrollTop).equals(0)
  })

  it('lays the card, the pills, the tab and its room out side by side', async function () {
    await mount('normal', 'schedule')
    // The tab is in its pill pages, which slide it when a pill changes.
    const content = document
      .querySelector('[data-testid="teamTabContent"]')!
      .closest('[data-page]')!.parentElement!
    const column = content.parentElement!
    const children = [...column.children]
    expect(children.indexOf(content)).equals(2)
    expect(children.length).equals(4)
    // The room after the tab, so it can start under the pills however short.
    expect(content.nextElementSibling).equals(children[3])
    // The pills are in the band before the tab.
    expect(children[1].querySelector('[role="tab"]')).not.equals(null)
  })
})

describe('TeamScreen’s lists, a page at a time', function () {
  /** The fixture's rows, a few at a time, with each query kept. */
  function paged(
    limit: number,
    client = fixtureClient()
  ): { client: TeamStationClient; asked: Array<GamesPageQuery | undefined> } {
    const asked: Array<GamesPageQuery | undefined> = []
    const reads = client.teamGamesPage.bind(client)
    client.teamGamesPage = async (id, query) => {
      asked.push(query)
      return await reads(id, { ...query, limit })
    }
    return { client, asked }
  }
  const YEAR = 365 * 24 * 60 * 60 * 1000
  /** Three divisions of the fixture's games, last year's, this and next. */
  const divisions = (
    games: Array<Record<string, unknown>>
  ): Array<Record<string, unknown>> =>
    [-1, 0, 1].flatMap(shift =>
      games.map(game => ({
        ...game,
        id: `${String(game.id)}_${shift + 1}`,
        startAt: new Date(
          Date.parse(String(game.startAt)) + shift * YEAR
        ).toISOString()
      }))
    )
  const held = (): string[] =>
    (listProps() as unknown as { data: GameSummary[] }).data.map(
      game => game.id
    )

  it('reads the schedule on from its cursors at both ends, and tells the head where its row is', async function () {
    let creates = 0
    const { client, asked } = paged(12, fixtureClient('normal', divisions))
    await mount('normal', 'schedule', client, () => {
      creates++
    })
    const first = held()
    asked.length = 0
    await act(async () => {
      reachEnd()
      await delay(10)
    })
    await act(async () => {
      reachStart()
      await delay(10)
    })
    expect(asked.length).greaterThanOrEqual(2)
    for (const query of asked)
      expect(Object.keys(query!)).deep.equals(['cursor'])
    expect(held().length).greaterThan(first.length)
    expect(held().indexOf(first[0])).greaterThan(0)
    await act(async () => {
      reportAnchor(240)
    })
    // The add card stays under every page read.
    const card = document.querySelector<HTMLElement>(
      '[data-testid="add-game-button"]'
    )!
    await act(async () => {
      card.click()
    })
    expect(creates).equals(1)
  })

  it('reads the library on with its video filter kept', async function () {
    const recorded = fixtureClient('normal', games =>
      divisions(games).map(game => ({ ...game, videoCount: 1 }))
    )
    const { client, asked } = paged(12, recorded)
    await mount('normal', 'videos', client)
    const first = held()
    asked.length = 0
    await act(async () => {
      reachEnd()
      await delay(10)
    })
    expect(asked).has.length(1)
    expect(asked[0]).includes({ hasVideo: true })
    expect(asked[0]!.cursor).not.equals(undefined)
    expect(held().slice(0, first.length)).deep.equals(first)
    expect(held().length).greaterThan(first.length)
  })

  for (const tab of ['schedule', 'videos'])
    it(`shows the ${tab} loading while an empty first page reads on again`, async function () {
      const client = fixtureClient()
      const laterReads = new Set<boolean>()
      client.teamGamesPage = async (_id, query) => {
        if (query?.cursor == null)
          return {
            items: [],
            nextCursor: 'more',
            prevCursor: null,
            anchorId: null,
            counts: null
          }
        // Each list's first read on fails; the one it asks for again hangs.
        const videos = query.hasVideo === true
        if (!laterReads.has(videos)) {
          laterReads.add(videos)
          throw new Error('No answer')
        }
        return await new Promise(() => undefined)
      }
      await mount('normal', tab, client)
      const loadingNow = (): number =>
        document.querySelectorAll('[aria-label="Loading games"]').length
      expect(loadingNow()).equals(0)
      await act(async () => {
        reachEnd()
        await delay(10)
      })
      expect(loadingNow()).greaterThan(0)
    })

  it('empties both lists and says why when the team is refused', async function () {
    const client = fixtureClient()
    client.teamGamesPage = async () => {
      throw new HttpError('forbidden', 'You cannot see this team')
    }
    await mount('normal', 'schedule', client)
    expect(document.body.textContent).includes('You cannot see this team')
    expect(rows()).has.length(0)
    expect(document.body.textContent).includes('No games scheduled.')
  })

  it('keeps an answer given on a row read from a later page', async function () {
    const client = fixtureClient('normal', games =>
      divisions(games).map(game =>
        game.status === 'scheduled'
          ? { ...game, playerRsvps: { yes: 0, unknown: 1, no: 0 } }
          : game
      )
    )
    const attendee = {
      userId: userIdOfGumbo(102),
      gumboId: 102,
      name: 'Babe R',
      response: null,
      canReply: true,
      isPlayer: true,
      isTeamParticipant: true,
      avatarUrl: null
    }
    client.eventInfo = (async () => ({
      replyUserIds: [attendee.userId],
      attendees: [attendee]
    })) as unknown as TeamStationClient['eventInfo']
    client.saveRsvp = async (_id, userId, response) => ({ userId, response })
    await mount('normal', 'schedule', paged(12, client).client)
    const first = held()
    await act(async () => {
      reachEnd()
      await delay(10)
    })
    const { data } = listProps() as unknown as {
      data: Array<{ id: string; playerRsvps?: { yes: number } }>
    }
    const game = data.find(
      row => row.playerRsvps != null && !first.includes(row.id)
    )!
    expect(game).not.equals(undefined)
    const press = async (id: string): Promise<void> => {
      await act(async () => {
        document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!.click()
        await delay(10)
      })
    }
    await press(`schedule-rsvp-control-${game.id}`)
    await press(`event-rsvp-${attendee.userId}-0`)
    await act(async () => {
      ;[...document.querySelectorAll<HTMLElement>('[role="button"]')]
        .find(button => button.textContent === 'Done')!
        .click()
      await delay(10)
    })
    const after = (
      listProps() as unknown as {
        data: Array<{ id: string; playerRsvps: { yes: number } }>
      }
    ).data.find(row => row.id === game.id)!
    expect(after.playerRsvps).deep.equals({ yes: 1, unknown: 0, no: 0 })
  })
})

describe('a team’s schedule with no signal', function () {
  let dir: string
  let executors: Array<ReturnType<typeof nodeSqliteExecutor>>

  beforeEach(function () {
    dir = mkdtempSync(join(tmpdir(), 'teamstation-team-'))
    executors = []
  })
  afterEach(async function () {
    for (const executor of executors) await executor.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('is the team’s stored schedule and roster when those requests fail offline', async function () {
    const net = { offline: false, calls: [] as string[] }
    const client = new CachingClient({
      baseUrl: 'http://x/api/v1',
      fetch: async (url: unknown) => {
        const path = String(url).replace('http://x/api/v1', '')
        net.calls.push(path)
        if (net.offline) throw new TypeError('Load failed')
        const answer = teamScheduleAnswer('GET', `/api/v1${path}`, NOW)
        return new Response(JSON.stringify(answer.body), {
          status: answer.status
        })
      },
      openCache: async (userId, apiBaseUrl) => {
        const executor = nodeSqliteExecutor(
          join(
            dir,
            cacheFileName(
              userId,
              new URL(apiBaseUrl, 'https://app.example.test').href
            )
          )
        )
        executors.push(executor)
        return await openCacheStore(executor)
      }
    })
    client.openFor('usr_1')
    await mount('normal', 'schedule', client)
    const online = rows().map(linesOf)
    expect(online.length).greaterThan(0)
    expect(
      net.calls.some(path => path.startsWith(`/teams/${TEAM_ID}/roster`))
    ).equals(true)
    await act(async () => {
      root?.unmount()
    })
    host?.remove()

    net.offline = true
    net.calls.length = 0
    await mount('normal', 'schedule', client)
    expect(client.offline).equals(true)
    expect(rows().map(linesOf)).deep.equals(online)
    // The schedule did not throw the roster away: it was asked for too.
    expect(
      net.calls.some(path => path.startsWith(`/teams/${TEAM_ID}/roster`))
    ).equals(true)
    expect(document.body.textContent).not.includes('Retry')
  })
})

describe('a team opened before, with every request held', function () {
  let dir: string
  let executors: Array<ReturnType<typeof nodeSqliteExecutor>>

  beforeEach(function () {
    dir = mkdtempSync(join(tmpdir(), 'teamstation-held-'))
    executors = []
  })
  afterEach(async function () {
    for (const executor of executors) await executor.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('paints its pills, schedule and roster from the phone, no request settled', async function () {
    const net = { held: false, sent: [] as string[], settled: 0 }
    const client = new CachingClient({
      baseUrl: 'http://x/api/v1',
      fetch: async (url: unknown) => {
        const path = String(url).replace('http://x/api/v1', '')
        net.sent.push(path)
        // No signal: the request goes and nothing ever comes back.
        if (net.held) return await new Promise<Response>(() => undefined)
        net.settled++
        const answer = teamScheduleAnswer('GET', `/api/v1${path}`, NOW)
        return new Response(JSON.stringify(answer.body), {
          status: answer.status
        })
      },
      openCache: async (userId, apiBaseUrl) => {
        const executor = nodeSqliteExecutor(
          join(
            dir,
            cacheFileName(
              userId,
              new URL(apiBaseUrl, 'https://app.example.test').href
            )
          )
        )
        executors.push(executor)
        return await openCacheStore(executor)
      }
    })
    client.openFor('usr_1')
    const open = async (tab: string): Promise<void> => {
      host = document.createElement('div')
      document.body.appendChild(host)
      root = createRoot(host)
      await act(async () => {
        root?.render(
          <ThemeProvider>
            <TeamPage
              client={client}
              id={TEAM_ID}
              initialTab={tab}
              onOpenGame={() => undefined}
            />
          </ThemeProvider>
        )
        await delay(50)
      })
    }
    const close = async (): Promise<void> => {
      await act(async () => {
        root?.unmount()
      })
      root = undefined
      host?.remove()
      host = undefined
    }
    const pills = (): string[] =>
      [...document.querySelectorAll<HTMLElement>('[role="tab"]')].map(
        tab => tab.textContent ?? ''
      )
    const players = (): boolean =>
      document.body.textContent?.includes('Nobody has been added') === false

    // Online: the team, its schedule and its roster, each read once.
    await open('schedule')
    const online = rows().map(linesOf)
    expect(online.length).greaterThan(0)
    const onlinePills = pills()
    expect(onlinePills).includes('Schedule')
    expect(net.sent).includes(`/teams/${TEAM_ID}`)
    await close()

    net.held = true
    net.sent.length = 0
    const settledBefore = net.settled
    await open('schedule')
    // Every read is out and none has answered or reached its deadline.
    expect(net.sent).includes(`/teams/${TEAM_ID}`)
    expect(
      net.sent.some(path => path.startsWith(`/teams/${TEAM_ID}/games?`))
    ).equals(true)
    expect(net.settled).equals(settledBefore)
    expect(client.offline).equals(false)
    expect(pills()).deep.equals(onlinePills)
    expect(document.body.textContent).not.includes('Loading…')
    expect(rows().map(linesOf)).deep.equals(online)
    await close()

    // The roster the phone stored shows on Team, its read still out.
    await open('team')
    expect(players()).equals(true)
    expect(document.body.textContent).not.includes('Loading…')
    await close()
  })
})
