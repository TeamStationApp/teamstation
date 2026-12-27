import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Text } from 'react-native'

import {
  asBattingRow,
  asDivisionGame,
  asDivisionSummary,
  asStandingsRow,
  asTeamSummary,
  type GamesPageQuery,
  type TeamStationClient,
  type TeamSummary
} from '../../common/api'
import {
  asGroupDetail,
  asPublicGroup,
  type GroupDetail
} from '../../common/publicGroups'
import { COALESCE_MS } from '../../common/screenScope'
import type { SponsoredRow } from '../../common/sponsors/types'
import {
  chatAgeSheet,
  pillTabs,
  pressChatAge,
  TestChatAge
} from '../../test/chatAgeTesting'
import { CoverableScene, coverAndReveal } from '../../test/coverableScene'
import { leaves, standing, standingText } from '../../test/fadingCopy'
import { FakeScopeSocket } from '../../test/fakeScreenScope'
import { propsAbove, propsOf } from '../../test/fiberProps'
import { heroSlugLines } from '../../test/heroSlugTesting'
import { expectSpacedRows } from '../../test/listGaps'
import { motionSettled } from '../../test/motionTesting'
import { movedViews, movingEverything, standStill } from '../../test/movedViews'
import { pageOfGames } from '../../test/pageOf'
import { EasedHeader } from '../components/EasedHeader'
import { Expanding } from '../components/Expanding'
import { FollowButton } from '../components/FollowButton'
import { ManageGear } from '../components/ManageGear'
import { SceneShownProvider } from '../components/sceneShown'
import { StateCrossFade } from '../components/StateCrossFade'
import { ScreenScopeProvider } from '../hooks/useScreenScope'
import { ThemeProvider } from '../theme/ThemeContext'
import { tsBallpark } from '../theme/tsBallpark'
import {
  DivisionPresentation,
  type DivisionPresentationProps
} from './DivisionPresentation'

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
      name === 'divisionBrief'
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
      divisionBrief: async () => {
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
    await motionSettled()
    await motionSettled()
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
          name === 'divisionBrief'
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
          name === 'divisionBrief'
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
          name === 'divisionBrief'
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

  it('forgets the last division’s league when given another', async function () {
    await open(orgsSummary, reads('league'), 'orgs')
    expect(document.body.textContent).includes('PARENT LEAGUE')
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <SceneShownProvider value>
            <DivisionPresentation
              client={reads('held')}
              division={{ ...orgsSummary, id: 'sea_other' }}
              initialTab="orgs"
              onOpenGame={() => undefined}
              onOpenTeam={() => undefined}
            />
          </SceneShownProvider>
        </ThemeProvider>
      )
      await delay(400)
    })
    expect(document.body.textContent).not.includes('PARENT LEAGUE')
  })

  it('goes to its first tab when a read takes the division out of its league while Orgs is open', async function () {
    const corrected: Array<[string, unknown]> = []
    const detail = (await reads('league').divisionBrief(
      'sea_spring'
    )) as GroupDetail
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    const read = reads('league')
    const show = async (league: boolean): Promise<void> => {
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <SceneShownProvider value>
              <DivisionPresentation
                client={read}
                division={
                  league ? orgsSummary : { ...orgsSummary, leagueId: null }
                }
                publicDetail={
                  league
                    ? detail
                    : {
                        ...detail,
                        group: { ...detail.group, leagueId: null },
                        parents: []
                      }
                }
                initialTab="orgs"
                onTab={(tab, correcting) => corrected.push([tab, correcting])}
                onOpenGame={() => undefined}
                onOpenTeam={() => undefined}
              />
            </SceneShownProvider>
          </ThemeProvider>
        )
        await delay(20)
      })
    }
    await show(true)
    expect(pillTabs().selected).equals('Orgs')
    expect(corrected).deep.equals([])
    await show(false)
    await motionSettled()
    expect(pillTabs().labels).not.includes('Orgs')
    expect(pillTabs().selected).equals('Standings')
    expect(corrected).deep.equals([['standings', true]])
  })

  /** The member's page, whose own read answers `held` as it then stands. */
  async function followed(
    summary: typeof division,
    first: 'in' | 'out' | 'down',
    initialTab?: string,
    /** What it answers once the socket has acknowledged; `first` if absent. */
    byAck?: 'in' | 'out'
  ): Promise<{
    answer: (next: 'in' | 'out') => void
    cover: () => Promise<void>
    back: () => Promise<void>
    socket: FakeScopeSocket
    corrected: Array<[string, unknown]>
    /** How many times the page has read its group. */
    reads: () => number
  }> {
    const inside = (await reads('league').divisionBrief(
      'sea_spring'
    )) as GroupDetail
    inside.group.leaguePictureUrl = 'https://pictures.test/league.png'
    inside.canSeePeople = true
    const outside: GroupDetail = {
      ...inside,
      group: {
        ...inside.group,
        leagueId: null,
        leaguePictureUrl: null,
        season: null
      },
      parents: []
    }
    let held = first
    let count = 0
    const read = new Proxy(
      {},
      {
        get: (_, name) =>
          name === 'divisionBrief'
            ? async () => {
                count++
                if (held === 'down') throw new Error('offline')
                return held === 'in' ? inside : outside
              }
            : name === 'levelPeople'
              ? async () => ({ people: [], manages: false, admin: false })
              : name === 'offline'
                ? false
                : async () => []
      }
    ) as TeamStationClient
    const socket = new FakeScopeSocket()
    const corrected: Array<[string, unknown]> = []
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    const show = async (shown: boolean): Promise<void> => {
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <ScreenScopeProvider
              socket={socket}
              scope={{ scope: 'group', kind: 'division', id: 'sea_spring' }}
            >
              <SceneShownProvider value={shown}>
                <DivisionPresentation
                  client={read}
                  division={summary}
                  initialTab={initialTab}
                  onTab={(tab, correcting) => corrected.push([tab, correcting])}
                  onOpenGame={() => undefined}
                  onOpenTeam={() => undefined}
                />
              </SceneShownProvider>
            </ScreenScopeProvider>
          </ThemeProvider>
        )
        await delay(20)
      })
    }
    await show(true)
    // With the page's other reads, not after the socket's answer.
    expect(count).equals(1)
    if (byAck != null) held = byAck
    await act(async () => {
      socket.ack()
      await delay(20)
    })
    // Pills the read adds or takes change over once the old have faded out.
    await motionSettled()
    return {
      answer: next => {
        held = next
      },
      cover: async () => {
        await show(false)
      },
      back: async () => {
        await show(true)
        await act(async () => {
          await delay(400)
        })
      },
      socket,
      corrected,
      reads: () => count
    }
  }
  const leaguePicture = (): boolean =>
    document.body.innerHTML.includes('https://pictures.test/league.png')

  it('leaves the member’s page when the division has left its league on a screen over it', async function () {
    const shown = await followed(
      {
        ...orgsSummary,
        leaguePictureUrl: 'https://pictures.test/league.png'
      },
      'in',
      'orgs'
    )
    expect(pillTabs().selected).equals('Orgs')
    expect(leaguePicture()).equals(true)
    await shown.cover()
    shown.answer('out')
    await shown.back()
    expect(pillTabs().labels).not.includes('Orgs')
    expect(pillTabs().selected).equals('Standings')
    expect(shown.corrected).deep.equals([['standings', true]])
    expect(leaguePicture()).equals(false)
    expect(document.body.textContent).not.includes('Spring 2027 • Season')
  })

  it('joins the member’s page when the division has joined a league on a screen over it', async function () {
    const shown = await followed({ ...division, season: null }, 'out')
    expect(pillTabs().labels).not.includes('Orgs')
    await shown.cover()
    shown.answer('in')
    await shown.back()
    expect(pillTabs().labels).includes('Orgs')
    expect(document.body.textContent).includes('Spring 2027 • Season')
    expect(leaguePicture()).equals(true)
  })

  it('reads again on the acknowledgement what its first read could not', async function () {
    const shown = await followed(orgsSummary, 'down', undefined, 'in')
    expect(shown.reads()).equals(2)
    expect(leaguePicture()).equals(true)
    expect(document.body.textContent).includes('Spring 2027 • Season')
  })

  it('keeps the People tab its address asked for through a failed read, and opens it once one answers', async function () {
    const shown = await followed(orgsSummary, 'down', 'people', 'in')
    expect(shown.reads()).equals(2)
    expect(shown.corrected).deep.equals([])
    expect(pillTabs().selected).equals('People')
  })

  it('keeps the Orgs tab its address asked for the same way', async function () {
    const shown = await followed(
      { ...division, season: null },
      'down',
      'orgs',
      'in'
    )
    expect(shown.corrected).deep.equals([])
    expect(pillTabs().selected).equals('Orgs')
  })

  it('corrects the address once a read says there is no such tab', async function () {
    const shown = await followed(
      { ...division, season: null },
      'down',
      'orgs',
      'out'
    )
    expect(pillTabs().selected).equals('Standings')
    expect(shown.corrected).deep.equals([['standings', true]])
  })

  it('leaves the tab chosen while the read was out alone when it answers', async function () {
    const shown = await followed(orgsSummary, 'down', 'people')
    expect(shown.corrected).deep.equals([])
    expect(pillTabs().labels).not.includes('People')
    await act(async () => {
      ;[...document.querySelectorAll<HTMLElement>('[role="tab"]')]
        .find(node => node.textContent === 'Teams')!
        .click()
      await delay(20)
    })
    expect(shown.corrected).deep.equals([['teams', undefined]])
    shown.answer('in')
    await shown.cover()
    await shown.back()
    expect(pillTabs().labels).includes('People')
    expect(pillTabs().selected).equals('Teams')
    expect(shown.corrected).deep.equals([['teams', undefined]])
  })

  it('shows a move made between its first read and the acknowledgement', async function () {
    const shown = await followed(orgsSummary, 'in', 'orgs', 'out')
    expect(shown.reads()).equals(2)
    expect(pillTabs().labels).not.includes('Orgs')
  })

  it('follows the league on a notice of the division, not of one of its games', async function () {
    const shown = await followed(orgsSummary, 'in', 'orgs')
    shown.answer('out')
    await act(async () => {
      shown.socket.deliver({ type: 'changed', gameId: 'game_1' })
      await delay(COALESCE_MS + 100)
    })
    expect(pillTabs().selected).equals('Orgs')
    await act(async () => {
      shown.socket.deliver({ type: 'changed' })
      await delay(COALESCE_MS + 100)
    })
    await motionSettled()
    expect(pillTabs().labels).not.includes('Orgs')
    expect(pillTabs().selected).equals('Standings')
  })

  it('reads its group for Leave, Join, Add to and Remove from season, and for no game', async function () {
    this.timeout(COALESCE_MS * 5)
    const shown = await followed(orgsSummary, 'in')
    // As the page opened, and on the acknowledgement; no more.
    expect(shown.reads()).equals(2)
    const heard = async (
      ...events: Array<Parameters<FakeScopeSocket['deliver']>[0]>
    ): Promise<number> => {
      const before = shown.reads()
      await act(async () => {
        for (const event of events) shown.socket.deliver(event)
        await delay(50)
      })
      return shown.reads() - before
    }
    // Once this long has passed, a notice it does not let pass reads at once.
    const idle = async (): Promise<void> => {
      await act(async () => {
        await delay(COALESCE_MS + 100)
      })
    }
    await idle()
    // What a final score, a video and a game added each send a division.
    for (const gameId of ['game_final', 'game_video', 'game_added'])
      expect(
        await heard(
          { type: 'changed', gameId },
          { type: 'changed', ofGames: true }
        ),
        gameId
      ).equals(0)
    // Leave, Join, Add to and Remove from season each send the division's
    // own; Leave names each of its games too.
    expect(
      await heard({ type: 'changed', gameId: 'game_1' }, { type: 'changed' }),
      'Leave'
    ).equals(1)
    await idle()
    expect(await heard({ type: 'changed' }), 'season').equals(1)
  })

  it('keeps the address of an Orgs tab only its read can offer', async function () {
    const shown = await followed({ ...division, season: null }, 'in', 'orgs')
    expect(shown.corrected).deep.equals([])
    expect(pillTabs().selected).equals('Orgs')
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

describe('a division’s standings and statistics', function () {
  const BATTER = {
    userId: null,
    pa: 1,
    ab: 1,
    h: 1,
    singles: 1,
    doubles: 0,
    triples: 0,
    hr: 0,
    bb: 0,
    k: 0,
    hbp: 0,
    rbi: 0,
    rates: { avg: 1, obp: 1, slg: 1, ops: 2 }
  }
  const team = { id: 'tem_hawks', name: 'Hawks' }
  const table = (w: number): Array<ReturnType<typeof asStandingsRow>> => [
    asStandingsRow({
      teamId: team.id,
      teamName: team.name,
      w,
      l: 0,
      t: 0,
      runsFor: 0,
      runsAgainst: 0,
      played: w,
      winningPct: 1,
      runDifferential: 0
    })
  ]
  const batters = (
    names: string[]
  ): {
    batting: Array<ReturnType<typeof asBattingRow>>
    pitching: never[]
  } => ({
    batting: names.map(shortName =>
      asBattingRow({ ...BATTER, shortName, teamId: team.id })
    ),
    pitching: []
  })
  interface Read {
    kind: 'standings' | 'stats'
    includeExhibitions: unknown
    answer: (rows: unknown) => Promise<void>
    fail: () => Promise<void>
  }

  /** The page on `initialTab`, each of its two reads answered by the case. */
  async function open(
    initialTab: 'standings' | 'stats'
  ): Promise<{ reads: Read[]; opened: string[] }> {
    const reads: Read[] = []
    const opened: string[] = []
    const read =
      (kind: Read['kind']) =>
      async (_id: string, query: { includeExhibitions?: boolean }) =>
        await new Promise((resolve, reject) => {
          const land = (settled: () => void) => async () => {
            await act(async () => {
              settled()
              await delay(0)
            })
          }
          reads.push({
            kind,
            includeExhibitions: query.includeExhibitions,
            answer: async rows => {
              await land(() => {
                resolve(rows)
              })()
            },
            fail: land(() => {
              reject(new Error('Cannot be read now'))
            })
          })
        })
    const own: Record<string, unknown> = {
      standings: read('standings'),
      divisionStats: read('stats'),
      divisionTeams: async () => [{ ...team, kind: 'full' }],
      group: async () => {
        throw new Error('offline')
      }
    }
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <DivisionPresentation
            client={
              new Proxy(own, {
                get: (target, name) => target[String(name)] ?? (async () => [])
              }) as unknown as TeamStationClient
            }
            division={division}
            initialTab={initialTab}
            onOpenGame={() => undefined}
            onOpenTeam={({ id }) => {
              opened.push(id)
            }}
          />
        </ThemeProvider>
      )
      await delay(20)
    })
    return { reads, opened }
  }
  const choose = async (label: string): Promise<void> => {
    await act(async () => {
      document.querySelector<HTMLElement>(`[aria-label="${label}"]`)!.click()
      await delay(0)
    })
  }
  const of = (reads: Read[], kind: Read['kind']): Read[] =>
    reads.filter(read => read.kind === kind)

  it('keeps the standings on show, and live, until the other pill’s are read', async function () {
    const { reads, opened } = await open('standings')
    expect(standingText()).includes('Loading standings…')
    await of(reads, 'standings')[0].answer(table(3))
    await act(async () => {
      await delay(400)
    })
    expect(of(reads, 'standings')[0].includeExhibitions).equals(false)
    const row = (): HTMLElement =>
      standing('[role="button"]').find(node =>
        (node.getAttribute('aria-label') ?? node.textContent)!.includes('Hawks')
      )!
    const before = row()
    await choose('Include Exhibitions')
    const asked = of(reads, 'standings')
    expect(asked.map(read => read.includeExhibitions)).deep.equals([
      false,
      true
    ])
    // Its own row still, and not on its way out.
    expect(row()).equals(before)
    expect(standingText()).not.includes('Loading standings…')
    await act(async () => {
      before.click()
    })
    expect(opened).deep.equals([team.id])
    await asked[1].answer(table(4))
    expect(leaves(before)).equals(true)
    expect(row()).not.equals(before)
    await act(async () => {
      await delay(400)
    })
    expect(before.isConnected).equals(false)
  })

  it('moves the tables with Reduce Motion on as the error of a read comes over them or goes', async function () {
    const { reads } = await open('standings')
    await of(reads, 'standings')[0].answer(table(3))
    await act(async () => {
      await delay(400)
    })
    const back = movingEverything()
    try {
      await choose('Include Exhibitions')
      expect(movedViews()).deep.equals([])
      await of(reads, 'standings')[1].fail()
      expect(standingText()).includes('Cannot be read now')
      expect(movedViews()).length(1)
      expect(movedViews()[0]).includes('Hawks')
      standStill()
      await choose('Retry standings')
      expect(movedViews()).length(1)
      expect(movedViews()[0]).includes('Hawks')
    } finally {
      back()
    }
  })

  it('counts the statistics by the same pill, and keeps them when a re-read fails', async function () {
    const { reads } = await open('stats')
    expect(standingText()).includes('Loading statistics…')
    await of(reads, 'stats')[0].answer(batters(['Ada B.']))
    expect(standingText()).includes('Ada B.')
    await choose('Include Exhibitions')
    expect(of(reads, 'stats').map(read => read.includeExhibitions)).deep.equals(
      [false, true]
    )
    expect(standingText()).includes('Ada B.')
    await of(reads, 'stats')[1].fail()
    expect(standingText()).includes('Cannot be read now').and.includes('Ada B.')
    await act(async () => {
      document.querySelector<HTMLElement>('[aria-label="Retry stats"]')!.click()
      await delay(0)
    })
    await of(reads, 'stats')[2].answer(batters(['Ada B.', 'Cy D.']))
    expect(standingText()).includes('Cy D.').and.includes('2 players')
    await act(async () => {
      await delay(400)
    })
    expect(standingText()).not.includes('Cannot be read now')
    // The standings were read with the same choice.
    expect(of(reads, 'standings').at(-1)!.includeExhibitions).equals(true)
  })
})

