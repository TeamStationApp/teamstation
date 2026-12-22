import { expect } from 'chai'

import { eventually } from '../../../core/readback'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  board,
  dropHomeRun,
  frameName,
  type GameKey,
  openSoftballField,
  settleTrajectory,
  type SoftballField,
  type SoftballWorld,
  softballWorld,
  WALK
} from './softballField'

/**
 * Home-run and run limits on `softball-game`, scored by its scorekeeper:
 * on `cVsC` (iPride C, one home run a team) each over-the-fence home run
 * confirms its kind, the HR chips count them, and the second asks before it
 * becomes the inning-ending out, with a `'rule'` notice that Undo and Done
 * clear; on `cVsA` (the C–A pair: the home team's limit, five runs a half,
 * an exhibition) the card names the pair, the Runs chip counts to five and
 * the fifth run retires the side; on `aVsB` (the A–B pair, its home-run
 * limit chosen at game start) the choices sheet asks first, a pitch is
 * refused until it is answered, and the answer sets both chips. Every
 * change is read back from the server.
 */

const NOTICE_HR = 'Over the home-run limit — batter out, inning over.'
const NOTICE_RUNS = 'Run limit reached — 5 runs. Side retired.'
const OVER_LIMIT =
  '2nd home run — over the limit of 1. Batter out, inning over.'

async function expectBoard(
  sw: SoftballWorld,
  game: GameKey,
  want: Partial<Awaited<ReturnType<typeof board>>>
): Promise<void> {
  await eventually(async () => {
    const now = await board(sw, game)
    for (const [key, value] of Object.entries(want))
      expect(
        (now as unknown as Record<string, unknown>)[key],
        `${game}: stored ${key}`
      ).deep.equals(value)
  }, 20000)
}

/** A home run over the fence, up to its kind sheet. */
async function toKindSheet(f: SoftballField): Promise<void> {
  await dropHomeRun(f)
  await eventually(async () => {
    // A sheet over the trajectory toast is answered first: a drag would land
    // on its backdrop and close it.
    if (await f.showing('Over the fence')) return
    if (await f.showing(/^Drag up and down for ball trajectory/))
      await settleTrajectory(f)
    expect(await f.showing('Over the fence'), 'the kind sheet').equals(true)
  }, 30000)
}

/** Confirms the kind, then settles the trajectory if the screen asks for it. */
async function confirmKind(
  f: SoftballField,
  done: () => Promise<boolean>
): Promise<void> {
  await f.tap('Confirm')
  await eventually(async () => {
    if (await done()) return
    if (await f.showing(/^Drag up and down for ball trajectory/))
      await settleTrajectory(f)
    expect(await done(), 'the home run went on').equals(true)
  }, 30000)
}

/**
 * Confirms the over-limit home run: the prompt stands over a trajectory still
 * to be set, so it is settled when asked, until the rule notice shows.
 */
async function confirmOverLimit(f: SoftballField): Promise<void> {
  await f.tap('Confirm Home Run')
  await eventually(async () => {
    if (await f.showing(NOTICE_HR)) return
    if (await f.showing(/^Drag up and down for ball trajectory/))
      await settleTrajectory(f)
    expect(await f.showing(NOTICE_HR), 'the rule notice').equals(true)
  }, 30000)
}

/** The kind sheet's state: both kinds offered, over the fence marked. */
async function kindSheet(ctx: HarnessContext, f: SoftballField): Promise<void> {
  await ctx.checkpoint('hr-kind-sheet', {
    expect: [
      { text: '^Over the fence' },
      { text: '^Inside the park' },
      { text: '^Confirm$' }
    ],
    readBack: async () => {
      const marked = await f.checked('Over the fence')
      if (marked !== undefined)
        expect(marked, 'over the fence is marked').equals(true)
    }
  })
}

