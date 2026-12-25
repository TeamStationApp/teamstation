import { writeFileSync } from 'node:fs'

import {
  PLACEHOLDER_AWAY,
  PLACEHOLDER_HOME
} from '../../../src/app/practice/placeholderTeams'
import { BlockedError } from '../../core/result'
import type { HarnessContext, WebSession } from '../../core/spec'
import { motionPage } from '../app/motionPage'
import { clearSignInLimits, stackSql } from '../coach/coachApp'
import { eases, type Part } from '../easing'
import {
  aimLanding,
  type FieldDriver,
  maestroDriver,
  setTrajectory
} from '../fieldPointer'
import { type LoggedRequest, requestRows } from '../platform/requestLog'
import { paneScript } from '../rosterPane'
import { staying } from '../staying'
import { enabled, pressControl } from './webScorer'

/**
 * Practice Scoring as a person plays it in a browser that Mason leases: from
 * Home's last row to setup, the roster sheet and the field. Every press,
 * drag and key is a Mason command, and the page is only read.
 */

export const PHONE = { width: 402, height: 874 }
/** Wide enough for the box score beside the field. */
export const WIDE = { width: 1280, height: 860 }

export const HERONS = PLACEHOLDER_HOME.name
export const FOXES = PLACEHOLDER_AWAY.name

export type Side = 'Home Team' | 'Away Team'
export type Tab = 'Roster' | 'Lineup' | 'Defense'

const POSITIONS = ['P', 'C', '1B', '2B', '3B', 'SS', 'LF', 'CF', 'RF'] as const
export type Spot = (typeof POSITIONS)[number]

/** A placeholder team's nine starters, by where each plays. */
export function starters(
  team: typeof PLACEHOLDER_HOME
): Array<{ spot: Spot; name: string }> {
  return POSITIONS.map((spot, index) => ({
    spot,
    name: team.roster[index].shortName
  }))
}

export interface PracticeWeb {
  ctx: HarnessContext
  session: WebSession
  m: any
  web: WebSession['web']
  field: FieldDriver
  /** Presses the control so labelled, once it is still; the topmost, of several. */
  click: (label: string) => Promise<void>
  /** Presses what `css` names, once it is still. */
  press: (css: string, what?: string) => Promise<void>
  /** Waits until something `css` names is drawn, and not on its way out. */
  see: (css: string, timeout?: number) => Promise<void>
  /** Waits until nothing `css` names is on the page. */
  gone: (css: string, timeout?: number) => Promise<void>
  /** Waits until the page reads `words`. */
  reads: (words: string, timeout?: number) => Promise<void>
  /** Replaces what the field labelled `label` holds. */
  type: (label: string, value: string) => Promise<void>
  /** Types `text` where the focus is, after what is there. */
  keys: (text: string) => Promise<void>
  /** Runs `act` and fails unless each of `parts` moved through frames. */
  eases: (
    label: string,
    act: () => Promise<unknown>,
    parts: Part[]
  ) => Promise<void>
  shot: (name: string) => Promise<void>
}

export const labelled = (label: string): string =>
  `[aria-label=${JSON.stringify(label)}]`
export const tested = (id: string): string =>
  `[data-testid=${JSON.stringify(id)}]`
const startsWith = (label: string): string =>
  `[aria-label^=${JSON.stringify(label)}]`

const pause = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

