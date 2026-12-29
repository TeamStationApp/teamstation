import type { Request, Router } from 'express'
import type { Kysely } from 'kysely'

import { badRequest, unauthorized } from '../../common/errors'
import { draftStates } from '../../common/leagueDrafts'
import { requestBody } from '../assessments/service'
import type { Actor } from '../auth/sessions'
import type { Database } from '../db/database'
import { listDrafts, pollDraftBoard } from '../drafts/board'
import { readDraftChoices } from '../drafts/choices'
import { readDraftDivisions } from '../drafts/divisions'
import { placementAction } from '../drafts/publication'
import { createDraft, editDraftSetup, previewImport } from '../drafts/setup'
import { changeDraftState, confirmPick } from '../drafts/turns'
import type { SpaceSettings } from '../media/spacesHls'
import { requireActor } from '../middleware/withAuth'
import { withAsync } from '../middleware/withErrors'
import { seasonAsked, valuesAmong } from './divisions'

export function registerLeagueDraftRoutes(
  router: Router,
  db: Kysely<Database>,
  space: SpaceSettings
): void {
  const collection = '/leagues/:leagueId/drafts'
  const record = collection + '/:draftId'
  const ctx = (
    req: Request
  ): { actor: Actor; leagueId: string; id: string } => {
    if (req.actor == null) throw unauthorized()
    return {
      actor: req.actor,
      leagueId: String(req.params.leagueId),
      id: String(req.params.draftId)
    }
  }
  router.get(
    collection,
    requireActor,
    withAsync(async (req, res) => {
      const { actor, leagueId } = ctx(req)
      const states = valuesAmong(req.query.state, 'state', draftStates)
      const season = seasonAsked(req.query.season)
      res.json(await listDrafts(db, actor, leagueId, states, season))
    })
  )
  router.post(
    collection,
    requireActor,
    withAsync(async (req, res) => {
      const { actor, leagueId } = ctx(req)
      res
        .status(201)
        .json(await createDraft(db, actor, leagueId, requestBody(req.body)))
    })
  )
  router.get(
    record,
    requireActor,
    withAsync(async (req, res) => {
      const { actor, leagueId, id } = ctx(req)
      res.json(await pollDraftBoard(db, actor, leagueId, id, req.query.since))
    })
  )
  router.get(
    record + '/choices',
    requireActor,
    withAsync(async (req, res) => {
      const { actor, leagueId, id } = ctx(req)
      const { kind } = req.query
      if (kind !== 'team' && kind !== 'player')
        throw badRequest('Choose team or player')
      res.json(await readDraftChoices(db, actor, space, leagueId, id, kind))
    })
  )
  router.get(
    record + '/divisions',
    requireActor,
    withAsync(async (req, res) => {
      const { actor, leagueId, id } = ctx(req)
      res.json(await readDraftDivisions(db, actor, space, leagueId, id))
    })
  )
  router.patch(
    record,
    requireActor,
    withAsync(async (req, res) => {
      const { actor, leagueId, id } = ctx(req)
      res.json(
        await editDraftSetup(db, actor, leagueId, id, requestBody(req.body))
      )
    })
  )
  for (const [suffix, handle] of [
    ['/import-preview', previewImport],
    ['/state', changeDraftState],
    ['/picks', confirmPick]
  ] as const) {
    router.post(
      record + suffix,
      requireActor,
      withAsync(async (req, res) => {
        const { actor, leagueId, id } = ctx(req)
        res.json(await handle(db, actor, leagueId, id, requestBody(req.body)))
      })
    )
  }
  for (const [suffix, mode, confirm] of [
    ['/publication/preview', 'publish', false],
    ['/publication/commit', 'publish', true],
    ['/announcements/preview', 'announce', false],
    ['/announcements/send', 'announce', true]
  ] as const) {
    router.post(
      record + suffix,
      requireActor,
      withAsync(async (req, res) => {
        const { actor, leagueId, id } = ctx(req)
        res.json(
          await placementAction(
            db,
            actor,
            leagueId,
            id,
            mode,
            confirm ? requestBody(req.body) : undefined
          )
        )
      })
    )
  }
}
