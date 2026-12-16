import { expect } from 'chai'
import {
  type CompiledQuery,
  type DatabaseConnection,
  type Driver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type QueryResult
} from 'kysely'
import { describe, it } from 'mocha'

import type { HttpError } from '../../common/errors'
import {
  BASEBALL_GAME_RULES,
  type GameRulesForGame,
  rulesForGame
} from '../../common/gameRules/forGame'
import { type PresetId, PRESETS } from '../../common/gameRules/presets'
import { toolSchema } from '../../common/scoring/actions'
import { rosterToolSchema } from '../../common/scoring/rosterCommands'
import { userIdOfGumbo } from '../../common/userId'
import type { Actor } from '../auth/sessions'
import type { Database } from '../db/database'
import {
  dictationScopes,
  gameRosterTools,
  gameScoringTools,
  SCOPES,
  scoringTools
} from './scopes'

/** One preset's rules on both sides. */
function rulesOf(preset: PresetId): GameRulesForGame {
  return rulesForGame({
    homeRules: { presetId: preset, rules: PRESETS[preset].rules },
    awayRules: { presetId: preset, rules: PRESETS[preset].rules }
  })
}

/** Every statement `oneGame` was sent. */
const reads: string[] = []

/**
 * A database holding one game, locked to `rules`, so its rules are one read
 * of its row. Every other read finds nothing: the person asking is no open
 * row, so sees no game.
 */
function oneGame(rules: GameRulesForGame): Kysely<Database> {
  const rowsFor = (sql: string): unknown[] => {
    reads.push(sql)
    if (sql.includes('from "games"'))
      return [
        {
          id: 'g1',
          home_team_id: 't-home',
          away_team_id: 't-away',
          division_id: null,
          locked_rules: rules,
          locked_at: new Date('2026-12-01T00:00:00Z')
        }
      ]
    return []
  }
  const connection: DatabaseConnection = {
    executeQuery: async <R>(query: CompiledQuery): Promise<QueryResult<R>> =>
      await Promise.resolve({ rows: rowsFor(query.sql) as R[] }),
    streamQuery: () => {
      throw new Error('not streamed')
    }
  }
  const driver: Driver = {
    init: async () => {},
    acquireConnection: async () => await Promise.resolve(connection),
    beginTransaction: async () => {},
    commitTransaction: async () => {},
    rollbackTransaction: async () => {},
    releaseConnection: async () => {},
    destroy: async () => {}
  }
  return new Kysely<Database>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => driver,
      createIntrospector: db => new PostgresIntrospector(db),
      createQueryCompiler: () => new PostgresQueryCompiler()
    }
  })
}

const person: Actor = {
  userId: userIdOfGumbo(7),
  isAdmin: false,
  scopes: [],
  sessionId: 's1'
}

// The Tess scope never reads the database; one that tried would throw here.
const db = new Proxy(
  {},
  {
    get: () => {
      throw new Error('the database was read')
    }
  }
) as Kysely<Database>

