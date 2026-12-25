import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/* eslint-disable @typescript-eslint/prefer-optional-chain --
   The functions puppeteer runs in the page are transpiled by sucrase, which
   turns ?. and ?? into helpers the page does not have. */
import { expect } from 'chai'

import { dictationModelOf } from '../../../../src/common/api'
import {
  GAME_SOCKET_PROTOCOL,
  PROTOCOL_HEADER
} from '../../../../src/common/gameSocket'
import { SCORING_FEATURES } from '../../../../src/common/scoring/actions'
import { ONE_CATEGORY_AT_A_TIME } from '../../../../src/common/scoring/rosterCommands'
import { SCORING_FEATURE_HEADER } from '../../../../src/common/scoring/teamRecord'
import { tool } from '../../../../src/test/fakeAnthropic'
import type { FixtureManifest } from '../../../core/fixtures'
import { BlockedError, HarnessError } from '../../../core/result'
import type { HarnessContext, WebSession } from '../../../core/spec'
import type { Page } from '../../../core/web'
import { toWire } from '../../../faults/standIns'
import { clearSignInLimits, stackSql } from '../../../rigs/coach/coachApp'
import { fakeMicrophone } from '../../../rigs/fakeMicrophone'
import { withReader } from '../../../rigs/readerSession'
import {
  installRequestWatch,
  openLines,
  requestsNow
} from '../../../rigs/requestWatch'
import { dragLineupRow } from '../../../rigs/rosterDrag'
import { rosterPane } from '../../../rigs/rosterPane'
import { maestroPage, playClip } from '../../../rigs/scoring/maestroPage'
import { micAtRest } from '../../../rigs/scoring/rosterFooter'
import { tapPoint } from '../../../rigs/tapPoint'

/**
 * The roster screen and lineup dictation end to end, as the scorekeeper, in
 * the runner's Chrome at an iPhone's 402×874, against the stack: its API,
 * its web build and the `lineup-game` world, which every scenario seeds
 * afresh, so none sees another's saves. Two specs run it: the roster
 * screen's own scenarios (`roster-screen.e2e.ts`), and the dictated ones
 * (`dictated-changes.e2e.ts`), which need the stack's real recogniser and
 * model.
 *
 * The dictation scenarios play clips from `src/app/scoring/fixtures/audio`
 * into the page's microphone (`fakeMicrophone`): R into the roster screen's,
 * S into the scoring screen's. Every sentence names the default model,
 * Claude Haiku 5.5, which the API must offer.
 *
 * Each scenario is one of the legacy suite's tests, run with its `before`
 * and `after` around it: `lineupScreen(ctx)` builds the suite on the
 * scenario's own context, and `runLineupScenario` runs one test of it.
 */
const WIDTH = 402
const HEIGHT = 874
const CLIPS = join(__dirname, '../../../../src/app/scoring/fixtures/audio')
/** The away lineup `setThisLineup.wav` says, in order. */
const NINE = [
  'Betts',
  'Springer',
  'Judge',
  'Altuve',
  'Bregman',
  'Alvarez',
  'Tucker',
  'Garcia',
  'Pena'
]
const clip = (name: string): string =>
  readFileSync(join(CLIPS, `${name}.wav`)).toString('base64')

interface Box {
  x: number
  y: number
  width: number
  height: number
  right: number
  bottom: number
}

/**
 * For the open page, before it listens: a silent microphone, and every
 * dictation frame both ways kept on `window.__dictation`. The app opens the
 * microphone and the dictation socket only when it is asked to listen.
 */
const STAND_INS = `(${fakeMicrophone.toString()})('');
(() => {
  const heard = { sent: [], received: [] }
  window.__dictation = heard
  const Native = window.WebSocket
  const json = data => {
    try {
      return JSON.parse(String(data))
    } catch {
      return null
    }
  }
  class Watched extends Native {
    constructor(url, protocols) {
      super(url, protocols)
      if (!String(url).endsWith('/dictation')) return
      this.addEventListener('message', event => {
        heard.received.push(json(event.data))
      })
    }
    send(data) {
      if (typeof data === 'string' && this.url.endsWith('/dictation'))
        heard.sent.push(json(data))
      super.send(data)
    }
  }
  window.WebSocket = Watched
})();`

/** What `stopRecording` says it wrote, or the name it was asked for. */
function recordingOf(result: unknown, name: string): string {
  const data = (result as { data?: unknown } | null)?.data
  return typeof data === 'string' && data !== ''
    ? data
    : `recordings/${name}.mp4`
}

/**
 * Starts maestro-d's recording of the screen, kept as `<name>.mp4` once
 * stopped; where the browser cannot be recorded the run says so and goes
 * on without it.
 */
async function startRecording(
  ctx: HarnessContext,
  m: any,
  name: string
): Promise<{ stop: () => Promise<void> } | undefined> {
  try {
    await m.startRecording({ path: name })
  } catch (error) {
    ctx.degrade(`no recording of ${name}: ${String(error)}`)
    return undefined
  }
  return {
    stop: async () => {
      const stopped = await m.stopRecording({ path: name })
      writeFileSync(
        ctx.artifact(`${name}.mp4`),
        await m.artifact(recordingOf(stopped, name))
      )
    }
  }
}

/** The stored courtesy runner and the away order, as the API has them. */
async function storedLog(
  ctx: HarnessContext,
  api: string,
  gameId: string,
  token: string,
  file: string
): Promise<void> {
  const read = async (path: string): Promise<any> =>
    await (
      await fetch(`${api}/games/${gameId}/${path}`, {
        headers: {
          cookie: `ts_session=${encodeURIComponent(token)}`,
          // The records this checkout's app reads, and its protocol: the
          // events read is refused to an older app's.
          [SCORING_FEATURE_HEADER]: SCORING_FEATURES,
          [PROTOCOL_HEADER]: String(GAME_SOCKET_PROTOCOL)
        }
      })
    ).json()
  const events = await read('events')
  const runners = [
    ...events.plays.flatMap((play: any) => play.gumbo.playEvents),
    ...(events.currentPlay?.playEvents ?? [])
  ]
    .filter((event: any) => event.details?.eventType === 'ts_courtesy_runner')
    .map((event: any) => ({
      type: event.type,
      eventType: event.details.eventType,
      event: event.details.event,
      description: event.details.description,
      player: event.player,
      replacedPlayer: event.replacedPlayer,
      runnerEntries: (event.runners ?? []).length
    }))
  const lineups = await read('lineups')
  const order = {
    away: {
      start: lineups.away.start.batters.map((batter: any) => batter.name),
      current: lineups.away.current.batters.map((batter: any) => batter.name),
      changes: lineups.away.changes.length
    }
  }
  writeFileSync(
    file,
    `$ GET /games/${gameId}/events: the courtesy runners\n${JSON.stringify(runners, null, 2)}\n` +
      `$ GET /games/${gameId}/lineups: the away order\n${JSON.stringify(order, null, 2)}\n`
  )
}

