import { expect } from 'chai'

import { launchAppFresh } from '../../../core/cloudPhone'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  appLink,
  openInApp,
  pointAtStack
} from '../../../rigs/app/pointAtStack'
import { savedOrder, seedTeamSetup } from '../../../rigs/league/draftTeamSetup'
import {
  type Bounds,
  flatten,
  type HierarchyNode,
  label
} from '../../../rigs/people/pinnedHeadLogic'

type Phone = Awaited<ReturnType<HarnessContext['attach']>>

const sleep = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/**
 * Taps the control whose text matches `name` once its centre stands clear of
 * what floats over the page's foot: Step 2's docked player search and the
 * tab bar above it. A row under them is on screen, so scrolling it "into
 * view" stops at once, and a tap at its centre lands on the search field.
 * The page is swiped up a little at a time until the row clears them.
 */
async function tapClearOfDock(m: Phone, name: RegExp): Promise<void> {
  for (let i = 0; i < 8; i++) {
    const nodes = flatten((await m.hierarchy()) as HierarchyNode)
    const boxes = nodes.flatMap(node =>
      node.bounds != null && node.bounds.height > 0
        ? [{ node, box: node.bounds }]
        : []
    )
    const screen = boxes
      .map(b => b.box)
      .reduce((a, b): Bounds =>
        b.width * b.height > a.width * a.height ? b : a
      )
    const floats = boxes
      .filter(
        ({ node }) =>
          node.id?.endsWith('search-dock') === true ||
          node.id?.endsWith('tab-bar-capsule') === true
      )
      .map(b => b.box.y)
    const floor = Math.min(screen.y + screen.height, ...floats)
    const top = screen.y + screen.height * 0.15
    const row = boxes.find(({ node }) => name.test(label(node)))?.box
    const y = row == null ? undefined : row.y + row.height / 2
    if (row != null && y != null && y > top && y < floor - 24) {
      await m.tapOn({
        point: `${Math.round(row.x + row.width / 2)},${Math.round(y)}`
      })
      return
    }
    // Up the page by a third of the screen, or down when the row is above.
    const x = Math.round(screen.x + screen.width * 0.85)
    const mid = screen.y + screen.height * 0.5
    const by = (y != null && y <= top ? -1 : 1) * screen.height * 0.3
    await m.swipe({
      start: `${x}, ${Math.round(mid + by / 2)}`,
      end: `${x}, ${Math.round(mid - by / 2)}`,
      duration: 800
    })
    await sleep(700)
  }
  throw new Error(`${String(name)} never came clear of the docked search`)
}

/** The refusal Add teams showed on the phone apps before the query fix. */
const REFUSAL = 'Pool search cannot be combined with other collection filters'

/**
 * Add teams on the Android app: two letters of a team in the league's
 * division list it with no error line, a tap stages it with its row's switch
 * on, and Save saves it into the draft's team order.
 */
async function addTeamsNative(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('umpire-league')
  const setup = await seedTeamSetup(ctx, world)
  const { hawks, comets, foxes, owls } = setup.teams
  const appId = ctx.app('teamstation-android')
  const m = await ctx.attach('phone', { platform: 'android', appId })
  await launchAppFresh(m, { appId })
  await pointAtStack(m, ctx.stack.origin, appId)
  await ctx.signIn('ada', m)
  await openInApp(m, appId, appLink(setup.path))

  // Step 1: draft setup's Step 3, Select teams and order, then Add teams,
  // tapped clear of Step 2's docked player search floating over the page's
  // foot, which would take the tap.
  await m.scrollUntilVisible({
    element: { text: '^Add teams$' },
    direction: 'DOWN',
    timeout: 20000
  })
  await tapClearOfDock(m, /^Add teams$/)

  // Step 2: two letters of a fixture team.
  await m.tapOn({ id: 'search-field-input', timeout: 15000 })
  await m.inputText({ text: 'Ow' })

  // Step 3: listed with no error line; added and saved into the order.
  await ctx.checkpoint(
    'team-found',
    {
      expect: [
        { text: '^Owls$', timeout: 20000 },
        { text: REFUSAL, absent: true }
      ]
    },
    m
  )
  await m.tapOn({ text: '^Owls$' })
  // Staged: its row's switch turns on, and now offers to remove it.
  await ctx.checkpoint(
    'team-staged',
    { expect: [{ text: '^Remove Owls$', timeout: 15000 }] },
    m
  )
  // The header action is Done until Add teams' Save replaces it.
  await m.tapOn({ text: '^(Save|Done)$' })
  // The order's last row can land under the tab bar and the docked search
  // field on a short phone: bring it up into view first.
  await m.scrollUntilVisible({
    element: { text: '^4\\. Owls$' },
    direction: 'DOWN',
    timeout: 20000
  })
  await ctx.checkpoint(
    'team-added',
    {
      expect: [{ text: '^4\\. Owls$', timeout: 20000 }],
      readBack: async () => {
        expect((await savedOrder(ctx, setup.draft)).map(t => t.team)).deep.eq([
          hawks,
          comets,
          foxes,
          owls
        ])
      }
    },
    m
  )
}

export default defineHarness({
  id: 'league/draft/native-team-setup',
  title:
    'A league administrator searches and adds a draft team from Add teams on the Android app',
  kind: 'e2e',
  covers: [
    'src/common/leagueDraftClient.ts',
    'src/common/leagueAssessmentClient.ts',
    'src/app/assessments/PoolSearch.tsx',
    'src/server/assessments/candidates.ts'
  ],
  stack: 'isolated',
  fixtures: ['umpire-league'],
  exclusive: false,
  surfaces: {
    'android-app': {
      devices: [
        { role: 'phone', needs: ['android-phone'], simulator: 'allowed' }
      ]
    }
  },
  services: [],
  apps: ['teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 5,
  guards: [],
  faults: ['api-500', 'not-saved', 'wrong-data'],
  manual: false,
  scenarios: { 'add-teams-native': addTeamsNative }
})
