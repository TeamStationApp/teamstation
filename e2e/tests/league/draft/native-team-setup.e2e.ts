import { expect } from 'chai'

import { launchAppFresh } from '../../../core/cloudPhone'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  appLink,
  openInApp,
  pointAtStack
} from '../../../rigs/app/pointAtStack'
import { savedOrder, seedTeamSetup } from '../../../rigs/league/draftTeamSetup'

/** The refusal Add teams showed on the phone apps before the query fix. */
const REFUSAL = 'Pool search cannot be combined with other collection filters'

/**
 * Add teams on the Android app: two letters of a team in the league's
 * season list it with no error line, a tap stages it with its row's switch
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

  // Step 1: draft setup's Step 3, Select teams and order, then Add teams.
  // Centred: at the screen's foot the row lies under Step 2's docked player
  // search, which would take the tap.
  await m.scrollUntilVisible({
    element: { text: '^Add teams$' },
    direction: 'DOWN',
    centerElement: true,
    timeout: 20000
  })
  await m.tapOn({ text: '^Add teams$' })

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
