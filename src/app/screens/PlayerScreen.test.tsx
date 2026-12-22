import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, StrictMode, useLayoutEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { AccessibilityInfo } from 'react-native'

import {
  asBattingRow,
  asChatConversation,
  asPersonProfile,
  asPitchingRow,
  asPlayerDetail,
  asRosterEntry,
  type BattingRow,
  type MyRoles,
  type OpponentDivisionSplit,
  type PitchingRow,
  type PlayerHighlights,
  type PlayerStats,
  type PlayerTeam,
  type TeamStationClient
} from '../../common/api'
import { HttpError, rateLimited, unavailable } from '../../common/errors'
import type {
  PersonSettings,
  PlayerSettings
} from '../../common/playerSettings'
import type { StatSplit } from '../../common/playerStatSplits'
import type { Role } from '../../common/roles'
import { BASEBALL_STAT_FLAGS, type StatFlags } from '../../common/statFlags'
import { userIdOfGumbo } from '../../common/userId'
import { confirmedChatAgeHooks, TestChatAge } from '../../test/chatAgeTesting'
import { CoverableScene, coverAndReveal } from '../../test/coverableScene'
import { drawnFade } from '../../test/drawnFade'
import { expectSpacedRows } from '../../test/listGaps'
import { reachEnd } from '../../test/PagedListStandIn'
import { endFades, growing, leaving, pageSays } from '../../test/revealTesting'
import {
  type ManualClock,
  manualClock,
  type MotionStage,
  motionStage,
  settle
} from '../../test/tessTestKit'
import { App } from '../App'
import { chat } from '../chat/chatViews.test.helpers'
import type { PinnedHead } from '../components/pinnedHead'
import { ReducedCrossFade } from '../components/ReducedCrossFade'
import { personTint } from '../components/teamTile'
import { edgeMarginRem } from '../layout/margins'
import { lstrings } from '../locales/strings'
import { parseRoute, routePath } from '../navigation/routes'
import { currentRoute, showRoute } from '../navigation/useAddressBar'
import { ThemeProvider } from '../theme/ThemeContext'
import { tsBallpark } from '../theme/tsBallpark'
import type { WalkUpMusic } from '../walkup/walkUpMusicTypes'
import { PlayerScreen, type PlayerTab } from './PlayerScreen'

/**
 * The tabs and filters of a player's page. Opened from a team, both filters
 * start on it and Settings is that team's jersey and positions, for its
 * coaching staff or the player's guardian; opened from anywhere else, the
 * page is a career and Settings is how they bat and throw. Teams is always
 * there. On the web and on a phone alike, because both draw this screen.
 */
let root: Root | undefined
const originalFetch = globalThis.fetch

const delay = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

async function render(element: React.ReactElement): Promise<void> {
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(<ThemeProvider>{element}</ThemeProvider>)
    await delay(20)
  })
}

function find(label: string): HTMLElement | undefined {
  return [
    ...document.querySelectorAll<HTMLElement>(
      '[role="button"], [role="tab"], [role="radio"], [role="checkbox"], [role="switch"]'
    )
  ].find(
    node =>
      (node.getAttribute('aria-label') ?? '').startsWith(label) ||
      (node.textContent ?? '').startsWith(label)
  )
}

async function press(label: string): Promise<void> {
  const found = find(label)
  expect(found, label).not.equals(undefined)
  await act(async () => {
    found!.click()
    await delay(20)
  })
}

const tabNames = (): string[] =>
  [
    ...document.querySelectorAll<HTMLElement>(
      '[aria-label="Player sections"] [role="tab"]'
    )
  ].map(node => node.textContent ?? '')
/**
 * Each tab's label box, the pill's height, which a strip of five keeps: a
 * dense strip narrows its gaps, never the pill around a label.
 */
const tabSides = (): string[] =>
  [
    ...document.querySelectorAll<HTMLElement>(
      '[aria-label="Player sections"] [data-testid="glass-tab-label"]'
    )
  ].map(node => getComputedStyle(node).height)
const px = (rem: number): string => `${tsBallpark.rem(rem)}px`
/** The space between the page's cards: a phone's side margin. */
const CARD_GAP_REM = edgeMarginRem(tsBallpark, 'phone')
/**
 * Which tab's content is on the screen. PillTabs says which is selected only
 * through `accessibilityState`, which the web build does not render, so the
 * page is read instead.
 */
const selectedTab = (): string | undefined =>
  document.querySelector('[aria-label="Jersey number"]') != null ||
  document.querySelector('[aria-label="Bats Right"]') != null
    ? 'Settings'
    : text().includes('Set walk-up songs in')
      ? 'Walk-up'
      : document.querySelector('[aria-label="Filter videos"]') != null
        ? 'Videos'
        : text().includes('Not on any team yet') || text().includes('#')
          ? 'Teams'
          : text().includes('3 games')
            ? 'Stats'
            : undefined
const text = (): string => document.body.textContent ?? ''

