import { isDeepStrictEqual } from 'node:util'

import { asEither, asObject, asString } from 'cleaners'
import { type Request, Router } from 'express'
import { type Kysely, sql } from 'kysely'

import { asAccountEmail, asAccountName } from '../../common/accountSettings'
import {
  badRequest,
  conflict,
  forbidden,
  unauthorized,
  unavailable
} from '../../common/errors'
import {
  asCalendarDate,
  asCreateGroup,
  asGroupKind,
  asGroupRef,
  asTimezone,
  calendarDateText,
  type GroupRef,
  isRecord
} from '../../common/groupCreation'
import { asParentActions } from '../../common/groupLinks'
import { asHardHitChoice, asHardHitMph } from '../../common/hardHit'
import { isId } from '../../common/idPrefixes'
import { asLeagueAgeCutoff } from '../../common/leagueAge'
import { asLocality } from '../../common/locality'
import type {
  GuardianTerms,
  RelationshipInvitation
} from '../../common/notifications'
import { asCatalogId, catalogPicture } from '../../common/pictureCatalog'
import { asPlayerNamePrivacy } from '../../common/playerNamePrivacy'
import { asPlayingTimeRules } from '../../common/playingTimeRules'
import type { PublicGroup } from '../../common/publicGroups'
import { asRoleFlags } from '../../common/roles'
import { checkStoredGameRules, sameJson } from '../../common/servedGameRules'
import { asUserId } from '../../common/userId'
import { adminScopes, roleScopes, visibleScopes } from '../access'
import type { Actor } from '../auth/sessions'
import { lockKeys } from '../db/advisoryLocks'
import { atomic } from '../db/atomic'
import type { Database } from '../db/database'
import type { GuardianInvitation } from '../email/sendMail'
import { teamHasParent } from '../gameRules/chain'
import { noteUnlockedGamesBelow } from '../gameRules/unlockedGames'
import { createGroup } from '../groups/createGroup'
import { setFollow } from '../groups/follows'
import { storeGroupPhoto } from '../groups/groupPhoto'
import { isGuardianRequest } from '../groups/guardianLimits'
import {
  type OwnershipChoice,
  ownershipPreflight
} from '../groups/ownershipPreflight'
import { endParticipation, recordParentChange } from '../groups/participation'
import { publicNames, teamsFormattedBy } from '../groups/playerNamePrivacy'
import {
  discoverGroups,
  groupBrief,
  groupDetail,
  publicGroup,
  teamBrief
} from '../groups/publicSummary'
import {
  type RelatedAnchor,
  relatedTeams,
  teamRowExtras
} from '../groups/relatedTeams'
import { applyParents, previewParents } from '../groups/relationships'
import {
  type Clock,
  createRelationshipRequest,
  decideRelationshipRequest,
  oweGuardianMail,
  realClock,
  relationshipRequestForUpdate,
  type SentRequest,
  withdrawRelationshipRequest
} from '../groups/requests'
import {
  adminRecipients,
  currentActor,
  requireGroupAdmin
} from '../groups/rights'
import type { AddedMail } from '../invites/grants'
import { setScopeRoles } from '../invites/people'
import {
  addPersonByAddress,
  ensurePersonLink,
  personTerms
} from '../invites/personRequests'
import { coordinateColumns } from '../location/places'
import type { MediaContext } from '../media/mediaContext'
import { releaseReplacedPicture } from '../media/republishImages'
import { requireActor } from '../middleware/withAuth'
import { withAsync } from '../middleware/withErrors'
import { completionNotice } from '../notifications/completionNotice'
import { gamesAround, rewriteTeamBoards } from '../scoreboard/gameSource'
import type { ScoreboardStore } from '../scoreboard/scoreboardStore'
import { supersedeDatedRequests } from '../seasons/dates'
import {
  refuseSeasonConflict,
  withDivisionConflict
} from '../seasons/divisionConflict'
import { leagueDivisionGroups } from '../seasons/seasons'
import { notifyLiveGamesRenamed } from '../socket/gameChanges'
import { groupScopeIds, noteScopeChange } from '../socket/syncRevision'
import { wakeGameStats } from '../statsBuilder/request'
import { followMerges } from '../teams/followMerges'
import { outsideSpoken } from '../users/readerNames'
import { inviteUrl } from './invites'
import { registerLeagueAssessmentRoutes } from './leagueAssessments'
import { registerLeagueDraftRoutes } from './leagueDrafts'
import { publicGamesRoute } from './publicGames'

