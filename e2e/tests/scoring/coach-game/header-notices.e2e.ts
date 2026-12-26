import { writeFile } from 'node:fs/promises'

import { expect } from 'chai'

import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { recordScreen } from '../../../core/video'
import { SESSION_COOKIE } from '../../../rigs/eventWeb'
import {
  type LineupWorld,
  pause,
  type ScoringStack,
  scoringStack
} from '../../../rigs/scoringBrowser'

/**
 * What Coach Game says over its header: the game swapped under a staged
 * change, a lineup the server refused, and another device's save, each in
 * place of the team's name, with nothing under it moved. The head coach has
 * the screen open in a Mason browser at a phone's size, and at a desktop's
 * for the swap; the scorekeeper's part goes through the API.
 *
 * Mason steps act and `session.web` reads. Each line is found by words it has
 * always had, and what is measured on the way is compared last, so a run
 * that fails still leaves every screenshot and recording.
 */

const PHONE = { width: 402, height: 874 }
const DESKTOP = { width: 1280, height: 800 }

const SWAPPED = 'Home and away were swapped'
const REFUSED = 'Finish the current play first'
const CONFLICT = 'Someone else edited this roster'

const SWAPPED_LINE =
  'Home and away were swapped. Tap to read the game again; unsaved changes are dropped.'
const REFUSED_LINE = 'Not sent: Finish the current play first'
const CONFLICT_LINE =
  'Someone else edited this roster. Saving may overwrite their changes. Cancel takes theirs.'

/** The Hosts' ninth batter but one, taken out as the staged change. */
const REMOVED = 'Canha'
/** A Host on the bench, who may still bat last once a ball is in play. */
const BENCHED = 'Soto'

/** The least height a notice pressed with a finger has. */
const TARGET = 48
/** How far the Box Score pill's touch area reaches above it. */
const PILL_REACH = 6

interface Box {
  x: number
  y: number
  width: number
  height: number
}

/** The screen's own parts, which no notice may move. */
interface Places {
  header: Box
  back: Box
  pill: Box
  /** The first card of the lineup. */
  card: Box
}

/** A notice as it stands: its whole words, and its box. */
interface Line extends Box {
  text: string
}

/** One animation frame of Coach Game while it reads the game again. */
interface Frame {
  /** The team's name in the header, empty with none drawn. */
  name: string
  /** How opaque the editor is, or null with none drawn. */
  editor: number | null
  /** The same of the "Loading game" spinner. */
  spinner: number | null
  /** The top and height of the notice's bar, or null with none drawn. */
  bar: [number, number] | null
}

/** A `coach-plan` world of the scenario's own. */
async function coachPlan(ctx: HarnessContext): Promise<LineupWorld> {
  const { ids, accounts } = await ctx.fixture('coach-plan')
  return {
    gameId: ids.game,
    seasonId: ids.season,
    teams: { home: ids.homeTeam, away: ids.awayTeam },
    users: accounts,
    players: { home: [], away: [] }
  }
}

/** Coach Game in one browser, opened at its own size. */
class CoachGame {
  constructor(
    private readonly ctx: HarnessContext,
    private readonly stack: ScoringStack,
    readonly session: WebSession
  ) {}

  private get web(): WebSession['web'] {
    return this.session.web
  }

  /** Signs the Hosts' head coach in by his cookie and opens his screen. */
  async open(world: LineupWorld): Promise<void> {
    const { origin } = this.ctx.stack
    await this.session.m.setCookies({
      cookies: [
        {
          name: SESSION_COOKIE,
          value: await this.stack.tokenOf(world, 'headCoach'),
          domain: new URL(origin).hostname,
          path: '/'
        }
      ]
    })
    await this.session.m.openLink({
      link: `${origin}/games/${world.gameId}/coach/${world.teams.home}`
    })
    await this.shown('[aria-label="Save Rosters"]', 60000)
    await this.tap('[aria-label="Lineup"][role="tab"]')
    await this.shown('[data-roster-target="lineup-0"]')
  }

  async shown(css: string, timeout = 30000): Promise<void> {
    await this.web.waitFor(
      (selector: string) => document.querySelector(selector) != null,
      { timeout },
      css
    )
  }

