import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import type {
  DivisionGame,
  DivisionSummary,
  GameDetail,
  LiveNow,
  Playback,
  TeamStationClient,
  TeamSummary,
  UserMatch
} from '../../common/api'
import { asDivisionGame, asTeamSummary, asUserMatch } from '../../common/api'
import { asPublicGroup, type PublicGroup } from '../../common/publicGroups'
import { userIdOfGumbo } from '../../common/userId'
import { confirmedChatAgeHooks } from '../../test/chatAgeTesting'
import { copyOf } from '../../test/fadingCopy'
import { playedFromStart } from '../../test/liveJoin'
import { nodeSqliteExecutor } from '../../test/nodeSqliteExecutor'
import { NoticesProvider, ScreenNotices } from '../../test/screenNotices'
import { steadily } from '../../test/steadyClock'
import { eventually } from '../../test/testTime'
import { App } from '../App'
import { Reveal } from '../components/Reveal'
import { SceneShownProvider } from '../components/sceneShown'
import { columnSpace } from '../components/Screen'
import { EXIT_MS } from '../components/stateMotion'
import { GROWN_MS } from '../components/useScreenful'
import { parseRoute, routePath } from '../navigation/routes'
import { currentRoute, showRoute } from '../navigation/useAddressBar'
import { LIVE_DELAY_SEC } from '../player/liveDelay'
import { cacheFileName, openCacheStore } from '../sync/cacheStore'
import { CachingClient } from '../sync/cachingClient'
import { getTheme, ThemeProvider } from '../theme/ThemeContext'
import { HomeScreen, RUNS_FRESH_MS } from './HomeScreen'
import { useRunPage } from './runPages'

/** An hour after the recent game's start: inside its three days. */
const JUST_AFTER = (): number => Date.parse('2026-05-20T18:00:00.000Z')

let root: Root | undefined

/**
 * A phone whose file holds the `/me/home` answer it read with signal, the
 * signal now gone: every request fails to leave the device.
 */
