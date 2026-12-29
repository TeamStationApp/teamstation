// The functions the page runs are transpiled by sucrase, which turns ?. and
// ?? into helpers the page does not have: they use neither.

import { expect } from 'chai'

import type { FixtureManifest } from '../../../core/fixtures'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { clearSignInLimits, PHONE_WINDOW } from '../../../rigs/coach/coachApp'
import { signInByCookie } from '../../../rigs/cookieSignIn'
import { cutNetwork, holdSearchSockets } from '../../../rigs/networkCut'
import { withReader } from '../../../rigs/readerSession'
import {
  rest,
  sampleStep,
  slowMotion,
  startFilm
} from '../../../rigs/scoring/motionSteps'

/**
 * What Coach Game says of the game, in the runner's browser at an iPhone's
 * 402×874: held edits, a game swapped, another's lineup and a missing signal
 * each over the team's name in the header, and a failure in the error toast,
 * with nothing on the page moving for any of them. The walk is made twice,
 * in a game and a browser of its own each time: judged frame by frame, then
 * filmed.
 */

/** The lines' names; the game's page, still under this one, has a held line too. */
const LINES = ['scoringNotice', 'gameReplacedMessage', 'heldGameMessage']
const [REPORT, REREAD, HELD] = LINES.map(
  name => `[data-testid="Coach game"] [data-testid="${name}"]`
)
const OFFLINE = "Offline. Edits will send when you're back online."
const CONFLICT =
  'Someone else edited this roster. Saving may overwrite their changes. Cancel takes theirs.'
const SWAPPED =
  'Home and away were swapped. Tap to read the game again; unsaved changes are dropped.'
const FAILED = 'Unable to save the lineup. Please try again.'
const CELL = '[data-testid="Plan cell 1-3"]'

/**
 * What each frame draws of the page: its tops, the name's opacity, and where
 * the line over the name stands and how solid it is.
 */
interface Drawn {
  pill: number | null
  editor: number | null
  save: number | null
  name: number | null
  line: { top: number; opacity: number } | null
}

/** Page script: keeps what every frame draws, each change of it once. */
const WATCH = `(() => {
  const rows = (window.__coachFrames = [])
  const top = css => {
    const node = document.querySelector(css)
    return node == null ? null : node.getBoundingClientRect().top
  }
  // A line going gives up its name at once, but not its view: the view last
  // seen by that name is followed until the page lets go of it.
  let line = null
  const lineNow = () => {
    line = document.querySelector(${JSON.stringify([REPORT, REREAD, HELD].join(', '))}) || line
    if (line == null || !line.isConnected) return null
    let opacity = 1
    for (let node = line; node != null; node = node.parentElement)
      opacity *= Number(getComputedStyle(node).opacity)
    return { top: line.getBoundingClientRect().top, opacity }
  }
  const look = () => {
    if (window.__coachFrames !== rows) return
    const name = document.querySelector('[data-testid="Coach header"] [role="heading"]')
    const row = {
      pill: top('[data-testid="Box Score pill"]'),
      editor: top('[data-testid="Roster editor top"]'),
      save: top('[aria-label="Save Rosters"]'),
      name: name == null ? null : Number(getComputedStyle(name).opacity),
      line: lineNow()
    }
    const last = rows[rows.length - 1]
    if (last == null || JSON.stringify(last) !== JSON.stringify(row)) rows.push(row)
    requestAnimationFrame(look)
  }
  look()
})()`

interface Coach {
  ctx: HarnessContext
  world: FixtureManifest
  web: WebSession
  scorekeeper: any
}

async function begin(
  ctx: HarnessContext,
  reducedMotion: boolean
): Promise<Coach> {
  const world = await ctx.fixture('coach-plan')
  await clearSignInLimits(ctx)
  const web = withReader(
    await ctx.browser(PHONE_WINDOW, reducedMotion ? { reducedMotion } : {})
  )
  web.page.setDefaultTimeout(30000)
  await signInByCookie(ctx, web.m, world.accounts.headCoach)
  const { TeamStationClient } = await import('../../../../src/common/api')
  const { signInTestAccount } =
    await import('../../../../src/test/passwordFixtures')
  const baseUrl = `${ctx.stack.origin}/api/v1`
  const scorekeeper = new TeamStationClient({
    baseUrl,
    token: await signInTestAccount(baseUrl, world.accounts.scorekeeper),
    requestDeadlineMs: 60000
  })
  return { ctx, world, web, scorekeeper }
}

