import { expect } from 'chai'
import { after, before, describe, it } from 'mocha'

import { userIdOfGumbo } from '../../common/userId'
import {
  actor,
  type GroupFixture,
  groupFixture,
  seasonOfLeagueA
} from '../../test/groupFixtures'
import { insertFixtureUsers } from '../../test/insertFixtureUsers'
import { createSession } from '../auth/sessions'
import { createDraft } from '../drafts/setup'
import { seasonRoutes } from '../routes/seasons'
import { createAssessment } from './service'

const id = (gumbo: number): string => userIdOfGumbo(gumbo)
const [ADMIN, ASSESSOR, HEAD_COACH, OTHER_COACH, STRANGER] = [
  101, 103, 104, 106, 102
]
/** In the draft, and only in the assessment. */
const [DRAFTED, NOT_DRAFTED] = [211, 212]

/**
 * The rule: administrators see every assessment, an assessor
 * their own, and coaches none; a head coach reads ratings on their draft's
 * board, for its players alone.
 */
describe('who sees a season’s assessments', function () {
  this.timeout(60000)
  let f: GroupFixture
  let season: string
  const root = (): string => `/leagues/${f.leagueA}/assessments`
  const status = async (path: string, user: number): Promise<number> =>
    (await f.h.request('GET', path, undefined, user)).status

  before(async () => {
    f = await groupFixture(undefined, undefined, (app, { db, media }) => {
      app.use('/api/v1', seasonRoutes(db, media))
    })
    season = await seasonOfLeagueA(f)
    const { db } = f.h
    for (const [gumbo, name] of [
      [DRAFTED, 'Hank Aaron'],
      [NOT_DRAFTED, 'Willie Mays']
    ] as const)
      await insertFixtureUsers(db, {
        id: gumbo,
        legacyId: `usr_rule_${gumbo}`,
        display_name: name,
        first_name: name.split(' ')[0],
        last_name: name.split(' ')[1],
        login_enabled: false
      })
    await db
      .insertInto('scope_roles')
      .values([
        {
          id: 'rule-head',
          scope_type: 'team',
          scope_id: f.teamA,
          user_id: id(HEAD_COACH),
          role: 'coach',
          is_head_coach: true
        },
        {
          id: 'rule-league-coach',
          scope_type: 'league',
          scope_id: f.leagueA,
          user_id: id(OTHER_COACH),
          role: 'coach',
          is_head_coach: false
        }
      ])
      .execute()
    await db
      .insertInto('league_members')
      .values({
        id: 'rule-member',
        league_id: f.leagueA,
        user_id: id(ASSESSOR)
      })
      .execute()
    for (const table of ['division_teams', 'division_team_parents'] as const)
      await db
        .insertInto(table)
        .values({ division_id: f.divisionA, team_id: f.teamA })
        .onConflict(oc => oc.doNothing())
        .execute()
    for (const [assessment, name] of [
      ['rule-mine', 'Day one'],
      ['rule-other', 'Day two']
    ]) {
      await createAssessment(db, actor(ADMIN), f.leagueA, {
        id: assessment,
        seasonId: season,
        name
      })
      await db
        .updateTable('league_assessments')
        .set({
          state: 'open',
          rubric: JSON.stringify([
            {
              id: 'arm',
              origin: 'arm',
              letter: 'A',
              name: 'Throwing',
              description: '',
              type: 'integer',
              minimum: 0,
              maximum: 9
            }
          ])
        })
        .where('id', '=', assessment)
        .execute()
      await db
        .insertInto('assessment_players')
        .values(
          [DRAFTED, NOT_DRAFTED].map(player => ({
            assessment_id: assessment,
            user_id: id(player),
            number: player
          }))
        )
        .execute()
    }
    await db
      .insertInto('assessment_assessors')
      .values([
        { assessment_id: 'rule-mine', user_id: id(ASSESSOR) },
        { assessment_id: 'rule-other', user_id: id(ADMIN) }
      ])
      .execute()
    await db
      .insertInto('assessment_entries')
      .values(
        [
          [DRAFTED, 7],
          [NOT_DRAFTED, 3]
        ].map(([player, reading]) => ({
          assessment_id: 'rule-mine',
          player_id: id(player),
          assessor_id: id(ASSESSOR),
          rating_id: 'arm',
          reading,
          note: null,
          version: 1
        }))
      )
      .execute()
    await createDraft(db, actor(ADMIN), f.leagueA, {
      id: 'rule-draft',
      seasonId: season,
      name: 'Spring draft'
    })
    await db
      .insertInto('draft_teams')
      .values({ draft_id: 'rule-draft', team_id: f.teamA, position: 0 })
      .execute()
    await db
      .insertInto('draft_players')
      .values({ draft_id: 'rule-draft', user_id: id(DRAFTED) })
      .execute()
    await db
      .insertInto('draft_player_sources')
      .values({
        draft_id: 'rule-draft',
        user_id: id(DRAFTED),
        assessment_id: 'rule-mine'
      })
      .execute()
  })
  after(async () => {
    await f?.h.close()
  })

  it('lists all of them to an administrator and an assessor’s own to them', async () => {
    for (const [user, expected] of [
      [ADMIN, ['rule-mine', 'rule-other']],
      [ASSESSOR, ['rule-mine']]
    ] as const)
      for (const query of ['', `?season=${season}`, '?state=open']) {
        const answer = await f.h.request('GET', root() + query, undefined, user)
        expect(answer.status).equals(200)
        const { assessments, season: named } = (await answer.json()) as {
          assessments: Array<{ id: string; season: unknown }>
          season?: unknown
        }
        // One season's list names it.
        expect(named).deep.equals(
          query.includes('season=')
            ? { id: season, name: 'Demo Spring' }
            : undefined
        )
        expect(assessments.map(one => one.id).sort()).deep.equals(expected)
        expect(assessments[0].season).deep.equals({
          id: season,
          name: 'Demo Spring'
        })
      }
    expect(await status(`${root()}?season=szn_none`, ASSESSOR)).equals(404)
    expect(await status(`${root()}?season=`, ADMIN)).equals(400)
  })

  it('answers an assessor’s own by every read, and no other of the season', async () => {
    for (const rest of ['', '/results', '/people?role=player']) {
      expect(await status(`${root()}/rule-mine${rest}`, ASSESSOR)).equals(200)
      expect(await status(`${root()}/rule-other${rest}`, ASSESSOR)).equals(404)
      expect(await status(`${root()}/rule-other${rest}`, ADMIN)).equals(200)
    }
  })

  it('refuses a coach every address and route of an assessment', async () => {
    for (const user of [HEAD_COACH, OTHER_COACH, STRANGER]) {
      for (const path of [
        '',
        `?season=${season}`,
        '/rule-mine',
        '/rule-mine/results',
        `/rule-mine/results?player=${id(DRAFTED)}`,
        '/rule-mine/results?format=csv',
        '/rule-mine/people?role=player',
        '/rule-mine/people?role=assessor'
      ])
        expect(await status(root() + path, user), `${user} ${path}`).equals(404)
      for (const [method, path, body] of [
        [
          'PUT',
          `/rule-mine/entries/${id(DRAFTED)}/arm`,
          { version: 1, value: 9 }
        ],
        [
          'PUT',
          `/rule-mine/inclusions/${id(DRAFTED)}/${id(ASSESSOR)}`,
          { version: 0, included: false }
        ],
        ['PATCH', '/rule-mine', { version: 0, name: 'Mine' }]
      ] as const)
        expect(
          (await f.h.request(method, root() + path, body, user)).status,
          `${user} ${method} ${path}`
        ).within(403, 404)
    }
  })

  it('adds players from the season for the league’s administrators alone', async () => {
    const add = async (user: number): Promise<Response> => {
      const { version } = await f.h.db
        .selectFrom('league_assessments')
        .select('version')
        .where('id', '=', 'rule-other')
        .executeTakeFirstOrThrow()
      return await f.h.request(
        'POST',
        `${root()}/rule-other/season-players`,
        { version, playerIds: [id(DRAFTED)] },
        user
      )
    }
    for (const user of [ASSESSOR, HEAD_COACH, OTHER_COACH, STRANGER])
      expect((await add(user)).status, String(user)).within(403, 404)
    // Not in the season yet, so not there to be chosen.
    expect((await add(ADMIN)).status).within(400, 409)
    await f.h.db
      .insertInto('season_players')
      .values({ season_id: season, user_id: id(DRAFTED) })
      .execute()
    // In the assessment already, and so not added twice.
    const answer = await add(ADMIN)
    const body = (await answer.json()) as { added?: number }
    expect(answer.status, JSON.stringify(body)).equals(200)
    expect(body.added).equals(0)
    await f.h.db
      .deleteFrom('season_players')
      .where('season_id', '=', season)
      .execute()
  })

  it('shows each reader the rows of what they may open', async () => {
    const flags = async (user: number): Promise<unknown[]> => {
      const read = (await (
        await f.h.request('GET', `/seasons/${season}`, undefined, user)
      ).json()) as Record<string, unknown>
      return [read.canOpenAssessments, read.canOpenDrafts]
    }
    for (const [user, expected] of [
      [ADMIN, [true, true]],
      [ASSESSOR, [true, false]],
      [HEAD_COACH, [false, true]],
      [OTHER_COACH, [false, false]],
      [STRANGER, [false, false]]
    ] as const)
      expect(await flags(user), String(user)).deep.equals(expected)
  })

  it('gives a head coach ratings on their draft’s board, for its players alone', async () => {
    const board = `/leagues/${f.leagueA}/drafts/rule-draft`
    const read = await f.h.request('GET', board, undefined, HEAD_COACH)
    expect(read.status).equals(200)
    const text = await read.text()
    const { players } = JSON.parse(text) as {
      players: Array<{
        userId: string
        combined: Record<string, { value: number | null }>
      }>
    }
    expect(players.map(player => player.userId)).deep.equals([id(DRAFTED)])
    expect(
      Object.values(players[0].combined).map(rating => rating.value)
    ).deep.equals([7])
    expect(text).not.includes(id(NOT_DRAFTED))
    expect(text).not.includes('Willie')
    for (const user of [ASSESSOR, OTHER_COACH, STRANGER])
      expect(await status(board, user), String(user)).equals(404)
  })

  it('reads a player on no team in full to the league’s administrators alone', async () => {
    const [divisionAdmin, member] = [213, 214]
    const { db } = f.h
    for (const [gumbo, name] of [
      [divisionAdmin, 'Joe Torre'],
      [member, 'Yogi Berra']
    ] as const)
      await insertFixtureUsers(db, {
        id: gumbo,
        legacyId: `usr_rule_${gumbo}`,
        display_name: name,
        first_name: name.split(' ')[0],
        last_name: name.split(' ')[1],
        login_enabled: true
      })
    for (const gumbo of [divisionAdmin, member])
      f.h.tokens.set(gumbo, (await createSession(db, id(gumbo), 'rule')).token)
    await db
      .insertInto('scope_roles')
      .values({
        id: 'rule-division-admin',
        scope_type: 'division',
        scope_id: f.divisionA,
        user_id: id(divisionAdmin),
        role: 'admin',
        is_head_coach: false
      })
      .execute()
    await db
      .insertInto('league_members')
      .values({
        id: 'rule-plain-member',
        league_id: f.leagueA,
        user_id: id(member)
      })
      .execute()
    await db
      .insertInto('season_players')
      .values({ season_id: season, user_id: id(DRAFTED) })
      .onConflict(oc => oc.doNothing())
      .execute()
    const reads = {
      season: `/seasons/${season}/players`,
      assessment: `${root()}/rule-mine`,
      results: `${root()}/rule-mine/results`,
      csv: `${root()}/rule-mine/results?format=csv`,
      board: `/leagues/${f.leagueA}/drafts/rule-draft`,
      preview: `/leagues/${f.leagueA}/drafts/rule-draft/import-preview`
    }
    /** What each read shows of Hank Aaron: his full name, a short one, or a refusal. */
    const shown = async (user: number): Promise<Record<string, string>> => {
      const all: Record<string, string> = {}
      for (const [read, path] of Object.entries(reads)) {
        const answer =
          read === 'preview'
            ? await f.h.request(
                'POST',
                path,
                { assessmentIds: ['rule-mine'] },
                user
              )
            : await f.h.request('GET', path, undefined, user)
        const text = await answer.text()
        if (answer.status !== 200) {
          expect(answer.status, `${user} ${read}`).within(403, 404)
          expect(text, `${user} ${read}`).not.includes('Hank')
          all[read] = 'refused'
        } else all[read] = text.includes('Aaron') ? 'full' : 'short'
        if (all[read] === 'short') expect(text).includes('Hank')
      }
      return all
    }
    const refused = Object.fromEntries(
      Object.keys(reads).map(read => [read, 'refused'])
    )
    expect(await shown(ADMIN)).deep.equals(
      Object.fromEntries(Object.keys(reads).map(read => [read, 'full']))
    )
    expect(await shown(ASSESSOR), 'assessor').deep.include({
      season: 'refused',
      assessment: 'short',
      results: 'short',
      board: 'refused',
      preview: 'refused'
    })
    expect((await shown(ASSESSOR)).csv, 'assessor').not.equals('full')
    expect(await shown(HEAD_COACH), 'head coach').deep.equals({
      ...refused,
      board: 'short'
    })
    for (const user of [OTHER_COACH, divisionAdmin, member])
      expect(await shown(user), String(user)).deep.equals(refused)
  })
})
