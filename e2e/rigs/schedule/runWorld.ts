import type {
  CrossGroup,
  ScheduleSetup
} from '../../../src/common/divisionScheduling'
import {
  type PracticeBlock,
  WINDOW_PRACTICE
} from '../../../src/common/practiceSettings'
import type { SchedulePreview } from '../../../src/common/schedulePreviews'
import type { HarnessContext } from '../../core/spec'
import type { Session } from '../motionSession'
import { api, openedPreview, sqlRows, tapText } from './divisionStages'
import { scrollTo } from './schedulerSteps'

/**
 * The `run-leagues` world as the division-group specs share it: Westside,
 * Eastside and Northside, which its `admin` runs, each with a Majors of five
 * teams and a Minors of six in its current season.
 */

export const WORLD = 'run-leagues'

export interface World {
  ids: Record<string, string>
  nonce: string
}

/** A league of the world, by its manifest key. */
export type LeagueKey = 'westside' | 'eastside' | 'northside'

export const leagueOf = ({ ids }: World, key: LeagueKey): string =>
  ids[`${key}League`]
export const divisionOf = (
  { ids }: World,
  key: LeagueKey,
  division: 'Majors' | 'Minors'
): string => ids[`${key}Current${division}`]

/** Westside's Auto-Scheduler on its current season, or a screen of it. */
export function schedulerPath(world: World, screen = ''): string {
  return `/groups/league/${encodeURIComponent(leagueOf(world, 'westside'))}/scheduler${screen}?seasonId=${world.ids.westsideCurrentSeason}`
}

export async function visit(s: Session, path: string): Promise<void> {
  await s.web.m.openLink({ link: s.ctx.stack.origin + path })
}

/**
 * Waits for the page behind the one a link opened, Home or the League page, to
 * have loaded: it is drawn at no opacity, and a check of motion begun before
 * then would take its rows, as they come, for this page's own. What the page
 * behind reads must not be held back meanwhile.
 */
export async function behindLoaded({ web }: Session): Promise<void> {
  await web.web.waitFor(
    () => !String(document.body.textContent).includes('Loading…'),
    { timeout: 30_000 }
  )
}

export const setupPath = (leagueId: string): string =>
  `/leagues/${encodeURIComponent(leagueId)}/schedule-setup`

/** Saves Westside's run: the leagues added to it, and its groups. */
export async function saveRun(
  s: Session,
  world: World,
  added: LeagueKey[],
  groups: CrossGroup[] = []
): Promise<void> {
  await api(s.web, 'PUT', setupPath(leagueOf(world, 'westside')), {
    crossSchedule: {
      leagues: added.map(key => ({
        leagueId: leagueOf(world, key),
        seasonId: world.ids[`${key}CurrentSeason`]
      })),
      groups,
      countInBoth: true
    }
  })
}

/** The groups the server holds, once `ready` says they are as wanted. */
export async function savedGroups(
  s: Session,
  world: World,
  ready: (groups: CrossGroup[]) => boolean
): Promise<CrossGroup[]> {
  let groups: CrossGroup[] = []
  for (let tries = 0; tries < 40; tries++) {
    const setup = await api<ScheduleSetup>(
      s.web,
      'GET',
      setupPath(leagueOf(world, 'westside'))
    )
    groups = setup.crossSchedule?.groups ?? []
    if (ready(groups)) return groups
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  throw new Error(`The saved groups are ${JSON.stringify(groups)}`)
}

/**
 * Gives divisions a practice a week in the stack's database: an hour on a
 * weekday evening, on their games' fields and from their games' first day to
 * the last. `change` is laid over each one's date window.
 */
export async function keepPractices(
  ctx: HarnessContext,
  divisionIds: string[],
  change: Partial<PracticeBlock> = {}
): Promise<void> {
  const rows = await sqlRows(
    ctx,
    `select division_id, field_ids, starts_on::text as starts_on,
       ends_on::text as ends_on
     from division_schedule_settings where division_id = any($1)`,
    [divisionIds]
  )
  for (const { division_id: id, field_ids: fields, ...days } of rows) {
    const block: PracticeBlock = {
      from: String(days.starts_on),
      until: String(days.ends_on),
      hours: [1, 2, 3, 4, 5].map(weekday => ({
        weekday,
        start: '17:00',
        end: '21:00'
      })),
      weekdayPractices: 1,
      weekendPractices: 0,
      ...WINDOW_PRACTICE,
      practiceMinutes: 60,
      ...change
    }
    await sqlRows(
      ctx,
      `insert into division_practice_settings (division_id, field_ids, blocks, blackouts)
       values ($1, $2, $3, '{}')
       on conflict (division_id) do update
       set field_ids = excluded.field_ids, blocks = excluded.blocks`,
      [id, fields, JSON.stringify([block])]
    )
  }
}

/** A Majors group of these leagues' first divisions, as the run saves one. */
export function majorsGroup(
  world: World,
  keys: LeagueKey[],
  interleagueGames: number | number[]
): CrossGroup {
  const divisionIds = keys.map(key => divisionOf(world, key, 'Majors'))
  return {
    id: 'grp_majors',
    name: 'Majors',
    tint: '#1D4ED8',
    divisionIds,
    interleagueGames: Object.fromEntries(
      divisionIds.map((id, index) => [
        id,
        typeof interleagueGames === 'number'
          ? interleagueGames
          : interleagueGames[index]
      ])
    ),
    exhibition: false
  }
}

/**
 * A window as tall as the scheduler with three leagues in its run: what a
 * change moves at the page's foot, its warnings and its buttons, is judged
 * only where it can be seen.
 */
export const TALL = { width: 1280, height: 3400 }

/** A division grid's number cells and their numbers, which open and close at once. */
export const GRID_CELLS: Array<string | RegExp> = [/^grid-cell-/, /^\d+$/]

/** Scrolls to an element, for a change of it to be checked with no scroll. */
export async function scrolledTo(s: Session, css: string): Promise<void> {
  await scrollTo(s.web.m, { css })
}

/** Waits until the scheduler offers a build. */
export async function waitForBuild(s: Session): Promise<void> {
  await s.web.web.waitFor(
    () => {
      const button = Array.from(
        document.querySelectorAll('[role="button"]')
      ).find(node => node.textContent === 'Build Schedule')
      return (
        button !== undefined && button.getAttribute('aria-disabled') !== 'true'
      )
    },
    { timeout: 30_000 }
  )
}

export const preview = async (
  s: Session,
  id: string
): Promise<SchedulePreview> =>
  await api<SchedulePreview>(
    s.web,
    'GET',
    `/schedule-previews/${encodeURIComponent(id)}`
  )

/** Builds from the scheduler, and reads the preview it opens. */
export async function built(s: Session): Promise<SchedulePreview> {
  await waitForBuild(s)
  await tapText(s.web, 'Build Schedule')
  return await preview(s, await openedPreview(s.web, 240_000))
}
