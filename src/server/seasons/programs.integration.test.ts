import { expect } from 'chai'
import { after, before, describe, it } from 'mocha'

import { userIdOfGumbo } from '../../common/userId'
import {
  type GroupFixture,
  groupFixture,
  seasonOfLeagueA
} from '../../test/groupFixtures'
import { insertFixtureUsers } from '../../test/insertFixtureUsers'
import { seasonRoutes } from '../routes/seasons'

const id = (gumbo: number): string => userIdOfGumbo(gumbo)
const ADMIN = 101
const [ROSTERED, LOOSE, IN_BOTH, PICKED, OLD_ACCOUNT, NEW_ACCOUNT, VISITOR] = [
  301, 302, 303, 304, 305, 306, 307
]
const NAMES: Array<[number, string]> = [
  [ROSTERED, 'Hank Aaron'],
  [LOOSE, 'Willie Mays'],
  [IN_BOTH, 'Ted Williams'],
  [PICKED, 'Ernie Banks'],
  [OLD_ACCOUNT, 'Roberto Clemente'],
  [NEW_ACCOUNT, 'Roberto Clemente'],
  [VISITOR, 'Yogi Berra']
]

/** The assessments and drafts of a season, and whom of it each may add. */
describe('a season’s assessments and drafts', function () {
  this.timeout(60000)
  let f: GroupFixture
  let spring: string
  let fall: string
  const ask = async (
    method: string,
    path: string,
    body?: unknown,
    user = ADMIN
  ): Promise<{ status: number; body: Record<string, unknown> }> => {
    const answer = await f.h.request(method, path, body, user)
    const text = await answer.text()
    return {
      status: answer.status,
      body: (text === '' ? {} : JSON.parse(text)) as Record<string, unknown>
    }
  }
  const make = async (
    kind: 'assessments' | 'drafts',
    record: string,
    seasonId?: string
  ): Promise<number> =>
    (
      await ask('POST', `/leagues/${f.leagueA}/${kind}`, {
        id: record,
        name: record,
        seasonId
      })
    ).status
  const offered = async (query: string): Promise<string[]> => {
    const read = await ask('GET', `/seasons/${spring}/players?${query}`)
    expect(read.status, JSON.stringify(read.body)).equals(200)
    const items = read.body.items as Array<{ userId: string }>
    expect(read.body.total).equals(items.length)
    return items.map(item => item.userId).sort()
  }
  const people = (...gumbos: number[]): string[] => gumbos.map(id).sort()

  before(async () => {
    f = await groupFixture(undefined, undefined, (app, { db, media }) => {
      app.use('/api/v1', seasonRoutes(db, media))
    })
    const { db } = f.h
    spring = await seasonOfLeagueA(f)
    fall = 'szn_demo_fall'
    await db
      .insertInto('seasons')
      .values({
        id: fall,
        league_id: f.leagueA,
        name: 'Demo Fall',
        starts_on: '2027-09-01',
        ends_on: '2027-11-30',
        timezone: 'UTC'
      })
      .execute()
    for (const [gumbo, name] of NAMES)
      await insertFixtureUsers(db, {
        id: gumbo,
        legacyId: `usr_program_${gumbo}`,
        display_name: name,
        first_name: name.split(' ')[0],
        last_name: name.split(' ')[1],
        login_enabled: false
      })
    // Nobody but these is in the season.
    await db.deleteFrom('memberships').execute()
    for (const team of [f.teamA, f.standaloneTeam])
      await db
        .insertInto('division_teams')
        .values({ division_id: f.divisionA, team_id: team })
        .onConflict(oc => oc.doNothing())
        .execute()
    await db
      .insertInto('memberships')
      .values(
        [
          [ROSTERED, f.teamA] as const,
          [VISITOR, f.standaloneTeam] as const
        ].map(([gumbo, team]) => ({
          id: `program-${gumbo}`,
          user_id: id(gumbo),
          team_id: team,
          is_player: true,
          joined_at: new Date('2027-03-02T12:00:00Z')
        }))
      )
      .execute()
    await db
      .insertInto('season_players')
      .values(
        [LOOSE, IN_BOTH, PICKED, OLD_ACCOUNT].map(gumbo => ({
          season_id: spring,
          user_id: id(gumbo)
        }))
      )
      .execute()
    for (const [kind, record, season] of [
      ['assessments', 'spring-day', spring],
      ['assessments', 'fall-day', fall],
      ['drafts', 'spring-draft', spring],
      ['drafts', 'other-draft', spring],
      ['drafts', 'fall-draft', fall]
    ] as const)
      expect(await make(kind, record, season), record).equals(201)
  })
  after(async () => {
    await f?.h.close()
  })

  it('needs a season of the league for either, and lists them by season', async () => {
    for (const kind of ['assessments', 'drafts'] as const) {
      expect(await make(kind, 'none')).equals(400)
      expect(await make(kind, 'none', 'szn_none')).equals(404)
      const listed = async (query: string): Promise<string[]> => {
        const read = await ask('GET', `/leagues/${f.leagueA}/${kind}${query}`)
        expect(read.status).equals(200)
        return (read.body[kind] as Array<{ id: string }>)
          .map(one => one.id)
          .sort()
      }
      const [day, other] =
        kind === 'assessments'
          ? [['spring-day'], 'fall-day']
          : [['other-draft', 'spring-draft'], 'fall-draft']
      expect(await listed('')).deep.equals([...day, other].sort())
      expect(await listed(`?season=${spring}`)).deep.equals(day)
      expect(await listed(`?season=${fall}`)).deep.equals([other])
      for (const [query, status] of [
        ['?season=', 400],
        [`?season=${spring}&season=${fall}`, 400],
        ['?season=szn_none', 404]
      ] as const)
        expect(
          (await ask('GET', `/leagues/${f.leagueA}/${kind}${query}`)).status,
          `${kind}${query}`
        ).equals(status)
    }
  })

  it('offers an assessment everybody of the season not in it, by whichever account', async () => {
    const everybody = [ROSTERED, LOOSE, IN_BOTH, PICKED, VISITOR]
    expect(await offered('forAssessment=spring-day')).deep.equals(
      people(...everybody, OLD_ACCOUNT)
    )
    const { db } = f.h
    // In the assessment under the account since closed into the new one.
    await db
      .insertInto('assessment_players')
      .values(
        [IN_BOTH, OLD_ACCOUNT].map((gumbo, index) => ({
          assessment_id: 'spring-day',
          user_id: id(gumbo),
          number: index
        }))
      )
      .execute()
    await db
      .updateTable('users')
      .set({ merged_into: id(NEW_ACCOUNT) })
      .where('id', '=', id(OLD_ACCOUNT))
      .execute()
    expect(await offered('forAssessment=spring-day')).deep.equals(
      people(ROSTERED, LOOSE, PICKED, VISITOR)
    )
  })

  it('offers a draft those on no team, not in it, and picked in no draft of the season', async () => {
    const { db } = f.h
    expect(await offered('forDraft=spring-draft')).deep.equals(
      people(LOOSE, IN_BOTH, PICKED, NEW_ACCOUNT)
    )
    for (const [draft, player] of [
      ['spring-draft', IN_BOTH],
      ['other-draft', PICKED]
    ] as const)
      await db
        .insertInto('draft_players')
        .values({ draft_id: draft, user_id: id(player) })
        .execute()
    await db
      .insertInto('draft_teams')
      .values({ draft_id: 'other-draft', team_id: f.teamA, position: 0 })
      .execute()
    // Entered in another draft alone, a player is still offered.
    expect(await offered('forDraft=spring-draft')).deep.equals(
      people(LOOSE, PICKED, NEW_ACCOUNT)
    )
    await db
      .insertInto('draft_picks')
      .values({
        draft_id: 'other-draft',
        id: 'program-pick',
        player_id: id(PICKED),
        team_id: f.teamA,
        turn: 1,
        actor_id: id(ADMIN),
        proxy: true
      })
      .execute()
    expect(await offered('forDraft=spring-draft')).deep.equals(
      people(LOOSE, NEW_ACCOUNT)
    )
    // Published, the pick still holds them; undone, it does not.
    await db
      .updateTable('league_drafts')
      .set({ state: 'published' })
      .where('id', '=', 'other-draft')
      .execute()
    expect(await offered('forDraft=spring-draft')).deep.equals(
      people(LOOSE, NEW_ACCOUNT)
    )
    await db
      .updateTable('draft_picks')
      .set({ undone_at: new Date(), undone_by: id(ADMIN) })
      .where('id', '=', 'program-pick')
      .execute()
    expect(await offered('forDraft=spring-draft')).deep.equals(
      people(LOOSE, PICKED, NEW_ACCOUNT)
    )
  })

  it('refuses both at once, an empty one, another season’s, and anybody but an administrator', async () => {
    for (const [query, status] of [
      ['forDraft=spring-draft&forAssessment=spring-day', 400],
      ['forDraft=', 400],
      ['forDraft=a&forDraft=b', 400],
      ['forDraft=fall-draft', 404],
      ['forAssessment=fall-day', 404],
      ['forAssessment=spring-draft', 404]
    ] as const)
      expect(
        (await ask('GET', `/seasons/${spring}/players?${query}`)).status,
        query
      ).equals(status)
    expect(
      (
        await ask(
          'GET',
          `/seasons/${spring}/players?forDraft=spring-draft`,
          undefined,
          102
        )
      ).status
    ).equals(403)
  })

  it('names a player on no team in full to an administrator, in an assessment and on a board', async () => {
    const { db } = f.h
    await db
      .insertInto('assessment_players')
      .values({ assessment_id: 'spring-day', user_id: id(LOOSE), number: 9 })
      .execute()
    for (const path of ['/assessments/spring-day', '/drafts/spring-draft']) {
      const read = await ask('GET', `/leagues/${f.leagueA}${path}`)
      expect(
        (read.body.players as Array<{ name: string }>).map(p => p.name),
        path
      ).includes(path.startsWith('/a') ? 'Willie Mays' : 'Ted Williams')
    }
  })

  it('keeps a season that has either from being deleted', async () => {
    const { db } = f.h
    const remove = async (): Promise<unknown> => {
      const answer = await ask('DELETE', `/seasons/${fall}`)
      return answer.status === 204 ? 204 : [answer.status, answer.body.message]
    }
    expect(await remove()).deep.equals([
      409,
      'A season that has an assessment cannot be deleted'
    ])
    await db
      .deleteFrom('league_assessments')
      .where('id', '=', 'fall-day')
      .execute()
    expect(await remove()).deep.equals([
      409,
      'A season that has a draft cannot be deleted'
    ])
    await db
      .deleteFrom('league_drafts')
      .where('id', '=', 'fall-draft')
      .execute()
    expect(await remove()).equals(204)
  })
})
