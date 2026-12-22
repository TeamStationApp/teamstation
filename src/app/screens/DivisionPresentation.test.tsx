import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Text } from 'react-native'

import {
  asBattingRow,
  asDivisionGame,
  asDivisionSummary,
  type GamesPageQuery,
  type TeamStationClient
} from '../../common/api'
import {
  asGroupDetail,
  asPublicGroup,
  type GroupDetail
} from '../../common/publicGroups'
import type { SponsoredRow } from '../../common/sponsors/types'
import { BASEBALL_STAT_FLAGS, type StatFlags } from '../../common/statFlags'
import { userIdOfGumbo } from '../../common/userId'
import {
  chatAgeSheet,
  pillTabs,
  pressChatAge,
  TestChatAge
} from '../../test/chatAgeTesting'
import { expectSpacedRows } from '../../test/listGaps'
import { pageOfGames } from '../../test/pageOf'
import { SceneShownProvider } from '../components/sceneShown'
import { ThemeProvider } from '../theme/ThemeContext'
import { tsBallpark } from '../theme/tsBallpark'
import { DivisionPresentation } from './DivisionPresentation'

/** A division's page links to the division's chats its viewer is in. */
let root: Root | undefined

const delay = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

afterEach(async () => {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  document.body.innerHTML = ''
})

const division = asDivisionSummary({
  id: 'sea_spring',
  leagueId: null,
  name: 'Spring 2027',
  year: 2027,
  term: null,
  ageGroup: null,
  teams: 0,
  games: 0,
  videos: 0
})

/** Every read answers nothing; the division's group detail is refused. */
const client = new Proxy(
  {},
  {
    get: (_, name) =>
      name === 'group'
        ? async () => {
            throw new Error('offline')
          }
        : async () => []
  }
) as TeamStationClient

describe('entity chat division sections', function () {
  it('links to each one, and opens it', async function () {
    const opened: string[] = []
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <DivisionPresentation
            client={client}
            division={division}
            onOpenGame={() => undefined}
            onOpenTeam={() => undefined}
            chats={[{ id: 'cnv_org', title: 'Spring Org' }]}
            onOpenChat={chat => opened.push(chat.id)}
          />
        </ThemeProvider>
      )
      await delay(20)
    })
    expect(document.querySelector('[data-testid="entity-chats"]')).equals(null)
    await act(async () => {
      document
        .querySelector<HTMLElement>('[role="tab"][aria-label="Chats"]')!
        .click()
    })
    const link = document.querySelector<HTMLElement>(
      '[role="button"][aria-label="Open Spring Org"]'
    )
    expect(link, 'the chat’s link').not.equals(null)
    await act(async () => {
      link!.click()
      await delay(10)
    })
    expect(opened).deep.equals(['cnv_org'])
  })

  it('draws no links without a way to open them', async function () {
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <DivisionPresentation
            client={client}
            division={division}
            onOpenGame={() => undefined}
            onOpenTeam={() => undefined}
            chats={[{ id: 'cnv_org', title: 'Spring Org' }]}
          />
        </ThemeProvider>
      )
      await delay(20)
    })
    expect(
      document.querySelector('[role="button"][aria-label="Open Spring Org"]')
    ).equals(null)
  })

  it('keeps the Chats pill while chat is locked, and Not Now leaves a Chats address for the default tab', async function () {
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    for (const access of ['ask', 'blocked'] as const) {
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <TestChatAge key={access} access={access}>
              <DivisionPresentation
                client={client}
                division={division}
                onOpenGame={() => undefined}
                onOpenTeam={() => undefined}
                initialTab="chats"
                chats={[{ id: 'cnv_org', title: 'Spring Org' }]}
                onOpenChat={() => undefined}
              />
            </TestChatAge>
          </ThemeProvider>
        )
        await delay(20)
      })
      expect(pillTabs().labels).includes('Chats')
      expect(chatAgeSheet(), access).not.equals(null)
      expect(document.querySelector('[data-testid="entity-chat-list"]')).equals(
        null
      )
      await act(async () => {
        pressChatAge(access === 'ask' ? 'close' : 'ok')
        await delay(20)
      })
      expect(chatAgeSheet()).equals(null)
      expect(pillTabs().selected).not.equals('Chats')
    }
  })
})

