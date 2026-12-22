import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import {
  asBattingRow,
  asGameSummary,
  asPitchingRow,
  asRosterEntry,
  type GamesPageQuery,
  type GameSummary,
  type ScheduleEntry,
  type StaffEntry,
  type TeamStationClient,
  type TeamSummary
} from '../../common/api'
import { HttpError } from '../../common/errors'
import type { GroupDetail } from '../../common/publicGroups'
import type { SponsoredRow } from '../../common/sponsors/types'
import { BASEBALL_STAT_FLAGS, type StatFlags } from '../../common/statFlags'
import { userIdOfGumbo } from '../../common/userId'
import {
  chatAgeSheet,
  clickPill,
  pillTabs,
  pressChatAge,
  TestChatAge
} from '../../test/chatAgeTesting'
import { preferMotion, restoreMotion } from '../../test/motionPreference'
import { pageOfGames } from '../../test/pageOf'
import type { TabCorrection } from '../chat/AgeGate'
import { ThemeProvider } from '../theme/ThemeContext'
import type { GameListOpenOptions } from './gameListOptions'
import { staffSubtitle, TeamScreen } from './TeamScreen'

/**
 * U1: the team page for somebody who only follows the team, and the Follow
 * toggle for anybody not on it, against a fake client.
 */
let root: Root | undefined

// What a read changes stands at once, as nothing here is laid out: with
// Reduce Motion on, the page's own answer, it would wait for a fade.
beforeEach(async () => {
  await preferMotion(false)
})
afterEach(async () => {
  await restoreMotion()
})

const delay = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

const text = (): string => document.body.textContent ?? ''

async function render(element: React.ReactElement): Promise<void> {
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(<ThemeProvider>{element}</ThemeProvider>)
    await delay(10)
  })
  await act(async () => {
    await delay(10)
  })
}

function controls(): HTMLElement[] {
  return [
    ...document.querySelectorAll<HTMLElement>('[role="button"], [role="tab"]')
  ]
}

function control(label: string): HTMLElement | undefined {
  return controls().find(
    node =>
      (node.getAttribute('aria-label') ?? '').startsWith(label) ||
      (node.textContent ?? '') === label
  )
}

async function press(label: string): Promise<void> {
  const found = control(label)
  expect(found, label).not.equals(undefined)
  await act(async () => {
    found!.click()
    await delay(10)
  })
  // A tab chosen for the first time is drawn once it has slid in.
  if (found!.getAttribute('role') === 'tab')
    await act(async () => {
      await delay(350)
    })
}

const tabs = (): string[] =>
  [...document.querySelectorAll<HTMLElement>('[role="tab"]')].map(
    node => node.textContent ?? ''
  )

const hawks: TeamSummary = {
  id: 'tem_hawks',
  name: 'Hawks',
  shortName: null,
  logoPath: null,
  logoUrl: null,
  record: null,
  kind: 'full',
  canViewPrivate: false,
  divisionCategory: 'unscheduled'
}

const schedule: ScheduleEntry[] = [
  {
    gameId: 'gam_final',
    startsAt: '2027-04-03T17:00:00.000Z',
    homeTeam: { id: 'tem_hawks', name: 'Hawks' },
    awayTeam: { id: 'tem_owls', name: 'Owls' },
    venue: 'Northpoint Field 1'
  },
  {
    gameId: 'gam_next',
    startsAt: '2027-04-17T17:00:00.000Z',
    homeTeam: { id: 'tem_owls', name: 'Owls' },
    awayTeam: { id: 'tem_hawks', name: 'Hawks' },
    venue: null
  }
]

const staff: StaffEntry[] = [
  {
    userId: userIdOfGumbo(11),
    shortName: 'Harper H',
    avatarUrl: null,
    roles: ['admin']
  },
  {
    userId: userIdOfGumbo(12),
    shortName: 'Hank C',
    avatarUrl: null,
    roles: ['coach', 'scorekeeper']
  }
]

