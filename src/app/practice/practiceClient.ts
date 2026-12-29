import { asArray, type Cleaner } from 'cleaners'

import {
  asFoundRosterCandidate,
  asRosterEntry,
  type ClientOptions,
  type FoundRosterCandidate,
  type RequestOptions,
  type RosterEntry,
  TeamStationClient
} from '../../common/api'
import { HttpError } from '../../common/errors'
import {
  asExistingRosterPlayer,
  type ExistingRosterPlayer,
  type NewRosterPlayer
} from '../../common/playerSettings'
import { type GumboId, userIdOfGumbo } from '../../common/userId'
import { candidateMatches } from '../hooks/useRosterCandidates'
import { candidatesKey } from '../sync/documentKeys'
import { FREE_AGENTS } from './placeholderTeams'
import {
  PRACTICE_CREATED_ID_BASE,
  PRACTICE_GAME_ID,
  practiceGameDetail,
  type PracticeTeam,
  practiceTeam
} from './practiceGame'

/** Create Player's body, or that of an add of somebody who exists. */
type AddedPlayer = NewRosterPlayer | ExistingRosterPlayer

/**
 * The client a practice game is scored with. It answers everything the
 * scoring screen asks from its own copies of the two teams, and changes
 * nothing on the server or on the device.
 *
 * Two reads go through to the server: whether it takes dictation
 * (`/health`), and the search of a real team's Add Existing Player. Every
 * other call throws, so one added to the scoring screen later cannot reach a
 * real team unnoticed.
 */
export class PracticeClient extends TeamStationClient {
  private readonly practiceTeams: PracticeTeam[]
  /** Each person's number, by the user id he came with, for the whole game. */
  private readonly numbers = new Map<string, GumboId>()
  /** Who the searches found, by his user id in practice. */
  private readonly foundPeople = new Map<string, FoundRosterCandidate>()
  private nextNumber = PRACTICE_CREATED_ID_BASE

  constructor(
    /** The app's client: its address and token open the voice socket. */
    app: Pick<TeamStationClient, 'baseUrl' | 'token'>,
    away: PracticeTeam,
    home: PracticeTeam,
    options: Omit<ClientOptions, 'baseUrl' | 'token'> = {}
  ) {
    super({ ...options, baseUrl: app.baseUrl, token: app.token })
    this.practiceTeams = [away, home].map(team => {
      const copy = practiceTeam(team)
      return {
        ...copy,
        roster: copy.roster.map(entry => ({ ...entry, ...this.idsOf(entry) }))
      }
    })
  }

  /**
   * The ids a person goes by in practice. The scoring screen knows a player
   * by a number and a search result by a user id, so the two always name the
   * same person here: the user id is made from the number. Somebody with no
   * number of his own takes the next reserved one, and keeps it.
   */
  private idsOf(person: { userId: string; gumboId: number | null }): {
    userId: string
    gumboId: GumboId
  } {
    const gumboId =
      this.numbers.get(person.userId) ?? person.gumboId ?? this.nextNumber++
    this.numbers.set(person.userId, gumboId)
    return { userId: userIdOfGumbo(gumboId), gumboId }
  }

  protected override async request<T>(
    method: string,
    path: string,
    cleaner: Cleaner<T>,
    body?: unknown,
    options: RequestOptions = {}
  ): Promise<T> {
    const [route, query = ''] = path.split('?')
    const [, collection, id, rest] = route.split('/').map(decodeURIComponent)
    const team =
      collection === 'teams'
        ? this.practiceTeams.find(each => each.id === id)
        : undefined
    const game = collection === 'games' && id === PRACTICE_GAME_ID
    if (method === 'GET') {
      if (route === '/health') return await this.ask(path, cleaner, options)
      if (route === '/users')
        return cleaner(await this.search(new URLSearchParams(query), options))
      if (game && rest === undefined)
        return cleaner(
          practiceGameDetail(this.practiceTeams[0], this.practiceTeams[1])
        )
      if (team != null && rest === 'roster') return cleaner(team.roster)
      if (team != null && rest === 'rules')
        return cleaner({
          rules: practiceGameDetail(
            this.practiceTeams[0],
            this.practiceTeams[1]
          ).rules?.rules
        })
      if (team != null && rest === 'default-lineup')
        return cleaner({ lineup: null, fromGameId: null, setAt: null })
    }
    if (
      method === 'POST' &&
      ((team != null && rest === 'roster-players') ||
        (game && rest === 'guest-players'))
    )
      return cleaner(this.added(body as AddedPlayer))
    throw new Error(`Practice scoring does not ask ${method} ${route}`)
  }

