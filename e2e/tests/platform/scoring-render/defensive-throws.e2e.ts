import { defineHarness, type HarnessContext } from '../../../core/spec'
import { DEFENSIVE_THROW_CASES } from '../../../rigs/platform/defensiveThrowCases'
import { serveFixturePage } from '../../../rigs/platform/fixturePage'

/** The phone the legacy fixture was played on, as a window. */
const PHONE_WINDOW = { width: 390, height: 844 }

/**
 * The fixture page (`src/test/scoringDefense.fixture.tsx`) on this surface's
 * browser: the phone's own browser on web-safari-ios, this machine's GPU
 * Chrome on web-chromium. Returns the maestro-d device that shows it.
 */
async function openDefensePage(ctx: HarnessContext): Promise<any> {
  const url = await serveFixturePage(ctx, 'scoring-defense', {
    '/cases': DEFENSIVE_THROW_CASES
  })
  if (ctx.surface === 'web-safari-ios')
    return await ctx.mobileBrowser('phone', url)
  const { m } = await ctx.browser(PHONE_WINDOW)
  await m.openLink({ link: url })
  return m
}

/** `text` as a whole-label maestro-d pattern. */
const exactly = (text: string): string =>
  `^${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`

/**
 * The real interpreter's 6-4-3 double play and 3-1 ground out, and a failed
 * pickoff, each played through production scoring onto the 3D field from a
 * fresh board, until every throw and run is done ("— Complete").
 */
export default defineHarness({
  id: 'platform/scoring-render/defensive-throws',
  title:
    'The field draws the interpreter’s 6-4-3, 3-1 and a failed pickoff through to completion',
  kind: 'e2e',
  covers: [
    'src/app/field/BaseballScreen.tsx',
    'src/app/scoring/scoringMachine.ts',
    'src/app/scoring/scoringMotion.ts',
    'src/test/scoringDefense.fixture.tsx'
  ],
  stack: 'isolated',
  fixtures: [],
  exclusive: false,
  surfaces: {
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['gpu'] }
    },
    'web-safari-ios': {
      devices: [
        { role: 'phone', needs: ['ios-phone', 'gpu'], simulator: 'never' }
      ]
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 4,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'defensive-throws': async ctx => {
      const m = await openDefensePage(ctx)
      await m.assertVisible({ text: exactly('Play 6-4-3'), timeout: 30000 })
      await ctx.checkpoint('ready', {
        expect: [
          { text: '^Ready — ' },
          { text: exactly('Play 3-1') },
          { text: exactly('Play Pickoff') }
        ]
      })
      const plays = [
        { label: '6-4-3', said: DEFENSIVE_THROW_CASES[0].said },
        { label: '3-1', said: DEFENSIVE_THROW_CASES[1].said },
        { label: 'Pickoff', said: 'Failed pickoff' }
      ]
      for (const { label, said } of plays) {
        await m.tapOn({ text: exactly(`Play ${label}`) })
        // Every throw and run of the play drawn, the board at rest.
        await m.assertVisible({
          text: exactly(`${said} — Complete`),
          timeout: 30000
        })
        await ctx.checkpoint(`defense-${label.toLowerCase()}`, {
          expect: [
            { text: exactly(`${said} — Complete`) },
            { text: `${said} — Animating`, absent: true }
          ],
          golden: {}
        })
      }
    }
  }
})