async function typeName(label: string, value: string): Promise<void> {
  await act(async () => {
    const field = document.querySelector<HTMLInputElement>(
      `[aria-label="${label}"]`
    )!
    Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      'value'
    )!.set!.call(field, value)
    field.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
}

const roles = (
  teams: Record<string, Role[]>,
  guardianOf: number[] = []
): MyRoles => ({ teams, guardianOf: guardianOf.map(userIdOfGumbo) })
const coach = roles({ t1: ['coach'] })

const jordan = asRosterEntry({
  userId: userIdOfGumbo(7),
  gumboId: 7,
  shortName: 'Jordan P',
  jersey: '4',
  positions: ['CF'],
  bats: 'right',
  throws: 'right',
  isPlayer: true,
  role: 'member',
  section: 'player',
  staffRoles: [],
  inheritedFrom: null
})

const stats: PlayerStats = {
  userId: userIdOfGumbo(7),
  filter: { divisionId: null, teamId: null, year: null },
  games: 3,
  batting: null,
  pitching: null,
  options: {
    divisions: [{ divisionId: 's1', name: 'Spring 2026', year: 2026 }],
    teams: [
      { teamId: 't1', name: 'Hawks' },
      { teamId: 'tem_other', name: 'Owls' }
    ],
    years: [2026]
  }
}

const hawks: PlayerTeam = {
  teamId: 't1',
  teamName: 'Hawks',
  divisionId: 's1',
  divisionName: 'Spring 2026',
  divisionYear: 2026,
  jersey: '4',
  positions: ['CF', 'LF'],
  current: true,
  logoUrl: null
}
const owls: PlayerTeam = {
  teamId: 'tem_other',
  teamName: 'Owls',
  divisionId: null,
  divisionName: null,
  divisionYear: null,
  jersey: null,
  positions: [],
  current: true,
  logoUrl: null
}
/** The Owls, once the player has left them: only their stats are there. */
const owlsLeft: PlayerTeam = { ...owls, current: false }

interface Asked {
  highlights: unknown[]
  stats: unknown[]
}

function playerClient(
  saves: Array<{ teamId: string | null; settings: PlayerSettings }> = [],
  rosters: string[] = [],
  options: {
    teams?: PlayerTeam[]
    asked?: Asked
    pages?: (
      asked: Record<string, unknown>
    ) => PlayerHighlights | Promise<PlayerHighlights>
    inviteAs?: 'guardian' | 'team' | null
  } = {}
): TeamStationClient {
  return {
    guardians: async () => [],
    player: async () =>
      asPlayerDetail({
        userId: userIdOfGumbo(7),
        name: 'Jordan P',
        bats: 'right',
        throws: 'right',
        teams: options.teams ?? [],
        guardianInviteAs: options.inviteAs ?? null
      }),
    playerHighlights: async (
      _userId: string,
      asked: Record<string, unknown>
    ) => {
      options.asked?.highlights.push(asked)
      return await (options.pages?.(asked) ?? {
        highlights: [],
        nextBefore: null,
        withoutVideo: 0
      })
    },
    playerStats: async (_userId: string, filter: unknown) => {
      options.asked?.stats.push(filter)
      return stats
    },
    roster: async (teamId: string) => {
      rosters.push(teamId)
      return [jordan]
    },
    setPlayerSettings: async (
      teamId: string,
      _userId: string,
      settings: PlayerSettings
    ) => {
      saves.push({ teamId, settings })
      return { ...jordan, ...settings }
    },
    setPlayerBatsThrows: async (_userId: string, settings: PersonSettings) => {
      saves.push({ teamId: null, settings })
      return {
        userId: userIdOfGumbo(7),
        bats: 'right',
        throws: 'right',
        ...settings
      }
    }
  } as unknown as TeamStationClient
}

/* eslint-disable @typescript-eslint/unbound-method -- Kept to put back. */
const reduceMotionQuery = AccessibilityInfo.isReduceMotionEnabled
const reduceMotionListener = AccessibilityInfo.addEventListener
/* eslint-enable @typescript-eslint/unbound-method */
/** Whether a test answered Reduce Motion itself (`prefer`). */
let preferred = false

/**
 * Answers Reduce Motion as asked. The last answer is remembered, so a view
 * drawn after this starts from it, as one drawn after the app's first does.
 */
async function prefer(reduced: boolean): Promise<void> {
  AccessibilityInfo.isReduceMotionEnabled = async () => reduced
  AccessibilityInfo.addEventListener = () => ({ remove: () => undefined })
  preferred = true
  await settleMotionPreference()
}

/** Has a view ask the setting, which every view drawn after it remembers. */
async function settleMotionPreference(): Promise<void> {
  const settling = createRoot(document.createElement('div'))
  await act(async () => {
    settling.render(<ReducedCrossFade shows="">{null}</ReducedCrossFade>)
    await delay(0)
  })
  await act(async () => {
    settling.unmount()
  })
}

/**
 * Whether a view fades in: Reanimated on the web draws one with `entering`
 * hidden, then names its animation; jsdom never starts it, so it stays so.
 */
function fadesIn(node: Element): boolean {
  const { style } = node as HTMLElement
  return style.visibility === 'hidden' || style.animationName !== ''
}

/**
 * The `exiting` the `Animated.View` that drew a node is given now: what
 * Reanimated plays as a render takes it away.
 */
function exitingOf(node: Element): unknown {
  const keys = Object.keys(node)
  const own = node as unknown as Record<string, unknown>
  interface Fiber {
    return: Fiber | null
    alternate: Fiber | null
    stateNode: unknown
    memoizedProps?: Record<string, unknown>
  }
  const fiberKey = keys.find(each => each.startsWith('__reactFiber$'))!
  const propsKey = keys.find(each => each.startsWith('__reactProps$'))!
  // The current fiber: the one drawn with the node's props now.
  let fiber = own[fiberKey] as Fiber | null
  if (fiber != null && fiber.memoizedProps !== own[propsKey])
    fiber = fiber.alternate ?? fiber
  for (; fiber != null; fiber = fiber.return) {
    if (fiber.stateNode instanceof Element && fiber.stateNode !== node) break
    const props = fiber.memoizedProps
    if (props != null && 'exiting' in props) return props.exiting
  }
  throw new Error('No Animated.View drew this node')
}

/** A view's own opacity, as Reanimated last drew it. */
function opacityOf(node: Element): number {
  const value = (node as HTMLElement).style.opacity
  return value === '' ? 1 : Number(value)
}

afterEach(async function () {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  globalThis.fetch = originalFetch
  AccessibilityInfo.isReduceMotionEnabled = reduceMotionQuery
  AccessibilityInfo.addEventListener = reduceMotionListener
  // The next test's views start from the platform's own answer again.
  if (preferred) await settleMotionPreference()
  preferred = false
})

describe('a player’s tabs', function () {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  it('opens an eligible player conversation from the hero Message action', async function () {
    const client = playerClient()
    client.dmReach = async () => 'direct'
    client.createDm = async ids => {
      expect(ids).deep.equals([userIdOfGumbo(7)])
      return asChatConversation(chat({ id: 'cnv_player', title: 'Jordan P' }))
    }
    const opened: string[] = []
    await render(
      <PlayerScreen
        client={client}
        userId={userIdOfGumbo(7)}
        onOpenChat={chat => {
          opened.push(chat.id)
        }}
      />
    )
    await act(async () => {
      await delay(30)
    })
    await act(async () => {
      const action = document.querySelector<HTMLElement>(
        '[data-testid="person-message"]'
      )
      expect(action).not.equals(null)
      action!.click()
      await delay(20)
    })
    expect(opened).deep.equals(['cnv_player'])
  })

  it('draws its Message action before the age sheet is agreed to', async function () {
    const client = playerClient()
    client.dmReach = async () => 'direct'
    await render(
      <TestChatAge access="ask">
        <PlayerScreen
          client={client}
          userId={userIdOfGumbo(7)}
          onOpenChat={() => undefined}
        />
      </TestChatAge>
    )
    await act(async () => {
      await delay(30)
    })
    expect(document.querySelector('[data-testid="person-message"]')).not.equals(
      null
    )
    expect(text()).includes('Jordan P')
  })

  it('reads Videos, Stats, Walk-up, Teams, Settings beside a team', async function () {
    await render(
      <PlayerScreen
        client={playerClient()}
        userId={userIdOfGumbo(7)}
        forTeam="t1"
        roles={roles({ t1: ['coach', 'songkeeper'] })}
      />
    )
    expect(tabNames()).deep.equals(['Videos', 'Stats', 'Walk-up', 'Teams'])
    // Dense strips keep the same clearance and scroll when necessary.
    expect(tabSides()).deep.equals(Array(4).fill(px(2.25)))
  })

  it('offers Teams to anybody, and Settings and Walk-up to nobody else', async function () {
    for (const props of [
      { forTeam: undefined, roles: undefined },
      { forTeam: undefined, roles: roles({}) },
      { forTeam: 't1', roles: roles({ t1: ['videographer'] }) },
      { forTeam: 't1', roles: undefined },
      // A guardian of somebody else.
      { forTeam: 't1', roles: roles({}, [8]) }
    ]) {
      await render(
        <PlayerScreen
          client={playerClient()}
          userId={userIdOfGumbo(7)}
          {...props}
        />
      )
      expect(tabNames(), JSON.stringify(props)).deep.equals([
        'Videos',
        'Stats',
        'Teams'
      ])
      await act(async () => {
        root?.unmount()
      })
    }
  })

  it('offers Settings from Home to a coach of any of the player’s teams', async function () {
    await render(
      <PlayerScreen
        client={playerClient([], [], { teams: [hawks, owls] })}
        userId={userIdOfGumbo(7)}
        roles={roles({ tem_other: ['assistant'] })}
      />
    )
    expect(tabNames()).deep.equals(['Videos', 'Stats', 'Teams'])
    expect(tabSides()).deep.equals(Array(3).fill(px(2.25)))
    await act(async () => {
      root?.unmount()
    })
    // Coaching a team the player is not on is no right over the player.
    await render(
      <PlayerScreen
        client={playerClient([], [], { teams: [hawks] })}
        userId={userIdOfGumbo(7)}
        roles={roles({ tem_other: ['coach'] })}
      />
    )
    expect(tabNames()).deep.equals(['Videos', 'Stats', 'Teams'])
  })

  it('offers no Settings from Home to a coach of a team the player has left', async function () {
    // The Owls are still among their teams, for the stats played there.
    await render(
      <PlayerScreen
        client={playerClient([], [], { teams: [hawks, owlsLeft] })}
        userId={userIdOfGumbo(7)}
        roles={roles({ tem_other: ['coach'] })}
      />
    )
    expect(tabNames()).deep.equals(['Videos', 'Stats', 'Teams'])
    await press('Teams')
    expect(text()).includes('Owls')
  })

  it('gives a guardian Settings and Walk-up for their own child', async function () {
    await render(
      <PlayerScreen
        client={playerClient()}
        userId={userIdOfGumbo(7)}
        forTeam="t1"
        roles={roles({}, [7])}
      />
    )
    expect(tabNames()).deep.equals(['Videos', 'Stats', 'Walk-up', 'Teams'])
    await press('Player settings')
    expect(document.querySelector('[aria-label="Jersey number"]')).not.equals(
      null
    )
    await act(async () => {
      root?.unmount()
    })
    // From Home: Settings, and no Walk-up without a team for the song.
    await render(
      <PlayerScreen
        client={playerClient()}
        userId={userIdOfGumbo(7)}
        roles={roles({}, [7])}
      />
    )
    expect(tabNames()).deep.equals(['Videos', 'Stats', 'Teams'])
  })

  it('knows a guardian by the row the player is now, from an address made before a merge', async function () {
    // The address names row 3, since closed into 7, which the server answers
    // as; the guardian's roles name the child by 7.
    await render(
      <PlayerScreen
        client={playerClient()}
        userId={userIdOfGumbo(3)}
        forTeam="t1"
        roles={roles({}, [7])}
      />
    )
    expect(tabNames()).deep.equals(['Videos', 'Stats', 'Walk-up', 'Teams'])
  })
})

describe('a player’s profile the viewer may not see', function () {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  /** A client whose profile read fails with `error`. */
  const refusing = (error: Error): TeamStationClient => {
    const client = playerClient()
    client.player = async () => {
      throw error
    }
    return client
  }
  for (const [code, status] of [
    ['notFound', 404],
    ['forbidden', 403]
  ] as const)
    it(`says so on a page of its own, with Back, when the server answers ${status}`, async function () {
      let back = 0
      await render(
        <PlayerScreen
          client={refusing(new HttpError(code, 'Not found'))}
          userId={userIdOfGumbo(8)}
          onBack={() => {
            back++
          }}
        />
      )
      const page = document.querySelector('[data-testid="Player unavailable"]')
      expect(page).not.equals(null)
      expect(page!.querySelector('[role="heading"]')!.textContent).equals(
        'Profile not available'
      )
      expect(text()).includes(
        'You don\u2019t have access to this player\u2019s profile, or it no longer exists.'
      )
      expect(tabNames(), 'no tabs').deep.equals([])
      expect(text()).not.includes('Not found')
      await press('Back')
      expect(back).equals(1)
    })

  it('lets go of a failed read when a later one answers', async function () {
    const client = playerClient()
    const read = client.player.bind(client)
    let refuse = false
    client.player = async (...args) => {
      if (refuse) throw new HttpError('forbidden', 'Not found')
      return await read(...args)
    }
    await render(
      <CoverableScene>
        <PlayerScreen
          client={client}
          userId={userIdOfGumbo(8)}
          onBack={() => undefined}
        />
      </CoverableScene>
    )
    refuse = true
    await coverAndReveal()
    expect(
      document.querySelector('[data-testid="Player unavailable"]')
    ).not.equals(null)
    refuse = false
    await coverAndReveal()
    expect(document.querySelector('[data-testid="Player unavailable"]')).equals(
      null
    )
  })

  it('says any other failure in passing, and keeps the page', async function () {
    const notices: unknown[] = []
    await render(
      <PlayerScreen
        // Out of tries: it is not asked again by itself.
        client={refusing(rateLimited('The server is having a moment', 60))}
        userId={userIdOfGumbo(8)}
        onBack={() => undefined}
        onNotice={(...said) => {
          notices.push(said)
        }}
      />
    )
    expect(document.querySelector('[data-testid="Player unavailable"]')).equals(
      null
    )
    expect(notices).deep.equals([['The server is having a moment', 'error']])
    expect(text()).not.includes('The server is having a moment')
    expect(tabNames()).deep.equals(['Videos', 'Stats', 'Teams'])
  })
})

describe('a player’s filters', function () {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  it('start both tabs on the team the page was opened for', async function () {
    const asked: Asked = { highlights: [], stats: [] }
    await render(
      <PlayerScreen
        client={playerClient([], [], { asked })}
        userId={userIdOfGumbo(7)}
        forTeam="t1"
      />
    )
    expect(asked.highlights).deep.equals([{ before: undefined, teamId: 't1' }])
    expect(asked.stats).deep.equals([{ teamId: 't1' }])
    // The pill says what the list is narrowed to.
    expect(find('Filter videos')?.textContent).equals('filter_altHawks')
    await press('Stats')
    expect(find('Filter stats')?.textContent).equals('filter_altHawks')
  })

  it('start on a career from anywhere else', async function () {
    const asked: Asked = { highlights: [], stats: [] }
    await render(
      <PlayerScreen
        client={playerClient([], [], { asked })}
        userId={userIdOfGumbo(7)}
        initialFilter={{}}
        initialVideoFilter={{}}
      />
    )
    expect(asked.highlights).deep.equals([{ before: undefined }])
    expect(asked.stats).deep.equals([{}])
    expect(find('Filter videos')?.textContent).equals('filter_altCareer')
    await press('Stats')
    expect(find('Filter stats')?.textContent).equals('filter_altCareer')
  })

  it('start on what the address or the tap asked for, over the team', async function () {
    const asked: Asked = { highlights: [], stats: [] }
    await render(
      <PlayerScreen
        client={playerClient([], [], { asked })}
        userId={userIdOfGumbo(7)}
        forTeam="t1"
        // A box score: the game's division and side.
        initialFilter={{ divisionId: 's1', teamId: 't1' }}
        initialVideoFilter={{ year: 2026 }}
      />
    )
    expect(asked.highlights).deep.equals([{ before: undefined, year: 2026 }])
    expect(asked.stats).deep.equals([{ divisionId: 's1', teamId: 't1' }])
  })

  it('narrows Videos from the pill, and pages through what it narrowed to', async function () {
    const asked: Asked = { highlights: [], stats: [] }
    const chosen: unknown[] = []
    const highlight = (id: string): PlayerHighlights['highlights'][number] => ({
      eventId: id,
      gameId: 'g1',
      videoId: 'v1',
      teamId: 't1',
      teamName: 'Hawks',
      outcome: `Single ${id}`,
      title: `Single ${id}`,
      playAt: '2026-04-01T18:00:00Z',
      startOffsetSec: 60,
      playOffsetSec: 62,
      stillUrl: '/still.jpg'
    })
    await render(
      <PlayerScreen
        client={playerClient([], [], {
          asked,
          pages: request =>
            request.divisionId == null
              ? { highlights: [], nextBefore: null, withoutVideo: 0 }
              : request.before == null
                ? {
                    highlights: [highlight('e1')],
                    nextBefore: 'c1',
                    withoutVideo: 0
                  }
                : {
                    highlights: [highlight('e2')],
                    nextBefore: null,
                    withoutVideo: 0
                  }
        })}
        userId={userIdOfGumbo(7)}
        forTeam="t1"
        onVideoFilter={filter => {
          chosen.push(filter)
        }}
      />
    )
    expect(text()).includes('No highlights under this filter.')
    await press('Filter videos')
    await press('Spring 2026')
    await press('Show these')
    expect(chosen).deep.equals([{ divisionId: 's1' }])
    expect(find('Filter videos')?.textContent).equals('filter_altSpring 2026')
    expect(text()).includes('Single e1')
    await act(async () => {
      reachEnd()
    })
    expect(asked.highlights).deep.equals([
      { before: undefined, teamId: 't1' },
      { before: undefined, divisionId: 's1' },
      { before: 'c1', divisionId: 's1' }
    ])
    expect(text()).includes('Single e1')
    expect(text()).includes('Single e2')
    // Its highlights are a gap apart, with nothing after the last.
    expectSpacedRows(
      [...document.querySelectorAll('[data-testid^="player-highlight-"]')],
      CARD_GAP_REM
    )
    // The Stats tab keeps its own filter.
    expect(asked.stats).deep.equals([{ teamId: 't1' }])
  })

  it('clears an empty Videos filter back to a career', async function () {
    const asked: Asked = { highlights: [], stats: [] }
    const chosen: unknown[] = []
    await render(
      <PlayerScreen
        client={playerClient([], [], { asked })}
        userId={userIdOfGumbo(7)}
        forTeam="t1"
        onVideoFilter={filter => {
          chosen.push(filter)
        }}
      />
    )
    await press('Show every game')
    expect(chosen).deep.equals([{}])
    expect(asked.highlights).deep.equals([
      { before: undefined, teamId: 't1' },
      { before: undefined }
    ])
    expect(text()).includes('No highlights of this player yet.')
  })
})

describe('a player’s highlights (U25)', function () {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  const highlight = (id: string): PlayerHighlights['highlights'][number] => ({
    eventId: id,
    gameId: 'g1',
    videoId: 'v1',
    teamId: 't1',
    teamName: 'Hawks',
    outcome: `Single ${id}`,
    title: `Single ${id}`,
    playAt: '2026-04-01T18:00:00Z',
    startOffsetSec: 60,
    playOffsetSec: 62,
    stillUrl: '/still.jpg'
  })
  /** A page of `ids`, with a cursor to the next if there is one. */
  const pageOf = (
    ids: string[],
    nextBefore: string | null,
    withoutVideo = 0
  ): PlayerHighlights => ({
    highlights: ids.map(highlight),
    nextBefore,
    withoutVideo
  })
  /** Reads answered from the table, by the `before` asked for. */
  const readsOf =
    (table: Record<string, PlayerHighlights | Promise<PlayerHighlights>>) =>
    async (request: Record<string, unknown>) =>
      await table[(request.before as string | undefined) ?? 'first']
  const settled = async (): Promise<void> => {
    await act(async () => {
      await delay(20)
    })
  }

  it('reads on across short pages to the last highlight, with no Show more', async function () {
    const asked: Asked = { highlights: [], stats: [] }
    await render(
      <PlayerScreen
        client={playerClient([], [], {
          asked,
          pages: readsOf({
            first: pageOf(['e1'], 'c1'),
            c1: pageOf([], 'c2'),
            c2: pageOf(['e2'], 'c3'),
            c3: pageOf(['e3'], null)
          })
        })}
        userId={userIdOfGumbo(7)}
      />
    )
    await settled()
    for (const id of ['e1', 'e2', 'e3']) expect(text()).includes(`Single ${id}`)
    expect(asked.highlights).deep.equals([
      { before: undefined },
      { before: 'c1' },
      { before: 'c2' },
      { before: 'c3' }
    ])
    expect(find('Show more')).equals(undefined)
  })

  it('adds up what had no video across pages to pick the empty message', async function () {
    await render(
      <PlayerScreen
        client={playerClient([], [], {
          pages: readsOf({
            first: pageOf([], 'c1'),
            c1: pageOf([], 'c2', 2),
            c2: pageOf([], null)
          })
        })}
        userId={userIdOfGumbo(7)}
      />
    )
    await settled()
    expect(text()).includes(lstrings.player_videos_none_recorded)
    expect(text()).not.includes(lstrings.player_videos_empty)
  })

  it('stays on loading while an empty page has a cursor, then says it is empty', async function () {
    let last: (page: PlayerHighlights) => void = () => undefined
    await render(
      <PlayerScreen
        client={playerClient([], [], {
          pages: readsOf({
            first: pageOf([], 'c1'),
            c1: new Promise(resolve => {
              last = resolve
            })
          })
        })}
        userId={userIdOfGumbo(7)}
      />
    )
    await settled()
    expect(text()).includes(lstrings.player_loading)
    expect(text()).not.includes(lstrings.player_videos_empty)
    await act(async () => {
      last(pageOf([], null))
      await delay(20)
    })
    expect(text()).not.includes(lstrings.player_loading)
    expect(text()).includes(lstrings.player_videos_empty)
  })

  it('counts nothing a late page of another filter says', async function () {
    let late: (page: PlayerHighlights) => void = () => undefined
    const career = new Promise<PlayerHighlights>(resolve => {
      late = resolve
    })
    await render(
      <PlayerScreen
        client={playerClient([], [], {
          pages: async request =>
            request.divisionId == null ? await career : pageOf([], null)
        })}
        userId={userIdOfGumbo(7)}
        onFilter={() => undefined}
      />
    )
    await press('Filter videos')
    await press('Spring 2026')
    await press('Show these')
    await act(async () => {
      late(pageOf(['e1'], null, 3))
      await delay(20)
    })
    expect(text()).includes(lstrings.player_videos_filter_empty)
    expect(text()).not.includes('Single e1')
  })

  it('keeps its rows and offers Retry when a later page fails', async function () {
    let failing = true
    const asked: Asked = { highlights: [], stats: [] }
    await render(
      <PlayerScreen
        client={playerClient([], [], {
          asked,
          pages: async request => {
            if (request.before == null) return pageOf(['e1'], 'c1')
            if (failing) throw new Error('offline')
            return pageOf(['e2'], null)
          }
        })}
        userId={userIdOfGumbo(7)}
      />
    )
    await settled()
    expect(text()).includes('Single e1')
    failing = false
    await press(lstrings.paged_list_retry)
    expect(text()).includes('Single e1')
    expect(text()).includes('Single e2')
    // Retry fades out in its place.
    await act(async () => {
      await delay(300)
    })
    expect(find(lstrings.paged_list_retry)).equals(undefined)
  })

  it('offers Retry, not the empty message, when nothing has come and a page fails', async function () {
    await render(
      <PlayerScreen
        client={playerClient([], [], {
          pages: async request => {
            if (request.before == null) return pageOf([], 'c1')
            throw new Error('offline')
          }
        })}
        userId={userIdOfGumbo(7)}
      />
    )
    await settled()
    expect(find(lstrings.paged_list_retry)).not.equals(undefined)
    expect(text()).not.includes(lstrings.player_videos_empty)
  })

  it('still shows the page around a first page that cannot be read', async function () {
    await render(
      <PlayerScreen
        client={playerClient([], [], {
          pages: async () => {
            throw new Error('offline')
          }
        })}
        userId={userIdOfGumbo(7)}
      />
    )
    await settled()
    expect(text()).includes('Jordan P')
    expect(text()).includes(lstrings.player_videos_empty)
  })

  it('opens a mounted row with the handler the page has now', async function () {
    const client = playerClient([], [], {
      pages: readsOf({ first: pageOf(['e1'], null) })
    })
    const opened: string[] = []
    const page = (name: string): React.ReactElement => (
      <ThemeProvider>
        <PlayerScreen
          client={client}
          userId={userIdOfGumbo(7)}
          onOpenMoment={() => {
            opened.push(name)
          }}
        />
      </ThemeProvider>
    )
    await render(page('first'))
    await act(async () => {
      root!.render(page('second'))
    })
    await press('Hawks')
    expect(opened).deep.equals(['second'])
  })
})

describe('a player’s Teams tab', function () {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  it('lists each team and division with the number and positions worn there', async function () {
    const opened: Array<[string, string]> = []
    const tabs: PlayerTab[] = []
    await render(
      <PlayerScreen
        client={playerClient([], [], { teams: [hawks, owls] })}
        userId={userIdOfGumbo(7)}
        onTab={tab => {
          tabs.push(tab)
        }}
        onOpenTeam={(teamId, name) => {
          opened.push([teamId, name])
        }}
      />
    )
    await press('Teams')
    expect(tabs).deep.equals(['teams'])
    const rows = [
      ...document.querySelectorAll<HTMLElement>('[role="button"]')
    ].filter(node => /Hawks|Owls/.test(node.textContent ?? ''))
    expect(rows.map(row => row.textContent)).deep.equals([
      'HAHawksSpring 2026 · CF · LF#4chevron_right',
      'OWOwlschevron_right'
    ])
    await act(async () => {
      rows[1].click()
      await delay(20)
    })
    expect(opened).deep.equals([['tem_other', 'Owls']])
  })

  it('draws each team’s logo, and its initials when it has none', async function () {
    await render(
      <PlayerScreen
        client={playerClient([], [], {
          teams: [{ ...hawks, logoUrl: 'https://img.example/hawks.png' }, owls]
        })}
        userId={userIdOfGumbo(7)}
        initialTab="teams"
        onOpenTeam={() => {}}
      />
    )
    expect(
      document.querySelector('img[src="https://img.example/hawks.png"]')
    ).not.equals(null)
    expect(document.querySelectorAll('img')).length(1)
    const owlsRow = [
      ...document.querySelectorAll<HTMLElement>('[role="button"]')
    ].find(node => (node.textContent ?? '').includes('Owls'))
    expect(owlsRow?.textContent).equals('OWOwlschevron_right')
  })

  it('says so when there are none', async function () {
    await render(
      <PlayerScreen
        client={playerClient()}
        userId={userIdOfGumbo(7)}
        initialTab="teams"
      />
    )
    expect(text()).includes('Not on any team yet.')
  })
})

describe('a player’s Settings tab', function () {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  it('draws the name the server gives the page on ordinary tabs after a save, including delayed profiles', async function () {
    for (const delayed of [false, true]) {
      const client = playerClient()
      const entry = {
        ...jordan,
        shortName: 'Paul Goldschmidt',
        nameDetails: {
          firstName: 'Paul',
          lastName: 'Goldschmidt',
          displayName: 'Paul Goldschmidt'
        }
      }
      // Every read of the page waits, delayed, until all are let go.
      const waiting: Array<
        (player: ReturnType<typeof asPlayerDetail>) => void
      > = []
      const release = (player: ReturnType<typeof asPlayerDetail>): void => {
        for (const resolve of waiting.splice(0)) resolve(player)
      }
      client.player = async () =>
        delayed
          ? await new Promise(resolve => {
              waiting.push(resolve)
            })
          : asPlayerDetail({
              userId: userIdOfGumbo(7),
              name: 'Paul G',
              teams: []
            })
      client.roster = async () => [entry]
      client.setPlayerSettings = async () => ({ ...entry, jersey: '9' })
      await render(
        <PlayerScreen
          client={client}
          userId={userIdOfGumbo(7)}
          forTeam="t1"
          roles={coach}
          initialTab="settings"
        />
      )
      await typeName('Jersey number', '9')
      await press('Save')
      expect(text()).includes('Paul Goldschmidt')
      await press('Videos')
      // The saved entry's name until the page is read again; then the
      // server's, never one shortened here.
      if (!delayed)
        expect(text()).includes('Paul G').and.not.includes('Goldschmidt')
      await act(async () => {
        release(
          asPlayerDetail({
            userId: userIdOfGumbo(7),
            name: 'Paul G',
            teams: []
          })
        )
        await delay(20)
      })
      expect(text()).includes('Paul G').and.not.includes('Goldschmidt')
      await press('Stats')
      expect(text()).not.includes('Goldschmidt')
      await act(async () => {
        root?.unmount()
      })
      root = undefined
    }
  })
  it('draws the saved name by its public label once the viewer may no longer manage the player', async function () {
    const client = playerClient()
    // The coach reads the player in full; the public label is kept beside.
    const entry = {
      ...jordan,
      shortName: 'Paul Goldschmidt',
      nameFormat: 'full' as const,
      compactName: 'Paul G',
      nameDetails: {
        firstName: 'Paul',
        lastName: 'Goldschmidt',
        displayName: 'Paul Goldschmidt'
      }
    }
    client.player = async () =>
      asPlayerDetail({
        userId: userIdOfGumbo(7),
        name: 'Paul Goldschmidt',
        teams: []
      })
    client.roster = async () => [entry]
    client.setPlayerSettings = async () => ({ ...entry, jersey: '9' })
    const page = (viewer: MyRoles | undefined): React.ReactElement => (
      <PlayerScreen
        client={client}
        userId={userIdOfGumbo(7)}
        forTeam="t1"
        roles={viewer}
        initialTab="settings"
      />
    )
    await render(page(coach))
    await typeName('Jersey number', '9')
    await press('Save')
    expect(text()).includes('Paul Goldschmidt')
    for (const viewer of [undefined, roles({}), coach]) {
      await act(async () => {
        root!.render(<ThemeProvider>{page(viewer)}</ThemeProvider>)
        await delay(20)
      })
      if (viewer === coach) expect(text()).includes('Paul Goldschmidt')
      else expect(text()).includes('Paul G').and.not.includes('Goldschmidt')
    }
  })
  it('recovers the full header name after a failed independent header lookup and successful Save', async function () {
    const client = playerClient()
    const entry = {
      ...jordan,
      nameDetails: {
        firstName: 'Mookie',
        lastName: 'Betts',
        displayName: 'Mookie Betts'
      }
    }
    let calls = 0
    client.roster = async () => {
      if (++calls > 1) throw new Error('temporary refusal')
      return [entry]
    }
    client.setPlayerSettings = async () => ({
      ...entry,
      shortName: 'Paul G',
      nameDetails: {
        firstName: 'Paul',
        lastName: 'Goldschmidt',
        displayName: 'Paul Goldschmidt'
      }
    })
    await render(
      <PlayerScreen
        client={client}
        userId={userIdOfGumbo(7)}
        forTeam="t1"
        roles={coach}
        initialTab="settings"
      />
    )
    expect(text()).not.includes('Mookie Betts')
    await typeName('First name', 'Paul')
    await typeName('Last name', 'Goldschmidt')
    await press('Save')
    expect(text()).includes('Paul Goldschmidt')
  })

  it('draws the tile on the account’s colour before the page loads and after, with the shown name’s letters', async function () {
    const client = playerClient()
    let reads = 0
    client.player = async () => {
      reads++
      return asPlayerDetail({
        userId: userIdOfGumbo(7),
        name: 'Derek J',
        teams: []
      })
    }
    const hex = personTint(userIdOfGumbo(7))!
    const colour = `rgb(${[1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)).join(', ')})`
    await render(
      <PlayerScreen
        client={client}
        userId={userIdOfGumbo(7)}
        title="Derek Jeter"
      />
    )
    expect(reads).greaterThan(0)
    const tiles = [...document.querySelectorAll<HTMLElement>('*')].filter(
      node => node.children.length === 0 && node.textContent === 'DJ'
    )
    expect(tiles.length).greaterThan(0)
    for (const tile of tiles)
      expect(getComputedStyle(tile.parentElement!).backgroundColor).equals(
        colour
      )
  })

  it('retains the saved public name while the initial player profile is delayed', async function () {
    const client = playerClient()
    const entry = {
      ...jordan,
      nameDetails: {
        firstName: 'Mookie',
        lastName: 'Betts',
        displayName: 'Mookie Betts'
      }
    }
    let release:
      ((player: ReturnType<typeof asPlayerDetail>) => void) | undefined
    // The page's first read is held; the one after the save answers as saved.
    let reads = 0
    client.player = async () =>
      ++reads === 1
        ? await new Promise(resolve => {
            release = resolve
          })
        : asPlayerDetail({
            userId: userIdOfGumbo(7),
            name: 'Paul G',
            teams: []
          })
    client.roster = async () => [entry]
    client.setPlayerSettings = async () => ({
      ...entry,
      shortName: 'Paul G',
      nameDetails: {
        firstName: 'Paul',
        lastName: 'Goldschmidt',
        displayName: 'Paul Goldschmidt'
      }
    })
    await render(
      <PlayerScreen
        client={client}
        userId={userIdOfGumbo(7)}
        forTeam="t1"
        roles={coach}
        initialTab="settings"
      />
    )
    await typeName('First name', 'Paul')
    await typeName('Last name', 'Goldschmidt')
    await press('Save')
    await press('Videos')
    expect(text()).includes('Paul G').and.not.includes('Goldschmidt')
    await act(async () => {
      release?.(
        asPlayerDetail({
          userId: userIdOfGumbo(7),
          name: 'Mookie B',
          teams: []
        })
      )
      await delay(20)
    })
    expect(text()).includes('Paul G').and.not.includes('Mookie B')
  })
  it('shows the saved name and rejects an older header-name response', async function () {
    const client = playerClient()
    // The page read again after the save names the player as saved.
    let saved = false
    const player = client.player.bind(client)
    client.player = async (...args) => ({
      ...(await player(...args)),
      ...(saved ? { name: 'Paul G' } : {})
    })
    const entry = {
      ...jordan,
      nameDetails: {
        firstName: 'Mookie',
        lastName: 'Betts',
        displayName: 'Mookie Betts'
      }
    }
    let calls = 0
    let release: ((rows: Array<typeof entry>) => void) | undefined
    client.roster = async () =>
      ++calls === 1
        ? [entry]
        : await new Promise(resolve => {
            release = resolve
          })
    client.setPlayerSettings = async () => {
      saved = true
      return {
        ...entry,
        shortName: 'Paul G',
        nameDetails: {
          firstName: 'Paul',
          lastName: 'Goldschmidt',
          displayName: 'Paul Goldschmidt'
        }
      }
    }
    await render(
      <PlayerScreen
        client={client}
        userId={userIdOfGumbo(7)}
        forTeam="t1"
        roles={coach}
        initialTab="settings"
      />
    )
    for (const [label, value] of [
      ['First name', 'Paul'],
      ['Last name', 'Goldschmidt']
    ]) {
      await act(async () => {
        const field = document.querySelector<HTMLInputElement>(
          `[aria-label="${label}"]`
        )!
        Object.getOwnPropertyDescriptor(
          window.HTMLInputElement.prototype,
          'value'
        )!.set!.call(field, value)
        field.dispatchEvent(new window.Event('input', { bubbles: true }))
      })
    }
    await press('Save')
    expect(text()).includes('Paul Goldschmidt')
    await act(async () => {
      release?.([entry])
      await delay(20)
    })
    expect(text()).includes('Paul Goldschmidt').and.not.includes('Mookie Betts')
    await press('Videos')
    expect(text()).includes('Paul G').and.not.includes('Goldschmidt')
  })
  it('falls back to its own short name when the read after a save fails', async function () {
    for (const details of [true, false]) {
      const client = playerClient()
      // The roster writes him alone, as the page does, even beside a
      // teammate whose name shares his short form.
      const entry = {
        ...jordan,
        shortName: 'Jordan P',
        ...(details
          ? {
              nameDetails: {
                firstName: 'Jordan',
                lastName: 'Pacheco',
                displayName: 'Jordan Pacheco'
              }
            }
          : {})
      }
      const read = client.player.bind(client)
      // Every read of the page after the save fails.
      let saved = false
      let refused = 0
      client.player = async (...args) => {
        if (!saved) return await read(...args)
        refused++
        throw new Error('temporary refusal')
      }
      client.roster = async () => [entry]
      client.setPlayerSettings = async () => {
        saved = true
        return { ...entry, jersey: '9' }
      }
      await render(
        <PlayerScreen
          client={client}
          userId={userIdOfGumbo(7)}
          forTeam="t1"
          roles={coach}
          initialTab="settings"
        />
      )
      await typeName('Jersey number', '9')
      await press('Save')
      await act(async () => {
        await delay(20)
      })
      await press('Videos')
      expect(refused, `with details ${details}`).greaterThan(0)
      expect(text(), `with details ${details}`)
        .includes('Jordan P')
        .and.not.includes('Jordan Pa')
        .and.not.includes('Pacheco')
      await act(async () => {
        root?.unmount()
      })
      root = undefined
    }
  })

  it('keeps the full name the server gives a reader who may read it after a save', async function () {
    const client = playerClient()
    const entry = {
      ...jordan,
      shortName: 'Mookie Betts',
      nameFormat: 'full' as const,
      compactName: 'Mookie B',
      nameDetails: {
        firstName: 'Mookie',
        lastName: 'Betts',
        displayName: 'Mookie Betts'
      }
    }
    client.player = async () =>
      asPlayerDetail({
        userId: userIdOfGumbo(7),
        name: 'Mookie Betts',
        teams: []
      })
    client.roster = async () => [entry]
    client.setPlayerSettings = async () => ({ ...entry, jersey: '50' })
    await render(
      <PlayerScreen
        client={client}
        userId={userIdOfGumbo(7)}
        forTeam="t1"
        roles={coach}
        initialTab="settings"
      />
    )
    await typeName('Jersey number', '50')
    await press('Save')
    await press('Videos')
    expect(text()).includes('Mookie Betts').and.not.includes('Mookie B·')
    expect(text()).not.match(/Mookie B(?!etts)/)
  })
  it('shows authorized full names only in Settings and forwards completed saves', async function () {
    const client = playerClient()
    client.roster = async () => [
      {
        ...jordan,
        nameDetails: {
          firstName: 'Mookie',
          lastName: 'Betts',
          displayName: 'Mookie Betts'
        }
      }
    ]
    let saved = false
    await render(
      <PlayerScreen
        client={client}
        userId={userIdOfGumbo(7)}
        forTeam="t1"
        roles={coach}
        initialTab="settings"
        onSettingsSaved={() => {
          saved = true
        }}
      />
    )
    expect(text()).includes('Mookie Betts')
    await press('SS')
    await press('Save')
    expect(saved).equals(true)
    await press('Videos')
    expect(text()).includes('Jordan P').and.not.includes('Mookie Betts')
  })
  it('edits the jersey and positions on the team the page was opened for', async function () {
    const saves: Array<{ teamId: string | null; settings: PlayerSettings }> = []
    const tabs: PlayerTab[] = []
    await render(
      <PlayerScreen
        client={playerClient(saves)}
        userId={userIdOfGumbo(7)}
        forTeam="t1"
        roles={coach}
        onTab={tab => {
          tabs.push(tab)
        }}
      />
    )
    expect(tabNames()).deep.equals(['Videos', 'Stats', 'Teams'])
    await press('Player settings')
    expect(tabs).deep.equals(['settings'])
    expect(selectedTab()).equals('Settings')
    // The hands show beside the team's jersey and positions.
    expect(document.querySelector('[aria-label="Bats Right"]')).not.equals(null)
    await press('Player position SS')
    await press('Save')
    expect(saves).deep.equals([
      { teamId: 't1', settings: { positions: ['SS', 'CF'] } }
    ])
  })

  it('edits how they bat and throw from anywhere else', async function () {
    const saves: Array<{ teamId: string | null; settings: PlayerSettings }> = []
    await render(
      <PlayerScreen
        client={playerClient(saves)}
        userId={userIdOfGumbo(7)}
        initialTab="settings"
        roles={roles({}, [7])}
      />
    )
    expect(selectedTab()).equals('Settings')
    expect(document.querySelector('[aria-label="Jersey number"]')).equals(null)
    await press('Bats Left')
    await press('Save')
    expect(saves).deep.equals([{ teamId: null, settings: { bats: 'left' } }])
    // The card above says how they bat, and says it right away.
    expect(text()).includes('B: L')
  })

  it('sends an address that asks for it without the right back to Videos', async function () {
    for (const props of [
      { forTeam: 't1', roles: roles({ t1: ['songkeeper', 'videographer'] }) },
      { forTeam: undefined, roles: roles({}) }
    ]) {
      const tabs: Array<[PlayerTab, boolean | undefined]> = []
      await render(
        <PlayerScreen
          client={playerClient()}
          userId={userIdOfGumbo(7)}
          initialTab="settings"
          {...props}
          onTab={(tab, correcting) => {
            tabs.push([tab, correcting])
          }}
        />
      )
      expect(selectedTab(), JSON.stringify(props)).equals('Videos')
      expect(tabs).deep.equals([['videos', true]])
      await act(async () => {
        root?.unmount()
      })
    }
  })

  it('waits for the roles before correcting the address', async function () {
    const tabs: PlayerTab[] = []
    await render(
      <PlayerScreen
        client={playerClient()}
        userId={userIdOfGumbo(7)}
        initialTab="settings"
        forTeam="t1"
        onTab={tab => {
          tabs.push(tab)
        }}
      />
    )
    expect(selectedTab()).equals(undefined)
    expect(document.querySelector('[aria-label="Jersey number"]')).equals(null)
    expect(tabNames()).not.includes('Settings')
    expect(tabs).deep.equals([])
  })

  it('keeps the tab, and its team, through the Stats filter', async function () {
    const filters: unknown[] = []
    const rosters: string[] = []
    await render(
      <PlayerScreen
        client={playerClient([], rosters)}
        userId={userIdOfGumbo(7)}
        initialTab="stats"
        initialFilter={{ teamId: 't1' }}
        forTeam="t1"
        roles={coach}
        onFilter={filter => {
          filters.push(filter)
        }}
      />
    )
    await press('Filter stats')
    await press('Owls')
    await press('Show these')
    expect(tabNames()).deep.equals(['Videos', 'Stats', 'Teams'])
    await press('Show every game')
    expect(filters).deep.equals([{ teamId: 'tem_other' }, {}])
    expect(tabNames()).deep.equals(['Videos', 'Stats', 'Teams'])
    await press('Player settings')
    // The roster of the team the page was opened for, and no other: for the
    // form, and for the whole name a roster manager reads in the header.
    expect(rosters.length).greaterThan(0)
    expect(new Set(rosters)).deep.equals(new Set(['t1']))
  })
})

describe('taking a player off the team from Settings', function () {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  function removeClient(
    asked: unknown[],
    options: {
      canHoldRoles?: boolean
      refuse?: string
      teams?: PlayerTeam[]
      removed?: boolean
    } = {}
  ): TeamStationClient {
    return Object.assign(
      playerClient([], [], { teams: options.teams ?? [hawks] }),
      {
        personProfile: async () =>
          asPersonProfile({
            context: { kind: 'team', id: 't1', name: 'Hawks' },
            person: {
              userId: userIdOfGumbo(7),
              gumboId: 7,
              shortName: 'Jordan P',
              fullName: 'Jordan Pacheco',
              avatarUrl: null,
              canHoldRoles: options.canHoldRoles ?? true
            },
            guardianOf: [],
            sections: [
              {
                level: 'team',
                groups: [{ id: 't1', name: 'Hawks' }],
                roles: ['scorekeeper'],
                member: true,
                follower: false,
                editable: true
              }
            ],
            viewer: { manages: true, admin: true }
          }),
        removePerson: async (kind: string, id: string, userId: string) => {
          asked.push(['remove', kind, id, userId])
          if (options.refuse != null)
            throw new HttpError('conflict', options.refuse)
          return { removed: options.removed ?? true }
        }
      }
    )
  }
  const removeButton = (): HTMLElement | null =>
    document.querySelector<HTMLElement>(
      '[data-testid="playerRemoveFromTeam"] [role="button"]'
    )

  it('is last on Settings for the team’s administrator, whether or not the player can sign in', async function () {
    for (const canHoldRoles of [true, false]) {
      await render(
        <PlayerScreen
          client={removeClient([], { canHoldRoles })}
          userId={userIdOfGumbo(7)}
          forTeam="t1"
          initialTab="settings"
          roles={roles({ t1: ['admin'] })}
        />
      )
      expect(removeButton()?.textContent, String(canHoldRoles)).equals(
        'Remove from Hawks'
      )
      // Below the Team roles, which only a player who can sign in has.
      expect(text().endsWith('Remove from Hawks'), String(canHoldRoles)).equals(
        true
      )
      expect(text().includes('TEAM ROLES')).equals(canHoldRoles)
      await act(async () => {
        root?.unmount()
      })
    }
  })

  it('is not there for a coach, an assistant, a guardian, or without the team', async function () {
    for (const props of [
      { forTeam: 't1', roles: roles({ t1: ['coach'] }) },
      { forTeam: 't1', roles: roles({ t1: ['assistant', 'scorekeeper'] }) },
      { forTeam: 't1', roles: roles({}, [7]) },
      // An administrator of another team.
      { forTeam: 't1', roles: roles({ t1: ['coach'], tem_other: ['admin'] }) },
      { forTeam: undefined, roles: roles({ t1: ['admin'] }) }
    ]) {
      await render(
        <PlayerScreen
          client={removeClient([])}
          userId={userIdOfGumbo(7)}
          initialTab="settings"
          {...props}
        />
      )
      expect(selectedTab(), JSON.stringify(props)).equals('Settings')
      expect(removeButton(), JSON.stringify(props)).equals(null)
      await act(async () => {
        root?.unmount()
      })
    }
  })

  it('is not there for a team the player has left', async function () {
    await render(
      <PlayerScreen
        client={removeClient([], { teams: [{ ...hawks, current: false }] })}
        userId={userIdOfGumbo(7)}
        forTeam="t1"
        initialTab="settings"
        roles={roles({ t1: ['admin'] })}
      />
    )
    expect(selectedTab()).equals('Settings')
    expect(removeButton()).equals(null)
    expect(text()).not.includes('Remove from Hawks')
  })

  it('says nothing was changed, and stays, when the server took nobody off', async function () {
    const asked: unknown[] = []
    const removed: unknown[] = []
    await render(
      <PlayerScreen
        client={removeClient(asked, { removed: false })}
        userId={userIdOfGumbo(7)}
        forTeam="t1"
        initialTab="settings"
        roles={roles({ t1: ['admin'] })}
        onRemovedFromTeam={() => {
          removed.push('gone')
        }}
      />
    )
    await press('Remove from Hawks')
    await press('Remove Jordan P')
    expect(asked).deep.equals([['remove', 'team', 't1', userIdOfGumbo(7)]])
    expect(removed).deep.equals([])
    expect(text()).not.includes('Removed Jordan P from Hawks')
    expect(
      document.querySelector(
        '[data-testid="playerRemoveFromTeam"] [role="alert"]'
      )?.textContent
    ).equals('Jordan P is not on Hawks. Nothing was changed.')
    expect(removeButton()?.getAttribute('aria-disabled')).not.equals('true')
  })

  it('asks first, then takes them off through the whole-person route and says so', async function () {
    const asked: unknown[] = []
    const removed: unknown[] = []
    await render(
      <PlayerScreen
        client={removeClient(asked)}
        userId={userIdOfGumbo(7)}
        forTeam="t1"
        initialTab="settings"
        roles={roles({ t1: ['admin'] })}
        onRemovedFromTeam={(teamId, teamName, notice) => {
          removed.push([teamId, teamName, notice])
        }}
      />
    )
    await press('Remove from Hawks')
    expect(text()).includes('Remove Jordan P from Hawks?')
    expect(text()).includes(
      'Jordan P leaves Hawks: off the roster, and every role they hold on it.'
    )
    // Cancel takes nothing away.
    await press('Cancel')
    expect(asked).deep.equals([])
    expect(text()).not.includes('Remove Jordan P from Hawks?')
    await press('Remove from Hawks')
    await press('Remove Jordan P')
    expect(asked).deep.equals([['remove', 'team', 't1', userIdOfGumbo(7)]])
    expect(removed).deep.equals([
      ['t1', 'Hawks', 'Removed Jordan P from Hawks']
    ])
  })

  it('shows the server’s refusal and stays', async function () {
    const asked: unknown[] = []
    const removed: unknown[] = []
    await render(
      <PlayerScreen
        client={removeClient(asked, {
          refuse:
            'Add another active direct administrator before removing the last one'
        })}
        userId={userIdOfGumbo(7)}
        forTeam="t1"
        initialTab="settings"
        roles={roles({ t1: ['admin'] })}
        onRemovedFromTeam={() => {
          removed.push('gone')
        }}
      />
    )
    await press('Remove from Hawks')
    await press('Remove Jordan P')
    expect(asked).length(1)
    expect(removed).deep.equals([])
    expect(
      document.querySelector(
        '[data-testid="playerRemoveFromTeam"] [role="alert"]'
      )?.textContent
    ).equals(
      'Add another active direct administrator before removing the last one'
    )
    expect(removeButton()?.getAttribute('aria-disabled')).not.equals('true')
  })

  it('goes back to the team’s roster through the app, with a confirmation', async function () {
    const asked: string[] = []
    fixtureFetch({ t1: ['admin'] }, [], asked)
    await open('/players/usr_1111111111111111111118', 'tab=settings&onTeam=t1')
    expect(selectedTab()).equals('Settings')
    await press('Remove from Hawks')
    await press('Remove Jordan P')
    await act(async () => {
      await delay(50)
    })
    expect(asked).include(
      'DELETE /api/v1/manage/team/t1/people/usr_1111111111111111111118'
    )
    expect(routePath(currentRoute())).equals('/teams/t1?tab=team')
    expect(text()).includes('Removed Jordan P from Hawks')
  })
})

/** The app, answering from fixtures, with the roles given and every URL asked. */
function fixtureFetch(
  roles: Record<string, string[]>,
  guardianOf: number[] = [],
  asked: string[] = []
): void {
  globalThis.fetch = async (input, init) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : input.url
    const method = init?.method ?? 'GET'
    asked.push(method === 'GET' ? url : `${method} ${url}`)
    const path = url.split('?')[0]
    const data = path.endsWith(
      '/manage/team/t1/people/usr_1111111111111111111118'
    )
      ? { removed: true }
      : path.endsWith('/auth/me')
        ? { id: userIdOfGumbo(100), displayName: 'Coach', isAdmin: false }
        : path.endsWith('/me/roles')
          ? { teams: roles, guardianOf: guardianOf.map(userIdOfGumbo) }
          : path.endsWith('/players/usr_1111111111111111111118')
            ? { userId: userIdOfGumbo(7), name: 'Jordan P', teams: [hawks] }
            : path.endsWith('/players/usr_1111111111111111111118/highlights')
              ? { highlights: [], nextBefore: null, withoutVideo: 0 }
              : path.endsWith('/players/usr_1111111111111111111118/stats')
                ? stats
                : path.endsWith('/teams/t1/roster')
                  ? [{ ...jordan, userId: userIdOfGumbo(7) }]
                  : []
    return new Response(JSON.stringify(data), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    })
  }
}

