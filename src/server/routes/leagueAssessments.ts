import type { Request, Router } from 'express'
import type { Kysely } from 'kysely'

import { badRequest, forbidden, unauthorized } from '../../common/errors'
import {
  assessmentStates,
  type CoverageFilter,
  type ResultQuery
} from '../../common/leagueAssessments'
import { commitEnrollment, previewEnrollment } from '../assessments/enrollment'
import { assessmentCsv } from '../assessments/export'
import { readAssessmentPeople } from '../assessments/people'
import { leaguePlayerRegistration } from '../assessments/playerRegistrations'
import {
  listAssessments,
  pollAssessmentResults,
  readAssessment,
  readAssessmentResults
} from '../assessments/results'
import {
  addFromSeason,
  autoNumber,
  changeParticipant,
  createAssessment,
  requestBody,
  saveEntry,
  saveInclusion,
  saveRubric,
  updateAssessment
} from '../assessments/service'
import type { Actor } from '../auth/sessions'
import { atomic } from '../db/atomic'
import type { Database } from '../db/database'
import { withRolesRead } from '../db/readOnce'
import type { SpaceSettings } from '../media/spacesHls'
import { requireActor } from '../middleware/withAuth'
import { withAsync } from '../middleware/withErrors'
import { seasonAsked, valuesAmong } from './divisions'

const ctx = (req: Request): { actor: Actor; leagueId: string; id: string } => {
  if (req.actor == null) throw unauthorized()
  return {
    actor: req.actor,
    leagueId: String(req.params.leagueId),
    id: String(req.params.assessmentId)
  }
}

function exportOptions(req: Request): ResultQuery {
  const { coverage, search, sort, mine, descending } = req.query
  if (
    coverage != null &&
    (typeof coverage !== 'string' ||
      !['all', 'unrated', 'partial', 'complete'].includes(coverage))
  )
    throw badRequest('Unknown coverage filter')
  return {
    coverage: coverage as CoverageFilter | undefined,
    search: typeof search === 'string' ? search : undefined,
    sort: typeof sort === 'string' ? sort : undefined,
    mine: mine === '1' ? req.actor?.userId : undefined,
    descending: descending === '1'
  }
}

/** The most players one results read may be narrowed to. */
export const RESULT_PLAYERS_MAX = 500

/**
 * The `player` filter on the results collection, repeated for several:
 * undefined when it is left out, so the answer stays the whole assessment.
 */
export function resultPlayers(
  value: unknown,
  format: unknown
): string[] | undefined {
  if (value === undefined) return undefined
  const ids = Array.isArray(value) ? value : [value]
  if (ids.length === 0 || ids.some(id => typeof id !== 'string' || id === ''))
    throw badRequest('Choose each player by id')
  if (ids.length > RESULT_PLAYERS_MAX)
    throw badRequest(
      'Choose at most ' + RESULT_PLAYERS_MAX + ' players at a time'
    )
  if (format != null && format !== 'json')
    throw badRequest('The player filter answers JSON only, not CSV')
  return [...new Set(ids as string[])]
}

/** Whether the results are narrowed to the caller's own readings. */
export function resultsMine(value: unknown, format: unknown): boolean {
  if (value === undefined) return false
  if (value !== 'me') throw badRequest('An assessor filter can only be me')
  if (format != null && format !== 'json')
    throw badRequest('The assessor filter answers JSON only, not CSV')
  return true
}

