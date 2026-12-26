import { expect } from 'chai'

import type { FixtureManifest } from '../../core/fixtures'
import type { MasonPage } from '../../core/masonPage'
import { readJson } from '../../core/readback'
import { HarnessError } from '../../core/result'
import type { HarnessContext } from '../../core/spec'
import { openLines, type PageRequests, requestsNow } from '../requestWatch'

/**
 * What a game's pages write, proved without the browser's request log, which
 * Mason cannot give (mason#77). Two halves, and a row needs both:
 *
 * - From the moment the watch is in the page (`requestWatch.ts`), every
 *   request to the API that is not a GET is counted against those the row
 *   expects, none filtered out but analytics beacons.
 * - Before that, while the page loads, the game's stored state is read from
 *   the API and must not move. A write then that the server refused, that
 *   changed nothing, or that changed something other than `StoredGame` is
 *   not seen: this half does not claim there was none.
 *
 * Each document load has its own list and its own state. `WebScorer.go`
 * refuses to load another until the writes of the one before were settled.
 */

/** So many requests of `method` to exactly `path`, such as `/api/v1/games/1/events`. */
export interface ExpectedWrite {
  method: string
  path: string
  count: number
}

/** A request the page sent: its path without the query, and its body where asked for. */
export interface SentWrite {
  method: string
  path: string
  body?: string
}

export interface Settlement {
  /** Every write since the page loaded, a HEAD and an OPTIONS too. */
  writes: ExpectedWrite[]
  /**
   * The stored fields this row changes, by path (`events.currentPlay`,
   * `game.homeTeamId`; what is under one is covered by it), each with what
   * must hold of it now. Any other field that moved fails the row.
   */
  changes?: Record<string, (after: any, before: any) => void>
}

type Holds = Settlement['changes'] & object

const text = (after: unknown): void => {
  expect(after).a('string')
}
const madeOnce = (after: unknown, before: unknown): void => {
  if (before != null) expect(after).deep.equals(before)
}

/**
 * What the server works out from any save of a play, measured on a game with
 * nothing scored (an override, balls, a walk, their undos): spread into a
 * row's `changes` beside what the row itself says of `events.currentPlay`,
 * `events.plays`, `game.awayScore` and `game.homeScore`, which are not here.
 * A row whose play changes a lineup says so itself, over the one below.
 */
export const SAVED_PLAY: Holds = {
  // Digests of the stored plays, of the names in them and of the lineups.
  'events.playsDigest': text,
  'events.namesDigest': text,
  'events.lineupsDigest': text,
  'lineups.digest': text,
  // Whether a swap of sides would now reset plays, or only swap.
  'events.swap': after => {
    expect(after).to.be.oneOf(['swap', 'reset'])
  },
  // Which account scored each action, and the newest save's id and time.
  'events.scoringAuthorship': after => {
    expect(after).an('object')
  },
  'events.scoringMutation': after => {
    expect(after).an('object')
  },
  // The names of the players the stored plays point at.
  'events.readerNames': after => {
    expect(after).an('object')
  },
  // The first save stores the lineups the game is scored with, the first
  // pitch those it began with; neither moves them again.
  'lineups.away.current': madeOnce,
  'lineups.home.current': madeOnce,
  'lineups.away.start': madeOnce,
  'lineups.home.start': madeOnce,
  // The first save makes the app the game's scorer, and the game one with
  // plays to read; its first pitch starts it.
  'game.scoringOwner': after => {
    expect(after).equals('teamstation')
  },
  'game.ingestStatus': after => {
    expect(after).equals('ok')
  },
  'game.replayable': after => {
    expect(after).a('boolean')
  },
  'game.hasScoringEvents': after => {
    expect(after).a('boolean')
  },
  'game.isGameLive': after => {
    expect(after).a('boolean')
  },
  'game.status': after => {
    expect(after).to.be.oneOf(['scheduled', 'inProgress'])
  },
  // The runs, hits and errors by inning, added up from the plays.
  'game.linescore': after => {
    expect(after).an('object')
  }
}

/** The parts of the stored game, as its scorer reads them. */
export type StoredGame = Record<
  'events' | 'lineups' | 'game' | 'awayRoster' | 'homeRoster',
  unknown
>

/** A field whose value moved, or that came or went. */
export interface Moved {
  path: string
  before: unknown
  after: unknown
}

