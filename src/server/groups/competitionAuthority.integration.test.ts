import { expect } from 'chai'
import { type Kysely, sql } from 'kysely'
import { afterEach, beforeEach, describe, it } from 'mocha'

import { userIdOfGumbo } from '../../common/userId'
import {
  actor,
  demoLocality,
  type GroupFixture,
  groupFixture
} from '../../test/groupFixtures'
import { insertFixtureUsers } from '../../test/insertFixtureUsers'
import { changeNodeAccount } from '../admin/nodeAdministration'
import { lockKeys } from '../db/advisoryLocks'
import { atomic } from '../db/atomic'
import type { Database } from '../db/database'
import { setScopeRoles } from '../invites/people'
import { schedulingTeams } from '../scheduler/setup'
import { addManagement, endParticipation } from './participation'
import { applyParents, previewParents } from './relationships'

describe('competition removal uses current authority under the shared lock', function () {
  this.timeout(60000)
  let f: GroupFixture
  beforeEach(async () => {
    f = await groupFixture()
    await f.h.db
      .insertInto('division_teams')
      .values({ team_id: f.teamA, division_id: f.divisionB, active: true })
      .execute()
  })
  afterEach(async () => {
    await f?.h.close()
  })
  for (const loss of ['role', 'suspension', 'parent'] as const) {
    it(`rejects a queued removal after ${loss} commits and preserves competition membership`, async () => {
      await setScopeRoles(
        f.h.db,
        loss === 'parent' ? 'division' : 'team',
        loss === 'parent' ? f.divisionA : f.teamA,
        userIdOfGumbo(106),
        { admin: true, flags: [] },
        userIdOfGumbo(101)
      )
      let releaseRow!: () => void
      let releaseAuthority!: () => void
      let rowReady!: () => void
      let authorityReady!: () => void
      const rowWait = new Promise<void>(resolve => {
        releaseRow = resolve
      })
      const authorityWait = new Promise<void>(resolve => {
        releaseAuthority = resolve
      })
      const rowHeld = new Promise<void>(resolve => {
        rowReady = resolve
      })
      const authorityHeld = new Promise<void>(resolve => {
        authorityReady = resolve
      })
      const holder = f.h.db.transaction().execute(async trx => {
        await trx
          .selectFrom('division_teams')
          .select('team_id')
          .where('team_id', '=', f.teamA)
          .where('division_id', '=', f.divisionB)
          .forUpdate()
          .execute()
        rowReady()
        await rowWait
      })
      await rowHeld
      // `atomic`, as each of these writers' callers opens it.
      const revocation = atomic(f.h.db, async trx => {
        await lockKeys(trx, ['creation:parent-graph'])
        authorityReady()
        await authorityWait
        if (loss === 'suspension')
          await changeNodeAccount(trx, actor(105), userIdOfGumbo(106), {
            suspended: true
          })
        else if (loss === 'parent')
          await applyParents(
            trx,
            [actor(101)],
            await previewParents(trx, [
              {
                operation: 'detach',
                parent: { kind: 'division', id: f.divisionA },
                child: { kind: 'team', id: f.teamA }
              }
            ])
          )
        else
          await setScopeRoles(
            trx,
            'team',
            f.teamA,
            userIdOfGumbo(106),
            { admin: false, flags: [] },
            userIdOfGumbo(101)
          )
      })
      await authorityHeld
      let removal: Promise<Response> | undefined
      try {
        removal = f.h.request(
          'DELETE',
          `/divisions/${f.divisionB}/memberships/${f.teamA}`,
          undefined,
          106
        )
        const deadline = Date.now() + 5000
        while (true) {
          const waiting = await sql<{
            n: number
          }>`select count(*)::int as n from pg_stat_activity where datname=current_database() and wait_event_type='Lock'`.execute(
            f.h.db
          )
          if (waiting.rows[0].n > 0) break
          if (Date.now() > deadline)
            throw new Error('Removal did not reach its authority/row wait')
          await new Promise(resolve => setTimeout(resolve, 10))
        }
        releaseAuthority()
        await revocation
        releaseRow()
        await holder
        expect((await removal).status).equals(loss === 'suspension' ? 401 : 403)
        expect(
          (
            await f.h.db
              .selectFrom('division_teams')
              .select('active')
              .where('division_id', '=', f.divisionB)
              .where('team_id', '=', f.teamA)
              .executeTakeFirstOrThrow()
          ).active
        ).equals(true)
        expect(
          (
            await f.h.request(
              'DELETE',
              `/divisions/${f.divisionB}/memberships/${f.teamA}`,
              undefined,
              102
            )
          ).status
        ).equals(200)
      } finally {
        releaseAuthority()
        releaseRow()
        await holder
        await revocation
        await removal
      }
    })
  }
})

