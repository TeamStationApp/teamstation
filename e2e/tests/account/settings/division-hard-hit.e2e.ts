import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import {
  api,
  contains,
  evaluate,
  go,
  labelled,
  near,
  openSettings,
  tap
} from './settingsScreens'

/**
 * The exit velocity a division counts as hard hit, set on its settings: 50
 * until it is changed, saved a moment after the last tap, and on no team's
 * settings.
 */

const SPEED = 'Hard hit speed (mph)'

export default defineHarness({
  id: 'account/settings/division-hard-hit',
  title:
    'A division’s administrator sets the speed its hard-hit balls are counted by, and it stays set',
  kind: 'e2e',
  covers: [
    'src/app/screens/GroupSettingsScreen.tsx',
    'src/app/screens/HardHitSpeedRow.tsx',
    'src/app/components/settings/SettingStepperRow.tsx',
    'src/common/hardHit.ts',
    'src/server/routes/groups.ts'
  ],
  stack: 'isolated',
  fixtures: ['settings-league'],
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
  faults: ['wrong-data', 'not-saved'],
  manual: false,
  scenarios: {
    speed: async ctx => {
      const opened = await openSettings(ctx)
      const { web, ids } = opened
      const settings = `/groups/division/${ids.divisionA}/settings`
      const stored = async (): Promise<unknown> =>
        (await api(web, 'GET', `/divisions/${ids.divisionA}`)).body.hardHitMph
      await go(opened, web, settings, 'DIVISION DETAILS')
      await near(web, `Increase ${SPEED}`)
      await ctx.checkpoint('speed-default', {
        expect: [{ text: SPEED }],
        readBack: async () => {
          expect(await labelled(web, `${SPEED}: 50`)).equals(true)
          expect(await stored(), 'nothing is set until it is changed').equals(
            null
          )
        }
      })

      await tap(web, `Increase ${SPEED}`)
      await tap(web, `Increase ${SPEED}`)
      await web.web.waitFor(
        async (path: string) => {
          const answer = await fetch(path, { credentials: 'include' })
          const { hardHitMph } = (await answer.json()) as {
            hardHitMph: unknown
          }
          return hardHitMph === 60
        },
        { timeout: 15000, pollMs: 500 },
        `/api/v1/divisions/${ids.divisionA}`
      )
      await go(opened, web, settings, 'DIVISION DETAILS')
      await near(web, `Increase ${SPEED}`)
      await ctx.checkpoint('speed-kept', {
        expect: [{ text: SPEED }],
        readBack: async () => {
          expect(await labelled(web, `${SPEED}: 60`)).equals(true)
          expect(await stored()).equals(60)
        }
      })

      // A team has none of its own.
      await go(
        opened,
        web,
        `/groups/team/${ids.teamA}/settings`,
        'TEAM DETAILS'
      )
      await contains(web, 'Playing Time Rules')
      await ctx.checkpoint('team-has-none', {
        expect: [{ text: 'TEAM DETAILS' }],
        readBack: async () => {
          expect(
            await evaluate(web, () => document.body.innerText)
          ).not.includes(SPEED)
        }
      })
    }
  }
})