/** Step 1 and 2: `cVsC`'s home runs, the over-limit out and its notice. */
async function homeRunLimit(
  ctx: HarnessContext,
  sw: SoftballWorld,
  f: SoftballField
): Promise<void> {
  await f.shown('All rules', 45000)
  await f.tap('Dismiss')
  await f.gone('All rules')
  await toKindSheet(f)
  await kindSheet(ctx, f)
  await f.frame(frameName(ctx, 'hr-kind-sheet-after.png'))
  await confirmKind(f, async () => await f.showing('Visitors C HR 1/1'))
  await ctx.checkpoint('hr-chip', {
    expect: [{ text: '^Visitors C HR 1/1$' }, { text: '^Hosts C HR 0/1$' }],
    readBack: async () => {
      await expectBoard(sw, 'cVsC', { half: 'Top', runs: { away: 1, home: 0 } })
    }
  })
  await f.frame(frameName(ctx, 'hr-chip-after.png'))

  const overLimit = async (): Promise<void> => {
    await toKindSheet(f)
    await confirmKind(f, async () => await f.showing(OVER_LIMIT))
  }
  await overLimit()
  await ctx.checkpoint('hr-over-limit', {
    expect: [{ text: OVER_LIMIT }, { text: '^Confirm Home Run$' }]
  })
  await f.frame(frameName(ctx, 'hr-over-limit-after.png'))
  await confirmOverLimit(f)
  await ctx.checkpoint('hr-limit-notice', {
    expect: [{ text: NOTICE_HR }, { id: 'scoring-rule-notice-done' }],
    readBack: async () => {
      await expectBoard(sw, 'cVsC', {
        half: 'Bottom',
        runs: { away: 1, home: 0 }
      })
    }
  })
  await f.frame(frameName(ctx, 'hr-limit-notice-after.png'))

  // Undo unwinds the entry a screen at a time (the out, the trajectory, the
  // over-limit prompt, the kind sheet, the landing): it is pressed, and a
  // sheet standing over it cancelled, until the play is gone. The web presses
  // Undo by CSS: the rig's tap waits for the page to settle, and the
  // trajectory toast never does.
  const undo = async (): Promise<void> => {
    if (f.app.web != null) await f.app.m.tapOn({ css: '[aria-label^="Undo "]' })
    else await f.tapMatching(/^Undo /)
  }
  const entering = async (): Promise<boolean> =>
    (await f.showing(/^Drag up and down for ball trajectory/)) ||
    (await f.showing(/^Drag where the ball was hit/)) ||
    (await f.showing('Confirm Home Run')) ||
    (await f.showing('Over the fence'))
  await undo()
  await f.gone(NOTICE_HR)
  for (let step = 0; step < 8; step++) {
    await new Promise(resolve => setTimeout(resolve, 1500))
    if (
      (await f.showing('Confirm Home Run')) ||
      (await f.showing('Over the fence'))
    )
      await f.tap('Cancel')
    else if (await entering()) await undo()
    else break
  }
  expect(await entering(), 'the second home run undone').equals(false)
  await f.shown('Visitors C HR 1/1')
  await ctx.checkpoint('hr-undo', {
    expect: [
      { text: '^Visitors C HR 1/1$' },
      { text: NOTICE_HR, absent: true }
    ],
    readBack: async () => {
      await expectBoard(sw, 'cVsC', { half: 'Top', runs: { away: 1, home: 0 } })
    }
  })
  await f.frame(frameName(ctx, 'hr-undo-after.png'))

  await overLimit()
  await confirmOverLimit(f)
  // Done by its test id, as the checkpoint finds it: it carries no label.
  await f.app.m.tapOn({ id: 'scoring-rule-notice-done' })
  await f.gone(NOTICE_HR)
  await ctx.checkpoint('notice-done', {
    expect: [
      { text: '^Visitors C HR 1/1$' },
      { text: '^Hosts C HR 0/1$' },
      { text: NOTICE_HR, absent: true }
    ],
    readBack: async () => {
      await expectBoard(sw, 'cVsC', {
        half: 'Bottom',
        runs: { away: 1, home: 0 }
      })
    }
  })
  await f.frame(frameName(ctx, 'notice-done-after.png'))
}

/** Reopens the game and clears what opening shows over the field. */
async function reopen(f: SoftballField, game: GameKey): Promise<void> {
  if (!f.web) {
    // A link to the game on screen keeps its screen, and the card's
    // dismissal with it: the app is stopped and launched again, as a
    // browser loads the page again.
    const { ctx } = f.sw
    const appId = ctx.app(
      ctx.surface === 'ios-app' ? 'teamstation-ios' : 'teamstation-android'
    )
    await f.app.m.stopApp({ appId })
    await f.app.m.launchApp({ appId })
  }
  await f.openGame(game)
  await f.shown('All rules', 45000)
  await f.tap('Dismiss')
  await f.gone('All rules')
  // A reopened walk can offer to finish the at-bat it left.
  if (await f.showing('Finish at-bat')) {
    await f.tap('Finish at-bat')
    await f.gone('Finish at-bat')
  }
}

