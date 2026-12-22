import { readFileSync } from 'node:fs'

import { expect } from 'chai'

import type { RecapDocument } from '../../../../src/common/gameRecap'
import type { FixtureManifest } from '../../../core/fixtures'
import type { MotionFlag, MotionReport } from '../../../core/motion'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { recordScreen } from '../../../core/video'
import { tokenOf } from '../../../rigs/eventWeb'
import { stackControl } from '../../../rigs/media/stackSpace'
import { checkChange } from '../../../rigs/plays/changeMotion'
import {
  openGame,
  openPlaysApp,
  type PlaysApp,
  WIDE
} from '../../../rigs/plays/playsApp'
import {
  articleTexts,
  BOXES,
  GAME_CARD,
  pillFrames,
  recapGames,
  type RecapInput,
  recapModel,
  recapRows,
  setVideoStatus,
  unseenPills,
  waitFor,
  watchPills
} from '../../../rigs/recap/recapApp'
import {
  getJson,
  scoringSession
} from '../../playback/scoreboard-server/boardSockets'

/**
 * A final game's Recap on its page: it is written once the game is over,
 * without the scorer waiting, and rewritten when the scorer corrects the
 * game; it is the first section of a page opened on the game, and comes and
 * goes under a viewer without moving them. The model that writes is the
 * stack's stand-in. How a recap is written is `src/server/recap`'s tests.
 */

const PHONE = { width: 402, height: 874 }
const WAITING = 'Waiting for recap'
const MEMBERS_ONLY =
  'You need to be a member of one of these teams to read the game recap.'

/** Spinners turn for as long as they show, and a box around it draws nothing. */
const SECTION = [/progressbar/i, /^svg$|^circle$/i, BOXES]
/** The same where the game itself changes, and the card over the pills with it. */
const GAME = [...SECTION, ...GAME_CARD]

/** Everything the scorer does to end the live game on its last strike. */
const LAST_OUT = [
  { type: 'pitch', call: 'S' },
  { type: 'gameFlow', kind: 'closePlay' },
  { type: 'gameFlow', kind: 'endGame' }
]
/** A home run in place of the game's last out, and the game ended there. */
const HOME_RUN = [
  {
    type: 'ballInPlay',
    contact: 'swing',
    launchAngle: 31.5,
    location: { x: -40, z: -128 },
    homeRunKind: 'out-of-park'
  },
  { type: 'result', eventType: 'home_run' },
  { type: 'gameFlow', kind: 'closePlay' },
  { type: 'gameFlow', kind: 'endGame' }
]

/** The pills of the strip, by their parts and by their words. */
const PILLS = /^(glass-tab.*|Recap|Videos|Plays|Box score|Info)$/

/**
 * What of a report's flags is a snap as one section gives way to another.
 *
 * - The next section is read as it comes, as on a tap of its pill, and draws
 *   what it read at once: that may appear whole, and the score over a video
 *   goes to its place in that frame. The recap's own may not.
 * - Videos is another layout with the card and the pills drawn in the same
 *   places: what leaves one and appears in the other in the same frame has
 *   not changed.
 * - Drawing that much can hold a frame up for most of the time that a motion
 *   takes, whose own clock runs on: after a frame that late, what moved in it
 *   says nothing about how it eases. The pills' shortest fade is 75 ms (each
 *   way, with Reduce Motion), and the pages' slide 280 ms.
 */
function snaps({ flags, report }: MotionReport): MotionFlag[] {
  const { samples } = JSON.parse(readFileSync(report, 'utf8')) as {
    samples: { frames: Array<{ t: number }> }
  }
  const late = (frame: number, ms: number): boolean =>
    frame > 0 && samples.frames[frame].t - samples.frames[frame - 1].t >= ms
  const named = (flag: MotionFlag): string =>
    `${flag.frames.join()} ${flag.elements.join()}`
  const came = new Set(flags.filter(({ kind }) => kind === 'pop-in').map(named))
  return flags.filter(flag => {
    const [before, after] = flag.frames
    const all = (names: RegExp): boolean =>
      flag.elements.every(name => names.test(name))
    if (all(/^(0-0|scoreboard-overlay|pill-band)$/)) return false
    if (all(PILLS)) return !late(before, 40) && !late(after, 40)
    if (flag.kind === 'snap') return !late(before, 140) && !late(after, 140)
    if (flag.kind !== 'pop-in' && flag.kind !== 'pop-out') return true
    return flag.kind === 'pop-in' ? !all(/^(?!recap)/) : !came.has(named(flag))
  })
}