/** Scores into the game through the API, as the scorekeeper's session does. */
async function score(
  { world, scorekeeper }: Coach,
  actions: (game: any) => unknown[]
): Promise<void> {
  const { ScoringSession } =
    await import('../../../../src/common/scoring/session')
  const { startingSetup, teamsOf } =
    await import('../../../../src/common/scoring/startingSetup')
  const game = await scorekeeper.game(world.ids.game)
  const [away, home, awayDefault, homeDefault] = await Promise.all([
    scorekeeper.roster(game.awayTeamId),
    scorekeeper.roster(game.homeTeamId),
    scorekeeper.defaultLineup(game.awayTeamId),
    scorekeeper.defaultLineup(game.homeTeamId)
  ])
  const session = await ScoringSession.open(
    {
      load: async (id: string) => await scorekeeper.gameEvents(id),
      save: async (id: string, change: unknown) =>
        await scorekeeper.saveGameEvents(id, change)
    },
    game.id,
    {
      gamePk: game.id,
      teams: teamsOf(game),
      setup: startingSetup(
        game,
        away,
        home,
        { away: awayDefault.lineup, home: homeDefault.lineup },
        false
      ),
      fenceDistanceFt: game.fenceDistanceFt
    },
    { requireCurrentSetup: true }
  )
  for (const action of actions(session.state))
    expect(
      session.apply(action as never).problems,
      JSON.stringify(action)
    ).deep.equals([])
  await session.flush()
  expect(session.problem).equals(null)
}

/** The scorekeeper moves his leadoff batter to the end, and saves. */
async function theirLineup(coach: Coach): Promise<void> {
  await score(coach, game => {
    const order = [...game.liveData.boxscore.teams.home.battingOrder]
    order.push(order.shift())
    return [{ type: 'lineup', kind: 'battingOrder', side: 'home', order }]
  })
}

async function tap({ web }: Coach, css: string): Promise<void> {
  await web.m.tapOn({ css, timeout: 20000 })
}

const labelled = (label: string): string =>
  `[aria-label="${label}"]:not([aria-hidden="true"] *)`

async function savable({ web }: Coach, on: boolean): Promise<void> {
  await web.page.waitForFunction(
    (wanted: boolean) => {
      const save = document.querySelector('[aria-label="Save Rosters"]')
      return (
        save != null &&
        (save.getAttribute('aria-disabled') !== 'true') === wanted
      )
    },
    { timeout: 30000 },
    on
  )
}

/** Takes a batter out of his lineup: a change staged. */
async function stage(coach: Coach): Promise<void> {
  await tap(coach, '[role="tab"][aria-label="Lineup"]')
  await tap(coach, labelled('Remove Canha'))
  await savable(coach, true)
}

/**
 * The line `css` holds the whole of `words`, stands over the team's name and
 * over nothing else of the page, and leaves Back to be pressed.
 */
async function lineStands(
  { web }: Coach,
  css: string,
  words: string
): Promise<void> {
  await rest()
  const at = await web.page.evaluate(
    (line: string, spoken: string) => {
      const box = (node: Element): number[] => {
        const r = node.getBoundingClientRect()
        return [r.left, r.top, r.right, r.bottom]
      }
      const back = document.querySelector(
        '[data-testid="Coach game"] [aria-label="Back"]'
      )!
      const [left, top, right, bottom] = box(back)
      const pressed = document.elementFromPoint(
        (left + right) / 2,
        (top + bottom) / 2
      )
      const said = [...document.querySelectorAll(`${line} [aria-label]`)].map(
        node => String(node.getAttribute('aria-label'))
      )
      return {
        said: said.some(each => each.startsWith(spoken)),
        line: box(document.querySelector(line)!),
        name: box(
          document.querySelector(
            '[data-testid="Coach header"] [role="heading"]'
          )!
        ),
        pill: box(document.querySelector('[data-testid="Box Score pill"]')!),
        backRight: right,
        backPressed: pressed !== null && back.contains(pressed)
      }
    },
    css,
    words
  )
  expect(at.said, words).equals(true)
  expect(at.line[0], 'clear of Back').at.least(at.backRight)
  expect(at.line[0]).at.most(at.name[0] + 0.5)
  expect(at.line[1]).at.most(at.name[1])
  expect(at.line[2]).at.least(at.name[2] - 0.5)
  expect(at.line[3]).at.least(at.name[3])
  expect(at.line[3], 'clear of the Box Score pill').at.most(at.pill[1])
  expect(at.backPressed, 'Back can be pressed').equals(true)
}

async function toastShown({ web }: Coach, shown: boolean): Promise<void> {
  await web.page.waitForFunction(
    (words: string, wanted: boolean) =>
      [
        ...document.querySelectorAll(
          '[data-testid="notice-toast"]:not([aria-hidden="true"])'
        )
      ].some(node => node.textContent === words) === wanted,
    { timeout: 40000 },
    FAILED,
    shown
  )
}

