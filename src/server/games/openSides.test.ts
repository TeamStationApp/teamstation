import { expect } from 'chai'
import type { Kysely } from 'kysely'
import { describe, it } from 'mocha'

import { type Role, ROLES } from '../../common/roles'
import { withQueryReplies } from '../../test/queryReplies'
import { canCoach, type RoleScopes } from '../access'
import { atomic } from '../db/atomic'
import type { Database } from '../db/database'
import {
  mayScoreOpenSide,
  NAMED_GAMES_KEPT,
  namedSideMay,
  seenOpen,
  settlePlaceholders
} from './openSides'

/** Roles holding nothing, but `held` on the teams and divisions named. */
const holding = (
  held: Partial<Record<Role, { teamIds?: string[]; divisionIds?: string[] }>>,
  isAdmin = false
): RoleScopes => {
  const roles: Partial<RoleScopes> = { isAdmin }
  for (const role of ROLES)
    roles[role] = {
      leagueIds: new Set<string>(),
      divisionIds: new Set(held[role]?.divisionIds ?? []),
      teamIds: new Set(held[role]?.teamIds ?? [])
    }
  return roles as RoleScopes
}

describe('who may start scoring a game with an open side', () => {
  const awayOpen = {
    home_team_id: 'tem_ravens',
    away_team_id: null,
    division_id: 'ssn_valley'
  }
  const bothOpen = {
    home_team_id: null,
    away_team_id: null,
    division_id: 'ssn_valley'
  }

  it('lets a scorekeeper of a named side', () => {
    const scorer = holding({ scorekeeper: { teamIds: ['tem_ravens'] } })
    expect(mayScoreOpenSide(scorer, awayOpen)).equals(true)
    expect(mayScoreOpenSide(scorer, bothOpen)).equals(false)
  })

  it('lets a scorekeeper of the game’s division, whatever its sides', () => {
    const division = holding({ scorekeeper: { divisionIds: ['ssn_valley'] } })
    expect(mayScoreOpenSide(division, awayOpen)).equals(true)
    expect(mayScoreOpenSide(division, bothOpen)).equals(true)
    expect(
      mayScoreOpenSide(division, { ...awayOpen, division_id: 'ssn_other' })
    ).equals(false)
    expect(
      mayScoreOpenSide(division, { ...awayOpen, division_id: null })
    ).equals(false)
  })

  it('lets a site administrator', () => {
    expect(mayScoreOpenSide(holding({}, true), bothOpen)).equals(true)
  })

  it('refuses a stranger, and a coach who does not score', () => {
    expect(mayScoreOpenSide(holding({}), awayOpen)).equals(false)
    expect(
      mayScoreOpenSide(
        holding({ coach: { teamIds: ['tem_ravens'] } }),
        awayOpen
      )
    ).equals(false)
  })
})

describe('who else a write to a named side lets fill the game', () => {
  const coach = holding({ coach: { teamIds: ['tem_ravens'] } })
  const awayOpen = {
    home_team_id: 'tem_ravens',
    away_team_id: null,
    division_id: null
  }

  it('lets whoever may make it on that side’s named team', () => {
    expect(namedSideMay('home', canCoach)(coach, awayOpen)).equals(true)
    expect(namedSideMay('home', canCoach)(holding({}), awayOpen)).equals(false)
  })

  it('lets nobody more by a write to the open side', () => {
    expect(namedSideMay('away', canCoach)(coach, awayOpen)).equals(false)
    expect(
      namedSideMay('away', () => true)(coach, {
        ...awayOpen,
        home_team_id: null
      })
    ).equals(false)
  })
})

