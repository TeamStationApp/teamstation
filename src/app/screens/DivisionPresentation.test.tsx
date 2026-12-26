import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Text } from 'react-native'

import {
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
import { COALESCE_MS } from '../../common/screenScope'
import { seasonPeriodLabel } from '../../common/seasonTimeFrames'
import type { SponsoredRow } from '../../common/sponsors/types'
import {
  chatAgeSheet,
  pillTabs,
  pressChatAge,
  TestChatAge
} from '../../test/chatAgeTesting'
import { copyOf } from '../../test/fadingCopy'
import { FakeScopeSocket } from '../../test/fakeScreenScope'
import { propsAbove, propsOf } from '../../test/fiberProps'
import { type FrameClock, installFrameClock } from '../../test/frameClock'
import { preferMotion } from '../../test/gameFormDom'
import { heroRow } from '../../test/heroRow'
import { expectSpacedRows } from '../../test/listGaps'
import { heightOf, layOutInside } from '../../test/miniLayout'
import { pageOfGames } from '../../test/pageOf'
import { InPlaceFade } from '../components/InPlaceFade'
import { Reveal, type RevealProps } from '../components/Reveal'
import { SceneShownProvider } from '../components/sceneShown'
import { StatGrid } from '../components/StatGrid'
import { ScreenScopeProvider } from '../hooks/useScreenScope'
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
    expect(document.body.textContent).includes('Harbor Bakery')
  })
})

describe("a division's settings gear", function () {
  async function show(canInvite: boolean): Promise<void> {
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    const read = Object.assign(Object.create(client) as TeamStationClient, {
      invites: async () => ({ canInvite, invites: [] })
    })
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <DivisionPresentation
            client={read}
            division={division}
            onOpenGame={() => undefined}
            onOpenTeam={() => undefined}
            onSettings={() => undefined}
          />
        </ThemeProvider>
      )
      await delay(20)
    })
    await act(async () => {
      await delay(300)
    })
  }
  const gear = (): Element | null =>
    document.querySelector('[aria-label="Division settings"]')

  it('is in the kind pill’s row for whoever the server lets manage it', async function () {
    await show(true)
    const { kind, slot } = heroRow()
    expect(kind).equals('Division')
    expect(slot.contains(gear())).equals(true)
    expect(parseFloat(slot.style.width)).equals(48)
  })

  it('is absent, with no room for it, for anybody else', async function () {
    await show(false)
    const { kind, slot } = heroRow()
    expect(kind).equals('Division')
    expect(gear()).equals(null)
    expect(parseFloat(slot.style.width)).equals(0)
  })
})