/** Posts `actions` as the scorer, after `undone` of the last ones, in one go. */
async function score(
  ctx: HarnessContext,
  world: FixtureManifest,
  gameId: string,
  undone: number,
  actions: unknown[]
): Promise<{ post: () => Promise<number> }> {
  const session = await scoringSession(
    ctx,
    await tokenOf(ctx, world.accounts.scorer),
    gameId
  )
  for (let step = 0; step < undone; step++) session.undo()
  for (const action of actions) session.apply(action as never)
  return {
    post: async () => {
      const at = Date.now()
      await session.flush()
      return Date.now() - at
    }
  }
}

/** The recap's text as the server answers it to the scorer, a member. */
async function recapOf(
  ctx: HarnessContext,
  world: FixtureManifest,
  gameId: string
): Promise<{ status: string; document: RecapDocument | null }> {
  const { status, body } = await getJson(
    ctx,
    `/games/${gameId}/recap`,
    await tokenOf(ctx, world.accounts.scorer)
  )
  expect(status, JSON.stringify(body)).equals(200)
  return body as never
}

const shows = async (app: PlaysApp, testId: string): Promise<void> => {
  await app.until(testId, async () =>
    (await app.testIds(/^recap-/)).includes(testId) ? true : undefined
  )
}

/** A name on the page that a reload would lose. */
async function mark(app: PlaysApp): Promise<void> {
  await app.web.page.evaluate(() => {
    ;(window as unknown as { kept: boolean }).kept = true
  })
}
async function expectSamePage(app: PlaysApp): Promise<void> {
  expect(
    await app.web.page.evaluate(
      () => (window as unknown as { kept?: boolean }).kept === true
    ),
    'the page was never reloaded'
  ).equals(true)
}

/** The score a recap was asked to be written from, away first. */
const scoreIn = (input: RecapInput): number[] => [
  Number(input.away.score),
  Number(input.home.score)
]
async function scoreNow(
  ctx: HarnessContext,
  world: FixtureManifest,
  gameId: string
): Promise<number[]> {
  const { body } = await getJson(
    ctx,
    `/games/${gameId}`,
    await tokenOf(ctx, world.accounts.scorer)
  )
  const game = body as { awayScore: number; homeScore: number }
  return [game.awayScore, game.homeScore]
}

/**
 * The scorer posts the last out while the stand-in holds its answer. The
 * post does not wait for it; the Recap pill comes to three viewers, one of
 * them on the live video, and moves none of them. Opened, it waits, and shows
 * the article once it is written.
 */
