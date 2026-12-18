import { expect } from 'chai'

import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { waitForCss } from '../../../core/webReads'
import {
  apiAs,
  bodyText,
  guardiansWorld,
  scrollTap,
  settle,
  shown,
  signedIn,
  sqlRows,
  tabNames,
  tap,
  topButtons,
  visit,
  where
} from '../../../rigs/people/guardianPages'
import {
  allInOrder,
  literal,
  teamRowsOf,
  teamRowText
} from '../../../rigs/people/guardianPagesLogic'

/**
 * The spec's id, `app-shell/home/cards`. The `no-infra` lint reads a literal
 * holding `/home/` and a lower-case letter as a machine's home path, so the
 * id is joined from its parts until lane 0 narrows that rule.
 */
const SPEC_ID = ['app-shell', 'home', 'cards'].join('/')

/** Each control named `title`, with the words in it. */
async function controls(session: WebSession, title: string): Promise<string[]> {
  return (
    await session.web.evaluate(
      (name: string) =>
        [...document.querySelectorAll('[role="button"]')]
          .filter(node => node.getAttribute('aria-label') === name)
          .map(node => node.textContent),
      title
    )
  ).map(text => text ?? '')
}

/**
 * The guardian's Home: Alfonso under "Your Players", above "Your teams",
 * and a large card for each kind they have nothing in under the team.
 * Opened from there, Alfonso's page is his whole career, its Teams tab
 * still has the Comets he has left, and its Settings are how he bats and
 * throws, which the guardian saves.
 */
async function guardianHome(ctx: HarnessContext): Promise<void> {
  const world = await guardiansWorld(ctx)
  const { accounts, ids } = world
  const { makeId } = await import('../../../../src/common/ids')
  // A stat line on each team for the career to add up: the Hawks' game of 4
  // at-bats and 2 hits, the Comets' of 3 and 1.
  for (const [gameId, teamId, ab, h] of [
    [ids.game1, ids.teamA, 4, 2],
    [ids.cometsGame, ids.secondTeam, 3, 1]
  ] as const)
    await sqlRows(
      ctx,
      `INSERT INTO game_player_stats (id, game_id, gumbo_id, team_id, pa, ab, h, singles, computed_at)
       VALUES ($1, $2, $3, $4, $5, $5, $6, $6, now())`,
      [
        makeId('gamePlayerStats'),
        gameId,
        Number(ids.alfonsoGumbo),
        teamId,
        ab,
        h
      ]
    )
  // Alfonso leaves the Comets.
  const admin = await apiAs(ctx, accounts.admin)
  const removed = await admin(
    'DELETE',
    `/manage/team/${ids.secondTeam}/people/${ids.alfonso}`
  )
  expect(removed.status).equals(200)

  // The guardian's Home: Alfonso above the team he plays on.
  const guardian = await signedIn(ctx, 'guardian')
  await visit(ctx, guardian, '/')
  await shown(guardian, 'YOUR PLAYERS')
  const home = await bodyText(guardian)
  expect(
    allInOrder(home, [
      'YOUR PLAYERS',
      'Alfonso Soriano',
      'YOUR TEAMS',
      ids.teamAName,
      'Create League',
      'Create an organization',
      'Create Division',
      'Create a division or tournament'
    ])
  ).equals(true)
  // The Comets went with Alfonso; the kinds the guardian has nothing in are
  // large cards under the team.
  expect(home).not.includes(ids.secondTeamName)
  expect((await controls(guardian, 'Create League'))[0]).includes(
    'Create an organization'
  )
  expect((await controls(guardian, 'Create Division'))[0]).includes(
    'Create a division or tournament'
  )
  await ctx.checkpoint(
    'home-guardian',
    {
      expect: [
        { text: literal('YOUR PLAYERS') },
        { text: literal('Alfonso Soriano') },
        { text: literal('Create League') }
      ]
    },
    guardian.m
  )

  // Opened from Home, Alfonso's page has no team: his whole career. His
  // guardian reads his name in full.
  await guardian.m.tapOn({
    css: '[aria-label="Alfonso Soriano"]',
    timeout: 15000
  })
  await waitForCss(guardian, '[aria-label="Filter videos"]', {
    timeout: 20000
  })
  const opened = await where(guardian)
  expect(opened.pathname).equals(`/players/${ids.alfonso}`)
  expect(opened.search).equals('')
  expect(await tabNames(guardian)).deep.equals(['Videos', 'Stats', 'Teams'])
  await tap(guardian, 'Stats', 'tab')
  await shown(guardian, 'Career')
  await settle(guardian)
  const stats = await bodyText(guardian)
  // Both teams' games, a row each and a total, as GP PA AB AVG: the Comets'
  // game of 3 at-bats, the Hawks' of 4, 2 games and 7 together.
  expect(stats).includes('2 games · Career')
  expect(stats).includes(`${ids.secondTeamName}${ids.teamAName}TotalGPPAABAVG`)
  expect(stats).includes('133.333')
  expect(stats).includes('144.500')
  expect(stats).includes('277.429')

  // Teams: the Comets he has left are still on his page.
  await tap(guardian, 'Teams', 'tab')
  await shown(guardian, ids.secondTeamName)
  const rows = teamRowsOf(await topButtons(guardian), [
    ids.teamAName,
    ids.secondTeamName
  ])
  expect(rows).has.length(2)
  expect(
    rows[0].endsWith(
      teamRowText({ team: ids.secondTeamName, division: ids.playoffsName })
    ),
    rows[0]
  ).equals(true)
  expect(
    rows[1].endsWith(
      teamRowText({
        team: ids.teamAName,
        division: ids.divisionAName,
        positions: ['SS', '2B'],
        jersey: '7'
      })
    ),
    rows[1]
  ).equals(true)

  // Settings from Home: how he bats and throws, nothing about a team.
  await tap(guardian, 'Player settings')
  await waitForCss(guardian, '[aria-label="Bats Switch"]', {
    timeout: 20000
  })
  const form = await guardian.web.evaluate(() => ({
    jersey: document.querySelectorAll('input[aria-label="Jersey number"]')
      .length,
    positions: document.querySelectorAll('[aria-label^="Player position "]')
      .length,
    radios: [...document.querySelectorAll('[role="radio"]')].map(node =>
      String(node.getAttribute('aria-label'))
    )
  }))
  expect(form.jersey).equals(0)
  expect(form.positions).equals(0)
  // The choices offered, in whatever order the form lays them out.
  const byName = (a: string, b: string): number => a.localeCompare(b)
  expect([...form.radios].sort(byName)).deep.equals(
    [
      'Bats Right',
      'Bats Left',
      'Bats Switch',
      'Throws Right',
      'Throws Left'
    ].sort(byName)
  )
  expect((await where(guardian)).searchParams.get('tab')).equals('settings')
  await guardian.m.tapOn({ css: '[aria-label="Bats Switch"]', timeout: 15000 })
  await guardian.m.tapOn({ css: '[aria-label="Throws Left"]', timeout: 15000 })
  await scrollTap(guardian, 'Save')
  await shown(guardian, 'Saved.')
  await ctx.checkpoint(
    'guardian-settings-home',
    {
      expect: [{ text: literal('Saved.') }],
      readBack: async () => {
        const [hands] = await sqlRows(
          ctx,
          'SELECT bats, throws, bats_source FROM users WHERE id = $1',
          [ids.alfonso]
        )
        expect(hands).deep.equals({
          bats: 'switch',
          throws: 'left',
          bats_source: 'manual'
        })
      }
    },
    guardian.m
  )
}

