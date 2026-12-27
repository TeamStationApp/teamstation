import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Platform } from 'react-native'
import { GestureHandlerRootView } from 'react-native-gesture-handler'

import type { GamesPageQuery } from '../../common/api'
import {
  asGameSummary,
  asHighlightsResponse,
  asRosterEntry,
  asVideoSummary,
  TeamStationClient
} from '../../common/api'
import { asEventInfo } from '../../common/eventInfo'
import { asGameScheduling } from '../../common/gameApprovals'
import type { GroupRef } from '../../common/groupCreation'
import { asGroupDetail, asPublicGroup } from '../../common/publicGroups'
import { userIdOfGumbo } from '../../common/userId'
import { copyOf } from '../../test/fadingCopy'
import { propsAbove } from '../../test/fiberProps'
import {
  type FrameClock,
  installFrameClock,
  realFramesDone,
  runFrames
} from '../../test/frameClock'
import { preferMotion } from '../../test/gameFormDom'
import { heightOf, heroTopWidths, layOutInside } from '../../test/miniLayout'
import { pageOfGames } from '../../test/pageOf'
import { NoticesProvider, ScreenNotices } from '../../test/screenNotices'
import { fakeWindowSize } from '../../test/windowSize'
import { Reveal, type RevealProps } from '../components/Reveal'
import { gameFixture } from '../scoring/isUnscoredGame.test'
import { ThemeProvider } from '../theme/ThemeContext'
import { tsBallpark } from '../theme/tsBallpark'
import { GameScreen } from './GameScreen'
import { TeamScreen } from './TeamScreen'

const notices = new ScreenNotices()

/**
 * Somebody signed in who is not a member of a team, following it or not: the
 * members' page, less what the server keeps for members. Every name and no
 * photo; how the team is doing and not how each player is; the schedule with
 * its thumbnails and public video library; and on a game, the pictures of the
 * highlights without playback, nor a player box with nothing in it.
 */
let root: Root | undefined

const VIDEOS_MEMBERS_ONLY =
  "You need to be a member of one of the teams to watch this game's videos."

/** `#1A2116` as the browser reports it: `rgb(26, 33, 22)`. */
function rgb(hex: string): string {
  const value = Number.parseInt(hex.slice(1), 16)
  return `rgb(${value >> 16}, ${(value >> 8) & 255}, ${value & 255})`
}

/** Whether a notice is in the page's own text colour, not a hint's grey. */
function readable(node: Element | null): void {
  expect(node).not.equals(null)
  expect(getComputedStyle(node!).color).equals(rgb(tsBallpark.primaryTextColor))
}

/** Whether the player's box, which is black, is on the page. */
function playerBox(): boolean {
  return [...document.querySelectorAll<HTMLElement>('div')].some(
    node => getComputedStyle(node).backgroundColor === 'rgb(0, 0, 0)'
  )
}

function noPlayerBox(): void {
  expect(document.querySelector('video')).equals(null)
  expect(playerBox()).equals(false)
}

const delay = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

const text = (): string => document.body.textContent ?? ''

afterEach(async function () {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  document.body.replaceChildren()
})

/** The root the next `render` draws in again, rather than a new one. */
let again: Root | undefined
async function render(element: React.ReactElement): Promise<void> {
  if (again == null) {
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  }
  again = undefined
  await act(async () => {
    root!.render(
      <ThemeProvider>
        <NoticesProvider notices={notices}>
          <GestureHandlerRootView>{element}</GestureHandlerRootView>
        </NoticesProvider>
      </ThemeProvider>
    )
    await delay(10)
  })
}

async function press(label: string): Promise<void> {
  const found = [
    ...document.querySelectorAll<HTMLElement>('[role="button"], [role="tab"]')
  ].find(
    node =>
      (node.getAttribute('aria-label') ?? '').startsWith(label) ||
      (node.textContent ?? '').startsWith(label)
  )
  expect(found, label).not.equals(undefined)
  await act(async () => {
    found!.click()
    await delay(10)
  })
}

const POSTER = 'https://example.com/stills/poster-150.jpg'

const game = asGameSummary({
  id: 'g1',
  homeTeamId: 'tem_hawks',
  awayTeamId: 'tem_visitors',
  homeTeamName: 'Demo Hawks',
  awayTeamName: 'Demo Visitors',
  divisionId: 'sea_1',
  startAt: '2026-05-02T18:30:00.000Z',
  venue: null,
  status: 'final',
  homeScore: 5,
  awayScore: 3,
  ingestStatus: 'ok',
  videoCount: 1,
  posterUrl: POSTER
})

const roster = [
  asRosterEntry({
    userId: userIdOfGumbo(104),
    gumboId: 104,
    shortName: 'Ichiro',
    jersey: null,
    positions: [],
    isPlayer: false,
    role: 'member',
    section: 'staff',
    staffRoles: ['coach'],
    inheritedFrom: null,
    avatarUrl: null
  }),
  asRosterEntry({
    userId: userIdOfGumbo(201),
    gumboId: 201,
    shortName: 'Alfonso S',
    jersey: '7',
    positions: ['SS', '2B'],
    isPlayer: true,
    role: 'member',
    section: 'player',
    staffRoles: [],
    inheritedFrom: null,
    avatarUrl: null
  }),
  // A family member as a non-member is answered: no `guardianOf`.
  asRosterEntry({
    userId: userIdOfGumbo(106),
    gumboId: 106,
    shortName: 'Tim R',
    jersey: null,
    positions: [],
    isPlayer: false,
    role: 'member',
    section: 'family',
    staffRoles: [],
    inheritedFrom: null,
    avatarUrl: null
  })
]

/**
 * What a non-member's client is answered, and what it was asked. `follows`
 * says whether they follow the team, which changes the Follow button only.
 */
