import { expect } from 'chai'

import { eventually } from '../../../core/readback'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  board,
  CHOICES_MESSAGE,
  filmed,
  frameName,
  homeRun,
  moves,
  noticeOf,
  openGameReduced,
  openSoftballField,
  type SoftballField,
  type SoftballWorld,
  softballWorld,
  WIDE_WINDOW
} from './softballField'

/**
 * The home run limit on `softball-game`'s `cVsA` (Visitors A, limit 5, at
 * Hosts C, limit 1), whose league leaves the limit to game start. A pitch is
 * refused until the message's Select is answered; in a browser a second
 * scorekeeper's open screen loses the message without a tap. The home team's
 * limit is chosen, so the visitors' first home run counts and their second is
 * the out that ends the inning, at once: its notice leaves by itself, or on a
 * tap, and Undo takes the out back. In a wide window the held Undo's list
 * ends inside the field. Every change is read back from the server. Each
 * checkpoint looks at the scorer's own screen, not the one opened last.
 */

const NOTICE = noticeOf('Over the home-run limit — batter out, inning over.')
const HOME_LIMIT = /^Home team's limit — 1 each/

async function expectBoard(
  sw: SoftballWorld,
  want: Partial<Awaited<ReturnType<typeof board>>>
): Promise<void> {
  await eventually(async () => {
    const now = await board(sw, 'cVsA')
    for (const [key, value] of Object.entries(want))
      expect(
        (now as unknown as Record<string, unknown>)[key],
        `stored ${key}`
      ).deep.equals(value)
  }, 20000)
}

/** The question, a refused pitch, Cancel and the answer. */
async function atGameStart(
  ctx: HarnessContext,
  sw: SoftballWorld,
  f: SoftballField
): Promise<SoftballField | undefined> {
  await f.shown(CHOICES_MESSAGE, 45000)
  expect(
    await f.showing('Start with these rules'),
    'nothing opens by itself'
  ).equals(false)
  await ctx.checkpoint('choices-message', {
    expect: [{ text: `^${CHOICES_MESSAGE}$` }, { text: '^Select$' }],
    readBack: async () => {
      expect((await sw.rules('cVsA')).rules.pending).deep.equals(['homeRuns'])
    }
  })
  await f.frame(frameName(ctx, 'choices-message-after.png'))
  // The pitch buttons stand disabled until the answer: a press at one's
  // middle does nothing.
  const ball = await f.bounds('Ball')
  if (ball == null) throw new Error('No Ball button')
  await f.app.point(ball.x + ball.width / 2, ball.y + ball.height / 2)
  await ctx.checkpoint('pitch-refused', {
    expect: [{ text: `^${CHOICES_MESSAGE}$` }],
    readBack: async () => {
      expect((await sw.rules('cVsA')).locked, 'nothing stored').equals(false)
      const events = await sw.call(
        'scorekeeper',
        'GET',
        `/games/${sw.ids.cVsA}/events`
      )
      expect(events.status).equals(200)
      expect(events.body.plays ?? [], 'no play stored').deep.equals([])
      expect(
        events.body.currentPlay?.playEvents ?? [],
        'no pitch stored'
      ).deep.equals([])
    }
  })
  // A phone runs alone: only a browser has a second screen beside it.
  const second = f.web
    ? await openSoftballField(sw, 'leagueAdmin', 'cVsA', WIDE_WINDOW)
    : undefined
  await second?.shown(CHOICES_MESSAGE, 45000)
  const answered = async (): Promise<void> => {
    await filmed(ctx, f, 'rule-choices', async () => {
      await choose(ctx, f)
    })
  }
  if (second == null) await answered()
  else
    await filmed(ctx, second, 'rule-choices-second-screen', async () => {
      await answered()
      await second.gone(CHOICES_MESSAGE)
    })
  await ctx.checkpoint(
    'answered',
    {
      expect: [{ text: `^${CHOICES_MESSAGE}$`, absent: true }],
      readBack: async () => {
        const { rules } = await sw.rules('cVsA')
        expect(rules).deep.include({ pending: [], answer: 'home' })
        expect(rules.homeRunLimit).deep.equals({ home: 1, away: 1 })
      }
    },
    f.m
  )
  return second
}

