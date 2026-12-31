import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'

import type {
  LineupPlayer,
  RosterEntry,
  TeamStationClient
} from '../../common/api'
import { HttpError } from '../../common/errors'
import type { GamePlan } from '../../common/gamePlan'
import type { GameState, Side } from '../../common/scoring/state'
import type { Unrostered } from '../../common/unroster'
import type { NoticeCovers } from '../components/noticeCovers'
import { lstrings } from '../locales/strings'
import { readWithRetry } from '../retryRead'
import {
  madeByUserId,
  madeIdsOf,
  NO_PLAYERS_MADE,
  type PlayersMade
} from './cacheStore'
import { CachingClient, OFFLINE_CREATE_MESSAGE } from './cachingClient'
import { EDITS_PLACE } from './editsPlace'
import type { HeldChain, OutboxNotice, OutboxSummary } from './outbox'

/**
 * What the shell and the screens say while the device is offline, on the
 * phone and the web alike: both keep documents and queue edits.
 */
export const OFFLINE_BANNER =
  "Offline. Edits will send when you're back online."

/** A live game read from the phone's copy: its stream cannot be played. */
export const OFFLINE_UNPLAYABLE = 'Not playable offline'
/** A game's queue parked by a stale lineup: the server's copy moved on. */
export const PARKED_GAME_MESSAGE = `The server's copy of this game changed. The innings scored here are still ${EDITS_PLACE.on} and were not sent.`
/** A discard went through, and the server's copy did not come back. */
export const SERVER_COPY_PENDING = `${EDITS_PLACE.changes} to the game are gone, and the server's copy has not arrived yet. Try again once ${EDITS_PLACE.backOnline}.`
/** A queued write the server refused without saying why. */
export const DEAD_GAME_FALLBACK =
  'The server would not take a change to this game.'
/** A held game or team the phone has no name for. */
export const HELD_GAME_UNNAMED = 'A game'
export const HELD_TEAM_UNNAMED = 'A team'

/** What signing out with edits still on the phone costs. */
export function unsentLossText(count: number): string {
  return `${count === 1 ? '1 change' : `${count} changes`} ${EDITS_PLACE.on} ${count === 1 ? 'has' : 'have'} not been sent and will be lost.`
}

/** `1 edit`, `2 edits`. */
export function editCount(count: number): string {
  return `${count} ${count === 1 ? 'edit' : 'edits'}`
}

/**
 * The phone's banner line: offline, with what is waiting; online, what is
 * still on its way or held; nothing once the queue is empty.
 */
export function offlineBannerText(
  offline: boolean,
  summary: OutboxSummary | undefined
): string | undefined {
  const count = summary?.count ?? 0
  if (offline)
    return count > 0
      ? `${OFFLINE_BANNER} · ${editCount(count)} waiting`
      : OFFLINE_BANNER
  if (count === 0) return undefined
  const held =
    Object.keys(summary?.games ?? {}).length +
      Object.keys(summary?.teams ?? {}).length >
    0
  return held ? `${editCount(count)} not sent` : `Sending ${editCount(count)}…`
}

/** What the banner says of a team whose new players the server refused. */
export function heldTeamText(held: HeldChain): string {
  return `A player added ${EDITS_PLACE.on} was not saved: ${held.message ?? DEAD_GAME_FALLBACK}`
}

/** A game's or a team's queue the server stopped, as the banner lists it. */
export interface HeldEdit {
  kind: 'game' | 'team'
  id: string
  held: HeldChain
}

/** `game:<id>` or `team:<id>`: an edit's key among the others. */
export function heldEditKey(edit: Pick<HeldEdit, 'kind' | 'id'>): string {
  return `${edit.kind}:${edit.id}`
}

/** Every held queue on the phone: the games first, then the teams. */
export function heldEdits(summary: OutboxSummary | undefined): HeldEdit[] {
  const sorted = (
    kind: HeldEdit['kind'],
    held: Record<string, HeldChain> | undefined
  ): HeldEdit[] =>
    Object.keys(held ?? {})
      .sort()
      .map(id => ({ kind, id, held: held![id] }))
  return [...sorted('game', summary?.games), ...sorted('team', summary?.teams)]
}