  async tap(css: string): Promise<void> {
    await this.shown(css)
    await this.session.m.tapOn({ css, timeout: 15000 })
  }

  /** The batting order holds `name`, or no longer does. */
  async bats(name: string, wanted: boolean): Promise<void> {
    await this.web.waitFor(
      (player: string, held: boolean) => {
        const rows = [
          ...document.querySelectorAll(
            '[data-roster-target^="lineup-"][data-roster-player]'
          )
        ]
        return (
          rows.length > 0 &&
          rows.some(row => String(row.textContent).includes(player)) === held
        )
      },
      undefined,
      name,
      wanted
    )
  }

  /** Takes a batter out of the lineup, not saved. */
  async stage(): Promise<void> {
    await this.tap(`[aria-label="Remove ${REMOVED}"]`)
    await this.bats(REMOVED, false)
    await pause(500)
  }

  async places(): Promise<Places> {
    return await this.web.evaluate(() => {
      const box = (css: string): Box => {
        const node = document.querySelector(css)
        if (node == null) throw new Error(`no ${css} in the page`)
        const { x, y, width, height } = node.getBoundingClientRect()
        return { x, y, width, height }
      }
      return {
        header: box('[data-testid="Coach header"]'),
        back: box('[data-testid="Coach header"] [aria-label="Back"]'),
        pill: box('[data-testid="Box Score pill"]'),
        card: box('[data-roster-target="lineup-0"]')
      }
    })
  }

  /** The notice saying `words`, once it stands still. */
  async line(words: string): Promise<Line> {
    const read = async (): Promise<Line> => {
      const found = await this.web.waitFor(
        (said: string) => {
          const root = document.querySelector('[data-testid="Coach game"]')
          if (root == null) return null
          const found = [...root.querySelectorAll('*')].filter(node => {
            const label = String(node.getAttribute('aria-label'))
            return (
              label.includes(said) ||
              (node.childElementCount === 0 &&
                String(node.textContent).includes(said))
            )
          })
          const node = found[found.length - 1]
          if (node == null) return null
          // No `??` in the page: it has no sucrase helpers.
          const bar = node.closest(
            '[data-testid="scoringNotice"], [data-testid="gameReplacedMessage"], [data-testid="heldGameMessage"]'
          )
          const drawn = bar == null ? [node] : [bar]
          const { x, y, width, height } = drawn[0].getBoundingClientRect()
          const label = node.getAttribute('aria-label')
          let text = String(node.textContent)
          if (label != null) text = label
          return { text, x, y, width, height }
        },
        undefined,
        words
      )
      if (found == null) throw new Error(`no notice says ${words}`)
      return found
    }
    let last = await read()
    for (let tries = 0; tries < 10; tries++) {
      await pause(300)
      const next = await read()
      if (JSON.stringify(next) === JSON.stringify(last)) break
      last = next
    }
    return last
  }

  /** No notice says `words` any more. */
  async gone(words: string): Promise<void> {
    await this.web.waitFor(
      (said: string) => {
        const root = document.querySelector('[data-testid="Coach game"]')
        return root != null && !String(root.textContent).includes(said)
      },
      undefined,
      words
    )
  }

  /** Keeps every animation frame from now until `watched`. */
  async watch(): Promise<void> {
    await this.web.evaluate(() => {
      const opacity = (css: string): number | null => {
        let most: number | null = null
        for (const node of document.querySelectorAll(css)) {
          let drawn = 1
          for (let at: Element | null = node; at != null; at = at.parentElement)
            drawn *= Number(getComputedStyle(at).opacity)
          if (most == null || drawn > most) most = drawn
        }
        return most
      }
      const frames: unknown[] = []
      const page = window as any
      page.__coachFrames = frames
      const frame = (): void => {
        if (page.__coachFrames !== frames) return
        const name = document.querySelector(
          '[data-testid="Coach header"] [role="heading"]'
        )
        const bar = document.querySelector(
          '[data-testid="Coach game"] [data-testid="scoringNotice"], [data-testid="Coach game"] [data-testid="gameReplacedMessage"]'
        )
        const box = bar == null ? null : bar.getBoundingClientRect()
        frames.push({
          name: name == null ? '' : String(name.textContent),
          editor: opacity(
            '[data-testid="Coach game"] [aria-label="Save Rosters"]'
          ),
          spinner: opacity(
            '[data-testid="Coach game"] [aria-label="Loading game"]'
          ),
          bar: box == null ? null : [box.y, box.height]
        })
        requestAnimationFrame(frame)
      }
      requestAnimationFrame(frame)
    })
  }

