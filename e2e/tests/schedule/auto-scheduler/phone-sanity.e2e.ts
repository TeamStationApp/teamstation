import type { CrossGroup } from '../../../../src/common/divisionScheduling'
import { launchAppFresh } from '../../../core/cloudPhone'
import type { FixtureManifest } from '../../../core/fixtures'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  appLink,
  openInApp,
  pointAtStack
} from '../../../rigs/app/pointAtStack'
import { BUILDING } from '../../../rigs/schedule/autoScheduler'
import {
  literal,
  refuseLocation,
  sqlRows
} from '../../../rigs/schedule/divisionStages'
import { previewPillsShow } from '../../../rigs/schedule/previewPills'
import {
  divisionOf,
  type LeagueKey,
  leagueOf,
  majorsGroup,
  schedulerPath,
  WORLD
} from '../../../rigs/schedule/runWorld'

/**
 * The Auto-Scheduler's screens in the phone apps, on the `run-leagues` world:
 * each opens once, whole, and is photographed. The web specs prove the rest.
 */

/** The app on the phone, signed in as the leagues' admin. */
interface Phone {
  m: any
  world: FixtureManifest
  platform: 'ios' | 'android'
  /** Opens a page of the app from a stopped app. */
  open: (path: string) => Promise<void>
  /** Keeps the screen as the scenario's proof. */
  photograph: (screen: string) => Promise<void>
}

async function phoneOf(ctx: HarnessContext): Promise<Phone> {
  const platform = ctx.surface === 'android-app' ? 'android' : 'ios'
  const world = await ctx.fixture(WORLD)
  const appId = ctx.app(`teamstation-${platform}`)
  const m = await ctx.attach('phone', { platform, appId })
  if (platform === 'android') {
    await launchAppFresh(m, { appId })
    await pointAtStack(m, ctx.stack.origin, appId)
  } else {
    await m.launchApp({ appId, stopApp: true, permissions: { all: 'unset' } })
  }
  await ctx.signIn('admin', m)
  return {
    m,
    world,
    platform,
    open: async path => {
      await openInApp(m, appId, appLink(path))
      await m.waitForAnimationToEnd()
      if (platform === 'ios') await refuseLocation(m, 4000)
    },
    photograph: async screen => {
      await m.waitForAnimationToEnd()
      await m.takeScreenshot(ctx.artifact(`phone-${platform}-${screen}.png`))
    }
  }
}

/** Keeps Westside's run in the stack's database, as its screens save it. */
async function keptRun(
  ctx: HarnessContext,
  world: FixtureManifest,
  added: LeagueKey[],
  groups: CrossGroup[] = []
): Promise<void> {
  await sqlRows(
    ctx,
    'update league_schedule_setups set cross_schedule = $1 where league_id = $2',
    [
      JSON.stringify({
        leagues: added.map(key => ({
          leagueId: leagueOf(world, key),
          seasonId: world.ids[`${key}CurrentSeason`]
        })),
        groups,
        countInBoth: true
      }),
      leagueOf(world, 'westside')
    ]
  )
}

async function autoSchedulerSteps(ctx: HarnessContext): Promise<void> {
  const { m, world, open, photograph } = await phoneOf(ctx)
  await keptRun(
    ctx,
    world,
    ['eastside'],
    [majorsGroup(world, ['westside', 'eastside'], 3)]
  )
  await open(schedulerPath(world))
  await ctx.checkpoint(
    'steps',
    {
      expect: [
        { text: '.*Step 1:.*', timeout: 30_000 },
        { text: `.*${literal(`Eastside ${world.nonce}`)}.*` }
      ]
    },
    m
  )
  await photograph('auto-scheduler-steps')
  await m.scrollUntilVisible({
    element: { text: '.*Step 9:.*' },
    timeout: 60_000,
    maxScrolls: 30
  })
  await m.scrollUntilVisible({ element: { text: 'Build schedule' } })
}

async function leagueSearch(ctx: HarnessContext): Promise<void> {
  const { m, world, open, photograph } = await phoneOf(ctx)
  await open(schedulerPath(world))
  await m.tapOn({ id: 'search-leagues', timeout: 30_000 })
  await m.waitForAnimationToEnd()
  // Docked on a phone, the field takes the keyboard only once it is tapped.
  await m.tapOn({ id: 'search-field-input', timeout: 15_000 })
  const add = `Add Eastside ${world.nonce}`
  await m.inputText({ text: `Eastside ${world.nonce}` })
  // Found with the keyboard up, the field docked above it.
  await ctx.checkpoint(
    'found',
    { expect: [{ text: `.*${literal(add)}.*`, timeout: 30_000 }] },
    m
  )
  await photograph('league-search')
}