describe('a division’s stats tables by the games’ rules', function () {
  const IPRIDE: StatFlags = {
    stealing: false,
    hitBatter: false,
    bunting: false,
    balk: false,
    wildPitch: false,
    illegalPitch: true,
    homeRunLimit: true,
    sacrificeSlap: true,
    mba: true
  }
  const batting = asBattingRow({
    userId: userIdOfGumbo(41),
    shortName: 'Casey M',
    teamId: 'tem_hawks',
    pa: 4,
    ab: 4,
    h: 2,
    singles: 2,
    doubles: 0,
    triples: 0,
    hr: 0,
    bb: 0,
    k: 1,
    hbp: 0,
    rbi: 0,
    rates: { avg: 0.5, mba: 0.75 }
  })

  async function statsUnder(statFlags?: StatFlags): Promise<string> {
    const stats = new Proxy(
      {},
      {
        get: (_, name) =>
          name === 'divisionStats'
            ? async (divisionId: string) => ({
                divisionId,
                ...(statFlags == null ? {} : { statFlags }),
                batting: [batting],
                pitching: []
              })
            : name === 'group'
              ? async () => {
                  throw new Error('offline')
                }
              : async () => []
      }
    ) as TeamStationClient
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <DivisionPresentation
            client={stats}
            division={division}
            initialTab="stats"
            onOpenGame={() => undefined}
            onOpenTeam={() => undefined}
          />
        </ThemeProvider>
      )
      await delay(20)
    })
    return document.body.textContent ?? ''
  }

  it('takes its columns and key from the division’s flags', async function () {
    const text = await statsUnder(IPRIDE)
    expect(text).includes('MBA').and.includes('.750')
    expect(text).includes('MBA - Modified batting average')
    expect(text).not.includes('SB%')
  })

  it('draws Baseball’s columns for Baseball’s flags, and for an older server’s answer without any', async function () {
    for (const flags of [BASEBALL_STAT_FLAGS, undefined]) {
      const text = await statsUnder(flags)
      expect(text).includes('SB%').and.not.includes('MBA')
      await act(async () => {
        root?.unmount()
      })
      document.body.innerHTML = ''
    }
  })
})

