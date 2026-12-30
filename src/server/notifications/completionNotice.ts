import type { Kysely } from 'kysely'

import type { GameIntent } from '../../common/gameApprovals'
import { noticeWithoutEffects } from '../../common/groupLinks'
import type { RequestTerms } from '../../common/notifications'
import { namedTeamIds, sideName } from '../../common/openSides'
import type { Database } from '../db/database'
import { groupName } from '../invites/grants'

/** A game's two sides by name, home first: TBD for an open side. */
async function matchup(
  db: Kysely<Database>,
  { homeTeamId, awayTeamId }: GameIntent
): Promise<string> {
  const teamIds = namedTeamIds(homeTeamId, awayTeamId)
  const teams =
    teamIds.length === 0
      ? []
      : await db
          .selectFrom('teams')
          .select(['id', 'name'])
          .where('id', 'in', teamIds)
          .execute()
  const names = Object.fromEntries(teams.map(team => [team.id, team.name]))
  return `${sideName(names, homeTeamId, 'Home')} vs ${sideName(names, awayTeamId, 'Away')}`
}

/** A completed action describes its result, without invitation copy. */
export async function completionNotice(
  db: Kysely<Database>,
  terms: Exclude<RequestTerms, { kind: 'guardian' }>
): Promise<string> {
  if (terms.kind === 'game')
    return `Game saved: ${await matchup(db, terms.game)}${terms.game.divisionId == null ? '' : ` in ${await groupName(db, { kind: 'division', id: terms.game.divisionId })}`}`
  if (terms.kind === 'participation')
    return `${await groupName(db, { kind: 'team', id: terms.teamId })} division participation added in ${await groupName(db, { kind: 'division', id: terms.divisionId })}`
  if (terms.kind === 'promotion')
    return `${await groupName(db, { kind: 'team', id: terms.teamId })}: administrator added`
  if (terms.kind === 'membership')
    return `${await groupName(db, { kind: 'team', id: terms.teamId })}: membership approved`
  if (terms.kind === 'videographer')
    return `${await groupName(db, { kind: 'team', id: terms.teamId })}: videographer approved`
  if (terms.kind === 'person')
    return `${await groupName(db, terms.scope)}: access added for ${terms.recipientEmail}`
  const changes = await Promise.all(
    terms.preview.effects.map(
      async effect =>
        `${await groupName(db, effect.parent)} ${effect.operation === 'attach' ? 'added as' : 'removed as'} parent of ${await groupName(db, effect.child)}`
    )
  )
  return changes.length === 0
    ? noticeWithoutEffects(terms.preview.explanation)
    : changes.join('; ')
}