/** One change of the walk: judged, or filmed. */
type Step = (label: string, act: () => Promise<void>) => Promise<void>

async function walk(
  coach: Coach,
  reducedMotion: boolean,
  opening: () => Promise<void>,
  step: Step
): Promise<void> {
  const { ctx, web, world } = coach
  const { m, page } = web
  const drawn = async (): Promise<Drawn[]> =>
    (await page.evaluate(() => (window as any).__coachFrames)) as Drawn[]
  /**
   * One change, in no frame of which the page moves; `editorChanges` for one
   * that draws a new editor, which ends where the old one stood. A line that
   * `comes` or `goes` in it does so over frames of its own: sliding, or with
   * Reduce Motion fading where it stands. The page has it in the first frame
   * or the last and not in the other, so finding no line at all fails.
   */
  const still = async (
    label: string,
    act: () => Promise<void>,
    {
      line: moves,
      editorChanges = false
    }: { line?: 'comes' | 'goes'; editorChanges?: boolean }
  ): Promise<void> => {
    await rest()
    await page.evaluate(WATCH)
    await step(label, act)
    await rest()
    const all = await drawn()
    const frames = editorChanges ? [all[0], all[all.length - 1]] : all
    for (const part of ['pill', 'editor', 'save'] as const)
      for (const frame of frames) {
        expect(frame[part], `${label}: ${part}`).not.equals(null)
        expect(frame[part]!, `${label}: ${part}`).closeTo(all[0][part]!, 0.5)
      }
    if (moves != null) {
      const [out, there] =
        moves === 'comes'
          ? [all[0], all[all.length - 1]]
          : [all[all.length - 1], all[0]]
      expect(out.line, `${label}: without its line`).equals(null)
      expect(there.line, `${label}: with its line`).not.equals(null)
      expect(there.line!.opacity, `${label}: the line, solid`).equals(1)
      const line = all.flatMap(frame =>
        frame.line == null ? [] : [frame.line]
      )
      const tops = new Set(line.map(({ top }) => top)).size
      const shades = new Set(line.map(({ opacity }) => opacity)).size
      if (reducedMotion) expect(tops, `${label}: the line stands`).equals(1)
      expect(
        reducedMotion ? shades : tops,
        `${label}: the line’s own frames`
      ).greaterThan(3)
    }
    // The team's name stays through all of it.
    for (const frame of all) expect(frame.name, `${label}: name`).equals(1)
  }

  await m.openLink({ link: `${ctx.stack.origin}/games/${world.ids.game}` })
  await page.waitForSelector(labelled('Coach'), { timeout: 60000 })
  await rest()
  await opening()
  await page.evaluate(WATCH)
  await tap(coach, labelled('Coach'))
  await page.waitForSelector(labelled('Save Rosters'), { timeout: 60000 })
  await rest(1500)
  const name = (await drawn()).flatMap(frame =>
    frame.name == null ? [] : [frame.name]
  )
  expect(name.at(-1), 'the team’s name').equals(1)
  const between = name.filter(each => each > 0 && each < 1)
  if (reducedMotion) expect(between, 'at once').deep.equals([])
  else expect(between.length, 'fades in').greaterThan(1)
  await holdSearchSockets(m)
  // Another's lineup redraws the box score and the batting order, as it should:
  // the lines are judged over a tab that shows neither.
  await tap(coach, '[role="tab"][aria-label="Roster"]')

  // No signal. Only a request of the app's own says it is offline, or back,
  // and a Coach Game nobody touches makes none: another's save has it read.
  // Its requests are refused and no more: a browser emulating offline goes
  // silent on the open socket too, and the app never hears of that save.
  await still(
    'the offline line comes',
    async () => {
      await m.blockNetwork({ patterns: ['*/api/*'] })
      await theirLineup(coach)
      await page.waitForSelector(REPORT)
    },
    { line: 'comes' }
  )
  await lineStands(coach, REPORT, OFFLINE)
  await still(
    'the offline line goes',
    async () => {
      await m.clearNetworkMocks()
      await theirLineup(coach)
      await page.waitForSelector(REPORT, { hidden: true })
    },
    { line: 'goes' }
  )

  // The scorekeeper's lineup, saved under his edit.
  await stage(coach)
  await still(
    'the conflict’s line comes',
    async () => {
      await theirLineup(coach)
      await page.waitForSelector(REPORT)
    },
    { line: 'comes' }
  )
  await lineStands(coach, REPORT, CONFLICT)
  await still(
    'Cancel takes the conflict’s line away',
    async () => {
      await tap(coach, labelled('Cancel'))
      await page.waitForSelector(REPORT, { hidden: true })
    },
    { line: 'goes' }
  )

  // Home and away swapped under his edit.
  await stage(coach)
  await still(
    'the read-again line comes',
    async () => {
      const game = await coach.scorekeeper.game(world.ids.game)
      await coach.scorekeeper.swapGameSides(world.ids.game, {
        homeTeamId: game.homeTeamId,
        awayTeamId: game.awayTeamId
      })
      await page.waitForSelector(REREAD)
    },
    { line: 'comes' }
  )
  await lineStands(coach, REREAD, SWAPPED)
  await still(
    'the game is read again',
    async () => {
      await tap(coach, REREAD)
      await page.waitForSelector(REREAD, { hidden: true })
      await savable(coach, false)
    },
    { line: 'goes', editorChanges: true }
  )

  // A player switched off mid-play, which the server refuses.
  await score(coach, () => [{ type: 'ballInPlay', contact: 'swing' }])
  await tap(coach, '[role="tab"][aria-label="Roster"]')
  await still(
    'the held line comes',
    async () => {
      await tap(coach, `[data-testid="Rostered ${world.ids.home1User}"]`)
      await page.waitForSelector(HELD)
    },
    { line: 'comes' }
  )
  await lineStands(coach, HELD, 'Not sent')
  await tap(coach, HELD)
  await page.waitForSelector(labelled("Use Server's Copy"))
  await still(
    'the server’s copy takes the held line away',
    async () => {
      await tap(coach, labelled("Use Server's Copy"))
      await page.waitForSelector(HELD, { hidden: true })
      await page.waitForSelector(labelled('Save Rosters'))
    },
    { line: 'goes', editorChanges: true }
  )

  // A plan refused for want of the API: said in the toast.
  await tap(coach, '[role="tab"][aria-label="Plan"]')
  await tap(coach, CELL)
  await tap(coach, '[data-testid="Plan pick LF"]')
  await savable(coach, true)
  await cutNetwork(m, true)
  await still(
    'the failure rises in the toast',
    async () => {
      await tap(coach, labelled('Save Rosters'))
      await toastShown(coach, true)
    },
    {}
  )
  expect(await page.$eval(CELL, node => String(node.textContent))).equals('LF')
  await savable(coach, true)
  await still(
    'Cancel leaves no failure',
    async () => {
      await tap(coach, labelled('Cancel'))
      await toastShown(coach, false)
      await savable(coach, false)
    },
    {}
  )
}