describe('U34 a division’s sponsored rows', function () {
  const games = [
    asDivisionGame({
      id: 'gam_one',
      homeTeamId: 'tem_sox',
      awayTeamId: 'tem_yanks',
      homeTeamName: 'Sox',
      awayTeamName: 'Yanks',
      homeTeamExternal: false,
      awayTeamExternal: false,
      divisionId: 'sea_spring',
      startAt: '2027-04-03T17:00:00.000Z',
      venue: 'Field One',
      status: 'scheduled',
      homeScore: null,
      awayScore: null,
      ingestStatus: 'none',
      videoCount: 0,
      durationSec: null,
      posterUrl: null,
      homeLogoUrl: null,
      awayLogoUrl: null,
      isLive: false,
      externalIds: []
    })
  ]
  games.push({
    ...games[0],
    id: 'gam_two',
    startAt: '2027-04-17T17:00:00.000Z',
    venue: 'Field Two'
  })
  const rows: SponsoredRow[] = [
    {
      id: 'srw_al',
      leagueId: 'lea_al',
      logoUrl: '',
      backgroundUrl: '',
      title: 'Harbor Bakery',
      message: 'Fresh bread after games.',
      url: 'https://example.test/bread',
      textColor: 'dark',
      startsAt: '2027-04-10T17:00:00.000Z'
    },
    {
      id: 'srw_nl',
      leagueId: 'lea_nl',
      logoUrl: '',
      backgroundUrl: '',
      title: 'Old Diner',
      message: 'Breakfast all day.',
      url: 'https://example.test/diner',
      textColor: 'white',
      startsAt: '2026-01-01T17:00:00.000Z'
    }
  ]

  /** The division's Schedule on `when`, its reads recorded. */
  async function schedule(
    when: 'upcoming' | 'all',
    publicDetail?: GroupDetail,
    scheduleActions?: React.ReactNode
  ): Promise<unknown[]> {
    const asked: unknown[] = []
    const reads = {
      group: async () => {
        throw new Error('offline')
      },
      divisionGamesPage: async (_id: string, query: GamesPageQuery) =>
        pageOfGames(games, query),
      publicGamesPage: async (
        _kind: string,
        _id: string,
        query: GamesPageQuery
      ) =>
        pageOfGames(
          games.map(game => ({
            ...game,
            homeTeam: { id: game.homeTeamId, name: game.homeTeamName },
            awayTeam: { id: game.awayTeamId, name: game.awayTeamName }
          })),
          query
        ),
      sponsorRows: async (query: unknown) => {
        asked.push(query)
        return rows
      }
    }
    const divisionClient = new Proxy(reads, {
      get: (target, name) =>
        (target as Record<string | symbol, unknown>)[name] ?? (async () => [])
    }) as unknown as TeamStationClient
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <DivisionPresentation
            client={divisionClient}
            division={division}
            publicDetail={publicDetail}
            initialTab="schedule"
            initialWhen={when}
            onOpenGame={() => undefined}
            onOpenTeam={() => undefined}
            scheduleActions={scheduleActions}
          />
        </ThemeProvider>
      )
      await delay(30)
    })
    return asked
  }
  const order = (...texts: string[]): number[] => {
    const page = document.body.textContent ?? ''
    return texts.map(each => page.indexOf(each))
  }

  it('places every league’s rows among All’s games, newest first', async function () {
    const asked = await schedule('all')
    expect(asked).deep.equals([{ division: 'sea_spring' }])
    const places = order('Field Two', 'Harbor Bakery', 'Field One', 'Old Diner')
    expect(places[0]).greaterThan(-1)
    expect([...places].sort((a, b) => a - b)).deep.equals(places)
  })

  it('badges a final forfeit among its rows as one, not as its official scores alone', async function () {
    const kept = games[1]
    games[1] = {
      ...kept,
      status: 'final',
      homeScore: 7,
      awayScore: 0,
      officialResult: {
        kind: 'forfeit',
        forfeitingTeamId: kept.awayTeamId,
        homeScore: 7,
        awayScore: 0,
        doubleForfeit: null
      }
    }
    try {
      await schedule('all')
      expect(document.body.textContent).includes('FORFEIT 7\u20130')
      expect(document.body.textContent).not.includes('0\u20137')
    } finally {
      games[1] = kept
    }
  })

  it('spaces its cards a gap apart, with nothing after the last', async function () {
    await schedule('all')
    expectSpacedRows(
      [
        ...document.querySelectorAll(
          '[data-testid="division-game-cell"], [data-testid="sponsored-row-cell"]'
        )
      ],
      tsBallpark.spaceLgRem
    )
  })

  it('ends a member’s schedule at its last card, and keeps a manager’s actions a gap below it', async function () {
    const gapped = (): HTMLElement[] =>
      [...document.querySelectorAll<HTMLElement>('div')].filter(
        node =>
          getComputedStyle(node).marginTop ===
          `${tsBallpark.rem(tsBallpark.spaceLgRem)}px`
      )
    // GroupScreen hands a member or visitor `false` for the actions.
    await schedule('all', undefined, false)
    expect(gapped()).deep.equals([])
    await act(async () => {
      root?.unmount()
    })
    document.body.innerHTML = ''
    await schedule('all', undefined, <Text>Create Game</Text>)
    const kept = gapped()
    expect(kept).has.length(1)
    expect(kept[0].textContent).equals('Create Game')
  })

  it('keeps Upcoming to rows still ahead, soonest first', async function () {
    await schedule('upcoming')
    const places = order('Field One', 'Harbor Bakery', 'Field Two')
    expect(places[0]).greaterThan(-1)
    expect([...places].sort((a, b) => a - b)).deep.equals(places)
    expect(document.body.textContent).not.includes('Old Diner')
  })

  it('reads a visitor’s rows as the public page', async function () {
    const asked = await schedule(
      'all',
      asGroupDetail({
        group: asPublicGroup({
          id: 'sea_spring',
          kind: 'division',
          name: 'Spring 2027',
          imageUrl: null,
          locality: null
        }),
        parents: [],
        children: [],
        participatingDivisions: [],
        competingTeams: [],
        staff: [],
        games: [],
        nonMemberView: false,
        canManage: false,
        canViewPrivate: false
      })
    )
    expect(asked).deep.equals([{ division: 'sea_spring', public: true }])
    expect(document.body.textContent).includes('Harbor Bakery')
  })
})