/** Step 3: `cVsA`'s pair card, the Runs chip and the fifth run. */
async function runLimit(
  ctx: HarnessContext,
  sw: SoftballWorld,
  f: SoftballField
): Promise<void> {
  await f.openGame('cVsA')
  await f.shown('All rules', 45000)
  await ctx.checkpoint('pair-rules-card', {
    expect: [
      { text: "HR limit: home team's" },
      { text: 'Run limit 5' },
      { text: 'Exhibition' }
    ],
    readBack: async () => {
      const answer = await sw.rules('cVsA')
      expect(answer.rules.exhibition, 'an exhibition').equals(true)
      expect(answer.rules.homeRunLimit, "the home team's limit").deep.equals({
        home: 1,
        away: 1
      })
    }
  })
  await f.frame(frameName(ctx, 'pair-rules-card-after.png'))
  await f.tap('Dismiss')
  await f.gone('All rules')
  await f.shown('Visitors A HR 0/1')
  // Four runs in the top of the first, scored as another device would:
  // seven walks, the last four forcing a run each.
  await sw.seed('cVsA', Array.from({ length: 7 }, () => WALK).flat())
  await reopen(f, 'cVsA')
  await f.shown('Runs 4/5')
  await ctx.checkpoint('run-limit-chips', {
    expect: [{ text: '^Runs 4/5$' }, { text: '^Visitors A HR 0/1$' }],
    readBack: async () => {
      await expectBoard(sw, 'cVsA', { half: 'Top', runs: { away: 4, home: 0 } })
    }
  })
  await f.frame(frameName(ctx, 'run-limit-chips-after.png'))
  // The walk that forces the fifth run home.
  for (const pitch of WALK) {
    expect(pitch).deep.equals({ type: 'pitch', call: 'B' })
    await pitchBall(sw, f, 'cVsA')
  }
  await f.shown(NOTICE_RUNS)
  await ctx.checkpoint('run-limit-notice', {
    expect: [{ text: NOTICE_RUNS }, { id: 'scoring-rule-notice-done' }],
    readBack: async () => {
      await expectBoard(sw, 'cVsA', {
        half: 'Bottom',
        runs: { away: 5, home: 0 }
      })
      const answer = await sw.rules('cVsA')
      expect(answer.locked).equals(true)
      expect(answer.rules.exhibition, 'still an exhibition').equals(true)
    }
  })
  await f.frame(frameName(ctx, 'run-limit-notice-after.png'))
}

/**
 * Taps Ball once and waits for the pitch to be stored. Ball stands disabled
 * for a moment after a pitch: a tap refused as not actionable pressed
 * nothing, so it is made again.
 */
async function pitchBall(
  sw: SoftballWorld,
  f: SoftballField,
  game: GameKey
): Promise<void> {
  const before = (await board(sw, game)).balls
  for (let attempt = 1; ; attempt++) {
    try {
      await f.tap('Ball')
      break
    } catch (error) {
      if (attempt >= 5) throw error
      await new Promise(resolve => setTimeout(resolve, 1000))
    }
  }
  await eventually(async () => {
    expect((await board(sw, game)).balls, 'the ball stored').not.equals(before)
  }, 20000)
}