async function judgedThenFilmed(
  ctx: HarnessContext,
  reducedMotion: boolean
): Promise<void> {
  const judged = await begin(ctx, reducedMotion)
  await walk(
    judged,
    reducedMotion,
    async () => {
      await slowMotion(judged.web.page)
    },
    async (label, act) => {
      // The check follows a view by its name, which a line gives up as it
      // goes: `still` judges the lines' own frames.
      await sampleStep(ctx, judged.web.page, label, act, {
        reducedMotion,
        ignore: LINES
      })
    }
  )
  await judged.web.close()
  const filmed = await begin(ctx, reducedMotion)
  let cut: () => Promise<void> = async () => undefined
  try {
    await walk(
      filmed,
      reducedMotion,
      async () => {
        cut = await startFilm(
          ctx,
          filmed.web.m,
          reducedMotion ? 'coach-lines-reduced.mp4' : 'coach-lines.mp4'
        )
      },
      async (_label, act) => {
        await act()
      }
    )
  } finally {
    await cut()
  }
  await filmed.web.close()
}

export default defineHarness({
  id: 'scoring/coach-game/notices',
  title:
    "Coach Game says what is held, swapped, changed elsewhere or offline over the team's name, and what failed in the toast, and nothing on the page moves",
  kind: 'e2e',
  covers: [
    'src/app/screens/CoachGameScreen.tsx',
    'src/app/scoring/ScoringNoticeBar.tsx',
    'src/app/scoring/HeldGameNotice.tsx',
    'src/app/components/SuccessToast.tsx'
  ],
  stack: 'isolated',
  fixtures: ['coach-plan'],
  exclusive: false,
  surfaces: {
    // The roster editor is the scoring screens' own, which only a GPU
    // draws: the Mac's browser.
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['gpu'] }
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 15,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'over-the-name': async ctx => {
      await judgedThenFilmed(ctx, false)
    },
    'reduced-motion': async ctx => {
      await judgedThenFilmed(ctx, true)
    }
  }
})