function nonMemberClient(follows = true): {
  client: TeamStationClient
  asked: string[]
} {
  const asked: string[] = []
  const refused = (name: string) => async () => {
    asked.push(name)
    throw new Error(`${name} is kept for members`)
  }
  const client = {
    teamGamesPage: async (_id: string, query?: GamesPageQuery) =>
      pageOfGames([game], query),
    roster: async () => roster,
    teamStats: refused('teamStats'),
    teamPitchingStats: refused('teamPitchingStats'),
    standings: async () => [
      {
        teamId: 'tem_hawks',
        teamName: 'Demo Hawks',
        w: 2,
        l: 0,
        t: 0,
        runsFor: 9,
        runsAgainst: 4,
        played: 2,
        winningPct: 1,
        runDifferential: 5
      }
    ],
    follows: async () => (follows ? [{ kind: 'team', id: 'tem_hawks' }] : [])
  } as unknown as TeamStationClient
  return { client, asked }
}

describe('a non-member’s team page', function () {
  async function team(
    initialTab: string,
    follows = true
  ): Promise<{
    asked: string[]
    opened: Array<{ gameId: string; options: unknown }>
    players: string[]
  }> {
    const { client, asked } = nonMemberClient(follows)
    const opened: Array<{ gameId: string; options: unknown }> = []
    const players: string[] = []
    await render(
      <TeamScreen
        client={client}
        signedIn
        team={{
          id: 'tem_hawks',
          name: 'Demo Hawks',
          shortName: null,
          logoPath: null,
          logoUrl: null,
          record: null,
          divisionCategory: 'unscheduled',
          canViewPrivate: false,
          kind: 'full'
        }}
        nonMemberView
        initialTab={initialTab}
        onOpenGame={(gameId, _title, options) => {
          opened.push({ gameId, options })
        }}
        onOpenPlayer={userId => {
          players.push(userId)
        }}
      />
    )
    return { asked, opened, players }
  }

  it('lists every name with initials and no photo, and opens nobody', async function () {
    const { players } = await team('team')
    for (const name of ['Ichiro', 'Alfonso S', 'Coach', 'SS · 2B', '#7'])
      expect(text()).includes(name)
    // A family member by name, without whom they are a guardian of.
    expect(text()).includes('Tim R')
    expect(text()).not.includes('Parent/guardian of')
    expect(text()).includes('AS')
    expect(document.querySelector('img')).equals(null)
    expect(text()).not.includes('chevron_right')
    expect(players).deep.equals([])
    // A follower can stop following from the card.
    expect(
      document.querySelector('[aria-label="Unfollow Demo Hawks"]')
    ).not.equals(null)
  })

  it('is the same page for somebody who does not follow the team, bar the Follow button', async function () {
    const { players } = await team('team', false)
    for (const name of ['Ichiro', 'Alfonso S', 'Coach', 'SS · 2B', '#7'])
      expect(text()).includes(name)
    expect(document.querySelector('img')).equals(null)
    expect(players).deep.equals([])
    expect(
      document.querySelector('[aria-label="Follow Demo Hawks"]')
    ).not.equals(null)
  })

  it('shows the division’s performance and keeps the batting and pitching for members, unasked', async function () {
    const { asked } = await team('stats')
    expect(text()).includes('DIVISION PERFORMANCE')
    expect(text()).includes('2–0')
    expect(text()).includes(
      'You need to be a member of this team to see individual player stats.'
    )
    expect(text()).includes('Request membership')
    expect(document.querySelector('[data-testid="warningSheet"]')).equals(null)
    readable(document.querySelector('[role="alert"]'))
    expect(text()).not.includes('BATTING')
    expect(text()).not.includes('PITCHING')
    expect(asked).deep.equals([])
  })

  it('shows the public video library without starting playback', async function () {
    const { opened } = await team('videos')
    expect(document.querySelector('[role="alert"]')).equals(null)
    expect(text()).includes('GAME VIDEO LIBRARY')
    expect(document.body.innerHTML).includes(POSTER)
    expect(opened).deep.equals([])
    noPlayerBox()
  })

  it('marks recorded schedule rows and opens a game without playing it', async function () {
    const { opened } = await team('schedule')
    expect(document.querySelector('svg[aria-label="Video"]')).not.equals(null)
    expect(document.body.innerHTML).not.includes(POSTER)
    const row = document.querySelector<HTMLElement>(
      '[data-testid="schedule-display-row"][role="button"]'
    )
    expect(row).not.equals(null)
    await act(async () => {
      row!.click()
    })
    expect(opened).deep.equals([{ gameId: 'g1', options: { autoPlay: false } }])
  })
})