/** The sheet opened, marked and cancelled, then opened again and answered. */
async function choose(ctx: HarnessContext, f: SoftballField): Promise<void> {
  await moves(f, 'choices-open', async () => {
    await f.tap('Select')
    await f.shown(HOME_LIMIT)
  })
  await ctx.checkpoint(
    'rule-choices',
    {
      expect: [
        { text: '^Each team its own.*' },
        { text: "^Home team's limit — 1 each.*" },
        { text: '^Higher limit — 5 each.*' },
        // The lower limit is the home team's, so it is offered once.
        { text: '^Lower limit.*', absent: true }
      ]
    },
    f.m
  )
  await f.frame(frameName(ctx, 'rule-choices.png'))
  await moves(f, 'choices-marked', async () => {
    await f.tapMatching(/^Higher limit — 5 each/)
  })
  await moves(f, 'choices-cancelled', async () => {
    await f.tap('Cancel')
    await f.gone('Start with these rules')
  })
  await f.shown(CHOICES_MESSAGE)
  await f.tap('Select')
  await f.tapMatching(HOME_LIMIT)
  await moves(f, 'choices-answered', async () => {
    await f.tap('Start with these rules')
    await f.gone('Start with these rules')
    await f.gone(CHOICES_MESSAGE)
  })
}

/** Undo, a press at a time, until the home run being entered is gone. */
async function undoHomeRun(f: SoftballField): Promise<void> {
  // The web presses Undo by CSS: the rig's tap waits for the page to settle,
  // and the trajectory toast never does.
  const undo = async (): Promise<void> => {
    if (f.web) await f.m.tapOn({ css: '[aria-label^="Undo "]' })
    else await f.tapMatching(/^Undo /)
  }
  const entering = async (): Promise<boolean> =>
    (await f.showing(/^Drag up and down for ball trajectory/)) ||
    (await f.showing(/^Drag where the ball was hit/))
  await undo()
  for (let step = 0; step < 6; step++) {
    await new Promise(resolve => setTimeout(resolve, 1500))
    if (!(await entering())) break
    await undo()
  }
  expect(await entering(), 'the second home run undone').equals(false)
}

/** The held Undo's list in a wide window ends inside the field. */
async function wideHistory(
  ctx: HarnessContext,
  f: SoftballField
): Promise<void> {
  // The other scorer's updates, listed in the side column, hide at once under
  // anything that opens: put away first, they are no part of what is judged.
  await f.tap('Dismiss scoring updates')
  await f.gone('Dismiss scoring updates')
  await filmed(ctx, f, 'undo-list', async () => {
    await moves(f, 'wide-history-opens', async () => {
      await f.holdUndo()
    })
    await insideField(ctx, f)
    await moves(f, 'wide-history-leaves', async () => {
      await f.m.pressKey({ key: 'Escape' })
      await f.gone('Dismiss scoring history')
    })
  })
}

/** The list ends beside the side column, not over it. */
async function insideField(
  ctx: HarnessContext,
  f: SoftballField
): Promise<void> {
  await eventually(async () => {
    const list = await f.bounds('scoring-tag-history')
    const side = await f.bounds('scoring-side')
    if (list == null || side == null)
      throw new Error('The list and the side column are both drawn')
    expect(list.x + list.width, 'the list ends inside the field').closeTo(
      side.x - 12,
      1
    )
  }, 5000)
  await f.frame(frameName(ctx, 'undo-list-after.png'))
}

/** The same with less motion: the list, then the choices of a game not answered. */
async function withLessMotion(f: SoftballField): Promise<void> {
  const reducedMotion = true
  await openGameReduced(f, 'cVsA')
  await moves(
    f,
    'reduced-history-opens',
    async () => {
      await f.holdUndo()
    },
    { reducedMotion }
  )
  await moves(
    f,
    'reduced-history-leaves',
    async () => {
      await f.m.pressKey({ key: 'Escape' })
      await f.gone('Dismiss scoring history')
    },
    { reducedMotion }
  )
  await openGameReduced(f, 'aVsB')
  await f.shown(CHOICES_MESSAGE, 45000)
  await moves(
    f,
    'reduced-choices-open',
    async () => {
      await f.tap('Select')
      await f.shown('Start with these rules')
    },
    { reducedMotion }
  )
  await moves(
    f,
    'reduced-choices-cancelled',
    async () => {
      await f.tap('Cancel')
      await f.gone('Start with these rules')
    },
    { reducedMotion }
  )
}