async function open(path: string, search = ''): Promise<void> {
  showRoute(parseRoute(path, search), true)
  await render(<App />)
  await act(async () => {
    await delay(50)
  })
}

describe('a player’s Settings address, through the app', function () {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  it('opens Settings for a coach of the team, and keeps it on the address', async function () {
    fixtureFetch({ t1: ['coach'] })
    await open('/players/usr_1111111111111111111118', 'tab=settings&onTeam=t1')
    expect(selectedTab()).equals('Settings')
    expect(routePath(currentRoute())).equals(
      '/players/usr_1111111111111111111118?tab=settings&onTeam=t1'
    )
    await press('Stats')
    expect(routePath(currentRoute())).equals(
      '/players/usr_1111111111111111111118?tab=stats&onTeam=t1'
    )
  })

  it('opens Videos for anybody else, and says so on the address', async function () {
    fixtureFetch({ t1: ['videographer'] })
    await open('/players/usr_1111111111111111111118', 'tab=settings&onTeam=t1')
    expect(selectedTab()).equals('Videos')
    expect(tabNames()).deep.equals(['Videos', 'Stats', 'Teams'])
    expect(routePath(currentRoute())).equals(
      '/players/usr_1111111111111111111118?onTeam=t1'
    )
  })

  it('opens a guardian’s Settings with no team, for how the child bats', async function () {
    fixtureFetch({}, [7])
    await open('/players/usr_1111111111111111111118', 'tab=settings')
    expect(selectedTab()).equals('Settings')
    expect(document.querySelector('[aria-label="Jersey number"]')).equals(null)
    expect(routePath(currentRoute())).equals(
      '/players/usr_1111111111111111111118?tab=settings'
    )
  })
})

