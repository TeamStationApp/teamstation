import { expect } from 'chai'

import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { turnIs } from '../../../rigs/league/draftTurn'
import { seedAgeRoom } from '../../../rigs/league/leagueAgeDraft'
import { stackSql } from '../../../rigs/umpires/seed'
import { NARROW, openPath, signedIn } from '../../../rigs/umpires/session'
import { element, present, until } from '../../../rigs/umpires/web'

const CARD = '[data-testid="draft-your-turn"]'

/**
 * Opens a pool player's details and waits until they have finished growing
 * in: their readings drawn at their laid-out width, and nothing around them
 * still fading.
 */
async function details(web: WebSession, playerId: string): Promise<void> {
  await web.m.tapOn({ id: 'draft-pool-row-' + playerId, timeout: 15000 })
  await web.m.assertVisible({ text: '.*Original readings', timeout: 15000 })
  await until(web, () => {
    const body = document.querySelector<HTMLElement>(
      '[data-testid="draft-player-readings"]'
    )
    if (body === null) return false
    if (Math.abs(body.getBoundingClientRect().width - body.offsetWidth) > 1)
      return false
    for (let n: HTMLElement | null = body; n !== null; n = n.parentElement)
      if (Number(getComputedStyle(n).opacity) < 0.99) return false
    return true
  })
}

/**
 * The your-turn card and Select player show together, for whoever may pick
 * on the turn, and not at all for anyone else. The Age draft runs Demo
 * Hawks (Lou Gehrig its head coach, no proxy), then Draft Eagles (no
 * manager, a proxy allowed). On Demo Hawks' turn the league administrator
 * sees neither, though the server would take an admin's pick; Lou sees both
 * and picks. On Draft Eagles' turn the administrator sees both and confirms
 * a proxy pick.
 */
async function cardAndSelect(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('umpire-league')
  const room = await seedAgeRoom(ctx, world)
  const { draft, path, players } = room
  const admin = await signedIn(ctx, world, 'ada', NARROW, {
    clock: false,
    path
  })
  await admin.m.tapOn({ text: '^Start draft$', timeout: 15000 })
  await admin.m.tapOn({ text: '^Confirm start$', timeout: 15000 })
  await turnIs(admin, 1, 'Demo Hawks')

  // Demo Hawks has its manager and no proxy: not the administrator's pick.
  await details(admin, players[0].id)
  await admin.m.takeScreenshot({
    path: ctx.artifact('select-admin-no-proxy-after.png')
  })
  await ctx.checkpoint(
    'admin-no-proxy',
    {
      readBack: async () => {
        expect(await present(admin, CARD), 'your-turn card').eq(false)
      }
    },
    admin.m
  )
  await admin.m.assertNotVisible({ text: '^Select player$' })
  await admin.m.tapOn({ text: '^Done$', timeout: 15000 })

  // The manager on their own turn sees both, and picks.
  const lou = await signedIn(ctx, world, 'lou', NARROW, { clock: false, path })
  await turnIs(lou, 1, 'Demo Hawks')
  await element(lou, CARD)
  await details(lou, players[0].id)
  await ctx.checkpoint(
    'manager-turn',
    { expect: [{ text: '^Select player$', timeout: 15000 }] },
    lou.m
  )
  await lou.m.tapOn({ text: '^Select player$', timeout: 15000 })
  await lou.m.assertVisible({ text: '^Confirm pick$', timeout: 15000 })
  await lou.m.tapOn({ id: 'draft-confirm-pick', timeout: 15000 })
  await turnIs(lou, 2, 'Draft Eagles')
  await element(lou, CARD, true)

  // Draft Eagles allows a proxy: the administrator sees both, and picks.
  await openPath(ctx, admin, path)
  await turnIs(admin, 2, 'Draft Eagles')
  await element(admin, CARD)
  await details(admin, players[1].id)
  await ctx.checkpoint(
    'admin-proxy',
    { expect: [{ text: '^Select player$', timeout: 15000 }] },
    admin.m
  )
  await admin.m.tapOn({ text: '^Select player$', timeout: 15000 })
  await admin.m.assertVisible({ text: '^Confirm proxy pick$', timeout: 15000 })
  await admin.m.tapOn({ id: 'draft-confirm-pick', timeout: 15000 })
  // Snake order: Draft Eagles open round 2 as well.
  await turnIs(admin, 3, 'Draft Eagles')

  const picks = await stackSql(ctx)(
    'select team_id, player_id, actor_id, proxy from draft_picks where draft_id=$1 and undone_at is null order by turn',
    [draft]
  )
  expect(picks.rows).deep.eq([
    {
      team_id: world.ids.hawks,
      player_id: players[0].id,
      actor_id: world.accounts.lou.userId,
      proxy: false
    },
    {
      team_id: room.secondTeamId,
      player_id: players[1].id,
      actor_id: world.accounts.ada.userId,
      proxy: true
    }
  ])
}

export default defineHarness({
  id: 'league/draft/proxy-select',
  title:
    'The your-turn card and Select player show together for the manager on the turn or an admin who may pick for that team, and for no one else',
  kind: 'e2e',
  covers: [
    'src/common/leagueDrafts.ts',
    'src/app/drafts/LeagueDraftScreen.tsx',
    'src/app/drafts/DraftPool.tsx'
  ],
  stack: 'isolated',
  fixtures: ['umpire-league'],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 4,
  guards: [],
  faults: ['hidden-element', 'blank-screen'],
  manual: false,
  scenarios: { 'card-and-select': cardAndSelect }
})
