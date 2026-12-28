/**
 * `add-people` (`runAddPeople`): `league-pair`'s leagues, teams and people
 * (`seedLeaguePair`, whose top comment lists them), plus six people for Demo
 * Hawks' administrator (`leagueAdmin`) to find in Add People's account search
 * and add.
 *
 * The six, `member0` to `member5`, are accounts that sign in, first named
 * `Mookie<nonce><n>` and last named `Betts`, so a search for
 * `ids.memberSearch` (`Mookie<nonce>`) finds this world's six and nobody
 * else's on a stack holding many, and `Mookie<nonce>0` finds only the
 * first. Each one's address (`accounts.member<n>.email`) is verified, so
 * adding it by address adds that account at once. None of them belongs to
 * Demo Hawks.
 *
 * Between them they show each kind of affiliation line
 * (`ids.member<n>Line`), as `leagueAdmin` may read it. He administers Demo
 * League A, so sees its teams Demo Owls and Demo Robins and reads their
 * people in full, and sees nothing of Demo Eagles, in Demo League B:
 *
 * | Person | Belongs to | Their line |
 * | --- | --- | --- |
 * | `member0` | plays on Demo Eagles, Demo Owls and Demo Robins | `Demo Owls, Demo Robins` |
 * | `member1` | Cal Ripken's guardian | `Guardian of Cal Ripken · Demo Owls` |
 * | `member2` | plays on Demo Owls; Freddie Freeman is his guardian | `Guardians: Freddie Freeman · Demo Owls` |
 * | `member3` | of Cal Ripken's family | `Family of Cal Ripken · Demo Owls` |
 * | `member4` | plays on Demo Robins; Dusty Baker is of his family | `Family: Dusty Baker · Demo Robins` |
 * | `member5` | plays on Demo Eagles | none |
 *
 * `ids.member<n>Name` is the name he reads: in full (`Mookie<nonce><n>
 * Betts`) for the first five, and short (`Mookie<nonce>5 B`) for the last.
 * Cal Ripken (`child`) plays on Demo Owls. The names in the lines carry no
 * nonce, so a picture of the lines is the same in every world; no search
 * looks for them.
 */
import { makeId } from '../../../common/ids'
import type { FixtureManifest, WorldContext } from './accounts'
import { createAccount } from './accounts'
import { addDivisionTeam, seedLeaguePair } from './leaguePair'

/** The six: their teams (`ids` keys), and the line their affiliations make. */
const MEMBERS: Array<{ teams: string[]; full: boolean; line: string }> = [
  {
    teams: ['teamB', 'owls', 'robins'],
    full: true,
    line: 'Demo Owls, Demo Robins'
  },
  { teams: [], full: true, line: 'Guardian of Cal Ripken · Demo Owls' },
  {
    teams: ['owls'],
    full: true,
    line: 'Guardians: Freddie Freeman · Demo Owls'
  },
  { teams: [], full: true, line: 'Family of Cal Ripken · Demo Owls' },
  { teams: ['robins'], full: true, line: 'Family: Dusty Baker · Demo Robins' },
  { teams: ['teamB'], full: false, line: '' }
]

/** How many members the world adds, and so how many a search can match. */
export const ADD_PEOPLE_MEMBERS = MEMBERS.length

/** `add-people`: `league-pair` and six selectable people, five with affiliations their searcher may see. */
export async function runAddPeople(
  context: WorldContext
): Promise<FixtureManifest> {
  const { db, nonce } = context
  const world = 'add-people'
  const { accounts, ids } = await seedLeaguePair(context, world)
  for (const [key, name] of [
    ['owls', 'Demo Owls'],
    ['robins', 'Demo Robins']
  ])
    ids[key] = await addDivisionTeam(
      context,
      world,
      accounts.leagueAdmin,
      ids.divisionA,
      name
    )
  const play = async (userId: string, teams: string[]): Promise<void> => {
    for (const team of teams)
      await db
        .insertInto('memberships')
        .values({
          id: makeId('membership'),
          team_id: ids[team],
          user_id: userId as never,
          role: 'member',
          is_player: true
        })
        .execute()
  }
  ids.memberSearch = `Mookie${nonce}`
  for (const [n, { teams, full, line }] of MEMBERS.entries()) {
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
    await play(account.userId, teams)
    accounts[role] = account
    ids[`${role}Name`] = `${ids.memberSearch}${n} ${full ? 'Betts' : 'B'}`
    ids[`${role}Line`] = line
  }
  accounts.child = await createAccount(context, world, 'child', {
    first: 'Cal',
    last: 'Ripken'
  })
  await play(accounts.child.userId, ['owls'])
  accounts.guardian = await createAccount(context, world, 'guardian', {
    first: 'Freddie',
    last: 'Freeman'
  })
  accounts.relative = await createAccount(context, world, 'relative', {
    first: 'Dusty',
    last: 'Baker'
  })
  await db
    .insertInto('user_links')
    .values(
      (
        [
          ['guardian', accounts.member1, accounts.child],
          ['guardian', accounts.guardian, accounts.member2],
          ['family', accounts.member3, accounts.child],
          ['family', accounts.relative, accounts.member4]
        ] as const
      ).map(([kind, adult, player]) => ({
        id: makeId('userLink'),
        user_id: adult.userId,
        related_user_id: player.userId,
        kind,
        can_manage: kind === 'guardian',
        created_at: new Date()
      }))
    )
    .execute()
  return { world, nonce, accounts, ids }
}
