import { expect } from 'chai'

import { launchAppFresh } from '../../../core/cloudPhone'
import type { FixtureManifest } from '../../../core/fixtures'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  appLink,
  openInApp,
  pointAtStack
} from '../../../rigs/app/pointAtStack'
import {
  inOrder,
  pageLabels,
  type Phone,
  tapRow,
  turnOnPhone
} from '../../../rigs/league/draftTurn'
import { seedAgeRoom } from '../../../rigs/league/leagueAgeDraft'
import { stackSql } from '../../../rigs/umpires/seed'

type Room = Awaited<ReturnType<typeof seedAgeRoom>>

/** The draft setup's steps, which a started draft no longer shows. */
const SETUP = [
  '^Step \\d: ',
  '^Start draft',
  '^Add players from assessments',
  '^Add player manually',
  '^Add teams'
]

/**
 * The Age draft (Demo Hawks, Lou Gehrig its head coach, then Draft Eagles,
 * with no manager and a proxy allowed; six players from one assessment, in
 * a season with a year, so the league age cutoff is Step 1) on the phone
 * the surface names, and a way to sign in on it as a fixture account.
 */
async function onPhone(ctx: HarnessContext): Promise<{
  m: Phone
  world: FixtureManifest
  room: Room
  platform: 'ios' | 'android'
  as: (role: string) => Promise<void>
}> {
  const world = await ctx.fixture('umpire-league')
  const room = await seedAgeRoom(ctx, world)
  const platform = ctx.surface === 'ios-app' ? 'ios' : 'android'
  const appId = ctx.app(
    platform === 'ios' ? 'teamstation-ios' : 'teamstation-android'
  )
  const m = await ctx.attach('phone', { platform, appId })
  const as = async (role: string): Promise<void> => {
    await launchAppFresh(m, { appId })
    await pointAtStack(m, ctx.stack.origin, appId)
    await ctx.signIn(role, m)
    await openInApp(m, appId, appLink(room.path))
    await m.assertVisible({ text: '^Age draft$', timeout: 20000 })
  }
  return { m, world, room, platform, as }
}

/**
 * A league administrator's draft in setup reads as numbered steps, top to
 * bottom: Step 1 the league age cutoff, Step 2 the players (one card of
 * Add players from assessments, Add player manually, the sources and the
 * manual additions, the counts under it), Step 3 Add teams and the team
 * order, Step 4 the pick order, then Start draft, and the pool below.
 */
async function numberedSetup(ctx: HarnessContext): Promise<void> {
  const { m, platform, as } = await onPhone(ctx)
  await as('ada')
  const labels = await pageLabels(m)
  await m.takeScreenshot({
    path: ctx.artifact('numbered-setup-' + platform + '.png')
  })
  await ctx.checkpoint(
    'numbered-setup',
    {
      readBack: async () => {
        inOrder(
          labels,
          [
            '^Step 1: Choose league age cutoff \\(optional\\)$',
            '^League age cutoff',
            '^Step 2: Choose players$',
            '^Add players from assessments',
            '^Add player manually',
            '^Age draft readings',
            '^Manual additions',
            '^1 assessment · 6 distinct players · \\d+ unrated$',
            '^Step 3: Select teams and order$',
            '^Add teams',
            '^Team order$',
            '^(1\\. |Open |Reorder )Demo Hawks$',
            '^(2\\. |Open |Reorder )Draft Eagles$',
            '^Step 4: Select pick order$',
            '^Pick order$',
            '^Start draft',
            '^Draft pool · 6$'
          ],
          ['^Current pick · ', '^Draft settings$', '^Step 5: ']
        )
      }
    },
    m
  )
}

/**
 * After Start draft the steps are gone: the administrator sees the turn
 * rows, the commands, the pool, and Draft settings at the bottom. The
 * manager of the team on the turn sees the your-turn card, opens a player's
 * details, selects and confirms them; the turn moves to Draft Eagles, and
 * the screen still takes taps (the iOS freeze after a confirm).
 */
