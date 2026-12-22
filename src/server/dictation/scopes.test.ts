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

// Neither Tess nor a practice game reads the database; one that tried would
// throw here.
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

  describe('a practice game', function () {
    const person: Actor = {
      userId: userIdOfGumbo(1),
      isAdmin: false,
      scopes: [],
      sessionId: 's1'
    }
    const refusal = async (
      name: string,
      actor: Actor,
      target: Record<string, unknown>
    ): Promise<unknown> => {
      try {
        await SCOPES.get(name)!.authorise(db, actor, target)
      } catch (error) {
        return error
      }
      return undefined
    }

    for (const name of ['scoring', 'roster']) {
      it(`admits any signed-in person to ${name}, reading nothing`, async function () {
        for (const target of [
          { practice: true },
          { practice: true, side: 'away' },
          { practice: true, side: 'home' }
        ])
          expect(await refusal(name, person, target)).equals(undefined)
      })

      it(`refuses ${name} to a machine token and to Tess`, async function () {
        const machines: Actor[] = [
          { ...person, scopes: ['read'], apiTokenId: 'tok_1' },
          { ...person, viaTess: true }
        ]
        for (const actor of machines) {
          const error = await refusal(name, actor, { practice: true })
          expect((error as HttpError).status).equals(403)
          expect((error as HttpError).message).equals(
            'Sign in to practice scoring'
          )
        }
      })

      it(`refuses ${name} a practice target it cannot read, or one that names a game`, async function () {
        for (const target of [
          { practice: false },
          { practice: 'yes' },
          { practice: true, side: 'left' },
          { practice: true, gameId: 'gam_1' },
          { practice: false, gameId: 'gam_1' }
        ])
          expect(await refusal(name, person, target)).instanceOf(TypeError)
      })

      it(`still asks the database about a real game for ${name}`, async function () {
        const error = await refusal(name, person, { gameId: 'gam_1' })
        expect((error as Error).message).equals('the database was read')
      })
    }
  })
})
