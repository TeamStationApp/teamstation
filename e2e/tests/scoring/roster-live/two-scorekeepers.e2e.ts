import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import type { NetworkExchange, NetworkLog } from '../../../core/networkLog'
import { readJson } from '../../../core/readback'
import { BlockedError } from '../../../core/result'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { clearSignInLimits } from '../../../rigs/coach/coachApp'
import { withReader } from '../../../rigs/readerSession'
import { dragLineupRow } from '../../../rigs/rosterDrag'
import { scenarioState } from '../../../rigs/scenarioState'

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
 * not the one who saves last has heard of the other's save.
 */
const WIDTH = 402
const HEIGHT = 874
/** A box's vertical edges, as the page lays it out. */
interface Edges {
  top: number
  bottom: number
  height: number
}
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
  token: () => Promise<string>
}

/** A new `lineup-game` world: its game, its rosters and its scorekeeper. */
async function lineupGame(ctx: HarnessContext): Promise<Game> {
  const world = await ctx.fixture('lineup-game')
  const account = world.accounts.scorekeeper
  let token: string | undefined
  return {
    gameId: world.ids.game,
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
  minutes: 25,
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
        const fixture = await lineupGame(ctx)
        const [a, b] = await scorers(ctx)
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
        await b.tapEnabled('Save Rosters')
        await b.page.waitForSelector('[aria-label="Save Rosters"]', {
          hidden: true
        })
        await b.waitSaved()
        await a.page.waitForSelector('[data-testid="scoringNotice"]', {
          timeout: 15000
        })
        expect(await a.banner()).equals(BANNER)
        expect(await a.lineup()).deep.equals(mine)
        expect(await a.saveDisabled()).equals(false)
        // The warning is the yellow notice strip, full width at the bottom.
        const bar = await a.page.$eval(
          '[data-testid="scoringNotice"]',
          node => ({
            bottom: node.getBoundingClientRect().bottom,
            width: node.getBoundingClientRect().width,
            fill: getComputedStyle(node).backgroundColor
          })
        )
        expect(bar.bottom).closeTo(HEIGHT, 1)
        expect(bar.width).equals(WIDTH)
        expect(bar.fill).equals('rgb(255, 211, 77)')
        // The notice lies over the sheet's bottom: nothing under it moved or
        // resized, and the footer bar ends at or above the notice's top.
        const over = await a.sheetBoxes()
        for (const key of ['sheet', 'bar'] as const)
          for (const edge of ['top', 'bottom', 'height'] as const)
            expect(over[key][edge], `${key} ${edge}`).closeTo(
              still[key][edge],
              1
            )
        const noticeTop = await a.page.$eval(
          '[data-testid="scoringNotice"]',
          node => node.getBoundingClientRect().top
        )
        expect(over.bar.bottom).at.most(noticeTop + 1)
        await a.shot('roster-conflict-banner.png')
        // Cancel drops his change and leaves the sheet open, on theirs.
        await a.tap('Cancel')
        await a.waitLineup(theirs)
        await a.page.waitForSelector('[data-testid="scoringNotice"]', {
          hidden: true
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
      const game = await lineupGame(ctx)
      const [a, b] = await scorers(ctx, 'bodies')
      const { away, home } = await changeATeamEach(ctx, game, [a, b])
      await b.tap('Home Team', 'tab')
      await b.shot('other-team-tab.png')
      const shown = await b.lineup()
      log(`      A saved home ${home.join(', ')}`)
      log(`      B's Home tab shows ${shown.join(', ')}`)
      log(`      B's notice: ${(await b.banner()) ?? 'none'}`)
      expect(shown, "B's Home tab").deep.equals(home)
      expect(await b.banner()).equals(null)
      // His own change is still staged.
      await b.teamLineup('Away', away)
      expect(await b.saveDisabled()).equals(false)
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