describe('a team’s Orgs tab', function () {
  const orgsDetail = asGroupDetail({
    group: asPublicGroup({
      id: 'tem_hawks',
      kind: 'team',
      name: 'Demo Hawks',
      imageUrl: null,
      locality: null
    }),
    parents: [
      asPublicGroup({
        id: 'lea_river',
        kind: 'league',
        name: 'Riverside LL',
        imageUrl: null,
        locality: null
      })
    ],
    children: [],
    participatingDivisions: [
      asPublicGroup({
        id: 'div_12u',
        kind: 'division',
        name: '12U',
        imageUrl: null,
        locality: null,
        leagueId: 'lea_river',
        parentNames: ['Riverside LL'],
        season: { id: 'szn_spring', name: 'Spring 2027' },
        startsOn: '2027-03-08'
      })
    ],
    competingTeams: [],
    staff: [],
    games: [],
    nonMemberView: true,
    canManage: false,
    canViewPrivate: false
  })
  async function team(
    detail: typeof orgsDetail | undefined,
    opened: GroupRef[] = [],
    corrected: Array<[string, unknown]> = []
  ): Promise<void> {
    const { client } = nonMemberClient()
    await render(
      <TeamScreen
        client={client}
        signedIn
        team={{
          id: 'tem_hawks',
          name: 'Demo Hawks',
          shortName: null,
          logoPath: null,
          logoUrl: null,
          record: null,
          divisionCategory: 'unscheduled',
          canViewPrivate: false,
          kind: 'full'
        }}
        nonMemberView
        orgsDetail={detail}
        onOpenGroup={ref => opened.push(ref)}
        initialTab="orgs"
        onTab={(tab, correcting) => corrected.push([tab, correcting])}
        onOpenGame={() => undefined}
      />
    )
  }
  const tabs = (): string[] =>
    [...document.querySelectorAll('[role="tab"]')].map(
      node => node.textContent ?? ''
    )

  it('shows a non-member its league and divisions, last, and opens each', async function () {
    const opened: GroupRef[] = []
    await team(orgsDetail, opened)
    expect(tabs().at(-1)).equals('Orgs')
    expect(text()).includes('PARENT LEAGUE')
    await press('Riverside LL')
    await press('12U, Spring 2027 • Season · Riverside LL')
    expect(opened).deep.equals([
      { kind: 'league', id: 'lea_river' },
      { kind: 'division', id: 'div_12u' }
    ])
  })

  const selected = (): string | null | undefined =>
    document.querySelector('[role="tab"][aria-selected="true"]')?.textContent

  it('has no Orgs tab for a team with neither a league nor a division, and its address opens Videos', async function () {
    const corrected: Array<[string, unknown]> = []
    await team(
      { ...orgsDetail, parents: [], participatingDivisions: [] },
      [],
      corrected
    )
    expect(tabs()).not.includes('Orgs')
    expect(selected()).equals('Videos')
    expect(corrected).deep.equals([['videos', true]])
    await act(async () => {
      root?.unmount()
    })
    document.body.replaceChildren()
    await team(undefined)
    expect(tabs()).not.includes('Orgs')
  })

  it('goes to Videos when a read takes the last league and division while Orgs is open', async function () {
    const corrected: Array<[string, unknown]> = []
    await team(orgsDetail, [], corrected)
    expect(selected()).equals('Orgs')
    expect(corrected).deep.equals([])
    // Read again on the page as it stands.
    again = root
    await team(
      { ...orgsDetail, parents: [], participatingDivisions: [] },
      [],
      corrected
    )
    expect(selected()).equals('Videos')
    expect(corrected).deep.equals([['videos', true]])
  })
})

describe('the team card’s right-hand column', function () {
  let restoreWindow: () => void
  beforeEach(() => {
    restoreWindow = fakeWindowSize({ width: 390 })
  })
  afterEach(() => {
    restoreWindow()
  })

  /** Whether a view can be pressed: one that is leaving cannot. */
  const inReach = (node: Element): boolean =>
    node.closest('[inert], [aria-hidden="true"]') == null

  /**
   * What the column holds: the words of each pill, and the gear, in the order
   * they are drawn.
   */
  function partsOf(end: HTMLElement): string[] {
    return [...end.querySelectorAll('*')].flatMap(node => {
      if (node.getAttribute('data-testid') === 'team-card-gear')
        return [inReach(node) ? 'gear' : 'closing gear']
      return node.children.length > 0 ||
        node.textContent === '' ||
        node.closest('[data-testid="team-card-gear"]') != null ||
        !inReach(node)
        ? []
        : [node.textContent ?? '']
    })
  }

  let reader: TeamStationClient
  /**
   * The card for one kind of viewer, and what its end column holds: a new
   * one, or with `redrawn` the one on show, for somebody whose role changed.
   */
  async function card(
    viewer: 'admin' | 'non-member' | 'member',
    { placed = true, redrawn = false } = {}
  ): Promise<{
    end: HTMLElement
    parts: string[]
  }> {
    if (!redrawn) {
      const { client } = nonMemberClient()
      Object.assign(client, {
        teamStats: async () => [],
        teamPitchingStats: async () => [],
        invites: async () => ({ canInvite: true, invites: [] }),
        ...(placed ? {} : { standings: async () => [] })
      })
      reader = client
    }
    again = redrawn ? root : undefined
    await render(
      <TeamScreen
        client={reader}
        team={{
          id: 'tem_hawks',
          name: 'Demo Hawks',
          shortName: null,
          logoPath: null,
          logoUrl: null,
          record: null,
          divisionCategory: 'unscheduled',
          canViewPrivate: viewer !== 'non-member',
          kind: 'full'
        }}
        nonMemberView={viewer === 'non-member'}
        onManage={viewer === 'admin' ? () => undefined : undefined}
        initialTab="team"
        onOpenGame={() => undefined}
      />
    )
    const end = document.querySelector<HTMLElement>(
      '[data-testid="team-card-end"]'
    )
    expect(end, viewer).not.equals(null)
    const hero = end!.parentElement!
    const placeLabels = [...hero.querySelectorAll('*')].filter(
      node =>
        node.children.length === 0 &&
        node.textContent === '1st Place' &&
        inReach(node)
    )
    expect(
      placeLabels,
      `${viewer} has ${placed ? 'exactly one place badge' : 'no place badge'} across the hero`
    ).length(placed ? 1 : 0)
    return { end: end!, parts: partsOf(end!) }
  }
  async function clear(): Promise<void> {
    await act(async () => {
      root?.unmount()
    })
    document.body.replaceChildren()
  }
  const stackOf = (end: HTMLElement): HTMLElement =>
    end.querySelector<HTMLElement>('[data-testid="hero-stack"]')!

  it('has a manager’s place, Team pill and gear in one row, from its top', async function () {
    const { end, parts } = await card('admin')
    expect(parts).deep.equals(['1st Place', 'Team', 'gear'])
    expect(end.children).length(2)
    const style = getComputedStyle(end)
    expect(style.flexDirection).equals('row')
    expect(style.alignItems).equals('flex-start')
    expect(style.alignSelf).equals('flex-start')
    // Laid out in the row, not floated over the card.
    const gear = end.querySelector<HTMLElement>(
      '[data-testid="team-card-gear"]'
    )!
    expect(gear.querySelector('[aria-label="Manage"]')).not.equals(null)
    for (
      let at: HTMLElement = gear;
      at !== end.parentElement;
      at = at.parentElement!
    )
      expect(getComputedStyle(at).position).not.equals('absolute')
    // The team's name keeps the rest of the row.
    const beside = getComputedStyle(end.previousElementSibling!)
    expect(beside.flexGrow).equals('1')
    expect(beside.minWidth).equals('0px')
  })

  it('stacks the place over Follow for a non-member, and the place alone for a member', async function () {
    const visitor = await card('non-member')
    expect(visitor.parts).deep.equals(['Team', '1st Place', 'Following'])
    await clear()
    const member = await card('member')
    expect(member.parts).deep.equals(['Team', '1st Place'])
  })

  it('keeps the Team pill at the top of a member’s card with no place', async function () {
    const { end, parts } = await card('member', { placed: false })
    expect(parts).deep.equals(['Team'])
    expect([...end.children].find(child => child.textContent !== '')).equals(
      stackOf(end)
    )
    expect(getComputedStyle(end).alignSelf).equals('flex-start')
    expect(getComputedStyle(end).alignItems).equals('flex-start')
  })

  it('takes the gear out of reach as a manager becomes a member, and closes its slot', async function () {
    const manager = await card('admin')
    const slot = manager.end.querySelector<HTMLElement>(
      '[data-testid="slide-slot"]'
    )!
    await act(realFramesDone)
    // Turned by hand: on a busy machine the slot could be closed before it is read.
    const clock = installFrameClock(performance.now())
    try {
      const member = await card('member', { redrawn: true })
      expect(member.end).equals(manager.end)
      expect(slot.isConnected).equals(true)
      expect(member.parts).deep.equals(['Team', '1st Place', 'closing gear'])
      await runFrames(clock, 400)
      // The slot tells of its end in a task of its own.
      await act(async () => {
        await delay(0)
      })
    } finally {
      clock.restore()
    }
    expect(partsOf(manager.end)).deep.equals(['Team', '1st Place'])
    expect(slot.isConnected).equals(true)
    expect(parseFloat(slot.style.width)).equals(0)
  })
})