/**
 * Whether the banner's list offers Try Again for a held queue, as the
 * game's own notice and the team's did: every game hold, and a team's only
 * once the server refused it.
 */
export function heldEditRetries(edit: HeldEdit): boolean {
  return edit.kind === 'game' || edit.held.state === 'dead'
}

/** What the banner's list says of one held queue. */
export function heldEditText(edit: HeldEdit): string {
  return edit.kind === 'game'
    ? heldGameText(edit.held)!
    : heldTeamText(edit.held)
}

/** What a game's screen says of its held queue, if it is held. */
export function heldGameText(held: HeldChain | undefined): string | undefined {
  if (held == null) return undefined
  // A stale lineup says the server's copy moved on; a park with a cause
  // (behind a player, or a team this phone stopped) says why.
  if (held.state === 'parked' && held.cause == null) return PARKED_GAME_MESSAGE
  return `Not sent: ${held.message ?? DEAD_GAME_FALLBACK}`
}

/**
 * Whether the device's last request failed to leave it, kept up to date.
 * A plain client, which queues nothing, is never offline here.
 */
export function usePhoneOffline(client: TeamStationClient): boolean {
  const phone = client instanceof CachingClient
  const [offline, setOffline] = useState(phone && client.offline)
  useEffect(() => {
    if (!phone) {
      setOffline(false)
      return
    }
    setOffline(client.offline)
    return client.subscribeOffline(setOffline)
  }, [client, phone])
  return offline
}

/**
 * The queue as it stands, kept up to date; nothing for a plain client.
 * `owner` is whose cache is open: a new one reads the queue again.
 */
export function useOutboxSummary(
  client: TeamStationClient,
  owner?: string
): OutboxSummary | undefined {
  const [summary, setSummary] = useState<OutboxSummary>()
  useEffect(() => {
    setSummary(undefined)
    if (!(client instanceof CachingClient)) return
    let live = true
    const unsubscribe = client.subscribeOutbox(next => {
      if (live) setSummary(next)
    })
    client
      .outboxSummary()
      .then(next => {
        if (live) setSummary(next)
      })
      .catch(() => undefined)
    return () => {
      live = false
      unsubscribe()
    }
  }, [client, owner])
  return summary
}

/** The players this phone made, as they stand now; none for a plain client. */
export function playersMadeBy(
  client: TeamStationClient | undefined
): PlayersMade {
  return client instanceof CachingClient
    ? client.playersMade()
    : NO_PLAYERS_MADE
}

/**
 * The players this phone made, by the ids it gave them, kept up to date: a
 * draw has them as they stand then, its first included.
 */
export function usePlayersMade(
  client: TeamStationClient | undefined
): PlayersMade {
  const subscribe = useCallback(
    (changed: () => void) =>
      client instanceof CachingClient
        ? client.subscribeOutbox(changed)
        : () => undefined,
    [client]
  )
  return useSyncExternalStore(
    subscribe,
    useCallback(() => playersMadeBy(client), [client])
  )
}

/**
 * The server's user id for the player this phone gave `userId`, once he has
 * landed; any other id, and his until then, as it is.
 */
export function serverUserId(made: PlayersMade, userId: string): string {
  return madeByUserId(made, userId)?.userId ?? userId
}

/** The same of the gumbo id this phone gave him. */
export function serverGumboId(made: PlayersMade, gumboId: number): number {
  return made.get(gumboId)?.serverId ?? gumboId
}

/** `rows` of a plan with each player's gumbo id as `idOf` gives it. */
function renamedRows<Row extends { player: LineupPlayer }>(
  rows: readonly Row[],
  idOf: (gumboId: number) => number
): Row[] {
  return rows.map(row => {
    const { gumboId } = row.player
    if (gumboId == null) return row
    const id = idOf(gumboId)
    return id === gumboId
      ? row
      : { ...row, player: { ...row.player, gumboId: id } }
  })
}

/**
 * `plan` as the server is to have it: a player the phone made by the server's
 * id once he has landed. A plan is saved without the queue, which would have
 * put it in. The same object while no row changes.
 */