async function inningEndingOut(ctx: HarnessContext): Promise<void> {
  const sw = await softballWorld(ctx)
  const f = await openSoftballField(sw, 'scorekeeper', 'cVsA')
  const second = await atGameStart(ctx, sw, f)

  await homeRun(f, async () => (await board(sw, 'cVsA')).runs.away === 1)
  await expectBoard(sw, { half: 'Top', outs: 0, runs: { away: 1, home: 0 } })
  expect(await f.showing(NOTICE), 'the first counts').equals(false)

  const overLimit = async (): Promise<void> => {
    await homeRun(f, async () => await f.showing(NOTICE))
  }
  // It stands five seconds: its picture is taken before anything else.
  await overLimit()
  await f.m.takeScreenshot({
    path: ctx.artifact(frameName(ctx, 'hr-limit-notice-after.png'))
  })
  await f.gone(NOTICE)
  await ctx.checkpoint(
    'inning-over',
    {
      expect: [{ text: '^Over the home-run limit.*', absent: true }],
      readBack: async () => {
        await expectBoard(sw, { half: 'Bottom', runs: { away: 1, home: 0 } })
      }
    },
    f.m
  )

  await undoHomeRun(f)
  await ctx.checkpoint(
    'hr-undo',
    {
      readBack: async () => {
        await expectBoard(sw, {
          half: 'Top',
          outs: 0,
          runs: { away: 1, home: 0 }
        })
      }
    },
    f.m
  )
  await f.frame(frameName(ctx, 'hr-undo-after.png'))

  await filmed(ctx, f, 'over-limit', async () => {
    const placed = await f.bounds('Ball')
    await overLimit()
    const shownAt = Date.now()
    let goneAt = Infinity
    // It lies in the strip at the foot of the window and moves nothing.
    expect(await f.bounds('Ball'), 'the pitch buttons stay').deep.equals(placed)
    await moves(
      f,
      'notice-dismissed',
      async () => {
        await f.m.tapOn({ id: 'scoringRuleNotice' })
        await f.gone(NOTICE, 3000)
        // Before the frames after it are sampled, which takes its own time.
        goneAt = Date.now()
      },
      { of: /scoringRuleNotice|Over the home-run limit/ }
    )
    expect(goneAt - shownAt, 'it left on the tap').lessThan(4500)
    await expectBoard(sw, { half: 'Bottom', runs: { away: 1, home: 0 } })
    await undoHomeRun(f)
    await expectBoard(sw, { half: 'Top', outs: 0, runs: { away: 1, home: 0 } })
  })

  if (second != null) {
    await wideHistory(ctx, second)
    await withLessMotion(second)
  }
}

export default defineHarness({
  id: 'scoring/softball-rules/hr-limit',
  title:
    'A home run limit chosen at game start: a pitch waits for the answer, and one over the limit is the out that ends the inning, with its notice and Undo',
  kind: 'e2e',
  covers: [
    'src/app/scoring/RuleChoicesSheet.tsx',
    'src/app/scoring/ScoringRadioRow.tsx',
    'src/app/scoring/ScoringScreen.tsx',
    'src/app/scoring/ScoringSidePanel.tsx',
    'src/app/scoring/ScoringHistory.tsx',
    'src/app/field/BaseballScreen.tsx',
    'src/app/scoring/InstructionToast.tsx',
    'src/app/scoring/scoringNotice.ts',
    'src/app/scoring/ScoringNoticeBar.tsx',
    'src/app/scoring/scoringMachine.ts',
    'src/server/routes/gameRules.ts',
    'src/common/servedGameRules.ts',
    'src/server/dev/fixtures/softballGame.ts'
  ],
  stack: 'isolated',
  fixtures: ['softball-game'],
  exclusive: false,
  surfaces: {
    // The scoring screen draws in 3D: a GPU on every role, so the Mac's
    // Chrome and physical phones.
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['gpu'] }
    },
    'ios-app': {
      devices: [
        { role: 'phone', needs: ['ios-phone', 'gpu'], simulator: 'never' }
      ]
    },
    'android-app': {
      devices: [
        { role: 'phone', needs: ['android-phone', 'gpu'], simulator: 'never' }
      ]
    }
  },
  services: [],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 12,
  guards: [],
  faults: ['api-500', 'hidden-element', 'not-saved'],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'inning-ending-out': inningEndingOut
  }
})
