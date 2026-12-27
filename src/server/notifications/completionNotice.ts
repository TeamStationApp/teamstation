import type { Kysely } from 'kysely'

import { noticeWithoutEffects } from '../../common/groupLinks'
import type { RequestTerms } from '../../common/notifications'
import { OPEN_SIDE_NAME } from '../../common/openSides'
import type { Database } from '../db/database'
import { groupName } from '../invites/grants'

/** A game side's team name: TBD for an open side. */
async function sideName(
  db: Kysely<Database>,
  teamId: string | null
): Promise<string> {
  return teamId == null
    ? OPEN_SIDE_NAME
    : await groupName(db, { kind: 'team', id: teamId })
}

/** A completed action describes its result, without invitation copy. */
export async function completionNotice(
  db: Kysely<Database>,
  terms: Exclude<RequestTerms, { kind: 'guardian' }>
): Promise<string> {
  if (terms.kind === 'game')
    return `Game saved: ${await sideName(db, terms.game.homeTeamId)} vs ${await sideName(db, terms.game.awayTeamId)}${terms.game.divisionId == null ? '' : ` in ${await groupName(db, { kind: 'division', id: terms.game.divisionId })}`}`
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
