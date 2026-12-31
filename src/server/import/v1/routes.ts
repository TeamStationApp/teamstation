import { type Request, type Response, Router } from 'express'
import { type Kysely, sql } from 'kysely'

import {
  badRequest,
  conflict,
  forbidden,
  notFound,
  unauthorized
} from '../../../common/errors'
import { asExternalIdAt } from '../../../common/externalIds'
import {
  canScore,
  roleScopes,
  scoresAnyTeam,
  visibleScopes
} from '../../access'
import type { Database } from '../../db/database'
import { ensureExternalGuests } from '../../games/externalGuests'
import { canAdminister, currentActor } from '../../groups/rights'
import { requireActor } from '../../middleware/withAuth'
import { withAsync } from '../../middleware/withErrors'
import { externalIdsAsked } from '../../routes/divisions'
import { tellGameWritten } from '../../routes/gameWritten'
import { usersByExternalId } from '../../routes/users'
import { scheduleGames } from '../../schedule/scheduleGames'
import { type ImportLimit, importLimit } from './importLimit'
import { IMPORT_MAX } from './limits'
import { importOpenApiDocument } from './openapi'
import { importPlays, ImportRefusal } from './replay'

/**
 * Import API v1, mounted at `/api/import/v1`: how a tool brings a game from
 * another app into TeamStation, as its own OpenAPI document
 * (`/api/import/v1/openapi.json`) promises for as long as v1 is offered. It
 * speaks TeamStation's model and names no source. A signed-in session's
 * bearer token calls it, or a user API key holding `import`, which the key
 * ceiling asks for (`IMPORT_FAMILY`); each route then asks what the key's
 * owner may do now.
 *
 * Nothing here is found by a name, a number, a position or a date. A team, a
 * game and a player are named by their TeamStation ids; another app's id is
 * looked up whole (its system, kind and id); an id nobody holds is refused,
 * or, in a call that makes something, held by what the call makes.
 */
export interface ImportRouteOptions {
  /** Told each game an import wrote, as the scoring routes tell it. */
  onGameWritten?: (gameId: string) => void
  /** What an account may ask of the plays routes; the worker's own, by default. */
  limit?: ImportLimit
}

/** A game as v1 answers it. */
export interface ImportGameV1 {
  id: string
  homeTeamId: string
  awayTeamId: string
  startAt: string
  venue: string | null
  status: string
  importedFrom: unknown
  /**
   * True once the game's plays, its at-bat in progress or its lineups differ
   * from what its last import wrote.
   */
  changedSinceImport: boolean
}

/** The games named, as v1 answers them, in the order of `ids`. */
async function gamesOf(
  db: Kysely<Database>,
  ids: readonly string[]
): Promise<ImportGameV1[]> {
  if (ids.length === 0) return []
  const rows = await db
    .selectFrom('games as g')
    .select([
      'g.id',
      'g.home_team_id',
      'g.away_team_id',
      'g.start_at',
      'g.venue',
      'g.status',
      'g.imported_from'
    ])
    .select(
      sql<boolean>`
        g.imported_from is not null and (
          (select count(*) from events e where e."gameId" = g.id)
            <> coalesce((g.imported_from->>'plays')::int, -1)
          or coalesce(
            (select max(e."updatedAt") from events e where e."gameId" = g.id)
              > (g.imported_from->>'writtenAt')::timestamptz,
            false
          )
          -- The at-bat in progress is on the game row, not in its plays: a
          -- scoring post moves the game's scoring mutation, a lineup post
          -- its lineups, and a radar reading neither.
          or (
            g.imported_from ? 'mutation'
            and g.scoring_mutation is distinct from
              nullif(g.imported_from->'mutation', 'null'::jsonb)
          )
          or (
            g.imported_from ? 'lineups'
            and g.lineups_digest is distinct from g.imported_from->>'lineups'
          )
        )
      `.as('changed')
    )
    .where('g.id', 'in', ids)
    .execute()
  return ids.flatMap(id => {
    const row = rows.find(each => each.id === id)
    return row == null
      ? []
      : [
          {
            id: row.id,
            homeTeamId: row.home_team_id,
            awayTeamId: row.away_team_id,
            startAt: new Date(row.start_at).toISOString(),
            venue: row.venue,
            status: row.status,
            importedFrom: row.imported_from,
            changedSinceImport: row.changed
          }
        ]
  })
}

/** Whether the caller may score a game of these teams: v1's permission. */
async function mayScore(
  db: Kysely<Database>,
  actor: { userId: string; isAdmin: boolean },
  game: { home_team_id: string; away_team_id: string }
): Promise<boolean> {
  const scopes = await roleScopes(db, actor.userId, actor.isAdmin)
  return (
    canScore(scopes, game.home_team_id) || canScore(scopes, game.away_team_id)
  )
}