describe('the team card as things arrive', function () {
  const TEAM = {
    id: 'tem_hawks',
    name: 'Demo Hawks',
    shortName: null,
    logoPath: null,
    logoUrl: null,
    record: null,
    divisionCategory: 'unscheduled',
    canViewPrivate: true,
    kind: 'full'
  } as const
  type Viewer = 'admin' | 'member' | 'visitor'
  interface Shown {
    viewer: Viewer
    placed: boolean
    name: string
  }

  let restoreMotion: () => void
  let restoreWindow: () => void
  let laid: ReturnType<typeof layOutInside> | undefined
  let clock: FrameClock | undefined
  let client: TeamStationClient
  let placed = false
  let revision = 0
  let width = 0
  beforeEach(async () => {
    restoreMotion = preferMotion(false)
    restoreWindow = fakeWindowSize({ width: 390 })
    revision = 0
    const made = nonMemberClient()
    client = made.client
    const [row] = await client.standings('sea_1')
    Object.assign(client, {
      invites: async () => ({ canInvite: true, invites: [] }),
      teamStats: async () => [],
      teamPitchingStats: async () => [],
      standings: async () => (placed ? [row] : [])
    })
  })
  afterEach(() => {
    clock?.restore()
    laid?.restore()
    clock = laid = undefined
    restoreMotion()
    restoreWindow()
  })

  const end = (): HTMLElement =>
    document.querySelector<HTMLElement>('[data-testid="team-card-end"]')!
  const hero = (): HTMLElement => end().parentElement!.parentElement!
  const words = (): HTMLElement[] => [
    ...document.querySelectorAll<HTMLElement>('[data-testid="team-hero-words"]')
  ]
  /** The name's spot beside the controls, and the one below them. */
  const beside = (): HTMLElement => end().previousElementSibling as HTMLElement
  const below = (): HTMLElement =>
    end().parentElement!.nextElementSibling as HTMLElement
  const leaves = (label: string): HTMLElement[] =>
    [...hero().querySelectorAll<HTMLElement>('[dir="auto"]')].filter(
      node => node.textContent === label
    )
  const reached = (label: string): HTMLElement[] =>
    leaves(label).filter(node => node.closest('[aria-hidden="true"]') == null)
  const box = (spot: Element): number => heightOf(spot.firstElementChild!)
  const view = ({ viewer, name }: Shown): React.ReactElement => (
    <TeamScreen
      client={client}
      team={{ ...TEAM, name, canViewPrivate: viewer !== 'visitor' }}
      nonMemberView={viewer === 'visitor'}
      onManage={viewer === 'admin' ? () => undefined : undefined}
      refreshRevision={revision}
      initialTab="team"
      onOpenGame={() => undefined}
    />
  )
  const MEMBER: Shown = { viewer: 'member', placed: false, name: TEAM.name }

  async function open(shown: Partial<Shown> = {}, card = 340): Promise<void> {
    const first = { ...MEMBER, ...shown }
    placed = first.placed
    width = card
    laid = layOutInside(
      () => (document.contains(end()) ? hero() : null),
      heroTopWidths(width, () => (width === 340 ? 120 : 500))
    )
    await render(view(first))
    await laid.tell()
  }
  /**
   * Draws the card again as given, its team read again, and reads what `read`
   * answers in that render and on every frame until all is at rest.
   */
  async function change<T>(shown: Partial<Shown>, read: () => T): Promise<T[]> {
    const next = { ...MEMBER, ...shown }
    placed = next.placed
    revision++
    await act(realFramesDone)
    clock = installFrameClock(performance.now())
    again = root
    await render(view(next))
    const reads = [read()]
    for (let frame = 0; frame < 24; frame++) {
      await act(async () => {
        clock!.advance(16)
      })
      expect(words(), `frame ${frame}`).length(1)
      reads.push(read())
    }
    clock.restore()
    clock = undefined
    return reads
  }
  const between = (reads: number[], low: number, high: number): number =>
    reads.filter(at => at > low && at < high).length
  const rising = (reads: number[]): void => {
    expect(reads).deep.equals([...reads].sort((a, b) => a - b))
  }

  it('moves the name below as a manager’s place arrives, and back as it goes', async function () {
    await open({ viewer: 'admin' })
    expect(words()[0].contains(reached('Demo Hawks')[0])).equals(true)
    expect(beside().contains(words()[0])).equals(true)
    const { marginLeft } = getComputedStyle(beside())
    for (const arrives of [true, false]) {
      const [old] = reached('Demo Hawks')
      const [from, to] = arrives ? [beside(), below()] : [below(), beside()]
      const place = (): HTMLElement => leaves('1st Place')[0]
      const badge = arrives ? undefined : place()
      const reads = await change({ viewer: 'admin', placed: arrives }, () => {
        const [name] = reached('Demo Hawks')
        expect(reached('Demo Hawks')).length(1)
        expect(to.contains(name)).equals(true)
        expect(to.contains(words()[0])).equals(true)
        expect(getComputedStyle(beside()).marginLeft).equals(marginLeft)
        if (old.isConnected) {
          const copy = copyOf(old)
          expect(copy.leaving).equals(true)
          expect(copy.view.style.width).equals('100px')
        }
        const shown = badge ?? place()
        return {
          to: box(to),
          from: box(from),
          name: copyOf(name).opacity,
          old: old.isConnected ? copyOf(old).opacity : 0,
          place: shown.isConnected ? copyOf(shown).opacity : 0
        }
      })
      expect(old.isConnected).equals(false)
      // Beside the controls there is always the height of the tile.
      const tile = heightOf(beside().previousElementSibling!)
      expect(reads[0].to).closeTo(arrives ? 0 : tile, 1)
      expect(reads.at(-1)!.from).closeTo(arrives ? tile : 0, 1)
      const low = reads.map(read => (arrives ? read.to : read.from))
      rising(arrives ? low : low.map(height => -height))
      expect(between(low, 1, Math.max(...low) - 1)).greaterThan(3)
      expect(
        between(
          reads.map(read => read.name),
          0,
          1
        )
      ).greaterThan(3)
      expect(
        between(
          reads.map(read => read.old),
          0,
          1
        )
      ).greaterThan(3)
      expect(
        between(
          reads.map(read => read.place),
          0,
          1
        )
      ).greaterThan(3)
      expect(reached('1st Place')).length(arrives ? 1 : 0)
      await laid!.tell()
    }
  })

  it('fades a place from one spot to the other as a member becomes a manager, and back', async function () {
    await open({ placed: true })
    /** The Team pill, and the place where it is beside it. */
    const level = (): Element =>
      end().querySelector('[data-testid="hero-stack"]')!.firstElementChild!
    expect(level().contains(reached('1st Place')[0])).equals(false)
    expect(beside().contains(words()[0])).equals(true)
    for (const viewer of ['admin', 'member'] as const) {
      const [old] = reached('1st Place')
      const reads = await change({ viewer, placed: true }, () => {
        const [place] = reached('1st Place')
        expect(reached('1st Place')).length(1)
        expect(place).not.equals(old)
        expect(level().contains(place)).equals(viewer === 'admin')
        return {
          came: copyOf(place).opacity,
          went: old.isConnected ? copyOf(old).opacity : 0
        }
      })
      expect(
        between(
          reads.map(read => read.came),
          0,
          1
        )
      ).greaterThan(3)
      expect(
        between(
          reads.map(read => read.went),
          0,
          1
        )
      ).greaterThan(3)
      const spot = viewer === 'admin' ? below() : beside()
      expect(spot.contains(reached('Demo Hawks')[0])).equals(true)
      await laid!.tell()
    }
  })

  it('grows a visitor’s place above Follow, which only moves down', async function () {
    await open({ viewer: 'visitor' })
    const follow = reached('Following')[0]
    const above = (): number => {
      const boxes = [
        ...end().querySelector('[data-testid="hero-stack"]')!.children
      ]
      const at = boxes.findIndex(child => child.contains(follow))
      return boxes.slice(0, at).reduce((sum, child) => sum + heightOf(child), 0)
    }
    const tops = await change({ viewer: 'visitor', placed: true }, above)
    rising(tops)
    expect(between(tops, tops[0] + 1, tops.at(-1)! - 1)).greaterThan(3)
    expect(copyOf(follow).opacity).equals(1)
  })

  it('brings the record in the name’s own box, and keeps the name on a wide card', async function () {
    await open({ viewer: 'admin' }, 1200)
    const [name] = reached('Demo Hawks')
    const heights = await change({ viewer: 'admin', placed: true }, () =>
      box(beside())
    )
    expect(reached('Demo Hawks')).deep.equals([name])
    expect(copyOf(name).opacity).equals(1)
    const [record] = reached('2–0 · 2 played')
    expect(words()[0].contains(record)).equals(true)
    // In the one box that eases, with none inside it.
    expect(
      propsAbove<RevealProps>(record, Reveal).filter(
        ({ testID }) => testID === 'team-hero-words'
      )
    ).length(1)
    expect(propsAbove<RevealProps>(record, Reveal)[0].testID).equals(
      'team-hero-words'
    )
    // Both lines are no taller than the tile: nothing under the card moves.
    for (const height of heights) expect(height).equals(56)
  })

  it('fades a new name in where the old one stands, and the tile’s initials with it', async function () {
    await open()
    const [old] = reached('Demo Hawks')
    const [initials] = reached('DH')
    const reads = await change({ name: 'Visiting Owls' }, () => ({
      name: copyOf(reached('Visiting Owls')[0]).opacity,
      tile: copyOf(reached('VO')[0]).opacity,
      old: old.isConnected ? copyOf(old).opacity : 0,
      initials: initials.isConnected ? copyOf(initials).opacity : 0
    }))
    for (const what of ['name', 'tile', 'old', 'initials'] as const)
      expect(
        between(
          reads.map(read => read[what]),
          0,
          1
        ),
        what
      ).greaterThan(3)
    expect(beside().contains(reached('Visiting Owls')[0])).equals(true)
    expect(old.isConnected || initials.isConnected).equals(false)
  })

  it('stands with its name and tile at the first draw', async function () {
    clock = installFrameClock(performance.now())
    await open({ viewer: 'admin' })
    for (const drawn of ['Demo Hawks', 'DH'])
      expect(copyOf(reached(drawn)[0]).opacity).equals(1)
  })
})

