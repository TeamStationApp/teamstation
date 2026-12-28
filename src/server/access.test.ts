import { expect } from 'chai'
import { describe, it } from 'mocha'

import { withQueryReplies } from '../test/queryReplies'
import {
  type AdminScopes,
  asMember,
  canManageTeam,
  canSeeGame,
  canSeeTeam,
  gameScope,
  visibleGamesWhere,
  type VisibleScopes
} from './access'

const scopes = (
  teamIds: string[],
  divisionIds: string[],
  isAdmin = false,
  gameIds: string[] = []
): VisibleScopes => ({
  teamIds: new Set(teamIds),
  divisionIds: new Set(divisionIds),
  gameIds: new Set(gameIds),
  isAdmin
})

describe('access', function () {
  const game = {
    gameId: 'gam_one',
    homeTeamId: 'tem_home',
    awayTeamId: 'tem_away',
    divisionId: 'sea_spring'
  }

  it("shows a team's own people that team's games", function () {
    expect(canSeeGame(scopes(['tem_home'], []), game)).equals(true)
    expect(canSeeGame(scopes(['tem_away'], []), game)).equals(true)
  })

  it('hides a game from someone in neither team', function () {
    expect(canSeeGame(scopes(['tem_other'], []), game)).equals(false)
  })

  it('shows a game when its division has been opened up', function () {
    expect(canSeeGame(scopes(['tem_other'], ['sea_spring']), game)).equals(true)
  })

  it('does not let an opened division cover a game outside it', function () {
    const other = { ...game, divisionId: 'sea_fall' }
    expect(canSeeGame(scopes(['tem_other'], ['sea_spring']), other)).equals(
      false
    )
  })

  it('never lets a divisionless game be opened up by a division', function () {
    const friendly = { ...game, divisionId: null }
    expect(canSeeGame(scopes(['tem_other'], ['sea_spring']), friendly)).equals(
      false
    )
  })

  it('shows a crossover to the away team’s division where it counts in both', async function () {
    const row = {
      id: 'gam_cross',
      home_team_id: 'tem_home',
      away_team_id: 'tem_away',
      division_id: 'sea_west',
      cross_division_id: 'sea_east',
      counts_in_both: true
    }
    const east = scopes([], ['sea_east'])
    expect(canSeeGame(east, gameScope(row))).equals(true)
    expect(canSeeGame(scopes([], ['sea_west']), gameScope(row))).equals(true)
    expect(canSeeGame(scopes([], ['sea_fall']), gameScope(row))).equals(false)
    const once = gameScope({ ...row, counts_in_both: false })
    expect(canSeeGame(east, once)).equals(false)
    expect(canSeeGame(scopes([], ['sea_west']), once)).equals(true)
    // A list's condition says the same.
    await withQueryReplies(
      ({ sql, parameters }) => {
        expect(sql).includes(
          '("games"."division_id" in ($1) or ("games"."cross_division_id" in ($2) and "games"."counts_in_both" = $3))'
        )
        expect(parameters).deep.equals(['sea_east', 'sea_east', true])
        return []
      },
      async db => {
        await db
          .selectFrom('games')
          .select('games.id')
          .where(visibleGamesWhere(east)!)
          .execute()
      }
    )
  })

  it('lets somebody into one game, and nothing else of its teams', async function () {
    const granted = scopes([], [], false, ['gam_one'])
    expect(canSeeGame(granted, game)).equals(true)
    expect(canSeeGame(granted, { ...game, gameId: 'gam_two' })).equals(false)
    expect(canSeeTeam(granted, 'tem_home')).equals(false)
    expect(canSeeTeam(granted, 'tem_away')).equals(false)
    // A list's condition says the same, in one parameter however many.
    const two = scopes(['tem_other'], [], false, ['gam_one', 'gam_three'])
    for (const [seen, where, sent] of [
      [granted, '"games"."id" = any($1::text[])', [['gam_one']]],
      [
        two,
        '("games"."home_team_id" in ($1) or "games"."away_team_id" in ($2) or "games"."id" = any($3::text[]))',
        ['tem_other', 'tem_other', ['gam_one', 'gam_three']]
      ]
    ] as const)
      await withQueryReplies(
        ({ sql, parameters }) => {
          expect(sql).includes(`where ${where}`)
          expect(parameters).deep.equals(sent)
          return []
        },
        async db => {
          await db
            .selectFrom('games')
            .select('games.id')
            .where(visibleGamesWhere(seen)!)
            .execute()
        }
      )
  })

  it('takes the single games away where only membership counts', async function () {
    const both = scopes(['tem_away'], ['sea_fall'], false, ['gam_two'])
    const member = asMember(both)
    expect(member.gameIds.size).equals(0)
    expect([...member.teamIds]).deep.equals(['tem_away'])
    expect([...member.divisionIds]).deep.equals(['sea_fall'])
    const two = { ...game, gameId: 'gam_two', awayTeamId: 'tem_third' }
    expect(canSeeGame(both, two)).equals(true)
    expect(canSeeGame(member, two)).equals(false)
    expect(canSeeGame(member, game)).equals(true)
    // The scopes handed over are left as they were.
    expect([...both.gameIds]).deep.equals(['gam_two'])
    const none = scopes(['tem_home'], [])
    expect(asMember(none)).equals(none)
    // Nobody with a single game alone is left with a list that matches all.
    await withQueryReplies(
      ({ sql }) => {
        expect(sql).not.includes('gam_')
        expect(sql).match(/where (1 = 0|false)/)
        return []
      },
      async db => {
        await db
          .selectFrom('games')
          .select('games.id')
          .where(
            visibleGamesWhere(asMember(scopes([], [], false, ['gam_one'])))!
          )
          .execute()
      }
    )
  })

  it('shows a site administrator everything', function () {
    expect(canSeeGame(scopes([], [], true), game)).equals(true)
    expect(canSeeTeam(scopes([], [], true), 'tem_any')).equals(true)
  })

  it('keeps team visibility to actual members', function () {
    expect(canSeeTeam(scopes(['tem_home'], ['sea_spring']), 'tem_home')).equals(
      true
    )
    // Being able to watch a division's games does not make you a team member.
    expect(canSeeTeam(scopes([], ['sea_spring']), 'tem_home')).equals(false)
  })

  it('separates managing from watching', function () {
    const admin: AdminScopes = {
      leagueIds: new Set(),
      divisionIds: new Set(),
      teamIds: new Set(['tem_home']),
      isAdmin: false
    }
    expect(canManageTeam(admin, 'tem_home')).equals(true)
    expect(canManageTeam(admin, 'tem_away')).equals(false)
  })
})