describe('a player’s Teams and Videos addresses, through the app', function () {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  it('reopens Teams, and opens a team from it', async function () {
    fixtureFetch({})
    await open('/players/usr_1111111111111111111118', 'tab=teams')
    expect(selectedTab()).equals('Teams')
    expect(routePath(currentRoute())).equals(
      '/players/usr_1111111111111111111118?tab=teams'
    )
    await press('Hawks')
    expect(routePath(currentRoute())).equals('/teams/t1')
  })

  it('reads the Videos filter from the address, and writes the one chosen', async function () {
    const asked: string[] = []
    fixtureFetch({}, [], asked)
    await open('/players/usr_1111111111111111111118', 'vdivision=s1&onTeam=t1')
    expect(
      asked.filter(url =>
        url.includes('/players/usr_1111111111111111111118/highlights')
      )
    ).deep.equals([
      '/api/v1/players/usr_1111111111111111111118/highlights?divisionId=s1'
    ])
    expect(find('Filter videos')?.textContent).equals('filter_altSpring 2026')
    await press('Filter videos')
    await press('2026')
    await press('Show these')
    expect(routePath(currentRoute())).equals(
      '/players/usr_1111111111111111111118?vyear=2026&onTeam=t1'
    )
    expect(asked.filter(url => url.includes('/highlights')).at(-1)).equals(
      '/api/v1/players/usr_1111111111111111111118/highlights?year=2026'
    )
  })
})

describe('a player’s Walk-up tab', function () {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  it('shows for a keeper of the team’s songs, before Teams', async function () {
    const tabs: PlayerTab[] = []
    const rosters: string[] = []
    await render(
      <PlayerScreen
        client={playerClient([], rosters)}
        userId={userIdOfGumbo(7)}
        forTeam="t1"
        roles={roles({ t1: ['songkeeper'] })}
        onTab={tab => {
          tabs.push(tab)
        }}
      />
    )
    expect(tabNames()).deep.equals(['Videos', 'Stats', 'Walk-up', 'Teams'])
    await press('Walk-up')
    expect(tabs).deep.equals(['walkup'])
    expect(selectedTab()).equals('Walk-up')
    expect(rosters).deep.equals(['t1'])
    expect(text()).includes('No walk-up song yet')
  })

  it('titles the picker with the loaded player’s name, even from a link', async function () {
    // A phone's music, so the tab offers Set.
    const music: WalkUpMusic = {
      available: true,
      djSupported: false,
      providerName: 'Files',
      access: async () => 'authorized',
      search: async () => [],
      pickFile: async () => null,
      play: async () => undefined,
      stop: async () => undefined,
      onState: () => () => undefined,
      prepareOffline: async () => null
    }
    const picked: Array<[unknown, string]> = []
    // An address parsed from a link carries no title.
    await render(
      <PlayerScreen
        client={playerClient()}
        userId={userIdOfGumbo(7)}
        initialTab="walkup"
        forTeam="t1"
        music={music}
        roles={roles({ t1: ['scorekeeper'] })}
        walkUp={{
          onPick: (song, playerName) => {
            picked.push([song, playerName])
          }
        }}
      />
    )
    // A scorekeeper has Settings too, so `Set` is pressed by its whole label.
    const set = [
      ...document.querySelectorAll<HTMLElement>('[role="button"]')
    ].find(node => node.textContent === 'Set')
    expect(set).not.equals(undefined)
    await act(async () => {
      set!.click()
      await delay(20)
    })
    expect(picked).deep.equals([[null, 'Jordan P']])
  })

  it('is not there without the team, or without the right to its songs', async function () {
    for (const props of [
      { forTeam: undefined, roles: roles({ t1: ['songkeeper'] }) },
      { forTeam: 't1', roles: roles({ t1: ['coach'] }) },
      { forTeam: 't1', roles: undefined }
    ]) {
      await render(
        <PlayerScreen
          client={playerClient()}
          userId={userIdOfGumbo(7)}
          {...props}
        />
      )
      expect(tabNames(), JSON.stringify(props)).not.includes('Walk-up')
      await act(async () => {
        root?.unmount()
      })
    }
  })

  it('sends an address that asks for it without the right back to Videos', async function () {
    const tabs: Array<[PlayerTab, boolean | undefined]> = []
    await render(
      <PlayerScreen
        client={playerClient()}
        userId={userIdOfGumbo(7)}
        initialTab="walkup"
        forTeam="t1"
        roles={coach}
        onTab={(tab, correcting) => {
          tabs.push([tab, correcting])
        }}
      />
    )
    expect(selectedTab()).equals('Videos')
    expect(tabs).deep.equals([['videos', true]])
  })

  it('waits for the roles before correcting the address', async function () {
    const tabs: PlayerTab[] = []
    await render(
      <PlayerScreen
        client={playerClient()}
        userId={userIdOfGumbo(7)}
        initialTab="walkup"
        forTeam="t1"
        onTab={tab => {
          tabs.push(tab)
        }}
      />
    )
    expect(selectedTab()).equals('Videos')
    expect(tabs).deep.equals([])
  })
})

describe('a player’s Walk-up address, through the app', function () {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  it('opens Walk-up for a songkeeper, with the short name and nothing to edit it', async function () {
    fixtureFetch({ t1: ['songkeeper'] })
    await open('/players/usr_1111111111111111111118', 'tab=walkup&onTeam=t1')
    expect(selectedTab()).equals('Walk-up')
    expect(tabNames()).deep.equals(['Videos', 'Stats', 'Walk-up', 'Teams'])
    expect(routePath(currentRoute())).equals(
      '/players/usr_1111111111111111111118?tab=walkup&onTeam=t1'
    )
    expect(text()).includes('Jordan P')
    expect(document.querySelector('input')).equals(null)
  })

  it('opens Videos for anybody else, and says so on the address', async function () {
    fixtureFetch({ t1: ['coach'] })
    await open('/players/usr_1111111111111111111118', 'tab=walkup&onTeam=t1')
    expect(selectedTab()).equals('Videos')
    expect(tabNames()).deep.equals(['Videos', 'Stats', 'Teams'])
    expect(routePath(currentRoute())).equals(
      '/players/usr_1111111111111111111118?onTeam=t1'
    )
  })
})

/** What the page sent to `POST /relationship-requests`. */
type Sent = Array<Record<string, unknown>>

/**
 * The player's client, with invitations answered by `answer`, and the
 * viewer invited to invite a guardian as `inviteAs` says.
 */
function guardianClient(
  sent: Sent,
  answer: (body: Record<string, unknown>) => Promise<unknown> = async () => ({
    id: 'req_1',
    status: 'pending'
  }),
  teams: PlayerTeam[] = [hawks],
  inviteAs: 'guardian' | 'team' | null = 'team'
): TeamStationClient {
  const client = playerClient([], [], { teams, inviteAs })
  client.inviteRelationship = (async (body: Record<string, unknown>) => {
    sent.push(body)
    return await answer(body)
  }) as unknown as TeamStationClient['inviteRelationship']
  return client
}

async function typeInto(label: string, value: string): Promise<void> {
  const input = document.querySelector<HTMLInputElement>(
    `input[aria-label="${label}"]`
  )
  expect(input, label).not.equals(null)
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      'value'
    )!.set!.call(input, value)
    input!.dispatchEvent(new window.Event('input', { bubbles: true }))
    await delay(10)
  })
}

const stranger = { userId: userIdOfGumbo(100), isAdmin: false }
const requestButton = (): HTMLElement | undefined =>
  find('Request to be a guardian') ?? find('Guardian request sent')

describe('inviting a guardian from a player’s Settings', function () {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  it('is offered to a guardian anywhere, and beside the team to its staff while the server allows it', async function () {
    for (const [props, inviteAs, shown] of [
      [{ forTeam: 't1', roles: roles({ t1: ['coach'] }) }, 'team', true],
      [{ forTeam: 't1', roles: roles({ t1: ['assistant'] }) }, 'team', true],
      [{ forTeam: 't1', roles: roles({ t1: ['admin'] }) }, 'team', true],
      // Once the player has a guardian, the staff invite nobody.
      [{ forTeam: 't1', roles: roles({ t1: ['coach'] }) }, null, false],
      // From Home there is no team to send it from.
      [{ forTeam: undefined, roles: roles({ t1: ['coach'] }) }, 'team', false],
      // A guardian invites another beside a team and from Home alike.
      [{ forTeam: 't1', roles: roles({}, [7]) }, 'guardian', true],
      [{ forTeam: undefined, roles: roles({}, [7]) }, 'guardian', true]
    ] as const) {
      const about = JSON.stringify({ ...props, inviteAs })
      await render(
        <PlayerScreen
          client={guardianClient([], undefined, [hawks], inviteAs)}
          userId={userIdOfGumbo(7)}
          initialTab="settings"
          {...props}
        />
      )
      expect(selectedTab(), about).equals('Settings')
      expect(text().includes('Invite a guardian'), about).equals(shown)
      await act(async () => {
        root?.unmount()
      })
    }
  })

  it('sends the team’s invitation, retries under the same key and confirms', async function () {
    const sent: Sent = []
    let fail = true
    await render(
      <PlayerScreen
        client={guardianClient(sent, async () => {
          if (fail) throw new Error('Network request failed')
          return { id: 'req_1', status: 'pending' }
        })}
        userId={userIdOfGumbo(7)}
        forTeam="t1"
        initialTab="settings"
        roles={coach}
      />
    )
    expect(text()).includes(
      'A guardian sees every team Jordan P plays on and manages their number'
    )
    await typeInto('E-mail address', ' Parent@Example.com ')
    await press('Send invitation')
    expect(text()).includes('Network request failed')
    fail = false
    await press('Send invitation')
    expect(sent).has.length(2)
    const [first, second] = sent
    expect(first).deep.include({
      kind: 'guardian',
      playerUserId: userIdOfGumbo(7),
      guardian: { email: 'parent@example.com' },
      sender: { kind: 'team', id: 't1' }
    })
    expect(first.idempotencyKey).a('string')
    expect(second).deep.equals(first)
    expect(text()).includes(
      'An invitation is on its way to Parent@Example.com.'
    )
    expect(text()).not.includes('Network request failed')
    // The next invitation is a new send, with a key of its own.
    await typeInto('E-mail address', 'other@example.com')
    await press('Send invitation')
    expect(sent[2].idempotencyKey).not.equals(first.idempotencyKey)
    expect(text()).includes('An invitation is on its way to other@example.com.')
  })

  it('sends a guardian’s invitation in their own name, with no team, wherever it opens', async function () {
    for (const forTeam of ['t1', undefined]) {
      const sent: Sent = []
      await render(
        <PlayerScreen
          client={guardianClient(sent, undefined, [hawks], 'guardian')}
          userId={userIdOfGumbo(7)}
          forTeam={forTeam}
          initialTab="settings"
          roles={roles({}, [7])}
        />
      )
      await typeInto('E-mail address', 'Second@Example.com')
      await press('Send invitation')
      expect(sent, String(forTeam)).has.length(1)
      expect(sent[0]).deep.include({
        kind: 'guardian',
        playerUserId: userIdOfGumbo(7),
        guardian: { email: 'second@example.com' }
      })
      expect(sent[0]).not.has.property('sender')
      expect(text()).includes(
        'An invitation is on its way to Second@Example.com.'
      )
      await act(async () => {
        root?.unmount()
      })
    }
  })

  it('sends nothing for an empty address', async function () {
    const sent: Sent = []
    await render(
      <PlayerScreen
        client={guardianClient(sent)}
        userId={userIdOfGumbo(7)}
        forTeam="t1"
        initialTab="settings"
        roles={coach}
      />
    )
    await typeInto('E-mail address', '   ')
    await press('Send invitation')
    expect(sent).deep.equals([])
  })
})

