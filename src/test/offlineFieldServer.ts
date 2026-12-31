import { gameFixture } from '../app/scoring/isUnscoredGame.test'
import type { PreferenceStorage } from '../app/scoring/scoringPreferenceStore'
import type { GamePlan } from '../common/gamePlan'
import type { GumboPlay } from '../common/gumboPlay'
import { EMPTY_PLAN_SAME_DAY } from '../common/planWarnings'
import { playForWire, playFromWire } from '../common/scoring/wireRecord'
import { userIdOfGumbo } from '../common/userId'
import { pageOf } from './pageOf'
import { scoringRoster } from './scoringSession'

/** The id the server gives the player the phone made offline. */
export const SERVER_GUMBO = 900_001

export interface Post {
  path: string
  query: string
  body: Record<string, unknown>
}

/** A read as it set out, and when its refusal went back, by `Date.now()`. */
export interface Read {
  path: string
  sentAt: number
  refusedAt?: number
}

/**
 * The server of one upcoming game, `g1`, between the Owls (away) and the
 * Hawks (home), scored by a scorekeeper of both: its game, rosters, lineups
 * and the plays already stored, and the two writes scoring makes.
 */
export function fieldServer(stored: {
  plays: GumboPlay[]
  currentPlay: unknown
}): {
  fetch: typeof globalThis.fetch
  offline: boolean
  /** Another device saved the lineups: live posts are stale. */
  stale: boolean
  /** Another device changed the lineups later: lineup saves are refused. */
  newer: boolean
  /** While set, lineup saves are refused for good, with this reason. */
  refuseLineups?: string
  /**
   * While set, a lineup save waits on it for the game it leaves, which reads
   * answer with from then on. Otherwise a save changes no play.
   */
  lineupSaved?: (
    body: Record<string, unknown>
  ) => Promise<{ plays: GumboPlay[]; currentPlay: unknown }>
  /** While set, a read of its path answers as of when it was asked, late. */
  lateRead?: { path: string; until: Promise<void> }
  superseded: boolean
  refuseRenames: boolean
  /** While set, a play's save waits on it before it is answered. */
  holdPlays?: Promise<void>
  /** While set, a swap of home and away waits on it before it is taken. */
  holdSwaps?: Promise<void>
  /** While set, every request waits on it before it is answered. */
  hold?: Promise<void>
  /** A request held by `hold` is lost once it is let go, never delivered. */
  dropHeld: boolean
  /** While set, a roster player's create waits on it before it is taken. */
  holdCreates?: Promise<void>
  posts: Post[]
  /** The Hawks' plans, each as it was saved: the last is the one read. */
  plans: GamePlan[]
  /** Each write as it reached the server: method and path. */
  writes: string[]
  /** Each read's path as it set out, before any hold or drop. */
  requested: string[]
  /** Each read as it set out, and when, if `refused` refused it. */
  reads: Read[]
  /** Reads refused with their status while listed: 503 as a deploy would. */
  refused: Map<string, number>
  /** While set, the plans answer differs: another device saved a plan. */
  planNote?: string
  /** While set, a tag is refused: its event is not the server's. */
  refuseTags: boolean
  /** While set, a post of plays is refused for good, once `holdPlays` lets it go. */
  refusePlays: boolean
  /**
   * While set, a post of plays answered once a swap or a reset has landed,
   * built on the lineups or the plays generation before it, is refused as
   * stale, as the server's lineups and generation checks refuse it.
   */
  staleOnSwap: boolean
  /**
   * While set, g1 is under way: the schedule lists it as begun an hour ago,
   * not upcoming. Otherwise it starts tomorrow and has not begun.
   */
  underWay: boolean
  /**
   * While set, the Owls are a placeholder opponent: listed as external, with
   * no roster or default lineup this person may read.
   */
  external: boolean
  /**
   * While set, a roster player's add is answered with this as its `notice`:
   * who the server told of it.
   */
  playerAddNotice?: { requestId: string; told?: string }
  /** While set, the players made here have left their teams again. */
  playersLeft: boolean
  /**
   * While set, a player switched off for the game or on again is taken, and
   * the game lists who is off. Otherwise a switch is not found.
   */
  takeSwitches: boolean
} {
  const plays = new Map(stored.plays.map(play => [play.about.atBatIndex, play]))
  let currentPlay = stored.currentPlay
  let revision = 1
  // Home and away, as a swap leaves them, and the play generation.
  let swapped = false
  let generation = 0
  // The last scored change taken, as the server names it with every read.
  let scoringMutation: unknown = null
  // The game's teams by side as they stand: records are kept by team and
  // carried by side under these, as the server keeps and carries them.
  const teams = (): Record<'away' | 'home', { id: string }> => {
    const away = { id: gameFixture.awayTeamId }
    const home = { id: gameFixture.homeTeamId }
    return swapped ? { away: home, home: away } : { away, home }
  }
  const tags = new Map<string, string>()
  const made: Array<{ teamId: string; entry: Record<string, unknown> }> = []
  let unrostered: Record<'away' | 'home', number[]> = { away: [], home: [] }
  const roster = (teamId: string): unknown[] => [
    ...JSON.parse(
      JSON.stringify(scoringRoster(teamId === gameFixture.awayTeamId ? 1 : 10))
    ),
    ...made
      .filter(entry => entry.teamId === teamId && !state.playersLeft)
      .map(entry => entry.entry)
  ]
  const side = (teamId: string, teamName: string): unknown => ({
    teamId,
    teamName,
    start: null,
    changes: [],
    current: null
  })
  const eventsBody = (): unknown => ({
    plays: [...plays.values()]
      .sort((a, b) => a.about.atBatIndex - b.about.atBatIndex)
      .map((gumbo, index) => ({
        id: `evt_${index}`,
        gameId: 'g1',
        gumbo: playForWire(gumbo, teams())
      })),
    currentPlay: playForWire(currentPlay, teams()),
    ...(scoringMutation == null ? {} : { scoringMutation }),
    playsDigest: `plays-${revision}`,
    lineupsDigest: swapped ? 'lineups-swapped' : 'lineups-1',
    generation
  })
  // g1 as the schedule lists it.
  const listed = {
    id: 'g1',
    divisionId: null,
    homeTeamId: 'home',
    awayTeamId: 'away',
    homeTeamName: 'Hawks',
    awayTeamName: 'Owls',
    homeTeamExternal: false,
    awayTeamExternal: false,
    startAt: '2026-10-22T18:00:00Z',
    venue: null,
    status: 'scheduled',
    homeScore: null,
    awayScore: null,
    ingestStatus: 'none',
    videoCount: 0
  }
  // g1 as the near games list it: begun an hour ago, or due tomorrow.
  const nearListed = (): unknown => ({
    ...listed,
    awayTeamExternal: state.external,
    startAt: new Date(
      Date.now() + (state.underWay ? -1 : 24) * 3_600_000
    ).toISOString()
  })
  const offlineManifest = (): unknown => {
    const game = nearListed() as { startAt: string }
    return {
      games: [
        {
          id: 'g1',
          startAt: game.startAt,
          homeTeamId: 'home',
          awayTeamId: 'away',
          started: state.underWay,
          schedule: game
        }
      ],
      nextBoundary: null,
      digest: `g1:${String(state.underWay)}`
    }
  }
  const routes: Record<string, () => unknown> = {
    // The scorekeeper also coaches the Hawks, for Coach Game.
    '/games/g1': () => ({
      ...gameFixture,
      ...(swapped
        ? {
            homeTeamId: gameFixture.awayTeamId,
            awayTeamId: gameFixture.homeTeamId,
            homeTeamName: gameFixture.awayTeamName,
            awayTeamName: gameFixture.homeTeamName
          }
        : {}),
      generation,
      ...(state.takeSwitches ? { unrostered } : {}),
      coachSides: ['home']
    }),
    '/games/g1/events': eventsBody,
    '/games/g1/lineups': () => ({
      away: swapped ? side('home', 'Hawks') : side('away', 'Owls'),
      home: swapped ? side('away', 'Owls') : side('home', 'Hawks'),
      digest: swapped ? 'lineups-swapped' : 'lineups-1',
      generation
    }),
    '/tags': () => ({ recent: ['great catch'], popular: [] }),
    '/me/roles': () => ({
      teams: { away: ['scorekeeper'], home: ['scorekeeper'] },
      guardianOf: []
    }),
    // Past's first page: g1 once it has begun.
    '/events?paged=1&when=past': () =>
      pageOf(state.underWay ? [nearListed()] : [], {}, { counts: null }),
    // The games the phone keeps to score: g1, begun an hour ago (and held)
    // or due tomorrow.
    '/me/offline-scoring': () => offlineManifest(),
    '/me/offline-scoring?held=g1': () => offlineManifest(),
    '/events/g1/info': () => ({
      id: 'g1',
      eventKind: 'game',
      title: null,
      teamId: 'home',
      teamName: 'Hawks',
      startAt: '2026-10-22T18:00:00Z',
      endAt: null,
      timezone: 'UTC',
      venue: null,
      address: null,
      latitude: null,
      longitude: null,
      status: 'scheduled',
      canManage: false,
      replyUserIds: [],
      attendees: []
    }),
    '/games/g1/box-score': () => ({ batting: [], pitching: [] }),
    '/games/g1/plans': () => ({
      away: null,
      home: {
        teamId: 'home',
        plan: state.plans.at(-1) ?? null,
        rules: null,
        sameDay: EMPTY_PLAN_SAME_DAY
      },
      ...(state.planNote == null ? {} : { note: state.planNote })
    }),
    '/teams': () => [],
    '/teams/away/roster': () => roster('away'),
    '/teams/away/roster?includeFullNames=true': () => roster('away'),
    '/teams/home/roster': () => roster('home'),
    '/teams/home/roster?includeFullNames=true': () => roster('home'),
    '/teams/away/default-lineup': () => ({
      lineup: null,
      fromGameId: null,
      setAt: null
    }),
    '/teams/home/default-lineup': () => ({
      lineup: null,
      fromGameId: null,
      setAt: null
    })
  }
  const state = {
    offline: false,
    stale: false,
    newer: false,
    refuseLineups: undefined as string | undefined,
    lineupSaved: undefined as ReturnType<typeof fieldServer>['lineupSaved'],
    lateRead: undefined as { path: string; until: Promise<void> } | undefined,
    superseded: false,
    refuseRenames: false,
    holdPlays: undefined as Promise<void> | undefined,
    holdSwaps: undefined as Promise<void> | undefined,
    hold: undefined as Promise<void> | undefined,
    dropHeld: false,
    holdCreates: undefined as Promise<void> | undefined,
    posts: [] as Post[],
    plans: [] as GamePlan[],
    writes: [] as string[],
    requested: [] as string[],
    reads: [] as Read[],
    refused: new Map<string, number>(),
    planNote: undefined as string | undefined,
    refuseTags: false,
    refusePlays: false,
    staleOnSwap: false,
    underWay: false,
    external: false,
    playerAddNotice: undefined as
      { requestId: string; told?: string } | undefined,
    playersLeft: false,
    takeSwitches: false,
    fetch: (async (url: unknown, init?: RequestInit) => {
      const read: Read | undefined =
        init?.method == null || init.method === 'GET'
          ? {
              path: String(url).replace('http://x/api/v1', ''),
              sentAt: Date.now()
            }
          : undefined
      if (read != null) {
        state.requested.push(read.path)
        state.reads.push(read)
      }
      if (state.hold != null) {
        await state.hold
        // A stalled link the phone gave up on never delivered it.
        if (state.dropHeld) throw new TypeError('Load failed')
      }
      if (state.offline) throw new TypeError('Load failed')
      const target = String(url).replace('http://x/api/v1', '')
      // A post is routed without its query, which says what it is answered.
      const [path, query = ''] =
        init?.method === 'POST' ? target.split('?') : [target]
      const json = (status: number, body: unknown): Response =>
        new Response(JSON.stringify(body), { status })
      if (init?.method != null && init.method !== 'GET')
        state.writes.push(`${init.method} ${path}`)
      const tag = /^\/games\/g1\/tags\/([^/]+)$/.exec(path)?.[1]
      if (tag != null && state.refuseTags)
        return json(404, { code: 'notFound', message: 'No such event.' })
      if (
        tag != null &&
        (init?.method === 'PUT' || init?.method === 'DELETE')
      ) {
        const label =
          init.method === 'PUT'
            ? String((JSON.parse(init.body as string) as { tag: string }).tag)
            : null
        if (label == null) tags.delete(tag)
        else tags.set(tag, label)
        return json(200, {
          targetId: tag,
          tag: label,
          revision: String(revision++)
        })
      }
      if (init?.method === 'POST' && path === '/games/g1/swap-sides') {
        await state.holdSwaps
        const body = JSON.parse(init.body as string) as Record<string, unknown>
        state.posts.push({ path, query, body })
        const home = swapped ? gameFixture.awayTeamId : gameFixture.homeTeamId
        if (body.homeTeamId !== home)
          return json(409, {
            code: 'conflict',
            message: "This game's teams changed. Open it again."
          })
        const lost = plays.size
        if (typeof body.playsDigest === 'string') {
          if (body.playsDigest !== `plays-${revision}`)
            return json(409, {
              code: 'conflict',
              message: "This game's plays changed. Open it again."
            })
          plays.clear()
          currentPlay = null
          scoringMutation = null
          generation++
        }
        swapped = !swapped
        revision++
        return json(200, {
          homeTeamId: swapped ? gameFixture.awayTeamId : gameFixture.homeTeamId,
          awayTeamId: swapped ? gameFixture.homeTeamId : gameFixture.awayTeamId,
          generation,
          reset: { atBats: lost, innings: lost > 0 ? 1 : 0 }
        })
      }
      if (init?.method === 'PUT' && path === '/games/g1/plans/home') {
        const plan = JSON.parse(init.body as string) as GamePlan
        state.plans.push(plan)
        return json(200, {
          teamId: 'home',
          plan,
          rules: null,
          sameDay: EMPTY_PLAN_SAME_DAY
        })
      }
      const settings = /^\/teams\/([^/]+)\/players\/([^/]+)\/settings$/.exec(
        path
      )
      if (init?.method === 'PUT' && settings != null) {
        const player = made.find(
          ({ teamId, entry }) =>
            teamId === settings[1] && entry.userId === settings[2]
        )
        if (player == null)
          return json(404, { code: 'notFound', message: 'Not found' })
        Object.assign(player.entry, JSON.parse(init.body as string))
        return json(200, player.entry)
      }
      if (
        init?.method === 'PUT' &&
        path === '/games/g1/unroster' &&
        state.takeSwitches
      ) {
        const { side, userId, rostered } = JSON.parse(init.body as string) as {
          side: 'away' | 'home'
          userId: string
          rostered: boolean
        }
        const row = roster(side).find(
          each => (each as { userId: string }).userId === userId
        ) as { gumboId: number } | undefined
        if (row == null)
          return json(404, { code: 'notFound', message: 'Not found' })
        const others = unrostered[side].filter(id => id !== row.gumboId)
        unrostered = {
          ...unrostered,
          [side]: rostered ? others : [...others, row.gumboId]
        }
        return json(200, unrostered)
      }
      if (
        init?.method === 'PUT' &&
        path.startsWith('/games/g1/guest-players/')
      ) {
        if (state.refuseRenames)
          return json(400, { code: 'badRequest', message: 'Rename refused' })
        const names = JSON.parse(init.body as string) as Record<string, string>
        return json(200, { ...scoringRoster(1)[0], nameDetails: names })
      }
      if (init?.method === 'POST') {
        const body = JSON.parse(init.body as string) as Record<string, unknown>
        state.posts.push({ path, query, body })
        revision++
        const team = /^\/teams\/([^/]+)\/roster-players$/.exec(path)?.[1]
        if (team != null) {
          await state.holdCreates
          const entry = {
            userId: userIdOfGumbo(SERVER_GUMBO),
            gumboId: SERVER_GUMBO,
            shortName: 'Mookie B',
            nameDetails: {
              firstName: body.firstName,
              lastName: body.lastName,
              displayName: 'Mookie Betts'
            },
            jersey: body.jersey,
            positions: body.positions,
            isPlayer: true,
            role: 'member',
            section: 'player',
            staffRoles: [],
            inheritedFrom: null
          }
          made.push({ teamId: team, entry })
          return json(201, {
            ...entry,
            ...(state.playerAddNotice == null
              ? {}
              : { notice: state.playerAddNotice })
          })
        }
        if (path === '/games/g1/lineups' && state.newer)
          return json(409, {
            code: 'conflict',
            message: 'Another device changed this lineup later',
            details: { stale: true, newer: true }
          })
        if (path === '/games/g1/lineups' && state.refuseLineups != null)
          return json(403, {
            code: 'forbidden',
            message: state.refuseLineups
          })
        if (path === '/games/g1/lineups' && state.lineupSaved != null) {
          const saved = await state.lineupSaved(body)
          plays.clear()
          for (const play of saved.plays) plays.set(play.about.atBatIndex, play)
          currentPlay = saved.currentPlay
        }
        if (path === '/games/g1/lineups')
          return json(200, {
            away: side('away', 'Owls'),
            home: side('home', 'Hawks'),
            digest: `lineups-${revision}`
          })
        if (path === '/games/g1/events' && state.stale)
          return json(409, {
            code: 'conflict',
            message: 'Somebody else changed the lineups',
            details: { stale: true }
          })
        if (path === '/games/g1/events') {
          await state.holdPlays
          // Built on the plays a reset deleted, as the server tells it.
          if (state.staleOnSwap && body.generation !== generation)
            return json(409, {
              code: 'conflict',
              message: 'This game was reset since it was read',
              details: { stale: true, generation }
            })
          if (
            state.staleOnSwap &&
            swapped &&
            body.lineupsBase !== 'lineups-swapped'
          )
            return json(409, {
              code: 'conflict',
              message:
                'Somebody else changed the lineups since this game was read',
              details: { stale: true }
            })
          if (state.refusePlays)
            return json(409, {
              code: 'conflict',
              message: "Another scorer's change came first."
            })
          if (state.superseded)
            return json(200, { ...(eventsBody() as object), superseded: true })
          for (const index of body.remove as number[]) plays.delete(index)
          for (const play of body.plays as GumboPlay[])
            plays.set(play.about.atBatIndex, playFromWire(play, teams()))
          if ('currentPlay' in body)
            currentPlay = playFromWire(body.currentPlay, teams())
          scoringMutation = body.scoringMutation ?? scoringMutation
          return json(200, eventsBody())
        }
        return json(404, { code: 'notFound', message: 'Not found' })
      }
      const refusal = state.refused.get(path)
      if (refusal != null) {
        if (read != null) read.refusedAt = Date.now()
        return json(
          refusal,
          refusal === 403
            ? { code: 'forbidden', message: 'Not yours' }
            : { code: 'unavailable', message: 'Restarting' }
        )
      }
      if (state.external && path.startsWith('/teams/away/'))
        return json(404, { code: 'notFound', message: 'Not found' })
      const about = made.find(({ entry }) =>
        path.startsWith(`/teams/home/players/${String(entry.userId)}/guardians`)
      )
      const route = about == null ? routes[path] : () => []
      const answer =
        route == null
          ? json(404, { code: 'notFound', message: 'Not found' })
          : json(200, route())
      if (state.lateRead?.path === path) await state.lateRead.until
      return answer
    }) as unknown as typeof globalThis.fetch
  }
  return state
}

export function memoryStorage(): PreferenceStorage {
  const held = new Map<string, string>()
  return {
    getItem: async key => held.get(key) ?? null,
    setItem: async (key, value) => {
      held.set(key, value)
    }
  }
}