/** `?dryRun=1` (or `true`): replay and check, write nothing. */
function dryRunOf(req: Request): boolean {
  const raw = req.query.dryRun
  if (raw === undefined) return false
  if (raw === '1' || raw === 'true') return true
  if (raw === '0' || raw === 'false') return false
  throw badRequest('dryRun must be 1 or 0')
}

/** A refused play answers 422, naming the play, the action and the code. */
function refused(res: Response, error: unknown): boolean {
  if (!(error instanceof ImportRefusal)) return false
  res.status(422).json(error.toJSON())
  return true
}

const SIDES = ['away', 'home'] as const

/** How many ids `GET /people` looks up at once. */
const MAX_PEOPLE_ASKED = 100

function pathParam(value: string | string[] | undefined): string {
  if (typeof value !== 'string' || value === '') throw notFound()
  return value
}

export function importRoutes(
  db: Kysely<Database>,
  options: ImportRouteOptions = {}
): Router {
  const router = Router()
  const limit = options.limit ?? importLimit()

  router.get('/openapi.json', (_req, res) => {
    res.json(importOpenApiDocument())
  })

  router.get(
    '/games',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const { externalSystem, externalKind, externalId } = req.query
      if (
        typeof externalSystem !== 'string' ||
        typeof externalKind !== 'string' ||
        typeof externalId !== 'string' ||
        externalSystem === '' ||
        externalKind === '' ||
        externalId === ''
      )
        throw badRequest(
          'externalSystem, externalKind and externalId are required'
        )
      const held = await db
        .selectFrom('external_ids')
        .innerJoin('games', 'games.id', 'external_ids.entity_id')
        .select(['games.id', 'games.home_team_id', 'games.away_team_id'])
        .where('external_ids.entity_type', '=', 'game')
        .where('external_ids.system', '=', externalSystem)
        .where('external_ids.kind', '=', externalKind)
        .where('external_ids.external_id', '=', externalId)
        .execute()
      const scopes = await roleScopes(db, actor.userId, actor.isAdmin)
      const ids = held
        .filter(
          game =>
            canScore(scopes, game.home_team_id) ||
            canScore(scopes, game.away_team_id)
        )
        .map(game => game.id)
      res.json({ games: await gamesOf(db, ids) })
    })
  )

  router.post(
    '/games',
    requireActor,
    withAsync(async (req, res) => {
      const known = req.actor
      if (known == null) throw unauthorized()
      const actor = await currentActor(db, known)
      if (actor == null) throw unauthorized()
      const body = asCreateGameBody(req.body)
      const teams = await db
        .selectFrom('teams')
        .select(['id', 'kind', 'merged_into'])
        .where('id', 'in', [body.homeTeamId, body.awayTeamId])
        .execute()
      for (const id of [body.homeTeamId, body.awayTeamId]) {
        const team = teams.find(row => row.id === id)
        if (team == null) throw notFound(`No team ${id}`)
      }
      // The game is scheduled by a team with a schedule of its own that the
      // caller administers, as the schedule's batch does.
      let side: 'home' | 'away' | undefined
      for (const each of ['home', 'away'] as const) {
        const id = each === 'home' ? body.homeTeamId : body.awayTeamId
        const team = teams.find(row => row.id === id)
        if (team == null || team.kind === 'external') continue
        if (await canAdminister(db, actor, { kind: 'team', id })) {
          side = each
          break
        }
      }
      if (side == null)
        throw forbidden(
          "Only an admin of one of this game's teams, its division or its league may create it"
        )
      for (const team of teams)
        if (team.merged_into != null)
          throw conflict(`Team ${team.id} was merged into ${team.merged_into}`)
      const teamId = side === 'home' ? body.homeTeamId : body.awayTeamId
      const opponent = side === 'home' ? body.awayTeamId : body.homeTeamId
      const scheduled = await scheduleGames(db, {
        teamId,
        actor,
        exact: true,
        rows: [
          {
            opponent: { teamId: opponent },
            side,
            startAt: body.startAt,
            ...(body.venue === undefined ? {} : { venue: body.venue }),
            ...(body.status === undefined ? {} : { status: body.status }),
            ...(body.divisionId === undefined
              ? {}
              : { divisionId: body.divisionId }),
            ...(body.timezone === undefined ? {} : { timezone: body.timezone }),
            externalId: body.externalId
          }
        ]
      })
      const result = scheduled.results[0]
      if (result == null) throw badRequest('Not scheduled')
      if (result.result === 'error') {
        const { code, message } = result.error
        throw code === 'conflict'
          ? conflict(message, { code })
          : badRequest(message, { code })
      }
      if (result.result === 'updated' || result.result === 'created')
        tellGameWritten(options.onGameWritten, result.gameId)
      const [game] = await gamesOf(db, [result.gameId])
      res
        .status(result.result === 'created' ? 201 : 200)
        .json({ result: result.result, game })
    })
  )

  router.get(
    '/people',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const { externalSystem, externalKind } = req.query
      if (
        typeof externalSystem !== 'string' ||
        typeof externalKind !== 'string' ||
        externalSystem === '' ||
        externalKind === ''
      )
        throw badRequest('externalSystem and externalKind are required')
      const asked = externalIdsAsked(req.query.externalId)
      if (asked == null) throw badRequest('externalId is required')
      if (asked.length > MAX_PEOPLE_ASKED)
        throw badRequest(`Ask for at most ${MAX_PEOPLE_ASKED} externalIds`)
      const scopes = await roleScopes(db, actor.userId, actor.isAdmin)
      if (!scoresAnyTeam(scopes))
        throw forbidden(
          'Only someone who scores a team’s games may look up its people'
        )
      const matches = await usersByExternalId(
        db,
        asked,
        await visibleScopes(db, actor.userId, actor.isAdmin),
        actor.userId,
        externalSystem,
        externalKind
      )
      res.json({ people: await answered(db, asked, matches) })
    })
  )

  router.get(
    '/teams/:teamId/people',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const teamId = pathParam(req.params.teamId)
      const team = await db
        .selectFrom('teams')
        .select('id')
        .where('id', '=', teamId)
        .executeTakeFirst()
      if (team == null) throw notFound()
      const scopes = await roleScopes(db, actor.userId, actor.isAdmin)
      if (!canScore(scopes, teamId))
        throw forbidden(
          'Only someone who can score this team’s games may read its people'
        )
      res.json({ people: await teamPeople(db, teamId) })
    })
  )

  router.post(
    '/games/:gameId/people',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const gameId = pathParam(req.params.gameId)
      const body = asPeopleBody(req.body)
      const people = await ensureExternalGuests(db, actor, gameId, body.people)
      tellGameWritten(options.onGameWritten, gameId)
      res.json({ people })
    })
  )

  for (const method of ['put', 'post'] as const)
    router[method](
      '/games/:gameId/plays',
      requireActor,
      withAsync(async (req, res) => {
        const actor = req.actor
        if (actor == null) throw unauthorized()
        const gameId = pathParam(req.params.gameId)
        const dryRun = dryRunOf(req)
        const game = await db
          .selectFrom('games')
          .select(['home_team_id', 'away_team_id'])
          .where('id', '=', gameId)
          .executeTakeFirst()
        if (game == null) throw notFound()
        if (!(await mayScore(db, actor, game)))
          throw forbidden(
            'Only someone who can score this game may import its plays'
          )
        try {
          const answer = await limit.run(
            res,
            actor.userId,
            async () =>
              await importPlays(db, gameId, req.body, {
                dryRun,
                mode: method === 'put' ? 'replace' : 'append',
                userId: actor.userId,
                // Asked again of the locked row, as every scoring post is.
                authorize: async (trx, locked) => {
                  if (!(await mayScore(trx, actor, locked)))
                    throw forbidden(
                      'Only someone who can score this game may import its plays'
                    )
                }
              })
          )
          if (!dryRun) tellGameWritten(options.onGameWritten, gameId)
          res.json(answer)
        } catch (error) {
          if (!refused(res, error)) throw error
        }
      })
    )

  return router
}