async function groupDivisions(ctx: HarnessContext): Promise<void> {
  const { m, world, open, photograph } = await phoneOf(ctx)
  await keptRun(
    ctx,
    world,
    ['eastside', 'northside'],
    [majorsGroup(world, ['westside', 'eastside'], 3)]
  )
  await open(schedulerPath(world, '/groups'))
  await ctx.checkpoint(
    'grid',
    {
      expect: [
        { text: '.*Minors.*', timeout: 30_000 },
        { text: '.*Majors.*' },
        { text: '.*How it works.*' }
      ]
    },
    m
  )
  await photograph('group-divisions')
}

async function fieldRanks(ctx: HarnessContext): Promise<void> {
  const { m, world, open, photograph } = await phoneOf(ctx)
  await open(
    schedulerPath(
      world,
      `/ranks/games/${encodeURIComponent(leagueOf(world, 'westside'))}`
    )
  )
  await ctx.checkpoint(
    'table',
    {
      expect: [{ text: '.*Majors.*', timeout: 30_000 }, { text: '.*Field 1.*' }]
    },
    m
  )
  await photograph('field-ranks')
}

async function practiceSteps(ctx: HarnessContext): Promise<void> {
  const { m, world, open, photograph } = await phoneOf(ctx)
  await open(
    schedulerPath(
      world,
      `/divisions/${encodeURIComponent(divisionOf(world, 'westside', 'Majors'))}/practices`
    )
  )
  await ctx.checkpoint(
    'steps',
    { expect: [{ text: '.*Step 1:.*', timeout: 30_000 }] },
    m
  )
  // The last step is the table of teams by weekdays.
  await m.scrollUntilVisible({
    element: { text: '.*Westside Foxes.*' },
    timeout: 60_000,
    maxScrolls: 20,
    centerElement: true
  })
  await photograph('practice-steps')
}

/**
 * The build's window over the scheduler, then the preview it opens, whose
 * chosen tabs can be read.
 */
async function buildWindow(ctx: HarnessContext): Promise<void> {
  const { m, world, platform, open, photograph } = await phoneOf(ctx)
  await open(schedulerPath(world))
  await m.scrollUntilVisible({
    element: { text: 'Build schedule' },
    timeout: 60_000,
    maxScrolls: 30
  })
  await m.tapOn({ text: 'Build schedule' })
  await m.assertVisible({ text: BUILDING, timeout: 15_000 })
  await photograph('build-window')
  await ctx.checkpoint(
    'built',
    { expect: [{ text: 'Schedule preview', timeout: 180_000 }] },
    m
  )
  await previewPillsShow(m, ['Majors', 'Minors'], strip =>
    ctx.artifact(`phone-${platform}-preview-${strip}.png`)
  )
}

export default defineHarness({
  id: 'schedule/auto-scheduler/phone-sanity',
  title: 'Each new screen of the Auto-Scheduler opens whole in the phone apps',
  kind: 'e2e',
  covers: [
    'src/app/screens/AutoSchedulerScreen.tsx',
    'src/app/screens/LeagueSearchScreen.tsx',
    'src/app/screens/GroupDivisionsScreen.tsx',
    'src/app/screens/FieldRanksScreen.tsx',
    'src/app/screens/DivisionPracticesScreen.tsx',
    'src/app/components/ScheduleBuildModal.tsx',
    'src/app/screens/SchedulePreviewScreen.tsx',
    'src/app/components/InPlaceFade.tsx',
    'src/app/components/Reveal.tsx',
    'src/app/components/CardSwap.tsx'
  ],
  stack: 'isolated',
  fixtures: [WORLD],
  exclusive: false,
  surfaces: {
    'ios-app': {
      devices: [{ role: 'phone', needs: ['ios-phone'], simulator: 'allowed' }]
    },
    'android-app': {
      devices: [
        { role: 'phone', needs: ['android-phone'], simulator: 'allowed' }
      ]
    }
  },
  services: [],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 8,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'auto-scheduler-steps': autoSchedulerSteps,
    'league-search': leagueSearch,
    'group-divisions': groupDivisions,
    'field-ranks': fieldRanks,
    'practice-steps': practiceSteps,
    'build-window': buildWindow
  }
})
