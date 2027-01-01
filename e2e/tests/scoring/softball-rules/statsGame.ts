import { appendFileSync } from 'node:fs'

import { expect } from 'chai'

import {
  GAME_SOCKET_PROTOCOL,
  PROTOCOL_HEADER
} from '../../../../src/common/gameSocket'
import {
  SCORING_FEATURES,
  type ScoringAction
} from '../../../../src/common/scoring/actions'
import { SCORING_FEATURE_HEADER } from '../../../../src/common/scoring/teamRecord'
import type { FixtureManifest } from '../../../core/fixtures'
import type { HarnessContext } from '../../../core/spec'
import { clearSignInLimits } from '../../../rigs/coach/coachApp'
import { tokenOf } from '../../../rigs/eventWeb'
import { scriptLiteral } from '../../../rigs/pageScript'

/**
 * What the stats-columns scenario needs of the `softball-game` world: its
 * two iPride games against Division C (`cVsC`) and Division A (`cVsA`),
 * both filed in Division C and both hosted by Hosts C; the world's
 * scorekeeper and reader signed in; requests to the stack's API as either,
 * every one logged to `stats-columns.log` in the run directory as
 * `$ <METHOD> /api/v1/<path> <body>`, its status and its JSON answer; and a
 * scoring session opened the app's way. Server code loads only inside a
 * scenario.
 */

export type Person = 'scorekeeper' | 'reader'

/** The world's ids by the names the plan gives them. */
export interface StatsWorld {
  world: FixtureManifest
  cGame: string
  crossGame: string
  divisionC: string
  hostsC: string
  visitorsC: string
  visitorsA: string
  /** Hosts C's first batter, who also pitches `cGame` (P-H). */
  hostsLeadoff: string
  /** Each team's ten gumbo ids, in batting order. */
  gumbos: { hostsC: number[]; visitorsC: number[]; visitorsA: number[] }
  call: (
    who: Person,
    method: string,
    path: string,
    body?: unknown
  ) => Promise<{
    status: number
    body: any
  }>
  fetch: typeof fetch
  token: (who: Person) => string
  apiBase: string
}

const ADDRESS = /[^\s"@]+@[^\s"@]+\.[a-z]{2,}/gi

const shown = (value: unknown): string =>
  (typeof value === 'string' ? value : JSON.stringify(value)).replace(
    ADDRESS,
    '<address>'
  )

const parsed = (text: string): unknown => {
  if (text === '') return null
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

const pathOf = (url: string): string => {
  const at = url.indexOf('/api/v1')
  return at < 0 ? url : url.slice(at)
}

const gumbosOf = (ids: Record<string, string>, key: string): number[] => {
  const list = (ids[key] ?? '')
    .split(',')
    .filter(id => id !== '')
    .map(Number)
  expect(list, `softball-game lists ${key}`).length(10)
  return list
}

/** Seeds this scenario's `softball-game` world and signs its people in. */
export async function statsWorld(ctx: HarnessContext): Promise<StatsWorld> {
  const file = ctx.artifact('stats-columns.log')
  appendFileSync(file, `# ${ctx.scenarioId} on ${ctx.surface}\n`)
  const world = await ctx.fixture('softball-game')
  await clearSignInLimits(ctx)
  const tokens: Record<Person, string> = {
    scorekeeper: await tokenOf(ctx, world.accounts.scorekeeper),
    reader: await tokenOf(ctx, world.accounts.reader)
  }
  const apiBase = `${ctx.stack.origin.replace(/\/+$/, '')}/api/v1`
  const logging: typeof fetch = async (input, init) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : input.url
    const method = (
      init?.method ?? (input instanceof Request ? input.method : 'GET')
    ).toUpperCase()
    const sent = typeof init?.body === 'string' ? parsed(init.body) : undefined
    appendFileSync(
      file,
      `$ ${method} ${pathOf(url)}${sent === undefined ? '' : ` ${shown(sent)}`}\n`
    )
    const response = await fetch(input, init)
    appendFileSync(
      file,
      `${response.status}\n${shown(parsed(await response.clone().text()))}\n`
    )
    return response
  }
  const ids = world.ids
  for (const name of [
    'cVsC',
    'cVsA',
    'divisionC',
    'hostsC',
    'visitorsC',
    'visitorsA',
    'hostsLeadoff'
  ])
    expect(ids[name], `softball-game names its ${name}`).a('string')
  return {
    world,
    cGame: ids.cVsC,
    crossGame: ids.cVsA,
    divisionC: ids.divisionC,
    hostsC: ids.hostsC,
    visitorsC: ids.visitorsC,
    visitorsA: ids.visitorsA,
    hostsLeadoff: ids.hostsLeadoff,
    gumbos: {
      hostsC: gumbosOf(ids, 'hostsCGumbos'),
      visitorsC: gumbosOf(ids, 'visitorsCGumbos'),
      visitorsA: gumbosOf(ids, 'visitorsAGumbos')
    },
    apiBase,
    fetch: logging,
    token: who => tokens[who],
    call: async (who, method, path, body) => {
      const response = await logging(`${apiBase}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${tokens[who]}`,
          [PROTOCOL_HEADER]: String(GAME_SOCKET_PROTOCOL),
          [SCORING_FEATURE_HEADER]: SCORING_FEATURES,
          ...(body === undefined ? {} : { 'content-type': 'application/json' })
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
      })
      return { status: response.status, body: parsed(await response.text()) }
    }
  }
}

