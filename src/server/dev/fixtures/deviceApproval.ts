import assert from 'node:assert/strict'

import { makeId } from '../../../common/ids'
import { createDm } from '../../chat/dms'
import { reconcileScope } from '../../chat/reconciler'
import { createTeam } from '../../teams/createTeam'
import {
  createAccount,
  type FixtureAccount,
  type FixtureManifest,
  type WorldContext
} from './accounts'

/**
 * Invented people. The scenarios find the two teammates by their first
 * names and the app's short labels for them (`Lou G`, `Willie M`).
 */
const PEOPLE = {
  approver: { first: 'Lena', last: 'Larkwood' },
  lou: { first: 'Lou', last: 'Gessner' },
  willie: { first: 'Willie', last: 'Marlowe' }
}

/** Adults by their own word, so the chat's age gate and the DM rules let them through. */
async function markAdult(
  context: WorldContext,
  account: FixtureAccount
): Promise<void> {
  await context.db
    .updateTable('users')
    .set({ is_adult: true, age_source: 'self', age_set_at: new Date() })
    .where('id', '=', account.userId as never)
    .execute()
}

/**
 * The device approval scenarios' people, under this run's nonce: the
 * approver, who owns a team in the Spring 2027 division of Harbor League, and
 * Lou and Willie, plain members of that team, so the approver can find
 * either in New message. The team's Members chat and the division's
 * Announcements (titled `Spring 2027 - Harbor League <nonce> Announcements`)
 * are brought to their rosters as the reconciler would, and the approver has
 * a direct conversation with Lou. Every chat device is a scenario's own:
 * their keys are made when a scenario first starts a chat engine, so nothing
 * here is encrypted.
 */
export async function runDeviceApproval(
  context: WorldContext
): Promise<FixtureManifest> {
  const { db, nonce } = context
  const world = 'device-approval'
  const approver = await createAccount(
    context,
    world,
    'approver',
    PEOPLE.approver
  )
  const lou = await createAccount(context, world, 'lou', PEOPLE.lou)
  const willie = await createAccount(context, world, 'willie', PEOPLE.willie)
  for (const account of [approver, lou, willie])
    await markAdult(context, account)
  const league = makeId('league')
  const division = makeId('division')
  await db
    .insertInto('leagues')
    .values({ id: league, name: `Harbor League ${nonce}` })
    .execute()
  await db
    .insertInto('divisions')
    .values({
      id: division,
      league_id: league,
      name: 'Spring 2027',
      year: 2027,
      starts_on: '2027-03-01',
      ends_on: '2027-06-30'
    })
    .execute()
  const team = await createTeam(
    db,
    { name: `Gulls ${nonce}`, externalIds: [] },
    { userId: approver.userId, isAdmin: false }
  )
  await db
    .insertInto('division_teams')
    .values({ division_id: division, team_id: team.id })
    .execute()
  for (const member of [lou, willie]) {
    await db
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: member.userId as never,
        team_id: team.id,
        role: 'member',
        is_player: false
      })
      .execute()
  }
  await reconcileScope(db, 'teamMembers', team.id)
  const announcements = await reconcileScope(
    db,
    'divisionAnnouncements',
    division
  )
  assert(
    announcements.conversationId != null,
    'the division must have its Announcements chat'
  )
  const { conversationId } = await createDm(db, approver.userId, [lou.userId])
  return {
    world,
    nonce,
    accounts: { approver, lou, willie },
    ids: {
      team: team.id,
      league,
      division,
      divisionConversation: announcements.conversationId,
      conversation: conversationId
    }
  }
}