/** Step 4: `aVsB`'s choices sheet, its card, toast, refusal and answer. */
async function ruleChoices(
  ctx: HarnessContext,
  sw: SoftballWorld,
  f: SoftballField
): Promise<void> {
  await f.openGame('aVsB')
  await f.shown(/^Lower limit — 3 each/, 45000)
  await ctx.checkpoint('rule-choices', {
    expect: [
      { text: '^Each team its own.*' },
      { text: "^Home team's limit — 5 each.*" },
      { text: '^Lower limit — 3 each.*' }
    ],
    readBack: async () => {
      const answer = await sw.rules('aVsB')
      expect(answer.rules.pending).deep.equals(['homeRuns'])
    }
  })
  await f.frame(frameName(ctx, 'rule-choices-after.png'))
  await f.tap('Cancel')
  await f.gone(/^Lower limit — 3 each/)
  await f.shown('All rules')
  await ctx.checkpoint('choices-card', {
    expect: [
      { text: '^All rules$' },
      {
        text: 'Rules: iPride · Division A · Visitors A \\(A\\) vs Bees \\(B\\)'
      }
    ]
  })
  await f.frame(frameName(ctx, 'choices-card-after.png'))
  await f.tap('Dismiss')
  await f.gone('All rules')
  const answerChoices = "Answer the game's rule choices"
  await f.shown(answerChoices)
  await ctx.checkpoint('choices-toast', {
    expect: [{ text: answerChoices }, { text: '^Answer$' }]
  })
  await f.frame(frameName(ctx, 'choices-toast-after.png'))
  await f.tap('Ball')
  await ctx.checkpoint('choices-refused', {
    expect: [{ text: answerChoices }],
    readBack: async () => {
      const answer = await sw.rules('aVsB')
      expect(answer.locked, 'no pitch stored, so nothing locked').equals(false)
      const events = await sw.call(
        'scorekeeper',
        'GET',
        `/games/${sw.ids.aVsB}/events`
      )
      expect(events.status).equals(200)
      expect(events.body.plays ?? [], 'no play stored').deep.equals([])
      expect(
        events.body.currentPlay?.playEvents ?? [],
        'no pitch stored'
      ).deep.equals([])
    }
  })
  await f.frame(frameName(ctx, 'choices-refused-after.png'))
  await f.tap('Answer')
  await f.tapMatching(/^Lower limit — 3 each/)
  await ctx.checkpoint('rule-choices-picked', {
    expect: [{ text: '^Lower limit — 3 each.*' }],
    readBack: async () => {
      const marked = await f.checked('Lower limit — 3 each')
      if (marked !== undefined)
        expect(marked, 'its row is checked').equals(true)
    }
  })
  await f.frame(frameName(ctx, 'rule-choices-picked-after.png'))
  await f.tap('Start with these rules')
  await f.gone(/^Lower limit — 3 each/)
  await eventually(async () => {
    const answer = await sw.rules('aVsB')
    expect(answer.rules.choices.homeRuns).equals('lower')
  }, 20000)
  await f.gone(answerChoices)
  await f.tap('Ball')
  await f.shown('Bees HR 0/3')
  await ctx.checkpoint('choices-chips', {
    expect: [{ text: '^Bees HR 0/3$' }, { text: '^Visitors A HR 0/3$' }],
    readBack: async () => {
      const answer = await sw.rules('aVsB')
      expect(answer.locked, 'the first pitch locked it').equals(true)
      expect(answer.rules.choices.homeRuns).equals('lower')
      expect(answer.rules.homeRunLimit).deep.equals({ home: 3, away: 3 })
    }
  })
  const chips = await f.labels(/^(Bees|Visitors A) HR \d+\/\d+$/)
  expect(chips, 'away first').deep.equals(['Bees HR 0/3', 'Visitors A HR 0/3'])
  await f.frame(frameName(ctx, 'choices-chips-after.png'))
}

async function inningEndingOut(ctx: HarnessContext): Promise<void> {
  const sw = await softballWorld(ctx)
  const f = await openSoftballField(sw, 'scorekeeper', 'cVsC')
  await homeRunLimit(ctx, sw, f)
  await runLimit(ctx, sw, f)
  await ruleChoices(ctx, sw, f)
}

export default defineHarness({
  id: 'scoring/softball-rules/hr-limit',
  title:
    'Home-run and run limits: the kind sheet, HR chips, the over-limit out with its notice, a pair’s run limit and its choices asked at game start',
  kind: 'e2e',
  covers: [
    'src/app/scoring/RulesCard.tsx',
    'src/app/scoring/RuleChoicesSheet.tsx',
    'src/app/scoring/ScoringRadioRow.tsx',
    'src/app/scoring/ScoringScreen.tsx',
    'src/app/scoring/ScoringSidePanel.tsx',
    'src/app/scoring/RuleChips.tsx',
    'src/app/scoring/HomeRunSheets.tsx',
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
  minutes: 20,
  guards: [],
  faults: ['api-500', 'hidden-element', 'not-saved'],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'inning-ending-out': inningEndingOut
  }
})
