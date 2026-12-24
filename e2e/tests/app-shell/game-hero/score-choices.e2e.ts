import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import {
  originOf,
  shownText,
  waitForPath,
  waitForText,
  windowAs,
  WINDOWS
} from '../../../rigs/app-shell/gameHero'

/** Back, as the browser's own button takes it. */
const BACK = { script: 'history.back(); return true' }

export default defineHarness({
  id: 'app-shell/game-hero/score-choices',
  title:
    'Score opens the scoring choices, copies the scoreboard link, and comes back from the scorer and the dashboard',
  kind: 'e2e',
  covers: [
    'src/app/scoreboard/ScoreGameScreen.tsx',
    'src/app/screens/GameScreen.tsx',
    'src/app/navigation/routes.ts'
  ],
  stack: 'isolated',
  fixtures: ['game-hero'],
  exclusive: false,
  surfaces: {
    'web-chromium': {
      devices: [],
      // Full game scoring opens the scorer, which draws the field in 3D.
      browser: { role: 'browser', needs: ['gpu'] }
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 5,
  guards: [],
  faults: [
    'api-500',
    'api-hang',
    'wrong-data',
    'hidden-element',
    'blank-screen'
  ],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'choices-and-back': async ctx => {
      const world = await ctx.fixture('game-hero')
      const origin = originOf(ctx)
      const game = world.ids.scheduledGame
      const link = `${new URL(origin).origin}/scoreboard/${game}`
      for (const window of WINDOWS) {
        const session = await windowAs(ctx, 'scorer', window)
        const { m } = session
        try {
          // The copied link is read back from the browser's own clipboard.
          await m.grantPermissions({
            origin,
            permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite']
          })
          await m.openLink({ link: `${origin}/games/${game}` })
          await m.tapOn({ text: '^Score$', timeout: 20000 })
          await waitForText(session, 'Full game scoring')
          await ctx.checkpoint(`choices-${window.name}`, {
            expect: [
              { text: 'Full game scoring' },
              { text: 'Scoreboard' },
              { text: 'Copy scoreboard link' }
            ],
            readBack: async () => {
              expect(await shownText(session)).includes(link)
            }
          })

          await m.tapOn({ text: 'Copy scoreboard link' })
          await waitForText(session, 'Copied')
          expect(
            await session.web.evaluate(
              async () => await navigator.clipboard.readText()
            ),
            'the copied link'
          ).equals(link)

          await m.tapOn({ text: 'Full game scoring' })
          await waitForPath(
            session,
            path => path.endsWith(`/games/${game}/score`),
            'the scorer'
          )
          await ctx.checkpoint(`scorer-${window.name}`, {
            expect: [{ text: 'Full game scoring', absent: true }]
          })
          await m.evalBrowserScript(BACK)
          await waitForText(session, 'Full game scoring')

          await m.tapOn({ text: '^Scoreboard$' })
          await waitForPath(
            session,
            path => path.includes(`/games/${game}/scoreboard-override`),
            'the dashboard'
          )
          await waitForText(session, world.ids.homeTeamName)
          await ctx.checkpoint(`dashboard-${window.name}`, {
            expect: [{ text: world.ids.homeTeamName }]
          })
          await m.evalBrowserScript(BACK)
          await waitForText(session, 'Full game scoring')
          await ctx.checkpoint(`choices-again-${window.name}`, {
            expect: [{ text: 'Full game scoring' }]
          })
        } finally {
          await session.close()
        }
      }
    }
  }
})