export function practiceWeb(
  ctx: HarnessContext,
  session: WebSession
): PracticeWeb {
  const { m, web } = session
  const page = motionPage(m) as Parameters<typeof pressControl>[1]
  const press = async (css: string, what = css): Promise<void> => {
    // A list within the page may hold it out of sight: `pressControl` scrolls
    // to what the window cuts off, and never to what a list does.
    await web.evaluate(selector => {
      const nodes = Array.from(document.querySelectorAll(selector)).filter(
        node => node.checkVisibility()
      )
      if (nodes.length === 0) return
      const node = nodes[nodes.length - 1]
      const box = node.getBoundingClientRect()
      const hit = document.elementFromPoint(
        box.x + box.width / 2,
        box.y + box.height / 2
      )
      if (!node.contains(hit)) node.scrollIntoView({ block: 'nearest' })
    }, staying(css))
    await pressControl(m, page, staying(css), what)
  }
  /** Waits for the page, and names what never came. */
  const waits = async (
    what: string,
    wait: () => Promise<unknown>
  ): Promise<void> => {
    try {
      await wait()
    } catch (error) {
      throw new Error(`Waiting for ${what}: ${(error as Error).message}`)
    }
  }
  const see = async (css: string, timeout = 30000): Promise<void> => {
    await waits(css, async () => {
      await web.waitFor(
        selector =>
          Array.from(document.querySelectorAll(selector)).some(node =>
            node.checkVisibility()
          ),
        { timeout },
        staying(css)
      )
    })
  }
  return {
    ctx,
    session,
    m,
    web,
    field: maestroDriver(m),
    press,
    see,
    click: async label => {
      await press(enabled(label), label)
    },
    gone: async (css, timeout = 15000) => {
      await waits(`no ${css}`, async () => {
        await web.waitFor(
          selector => document.querySelector(selector) == null,
          { timeout },
          css
        )
      })
    },
    reads: async (words, timeout = 30000) => {
      await waits(words, async () => {
        await web.waitFor(
          text => document.body.innerText.includes(text),
          { timeout },
          words
        )
      })
    },
    type: async (label, value) => {
      await press(labelled(label), label)
      await m.eraseText({ characters: 60 })
      await m.inputText({ text: value })
    },
    keys: async text => {
      await m.inputText({ text })
    },
    eases: async (label, act, parts) => {
      await eases(m, label, act, parts, ctx.artifact('motion'))
    },
    shot: async name => {
      await m.takeScreenshot({ path: ctx.artifact(`${name}.png`) })
    }
  }
}

/** Signs `role` in through the password form, in a window of `size`. */
export async function signedInWeb(
  ctx: HarnessContext,
  role: string,
  size = WIDE
): Promise<PracticeWeb> {
  await clearSignInLimits(ctx)
  const session = await ctx.browser(size)
  await session.m.openLink({ link: `${ctx.stack.origin}/` })
  await ctx.signIn(role, session.m)
  return practiceWeb(ctx, session)
}

export const HOME_ROW = tested('home-practice-row')
export const START = 'Start Practice Game'

/** Home, scrolled to its last row, clear of the bar at the foot of a phone. */
export async function atHomeRow(p: PracticeWeb): Promise<void> {
  await p.see(HOME_ROW)
  await p.m.scrollUntilVisible({
    element: { id: 'home-practice-row' },
    direction: 'DOWN'
  })
}

/** Home, scrolled to its last row, and that row pressed. */
export async function openSetup(p: PracticeWeb): Promise<void> {
  await p.m.openLink({ link: `${p.ctx.stack.origin}/` })
  await atHomeRow(p)
  await p.press(HOME_ROW, 'Practice Scoring')
  await p.see(tested('practice-home'))
}

/** Fills whichever sides are empty with the built-in teams. */
export async function fillPlaceholders(p: PracticeWeb): Promise<void> {
  await p.press(
    `${tested('practice-placeholders')} [role="button"]`,
    'Use placeholder teams'
  )
}

/** Starts the game and waits for its field to be drawn. */
export async function startGame(p: PracticeWeb): Promise<void> {
  await p.m.tapOn({ text: START, timeout: 15000 })
  await p.see(labelled('Open scoring menu'), 60000)
  await p.see('canvas[data-field-ready="true"]', 90000)
}

export async function scoringMenu(p: PracticeWeb, item: string): Promise<void> {
  await p.click('Open scoring menu')
  await p.click(item)
}

export async function openRosters(p: PracticeWeb): Promise<void> {
  await scoringMenu(p, 'Set Team Rosters')
  await p.see(labelled('Save Rosters'))
}

