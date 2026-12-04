import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import {
  feedPairs,
  label,
  TEAM_NAME,
  teamPath
} from '../../../rigs/people/pinnedHeadLogic'
import {
  check,
  nodesOf,
  onPhone,
  open,
  tapAt
} from '../../../rigs/people/pinnedHeadPhone'

/**
 * The iPhone app's team screen on the `team-schedule` world, as its
 * `member` reads it: the nav bar's Schedule still writes each game on two
 * lines, its two teams one above the other. The legacy module ran this
 * check (E10) on iOS only; the pinned pills on both phones are
 * `people/team-screen/pinned-head-device`.
 */
export default defineHarness({
  id: 'people/team-screen/pinned-head-device-ios',
  title:
    "On an iPhone, the nav bar's schedule writes each game's two teams on two lines",
  kind: 'e2e',
  covers: [
    'src/app/screens/TeamScreen.tsx',
    'src/app/screens/PlayerScreen.tsx',
    'src/app/components/PinnedBands.tsx',
    'src/app/components/HandoffView.tsx',
    'src/app/components/usePinnedHead.ts',
    'src/app/components/pageScroll.ts',
    'src/server/routes/teams.ts',
    'src/server/routes/players.ts'
  ],
  stack: 'isolated',
  fixtures: ['team-schedule'],
  exclusive: false,
  surfaces: {
    'ios-app': {
      devices: [{ role: 'phone', needs: ['ios-phone'], simulator: 'allowed' }]
    }
  },
  services: [],
  apps: ['teamstation-ios'],
  secrets: [],
  costUsd: 0,
  minutes: 2,
  guards: [],
  faults: ['api-500', 'api-hang', 'wrong-data', 'app-crash'],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    // E10 — the nav bar's schedule still writes two lines a row, on iOS.
    'navbar-rows': async ctx => {
      await onPhone(ctx, 'navbar-rows', 'member', async (phone, world) => {
        await open(phone, teamPath(world))
        const nav = (await nodesOf(phone))
          .filter(n => label(n) === 'Schedule' && n.bounds != null)
          .sort((a, b) => b.bounds!.y - a.bounds!.y)[0]?.bounds
        if (nav == null) expect.fail('the nav bar has no Schedule')
        await tapAt(phone, nav)
        await phone.m.assertVisible({
          text: `.*@ ${TEAM_NAME}.*`,
          timeout: 15000
        })
        const feed = (await nodesOf(phone)).map(label).join('\n')
        check(
          phone,
          feedPairs(feed, 'Falcons', TEAM_NAME),
          `E10: Falcons / @ ${TEAM_NAME}`
        )
        check(
          phone,
          feedPairs(feed, TEAM_NAME, 'Pelicans'),
          `E10: ${TEAM_NAME} / @ Pelicans`
        )
        await ctx.checkpoint('navbar-schedule', {
          expect: [{ text: `.*@ ${TEAM_NAME}.*` }]
        })
      })
    }
  }
})