async function storedHomePhone(
  home: unknown
): Promise<{ client: CachingClient; done: () => Promise<void> }> {
  const dir = mkdtempSync(join(tmpdir(), 'teamstation-home-'))
  const executors: Array<ReturnType<typeof nodeSqliteExecutor>> = []
  const net = { offline: false }
  const client = new CachingClient({
    baseUrl: 'http://x/api/v1',
    fetch: async (url: unknown) => {
      if (net.offline) throw new TypeError('Load failed')
      const path = String(url).replace('http://x/api/v1', '')
      return path === '/me/home'
        ? new Response(JSON.stringify(home), { status: 200 })
        : new Response(JSON.stringify({ code: 'notFound', message: 'No' }), {
            status: 404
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
  await client.home()
  net.offline = true
  return {
    client,
    done: async () => {
      for (const executor of executors) await executor.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }
}

const delay = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}
/** Until `check` holds, with React's updates let through; fails after 20 s. */
async function until(what: string, check: () => boolean): Promise<void> {
  await eventually(
    what,
    async () => {
      await act(async () => {
        await delay(10)
      })
      return check()
    },
    held => held
  )
}
/** Until the page's loading words, drawn over it, have faded out. */
const pageFaded = async (): Promise<void> => {
  await act(async () => {
    await delay(300)
  })
}

/**
 * The home scope's notices, which the screen reads its live block and its
 * recent card again on: a test sends one when it likes. Nothing reads on a
 * timer.
 */
const notices = new ScreenNotices()
function liveClock(): {
  tick: () => Promise<void>
  restore: () => void
} {
  return {
    tick: async () => {
      await notices.changed()
      await act(async () => {
        await delay(10)
      })
    },
    restore: () => undefined
  }
}
let clock: ReturnType<typeof liveClock> | undefined

/** A `<video>` that will take a URL, so the card can be seen to play one. */
function playableVideo(): () => void {
  const proto = window.HTMLMediaElement.prototype
  const canPlayType = Object.getOwnPropertyDescriptor(proto, 'canPlayType')
  const load = Object.getOwnPropertyDescriptor(proto, 'load')
  const play = Object.getOwnPropertyDescriptor(proto, 'play')
  Object.defineProperty(proto, 'canPlayType', {
    configurable: true,
    value: () => 'maybe'
  })
  Object.defineProperty(proto, 'load', {
    configurable: true,
    value: () => undefined
  })
  Object.defineProperty(proto, 'play', {
    configurable: true,
    value: async () => {
      await Promise.resolve()
    }
  })
  return () => {
    if (canPlayType != null)
      Object.defineProperty(proto, 'canPlayType', canPlayType)
    if (load != null) Object.defineProperty(proto, 'load', load)
    if (play != null) Object.defineProperty(proto, 'play', play)
  }
}
let restoreVideo: (() => void) | undefined

function team(
  id: string,
  name: string,
  patch: Partial<TeamSummary> = {}
): TeamSummary {
  return asTeamSummary({
    id,
    name,
    shortName: null,
    logoPath: null,
    logoUrl: null,
    record: null,
    kind: 'full',
    divisionCategory: 'inSeason',
    ...patch
  })
}

function division(
  id: string,
  name: string,
  patch: Partial<DivisionSummary> = {}
): DivisionSummary {
  return {
    id,
    leagueId: null,
    leaguePictureUrl: null,
    name,
    year: 2026,
    term: null,
    ageGroup: null,
    teams: 6,
    games: 30,
    videos: 12,
    logoUrl: null,
    ...patch
  }
}

function recentGame(patch: Partial<DivisionGame> = {}): DivisionGame {
  return asDivisionGame({
    id: 'gam_recent',
    homeTeamId: 'tem_sox',
    awayTeamId: 'tem_hawks',
    homeTeamName: 'Bay Stars',
    awayTeamName: 'Alta Hawks',
    homeTeamExternal: false,
    awayTeamExternal: false,
    divisionId: 'sea_spring',
    startAt: '2026-05-20T17:00:00.000Z',
    venue: 'Field 3',
    status: 'final',
    homeScore: 4,
    awayScore: 7,
    ingestStatus: 'done',
    videoCount: 2,
    durationSec: 5400,
    posterUrl: null,
    homeLogoUrl: null,
    awayLogoUrl: null,
    isLive: false,
    externalIds: [],
    exhibition: false,
    timezone: 'UTC',
    pendingApproval: false,
    pendingRequestId: null,
    ...patch
  })
}

function liveGame(
  videoId: string,
  gameId: string,
  away: string,
  home: string,
  patch: Partial<LiveNow> = {}
): LiveNow {
  return {
    videoId,
    gameId,
    title: `${away} @ ${home}`,
    awayTeamId: `tem_${away}`,
    homeTeamId: `tem_${home}`,
    awayTeamName: away,
    homeTeamName: home,
    startedAt: null,
    gameStartAt: '2026-05-20T17:00:00.000Z',
    angles: 1,
    ...patch
  }
}

function playback(videoId: string, url: string | null): Playback {
  return {
    videoId,
    storage: 'space',
    url,
    expiresAt: null,
    durationSec: null,
    unavailable: url == null
  }
}

function guarded(
  userId: number,
  shortName: string,
  avatarUrl: string | null = null
): UserMatch {
  return asUserMatch({
    userId: userIdOfGumbo(userId),
    gumboId: userId,
    externalIds: [],
    shortName,
    avatarUrl
  })
}

function league(id: string, name: string): PublicGroup {
  return asPublicGroup({
    id,
    kind: 'league',
    name,
    imageUrl: null,
    locality: null
  })
}

interface Setup {
  follows?: () => Promise<PublicGroup[]>
  /** The players this person guards; given, Home can open a player. */
  players?: () => Promise<UserMatch[]>
  /** Their own leagues, divisions and teams; given, Home can open a group. */
  groups?: () => Promise<PublicGroup[]>
  teams?: () => Promise<TeamSummary[]>
  divisions?: () => Promise<DivisionSummary[]>
  /** Home's three lists. When absent, they are built from teams, divisions, groups, and follows. */
  home?: () => Promise<{
    teams: unknown[]
    divisions: unknown[]
    leagues: unknown[]
  }>
  recent?: () => Promise<DivisionGame | null>
  live?: () => Promise<LiveNow[]>
  videos?: GameDetail['videos']
  playbackUrl?: (videoId: string) => string | null
  /** Each video's codec in its playback answer; none by default. */
  codecs?: (videoId: string) => string | null
  /** The person umpires for a league: Home offers Help Umpire. */
  onOpenUmpireSchedule?: () => void
  /**
   * A league's assessments and drafts, by league id, of which the list answers
   * those in the states asked for, as the server does.
   */
  assessments?: (leagueId: string) => Promise<unknown[]>
  drafts?: (leagueId: string) => Promise<unknown[]>
  /** Given, Home can open a started assessment and draft. */
  runs?: boolean
  /** Given, Home offers Practice Scoring. */
  handlePracticeScoring?: () => void
}

interface Calls {
  teams: TeamSummary[]
  divisions: DivisionSummary[]
  groups: Array<{ kind: string; id: string }>
  games: Array<{ gameId: string; title: string; options?: unknown }>
  players: unknown[][]
  guardedAsked: number
  playbacks: string[]
  details: string[]
  /** Each league's assessments, assessment and drafts asked for. */
  asked: string[]
  /** Each list asked for, with the states it asked for. */
  listed: string[]
  /** Each assessment and draft opened, with its league. */
  runs: string[][]
}

async function mount(setup: Setup = {}): Promise<Calls> {
  const calls: Calls = {
    teams: [],
    divisions: [],
    groups: [],
    games: [],
    players: [],
    guardedAsked: 0,
    playbacks: [],
    details: [],
    asked: [],
    listed: [],
    runs: []
  }
  const client = {
    assessments: {
      list: async (leagueId: string, filter: { state?: string[] } = {}) => {
        calls.asked.push('assessments ' + leagueId)
        calls.listed.push(listed('assessments', leagueId, filter.state))
        const list = await (setup.assessments ?? (async () => []))(leagueId)
        return { canAdmin: false, assessments: inStates(list, filter.state) }
      },
      detail: async (leagueId: string, id: string) => {
        calls.asked.push('assessment ' + leagueId + ' ' + id)
        throw new Error('Home reads no assessment')
      }
    },
    drafts: {
      list: async (leagueId: string, filter: { state?: string[] } = {}) => {
        calls.asked.push('drafts ' + leagueId)
        calls.listed.push(listed('drafts', leagueId, filter.state))
        const list = await (setup.drafts ?? (async () => []))(leagueId)
        return { canAdmin: false, drafts: inStates(list, filter.state) }
      }
    },
    guardedPlayers: async () => {
      calls.guardedAsked++
      return await (setup.players ?? (async () => []))()
    },
    ownGroups: setup.groups ?? (async () => []),
    follows: setup.follows ?? (async () => []),
    teams: setup.teams ?? (async () => []),
    divisions: setup.divisions ?? (async () => []),
    home:
      setup.home ??
      (async () => {
        const [loadedTeams, loadedDivisions, groups, follows] =
          await Promise.all([
            (setup.teams ?? (async () => []))(),
            (setup.divisions ?? (async () => []))(),
            setup.groups == null ? [] : setup.groups(),
            setup.follows == null ? [] : setup.follows()
          ])
        const member = <T extends { id: string }>(
          row: T
        ): T & { direct: true; source: 'member' } => ({
          ...row,
          direct: true,
          source: 'member'
        })
        const follow = (
          row: PublicGroup
        ): PublicGroup & { direct: true; source: 'follow' } => ({
          ...row,
          direct: true,
          source: 'follow'
        })
        const teamIds = new Set(loadedTeams.map(row => row.id))
        const divisionIds = new Set(loadedDivisions.map(row => row.id))
        const ownLeagues = groups.filter(group => group.kind === 'league')
        const leagueIds = new Set(ownLeagues.map(row => row.id))
        return {
          teams: [
            ...loadedTeams.map(member),
            ...follows
              .filter(group => group.kind === 'team' && !teamIds.has(group.id))
              .map(follow)
          ],
          divisions: [
            ...loadedDivisions.map(member),
            ...follows
              .filter(
                group => group.kind === 'division' && !divisionIds.has(group.id)
              )
              .map(follow)
          ],
          leagues: [
            ...ownLeagues.map(member),
            ...follows
              .filter(
                group => group.kind === 'league' && !leagueIds.has(group.id)
              )
              .map(follow)
          ]
        }
      }),
    cached: async () => undefined,
    recentGame: setup.recent ?? (async () => null),
    liveNow: setup.live ?? (async () => []),
    game: async (gameId: string) => {
      calls.details.push(gameId)
      return { id: gameId, videos: setup.videos ?? [] }
    },
    playback: async (videoId: string) => {
      calls.playbacks.push(videoId)
      return {
        ...playback(
          videoId,
          setup.playbackUrl == null
            ? `https://video.example/${videoId}.m3u8`
            : setup.playbackUrl(videoId)
        ),
        ...(setup.codecs == null ? {} : { codecs: setup.codecs(videoId) })
      }
    }
  } as unknown as TeamStationClient
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  homeShown = true
  later = 0
  const tree = (): React.ReactElement => (
    <SceneShownProvider value={homeShown}>
      <NoticesProvider notices={notices}>
        <ThemeProvider>
          <HomeScreen
            client={client}
            now={() => JUST_AFTER() + later}
            onCreateGroup={() => undefined}
            onOpenTeam={opened => calls.teams.push(opened)}
            onOpenDivision={opened => calls.divisions.push(opened)}
            onOpenGame={(gameId, title, options) =>
              calls.games.push({ gameId, title, options })
            }
            onOpenGroup={
              setup.groups == null
                ? undefined
                : ref => {
                    calls.groups.push(ref)
                  }
            }
            onOpenUmpireSchedule={
              setup.onOpenUmpireSchedule == null
                ? undefined
                : () => {
                    setup.onOpenUmpireSchedule?.()
                  }
            }
            onOpenPlayer={
              setup.players == null
                ? undefined
                : (...args) => {
                    calls.players.push(args)
                  }
            }
            onOpenAssessment={
              setup.runs === true
                ? (leagueId, id) => {
                    calls.runs.push(['assessment', leagueId, id])
                  }
                : undefined
            }
            onOpenDraft={
              setup.runs === true
                ? (leagueId, id) => {
                    calls.runs.push(['draft', leagueId, id])
                  }
                : undefined
            }
            onOpenPracticeScoring={setup.handlePracticeScoring}
          />
        </ThemeProvider>
      </NoticesProvider>
    </SceneShownProvider>
  )
  redraw = async () => {
    await act(async () => {
      root!.render(tree())
      await delay(10)
    })
  }
  await redraw()
  return calls
}
/** Whether the stack has Home on show, and Home drawn again for it. */
let homeShown = true
let redraw: () => Promise<void> = async () => undefined
/** How long after `JUST_AFTER` it is on Home's clock. */
let later = 0

/** Opens and leaves a draft's or an assessment's page, as Home sees it. */
async function visitRunPage(): Promise<void> {
  function Page(): null {
    useRunPage()
    return null
  }
  const host = document.createElement('div')
  const page = createRoot(host)
  await act(async () => {
    page.render(<Page />)
  })
  await act(async () => {
    page.unmount()
  })
}

function text(): string {
  return document.body.textContent ?? ''
}

function labelled(label: string): HTMLElement {
  const found = document.querySelector<HTMLElement>(`[aria-label="${label}"]`)
  expect(found, label).not.equals(null)
  return found!
}

/** A button by the words on it; an icon's name may sit in front of them. */
function button(words: string): HTMLElement {
  const found = [
    ...document.querySelectorAll<HTMLElement>('[role="button"]')
  ].filter(node => (node.textContent ?? '').endsWith(words))
  expect(found, words).has.lengthOf(1)
  return found[0]
}

function hasButton(words: string): boolean {
  return [...document.querySelectorAll<HTMLElement>('[role="button"]')].some(
    node => (node.textContent ?? '').endsWith(words)
  )
}

async function press(node: HTMLElement): Promise<void> {
  await act(async () => {
    node.click()
    await delay(10)
  })
}

function startedAt(iso: string): string {
  return new Date(iso)
    .toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
    .toLowerCase()
}

describe('the home screen', function () {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  afterEach(async function () {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    clock?.restore()
    clock = undefined
    restoreVideo?.()
    restoreVideo = undefined
  })

  it('says it is loading until the teams and divisions arrive', async function () {
    let finish: (teams: TeamSummary[]) => void = () => undefined
    await mount({
      teams: async () =>
        await new Promise<TeamSummary[]>(resolve => {
          finish = resolve
        })
    })
    expect(text()).equals('Loading…')
    const loading = [...document.querySelectorAll('[dir="auto"]')].find(
      node => node.textContent === 'Loading…'
    )!
    expect(copyOf(loading).leaving).equals(false)
    await act(async () => {
      finish([team('tem_hawks', 'Alta Hawks')])
      await delay(10)
    })
    // It gives way to the page in place.
    expect(copyOf(loading).leaving).equals(true)
    await act(async () => {
      await delay(300)
    })
    expect(text()).not.includes('Loading…')
    expect(text()).includes('Alta Hawks')
  })

  it('draws nothing from an answer that arrives after it has gone', async function () {
    let finish: (teams: TeamSummary[]) => void = () => undefined
    let finishLive: (live: LiveNow[]) => void = () => undefined
    let finishRecent: (game: DivisionGame | null) => void = () => undefined
    let askedRecent = false
    await mount({
      teams: async () =>
        await new Promise<TeamSummary[]>(resolve => {
          finish = resolve
        }),
      live: async () =>
        await new Promise<LiveNow[]>(resolve => {
          finishLive = resolve
        })
    })
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    await act(async () => {
      finish([team('tem_hawks', 'Alta Hawks')])
      finishLive([liveGame('vid_1', 'gam_1', 'Alta Hawks', 'Bay Stars')])
      await delay(10)
    })
    expect(text()).equals('')

    // Gone between the lists and the recent game: that is not asked for.
    await mount({
      recent: async () =>
        await new Promise<DivisionGame | null>(resolve => {
          askedRecent = true
          finishRecent = resolve
        })
    })
    expect(askedRecent).equals(true)
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    await act(async () => {
      finishRecent(recentGame())
      await delay(10)
    })
    expect(text()).equals('')
  })

  it('shows what went wrong when the lists cannot be had', async function () {
    await mount({
      home: async () => {
        throw new Error('The server answered 500')
      }
    })
    expect(text()).includes('The server answered 500')
    await pageFaded()
    expect(text()).not.includes('Loading…')
  })

  it('says it cannot load when the failure is not an Error', async function () {
    await mount({
      home: async () => {
        // eslint-disable-next-line @typescript-eslint/only-throw-error
        throw 'nope'
      }
    })
    expect(text()).includes('Cannot load')
  })

  it('offers creation actions and hides empty sections', async function () {
    await mount()
    for (const action of ['Create League', 'Create Division', 'Create Team'])
      expect(text()).includes(action)
    expect(text()).not.includes('YOUR TEAMS')
    expect(text()).not.includes('DIVISIONS')
    expect(text()).not.includes('LIVE NOW')
    expect(text()).not.includes('RECENT GAME')
  })

  it('keeps the creation hero its room above what follows, and ends a page with the cards', async function () {
    const cardsRow = (): HTMLElement | undefined =>
      [...document.querySelectorAll<HTMLElement>('div')].find(
        node =>
          getComputedStyle(node).flexWrap === 'wrap' &&
          (node.textContent ?? '').includes('Create League')
      )
    // All three kinds missing and nothing else: the hero is the page.
    await mount()
    expect(text()).not.includes('RECENT GAME')
    expect(getComputedStyle(cardsRow()!).marginBottom).equals('0px')
    await act(async () => {
      root?.unmount()
    })
    document.body.innerHTML = ''
    // The hero above a recent game keeps its room from it.
    await mount({ recent: async () => recentGame() })
    expect(text()).includes('RECENT GAME')
    expect(getComputedStyle(cardsRow()!).marginBottom).equals('20px')
    await act(async () => {
      root?.unmount()
    })
    document.body.innerHTML = ''
    // Two missing: the cards close the page, with nothing after them.
    await mount({
      groups: async () => [],
      teams: async () => [team('tem_rookies', 'Demo Rookies')]
    })
    expect(getComputedStyle(cardsRow()!).marginBottom).equals('0px')
  })

  it('ends with the Practice Scoring row, below leagues, creation cards or nothing at all, and opens it', async function () {
    let opened = 0
    const handlePracticeScoring = (): void => {
      opened++
    }
    const last = (): HTMLElement =>
      [...document.querySelectorAll<HTMLElement>('[role="button"]')].at(-1)!
    const remount = async (setup: Setup): Promise<void> => {
      await act(async () => {
        root?.unmount()
      })
      document.body.innerHTML = ''
      await mount({ ...setup, handlePracticeScoring })
    }
    /** The creation cards' own margin, which the column's gap adds to. */
    const cardsMargin = (): string =>
      getComputedStyle(
        [...document.querySelectorAll<HTMLElement>('div')].find(
          node =>
            getComputedStyle(node).flexWrap === 'wrap' &&
            (node.textContent ?? '').includes('Create ')
        )!
      ).marginBottom

    // With a league, a division and a team there is no card to create one.
    await remount({
      groups: async () => [league('lea_demo', 'Demo League')],
      divisions: async () => [division('div_demo', 'Demo Division')],
      teams: async () => [team('tem_rookies', 'Demo Rookies')]
    })
    expect(text()).includes('Demo League')
    expect(last().textContent).includes('Practice Scoring')
    expect(last().textContent).includes('Practice using the scoring interface')
    // On a phone the line under the name wraps, where a team's is cut short.
    const wraps = (words: string): boolean =>
      getComputedStyle(
        [...last().querySelectorAll<HTMLElement>('*')].find(
          node => node.childElementCount === 0 && node.textContent === words
        )!
      ).whiteSpace !== 'nowrap'
    expect(wraps('Practice Scoring')).equals(false)
    expect(wraps('Practice using the scoring interface')).equals(true)
    // It has no section header of its own, and its drawing no name.
    expect(text()).not.includes('PRACTICE')
    expect(last().querySelector('svg')?.getAttribute('aria-hidden')).equals(
      'true'
    )
    await press(last())
    expect(opened).equals(1)

    // Under the cards for the two kinds still missing.
    await remount({ teams: async () => [team('tem_rookies', 'Demo Rookies')] })
    expect(text()).includes('Create League')
    expect(last().textContent).includes('Practice Scoring')
    expect(cardsMargin()).equals('20px')

    // Under the hero, for somebody with no teams.
    await remount({})
    expect(text()).includes('Create Team')
    expect(last().textContent).includes('Practice Scoring')
    expect(cardsMargin()).equals('20px')
    await press(last())
    expect(opened).equals(2)
  })

  it('keeps Home Add and Create available through recent-game refresh failure and recovery', async function () {
    clock = liveClock()
    let failed = false
    await mount({
      recent: async () => {
        if (failed) throw new Error('Recent game unavailable')
        return recentGame()
      }
    })
    failed = true
    await clock.tick()
    expect(text()).includes('Recent game unavailable')
    for (const action of ['Create League', 'Create Division', 'Create Team'])
      expect(text()).includes(action)
    failed = false
    await clock.tick()
    expect(text()).not.includes('Recent game unavailable')
    expect(text()).includes('RECENT GAME')
    expect(text()).includes('Create Team')
  })

  it('does not clear a group-loading error when the recent-game refresh recovers', async function () {
    clock = liveClock()
    await mount({
      home: async () => {
        throw new Error('Teams unavailable')
      }
    })
    await clock.tick()
    expect(text()).includes('Teams unavailable')
    expect(text()).not.includes('Create Team')
  })

  it('lists teams above divisions, and opens whichever is tapped', async function () {
    const hawks = team('tem_hawks', 'Alta Hawks', {
      shortName: 'Hawks',
      record: { w: 12, l: 3, t: 0, divisionName: 'QPLL Spring 2026' }
    })
    const sox = team('tem_sox', 'Bay Stars', {
      shortName: 'Sox',
      record: { w: 5, l: 6, t: 1, divisionName: null }
    })
    const rays = team('tem_rays', 'Rays', { shortName: 'Rays' })
    const owls = team('tem_owls', 'Owls')
    const spring = division('sea_spring', 'QPLL Spring 2026', {
      term: 'Spring',
      season: { id: 'szn_spring', name: 'Spring 2026' }
    })
    const fall = division('sea_fall', 'Fall Ball 2025')
    const calls = await mount({
      teams: async () => [hawks, sox, rays, owls],
      divisions: async () => [spring, fall]
    })

    const page = text()
    expect(page).includes('YOUR TEAMS')
    expect(page).includes('DIVISIONS')
    labelled('Create Division')
    expect(page.indexOf('YOUR TEAMS')).lessThan(page.indexOf('DIVISIONS'))
    expect(page).not.includes('Nothing to watch yet')

    // A record reads with its division, or else the short name; a tie only
    // when there was one; and a team with neither has no second line.
    labelled('Alta Hawks, QPLL Spring 2026 · 12–3')
    labelled('Bay Stars, Sox · 5–6–1')
    labelled('Rays, Rays')
    labelled('Owls')
    // A division's second line is its season; no counts, no term.
    labelled('QPLL Spring 2026, Spring 2026')
    expect(page).not.includes('6 teams')

    await press(labelled('Bay Stars, Sox · 5–6–1'))
    expect(calls.teams.map(row => row.id)).deep.equals(['tem_sox'])
    await press(labelled('Fall Ball 2025'))
    expect(calls.divisions.map(row => row.id)).deep.equals(['sea_fall'])
  })

  it("names each division's season as its second line, in the server's order", async function () {
    const inSeason = { id: 'szn_spring', name: 'Spring 2027' }
    await mount({
      home: async () => ({
        teams: [],
        divisions: [
          {
            ...division('sea_b', 'B', {
              season: inSeason,
              term: 'Spring',
              leagueId: 'lea_a'
            }),
            direct: true,
            source: 'member'
          },
          {
            // Named as its season, which then adds nothing.
            ...division('sea_regular', 'Demo Regular', {
              season: { id: 'szn_regular', name: 'Demo Regular' },
              leagueId: 'lea_a'
            }),
            direct: true,
            source: 'member'
          },
          {
            ...asPublicGroup({
              id: 'sea_followed',
              kind: 'division',
              name: 'C',
              imageUrl: null,
              locality: null,
              startsOn: '2027-03-01',
              endsOn: '2027-05-31',
              season: inSeason
            }),
            direct: true,
            source: 'follow'
          },
          {
            ...asPublicGroup({
              id: 'sea_standalone',
              kind: 'division',
              name: 'Demo Standalone',
              imageUrl: null,
              locality: null,
              startsOn: '2027-03-01',
              endsOn: '2027-05-31',
              season: null
            }),
            direct: true,
            source: 'follow'
          },
          {
            // A member division with no league has no season.
            ...division('sea_alone', 'Alone'),
            direct: true,
            source: 'member'
          }
        ],
        leagues: []
      })
    })
    const order = ['B, Spring 2027', 'Demo Regular', 'C, Spring 2027']
    expect(
      order.map(label => labelled(label).getAttribute('aria-label'))
    ).deep.equals(order)
    const rows = [
      ...document.querySelectorAll<HTMLElement>('[role="button"][aria-label]')
    ].map(node => node.getAttribute('aria-label'))
    expect(
      rows.filter(label =>
        [...order, 'Demo Standalone', 'Alone'].includes(label!)
      )
    ).deep.equals([...order, 'Demo Standalone', 'Alone'])
    // A followed division keeps its badge and loses its dates; no term badge.
    expect(labelled('C, Spring 2027').textContent).includes('Following')
    expect(labelled('Demo Standalone').textContent).includes('Following')
    expect(text()).not.includes('Mar 1')
    // Its tile, its name and its season: the term badge is gone.
    expect(labelled('B, Spring 2027').textContent).equals(
      'BBSpring 2027chevron_right'
    )
  })

  it('plays the live card as the codec its playback answer names (U8b)', async function () {
    clock = liveClock()
    restoreVideo = playableVideo()
    const codecs = (videoId: string): string =>
      videoId === 'vid_a' ? 'avc1' : 'hvc1'
    const played = (): Array<Array<string | null | undefined>> =>
      [...document.querySelectorAll<HTMLElement>('[data-codecs]')].map(node => [
        node.querySelector('video')?.getAttribute('src'),
        node.getAttribute('data-codecs')
      ])
    await mount({
      live: async () => [liveGame('vid_a', 'gam_a', 'Alta Hawks', 'Bay Stars')],
      codecs
    })
    expect(played()).deep.equals([['https://video.example/vid_a.m3u8', 'avc1']])
  })

  it('plays the recent game’s card as the codec its playback answer names (U8b)', async function () {
    restoreVideo = playableVideo()
    const codecs = (videoId: string): string =>
      videoId === 'vid_a' ? 'avc1' : 'hvc1'
    const played = (): Array<Array<string | null | undefined>> =>
      [...document.querySelectorAll<HTMLElement>('[data-codecs]')].map(node => [
        node.querySelector('video')?.getAttribute('src'),
        node.getAttribute('data-codecs')
      ])
    await mount({
      teams: async () => [team('tem_hawks', 'Alta Hawks')],
      recent: async () =>
        recentGame({ posterUrl: 'https://video.example/poster.jpg' }),
      videos: [
        { id: 'vid_ready', status: 'ready' }
      ] as unknown as GameDetail['videos'],
      codecs
    })
    expect(played()).deep.equals([
      ['https://video.example/vid_ready.m3u8', 'hvc1']
    ])
  })

  it('plays the recent game in its card, and opens it to watch or to the box score', async function () {
    restoreVideo = playableVideo()
    const calls = await mount({
      teams: async () => [team('tem_hawks', 'Alta Hawks')],
      recent: async () =>
        recentGame({ posterUrl: 'https://video.example/poster.jpg' }),
      videos: [
        { id: 'vid_processing', status: 'processing' },
        { id: 'vid_ready', status: 'ready' }
      ] as unknown as GameDetail['videos']
    })
    expect(text()).includes('RECENT GAME')
    expect(text()).includes('Field 3')
    expect(text()).includes('Alta Hawks')
    expect(text()).includes('Bay Stars')
    expect(text()).includes('FINAL')
    expect(calls.details).deep.equals(['gam_recent'])
    expect(calls.playbacks).deep.equals(['vid_ready'])
    expect(document.querySelector('video')?.getAttribute('src')).equals(
      'https://video.example/vid_ready.m3u8'
    )

    await press(button('Watch'))
    await press(button('Box Score'))
    expect(calls.games).deep.equals([
      {
        gameId: 'gam_recent',
        title: 'Alta Hawks @ Bay Stars',
        options: { autoPlay: true }
      },
      {
        gameId: 'gam_recent',
        title: 'Alta Hawks @ Bay Stars',
        options: { tab: 'boxScore' }
      }
    ])
  })

  it('opens a recent event with no trailing space in its title', async () => {
    const calls = await mount({
      teams: async () => [team('tem_hawks', 'Alta Hawks')],
      recent: async () =>
        recentGame({
          eventKind: 'event',
          eventType: 'practice',
          title: null,
          videoCount: 0
        })
    })
    await press(button('Box Score'))
    expect(calls.games.at(-1)?.title).equals('Practice')
  })

  it('keeps the Home Add and Create preview source stable while refreshing LIVE metadata', async function () {
    clock = liveClock()
    restoreVideo = playableVideo()
    let recent = recentGame({ posterUrl: 'https://video.example/poster.jpg' })
    const setup: Setup = {
      teams: async () => [team('tem_hawks', 'Alta Hawks')],
      recent: async () => ({ ...recent }),
      videos: [{ id: 'vid_ready', status: 'ready' }] as GameDetail['videos'],
      playbackUrl: id => `https://video.example/${id}.m3u8?token=${Date.now()}`
    }
    const calls = await mount(setup)
    const source = document.querySelector('video')?.getAttribute('src')
    expect(source).includes('vid_ready')
    recent = { ...recent, isGameLive: true }
    await clock.tick()
    expect(text()).includes('LIVE')
    expect(calls.playbacks).deep.equals(['vid_ready'])
    expect(document.querySelector('video')?.getAttribute('src')).equals(source)

    setup.videos = [{ id: 'vid_next', status: 'ready' }] as GameDetail['videos']
    await clock.tick()
    expect(calls.playbacks).deep.equals(['vid_ready', 'vid_next'])
    expect(document.querySelector('video')?.getAttribute('src')).includes(
      'vid_next'
    )

    recent = { ...recent, id: 'gam_other' }
    await clock.tick()
    expect(calls.playbacks).deep.equals(['vid_ready', 'vid_next', 'vid_next'])
    setup.videos = []
    await clock.tick()
    expect(document.querySelector('video')).equals(null)
    setup.videos = [
      { id: 'vid_again', status: 'ready' }
    ] as GameDetail['videos']
    await clock.tick()
    expect(document.querySelector('video')?.getAttribute('src')).includes(
      'vid_again'
    )
    recent = { ...recent, videoCount: 0 }
    await clock.tick()
    expect(document.querySelector('video')).equals(null)
  })

  it('offers only the box score for a recent game nobody filmed', async function () {
    const calls = await mount({
      recent: async () => recentGame({ videoCount: 0, venue: null })
    })
    expect(text()).includes('RECENT GAME')
    expect(text()).not.includes('Field 3')
    expect(hasButton('Watch')).equals(false)
    expect(hasButton('Box Score')).equals(true)
    // Nothing to play, so nothing is asked about its video.
    expect(calls.details).deep.equals([])
    expect(document.querySelector('video')).equals(null)
  })

  it('leaves the recent card still when its video cannot be played', async function () {
    const nothingPlayable = await mount({
      recent: async () => recentGame(),
      videos: [
        { id: 'vid_failed', status: 'failed' }
      ] as unknown as GameDetail['videos']
    })
    expect(nothingPlayable.details).deep.equals(['gam_recent'])
    expect(nothingPlayable.playbacks).deep.equals([])
    expect(document.querySelector('video')).equals(null)
    await act(async () => {
      root?.unmount()
    })

    const noFiles = await mount({
      recent: async () => recentGame(),
      videos: [
        { id: 'vid_live', status: 'live' }
      ] as unknown as GameDetail['videos'],
      playbackUrl: () => null
    })
    expect(noFiles.playbacks).deep.equals(['vid_live'])
    expect(document.querySelector('video')).equals(null)
    expect(text()).includes('RECENT GAME')
  })

  it('leads with a game being played now, and lists any other below it', async function () {
    clock = liveClock()
    restoreVideo = playableVideo()
    const started = '2026-05-20T17:18:00.000Z'
    let live = [
      liveGame('vid_a', 'gam_a', 'Alta Hawks', 'Bay Stars', {
        startedAt: started,
        angles: 3
      }),
      liveGame('vid_b', 'gam_b', 'Rays', 'Owls', {
        startedAt: started,
        angles: 2
      }),
      liveGame('vid_c', 'gam_c', 'Cubs', 'Reds')
    ]
    const calls = await mount({ live: async () => live })

    expect(text()).includes('LIVE NOW')
    labelled('Live now')
    expect(text()).includes(
      `Alta Hawks at Bay Stars · started ${startedAt(started)} · 3 cameras`
    )
    expect(calls.playbacks).deep.equals(['vid_a'])
    expect(document.querySelector('video')?.getAttribute('src')).equals(
      'https://video.example/vid_a.m3u8'
    )
    const second = labelled(
      `Rays @ Owls, started ${startedAt(started)} · 2 cameras`
    )
    expect(second.textContent).includes('live')
    // Nothing more to say about the third than its teams.
    const third = [
      ...document.querySelectorAll<HTMLElement>('[role="button"]')
    ].find(node => (node.getAttribute('aria-label') ?? '').startsWith('Cubs'))
    expect(third?.textContent).includes('Cubs @ Reds')

    await press(button('Watch live'))
    await press(second)
    await press(third!)
    expect(calls.games).deep.equals([
      {
        gameId: 'gam_a',
        title: 'Alta Hawks @ Bay Stars',
        options: { autoPlay: true }
      },
      { gameId: 'gam_b', title: 'Rays @ Owls', options: { autoPlay: true } },
      { gameId: 'gam_c', title: 'Cubs @ Reds', options: { autoPlay: true } }
    ])

    // Live listings and recent-game metadata each read again on the home
    // scope's notices. The same game still playing keeps the address it has.
    await clock.tick()
    expect(calls.playbacks).deep.equals(['vid_a'])

    // A different game in the lead is asked for afresh.
    live = [liveGame('vid_b', 'gam_b', 'Rays', 'Owls')]
    await clock.tick()
    expect(calls.playbacks).deep.equals(['vid_a', 'vid_b'])
    expect(text()).includes('Rays at Owls')
    expect(text()).not.includes(' · started')

    // And when it ends, the block goes.
    live = []
    await clock.tick()
    expect(text()).not.includes('LIVE NOW')
    expect(hasButton('Watch live')).equals(false)
  })

  it('plays the game being played now from its newest footage less the live delay', async function () {
    clock = liveClock()
    restoreVideo = playableVideo()
    await mount({
      live: async () => [liveGame('vid_a', 'gam_a', 'Alta Hawks', 'Bay Stars')]
    })
    expect(await playedFromStart(document.querySelector('video')!)).deep.equals(
      [600 - LIVE_DELAY_SEC]
    )
  })

  it('stops its live preview and its look at what is live while a screen covers it', async function () {
    clock = liveClock()
    restoreVideo = playableVideo()
    let looks = 0
    await mount({
      live: async () => {
        looks++
        return [liveGame('vid_a', 'gam_a', 'Alta Hawks', 'Bay Stars')]
      }
    })
    expect(document.querySelector('video')?.getAttribute('src')).equals(
      'https://video.example/vid_a.m3u8'
    )
    expect(looks).equals(1)
    // The live game its hero opened is pushed over it.
    homeShown = false
    await redraw()
    expect(document.querySelector('video')).equals(null)
    // A notice while covered reads nothing: neither its look at what is
    // live nor the recent card, which stands down as every covered screen's
    // does.
    await clock.tick()
    expect(looks).equals(1)
    // Back: playing and looking again.
    homeShown = true
    await redraw()
    expect(document.querySelector('video')?.getAttribute('src')).equals(
      'https://video.example/vid_a.m3u8'
    )
    expect(looks).equals(2)
  })

  it('stops the recent game’s preview while a screen covers it', async function () {
    restoreVideo = playableVideo()
    await mount({
      teams: async () => [team('tem_hawks', 'Alta Hawks')],
      recent: async () =>
        recentGame({ posterUrl: 'https://video.example/poster.jpg' }),
      videos: [
        { id: 'vid_ready', status: 'ready' }
      ] as unknown as GameDetail['videos']
    })
    expect(document.querySelector('video')?.getAttribute('src')).equals(
      'https://video.example/vid_ready.m3u8'
    )
    // The game it opened is pushed over it: not pulled twice.
    homeShown = false
    await redraw()
    expect(document.querySelector('video')).equals(null)
    homeShown = true
    await redraw()
    expect(document.querySelector('video')?.getAttribute('src')).equals(
      'https://video.example/vid_ready.m3u8'
    )
  })

  it('keeps the live card’s player through the screen’s own refreshes', async function () {
    clock = liveClock()
    restoreVideo = playableVideo()
    let loads = 0
    const proto = window.HTMLMediaElement.prototype
    const load = Object.getOwnPropertyDescriptor(proto, 'load')!
    Object.defineProperty(proto, 'load', {
      configurable: true,
      value: () => {
        loads += 1
      }
    })
    try {
      await mount({
        live: async () => [
          liveGame('vid_a', 'gam_a', 'Alta Hawks', 'Bay Stars')
        ]
      })
      const video = document.querySelector('video')!
      const before = loads
      // Each look renders the screen again; the same game goes on playing.
      await clock.tick()
      await clock.tick()
      expect(document.querySelector('video')).equals(video)
      expect(video.getAttribute('src')).equals(
        'https://video.example/vid_a.m3u8'
      )
      expect(loads, 'never torn down and loaded again').equals(before)
    } finally {
      Object.defineProperty(proto, 'load', load)
    }
  })

  it('plays the recent game’s card from its newest footage while its video is streaming', async function () {
    restoreVideo = playableVideo()
    await mount({
      teams: async () => [team('tem_hawks', 'Alta Hawks')],
      recent: async () =>
        recentGame({ posterUrl: 'https://video.example/poster.jpg' }),
      videos: [
        { id: 'vid_live', status: 'live' }
      ] as unknown as GameDetail['videos']
    })
    expect(await playedFromStart(document.querySelector('video')!)).deep.equals(
      [600 - LIVE_DELAY_SEC]
    )
  })

  it('leaves the recent game’s recording where it opens', async function () {
    restoreVideo = playableVideo()
    await mount({
      teams: async () => [team('tem_hawks', 'Alta Hawks')],
      recent: async () =>
        recentGame({ posterUrl: 'https://video.example/poster.jpg' }),
      videos: [
        { id: 'vid_ready', status: 'ready' }
      ] as unknown as GameDetail['videos']
    })
    expect(await playedFromStart(document.querySelector('video')!)).deep.equals(
      []
    )
  })

  it('keeps asking about a live game whose address is not ready yet', async function () {
    clock = liveClock()
    let url: string | null = null
    const calls = await mount({
      live: async () => [liveGame('vid_a', 'gam_a', 'Alta Hawks', 'Bay Stars')],
      playbackUrl: () => url
    })
    expect(text()).includes('LIVE NOW')
    expect(calls.playbacks).deep.equals(['vid_a'])
    expect(document.querySelector('video')).equals(null)

    url = 'https://video.example/vid_a.m3u8'
    await clock.tick()
    expect(calls.playbacks).deep.equals(['vid_a', 'vid_a'])
    expect(document.querySelector('video')).not.equals(null)
  })

  it('treats a failed look at what is live as nothing being live', async function () {
    clock = liveClock()
    await mount({
      teams: async () => [team('tem_hawks', 'Alta Hawks')],
      live: async () => {
        throw new Error('offline')
      }
    })
    expect(text()).not.includes('LIVE NOW')
    expect(text()).not.includes('offline')
    await clock.tick()
    expect(text()).includes('Alta Hawks')
  })
})

/** What each large card says under its title. */
const CARD_WORDS = {
  'Create League': 'Create an organization that runs multiple divisions',
  'Create Division': 'Create a division or tournament with a game schedule',
  'Create Team': 'A team is a collection of coaches, staff, and players'
}

/**
 * The large card to create `title`: the one control with that name, with its
 * description in it, so never a small button beside it.
 */
function largeCard(title: keyof typeof CARD_WORDS): HTMLElement {
  const found = [
    ...document.querySelectorAll<HTMLElement>('[role="button"]')
  ].filter(
    node =>
      node.getAttribute('aria-label') === title ||
      (node.textContent ?? '').startsWith(title)
  )
  expect(found, title).has.lengthOf(1)
  expect(found[0].textContent).includes(CARD_WORDS[title])
  return found[0]
}

describe('the home screen’s players', function () {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  afterEach(async function () {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
  })

  it('lists Your Players above Your teams, and opens a player with no team', async function () {
    const calls = await mount({
      players: async () => [
        guarded(7, 'Jordan P', 'https://img.example/jordan.jpg'),
        guarded(8, 'Alfonso S')
      ],
      teams: async () => [team('tem_hawks', 'Alta Hawks')]
    })
    const page = text()
    expect(page).includes('YOUR PLAYERS')
    expect(page.indexOf('YOUR PLAYERS')).lessThan(page.indexOf('YOUR TEAMS'))
    expect(page.indexOf('Alfonso S')).lessThan(page.indexOf('Alta Hawks'))
    // In the order the server sorted them, the picture where there is one.
    expect(page.indexOf('Jordan P')).lessThan(page.indexOf('Alfonso S'))
    expect(
      document.querySelector('img[src="https://img.example/jordan.jpg"]')
    ).not.equals(null)
    labelled('Alfonso S')

    await press(labelled('Jordan P'))
    await press(labelled('Alfonso S'))
    // A name and nothing else: no team, so the page opens on the career.
    expect(calls.players).deep.equals([
      [userIdOfGumbo(7), 'Jordan P'],
      [userIdOfGumbo(8), 'Alfonso S']
    ])
    expect(calls.teams).deep.equals([])
  })

  it('offers Help Umpire between Your Players and Your teams, mask first', async function () {
    let opened = 0
    await mount({
      players: async () => [guarded(7, 'Jordan P')],
      teams: async () => [team('tem_hawks', 'Alta Hawks')],
      onOpenUmpireSchedule: () => {
        opened++
      }
    })
    const page = text()
    expect(page.indexOf('YOUR PLAYERS')).lessThan(page.indexOf('HELP UMPIRE'))
    expect(page.indexOf('HELP UMPIRE')).lessThan(page.indexOf('YOUR TEAMS'))
    const row = labelled('Umpire Schedule')
    expect(row.textContent).contains('Umpire Schedule')
    // The mask is drawn ahead of the words.
    expect(row.querySelector('svg')).not.equals(null)
    await press(row)
    expect(opened).equals(1)
  })

  it('offers Help Umpire with neither players nor teams, and nothing without a league', async function () {
    await mount({ onOpenUmpireSchedule: () => undefined })
    expect(text()).includes('HELP UMPIRE')
    labelled('Umpire Schedule')
    await act(async () => {
      root?.unmount()
    })
    await mount({ teams: async () => [team('tem_hawks', 'Alta Hawks')] })
    expect(text()).not.includes('HELP UMPIRE')
    expect(document.querySelector('[aria-label="Umpire Schedule"]')).equals(
      null
    )
  })

  it('hides Your Players when there are none, or they cannot be read', async function () {
    const none = await mount({
      players: async () => [],
      teams: async () => [team('tem_hawks', 'Alta Hawks')]
    })
    expect(none.guardedAsked).equals(1)
    expect(text()).includes('YOUR TEAMS')
    expect(text()).not.includes('YOUR PLAYERS')
    await act(async () => {
      root?.unmount()
    })

    await mount({
      players: async () => {
        throw new Error('offline')
      },
      teams: async () => [team('tem_hawks', 'Alta Hawks')]
    })
    expect(text()).includes('Alta Hawks')
    expect(text()).not.includes('YOUR PLAYERS')
    expect(text()).not.includes('offline')
    await act(async () => {
      root?.unmount()
    })

    // A Home that cannot open a player does not ask for them.
    const unasked = await mount({
      teams: async () => [team('tem_hawks', 'Alta Hawks')]
    })
    expect(unasked.guardedAsked).equals(0)
  })

  it('reads nothing again when the shell hands over a new way to open a player', async function () {
    const asked = { home: 0, guarded: 0, recent: 0 }
    const opened: string[] = []
    const client = {
      guardedPlayers: async () => {
        asked.guarded++
        return [guarded(7, 'Jordan P')]
      },
      home: async () => {
        asked.home++
        return {
          teams: [team('tem_hawks', 'Alta Hawks')],
          divisions: [],
          leagues: []
        }
      },
      recentGame: async () => {
        asked.recent++
        return null
      },
      liveNow: async () => [],
      cached: async () => undefined
    } as unknown as TeamStationClient
    const home = (which: string): React.ReactElement => (
      <ThemeProvider>
        <HomeScreen
          client={client}
          now={JUST_AFTER}
          onCreateGroup={() => undefined}
          onOpenTeam={() => undefined}
          onOpenDivision={() => undefined}
          onOpenGame={() => undefined}
          onOpenPlayer={() => {
            opened.push(which)
          }}
        />
      </ThemeProvider>
    )
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(home('first'))
      await delay(10)
    })
    for (const which of ['second', 'third'])
      await act(async () => {
        root!.render(home(which))
        await delay(10)
      })
    expect(asked).deep.equals({ home: 1, guarded: 1, recent: 1 })
    // The newest one is the one a tap uses.
    await press(labelled('Jordan P'))
    expect(opened).deep.equals(['third'])
  })
})

/** A league with a picture, so its emblem can be found in a row. */
function pictured(id: string, name: string): PublicGroup {
  return asPublicGroup({
    id,
    kind: 'league',
    name,
    imageUrl: `https://img.example/${id}.png`,
    locality: null
  })
}

/** A list request as `calls.listed` records it. */
function listed(
  kind: string,
  leagueId: string,
  state: string[] | undefined
): string {
  return `${kind} ${leagueId} ${state == null ? '(all)' : state.join('&')}`
}

/** The rows in one of `state`, or all of them with none asked for. */
function inStates(rows: unknown[], state: string[] | undefined): unknown[] {
  return state == null
    ? rows
    : rows.filter(row => state.includes((row as { state: string }).state))
}

/**
 * An assessment as a league's list carries it, in `state`; `assigned` when
 * this person is one of its assessors and may rate.
 */
function assessmentRow(
  leagueId: string,
  id: string,
  name: string,
  state: 'setup' | 'open' | 'closed',
  assigned = false
): unknown {
  return {
    assigned,
    id,
    leagueId,
    season: { id: 'szn_spring', name: 'Spring 2026' },
    name,
    state,
    version: 1,
    createdAt: '2026-05-01T00:00:00.000Z',
    closedAt: null,
    closedBy: null,
    playerCount: 12,
    assessorCount: 2
  }
}

/** A draft as a league's list carries it, in `state`. */
function draftRow(
  leagueId: string,
  id: string,
  name: string,
  state: 'setup' | 'live' | 'paused' | 'finished' | 'published'
): unknown {
  return {
    id,
    leagueId,
    name,
    season: { id: 'szn_spring', name: 'Spring 2026' },
    state,
    version: 1,
    pickOrder: 'snake'
  }
}

/** The rows of the Assessments and Drafts section, by their labels. */
function runRows(): string[] {
  return [...document.querySelectorAll<HTMLElement>('[role="button"]')]
    .map(node => node.getAttribute('aria-label') ?? '')
    .filter(label => label.startsWith('Run '))
}

describe('the home screen’s assessments and drafts', function () {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  afterEach(async function () {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    document.body.replaceChildren()
  })

  it('lists them between Your Players and Help Umpire, under the league’s emblem, and opens each', async function () {
    const calls = await mount({
      runs: true,
      players: async () => [guarded(7, 'Jordan P')],
      groups: async () => [pictured('lea_alta', 'Alta League')],
      onOpenUmpireSchedule: () => undefined,
      // Only Saturday's assessors include this person.
      assessments: async leagueId => [
        assessmentRow(leagueId, 'sat', 'Saturday tryouts', 'open', true),
        assessmentRow(leagueId, 'sun', 'Sunday tryouts', 'open'),
        assessmentRow(leagueId, 'mon', 'Monday tryouts', 'setup', true),
        assessmentRow(leagueId, 'old', 'Old tryouts', 'closed', true)
      ],
      drafts: async leagueId => [
        draftRow(leagueId, 'd_live', 'Spring draft', 'live'),
        draftRow(leagueId, 'd_paused', 'Fall draft', 'paused'),
        draftRow(leagueId, 'd_setup', 'Setup draft', 'setup'),
        draftRow(leagueId, 'd_done', 'Finished draft', 'finished'),
        draftRow(leagueId, 'd_out', 'Published draft', 'published')
      ]
    })
    await act(async () => {
      await delay(20)
    })
    const page = text()
    expect(page.indexOf('YOUR PLAYERS')).lessThan(
      page.indexOf('ASSESSMENTS AND DRAFTS')
    )
    expect(page.indexOf('ASSESSMENTS AND DRAFTS')).lessThan(
      page.indexOf('HELP UMPIRE')
    )
    // An assigned open assessment, and the live and the paused draft.
    expect(runRows()).deep.equals([
      'Run Assessment, Saturday tryouts · Spring 2026',
      'Run Draft, Spring draft · Spring 2026',
      'Run Draft, Fall draft · Spring 2026'
    ])
    // Two list requests for the league, each asking only for what Home
    // shows, and no assessment read for whether this person rates.
    expect(calls.listed).members([
      'assessments lea_alta open',
      'drafts lea_alta live&paused'
    ])
    expect(calls.listed).has.lengthOf(2)
    expect(calls.asked.filter(call => call.startsWith('assessment '))).deep.eq(
      []
    )
    for (const label of runRows())
      expect(
        labelled(label).querySelector(
          'img[src="https://img.example/lea_alta.png"]'
        ),
        label
      ).not.equals(null)
    await press(labelled('Run Assessment, Saturday tryouts · Spring 2026'))
    await press(labelled('Run Draft, Fall draft · Spring 2026'))
    expect(calls.runs).deep.equals([
      ['assessment', 'lea_alta', 'sat'],
      ['draft', 'lea_alta', 'd_paused']
    ])
  })

  it('keeps the other leagues’ rows when one league cannot be read', async function () {
    const calls = await mount({
      runs: true,
      groups: async () => [
        pictured('lea_alta', 'Alta League'),
        pictured('lea_bay', 'Bay League')
      ],
      assessments: async leagueId => {
        if (leagueId === 'lea_alta') throw new Error('No league')
        return [assessmentRow(leagueId, 'sat', 'Bay tryouts', 'open', true)]
      },
      drafts: async leagueId => {
        if (leagueId === 'lea_alta') throw new Error('No league')
        return [draftRow(leagueId, 'd_bay', 'Bay draft', 'live')]
      }
    })
    await act(async () => {
      await delay(20)
    })
    expect(calls.asked).includes('assessments lea_alta')
    expect(calls.asked).includes('drafts lea_alta')
    expect(runRows()).deep.equals([
      'Run Assessment, Bay tryouts · Spring 2026',
      'Run Draft, Bay draft · Spring 2026'
    ])
    expect(text()).not.includes('No league')
  })

  it('has no section and asks nothing when Home cannot open them, or there are none', async function () {
    const lists = {
      groups: async () => [pictured('lea_alta', 'Alta League')],
      assessments: async (leagueId: string) => [
        assessmentRow(leagueId, 'sat', 'Saturday tryouts', 'open', true)
      ],
      drafts: async (leagueId: string) => [
        draftRow(leagueId, 'd_live', 'Spring draft', 'live')
      ]
    }
    const unable = await mount(lists)
    await act(async () => {
      await delay(20)
    })
    expect(text()).includes('Alta League')
    expect(text()).not.includes('ASSESSMENTS AND DRAFTS')
    expect(unable.asked).deep.equals([])
    await act(async () => {
      root?.unmount()
    })

    // Nothing started that this person takes part in: no section either.
    const none = await mount({
      ...lists,
      runs: true,
      assessments: async (leagueId: string) => [
        assessmentRow(leagueId, 'sat', 'Saturday tryouts', 'open')
      ],
      drafts: async (leagueId: string) => [
        draftRow(leagueId, 'd_setup', 'Spring draft', 'setup')
      ]
    })
    await act(async () => {
      await delay(20)
    })
    expect(none.asked).includes('drafts lea_alta')
    expect(text()).not.includes('ASSESSMENTS AND DRAFTS')
    expect(runRows()).deep.equals([])
  })

  it('reads them again on the return from a draft, dropping one that finished and showing one that started', async function () {
    let drafts = [draftRow('lea_alta', 'd_live', 'Spring draft', 'live')]
    const calls = await mount({
      groups: async () => [pictured('lea_alta', 'Alta League')],
      assessments: async () => [],
      drafts: async () => drafts,
      runs: true
    })
    await act(async () => {
      await delay(20)
    })
    expect(runRows()).deep.equals(['Run Draft, Spring draft · Spring 2026'])
    const asked = calls.asked.length
    // The draft opens over Home, finishes there, and another one starts.
    homeShown = false
    await redraw()
    drafts = [
      draftRow('lea_alta', 'd_live', 'Spring draft', 'finished'),
      draftRow('lea_alta', 'd_next', 'Autumn draft', 'live')
    ]
    await visitRunPage()
    expect(calls.asked, 'covered, Home asks nothing').length(asked)
    homeShown = true
    await redraw()
    await act(async () => {
      await delay(EXIT_MS + 100)
    })
    expect(runRows()).deep.equals(['Run Draft, Autumn draft · Spring 2026'])
    // Once a return: the league's two lists.
    expect(calls.asked).length(asked + 2)
  })

  it('asks for nothing on Back from any other page, until the last read is a minute old, and again after one that failed', async function () {
    let down = false
    const calls = await mount({
      groups: async () => [pictured('lea_alta', 'Alta League')],
      assessments: async () => [],
      drafts: async () => {
        if (down) throw new Error('No signal')
        return [draftRow('lea_alta', 'd_live', 'Spring draft', 'live')]
      },
      runs: true
    })
    const back = async (): Promise<number> => {
      const asked = calls.listed.length
      homeShown = false
      await redraw()
      homeShown = true
      await redraw()
      await act(async () => {
        await delay(20)
      })
      return calls.listed.length - asked
    }
    await act(async () => {
      await delay(20)
    })
    expect(calls.listed).length(2)
    expect([await back(), await back()]).deep.equals([0, 0])
    expect(runRows()).deep.equals(['Run Draft, Spring draft · Spring 2026'])
    later = RUNS_FRESH_MS - 1
    expect(await back()).equals(0)
    later = RUNS_FRESH_MS
    expect(await back(), 'the league’s two lists').equals(2)
    expect(await back()).equals(0)
    await visitRunPage()
    down = true
    expect(await back()).equals(2)
    down = false
    expect(await back(), 'the last read failed').equals(2)
    expect(await back()).equals(0)
  })

  it('reads at most four leagues at a time, two list requests each', async function () {
    const leagues = Array.from({ length: 12 }, (_, i) =>
      pictured(`lea_${String(i).padStart(2, '0')}`, `League ${i}`)
    )
    // Each list answers only when let go, so the requests pile up as they
    // would on a slow network.
    const held: Array<() => void> = []
    const inFlight = new Map<string, number>()
    let most = 0
    const hold = async <T,>(leagueId: string, rows: T): Promise<T> => {
      inFlight.set(leagueId, (inFlight.get(leagueId) ?? 0) + 1)
      most = Math.max(most, inFlight.size)
      await new Promise<void>(resolve => held.push(resolve))
      const left = (inFlight.get(leagueId) ?? 1) - 1
      if (left === 0) inFlight.delete(leagueId)
      else inFlight.set(leagueId, left)
      return rows
    }
    const calls = await mount({
      runs: true,
      groups: async () => leagues,
      assessments: async leagueId =>
        await hold(leagueId, [
          assessmentRow(leagueId, 'a_' + leagueId, 'Tryouts', 'open', true)
        ]),
      drafts: async leagueId =>
        await hold(leagueId, [
          draftRow(leagueId, 'd_' + leagueId, 'Draft', 'live')
        ])
    })
    for (let round = 0; round < 12 && calls.listed.length < 24; round++) {
      await act(async () => {
        await delay(5)
      })
      expect(inFlight.size).at.most(4)
      await act(async () => {
        for (const release of held.splice(0)) release()
        await delay(5)
      })
    }
    await act(async () => {
      for (const release of held.splice(0)) release()
      await delay(20)
    })
    expect(most).eq(4)
    expect(calls.listed).has.lengthOf(24)
    for (const league of leagues) {
      expect(calls.listed).includes(`assessments ${league.id} open`)
      expect(calls.listed).includes(`drafts ${league.id} live&paused`)
    }
    expect(calls.asked.filter(call => call.startsWith('assessment '))).deep.eq(
      []
    )
    expect(runRows()).has.lengthOf(24)
  })

  it('asks for nothing with no signal', async function () {
    const phone = await storedHomePhone({
      teams: [],
      divisions: [],
      leagues: [
        {
          ...pictured('lea_alta', 'Alta League'),
          direct: true,
          source: 'member'
        }
      ]
    })
    const asked: string[] = []
    Object.assign(phone.client.assessments, {
      list: async (leagueId: string) => {
        asked.push('assessments ' + leagueId)
        throw new TypeError('Load failed')
      }
    })
    Object.assign(phone.client.drafts, {
      list: async (leagueId: string) => {
        asked.push('drafts ' + leagueId)
        throw new TypeError('Load failed')
      }
    })
    try {
      const host = document.body.appendChild(document.createElement('div'))
      root = createRoot(host)
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <HomeScreen
              client={phone.client}
              now={JUST_AFTER}
              onOpenTeam={() => undefined}
              onOpenDivision={() => undefined}
              onOpenGame={() => undefined}
              onOpenAssessment={() => undefined}
              onOpenDraft={() => undefined}
            />
          </ThemeProvider>
        )
      })
      await act(async () => {
        await delay(30)
      })
      expect(phone.client.offline).equals(true)
      expect(text()).includes('Alta League')
      expect(asked).deep.equals([])
      expect(text()).not.includes('ASSESSMENTS AND DRAFTS')
    } finally {
      await phone.done()
    }
  })
})

