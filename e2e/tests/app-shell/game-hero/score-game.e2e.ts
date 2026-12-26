import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  actionTop,
  measureRow,
  originOf,
  sectionPills,
  windowAs,
  WINDOWS
} from '../../../rigs/app-shell/gameHero'
import { heroLabels, WEB_DEVICE } from '../../../rigs/app-shell/gameHeroLogic'

/** The game sections that share the row under the hero. */
const PILLS = ['Box score', 'Videos']

/**
 * The scheduled game's page as `role`: whether Score is on the hero, above
 * Box score and Videos, in a desktop window and in a phone's.
 */
async function scoreOnHero(
  ctx: HarnessContext,
  role: 'scorer' | 'member'
): Promise<void> {
  const world = await ctx.fixture('game-hero')
  const wanted = heroLabels(world.ids[`${role}Roles`].split(','), WEB_DEVICE)
  for (const window of WINDOWS) {
    const session = await windowAs(ctx, role, window)
    try {
      await session.m.openLink({
        link: `${originOf(ctx)}/games/${world.ids.scheduledGame}`
      })
      await session.m.assertVisible({ text: 'Box score', timeout: 20000 })
      const pills = (await sectionPills(session.page)).filter(pill =>
        PILLS.includes(pill.label)
      )
      await ctx.checkpoint(`${role}-${window.name}`, {
        expect:
          role === 'scorer'
            ? [{ text: '^Score$' }, { text: 'Box score' }, { text: 'Videos' }]
            : [{ text: '^Score$', absent: true }, { text: 'Box score' }],
        readBack: async () => {
          // The web has no music and records nothing, so no DJ or Record.
          const row = await measureRow(session.page)
          expect(row?.buttons.map(button => button.label) ?? []).deep.equals(
            wanted
          )
          expect(pills.map(pill => pill.label)).deep.equals(PILLS)
          expect(pills[0].left, 'Box score left of Videos').lessThan(
            pills[1].left
          )
          if (role === 'scorer') {
            // Score sits on the hero, above the pills.
            const score = await actionTop(session.page, 'Score')
            expect(score, 'Score on the hero').not.equals(undefined)
            expect(score!).lessThan(pills[0].top)
          }
        }
      })
    } finally {
      await session.close()
    }
  }
}

export default defineHarness({
  id: 'app-shell/game-hero/score-game',
  title:
    'A scorer has Score on the game’s hero, above the pills; a member has none',
  kind: 'e2e',
  covers: [
    'src/app/screens/GameScreen.tsx',
    'src/app/screens/gameTabs.ts',
    'src/app/components/GameHeroCard.tsx',
    'src/server/routes/teams.ts'
  ],
  stack: 'isolated',
  fixtures: ['game-hero'],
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
    'hidden-element',
    'blank-screen'
  ],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'scorer-actions': async ctx => {
      await scoreOnHero(ctx, 'scorer')
    },
    'member-no-score': async ctx => {
      await scoreOnHero(ctx, 'member')
    }
  }
})