/**
 * Scores `actions` into `gameId` through a session opened the app's way,
 * as the scorekeeper, with the game's served rules: every problem an error,
 * and everything saved at the end. Where the game asks whose home run limit
 * applies, each team keeps its own.
 */
export async function scoreGame(
  world: StatsWorld,
  gameId: string,
  actions: ScoringAction[]
): Promise<void> {
  const { TeamStationClient } = await import('../../../../src/common/api')
  const { BASEBALL_GAME_RULES } =
    await import('../../../../src/common/gameRules/forGame')
  const { ScoringSession } =
    await import('../../../../src/common/scoring/session')
  const { startingSetup, teamsOf } =
    await import('../../../../src/common/scoring/startingSetup')
  const read = await world.call('scorekeeper', 'GET', `/games/${gameId}/rules`)
  expect(read.status, `${gameId}'s rules`).equals(200)
  if (read.body.rules.pending.length > 0) {
    const answered = await world.call(
      'scorekeeper',
      'PUT',
      `/games/${gameId}/rules/choices`,
      { homeRuns: 'own' }
    )
    expect(answered.status, `${gameId}'s answer`).equals(200)
  }
  const client = new TeamStationClient({
    baseUrl: world.apiBase,
    token: world.token('scorekeeper'),
    fetch: world.fetch
  })
  const contextOf = async (): Promise<
    Parameters<typeof ScoringSession.open>[2]
  > => {
    const game = await client.game(gameId)
    const [away, home] = await Promise.all([
      client.roster(game.awayTeamId),
      client.roster(game.homeTeamId)
    ])
    const rules = game.rules ?? BASEBALL_GAME_RULES
    // Each team's default lineup, as the scoring screen opens with: the
    // world's bats its players in their order, the pitcher leading off.
    const [awayLineup, homeLineup] = await Promise.all([
      client.defaultLineup(game.awayTeamId),
      client.defaultLineup(game.homeTeamId)
    ])
    const defaults = { away: awayLineup.lineup, home: homeLineup.lineup }
    return {
      gamePk: gameId,
      teams: teamsOf(game),
      setup: startingSetup(game, away, home, defaults, true, rules.rules),
      rules
    }
  }
  const session = await ScoringSession.open(
    {
      load: async id => ({
        ...(await client.gameEvents(id)),
        context: await contextOf()
      }),
      save: async (id, change) => await client.saveGameEvents(id, change)
    },
    gameId,
    await contextOf(),
    { setTimer: () => null, clearTimer: () => undefined }
  )
  const scored = session.state.gameData.rules
  expect(scored?.rules.set, `${gameId} is scored under iPride`).equals('ipride')
  expect(scored?.homeRunLimit.home, `${gameId}: Hosts C's limit`).equals(1)
  for (const [index, action] of actions.entries()) {
    const problems = session.apply(action).problems
    if (problems.length > 0)
      throw new Error(
        `${gameId} action ${index} (${JSON.stringify(action)}): ${problems[0].message}`
      )
  }
  await session.flush()
  expect(session.saveFailure, 'the session saved').equals(null)
  expect(session.pending, 'nothing left unsaved').equals(0)
}