/** Every mounted instance of `type`, with its props and key. */
function mountedOf(
  type: unknown
): Array<{ key: string | null; props: Record<string, any> }> {
  let fiber: any
  for (const host of document.body.querySelectorAll('*')) {
    const at = Object.keys(host).find(k => k.startsWith('__reactContainer'))
    if (at == null) continue
    fiber = (host as unknown as Record<string, any>)[at].stateNode.current
    break
  }
  if (fiber == null) return []
  const found: Array<{ key: string | null; props: Record<string, any> }> = []
  const walk = (node: any): void => {
    for (let child = node; child != null; child = child.sibling) {
      if (child.type === type)
        found.push({ key: child.key, props: child.memoizedProps })
      if (child.child != null) walk(child.child)
    }
  }
  walk(fiber.child)
  return found
}

/** The bottom margin of the row of create cards. */
function cardsMargin(): string {
  let node: HTMLElement | null = largeCard('Create League')
  while (node != null && getComputedStyle(node).flexWrap !== 'wrap')
    node = node.parentElement
  return getComputedStyle(node!).marginBottom
}

describe('the home screen’s assessments and drafts, as they come and go (M5)', function () {
  confirmedChatAgeHooks()
  afterEach(async function () {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    document.body.replaceChildren()
  })

  it('grows the section open in the column’s gap and keys its rows by run', async function () {
    await mount({
      runs: true,
      groups: async () => [pictured('lea_alta', 'Alta League')],
      assessments: async leagueId => [
        assessmentRow(leagueId, 'sat', 'Saturday tryouts', 'open', true)
      ],
      drafts: async leagueId => [
        draftRow(leagueId, 'd_live', 'Spring draft', 'live')
      ]
    })
    await act(async () => {
      await delay(20)
    })
    const section = mountedOf(Reveal).find(
      one => one.props.testID === 'home-runs'
    )!
    expect(section.props.shown).equals(true)
    expect(section.props.gapBefore).equals(columnSpace(getTheme()))
    // Each row in a Reveal of its own, which its run keeps.
    expect(
      mountedOf(Reveal)
        // ListCard's `Children.toArray` prefixes a key and escapes its colon.
        .map(one => (one.key ?? '').replace('=2', ':'))
        .flatMap(key => /(assessment|draft):.+$/.exec(key)?.[0] ?? [])
    ).deep.equals(['assessment:sat', 'draft:d_live'])
  })

  it('counts the shut section as nothing after the hero', async function () {
    const setup = {
      groups: async () => [],
      recent: async () => null
    }
    await mount(setup)
    const without = cardsMargin()
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    document.body.replaceChildren()
    await mount({ ...setup, runs: true })
    await act(async () => {
      await delay(20)
    })
    const section = mountedOf(Reveal).find(
      one => one.props.testID === 'home-runs'
    )!
    expect(section.props.shown).equals(false)
    expect(text()).not.includes('ASSESSMENTS AND DRAFTS')
    expect(cardsMargin()).equals(without)
    expect(without).equals('0px')
  })
})