export function registerLeagueAssessmentRoutes(
  router: Router,
  db: Kysely<Database>,
  space: SpaceSettings
): void {
  const registration = '/leagues/:leagueId/player-registrations/:userId'
  for (const method of ['get', 'put'] as const) {
    router[method](
      registration,
      requireActor,
      withAsync(async (req, res) => {
        const { actor, leagueId } = ctx(req)
        res.setHeader('Cache-Control', 'private, no-store')
        res.json(
          await leaguePlayerRegistration(
            db,
            actor,
            leagueId,
            String(req.params.userId),
            method === 'put' ? requestBody(req.body) : undefined,
            method === 'get' && req.query.include === 'player'
          )
        )
      })
    )
  }
  const collection = '/leagues/:leagueId/assessments'
  const record = collection + '/:assessmentId'
  router.post(
    record + '/enrollment/preview',
    requireActor,
    withAsync(async (req, res) => {
      const { actor, leagueId, id } = ctx(req)
      res.json(
        await previewEnrollment(
          db,
          actor,
          leagueId,
          id,
          requestBody(req.body).rows
        )
      )
    })
  )
  router.post(
    record + '/enrollment/commit',
    requireActor,
    withAsync(async (req, res) => {
      const { actor, leagueId, id } = ctx(req)
      res.json(
        await commitEnrollment(db, actor, leagueId, id, requestBody(req.body))
      )
    })
  )
  router.get(
    collection,
    requireActor,
    withAsync(async (req, res) => {
      const { actor, leagueId } = ctx(req)
      const states = valuesAmong(req.query.state, 'state', assessmentStates)
      const season = seasonAsked(req.query.season)
      // One short transaction, so the access check's roles are read once
      // (`withRolesRead` holds only on a transaction, never the shared pool).
      res.json(
        await atomic(
          db,
          async trx =>
            await withRolesRead(
              trx,
              async () =>
                await listAssessments(trx, actor, leagueId, states, season)
            )
        )
      )
    })
  )
  router.post(
    collection,
    requireActor,
    withAsync(async (req, res) => {
      const { actor, leagueId } = ctx(req)
      res
        .status(201)
        .json(
          await createAssessment(db, actor, leagueId, requestBody(req.body))
        )
    })
  )
  router.get(
    record,
    requireActor,
    withAsync(async (req, res) => {
      const { actor, leagueId, id } = ctx(req)
      res.json(await readAssessment(db, actor, leagueId, id))
    })
  )
  router.patch(
    record,
    requireActor,
    withAsync(async (req, res) => {
      const { actor, leagueId, id } = ctx(req)
      res.json(
        await updateAssessment(db, actor, leagueId, id, requestBody(req.body))
      )
    })
  )
  router.put(
    record + '/rubric',
    requireActor,
    withAsync(async (req, res) => {
      const { actor, leagueId, id } = ctx(req)
      res.json(await saveRubric(db, actor, leagueId, id, requestBody(req.body)))
    })
  )
  router.post(
    record + '/numbering',
    requireActor,
    withAsync(async (req, res) => {
      const { actor, leagueId, id } = ctx(req)
      res.json(
        await autoNumber(db, actor, leagueId, id, requestBody(req.body).version)
      )
    })
  )
  router.post(
    record + '/season-players',
    requireActor,
    withAsync(async (req, res) => {
      const { actor, leagueId, id } = ctx(req)
      res.json(
        await addFromSeason(db, actor, leagueId, id, requestBody(req.body))
      )
    })
  )
  for (const kind of ['players', 'assessors'] as const) {
    for (const method of ['put', 'delete'] as const) {
      router[method](
        `${record}/${kind}/:userId`,
        requireActor,
        withAsync(async (req, res) => {
          const { actor, leagueId, id } = ctx(req)
          res.json(
            await changeParticipant(
              db,
              actor,
              leagueId,
              id,
              kind,
              String(req.params.userId),
              method === 'delete',
              requestBody(req.body)
            )
          )
        })
      )
    }
  }
  router.put(
    record + '/entries/:playerId/:ratingId',
    requireActor,
    withAsync(async (req, res) => {
      const { actor, leagueId, id } = ctx(req)
      res.json(
        await saveEntry(
          db,
          actor,
          leagueId,
          id,
          String(req.params.playerId),
          String(req.params.ratingId),
          requestBody(req.body)
        )
      )
    })
  )
  router.put(
    record + '/inclusions/:playerId/:assessorId',
    requireActor,
    withAsync(async (req, res) => {
      const { actor, leagueId, id } = ctx(req)
      res.json(
        await saveInclusion(
          db,
          actor,
          leagueId,
          id,
          String(req.params.playerId),
          String(req.params.assessorId),
          requestBody(req.body)
        )
      )
    })
  )
  router.get(
    record + '/people',
    requireActor,
    withAsync(async (req, res) => {
      const { actor, leagueId, id } = ctx(req)
      const { role } = req.query
      if (role !== 'player' && role !== 'assessor')
        throw badRequest('Choose player or assessor')
      res.json(await readAssessmentPeople(db, actor, space, leagueId, id, role))
    })
  )
  router.get(
    record + '/results',
    requireActor,
    withAsync(async (req, res) => {
      const { actor, leagueId, id } = ctx(req)
      const { format, since } = req.query
      const players = resultPlayers(req.query.player, format)
      const mine = resultsMine(req.query.assessor, format)
      if (format === 'csv' || format === 'csv-json') {
        if (since !== undefined)
          throw badRequest('since answers JSON only, not CSV')
        const results = await readAssessmentResults(db, actor, leagueId, id)
        if (!results.assessment.canAdmin)
          throw forbidden(
            'Only the league administrator can export these results'
          )
        const column = req.query.column
        const columns =
          column == null ? undefined : Array.isArray(column) ? column : [column]
        if (columns?.some(value => typeof value !== 'string') === true)
          throw badRequest('Invalid result column')
        const csv = assessmentCsv(
          results,
          exportOptions(req),
          columns as string[] | undefined
        )
        if (format === 'csv-json') res.json({ csv })
        else res.attachment('assessment-results.csv').type('text/csv').send(csv)
      } else {
        if (format != null && format !== 'json')
          throw badRequest('Choose JSON or CSV')
        res.json(
          await pollAssessmentResults(
            db,
            actor,
            leagueId,
            id,
            since,
            players,
            mine ? actor.userId : undefined
          )
        )
      }
    })
  )
}