/** Turns the roster sheet to a team or a tab, and waits for its pane. */
export async function turnTo(p: PracticeWeb, label: Side | Tab): Promise<void> {
  await p.press(`${labelled(label)}[role="tab"]`, label)
  const drawn = Date.now() + 15000
  while (!(await p.field.evaluate<boolean>(paneScript(label)))) {
    if (Date.now() > drawn) throw new Error(`${label}'s pane was not drawn`)
    await pause(100)
  }
}

/** The names in the lineup of the open Lineup tab, in batting order. */
export async function lineup(p: PracticeWeb): Promise<string[]> {
  return await p.web.evaluate(() =>
    Array.from(
      document.querySelectorAll(
        '[data-testid="Roster pane"]:not([aria-hidden="true"]) [aria-label^="Reorder "]'
      )
    ).map(node => String(node.getAttribute('aria-label')).slice(8))
  )
}

/** Where the middle of what `css` names is drawn, once it holds still. */
export async function centre(
  p: PracticeWeb,
  css: string
): Promise<{ x: number; y: number }> {
  await p.see(css)
  const read = async (): Promise<{ x: number; y: number }> =>
    await p.web.evaluate(selector => {
      const nodes = Array.from(document.querySelectorAll(selector)).filter(
        node => node.checkVisibility()
      )
      const node = nodes[nodes.length - 1]
      node.scrollIntoView({ block: 'nearest' })
      const box = node.getBoundingClientRect()
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    }, staying(css))
  let last = await read()
  for (let still = 0; still < 2;) {
    await pause(100)
    const next = await read()
    still = Math.hypot(next.x - last.x, next.y - last.y) < 1 ? still + 1 : 0
    last = next
  }
  return last
}

const point = (at: { x: number; y: number }): string =>
  `${Math.round(at.x)},${Math.round(at.y)}`

/** Drags what `from` names onto what `to` names, holding it first so it lifts. */
export async function drag(
  p: PracticeWeb,
  from: string,
  to: string
): Promise<void> {
  const end = await centre(p, to)
  const start = await centre(p, from)
  await p.m.dragAndDrop({
    from: { point: point(start) },
    to: { point: point(end) },
    holdDuration: 700,
    duration: 700
  })
  await pause(400)
}

/** Puts `names` at the end of the open Lineup tab's order, one press each. */
export async function bat(p: PracticeWeb, names: string[]): Promise<void> {
  for (const name of names) {
    await p.click(`Add ${name} to Lineup`)
    await p.see(labelled(`Reorder ${name}`))
  }
}

/** Drags each player onto his place on the open Defense tab. */
export async function field(
  p: PracticeWeb,
  players: Array<{ spot: Spot; name: string }>
): Promise<void> {
  for (const { spot, name } of players) {
    await drag(p, labelled(name), `[data-roster-target="defense-${spot}"]`)
    await p.web.waitFor(
      (target, who) => {
        const card = document.querySelector(target)
        return card != null && String(card.textContent).includes(who)
      },
      { timeout: 15000 },
      `[data-roster-target="defense-${spot}"]`,
      name.split(' ')[0]
    )
  }
}

/** Waits until the deck takes a pitch. */
export async function canPitch(p: PracticeWeb): Promise<void> {
  await p.see(enabled('Ball'), 60000)
}

/** Throws `count` pitches called `call`, each once the deck takes it. */
export async function pitches(
  p: PracticeWeb,
  call: 'Ball' | 'Called Strike' | 'Swinging Strike',
  count: number
): Promise<void> {
  for (let n = 0; n < count; n++) {
    await canPitch(p)
    await p.click(call)
  }
}

/** A swing the batter hits over the wall in center. */
export async function homeRun(p: PracticeWeb): Promise<void> {
  await canPitch(p)
  await p.click('Swing in Play')
  await p.click('Home Run')
  await p.see(startsWith('Drag where the ball was hit'))
  await aimLanding(p.field, 0.5, 0.18)
  await setTrajectory(p.field)
}

