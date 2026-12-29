import { expect } from 'chai'

import { eventually } from '../../../core/readback'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  clear,
  drop,
  type ShapedDevice,
  whileShaped
} from '../../../rigs/platform/phoneNetwork'
import { setOfflineMode } from '../../../rigs/scoring/offlineMode'
import {
  answerChoices,
  board,
  CHOICES_MESSAGE,
  filmed,
  frameName,
  type GameKey,
  homeRun,
  noticeOf,
  openSoftballField,
  single,
  type SoftballField,
  type SoftballWorld,
  softballWorld
} from './softballField'

/**
 * The home run limit a league leaves to game start (`softball-game`'s `cVsA`
 * and `aVsB`), answered with no connection. The answer, a home run and the
 * out over the limit are kept through a closed app and stored once the
 * connection is back. Of two scorekeepers' answers the first the server gets
 * is the game's: the other is told, a play both answers count the same is
 * stored, and plays they count differently wait on the phone. Every change is
 * read back from the server. Home and away swapped with no connection: the
 * game goes on under the new order's rules and is stored as it was scored.
 */

const OVER_LIMIT = noticeOf(
  'Over the home-run limit — batter out, inning over.'
)
const HOME_LIMIT = /^Home team's limit — 1 each/
const THEIRS = 'Another scorer chose the home run limit first; theirs is used.'
const HELD = /^The server's copy of this game changed\./
/** The scoreboard of `cVsA` once the visitors have their one home run. */
const ONE_RUN = /^Visitors A 1 · Hosts C 0/
/** And after a single and two home runs, both within the visitors' own limit. */
const BOTH_COUNT = /^Visitors A 3 · Hosts C 0/
/** `aVsB` after as many home runs as pass the visitors' own limit of three. */
const FOUR_RUNS = /^Bees 4 · Visitors A 0/

/** Takes the screen's connection away, or gives it back. */
async function online(f: SoftballField, on: boolean): Promise<void> {
  if (f.app.web != null) await setOfflineMode(f.m, f.app.web.page, !on)
  else if (on) await clear(f.m as ShapedDevice)
  else await drop(f.m as ShapedDevice)
}

/** Runs `action` with a phone's link cleared again whatever it does. */
async function withLink(
  f: SoftballField,
  action: () => Promise<void>
): Promise<void> {
  if (f.web) await action()
  else await whileShaped(f.m as ShapedDevice, action)
}

/**
 * Closes the game and opens it again. A phone's app is stopped and launched;
 * a browser tab with no connection cannot load the page, so there the scorer
 * leaves the scoring screen and comes back to it.
 */
async function reopen(ctx: HarnessContext, f: SoftballField): Promise<void> {
  if (f.web) {
    await f.app.menu('Exit Current Game')
    await f.shown('Full game scoring')
    await f.tap('Full game scoring')
  } else {
    const appId = ctx.app(
      ctx.surface === 'ios-app' ? 'teamstation-ios' : 'teamstation-android'
    )
    await f.m.stopApp({ appId })
    await f.m.launchApp({ appId })
    await f.app.open(`games/${f.sw.ids[f.game]}/score`)
  }
  await f.shown('Open scoring menu', 60000)
}

/** Whether the server holds anything scored in `game`. */
async function scored(
  sw: SoftballWorld,
  game: 'cVsA' | 'aVsB'
): Promise<boolean> {
  const events = await sw.call(
    'scorekeeper',
    'GET',
    `/games/${sw.ids[game]}/events`
  )
  expect(events.status).equals(200)
  return (
    (events.body.plays ?? []).length > 0 ||
    (events.body.currentPlay?.playEvents ?? []).length > 0
  )
}

