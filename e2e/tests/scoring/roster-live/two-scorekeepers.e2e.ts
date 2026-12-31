import { readFileSync, writeFileSync } from 'node:fs'

import { expect } from 'chai'

import {
  checkMotion,
  type MotionPage,
  type MotionReport,
  type MotionSamples,
  seriesOf
} from '../../../core/motion'
import type { NetworkExchange, NetworkLog } from '../../../core/networkLog'
import { readJson } from '../../../core/readback'
import { BlockedError } from '../../../core/result'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { picturedPage, STRIP_WINDOW } from '../../../rigs/app/motionPage'
import { clearSignInLimits } from '../../../rigs/coach/coachApp'
import { withReader } from '../../../rigs/readerSession'
import {
  centreOf,
  dragLineupRow,
  pointer,
  pointerMove
} from '../../../rigs/rosterDrag'
import { rosterPane } from '../../../rigs/rosterPane'
import { scenarioState } from '../../../rigs/scenarioState'
import {
  rest,
  SLOWER,
  slowMotion,
  startFilm
} from '../../../rigs/scoring/motionSteps'
import { overrideBases } from '../../../rigs/scoring/port/runner-outs'

/* The functions puppeteer runs in the page are transpiled by sucrase, which
   turns ?. and ?? into helpers the page does not have. */

/**
 * Two scorekeepers on one game, each in the runner's Chrome at an iPhone's
 * 402×874, against the stack: its API with the game socket, its web build
 * and the `lineup-game` world, seeded afresh for each scenario. Both sign
 * in as the world's scorekeeper, each in a browser profile of its own.
 * What one saves reaches the other over the game socket.
 *
 * L4 holds every API request open at the stack (`api-hang`), then takes
 * A's browser offline: each roster, lineup and defense change shows at
 * once. L5 has both profiles change one side's lineup, the earlier change
 * saved last: the later creation time wins on both screens.
 *
 * Two people who change different teams at once keep both lineups, whether or
 * not the one who saves last has heard of the other's save. The editor of the
 * one still changing his team shows the other team as it is saved, with no
 * warning, and each change of it eases: judged frame by frame, then filmed on
 * games of their own.
 */
const WIDTH = 402
const HEIGHT = 874
/** A box's vertical edges, as the page lays it out. */
interface Edges {
  top: number
  bottom: number
  height: number
}
/** A card of Choose Next Batter, and not the prompt over the field. */
const NEXT_BATTER =
  '[aria-label^="Next batter "]:not([aria-label^="Next batter is"])'
/**
 * Choose Next Batter's cards and words, its message and Save Rosters, and not
 * the Lineup list, where a dropped card is put in its place at once.
 */
const CHOOSING =
  /^Next batter |^Choose |^Save Rosters$|^(Judge|Altuve|Bregman|Alvarez|Tucker|Pena|Diaz|Maldonado|Valdez|Betts)$/
const CHOOSE_ANOTHER =
  'Choose a next batter in the lineup who is not already on base.'
const BANNER =
  'Someone else edited this roster. Saving may overwrite their changes. Cancel takes theirs.'

/** Each side's batting order as the world's game opens: its first nine. */
const VISITORS = [
  'Judge',
  'Altuve',
  'Bregman',
  'Alvarez',
  'Tucker',
  'Pena',
  'Diaz',
  'Maldonado',
  'Valdez'
]
const HOSTS = [
  'Ohtani',
  'Lindor',
  'Alonso',
  'Nimmo',
  'Marte',
  'McNeil',
  'Escobar',
  'Canha',
  'Senga'
]

/** The game, and the scorekeeper's API token for reading it back. */
interface Game {
  gameId: string
  /** Both sides' players, as the world lists them in JSON. */
  players: string
  token: () => Promise<string>
}

/** A new `lineup-game` world: its game, its rosters and its scorekeeper. */
async function lineupGame(ctx: HarnessContext): Promise<Game> {
  const world = await ctx.fixture('lineup-game')
  const account = world.accounts.scorekeeper
  let token: string | undefined
  return {
    gameId: world.ids.game,
    players: world.ids.players,
    token: async () => {
      if (token == null) {
        const { signInTestAccount } =
          await import('../../../../src/test/passwordFixtures')
        token = await signInTestAccount(`${ctx.stack.origin}/api/v1`, account)
      }
      return token
    }
  }
}

/** Each scenario's log lines, apart from any other scenario running at once. */
const { state, scenarios } = scenarioState((_ctx: HarnessContext) => ({
  lines: [] as string[]
}))
function log(line: string): void {
  state().lines.push(line.trim())
}

/** Sets the stack's fault, or clears it. */
async function hold(ctx: HarnessContext, fault: string | null): Promise<void> {
  const setFault = ctx.stack.setFault
  if (setFault == null)
    throw new BlockedError('needs a stack whose fault server can be set')
  await setFault(fault)
}

/** Both batting orders as the server holds them, by last name. */
async function storedOrders(
  ctx: HarnessContext,
  game: Game
): Promise<Record<'away' | 'home', string[]>> {
  const stored = (await readJson(
    ctx.stack.origin,
    `/api/v1/games/${game.gameId}/lineups`,
    { headers: { Authorization: `Bearer ${await game.token()}` } }
  )) as Record<
    'away' | 'home',
    { current: { batters: Array<{ name: string } | null> } | null }
  >
  const names = (side: 'away' | 'home', all: string[]): string[] =>
    (stored[side].current?.batters ?? []).map(batter => {
      const name = String(batter?.name ?? '')
      return all.find(one => name.includes(one)) ?? name
    })
  return { away: names('away', VISITORS), home: names('home', HOSTS) }
}

/** One scorekeeper's browser, and what the scenarios do in it. */
class Scorer {
  readonly m: any
  readonly page: WebSession['page']
  readonly network: NetworkLog

  constructor(
    readonly ctx: HarnessContext,
    readonly session: WebSession
  ) {
    this.m = session.m
    this.page = session.page
    this.network = session.network
  }

  async settled(): Promise<void> {
    await this.network.settled({ idleMs: 500 })
  }

  async tap(label: string, role?: string): Promise<void> {
    const css =
      role == null
        ? `[aria-label="${label}"]`
        : `[aria-label="${label}"][role="${role}"]`
    await this.page.waitForSelector(css)
    await this.m.tapOn({ css, timeout: 15000 })
    if (role === 'tab') await rosterPane(this.page, label)
  }

  /** A control that takes a tap once it is enabled, tapped. */
  async tapEnabled(label: string): Promise<void> {
    await this.page.waitForFunction(
      (label: string) => {
        const node = document.querySelector(`[aria-label="${label}"]`)
        return node != null && node.getAttribute('aria-disabled') !== 'true'
      },
      { timeout: 30000 },
      label
    )
    await this.tap(label)
  }

