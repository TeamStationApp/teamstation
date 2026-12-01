/**
 * `add-people` (`runAddPeople`): `league-pair`'s leagues, teams and people
 * (`seedLeaguePair`, whose top comment lists them), plus six people who play
 * for Demo Eagles, in Demo League B, for Demo Hawks' administrator
 * (`leagueAdmin`) to find in Add People's account search and add.
 *
 * The six, `member0` to `member5`, are accounts that sign in, first named
 * `Mookie<nonce><n>` and last named `Betts`, so a search for
 * `ids.memberSearch` (`Mookie<nonce>`) finds this world's six and nobody
 * else's on a stack holding many, and `Mookie<nonce>0` finds only the
 * first. Demo Hawks' administrator administers nothing they belong to, so
 * reads each by the short name, `ids.member<n>Name` (`Mookie<nonce><n> B`),
 * and their affiliation line names no team of league B. Each one's address
 * (`accounts.member<n>.email`) is verified, so adding it by address adds
 * that account at once. None of them belongs to Demo Hawks.
 */
import { makeId } from '../../../common/ids'
import type { FixtureManifest, WorldContext } from './accounts'
import { createAccount } from './accounts'
import { seedLeaguePair } from './leaguePair'

/** How many members the world adds, and so how many a search can match. */
export const ADD_PEOPLE_MEMBERS = 6

/** `add-people`: `league-pair` and six selectable people on Demo Eagles. */
export async function runAddPeople(
  context: WorldContext
): Promise<FixtureManifest> {
  const { db, nonce } = context
  const world = 'add-people'
  const { accounts, ids } = await seedLeaguePair(context, world)
  ids.memberSearch = `Mookie${nonce}`
  for (let n = 0; n < ADD_PEOPLE_MEMBERS; n++) {
    const role = `member${n}`
    const account = await createAccount(context, world, role, {
      first: `${ids.memberSearch}${n}`,
      last: 'Betts'
    })
    await db
      .updateTable('user_emails')
      .set({ verified_at: new Date() })
      .where('user_id', '=', account.userId)
      .execute()
    await db
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        team_id: ids.teamB,
        user_id: account.userId,
        role: 'member',
        is_player: true
      })
      .execute()
    accounts[role] = account
    ids[`${role}Name`] = `${ids.memberSearch}${n} B`
  }
  return { world, nonce, accounts, ids }
}