const close: ScoringAction = { type: 'gameFlow', kind: 'closePlay' }
const pitch = (call: 'B' | 'C' | 'F'): ScoringAction => ({
  type: 'pitch',
  call
})
const overFence: ScoringAction[] = [
  { type: 'ballInPlay', contact: 'swing', homeRunKind: 'out-of-park' },
  { type: 'result', eventType: 'home_run' },
  close
]
const flyOut = (fielder: number): ScoringAction[] => [
  { type: 'ballInPlay', contact: 'swing', launchAngle: 38, fielder },
  { type: 'result', eventType: 'field_out', outBy: 'catch' },
  close
]
/** From iPride's 1-1: two called strikes. */
const struckOut: ScoringAction[] = [pitch('C'), pitch('C'), close]

/** A team's fielders by the default lineup's positions, from its batting order. */
const fielders = (
  gumbos: number[]
): Record<
  'P' | 'C' | '1B' | '2B' | 'SS' | '3B' | 'LF' | 'CF' | 'RF' | 'SF',
  number
> => ({
  P: gumbos[0],
  C: gumbos[1],
  '1B': gumbos[2],
  '2B': gumbos[3],
  SS: gumbos[4],
  '3B': gumbos[5],
  LF: gumbos[6],
  CF: gumbos[7],
  RF: gumbos[8],
  SF: gumbos[9]
})

/**
 * `cGame` to final. Top 1: Visitors C's first batter homers over the fence
 * against P-H, the limit's one, and the second's is over the limit, an
 * inning-ending out. Bottom 1: Hosts C's leadoff reaches on the shortstop's
 * error; the second batter takes an illegal pitch (a ball, the runner held),
 * fouls to two strikes, fouls the one free foul and fouls out, a strikeout;
 * the third and fourth fly out, the runner left on first.
 */
export function cGameActions(world: StatsWorld): ScoringAction[] {
  const visitors = fielders(world.gumbos.visitorsC)
  return [
    ...overFence,
    // Over the limit: the half ends on it.
    { type: 'ballInPlay', contact: 'swing', homeRunKind: 'out-of-park' },
    { type: 'result', eventType: 'home_run' },
    close,
    {
      type: 'ballInPlay',
      contact: 'swing',
      launchAngle: -6,
      fielder: visitors.SS
    },
    { type: 'result', eventType: 'field_error' },
    { type: 'fieldingPlay', fielders: [visitors.SS], error: visitors.SS },
    close,
    { type: 'batteryEvent', kind: 'illegal_pitch' },
    pitch('F'),
    pitch('F'),
    pitch('F'),
    close,
    ...flyOut(visitors.LF),
    ...flyOut(visitors.CF),
    { type: 'gameFlow', kind: 'endGame' }
  ]
}

/**
 * `crossGame` to final. Hosts C's ninth batter takes the mound (P-H2) and
 * the leadoff moves to right field, so P-H's figures are `cGame`'s alone.
 * Top 1: Visitors A go down in order. Bottom 1: the leadoff flies out, and
 * so do the next two. Ended after one inning.
 */
export function crossGameActions(world: StatsWorld): ScoringAction[] {
  const hosts = fielders(world.gumbos.hostsC)
  const visitors = fielders(world.gumbos.visitorsA)
  return [
    {
      type: 'lineup',
      kind: 'position',
      side: 'home',
      position: 'P',
      player: hosts.RF
    },
    {
      type: 'lineup',
      kind: 'position',
      side: 'home',
      position: 'RF',
      player: hosts.P
    },
    ...struckOut,
    ...struckOut,
    ...struckOut,
    ...flyOut(visitors.SS),
    ...flyOut(visitors.LF),
    ...flyOut(visitors.CF),
    { type: 'gameFlow', kind: 'endGame' }
  ]
}