describe('a non-member’s game page', function () {
  const video = asVideoSummary({
    id: 'v1',
    title: 'Game — Home plate',
    numCameras: 1,
    kind: 'primary',
    status: 'ready',
    storage: 'local',
    startAt: '2026-05-02T18:30:00Z',
    durationSec: 300,
    width: 1920,
    height: 1080,
    codecs: null,
    posterUrl: 'https://example.com/poster.jpg'
  })
  const STILL = 'https://example.com/stills/20.jpg'

  async function page(
    signedIn: boolean | null = true,
    onSignIn = () => undefined,
    projectionNonMember = true
  ): Promise<{
    asked: string[]
    moments: Array<[string, number]>
    rerenderSignedIn: (state: boolean | null) => Promise<void>
  }> {
    const asked: string[] = []
    let currentSession = signedIn
    const client = new TeamStationClient({ baseUrl: '/api/v1' })
    client.game = async () => ({
      ...gameFixture,
      nonMemberView: projectionNonMember,
      canScore: false,
      status: 'final',
      awayScore: 3,
      homeScore: 5,
      awayRecord: '0–2',
      homeRecord: '2–0',
      linescore: {
        away: {
          runs: [1, 2],
          r: 3,
          h: null,
          e: null,
          bb: null,
          k: null,
          hr: null,
          hbp: null
        },
        home: {
          runs: [4, 1],
          r: 5,
          h: null,
          e: null,
          bb: null,
          k: null,
          hr: null,
          hbp: null
        }
      },
      // Two angles, so the strip under the picture is drawn.
      videos: [video, { ...video, id: 'v2', title: 'Game — Outfield' }]
    })
    client.teams = async () => {
      if (currentSession !== true) asked.push('teams')
      return []
    }
    client.divisionTeams = async () => {
      if (currentSession !== true) asked.push('divisionTeams')
      return []
    }
    client.eventInfo = async () => {
      if (currentSession !== true) asked.push('eventInfo')
      throw new Error('not an event manager')
    }
    client.gameScheduling = async () => {
      if (currentSession !== true) asked.push('guest scheduling')
      throw new Error('not a scheduler')
    }
    client.highlights = async () =>
      asHighlightsResponse({
        withheld: null,
        droppedCount: 0,
        highlights: [
          {
            eventId: 'e1',
            atBatIndex: 1,
            title: 'Alfonso S doubles',
            startOffsetSec: 20,
            playOffsetSec: 23,
            eventType: 'double',
            isScoringPlay: true,
            stillUrl: STILL,
            description: 'Alfonso S doubles to left.'
          }
        ]
      })
    client.playback = async () => {
      asked.push('playback')
      throw new Error('kept for members')
    }
    client.boxScore = async () => {
      asked.push('boxScore')
      throw new Error('kept for members')
    }
    client.wallTimeline = async () => {
      asked.push('wallTimeline')
      throw new Error('kept for members')
    }
    const moments: Array<[string, number]> = []
    const screen = (state: boolean | null): React.ReactElement => (
      <GameScreen
        client={client}
        gameId="g1"
        autoPlay
        signedIn={state}
        onSignIn={onSignIn}
        onMoment={(id, sec) => {
          moments.push([id, sec])
        }}
      />
    )
    await render(screen(signedIn))
    const rerenderSignedIn = async (state: boolean | null): Promise<void> => {
      currentSession = state
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <NoticesProvider notices={notices}>
              <GestureHandlerRootView>{screen(state)}</GestureHandlerRootView>
            </NoticesProvider>
          </ThemeProvider>
        )
        await delay(10)
      })
    }
    return { asked, moments, rerenderSignedIn }
  }

  it('does not offer sign-in while the session is unknown on video or box score', async () => {
    const { asked, rerenderSignedIn } = await page(null, () => {
      throw new Error('unexpected sign-in')
    })
    expect(
      document
        .querySelector('[aria-label="Play game video"]')
        ?.getAttribute('aria-disabled')
    ).equals('true')
    expect(
      document
        .querySelector('[aria-label^="Play highlight:"]')
        ?.getAttribute('aria-disabled')
    ).equals('true')
    await press('Play game video')
    expect(text()).not.includes('Log in / Sign up')
    expect(document.querySelector('[data-testid="warningSheet"]')).equals(null)
    await press('Box score')
    expect(text()).not.includes('Log in / Sign up')
    expect(document.querySelector('[aria-label="Loading session"]')).not.equals(
      null
    )
    expect(asked).deep.equals([])
    await press('Videos')
    expect(
      document
        .querySelector('[aria-label^="Play highlight:"]')
        ?.getAttribute('aria-disabled')
    ).equals('true')
    await rerenderSignedIn(false)
    expect(document.querySelector('[data-testid="warningSheet"]')).equals(null)
    expect(
      document
        .querySelector('[aria-label^="Play highlight:"]')
        ?.getAttribute('aria-disabled')
    ).not.equals('true')
    await rerenderSignedIn(null)
    expect(
      document
        .querySelector('[aria-label^="Play highlight:"]')
        ?.getAttribute('aria-disabled')
    ).equals('true')
    await rerenderSignedIn(true)
    expect(
      document
        .querySelector('[aria-label^="Play highlight:"]')
        ?.getAttribute('aria-disabled')
    ).not.equals('true')
    await press('Play highlight:')
    expect(document.querySelector('[data-testid="warningSheet"]')).not.equals(
      null
    )
  })

  it('waits for confirmed sign-in before reading a cached member game media', async () => {
    const client = new TeamStationClient({ baseUrl: '/api/v1' })
    const asked: string[] = []
    client.game = async () => ({
      ...gameFixture,
      nonMemberView: false,
      videos: [video]
    })
    client.teams = async () => []
    client.highlights = async () =>
      asHighlightsResponse({ withheld: null, droppedCount: 0, highlights: [] })
    client.playback = async () => {
      asked.push('playback')
      throw new Error('no media')
    }
    client.boxScore = async () => {
      asked.push('boxScore')
      throw new Error('no box')
    }
    client.wallTimeline = async () => {
      asked.push('wallTimeline')
      throw new Error('no timeline')
    }
    const screen = (
      signedIn: boolean | null,
      initialTab: 'watch' | 'boxScore'
    ): React.ReactElement => (
      <GameScreen
        signedIn={signedIn}
        client={client}
        gameId="g1"
        initialTab={initialTab}
        angles={[video.id]}
      />
    )
    await render(screen(null, 'watch'))
    expect(asked).deep.equals([])
    const show = async (
      signedIn: boolean | null,
      tab: 'watch' | 'boxScore'
    ): Promise<void> => {
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <NoticesProvider notices={notices}>
              <GestureHandlerRootView>
                {screen(signedIn, tab)}
              </GestureHandlerRootView>
            </NoticesProvider>
          </ThemeProvider>
        )
        await delay(30)
      })
    }
    await show(null, 'boxScore')
    expect(
      document.querySelector('[role="tab"][aria-selected="true"]')?.textContent
    ).equals('Box score')
    expect(asked).deep.equals([])
    await show(true, 'boxScore')
    expect(asked).includes('playback').and.includes('boxScore')
    await show(true, 'watch')
    expect(asked).includes('wallTimeline')
  })

  it('offers sign-in after true to false with a retained member projection and no protected reads', async () => {
    const { asked, rerenderSignedIn } = await page(true, () => undefined, false)
    asked.length = 0
    await rerenderSignedIn(false)
    await press('Play highlight:')
    expect(document.querySelector('[data-testid="warningSheet"]')).not.equals(
      null
    )
    expect(text()).includes('Log in / Sign up')
    expect(asked).deep.equals([])
  })

  for (const signedIn of [false, true])
    it(`shows posters and blocks main and highlight playback for ${signedIn ? 'nonmembers' : 'guests'}`, async function () {
      let logins = 0
      const { asked, moments } = await page(signedIn, () => {
        logins += 1
      })
      for (const words of ['Owls', 'Hawks', '0–2', '2–0', '3', '5'])
        expect(text()).includes(words)
      expect(document.querySelector('video')).equals(null)
      expect(document.body.innerHTML).includes('https://example.com/poster.jpg')
      expect(document.body.innerHTML).includes(STILL)
      expect(document.querySelector('[data-testid="warningSheet"]')).equals(
        null
      )
      expect(text()).not.includes('All angles')
      await press('Play game video')
      expect(text()).includes(VIDEOS_MEMBERS_ONLY)
      const sheet = document.querySelector('[data-testid="warningSheet"]')!
      expect(getComputedStyle(sheet).backgroundColor).equals(
        'rgb(255, 213, 79)'
      )
      expect(text()).includes(
        signedIn ? 'Request membership' : 'Log in / Sign up'
      )
      await press('Close warning')
      await press('Play highlight:')
      expect(document.querySelector('[data-testid="warningSheet"]')).not.equals(
        null
      )
      expect(text()).not.includes('Alfonso S doubles to left.')
      if (!signedIn) {
        expect(text()).includes(
          'Log in or create an account first to request membership.'
        )
        await press('Log in / Sign up')
        expect(logins).equals(1)
      } else await press('Close warning')
      await act(async () => {
        await delay(350)
      })
      expect(moments).deep.equals([])
      expect(asked).deep.equals([])
    })

  for (const signedIn of [false, true])
    it(`keeps scheduling permissions correct through refresh for ${signedIn ? 'a signed-in nonmember with division rights' : 'a guest'}`, async () => {
      const game = {
        ...gameFixture,
        // Do not let a false projection flag authorize a signed-out viewer.
        nonMemberView: signedIn,
        canScore: false,
        venue: 'Demo Public Field',
        divisionId: 'demo-division',
        startAt: new Date(Date.now() + 86400000).toISOString()
      }
      const client = new TeamStationClient({ baseUrl: '/api/v1' })
      const asked: string[] = []
      let reads = 0
      client.game = async () => {
        reads += 1
        return { ...game }
      }
      client.teams = async () => {
        asked.push('teams')
        return []
      }
      client.divisionTeams = async () => {
        asked.push('divisionTeams')
        return []
      }
      client.gameScheduling = async () => {
        asked.push('scheduling')
        return asGameScheduling({
          game: {
            homeTeamId: 'home',
            awayTeamId: 'away',
            divisionId: null,
            startAt: game.startAt,
            venue: null,
            outsideTournament: null,
            status: 'scheduled',
            exhibition: false,
            timezone: 'UTC'
          },
          version: 'a'.repeat(64),
          canPropose: true,
          withdrawTeamIds: ['home']
        })
      }
      client.eventInfo = async () => {
        asked.push('eventInfo')
        return asEventInfo({
          id: 'g1',
          eventKind: game.eventKind ?? 'game',
          title: null,
          teamId: 'home',
          teamName: 'Hawks',
          startAt: game.startAt,
          endAt: null,
          timezone: 'UTC',
          venue: null,
          address: null,
          latitude: null,
          longitude: null,
          status: game.status,
          canManage: false,
          attendees: [],
          replyUserIds: []
        })
      }
      let openedSettings = 0
      let signIns = 0
      const screen = (session: boolean | null): React.ReactElement => (
        <GameScreen
          client={client}
          gameId="g1"
          signedIn={session}
          initialTab="info"
          onSignIn={() => {
            signIns += 1
          }}
          onSettings={() => {
            openedSettings += 1
          }}
        />
      )
      await render(screen(null))
      expect(asked).deep.equals([])
      expect(
        document.querySelector('[aria-label="Loading session"]')
      ).not.equals(null)
      expect(document.body.textContent).not.includes(
        'Sign in to view event information'
      )
      expect(document.body.textContent).not.includes('Log in / Sign up')
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <NoticesProvider notices={notices}>
              <GestureHandlerRootView>
                {screen(signedIn)}
              </GestureHandlerRootView>
            </NoticesProvider>
          </ThemeProvider>
        )
        await delay(30)
      })
      expect(document.querySelector('[aria-label="Loading session"]')).equals(
        null
      )
      const settings = (): Element | null =>
        document.querySelector('[aria-label="Event settings"][role="button"]')
      if (signedIn) {
        expect(asked.filter(path => path === 'teams')).deep.equals(['teams'])
        expect(asked.filter(path => path === 'divisionTeams')).deep.equals([
          'divisionTeams'
        ])
        expect(asked.filter(path => path === 'scheduling')).deep.equals([
          'scheduling'
        ])
        expect(settings()).not.equals(null)
        await press('Event settings')
        expect(openedSettings).equals(1)
      } else {
        expect(asked).deep.equals([])
        expect(settings()).equals(null)
      }
      const previousReads = reads
      game.status = 'cancelled'
      // Refresh into a different kind of public projection as well: neither
      // authenticated permissions endpoint is appropriate for the guest.
      if (!signedIn) game.eventKind = 'event'
      await act(async () => {
        notices.notifyNow()
        await delay(30)
      })
      expect(reads).greaterThan(previousReads)
      if (signedIn) {
        expect(asked.filter(path => path === 'teams')).deep.equals(['teams'])
        expect(asked.filter(path => path === 'divisionTeams')).deep.equals([
          'divisionTeams'
        ])
        expect(asked.filter(path => path === 'scheduling')).deep.equals([
          'scheduling',
          'scheduling'
        ])
        expect(settings()).not.equals(null)
      } else {
        expect(asked).deep.equals([])
        expect(settings()).equals(null)
        expect(text()).includes('Demo Public Field')
        await press('Log in / Sign up')
        expect(signIns).equals(1)
      }
    })

  it('switches angles without asking for the video', async function () {
    const { asked } = await page()
    await press('Outfield')
    expect(document.querySelector('video')).equals(null)
    expect(
      document.querySelector('[data-testid="gameVideoPreview"]')
    ).not.equals(null)
    expect(asked).deep.equals([])
  })
})