async function writesAndShows(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('recap-game')
  const { live } = recapGames(world)
  const model = await recapModel(ctx, world)
  await model.hold()
  const viewer = await openPlaysApp(ctx, 'member', PHONE)
  const reader = await openPlaysApp(ctx, 'member', PHONE)
  const still = await openPlaysApp(ctx, 'member', PHONE, {
    reducedMotion: true
  })
  // Nobody chose a section: a live video puts a page on Videos.
  for (const app of [viewer, still]) {
    await openGame(app, live)
    await app.until('Videos', async () =>
      (await app.selected()) === 'Videos' ? true : undefined
    )
  }
  await openGame(reader, live)
  await reader.choose('Info')
  for (const app of [viewer, reader, still]) await mark(app)
  const last = await score(ctx, world, live, 0, LAST_OUT)
  let took = 0
  await recordScreen(reader.m, ctx.runDir, 'recap-arrives', async () => {
    await recordScreen(
      viewer.m,
      ctx.runDir,
      'recap-stays-on-videos',
      async () => {
        await checkChange(
          ctx,
          'the Recap pill comes',
          [
            { app: viewer, reduced: false },
            { app: still, reduced: true }
          ],
          async () => {
            took = await last.post()
          },
          async app => {
            await app.until('the Recap pill', async () =>
              (await app.pills())[0] === 'Recap' ? true : undefined
            )
          },
          { ignore: GAME }
        )
      }
    )
    await ctx.checkpoint(
      'pill-comes',
      {
        expect: [{ text: 'Recap' }],
        readBack: async () => {
          // The post answered with the model still holding.
          await waitFor('the stand-in asked', async () =>
            (await model.asked()).length > 0 ? true : undefined
          )
          expect((await recapOf(ctx, world, live)).status).equals('pending')
          expect(took).lessThan(30_000)
          for (const app of [viewer, still]) {
            expect(await app.pills()).deep.equals([
              'Recap',
              'Videos',
              'Plays',
              'Box score',
              'Info'
            ])
            expect(await app.selected()).equals('Videos')
          }
          expect(await reader.selected()).equals('Info')
        }
      },
      viewer.m
    )
    await reader.choose('Recap')
    await shows(reader, 'recap-pending')
    expect(await reader.text()).includes(WAITING)
    await model.release()
    await shows(reader, 'recap-article')
    await reader.m.waitForAnimationToEnd()
  })
  await expectSamePage(reader)
  await ctx.checkpoint(
    'article',
    {
      expect: [{ text: WAITING, absent: true }],
      readBack: async () => {
        const { status, document } = await recapOf(ctx, world, live)
        expect(status).equals('ready')
        expect(await reader.text()).includes(document!.headline)
        expect(await model.asked()).length(1)
        expect(scoreIn((await model.asked())[0])).deep.equals(
          await scoreNow(ctx, world, live)
        )
      }
    },
    reader.m
  )
}

/**
 * The scorer turns the game's last out into a home run. The text a member is
 * reading goes at once, and one written from the corrected score follows.
 */
async function correctedScore(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('recap-game')
  const { final } = recapGames(world)
  const model = await recapModel(ctx, world)
  const app = await openPlaysApp(ctx, 'member', PHONE)
  const still = await openPlaysApp(ctx, 'member', PHONE, {
    reducedMotion: true
  })
  for (const page of [app, still]) {
    await openGame(page, final)
    await shows(page, 'recap-article')
    await mark(page)
  }
  const before = await scoreNow(ctx, world, final)
  const old = (await recapOf(ctx, world, final)).document!.headline
  expect(await app.text()).includes(old)
  await model.hold()
  const correction = await score(ctx, world, final, 3, HOME_RUN)
  const pages = [
    { app, reduced: false },
    { app: still, reduced: true }
  ]
  await recordScreen(app.m, ctx.runDir, 'recap-corrected', async () => {
    await checkChange(
      ctx,
      'the old text goes',
      pages,
      correction.post,
      async page => {
        await shows(page, 'recap-pending')
      },
      { ignore: GAME }
    )
    for (const page of [app, still]) {
      expect(await page.text()).not.includes(old)
      expect(await page.text()).includes(WAITING)
      expect(await page.selected()).equals('Recap')
    }
    await waitFor('the stand-in asked', async () =>
      (await model.asked()).length > 0 ? true : undefined
    )
    await checkChange(
      ctx,
      'the new text comes',
      pages,
      model.release,
      async page => {
        await shows(page, 'recap-article')
      },
      { ignore: SECTION }
    )
  })
  await expectSamePage(app)
  await ctx.checkpoint(
    'corrected',
    {
      expect: [{ text: WAITING, absent: true }],
      readBack: async () => {
        const after = await scoreNow(ctx, world, final)
        expect(after[0]).equals(before[0] + 1)
        expect(scoreIn((await model.asked()).at(-1)!)).deep.equals(after)
        const { headline } = (await recapOf(ctx, world, final)).document!
        expect(headline).not.equals(old)
        expect(await app.text()).includes(headline)
        expect(await app.text()).not.includes(old)
      }
    },
    app.m
  )
}

/**
 * The stand-in refuses the live game's recap: three requests, then a
 * failure said in words and no fourth. The scorer's next correction brings
 * an article to the same page.
 */