describe('the home screen’s create cards', function () {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  afterEach(async function () {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
  })

  it('leads with all three large cards when there is nothing at all', async function () {
    await mount({
      groups: async () => [],
      recent: async () => recentGame({ videoCount: 0 })
    })
    const page = text()
    for (const title of [
      'Create League',
      'Create Division',
      'Create Team'
    ] as const)
      expect(page.indexOf(CARD_WORDS[title])).lessThan(
        page.indexOf('RECENT GAME')
      )
    largeCard('Create League')
    largeCard('Create Division')
    largeCard('Create Team')
  })

  it('shows two missing kinds as large cards at the bottom', async function () {
    await mount({
      players: async () => [guarded(7, 'Jordan P')],
      groups: async () => [],
      teams: async () => [team('tem_rookies', 'Demo Rookies')]
    })
    await pageFaded()
    const page = text()
    largeCard('Create League')
    largeCard('Create Division')
    // The kind there is keeps its own Create beside its title.
    expect(labelled('Create Team').textContent).equals('Create Team')
    expect(page.indexOf('YOUR PLAYERS')).lessThan(page.indexOf('YOUR TEAMS'))
    expect(page.indexOf('Demo Rookies')).lessThan(
      page.indexOf(CARD_WORDS['Create League'])
    )
    expect(page.indexOf(CARD_WORDS['Create League'])).lessThan(
      page.indexOf(CARD_WORDS['Create Division'])
    )
    expect(
      page
        .trim()
        .endsWith(
          'Spring 2027, Fall 2026, or 2026 Labor Day Classic. Divisions can be standalone or managed by a league.'
        )
    ).equals(true)
    expect(page).not.includes(CARD_WORDS['Create Team'])
  })

  it('shows one missing kind as a large card at the bottom', async function () {
    await mount({
      groups: async () => [league('lea_demo', 'Demo League')],
      divisions: async () => [division('sea_spring', 'Demo Spring')]
    })
    await pageFaded()
    const page = text()
    largeCard('Create Team')
    expect(page.indexOf('YOUR LEAGUES')).lessThan(
      page.indexOf(CARD_WORDS['Create Team'])
    )
    expect(
      page.trim().endsWith('its parent divisions, or its parent league.')
    ).equals(true)
    expect(page).not.includes(CARD_WORDS['Create League'])
    expect(page).not.includes(CARD_WORDS['Create Division'])
    await act(async () => {
      root?.unmount()
    })

    // A league missing, after the teams and the divisions.
    await mount({
      groups: async () => [],
      teams: async () => [team('tem_rookies', 'Demo Rookies')],
      divisions: async () => [division('sea_spring', 'Demo Spring')]
    })
    largeCard('Create League')
    expect(text().indexOf('Demo Spring')).lessThan(
      text().indexOf(CARD_WORDS['Create League'])
    )
    expect(text()).not.includes(CARD_WORDS['Create Division'])
  })
})