/** What a table on the page must show: chosen by its heading or its names column's head. */
export interface TableCheck {
  /** The heading drawn above the table, as `Pitching — Visitors C`. */
  heading?: string
  /** The names column's head, as `Opponent division`; or a label its header must have. */
  namesHead?: string
  withLabel?: string
  has?: string[]
  lacks?: string[]
  /** Cells by row (its name, or its index under the header) and column label. */
  cells?: Array<{ row: string | number; column: string; value: string }>
  /** Rows whose name cell must not be a button. */
  plainRows?: string[]
  /** Every column label, exactly and in order. */
  labels?: string[]
  /**
   * Every row by its name, with each figure in `labels`' order: no row may
   * be missing or extra, and rows are found by name, not by position.
   */
  rows?: Record<string, string[]>
}

/**
 * A page script that finds every frozen-names table, picks each check's
 * table and checks it, throwing what is wrong; 'PASS' otherwise.
 */
export function tablesScript(checks: TableCheck[]): string {
  return `
    const checks = ${scriptLiteral(checks)};
    const tables = [...document.querySelectorAll('[data-testid="frozen-names"]')].map(names => {
      const scroller = names.parentElement.querySelector(':scope > [data-testid="frozen-figures"]');
      const figureRows = [...scroller.firstElementChild.firstElementChild.children];
      const nameRows = [...names.children];
      let heading = '';
      for (let at = names.parentElement, depth = 0; at && depth < 6; at = at.parentElement, depth++) {
        const first = at.firstElementChild;
        if (first && first !== names && /\\u2014/.test(first.textContent || '') && (first.textContent || '').length < 80) { heading = first.textContent.trim(); break; }
      }
      return {
        heading,
        nameRows,
        names: nameRows.map(row => (row.textContent || '').trim()),
        labels: [...figureRows[0].children].map(cell => (cell.textContent || '').trim()),
        rows: figureRows.map(row => [...row.children].map(cell => (cell.textContent || '').trim()))
      };
    });
    for (const check of checks) {
      const table = tables.find(t =>
        (check.heading == null || t.heading === check.heading) &&
        (check.namesHead == null || t.names[0] === check.namesHead) &&
        (check.withLabel == null || t.labels.includes(check.withLabel)));
      if (!table) throw Error('No table for ' + JSON.stringify(check) + ' among ' + JSON.stringify(tables.map(t => [t.heading, t.names[0], t.labels.join(' ')])));
      for (const label of check.has || []) if (!table.labels.includes(label)) throw Error(table.heading + ' lacks ' + label + ': ' + table.labels.join(' '));
      for (const label of check.lacks || []) if (table.labels.includes(label)) throw Error(table.heading + ' shows ' + label + ': ' + table.labels.join(' '));
      for (const cell of check.cells || []) {
        const row = typeof cell.row === 'number' ? cell.row : table.names.indexOf(cell.row);
        const column = table.labels.indexOf(cell.column);
        const value = row < 0 || column < 0 || !table.rows[row] ? undefined : table.rows[row][column];
        if (value !== cell.value) throw Error(table.heading + ' ' + cell.row + ' ' + cell.column + ' reads ' + value + ', not ' + cell.value + ' (' + JSON.stringify(table.names) + ')');
      }
      for (const name of check.plainRows || []) {
        const at = table.names.indexOf(name);
        if (at < 0) throw Error(table.heading + ' has no ' + name + ' row');
        const row = table.nameRows[at];
        if (row.querySelector('[role="button"]') || row.getAttribute('role') === 'button') throw Error(name + ' is a button');
      }
      if (check.labels && JSON.stringify(table.labels) !== JSON.stringify(check.labels)) throw Error(table.heading + ' labels read ' + JSON.stringify(table.labels) + ', not ' + JSON.stringify(check.labels));
      if (check.rows) {
        const drawn = table.names.slice(1);
        const wanted = Object.keys(check.rows);
        if (JSON.stringify([...drawn].sort()) !== JSON.stringify([...wanted].sort())) throw Error(table.heading + ' rows are ' + JSON.stringify(drawn) + ', not ' + JSON.stringify(wanted));
        for (const name of wanted) {
          const row = table.rows[table.names.indexOf(name)];
          if (JSON.stringify(row) !== JSON.stringify(check.rows[name])) throw Error(table.heading + ' ' + name + ' reads ' + JSON.stringify(row) + ', not ' + JSON.stringify(check.rows[name]));
        }
      }
    }
    return 'PASS';
  `
}