describe('whether a game read without a lock has an open side', () => {
  /** A database whose one game has these sides, counting its reads. */
  const games = (
    rows: Record<
      string,
      { home_team_id: string | null; away_team_id: string | null }
    >
  ): { db: Kysely<Database>; reads: string[] } => {
    const reads: string[] = []
    const db = {
      selectFrom: () => ({
        select: () => ({
          where: (_column: string, _op: string, id: string) => ({
            executeTakeFirst: async () => {
              reads.push(id)
              return rows[id]
            }
          })
        })
      })
    } as unknown as Kysely<Database>
    return { db, reads }
  }

  it('reads a named game once, and never again', async () => {
    const id = `gam_named_${Math.random()}`
    const { db, reads } = games({
      [id]: { home_team_id: 'tem_a', away_team_id: 'tem_b' }
    })
    expect(await seenOpen(db, id)).equals(false)
    expect(await seenOpen(db, id)).equals(false)
    expect(reads).deep.equals([id])
  })

  it('reads an open game, and one not found, every time', async () => {
    const open = `gam_open_${Math.random()}`
    const gone = `gam_gone_${Math.random()}`
    const { db, reads } = games({
      [open]: { home_team_id: 'tem_a', away_team_id: null }
    })
    expect(await seenOpen(db, open)).equals(true)
    expect(await seenOpen(db, open)).equals(true)
    expect(await seenOpen(db, gone)).equals(false)
    expect(await seenOpen(db, gone)).equals(false)
    expect(reads).deep.equals([open, open, gone, gone])
  })

  it('lets the oldest named game go once it holds its most', async () => {
    const prefix = `gam_many_${Math.random()}_`
    const named = { home_team_id: 'tem_a', away_team_id: 'tem_b' }
    const rows: Record<string, typeof named> = {}
    for (let i = 0; i <= NAMED_GAMES_KEPT; i++) rows[`${prefix}${i}`] = named
    const { db, reads } = games(rows)
    for (let i = 0; i <= NAMED_GAMES_KEPT; i++)
      await seenOpen(db, `${prefix}${i}`)
    expect(reads).length(NAMED_GAMES_KEPT + 1)
    // The first was let go for the last, and is read again.
    await seenOpen(db, `${prefix}${NAMED_GAMES_KEPT}`)
    expect(reads).length(NAMED_GAMES_KEPT + 1)
    await seenOpen(db, `${prefix}0`)
    expect(reads).length(NAMED_GAMES_KEPT + 2)
  })
})

describe('settling the placeholders of games let go', () => {
  interface Moved {
    team_id: string
    own_id: string
    playing: string[]
  }
  /**
   * The statements, and what is told, as `moved` placeholders answer the
   * first, and `closed` requests of their own games the closing of those.
   */
  const settle = async (
    teamIds: Array<string | null>,
    moved: Moved[] = [],
    closed: object[] = []
  ): Promise<{
    rules: unknown[][]
    told: string[]
    renamed: unknown[][]
    closing: unknown[][]
    statements: number
  }> => {
    const rules: unknown[][] = []
    const told: string[] = []
    const renamed: unknown[][] = []
    const closing: unknown[][] = []
    let statements = 0
    await withQueryReplies(
      query => {
        if (!/^(begin|commit)/.test(query.sql)) statements++
        if (query.sql.includes('with freed as')) {
          rules.push([...query.parameters])
          return rules.length === 1 ? moved : []
        }
        if (query.sql.startsWith('update "group_requests"')) {
          closing.push([...query.parameters])
          return closed
        }
        if (query.sql.includes("'playEdits'"))
          renamed.push([...query.parameters])
        else if (query.parameters[0] === 'game_changes')
          told.push(...(query.parameters[1] as string[]))
        return []
      },
      async db => {
        await atomic(db, async trx => {
          await settlePlaceholders(trx, teamIds)
        })
      }
    )
    return { rules, told, renamed, closing, statements }
  }

  it('asks nothing for a game with both sides open', async () => {
    expect((await settle([null, null])).statements).equals(0)
  })

  it('settles any number of teams in one statement, each named once', async () => {
    const teams = Array.from({ length: 40 }, (_, at) => `tem_${at}`)
    const { rules, told, statements } = await settle([...teams, null, ...teams])
    expect(statements).equals(1)
    expect(rules).length(1)
    expect(rules[0]).deep.include(teams)
    expect(told).deep.equals([])
  })

  const moved = [
    { team_id: 'tem_a', own_id: 'gam_1', playing: ['gam_1', 'gam_3'] },
    { team_id: 'tem_b', own_id: 'gam_2', playing: ['gam_3'] }
  ]

  it('tells the game each moved placeholder was made for and those it plays, each once', async () => {
    const { told, renamed } = await settle(['tem_a', 'tem_b'], moved)
    expect(told.map(each => JSON.parse(each))).deep.equals([
      { game: 'gam_1', kind: 'game' },
      { game: 'gam_2', kind: 'game' },
      { game: 'gam_3', kind: 'game' }
    ])
    expect(renamed).length(1)
    expect(renamed[0]).deep.include(['tem_a', 'tem_b'])
  })

  it('closes the waiting changes of those games, and settles the teams they named', async () => {
    const { closing, rules } = await settle(['tem_a', 'tem_b'], moved, [
      {
        kind: 'game',
        terms: {
          game: {
            homeTeamId: 'tem_c',
            awayTeamId: null,
            divisionId: null,
            fieldId: null
          }
        }
      }
    ])
    expect(closing).length(1)
    expect(closing[0]).deep.include(['gam_1', 'gam_2'])
    expect(rules).length(2)
    expect(rules[1]).deep.include(['tem_c'])
  })
})
