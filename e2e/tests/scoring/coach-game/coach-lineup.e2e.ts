// The functions the page runs are transpiled by sucrase, which turns ?. and
// ?? into helpers the page does not have: they use neither.
/* eslint-disable @typescript-eslint/prefer-optional-chain */
import { expect } from 'chai'

import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { appFetchThroughWindow } from '../../../rigs/appFetch'
import { stackSql } from '../../../rigs/coach/coachApp'
import { withReader } from '../../../rigs/readerSession'
import { rosterPane } from '../../../rigs/rosterPane'
import {
  rest,
  sampleStep,
  slowMotion,
  startFilm
} from '../../../rigs/scoring/motionSteps'
import { micAtRest, swapLastBatters } from '../../../rigs/scoring/rosterFooter'

/**
 * Coach Game end to end on the web: a head coach's own team in a game, in the
 * runner's browser at an iPhone's 402×874, against the stack, each scenario on
 * its own lineup game (`coach-plan`). One browser; the coach, the scorekeeper,
 * the assistant and the member take turns in it, signed in by their session
 * cookie. The plays and the scorekeeper's lineup a scenario needs while the
 * coach's screen is open are scored through the API, as the scorekeeper's own
 * session would post them.
 *
 * Everything that acts goes through maestro-d; the page is read. The API
 * responses to what a scenario then does are kept, each one's method, path
 * and status, by a stand-in it puts in the open page (`RESPONSES`). C5, the dictated lineup, is
 * `scoring/coach-game/dictated-lineup`: it needs the real dictation model.
 */

const WIDTH = 402
const HEIGHT = 874
const BANNER =
  'Someone else edited this roster. Saving may overwrite their changes. Cancel takes theirs.'

type Person =
  | 'scorekeeper'
  | 'headCoach'
  | 'assistant'
  | 'awayCoach'
  | 'member'
  | 'teamAdmin'

interface Player {
  userId: string
  gumboId: number
  name: string
  jersey: string
}

interface Lineup {
  gameId: string
  teams: Record<'home' | 'away', string>
  players: Record<'home' | 'away', Player[]>
  accounts: Record<string, { email: string; password: string }>
}

/** Each side's batting order as the world's game opens: its first nine. */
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

/**
 * Every API response's method, path and status, from when it is put in.
 * With `window.__holdHealth` set, the server's word on what it offers waits
 * for `window.__releaseHealth()`, and is then the server's own.
 */
const RESPONSES = `(() => {
  if (window.__responses != null) return;
  const healthWaiting = [];
  window.__releaseHealth = () => {
    window.__holdHealth = false;
    healthWaiting.splice(0).forEach(go => { go() });
  };
  window.__responses = [];
  const ownFetch = window.fetch.bind(window);
  window.fetch = (input, init) => {
    const url = typeof input === 'string' ? input : String(input && input.url ? input.url : input);
    const method = String((init && init.method) || (input && input.method) || 'GET').toUpperCase();
    const held = window.__holdHealth === true && new URL(url, location.href).pathname === '/api/v1/health'
      ? new Promise(resolve => { healthWaiting.push(resolve) })
      : Promise.resolve();
    return held.then(() => ownFetch(input, init)).then(answer => {
      window.__responses.push({ method, url, status: answer.status });
      return answer;
    });
  };
})()`

/** Page script for `holdLineupSaves`, over the page's `fetch` as it is. */
const HOLD_LINEUP_SAVES = `(() => {
  let release;
  const released = new Promise(resolve => { release = resolve });
  window.__releaseLineupSaves = () => { release() };
  const send = window.fetch;
  window.fetch = (input, init) => {
    const url = typeof input === 'string' ? input : String(input && input.url ? input.url : input);
    const method = String((init && init.method) || 'GET').toUpperCase();
    return method === 'POST' && /\\/lineups$/.test(new URL(url, location.href).pathname)
      ? released.then(() => send(input, init))
      : send(input, init);
  };
})()`

const sleep = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/** `names` appear in `text` one after another, each once at least. */
function inOrder(text: string, names: readonly string[]): void {
  let last = -1
  for (const name of names) {
    const index = text.indexOf(name, last + 1)
    expect(index, name).greaterThan(last)
    last = index
  }
}

/** The world's lineup game, its people and its players. */
async function lineupWorld(ctx: HarnessContext): Promise<Lineup> {
  const world = await ctx.fixture('coach-plan')
  // Loaded here: a spec's import has no side effects.
  const { LINEUP_NAMES } =
    await import('../../../../src/server/dev/lineupFixture')
  const side = (name: 'home' | 'away'): Player[] =>
    LINEUP_NAMES[name].map((player, at) => ({
      userId: world.ids[`${name}${at + 1}User`],
      gumboId: Number(world.ids[`${name}${at + 1}Gumbo`]),
      name: player,
      jersey: String(at + 1)
    }))
  return {
    gameId: world.ids.game,
    teams: { home: world.ids.homeTeam, away: world.ids.awayTeam },
    players: { home: side('home'), away: side('away') },
    accounts: world.accounts
  }
}

function api(ctx: HarnessContext): string {
  return `${ctx.stack.origin}/api/v1`
}

/** Each person's API session, signed in once: sign-ins are rate limited. */
const tokens = new Map<string, string>()
async function tokenOf(
  ctx: HarnessContext,
  fixture: Lineup,
  who: Person
): Promise<string> {
  const account = fixture.accounts[who]
  let token = tokens.get(account.email)
  if (token == null) {
    const { signInTestAccount } =
      await import('../../../../src/test/passwordFixtures')
    token = await signInTestAccount(api(ctx), account)
    tokens.set(account.email, token)
  }
  return token
}

/** The API as one of the world's people, to read what the server holds. */
async function clientAs(
  ctx: HarnessContext,
  fixture: Lineup,
  who: Person
): Promise<any> {
  const { TeamStationClient } = await import('../../../../src/common/api')
  // The test's own reads wait on the stack's answer: the app's 10 s deadline
  // is for a phone's screen, and past it a busy stack read as offline.
  return new TeamStationClient({
    baseUrl: api(ctx),
    token: await tokenOf(ctx, fixture, who),
    requestDeadlineMs: 2 ** 31 - 1
  })
}

/**
 * Scores into the game as the scorekeeper's session does, through the API:
 * the game opens on the teams' default lineups, as the scoring screen's.
 * `actions` may be read off the game as it stands.
 */
async function score(
  ctx: HarnessContext,
  fixture: Lineup,
  actions: unknown[] | ((game: any) => unknown[])
): Promise<void> {
  const { ScoringSession } =
    await import('../../../../src/common/scoring/session')
  const { startingSetup, teamsOf } =
    await import('../../../../src/common/scoring/startingSetup')
  const { BASEBALL_GAME_RULES } =
    await import('../../../../src/common/gameRules/forGame')
  const client = await clientAs(ctx, fixture, 'scorekeeper')
  const game = await client.game(fixture.gameId)
  const [away, home, awayDefault, homeDefault] = await Promise.all([
    client.roster(game.awayTeamId),
    client.roster(game.homeTeamId),
    client.defaultLineup(game.awayTeamId),
    client.defaultLineup(game.homeTeamId)
  ])
  const session = await ScoringSession.open(
    {
      load: async (id: string) => await client.gameEvents(id),
      save: async (id: string, change: unknown) =>
        await client.saveGameEvents(id, change)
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
      fenceDistanceFt: game.fenceDistanceFt,
      rules: BASEBALL_GAME_RULES
    },
    { requireCurrentSetup: true }
  )
  const list = typeof actions === 'function' ? actions(session.state) : actions
  for (const action of list)
    expect(
      session.apply(action as never).problems,
      JSON.stringify(action)
    ).deep.equals([])
  await session.flush()
  expect(session.problem).equals(null)
}

/** One browser, and what the scenarios do in it. */
class Web {
  constructor(
    readonly ctx: HarnessContext,
    readonly session: WebSession,
    readonly fixture: Lineup,
    /** Holds the server's word on what it offers, for the coach's editor. */
    readonly holdHealth = false
  ) {}

