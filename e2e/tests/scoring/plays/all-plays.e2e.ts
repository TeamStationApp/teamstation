import { appendFileSync, writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import { overlayScrollbars } from '../../../rigs/motionSession'
import {
  eventsReads,
  gamesOf,
  openGame,
  openPlays,
  openPlaysApp,
  PHONE,
  type PlaysApp,
  WIDE
} from '../../../rigs/plays/playsApp'

/**
 * A game's Plays tab, the whole game as a stream: its pill right after
 * Videos from the first recorded pitch, its at-bats oldest first under the
 * pinned pills, a summary closing each half, each line opening into its
 * pitches. A member reads it; a non-member and a guest are asked to become
 * members, and the page never asks for the plays. Following a game in
 * progress, with a scorer at work, is `live-follow.e2e.ts`.
 */

const MEMBERS_ONLY =
  "You need to be a member of one of these teams to see this game's Plays."
const SIGN_IN_FIRST = 'Log in or create an account first to request membership.'

/**
 * Left out of every golden, wherever they are drawn: the game hero, whose
 * date and time are the world's seeding day, and every emblem (the batters',
 * the teams' and the viewer's), each tinted by an id the world makes afresh
 * each run. The plays' words, the pills and the messages stay pinned.
 */
const MASKS = [
  { css: '[data-testid="event-hero"]', every: true },
  { css: '[data-testid="emblem"]', every: true }
]

/**
 * Also left out where the stream scrolls under them: the glass header and
 * tab bar, through which the rows' avatars, coloured anew each run, show
 * blurred.
 */
// Measured with these masks on Chrome 158 mesh, 2026-12-27, 3 compares each: worst 44% of the threshold (expanded-line), all in the pill band under the header, left unmasked.
const UNDER_GLASS = [
  ...MASKS,
  { css: '[data-testid="app-header"]' },
  { css: '[data-testid="tab-bar-platter"]' }
]

/** The lines of the stream, by their at-bat index, in page order. */
async function lineIndexes(app: PlaysApp): Promise<number[]> {
  return (await app.testIds(/^plays-line-\d+$/)).map(id =>
    Number(id.slice('plays-line-'.length))
  )
}

/**
 * The index of the first line whose result pill reads `outcome`, in any
 * case: the play's own name for its result (`Home run`) or its type's
 * (`Home Run`).
 */
async function lineOfOutcome(app: PlaysApp, outcome: string): Promise<number> {
  const index = await app.web.web.evaluate((wanted: string) => {
    const line = Array.from(
      document.querySelectorAll('[data-testid^="plays-line-"]')
    ).find(node => {
      const pill = node.querySelector('[data-testid="plays-outcome"]')
      return (
        pill != null &&
        String(pill.textContent).toLowerCase() === wanted.toLowerCase()
      )
    })
    return line == null
      ? null
      : Number(String(line.getAttribute('data-testid')).slice(11))
  }, outcome)
  if (index == null) throw new Error(`no line's pill reads "${outcome}"`)
  return index
}

/** What each at-bat line shows, in page order. */
interface LineParts {
  index: number
  /** The line's half, by its key: `top-1`. */
  half: string
  /** The result pill's words, or null with no pill. */
  outcome: string | null
  /** The red outs line, or null when the play adds no out. */
  outs: string | null
  /** The fielder line, or null. */
  detail: string | null
}

async function lineParts(app: PlaysApp): Promise<LineParts[]> {
  return await app.web.web.evaluate(() => {
    const words = (line: Element, id: string): string | null => {
      const node = line.querySelector(`[data-testid="${id}"]`)
      return node == null ? null : String(node.textContent)
    }
    return Array.from(document.querySelectorAll('[data-testid]'))
      .filter(node =>
        /^plays-line-\d+$/.test(String(node.getAttribute('data-testid')))
      )
      .map(line => {
        const half = line.closest('[data-testid^="plays-half-"]')
        return {
          index: Number(String(line.getAttribute('data-testid')).slice(11)),
          half:
            half == null
              ? ''
              : String(half.getAttribute('data-testid')).slice(11),
          outcome: words(line, 'plays-outcome'),
          outs: words(line, 'plays-outs'),
          detail: words(line, 'plays-detail')
        }
      })
  })
}

/**
 * The redesigned line's parts, read off the finished lines of the halves
 * `among` keeps (every half by default): a result pill on every one, the
 * outs only on the lines that add one, and no pitcher named on every line.
 */
async function finishedLines(
  app: PlaysApp,
  among: (half: string) => boolean = () => true
): Promise<LineParts[]> {
  const parts = (await lineParts(app)).filter(line => among(line.half))
  expect(parts.length).greaterThan(0)
  for (const line of parts)
    expect(line.outcome, `line ${line.index}'s result pill`).match(/\S/)
  const outs = parts.filter(line => line.outs != null)
  expect(outs.length, 'lines that add an out').greaterThan(0)
  expect(outs.length, 'lines that add an out').lessThan(parts.length)
  for (const line of outs) expect(line.outs).match(/^[123] outs?$/)
  expect(await app.text()).not.includes('Pitcher: ')
  return parts
}

/** Whether the line can be opened: it has a button. */
async function opens(app: PlaysApp, atBatIndex: number): Promise<boolean> {
  return await app.web.web.evaluate(
    (index: number) =>
      document.querySelector(
        `[data-testid="plays-line-${index}"] [role="button"]`
      ) != null,
    atBatIndex
  )
}

/** The line's half, by its key: `top-1`. */
async function halfOf(app: PlaysApp, atBatIndex: number): Promise<string> {
  return await app.web.web.evaluate((index: number) => {
    const line = document.querySelector(`[data-testid="plays-line-${index}"]`)
    const half =
      line == null ? null : line.closest('[data-testid^="plays-half-"]')
    // No `?.` in the page: it has no sucrase helpers.
    return half == null
      ? ''
      : String(half.getAttribute('data-testid')).slice(11)
  }, atBatIndex)
}

/** The stream's checks on the final game, at either width. */
async function finalStream(app: PlaysApp): Promise<void> {
  const halves = await app.testIds(/^plays-half-/)
  expect(halves[0]).equals('plays-half-top-1')
  expect(halves[1]).equals('plays-half-bottom-1')
  // Every half of a final game ends with its summary.
  expect(await app.testIds(/^plays-summary-/)).length(halves.length)
  const indexes = await lineIndexes(app)
  expect(indexes.length).greaterThan(10)
  expect(indexes).deep.equals([...indexes].sort((a, b) => a - b))
  const text = await app.text()
  expect(text).includes('Top 1st')
  expect(text).includes('Bottom 1st')
  expect(text).match(/Runs: \d+, Hits: \d+/)
  expect(await app.testIds(/^plays-scoring$/)).not.deep.equals([])
  const parts = await finishedLines(app)
  // A scored game names its fielders.
  expect(parts.some(line => line.detail != null)).equals(true)
  // One line per at-bat, each with a picture or its letters.
  const emblems = await app.web.web.evaluate(
    () =>
      document.querySelectorAll(
        '[data-testid^="plays-line-"] [data-testid="emblem"], [data-testid^="plays-line-"] img'
      ).length
  )
  expect(emblems).greaterThanOrEqual(indexes.length)
  expect(await app.testIds(/^plays-latest$/)).deep.equals([])
}

/** What a line draws in front of its result pill, as the page laid it out. */
interface LineFace {
  index: number
  /** The tile's letters, or null with a picture or with no tile. */
  letters: string | null
  /** Whether a picture has loaded in the tile's place. */
  pictured: boolean
  /** A circle filled with a colour (always true of a picture). */
  filledCircle: boolean
  /** Drawn left of the result pill, and beside it. */
  beforePill: boolean
}

async function lineFaces(app: PlaysApp): Promise<LineFace[]> {
  return await app.web.web.evaluate(() =>
    Array.from(document.querySelectorAll('[data-testid]'))
      .filter(node =>
        /^plays-line-\d+$/.test(String(node.getAttribute('data-testid')))
      )
      .map(line => {
        // The tile, or the picture drawn in its place.
        const face = line.querySelector('[data-testid="emblem"], img')
        const pill = line.querySelector('[data-testid="plays-outcome"]')
        const index = Number(String(line.getAttribute('data-testid')).slice(11))
        if (face == null || pill == null)
          return {
            index,
            letters: null,
            pictured: false,
            filledCircle: false,
            beforePill: false
          }
        const box = face.getBoundingClientRect()
        const pillBox = pill.getBoundingClientRect()
        const drawn = box.width > 0 && box.height > 0
        const picture = face instanceof HTMLImageElement
        const style = getComputedStyle(face)
        return {
          index,
          letters: picture ? null : String(face.textContent),
          pictured: picture && face.naturalWidth > 0,
          filledCircle:
            picture ||
            (drawn &&
              parseFloat(style.borderTopLeftRadius) >= box.width / 2 &&
              !/^transparent$|, 0\)$/.test(style.backgroundColor)),
          beforePill:
            drawn &&
            box.right <= pillBox.left &&
            box.top < pillBox.bottom &&
            box.bottom > pillBox.top
        }
      })
  )
}