describe("a division's card, read again", function () {
  let restoreMotion: () => void
  let laid: ReturnType<typeof layOutInside> | undefined
  let clock: FrameClock | undefined
  beforeEach(() => {
    restoreMotion = preferMotion(false)
    videos = 0
  })
  afterEach(() => {
    clock?.restore()
    laid?.restore()
    clock = laid = undefined
    restoreMotion()
  })
  const detail = (
    canViewPrivate: boolean,
    group: { name?: string; startsOn?: string } = {}
  ): GroupDetail =>
    asGroupDetail({
      group: asPublicGroup({
        id: 'sea_spring',
        kind: 'division',
        name: 'Demo Spring',
        imageUrl: null,
        locality: null,
        startsOn: '2027-03-01',
        endsOn: '2027-05-31',
        ...group
      }),
      parents: [],
      children: [],
      participatingDivisions: [],
      competingTeams: [],
      staff: [],
      games: [],
      nonMemberView: false,
      canManage: false,
      canViewPrivate
    })
  let shown: GroupDetail
  let videos = 0
  async function draw(next: GroupDetail): Promise<void> {
    if (root == null) {
      const host = document.createElement('div')
      document.body.appendChild(host)
      root = createRoot(host)
    }
    shown = next
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <DivisionPresentation
            client={client}
            division={{ ...division, name: shown.group.name, videos }}
            publicDetail={shown}
            onOpenGame={() => undefined}
            onOpenTeam={() => undefined}
          />
        </ThemeProvider>
      )
    })
  }
  const leaf = (words: string): HTMLElement | undefined =>
    [...document.querySelectorAll<HTMLElement>('[dir="auto"]')].find(
      node => node.textContent === words
    )
  /** The box of the figures: there while they are on show, or going. */
  const figures = (): RevealProps | undefined => {
    const label = leaf('VIDEOS')
    return label == null ? undefined : propsAbove<RevealProps>(label, Reveal)[0]
  }

  it('grows its figures in as a role gives them, and shrinks them away as it takes them', async function () {
    laid = layOutInside(() => document.body)
    await draw(detail(false))
    expect(figures()).equals(undefined)
    // The viewer's motion setting is known only once it has answered.
    await act(async () => {
      await delay(20)
    })
    clock = installFrameClock(performance.now())
    await draw(detail(true))
    expect(figures()).include({ shown: true, gapBefore: 14 })
    const label = leaf('VIDEOS')!
    let box = label
    while (!box.style.height.endsWith('px')) box = box.parentElement!
    /** The box's height and opacity now and on every frame until it rests. */
    const moves = async (): Promise<{
      heights: number[]
      opacities: number[]
    }> => {
      const heights: number[] = []
      const opacities: number[] = []
      for (let frame = 0; frame < 20 && box.isConnected; frame++) {
        heights.push(heightOf(box))
        opacities.push(Number(box.style.opacity))
        await act(async () => {
          clock!.advance(16)
        })
      }
      return { heights, opacities }
    }
    const partly = (opacities: number[]): number =>
      opacities.filter(at => at > 0 && at < 1).length
    const came = await moves()
    expect(came.heights[0]).lessThan(1)
    expect(came.opacities[0]).equals(0)
    expect(came.heights).deep.equals([...came.heights].sort((a, b) => a - b))
    expect(partly(came.opacities)).greaterThan(3)
    expect(came.opacities.at(-1)).equals(1)
    await draw(detail(false))
    // Still drawn as it goes, out of reach.
    expect(figures()?.shown).equals(false)
    expect(label.closest('[aria-hidden="true"]')).not.equals(null)
    const went = await moves()
    expect(went.heights).deep.equals([...went.heights].sort((a, b) => b - a))
    expect(partly(went.opacities)).greaterThan(3)
    expect(figures()).equals(undefined)
  })

  it('stands with its figures at the first draw, and fades in a number that changes', async function () {
    videos = 3
    await draw(detail(true))
    const label = leaf('VIDEOS')!
    const value = (): Element => label.nextElementSibling!
    expect(value().textContent).equals('3')
    const old = leaf('3')!
    expect(copyOf(old).opacity).equals(1)
    videos = 4
    await draw(detail(true))
    expect(leaf('VIDEOS')).equals(label)
    expect(copyOf(old).leaving).equals(true)
    expect(copyOf(leaf('4')!).opacity).lessThan(0.5)
    await act(async () => {
      await delay(300)
    })
    expect(value().textContent).equals('4')
  })

  it('fades a new name, tile and dates in where the old ones were', async function () {
    await draw(detail(true))
    const dates = (startsOn: string): string =>
      seasonPeriodLabel(startsOn, '2027-05-31')
    const was = ['Demo Spring', 'DS', dates('2027-03-01')].map(words =>
      leaf(words)!
    )
    await draw(detail(true, { name: 'Visitors Fall', startsOn: '2027-02-01' }))
    const now = ['Visitors Fall', 'VF', dates('2027-02-01')].map(words =>
      leaf(words)!
    )
    for (const old of was) expect(copyOf(old).leaving).equals(true)
    for (const drawn of now) expect(copyOf(drawn).opacity).lessThan(0.5)
    expect(propsAbove<RevealProps>(now[0], Reveal)[0].resizes).equals(true)
    await act(async () => {
      await delay(300)
    })
    for (const old of was) expect(old.isConnected).equals(false)
    for (const drawn of now) expect(copyOf(drawn).opacity).equals(1)
  })
})

describe('StatGrid', function () {
  it('draws its values bare, unless they are to fade', async function () {
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    for (const [fadeValues, copies] of [
      [undefined, 0],
      [true, 1]
    ] as const) {
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <StatGrid
              stats={[{ label: 'Videos', value: '3' }]}
              fadeValues={fadeValues}
            />
          </ThemeProvider>
        )
      })
      expect(propsOf(InPlaceFade)).length(copies)
      expect(host.textContent).equals('VIDEOS3')
    }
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