  /** The scoring screen for this game, its help dismissed. */
  async scoreGame(gameId: string): Promise<void> {
    await this.m.openLink({
      link: `${this.ctx.stack.origin}/games/${gameId}/score`
    })
    await this.page.waitForSelector('[aria-label="Open scoring menu"]', {
      timeout: 60000
    })
    for (const label of ['OK', 'Close'])
      if ((await this.page.$(`[aria-label="${label}"]`)) != null)
        await this.tap(label)
  }

  /** The roster sheet, on the away team's Lineup tab. */
  async openRosters(): Promise<void> {
    await this.tap('Open scoring menu')
    await this.tap('Set Team Rosters')
    await this.page.waitForSelector('[aria-label="Save Rosters"]', {
      timeout: 30000
    })
    await this.tap('Away Team', 'tab')
    await this.tap('Lineup', 'tab')
    await this.page.waitForSelector('[data-roster-target="lineup-0"]')
  }

  /**
   * Back, and the roster sheet gone, with no change staged. The sheet opens over the screen's own
   * game and reads the server's behind it; a read that differs redraws the
   * editor in place, and a tap that lands as it does can do nothing. Once the network is quiet, a sheet
   * that outlasts its Back has Back tapped once more.
   */
  async back(): Promise<void> {
    const gone = async (timeout: number): Promise<boolean> =>
      await this.page
        .waitForSelector('[aria-label="Save Rosters"]', {
          hidden: true,
          timeout
        })
        .then(
          () => true,
          () => false
        )
    await this.settled()
    await this.tap('Back')
    if (await gone(5000)) return
    await this.settled()
    await this.tap('Back')
    expect(await gone(10000), 'The roster sheet stayed after Back').equals(true)
  }

