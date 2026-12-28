import { expect } from 'chai'
import { sql } from 'kysely'
import { afterEach, beforeEach, describe, it } from 'mocha'

import {
  API_KEY_AREAS,
  type ApiKeyPermission,
  asApiKey
} from '../../common/apiKeys'
import { makeId } from '../../common/ids'
import { userIdOfGumbo } from '../../common/userId'
import { type AccountHarness, accountHarness } from '../../test/accountHarness'
import { closeInto, MERGE_LOCK } from '../admin/people'
import { hashToken, makeToken } from '../auth/tokens'
import { lockKeys } from '../db/advisoryLocks'
import { accountMailKey, deliverAccountMail } from '../email/accountMail'
import { TESS_HEADER } from '../middleware/withAuth'
import { apiKeyRoutes } from './apiKeys'
import { followRoutes } from './follows'
import { mergeRoutes } from './merges'

const RUTH = userIdOfGumbo(101)
const GEHRIG = userIdOfGumbo(102)
const EVERYTHING = API_KEY_AREAS.flatMap((area): ApiKeyPermission[] => [
  `${area}:read`,
  `${area}:write`
])

/**
 * One person merging another account of theirs into their own. Babe Ruth
 * (101, alex@example.com) plays on Demo Hawks and does the merging; Lou
 * Gehrig (102, casey@example.com) is the account that closes.
 */