async function failedThenRewritten(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('recap-game')
  const { live } = recapGames(world)
  const model = await recapModel(ctx, world)
  await model.fail(500)
  await (await score(ctx, world, live, 0, LAST_OUT)).post()
  const app = await openPlaysApp(ctx, 'member', PHONE)
  await openGame(app, live)
  await app.until('Recap', async () =>
    (await app.selected()) === 'Recap' ? true : undefined
  )
  await mark(app)
  // Tried again after 10 seconds and after 60.
  await app.until(
    'the failure',
    async () =>
      (await app.testIds(/^recap-/)).includes('recap-failed')
        ? true
        : undefined,
    180_000
  )
  await app.m.waitForAnimationToEnd()
  await app.screenshot('recap-failed.png')
  await ctx.checkpoint(
    'failed',
    {
      expect: [
        { text: 'The recap could not be written.' },
        { text: WAITING, absent: true }
      ],
      readBack: async () => {
        expect(await model.asked()).length(3)
        const [row] = await recapRows(ctx, [live])
        expect(row).includes({ status: 'failed', attempts: 3 })
      }
    },
    app.m
  )
  await model.release()
  // Well past the last wait between attempts: nothing asks a fourth time.
  await new Promise(resolve => setTimeout(resolve, 75_000))
  expect(await model.asked()).length(3)
  await (await score(ctx, world, live, 3, HOME_RUN)).post()
  await shows(app, 'recap-article')
  await expectSamePage(app)
  await ctx.checkpoint(
    'rewritten',
    {
      expect: [{ text: 'The recap could not be written.', absent: true }],
      readBack: async () => {
        expect(await model.asked()).length(4)
        const { document } = await recapOf(ctx, world, live)
        expect(await app.text()).includes(document!.headline)
      }
    },
    app.m
  )
}

/** Two members open an older final game at once: one recap is written, for both. */
async function olderFinalQueuedOnce(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('recap-game')
  const { older } = recapGames(world)
  const model = await recapModel(ctx, world)
  expect(await recapRows(ctx, [older])).deep.equals([])
  const one = await openPlaysApp(ctx, 'member', PHONE)
  const two = await openPlaysApp(ctx, 'scorer', PHONE)
  await recordScreen(one.m, ctx.runDir, 'recap-older-final', async () => {
    await Promise.all([openGame(one, older), openGame(two, older)])
    await Promise.all([
      shows(one, 'recap-article'),
      shows(two, 'recap-article')
    ])
    await one.m.waitForAnimationToEnd()
  })
  await ctx.checkpoint(
    'both-read-it',
    {
      expect: [{ text: WAITING, absent: true }],
      readBack: async () => {
        expect(await model.asked()).length(1)
        const { document } = await recapOf(ctx, world, older)
        for (const app of [one, two]) {
          expect(await app.selected()).equals('Recap')
          expect(await app.text()).includes(document!.headline)
        }
      }
    },
    one.m
  )
}

/**
 * Recap is the first pill of a final game and what its page opens on, by
 * itself or by address. A game of which only the score was kept has none: its
 * page opens on its next section, and says so in its address.
 */
async function tabRules(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('recap-game')
  const { final, scoreOnly } = recapGames(world)
  await recapModel(ctx, world)
  for (const [size, picture] of [
    [{ ...WIDE, width: 1280 }, 'game-page-after.png'],
    [PHONE, 'game-page-phone-after.png']
  ] as const) {
    const app = await openPlaysApp(ctx, 'member', size)
    await openGame(app, final)
    await shows(app, 'recap-article')
    await app.m.waitForAnimationToEnd()
    await app.screenshot(picture)
    await ctx.checkpoint(
      `opens-on-recap-${size.width}`,
      {
        expect: [{ text: 'Recap' }],
        readBack: async () => {
          expect(await app.pills()).deep.equals([
            'Recap',
            'Box score',
            'Videos',
            'Plays',
            'Info'
          ])
          expect(await unseenPills(app)).deep.equals([])
          expect(await app.selected()).equals('Recap')
          expect(await app.address()).equals(`/games/${final}`)
        }
      },
      app.m
    )
    if (size !== PHONE) continue
    await openGame(app, final, '?tab=info')
    expect(await app.selected()).equals('Info')
    await openGame(app, final, '?tab=recap')
    await shows(app, 'recap-article')
    await app.m.waitForAnimationToEnd()
    await app.screenshot('recap-by-address.png')
    expect((await app.pills())[0]).equals('Recap')
    expect(await app.selected()).equals('Recap')
    expect(await app.address()).equals(`/games/${final}?tab=recap`)

    await openGame(app, scoreOnly)
    const next = await app.until(
      'the next section',
      async () => (await app.selected()) ?? undefined
    )
    await openGame(app, scoreOnly, '?tab=recap')
    await app.until('its address', async () =>
      (await app.address()) === `/games/${scoreOnly}?tab=boxScore`
        ? true
        : undefined
    )
    await app.m.waitForAnimationToEnd()
    await app.screenshot('no-recap-pill.png')
    await ctx.checkpoint(
      'no-plays-no-recap',
      {
        expect: [{ text: 'Box score' }],
        readBack: async () => {
          expect(next).equals('Box score')
          expect(await app.pills()).not.includes('Recap')
          expect(await app.selected()).equals('Box score')
          expect(await app.testIds(/recap/)).deep.equals([])
        }
      },
      app.m
    )
  }
}

