import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { expect } from 'chai'
import { sql } from 'kysely'
import { afterEach, beforeEach, describe, it } from 'mocha'

import type { ParentAction, ParentPreview } from '../../common/groupLinks'
import { makeId } from '../../common/ids'
import {
  actor,
  demoLocality,
  type GroupFixture,
  groupFixture,
  seasonOfLeagueA
} from '../../test/groupFixtures'
import { mergeTeams } from '../admin/mergeTeams'
import { atomic } from '../db/atomic'
import { completionNotice } from '../notifications/completionNotice'
import { ownershipPreflight } from './ownershipPreflight'
import {
  addManagement,
  refuseManagementConflict,
  type TeamDivision
} from './participation'
import { applyParents, previewParents } from './relationships'

/**
 * A team a division manages always plays in it, whichever path adds the
 * management, and a team that could not play there is not managed there.
 */
describe('a team a division manages plays in it', function () {
  this.timeout(60000)
  let f: GroupFixture
  beforeEach(async () => {
    f = await groupFixture()
  })
  afterEach(async () => {
    await f?.h.close()
  })

  /** What the database holds between a team and its divisions. */
  const held = async (
    teamId: string
  ): Promise<{ managed: string[]; plays: string[]; left: string[] }> => {
    const parents = await f.h.db
      .selectFrom('division_team_parents')
      .select('division_id')
      .where('team_id', '=', teamId)
      .execute()
    const rows = await f.h.db
      .selectFrom('division_teams')
      .select(['division_id', 'active'])
      .where('team_id', '=', teamId)
      .execute()
    const ids = (active: boolean): string[] =>
      rows
        .filter(row => row.active === active)
        .map(row => row.division_id)
        .sort()
    return {
      managed: parents.map(row => row.division_id).sort(),
      plays: ids(true),
      left: ids(false)
    }
  }
  const post = async (
    path: string,
    body: Record<string, unknown>,
    userId: number,
    method = 'POST'
  ): Promise<Response> => await f.h.request(method, path, body, userId)
  /** A team of league A's that no division manages. */
  const leagueTeam = async (name: string): Promise<string> => {
    const made = await post(
      '/teams',
      {
        name,
        locality: demoLocality,
        parent: { kind: 'league', id: f.leagueA },
        idempotencyKey: `league-team-${name}`
      },
      101
    )
    expect(made.status).equals(201)
    return ((await made.json()) as { id: string }).id
  }
  const manages = (
    teamId: string,
    divisionId: string,
    operation: 'attach' | 'detach' = 'attach'
  ): ParentAction => ({
    operation,
    child: { kind: 'team', id: teamId },
    parent: { kind: 'division', id: divisionId }
  })
  const link = async (actions: ParentAction[], userId = 101): Promise<void> => {
    const preview = (await (
      await post('/parent-previews', { actions }, userId)
    ).json()) as ParentPreview
    const saved = await post(
      '/parent-links',
      { actions, expected: preview.expected },
      userId,
      'PUT'
    )
    expect(saved.status, await saved.clone().text()).equals(200)
  }
  const failure = async (
    work: Promise<unknown>
  ): Promise<{ status?: number; message?: string } | null> =>
    await work.then(
      () => null,
      (error: unknown) => error as { status?: number; message?: string }
    )
  /** Only the database can make it: a team managed since before the rule. */
  const stopPlaying = async (teamId: string): Promise<void> => {
    await f.h.db
      .deleteFrom('division_teams')
      .where('team_id', '=', teamId)
      .execute()
  }

  /** A node not cut over yet, where team A has left its one division. */
  const leftBeforeCutover = async (): Promise<void> => {
    await f.h.db
      .updateTable('system_settings')
      .set({ value: false })
      .where('key', '=', 'creation.hierarchyReady')
      .execute()
    await f.h.db.deleteFrom('division_team_parents').execute()
    await f.h.db
      .updateTable('division_teams')
      .set({ active: false })
      .where('team_id', '=', f.teamA)
      .execute()
  }

  describe('on every path that adds management', () => {
    it('a team made in a division, and not a placeholder kept by one', async () => {
      const made = await post(
        '/teams',
        {
          name: 'Demo Tigers',
          locality: demoLocality,
          parent: { kind: 'division', id: f.divisionA },
          idempotencyKey: 'made-in-division'
        },
        101
      )
      const { id } = (await made.json()) as { id: string }
      expect(await held(id)).deep.equals({
        managed: [f.divisionA],
        plays: [f.divisionA],
        left: []
      })
      const kept = await post(
        '/teams',
        {
          name: 'Demo Stand-in',
          locality: demoLocality,
          external: true,
          custodian: { kind: 'division', id: f.divisionA },
          idempotencyKey: 'kept-by-division'
        },
        101
      )
      expect(kept.status).equals(201)
      expect(
        await held(((await kept.json()) as { id: string }).id)
      ).deep.equals({ managed: [], plays: [], left: [] })
    })

    it('a saved link, also of a team that left or that is managed without playing', async () => {
      const cubs = await leagueTeam('Demo Cubs')
      await link([manages(cubs, f.divisionA)])
      const both = { managed: [f.divisionA], plays: [f.divisionA], left: [] }
      expect(await held(cubs)).deep.equals(both)
      // Unlinked, it plays on: the rule goes one way.
      await link([manages(cubs, f.divisionA, 'detach')])
      expect(await held(cubs)).deep.equals({
        managed: [],
        plays: [f.divisionA],
        left: []
      })
      // Its participation ended, a new link makes it play again.
      const ended = await f.h.request(
        'DELETE',
        `/divisions/${f.divisionA}/memberships/${cubs}`,
        undefined,
        101
      )
      expect(ended.status).equals(200)
      expect(await held(cubs)).deep.include({ plays: [], left: [f.divisionA] })
      await link([manages(cubs, f.divisionA)])
      expect(await held(cubs)).deep.equals(both)
      // Managed and not playing, linking it again repairs it.
      await stopPlaying(cubs)
      const again = await previewParents(f.h.db, [manages(cubs, f.divisionA)])
      expect(again.effects).deep.equals([])
      expect(again.explanation[0]).equals(
        'Demo Cubs also plays in Demo Regular.'
      )
      expect(
        await completionNotice(f.h.db, { kind: 'parent', preview: again })
      ).equals('Demo Cubs also plays in Demo Regular.')
      await link([manages(cubs, f.divisionA)])
      expect(await held(cubs)).deep.equals(both)
    })

    it('an accepted request', async () => {
      const sent = await post(
        '/relationship-requests',
        {
          kind: 'parent',
          sender: { kind: 'division', id: f.divisionA },
          actions: [manages(f.standaloneTeam, f.divisionA)],
          idempotencyKey: 'asked-to-manage'
        },
        101
      )
      expect(sent.status).equals(201)
      const { id } = (await sent.json()) as { id: string }
      expect(await held(f.standaloneTeam)).deep.equals({
        managed: [],
        plays: [],
        left: []
      })
      const accepted = await post(
        `/relationship-requests/${id}/accept`,
        {},
        103
      )
      expect(accepted.status).equals(200)
      expect(await held(f.standaloneTeam)).deep.equals({
        managed: [f.divisionA],
        plays: [f.divisionA],
        left: []
      })
    })

    it('a team merge, which joins what manages either team', async () => {
      const cubs = await leagueTeam('Demo Cubs')
      await link([manages(cubs, f.playoffs)])
      await stopPlaying(cubs)
      await mergeTeams(f.h.db, {
        fromTeamId: cubs,
        intoTeamId: f.teamA,
        apply: true
      })
      expect(await held(f.teamA)).deep.equals({
        managed: [f.divisionA, f.playoffs].sort(),
        plays: [f.divisionA, f.playoffs].sort(),
        left: []
      })
      expect(await held(cubs)).deep.equals({ managed: [], plays: [], left: [] })
    })

    it('the ownership cutover', async () => {
      await leftBeforeCutover()
      // It is chosen to be managed by the division it left.
      const report = await ownershipPreflight(f.h.db, {
        dryRun: false,
        choices: [{ teamId: f.teamA, parentDivisionIds: [f.divisionA] }]
      })
      expect(report).deep.include({ conflicts: [], alreadyApplied: false })
      expect(await held(f.teamA)).deep.equals({
        managed: [f.divisionA],
        plays: [f.divisionA],
        left: []
      })
    })

    it('a link made after a cutover that a team without a division did not hold up', async () => {
      await leftBeforeCutover()
      // Creating a team applies the cutover first, or answers 503.
      await leagueTeam('Demo Cubs')
      expect(await held(f.teamA)).deep.equals({
        managed: [],
        plays: [],
        left: [f.divisionA]
      })
      expect(await ownershipPreflight(f.h.db, { dryRun: true })).deep.include({
        ready: true,
        leftDivisions: []
      })
      await link([manages(f.teamA, f.divisionA)])
      expect(await held(f.teamA)).deep.equals({
        managed: [f.divisionA],
        plays: [f.divisionA],
        left: []
      })
    })

    it('and nowhere else: one place in the server inserts it, but for the placeholder of an open side, which no division manages, and two development worlds of teams that play already', () => {
      const root = join(process.cwd(), 'src/server')
      const writers = readdirSync(root, { recursive: true, encoding: 'utf8' })
        .filter(path => path.endsWith('.ts') && !path.endsWith('.test.ts'))
        .filter(path =>
          /insertInto\(\s*'division_team_parents'|insert\s+into\s+"?division_team_parents/i.test(
            readFileSync(join(root, path), 'utf8')
          )
        )
      expect(writers).to.have.members([
        'dev/fixtures/playerLayouts.ts',
        'dev/fixtures/scoringGame.ts',
        'games/openSides.ts',
        'groups/participation.ts'
      ])
    })
  })

  it('leaves a team that only plays in a division unmanaged', async () => {
    const sent = await post(
      '/relationship-requests',
      {
        kind: 'participation',
        teamId: f.standaloneTeam,
        divisionId: f.divisionA,
        sender: { kind: 'division', id: f.divisionA },
        idempotencyKey: 'asked-to-play'
      },
      101
    )
    const { id } = (await sent.json()) as { id: string }
    expect(
      (await post(`/relationship-requests/${id}/accept`, {}, 103)).status
    ).equals(200)
    expect(await held(f.standaloneTeam)).deep.equals({
      managed: [],
      plays: [f.divisionA],
      left: []
    })
  })

  it('writes many teams in as many statements as one, and no row that stands', async () => {
    const ids = Array.from({ length: 12 }, () => makeId('team'))
    await f.h.db
      .insertInto('teams')
      .values(
        ids.map((id, index) => ({
          id,
          name: `Demo Many ${index}`,
          league_id: f.leagueA
        }))
      )
      .execute()
    const statements = async (pairs: TeamDivision[]): Promise<number> => {
      let count = 0
      let adding = false
      const counted = f.h.db.withPlugin({
        transformQuery: args => {
          if (adding) count++
          return args.node
        },
        transformResult: async args => args.result
      })
      await atomic(counted, async trx => {
        adding = true
        await addManagement(trx, pairs)
        adding = false
      })
      return count
    }
    const pairs = ids.map(teamId => ({ teamId, divisionId: f.divisionA }))
    expect(await statements([])).equals(0)
    expect(await statements(pairs.slice(0, 1))).equals(2)
    const versions = async (): Promise<unknown[]> =>
      (
        await sql`select team_id, xmin::text from division_teams
          where division_id = ${f.divisionA} order by team_id`.execute(f.h.db)
      ).rows
    // One of these left: only its row is written again.
    expect(await statements(pairs)).equals(2)
    await f.h.db
      .updateTable('division_teams')
      .set({ active: false })
      .where('team_id', '=', ids[3])
      .execute()
    const before = await versions()
    expect(await statements(pairs)).equals(2)
    const after = await versions()
    expect(
      after.filter((row, index) => {
        const was = before[index] as { xmin: string }
        return (row as { xmin: string }).xmin !== was.xmin
      })
    )
      .length(1)
      .and.nested.property('0.team_id', ids[3])
    for (const id of ids)
      expect((await held(id)).plays).deep.equals([f.divisionA])
  })

  describe('one division of a season', () => {
    /**
     * Refused the same way where it is reviewed, sent, saved and accepted,
     * each before the trigger, with nothing written. `arrange` makes the
     * conflict, which the preview and the request before it did not have.
     */
    const refusedEverywhere = async (
      actions: ParentAction[],
      arrange: () => Promise<void>,
      message: string,
      teamIds: string[]
    ): Promise<void> => {
      const sender = actions.at(-1)!.child
      const ask = async (key: string): Promise<Response> =>
        await post(
          '/relationship-requests',
          { kind: 'parent', sender, actions, idempotencyKey: key },
          103
        )
      const earlier = await previewParents(f.h.db, actions)
      const sent = await ask('asked-before-conflict')
      expect(sent.status, await sent.clone().text()).equals(201)
      const { id } = (await sent.json()) as { id: string }
      // The sender approves every side of theirs; league A's still waits.
      await post(`/relationship-requests/${id}/accept`, {}, 103)
      await arrange()
      const before = await Promise.all(teamIds.map(held))
      const reviewed = await post('/parent-previews', { actions }, 103)
      expect(reviewed.status).equals(409)
      expect(await reviewed.json()).property('message', message)
      const asked = await ask('asked-after-conflict')
      expect(asked.status).equals(409)
      expect(await asked.json()).property('message', message)
      const saved = await post(
        '/parent-links',
        { actions, expected: earlier.expected },
        103,
        'PUT'
      )
      expect(saved.status).equals(409)
      expect(await saved.json()).property('message', message)
      expect(
        await failure(applyParents(f.h.db, [actor(101), actor(103)], earlier))
      ).deep.include({ status: 409, message })
      const accepted = await post(
        `/relationship-requests/${id}/accept`,
        {},
        101
      )
      expect(accepted.status).equals(409)
      expect(await accepted.json()).property('message', message)
      expect(await Promise.all(teamIds.map(held))).deep.equals(before)
    }

    it('refuses a team that plays in another one, by both names', async () => {
      await seasonOfLeagueA(f)
      await refusedEverywhere(
        [manages(f.standaloneTeam, f.playoffs)],
        async () => {
          await f.h.db
            .insertInto('division_teams')
            .values({ team_id: f.standaloneTeam, division_id: f.divisionA })
            .execute()
        },
        'Demo Visitors already plays in Demo Regular this season',
        [f.standaloneTeam]
      )
    })

    it('refuses a team attached to two of them at once, naming both', async () => {
      await refusedEverywhere(
        [
          manages(f.standaloneTeam, f.divisionA),
          manages(f.standaloneTeam, f.playoffs)
        ],
        async () => {
          await seasonOfLeagueA(f)
        },
        'Demo Visitors cannot play in both Demo Playoffs and Demo Regular this season',
        [f.standaloneTeam]
      )
    })

    it('refuses a team whose division joins, in the same batch, a season it plays in', async () => {
      const season = await seasonOfLeagueA(f)
      const joins: ParentAction = {
        operation: 'attach',
        child: { kind: 'division', id: f.standaloneDivision },
        parent: { kind: 'league', id: f.leagueA }
      }
      const team = manages(f.standaloneTeam, f.standaloneDivision)
      await refusedEverywhere(
        [{ ...joins, seasonId: season }, team],
        async () => {
          await f.h.db
            .insertInto('division_teams')
            .values({ team_id: f.standaloneTeam, division_id: f.divisionA })
            .execute()
        },
        'Demo Visitors already plays in Demo Regular this season',
        [f.standaloneTeam]
      )
      // The same batch with no season for the division is fine.
      await applyParents(
        f.h.db,
        [actor(101), actor(103)],
        await previewParents(f.h.db, [joins, team])
      )
      expect(await held(f.standaloneTeam)).deep.equals({
        managed: [f.standaloneDivision],
        plays: [f.divisionA, f.standaloneDivision].sort(),
        left: []
      })
    })

    it('lets a team into a division that leaves its league, and its season, in the same batch', async () => {
      await seasonOfLeagueA(f)
      await f.h.db
        .insertInto('division_teams')
        .values({ team_id: f.standaloneTeam, division_id: f.divisionA })
        .execute()
      await applyParents(
        f.h.db,
        [actor(101), actor(103)],
        await previewParents(f.h.db, [
          {
            operation: 'detach',
            child: { kind: 'division', id: f.playoffs },
            parent: { kind: 'league', id: f.leagueA }
          },
          manages(f.standaloneTeam, f.playoffs)
        ])
      )
      expect(await held(f.standaloneTeam)).deep.equals({
        managed: [f.playoffs],
        plays: [f.divisionA, f.playoffs].sort(),
        left: []
      })
    })

    it('never refuses divisions with no season, nor a pair that is being left', async () => {
      const pairs = [f.divisionA, f.playoffs].map(divisionId => ({
        teamId: f.standaloneTeam,
        divisionId
      }))
      await refuseManagementConflict(f.h.db, pairs)
      await refuseManagementConflict(f.h.db, [])
      await seasonOfLeagueA(f)
      const hawks = { teamId: f.teamA, divisionId: f.playoffs }
      expect(
        await failure(refuseManagementConflict(f.h.db, [hawks]))
      ).deep.include({
        status: 409,
        message: 'Demo Hawks already plays in Demo Regular this season'
      })
      await refuseManagementConflict(f.h.db, [hawks], {
        leaving: [{ teamId: f.teamA, divisionId: f.divisionA }]
      })
      await refuseManagementConflict(f.h.db, [hawks], {
        seasons: new Map([[f.playoffs, null]])
      })
    })
  })

  it('refuses at the trigger what a race lets past the check, writing neither row', async () => {
    await seasonOfLeagueA(f)
    const refused = await failure(
      atomic(f.h.db, async trx => {
        await addManagement(trx, [{ teamId: f.teamA, divisionId: f.playoffs }])
      })
    )
    expect(refused).property('code', 'TS001')
    expect(await held(f.teamA)).deep.equals({
      managed: [f.divisionA],
      plays: [f.divisionA],
      left: []
    })
  })
})