/** A legacy test's title as a scenario name: its ids, then its first words. */
export function scenarioOf(title: string): string {
  return title
    .toLowerCase()
    .replace(/’/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .split('-')
    .filter(word => word !== '')
    .slice(0, 8)
    .join('-')
}

export interface Suite {
  tests: Map<string, () => Promise<void>>
  befores: Array<() => Promise<void>>
  afters: Array<() => Promise<void>>
}

/** The roster screen's suite, on one scenario's context. */
export function lineupScreen(ctx: HarnessContext): Suite {
  const suite: Suite = { tests: new Map(), befores: [], afters: [] }
  const it = (title: string, test: () => Promise<void>): void => {
    suite.tests.set(scenarioOf(title), test)
  }
  const before = (step: () => Promise<void>): void => {
    suite.befores.push(step)
  }
  const after = (step: () => Promise<void> | void): void => {
    suite.afters.push(async () => {
      await step()
    })
  }
  const lines: string[] = []
  const log = (line: string): void => {
    lines.push(line.trim())
  }
  after(() => {
    writeFileSync(ctx.artifact('lineup-dictation.log'), lines.join('\n') + '\n')
  })
  const APP = ctx.stack.origin
  const API = `${APP}/api/v1`
  /** The dictation models this stack's API offers, from its health answer. */
  const offeredModels = async (): Promise<string[]> =>
    (
      (await (await fetch(`${API}/health`)).json()) as {
        dictationModels: string[]
      }
    ).dictationModels
  let session: WebSession
  let page: Page
  let token: string
  /** The world `before` seeded, and its scorekeeper, who is signed in. */
  let first: FixtureManifest | undefined
  let scorekeeper: { userId: string; email: string; password: string }
  let handedFirst = false

  /**
   * A new game, its rosters and the people who use it: the `lineup-game`
   * world. The first is the one the scorekeeper signed in from; each later
   * one gives that scorekeeper his role on both its teams, as
   * `npm run lineup-fixture` gave the same people their roles on each game
   * it made.
   */
  const lineupFixture = async (): Promise<{
    gameId: string
    users: { scorekeeper: { email: string } }
  }> => {
    let world = first!
    if (handedFirst) {
      world = await ctx.fixture('lineup-game')
      const { makeId } = await import('../../../../src/common/ids')
      for (const team of [world.ids.homeTeam, world.ids.awayTeam]) {
        await stackSql(
          ctx,
          "insert into memberships (id, user_id, team_id, role) values ($1, $2, $3, 'member')",
          [makeId('membership'), scorekeeper.userId, team]
        )
        await stackSql(
          ctx,
          "insert into scope_roles (id, user_id, scope_type, scope_id, role) values ($1, $2, 'team', $3, 'scorekeeper')",
          [makeId('scopeRole'), scorekeeper.userId, team]
        )
      }
    }
    handedFirst = true
    return {
      gameId: world.ids.game,
      users: { scorekeeper: { email: scorekeeper.email } }
    }
  }

  before(async function () {
    first = await ctx.fixture('lineup-game')
    scorekeeper = first.accounts.scorekeeper
    const { signInTestAccount } =
      await import('../../../../src/test/passwordFixtures')
    token = await signInTestAccount(API, scorekeeper)
    await clearSignInLimits(ctx)
    session = withReader(await ctx.browser({ width: WIDTH, height: HEIGHT }))
    page = maestroPage(session.page, session.m)
    page.setDefaultTimeout(30000)
    await session.m.openLink({ link: `${APP}/` })
    await ctx.signIn('scorekeeper', session.m)
  })

  const box = async (selector: string): Promise<Box> => {
    await page.waitForSelector(selector)
    return await page.$eval(selector, node => {
      const r = node.getBoundingClientRect()
      return {
        x: r.x,
        y: r.y,
        width: r.width,
        height: r.height,
        right: r.right,
        bottom: r.bottom
      }
    })
  }
  const tap = async (label: string, role?: string): Promise<void> => {
    const css =
      role == null
        ? `[aria-label="${label}"]:not([aria-hidden="true"] *)`
        : `[aria-label="${label}"][role="${role}"]:not([aria-hidden="true"] *)`
    await page.waitForSelector(css)
    await session.m.tapOn({ css, timeout: 15000 })
    if (role === 'tab') await rosterPane(page, label)
  }
  const shot = async (name: string): Promise<void> => {
    await session.m.waitForAnimationToEnd()
    await session.m.takeScreenshot({ path: ctx.artifact(name) })
  }
  const saveDisabled = async (): Promise<boolean> =>
    await page.$eval(
      '[aria-label="Save Rosters"]',
      node => node.getAttribute('aria-disabled') === 'true'
    )
  const waitSave = async (disabled: boolean): Promise<void> => {
    await page.waitForFunction(
      disabled =>
        document
          .querySelector('[aria-label="Save Rosters"]')!
          .getAttribute('aria-disabled') === (disabled ? 'true' : null),
      { timeout: 10000 },
      disabled
    )
  }
  /** The batting order shown, as each row's text, once its fades are over. */
  const lineup = async (): Promise<string[]> => {
    await session.m.waitForAnimationToEnd()
    return await page.$$eval(
      '[data-roster-target^="lineup-"][data-roster-player]',
      nodes => nodes.map(node => String(node.textContent))
    )
  }
  /** The names on the roster column or grid beside the lineup or field. */
  const bench = async (): Promise<string[]> => {
    await session.m.waitForAnimationToEnd()
    return await page.$$eval(
      '[data-roster-target="roster"] [data-roster-player]',
      nodes => nodes.map(node => String(node.textContent))
    )
  }
  /** The scoring screen for this game, its help dismissed. */
  const scoreGame = async (gameId: string): Promise<void> => {
    await page.goto(`${APP}/games/${gameId}/score`, {
      waitUntil: 'domcontentloaded'
    })
    // A silent microphone the R scenarios play their clips into, and every
    // dictation frame both ways, for what the API was asked and answered.
    await page.evaluate(`(() => { ${STAND_INS}; return true })()`)
    await page.waitForSelector('[aria-label="Open scoring menu"]', {
      timeout: 60000
    })
    // For `waitSaved`: every save it waits for is made on the page now up.
    await page.evaluate(installRequestWatch)
    for (const label of ['OK', 'Close'])
      if ((await page.$(`[aria-label="${label}"]`)) != null) await tap(label)
  }
  const openRosters = async (
    side?: 'Away Team' | 'Home Team'
  ): Promise<void> => {
    await tap('Open scoring menu')
    await tap('Set Team Rosters')
    await page.waitForSelector('[aria-label="Save Rosters"]', {
      timeout: 30000
    })
    // The editor is drawn as the sheet starts to rise, over the game this
    // screen holds: a tap waits for the sheet to come to rest.
    await session.m.waitForAnimationToEnd()
    if (side != null) await tap(side, 'tab')
  }
  /** Closes the sheet, which holds no change, with its Back. */
  const closeRosters = async (): Promise<void> => {
    await tap('Back')
    await page.waitForSelector('[aria-label="Save Rosters"]', { hidden: true })
  }
  const dragRow = async (
    source: string,
    target: string,
    edge: 'before' | 'after'
  ): Promise<void> => {
    await dragLineupRow(session.m, page, source, target, edge)
  }

  it('E1: labels the tabs Roster, Lineup and Defense over a bar of Back, a round mic and a dim Save, Create Player the last roster row', async function () {
    const fixture = await lineupFixture()
    await scoreGame(fixture.gameId)
    await openRosters('Home Team')
    await micAtRest(page)
    const tabs = await page.$$eval('[role="tab"]', nodes =>
      nodes.map(node => node.getAttribute('aria-label'))
    )
    expect(tabs).deep.equals([
      'Away Team',
      'Home Team',
      'Roster',
      'Lineup',
      'Defense'
    ])
    for (const label of ['Roster', 'Lineup', 'Defense'])
      expect(
        await page.$eval(`[aria-label="${label}"]`, node => node.textContent)
      ).equals(label)
    for (const tab of ['Roster', 'Lineup', 'Defense']) {
      await tap(tab, 'tab')
      await page.waitForSelector(`[aria-label="${tab}"][aria-selected="true"]`)
      // Create Player is the Roster tab's last row, not the bar's (develop
      // c86e67394): the bar is Back, the mic and Save Rosters.
      if (tab === 'Roster')
        expect(
          await page.$eval('[aria-label="Create Player"]', node => ({
            text: node.textContent,
            inList: node.closest('[data-testid="Edit roster players"]') != null
          }))
        ).deep.equals({ text: 'Create Player›', inList: true })
      expect(
        await page.$eval(
          '[data-testid="Roster footer bar"]',
          node => node.textContent
        )
      ).not.includes('Create Player')
      const bar = await box('[data-testid="Roster footer bar"]')
      const mic = await box('[data-testid="Roster mic"]')
      const save = await box('[aria-label="Save Rosters"]')
      const back = await box('[data-testid="Roster back"]')
      // Round, centred, and twelve points taller than Save Rosters.
      expect(mic.width).closeTo(mic.height, 0.5)
      expect(
        await page.$eval(
          '[data-testid="Roster mic"]',
          node => getComputedStyle(node).borderTopLeftRadius
        )
      ).equals(`${mic.width / 2}px`)
      expect(mic.x + mic.width / 2).closeTo(bar.x + bar.width / 2, 1)
      expect(mic.height).closeTo(save.height + 12, 0.5)
      expect(await saveDisabled()).equals(true)
      expect(
        Number(
          await page.$eval('[aria-label="Save Rosters"]', node => {
            // What dims it is a view around it.
            let drawn = 1
            for (
              let over: Element | null = node;
              over != null;
              over = over.parentElement
            )
              drawn *= Number(getComputedStyle(over).opacity)
            return drawn
          })
        )
      ).lessThan(1)
      // Back sits in the bar, left of the mic, on Save Rosters' row.
      expect(back.y).at.least(bar.y - 0.5)
      expect(back.bottom).at.most(bar.bottom + 0.5)
      expect(back.x + back.width).at.most(mic.x + 0.5)
      expect(back.y + back.height / 2).closeTo(save.y + save.height / 2, 4)
      expect(back.bottom).at.most(HEIGHT)
      expect(await page.$('[data-testid="Roster cancel"]')).equals(null)
      if (tab === 'Lineup') await shot('roster-lineup-after.png')
      if (tab === 'Defense') await shot('roster-defense-after.png')
    }
    await tap('Back')
  })

  it('E2: lights Save Rosters for a moved batter, dims it when he is moved back, and keeps a saved order', async function () {
    const fixture = await lineupFixture()
    await scoreGame(fixture.gameId)
    await openRosters('Home Team')
    await tap('Lineup', 'tab')
    const original = await lineup()
    expect(original[0]).includes('Ohtani')
    await dragRow(
      '[data-roster-target="lineup-0"]',
      '[data-roster-target="lineup-2"]',
      'after'
    )
    await waitSave(false)
    const moved = await lineup()
    expect(moved[2]).includes('Ohtani')
    expect(moved[0]).includes('Lindor')
    await shot('roster-save-dirty.png')
    await dragRow(
      '[data-roster-target="lineup-2"]',
      '[data-roster-target="lineup-0"]',
      'before'
    )
    await waitSave(true)
    expect((await lineup()).map(row => row.replace(/^\d+\. /, ''))).deep.equals(
      original.map(row => row.replace(/^\d+\. /, ''))
    )
    await dragRow(
      '[data-roster-target="lineup-0"]',
      '[data-roster-target="lineup-2"]',
      'after'
    )
    await waitSave(false)
    const saved = await lineup()
    await tap('Save Rosters')
    await page.waitForSelector('[aria-label="Save Rosters"]', { hidden: true })
    // Saved to the server: a fresh page reads it back.
    await waitSaved()
    await scoreGame(fixture.gameId)
    await openRosters('Home Team')
    await tap('Lineup', 'tab')
    expect(await lineup()).deep.equals(saved)
    expect(await saveDisabled()).equals(true)
    await closeRosters()
    // Saved before the game, when nobody is due: the new leadoff, not
    // Ohtani, bats first once the visitors' half is over.
    const scoreboardSays = async (text: string): Promise<void> => {
      await page.waitForFunction(
        text =>
          String(
            document
              .querySelector('[aria-label*=" balls "]')!
              .getAttribute('aria-label')
          ).includes(text),
        { timeout: 30000 },
        text
      )
    }
    const tapEnabled = async (label: string): Promise<void> => {
      await page.waitForFunction(
        label => {
          const node = document.querySelector(`[aria-label="${label}"]`)
          return node != null && node.getAttribute('aria-disabled') !== 'true'
        },
        { timeout: 30000 },
        label
      )
      await tap(label)
    }
    await scoreboardSays('Batter Judge ')
    for (let i = 0; i < 3; i++) await tapEnabled('Called Strike')
    await scoreboardSays('1 outs')
    await page.waitForFunction(
      () => {
        const ball = document.querySelector('[aria-label="Ball"]')
        return ball != null && ball.getAttribute('aria-disabled') !== 'true'
      },
      { timeout: 30000 }
    )
    await tap('Open scoring menu')
    await tapEnabled('End Half Inning')
    await tapEnabled('Confirm End Half Inning')
    await scoreboardSays('Bottom 1st')
    await scoreboardSays('Batter Lindor ')
  })

  it('E3: builds the lineup by dragging from the roster, reordering and removing, and keeps it', async function () {
    const fixture = await lineupFixture()
    await scoreGame(fixture.gameId)
    await openRosters('Away Team')
    await tap('Lineup', 'tab')
    expect((await bench()).join()).includes('Betts')
    await dragRow(
      '[data-roster-target="roster"] [data-roster-player]:first-child',
      '[data-roster-target="lineup-2"]',
      'before'
    )
    let rows = await lineup()
    expect(rows).length(10)
    const dragged = rows[2].replace(/^3\. /, '')
    expect(await bench()).not.includes(dragged)
    await dragRow(
      '[data-roster-target="lineup-1"]',
      '[data-roster-target="lineup-0"]',
      'before'
    )
    rows = await lineup()
    expect(rows[0]).includes('Altuve')
    expect(rows[1]).includes('Judge')
    expect(rows[2]).includes(dragged)
    await tap('Remove Bregman')
    rows = await lineup()
    expect(rows.join()).not.includes('Bregman')
    expect((await bench()).join()).includes('Bregman')
    const kept = await lineup()
    await waitSave(false)
    await tap('Save Rosters')
    await page.waitForSelector('[aria-label="Save Rosters"]', { hidden: true })
    // The save is queued and sent behind the sheet, and a tab's queue is
    // gone once the page reloads: it reaches the server first.
    await waitSaved()
    await scoreGame(fixture.gameId)
    await openRosters('Away Team')
    await tap('Lineup', 'tab')
    expect(await lineup()).deep.equals(kept)
    expect((await bench()).join()).includes('Bregman')
    await tap('Back')
  })

  it('E4: places a bench player at short, clears center and moves a fielder, and keeps the field', async function () {
    const fixture = await lineupFixture()
    await scoreGame(fixture.gameId)
    await openRosters('Home Team')
    await tap('Defense', 'tab')
    const slot = async (position: string): Promise<string> =>
      await page.$eval(`[data-roster-target="defense-${position}"]`, node =>
        String(node.textContent)
      )
    const drop = async (name: string, position: string): Promise<void> => {
      const source = await page.$$eval(
        '[data-roster-target="roster"] [data-roster-player]',
        (nodes, name) =>
          nodes.findIndex(node => String(node.textContent).includes(name)),
        name
      )
      expect(source, name).at.least(0)
      const from = await page.$$eval(
        '[data-roster-target="roster"] [data-roster-player]',
        (nodes, index) => {
          // A card lifts at once from its grip; pressed elsewhere it waits,
          // and a move first scrolls the list (develop d09de6a09).
          // No `??` here: page code cannot reach Sucrase's helper.
          let grip: Element = nodes[index]
          const found = grip.querySelector('[data-roster-grip]')
          if (found !== null) grip = found
          const r = grip.getBoundingClientRect()
          return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
        },
        source
      )
      const to = await box(`[data-roster-target="defense-${position}"]`)
      await page.mouse.move(from.x, from.y)
      await page.mouse.down()
      await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, {
        steps: 12
      })
      await new Promise(resolve => setTimeout(resolve, 200))
      await page.mouse.up()
      await page.waitForFunction(
        (position, name) =>
          String(
            document.querySelector(
              `[data-roster-target="defense-${position}"]`
            )!.textContent
          ).includes(name),
        { timeout: 10000 },
        position,
        name
      )
    }
    // Who leaves a position or the bench fades out where he was.
    const emptied = async (position: string, name: string): Promise<void> => {
      await page.waitForFunction(
        (css, name) =>
          !String(document.querySelector(css)!.textContent).includes(name),
        { timeout: 10000 },
        `[data-roster-target="defense-${position}"]`,
        name
      )
    }
    const left = async (name: string): Promise<void> => {
      await page.waitForFunction(
        name =>
          Array.from(
            document.querySelectorAll(
              '[data-roster-target="roster"] [data-roster-player]'
            )
          ).every(node => !String(node.textContent).includes(name)),
        { timeout: 10000 },
        name
      )
    }
    expect(await slot('SS')).includes('Marte')
    await drop('Soto', 'SS')
    expect(await slot('SS')).includes('Soto')
    expect((await bench()).join()).includes('Marte')
    await left('Soto')
    expect(await slot('CF')).includes('Canha')
    await tap('Clear CF')
    await emptied('CF', 'Canha')
    expect((await bench()).join()).includes('Canha')
    // The center fielder taken off now plays left, and center stays empty.
    await drop('Canha', 'LF')
    expect(await slot('LF')).includes('Canha')
    await emptied('CF', 'Canha')
    await left('Canha')
    expect((await bench()).join()).includes('Escobar')
    await waitSave(false)
    await tap('Save Rosters')
    await page.waitForSelector('[aria-label="Save Rosters"]', { hidden: true })
    // Sent before the page reloads, which empties a tab's queue.
    await waitSaved()
    await scoreGame(fixture.gameId)
    await openRosters('Home Team')
    await tap('Defense', 'tab')
    expect(await slot('SS')).includes('Soto')
    expect(await slot('LF')).includes('Canha')
    expect(await page.$('[aria-label="Assign CF"]')).not.equals(null)
    await tap('Back')
  })

  it('E5: keeps the bar inside the screen, clear of the lists and of itself, on every tab and under the player sheet', async function () {
    const fixture = await lineupFixture()
    await scoreGame(fixture.gameId)
    await openRosters('Home Team')
    await micAtRest(page)
    const inside = (b: Box): void => {
      expect(b.x).at.least(-0.5)
      expect(b.y).at.least(-0.5)
      expect(b.right).at.most(WIDTH + 0.5)
      expect(b.bottom).at.most(HEIGHT + 0.5)
    }
    const apart = (a: Box, b: Box): void => {
      expect(a.right <= b.x + 0.5 || b.right <= a.x + 0.5).equals(true)
    }
    const lists: Record<string, string[]> = {
      Roster: ['[data-testid="Edit roster players"]'],
      Lineup: [
        '[aria-label="Roster players"]',
        '[aria-label="Batting lineup"]'
      ],
      Defense: ['[aria-label="Roster players"]']
    }
    for (const tab of ['Roster', 'Lineup', 'Defense']) {
      await tap(tab, 'tab')
      await page.waitForSelector(`[aria-label="${tab}"][aria-selected="true"]`)
      await new Promise(resolve => setTimeout(resolve, 300))
      const footer = await box('[data-testid="Roster footer"]')
      inside(footer)
      // The bar is Back, the mic and Save Rosters; Create Player is the
      // Roster list's last row, which scrolls (develop c86e67394).
      const mic = await box('[data-testid="Roster mic"]')
      const save = await box('[aria-label="Save Rosters"]')
      const back = await box('[data-testid="Roster back"]')
      for (const each of [mic, save, back]) inside(each)
      apart(back, mic)
      apart(mic, save)
      apart(back, save)
      for (const css of lists[tab]) {
        // Not the Lineup a Lineup -> Defense change leaves fading out.
        const selector = `${css}:not([aria-hidden="true"] *)`
        const list = await box(selector)
        // The list ends above the bar, and scrolls under it rather than
        // running into it.
        expect(list.bottom, `${tab} ${selector}`).at.most(footer.y + 0.5)
        const overflow = await page.$eval(selector, node => {
          const style = getComputedStyle(node)
          return style.overflowY
        })
        expect(['auto', 'scroll']).includes(overflow)
      }
    }
    // The loop ends on Defense, where the roster list is not drawn.
    await tap('Roster', 'tab')
    await session.m.evalBrowserScript({
      script:
        'document.querySelector(\'[aria-label="Create Player"]\').scrollIntoView({ block: "center" }); return true'
    })
    await tap('Create Player')
    await page.waitForSelector('[aria-label="First Name"]')
    await new Promise(resolve => setTimeout(resolve, 500))
    // The sheet on top: the last drawn, and what is in it.
    const { entry, controls, close } = await page.$$eval(
      '[data-testid="Scoring sheet"]',
      sheets => {
        const boxOf = (
          node: Element
        ): {
          x: number
          y: number
          width: number
          height: number
          right: number
          bottom: number
        } => {
          const r = node.getBoundingClientRect()
          return {
            x: r.x,
            y: r.y,
            width: r.width,
            height: r.height,
            right: r.right,
            bottom: r.bottom
          }
        }
        const top = sheets[sheets.length - 1]
        const cancel = top.querySelector('[aria-label="Cancel"]')!
        return {
          entry: boxOf(top),
          controls: Array.from(
            top.querySelectorAll(
              '[aria-label="Create Player"], [aria-label="Cancel"]'
            )
          ).map(boxOf),
          close: boxOf(cancel)
        }
      }
    )
    inside(entry)
    expect(controls.length).at.least(2)
    for (const control of controls) inside(control)
    inside(await box('[data-testid="Roster footer"]'))
    await session.m.tapOnPoint(
      tapPoint({
        x: close.x + close.width / 2,
        y: close.y + close.height / 2
      })
    )
    await page.waitForSelector('[aria-label="First Name"]', { hidden: true })
    expect(await page.$('[data-testid="Roster back"]')).not.equals(null)
    await tap('Back')
  })

  /** The roster screen's own microphone, not the scoring screen's under it. */
  const ROSTER_MIC = '[data-testid="Roster mic"] [aria-label="Dictation"]'
  /** The scoring screen's microphone pill, with the roster sheet closed. */
  const SCORING_MIC = '[aria-label="Dictation"]'
  const statusOf = (mic: string): string =>
    mic === ROSTER_MIC
      ? '[data-testid="Roster mic"] [aria-label="Dictation status"]'
      : '[aria-label="Dictation status"]'
  const status = async (mic = ROSTER_MIC): Promise<string | null> =>
    await page.evaluate(selector => {
      const node = document.querySelector(selector)
      return node == null ? null : node.textContent
    }, statusOf(mic))
  const waitStatus = async (
    text: string,
    mic = ROSTER_MIC,
    timeout = 30000
  ): Promise<void> => {
    await page.waitForFunction(
      (text, selector) => {
        const node = document.querySelector(selector)
        return node != null && node.textContent === text
      },
      { timeout },
      text,
      statusOf(mic)
    )
  }
  /** Whether the microphone `mic` names reads as switched on, within `ms`. */
  const pressedWithin = async (mic: string, ms: number): Promise<boolean> =>
    await page
      .waitForFunction(
        selector => {
          const node = document.querySelector(selector)
          return node != null && node.getAttribute('aria-pressed') === 'true'
        },
        { timeout: ms },
        mic
      )
      .then(
        () => true,
        () => false
      )
  /**
   * A tap on the round microphone, which switches it on. A tap the sheet
   * takes as it settles (just opened, a tab just chosen) can leave it off:
   * only then, still off, it is tapped once more. A tap toggles, so never
   * while it reads as on.
   */
  const switchOn = async (): Promise<void> => {
    for (let tries = 0; tries < 2; tries++) {
      const mic = await box(ROSTER_MIC)
      await page.mouse.click(mic.x + mic.width / 2, mic.y + mic.height / 2)
      if (await pressedWithin(ROSTER_MIC, 5000)) break
    }
    await waitStatus('Push to talk').catch(async (error: unknown) => {
      const pressed = await page
        .$eval(ROSTER_MIC, node => node.getAttribute('aria-pressed'))
        .catch(() => 'gone')
      throw new Error(
        `switchOn: the roster mic (aria-pressed ${String(pressed)}) reads "${String(await status())}", not "Push to talk", after 30 s`,
        { cause: error }
      )
    })
  }
  /** A tap on the scoring screen's microphone pill, which switches it on. */
  const scoringMicOn = async (): Promise<void> => {
    await page.waitForSelector(SCORING_MIC, { timeout: 30000 })
    const pill = await box(SCORING_MIC)
    await page.mouse.click(pill.x + pill.width / 2, pill.y + pill.height / 2)
    await waitStatus('Push to talk', SCORING_MIC)
  }
  /** The sheet closed, the scoring screen's microphone is on again by itself. */
  const scoringMicBackOn = async (): Promise<void> => {
    await page.waitForSelector('[aria-label="Save Rosters"]', { hidden: true })
    await page.waitForFunction(
      () => {
        const node = document.querySelector('[aria-label="Dictation"]')
        return node != null && node.getAttribute('aria-pressed') === 'true'
      },
      { timeout: 15000 }
    )
  }
  /** The models each sentence so far asked the API for. */
  const models = async (): Promise<string[]> =>
    await page.evaluate(() =>
      (window as any).__dictation.sent
        .filter((frame: any) => frame != null && frame.kind === 'start')
        .map((frame: any) => frame.model)
    )
  /** The API's last reply to the last sentence: actions, a question or an error. */
  const reply = async (
    kinds = ['actions', 'ask', 'error']
  ): Promise<Record<string, any>> => {
    const handle = await page.waitForFunction(
      kinds => {
        const heard = (window as any).__dictation
        const starts = heard.sent.filter(
          (frame: any) => frame != null && frame.kind === 'start'
        )
        const start = starts[starts.length - 1]
        if (start == null) return null
        const answers = heard.received.filter(
          (frame: any) =>
            frame != null && frame.id === start.id && kinds.includes(frame.kind)
        )
        return answers.length === 0 ? null : answers[answers.length - 1]
      },
      { timeout: 90000 },
      kinds
    )
    return (await handle.jsonValue()) as Record<string, any>
  }
  const used: string[] = []
  /**
   * Holds a microphone — the roster screen's, or the scoring screen's pill —
   * while a clip plays into it, and a moment after, and waits for the API's
   * answer.
   */
  const dictate = async (
    name: string,
    microphone = ROSTER_MIC
  ): Promise<Record<string, any>> => {
    expect(await status(microphone)).equals('Push to talk')
    // A press the sheet takes as it settles (just opened, a tab just
    // chosen) can go unheard: R1's stayed on Push to talk for 30 s. Still
    // not listening after 5 s, it is let go (a release that long after the
    // press never switches the microphone off) and pressed once more.
    for (let tries = 0; ; tries++) {
      const mic = await box(microphone)
      await page.mouse.move(mic.x + mic.width / 2, mic.y + mic.height / 2)
      await page.mouse.down()
      const listening = await waitStatus('Listening…', microphone, 5000).then(
        () => true,
        () => false
      )
      if (listening) break
      await page.mouse.up()
      if (tries === 1) {
        const pressed = await page
          .$eval(microphone, node => node.getAttribute('aria-pressed'))
          .catch(() => 'gone')
        throw new Error(
          `${name}: the microphone (aria-pressed ${String(pressed)}) reads "${String(await status(microphone))}", not "Listening…", after two presses`
        )
      }
      await waitStatus('Push to talk', microphone)
    }
    await playClip(session.m, page, clip(name))
    await new Promise(resolve => setTimeout(resolve, 600))
    await page.mouse.up()
    const answer = await reply()
    const asked = await models()
    // The model the client picks from what this stack offers: the default
    // when offered, else the first offered one.
    expect(asked.at(-1), `${name}: the model asked for`).equals(
      dictationModelOf(undefined, await offeredModels())
    )
    used.push(`${name}: ${String(asked.at(-1))}`)
    log(`    ${name} (${String(asked.at(-1))}): ${JSON.stringify(answer)}`)
    return answer
  }
  const tabOn = async (label: string): Promise<void> => {
    await rosterPane(page, label)
  }
  // The editor can show the staged lineup before its dictation controls
  // mount the chat. Wait for the rows the assertion is about to read.
  const texts = async (testId: string, minimum = 1): Promise<string[]> => {
    const selector = `[data-testid="${testId}"]`
    const snapshot = await page.waitForFunction(
      (selector, minimum) => {
        const rows = document.querySelectorAll(selector)
        if (rows.length < minimum) return null
        return Array.from(rows, row => String(row.textContent))
      },
      { timeout: 15000 },
      selector,
      minimum
    )
    return (await snapshot.jsonValue())!
  }
  const slot = async (position: string): Promise<string> => {
    await session.m.waitForAnimationToEnd()
    return await page.$eval(
      `[data-roster-target="defense-${position}"]`,
      node => String(node.textContent)
    )
  }
  /** A lineup's names: each row is its handle, `3. #1 Judge`, and its ×. */
  const names = (rows: string[]): string[] =>
    rows.map(row => row.replace(/^\D*\d+\. (#\d+ )?/, '').replace(/×$/, ''))

  after(function () {
    if (used.length > 0) log(`    models: ${used.join('; ')}`)
  })

  /** The scoreboard names `name` as the batter. */
  const batterSaid = async (name: string): Promise<void> => {
    await page.waitForFunction(
      name =>
        String(
          document
            .querySelector('[aria-label*=" balls "]')!
            .getAttribute('aria-label')
        ).includes(`Batter ${name} `),
      { timeout: 30000 },
      name
    )
  }

  it('R1, R3, R6: stages a dictated lineup change and then a whole lineup, and saves both', async function () {
    const fixture = await lineupFixture()
    await scoreGame(fixture.gameId)
    // The scoring screen's microphone, switched on, goes to the sheet on.
    await scoringMicOn()
    // maestro-d records the screen, where it can.
    const recording = await startRecording(ctx, session.m, 'roster-dictation')
    try {
      await openRosters('Away Team')
      await tap('Roster', 'tab')
      await tabOn('Roster')
      await waitStatus('Push to talk')
      expect(
        await page.$eval(ROSTER_MIC, node => node.getAttribute('aria-pressed'))
      ).equals('true')
      expect(await saveDisabled()).equals(true)

      // R1
      const first = await dictate('lineupJudgeFourth')
      expect(first.kind).equals('actions')
      await tabOn('Lineup')
      await tabOn('Away Team')
      expect((await lineup())[3]).includes('Judge')
      expect(await texts('Roster chat line')).deep.equals([
        'Judge to 4th in the lineup'
      ])
      const said = await page.$eval(
        '[data-testid="Roster chat said"]',
        node => {
          const style = getComputedStyle(node)
          return {
            text: node.textContent,
            align: style.textAlign,
            italic: style.fontStyle,
            color: style.color
          }
        }
      )
      expect(said.text).equals(first.transcript)
      expect(said).deep.include({
        align: 'right',
        italic: 'italic',
        color: 'rgb(255, 255, 255)'
      })
      const line = await page.$eval(
        '[data-testid="Roster chat line"]',
        node => getComputedStyle(node).textAlign
      )
      expect(line).equals('left')
      await waitSave(false)

      // R3
      const second = await dictate('setThisLineup')
      expect(second.kind).equals('actions')
      await page.waitForFunction(
        first =>
          String(
            document.querySelector('[data-roster-target="lineup-0"]')!
              .textContent
          ).includes(first),
        { timeout: 10000 },
        NINE[0]
      )
      expect(names(await lineup())).deep.equals(NINE)
      const benched = (await bench()).join()
      for (const name of ['Diaz', 'Maldonado', 'Valdez', 'Freeman'])
        expect(benched).includes(name)
      expect(await texts('Roster chat said', 2)).has.length(2)

      // R6
      await waitSave(false)
      await tap('Save Rosters')
      await page.waitForSelector('[aria-label="Save Rosters"]', {
        hidden: true
      })
      expect(await page.$('[data-testid="Roster chat"]')).equals(null)
      await page.waitForFunction(
        () => !document.body.textContent!.includes('Saving'),
        { timeout: 20000 }
      )
      // The scoring screen has the change, one step for Undo, and its
      // microphone back on.
      await page.waitForSelector('[aria-label="Undo Set team roster"]', {
        timeout: 15000
      })
      await scoringMicBackOn()
      // Saved before the game, when nobody is due: the new order's leadoff
      // is the batter, not Judge.
      await batterSaid('Betts')
      await new Promise(resolve => setTimeout(resolve, 1000))
    } finally {
      await recording?.stop()
    }
    const response = await fetch(`${API}/games/${fixture.gameId}/lineups`, {
      headers: { cookie: `ts_session=${encodeURIComponent(token)}` }
    })
    const saved = (await response.json()) as {
      away: { current: { batters: Array<{ name: string }> } | null }
    }
    expect(saved.away.current!.batters.map(batter => batter.name)).deep.equals(
      NINE
    )
    // And a fresh page reads it back: Betts up, the sheet in that order.
    await scoreGame(fixture.gameId)
    await batterSaid('Betts')
    await openRosters('Away Team')
    await tap('Lineup', 'tab')
    expect(names(await lineup())).deep.equals(NINE)
    await tap('Back')
  })

  it('R2: stages three positions on the Defense tab of the team said, leaving the order', async function () {
    const fixture = await lineupFixture()
    await scoreGame(fixture.gameId)
    // The scoring screen's microphone goes to the sheet on, and comes back
    // on after Cancel and Back as it does after Save (R6).
    await scoringMicOn()
    await openRosters('Home Team')
    await tap('Lineup', 'tab')
    const order = await lineup()
    await tap('Away Team', 'tab')
    await tap('Roster', 'tab')
    await tabOn('Roster')
    await waitStatus('Push to talk')
    const answer = await dictate('defenseThree')
    expect(answer.kind).equals('actions')
    await tabOn('Defense')
    await tabOn('Home Team')
    expect(await slot('SS')).includes('Soto')
    expect(await slot('2B')).includes('Harper')
    expect(await slot('CF')).includes('Turner')
    expect(await texts('Roster chat line', 3)).to.include.members([
      'Soto to SS',
      'Harper to 2B',
      'Turner to CF'
    ])
    await waitSave(false)
    await shot('roster-chat-defense.png')
    await tap('Lineup', 'tab')
    expect(await lineup()).deep.equals(order)
    await tap('Cancel')
    await closeRosters()
    await scoringMicBackOn()
  })

  it('R4: refuses a lineup change and a defense change in one sentence, staging nothing', async function () {
    const fixture = await lineupFixture()
    await scoreGame(fixture.gameId)
    await openRosters('Away Team')
    await tap('Lineup', 'tab')
    const order = await lineup()
    await tap('Roster', 'tab')
    await tabOn('Roster')
    await switchOn()
    const answer = await dictate('mixedLineupDefense')
    expect(answer.kind).equals('actions')
    expect(await texts('Roster chat problem')).deep.equals([
      ONE_CATEGORY_AT_A_TIME
    ])
    await tabOn('Roster')
    expect(await saveDisabled()).equals(true)
    await tap('Lineup', 'tab')
    expect(await lineup()).deep.equals(order)
    await tap('Back')
  })

  it('R5: asks which team’s Freeman in the chat, and stages Home’s at first', async function () {
    const fixture = await lineupFixture()
    await scoreGame(fixture.gameId)
    await openRosters('Away Team')
    await tap('Roster', 'tab')
    await tabOn('Roster')
    await switchOn()
    // The model reports Freeman as said; the screen finds one on each team
    // and asks which, staging nothing until he is chosen.
    const said = await dictate('freemanAtFirst')
    expect(said.kind).equals('actions')
    expect(said.actions).deep.equals([])
    expect(said.roster).has.length(1)
    await page.waitForSelector(
      '[data-testid="Roster chat"] [aria-label="Dictation question"]'
    )
    const options = await page.$$eval(
      '[data-testid="Roster chat"] [aria-label="Dictation question"] [role="button"]',
      nodes => nodes.map(node => String(node.getAttribute('aria-label')))
    )
    const home = options.find(label => /home|hosts/i.test(label))
    expect(home, options.join(', ')).not.equals(undefined)
    expect(options.some(label => /away|visitors/i.test(label))).equals(true)
    expect(await saveDisabled()).equals(true)
    await shot('roster-chat-ask.png')
    await tap(home!)
    await tabOn('Defense')
    await tabOn('Home Team')
    expect(await slot('1B')).includes('Freeman')
    // Answered, the question shrinks out of the chat.
    await page.waitForSelector('[aria-label="Dictation question"]', {
      hidden: true
    })
    await waitSave(false)
    await tap('Cancel')
  })

  /** Each side's batting order as the fixture opens the game. */
  const OPENING = {
    away: [
      'Judge',
      'Altuve',
      'Bregman',
      'Alvarez',
      'Tucker',
      'Pena',
      'Diaz',
      'Maldonado',
      'Valdez'
    ],
    home: [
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
  }
  interface Saved {
    batters: Array<{ name: string }>
    defense: Record<string, { name: string } | null>
  }
  /** The lineups the API has for the game now. */
  const lineups = async (
    gameId: string
  ): Promise<{ away: Saved; home: Saved }> => {
    const response = await fetch(`${API}/games/${gameId}/lineups`, {
      headers: { cookie: `ts_session=${encodeURIComponent(token)}` }
    })
    const body = (await response.json()) as {
      away: { current: Saved }
      home: { current: Saved }
    }
    return { away: body.away.current, home: body.home.current }
  }
  /** Every play event the API has stored for the game, the open play's last. */
  const storedEvents = async (
    gameId: string
  ): Promise<Array<Record<string, any>>> => {
    const response = await fetch(`${API}/games/${gameId}/events`, {
      headers: {
        cookie: `ts_session=${encodeURIComponent(token)}`,
        // The records this checkout's app reads; without it a newer record is refused.
        [SCORING_FEATURE_HEADER]: SCORING_FEATURES,
        // Its protocol; without it the read is refused as an older app's.
        [PROTOCOL_HEADER]: String(GAME_SOCKET_PROTOCOL)
      }
    })
    const body = (await response.json()) as {
      plays: Array<{ gumbo: { playEvents: Array<Record<string, any>> } }>
      currentPlay: { playEvents: Array<Record<string, any>> } | null
    }
    return [
      ...body.plays.flatMap(play => play.gumbo.playEvents),
      ...(body.currentPlay?.playEvents ?? [])
    ]
  }
  /** A control that takes a tap once it is enabled, tapped. */
  const tapEnabled = async (label: string): Promise<void> => {
    await page.waitForFunction(
      label => {
        const node = document.querySelector(`[aria-label="${label}"]`)
        return node != null && node.getAttribute('aria-disabled') !== 'true'
      },
      { timeout: 30000 },
      label
    )
    await tap(label)
  }
  /** Every save has gone out and come back. */
  const waitSaved = async (): Promise<void> => {
    // No request of the page open, and none begun, for 300 ms.
    const end = Date.now() + 30000
    let last = await requestsNow(session.web)
    let since = Date.now()
    while (last.open.length > 0 || Date.now() - since < 300) {
      if (Date.now() > end)
        throw new Error(
          `Requests outstanding after 30 s: ${[true, false].flatMap(writes => openLines(last, writes)).join(', ')}`
        )
      await new Promise(resolve => setTimeout(resolve, 100))
      const next = await requestsNow(session.web)
      if (next.open.length > 0 || next.started !== last.started)
        since = Date.now()
      last = next
    }
    if (last.unseen.length > 0)
      throw new HarnessError(
        `The page's request watch missed ${last.unseen.join(', ')}`
      )
    await page.waitForFunction(
      () => document.querySelector('[data-testid="scoringSaveStatus"]') == null,
      { timeout: 30000 }
    )
  }
  /** The scoreboard's summary: score, half inning, count and outs. */
  const scoreboard = async (): Promise<string> =>
    await page.$eval('[aria-label*=" balls "]', node =>
      String(node.getAttribute('aria-label'))
    )
  /**
   * The game begun and at the top of the second: the leadoff man struck out
   * looking, then both halves of the first ended from the menu. Altuve, the
   * visitors' second batter, is due up.
   */
  const topOfSecond = async (gameId: string): Promise<void> => {
    await scoreGame(gameId)
    for (let i = 0; i < 3; i++) await tapEnabled('Called Strike')
    // Struck out: the next batter is up, the pitch buttons waiting for him.
    await page.waitForFunction(
      () =>
        String(
          document
            .querySelector('[aria-label*=" balls "]')!
            .getAttribute('aria-label')
        ).includes('1 outs'),
      { timeout: 15000 }
    )
    for (const half of ['Top 1st', 'Bottom 1st']) {
      await page.waitForFunction(
        half =>
          String(
            document
              .querySelector('[aria-label*=" balls "]')!
              .getAttribute('aria-label')
          ).includes(half),
        { timeout: 15000 },
        half
      )
      // At rest: the pitch buttons take a tap.
      await page.waitForFunction(
        () => {
          const ball = document.querySelector('[aria-label="Ball"]')
          return ball != null && ball.getAttribute('aria-disabled') !== 'true'
        },
        { timeout: 30000 }
      )
      await tap('Open scoring menu')
      await tapEnabled('End Half Inning')
      await tapEnabled('Confirm End Half Inning')
      await page.waitForSelector('[aria-label="Confirm End Half Inning"]', {
        hidden: true
      })
    }
    await page.waitForFunction(
      () =>
        String(
          document
            .querySelector('[aria-label*=" balls "]')!
            .getAttribute('aria-label')
        ).includes('Top 2nd'),
      { timeout: 15000 }
    )
    await waitSaved()
  }
  /**
   * A walk is decided and stays open for correction for a while; once it
   * closes, the next batter is up and every save has come back.
   */
  const batterUp = async (name: string): Promise<void> => {
    await page.waitForFunction(
      name =>
        String(
          document
            .querySelector('[aria-label*=" balls "]')!
            .getAttribute('aria-label')
        ).includes(`Batter ${name} `),
      { timeout: 30000 },
      name
    )
    await waitSaved()
  }
  /** The roster sheet, opened by a sentence said on the scoring screen. */
  const sheetOpened = async (): Promise<void> => {
    await page.waitForSelector('[aria-label="Save Rosters"]', {
      timeout: 30000
    })
    // As in `openRosters`: a tap waits for the sheet to come to rest.
    await session.m.waitForAnimationToEnd()
  }

  it('S1: opens the sheet on Defense of the side in the field with a substitution said on the scoring screen by a jersey both teams wear, and saves it', async function () {
    const fixture = await lineupFixture()
    await topOfSecond(fixture.gameId)
    await scoringMicOn()
    // "Number 3 subs in at third base": both teams have a #3. The model
    // reports the number as said, and the screen takes the side in the
    // field's, Alonso, from first base, with no question. A side the model
    // adds unasked is at most the side in the field's own.
    const answer = await dictate('subThirdBase', SCORING_MIC)
    expect(answer.transcript).match(/\b(3|three)\b/i)
    expect(answer.kind).equals('actions')
    expect(answer.actions).deep.equals([])
    expect(JSON.stringify(answer.roster)).not.match(/"side":"away"/)
    await sheetOpened()
    await tabOn('Defense')
    await tabOn('Home Team')
    expect(await slot('3B')).includes('Alonso')
    expect(await texts('Roster chat said')).deep.equals([answer.transcript])
    expect(await texts('Roster chat line')).includes('Alonso to 3B')
    await waitSave(false)
    await shot('scoring-sub-third.png')
    await tap('Lineup', 'tab')
    expect(names(await lineup())).deep.equals(OPENING.home)
    await tap('Save Rosters')
    await scoringMicBackOn()
    await page.waitForSelector('[aria-label="Undo Set team roster"]')
    await waitSaved()
    const saved = await lineups(fixture.gameId)
    expect(saved.home.defense['3B']!.name).equals('Alonso')
    expect(saved.home.batters.map(batter => batter.name)).deep.equals(
      OPENING.home
    )
  })

  it('S2: stages a new pitcher said on the scoring screen, and Cancel leaves the pitcher', async function () {
    const fixture = await lineupFixture()
    await topOfSecond(fixture.gameId)
    await scoringMicOn()
    const answer = await dictate('sotoPitches', SCORING_MIC)
    expect(answer.kind).equals('actions')
    await sheetOpened()
    await tabOn('Defense')
    await tabOn('Home Team')
    expect(await slot('P')).includes('Soto')
    await waitSave(false)
    await tap('Cancel')
    await closeRosters()
    await scoringMicBackOn()
    expect(await page.$('[aria-label="Undo Set team roster"]')).equals(null)
    await waitSaved()
    const saved = await lineups(fixture.gameId)
    expect(saved.home.defense.P!.name).equals('Ohtani')
  })

  /**
   * S3's steps: "Betts pinch hits" said on the scoring screen with Altuve
   * due stages Betts in his slot, saves, and Betts bats. Answers what the
   * API heard and made of it.
   */
  const pinchHitterBats = async (): Promise<Record<string, any>> => {
    const fixture = await lineupFixture()
    await topOfSecond(fixture.gameId)
    await scoringMicOn()
    const answer = await dictate('bettsPinchHits', SCORING_MIC)
    expect(answer.kind).equals('actions')
    await sheetOpened()
    await tabOn('Lineup')
    await tabOn('Away Team')
    // Altuve was due; Betts takes his place in the order.
    const staged = names(await lineup())
    expect(staged).deep.equals(
      OPENING.away.map(name => (name === 'Altuve' ? 'Betts' : name))
    )
    expect(await texts('Roster chat line')).deep.equals([
      'Betts pinch-hits for Altuve'
    ])
    await waitSave(false)
    await tap('Save Rosters')
    await scoringMicBackOn()
    await page.waitForSelector('[aria-label="Undo Set team roster"]')
    await waitSaved()
    const saved = await lineups(fixture.gameId)
    expect(saved.away.batters.map(batter => batter.name)).deep.equals(staged)
    // He is the batter now: the scoreboard names him, and the next pitch,
    // saved, is to him.
    await batterUp('Betts')
    await tapEnabled('Ball')
    await waitSaved()
    expect((await storedEvents(fixture.gameId)).at(-1)!.isPitch).equals(true)
    const response = await fetch(`${API}/games/${fixture.gameId}/events`, {
      headers: {
        cookie: `ts_session=${encodeURIComponent(token)}`,
        // The records this checkout's app reads; without it a newer record is refused.
        [SCORING_FEATURE_HEADER]: SCORING_FEATURES,
        // Its protocol; without it the read is refused as an older app's.
        [PROTOCOL_HEADER]: String(GAME_SOCKET_PROTOCOL)
      }
    })
    const body = (await response.json()) as {
      currentPlay: { matchup: { batter: { fullName: string } } }
    }
    expect(body.currentPlay.matchup.batter.fullName).equals('Betts')
    return answer
  }

  it('S3: puts a pinch hitter said on the scoring screen in the due batter’s slot, and he bats', async function () {
    await pinchHitterBats()
  })

  it('S3m: takes a misheard pinch hitter said on the scoring screen as the one player he nearly names, and he bats', async function () {
    const control = ctx.stack.control
    if (control == null)
      throw new BlockedError(
        'this stack has no control routes to script the recogniser and the model'
      )
    // The recogniser hears Betts one letter short, and the model names the
    // pinch hitter as heard: nobody on the roster is called Bets.
    await control.call('PUT', 'speech', { heard: 'Bets pinch hits.' })
    await control.call(
      'PUT',
      'model/script',
      toWire([
        {
          match: /Bets pinch hits/i,
          rounds: [tool('pinchHitter', { player: { name: 'Bets' } })]
        }
      ])
    )
    const answer = await pinchHitterBats()
    expect(answer.transcript).equals('Bets pinch hits.')
    expect(answer.roster).deep.equals([
      { type: 'pinchHitter', player: { name: 'Bets' } }
    ])
  })

  it('S4: stages a pinch runner said on the scoring screen, keeps the order, and one Undo takes it back', async function () {
    const fixture = await lineupFixture()
    await scoreGame(fixture.gameId)
    // Two walks: Judge on second, Altuve on first.
    for (let i = 0; i < 8; i++) await tapEnabled('Ball')
    await batterUp('Bregman')
    await scoringMicOn()
    const answer = await dictate('freemanRunsSecond', SCORING_MIC)
    expect(answer.kind).equals('actions')
    await sheetOpened()
    await tabOn('Lineup')
    await tabOn('Away Team')
    expect(names(await lineup())).deep.equals(OPENING.away)
    expect(await texts('Roster chat line')).deep.equals([
      'Freeman runs for Judge'
    ])
    await waitSave(false)
    await tap('Save Rosters')
    await scoringMicBackOn()
    const undo = '[aria-label="Undo Set team roster"]'
    await page.waitForSelector(undo)
    await waitSaved()
    expect(await page.$eval(undo, node => String(node.textContent))).includes(
      'Freeman runs for Judge'
    )
    await shot('scoring-pinch-runner.png')
    const runner = (await storedEvents(fixture.gameId)).filter(
      event => event.details?.eventType === 'ts_courtesy_runner'
    )
    expect(runner).has.length(1)
    expect(runner[0].details.description).equals(
      'Pinch-runner Freeman runs for Judge; the batting order is unchanged'
    )
    expect(runner[0]).not.has.property('runners')
    const saved = await lineups(fixture.gameId)
    expect(saved.away.batters.map(batter => batter.name)).deep.equals(
      OPENING.away
    )
    // The stored event and the order, as the API answers them, the session
    // kept out of the log.
    await storedLog(
      ctx,
      API,
      fixture.gameId,
      token,
      ctx.artifact('courtesy-runner-stored.log')
    )
    // One Undo takes back the runner and the roster together.
    await tap('Undo Set team roster')
    await page.waitForSelector(undo, { hidden: true })
    await waitSaved()
    expect(
      (await storedEvents(fixture.gameId)).filter(
        event => event.details?.eventType === 'ts_courtesy_runner'
      )
    ).has.length(0)
  })

  it('S5: refuses a play and a substitution in one sentence in the scoring log, scoring neither', async function () {
    const fixture = await lineupFixture()
    await scoreGame(fixture.gameId)
    // A walk: Judge on first, Altuve up.
    for (let i = 0; i < 4; i++) await tapEnabled('Ball')
    await batterUp('Altuve')
    await scoringMicOn()
    const before = await scoreboard()
    const answer = await dictate('ballAndPinchRunner', SCORING_MIC)
    expect(answer.kind).equals('actions')
    await page.waitForFunction(
      () => {
        const node = document.querySelector('[aria-label="Dictation message"]')
        return (
          node != null &&
          node.textContent === 'Say a substitution separately from a play'
        )
      },
      { timeout: 15000 }
    )
    await shot('scoring-mixed-refused.png')
    expect(await scoreboard()).equals(before)
    expect(await page.$('[aria-label="Save Rosters"]')).equals(null)
    await waitSaved()
    expect(
      (await storedEvents(fixture.gameId)).filter(
        event =>
          event.details?.eventType === 'ts_courtesy_runner' ||
          event.isPitch === true
      )
    ).has.length(4)
  })

  it('S6: says why again when a Save asked over a player’s Settings is refused', async function () {
    const control = ctx.stack.control
    if (control == null)
      throw new BlockedError(
        'this stack has no control routes to script the recogniser and the model'
      )
    await control.call('PUT', 'speech', { heard: 'Freeman runs for Judge.' })
    await control.call(
      'PUT',
      'model/script',
      toWire([
        {
          match: /Freeman runs for Judge/i,
          rounds: [
            tool('pinchRunner', { player: { name: 'Freeman' }, base: '1B' })
          ]
        }
      ])
    )
    const question = '[data-testid="Unsaved changes"]'
    const asked = (label: string): string =>
      `${question} [aria-label="${label}"]:not([aria-disabled="true"])`
    const says = async (selector: string, text: string): Promise<void> => {
      await page.waitForFunction(
        (selector, text) =>
          Array.from(document.querySelectorAll(selector)).some(node =>
            String(
              node.getAttribute('aria-label') + ' ' + node.textContent
            ).includes(text)
          ),
        { timeout: 30000 },
        selector,
        text
      )
    }
    const scores = '[aria-label*=" balls "]'
    const fixture = await lineupFixture()
    await scoreGame(fixture.gameId)
    // A walk: Judge on first, Altuve up.
    for (let i = 0; i < 4; i++) await tapEnabled('Ball')
    await batterUp('Altuve')
    await scoringMicOn()
    expect((await dictate('freemanRunsSecond', SCORING_MIC)).kind).equals(
      'actions'
    )
    await sheetOpened()
    expect(await texts('Roster chat line')).deep.equals([
      'Freeman runs for Judge'
    ])
    await waitSave(false)
    // Another scorekeeper ends the half: nobody is on first any more. Only
    // the Save itself finds that out.
    await clearSignInLimits(ctx)
    const other = withReader(
      await ctx.browser({ width: WIDTH, height: HEIGHT })
    )
    await other.m.openLink({ link: `${APP}/` })
    await ctx.signIn('scorekeeper', other.m)
    await other.m.openLink({ link: `${APP}/games/${fixture.gameId}/score` })
    const press = async (label: string): Promise<void> => {
      const css = `[aria-label="${label}"]:not([aria-disabled="true"])`
      await other.page.waitForSelector(css, { timeout: 60000 })
      await other.m.tapOn({ css, timeout: 15000 })
    }
    await other.page.waitForSelector('[aria-label="Open scoring menu"]', {
      timeout: 60000
    })
    for (const label of ['OK', 'Close'])
      if ((await other.page.$(`[aria-label="${label}"]`)) != null)
        await press(label)
    for (const label of [
      'Open scoring menu',
      'End Half Inning',
      'Confirm End Half Inning'
    ])
      await press(label)
    await says(scores, 'Bottom 1st')
    await other.close()
    await waitSave(false)
    // A player's Settings, over the sheet and what it holds.
    await tap('Roster', 'tab')
    const player =
      '[aria-label*="edit settings"]:not([aria-hidden="true"], [aria-hidden="true"] *)'
    await page.waitForSelector(player)
    await session.m.waitForAnimationToEnd()
    await session.m.tapOn({ css: player, timeout: 15000 })
    await page.waitForFunction(
      () => document.body.innerText.toUpperCase().includes('JERSEY NUMBER'),
      { timeout: 30000 }
    )
    expect(await page.$(question), 'on the way there').equals(null)
    await tap('Home')
    await page.waitForSelector(asked('Save'), { timeout: 15000 })
    const before = await page.$eval(question, node => String(node.textContent))
    expect(before).not.includes('Nobody is on')
    await session.m.waitForAnimationToEnd()
    await session.m.tapOn({ css: asked('Save'), timeout: 15000 })
    await says(question, 'Nobody is on')
    // Lit again, to be tried again; and the game is still not left.
    await page.waitForSelector(asked('Save'))
    await shot('leave-save-refused.png')
    expect(new URL(await session.web.url()).pathname).not.equals('/')
    await session.m.tapOn({ css: asked('Discard'), timeout: 15000 })
    await page.waitForSelector(question, { hidden: true })
    await page.waitForFunction(
      () =>
        !document.body.innerText.toUpperCase().includes('JERSEY NUMBER') &&
        document.querySelector('[aria-label="Save Rosters"]') == null,
      { timeout: 15000 }
    )
    expect(
      (await storedEvents(fixture.gameId)).filter(
        event => event.details?.eventType === 'ts_courtesy_runner'
      )
    ).has.length(0)
  })
  return suite
}

/** Runs one test of the suite, with the suite's `before` and `after` around it. */
export async function runLineupScenario(
  suite: Suite,
  name: string
): Promise<void> {
  const test = suite.tests.get(name)
  if (test == null) throw new HarnessError(`the roster suite has no ${name}`)
  try {
    for (const step of suite.befores) await step()
    await test()
  } finally {
    for (const step of [...suite.afters].reverse())
      await step().catch(() => undefined)
  }
}

export const LINEUP_SCENARIOS = {
  roster: [
    'E1: labels the tabs Roster, Lineup and Defense over a bar of Back, a round mic and a dim Save, Create Player the last roster row',
    'E2: lights Save Rosters for a moved batter, dims it when he is moved back, and keeps a saved order',
    'E3: builds the lineup by dragging from the roster, reordering and removing, and keeps it',
    'E4: places a bench player at short, clears center and moves a fielder, and keeps the field',
    'E5: keeps the bar inside the screen, clear of the lists and of itself, on every tab and under the player sheet'
  ],
  dictated: [
    'R1, R3, R6: stages a dictated lineup change and then a whole lineup, and saves both',
    'R2: stages three positions on the Defense tab of the team said, leaving the order',
    'R4: refuses a lineup change and a defense change in one sentence, staging nothing',
    'R5: asks which team’s Freeman in the chat, and stages Home’s at first',
    'S1: opens the sheet on Defense of the side in the field with a substitution said on the scoring screen by a jersey both teams wear, and saves it',
    'S2: stages a new pitcher said on the scoring screen, and Cancel leaves the pitcher',
    'S3: puts a pinch hitter said on the scoring screen in the due batter’s slot, and he bats',
    'S4: stages a pinch runner said on the scoring screen, keeps the order, and one Undo takes it back',
    'S5: refuses a play and a substitution in one sentence in the scoring log, scoring neither'
  ],
  /** On the stand-ins, which hear and answer as scripted. */
  misheard: [
    'S3m: takes a misheard pinch hitter said on the scoring screen as the one player he nearly names, and he bats'
  ],
  /** On the stand-ins too, with a second scorekeeper. */
  refused: [
    'S6: says why again when a Save asked over a player’s Settings is refused'
  ]
}