/**
 * A non-member and a visitor who is not signed in see the wall in Recap's
 * own words, and no text of it in the page or in the server's answer. The
 * non-member asks to join from it, and each thing it says or shows eases.
 */
async function membersOnly(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('recap-game')
  const { final } = recapGames(world)
  await recapModel(ctx, world)
  const { headline } = (await recapOf(ctx, world, final)).document!
  const visitor = await openPlaysApp(ctx, null, PHONE)
  const outsider = await openPlaysApp(ctx, 'outsider', PHONE)
  const still = await openPlaysApp(ctx, 'outsider', PHONE, {
    reducedMotion: true
  })
  for (const app of [visitor, outsider, still]) {
    await openGame(app, final)
    await shows(app, 'recap-members-only')
    expect(await app.selected()).equals('Recap')
    expect(await app.text()).includes(MEMBERS_ONLY)
    expect(await app.text()).not.includes(headline)
    expect(await app.requests()).not.includes(`/api/v1/games/${final}/recap`)
  }
  await outsider.m.waitForAnimationToEnd()
  await outsider.screenshot('recap-members-only.png')
  await ctx.checkpoint(
    'wall',
    {
      expect: [{ text: MEMBERS_ONLY }, { text: 'Request membership' }],
      readBack: async () => {
        for (const token of [
          undefined,
          await tokenOf(ctx, world.accounts.outsider)
        ]) {
          const answer = await getJson(ctx, `/games/${final}/recap`, token)
          expect(answer.status).oneOf([401, 403])
          expect(JSON.stringify(answer.body)).not.includes(headline)
        }
      }
    },
    outsider.m
  )
  expect(await visitor.text()).includes('Log in / Sign up')

  /** A press on the wall, and what the page reads once it is taken in. */
  const steps: Array<[string, string, string]> = [
    ['Request membership', 'button', 'Choose a team.'],
    ['Send request', 'button', 'Choose the team you want to join.'],
    [world.ids.homeTeamName, 'radio', 'Choose a team.'],
    ['Send request', 'button', 'Membership request sent']
  ]
  const teamNames = [world.ids.homeTeamName, world.ids.awayTeamName]
  const ask = async (app: PlaysApp, reduced: boolean): Promise<void> => {
    for (const [name, role, says] of steps)
      await checkChange(
        ctx,
        `${name} ${says}`,
        [{ app, reduced }],
        async () => {
          await app.m.tapOn({ css: `[role="${role}"][aria-label="${name}"]` })
        },
        async () => {
          await app.until(says, async () =>
            (await app.text()).includes(says) ? true : undefined
          )
          if (role === 'radio')
            await app.web.page.waitForSelector(
              '[role="radio"][aria-checked="true"]'
            )
        },
        // As the choices close, the last team's name can go under their edge
        // within one frame of a slow browser.
        {
          ignore: says.startsWith('Membership')
            ? [...SECTION, ...teamNames]
            : SECTION
        }
      )
  }
  await recordScreen(outsider.m, ctx.runDir, 'membership-request', async () => {
    await ask(outsider, false)
  })
  await ctx.checkpoint(
    'request-sent',
    {
      expect: [
        { text: 'Membership request sent' },
        { text: 'Send request', absent: true }
      ]
    },
    outsider.m
  )
  steps[2][0] = world.ids.awayTeamName
  await ask(still, true)
}

