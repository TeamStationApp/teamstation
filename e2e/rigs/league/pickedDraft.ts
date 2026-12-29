import type { FixtureManifest } from '../../core/fixtures'
import type { HarnessContext } from '../../core/spec'
import { insertRows, people } from '../search/resultLines'
import { insert, newId, stackSql } from '../umpires/seed'
import { seedTeamSetup, type TeamSetup } from './draftTeamSetup'
import { inProgramSeason, programSeason } from './programSeason'

/** The draft's teams in draft order: the names of their pills. */
export const PICK_TEAMS = ['Demo Hawks', 'Comets', 'Foxes', 'Owls'] as const

/** A pool's players when it is small enough to name them. */
const NAMES: Array<[string, string]> = [
  ['Hank', 'Aaron'],
  ['Babe', 'Ruth'],
  ['Willie', 'Mays'],
  ['Ty', 'Cobb'],
  ['Cal', 'Ripken'],
  ['Rod', 'Carew'],
  ['Zack', 'Greinke'],
  ['Aaron', 'Judge']
]

/**
 * A live draft of four teams, each of which an administrator may pick for:
 * `teams` in draft order, and `players`, whom `pick` gives in that order.
 */
export interface PickedDraft extends TeamSetup {
  order: string[]
  players: string[]
  /**
   * Records the next pick straight in the database, for the team the snake
   * order has on the turn; an open page reads it at its next poll.
   */
  pick: () => Promise<{ id: string; playerId: string }>
  /** Takes the latest pick back. */
  undo: () => Promise<void>
}

/** The team on the turn at pick `turn`, from 1, of a snake draft of four. */
export function snakeTeam<T>(order: readonly T[], turn: number): T {
  const at = (turn - 1) % (order.length * 2)
  return order[at < order.length ? at : order.length * 2 - 1 - at]
}

/**
 * Seeds that draft with `picks` picks standing. `players` more than the
 * eight named are Pool 001 and so on; with `ratings`, one assessment that
 * rated them all has that many rating columns.
 */
export async function seedPickedDraft(
  ctx: HarnessContext,
  world: FixtureManifest,
  {
    picks,
    players = NAMES.length,
    ratings = 0
  }: { picks: number; players?: number; ratings?: number }
): Promise<PickedDraft> {
  const sql = stackSql(ctx)
  const setup = await seedTeamSetup(ctx, world)
  const { draft, teams } = setup
  await insert(sql, 'draft_teams', {
    draft_id: draft,
    team_id: teams.owls,
    position: 3
  })
  await sql('update draft_teams set allow_proxy=true where draft_id=$1', [
    draft
  ])
  const pool = await people(
    sql,
    Array.from(
      { length: players },
      (_, at): [string, string] =>
        NAMES[at] ?? ['Pool', String(at + 1).padStart(3, '0')]
    )
  )
  await insertRows(
    sql,
    'draft_players',
    pool.map(user => ({ draft_id: draft, user_id: user }))
  )
  await inProgramSeason(ctx, world, pool)
  if (ratings > 0) {
    const assessment = newId('assessment')
    await insert(sql, 'league_assessments', {
      id: assessment,
      league_id: world.ids.league,
      season_id: await programSeason(ctx, world),
      name: 'Rated tryouts',
      state: 'open',
      rubric: JSON.stringify(
        Array.from({ length: ratings }, (_, at) => ({
          id: 'rating' + at,
          letter: String.fromCharCode(65 + at),
          name: 'Skill ' + (at + 1),
          description: 'From 0 to 5',
          type: 'integer',
          minimum: 0,
          maximum: 5
        }))
      )
    })
    await insertRows(
      sql,
      'assessment_players',
      pool.map((user, at) => ({
        assessment_id: assessment,
        user_id: user,
        number: at + 1
      }))
    )
    await insertRows(
      sql,
      'draft_player_sources',
      pool.map(user => ({
        draft_id: draft,
        user_id: user,
        assessment_id: assessment
      }))
    )
  }
  const order = [teams.hawks, teams.comets, teams.foxes, teams.owls]
  const standing: string[] = []
  const row = (turn: number, id: string): Record<string, unknown> => ({
    id,
    draft_id: draft,
    team_id: snakeTeam(order, turn),
    player_id: pool[turn - 1],
    turn,
    actor_id: world.accounts.ada.userId,
    proxy: true
  })
  const moveOn = async (): Promise<void> => {
    await sql('update league_drafts set version=version+1 where id=$1', [draft])
  }
  for (let turn = 1; turn <= picks; turn++) standing.push(newId('draftPick'))
  await insertRows(
    sql,
    'draft_picks',
    standing.map((id, at) => row(at + 1, id))
  )
  await sql("update league_drafts set state='live' where id=$1", [draft])
  return {
    ...setup,
    order,
    players: pool,
    pick: async () => {
      const turn = standing.length + 1
      const id = newId('draftPick')
      await insert(sql, 'draft_picks', row(turn, id))
      standing.push(id)
      await moveOn()
      return { id, playerId: pool[turn - 1] }
    },
    undo: async () => {
      const id = standing.pop()
      if (id == null) throw new Error('No pick stands')
      await sql(
        'update draft_picks set undone_at=now(), undone_by=$2 where id=$1',
        [id, world.accounts.ada.userId]
      )
      await moveOn()
    }
  }
}