describe("a division's season row", function () {
  function presentation(
    shown: typeof division,
    read: TeamStationClient,
    onOpenSeason?: (id: string) => void,
    onShow = true
  ): React.ReactElement {
    return (
      <ThemeProvider>
        <SceneShownProvider value={onShow}>
          <DivisionPresentation
            client={read}
            division={shown}
            onOpenGame={() => undefined}
            onOpenTeam={() => undefined}
            onOpenSeason={onOpenSeason}
          />
        </SceneShownProvider>
      </ThemeProvider>
    )
  }
  async function show(
    shown: typeof division,
    read: TeamStationClient = client,
    onOpenSeason?: (id: string) => void
  ): Promise<void> {
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(presentation(shown, read, onOpenSeason))
      await delay(20)
    })
  }
  const seasonRow = (): HTMLElement | null =>
    document.querySelector<HTMLElement>('[aria-label^="Open season "]')
  /** The division's own read: its league, and the season it is in now. */
  const reading = (
    season: () => { id: string; name: string }
  ): TeamStationClient =>
    new Proxy(
      {},
      {
        get: (_, name) =>
          name === 'group'
            ? async () =>
                asGroupDetail({
                  group: asPublicGroup({
                    id: 'sea_spring',
                    kind: 'division',
                    name: 'C',
                    imageUrl: null,
                    locality: null,
                    leagueId: 'lea_demo',
                    season: season()
                  }),
                  parents: [
                    asPublicGroup({
                      id: 'lea_demo',
                      kind: 'league',
                      name: 'Demo League',
                      imageUrl: null,
                      locality: null
                    })
                  ],
                  children: [],
                  participatingDivisions: [],
                  competingTeams: [],
                  staff: [],
                  games: [],
                  nonMemberView: false,
                  canManage: false,
                  canViewPrivate: true
                })
            : async () => []
      }
    ) as TeamStationClient

  it("shows a member's division its season under its name, and opens it", async function () {
    const opened: string[] = []
    // The division's own read names its league, whose emblem the row shows.
    const read = new Proxy(
      {},
      {
        get: (_, name) =>
          name === 'group'
            ? async () =>
                asGroupDetail({
                  group: asPublicGroup({
                    id: 'sea_spring',
                    kind: 'division',
                    name: 'C',
                    imageUrl: null,
                    locality: null,
                    season: { id: 'szn_spring', name: 'Spring 2027' }
                  }),
                  parents: [
                    asPublicGroup({
                      id: 'lea_demo',
                      kind: 'league',
                      name: 'Demo League',
                      imageUrl: null,
                      locality: null
                    })
                  ],
                  children: [],
                  participatingDivisions: [],
                  competingTeams: [],
                  staff: [],
                  games: [],
                  nonMemberView: false,
                  canManage: false,
                  canViewPrivate: true
                })
            : async () => []
      }
    ) as TeamStationClient
    await show(
      {
        ...division,
        name: 'C',
        leagueId: 'lea_demo',
        // Even named as the division, the row shows: it opens the season.
        season: { id: 'szn_spring', name: 'Spring 2027' }
      },
      read,
      id => opened.push(id)
    )
    const row = seasonRow()
    expect(row?.getAttribute('aria-label')).equals('Open season Spring 2027')
    // Under the name, with the league's initials on its tile.
    const words = document.body.textContent ?? ''
    expect(words.indexOf('C')).lessThan(words.indexOf('Spring 2027'))
    expect(row?.textContent).includes('DL')
    await act(async () => {
      row!.click()
      await delay(10)
    })
    expect(opened).deep.equals(['szn_spring'])
  })

  it('follows a move to another season when it is shown again', async function () {
    const opened: string[] = []
    const summary = {
      ...division,
      name: 'C',
      leagueId: 'lea_demo',
      season: { id: 'szn_spring', name: 'Spring 2027' }
    }
    let now = { id: 'szn_spring', name: 'Spring 2027' }
    const read = reading(() => now)
    await show(summary, read, id => opened.push(id))
    expect(seasonRow()?.getAttribute('aria-label')).equals(
      'Open season Spring 2027'
    )
    // Covered, the division moved into Summer 2027, then Back to it.
    await act(async () => {
      root!.render(presentation(summary, read, id => opened.push(id), false))
    })
    now = { id: 'szn_summer', name: 'Summer 2027' }
    await act(async () => {
      root!.render(presentation(summary, read, id => opened.push(id), true))
      await delay(20)
    })
    const row = seasonRow()
    expect(row?.getAttribute('aria-label')).equals('Open season Summer 2027')
    await act(async () => {
      row!.click()
      await delay(10)
    })
    expect(opened).deep.equals(['szn_summer'])
  })

  it('names the season without opening it when there is nowhere to go', async function () {
    await show({ ...division, season: { id: 'szn_spring', name: 'Spring' } })
    expect(seasonRow()).equals(null)
    expect(document.body.textContent).includes('Spring')
  })

  it('shows nothing for a division with no season', async function () {
    await show({ ...division, season: null }, client, () => undefined)
    expect(seasonRow()).equals(null)
  })
  it("reads the season row as the season's, and grows it in when a re-read gives one", async function () {
    const summary = {
      ...division,
      name: 'C',
      leagueId: 'lea_demo',
      season: null
    }
    let now: { id: string; name: string } | null = null
    const read = reading(() => now as { id: string; name: string })
    await show(summary, read, () => undefined)
    expect(seasonRow()).equals(null)
    await act(async () => {
      root!.render(presentation(summary, read, () => undefined, false))
    })
    now = { id: 'szn_spring', name: 'Spring 2027' }
    await act(async () => {
      root!.render(presentation(summary, read, () => undefined, true))
      await delay(20)
    })
    expect(seasonRow()?.textContent).includes('Spring 2027 • Season')
    expect(
      document.querySelector('[data-testid="hero-kind-pill"]')?.textContent
    ).equals('Division')
  })
})