async function answeredOffline(ctx: HarnessContext): Promise<void> {
  const sw = await softballWorld(ctx)
  const f = await openSoftballField(sw, 'scorekeeper', 'cVsA')
  await withLink(f, async () => {
    await filmed(ctx, f, 'game-start-offline', async () => {
      await f.shown(CHOICES_MESSAGE, 45000)
      await online(f, false)
      await answerChoices(f, HOME_LIMIT)
      await f.frame(frameName(ctx, 'answered-offline-after.png'))
      await homeRun(f, async () => await f.showing(ONE_RUN))
      await homeRun(f, async () => await f.showing(OVER_LIMIT))
      await f.gone(OVER_LIMIT)

      await reopen(ctx, f)
      await f.shown(ONE_RUN, 30000)
      await ctx.checkpoint('reopened-offline', {
        expect: [
          { text: `^${CHOICES_MESSAGE}$`, absent: true },
          { text: '^Start with these rules$', absent: true }
        ],
        readBack: async () => {
          const answer = await sw.rules('cVsA')
          expect(answer.rules.pending, 'nothing sent yet').deep.equals([
            'homeRuns'
          ])
          expect(await scored(sw, 'cVsA')).equals(false)
        }
      })
      await f.frame(frameName(ctx, 'reopened-offline-after.png'))

      await online(f, true)
      await ctx.checkpoint('stored', {
        readBack: async () => {
          await eventually(async () => {
            const answer = await sw.rules('cVsA')
            expect(answer.locked).equals(true)
            expect(answer.rules).deep.include({ pending: [], answer: 'home' })
            expect(await board(sw, 'cVsA')).deep.include({
              half: 'Bottom',
              runs: { away: 1, home: 0 }
            })
          }, 90000)
        }
      })
      await f.shown(ONE_RUN)
    })
  })
}

