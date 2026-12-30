import { mock } from 'node:test'

import { expect } from 'chai'
import type { CompiledQuery, Kysely } from 'kysely'
import { afterEach, beforeEach, describe, it } from 'mocha'

import type { PlannedGame } from '../../common/autoScheduler/types'
import type { GameProposal } from '../../common/gameApprovals'
import { withQueryReplies } from '../../test/queryReplies'
import * as access from '../access'
import * as cancel from '../autoScheduler/cancel'
import { proposePlanned } from '../autoScheduler/propose'
import type { Snapshot } from '../autoScheduler/snapshot'
import { atomic } from '../db/atomic'
import type { Database } from '../db/database'
import { withRolesRead } from '../db/readOnce'
import * as lineups from '../events/teamLineups'
import * as requests from '../groups/requests'
import * as rights from '../groups/rights'
import { frozenNamesOf } from '../notifications/requestInformation'
import * as teamFacts from '../teams/teamFacts'
import * as umpires from '../umpires/assignments'
import * as fieldWarnings from '../venues/fieldWarnings'
import { divisionGameConsent } from './divisionGameConsent'
import {
  gameVersion,
  materialGame,
  proposeGame,
  proposeGames,
  resendGameRequest
} from './gameApprovals'

/**
 * `proposeGames` against `proposeGame` one game at a time, on a database
 * kept in memory: the same rows written, the same changes told, the same
 * answers and refusals. The rights and the field warnings are stubbed; the
 * proposal path's own statements run against the rows.
 */

type Row = Record<string, unknown>

const actor = { userId: 'usr_sender', isAdmin: false, scopes: [] }
const clock = { now: () => new Date('2027-01-01T00:00:00Z') }

/** One way of proposing, as `bothWays` compares it. */
interface Way {
  rows: ReturnType<typeof named>
  answer: string
  statements: number
  warned: Array<{ fields: unknown[]; games: unknown[] }>
  rechecked: string[]
  /** The games each umpire rechecker was built for. */
  rechecking: string[][]
}

/** The tables the proposal path writes, and what it announced. */
interface Memory {
  tables: Record<string, Row[]>
  told: string[]
  statements: number
  reply: (query: CompiledQuery) => unknown[]
}

/** The rows of a multi-row `values (…), (…)`, by their columns. */
function inserted(
  columns: string[],
  values: string,
  parameters: readonly unknown[]
): Row[] {
  return [...values.matchAll(/\(([^()]*)\)/g)].map(group => {
    const row: Row = {}
    group[1].split(', ').forEach((item, i) => {
      const at = /^\$(\d+)$/.exec(item.trim())
      if (at != null) row[columns[i]] = parameters[Number(at[1]) - 1]
    })
    return row
  })
}