const roster = [
  asRosterEntry({
    userId: userIdOfGumbo(11),
    shortName: 'Harper H',
    jersey: null,
    positions: [],
    isPlayer: false,
    role: 'owner',
    group: 'coach',
    section: 'admin',
    staffRoles: [],
    inheritedFrom: null
  }),
  asRosterEntry({
    userId: userIdOfGumbo(12),
    shortName: 'Hank C',
    jersey: null,
    positions: [],
    isPlayer: false,
    role: 'member',
    section: 'staff',
    staffRoles: ['coach', 'scorekeeper'],
    inheritedFrom: null
  }),
  asRosterEntry({
    userId: userIdOfGumbo(21),
    shortName: 'Pat P',
    jersey: '7',
    positions: ['SS'],
    isPlayer: true,
    role: 'member',
    group: 'player',
    section: 'player',
    staffRoles: [],
    inheritedFrom: null
  })
]

interface Calls {
  asked: string[]
  follows: Array<{ kind: string; id: string }>
  unfollows: Array<{ kind: string; id: string }>
}

function fakeClient(patch: Record<string, unknown> = {}): {
  client: TeamStationClient
  calls: Calls
} {
  const calls: Calls = { asked: [], follows: [], unfollows: [] }
  const asked =
    <T,>(name: string, answer: T) =>
    async (): Promise<T> => {
      calls.asked.push(name)
      return answer
    }
  const gamesOnList = [
    asGameSummary({
      id: 'gam_final',
      homeTeamId: 'tem_hawks',
      awayTeamId: 'tem_owls',
      homeTeamName: 'Hawks',
      awayTeamName: 'Owls',
      divisionId: 'sea_1',
      startAt: '2027-04-03T17:00:00.000Z',
      venue: 'Northpoint Field 1',
      status: 'final',
      homeScore: 6,
      awayScore: 3,
      ingestStatus: 'ok',
      videoCount: 1
    }),
    asGameSummary({
      id: 'gam_next',
      homeTeamId: 'tem_owls',
      awayTeamId: 'tem_hawks',
      homeTeamName: 'Owls',
      awayTeamName: 'Hawks',
      divisionId: 'sea_1',
      startAt: '2027-04-17T17:00:00.000Z',
      venue: null,
      status: 'scheduled',
      homeScore: null,
      awayScore: null,
      ingestStatus: 'ok',
      videoCount: 0
    })
  ]
  const client = {
    teamSchedule: asked('teamSchedule', schedule),
    teamStaff: asked('teamStaff', staff),
    roster: asked('roster', roster),
    teamGamesPage: async (_id: string, query?: GamesPageQuery) =>
      await asked('teamGamesPage', pageOfGames(gamesOnList, query))(),
    teamStats: asked('teamStats', []),
    teamPitchingStats: asked('teamPitchingStats', []),
    teamStatsTable: asked('teamStatsTable', {
      lines: [],
      statFlags: BASEBALL_STAT_FLAGS
    }),
    teamPitchingStatsTable: asked('teamPitchingStatsTable', {
      lines: [],
      statFlags: BASEBALL_STAT_FLAGS
    }),
    standings: asked('standings', []),
    follows: asked('follows', [{ kind: 'team', id: hawks.id }]),
    follow: async (group: { kind: string; id: string }) => {
      calls.follows.push(group)
      return true
    },
    unfollow: async (group: { kind: string; id: string }) => {
      calls.unfollows.push(group)
      return false
    },
    ...patch
  } as unknown as TeamStationClient
  return { client, calls }
}

