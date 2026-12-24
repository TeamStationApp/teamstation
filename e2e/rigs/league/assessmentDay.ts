import type { FixtureManifest } from '../../core/fixtures'
import type { HarnessContext } from '../../core/spec'
import { insert, newId, stackSql } from '../umpires/seed'
import { programSeason } from './programSeason'

/** Seed an open tryout using the existing league, assessor and family
 * identities of the runner's isolated umpire world. */
export async function assessmentDay(
  ctx: HarnessContext,
  world: FixtureManifest,
  name: string
): Promise<string> {
  const sql = stackSql(ctx)
  const id = newId('assessment')
  await insert(sql, 'league_assessments', {
    id,
    league_id: world.ids.league,
    season_id: await programSeason(ctx, world),
    name,
    state: 'open',
    rubric: JSON.stringify([
      {
        id: 'arm',
        letter: 'A',
        name: 'Throwing',
        description: 'Accuracy to target',
        type: 'integer',
        minimum: 0,
        maximum: 5
      },
      {
        id: 'note',
        letter: 'B',
        name: 'Field note',
        description: 'Describe the play',
        type: 'text'
      }
    ])
  })
  await insert(sql, 'assessment_players', {
    assessment_id: id,
    user_id: world.accounts.billy.userId,
    number: 10
  })
  await insert(sql, 'assessment_assessors', {
    assessment_id: id,
    user_id: world.accounts.uma.userId
  })
  return id
}
