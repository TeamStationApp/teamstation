import { appendFileSync, writeFileSync } from 'node:fs'

import { expect } from 'chai'

import type { MotionFlag } from '../../../core/motion'
import { defineHarness } from '../../../core/spec'
import { recordScreen } from '../../../core/video'
import { checkChange, snapsIn } from '../../../rigs/plays/changeMotion'
import {
  gamesOf,
  latestShown,
  openGame,
  openPlays,
  openPlaysApp,
  pagePosition,
  PHONE,
  type PlaysApp,
  scoreHit,
  tapControl,
  tapControlAt,
  undoName,
  wheel
} from '../../../rigs/plays/playsApp'

/**
 * A game's Plays tab while the game goes on: a member follows the game in
 * progress at its end while the scorer, in a second browser, pitches, takes
 * a single back and records a double; the page holds still once the member
 * scrolls up, the Latest play button takes them back, and the Plays pill
 * goes with the game's only pitch. The game's whole stream, read when it is
 * final, is `all-plays.e2e.ts`.
 */

/**
 * Whether a flag is about what comes and goes with the game's only pitch:
 * the strip of pills, and the Plays section as it slides or fades away. The
 * card, the stream's height with the pitch's own row, and what Info reads
 * once it shows change too, as they do on any tab.
 */
function ofPillOrSection({ kind, elements, edge }: MotionFlag): boolean {
  const pills = /^(glass-tab.*|pill-band.*|Videos|Plays|Box score|Info)$/
  return (
    elements.some(name => pills.test(name)) ||
    (elements.includes('plays-stream') &&
      (kind === 'pop-out' || edge === 'left' || edge === 'right'))
  )
}

/** How close to its end the page counts as at it. */
const AT_END = 2

/** Whether the page stands at its end, with no room kept under the stream. */
async function atEnd(app: PlaysApp): Promise<boolean> {
  const at = await pagePosition(app)
  return at.y >= at.end - AT_END && at.spacer <= 1
}

/** The pitch rows of the line, how many. */
async function pitchCount(app: PlaysApp, atBatIndex: number): Promise<number> {
  return (await app.pitchRows(atBatIndex)).length
}

/** The line's words, or '' while it is not drawn. */
async function lineText(app: PlaysApp, atBatIndex: number): Promise<string> {
  return await app.web.page.evaluate((index: number) => {
    // No `?.` in the page: it has no sucrase helpers.
    const node = document.querySelector(`[data-testid="plays-line-${index}"]`)
    return node == null ? '' : String(node.textContent)
  }, atBatIndex)
}

/** The line's result pill, or null while it has none (an at-bat in progress). */
async function pillOf(
  app: PlaysApp,
  atBatIndex: number
): Promise<string | null> {
  return await app.web.page.evaluate((index: number) => {
    const pill = document.querySelector(
      `[data-testid="plays-line-${index}"] [data-testid="plays-outcome"]`
    )
    return pill == null ? null : String(pill.textContent)
  }, atBatIndex)
}

/**
 * The scorer's screen as its labels read: every labelled element, the
 * game's summary ("… · 1 balls 0 strikes 0 outs · Pitches 7 …") and the
 * controls among them, in order. An Undo always changes it.
 */
async function scorerLabels(app: PlaysApp): Promise<string> {
  return await app.web.page.evaluate(() =>
    Array.from(document.querySelectorAll('[aria-label]'))
      .map(node => String(node.getAttribute('aria-label')))
      .join('|')
  )
}

/** The scorer's Score Game screen, its pitch controls drawn. */
async function openScoring(app: PlaysApp, gameId: string): Promise<void> {
  await app.go(`/games/${gameId}/score`)
  await app.until(
    'the pitch controls',
    async () =>
      (await app.web.page.evaluate(
        () => document.querySelector('[aria-label="Ball"]') != null
      ))
        ? true
        : undefined,
    90000
  )
}