  get m(): any {
    return this.session.m
  }

  get page(): WebSession['page'] {
    return this.session.page
  }

  /** The page's own path. */
  async path(): Promise<string> {
    return new URL(await this.session.web.url()).pathname
  }

  /** Signs this browser in as one of the world's people, by his cookie. */
  async as(who: Person): Promise<void> {
    await this.m.setCookies({
      cookies: [
        {
          name: 'ts_session',
          value: encodeURIComponent(await tokenOf(this.ctx, this.fixture, who)),
          domain: new URL(this.ctx.stack.origin).hostname,
          path: '/'
        }
      ]
    })
  }

  async go(path: string): Promise<void> {
    await this.m.openLink({ link: `${this.ctx.stack.origin}${path}` })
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

  async tapEnabled(label: string): Promise<void> {
    await this.page.waitForFunction(
      (name: string) => {
        const node = document.querySelector(`[aria-label="${name}"]`)
        return node != null && node.getAttribute('aria-disabled') !== 'true'
      },
      { timeout: 30000 },
      label
    )
    await this.tap(label)
  }

  async box(
    selector: string
  ): Promise<{ x: number; y: number; width: number; height: number }> {
    await this.page.waitForSelector(selector)
    return await this.page.$eval(selector, node => {
      const r = node.getBoundingClientRect()
      return { x: r.x, y: r.y, width: r.width, height: r.height }
    })
  }

  /** The game's page, its pills read left to right. */
  async pills(): Promise<string[]> {
    await this.go(`/games/${this.fixture.gameId}`)
    await this.page.waitForSelector('[aria-label="Game sections"]', {
      timeout: 60000
    })
    // The pills that depend on the game come with it, and its teams' names.
    await this.page.waitForFunction(
      () => String(document.body.textContent).includes('Hosts'),
      { timeout: 30000 }
    )
    await sleep(300)
    return await this.page.$$eval(
      '[aria-label="Game sections"] [role="tab"], [aria-label="Game sections"] [role="button"]',
      nodes => nodes.map(node => String(node.getAttribute('aria-label')))
    )
  }

  /** Coach Game, opened from the game's pill. */
  async coachGame(): Promise<void> {
    await this.pills()
    // His editor asks the server what it offers as it opens.
    if (this.holdHealth) {
      await this.watchResponses()
      await this.page.evaluate(() => {
        ;(window as any).__holdHealth = true
      })
    }
    await this.tap('Coach')
    await this.page.waitForSelector('[aria-label="Save Rosters"]', {
      timeout: 60000
    })
  }

  /** The scoring screen for this game, its help dismissed. */
  async scoreGame(): Promise<void> {
    await this.go(`/games/${this.fixture.gameId}/score`)
    await this.page.waitForSelector('[aria-label="Open scoring menu"]', {
      timeout: 60000
    })
    for (const label of ['OK', 'Close'])
      if ((await this.page.$(`[aria-label="${label}"]`)) != null)
        await this.tap(label)
  }

  /** The scorekeeper's roster sheet, on the home team's Lineup tab. */
  async openRosters(): Promise<void> {
    await this.tap('Open scoring menu')
    await this.tap('Set Team Rosters')
    await this.page.waitForSelector('[aria-label="Save Rosters"]', {
      timeout: 30000
    })
    await this.tap('Home Team', 'tab')
    await this.tap('Lineup', 'tab')
    await this.page.waitForSelector('[data-roster-target="lineup-0"]')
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

  /**
   * Notes the batting order drawn at every frame from now on. Answers each
   * different one, in turn.
   */
  async watchLineup(): Promise<() => Promise<string[][]>> {
    await this.page.evaluate(() => {
      const orders: string[][] = []
      const watched = window as any
      watched.__lineupOrders = orders
      const look = (): void => {
        if (watched.__lineupOrders !== orders) return
        const rows = document.querySelectorAll(
          '[data-roster-target^="lineup-"][data-roster-player]'
        )
        // A number that changes is drawn twice while it fades: the name is
        // what follows the first jersey.
        const names = [...rows].map(row => {
          const found = /#\S+ ([A-Za-z]+)/.exec(String(row.textContent))
          return found === null ? '' : found[1]
        })
        const last = orders[orders.length - 1]
        if (last === undefined || last.join() !== names.join())
          orders.push(names)
        requestAnimationFrame(look)
      }
      look()
    })
    return async () =>
      await this.page.evaluate(() => (window as any).__lineupOrders)
  }

  async waitLineup(names: string[]): Promise<void> {
    await this.page.waitForFunction(
      (wanted: string[]) => {
        const shown = [
          ...document.querySelectorAll(
            '[data-roster-target^="lineup-"][data-roster-player]'
          )
        ].map(node =>
          String(node.textContent)
            .replace(/^\D*\d+\. (#\S+ )?/, '')
            .replace(/\W+$/, '')
        )
        return JSON.stringify(shown) === JSON.stringify(wanted)
      },
      { timeout: 15000 },
      names
    )
  }

  /**
   * Back to the game's page in the app (a page load would empty the tab's
   * copy, and its queue with it): the banner says an edit is not sent, its
   * sheet gives the server's `message`, and Use Server's Copy clears it.
   */
  async heldThenServerCopy(message: string): Promise<void> {
    await this.m.back()
    await this.page.waitForFunction(
      `(document.querySelector('[data-testid="offlineBannerText"]') || {}).textContent === '1 edit not sent'`,
      { timeout: 30000 }
    )
    await this.tap('Edits not sent')
    await this.page.waitForSelector('[data-testid="heldEditsSheet"]')
    await this.page.waitForFunction(
      (text: string) => document.body.innerText.includes(text),
      { timeout: 15000 },
      message
    )
    await this.m.tapOn({
      css: '[aria-label^="Use Server\'s Copy"]',
      timeout: 15000
    })
    await this.page.waitForFunction(
      () => document.querySelector('[data-testid="offlineBannerText"]') == null,
      { timeout: 20000 }
    )
  }

  async saveDisabled(): Promise<boolean> {
    return await this.page.$eval(
      '[aria-label="Save Rosters"]',
      node => node.getAttribute('aria-disabled') === 'true'
    )
  }

  async waitSave(disabled: boolean): Promise<void> {
    await this.page.waitForFunction(
      (off: boolean) =>
        document
          .querySelector('[aria-label="Save Rosters"]')!
          .getAttribute('aria-disabled') === (off ? 'true' : null),
      { timeout: 15000 },
      disabled
    )
  }

  async tabOn(label: string): Promise<void> {
    await this.page.waitForSelector(
      `[aria-label="${label}"][role="tab"][aria-selected="true"]`,
      { timeout: 15000 }
    )
  }

  async text(): Promise<string> {
    return await this.page.evaluate(() => String(document.body.textContent))
  }

  /**
   * A drag of the lineup row at `source` to the boundary after `target`:
   * the press is held until the row lifts.
   */
  async dragAfter(source: number, target: number): Promise<void> {
    const at = async (
      index: number,
      where: 'bottom' | 'middle'
    ): Promise<{ x: number; y: number }> => {
      const r = await this.box(`[data-roster-target="lineup-${index}"]`)
      return {
        x: Math.round(r.x + Math.min(40, r.width / 2)),
        y: Math.round(
          where === 'bottom' ? r.y + r.height - 8 : r.y + r.height / 2
        )
      }
    }
    // A tab just opened is still easing its line in above the rows.
    await this.m.waitForAnimationToEnd()
    const start = await at(source, 'middle')
    const bottom = await at(target, 'bottom')
    // The old run read the target once the row had lifted, when the rows
    // below it close up by one pitch; a drag of two points is aimed there
    // before the press, so the drop point is that pitch higher.
    const pitch =
      target > source
        ? (await this.box('[data-roster-target="lineup-1"]')).y -
          (await this.box('[data-roster-target="lineup-0"]')).y
        : 0
    const end = { x: bottom.x, y: Math.round(bottom.y - pitch) }
    await this.m.dragAndDrop({
      from: { point: `${start.x},${start.y}` },
      to: { point: `${end.x},${end.y}` },
      holdDuration: 750,
      duration: 400
    })
    await sleep(300)
  }

  /** The first response since `since` (an index) that `wanted` accepts. */
  async response(
    since: number,
    method: string,
    suffix: string
  ): Promise<{ status: number }> {
    const handle = await this.page.waitForFunction(
      (from: number, verb: string, end: string) => {
        const found = (
          (window as any).__responses as Array<{
            method: string
            url: string
            status: number
          }>
        )
          .slice(from)
          .find(row => row.method === verb && row.url.endsWith(end))
        // No `??` in the page: it has no sucrase helpers.
        // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
        return found == null ? false : found
      },
      { timeout: 30000 },
      since,
      method,
      suffix
    )
    return (await handle.jsonValue()) as { status: number }
  }

  /**
   * Keeps the next lineup saves from leaving the open page until the function
   * it answers lets them go.
   */
  async holdLineupSaves(): Promise<() => Promise<void>> {
    await this.watchResponses()
    await this.page.evaluate(HOLD_LINEUP_SAVES)
    return async () => {
      await this.page.evaluate('window.__releaseLineupSaves()')
    }
  }

  /** Puts `RESPONSES` in the open page, where the app's requests pass it. */
  private async watchResponses(): Promise<void> {
    await this.page.evaluate(RESPONSES)
    await appFetchThroughWindow(this.page)
  }

  /** How many responses the page has had, counted from the first call on it. */
  async responses(): Promise<number> {
    await this.watchResponses()
    return (await this.page.evaluate(
      () => (window as any).__responses.length
    )) as number
  }

  async shot(name: string): Promise<void> {
    await this.m.waitForAnimationToEnd()
    await this.m.takeScreenshot({ path: this.ctx.artifact(name) })
  }
}

async function setUp(
  ctx: HarnessContext,
  { holdHealth = false, observeNetwork = false } = {}
): Promise<{ fixture: Lineup; coach: Web }> {
  const fixture = await lineupWorld(ctx)
  const session = withReader(
    await ctx.browser(
      { width: WIDTH, height: HEIGHT },
      observeNetwork ? { observeNetwork } : undefined
    )
  )
  session.page.setDefaultTimeout(30000)
  return { fixture, coach: new Web(ctx, session, fixture, holdHealth) }
}

/** Waits until the page has been told of saved lineups over the game socket. */
async function lineupsHeard(
  network: WebSession['network'],
  since: Awaited<ReturnType<WebSession['network']['mark']>>,
  words: string
): Promise<{ seq: number }> {
  for (let left = 60; left > 0; left--) {
    await sleep(250)
    const [frame] = await network.frames(
      {
        url: '/socket',
        where: ({ direction, payload }) =>
          direction === 'received' &&
          String(payload).includes('"kind":"lineups"')
      },
      { since }
    )
    if (frame != null) return frame
  }
  throw new Error(`Not so: ${words}`)
}

/** One change of a walk: made as it is, measured, or filmed. */
type Step = (label: string, act: () => Promise<void>) => Promise<void>

/**
 * The other scorekeeper saves under a coach's edit, and Cancel takes theirs:
 * the message grows in over his lineup, and shrinks away.
 */
async function conflictWalk(
  ctx: HarnessContext,
  { fixture, coach }: { fixture: Lineup; coach: Web },
  begin: () => Promise<void>,
  step: Step
): Promise<void> {
  await coach.as('headCoach')
  await coach.coachGame()
  await coach.tap('Lineup', 'tab')
  await coach.page.waitForSelector('[data-roster-target="lineup-0"]')
  const before = await coach.lineup()
  await coach.tap('Remove Canha')
  await coach.page.waitForSelector('[aria-label="Remove Canha"]', {
    hidden: true
  })
  const mine = await coach.lineup()
  expect(mine).not.includes('Canha')
  // The scorekeeper's session moves his leadoff to third and saves it.
  const theirs = [before[1], before[2], before[0], ...before.slice(3)]
  await begin()
  await step('the message grows in', async () => {
    await score(ctx, fixture, game => {
      const order = [...game.liveData.boxscore.teams.home.battingOrder]
      order.splice(2, 0, order.shift())
      return [{ type: 'lineup', kind: 'battingOrder', side: 'home', order }]
    })
    await coach.page.waitForSelector('[data-testid="Roster conflict"]', {
      timeout: 15000
    })
  })
  expect(
    await coach.page.$eval('[data-testid="Roster conflict"]', node =>
      String(node.textContent)
    )
  ).equals(BANNER)
  expect(await coach.lineup()).deep.equals(mine)
  await step('Cancel takes theirs and the message shrinks away', async () => {
    await coach.tap('Cancel')
    await coach.waitLineup(theirs)
    await coach.page.waitForSelector('[data-testid="Roster conflict"]', {
      hidden: true
    })
  })
  expect(await coach.saveDisabled()).equals(true)
}

/** The footer's left button and microphone, and Save Rosters as it is drawn. */
interface CoachFooter {
  left: 'Cancel' | 'Back' | 'nothing'
  mic: number
  save: { width: number; opacity: number; label: string }
}

async function coachFooter(coach: Web): Promise<CoachFooter> {
  return await coach.page.evaluate(() => {
    const shown = (name: string): boolean =>
      document.querySelector(
        `[data-testid="Roster ${name}"]:not([aria-hidden="true"], [aria-hidden="true"] *)`
      ) != null
    const mic = document.querySelector('[data-testid="Roster mic"]')
    const save = document.querySelector('[aria-label="Save Rosters"]')!
    // What dims it is a view around it.
    let opacity = 1
    for (
      let over: Element | null = save;
      over != null;
      over = over.parentElement
    )
      opacity *= Number(getComputedStyle(over).opacity)
    return {
      left: shown('cancel')
        ? ('Cancel' as const)
        : shown('back')
          ? ('Back' as const)
          : ('nothing' as const),
      mic: mic == null ? 0 : mic.getBoundingClientRect().width,
      save: {
        width: save.getBoundingClientRect().width,
        opacity,
        label: getComputedStyle(save.querySelector('[dir="auto"]')!).fontSize
      }
    }
  })
}

/** Waits until Cancel has come, or has gone. */
async function cancelShown(coach: Web, shown: boolean): Promise<void> {
  await coach.page.waitForFunction(
    (wanted: boolean) =>
      (document.querySelector(
        '[data-testid="Roster cancel"]:not([aria-hidden="true"], [aria-hidden="true"] *)'
      ) !=
        null) ===
      wanted,
    { timeout: 15000 },
    shown
  )
}

/** C11's footer: the microphone comes, then Cancel comes and goes twice. */
async function footerWalk(
  { coach }: { coach: Web },
  begin: () => Promise<void>,
  step: Step,
  keep: (name: string) => Promise<void>
): Promise<void> {
  await coach.as('headCoach')
  await coach.coachGame()
  await coach.tap('Lineup', 'tab')
  await coach.page.waitForSelector('[data-roster-target="lineup-0"]')
  await coach.m.waitForAnimationToEnd()
  // Nothing edited, and no word yet on whether the server dictates.
  const clean = await coachFooter(coach)
  expect(clean.left).equals('nothing')
  expect(clean.mic).lessThan(1)
  expect(await coach.saveDisabled()).equals(true)
  expect(clean.save.opacity).lessThan(1)
  // The way back is the header's.
  expect((await coach.box('[aria-label="Back"]')).x).lessThan(40)
  await begin()
  await step('the microphone eases in', async () => {
    await coach.page.evaluate(() => {
      ;(window as any).__releaseHealth()
    })
    await micAtRest(coach.page)
  })
  const heard = await coachFooter(coach)
  expect(heard.mic).greaterThan(40)
  expect(heard.save.width).lessThan(clean.save.width)
  expect(heard.save.label).equals(clean.save.label)
  expect(heard.left).equals('nothing')
  await keep('after-coach-clean.png')
  const before = await coach.lineup()
  const edit = async (): Promise<void> => {
    await coach.tap('Remove Canha')
    await cancelShown(coach, true)
    await coach.waitSave(false)
  }
  await step('an edit brings Cancel', edit)
  expect(await coach.lineup()).not.includes('Canha')
  const edited = await coachFooter(coach)
  expect(edited.left).equals('Cancel')
  expect(edited.save.opacity).closeTo(1, 0.01)
  expect(edited.save.width).closeTo(heard.save.width, 0.5)
  await keep('after-coach-edited.png')
  await step('Cancel drops the edit and goes', async () => {
    await coach.tap('Cancel')
    await cancelShown(coach, false)
    await coach.waitLineup(before)
  })
  expect(await coach.path()).includes('/coach/')
  expect(await coach.saveDisabled()).equals(true)
  await step('a second edit brings it again', edit)
  const mine = await coach.lineup()
  await step('a save takes Cancel away and dims Save Rosters', async () => {
    await coach.tapEnabled('Save Rosters')
    await coach.waitSave(true)
    await cancelShown(coach, false)
  })
  expect(await coach.lineup()).deep.equals(mine)
  expect((await coachFooter(coach)).save.opacity).lessThan(1)
}

/** The question asked before he leaves with changes not saved. */
async function questionAsked(coach: Web): Promise<void> {
  await coach.page.waitForFunction(
    () => String(document.body.textContent).includes('Save or Discard Changes'),
    { timeout: 15000 }
  )
}

/**
 * E13: a plan refused for want of a network, saved from the question. The
 * screen stays with the cell staged, and the reason grows in above the
 * editor, which it pushes down, then shrinks away on Cancel.
 */
async function refusalWalk(
  { fixture, coach }: { fixture: Lineup; coach: Web },
  begin: () => Promise<void>,
  step: Step
): Promise<void> {
  const REASON = 'Unable to save the lineup. Please try again.'
  const CELL = '[data-testid="Plan cell 1-3"]'
  const reasonShown = async (shown: boolean): Promise<void> => {
    await coach.page.waitForFunction(
      (words: string, wanted: boolean) =>
        document.body.innerText.includes(words) === wanted,
      { timeout: 30000 },
      REASON,
      shown
    )
  }
  const cell = async (): Promise<string> =>
    await coach.page.$eval(CELL, node => String(node.textContent))
  await coach.as('headCoach')
  await coach.coachGame()
  await coach.tap('Plan', 'tab')
  await coach.page.waitForSelector(CELL)
  await coach.m.waitForAnimationToEnd()
  const before = await cell()
  const top = async (): Promise<number> =>
    (await coach.box('[data-testid="Roster editor top"]')).y
  await coach.m.tapOn({ css: CELL, timeout: 15000 })
  await coach.page.waitForSelector('[data-testid="Plan field picker"]')
  await coach.m.tapOn({ css: '[data-testid="Plan pick LF"]', timeout: 15000 })
  await coach.waitSave(false)
  expect(await cell()).equals('LF')
  // The browser's own offline lets requests by, so the API is cut off too.
  // It stays so: each walk has a browser of its own.
  await coach.m.blockNetwork({ patterns: ['*/api/*'] })
  await coach.m.setNetworkConditions({ offline: true })
  await coach.tap('Back')
  await questionAsked(coach)
  await coach.m.waitForAnimationToEnd()
  const resting = await top()
  await begin()
  await step('Save is refused, and the reason grows in', async () => {
    await coach.tap('Save')
    await reasonShown(true)
  })
  expect(await coach.path()).equals(
    `/games/${fixture.gameId}/coach/${fixture.teams.home}`
  )
  expect(await cell()).equals('LF')
  expect(await coach.saveDisabled()).equals(false)
  // The failed request brings the line saying he is offline, which stays.
  const line = await coach.box('[data-testid="coachOffline"]')
  const lowered = resting + line.height + 8
  expect(await top()).greaterThan(lowered + 8)
  await step('Cancel shrinks the reason away', async () => {
    await coach.tap('Cancel')
    await reasonShown(false)
    await coach.waitSave(true)
  })
  expect(await cell()).equals(before)
  expect(await top()).closeTo(lowered, 0.5)
}

/** C11's walk, each change judged frame by frame, in a browser of its own. */
async function footerMeasured(ctx: HarnessContext): Promise<void> {
  const world = await setUp(ctx, { holdHealth: true })
  const { coach } = world
  await footerWalk(
    world,
    async () => {
      await slowMotion(coach.page)
    },
    async (label, act) => {
      await sampleStep(ctx, coach.page, label, act)
    },
    async name => {
      await coach.shot(name)
    }
  )
  await coach.session.close()
}

/** The refusal's walk, judged the same way. */
async function refusalMeasured(ctx: HarnessContext): Promise<void> {
  const world = await setUp(ctx)
  await refusalWalk(
    world,
    async () => {
      await slowMotion(world.coach.page)
    },
    async (label, act) => {
      await sampleStep(ctx, world.coach.page, label, act)
    }
  )
  await world.coach.session.close()
}

/** The home lineup on screen, by gumbo id. */
async function orderShown(coach: Web): Promise<number[]> {
  return await coach.page.$$eval(
    '[data-roster-target^="lineup-"][data-roster-player]',
    nodes => nodes.map(node => Number(node.getAttribute('data-roster-player')))
  )
}

export default defineHarness({
  id: 'scoring/coach-game/coach-lineup',
  title:
    "A team's coach opens Coach Game from his game, reads its box score, and stages, saves and keeps his lineup against the scorekeeper's",
  kind: 'e2e',
  covers: [
    'src/app/screens/CoachGameScreen.tsx',
    'src/app/screens/gameTabs.ts',
    'src/app/scoring/RosterEditor.tsx',
    'src/server/routes/lineups.ts'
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
  minutes: 20,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'c9-game-availability-and-refused-mid-play': async ctx => {
      const { fixture, coach } = await setUp(ctx)
      const id = fixture.players.home[0].userId
      const selector = `[data-testid="Rostered ${id}"]`
      const checked = async (value: boolean): Promise<void> => {
        await coach.page.waitForFunction(
          (css: string, wanted: boolean) => {
            const input = document.querySelector<HTMLInputElement>(
              `${css} input`
            )
            return input != null && input.checked === wanted
          },
          { timeout: 15000 },
          selector,
          value
        )
      }
      await coach.as('headCoach')
      await coach.coachGame()
      // An edit first, or there is nothing to save.
      await swapLastBatters(coach.page, async label => {
        await coach.tap(label)
      })
      let since = await coach.responses()
      await coach.tapEnabled('Save Rosters')
      expect((await coach.response(since, 'POST', '/lineups')).status).equals(
        200
      )
      await coach.coachGame()
      await coach.tap('Roster', 'tab')
      await checked(true)
      // The switch turns at once; the change is read back once it has landed.
      since = await coach.responses()
      await coach.m.tapOn({ css: selector })
      await checked(false)
      await coach.response(since, 'PUT', '/unroster')
      await coach.shot('roster-switch-off.png')
      const client = await clientAs(ctx, fixture, 'headCoach')
      const off = (await client.gameLineups(fixture.gameId)).home.current
      expect(
        off.batters.some(
          (player: { gumboId: number }) =>
            player.gumboId === fixture.players.home[0].gumboId
        )
      ).equals(false)
      expect(off.defense.P).equals(null)
      await coach.coachGame()
      await coach.tap('Roster', 'tab')
      await checked(false)
      since = await coach.responses()
      await coach.m.tapOn({ css: selector })
      await checked(true)
      await coach.response(since, 'PUT', '/unroster')
      const on = (await client.gameLineups(fixture.gameId)).home.current
      expect(
        on.batters.some(
          (player: { gumboId: number }) =>
            player.gumboId === fixture.players.home[0].gumboId
        )
      ).equals(false)
      expect(on.defense.P).equals(null)
      const scorer = await clientAs(ctx, fixture, 'scorekeeper')
      let refusal: unknown
      try {
        await scorer.setRostered(fixture.gameId, {
          side: 'home',
          userId: id,
          rostered: false
        })
      } catch (error) {
        refusal = error
      }
      expect(refusal).property('code', 'forbidden')
      await coach.as('scorekeeper')
      await coach.scoreGame()
      await coach.openRosters()
      await coach.tap('Roster', 'tab')
      expect(
        await coach.page.$('input[aria-label="Rostered for this game"]')
      ).equals(null)

      const pending = await lineupWorld(ctx)
      const second = new Web(ctx, coach.session, pending)
      await score(ctx, pending, [{ type: 'ballInPlay', contact: 'swing' }])
      await second.as('headCoach')
      await second.coachGame()
      await second.tap('Roster', 'tab')
      const pendingSelector = `[data-testid="Rostered ${pending.players.home[0].userId}"]`
      await second.m.tapOn({ css: pendingSelector })
      // Refused mid-play, the change is kept and held, as on the phone: the
      // web's queue sends it behind the screen (Intake 9 of #358).
      await second.page.waitForFunction(
        () =>
          String(document.body.textContent).includes(
            'Finish the current play first'
          ),
        { timeout: 30000 }
      )
      expect(
        await second.page.$eval(
          `${pendingSelector} input`,
          input => input.checked
        )
      ).equals(false)
      const pendingClient = await clientAs(ctx, pending, 'headCoach')
      expect(
        (await pendingClient.game(pending.gameId)).unrostered.home
      ).deep.equals([])
      await second.heldThenServerCopy('Finish the current play first')
      expect(
        (await pendingClient.game(pending.gameId)).unrostered.home
      ).deep.equals([])
    },

    'c10-red-clear-on-lineup-header': async ctx => {
      const { coach } = await setUp(ctx)
      await coach.as('headCoach')
      await coach.coachGame()
      await coach.tap('Lineup', 'tab')
      await coach.page.waitForSelector('[data-roster-target="lineup-0"]')
      await coach.shot('coach-lineup-header-after.png')
      const header = await coach.box('[data-testid="Lineup header"]')
      const clear = await coach.box('[aria-label="Clear Lineup"]')
      // On the header's line, right-justified.
      expect(clear.x + clear.width).closeTo(header.x + header.width, 2)
      expect(clear.y + clear.height / 2).within(
        header.y,
        header.y + header.height
      )
      expect(
        await coach.page.$$eval(
          '[data-roster-target^="lineup-"] [aria-label^="Remove "]',
          nodes => nodes.length
        )
      ).equals(HOSTS.length)
      await coach.tap('Clear Lineup')
      await coach.waitLineup([])
      await coach.tap('Cancel')
    },

    'c1-coach-pill-for-coaches-only': async ctx => {
      const { coach } = await setUp(ctx)
      await coach.as('headCoach')
      const pills = await coach.pills()
      expect(pills).to.include.members(['Box score', 'Videos'])
      expect(await coach.page.$('[aria-label="Coach"]')).not.equals(null)
      await coach.shot('game-pills-after.png')
      // The assistant coaches the team as its head coach does.
      await coach.as('assistant')
      const assisted = await coach.pills()
      expect(assisted).to.include.members(['Box score', 'Videos'])
      expect(await coach.page.$('[aria-label="Coach"]')).not.equals(null)
      await coach.as('member')
      const theirs = await coach.pills()
      expect(await coach.page.$('[aria-label="Coach"]')).equals(null)
      expect(theirs).to.include.members(['Box score', 'Videos'])
      // The scorekeeper scores, and coaches nothing.
      await coach.as('scorekeeper')
      await coach.pills()
      expect(await coach.page.$('[aria-label="Score"]')).not.equals(null)
      expect(await coach.page.$('[aria-label="Coach"]')).equals(null)
    },

    'c2-full-screen-header-tabs-and-bar': async ctx => {
      const { fixture, coach } = await setUp(ctx)
      await coach.as('headCoach')
      await coach.coachGame()
      expect(await coach.path()).equals(
        `/games/${fixture.gameId}/coach/${fixture.teams.home}`
      )
      // No app header or navigation: its own header row.
      // On the scene on top: the game's screen stays mounted beneath it.
      expect(
        await coach.page.$('[data-scene-role="top"] [aria-label="Schedule"]')
      ).equals(null)
      const back = await coach.box('[aria-label="Back"]')
      expect(back.x).lessThan(40)
      const team = await coach.page.$eval(
        '[data-testid="Coach header"] [role="heading"]',
        node => {
          const r = node.getBoundingClientRect()
          return {
            text: node.textContent,
            align: getComputedStyle(node).textAlign,
            right: r.right
          }
        }
      )
      expect(team.text).equals('Hosts')
      expect(team.align).equals('right')
      expect(team.right).greaterThan(WIDTH - 40)
      expect(await coach.page.$('[aria-label="Away Team"]')).equals(null)
      expect(await coach.page.$('[aria-label="Home Team"]')).equals(null)
      // The coaching screen's own tabs: the game's are still behind it.
      const tabs = await coach.page.evaluate(() => {
        const pill = document.querySelector('[data-testid="Box Score pill"]')!
        const roster = document.querySelector(
          '[aria-label="Roster"][role="tab"]'
        )!
        return [
          pill,
          ...roster.parentElement!.querySelectorAll('[role="tab"]')
        ].map(node => String(node.getAttribute('aria-label')))
      })
      expect(tabs).deep.equals([
        'Box Score',
        'Roster',
        'Lineup',
        'Defense',
        'Plan'
      ])
      // Box Score is a pill on its own row, above the other four.
      const pill = await coach.box('[data-testid="Box Score pill"]')
      const roster = await coach.box('[aria-label="Roster"][role="tab"]')
      expect(pill.y + pill.height).lessThan(roster.y + 1)
      // The bar, as the scorekeeper's: the round mic in the middle and
      // taller than Save, and left of it the room Cancel takes, as wide as
      // Save, empty while nothing is edited.
      await micAtRest(coach.page)
      const bar = await coach.box('[data-testid="Roster footer bar"]')
      const add = await coach.box('[aria-label="Create Player"]')
      const mic = await coach.box('[data-testid="Roster mic"]')
      const save = await coach.box('[aria-label="Save Rosters"]')
      const room = await coach.box('[data-testid="Roster cancel box"]')
      expect(await coach.page.$('[data-testid="Roster cancel"]')).equals(null)
      expect(await coach.page.$('[data-testid="Roster back"]')).equals(null)
      expect(await coach.text()).includes('Create Player')
      expect(add.x).lessThan(mic.x)
      expect(mic.x + mic.width).lessThan(save.x + 1)
      expect(mic.x + mic.width / 2).closeTo(bar.x + bar.width / 2, 1)
      expect(mic.height).closeTo(save.height + 12, 0.5)
      expect(room.x + room.width).lessThan(mic.x + 1)
      expect(room.width).closeTo(save.width, 1)
      expect(bar.y + bar.height).lessThan(HEIGHT + 1)
    },

    'c3-own-team-first-in-box-score': async ctx => {
      const { fixture, coach } = await setUp(ctx)
      // Two half innings: three batters a side struck out looking.
      await score(ctx, fixture, [
        ...Array.from({ length: 18 }, () => ({ type: 'pitch', call: 'C' })),
        { type: 'gameFlow', kind: 'closePlay' }
      ])
      await coach.as('headCoach')
      await coach.coachGame()
      await coach.tabOn('Box Score')
      await coach.page.waitForFunction(
        () => String(document.body.textContent).includes('Pitching — Visitors'),
        { timeout: 30000 }
      )
      // The box score's own text: the other tabs' lists are in the page too.
      const text = await coach.page.$eval(
        '[data-testid="Roster box score"]',
        node => String(node.textContent)
      )
      const at = (words: string): number => {
        const index = text.indexOf(words)
        expect(index, words).greaterThan(-1)
        return index
      }
      expect(at('Hosts')).lessThan(at('Batting — Hosts'))
      expect(at('Batting — Hosts')).lessThan(at('Pitching — Hosts'))
      expect(at('Pitching — Hosts')).lessThan(at('Batting — Visitors'))
      expect(at('Batting — Visitors')).lessThan(at('Pitching — Visitors'))
      // His whole order: those who came up (Ohtani, Lindor, Alonso), then
      // the six yet to bat, in his order, on empty lines; nobody off the
      // bench. The visitors' the same way.
      const hosts = text.slice(at('Batting — Hosts'), at('Pitching — Hosts'))
      const visitors = text.slice(
        at('Batting — Visitors'),
        at('Pitching — Visitors')
      )
      inOrder(hosts, HOSTS)
      inOrder(visitors, VISITORS)
      // A row reads across the names column and the figures beside it: the
      // empty lines of those yet to bat are noughts with no average, and
      // each side's batting and pitching end with their totals.
      const rows = (await coach.page.$eval(
        '[data-testid="Roster box score"]',
        root =>
          Array.prototype.map.call(
            root.querySelectorAll('[data-testid="frozen-names"]'),
            (column: Element) => {
              const figures =
                column.nextElementSibling!.firstElementChild!.firstElementChild!
              return Array.prototype.map.call(
                column.children,
                (name: Element, index: number) =>
                  String(name.textContent) +
                  String(figures.children[index].textContent)
              )
            }
          )
      )) as string[][]
      const lines = rows.flat()
      expect(lines).includes('Nimmo00000000–')
      expect(lines).includes('Alvarez00000000–')
      // The line score, then each side's batting and pitching.
      for (const table of rows.slice(1))
        expect(table.at(-1)!.startsWith('Totals'), table[1]).equals(true)
      for (const benched of ['Soto', 'Harper', 'Freeman'])
        expect(hosts, benched).not.includes(benched)
      await coach.shot('coach-boxscore.png')
    },

    'c3-whole-order-before-first-pitch': async ctx => {
      const { fixture, coach } = await setUp(ctx)
      await coach.as('headCoach')
      await coach.coachGame()
      await coach.tabOn('Box Score')
      const boxText = async (has: string): Promise<string> => {
        await coach.page.waitForFunction(
          (words: string) =>
            String(
              document.querySelector('[data-testid="Roster box score"]')!
                .textContent
            ).includes(words),
          { timeout: 30000 },
          has
        )
        return await coach.page.$eval(
          '[data-testid="Roster box score"]',
          node => String(node.textContent)
        )
      }
      const text = await boxText('Batting — Hosts')
      const at = (words: string): number => {
        const index = text.indexOf(words)
        expect(index, words).greaterThan(-1)
        return index
      }
      expect(at('Visitors')).lessThan(at('The game has not started'))
      expect(at('Hosts')).lessThan(at('The game has not started'))
      expect(at('The game has not started')).lessThan(at('Batting — Hosts'))
      inOrder(text.slice(at('Batting — Hosts')), HOSTS)
      // Every batter's row, and the totals, all noughts and no average yet.
      // The names stand in a column of their own, beside the figures.
      expect(text.split('00000000–').length - 1).equals(HOSTS.length + 1)
      // Nobody has pitched, and the visitors' order is not the game's yet.
      expect(text).not.includes('Pitching')
      expect(text).not.includes('Batting — Visitors')
      await coach.shot('coach-boxscore-pregame.png')
      // The scorekeeper's session saves both lineups as they stand.
      const { setupOf } = await import('../../../../src/common/scoring/state')
      await score(ctx, fixture, game => [
        { type: 'lineup', kind: 'roster', setup: setupOf(game) }
      ])
      const held = await boxText('Batting — Visitors')
      const hosts = held.indexOf('Batting — Hosts')
      const visitors = held.indexOf('Batting — Visitors')
      expect(hosts).greaterThan(-1)
      expect(hosts).lessThan(visitors)
      inOrder(held.slice(hosts, visitors), HOSTS)
      inOrder(held.slice(visitors), VISITORS)
      expect(held).not.includes('Pitching')
    },

    'c4-saves-lineup-before-game-begins': async ctx => {
      const { fixture, coach } = await setUp(ctx)
      await coach.as('headCoach')
      await coach.coachGame()
      await coach.tap('Lineup', 'tab')
      await coach.page.waitForSelector('[data-roster-target="lineup-0"]')
      // The game holds no lineup for his side yet, but he has edited nothing.
      expect(await coach.saveDisabled()).equals(true)
      await coach.dragAfter(0, 2)
      const mine = await coach.lineup()
      expect(mine.slice(0, 3)).deep.equals(['Lindor', 'Alonso', 'Ohtani'])
      expect(await coach.saveDisabled()).equals(false)
      const orders = await coach.watchLineup()
      // The save is held on its way out for longer than any read behind it
      // takes, so a read that does not wait for it always answers first.
      const sendSave = await coach.holdLineupSaves()
      await coach.tapEnabled('Save Rosters')
      await coach.waitSave(true)
      await sleep(3000)
      const api = await clientAs(ctx, fixture, 'headCoach')
      expect((await api.gameLineups(fixture.gameId)).home.current).equals(null)
      await sendSave()
      expect(await coach.path()).includes('/coach/')
      await coach.tabOn('Lineup')
      expect(await coach.lineup()).deep.equals(mine)
      // Stored, and long enough after it for every read begun around the save
      // to have been drawn: at no frame did the order he replaced come back.
      for (let left = 50; ; left--) {
        const stored = await api.gameLineups(fixture.gameId)
        if (stored.home.current != null) break
        expect(left, 'the lineup was stored').greaterThan(0)
        await sleep(200)
      }
      await sleep(3000)
      expect(await orders()).deep.equals([mine])
      expect(await coach.lineup()).deep.equals(mine)
      // The scorekeeper has it.
      await coach.as('scorekeeper')
      await coach.scoreGame()
      await coach.openRosters()
      expect(await coach.lineup()).deep.equals(mine)
      await coach.tap('Back')
      // Not started by it: still scheduled, not live.
      const game = await (
        await clientAs(ctx, fixture, 'headCoach')
      ).game(fixture.gameId)
      expect(game.status).equals('scheduled')
    },

    'c6-asks-before-leaving-staged-changes': async ctx => {
      const { fixture, coach } = await setUp(ctx)
      await coach.as('headCoach')
      await coach.coachGame()
      await coach.tap('Lineup', 'tab')
      await coach.dragAfter(0, 2)
      const staged = await coach.lineup()
      const asked = async (): Promise<void> => {
        await questionAsked(coach)
      }
      await coach.tap('Back')
      await asked()
      await coach.shot('after-coach-leave.png')
      await coach.tap('Keep editing')
      expect(await coach.path()).includes('/coach/')
      expect(await coach.lineup()).deep.equals(staged)
      // The browser's own Back.
      await coach.m.back()
      await asked()
      await coach.tap('Keep editing')
      await sleep(300)
      expect(await coach.path()).includes('/coach/')
      expect(await coach.lineup()).deep.equals(staged)
      await coach.tap('Back')
      await asked()
      await coach.tap('Discard')
      await coach.page.waitForSelector(
        '[aria-label="Box score"][aria-selected="true"]',
        { timeout: 30000 }
      )
      const url = new URL(await coach.session.web.url())
      expect(url.pathname).equals(`/games/${fixture.gameId}`)
      expect(url.searchParams.get('tab')).equals('boxScore')
      // And the browser's Back, with a change staged, leaves on Discard too.
      await coach.tap('Coach')
      await coach.page.waitForSelector('[aria-label="Save Rosters"]')
      await coach.tap('Lineup', 'tab')
      await coach.dragAfter(0, 2)
      await coach.m.back()
      await asked()
      await coach.tap('Discard')
      await coach.page.waitForSelector(
        '[aria-label="Box score"][aria-selected="true"]',
        { timeout: 30000 }
      )
    },

    // E13: Save from the question leaves once the server has it.
    'c13-save-from-the-leave-question': async ctx => {
      const { fixture, coach } = await setUp(ctx)
      await coach.as('headCoach')
      const client = await clientAs(ctx, fixture, 'headCoach')
      const batters = async (): Promise<number[]> =>
        (
          (await client.gameLineups(fixture.gameId)).home.current?.batters ?? []
        ).map((player: any) => player.gumboId)
      for (const leave of [
        async () => {
          await coach.tap('Back')
        },
        async () => {
          await coach.m.back()
        }
      ]) {
        await coach.coachGame()
        await coach.tap('Lineup', 'tab')
        await coach.page.waitForSelector('[data-roster-target="lineup-0"]')
        await coach.dragAfter(0, 2)
        const mine = await orderShown(coach)
        await leave()
        await questionAsked(coach)
        await coach.tap('Save')
        await coach.page.waitForSelector(
          '[aria-label="Box score"][aria-selected="true"]',
          { timeout: 30000 }
        )
        expect(await coach.path()).equals(`/games/${fixture.gameId}`)
        // The device keeps the save, and sends it behind the screen.
        const end = Date.now() + 15000
        while (
          JSON.stringify(await batters()) !== JSON.stringify(mine) &&
          Date.now() < end
        )
          await rest(300)
        expect(await batters()).deep.equals(mine)
      }
    },

    // The same question, its Save refused: measured, then filmed.
    'c13-refused-from-the-leave-question': async ctx => {
      await refusalMeasured(ctx)
      const seen = await setUp(ctx)
      let stop = async (): Promise<void> => undefined
      await refusalWalk(
        seen,
        async () => {
          stop = await startFilm(ctx, seen.coach.m, 'coach-refusal-motion.mp4')
          await rest()
        },
        async (_, act) => {
          await act()
          await rest()
        }
      )
      await stop()
    },

    'c7-warns-when-scorekeeper-saves-under-him': async ctx => {
      const measured = await setUp(ctx)
      await conflictWalk(
        ctx,
        measured,
        async () => {
          await slowMotion(measured.coach.page)
        },
        async (label, act) => {
          await sampleStep(ctx, measured.coach.page, label, act, {
            // Up with the message as it shrinks away above him, then down to
            // his place once the scorekeeper's order has been read.
            ignore: [/Ohtani$/, '×']
          })
        }
      )
      await measured.coach.session.close()
      const seen = await setUp(ctx)
      let stop = async (): Promise<void> => undefined
      await conflictWalk(
        ctx,
        seen,
        async () => {
          stop = await startFilm(ctx, seen.coach.m, 'message-motion.mp4')
        },
        async (_, act) => {
          await act()
          await rest()
        }
      )
      await stop()
    },

    // The scorekeeper changes only the other team under a coach's edit: first
    // with the game's first save, then once both sides have a record.
    'c14-other-team-no-warning': async ctx => {
      const { fixture, coach } = await setUp(ctx, { observeNetwork: true })
      const { network } = coach.session
      await coach.as('headCoach')
      await coach.coachGame()
      await coach.tap('Lineup', 'tab')
      await coach.page.waitForSelector('[data-roster-target="lineup-0"]')
      await coach.tap('Remove Canha')
      await coach.page.waitForSelector('[aria-label="Remove Canha"]', {
        hidden: true
      })
      const mine = await coach.lineup()
      expect(mine).deep.equals(HOSTS.filter(name => name !== 'Canha'))
      const api = await clientAs(ctx, fixture, 'headCoach')
      expect((await api.gameLineups(fixture.gameId)).home.current).equals(null)
      const visitors = async (): Promise<string[]> =>
        (await api.gameLineups(fixture.gameId)).away.current.batters.map(
          (player: any) =>
            VISITORS.find(name => String(player.name).includes(name))
        )
      let theirs = VISITORS
      for (const nth of ['first', 'second']) {
        await network.settled({ idleMs: 500 })
        const since = await network.mark()
        theirs = [theirs[1], theirs[2], theirs[0], ...theirs.slice(3)]
        await score(ctx, fixture, game => {
          const order = [...game.liveData.boxscore.teams.away.battingOrder]
          order.splice(2, 0, order.shift())
          return [{ type: 'lineup', kind: 'battingOrder', side: 'away', order }]
        })
        const { seq } = await lineupsHeard(
          network,
          since,
          `the ${nth} change was heard`
        )
        await network.settled({ idleMs: 1000 })
        await coach.shot(`opponent-change-${nth}.png`)
        expect(
          await coach.page.$('[data-testid="Roster conflict"]'),
          `a warning after the ${nth} change`
        ).equals(null)
        const reads = await network.exchanges(
          {
            url: `/api/v1/games/${fixture.gameId}/lineups`,
            method: 'GET',
            where: request => request.seq > seq
          },
          { since }
        )
        expect(reads.length, 'reads of the lineups after it').equals(0)
        expect(await coach.lineup()).deep.equals(mine)
        expect(await coach.saveDisabled()).equals(false)
        expect(await visitors()).deep.equals(theirs)
      }
      await coach.tapEnabled('Save Rosters')
      await coach.waitSave(true)
      await network.settled({ idleMs: 1000 })
      const stored = await api.gameLineups(fixture.gameId)
      expect(
        stored.home.current.batters.map((player: any) =>
          HOSTS.find(name => String(player.name).includes(name))
        )
      ).deep.equals(mine)
      expect(await visitors()).deep.equals(theirs)
    },

    // The game's first save puts a team in roster order, and its default is
    // another: both teams' defaults are their roster order with the first two
    // exchanged. The coach's own team, put there by a scorekeeper who was
    // shown its default, warns him. Left there by the visitors' coach, who may
    // not see it, it does not, nor does the scorekeeper's save of the visitors
    // after that, which puts his team back in its default. The visitors, put
    // there by the scorekeeper, do not either.
    'c15-first-save-in-roster-order': async ctx => {
      const { startingSetup } =
        await import('../../../../src/common/scoring/startingSetup')
      for (const first of ['chosen', 'unseen', 'visitors'] as const) {
        const { fixture, coach } = await setUp(ctx, { observeNetwork: true })
        const saver = new Web(
          ctx,
          withReader(await ctx.browser({ width: WIDTH, height: HEIGHT })),
          fixture
        )
        saver.page.setDefaultTimeout(30000)
        try {
          const reader = await clientAs(ctx, fixture, 'scorekeeper')
          const game = await reader.game(fixture.gameId)
          const { sides } = startingSetup(
            game,
            await reader.roster(game.awayTeamId),
            await reader.roster(game.homeTeamId)
          )
          const player = (side: 'away' | 'home', id: number): Player =>
            fixture.players[side].find(({ gumboId }) => gumboId === id)!
          const orders = async (
            side: 'away' | 'home'
          ): Promise<{ byRoster: string[]; byDefault: string[] }> => {
            const { battingOrder, defense } = sides[side]
            const [one, two, ...rest] = battingOrder
            const person = (id: number | null): unknown =>
              id == null
                ? null
                : { gumboId: id, jersey: player(side, id).jersey }
            await stackSql(
              ctx,
              'update teams set default_lineup = $1::jsonb where id = $2',
              [
                JSON.stringify({
                  lineup: {
                    batters: [two, one, ...rest].map(person),
                    defense: Object.fromEntries(
                      Object.entries(defense).map(([position, id]) => [
                        position,
                        person(id)
                      ])
                    )
                  },
                  fromGameId: null,
                  setAt: new Date().toISOString()
                }),
                fixture.teams[side]
              ]
            )
            const names = (ids: number[]): string[] =>
              ids.map(id => player(side, id).name)
            return {
              byRoster: names(battingOrder),
              byDefault: names([two, one, ...rest])
            }
          }
          const { byRoster, byDefault } = await orders('home')
          const visitors = await orders('away')
          const api = await clientAs(ctx, fixture, 'headCoach')
          const stored = async (
            side: 'away' | 'home' = 'home'
          ): Promise<string[] | undefined> =>
            (await api.gameLineups(fixture.gameId))[side].current?.batters.map(
              ({ gumboId }: { gumboId: number }) => player(side, gumboId).name
            )
          await coach.as('headCoach')
          await coach.coachGame()
          await coach.tap('Lineup', 'tab')
          await coach.waitLineup(byDefault)
          await coach.tap('Remove Canha')
          const mine = byDefault.filter(name => name !== 'Canha')
          await coach.waitLineup(mine)
          expect(await stored()).equals(undefined)
          const { network } = coach.session
          /** Somebody else's save, heard on the coach's screen. */
          const heard = async (
            words: string,
            save: () => Promise<void>
          ): Promise<void> => {
            await network.settled({ idleMs: 500 })
            const since = await network.mark()
            await save()
            await lineupsHeard(network, since, `${words} was heard`)
            await network.settled({ idleMs: 1000 })
            expect(await coach.lineup()).deep.equals(mine)
          }
          /** The scorekeeper drags a team's first batter below its second. */
          const scorekeeperSaves = async (
            side: 'away' | 'home',
            [one, two, ...rest]: string[]
          ): Promise<void> => {
            await saver.as('scorekeeper')
            await saver.scoreGame()
            await saver.openRosters()
            if (side === 'away') await saver.tap('Away Team', 'tab')
            await saver.waitLineup([one, two, ...rest])
            await saver.dragAfter(0, 1)
            await saver.waitLineup([two, one, ...rest])
            await saver.tapEnabled('Save Rosters')
            await saver.page.waitForSelector('[aria-label="Save Rosters"]', {
              hidden: true
            })
          }
          const notWarned = async (): Promise<void> => {
            expect(
              await coach.page.$('[data-testid="Roster conflict"]')
            ).equals(null)
          }
          if (first === 'chosen') {
            await heard('the first save', async () => {
              await scorekeeperSaves('home', byDefault)
            })
            expect(await stored()).deep.equals(byRoster)
            await coach.shot('first-save-chosen-roster-order.png')
            await coach.page.waitForSelector('[data-testid="Roster conflict"]')
            await coach.tap('Cancel')
            await coach.waitLineup(byRoster)
            expect(await stored()).deep.equals(byRoster)
            continue
          }
          if (first === 'unseen') {
            await heard('the first save', async () => {
              await saver.as('awayCoach')
              await saver.coachGame()
              await swapLastBatters(saver.page, async label => {
                await saver.tap(label)
              })
              await saver.tapEnabled('Save Rosters')
              await saver.waitSave(true)
            })
            expect(await stored()).deep.equals(byRoster)
            await coach.shot('first-save-unseen-roster-order.png')
            await notWarned()
            const theirs = (await stored('away'))!
            await heard('the scorekeeper’s save', async () => {
              await scorekeeperSaves('away', theirs)
            })
            expect(await stored()).deep.equals(byDefault)
            await coach.shot('second-save-back-to-default.png')
          } else {
            await heard('the first save', async () => {
              await scorekeeperSaves('away', visitors.byDefault)
            })
            expect(await stored('away')).deep.equals(visitors.byRoster)
            expect(await stored()).deep.equals(byDefault)
            await coach.shot('first-save-visitors-to-roster-order.png')
          }
          await notWarned()
          await coach.tapEnabled('Save Rosters')
          await coach.waitSave(true)
          await network.settled({ idleMs: 1000 })
          expect(await stored()).deep.equals(mine)
        } finally {
          await coach.session.close()
          await saver.session.close()
        }
      }
    },

    // E7: nothing edited, the coach's bar is Save Rosters, dark, and the
    // microphone once the server says it dictates.
    'c11-clean-footer-has-no-cancel': async ctx => {
      await footerMeasured(ctx)
      const seen = await setUp(ctx, { holdHealth: true })
      let stop = async (): Promise<void> => undefined
      await footerWalk(
        seen,
        async () => {
          stop = await startFilm(ctx, seen.coach.m, 'coach-footer-motion.mp4')
          await rest()
        },
        async (_, act) => {
          await act()
          await rest()
        },
        async () => undefined
      )
      await stop()
    },

    // E8: the visitors' coach, who cannot see the coach's team, saves first
    // and leaves its side in roster order. The coach's own default waits for
    // his save, but is no edit of his to cancel.
    'c12-own-default-can-be-saved': async ctx => {
      for (const differs of [true, false]) {
        const { fixture, coach } = await setUp(ctx)
        try {
          const home = fixture.teams.home
          // His default is not there yet: the visitors' save is to leave roster
          // order, whatever he has.
          await coach.as('awayCoach')
          await coach.coachGame()
          await swapLastBatters(coach.page, async label => {
            await coach.tap(label)
          })
          await coach.tapEnabled('Save Rosters')
          await coach.waitSave(true)
          // The team's default, made of what the save left on its side.
          const client = await clientAs(ctx, fixture, 'headCoach')
          const stored = async (): Promise<any> =>
            (await client.gameLineups(fixture.gameId)).home.current
          const until = Date.now() + 15000
          while ((await stored()) == null && Date.now() < until)
            await sleep(300)
          const left = await stored()
          const rosterOrder: number[] = left.batters.map(
            (player: any) => player.gumboId
          )
          const person = (
            player: { gumboId: number; jersey: string } | null
          ): unknown =>
            player == null
              ? null
              : { gumboId: player.gumboId, jersey: player.jersey }
          const batters: unknown[] = left.batters.map(person)
          if (differs) batters.splice(1, 0, batters.shift())
          await stackSql(
            ctx,
            'update teams set default_lineup = $1::jsonb where id = $2',
            [
              JSON.stringify({
                lineup: {
                  batters,
                  defense: Object.fromEntries(
                    Object.entries(left.defense).map(([position, player]) => [
                      position,
                      person(player as never)
                    ])
                  )
                },
                fromGameId: null,
                setAt: new Date().toISOString()
              }),
              home
            ]
          )
          const his = differs
            ? [rosterOrder[1], rosterOrder[0], ...rosterOrder.slice(2)]
            : rosterOrder
          await coach.as('headCoach')
          await coach.coachGame()
          await coach.tap('Lineup', 'tab')
          await coach.page.waitForSelector('[data-roster-target="lineup-0"]')
          await coach.m.waitForAnimationToEnd()
          expect(await orderShown(coach)).deep.equals(his)
          expect((await coachFooter(coach)).left).equals('nothing')
          expect(await coach.saveDisabled()).equals(!differs)
          if (!differs) continue
          await coach.shot('after-coach-own-default.png')
          await coach.tapEnabled('Save Rosters')
          await coach.waitSave(true)
          await coach.as('scorekeeper')
          await coach.scoreGame()
          await coach.openRosters()
          expect(await orderShown(coach)).deep.equals(his)
        } finally {
          await coach.session.close()
        }
      }
    },

    'c8-keeps-staged-change-refused-mid-play': async ctx => {
      const { fixture, coach } = await setUp(ctx)
      // The scorekeeper has a ball in play, waiting for its result.
      await score(ctx, fixture, [
        { type: 'pitch', call: 'B' },
        { type: 'ballInPlay', contact: 'swing' }
      ])
      await coach.as('headCoach')
      await coach.coachGame()
      await coach.tap('Lineup', 'tab')
      await coach.page.waitForSelector('[data-roster-target="lineup-0"]')
      const served = await coach.lineup()
      await coach.dragAfter(0, 2)
      const staged = await coach.lineup()
      expect(staged).not.deep.equals(served)
      const client = await clientAs(ctx, fixture, 'headCoach')
      const before = (await client.gameLineups(fixture.gameId)).home.current
      const orders = await coach.watchLineup()
      await coach.tapEnabled('Save Rosters')
      await coach.page.waitForFunction(
        () =>
          String(document.body.textContent).includes(
            'Finish the current play first'
          ),
        { timeout: 30000 }
      )
      // Kept as saved on the screen, and held for the coach to send again or
      // drop, as on the phone (Intake 9 of #358); the server's is unchanged.
      // Long enough after the refusal for any read it began to be drawn: at
      // no frame did the server's order come back over his.
      await sleep(3000)
      expect(await orders()).deep.equals([staged])
      await coach.waitLineup(staged)
      expect(
        (await client.gameLineups(fixture.gameId)).home.current
      ).deep.equals(before)
      await coach.heldThenServerCopy('Finish the current play first')
      expect(
        (await client.gameLineups(fixture.gameId)).home.current
      ).deep.equals(before)
      // Given up, his order goes, and the screen shows the server's.
      await coach.coachGame()
      await coach.tap('Lineup', 'tab')
      await coach.waitLineup(served)
    }
  }
})