describe('a player opened from Home, through the app', function () {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  const originalFetch = globalThis.fetch
  afterEach(async function () {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    globalThis.fetch = originalFetch
  })

  it('opens the player’s page with no team on the address', async function () {
    globalThis.fetch = async input => {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input.url
      const path = url.split('?')[0]
      const data = path.endsWith('/auth/me')
        ? {
            id: userIdOfGumbo(100),
            displayName: 'Demo Guardian',
            isAdmin: false
          }
        : path.endsWith('/me/home')
          ? { teams: [], divisions: [], leagues: [] }
          : path.endsWith('/me/roles')
            ? { teams: {}, guardianOf: [userIdOfGumbo(7)] }
            : url.endsWith('/users?guardedBy=me')
              ? [
                  {
                    userId: userIdOfGumbo(7),
                    gumboId: 7,
                    externalIds: [],
                    shortName: 'Jorge P'
                  }
                ]
              : path.endsWith('/players/usr_1111111111111111111118')
                ? { userId: userIdOfGumbo(7), name: 'Jorge P', teams: [] }
                : path.endsWith(
                      '/players/usr_1111111111111111111118/highlights'
                    )
                  ? { highlights: [], nextBefore: null, withoutVideo: 0 }
                  : []
      return new Response(JSON.stringify(data), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    }
    showRoute(parseRoute('/', ''), true)
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(<App />)
      await delay(0)
    })
    // Signing in and reading Home take as long as the machine needs.
    await until('Home’s players', () => text().includes('YOUR PLAYERS'))
    await press(labelled('Jorge P'))
    await until(
      'the player’s page',
      () => routePath(currentRoute()) === '/players/usr_1111111111111111111118'
    )
  })
})

