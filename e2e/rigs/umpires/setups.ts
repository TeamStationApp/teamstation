import type { FixtureManifest } from '../../core/fixtures'
import {
  addFallMinors,
  addLevel,
  addNoteType,
  addUmpire,
  assign,
  copyGame,
  dailyGames,
  insert,
  requireCounts,
  type Sql,
  update
} from './seed'
import { moved } from './session'

/**
 * The state each umpire spec family adds to its `umpire-league` world
 * before its checks, as the legacy modules did after `readyUmpireBrowser`.
 */

/**
 * Editing (umpireEditing): Ada and Billy umpires too, the AA and AAA
 * levels, and one optional Field umpire in Demo Regular.
 */
export async function editingState(
  sql: Sql,
  world: FixtureManifest
): Promise<{ aa: string; aaa: string }> {
  const { ids, accounts } = world
  for (const person of [accounts.ada, accounts.billy])
    await addUmpire(sql, ids.league, person.userId, accounts.ada.userId)
  const aa = await addLevel(sql, world, 'AA', 1)
  const aaa = await addLevel(sql, world, 'AAA', 2)
  await update(
    sql,
    'division_umpire_type_requirements',
    { optional_count: 1 },
    { type_id: ids.field, division_id: ids.regular }
  )
  return { aa, aaa }
}

/**
 * The notes grid (umpireNotesBrowser): the Jersey Color and Venue Contact
 * note types, and two more copies of the game, the next two days.
 */
export async function notesState(
  sql: Sql,
  world: FixtureManifest
): Promise<{ color: string; contact: string; second: string; third: string }> {
  const color = await addNoteType(sql, world, 'Jersey Color', 0)
  const contact = await addNoteType(sql, world, 'Venue Contact', 1)
  const day = async (date: string): Promise<string> =>
    await copyGame(sql, world.ids.game, {
      start_at: moved(world, `${date}T00:00:00Z`),
      end_at: moved(world, `${date}T02:00:00Z`)
    })
  return {
    color,
    contact,
    second: await day('2027-04-05'),
    third: await day('2027-04-06')
  }
}

export interface LayoutState {
  /** Thirty daily copies of the game, its own day first. */
  daily: string[]
  /** A game of the ended Demo Playoffs. */
  prior: string
  color: string
  contact: string
  fall: string
  fallGames: string[]
}

/**
 * The schedule layout (umpireScheduleLayout): Ada an umpire too; thirty
 * daily copies of the game; Demo Playoffs, ended, requiring majors with
 * the world's counts, and a game of its own the November before; the two
 * note types; Demo Visitors managing umpires, with Uma among them; Uma on
 * the game's plate; and Fall Minors with thirty games (a second current
 * division on the same days). Uma's long name is `renameUma`'s, once her
 * browsers are signed in.
 */
export async function layoutState(
  sql: Sql,
  world: FixtureManifest
): Promise<LayoutState> {
  const { ids, accounts } = world
  await addUmpire(sql, ids.league, accounts.ada.userId, accounts.ada.userId)
  const daily = await dailyGames(sql, world, 30)
  await insert(sql, 'division_umpire_requirements', {
    division_id: ids.playoffs,
    level_id: ids.majors
  })
  await requireCounts(sql, world, ids.playoffs)
  // The world's Demo Playoffs is a year earlier than legacy's, so its game is too.
  const prior = await copyGame(sql, ids.game, {
    division_id: ids.playoffs,
    start_at: '2025-11-10T22:00:00Z',
    end_at: '2025-11-11T00:00:00Z'
  })
  const color = await addNoteType(sql, world, 'Jersey Color', 0)
  const contact = await addNoteType(sql, world, 'Venue Contact', 1)
  await update(
    sql,
    'leagues',
    { umpire_management: true },
    { id: ids.visitors }
  )
  await addUmpire(sql, ids.visitors, accounts.uma.userId, accounts.lou.userId)
  await assign(
    sql,
    ids.game,
    `${ids.plate}:1`,
    accounts.uma.userId,
    accounts.ada.userId
  )
  const fall = await addFallMinors(sql, world, 30)
  return {
    daily,
    prior,
    color,
    contact,
    fall: fall.fall,
    fallGames: fall.games
  }
}

/** Uma's long first name and Trout, as the layout's rows and profile read her. */
export async function renameUma(
  sql: Sql,
  world: FixtureManifest
): Promise<void> {
  await update(
    sql,
    'users',
    { first_name: 'Ken Griffey Junior', last_name: 'Trout' },
    { id: world.accounts.uma.userId }
  )
}