describe('TeamScreen for a fan', function () {
  afterEach(async function () {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
  })

  it('opens public games without playback and keeps player pages and figures private', async function () {
    const { client, calls } = fakeClient()
    const opened: string[] = []
    const tabsSaid: Array<[string, TabCorrection | undefined]> = []
    const options: Array<GameListOpenOptions | undefined> = []
    await render(
      <TeamScreen
        client={client}
        nonMemberView
        team={{ ...hawks, access: 'fan', following: true, onTeam: false }}
        initialTab="videos"
        onTab={(tab, correcting) => {
          tabsSaid.push([tab, correcting])
        }}
        onOpenGame={(gameId, _title, request) => {
          opened.push(gameId)
          options.push(request)
        }}
        onOpenPlayer={() => {
          opened.push('player')
        }}
      />
    )
    expect(tabs()).deep.equals(['Videos', 'Schedule', 'Team', 'Stats', 'Chats'])
    expect(tabsSaid).deep.equals([])
    expect([...calls.asked].sort()).deep.equals([
      'follows',
      'roster',
      'standings',
      'teamGamesPage',
      'teamGamesPage'
    ])

    await press('Hawks vs Owls')
    expect(opened).deep.equals(['gam_final'])
    expect(options).deep.equals([{ tab: 'watch', autoPlay: false }])
    await press('Schedule')
    // Published games open without private RSVP controls or playback.
    expect(text()).contains('2 games')
    expect(text()).contains('vs Owls')
    expect(text()).contains('@ Owls')
    expect(text()).contains('Northpoint Field 1')
    await press('vs Owls')
    expect(opened).deep.equals(['gam_final', 'gam_final'])
    expect(options[1]).deep.equals({ autoPlay: false })
    expect(control('RSVP')).equals(undefined)

    // The team: the staff with their roles, then the players.
    await press('Team')
    expect(text()).contains('Harper H')
    expect(text()).contains('ADMINS')
    expect(text()).contains('Coach · Scorekeeper')
    expect(text()).contains('Pat P')
    expect(text()).contains('#7')
    // Nobody's name opens a player page the fan cannot read.
    expect(control('Pat P')).equals(undefined)
    expect(opened).deep.equals(['gam_final', 'gam_final'])
    await press('Stats')
    expect(text()).contains(
      'You need to be a member of this team to see individual player stats.'
    )
    expect(text()).not.contains('BATTING')
    expect(text()).not.contains('PITCHING')
    expect([...calls.asked].sort()).deep.equals([
      'follows',
      'roster',
      'standings',
      'teamGamesPage',
      'teamGamesPage'
    ])
  })

  it('opens on the Team tab when the address says roster', async function () {
    const { client } = fakeClient({
      teamSchedule: async () => [],
      teamGamesPage: async (_id: string, query?: GamesPageQuery) =>
        pageOfGames([], query),
      roster: async () => [],
      teamStaff: async () => []
    })
    await render(
      <TeamScreen
        client={client}
        nonMemberView
        team={{ ...hawks, access: 'fan', following: true, onTeam: false }}
        initialTab="roster"
        onOpenGame={() => undefined}
      />
    )
    // An empty team keeps its Admins, Staff, Players and Spectators, each
    // with 0, and a non-member sees no add.
    expect(text()).contains('ADMINS0STAFF0PLAYERS0SPECTATORS0')
    expect(text()).not.contains('Add Staff')
    await press('Schedule')
    expect(text()).contains('No games scheduled.')
  })

  it('links to the team’s chats the person is in', async function () {
    const { client } = fakeClient()
    const opened: string[] = []
    await render(
      <TeamScreen
        client={client}
        nonMemberView
        team={{ ...hawks, access: 'fan', following: true, onTeam: false }}
        onOpenGame={() => undefined}
        chats={[{ id: 'cnv_fans', title: 'Hawks Fans', label: 'Fans' }]}
        onOpenChat={chat => opened.push(chat.id)}
      />
    )
    expect(control('Open Fans')).equals(undefined)
    await press('Chats')
    await press('Open Fans')
    expect(opened).deep.equals(['cnv_fans'])
  })

  it('shows its chats while the team is still loading', async function () {
    const { client } = fakeClient({
      teamGamesPage: async () => await new Promise(() => undefined)
    })
    await render(
      <TeamScreen
        client={client}
        nonMemberView
        team={{ ...hawks, access: 'fan', following: true, onTeam: false }}
        initialTab="chats"
        onOpenGame={() => undefined}
        chats={[{ id: 'cnv_fans', title: 'Hawks Fans', label: 'Fans' }]}
        onOpenChat={() => undefined}
      />
    )
    expect(text()).contains('Loading…')
    expect(control('Open Fans')).not.equals(undefined)
  })

  it('turns Following back into Follow and follows the same group again', async function () {
    const { client, calls } = fakeClient()
    await render(
      <TeamScreen
        client={client}
        nonMemberView
        team={{ ...hawks, access: 'fan', following: true, onTeam: false }}
        onOpenGame={() => undefined}
      />
    )
    await press('Unfollow Hawks')
    expect(calls.unfollows).deep.equals([{ kind: 'team', id: 'tem_hawks' }])
    expect(control('Follow Hawks')).not.equals(undefined)
    await press('Follow Hawks')
    expect(calls.follows).deep.equals([{ kind: 'team', id: 'tem_hawks' }])
    expect(control('Unfollow Hawks')).not.equals(undefined)
  })

  it('keeps a failed follow available without falsely showing Following', async function () {
    const { client } = fakeClient({
      follows: async () => [],
      follow: async () => {
        throw new HttpError('notFound', 'Not found')
      }
    })
    await render(
      <TeamScreen
        client={client}
        nonMemberView
        team={{ ...hawks, access: 'member', following: false, onTeam: false }}
        onOpenGame={() => undefined}
      />
    )
    await press('Follow Hawks')
    expect(control('Follow Hawks')).not.equals(undefined)
    expect(control('Unfollow Hawks')).equals(undefined)
  })
})