describe('home list window', function () {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  afterEach(async function () {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    window.localStorage.removeItem('home.listExpanded')
  })

  it('shows five rows, then More and Less, independently per section', async function () {
    const teamNames = ['North', 'East', 'South', 'West', 'Harbor', 'Island']
    const divisionNames = ['One', 'Two', 'Three', 'Four', 'Five', 'Six']
    const calls = await mount({
      teams: async () =>
        teamNames.map((name, index) => team(`tem_${index}`, name)),
      divisions: async () =>
        divisionNames.map((name, index) =>
          division(`sea_${index}`, `Spring ${name}`)
        ),
      groups: async () =>
        divisionNames.map((name, index) =>
          league(`lea_${index}`, `League ${name}`)
        ),
      follows: async () => [
        asPublicGroup({
          id: 'tem_follow',
          kind: 'team',
          name: 'Followed',
          imageUrl: null,
          locality: null
        })
      ]
    })
    const page = text()
    expect(page).includes('Harbor')
    expect(page).not.includes('Island')
    expect(page).not.includes('Spring Six')
    expect(page).not.includes('League Six')
    expect(page).not.includes('Followed')
    await press(labelled('More teams'))
    expect(text()).includes('Island').and.includes('Followed')
    expect(text()).not.includes('Spring Six')
    await press(labelled('Less teams'))
    expect(text()).not.includes('Island')
    expect(text()).includes('Harbor')
    await press(labelled('More divisions'))
    expect(text()).includes('Spring Six')
    expect(text()).not.includes('League Six')
    expect(text()).not.includes('Island')
    await press(labelled('More leagues'))
    expect(text()).includes('League Six')
    await press(labelled('North'))
    expect(calls.teams.map(row => row.id)).deep.equals(['tem_0'])
    await press(labelled('More teams'))
    await press(labelled('Followed'))
    expect(calls.groups).deep.equals([{ kind: 'team', id: 'tem_follow' }])
  })

  it('shows five teams and no More', async function () {
    await mount({
      teams: async () =>
        ['North', 'East', 'South', 'West', 'Harbor'].map((name, index) =>
          team(`tem_${index}`, name)
        )
    })
    expect(text()).includes('Harbor')
    expect(document.querySelector('[aria-label="More teams"]')).equals(null)
  })
})

