import { expect } from 'chai'
import { sql } from 'kysely'
import { after, before, describe, it } from 'mocha'

import { makeId } from '../../common/ids'
import { userIdOfGumbo } from '../../common/userId'
import {
  type GuardianFixture,
  guardianFixture
} from '../../test/guardianFixture'
import { insertFixtureUsers } from '../../test/insertFixtureUsers'
import { closeInto, MERGE_LOCK } from '../admin/people'
import { hashToken, makeToken } from '../auth/tokens'
import { lockKeys } from '../db/advisoryLocks'
import { atomic } from '../db/atomic'
import { mergeRoutes } from './merges'

/**
 * Two player records of one child made one, by one person who speaks for
 * both. On `guardianFixture`: Tim Raines guards Alfonso, Ichiro coaches Demo
 * Hawks, Hank Majeski runs Demo Rookies and sees nobody on Demo Hawks, and
 * José Alvarez is a site administrator. Every case adds its own players.
 */
describe('merging two player records', function () {
  this.timeout(120000)

  let f: GuardianFixture
  let next = 400
  /** Whom a merge told: nobody signs in to these records, so nobody. */
  const told: string[] = []

  before(async function () {
    f = await guardianFixture(undefined, undefined, (app, { db }) => {
      app.use(
        '/api/v1',
        mergeRoutes(db, {
          sendMergeCode: async () => undefined,
          sendMerged: async email => {
            told.push(email)
          }
        })
      )
    })
  })
  after(async function () {
    await f?.h.close()
  })

  const link = async (
    guardian: number,
    player: number,
    kind: 'guardian' | 'family' | 'other' = 'guardian'
  ): Promise<void> => {
    await f.h.db
      .insertInto('user_links')
      .values({
        id: makeId('userLink'),
        user_id: userIdOfGumbo(guardian),
        related_user_id: userIdOfGumbo(player),
        kind,
        can_manage: kind === 'guardian',
        created_at: new Date()
      })
      .execute()
  }
  /** A new player on Demo Hawks who cannot sign in, and their guardians. */
  const player = async (...guardians: number[]): Promise<number> => {
    const id = (next += 1)
    await insertFixtureUsers(f.h.db, {
      id,
      display_name: 'Josh Gibson',
      first_name: 'Josh',
      last_name: 'Gibson',
      login_enabled: false
    })
    await f.h.db
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: userIdOfGumbo(id),
        team_id: f.teamA,
        role: 'member',
        is_player: true
      })
      .execute()
    for (const guardian of guardians) await link(guardian, id)
    return id
  }
  const merge = async (
    keep: number,
    close: number,
    by: number | string | null
  ): Promise<number> =>
    (
      await f.h.request(
        'POST',
        '/member-merges',
        {
          keepUserId: userIdOfGumbo(keep),
          closeUserId: userIdOfGumbo(close)
        },
        by
      )
    ).status
  const mergedInto = async (id: number): Promise<string | null> =>
    (
      await f.h.db
        .selectFrom('users')
        .select('merged_into')
        .where('id', '=', userIdOfGumbo(id))
        .executeTakeFirstOrThrow()
    ).merged_into

  it('is done by one guardian of both, with a row in the log for each', async function () {
    const { guardian } = f.people
    const [keep, close] = [await player(guardian), await player(guardian)]
    // An old address of a record nobody signs in to.
    await f.h.db
      .insertInto('user_emails')
      .values({
        id: 'email_record',
        user_id: userIdOfGumbo(close),
        email: 'gibson@example.com',
        is_primary: true,
        verified_at: new Date(),
        source: 'import'
      })
      .execute()
    const answer = await f.h.request(
      'POST',
      '/member-merges',
      { keepUserId: userIdOfGumbo(keep), closeUserId: userIdOfGumbo(close) },
      guardian
    )
    expect(answer.status).equals(200)
    expect(await answer.json()).deep.equals({
      userId: userIdOfGumbo(keep),
      mergedUserId: userIdOfGumbo(close)
    })
    expect(await mergedInto(close)).equals(userIdOfGumbo(keep))
    expect(await mergedInto(keep)).equals(null)
    expect(told).deep.equals([])
    const audit = await f.h.db
      .selectFrom('audit_log')
      .select(['entity_id', 'actor_user_id'])
      .where('entity_id', 'in', [userIdOfGumbo(keep), userIdOfGumbo(close)])
      .execute()
    expect(audit).have.deep.members(
      [keep, close].map(id => ({
        entity_id: userIdOfGumbo(id),
        actor_user_id: userIdOfGumbo(guardian)
      }))
    )
    const rows = await f.h.db
      .selectFrom('memberships')
      .select('user_id')
      .where('user_id', 'in', [userIdOfGumbo(keep), userIdOfGumbo(close)])
      .execute()
    expect(rows).deep.equals([{ user_id: userIdOfGumbo(keep) }])
  })

  it('is done by one coach of both while neither has a guardian', async function () {
    const [keep, close] = [await player(), await player()]
    expect(await merge(keep, close, f.people.teamCoach)).equals(200)
    expect(await mergedInto(close)).equals(userIdOfGumbo(keep))
  })

  it('is refused to a guardian of one, and to a coach once either has a guardian', async function () {
    const { guardian, siteAdmin, teamCoach } = f.people
    const [guarded, other] = [await player(guardian), await player()]
    for (const [keep, close] of [
      [guarded, other],
      [other, guarded]
    ])
      for (const by of [guardian, teamCoach])
        expect(await merge(keep, close, by), `${keep} ${by}`).equals(403)
    expect(await mergedInto(guarded)).equals(null)
    expect(await mergedInto(other)).equals(null)
    // Nobody but a site administrator speaks for both of these.
    expect(await merge(guarded, other, siteAdmin)).equals(200)
    expect(await mergedInto(other)).equals(userIdOfGumbo(guarded))
  })

  it('is refused to a guardian of one who coaches the other, either way round', async function () {
    const { siteAdmin, teamCoach } = f.people
    const [own, coached] = [await player(teamCoach), await player()]
    // The coach alone speaks for each of the two, but not in one way.
    expect(await merge(own, coached, teamCoach)).equals(403)
    expect(await merge(coached, own, teamCoach)).equals(403)
    expect(await mergedInto(own)).equals(null)
    expect(await mergedInto(coached)).equals(null)
    expect(await merge(coached, own, siteAdmin)).equals(200)
  })

  it('is refused for a player the caller cannot see, or nobody', async function () {
    const [keep, close] = [await player(), await player()]
    expect(await merge(keep, close, f.people.oneTeam)).equals(404)
    expect(await merge(keep, 999, f.people.siteAdmin)).equals(404)
    // Sees the team, and speaks for nobody on it.
    expect(await merge(keep, close, f.people.scorekeeper)).equals(403)
    expect(await merge(keep, close, null)).equals(401)
    const bad = await f.h.request(
      'POST',
      '/member-merges',
      { keepUserId: userIdOfGumbo(keep) },
      f.people.teamCoach
    )
    expect(bad.status).equals(400)
    expect(await mergedInto(close)).equals(null)
  })

  it('is refused for one record twice, one merged before, and one that signs in', async function () {
    const { siteAdmin, teamCoach } = f.people
    const [keep, close, third] = [
      await player(),
      await player(),
      await player()
    ]
    expect(await merge(keep, keep, teamCoach)).equals(409)
    expect(await merge(keep, close, teamCoach)).equals(200)
    // Already one person, either way round, and with a third.
    expect(await merge(keep, close, teamCoach)).equals(409)
    expect(await merge(close, keep, teamCoach)).equals(409)
    expect(await merge(close, third, teamCoach)).equals(409)
    expect(await merge(third, close, teamCoach)).equals(409)
    // A coach who signs in is no player record.
    expect(await merge(third, teamCoach, siteAdmin)).equals(409)
    expect(await merge(teamCoach, third, siteAdmin)).equals(409)
    expect(await mergedInto(third)).equals(null)
  })

  it('is refused to a machine token', async function () {
    const machine = makeToken()
    await f.h.db
      .insertInto('api_tokens')
      .values({
        id: makeId('apiToken'),
        user_id: userIdOfGumbo(f.people.siteAdmin),
        label: 'Distributor',
        token_hash: hashToken(machine)
      })
      .execute()
    const [keep, close] = [await player(), await player()]
    expect(await merge(keep, close, machine)).equals(403)
    expect(await mergedInto(close)).equals(null)
  })

  /**
   * Starts a merge while the merge lock is held, so it has passed its first
   * check and waits; does `meanwhile`; and lets it go on.
   */
  const overtaken = async (
    work: () => Promise<number>,
    meanwhile: (
      trx: Parameters<Parameters<typeof atomic>[1]>[0]
    ) => Promise<void>
  ): Promise<number> => {
    let answered: Promise<number> | undefined
    await atomic(f.h.db, async trx => {
      // Every key a merge takes, so `meanwhile` may merge too.
      await lockKeys(trx, [
        'creation:parent-graph',
        'node:administration',
        MERGE_LOCK
      ])
      answered = work()
      let waiting = false
      for (let attempt = 0; attempt < 500 && !waiting; attempt += 1) {
        const { rows } = await sql<{ waiting: boolean }>`
          select exists(select 1 from pg_locks
            where locktype = 'advisory' and not granted
              and database = (select oid from pg_database
                where datname = current_database())) as waiting`.execute(f.h.db)
        waiting = rows[0].waiting
        if (!waiting) await new Promise(resolve => setTimeout(resolve, 10))
      }
      expect(waiting).equals(true)
      await meanwhile(trx)
    })
    if (answered == null) throw new Error('The merge never started')
    return await answered
  }

  it('asks again under the lock: a new guardian, or another merge, refuses it', async function () {
    const { guardian, teamCoach } = f.people
    const [keep, close] = [await player(), await player()]
    expect(
      await overtaken(
        async () => await merge(keep, close, teamCoach),
        async () => {
          await link(guardian, close)
        }
      )
    ).equals(403)
    expect(await mergedInto(close)).equals(null)

    // Made a guardian of one of them meanwhile, the coach still speaks for
    // each, but no longer in one way.
    const [mine, theirs] = [await player(), await player()]
    expect(
      await overtaken(
        async () => await merge(mine, theirs, teamCoach),
        async () => {
          await link(teamCoach, mine)
        }
      )
    ).equals(403)
    expect(await mergedInto(theirs)).equals(null)

    const [first, second, third] = [
      await player(),
      await player(),
      await player()
    ]
    expect(
      await overtaken(
        async () => await merge(first, second, teamCoach),
        async trx => {
          await closeInto(trx, userIdOfGumbo(second), userIdOfGumbo(third))
        }
      )
    ).equals(409)
    expect(await mergedInto(second)).equals(userIdOfGumbo(third))
  })

  it('is refused for the record of a guardian and that of their player', async function () {
    const { siteAdmin, teamCoach } = f.people
    for (const kind of ['guardian', 'family'] as const) {
      // A parent with no address, who plays on the team too.
      const [parent, child] = [await player(), await player()]
      await link(parent, child, kind)
      for (const by of [teamCoach, siteAdmin])
        for (const [keep, close] of [
          [parent, child],
          [child, parent]
        ]) {
          const refused = await f.h.request(
            'POST',
            '/member-merges',
            {
              keepUserId: userIdOfGumbo(keep),
              closeUserId: userIdOfGumbo(close)
            },
            by
          )
          expect(refused.status, `${kind}, by ${by}`).equals(409)
          expect(
            ((await refused.json()) as { message: string }).message
          ).includes('A guardian and their player are two people')
          expect(await mergedInto(close)).equals(null)
        }
    }
    const [one, other] = [await player(), await player()]
    await link(one, other, 'other')
    expect(await merge(one, other, teamCoach)).equals(200)

    // Linked while the merge waits for its lock.
    const [parent, child] = [await player(), await player()]
    expect(
      await overtaken(
        async () => await merge(child, parent, teamCoach),
        async () => {
          await link(parent, child)
        }
      )
    ).equals(409)
    expect(await mergedInto(parent)).equals(null)
  })

  it('merges once when it is asked twice at once', async function () {
    const { teamCoach } = f.people
    const [one, other] = [await player(), await player()]
    const answers = await Promise.all([
      merge(one, other, teamCoach),
      merge(other, one, teamCoach)
    ])
    expect(answers.sort((a, b) => a - b)).deep.equals([200, 409])
    const open = [await mergedInto(one), await mergedInto(other)]
    expect(open.filter(into => into == null)).length(1)
  })
})