export function planForServer(plan: GamePlan, made: PlayersMade): GamePlan {
  if (made.size === 0) return plan
  const rows = renamedRows(plan.rows, id => serverGumboId(made, id))
  return rows.every((row, at) => row === plan.rows[at])
    ? plan
    : { ...plan, rows }
}

/** Whether `plan` names a player who still waits to be made on the server. */
export function planWaits(plan: GamePlan, made: PlayersMade): boolean {
  return plan.rows.some(
    ({ player }) =>
      player.gumboId != null && made.get(player.gumboId)?.serverId === null
  )
}

/**
 * A plan's `rows` with a player the phone made by whichever of his ids
 * `battingOrder` holds, for setting a game's defence from them.
 */
export function planRowsIn<Row extends { player: LineupPlayer }>(
  rows: readonly Row[],
  made: PlayersMade,
  battingOrder: readonly number[]
): Row[] {
  return renamedRows(rows, id => {
    const localIds = madeIdsOf(made, id)
    return (
      [...localIds, serverGumboId(made, id)].find(his =>
        battingOrder.includes(his)
      ) ?? id
    )
  })
}

/**
 * Whether the player this phone gave `userId` still waits to be made on the
 * server, which knows nobody by it: a read of them fails until it has.
 */
export function isUnmade(client: TeamStationClient, userId: string): boolean {
  return madeByUserId(playersMadeBy(client), userId)?.userId === null
}

/**
 * The row of the player `userId` on `teamId`'s roster, read now: under the
 * server's id where the phone made him and he has landed. A roster asked for
 * before he had landed may leave him out, whenever its answer comes, which
 * says nothing about him: it fails as something to try again.
 */
export async function readRosterRow(
  client: TeamStationClient,
  teamId: string,
  userId: string,
  options?: { includeFullNames?: boolean }
): Promise<RosterEntry | undefined> {
  const unmade = isUnmade(client, userId)
  const rows = await client.roster(teamId, options)
  const named = (id: string): RosterEntry | undefined =>
    rows.find(row => row.isPlayer && String(row.userId) === id)
  const row =
    named(userId) ?? named(serverUserId(playersMadeBy(client), userId))
  if (row == null && (unmade || isUnmade(client, userId)))
    throw new HttpError('unavailable', lstrings.player_cannot_load)
  return row
}

/**
 * As `readWithRetry`, for what a screen reads of the player `userId`, asked
 * by the server's id once there is one. A read sent while he waited to be
 * made may fail for that alone: `failed` hears that he was `unmade`, and it
 * is asked again as he lands. One that was answered is not, so nothing drawn
 * from it, or typed over it, changes.
 */
export function readPlayerWithRetry<T>(
  client: TeamStationClient,
  userId: string,
  read: (id: string) => Promise<T>,
  told: {
    loaded: (value: T) => void
    failed: (error: unknown, unmade: boolean) => void
  },
  options?: { once?: boolean }
): () => void {
  let stop: () => void = () => undefined
  const idNow = (): string => serverUserId(playersMadeBy(client), userId)
  const askOnceLanded = (): void => {
    if (idNow() !== userId) {
      ask()
      return
    }
    if (!(client instanceof CachingClient)) return
    stop = client.subscribeOutbox(() => {
      if (idNow() === userId) return
      stop()
      ask()
    })
  }
  const ask = (): void => {
    let unmade = false
    stop = readWithRetry(
      async () => {
        unmade = isUnmade(client, userId)
        return await read(idNow())
      },
      {
        loaded: told.loaded,
        failed: error => {
          unmade ||= isUnmade(client, userId)
          told.failed(error, unmade)
          if (unmade) askOnceLanded()
        }
      },
      options
    )
  }
  ask()
  return () => {
    stop()
  }
}

/** Both teams' rosters, by team. */
type TeamRosters = Readonly<Record<string, readonly RosterEntry[]>>