/** The line score beside the field: each side's innings, then runs, hits and errors. */
export interface Line {
  away: string[]
  home: string[]
}

/** The line score's figures, read from the box score beside the field. */
export async function lineScore(p: PracticeWeb): Promise<Line> {
  return await p.web.evaluate(() => {
    const figures = document.querySelector(
      '[data-testid="replay-box-score-line-figures"]'
    )
    if (figures == null) throw new Error('No box score beside the field')
    // Its rows' words, left to right: the headings, the visitors, the home team.
    const rows = new Map<number, Array<{ x: number; text: string }>>()
    for (const leaf of Array.from(figures.querySelectorAll('*'))) {
      if (leaf.children.length > 0) continue
      const box = leaf.getBoundingClientRect()
      const y = Math.round(box.y / 4)
      if (!rows.has(y)) rows.set(y, [])
      rows.get(y)!.push({ x: box.x, text: String(leaf.textContent) })
    }
    const read = Array.from(rows.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([, row]) => row.sort((a, b) => a.x - b.x).map(cell => cell.text))
    return { away: read[1], home: read[2] }
  })
}

/** A player's line in the box score beside the field, as its figures read. */
export async function boxLine(p: PracticeWeb, name: string): Promise<string[]> {
  return await p.web.evaluate(who => {
    const box = document.querySelector('[data-testid="replay-box-score"]')
    if (box == null) throw new Error('No box score beside the field')
    const cell = Array.from(box.querySelectorAll('*')).find(
      node =>
        node.children.length === 0 && String(node.textContent).trim() === who
    )
    if (cell == null) return []
    return Array.from(cell.parentElement!.children)
      .slice(1)
      .map(node => String(node.textContent))
  }, name)
}

/**
 * A pitcher's line in his team's pitching table, and the table's totals, as
 * their figures read: IP, H, R, ER, BB, SO, HBP, pitches and strikes. The
 * box score is scrolled to its foot first, and fails unless the totals, the
 * table's last row, are then drawn whole inside it.
 */
export async function pitchingLines(
  p: PracticeWeb,
  team: string,
  name: string
): Promise<{ line: string[]; totals: string[] }> {
  return await p.web.evaluate(
    (table, who) => {
      const box = document.querySelector('[data-testid="replay-box-score"]')
      if (box == null) throw new Error('No box score beside the field')
      // React Native's own `scrollTo` stands on this node: it takes no `top`.
      box.scrollTop = box.scrollHeight
      const title = Array.from(box.querySelectorAll('*')).find(
        node => node.children.length === 0 && node.textContent === table
      )
      if (title == null) throw new Error(`No table called ${table}`)
      const after = Array.from(
        title.parentElement!.parentElement!.querySelectorAll('*')
      ).filter(
        node =>
          (title.compareDocumentPosition(node) &
            Node.DOCUMENT_POSITION_FOLLOWING) !==
          0
      )
      const read = (first: string): string[] => {
        // The lines may stand in a box of their own, which eases open.
        const row = after.find(
          each =>
            each.children.length > 1 &&
            String(each.firstElementChild!.textContent).trim() === first
        )
        if (row == null) throw new Error(`${table} has no row for ${first}`)
        const at = row.getBoundingClientRect()
        const within = box.getBoundingClientRect()
        if (at.top < within.top - 1 || at.bottom > within.bottom + 1)
          throw new Error(`${first}'s row in ${table} is cut off`)
        return Array.from(row.children)
          .slice(1)
          .map(node => String(node.textContent))
      }
      return { line: read(who), totals: read('Totals') }
    },
    `${team} pitching`,
    name
  )
}

/** The scoreboard, as the page says it aloud. */
export async function summary(p: PracticeWeb): Promise<string> {
  return await p.web.evaluate(() =>
    Array.from(document.querySelectorAll('[aria-live="polite"]'))
      .map(
        node => `${String(node.getAttribute('aria-label'))} ${node.textContent}`
      )
      .join(' ')
  )
}

