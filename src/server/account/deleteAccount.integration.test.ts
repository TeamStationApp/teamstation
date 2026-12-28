import { expect } from 'chai'
import { after, before, beforeEach, describe, it } from 'mocha'

import { HttpError } from '../../common/errors'
import { makeId } from '../../common/ids'
import { asTeamAdultsBody, asTeamPlayersBody } from '../../common/teamMembers'
import { userIdOfGumbo } from '../../common/userId'
import {
  type AccountHarness,
  accountHarness,
  accountTestPicture
} from '../../test/accountHarness'
import { insertFixtureUsers } from '../../test/insertFixtureUsers'
import { testPasswordParameters } from '../../test/passwordFixtures'
import { callTools, fakeModel, say, TEST_SETTINGS } from '../../test/tessFakes'
import { changeNodeAccount } from '../admin/nodeAdministration'
import { closeInto } from '../admin/people'
import { createEmailCode } from '../auth/emailCodes'
import { createPasswordRecord } from '../auth/passwords'
import { createSession } from '../auth/sessions'
import { hashToken, makeToken } from '../auth/tokens'
import { recordExternalId } from '../db/externalIds'
import {
  createRelationshipRequest,
  decideRelationshipRequest
} from '../groups/requests'
import { notifyGrant } from '../invites/grants'
import { inbox } from '../notifications/inbox'
import { titleAndDescription } from '../notifications/requestInformation'
import { teamMemberRoutes } from '../routes/teamMembers'
import { walkUpSongRoutes } from '../routes/walkUpSongs'
import { addAdults, attachEmail } from '../teams/addAdults'
import { addPlayers } from '../teams/addPlayers'
import { teamRoster } from '../teams/teamRoster'
import { runTurn } from '../tess/agent'
import { storeAttachment } from '../tess/attachments'
import { proposeChange } from '../tess/changes'
import { appendMessages, saveContextTokens } from '../tess/conversation'
import { ACCOUNT_DELETED } from '../tess/liveUser'
import { stopTurn, withTurn } from '../tess/turns'
import {
  recordSignUp,
  recordUmpireDigests,
  recordWithdrawal
} from '../umpires/notices'
import { deleteAccount, DELETED_NAME } from './deleteAccount'

const ROOT = '/me/account'