/** Every field that differs, down to the single value. */
export function movedFields(before: any, after: any, path = ''): Moved[] {
  if (Object.is(before, after)) return []
  const nested =
    before != null &&
    after != null &&
    typeof before === 'object' &&
    typeof after === 'object' &&
    Array.isArray(before) === Array.isArray(after)
  if (!nested) return [{ path, before, after }]
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].flatMap(
    key =>
      movedFields(before[key], after[key], path === '' ? key : `${path}.${key}`)
  )
}

/** What stands at `path` in a stored game. */
function at(stored: any, path: string): any {
  return path
    .split('.')
    .reduce((value, key) => (value == null ? undefined : value[key]), stored)
}

function words({ path, before, after }: Moved): string {
  const short = (value: unknown): string =>
    String(JSON.stringify(value)).slice(0, 200)
  return `${path}: ${short(before)} -> ${short(after)}`
}

/** What moved outside the fields `named`. */
function moved(
  before: StoredGame,
  after: StoredGame,
  named: string[] = []
): string[] {
  return movedFields(before, after)
    .filter(
      ({ path }) =>
        !named.some(name => path === name || path.startsWith(`${name}.`))
    )
    .map(words)
}

/** How the requests sent differ from those expected, each method and path once. */
export function miscounted(
  sent: SentWrite[],
  expected: ExpectedWrite[]
): string[] {
  const counts = new Map<string, { sent: number; expected: number }>()
  const count = (key: string): { sent: number; expected: number } => {
    const found = counts.get(key) ?? { sent: 0, expected: 0 }
    counts.set(key, found)
    return found
  }
  for (const { method, path } of sent) count(`${method} ${path}`).sent++
  for (const { method, path, count: times } of expected)
    count(`${method} ${path}`).expected += times
  return [...counts]
    .filter(([, times]) => times.sent !== times.expected)
    .map(
      ([write, times]) =>
        `${write}: ${times.sent} sent, ${times.expected} expected`
    )
}

/** Fails naming every one of `found`; chai would cut the list short. */
function none(what: string, found: string[]): void {
  if (found.length === 0) return
  const error = new Error(`${what}:\n${found.join('\n')}`)
  // A failed check, not a broken test (`isAssertion`).
  error.name = 'AssertionError'
  throw error
}

const pause = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

export interface GameWritesParts {
  ctx: HarnessContext
  world: FixtureManifest
  web: MasonPage
  /** Whether the row reads the bodies of its writes. */
  bodies?: boolean
  /** Reads the API as the world's scorer; a unit test gives its own. */
  read?: (path: string) => Promise<unknown>
  /** How long the page may take to go quiet. */
  timeout?: number
}

/** Reads the stack's API with the scorer's own session, signed in once. */
function scorerReads(
  ctx: HarnessContext,
  world: FixtureManifest
): (path: string) => Promise<unknown> {
  const signIn = async (): Promise<string> => {
    await ctx.stack.control?.rateLimits({
      clear: ['password', 'passwordParameters']
    })
    const { signInTestAccount } =
      await import('../../../src/test/passwordFixtures')
    return await signInTestAccount(
      `${ctx.stack.origin}/api/v1`,
      world.accounts.scorer
    )
  }
  // The promise is kept, not the token: the game's parts are read at once.
  let signedIn: Promise<string> | undefined
  return async path => {
    signedIn ??= signIn()
    const token = await signedIn
    return await readJson(ctx.stack.origin, `/api/v1${path}`, {
      headers: { authorization: `Bearer ${token}` }
    })
  }
}

/** The writes of one game's pages, a document load at a time: `WebScorer` holds it. */
export class GameWrites {
  /** The game's own page, and the scoring screen's path. */
  readonly page: string
  readonly score: string
  readonly bodies: boolean
  private readonly parts: GameWritesParts
  private readonly read: (path: string) => Promise<unknown>
  /** The stored game before the page now open was loaded. */
  private before: StoredGame | undefined
  /** The stored game, and how many requests were sent, when last settled. */
  private last: { stored: StoredGame; sent: number } | undefined
  private open = false

  constructor(parts: GameWritesParts) {
    this.parts = parts
    this.read = parts.read ?? scorerReads(parts.ctx, parts.world)
    this.bodies = parts.bodies === true
    this.page = `/games/${parts.world.ids.game}`
    this.score = `${this.page}/score`
  }

  /** The game's saves, as `Settlement.writes` counts them. */
  saves(count: number): ExpectedWrite {
    return { method: 'POST', path: `/api/v1${this.page}/events`, count }
  }