function clean<T>(fn: (raw: unknown) => T, raw: unknown): T {
  try {
    return fn(raw)
  } catch (error) {
    if (error instanceof TypeError) throw badRequest(error.message)
    throw error
  }
}
function actorOf(req: Request): Actor {
  if (req.actor == null) throw unauthorized()
  return req.actor
}
async function invitation(
  db: Kysely<Database>,
  raw: unknown,
  userId?: string
): Promise<RelationshipInvitation> {
  if (
    !isRecord(raw) ||
    typeof raw.idempotencyKey !== 'string' ||
    raw.idempotencyKey.length < 8 ||
    raw.idempotencyKey.length > 120
  )
    throw badRequest('Sending needs a retry key')
  if (raw.kind === 'membership' || raw.kind === 'videographer') {
    if (userId == null) throw unauthorized()
    return {
      terms: {
        kind: raw.kind,
        teamId: clean(asString, raw.teamId),
        userId
      },
      idempotencyKey: raw.idempotencyKey
    }
  }
  if (raw.kind === 'guardian')
    return {
      sender: raw.sender == null ? undefined : clean(asGroupRef, raw.sender),
      terms: await guardianTerms(db, raw.playerUserId, raw.guardian),
      idempotencyKey: raw.idempotencyKey
    }
  const sender = clean(asGroupRef, raw.sender)
  if (raw.kind === 'parent') {
    const actions = clean(asParentActions, raw.actions)
    let preview
    const held =
      userId == null
        ? null
        : await db
            .selectFrom('creation_idempotency')
            .select('response')
            .where('user_id', '=', userId)
            .where('key', '=', raw.idempotencyKey)
            .executeTakeFirst()
    const original =
      held == null
        ? null
        : await db
            .selectFrom('group_requests')
            .select('terms')
            .where('id', '=', (held.response as { id: string }).id)
            .executeTakeFirst()
    const terms = original?.terms as RelationshipInvitation['terms'] | undefined
    if (terms?.kind === 'parent') preview = { ...terms.preview, actions }
    else {
      preview = await previewParents(db, actions)
      if (
        raw.expected != null &&
        !isDeepStrictEqual(raw.expected, preview.expected)
      )
        throw conflict(
          'The parent relationships changed. Review the updated preview before sending.'
        )
    }
    return {
      sender,
      terms: { kind: 'parent', preview },
      confirmBoth: raw.confirmBoth === true,
      idempotencyKey: raw.idempotencyKey
    }
  }
  if (raw.kind === 'participation') {
    if (typeof raw.teamId !== 'string' || typeof raw.divisionId !== 'string')
      throw badRequest('Choose a division and team')
    const division = await db
      .selectFrom('divisions')
      .select(['starts_on', 'ends_on', 'timezone'])
      .where('id', '=', raw.divisionId)
      .executeTakeFirst()
    if (division == null) throw badRequest('Choose an existing division')
    return {
      sender,
      terms: {
        kind: 'participation',
        teamId: raw.teamId,
        divisionId: raw.divisionId,
        range: {
          startsOn: calendarDateText(division.starts_on),
          endsOn: calendarDateText(division.ends_on),
          timezone: division.timezone
        }
      },
      confirmBoth: raw.confirmBoth === true,
      idempotencyKey: raw.idempotencyKey
    }
  }
  if (raw.kind === 'person') {
    if (
      typeof raw.recipientEmail !== 'string' ||
      (raw.admin !== undefined && typeof raw.admin !== 'boolean')
    )
      throw badRequest('Choose a recipient email and roles')
    return {
      sender,
      terms: await personTerms(
        db,
        sender,
        raw.recipientEmail,
        raw.admin === true,
        clean(asRoleFlags, raw.flags ?? [])
      ),
      confirmBoth: raw.confirmBoth === true,
      idempotencyKey: raw.idempotencyKey
    }
  }
  if (
    raw.kind === 'promotion' &&
    typeof raw.teamId === 'string' &&
    (typeof raw.recipientEmail === 'string' ||
      typeof raw.recipientUserId === 'string')
  ) {
    if (raw.recipientEmail != null && raw.recipientUserId != null)
      throw badRequest('Choose one recipient')
    let recipientUserId =
      raw.recipientUserId == null
        ? undefined
        : clean(asUserId, raw.recipientUserId)
    if (raw.recipientEmail != null) {
      const recipient = await db
        .selectFrom('user_emails')
        .innerJoin('users', 'users.id', 'user_emails.user_id')
        .select('users.id')
        .where(
          sql<string>`lower(email)`,
          '=',
          clean(asAccountEmail, raw.recipientEmail)
        )
        .where('verified_at', 'is not', null)
        .where('users.login_enabled', '=', true)
        .where('users.disabled_at', 'is', null)
        .where('users.merged_into', 'is', null)
        .executeTakeFirst()
      if (recipient == null)
        throw badRequest(
          'Ask this person to sign in and verify their email before inviting them to administer the team'
        )
      recipientUserId = recipient.id
    }
    if (recipientUserId == null) throw badRequest('Choose a valid recipient')
    return {
      sender,
      terms: {
        kind: 'promotion',
        teamId: raw.teamId,
        recipientUserId
      },
      confirmBoth: raw.confirmBoth === true,
      idempotencyKey: raw.idempotencyKey
    }
  }
  throw badRequest(
    'Choose parent, participation, promotion, person or guardian invitation'
  )
}

const asGuardianInput = asEither(
  asObject({ userId: asUserId }),
  asObject({ email: asAccountEmail })
)

/**
 * Who is asked to be a player's guardian. An address that a signing-in
 * account has verified names that account, and keeps the address the
 * invitation is mailed to; any other address waits for whoever verifies it.
 */
async function guardianTerms(
  db: Kysely<Database>,
  playerUserId: unknown,
  guardian: unknown
): Promise<GuardianTerms> {
  const player = clean(asUserId, playerUserId)
  const named = clean(asGuardianInput, guardian)
  if ('userId' in named)
    return { kind: 'guardian', playerUserId: player, guardian: named }
  const account = await db
    .selectFrom('user_emails')
    .innerJoin('users', 'users.id', 'user_emails.user_id')
    .select('users.id')
    .where(sql<string>`lower(email)`, '=', named.email)
    .where('verified_at', 'is not', null)
    .where('users.login_enabled', '=', true)
    .where('users.disabled_at', 'is', null)
    .where('users.merged_into', 'is', null)
    .executeTakeFirst()
  return {
    kind: 'guardian',
    playerUserId: player,
    guardian:
      account == null ? named : { userId: account.id, email: named.email }
  }
}

/** `relatedTeam` and `relatedDivision`, each at most once, or nothing asked. */
function relatedAnchorAsked(
  query: Request['query']
): RelatedAnchor | undefined {
  const one = (name: 'relatedTeam' | 'relatedDivision'): string | undefined => {
    const value = query[name]
    if (value == null) return undefined
    if (typeof value !== 'string' || value === '' || value.length > 120)
      throw badRequest(`${name} must be one id`)
    return value
  }
  const teamId = one('relatedTeam')
  const divisionId = one('relatedDivision')
  if (teamId == null && divisionId == null) return undefined
  return {
    ...(teamId == null ? {} : { teamId }),
    ...(divisionId == null ? {} : { divisionId })
  }
}