describe('followed team identity on Home', () => {
  // The Shell reads the account's chat age on mount: confirmed here.
  confirmedChatAgeHooks()
  afterEach(async () => {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
  })
  it('opens followed teams with name-hashed initials while preserving league defaults', async () => {
    const group = asPublicGroup({
      kind: 'team',
      id: 'tem_followed',
      name: 'Winter Wolves',
      imageUrl: null,
      locality: null
    })
    await mount({
      groups: async () => [],
      follows: async () => [group, league('lea_followed', 'Willow Woods')]
    })
    expect(text()).includes('Winter Wolves').and.includes('Willow Woods')
    const row = labelled('Winter Wolves')
    expect(row.textContent).includes('WW')
    expect(row.querySelector('[role="img"]')).equals(null)
  })
})

describe('the home screen with no signal', function () {
  afterEach(async function () {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    document.body.replaceChildren()
  })

  it('draws the lists from the stored /me/home answer', async function () {
    const team = (id: string, name: string): unknown => ({
      ...asTeamSummary({
        id,
        name,
        shortName: null,
        logoPath: null,
        logoUrl: null
      }),
      direct: true,
      source: 'member'
    })
    const phone = await storedHomePhone({
      teams: [team('tem_sox', 'Sox'), team('tem_owls', 'Owls')],
      seasons: ['Spring 2027', 'Fall 2026'].map(name => ({
        id: `szn_${name}`,
        name,
        leagueId: 'lea_riverside',
        leagueName: 'Riverside LL',
        leaguePictureUrl: null,
        divisions: 1
      })),
      divisions: [],
      leagues: []
    })
    try {
      const host = document.body.appendChild(document.createElement('div'))
      root = createRoot(host)
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <HomeScreen
              client={phone.client}
              now={JUST_AFTER}
              onOpenTeam={() => undefined}
              onOpenDivision={() => undefined}
              onOpenGame={() => undefined}
            />
          </ThemeProvider>
        )
      })
      await act(async () => {
        await delay(30)
      })
      expect(phone.client.offline).equals(true)
      expect(text()).includes('Sox')
      expect(text()).includes('Owls')
      // In the order the server sent them.
      const newest = text().indexOf('Spring 2027')
      expect(newest).greaterThan(-1)
      expect(text().indexOf('Fall 2026')).greaterThan(newest)
    } finally {
      await phone.done()
    }
  })
})

