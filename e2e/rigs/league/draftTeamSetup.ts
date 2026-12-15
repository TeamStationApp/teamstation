import type { FixtureManifest } from '../../core/fixtures'
import type { HarnessContext } from '../../core/spec'
import { insert, newId, stackSql } from '../umpires/seed'
import { literal, script, until, type Web } from '../umpires/web'
import { seedRoom } from './draftRoom'

/**
 * A draft in setup whose Team order is Demo Hawks (Lou Gehrig its head
 * coach), Comets and Foxes, the last two with no manager. Owls plays in the
 * draft's season too, but is not in the draft. Comets, Foxes and Owls are
 * invented teams Demo League owns.
 */
export interface TeamSetup {
  draft: string
  path: string
  name: string
  teams: { hawks: string; comets: string; foxes: string; owls: string }
}

export async function seedTeamSetup(
  ctx: HarnessContext,
  world: FixtureManifest
): Promise<TeamSetup> {
  const sql = stackSql(ctx)
  const name = 'Team setup draft'
  const { draft, path } = await seedRoom(ctx, world, name)
  const team = async (teamName: string): Promise<string> => {
    const id = newId('team')
    await insert(sql, 'teams', {
      id,
      name: teamName,
      kind: 'full',
      league_id: world.ids.league
    })
    await insert(sql, 'season_teams', {
      team_id: id,
      season_id: world.ids.regular,
      active: true
    })
    return id
  }
  const comets = await team('Comets')
  const foxes = await team('Foxes')
  const owls = await team('Owls')
  for (const [position, id] of [comets, foxes].entries())
    await insert(sql, 'draft_teams', {
      draft_id: draft,
      team_id: id,
      position: position + 1
    })
  return {
    draft,
    path,
    name,
    teams: { hawks: world.ids.hawks, comets, foxes, owls }
  }
}

/** The draft's teams in their saved order, with whether each allows a proxy. */
export async function savedOrder(
  ctx: HarnessContext,
  draft: string
): Promise<Array<{ team: string; proxy: boolean }>> {
  const { rows } = await stackSql(ctx)(
    'select team_id, allow_proxy from draft_teams where draft_id=$1 order by position',
    [draft]
  )
  return rows.map(row => ({
    team: String(row.team_id),
    proxy: row.allow_proxy === true
  }))
}

/** Waits until Team order shows the teams `ids`, in that order. */
export async function shownOrder(web: Web, ids: string[]): Promise<void> {
  await until(
    web,
    (wanted: string[]) => {
      const rows = [
        ...document.querySelectorAll(
          '[data-scene-role="top"] [data-testid^="draft-team-row-"]'
        )
      ].map(row =>
        String(row.getAttribute('data-testid')).slice('draft-team-row-'.length)
      )
      return JSON.stringify(rows) === JSON.stringify(wanted)
    },
    ids
  )
}

/** The row of `team` in Team order. */
export function rowOf(team: string): string {
  return `[data-scene-role="top"] [data-testid="draft-team-row-${team}"]`
}

/** A point on the page, in CSS pixels, as dragPath takes it. */
async function point(
  web: Web,
  css: string,
  where: 'middle' | 'upper'
): Promise<string> {
  const at = await web.page.evaluate(
    (selector: string, place: string) => {
      const node = document.querySelector(selector)
      if (node === null) return null
      const box = node.getBoundingClientRect()
      return {
        x: Math.round(box.x + box.width / 2),
        y: Math.round(
          place === 'upper' ? box.y + box.height / 4 : box.y + box.height / 2
        )
      }
    },
    css,
    where
  )
  if (at == null) throw new Error('Nothing on the page at ' + css)
  return `${at.x}, ${at.y}`
}

/**
 * Drags `team` by its grip with the mouse and drops it in the upper part of
 * `above`'s row, before it.
 */
export async function dragAbove(
  web: Web,
  team: string,
  above: string
): Promise<void> {
  const from = await point(web, rowOf(team) + ' [data-roster-grip]', 'middle')
  const to = await point(web, rowOf(above), 'upper')
  const [x, y] = from.split(', ').map(Number)
  await web.m.dragPath({
    points: [from, `${x}, ${y - 12}`, to],
    holdDuration: 150,
    duration: 900
  })
}

/**
 * The horizontal gap, in CSS pixels, between the end of `before`'s text and
 * the start of `after`'s, both leaf text inside `container`; whether the
 * second sits beside the first, within its height; and, for a second that
 * wraps under the first, how far below it starts and how far its left edge
 * is from the first's.
 */
export async function beside(
  web: Web,
  container: string,
  before: string,
  after: string
): Promise<{ gap: number; level: boolean; below: number; indent: number }> {
  const found = await script(
    web,
    `const root = document.querySelector(${literal(container)})
    if (root === null) return 'missing'
    const leaf = text => [...root.querySelectorAll('div, span')].find(n =>
      n.children.length === 0 && String(n.textContent).trim() === text)
    const a = leaf(${literal(before)})
    const b = leaf(${literal(after)})
    if (a === undefined || b === undefined) return 'missing'
    const ra = a.getBoundingClientRect()
    const rb = b.getBoundingClientRect()
    const middle = rb.top + rb.height / 2
    return JSON.stringify({ gap: rb.left - ra.right, level: middle >= ra.top - 24 && middle <= ra.bottom + 24, below: rb.top - ra.bottom, indent: rb.left - ra.left })`
  )
  if (found === 'missing')
    throw new Error(`No "${before}" and "${after}" in ${container}`)
  return JSON.parse(found)
}

/** The background colour, as [r, g, b], of the circle inside `css`. */
export async function badgeColour(
  web: Web,
  css: string
): Promise<[number, number, number]> {
  const colour = await script(
    web,
    `const target = document.querySelector(${literal(css)})
    if (target === null) return 'missing'
    const filled = [target, ...target.querySelectorAll('div')].map(n =>
      getComputedStyle(n).backgroundColor).find(c => c !== 'rgba(0, 0, 0, 0)' && c !== 'transparent')
    return filled === undefined ? 'none' : filled`
  )
  const parts = /rgba?\((\d+), (\d+), (\d+)/.exec(colour)
  if (parts == null) throw new Error(`No filled circle in ${css}: ${colour}`)
  return [Number(parts[1]), Number(parts[2]), Number(parts[3])]
}