describe('TeamScreen for the team’s own people', function () {
  afterEach(async function () {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
  })

  it('offers no Follow to somebody on the team, or when nobody said', async function () {
    for (const team of [
      { ...hawks, access: 'member' as const, onTeam: true },
      hawks
    ]) {
      const { client, calls } = fakeClient()
      await render(
        <TeamScreen client={client} team={team} onOpenGame={() => undefined} />
      )
      expect(tabs()).deep.equals([
        'Videos',
        'Schedule',
        'Team',
        'Stats',
        'Chats'
      ])
      expect(control('Follow Hawks')).equals(undefined)
      expect(control('Following Hawks')).equals(undefined)
      expect(calls.asked).to.include('teamGamesPage')
      expect(calls.asked).not.to.include('teamSchedule')
      await act(async () => {
        root?.unmount()
      })
    }
  })
})

describe('TeamScreen batting and pitching tables', function () {
  afterEach(async function () {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
  })

  it('keeps the names outside the sideways scroll and the figures in it', async function () {
    const line = {
      userId: userIdOfGumbo(31),
      shortName: 'Mookie B',
      teamId: hawks.id,
      pa: 4,
      ab: 3,
      h: 2,
      singles: 2,
      doubles: 0,
      triples: 0,
      hr: 0,
      bb: 1,
      k: 0,
      hbp: 0,
      rbi: 1,
      rates: { avg: 0.667 }
    }
    const { client } = fakeClient({
      teamStatsTable: async () => ({
        lines: [asBattingRow(line)],
        statFlags: BASEBALL_STAT_FLAGS
      }),
      teamPitchingStatsTable: async () => ({
        lines: [
          asPitchingRow({
            ...line,
            shortName: 'Tyler G',
            ip: '2.0',
            outs: 6,
            bf: 8,
            r: 1,
            rates: {}
          })
        ],
        statFlags: BASEBALL_STAT_FLAGS
      })
    })
    await render(
      <TeamScreen
        client={client}
        team={{ ...hawks, access: 'member' as const, onTeam: true }}
        initialTab="stats"
        onOpenGame={() => undefined}
      />
    )
    const leaves = [...document.querySelectorAll<HTMLElement>('*')].filter(
      node => node.children.length === 0
    )
    for (const [name, last] of [
      ['Mookie B', 'PIK'],
      ['Tyler G', 'BAA']
    ]) {
      const cell = leaves.find(node => node.textContent === name)!
      expect(cell, name).not.equals(undefined)
      const column = cell.closest('[data-testid="frozen-names"]')
      expect(column, `${name} frozen`).not.equals(null)
      const figures = column!.parentElement!.querySelector(
        ':scope > [data-testid="frozen-figures"]'
      )!
      expect(figures.contains(cell)).equals(false)
      expect(
        [...figures.querySelectorAll('*')].some(
          node => node.textContent === last && node.children.length === 0
        ),
        `${last} scrolls`
      ).equals(true)
      expect(getComputedStyle(cell).position).not.equals('sticky')
    }
    // With nothing to open a player, a name is text, not a disabled control.
    for (const names of document.querySelectorAll(
      '[data-testid="frozen-names"]'
    )) {
      expect(names.querySelector('[aria-disabled]')).equals(null)
      expect(names.querySelector('[role="button"]')).equals(null)
    }
  })
})