/** The run's log, each line stamped with the seconds since it began. */
function runLog(path: string, scenario: string): (line: string) => void {
  const started = Date.now()
  writeFileSync(
    path,
    `$ npm run e2e -- run e2e/tests/scoring/plays/live-follow.e2e.ts --scenario ${scenario} --surface web-chromium\n`
  )
  return line => {
    appendFileSync(
      path,
      `${((Date.now() - started) / 1000).toFixed(1).padStart(6)}s  ${line}\n`
    )
  }
}

export default defineHarness({
  id: 'scoring/plays/live-follow',
  title:
    "A game's Plays tab follows the scorer live at its end, holds still once scrolled up, and drops its pill with the only pitch",
  kind: 'e2e',
  covers: [
    'src/app/plays/**',
    'src/app/scoring/tailFollow.ts',
    'src/app/screens/gameTabs.ts',
    'src/app/screens/GameScreen.tsx',
    'src/app/components/pinnedHead.ts',
    'src/app/components/usePinnedHead*.ts',
    'src/app/components/GlassTabs.tsx',
    'src/app/components/stripPlaces.ts',
    'src/app/components/TabPages.tsx',
    'src/server/dev/fixtures/playsGame.ts'
  ],
  stack: 'isolated',
  fixtures: ['plays-game'],
  exclusive: false,
  surfaces: {
    // The scorer's browser draws the scoring screen's 3D field.
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['gpu'] }
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 8,
  guards: [],
  faults: ['socket-drop', 'api-500', 'hidden-element', 'blank-screen'],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'follows-scorer': async ctx => {
      const world = await ctx.fixture('plays-game')
      const games = gamesOf(world)
      const note = runLog(
        ctx.artifact('plays-live-follow.log'),
        'follows-scorer'
      )
      const scorer = await openPlaysApp(ctx, 'scorer', PHONE)
      await openScoring(scorer, games.inProgress)
      note('scorer: Score Game open on the game in progress')
      const viewer = await openPlaysApp(ctx, 'member', PHONE)
      await openGame(viewer, games.inProgress)
      await openPlays(viewer)
      // maestro-d's recording of the viewer's page, the whole follow.
      await recordScreen(
        viewer.m,
        ctx.runDir,
        'plays-live-follow',
        async () => {
          const muncy = await viewer.until(
            'the at-bat in progress',
            async () => {
              const at = await pagePosition(viewer)
              return at.lastLine ?? undefined
            }
          )
          await viewer.until('the page at its end', async () =>
            (await atEnd(viewer)) ? true : undefined
          )
          await ctx.checkpoint(
            'live-open',
            {
              expect: [{ text: 'batting, ' }],
              readBack: async () => {
                expect(await pitchCount(viewer, muncy)).equals(1)
                // In progress: no result pill, and its pitch keeps its count.
                expect(await pillOf(viewer, muncy)).equals(null)
                for (const row of await viewer.pitchRows(muncy))
                  expect(row).match(/\d-\d/)
                expect(await latestShown(viewer)).equals(false)
                expect(await atEnd(viewer)).equals(true)
              }
            },
            viewer.m
          )
          note(
            `viewer: Plays open at its end, line ${muncy} in progress with 1 pitch, no button`
          )
          // The screen each later check is judged against.
          const opened = await viewer.screenshot('live-open.png')

          /**
           * A scorer's tap, then the viewer's line until it has `pitches`. The
           * time from the tap landing on the scorer's page to the viewer's row
           * is logged as a measurement, never held to a limit: performance is
           * judged against a base run on the same hardware.
           */
          const pitchAndSee = async (
            control: string,
            line: number,
            pitches: number
          ): Promise<{ lag: number; waited: number }> => {
            const called = Date.now()
            const tapped = await tapControlAt(scorer, control)
            await viewer.until(
              `pitch ${pitches} on the viewer's line`,
              async () =>
                (await pitchCount(viewer, line)) >= pitches ? true : undefined
            )
            return { lag: Date.now() - tapped, waited: tapped - called }
          }
          for (const [control, pitches] of [
            ['Ball', 2],
            ['Called Strike', 3]
          ] as const) {
            const { lag, waited } = await pitchAndSee(control, muncy, pitches)
            await viewer.until('the page at its end', async () =>
              (await atEnd(viewer)) ? true : undefined
            )
            note(
              `scorer: ${control} (the tap landed ${waited} ms after the call); viewer: pitch ${pitches} in ${lag} ms from the tap, at the end`
            )
          }

          await scoreHit(scorer, 'Single')
          const next = await viewer.until('the next batter', async () => {
            const at = await pagePosition(viewer)
            return at.lastLine != null && at.lastLine !== muncy
              ? at.lastLine
              : undefined
          })
          await viewer.until('the page at its end', async () =>
            (await atEnd(viewer)) ? true : undefined
          )
          const settled = await pagePosition(viewer)
          await ctx.checkpoint(
            'live-single',
            {
              expect: [{ text: 'singles' }],
              readBack: async () => {
                // Stored, Muncy's line is shut; the next batter's is last, at
                // the bottom margin, with no room left under it.
                expect(await pitchCount(viewer, muncy)).equals(0)
                expect(await pillOf(viewer, muncy)).match(/^single$/i)
                expect(settled.lastLine).equals(next)
                expect(settled.spacer).lessThanOrEqual(1)
                expect(settled.y).greaterThanOrEqual(settled.end - AT_END)
                expect(settled.lastLineBottom!).lessThanOrEqual(PHONE.height)
                expect(await latestShown(viewer)).equals(false)
              }
            },
            viewer.m
          )
          await ctx.checkpoint(
            'live-single-followed',
            {
              compare: 'ai',
              reference: opened,
              prompt:
                "The reference is the same page a few pitches earlier. Compared with it, the page has followed the game down: the at-bat that was in progress at the bottom of the reference is now a finished line saying the batter singles, and a new batter's at-bat is now the last line, at the bottom of the screen with no empty space below it. Neither screen shows a 'Latest play' button."
            },
            viewer.m
          )
          note(
            `scorer: single to center; viewer: line ${muncy} shut, line ${next} last, at the end, spacer ${settled.spacer}`
          )

          // Up two screens (or to the top): the page stops following and the
          // button fades in.
          for (let turn = 0; turn < 20; turn++) {
            const at = await pagePosition(viewer)
            if (at.end - at.y >= 2 * at.viewport || at.y <= 0) break
            await wheel(viewer, 'up', 1)
          }
          const up = await pagePosition(viewer)
          // Two screens, or the top: a game in its 2nd inning is not that long.
          expect(
            up.y <= 0 || up.end - up.y >= 2 * up.viewport - AT_END,
            `scrolled up to ${up.y} of ${up.end}`
          ).equals(true)
          expect(up.end - up.y).greaterThan(up.viewport)
          await viewer.until('the button', async () =>
            (await latestShown(viewer)) ? true : undefined
          )
          note(`viewer: scrolled up to ${up.y} of ${up.end}; the button shows`)
          await viewer.m.waitForAnimationToEnd()
          const scrolledUp = await viewer.screenshot('live-scrolled-up.png')
          await tapControl(scorer, 'Ball')
          await viewer.until('the pitch to the next batter', async () =>
            (await pitchCount(viewer, next)) >= 1 ? true : undefined
          )
          // The open line grew below the viewer, who stays where they were:
          // once the page has grown and stopped moving, it is read.
          await viewer.until('the page grown', async () =>
            (await pagePosition(viewer)).end > up.end ? true : undefined
          )
          await viewer.m.waitForAnimationToEnd()
          const held = await pagePosition(viewer)
          expect(Math.abs(held.y - up.y)).lessThanOrEqual(1)
          expect(held.end).greaterThan(up.end)
          expect(await latestShown(viewer)).equals(true)
          await ctx.checkpoint(
            'held-while-up',
            {
              compare: 'ai',
              reference: scrolledUp,
              prompt:
                "The reference is the same page just before the scorer recorded a pitch further down. The same plays are on screen in the same places in both: this page did not scroll. Both show a round 'Latest play' button with a downward chevron near the bottom of the screen."
            },
            viewer.m
          )
          note(
            `scorer: Ball; viewer: still at ${held.y}, the end now ${held.end}`
          )

          // The button takes the viewer back down, and the page follows again.
          await viewer.m.tapOn({ css: '[data-testid="plays-latest"]' })
          await viewer.until('the page at its end', async () =>
            (await atEnd(viewer)) ? true : undefined
          )
          await viewer.until('the button gone', async () =>
            (await latestShown(viewer)) ? undefined : true
          )
          await ctx.checkpoint(
            'back-at-end',
            {
              compare: 'ai',
              reference: scrolledUp,
              prompt:
                "The reference is the same page scrolled up, with a 'Latest play' button. This screen is at the end of the page instead: its last line is the at-bat in progress, with its pitches listed under it, at the bottom of the screen, and no 'Latest play' button is shown."
            },
            viewer.m
          )
          note('viewer: tapped the button; at the end, the button faded')
          const ballsBefore = (await viewer.pitchRows(next)).length
          const { lag } = await pitchAndSee('Ball', next, ballsBefore + 1)
          await viewer.until('the page at its end', async () =>
            (await atEnd(viewer)) ? true : undefined
          )
          note(`scorer: Ball; viewer: followed it to the end, in ${lag} ms`)

          // Up, then back to the end by hand: following again.
          await wheel(viewer, 'up', 3)
          await viewer.until('the button', async () =>
            (await latestShown(viewer)) ? true : undefined
          )
          for (let turn = 0; turn < 12 && !(await atEnd(viewer)); turn++)
            await wheel(viewer, 'down', 1)
          expect(await atEnd(viewer)).equals(true)
          await viewer.until('the button gone', async () =>
            (await latestShown(viewer)) ? undefined : true
          )
          note(
            'viewer: scrolled up, then back to the end by hand; the button faded'
          )

          // The single taken back and a double recorded: the same line changes.
          // Each Undo is tapped once the one before it has landed: the
          // scorer's labels changed. (Its field keeps drawing, so the
          // screen itself never settles.)
          for (
            let tap = 0;
            tap < 8 && (await undoName(scorer)) !== 'Undo Called Strike';
            tap++
          ) {
            const before = await scorerLabels(scorer)
            await tapControl(scorer, 'Undo*')
            await scorer.until('the Undo landed', async () =>
              (await scorerLabels(scorer)) !== before ? true : undefined
            )
          }
          expect(await undoName(scorer)).equals('Undo Called Strike')
          // The single no longer stands: one line, the at-bat in progress.
          const reopened = await viewer.until(
            'the single gone from the reopened at-bat',
            async () => {
              const texts = await viewer.web.page.evaluate(
                (index: number) =>
                  Array.from(
                    document.querySelectorAll(
                      `[data-testid="plays-line-${index}"]`
                    )
                  ).map(node => String(node.textContent)),
                muncy
              )
              return texts.length === 1 && !texts[0].includes('singles')
                ? texts[0]
                : undefined
            }
          )
          expect(reopened).includes('batting')
          note(
            `scorer: undid the single; viewer: one line ${muncy}, in progress`
          )
          await scoreHit(scorer, 'Double')
          const doubled = await viewer.until(
            'the double on the same line',
            async () => {
              const line = await lineText(viewer, muncy)
              return line.includes('double') ? line : undefined
            }
          )
          await ctx.checkpoint(
            'live-double',
            {
              expect: [{ text: 'double' }],
              readBack: async () => {
                expect(doubled).not.includes('singles')
                expect(await pillOf(viewer, muncy)).match(/^double$/i)
              }
            },
            viewer.m
          )
          await ctx.checkpoint(
            'live-double-reads',
            {
              compare: 'ai',
              prompt:
                'The plays list shows a line saying the batter doubles, and no line on screen says that same batter singles.'
            },
            viewer.m
          )
          note(
            `scorer: undid the single, recorded a double; viewer: line ${muncy} reads the double`
          )
          // The recording ends on the settled page.
          await viewer.m.waitForAnimationToEnd()
        }
      )
      note('recorded plays-live-follow.mp4')
    },

    'undo-hides-pill': async ctx => {
      const world = await ctx.fixture('plays-game')
      const games = gamesOf(world)
      const note = runLog(
        ctx.artifact('plays-pill-undo.log'),
        'undo-hides-pill'
      )
      const scorer = await openPlaysApp(ctx, 'scorer', PHONE)
      await openScoring(scorer, games.onePitch)
      const viewer = await openPlaysApp(ctx, 'member', PHONE)
      const still = await openPlaysApp(ctx, 'member', PHONE, {
        reducedMotion: true
      })
      for (const app of [viewer, still]) {
        await openGame(app, games.onePitch)
        await openPlays(app)
      }
      /** A scorer's tap, and how both viewers' pages draw the pill and its section. */
      const recorded = async (
        name: string,
        what: string,
        control: string,
        shown: boolean
      ): Promise<void> => {
        await recordScreen(viewer.m, ctx.runDir, name, async () => {
          const reports = await checkChange(
            ctx,
            what,
            [
              { app: viewer, reduced: false },
              { app: still, reduced: true }
            ],
            async () => {
              await tapControl(scorer, control)
            },
            async app => {
              await app.until(what, async () =>
                (await app.pills()).includes('Plays') === shown
                  ? true
                  : undefined
              )
            },
            { strict: false, painted: true }
          )
          expect(
            reports
              .flatMap(snapsIn)
              .filter(ofPillOrSection)
              // The pitch puts Live on the card too, whose height moves the
              // whole head at once.
              .filter(
                ({ elements }) =>
                  !shown || !elements.some(name => name.startsWith('pill-band'))
              )
              .map(({ detail }) => detail)
          ).deep.equals([])
        })
      }
      note(
        `viewer on the onePitch game: pills ${(await viewer.pills()).join(', ')}; tab ${await viewer.selected()}`
      )
      const withPill = await viewer.screenshot('pill-before-undo.png')
      await recorded('plays-pill-leaves', 'the pill gone', 'Undo*', false)
      await ctx.checkpoint(
        'pill-gone',
        {
          expect: [{ text: 'Info' }],
          readBack: async () => {
            expect(await viewer.pills()).not.includes('Plays')
            await viewer.until('Info', async () =>
              (await viewer.selected()) === 'Info' ? true : undefined
            )
            expect(await viewer.testIds(/^plays-/)).deep.equals([])
            await viewer.until('the address', async () =>
              (await viewer.address()).endsWith('?tab=info') ? true : undefined
            )
          }
        },
        viewer.m
      )
      await ctx.checkpoint(
        'pill-gone-reads',
        {
          compare: 'ai',
          reference: withPill,
          prompt:
            'The reference is the same game page showing its Plays pill selected, with one at-bat line. On this screen the Plays pill is gone from the row of section pills, the Info pill is selected instead, and no at-bat lines are shown.'
        },
        viewer.m
      )
      note(
        `scorer: Undo (the only pitch); viewer: pills ${(await viewer.pills()).join(', ')}; tab ${await viewer.selected()}; address ${(await viewer.address()).replace(games.onePitch, '<onePitch>')}`
      )
      await recorded('plays-pill-arrives', 'the pill back', 'Ball', true)
      // Nobody chose a section here: the page turns to a pitched game's own.
      expect(await viewer.selected()).equals('Box score')
      note(
        `scorer: Ball; viewer: pills ${(await viewer.pills()).join(', ')}; tab ${await viewer.selected()}`
      )
    }
  }
})
