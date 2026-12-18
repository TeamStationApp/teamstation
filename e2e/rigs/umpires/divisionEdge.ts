import type { FixtureManifest } from '../../core/fixtures'
import type { HarnessContext } from '../../core/spec'
import type { EdgeList, Phone } from '../league/edgeDrag'
import {
  type Bounds,
  flatten,
  type HierarchyNode
} from '../people/pinnedHeadLogic'
import { insert, newId, stackSql } from './seed'
import { moved } from './session'
import { reveal, tapCss, until, type Web } from './web'

/**
 * Fifteen invented divisions after Demo Regular: sixteen in all, so a held
 * division carried to the bottom edge on a tall phone still has rows below
 * what was in view to land on, however far the page glides under it.
 */
const NAMES = [
  'Fall Minors',
  'Spring Majors',
  'Summer Juniors',
  'Winter Clinic',
  'Fall Majors',
  'Spring Minors',
  'Summer Seniors',
  'Fall Juniors',
  'Spring Seniors',
  'Summer Minors',
  'Winter Majors',
  'Winter Seniors',
  'Fall Clinic',
  'Spring Clinic',
  'Summer Clinic'
]

/** Demo League with sixteen current divisions. */
export interface DivisionOrder {
  /** The league's requirements page. */
  path: string
  league: string
  /** Its divisions, in the order the list reads them. */
  divisions: string[]
  names: Map<string, string>
}

export async function seedDivisions(
  ctx: HarnessContext,
  world: FixtureManifest
): Promise<DivisionOrder> {
  const sql = stackSql(ctx)
  const names = new Map([[world.ids.regular, 'Demo Regular']])
  for (const name of NAMES) {
    const id = newId('sea')
    await insert(sql, 'divisions', {
      id,
      league_id: world.ids.league,
      name,
      year: Number(moved(world, '2027')),
      starts_on: moved(world, '2027-03-02'),
      ends_on: moved(world, '2027-06-30'),
      timezone: 'America/Los_Angeles'
    })
    names.set(id, name)
  }
  return {
    path: `/groups/league/${world.ids.league}/umpire-requirements`,
    league: world.ids.league,
    divisions: await savedDivisions(ctx, world.ids.league, [...names.keys()]),
    names
  }
}

/**
 * The league's divisions `ids` in the order the requirements list reads them.
 * The list shows only current and upcoming divisions, so the ones the world
 * already ended are left out.
 */
export async function savedDivisions(
  ctx: HarnessContext,
  league: string,
  ids: string[]
): Promise<string[]> {
  const { rows } = await stackSql(ctx)(
    `select s.id from divisions s
       left join division_umpire_priorities p on p.division_id = s.id
      where s.league_id = $1 and s.id = any($2::text[])
      order by p.position asc nulls last, s.starts_on, s.name`,
    [league, ids]
  )
  return rows.map(row => String(row.id))
}

const sleep = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/** Waits for the list to leave reorder mode, then Sort takes it back in. */
async function sortAgain(web: Web): Promise<void> {
  await until(
    web,
    () => document.querySelectorAll('[data-roster-grip]').length === 0
  )
  await reveal(web, '[data-testid="division-priority-sort"]')
  await tapCss(web, '[data-testid="division-priority-sort"]')
  await until(
    web,
    () => document.querySelectorAll('[data-roster-grip]').length > 0
  )
  await sleep(400)
}

/**
 * The node whose id ends in `id`, when it stands clear of the header above
 * and, below, of the floating tab bar and the system's gesture area, any of
 * which would take the tap.
 */
async function onScreen(
  m: Phone,
  id: string
): Promise<{ clear?: Bounds; seen?: Bounds }> {
  const nodes = flatten((await m.hierarchy()) as HierarchyNode)
  const screen = nodes
    .map(n => n.bounds)
    .filter((b): b is Bounds => b != null)
    .reduce((a, b) => (b.width * b.height > a.width * a.height ? b : a))
  const at = nodes.find(
    n => n.id?.endsWith(id) === true && n.bounds != null && n.bounds.height > 0
  )?.bounds
  const clear =
    at != null &&
    at.y + at.height / 2 < screen.y + screen.height * 0.75 &&
    // Below the glass header (about a tenth of the screen), which a tap
    // there would reach instead: its avatar opens the account menu.
    at.y > screen.y + screen.height * 0.13
  return { clear: clear ? at : undefined, seen: at }
}

/**
 * Scrolls the phone's page `up` (towards its end) or back until the node
 * whose id ends in `id` stands clear on screen, and taps it.
 */
async function tapScrolled(m: Phone, id: string, up: boolean): Promise<void> {
  let seen: Bounds | undefined
  for (let i = 0; i < 10; i++) {
    const found = await onScreen(m, id)
    seen = found.seen ?? seen
    const at = found.clear ?? (i === 9 ? seen : undefined)
    if (at != null) {
      await m.tapOn({
        point: `${Math.round(at.x + at.width / 2)},${Math.round(at.y + at.height / 2)}`
      })
      return
    }
    await m.swipe({
      start: up ? '85%, 65%' : '85%, 35%',
      end: up ? '85%, 45%' : '85%, 55%',
      duration: 600
    })
    await sleep(600)
  }
  throw new Error(`Nothing on screen ends in ${id}`)
}

/**
 * The division priorities as a drag list on the requirements Screen, its
 * order read from the database. A drop changes only reorder mode's working
 * order, so each is saved with Save, and Sort reopens reorder mode.
 */
export function divisionList(
  ctx: HarnessContext,
  order: DivisionOrder
): EdgeList {
  return {
    noun: 'division',
    saved: async () =>
      await savedDivisions(ctx, order.league, [...order.names.keys()]),
    rowCss: index => `[data-roster-target="division-${index}"]`,
    rowId: id => `division-priority-row-${id}`,
    gripLabel: id => `Drag ${order.names.get(id) ?? id}`,
    // The Screen's own scroll view: above the list (which clips, and can
    // overflow for a moment as a lifted row's gap closes), the nearest
    // clipping ancestor at least half the window tall.
    pageScript: `let page = document.querySelector('[data-testid="division-priority-list"]').parentElement
    while (page !== null && (getComputedStyle(page).overflowY === 'visible' || page.clientHeight < window.innerHeight / 2)) page = page.parentElement`,
    // The Screen fills the window: no finger goes past its edges.
    past: { top: false, bottom: false },
    commit: {
      web: async web => {
        await reveal(web, '[data-testid="division-priority-save"]')
        await tapCss(web, '[data-testid="division-priority-save"]')
        await sortAgain(web)
      },
      phone: async m => {
        await tapScrolled(m, 'division-priority-save', true)
        await sleep(1000)
        await tapScrolled(m, 'division-priority-sort', false)
        await sleep(1000)
      }
    }
  }
}