describe('TeamScreen’s stat tables for a member', function () {
  afterEach(async function () {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
  })

  it('opens a player from their name, with the team', async function () {
    const line = {
      userId: userIdOfGumbo(31),
      shortName: 'Mookie B',
      teamId: hawks.id,
      pa: 4,
      ab: 3,
      h: 2,
      singles: 2,
      doubles: 0,
      triples: 0,
      hr: 0,
      bb: 1,
      k: 0,
      hbp: 0,
      rbi: 1,
      rates: { avg: 0.667 }
    }
    const { client } = fakeClient({
      teamStatsTable: async () => ({
        lines: [asBattingRow(line)],
        statFlags: BASEBALL_STAT_FLAGS
      })
    })
    const opened: unknown[] = []
    await render(
      <TeamScreen
        client={client}
        team={hawks}
        initialTab="stats"
        onOpenGame={() => undefined}
        onOpenPlayer={(userId, name, from) => opened.push([userId, name, from])}
      />
    )
    await act(async () => {
      document
        .querySelector<HTMLElement>('[aria-label="Open Mookie B"]')!
        .click()
    })
    expect(opened).deep.equals([
      [line.userId, 'Mookie B', { teamId: hawks.id }]
    ])
  })
})

describe('TeamScreen’s stat tables by the games’ rules', function () {
  afterEach(async function () {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
  })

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
  const line = {
    userId: userIdOfGumbo(31),
    shortName: 'Mookie B',
    teamId: hawks.id,
    pa: 4,
    ab: 3,
    h: 2,
    singles: 2,
    doubles: 0,
    triples: 0,
    hr: 0,
    bb: 1,
    k: 0,
    hbp: 0,
    rbi: 1,
    rates: { avg: 0.667, mba: 0.75 }
  }
  /** The header labels the tables draw, each table's joined by a space. */
  const headers = (): string[] =>
    [...document.querySelectorAll('[data-testid="frozen-figures"]')].map(
      figures =>
        [...figures.querySelectorAll<HTMLElement>('*')]
          .filter(node => node.children.length === 0)
          .map(node => node.textContent ?? '')
          .join(' ')
    )

  async function tablesUnder(flags: StatFlags): Promise<string[]> {
    const { client, calls } = fakeClient({
      teamStatsTable: async () => {
        calls.asked.push('teamStatsTable')
        return { lines: [asBattingRow(line)], statFlags: flags }
      },
      teamPitchingStatsTable: async () => {
        calls.asked.push('teamPitchingStatsTable')
        return {
          lines: [
            asPitchingRow({
              ...line,
              shortName: 'Tyler G',
              ip: '2.0',
              outs: 6,
              bf: 8,
              r: 1,
              ilp: 1,
              rates: {}
            })
          ],
          statFlags: flags
        }
      }
    })
    await render(
      <TeamScreen
        client={client}
        team={{ ...hawks, access: 'member' as const, onTeam: true }}
        initialTab="stats"
        onOpenGame={() => undefined}
      />
    )
    expect(calls.asked)
      .includes('teamStatsTable')
      .and.includes('teamPitchingStatsTable')
    expect(calls.asked)
      .not.includes('teamStats')
      .and.not.includes('teamPitchingStats')
    return headers()
  }

  it('draws MBA and ILP, and not SB or BK, for iPride’s games', async function () {
    const [batting, pitching] = await tablesUnder(IPRIDE)
    expect(batting).match(/ AVG MBA /)
    expect(batting).not.match(/ SB /)
    expect(batting).includes('.750')
    expect(pitching).match(/ ILP /)
    expect(pitching).not.match(/ BK /)
    expect(text()).includes('MBA - ')
  })

  it('draws today’s columns for Baseball’s', async function () {
    const [batting, pitching] = await tablesUnder(BASEBALL_STAT_FLAGS)
    expect(batting).match(/ AVG OBP /)
    expect(batting).match(/ SB /)
    expect(batting).not.includes('MBA')
    expect(pitching).match(/ BK /)
    expect(pitching).not.includes('ILP')
  })

  it('draws no LBFP, which does not add up over many games, in the table or the key', async function () {
    const [, pitching] = await tablesUnder(BASEBALL_STAT_FLAGS)
    expect(pitching).match(/ #P S/)
    expect(text()).includes('#P - Number of pitches')
    expect(text()).not.includes('LBFP')
  })
})

describe('a team page before the age sheet is agreed to', function () {
  afterEach(async function () {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
  })

  it('keeps the Chats pill, asks on it, and Not Now returns to the tab before', async function () {
    const chatList = (): Element | null =>
      document.querySelector('[data-testid="entity-chat-list"]')
    // As long as a loaded machine needs, rather than a set number of frames.
    const until = async (met: () => boolean): Promise<void> => {
      for (let tries = 0; !met() && tries < 100; tries++)
        await act(async () => {
          await new Promise(resolve => setTimeout(resolve, 20))
        })
    }
    const { client } = fakeClient()
    await render(
      <TestChatAge access="ask">
        <TeamScreen
          client={client}
          team={hawks}
          chats={[{ id: 'cnv_hawks', title: 'Hawks chat' }]}
          onOpenGame={() => undefined}
          onOpenChat={() => undefined}
        />
      </TestChatAge>
    )
    expect(tabs()).includes('Chats')
    await act(async () => {
      clickPill('Schedule')
    })
    await until(() => pillTabs().selected === 'Schedule')
    await act(async () => {
      clickPill('Chats')
    })
    await until(() => chatAgeSheet() != null)
    expect(chatAgeSheet()).not.equals(null)
    expect(chatList()).equals(null)
    await act(async () => {
      pressChatAge('close')
    })
    await until(() => chatAgeSheet() == null)
    expect(chatAgeSheet()).equals(null)
    expect(pillTabs().selected).equals('Schedule')
    await act(async () => {
      clickPill('Chats')
    })
    await until(() => chatAgeSheet() != null)
    await act(async () => {
      pressChatAge('adult')
    })
    await until(() => chatAgeSheet() == null && chatList() != null)
    expect(chatAgeSheet()).equals(null)
    expect(chatList()).not.equals(null)
  })

  it('opens a Chats address under the sheet, and Not Now lands on Videos', async function () {
    const { client } = fakeClient()
    await render(
      <TestChatAge access="ask">
        <TeamScreen
          client={client}
          team={hawks}
          initialTab="chats"
          chats={[{ id: 'cnv_hawks', title: 'Hawks chat' }]}
          onOpenGame={() => undefined}
          onOpenChat={() => undefined}
        />
      </TestChatAge>
    )
    expect(chatAgeSheet()).not.equals(null)
    await act(async () => {
      pressChatAge('close')
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    expect(pillTabs().selected).equals('Videos')
  })
})

describe('staffSubtitle', function () {
  it('names every role, administrator first as the server sends them', function () {
    expect(staffSubtitle(staff[1])).equals('Coach · Scorekeeper')
    expect(
      staffSubtitle({
        userId: userIdOfGumbo(1),
        shortName: 'V',
        avatarUrl: null,
        roles: ['songkeeper', 'videographer']
      })
    ).equals('Songkeeper · Videographer')
  })
})

describe('a team’s page, from the first page of its lists', function () {
  afterEach(async function () {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
  })

  const rows = (ids: string[], divisionId: string): GameSummary[] =>
    ids.map(id =>
      asGameSummary({
        id,
        homeTeamId: 'tem_hawks',
        awayTeamId: 'tem_owls',
        homeTeamName: 'Hawks',
        awayTeamName: 'Owls',
        divisionId,
        startAt: '2027-04-03T17:00:00.000Z',
        venue: 'Northpoint Field 1',
        status: 'scheduled',
        homeScore: null,
        awayScore: null,
        videoCount: 0,
        ingestStatus: 'none',
        pendingApproval: false,
        pendingRequestId: null
      })
    )
  const counts = {
    total: 345,
    upcoming: 120,
    withVideo: 65,
    videos: 80,
    newestDivisionId: 'sea_newest'
  }
  const read = async (
    tab: string
  ): Promise<{
    asked: Array<GamesPageQuery | undefined>
    stats: unknown[]
  }> => {
    const asked: Array<GamesPageQuery | undefined> = []
    const stats: unknown[] = []
    const { client } = fakeClient({
      teamGamesPage: async (_id: string, query?: GamesPageQuery) => {
        asked.push(query)
        return {
          // Rows of an older division, which the list's counts see past.
          items: rows(['gam_a'], 'sea_older'),
          nextCursor: null,
          prevCursor: null,
          anchorId: query?.around == null ? null : 'gam_a',
          counts
        }
      },
      teamStatsTable: async (_id: string, divisionId?: string) => {
        stats.push(divisionId)
        return { lines: [], statFlags: BASEBALL_STAT_FLAGS }
      },
      teamPitchingStatsTable: async () => ({
        lines: [],
        statFlags: BASEBALL_STAT_FLAGS
      }),
      standings: async () => []
    })
    await render(
      <TeamScreen
        client={client}
        team={hawks}
        initialTab={tab}
        onOpenGame={() => undefined}
      />
    )
    return { asked, stats }
  }

  it('opens a scheduled practice with a title that has no trailing space', async () => {
    const opened: Array<[string, string]> = []
    const { client } = fakeClient({
      teamGamesPage: async () => ({
        items: [
          {
            ...rows(['gam_practice'], 'sea_newest')[0],
            eventKind: 'event',
            eventType: 'practice',
            title: null
          }
        ],
        nextCursor: null,
        prevCursor: null,
        anchorId: null,
        counts
      })
    })
    await render(
      <TeamScreen
        client={client}
        team={hawks}
        initialTab="schedule"
        onOpenGame={(id, title) => opened.push([id, title])}
      />
    )
    const row = document.querySelector<HTMLElement>(
      '[data-testid="schedule-display-row"]'
    )!
    expect(row).not.equals(null)
    await act(async () => {
      row.click()
      await delay(10)
    })
    expect(opened).deep.equals([['gam_practice', 'Practice']])
  })

  it('says what the whole list holds, and reads the newest division’s figures', async function () {
    const { asked, stats } = await read('schedule')
    expect(asked).deep.equals([
      { around: 'next', order: 'asc' },
      { hasVideo: true }
    ])
    expect(text()).contains('345 games, 120 to play')
    expect(stats).deep.equals(['sea_newest'])
  })

  it('counts the library from the same answer', async function () {
    await read('videos')
    expect(text()).contains('65 with video')
  })

  it('says a team it could not read failed, with Retry, and no spinner', async function () {
    let down = true
    const asked: Array<GamesPageQuery | undefined> = []
    const { client } = fakeClient({
      teamGamesPage: async (_id: string, query?: GamesPageQuery) => {
        asked.push(query)
        if (down) throw new HttpError('internal', 'Something went wrong')
        return {
          items: rows(['gam_a'], 'sea_newest'),
          nextCursor: null,
          prevCursor: null,
          anchorId: query?.around == null ? null : 'gam_a',
          counts
        }
      },
      teamStatsTable: async () => ({
        lines: [],
        statFlags: BASEBALL_STAT_FLAGS
      }),
      teamPitchingStatsTable: async () => ({
        lines: [],
        statFlags: BASEBALL_STAT_FLAGS
      }),
      standings: async () => []
    })
    await render(
      <TeamScreen
        client={client}
        team={hawks}
        initialTab="schedule"
        onOpenGame={() => undefined}
      />
    )
    expect(text()).contains('Something went wrong')
    expect(document.querySelector('[aria-label="Loading games"]')).equals(null)
    expect(text()).not.contains('No games scheduled.')
    expect(control('Retry')).not.equals(undefined)
    for (const tab of ['Videos', 'Schedule']) {
      await press(tab)
      expect(document.querySelector('[aria-label="Loading games"]')).equals(
        null
      )
      expect(control('Retry')).not.equals(undefined)
    }
    down = false
    asked.length = 0
    await act(async () => {
      control('Retry')!.click()
      await delay(10)
    })
    await act(async () => {
      await delay(10)
    })
    expect(asked).deep.equals([
      { around: 'next', order: 'asc' },
      { hasVideo: true }
    ])
    expect(text()).not.contains('Something went wrong')
    expect(text()).contains('345 games, 120 to play')
    // A page kept out of sight is drawn again as it comes on show.
    await press('Videos')
    expect(text()).contains('65 with video')
    expect(
      document.querySelector('[data-testid="paged-list-empty-failed"]')
    ).equals(null)
  })
})

describe('U34 TeamScreen’s sponsored rows', function () {
  afterEach(async function () {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
  })

  const row = (id: string, startsAt: string, title: string): SponsoredRow => ({
    id,
    leagueId: 'lea_al',
    logoUrl: '',
    backgroundUrl: '',
    title,
    message: 'Fresh bread after games.',
    url: 'https://example.test/bread',
    textColor: 'white',
    startsAt
  })

  it('places its league’s rows among the team’s games at their times, before the first and after the last of a complete list', async function () {
    const asked: unknown[] = []
    const { client } = fakeClient({
      sponsorRows: async (query: unknown) => {
        asked.push(query)
        return [
          row('srw_between', '2027-04-10T17:00:00.000Z', 'Harbor Bakery'),
          row('srw_first', '2027-03-01T17:00:00.000Z', 'Early Diner'),
          row('srw_last', '2027-05-01T17:00:00.000Z', 'Late Garage')
        ]
      }
    })
    await render(
      <TeamScreen
        client={client}
        team={hawks}
        initialTab="schedule"
        onOpenGame={() => undefined}
      />
    )
    expect(asked).deep.equals([{ team: 'tem_hawks' }])
    const page = text()
    const places = [
      'Early Diner',
      'vs Owls',
      'Harbor Bakery',
      '@ Owls',
      'Late Garage'
    ].map(each => page.indexOf(each))
    expect(places[0]).greaterThan(-1)
    expect([...places].sort((a, b) => a - b)).deep.equals(places)
    expect(
      document.querySelectorAll('[data-testid="sponsored-schedule-row"]')
    ).length(3)
  })

  it('places a row just before the next game while older games are still to read, and none before the first read', async function () {
    const older: Array<string | undefined> = []
    const game = (id: string, startAt: string, done: boolean): GameSummary =>
      asGameSummary({
        id,
        homeTeamId: 'tem_owls',
        awayTeamId: 'tem_hawks',
        homeTeamName: 'Owls',
        awayTeamName: 'Hawks',
        divisionId: 'sea_1',
        startAt,
        venue: null,
        status: done ? 'final' : 'scheduled',
        homeScore: done ? 2 : null,
        awayScore: done ? 1 : null,
        ingestStatus: 'ok',
        videoCount: 0
      })
    const { client } = fakeClient({
      sponsorRows: async () => [
        row('srw_before_next', '2027-04-10T17:00:00.000Z', 'Harbor Bakery'),
        row('srw_unread', '2027-03-01T17:00:00.000Z', 'Early Diner')
      ],
      // The page around the next game, with the last game played before it
      // and an older page not read: its read never comes back.
      teamGamesPage: async (_id: string, query?: GamesPageQuery) => {
        if (query?.cursor != null) {
          older.push(query.cursor)
          return await new Promise(() => undefined)
        }
        return {
          items: [
            game('gam_last_played', '2027-04-03T17:00:00.000Z', true),
            game('gam_next', '2027-04-17T17:00:00.000Z', false)
          ],
          nextCursor: null,
          prevCursor: 'prev:older',
          anchorId: query?.around == null ? null : 'gam_next',
          counts: null
        }
      }
    })
    await render(
      <TeamScreen
        client={client}
        team={hawks}
        initialTab="schedule"
        onOpenGame={() => undefined}
      />
    )
    const page = text()
    const bakery = page.indexOf('Harbor Bakery')
    expect(bakery).greaterThan(-1)
    // Between the last game played and the next one, with the older page
    // still out.
    const cells = [
      ...document.querySelectorAll(
        '[data-testid="scheduleGame"], [data-testid="sponsored-row-cell"]'
      )
    ].map(cell =>
      cell.getAttribute('data-testid') === 'scheduleGame'
        ? 'game'
        : (cell.textContent ?? '')
    )
    expect(cells.length).equals(3)
    expect(cells[0]).equals('game')
    expect(cells[1]).contains('Harbor Bakery')
    expect(cells[2]).equals('game')
    // An older page may hold games after the earlier row: it waits for it.
    expect(page).not.contains('Early Diner')
  })

  it('reads no rows for a visitor’s public page, which reads its own', async function () {
    const asked: unknown[] = []
    const { client } = fakeClient({
      sponsorRows: async (query: unknown) => {
        asked.push(query)
        return []
      },
      publicGamesPage: async () => pageOfGames([])
    })
    await render(
      <TeamScreen
        client={client}
        team={hawks}
        publicDetail={
          {
            group: { id: 'tem_hawks', kind: 'team', name: 'Hawks' },
            parents: [],
            staff: [],
            children: [],
            competingTeams: [],
            participatingDivisions: []
          } as unknown as GroupDetail
        }
        initialTab="schedule"
        onOpenGame={() => undefined}
      />
    )
    expect(asked).deep.equals([{ team: 'tem_hawks', public: true }])
  })
})