/** Mount before the compatible private team/division collection routers. */
export function groupRoutes(
  db: Kysely<Database>,
  media: MediaContext,
  clock: Clock = realClock,
  personMail?: {
    publicUrl?: string
    sendInvite: (
      email: string,
      invitation: { scopeName: string; invitedBy: string; link: string }
    ) => Promise<void>
    sendGuardianInvite?: (
      email: string,
      invitation: GuardianInvitation
    ) => Promise<void>
    sendAdded?: AddedMail['sendAdded']
  },
  /** The live boards a privacy change writes again. */
  scoreboard?: {
    store: ScoreboardStore
    log: (message: string) => void
  }
): Router {
  const router = Router()
  registerLeagueAssessmentRoutes(router, db, media.space)
  registerLeagueDraftRoutes(router, db, media.space)
  const deliverPerson = async (
    request: Awaited<ReturnType<typeof createRelationshipRequest>>
  ): Promise<void> => {
    const terms = request.terms as RelationshipInvitation['terms']
    if (terms.kind === 'guardian') {
      await deliverGuardian(request, terms)
      return
    }
    if (terms.kind !== 'person') return
    const invite = await ensurePersonLink(db, request)
    if (personMail == null) return
    if (
      terms.recipientUserId != null &&
      (await db
        .selectFrom('user_emails')
        .select('id')
        .where('user_id', '=', terms.recipientUserId)
        .where(sql<string>`lower(email)`, '=', terms.recipientEmail)
        .where('verified_at', 'is not', null)
        .executeTakeFirst()) == null
    )
      return
    const sender = await db
      .selectFrom('users')
      .select('display_name')
      .where('id', '=', request.sender_id)
      .executeTakeFirstOrThrow()
    const group = await publicGroup(db, terms.scope, media.space)
    await personMail.sendInvite(terms.recipientEmail, {
      scopeName: group.name,
      invitedBy: sender.display_name,
      link: inviteUrl(personMail.publicUrl, invite.code)
    })
  }
  /**
   * A guardian invitation addressed by email, a team's or a guardian's, is
   * mailed, linking to the notification, which is where it is accepted.
   * Requests, and invitations to an account by id, wait in the inbox alone.
   */
  const deliverGuardian = async (
    request: Awaited<ReturnType<typeof createRelationshipRequest>>,
    terms: GuardianTerms
  ): Promise<void> => {
    const email = terms.guardian.email
    if (
      personMail?.sendGuardianInvite == null ||
      email == null ||
      isGuardianRequest(request)
    )
      return
    const sender = await db
      .selectFrom('users')
      .select('display_name')
      .where('id', '=', request.sender_id)
      .executeTakeFirstOrThrow()
    const team =
      request.sender_scope_id == null
        ? undefined
        : await db
            .selectFrom('teams')
            .select('name')
            .where('id', '=', request.sender_scope_id)
            .executeTakeFirstOrThrow()
    const player = await db
      .selectFrom('users')
      .select([
        'id',
        'first_name as firstName',
        'last_name as lastName',
        'display_name as displayName'
      ])
      .where('id', '=', terms.playerUserId)
      .executeTakeFirstOrThrow()
    const base = (personMail.publicUrl ?? '').replace(/\/$/, '')
    await personMail.sendGuardianInvite(email, {
      playerName: (
        await outsideSpoken(
          async () =>
            await publicNames(db, [
              {
                person: player,
                teamId:
                  request.sender_scope_type === 'team'
                    ? request.sender_scope_id
                    : undefined
              }
            ])
        )
      ).get(player.id)!,
      ...(team == null ? {} : { teamName: team.name }),
      invitedBy: sender.display_name,
      link: `${base}/notifications/${encodeURIComponent(request.id)}`
    })
  }
  router.get(
    '/node/ownership-preflight',
    requireActor,
    withAsync(async (req, res) => {
      const actor = await currentActor(db, actorOf(req))
      if (!actor.isAdmin) throw forbidden()
      res.json(await ownershipPreflight(db, { dryRun: true }))
    })
  )
  router.post(
    '/node/ownership-preflight',
    requireActor,
    withAsync(async (req, res) => {
      const actor = await currentActor(db, actorOf(req))
      if (!actor.isAdmin) throw forbidden()
      const choices: OwnershipChoice[] = []
      if (req.body?.choices != null) {
        if (!Array.isArray(req.body.choices))
          throw badRequest(
            'Choose management parents for each conflicting team'
          )
        for (const row of req.body.choices) {
          if (
            !isRecord(row) ||
            typeof row.teamId !== 'string' ||
            !Array.isArray(row.parentDivisionIds) ||
            row.parentDivisionIds.some(id => typeof id !== 'string')
          )
            throw badRequest('Invalid parent choice')
          choices.push({
            teamId: row.teamId,
            parentDivisionIds: row.parentDivisionIds as string[]
          })
        }
      }
      // The replaced administrators are announced as its last statements.
      const report = await atomic(db, async trx => {
        await lockKeys(trx, [
          'creation:ownership-cutover',
          'creation:parent-graph'
        ])
        const fresh = await currentActor(trx, actor)
        if (!fresh.isAdmin) throw forbidden()
        if (req.body?.administrators != null) {
          if (!Array.isArray(req.body.administrators))
            throw badRequest('Invalid administrator replacements')
          for (const replacement of req.body.administrators) {
            const ref = clean(asGroupRef, replacement?.group)
            const replacementUserId = clean(asUserId, replacement?.userId)
            await setScopeRoles(
              trx,
              ref.kind,
              ref.id,
              replacementUserId,
              { admin: true, flags: [] },
              actor.userId
            )
          }
        }
        if (req.body?.custodians != null) {
          if (!Array.isArray(req.body.custodians))
            throw badRequest('Invalid placeholder custodians')
          for (const selection of req.body.custodians) {
            const ref = clean(asGroupRef, selection?.custodian)
            if (typeof selection?.teamId !== 'string')
              throw badRequest('Choose a placeholder team')
            await requireGroupAdmin(trx, fresh, ref)
            const team = await trx
              .selectFrom('teams')
              .select('kind')
              .where('id', '=', selection.teamId)
              .where('merged_into', 'is', null)
              .executeTakeFirst()
            if (team?.kind !== 'external')
              throw badRequest('Custody applies only to placeholder teams')
            if (
              ref.kind === 'team' &&
              (
                await trx
                  .selectFrom('teams')
                  .select('kind')
                  .where('id', '=', ref.id)
                  .executeTakeFirstOrThrow()
              ).kind !== 'full'
            )
              throw badRequest('Choose a full-team custodian')
            await trx
              .updateTable('teams')
              .set({ custodian_type: ref.kind, custodian_id: ref.id })
              .where('id', '=', selection.teamId)
              .execute()
          }
        }
        const result = await ownershipPreflight(trx, { dryRun: false, choices })
        if (!result.ready)
          throw conflict(
            'Resolve administrator, custodian and lineage conflicts before enabling management',
            result
          )
        return result
      })
      res.json(report)
    })
  )
  router.use(
    withAsync(async (req, res, next) => {
      const creation =
        req.method === 'POST' &&
        (/^\/(leagues|divisions)\/?$/i.test(req.path) ||
          (/^\/teams\/?$/i.test(req.path) && req.body?.idempotencyKey != null))
      const relationship =
        req.method === 'POST' &&
        /^\/(parent-previews|relationship-requests(?:\/[^/]+\/(?:accept|decline|withdraw|resend))?)\/?$/i.test(
          req.path
        )
      const settings =
        req.method === 'PUT' &&
        /^\/(parent-links|groups\/(?:league|division|team)\/[^/]+)\/?$/i.test(
          req.path
        )
      const competition =
        req.method === 'DELETE' &&
        /^\/divisions\/[^/]+\/memberships\/[^/]+\/?$/i.test(req.path)
      // Retained team/division routes continue operating during an unresolved
      // cutover; only these new graph-dependent method/path pairs need it.
      if (!creation && !relationship && !settings && !competition) {
        next()
        return
      }
      const ready = await db
        .selectFrom('system_settings')
        .select('value')
        .where('key', '=', 'creation.hierarchyReady')
        .executeTakeFirst()
      if (ready?.value !== true) {
        const report = await ownershipPreflight(db, { dryRun: false })
        if (!report.ready)
          throw unavailable(
            'A node administrator must finish organization setup before using creation and linking'
          )
      }
      next()
    })
  )

  router.get(
    '/me/groups',
    requireActor,
    withAsync(async (req, res) => {
      const actor = await currentActor(db, actorOf(req))
      if (req.query.role != null) {
        if (req.query.role !== 'admin')
          throw badRequest('role must be admin when provided')
        // What this person administers by their own roles and what those
        // carry down. A node administrator's reach over everything is not
        // a list anybody can choose from, so it is not widened here.
        const scopes = await adminScopes(db, actor.userId, false)
        res.json([
          ...(await discoverGroups(
            db,
            'league',
            '',
            media.space,
            [...scopes.leagueIds],
            null
          )),
          ...(await discoverGroups(
            db,
            'division',
            '',
            media.space,
            [...scopes.divisionIds],
            null
          )),
          ...(await discoverGroups(
            db,
            'team',
            '',
            media.space,
            [...scopes.teamIds],
            null
          ))
        ])
        return
      }
      const roles = await roleScopes(db, actor.userId, actor.isAdmin)
      const visible = await visibleScopes(db, actor.userId, actor.isAdmin)
      const members = await db
        .selectFrom('league_members')
        .select('league_id')
        .where('user_id', '=', actor.userId)
        .execute()
      const leagues = new Set([
        ...members.map(row => row.league_id),
        ...Object.values(roles).flatMap(scope =>
          typeof scope === 'boolean' ? [] : [...scope.leagueIds]
        )
      ])
      res.json([
        ...(await discoverGroups(
          db,
          'league',
          '',
          media.space,
          actor.isAdmin ? undefined : [...leagues],
          null
        )),
        ...(await discoverGroups(
          db,
          'division',
          '',
          media.space,
          actor.isAdmin ? undefined : [...visible.divisionIds],
          null
        )),
        ...(await discoverGroups(
          db,
          'team',
          '',
          media.space,
          actor.isAdmin ? undefined : [...visible.teamIds],
          null
        ))
      ])
    })
  )
  router.get(
    '/me/follows',
    requireActor,
    withAsync(async (req, res) => {
      const actor = await currentActor(db, actorOf(req))
      const rows = await db
        .selectFrom('follows')
        .select(['group_type', 'group_id'])
        .where('user_id', '=', actor.userId)
        .orderBy('created_at')
        .execute()
      const groups: PublicGroup[] = []
      const seen = new Set<string>()
      for (const row of rows) {
        // A followed team that was merged is followed as what it became.
        const id =
          row.group_type === 'team'
            ? await followMerges(db, row.group_id)
            : row.group_id
        if (seen.has(`${row.group_type}:${id}`)) continue
        seen.add(`${row.group_type}:${id}`)
        try {
          groups.push(
            await publicGroup(db, { kind: row.group_type, id }, media.space)
          )
        } catch {
          // A group that has gone away is simply no longer on the list.
        }
      }
      res.json(groups)
    })
  )
  router.put(
    '/me/follows/:kind/:id',
    requireActor,
    withAsync(async (req, res) => {
      const actor = await currentActor(db, actorOf(req))
      const ref: GroupRef = {
        kind: clean(asGroupKind, req.params.kind),
        id: String(req.params.id)
      }
      const group = await publicGroup(db, ref, media.space)
      await setFollow(db, actor.userId, { kind: ref.kind, id: group.id }, true)
      res.json(group)
    })
  )
  router.delete(
    '/me/follows/:kind/:id',
    requireActor,
    withAsync(async (req, res) => {
      const actor = await currentActor(db, actorOf(req))
      const kind = clean(asGroupKind, req.params.kind)
      await setFollow(
        db,
        actor.userId,
        { kind, id: String(req.params.id) },
        false
      )
      res.json({ ok: true })
    })
  )
  for (const [kind, collection] of [
    ['league', 'leagues'],
    ['division', 'divisions'],
    ['team', 'teams']
  ] as const) {
    router.get(
      `/${collection}`,
      withAsync(async (req, res, next) => {
        if (req.query.view != null && req.query.view !== 'public')
          throw badRequest('view must be public when provided')
        const anchor =
          kind === 'team' ? relatedAnchorAsked(req.query) : undefined
        if (anchor != null && req.query.view !== 'public')
          throw badRequest('relatedTeam and relatedDivision need view=public')
        const league = kind === 'division' ? req.query.league : undefined
        if (league != null && req.query.view !== 'public')
          throw badRequest('league needs view=public')
        if (req.query.view !== 'public' && kind !== 'league') {
          next()
          return
        }
        const query = req.query.query ?? ''
        if (typeof query !== 'string' || query.length > 120)
          throw badRequest('Invalid discovery filters')
        if (anchor != null) {
          if (query !== '')
            throw badRequest(
              'relatedTeam and relatedDivision do not combine with query'
            )
          res.json(
            await teamRowExtras(
              db,
              await relatedTeams(db, anchor, media.space, clock.now())
            )
          )
          return
        }
        // Every division of a league, in a season or in none: Add existing
        // division's list. Anybody reads it, as anybody reads a league.
        if (league != null) {
          if (
            typeof league !== 'string' ||
            league === '' ||
            league.length > 100
          )
            throw badRequest('Choose a league')
          if (query !== '')
            throw badRequest('league does not combine with query')
          res.json(await leagueDivisionGroups(db, media.space, league))
          return
        }
        let allowedIds: string[] | undefined
        if (kind === 'league' && req.query.view !== 'public') {
          const actor = await currentActor(db, actorOf(req))
          const scopes = await adminScopes(db, actor.userId, actor.isAdmin)
          if (!scopes.isAdmin) allowedIds = [...scopes.leagueIds]
        }
        const groups = await discoverGroups(
          db,
          kind,
          query,
          media.space,
          allowedIds
        )
        // A public team search shows each team's divisions and staff.
        res.json(
          kind === 'team' && req.query.view === 'public'
            ? await teamRowExtras(db, groups)
            : groups
        )
      })
    )
    router.get(
      `/${collection}/:id`,
      withAsync(async (req, res) => {
        const id = typeof req.params.id === 'string' ? req.params.id : ''
        if (kind !== 'team' && req.query.view != null) {
          if (req.query.view !== 'brief')
            throw badRequest('view must be brief when provided')
          res.json(await groupBrief(db, { kind, id }, media.space, req.actor))
          return
        }
        if (kind === 'team' && req.query.view === 'brief') {
          res.json(await teamBrief(db, id, media.space, req.actor))
          return
        }
        res.json(await groupDetail(db, { kind, id }, media.space, req.actor))
      })
    )
    router.post(
      `/${collection}`,
      requireActor,
      withAsync(async (req, res, next) => {
        if (kind === 'team' && req.body?.idempotencyKey == null) {
          next()
          return
        }
        const body = clean(asCreateGroup, { ...req.body, kind })
        res.status(201).json(await createGroup(db, actorOf(req), body, media))
      })
    )
  }
  router.get('/divisions/:divisionId/games', publicGamesRoute(db, 'division'))
  router.post(
    '/parent-previews',
    requireActor,
    withAsync(async (req, res) => {
      const actions = clean(asParentActions, req.body?.actions)
      const actor = actorOf(req)
      let allowed = false
      for (const action of actions) {
        try {
          await requireGroupAdmin(db, actor, action.child)
          allowed = true
        } catch {}
        try {
          await requireGroupAdmin(db, actor, action.parent)
          allowed = true
        } catch {}
      }
      if (!allowed) throw forbidden()
      res.json(await previewParents(db, actions))
    })
  )
  router.put(
    '/parent-links',
    requireActor,
    withAsync(async (req, res) => {
      const actions = clean(asParentActions, req.body?.actions)
      const actor = actorOf(req)
      const preview = await previewParents(db, actions)
      if (
        typeof req.body?.expected !== 'object' ||
        !isDeepStrictEqual(req.body.expected, preview.expected)
      )
        throw badRequest('Confirm the current parent preview')
      await atomic(db, async trx => {
        await lockKeys(trx, ['creation:parent-graph'])
        const recipients = await adminRecipients(
          trx,
          preview.effects.flatMap(effect => [effect.child, effect.parent])
        )
        await withDivisionConflict(async () => {
          await applyParents(trx, [actor], preview, clock.now())
        })
        await recordParentChange(
          trx,
          actor.userId,
          preview.explanation.join(' '),
          recipients
        )
      })
      res.json({ ok: true })
    })
  )
  router.post(
    '/relationship-requests',
    requireActor,
    withAsync(async (req, res) => {
      // Guardian kinds are authorized when the request is made.
      if (
        req.body?.kind !== 'guardian' &&
        req.body?.kind !== 'membership' &&
        req.body?.kind !== 'videographer'
      )
        await requireGroupAdmin(
          db,
          actorOf(req),
          clean(asGroupRef, req.body?.sender)
        )
      const body = await invitation(db, req.body, actorOf(req).userId)
      let result: SentRequest
      if (body.terms.kind === 'person') {
        // An address an account holds adds that account at once; there is
        // nothing to wait for, and the answer says so.
        const added = await addPersonByAddress(
          db,
          actorOf(req),
          body.terms.scope,
          {
            email: body.terms.recipientEmail,
            admin: body.terms.admin,
            flags: body.terms.flags,
            idempotencyKey: body.idempotencyKey
          },
          clock,
          { publicUrl: personMail?.publicUrl, sendAdded: personMail?.sendAdded }
        )
        if ('applied' in added) {
          if (added.applied.added.length === 0)
            throw conflict(
              `${added.applied.displayName} already has this access here`
            )
          res.status(201).json({
            id: added.applied.notificationId ?? '',
            status: 'accepted'
          })
          return
        }
        result = added.invited.request
      } else
        result = await createRelationshipRequest(db, actorOf(req), body, clock)
      if (result.answer == null) {
        await deliverPerson(result)
        res.status(201).json({ id: result.id, status: result.status })
        return
      }
      // A guardian request is mailed once, and its retry key always gets
      // its first answer: 200 when the same one was already waiting.
      if (result.deliver === true)
        try {
          await deliverPerson(result)
        } catch (error) {
          await oweGuardianMail(
            db,
            actorOf(req).userId,
            body.idempotencyKey,
            result.id,
            result.answer
          )
          throw error
        }
      res
        .status(result.answer.code)
        .json({ id: result.id, status: result.answer.status })
    })
  )
  for (const decision of ['accept', 'decline'] as const)
    router.post(
      `/relationship-requests/:id/${decision}`,
      requireActor,
      withAsync(async (req, res) => {
        const id = typeof req.params.id === 'string' ? req.params.id : ''
        const result = await decideRelationshipRequest(
          db,
          actorOf(req),
          id,
          decision,
          clock
        )
        res.json({ id: result.id, status: result.status })
      })
    )
  router.post(
    '/relationship-requests/:id/withdraw',
    requireActor,
    withAsync(async (req, res) => {
      const id = typeof req.params.id === 'string' ? req.params.id : ''
      const result = await withdrawRelationshipRequest(
        db,
        actorOf(req),
        id,
        clock
      )
      res.json({ id: result.id, status: result.status })
    })
  )
  router.post(
    '/relationship-requests/:id/resend',
    requireActor,
    withAsync(async (req, res) => {
      const actor = actorOf(req)
      const id = typeof req.params.id === 'string' ? req.params.id : ''
      const sent = await atomic(db, async trx => {
        if (
          typeof req.body?.idempotencyKey !== 'string' ||
          req.body.idempotencyKey.length < 8 ||
          req.body.idempotencyKey.length > 120
        )
          throw badRequest('Sending needs a retry key')
        await lockKeys(trx, [
          'creation:parent-graph',
          `request:${id}`,
          `creation:request:${actor.userId}:${req.body.idempotencyKey}`
        ])
        const original = await relationshipRequestForUpdate(trx, id)
        if (
          original.kind === 'guardian' ||
          original.kind === 'membership' ||
          original.kind === 'videographer'
        )
          throw conflict('A personal request is not resent. Send a new one.')
        await requireGroupAdmin(trx, actor, {
          kind: original.sender_scope_type!,
          id: original.sender_scope_id!
        })
        const held = await trx
          .selectFrom('creation_idempotency')
          .select('response')
          .where('user_id', '=', actor.userId)
          .where('key', '=', req.body.idempotencyKey)
          .executeTakeFirst()
        if (held != null) {
          const prior = await trx
            .selectFrom('group_requests')
            .selectAll()
            .where('id', '=', (held.response as { id: string }).id)
            .executeTakeFirst()
          if (prior?.supersedes_id !== id)
            throw badRequest('This retry key belongs to a different invitation')
          return prior
        }
        const recipientTerms = original.terms as RelationshipInvitation['terms']
        if (
          recipientTerms.kind === 'person' &&
          recipientTerms.recipientUserId != null &&
          (await trx
            .selectFrom('user_emails')
            .select('id')
            .where('user_id', '=', recipientTerms.recipientUserId)
            .where(
              sql<string>`lower(email)`,
              '=',
              recipientTerms.recipientEmail
            )
            .where('verified_at', 'is not', null)
            .executeTakeFirst()) == null
        )
          throw conflict(
            'The recipient identity or verified email changed. Send a new invitation to their current address.'
          )
        await withdrawRelationshipRequest(trx, actor, id, clock)
        const terms = original.terms as RelationshipInvitation['terms']
        if (terms.kind === 'game')
          throw badRequest('Use the game invitation flow')
        const body = await invitation(trx, {
          kind: terms.kind,
          sender: {
            kind: original.sender_scope_type!,
            id: original.sender_scope_id!
          },
          actions: terms.kind === 'parent' ? terms.preview.actions : undefined,
          teamId:
            terms.kind === 'participation' || terms.kind === 'promotion'
              ? terms.teamId
              : undefined,
          divisionId:
            terms.kind === 'participation' ? terms.divisionId : undefined,
          recipientUserId:
            terms.kind === 'promotion' ? terms.recipientUserId : undefined,
          recipientEmail:
            terms.kind === 'person' ? terms.recipientEmail : undefined,
          admin: terms.kind === 'person' ? terms.admin : undefined,
          flags: terms.kind === 'person' ? terms.flags : undefined,
          confirmBoth: true,
          idempotencyKey: req.body?.idempotencyKey
        })
        const replacement = await createRelationshipRequest(
          trx,
          actor,
          body,
          clock
        )
        if (body.terms.kind === 'person')
          await ensurePersonLink(trx, replacement)
        await trx
          .updateTable('group_requests')
          .set({ supersedes_id: id })
          .where('id', '=', replacement.id)
          .execute()
        return replacement
      })
      await deliverPerson(sent)
      res.status(201).json({
        id: sent.id,
        status: sent.status,
        ...(sent.status === 'accepted'
          ? {
              source: {
                kind: sent.sender_scope_type,
                id: sent.sender_scope_id
              },
              notice: await completionNotice(
                db,
                sent.terms as Exclude<
                  RelationshipInvitation['terms'],
                  { kind: 'guardian' }
                >
              )
            }
          : {})
      })
    })
  )
  router.delete(
    '/divisions/:divisionId/memberships/:teamId',
    requireActor,
    withAsync(async (req, res) => {
      const divisionId = String(req.params.divisionId)
      const teamId = String(req.params.teamId)
      await atomic(db, async trx => {
        await lockKeys(trx, [
          'creation:parent-graph',
          `group:division:${divisionId}`,
          `group:team:${teamId}`
        ])
        const actor = await currentActor(trx, actorOf(req))
        let allowed = false
        for (const ref of [
          { kind: 'division' as const, id: divisionId },
          { kind: 'team' as const, id: teamId }
        ]) {
          try {
            await requireGroupAdmin(trx, actor, ref)
            allowed = true
          } catch {}
        }
        if (!allowed) throw forbidden()
        await endParticipation(trx, { teamId, divisionId }, actor.userId)
        // The team's games not locked yet resolve without this division now.
        await noteUnlockedGamesBelow(
          trx,
          { kind: 'team', id: teamId },
          clock.now()
        )
      })
      res.json({ ok: true })
    })
  )
  router.put(
    '/groups/:kind/:id',
    requireActor,
    withAsync(async (req, res) => {
      const ref: GroupRef = {
        kind: clean(asGroupKind, req.params.kind),
        id: String(req.params.id)
      }
      const actor = actorOf(req)
      const privacyChange = Object.hasOwn(req.body ?? {}, 'playerNamePrivacy')
      let affected: string[] = []
      await atomic(db, async trx => {
        await lockKeys(trx, [
          'creation:parent-graph',
          `group:${ref.kind}:${ref.id}`
        ])
        await requireGroupAdmin(trx, actor, ref)
        // Its name, place, dates or picture, wherever it is shown.
        noteScopeChange(trx, groupScopeIds(ref.kind, ref.id))
        const table =
          ref.kind === 'league'
            ? 'leagues'
            : ref.kind === 'division'
              ? 'divisions'
              : 'teams'
        if (req.body?.name != null) {
          const name = clean(asAccountName, req.body.name)
          // A division's season keeps its own name: its league's admins
          // named it.
          await trx
            .updateTable(table)
            .set({ name, updated_at: clock.now() })
            .where('id', '=', ref.id)
            .execute()
        }
        if (Object.hasOwn(req.body ?? {}, 'leagueAgeCutoff')) {
          if (ref.kind !== 'league')
            throw badRequest('League age cutoff belongs to a league')
          const cutoff =
            req.body.leagueAgeCutoff === null
              ? null
              : clean(asLeagueAgeCutoff, req.body.leagueAgeCutoff)
          await trx
            .updateTable('leagues')
            .set({ league_age_cutoff: cutoff, updated_at: clock.now() })
            .where('id', '=', ref.id)
            .execute()
        }
        const privacy = privacyChange
          ? req.body.playerNamePrivacy === null
            ? null
            : clean(asPlayerNamePrivacy, req.body.playerNamePrivacy)
          : undefined
        const held = await trx
          .selectFrom(table)
          .select(['player_name_privacy', 'game_rules'])
          .where('id', '=', ref.id)
          .executeTakeFirst()
        if (privacy !== undefined && privacy !== held?.player_name_privacy) {
          await trx
            .updateTable(table)
            .set({ player_name_privacy: privacy, updated_at: clock.now() })
            .where('id', '=', ref.id)
            .execute()
          // Everything below this level is named differently now.
          affected = await teamsFormattedBy(trx, ref)
          for (const teamId of affected) noteScopeChange(trx, { teamId })
          // Their games in progress are named again for their viewers.
          await notifyLiveGamesRenamed(trx, { teams: affected })
          // A game's screen hears only of its own game.
          for (const gameId of await gamesAround(trx, affected, clock.now()))
            noteScopeChange(trx, { gameId })
        }
        if (Object.hasOwn(req.body ?? {}, 'playingTimeRules')) {
          if (ref.kind === 'league')
            throw badRequest('Playing time rules belong to a division or team')
          // The whole set, cleaned: a team's override never follows a later
          // change to its division. Null is none on a division, and on a team
          // follows its division's.
          const rules =
            req.body.playingTimeRules === null
              ? null
              : clean(asPlayingTimeRules, req.body.playingTimeRules)
          await trx
            .updateTable(ref.kind === 'division' ? 'divisions' : 'teams')
            .set({
              playing_time_rules: rules,
              updated_at: clock.now()
            })
            .where('id', '=', ref.id)
            .execute()
        }
        if (Object.hasOwn(req.body ?? {}, 'hardHitMph')) {
          if (ref.kind !== 'division')
            throw badRequest('A hard-hit speed belongs to a division')
          // Null is the default.
          const mph =
            req.body.hardHitMph === null
              ? null
              : clean(asHardHitMph, req.body.hardHitMph)
          const choice =
            req.body.hardHitChoice == null
              ? null
              : clean(asHardHitChoice, req.body.hardHitChoice)
          // A choice its page has made another after is dropped, however late
          // it arrives: the later one has been taken. Recorded even when the
          // speed is the stored one, which an older choice would change.
          const taken =
            choice == null ||
            (
              await trx
                .updateTable('divisions')
                .set({
                  hard_hit_page: choice.page,
                  hard_hit_choice: choice.nth
                })
                .where('id', '=', ref.id)
                .where(eb =>
                  eb.or([
                    eb('hard_hit_page', 'is distinct from', choice.page),
                    eb('hard_hit_choice', '<', choice.nth)
                  ])
                )
                .executeTakeFirst()
            ).numUpdatedRows > 0n
          if (taken) {
            const changed = await trx
              .updateTable('divisions')
              .set({ hard_hit_mph: mph, updated_at: clock.now() })
              .where('id', '=', ref.id)
              .where('hard_hit_mph', 'is distinct from', mph)
              .executeTakeFirst()
            // Its games with a radar reading were counted by the old speed.
            if (changed.numUpdatedRows > 0n) await wakeGameStats(trx)
          }
        }
        if (Object.hasOwn(req.body ?? {}, 'gameRules')) {
          // A league's, a division's or a team's set and settings, cleaned
          // strictly: a bad one is a 400. Null, or no field, is none set
          // here. A team in a division or a league plays by theirs.
          if (ref.kind === 'team' && (await teamHasParent(trx, ref.id)))
            throw conflict(
              "This team plays by its league's or division's game rules"
            )
          const stored =
            req.body.gameRules === null
              ? null
              : clean(
                  raw => checkStoredGameRules(raw, ref.kind),
                  req.body.gameRules
                )
          const gameRules =
            stored == null || Object.keys(stored).length === 0 ? null : stored
          await trx
            .updateTable(table)
            .set({
              game_rules: gameRules == null ? null : JSON.stringify(gameRules),
              updated_at: clock.now()
            })
            .where('id', '=', ref.id)
            .execute()
          // Every game below it not locked yet is served other rules now.
          if (!sameJson(held?.game_rules ?? null, gameRules))
            await noteUnlockedGamesBelow(trx, ref, clock.now())
        }
        if (ref.kind !== 'division' && req.body?.locality != null) {
          const locality = clean(asLocality, req.body.locality)
          await trx
            .updateTable(ref.kind === 'team' ? 'teams' : 'leagues')
            .set({ locality, ...coordinateColumns(locality) })
            .where('id', '=', ref.id)
            .execute()
        }
        const datesSent =
          Object.hasOwn(req.body ?? {}, 'startsOn') ||
          Object.hasOwn(req.body ?? {}, 'endsOn') ||
          req.body?.timezone != null
        const seasonId: unknown = req.body?.seasonId
        // Null takes a division out of its season, back to its league.
        const leavesSeason =
          req.body != null &&
          Object.hasOwn(req.body, 'seasonId') &&
          req.body.seasonId === null
        const override: unknown = req.body?.datesOverridden
        if (ref.kind !== 'division' && (seasonId != null || leavesSeason))
          throw badRequest('Only a division belongs to a season')
        // The dates that applied before this edit.
        let dates:
          { starts_on: string; ends_on: string; timezone: string } | undefined
        if (
          ref.kind === 'division' &&
          (datesSent || seasonId != null || leavesSeason || override != null)
        ) {
          const row = await trx
            .selectFrom('divisions')
            .select([
              'league_id',
              'season_id',
              'starts_on',
              'ends_on',
              'timezone'
            ])
            .where('id', '=', ref.id)
            .executeTakeFirstOrThrow()
          dates = row
          // True says what sent dates already do; alone it has nothing to
          // override with.
          if (
            override != null &&
            override !== false &&
            (override !== true || !datesSent)
          )
            throw badRequest('Choose the dates to override with')
          if (override === false && datesSent)
            throw badRequest("Choose the season's dates or dates of its own")
          let season = row.season_id
          if (seasonId != null) {
            // Into another season of its league, which its league's
            // administrators arrange. The season it leaves stays.
            if (typeof seasonId !== 'string' || !isId('season', seasonId))
              throw badRequest('Choose a season of this league')
            if (row.league_id == null)
              throw badRequest('Add this division to a league first')
            await requireGroupAdmin(trx, actor, {
              kind: 'league',
              id: row.league_id
            })
            const target = await trx
              .selectFrom('seasons')
              .select('league_id')
              .where('id', '=', seasonId)
              .executeTakeFirst()
            if (target == null)
              throw badRequest('Choose a season of this league')
            if (target.league_id !== row.league_id)
              throw conflict('That season belongs to another league')
            if (seasonId !== row.season_id) {
              await refuseSeasonConflict(trx, ref.id, seasonId)
              // Without an override it takes the season's dates.
              await withDivisionConflict(
                async () =>
                  await trx
                    .updateTable('divisions')
                    .set({ season_id: seasonId })
                    .where('id', '=', ref.id)
                    .execute()
              )
              season = seasonId
              // Each side of its games not locked yet may play for another
              // division in the new season.
              await noteUnlockedGamesBelow(trx, ref, clock.now())
            }
          }
          if (leavesSeason && row.season_id != null) {
            if (row.league_id != null)
              await requireGroupAdmin(trx, actor, {
                kind: 'league',
                id: row.league_id
              })
            // Its dates, the season's until now, stay as its own.
            await trx
              .updateTable('divisions')
              .set({ season_id: null, dates_overridden: false })
              .where('id', '=', ref.id)
              .execute()
            season = null
            // Each side of its games not locked yet may play for another
            // division now.
            await noteUnlockedGamesBelow(trx, ref, clock.now())
          }
          if (override === false && season != null)
            await trx
              .updateTable('divisions')
              .set({ dates_overridden: false })
              .where('id', '=', ref.id)
              .execute()
        }
        if (ref.kind === 'division' && datesSent) {
          const row = await trx
            .selectFrom('divisions')
            .select(['season_id', 'starts_on', 'ends_on', 'timezone'])
            .where('id', '=', ref.id)
            .executeTakeFirstOrThrow()
          if (req.body.startsOn === null || req.body.endsOn === null)
            throw badRequest('A division needs a start and an end')
          const start =
            req.body.startsOn == null
              ? calendarDateText(row.starts_on)
              : clean(asCalendarDate, req.body.startsOn)
          const end =
            req.body.endsOn == null
              ? calendarDateText(row.ends_on)
              : clean(asCalendarDate, req.body.endsOn)
          if (start == null || end == null)
            throw badRequest('A division needs a start and an end')
          if (end < start) throw badRequest('End date precedes start date')
          const timezone = clean(asTimezone, req.body.timezone ?? row.timezone)
          // A division in a season keeps these as its own from now on.
          await trx
            .updateTable('divisions')
            .set({
              starts_on: start,
              ends_on: end,
              timezone,
              year: Number(start.slice(0, 4)),
              ...(row.season_id == null ? {} : { dates_overridden: true })
            })
            .where('id', '=', ref.id)
            .execute()
        }
        if (ref.kind === 'division' && dates != null) {
          // What a pending request agreed to no longer holds.
          const after = await trx
            .selectFrom('divisions')
            .select(['starts_on', 'ends_on', 'timezone'])
            .where('id', '=', ref.id)
            .executeTakeFirstOrThrow()
          if (
            calendarDateText(after.starts_on) !==
              calendarDateText(dates.starts_on) ||
            calendarDateText(after.ends_on) !==
              calendarDateText(dates.ends_on) ||
            after.timezone !== dates.timezone
          )
            await supersedeDatedRequests(trx, [ref.id], clock.now())
        }
        const picture =
          req.body?.picture ??
          (req.body?.image == null ? undefined : { image: req.body.image })
        if (picture != null) {
          if (
            !isRecord(picture) ||
            (picture.catalogId != null && picture.image != null)
          )
            throw badRequest('Choose one picture')
          // The picture a catalog choice or initials replaces, whose objects
          // go once no row names them.
          const replaced = async (): Promise<string | null | undefined> =>
            (
              await trx
                .selectFrom(table)
                .select('logo_path')
                .where('id', '=', ref.id)
                .executeTakeFirst()
            )?.logo_path
          if (picture.catalogId != null) {
            const chosen = catalogPicture(
              clean(asCatalogId, picture.catalogId)
            )!
            const before = await replaced()
            await trx
              .updateTable(table)
              .set({
                logo_path: chosen.prefix,
                logo_sha256: chosen.sha256,
                logo_source: 'upload',
                picture_catalog_id: chosen.id
              })
              .where('id', '=', ref.id)
              .execute()
            await releaseReplacedPicture(trx, media.space, before)
          } else if (picture.image != null) {
            await storeGroupPhoto(
              trx,
              media,
              ref,
              picture.image as { contentType: string; base64: string }
            )
          } else if (picture.initials === true) {
            const before = await replaced()
            await trx
              .updateTable(table)
              .set({
                logo_path: null,
                logo_sha256: null,
                logo_source: null,
                picture_catalog_id: null
              })
              .where('id', '=', ref.id)
              .execute()
            await releaseReplacedPicture(trx, media.space, before)
          } else throw badRequest('Choose a photo or initials')
        }
      })
      // In the background: a save is done once it commits, however many
      // boards a league has open.
      if (scoreboard != null)
        rewriteTeamBoards({ db, ...scoreboard }, affected).catch(
          () => undefined
        )
      res.json(await publicGroup(db, ref, media.space))
    })
  )
  return router
}