describe('asking to be a player’s guardian', function () {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  it('is offered to somebody signed in with no say over the player', async function () {
    for (const [props, shown] of [
      [{ viewer: stranger, roles: roles({}) }, true],
      [{ viewer: stranger, roles: roles({ t1: ['scorekeeper'] }) }, true],
      [{ viewer: stranger, roles: roles({}), forTeam: 't1' }, true],
      // Signed out, or the roles not known yet.
      [{ viewer: undefined, roles: roles({}) }, false],
      [{ viewer: stranger, roles: undefined }, false],
      // The player themselves, and their guardian.
      [
        {
          viewer: { userId: userIdOfGumbo(7), isAdmin: false },
          roles: roles({})
        },
        false
      ],
      [{ viewer: stranger, roles: roles({}, [7]) }, false],
      // Their guardian from an address made before a merge, which names a
      // row since closed into 7.
      [
        { viewer: stranger, roles: roles({}, [7]), userId: userIdOfGumbo(3) },
        false
      ],
      // Their coaches, beside the team or from Home, and a site admin.
      [
        { viewer: stranger, roles: roles({ t1: ['coach'] }), forTeam: 't1' },
        false
      ],
      [{ viewer: stranger, roles: roles({ t1: ['assistant'] }) }, false],
      [
        {
          viewer: { userId: userIdOfGumbo(100), isAdmin: true },
          roles: roles({})
        },
        false
      ]
    ] as const) {
      await render(
        <PlayerScreen
          client={guardianClient([])}
          userId={userIdOfGumbo(7)}
          {...props}
        />
      )
      expect(requestButton() != null, JSON.stringify(props)).equals(shown)
      await act(async () => {
        root?.unmount()
      })
    }
  })

  it('is offered to a coach of a team the player has left, with no Settings', async function () {
    await render(
      <PlayerScreen
        client={guardianClient([], undefined, [hawks, owlsLeft])}
        userId={userIdOfGumbo(7)}
        viewer={stranger}
        roles={roles({ tem_other: ['coach'] })}
      />
    )
    expect(requestButton()?.textContent).equals('Request to be a guardian')
    expect(tabNames()).deep.equals(['Videos', 'Stats', 'Teams'])
  })

  it('asks in a sheet, sends the request for the viewer, and then says it is sent', async function () {
    const sent: Sent = []
    await render(
      <PlayerScreen
        client={guardianClient(sent)}
        userId={userIdOfGumbo(7)}
        viewer={stranger}
        roles={roles({})}
      />
    )
    await press('Request to be a guardian')
    expect(text()).includes('Ask to be Jordan P’s guardian?')
    expect(text()).includes(
      'Jordan P or a guardian of theirs decides, or a coach of one of their teams if they have no guardian.'
    )
    // Closing the sheet sends nothing.
    await press('Cancel')
    expect(sent).deep.equals([])
    expect(text()).not.includes('Ask to be Jordan P’s guardian?')
    await press('Request to be a guardian')
    await press('Send request')
    expect(sent).has.length(1)
    expect(sent[0]).deep.include({
      kind: 'guardian',
      playerUserId: userIdOfGumbo(7),
      guardian: { userId: userIdOfGumbo(100) }
    })
    expect(sent[0]).not.has.property('sender')
    expect(sent[0].idempotencyKey).a('string')
    const button = requestButton()
    expect(button?.textContent).equals('Guardian request sent')
    expect(button?.getAttribute('aria-disabled')).equals('true')
  })

  it('shows the server’s refusal, and retries under the same key', async function () {
    const sent: Sent = []
    const refusals = [
      'You have 5 guardian requests waiting. Wait for an answer before asking again.',
      'Three guardian requests were declined. You can ask again on October 13, 2026.'
    ]
    await render(
      <PlayerScreen
        client={guardianClient(sent, async () => {
          const message = refusals.shift()
          if (message != null) throw new HttpError('rateLimited', message)
          return { id: 'req_1', status: 'pending' }
        })}
        userId={userIdOfGumbo(7)}
        viewer={stranger}
        roles={roles({})}
      />
    )
    await press('Request to be a guardian')
    await press('Send request')
    expect(text()).includes(
      'You have 5 guardian requests waiting. Wait for an answer before asking again.'
    )
    expect(requestButton()?.textContent).equals('Request to be a guardian')
    await press('Request to be a guardian')
    await press('Send request')
    expect(text()).includes('You can ask again on October 13, 2026.')
    expect(text()).not.includes('You have 5 guardian requests waiting')
    await press('Request to be a guardian')
    await press('Send request')
    expect(requestButton()?.textContent).equals('Guardian request sent')
    expect(text()).not.includes('You can ask again')
    expect(new Set(sent.map(body => body.idempotencyKey)).size).equals(1)
  })

  it('is offered through the app to the signed-in viewer', async function () {
    fixtureFetch({})
    await open('/players/usr_1111111111111111111118')
    expect(requestButton()?.textContent).equals('Request to be a guardian')
  })
})

describe('a player’s Team roles on Settings', function () {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  function rolesClient(
    canHoldRoles: boolean,
    asked: unknown[],
    admin = false,
    given: Role[] = ['scorekeeper'],
    member = true
  ): TeamStationClient {
    let held: Role[] = given
    return Object.assign(playerClient(), {
      personProfile: async (kind: string, id: string, userId: string) => {
        asked.push(['profile', kind, id, userId])
        return asPersonProfile({
          context: { kind: 'team', id: 't1', name: 'Hawks' },
          person: {
            userId: userIdOfGumbo(7),
            gumboId: 7,
            shortName: 'Jordan P',
            fullName: 'Jordan Pacheco',
            avatarUrl: null,
            canHoldRoles
          },
          guardianOf: [],
          sections: [
            {
              level: 'team',
              groups: [{ id: 't1', name: 'Hawks' }],
              roles: held,
              member,
              follower: false,
              editable: true
            },
            {
              level: 'division',
              groups: [{ id: 's1', name: 'Spring 2026' }],
              roles: [],
              member: false,
              follower: false,
              editable: false
            }
          ],
          viewer: { manages: true, admin }
        })
      },
      addRole: async (kind: string, id: string, userId: string, role: Role) => {
        asked.push(['add', kind, id, userId, role])
        held = [...held, role]
        return { userId, roles: held, member: true }
      }
    })
  }

  it('reloads the player’s role switches after a competing manager assignment', async () => {
    const calls: unknown[] = []
    const client = rolesClient(true, calls)
    client.addRole = async () => {
      throw new HttpError('conflict', 'Manager changed')
    }
    await render(
      <PlayerScreen
        client={client}
        userId={userIdOfGumbo(7)}
        forTeam="t1"
        initialTab="settings"
        roles={coach}
      />
    )
    await press('Manager/Head Coach')
    expect(text()).includes('Manager changed')
    expect(
      calls.filter(c => Array.isArray(c) && c[0] === 'profile').length
    ).equals(2)
  })
  it('lists the team’s roles at the very bottom for a coach, with toggles, team level only', async function () {
    const asked: unknown[] = []
    await render(
      <PlayerScreen
        client={rolesClient(true, asked)}
        userId={userIdOfGumbo(7)}
        forTeam="t1"
        initialTab="settings"
        roles={coach}
      />
    )
    expect(asked[0]).deep.equals(['profile', 'team', 't1', userIdOfGumbo(7)])
    const section = document.querySelector('[data-testid="playerTeamRoles"]')
    expect(section).not.equals(null)
    // Last on the tab, after the player's own settings.
    expect(text().lastIndexOf('TEAM ROLES')).greaterThan(
      text().indexOf('Jersey')
    )
    expect(text()).not.includes('DIVISION ROLES')
    // A coach changes everything but Admin.
    expect(
      section!.querySelector('[data-testid="role-team-admin"] [role="switch"]')
    ).equals(null)
    expect(
      section!
        .querySelector('[data-testid="role-team-scorekeeper"] [role="switch"]')
        ?.getAttribute('aria-checked')
    ).equals('true')
    // Songkeeper can be assigned explicitly even while Scorekeeper is held.
    const songkeeper = section!.querySelector(
      '[data-testid="role-team-songkeeper"]'
    )
    expect(
      songkeeper?.querySelector('[role="switch"]')?.getAttribute('aria-checked')
    ).equals('false')
    // Their place on the team is the roster's: Member reads Player.
    const member = section!.querySelector('[data-testid="role-team-member"]')
    expect(member?.querySelector('[role="switch"]')).equals(null)
    expect(member?.textContent).equals('MemberPlayer')
    await press('Assistant')
    expect(asked).deep.include([
      'add',
      'team',
      't1',
      userIdOfGumbo(7),
      'assistant'
    ])
    expect(
      section!
        .querySelector('[data-testid="role-team-assistant"] [role="switch"]')
        ?.getAttribute('aria-checked')
    ).equals('true')
  })

  it('keeps player membership fixed while allowing explicit staff roles beside Admin', async function () {
    const asked: unknown[] = []
    await render(
      <PlayerScreen
        client={rolesClient(true, asked, true, ['admin'])}
        userId={userIdOfGumbo(7)}
        forTeam="t1"
        initialTab="settings"
        roles={roles({ t1: ['admin'] })}
      />
    )
    const section = document.querySelector('[data-testid="playerTeamRoles"]')
    expect(
      section!
        .querySelector('[data-testid="role-team-admin"] [role="switch"]')
        ?.getAttribute('aria-checked')
    ).equals('true')
    for (const role of [
      'coach',
      'assistant',
      'scorekeeper',
      'songkeeper',
      'videographer'
    ]) {
      const row = section!.querySelector(`[data-testid="role-team-${role}"]`)
      expect(
        row?.querySelector('[role="switch"]')?.getAttribute('aria-checked'),
        role
      ).equals('false')
    }
    await press('Coach')
    expect(asked).deep.include(['add', 'team', 't1', userIdOfGumbo(7), 'coach'])
    expect(
      section!
        .querySelector('[data-testid="role-team-coach"] [role="switch"]')
        ?.getAttribute('aria-checked')
    ).equals('true')
    expect(
      section!
        .querySelector('[data-testid="role-team-admin"] [role="switch"]')
        ?.getAttribute('aria-checked')
    ).equals('true')
    const member = section!.querySelector('[data-testid="role-team-member"]')
    expect(member?.querySelector('[role="switch"]')).equals(null)
    expect(member?.textContent).includes('Player')
  })

  it('reads the usual Member row for somebody not on the team now', async function () {
    await render(
      <PlayerScreen
        client={rolesClient(true, [], false, [], false)}
        userId={userIdOfGumbo(7)}
        forTeam="t1"
        initialTab="settings"
        roles={coach}
      />
    )
    const member = document.querySelector(
      '[data-testid="playerTeamRoles"] [data-testid="role-team-member"]'
    )
    expect(member?.textContent).not.includes('Player')
    expect(
      member?.querySelector('[role="switch"]')?.getAttribute('aria-checked')
    ).equals('false')
  })

  it('shows no roles for a player who cannot sign in, nor to anybody but the team’s staff', async function () {
    const asked: unknown[] = []
    await render(
      <PlayerScreen
        client={rolesClient(false, asked)}
        userId={userIdOfGumbo(7)}
        forTeam="t1"
        initialTab="settings"
        roles={coach}
      />
    )
    expect(asked).length(1)
    expect(document.querySelector('[data-testid="playerTeamRoles"]')).equals(
      null
    )
    await act(async () => {
      root?.unmount()
    })
    // A guardian sees the child's Settings, and not their roles.
    const guardian: unknown[] = []
    await render(
      <PlayerScreen
        client={rolesClient(true, guardian)}
        userId={userIdOfGumbo(7)}
        forTeam="t1"
        initialTab="settings"
        roles={roles({}, [7])}
      />
    )
    expect(selectedTab()).equals('Settings')
    expect(guardian).deep.equals([])
    expect(text()).not.includes('TEAM ROLES')
  })

  it('shows Settings and Step Down on your own player page without the roster editor', async function () {
    const asked: unknown[] = []
    let roleNotices = 0
    const client = Object.assign(
      rolesClient(true, asked, false, ['videographer']),
      {
        personProfile: async () =>
          asPersonProfile({
            context: { kind: 'team', id: 't1', name: 'Hawks' },
            person: {
              userId: userIdOfGumbo(7),
              gumboId: 7,
              shortName: 'Jordan P',
              fullName: 'Jordan Pacheco',
              avatarUrl: null,
              canHoldRoles: true
            },
            guardianOf: [],
            sections: [
              {
                level: 'team',
                groups: [{ id: 't1', name: 'Hawks' }],
                roles: ['videographer'],
                member: true,
                player: true,
                follower: false,
                editable: false
              }
            ],
            viewer: { manages: false, admin: false, self: true }
          }),
        stepDown: async (kind: string, id: string, role: Role) => {
          asked.push(['stepDown', kind, id, role])
          return {
            userId: userIdOfGumbo(7),
            roles: [],
            member: true
          }
        }
      }
    )
    await render(
      <PlayerScreen
        client={client}
        userId={userIdOfGumbo(7)}
        forTeam="t1"
        initialTab="settings"
        viewer={{ userId: userIdOfGumbo(7), isAdmin: false }}
        roles={roles({ t1: ['videographer'] })}
        onRolesChanged={() => {
          roleNotices++
        }}
      />
    )
    expect(document.querySelector('[aria-label="Filter videos"]')).equals(null)
    expect(document.querySelector('[aria-label="Jersey number"]')).equals(null)
    expect(document.querySelector('[aria-label="Player settings"]')).not.equals(
      null
    )
    const member = document.querySelector(
      '[data-testid="playerTeamRoles"] [data-testid="role-team-member"]'
    )
    expect(member?.textContent).includes('Player')
    expect(member?.querySelector('[aria-label^="Step down"]')).equals(null)
    await press('Step down as Videographer')
    expect(text()).includes('Step down as Videographer?')
    const confirm = document.querySelector<HTMLElement>(
      '[aria-label="Confirm change"] [aria-label="Step Down"]'
    )
    expect(confirm).not.equals(null)
    await act(async () => {
      confirm!.click()
      await delay(20)
    })
    expect(asked).deep.include(['stepDown', 'team', 't1', 'videographer'])
    expect(roleNotices).equals(1)
  })

  it('shows a scorekeeper someone else’s Settings without their role rows', async function () {
    await render(
      <PlayerScreen
        client={rolesClient(true, [])}
        userId={userIdOfGumbo(7)}
        forTeam="t1"
        initialTab="settings"
        viewer={{ userId: userIdOfGumbo(99), isAdmin: false }}
        roles={roles({ t1: ['scorekeeper'] })}
      />
    )
    expect(document.querySelector('[aria-label="Jersey number"]')).not.equals(
      null
    )
    expect(document.querySelector('[data-testid="playerTeamRoles"]')).equals(
      null
    )
  })
})

/**
 * A role read that fails, and one made again over what the page drew. The
 * shell gives the page both: `roles` undefined while they are asked, and
 * `rolesFailed` once they could not be read.
 */
