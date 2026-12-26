import { makeId } from '../../../src/common/ids'
import type { FixtureManifest } from '../../core/fixtures'
import type { HarnessContext } from '../../core/spec'
import { sql } from '../eventWeb'

/**
 * What the hero cards' specs, in a browser and on a phone, share of the
 * `settings-league` world: Winter Wolves' two names, and the person who is
 * made an ordinary member of the two teams they open.
 */

/** Winter Wolves' own name, which fits beside its controls or in two lines. */
export const shortName = (world: FixtureManifest): string =>
  `Winter Wolves ${world.nonce}`

/** The long one `account/settings/hero-and-gears#team-hero-layout` gives it. */
export const longName = (world: FixtureManifest): string =>
  `Winter Wolves International Development Baseball Team With A Very Long Name ${world.nonce}`

export async function nameWolves(
  ctx: HarnessContext,
  world: FixtureManifest,
  name: string
): Promise<void> {
  await sql(ctx, 'update teams set name = $2 where id = $1', [
    world.ids.teamA,
    name
  ])
}

/** Puts `member` on Winter Wolves and Demo Visitors, with no other role. */
export async function joinMember(
  ctx: HarnessContext,
  world: FixtureManifest
): Promise<void> {
  for (const team of [world.ids.teamA, world.ids.standaloneTeam])
    await sql(
      ctx,
      `insert into memberships (id, user_id, team_id, role, is_player)
       values ($1, $2, $3, 'member', false)`,
      [makeId('membership'), world.accounts.member.userId, team]
    )
}