describe('a member’s game Videos tab', function () {
  async function page(
    videos: Array<ReturnType<typeof asVideoSummary>>
  ): Promise<string[]> {
    const asked: string[] = []
    const client = new TeamStationClient({ baseUrl: '/api/v1' })
    client.game = async () => ({
      ...gameFixture,
      status: 'final',
      awayScore: 3,
      homeScore: 5,
      videos
    })
    client.highlights = async () =>
      asHighlightsResponse({ withheld: null, droppedCount: 0, highlights: [] })
    client.teams = async () => []
    client.gameScheduling = async () => {
      throw new Error('not a scheduler')
    }
    client.playback = async () => {
      asked.push('playback')
      // Still on its way: the box shows its spinner meanwhile.
      return await new Promise(() => undefined)
    }
    await render(<GameScreen signedIn client={client} gameId="g1" autoPlay />)
    await act(async () => {
      await delay(10)
    })
    return asked
  }

  it('keeps the player box for a game with a video', async function () {
    const asked = await page([
      asVideoSummary({
        id: 'v1',
        title: 'Game — Home plate',
        numCameras: 1,
        kind: 'primary',
        status: 'ready',
        storage: 'local',
        startAt: '2026-05-02T18:30:00Z',
        durationSec: 300,
        width: 1920,
        height: 1080,
        codecs: null
      })
    ])
    expect(playerBox()).equals(true)
    expect(document.querySelector('[data-testid="gameVideoNotice"]')).equals(
      null
    )
    expect(asked).deep.equals(['playback'])
  })

  it('says there are no videos, readably, with no player box, for a game without one', async function () {
    const asked = await page([])
    noPlayerBox()
    const empty = document.querySelector('[data-testid="stream-empty-state"]')
    const title = empty!.querySelector('[role="alert"]')
    expect(title?.textContent).equals('No videos')
    readable(title ?? null)
    expect(text()).not.includes(VIDEOS_MEMBERS_ONLY)
    // Nothing recorded, so no highlights to list, nor a heading over none.
    expect(text()).not.includes('Highlights')
    expect(asked).deep.equals([])
  })

  it('leaves saying so to the camera area on a phone, with no notice or player box', async function () {
    const platform = Platform as { OS: string }
    const previous = platform.OS
    try {
      platform.OS = 'ios'
      await page([])
      noPlayerBox()
      expect(document.querySelector('[data-testid="gameVideoNotice"]')).equals(
        null
      )
    } finally {
      platform.OS = previous
    }
  })
})