  async stored(): Promise<StoredGame> {
    const { game, awayTeam, homeTeam } = this.parts.world.ids
    const [events, lineups, record, awayRoster, homeRoster] = await Promise.all(
      [
        `/games/${game}/events`,
        `/games/${game}/lineups`,
        `/games/${game}`,
        `/teams/${awayTeam}/roster`,
        `/teams/${homeTeam}/roster`
      ].map(async path => await this.read(path))
    )
    return { events, lineups, game: record, awayRoster, homeRoster }
  }

  /** Fails unless every write of the page now open has been settled. */
  async finished(): Promise<void> {
    if (!this.open) return
    const now = this.seen(await requestsNow(this.parts.web))
    if (this.last == null)
      throw new HarnessError(
        `The writes of this page were never settled: ${now.length} sent`
      )
    if (now.length !== this.last.sent)
      throw new HarnessError(
        `${now.length - this.last.sent} request(s) went out after the writes were settled: ${now
          .slice(this.last.sent)
          .map(({ method, path }) => `${method} ${path}`)
          .join(', ')}`
      )
  }

  /** Before a load: the page now open is settled, and the stored game is read. */
  async leaving(): Promise<void> {
    await this.finished()
    const now = await this.stored()
    if (this.last != null)
      none(
        'stored fields that moved after the writes were settled',
        moved(this.last.stored, now)
      )
    this.before = now
    this.last = undefined
    this.open = false
  }

  /** After a load, the watch in the page: nothing stored moved meanwhile. */
  async loaded(): Promise<void> {
    this.open = true
    await this.quiet()
    none(
      'stored fields that moved while the page loaded',
      moved(this.before!, await this.stored())
    )
  }

  /**
   * Once the page is quiet: every request it sent since its load is one of
   * `writes`, each as often as said, and of the stored game only `changes`
   * moved since before that load. A row may settle more than once; it
   * settles again after any later write. Answers the requests in order.
   */
  async settle({ writes, changes = {} }: Settlement): Promise<SentWrite[]> {
    if (!this.open)
      throw new HarnessError('No page of the game was loaded by the scorer')
    const sent = await this.quiet()
    none('requests sent since the page loaded', miscounted(sent, writes))
    const now = await this.stored()
    none(
      'stored fields that moved since before the page loaded',
      moved(this.before!, now, Object.keys(changes))
    )
    for (const [path, holds] of Object.entries(changes))
      holds(at(now, path), at(this.before, path))
    this.last = { stored: now, sent: sent.length }
    // One that finished meanwhile, missed by the watch or not, is seen here.
    await this.finished()
    return sent
  }

  /** The requests sent, or a failure for one the watch missed or a body it could not read. */
  private seen({ sent, unseen }: PageRequests): SentWrite[] {
    if (unseen.length > 0)
      throw new HarnessError(
        `The page's request watch missed ${unseen.join(', ')}`
      )
    const unread = sent.filter(request => request.unread != null)
    if (unread.length > 0)
      throw new HarnessError(
        `The request watch could not read ${unread.map(({ method, url, unread }) => `the ${unread} body of ${method} ${new URL(url).pathname}`).join(', ')}`
      )
    return sent.map(({ method, url, body }) => ({
      method,
      path: new URL(url).pathname,
      ...(body === undefined ? {} : { body })
    }))
  }

  /** No write has been open or sent for half a second, and the screen shows no save. */
  private async quiet(): Promise<SentWrite[]> {
    const { web, timeout = 30000 } = this.parts
    const end = Date.now() + timeout
    const look = async (): Promise<{ now: PageRequests; saving: boolean }> => ({
      now: await requestsNow(web),
      saving: await web.evaluate(
        () => document.querySelector('[aria-label="Save status"]') != null
      )
    })
    let last = await look()
    for (let still = 0; still < 5;) {
      if (Date.now() > end)
        throw new Error(
          `The page was not quiet after ${timeout / 1000} s: ${last.saving ? 'it shows a save' : 'no save shown'}; writes open: ${openLines(last.now, true).join(', ')}`
        )
      await pause(100)
      const next = await look()
      still =
        !next.saving &&
        openLines(next.now, true).length === 0 &&
        next.now.sent.length === last.now.sent.length
          ? still + 1
          : 0
      last = next
    }
    return this.seen(last.now)
  }
}