  async watched(): Promise<Frame[]> {
    return await this.web.evaluate(() => {
      const page = window as any
      const frames = page.__coachFrames
      page.__coachFrames = null
      return frames
    })
  }

  /** The screen as it stands, kept in the run directory. */
  async shot(name: string): Promise<void> {
    await this.session.m.waitForAnimationToEnd()
    await writeFile(
      this.ctx.artifact(`${name}.png`),
      await this.session.m.screenshot()
    )
  }
}

/** The header's row and the gap under it, with no notice showing. */
function atRest({ header, pill }: Places, where: string): void {
  expect(header.height, `${where}: the header row's height`).closeTo(40, 0.5)
  expect(
    pill.y - (header.y + header.height),
    `${where}: the gap from the header to Box Score`
  ).closeTo(7, 0.5)
}

/** A notice stands over the team's name, clear of both controls. */
function overHeader(line: Line, at: Places, where: string): void {
  const { header, back, pill } = at
  expect(line.height, `${where}: its height`).at.least(TARGET - 0.5)
  expect(line.y, `${where}: its top, over the row`).at.most(header.y)
  expect(line.x, `${where}: clear of Back`).at.least(back.x + back.width)
  expect(
    line.y + line.height,
    `${where}: clear of Box Score's touch area`
  ).at.most(pill.y - PILL_REACH + 0.5)
}

/** Nothing on the screen is where it was not `before`. */
function unmoved(before: Places, after: Places, where: string): void {
  for (const part of ['header', 'back', 'pill', 'card'] as const)
    for (const edge of ['x', 'y', 'width', 'height'] as const)
      expect(after[part][edge], `${where}: the ${part}'s ${edge}`).closeTo(
        before[part][edge],
        0.5
      )
}

/** Home and away swapped by the scorekeeper's session, with no plays to lose. */
async function swap(stack: ScoringStack, world: LineupWorld): Promise<void> {
  const scorekeeper = await stack.clientOf(world, 'scorekeeper')
  await scorekeeper.swapGameSides(world.gameId, {
    homeTeamId: world.teams.home,
    awayTeamId: world.teams.away
  })
}

