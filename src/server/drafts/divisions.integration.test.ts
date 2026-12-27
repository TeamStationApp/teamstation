import { expect } from 'chai'
import { after, before, describe, it } from 'mocha'

import { asApiKey } from '../../common/apiKeys'
import type { HttpError } from '../../common/errors'
import type { DraftDivisions } from '../../common/leagueDrafts'
import {
  DEMO_SEASON,
  groupFixture,
  seasonOfLeagueA
} from '../../test/groupFixtures'
import {
  type SeasonPlayersWorld,
  seasonPlayersWorld
} from '../../test/seasonPlayersWorld'
import { draftTeamCandidates } from '../assessments/candidates'
import type { Actor } from '../auth/sessions'
import { atomic } from '../db/atomic'
import { addManagement } from '../groups/participation'
import { apiKeyRoutes } from '../routes/apiKeys'
import { readDraftDivisions } from './divisions'
import { createDraft, editDraftSetup } from './setup'

const space = {
  endpoint: 'https://media.example.test',
  region: 'test',
  bucket: 'media',
  accessKeyId: 'key',
  secretAccessKey: 'secret'
}

/** Draft setup's Add teams from division: what the season's divisions offer. */
describe('the divisions a draft adds teams from', function () {
  this.timeout(90000)
  let w: SeasonPlayersWorld
  let made = 0

  const draftOf = async (seasonId: string): Promise<string> => {
    const id = `divisions-${++made}`
    await createDraft(w.db, w.admin, w.league, { id, seasonId, name: id })
    return id
  }
  const seasonOf = async (name: string): Promise<string> => {
    const id = `szn_divisions${++made}`
    const now = new Date()
    await w.db
      .insertInto('seasons')
      .values({
        id,
        league_id: w.league,
        name,
        starts_on: '2027-03-01',
        ends_on: '2027-05-31',
        timezone: 'UTC',
        created_at: now,
        updated_at: now
      })
      .execute()
    return id
  }
  /** Divisions of `seasonId`, by name, each in the place it is listed at. */
  const divisionsOf = async (
    seasonId: string,
    names: string[]
  ): Promise<string[]> => {
    const rows = names.map(name => ({
      id: `sea_divisions${++made}`,
      league_id: w.league,
      season_id: seasonId,
      name,
      year: 2027,
      starts_on: '2027-03-01',
      ends_on: '2027-05-31',
      timezone: 'UTC'
    }))
    await w.db.insertInto('divisions').values(rows).execute()
    await w.db
      .insertInto('division_umpire_priorities')
      .values(
        rows.map((row, position) => ({
          division_id: row.id,
          position: position + 1
        }))
      )
      .execute()
    return rows.map(row => row.id)
  }
  const read = async (
    draft: string,
    actor: Actor = w.admin,
    db = w.db
  ): Promise<DraftDivisions['divisions']> =>
    (await readDraftDivisions(db, actor, space, w.league, draft)).divisions
  const refusal = async (run: Promise<unknown>): Promise<number> =>
    await run.then(
      () => 200,
      (error: unknown) => (error as HttpError).status
    )

  before(async () => {
    w = await seasonPlayersWorld()
  })
  after(async () => {
    await w?.close()
  })

  it('lists the season’s divisions in its order, each with the teams the draft may take, by name', async () => {
    const season = await seasonOf('Demo Summer')
    // Not by name: the order the league gave them.
    const [majors, minors, empty] = await divisionsOf(season, [
      'Demo Zeta',
      'Demo Alpha',
      'Demo Empty'
    ])
    const owls = await w.team('Demo Owls', w.league, majors)
    const bears = await w.team('Demo Bears', w.league, majors)
    // One the division manages plays in it, so it is offered; another
    // league's that only plays there is not.
    const managed = await w.team('Demo Kites', w.league)
    await atomic(w.db, async trx => {
      await addManagement(trx, [{ teamId: managed, divisionId: minors }])
    })
    await w.team('Demo Guests', w.otherLeague, minors)
    await w.team('Demo Leavers', w.league, minors, false)
    // The placeholder of a game's open side is under the division for its
    // roles alone.
    await w.db
      .insertInto('teams')
      .values({
        id: 'tem_open_side',
        name: 'TBD',
        kind: 'external',
        created_from: 'openSide',
        custodian_type: 'division',
        custodian_id: minors
      })
      .execute()
    await w.db
      .insertInto('division_team_parents')
      .values({ team_id: 'tem_open_side', division_id: minors })
      .execute()
    const merged = await w.team('Demo Merged', w.league, minors)
    await w.db
      .updateTable('teams')
      .set({ merged_into: owls })
      .where('id', '=', merged)
      .execute()
    // Of another season of the league.
    await w.team('Demo Autumn', w.league, w.fallDivision)

    const draft = await draftOf(season)
    const listed = await read(draft)
    expect(listed).deep.equals([
      {
        id: majors,
        name: 'Demo Zeta',
        logoUrl: null,
        leaguePictureUrl: null,
        teams: [
          { id: bears, name: 'Demo Bears' },
          { id: owls, name: 'Demo Owls' }
        ]
      },
      {
        id: minors,
        name: 'Demo Alpha',
        logoUrl: null,
        leaguePictureUrl: null,
        teams: [{ id: managed, name: 'Demo Kites' }]
      },
      {
        id: empty,
        name: 'Demo Empty',
        logoUrl: null,
        leaguePictureUrl: null,
        teams: []
      }
    ])
    // The teams Add teams finds, and the ones the draft then takes.
    const ids = listed.flatMap(division => division.teams.map(team => team.id))
    const { items } = await draftTeamCandidates(w.db, w.admin, {
      draftLeague: w.league,
      season
    })
    expect(items.map(item => item.id).sort()).deep.equals([...ids].sort())
    const saved = await editDraftSetup(w.db, w.admin, w.league, draft, {
      version: 0,
      action: 'teams',
      teamIds: ids
    })
    expect(saved.state).equals('setup')
  })

  it('answers an empty list for a season with no divisions', async () => {
    expect(
      await read(await draftOf(await seasonOf('Demo Winter')))
    ).deep.equals([])
  })

  it('runs the same statements for one division as for forty', async () => {
    const count = async (divisions: number): Promise<number> => {
      const season = await seasonOf(`Demo ${divisions}`)
      const ids = await divisionsOf(
        season,
        Array.from({ length: divisions }, (_, i) => `Demo Division ${i}`)
      )
      for (const [i, id] of ids.entries())
        for (const side of ['Hawks', 'Bears'])
          await w.team(`Demo ${side} ${i}`, w.league, id)
      const draft = await draftOf(season)
      w.counted.statements = 0
      const listed = await read(draft, w.admin, w.counting)
      expect(listed).length(divisions)
      expect(listed.every(division => division.teams.length === 2)).equals(true)
      return w.counted.statements
    }
    expect(await count(40)).equals(await count(1))
  })

  it('refuses a coach of one of the draft’s teams, and knows no draft of another league or of none', async () => {
    const team = await w.team('Demo Coached', w.league, w.springDivision)
    const coach = await w.person('Casey Stengel', { login_enabled: true })
    await w.db
      .insertInto('scope_roles')
      .values({
        id: 'rol_divisions_coach',
        user_id: coach,
        scope_type: 'team',
        scope_id: team,
        role: 'coach',
        is_head_coach: true,
        granted_by: w.admin.userId
      })
      .execute()
    const draft = await draftOf(w.spring)
    await editDraftSetup(w.db, w.admin, w.league, draft, {
      version: 0,
      action: 'teams',
      teamIds: [team]
    })
    expect(
      await refusal(read(draft, { userId: coach, isAdmin: false, scopes: [] }))
    ).equals(403)
    expect(await refusal(read('no-such-draft'))).equals(404)
    const root: Actor = { ...w.admin, isAdmin: true }
    expect(
      await refusal(readDraftDivisions(w.db, root, space, w.otherLeague, draft))
    ).within(403, 404)
  })

  it('answers a league administrator’s key with league:read, and refuses the key of somebody who runs no league', async () => {
    const f = await groupFixture(undefined, undefined, (app, { db }) => {
      app.use('/api/v1', apiKeyRoutes(db, { sessionSecret: 'divisions-key' }))
    })
    try {
      await seasonOfLeagueA(f)
      const key = async (person: number): Promise<string> => {
        const res = await f.h.request(
          'POST',
          '/me/api-keys',
          { name: 'Draft divisions', permissions: ['league:read'] },
          person
        )
        expect(res.status).equals(201)
        return asApiKey(await res.json()).secret!
      }
      const drafts = `/leagues/${f.leagueA}/drafts`
      const made = await f.h.request(
        'POST',
        drafts,
        { id: 'divisions-key', name: 'Key', seasonId: DEMO_SEASON },
        101
      )
      expect(made.status).equals(201)
      const path = drafts + '/divisions-key/divisions'
      const answer = await f.h.request('GET', path, undefined, await key(101))
      expect(answer.status).equals(200)
      const { divisions } = (await answer.json()) as DraftDivisions
      expect(divisions.map(division => division.id)).members([
        f.divisionA,
        f.playoffs
      ])
      expect(
        (await f.h.request('GET', path, undefined, await key(102))).status
      ).equals(403)
    } finally {
      await f.h.close()
    }
  })
})