/**
 * The scorer reopens a final game under a member reading its recap: the pill
 * closes and the article slides out as the next section slides in, Box score
 * or, with a camera still live, Videos. Something is drawn in every frame.
 */
async function reopened(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('recap-game')
  const { final, filming } = recapGames(world)
  await recapModel(ctx, world)
  const app = await openPlaysApp(ctx, 'member', PHONE)
  const still = await openPlaysApp(ctx, 'member', PHONE, {
    reducedMotion: true
  })
  for (const [game, next, tab, film] of [
    [final, 'Box score', 'boxScore', 'recap-reopened'],
    [filming, 'Videos', 'watch', 'recap-reopened-to-videos']
  ] as const) {
    await openGame(app, game)
    await openGame(still, game, '?tab=recap')
    for (const page of [app, still]) await shows(page, 'recap-article')
    const { document } = await recapOf(ctx, world, game)
    // The end of the game, taken back.
    const reopening = await score(ctx, world, game, 1, [])
    await recordScreen(app.m, ctx.runDir, film, async () => {
      for (const page of [app, still]) await watchPills(page)
      const reports = await checkChange(
        ctx,
        `reopened to ${next}`,
        [
          { app, reduced: false },
          // One section takes another's place at once there, and fades in.
          {
            app: still,
            reduced: true,
            ignore: [/^recap-article$/, ...articleTexts(document!)]
          }
        ],
        reopening.post,
        async page => {
          await page.until(next, async () =>
            (await page.selected()) === next &&
            !(await page.pills()).includes('Recap')
              ? true
              : undefined
          )
        },
        { ignore: GAME, strict: false }
      )
      expect(
        reports.flatMap(report => snaps(report).map(({ detail }) => detail))
      ).deep.equals([])
    })
    for (const page of [app, still]) {
      const frames = await pillFrames(page)
      expect(frames.length).greaterThan(10)
      expect(
        frames.filter(frame => !frame.drawn).length,
        'frames with no section drawn'
      ).equals(0)
    }
    await ctx.checkpoint(
      tab === 'watch' ? 'reopened-to-videos' : 'reopened',
      {
        expect: [{ text: next }],
        readBack: async () => {
          for (const page of [app, still]) {
            expect(await page.pills()).not.includes('Recap')
            expect(await page.testIds(/^recap-/)).deep.equals([])
          }
          // An address that named Recap names what took its place; one that
          // named nothing stands.
          expect(await app.address()).equals(`/games/${game}`)
          await still.until('the address', async () =>
            (await still.address()) === `/games/${game}?tab=${tab}`
              ? true
              : undefined
          )
        }
      },
      app.m
    )
  }
}

/**
 * The last camera of a final game stops: Videos gives its place at the front
 * to Box score, in a window too narrow for the pills. Every pill travels,
 * and Info stays selected and whole in view the while.
 */
async function pillsMove(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('recap-game')
  const { filming } = recapGames(world)
  await recapModel(ctx, world)
  const size = { width: 320, height: 700 }
  const app = await openPlaysApp(ctx, 'member', size)
  const still = await openPlaysApp(ctx, 'member', size, { reducedMotion: true })
  for (const page of [app, still]) {
    await openGame(page, filming)
    expect(await page.pills()).deep.equals([
      'Recap',
      'Videos',
      'Plays',
      'Box score',
      'Info'
    ])
    await page.choose('Info')
    await page.m.waitForAnimationToEnd()
  }
  await recordScreen(app.m, ctx.runDir, 'pills-change-order', async () => {
    for (const page of [app, still]) await watchPills(page)
    await checkChange(
      ctx,
      'the pills change order',
      [
        { app, reduced: false },
        { app: still, reduced: true }
      ],
      async () => {
        await setVideoStatus(ctx, world.ids.filmingVideo, 'ready')
      },
      async page => {
        await page.until('the new order', async () =>
          (await page.pills())[1] === 'Box score' ? true : undefined
        )
      }
    )
  })
  for (const page of [app, still])
    for (const frame of await pillFrames(page)) {
      expect(frame.selected).equals('Info')
      expect(frame.left).greaterThanOrEqual(frame.stripLeft - 1)
      expect(frame.right).lessThanOrEqual(frame.stripRight + 1)
    }
  await ctx.checkpoint(
    'pills-moved',
    {
      expect: [{ text: 'Info' }],
      readBack: async () => {
        for (const page of [app, still]) {
          expect(await page.pills()).deep.equals([
            'Recap',
            'Box score',
            'Videos',
            'Plays',
            'Info'
          ])
          expect(await page.selected()).equals('Info')
        }
      }
    },
    app.m
  )
}