  /** The batting order shown, by name, once its fades are over. */
  async lineup(): Promise<string[]> {
    await this.m.waitForAnimationToEnd()
    return await this.page.$$eval(
      '[data-roster-target^="lineup-"][data-roster-player]',
      nodes =>
        nodes.map(node =>
          String(node.textContent)
            .replace(/^\D*\d+\. (#\S+ )?/, '')
            .replace(/\W+$/, '')
        )
    )
  }

  async waitLineup(names: string[]): Promise<void> {
    await this.page.waitForFunction(
      (names: string[]) => {
        const shown = [
          ...document.querySelectorAll(
            '[data-roster-target^="lineup-"][data-roster-player]'
          )
        ].map(node =>
          String(node.textContent)
            .replace(/^\D*\d+\. (#\S+ )?/, '')
            .replace(/\W+$/, '')
        )
        return JSON.stringify(shown) === JSON.stringify(names)
      },
      { timeout: 15000 },
      names
    )
  }

  /** One team's Lineup tab, in the roster sheet that is open. */
  async teamLineup(team: 'Away' | 'Home', names: string[]): Promise<void> {
    await this.tap(`${team} Team`, 'tab')
    await this.tap('Lineup', 'tab')
    await this.waitLineup(names)
  }

  /** The game read again, as the screen does once it hears of a peer's save. */
  async readGame(gameId: string, since: number): Promise<void> {
    await this.network.waitForResponse(
      { url: `/api/v1/games/${gameId}/events`, method: 'GET' },
      { since, timeout: 30000, need: 'finished' }
    )
    await this.settled()
  }

  async saveDisabled(): Promise<boolean> {
    return await this.page.$eval(
      '[aria-label="Save Rosters"]',
      node => node.getAttribute('aria-disabled') === 'true'
    )
  }

  async banner(): Promise<string | null> {
    return await this.page.evaluate(() => {
      const node = document.querySelector('[data-testid="scoringNotice"]')
      return node == null ? null : String(node.textContent)
    })
  }

  /**
   * The rosters sheet's box and its footer bar's, outside what is leaving
   * (a cross-fade keeps the old layer drawn, hidden).
   */
  async sheetBoxes(): Promise<{ sheet: Edges; bar: Edges }> {
    return await this.page.evaluate(() => {
      const box = (id: string): Edges => {
        const node = [
          ...document.querySelectorAll(`[data-testid="${id}"]`)
        ].find(one => one.closest('[aria-hidden="true"]') == null)
        if (node == null) throw new Error(`${id} is not shown`)
        const { top, bottom, height } = node.getBoundingClientRect()
        return { top, bottom, height }
      }
      return { sheet: box('Scoring sheet'), bar: box('Roster footer bar') }
    })
  }

  /** A mouse drag of the lineup row at `source` to the boundary after `target`. */
  async dragAfter(source: number, target: number): Promise<void> {
    await dragLineupRow(
      this.m,
      this.page,
      `[data-roster-target="lineup-${source}"]`,
      `[data-roster-target="lineup-${target}"]`,
      'after'
    )
  }

  /** A lineup row or bench card, by the player its drag grip names. */
  private card(name: string): string {
    return `[data-roster-player]:has([aria-label="Drag ${name}"])`
  }

  /**
   * Lifts a card from where `source` is drawn, takes it over `target` and
   * holds it there: the function answered drops it.
   */
  async lift(source: string, target: string): Promise<() => Promise<void>> {
    const from = await centreOf(this.page, source)
    await pointer(this.m, 'move', from)
    await pointer(this.m, 'down', from)
    await this.page
      .waitForSelector('[data-testid="Roster dragged card"]', {
        timeout: 10000
      })
      .catch(async () => {
        // A fielder lifts as he is moved, with no hold.
        await pointerMove(this.m, from, { x: from.x + 20, y: from.y }, 2)
        await this.page.waitForSelector('[data-testid="Roster dragged card"]')
      })
    await this.m.waitForAnimationToEnd()
    const to = await centreOf(this.page, target)
    await pointerMove(this.m, from, to, 4)
    await rest(300)
    return async () => {
      await pointer(this.m, 'up', to)
    }
  }

  /** Lifts one batter's or bench player's card onto a batter's row. */
  async liftOnto(name: string, row: number): Promise<() => Promise<void>> {
    return await this.lift(
      this.card(name),
      `[data-roster-target="lineup-${row}"]`
    )
  }

  /** Puts these words in a field, over what it holds. */
  async fill(label: string, value: string): Promise<void> {
    const css = `[aria-label="${label}"]`
    await this.page.waitForSelector(css)
    await this.page.$eval(
      css,
      (node, value) => {
        Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          'value'
        )!.set!.call(node, value)
        node.dispatchEvent(new Event('input', { bubbles: true }))
      },
      value
    )
  }

  /** The cards of Choose Next Batter that are not on their way out. */
  async nextBatters(): Promise<string[]> {
    return await this.page.$$eval(NEXT_BATTER, nodes =>
      nodes
        .filter(node => node.closest('[aria-hidden="true"]') == null)
        .map(node =>
          String(node.getAttribute('aria-label')).slice('Next batter '.length)
        )
    )
  }

  /** Waits for a player's card on the Roster tab to say these words. */
  async waitCard(starts: string, words: string): Promise<void> {
    await this.page.waitForFunction(
      (starts: string, words: string) => {
        const node = document.querySelector(`[aria-label^="${starts}"]`)
        return node != null && String(node.textContent).includes(words)
      },
      { timeout: 15000 },
      starts,
      words
    )
  }

  /** Opens a player of the Roster tab, by how his card's label starts. */
  async tapCard(starts: string): Promise<void> {
    const css = `[aria-label^="${starts}"][aria-label$="edit settings"]`
    await this.page.waitForSelector(css)
    await this.page.$eval(css, node => {
      node.scrollIntoView({ block: 'center' })
    })
    await this.m.waitForAnimationToEnd()
    await this.m.tapOn({ css, timeout: 15000 })
  }

  /** Waits for these words to show, or to be gone. */
  async waitText(words: string, there: boolean): Promise<void> {
    await this.page.waitForFunction(
      (words: string, there: boolean) =>
        String(document.body.textContent).includes(words) === there,
      { timeout: 15000 },
      words,
      there
    )
  }

  /** The id of the player at a position on the Defense tab, null when empty. */
  async fielder(position: string): Promise<string | null> {
    return await this.page.$eval(
      `[data-roster-target="defense-${position}"]`,
      node => node.getAttribute('data-roster-player')
    )
  }

  async waitFielder(position: string, id: string | null): Promise<void> {
    await this.page.waitForFunction(
      (position: string, id: string | null) => {
        const node = document.querySelector(
          `[data-roster-target="defense-${position}"]`
        )
        if (node == null) return false
        return node.getAttribute('data-roster-player') === id
      },
      { timeout: 15000 },
      position,
      id
    )
  }

  /** The roster sheet's editor is up, with no spinner in its place. */
  async editorShownWithin(ms: number): Promise<number> {
    const started = Date.now()
    await this.tap('Open scoring menu')
    await this.tap('Set Team Rosters')
    await this.page.waitForSelector('[aria-label="Save Rosters"]', {
      timeout: ms
    })
    expect(await this.page.$('[aria-label="Refreshing game"]')).equals(null)
    return Date.now() - started
  }

  /** Taps Save Rosters and answers how long the sheet took to close. */
  async saveShownWithin(ms: number): Promise<number> {
    const started = Date.now()
    await this.tapEnabled('Save Rosters')
    await this.page.waitForSelector('[aria-label="Save Rosters"]', {
      hidden: true,
      timeout: ms
    })
    return Date.now() - started
  }

  /** This browser with no network, or with it back. */
  async offline(on: boolean): Promise<void> {
    await this.m.setNetworkConditions({ offline: on })
  }

  /** How many of this browser's API requests sent since the mark have no answer yet. */
  async unanswered(since: number): Promise<number> {
    const sent = await this.network.exchanges({ url: '/api/' }, { since })
    return sent.filter(
      ({ response, failed }) => response == null && failed == null
    ).length
  }

  /**
   * The first server answer, with its body, to a save of this game this
   * scorer sent since the mark, or with `status` the first of that status;
   * failing, it names the others seen.
   */
  async scoringResponse(
    gameId: string,
    since: number,
    status?: number
  ): Promise<NetworkExchange & Required<Pick<NetworkExchange, 'response'>>> {
    const path = `/api/v1/games/${gameId}/events`
    const end = Date.now() + 60000
    for (;;) {
      const saves = await this.network.exchanges(
        {
          url: path,
          method: 'POST',
          where: request => new URL(request.url).pathname === path
        },
        { since, need: 'body' }
      )
      for (const save of saves) {
        const { response } = save
        if (
          (response?.body ?? response?.bodyError) != null &&
          (status == null || response?.status === status)
        )
          // The exchange itself: a copy would lose its unlisted fields.
          return save as NetworkExchange &
            Required<Pick<NetworkExchange, 'response'>>
      }
      if (Date.now() > end)
        throw new Error(
          `No ${status == null ? '' : `${status} `}answer to POST ${path}; saw [${saves.map(({ response }) => response?.status ?? 'none').join(', ')}]`
        )
      await new Promise(resolve => setTimeout(resolve, 250))
    }
  }

  /** Every save has gone out and come back. */
  async waitSaved(): Promise<void> {
    await this.settled()
    await this.page.waitForFunction(
      () => document.querySelector('[data-testid="scoringSaveStatus"]') == null,
      { timeout: 30000 }
    )
  }

  /** The scoreboard's summary: score, half inning, count, outs and batter. */
  async scoreboard(): Promise<string> {
    return await this.page.$eval('[aria-label*=" balls "]', node =>
      String(node.getAttribute('aria-label'))
    )
  }

  async waitScoreboard(text: string, timeout = 15000): Promise<void> {
    await this.page.waitForFunction(
      (text: string) =>
        String(
          document
            .querySelector('[aria-label*=" balls "]')!
            .getAttribute('aria-label')
        ).includes(text),
      { timeout },
      text
    )
  }

  async shot(name: string): Promise<void> {
    await this.m.waitForAnimationToEnd()
    await this.m.takeScreenshot({ path: this.ctx.artifact(name) })
  }
}

/** Two scorekeepers' browsers, each signed in on a profile of its own, as two phones would be. `'bodies'` is for a scenario that reads a `scoringResponse`. */
async function scorers(
  ctx: HarnessContext,
  observeNetwork: true | 'bodies' = true
): Promise<[Scorer, Scorer]> {
  await clearSignInLimits(ctx)
  const made: Scorer[] = []
  for (let i = 0; i < 2; i++) {
    const session = withReader(
      await ctx.browser({ width: WIDTH, height: HEIGHT }, { observeNetwork })
    )
    session.page.setDefaultTimeout(30000)
    await session.m.openLink({ link: `${ctx.stack.origin}/` })
    await ctx.signIn('scorekeeper', session.m)
    made.push(new Scorer(ctx, session))
  }
  return [made[0], made[1]]
}

/**
 * B takes the away team's last batter out and does not save; A moves the home
 * team's leadoff batter to third and saves. Answers both orders as each left
 * them. `offline`: B has no network from before A's save.
 */
async function changeATeamEach(
  ctx: HarnessContext,
  game: Game,
  [a, b]: [Scorer, Scorer],
  { offline = false } = {}
): Promise<{ away: string[]; home: string[] }> {
  await a.scoreGame(game.gameId)
  await b.scoreGame(game.gameId)
  await a.openRosters()
  await b.openRosters()
  await b.waitLineup(VISITORS)
  await b.tap('Remove Valdez')
  const away = VISITORS.slice(0, -1)
  await b.waitLineup(away)
  await a.teamLineup('Home', HOSTS)
  await a.dragAfter(0, 2)
  const home = await a.lineup()
  expect(home).deep.equals(['Lindor', 'Alonso', 'Ohtani', ...HOSTS.slice(3)])
  await b.settled()
  if (offline) await b.offline(true)
  const heard = await b.network.mark()
  const saving = await a.network.mark()
  await a.saveShownWithin(3000)
  const saved = await a.scoringResponse(game.gameId, saving)
  expect(saved.response.status).equals(200)
  await a.waitSaved()
  if (!offline) await b.readGame(game.gameId, heard)
  return { away, home }
}

/**
 * Two people each change a team, B saving last, with A's save read by B's
 * browser or, `offline`, not heard of at all: both teams' changes are stored
 * and shown on both screens.
 */
async function bothKept(ctx: HarnessContext, offline: boolean): Promise<void> {
  const half = offline ? 'not heard' : 'heard'
  const game = await lineupGame(ctx)
  const [a, b] = await scorers(ctx, 'bodies')
  try {
    const { away, home } = await changeATeamEach(ctx, game, [a, b], { offline })
    log(`      ${half}: B staged away ${away.join(', ')}`)
    log(`      ${half}: A saved home ${home.join(', ')}`)
    const before = await storedOrders(ctx, game)
    log(`      ${half}: stored home before B's save ${before.home.join(', ')}`)
    expect(before.home).deep.equals(home)
    const saving = await b.network.mark()
    await b.saveShownWithin(3000)
    if (offline) {
      await b.offline(false)
      const refused = await b.scoringResponse(game.gameId, saving, 409)
      const { code, details } = b.network.json(refused)
      expect({ code, details }).deep.equals({
        code: 'conflict',
        details: { stale: true }
      })
    }
    const accepted = await b.scoringResponse(game.gameId, saving, 200)
    expect(accepted.response.status).equals(200)
    await b.waitSaved()
    const stored = await storedOrders(ctx, game)
    log(`      ${half}: stored away after B's save ${stored.away.join(', ')}`)
    log(`      ${half}: stored home after B's save ${stored.home.join(', ')}`)
    await b.openRosters()
    await b.waitLineup(away)
    await b.tap('Home Team', 'tab')
    await b.shot(`home-order-after-b-saves-${half.replace(' ', '-')}.png`)
    expect(stored.away, `${half}: the away team B saved`).deep.equals(away)
    expect(stored.home, `${half}: the home team A saved`).deep.equals(home)
    await b.waitLineup(home)
    await a.settled()
    await a.openRosters()
    await a.waitLineup(away)
    await a.teamLineup('Home', home)
  } finally {
    await a.session.close()
    await b.session.close()
  }
}

/** Makes one change on the page watched, and watches it to its end. */
type Watch = (
  label: string,
  act: () => Promise<unknown>,
  judged?: Judged
) => Promise<void>

/** What of a change is judged, when it is not everything on the page. */
interface Judged {
  /** The squares of the Defense tab it changes, judged by `fadedOver`. */
  squares?: Square[]
  /** Judges what this names alone; the log lists what else was flagged. */
  only?: RegExp
}

/**
 * A square of the Defense tab whose fielder changes: the old card fades out
 * over the new one, which stands beneath it at once.
 */
interface Square {
  position: string
  was: string
  now: string
}

/**
 * Whether a square's old card, and his name on it, faded out in its place. The
 * check itself reads the new card beneath as a pop, not seeing that the old one
 * covers it, so what it flags of the square is accepted and this asked instead.
 */
function fadedOver(report: MotionReport, { position, was }: Square): boolean {
  const { samples } = JSON.parse(readFileSync(report.report, 'utf8')) as {
    samples: MotionSamples
  }
  const tracks = [...seriesOf(samples)].map(([id, boxes]) => ({
    label: samples.tracks[id].label,
    boxes: boxes.filter(box => box !== undefined),
    left: boxes[boxes.length - 1] === undefined
  }))
  const card = `Defense ${position} card`
  const square = tracks.find(({ label }) => label === card)?.boxes[0]
  if (square === undefined) return false
  const [x, y, width, height] = square
  // From whole to nothing, through frames between, and never back up.
  return [card, was].every(words =>
    tracks.some(({ label, boxes, left }) => {
      const shown = boxes.map(box => box[4])
      return (
        left &&
        label === words &&
        boxes.every(
          ([atX, atY]) =>
            atX >= x - 1 && atX < x + width && atY >= y - 1 && atY < y + height
        ) &&
        shown[0] > 0.95 &&
        shown[shown.length - 1] < 0.05 &&
        shown.filter(opacity => opacity > 0.05 && opacity < 0.95).length > 4 &&
        shown.every((opacity, at) => at === 0 || opacity <= shown[at - 1])
      )
    })
  )
}

/** How a walk is watched: judged frame by frame, or filmed. */
interface Watching {
  /** Before the page watched makes its first change. */
  start: (scorer: Scorer) => Promise<void>
  step: Watch
  /** However the walk ends, before it closes the browser of the page watched. */
  end: () => Promise<void>
}

/**
 * A walk twice, on games of its own each time, since a filmed page draws
 * fewer frames: first every change judged frame by frame, with a strip of its
 * frames kept in `motion/<dir>`, then filmed as the artifact `film`. The
 * judged walk goes on past a flag, and fails at its end naming them all.
 */
async function judgedThenFilmed(
  ctx: HarnessContext,
  { dir, film }: { dir: string; film: string },
  walk: (watching: Watching) => Promise<void>
): Promise<void> {
  const reports: MotionReport[] = []
  let watched!: MotionPage
  /** The browser the strips are drawn in, opened for the first. */
  let strips: Promise<WebSession> | undefined
  await walk({
    start: async scorer => {
      watched = picturedPage(scorer.m, async () => {
        strips ??= ctx.browser(STRIP_WINDOW)
        return (await strips).m
      })
      await slowMotion(scorer.page)
    },
    step: async (label, act, { squares = [], only } = {}) => {
      const check = await checkMotion(watched, label, act, {
        dir: ctx.artifact(`motion/${dir}`),
        stripAlways: true,
        maxMs: 6000 * SLOWER,
        // The unseen box a card is dropped on, which stands in the card's new
        // place at once, a modal's own unnamed box, and the notice's test id,
        // which it gives up as it starts out: its words are still judged. So
        // are those of a Roster card, whose accessible name says them at once.
        // And the squares given, which `fadedOver` judges, with the same
        // fielders and their numbers on the field behind the sheet.
        ignore: [
          /^Reorder /,
          '[dialog]',
          'scoringNotice',
          // The scoring screen's last play, behind the sheet.
          /^scoring-control-label/,
          /, (no jersey number|jersey \S+), bats /,
          ...squares.flatMap(({ position, was, now }) => [
            position,
            `Defense ${position} card`,
            was,
            now
          ]),
          ...(squares.length > 0 ? [/^#\d+$/] : [])
        ]
      })
      const judged = check.flags.filter(
        ({ elements }) =>
          only === undefined || elements.some(element => only.test(element))
      )
      reports.push({ ...check, flags: judged })
      const words = (flags: MotionReport['flags']): string =>
        flags.length === 0
          ? 'none'
          : flags.map(flag => `${flag.kind} ${flag.detail}`).join('; ')
      log(
        `      ${label}: ${check.frames} frames, ${check.frameMs.median} ms apart; flags: ${words(judged)}`
      )
      if (judged.length < check.flags.length)
        log(
          `        not judged: ${words(check.flags.filter(flag => !judged.includes(flag)))}`
        )
      expect(check.changed, `${label} was sampled`).equals(true)
      for (const square of squares)
        expect(
          fadedOver(check, square),
          `${label}: ${square.was} faded out over ${square.now}`
        ).equals(true)
      expect(check.strip, `${label}: ${check.stripError}`).a('string')
    },
    end: async () => undefined
  })
  await (await strips)?.close()
  expect(
    reports.flatMap(({ label, flags }) =>
      flags.map(flag => `${label}: ${flag.detail}`)
    ),
    'flagged motion'
  ).deep.equals([])
  let stop = async (): Promise<void> => undefined
  await walk({
    start: async scorer => {
      stop = await startFilm(ctx, scorer.m, film)
      await rest()
    },
    step: async (_label, act) => {
      await act()
      await rest(1200)
    },
    end: async () => {
      await stop()
    }
  })
}

/** A game-only player on the hosts, through the API. */
async function hostGuest(ctx: HarnessContext, game: Game): Promise<void> {
  const answer = await fetch(
    `${ctx.stack.origin}/api/v1/games/${game.gameId}/guest-players`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${await game.token()}`,
        'content-type': 'application/json'
      },
      body: JSON.stringify({
        side: 'home',
        firstName: 'Ichiro',
        lastName: 'Suzuki',
        jersey: '51',
        positions: [],
        bats: 'left',
        throws: 'right'
      })
    }
  )
  expect(answer.status, 'the guest made').equals(201)
}

/**
 * B has a batter out of the visitors' order, unsaved, and watches the hosts'
 * tabs while A saves one change of the hosts at a time.
 */
async function otherTeamWalk(
  ctx: HarnessContext,
  { start, step, end }: Watching
): Promise<void> {
  const game = await lineupGame(ctx)
  await hostGuest(ctx, game)
  const [a, b] = await scorers(ctx, 'bodies')
  try {
    await a.scoreGame(game.gameId)
    await b.scoreGame(game.gameId)
    await b.openRosters()
    await b.waitLineup(VISITORS)
    await b.tap('Remove Valdez')
    const away = VISITORS.slice(0, -1)
    await b.waitLineup(away)
    await b.teamLineup('Home', HOSTS)
    await b.settled()
    /**
     * One change of A's, made in an editor of its own and saved while B's
     * page is watched: B shows it, unwarned, his own change still staged.
     */
    const theirs = async (
      label: string,
      tab: 'Lineup' | 'Defense' | 'Roster',
      change: () => Promise<void>,
      seen: () => Promise<void>,
      squares: Square[] = []
    ): Promise<void> => {
      await a.openRosters()
      await a.tap('Home Team', 'tab')
      await a.tap(tab, 'tab')
      await a.m.waitForAnimationToEnd()
      await change()
      await a.m.waitForAnimationToEnd()
      await step(
        label,
        async () => {
          await a.saveShownWithin(5000)
          await seen()
        },
        { squares }
      )
      await a.waitSaved()
      expect(await b.banner(), `${label}: B's notice`).equals(null)
      expect(await b.saveDisabled(), `${label}: B's Save`).equals(false)
    }
    let home = [...HOSTS]
    const lineupIs = (next: string[]) => async () => {
      home = next
      await b.waitLineup(next)
    }
    await start(b)
    await theirs(
      'the leadoff batter moves to third',
      'Lineup',
      async () => {
        await a.dragAfter(0, 2)
      },
      lineupIs(['Lindor', 'Alonso', 'Ohtani', ...HOSTS.slice(3)])
    )
    log(`      B's Home tab shows ${home.join(', ')}`)
    await b.shot('other-team-tab.png')
    const without = home.filter(name => name !== 'Nimmo')
    await theirs(
      'a batter is removed',
      'Lineup',
      async () => {
        await a.tap('Remove Nimmo')
      },
      lineupIs(without)
    )
    await theirs(
      'he is added back',
      'Lineup',
      async () => {
        await a.tap('Add Nimmo to Lineup')
      },
      lineupIs([...without, 'Nimmo'])
    )
    const guest = 'Ichiro S'
    const batting = async (): Promise<string[]> => await a.lineup()
    let withGuest: string[] = []
    await theirs(
      'the guest joins the order',
      'Lineup',
      async () => {
        await a.tap(`Add ${guest} to Lineup`)
        withGuest = await batting()
      },
      async () => {
        await lineupIs(withGuest)()
      }
    )
    const last = `[data-roster-target="lineup-${withGuest.length - 1}"]`
    await b.page.$eval(last, node => {
      node.scrollIntoView({ block: 'center' })
    })
    await theirs(
      'the guest’s jersey number is corrected',
      'Roster',
      async () => {
        await a.tapCard(guest)
        await a.fill('Jersey Number', '31')
        await a.tap('Save Player')
        await a.waitCard(guest, '#31')
      },
      async () => {
        await b.page.waitForFunction(
          (css: string) =>
            String(document.querySelector(css)!.textContent).includes('#31'),
          { timeout: 15000 },
          last
        )
      }
    )
    await b.tap('Defense', 'tab')
    await b.page.waitForSelector('[data-roster-target="defense-SS"]')
    await b.m.waitForAnimationToEnd()
    const short = await b.fielder('SS')
    const second = await b.fielder('2B')
    await theirs(
      'two fielders swap',
      'Defense',
      async () => {
        await (
          await a.lift(
            '[data-roster-target="defense-SS"]',
            '[data-roster-target="defense-2B"]'
          )
        )()
        await a.waitFielder('2B', short)
      },
      async () => {
        await b.waitFielder('2B', short)
        await b.waitFielder('SS', second)
      },
      [
        { position: 'SS', was: 'Marte', now: 'Nimmo' },
        { position: '2B', was: 'Nimmo', now: 'Marte' }
      ]
    )
    const { home: hosts } = JSON.parse(game.players) as {
      home: Array<{ gumboId: number; name: string }>
    }
    const soto = String(hosts.find(({ name }) => name === 'Soto')!.gumboId)
    await theirs(
      'a bench player takes the field',
      'Defense',
      async () => {
        await (
          await a.lift(
            `[data-testid="Defense roster grid"] [data-roster-player="${soto}"]`,
            '[data-roster-target="defense-RF"]'
          )
        )()
        await a.waitFielder('RF', soto)
      },
      async () => {
        await b.waitFielder('RF', soto)
      },
      [{ position: 'RF', was: 'Senga', now: 'Soto' }]
    )
    await b.tap('Roster', 'tab')
    await b.page.waitForSelector('[aria-label="Create Player"]')
    await b.page.$eval('[aria-label="Create Player"]', node => {
      node.scrollIntoView({ block: 'end' })
    })
    await b.m.waitForAnimationToEnd()
    const made = 'HOSTS A'
    await theirs(
      'a game-only player is added',
      'Roster',
      async () => {
        await a.tap('Create Player')
        await a.tap('Create Placeholder Player')
        await a.tap('Create')
        await a.waitCard(made, 'Game-only player')
      },
      async () => {
        await b.waitCard(made, 'Game-only player')
      }
    )
    await b.page.$eval(`[aria-label^="${made}"]`, node => {
      node.scrollIntoView({ block: 'center' })
    })
    await theirs(
      'his bats and positions are corrected',
      'Roster',
      async () => {
        await a.tapCard(made)
        await a.tap('Bats S')
        await a.tap('Player position SS')
        await a.tap('Save Player')
        await a.waitCard(made, 'B:S')
      },
      async () => {
        await b.waitCard(made, 'B:S')
      }
    )
    // His own change is still staged, and an edit of theirs starts from A's.
    await b.teamLineup('Away', away)
    await b.teamLineup('Home', home)
    await b.dragAfter(0, 2)
    const both = await b.lineup()
    expect(both).deep.equals([home[1], home[2], home[0], ...home.slice(3)])
    expect(await b.banner()).equals(null)
    await b.saveShownWithin(5000)
    await b.waitSaved()
    const stored = await storedOrders(ctx, game)
    log(`      stored away ${stored.away.join(', ')}`)
    log(`      stored home ${stored.home.join(', ')}`)
    expect(stored.away).deep.equals(away)
    expect(stored.home).deep.equals(both)
  } finally {
    await end().finally(async () => {
      await a.session.close()
      await b.session.close()
    })
  }
}

/**
 * The visitors wait for a next batter, the one due being on base. B changes
 * their order under Choose Next Batter; then, with only the hosts changed on
 * his page, A names the batter.
 */
async function nextBatterWalk(
  ctx: HarnessContext,
  { start, step, end }: Watching
): Promise<void> {
  const game = await lineupGame(ctx)
  const [a, b] = await scorers(ctx, 'bodies')
  try {
    await a.scoreGame(game.gameId)
    await overrideBases(
      {
        page: a.page,
        press: async (css: string) => {
          await a.page.waitForSelector(css)
          await a.m.tapOn({ css, timeout: 15000 })
        }
      },
      [['First base', 'Altuve']]
    )
    for (let strike = 0; strike < 3; strike++)
      await a.tapEnabled('Called Strike')
    const waiting = '[aria-label^="Next batter is on base."]'
    await a.page.waitForSelector(waiting)
    await a.waitSaved()
    await b.scoreGame(game.gameId)
    await b.page.waitForSelector(waiting)
    await b.openRosters()
    await b.waitLineup(VISITORS)
    expect(await b.nextBatters()).deep.equals(VISITORS)
    await b.tap('Next batter Bregman')
    await b.m.waitForAnimationToEnd()
    await start(b)
    const swapped = (names: string[], one: number, two: number): string[] =>
      names.map((name, at) =>
        at === one ? names[two] : at === two ? names[one] : name
      )
    // Fourth and fifth, who swap. The fifth is taken up: a row lifted leaves
    // its place to the one below, so taking the fourth down moves nothing.
    const mine = swapped(VISITORS, 3, 4)
    const drop = await b.liftOnto('Tucker', 3)
    await step(
      'a batter dropped on another swaps with him',
      async () => {
        await drop()
        await b.waitLineup(mine)
      },
      { only: CHOOSING }
    )
    expect(await b.nextBatters()).deep.equals(mine)
    // A bench player in the place of the batter chosen.
    const replace = await b.liftOnto('Betts', 2)
    const with3rd = mine.map(name => (name === 'Bregman' ? 'Betts' : name))
    await step(
      'a bench player takes the chosen batter’s place',
      async () => {
        await replace()
        await b.waitLineup(with3rd)
        await b.waitText(CHOOSE_ANOTHER, true)
      },
      { only: CHOOSING }
    )
    expect(await b.nextBatters()).deep.equals(with3rd)
    expect(await b.saveDisabled()).equals(true)
    await b.tap('Cancel')
    await b.waitLineup(VISITORS)
    await b.waitText(CHOOSE_ANOTHER, false)
    // Now only the hosts are changed here.
    await b.teamLineup('Home', HOSTS)
    await (
      await b.liftOnto('Marte', 3)
    )()
    const hosts = swapped(HOSTS, 3, 4)
    await b.waitLineup(hosts)
    expect(await b.nextBatters()).deep.equals(VISITORS)
    await a.openRosters()
    await a.waitLineup(VISITORS)
    await a.tap('Next batter Bregman')
    await (
      await a.liftOnto('Tucker', 3)
    )()
    await a.waitLineup(mine)
    await a.m.waitForAnimationToEnd()
    await b.m.waitForAnimationToEnd()
    await step('another person’s save names the batter', async () => {
      await a.saveShownWithin(5000)
      await b.page.waitForSelector(NEXT_BATTER, {
        hidden: true,
        timeout: 15000
      })
    })
    await a.waitSaved()
    expect(await b.nextBatters()).deep.equals([])
    expect(await b.banner()).equals(null)
    expect(await b.lineup()).deep.equals(hosts)
    expect(await b.saveDisabled()).equals(false)
    await b.saveShownWithin(5000)
    await b.waitSaved()
    const stored = await storedOrders(ctx, game)
    log(`      stored away ${stored.away.join(', ')}`)
    log(`      stored home ${stored.home.join(', ')}`)
    expect(stored).deep.equals({ away: mine, home: hosts })
    expect(await b.scoreboard()).includes('Bregman')
  } finally {
    await end().finally(async () => {
      await a.session.close()
      await b.session.close()
    })
  }
}

/**
 * A has a batter of the visitors out of the lineup, unsaved, as B saves a new
 * order for them: A is warned over the sheet, which stays as it was, and
 * Cancel takes B's order.
 */
async function sameTeamWalk(
  ctx: HarnessContext,
  { start, step, end }: Watching
): Promise<void> {
  const fixture = await lineupGame(ctx)
  const [a, b] = await scorers(ctx)
  try {
    await a.scoreGame(fixture.gameId)
    await b.scoreGame(fixture.gameId)
    expect(await a.page.$('[aria-label="Undo Last play"]')).equals(null)
    await a.openRosters()
    // A stages a change of his own: Maldonado out of the lineup.
    await a.tap('Remove Maldonado')
    const mine = await a.lineup()
    expect(mine).not.includes('Maldonado')
    expect(await a.saveDisabled()).equals(false)
    // The sheet's box and its footer's, before the notice comes.
    const still = await a.sheetBoxes()
    await b.openRosters()
    await b.dragAfter(0, 2)
    const theirs = await b.lineup()
    await start(a)
    await step('the notice slides in over the sheet', async () => {
      await b.saveShownWithin(5000)
      await a.page.waitForSelector('[data-testid="scoringNotice"]', {
        timeout: 15000
      })
    })
    await b.waitSaved()
    expect(await a.banner()).equals(BANNER)
    expect(await a.lineup()).deep.equals(mine)
    expect(await a.saveDisabled()).equals(false)
    // The warning is the yellow notice strip, full width at the bottom.
    const bar = await a.page.$eval('[data-testid="scoringNotice"]', node => ({
      bottom: node.getBoundingClientRect().bottom,
      width: node.getBoundingClientRect().width,
      fill: getComputedStyle(node).backgroundColor
    }))
    expect(bar.bottom).closeTo(HEIGHT, 1)
    expect(bar.width).equals(WIDTH)
    expect(bar.fill).equals('rgb(255, 211, 77)')
    // The notice lies over the sheet's bottom: nothing under it moved or
    // resized, and the footer bar ends at or above the notice's top.
    const over = await a.sheetBoxes()
    for (const key of ['sheet', 'bar'] as const)
      for (const edge of ['top', 'bottom', 'height'] as const)
        expect(over[key][edge], `${key} ${edge}`).closeTo(still[key][edge], 1)
    const noticeTop = await a.page.$eval(
      '[data-testid="scoringNotice"]',
      node => node.getBoundingClientRect().top
    )
    expect(over.bar.bottom).at.most(noticeTop + 1)
    await a.shot('roster-conflict-banner.png')
    // Cancel drops his change and leaves the sheet open, on theirs.
    await step('the notice slides away as Cancel takes theirs', async () => {
      await a.tap('Cancel')
      await a.waitLineup(theirs)
      await a.page.waitForSelector('[data-testid="scoringNotice"]', {
        hidden: true
      })
    })
    expect(await a.saveDisabled()).equals(true)
    await a.back()
    // The scoring screen behind took theirs up, with no page reload: their
    // change is the one step it can take back.
    await a.page.waitForSelector('[aria-label="Undo Last play"]', {
      timeout: 15000
    })
    await a.openRosters()
    expect(await a.lineup()).deep.equals(theirs)
    expect(await a.banner()).equals(null)
    await a.tap('Back')
  } finally {
    await end().finally(async () => {
      await a.session.close()
      await b.session.close()
    })
  }
}

/** Runs a scenario with its log kept in the run directory. */
function logged(
  name: string,
  scenario: (ctx: HarnessContext) => Promise<void>
): (ctx: HarnessContext) => Promise<void> {
  return async ctx => {
    try {
      await scenario(ctx)
    } finally {
      writeFileSync(
        ctx.artifact(`${name}.log`),
        state().lines.join('\n') + '\n'
      )
    }
  }
}

export default defineHarness({
  id: 'scoring/roster-live/two-scorekeepers',
  title:
    'Two scorekeepers on one game see each other’s rosters and pitches live',
  kind: 'e2e',
  covers: [
    'src/app/scoring/rosterLive.tsx',
    'src/app/scoring/RosterEditor.tsx',
    'src/app/scoring/RosterSelector.tsx',
    'src/app/scoring/RosterDrag.tsx',
    'src/server/scoring/rosterWrites.ts',
    'src/server/scoring/mergeConflicts.ts'
  ],
  stack: 'isolated',
  fixtures: ['lineup-game'],
  // L4 holds every API request at the stack's fault server.
  exclusive: true,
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
  minutes: 40,
  guards: [],
  // L4 sets and clears `api-hang` itself, as setup.
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: scenarios({
    'saved-order-no-warning': logged('saved-order-no-warning', async ctx => {
      const fixture = await lineupGame(ctx)
      const [a, b] = await scorers(ctx)
      await a.scoreGame(fixture.gameId)
      await b.scoreGame(fixture.gameId)
      await a.openRosters()
      const before = await a.lineup()
      expect(before.slice(0, 3)).deep.equals(['Judge', 'Altuve', 'Bregman'])
      await b.openRosters()
      await b.dragAfter(0, 2)
      const theirs = await b.lineup()
      expect(theirs.slice(0, 3)).deep.equals(['Altuve', 'Bregman', 'Judge'])
      await b.tapEnabled('Save Rosters')
      await b.page.waitForSelector('[aria-label="Save Rosters"]', {
        hidden: true
      })
      await b.waitSaved()
      await a.waitLineup(theirs)
      expect(await a.banner()).equals(null)
      expect(await a.saveDisabled()).equals(true)
      await a.tap('Back')
    }),
    'warns-over-staged-changes': logged(
      'warns-over-staged-changes',
      async ctx => {
        await judgedThenFilmed(
          ctx,
          { dir: 'same-team-notice', film: 'same-team-notice.mp4' },
          async watching => {
            await sameTeamWalk(ctx, watching)
          }
        )
      }
    ),
    'different-teams-both-kept': logged(
      'different-teams-both-kept',
      async ctx => {
        await bothKept(ctx, false)
        await bothKept(ctx, true)
      }
    ),
    'other-team-shown-live': logged('other-team-shown-live', async ctx => {
      await judgedThenFilmed(
        ctx,
        { dir: 'other-team', film: 'other-team-follows.mp4' },
        async watching => {
          await otherTeamWalk(ctx, watching)
        }
      )
      await judgedThenFilmed(
        ctx,
        { dir: 'other-team', film: 'next-batter-follows.mp4' },
        async watching => {
          await nextBatterWalk(ctx, watching)
        }
      )
    }),
    'other-pitch-within-3s': logged('other-pitch-within-3s', async ctx => {
      const fixture = await lineupGame(ctx)
      const [a, b] = await scorers(ctx)
      await a.scoreGame(fixture.gameId)
      await b.scoreGame(fixture.gameId)
      expect(await a.scoreboard()).includes('0 balls 0 strikes')
      await a.settled()
      await b.tapEnabled('Ball')
      const tapped = Date.now()
      await a.waitScoreboard('1 balls 0 strikes', 3000)
      const took = Date.now() - tapped
      log(`      A showed B's ball ${took} ms after B's tap`)
      expect(took).lessThan(3000)
      await a.tapEnabled('Called Strike')
      await a.waitScoreboard('1 balls 1 strikes')
      await a.waitSaved()
      // Stored in that order: B's ball, then A's strike.
      const events = (await readJson(
        ctx.stack.origin,
        `/api/v1/games/${fixture.gameId}/events`,
        { headers: { Authorization: `Bearer ${await fixture.token()}` } }
      )) as {
        currentPlay: { playEvents: Array<{ details: { code: string } }> } | null
      }
      expect(
        events.currentPlay!.playEvents.map(event => event.details.code)
      ).deep.equals(['B', 'C'])
      // And B, reading the game again, sees both.
      await b.waitScoreboard('1 balls 1 strikes')
    }),
    'held-then-offline': logged('held-then-offline', async ctx => {
      const fixture = await lineupGame(ctx)
      const [a, b] = await scorers(ctx)
      await a.scoreGame(fixture.gameId)
      await a.settled()
      // Every API request from here is held open at the stack: none is
      // answered. Only A acts while they are held.
      let removed: string[]
      const held = await a.network.mark()
      await hold(ctx, 'api-hang')
      try {
        const opened = await a.editorShownWithin(3000)
        log(
          `      held: the roster editor showed ${opened} ms after the menu tap, no spinner`
        )
        await a.tap('Away Team', 'tab')
        await a.tap('Lineup', 'tab')
        await a.page.waitForSelector('[data-roster-target="lineup-0"]')
        // Lineup and roster: Maldonado out of the order, onto the roster.
        await a.tap('Remove Maldonado')
        removed = await a.lineup()
        expect(removed).not.includes('Maldonado')
        await a.page.waitForSelector('[aria-label="Add Maldonado to Lineup"]')
        const saved = await a.saveShownWithin(3000)
        log(
          `      held: Save Rosters closed the sheet ${saved} ms after the tap`
        )
        const reopened = await a.editorShownWithin(3000)
        log(
          `      held: the editor showed again ${reopened} ms after the menu tap`
        )
        await a.tap('Away Team', 'tab')
        await a.tap('Lineup', 'tab')
        expect(await a.lineup()).not.includes('Maldonado')
        // Defense: the fielding side cleared, and the field waits for a pitcher.
        await a.tap('Home Team', 'tab')
        await a.tap('Defense', 'tab')
        await a.tap('Clear Defense')
        const cleared = await a.saveShownWithin(3000)
        log(
          `      held: the cleared defense saved on screen ${cleared} ms after the tap`
        )
        await a.page.waitForFunction(
          () => String(document.body.textContent).includes('Assign a pitcher'),
          { timeout: 3000 }
        )
        const waiting = await a.unanswered(held)
        log(`      held: ${waiting} API requests still unanswered`)
        expect(waiting).greaterThan(0)
      } finally {
        // The held requests are let go; the app sends what they carried again.
        await hold(ctx, null)
      }
      // B reads this game for the first time. Keep A alive until the saved
      // removal reaches B, even if releasing the held requests took time.
      try {
        await b.scoreGame(fixture.gameId)
        await b.openRosters()
        await b.waitLineup(removed)
        await b.tap('Back')
      } finally {
        await a.m.openLink({ link: 'about:blank' })
      }
      // Offline: the same, with nothing to reach.
      await a.scoreGame(fixture.gameId)
      await a.settled()
      await a.offline(true)
      try {
        const opened = await a.editorShownWithin(3000)
        log(
          `      offline: the roster editor showed ${opened} ms after the menu tap, no spinner`
        )
        await a.tap('Away Team', 'tab')
        await a.tap('Lineup', 'tab')
        await a.page.waitForSelector('[data-roster-target="lineup-0"]')
        const before = await a.lineup()
        await a.tap(`Add Maldonado to Lineup`)
        expect(await a.lineup()).deep.equals([...before, 'Maldonado'])
        const saved = await a.saveShownWithin(3000)
        log(
          `      offline: Save Rosters closed the sheet ${saved} ms after the tap`
        )
        await a.editorShownWithin(3000)
        await a.tap('Away Team', 'tab')
        await a.tap('Lineup', 'tab')
        expect(await a.lineup()).deep.equals([...before, 'Maldonado'])
        await a.tap('Back')
      } finally {
        await a.offline(false)
        // A request made offline can hang there rather than fail: the offline
        // phase's page goes too, as the held phase's does, so L5 starts from a
        // fresh load.
        await a.m.openLink({ link: 'about:blank' })
      }
    }),
    'later-change-wins': logged('later-change-wins', async ctx => {
      const fixture = await lineupGame(ctx)
      const [a, b] = await scorers(ctx, 'bodies')
      await a.scoreGame(fixture.gameId)
      await b.scoreGame(fixture.gameId)
      await a.settled()
      // A makes his change first, with no signal: it waits on his phone.
      await a.offline(true)
      await a.openRosters()
      await a.tap('Remove Maldonado')
      const earlier = await a.lineup()
      await a.saveShownWithin(3000)
      const madeA = Date.now()
      await new Promise(resolve => setTimeout(resolve, 1500))
      // B makes his later, online, and it lands first.
      await b.openRosters()
      await b.dragAfter(0, 2)
      const later = await b.lineup()
      expect(later).not.deep.equals(earlier)
      const saving = await b.network.mark()
      await b.saveShownWithin(3000)
      const accepted = await b.scoringResponse(fixture.gameId, saving)
      expect(accepted.response.status).equals(200)
      const madeB = Date.now()
      await b.waitSaved()
      log(
        `      A's change made ${madeB - madeA} ms before B's; B's saved first`
      )
      // A submitted only the offline removal. Its refusal proves that it
      // reached the server after B's write, before either winner check.
      const online = await a.network.mark()
      await a.offline(false)
      const refused = await a.scoringResponse(fixture.gameId, online, 409)
      const { code, details } = a.network.json(refused)
      expect({ code, details }).deep.equals({
        code: 'conflict',
        details: { stale: true }
      })
      await a.openRosters()
      await a.waitLineup(later)
      await a.back()
      const stored = (await readJson(
        ctx.stack.origin,
        `/api/v1/games/${fixture.gameId}/lineups`,
        {
          headers: { Authorization: `Bearer ${await fixture.token()}` }
        }
      )) as {
        away: { current: { batters: Array<{ name: string } | null> } | null }
      }
      const names = stored.away.current!.batters.map(batter =>
        String(batter?.name ?? '')
      )
      log(`      stored away order: ${names.join(', ')}`)
      expect(names.some(name => name.includes('Maldonado'))).equals(true)
      await b.openRosters()
      await b.waitLineup(later)
      await b.back()
      // Made later and saved later: A's change stands over B's.
      await a.openRosters()
      await a.tap('Remove Maldonado')
      const latest = await a.lineup()
      await a.saveShownWithin(3000)
      await a.waitSaved()
      await b.openRosters()
      await b.waitLineup(latest)
      await b.back()
      log('      the later change stood on both screens, whichever saved first')
    })
  })
})
