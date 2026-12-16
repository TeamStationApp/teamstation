import { expect } from 'chai'

import { TeamStationClient } from '../../../../src/common/api'
import type { StoredGame } from '../../../../src/common/scoring/session'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { clearSignInLimits } from '../../../rigs/coach/coachApp'
import { sql } from '../../../rigs/eventWeb'

/**
 * Ending a tied game under rules that allow no ties asks first, and still
 * ends it. The web scorer, in the runner's browser, scores the lineup game
 * of `coach-game` as its home team's scorekeeper, the home team playing
 * Baseball with no ties: one ball, 0–0, End Game. The sheet asks "This
 * league plays until there's a winner. End it tied anyway?", and Confirm
 * End Game ends it: the umpire decides. The book is read back from the API.
 *
 * The coach cannot set the team's rules (only its administrators can), so
 * they are written on the stack's own database before anyone opens the
 * game, which is unlocked and so is served them at its first read.
 */

async function waitForBook(
  api: TeamStationClient,
  game: string,
  matches: (book: StoredGame) => boolean,
  description: string
): Promise<StoredGame> {
  const end = Date.now() + 30000
  do {
    const book = await api.gameEvents(game)
    if (matches(book)) return book
    await new Promise(resolve => setTimeout(resolve, 200))
  } while (Date.now() < end)
  throw new Error(`The saved game did not reach ${description}`)
}

async function tap(m: any, label: string): Promise<void> {
  await m.tapOn({
    css: `[aria-label="${label}"]:not([aria-disabled="true"]):not(:disabled)`,
    timeout: 15000
  })
}

async function apiAs(
  ctx: HarnessContext,
  account: { email: string; password: string }
): Promise<{ client: TeamStationClient; token: string; baseUrl: string }> {
  const { signInTestAccount } =
    await import('../../../../src/test/passwordFixtures')
  const baseUrl = `${ctx.stack.origin}/api/v1`
  const token = await signInTestAccount(baseUrl, account)
  return {
    client: new TeamStationClient({
      baseUrl,
      token,
      requestDeadlineMs: 2 ** 31 - 1
    }),
    token,
    baseUrl
  }
}

export default defineHarness({
  id: 'scoring/end-game/tie-question',
  title:
    'Ending a tied game under rules that allow no ties asks first, and still ends it',
  kind: 'e2e',
  covers: [
    'src/app/scoring/EndGameConfirmation.tsx',
    'src/common/scoring/gameRules.ts'
  ],
  stack: 'isolated',
  fixtures: ['coach-game'],
  exclusive: false,
  surfaces: {
    // The scoring screen draws in 3D: the Mac's Chrome, with its GPU.
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['gpu'] }
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 6,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'tied-under-no-ties': async ctx => {
      const world = await ctx.fixture('coach-game')
      const game = world.ids.game
      await sql(ctx, 'update teams set game_rules = $1::jsonb where id = $2', [
        JSON.stringify({
          preset: 'baseball',
          overrides: { tiesAllowed: false }
        }),
        world.ids.homeTeam
      ])
      await clearSignInLimits(ctx)
      const api = await apiAs(ctx, world.accounts.scorekeeper)
      const served = await fetch(`${api.baseUrl}/games/${game}/rules`, {
        headers: { authorization: `Bearer ${api.token}` }
      })
      expect(served.status, 'the served rules').equals(200)
      const rules = await served.json()
      expect(rules.locked, 'the rules are unlocked').equals(false)
      expect(rules.rules.rules.tiesAllowed, 'no ties').equals(false)
      const { m } = await ctx.browser({ width: 430, height: 932 })
      await m.openLink({ link: `${ctx.stack.origin}/` })
      await ctx.signIn('scorekeeper', m)
      await m.openLink({ link: `${ctx.stack.origin}/games/${game}/score` })
      await tap(m, 'Ball')
      await waitForBook(
        api.client,
        game,
        book =>
          book.currentPlay?.count != null &&
          (book.currentPlay.count as { balls?: number }).balls === 1,
        'one ball'
      )
      await tap(m, 'Open scoring menu')
      await tap(m, 'End Game')
      await m.assertVisible({
        text: 'The open at-bat is saved with its pitches',
        timeout: 15000
      })
      await m.assertVisible({
        // A pattern: the question mark is escaped.
        text: "This league plays until there's a winner\\. End it tied anyway\\?",
        timeout: 15000
      })
      await m.waitForAnimationToEnd()
      await m.takeScreenshot({ path: ctx.artifact('tie-question-after.png') })
      // The question only asks: Confirm ends the game tied.
      await tap(m, 'Confirm End Game')
      const final = await waitForBook(
        api.client,
        game,
        book =>
          book.currentPlay == null &&
          book.plays.some(play => play.result.eventType === 'final_score'),
        'the final score'
      )
      const ended = final.plays.at(-1)?.result
      expect(ended?.eventType).equals('final_score')
      expect([ended?.awayScore, ended?.homeScore]).deep.equals([0, 0])
    }
  }
})