describe('Practice Scoring: Home’s lists and cards in motion', function () {
  this.timeout(20000)
  confirmedChatAgeHooks()
  beforeEach(function () {
    clock = liveClock()
  })
  afterEach(async function () {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    clock = undefined
    document.body.replaceChildren()
    window.localStorage.removeItem('home.listExpanded')
  })

  /** One of Home’s sections, as its `Reveal` was last given it. */
  const section = (id: string): Record<string, any> | undefined =>
    mountedOf(Reveal).find(one => one.props.testID === `home-${id}`)?.props
  const manyTeams = (count: number): TeamSummary[] =>
    Array.from({ length: count }, (_, index) =>
      team(`tem_${index}`, `Club ${index}.`)
    )
  const settle = async (): Promise<void> => {
    await act(async () => {
      await delay(GROWN_MS + 80)
    })
  }

  for (const count of [7, 300])
    it(
      `opens and closes the rows past the fifth from one button, with ${count} teams`,
      steadily(async () => {
        await mount({ teams: async () => manyTeams(count) })
        const last = `Club ${count - 1}.`
        expect(text()).not.includes('Club 5.')
        const toggle = labelled('More teams')
        await press(toggle)
        expect(text()).includes('Club 5.')
        // A screenful comes first, however long the list is.
        expect(text().includes(last)).equals(count < 10)
        await settle()
        expect(text()).includes(last)
        // The same button, so a keyboard's focus stays on it.
        expect(labelled('Less teams')).equals(toggle)
        await press(toggle)
        expect(labelled('More teams')).equals(toggle)
        await settle()
        expect(text()).not.includes('Club 5.')
        expect(text()).includes('Club 4.')
      })
    )

  it(
    'keeps an open list in the server’s order as a row joins or leaves',
    steadily(async () => {
      let teams = manyTeams(7)
      await mount({ teams: async () => teams })
      await press(labelled('More teams'))
      await settle()
      const check = async (next: TeamSummary[]): Promise<void> => {
        teams = next
        await clock!.tick()
        await settle()
        const names = next.map(one => one.name)
        expect(
          [...document.querySelectorAll('[role="button"]')]
            .map(node => node.getAttribute('aria-label') ?? '')
            .filter(label => /^(Club|Newcomers|Toppers)/.test(label))
            .map(label => label.split(', ')[0])
        ).deep.equals(names)
      }
      await check([...teams, team('tem_new', 'Newcomers')])
      await check(teams.filter(one => one.id !== 'tem_6'))
      await check([team('tem_top', 'Toppers'), ...teams])
    })
  )

  it('opens each section as it gets something to show, and shuts it as it empties', async function () {
    let there = false
    const when = <T,>(value: T[]): T[] => (there ? value : [])
    const setup: Setup = {
      players: async () => when([guarded(7, 'Mookie Betts')]),
      groups: async () => when([league('lea_demo', 'Demo League')]),
      teams: async () => [team('tem_rookies', 'Demo Rookies')],
      divisions: async () => when([division('div_spring', 'Demo Spring')]),
      recent: async () => (there ? recentGame() : null),
      live: async () =>
        when([liveGame('vid_1', 'gam_1', 'Alta Hawks', 'Bay Stars')])
    }
    await mount(setup)
    const arrivals = [
      'live',
      'recent',
      'players',
      'umpire',
      'divisions',
      'leagues'
    ]
    const open = (): string[] =>
      arrivals.filter(id => section(id)?.shown === true)
    expect(open()).deep.equals([])
    expect(section('teams')!.shown).equals(true)
    expect(section('create')!.shown).equals(true)

    there = true
    setup.onOpenUmpireSchedule = () => undefined
    await redraw()
    await clock!.tick()
    expect(open()).deep.equals(arrivals)
    expect(section('teams')!.shown).equals(true)
    // Every kind is there now: the creation cards go.
    expect(section('create')!.shown).equals(false)

    there = false
    setup.onOpenUmpireSchedule = undefined
    await redraw()
    await clock!.tick()
    expect(open()).deep.equals([])
    expect(section('create')!.shown).equals(true)
  })

  it(
    'brings a second live game’s card in under the first, and takes it away',
    steadily(async () => {
      const first = liveGame('vid_1', 'gam_1', 'Alta Hawks', 'Bay Stars')
      const second = liveGame('vid_2', 'gam_2', 'Demo Owls', 'Demo Terns')
      let live = [first]
      await mount({ live: async () => live })
      await pageFaded()
      const card = (): Record<string, any> | undefined =>
        mountedOf(Reveal).find(one => one.key === 'vid_2')?.props
      expect(card()).equals(undefined)
      live = [first, second]
      await clock!.tick()
      expect(card()!.appear).equals(true)
      expect(text()).includes('Demo Owls @ Demo Terns')
      live = [first]
      await clock!.tick()
      await settle()
      expect(card()).equals(undefined)
      expect(text()).includes('Watch live')
    })
  )

  it(
    'takes away only the creation card of a kind that is there now',
    steadily(async () => {
      let divisions: DivisionSummary[] = []
      await mount({
        teams: async () => [team('tem_rookies', 'Demo Rookies')],
        divisions: async () => divisions
      })
      expect(text()).includes(CARD_WORDS['Create Division'])
      const kept = largeCard('Create League')
      divisions = [division('div_spring', 'Demo Spring')]
      await clock!.tick()
      await settle()
      expect(text()).not.includes(CARD_WORDS['Create Division'])
      expect(largeCard('Create League')).equals(kept)
    })
  )

  it('gives the hero its room from each section only while that section is open', async function () {
    let there = false
    await mount({
      players: async () => (there ? [guarded(7, 'Mookie Betts')] : []),
      recent: async () => null
    })
    expect(cardsMargin()).equals('0px')
    there = true
    await clock!.tick()
    expect(cardsMargin()).equals('20px')
    there = false
    await clock!.tick()
    expect(cardsMargin()).equals('0px')
  })
})
