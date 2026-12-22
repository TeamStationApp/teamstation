import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import {
  originOf,
  readHeroCard,
  waitForPath,
  windowAs,
  WINDOWS
} from '../../../rigs/app-shell/gameHero'
import {
  cardTextProblems,
  type HeroCard,
  heroDateLine,
  STAT_LINE
} from '../../../rigs/app-shell/gameHeroLogic'

/** The hero card once it holds `text`. */
async function cardWith(
  page: Parameters<typeof readHeroCard>[0],
  text: string
): Promise<HeroCard> {
  const end = Date.now() + 20000
  for (;;) {
    const card = await readHeroCard(page)
    if (card?.all.includes(text) === true) return card
    if (Date.now() > end) expect.fail(`No hero card with ${text}`)
    await new Promise(resolve => setTimeout(resolve, 200))
  }
}

export default defineHarness({
  id: 'app-shell/game-hero/hero-card',
  title:
    'The game’s hero card shows the date, both teams and their scores, the winner and the stat line, inside the card',
  kind: 'e2e',
  covers: [
    'src/app/components/GameHeroCard.tsx',
    'src/app/screens/GameScreen.tsx',
    'src/common/eventTime.ts'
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
    'scheduled-card': async ctx => {
      const world = await ctx.fixture('game-hero')
      const { ids } = world
      const date = heroDateLine(ids.scheduledStart, 'UTC')
      for (const window of WINDOWS) {
        const session = await windowAs(ctx, 'scorer', window)
        try {
          await session.m.openLink({
            link: `${originOf(ctx)}/games/${ids.scheduledGame}`
          })
          await session.m.assertVisible({ text: date, timeout: 20000 })
          const card = await cardWith(session.page, ids.homeTeamName)
          await ctx.checkpoint(`scheduled-${window.name}`, {
            expect: [
              { text: date },
              { text: ids.homeTeamName },
              { text: ids.awayTeamName }
            ],
            readBack: async () => {
              // Each side's note is Home or Away, then its record where it
              // has one: the world's final is seasonless, as this game is,
              // so it counts ("Home · 1–0"), as the legacy check's Away did.
              const note = (side: string): string =>
                card.texts.find(
                  item =>
                    item.text === side || item.text.startsWith(`${side} · `)
                )?.text ?? side
              expect(
                cardTextProblems(card, [
                  date,
                  ids.homeTeamName,
                  ids.awayTeamName,
                  note('Home'),
                  note('Away')
                ])
              ).deep.equals([])
              // Nobody has scored it: a dash for each side.
              expect(card.texts.filter(item => item.text === '–')).length(2)
            }
          })
        } finally {
          await session.close()
        }
      }
    },
    'final-card': async ctx => {
      const world = await ctx.fixture('game-hero')
      const { ids } = world
      for (const window of WINDOWS) {
        const session = await windowAs(ctx, 'scorer', window)
        try {
          await session.m.openLink({
            link: `${originOf(ctx)}/games/${ids.finalGame}`
          })
          await session.m.assertVisible({
            text: ids.awayTeamName,
            timeout: 20000
          })
          const card = await cardWith(session.page, ids.awayTeamName)
          await ctx.checkpoint(`final-${window.name}`, {
            expect: [{ text: ids.awayTeamName }, { text: '^14$' }],
            readBack: async () => {
              expect(
                cardTextProblems(card, [
                  '5',
                  '14',
                  ids.homeTeamName,
                  '★',
                  ids.awayTeamName
                ])
              ).deep.equals([])
              // The stat line, a run of its own with `Def:` nested in it.
              expect(card.all).match(STAT_LINE)
            }
          })
          await session.m.tapOn({
            css: `[data-testid="event-hero"] [role="link"][aria-label="${ids.homeTeamName}"]`
          })
          await waitForPath(
            session.page,
            path => path.includes('/teams/'),
            'the team page'
          )
          await ctx.checkpoint(`team-${window.name}`, {
            expect: [{ text: ids.homeTeamName }]
          })
        } finally {
          await session.close()
        }
      }
    }
  }
})