/**
 * What the goldens cannot hold, since they mask every emblem: each at-bat
 * line starts with its batter's picture, or two letters on a coloured circle,
 * left of its result pill. And each half's summary names all four figures.
 */
async function facesAndSummaries(app: PlaysApp): Promise<void> {
  const faces = await lineFaces(app)
  expect(faces.map(face => face.index)).deep.equals(await lineIndexes(app))
  for (const face of faces) {
    const line = `line ${face.index}'s emblem`
    if (!face.pictured) expect(face.letters, line).match(/^\p{L}{2}$/u)
    expect(face.filledCircle, `${line} is a coloured circle`).equals(true)
    expect(face.beforePill, `${line} is left of its result pill`).equals(true)
  }
  const summaries = await app.web.web.evaluate(() =>
    Array.from(
      document.querySelectorAll('[data-testid^="plays-summary-"]')
    ).map(node => String(node.textContent))
  )
  expect(summaries.length).greaterThan(0)
  for (const summary of summaries)
    expect(summary).match(
      /^Runs: \d+, Hits: \d+, Errors: \d+, Left on base: \d+$/
    )
}

export default defineHarness({
  id: 'scoring/plays/all-plays',
  title:
    "A game's Plays tab streams its at-bats after Videos, opens each into its pitches, and keeps them for members",
  kind: 'e2e',
  covers: [
    'src/app/plays/**',
    'src/app/screens/gameTabs.ts',
    'src/app/screens/GameScreen.tsx',
    'src/app/components/pinnedHead.ts',
    'src/app/components/usePinnedHead*.ts',
    'src/app/components/usePinnedTabs.ts',
    'src/app/screens/MembershipAccess.tsx',
    'src/app/navigation/routes.ts',
    'src/server/dev/fixtures/playsGame.ts'
  ],
  stack: 'isolated',
  fixtures: ['plays-game'],
  exclusive: false,
  surfaces: {
    // The game's page and its Plays tab draw nothing in 3D: the scoring
    // screen, which does, is `live-follow.e2e.ts`'s.
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 6,
  guards: [],
  faults: ['api-500', 'hidden-element', 'blank-screen'],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'phone-final': async ctx => {
      const world = await ctx.fixture('plays-game')
      const games = gamesOf(world)
      const app = await openPlaysApp(ctx, 'member', PHONE)
      await openGame(app, games.final)
      await ctx.checkpoint(
        'final-pills',
        {
          expect: [{ text: 'Plays', timeout: 60000 }],
          readBack: async () => {
            // The pills hold only the game's sections: Replay is the
            // hero's button (dd7199acda).
            expect(await app.pills()).deep.equals([
              'Recap',
              'Box score',
              'Videos',
              'Plays',
              'Info'
            ])
            expect(
              await app.web.web.evaluate(() => {
                const button = document.querySelector(
                  '[data-testid="game-hero-replay"]'
                )
                return button == null ? null : button.getAttribute('aria-label')
              }),
              "the hero's Replay button"
            ).equals('Replay')
          }
        },
        app.m
      )
      await openPlays(app)
      await finalStream(app)
      expect(await app.text()).includes(world.ids.awayTeamName)
      // The hero scrolls away and the pills stay pinned under the header.
      const pinned = await app.rect('gameSection')
      const before = await app.web.web.evaluate(() => {
        const tab = document.querySelector('[role="tab"]')
        return tab == null ? null : tab.getBoundingClientRect().top
      })
      // Pictured without scrollbars: a mesh browser's take width, which
      // others overlay (overlayScrollbars).
      const homer = await overlayScrollbars(app.web, async () => {
        // Down the stream to its last half.
        // Centred, so the golden sees the same stretch of the stream each run.
        await app.m.scrollUntilVisible({
          element: { text: 'Top 3rd' },
          centerElement: true
        })
        await app.m.waitForAnimationToEnd()
        const after = await app.web.web.evaluate(() => {
          const tab = document.querySelector('[role="tab"]')
          return tab == null ? null : tab.getBoundingClientRect().top
        })
        expect(pinned, 'the game section').not.equals(null)
        expect(before).to.be.a('number')
        expect(after).to.be.a('number')
        expect(after!).lessThan(before!)
        expect(after!).greaterThan(0)
        const hero = await app.rect('event-hero')
        expect(
          hero == null || hero.bottom <= after!,
          'the hero scrolled away'
        ).equals(true)
        await ctx.checkpoint(
          'final-stream-phone',
          { expect: [{ text: 'Top 3rd' }], golden: { mask: UNDER_GLASS } },
          app.m
        )
        await ctx.checkpoint(
          'final-stream-reads',
          {
            readBack: async () => {
              await facesAndSummaries(app)
            }
          },
          app.m
        )
        await app.screenshot('plays-final-phone.png')

        // The first home run opens into its pitches, clocked by the radar.
        const homer = await lineOfOutcome(app, 'Home Run')
        await app.tapLine(homer)
        const rows = await app.until('the home run’s pitches', async () => {
          const found = await app.pitchRows(homer)
          return found.length > 0 ? found : undefined
        })
        await ctx.checkpoint(
          'expanded-line',
          {
            readBack: async () => {
              expect(rows[0]).match(/^1/)
              for (const row of rows) expect(row).match(/\d+ mph/)
              // The count on every pitch but the last: the at-bat is over.
              for (const row of rows.slice(0, -1)) expect(row).match(/\d-\d/)
              expect(rows.at(-1)).not.match(/\d-\d/)
              expect(rows.at(-1)).match(/Exit velocity \d+ mph/)
            },
            golden: { mask: UNDER_GLASS }
          },
          app.m
        )
        return homer
      })
      await app.screenshot('plays-expanded-phone.png')
      await app.tapLine(homer)
      await app.until('the line closed', async () =>
        (await app.pitchRows(homer)).length === 0 ? true : undefined
      )
      expect(await app.testIds(/^plays-latest$/)).deep.equals([])
    },

    'wide-final': async ctx => {
      const world = await ctx.fixture('plays-game')
      const games = gamesOf(world)
      const app = await openPlaysApp(ctx, 'member', WIDE)
      await openGame(app, games.final)
      await openPlays(app)
      await finalStream(app)
      const column = await app.rect('plays-stream')
      // The game's pane, beside the app's sidebar.
      const pane = await app.rect('gameSection')
      // Pictured without scrollbars: a mesh browser's take width, which
      // others overlay (overlayScrollbars).
      await overlayScrollbars(app.web, async () => {
        await ctx.checkpoint(
          'wide-column',
          {
            expect: [{ text: 'Top 1st' }],
            readBack: async () => {
              expect(column).not.equals(null)
              expect(pane).not.equals(null)
              // One column at reading width, centred in the pane: never the
              // pane's whole width, and no side panel beside it.
              expect(column!.width).lessThan(pane!.width * 0.85)
              const left = column!.left - pane!.left
              const right = pane!.right - column!.right
              expect(Math.abs(left - right)).lessThan(40)
            },
            golden: { mask: MASKS }
          },
          app.m
        )
      })
      await app.screenshot('plays-final-wide.png')
    },

    imported: async ctx => {
      const world = await ctx.fixture('plays-game')
      const games = gamesOf(world)
      const app = await openPlaysApp(ctx, 'member', PHONE)
      await openGame(app, games.mixed)
      expect(await app.pills()).includes('Plays')
      await openPlays(app)
      const indexes = await lineIndexes(app)
      const first = indexes[0]
      expect(await halfOf(app, first)).equals('top-1')
      expect(await opens(app, first)).equals(false)
      // The imported 1st and 2nd: each line has its result pill, and the
      // plays keep their outs, so the lines that add one say so.
      await finishedLines(app, half => /-[12]$/.test(half))
      // A tap on a line with no pitches opens nothing.
      await app.m.tapOn({ css: `[data-testid="plays-line-${first}"]` })
      await app.m.waitForAnimationToEnd()
      expect(await app.pitchRows(first)).deep.equals([])
      await ctx.checkpoint(
        'no-detail-line',
        { expect: [{ text: 'Top 1st' }] },
        app.m
      )
      let third: number | undefined
      for (const index of indexes)
        if ((await halfOf(app, index)).endsWith('-3')) {
          third = index
          break
        }
      expect(third, 'a line of the 3rd').not.equals(undefined)
      expect(await opens(app, third!)).equals(true)
      // The picture: the last imported line, tapped and still shut, right
      // above the 3rd's scored lines, which open.
      const lastImported = indexes[indexes.indexOf(third!) - 1]
      expect(await opens(app, lastImported)).equals(false)
      // Pictured without scrollbars: a mesh browser's take width, which
      // others overlay (overlayScrollbars).
      await overlayScrollbars(app.web, async () => {
        await app.m.scrollUntilVisible({
          element: { css: `[data-testid="plays-line-${third!}"]` },
          centerElement: true
        })
        await app.m.waitForAnimationToEnd()
        await app.m.tapOn({ css: `[data-testid="plays-line-${lastImported}"]` })
        await app.m.waitForAnimationToEnd()
        expect(await app.pitchRows(lastImported)).deep.equals([])
        for (const index of [lastImported, third!]) {
          const box = await app.rect(`plays-line-${index}`)
          expect(box, `line ${index} drawn`).not.equals(null)
          expect(box!.top, `line ${index} on screen`).greaterThan(0)
          expect(box!.bottom, `line ${index} on screen`).lessThan(PHONE.height)
        }
        await ctx.checkpoint(
          'imported-beside-scored',
          { expect: [{ text: 'Top 3rd' }], golden: { mask: UNDER_GLASS } },
          app.m
        )
      })
      await app.screenshot('plays-imported-phone.png')
      await app.tapLine(third!)
      await app.until('the 3rd inning line’s pitches', async () =>
        (await app.pitchRows(third!)).length > 0 ? true : undefined
      )

      // A game stored wholly as imported plays keeps the pill (the server
      // records each play's ball in play), and none of its lines opens.
      await openGame(app, games.imported)
      expect(await app.pills()).includes('Plays')
      await openPlays(app)
      const whole = await lineIndexes(app)
      expect(whole.length).greaterThan(0)
      for (const index of whole) expect(await opens(app, index)).equals(false)
      await app.m.tapOn({ css: `[data-testid="plays-line-${whole[0]}"]` })
      await app.m.waitForAnimationToEnd()
      expect(await app.pitchRows(whole[0])).deep.equals([])
    },

    'members-only': async ctx => {
      const world = await ctx.fixture('plays-game')
      const games = gamesOf(world)
      const app = await openPlaysApp(ctx, 'outsider', PHONE)
      await openGame(app, games.final)
      expect(await app.pills()).includes('Plays')
      await openPlays(app)
      // Pictured without scrollbars: a mesh browser's take width, which
      // others overlay (overlayScrollbars).
      await overlayScrollbars(app.web, async () => {
        await ctx.checkpoint(
          'members-only',
          {
            expect: [{ text: MEMBERS_ONLY }, { text: 'Request membership' }],
            readBack: async () => {
              expect(await eventsReads(app, games.final)).deep.equals([])
              // The page did ask the API, for the game itself: the timings see it.
              expect(await app.requests()).includes(
                `/api/v1/games/${games.final}`
              )
            },
            golden: { mask: MASKS }
          },
          app.m
        )
      })
      await app.screenshot('plays-members-only-phone.png')
    },

    'signed-out': async ctx => {
      const world = await ctx.fixture('plays-game')
      const games = gamesOf(world)
      const app = await openPlaysApp(ctx, null, PHONE)
      const log = ctx.artifact('plays-signed-out.log')
      writeFileSync(
        log,
        `$ npm run e2e -- run e2e/tests/scoring/plays/all-plays.e2e.ts --scenario signed-out --surface web-chromium\n`
      )
      await openGame(app, games.final)
      await openPlays(app)
      // Pictured without scrollbars: a mesh browser's take width, which
      // others overlay (overlayScrollbars).
      await overlayScrollbars(app.web, async () => {
        await ctx.checkpoint(
          'signed-out',
          {
            expect: [{ text: SIGN_IN_FIRST }, { text: 'Log in / Sign up' }],
            readBack: async () => {
              expect(await eventsReads(app, games.final)).deep.equals([])
              // The page did ask the API, for the game itself: the timings see it.
              expect(await app.requests()).includes(
                `/api/v1/games/${games.final}`
              )
            },
            golden: { mask: MASKS }
          },
          app.m
        )
      })
      appendFileSync(
        log,
        [
          `checkpoint signed-out: "${MEMBERS_ONLY}" / "${SIGN_IN_FIRST}" / Log in / Sign up`,
          `selected pill: ${await app.selected()}`,
          'requests:',
          ...(await app.requests()).map(path => `  ${path}`),
          `events reads: ${(await eventsReads(app, games.final)).length}`,
          ''
        ].join('\n')
      )
      await app.screenshot('plays-signed-out-phone.png')
    },

    'tab-address': async ctx => {
      const world = await ctx.fixture('plays-game')
      const games = gamesOf(world)
      const app = await openPlaysApp(ctx, 'member', PHONE)
      const log = ctx.artifact('plays-tab-address.log')
      writeFileSync(
        log,
        `$ npm run e2e -- run e2e/tests/scoring/plays/all-plays.e2e.ts --scenario tab-address --surface web-chromium\n`
      )
      await openGame(app, games.final, '?tab=plays')
      await app.until('the stream', async () =>
        (await app.testIds(/^plays-stream$/)).length > 0 ? true : undefined
      )
      expect(await app.selected()).equals('Plays')
      appendFileSync(
        log,
        `opened /games/<final>?tab=plays: tab ${await app.selected()}, address ${(await app.address()).replace(games.final, '<final>')}\n`
      )
      await app.screenshot('plays-tab-address-phone.png')

      // Nobody has pitched: no Plays pill, so the game's default, Info
      // (it has not ended), and the address follows.
      await openGame(app, games.unplayed, '?tab=plays')
      await app.until('Info', async () =>
        (await app.selected()) === 'Info' ? true : undefined
      )
      await ctx.checkpoint(
        'no-plays-pill',
        {
          expect: [{ text: 'Info' }],
          readBack: async () => {
            expect(await app.pills()).not.includes('Plays')
            expect(await app.testIds(/^plays-/)).deep.equals([])
            await app.until('the address', async () =>
              (await app.address()).endsWith('?tab=info') ? true : undefined
            )
          }
        },
        app.m
      )
      // Info's own content is the unplayed game's date and place, which no
      // golden can pin: the judge reads the pills.
      await ctx.checkpoint(
        'no-plays-pill-reads',
        {
          compare: 'ai',
          prompt:
            "The game's section pills are shown and none of them reads Plays; the Info pill is the selected one and the game's information, not a list of plays, is below the pills."
        },
        app.m
      )
      appendFileSync(
        log,
        `opened /games/<unplayed>?tab=plays: pills ${(await app.pills()).join(', ')}; tab ${await app.selected()}, address ${(await app.address()).replace(games.unplayed, '<unplayed>')}\n`
      )
    }
  }
})