describe("a division's Orgs tab", function () {
  const orgsSummary = {
    ...division,
    name: 'C',
    leagueId: 'lea_demo',
    season: { id: 'szn_spring', name: 'Spring 2027' }
  }
  /** The division's own read: its league and season, or a refusal. */
  const reads = (answer: 'league' | 'refused' | 'held'): TeamStationClient =>
    new Proxy(
      {},
      {
        get: (_, name) =>
          name === 'group'
            ? async () => {
                if (answer === 'refused') throw new Error('offline')
                if (answer === 'held') return await new Promise(() => {})
                return asGroupDetail({
                  group: asPublicGroup({
                    id: 'sea_spring',
                    kind: 'division',
                    name: 'C',
                    imageUrl: null,
                    locality: null,
                    leagueId: 'lea_demo',
                    season: { id: 'szn_spring', name: 'Spring 2027' }
                  }),
                  parents: [
                    asPublicGroup({
                      id: 'lea_demo',
                      kind: 'league',
                      name: 'Demo League',
                      imageUrl: null,
                      locality: null
                    })
                  ],
                  children: [],
                  participatingDivisions: [],
                  competingTeams: [],
                  staff: [],
                  games: [],
                  nonMemberView: false,
                  canManage: false,
                  canViewPrivate: true
                })
              }
            : async () => []
      }
    ) as TeamStationClient
  async function open(
    shown: typeof division,
    read: TeamStationClient,
    initialTab?: string,
    opened: string[] = []
  ): Promise<void> {
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <SceneShownProvider value>
            <DivisionPresentation
              client={read}
              division={shown}
              initialTab={initialTab}
              onOpenGame={() => undefined}
              onOpenTeam={() => undefined}
              onOpenSeason={id => opened.push(`season ${id}`)}
              onOpenLeague={id => opened.push(`league ${id}`)}
            />
          </SceneShownProvider>
        </ThemeProvider>
      )
      await delay(20)
    })
  }
  const click = async (label: string): Promise<void> => {
    const node = document.querySelector<HTMLElement>(`[aria-label="${label}"]`)
    expect(node, label).not.equals(null)
    await act(async () => {
      node!.click()
      await delay(10)
    })
  }

  it('comes last for a division with a league, and opens on its address', async function () {
    const opened: string[] = []
    await open(orgsSummary, reads('league'), 'orgs', opened)
    const tabs = pillTabs()
    expect(tabs.labels.at(-1)).equals('Orgs')
    expect(tabs.selected).equals('Orgs')
    const words = document.body.textContent ?? ''
    expect(words.indexOf('PARENT LEAGUE')).lessThan(
      words.indexOf('PARENT SEASON')
    )
    await click('Demo League')
    await click('Spring 2027, Season')
    expect(opened).deep.equals(['league lea_demo', 'season szn_spring'])
  })

  it('has none for a division with no league', async function () {
    await open({ ...division, season: null }, client, 'orgs')
    expect(pillTabs().labels).not.includes('Orgs')
  })

  it('draws no league row while its read is out, or once it failed', async function () {
    await open(orgsSummary, reads('held'), 'orgs')
    expect(document.body.textContent).not.includes('PARENT LEAGUE')
    expect(document.body.textContent).includes('PARENT SEASON')
    await act(async () => {
      root?.unmount()
    })
    await open({ ...orgsSummary, season: null }, reads('refused'), 'orgs')
    expect(document.body.textContent).not.includes('PARENT LEAGUE')
    expect(document.body.textContent).includes('No organizations you can see')
  })
})
