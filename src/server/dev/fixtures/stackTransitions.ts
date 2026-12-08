/**
 * `stack-transitions` (`runStackTransitions`): what the navigation specs
 * (`app-shell/navigation/*`) push, pop, cover and slide through, ported
 * from the legacy stack transition and tab-pop seeds.
 *
 * It is `league-pair` (`seedLeaguePair`, whose top comment lists its
 * people and groups), plus:
 * - Demo Owls (`ids.visitors`, `ids.visitorsName`), the visiting team, in
 *   Demo Regular beside Demo Hawks.
 * - Twelve standalone teams, `Navigation team 0 <nonce>` to `11`
 *   (`ids.extraTeams` comma-separated, `ids.extraTeamCount`), so Home is
 *   longer than a phone's window and scrolls.
 * - A player on Demo Hawks who cannot sign in (`ids.player`, named
 *   `ids.playerName`; `ids.playerShort` is the first name and initial a
 *   cleared page must no longer show).
 * - Demo Hawks' home game against Demo Owls on 10 April 2027, in Demo
 *   Regular, scheduled and not played (`ids.game`, `ids.gameStart`), with a
 *   ready program video (`ids.video`), so the game opens on its Videos pill.
 *
 * The reader is `leagueAdmin` (`ids.readerRole`): he administers Demo
 * League A, Demo Regular and Demo Hawks, made Demo Owls and the twelve
 * teams, is Demo Hawks' scorekeeper, so the game offers Score, and is an
 * adult by his own word, so Chat opens without asking his age.
 */
import { makeId } from '../../../common/ids'
import type { Locality } from '../../../common/locality'
import type { Actor } from '../../auth/sessions'
import { createGroup } from '../../groups/createGroup'
import type { MediaContext } from '../../media/mediaContext'
import { addPlayers } from '../../teams/addPlayers'
import type { FixtureManifest, WorldContext } from './accounts'
import { seedLeaguePair } from './leaguePair'

const WORLD = 'stack-transitions'
/** `league-pair`'s place, so the new teams sit beside its own. */
const LOCALITY: Locality = {
  city: 'Demo City',
  region: 'Demo Region',
  country: 'US',
  placeId: null,
  timezone: 'UTC'
}
/** Inside Demo Regular's dates, and after any day a run happens on. */
const GAME_START = '2027-04-10T17:00:00Z'
const EXTRA_TEAMS = 12
/** An invented player, with an MLB player's name. */
const PLAYER = { first: 'Cal', last: 'Ripken' }

/** No team here has a picture, so nothing reads the media settings. */
const NO_MEDIA = {
  mediaRoot: '',
  ffmpegPath: '',
  mediaSecret: '',
  publicUrl: '',
  space: {}
} as unknown as MediaContext

export async function runStackTransitions(
  context: WorldContext
): Promise<FixtureManifest> {
  const { db, nonce } = context
  const { accounts, ids } = await seedLeaguePair(context, WORLD)
  const reader = accounts.leagueAdmin
  const actor: Actor = { userId: reader.userId, isAdmin: false, scopes: [] }
  ids.readerRole = 'leagueAdmin'

  // The chat tab asks a person of unknown age first.
  await db
    .updateTable('users')
    .set({ is_adult: true, age_source: 'self', age_set_at: new Date() })
    .where('id', '=', reader.userId)
    .execute()

  const team = async (
    name: string,
    key: string,
    parent?: { kind: 'division'; id: string }
  ): Promise<string> =>
    (
      await createGroup(
        db,
        actor,
        {
          kind: 'team',
          name,
          idempotencyKey: `${WORLD}-${nonce}-${key}`,
          locality: LOCALITY,
          ...(parent == null ? {} : { parent })
        },
        NO_MEDIA
      )
    ).id
  ids.visitorsName = `Demo Owls ${nonce}`
  ids.visitors = await team(ids.visitorsName, 'visitors', {
    kind: 'division',
    id: ids.divisionA
  })
  const extra: string[] = []
  for (let index = 0; index < EXTRA_TEAMS; index++)
    extra.push(await team(`Navigation team ${index} ${nonce}`, `team-${index}`))
  ids.extraTeams = extra.join(',')
  ids.extraTeamCount = String(extra.length)

  const added = await addPlayers(db, actor, ids.teamA, [
    {
      firstName: PLAYER.first,
      lastName: `${PLAYER.last} ${nonce}`,
      jersey: null,
      bats: null,
      throws: null,
      externalId: { system: 'demo', kind: 'person', id: `${WORLD}-${nonce}` }
    }
  ])
  const player = added.results[0]
  if (player.result !== 'created')
    throw new Error(`The player was not made: ${JSON.stringify(player)}`)
  ids.player = player.userId
  ids.playerName = `${PLAYER.first} ${PLAYER.last} ${nonce}`
  ids.playerShort = `${PLAYER.first} ${PLAYER.last.charAt(0)}`

  // Inserted as the other worlds insert their games: `scheduleGames` refuses
  // until the node's organization setup is finished (`creation.hierarchyReady`),
  // a node-wide switch a world must not flip under every other seed.
  ids.game = makeId('game')
  await db
    .insertInto('games')
    .values({
      id: ids.game,
      home_team_id: ids.teamA,
      away_team_id: ids.visitors,
      division_id: ids.divisionA,
      start_at: new Date(GAME_START),
      status: 'scheduled',
      timezone: 'UTC'
    })
    .execute()
  ids.gameStart = GAME_START

  await db
    .insertInto('scope_roles')
    .values({
      id: makeId('scopeRole'),
      user_id: reader.userId,
      scope_type: 'team',
      scope_id: ids.teamA,
      role: 'scorekeeper',
      granted_by: reader.userId
    })
    .execute()
  const now = new Date()
  ids.video = makeId('video')
  await db
    .insertInto('videos')
    .values({
      id: ids.video,
      game_id: ids.game,
      kind: 'program',
      storage: 'local',
      status: 'ready',
      title: 'Demo',
      created_at: now,
      updated_at: now
    })
    .execute()
  return { world: WORLD, nonce, accounts, ids }
}