function memory(): Memory {
  const tables: Record<string, Row[]> = {
    group_requests: [],
    group_request_sides: [],
    notification_events: [],
    creation_idempotency: [],
    games: [],
    schedule_preview_games: []
  }
  const told: string[] = []
  const m: Memory = {
    tables,
    told,
    statements: 0,
    reply: query => {
      m.statements++
      const { sql } = query
      const p = query.parameters
      if (sql.startsWith('select pg_advisory_xact_lock')) return []
      // No team of these games is a placeholder to settle.
      if (sql.startsWith('\n    with freed as (')) return []
      if (sql.startsWith('select pg_notify')) {
        told.push(
          ...(Array.isArray(p[1])
            ? (p[1] as string[]).map(payload => `${String(p[0])} ${payload}`)
            : [`${String(p[0])} ${String(p[1])}`])
        )
        return []
      }
      const insert =
        /^insert into "(\w+)" \(([^)]*)\) values (.*?)( returning \*)?$/s.exec(
          sql
        )
      if (insert != null) {
        const columns = insert[2]
          .split(', ')
          .map(column => column.replace(/"/g, ''))
        const rows = inserted(columns, insert[3], p).map(row =>
          insert[1] === 'group_requests'
            ? {
                status: 'pending',
                resolved_at: null,
                resolved_by: null,
                ...row
              }
            : row
        )
        tables[insert[1]] ??= []
        tables[insert[1]].push(...rows)
        return insert[4] == null ? [] : rows.map(row => ({ ...row }))
      }
      const byId = (table: string, column: string, id: unknown): Row[] =>
        tables[table].filter(row => row[column] === id).map(row => ({ ...row }))
      if (
        sql.startsWith(
          'select "body_hash", "response" from "creation_idempotency"'
        )
      )
        return byId('creation_idempotency', 'key', p[1])
      if (
        sql.startsWith(
          'select "key", "body_hash", "response" from "creation_idempotency"'
        )
      )
        return tables.creation_idempotency.filter(row =>
          p.slice(1).includes(row.key)
        )
      if (sql.startsWith('select * from "group_requests" where "id" = $1'))
        return byId('group_requests', 'id', p[0])
      if (
        sql.startsWith(
          'select * from "group_request_sides" where "request_id" = $1'
        )
      )
        return byId('group_request_sides', 'request_id', p[0])
      if (sql.startsWith('select "field_id" from "games" where "id" = $1'))
        return byId('games', 'id', p[0])
      // A game's teams and division, and the division each team counts it
      // in (`noteGameFigures`), which these rows leave to the game's own.
      if (
        sql.startsWith(
          'select "home_team_id", "away_team_id", "division_id"'
        ) &&
        sql.endsWith(' from "games" where "id" = $1')
      )
        return byId('games', 'id', p[0])
      if (sql.startsWith('select "id" from "divisions" where "id" = $1'))
        return [{ id: p[0] }]
      // A held proposal's league, which its warnings are recorded for.
      if (sql.startsWith('select "league_id" from "divisions" where "id" = $1'))
        return [{ league_id: 'lea_a' }]
      if (sql.startsWith('select "name" from "teams" where "id" = $1'))
        return [{ name: `Team ${String(p[0])}` }]
      if (sql.startsWith('select "name" from "divisions" where "id" = $1'))
        return [{ name: `Division ${String(p[0])}` }]
      if (sql.includes('from "venue_fields" inner join "venues"'))
        return [
          {
            sizes: ['50/70'],
            deleted_at: null,
            pin_latitude: null,
            pin_longitude: null,
            name: 'Demo Park',
            address: '1 Demo Way',
            latitude: 1,
            longitude: 2
          }
        ]
      if (sql.startsWith('select "value" from "system_settings"'))
        return [{ value: true }]
      if (sql.startsWith('select "game_key" from "schedule_preview_games"'))
        return byId('schedule_preview_games', 'preview_id', p[0])
      if (
        sql.startsWith(
          'update "notification_events" set "metadata" = metadata ||'
        )
      ) {
        for (const row of tables.notification_events)
          if (row.source_type === p[1] && row.source_id === p[2])
            row.metadata = {
              ...(row.metadata as object),
              frozen: JSON.parse(String(p[0]))
            }
        return []
      }
      if (
        sql.startsWith(
          'update "group_requests" set "status" = $1, "game_id" = $2, "resolved_at" = $3 where "id" = $4'
        )
      ) {
        for (const row of tables.group_requests)
          if (row.id === p[3])
            Object.assign(row, {
              status: p[0],
              game_id: p[1],
              resolved_at: p[2]
            })
        return []
      }
      if (
        sql.startsWith(
          'update "group_requests" set "status" = $1, "game_id" = terms->>\'proposedGameId\', "resolved_at" = $2 where "id" in'
        )
      ) {
        const changed: Row[] = []
        for (const row of tables.group_requests)
          if (p.slice(2).includes(row.id)) {
            Object.assign(row, {
              status: p[0],
              game_id: (row.terms as { proposedGameId: string }).proposedGameId,
              resolved_at: p[1]
            })
            changed.push({ ...row })
          }
        return changed
      }
      if (
        sql.startsWith(
          'update "schedule_preview_games" set "game_id" = $1 where "request_id" = $2'
        )
      )
        return []
      throw new Error(`Unexpected SQL: ${sql}`)
    }
  }
  return m
}

/**
 * A memory whose games and requests change as well: an update by id sets its
 * columns, and a game is read back as it stands, with no play stored.
 */
function changing(): Memory {
  const m = memory()
  const proposing = m.reply
  m.reply = query => {
    const { sql, parameters: p } = query
    if (/^select .* from "games" where "id" = \$1( for update)?$/s.test(sql))
      return m.tables.games
        .filter(row => row.id === p[0])
        .map(row => ({ ...row }))
    // Where a crossover that counts for both was counted before its change:
    // the first value given for each team, its own division.
    if (sql.startsWith('select coalesce($1::text, (select counted_member'))
      return [{ home: p[0] ?? p[3], away: p[4] ?? p[7] }]
    const update =
      /^update "(games|group_requests)" set (.*) where "id" = \$(\d+)$/s.exec(
        sql
      )
    if (update != null) {
      for (const row of m.tables[update[1]])
        if (row.id === p[Number(update[3]) - 1])
          for (const [, column, at] of update[2].matchAll(/"(\w+)" = \$(\d+)/g))
            row[column] = p[Number(at) - 1]
      return []
    }
    if (
      sql.startsWith('update "notification_events" set "metadata" = metadata')
    )
      return proposing(query)
    // No plays, no side a scoring write filled, no placeholder to settle, no
    // earlier answer, no newer request, and no preview's row.
    const nothing = [
      '\n    with freed as (',
      'select "id" from "teams" where "open_side_game_id" = $1',
      'select "id" from "events"',
      'select "response" from "creation_idempotency"',
      'select "id" from "group_requests"',
      'select "preview_id" from "schedule_preview_games"',
      'update "'
    ]
    return nothing.some(start => sql.startsWith(start)) ? [] : proposing(query)
  }
  return m
}

/** The rows and announcements, each id made here named by its key. */
function named(m: Memory): {
  tables: Record<string, string[]>
  told: string[]
} {
  const names = new Map<string, string>()
  for (const held of m.tables.creation_idempotency) {
    const id = (held.response as { id: string }).id
    names.set(id, `<request ${String(held.key)}>`)
    const request = m.tables.group_requests.find(row => row.id === id)
    const game = (request?.terms as { proposedGameId?: string } | undefined)
      ?.proposedGameId
    if (game != null) names.set(game, `<game ${String(held.key)}>`)
  }
  for (const event of m.tables.notification_events)
    names.set(String(event.id), '<audit>')
  const text = (value: unknown): string => {
    let out = JSON.stringify(value)
    for (const [id, name] of names) out = out.split(id).join(name)
    return out
  }
  return {
    tables: Object.fromEntries(
      Object.entries(m.tables).map(([table, rows]) => [
        table,
        rows.map(text).sort()
      ])
    ),
    told: m.told.map(text)
  }
}

function body(
  n: number,
  overrides: Partial<GameProposal['game']> = {}
): GameProposal {
  return {
    sender: { kind: 'division', id: 'sea_a' },
    game: {
      homeTeamId: `tem_home${n}`,
      awayTeamId: `tem_away${n}`,
      divisionId: 'sea_a',
      startAt: `2027-04-0${n}T14:00:00.000Z`,
      endAt: `2027-04-0${n}T16:00:00.000Z`,
      timezone: 'America/New_York',
      venue: null,
      outsideTournament: null,
      status: 'scheduled',
      exhibition: n === 3,
      fieldId: n === 2 ? null : 'fld_a',
      fieldSize: n === 2 ? null : '50/70',
      ...overrides
    },
    idempotencyKey: `schedule:spv_a:game${n}`
  }
}

/** Runs `work` on its own memory, in one transaction as a publication does. */
async function inMemory<T>(
  m: Memory,
  work: (db: Kysely<Database>) => Promise<T>
): Promise<T | { refused: string }> {
  let answer: T | { refused: string } | undefined
  await withQueryReplies(m.reply, async db => {
    try {
      answer = await atomic(
        db,
        async trx => await withRolesRead(trx, async () => await work(trx))
      )
    } catch (error) {
      answer = { refused: (error as Error).message }
    }
  })
  return answer!
}

describe('proposing new games together', () => {
  /** Sides the sender may not approve, as `${teamId}`. */
  let unapproved: Set<string>
  let warned: Array<{ fields: unknown[]; games: unknown[] }>
  let rechecked: string[]
  let rechecking: string[][]
  /** What `requireScheduler` refuses with, if anything. */
  let refusal: string | undefined
  beforeEach(() => {
    unapproved = new Set()
    warned = []
    rechecked = []
    rechecking = []
    mock.method(rights, 'currentActor', async () => actor)
    refusal = undefined
    mock.method(rights, 'requireScheduler', async () => {
      if (refusal != null) throw new Error(refusal)
    })
    mock.method(rights, 'canScheduleFor', async () => true)
    mock.method(
      requests,
      'approvesSide',
      async (_db: unknown, _actor: unknown, side: { id: string }) =>
        !unapproved.has(side.id)
    )
    mock.method(teamFacts, 'teamFacts', async (_db: unknown, id: string) => ({
      id,
      kind: id.startsWith('tem_stub') ? 'external' : 'full',
      custodian_type: id.startsWith('tem_stub') ? 'division' : null,
      custodian_id: id.startsWith('tem_stub') ? 'sea_a' : null,
      merged_into: null
    }))
    mock.method(
      fieldWarnings,
      'refreshFieldWarnings',
      async (
        _db: unknown,
        fields: unknown[],
        _clock: unknown,
        games: unknown[] = []
      ) => {
        warned.push({ fields, games })
      }
    )
    mock.method(
      umpires,
      'recheckUmpireAssignments',
      async (_db: unknown, gameId: string) => {
        rechecked.push(gameId)
      }
    )
    mock.method(
      umpires,
      'umpireRechecker',
      async (_db: unknown, gameIds: readonly string[]) => {
        rechecking.push([...gameIds])
        return async (gameId: string) => {
          rechecked.push(gameId)
        }
      }
    )
  })
  afterEach(() => {
    mock.restoreAll()
  })

  /** Each way, on its own memory: the outcome named, and its statements. */
  const bothWays = async (
    bodies: GameProposal[],
    setup: (m: Memory) => void = () => undefined,
    hold = false
  ): Promise<{ oneByOne: Way; together: Way }> => {
    const run = async (together: boolean): Promise<Way> => {
      const m = memory()
      setup(m)
      warned = []
      rechecked = []
      rechecking = []
      const answer = await inMemory(m, async trx =>
        together
          ? await proposeGames(trx, actor, bodies, clock, { hold })
          : await (async () => {
              const out = []
              for (const each of bodies)
                out.push(
                  await proposeGame(trx, actor, each, clock, undefined, {
                    hold
                  })
                )
              return out
            })()
      )
      const rows = named(m)
      // A published game by its proposal's key: its id is drawn afresh.
      const keyOf = (gameId: string): string => {
        const request = m.tables.group_requests.find(
          row =>
            (row.terms as { proposedGameId?: string }).proposedGameId === gameId
        )
        return String(
          m.tables.creation_idempotency.find(
            held => (held.response as { id: string }).id === request?.id
          )?.key
        )
      }
      return {
        rows,
        answer: JSON.stringify(
          Array.isArray(answer)
            ? answer.map(request => ({
                status: request.status,
                kind: request.kind
              }))
            : answer
        ),
        statements: m.statements,
        warned: [...warned],
        rechecked: rechecked.map(keyOf),
        rechecking: rechecking.map(ids => ids.map(keyOf))
      }
    }
    return { oneByOne: await run(false), together: await run(true) }
  }

  it('holds single and bulk scheduler proposals until send while ordinary proposals keep the usual deadline and notice', async () => {
    unapproved.add('tem_away2')
    for (const hold of [false, true]) {
      const both = await bothWays([body(1), body(2)], undefined, hold)
      expect(both.oneByOne.rows).deep.equals(both.together.rows)
      const {
        group_requests: requests,
        notification_events: events,
        games
      } = both.together.rows.tables
      const rows = requests.map(
        raw =>
          JSON.parse(raw) as {
            status: string
            held: boolean
            expires_at: string
          }
      )
      const pending = rows.find(r => r.status === 'pending')
      const accepted = rows.find(r => r.status === 'accepted')
      expect(pending).deep.includes({
        held: hold,
        expires_at: hold
          ? '9999-12-31T00:00:00.000Z'
          : new Date(+clock.now() + 7 * 86400000).toISOString()
      })
      expect(accepted?.held).equals(hold)
      expect(games).length(1)
      if (hold) expect(events).deep.equals([])
      else expect(events.length).greaterThan(0)
    }
  })
  it('writes, tells and answers what proposing each alone does, in far fewer statements', async () => {
    unapproved.add('tem_away2')
    const bodies = [1, 2, 3].map(n => body(n))
    bodies.push(body(4, { homeTeamId: 'tem_stub4' }))
    const both = await bothWays(bodies)
    expect(both.together.rows).deep.equals(both.oneByOne.rows)
    expect(both.together.answer).equals(both.oneByOne.answer)
    expect(both.together.answer).includes('"status":"pending"')
    expect(both.together.answer).includes('"status":"accepted"')
    expect(both.together.rows.tables.games).lengthOf(3)
    expect(both.together.statements).below(both.oneByOne.statements / 2)
    // One refresh of every field and game sent, pending ones included, so
    // a game one lands on was there first; not two for each.
    expect(both.together.warned).lengthOf(1)
    expect(both.together.warned[0].fields).deep.equals([
      'fld_a',
      null,
      'fld_a',
      'fld_a'
    ])
    expect(both.together.warned[0].games).lengthOf(4)
    expect(both.oneByOne.warned).lengthOf(4 + 3)
  })

  it('rechecks the umpires of each published game in order, from one read, as one at a time does', async () => {
    unapproved.add('tem_away2')
    const both = await bothWays([1, 2, 3].map(n => body(n)))
    expect(both.together.rows).deep.equals(both.oneByOne.rows)
    // Each published game once, in the order its proposal came.
    expect(both.oneByOne.rechecked).deep.equals([
      'schedule:spv_a:game1',
      'schedule:spv_a:game3'
    ])
    expect(both.together.rechecked).deep.equals(both.oneByOne.rechecked)
    // One rechecker for the published games, not one read for each.
    expect(both.together.rechecking).deep.equals([both.oneByOne.rechecked])
    expect(both.oneByOne.rechecking).deep.equals([])
  })

  it('replays a proposal sent before, and refuses one sent again with other details, alike', async () => {
    const before = (m: Memory): void => {
      m.tables.group_requests.push({
        id: 'inv_before',
        kind: 'game',
        status: 'accepted',
        terms: { kind: 'game', game: {} }
      })
      m.tables.creation_idempotency.push({
        user_id: actor.userId,
        key: 'schedule:spv_a:game1',
        body_hash: 'another body',
        response: { id: 'inv_before', gameProposalVersion: 2 }
      })
    }
    const refused = await bothWays([body(1), body(2)], before)
    expect(refused.together.answer).equals(refused.oneByOne.answer)
    expect(refused.together.answer).includes(
      'already submitted with different game details'
    )
    // The same body again answers the request it made.
    const first = memory()
    await inMemory(
      first,
      async trx => await proposeGames(trx, actor, [body(1)], clock)
    )
    const again = await bothWays([body(1), body(2)], m => {
      for (const [table, rows] of Object.entries(first.tables))
        m.tables[table] = rows.map(row => ({ ...row }))
    })
    expect(again.together.rows).deep.equals(again.oneByOne.rows)
    expect(again.together.answer).equals(again.oneByOne.answer)
  })

  it('refuses as one at a time refuses, before writing anything', async () => {
    refusal = 'Only an administrator may schedule for this group'
    const both = await bothWays([body(1), body(2)])
    expect(both.together.answer).equals(both.oneByOne.answer)
    expect(both.together.rows.tables.group_requests).deep.equals([])
  })

  it('proposes two bodies with one key one at a time, so the second answers the first', async () => {
    const m = memory()
    const answer = await inMemory(
      m,
      async trx => await proposeGames(trx, actor, [body(1), body(1)], clock)
    )
    expect(Array.isArray(answer)).equals(true)
    const [one, two] = answer as Array<{ id: string }>
    expect(two.id).equals(one.id)
    expect(m.tables.group_requests).lengthOf(1)
  })

  describe('a crossover of a run', () => {
    const KEY = body(1).idempotencyKey
    const FILED = { crossDivisionId: 'sea_b', countsInBoth: true }

    /** What the game's row says of where it is filed. */
    const filed = (m: Memory): Row => {
      expect(m.tables.games).lengthOf(1)
      const [game] = m.tables.games
      return {
        home: game.home_team_id,
        away: game.away_team_id,
        division: game.division_id,
        cross: game.cross_division_id,
        counts: game.counts_in_both
      }
    }

    it('is filed in its home team’s division, with the away team’s beside it, the same either way', async () => {
      const team = (n: number, side: string): string => `tem_${side}${n}`
      const snap = {
        engine: {
          fields: [],
          divisions: [
            { id: 'sea_a', participants: [team(1, 'home'), team(2, 'home')] },
            { id: 'sea_b', participants: [team(1, 'away')] },
            { id: 'sea_c', participants: [team(2, 'away')] }
          ]
        },
        run: {
          leagues: [],
          countInBoth: true,
          groups: [
            {
              divisionIds: ['sea_a', 'sea_b'],
              interleagueGames: 1,
              exhibition: true
            }
          ]
        }
      } as unknown as Snapshot
      const planned: PlannedGame[] = [1, 2].map(n => ({
        key: `game${n}`,
        divisionId: 'sea_a',
        homeTeamId: team(n, 'home'),
        awayTeamId: team(n, 'away'),
        startAt: body(n).game.startAt,
        endAt: body(n).game.endAt!,
        fieldId: 'fld_a',
        size: '50/70',
        exhibition: false
      }))
      const run = async (oneByOne: boolean): Promise<Memory> => {
        const m = memory()
        await inMemory(m, async trx => {
          await proposePlanned(
            trx,
            actor,
            'spv_a',
            snap,
            planned,
            clock,
            new Map(),
            { oneByOne }
          )
        })
        return m
      }
      const together = await run(false)
      expect(named(await run(true)).tables).deep.equals(named(together).tables)
      expect(
        together.tables.games.map(game => [
          game.away_team_id,
          game.division_id,
          game.cross_division_id,
          game.counts_in_both,
          game.exhibition
        ])
      ).deep.equals([
        ['tem_away1', 'sea_a', 'sea_b', true, true],
        // The other division is in no group of this one's.
        ['tem_away2', 'sea_a', null, false, false]
      ])
    })

    it('exchanges its divisions with its sides, and is an ordinary game once another team is in it', async () => {
      mock.method(access, 'roleScopes', async () => ({}))
      mock.method(access, 'canScore', () => false)
      mock.method(lineups, 'changedLineupsDigest', async () => 'swapped')
      const m = changing()
      await inMemory(
        m,
        async trx =>
          await proposeGame(trx, actor, body(1), clock, undefined, {
            crossovers: new Map([[KEY, FILED]])
          })
      )
      expect(filed(m)).deep.equals({
        home: 'tem_home1',
        away: 'tem_away1',
        division: 'sea_a',
        cross: 'sea_b',
        counts: true
      })
      // What the table fills in for a new game.
      Object.assign(m.tables.games[0], {
        currentPlay: null,
        pregame: null,
        guests: null,
        unrostered: null,
        play_generation: 0,
        home_score: 0,
        away_score: 0,
        cancellation_reason: null
      })
      const change = async (
        key: string,
        teams: Partial<GameProposal['game']>
      ): Promise<unknown> => {
        const row = m.tables.games[0] as unknown as Parameters<
          typeof materialGame
        >[0]
        const stands = materialGame(row)
        return await inMemory(
          m,
          async trx =>
            await proposeGame(
              trx,
              actor,
              {
                sender: { kind: 'team', id: stands.homeTeamId! },
                gameId: row.id,
                expected: gameVersion(stands),
                game: { ...stands, ...teams },
                idempotencyKey: key
              },
              clock
            )
        )
      }
      expect(
        await change('swap', {
          homeTeamId: 'tem_away1',
          awayTeamId: 'tem_home1'
        })
      ).deep.include({ status: 'accepted' })
      expect(filed(m)).deep.equals({
        home: 'tem_away1',
        away: 'tem_home1',
        division: 'sea_b',
        cross: 'sea_a',
        counts: true
      })
      // The division it was filed in is told, and the one it is filed in now.
      for (const divisionId of ['sea_a', 'sea_b'])
        expect(m.told.some(each => each.includes(divisionId))).equals(true)

      expect(await change('replace', { awayTeamId: 'tem_other' })).deep.include(
        { status: 'accepted' }
      )
      expect(filed(m)).deep.equals({
        home: 'tem_away1',
        away: 'tem_other',
        division: 'sea_b',
        cross: null,
        counts: false
      })
    })

    it('is still one when its waiting proposal is sent again', async () => {
      unapproved.add('tem_away1')
      const m = changing()
      const first = await inMemory(
        m,
        async trx =>
          await proposeGame(trx, actor, body(1), clock, undefined, {
            crossovers: new Map([[KEY, FILED]])
          })
      )
      expect(first).deep.include({ status: 'pending' })
      const again = await inMemory(
        m,
        async trx =>
          await resendGameRequest(
            trx,
            actor,
            (first as { id: string }).id,
            'again',
            clock
          )
      )
      expect(again).deep.include({
        status: 'pending',
        supersedes_id: (first as { id: string }).id
      })
      expect((again as { terms: unknown }).terms).deep.include(FILED)
      expect(m.tables.games).deep.equals([])
    })
  })

  it('proposes games with an open side as one at a time does, asking only the named teams', async () => {
    const bodies = [
      body(5, { awayTeamId: null }),
      body(6, { homeTeamId: null, awayTeamId: null })
    ]
    const both = await bothWays(bodies)
    expect(both.together.rows).deep.equals(both.oneByOne.rows)
    expect(both.together.answer).equals(both.oneByOne.answer)
    const games = both.together.rows.tables.games.map(
      row => JSON.parse(row) as Record<string, unknown>
    )
    expect(games.map(row => [row.home_team_id, row.away_team_id])).deep.members(
      [
        [null, null],
        ['tem_home5', null]
      ]
    )
    // One side asked of the one-side game, none of the both-open one.
    const sides = both.together.rows.tables.group_request_sides.map(
      row => JSON.parse(row) as Record<string, unknown>
    )
    expect(sides.map(side => side.scope_id)).deep.equals(['tem_home5'])
    // Its named team is told; nobody is told of an open side.
    expect(both.together.rows.told.join(' ')).not.includes('null')
  })

  it('answers nothing for no games', async () => {
    const nothing: object = {}
    expect(
      await proposeGames(nothing as Kysely<Database>, actor, [], clock)
    ).deep.equals([])
  })

  it('records a preview’s games and counts them for its teams the same either way', async () => {
    unapproved.add('tem_away2')
    const snap = {
      engine: {
        fields: [
          { id: 'fld_a', availability: { timezone: 'America/New_York' } }
        ]
      }
    } as unknown as Snapshot
    const planned: PlannedGame[] = [1, 2, 3].map(n => {
      const each = body(n)
      return {
        key: `game${n}`,
        divisionId: 'sea_a',
        homeTeamId: each.game.homeTeamId!,
        awayTeamId: each.game.awayTeamId!,
        startAt: each.game.startAt,
        endAt: each.game.endAt!,
        fieldId: n === 2 ? 'fld_b' : 'fld_a',
        size: '50/70',
        exhibition: n === 3
      }
    })
    const run = async (
      oneByOne: boolean
    ): Promise<{ rows: ReturnType<typeof named>; tallies: string }> => {
      const m = memory()
      m.tables.schedule_preview_games.push({
        preview_id: 'spv_a',
        game_key: 'game3'
      })
      const tallies: cancel.Tallies = new Map()
      await inMemory(m, async trx => {
        await proposePlanned(
          trx,
          actor,
          'spv_a',
          snap,
          planned,
          clock,
          tallies,
          { oneByOne }
        )
      })
      return {
        rows: named(m),
        tallies: JSON.stringify(
          [...tallies].map(([id, t]) => [
            id,
            { ...t, divisionIds: [...t.divisionIds] }
          ])
        )
      }
    }
    const oneByOne = await run(true)
    const together = await run(false)
    expect(together).deep.equals(oneByOne)
    expect(together.rows.tables.schedule_preview_games).lengthOf(3)
    expect(together.tallies).includes('"awaiting":1')
    // Nothing to propose, nothing read.
    const m = memory()
    await inMemory(m, async trx => {
      await proposePlanned(trx, actor, 'spv_a', snap, [], clock, new Map())
    })
    expect(m.statements).equals(0)
  })
})

describe('cancelling and telling a publication’s teams', () => {
  afterEach(() => {
    mock.restoreAll()
  })

  it('tells cancelled games’ active screens and defers team schedule notices', async () => {
    const told: string[] = []
    const notes: string[] = []
    mock.method(fieldWarnings, 'refreshFieldWarnings', async () => undefined)
    const tallies: cancel.Tallies = new Map()
    const statements: string[] = []
    await withQueryReplies(
      query => {
        statements.push(query.sql.split(' ').slice(0, 3).join(' '))
        if (query.sql.startsWith('update "games"'))
          return [
            {
              id: 'gam_1',
              field_id: 'fld_a',
              home_team_id: 'tem_a',
              away_team_id: 'tem_b',
              division_id: 'sea_a',
              cross_division_id: 'sea_b',
              counts_in_both: true
            },
            {
              id: 'gam_2',
              field_id: null,
              home_team_id: 'tem_b',
              away_team_id: 'tem_nobody',
              division_id: null
            }
          ]
        if (query.sql.startsWith('select pg_notify'))
          (query.parameters[0] === 'game_changes' ? told : notes).push(
            ...(query.parameters[1] as string[])
          )
        return []
      },
      async db => {
        await atomic(db, async trx => {
          expect(
            await cancel.cancelAsRescheduled(
              trx,
              ['gam_1', 'gam_2'],
              clock,
              actor.userId,
              tallies
            )
          ).deep.equals(['gam_1', 'gam_2'])
        })
      }
    )
    expect(told).deep.equals([
      JSON.stringify({ game: 'gam_1', kind: 'game' }),
      JSON.stringify({ game: 'gam_2', kind: 'game' })
    ])
    expect(notes.map(each => JSON.parse(each))).deep.equals([
      { gameId: 'gam_1' },
      { teamId: 'tem_a' },
      { teamId: 'tem_b' },
      { divisionId: 'sea_a', ofGames: true },
      { divisionId: 'sea_b', ofGames: true },
      { gameId: 'gam_2' },
      { teamId: 'tem_nobody' }
    ])
    expect(
      statements.filter(each =>
        each.startsWith('insert into "notification_events"')
      )
    ).lengthOf(0)
    expect(tallies.get('tem_b')?.removed).equals(2)
  })
})

describe('a division’s game consent', () => {
  afterEach(() => {
    mock.restoreAll()
  })

  it('reads a division’s active teams once inside withRolesRead, for every pair', async () => {
    mock.method(rights, 'canAdminister', async () => true)
    let reads = 0
    await withQueryReplies(
      query => {
        expect(query.sql).includes('from "division_teams"')
        reads++
        return [
          { team_id: 'tem_a' },
          { team_id: 'tem_b' },
          { team_id: 'tem_c' }
        ]
      },
      async db => {
        const game = (home: string, away: string): GameProposal['game'] => ({
          ...body(1).game,
          homeTeamId: home,
          awayTeamId: away
        })
        await withRolesRead(db, async () => {
          expect(
            await divisionGameConsent(db, actor, game('tem_a', 'tem_b'))
          ).equals(true)
          expect(
            await divisionGameConsent(db, actor, game('tem_a', 'tem_c'))
          ).equals(true)
          expect(
            await divisionGameConsent(db, actor, game('tem_a', 'tem_left'))
          ).equals(false)
        })
        expect(reads).equals(1)
        expect(
          await divisionGameConsent(db, actor, game('tem_a', 'tem_a'))
        ).equals(false)
        // An open side needs no consent; each named side must be a member.
        const open = (
          home: string | null,
          away: string | null
        ): GameProposal['game'] => ({
          ...body(1).game,
          homeTeamId: home,
          awayTeamId: away
        })
        expect(
          await divisionGameConsent(db, actor, open('tem_a', null))
        ).equals(true)
        expect(await divisionGameConsent(db, actor, open(null, null))).equals(
          true
        )
        expect(
          await divisionGameConsent(db, actor, open(null, 'tem_left'))
        ).equals(false)
        expect(
          await divisionGameConsent(db, actor, {
            ...game('tem_a', 'tem_b'),
            divisionId: null
          })
        ).equals(false)
      }
    )
  })
})

describe('a side of a crossover', () => {
  afterEach(() => {
    mock.restoreAll()
  })

  it('needs no consent when it is open, and holds the named side to its own division', async () => {
    mock.method(rights, 'canAdminister', async () => true)
    await withQueryReplies(
      query => [
        { team_id: query.parameters[0] === 'sea_a' ? 'tem_home1' : 'tem_away1' }
      ],
      async db => {
        for (const [home, away, consents] of [
          ['tem_home1', null, true],
          [null, 'tem_away1', true],
          [null, null, true],
          ['tem_left', null, false],
          [null, 'tem_left', false]
        ] as const)
          expect(
            await divisionGameConsent(db, actor, {
              divisionId: 'sea_a',
              crossDivisionId: 'sea_b',
              homeTeamId: home,
              awayTeamId: away
            }),
            `${home} ${away}`
          ).equals(consents)
      }
    )
  })

  it('is approved by an administrator of both divisions, and by nobody who has only one', async () => {
    mock.method(rights, 'currentActor', async () => actor)
    mock.method(rights, 'canScheduleFor', async () => false)
    let administers = new Set(['sea_a', 'sea_b'])
    mock.method(
      rights,
      'canAdminister',
      async (_db: unknown, _actor: unknown, ref: { id: string }) =>
        administers.has(ref.id)
    )
    const terms = {
      kind: 'game',
      game: body(1).game,
      gameId: null,
      crossDivisionId: 'sea_b',
      countsInBoth: true
    }
    await withQueryReplies(
      query => {
        expect(query.sql).includes('from "division_teams"')
        return [
          {
            team_id: query.parameters[0] === 'sea_a' ? 'tem_home1' : 'tem_away1'
          }
        ]
      },
      async db => {
        const approves = async (): Promise<boolean> =>
          await requests.approvesSide(
            db,
            actor,
            { kind: 'team', id: 'tem_away1' },
            { kind: 'game', terms } as unknown as Parameters<
              typeof requests.approvesSide
            >[3]
          )
        for (const status of ['scheduled', 'cancelled'] as const) {
          terms.game = { ...terms.game, status }
          administers = new Set(['sea_a', 'sea_b'])
          expect(await approves(), status).equals(true)
          for (const only of ['sea_a', 'sea_b']) {
            administers = new Set([only])
            expect(await approves(), `${status} ${only}`).equals(false)
          }
        }
      }
    )
  })
})

describe('the names a game request freezes', () => {
  afterEach(() => {
    mock.restoreAll()
  })

  it('freezes its division’s zone for a game sent without one, read once inside withRolesRead', async () => {
    const reads: string[] = []
    await withQueryReplies(
      query => {
        reads.push(query.sql)
        if (query.sql.startsWith('select "timezone" from "divisions"'))
          return [{ timezone: 'America/Chicago' }]
        if (query.sql.startsWith('select "name" from'))
          return [{ name: `Name of ${String(query.parameters[0])}` }]
        throw new Error(query.sql)
      },
      async db => {
        const game = { ...body(1).game, timezone: undefined }
        const request = {
          kind: 'game',
          terms: { kind: 'game', game, gameId: null, previous: null }
        } as unknown as Parameters<typeof frozenNamesOf>[1]
        await withRolesRead(db, async () => {
          const frozen = await frozenNamesOf(db, request)
          expect(frozen.zones).deep.equals({ sea_a: 'America/Chicago' })
          await frozenNamesOf(db, request)
        })
        expect(reads.filter(sql => sql.includes('"timezone"'))).lengthOf(1)
        // A division gone reads as UTC.
        await withQueryReplies(
          () => [],
          async gone => {
            expect((await frozenNamesOf(gone, request)).zones).deep.equals({
              sea_a: 'UTC'
            })
          }
        )
      }
    )
  })
})