/** Each id asked for, in order, with whose it is or nobody. */
async function answered(
  db: Kysely<Database>,
  asked: readonly string[],
  matches: ReadonlyArray<{ userId: string; externalIds: string[] }>
): Promise<
  Array<{ externalId: string; userId: string | null; gumboId: number | null }>
> {
  const users = new Map(
    matches.flatMap(match => match.externalIds.map(id => [id, match.userId]))
  )
  const rows =
    users.size === 0
      ? []
      : await db
          .selectFrom('gumbo_ids')
          .select(['user_id', 'gumbo_id'])
          .where('user_id', 'in', [...new Set(users.values())])
          .execute()
  const numbers = new Map(rows.map(row => [row.user_id, row.gumbo_id]))
  return asked.map(externalId => {
    const userId = users.get(externalId) ?? null
    return {
      externalId,
      userId,
      gumboId: userId == null ? null : (numbers.get(userId) ?? null)
    }
  })
}

/** A team's people as v1 answers them: each by user id, with his ids elsewhere. */
async function teamPeople(
  db: Kysely<Database>,
  teamId: string
): Promise<
  Array<{
    userId: string
    firstName: string | null
    lastName: string | null
    jersey: string | null
    isPlayer: boolean
    externalIds: Array<{ system: string; kind: string; id: string }>
  }>