/** The recap's own read fails: the page says so, and tries again when asked. */
async function readFails(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('recap-game')
  const { final } = recapGames(world)
  await recapModel(ctx, world)
  const { call } = stackControl(ctx)
  const { rule } = (await call('PUT', 'rules', {
    class: 'recap',
    action: 'fail'
  })) as { rule: { id: string } }
  const app = await openPlaysApp(ctx, 'member', PHONE)
  const still = await openPlaysApp(ctx, 'member', PHONE, {
    reducedMotion: true
  })
  try {
    for (const page of [app, still]) {
      await openGame(page, final)
      await page.until('the failure', async () => {
        expect(await page.text()).not.includes(WAITING)
        return (await page.testIds(/^recap-/)).includes('recap-unavailable')
          ? true
          : undefined
      })
      await page.m.waitForAnimationToEnd()
    }
    await app.screenshot('recap-read-fails.png')
    await ctx.checkpoint(
      'read-fails',
      {
        expect: [
          { text: 'The recap could not be loaded.' },
          { text: 'Try again' },
          { text: WAITING, absent: true }
        ]
      },
      app.m
    )
  } finally {
    await call('DELETE', `rules/${rule.id}`)
  }
  const retry = async (page: PlaysApp): Promise<void> => {
    await page.m.tapOn({
      css: '[data-testid="recap-unavailable"] [role="button"]'
    })
  }
  await recordScreen(app.m, ctx.runDir, 'recap-read-retried', async () => {
    for (const [page, reduced] of [
      [app, false],
      [still, true]
    ] as const)
      await checkChange(
        ctx,
        'tried again',
        [{ app: page, reduced }],
        async () => {
          await retry(page)
        },
        async () => {
          await shows(page, 'recap-article')
        },
        { ignore: SECTION }
      )
  })
  await ctx.checkpoint(
    'read-again',
    {
      expect: [{ text: 'The recap could not be loaded.', absent: true }],
      readBack: async () => {
        const { document } = await recapOf(ctx, world, final)
        expect(await app.text()).includes(document!.headline)
      }
    },
    app.m
  )
}

export default defineHarness({
  id: 'scoring/recap/final-game',
  title:
    "A final game's Recap is written without the scorer waiting, rewritten when the game is corrected, first on the game's page, and for members",
  kind: 'e2e',
  covers: [
    'src/server/recap/**',
    'src/server/routes/recap.ts',
    'src/common/gameRecap.ts',
    'src/app/screens/useGameRecap.ts',
    'src/app/screens/GameRecapSection.tsx',
    'src/app/screens/GameScreen.tsx',
    'src/app/screens/gameTabs.ts',
    'src/app/screens/eventTabPolicy.ts',
    'src/app/screens/MembershipAccess.tsx',
    'src/app/components/GlassTabs.tsx',
    'src/app/components/PillTabs.tsx',
    'src/app/components/stripPlaces.ts',
    'src/app/components/TabPages.tsx',
    'src/app/components/CrossFade.tsx',
    'src/app/components/Button.tsx',
    'src/app/components/RadioMark.tsx',
    'src/server/dev/fixtures/recapGame.ts'
  ],
  stack: 'isolated',
  fixtures: ['recap-game'],
  // It holds the stack's one model stand-in, and fails its recap reads.
  exclusive: true,
  surfaces: { 'web-chromium': { devices: [] } },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 20,
  guards: [],
  faults: ['api-500', 'wrong-data', 'hidden-element', 'blank-screen'],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'writes-and-shows': writesAndShows,
    'corrected-score': correctedScore,
    'failed-then-rewritten': failedThenRewritten,
    'older-final-queued-once': olderFinalQueuedOnce,
    'tab-rules': tabRules,
    'members-only': membersOnly,
    reopened,
    'pills-move': pillsMove,
    'read-fails': readFails
  }
})