describe('a player’s page when the viewer’s roles are not known', function () {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  /** Runs the page's frames only as a test asks (`play`). */
  let stage: MotionStage | undefined
  /** Holds the waits between tries until a test passes them. */
  let clock: ManualClock | undefined
  /** What the page had the shell say over it, in order. */
  let notices: Array<[message: string, tone?: 'error']> = []
  const CANNOT_LOAD = 'Cannot load this player’s settings.'
  const NO_PLAYER = 'Cannot load this player.'
  const LOADING = 'Loading…'
  const FAILED = { roles: roles({}), rolesFailed: true }
  const ASKING = { roles: undefined }
  const admin = roles({ t1: ['admin'] })
  const own = { userId: userIdOfGumbo(7), isAdmin: false }

  const mookie = {
    ...jordan,
    nameDetails: {
      firstName: 'Mookie',
      lastName: 'Betts',
      displayName: 'Mookie Betts'
    }
  }
  /** What only a viewer who may manage the player is shown, once drawn. */
  const PRIVATE = [
    'Mookie',
    'Betts',
    'March 2014',
    'Pat P',
    'pat@example.test',
    'typed@example.test'
  ]

  /** A page whose every section has something to draw. */
  function fullClient(inviteAs: 'team' | 'guardian' | null = 'team'): {
    client: TeamStationClient
    rosters: unknown[]
  } {
    const rosters: unknown[] = []
    const client = Object.assign(playerClient(), {
      player: async (_userId: string, teamId?: string) =>
        asPlayerDetail({
          userId: userIdOfGumbo(7),
          name: 'Jordan P',
          bats: 'right',
          throws: 'right',
          teams: [hawks],
          guardianInviteAs: inviteAs,
          ...(teamId == null
            ? { birthMonth: '2014-03', ageBand: 'minor', mayClearAge: true }
            : {})
        }),
      roster: async (
        _teamId: string,
        asked?: { includeFullNames?: boolean }
      ) => {
        rosters.push(asked)
        return [asked?.includeFullNames === true ? mookie : jordan]
      },
      guardians: async () => [
        {
          userId: userIdOfGumbo(20),
          name: 'Pat P',
          email: 'pat@example.test',
          kind: 'guardian'
        }
      ],
      personProfile: async () =>
        asPersonProfile({
          context: { kind: 'team', id: 't1', name: 'Hawks' },
          person: {
            userId: userIdOfGumbo(7),
            gumboId: 7,
            shortName: 'Jordan P',
            fullName: null,
            avatarUrl: null,
            canHoldRoles: true
          },
          guardianOf: [],
          sections: [
            {
              level: 'team',
              groups: [{ id: 't1', name: 'Hawks' }],
              roles: ['scorekeeper'],
              member: true,
              follower: false,
              editable: true
            }
          ],
          viewer: { manages: true, admin: true }
        })
    }) as unknown as TeamStationClient
    return { client, rosters }
  }
  type Props = Partial<React.ComponentProps<typeof PlayerScreen>>
  const page = (
    client: TeamStationClient,
    props: Props
  ): React.ReactElement => (
    <PlayerScreen
      client={client}
      userId={userIdOfGumbo(7)}
      forTeam="t1"
      initialTab="settings"
      viewer={stranger}
      onNotice={(...said) => {
        notices.push(said)
      }}
      {...props}
    />
  )
  /** The same page with other props, as the shell gives it. */
  async function show(element: React.ReactElement): Promise<void> {
    await act(async () => {
      root!.render(<ThemeProvider>{element}</ThemeProvider>)
    })
  }
  const wait = async (ms: number): Promise<void> => {
    await act(async () => {
      await delay(ms)
    })
  }
  /** Runs the frames of the next `ms`, and lets what they led to finish. */
  const play = async (ms: number): Promise<void> => {
    await stage!.advance(ms)
    await settle()
  }
  const section = (testID: string): HTMLElement | null =>
    document.querySelector(`[data-testid="${testID}"]`)
  const field = (label: string): HTMLInputElement | null =>
    document.querySelector(`input[aria-label="${label}"]`)
  async function takeDown(): Promise<void> {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    document.body.replaceChildren()
  }
  afterEach(async function () {
    await takeDown()
    stage?.restore()
    stage = undefined
    clock?.restore()
    clock = undefined
    notices = []
  })
  /** What the page's pinned head gave the tab's content. */
  function headContent(): PinnedHead['content'] {
    const node = section('playerTabContent')!
    const key = Object.keys(node).find(one => one.startsWith('__reactFiber$'))!
    let fiber = (node as unknown as Record<string, any>)[key]
    while (fiber.memoizedProps?.part == null) fiber = fiber.return
    return fiber.memoizedProps.part as PinnedHead['content']
  }

  it('G1 stays on Settings, says it cannot load, and Try again asks for the roles', async function () {
    const { client, rosters } = fullClient()
    const tabs: PlayerTab[] = []
    let asked = 0
    await render(
      page(client, {
        ...FAILED,
        onTab: tab => {
          tabs.push(tab)
        },
        onRolesChanged: () => {
          asked++
        }
      })
    )
    expect(text()).includes(`${CANNOT_LOAD}Try again`)
    expect(document.querySelector('[aria-label="Filter videos"]')).equals(null)
    expect(tabs).deep.equals([])
    await press('Try again')
    expect(asked).equals(1)
    expect(rosters).deep.equals([])
  })

  it('G2 offers nothing on somebody else’s page that a role allows, whatever was answered before', async function () {
    for (const initialTab of ['videos', 'settings'] as const) {
      await render(
        page(fullClient().client, {
          initialTab,
          roles: admin,
          rolesFailed: true
        })
      )
      expect(find('Player settings'), initialTab).equals(undefined)
      expect(tabNames(), initialTab).deep.equals(['Videos', 'Stats', 'Teams'])
      expect(text(), initialTab).not.includes('Invite a guardian')
      expect(requestButton(), initialTab).equals(undefined)
      expect(section('playerRemoveFromTeam'), initialTab).equals(null)
      expect(section('playerTeamRoles'), initialTab).equals(null)
      await takeDown()
    }
  })

  it('G3 keeps the gear and Team roles on the viewer’s own page, with the error in the form’s place', async function () {
    await render(
      page(fullClient().client, {
        ...FAILED,
        initialTab: 'videos',
        viewer: own
      })
    )
    expect(selectedTab()).equals('Videos')
    await press('Player settings')
    // It stands there at once, with no loading card before it.
    expect(leaving(LOADING)).deep.equals([])
    await wait(20)
    expect(text()).includes(`${CANNOT_LOAD}Try again`)
    expect(section('playerTeamRoles')).not.equals(null)
    expect(text().indexOf(CANNOT_LOAD)).lessThan(text().indexOf('TEAM ROLES'))
  })

  it('G4 sends an address that asks for Walk-up to Videos', async function () {
    const tabs: Array<[PlayerTab, boolean | undefined]> = []
    await render(
      page(fullClient().client, {
        ...FAILED,
        initialTab: 'walkup',
        onTab: (tab, correcting) => {
          tabs.push([tab, correcting])
        }
      })
    )
    expect(selectedTab()).equals('Videos')
    expect(tabs).deep.equals([['videos', true]])
  })

  it('G6 shows nothing private from the commit that asks for the roles again', async function () {
    stage = await motionStage()
    const { client } = fullClient()
    const drawn: string[] = []
    function EachCommit(props: Props): React.ReactElement {
      useLayoutEffect(() => {
        drawn.push(pageSays())
      })
      return page(client, props)
    }
    await render(<EachCommit roles={admin} />)
    await typeInto('E-mail address', 'typed@example.test')
    await play(400)
    for (const secret of PRIVATE) expect(pageSays()).includes(secret)
    expect(section('playerTeamRoles')).not.equals(null)
    expect(section('playerRemoveFromTeam')).not.equals(null)

    for (const [props, said] of [
      [ASKING, LOADING],
      [FAILED, `${CANNOT_LOAD}Try again`]
    ] as const) {
      drawn.length = 0
      await show(<EachCommit {...props} />)
      // The commit itself, before any timer, then as it settles.
      expect(drawn.length).greaterThan(0)
      expect(drawn[0]).includes(said)
      drawn.push(pageSays())
      expect(section('playerTeamRoles')).equals(null)
      expect(section('playerRemoveFromTeam')).equals(null)
      await play(64)
      drawn.push(pageSays())
      await play(400)
      drawn.push(pageSays())
      for (const [index, says] of drawn.entries()) {
        expect(says, `commit ${index}`).includes('Jordan P')
        for (const secret of PRIVATE)
          expect(says, `commit ${index}`).not.includes(secret)
      }
      endFades()
      expect(text()).includes(said)
      expect(text()).not.includes('Invite a guardian')
    }
  })

  it('G10 shows nothing of a guardian just taken off from the commit that asks for the roles again', async function () {
    stage = await motionStage()
    const { client } = fullClient()
    let list = await client.guardians('t1', userIdOfGumbo(7))
    client.guardians = async () => list
    client.removeGuardian = async () => {
      list = []
      return true
    }
    const drawn: string[] = []
    function EachCommit(props: Props): React.ReactElement {
      useLayoutEffect(() => {
        drawn.push(pageSays())
      })
      return page(client, props)
    }
    await render(<EachCommit roles={admin} />)
    await play(400)
    await press('Change guardians and family')
    await press('Remove Pat P')
    // Their row is still on its way out.
    expect(pageSays().includes('pat@example.test')).equals(true)

    drawn.length = 0
    await show(<EachCommit {...ASKING} />)
    drawn.push(pageSays())
    await play(400)
    drawn.push(pageSays())
    expect(drawn[0]).includes(LOADING)
    for (const [index, says] of drawn.entries())
      for (const secret of PRIVATE)
        expect(says, `commit ${index}`).not.includes(secret)
  })

  it('G11 reads the player again on Try again only when that read had failed, which Settings’ own error says alone', async function () {
    for (const failing of [true, false]) {
      const { client } = fullClient()
      const read = client.player.bind(client)
      let reads = 0
      let broken = failing
      client.player = async (...args) => {
        reads++
        if (broken) throw new HttpError('internal', 'The server answered 500')
        return await read(...args)
      }
      let asked = 0
      await render(
        page(client, {
          ...FAILED,
          onRolesChanged: () => {
            asked++
          }
        })
      )
      expect(text()).includes(`${CANNOT_LOAD}Try again`)
      expect(reads).equals(1)
      broken = false
      await press('Try again')
      await wait(400)
      endFades()
      expect(asked).equals(1)
      expect(reads).equals(failing ? 2 : 1)
      expect(notices).deep.equals([])
      await takeDown()
    }
  })

  it('G12 opened for no team, says it cannot load when only the player could not be read, and asks again on Try again', async function () {
    const { client } = fullClient()
    const read = client.player.bind(client)
    const waiting: Array<(error?: Error) => void> = []
    client.player = async (...args) => {
      await new Promise<void>((resolve, reject) => {
        waiting.push(error => {
          if (error == null) resolve()
          else reject(error)
        })
      })
      return await read(...args)
    }
    const answer = async (error?: Error): Promise<void> => {
      await act(async () => {
        for (const give of waiting.splice(0)) give(error)
        await delay(20)
      })
      await wait(400)
      endFades()
    }
    let asked = 0
    await render(
      page(client, {
        forTeam: undefined,
        roles: coach,
        onRolesChanged: () => {
          asked++
        }
      })
    )
    expect(text()).includes(LOADING)
    for (let round = 1; round <= 2; round++) {
      // Out of tries: it is not asked again by itself.
      await answer(rateLimited('Too many requests', 60))
      expect(text(), `round ${round}`).includes(`${CANNOT_LOAD}Try again`)
      expect(notices, `round ${round}`).deep.equals([])
      expect(text(), `round ${round}`).not.includes(LOADING)
      expect(waiting, `round ${round}`).to.have.length(0)
      for (const secret of [...PRIVATE, 'Jordan P'])
        expect(pageSays(), `round ${round}`).not.includes(secret)
      await press('Try again')
      await wait(400)
      endFades()
      // It asks for the player alone, and says so while it does.
      expect(waiting, `round ${round}`).to.have.length(1)
      expect(text(), `round ${round}`).includes(LOADING)
      expect(text(), `round ${round}`).not.includes(CANNOT_LOAD)
    }
    expect(asked).equals(0)
    await answer()
    // The form's own read of the player, then its birth month's.
    await answer()
    await answer()
    expect(find('Save')).not.equals(undefined)
    expect(text()).not.includes(LOADING)
  })

  it('G13 brings back the page’s own player with Try again on the form’s error, only while its read had failed', async function () {
    for (const failing of [true, false]) {
      const { client } = fullClient()
      const read = client.player.bind(client)
      const roster = client.roster.bind(client)
      let broken = true
      let reads = 0
      client.player = async (...args) => {
        // The page's own: the birth month reads the player for no team.
        if (args[1] != null) reads++
        if (broken && failing)
          throw new HttpError('internal', 'The server answered 500')
        return await read(...args)
      }
      client.roster = async (...args) => {
        // Not asked again by itself, as an answer of the wrong shape is not.
        if (broken) throw new TypeError('Expected a string')
        return await roster(...args)
      }
      let asked = 0
      await render(
        page(client, {
          roles: admin,
          onRolesChanged: () => {
            asked++
          }
        })
      )
      await wait(400)
      expect(text()).includes(`${CANNOT_LOAD}Try again`)
      expect(section('playerRemoveFromTeam') == null).equals(failing)
      expect(reads).equals(1)
      broken = false
      await press('Try again')
      await wait(400)
      endFades()
      expect(reads).equals(failing ? 2 : 1)
      expect(asked).equals(0)
      expect(field('Jersey number')).not.equals(null)
      expect(field('E-mail address')).not.equals(null)
      expect(section('playerRemoveFromTeam')).not.equals(null)
      await takeDown()
    }
  })

  it('G14 opened for no team, asks a busy server for the player again, and draws the form with nothing pressed', async function () {
    stage = await motionStage()
    clock = manualClock()
    const { client } = fullClient()
    const read = client.player.bind(client)
    let reads = 0
    client.player = async (...args) => {
      reads++
      if (reads === 1) throw unavailable('The server is busy')
      return await read(...args)
    }
    await render(page(client, { forTeam: undefined, roles: coach }))
    await play(400)
    expect(reads).equals(1)
    expect(text()).includes(LOADING)
    expect(text()).not.includes(CANNOT_LOAD)
    expect(notices).deep.equals([])
    await clock.advance(1400)
    await settle()
    await play(400)
    // The page's two, the form's own, then the birth month's.
    expect(reads).equals(4)
    expect(find('Save')).not.equals(undefined)
    expect(text()).not.includes(LOADING)
    expect(text()).not.includes(CANNOT_LOAD)
    expect(notices).deep.equals([])
  })

  it('G15 opened for no team, says it cannot load only after four failures, then Try again asks four more times', async function () {
    stage = await motionStage()
    clock = manualClock()
    const { client } = fullClient()
    let reads = 0
    client.player = async () => {
      reads++
      throw unavailable('The server is busy')
    }
    await render(page(client, { forTeam: undefined, roles: coach }))
    for (const round of [1, 2]) {
      const before = 4 * (round - 1)
      // The waits are 1, 2 and 4 seconds, each up to a fifth longer.
      for (const [asked, ms] of [
        [1, 1300],
        [2, 2500],
        [3, 4900]
      ] as const) {
        await play(400)
        const at = `round ${round}, try ${asked}`
        expect(reads, at).equals(before + asked)
        expect(text(), at).includes(LOADING)
        expect(text(), at).not.includes(CANNOT_LOAD)
        await clock.advance(ms)
        await settle()
      }
      await clock.advance(60_000)
      await play(400)
      expect(reads, `round ${round}`).equals(before + 4)
      expect(text(), `round ${round}`).includes(`${CANNOT_LOAD}Try again`)
      expect(text(), `round ${round}`).not.includes(LOADING)
      expect(notices, `round ${round}`).deep.equals([])
      if (round === 1) await press('Try again')
    }
  })

  it('G16 takes a refusal as the answer, and asks once on a page opened for a team', async function () {
    const GONE = 'Profile not available'
    clock = manualClock()
    for (const [error, forTeam, initialTab, said] of [
      [new HttpError('notFound', 'Not found'), undefined, 'settings', GONE],
      [new HttpError('forbidden', 'Not yours'), undefined, 'settings', GONE],
      [new HttpError('unauthorized', 'Sign in'), undefined, 'teams', NO_PLAYER],
      [unavailable('The server is busy'), 't1', 'settings', 'JERSEY NUMBER']
    ] as const) {
      const { client } = fullClient()
      let reads = 0
      client.player = async (_userId, teamId) => {
        // The form's birth month reads the player for no team.
        if (teamId === forTeam) reads++
        throw error
      }
      await render(page(client, { forTeam, initialTab, roles: coach }))
      expect(text(), error.message).includes(said)
      expect(reads, error.message).equals(1)
      await clock.advance(60_000)
      await settle()
      expect(reads, error.message).equals(1)
      // The form drawn beside a team has no error of its own to say it.
      expect(notices, error.message).deep.equals(
        forTeam == null ? [] : [['The server is busy', 'error']]
      )
      await takeDown()
    }
  })

  it('G17 asks no more for a player it no longer shows, or once it is gone', async function () {
    clock = manualClock()
    const { client } = fullClient()
    const asked: string[] = []
    client.player = async userId => {
      asked.push(userId)
      throw unavailable('The server is busy')
    }
    const [first, second] = [userIdOfGumbo(7), userIdOfGumbo(8)]
    const props = { forTeam: undefined, roles: coach }
    await render(page(client, props))
    await show(page(client, { ...props, userId: second }))
    await settle()
    expect(asked).deep.equals([first, second])
    await clock.advance(1300)
    await settle()
    // The first player's wait ended with them.
    expect(asked).deep.equals([first, second, second])
    await takeDown()
    await clock.advance(60_000)
    await settle()
    expect(asked).deep.equals([first, second, second])
    expect(notices).deep.equals([])
  })

  for (const phone of [true, false])
    it(`G18 adds and moves nothing on the page as the read fails and recovers, ${phone ? 'as on the phones' : 'in a browser'}`, async function () {
      stage = await motionStage({ phone })
      const { client } = fullClient()
      const read = client.player.bind(client)
      let broken = false
      client.player = async (...args) => {
        if (broken) throw new HttpError('internal', 'The server answered 500')
        return await read(...args)
      }
      await render(
        <CoverableScene>
          {page(client, { initialTab: 'videos', roles: coach })}
        </CoverableScene>
      )
      await play(400)
      // Only the phones' head listens, and this page has the browser's.
      const told: Array<[change: number, ms: number]> = []
      headContent().ease = (change, ms) => {
        told.push([change, ms])
        return undefined
      }
      const drawn = document.body.innerHTML
      for (const failing of [true, false]) {
        broken = failing
        await coverAndReveal()
        // Part of the way through any motion, and after it.
        for (const ms of [60, 400]) {
          await play(ms)
          expect(document.body.innerHTML, `failing ${failing}`).equals(drawn)
        }
      }
      expect(told).deep.equals([])
      expect(notices).deep.equals([['The server answered 500', 'error']])
    })

  it('G19 says a failure once its tries are out, once, with the error tone, and again for the next failure', async function () {
    clock = manualClock()
    const { client } = fullClient()
    client.player = async () => {
      throw unavailable('The server is busy')
    }
    const videos = page(client, {
      forTeam: undefined,
      initialTab: 'videos',
      roles: coach
    })
    const shown = (
      <StrictMode>
        <CoverableScene>{videos}</CoverableScene>
      </StrictMode>
    )
    const failure = ['The server is busy', 'error']
    await render(shown)
    for (const round of [1, 2]) {
      const before = Array(round - 1).fill(failure)
      // The waits are 1, 2 and 4 seconds, each up to a fifth longer.
      for (const ms of [1300, 2500]) {
        expect(notices, `round ${round}`).deep.equals(before)
        await clock.advance(ms)
        await settle()
      }
      expect(notices, `round ${round}`).deep.equals(before)
      await clock.advance(60_000)
      await settle()
      await show(shown)
      await press('Stats')
      await press('Videos')
      expect(notices, `round ${round}`).deep.equals([...before, failure])
      if (round === 1) await coverAndReveal()
    }
  })

  it('G20 says nothing over the screen pushed on the page, and says it on the way back if it fails again', async function () {
    const { client } = fullClient()
    const refuse: Array<() => void> = []
    client.player = async () =>
      await new Promise((_resolve, reject) => {
        refuse.push(() => {
          reject(new HttpError('internal', 'The server answered 500'))
        })
      })
    const fail = async (): Promise<void> => {
      await act(async () => {
        for (const give of refuse.splice(0)) give()
        await delay(20)
      })
    }
    await render(
      <CoverableScene>
        {page(client, { initialTab: 'videos', roles: coach })}
      </CoverableScene>
    )
    await coverAndReveal(fail)
    expect(notices).deep.equals([])
    expect(refuse).to.have.length(1)
    await fail()
    expect(notices).deep.equals([['The server answered 500', 'error']])
  })

  it('G21 says on Teams that the player cannot load, and Try again reads them until the teams are in', async function () {
    stage = await motionStage()
    for (const forTeam of [undefined, 't1']) {
      const { client } = fullClient()
      const read = client.player.bind(client)
      let broken = true
      let reads = 0
      client.player = async (...args) => {
        reads++
        // Out of tries: it is not asked again by itself.
        if (broken) throw rateLimited('Too many requests', 60)
        return await read(...args)
      }
      await render(page(client, { forTeam, initialTab: 'teams', roles: coach }))
      for (const round of [1, 2]) {
        await play(400)
        const at = `for ${forTeam}, round ${round}`
        expect(section('playerTabContent')!.textContent, at).equals(
          `${NO_PLAYER}Try again`
        )
        expect(document.querySelector('[role="alert"]')?.textContent).equals(
          NO_PLAYER
        )
        expect(reads, at).equals(round)
        expect(notices, at).deep.equals(
          Array(round).fill(['Too many requests', 'error'])
        )
        if (round === 2) broken = false
        await press('Try again')
      }
      // Part of the way: the teams grow in as the card before them goes.
      await play(100)
      const row = [
        ...document.querySelectorAll<HTMLElement>('[role="button"], div')
      ].find(node => node.textContent === 'Hawks')
      expect(growing(row)).equals(true)
      await play(400)
      expect(reads).equals(3)
      expect(section('playerTabContent')!.textContent).includes('Hawks')
      expect(text()).not.includes(NO_PLAYER)
      expect(text()).not.includes(LOADING)
      expect(notices).to.have.length(2)
      notices = []
      await takeDown()
    }
  })

  it('G22 leaves a failure to Settings’ own error while that is on show, and says it on any other tab', async function () {
    stage = await motionStage()
    const { client } = fullClient()
    client.player = async () => {
      throw new HttpError('internal', 'The server answered 500')
    }
    const roster = client.roster.bind(client)
    let broken = true
    client.roster = async (...args) => {
      // Not asked again by itself, as an answer of the wrong shape is not.
      if (broken) throw new TypeError('Expected a string')
      return await roster(...args)
    }
    await render(
      <CoverableScene>{page(client, { roles: coach })}</CoverableScene>
    )
    await play(400)
    expect(text()).includes(`${CANNOT_LOAD}Try again`)
    notices = []
    // Read again on the way back, with the form's error standing.
    await coverAndReveal()
    expect(notices).deep.equals([])
    await press('Videos')
    await coverAndReveal()
    expect(notices).to.have.length(1)
    await play(400)
    broken = false
    await press('Player settings')
    await play(400)
    expect(field('Jersey number')).not.equals(null)
    await coverAndReveal()
    expect(notices).to.have.length(2)
  })

  it('G7 draws the form afresh once the roles allow it again, and Videos once they do not', async function () {
    const { client } = fullClient()
    let refused = false
    client.setPlayerSettings = async (_team, _user, settings) => {
      if (refused) throw new HttpError('conflict', 'Number taken')
      return { ...mookie, ...settings }
    }
    let asked = 0
    const tabs: PlayerTab[] = []
    const withRoles = (props: Props): React.ReactElement =>
      page(client, {
        ...props,
        onRolesChanged: () => {
          asked++
        },
        onTab: tab => {
          tabs.push(tab)
        }
      })
    const again = async (): Promise<void> => {
      await show(withRoles(ASKING))
      await wait(300)
      expect(text()).includes(LOADING)
      await show(withRoles({ roles: coach }))
      await wait(300)
    }
    await render(withRoles({ roles: coach }))
    await typeName('Jersey number', '99')
    await show(withRoles(ASKING))
    await show(withRoles(FAILED))
    await wait(300)
    await press('Try again')
    expect(asked).equals(1)
    await again()
    expect(field('Jersey number')?.value).equals('4')

    await typeName('Jersey number', '9')
    await press('Save')
    expect(text()).includes('Saved.')
    await again()
    expect(field('Jersey number')).not.equals(null)
    expect(text()).not.includes('Saved.')

    refused = true
    await typeName('Jersey number', '10')
    await press('Save')
    expect(text()).includes('Number taken')
    await again()
    expect(field('Jersey number')?.value).equals('4')
    expect(text()).not.includes('Number taken')

    expect(tabs).deep.equals([])
    await show(withRoles(ASKING))
    await show(withRoles({ roles: roles({}) }))
    await wait(400)
    expect(tabs).deep.equals(['videos'])
    expect(selectedTab()).equals('Videos')
    expect(field('Jersey number')).equals(null)
  })

  it('G8 brings in what the roles allow with frames, and takes the card out the same way', async function () {
    stage = await motionStage()
    const { client } = fullClient()
    await render(page(client, ASKING))
    await play(300)
    await show(page(client, { roles: admin }))
    // A fade in starts with the first frame after it is drawn.
    await play(16)
    const invite = field('E-mail address')
    const gear = find('Player settings')
    expect(growing(invite)).equals(true)
    expect(growing(section('playerRemoveFromTeam'))).equals(true)
    // The gear only fades, where it stands.
    expect(growing(gear)).equals(false)
    expect(
      gear?.parentElement?.parentElement?.style.animationName ?? ''
    ).includes('FadeIn')
    await play(400)
    expect(growing(invite)).equals(false)
    expect(growing(section('playerRemoveFromTeam'))).equals(false)
    await takeDown()

    // The player's own page, without the right to the form.
    await render(page(client, { ...ASKING, viewer: own }))
    await play(300)
    expect(leaving(LOADING)).deep.equals([false])
    await show(page(client, { roles: roles({}), viewer: own }))
    expect(leaving(LOADING)).deep.equals([true])
    await play(400)
    expect(leaving(LOADING)).deep.equals([])
    expect(section('playerTeamRoles')).not.equals(null)
    await takeDown()

    // A stranger's request to be a guardian.
    await render(page(client, { ...ASKING, initialTab: 'videos' }))
    await play(300)
    await show(page(client, { roles: roles({}), initialTab: 'videos' }))
    expect(growing(requestButton())).equals(true)
    await play(400)
    expect(growing(requestButton())).equals(false)
    expect(requestButton()).not.equals(undefined)
    await takeDown()

    // Known as the player lands, it stands with the rest of the card.
    await render(page(client, { roles: roles({}), initialTab: 'videos' }))
    expect(requestButton()).not.equals(undefined)
    expect(growing(requestButton())).equals(false)
  })

  it('stands the Settings cards one card gap apart, each that comes and goes taking its own gap back', async function () {
    const { client } = fullClient()
    await render(page(client, { roles: admin }))
    const gap = px(CARD_GAP_REM)
    expect(gap).equals('16px')
    const tab = section('playerTabContent')!.firstElementChild!
    expect(getComputedStyle(tab).gap).equals(gap)
    /** The piece of the tab that holds `node`. */
    const piece = (node: Element | null): HTMLElement =>
      [...tab.children].find(child => child.contains(node)) as HTMLElement
    const margins = (node: Element | null): string[] => {
      const { marginTop, marginBottom } = getComputedStyle(piece(node))
      return [marginTop, marginBottom]
    }
    const paddings = (node: Element | null): string[] => {
      const { paddingTop, paddingBottom } = getComputedStyle(
        piece(node).firstElementChild!
      )
      return [paddingTop, paddingBottom]
    }
    const form = field('Jersey number')
    expect(margins(form)).deep.equals(['0px', `-${gap}`])
    expect(paddings(form)).deep.equals(['0px', gap])
    for (const node of [
      field('E-mail address'),
      section('playerRemoveFromTeam')
    ]) {
      expect(margins(node)).deep.equals([`-${gap}`, '0px'])
      expect(paddings(node)).deep.equals([gap, '0px'])
    }
  })

  it('G9 lets a save answered after the roles were read again reach nothing but the shell', async function () {
    for (const whileAsked of [false, true]) {
      const { client } = fullClient()
      let answer: ((entry: typeof mookie) => void) | undefined
      client.setPlayerSettings = async () =>
        await new Promise(resolve => {
          answer = resolve
        })
      let saves = 0
      const props = {
        onSettingsSaved: () => {
          saves++
        }
      }
      const saved = {
        ...jordan,
        jersey: '9',
        shortName: 'Paul G',
        nameDetails: {
          firstName: 'Paul',
          lastName: 'Goldschmidt',
          displayName: 'Paul Goldschmidt'
        }
      }
      await render(
        page(client, { ...props, roles: roles({ t1: ['coach'] }, [7]) })
      )
      await typeName('First name', 'Paul')
      await typeName('Last name', 'Goldschmidt')
      await press('Save')
      expect(answer).not.equals(undefined)
      await show(page(client, { ...props, ...ASKING }))
      if (!whileAsked) {
        await show(page(client, { ...props, roles: roles({}, [7]) }))
        await wait(300)
        expect(field('Jersey number')?.value).equals('4')
        expect(field('First name')).equals(null)
      }
      await act(async () => {
        answer!(saved)
        await delay(20)
      })
      expect(saves).equals(1)
      expect(pageSays()).not.includes('Goldschmidt')
      expect(text()).not.includes('Saved.')
      if (whileAsked) expect(text()).includes(LOADING)
      else expect(field('Jersey number')?.value).equals('4')
      await takeDown()
    }
  })
})