/** Which of a player's `ids` `side` lists them by, or has them off by. */
function idOnSide(
  ids: readonly number[],
  side: Side | undefined,
  game: GameState | undefined,
  off: Unrostered | undefined
): number | undefined {
  if (side == null) return undefined
  const theirs = (id: number): boolean => ids.includes(id)
  return (
    game?.liveData.boxscore.teams[side].players.find(theirs) ??
    off?.[side].find(theirs)
  )
}

/**
 * The gumbo id a player the phone made has in `game`, on `side`: the one his
 * side lists him by, else the one he is switched off by (`off`), else the
 * phone's the game holds, else the server's if it holds that, else the
 * phone's. A switch moves him between the first two under one id, so it never
 * changes it. `localIds` are the phone's for him (`madeIdsOf`).
 */
function madeIdIn(
  made: PlayersMade,
  localIds: readonly number[],
  side: Side | undefined,
  game: GameState | undefined,
  off: Unrostered | undefined
): number {
  const serverId = made.get(localIds[0])?.serverId
  if (serverId == null) return localIds[0]
  const listed = idOnSide([...localIds, serverId], side, game, off)
  if (listed != null) return listed
  const players = game?.gameData.players
  return (
    localIds.find(id => players?.[id] != null) ??
    (players?.[serverId] != null ? serverId : localIds[0])
  )
}

/**
 * `rosters`, with who was `created` here since they were read, and one row
 * for each player the phone made, whichever of his ids a list has him by: its
 * details as read, its gumbo id the one `game` holds him by (`madeIdIn`,
 * where `off` is who is switched off) and its user id the server's once he has
 * landed. Somebody read whose add here still waits has one row too, by the
 * phone's id where the game has them by it. Everybody else's rows are the same
 * objects, and with nobody made or created so are the rosters.
 */
export function rostersFor(
  rosters: TeamRosters | undefined,
  created: TeamRosters,
  made: PlayersMade,
  game?: GameState,
  off?: Unrostered
): TeamRosters | undefined {
  const added = Object.keys(created)
  if (made.size === 0 && added.length === 0) return rosters
  const teams = game?.gameData.teams
  const joined = (teamId: string): readonly RosterEntry[] => {
    const read = rosters?.[teamId] ?? []
    const here = created[teamId] ?? []
    const idsHere = new Map(here.map(entry => [entry.userId, entry.gumboId]))
    const side =
      teams?.away.id === teamId
        ? 'away'
        : teams?.home.id === teamId
          ? 'home'
          : undefined
    const seen = new Set<number | string>()
    const rows: RosterEntry[] = []
    const add = (entry: RosterEntry, created: boolean): void => {
      const localIds =
        entry.gumboId == null ? [] : madeIdsOf(made, entry.gumboId)
      const who = localIds[0] ?? entry.userId
      if (seen.has(who) && (created || localIds.length > 0)) return
      // Read already, as the person they are, while their add here waits.
      if (created && seen.has(entry.userId)) return
      seen.add(who).add(entry.userId)
      const waiting = created ? undefined : idsHere.get(entry.userId)
      const gumboId =
        (waiting == null ? undefined : idOnSide([waiting], side, game, off)) ??
        (localIds.length === 0
          ? entry.gumboId
          : madeIdIn(made, localIds, side, game, off))
      const userId = made.get(localIds[0])?.userId ?? entry.userId
      rows.push(
        gumboId === entry.gumboId && userId === entry.userId
          ? entry
          : { ...entry, gumboId, userId }
      )
    }
    // What was read stands for what was created.
    for (const entry of read) add(entry, false)
    for (const entry of here) add(entry, true)
    return rows.length === read.length &&
      rows.every((row, i) => row === read[i])
      ? read
      : rows
  }
  return Object.fromEntries(
    [...new Set([...Object.keys(rosters ?? {}), ...added])].map(teamId => [
      teamId,
      joined(teamId)
    ])
  )
}

/**
 * Who is switched off, each player the phone made once, by the id his row has
 * in `game` (`rostersFor`): an answer names him by the server's. `off` is the
 * lists held until now; none as a game is opened.
 */
