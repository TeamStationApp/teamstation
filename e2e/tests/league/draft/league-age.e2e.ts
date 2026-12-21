import { expect } from 'chai'

import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { turnIs } from '../../../rigs/league/draftTurn'
import { seedAgeRoom } from '../../../rigs/league/leagueAgeDraft'
import {
  registerPlayer,
  registerWithoutDate
} from '../../../rigs/league/verifyRegistration'
import { stackSql } from '../../../rigs/umpires/seed'
import { NARROW, openPath, signedIn, WIDE } from '../../../rigs/umpires/session'
import { api, fitsWidth, until } from '../../../rigs/umpires/web'

async function cutoffAndSort(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('umpire-league')
  const room = await seedAgeRoom(ctx, world)
  const { draft, path, year, source, players } = room
  const league = '/groups/league/' + world.ids.league
  const sql = stackSql(ctx)
  const unchanged = async (): Promise<unknown> =>
    (
      await sql(
        'select (select count(*) from memberships where team_id in ($1,$2)) as roster, (select state from league_assessments where id=$3) as state, (select count(*) from assessment_entries where assessment_id=$3) as readings',
        [world.ids.hawks, room.secondTeamId, source]
      )
    ).rows
  const before = await unchanged()
  const admin = await signedIn(ctx, world, 'ada', WIDE, {
    clock: false,
    path: league + '/settings'
  })
  const tapId = async (web: WebSession, id: string): Promise<void> =>
    await web.m.tapOn({ id, timeout: 15000 })
  const checkCutoff = async (
    web: WebSession,
    expected: string
  ): Promise<void> => {
    await until(
      web,
      (date: string) => {
        const el = document.querySelector(
          '[data-testid="league-age-cutoff-row"]'
        )
        return el !== null && String(el.textContent).includes(date)
      },
      expected
    )
  }
  await checkCutoff(admin, 'Not set')
  await tapId(admin, 'league-age-cutoff-row')
  await ctx.checkpoint(
    'cutoff-dialog',
    { expect: [{ id: 'league-age-cutoff-suggest' }] },
    admin.m
  )
  const dialog = await admin.web.evaluate(async () => {
    await document.fonts.ready
    const heading = [
      ...document.querySelectorAll('h1, h2, h3, [role="heading"]')
    ].find(el => el.textContent === 'League age cutoff')
    const root = document.getElementById('root')!.getBoundingClientRect()
    return {
      top: root.top,
      bottom: root.bottom,
      height: innerHeight,
      font: heading == null ? null : getComputedStyle(heading).fontFamily
    }
  })
  expect(dialog.top, 'app starts at the viewport top').to.equal(0)
  expect(dialog.bottom, 'app fills the viewport').to.equal(dialog.height)
  expect(dialog.font, 'cutoff heading uses the app typeface').to.match(
    /Space Grotesk|Quicksand/
  )
  await tapId(admin, 'league-age-cutoff-suggest')
  // The row shows the chosen date once Not set has faded out under it.
  const row = '[data-testid="league-age-cutoff-date"]'
  await until(
    admin,
    (css: string) =>
      [...document.querySelectorAll(css)].every(n =>
        /\d{4}-08-31/.test(String(n.textContent))
      ),
    row
  )
  const selected = await admin.web.evaluate(
    (css: string) => document.querySelector(css)!.textContent!,
    row
  )
  const suggested = /\d{4}-08-31/.exec(selected)![0]
  const earlier = suggested.slice(0, 8) + '30'
  await tapId(admin, 'league-age-cutoff-date')
  await admin.m.tapOn({ css: '[aria-label="Choose ' + earlier + '"]' })
  await admin.m.tapOn({ text: '^Use date$' })
  await tapId(admin, 'league-age-cutoff-save')
  await checkCutoff(admin, earlier)
  await admin.m.takeScreenshot({
    path: ctx.artifact('league-age-settings-after.png')
  })
  await openPath(ctx, admin, path)
  await checkCutoff(admin, earlier)
  await tapId(admin, 'league-age-cutoff-row')
  await tapId(admin, 'league-age-cutoff-suggest')
  await tapId(admin, 'league-age-cutoff-save')
  await checkCutoff(admin, year + '-08-31')
  await tapId(admin, 'league-age-cutoff-row')
  await tapId(admin, 'league-age-cutoff-date')
  const cutoff = year + '-08-15'
  await admin.m.tapOn({ css: '[aria-label="Choose ' + cutoff + '"]' })
  await admin.m.tapOn({ text: '^Use date$' })
  await tapId(admin, 'league-age-cutoff-save')
  await checkCutoff(admin, cutoff)
  await admin.m.takeScreenshot({
    path: ctx.artifact('league-age-draft-after.png')
  })
  await openPath(ctx, admin, league + '/settings')
  await checkCutoff(admin, cutoff)
  const registered = await registerPlayer(ctx, world, admin, year)
  await registerWithoutDate(ctx, world)
  await openPath(ctx, admin, path)
  await admin.m.tapOn({ text: '^Start draft$' })
  await admin.m.tapOn({ text: '^Confirm start$' })
  const order = async (web: WebSession, indices: number[]): Promise<void> => {
    await until(
      web,
      (ids: string[]) => {
        const rows = [
          ...document.querySelectorAll('[data-testid^="draft-pool-row-"]')
        ]
        return (
          JSON.stringify(rows.map(el => el.getAttribute('data-testid'))) ===
          JSON.stringify(ids)
        )
      },
      indices.map(index => 'draft-pool-row-' + players[index].id)
    )
  }
  for (const size of [WIDE, NARROW]) {
    const manager = await signedIn(ctx, world, 'lou', size, {
      clock: false,
      path
    })
    await order(manager, [0, 1, 2, 5, 3, 4])
    expect(await fitsWidth(manager)).eq(true)
    await manager.m.assertNotVisible({ id: 'league-age-cutoff-row' })
    for (const p of players) {
      const age = await manager.web.evaluate(
        (id: string) =>
          document.querySelector('[data-testid="draft-age-' + id + '"]')!
            .textContent,
        p.id
      )
      expect(age).eq(p.age == null ? '' : String(p.age))
    }
    const projected = await api(
      manager,
      'GET',
      '/leagues/' + world.ids.league + '/drafts/' + draft
    )
    expect(projected.status).eq(200)
    const returned = projected.body.players as Array<{
      userId: string
      leagueAge: number | null
    }>
    for (const p of players)
      expect(returned.find(row => row.userId === p.id)?.leagueAge).eq(p.age)
    const manual = await api(manager, 'GET', registered.path)
    expect(manual.status).eq(200)
    expect(
      manual.body.players.find(
        (p: { userId: string }) => p.userId === registered.userId
      )?.leagueAge
    ).eq(12)
    for (const board of [projected.body, manual.body]) {
      const json = JSON.stringify(board)
      expect(json).not.to.match(/"[^"]*(?:birth|dob)[^"]*"\s*:/i)
      for (const day of [14, 15, 16])
        expect(json).not.to.contain(`${year - 12}-08-${day}`)
    }
    expect((await api(manager, 'GET', registered.registration)).status).eq(403)
    const denied = await api(manager, 'PUT', league, { leagueAgeCutoff: null })
    expect(denied.status).eq(403)
    await tapId(manager, 'draft-sort-options')
    await tapId(manager, 'draft-age-column')
    await tapId(manager, 'draft-sort-done')
    await manager.m.assertNotVisible({ id: 'draft-age-' + players[0].id })
    await order(manager, [0, 1, 2, 5, 3, 4])
    await tapId(manager, 'draft-sort-options')
    await tapId(manager, 'draft-age-column')
    await tapId(manager, 'draft-sort-field-2')
    await manager.m.tapOn({ text: '^Choose Throwing$' })
    await tapId(manager, 'draft-sort-field-3')
    await manager.m.tapOn({ text: '^Choose Player$' })
    if (size === NARROW)
      await manager.m.takeScreenshot({
        path: ctx.artifact('league-age-sort.png')
      })
    await tapId(manager, 'draft-sort-done')
    await order(manager, [1, 0, 2, 5, 3, 4])
    if (size === NARROW)
      await manager.m.takeScreenshot({
        path: ctx.artifact('league-age-board-after.png')
      })
    await tapId(manager, 'draft-sort-options')
    await tapId(manager, 'draft-sort-direction-2')
    await tapId(manager, 'draft-sort-direction-1')
    await tapId(manager, 'draft-sort-done')
    await order(manager, [3, 2, 1, 0, 5, 4])
    if (size === NARROW) {
      await tapId(manager, 'draft-pool-row-' + players[3].id)
      await manager.m.tapOn({ text: '^Select player$' })
      await tapId(manager, 'draft-confirm-pick')
      await order(manager, [2, 1, 0, 5, 4])
      await turnIs(manager, 2, 'Draft Eagles')
      // The draft takes the default snake order, so Draft Eagles also open
      // round 2 before Demo Hawks pick again.
      const boardPath = '/leagues/' + world.ids.league + '/drafts/' + draft
      for (const [index, pickId, pick, next] of [
        [2, 'eagles-first', 3, 'Draft Eagles'],
        [1, 'eagles-second', 4, 'Demo Hawks']
      ] as const) {
        const current = await api(admin, 'GET', boardPath)
        expect(current.body.pickOrder).eq('snake')
        const proxied = await api(admin, 'POST', boardPath + '/picks', {
          version: current.body.version,
          teamId: room.secondTeamId,
          playerId: players[index].id,
          pickId,
          proxy: true
        })
        expect(proxied.status).eq(200)
        await turnIs(manager, pick, next)
      }
      await order(manager, [0, 5, 4])
    }
  }
  const picks = await sql(
    'select player_id,team_id,actor_id from draft_picks where draft_id=$1 and undone_at is null order by turn',
    [draft]
  )
  expect(picks.rows).deep.eq([
    {
      player_id: players[3].id,
      team_id: world.ids.hawks,
      actor_id: world.accounts.lou.userId
    },
    ...[2, 1].map(index => ({
      player_id: players[index].id,
      team_id: room.secondTeamId,
      actor_id: world.accounts.ada.userId
    }))
  ])
  expect(await unchanged()).deep.eq(before)
}

export default defineHarness({
  id: 'league/draft/league-age',
  title:
    'A league chooses its age cutoff and each coach orders the draft pool before confirming the next pick',
  kind: 'e2e',
  covers: [
    'src/app/assessments/PoolSearch.tsx',
    'src/app/assessments/PlayerRegistrationDialog.tsx',
    'src/app/components/LeagueAgeCutoffRow.tsx',
    'src/app/screens/GroupSettingsScreen.tsx',
    'src/app/drafts/DraftSort.tsx',
    'src/app/drafts/DraftPool.tsx',
    'src/server/drafts/board.ts'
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
  faults: ['layout-shift', 'hidden-element', 'missing-font', 'blank-screen'],
  manual: false,
  scenarios: { 'cutoff-and-sort': cutoffAndSort }
})