describe('a player’s stats tables', function () {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  const batting = (ab: number, h: number): BattingRow =>
    asBattingRow({
      userId: userIdOfGumbo(7),
      teamId: null,
      pa: ab + 1,
      ab,
      h,
      singles: h,
      doubles: 0,
      triples: 0,
      hr: 0,
      bb: 1,
      k: 1,
      hbp: 0,
      rbi: 1,
      pik: 3,
      rates: { avg: ab === 0 ? undefined : h / ab }
    })
  const pitching = (outs: number): PitchingRow =>
    asPitchingRow({
      userId: userIdOfGumbo(7),
      teamId: null,
      ip: `${Math.floor(outs / 3)}.${outs % 3}`,
      outs,
      bf: outs + 2,
      h: 1,
      hr: 0,
      hbp: 0,
      r: 1,
      bb: 1,
      k: 2,
      rates: { baa: 0.25 }
    })
  const split = (fields: Partial<StatSplit>): StatSplit => ({
    teamId: 't1',
    teamName: 'Hawks',
    divisionName: 'Spring 2026',
    gameId: null,
    startAt: '2026-05-23T18:00:00.000Z',
    opponentName: null,
    home: null,
    ...fields
  })

  async function showStats(answer: PlayerStats): Promise<void> {
    await render(
      <PlayerScreen
        client={Object.assign(playerClient(), {
          playerStats: async () => answer
        })}
        userId={userIdOfGumbo(7)}
        initialTab="stats"
        initialFilter={{}}
      />
    )
  }

  /** The names column and the figures beside it, of the `index`th table. */
  function table(index: number): { names: string[]; figures: string[] } {
    const columns = document.querySelectorAll<HTMLElement>(
      '[data-testid="frozen-names"]'
    )
    const column = columns[index]
    const scroller = column.parentElement!.querySelector(
      ':scope > [data-testid="frozen-figures"]'
    )!
    return {
      names: [...column.children].map(row => row.textContent ?? ''),
      figures: [...scroller.firstElementChild!.firstElementChild!.children].map(
        row => row.textContent ?? ''
      )
    }
  }

  it('draws a career as a row per team in the server’s order, the total last, names beside the scroll', async function () {
    await showStats({
      ...stats,
      batting: batting(9, 4),
      pitching: pitching(13),
      splits: {
        by: 'team',
        batting: [
          { split: split({}), line: batting(5, 3) },
          {
            split: split({ teamId: 'tem_other', teamName: 'Ravens' }),
            line: batting(4, 1)
          }
        ],
        pitching: [
          {
            split: split({ teamId: 'tem_old', divisionName: 'Fall 2025' }),
            line: pitching(13)
          }
        ]
      }
    })
    const battingTable = table(0)
    // Told apart across the page: another Hawks team is in the pitching.
    expect(battingTable.names).deep.equals([
      'Team',
      'Hawks · Spring 2026',
      'Ravens',
      'Total'
    ])
    expect(battingTable.figures[0].startsWith('GPPAABAVG')).equals(true)
    expect(battingTable.figures[1].startsWith('065.600')).equals(true)
    expect(battingTable.figures[3].startsWith('0109.444')).equals(true)
    expect(table(1).names).deep.equals(['Team', 'Hawks · Fall 2025', 'Total'])
    // No block of labelled numbers any more.
    expect(text()).not.includes('OBP.')
    const name = [...document.querySelectorAll<HTMLElement>('*')].find(
      node => node.textContent === 'Ravens' && node.children.length === 0
    )!
    expect(name.closest('[data-testid="frozen-figures"]')).equals(null)
  })

  it('stands the batting and pitching cards one card gap apart', async function () {
    await showStats({
      ...stats,
      batting: batting(9, 4),
      pitching: pitching(13)
    })
    const gap = px(CARD_GAP_REM)
    expect(gap).equals('16px')
    const cards = document.querySelector<HTMLElement>(
      '[data-testid="player-stats-cards"]'
    )!
    expect(getComputedStyle(cards).gap).equals(gap)
    // Each card stands in a Reveal of its own: batting's, then pitching's,
    // and nothing between them. A card not on show (the empty card, "no
    // batting") is not drawn, so it adds no gap of its own.
    const reveals = [...cards.children] as HTMLElement[]
    expect(reveals.length).equals(2)
    const [first, second] = reveals
    expect(first.textContent?.startsWith(lstrings.player_batting)).equals(true)
    expect(second.textContent?.startsWith(lstrings.player_pitching)).equals(
      true
    )
    // Each Reveal takes back the gap it carries: what is left between the
    // two cards is the container's one gap.
    const style = (node: Element): CSSStyleDeclaration => getComputedStyle(node)
    expect([
      style(first).marginBottom,
      style(first.firstElementChild!).paddingBottom
    ]).deep.equals([`-${gap}`, gap])
    expect([
      style(second).marginTop,
      style(second.firstElementChild!).paddingTop
    ]).deep.equals([`-${gap}`, gap])
    const amount = (value: string): number => Number.parseFloat(value)
    expect(
      amount(style(first.firstElementChild!).paddingBottom) +
        amount(style(first).marginBottom) +
        amount(style(cards).gap) +
        amount(style(second).marginTop) +
        amount(style(second.firstElementChild!).paddingTop)
    ).equals(amount(gap))
  })

  it('draws a narrowed page as a row per game, vs at home and @ away', async function () {
    await showStats({
      ...stats,
      filter: { divisionId: 's1', teamId: null, year: null },
      batting: batting(7, 2),
      pitching: null,
      splits: {
        by: 'game',
        batting: [
          {
            split: split({
              gameId: 'g2',
              opponentName: 'Owls',
              home: true,
              startAt: '2026-05-23T18:00:00.000Z'
            }),
            line: batting(4, 1)
          },
          {
            split: split({
              gameId: 'g1',
              opponentName: 'Valley Pines 12U',
              home: false,
              startAt: '2026-05-16T18:00:00.000Z'
            }),
            line: batting(3, 1)
          }
        ],
        pitching: []
      }
    })
    const { names } = table(0)
    expect(names[0]).equals('Game')
    expect(names[1]).matches(/^May 2[234] vs Owls$/)
    expect(names[2]).matches(/^May 1[567] @ Valley Pines 12U$/)
    expect(names[3]).equals('Total')
    // A long label wraps to two lines rather than losing its opponent.
    const long = [...document.querySelectorAll<HTMLElement>('*')].find(
      node =>
        node.children.length === 0 &&
        (node.textContent ?? '').endsWith('@ Valley Pines 12U')
    )!
    expect(getComputedStyle(long).webkitLineClamp).equals('2')
  })

  it('keeps each empty copy, and draws only the total from a server with no rows', async function () {
    await showStats({ ...stats, batting: batting(3, 1), pitching: null })
    expect(table(0).names).deep.equals(['Team', 'Total'])
    await act(async () => {
      root?.unmount()
    })
    await showStats({ ...stats, batting: null, pitching: pitching(3) })
    expect(text()).includes('This player has never batted in a game we hold.')
    expect(table(0).names).deep.equals(['Team', 'Total'])
    await act(async () => {
      root?.unmount()
    })
    await showStats({
      ...stats,
      filter: { divisionId: 's1', teamId: null, year: null },
      games: 0
    })
    expect(document.querySelector('[data-testid="frozen-names"]')).equals(null)
  })

  describe('by the opponent’s division', function () {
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
    const entry = (
      cls: string,
      divisionId: string,
      fields: Partial<OpponentDivisionSplit> = {}
    ): OpponentDivisionSplit => ({
      class: cls,
      divisionId,
      divisionName: `Division ${cls}`,
      startAt: '2026-05-16T18:00:00.000Z',
      ab: 4,
      h: 2,
      roe: 1,
      mba: 0.75,
      ...fields
    })
    const split = (
      byOpponentDivision?: OpponentDivisionSplit[],
      statFlags: StatFlags = IPRIDE
    ): PlayerStats => ({
      ...stats,
      batting: batting(8, 3),
      pitching: null,
      statFlags,
      ...(byOpponentDivision == null ? {} : { byOpponentDivision })
    })
    /** The batting card: the element holding the batting key's `Reveal`. */
    const card = (): HTMLElement =>
      document.querySelector<HTMLElement>(
        '[data-testid="batting-stats-key-reveal"]'
      )!.parentElement!
    /** The view the batting table and the "Opponent division" table share. */
    const tables = (): HTMLElement =>
      document.querySelector<HTMLElement>(
        '[data-testid="batting-stats-table"]'
      )!.parentElement!
    const gap = `${tsBallpark.rem(tsBallpark.spaceMdRem)}px`

    it('draws a row per class after the batting table, before the key', async function () {
      await showStats(
        split([
          entry('A', 'div_a', { ab: 3, h: 1, roe: 0, mba: 1 / 3 }),
          entry('C', 'div_c')
        ])
      )
      const opponents = table(1)
      expect(opponents.names).deep.equals(['Opponent division', 'vs A', 'vs C'])
      expect(opponents.figures).deep.equals(['ABHROEMBA', '310.333', '421.750'])
      // The batting table, then this one in a gap of its own, then the key.
      const names = document.querySelectorAll('[data-testid="frozen-names"]')
      const both = [...tables().children]
      expect(both.map(child => child.getAttribute('data-testid'))).deep.equals([
        'batting-stats-table',
        'opponent-division'
      ])
      expect(both[0].contains(names[0])).equals(true)
      expect(both[1].contains(names[1])).equals(true)
      // The gap before it comes and goes with it (`gapBefore`).
      expect(
        getComputedStyle(both[1].firstElementChild as HTMLElement).paddingTop
      ).equals(gap)
      const children = [...card().children]
      expect(children.at(-2)).equals(tables())
      expect(children.at(-1)!.getAttribute('data-testid')).equals(
        'batting-stats-key-reveal'
      )
      expect(
        children.at(-1)!.querySelector('[data-testid="batting-stats-key"]')
      ).not.equals(null)
    })

    it('names the division where two of one class differ, and numbers alike names by date', async function () {
      await showStats(
        split([
          entry('C', 'div_c1', { divisionName: 'Spring' }),
          entry('C', 'div_c2')
        ])
      )
      expect(table(1).names.slice(1)).deep.equals([
        'vs C · Spring',
        'vs C · Division C'
      ])
      await act(async () => {
        root?.unmount()
      })
      await showStats(
        split([
          entry('C', 'div_c26', { startAt: '2026-05-16T18:00:00.000Z' }),
          entry('C', 'div_c25', { startAt: '2025-05-16T18:00:00.000Z' })
        ])
      )
      expect(table(1).names.slice(1)).deep.equals([
        'vs C (2) · Division C',
        'vs C (1) · Division C'
      ])
    })

    it('draws its rows as tall as the split table’s, taller only for a label with a division’s name', async function () {
      /** The height of the `index`th table's first row under its head. */
      const rowHeight = (index: number): string =>
        getComputedStyle(
          document.querySelectorAll<HTMLElement>(
            '[data-testid="frozen-names"]'
          )[index].children[1]
        ).height
      await showStats(split([entry('A', 'div_a'), entry('C', 'div_c')]))
      expect(rowHeight(1)).equals(rowHeight(0))
      await act(async () => {
        root?.unmount()
      })
      await showStats(
        split([
          entry('C', 'div_c1', { divisionName: 'Spring' }),
          entry('C', 'div_c2')
        ])
      )
      expect(rowHeight(1)).equals(`${tsBallpark.rem(2.75)}px`)
    })

    it('keys one division under two classes apart', async function () {
      const warnings: unknown[] = []
      const error = console.error
      console.error = (...args: unknown[]) => {
        warnings.push(args)
      }
      try {
        await showStats(split([entry('C', 'div_x'), entry('B', 'div_x')]))
      } finally {
        console.error = error
      }
      expect(table(1).names.slice(1)).deep.equals(['vs C', 'vs B'])
      expect(JSON.stringify(warnings)).not.includes('same key')
    })

    it('draws no MBA column when the games have none', async function () {
      await showStats(
        split(
          [
            entry('C', 'div_c', { mba: null }),
            entry('A', 'div_a', { mba: null })
          ],
          { ...IPRIDE, mba: false }
        )
      )
      expect(table(1).figures[0]).equals('ABHROE')
      expect(table(0).figures[0]).not.includes('MBA')
    })

    it('draws no such table, and no gap, without the split', async function () {
      await showStats(split(undefined, BASEBALL_STAT_FLAGS))
      expect(
        document.querySelectorAll('[data-testid="frozen-names"]')
      ).has.length(1)
      expect(text()).not.includes('Opponent division')
      expect(
        document.querySelector('[data-testid="opponent-division"]')
      ).equals(null)
      // The batting table alone where the gap would be: none is left.
      expect(
        [...tables().children].map(child => child.getAttribute('data-testid'))
      ).deep.equals(['batting-stats-table'])
      const children = [...card().children]
      expect(children.at(-2)).equals(tables())
    })

    it('changes in place on a filter change: the split shrinks out and grows back, new columns fade in, the key stays', async function () {
      await prefer(false)
      // A career over Baseball and iPride games draws the union of their
      // columns; Division C, iPride's alone, draws no steals and no split.
      const career = split([entry('A', 'div_a'), entry('C', 'div_c')], {
        ...IPRIDE,
        stealing: true
      })
      const divisionC: PlayerStats = {
        ...split(undefined),
        filter: { divisionId: 's1', teamId: null, year: null }
      }
      await render(
        <PlayerScreen
          client={Object.assign(playerClient(), {
            playerStats: async (
              _userId: string,
              filter: { divisionId?: string | null }
            ) => (filter.divisionId == null ? career : divisionC)
          })}
          userId={userIdOfGumbo(7)}
          initialTab="stats"
          initialFilter={{}}
        />
      )
      const opponents = (): HTMLElement | null =>
        document.querySelector<HTMLElement>('[data-testid="opponent-division"]')
      const key = (): HTMLElement =>
        document.querySelector<HTMLElement>(
          '[data-testid="batting-stats-key-reveal"]'
        )!
      /** The batting table's own view, keyed by its columns. */
      const columnsView = (): Element =>
        document.querySelector('[data-testid="batting-stats-table"]')!
          .firstElementChild!.firstElementChild!.firstElementChild!
      const settle = async (): Promise<void> => {
        await act(async () => {
          await delay(400)
        })
      }
      expect(opponents()).not.equals(null)
      expect(opponents()!.getAttribute('aria-hidden')).not.equals('true')
      expect(table(0).figures[0]).includes('SB')
      const keyed = key()
      const careerColumns = columnsView()
      // First drawn, it stands there at once.
      expect(fadesIn(careerColumns)).equals(false)
      /** The key's own view, keyed by the flags it explains. */
      const keyView = (): Element =>
        key().firstElementChild!.firstElementChild!.firstElementChild!
      const careerKey = keyView()
      expect(fadesIn(careerKey)).equals(false)
      expect(careerKey.textContent).includes('Stolen bases')

      await press('Filter stats')
      await press('Spring 2026')
      await press('Show these')
      // Going: drawn as it last was, hidden from a screen reader, until it
      // has shrunk (or, with Reduce Motion on, faded) away.
      const going = opponents()
      if (going != null)
        expect(going.getAttribute('aria-hidden')).equals('true')
      // New columns: a new view, which fades in; the old one fades out.
      expect(careerColumns.isConnected).equals(false)
      expect(columnsView().textContent).not.includes('SB')
      expect(fadesIn(columnsView())).equals(true)
      // The key loses its steals: its new labels fade in over the old,
      // rather than swapping at full opacity, as its height eases.
      expect(careerKey.isConnected).equals(false)
      expect(keyView().textContent).not.includes('Stolen bases')
      expect(fadesIn(keyView())).equals(true)
      await settle()
      expect(opponents()).equals(null)
      expect(key()).equals(keyed)

      await press('Filter stats')
      await press('Career')
      await press('Show these')
      // Back to the columns it was first drawn with, the table fades in too.
      expect(columnsView()).not.equals(careerColumns)
      expect(fadesIn(columnsView())).equals(true)
      expect(opponents()).not.equals(null)
      expect(opponents()!.getAttribute('aria-hidden')).not.equals('true')
      expect(
        getComputedStyle(opponents()!.firstElementChild as HTMLElement)
          .paddingTop
      ).equals(gap)
      await settle()
      expect(table(1).names).deep.equals(['Opponent division', 'vs A', 'vs C'])
      expect(columnsView().textContent).includes('SB')
      expect(key()).equals(keyed)
    })

    it('gives the split’s table no exit of its own as it shrinks out, so no copy of it comes back over the page', async function () {
      await prefer(false)
      // The split laid out, as a browser lays out the page, so it shrinks
      // from a height rather than going at once. Only the split: jsdom lays
      // out nothing else, as in every other test here.
      const proto = window.HTMLElement.prototype
      const parent = Object.getOwnPropertyDescriptor(proto, 'offsetParent')!
      const height = Object.getOwnPropertyDescriptor(proto, 'offsetHeight')!
      const inSplit = (node: HTMLElement): boolean =>
        node.closest('[data-testid="opponent-division"]') != null
      Object.defineProperty(proto, 'offsetParent', {
        configurable: true,
        get(this: HTMLElement) {
          return inSplit(this)
            ? document.body
            : (parent.get!.call(this) as Element | null)
        }
      })
      Object.defineProperty(proto, 'offsetHeight', {
        configurable: true,
        get(this: HTMLElement) {
          return inSplit(this) ? 100 : (height.get!.call(this) as number)
        }
      })
      try {
        const career = split([entry('A', 'div_a'), entry('C', 'div_c')])
        const divisionC: PlayerStats = {
          ...split(undefined),
          filter: { divisionId: 's1', teamId: null, year: null }
        }
        await render(
          <PlayerScreen
            client={Object.assign(playerClient(), {
              playerStats: async (
                _userId: string,
                filter: { divisionId?: string | null }
              ) => (filter.divisionId == null ? career : divisionC)
            })}
            userId={userIdOfGumbo(7)}
            initialTab="stats"
            initialFilter={{}}
          />
        )
        const opponents = (): HTMLElement | null =>
          document.querySelector<HTMLElement>(
            '[data-testid="opponent-division"]'
          )
        /** The table's own view, which `Redrawn` keys by what it shows. */
        const tableView =
          opponents()!.firstElementChild!.firstElementChild!.firstElementChild!
        // On show, a change of what it shows fades the old table out.
        expect(exitingOf(tableView)).not.equals(undefined)

        await press('Filter stats')
        await press('Spring 2026')
        await press('Show these')
        // Going, it is drawn as it was while the split shrinks it out; taken
        // away, it leaves with the split, with no exit of its own.
        expect(opponents()!.getAttribute('aria-hidden')).equals('true')
        expect(tableView.isConnected).equals(true)
        expect(exitingOf(tableView)).equals(undefined)
        await act(async () => {
          await delay(400)
        })
        expect(opponents()).equals(null)
      } finally {
        Object.defineProperty(proto, 'offsetParent', parent)
        Object.defineProperty(proto, 'offsetHeight', height)
      }
    })

    it('fades the split’s new rows in over the old on a filter change that keeps it, the key standing', async function () {
      await prefer(false)
      const career = split([entry('A', 'div_a'), entry('C', 'div_c')])
      const spring: PlayerStats = {
        ...split([
          entry('A', 'div_a'),
          entry('C', 'div_c', { divisionName: 'Spring 2026 West' }),
          entry('C', 'div_c2', { divisionName: 'Spring 2026 East', ab: 7 })
        ]),
        filter: { divisionId: 's1', teamId: null, year: null }
      }
      await render(
        <PlayerScreen
          client={Object.assign(playerClient(), {
            playerStats: async (
              _userId: string,
              filter: { divisionId?: string | null }
            ) => (filter.divisionId == null ? career : spring)
          })}
          userId={userIdOfGumbo(7)}
          initialTab="stats"
          initialFilter={{}}
        />
      )
      const opponents = (): HTMLElement =>
        document.querySelector<HTMLElement>(
          '[data-testid="opponent-division"]'
        )!
      /** A `Reveal`'s child view, keyed by what it shows. */
      const shownIn = (reveal: Element): Element =>
        reveal.firstElementChild!.firstElementChild!.firstElementChild!
      const keyReveal = (): Element =>
        document.querySelector('[data-testid="batting-stats-key-reveal"]')!
      const [standing, rows, keyed, keyRows] = [
        opponents(),
        shownIn(opponents()),
        keyReveal(),
        shownIn(keyReveal())
      ]
      expect(fadesIn(rows)).equals(false)

      await press('Filter stats')
      await press('Spring 2026')
      await press('Show these')
      // The table stays and eases its height; its rows are drawn anew and
      // fade in over the old.
      expect(opponents()).equals(standing)
      expect(rows.isConnected).equals(false)
      expect(fadesIn(shownIn(opponents()))).equals(true)
      expect(table(1).names.slice(1)).deep.equals([
        'vs A',
        'vs C · Spring 2026 West',
        'vs C · Spring 2026 East'
      ])
      // The same flags: the key says the same, so nothing of it fades.
      expect(keyReveal()).equals(keyed)
      expect(shownIn(keyReveal())).equals(keyRows)
    })

    it('shows MBA in the batting table under iPride’s flags', async function () {
      await showStats(split(undefined))
      expect(table(0).figures[0].startsWith('GPPAABAVGMBA')).equals(true)
    })
  })

  describe('on a filter change that keeps the columns', function () {
    // A career, a row per team, then Spring 2026, a row per game: the same
    // Baseball columns over other rows.
    const career: PlayerStats = {
      ...stats,
      batting: batting(9, 4),
      pitching: pitching(13),
      splits: {
        by: 'team',
        batting: [{ split: split({}), line: batting(9, 4) }],
        pitching: [{ split: split({}), line: pitching(13) }]
      }
    }
    const spring: PlayerStats = {
      ...stats,
      filter: { divisionId: 's1', teamId: null, year: null },
      batting: batting(4, 1),
      pitching: pitching(6),
      splits: {
        by: 'game',
        batting: [
          {
            split: split({ gameId: 'g1', opponentName: 'Owls', home: true }),
            line: batting(4, 1)
          }
        ],
        pitching: [
          {
            split: split({ gameId: 'g1', opponentName: 'Owls', home: true }),
            line: pitching(6)
          }
        ]
      }
    }
    async function showCareer(): Promise<void> {
      await render(
        <PlayerScreen
          client={Object.assign(playerClient(), {
            playerStats: async (
              _userId: string,
              filter: { divisionId?: string | null }
            ) => (filter.divisionId == null ? career : spring)
          })}
          userId={userIdOfGumbo(7)}
          initialTab="stats"
          initialFilter={{}}
        />
      )
    }
    async function chooseSpring(): Promise<void> {
      await press('Filter stats')
      await press('Spring 2026')
      await press('Show these')
    }
    /** A table's own view, keyed by what it shows. */
    const shown = (kind: 'batting' | 'pitching'): Element =>
      document.querySelector(`[data-testid="${kind}-stats-table"]`)!
        .firstElementChild!.firstElementChild!.firstElementChild!
    const cards = (): Element =>
      document.querySelector('[data-testid="player-stats-cards"]')!
    const key = (): Element =>
      document.querySelector('[data-testid="batting-stats-key-reveal"]')!

    it('shrinks the cards out and grows the empty card in, and back, on a filter with no games', async function () {
      await prefer(false)
      const none: PlayerStats = {
        ...spring,
        batting: null,
        pitching: null,
        splits: undefined
      }
      // The career's answer waits until the test lets it come.
      let answerCareer: (() => void) | undefined
      await render(
        <PlayerScreen
          client={Object.assign(playerClient(), {
            playerStats: async (
              _userId: string,
              filter: { divisionId?: string | null }
            ) => {
              if (filter.divisionId != null) return none
              if (answerCareer === undefined) return career
              await new Promise<void>(resolve => {
                answerCareer = resolve
              })
              return career
            }
          })}
          userId={userIdOfGumbo(7)}
          initialTab="stats"
          initialFilter={{}}
        />
      )
      /** The `Reveal` around the card that holds `text`. */
      const revealOf = (text: string): HTMLElement | undefined =>
        [...cards().children].find(child =>
          (child.textContent ?? '').includes(text)
        ) as HTMLElement | undefined
      const battingCard = revealOf('Batting')!
      const standing = cards()
      expect(revealOf('No games under this filter.')).equals(undefined)

      await chooseSpring()
      // The cards stay drawn as they were, going, hidden from a screen
      // reader, until they have shrunk away; the empty card comes, growing.
      expect(cards()).equals(standing)
      if (battingCard.isConnected)
        expect(battingCard.getAttribute('aria-hidden')).equals('true')
      const empty = revealOf('No games under this filter.')!
      expect(empty.getAttribute('aria-hidden')).not.equals('true')
      await act(async () => {
        await delay(400)
      })
      expect(battingCard.isConnected).equals(false)
      expect(revealOf('Batting')).equals(undefined)

      // Show every game: until the career's answer comes, the card still
      // says why it is empty, not that the player has no stats.
      answerCareer = () => undefined
      await press('Show every game')
      expect(text()).not.includes('No stats for this player yet.')
      expect(revealOf('No games under this filter.')).not.equals(undefined)
      await act(async () => {
        answerCareer!()
        await delay(20)
      })
      // The cards grow back in as the empty card shrinks out.
      expect(revealOf('Batting')!.getAttribute('aria-hidden')).not.equals(
        'true'
      )
      expect(empty.getAttribute('aria-hidden')).equals('true')
      expect(cards()).equals(standing)
    })

    it('fades each table’s new rows and figures in over the old, the cards and the key staying', async function () {
      await prefer(false)
      await showCareer()
      const before = { batting: shown('batting'), pitching: shown('pitching') }
      const [standing, keyed] = [cards(), key()]
      expect(fadesIn(before.batting)).equals(false)
      expect(table(0).names[0]).equals('Team')

      await chooseSpring()
      expect(table(0).names[0]).equals('Game')
      for (const kind of ['batting', 'pitching'] as const) {
        expect(before[kind].isConnected, kind).equals(false)
        expect(fadesIn(shown(kind)), kind).equals(true)
      }
      // With motion on the tables ease their own heights (`Reveal`), moving
      // what is below them; nothing else is drawn anew.
      expect(cards()).equals(standing)
      expect(opacityOf(cards())).equals(1)
      expect(key()).equals(keyed)
    })

    it('with Reduce Motion on, fades the cards out where they stood as the new ones fade in, so nothing below a table moves at full opacity', async function () {
      await prefer(true)
      await showCareer()
      const [standing, keyed] = [cards(), key()]
      // First drawn, they stand there at once.
      expect(opacityOf(standing)).equals(1)
      // The view both drawings stand in, laid out as tall as the career's.
      const holder = standing.parentElement as HTMLElement & {
        __reactLayoutHandler: (event: object) => void
      }
      await act(async () => {
        holder.__reactLayoutHandler({
          nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 900 } }
        })
      })
      expect(holder.style.minHeight).equals('')

      await chooseSpring()
      // The new cards, with the key and the pitching card below them, fade
      // in where they stand.
      const coming = cards()
      expect(coming).not.equals(standing)
      expect(coming.textContent).includes('Game')
      const comingKey = coming.querySelector(
        '[data-testid="batting-stats-key-reveal"]'
      )
      expect(comingKey).not.equals(null)
      expect(comingKey).not.equals(keyed)
      expect(
        coming.querySelector('[data-testid="pitching-stats-table"]')
      ).not.equals(null)
      // The old ones fade out where they stood, over the page, hidden from a
      // screen reader, their key with them.
      expect(standing.getAttribute('aria-hidden')).equals('true')
      expect(getComputedStyle(standing).position).equals('absolute')
      expect(standing.contains(keyed)).equals(true)
      // The old fade out a little faster than the new fade in, each in CSS
      // keyframes the platform starts with the first frame it draws.
      expect(drawnFade(standing)).deep.include({
        from: 1,
        to: 0,
        duration: 120
      })
      expect(drawnFade(coming)).deep.include({
        from: 0,
        to: 1,
        duration: 160
      })
      // The page stays as tall as the old ones until they have gone, so
      // shorter new ones never cut them short at full opacity.
      expect(holder.style.minHeight).equals('900px')
      await act(async () => {
        await delay(100)
      })
      expect(standing.isConnected).equals(true)
      await drawnFade(standing)!.end()
      expect(standing.isConnected).equals(false)
      expect(cards()).equals(coming)
      expect(opacityOf(coming)).equals(1)
      expect(table(0).names[0]).equals('Game')
      // Gone, they hold the page no longer, and leave no copy behind.
      expect(holder.style.minHeight).equals('')
      expect(
        document.querySelectorAll('[data-testid="batting-stats-table"]')
      ).has.length(1)
    })
  })
})