export default defineHarness({
  id: 'scoring/coach-game/header-notices',
  title:
    "Coach Game's notices stand over its header and move nothing: a swap that reads the game again, a refused lineup, and another device's save",
  kind: 'e2e',
  covers: [
    'src/app/screens/CoachGameScreen.tsx',
    'src/app/scoring/ScoringNoticeBar.tsx'
  ],
  stack: 'isolated',
  fixtures: ['coach-plan'],
  exclusive: false,
  surfaces: {
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['gpu'] }
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 10,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'read-again': async ctx => {
      const stack = await scoringStack(ctx)
      const world = await coachPlan(ctx)
      const phone = new CoachGame(ctx, stack, await ctx.browser(PHONE))
      const desktop = new CoachGame(ctx, stack, await ctx.browser(DESKTOP))
      const both = [
        { name: 'phone', coach: phone },
        { name: 'desktop', coach: desktop }
      ]
      const rest: Record<string, Places> = {}
      for (const { name, coach } of both) {
        await coach.open(world)
        await coach.stage()
        rest[name] = await coach.places()
      }

      await swap(stack, world)
      const lines: Record<string, Line> = {}
      const under: Record<string, Places> = {}
      for (const { name, coach } of both) {
        lines[name] = await coach.line(SWAPPED)
        under[name] = await coach.places()
        await coach.shot(`coach-read-again-${name}`)
      }
      await desktop.session.close()

      await phone.watch()
      await recordScreen(
        phone.session.m,
        ctx.runDir,
        'coach-read-again',
        async () => {
          await pause(1000)
          await phone.tap('[aria-label="Read the game again"]')
          await phone.gone(SWAPPED)
          // The server's lineup, the staged change dropped. The editor comes
          // back on its first tab.
          await phone.shown('[aria-label="Save Rosters"]')
          await pause(1000)
        }
      )
      const frames = await phone.watched()
      await phone.tap('[aria-label="Lineup"][role="tab"]')
      await phone.bats(REMOVED, true)

      // A second game, with a ball in play waiting for its result.
      const pending = await coachPlan(ctx)
      await stack.score(pending, [{ type: 'ballInPlay', contact: 'swing' }])
      await phone.open(pending)
      await phone.tap(`[aria-label="Add ${BENCHED} to Lineup"]`)
      await phone.bats(BENCHED, true)
      await pause(500)
      const beforeSave = await phone.places()
      await phone.tap('[aria-label="Save Rosters"]')
      const refused = await phone.line(REFUSED)
      const underRefused = await phone.places()
      await phone.shot('coach-held')
      // The screen's own line, not the app's banner.
      await phone.tap(
        '[data-testid="Coach game"] [aria-label="Unsent changes"]'
      )
      await phone.tap('[aria-label^="Use Server\'s Copy"]')
      await phone.gone(REFUSED)
      await phone.tap('[aria-label="Lineup"][role="tab"]')
      await phone.bats(BENCHED, false)

      for (const { name } of both) {
        atRest(rest[name], name)
        unmoved(rest[name], under[name], `${name}, swapped`)
        overHeader(lines[name], rest[name], `${name}, swapped`)
        expect(lines[name].text).equals(SWAPPED_LINE)
      }
      expect(
        [...new Set(frames.map(frame => frame.name))],
        "the header's name through the read"
      ).deep.equals(['Hosts'])
      const partly = (drawn: number | null): boolean =>
        drawn != null && drawn > 0 && drawn < 1
      const loading = frames.findIndex(frame => frame.spinner != null)
      expect(loading, 'the spinner shows').greaterThan(-1)
      expect(
        frames.some(frame => partly(frame.editor)),
        'the editor fades'
      ).equals(true)
      expect(
        frames.some(frame => partly(frame.spinner)),
        'the spinner fades'
      ).equals(true)
      unmoved(beforeSave, underRefused, 'refused')
      overHeader(refused, beforeSave, 'refused')
      expect(refused.text).equals(REFUSED_LINE)
    },

    'conflict-then-read-again': async ctx => {
      const stack = await scoringStack(ctx)
      const world = await coachPlan(ctx)
      const coach = new CoachGame(ctx, stack, await ctx.browser(PHONE))
      await coach.open(world)
      await coach.stage()
      const rest = await coach.places()

      // The scorekeeper's session bats his leadoff third and saves it.
      await stack.score(world, game => {
        const [first, second, third, ...others] =
          game.liveData.boxscore.teams.home.battingOrder
        return [
          {
            type: 'lineup',
            kind: 'battingOrder',
            side: 'home',
            order: [second, third, first, ...others]
          }
        ]
      })
      const conflict = await coach.line(CONFLICT)
      const underConflict = await coach.places()
      await coach.bats(REMOVED, false)
      await coach.shot('coach-conflict')

      await coach.watch()
      let swapped: Line | undefined
      await recordScreen(
        coach.session.m,
        ctx.runDir,
        'coach-conflict-to-read-again',
        async () => {
          await pause(1000)
          await swap(stack, world)
          swapped = await coach.line(SWAPPED)
          await pause(1000)
        }
      )
      const frames = await coach.watched()
      const underSwapped = await coach.places()

      atRest(rest, 'at rest')
      unmoved(rest, underConflict, 'conflict')
      overHeader(conflict, rest, 'conflict')
      expect(conflict.text).equals(CONFLICT_LINE)
      unmoved(rest, underSwapped, 'swapped')
      expect(swapped?.text).equals(SWAPPED_LINE)
      expect(
        [...new Set(frames.map(frame => JSON.stringify(frame.bar)))],
        'the bar stands still as its text changes'
      ).length(1)
    }
  }
})