export function switchedOffFor(
  lists: Unrostered,
  made: PlayersMade,
  game: GameState,
  off?: Unrostered
): Unrostered {
  if (made.size === 0) return lists
  const held = (side: Side): number[] => [
    ...new Set(
      lists[side].map(id => {
        const localIds = madeIdsOf(made, id)
        return localIds.length === 0
          ? id
          : madeIdIn(made, localIds, side, game, off)
      })
    )
  ]
  return { away: held('away'), home: held('home') }
}

/**
 * A browser page's `beforeunload`, typed here because the phone's build has
 * no DOM library to type it with.
 */
interface UnloadEvent {
  preventDefault: () => void
  returnValue: unknown
}
interface UnloadEvents {
  addEventListener: (
    type: 'beforeunload',
    listener: (event: UnloadEvent) => void
  ) => void
  removeEventListener: (
    type: 'beforeunload',
    listener: (event: UnloadEvent) => void
  ) => void
}
const unloads = (
  page: Partial<UnloadEvents> | undefined
): page is UnloadEvents => typeof page?.addEventListener === 'function'

/**
 * Asks the browser to warn before the page unloads while `summary` holds an
 * edit: the web's queue is in memory, and leaving loses it. Nothing on the
 * phone, which has no page to unload and keeps its queue in a file.
 */
export function useUnsentEditsWarning(
  summary: OutboxSummary | undefined
): void {
  // A save on its way counts: the tab's queue is lost with it.
  const waiting = (summary?.count ?? 0) + (summary?.inFlight ?? 0) > 0
  useEffect(() => {
    // React Native's `window` has no events.
    const page = (globalThis as { window?: Partial<UnloadEvents> }).window
    if (!waiting || !unloads(page)) return
    const unload = (event: UnloadEvent): void => {
      event.preventDefault()
      // Deprecated, but what older browsers read to warn at all.
      event.returnValue = ''
    }
    page.addEventListener('beforeunload', unload)
    return () => {
      page.removeEventListener('beforeunload', unload)
    }
  }, [waiting])
}

/** How long a notice stands before an add's may take its place. */
const ADDED_WAIT_MS = 3000

/** How long what is in the screen's place could be seen. */
interface PlaceClock {
  place: object
  /** Until it was last covered. */
  seen: number
  /** When it could last be seen from; undefined while it is covered. */
  since?: number
}
const seenFor = ({ seen, since }: PlaceClock): number =>
  seen + (since == null ? 0 : Date.now() - since)

const NO_NOTICES: readonly OutboxNotice[] = []
const nothingToHear = (): (() => void) => () => undefined
const notCovered = (): boolean => false

/**
 * What a queued write of `gameId`, or of one of its `teamIds`, came to, until
 * `dismiss`; nothing where no queue is kept. The last one is given at once,
 * unless it is `added`: it confirms an add that landed as asked. Those are
 * given one by one, each once it can be seen: the game is open (`teamIds` is
 * undefined while it is not), nothing covers the screen's notices (`covers`),
 * and `place`, what the screen shows where it shows them, has been seen a
 * while. `dismiss` takes what the screen put there for the notice: an add's is
 * given again when that is replaced before it has been seen its while.
 */