describe('deleting an account', function () {
  this.timeout(60000)
  let h: AccountHarness
  let nextId = 7000

  before(async () => {
    h = await accountHarness(undefined, undefined, '127.0.0.1', (app, f) => {
      app.use('/api/v1', teamMemberRoutes(f.db, f.media))
      app.use('/api/v1', walkUpSongRoutes(f.db))
    })
  })
  after(async () => {
    await h?.close()
  })
  beforeEach(async () => {
    await h.resetLimits()
    h.mail.clear()
  })

  /** A player with an address and a password, signed in on a device and a machine. */
  const person = async (
    name: string,
    email: string,
    proof: string
  ): Promise<{
    id: string
    email: string
    session: string
    apiToken: string
  }> => {
    nextId += 1
    const id = userIdOfGumbo(nextId)
    const [first, last] = name.split(' ')
    await insertFixtureUsers(h.db, {
      id: nextId,
      legacyId: `usr_deleted_${nextId}`,
      display_name: name,
      first_name: first,
      last_name: last,
      login_enabled: true,
      avatar_path: `players/${nextId}`,
      password_hash: await createPasswordRecord(proof, testPasswordParameters, {
        accountId: id
      })
    })
    await h.db
      .insertInto('user_emails')
      .values({
        id: makeId('userEmail'),
        user_id: id,
        email,
        is_primary: true,
        verified_at: new Date(),
        source: 'manual'
      })
      .execute()
    await h.db
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: id,
        team_id: 'tem_account',
        role: 'member',
        is_player: true
      })
      .execute()
    const session = await createSession(h.db, id, 'delete-test')
    const apiToken = makeToken()
    await h.db
      .insertInto('api_tokens')
      .values({
        id: makeId('apiToken'),
        user_id: id,
        label: 'Distributor',
        token_hash: hashToken(apiToken),
        created_at: new Date(),
        expires_at: null
      })
      .execute()
    return { id, email, session: session.token, apiToken }
  }

  const status = async (token: string): Promise<number> =>
    (await h.request('GET', '/auth/me', undefined, token)).status

  const passwordStatus = async (
    email: string,
    clientHash: string
  ): Promise<number> =>
    (await h.request('POST', '/auth/password', { email, clientHash }, null))
      .status

  it('empties the account and every account merged into it', async () => {
    const keptProof = 'c3'.repeat(32)
    const closedProof = 'd4'.repeat(32)
    const kept = await person(
      'Ken Griffey',
      'ken.griffey@example.test',
      keptProof
    )
    const closed = await person(
      'Ken Griffey',
      'junior@example.test',
      closedProof
    )
    const older = await person('Ken Griffey', 'kid@example.test', closedProof)
    await closeInto(h.db, older.id, closed.id)
    await closeInto(h.db, closed.id, kept.id)
    const bystander = await person(
      'Tony Gwynn',
      'tony.gwynn@example.test',
      keptProof
    )
    const leagueId = 'registration-erasure'
    await h.db
      .insertInto('leagues')
      .values({ id: leagueId, name: 'Registration League' })
      .execute()
    await h.db
      .insertInto('league_player_registrations')
      .values(
        [kept, closed, older, bystander].map(person => ({
          league_id: leagueId,
          user_id: person.id,
          birth_date: '2015-08-15'
        }))
      )
      .execute()
    // A sign-in asked for before the deletion must not finish after it.
    const pending = await createEmailCode(
      h.db,
      'JUNIOR@example.test',
      'login',
      {
        displayName: 'Ken Griffey'
      }
    )

    const deleted = await h.request('DELETE', ROOT, undefined, kept.session)
    expect(deleted.status).equals(204)
    expect(deleted.headers.get('set-cookie')).match(/ts_session=;.*Max-Age=0/)

    const rows = await h.db
      .selectFrom('users')
      .selectAll()
      .where('id', 'in', [kept.id, closed.id, older.id, bystander.id])
      .orderBy('id')
      .execute()
    for (const row of rows.slice(0, 3)) {
      expect(row.display_name).equals(DELETED_NAME)
      expect(row.first_name).equals(DELETED_NAME)
      expect(row.last_name).equals(null)
      expect(row.password_hash).equals(null)
      expect(row.login_enabled).equals(false)
      expect(row.avatar_path).equals(null)
    }
    expect(
      await h.db
        .selectFrom('league_player_registrations')
        .select('user_id')
        .where('league_id', '=', leagueId)
        .execute()
    ).deep.eq([{ user_id: bystander.id }])
    // The merges themselves stay, so stats still add up under one person.
    expect(rows[1].merged_into).equals(kept.id)
    expect(rows[2].merged_into).equals(closed.id)
    expect(rows[3].display_name).equals('Tony Gwynn')

    const addresses = await h.db
      .selectFrom('user_emails')
      .select('user_id')
      .where('user_id', 'in', [kept.id, closed.id, older.id, bystander.id])
      .execute()
    expect(addresses.map(row => row.user_id)).deep.equals([bystander.id])
    const code = await h.db
      .selectFrom('email_codes')
      .select(['consumed_at', 'display_name'])
      .where('id', '=', pending.id)
      .executeTakeFirstOrThrow()
    expect(code.consumed_at).not.equals(null)
    expect(code.display_name).equals(null)

    for (const who of [kept, closed, older]) {
      expect(await status(who.session)).equals(401)
      expect(await status(who.apiToken)).equals(401)
    }
    expect(await status(bystander.session)).equals(200)

    // No address or password reaches any of them any more.
    expect(await passwordStatus(kept.email, keptProof)).equals(401)
    expect(await passwordStatus(closed.email, closedProof)).equals(401)
    expect(await passwordStatus(older.email, closedProof)).equals(401)
    const asked = await h.request(
      'POST',
      '/auth/email-code',
      { email: closed.email },
      null
    )
    expect(asked.status).equals(202)
    const verified = await h.request(
      'POST',
      '/auth/email-code/verify',
      { email: closed.email, code: h.mail.get(closed.email) },
      null
    )
    expect(verified.status).equals(200)
    const fresh = (await verified.json()) as { user: { id: number } }
    expect([kept.id, closed.id, older.id]).not.include(fresh.user.id)

    // A player's place on the team stays, under the deleted name.
    const roster = await teamRoster(h.db, undefined, 'tem_account')
    const names = roster.map(entry => entry.shortName)
    expect(names).include(DELETED_NAME)
    expect(names).not.include('Ken G')
    expect(names).include('Tony G')
  })

  it('refuses a machine token, and a request nobody signed', async () => {
    const someone = await person(
      'Cal Ripken',
      'cal.ripken@example.test',
      'e5'.repeat(32)
    )
    expect(
      (await h.request('DELETE', ROOT, undefined, someone.apiToken)).status
    ).equals(403)
    expect((await h.request('DELETE', ROOT, undefined, null)).status).equals(
      401
    )
    expect(await status(someone.session)).equals(200)
  })

  it('keeps the last node administrator', async () => {
    const admin = await person(
      'Ozzie Smith',
      'ozzie.smith@example.test',
      'f6'.repeat(32)
    )
    await h.db
      .updateTable('users')
      .set({ is_admin: false })
      .where('id', '!=', admin.id)
      .execute()
    await h.db
      .updateTable('users')
      .set({ is_admin: true })
      .where('id', '=', admin.id)
      .execute()
    const refused = await h.request('DELETE', ROOT, undefined, admin.session)
    expect(refused.status).equals(409)
    expect(await status(admin.session)).equals(200)

    await h.db
      .updateTable('users')
      .set({ is_admin: true })
      .where('id', '=', userIdOfGumbo(101))
      .execute()
    expect(await deleteAccount(h.db, admin.id)).deep.equals([admin.id])
    const row = await h.db
      .selectFrom('users')
      .select(['is_admin', 'display_name'])
      .where('id', '=', admin.id)
      .executeTakeFirstOrThrow()
    expect(row).deep.equals({ is_admin: false, display_name: DELETED_NAME })
    // Deleted already: nobody is signed in as it to delete it again.
    let again: unknown
    try {
      await deleteAccount(h.db, admin.id)
    } catch (error) {
      again = error
    }
    expect((again as { status?: number })?.status).equals(401)
  })
  it('reads the pictures to remove with the rows locked, so a picture saved meanwhile waits for the delete (5.harness-review.4)', async () => {
    const gone = await person(
      'Pic Ture',
      'picture@example.test',
      'b8'.repeat(32)
    )
    await h.db
      .updateTable('users')
      .set({ avatar_path: 'images/user/old-random' })
      .where('id', '=', gone.id)
      .execute()
    let found: string[] = []
    let saved: Promise<unknown> | undefined
    const order: string[] = []
    await deleteAccount(h.db, gone.id, undefined, prefixes => {
      found = prefixes
      // Another device saves a new picture as the delete reads them.
      saved = h.db
        .updateTable('users')
        .set({ avatar_path: 'images/user/new-random' })
        .where('id', '=', gone.id)
        .execute()
        .then(() => order.push('saved'))
    })
    order.push('deleted')
    await saved
    expect(found).deep.equals(['images/user/old-random'])
    // The save waited for the delete: it could not land unseen between the
    // read and the delete.
    expect(order).deep.equals(['deleted', 'saved'])
  })

  it('removes personal details, family links and roles, and cannot be brought back', async () => {
    const proof = 'a7'.repeat(32)
    const player = await person(
      'Roberto Clemente',
      'roberto@example.test',
      proof
    )
    const guardian = await person('Hank Aaron', 'hank@example.test', proof)
    await h.db
      .updateTable('users')
      .set({ bats: 'right', throws: 'right', bats_source: 'manual' })
      .where('id', '=', player.id)
      .execute()
    await h.db
      .insertInto('user_links')
      .values({
        id: makeId('userLink'),
        user_id: guardian.id,
        related_user_id: player.id,
        kind: 'guardian'
      })
      .execute()
    await h.db
      .insertInto('walk_up_songs')
      .values({
        team_id: 'tem_account',
        user_id: player.id,
        provider: 'appleMusic',
        provider_id: '1440857781',
        isrc: null,
        title: 'Centerfield',
        artist: 'John Fogerty',
        album: null,
        artwork_url: null,
        duration_ms: 230000,
        start_ms: 10000,
        end_ms: 25000,
        set_by: player.id
      })
      .execute()
    await h.db
      .insertInto('scope_roles')
      .values({
        id: makeId('scopeRole'),
        user_id: player.id,
        scope_type: 'team',
        scope_id: 'tem_account',
        role: 'coach'
      })
      .execute()

    expect(
      (await h.request('DELETE', ROOT, undefined, player.session)).status
    ).equals(204)

    const row = await h.db
      .selectFrom('users')
      .select(['bats', 'throws', 'bats_source', 'disabled_at'])
      .where('id', '=', player.id)
      .executeTakeFirstOrThrow()
    expect([row.bats, row.throws, row.bats_source]).deep.equals([
      null,
      null,
      null
    ])
    expect(row.disabled_at).not.equals(null)
    const left = async (
      table: 'walk_up_songs' | 'scope_roles' | 'user_links'
    ): Promise<number> =>
      (
        await h.db
          .selectFrom(table)
          .select('user_id')
          .where('user_id', 'in', [player.id, guardian.id])
          .execute()
      ).length
    expect(await left('walk_up_songs')).equals(0)
    expect(await left('scope_roles')).equals(0)
    expect(await left('user_links')).equals(0)
    expect(await status(guardian.session)).equals(200)

    // An administrator's import that knows the person gives them no address.
    const attached = await h.db.transaction().execute(
      async trx =>
        await attachEmail(trx, player.id, 'roberto.again@example.test', {
          created: false,
          callerIsAdmin: true
        })
    )
    expect(attached).equals('notAttached')
    // And an address put on the row by any other road still cannot sign in.
    await h.db
      .insertInto('user_emails')
      .values({
        id: makeId('userEmail'),
        user_id: player.id,
        email: 'roberto.again@example.test',
        is_primary: true,
        verified_at: new Date(),
        source: 'manual'
      })
      .execute()
    expect(
      (
        await h.request(
          'POST',
          '/auth/email-code',
          { email: 'roberto.again@example.test' },
          null
        )
      ).status
    ).equals(202)
    const verified = await h.request(
      'POST',
      '/auth/email-code/verify',
      {
        email: 'roberto.again@example.test',
        code: h.mail.get('roberto.again@example.test')
      },
      null
    )
    expect(verified.status).equals(401)
  })

  it('removes everything Tess keeps of the person, and nobody else’s', async () => {
    const proof = 'b8'.repeat(32)
    const leaving = await person('Ozzie Smith', 'ozzie@example.test', proof)
    const staying = await person('Lou Brock', 'lou@example.test', proof)
    const tessTables = [
      'tess_conversations',
      'tess_messages',
      'tess_attachments',
      'tess_changes',
      'tess_chat_asks',
      'tess_usage_weeks'
    ] as const
    for (const [n, userId] of [leaving.id, staying.id].entries()) {
      await h.db
        .insertInto('tess_conversations')
        .values({ user_id: userId, summary: 'They asked about the schedule' })
        .execute()
      await h.db
        .insertInto('tess_messages')
        .values({
          user_id: userId,
          role: 'user',
          content: JSON.stringify([{ type: 'text', text: 'When do we play?' }])
        })
        .execute()
      await h.db
        .insertInto('tess_attachments')
        .values({
          id: `00000000-0000-4000-8000-00000000010${n}`,
          user_id: userId,
          name: 'lineup.csv',
          media_type: 'text/csv',
          kind: 'csv',
          data: Buffer.from('name\n')
        })
        .execute()
      await h.db
        .insertInto('tess_changes')
        .values({
          id: `00000000-0000-4000-8000-00000000020${n}`,
          user_id: userId,
          method: 'POST',
          path: '/teams/tem_account/games',
          body: JSON.stringify({ opponent: 'Demo Eagles' }),
          summary: 'Add a game against Demo Eagles',
          expires_at: new Date(Date.now() + 1800000)
        })
        .execute()
      await h.db
        .insertInto('tess_chat_asks')
        .values({
          id: `00000000-0000-4000-8000-00000000030${n}`,
          user_id: userId,
          turn: '00000000-0000-4000-8000-000000000400',
          expires_at: new Date(Date.now() + 30000)
        })
        .execute()
      await h.db
        .insertInto('tess_usage_weeks')
        .values({
          user_id: userId,
          week_start: '2026-10-19',
          input_tokens: 5000,
          output_tokens: 700,
          requests: 2
        })
        .execute()
    }
    const left = async (
      table: (typeof tessTables)[number],
      userId: string
    ): Promise<number> =>
      (
        await h.db
          .selectFrom(table)
          .select('user_id')
          .where('user_id', '=', userId)
          .execute()
      ).length

    expect(
      (await h.request('DELETE', ROOT, undefined, leaving.session)).status
    ).equals(204)

    for (const table of tessTables) {
      expect(await left(table, leaving.id), table).equals(0)
      expect(await left(table, staying.id), table).equals(1)
    }
  })

  it('removes the person’s push addresses, with their switches, and reminders sent, and nobody else’s', async () => {
    const proof = 'b9'.repeat(32)
    const leaving = await person('Tony Gwynn', 'gwynn@example.test', proof)
    const staying = await person('Wade Boggs', 'boggs@example.test', proof)
    for (const [n, who] of [leaving, staying].entries()) {
      const session = await h.db
        .selectFrom('auth_sessions')
        .select('id')
        .where('user_id', '=', who.id)
        .executeTakeFirstOrThrow()
      await h.db
        .insertInto('push_registrations')
        .values({
          id: `psh_delete_${n}`,
          user_id: who.id,
          session_id: session.id,
          platform: 'android',
          address_key: `token-delete-${n}`,
          address: `token-delete-${n}`,
          environment: 'production',
          messages: true,
          rsvp_events: true
        })
        .execute()
      await h.db
        .insertInto('push_reminders_sent')
        .values({
          event_kind: 'teamEvent',
          event_id: 'tev_delete',
          user_id: who.id,
          start_at: new Date('2027-05-01T22:00:00.000Z')
        })
        .execute()
    }
    const left = async (
      table: 'push_registrations' | 'push_reminders_sent',
      userId: string
    ): Promise<number> =>
      (
        await h.db
          .selectFrom(table)
          .select('user_id')
          .where('user_id', '=', userId)
          .execute()
      ).length

    expect(
      (await h.request('DELETE', ROOT, undefined, leaving.session)).status
    ).equals(204)

    for (const table of [
      'push_registrations',
      'push_reminders_sent'
    ] as const) {
      expect(await left(table, leaving.id), table).equals(0)
      expect(await left(table, staying.id), table).equals(1)
    }
  })

  it('removes the umpire availability saved under the person and every account merged into it, and nobody else’s (6.harness-review.2)', async () => {
    const proof = 'ba'.repeat(32)
    const leaving = await person(
      'Dave Winfield',
      'winfield@example.test',
      proof
    )
    const merged = await person('Dave Winfield', 'dw@example.test', proof)
    await closeInto(h.db, merged.id, leaving.id)
    const staying = await person('Paul Molitor', 'molitor@example.test', proof)
    await h.db
      .insertInto('leagues')
      .values([
        { id: 'lea_deleteUmpA', name: 'Umpire League A' },
        { id: 'lea_deleteUmpB', name: 'Umpire League B' }
      ])
      .execute()
    await h.db
      .insertInto('umpire_availability')
      .values(
        [
          [leaving.id, 'lea_deleteUmpA'],
          [merged.id, 'lea_deleteUmpB'],
          [staying.id, 'lea_deleteUmpA']
        ].map(([userId, leagueId]) => ({
          user_id: userId,
          league_id: leagueId,
          days: [1, 3],
          from_time: '17:00',
          to_time: '21:00',
          timezone: 'America/Los_Angeles'
        }))
      )
      .execute()
    const saved = async (userId: string): Promise<number> =>
      (
        await h.db
          .selectFrom('umpire_availability')
          .select('league_id')
          .where('user_id', '=', userId)
          .execute()
      ).length

    expect(
      (await h.request('DELETE', ROOT, undefined, leaving.session)).status
    ).equals(204)

    expect(await saved(leaving.id)).equals(0)
    expect(await saved(merged.id)).equals(0)
    expect(await saved(staying.id)).equals(1)
  })

  it('removes the single games the person and every account merged into it were let into, with their invite codes, and nobody else’s', async () => {
    const proof = 'bc'.repeat(32)
    const leaving = await person('Ozzie Smith', 'ozzie@example.test', proof)
    const merged = await person('Ozzie Smith', 'osmith@example.test', proof)
    await closeInto(h.db, merged.id, leaving.id)
    const staying = await person('Tim Raines', 'raines@example.test', proof)
    await h.db
      .insertInto('teams')
      .values({ id: 'tem_deleteLetIn', name: 'Demo Letters' })
      .execute()
    await h.db
      .insertInto('games')
      .values({
        id: 'gam_deleteLetIn',
        home_team_id: 'tem_deleteLetIn',
        away_team_id: 'tem_account',
        division_id: null,
        start_at: new Date()
      })
      .execute()
    await h.db
      .insertInto('game_access')
      .values(
        [leaving, merged, staying].map(each => ({
          id: makeId('gameAccess'),
          game_id: 'gam_deleteLetIn',
          user_id: each.id
        }))
      )
      .execute()
    await h.db
      .insertInto('game_invites')
      .values({
        code: 'aB3xYz',
        game_id: 'gam_deleteLetIn',
        created_by: leaving.id,
        expires_at: new Date()
      })
      .execute()
    const everyone = [leaving, merged, staying]
    await h.db
      .insertInto('game_invite_redemptions')
      .values(everyone.map(each => ({ code: 'aB3xYz', user_id: each.id })))
      .execute()
    await h.db
      .insertInto('incorrect_invite_codes')
      .values(everyone.map(each => ({ code: 'zzzzzz', user_id: each.id })))
      .execute()
    await h.db
      .insertInto('invite_code_attempts')
      .values(everyone.map(each => ({ user_id: each.id, wait_until: null })))
      .execute()

    expect(
      (await h.request('DELETE', ROOT, undefined, leaving.session)).status
    ).equals(204)

    for (const table of [
      'game_access',
      'game_invite_redemptions',
      'incorrect_invite_codes',
      'invite_code_attempts'
    ] as const)
      expect(
        await h.db.selectFrom(table).select('user_id').execute(),
        table
      ).deep.equals([{ user_id: staying.id }])
  })

  it('removes the umpire notices chosen by the person and every account merged into it, and nobody else’s', async () => {
    const proof = 'bb'.repeat(32)
    const leaving = await person('Robin Yount', 'yount@example.test', proof)
    const merged = await person('Robin Yount', 'ry@example.test', proof)
    await closeInto(h.db, merged.id, leaving.id)
    const staying = await person('Cecil Cooper', 'cooper@example.test', proof)
    await h.db
      .insertInto('leagues')
      .values([
        { id: 'lea_deleteNoticeA', name: 'Notice League A' },
        { id: 'lea_deleteNoticeB', name: 'Notice League B' }
      ])
      .execute()
    await h.db
      .insertInto('league_umpire_notifications')
      .values(
        [
          [leaving.id, 'lea_deleteNoticeA'],
          [merged.id, 'lea_deleteNoticeB'],
          [staying.id, 'lea_deleteNoticeA']
        ].map(([userId, leagueId]) => ({
          user_id: userId,
          league_id: leagueId,
          missing_slots: true,
          sign_ups: true
        }))
      )
      .execute()
    const chosen = async (userId: string): Promise<number> =>
      (
        await h.db
          .selectFrom('league_umpire_notifications')
          .select('league_id')
          .where('user_id', '=', userId)
          .execute()
      ).length

    expect(
      (await h.request('DELETE', ROOT, undefined, leaving.session)).status
    ).equals(204)

    expect(await chosen(leaving.id)).equals(0)
    expect(await chosen(merged.id)).equals(0)
    expect(await chosen(staying.id)).equals(1)
  })

  it('writes no notification receipts back for a deleted account’s open umpire digests at the next sweep', async () => {
    const proof = 'cc'.repeat(32)
    const leaving = await person('Ted Simmons', 'simmons@example.test', proof)
    const merged = await person('Ted Simmons', 'ts@example.test', proof)
    await closeInto(h.db, merged.id, leaving.id)
    // An admin who has since turned missing slots off: their open digest is
    // settled.
    const staying = await person('Jim Gantner', 'gantner@example.test', proof)
    const league = 'lea_deleteDigest'
    await h.db
      .insertInto('leagues')
      .values({ id: league, name: 'Digest League', umpire_management: true })
      .execute()
    await h.db
      .insertInto('scope_roles')
      .values(
        [leaving.id, staying.id].map(userId => ({
          id: `srl_deleteDigest_${userId}`,
          user_id: userId,
          scope_type: 'league',
          scope_id: league,
          role: 'admin',
          granted_by: leaving.id
        }))
      )
      .execute()
    await h.db
      .insertInto('league_umpire_notifications')
      .values(
        [leaving.id, staying.id].map(userId => ({
          user_id: userId,
          league_id: league,
          missing_slots: userId === leaving.id
        }))
      )
      .execute()
    // Each with the day before's digest still open.
    await h.db
      .insertInto('notification_events')
      .values(
        [leaving.id, merged.id, staying.id].map(userId => ({
          id: makeId('audit'),
          source_type: 'umpireMissingSlots',
          source_id: `${league}:${userId}`,
          revision: 20300101,
          actor_id: null,
          metadata: {
            title: '1 game still needs umpires',
            description: '',
            leagueId: league,
            gameId: 'gam_deleteDigest'
          },
          recorded_recipients: [userId],
          created_at: new Date('2030-01-01T18:00:00Z')
        }))
      )
      .execute()
    const receipts = async (userId: string): Promise<number> =>
      (
        await h.db
          .selectFrom('notification_receipts')
          .select('event_id')
          .where('user_id', '=', userId)
          .execute()
      ).length

    expect(
      (await h.request('DELETE', ROOT, undefined, leaving.session)).status
    ).equals(204)
    // 11:00 Pacific, after the league's 10:00 digest time.
    expect(
      await recordUmpireDigests(h.db, new Date('2030-01-02T19:00:00Z'))
    ).deep.equals([])

    expect(await receipts(leaving.id)).equals(0)
    expect(await receipts(merged.id)).equals(0)
    expect(await receipts(staying.id)).equals(1)
  })

  it('names a deleted umpire "Deleted user" in the admins’ sign-up and withdraw notices, which keep no name (3.harness-review.2)', async () => {
    const proof = 'c3'.repeat(32)
    const umpire = await person(
      'Kirby Puckett',
      'kirby.slot@example.test',
      proof
    )
    const admin = await person('Tony Gwynn', 'gwynn.slot@example.test', proof)
    const league = 'lea_deleteSlotNotice'
    await h.db
      .insertInto('leagues')
      .values({ id: league, name: 'Slot League', umpire_management: true })
      .execute()
    await h.db
      .insertInto('scope_roles')
      .values({
        id: 'srl_deleteSlotNotice',
        user_id: admin.id,
        scope_type: 'league',
        scope_id: league,
        role: 'admin'
      })
      .execute()
    await h.db
      .insertInto('league_umpire_notifications')
      .values({
        user_id: admin.id,
        league_id: league,
        sign_ups: true,
        withdrawals: true
      })
      .execute()
    await h.db
      .insertInto('teams')
      .values([
        { id: 'tem_slotHome', name: 'Demo Cubs' },
        { id: 'tem_slotAway', name: 'Demo Mets' }
      ])
      .execute()
    await h.db
      .insertInto('games')
      .values({
        id: 'gam_deleteSlotNotice',
        home_team_id: 'tem_slotHome',
        away_team_id: 'tem_slotAway',
        division_id: null,
        start_at: new Date('2030-03-03T00:00:00Z'),
        end_at: new Date('2030-03-03T02:00:00Z'),
        timezone: 'America/Los_Angeles'
      })
      .execute()
    const notice = {
      leagueId: league,
      gameId: 'gam_deleteSlotNotice',
      slot: 'uty_plate:1',
      umpireId: umpire.id,
      actorIds: [umpire.id]
    }
    const pushes = [
      ...(await recordSignUp(h.db, notice)),
      ...(await recordWithdrawal(h.db, notice))
    ]
    // Each push, gone once sent, names the umpire as its admin reads them.
    expect(pushes.map(push => push.u)).deep.equals([[admin.id], [admin.id]])
    expect(pushes[0].body).match(/^Kirby (Puckett|P) signed up as /)
    const adminActor = { userId: admin.id, isAdmin: false, scopes: [] }
    const read = async (): Promise<string[]> =>
      (await inbox(h.db, adminActor, { history: true })).items
        .filter(
          item => item.type === 'umpireSignUp' || item.type === 'umpireWithdraw'
        )
        .map(item => item.title)
        .sort()
    const before = await read()
    expect(before).length(2)
    expect(before[0]).match(
      /^Kirby (Puckett|P) signed up as .* for Demo Cubs vs Demo Mets, Mar 2 4:00 pm$/
    )
    expect(before[1]).match(/^Kirby (Puckett|P) withdrew from /)
    // What is stored names nobody: the umpire is kept by id.
    const stored = (
      await h.db
        .selectFrom('notification_events')
        .select(['metadata', 'recorded_recipients'])
        .where('source_type', 'in', ['umpireSignUp', 'umpireWithdraw'])
        .execute()
    ).filter(row => row.recorded_recipients.includes(admin.id))
    expect(stored).length(2)
    for (const row of stored) {
      expect(JSON.stringify(row.metadata)).not.match(/Kirby|Puckett/)
      expect(row.metadata).deep.include({ umpireId: umpire.id })
    }

    expect(
      (await h.request('DELETE', ROOT, undefined, umpire.session)).status
    ).equals(204)
    const after = await read()
    expect(after.join('\n')).not.match(/Kirby|Puckett/)
    expect(after).deep.equals(
      before.map(title => title.replace(/^Kirby (Puckett|P)/, DELETED_NAME))
    )
  })

  it('keeps nothing Tess writes after it, from a turn still running or one begun later', async () => {
    const leaving = await person(
      'Willie Stargell',
      'willie@example.test',
      'b9'.repeat(32)
    )
    const tessTables = [
      'tess_conversations',
      'tess_messages',
      'tess_attachments',
      'tess_changes',
      'tess_chat_asks',
      'tess_usage_weeks'
    ] as const
    const kept = async (): Promise<Record<string, number>> => {
      const counts: Record<string, number> = {}
      for (const table of tessTables)
        counts[table] = (
          await h.db
            .selectFrom(table)
            .select('user_id')
            .where('user_id', '=', leaving.id)
            .execute()
        ).length
      return counts
    }
    const none = Object.fromEntries(tessTables.map(table => [table, 0]))
    const refusal = async (promise: Promise<unknown>): Promise<HttpError> => {
      try {
        await promise
      } catch (error) {
        expect(error).instanceOf(HttpError)
        return error as HttpError
      }
      throw new Error('Expected a refusal')
    }
    const model = fakeModel()
    const deps = {
      db: h.db,
      settings: TEST_SETTINGS,
      origin: () => h.origin,
      fetch: model.fetch
    }
    const user = {
      userId: leaving.id,
      isAdmin: false,
      credentials: { authorization: `Bearer ${leaving.session}` }
    }
    // Tess is asked something and looks it up; her answer waits until the
    // account is gone.
    let answer: () => void = () => {}
    const answered = new Promise<void>(resolve => {
      answer = resolve
    })
    model.reply(
      callTools([{ name: 'api_get', input: { path: '/me' } }]),
      async () => {
        await answered
        return say('Your next game is on Saturday.')
      }
    )
    const turn = refusal(runTurn(deps, user, { text: 'When do we play?' }))
    while (model.messageCalls().length < 2)
      await new Promise(resolve => setTimeout(resolve, 10))
    expect((await kept()).tess_messages).equals(3)
    expect((await kept()).tess_usage_weeks).equals(1)

    expect(
      (await h.request('DELETE', ROOT, undefined, leaving.session)).status
    ).equals(204)
    expect(await kept()).deep.equals(none)
    answer()
    const stopped = await turn
    expect(stopped.status).equals(410)
    expect(stopped.message).equals(ACCOUNT_DELETED)
    expect(await kept()).deep.equals(none)

    // Nor does anything Tess would write later.
    for (const write of [
      async () =>
        await withTurn(h.db, leaving.id, undefined, async () => 'held'),
      async () => {
        await stopTurn(h.db, leaving.id, 'm1')
      },
      async () =>
        await appendMessages(h.db, leaving.id, [
          { role: 'assistant', content: [{ type: 'text', text: 'Saturday.' }] }
        ]),
      async () => {
        await saveContextTokens(h.db, leaving.id, 1200)
      },
      async () =>
        await proposeChange(
          h.db,
          leaving.id,
          {
            method: 'POST',
            path: '/teams/tem_account/games',
            summary: 'Add a game against Demo Eagles'
          },
          new Date()
        ),
      async () =>
        await storeAttachment(h.db, leaving.id, {
          name: 'lineup.csv',
          mediaType: 'text/csv',
          data: Buffer.from('name\n').toString('base64')
        })
    ])
      expect((await refusal(write())).status).equals(410)
    expect(await kept()).deep.equals(none)
  })

  it('keeps the last administrator of a team, and lets a second one go', async () => {
    const proof = 'b8'.repeat(32)
    const first = await person('Willie Mays', 'willie@example.test', proof)
    await h.db
      .insertInto('teams')
      .values({ id: 'tem_solo', name: 'Demo Owls' })
      .execute()
    const admin = async (id: string): Promise<void> => {
      await h.db
        .insertInto('scope_roles')
        .values({
          id: makeId('scopeRole'),
          user_id: id,
          scope_type: 'team',
          scope_id: 'tem_solo',
          role: 'admin'
        })
        .execute()
    }
    await admin(first.id)
    // Also the only administrator of a second team, both as its admin and as
    // its owner: one refusal names every team, each once.
    await h.db
      .insertInto('teams')
      .values({ id: 'tem_duo', name: 'Demo Larks' })
      .execute()
    await h.db
      .insertInto('scope_roles')
      .values({
        id: makeId('scopeRole'),
        user_id: first.id,
        scope_type: 'team',
        scope_id: 'tem_duo',
        role: 'admin'
      })
      .execute()
    await h.db
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: first.id,
        team_id: 'tem_duo',
        role: 'owner',
        is_player: false
      })
      .execute()
    const refused = await h.request('DELETE', ROOT, undefined, first.session)
    expect(refused.status).equals(409)
    expect(((await refused.json()) as { message: string }).message).equals(
      'Add another administrator to Demo Larks and Demo Owls before deleting your account'
    )
    // Nothing was written: still signed in, still the administrator.
    expect(await status(first.session)).equals(200)
    expect(
      await h.db
        .selectFrom('scope_roles')
        .select('id')
        .where('user_id', '=', first.id)
        .execute()
    ).length(2)

    const second = await person('Ernie Banks', 'ernie@example.test', proof)
    await admin(second.id)
    await h.db
      .insertInto('scope_roles')
      .values({
        id: makeId('scopeRole'),
        user_id: second.id,
        scope_type: 'team',
        scope_id: 'tem_duo',
        role: 'admin'
      })
      .execute()
    expect(
      (await h.request('DELETE', ROOT, undefined, first.session)).status
    ).equals(204)
    const admins = await h.db
      .selectFrom('scope_roles')
      .select('user_id')
      .where('scope_id', '=', 'tem_solo')
      .execute()
    expect(admins.map(row => row.user_id)).deep.equals([second.id])
    // Still on that roster, no longer its owner.
    const owner = await h.db
      .selectFrom('memberships')
      .select('role')
      .where('user_id', '=', first.id)
      .where('team_id', '=', 'tem_duo')
      .executeTakeFirstOrThrow()
    expect(owner.role).equals('member')
  })

  it('stays deleted: no lifted suspension, and no import, brings anything back', async () => {
    const proof = 'c9'.repeat(32)
    const gone = await person('Rod Carew', 'rod@example.test', proof)
    const child = await person('Tony Oliva', 'tony@example.test', proof)
    const goneId = { system: 'example', kind: 'person', id: 'deleted_adult' }
    const childId = { system: 'example', kind: 'person', id: 'deleted_child' }
    await h.db.transaction().execute(async trx => {
      await recordExternalId(trx, 'user', gone.id, goneId)
      await recordExternalId(trx, 'user', child.id, childId)
    })
    await h.db
      .insertInto('follows')
      .values({ user_id: gone.id, group_type: 'team', group_id: 'tem_account' })
      .execute()
    // Their own picture, uploaded; and a request they sent somebody.
    expect(
      (
        await h.request(
          'PUT',
          ROOT + '/photo',
          { image: accountTestPicture },
          gone.session
        )
      ).status
    ).equals(200)
    const { avatar_path: avatar } = await h.db
      .selectFrom('users')
      .select('avatar_path')
      .where('id', '=', gone.id)
      .executeTakeFirstOrThrow()
    expect(avatar).matches(/^images\/user\/[0-9a-f]{32}$/)
    // And one stored before names were random, under the account's id.
    const legacy = `/${h.space.bucket}/images/user/${gone.id}/abcd1234-96.png`
    h.objects.set(legacy, Buffer.from('old'))
    const pictures = (): string[] =>
      [...h.objects.keys()].filter(
        key => key.includes(`/${avatar}-`) || key === legacy
      )
    expect(pictures().length).equals(3)
    const sent = makeId('audit')
    await h.db
      .insertInto('notification_events')
      .values({
        id: sent,
        source_type: 'groupRequest',
        source_id: 'req_deleted',
        revision: 1,
        actor_id: gone.id,
        metadata: { senderGroupName: 'Demo Hawks' },
        created_at: new Date()
      })
      .execute()
    // Through the real paths: a guardian request they sent, and a role they
    // gave somebody. Neither stores their name; both are read with it.
    const asked = await createRelationshipRequest(
      h.db,
      { userId: gone.id, isAdmin: false, scopes: [] },
      {
        terms: {
          kind: 'guardian',
          playerUserId: child.id,
          guardian: { userId: gone.id }
        },
        idempotencyKey: 'deleted-guardian-request'
      }
    )
    expect(asked.status).equals('pending')
    // A team's add of them, waiting on their side after a rejection.
    await h.db
      .insertInto('group_requests')
      .values({
        id: 'grq_deleted_add',
        kind: 'playerAdd',
        sender_id: child.id,
        sender_scope_type: 'team',
        sender_scope_id: 'tem_account',
        terms: JSON.stringify({ kind: 'playerAdd', userId: gone.id }),
        status: 'pending',
        sent_at: new Date(0),
        expires_at: new Date(Date.now() + 86_400_000)
      })
      .execute()
    await notifyGrant(h.db, {
      ref: { kind: 'team', id: 'tem_account' },
      userId: child.id,
      added: ['coach'],
      actorId: gone.id
    })
    const stored = async (): Promise<unknown[]> =>
      await h.db
        .selectFrom('notification_events')
        .selectAll()
        .orderBy('id')
        .execute()
    const before = await stored()
    expect(JSON.stringify(before)).not.includes('Rod Carew')
    const childActor = { userId: child.id, isAdmin: false, scopes: [] }
    const read = async (): Promise<string[]> => [
      (
        await titleAndDescription(
          h.db,
          await h.db
            .selectFrom('group_requests')
            .selectAll()
            .where('id', '=', asked.id)
            .executeTakeFirstOrThrow()
        )
      ).title,
      ...(await inbox(h.db, childActor, { history: true })).items
        .filter(item => item.type === 'grant')
        .map(item => item.title)
    ]
    expect(await read()).deep.equals([
      "Rod Carew asks to be Tony O's guardian",
      'Rod Carew added you as Coach of Demo Hawks'
    ])

    expect(
      (await h.request('DELETE', ROOT, undefined, gone.session)).status
    ).equals(204)
    // The pictures go after the answer, which does not wait for storage.
    for (let tries = 0; tries < 50 && pictures().length > 0; tries++)
      await new Promise(resolve => setTimeout(resolve, 20))
    expect(pictures()).deep.equals([])
    // Nothing stored changes: every notification reads their name from
    // `users`, which is "Deleted user" now.
    expect(await stored()).deep.equals(before)
    expect(await read()).deep.equals([
      "Deleted user asks to be Tony O's guardian",
      'Deleted user added you as Coach of Demo Hawks'
    ])
    // The request they sent ended with their account, so accepting it later
    // makes no guardian.
    const request = await h.db
      .selectFrom('group_requests')
      .select('status')
      .where('id', '=', asked.id)
      .executeTakeFirstOrThrow()
    expect(request.status).equals('cancelled')
    expect(
      (
        await h.db
          .selectFrom('group_requests')
          .select('status')
          .where('id', '=', 'grq_deleted_add')
          .executeTakeFirstOrThrow()
      ).status
    ).equals('cancelled')
    const decided = await decideRelationshipRequest(
      h.db,
      { userId: child.id, isAdmin: false, scopes: [] },
      asked.id,
      'accept'
    ).catch(() => undefined)
    expect(decided?.status ?? 'refused').not.equals('accepted')
    expect(
      await h.db
        .selectFrom('user_links')
        .select('id')
        .where('related_user_id', '=', child.id)
        .execute()
    ).length(0)
    expect(
      await h.db
        .selectFrom('follows')
        .select('user_id')
        .where('user_id', '=', gone.id)
        .execute()
    ).length(0)

    // A node administrator cannot lift the suspension deletion implies...
    const nodeAdmin = userIdOfGumbo(101)
    await h.db
      .updateTable('users')
      .set({ is_admin: true })
      .where('id', '=', nodeAdmin)
      .execute()
    let refused: unknown
    try {
      await changeNodeAccount(
        h.db,
        { userId: nodeAdmin, isAdmin: true, scopes: [] },
        gone.id,
        { suspended: false }
      )
    } catch (error) {
      refused = error
    }
    expect((refused as { status?: number })?.status).equals(409)
    // ...and neither can anything that writes the row directly.
    let constrained: unknown
    try {
      await h.db
        .updateTable('users')
        .set({ disabled_at: null })
        .where('id', '=', gone.id)
        .execute()
    } catch (error) {
      constrained = error
    }
    expect((constrained as { code?: string })?.code).equals('23514')

    // An administrator's import that knows the person by their import id puts
    // back no hands, address, family link or role.
    await addPlayers(
      h.db,
      { userId: nodeAdmin, isAdmin: true, scopes: [] },
      'tem_account',
      asTeamPlayersBody({
        players: [{ externalId: goneId, bats: 'left', throws: 'left' }]
      }).players
    )
    // Nor a place on any other team, or a notice of one.
    await h.db
      .insertInto('teams')
      .values({ id: 'tem_accountOther', name: 'Other' })
      .execute()
    const elsewhere = await addPlayers(
      h.db,
      { userId: nodeAdmin, isAdmin: true, scopes: [] },
      'tem_accountOther',
      asTeamPlayersBody({ players: [{ externalId: goneId }] }).players
    )
    expect(elsewhere.results[0].result).equals('error')
    expect(
      await h.db
        .selectFrom('memberships')
        .select('id')
        .where('team_id', '=', 'tem_accountOther')
        .execute()
    ).deep.equals([])
    expect(
      await h.db
        .selectFrom('group_requests')
        .select('id')
        .where('initiating_team_id', '=', 'tem_accountOther')
        .execute()
    ).deep.equals([])
    const adults = await addAdults(
      h.db,
      'tem_account',
      asTeamAdultsBody({
        adults: [
          {
            externalId: goneId,
            email: 'rod.again@example.test',
            guardianOf: [childId],
            staff: true
          }
        ]
      }).adults,
      { userId: nodeAdmin, isAdmin: true }
    )
    const result = adults.results[0] as {
      rolesAdded?: unknown[]
      guardianLinks?: number
      emailNotAttached?: boolean
    }
    expect(result.rolesAdded).deep.equals([])
    expect(result.guardianLinks).equals(0)
    expect(result.emailNotAttached).equals(true)
    const row = await h.db
      .selectFrom('users')
      .select(['bats', 'throws', 'display_name'])
      .where('id', '=', gone.id)
      .executeTakeFirstOrThrow()
    expect(row).deep.equals({
      bats: null,
      throws: null,
      display_name: DELETED_NAME
    })
    // Nor can an adult's import make anybody the deleted player's guardian.
    const guardian = await addAdults(
      h.db,
      'tem_account',
      asTeamAdultsBody({
        adults: [
          {
            externalId: {
              system: 'example',
              kind: 'person',
              id: 'would_be_guardian'
            },
            guardianOf: [goneId]
          }
        ]
      }).adults,
      { userId: nodeAdmin, isAdmin: true }
    )
    expect(
      (guardian.results[0] as { guardiansMissing?: number }).guardiansMissing
    ).equals(1)

    // Whoever runs their old team cannot write a name, hands or face back,
    // and can still keep the team's own jersey number.
    await h.db
      .insertInto('scope_roles')
      .values({
        id: makeId('scopeRole'),
        user_id: nodeAdmin,
        scope_type: 'team',
        scope_id: 'tem_account',
        role: 'admin'
      })
      .execute()
    const settings = `/teams/tem_account/players/${gone.id}/settings`
    expect(
      (
        await h.request('PUT', settings, {
          name: { firstName: 'Rod', lastName: 'Carew' }
        })
      ).status
    ).equals(404)
    expect(
      (await h.request('PUT', `/players/${gone.id}/settings`, { bats: 'left' }))
        .status
    ).equals(404)
    expect(
      (
        await h.request('PUT', `/teams/tem_account/players/${gone.id}/avatar`, {
          image: accountTestPicture,
          source: 'upload'
        })
      ).status
    ).equals(404)
    expect(pictures()).deep.equals([])
    expect(
      (
        await h.request(
          'PUT',
          `/teams/tem_account/players/${gone.id}/walk-up-song`,
          {
            provider: 'appleMusic',
            providerId: '1440857781',
            title: 'Centerfield',
            artist: 'John Fogerty',
            durationMs: 230000,
            startMs: 10000,
            endMs: 25000
          }
        )
      ).status
    ).equals(404)
    expect((await h.request('PUT', settings, { jersey: '29' })).status).equals(
      200
    )

    for (const table of ['scope_roles', 'user_links', 'user_emails'] as const)
      expect(
        await h.db
          .selectFrom(table)
          .select('user_id')
          .where('user_id', '=', gone.id)
          .execute(),
        table
      ).length(0)
  })
  it('names them "Deleted user" wherever other people read them, with no stored text to change', async () => {
    const proof = 'd1'.repeat(32)
    const gone = await person('Ken Phelps', 'ken@example.test', proof)
    await h.db
      .updateTable('users')
      .set({ display_name: 'Ken', first_name: 'Ken', last_name: null })
      .where('id', '=', gone.id)
      .execute()
    const other = await person('Freddie Freeman', 'freddie@example.test', proof)
    await notifyGrant(h.db, {
      ref: { kind: 'team', id: 'tem_account' },
      userId: other.id,
      added: ['member'],
      actorId: gone.id
    })
    // A request about them, as the player, written by somebody else.
    const asked = await createRelationshipRequest(
      h.db,
      { userId: other.id, isAdmin: false, scopes: [] },
      {
        terms: {
          kind: 'guardian',
          playerUserId: gone.id,
          guardian: { userId: other.id }
        },
        idempotencyKey: 'whole-names-guardian'
      }
    )
    const stored = async (): Promise<unknown[]> =>
      await h.db
        .selectFrom('notification_events')
        .selectAll()
        .orderBy('id')
        .execute()
    const before = await stored()
    const otherActor = { userId: other.id, isAdmin: false, scopes: [] }
    const read = async (): Promise<string[]> => [
      (
        await titleAndDescription(
          h.db,
          await h.db
            .selectFrom('group_requests')
            .selectAll()
            .where('id', '=', asked.id)
            .executeTakeFirstOrThrow()
        )
      ).title,
      ...(await inbox(h.db, otherActor, { history: true })).items
        .filter(item => item.type === 'grant')
        .map(item => item.title)
    ]
    expect(await read()).deep.equals([
      "Freddie Freeman asks to be Ken's guardian",
      'Ken added you to Demo Hawks'
    ])

    expect(
      (await h.request('DELETE', ROOT, undefined, gone.session)).status
    ).equals(204)
    expect(await stored()).deep.equals(before)
    expect(await read()).deep.equals([
      `Freddie Freeman asks to be ${DELETED_NAME}'s guardian`,
      `${DELETED_NAME} added you to Demo Hawks`
    ])
  })
})