/** Leaves the game through its menu and answers its question. */
export async function discard(p: PracticeWeb): Promise<void> {
  await scoringMenu(p, 'Exit Current Game')
  await p.click('Discard and Exit')
  await p.see(tested('practice-home'))
}

/** The stack's tables that a scored game, an edited roster or a new person would change. */
const TABLES = [
  'teams',
  'games',
  'events',
  'event_players',
  'plate_appearances',
  'game_player_stats',
  'game_stats_state',
  'game_guest_details',
  'game_plans',
  'users',
  'memberships',
  'notification_events'
]

/** Each table's row count, and a digest of its rows. */
type Rows = Record<string, { rows: number; digest: string }>

async function tables(ctx: HarnessContext): Promise<Rows> {
  const found: Rows = {}
  for (const table of TABLES) {
    const { rows } = await stackSql(
      ctx,
      `select count(*)::int as rows,
         md5(coalesce(string_agg(md5(t::text), '' order by md5(t::text)), '')) as digest
       from ${table} t`
    )
    found[table] = {
      rows: Number(rows[0].rows),
      digest: String(rows[0].digest)
    }
  }
  return found
}

/**
 * Whether a request writes a game's data: any but a read, except the app's
 * own page views.
 */
export function writesGameData(row: LoggedRequest): boolean {
  return (
    row.path.startsWith('/api/') &&
    !['GET', 'HEAD', 'OPTIONS'].includes(row.method) &&
    row.path !== '/api/v1/analytics/events'
  )
}

/**
 * Watches the stack from here on: `check` fails if a request wrote a game's
 * data or a table's rows changed, and keeps what it saw as
 * `nothing-saved.log`. The whole stack is watched, so its spec is
 * `exclusive`.
 */
export async function watchForWrites(
  ctx: HarnessContext
): Promise<{ check: () => Promise<void> }> {
  const { control } = ctx.stack
  if (control == null)
    throw new BlockedError('this stack has no control routes to read')
  const log = async (since: number): Promise<LoggedRequest[]> =>
    requestRows(await control.call('GET', `requests?since=${since}&path=/api/`))
  // By the stack's own clock, which stamps the rows.
  const since = Math.max(0, ...(await log(0)).map(row => row.at)) + 1
  const before = await tables(ctx)
  return {
    check: async () => {
      // A write still on its way when the game closed would come by now.
      await pause(3000)
      const asked = await log(since)
      const after = await tables(ctx)
      const writes = asked.filter(writesGameData)
      const changed = TABLES.filter(
        table =>
          before[table].rows !== after[table].rows ||
          before[table].digest !== after[table].digest
      )
      const counts = new Map<string, number>()
      for (const row of asked) {
        const key = `${row.method} ${row.path.replace(/[a-z]{3,}_[A-Za-z0-9]+|\d{4,}/g, ':id')}`
        counts.set(key, (counts.get(key) ?? 0) + 1)
      }
      writeFileSync(
        ctx.artifact('nothing-saved.log'),
        [
          `Requests to the API while practising: ${asked.length}`,
          ...[...counts]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([key, n]) => `  ${n} x ${key}`),
          `Game-data writes: ${writes.length}`,
          ...writes.map(row => `  ${row.method} ${row.path}`),
          'Rows before and after, with a digest of each table:',
          ...TABLES.map(
            table =>
              `  ${table}: ${before[table].rows} ${before[table].digest} -> ${after[table].rows} ${after[table].digest}${changed.includes(table) ? ' CHANGED' : ''}`
          ),
          ''
        ].join('\n')
      )
      if (asked.length === 0)
        throw new Error('The stack logged no request at all: nothing is proven')
      if (writes.length > 0)
        throw new Error(
          `Practice wrote to the server: ${writes.map(row => `${row.method} ${row.path}`).join(', ')}`
        )
      if (changed.length > 0)
        throw new Error(`Practice changed ${changed.join(', ')}`)
    }
  }
}