describe('merging your own accounts', function () {
  this.timeout(60000)

  let h: AccountHarness
  /** The merge codes mailed, by address. */
  let codes: Map<string, string>
  /** Which account's owner a merge told, and where, and what mail logged. */
  let told: string[]
  let mailLog: string[]
  /** The account whose notice the relay refuses. */
  let mailFails: 'closed' | 'kept' | undefined

  beforeEach(async function () {
    codes = new Map()
    told = []
    mailLog = []
    mailFails = undefined
    h = await accountHarness(
      undefined,
      undefined,
      undefined,
      (app, { db, media }) => {
        app.use('/api/v1', apiKeyRoutes(db, { sessionSecret: 'merge-test' }))
        app.use('/api/v1', followRoutes(db, media))
        app.use(
          '/api/v1',
          mergeRoutes(db, {
            sendMergeCode: async (email, code) => {
              codes.set(email, code)
            },
            // As the server sends it.
            sendMerged: async (email, account) => {
              await deliverAccountMail(
                db,
                email,
                async () => {
                  told.push(`${account} ${email}`)
                  if (mailFails === account)
                    throw new Error('The relay is down')
                },
                { log: line => mailLog.push(line) }
              )
            }
          })
        )
      }
    )
  })
  afterEach(async function () {
    await h?.close()
  })

  const keyFor = async (
    person: number,
    permissions = EVERYTHING
  ): Promise<string> => {
    const made = await h.request(
      'POST',
      '/me/api-keys',
      { name: 'Merge', permissions },
      person
    )
    expect(made.status).equals(201)
    return asApiKey(await made.json()).secret ?? ''
  }
  const codeFor = async (email: string): Promise<string> => {
    codes.delete(email)
    const asked = await h.request('POST', '/me/merges/codes', { email })
    expect(asked.status).equals(204)
    // The mail goes out after the answer.
    for (let wait = 0; wait < 200 && !codes.has(email); wait += 1)
      await new Promise(resolve => setTimeout(resolve, 25))
    const code = codes.get(email)
    if (code == null) throw new Error('No merge code was sent')
    return code
  }
  const merge = async (
    body: unknown,
    user: number | string = 101
  ): Promise<number> =>
    (await h.request('POST', '/me/merges', body, user)).status
  const mergedInto = async (userId: string): Promise<string | null> =>
    (
      await h.db
        .selectFrom('users')
        .select('merged_into')
        .where('id', '=', userId)
        .executeTakeFirstOrThrow()
    ).merged_into
  const change = async (values: Record<string, unknown>): Promise<void> => {
    await h.db
      .updateTable('users')
      .set(values)
      .where('id', '=', GEHRIG)
      .execute()
  }
  const team = async (id: string): Promise<void> => {
    await h.db.insertInto('teams').values({ id, name: id }).execute()
  }
  const grant = async (
    user: string,
    team: string,
    role: 'admin' | 'coach' | 'scorekeeper',
    head = false
  ): Promise<void> => {
    await h.db
      .insertInto('scope_roles')
      .values({
        id: makeId('scopeRole'),
        user_id: user,
        scope_type: 'team',
        scope_id: team,
        role,
        is_head_coach: head,
        granted_by: null
      })
      .execute()
  }
  const join = async (
    user: string,
    team: string,
    role: 'owner' | 'member',
    player: boolean
  ): Promise<void> => {
    await h.db
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: user,
        team_id: team,
        role,
        is_player: player
      })
      .execute()
  }
  /** `role team`, with a star for the head coach. */
  const roles = async (user: string): Promise<string[]> =>
    (
      await h.db
        .selectFrom('scope_roles')
        .select(['role', 'scope_id', 'is_head_coach'])
        .where('user_id', '=', user)
        .execute()
    )
      .map(row => `${row.role} ${row.scope_id}${row.is_head_coach ? ' *' : ''}`)
      .sort()

  it('merges by a full-access key: the caller stays, and what the other had is theirs', async function () {
    await team('tem_other')
    await join(GEHRIG, 'tem_other', 'member', true)
    const key = await keyFor(102)
    const answer = await h.request('POST', '/me/merges', { apiKey: key })
    expect(answer.status).equals(200)
    expect(await answer.json()).deep.equals({
      userId: RUTH,
      mergedUserId: GEHRIG
    })
    expect(await mergedInto(GEHRIG)).equals(RUTH)
    expect(await mergedInto(RUTH)).equals(null)
    const teams = await h.db
      .selectFrom('memberships')
      .select('team_id')
      .where('user_id', '=', RUTH)
      .orderBy('team_id')
      .execute()
    expect(teams.map(row => row.team_id)).deep.equals([
      'tem_account',
      'tem_other'
    ])

    // The closed account's session and key end; the caller's session does not.
    expect(
      (await h.request('GET', '/me/account', undefined, 102)).status
    ).equals(401)
    expect(
      (await h.request('GET', '/me/account', undefined, key)).status
    ).equals(401)
    expect((await h.request('GET', '/me/account')).status).equals(200)

    const audit = await h.db
      .selectFrom('audit_log')
      .selectAll()
      .where('entity_type', '=', 'user')
      .where('entity_id', 'in', [RUTH, GEHRIG])
      .execute()
    expect(audit.map(row => row.entity_id)).have.members([RUTH, GEHRIG])
    expect(audit.map(row => row.actor_user_id)).deep.equals([RUTH, RUTH])
    // Those two and no third: the middleware, which would name no entity,
    // writes after the answer, so its row is given time to land.
    await new Promise(resolve => setTimeout(resolve, 100))
    const written = await h.db
      .selectFrom('audit_log')
      .select('id')
      .where('path', '=', '/api/v1/me/merges')
      .execute()
    expect(written).length(2)
    expect(JSON.stringify(audit)).not.includes(key)
  })

  it('merges by a code sent to the other address, and that address then signs in to the caller', async function () {
    const code = await codeFor('casey@example.com')
    expect(code).matches(/^\d{6}$/)
    expect(await merge({ email: 'Casey@Example.com', code })).equals(200)
    expect(await mergedInto(GEHRIG)).equals(RUTH)
    const audit = await h.db.selectFrom('audit_log').selectAll().execute()
    expect(JSON.stringify(audit)).not.includes(code)

    await h.request(
      'POST',
      '/auth/email-code',
      { email: 'casey@example.com' },
      null
    )
    const signedIn = await h.request(
      'POST',
      '/auth/email-code/verify',
      { email: 'casey@example.com', code: h.mail.get('casey@example.com') },
      null
    )
    expect(signedIn.status).equals(200)
    expect(JSON.stringify(await signedIn.json())).includes(RUTH)
    // Spent.
    expect(await merge({ email: 'casey@example.com', code })).equals(403)
  })

  it('lets a key with merge write do it, and no other key', async function () {
    const other = await keyFor(102)
    const reader = await keyFor(101, ['merge:read', 'account:write'])
    expect(await merge({ apiKey: other }, reader)).equals(403)
    expect(await mergedInto(GEHRIG)).equals(null)
    const writer = await keyFor(101, ['merge:write'])
    expect(await merge({ apiKey: other }, writer)).equals(200)
    expect(await mergedInto(GEHRIG)).equals(RUTH)
  })

  it('carries every role over', async function () {
    for (const id of ['tem_head', 'tem_both', 'tem_sole']) await team(id)
    await grant(GEHRIG, 'tem_head', 'coach', true)
    await grant(GEHRIG, 'tem_head', 'scorekeeper')
    await grant(RUTH, 'tem_both', 'coach')
    await grant(GEHRIG, 'tem_both', 'coach', true)
    // The only administrator it has.
    await grant(GEHRIG, 'tem_sole', 'admin')
    // Owns the team the caller only plays on.
    await join(GEHRIG, 'tem_account', 'owner', false)

    expect(await merge({ apiKey: await keyFor(102) })).equals(200)
    expect(await roles(RUTH)).deep.equals([
      'admin tem_account',
      'admin tem_sole',
      'coach tem_both *',
      'coach tem_head *',
      'scorekeeper tem_head'
    ])
    expect(await roles(GEHRIG)).deep.equals([])
    const members = await h.db
      .selectFrom('memberships')
      .select(['user_id', 'role'])
      .where('team_id', '=', 'tem_account')
      .execute()
    expect(members).deep.equals([{ user_id: RUTH, role: 'member' }])
  })

  it('moves every follow, of a team, a division or a league, once each', async function () {
    await team('tem_other')
    type Kind = 'league' | 'division' | 'team'
    const follow = (
      userId: string,
      kind: Kind,
      groupId: string,
      day: string
    ): {
      user_id: string
      group_type: Kind
      group_id: string
      created_at: Date
    } => ({
      user_id: userId,
      group_type: kind,
      group_id: groupId,
      created_at: new Date(day)
    })
    await h.db
      .insertInto('follows')
      .values([
        follow(GEHRIG, 'team', 'tem_other', '2026-01-01'),
        follow(GEHRIG, 'division', 'sea_other', '2026-01-02'),
        follow(GEHRIG, 'league', 'lge_other', '2026-01-03'),
        // Both follow this one, and the caller's own stays.
        follow(GEHRIG, 'league', 'lge_both', '2026-01-04'),
        follow(RUTH, 'league', 'lge_both', '2026-02-04')
      ])
      .execute()
    expect(await merge({ apiKey: await keyFor(102) })).equals(200)
    expect(
      await h.db
        .selectFrom('follows')
        .selectAll()
        .where('user_id', 'in', [RUTH, GEHRIG])
        .orderBy('created_at')
        .execute()
    ).deep.equals([
      follow(RUTH, 'team', 'tem_other', '2026-01-01'),
      follow(RUTH, 'division', 'sea_other', '2026-01-02'),
      follow(RUTH, 'league', 'lge_other', '2026-01-03'),
      follow(RUTH, 'league', 'lge_both', '2026-02-04')
    ])
  })

  it('leaves an operator’s merge carrying no role', async function () {
    await team('tem_head')
    await grant(GEHRIG, 'tem_head', 'coach', true)
    expect((await closeInto(h.db, GEHRIG, RUTH)).closed).equals(true)
    expect(await roles(RUTH)).deep.equals([])
  })

  it('takes no key that is partial, revoked, unknown or the caller’s own', async function () {
    const partial = await keyFor(
      102,
      EVERYTHING.filter(held => held !== 'sponsor:write')
    )
    const revoked = await keyFor(102)
    await h.db
      .updateTable('user_api_keys')
      .set({ revoked_at: new Date() })
      .where('token_hash', '=', hashToken(revoked))
      .execute()
    for (const apiKey of [partial, revoked, 'tsk_unknown', 'something', ''])
      expect(await merge({ apiKey })).equals(403)
    expect(await merge({ apiKey: await keyFor(101) })).equals(409)
    expect(await merge({})).equals(400)
    expect(await mergedInto(GEHRIG)).equals(null)
  })

  it('takes no code that is wrong, expired, guessed at five times or for signing in', async function () {
    const email = 'casey@example.com'
    const wrong = (code: string): string => (code === '000000' ? '1' : '000000')

    const expired = await codeFor(email)
    await h.db
      .updateTable('email_codes')
      .set({ expires_at: new Date(Date.now() - 1000) })
      .where('purpose', '=', 'merge')
      .execute()
    expect(await merge({ email, code: expired })).equals(403)

    const guessed = await codeFor(email)
    for (let guess = 0; guess < 5; guess += 1)
      expect(await merge({ email, code: wrong(guessed) })).equals(403)
    expect(await merge({ email, code: guessed })).equals(403)

    await h.request('POST', '/auth/email-code', { email }, null)
    expect(await merge({ email, code: h.mail.get(email) })).equals(403)
    await h.resetLimits()
    const mergeCode = await codeFor(email)
    const signIn = await h.request(
      'POST',
      '/auth/email-code/verify',
      { email, code: mergeCode },
      null
    )
    expect(signIn.status).not.equals(200)
    expect(await mergedInto(GEHRIG)).equals(null)
    // Neither try used it up.
    expect(await merge({ email, code: mergeCode })).equals(200)
  })

  it('refuses a site administrator, a child, and an account closed or merged, and keeps the code', async function () {
    const email = 'casey@example.com'
    const code = await codeFor(email)
    const year = new Date().getFullYear()
    for (const [values, back, status] of [
      [{ is_admin: true }, { is_admin: false }, 403],
      [
        { birth_year: year - 8, birth_month: 1 },
        { birth_year: null, birth_month: null },
        403
      ],
      [{ disabled_at: new Date() }, { disabled_at: null }, 409]
    ] as const) {
      await change(values)
      expect(await merge({ email, code }), JSON.stringify(values)).equals(
        status
      )
      await change(back)
    }
    expect(await merge({ email, code })).equals(200)
  })

  /** Gives an account a birth month that makes them so many years old. */
  const aged = async (user: string, years: number | null): Promise<void> => {
    await h.db
      .updateTable('users')
      .set({
        birth_year: years == null ? null : new Date().getFullYear() - years,
        birth_month: years == null ? null : 1
      })
      .where('id', '=', user)
      .execute()
  }
  /** A `user_links` row, from Lou Gehrig unless said: whom he is guardian of. */
  const guards = async (
    child: string,
    kind: 'guardian' | 'family' | 'other',
    by = GEHRIG
  ): Promise<string> => {
    const id = makeId('userLink')
    await h.db
      .insertInto('user_links')
      .values({
        id,
        user_id: by,
        related_user_id: child,
        kind,
        can_manage: kind === 'guardian'
      })
      .execute()
    return id
  }
  const player = async (id: number): Promise<string> => {
    const user = userIdOfGumbo(id)
    await h.db
      .insertInto('users')
      .values({ id: user, display_name: 'Jackie Robinson' })
      .execute()
    return user
  }

  it('merges nothing into the account of somebody under 13, and keeps the code', async function () {
    await team('tem_other')
    await grant(GEHRIG, 'tem_other', 'coach', true)
    const child = await player(103)
    const link = await guards(child, 'guardian')
    const email = 'casey@example.com'
    const code = await codeFor(email)
    const apiKey = await keyFor(102)
    await aged(RUTH, 8)
    for (const [who, years] of [
      ['an adult', 40],
      ['somebody of an unknown age', null]
    ] as const) {
      await aged(GEHRIG, years)
      expect(await merge({ email, code }), who).equals(403)
      expect(await merge({ apiKey }), who).equals(403)
    }
    expect(await mergedInto(GEHRIG)).equals(null)
    expect(await roles(GEHRIG)).deep.equals(['coach tem_other *'])
    expect(await roles(RUTH)).deep.equals([])
    // A proof that opens nothing hears what everybody hears.
    const answers = await Promise.all(
      ['tsk_unknown', apiKey].map(async key => {
        const refused = await h.request('POST', '/me/merges', { apiKey: key })
        return ((await refused.json()) as { message: string }).message
      })
    )
    expect(answers[0]).includes('That does not open another account')
    expect(answers[1]).includes('under 13')

    // The same code, once the caller is 15 and nobody's guardian would close.
    await h.db.deleteFrom('user_links').where('id', '=', link).execute()
    await guards(child, 'other')
    await aged(RUTH, 15)
    expect(await merge({ email, code })).equals(200)
  })

  it('merges a guardian into an adult or an unknown age, and never into somebody 13 to 17', async function () {
    const email = 'casey@example.com'
    const code = await codeFor(email)
    const child = await player(103)
    await aged(RUTH, 15)
    for (const [kind, of] of [
      ['guardian', child],
      ['family', child],
      // The caller's own guardian.
      ['guardian', RUTH]
    ] as const) {
      const link = await guards(of, kind)
      expect(await merge({ email, code }), `${kind} of ${of}`).equals(403)
      expect(await mergedInto(GEHRIG)).equals(null)
      await h.db.deleteFrom('user_links').where('id', '=', link).execute()
    }
    await guards(child, 'guardian')
    await aged(RUTH, null)
    expect(await merge({ email, code })).equals(200)
    expect(await mergedInto(GEHRIG)).equals(RUTH)
  })

  it('merges a guardian into an adult', async function () {
    await guards(await player(103), 'guardian')
    await aged(RUTH, 40)
    expect(await merge({ apiKey: await keyFor(102) })).equals(200)
  })

  it('never makes a guardian and their player one account, whichever would stay, and keeps the code', async function () {
    const email = 'casey@example.com'
    const code = await codeFor(email)
    const words = 'A guardian and their player are two people'
    const under18 = 'The account of somebody under 18 cannot take over'
    for (const kind of ['guardian', 'family'] as const)
      for (const [by, child, years, status, says] of [
        // The caller's child would close.
        [RUTH, GEHRIG, null, 409, words],
        [RUTH, GEHRIG, 15, 409, words],
        // The caller's own guardian would. An age that refuses answers first.
        [GEHRIG, RUTH, null, 409, words],
        [GEHRIG, RUTH, 15, 403, under18],
        // Grown up since, and still two people.
        [GEHRIG, RUTH, 40, 409, words]
      ] as const) {
        const link = await guards(child, kind, by)
        await aged(child, years)
        const refused = await h.request('POST', '/me/merges', { email, code })
        const what = `${kind} ${by} of ${child}, ${years}`
        expect(refused.status, what).equals(status)
        expect(
          ((await refused.json()) as { message: string }).message,
          what
        ).includes(says)
        await aged(child, null)
        await h.db.deleteFrom('user_links').where('id', '=', link).execute()
      }
    expect(await mergedInto(GEHRIG)).equals(null)
    expect(await mergedInto(RUTH)).equals(null)
    expect(
      (await h.request('GET', '/me/account', undefined, 102)).status
    ).equals(200)

    // Any other tie refuses nothing, and the code is still good.
    await guards(GEHRIG, 'other', RUTH)
    await guards(RUTH, 'other')
    expect(await merge({ email, code })).equals(200)
    expect(await mergedInto(GEHRIG)).equals(RUTH)
  })

  /** Merges Lou Gehrig, doing `meanwhile` while the merge waits for its lock. */
  const overtaken = async (meanwhile: () => Promise<void>): Promise<number> => {
    const apiKey = await keyFor(102)
    let merging: Promise<number> | undefined
    await h.db.transaction().execute(async trx => {
      await lockKeys(trx, [MERGE_LOCK])
      merging = merge({ apiKey })
      // It has asked once, and waits for its turn.
      const waits = async (): Promise<boolean> =>
        (
          await sql`select 1 from pg_locks where locktype = 'advisory'
            and not granted and database =
              (select oid from pg_database where datname = current_database())`.execute(
            h.db
          )
        ).rows.length > 0
      for (let wait = 0; wait < 200 && !(await waits()); wait += 1)
        await new Promise(resolve => setTimeout(resolve, 25))
      expect(await waits()).equals(true)
      await meanwhile()
    })
    if (merging == null) throw new Error('The merge never started')
    return await merging
  }

  it('asks the caller’s age again under the locks', async function () {
    const status = await overtaken(async () => {
      await aged(RUTH, 8)
    })
    expect(status).equals(403)
    expect(await mergedInto(GEHRIG)).equals(null)
  })

  it('asks again under the locks whether one guards the other', async function () {
    for (const [by, child] of [
      [RUTH, GEHRIG],
      [GEHRIG, RUTH]
    ]) {
      let link = ''
      const status = await overtaken(async () => {
        link = await guards(child, 'guardian', by)
      })
      expect(status, `${by} of ${child}`).equals(409)
      expect(await mergedInto(GEHRIG)).equals(null)
      await h.db.deleteFrom('user_links').where('id', '=', link).execute()
    }
    expect(await merge({ apiKey: await keyFor(102) })).equals(200)
  })

  /** The node's account mail, on, off, or never set. */
  const accountMail = async (value: boolean | null): Promise<void> => {
    await h.db
      .deleteFrom('system_settings')
      .where('key', '=', accountMailKey)
      .execute()
    if (value != null)
      await h.db
        .insertInto('system_settings')
        .values({ key: accountMailKey, value, updated_by: null })
        .execute()
  }
  /** One more account that signs in with `email`. */
  const account = async (
    id: number,
    email: string,
    verified: boolean
  ): Promise<void> => {
    const user = await player(id)
    await h.db
      .insertInto('user_emails')
      .values({
        id: `email_${id}`,
        user_id: user,
        email,
        is_primary: true,
        verified_at: verified ? new Date() : null,
        source: 'manual'
      })
      .execute()
    await h.db
      .updateTable('users')
      .set({ login_enabled: true })
      .where('id', '=', user)
      .execute()
  }
  /** The notice goes out after the answer. */
  const until = async (done: () => boolean): Promise<void> => {
    for (let wait = 0; wait < 200 && !done(); wait += 1)
      await new Promise(resolve => setTimeout(resolve, 25))
    expect(done()).equals(true)
  }

  for (const by of ['apiKey', 'code'] as const)
    it(`tells each account’s owner once, at its verified primary address, when merged by ${by}`, async function () {
      await accountMail(true)
      // An older address too, which is not the one to write to.
      await h.db
        .insertInto('user_emails')
        .values({
          id: 'email_older',
          user_id: GEHRIG,
          email: 'lou@example.com',
          is_primary: false,
          verified_at: new Date(),
          created_at: new Date('2020-01-01'),
          source: 'manual'
        })
        .execute()
      const proof =
        by === 'apiKey'
          ? { apiKey: await keyFor(102) }
          : { email: 'lou@example.com', code: await codeFor('lou@example.com') }

      // Refused, so nobody is told.
      await change({ is_admin: true })
      expect(await merge(proof)).equals(403)
      await change({ is_admin: false })
      expect(await merge({ apiKey: 'tsk_unknown' })).equals(403)

      expect(await merge(proof)).equals(200)
      await until(() => told.length > 1)
      expect(told).deep.equals([
        'closed casey@example.com',
        'kept alex@example.com'
      ])
      expect(mailLog).deep.equals([])
    })

  it('tells nobody while account mail is off or was never set', async function () {
    await account(104, 'satchel@example.com', true)
    for (const [email, setting] of [
      ['casey@example.com', false],
      ['satchel@example.com', null]
    ] as const) {
      await accountMail(setting)
      const code = await codeFor(email)
      mailLog = []
      expect(await merge({ email, code })).equals(200)
      await until(() => mailLog.length > 1)
      expect(mailLog).deep.equals([
        `account mail is off; not sent to ${email}`,
        'account mail is off; not sent to alex@example.com'
      ])
    }
    expect(told).deep.equals([])
  })

  it('tells nobody at an address nobody has verified', async function () {
    await accountMail(true)
    await account(105, 'josh@example.com', false)
    const code = await codeFor('josh@example.com')
    expect(await merge({ email: 'josh@example.com', code })).equals(200)
    await until(() => told.length > 0)
    expect(told).deep.equals(['kept alex@example.com'])

    // Nor the one that stays, whose only verified address is then the other's.
    await h.db
      .updateTable('user_emails')
      .set({ verified_at: null })
      .where('user_id', '=', RUTH)
      .execute()
    told = []
    expect(await merge({ apiKey: await keyFor(102) })).equals(200)
    // A later merge's notice is out, so an earlier one's would be.
    await account(106, 'gibson@example.com', true)
    const later = await codeFor('gibson@example.com')
    expect(await merge({ email: 'gibson@example.com', code: later })).equals(
      200
    )
    await until(() => told.length > 1)
    expect(told.slice(0, 2)).deep.equals([
      'closed casey@example.com',
      'closed gibson@example.com'
    ])
  })

  for (const failing of ['closed', 'kept'] as const)
    it(`merges all the same, and tells the other owner, when the ${failing} account’s notice cannot be sent`, async function () {
      await accountMail(true)
      mailFails = failing
      const logged: unknown[][] = []
      const error = console.error
      console.error = (...args: unknown[]) => {
        logged.push(args)
      }
      try {
        const apiKey = await keyFor(102)
        const answer = await h.request('POST', '/me/merges', { apiKey })
        expect(answer.status).equals(200)
        expect(await answer.json()).deep.equals({
          userId: RUTH,
          mergedUserId: GEHRIG
        })
        await until(() => logged.length > 0 && told.length > 1)
        expect(logged).length(1)
        expect(logged[0]?.[0]).equals('a merge notice was not sent')
        expect(String(logged[0]?.[1])).not.includes(apiKey)
      } finally {
        console.error = error
      }
      expect(told).deep.equals([
        'closed casey@example.com',
        'kept alex@example.com'
      ])
      expect(await mergedInto(GEHRIG)).equals(RUTH)
    })

  it('refuses two people who play for opposing teams of a game, and changes nothing', async function () {
    await team('tem_other')
    await join(GEHRIG, 'tem_other', 'member', true)
    await grant(GEHRIG, 'tem_other', 'coach', true)
    await h.db
      .insertInto('games')
      .values({
        id: 'gam_opposing',
        home_team_id: 'tem_account',
        away_team_id: 'tem_other',
        start_at: new Date('2026-06-01T17:00:00Z')
      })
      .execute()
    const email = 'casey@example.com'
    const code = await codeFor(email)
    const answer = await h.request('POST', '/me/merges', { email, code })
    expect(answer.status).equals(409)
    expect(
      ((await answer.json()) as { details: { gameId: string } }).details.gameId
    ).equals('gam_opposing')
    expect(await mergedInto(GEHRIG)).equals(null)
    expect(await roles(GEHRIG)).deep.equals(['coach tem_other *'])
    expect(await roles(RUTH)).deep.equals([])

    await h.db.deleteFrom('games').where('id', '=', 'gam_opposing').execute()
    expect(await merge({ email, code })).equals(200)
  })

  it('refuses a machine token and nobody, and lets Tess merge for the person', async function () {
    const machine = makeToken()
    await h.db
      .insertInto('api_tokens')
      .values({
        id: makeId('apiToken'),
        user_id: RUTH,
        label: 'Distributor',
        token_hash: hashToken(machine)
      })
      .execute()
    const apiKey = await keyFor(102)
    const email = 'casey@example.com'
    for (const [route, body] of [
      ['/me/merges', { apiKey }],
      ['/me/merges/codes', { email }]
    ] as const) {
      expect((await h.request('POST', route, body, machine)).status).equals(403)
      expect((await h.request('POST', route, body, null)).status).equals(401)
    }
    expect(await mergedInto(GEHRIG)).equals(null)
    expect([...codes]).deep.equals([])

    const asTess = async (route: string, body: unknown): Promise<number> =>
      (
        await fetch(`${h.origin}/api/v1${route}`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${h.tokens.get(101)}`,
            'content-type': 'application/json',
            [TESS_HEADER]: '1'
          },
          body: JSON.stringify(body)
        })
      ).status
    expect(await asTess('/me/merges/codes', { email })).equals(204)
    expect(await asTess('/me/merges', { apiKey })).equals(200)
    expect(await mergedInto(GEHRIG)).equals(RUTH)
  })

  it('answers an address nobody has like any other, and sends nothing', async function () {
    const asked = await h.request('POST', '/me/merges/codes', {
      email: 'nobody@example.com'
    })
    expect(asked.status).equals(204)
    expect(await asked.text()).equals('')
    // By the time a later request's mail is out, an earlier one's would be.
    await codeFor('casey@example.com')
    expect([...codes.keys()]).deep.equals(['casey@example.com'])
    expect(
      (await h.request('POST', '/me/merges/codes', { email: 'nobody' })).status
    ).equals(400)
  })

  it('limits the codes asked for and the proofs that open nothing', async function () {
    const email = 'nobody@example.com'
    const ask = async (user: number): Promise<number> =>
      (await h.request('POST', '/me/merges/codes', { email }, user)).status
    for (let time = 0; time < 5; time += 1) expect(await ask(101)).equals(204)
    // For one address, whoever asks.
    expect(await ask(101)).equals(429)
    expect(await ask(102)).equals(429)

    for (let time = 0; time < 10; time += 1)
      expect(await merge({ apiKey: 'tsk_unknown' })).equals(403)
    expect(await merge({ apiKey: await keyFor(102) })).equals(429)
    expect(await mergedInto(GEHRIG)).equals(null)
  })

  it('keeps one account open when each merges the other at once', async function () {
    const [ruths, gehrigs] = [await keyFor(101), await keyFor(102)]
    const statuses = await Promise.all([
      merge({ apiKey: gehrigs }, 101),
      merge({ apiKey: ruths }, 102)
    ])
    expect(statuses.filter(status => status === 200)).length(1)
    expect(statuses.filter(status => status >= 500)).deep.equals([])
    const open = [await mergedInto(RUTH), await mergedInto(GEHRIG)]
    expect(open.filter(into => into == null)).length(1)
  })
})