async function startedSummary(ctx: HarnessContext): Promise<void> {
  const { m, world, room, platform, as } = await onPhone(ctx)
  await as('ada')
  await tapRow(m, '^Start draft')
  await m.tapOn({ text: '^Confirm start$', timeout: 15000 })
  await turnOnPhone(m, 1, 'Demo Hawks')
  await m.takeScreenshot({
    path: ctx.artifact('started-summary-' + platform + '.png')
  })
  const labels = await pageLabels(m)
  await ctx.checkpoint(
    'started-summary',
    {
      readBack: async () => {
        inOrder(
          labels,
          [
            '^Current pick · #1$',
            '^Next team: Round 1 Pick #2$',
            '^Pause draft',
            '^Finish draft',
            '^Draft pool · 6$',
            '^\\d+ available · 0 picked$',
            '^Draft settings$',
            '^League age cutoff',
            '^Age draft readings',
            '^Manual additions',
            '^1 assessment · 6 distinct players',
            '^Team order$',
            '^Pick order$',
            '^Snake order$'
          ],
          [
            ...SETUP,
            '^Undo latest pick',
            '^Pick history$',
            // Demo Hawks has its manager and no proxy: not the admin's turn.
            '^Your turn to pick\\.$'
          ]
        )
      }
    },
    m
  )

  // The manager of the team on the turn.
  await as('lou')
  await turnOnPhone(m, 1, 'Demo Hawks')
  await ctx.checkpoint(
    'your-turn',
    {
      expect: [
        { text: '^Your turn to pick\\.$', timeout: 20000 },
        { text: '^Pick player below\\.$' }
      ]
    },
    m
  )
  await m.takeScreenshot({
    path: ctx.artifact('your-turn-' + platform + '.png')
  })
  const hank = room.players.find(p => p.name === 'Hank Aaron')!
  await tapRow(m, '^Player details for Hank')
  await m.assertVisible({ text: '.*Original readings', timeout: 15000 })
  await m.tapOn({ text: '^Select player$', timeout: 15000 })
  await m.assertVisible({
    text: 'Confirming reserves this player and advances the turn to Draft Eagles.',
    timeout: 15000
  })
  await m.tapOn({ id: 'draft-confirm-pick' })
  await turnOnPhone(m, 2, 'Draft Eagles')
  await m.assertNotVisible({ text: '^Your turn to pick\\.$', timeout: 15000 })
  // The next tap lands: another player's details open, and Done closes them.
  await tapRow(m, '^Player details for Zack')
  await ctx.checkpoint(
    'taps-after-confirm',
    { expect: [{ text: '.*Original readings', timeout: 15000 }] },
    m
  )
  await m.tapOn({ text: '^Done$', timeout: 15000 })
  await m.assertNotVisible({ text: '.*Original readings', timeout: 15000 })
  await m.scrollUntilVisible({
    element: { text: '^Pick history$' },
    direction: 'DOWN',
    timeout: 20000
  })
  const picks = await stackSql(ctx)(
    'select actor_id, player_id, team_id from draft_picks where draft_id=$1 and undone_at is null',
    [room.draft]
  )
  expect(picks.rows).deep.eq([
    {
      actor_id: world.accounts.lou.userId,
      player_id: hank.id,
      team_id: world.ids.hawks
    }
  ])
}

export default defineHarness({
  id: 'league/draft/native-setup-summary',
  title:
    'A league administrator sets a draft up in numbered steps on a phone, starts it, and the manager on the turn picks with the screen still taking taps',
  kind: 'e2e',
  covers: [
    'src/app/drafts/LeagueDraftScreen.tsx',
    'src/app/drafts/DraftPool.tsx',
    'src/app/drafts/DraftTeamOrder.tsx',
    'src/app/components/StepHeader.tsx'
  ],
  stack: 'isolated',
  fixtures: ['umpire-league'],
  exclusive: false,
  surfaces: {
    'ios-app': {
      devices: [{ role: 'phone', needs: ['ios-phone'], simulator: 'never' }]
    },
    'android-app': {
      devices: [{ role: 'phone', needs: ['android-phone'], simulator: 'never' }]
    }
  },
  services: [],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 8,
  guards: [],
  faults: ['app-crash'],
  manual: false,
  scenarios: {
    'numbered-setup': numberedSetup,
    'started-summary': startedSummary
  }
})