describe('dictation scopes', function () {
  it('registers scoring, the roster sheet and Tess', function () {
    expect([...SCOPES.keys()]).deep.equals(['scoring', 'roster', 'tess'])
  })

  it('lets a person signed in themselves talk to Tess, about nothing in particular', async function () {
    const tess = dictationScopes({ tess: true }).get('tess')!
    expect(tess.tools).deep.equals([])
    expect(tess.rosterTools).equals(undefined)
    expect(tess.transcriptOnly).equals(true)
    // Resolving is the admission; the route refuses on a throw.
    for (const actor of [
      { userId: userIdOfGumbo(1), isAdmin: false, scopes: [] },
      { userId: userIdOfGumbo(2), isAdmin: true, scopes: [], sessionId: 's1' }
    ])
      await tess.authorise(db, actor, {})
  })

  it('refuses Tess to a machine token, to Tess herself, and on a server without her, as /me/tess does', async function () {
    const refusal = async (tess: boolean, actor: Actor): Promise<HttpError> => {
      try {
        await dictationScopes({ tess }).get('tess')!.authorise(db, actor, {})
      } catch (error) {
        return error as HttpError
      }
      return expect.fail('Tess was admitted')
    }
    const token = await refusal(true, {
      userId: userIdOfGumbo(1),
      isAdmin: false,
      scopes: ['read'],
      apiTokenId: 'tok_1'
    })
    expect(token.status).equals(403)
    expect(token.message).equals('Sign in to talk to Tess')
    // The person's own session, but sent by Tess's tools.
    const own = await refusal(true, {
      userId: userIdOfGumbo(1),
      isAdmin: false,
      scopes: [],
      sessionId: 's1',
      viaTess: true
    })
    expect(own.status).equals(403)
    // The person's own API key: the person, but not here themselves.
    const key = await refusal(true, {
      userId: userIdOfGumbo(1),
      isAdmin: false,
      scopes: [],
      apiKey: { id: 'uak_1', permissions: new Set(['gameEvents:write']) }
    })
    expect(key.status).equals(403)
    const off = await refusal(false, {
      userId: userIdOfGumbo(1),
      isAdmin: false,
      scopes: []
    })
    expect(off.status).equals(503)
    // The scopes a server without Tess offers.
    expect(SCOPES.get('tess')).not.equals(undefined)
    expect(
      (
        await refusal(false, {
          userId: userIdOfGumbo(2),
          isAdmin: true,
          scopes: []
        })
      ).status
    ).equals(503)
  })

  it('leaves scoring and the roster sheet asking the LLM, with their tools', function () {
    const scoring = SCOPES.get('scoring')!
    expect(scoring.transcriptOnly).equals(undefined)
    expect(scoring.tools).deep.equals(
      toolSchema(BASEBALL_GAME_RULES).filter(tool => tool.name !== 'lineup')
    )
    expect(scoring.rosterTools).deep.equals(
      rosterToolSchema(BASEBALL_GAME_RULES)
    )
    const roster = SCOPES.get('roster')!
    expect(roster.transcriptOnly).equals(undefined)
    expect(roster.tools).deep.equals([])
    expect(roster.rosterTools).deep.equals(
      rosterToolSchema(BASEBALL_GAME_RULES)
    )
  })

  it("answers a scoring start with its game's own tools, built from the game's rules", async function () {
    const iPride = rulesOf('ipride.C')
    const granted = await gameScoringTools(oneGame(iPride), 'g1')
    expect(granted).deep.equals(scoringTools(iPride))
    const tools = granted.tools!
    expect(tools).deep.equals(
      toolSchema(iPride).filter(tool => tool.name !== 'lineup')
    )
    expect(tools).not.deep.equals(SCOPES.get('scoring')!.tools)
    // No stealing under iPride: the runner's play tool is not offered.
    expect(tools.map(tool => tool.name)).not.includes('baseRunning')
    expect(tools.map(tool => tool.name)).not.includes('lineup')
    expect(granted.rosterTools).deep.equals(rosterToolSchema(iPride))
    expect(granted.rules).deep.equals(iPride)
    // A Baseball game's are the scope's own.
    const baseball = await gameScoringTools(oneGame(BASEBALL_GAME_RULES), 'g1')
    expect(baseball.tools).deep.equals(SCOPES.get('scoring')!.tools)
    expect(baseball.rosterTools).deep.equals(SCOPES.get('scoring')!.rosterTools)
  })

  it("answers the roster sheet with the game's roster tools: SF in a ten-fielder game", async function () {
    const iPride = rulesOf('ipride.C')
    expect(iPride.rules.fielders).equals(10)
    const granted = await gameRosterTools(oneGame(iPride), 'g1')
    expect(granted).deep.equals({
      rosterTools: rosterToolSchema(iPride),
      rules: iPride
    })
    const positions = (tools: readonly unknown[] | undefined): string =>
      JSON.stringify(
        tools?.find(tool => (tool as { name: string }).name === 'setPositions')
      )
    expect(positions(granted.rosterTools)).contains('"SF"')
    expect(positions(SCOPES.get('roster')!.rosterTools)).not.contains('"SF"')
  })

  for (const name of ['scoring', 'roster'])
    it(`refuses a ${name} start about a game the person cannot see (404), before reading its rules`, async function () {
      reads.length = 0
      try {
        await SCOPES.get(name)!.authorise(
          oneGame(rulesOf('ipride.C')),
          person,
          { gameId: 'g1' }
        )
      } catch (error) {
        expect((error as HttpError).status).equals(404)
        expect(reads.length).greaterThan(0)
        expect(reads.filter(sql => sql.includes('locked_rules'))).deep.equals(
          []
        )
        return
      }
      expect.fail('the game was dictated for')
    })
})