export function useOutboxNotice(
  client: TeamStationClient,
  gameId: string,
  teamIds: readonly string[] | undefined,
  covers: NoticeCovers,
  place: object | undefined
):
  | {
      text: string
      reread: boolean
      added: boolean
      dismiss: (place: object) => void
    }
  | undefined {
  const [held, setHeld] = useState(NO_NOTICES)
  /** What has stood its while in the screen's place. */
  const [stood, setStood] = useState<object>()
  const clock = useRef<PlaceClock>(undefined)
  /** The add's notice in the place, and what the screen put there for it. */
  const given = useRef<{ notice: OutboxNotice; place: object }>(undefined)
  /** Its teams, kept while the game opens again. */
  const teams = useRef(teamIds)
  if (teamIds != null) teams.current = teamIds
  useEffect(() => {
    setHeld(NO_NOTICES)
    given.current = undefined
    if (!(client instanceof CachingClient)) return
    return client.subscribeOutboxNotices(next => {
      if (next.reconcileScoring === true) return
      const own = teams.current
      if (
        next.gameId === gameId ||
        // An add that lands while the game opens waits to know its teams.
        (next.teamId != null &&
          (own?.includes(next.teamId) ?? next.added === true))
      )
        setHeld(last => [
          ...(next.added === true
            ? last
            : last.filter(({ added }) => added === true)),
          next
        ])
    })
  }, [client, gameId])
  const opened = teamIds != null
  const adds = opened
    ? held.filter(
        ({ added, gameId: game, teamId }) =>
          added === true &&
          (game === gameId || (teamId != null && teamIds.includes(teamId)))
      )
    : NO_NOTICES
  const waits = adds.length > 0
  const standing = place != null && place !== stood
  useEffect(() => {
    const before = given.current
    if (before != null && before.place !== place) {
      const last = clock.current
      // Its place cleared is its end.
      if (
        place != null &&
        (last?.place !== before.place || seenFor(last) < ADDED_WAIT_MS)
      )
        setHeld(held => [before.notice, ...held])
      given.current = undefined
    }
    clock.current = undefined
    if (place == null || !opened) return
    const own: PlaceClock = { place, seen: 0 }
    clock.current = own
    const heard = (): void => {
      if (!covers.covered()) {
        own.since ??= Date.now()
        return
      }
      own.seen = seenFor(own)
      own.since = undefined
    }
    heard()
    return covers.subscribe(heard)
  }, [place, opened, covers])
  const covered = useSyncExternalStore(
    waits ? covers.subscribe : nothingToHear,
    waits ? covers.covered : notCovered
  )
  // Timed, and heard here, only while an add's notice waits: nothing is drawn
  // again for a notice, or a modal, that keeps none back.
  useEffect(() => {
    const own = clock.current
    if (!waits || !standing || covered || own == null) return
    const timer = setTimeout(
      () => {
        setStood(own.place)
      },
      ADDED_WAIT_MS - seenFor(own)
    )
    return () => {
      clearTimeout(timer)
    }
  }, [waits, standing, covered, place, opened])
  const notice =
    held.find(({ added }) => added !== true) ??
    (covered || standing ? undefined : adds[0])
  const dismiss = useCallback(
    (put: object) => {
      if (notice == null) return
      setHeld(last => last.filter(other => other !== notice))
      if (notice.added === true) given.current = { notice, place: put }
    },
    [notice]
  )
  return notice == null
    ? undefined
    : {
        text: notice.message,
        reread: notice.reread === true,
        added: notice.added === true,
        dismiss
      }
}

/**
 * Waits until none of `gameId`'s queued writes is on its way: each was
 * answered by the server, or the server stopped them. A read of the game
 * asked before that answers without them. False once the screen has gone or
 * shows another game: nothing is left to read for. A plain client queues
 * nothing, so nothing is waited for.
 */
export function useGameSent(
  client: TeamStationClient,
  gameId: string
): () => Promise<boolean> {
  const waiting = useRef(new Set<(live: boolean) => void>())
  useEffect(() => {
    if (!(client instanceof CachingClient)) return
    const waits = waiting.current
    const wake = (live: boolean): void => {
      for (const settle of waits) settle(live)
      waits.clear()
    }
    // The queue is handed over with each change. Only one that holds nothing
    // of the game to send is worth another look: it may have been read before
    // a write queued since.
    const unsubscribe = client.subscribeOutbox(summary => {
      if (!sending(summary, gameId)) wake(true)
    })
    return () => {
      unsubscribe()
      wake(false)
    }
  }, [client, gameId])
  return useCallback(async () => {
    if (!(client instanceof CachingClient)) return true
    for (;;) {
      // Heard from before the queue is looked at, so no change is missed.
      let settle: (live: boolean) => void = () => undefined
      const changed = new Promise<boolean>(resolve => {
        settle = resolve
      })
      waiting.current.add(settle)
      if (!sending(await client.outboxSummary(), gameId)) {
        waiting.current.delete(settle)
        return true
      }
      if (!(await changed)) return false
    }
  }, [client, gameId])
}