describe('ending a team’s participation in a division', function () {
  this.timeout(60000)
  let f: GroupFixture
  beforeEach(async () => {
    f = await groupFixture()
  })
  afterEach(async () => {
    await f?.h.close()
  })

  const end = async (
    divisionId: string,
    teamId: string,
    userId: number
  ): Promise<{ status: number; body: any }> => {
    const answered = await f.h.request(
      'DELETE',
      `/divisions/${divisionId}/memberships/${teamId}`,
      undefined,
      userId
    )
    return { status: answered.status, body: await answered.json() }
  }
  /** Both relationships of a pair, with the version of each row. */
  const pair = async (
    divisionId: string,
    teamId: string
  ): Promise<{ managed: unknown; plays: unknown }> => {
    const [managed] = (
      await sql`select xmin::text from division_team_parents
        where division_id = ${divisionId} and team_id = ${teamId}`.execute(
        f.h.db
      )
    ).rows
    const [plays] = (
      await sql`select active, xmin::text from division_teams
        where division_id = ${divisionId} and team_id = ${teamId}`.execute(
        f.h.db
      )
    ).rows
    return { managed, plays }
  }
  const notices = async (): Promise<
    Array<{ metadata: unknown; actor_id: string | null; to: string[] }>
  > =>
    (
      await f.h.db
        .selectFrom('notification_events')
        .select(['metadata', 'actor_id', 'recorded_recipients'])
        .where('source_type', '=', 'parentUnlink')
        .execute()
    ).map(({ recorded_recipients: to, ...row }) => ({
      ...row,
      to: [...(to ?? [])].sort()
    }))
  const users = (...ids: number[]): string[] => ids.map(userIdOfGumbo).sort()
  /** 106 administers the Hawks alone, and 103 Demo Regular alone. */
  const separateAdministrators = async (): Promise<void> => {
    for (const [kind, id, user] of [
      ['team', f.teamA, 106],
      ['division', f.divisionA, 103]
    ] as const)
      await setScopeRoles(
        f.h.db,
        kind,
        id,
        userIdOfGumbo(user),
        { admin: true, flags: [] },
        userIdOfGumbo(101)
      )
  }

  for (const [side, userId, also] of [
    ['the team’s administrator', 106, []],
    ['the division’s administrator', 103, []],
    // Told as the person who acted, and as nothing else.
    ['a site administrator', 105, [105]]
  ] as const)
    it(`ends the division’s management too, for ${side}, and tells both groups’ administrators once`, async () => {
      await separateAdministrators()
      await f.h.db
        .insertInto('games')
        .values({
          id: 'game-before-leaving',
          home_team_id: f.teamA,
          away_team_id: f.teamB,
          division_id: f.divisionA,
          start_at: new Date()
        })
        .execute()
      const game = async (): Promise<unknown> =>
        await f.h.db
          .selectFrom('games')
          .selectAll()
          .where('id', '=', 'game-before-leaving')
          .executeTakeFirst()
      const played = await game()
      expect(await end(f.divisionA, f.teamA, userId)).deep.equals({
        status: 200,
        body: { ok: true }
      })
      const after = await pair(f.divisionA, f.teamA)
      expect(after.managed).equals(undefined)
      expect(after.plays).property('active', false)
      expect(await game()).deep.equals(played)
      expect(await notices()).deep.equals([
        {
          actor_id: userIdOfGumbo(userId),
          metadata: {
            title: 'Parent relationships updated',
            description:
              'Remove Demo Regular as parent of Demo Hawks. Demo Hawks no longer plays in Demo Regular. Rosters, games and results are preserved.'
          },
          to: users(101, 103, 106, ...also)
        }
      ])
      // The division's administrator has no say over the team any more.
      const rename = await f.h.request(
        'PUT',
        `/groups/team/${f.teamA}`,
        { name: 'Demo Hawks' },
        103
      )
      expect(rename.status).equals(403)
    })

  it('refuses to leave the team with no administrator, and changes neither relationship', async () => {
    const made = await f.h.request(
      'POST',
      '/teams',
      {
        name: 'Demo Larks',
        locality: demoLocality,
        parent: { kind: 'division', id: f.standaloneDivision },
        idempotencyKey: 'only-the-divisions'
      },
      103
    )
    expect(made.status).equals(201)
    const { id: larks } = (await made.json()) as { id: string }
    const before = await pair(f.standaloneDivision, larks)
    expect(before.managed).not.equals(undefined)
    expect(before.plays).property('active', true)
    const refused = await end(f.standaloneDivision, larks, 103)
    expect(refused.status).equals(409)
    expect(JSON.stringify(refused.body)).includes(
      'This change leaves the team with no administrator, because its parent link carried their authority. Add a direct administrator to the team first.'
    )
    expect(await pair(f.standaloneDivision, larks)).deep.equals(before)
    expect(await notices()).deep.equals([])
    // With one of its own, it leaves.
    await setScopeRoles(
      f.h.db,
      'team',
      larks,
      userIdOfGumbo(104),
      { admin: true, flags: [] },
      userIdOfGumbo(103)
    )
    expect((await end(f.standaloneDivision, larks, 103)).status).equals(200)
    expect((await notices()).map(notice => notice.to)).deep.equals([
      users(103, 104)
    ])
  })

  it('ends a participation without management alone, telling nobody of a parent', async () => {
    await f.h.db
      .insertInto('division_teams')
      .values({ team_id: f.teamA, division_id: f.divisionB, active: true })
      .execute()
    const managed = await pair(f.divisionA, f.teamA)
    expect((await end(f.divisionB, f.teamA, 102)).status).equals(200)
    expect((await pair(f.divisionB, f.teamA)).plays).property('active', false)
    expect(await pair(f.divisionA, f.teamA)).deep.equals(managed)
    expect(await notices()).deep.equals([])
  })

  it('writes nothing for a team that does not play there, managed or not', async () => {
    // What the upgrade leaves of a team it skips: no route makes it.
    await f.h.db
      .updateTable('division_teams')
      .set({ active: false })
      .where('team_id', '=', f.teamA)
      .where('division_id', '=', f.divisionA)
      .execute()
    const before = await pair(f.divisionA, f.teamA)
    expect(before.managed).not.equals(undefined)
    expect((await end(f.divisionA, f.teamA, 101)).status).equals(200)
    expect(await pair(f.divisionA, f.teamA)).deep.equals(before)
    expect((await end(f.playoffs, f.teamA, 101)).status).equals(200)
    expect(await pair(f.playoffs, f.teamA)).deep.equals({
      managed: undefined,
      plays: undefined
    })
    expect(await notices()).deep.equals([])
  })

  it('takes a managed team that left out of the division’s next build, and no team that is managed without playing', async () => {
    const scheduled = async (): Promise<string[]> =>
      (await schedulingTeams(f.h.db, f.divisionA)).map(team => team.id)
    expect(await scheduled()).deep.equals([f.teamA])
    await f.h.db
      .updateTable('division_teams')
      .set({ active: false })
      .where('team_id', '=', f.teamA)
      .execute()
    expect(await scheduled()).deep.equals([f.teamA])
    await f.h.db
      .updateTable('division_teams')
      .set({ active: true })
      .where('team_id', '=', f.teamA)
      .execute()
    expect((await end(f.divisionA, f.teamA, 101)).status).equals(200)
    expect(await scheduled()).deep.equals([])
  })

  it('reads the same rows in the same statements however much else the node holds', async () => {
    /** The rows of the hierarchy the deferred checks read, run in `trx` now. */
    const checked = async (trx: Kysely<Database>): Promise<number> => {
      const total = async (): Promise<number> =>
        (
          await sql<{ n: number }>`
            select sum(seq_tup_read + coalesce(idx_tup_fetch, 0))::int as n
            from pg_stat_xact_user_tables
            where relname in ('division_team_parents', 'teams', 'divisions')
          `.execute(trx)
        ).rows[0].n
      const before = await total()
      await sql`set constraints all immediate`.execute(trx)
      return (await total()) - before
    }
    /**
     * Each statement's rows, as the pair is ended and then put back. The checks
     * at the commit read none for the end, and some for the link put back.
     */
    const read = async (): Promise<number[]> => {
      const rows: number[] = []
      let ending = false
      const counted = f.h.db.withPlugin({
        transformQuery: args => args.node,
        transformResult: async args => {
          if (ending) rows.push(args.result.rows.length)
          return args.result
        }
      })
      const ids = { teamId: f.teamA, divisionId: f.divisionA }
      await atomic(counted, async trx => {
        ending = true
        await endParticipation(trx, ids, userIdOfGumbo(101))
        ending = false
        expect(await checked(trx)).equals(0)
      })
      await atomic(f.h.db, async trx => {
        await addManagement(trx, [ids])
        expect(await checked(trx)).greaterThan(0)
      })
      return rows
    }
    const small = await read()
    expect(small.length).greaterThan(0)
    const teams = Array.from({ length: 300 }, (_, n) => `tem_elsewhere_${n}`)
    await f.h.db
      .insertInto('teams')
      .values(
        teams.map(id => ({ id, name: `Demo ${id}`, league_id: f.leagueB }))
      )
      .execute()
    await atomic(f.h.db, async trx => {
      await addManagement(
        trx,
        teams.map(teamId => ({ teamId, divisionId: f.divisionB }))
      )
    })
    const people = Array.from({ length: 100 }, (_, n) => 5000 + n)
    await insertFixtureUsers(
      f.h.db,
      people.map(id => ({
        id,
        legacyId: `usr_elsewhere_${id}`,
        display_name: `Demo ${id}`,
        login_enabled: true
      }))
    )
    await f.h.db
      .insertInto('scope_roles')
      .values(
        teams.map((id, n) => ({
          id: `scr_elsewhere_${n}`,
          user_id: userIdOfGumbo(people[n % people.length]),
          scope_type: 'team' as const,
          scope_id: id,
          role: 'admin' as const,
          granted_by: userIdOfGumbo(102)
        }))
      )
      .execute()
    expect(await read()).deep.equals(small)
  })
})