  /**
   * One of the two reads the server answers. No signal is told to the caller
   * alone: the rest of practice needs none, so the client is never offline.
   */
  private async ask<T>(
    path: string,
    cleaner: Cleaner<T>,
    options: RequestOptions
  ): Promise<T> {
    return await super.request('GET', path, cleaner, undefined, {
      ...options,
      keepsOffline: true
    })
  }

  /**
   * The free agents, as the people Add Existing Player knows before it asks:
   * it lists them at once, and goes on listing them when a search fails.
   */
  override async cached<T>(
    key: string,
    cleaner: Cleaner<T>
  ): Promise<T | undefined> {
    return this.practiceTeams.some(team => key === candidatesKey(team.id))
      ? cleaner(this.inPractice(FREE_AGENTS.map(candidateOf)))
      : undefined
  }

  /** `rows` by their ids in practice, each remembered for his add. */
  private inPractice(rows: FoundRosterCandidate[]): FoundRosterCandidate[] {
    return rows.map(row => {
      const candidate = { ...row, ...this.idsOf(row) }
      this.foundPeople.set(candidate.userId, candidate)
      return candidate
    })
  }

  /**
   * Add Existing Player's search: the free agents who match, for everybody,
   * then whom the server finds for a real team. The server answers only
   * somebody who manages that team's roster. Its refusal, or no signal, leaves
   * the free agents; any other failure is the search's own, to be told and
   * tried again.
   */
  private async search(
    query: URLSearchParams,
    options: RequestOptions
  ): Promise<FoundRosterCandidate[]> {
    const typed = query.get('q') ?? ''
    const rows = FREE_AGENTS.map(candidateOf).filter(row =>
      candidateMatches(row, typed)
    )
    const team = this.practiceTeams.find(
      each => each.id === query.get('forTeam')
    )
    if (team?.placeholder === false) {
      // The server has no such game, and would answer that it is not found.
      query.delete('forGame')
      try {
        rows.push(
          ...(await this.ask(
            `/users?${query.toString()}`,
            asArray(asFoundRosterCandidate),
            options
          ))
        )
      } catch (caught: unknown) {
        const left =
          caught instanceof HttpError &&
          (caught.code === 'offline' ||
            caught.status === 403 ||
            caught.status === 404)
        if (!left) throw caught
      }
    }
    return this.inPractice(rows)
  }

  /**
   * The roster entry of a player added to the game: a new one, as the sheet
   * describes him, or somebody a search found, with the jersey and positions
   * chosen for him.
   */
  private added(player: AddedPlayer): RosterEntry {
    if (!('userId' in player)) {
      const gumboId = this.nextNumber++
      return entryOf({
        userId: userIdOfGumbo(gumboId),
        gumboId,
        shortName: [player.firstName, player.lastName]
          .filter(Boolean)
          .join(' '),
        nameFormat: 'full',
        avatarUrl: null,
        jersey: player.jersey,
        positions: player.positions,
        bats: player.bats,
        throws: player.throws
      })
    }
    const { userId, jersey, positions } = asExistingRosterPlayer(player, [
      'side',
      'teamId'
    ])
    const candidate = this.foundPeople.get(userId)
    if (candidate == null)
      throw new Error('Practice scoring adds only somebody its search found')
    return entryOf({
      userId,
      gumboId: candidate.gumboId,
      shortName: candidate.shortName,
      nameFormat: candidate.nameFormat,
      compactName: candidate.compactName,
      compactFormat: candidate.compactFormat,
      avatarUrl: candidate.avatarUrl,
      jersey,
      positions,
      bats: candidate.bats,
      throws: candidate.throws
    })
  }
}

/** A player's roster entry, with no role on the team but player. */
function entryOf(
  player: Pick<
    RosterEntry,
    | 'userId'
    | 'gumboId'
    | 'shortName'
    | 'nameFormat'
    | 'compactName'
    | 'compactFormat'
    | 'avatarUrl'
    | 'jersey'
    | 'positions'
    | 'bats'
    | 'throws'
  >
): RosterEntry {
  return asRosterEntry({
    ...player,
    isPlayer: true,
    role: 'member',
    section: 'player',
    staffRoles: [],
    inheritedFrom: null
  })
}

/** A free agent as a search lists him. */
function candidateOf(entry: RosterEntry): FoundRosterCandidate {
  const [first, ...last] = entry.shortName.split(' ')
  return {
    userId: entry.userId,
    gumboId: entry.gumboId,
    externalIds: [],
    shortName: entry.shortName,
    nameFormat: entry.nameFormat,
    shortParts: { first, last: last.join(' ') },
    avatarUrl: entry.avatarUrl,
    bats: entry.bats,
    throws: entry.throws,
    teams: [],
    affiliations: '',
    tier: 'other'
  }
}