/** Whether `summary` holds a write of `gameId`'s that is still to be sent. */
function sending(summary: OutboxSummary, gameId: string): boolean {
  return (
    (summary.chains[`game:${gameId}`] ?? 0) > 0 && summary.games[gameId] == null
  )
}

/** `CachingClient.heldLineup`; a plain client queues nothing. */
export async function heldLineup(
  client: TeamStationClient,
  gameId: string,
  side: 'away' | 'home'
): Promise<ReadonlyMap<number, number | null> | undefined> {
  return client instanceof CachingClient
    ? await client.heldLineup(gameId, side)
    : undefined
}

/** Why `gameId`'s queued writes are held on the phone, if they are. */
export function useHeldGame(
  client: TeamStationClient,
  gameId: string
): HeldChain | undefined {
  return useOutboxSummary(client)?.games[gameId]
}

/**
 * What a create's form says when its request could not leave the phone:
 * the same sentence its button gives offline. Nothing on the web, whose
 * forms keep the message they had.
 */
export function offlineCreateFailure(
  client: TeamStationClient,
  caught: unknown
): string | undefined {
  return client instanceof CachingClient &&
    caught instanceof HttpError &&
    caught.code === 'offline'
    ? OFFLINE_CREATE_MESSAGE
    : undefined
}

/** A game's or a team's held queue, what its screen says, and the way out. */
export interface HeldGameControl {
  state: HeldChain['state']
  text: string
  /**
   * Deletes what the phone holds for the game and reads the server's;
   * whether the server's copy came back.
   */
  discard: () => Promise<boolean>
  /** Sends the game's held edits again, from where the server stopped. */
  retry?: () => Promise<void>
}

/** The same control, for a team's held queue as for a game's. */
export type HeldControl = HeldGameControl

/** `gameId`'s held queue on the phone, with its discard and retry. */
export function useHeldGameControl(
  client: TeamStationClient,
  gameId: string
): HeldGameControl | undefined {
  const held = useHeldGame(client, gameId)
  if (held == null || !(client instanceof CachingClient)) return undefined
  return {
    state: held.state,
    text: heldGameText(held)!,
    discard: async () => await client.discardGame(gameId),
    // Every hold can be tried again: a refusal may not repeat, a player's
    // create may land now, and a stale lineup simply parks again.
    retry: async () => {
      await client.retryGame(gameId)
    }
  }
}

/**
 * The name of each held game and team, by `heldEditKey`, read from the
 * phone's own copy while `shown`: read each time it is shown, and again
 * when the set of holds changes, so a document stored meanwhile names its
 * hold. Nothing on the web, and nothing for a hold the phone has no copy
 * to name.
 */
export function useHeldNames(
  client: TeamStationClient,
  edits: readonly HeldEdit[],
  shown = true
): Record<string, string> {
  const [names, setNames] = useState<Record<string, string>>({})
  const keys = edits.map(heldEditKey).join('\u0000')
  useEffect(() => {
    if (!shown) return
    if (!(client instanceof CachingClient) || keys === '') {
      setNames(last => (Object.keys(last).length === 0 ? last : {}))
      return
    }
    let live = true
    const wanted = keys.split('\u0000').map(key => {
      const [kind, ...rest] = key.split(':')
      return { kind: kind as HeldEdit['kind'], id: rest.join(':') }
    })
    client
      .heldNames(wanted)
      .then(next => {
        if (live) setNames(next)
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [client, keys, shown])
  return names
}

/** `teamId`'s held queue of new players on the phone, with its way out. */
export function useHeldTeamControl(
  client: TeamStationClient,
  teamId: string
): HeldControl | undefined {
  const held = useOutboxSummary(client)?.teams[teamId]
  if (held == null || !(client instanceof CachingClient)) return undefined
  return {
    state: held.state,
    text: heldTeamText(held),
    discard: async () => await client.discardTeam(teamId),
    // Only a refused team is sent again: a parked one waits on the game
    // that names its player, and sending it again would only park it again.
    ...(held.state === 'dead'
      ? {
          retry: async () => {
            await client.retryTeam(teamId)
          }
        }
      : {})
  }
}