describe('a division’s card, and what changes under it', function () {
  const SLUG = 'spring2027-4f8m'
  const brief = (extra: Partial<GroupDetail> = {}): GroupDetail => ({
    ...asGroupDetail({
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
      canViewPrivate: true
    }),
    ...extra
  })
  const team = (id: string, name: string): TeamSummary =>
    asTeamSummary({
      id,
      name,
      shortName: null,
      logoPath: null,
      logoUrl: null,
      record: null,
      kind: 'full',
      divisionCategory: 'inSeason'
    })
  /** A read that waits until it is let go. */
  const held = <T,>(answer: T): { read: () => Promise<T>; go: () => void } => {
    let go = (): void => {}
    const wait = new Promise<void>(resolve => {
      go = resolve
    })
    return {
      read: async () => {
        await wait
        return answer
      },
      go: () => {
        go()
      }
    }
  }
  /** The division with `reads` answered, everything else read as nothing. */
  async function open(
    reads: Record<string, unknown>,
    props: Partial<DivisionPresentationProps> = {}
  ): Promise<(props?: Partial<DivisionPresentationProps>) => Promise<void>> {
    const answers: Record<string | symbol, unknown> = {
      divisionBrief: async () => brief(),
      divisionStats: async () => ({ batting: [], pitching: [] }),
      divisionGamesPage: async (_id: string, query: GamesPageQuery) =>
        pageOfGames([], query),
      invites: async () => ({ canInvite: true, invites: [] }),
      offline: false,
      ...reads
    }
    const read = new Proxy(answers, {
      get: (target, name) => target[name] ?? (async () => [])
    }) as unknown as TeamStationClient
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    const render = async (
      extra: Partial<DivisionPresentationProps> = {}
    ): Promise<void> => {
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <CoverableScene>
              <DivisionPresentation
                client={read}
                division={division}
                onOpenGame={() => undefined}
                onOpenTeam={() => undefined}
                {...props}
                {...extra}
              />
            </CoverableScene>
          </ThemeProvider>
        )
        await delay(20)
      })
    }
    await render()
    return render
  }
  const text = (): string => document.body.textContent ?? ''
  const letGo = async (go: () => void): Promise<void> => {
    await act(async () => {
      go()
      await delay(20)
    })
  }
  const fades = (): string[] =>
    propsOf<{ id: string }>(StateCrossFade).map(({ id }) => id)

  it('keeps the slug’s room until its brief read answers, then shows it at the right', async function () {
    const { read, go } = held(brief({ slug: SLUG }))
    await open({ divisionBrief: read })
    expect(heroSlugLines()).deep.equals([
      { slug: null, copy: null, first: 'copy' }
    ])
    await letGo(go)
    await motionSettled()
    expect(heroSlugLines()).deep.equals([
      { slug: SLUG, copy: 'Copy the slug of Spring 2027', first: 'slug' }
    ])
  })

  it('closes that room when the read brings none', async function () {
    const { read, go } = held(brief())
    await open({ divisionBrief: read })
    expect(heroSlugLines()).has.length(1)
    await letGo(go)
    await motionSettled()
    expect(heroSlugLines()).deep.equals([])
  })

  it('has a visitor’s slug at once, and no room for one that was not sent', async function () {
    const visited = brief({ nonMemberView: true, canViewPrivate: false })
    await open({}, { publicDetail: { ...visited, slug: SLUG } })
    expect(heroSlugLines()[0].slug).equals(SLUG)
    await act(async () => {
      root?.unmount()
    })
    document.body.innerHTML = ''
    await open({}, { publicDetail: visited })
    expect(heroSlugLines()).deep.equals([])
  })

  it('keeps the room of Follow signed in, none signed out, and that of an administrator’s gear', async function () {
    const visited = brief({ nonMemberView: true, canViewPrivate: false })
    const show = await open({}, { publicDetail: visited, signedIn: true })
    const room = (): boolean | undefined =>
      propsOf<{ room?: boolean }>(FollowButton)[0].room
    expect(room()).equals(true)
    await show({ signedIn: false })
    expect(room()).equals(false)
    await act(async () => {
      root?.unmount()
    })
    document.body.innerHTML = ''
    await open({}, { onSettings: () => undefined })
    expect(propsOf<{ room?: boolean }>(ManageGear)[0].room).equals(true)
  })

  it('changes its pills in one fade when the read adds People', async function () {
    const { read, go } = held(brief({ canSeePeople: true }))
    await open({ divisionBrief: read })
    const pills = (): string =>
      fades().find(id => id.split(' ').includes('standings'))!
    const before = pills()
    expect(before.split(' ')).not.includes('people')
    await letGo(go)
    expect(pills().split(' ')).includes('people')
    expect(pills()).not.equals(before)
    await motionSettled()
    expect(pillTabs().labels).includes('People')
  })

  it('fades its three numbers as one when any changes', async function () {
    const { read, go } = held([team('tem_a', 'Alpha'), team('tem_b', 'Bravo')])
    await open({ divisionTeams: read })
    expect(fades()).includes('0 0 0')
    await letGo(go)
    expect(fades()).includes('2 0 0').and.not.includes('0 0 0')
  })

  it('has a key for a schedule with no games', async function () {
    await open({}, { initialTab: 'schedule' })
    expect(fades()).includes('empty')
  })

  it('changes the schedule’s key as the sponsors’ rows come', async function () {
    const { read, go } = held([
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
      }
    ])
    await open(
      { sponsorRows: read },
      { initialTab: 'schedule', initialWhen: 'all' }
    )
    expect(fades()).not.includes('srw_al')
    await letGo(go)
    expect(fades()).includes('srw_al')
  })

  it('eases the counts of Schedule, Game videos and Teams', async function () {
    const headed = (): string[] =>
      propsOf<{ title: string }>(EasedHeader).map(({ title }) => title)
    await open({}, { initialTab: 'schedule' })
    expect(headed()).includes('Schedule')
    for (const [pill, title] of [
      ['Videos', 'Game videos'],
      ['Teams', 'Teams']
    ]) {
      await act(async () => {
        document
          .querySelector<HTMLElement>(`[role="tab"][aria-label="${pill}"]`)!
          .click()
        await delay(20)
      })
      expect(headed(), pill).includes(title)
    }
  })

  it('closes the row of a team that leaves, and with the last the card, opening the empty words', async function () {
    let teams = [team('tem_a', 'Alpha'), team('tem_b', 'Bravo')]
    await open({ divisionTeams: async () => teams }, { initialTab: 'teams' })
    const row = (name: string): HTMLElement | undefined =>
      [...document.querySelectorAll<HTMLElement>('[role="button"]')].find(
        node => (node.getAttribute('aria-label') ?? '').includes(name)
      )
    const alpha = row('Alpha')!
    teams = teams.slice(0, 1)
    await coverAndReveal()
    await motionSettled()
    expect(row('Alpha'), 'the other row stands').equals(alpha)
    expect(row('Bravo')).equals(undefined)
    teams = []
    await coverAndReveal()
    expect(
      propsAbove<{ open?: boolean }>(alpha, Expanding).some(
        one => one.open === false
      ),
      'the card closes'
    ).equals(true)
    await motionSettled()
    expect(row('Alpha')).equals(undefined)
    expect(text()).includes('No teams in this division yet.')
  })

  it('keeps a leaving team’s row as it was until the teams are read again', async function () {
    const teams = [team('tem_a', 'Alpha'), team('tem_b', 'Bravo')]
    const child = (id: string, name: string): GroupDetail['group'] =>
      asPublicGroup({
        id,
        kind: 'team',
        name,
        imageUrl: null,
        locality: {
          city: 'Silverbrook',
          region: 'Demo Region',
          country: 'US',
          timezone: 'America/Chicago'
        }
      })
    const both = [child('tem_a', 'Alpha'), child('tem_b', 'Bravo')]
    let read: () => Promise<TeamSummary[]> = async () => teams
    const management = {
      onAddTeam: () => {},
      onCreateTeam: () => {},
      onChanged: () => {}
    }
    const show = await open(
      { divisionTeams: async () => await read() },
      {
        initialTab: 'teams',
        management,
        publicDetail: brief({ children: both, canManage: true })
      }
    )
    const leaving = (): boolean =>
      document.querySelector('[aria-label="Leave Bravo from Spring 2027"]') !=
      null
    expect(leaving()).equals(true)
    const again = held(teams.slice(0, 1))
    read = again.read
    await show({
      publicDetail: brief({ children: both.slice(0, 1), canManage: true })
    })
    await motionSettled()
    expect(leaving(), 'the teams are still being read').equals(true)
    expect(text().split('Silverbrook').length, 'and its place').equals(3)
    await letGo(again.go)
    await motionSettled()
    expect(leaving()).equals(false)
    expect(text()).includes('Alpha').and.not.includes('Bravo')
  })
})