async function twoAnswers(ctx: HarnessContext): Promise<void> {
  const sw = await softballWorld(ctx)
  const away = await openSoftballField(sw, 'scorekeeper', 'cVsA')
  const here = await openSoftballField(sw, 'leagueAdmin', 'cVsA')

  // Both answers count a single the same: it is stored under the first.
  await away.shown(CHOICES_MESSAGE, 45000)
  await online(away, false)
  await answerChoices(away, HOME_LIMIT)
  await single(away, async () => !(await away.showing(/^Drag up and down/)))
  await answerChoices(here, /^Each team its own/)
  await online(away, true)
  await away.shown(THEIRS, 60000)
  await away.frame(frameName(ctx, 'another-scorer-first-after.png'))
  await ctx.checkpoint('single-stored', {
    readBack: async () => {
      await eventually(async () => {
        const answer = await sw.rules('cVsA')
        expect(answer.locked).equals(true)
        expect(answer.rules.answer).equals('own')
        expect(answer.rules.homeRunLimit).deep.equals({ home: 1, away: 5 })
        expect((await board(sw, 'cVsA')).first, 'the single').equals(true)
      }, 60000)
    }
  })
  // Under the answer that came second the next but one would be an out.
  await homeRun(away, async () => (await board(sw, 'cVsA')).runs.away === 2)
  await homeRun(away, async () => (await board(sw, 'cVsA')).runs.away === 3)
  for (const screen of [away, here]) {
    await screen.shown(BOTH_COUNT, 30000)
    expect(await screen.showing(OVER_LIMIT), 'within its limit').equals(false)
  }
  await ctx.checkpoint('first-answer-on-both', {
    readBack: async () => {
      expect(await board(sw, 'cVsA')).deep.include({
        half: 'Top',
        outs: 0,
        runs: { away: 3, home: 0 }
      })
    }
  })

  // A fourth home run counts under one answer and is an out under the other.
  await away.openGame('aVsB')
  await here.openGame('aVsB')
  await away.shown(CHOICES_MESSAGE, 45000)
  await online(away, false)
  await answerChoices(away, /^Home team's limit — 5 each/)
  for (let runs = 1; runs <= 4; runs++)
    await homeRun(
      away,
      async () => await away.showing(new RegExp(`^Bees ${runs} · Visitors A 0`))
    )
  await answerChoices(here, /^Each team its own/)
  await online(away, true)
  await away.shown(HELD, 90000)
  await away.frame(frameName(ctx, 'plays-held-after.png'))
  await ctx.checkpoint('plays-held', {
    readBack: async () => {
      expect((await sw.rules('aVsB')).rules.answer).equals('own')
      expect(await scored(sw, 'aVsB'), 'nothing stored of them').equals(false)
      expect(await away.showing(FOUR_RUNS), 'none is lost').equals(true)
    }
  })
}

/** Swaps home and away from the menu, before anything is scored. */
async function swapSides(f: SoftballField, scoreboard: RegExp): Promise<void> {
  await f.app.menu('Swap Home and Away')
  await f.shown('Confirm Swap')
  await f.tap('Confirm Swap')
  await f.shown(scoreboard, 30000)
}

/**
 * On the open game: a walk from 1-1, a foul with two strikes that is free and
 * the next that is an out, then `within` home runs that count and the one
 * over the limit, which ends the half. In the next, an out and a ball: the
 * screen's own line for the game is what it answers.
 */
async function walkFoulsAndHomeRuns(
  f: SoftballField,
  teams: string,
  within: number
): Promise<string> {
  const runs = (count: number): RegExp =>
    new RegExp(`^${teams.replace('#', String(count))}`)
  for (const call of ['Ball', 'Ball', 'Ball', 'Called Strike', 'Free Foul'])
    await f.tap(call)
  await f.tap('Foul — Out')
  await f.shown('Foul Ball')
  // The batter who walked comes in on the first of them.
  for (let hit = 1; hit <= within; hit++)
    await homeRun(f, async () => await f.showing(runs(hit + 1)))
  await homeRun(f, async () => await f.showing(OVER_LIMIT))
  await f.gone(OVER_LIMIT)
  await f.shown(runs(within + 1))
  for (const call of ['Called Strike', 'Free Foul', 'Foul — Out'])
    await f.tap(call)
  await f.shown('Foul Ball')
  await f.tap('Ball')
  const now = / · Bottom 1st · 2 balls 1 strikes 1 outs · /
  await f.shown(now)
  const [line] = await f.labels(now)
  return line
}

/** The stored game: what the screen showed before the connection returned. */
async function swappedAndStored(
  sw: SoftballWorld,
  game: GameKey,
  want: { home: string; limits: unknown; answer: string | null; runs: number },
  /** The screen's line for the game, before the connection returned. */
  shown: string
): Promise<void> {
  await eventually(async () => {
    const detail = await sw.call('scorekeeper', 'GET', `/games/${sw.ids[game]}`)
    expect(detail.body.homeTeamId, 'the sides swapped').equals(
      sw.ids[want.home]
    )
    const { locked, rules } = await sw.rules(game)
    expect(locked, 'the plays reached the server').equals(true)
    expect(rules).deep.include({
      pending: [],
      answer: want.answer,
      homeRunLimit: want.limits
    })
    const now = await board(sw, game)
    expect(now.runs).deep.equals({ away: want.runs, home: 0 })
    expect(shown).contains(
      ` · ${now.half} 1st · ${now.balls} balls ${now.strikes} strikes ${now.outs} outs · `
    )
    const { plays } = (await sw.state(game)).liveData
    expect(
      plays.allPlays.map(play => play.result.eventType).slice(0, want.runs + 1)
    ).deep.equals([
      'walk',
      'strikeout',
      ...Array.from({ length: want.runs - 1 }, () => 'home_run')
    ])
    expect(plays.allPlays).has.length(want.runs + 3)
  }, 90000)
}

async function offlineSwap(ctx: HarnessContext): Promise<void> {
  const sw = await softballWorld(ctx)
  // Two teams of one division, whose limit is one each.
  const f = await openSoftballField(sw, 'scorekeeper', 'cVsC')
  await f.shown('Called Strike', 45000)
  await online(f, false)
  await swapSides(f, /^Hosts C 0 · Visitors C 0/)
  let shown: string
  shown = await walkFoulsAndHomeRuns(f, 'Hosts C # · Visitors C 0', 1)
  await f.frame(frameName(ctx, 'swapped-offline-after.png'))
  await online(f, true)
  await ctx.checkpoint('one-division', {
    readBack: async () => {
      await swappedAndStored(
        sw,
        'cVsC',
        {
          home: 'visitorsC',
          limits: { home: 1, away: 1 },
          answer: null,
          runs: 2
        },
        shown
      )
    }
  })
  await f.shown(/^Hosts C 2 · Visitors C 0/)

  // Two divisions, asked after the swap: each limit stands by its team.
  await f.openGame('cVsA')
  await f.shown(CHOICES_MESSAGE, 45000)
  await online(f, false)
  await swapSides(f, /^Hosts C 0 · Visitors A 0/)
  await f.shown(CHOICES_MESSAGE)
  await f.tap('Select')
  await f.shown('Each team its own — Visitors A 5, Hosts C 1')
  await f.shown("Home team's limit — 5 each")
  await f.frame(frameName(ctx, 'asked-after-swap-after.png'))
  await f.tapMatching(/^Each team its own/)
  await f.tap('Start with these rules')
  await f.gone(CHOICES_MESSAGE)
  shown = await walkFoulsAndHomeRuns(f, 'Hosts C # · Visitors A 0', 1)
  await online(f, true)
  await ctx.checkpoint('two-divisions', {
    readBack: async () => {
      await swappedAndStored(
        sw,
        'cVsA',
        {
          home: 'visitorsA',
          limits: { home: 5, away: 1 },
          answer: 'own',
          runs: 2
        },
        shown
      )
    }
  })
  await f.shown(/^Hosts C 2 · Visitors A 0/)

  // Answered "home" before it: five each then, and the Bees' three after.
  await f.openGame('aVsB')
  await f.shown(CHOICES_MESSAGE, 45000)
  await online(f, false)
  await answerChoices(f, /^Home team's limit — 5 each/)
  await swapSides(f, /^Visitors A 0 · Bees 0/)
  expect(await f.showing(CHOICES_MESSAGE), 'asked again').equals(false)
  shown = await walkFoulsAndHomeRuns(f, 'Visitors A # · Bees 0', 3)
  await online(f, true)
  await ctx.checkpoint('answered-before-swap', {
    readBack: async () => {
      await swappedAndStored(
        sw,
        'aVsB',
        {
          home: 'bees',
          limits: { home: 3, away: 3 },
          answer: 'home',
          runs: 4
        },
        shown
      )
    }
  })
  await f.shown(/^Visitors A 4 · Bees 0/)
}

export default defineHarness({
  id: 'scoring/softball-rules/game-start-offline',
  title:
    'The home run limit answered at game start and a swap of home and away, both with no connection, are kept with the plays, and the first of two answers is the game’s',
  kind: 'e2e',
  covers: [
    'src/app/sync/outbox.ts',
    'src/app/sync/cachingClient.ts',
    'src/app/scoring/RuleChoicesSheet.tsx',
    'src/app/scoring/ScoringScreen.tsx',
    'src/app/scoring/scoringSource.ts',
    'src/server/routes/gameRules.ts',
    'src/server/gameRules/lock.ts',
    'src/server/events/postPlays.ts',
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
        {
          role: 'phone',
          needs: ['ios-phone', 'gpu', 'network-shaping'],
          simulator: 'never'
        }
      ]
    },
    'android-app': {
      devices: [
        {
          role: 'phone',
          needs: ['android-phone', 'gpu', 'network-shaping'],
          simulator: 'never'
        }
      ]
    }
  },
  // Two scorekeepers' screens side by side: browsers.
  scenarioOn: {
    'two-answers': ['web-chromium'],
    'offline-swap': ['web-chromium']
  },
  services: [],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 20,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'answered-offline': answeredOffline,
    'two-answers': twoAnswers,
    'offline-swap': offlineSwap
  }
})