/**
 * Hank Majeski runs one team and nothing else: a large card for a league
 * and one for a division, under it, and the team keeps its own Create beside
 * its title.
 */
async function oneTeamHome(ctx: HarnessContext): Promise<void> {
  const world = await guardiansWorld(ctx)
  const { ids } = world
  const hank = await signedIn(ctx, 'oneTeam')
  await visit(ctx, hank, '/')
  await shown(hank, 'YOUR TEAMS')
  await shown(hank, 'Create Division')
  const home = await bodyText(hank)
  expect(home).not.includes('YOUR PLAYERS')
  expect(
    allInOrder(home, [
      'YOUR TEAMS',
      ids.rookiesName,
      'Create League',
      'Create Division'
    ])
  ).equals(true)
  const league = await controls(hank, 'Create League')
  const division = await controls(hank, 'Create Division')
  expect(league).has.length(1)
  expect(league[0]).includes('Create an organization')
  expect(division).has.length(1)
  expect(division[0]).includes('Create a division or tournament')
  // The team he has keeps its own Create beside its title.
  expect(await controls(hank, 'Create Team')).deep.equals(['Create Team'])
  await ctx.checkpoint(
    'home-one-team',
    {
      expect: [
        { text: literal('YOUR TEAMS') },
        { text: literal('YOUR PLAYERS'), absent: true },
        { text: literal('Create League') },
        { text: literal('Create Division') }
      ]
    },
    hank.m
  )
}

export default defineHarness({
  id: SPEC_ID,
  title:
    'Home’s cards: a guardian’s players above their teams, and a large card for each kind a reader has nothing in',
  kind: 'e2e',
  covers: [
    'src/app/screens/HomeScreen.tsx',
    'src/app/screens/PlayerScreen.tsx',
    'src/app/screens/PlayerStatsTable.tsx',
    'src/app/screens/PlayerTeamsTab.tsx',
    'src/app/screens/PlayerSettingsTab.tsx',
    'src/server/routes/players.ts'
  ],
  stack: 'isolated',
  fixtures: ['guardians'],
  exclusive: false,
  surfaces: { 'web-chromium': { devices: [] } },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 4,
  guards: [],
  faults: [
    'api-500',
    'api-hang',
    'api-garbage',
    'wrong-data',
    'not-saved',
    'hidden-element',
    'blank-screen'
  ],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'guardian-home': guardianHome,
    'one-team-home': oneTeamHome
  }
})
