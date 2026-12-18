import type { FixtureManifest } from '../../core/fixtures'
import type { HarnessContext } from '../../core/spec'
import { insert, newId, stackSql } from '../umpires/seed'
import { seedRoom } from './draftRoom'
import type { EdgeList } from './edgeDrag'

/**
 * Fifteen invented teams Demo League owns, after Demo Hawks: sixteen in all,
 * so a held team carried to the bottom edge on a tall phone still has rows
 * below what was in view to land on, however far the page glides under it.
 */
const NAMES = [
  'Comets',
  'Foxes',
  'Owls',
  'Rivets',
  'Pilots',
  'Lanterns',
  'Badgers',
  'Herons',
  'Mariners',
  'Sparrows',
  'Thunder',
  'Beacons',
  'Harbors',
  'Meteors',
  'Walruses'
]

/** A draft in setup with sixteen teams in its Team order: long enough to scroll. */
export interface TeamOrder {
  draft: string
  path: string
  /** The teams in their saved order. */
  teams: string[]
  names: Map<string, string>
}

export async function seedTeamOrder(
  ctx: HarnessContext,
  world: FixtureManifest
): Promise<TeamOrder> {
  const sql = stackSql(ctx)
  const { draft, path } = await seedRoom(ctx, world, 'Team order draft')
  const teams = [world.ids.hawks]
  const names = new Map([[world.ids.hawks, 'Demo Hawks']])
  for (const [i, name] of NAMES.entries()) {
    const id = newId('team')
    await insert(sql, 'teams', {
      id,
      name,
      kind: 'full',
      league_id: world.ids.league
    })
    await insert(sql, 'division_teams', {
      team_id: id,
      division_id: world.ids.regular,
      active: true
    })
    await insert(sql, 'draft_teams', {
      draft_id: draft,
      team_id: id,
      position: i + 1
    })
    teams.push(id)
    names.set(id, name)
  }
  return { draft, path, teams, names }
}

/** Team order as a drag list on its scrolling page. */
export function teamOrderList(ctx: HarnessContext, order: TeamOrder): EdgeList {
  return {
    noun: 'team',
    saved: async () =>
      (
        await stackSql(ctx)(
          'select team_id from draft_teams where draft_id=$1 order by position',
          [order.draft]
        )
      ).rows.map(row => String(row.team_id)),
    rowCss: index => `[data-roster-target="draft-team-${index}"]`,
    rowId: id => `draft-team-row-${id}`,
    gripLabel: id => `Drag ${order.names.get(id) ?? id}`,
    pageScript: `const page = document.querySelector('[data-testid="draft-page"]')`,
    pageId: 'draft-page',
    // The search dock below the page and the header above it are in the
    // window: a finger can go past either edge.
    past: { top: true, bottom: true }
  }
}