> {
  const members = await db
    .selectFrom('memberships as m')
    .innerJoin('users as u', 'u.id', 'm.user_id')
    .select(['u.id', 'u.first_name', 'u.last_name', 'm.jersey', 'm.is_player'])
    .where('m.team_id', '=', teamId)
    .execute()
  const ids = members.map(member => member.id)
  const external =
    ids.length === 0
      ? []
      : await db
          .selectFrom('external_ids')
          .select(['entity_id', 'system', 'kind', 'external_id'])
          .where('entity_type', '=', 'user')
          .where('entity_id', 'in', ids)
          .execute()
  return members.map(member => ({
    userId: member.id,
    firstName: member.first_name,
    lastName: member.last_name,
    jersey: member.jersey,
    isPlayer: member.is_player,
    externalIds: external
      .filter(row => row.entity_id === member.id)
      .map(row => ({ system: row.system, kind: row.kind, id: row.external_id }))
  }))
}

/** A cleaner's answer, or its refusal as a 400. */
function cleaned<T>(clean: () => T): T {
  try {
    return clean()
  } catch (error) {
    throw badRequest(error instanceof Error ? error.message : String(error))
  }
}

/** `POST /games`: a game, found or made by its id in the source app. */
function asCreateGameBody(raw: unknown): {
  homeTeamId: string
  awayTeamId: string
  startAt: string
  venue?: string | null
  status?: 'scheduled' | 'cancelled'
  divisionId?: string
  timezone?: string
  externalId: { system: string; kind: string; id: string }
} {
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw))
    throw badRequest('The body must be an object')
  const body = raw as Record<string, unknown>
  const text = (key: string): string => {
    const value = body[key]
    if (typeof value !== 'string' || value === '')
      throw badRequest(`${key} is required`)
    return value
  }
  const externalId = cleaned(() =>
    asExternalIdAt(body.externalId, 'externalId')
  )
  if (
    body.status !== undefined &&
    body.status !== 'scheduled' &&
    body.status !== 'cancelled'
  )
    throw badRequest('status is scheduled or cancelled')
  if (
    body.venue !== undefined &&
    body.venue !== null &&
    typeof body.venue !== 'string'
  )
    throw badRequest('venue is a string or null')
  for (const key of ['divisionId', 'timezone'])
    if (body[key] !== undefined && typeof body[key] !== 'string')
      throw badRequest(`${key} is a string`)
  return {
    homeTeamId: text('homeTeamId'),
    awayTeamId: text('awayTeamId'),
    startAt: text('startAt'),
    ...(body.venue === undefined ? {} : { venue: body.venue }),
    ...(body.status === undefined ? {} : { status: body.status }),
    ...(body.divisionId === undefined
      ? {}
      : { divisionId: body.divisionId as string }),
    ...(body.timezone === undefined
      ? {}
      : { timezone: body.timezone as string }),
    externalId: {
      system: externalId.system,
      kind: externalId.kind,
      id: externalId.id
    }
  }
}

/** `POST /games/:gameId/people`: the source's players to seat as guests. */
function asPeopleBody(raw: unknown): {
  people: Array<{
    side: 'away' | 'home'
    externalId: { system: string; kind: string; id: string }
    firstName: string
    lastName: string
    jersey: string
  }>
} {
  const people = (raw as { people?: unknown } | null)?.people
  if (!Array.isArray(people)) throw badRequest('people must be a list')
  if (people.length > IMPORT_MAX.people)
    throw badRequest(`people takes at most ${IMPORT_MAX.people}`)
  return {
    people: people.map((person: unknown, i: number) => {
      const held = (person ?? {}) as Record<string, unknown>
      if (!SIDES.includes(held.side as 'away'))
        throw badRequest(`people[${i}].side is away or home`)
      const optional = (key: string): string => {
        const value = held[key]
        if (value === undefined) return ''
        if (typeof value !== 'string')
          throw badRequest(`people[${i}].${key} is a string`)
        return value
      }
      const externalId = cleaned(() =>
        asExternalIdAt(held.externalId, `people[${i}].externalId`)
      )
      return {
        side: held.side as 'away' | 'home',
        externalId,
        firstName: optional('firstName'),
        lastName: optional('lastName'),
        jersey: optional('jersey')
      }
    })
  }
}
